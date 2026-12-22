//! 利用者シナリオ: 商品紹介の見せ場に合わせて背景のぼかし強度を時間変化させ、
//! 商品・字幕・音を保ったまま再開後と納品映像を一致させる（Issue #484）。
//!
//! クローズ条件 3 項目をすべて実データ（10fps・320x180・実 PNG 確認再生・`.sht` 保存再読込・
//! 実 FFmpeg MP4 書き出しとフレーム／音声波形抽出）で検証する:
//! 1. 一続きの背景映像（クリップ分割なし）で鮮明（0）→ ぼかし強める → 一定時間保持
//!    （停止補間 `Hold` および同値キーフレーム両対応）→ 元の鮮明さ（0）へ戻せること。
//! 2. ぼかしの山（キーフレーム時刻・保持区間）をずらしても、前景商品の輪郭・画素、字幕、
//!    音声の位置と波形が一切変わらず、スマートレンダーキャッシュが確実に更新されること。
//! 3. 開始・中間・最大・終了の見え方が `.sht` 保存→別インスタンス再読込後、Rust 確認再生 PNG、
//!    実 FFmpeg 書き出し MP4 の三者で一致し、従来の一定ぼかしクリップも 100% 維持されること。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::adapters::FfmpegVideoExporter;
use shitateya_core::features::timeline::domain::{
    slice_sequence_for_preview_segment, AudioMixPreset, ClipColorAdjustment, ClipFitMode,
    ClipPlacementMode, ClipTransform, EasingKind, EffectKind, EffectSpec, EncoderSpeed,
    ExportQuality, KeyframePatch, KeyframeProperty, KeyframeSpec, PreviewCachePlanner,
    PreviewCacheSegmentState, SubtitleAnimation, SubtitleCue, SubtitlePosition, SubtitleStyle,
    TimelineClip, TimelineSequence, VideoEncodingSettings, VideoExportSpec,
    PREVIEW_CACHE_SEGMENT_DURATION_MS,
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
            "shitateya_blur_keyframes_484_{label}_{}_{}",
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

/// ぼかし強度による鮮明度変化が明確に観測でき、かつ YUV420p 圧縮でも色差サブサンプリング損失が小さい
/// 2px 整列・高コントラスト格子背景 PNG を生成する。
fn write_sharp_background_grid_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([28, 32, 38, 255]));
    for y in 0..height {
        for x in 0..width {
            let tile_x = (x / 16) % 2;
            let tile_y = (y / 16) % 2;
            let is_light = (tile_x ^ tile_y) == 0;
            let is_line = (x % 16) < 2 || (y % 16) < 2;
            let px = if is_line {
                Rgba([236, 238, 242, 255])
            } else if is_light {
                Rgba([188, 192, 198, 255])
            } else {
                Rgba([28, 32, 38, 255])
            };
            img.put_pixel(x, y, px);
        }
    }
    img.save(path).expect("save sharp background grid png");
}

/// 中央に配置する前景商品カード PNG（2px 整列の鮮明な輪郭・幾何模様・枠線を持つ不透明素材）。
fn write_sharp_product_card_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([242, 240, 236, 255]));
    for y in 0..height {
        for x in 0..width {
            let border = x < 8 || x + 8 >= width || y < 8 || y + 8 >= height;
            let stripe = (x >= 20 && x + 20 < width && y >= 20 && y + 20 < height)
                && (((x / 12) + (y / 12)) % 2 == 0);
            let px = if border {
                Rgba([22, 26, 34, 255])
            } else if stripe {
                Rgba([180, 96, 84, 255])
            } else {
                Rgba([242, 240, 236, 255])
            };
            img.put_pixel(x, y, px);
        }
    }
    img.save(path).expect("save product card png");
}

/// 48kHz ステレオ WAV（440Hz サイン波）を書き出す（音声波形の不変検証用）。
fn write_sine_wav(path: &Path, duration_ms: u32, freq_hz: f64) {
    let sample_rate = 48_000_u32;
    let channels = 2_u16;
    let total_frames = ((u64::from(sample_rate) * u64::from(duration_ms)) / 1_000) as usize;
    let data_bytes = (total_frames * usize::from(channels) * 2) as u32;
    let riff_size = 36_u32 + data_bytes;

    let mut bytes = Vec::with_capacity((44 + data_bytes) as usize);
    bytes.extend_from_slice(b"RIFF");
    bytes.extend_from_slice(&riff_size.to_le_bytes());
    bytes.extend_from_slice(b"WAVE");
    bytes.extend_from_slice(b"fmt ");
    bytes.extend_from_slice(&16_u32.to_le_bytes());
    bytes.extend_from_slice(&1_u16.to_le_bytes()); // PCM
    bytes.extend_from_slice(&channels.to_le_bytes());
    bytes.extend_from_slice(&sample_rate.to_le_bytes());
    bytes.extend_from_slice(&(sample_rate * u32::from(channels) * 2).to_le_bytes());
    bytes.extend_from_slice(&(channels * 2).to_le_bytes());
    bytes.extend_from_slice(&16_u16.to_le_bytes());
    bytes.extend_from_slice(b"data");
    bytes.extend_from_slice(&data_bytes.to_le_bytes());

    for i in 0..total_frames {
        let t = (i as f64) / f64::from(sample_rate);
        let sample = ((2.0 * std::f64::consts::PI * freq_hz * t).sin() * 12_000.0).round() as i16;
        bytes.extend_from_slice(&sample.to_le_bytes());
        bytes.extend_from_slice(&sample.to_le_bytes());
    }
    fs::write(path, bytes).expect("write sine wav");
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

fn extract_mp4_audio_pcm_f32(mp4_path: &Path) -> Vec<f32> {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg available");
    let out = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-i",
            mp4_path.to_str().expect("utf8 mp4 path"),
            "-vn",
            "-ac",
            "2",
            "-ar",
            "48000",
            "-f",
            "f32le",
            "pipe:1",
        ])
        .output()
        .expect("run ffmpeg audio extraction");
    assert!(
        out.status.success() && !out.stdout.is_empty(),
        "ffmpeg audio extraction failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    out.stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|chunk| f32::from_le_bytes(*chunk))
        .collect()
}

