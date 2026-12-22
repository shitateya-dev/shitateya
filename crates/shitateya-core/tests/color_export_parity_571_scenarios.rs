//! 利用者シナリオ: クリップ色調補正の確認フレームと書き出し動画の色味を全 7 項目で一致させる（Issue #571）。
//!
//! 実 PNG 確認再生（`RealTimelineFrameRenderer`）・`.sht` 保存再読込・スマートレンダーキャッシュ・
//! 実 FFmpeg MP4 書き出しとフレーム抽出を用い、露出・コントラスト・彩度・色温度・色かぶり・暗部・明部の
//! 全 7 項目で単一評価器一致（二重適用なし・青かぶり解消・他表現との共存）を検証する。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    apply_base_color_adjustment_rgba, AudioMixPreset, ClipColorAdjustment, ClipPlacementMode,
    ClipTransform, EncoderSpeed, ExportQuality, PreviewCachePlanner, PreviewCacheSegmentState,
    SubtitleAnimation, SubtitleCue, SubtitlePosition, SubtitleStyle, TimelineClip, TransitionKind,
    TransitionSpec, VideoEncodingSettings, VideoExportSpec, PREVIEW_CACHE_SEGMENT_DURATION_MS,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

const CANVAS_W: u32 = 320;
const CANVAS_H: u32 = 180;
const FPS: u32 = 8;

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_color_parity_571_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        fs::create_dir_all(&root).expect("create temp scenario dir");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

const CHART_PATCHES: [[u8; 3]; 8] = [
    // 上段: 暗部・中間調・明部・ニュートラルウォーム
    [40, 40, 40],
    [128, 128, 128],
    [216, 216, 216],
    [176, 152, 136],
    // 下段: 赤・緑・青・アンバー
    [180, 72, 68],
    [72, 168, 84],
    [68, 96, 184],
    [204, 160, 72],
];

fn write_color_chart_png(path: &Path) {
    let mut img = RgbaImage::new(CANVAS_W, CANVAS_H);
    let patch_w = CANVAS_W / 4;
    let patch_h = CANVAS_H / 2;
    for y in 0..CANVAS_H {
        let row = (y / patch_h).min(1) as usize;
        for x in 0..CANVAS_W {
            let col = (x / patch_w).min(3) as usize;
            let [r, g, b] = CHART_PATCHES[row * 4 + col];
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    img.save(path).expect("save color chart png");
}

fn write_color_chart_mp4(chart_png: &Path, mp4_path: &Path, duration_sec: f64) {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg available");
    let out = Command::new(&ffmpeg.path)
        .args([
            "-y",
            "-v",
            "error",
            "-loop",
            "1",
            "-t",
            &format!("{duration_sec:.3}"),
            "-i",
            chart_png.to_str().expect("utf8 chart path"),
            "-r",
            &FPS.to_string(),
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "14",
            "-pix_fmt",
            "yuv420p",
            mp4_path.to_str().expect("utf8 mp4 path"),
        ])
        .output()
        .expect("generate color chart mp4");
    assert!(
        out.status.success(),
        "failed to generate color chart mp4: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn write_transparent_badge_png(path: &Path) {
    let mut img = RgbaImage::from_pixel(CANVAS_W, CANVAS_H, Rgba([0, 0, 0, 0]));
    // 右上隅だけに不透明バッジを描き、それ以外は完全透明（alpha=0）とする。
    for y in 12..44 {
        for x in 236..304 {
            let is_border = !(240..300).contains(&x) || !(16..40).contains(&y);
            let px = if is_border {
                Rgba([250, 250, 250, 255])
            } else {
                Rgba([220, 64, 80, 255])
            };
            img.put_pixel(x, y, px);
        }
    }
    img.save(path).expect("save transparent badge png");
}

fn decode_png_rgba(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .expect("decode png bytes")
        .to_rgba8()
}

fn extract_mp4_frame_rgba(mp4_path: &Path, frame_index: u64) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg available");
    let out = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-i",
            mp4_path.to_str().expect("utf8 mp4 path"),
            "-vf",
            &format!("select=eq(n\\,{frame_index})"),
            "-vframes",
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
        out.status.success() && !out.stdout.is_empty(),
        "ffmpeg frame extraction failed for frame {frame_index}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    decode_png_rgba(&out.stdout)
}

fn high_fidelity_encoding() -> VideoEncodingSettings {
    VideoEncodingSettings {
        quality: ExportQuality::Master,
        crf: Some(12),
        encoder_preset: Some(EncoderSpeed::Ultrafast),
        ..VideoEncodingSettings::default()
    }
}

fn compute_psnr_and_mae(a: &RgbaImage, b: &RgbaImage) -> (f64, f64) {
    assert_eq!(a.dimensions(), b.dimensions(), "dimensions must match");
    let mut sq_err = 0.0_f64;
    let mut abs_err = 0.0_f64;
    let mut count = 0_u64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let diff = f64::from(pa[ch]) - f64::from(pb[ch]);
            sq_err += diff * diff;
            abs_err += diff.abs();
            count += 1;
        }
    }
    let mse = sq_err / (count.max(1) as f64);
    let mae = abs_err / (count.max(1) as f64);
    let psnr = if mse <= 1e-12 {
        99.0
    } else {
        10.0 * ((255.0_f64 * 255.0_f64) / mse).log10()
    };
    (psnr, mae)
}

