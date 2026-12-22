//! 利用者シナリオ: スライド・黒ディップ・ホワイトフラッシュ切り替えのプレビュー／書き出し一致（Issue #210）。
//!
//! 同じビデオトラック上で隣接する 2 クリップのつなぎ目に
//! `Slide`・`DipToBlack` / `DipBlack`・`WhiteFlash`（および `AngledWipe`）を設定したとき、
//! 確認用静止画（`render_timeline_frame` PNG）と実書き出し動画（`export_video` MP4）の
//! 序盤・中盤・終盤の各時刻で境界位置・輝度・画素が一致することを実画像・実 FFmpeg で検証する。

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
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, StyledTransitionSpec,
    TimelineClip, TransitionKind, TransitionSpec, TransitionStyle, VideoExportSpec,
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
            "shitateya_transition_parity_{label}_{}_{}",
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

/// 暖色系の縦縞＋緩やかな縦グラデーション素材（境界ずれや半透明混色を即座に検知できる）。
fn write_warm_pattern_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let r = if (x / 32).is_multiple_of(2) { 225 } else { 185 };
            let g = 55 + ((y * 50) / height.max(1)) as u8;
            let b = 30;
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    img.save(path).expect("save warm pattern png");
}

/// 寒色系の横縞＋緩やかな横グラデーション素材。
fn write_cool_pattern_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let r = 30;
            let g = 95 + ((x * 65) / width.max(1)) as u8;
            let b = if (y / 30).is_multiple_of(2) { 225 } else { 175 };
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    img.save(path).expect("save cool pattern png");
}

fn make_clip(
    id: &str,
    name: &str,
    source_path: &Path,
    start_ms: u32,
    duration_ms: u32,
    transition_in: Option<TransitionSpec>,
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
        fit_mode: None,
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

fn mean_luma(img: &RgbaImage) -> f64 {
    let mut sum = 0.0;
    let mut count = 0u64;
    for px in img.pixels() {
        sum += 0.2126 * f64::from(px[0]) + 0.7152 * f64::from(px[1]) + 0.0722 * f64::from(px[2]);
        count += 1;
    }
    sum / count.max(1) as f64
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

fn rgb_psnr_and_mae(a: &RgbaImage, b: &RgbaImage) -> (f64, f64) {
    assert_eq!(
        a.dimensions(),
        b.dimensions(),
        "frame dimensions must match"
    );
    let mut sq_err = 0.0;
    let mut abs_err = 0.0;
    let mut samples = 0u64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let diff = f64::from(pa[ch]) - f64::from(pb[ch]);
            sq_err += diff * diff;
            abs_err += diff.abs();
            samples += 1;
        }
    }
    let n = samples.max(1) as f64;
    let mse = sq_err / n;
    let mae = abs_err / n;
    let psnr = if mse <= 1e-12 {
        99.0
    } else {
        10.0 * (255.0_f64 * 255.0 / mse).log10()
    };
    (psnr, mae)
}

