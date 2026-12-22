//! 利用者シナリオテスト: Issue #603（多層カメラ・雨／紙吹雪・描き進む線・色調7項目・字幕・音声の複合確認）
//!
//! docs/system/scenarios/cross-feature-parity-603.md の全シナリオ（1〜4）を、
//! 実画像・実音声 WAV・.sht 保存再読込・スマートレンダーキャッシュ MP4・実 FFmpeg MP4 書き出しと
//! 音声解析で検証する。

use std::f64::consts::PI;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::adapters::{
    FfmpegAudioClipDecoder, FfmpegVideoExporter, PreviewCacheManager,
};
use shitateya_core::features::timeline::domain::{
    compute_plane_depths_at_pose, evaluate_particle_layer_at_frame,
    slice_sequence_for_preview_segment, AudioMixPreset, ClipColorAdjustment, ClipDepthPlaneSpec,
    ClipFitMode, ClipPlacementMode, ClipTransform, DepthCameraKeyframe, DepthCameraSpec,
    DepthFocusKeyframe, DepthFocusMode, EasingKind, EncoderSpeed, ExportQuality, LoudnessPreset,
    LoudnessStatus, ParticleDensityOverride, ParticleKind, ParticleLayer, ParticleLayerDepth,
    PreviewCacheScale, SubtitleCue, SubtitleStyle, TimelineClip, TimelineRenderPlan, TrackKind,
    TrimPathAnchor, TrimPathLineCap, TrimPathLineJoin, TrimPathMarkerKind, TrimPathMarkerSpec,
    TrimPathOverlay, VideoEncodingSettings, VideoExportSpec,
};

static TEST_DIR_COUNTER: AtomicU64 = AtomicU64::new(1);

const W: u32 = 320;
const H: u32 = 180;
const FPS: u32 = 8;

fn temp_test_dir(tag: &str) -> PathBuf {
    let seq = TEST_DIR_COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "shitateya_cross_603_{tag}_{}_{}",
        std::process::id(),
        seq
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

/// 不透明背景（高周波チェッカー + 右上オレンジマーカー + グレー基準パッチ）。
fn generate_background_png(path: &Path) {
    let mut img = RgbaImage::from_pixel(W, H, Rgba([34, 48, 72, 255]));
    for y in 0..H {
        for x in 0..W {
            let sx = (x / 12) % 2 == 0;
            let sy = (y / 12) % 2 == 0;
            let col = if sx ^ sy {
                Rgba([164, 174, 186, 255])
            } else {
                Rgba([48, 60, 78, 255])
            };
            img.put_pixel(x, y, col);
        }
    }
    // 左上にニュートラルグレー基準パッチ（色調 7 項目の変化確認用）
    for y in 16..52 {
        for x in 16..64 {
            img.put_pixel(x, y, Rgba([128, 128, 128, 255]));
        }
    }
    // 右上にオレンジマーカー（視差測定用）
    for y in 24..56 {
        for x in 248..284 {
            img.put_pixel(x, y, Rgba([240, 130, 24, 255]));
        }
    }
    img.save(path).expect("save bg png");
}

/// 透過人物 PNG（中央に不透明緑ブロック + 縦縞）。
fn generate_subject_png(path: &Path) {
    let mut img = RgbaImage::from_pixel(W, H, Rgba([0, 0, 0, 0]));
    for y in 44..136 {
        for x in 120..200 {
            let stripe = (x / 10) % 2 == 0;
            let col = if stripe {
                Rgba([62, 186, 102, 255])
            } else {
                Rgba([42, 146, 82, 255])
            };
            img.put_pixel(x, y, col);
        }
    }
    img.save(path).expect("save subject png");
}

/// 透過前景 PNG（人物左端と重なる真紅ブロック）。
fn generate_foreground_png(path: &Path) {
    let mut img = RgbaImage::from_pixel(W, H, Rgba([0, 0, 0, 0]));
    for y in 84..132 {
        for x in 88..136 {
            img.put_pixel(x, y, Rgba([212, 52, 68, 255]));
        }
    }
    img.save(path).expect("save fg png");
}

/// 440Hz サイン波の実モノラル 48kHz 16-bit PCM WAV ファイルを生成する。
fn generate_sine_wav(path: &Path, duration_sec: f64, freq_hz: f64, amplitude: f64) {
    let sample_rate: u32 = 48_000;
    let total_samples = (sample_rate as f64 * duration_sec).round() as u32;
    let data_bytes = total_samples * 2;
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
    for i in 0..total_samples {
        let t = f64::from(i) / f64::from(sample_rate);
        let sample = (2.0 * PI * freq_hz * t).sin() * amplitude;
        let pcm = (sample.clamp(-1.0, 1.0) * 32767.0).round() as i16;
        buf.extend_from_slice(&pcm.to_le_bytes());
    }
    fs::write(path, buf).expect("write wav");
}

fn decode_png(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory(bytes)
        .expect("decode png")
        .to_rgba8()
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
    image::open(out_png).expect("open extracted png").to_rgba8()
}

fn compute_psnr_and_ssim(a: &RgbaImage, b: &RgbaImage) -> (f64, f64) {
    assert_eq!(a.dimensions(), b.dimensions());
    let (w, h) = a.dimensions();
    let total_px = (w as usize) * (h as usize);
    let mut mse_sum = 0.0;
    let mut mean_a = 0.0;
    let mut mean_b = 0.0;
    let mut la = Vec::with_capacity(total_px);
    let mut lb = Vec::with_capacity(total_px);

    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            let d = f64::from(pa[c]) - f64::from(pb[c]);
            mse_sum += d * d;
        }
        let ya = 0.2126 * f64::from(pa[0]) + 0.7152 * f64::from(pa[1]) + 0.0722 * f64::from(pa[2]);
        let yb = 0.2126 * f64::from(pb[0]) + 0.7152 * f64::from(pb[1]) + 0.0722 * f64::from(pb[2]);
        mean_a += ya;
        mean_b += yb;
        la.push(ya);
        lb.push(yb);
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

fn region_diff_pixels(a: &RgbaImage, b: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> usize {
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
    region_diff_pixels(a, b, 0, 0, a.width(), a.height())
}

fn collect_input_paths(args: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < args.len() {
        if args[i] == "-i" && i + 1 < args.len() {
            out.push(args[i + 1].clone());
            i += 2;
        } else {
            i += 1;
        }
    }
    out
}

/// FFmpeg 引数内の全 `-i <path>` を順に抜き出し、`[N:a]loudnorm=` の `N` が `.f32` PCM 入力を指すことを検証する。
fn assert_loudnorm_matches_pcm_input_index(args: &[String]) {
    let inputs = collect_input_paths(args);
    let fc_pos = args
        .iter()
        .position(|a| a == "-filter_complex")
        .expect("expected -filter_complex");
    let fc = &args[fc_pos + 1];
    let loud_pos = fc
        .find("loudnorm=")
        .expect("expected loudnorm= in filter_complex");
    let prefix = &fc[..loud_pos];
    let bracket_start = prefix.rfind('[').expect("expected [N:a] before loudnorm=");
    let label = &prefix[bracket_start..];
    let idx_str = label
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(":a]"))
        .unwrap_or_else(|| panic!("unexpected audio label before loudnorm=: {label}"));
    let idx: usize = idx_str.parse().expect("numeric audio input index");
    let pcm_input = inputs
        .get(idx)
        .unwrap_or_else(|| panic!("audio input idx {idx} out of range for {inputs:?}"));
    assert!(
        pcm_input.ends_with(".f32"),
        "expected [N:a] ({idx}) to reference mixed .f32 PCM input, got {pcm_input} (inputs={inputs:?})"
    );
}

/// MP4 の音声・映像ストリーム長と 440Hz 帯域エネルギーを検証する。
fn assert_mp4_has_audible_440hz_and_synced_duration(mp4_path: &Path) {
    let probe = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_name,duration",
            "-of",
            "default=noprint_wrappers=1",
            mp4_path.to_str().unwrap(),
        ])
        .output()
        .expect("run ffprobe");
    assert!(probe.status.success(), "ffprobe failed");
    let info = String::from_utf8_lossy(&probe.stdout);
    assert!(
        info.contains("codec_name=aac"),
        "expected AAC stream in {info}"
    );

    let mut video_dur: Option<f64> = None;
    let mut audio_dur: Option<f64> = None;
    let mut current_type = String::new();
    for line in info.lines() {
        if let Some(t) = line.strip_prefix("codec_type=") {
            current_type = t.trim().to_string();
        } else if let Some(d) = line.strip_prefix("duration=") {
            if let Ok(val) = d.trim().parse::<f64>() {
                if current_type == "video" {
                    video_dur = Some(val);
                } else if current_type == "audio" {
                    audio_dur = Some(val);
                }
            }
        }
    }
    let vd = video_dur.expect("video duration");
    let ad = audio_dur.expect("audio duration");
    assert!(
        (vd - ad).abs() <= 0.15,
        "A/V duration mismatch: video={vd:.3}s audio={ad:.3}s"
    );

    let decoded = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            mp4_path.to_str().unwrap(),
            "-vn",
            "-ar",
            "48000",
            "-ac",
            "1",
            "-f",
            "f32le",
            "-",
        ])
        .output()
        .expect("decode mp4 audio");
    assert!(decoded.status.success() && decoded.stdout.len() >= 48_000 * 4);
    let samples: Vec<f32> = decoded
        .stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect();
    let max_abs = samples.iter().map(|s| s.abs()).fold(0.0_f32, f32::max);
    let rms = (samples
        .iter()
        .map(|s| f64::from(*s) * f64::from(*s))
        .sum::<f64>()
        / samples.len() as f64)
        .sqrt();
    assert!(
        rms > 0.05 && max_abs <= 1.01,
        "unexpected audio level rms={rms:.4} peak={max_abs:.4}"
    );

    let n = samples.len().min(48_000);
    let tone_energy = |freq: f64| -> f64 {
        let mut re = 0.0;
        let mut im = 0.0;
        for (idx, &s) in samples[..n].iter().enumerate() {
            let phase = 2.0 * PI * freq * (idx as f64) / 48_000.0;
            re += f64::from(s) * phase.cos();
            im -= f64::from(s) * phase.sin();
        }
        (re * re + im * im).sqrt() / n as f64
    };
    let e_440 = tone_energy(440.0);
    let e_1000 = tone_energy(1000.0);
    assert!(
        e_440 > 0.05 && e_440 > e_1000 * 10.0,
        "expected strong 440Hz tone: e440={e_440:.4}, e1000={e_1000:.4}"
    );
}

