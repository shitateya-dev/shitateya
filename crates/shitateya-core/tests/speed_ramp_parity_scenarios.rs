use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use image::RgbaImage;
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::adapters::FfmpegVideoExporter;
use shitateya_core::features::timeline::domain::{
    map_clip_output_to_source_ms, speed_ramp_segments_for_output, AudioMixPreset,
    ClipColorAdjustment, ClipPlacementMode, ClipTransform, SpeedKeyframe, SpeedRampSpec,
    TimelineClip, VideoExportSpec,
};

static DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempRampDir {
    root: PathBuf,
}

impl TempRampDir {
    fn new(label: &str) -> Self {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_speed_ramp_parity_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp scenario directory must be created");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempRampDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn make_clip(
    id: &str,
    name: &str,
    source_path: &Path,
    start_ms: u32,
    duration_ms: u32,
    source_in_ms: u32,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: source_path.to_string_lossy().to_string(),
        start_ms,
        duration_ms,
        source_in_ms,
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

/// Generates a deterministic synthetic video where background hue smoothly rotates and a
/// bright vertical bar sweeps across the frame so every timestamp is visually distinct,
/// accompanied by a continuous 440Hz stereo tone.
fn generate_color_bar_video(path: &Path, width: u32, height: u32, fps: u32, duration_sec: f64) {
    let bar_w = (width / 12).max(16);
    let bar_h = height.saturating_sub(32).max(32);
    let fc = format!(
        "color=c=#3060c0:s={width}x{height}:r={fps}:d={duration_sec:.3},hue=h=45*t[bg];\
         color=c=#f0f0f0:s={bar_w}x{bar_h}:r={fps}:d={duration_sec:.3}[bar];\
         [bg][bar]overlay=x='trunc((W-w)*t/{duration_sec:.3})':y=16[v];\
         sine=frequency=440:sample_rate=48000:duration={duration_sec:.3},volume=0.45,aformat=channel_layouts=stereo[a]"
    );
    let output = Command::new("ffmpeg")
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-filter_complex",
            &fc,
            "-map",
            "[v]",
            "-map",
            "[a]",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-shortest",
            path.to_str().expect("utf8 path"),
        ])
        .output()
        .expect("ffmpeg fixture generator must execute");
    assert!(
        output.status.success(),
        "ffmpeg fixture generation failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn probe_stream_durations_sec(path: &Path) -> (f64, f64) {
    let output = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,duration",
            "-of",
            "csv=p=0",
            path.to_str().expect("utf8 path"),
        ])
        .output()
        .expect("ffprobe must execute");
    assert!(
        output.status.success(),
        "ffprobe failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut video_dur = None;
    let mut audio_dur = None;
    for line in stdout.lines() {
        let mut parts = line.trim().split(',');
        let kind = parts.next().unwrap_or_default().trim();
        let dur_str = parts.next().unwrap_or_default().trim();
        if let Ok(dur) = dur_str.parse::<f64>() {
            match kind {
                "video" => video_dur = Some(dur),
                "audio" => audio_dur = Some(dur),
                _ => {}
            }
        }
    }
    (
        video_dur.expect("video stream duration must be present"),
        audio_dur.expect("audio stream duration must be present"),
    )
}

fn detect_black_intervals(video_path: &Path) -> Vec<String> {
    let output = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-nostats",
            "-i",
            video_path.to_str().expect("utf8 path"),
            "-vf",
            "blackdetect=d=0.05:pix_th=0.10",
            "-an",
            "-f",
            "null",
            "-",
        ])
        .output()
        .expect("ffmpeg blackdetect must run");
    assert!(
        output.status.success(),
        "blackdetect failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stderr)
        .lines()
        .filter(|line| line.contains("black_start:"))
        .map(str::to_string)
        .collect()
}

