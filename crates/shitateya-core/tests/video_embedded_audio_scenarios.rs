//! 利用者シナリオ: 動画クリップ内の声や現場の音を確認再生と書き出しの両方へ自動で残す（Issue #83）
//!
//! 映像トラック（`v1` 等）へ動画クリップを置くだけで、J/L カット（`AudioSplitEdit`）を
//! 付けなくても動画内の音が統一 Rust 音声エンジン（確認再生＋書き出し）へ自動反映されること、
//! クリップ単位の消音・音量調整・フェード・速度・トラック操作、`FullMix`/`VoiceOnly`/`MusicOnly`
//! 切替、音声ストリームを持たない無音動画の安全なスキップを、実 FFmpeg 書き出しと実測で検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::application::flows::TrackStatePatch;
use shitateya_core::features::timeline::domain::{
    decode_audio_chunk_binary, encode_audio_chunk_binary, AudioMixPreset, ClipColorAdjustment,
    ClipPlacementMode, ClipTransform, EffectKind, EffectSpec, ExportQuality, TimelineClip,
    VideoEncodingSettings, VideoExportSpec, AUDIO_CHANNELS, AUDIO_SAMPLE_RATE,
    DEFAULT_PREVIEW_CHUNK_FRAMES,
};

const RED: [u8; 3] = [255, 0, 0];
const VIDEO_TONE_HZ: u32 = 440;
const BGM_TONE_HZ: u32 = 220;

static DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_video_embedded_audio_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("scratch dir");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn ffmpeg_and_ffprobe_available() -> bool {
    let ffmpeg_ok = Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success());
    let ffprobe_ok = Command::new("ffprobe")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success());
    ffmpeg_ok && ffprobe_ok
}

fn run_ffmpeg(args: &[&str]) {
    let out = Command::new("ffmpeg")
        .args(["-y", "-hide_banner", "-loglevel", "error"])
        .args(args)
        .output()
        .expect("ffmpeg runs");
    assert!(
        out.status.success(),
        "ffmpeg {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn generate_video_with_tone(
    path: &Path,
    color: &str,
    freq_hz: u32,
    duration_sec: f64,
    amplitude: f64,
) {
    let expr = format!("{amplitude:.4}*sin(2*PI*{freq_hz}*t)|{amplitude:.4}*sin(2*PI*{freq_hz}*t)");
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!("color=c={color}:s=160x90:r=24:d={duration_sec:.3}"),
        "-f",
        "lavfi",
        "-i",
        &format!("aevalsrc=exprs={expr}:s=48000:d={duration_sec:.3}"),
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-shortest",
        path.to_str().expect("utf8"),
    ]);
}

fn generate_silent_video_no_audio_stream(path: &Path, duration_sec: f64) {
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!("testsrc2=size=160x90:rate=24:duration={duration_sec:.3}"),
        "-an",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        path.to_str().expect("utf8"),
    ]);
}

fn generate_sine_wav(path: &Path, freq_hz: u32, duration_sec: f64, amplitude: f64) {
    let expr = format!("{amplitude:.4}*sin(2*PI*{freq_hz}*t)|{amplitude:.4}*sin(2*PI*{freq_hz}*t)");
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!("aevalsrc=exprs={expr}:s=48000:d={duration_sec:.3}"),
        "-c:a",
        "pcm_s16le",
        path.to_str().expect("utf8"),
    ]);
}

fn has_audio_stream(media: &Path) -> bool {
    let out = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "a",
            "-show_entries",
            "stream=codec_name",
            "-of",
            "csv=p=0",
            media.to_str().expect("utf8"),
        ])
        .output()
        .expect("ffprobe runs");
    out.status.success() && !String::from_utf8_lossy(&out.stdout).trim().is_empty()
}

