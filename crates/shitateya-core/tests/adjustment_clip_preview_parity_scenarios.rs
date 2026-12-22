//! 利用者シナリオ: 複数クリップにまたがる調整演出の確認用静止画と書き出し動画の一致（Issue #264）。
//!
//! 1080×1920 @ 30fps のタイムラインへ `upsert_adjustment_clip` で色調・ズーム・ぼかし・
//! RGB色ずれ・光漏れ・フラッシュ・周辺減光を配置したとき、
//! - 対象区間内（1,500ms）の確認用静止画と書き出し MP4 が高一致（PSNR >= 28 dB）し、
//!   調整前の生画像とも明確に差がつくこと
//! - 対象区間外（200ms）および無効化した調整クリップでは映像が変化せず書き出しと一致すること（PSNR >= 35 dB）
//! - 縮小プレビュー（`max_width=270`）でもぼかし・RGB色ずれが解像度比どおりに縮小適用され
//!   書き出しの縮小参照と一致すること（PSNR >= 26 dB）
//!
//! を実画像・実 FFmpeg で検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::imageops::{self, FilterType};
use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::features::timeline::adapters::{
    FfmpegVideoExporter, InMemoryTimelineRepository, RealTimelineFrameRenderer,
};
use shitateya_core::features::timeline::application::flows::TimelineFlows;
use shitateya_core::features::timeline::domain::{
    AdjustmentClip, AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform,
    TimelineClip, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempScenarioDir {
    root: PathBuf,
}

impl TempScenarioDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_adj_clip_parity_{label}_{}_{}",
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

/// 豊かな色彩・明暗・輪郭を持つ合成写真（空・夕景・建物シルエット・窓明かり・地面テクスチャ）を
/// 生成し、色調・ぼかし・RGB色ずれ・光漏れ・フラッシュ・ビネット・ズームの全効果を敏感に検証する。
fn write_rich_synthetic_photo_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    let wf = f64::from(width.max(1));
    let hf = f64::from(height.max(1));
    for y in 0..height {
        let ny = f64::from(y) / hf;
        for x in 0..width {
            let nx = f64::from(x) / wf;
            let (mut r, mut g, mut b) = if ny < 0.55 {
                // 夕暮れの空グラデーション＋太陽
                let t = ny / 0.55;
                let base_r = 38.0 + 180.0 * t;
                let base_g = 62.0 + 96.0 * t;
                let base_b = 148.0 - 72.0 * t;
                let dx = nx - 0.65;
                let dy = (ny - 0.30) * (hf / wf);
                let dist = dx.hypot(dy);
                let sun = (1.0 - (dist / 0.16).min(1.0)).powi(2);
                (
                    base_r + 140.0 * sun,
                    base_g + 120.0 * sun,
                    base_b + 40.0 * sun,
                )
            } else {
                // 遠景の海と反射・チェック模様の舗道
                let t = (ny - 0.55) / 0.45;
                let wave = ((nx * 18.0 + ny * 26.0).sin() * 0.5 + 0.5) * 28.0;
                let stripe = if ((x / 48) + (y / 48)).is_multiple_of(2) {
                    18.0
                } else {
                    -14.0
                };
                (
                    44.0 + 70.0 * (1.0 - t) + stripe,
                    68.0 + 52.0 * (1.0 - t) + wave,
                    92.0 + 64.0 * t - stripe * 0.5,
                )
            };

            // 中央にシャープな建築ブロックと明るい窓（RGB色ずれ・ぼかし・ズームの検証用）
            if (0.20..=0.46).contains(&nx) && (0.36..=0.72).contains(&ny) {
                r = 34.0 + 25.0 * nx;
                g = 40.0 + 20.0 * ny;
                b = 58.0;
                let wx = (x % 36) >= 8 && (x % 36) <= 22;
                let wy = (y % 44) >= 10 && (y % 44) <= 28;
                if wx && wy {
                    r = 242.0;
                    g = 212.0;
                    b = 112.0;
                }
            }
            if (0.56..=0.82).contains(&nx) && (0.44..=0.78).contains(&ny) {
                r = 164.0;
                g = 62.0;
                b = 54.0;
                if (x / 24).is_multiple_of(2) {
                    r += 32.0;
                    g += 18.0;
                }
            }

            img.put_pixel(
                x,
                y,
                Rgba([
                    r.clamp(0.0, 255.0).round() as u8,
                    g.clamp(0.0, 255.0).round() as u8,
                    b.clamp(0.0, 255.0).round() as u8,
                    255,
                ]),
            );
        }
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("write rich synthetic photo");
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
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{sec:.3}"),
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
        .expect("run ffmpeg frame extract");
    assert!(
        output.status.success() && !output.stdout.is_empty(),
        "ffmpeg frame extraction failed at {time_ms}ms: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    decode_png(&output.stdout)
}

fn rgb_psnr(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions(), "PSNR image size mismatch");
    let mut mse_sum = 0.0_f64;
    let count = f64::from(a.width()) * f64::from(a.height()) * 3.0;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let diff = f64::from(pa[ch]) - f64::from(pb[ch]);
            mse_sum += diff * diff;
        }
    }
    let mse = mse_sum / count.max(1.0);
    if mse <= 1e-12 {
        return f64::INFINITY;
    }
    10.0 * (255.0_f64 * 255.0_f64 / mse).log10()
}