fn detect_silence_intervals_in_window(
    media_path: &Path,
    start_sec: f64,
    end_sec: f64,
) -> Vec<String> {
    let output = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-nostats",
            "-i",
            media_path.to_str().expect("utf8 path"),
            "-vn",
            "-af",
            &format!(
                "atrim=start={start_sec:.3}:end={end_sec:.3},asetpts=PTS-STARTPTS,silencedetect=noise=-40dB:d=0.05"
            ),
            "-f",
            "null",
            "-",
        ])
        .output()
        .expect("ffmpeg silencedetect must run");
    assert!(
        output.status.success(),
        "silencedetect failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stderr)
        .lines()
        .filter(|line| line.contains("silence_start:"))
        .map(str::to_string)
        .collect()
}

fn extract_export_frame_rgba(video_path: &Path, time_ms: u32) -> RgbaImage {
    let sec = f64::from(time_ms) / 1_000.0;
    let output = Command::new("ffmpeg")
        .args([
            "-v",
            "error",
            "-ss",
            &format!("{sec:.3}"),
            "-i",
            video_path.to_str().expect("utf8 path"),
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .expect("ffmpeg frame extraction must execute");
    assert!(
        output.status.success() && !output.stdout.is_empty(),
        "ffmpeg frame extraction failed at {time_ms}ms: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    image::load_from_memory(&output.stdout)
        .expect("extracted PNG must decode")
        .to_rgba8()
}

fn compute_rgb_psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(
        a.dimensions(),
        b.dimensions(),
        "frame dimensions must match"
    );
    let mut sum_sq = 0.0_f64;
    let count = f64::from(a.width()) * f64::from(a.height()) * 3.0;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let diff = f64::from(pa[ch]) - f64::from(pb[ch]);
            sum_sq += diff * diff;
        }
    }
    let mse = sum_sq / count.max(1.0);
    if mse <= 1e-12 {
        return 99.0;
    }
    10.0 * ((255.0 * 255.0) / mse).log10()
}

