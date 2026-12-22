//! 利用者シナリオ: real-video-qa-v5 で検出された実映像パリティ不具合の修正検証（Issue #309 / #311）
//!
//! 1. Issue #309 シナリオ 1:
//!    1280×720 / 30fps / 2000ms の色彩豊かな写真クリップへ `zoom 0.5 -> 1.5 (ease_out)` と
//!    `pan_x -0.15 -> +0.15 (ease_out)`（および `pan_y -0.05 -> +0.05`）を併用したとき、
//!    - `t=100ms` / `t=1000ms` / `t=1800ms` のすべてで確認画面と書き出し MP4 が
//!      `PSNR >= 32 dB` かつ `SSIM >= 0.92` で一致すること
//!    - `t=1000ms` / `t=1800ms` において最小ズーム枠（`640×360`）への切り抜き・黒縁が一切残らず、
//!      画面上端（`x=400..880, y=20..100`）の RGB が背景色ではなく写真の色で確認画面と一致すること
//!
//! 2. Issue #309 シナリオ 2:
//!    色彩豊かな背景（`v1`）の上へ Screen 合成の光フレア（`v2`）を重ね、`zoom 0.8 -> 1.6` と
//!    `pan_x -0.35 -> +0.35` に `CubicBezier(0.16, 1.0, 0.3, 1.0)` を適用したとき、
//!    - `t=500ms` で確認画面と書き出し MP4 が `PSNR >= 32 dB` かつ `SSIM >= 0.92` で一致すること
//!    - 旧 `min_zoom=0.8` 境界（`y=70..72`）に四角い段差（赤チャネル不連続）が発生しないこと
//!
//! 3. Issue #311 シナリオ:
//!    1280×720 / 30fps の高精細写真 2 枚を 800ms の `TransitionStyle::FilmBurn`（`intensity=1.0`）で
//!    接続したとき、切替中間点（`t=2400ms`）で確認画面と書き出し MP4 が
//!    `PSNR >= 30 dB` かつ `SSIM >= 0.88` で一致し、暖色ティント・周辺減光・繊細な粒子質感が揃うこと。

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
    AudioMixPreset, ClipColorAdjustment, ClipFitMode, ClipPlacementMode, ClipTransform, EasingKind,
    KeyframeProperty, KeyframeSpec, StyledTransitionSpec, TimelineBlendMode, TimelineClip,
    TransitionStyle, VideoEncodingSettings, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_qa_v5_309_311_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create scenario temp dir");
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

/// 自然な写真に近い豊かな階調とディテールを持つテスト画像 A（夕景風）。
fn build_rich_photo_a(width: u32, height: u32) -> RgbaImage {
    let mut img = RgbaImage::new(width, height);
    let wf = f64::from(width.max(1));
    let hf = f64::from(height.max(1));
    for y in 0..height {
        let ny = f64::from(y) / hf;
        for x in 0..width {
            let nx = f64::from(x) / wf;
            let wave = ((nx * 14.0).sin() * (ny * 9.0).cos()) * 14.0;
            let fine = ((nx * 47.0 + ny * 31.0).sin()) * 6.0;
            let r = 138.0 + 72.0 * (1.0 - ny) + 28.0 * nx + wave + fine;
            let g = 88.0 + 54.0 * (1.0 - (ny - 0.35).abs()) + 22.0 * (1.0 - nx) - wave * 0.5;
            let b = 56.0 + 84.0 * ny + 30.0 * (1.0 - nx) + fine;
            img.put_pixel(
                x,
                y,
                Rgba([
                    r.clamp(16.0, 245.0).round() as u8,
                    g.clamp(16.0, 245.0).round() as u8,
                    b.clamp(16.0, 245.0).round() as u8,
                    255,
                ]),
            );
        }
    }
    img
}

/// テスト画像 B（海辺の青緑〜暖色コントラスト）。
fn build_rich_photo_b(width: u32, height: u32) -> RgbaImage {
    let mut img = RgbaImage::new(width, height);
    let wf = f64::from(width.max(1));
    let hf = f64::from(height.max(1));
    for y in 0..height {
        let ny = f64::from(y) / hf;
        for x in 0..width {
            let nx = f64::from(x) / wf;
            let ridge = ((nx * 18.0 - ny * 11.0).cos()) * 16.0;
            let r = 52.0 + 115.0 * nx * (1.0 - 0.4 * ny) + ridge * 0.6;
            let g = 112.0 + 68.0 * (1.0 - ny) + 24.0 * (nx * 9.0).sin();
            let b = 158.0 - 52.0 * ny + 44.0 * (1.0 - nx) + ridge;
            img.put_pixel(
                x,
                y,
                Rgba([
                    r.clamp(16.0, 245.0).round() as u8,
                    g.clamp(16.0, 245.0).round() as u8,
                    b.clamp(16.0, 245.0).round() as u8,
                    255,
                ]),
            );
        }
    }
    img
}