fn measure_mean_volume_db(media: &Path, start_sec: f64, end_sec: f64) -> f64 {
    let filter =
        format!("atrim=start={start_sec:.3}:end={end_sec:.3},asetpts=PTS-STARTPTS,volumedetect");
    let out = Command::new("ffmpeg")
        .args(["-hide_banner", "-nostats", "-i"])
        .arg(media)
        .args(["-vn", "-af", &filter, "-f", "null", "-"])
        .output()
        .expect("ffmpeg volumedetect");
    assert!(
        out.status.success(),
        "volumedetect failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    parse_mean_volume_db(&String::from_utf8_lossy(&out.stderr))
}

fn measure_tone_level_db(media: &Path, start_sec: f64, dur_sec: f64, hz: u32) -> f64 {
    let band = format!("bandpass=f={hz}:width_type=q:w=30");
    let filter = format!("{band},{band},{band},volumedetect");
    let out = Command::new("ffmpeg")
        .args(["-hide_banner", "-nostats"])
        .args([
            "-ss",
            &format!("{start_sec:.3}"),
            "-t",
            &format!("{dur_sec:.3}"),
        ])
        .args(["-i", media.to_str().expect("utf8")])
        .args(["-af", &filter, "-vn", "-f", "null", "-"])
        .output()
        .expect("ffmpeg tone detect");
    if !out.status.success() {
        return -120.0;
    }
    parse_mean_volume_db(&String::from_utf8_lossy(&out.stderr))
}

fn parse_mean_volume_db(stderr: &str) -> f64 {
    stderr
        .lines()
        .find_map(|line| {
            line.split("mean_volume:")
                .nth(1)
                .and_then(|rest| rest.trim().trim_end_matches(" dB").parse::<f64>().ok())
        })
        .unwrap_or(-120.0)
}

fn center_pixel(media: &Path, time_sec: f64) -> [u8; 3] {
    let out = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{time_sec:.3}"),
            "-i",
            media.to_str().expect("utf8"),
            "-frames:v",
            "1",
            "-vf",
            "crop=2:2:(iw-2)/2:(ih-2)/2,scale=1:1",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-",
        ])
        .output()
        .expect("ffmpeg pixel read");
    assert!(
        out.status.success() && out.stdout.len() >= 3,
        "pixel read failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    [out.stdout[0], out.stdout[1], out.stdout[2]]
}