#[test]
fn scenario_speed_ramp_clip_has_zero_blackout_zero_silence_tail_and_preview_export_parity() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let dir = TempRampDir::new("single_clip_4s");
    let src_video = dir.path("color_bar_8s.mp4");
    let out_mp4 = dir.path("speed_ramp_4s.mp4");
    generate_color_bar_video(&src_video, 320, 180, 30, 8.0);

    let app = ShitateyaApp::new();
    let project_id = app
        .create_project(
            "Speed Ramp Parity".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "cli",
        )
        .expect("project init")
        .document
        .id;

    let clip = make_clip("clip_v1", "Ramped Shot", &src_video, 0, 4_000, 0);
    app.add_timeline_clip(
        &project_id,
        "v1",
        clip.clone(),
        ClipPlacementMode::Append,
        "cli",
    )
    .expect("add video clip");

    // Issue #262 repro 1: 0ms: 0.5x -> 2000ms: 2.0x -> 4000ms: 0.5x (steps_per_span=4)
    let ramp = SpeedRampSpec::from_keyframes(
        "clip_v1",
        &[
            SpeedKeyframe {
                time_ms: 0,
                speed: 0.5,
            },
            SpeedKeyframe {
                time_ms: 2_000,
                speed: 2.0,
            },
            SpeedKeyframe {
                time_ms: 4_000,
                speed: 0.5,
            },
        ],
        4,
    )
    .expect("build speed ramp");

    // Verify pure domain SSOT covers [0, 4000] gap-free and integrates to 5000ms source
    let resolved =
        speed_ramp_segments_for_output(clip.duration_ms, clip.effective_speed(), Some(&ramp));
    assert_eq!(resolved.len(), 8);
    assert_eq!(resolved.first().unwrap().out_start_ms, 0);
    assert_eq!(resolved.last().unwrap().out_end_ms, 4_000);
    assert!((resolved.last().unwrap().src_end_sec - 5.0).abs() < 1e-6);
    assert_eq!(map_clip_output_to_source_ms(&clip, Some(&ramp), 500), 344);
    assert_eq!(
        map_clip_output_to_source_ms(&clip, Some(&ramp), 1_500),
        1_594
    );
    assert_eq!(
        map_clip_output_to_source_ms(&clip, Some(&ramp), 2_500),
        3_406
    );
    assert_eq!(
        map_clip_output_to_source_ms(&clip, Some(&ramp), 3_500),
        4_656
    );

    app.set_clip_speed_ramp(&project_id, ramp, "cli")
        .expect("attach speed ramp");

    let export_spec = VideoExportSpec {
        output_path: out_mp4.to_string_lossy().to_string(),
        width: 320,
        height: 180,
        fps: 30,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let outcome = app
        .export_video(&project_id, &export_spec)
        .expect("export video");
    assert!(outcome.executed_ffmpeg);
    assert!(out_mp4.is_file());

    // 1. Video & audio durations must both match 4.0s with < 50ms A/V delta
    let (v_dur, a_dur) = probe_stream_durations_sec(&out_mp4);
    assert!(
        (v_dur - 4.0).abs() < 0.08,
        "Video duration must be ~4.0s, got {v_dur:.4}s"
    );
    assert!(
        (a_dur - 4.0).abs() < 0.08,
        "Audio duration must be ~4.0s, got {a_dur:.4}s"
    );
    assert!(
        (v_dur - a_dur).abs() < 0.05,
        "Video ({v_dur:.4}s) and audio ({a_dur:.4}s) must stay in sync (<50ms delta)"
    );

    // 2. Zero black frames across [0.0s, 4.0s]
    let blacks = detect_black_intervals(&out_mp4);
    assert!(
        blacks.is_empty(),
        "Speed-ramped export must have ZERO black frames, got:\n{}",
        blacks.join("\n")
    );

    // 3. Zero unexpected silence tail across [0.0s, 3.9s]
    let silences = detect_silence_intervals_in_window(&out_mp4, 0.0, 3.9);
    assert!(
        silences.is_empty(),
        "Speed-ramped export must have ZERO unexpected silence across [0.0s, 3.9s], got:\n{}",
        silences.join("\n")
    );

    // 4. Preview still vs exported MP4 frame parity at 500ms, 1500ms, 2500ms, 3500ms
    for time_ms in [500_u32, 1_500, 2_500, 3_500] {
        let preview = app
            .render_timeline_frame(&project_id, time_ms, None)
            .expect("render preview frame");
        let preview_img = image::load_from_memory(&preview.bytes)
            .expect("decode preview PNG")
            .to_rgba8();
        let export_img = extract_export_frame_rgba(&out_mp4, time_ms);
        let psnr = compute_rgb_psnr_db(&preview_img, &export_img);
        assert!(
            psnr >= 26.0,
            "Preview vs export PSNR at t={time_ms}ms must be >= 26 dB, got {psnr:.2} dB"
        );
    }
}

