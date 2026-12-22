//! 利用者シナリオ: 同じビデオトラックに並んだクリップ間のクロスディゾルブ（Issue #144）。
//!
//! 制作者が同じ段（`v1`）に並べた 2 つの素材のつなぎ目にクロスディゾルブを付けたとき、
//! 確認用の静止画（プレビュー PNG）でも切り替わり途中に前の画と次の画が滑らかに混ざって見え、
//! 書き出した完成動画（MP4）でもつなぎ目直後に暗転せずプレビューと同じ混ざり方で
//! 前の画から次の画へ単調に移り変わることを実画像・実 FFmpeg 書き出しで検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::features::timeline::adapters::{
    FfmpegVideoExporter, InMemoryTimelineRepository, RealTimelineFrameRenderer,
};
use shitateya_core::features::timeline::application::flows::TimelineFlows;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipFitMode, ClipPlacementMode, ClipTransform,
    StyledTransitionSpec, TimelineClip, TransitionKind, TransitionSpec, TransitionStyle,
    VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempScenarioDir {
    root: PathBuf,
}

impl TempScenarioDir {
    fn new(label: &str) -> Self {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_cross_dissolve_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        fs::create_dir_all(&root).expect("create scenario temp dir");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempScenarioDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn write_solid_png(path: &Path, width: u32, height: u32, rgb: [u8; 3]) {
    let img = RgbaImage::from_pixel(width, height, Rgba([rgb[0], rgb[1], rgb[2], 255]));
    img.save(path).expect("save solid test png");
}

fn make_clip(
    id: &str,
    name: &str,
    source_path: &Path,
    start_ms: u32,
    duration_ms: u32,
    transition_in: Option<TransitionSpec>,
    fit_mode: Option<ClipFitMode>,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: source_path.to_string_lossy().to_string(),
        start_ms,
        duration_ms,
        source_in_ms: 0,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
        fit_mode,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn decode_png(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .expect("decode rendered png")
        .to_rgba8()
}

fn extract_mp4_frame(mp4_path: &Path, time_ms: u32) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg binary");
    let sec = f64::from(time_ms) / 1_000.0;
    let output = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-ss",
            &format!("{sec:.3}"),
            "-i",
            mp4_path.to_str().expect("mp4 path utf8"),
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .expect("run ffmpeg frame extraction");
    assert!(
        output.status.success() && !output.stdout.is_empty(),
        "failed to extract frame at {time_ms}ms from {}: {}",
        mp4_path.display(),
        String::from_utf8_lossy(&output.stderr)
    );
    decode_png(&output.stdout)
}

fn mean_rgb_in_box(img: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> (f64, f64, f64) {
    let mut sum_r = 0.0;
    let mut sum_g = 0.0;
    let mut sum_b = 0.0;
    let mut count = 0u64;
    for y in y0..y1 {
        for x in x0..x1 {
            let px = img.get_pixel(x, y);
            sum_r += f64::from(px[0]);
            sum_g += f64::from(px[1]);
            sum_b += f64::from(px[2]);
            count += 1;
        }
    }
    let n = count.max(1) as f64;
    (sum_r / n, sum_g / n, sum_b / n)
}

fn center_rgb(img: &RgbaImage) -> (f64, f64, f64) {
    let w = img.width();
    let h = img.height();
    mean_rgb_in_box(img, w / 3, h / 3, (w * 2) / 3, (h * 2) / 3)
}

fn bt709_luma((r, g, b): (f64, f64, f64)) -> f64 {
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

#[test]
fn scenario_same_track_cross_dissolve_blends_smoothly_without_dark_flash_in_preview_and_export() {
    let dir = TempScenarioDir::new("adjacent_same_track");
    let red_png = dir.path("clip_a_red.png");
    let blue_png = dir.path("clip_b_blue.png");
    let out_mp4 = dir.path("cross_dissolve.mp4");

    // 鮮やかな赤 (255,0,0) と青 (0,0,255) — 暗転すれば R+B が急落し、正しい線形合成なら中間で ~(128,0,128)
    write_solid_png(&red_png, 320, 180, [255, 0, 0]);
    write_solid_png(&blue_png, 320, 180, [0, 0, 255]);

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    let project_id = "proj_cross_dissolve_parity";
    flows
        .initialize_timeline(project_id.to_string(), 320, 180, 30)
        .expect("init timeline");
    flows
        .add_clip(
            project_id,
            "v1",
            make_clip("clip_a", "Red Clip A", &red_png, 0, 2_000, None, None),
            ClipPlacementMode::Append,
        )
        .expect("add clip A");
    flows
        .add_clip(
            project_id,
            "v1",
            make_clip(
                "clip_b",
                "Blue Clip B",
                &blue_png,
                2_000,
                2_000,
                Some(TransitionSpec {
                    kind: TransitionKind::CrossDissolve,
                    duration_ms: 600,
                }),
                None,
            ),
            ClipPlacementMode::Append,
        )
        .expect("add clip B");

    // 1. 確認用静止画（プレビュー PNG）の検証: 遷移前・直後・中間・遷移後
    let preview_before = flows
        .render_timeline_frame(project_id, 1_800, None, "#000000".to_string())
        .expect("render preview before cut");
    let preview_early = flows
        .render_timeline_frame(project_id, 2_050, None, "#000000".to_string())
        .expect("render preview early dissolve");
    let preview_mid = flows
        .render_timeline_frame(project_id, 2_300, None, "#000000".to_string())
        .expect("render preview midpoint");
    let preview_late = flows
        .render_timeline_frame(project_id, 2_550, None, "#000000".to_string())
        .expect("render preview late dissolve");
    let preview_after = flows
        .render_timeline_frame(project_id, 2_800, None, "#000000".to_string())
        .expect("render preview after dissolve");

    assert_eq!(
        preview_mid.active_clip_ids,
        vec!["clip_a".to_string(), "clip_b".to_string()],
        "遷移途中の確認用静止画では前クリップと次クリップの両方が有効になっているべき"
    );

    let prev_before_rgb = center_rgb(&decode_png(&preview_before.bytes));
    let prev_early_rgb = center_rgb(&decode_png(&preview_early.bytes));
    let prev_mid_rgb = center_rgb(&decode_png(&preview_mid.bytes));
    let prev_late_rgb = center_rgb(&decode_png(&preview_late.bytes));
    let prev_after_rgb = center_rgb(&decode_png(&preview_after.bytes));

    assert!(prev_before_rgb.0 > 245.0 && prev_before_rgb.2 < 10.0);
    assert!(prev_after_rgb.0 < 10.0 && prev_after_rgb.2 > 245.0);
    // 中間（2300ms, p=0.5）は ~(128, 0, 128) で暗転なし
    assert!(
        (prev_mid_rgb.0 - 128.0).abs() <= 4.0 && (prev_mid_rgb.2 - 128.0).abs() <= 4.0,
        "プレビュー中間フレームが赤青 50/50 合成になっていない: {prev_mid_rgb:?}"
    );
    // プレビュー全体で R は単調減少・B は単調増加、かつ R+B 合計が暗く落ち込まない
    assert!(prev_before_rgb.0 > prev_early_rgb.0 && prev_early_rgb.0 > prev_mid_rgb.0);
    assert!(prev_mid_rgb.0 > prev_late_rgb.0 && prev_late_rgb.0 > prev_after_rgb.0);
    assert!(prev_before_rgb.2 < prev_early_rgb.2 && prev_early_rgb.2 < prev_mid_rgb.2);
    assert!(prev_mid_rgb.2 < prev_late_rgb.2 && prev_late_rgb.2 < prev_after_rgb.2);

    // 2. FFmpeg 書き出し計画と実 MP4 書き出しの検証
    let export_spec = VideoExportSpec {
        output_path: out_mp4.to_string_lossy().to_string(),
        width: 320,
        height: 180,
        fps: 30,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let plan = flows
        .plan_video_export(project_id, &export_spec)
        .expect("plan export");
    assert!(
        plan.filter_complex.contains("tpad=stop_mode=clone"),
        "同トラック隣接クロスディゾルブでは前クリップ最終コマ保持 tpad が含まれるべき:\n{}",
        plan.filter_complex
    );

    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let outcome = flows
        .export_video(project_id, &export_spec)
        .expect("export mp4 with cross dissolve");
    assert!(outcome.executed_ffmpeg);
    assert!(out_mp4.is_file());

    let exp_before = center_rgb(&extract_mp4_frame(&out_mp4, 1_800));
    let exp_cut = center_rgb(&extract_mp4_frame(&out_mp4, 2_000));
    let exp_early = center_rgb(&extract_mp4_frame(&out_mp4, 2_050));
    let exp_mid = center_rgb(&extract_mp4_frame(&out_mp4, 2_300));
    let exp_late = center_rgb(&extract_mp4_frame(&out_mp4, 2_550));
    let exp_after = center_rgb(&extract_mp4_frame(&out_mp4, 2_800));

    let min_clip_luma = bt709_luma(exp_before).min(bt709_luma(exp_after));
    for (label, rgb) in [
        ("2000ms(cut)", exp_cut),
        ("2050ms(+50ms)", exp_early),
        ("2300ms(mid)", exp_mid),
        ("2550ms(+550ms)", exp_late),
    ] {
        let luma = bt709_luma(rgb);
        assert!(
            luma >= min_clip_luma * 0.80,
            "書き出し動画の {label} で暗転が発生している: rgb={rgb:?}, luma={luma:.1}, min_clip_luma={min_clip_luma:.1}"
        );
        let energy = rgb.0 + rgb.1 + rgb.2;
        assert!(
            energy >= 210.0,
            "書き出し動画の {label} で合計輝度が暗く落ち込んでいる: rgb={rgb:?}, sum={energy:.1}"
        );
    }

    // 書き出し動画の遷移区間が赤→青へ滑らかに単調推移すること
    assert!(
        exp_before.0 >= exp_early.0
            && exp_early.0 > exp_mid.0 + 30.0
            && exp_mid.0 > exp_late.0 + 30.0
            && exp_late.0 >= exp_after.0,
        "書き出し動画の赤チャンネルが単調減少していない: before={exp_before:?}, early={exp_early:?}, mid={exp_mid:?}, late={exp_late:?}, after={exp_after:?}"
    );
    assert!(
        exp_before.2 <= exp_early.2
            && exp_early.2 + 30.0 < exp_mid.2
            && exp_mid.2 + 30.0 < exp_late.2
            && exp_late.2 <= exp_after.2,
        "書き出し動画の青チャンネルが単調増加していない: before={exp_before:?}, early={exp_early:?}, mid={exp_mid:?}, late={exp_late:?}, after={exp_after:?}"
    );

    // 確認用静止画（プレビュー PNG）と書き出し MP4 の中間フレームが一致すること
    assert!(
        (exp_mid.0 - prev_mid_rgb.0).abs() <= 14.0
            && (exp_mid.1 - prev_mid_rgb.1).abs() <= 14.0
            && (exp_mid.2 - prev_mid_rgb.2).abs() <= 14.0,
        "中間フレームでプレビューと書き出しが乖離している: preview={prev_mid_rgb:?}, export={exp_mid:?}"
    );
}

#[test]
fn scenario_styled_cross_dissolve_across_landscape_and_portrait_contain_clips_matches_preview_and_export(
) {
    let dir = TempScenarioDir::new("styled_contain_dissolve");
    let landscape_red = dir.path("landscape_red.png");
    let portrait_blue = dir.path("portrait_blue.png");
    let out_mp4 = dir.path("styled_contain.mp4");

    write_solid_png(&landscape_red, 320, 180, [240, 40, 40]);
    write_solid_png(&portrait_blue, 100, 180, [40, 40, 240]);

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    let project_id = "proj_styled_contain_dissolve";
    flows
        .initialize_timeline(project_id.to_string(), 320, 180, 30)
        .expect("init timeline");
    flows
        .add_clip(
            project_id,
            "v1",
            make_clip(
                "clip_land",
                "Landscape Red",
                &landscape_red,
                0,
                1_500,
                None,
                Some(ClipFitMode::Contain),
            ),
            ClipPlacementMode::Append,
        )
        .expect("add landscape clip");
    flows
        .add_clip(
            project_id,
            "v1",
            make_clip(
                "clip_port",
                "Portrait Blue",
                &portrait_blue,
                1_500,
                1_500,
                None,
                Some(ClipFitMode::Contain),
            ),
            ClipPlacementMode::Append,
        )
        .expect("add portrait clip");
    flows
        .set_styled_transition(
            project_id,
            StyledTransitionSpec::new("clip_port", TransitionStyle::CrossDissolve, 600),
        )
        .expect("attach styled cross_dissolve");

    let preview_mid = flows
        .render_timeline_frame(project_id, 1_800, None, "#000000".to_string())
        .expect("render preview midpoint");
    let prev_img = decode_png(&preview_mid.bytes);
    let prev_center = center_rgb(&prev_img);
    let prev_pillar = mean_rgb_in_box(&prev_img, 10, 60, 60, 120);

    // 中央は赤+青の 50/50 合成、左右余白は赤が黒へ 50% 滑らかにフェードアウト
    assert!(
        (prev_center.0 - 140.0).abs() <= 8.0 && (prev_center.2 - 140.0).abs() <= 8.0,
        "Styled CrossDissolve 中央のプレビュー合成が不正: {prev_center:?}"
    );
    assert!(
        (prev_pillar.0 - 120.0).abs() <= 8.0 && prev_pillar.2 < 30.0,
        "Styled CrossDissolve 左右余白のプレビュー減衰が不正: {prev_pillar:?}"
    );

    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let export_spec = VideoExportSpec {
        output_path: out_mp4.to_string_lossy().to_string(),
        width: 320,
        height: 180,
        fps: 30,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let outcome = flows
        .export_video(project_id, &export_spec)
        .expect("export styled contain cross dissolve");
    assert!(outcome.executed_ffmpeg);

    let exp_img = extract_mp4_frame(&out_mp4, 1_800);
    let exp_center = center_rgb(&exp_img);
    let exp_pillar = mean_rgb_in_box(&exp_img, 10, 60, 60, 120);

    assert!(
        (exp_center.0 - prev_center.0).abs() <= 16.0
            && (exp_center.2 - prev_center.2).abs() <= 16.0,
        "中央領域でプレビューと書き出しが一致していない: preview={prev_center:?}, export={exp_center:?}"
    );
    assert!(
        (exp_pillar.0 - prev_pillar.0).abs() <= 16.0 && exp_pillar.2 < 35.0,
        "左右余白でプレビューと書き出しが一致していない: preview={prev_pillar:?}, export={exp_pillar:?}"
    );
}

#[test]
fn scenario_standalone_intro_fade_and_explicit_dip_to_black_preserve_expected_behavior() {
    let dir = TempScenarioDir::new("standalone_and_dip");
    let green_png = dir.path("clip_green.png");
    let yellow_png = dir.path("clip_yellow.png");
    let out_mp4 = dir.path("standalone_and_dip.mp4");

    write_solid_png(&green_png, 320, 180, [0, 220, 0]);
    write_solid_png(&yellow_png, 320, 180, [220, 220, 0]);

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    let project_id = "proj_standalone_and_dip";
    flows
        .initialize_timeline(project_id.to_string(), 320, 180, 30)
        .expect("init timeline");
    // 先頭クリップ（前クリップなし）の CrossDissolve は黒背景からのフェードインとして機能する
    flows
        .add_clip(
            project_id,
            "v1",
            make_clip(
                "clip_intro",
                "Intro Green",
                &green_png,
                0,
                1_500,
                Some(TransitionSpec {
                    kind: TransitionKind::CrossDissolve,
                    duration_ms: 600,
                }),
                None,
            ),
            ClipPlacementMode::Append,
        )
        .expect("add intro clip");
    // 明示的な DipToBlack はつなぎ目直後で意図どおり暗転から立ち上がる
    flows
        .add_clip(
            project_id,
            "v1",
            make_clip(
                "clip_dip",
                "Dip Yellow",
                &yellow_png,
                1_500,
                1_500,
                Some(TransitionSpec {
                    kind: TransitionKind::DipToBlack,
                    duration_ms: 600,
                }),
                None,
            ),
            ClipPlacementMode::Append,
        )
        .expect("add dip clip");

    let intro_mid = center_rgb(&decode_png(
        &flows
            .render_timeline_frame(project_id, 300, None, "#000000".to_string())
            .expect("preview intro mid")
            .bytes,
    ));
    let intro_full = center_rgb(&decode_png(
        &flows
            .render_timeline_frame(project_id, 1_000, None, "#000000".to_string())
            .expect("preview intro full")
            .bytes,
    ));
    let dip_early = center_rgb(&decode_png(
        &flows
            .render_timeline_frame(project_id, 1_550, None, "#000000".to_string())
            .expect("preview dip early")
            .bytes,
    ));

    assert!(
        (intro_mid.1 - 110.0).abs() <= 8.0 && intro_full.1 > 210.0,
        "先頭単独クリップのフェードインがプレビューで機能していない: mid={intro_mid:?}, full={intro_full:?}"
    );
    assert!(
        dip_early.0 < 40.0 && dip_early.1 < 40.0,
        "明示的な DipToBlack ではつなぎ目直後が暗く立ち上がるべき: dip_early={dip_early:?}"
    );

    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let export_spec = VideoExportSpec {
        output_path: out_mp4.to_string_lossy().to_string(),
        width: 320,
        height: 180,
        fps: 30,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let outcome = flows
        .export_video(project_id, &export_spec)
        .expect("export standalone and dip");
    assert!(outcome.executed_ffmpeg);

    let exp_intro_mid = center_rgb(&extract_mp4_frame(&out_mp4, 300));
    let exp_intro_full = center_rgb(&extract_mp4_frame(&out_mp4, 1_000));
    let exp_dip_early = center_rgb(&extract_mp4_frame(&out_mp4, 1_550));

    assert!(
        (exp_intro_mid.1 - 110.0).abs() <= 16.0 && exp_intro_full.1 > 205.0,
        "書き出し動画の先頭単独フェードインが不正: mid={exp_intro_mid:?}, full={exp_intro_full:?}"
    );
    assert!(
        exp_dip_early.0 < 45.0 && exp_dip_early.1 < 45.0,
        "書き出し動画の明示的 DipToBlack が暗転から立ち上がっていない: dip_early={exp_dip_early:?}"
    );
}