fn patch_rgb_mean_diffs(a: &RgbaImage, b: &RgbaImage, patch_idx: usize) -> [f64; 3] {
    let row = (patch_idx / 4) as u32;
    let col = (patch_idx % 4) as u32;
    let x0 = col * (CANVAS_W / 4) + 12;
    let x1 = (col + 1) * (CANVAS_W / 4) - 12;
    let y0 = row * (CANVAS_H / 2) + 12;
    let y1 = (row + 1) * (CANVAS_H / 2) - 12;
    let mut sums = [0.0_f64; 3];
    let mut count = 0_u64;
    for y in y0..y1 {
        for x in x0..x1 {
            let pa = a.get_pixel(x, y);
            let pb = b.get_pixel(x, y);
            for ch in 0..3 {
                sums[ch] += f64::from(pb[ch]) - f64::from(pa[ch]);
            }
            count += 1;
        }
    }
    let n = count.max(1) as f64;
    [sums[0] / n, sums[1] / n, sums[2] / n]
}

fn mean_region_rgb(img: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> [f64; 3] {
    let mut sums = [0.0_f64; 3];
    let mut count = 0_u64;
    for y in y0..y1 {
        for x in x0..x1 {
            let p = img.get_pixel(x, y);
            for ch in 0..3 {
                sums[ch] += f64::from(p[ch]);
            }
            count += 1;
        }
    }
    let n = count.max(1) as f64;
    [sums[0] / n, sums[1] / n, sums[2] / n]
}

fn make_app_with_project(name: &str) -> (ShitateyaApp, String) {
    let app = ShitateyaApp::with_in_memory_presets();
    let canvas = CanvasSpec {
        width: CANVAS_W,
        height: CANVAS_H,
        fps: FPS,
        background_hex: "#141820".to_string(),
    };
    let project = app
        .create_project(name.to_string(), canvas, "gui")
        .expect("create project");
    (app, project.document.id)
}

fn maybe_dump_image(name: &str, img: &RgbaImage) {
    if let Ok(dir) = std::env::var("SHITATEYA_DUMP_571_DIR") {
        let out_dir = PathBuf::from(dir);
        fs::create_dir_all(&out_dir).expect("create dump dir");
        img.save(out_dir.join(name)).expect("save dump image");
    }
}

fn add_single_visual_clip(
    app: &ShitateyaApp,
    pid: &str,
    clip_id: &str,
    source_path: &Path,
    duration_ms: u32,
    adjustment: ClipColorAdjustment,
) {
    app.add_timeline_clip(
        pid,
        "v1",
        TimelineClip {
            id: clip_id.to_string(),
            name: clip_id.to_string(),
            source_path: source_path.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms,
            source_in_ms: 0,
            transform: ClipTransform::default(),
            adjustment,
            transition_in: None,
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
        },
        ClipPlacementMode::Append,
        "gui",
    )
    .expect("add clip");
}

#[test]
fn issue_571_compound_seven_field_parity_for_still_and_video() {
    if resolve_media_binary(MediaBinary::Ffmpeg).is_err() {
        eprintln!("skipping issue_571_compound_seven_field_parity_for_still_and_video: no ffmpeg");
        return;
    }
    let dir = TempDir::new("compound");
    let chart_png = dir.path("chart.png");
    let chart_mp4 = dir.path("chart.mp4");
    write_color_chart_png(&chart_png);
    write_color_chart_mp4(&chart_png, &chart_mp4, 1.0);

    // Issue #571 再現相当: 全 7 項目非ゼロ（強めの暖色・マゼンタ・暗部持ち上げ・明部抑制・露出・コントラスト・彩度）
    let compound_adj = ClipColorAdjustment {
        exposure: 0.45,
        contrast: 0.35,
        highlights: -0.35,
        shadows: 0.40,
        saturation: 0.25,
        temperature: 0.55,
        tint: -0.30,
    };

    // 無補正ベースライン PNG（変化が実際に起きたことを確認する負の検証用）
    let (base_app, base_pid) = make_app_with_project("baseline");
    add_single_visual_clip(
        &base_app,
        &base_pid,
        "c_base",
        &chart_png,
        500,
        ClipColorAdjustment::default(),
    );
    let ungraded_png = decode_png_rgba(
        &base_app
            .render_timeline_frame_at_index(&base_pid, 2, None)
            .expect("render baseline preview")
            .bytes,
    );
    maybe_dump_image("still_ungraded.png", &ungraded_png);

    // 静止画クリップ & 実動画 MP4 クリップの双方を検証
    for (kind, media_path) in [("still", &chart_png), ("video", &chart_mp4)] {
        let (app, pid) = make_app_with_project(&format!("compound_{kind}"));
        add_single_visual_clip(
            &app,
            &pid,
            "c_graded",
            media_path,
            500,
            compound_adj.clone(),
        );
        let export_mp4 = dir.path(&format!("out_{kind}.mp4"));
        let export_spec = VideoExportSpec {
            output_path: export_mp4.to_string_lossy().to_string(),
            width: CANVAS_W,
            height: CANVAS_H,
            fps: FPS,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        };
        let tl = app.get_timeline(&pid).expect("timeline");
        let plan = tl.build_render_plan(&export_spec).expect("render plan");
        assert!(
            plan.raw_rgba_stream_layer_indices().contains(&0),
            "[{kind}] primary color graded clip must stream via raw RGBA pipeline"
        );

        let outcome = app
            .export_video_with_encoding(&pid, &export_spec, &high_fidelity_encoding())
            .expect("export graded clip");
        assert!(outcome.executed_ffmpeg, "[{kind}] ffmpeg must execute");
        let args_joined = outcome.ffmpeg_args.join(" ");
        assert!(
            !args_joined.contains("colorbalance=") && !args_joined.contains("eq=brightness="),
            "[{kind}] FFmpeg approximate filters must be skipped when Rust bakes primary color"
        );

        let preview_png = decode_png_rgba(
            &app.render_timeline_frame_at_index(&pid, 2, None)
                .expect("render preview")
                .bytes,
        );
        let exported_frame = extract_mp4_frame_rgba(&export_mp4, 2);

        if kind == "still" {
            maybe_dump_image("still_preview_after.png", &preview_png);
            maybe_dump_image("still_mp4_after.png", &exported_frame);
        } else {
            maybe_dump_image("video_preview_after.png", &preview_png);
            maybe_dump_image("video_mp4_after.png", &exported_frame);
        }

        // 負の検証: 補正が実際に効いており、無変化のまま一致しているのではないこと
        let (_, change_mae) = compute_psnr_and_mae(&ungraded_png, &preview_png);
        assert!(
            change_mae >= 15.0,
            "[{kind}] color adjustment must visibly change frame (mae vs ungraded={change_mae:.2})"
        );

        // 確認 PNG vs 実 MP4 一致（修正前 v0.0.26: PSNR 22.71 dB / MAE 14.45 / 青差 +31）
        let (psnr, mae) = compute_psnr_and_mae(&preview_png, &exported_frame);
        assert!(
            psnr >= 36.0 && mae <= 2.5,
            "[{kind}] preview vs MP4 mismatch: PSNR={psnr:.2} dB (need >=36.0), MAE={mae:.2} (need <=2.5)"
        );

        // 暗部(0)・中間調(1)・明部(2)の全階調域で R/G/B チャンネル平均差 <= 3.0
        for (tone, patch_idx) in [("shadow", 0), ("midtone", 1), ("highlight", 2)] {
            let diffs = patch_rgb_mean_diffs(&preview_png, &exported_frame, patch_idx);
            let max_ch = diffs.iter().map(|d| d.abs()).fold(0.0_f64, f64::max);
            assert!(
                max_ch <= 3.0,
                "[{kind}][{tone}] RGB mean diff too large: {diffs:?} (need |diff|<=3.0)"
            );
        }

        // 単一パス検証（二重適用されていないこと）: 静止画について期待バッファと照合
        if kind == "still" {
            let mut expected = image::open(&chart_png).expect("open chart").to_rgba8();
            apply_base_color_adjustment_rgba(expected.as_mut(), &compound_adj);
            let (exp_psnr, exp_mae) = compute_psnr_and_mae(&expected, &exported_frame);
            assert!(
                exp_psnr >= 36.0 && exp_mae <= 2.5,
                "[still] exported frame drifted from single-pass reference (no double apply): PSNR={exp_psnr:.2}, MAE={exp_mae:.2}"
            );
        }
    }
}

#[test]
fn issue_571_extreme_opposite_signs_and_individual_fields() {
    if resolve_media_binary(MediaBinary::Ffmpeg).is_err() {
        eprintln!("skipping issue_571_extreme_opposite_signs_and_individual_fields: no ffmpeg");
        return;
    }
    let dir = TempDir::new("extremes");
    let chart_png = dir.path("chart.png");
    write_color_chart_png(&chart_png);

    let (base_app, base_pid) = make_app_with_project("base");
    add_single_visual_clip(
        &base_app,
        &base_pid,
        "c_base",
        &chart_png,
        375,
        ClipColorAdjustment::default(),
    );
    let ungraded_png = decode_png_rgba(
        &base_app
            .render_timeline_frame_at_index(&base_pid, 1, None)
            .expect("render ungraded")
            .bytes,
    );

    let cases: [(&str, ClipColorAdjustment); 7] = [
        (
            "warm_magenta",
            ClipColorAdjustment {
                temperature: 0.8,
                tint: -0.6,
                ..ClipColorAdjustment::default()
            },
        ),
        (
            "cool_green",
            ClipColorAdjustment {
                temperature: -0.8,
                tint: 0.6,
                ..ClipColorAdjustment::default()
            },
        ),
        (
            "exposure_only",
            ClipColorAdjustment {
                exposure: 0.7,
                ..ClipColorAdjustment::default()
            },
        ),
        (
            "contrast_only",
            ClipColorAdjustment {
                contrast: 0.6,
                ..ClipColorAdjustment::default()
            },
        ),
        (
            "saturation_only",
            ClipColorAdjustment {
                saturation: 0.7,
                ..ClipColorAdjustment::default()
            },
        ),
        (
            "shadows_only",
            ClipColorAdjustment {
                shadows: 0.6,
                ..ClipColorAdjustment::default()
            },
        ),
        (
            "highlights_only",
            ClipColorAdjustment {
                highlights: -0.6,
                ..ClipColorAdjustment::default()
            },
        ),
    ];

    for (label, adj) in cases {
        let (app, pid) = make_app_with_project(label);
        add_single_visual_clip(&app, &pid, "c_case", &chart_png, 375, adj);
        let export_mp4 = dir.path(&format!("{label}.mp4"));
        let outcome = app
            .export_video_with_encoding(
                &pid,
                &VideoExportSpec {
                    output_path: export_mp4.to_string_lossy().to_string(),
                    width: CANVAS_W,
                    height: CANVAS_H,
                    fps: FPS,
                    mix_preset: AudioMixPreset::FullMix,
                    include_subtitles: false,
                },
                &high_fidelity_encoding(),
            )
            .expect("export case");
        assert!(outcome.executed_ffmpeg);

        let preview = decode_png_rgba(
            &app.render_timeline_frame_at_index(&pid, 1, None)
                .expect("preview")
                .bytes,
        );
        let exported = extract_mp4_frame_rgba(&export_mp4, 1);

        let (_, delta_mae) = compute_psnr_and_mae(&ungraded_png, &preview);
        assert!(
            delta_mae >= 4.0,
            "[{label}] adjustment must visibly affect image (mae vs ungraded={delta_mae:.2})"
        );

        let (psnr, mae) = compute_psnr_and_mae(&preview, &exported);
        assert!(
            psnr >= 35.0 && mae <= 2.5,
            "[{label}] preview vs MP4 mismatch: PSNR={psnr:.2} dB (need >=35.0), MAE={mae:.2} (need <=2.5)"
        );

        for patch_idx in 0..CHART_PATCHES.len() {
            let diffs = patch_rgb_mean_diffs(&preview, &exported, patch_idx);
            let max_ch = diffs.iter().map(|d| d.abs()).fold(0.0_f64, f64::max);
            assert!(
                max_ch <= 4.0,
                "[{label}][patch {patch_idx}] channel mean diff too large: {diffs:?} (need |diff|<=4.0)"
            );
        }
    }
}

#[test]
fn issue_571_mixed_timeline_reload_cache_reset_and_alpha_protection() {
    if resolve_media_binary(MediaBinary::Ffmpeg).is_err() {
        eprintln!(
            "skipping issue_571_mixed_timeline_reload_cache_reset_and_alpha_protection: no ffmpeg"
        );
        return;
    }
    let dir = TempDir::new("mixed");
    let chart_png = dir.path("chart.png");
    let badge_png = dir.path("badge.png");
    write_color_chart_png(&chart_png);
    write_transparent_badge_png(&badge_png);

    // 透明画素保護の直接検証（alpha=0 の画素は RGB も alpha も不変）
    let mut badge_raw = image::open(&badge_png).expect("open badge").to_rgba8();
    let before_zero = *badge_raw.get_pixel(10, 10);
    assert_eq!(before_zero[3], 0);
    let strong_adj = ClipColorAdjustment {
        exposure: 0.6,
        contrast: 0.4,
        highlights: -0.3,
        shadows: 0.4,
        saturation: 0.3,
        temperature: 0.7,
        tint: -0.45,
    };
    apply_base_color_adjustment_rgba(badge_raw.as_mut(), &strong_adj);
    assert_eq!(
        *badge_raw.get_pixel(10, 10),
        before_zero,
        "transparent alpha=0 pixel must remain completely untouched"
    );
    assert_eq!(badge_raw.get_pixel(260, 28)[3], 255);

    // 混在タイムライン: 色調補正クリップ → クロスディゾルブ → 無補正クリップ + 透過オーバーレイ + 日本語字幕
    let (app, pid) = make_app_with_project("mixed_timeline");
    app.add_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "c_graded".to_string(),
            name: "Graded".to_string(),
            source_path: chart_png.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 1_000,
            source_in_ms: 0,
            transform: ClipTransform::default(),
            adjustment: strong_adj.clone(),
            transition_in: None,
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
        },
        ClipPlacementMode::Append,
        "gui",
    )
    .expect("add graded clip");
    app.add_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "c_ungraded".to_string(),
            name: "Ungraded".to_string(),
            source_path: chart_png.to_string_lossy().to_string(),
            start_ms: 750,
            duration_ms: 1_000,
            source_in_ms: 0,
            transform: ClipTransform::default(),
            adjustment: ClipColorAdjustment::default(),
            transition_in: Some(TransitionSpec {
                kind: TransitionKind::CrossDissolve,
                duration_ms: 250,
            }),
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
        },
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add ungraded clip");
    app.add_timeline_clip(
        &pid,
        "v2",
        TimelineClip {
            id: "c_overlay".to_string(),
            name: "Badge".to_string(),
            source_path: badge_png.to_string_lossy().to_string(),
            start_ms: 125,
            duration_ms: 1_500,
            source_in_ms: 0,
            transform: ClipTransform::default(),
            adjustment: ClipColorAdjustment::default(),
            transition_in: None,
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
        },
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add overlay clip");
    app.upsert_subtitle_cue(
        &pid,
        "sub_1",
        SubtitleCue {
            id: "cue_jp".to_string(),
            start_ms: 125,
            end_ms: 1_500,
            text: "色調一致のテスト".to_string(),
            style: SubtitleStyle {
                font_size: 28,
                position: SubtitlePosition::Bottom,
                animation: SubtitleAnimation::None,
                ..SubtitleStyle::default()
            },
            karaoke: None,
        },
        "gui",
    )
    .expect("add japanese subtitle");

    // 保存前のフレーム記録 & .sht 保存 → 別インスタンス再読込でビット完全一致
    let before_graded = app
        .render_timeline_frame_at_index(&pid, 2, None)
        .expect("before graded")
        .bytes;
    let before_dissolve = app
        .render_timeline_frame_at_index(&pid, 7, None)
        .expect("before dissolve")
        .bytes;
    let before_ungraded = app
        .render_timeline_frame_at_index(&pid, 11, None)
        .expect("before ungraded")
        .bytes;

    let sht_path = dir.path("mixed_571.sht");
    let sht_str = sht_path.to_str().expect("utf8 sht path");
    app.save_project_to_path(&pid, sht_str).expect("save .sht");
    let reloaded_app = ShitateyaApp::with_in_memory_presets();
    let reloaded_pid = reloaded_app
        .open_project_from_path(sht_str, "gui")
        .expect("reopen .sht")
        .document
        .id;

    assert_eq!(
        reloaded_app
            .render_timeline_frame_at_index(&reloaded_pid, 2, None)
            .expect("after graded")
            .bytes,
        before_graded,
        "graded preview frame must match bit-for-bit after .sht reload"
    );
    assert_eq!(
        reloaded_app
            .render_timeline_frame_at_index(&reloaded_pid, 7, None)
            .expect("after dissolve")
            .bytes,
        before_dissolve,
        "dissolve preview frame must match bit-for-bit after .sht reload"
    );
    assert_eq!(
        reloaded_app
            .render_timeline_frame_at_index(&reloaded_pid, 11, None)
            .expect("after ungraded")
            .bytes,
        before_ungraded,
        "ungraded preview frame must match bit-for-bit after .sht reload"
    );

    // 実 MP4 書き出しと三区間一致確認
    let export_mp4 = dir.path("mixed_out.mp4");
    let outcome = reloaded_app
        .export_video_with_encoding(
            &reloaded_pid,
            &VideoExportSpec {
                output_path: export_mp4.to_string_lossy().to_string(),
                width: CANVAS_W,
                height: CANVAS_H,
                fps: FPS,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: true,
            },
            &high_fidelity_encoding(),
        )
        .expect("export mixed timeline");
    assert!(outcome.executed_ffmpeg);
    assert!(outcome.subtitles_burned_in);

    let p_graded = decode_png_rgba(&before_graded);
    let m_graded = extract_mp4_frame_rgba(&export_mp4, 2);
    let (psnr_g, mae_g) = compute_psnr_and_mae(&p_graded, &m_graded);
    assert!(
        psnr_g >= 34.0 && mae_g <= 2.5,
        "mixed graded frame mismatch: PSNR={psnr_g:.2}, MAE={mae_g:.2}"
    );

    let p_ungraded = decode_png_rgba(&before_ungraded);
    let m_ungraded = extract_mp4_frame_rgba(&export_mp4, 11);
    let (psnr_u, mae_u) = compute_psnr_and_mae(&p_ungraded, &m_ungraded);
    assert!(
        psnr_u >= 34.0 && mae_u <= 2.5,
        "mixed ungraded frame mismatch: PSNR={psnr_u:.2}, MAE={mae_u:.2}"
    );

    let p_dissolve = decode_png_rgba(&before_dissolve);
    let m_dissolve = extract_mp4_frame_rgba(&export_mp4, 7);
    let (psnr_d, mae_d) = compute_psnr_and_mae(&p_dissolve, &m_dissolve);
    assert!(
        psnr_d >= 32.0 && mae_d <= 3.0,
        "mixed dissolve frame mismatch: PSNR={psnr_d:.2}, MAE={mae_d:.2}"
    );

    // オーバーレイバッジ（赤系）が色調補正クリップ上・無補正クリップ上ともに描画されていること
    let badge_mean_graded = mean_region_rgb(&m_graded, 248, 22, 292, 36);
    assert!(
        badge_mean_graded[0] > 180.0 && badge_mean_graded[1] < 100.0,
        "overlay badge must stay intact above graded clip: {badge_mean_graded:?}"
    );
    let badge_mean_ungraded = mean_region_rgb(&m_ungraded, 248, 22, 292, 36);
    assert!(
        badge_mean_ungraded[0] > 180.0 && badge_mean_ungraded[1] < 100.0,
        "overlay badge must stay intact above ungraded clip: {badge_mean_ungraded:?}"
    );

    // 無補正クリップ区間は補正後の区間と明確に異なる色味であること
    let (_, g_vs_u_mae) = compute_psnr_and_mae(&m_graded, &m_ungraded);
    assert!(
        g_vs_u_mae >= 15.0,
        "graded and ungraded sections must remain clearly distinct (mae={g_vs_u_mae:.2})"
    );

    // スマートレンダーキャッシュのハッシュが色温度・色かぶり変更で更新されること
    let seq_before = reloaded_app.get_timeline(&reloaded_pid).expect("tl before");
    let plan_before = PreviewCachePlanner::build_plan(
        &seq_before,
        CANVAS_W,
        CANVAS_H,
        Some("#141820"),
        PREVIEW_CACHE_SEGMENT_DURATION_MS,
        &BTreeMap::new(),
        |_| PreviewCacheSegmentState::Pending,
    );
    let hash_before = plan_before.segments[0].hash.clone();

    reloaded_app
        .update_clip_adjustment(
            &reloaded_pid,
            "v1",
            "c_graded",
            ClipColorAdjustment {
                temperature: -0.5,
                tint: 0.4,
                ..strong_adj
            },
            "gui",
        )
        .expect("update temp/tint");
    let seq_after = reloaded_app.get_timeline(&reloaded_pid).expect("tl after");
    let plan_after = PreviewCachePlanner::build_plan(
        &seq_after,
        CANVAS_W,
        CANVAS_H,
        Some("#141820"),
        PREVIEW_CACHE_SEGMENT_DURATION_MS,
        &BTreeMap::new(),
        |_| PreviewCacheSegmentState::Pending,
    );
    assert_ne!(
        hash_before, plan_after.segments[0].hash,
        "smart render cache hash must update when temperature/tint changes"
    );

    // 全項目 0.0 リセット復帰: 補正クリップをリセットすると無補正クリップのフレームと完全一致すること
    reloaded_app
        .update_clip_adjustment(
            &reloaded_pid,
            "v1",
            "c_graded",
            ClipColorAdjustment::default(),
            "gui",
        )
        .expect("reset color adjustment");
    let after_reset_bytes = reloaded_app
        .render_timeline_frame_at_index(&reloaded_pid, 2, None)
        .expect("after reset")
        .bytes;
    assert_eq!(
        after_reset_bytes, before_ungraded,
        "resetting all 7 color fields to 0.0 must restore exact ungraded pixels"
    );
}