#[test]
fn scenario_mid_timeline_speed_ramp_with_source_in_and_short_source_tail_hold_match_preview() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let dir = TempRampDir::new("mid_timeline_and_eof");
    let src_long = dir.path("color_bar_8s.mp4");
    let src_short = dir.path("color_bar_3s.mp4");
    generate_color_bar_video(&src_long, 320, 180, 30, 8.0);
    generate_color_bar_video(&src_short, 320, 180, 30, 3.0);

    // Part A: Issue #262 repro 2 — 3,000ms clip placed mid-timeline [3000..6000ms] with source_in=500ms
    let app = ShitateyaApp::new();
    let proj_mid = app
        .create_project(
            "Mid Timeline Ramp".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "cli",
        )
        .expect("project init")
        .document
        .id;

    app.add_timeline_clip(
        &proj_mid,
        "v1",
        make_clip("intro", "Intro", &src_long, 0, 3_000, 0),
        ClipPlacementMode::Append,
        "cli",
    )
    .expect("intro");
    app.add_timeline_clip(
        &proj_mid,
        "v1",
        make_clip("mid_ramp", "Mid Ramp", &src_long, 3_000, 3_000, 500),
        ClipPlacementMode::Append,
        "cli",
    )
    .expect("mid_ramp");

    let mid_ramp = SpeedRampSpec::from_keyframes(
        "mid_ramp",
        &[
            SpeedKeyframe {
                time_ms: 0,
                speed: 0.5,
            },
            SpeedKeyframe {
                time_ms: 1_500,
                speed: 2.0,
            },
            SpeedKeyframe {
                time_ms: 3_000,
                speed: 1.0,
            },
        ],
        4,
    )
    .expect("mid ramp");
    app.set_clip_speed_ramp(&proj_mid, mid_ramp, "cli")
        .expect("set mid ramp");

    let mid_out = dir.path("mid_out.mp4");
    app.export_video(
        &proj_mid,
        &VideoExportSpec {
            output_path: mid_out.to_string_lossy().to_string(),
            width: 320,
            height: 180,
            fps: 30,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        },
    )
    .expect("export mid timeline");

    let blacks_mid = detect_black_intervals(&mid_out);
    assert!(
        blacks_mid.is_empty(),
        "Mid-timeline speed-ramped reel must have zero black frames, got:\n{}",
        blacks_mid.join("\n")
    );
    let silences_mid = detect_silence_intervals_in_window(&mid_out, 3.0, 5.9);
    assert!(
        silences_mid.is_empty(),
        "Mid-timeline speed-ramped clip must have zero silence tail, got:\n{}",
        silences_mid.join("\n")
    );
    for time_ms in [3_500_u32, 4_500, 5_400, 5_800] {
        let preview = app
            .render_timeline_frame(&proj_mid, time_ms, None)
            .expect("render mid preview");
        let preview_img = image::load_from_memory(&preview.bytes)
            .expect("decode preview PNG")
            .to_rgba8();
        let export_img = extract_export_frame_rgba(&mid_out, time_ms);
        let psnr = compute_rgb_psnr_db(&preview_img, &export_img);
        assert!(
            psnr >= 26.0,
            "Mid-timeline preview vs export PSNR at t={time_ms}ms must be >= 26 dB, got {psnr:.2} dB"
        );
    }

    // Part B: Short 3.0s source on a 4,000ms clip consuming 5.0s of source -> holds last frame cleanly (NO black!)
    let proj_eof = app
        .create_project(
            "Short Source Hold".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "cli",
        )
        .expect("eof project")
        .document
        .id;
    app.add_timeline_clip(
        &proj_eof,
        "v1",
        make_clip("short_clip", "Short Clip", &src_short, 0, 4_000, 0),
        ClipPlacementMode::Append,
        "cli",
    )
    .expect("add short clip");
    let eof_ramp = SpeedRampSpec::from_keyframes(
        "short_clip",
        &[
            SpeedKeyframe {
                time_ms: 0,
                speed: 0.5,
            },
            SpeedKeyframe {
                time_ms: 2_000,
                speed: 2.0,
            },
            SpeedKeyframe {
                time_ms: 4_000,
                speed: 0.5,
            },
        ],
        4,
    )
    .expect("eof ramp");
    app.set_clip_speed_ramp(&proj_eof, eof_ramp, "cli")
        .expect("set eof ramp");

    let eof_out = dir.path("eof_out.mp4");
    app.export_video(
        &proj_eof,
        &VideoExportSpec {
            output_path: eof_out.to_string_lossy().to_string(),
            width: 320,
            height: 180,
            fps: 30,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        },
    )
    .expect("export short-source ramp");

    let blacks_eof = detect_black_intervals(&eof_out);
    assert!(
        blacks_eof.is_empty(),
        "Short-source speed-ramped clip must hold last valid frame instead of blacking out, got:\n{}",
        blacks_eof.join("\n")
    );
    let preview_eof = app
        .render_timeline_frame(&proj_eof, 3_500, None)
        .expect("render eof tail preview");
    let preview_eof_img = image::load_from_memory(&preview_eof.bytes)
        .expect("decode preview PNG")
        .to_rgba8();
    let export_eof_img = extract_export_frame_rgba(&eof_out, 3_500);
    let eof_psnr = compute_rgb_psnr_db(&preview_eof_img, &export_eof_img);
    assert!(
        eof_psnr >= 26.0,
        "Short-source tail-hold preview vs export PSNR at 3500ms must be >= 26 dB, got {eof_psnr:.2} dB"
    );
}
