//! 実運用 QA シナリオテスト: Issue #653（複数定番演出を同時に重ねた実践 3 作品の確認・書き出し・保存復元）
//!
//! 正本: docs/system/scenarios/real-production-showcase-qa-653.md
//!
//! 1. Production 1: 横長 16:9 紹介映像（3 段時差コラージュ + 映画黒帯 + 独自 .cube LUT +
//!    CrossDissolve + 日本語スタイル付き字幕 + ナレーション/BGM ダッキング & 音声整音）
//! 2. Production 2: 縦長 9:16 短尺映像 288x512 / 23.976fps（2.5D 奥行きカメラ + DoF + 親子階層 +
//!    複合ネストクリップ + トラックマット + 背面/前面パーティクル + TrimPath + 3D メッシュ + PreviewCache 無効化）
//! 3. Production 3: プロ向け多層写真合成（Multiply/Screen/Overlay/SoftLight + 反転/無効マスク +
//!    選択範囲クリップ調整 + 3D 写真レイヤー + 日本語レイヤー名 -> PNG / 白背景 JPEG / WebP / PSD 往復 / .sht 保存復元）

use std::f64::consts::PI;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Instant;

use image::{ImageFormat, Rgba, RgbaImage};
use psd::Psd;
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::presets::adapters::render_scene_overlays_png;
use shitateya_core::features::presets::domain::SceneOverlaySpec;
use shitateya_core::features::project::application::flows::LayerPatch;
use shitateya_core::features::project::domain::{
    BlendMode, BrushStrokeMode, CanvasSelection, CanvasSpec, ColorAdjustment, LayerBrushStroke,
    LayerKind, Model3dLayerEnvironmentPreset, Model3dLayerSpec, SelectionShape,
};
use shitateya_core::features::render::domain::{
    composite_retouch_scene, BrushPoint, BrushStrokeSpec, BrushTarget, CurvePoint,
    DecodedLayerImage, ImageExportFormat, ImageExportOptions, LayerEffectSpec, LayerTransformSpec,
    ProLayerSpec, RenderAdjustment, RetouchLayerSpec, RetouchRenderRequest,
    SelectionShape as RenderSelectionShape, SelectionSpec, ToneCurveSpec,
};
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipAdvancedColorSpec, ClipColorAdjustment, ClipDepthPlaneSpec, ClipFitMode,
    ClipLutSpec, ClipPlacementMode, ClipTrackMatteSpec, ClipTransform, CompoundClipSelectionRef,
    CreateCompoundClipSpec, CustomLutEntry, DepthCameraKeyframe, DepthCameraSpec,
    DepthFocusKeyframe, DepthFocusMode, DuckingRule, EasingKind, EncoderSpeed, ExportQuality,
    KeyframeProperty, KeyframeSpec, Model3dCameraKeyframeSpec, Model3dClipSpec,
    Model3dEnvironmentPreset, Model3dTransformKeyframeSpec, NestedClipPatch, ParticleKind,
    ParticleLayer, ParticleLayerDepth, RationalFps, SubtitleCue, SubtitleStyle, TimelineClip,
    TrackKind, TrackMatteMode, TransitionKind, TransitionSpec, TrimPathAnchor, TrimPathLineCap,
    TrimPathLineJoin, TrimPathMarkerKind, TrimPathMarkerSpec, TrimPathOverlay,
    VideoEncodingSettings, VideoExportSpec, VoiceCleanupSpec,
};

// ============================================================================
// 共通ヘルパー（一時ディレクトリ・手続き生成素材・FFmpeg/FFprobe・画質/音声帯域計測）
// ============================================================================

static DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_showcase_653_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create scratch dir");
        Self { root }
    }

    fn path(&self) -> &Path {
        &self.root
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn new_app_with_cache(cache_dir: &Path) -> ShitateyaApp {
    ShitateyaApp::with_in_memory_presets().with_preview_cache_dir(cache_dir)
}

fn decode_png(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory(bytes)
        .expect("decode png")
        .to_rgba8()
}

fn save_png(path: &Path, img: &RgbaImage) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create png parent");
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("save png");
}

fn compute_psnr_and_ssim_roi(
    a: &RgbaImage,
    b: &RgbaImage,
    x0: u32,
    y0: u32,
    x1: u32,
    y1: u32,
) -> (f64, f64) {
    assert_eq!(a.dimensions(), b.dimensions(), "image dimensions mismatch");
    let roi_w = (x1 - x0) as usize;
    let roi_h = (y1 - y0) as usize;
    let total_px = roi_w * roi_h;
    assert!(total_px > 0, "empty ROI");

    let mut mse_sum = 0.0;
    let mut mean_a = 0.0;
    let mut mean_b = 0.0;
    let mut la = Vec::with_capacity(total_px);
    let mut lb = Vec::with_capacity(total_px);

    for y in y0..y1 {
        for x in x0..x1 {
            let pa = a.get_pixel(x, y);
            let pb = b.get_pixel(x, y);
            for c in 0..3 {
                let d = f64::from(pa[c]) - f64::from(pb[c]);
                mse_sum += d * d;
            }
            let ya =
                0.2126 * f64::from(pa[0]) + 0.7152 * f64::from(pa[1]) + 0.0722 * f64::from(pa[2]);
            let yb =
                0.2126 * f64::from(pb[0]) + 0.7152 * f64::from(pb[1]) + 0.0722 * f64::from(pb[2]);
            mean_a += ya;
            mean_b += yb;
            la.push(ya);
            lb.push(yb);
        }
    }

    let mse = mse_sum / (total_px as f64 * 3.0);
    let psnr = if mse <= 1e-12 {
        99.0
    } else {
        10.0 * ((255.0_f64 * 255.0) / mse).log10()
    };

    mean_a /= total_px as f64;
    mean_b /= total_px as f64;
    let mut var_a = 0.0;
    let mut var_b = 0.0;
    let mut cov = 0.0;
    for (&ya, &yb) in la.iter().zip(lb.iter()) {
        let da = ya - mean_a;
        let db = yb - mean_b;
        var_a += da * da;
        var_b += db * db;
        cov += da * db;
    }
    var_a /= total_px as f64;
    var_b /= total_px as f64;
    cov /= total_px as f64;
    let c1 = (0.01_f64 * 255.0).powi(2);
    let c2 = (0.03_f64 * 255.0).powi(2);
    let ssim = ((2.0 * mean_a * mean_b + c1) * (2.0 * cov + c2))
        / ((mean_a * mean_a + mean_b * mean_b + c1) * (var_a + var_b + c2));
    (psnr, ssim)
}

fn compute_psnr_and_ssim(a: &RgbaImage, b: &RgbaImage) -> (f64, f64) {
    compute_psnr_and_ssim_roi(a, b, 0, 0, a.width(), a.height())
}

fn diff_pixels_roi(a: &RgbaImage, b: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> usize {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut diff = 0usize;
    for y in y0..y1 {
        for x in x0..x1 {
            if a.get_pixel(x, y) != b.get_pixel(x, y) {
                diff += 1;
            }
        }
    }
    diff
}

fn total_diff_pixels(a: &RgbaImage, b: &RgbaImage) -> usize {
    diff_pixels_roi(a, b, 0, 0, a.width(), a.height())
}

fn extract_mp4_frame_at_index(mp4_path: &Path, frame_index: u64, out_png: &Path) -> RgbaImage {
    let status = Command::new("ffmpeg")
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            mp4_path.to_str().unwrap(),
            "-vf",
            &format!("select=eq(n\\,{frame_index})"),
            "-fps_mode",
            "passthrough",
            "-frames:v",
            "1",
            out_png.to_str().unwrap(),
        ])
        .status()
        .expect("run ffmpeg frame extraction");
    assert!(
        status.success(),
        "ffmpeg extract frame {frame_index} failed from {}",
        mp4_path.display()
    );
    image::open(out_png)
        .expect("open extracted frame")
        .to_rgba8()
}

fn ffprobe_json(mp4_path: &Path) -> serde_json::Value {
    let output = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_streams",
            "-show_format",
            mp4_path.to_str().unwrap(),
        ])
        .output()
        .expect("run ffprobe");
    assert!(
        output.status.success(),
        "ffprobe failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).expect("parse ffprobe json")
}

fn extract_mp4_audio_f32_mono(mp4_path: &Path, sample_rate: u32) -> Vec<f32> {
    let output = Command::new("ffmpeg")
        .args([
            "-v",
            "error",
            "-i",
            mp4_path.to_str().unwrap(),
            "-ac",
            "1",
            "-ar",
            &sample_rate.to_string(),
            "-f",
            "f32le",
            "pipe:1",
        ])
        .output()
        .expect("extract audio pcm");
    assert!(
        output.status.success(),
        "ffmpeg extract audio failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    output
        .stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect()
}

/// Goertzel 法で指定周波数帯の振幅（RMS 相当）を Hann 窓付きで計測する。
fn band_rms_hann(
    samples: &[f32],
    sample_rate: u32,
    start_ms: u32,
    end_ms: u32,
    freq_hz: f64,
) -> f64 {
    let i0 = ((f64::from(start_ms) / 1000.0) * f64::from(sample_rate)).round() as usize;
    let i1 = ((f64::from(end_ms) / 1000.0) * f64::from(sample_rate))
        .round()
        .min(samples.len() as f64) as usize;
    assert!(i1 > i0 + 64, "window too short: {start_ms}..{end_ms}ms");
    let slice = &samples[i0..i1];
    let n = slice.len() as f64;
    let k = (0.5 + (n * freq_hz) / f64::from(sample_rate)).floor();
    let omega = (2.0 * PI * k) / n;
    let coeff = 2.0 * omega.cos();
    let mut s_prev = 0.0_f64;
    let mut s_prev2 = 0.0_f64;
    let mut win_sum = 0.0_f64;
    for (idx, &x) in slice.iter().enumerate() {
        let w = 0.5 * (1.0 - (2.0 * PI * idx as f64 / (n - 1.0)).cos());
        let s = f64::from(x) * w + coeff * s_prev - s_prev2;
        s_prev2 = s_prev;
        s_prev = s;
        win_sum += w;
    }
    let power = s_prev2 * s_prev2 + s_prev * s_prev - coeff * s_prev * s_prev2;
    let mag = power.max(0.0).sqrt() * 2.0 / win_sum.max(1e-9);
    mag / 2.0_f64.sqrt()
}

fn to_db(rms: f64) -> f64 {
    20.0 * rms.max(1e-9).log10()
}

fn write_wav_mono(path: &Path, sample_rate: u32, samples: &[f32]) {
    let data_bytes = (samples.len() * 2) as u32;
    let mut buf = Vec::with_capacity(44 + data_bytes as usize);
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    buf.extend_from_slice(b"WAVE");
    buf.extend_from_slice(b"fmt ");
    buf.extend_from_slice(&16u32.to_le_bytes());
    buf.extend_from_slice(&1u16.to_le_bytes()); // PCM
    buf.extend_from_slice(&1u16.to_le_bytes()); // mono
    buf.extend_from_slice(&sample_rate.to_le_bytes());
    buf.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    buf.extend_from_slice(&2u16.to_le_bytes());
    buf.extend_from_slice(&16u16.to_le_bytes());
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_bytes.to_le_bytes());
    for &s in samples {
        let pcm = (s.clamp(-1.0, 1.0) * 32767.0).round() as i16;
        buf.extend_from_slice(&pcm.to_le_bytes());
    }
    fs::write(path, buf).expect("write wav");
}

fn generate_sine_wav(path: &Path, sample_rate: u32, duration_sec: f64, freq_hz: f64, amp: f64) {
    let total = (f64::from(sample_rate) * duration_sec).round() as usize;
    let samples: Vec<f32> = (0..total)
        .map(|i| {
            let t = i as f64 / f64::from(sample_rate);
            ((2.0 * PI * freq_hz * t).sin() * amp) as f32
        })
        .collect();
    write_wav_mono(path, sample_rate, &samples);
}

fn generate_narration_composite_wav(path: &Path, sample_rate: u32, duration_sec: f64) {
    let total = (f64::from(sample_rate) * duration_sec).round() as usize;
    let samples: Vec<f32> = (0..total)
        .map(|i| {
            let t = i as f64 / f64::from(sample_rate);
            // 低周波ランブル 60Hz + 音声基音 440Hz + 明瞭度帯 2800Hz + 歯擦音 6800Hz
            let v = 0.25 * (2.0 * PI * 60.0 * t).sin()
                + 0.35 * (2.0 * PI * 440.0 * t).sin()
                + 0.15 * (2.0 * PI * 2800.0 * t).sin()
                + 0.22 * (2.0 * PI * 6800.0 * t).sin();
            v as f32
        })
        .collect();
    write_wav_mono(path, sample_rate, &samples);
}