/// Screen 合成用の広い光フレア素材（中心から外周まで滑らかに減衰し、枠線がない）。
fn build_wide_light_flare(width: u32, height: u32) -> RgbaImage {
    let mut img = RgbaImage::new(width, height);
    let cx = f64::from(width) * 0.5;
    let cy = f64::from(height) * 0.5;
    let max_r = f64::from(width.max(height)) * 0.65;
    for y in 0..height {
        for x in 0..width {
            let dx = f64::from(x) - cx;
            let dy = f64::from(y) - cy;
            let d = dx.hypot(dy) / max_r;
            let glow = (1.0 - d).clamp(0.0, 1.0);
            let intensity = glow.powf(1.6);
            let r = (255.0 * intensity).clamp(0.0, 255.0).round() as u8;
            let g = (195.0 * intensity).clamp(0.0, 255.0).round() as u8;
            let b = (115.0 * intensity).clamp(0.0, 255.0).round() as u8;
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    img
}

fn make_clip(
    id: &str,
    name: &str,
    source_path: &Path,
    start_ms: u32,
    duration_ms: u32,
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
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
        fit_mode: Some(ClipFitMode::Cover),
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn extract_mp4_frame(mp4_path: &Path, time_ms: u32) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg binary");
    let ts_sec = f64::from(time_ms) / 1_000.0;
    let out = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-ss",
            &format!("{ts_sec:.3}"),
            "-i",
            mp4_path.to_str().expect("utf8 mp4 path"),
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
        out.status.success() && !out.stdout.is_empty(),
        "ffmpeg frame extraction failed at {time_ms}ms: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    image::load_from_memory_with_format(&out.stdout, ImageFormat::Png)
        .expect("decode extracted PNG")
        .to_rgba8()
}

fn compute_psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut sum_sq = 0.0_f64;
    let mut count = 0u64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let d = f64::from(pa[ch]) - f64::from(pb[ch]);
            sum_sq += d * d;
            count += 1;
        }
    }
    let mse = sum_sq / (count.max(1) as f64);
    if mse <= 1e-12 {
        99.0
    } else {
        10.0 * ((255.0_f64 * 255.0_f64) / mse).log10()
    }
}

/// 8×8 ブロック基準の輝度 SSIM（標準定数 C1=(0.01*255)^2, C2=(0.03*255)^2）。
fn compute_ssim_luma(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let (w, h) = a.dimensions();
    let luma = |img: &RgbaImage| -> Vec<f64> {
        img.pixels()
            .map(|p| 0.299 * f64::from(p[0]) + 0.587 * f64::from(p[1]) + 0.114 * f64::from(p[2]))
            .collect()
    };
    let la = luma(a);
    let lb = luma(b);
    let c1 = (0.01_f64 * 255.0).powi(2);
    let c2 = (0.03_f64 * 255.0).powi(2);
    let bw = 8u32;
    let bh = 8u32;
    let mut ssim_sum = 0.0_f64;
    let mut blocks = 0u64;

    let mut by = 0u32;
    while by + bh <= h {
        let mut bx = 0u32;
        while bx + bw <= w {
            let mut mean_a = 0.0;
            let mut mean_b = 0.0;
            for dy in 0..bh {
                let row = ((by + dy) * w) as usize;
                for dx in 0..bw {
                    let idx = row + (bx + dx) as usize;
                    mean_a += la[idx];
                    mean_b += lb[idx];
                }
            }
            let n = f64::from(bw * bh);
            mean_a /= n;
            mean_b /= n;

            let mut var_a = 0.0;
            let mut var_b = 0.0;
            let mut cov = 0.0;
            for dy in 0..bh {
                let row = ((by + dy) * w) as usize;
                for dx in 0..bw {
                    let idx = row + (bx + dx) as usize;
                    let da = la[idx] - mean_a;
                    let db = lb[idx] - mean_b;
                    var_a += da * da;
                    var_b += db * db;
                    cov += da * db;
                }
            }
            var_a /= n;
            var_b /= n;
            cov /= n;

            let num = (2.0 * mean_a * mean_b + c1) * (2.0 * cov + c2);
            let den = (mean_a * mean_a + mean_b * mean_b + c1) * (var_a + var_b + c2);
            ssim_sum += num / den;
            blocks += 1;
            bx += bw;
        }
        by += bh;
    }
    ssim_sum / (blocks.max(1) as f64)
}