/// 指定矩形領域 `[x0, x1) x [y0, y1)` の平均エッジ勾配（鮮明度指標）を算出する。
fn region_edge_sharpness(img: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> f64 {
    let x_end = x1.min(img.width().saturating_sub(1));
    let y_end = y1.min(img.height().saturating_sub(1));
    let luma = |x: u32, y: u32| -> f64 {
        let p = img.get_pixel(x, y);
        0.299 * f64::from(p[0]) + 0.587 * f64::from(p[1]) + 0.114 * f64::from(p[2])
    };
    let mut sum = 0.0_f64;
    let mut count = 0_u64;
    for y in y0..y_end {
        for x in x0..x_end {
            let dx = (luma(x + 1, y) - luma(x, y)).abs();
            let dy = (luma(x, y + 1) - luma(x, y)).abs();
            sum += dx + dy;
            count += 1;
        }
    }
    sum / (count.max(1) as f64)
}

fn crop_region(img: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> RgbaImage {
    let w = x1.saturating_sub(x0).max(1);
    let h = y1.saturating_sub(y0).max(1);
    let mut out = RgbaImage::new(w, h);
    for dy in 0..h {
        for dx in 0..w {
            out.put_pixel(dx, dy, *img.get_pixel(x0 + dx, y0 + dy));
        }
    }
    out
}

fn max_rgb_diff(a: &RgbaImage, b: &RgbaImage) -> u8 {
    assert_eq!(a.dimensions(), b.dimensions(), "dimensions must match");
    let mut max_d = 0_u8;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let d = pa[ch].abs_diff(pb[ch]);
            if d > max_d {
                max_d = d;
            }
        }
    }
    max_d
}

fn compute_psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions(), "dimensions must match");
    let mut sq_err = 0.0_f64;
    let mut count = 0_u64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let diff = f64::from(pa[ch]) - f64::from(pb[ch]);
            sq_err += diff * diff;
            count += 1;
        }
    }
    let mse = sq_err / (count.max(1) as f64);
    if mse <= 1e-12 {
        return 99.0;
    }
    10.0 * ((255.0_f64 * 255.0) / mse).log10()
}

fn compute_ssim(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions(), "dimensions must match");
    let n = (a.width() as usize * a.height() as usize).max(1) as f64;
    let luma = |px: &Rgba<u8>| -> f64 {
        0.299 * f64::from(px[0]) + 0.587 * f64::from(px[1]) + 0.114 * f64::from(px[2])
    };
    let mut sum_a = 0.0_f64;
    let mut sum_b = 0.0_f64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        sum_a += luma(pa);
        sum_b += luma(pb);
    }
    let mu_a = sum_a / n;
    let mu_b = sum_b / n;

    let mut var_a = 0.0_f64;
    let mut var_b = 0.0_f64;
    let mut cov_ab = 0.0_f64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        let da = luma(pa) - mu_a;
        let db = luma(pb) - mu_b;
        var_a += da * da;
        var_b += db * db;
        cov_ab += da * db;
    }
    var_a /= n;
    var_b /= n;
    cov_ab /= n;

    let c1 = (0.01 * 255.0_f64).powi(2);
    let c2 = (0.03 * 255.0_f64).powi(2);
    ((2.0 * mu_a * mu_b + c1) * (2.0 * cov_ab + c2))
        / ((mu_a * mu_a + mu_b * mu_b + c1) * (var_a + var_b + c2))
}

fn high_fidelity_export_encoding() -> VideoEncodingSettings {
    VideoEncodingSettings {
        quality: ExportQuality::Master,
        crf: Some(12),
        encoder_preset: Some(EncoderSpeed::Ultrafast),
        ..Default::default()
    }
}

#[allow(clippy::too_many_arguments)]
fn make_clip(
    id: &str,
    name: &str,
    source_path: &Path,
    start_ms: u32,
    duration_ms: u32,
    start_frame: Option<u64>,
    duration_frames: Option<u64>,
    fit_mode: Option<ClipFitMode>,
    transform: ClipTransform,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: source_path.to_string_lossy().to_string(),
        start_ms,
        duration_ms,
        source_in_ms: 0,
        transform,
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
        fit_mode,
        start_frame,
        duration_frames,
        source_in_frame: None,
    }
}