/// 明確に色味を変える手続き生成 .cube 3D LUT（暖色寄りシネマ調＋青抑制）
fn generate_warm_cinema_cube_lut() -> String {
    let size = 4;
    let mut s = format!("TITLE \"WarmCinemaQA\"\nLUT_3D_SIZE {size}\n");
    for b in 0..size {
        for g in 0..size {
            for r in 0..size {
                let rf = f64::from(r) / f64::from(size - 1);
                let gf = f64::from(g) / f64::from(size - 1);
                let bf = f64::from(b) / f64::from(size - 1);
                let nr = (rf * 1.18 + 0.08).clamp(0.0, 1.0);
                let ng = (gf * 0.94 + 0.02).clamp(0.0, 1.0);
                let nb = (bf * 0.52).clamp(0.0, 1.0);
                s.push_str(&format!("{nr:.5} {ng:.5} {nb:.5}\n"));
            }
        }
    }
    s
}

/// 手続き生成の立方体 .obj メッシュ
fn write_cube_obj(path: &Path) {
    let obj = "\
# Synthetic QA Cube
v -0.8 -0.8 -0.8
v  0.8 -0.8 -0.8
v  0.8  0.8 -0.8
v -0.8  0.8 -0.8
v -0.8 -0.8  0.8
v  0.8 -0.8  0.8
v  0.8  0.8  0.8
v -0.8  0.8  0.8
f 1 3 2
f 1 4 3
f 5 6 7
f 5 7 8
f 1 2 6
f 1 6 5
f 2 3 7
f 2 7 6
f 3 4 8
f 3 8 7
f 4 1 5
f 4 5 8
";
    fs::write(path, obj).expect("write cube obj");
}

/// FFmpeg で手続き生成の短い高コントラスト背景 MP4 を作る（FFmpeg 6 & 9 互換）
fn generate_synthetic_mp4(path: &Path, w: u32, h: u32, fps: u32, duration_sec: f64, color: &str) {
    let status = Command::new("ffmpeg")
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            &format!("color=c={color}:s={w}x{h}:r={fps}:d={duration_sec:.3}"),
            "-vf",
            "drawgrid=w=40:h=40:t=2:c=white@0.65,drawbox=x=iw/4:y=ih/4:w=iw/2:h=ih/2:color=yellow@0.5:t=4",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            "18",
            "-preset",
            "ultrafast",
            path.to_str().unwrap(),
        ])
        .status()
        .expect("generate synthetic mp4");
    assert!(status.success(), "ffmpeg synthetic mp4 failed");
}

fn generate_stripe_card_png(path: &Path, w: u32, h: u32, primary: [u8; 3], secondary: [u8; 3]) {
    let mut img = RgbaImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let stripe = ((x / 12) + (y / 12)) % 2 == 0;
            let c = if stripe { primary } else { secondary };
            img.put_pixel(x, y, Rgba([c[0], c[1], c[2], 255]));
        }
    }
    for y in 0..h {
        for x in 0..w {
            if x < 3 || y < 3 || x + 3 >= w || y + 3 >= h {
                img.put_pixel(x, y, Rgba([248, 248, 248, 255]));
            }
        }
    }
    save_png(path, &img);
}

fn fast_export_encoding() -> VideoEncodingSettings {
    VideoEncodingSettings {
        quality: ExportQuality::SocialHigh,
        encoder_preset: Some(EncoderSpeed::Fast),
        ..VideoEncodingSettings::default()
    }
}