fn make_clip(
    id: &str,
    source: &Path,
    start_ms: u32,
    duration_ms: u32,
    source_in_ms: u32,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: id.to_string(),
        source_path: source.to_string_lossy().to_string(),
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

fn draft_encoding() -> VideoEncodingSettings {
    VideoEncodingSettings {
        quality: ExportQuality::Draft,
        ..VideoEncodingSettings::default()
    }
}

fn export_spec(output: &Path, mix_preset: AudioMixPreset) -> VideoExportSpec {
    VideoExportSpec {
        output_path: output.to_string_lossy().to_string(),
        width: 160,
        height: 90,
        fps: 24,
        mix_preset,
        include_subtitles: false,
    }
}

fn new_project(app: &ShitateyaApp) -> String {
    app.create_project(
        "Video Embedded Audio Scenario".to_string(),
        CanvasSpec {
            width: 160,
            height: 90,
            fps: 24,
            background_hex: "#000000".to_string(),
        },
        "scenario",
    )
    .expect("create project")
    .document
    .id
}

fn rms_dbfs(samples: &[f32]) -> f64 {
    if samples.is_empty() {
        return -200.0;
    }
    let sum_sq: f64 = samples.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
    if sum_sq <= 0.0 {
        return -200.0;
    }
    10.0 * (sum_sq / samples.len() as f64).log10()
}

fn stitch_preview_pcm(app: &ShitateyaApp, project_id: &str, total_frames: usize) -> Vec<f32> {
    let mut out = Vec::with_capacity(total_frames * AUDIO_CHANNELS);
    let mut cursor = 0_usize;
    while cursor < total_frames {
        let take = DEFAULT_PREVIEW_CHUNK_FRAMES.min(total_frames - cursor);
        let chunk = app
            .render_timeline_audio_chunk(project_id, cursor as u64, take, None)
            .expect("preview chunk");
        let wire = encode_audio_chunk_binary(&chunk);
        let decoded = decode_audio_chunk_binary(&wire).expect("SHAU decode");
        assert_eq!(decoded.sample_rate, AUDIO_SAMPLE_RATE);
        assert_eq!(decoded.channels, AUDIO_CHANNELS as u16);
        assert_eq!(decoded.frame_count, take);
        out.extend_from_slice(&decoded.samples);
        cursor += take;
    }
    out
}

#[test]
fn scenario_video_clip_embedded_audio_preserved_in_preview_and_export_without_split_edit() {
    if !ffmpeg_and_ffprobe_available() {
        eprintln!("SKIPPED: ffmpeg/ffprobe unavailable");
        return;
    }

    let ws = ScratchDir::new("basic_and_controls");
    let talking_mp4 = ws.path("talking_440hz.mp4");
    let bgm_wav = ws.path("bgm_220hz.wav");
    generate_video_with_tone(&talking_mp4, "red", VIDEO_TONE_HZ, 3.0, 0.5);
    generate_sine_wav(&bgm_wav, BGM_TONE_HZ, 2.5, 0.4);

    let app = ShitateyaApp::new();
    let project_id = new_project(&app);

    // 1. Place video clip on v1 at [500ms, 2000ms) trimmed from source_in=500ms, with NO split-edit.
    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("clip_talk", &talking_mp4, 500, 1_500, 500),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add video clip");

    let tl = app.get_timeline(&project_id).expect("timeline");
    assert!(
        tl.audio_split_edits.is_empty(),
        "no AudioSplitEdit should be needed to hear video clip audio"
    );

    // Verify preview PCM chunks match pre-encode export PCM bit-for-bit,
    // silent before 0.5s and clearly audible inside [0.5s, 2.0s).
    let export_pcm = app
        .render_export_audio_pcm(&project_id, AudioMixPreset::FullMix)
        .expect("export pcm");
    let stitched_preview = stitch_preview_pcm(&app, &project_id, export_pcm.frame_count);
    assert_eq!(
        stitched_preview, export_pcm.samples,
        "preview chunks must match unified export PCM identically"
    );

    let frames_per_ms = (AUDIO_SAMPLE_RATE / 1_000) as usize;
    let pre_slice = &export_pcm.samples[0..(400 * frames_per_ms * AUDIO_CHANNELS)];
    let active_slice = &export_pcm.samples
        [(700 * frames_per_ms * AUDIO_CHANNELS)..(1_800 * frames_per_ms * AUDIO_CHANNELS)];
    assert!(
        rms_dbfs(pre_slice) < -70.0,
        "pre-clip interval must be silent in unified PCM, got {:.1} dBFS",
        rms_dbfs(pre_slice)
    );
    assert!(
        rms_dbfs(active_slice) > -20.0,
        "clip interval must be audible in unified PCM, got {:.1} dBFS",
        rms_dbfs(active_slice)
    );

    // Export MP4 and measure real audio level in [0.0, 0.4] (silent) vs [0.7, 1.8] (audible 440Hz).
    let base_out = ws.path("01_base_embedded.mp4");
    let outcome = app
        .export_video_with_encoding(
            &project_id,
            &export_spec(&base_out, AudioMixPreset::FullMix),
            &draft_encoding(),
        )
        .expect("export with embedded video audio");
    assert!(outcome.executed_ffmpeg);
    assert!(
        has_audio_stream(&base_out),
        "exported MP4 must have audio stream"
    );

    let pre_db = measure_mean_volume_db(&base_out, 0.05, 0.40);
    let base_db = measure_mean_volume_db(&base_out, 0.70, 1.80);
    let base_440_db = measure_tone_level_db(&base_out, 0.70, 1.0, VIDEO_TONE_HZ);
    assert!(
        pre_db < -65.0,
        "interval before video clip must be silent, got {pre_db:.1} dB"
    );
    assert!(
        base_db > -20.0 && base_440_db > -25.0,
        "video clip interval must contain audible 440Hz audio: mean={base_db:.1} dB, 440Hz={base_440_db:.1} dB"
    );

    // 2. Lowering clip gain (-12 dB) + fade-in/out reduces exported volume proportionally.
    app.set_clip_audio_mix(&project_id, "clip_talk", -12.0, 300, 0, "gui")
        .expect("set -12 dB clip gain and 300ms fade-in");
    let quiet_out = ws.path("02_gain_minus12.mp4");
    app.export_video_with_encoding(
        &project_id,
        &export_spec(&quiet_out, AudioMixPreset::FullMix),
        &draft_encoding(),
    )
    .expect("export -12 dB");

    let quiet_fade_db = measure_mean_volume_db(&quiet_out, 0.50, 0.75);
    let quiet_body_db = measure_mean_volume_db(&quiet_out, 0.90, 1.80);
    let measured_drop = quiet_body_db - base_db;
    assert!(
        (measured_drop - (-12.0)).abs() < 1.5,
        "expected ~-12 dB attenuation, got {measured_drop:.2} dB (base={base_db:.2}, quiet={quiet_body_db:.2})"
    );
    assert!(
        quiet_fade_db < quiet_body_db - 2.5,
        "fade-in opening must be quieter than steady body: fade={quiet_fade_db:.2}, body={quiet_body_db:.2}"
    );

    // Also verify clip speed effect + track volume_db apply cleanly and match preview/export.
    app.add_clip_effect(
        &project_id,
        "v1",
        "clip_talk",
        EffectSpec {
            id: "fx_speed".to_string(),
            kind: EffectKind::Speed,
            enabled: true,
            intensity: 1.25,
            color_hex: None,
            secondary: None,
        },
        "gui",
    )
    .expect("add 1.25x speed");
    app.timeline_flows()
        .set_track_state(
            &project_id,
            "v1",
            TrackStatePatch {
                muted: None,
                solo: None,
                visible: None,
                volume_db: Some(-6.0),
            },
        )
        .expect("set v1 track volume -6 dB");
    let speed_export_pcm = app
        .render_export_audio_pcm(&project_id, AudioMixPreset::FullMix)
        .expect("speed export pcm");
    let speed_preview_pcm = stitch_preview_pcm(&app, &project_id, speed_export_pcm.frame_count);
    assert_eq!(speed_preview_pcm, speed_export_pcm.samples);
    let speed_active = &speed_export_pcm.samples
        [(900 * frames_per_ms * AUDIO_CHANNELS)..(1_800 * frames_per_ms * AUDIO_CHANNELS)];
    let expected_total_drop = rms_dbfs(speed_active) - rms_dbfs(active_slice);
    assert!(
        (expected_total_drop - (-18.0)).abs() < 1.5,
        "expected combined -12 dB clip + -6 dB track = -18 dB drop, got {expected_total_drop:.2} dB"
    );

    // Restore track volume & clip gain, add BGM, and test clip muted=true keeping video picture intact.
    app.remove_clip_effect(&project_id, "v1", "clip_talk", "fx_speed", "gui")
        .expect("remove speed");
    app.timeline_flows()
        .set_track_state(
            &project_id,
            "v1",
            TrackStatePatch {
                muted: None,
                solo: None,
                visible: None,
                volume_db: Some(0.0),
            },
        )
        .expect("reset v1 volume");
    app.set_clip_audio_mix(&project_id, "clip_talk", 0.0, 0, 0, "gui")
        .expect("reset clip gain");
    app.add_timeline_clip(
        &project_id,
        "a_bgm",
        make_clip("clip_bgm", &bgm_wav, 0, 2_000, 0),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add BGM");

    app.set_clip_muted(&project_id, "clip_talk", true, "gui")
        .expect("mute video clip audio");
    let muted_out = ws.path("03_video_clip_muted.mp4");
    app.export_video_with_encoding(
        &project_id,
        &export_spec(&muted_out, AudioMixPreset::FullMix),
        &draft_encoding(),
    )
    .expect("export muted video clip with BGM");

    let muted_440 = measure_tone_level_db(&muted_out, 0.70, 1.0, VIDEO_TONE_HZ);
    let muted_bgm_220 = measure_tone_level_db(&muted_out, 0.70, 1.0, BGM_TONE_HZ);
    assert!(
        muted_440 < -55.0,
        "muted video clip 440Hz must be silent, got {muted_440:.1} dB"
    );
    assert!(
        muted_bgm_220 > -30.0,
        "BGM 220Hz must remain audible while video clip is muted, got {muted_bgm_220:.1} dB"
    );
    let px = center_pixel(&muted_out, 1.0);
    assert!(
        px.iter()
            .zip(RED.iter())
            .all(|(a, e)| (i16::from(*a) - i16::from(*e)).abs() <= 40),
        "video frames must stay intact when clip audio is muted: expected ~{RED:?}, got {px:?}"
    );

    // Track solo: soloing a_bgm silences v1 embedded audio; soloing v1 silences a_bgm.
    app.set_clip_muted(&project_id, "clip_talk", false, "gui")
        .expect("unmute video clip");
    app.timeline_flows()
        .set_track_state(
            &project_id,
            "a_bgm",
            TrackStatePatch {
                muted: None,
                solo: Some(true),
                visible: None,
                volume_db: None,
            },
        )
        .expect("solo a_bgm");
    let solo_bgm_out = ws.path("04_solo_bgm.mp4");
    app.export_video_with_encoding(
        &project_id,
        &export_spec(&solo_bgm_out, AudioMixPreset::FullMix),
        &draft_encoding(),
    )
    .expect("export solo bgm");
    assert!(measure_tone_level_db(&solo_bgm_out, 0.70, 1.0, VIDEO_TONE_HZ) < -55.0);
    assert!(measure_tone_level_db(&solo_bgm_out, 0.70, 1.0, BGM_TONE_HZ) > -30.0);

    app.timeline_flows()
        .set_track_state(
            &project_id,
            "a_bgm",
            TrackStatePatch {
                muted: None,
                solo: Some(false),
                visible: None,
                volume_db: None,
            },
        )
        .expect("unsolo a_bgm");
    app.timeline_flows()
        .set_track_state(
            &project_id,
            "v1",
            TrackStatePatch {
                muted: None,
                solo: Some(true),
                visible: None,
                volume_db: None,
            },
        )
        .expect("solo v1");
    let solo_v1_out = ws.path("05_solo_v1.mp4");
    app.export_video_with_encoding(
        &project_id,
        &export_spec(&solo_v1_out, AudioMixPreset::FullMix),
        &draft_encoding(),
    )
    .expect("export solo v1");
    assert!(measure_tone_level_db(&solo_v1_out, 0.70, 1.0, VIDEO_TONE_HZ) > -25.0);
    assert!(measure_tone_level_db(&solo_v1_out, 0.70, 1.0, BGM_TONE_HZ) < -55.0);
}

#[test]
fn scenario_mix_presets_and_audio_less_video_clips_match_documented_behavior() {
    if !ffmpeg_and_ffprobe_available() {
        eprintln!("SKIPPED: ffmpeg/ffprobe unavailable");
        return;
    }

    let ws = ScratchDir::new("presets_and_silent");
    let talking_mp4 = ws.path("talking_440hz.mp4");
    let silent_mp4 = ws.path("silent_screen_recording.mp4");
    let bgm_wav = ws.path("bgm_220hz.wav");
    generate_video_with_tone(&talking_mp4, "blue", VIDEO_TONE_HZ, 2.0, 0.5);
    generate_silent_video_no_audio_stream(&silent_mp4, 2.0);
    generate_sine_wav(&bgm_wav, BGM_TONE_HZ, 2.0, 0.4);
    assert!(
        !has_audio_stream(&silent_mp4),
        "test fixture silent_mp4 must have no audio stream"
    );

    let app = ShitateyaApp::new();
    let project_id = new_project(&app);
    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("clip_talk", &talking_mp4, 0, 2_000, 0),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add talking video");
    app.add_timeline_clip(
        &project_id,
        "a_bgm",
        make_clip("clip_bgm", &bgm_wav, 0, 2_000, 0),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add bgm");

    // 1. FullMix -> BOTH video embedded audio (440Hz) and BGM (220Hz) are audible.
    let full_out = ws.path("full_mix.mp4");
    app.export_video_with_encoding(
        &project_id,
        &export_spec(&full_out, AudioMixPreset::FullMix),
        &draft_encoding(),
    )
    .expect("FullMix export");
    assert!(measure_tone_level_db(&full_out, 0.25, 1.4, VIDEO_TONE_HZ) > -25.0);
    assert!(measure_tone_level_db(&full_out, 0.25, 1.4, BGM_TONE_HZ) > -30.0);

    // 2. VoiceOnly -> video embedded audio (440Hz) is INCLUDED, BGM (220Hz) is EXCLUDED.
    let voice_out = ws.path("voice_only.mp4");
    app.export_video_with_encoding(
        &project_id,
        &export_spec(&voice_out, AudioMixPreset::VoiceOnly),
        &draft_encoding(),
    )
    .expect("VoiceOnly export");
    assert!(
        measure_tone_level_db(&voice_out, 0.25, 1.4, VIDEO_TONE_HZ) > -25.0,
        "VoiceOnly must include embedded video audio"
    );
    assert!(
        measure_tone_level_db(&voice_out, 0.25, 1.4, BGM_TONE_HZ) < -55.0,
        "VoiceOnly must exclude BGM"
    );

    // 3. MusicOnly -> BGM (220Hz) is INCLUDED, video embedded audio (440Hz) is EXCLUDED.
    let music_out = ws.path("music_only.mp4");
    app.export_video_with_encoding(
        &project_id,
        &export_spec(&music_out, AudioMixPreset::MusicOnly),
        &draft_encoding(),
    )
    .expect("MusicOnly export");
    assert!(
        measure_tone_level_db(&music_out, 0.25, 1.4, BGM_TONE_HZ) > -30.0,
        "MusicOnly must include BGM"
    );
    assert!(
        measure_tone_level_db(&music_out, 0.25, 1.4, VIDEO_TONE_HZ) < -55.0,
        "MusicOnly must exclude embedded video audio"
    );

    // 4. Silent video clip with NO audio stream exports cleanly alone AND alongside BGM.
    let silent_project = new_project(&app);
    app.add_timeline_clip(
        &silent_project,
        "v1",
        make_clip("clip_silent", &silent_mp4, 0, 1_500, 0),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add silent video");

    let silent_preview = app
        .render_timeline_audio_chunk(&silent_project, 0, DEFAULT_PREVIEW_CHUNK_FRAMES, None)
        .expect("preview of audio-less video must succeed");
    assert!(
        silent_preview.samples.iter().all(|&s| s == 0.0),
        "audio-less video preview must be pure silence"
    );
    let silent_export_pcm = app
        .render_export_audio_pcm(&silent_project, AudioMixPreset::FullMix)
        .expect("render_export_audio_pcm on audio-less video must succeed");
    assert!(silent_export_pcm.samples.iter().all(|&s| s == 0.0));

    let silent_only_out = ws.path("silent_video_only.mp4");
    let silent_outcome = app
        .export_video_with_encoding(
            &silent_project,
            &export_spec(&silent_only_out, AudioMixPreset::FullMix),
            &draft_encoding(),
        )
        .expect("export of audio-less video must succeed without error");
    assert!(silent_outcome.executed_ffmpeg);
    assert!(
        !has_audio_stream(&silent_only_out),
        "export of audio-less video alone should not mux a bogus audio stream"
    );

    app.add_timeline_clip(
        &silent_project,
        "a_bgm",
        make_clip("clip_bgm_with_silent", &bgm_wav, 0, 1_500, 0),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add BGM alongside silent video");
    let silent_plus_bgm_out = ws.path("silent_video_plus_bgm.mp4");
    app.export_video_with_encoding(
        &silent_project,
        &export_spec(&silent_plus_bgm_out, AudioMixPreset::FullMix),
        &draft_encoding(),
    )
    .expect("export of silent video + BGM must succeed");
    assert!(measure_tone_level_db(&silent_plus_bgm_out, 0.2, 1.0, BGM_TONE_HZ) > -30.0);

    // 5. Verify docs/agent-guide.md documents mix preset routing and upgrade note for existing projects.
    let guide_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/agent-guide.md");
    let guide = fs::read_to_string(&guide_path).expect("docs/agent-guide.md exists");
    assert!(
        guide.contains("動画クリップの現場音")
            && guide.contains("voice_only")
            && guide.contains("music_only")
            && guide.contains("以前に作成した作品"),
        "docs/agent-guide.md must document video embedded audio mix routing and legacy project upgrade notice"
    );
}