#[test]
fn scenario_slide_transition_matches_preview_and_export_across_transition_window() {
    let dir = TempScenarioDir::new("slide");
    let clip_a_png = dir.path("clip_a_warm.png");
    let clip_b_png = dir.path("clip_b_cool.png");
    let out_mp4 = dir.path("slide_parity.mp4");

    write_warm_pattern_png(&clip_a_png, 320, 180);
    write_cool_pattern_png(&clip_b_png, 320, 180);

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    let project_id = "proj_slide_parity";
    flows
        .initialize_timeline(project_id.to_string(), 320, 180, 30)
        .expect("init timeline");
    flows
        .add_clip(
            project_id,
            "v1",
            make_clip("clip_a", "Warm Clip A", &clip_a_png, 0, 1_200, None),
            ClipPlacementMode::Append,
        )
        .expect("add clip A");
    flows
        .add_clip(
            project_id,
            "v1",
            make_clip(
                "clip_b",
                "Cool Clip B",
                &clip_b_png,
                1_200,
                1_200,
                Some(TransitionSpec {
                    kind: TransitionKind::Slide,
                    duration_ms: 800,
                }),
            ),
            ClipPlacementMode::Append,
        )
        .expect("add clip B");

    // 序盤(25% = +200ms, 境界x=240)・中盤(50% = +400ms, 境界x=160)・終盤(75% = +600ms, 境界x=80)
    let sample_points = [
        ("quarter", 1_400u32, 240u32),
        ("midpoint", 1_600u32, 160u32),
        ("three_quarter", 1_800u32, 80u32),
    ];

    let mut previews = Vec::new();
    for (label, time_ms, expected_boundary_x) in sample_points {
        let rendered = flows
            .render_timeline_frame(project_id, time_ms, None, "#000000".to_string())
            .expect("render preview frame");
        assert_eq!(
            rendered.active_clip_ids,
            vec!["clip_a".to_string(), "clip_b".to_string()],
            "スライド途中({label})は前後 2 クリップが有効であるべき"
        );
        let img = decode_png(&rendered.bytes);
        // 境界より左は暖色クリップ A のみ、右は寒色クリップ B のみ（半透明クロスディゾルブにならない）
        let left_rgb = mean_rgb_in_box(&img, 10, 40, expected_boundary_x - 10, 140);
        let right_rgb = mean_rgb_in_box(&img, expected_boundary_x + 10, 40, 310, 140);
        assert!(
            left_rgb.0 > 175.0 && left_rgb.2 < 45.0,
            "プレビュー {label} の左側が前クリップ A のままになっていない: {left_rgb:?}"
        );
        assert!(
            right_rgb.0 < 45.0 && right_rgb.2 > 170.0,
            "プレビュー {label} の右側が次クリップ B になっていない: {right_rgb:?}"
        );
        previews.push((label, time_ms, expected_boundary_x, img));
    }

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
        .expect("export slide mp4");
    assert!(outcome.executed_ffmpeg);

    for (label, time_ms, expected_boundary_x, preview_img) in previews {
        let export_img = extract_mp4_frame(&out_mp4, time_ms);
        let exp_left = mean_rgb_in_box(&export_img, 10, 40, expected_boundary_x - 10, 140);
        let exp_right = mean_rgb_in_box(&export_img, expected_boundary_x + 10, 40, 310, 140);
        assert!(
            exp_left.0 > 170.0 && exp_left.2 < 50.0,
            "書き出し {label} の左側が前クリップ A になっていない: {exp_left:?}"
        );
        assert!(
            exp_right.0 < 50.0 && exp_right.2 > 165.0,
            "書き出し {label} の右側が次クリップ B になっていない: {exp_right:?}"
        );

        let (psnr, mae) = rgb_psnr_and_mae(&preview_img, &export_img);
        assert!(
            psnr >= 30.0 && mae <= 4.5,
            "スライド {label} ({time_ms}ms) でプレビューと書き出しが乖離: PSNR={psnr:.2}dB, MAE={mae:.2}"
        );
    }
}