fn make_clip(id: &str, name: &str, path: &Path, start_ms: u32, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: path.to_string_lossy().to_string(),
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

fn make_layer_patch(
    visible: Option<bool>,
    opacity: Option<f64>,
    blend_mode: Option<BlendMode>,
    adjustment: Option<ColorAdjustment>,
) -> LayerPatch {
    LayerPatch {
        name: None,
        visible,
        opacity,
        blend_mode,
        adjustment,
        locked: None,
    }
}

// ============================================================================
// Production 1: 横長 16:9 紹介映像
// 3 段時差コラージュ + 映画黒帯 + 独自 .cube LUT + CrossDissolve + 日本語字幕
// + ナレーション/BGM ダッキング & 音声整音
// ============================================================================

#[test]
fn production_1_collage_letterbox_lut_dissolve_subtitle_audio_ducking_qa() {
    let started = Instant::now();
    let dir = ScratchDir::new("prod1");
    let root = dir.path();

    let w: u32 = 320;
    let h: u32 = 180;
    let fps: u32 = 24;
    let total_ms: u32 = 2_500;

    let bar_h = ((f64::from(h) - f64::from(w) / 2.35) * 0.5).round() as u32;
    let roi_y0 = bar_h + 2;
    let roi_y1 = h - bar_h - 2;

    let bg_scene1_mp4 = root.join("scene1_bg.mp4");
    generate_synthetic_mp4(&bg_scene1_mp4, w, h, fps, 2.0, "#1c365c");

    let scene2_png = root.join("scene2_bg.png");
    generate_stripe_card_png(&scene2_png, w, h, [22, 138, 118], [16, 74, 68]);

    let row1_png = root.join("row1.png");
    let row2_png = root.join("row2.png");
    let row3_png = root.join("row3.png");
    generate_stripe_card_png(&row1_png, 260, 40, [220, 72, 62], [140, 32, 32]);
    generate_stripe_card_png(&row2_png, 260, 40, [52, 148, 232], [24, 78, 148]);
    generate_stripe_card_png(&row3_png, 260, 40, [238, 178, 42], [148, 98, 18]);

    let letterbox_bytes = render_scene_overlays_png(
        w,
        h,
        &[SceneOverlaySpec::CinemaLetterbox {
            aspect_ratio: 2.35,
            color_hex: "#000000".to_string(),
            opacity: 1.0,
        }],
    )
    .expect("render cinema letterbox png");
    let letterbox_png = root.join("cinema_letterbox.png");
    fs::write(&letterbox_png, &letterbox_bytes).expect("write letterbox png");

    let narration_wav = root.join("narration.wav");
    generate_narration_composite_wav(&narration_wav, 48_000, 1.2); // 配置区間 200..1400ms
    let bgm_wav = root.join("bgm.wav");
    generate_sine_wav(&bgm_wav, 48_000, 2.5, 220.0, 0.45); // 全尺 0..2500ms

    let app = new_app_with_cache(&root.join("cache"));
    let project = app
        .create_project(
            "Production1_Showcase16x9".to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps,
                background_hex: "#10141c".to_string(),
            },
            "test",
        )
        .expect("create project");
    let pid = project.document.id.clone();

    let seq0 = app.get_timeline(&pid).expect("get timeline");
    let v1_id = seq0
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::Video)
        .expect("default video track")
        .id
        .clone();
    let v2_id = "track_v2".to_string();
    let v3_id = "track_v3".to_string();
    let v4_id = "track_v4".to_string();
    let v5_id = "track_v5_lb".to_string();
    let sub_id = "track_sub1".to_string();
    let a1_id = seq0
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::AudioSfx)
        .map(|t| t.id.clone())
        .unwrap_or_else(|| "track_a1".to_string());
    let a2_id = seq0
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::AudioBgm)
        .map(|t| t.id.clone())
        .unwrap_or_else(|| "track_a2_bgm".to_string());

    for (id, name, kind) in [
        (&v2_id, "V2_コラージュ上段", TrackKind::Video),
        (&v3_id, "V3_コラージュ中段", TrackKind::Video),
        (&v4_id, "V4_コラージュ下段", TrackKind::Video),
        (&v5_id, "V5_映画風黒帯", TrackKind::Video),
        (&sub_id, "字幕_日本語", TrackKind::Subtitle),
    ] {
        app.add_timeline_track(&pid, id.clone(), name.to_string(), kind, "test")
            .expect("add track");
    }
    if !seq0.tracks.iter().any(|t| t.kind == TrackKind::AudioSfx) {
        app.add_timeline_track(
            &pid,
            a1_id.clone(),
            "A1_ナレーション".to_string(),
            TrackKind::AudioSfx,
            "test",
        )
        .expect("add a1");
    }
    if !seq0.tracks.iter().any(|t| t.kind == TrackKind::AudioBgm) {
        app.add_timeline_track(
            &pid,
            a2_id.clone(),
            "A2_BGM".to_string(),
            TrackKind::AudioBgm,
            "test",
        )
        .expect("add a2");
    }

    // 独自 .cube LUT 登録
    let lut_id = "lut_warm_cinema_qa".to_string();
    app.upsert_custom_lut(
        &pid,
        CustomLutEntry {
            id: lut_id.clone(),
            title: "暖色シネマQA".to_string(),
            cube_text: generate_warm_cinema_cube_lut(),
        },
        "test",
    )
    .expect("upsert custom lut");

    // V1: シーン1 (0..1700ms) -> CrossDissolve (400ms) -> シーン2 (1300..2500ms)
    let mut s1 = make_clip("p1_s1", "シーン1背景", &bg_scene1_mp4, 0, 1_700);
    s1.adjustment = ClipColorAdjustment {
        exposure: 0.12,
        contrast: 0.15,
        saturation: 0.18,
        temperature: 0.15,
        ..ClipColorAdjustment::default()
    };
    app.add_timeline_clip(&pid, &v1_id, s1, ClipPlacementMode::Overlay, "test")
        .expect("add s1");

    let mut s2 = make_clip("p1_s2", "シーン2背景", &scene2_png, 1_300, 1_200);
    s2.transition_in = Some(TransitionSpec {
        kind: TransitionKind::CrossDissolve,
        duration_ms: 400,
    });
    app.add_timeline_clip(&pid, &v1_id, s2, ClipPlacementMode::Overlay, "test")
        .expect("add s2");

    let adv_lut = ClipAdvancedColorSpec {
        lut: Some(ClipLutSpec {
            selected_lut_id: Some(lut_id.clone()),
            intensity: 1.0,
            bypassed: false,
        }),
        ..ClipAdvancedColorSpec::default()
    };
    app.set_clip_advanced_color(&pid, "p1_s1", Some(adv_lut.clone()), "test")
        .expect("apply lut to s1");
    app.set_clip_advanced_color(&pid, "p1_s2", Some(adv_lut.clone()), "test")
        .expect("apply lut to s2");

    // V2..V4: 3 段時差コラージュ（左 / 右 / 左 から EaseOut で進入）
    let row_configs = [
        (&v2_id, "p1_row1", &row1_png, 0u32, -1.0_f64, -0.36_f64),
        (&v3_id, "p1_row2", &row2_png, 150u32, 1.0_f64, 0.0_f64),
        (&v4_id, "p1_row3", &row3_png, 300u32, -1.0_f64, 0.36_f64),
    ];
    for (track_id, cid, path, start_ms, start_pan_x, target_pan_y) in row_configs {
        let mut c = make_clip(cid, cid, path, start_ms, 1_550 - start_ms);
        c.fit_mode = Some(ClipFitMode::Contain);
        c.transform = ClipTransform {
            zoom: 0.72,
            pan_x: 0.0,
            pan_y: target_pan_y,
            ..ClipTransform::default()
        };
        c.keyframes = vec![
            KeyframeSpec {
                id: format!("{cid}_kf0"),
                property: KeyframeProperty::PanX,
                time_ms: 0,
                value: start_pan_x,
                easing: EasingKind::EaseOut,
            },
            KeyframeSpec {
                id: format!("{cid}_kf1"),
                property: KeyframeProperty::PanX,
                time_ms: 550,
                value: 0.0,
                easing: EasingKind::EaseOut,
            },
        ];
        app.add_timeline_clip(&pid, track_id, c, ClipPlacementMode::Overlay, "test")
            .expect("add collage row");
    }

    // V5: 映画風黒帯（全尺）
    let lb_clip = make_clip("p1_letterbox", "映画黒帯", &letterbox_png, 0, total_ms);
    app.add_timeline_clip(&pid, &v5_id, lb_clip, ClipPlacementMode::Overlay, "test")
        .expect("add letterbox");

    // 字幕: 黒帯より前面に描画されるべき日本語テロップ
    let make_sub = || SubtitleCue {
        id: "sub_ja_1".to_string(),
        start_ms: 200,
        end_ms: 2_400,
        text: "仕立て屋で映画調の映像を仕上げる".to_string(),
        style: SubtitleStyle {
            font_size: 84,
            color_hex: "#fff4a8".to_string(),
            outline_color_hex: "#101018".to_string(),
            outline_width: 3.0,
            background_hex: "#000000".to_string(),
            background_opacity: 0.85,
            offset_y: 0.0,
            ..SubtitleStyle::default()
        },
        karaoke: None,
    };
    app.upsert_subtitle_cue(&pid, &sub_id, make_sub(), "test")
        .expect("upsert subtitle");

    // 音声: ナレーション（配置区間 200..1400ms）＋ BGM（全尺 0..2500ms）
    let narr_clip = make_clip("p1_narr", "ナレーション", &narration_wav, 200, 1_200);
    app.add_timeline_clip(&pid, &a1_id, narr_clip, ClipPlacementMode::Overlay, "test")
        .expect("add narration");
    let bgm_clip = make_clip("p1_bgm", "BGM", &bgm_wav, 0, total_ms);
    app.add_timeline_clip(&pid, &a2_id, bgm_clip, ClipPlacementMode::Overlay, "test")
        .expect("add bgm");

    // 音声整音 ON (narration_deess) + ダッキング (-12dB)
    let voice_spec = VoiceCleanupSpec::from_preset("narration_deess").expect("narration_deess");
    app.set_track_voice_cleanup(&pid, &a1_id, Some(voice_spec), "test")
        .expect("set voice cleanup");
    app.upsert_ducking_rule(
        &pid,
        DuckingRule {
            id: "duck_bgm_on_narr".to_string(),
            trigger_track_id: a1_id.clone(),
            target_track_id: a2_id.clone(),
            attenuation_db: -12.0,
            attack_ms: 40,
            release_ms: 80,
            enabled: true,
        },
        "test",
    )
    .expect("upsert ducking rule");

    // 確認時刻: 400ms (frame 10), 1500ms (frame 36), 2200ms (frame 53)
    let check_times = [400u32, 1_500u32, 2_200u32];
    let check_frames: Vec<u64> = check_times
        .iter()
        .map(|&ms| ((f64::from(ms) * f64::from(fps)) / 1000.0).round() as u64)
        .collect();

    let preview_before: Vec<Vec<u8>> = check_frames
        .iter()
        .map(|&idx| {
            app.render_timeline_frame_at_index(&pid, idx, None)
                .expect("render preview frame")
                .bytes
        })
        .collect();

    // MP4 書き出し（整音 ON）
    let out_mp4 = root.join("prod1_full.mp4");
    let export_spec = VideoExportSpec {
        output_path: out_mp4.to_string_lossy().to_string(),
        width: w,
        height: h,
        fps,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: true,
    };
    let encoding = fast_export_encoding();
    let export_res = app
        .export_video_with_encoding(&pid, &export_spec, &encoding)
        .expect("export prod1 mp4");
    assert!(export_res.executed_ffmpeg, "ffmpeg must actually execute");
    println!(
        "[Prod1] Exported duration={}ms in {:.2}s -> {}",
        export_res.duration_ms,
        started.elapsed().as_secs_f64(),
        out_mp4.display()
    );

    // 1. FFprobe: 映像/音声ストリーム存在・尺精度
    let probe = ffprobe_json(&out_mp4);
    let streams = probe["streams"].as_array().expect("streams array");
    let v_stream = streams
        .iter()
        .find(|s| s["codec_type"] == "video")
        .expect("video stream");
    let a_stream = streams
        .iter()
        .find(|s| s["codec_type"] == "audio")
        .expect("audio stream");
    let v_dur: f64 = v_stream["duration"]
        .as_str()
        .unwrap()
        .parse()
        .expect("video duration");
    let a_dur: f64 = a_stream["duration"]
        .as_str()
        .unwrap()
        .parse()
        .expect("audio duration");
    println!("[Prod1] FFprobe video_dur={v_dur:.3}s audio_dur={a_dur:.3}s");
    assert!(
        (v_dur - 2.5).abs() <= 0.2,
        "video duration {v_dur:.3}s out of 2.5s ± 0.2s"
    );
    assert!(
        (a_dur - 2.5).abs() <= 0.2,
        "audio duration {a_dur:.3}s out of 2.5s ± 0.2s"
    );

    // 2. Preview PNG == Export MP4 (全体 + 黒帯外 ROI 双方 SSIM >= 0.96, PSNR >= 28.0 dB)
    for (i, &frame_idx) in check_frames.iter().enumerate() {
        let prev_img = decode_png(&preview_before[i]);
        let mp4_img = extract_mp4_frame_at_index(
            &out_mp4,
            frame_idx,
            &root.join(format!("p1_f{frame_idx}.png")),
        );
        let (psnr_full, ssim_full) = compute_psnr_and_ssim(&prev_img, &mp4_img);
        let (psnr_roi, ssim_roi) =
            compute_psnr_and_ssim_roi(&prev_img, &mp4_img, 0, roi_y0, w, roi_y1);
        println!(
            "[Prod1] frame={frame_idx} full=(PSNR {psnr_full:.2}dB SSIM {ssim_full:.4}) roi=(PSNR {psnr_roi:.2}dB SSIM {ssim_roi:.4})"
        );
        assert!(
            psnr_full >= 28.0 && ssim_full >= 0.96,
            "Prod1 full parity failed at frame {frame_idx}: PSNR={psnr_full:.2}, SSIM={ssim_full:.4}"
        );
        assert!(
            psnr_roi >= 28.0 && ssim_roi >= 0.96,
            "Prod1 ROI parity failed at frame {frame_idx}: PSNR={psnr_roi:.2}, SSIM={ssim_roi:.4}"
        );
    }

    // 3. 音声解析: ナレーション存在・ダッキング (-3dB 以上減衰)・整音 ON/OFF 変化
    let pcm_on = extract_mp4_audio_f32_mono(&out_mp4, 48_000);
    let narr_440_active = band_rms_hann(&pcm_on, 48_000, 400, 1_200, 440.0);
    let narr_440_idle = band_rms_hann(&pcm_on, 48_000, 1_700, 2_350, 440.0);
    let bgm_220_ducked = band_rms_hann(&pcm_on, 48_000, 400, 1_200, 220.0);
    let bgm_220_open = band_rms_hann(&pcm_on, 48_000, 1_700, 2_350, 220.0);
    let duck_delta_db = to_db(bgm_220_ducked) - to_db(bgm_220_open);
    println!(
        "[Prod1] Audio 440Hz active={:.1}dB idle={:.1}dB | BGM 220Hz ducked={:.1}dB open={:.1}dB (delta={duck_delta_db:.2}dB)",
        to_db(narr_440_active),
        to_db(narr_440_idle),
        to_db(bgm_220_ducked),
        to_db(bgm_220_open),
    );
    assert!(
        to_db(narr_440_active) > to_db(narr_440_idle) + 12.0,
        "narration 440Hz missing in active window"
    );
    assert!(
        duck_delta_db <= -3.0,
        "BGM ducking insufficient: delta={duck_delta_db:.2}dB (expected <= -3.0dB)"
    );

    // 整音 OFF 比較
    app.set_track_voice_cleanup(&pid, &a1_id, None, "test")
        .expect("clear voice cleanup");
    let out_mp4_no_cleanup = root.join("prod1_no_cleanup.mp4");
    let spec_nc = VideoExportSpec {
        output_path: out_mp4_no_cleanup.to_string_lossy().to_string(),
        ..export_spec.clone()
    };
    app.export_video_with_encoding(&pid, &spec_nc, &encoding)
        .expect("export no cleanup");
    let pcm_off = extract_mp4_audio_f32_mono(&out_mp4_no_cleanup, 48_000);
    let rumble_on_db = to_db(band_rms_hann(&pcm_on, 48_000, 400, 1_200, 60.0));
    let rumble_off_db = to_db(band_rms_hann(&pcm_off, 48_000, 400, 1_200, 60.0));
    let deess_on_db = to_db(band_rms_hann(&pcm_on, 48_000, 400, 1_200, 6_800.0));
    let deess_off_db = to_db(band_rms_hann(&pcm_off, 48_000, 400, 1_200, 6_800.0));
    println!(
        "[Prod1] VoiceCleanup 60Hz: on={rumble_on_db:.1}dB off={rumble_off_db:.1}dB | 6800Hz: on={deess_on_db:.1}dB off={deess_off_db:.1}dB"
    );
    assert!(
        (rumble_off_db - rumble_on_db) >= 3.0 || (deess_off_db - deess_on_db).abs() >= 1.5,
        "VoiceCleanup produced negligible change on 60Hz/6800Hz"
    );
    app.set_track_voice_cleanup(
        &pid,
        &a1_id,
        VoiceCleanupSpec::from_preset("narration_deess"),
        "test",
    )
    .expect("restore voice cleanup");

    // 4. 個別演出の非脱落確認
    let f2200 = decode_png(&preview_before[2]);
    // (a) 上端映画風黒帯が実際に黒として描画されていること（黒帯脱落の防止）
    let top_bar_non_black = (0..w)
        .flat_map(|x| (0..bar_h.saturating_sub(2)).map(move |y| (x, y)))
        .filter(|&(x, y)| {
            let p = f2200.get_pixel(x, y);
            p[0] > 8 || p[1] > 8 || p[2] > 8
        })
        .count();
    println!("[Prod1] Non-black pixels inside upper letterbox bar: {top_bar_non_black}");
    assert_eq!(
        top_bar_non_black, 0,
        "Upper cinema letterbox bar missing or polluted (non_black={top_bar_non_black})"
    );
    let sub_band_yellow = (0..w)
        .flat_map(|x| (h * 60 / 100..h).map(move |y| (x, y)))
        .filter(|&(x, y)| {
            let p = f2200.get_pixel(x, y);
            p[0] > 180 && p[1] > 170 && p[2] < 200
        })
        .count();
    println!(
        "[Prod1] Yellow subtitle pixels in lower 40% (above/over letterbox): {sub_band_yellow}"
    );
    assert!(
        sub_band_yellow > 50,
        "Subtitle appears hidden behind cinema letterbox or not rendered (yellow_px={sub_band_yellow})"
    );

    // (b) LUT 差分
    app.set_clip_advanced_color(&pid, "p1_s2", None, "test")
        .expect("disable lut s2");
    let f2200_no_lut = decode_png(
        &app.render_timeline_frame_at_index(&pid, check_frames[2], None)
            .unwrap()
            .bytes,
    );
    let lut_diff = total_diff_pixels(&f2200, &f2200_no_lut);
    println!("[Prod1] LUT diff px={lut_diff}");
    assert!(lut_diff > 500, "LUT had too little effect: diff={lut_diff}");
    app.set_clip_advanced_color(&pid, "p1_s2", Some(adv_lut), "test")
        .expect("restore lut s2");

    // (c) コラージュ動き差分 (t=200ms vs t=900ms)
    let f_early = decode_png(&app.render_timeline_frame(&pid, 200, None).unwrap().bytes);
    let f_settled = decode_png(&app.render_timeline_frame(&pid, 900, None).unwrap().bytes);
    let anim_diff = total_diff_pixels(&f_early, &f_settled);
    println!("[Prod1] Collage animation diff px={anim_diff}");
    assert!(
        anim_diff > 2_000,
        "collage rows did not animate from start to settled: diff={anim_diff}"
    );

    // (d) CrossDissolve 中間ブレンド（シーン1単独/シーン2単独の双方と異なる）
    let f_mid = decode_png(&preview_before[1]);
    let f_s1_only = decode_png(&app.render_timeline_frame(&pid, 1_100, None).unwrap().bytes);
    let f_s2_only = decode_png(&app.render_timeline_frame(&pid, 2_200, None).unwrap().bytes);
    let d_s1 = diff_pixels_roi(&f_mid, &f_s1_only, 0, roi_y0, w, roi_y1);
    let d_s2 = diff_pixels_roi(&f_mid, &f_s2_only, 0, roi_y0, w, roi_y1);
    println!("[Prod1] CrossDissolve midpoint diff vs s1={d_s1}, vs s2={d_s2}");
    assert!(
        d_s1 > 1_000 && d_s2 > 1_000,
        "CrossDissolve midpoint looks like a hard cut: d_s1={d_s1}, d_s2={d_s2}"
    );

    // (e) 字幕オン/オフ差分
    app.remove_subtitle_cue(&pid, &sub_id, "sub_ja_1", "test")
        .expect("remove subtitle");
    let f2200_no_sub = decode_png(
        &app.render_timeline_frame_at_index(&pid, check_frames[2], None)
            .unwrap()
            .bytes,
    );
    let sub_diff = total_diff_pixels(&f2200, &f2200_no_sub);
    println!("[Prod1] Subtitle diff px={sub_diff}");
    assert!(
        sub_diff > 200,
        "subtitle removal caused no visual difference: diff={sub_diff}"
    );
    app.upsert_subtitle_cue(&pid, &sub_id, make_sub(), "test")
        .expect("restore subtitle");

    // 5. .sht 保存 -> 別インスタンス再読込 -> バイト完全一致
    let sht_path = root.join("prod1.sht");
    app.save_project_to_path(&pid, sht_path.to_str().unwrap())
        .expect("save prod1 sht");
    let app2 = new_app_with_cache(&root.join("cache2"));
    let reopened = app2
        .open_project_from_path(sht_path.to_str().unwrap(), "test")
        .expect("reopen prod1 sht");
    for (i, &frame_idx) in check_frames.iter().enumerate() {
        let after_bytes = app2
            .render_timeline_frame_at_index(&reopened.document.id, frame_idx, None)
            .expect("render reopened frame")
            .bytes;
        assert_eq!(
            preview_before[i], after_bytes,
            "Prod1 .sht roundtrip preview PNG mismatch at frame {frame_idx}"
        );
    }

    println!(
        "[Prod1] ALL CHECKS PASSED in {:.2}s",
        started.elapsed().as_secs_f64()
    );
}