fn mean_rgb_region(img: &RgbaImage, x0: u32, x1: u32, y0: u32, y1: u32) -> [f64; 3] {
    let mut sum = [0.0_f64; 3];
    let mut n = 0u64;
    for y in y0..y1 {
        for x in x0..x1 {
            let p = img.get_pixel(x, y);
            sum[0] += f64::from(p[0]);
            sum[1] += f64::from(p[1]);
            sum[2] += f64::from(p[2]);
            n += 1;
        }
    }
    let nf = n.max(1) as f64;
    [sum[0] / nf, sum[1] / nf, sum[2] / nf]
}

#[test]
fn scenario_issue_309_zoom_crossing_one_with_animated_pan_fills_canvas_and_matches_preview() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let dir = TempDir::new("issue309_zoom_pan");
    let width = 1280u32;
    let height = 720u32;
    let fps = 30u32;

    let photo_path = dir.path("photo_a.png");
    build_rich_photo_a(1600, 900)
        .save(&photo_path)
        .expect("save rich photo A");

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    let pid = "proj_309_zoom_pan";
    flows
        .initialize_timeline(pid.to_string(), width, height, fps)
        .expect("init timeline");
    flows
        .add_clip(
            pid,
            "v1",
            make_clip("clip_photo", "Photo Zoom+Pan", &photo_path, 0, 2_000),
            ClipPlacementMode::Exact,
        )
        .expect("add photo clip");

    // 縮小 (0.5) -> 拡大 (1.5) と動的パン (-0.15 -> +0.15, -0.05 -> +0.05) を併用
    for kf in [
        KeyframeSpec {
            id: "kf_z0".to_string(),
            property: KeyframeProperty::Zoom,
            time_ms: 0,
            value: 0.5,
            easing: EasingKind::EaseOut,
        },
        KeyframeSpec {
            id: "kf_z1".to_string(),
            property: KeyframeProperty::Zoom,
            time_ms: 2_000,
            value: 1.5,
            easing: EasingKind::EaseOut,
        },
        KeyframeSpec {
            id: "kf_px0".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: 0,
            value: -0.15,
            easing: EasingKind::EaseOut,
        },
        KeyframeSpec {
            id: "kf_px1".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: 2_000,
            value: 0.15,
            easing: EasingKind::EaseOut,
        },
        KeyframeSpec {
            id: "kf_py0".to_string(),
            property: KeyframeProperty::PanY,
            time_ms: 0,
            value: -0.05,
            easing: EasingKind::EaseOut,
        },
        KeyframeSpec {
            id: "kf_py1".to_string(),
            property: KeyframeProperty::PanY,
            time_ms: 2_000,
            value: 0.05,
            easing: EasingKind::EaseOut,
        },
    ] {
        flows
            .upsert_clip_keyframe(pid, "v1", "clip_photo", kf)
            .expect("upsert keyframe");
    }

    let mp4_path = dir.path("zoom_pan_309.mp4");
    let export_spec = VideoExportSpec {
        output_path: mp4_path.to_string_lossy().to_string(),
        width,
        height,
        fps,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };

    let plan = flows
        .plan_video_export(pid, &export_spec)
        .expect("plan export");
    assert!(
        !plan.smooth_zoom_layer_indices().is_empty(),
        "zoom + animated pan clip must use unified sub-pixel smooth_zoom pipeline"
    );

    let outcome = flows
        .export_video_with_encoding(
            pid,
            &export_spec,
            &VideoEncodingSettings::default(),
            Some("#101010"),
        )
        .expect("export zoom+pan mp4");
    assert!(outcome.executed_ffmpeg);

    for time_ms in [100u32, 1_000u32, 1_800u32] {
        let preview = flows
            .render_timeline_frame(pid, time_ms, None, "#101010".to_string())
            .expect("render preview");
        let preview_img = image::load_from_memory(&preview.bytes)
            .expect("decode preview PNG")
            .to_rgba8();
        let export_img = extract_mp4_frame(&mp4_path, time_ms);

        let psnr = compute_psnr_db(&preview_img, &export_img);
        let ssim = compute_ssim_luma(&preview_img, &export_img);
        eprintln!(
            "[#309 zoom 0.5->1.5 + pan_x/y] t={time_ms}ms: PSNR={psnr:.2} dB, SSIM={ssim:.4}"
        );
        assert!(
            psnr >= 32.0,
            "t={time_ms}ms: PSNR={psnr:.2} dB must be >= 32.0 dB"
        );
        assert!(
            ssim >= 0.92,
            "t={time_ms}ms: SSIM={ssim:.4} must be >= 0.92"
        );

        // t=1000ms (zoom=1.25) と t=1800ms (zoom=1.49) では画面上端まで完全に写真で埋まること
        // （旧バグでは min_zoom=0.5 枠 640x360 の外が背景色 [16, 16, 16] のままだった）
        if time_ms >= 1_000 {
            let top_prev = mean_rgb_region(&preview_img, 400, 880, 20, 100);
            let top_exp = mean_rgb_region(&export_img, 400, 880, 20, 100);
            assert!(
                top_exp[0] > 100.0 && (top_prev[0] - top_exp[0]).abs() < 6.0,
                "t={time_ms}ms top edge must be filled with photo (not min_zoom black box): preview={top_prev:?}, export={top_exp:?}"
            );
        }
    }
}