fn build_qa_v4_adjustment_clip() -> AdjustmentClip {
    let mut adj = AdjustmentClip::new("adj_qa_v4", "QA v4 Full Adjustment", 500, 2_000);
    adj.gaussian_blur_sigma = 6.0;
    adj.rgb_glitch_px = 10.0;
    adj.flash_intensity = 0.25;
    adj.light_leak_intensity = 0.30;
    adj.vignette_intensity = 0.40;
    adj.zoom = 1.15;
    adj.color_adjustment = ClipColorAdjustment {
        exposure: 0.35,
        contrast: 0.20,
        highlights: 0.0,
        shadows: 0.0,
        saturation: 0.25,
        temperature: 0.15,
        tint: 0.0,
    };
    adj
}

/// シナリオ 1: `real-video-qa-v4` 再現条件（1080×1920 @ 30fps・全調整演出入り）で、
/// 区間内（1,500ms）の確認用静止画と書き出し MP4 が PSNR >= 28 dB で一致し、
/// 区間外（200ms）および無効化時は無調整フレームと一致する。
#[test]
fn scenario_adjustment_clip_full_res_preview_matches_export_inside_and_outside_range() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let dir = TempScenarioDir::new("full_res");
    let photo_path = dir.path("rich_photo.png");
    let out_mp4 = dir.path("export_1080x1920.mp4");
    write_rich_synthetic_photo_png(&photo_path, 1080, 1920);

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    flows
        .initialize_timeline("proj_adj_parity".to_string(), 1080, 1920, 30)
        .expect("init timeline");
    flows
        .add_clip(
            "proj_adj_parity",
            "v1",
            make_clip("clip_main", "Synthetic Photo", &photo_path, 0, 3_000),
            ClipPlacementMode::Append,
        )
        .expect("add clip");

    // 調整クリップ追加前の基準フレーム（1,500ms）
    let unadjusted_preview = decode_png(
        &flows
            .render_timeline_frame("proj_adj_parity", 1_500, None, "#000000".to_string())
            .expect("render unadjusted preview")
            .bytes,
    );

    flows
        .upsert_adjustment_clip("proj_adj_parity", build_qa_v4_adjustment_clip())
        .expect("upsert adjustment clip");

    let export_spec = VideoExportSpec {
        output_path: out_mp4.to_string_lossy().to_string(),
        width: 1080,
        height: 1920,
        fps: 30,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let outcome = flows
        .export_video("proj_adj_parity", &export_spec)
        .expect("export mp4 with adjustment clip");
    assert!(outcome.executed_ffmpeg);
    assert!(out_mp4.is_file());

    // 1) 区間内（1,500ms）: 確認用静止画 vs 書き出し MP4
    let preview_active = decode_png(
        &flows
            .render_timeline_frame("proj_adj_parity", 1_500, None, "#000000".to_string())
            .expect("render active preview")
            .bytes,
    );
    let export_active = extract_mp4_frame(&out_mp4, 1_500);
    let active_psnr = rgb_psnr(&preview_active, &export_active);
    let diff_vs_raw_psnr = rgb_psnr(&preview_active, &unadjusted_preview);

    assert!(
        diff_vs_raw_psnr < 22.0,
        "調整クリップ適用後の確認用静止画は生画像と明確に異なること: psnr_vs_raw={diff_vs_raw_psnr:.2} dB"
    );
    assert!(
        active_psnr >= 28.0,
        "区間内 1,500ms の確認用静止画と書き出し MP4 の PSNR が基準未満: {active_psnr:.2} dB (期待 >= 28.0 dB)"
    );

    // 2) 区間外（200ms）: 調整クリップの開始前なので無変化＆書き出しと高一致
    let preview_outside = decode_png(
        &flows
            .render_timeline_frame("proj_adj_parity", 200, None, "#000000".to_string())
            .expect("render outside preview")
            .bytes,
    );
    let export_outside = extract_mp4_frame(&out_mp4, 200);
    let outside_psnr = rgb_psnr(&preview_outside, &export_outside);
    let outside_vs_raw = rgb_psnr(&preview_outside, &unadjusted_preview);
    assert!(
        outside_vs_raw.is_infinite(),
        "区間外 200ms の確認用静止画は生フレームと完全一致すること: psnr={outside_vs_raw:.2} dB"
    );
    assert!(
        outside_psnr >= 35.0,
        "区間外 200ms の確認用静止画と書き出し MP4 の PSNR が基準未満: {outside_psnr:.2} dB (期待 >= 35.0 dB)"
    );

    // 3) 無効化（enabled = false）時は区間内でも一切変化しないこと
    let mut disabled = build_qa_v4_adjustment_clip();
    disabled.enabled = false;
    flows
        .upsert_adjustment_clip("proj_adj_parity", disabled)
        .expect("disable adjustment clip");
    let preview_disabled = decode_png(
        &flows
            .render_timeline_frame("proj_adj_parity", 1_500, None, "#000000".to_string())
            .expect("render disabled preview")
            .bytes,
    );
    assert!(
        rgb_psnr(&preview_disabled, &unadjusted_preview).is_infinite(),
        "無効化した調整クリップはフレームを一切変更しないこと"
    );
}