// ============================================================================
// Production 2: 縦長 9:16 短尺映像 (288x512, 23.976fps = 24000/1001, 2.2s)
// 2.5D Depth Camera + DoF + 親子階層 + 複合ネスト + トラックマット
// + 背面/前面パーティクル + TrimPath + 3D メッシュ + PreviewCache 無効化
// ============================================================================

#[test]
fn production_2_vertical_9x16_23976_mograph_3d_depth_matte_cache_qa() {
    let started = Instant::now();
    let dir = ScratchDir::new("prod2");
    let root = dir.path();

    let w: u32 = 288;
    let h: u32 = 512;
    let fps_num: u32 = 24_000;
    let fps_den: u32 = 1_001;
    let rate = RationalFps::new(fps_num, fps_den).expect("23.976 rational fps");
    let total_ms: u32 = 2_200;

    // 合成素材生成
    let bg_png = root.join("p2_bg.png");
    let mut bg = RgbaImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let checker = ((x / 18) + (y / 18)) % 2 == 0;
            let col = if checker {
                Rgba([38, 62, 98, 255])
            } else {
                Rgba([20, 34, 58, 255])
            };
            bg.put_pixel(x, y, col);
        }
    }
    save_png(&bg_png, &bg);

    let mid_png = root.join("p2_mid.png");
    let mut mid = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
    for y in 150..360 {
        for x in 56..232 {
            let stripe = (x / 12) % 2 == 0;
            mid.put_pixel(
                x,
                y,
                if stripe {
                    Rgba([62, 198, 128, 255])
                } else {
                    Rgba([36, 146, 94, 255])
                },
            );
        }
    }
    save_png(&mid_png, &mid);

    let fg_png = root.join("p2_fg.png");
    let mut fg = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
    for y in 280..410 {
        for x in 32..144 {
            fg.put_pixel(x, y, Rgba([228, 72, 82, 255]));
        }
    }
    save_png(&fg_png, &fg);

    let parent_png = root.join("p2_parent.png");
    let mut parent = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
    for y in 360..404 {
        for x in 150..210 {
            parent.put_pixel(x, y, Rgba([245, 190, 48, 255]));
        }
    }
    save_png(&parent_png, &parent);

    let child_png = root.join("p2_child.png");
    let mut child = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
    for y in 366..398 {
        for x in 216..260 {
            child.put_pixel(x, y, Rgba([92, 224, 255, 255]));
        }
    }
    save_png(&child_png, &child);

    let matte_fill_png = root.join("p2_matte_fill.png");
    generate_stripe_card_png(&matte_fill_png, w, h, [235, 92, 200], [120, 32, 118]);

    let matte_shape_png = root.join("p2_matte_shape.png");
    let mut matte_shape = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
    let cx = 144.0_f64;
    let cy = 128.0_f64;
    let r = 68.0_f64;
    for y in 0..h {
        for x in 0..w {
            let dx = f64::from(x) - cx;
            let dy = f64::from(y) - cy;
            if dx * dx + dy * dy <= r * r {
                matte_shape.put_pixel(x, y, Rgba([255, 255, 255, 255]));
            }
        }
    }
    save_png(&matte_shape_png, &matte_shape);

    let nest_png = root.join("p2_nest.png");
    let mut nest = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
    for y in 420..476 {
        for x in 96..192 {
            nest.put_pixel(x, y, Rgba([255, 140, 48, 255]));
        }
    }
    save_png(&nest_png, &nest);

    let cube_obj = root.join("cube.obj");
    write_cube_obj(&cube_obj);

    let cache_dir = root.join("p2_cache");
    let app = new_app_with_cache(&cache_dir);
    let project = app
        .create_project(
            "Production2_Showcase9x16".to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps: 24,
                background_hex: "#0c1018".to_string(),
            },
            "test",
        )
        .expect("create project");
    let pid = project.document.id.clone();
    app.update_project_settings_rational(
        &pid,
        w,
        h,
        rate,
        false,
        Some("#0c1018".to_string()),
        "test",
    )
    .expect("set 23.976fps");

    let seq0 = app.get_timeline(&pid).expect("get timeline");
    let v1_id = seq0
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::Video)
        .expect("v1")
        .id
        .clone();
    for (id, name) in [
        ("v2_mid", "V2_中景"),
        ("v3_fg", "V3_前景"),
        ("v4_parent", "V4_親"),
        ("v5_child", "V5_子"),
        ("v6_matte_fill", "V6_マット対象"),
        ("v7_matte_src", "V7_マット型"),
        ("v8_nest", "V8_ネスト"),
        ("v9_3d", "V9_3D立体"),
    ] {
        app.add_timeline_track(
            &pid,
            id.to_string(),
            name.to_string(),
            TrackKind::Video,
            "test",
        )
        .expect("add video track");
    }

    // 3 層奥行き面 + 2.5D 奥行きカメラ（移動 + DoF）
    app.add_timeline_clip(
        &pid,
        &v1_id,
        make_clip("p2_bg", "背景", &bg_png, 0, total_ms),
        ClipPlacementMode::Overlay,
        "test",
    )
    .expect("add bg");
    app.add_timeline_clip(
        &pid,
        "v2_mid",
        make_clip("p2_mid", "中景", &mid_png, 0, total_ms),
        ClipPlacementMode::Overlay,
        "test",
    )
    .expect("add mid");
    app.add_timeline_clip(
        &pid,
        "v3_fg",
        make_clip("p2_fg", "前景", &fg_png, 0, total_ms),
        ClipPlacementMode::Overlay,
        "test",
    )
    .expect("add fg");

    app.set_clip_depth_plane(
        &pid,
        "p2_bg",
        Some(ClipDepthPlaneSpec {
            enabled: true,
            depth_z: -2.8,
            ..ClipDepthPlaneSpec::default()
        }),
        "test",
    )
    .expect("depth bg");
    app.set_clip_depth_plane(
        &pid,
        "p2_mid",
        Some(ClipDepthPlaneSpec {
            enabled: true,
            depth_z: 0.0,
            ..ClipDepthPlaneSpec::default()
        }),
        "test",
    )
    .expect("depth mid");
    app.set_clip_depth_plane(
        &pid,
        "p2_fg",
        Some(ClipDepthPlaneSpec {
            enabled: true,
            depth_z: 1.5,
            ..ClipDepthPlaneSpec::default()
        }),
        "test",
    )
    .expect("depth fg");

    let depth_cam = DepthCameraSpec {
        enabled: true,
        camera_position: [-0.35, 0.0, 5.0],
        camera_target: [0.0, 0.0, 0.0],
        dof_enabled: true,
        dof_focus_mode: DepthFocusMode::Manual,
        dof_focus_distance: 5.0,
        dof_focus_range: 1.2,
        dof_blur_radius: 4.5,
        camera_keyframes: vec![
            DepthCameraKeyframe {
                time_ms: 0,
                position: [-0.45, -0.1, 5.2],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::EaseInOut,
            },
            DepthCameraKeyframe {
                time_ms: total_ms,
                position: [0.45, 0.1, 4.6],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 42.0,
                roll_deg: 0.0,
                easing: EasingKind::EaseInOut,
            },
        ],
        focus_keyframes: vec![
            DepthFocusKeyframe {
                time_ms: 0,
                focus_distance: 3.5,
                focus_range: 1.2,
                blur_radius: 4.5,
                focus_target_clip_id: None,
                easing: EasingKind::Linear,
            },
            DepthFocusKeyframe {
                time_ms: total_ms,
                focus_distance: 7.5,
                focus_range: 1.2,
                blur_radius: 4.5,
                focus_target_clip_id: None,
                easing: EasingKind::Linear,
            },
        ],
        ..DepthCameraSpec::default()
    };
    app.set_depth_camera(&pid, Some(depth_cam.clone()), "test")
        .expect("set depth camera");

    // 親子階層（回転・拡大する親 -> 子）
    let mut parent_clip = make_clip("p2_parent", "親素材", &parent_png, 0, total_ms);
    parent_clip.transform = ClipTransform {
        zoom: 1.1,
        rotation_deg: 12.0,
        ..ClipTransform::default()
    };
    parent_clip.keyframes = vec![
        KeyframeSpec {
            id: "par_rot0".to_string(),
            property: KeyframeProperty::Rotation,
            time_ms: 0,
            value: -15.0,
            easing: EasingKind::Linear,
        },
        KeyframeSpec {
            id: "par_rot1".to_string(),
            property: KeyframeProperty::Rotation,
            time_ms: total_ms,
            value: 35.0,
            easing: EasingKind::Linear,
        },
    ];
    app.add_timeline_clip(
        &pid,
        "v4_parent",
        parent_clip,
        ClipPlacementMode::Overlay,
        "test",
    )
    .expect("add parent");
    app.add_timeline_clip(
        &pid,
        "v5_child",
        make_clip("p2_child", "子素材", &child_png, 0, total_ms),
        ClipPlacementMode::Overlay,
        "test",
    )
    .expect("add child");
    app.set_clip_parent(
        &pid,
        "p2_child",
        Some("p2_parent".to_string()),
        false,
        0,
        "test",
    )
    .expect("set clip parent");

    // トラックマット（アニメーションするクリップを円形マットで型抜き）
    let mut matte_fill = make_clip("p2_matte_fill", "マット対象", &matte_fill_png, 0, total_ms);
    matte_fill.keyframes = vec![
        KeyframeSpec {
            id: "mf_x0".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: 0,
            value: -0.25,
            easing: EasingKind::Linear,
        },
        KeyframeSpec {
            id: "mf_x1".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: total_ms,
            value: 0.25,
            easing: EasingKind::Linear,
        },
    ];
    app.add_timeline_clip(
        &pid,
        "v6_matte_fill",
        matte_fill,
        ClipPlacementMode::Overlay,
        "test",
    )
    .expect("add matte fill");
    app.add_timeline_clip(
        &pid,
        "v7_matte_src",
        make_clip("p2_matte_src", "マット型", &matte_shape_png, 0, total_ms),
        ClipPlacementMode::Overlay,
        "test",
    )
    .expect("add matte src");
    let matte_spec = ClipTrackMatteSpec {
        matte_clip_id: "p2_matte_src".to_string(),
        mode: TrackMatteMode::Alpha,
        hide_matte_source: true,
        feather_px: 2.0,
        enabled: true,
    };
    app.set_clip_track_matte(&pid, "p2_matte_fill", Some(matte_spec.clone()), "test")
        .expect("set track matte");

    // ネスト複合クリップ
    app.add_timeline_clip(
        &pid,
        "v8_nest",
        make_clip("p2_nest_leaf", "ネスト元", &nest_png, 0, total_ms),
        ClipPlacementMode::Overlay,
        "test",
    )
    .expect("add nest leaf");
    let (_seq_after_comp, comp_def) = app
        .create_compound_clip(
            &pid,
            CreateCompoundClipSpec {
                compound_id: Some("p2_compound".to_string()),
                name: Some("ネスト演出".to_string()),
                selections: vec![CompoundClipSelectionRef {
                    track_id: "v8_nest".to_string(),
                    clip_id: "p2_nest_leaf".to_string(),
                }],
            },
            "test",
        )
        .expect("create compound clip");

    // 3D メッシュクリップ（回転 & カメラアニメーション）
    let model3d_spec = Model3dClipSpec {
        scale: [0.95, 0.95, 0.95],
        base_color_hex: "#78c4ff".to_string(),
        environment_preset: Model3dEnvironmentPreset::StudioSoftbox,
        transform_keyframes: vec![
            Model3dTransformKeyframeSpec {
                time_ms: 0,
                position: [0.0, 0.0, 0.0],
                rotation_deg: [12.0, 0.0, 0.0],
                scale: [0.9, 0.9, 0.9],
                easing: EasingKind::Linear,
            },
            Model3dTransformKeyframeSpec {
                time_ms: total_ms,
                position: [0.0, 0.15, 0.0],
                rotation_deg: [32.0, 140.0, 18.0],
                scale: [1.05, 1.05, 1.05],
                easing: EasingKind::Linear,
            },
        ],
        camera_keyframes: vec![
            Model3dCameraKeyframeSpec {
                time_ms: 0,
                position: [0.0, 0.8, 5.2],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
                hold: false,
            },
            Model3dCameraKeyframeSpec {
                time_ms: total_ms,
                position: [1.1, 0.5, 4.6],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 42.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
                hold: false,
            },
        ],
        ..Model3dClipSpec::default()
    };
    app.add_model3d_timeline_clip(
        &pid,
        "v9_3d",
        make_clip("p2_3d", "立体キューブ", &cube_obj, 0, total_ms),
        ClipPlacementMode::Overlay,
        model3d_spec.clone(),
        "test",
    )
    .expect("add 3d clip");

    // 決定的パーティクル（背面 rain + 前面 confetti）
    let behind_particles = ParticleLayer {
        id: "p2_rain_behind".to_string(),
        name: "背面雨".to_string(),
        enabled: true,
        kind: ParticleKind::Rain,
        depth: ParticleLayerDepth::Behind,
        start_ms: 0,
        duration_ms: total_ms,
        seed: 42,
        density: 90,
        angle_deg: 10.0,
        wind_speed: 0.25,
        size_px: 8.0,
        speed: 1.4,
        opacity: 0.9,
        color_hex: "#d8ecff".to_string(),
        density_overrides: Vec::new(),
    };
    let front_particles = ParticleLayer {
        id: "p2_confetti_front".to_string(),
        name: "前面紙吹雪".to_string(),
        enabled: true,
        kind: ParticleKind::Confetti,
        depth: ParticleLayerDepth::Front,
        start_ms: 0,
        duration_ms: total_ms,
        seed: 99,
        density: 65,
        angle_deg: 5.0,
        wind_speed: -0.15,
        size_px: 10.0,
        speed: 1.0,
        opacity: 0.95,
        color_hex: "#ffd166".to_string(),
        density_overrides: Vec::new(),
    };
    app.upsert_particle_layer(&pid, behind_particles.clone(), "test")
        .expect("add behind particles");
    app.upsert_particle_layer(&pid, front_particles.clone(), "test")
        .expect("add front particles");

    // 描き進む線（TrimPath）
    let trim_path = TrimPathOverlay {
        id: "p2_trim_line".to_string(),
        name: "描き進む線".to_string(),
        enabled: true,
        start_ms: 0,
        duration_ms: total_ms,
        draw_duration_ms: Some(total_ms),
        trim_start_pct: 0.0,
        trim_end_pct: 1.0,
        easing: EasingKind::EaseInOut,
        anchors: vec![
            TrimPathAnchor::curved(0.12, 0.78, None, Some((0.30, 0.66))),
            TrimPathAnchor::curved(0.50, 0.34, Some((0.38, 0.48)), Some((0.65, 0.20))),
            TrimPathAnchor::curved(0.88, 0.22, Some((0.74, 0.28)), None),
        ],
        closed: false,
        stroke_color_hex: "#ffe066".to_string(),
        stroke_width_px: 6.0,
        line_cap: TrimPathLineCap::Round,
        line_join: TrimPathLineJoin::Round,
        opacity: 1.0,
        dashed: false,
        dash_length_px: 12.0,
        dash_gap_px: 6.0,
        marker: TrimPathMarkerSpec {
            kind: TrimPathMarkerKind::Arrow,
            size_px: 12.0,
            color_hex: "#ff595e".to_string(),
            border_color_hex: None,
            image_path: None,
            orient_to_path: true,
            rotation_offset_deg: 0.0,
            visible_at_start: true,
        },
    };
    app.upsert_trim_path(&pid, trim_path.clone(), "test")
        .expect("add trim path");

    // 確認フレーム: 23.976fps での frame 5 (~209ms), frame 24 (~1001ms), frame 43 (~1793ms)
    let check_frames = [5u64, 24u64, 43u64];
    let preview_before: Vec<Vec<u8>> = check_frames
        .iter()
        .map(|&idx| {
            app.render_timeline_frame_at_index(&pid, idx, None)
                .expect("render preview frame")
                .bytes
        })
        .collect();

    // MP4 書き出し
    let out_mp4 = root.join("prod2_vertical.mp4");
    let export_spec = VideoExportSpec {
        output_path: out_mp4.to_string_lossy().to_string(),
        width: w,
        height: h,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: true,
    };
    let export_res = app
        .export_video_with_encoding(&pid, &export_spec, &fast_export_encoding())
        .expect("export prod2 mp4");
    assert!(export_res.executed_ffmpeg, "ffmpeg must actually execute");
    println!(
        "[Prod2] Exported duration={}ms in {:.2}s -> {}",
        export_res.duration_ms,
        started.elapsed().as_secs_f64(),
        out_mp4.display()
    );

    // 1. FFprobe: 分数フレームレート 24000/1001・総フレーム数・尺
    let probe = ffprobe_json(&out_mp4);
    let v_stream = probe["streams"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["codec_type"] == "video")
        .expect("video stream");
    let r_fps = v_stream["r_frame_rate"].as_str().unwrap_or("");
    let avg_fps = v_stream["avg_frame_rate"].as_str().unwrap_or("");
    let nb_frames: u64 = v_stream["nb_frames"]
        .as_str()
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let v_dur: f64 = v_stream["duration"]
        .as_str()
        .unwrap()
        .parse()
        .expect("video dur");
    println!("[Prod2] r_fps={r_fps} avg_fps={avg_fps} nb_frames={nb_frames} dur={v_dur:.3}s");
    assert_eq!(r_fps, "24000/1001", "unexpected r_frame_rate: {r_fps}");
    assert_eq!(
        avg_fps, "24000/1001",
        "unexpected avg_frame_rate: {avg_fps}"
    );
    assert!(
        (52..=54).contains(&nb_frames),
        "unexpected nb_frames={nb_frames} (expected 52..=54 for 2.2s @ 23.976fps)"
    );
    assert!(
        (v_dur - 2.2).abs() <= 0.2,
        "Prod2 duration {v_dur:.3}s out of 2.2s ± 0.2s"
    );

    // 2. Preview PNG == Export MP4 + 1 コマずれなし検証
    for (i, &frame_idx) in check_frames.iter().enumerate() {
        let prev_img = decode_png(&preview_before[i]);
        let mp4_img = extract_mp4_frame_at_index(
            &out_mp4,
            frame_idx,
            &root.join(format!("p2_f{frame_idx}.png")),
        );
        let (psnr, ssim) = compute_psnr_and_ssim(&prev_img, &mp4_img);
        let mp4_prev = extract_mp4_frame_at_index(
            &out_mp4,
            frame_idx - 1,
            &root.join(format!("p2_f{frame_idx}_m1.png")),
        );
        let mp4_next = extract_mp4_frame_at_index(
            &out_mp4,
            frame_idx + 1,
            &root.join(format!("p2_f{frame_idx}_p1.png")),
        );
        let (psnr_m1, _) = compute_psnr_and_ssim(&prev_img, &mp4_prev);
        let (psnr_p1, _) = compute_psnr_and_ssim(&prev_img, &mp4_next);
        println!(
            "[Prod2] frame={frame_idx}: PSNR={psnr:.2}dB SSIM={ssim:.4} (neighbors m1={psnr_m1:.2}dB p1={psnr_p1:.2}dB)"
        );
        assert!(
            psnr >= 28.0 && ssim >= 0.96,
            "Prod2 parity failed at frame {frame_idx}: PSNR={psnr:.2}, SSIM={ssim:.4}"
        );
        assert!(
            psnr > psnr_m1 && psnr > psnr_p1,
            "Prod2 frame {frame_idx} appears shifted by 1 frame: self={psnr:.2}, m1={psnr_m1:.2}, p1={psnr_p1:.2}"
        );
    }

    // 3. 連続フレーム進化確認
    let f4 = decode_png(
        &app.render_timeline_frame_at_index(&pid, 4, None)
            .unwrap()
            .bytes,
    );
    let f5 = decode_png(&preview_before[0]);
    let f24 = decode_png(&preview_before[1]);
    let f25 = decode_png(
        &app.render_timeline_frame_at_index(&pid, 25, None)
            .unwrap()
            .bytes,
    );
    let d45 = total_diff_pixels(&f4, &f5);
    let d2425 = total_diff_pixels(&f24, &f25);
    println!("[Prod2] Frame evolution: d(4,5)={d45} d(24,25)={d2425}");
    assert!(d45 > 200, "frames 4 and 5 look frozen: diff={d45}");
    assert!(d2425 > 200, "frames 24 and 25 look frozen: diff={d2425}");

    // 4. 全 8 演出個別の非脱落確認（frame 24 基準）
    let base_f24 = decode_png(&preview_before[1]);
    let toggle_check = |label: &str, diff: usize| {
        println!("[Prod2] Feature delta [{label}] = {diff} px");
        assert!(
            diff > 50,
            "Feature [{label}] had no visible effect (diff={diff})"
        );
    };

    // (1) 2.5D 奥行きカメラ OFF
    let mut cam_off = depth_cam.clone();
    cam_off.enabled = false;
    app.set_depth_camera(&pid, Some(cam_off), "test").unwrap();
    toggle_check(
        "depth_camera",
        total_diff_pixels(
            &base_f24,
            &decode_png(
                &app.render_timeline_frame_at_index(&pid, 24, None)
                    .unwrap()
                    .bytes,
            ),
        ),
    );
    app.set_depth_camera(&pid, Some(depth_cam.clone()), "test")
        .unwrap();

    // (2) 親子階層解除
    app.set_clip_parent(&pid, "p2_child", None, false, 0, "test")
        .unwrap();
    toggle_check(
        "parent_child",
        total_diff_pixels(
            &base_f24,
            &decode_png(
                &app.render_timeline_frame_at_index(&pid, 24, None)
                    .unwrap()
                    .bytes,
            ),
        ),
    );
    app.set_clip_parent(
        &pid,
        "p2_child",
        Some("p2_parent".to_string()),
        false,
        0,
        "test",
    )
    .unwrap();

    // (3) トラックマット OFF
    app.set_clip_track_matte(&pid, "p2_matte_fill", None, "test")
        .unwrap();
    toggle_check(
        "track_matte",
        total_diff_pixels(
            &base_f24,
            &decode_png(
                &app.render_timeline_frame_at_index(&pid, 24, None)
                    .unwrap()
                    .bytes,
            ),
        ),
    );
    app.set_clip_track_matte(&pid, "p2_matte_fill", Some(matte_spec.clone()), "test")
        .unwrap();

    // (4) 背面パーティクル OFF
    app.remove_particle_layer(&pid, "p2_rain_behind", "test")
        .unwrap();
    toggle_check(
        "particles_behind",
        total_diff_pixels(
            &base_f24,
            &decode_png(
                &app.render_timeline_frame_at_index(&pid, 24, None)
                    .unwrap()
                    .bytes,
            ),
        ),
    );
    app.upsert_particle_layer(&pid, behind_particles.clone(), "test")
        .unwrap();

    // (5) 前面パーティクル OFF
    app.remove_particle_layer(&pid, "p2_confetti_front", "test")
        .unwrap();
    toggle_check(
        "particles_front",
        total_diff_pixels(
            &base_f24,
            &decode_png(
                &app.render_timeline_frame_at_index(&pid, 24, None)
                    .unwrap()
                    .bytes,
            ),
        ),
    );
    app.upsert_particle_layer(&pid, front_particles.clone(), "test")
        .unwrap();

    // (6) TrimPath OFF
    app.remove_trim_path(&pid, "p2_trim_line", "test").unwrap();
    toggle_check(
        "trim_path",
        total_diff_pixels(
            &base_f24,
            &decode_png(
                &app.render_timeline_frame_at_index(&pid, 24, None)
                    .unwrap()
                    .bytes,
            ),
        ),
    );
    app.upsert_trim_path(&pid, trim_path.clone(), "test")
        .unwrap();

    // (7) 3D メッシュ clip 変更
    let mut m3d_scaled = model3d_spec.clone();
    m3d_scaled.base_color_hex = "#ff4422".to_string();
    m3d_scaled.scale = [1.5, 1.5, 1.5];
    app.set_clip_model3d(&pid, "p2_3d", m3d_scaled, "test")
        .unwrap();
    toggle_check(
        "model3d",
        total_diff_pixels(
            &base_f24,
            &decode_png(
                &app.render_timeline_frame_at_index(&pid, 24, None)
                    .unwrap()
                    .bytes,
            ),
        ),
    );
    app.set_clip_model3d(&pid, "p2_3d", model3d_spec.clone(), "test")
        .unwrap();

    // (8) 複合クリップ内要素の変更
    let nest_track_id = comp_def.tracks[0].id.clone();
    let leaf_id = comp_def.tracks[0].clips[0].id.clone();
    app.update_compound_nested_clip(
        &pid,
        &comp_def.id,
        &nest_track_id,
        &leaf_id,
        NestedClipPatch {
            adjustment: Some(ClipColorAdjustment {
                exposure: -1.5,
                ..ClipColorAdjustment::default()
            }),
            ..NestedClipPatch::default()
        },
        "test",
    )
    .unwrap();
    toggle_check(
        "compound_nested_clip",
        total_diff_pixels(
            &base_f24,
            &decode_png(
                &app.render_timeline_frame_at_index(&pid, 24, None)
                    .unwrap()
                    .bytes,
            ),
        ),
    );
    app.update_compound_nested_clip(
        &pid,
        &comp_def.id,
        &nest_track_id,
        &leaf_id,
        NestedClipPatch {
            adjustment: Some(ClipColorAdjustment::default()),
            ..NestedClipPatch::default()
        },
        "test",
    )
    .unwrap();

    // 5. PreviewCache 実生成 (2 セグメント [0,2000), [2000,2200)) & 6 種変更での無効化確認
    let base_plan = app
        .render_preview_cache_blocking(&pid, Some("half"), Some(0))
        .expect("render preview cache blocking");
    println!("[Prod2] PreviewCache segments={}", base_plan.segments.len());
    assert_eq!(
        base_plan.segments.len(),
        2,
        "expected 2 segments ([0,2000) and [2000,2200))"
    );
    for seg in &base_plan.segments {
        assert!(
            app.resolve_preview_cache_segment_path(&pid, &seg.hash)
                .is_some(),
            "cached segment file missing for hash {}",
            seg.hash
        );
    }

    let assert_invalidated = |label: &str, plan_before: &_| {
        let report = app
            .analyze_preview_cache_invalidation(&pid, plan_before, Some("half"), &[])
            .expect("analyze invalidation");
        let after_plan = app.inspect_preview_cache(&pid, Some("half")).unwrap();
        let changed_hashes = plan_before
            .segments
            .iter()
            .zip(after_plan.segments.iter())
            .filter(|(b, a)| b.hash != a.hash)
            .count();
        println!(
            "[Prod2] Cache invalidation [{label}]: invalidated={:?} reused={:?} changed_hashes={changed_hashes}",
            report.invalidated_indices, report.reused_indices
        );
        assert_eq!(
            report.invalidated_indices,
            vec![0, 1],
            "PreviewCache did NOT invalidate both segments [0, 1] after mutating [{label}]"
        );
        assert_eq!(
            changed_hashes, 2,
            "PreviewCache hashes did NOT change for both segments after mutating [{label}]"
        );
    };

    // (a) ネスト複合クリップ内変更
    app.update_compound_nested_clip(
        &pid,
        &comp_def.id,
        &nest_track_id,
        &leaf_id,
        NestedClipPatch {
            adjustment: Some(ClipColorAdjustment {
                exposure: 0.8,
                ..ClipColorAdjustment::default()
            }),
            ..NestedClipPatch::default()
        },
        "test",
    )
    .unwrap();
    assert_invalidated("nested_compound_clip", &base_plan);
    let plan_after_nest = app.inspect_preview_cache(&pid, Some("half")).unwrap();

    // (b) トラックマット対象クリップ変更
    let mut matte_mod = matte_spec.clone();
    matte_mod.mode = TrackMatteMode::Luma;
    app.set_clip_track_matte(&pid, "p2_matte_fill", Some(matte_mod), "test")
        .unwrap();
    assert_invalidated("track_matte", &plan_after_nest);
    let plan_after_matte = app.inspect_preview_cache(&pid, Some("half")).unwrap();

    // (c) パーティクル設定変更
    let mut p_mod = front_particles.clone();
    p_mod.density = 120;
    app.upsert_particle_layer(&pid, p_mod, "test").unwrap();
    assert_invalidated("particle_layer", &plan_after_matte);
    let plan_after_part = app.inspect_preview_cache(&pid, Some("half")).unwrap();

    // (d) 3D メッシュ設定変更
    let mut m3d_mod = model3d_spec.clone();
    m3d_mod.rotation_deg = [45.0, 90.0, 0.0];
    app.set_clip_model3d(&pid, "p2_3d", m3d_mod, "test")
        .unwrap();
    assert_invalidated("model3d_clip", &plan_after_part);
    let plan_after_3d = app.inspect_preview_cache(&pid, Some("half")).unwrap();

    // (e) 奥行きカメラ設定変更
    let mut cam_mod = depth_cam.clone();
    cam_mod.dof_blur_radius = 9.0;
    app.set_depth_camera(&pid, Some(cam_mod), "test").unwrap();
    assert_invalidated("depth_camera", &plan_after_3d);
    let plan_after_cam = app.inspect_preview_cache(&pid, Some("half")).unwrap();

    // (f) 親クリップ変形変更（子へ波及）
    app.update_clip_transform(
        &pid,
        "v4_parent",
        "p2_parent",
        ClipTransform {
            zoom: 1.5,
            rotation_deg: 65.0,
            ..ClipTransform::default()
        },
        "test",
    )
    .unwrap();
    assert_invalidated("parent_transform", &plan_after_cam);

    // 変更前状態へ戻して .sht 保存→再読込一致確認
    app.update_compound_nested_clip(
        &pid,
        &comp_def.id,
        &nest_track_id,
        &leaf_id,
        NestedClipPatch {
            adjustment: Some(ClipColorAdjustment::default()),
            ..NestedClipPatch::default()
        },
        "test",
    )
    .unwrap();
    app.set_clip_track_matte(&pid, "p2_matte_fill", Some(matte_spec), "test")
        .unwrap();
    app.upsert_particle_layer(&pid, front_particles, "test")
        .unwrap();
    app.set_clip_model3d(&pid, "p2_3d", model3d_spec, "test")
        .unwrap();
    app.set_depth_camera(&pid, Some(depth_cam), "test").unwrap();
    app.update_clip_transform(
        &pid,
        "v4_parent",
        "p2_parent",
        ClipTransform {
            zoom: 1.1,
            rotation_deg: 12.0,
            ..ClipTransform::default()
        },
        "test",
    )
    .unwrap();

    let sht_path = root.join("prod2.sht");
    app.save_project_to_path(&pid, sht_path.to_str().unwrap())
        .expect("save prod2 sht");
    let app2 = new_app_with_cache(&root.join("p2_cache2"));
    let reopened = app2
        .open_project_from_path(sht_path.to_str().unwrap(), "test")
        .expect("reopen prod2 sht");
    for (i, &frame_idx) in check_frames.iter().enumerate() {
        let after_bytes = app2
            .render_timeline_frame_at_index(&reopened.document.id, frame_idx, None)
            .expect("render reopened frame")
            .bytes;
        assert_eq!(
            preview_before[i], after_bytes,
            "Prod2 .sht roundtrip preview PNG mismatch at frame {frame_idx}"
        );
    }

    println!(
        "[Prod2] ALL CHECKS PASSED in {:.2}s",
        started.elapsed().as_secs_f64()
    );
}