fn make_still_clip(id: &str, path: &Path, start_ms: u32, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: id.to_string(),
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
        fit_mode: Some(ClipFitMode::Cover),
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn make_audio_clip(id: &str, path: &Path, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: id.to_string(),
        source_path: path.to_string_lossy().to_string(),
        start_ms: 0,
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

#[allow(clippy::too_many_arguments)]
fn make_particle_layer(
    id: &str,
    depth: ParticleLayerDepth,
    kind: ParticleKind,
    start_ms: u32,
    duration_ms: u32,
    color_hex: &str,
    opacity: f64,
    density: u32,
    density_overrides: Vec<ParticleDensityOverride>,
) -> ParticleLayer {
    ParticleLayer {
        id: id.to_string(),
        name: id.to_string(),
        enabled: true,
        kind,
        depth,
        start_ms,
        duration_ms,
        seed: 42,
        density,
        angle_deg: 12.0,
        wind_speed: 0.35,
        size_px: 10.0,
        speed: 0.85,
        opacity,
        color_hex: color_hex.to_string(),
        density_overrides,
    }
}

fn make_trim_path(id: &str, enabled: bool, start_ms: u32, duration_ms: u32) -> TrimPathOverlay {
    TrimPathOverlay {
        id: id.to_string(),
        name: id.to_string(),
        enabled,
        start_ms,
        duration_ms,
        draw_duration_ms: Some(duration_ms),
        trim_start_pct: 0.0,
        trim_end_pct: 1.0,
        easing: EasingKind::Linear,
        anchors: vec![
            TrimPathAnchor::corner(0.12, 0.22),
            TrimPathAnchor::corner(0.88, 0.28),
        ],
        closed: false,
        stroke_color_hex: "#00E5FF".to_string(),
        stroke_width_px: 5.0,
        line_cap: TrimPathLineCap::Round,
        line_join: TrimPathLineJoin::Round,
        opacity: 1.0,
        dashed: false,
        dash_length_px: 0.0,
        dash_gap_px: 0.0,
        marker: TrimPathMarkerSpec {
            kind: TrimPathMarkerKind::Arrow,
            size_px: 16.0,
            color_hex: "#FFEA00".to_string(),
            border_color_hex: None,
            image_path: None,
            orient_to_path: true,
            rotation_offset_deg: 0.0,
            visible_at_start: true,
        },
    }
}

fn social_encoding() -> VideoEncodingSettings {
    VideoEncodingSettings {
        quality: ExportQuality::Master,
        crf: Some(12),
        encoder_preset: Some(EncoderSpeed::Ultrafast),
        loudness: LoudnessPreset::Social,
        ..Default::default()
    }
}

fn setup_base_app(
    tag: &str,
) -> (
    PathBuf,
    ShitateyaApp,
    String,
    PathBuf,
    PathBuf,
    PathBuf,
    PathBuf,
) {
    let dir = temp_test_dir(tag);
    let bg = dir.join("bg.png");
    let subj = dir.join("subject.png");
    let fg = dir.join("fg.png");
    let wav = dir.join("tone_440.wav");
    generate_background_png(&bg);
    generate_subject_png(&subj);
    generate_foreground_png(&fg);
    generate_sine_wav(&wav, 4.0, 440.0, 0.35);

    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "cross-603".to_string(),
            CanvasSpec {
                width: W,
                height: H,
                fps: FPS,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = created.document.id;
    // default_studio_layout に v1, v2, sub_1, a_bgm, a_ambient, a_sfx が含まれるため v3 を追加
    app.add_timeline_track(
        &pid,
        "v3".to_string(),
        "Video 3 (Foreground)".to_string(),
        TrackKind::Video,
        "gui",
    )
    .expect("add v3");
    (dir, app, pid, bg, subj, fg, wav)
}

#[test]
fn scenario_1_all_features_four_fifos_audio_loudness_and_parity() {
    let (dir, app, pid, bg, subj, fg, wav) = setup_base_app("s1");

    // V1 は平面背景（奥行き面なし）＋基本色調補正 7 項目すべて非既定値
    let mut bg_clip = make_still_clip("clip_bg", &bg, 0, 4_000);
    bg_clip.adjustment = ClipColorAdjustment {
        exposure: 0.25,
        contrast: 0.18,
        highlights: -0.20,
        shadows: 0.22,
        saturation: 0.35,
        temperature: 0.28,
        tint: -0.15,
    };
    app.add_timeline_clip(&pid, "v1", bg_clip, ClipPlacementMode::Exact, "gui")
        .unwrap();

    // V2/V3 は奥行き面 → V1 が平面なので背面パーティクルは独立 FIFO（4 FIFO 同時稼働）
    app.add_timeline_clip(
        &pid,
        "v2",
        make_still_clip("clip_subj", &subj, 0, 4_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .unwrap();
    app.add_timeline_clip(
        &pid,
        "v3",
        make_still_clip("clip_fg", &fg, 0, 4_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .unwrap();
    app.set_clip_depth_plane(
        &pid,
        "clip_subj",
        Some(ClipDepthPlaneSpec::subject()),
        "gui",
    )
    .unwrap();
    app.set_clip_depth_plane(
        &pid,
        "clip_fg",
        Some(ClipDepthPlaneSpec::foreground(1.5)),
        "gui",
    )
    .unwrap();

    let cam = DepthCameraSpec {
        enabled: true,
        camera_position: [0.0, 0.0, 5.0],
        camera_target: [0.0, 0.0, 0.0],
        camera_fov_y_deg: 45.0,
        camera_roll_deg: 0.0,
        dof_enabled: true,
        dof_focus_distance: 5.0,
        dof_focus_range: 0.7,
        dof_blur_radius: 6.0,
        dof_focus_mode: DepthFocusMode::FollowClip,
        dof_focus_target_clip_id: Some("clip_subj".to_string()),
        camera_keyframes: vec![
            DepthCameraKeyframe {
                time_ms: 0,
                position: [-0.5, 0.0, 5.0],
                target: [-0.5, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
            DepthCameraKeyframe {
                time_ms: 2_000,
                position: [0.5, 0.0, 4.2],
                target: [0.5, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
            DepthCameraKeyframe {
                time_ms: 4_000,
                position: [0.0, 0.0, 3.8],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
        ],
        focus_keyframes: Vec::new(),
        eval_time_offset_ms: 0,
    };
    app.set_depth_camera(&pid, Some(cam.clone()), "gui")
        .unwrap();

    let behind_rain = make_particle_layer(
        "p_behind",
        ParticleLayerDepth::Behind,
        ParticleKind::Rain,
        0,
        4_000,
        "#FFEE00",
        1.0,
        60,
        vec![],
    );
    let front_confetti = make_particle_layer(
        "p_front",
        ParticleLayerDepth::Front,
        ParticleKind::Confetti,
        0,
        4_000,
        "#FF44CC",
        1.0,
        50,
        vec![],
    );
    app.upsert_particle_layer(&pid, behind_rain.clone(), "gui")
        .unwrap();
    app.upsert_particle_layer(&pid, front_confetti.clone(), "gui")
        .unwrap();
    app.upsert_trim_path(&pid, make_trim_path("tp_active", true, 0, 4_000), "gui")
        .unwrap();
    let sub_cue = SubtitleCue {
        id: "sub_cue_1".to_string(),
        start_ms: 0,
        end_ms: 4_000,
        text: "複合テスト字幕".to_string(),
        style: SubtitleStyle::default(),
        karaoke: None,
    };
    app.upsert_subtitle_cue(&pid, "sub_1", sub_cue.clone(), "gui")
        .unwrap();
    app.add_timeline_clip(
        &pid,
        "a_ambient",
        make_audio_clip("clip_a", &wav, 4_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .unwrap();

    // 各演出の個別寄与確認（いずれの演出も脱落していない）
    let render_at = |target: &ShitateyaApp, ms: u32| -> RgbaImage {
        decode_png(
            &target
                .render_timeline_frame(&pid, ms, Some(W))
                .unwrap()
                .bytes,
        )
    };
    let full_1500 = render_at(&app, 1_500);

    let mut tmp = behind_rain.clone();
    tmp.enabled = false;
    app.upsert_particle_layer(&pid, tmp, "gui").unwrap();
    assert!(
        total_diff_pixels(&full_1500, &render_at(&app, 1_500)) > 0,
        "behind rain must affect frame"
    );
    app.upsert_particle_layer(&pid, behind_rain, "gui").unwrap();

    let mut tmp = front_confetti.clone();
    tmp.enabled = false;
    app.upsert_particle_layer(&pid, tmp, "gui").unwrap();
    assert!(
        total_diff_pixels(&full_1500, &render_at(&app, 1_500)) > 0,
        "front confetti must affect frame"
    );
    app.upsert_particle_layer(&pid, front_confetti, "gui")
        .unwrap();

    app.upsert_trim_path(&pid, make_trim_path("tp_active", false, 0, 4_000), "gui")
        .unwrap();
    assert!(
        total_diff_pixels(&full_1500, &render_at(&app, 1_500)) > 0,
        "trim path must affect frame"
    );
    app.upsert_trim_path(&pid, make_trim_path("tp_active", true, 0, 4_000), "gui")
        .unwrap();

    app.update_clip_adjustment(&pid, "v1", "clip_bg", ClipColorAdjustment::default(), "gui")
        .unwrap();
    assert!(
        total_diff_pixels(&full_1500, &render_at(&app, 1_500)) > 0,
        "7-item color grade must affect frame"
    );
    app.update_clip_adjustment(
        &pid,
        "v1",
        "clip_bg",
        ClipColorAdjustment {
            exposure: 0.25,
            contrast: 0.18,
            highlights: -0.20,
            shadows: 0.22,
            saturation: 0.35,
            temperature: 0.28,
            tint: -0.15,
        },
        "gui",
    )
    .unwrap();

    let mut off_cam = cam.clone();
    off_cam.enabled = false;
    app.set_depth_camera(&pid, Some(off_cam), "gui").unwrap();
    assert!(
        total_diff_pixels(&full_1500, &render_at(&app, 1_500)) > 0,
        "depth camera must affect frame"
    );
    app.set_depth_camera(&pid, Some(cam.clone()), "gui")
        .unwrap();

    app.remove_subtitle_cue(&pid, "sub_1", "sub_cue_1", "gui")
        .unwrap();
    assert!(
        total_diff_pixels(&full_1500, &render_at(&app, 1_500)) > 0,
        "subtitle must affect frame"
    );
    app.upsert_subtitle_cue(&pid, "sub_1", sub_cue, "gui")
        .unwrap();

    // .sht 保存 → 別インスタンス再読込 → 実 MP4 書き出し（4 FIFO + 音声 + loudnorm）
    let checkpoints = [
        (0u32, 0u64),
        (500, 4),
        (1_500, 12),
        (2_500, 20),
        (3_500, 28),
    ];
    let before_save: Vec<RgbaImage> = checkpoints
        .iter()
        .map(|&(ms, _)| render_at(&app, ms))
        .collect();

    let sht_path = dir.join("combo_s1.sht");
    app.save_project_to_path(&pid, sht_path.to_str().unwrap())
        .unwrap();
    let app2 = ShitateyaApp::with_in_memory_presets();
    app2.open_project_from_path(sht_path.to_str().unwrap(), "gui")
        .unwrap();

    let mp4_path = dir.join("combo_s1.mp4");
    let outcome = app2
        .export_video_with_encoding(
            &pid,
            &VideoExportSpec {
                output_path: mp4_path.to_string_lossy().to_string(),
                width: W,
                height: H,
                fps: FPS,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: true,
            },
            &social_encoding(),
        )
        .expect("export combo mp4");

    assert!(outcome.executed_ffmpeg && mp4_path.is_file());
    let inputs = collect_input_paths(&outcome.ffmpeg_args);
    for fifo_name in [
        "trim_paths.rgba",
        "particles_behind.rgba",
        "particles_front.rgba",
        "depth_camera.rgba",
    ] {
        assert!(
            inputs.iter().any(|p| p.ends_with(fifo_name)),
            "expected FIFO {fifo_name} in inputs={inputs:?}"
        );
    }
    assert_loudnorm_matches_pcm_input_index(&outcome.ffmpeg_args);

    let loud = outcome.encoding.expect("encoding").loudness;
    assert_eq!(
        loud.status,
        LoudnessStatus::Normalized,
        "loudness must be Normalized: {loud:?}"
    );
    let out_l = loud.measured_output.expect("measured loudness output");
    assert!(
        (out_l.integrated_lufs - (-14.0)).abs() <= 2.0 && out_l.true_peak_dbtp <= 0.0,
        "unexpected loudness output: {out_l:?}"
    );
    assert_mp4_has_audible_440hz_and_synced_duration(&mp4_path);

    for (idx, &(ms, frame_idx)) in checkpoints.iter().enumerate() {
        let reopened = render_at(&app2, ms);
        assert_eq!(
            before_save[idx].as_raw(),
            reopened.as_raw(),
            "save/reopen mismatch at {ms}ms"
        );
        let mp4_img = extract_mp4_frame_at_index(
            &mp4_path,
            frame_idx,
            &dir.join(format!("s1_f{frame_idx}.png")),
        );
        let (psnr, ssim) = compute_psnr_and_ssim(&reopened, &mp4_img);
        assert!(
            psnr >= 30.0 && ssim >= 0.96,
            "S1 parity failed at {ms}ms (f{frame_idx}): PSNR={psnr:.2}dB SSIM={ssim:.4}"
        );
    }

    // 多層カメラ OFF 時も他演出・音声込みで平面合成書き出しが成功する
    let mut disabled_cam = cam;
    disabled_cam.enabled = false;
    app2.set_depth_camera(&pid, Some(disabled_cam), "gui")
        .unwrap();
    let flat_mp4 = dir.join("combo_s1_flat.mp4");
    let flat_outcome = app2
        .export_video_with_encoding(
            &pid,
            &VideoExportSpec {
                output_path: flat_mp4.to_string_lossy().to_string(),
                width: W,
                height: H,
                fps: FPS,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: true,
            },
            &social_encoding(),
        )
        .expect("export flat mp4");
    assert!(flat_outcome.executed_ffmpeg && flat_mp4.is_file());
    assert_loudnorm_matches_pcm_input_index(&flat_outcome.ffmpeg_args);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn scenario_2_three_layer_depth_behind_particles_three_path_parity() {
    let (dir, app, pid, bg, subj, fg, wav) = setup_base_app("s2");

    app.add_timeline_clip(
        &pid,
        "v1",
        make_still_clip("clip_bg", &bg, 0, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .unwrap();
    app.add_timeline_clip(
        &pid,
        "v2",
        make_still_clip("clip_subj", &subj, 0, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .unwrap();
    app.add_timeline_clip(
        &pid,
        "v3",
        make_still_clip("clip_fg", &fg, 0, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .unwrap();
    app.add_timeline_clip(
        &pid,
        "a_ambient",
        make_audio_clip("clip_a", &wav, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .unwrap();

    app.set_clip_depth_plane(
        &pid,
        "clip_bg",
        Some(ClipDepthPlaneSpec::background(-3.0)),
        "gui",
    )
    .unwrap();
    app.set_clip_depth_plane(
        &pid,
        "clip_subj",
        Some(ClipDepthPlaneSpec::subject()),
        "gui",
    )
    .unwrap();
    app.set_clip_depth_plane(
        &pid,
        "clip_fg",
        Some(ClipDepthPlaneSpec::foreground(1.6)),
        "gui",
    )
    .unwrap();

    let cam = DepthCameraSpec {
        enabled: true,
        camera_position: [0.0, 0.0, 5.0],
        camera_target: [0.0, 0.0, 0.0],
        camera_fov_y_deg: 45.0,
        dof_enabled: false,
        ..Default::default()
    };
    app.set_depth_camera(&pid, Some(cam), "gui").unwrap();

    let render_at =
        |ms: u32| decode_png(&app.render_timeline_frame(&pid, ms, Some(W)).unwrap().bytes);
    let baseline = render_at(500);

    // 半透明の鮮やかな黄粒子（背面のみ）を配置
    let behind_semi = make_particle_layer(
        "p_behind_semi",
        ParticleLayerDepth::Behind,
        ParticleKind::Confetti,
        0,
        2_000,
        "#FFEE00",
        0.7,
        260,
        vec![],
    );
    app.upsert_particle_layer(&pid, behind_semi, "gui").unwrap();

    let cache_mgr = PreviewCacheManager::new(dir.join("cache"));
    let check_three_paths = |label: &str, expected_fg_z: f64| {
        let preview = render_at(500);
        // 人物と重ならない背景領域で可視差分 > 0、人物の不透明内部領域では差分 == 0（遮蔽維持）
        let bg_diff = region_diff_pixels(&baseline, &preview, 200, 10, 315, 170)
            + region_diff_pixels(&baseline, &preview, 4, 10, 82, 170);
        let subj_interior_diff = region_diff_pixels(&baseline, &preview, 140, 52, 192, 128);
        assert!(
            bg_diff > 20,
            "{label} (fg_z={expected_fg_z}): behind particles must be visible over background, got diff={bg_diff}"
        );
        assert_eq!(
            subj_interior_diff, 0,
            "{label} (fg_z={expected_fg_z}): behind particles must not leak over subject"
        );

        let seq = app.get_timeline(&pid).unwrap();
        let spec = VideoExportSpec {
            output_path: dir
                .join(format!("s2_{label}.mp4"))
                .to_string_lossy()
                .to_string(),
            width: W,
            height: H,
            fps: FPS,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        };
        let plan = TimelineRenderPlan::from_sequence(&seq, &spec).unwrap();
        assert!(
            plan.composites_behind_particles_in_depth_stage(),
            "{label}: expected integrated behind-particles mode"
        );

        let outcome = app
            .export_video_with_encoding(&pid, &spec, &social_encoding())
            .unwrap();
        let inputs = collect_input_paths(&outcome.ffmpeg_args);
        assert!(
            !inputs.iter().any(|p| p.ends_with("particles_behind.rgba")),
            "{label}: separate particles_behind FIFO must NOT be created in integrated mode: {inputs:?}"
        );
        assert!(
            inputs.iter().any(|p| p.ends_with("depth_camera.rgba")),
            "{label}: depth_camera FIFO must exist"
        );
        assert_loudnorm_matches_pcm_input_index(&outcome.ffmpeg_args);

        let mp4_img = extract_mp4_frame_at_index(
            Path::new(&spec.output_path),
            4,
            &dir.join(format!("s2_{label}_mp4.png")),
        );
        let (psnr_mp4, ssim_mp4) = compute_psnr_and_ssim(&preview, &mp4_img);
        assert!(
            psnr_mp4 >= 30.0 && ssim_mp4 >= 0.96,
            "{label} preview vs MP4 failed: PSNR={psnr_mp4:.2}dB SSIM={ssim_mp4:.4}"
        );

        let cache_plan = cache_mgr
            .render_all_dirty_blocking(&seq, PreviewCacheScale::Full, Some("#141518"), 0)
            .unwrap();
        let seg_mp4 = cache_mgr
            .resolve_segment_file(&pid, &cache_plan.segments[0].hash)
            .expect("cached segment mp4");
        let cache_img =
            extract_mp4_frame_at_index(&seg_mp4, 4, &dir.join(format!("s2_{label}_cache.png")));
        let (psnr_cache, ssim_cache) = compute_psnr_and_ssim(&preview, &cache_img);
        assert!(
            psnr_cache >= 30.0 && ssim_cache >= 0.96,
            "{label} preview vs cache MP4 failed: PSNR={psnr_cache:.2}dB SSIM={ssim_cache:.4}"
        );
        let cache_bg_diff = region_diff_pixels(&baseline, &cache_img, 200, 10, 315, 170)
            + region_diff_pixels(&baseline, &cache_img, 4, 10, 82, 170);
        assert!(
            cache_bg_diff > 20,
            "{label}: behind particles vanished in cache MP4"
        );
    };

    check_three_paths("fg_front", 1.6);

    app.set_clip_depth_plane(
        &pid,
        "clip_fg",
        Some(ClipDepthPlaneSpec::background(-1.2)),
        "gui",
    )
    .unwrap();
    check_three_paths("fg_mid_back", -1.2);

    // 極端ケース: fg を背景 (Z=-3.0) よりさらに奥 (Z=-4.0) へ配置しても背景直後の契約を維持
    app.set_clip_depth_plane(
        &pid,
        "clip_fg",
        Some(ClipDepthPlaneSpec::background(-4.0)),
        "gui",
    )
    .unwrap();
    check_three_paths("fg_behind_bg", -4.0);

    // 前面紙吹雪を追加して 3 層奥行き構成でも背面統合＋前面 FIFO 共存（!particles_behind・loudnorm 一致）を確認
    app.set_clip_depth_plane(
        &pid,
        "clip_fg",
        Some(ClipDepthPlaneSpec::foreground(1.6)),
        "gui",
    )
    .unwrap();
    let front_confetti = make_particle_layer(
        "p_front_s2",
        ParticleLayerDepth::Front,
        ParticleKind::Confetti,
        0,
        2_000,
        "#FF44CC",
        1.0,
        40,
        vec![],
    );
    app.upsert_particle_layer(&pid, front_confetti.clone(), "gui")
        .unwrap();
    let seq_coexist = app.get_timeline(&pid).unwrap();
    let coexist_spec = VideoExportSpec {
        output_path: dir.join("s2_coexist.mp4").to_string_lossy().to_string(),
        width: W,
        height: H,
        fps: FPS,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let coexist_outcome = app
        .export_video_with_encoding(&pid, &coexist_spec, &social_encoding())
        .unwrap();
    let coexist_inputs = collect_input_paths(&coexist_outcome.ffmpeg_args);
    assert!(
        !coexist_inputs
            .iter()
            .any(|p| p.ends_with("particles_behind.rgba"))
            && coexist_inputs
                .iter()
                .any(|p| p.ends_with("particles_front.rgba"))
            && coexist_inputs
                .iter()
                .any(|p| p.ends_with("depth_camera.rgba")),
        "expected integrated behind + separate front/depth FIFOs, got {coexist_inputs:?}"
    );
    assert_loudnorm_matches_pcm_input_index(&coexist_outcome.ffmpeg_args);
    let coexist_preview = render_at(500);
    let coexist_mp4 = extract_mp4_frame_at_index(
        Path::new(&coexist_spec.output_path),
        4,
        &dir.join("s2_coexist_mp4.png"),
    );
    let (psnr_c, ssim_c) = compute_psnr_and_ssim(&coexist_preview, &coexist_mp4);
    assert!(
        psnr_c >= 30.0 && ssim_c >= 0.96,
        "S2 coexist failed: PSNR={psnr_c:.2} SSIM={ssim_c:.4}"
    );
    let mut front_off = front_confetti;
    front_off.enabled = false;
    app.upsert_particle_layer(&pid, front_off, "gui").unwrap();
    let _ = seq_coexist;

    // High #1 回帰確認: 背景 (track_order == 0) の opacity == 0 で早期 continue しても背面粒子が消えず、人物遮蔽も保たれる
    let mut bg_clip_hidden = make_still_clip("clip_bg", &bg, 0, 2_000);
    bg_clip_hidden.transform.opacity = 0.0;
    app.update_clip_transform(&pid, "v1", "clip_bg", bg_clip_hidden.transform, "gui")
        .unwrap();
    let hidden_bg_preview = render_at(500);
    let hidden_bg_spec = VideoExportSpec {
        output_path: dir.join("s2_hidden_bg.mp4").to_string_lossy().to_string(),
        width: W,
        height: H,
        fps: FPS,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    app.export_video_with_encoding(&pid, &hidden_bg_spec, &social_encoding())
        .unwrap();
    let hidden_bg_mp4 = extract_mp4_frame_at_index(
        Path::new(&hidden_bg_spec.output_path),
        4,
        &dir.join("s2_hidden_bg_mp4.png"),
    );
    let dark_canvas = RgbaImage::from_pixel(W, H, Rgba([20, 21, 24, 255]));
    let hidden_bg_diff_preview =
        region_diff_pixels(&dark_canvas, &hidden_bg_preview, 200, 10, 315, 170)
            + region_diff_pixels(&dark_canvas, &hidden_bg_preview, 4, 10, 82, 170);
    let hidden_bg_diff_mp4 = region_diff_pixels(&dark_canvas, &hidden_bg_mp4, 200, 10, 315, 170)
        + region_diff_pixels(&dark_canvas, &hidden_bg_mp4, 4, 10, 82, 170);
    assert!(
        hidden_bg_diff_preview > 20 && hidden_bg_diff_mp4 > 20,
        "behind particles vanished when track 0 opacity=0: preview={hidden_bg_diff_preview} mp4={hidden_bg_diff_mp4}"
    );
    let (psnr_h, ssim_h) = compute_psnr_and_ssim(&hidden_bg_preview, &hidden_bg_mp4);
    assert!(
        psnr_h >= 30.0 && ssim_h >= 0.96,
        "hidden bg parity failed: PSNR={psnr_h:.2} SSIM={ssim_h:.4}"
    );

    // High #2 回帰確認: 全奥行きクリップ終了後（planes.is_empty() 時刻: 2500ms / f20）も背面粒子が書き出しで消えない
    let extended_behind = make_particle_layer(
        "p_behind_semi",
        ParticleLayerDepth::Behind,
        ParticleKind::Confetti,
        0,
        3_000,
        "#FFEE00",
        0.7,
        260,
        vec![],
    );
    app.upsert_particle_layer(&pid, extended_behind, "gui")
        .unwrap();
    let tail_preview = render_at(2_500);
    let tail_spec = VideoExportSpec {
        output_path: dir.join("s2_tail.mp4").to_string_lossy().to_string(),
        width: W,
        height: H,
        fps: FPS,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    app.export_video_with_encoding(&pid, &tail_spec, &social_encoding())
        .unwrap();
    let tail_mp4 = extract_mp4_frame_at_index(
        Path::new(&tail_spec.output_path),
        20,
        &dir.join("s2_tail_mp4.png"),
    );
    let tail_diff_preview = total_diff_pixels(&dark_canvas, &tail_preview);
    let tail_diff_mp4 = total_diff_pixels(&dark_canvas, &tail_mp4);
    assert!(
        tail_diff_preview > 20 && tail_diff_mp4 > 20,
        "behind particles vanished after depth clip ended: preview={tail_diff_preview} mp4={tail_diff_mp4}"
    );
    let (psnr_t, ssim_t) = compute_psnr_and_ssim(&tail_preview, &tail_mp4);
    assert!(
        psnr_t >= 30.0 && ssim_t >= 0.96,
        "tail behind parity failed: PSNR={psnr_t:.2} SSIM={ssim_t:.4}"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn scenario_3_preview_cache_slicing_preserves_depth_camera_and_particles() {
    let (dir, app, pid, bg, subj, fg, _wav) = setup_base_app("s3");

    app.add_timeline_clip(
        &pid,
        "v1",
        make_still_clip("clip_bg", &bg, 0, 4_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .unwrap();
    app.add_timeline_clip(
        &pid,
        "v2",
        make_still_clip("clip_subj", &subj, 0, 4_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .unwrap();
    app.add_timeline_clip(
        &pid,
        "v3",
        make_still_clip("clip_fg", &fg, 0, 4_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .unwrap();
    app.set_clip_depth_plane(
        &pid,
        "clip_bg",
        Some(ClipDepthPlaneSpec::background(-3.0)),
        "gui",
    )
    .unwrap();
    app.set_clip_depth_plane(
        &pid,
        "clip_subj",
        Some(ClipDepthPlaneSpec::subject()),
        "gui",
    )
    .unwrap();
    app.set_clip_depth_plane(
        &pid,
        "clip_fg",
        Some(ClipDepthPlaneSpec::foreground(1.5)),
        "gui",
    )
    .unwrap();

    // --- 3a: origin_ms > 0（粒子・描き進む線なし、EaseInOut + Hold + focus_target_clip_id） ---
    let cam = DepthCameraSpec {
        enabled: true,
        camera_position: [0.0, 0.0, 5.0],
        camera_target: [0.0, 0.0, 0.0],
        camera_fov_y_deg: 45.0,
        camera_roll_deg: 0.0,
        dof_enabled: true,
        dof_focus_distance: 1.5, // わざとダミー値
        dof_focus_range: 0.6,
        dof_blur_radius: 8.0,
        dof_focus_mode: DepthFocusMode::Manual,
        dof_focus_target_clip_id: None,
        camera_keyframes: vec![
            DepthCameraKeyframe {
                time_ms: 0,
                position: [-1.0, 0.0, 5.0],
                target: [-1.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::EaseInOut,
            },
            DepthCameraKeyframe {
                time_ms: 2_000,
                position: [1.0, 0.0, 5.0],
                target: [1.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Hold,
            },
            DepthCameraKeyframe {
                time_ms: 3_000,
                // Hold の検出力確保: 2000ms と異なる座標へ置き、Linear 崩れ時に確実に差が出るようにする
                position: [-0.6, 0.0, 5.0],
                target: [-0.6, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
            DepthCameraKeyframe {
                time_ms: 4_000,
                position: [0.0, 0.0, 3.8],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
        ],
        focus_keyframes: vec![
            DepthFocusKeyframe {
                time_ms: 0,
                focus_distance: 1.5,
                focus_range: 0.6,
                blur_radius: 8.0,
                focus_target_clip_id: Some("clip_subj".to_string()),
                easing: EasingKind::EaseInOut,
            },
            DepthFocusKeyframe {
                time_ms: 4_000,
                focus_distance: 1.5,
                focus_range: 0.6,
                blur_radius: 8.0,
                focus_target_clip_id: Some("clip_bg".to_string()),
                easing: EasingKind::EaseInOut,
            },
        ],
        eval_time_offset_ms: 0,
    };
    app.set_depth_camera(&pid, Some(cam.clone()), "gui")
        .unwrap();
    let seq = app.get_timeline(&pid).unwrap();

    for (seg_start, seg_end, probes) in [
        (
            1_500u32,
            3_500u32,
            vec![1_500u32, 1_750, 2_000, 2_500, 3_000, 3_250],
        ),
        (2_500u32, 4_000u32, vec![2_500u32, 2_875, 3_000, 3_500]),
    ] {
        let sliced = slice_sequence_for_preview_segment(&seq, seg_start, seg_end);
        assert_eq!(
            sliced.local_range_start_ms, 0,
            "expected pure origin_ms = {seg_start}"
        );
        let sliced_cam = sliced
            .sequence
            .depth_camera
            .as_ref()
            .expect("sliced depth camera");
        assert_eq!(sliced_cam.eval_time_offset_ms, seg_start);

        for global_ms in probes {
            let local_ms = global_ms - seg_start;
            let full_pose = cam.evaluate_camera_pose_at_ms(f64::from(global_ms));
            let slice_pose = sliced_cam.evaluate_camera_pose_at_ms(f64::from(local_ms));
            assert!((full_pose.position[0] - slice_pose.position[0]).abs() < 1e-6);
            assert!((full_pose.position[2] - slice_pose.position[2]).abs() < 1e-6);

            let depths = compute_plane_depths_at_pose(full_pose, &seq.clip_depth_planes, W, H);
            let full_eval = cam.evaluate_at_ms(f64::from(global_ms), &depths);
            let slice_eval = sliced_cam.evaluate_at_ms(f64::from(local_ms), &depths);
            assert!(
                (full_eval.focus_distance - slice_eval.focus_distance).abs() < 1e-6
                    && full_eval.focus_distance > 4.0,
                "focus_target_clip_id drifted at global={global_ms}: full={} slice={}",
                full_eval.focus_distance,
                slice_eval.focus_distance
            );
        }
    }

    // FollowClip モード（focus_keyframes 空）も origin_ms > 0 でスライス側自身の姿勢から動的追従を維持する
    let follow_cam = DepthCameraSpec {
        dof_focus_mode: DepthFocusMode::FollowClip,
        dof_focus_target_clip_id: Some("clip_bg".to_string()),
        dof_focus_distance: 1.5,
        focus_keyframes: Vec::new(),
        ..cam.clone()
    };
    let follow_sliced = follow_cam.slice_for_window(2_500, 4_000);
    let pose_3500 = follow_cam.evaluate_camera_pose_at_ms(3_500.0);
    let slice_pose_3500 = follow_sliced.evaluate_camera_pose_at_ms(1_000.0);
    assert!((pose_3500.position[0] - slice_pose_3500.position[0]).abs() < 1e-6);
    assert!((pose_3500.position[2] - slice_pose_3500.position[2]).abs() < 1e-6);
    let depths_3500 = compute_plane_depths_at_pose(pose_3500, &seq.clip_depth_planes, W, H);
    let slice_depths_3500 =
        compute_plane_depths_at_pose(slice_pose_3500, &seq.clip_depth_planes, W, H);
    let full_follow_focus = follow_cam
        .evaluate_at_ms(3_500.0, &depths_3500)
        .focus_distance;
    let slice_follow_focus = follow_sliced
        .evaluate_at_ms(1_000.0, &slice_depths_3500)
        .focus_distance;
    assert!(
        (full_follow_focus - slice_follow_focus).abs() < 1e-6 && full_follow_focus > 4.0,
        "FollowClip diverged: full={full_follow_focus} slice={slice_follow_focus}"
    );

    // 実キャッシュ MP4（[2000, 4000)）vs 確認再生 PNG（3500ms = 局所 f12）一致＋前後フレーム比較＋ハッシュ無効化再描画
    let cache_mgr = PreviewCacheManager::new(dir.join("cache_3a"));
    let plan_before = cache_mgr
        .render_all_dirty_blocking(&seq, PreviewCacheScale::Full, Some("#141518"), 0)
        .unwrap();
    let seg1_hash_before = plan_before.segments[1].hash.clone();
    let seg1_mp4 = cache_mgr
        .resolve_segment_file(&pid, &seg1_hash_before)
        .unwrap();
    let preview_3375 = decode_png(
        &app.render_timeline_frame(&pid, 3_375, Some(W))
            .unwrap()
            .bytes,
    );
    let preview_3500 = decode_png(
        &app.render_timeline_frame(&pid, 3_500, Some(W))
            .unwrap()
            .bytes,
    );
    let preview_3625 = decode_png(
        &app.render_timeline_frame(&pid, 3_625, Some(W))
            .unwrap()
            .bytes,
    );
    let cached_3500 = extract_mp4_frame_at_index(&seg1_mp4, 12, &dir.join("s3a_cached_3500.png"));
    let (psnr, ssim) = compute_psnr_and_ssim(&preview_3500, &cached_3500);
    let (psnr_prev_3a, _) = compute_psnr_and_ssim(&preview_3375, &cached_3500);
    let (psnr_next_3a, _) = compute_psnr_and_ssim(&preview_3625, &cached_3500);
    println!(
        "S3a cache@3500ms: PSNR={psnr:.2}dB SSIM={ssim:.4} (prev={psnr_prev_3a:.2}dB next={psnr_next_3a:.2}dB)"
    );
    assert!(
        psnr >= 28.0 && ssim >= 0.96,
        "S3a cache parity failed: PSNR={psnr:.2} SSIM={ssim:.4}"
    );
    assert!(
        psnr > psnr_prev_3a + 5.0 && psnr > psnr_next_3a + 5.0,
        "S3a cache frame misaligned: self={psnr:.2} prev={psnr_prev_3a:.2} next={psnr_next_3a:.2}"
    );

    // カメラ位置変更でセグメントハッシュが更新され既存ディレクトリ上に再描画される
    let mut moved_cam = cam.clone();
    moved_cam.camera_keyframes[3].position[0] = -0.8;
    app.set_depth_camera(&pid, Some(moved_cam), "gui").unwrap();
    let seq_moved = app.get_timeline(&pid).unwrap();
    let plan_after = cache_mgr
        .render_all_dirty_blocking(&seq_moved, PreviewCacheScale::Full, Some("#141518"), 0)
        .unwrap();
    assert_ne!(seg1_hash_before, plan_after.segments[1].hash);
    assert!(cache_mgr
        .resolve_segment_file(&pid, &plan_after.segments[1].hash)
        .is_some());

    // --- 3b: 0 < origin_ms < seg_start_ms（粒子 + 描き進む線 + 多層カメラ同時切り出し） ---
    app.set_depth_camera(&pid, Some(cam.clone()), "gui")
        .unwrap();
    let p_layer = make_particle_layer(
        "p_3b",
        ParticleLayerDepth::Front,
        ParticleKind::Confetti,
        1_000,
        3_000,
        "#FF44CC",
        1.0,
        40,
        vec![ParticleDensityOverride {
            id: "ov_late".to_string(),
            start_ms: 2_000,
            end_ms: 4_000,
            density: 110,
        }],
    );
    app.upsert_particle_layer(&pid, p_layer.clone(), "gui")
        .unwrap();
    app.upsert_trim_path(&pid, make_trim_path("tp_3b", true, 1_000, 3_000), "gui")
        .unwrap();
    let seq_3b = app.get_timeline(&pid).unwrap();
    let sliced_3b = slice_sequence_for_preview_segment(&seq_3b, 2_000, 4_000);
    assert_eq!(
        sliced_3b.local_range_start_ms, 1_000,
        "expected origin_ms = 1000"
    );

    // 3000ms（全体フレーム 24 / 局所フレーム 16）で粒子・密度変更・カメラ評価すべて一致
    let full_particles = evaluate_particle_layer_at_frame(&p_layer, 24, FPS, W, H, 1.0);
    let sliced_particles = evaluate_particle_layer_at_frame(
        &sliced_3b.sequence.particle_layers[0],
        16,
        FPS,
        W,
        H,
        1.0,
    );
    assert_eq!(full_particles.len(), 110);
    assert_eq!(full_particles, sliced_particles);

    let sliced_cam_3b = sliced_3b.sequence.depth_camera.as_ref().unwrap();
    assert_eq!(sliced_cam_3b.eval_time_offset_ms, 1_000);
    // 3500ms（全体）vs 2500ms（局所）: position[0] / position[2] / focus_distance がオフセット無し時と確実に異なる点で確認
    let full_pose_3500 = cam.evaluate_camera_pose_at_ms(3_500.0);
    let sliced_pose_3500 = sliced_cam_3b.evaluate_camera_pose_at_ms(2_500.0);
    let unshifted_pose_2500 = cam.evaluate_camera_pose_at_ms(2_500.0);
    assert!(
        (full_pose_3500.position[0] - unshifted_pose_2500.position[0]).abs() > 0.5,
        "test probe must distinguish shifted vs unshifted pose"
    );
    assert!((full_pose_3500.position[0] - sliced_pose_3500.position[0]).abs() < 1e-6);
    assert!((full_pose_3500.position[2] - sliced_pose_3500.position[2]).abs() < 1e-6);
    let full_depths_3500 =
        compute_plane_depths_at_pose(full_pose_3500, &seq_3b.clip_depth_planes, W, H);
    let sliced_depths_3500 =
        compute_plane_depths_at_pose(sliced_pose_3500, &seq_3b.clip_depth_planes, W, H);
    assert!(
        (cam.evaluate_at_ms(3_500.0, &full_depths_3500)
            .focus_distance
            - sliced_cam_3b
                .evaluate_at_ms(2_500.0, &sliced_depths_3500)
                .focus_distance)
            .abs()
            < 1e-6
    );

    let cache_3b = PreviewCacheManager::new(dir.join("cache_3b"));
    let plan_3b = cache_3b
        .render_all_dirty_blocking(&seq_3b, PreviewCacheScale::Full, Some("#141518"), 0)
        .unwrap();
    let seg1_3b = cache_3b
        .resolve_segment_file(&pid, &plan_3b.segments[1].hash)
        .unwrap();
    let preview_2875 = decode_png(
        &app.render_timeline_frame(&pid, 2_875, Some(W))
            .unwrap()
            .bytes,
    );
    let preview_3000 = decode_png(
        &app.render_timeline_frame(&pid, 3_000, Some(W))
            .unwrap()
            .bytes,
    );
    let preview_3125 = decode_png(
        &app.render_timeline_frame(&pid, 3_125, Some(W))
            .unwrap()
            .bytes,
    );
    let cached_3000 = extract_mp4_frame_at_index(&seg1_3b, 8, &dir.join("s3b_cached_3000.png"));
    let (psnr_3b, ssim_3b) = compute_psnr_and_ssim(&preview_3000, &cached_3000);
    let (psnr_prev, _) = compute_psnr_and_ssim(&preview_2875, &cached_3000);
    let (psnr_next, _) = compute_psnr_and_ssim(&preview_3125, &cached_3000);
    println!(
        "S3b cache@3000ms: PSNR={psnr_3b:.2}dB SSIM={ssim_3b:.4} (prev={psnr_prev:.2}dB next={psnr_next:.2}dB)"
    );
    // プレビューキャッシュは高速再生向けの crf=24 / ultrafast / yuv420p 圧縮のため、
    // 高彩度粒子＋細線の組み合わせでも SSIM>=0.96 かつ PSNR>=28dB と、前後フレームより明確に高一致で検証する。
    assert!(
        psnr_3b >= 28.0 && ssim_3b >= 0.96,
        "S3b cache parity failed: PSNR={psnr_3b:.2} SSIM={ssim_3b:.4}"
    );
    assert!(
        psnr_3b > psnr_prev + 5.0 && psnr_3b > psnr_next + 5.0,
        "S3b cache frame misaligned: self={psnr_3b:.2} prev={psnr_prev:.2} next={psnr_next:.2}"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn scenario_4_inactive_trim_path_does_not_shift_audio_input_idx() {
    let (dir, app, pid, bg, _subj, _fg, wav) = setup_base_app("s4");
    app.add_timeline_clip(
        &pid,
        "v1",
        make_still_clip("clip_bg", &bg, 0, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .unwrap();
    app.add_timeline_clip(
        &pid,
        "a_ambient",
        make_audio_clip("clip_a", &wav, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .unwrap();

    let seq = app.get_timeline(&pid).unwrap();
    let mp4_path = dir.join("s4_inactive_tp.mp4");
    let spec = VideoExportSpec {
        output_path: mp4_path.to_string_lossy().to_string(),
        width: W,
        height: H,
        fps: FPS,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let mut plan = TimelineRenderPlan::from_sequence(&seq, &spec).unwrap();
    // 有効な線 0 本・無効な線 1 本のみを直接保持させた状態（修正前は audio_input_idx が +1 ずれて失敗する経路）
    plan.trim_paths
        .push(make_trim_path("tp_disabled", false, 0, 2_000));

    let resolved_encoding = social_encoding().resolve(FPS, None);
    let decoder = FfmpegAudioClipDecoder::new();
    let outcome = FfmpegVideoExporter
        .export_video_encoded_with_decoder(&plan, &resolved_encoding, &decoder)
        .expect("export with inactive trim path must succeed without audio_input_idx shift");

    assert!(outcome.executed_ffmpeg && mp4_path.is_file());
    assert_loudnorm_matches_pcm_input_index(&outcome.ffmpeg_args);
    assert_eq!(
        outcome.encoding.unwrap().loudness.status,
        LoudnessStatus::Normalized
    );

    let _ = fs::remove_dir_all(&dir);
}