#[test]
fn scenario_dip_to_black_and_styled_dip_black_match_preview_and_export_without_double_darkening() {
    for use_styled in [false, true] {
        let mode_label = if use_styled {
            "styled_dip_black"
        } else {
            "dip_to_black"
        };
        let dir = TempScenarioDir::new(mode_label);
        let clip_a_png = dir.path("clip_a_warm.png");
        let clip_b_png = dir.path("clip_b_cool.png");
        let out_mp4 = dir.path(&format!("{mode_label}.mp4"));

        write_warm_pattern_png(&clip_a_png, 320, 180);
        write_cool_pattern_png(&clip_b_png, 320, 180);

        let repo = InMemoryTimelineRepository::default();
        let exporter = FfmpegVideoExporter;
        let renderer = RealTimelineFrameRenderer;
        let flows = TimelineFlows::new(&repo, &exporter, &renderer);

        let project_id = format!("proj_{mode_label}_parity");
        flows
            .initialize_timeline(project_id.to_string(), 320, 180, 30)
            .expect("init timeline");
        flows
            .add_clip(
                &project_id,
                "v1",
                make_clip("clip_a", "Warm Clip A", &clip_a_png, 0, 1_200, None),
                ClipPlacementMode::Append,
            )
            .expect("add clip A");
        flows
            .add_clip(
                &project_id,
                "v1",
                make_clip(
                    "clip_b",
                    "Cool Clip B",
                    &clip_b_png,
                    1_200,
                    1_200,
                    if use_styled {
                        None
                    } else {
                        Some(TransitionSpec {
                            kind: TransitionKind::DipToBlack,
                            duration_ms: 800,
                        })
                    },
                ),
                ClipPlacementMode::Append,
            )
            .expect("add clip B");
        if use_styled {
            flows
                .set_styled_transition(
                    &project_id,
                    StyledTransitionSpec::new("clip_b", TransitionStyle::DipBlack, 800),
                )
                .expect("attach styled dip_black");
        }

        let full_b = decode_png(
            &flows
                .render_timeline_frame(&project_id, 2_200, None, "#000000".to_string())
                .expect("render full clip B")
                .bytes,
        );
        let full_luma = mean_luma(&full_b);

        let sample_points = [
            ("quarter", 1_400u32, 0.25f64),
            ("midpoint", 1_600u32, 0.50f64),
            ("three_quarter", 1_800u32, 0.75f64),
        ];
        let previews: Vec<_> = sample_points
            .iter()
            .map(|&(label, time_ms, progress)| {
                let img = decode_png(
                    &flows
                        .render_timeline_frame(&project_id, time_ms, None, "#000000".to_string())
                        .expect("render preview dip")
                        .bytes,
                );
                let luma = mean_luma(&img);
                let expected_luma = full_luma * progress;
                assert!(
                    (luma - expected_luma).abs() <= 3.0,
                    "{mode_label} プレビュー {label} の輝度が線形立ち上がりから外れている: actual={luma:.2}, expected={expected_luma:.2}"
                );
                (label, time_ms, progress, img, luma)
            })
            .collect();

        if !FfmpegVideoExporter::is_ffmpeg_available() {
            continue;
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
            .export_video(&project_id, &export_spec)
            .expect("export dip mp4");
        assert!(outcome.executed_ffmpeg);

        for (label, time_ms, progress, preview_img, preview_luma) in previews {
            let export_img = extract_mp4_frame(&out_mp4, time_ms);
            let export_luma = mean_luma(&export_img);
            let expected_luma = full_luma * progress;
            assert!(
                (export_luma - preview_luma).abs() <= 4.0
                    && (export_luma - expected_luma).abs() <= 4.5,
                "{mode_label} {label} ({time_ms}ms) で書き出し輝度が二重暗転または乖離: preview={preview_luma:.2}, export={export_luma:.2}, expected={expected_luma:.2}"
            );
            let (psnr, mae) = rgb_psnr_and_mae(&preview_img, &export_img);
            assert!(
                psnr >= 30.0 && mae <= 4.5,
                "{mode_label} {label} ({time_ms}ms) でプレビューと書き出しが乖離: PSNR={psnr:.2}dB, MAE={mae:.2}"
            );
        }
    }
}

#[test]
fn scenario_white_flash_matches_preview_and_export_without_white_blowout() {
    let dir = TempScenarioDir::new("white_flash");
    let clip_a_png = dir.path("clip_a_warm.png");
    let clip_b_png = dir.path("clip_b_cool.png");
    let out_mp4 = dir.path("white_flash_parity.mp4");

    write_warm_pattern_png(&clip_a_png, 320, 180);
    write_cool_pattern_png(&clip_b_png, 320, 180);

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    let project_id = "proj_white_flash_parity";
    flows
        .initialize_timeline(project_id.to_string(), 320, 180, 30)
        .expect("init timeline");
    flows
        .add_clip(
            project_id,
            "v1",
            make_clip("clip_a", "Warm Clip A", &clip_a_png, 0, 1_200, None),
            ClipPlacementMode::Append,
        )
        .expect("add clip A");
    flows
        .add_clip(
            project_id,
            "v1",
            make_clip("clip_b", "Cool Clip B", &clip_b_png, 1_200, 1_200, None),
            ClipPlacementMode::Append,
        )
        .expect("add clip B");
    flows
        .set_styled_transition(
            project_id,
            StyledTransitionSpec::new("clip_b", TransitionStyle::WhiteFlash, 800),
        )
        .expect("attach white_flash");

    let full_b = decode_png(
        &flows
            .render_timeline_frame(project_id, 2_200, None, "#000000".to_string())
            .expect("render full clip B")
            .bytes,
    );
    let full_luma = mean_luma(&full_b);

    let sample_points = [
        ("quarter", 1_400u32, 0.25f64),
        ("midpoint", 1_600u32, 0.50f64),
        ("three_quarter", 1_800u32, 0.75f64),
    ];
    let previews: Vec<_> = sample_points
        .iter()
        .map(|&(label, time_ms, progress)| {
            let img = decode_png(
                &flows
                    .render_timeline_frame(project_id, time_ms, None, "#000000".to_string())
                    .expect("render preview white flash")
                    .bytes,
            );
            let luma = mean_luma(&img);
            let hold = shitateya_core::features::timeline::domain::transitions::WHITE_FLASH_HOLD_RATIO;
            let effective_p = ((progress - hold) / (1.0 - hold)).clamp(0.0, 1.0);
            let expected_luma = 255.0 * (1.0 - effective_p) + full_luma * effective_p;
            assert!(
                (luma - expected_luma).abs() <= 3.0,
                "white_flash プレビュー {label} の輝度が期待値から外れている: actual={luma:.2}, expected={expected_luma:.2}"
            );
            (label, time_ms, progress, img, luma)
        })
        .collect();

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
        .expect("export white flash mp4");
    assert!(outcome.executed_ffmpeg);

    for (label, time_ms, progress, preview_img, preview_luma) in previews {
        let export_img = extract_mp4_frame(&out_mp4, time_ms);
        let export_luma = mean_luma(&export_img);
        let hold = shitateya_core::features::timeline::domain::transitions::WHITE_FLASH_HOLD_RATIO;
        let effective_p = ((progress - hold) / (1.0 - hold)).clamp(0.0, 1.0);
        let expected_luma = 255.0 * (1.0 - effective_p) + full_luma * effective_p;
        assert!(
            (export_luma - preview_luma).abs() <= 4.0
                && (export_luma - expected_luma).abs() <= 4.5,
            "white_flash {label} ({time_ms}ms) で白飛びまたは乖離: preview={preview_luma:.2}, export={export_luma:.2}, expected={expected_luma:.2}"
        );
        let (psnr, mae) = rgb_psnr_and_mae(&preview_img, &export_img);
        assert!(
            psnr >= 30.0 && mae <= 4.5,
            "white_flash {label} ({time_ms}ms) でプレビューと書き出しが乖離: PSNR={psnr:.2}dB, MAE={mae:.2}"
        );
    }
}

#[test]
fn scenario_angled_wipe_matches_preview_and_export() {
    let dir = TempScenarioDir::new("angled_wipe");
    let clip_a_png = dir.path("clip_a_warm.png");
    let clip_b_png = dir.path("clip_b_cool.png");
    let out_mp4 = dir.path("angled_wipe_parity.mp4");

    write_warm_pattern_png(&clip_a_png, 320, 180);
    write_cool_pattern_png(&clip_b_png, 320, 180);

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    let project_id = "proj_angled_wipe_parity";
    flows
        .initialize_timeline(project_id.to_string(), 320, 180, 30)
        .expect("init timeline");
    flows
        .add_clip(
            project_id,
            "v1",
            make_clip("clip_a", "Warm Clip A", &clip_a_png, 0, 1_200, None),
            ClipPlacementMode::Append,
        )
        .expect("add clip A");
    flows
        .add_clip(
            project_id,
            "v1",
            make_clip("clip_b", "Cool Clip B", &clip_b_png, 1_200, 1_200, None),
            ClipPlacementMode::Append,
        )
        .expect("add clip B");
    let mut wipe = StyledTransitionSpec::new("clip_b", TransitionStyle::AngledWipe, 800);
    wipe.angle_deg = Some(45.0);
    flows
        .set_styled_transition(project_id, wipe)
        .expect("attach angled_wipe");

    let preview_mid = decode_png(
        &flows
            .render_timeline_frame(project_id, 1_600, None, "#000000".to_string())
            .expect("render preview wipe mid")
            .bytes,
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
        .expect("export angled wipe mp4");
    assert!(outcome.executed_ffmpeg);

    let export_mid = extract_mp4_frame(&out_mp4, 1_600);
    let (psnr, mae) = rgb_psnr_and_mae(&preview_mid, &export_mid);
    assert!(
        psnr >= 28.0 && mae <= 6.0,
        "angled_wipe 中間フレームでプレビューと書き出しが乖離: PSNR={psnr:.2}dB, MAE={mae:.2}"
    );
}