// ============================================================================
// Production 3: プロ向け多層写真合成
// 複数合成モード + 反転/無効マスク + 選択範囲調整 + 3D 写真レイヤー + 日本語レイヤー名
// -> PNG / 白背景 JPEG / WebP / PSD 往復 3 点検証 / .sht 保存復元
// ============================================================================

#[test]
fn production_3_photo_multilayer_blends_masks_selection_3d_psd_roundtrip_qa() {
    let dir = ScratchDir::new("prod3");
    let root = dir.path();

    let w: u32 = 160;
    let h: u32 = 120;

    // ベース写真: 四隅完全透過 + 中央に不透明/半透明境界を含む高コントラスト模様
    let base_png = root.join("base_photo.png");
    let mut base = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
    for y in 16..104 {
        for x in 18..142 {
            let edge = x == 18 || x == 19 || x == 140 || x == 141 || y == 16 || y == 103;
            let a = if edge { 128 } else { 255 };
            let pat = ((x / 10) + (y / 10)) % 2 == 0;
            let rgb = if pat { [46, 98, 178] } else { [28, 56, 110] };
            base.put_pixel(x, y, Rgba([rgb[0], rgb[1], rgb[2], a]));
        }
    }
    save_png(&base_png, &base);

    let make_overlay_png = |name: &str, x0: u32, y0: u32, x1: u32, y1: u32, rgba: Rgba<u8>| {
        let p = root.join(name);
        let mut img = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
        for y in y0..y1 {
            for x in x0..x1 {
                img.put_pixel(x, y, rgba);
            }
        }
        save_png(&p, &img);
        p
    };

    let mul_png = make_overlay_png("mul.png", 26, 24, 90, 96, Rgba([220, 140, 120, 220]));
    let scr_png = make_overlay_png("scr.png", 44, 28, 120, 92, Rgba([120, 210, 245, 190]));
    let ovl_png = make_overlay_png("ovl.png", 60, 34, 134, 86, Rgba([238, 200, 90, 200]));
    let sfl_png = make_overlay_png("sfl.png", 36, 42, 126, 78, Rgba([180, 120, 230, 185]));

    let inv_mask_png = make_overlay_png("inv_mask.png", 24, 22, 136, 98, Rgba([255, 92, 64, 255]));
    let dis_mask_png = make_overlay_png("dis_mask.png", 24, 22, 136, 98, Rgba([72, 220, 118, 255]));
    let hidden_png = make_overlay_png("hidden.png", 30, 30, 130, 90, Rgba([255, 0, 255, 255]));

    let cube_obj = root.join("photo_cube.obj");
    write_cube_obj(&cube_obj);

    let app = new_app_with_cache(&root.join("p3_cache"));
    let project = app
        .create_project(
            "Production3_PhotoComposite".to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps: 24,
                background_hex: "#00000000".to_string(),
            },
            "test",
        )
        .expect("create photo project");
    let pid = project.document.id.clone();

    let add_img_layer = |name: &str, path: &Path, blend: BlendMode, opacity: f64, visible: bool| {
        let snap = app
            .add_layer(
                &pid,
                name.to_string(),
                LayerKind::Image,
                Some(path.to_string_lossy().to_string()),
                "test",
            )
            .expect("add image layer");
        let lid = snap.document.layers.last().unwrap().id.clone();
        app.update_layer(
            &pid,
            &lid,
            make_layer_patch(Some(visible), Some(opacity), Some(blend), None),
            "test",
        )
        .expect("update layer");
        lid
    };

    let _l_base = add_img_layer("背景写真_東京夜景", &base_png, BlendMode::Normal, 1.0, true);
    let _l_mul = add_img_layer("乗算_質感", &mul_png, BlendMode::Multiply, 0.78, true);
    let _l_scr = add_img_layer("スクリーン_光彩", &scr_png, BlendMode::Screen, 0.65, true);
    let _l_ovl = add_img_layer(
        "オーバーレイ_コントラスト",
        &ovl_png,
        BlendMode::Overlay,
        0.72,
        true,
    );
    let _l_sfl = add_img_layer(
        "ソフトライト_空気感",
        &sfl_png,
        BlendMode::SoftLight,
        0.80,
        true,
    );

    // 反転マスクレイヤー (MaskHide + mask_inverted: true)
    let l_inv = add_img_layer(
        "反転マスク_被写体",
        &inv_mask_png,
        BlendMode::Normal,
        0.90,
        true,
    );
    app.append_layer_brush_stroke(
        &pid,
        &l_inv,
        LayerBrushStroke {
            id: "stroke_inv_hide".to_string(),
            mode: BrushStrokeMode::MaskHide,
            color_hex: "#000000".to_string(),
            radius_px: 18.0,
            hardness: 1.0,
            opacity: 1.0,
            points: vec![(50.0, 50.0), (72.0, 50.0)],
            selection: None,
        },
        "test",
    )
    .expect("append inv hide stroke");
    app.set_layer_mask_options(&pid, &l_inv, false, true, "test")
        .expect("set mask inverted");

    // 無効マスクレイヤー (MaskHide + mask_disabled: true)
    let l_dis = add_img_layer(
        "無効マスク_確認用",
        &dis_mask_png,
        BlendMode::Normal,
        0.55,
        true,
    );
    app.append_layer_brush_stroke(
        &pid,
        &l_dis,
        LayerBrushStroke {
            id: "stroke_dis_hide".to_string(),
            mode: BrushStrokeMode::MaskHide,
            color_hex: "#000000".to_string(),
            radius_px: 20.0,
            hardness: 1.0,
            opacity: 1.0,
            points: vec![(80.0, 60.0), (110.0, 60.0)],
            selection: None,
        },
        "test",
    )
    .expect("append dis hide stroke");
    app.set_layer_mask_options(&pid, &l_dis, true, false, "test")
        .expect("set mask disabled");

    // 調整レイヤー + マスター選択範囲 doc.selection
    let snap_adj = app
        .add_layer(
            &pid,
            "選択範囲色調調整".to_string(),
            LayerKind::Adjustment,
            None,
            "test",
        )
        .expect("add adjustment layer");
    let l_adj = snap_adj.document.layers.last().unwrap().id.clone();
    app.update_layer(
        &pid,
        &l_adj,
        make_layer_patch(
            Some(true),
            Some(1.0),
            Some(BlendMode::Normal),
            Some(ColorAdjustment {
                exposure: 0.9,
                saturation: 0.4,
                ..ColorAdjustment::default()
            }),
        ),
        "test",
    )
    .expect("update adjustment layer");
    app.set_selection(
        &pid,
        CanvasSelection {
            shape: SelectionShape::Rectangle,
            x: 32.0,
            y: 30.0,
            width: 60.0,
            height: 60.0,
            feather_px: 0.0,
            inverted: false,
        },
        "test",
    )
    .expect("set selection");

    // 3D 写真レイヤー
    let snap_3d = app
        .add_model3d_layer(
            &pid,
            "立体オブジェクト_主役".to_string(),
            cube_obj.to_string_lossy().to_string(),
            Model3dLayerSpec {
                rotation_deg: [24.0, 38.0, 10.0],
                scale: [0.85, 0.85, 0.85],
                base_color_hex: "#ffd066".to_string(),
                environment_preset: Model3dLayerEnvironmentPreset::StudioSoftbox,
                ..Model3dLayerSpec::default()
            },
            "test",
        )
        .expect("add model3d layer");
    let _l_3d = snap_3d.document.layers.last().unwrap().id.clone();

    // 非表示レイヤー
    let _l_hidden = add_img_layer(
        "非表示_下書きメモ",
        &hidden_png,
        BlendMode::Normal,
        0.65,
        false,
    );

    let orig_snap = app.get_project(&pid).expect("get orig project");
    let preview_bytes = app
        .render_project_preview(&pid)
        .expect("render project preview")
        .bytes;
    let preview_img = decode_png(&preview_bytes);

    // 1. マスクフラグ実効確認（反転/無効の切替で差分 > 0）
    app.set_layer_mask_options(&pid, &l_inv, false, false, "test")
        .unwrap();
    let no_inv_img = decode_png(&app.render_project_preview(&pid).unwrap().bytes);
    let inv_delta = total_diff_pixels(&preview_img, &no_inv_img);
    println!("[Prod3] mask_inverted delta={inv_delta} px");
    assert!(inv_delta > 100, "mask_inverted had no effect: {inv_delta}");
    app.set_layer_mask_options(&pid, &l_inv, false, true, "test")
        .unwrap();

    app.set_layer_mask_options(&pid, &l_dis, false, false, "test")
        .unwrap();
    let no_dis_img = decode_png(&app.render_project_preview(&pid).unwrap().bytes);
    let dis_delta = total_diff_pixels(&preview_img, &no_dis_img);
    println!("[Prod3] mask_disabled delta={dis_delta} px");
    assert!(dis_delta > 100, "mask_disabled had no effect: {dis_delta}");
    app.set_layer_mask_options(&pid, &l_dis, true, false, "test")
        .unwrap();

    // 2. RetouchRenderRequest 個別 selection クリッピングの独立確認
    {
        let mut bg_buf = vec![0u8; (w * h * 4) as usize];
        for px in bg_buf.as_chunks_mut::<4>().0 {
            px.copy_from_slice(&[80, 100, 140, 255]);
        }
        let mut adj_layer = RetouchLayerSpec::from(ProLayerSpec {
            id: "adj_sel".to_string(),
            visible: true,
            opacity: 1.0,
            blend_mode_key: "normal".to_string(),
            source_path: None,
            adjustment: RenderAdjustment {
                exposure: 1.2,
                ..RenderAdjustment::default()
            },
            color_preset: None,
            transform: LayerTransformSpec::default(),
            effects: vec![LayerEffectSpec::ToneCurve(ToneCurveSpec {
                rgb: vec![
                    CurvePoint::new(0.0, 0.2),
                    CurvePoint::new(0.5, 0.8),
                    CurvePoint::new(1.0, 1.0),
                ],
                ..ToneCurveSpec::default()
            })],
        });
        adj_layer.is_adjustment = true;
        adj_layer.selection = Some(SelectionSpec {
            shape: RenderSelectionShape::Rectangle,
            x: 10.0,
            y: 10.0,
            width: 50.0,
            height: 50.0,
            feather_px: 0.0,
            inverted: false,
        });
        adj_layer.brush_strokes = vec![BrushStrokeSpec {
            target: BrushTarget::MaskHide,
            color_hex: "#000000".to_string(),
            radius_px: 8.0,
            hardness: 1.0,
            opacity: 1.0,
            spacing: 0.25,
            points: vec![BrushPoint {
                x: 20.0,
                y: 20.0,
                pressure: 1.0,
            }],
            selection: None,
        }];
        let req = RetouchRenderRequest {
            project_id: "p3_sel".to_string(),
            revision: 1,
            width: w,
            height: h,
            background_hex: "#000000ff".to_string(),
            layers: vec![
                RetouchLayerSpec::from(ProLayerSpec {
                    id: "bg".to_string(),
                    visible: true,
                    opacity: 1.0,
                    blend_mode_key: "normal".to_string(),
                    source_path: None,
                    adjustment: RenderAdjustment::default(),
                    color_preset: None,
                    transform: LayerTransformSpec::default(),
                    effects: Vec::new(),
                }),
                adj_layer,
            ],
            master_adjustment: RenderAdjustment::default(),
            master_preset: None,
            tone_curve: None,
            crop: None,
            selection: None,
        };
        let out_canvas = composite_retouch_scene(
            &req,
            &[
                Some(DecodedLayerImage {
                    width: w,
                    height: h,
                    rgba8: bg_buf,
                }),
                None,
            ],
        )
        .expect("composite selection-clipped adjustment");
        let out = out_canvas.to_rgba8();
        let inside_idx = ((40 * w + 40) * 4) as usize;
        let outside_idx = ((100 * w + 130) * 4) as usize;
        assert!(
            out[inside_idx] > 120,
            "selection interior should be brightened, got {}",
            out[inside_idx]
        );
        assert_eq!(
            &out[outside_idx..outside_idx + 4],
            &[80, 100, 140, 255],
            "selection exterior must remain untouched"
        );
    }

    // 3. PNG / JPEG (等倍 & リサイズ白背景) / WebP 書き出し
    let png_path = root.join("prod3.png");
    let jpg_path = root.join("prod3.jpg");
    let jpg_small_path = root.join("prod3_small.jpg");
    let webp_path = root.join("prod3.webp");

    app.export_project_image_with_options(
        &pid,
        png_path.to_str().unwrap(),
        ImageExportFormat::Png,
        &ImageExportOptions::default(),
    )
    .expect("export png");
    app.export_project_image_with_options(
        &pid,
        jpg_path.to_str().unwrap(),
        ImageExportFormat::Jpeg,
        &ImageExportOptions {
            quality: Some(95),
            ..ImageExportOptions::default()
        },
    )
    .expect("export jpg");
    app.export_project_image_with_options(
        &pid,
        jpg_small_path.to_str().unwrap(),
        ImageExportFormat::Jpeg,
        &ImageExportOptions {
            quality: Some(95),
            output_width: Some(80),
            output_height: Some(60),
            ..ImageExportOptions::default()
        },
    )
    .expect("export resized jpg");
    app.export_project_image_with_options(
        &pid,
        webp_path.to_str().unwrap(),
        ImageExportFormat::Webp,
        &ImageExportOptions {
            quality: Some(95),
            ..ImageExportOptions::default()
        },
    )
    .expect("export webp");

    // PNG 透過四隅 & 中央非透過検証
    let png_img = image::open(&png_path).expect("open png").to_rgba8();
    for (x, y) in [(2, 2), (w - 3, 2), (2, h - 3), (w - 3, h - 3)] {
        assert_eq!(
            png_img.get_pixel(x, y)[3],
            0,
            "PNG corner ({x},{y}) should be transparent"
        );
    }
    assert!(
        png_img.get_pixel(w / 2, h / 2)[3] > 0,
        "PNG center (with 3D/photo layers) should be opaque"
    );

    // JPEG 白背景合成（四隅白 & 半透明境界に黒フリンジなし）
    let jpg_img = image::open(&jpg_path).expect("open jpg").to_rgba8();
    for (x, y) in [(2, 2), (w - 3, 2), (2, h - 3), (w - 3, h - 3)] {
        let p = jpg_img.get_pixel(x, y);
        assert!(
            p[0] >= 250 && p[1] >= 250 && p[2] >= 250,
            "JPEG corner ({x},{y}) should be white-matted, got {p:?}"
        );
    }
    // 等倍 JPEG の半透明境界 (x=18, y=60: 元 [28,56,110,128] -> 黒合成 [14,28,55] / 白合成 [142,156,183])
    let full_edge_px = jpg_img.get_pixel(18, 60);
    println!("[Prod3] Full-size JPEG semi-transparent edge px={full_edge_px:?}");
    assert!(
        full_edge_px[0] >= 100 && full_edge_px[1] >= 120 && full_edge_px[2] >= 150,
        "Full-size JPEG semi-transparent edge is not white-matted (black fringe?): {full_edge_px:?}"
    );
    // 縮小 JPEG の半透明境界 (x=9, y=30: 実測白合成 [127,171,216] / 黒合成最大 ~55)
    let jpg_small = image::open(&jpg_small_path)
        .expect("open small jpg")
        .to_rgba8();
    let edge_px = jpg_small.get_pixel(9, 30);
    println!("[Prod3] Resized JPEG semi-transparent edge px={edge_px:?}");
    assert!(
        edge_px[0] >= 90 && edge_px[1] >= 120 && edge_px[2] >= 150,
        "Resized JPEG semi-transparent edge shows black fringe: {edge_px:?}"
    );

    // WebP 検証
    let webp_img = image::open(&webp_path).expect("open webp").to_rgba8();
    let (webp_psnr, webp_ssim) = compute_psnr_and_ssim(&preview_img, &webp_img);
    println!("[Prod3] WebP vs Preview: PSNR={webp_psnr:.2}dB SSIM={webp_ssim:.4}");
    assert_eq!(
        webp_img.get_pixel(2, 2)[3],
        0,
        "WebP corner should stay transparent"
    );
    assert!(
        webp_img.get_pixel(w / 2, h / 2)[3] > 0,
        "WebP center should be opaque"
    );
    assert!(
        webp_psnr >= 28.0 && webp_ssim >= 0.96,
        "WebP diverged from preview: PSNR={webp_psnr:.2} SSIM={webp_ssim:.4}"
    );

    // 4. PSD 書き出し & 3 点往復検証
    let psd_path = root.join("prod3.psd");
    let psd_res = app
        .export_project_psd(&pid, psd_path.to_str().unwrap())
        .expect("export psd");
    let psd_bytes = fs::read(&psd_path).expect("read psd bytes");
    let parsed = Psd::from_bytes(&psd_bytes).expect("parse psd binary");
    println!(
        "[Prod3] PSD exported: {} layers, {} bytes (parsed {} layers)",
        psd_res.layer_count,
        psd_res.byte_size,
        parsed.layers().len()
    );

    // (4a) 埋め込み統合画像 vs プレビュー PNG
    let psd_flat = RgbaImage::from_raw(w, h, parsed.rgba()).expect("psd flattened rgba");
    let (psd_flat_psnr, psd_flat_ssim) = compute_psnr_and_ssim(&preview_img, &psd_flat);
    println!("[Prod3] PSD flattened vs Preview: PSNR={psd_flat_psnr:.2}dB SSIM={psd_flat_ssim:.4}");
    assert_eq!(
        psd_flat.as_raw(),
        preview_img.as_raw(),
        "PSD flattened composite does NOT match preview PNG (PSNR={psd_flat_psnr:.2}dB SSIM={psd_flat_ssim:.4})"
    );

    // (4b) import_psd メタデータ往復
    let reimport_proj = app
        .create_project(
            "Production3_ReimportPsd".to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps: 24,
                background_hex: "#00000000".to_string(),
            },
            "test",
        )
        .expect("create reimport project");
    let rid = reimport_proj.document.id.clone();
    let reimport_snap = app
        .import_psd(&rid, psd_path.to_str().unwrap(), "test")
        .expect("import psd");
    assert_eq!(
        reimport_snap.document.layers.len(),
        orig_snap.document.layers.len(),
        "PSD reimport layer count mismatch"
    );
    for (orig_l, imp_l) in orig_snap
        .document
        .layers
        .iter()
        .zip(reimport_snap.document.layers.iter())
    {
        println!(
            "[Prod3] PSD layer '{}' -> '{}' blend {:?}->{:?} vis {}->{} op {:.3}->{:.3}",
            orig_l.name,
            imp_l.name,
            orig_l.blend_mode,
            imp_l.blend_mode,
            orig_l.visible,
            imp_l.visible,
            orig_l.opacity,
            imp_l.opacity
        );
        assert_eq!(imp_l.name, orig_l.name, "Japanese layer name mismatch");
        assert_eq!(
            imp_l.blend_mode, orig_l.blend_mode,
            "blend mode mismatch on {}",
            orig_l.name
        );
        assert_eq!(
            imp_l.visible, orig_l.visible,
            "visibility mismatch on {}",
            orig_l.name
        );
        assert!(
            (imp_l.opacity - orig_l.opacity).abs() <= (1.0 / 255.0) + 1e-4,
            "opacity mismatch on {}: {} vs {}",
            orig_l.name,
            imp_l.opacity,
            orig_l.opacity
        );
    }

    // (4c) import_psd 後の再合成プレビュー一致 + 非表示レイヤー再表示差分
    let reimport_preview = decode_png(&app.render_project_preview(&rid).unwrap().bytes);
    let (re_psnr, re_ssim) = compute_psnr_and_ssim(&preview_img, &reimport_preview);
    println!("[Prod3] Reimported PSD preview vs Original: PSNR={re_psnr:.2}dB SSIM={re_ssim:.4}");
    assert!(
        re_psnr >= 35.0 && re_ssim >= 0.99,
        "Reimported PSD recomposite diverged from original preview: PSNR={re_psnr:.2}dB SSIM={re_ssim:.4}"
    );
    let hidden_reimp_id = reimport_snap.document.layers.last().unwrap().id.clone();
    app.update_layer(
        &rid,
        &hidden_reimp_id,
        make_layer_patch(Some(true), None, None, None),
        "test",
    )
    .unwrap();
    let reimport_unhidden = decode_png(&app.render_project_preview(&rid).unwrap().bytes);
    assert!(
        total_diff_pixels(&reimport_preview, &reimport_unhidden) > 500,
        "hidden layer pixels were lost during PSD roundtrip"
    );

    // 5. .sht 保存 -> 別インスタンス再読込 -> プレビューバイト完全一致 & メタデータ復元
    let sht_path = root.join("prod3.sht");
    app.save_project_to_path(&pid, sht_path.to_str().unwrap())
        .expect("save prod3 sht");
    let app2 = new_app_with_cache(&root.join("p3_cache2"));
    let reopened = app2
        .open_project_from_path(sht_path.to_str().unwrap(), "test")
        .expect("reopen prod3 sht");
    let reopened_bytes = app2
        .render_project_preview(&reopened.document.id)
        .expect("render reopened photo preview")
        .bytes;
    assert_eq!(
        preview_bytes, reopened_bytes,
        "Prod3 .sht roundtrip preview PNG mismatch"
    );
    assert_eq!(
        reopened.document.layers.len(),
        orig_snap.document.layers.len()
    );
    assert!(
        reopened.document.selection.is_some(),
        "doc.selection lost on .sht roundtrip"
    );
    assert!(
        reopened
            .document
            .layers
            .iter()
            .any(|l| l.name == "反転マスク_被写体" && l.mask_inverted),
        "mask_inverted lost on .sht roundtrip"
    );
    assert!(
        reopened
            .document
            .layers
            .iter()
            .any(|l| l.name == "無効マスク_確認用" && l.mask_disabled),
        "mask_disabled lost on .sht roundtrip"
    );
    assert!(
        reopened
            .document
            .layers
            .iter()
            .any(|l| l.name == "立体オブジェクト_主役" && l.kind == LayerKind::Model3d),
        "3D layer lost on .sht roundtrip"
    );

    println!("[Prod3] ALL CHECKS PASSED");
}