/// 商品紹介の基本プロジェクト（V1: 背景格子, V2: 中央商品カード, Sub1: 商品字幕, A1: 音声）を構築する。
fn build_product_showcase_project(
    app: &ShitateyaApp,
    name: &str,
    bg_path: &Path,
    product_path: &Path,
    audio_path: &Path,
    fps: u32,
    total_frames: u64,
) -> String {
    let width = 320_u32;
    let height = 180_u32;
    let canvas = CanvasSpec {
        width,
        height,
        fps,
        background_hex: "#141820".to_string(),
    };
    let project = app
        .create_project(name.to_string(), canvas, "scenario")
        .expect("create project");
    let pid = project.document.id.clone();
    let total_ms = TimelineSequence::time_ms_for_frame_index(total_frames, fps);

    // V1: 一続きの背景映像（分割なし）
    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip(
            "clip_bg",
            "Background",
            bg_path,
            0,
            total_ms,
            Some(0),
            Some(total_frames),
            Some(ClipFitMode::Cover),
            ClipTransform::default(),
        ),
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("add bg clip");

    // V2: 中央の前景商品カード（鮮明なまま維持される対象）
    let product_tr = ClipTransform {
        zoom: 0.45,
        pan_x: 0.0,
        pan_y: -0.08,
        ..Default::default()
    };
    app.add_timeline_clip(
        &pid,
        "v2",
        make_clip(
            "clip_product",
            "ProductHero",
            product_path,
            0,
            total_ms,
            Some(0),
            Some(total_frames),
            Some(ClipFitMode::Contain),
            product_tr,
        ),
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("add product clip");

    // Sub1: 不透明背景プレート付き商品説明字幕（下部領域、1080p 基準 72px で 320x180 でも明瞭なプレート）
    let sub_style = SubtitleStyle {
        font_size: 72,
        position: SubtitlePosition::Bottom,
        color_hex: "#ffffff".to_string(),
        outline_color_hex: "#000000".to_string(),
        outline_width: 2.0,
        background_hex: "#101622".to_string(),
        background_opacity: 1.0,
        animation: SubtitleAnimation::None,
        ..Default::default()
    };

    app.upsert_subtitle_cue(
        &pid,
        "sub_1",
        SubtitleCue {
            id: "cue_product_title".to_string(),
            start_ms: 0,
            end_ms: total_ms,
            text: "LIMITED COFFEE".to_string(),
            style: sub_style,
            karaoke: None,
        },
        "scenario",
    )
    .expect("add subtitle cue");

    // A1: ナレーション／BGM 音声クリップ
    app.add_timeline_clip(
        &pid,
        "a_ambient",
        make_clip(
            "clip_audio",
            "Narration",
            audio_path,
            0,
            total_ms,
            None,
            None,
            None,
            ClipTransform::default(),
        ),
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("add audio clip");

    pid
}

/// シナリオ 1 & 3:
/// - 一続きの背景映像（分割なし）で「鮮明(0) → ぼかし強める → 一定時間保持（Hold および同値キーフレーム両対応）→ 鮮明(0)」を実証。
/// - 開始・中間・最大・保持・終了の背景鮮明度（勾配）が `開始 > 中間 > 最大 == 保持 < 終了` かつ `終了 ≈ 開始` を確認。
/// - `.sht` 保存→別インスタンス再読込後、Rust 確認再生 PNG、実 FFmpeg 書き出し MP4 の三者一致（PSNR >= 36dB / SSIM >= 0.98）を実証。
#[test]
fn scenario_1_continuous_background_blur_ramp_hold_return_and_three_way_parity() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("Skipping scenario_1: ffmpeg not available");
        return;
    }

    let dir = TempDir::new("blur_ramp_hold_return");
    let bg_path = dir.path("bg_grid.png");
    let product_path = dir.path("product.png");
    let audio_path = dir.path("narration.wav");
    write_sharp_background_grid_png(&bg_path, 320, 180);
    write_sharp_product_card_png(&product_path, 160, 160);
    write_sine_wav(&audio_path, 4_000, 440.0);

    let fps = 10_u32;
    let total_frames = 40_u64; // 4.0s @ 10fps

    // Hold 補間による保持・同値キーフレームによる保持の両方を検証
    for (mode_label, hold_easing) in [
        ("hold_easing", EasingKind::Hold),
        ("equal_value_linear", EasingKind::Linear),
    ] {
        let app = ShitateyaApp::new();
        let pid = build_product_showcase_project(
            &app,
            &format!("ProductBlur_{mode_label}"),
            &bg_path,
            &product_path,
            &audio_path,
            fps,
            total_frames,
        );

        // 背景クリップに GaussianBlur エフェクトを追加し、blur_radius キーフレームで山を作る
        app.add_clip_effect(
            &pid,
            "v1",
            "clip_bg",
            EffectSpec {
                id: "fx_bg_blur".to_string(),
                kind: EffectKind::GaussianBlur,
                enabled: true,
                intensity: 10.0,
                color_hex: None,
                secondary: None,
            },
            "scenario",
        )
        .expect("add gaussian blur effect");

        let kfs = [
            ("kf_b0", 0_u32, 0.0_f64, EasingKind::EaseInOut),
            ("kf_b1", 1_000, 14.0, hold_easing),
            ("kf_b2", 2_000, 14.0, EasingKind::EaseInOut),
            ("kf_b3", 3_000, 0.0, EasingKind::Linear),
        ];
        for (id, time_ms, value, easing) in kfs {
            app.upsert_clip_keyframe(
                &pid,
                "v1",
                "clip_bg",
                KeyframeSpec {
                    id: id.to_string(),
                    property: KeyframeProperty::BlurRadius,
                    time_ms,
                    value,
                    easing,
                },
                "scenario",
            )
            .expect("upsert blur keyframe");
        }

        // 一続きの背景クリップ（分割なし）であることを確認
        let tl = app.get_timeline(&pid).expect("get timeline");
        let v1_clips = &tl
            .tracks
            .iter()
            .find(|t| t.id == "v1")
            .expect("v1 track")
            .clips;
        assert_eq!(v1_clips.len(), 1, "background clip must remain unsplit");

        // 確認時点: 開始(0ms=f0), 中間(500ms=f5), 最大開始(1000ms=f10), 保持中央(1500ms=f15), 保持終端(2000ms=f20), 終了(3000ms=f30)
        let sample_frames: [u64; 6] = [0, 5, 10, 15, 20, 30];
        let mut preview_before_save: Vec<RgbaImage> = Vec::new();
        for &f in &sample_frames {
            let rendered = app
                .render_timeline_frame_at_index(&pid, f, None)
                .expect("render preview before save");
            preview_before_save.push(decode_png_rgba(&rendered.bytes));
        }

        // `.sht` 保存 → 別インスタンスへ再読込
        let sht_path = dir.path(&format!("project_{mode_label}.sht"));
        app.save_project_to_path(&pid, sht_path.to_str().expect("utf8 sht path"))
            .expect("save .sht");

        let reloaded_app = ShitateyaApp::new();
        let reopened = reloaded_app
            .open_project_from_path(sht_path.to_str().expect("utf8 sht path"), "scenario")
            .expect("reopen .sht");
        let reopened_pid = reopened.document.id.clone();

        // 実 FFmpeg MP4 書き出し
        let mp4_path = dir.path(&format!("export_{mode_label}.mp4"));
        let export_spec = VideoExportSpec {
            output_path: mp4_path.to_string_lossy().to_string(),
            width: 320,
            height: 180,
            fps,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: true,
        };
        reloaded_app
            .export_video_with_encoding(
                &reopened_pid,
                &export_spec,
                &high_fidelity_export_encoding(),
            )
            .expect("export mp4");

        // 背景領域（左側: 商品カードと字幕の外側 [8..88, 12..120]）の鮮明度を測定
        let bg_roi = (8_u32, 12_u32, 88_u32, 120_u32);
        let mut png_sharpness = Vec::new();
        let mut mp4_sharpness = Vec::new();

        for (idx, &f) in sample_frames.iter().enumerate() {
            let reloaded_png = decode_png_rgba(
                &reloaded_app
                    .render_timeline_frame_at_index(&reopened_pid, f, None)
                    .expect("render preview after reload")
                    .bytes,
            );
            let mp4_frame = extract_mp4_frame_rgba(&mp4_path, f);

            // 1) 保存前 PNG vs 再読込後 PNG は完全一致
            let save_psnr = compute_psnr_db(&preview_before_save[idx], &reloaded_png);
            let save_ssim = compute_ssim(&preview_before_save[idx], &reloaded_png);
            assert!(
                save_psnr >= 90.0 && save_ssim >= 0.999,
                "[{mode_label}] frame {f}: save/reload PNG mismatch (PSNR={save_psnr:.2}dB, SSIM={save_ssim:.4})"
            );

            // 2) Rust 確認再生 PNG vs 実 FFmpeg MP4 抽出フレームの高水準一致
            let parity_psnr = compute_psnr_db(&reloaded_png, &mp4_frame);
            let parity_ssim = compute_ssim(&reloaded_png, &mp4_frame);
            assert!(
                parity_psnr >= 36.0 && parity_ssim >= 0.98,
                "[{mode_label}] frame {f}: Preview PNG vs MP4 parity failed (PSNR={parity_psnr:.2}dB, SSIM={parity_ssim:.4})"
            );

            png_sharpness.push(region_edge_sharpness(
                &reloaded_png,
                bg_roi.0,
                bg_roi.1,
                bg_roi.2,
                bg_roi.3,
            ));
            mp4_sharpness.push(region_edge_sharpness(
                &mp4_frame, bg_roi.0, bg_roi.1, bg_roi.2, bg_roi.3,
            ));
        }

        // 開始(0) > 中間(1) > 最大(2) ≈ 保持中(3) ≈ 保持終端(4) < 終了(5) かつ 終了 ≈ 開始
        for (tag, s) in [("PNG", &png_sharpness), ("MP4", &mp4_sharpness)] {
            assert!(
                s[0] > s[1] * 2.0,
                "[{mode_label}/{tag}] start({:.2}) should be much sharper than mid({:.2})",
                s[0],
                s[1]
            );
            assert!(
                s[1] > s[2] * 1.4,
                "[{mode_label}/{tag}] mid({:.2}) should be sharper than peak({:.2})",
                s[1],
                s[2]
            );
            let plateau_max = s[2].max(s[3]).max(s[4]);
            let plateau_min = s[2].min(s[3]).min(s[4]);
            assert!(
                (plateau_max - plateau_min) <= plateau_max.max(1.0) * 0.05,
                "[{mode_label}/{tag}] hold plateau should stay constant: peak={:.2}, mid_hold={:.2}, end_hold={:.2}",
                s[2],
                s[3],
                s[4]
            );
            assert!(
                s[5] > s[2] * 3.0,
                "[{mode_label}/{tag}] end({:.2}) should return to sharp from peak({:.2})",
                s[5],
                s[2]
            );
            let start_end_rel = (s[0] - s[5]).abs() / s[0].max(1.0);
            let max_rel = if tag == "PNG" { 0.01 } else { 0.08 };
            assert!(
                start_end_rel < max_rel,
                "[{mode_label}/{tag}] end({:.2}) should match start({:.2}) sharpness (rel={:.4})",
                s[5],
                s[0],
                start_end_rel
            );
        }
        eprintln!(
            "[484 scenario_1 {mode_label}] PNG sharpness={png_sharpness:.2?}, MP4 sharpness={mp4_sharpness:.2?}"
        );
    }
}