#[test]
fn scenario_issue_309_screen_flare_cubic_bezier_zoom_and_pan_has_no_box_seam() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let dir = TempDir::new("issue309_screen_flare");
    let width = 1280u32;
    let height = 720u32;
    let fps = 30u32;

    let bg_path = dir.path("bg_photo.png");
    let flare_path = dir.path("light_flare.png");
    build_rich_photo_a(width, height)
        .save(&bg_path)
        .expect("save bg");
    build_wide_light_flare(width, height)
        .save(&flare_path)
        .expect("save flare");

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    let pid = "proj_309_screen_flare";
    flows
        .initialize_timeline(pid.to_string(), width, height, fps)
        .expect("init timeline");
    flows
        .add_clip(
            pid,
            "v1",
            make_clip("clip_bg", "Background", &bg_path, 0, 1_500),
            ClipPlacementMode::Exact,
        )
        .expect("add bg");
    flows
        .add_clip(
            pid,
            "v2",
            make_clip("clip_flare", "Screen Flare", &flare_path, 0, 1_500),
            ClipPlacementMode::Exact,
        )
        .expect("add flare");
    flows
        .set_clip_blend_mode(pid, "clip_flare", TimelineBlendMode::Screen)
        .expect("set Screen blend");

    let snap_bezier = EasingKind::CubicBezier {
        x1: 0.16,
        y1: 1.0,
        x2: 0.3,
        y2: 1.0,
    };
    for kf in [
        KeyframeSpec {
            id: "kf_fz0".to_string(),
            property: KeyframeProperty::Zoom,
            time_ms: 0,
            value: 0.8,
            easing: snap_bezier,
        },
        KeyframeSpec {
            id: "kf_fz1".to_string(),
            property: KeyframeProperty::Zoom,
            time_ms: 1_500,
            value: 1.6,
            easing: snap_bezier,
        },
        KeyframeSpec {
            id: "kf_fpx0".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: 0,
            value: -0.35,
            easing: snap_bezier,
        },
        KeyframeSpec {
            id: "kf_fpx1".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: 1_500,
            value: 0.35,
            easing: snap_bezier,
        },
    ] {
        flows
            .upsert_clip_keyframe(pid, "v2", "clip_flare", kf)
            .expect("upsert flare keyframe");
    }

    let mp4_path = dir.path("screen_flare_309.mp4");
    let export_spec = VideoExportSpec {
        output_path: mp4_path.to_string_lossy().to_string(),
        width,
        height,
        fps,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let outcome = flows
        .export_video_with_encoding(
            pid,
            &export_spec,
            &VideoEncodingSettings::default(),
            Some("#101010"),
        )
        .expect("export screen flare mp4");
    assert!(outcome.executed_ffmpeg);

    let time_ms = 500u32;
    let preview = flows
        .render_timeline_frame(pid, time_ms, None, "#101010".to_string())
        .expect("render flare preview");
    let preview_img = image::load_from_memory(&preview.bytes)
        .expect("decode flare preview")
        .to_rgba8();
    let export_img = extract_mp4_frame(&mp4_path, time_ms);

    let psnr = compute_psnr_db(&preview_img, &export_img);
    let ssim = compute_ssim_luma(&preview_img, &export_img);
    eprintln!(
        "[#309 Screen flare CubicBezier zoom 0.8->1.6 + pan_x] t={time_ms}ms: PSNR={psnr:.2} dB, SSIM={ssim:.4}"
    );
    assert!(
        psnr >= 32.0,
        "Screen flare PSNR={psnr:.2} dB must be >= 32.0 dB"
    );
    assert!(ssim >= 0.92, "Screen flare SSIM={ssim:.4} must be >= 0.92");

    // 旧 min_zoom=0.8 境界 (y=70 vs y=72, x=700..900) に四角い段差が出ないこと
    let row70_exp = mean_rgb_region(&export_img, 700, 900, 70, 71);
    let row72_exp = mean_rgb_region(&export_img, 700, 900, 72, 73);
    let row70_prev = mean_rgb_region(&preview_img, 700, 900, 70, 71);
    let exp_jump = (row72_exp[0] - row70_exp[0]).abs();
    let prev_vs_exp_70 = (row70_prev[0] - row70_exp[0]).abs();
    assert!(
        exp_jump < 3.5 && prev_vs_exp_70 < 4.0,
        "No rectangular flare seam at y=70..72: exp_jump={exp_jump:.2}, prev_vs_exp_70={prev_vs_exp_70:.2} (y70_prev={row70_prev:?}, y70_exp={row70_exp:?}, y72_exp={row72_exp:?})"
    );
}