/// シナリオ 2: 縮小プレビュー（`max_width=270`）でもぼかし・RGB色ずれが縮小率どおりに適用され、
/// フル解像度書き出し MP4 を同サイズへ縮小した参照フレームと PSNR >= 26 dB で一致する。
#[test]
fn scenario_adjustment_clip_bounded_270px_preview_matches_full_export() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let dir = TempScenarioDir::new("bounded_270");
    let photo_path = dir.path("rich_photo.png");
    let out_mp4 = dir.path("export_1080x1920.mp4");
    write_rich_synthetic_photo_png(&photo_path, 1080, 1920);

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    flows
        .initialize_timeline("proj_adj_270".to_string(), 1080, 1920, 30)
        .expect("init timeline");
    flows
        .add_clip(
            "proj_adj_270",
            "v1",
            make_clip("clip_main", "Synthetic Photo", &photo_path, 0, 3_000),
            ClipPlacementMode::Append,
        )
        .expect("add clip");
    flows
        .upsert_adjustment_clip("proj_adj_270", build_qa_v4_adjustment_clip())
        .expect("upsert adjustment clip");

    let export_spec = VideoExportSpec {
        output_path: out_mp4.to_string_lossy().to_string(),
        width: 1080,
        height: 1920,
        fps: 30,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let outcome = flows
        .export_video("proj_adj_270", &export_spec)
        .expect("export mp4");
    assert!(outcome.executed_ffmpeg);

    let preview_270 = decode_png(
        &flows
            .render_timeline_frame("proj_adj_270", 1_500, Some(270), "#000000".to_string())
            .expect("render bounded 270px preview")
            .bytes,
    );
    assert_eq!(preview_270.dimensions(), (270, 480));

    let export_full = extract_mp4_frame(&out_mp4, 1_500);
    let export_ref_270 = imageops::resize(&export_full, 270, 480, FilterType::Triangle);

    let psnr = rgb_psnr(&preview_270, &export_ref_270);
    assert!(
        psnr >= 26.0,
        "縮小 270px プレビューとフル書き出し縮小参照の PSNR が基準未満: {psnr:.2} dB (期待 >= 26.0 dB)"
    );
}