/// シナリオ 2:
/// - ぼかしの山（キーフレーム時刻・保持区間）を +500ms ずらしても、前景商品の輪郭・画素、
///   字幕領域、および音声ストリームの位置・波形は一切変わらないことを検証する。
/// - 同時にスマートレンダーキャッシュ（`PreviewCachePlanner`）のセグメントハッシュが確実に変化し、
///   2 秒セグメント分割リサンプリングでも `BlurRadius` と `Hold` 境界が維持されることを検証する。
#[test]
fn scenario_2_shifting_blur_peak_preserves_product_subtitle_audio_and_updates_cache() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("Skipping scenario_2: ffmpeg not available");
        return;
    }

    let dir = TempDir::new("shift_blur_peak");
    let bg_path = dir.path("bg_grid.png");
    let product_path = dir.path("product.png");
    let audio_path = dir.path("narration.wav");
    write_sharp_background_grid_png(&bg_path, 320, 180);
    write_sharp_product_card_png(&product_path, 160, 160);
    write_sine_wav(&audio_path, 4_000, 440.0);

    let fps = 10_u32;
    let total_frames = 40_u64;
    let app = ShitateyaApp::new();
    let pid = build_product_showcase_project(
        &app,
        "ShiftBlurMountain",
        &bg_path,
        &product_path,
        &audio_path,
        fps,
        total_frames,
    );

    // 初期の山: 0ms(0) -> 1000ms(14, Hold) -> 2000ms(14, EaseInOut) -> 3000ms(0)
    for (id, time_ms, value, easing) in [
        ("kf_b0", 0_u32, 0.0_f64, EasingKind::EaseInOut),
        ("kf_b1", 1_000, 14.0, EasingKind::Hold),
        ("kf_b2", 2_000, 14.0, EasingKind::EaseInOut),
        ("kf_b3", 3_000, 0.0, EasingKind::Linear),
    ] {
        app.upsert_clip_keyframe(
            &pid,
            "v1",
            "clip_bg",
            KeyframeSpec {
                id: id.to_string(),
                property: KeyframeProperty::BlurRadius,
                time_ms,
                value,
                easing,
            },
            "scenario",
        )
        .expect("upsert initial blur keyframe");
    }

    let tl_before = app.get_timeline(&pid).expect("timeline before shift");
    let cache_before = PreviewCachePlanner::build_plan(
        &tl_before,
        320,
        180,
        Some("#141820"),
        PREVIEW_CACHE_SEGMENT_DURATION_MS,
        &BTreeMap::new(),
        |_| PreviewCacheSegmentState::Pending,
    );
    assert_eq!(
        cache_before.segments.len(),
        2,
        "4s timeline => 2x2s segments"
    );

    // 2 秒セグメント分割リサンプリングでも BlurRadius と Hold 境界が保たれることを確認
    let seg0 = slice_sequence_for_preview_segment(&tl_before, 0, 2_000);
    let seg1 = slice_sequence_for_preview_segment(&tl_before, 2_000, 4_000);
    let seg0_bg = seg0.sequence.tracks[0].clips.first().expect("seg0 bg clip");
    let seg1_bg = seg1.sequence.tracks[0].clips.first().expect("seg1 bg clip");
    assert!(
        seg0_bg
            .keyframes
            .iter()
            .any(|kf| kf.property == KeyframeProperty::BlurRadius && kf.easing == EasingKind::Hold),
        "segment 0 slice must preserve BlurRadius Hold keyframe"
    );
    assert!(
        seg1_bg
            .evaluate_blur_radius_at_ms(f64::from(seg1.local_range_start_ms) + 500.0, Some(fps))
            .is_some_and(|v| v > 1.0 && v < 13.5),
        "segment 1 slice must evaluate BlurRadius ramp-down accurately"
    );

    let mp4_before = dir.path("before_shift.mp4");
    app.export_video_with_encoding(
        &pid,
        &VideoExportSpec {
            output_path: mp4_before.to_string_lossy().to_string(),
            width: 320,
            height: 180,
            fps,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: true,
        },
        &high_fidelity_export_encoding(),
    )
    .expect("export before shift");

    let check_frames: [u64; 4] = [5, 15, 25, 30]; // 500ms, 1500ms, 2500ms, 3000ms
    let png_before: Vec<RgbaImage> = check_frames
        .iter()
        .map(|&f| {
            decode_png_rgba(
                &app.render_timeline_frame_at_index(&pid, f, None)
                    .expect("preview before shift")
                    .bytes,
            )
        })
        .collect();
    let mp4_frames_before: Vec<RgbaImage> = check_frames
        .iter()
        .map(|&f| extract_mp4_frame_rgba(&mp4_before, f))
        .collect();
    let audio_before = extract_mp4_audio_pcm_f32(&mp4_before);

    // ぼかしの山を +500ms 後ろへずらす: 500ms(0) -> 1500ms(14, Hold) -> 2500ms(14, EaseInOut) -> 3500ms(0)
    for (kf_id, new_time_ms) in [
        ("kf_b3", 3_500_u32),
        ("kf_b2", 2_500),
        ("kf_b1", 1_500),
        ("kf_b0", 500),
    ] {
        app.update_clip_keyframe(
            &pid,
            "v1",
            "clip_bg",
            kf_id,
            KeyframePatch {
                time_ms: Some(new_time_ms),
                value: None,
                easing: None,
            },
            "scenario",
        )
        .expect("shift blur keyframe");
    }

    // スマートレンダーキャッシュのハッシュが更新されていることを確認
    let tl_after = app.get_timeline(&pid).expect("timeline after shift");
    let cache_after = PreviewCachePlanner::build_plan(
        &tl_after,
        320,
        180,
        Some("#141820"),
        PREVIEW_CACHE_SEGMENT_DURATION_MS,
        &BTreeMap::new(),
        |_| PreviewCacheSegmentState::Pending,
    );
    assert_ne!(
        cache_before.segments[0].hash, cache_after.segments[0].hash,
        "segment 0 cache hash must invalidate after shifting blur peak"
    );
    assert_ne!(
        cache_before.segments[1].hash, cache_after.segments[1].hash,
        "segment 1 cache hash must invalidate after shifting blur peak"
    );

    let mp4_after = dir.path("after_shift.mp4");
    app.export_video_with_encoding(
        &pid,
        &VideoExportSpec {
            output_path: mp4_after.to_string_lossy().to_string(),
            width: 320,
            height: 180,
            fps,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: true,
        },
        &high_fidelity_export_encoding(),
    )
    .expect("export after shift");

    let png_after: Vec<RgbaImage> = check_frames
        .iter()
        .map(|&f| {
            decode_png_rgba(
                &app.render_timeline_frame_at_index(&pid, f, None)
                    .expect("preview after shift")
                    .bytes,
            )
        })
        .collect();
    let mp4_frames_after: Vec<RgbaImage> = check_frames
        .iter()
        .map(|&f| extract_mp4_frame_rgba(&mp4_after, f))
        .collect();
    let audio_after = extract_mp4_audio_pcm_f32(&mp4_after);

    // 1) 背景領域では山の移動が実際に観測できる（500ms は鮮明化、3000ms はぼかし化）
    let bg_roi = (8_u32, 12_u32, 88_u32, 120_u32);
    let bg_500_before =
        region_edge_sharpness(&png_before[0], bg_roi.0, bg_roi.1, bg_roi.2, bg_roi.3);
    let bg_500_after = region_edge_sharpness(&png_after[0], bg_roi.0, bg_roi.1, bg_roi.2, bg_roi.3);
    assert!(
        bg_500_after > bg_500_before * 2.0,
        "at 500ms background should become sharp after shifting peak right: before={bg_500_before:.2}, after={bg_500_after:.2}"
    );
    let bg_3000_before =
        region_edge_sharpness(&png_before[3], bg_roi.0, bg_roi.1, bg_roi.2, bg_roi.3);
    let bg_3000_after =
        region_edge_sharpness(&png_after[3], bg_roi.0, bg_roi.1, bg_roi.2, bg_roi.3);
    assert!(
        bg_3000_after < bg_3000_before * 0.5,
        "at 3000ms background should become blurred after shifting peak right: before={bg_3000_before:.2}, after={bg_3000_after:.2}"
    );

    // 2) 前景商品の内側 ROI（320x180 中央上寄り: 商品カード [120..200, 36..116] の厳密内側）と
    //    不透明プレート付き字幕の実描画矩形（#101622 プレート領域の内側）が一切変わらない
    let product_roi = (128_u32, 44_u32, 192_u32, 108_u32);
    let mut sub_x0 = 320_u32;
    let mut sub_y0 = 180_u32;
    let mut sub_x1 = 0_u32;
    let mut sub_y1 = 0_u32;
    for y in 120..180 {
        for x in 0..320 {
            let p = png_before[0].get_pixel(x, y);
            if p[0] == 0x10 && p[1] == 0x16 && p[2] == 0x22 {
                sub_x0 = sub_x0.min(x);
                sub_y0 = sub_y0.min(y);
                sub_x1 = sub_x1.max(x);
                sub_y1 = sub_y1.max(y);
            }
        }
    }
    assert!(
        sub_x1 > sub_x0 + 16 && sub_y1 > sub_y0 + 6,
        "opaque subtitle plate should be detected in lower band (got x={sub_x0}..{sub_x1}, y={sub_y0}..{sub_y1})"
    );
    // プレート角丸を避けて厳密な内側矩形（文字＋プレート）を抽出
    let subtitle_roi = (sub_x0 + 6, sub_y0 + 2, sub_x1 - 5, sub_y1 - 1);

    for (idx, &f) in check_frames.iter().enumerate() {
        let prod_png_before = crop_region(
            &png_before[idx],
            product_roi.0,
            product_roi.1,
            product_roi.2,
            product_roi.3,
        );
        let prod_png_after = crop_region(
            &png_after[idx],
            product_roi.0,
            product_roi.1,
            product_roi.2,
            product_roi.3,
        );
        assert_eq!(
            max_rgb_diff(&prod_png_before, &prod_png_after),
            0,
            "frame {f}: foreground product PNG pixels must be 100% bit-identical after shifting blur peak"
        );

        let sub_png_before = crop_region(
            &png_before[idx],
            subtitle_roi.0,
            subtitle_roi.1,
            subtitle_roi.2,
            subtitle_roi.3,
        );
        let sub_png_after = crop_region(
            &png_after[idx],
            subtitle_roi.0,
            subtitle_roi.1,
            subtitle_roi.2,
            subtitle_roi.3,
        );
        assert_eq!(
            max_rgb_diff(&sub_png_before, &sub_png_after),
            0,
            "frame {f}: subtitle PNG pixels must be 100% bit-identical after shifting blur peak"
        );

        let prod_mp4_before = crop_region(
            &mp4_frames_before[idx],
            product_roi.0,
            product_roi.1,
            product_roi.2,
            product_roi.3,
        );
        let prod_mp4_after = crop_region(
            &mp4_frames_after[idx],
            product_roi.0,
            product_roi.1,
            product_roi.2,
            product_roi.3,
        );
        let prod_mp4_psnr = compute_psnr_db(&prod_mp4_before, &prod_mp4_after);
        assert!(
            prod_mp4_psnr >= 40.0,
            "frame {f}: foreground product MP4 region must remain intact (PSNR={prod_mp4_psnr:.2}dB)"
        );

        // 移動後も全時点で Preview PNG と MP4 が高水準一致
        let full_parity_psnr = compute_psnr_db(&png_after[idx], &mp4_frames_after[idx]);
        let full_parity_ssim = compute_ssim(&png_after[idx], &mp4_frames_after[idx]);
        assert!(
            full_parity_psnr >= 36.0 && full_parity_ssim >= 0.98,
            "frame {f}: shifted blur Preview PNG vs MP4 mismatch (PSNR={full_parity_psnr:.2}dB, SSIM={full_parity_ssim:.4})"
        );
    }

    // 3) 書き出し音声波形（サンプル数・振幅）が完全一致
    assert_eq!(
        audio_before.len(),
        audio_after.len(),
        "exported audio sample count must remain identical"
    );
    let max_audio_diff = audio_before
        .iter()
        .zip(audio_after.iter())
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f32, f32::max);
    assert!(
        max_audio_diff < 1e-4,
        "exported audio waveform must be unchanged after shifting blur peak (max_diff={max_audio_diff})"
    );
}