#[test]
fn scenario_issue_311_film_burn_transition_grain_and_texture_match_preview_and_export() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let dir = TempDir::new("issue311_film_burn");
    let width = 1280u32;
    let height = 720u32;
    let fps = 30u32;

    let photo_a_path = dir.path("photo_a.png");
    let photo_b_path = dir.path("photo_b.png");
    build_rich_photo_a(width, height)
        .save(&photo_a_path)
        .expect("save photo A");
    build_rich_photo_b(width, height)
        .save(&photo_b_path)
        .expect("save photo B");

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    let pid = "proj_311_film_burn";
    flows
        .initialize_timeline(pid.to_string(), width, height, fps)
        .expect("init timeline");
    flows
        .add_clip(
            pid,
            "v1",
            make_clip("clip_a", "Photo A", &photo_a_path, 0, 2_000),
            ClipPlacementMode::Append,
        )
        .expect("add clip A");
    flows
        .add_clip(
            pid,
            "v1",
            make_clip("clip_b", "Photo B", &photo_b_path, 2_000, 2_000),
            ClipPlacementMode::Append,
        )
        .expect("add clip B");

    let mut tr = StyledTransitionSpec::new("clip_b", TransitionStyle::FilmBurn, 800);
    tr.intensity = 1.0;
    flows
        .set_styled_transition(pid, tr)
        .expect("set film_burn transition");

    let mid_time_ms = 2_400u32;
    let preview = flows
        .render_timeline_frame(pid, mid_time_ms, None, "#000000".to_string())
        .expect("render film_burn midpoint preview");
    let preview_img = image::load_from_memory(&preview.bytes)
        .expect("decode film_burn preview")
        .to_rgba8();

    let mp4_path = dir.path("film_burn_311.mp4");
    let export_spec = VideoExportSpec {
        output_path: mp4_path.to_string_lossy().to_string(),
        width,
        height,
        fps,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let outcome = flows
        .export_video(pid, &export_spec)
        .expect("export film_burn mp4");
    assert!(outcome.executed_ffmpeg);

    let export_img = extract_mp4_frame(&mp4_path, mid_time_ms);
    let psnr = compute_psnr_db(&preview_img, &export_img);
    let ssim = compute_ssim_luma(&preview_img, &export_img);
    eprintln!(
        "[#311 film_burn 800ms intensity=1.0] t={mid_time_ms}ms: PSNR={psnr:.2} dB, SSIM={ssim:.4}"
    );

    assert!(
        psnr >= 30.0,
        "film_burn preview vs export PSNR={psnr:.2} dB must be >= 30.0 dB"
    );
    assert!(
        ssim >= 0.88,
        "film_burn preview vs export SSIM={ssim:.4} must be >= 0.88"
    );
}