// ============================================================================
// Cross-Feature Bug Regression Tests (Pre-fix FAIL -> Post-fix PASS)
// ============================================================================

/// Bug #1: 3D モデルクリップへ ClipDepthPlaneSpec を付けて DepthCamera 有効時に
/// プレビュー・書き出しの双方から 3D クリップが完全消失していた不具合。
#[test]
fn cross_feature_model3d_clip_on_depth_camera_plane_stays_visible_and_matches_export() {
    let dir = ScratchDir::new("bug1_m3d_depth");
    let root = dir.path();

    let w: u32 = 240;
    let h: u32 = 160;
    let fps: u32 = 12;
    let total_ms: u32 = 800;

    let bg_png = root.join("bg.png");
    let mut bg = RgbaImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let c = if ((x / 16) + (y / 16)) % 2 == 0 {
                Rgba([30, 48, 80, 255])
            } else {
                Rgba([18, 28, 48, 255])
            };
            bg.put_pixel(x, y, c);
        }
    }
    save_png(&bg_png, &bg);

    let cube_obj = root.join("cube_depth.obj");
    write_cube_obj(&cube_obj);

    let app = new_app_with_cache(&root.join("cache"));
    let proj = app
        .create_project(
            "Model3dDepthBug".to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps,
                background_hex: "#0c1018".to_string(),
            },
            "test",
        )
        .expect("create project");
    let pid = proj.document.id.clone();

    let v1_id = app
        .get_timeline(&pid)
        .unwrap()
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::Video)
        .unwrap()
        .id
        .clone();
    app.add_timeline_track(
        &pid,
        "v2_3d".to_string(),
        "V2_3D".to_string(),
        TrackKind::Video,
        "test",
    )
    .unwrap();

    app.add_timeline_clip(
        &pid,
        &v1_id,
        make_clip("bg", "背景", &bg_png, 0, total_ms),
        ClipPlacementMode::Overlay,
        "test",
    )
    .unwrap();
    app.set_clip_depth_plane(
        &pid,
        "bg",
        Some(ClipDepthPlaneSpec {
            enabled: true,
            depth_z: -2.0,
            ..ClipDepthPlaneSpec::default()
        }),
        "test",
    )
    .unwrap();

    let cam = DepthCameraSpec {
        enabled: true,
        camera_position: [-0.2, 0.0, 5.0],
        camera_target: [0.0, 0.0, 0.0],
        dof_enabled: false,
        camera_keyframes: vec![
            DepthCameraKeyframe {
                time_ms: 0,
                position: [-0.3, 0.0, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
            DepthCameraKeyframe {
                time_ms: total_ms,
                position: [0.3, 0.0, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
        ],
        ..DepthCameraSpec::default()
    };
    app.set_depth_camera(&pid, Some(cam), "test").unwrap();

    // 3D なしの基準フレーム
    let baseline = decode_png(
        &app.render_timeline_frame_at_index(&pid, 4, None)
            .unwrap()
            .bytes,
    );

    // 3D クリップ + DepthPlane を追加
    let spec3d = Model3dClipSpec {
        scale: [1.1, 1.1, 1.1],
        rotation_deg: [22.0, 36.0, 0.0],
        base_color_hex: "#ff6644".to_string(),
        environment_preset: Model3dEnvironmentPreset::StudioSoftbox,
        ..Model3dClipSpec::default()
    };
    app.add_model3d_timeline_clip(
        &pid,
        "v2_3d",
        make_clip("m3d", "立体", &cube_obj, 0, total_ms),
        ClipPlacementMode::Overlay,
        spec3d,
        "test",
    )
    .unwrap();
    app.set_clip_depth_plane(
        &pid,
        "m3d",
        Some(ClipDepthPlaneSpec {
            enabled: true,
            depth_z: 0.6,
            ..ClipDepthPlaneSpec::default()
        }),
        "test",
    )
    .unwrap();

    let preview_f4 = decode_png(
        &app.render_timeline_frame_at_index(&pid, 4, None)
            .unwrap()
            .bytes,
    );
    let preview_diff = total_diff_pixels(&baseline, &preview_f4);
    println!("[Bug1] 3D+DepthCamera preview diff vs bg-only = {preview_diff} px");
    assert!(
        preview_diff > 500,
        "3D clip vanished on DepthCamera stage in PREVIEW (diff={preview_diff} px)"
    );

    let out_mp4 = root.join("bug1_m3d_depth.mp4");
    app.export_video_with_encoding(
        &pid,
        &VideoExportSpec {
            output_path: out_mp4.to_string_lossy().to_string(),
            width: w,
            height: h,
            fps,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        },
        &fast_export_encoding(),
    )
    .expect("export bug1 mp4");
    let mp4_f4 = extract_mp4_frame_at_index(&out_mp4, 4, &root.join("bug1_f4.png"));
    let (psnr, ssim) = compute_psnr_and_ssim(&preview_f4, &mp4_f4);
    println!("[Bug1] 3D+DepthCamera preview vs export: PSNR={psnr:.2}dB SSIM={ssim:.4}");
    assert!(
        psnr >= 28.0 && ssim >= 0.96,
        "3D+DepthCamera preview/export diverged: PSNR={psnr:.2}dB SSIM={ssim:.4}"
    );

    // model3d_renderer: None 経路ではサイレント消失せず明示エラーを返すこと
    {
        use shitateya_core::features::timeline::adapters::{
            FfmpegAudioClipDecoder, FfmpegVideoExporter,
        };
        use shitateya_core::features::timeline::domain::{
            ResolvedVideoEncoding, TimelineRenderPlan,
        };
        let seq = app.get_timeline(&pid).unwrap();
        let no_3d_out = root.join("bug1_no_renderer.mp4");
        let plan = TimelineRenderPlan::from_sequence(
            &seq,
            &VideoExportSpec {
                output_path: no_3d_out.to_string_lossy().to_string(),
                width: w,
                height: h,
                fps,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
        )
        .unwrap();
        let err = FfmpegVideoExporter
            .export_video_encoded_with_decoder(
                &plan,
                &ResolvedVideoEncoding::defaults_for(fps),
                &FfmpegAudioClipDecoder::default(),
            )
            .expect_err("3D depth plane export without model3d_renderer must return Err");
        let msg = err.to_string();
        assert!(
            msg.contains("3D") && msg.contains("レンダラー"),
            "unexpected error for missing model3d_renderer: {msg}"
        );
    }
}

/// Bug #2: 23.976fps (24000/1001) の有理フレームレート下で DepthCamera の書き出し FIFO が
/// 整数 fps=24 を使って時刻評価するため、Hold キーフレーム切替フレームでプレビューと書き出しが食い違う不具合。
#[test]
fn cross_feature_depth_camera_export_honors_rational_23976_fps() {
    let dir = ScratchDir::new("bug2_depth_23976");
    let root = dir.path();

    let w: u32 = 160;
    let h: u32 = 120;
    let rate = RationalFps::new(24_000, 1_001).expect("23.976");
    // frame 24 at 24000/1001 = 1001.0ms (at integer 24fps = 1000.0ms!)
    let total_ms: u32 = 1_150;

    let bg_png = root.join("bg2.png");
    let mut bg = RgbaImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let col = if x < w / 2 {
                Rgba([240, 80, 60, 255])
            } else {
                Rgba([40, 120, 240, 255])
            };
            bg.put_pixel(x, y, col);
        }
    }
    save_png(&bg_png, &bg);

    let app = new_app_with_cache(&root.join("cache"));
    let proj = app
        .create_project(
            "Depth23976Bug".to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps: 24,
                background_hex: "#000000".to_string(),
            },
            "test",
        )
        .unwrap();
    let pid = proj.document.id.clone();
    app.update_project_settings_rational(&pid, w, h, rate, false, None, "test")
        .unwrap();

    let v1_id = app
        .get_timeline(&pid)
        .unwrap()
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::Video)
        .unwrap()
        .id
        .clone();
    app.add_timeline_clip(
        &pid,
        &v1_id,
        make_clip("bg2", "背景", &bg_png, 0, total_ms),
        ClipPlacementMode::Overlay,
        "test",
    )
    .unwrap();
    app.set_clip_depth_plane(
        &pid,
        "bg2",
        Some(ClipDepthPlaneSpec {
            enabled: true,
            depth_z: 0.0,
            ..ClipDepthPlaneSpec::default()
        }),
        "test",
    )
    .unwrap();

    // 1001ms に Hold でカメラを大きく右へジャンプさせる:
    // 正しい 23.976fps では frame 24 = 1001ms（ジャンプ後）、
    // 誤った整数 24fps では frame 24 = 1000ms（ジャンプ前）！
    let cam = DepthCameraSpec {
        enabled: true,
        dof_enabled: false,
        camera_keyframes: vec![
            DepthCameraKeyframe {
                time_ms: 0,
                position: [-0.8, 0.0, 4.5],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Hold,
            },
            DepthCameraKeyframe {
                time_ms: 1_001,
                position: [0.8, 0.0, 4.5],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Hold,
            },
        ],
        ..DepthCameraSpec::default()
    };
    app.set_depth_camera(&pid, Some(cam), "test").unwrap();

    let prev_f24 = decode_png(
        &app.render_timeline_frame_at_index(&pid, 24, None)
            .unwrap()
            .bytes,
    );
    let out_mp4 = root.join("bug2_23976.mp4");
    let export_res = app
        .export_video_with_encoding(
            &pid,
            &VideoExportSpec {
                output_path: out_mp4.to_string_lossy().to_string(),
                width: w,
                height: h,
                fps: 24,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
            &fast_export_encoding(),
        )
        .expect("export bug2 mp4");
    let depth_input_rate = export_res
        .ffmpeg_args
        .windows(4)
        .find(|win| win[0] == "-framerate" && win[2] == "-i" && win[3].contains("depth_camera"))
        .map(|win| win[1].as_str());
    println!("[Bug2] depth_camera FIFO -framerate arg = {depth_input_rate:?}");
    assert_eq!(
        depth_input_rate,
        Some("24000/1001"),
        "depth_camera FIFO -framerate must use rational rate 24000/1001, args={:?}",
        export_res.ffmpeg_args
    );
    let mp4_f24 = extract_mp4_frame_at_index(&out_mp4, 24, &root.join("bug2_f24.png"));
    let (psnr, ssim) = compute_psnr_and_ssim(&prev_f24, &mp4_f24);
    println!(
        "[Bug2] DepthCamera 23.976fps frame=24 preview vs export: PSNR={psnr:.2}dB SSIM={ssim:.4}"
    );
    assert!(
        psnr >= 28.0 && ssim >= 0.96,
        "DepthCamera export drifted on 23.976fps at frame 24 (1001ms vs 1000ms): PSNR={psnr:.2}dB SSIM={ssim:.4}"
    );
}