/// シナリオ 3 (後方互換・無効化トグル):
/// - 変化点（`BlurRadius` キーフレーム）がない従来の一定ぼかしクリップが 100% 維持されること。
/// - `GaussianBlur` エフェクトを `enabled: false` にするとキーフレームを残したまま一時無効化でき、
///   再度 `enabled: true` にするとぼかしの山が復活することを検証する。
#[test]
fn scenario_3_legacy_constant_blur_preserved_and_effect_disable_toggle_respected() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("Skipping scenario_3: ffmpeg not available");
        return;
    }

    let dir = TempDir::new("legacy_constant_blur");
    let bg_path = dir.path("bg_grid.png");
    write_sharp_background_grid_png(&bg_path, 320, 180);

    let fps = 10_u32;
    let total_frames = 20_u64; // 2.0s @ 10fps
    let total_ms = TimelineSequence::time_ms_for_frame_index(total_frames, fps);

    let app = ShitateyaApp::new();
    let project = app
        .create_project(
            "LegacyConstantBlur".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps,
                background_hex: "#141820".to_string(),
            },
            "scenario",
        )
        .expect("create project");
    let pid = project.document.id.clone();

    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip(
            "clip_legacy",
            "LegacyBlurredBg",
            &bg_path,
            0,
            total_ms,
            Some(0),
            Some(total_frames),
            Some(ClipFitMode::Cover),
            ClipTransform::default(),
        ),
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("add legacy clip");

    // まず無ぼかし基準の鮮明度を取得
    let sharp_png = decode_png_rgba(
        &app.render_timeline_frame(&pid, 0, None)
            .expect("sharp baseline")
            .bytes,
    );
    let sharp_baseline = region_edge_sharpness(&sharp_png, 16, 16, 304, 164);

    // 従来の一定ぼかし（BlurRadius キーフレームなし）
    app.add_clip_effect(
        &pid,
        "v1",
        "clip_legacy",
        EffectSpec {
            id: "fx_const_blur".to_string(),
            kind: EffectKind::GaussianBlur,
            enabled: true,
            intensity: 10.0,
            color_hex: None,
            secondary: None,
        },
        "scenario",
    )
    .expect("add legacy constant blur");

    let tl = app.get_timeline(&pid).expect("get timeline");
    let legacy_clip = &tl.tracks[0].clips[0];
    assert!(
        !legacy_clip.has_keyframed_blur(),
        "constant blur clip must not trigger keyframed blur path"
    );

    let legacy_mp4 = dir.path("legacy_constant_blur.mp4");
    let export_spec = VideoExportSpec {
        output_path: legacy_mp4.to_string_lossy().to_string(),
        width: 320,
        height: 180,
        fps,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let render_plan = tl
        .build_render_plan(&export_spec)
        .expect("build legacy render plan");
    assert!(
        render_plan.raw_rgba_stream_layer_indices().is_empty(),
        "legacy constant blur clip must preserve native FFmpeg gblur path"
    );
    app.export_video_with_encoding(&pid, &export_spec, &high_fidelity_export_encoding())
        .expect("export legacy constant blur");

    let mut legacy_png_sharpness = Vec::new();
    let mut legacy_mp4_sharpness = Vec::new();
    for f in [0_u64, 5, 10, 15] {
        let png = decode_png_rgba(
            &app.render_timeline_frame_at_index(&pid, f, None)
                .expect("render legacy preview")
                .bytes,
        );
        let mp4 = extract_mp4_frame_rgba(&legacy_mp4, f);
        legacy_png_sharpness.push(region_edge_sharpness(&png, 16, 16, 304, 164));
        legacy_mp4_sharpness.push(region_edge_sharpness(&mp4, 16, 16, 304, 164));
        let ssim = compute_ssim(&png, &mp4);
        assert!(
            ssim >= 0.80,
            "legacy constant blur frame {f} PNG vs MP4 SSIM too low: {ssim:.4}"
        );
    }
    for (tag, vals) in [
        ("PNG", &legacy_png_sharpness),
        ("MP4", &legacy_mp4_sharpness),
    ] {
        let min_v = vals.iter().copied().fold(f64::INFINITY, f64::min);
        let max_v = vals.iter().copied().fold(0.0_f64, f64::max);
        assert!(
            max_v < sharp_baseline * 0.35,
            "[{tag}] legacy constant blur must clearly blur all frames (max={max_v:.2}, baseline={sharp_baseline:.2})"
        );
        let rel_tol = if tag == "MP4" { 0.10 } else { 0.05 };
        assert!(
            (max_v - min_v) <= max_v.max(1.0) * rel_tol,
            "[{tag}] legacy constant blur must stay constant across frames: {vals:?}"
        );
    }

    // キーフレームを追加した上で、効果トグルを OFF にすると鮮明へ戻り、ON でぼかしが復活する
    app.upsert_clip_keyframe(
        &pid,
        "v1",
        "clip_legacy",
        KeyframeSpec {
            id: "kf_toggle_0".to_string(),
            property: KeyframeProperty::BlurRadius,
            time_ms: 0,
            value: 0.0,
            easing: EasingKind::Linear,
        },
        "scenario",
    )
    .expect("add blur kf 0");
    app.upsert_clip_keyframe(
        &pid,
        "v1",
        "clip_legacy",
        KeyframeSpec {
            id: "kf_toggle_1".to_string(),
            property: KeyframeProperty::BlurRadius,
            time_ms: 1_000,
            value: 14.0,
            easing: EasingKind::Linear,
        },
        "scenario",
    )
    .expect("add blur kf 1");

    // 効果 OFF
    app.add_clip_effect(
        &pid,
        "v1",
        "clip_legacy",
        EffectSpec {
            id: "fx_const_blur".to_string(),
            kind: EffectKind::GaussianBlur,
            enabled: false,
            intensity: 10.0,
            color_hex: None,
            secondary: None,
        },
        "scenario",
    )
    .expect("disable gaussian blur effect");

    let disabled_png = decode_png_rgba(
        &app.render_timeline_frame(&pid, 1_000, None)
            .expect("render disabled blur")
            .bytes,
    );
    let disabled_sharpness = region_edge_sharpness(&disabled_png, 16, 16, 304, 164);
    assert!(
        (disabled_sharpness - sharp_baseline).abs() / sharp_baseline.max(1.0) < 0.05,
        "disabled blur effect must restore sharp frame (got={disabled_sharpness:.2}, baseline={sharp_baseline:.2})"
    );

    // 効果再 ON
    app.add_clip_effect(
        &pid,
        "v1",
        "clip_legacy",
        EffectSpec {
            id: "fx_const_blur".to_string(),
            kind: EffectKind::GaussianBlur,
            enabled: true,
            intensity: 10.0,
            color_hex: None,
            secondary: None,
        },
        "scenario",
    )
    .expect("re-enable gaussian blur effect");

    let reenabled_png = decode_png_rgba(
        &app.render_timeline_frame(&pid, 1_000, None)
            .expect("render re-enabled blur")
            .bytes,
    );
    let reenabled_sharpness = region_edge_sharpness(&reenabled_png, 16, 16, 304, 164);
    assert!(
        reenabled_sharpness < sharp_baseline * 0.30,
        "re-enabled blur effect must restore keyframed blur peak (got={reenabled_sharpness:.2}, baseline={sharp_baseline:.2})"
    );
}
