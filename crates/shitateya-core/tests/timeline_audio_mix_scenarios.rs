use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, DuckingRule,
    TimelineClip, TimelineError, TimelineSequence, VideoExportSpec,
};

static SCENARIO_DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempAudioScenarioDir {
    root: PathBuf,
}

impl TempAudioScenarioDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_audio_mix_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp scenario dir should be created");
        Self { root }
    }

    fn path(&self, file_name: &str) -> PathBuf {
        self.root.join(file_name)
    }
}

impl Drop for TempAudioScenarioDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn ffmpeg_available() -> bool {
    Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success())
}

fn generate_stereo_sine_wav(path: &Path, freq_hz: u32, duration_sec: f64, amplitude: f64) {
    let status = Command::new("ffmpeg")
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            &format!("sine=frequency={freq_hz}:sample_rate=48000:duration={duration_sec:.3}"),
            "-af",
            &format!("volume={amplitude:.4},aformat=channel_layouts=stereo"),
            "-c:a",
            "pcm_s16le",
            path.to_str().expect("utf8 wav path"),
        ])
        .status()
        .expect("ffmpeg should run to generate pure sine wav");
    assert!(status.success(), "ffmpeg sine wav generation failed");
}

#[derive(Debug, Clone, Copy)]
enum ChannelSelection {
    Stereo,
    LeftOnly,
    RightOnly,
}

/// Runs `ffmpeg` `volumedetect` over `[start_sec, end_sec]` (optionally isolating L or R channel)
/// and returns the measured `mean_volume` in dB.
fn measure_mean_volume_db(
    media_path: &Path,
    start_sec: f64,
    end_sec: f64,
    channel: ChannelSelection,
) -> f64 {
    let mut filter_parts = vec![format!(
        "atrim=start={start_sec:.3}:end={end_sec:.3},asetpts=PTS-STARTPTS"
    )];
    match channel {
        ChannelSelection::Stereo => {}
        ChannelSelection::LeftOnly => filter_parts.push("pan=mono|c0=c0".to_string()),
        ChannelSelection::RightOnly => filter_parts.push("pan=mono|c0=c1".to_string()),
    }
    filter_parts.push("volumedetect".to_string());

    let output = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-nostats",
            "-i",
            media_path.to_str().expect("utf8 media path"),
            "-vn",
            "-af",
            &filter_parts.join(","),
            "-f",
            "null",
            "-",
        ])
        .output()
        .expect("ffmpeg volumedetect should execute");
    assert!(
        output.status.success(),
        "ffmpeg volumedetect failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );

    let stderr = String::from_utf8_lossy(&output.stderr);
    for line in stderr.lines() {
        if let Some(idx) = line.find("mean_volume:") {
            let tail = line[idx + "mean_volume:".len()..].trim();
            let token = tail.split_whitespace().next().unwrap_or("");
            if let Ok(val) = token.parse::<f64>() {
                return val;
            }
        }
    }
    panic!("volumedetect output did not contain mean_volume:\n{stderr}");
}

fn new_audio_clip(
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

fn export_spec(output_path: &Path, mix_preset: AudioMixPreset) -> VideoExportSpec {
    VideoExportSpec {
        output_path: output_path.to_string_lossy().to_string(),
        width: 320,
        height: 180,
        fps: 24,
        mix_preset,
        include_subtitles: false,
    }
}

#[test]
fn scenario_real_ffmpeg_audio_gain_fades_pan_and_mix_presets() {
    let ws = TempAudioScenarioDir::new("real_ffmpeg");
    let has_ffmpeg = ffmpeg_available();

    let bgm_wav = ws.path("bgm_440hz.wav");
    let voice_wav = ws.path("voice_880hz.wav");
    if has_ffmpeg {
        generate_stereo_sine_wav(&bgm_wav, 440, 3.0, 0.5);
        generate_stereo_sine_wav(&voice_wav, 880, 1.0, 0.5);
    }

    let app = ShitateyaApp::new();
    let created = app
        .create_project(
            "Audio Mix Verification".to_string(),
            CanvasSpec {
                width: 1280,
                height: 720,
                fps: 24,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("project should be created");
    let project_id = created.document.id;
    let flows = app.timeline_flows();

    flows
        .add_clip(
            &project_id,
            "a_bgm",
            new_audio_clip("clip_bgm_main", "BGM Sine 440Hz", &bgm_wav, 0, 3_000),
            ClipPlacementMode::Append,
        )
        .expect("BGM audio clip added");

    // 1. Baseline export: 0 dB gain, no fades, center pan
    let baseline_mp4 = ws.path("01_baseline.mp4");
    let baseline_spec = export_spec(&baseline_mp4, AudioMixPreset::FullMix);
    let baseline_outcome = flows
        .export_video(&project_id, &baseline_spec)
        .expect("baseline export succeeds");

    // 2. Track gain_db = -12.0 + Clip fade_in = 500ms / fade_out = 500ms (center pan)
    let after_track_mix = flows
        .set_track_audio_mix(&project_id, "a_bgm", -12.0, 0.0)
        .expect("track audio mix updated");
    let bgm_track = after_track_mix
        .tracks
        .iter()
        .find(|t| t.id == "a_bgm")
        .expect("a_bgm track exists");
    assert!((bgm_track.gain_db - (-12.0)).abs() < 1e-6);
    assert!((bgm_track.pan - 0.0).abs() < 1e-6);
    assert_eq!(
        after_track_mix.effective_audio_gain_db("a_bgm", 1_000, AudioMixPreset::FullMix),
        Some(-12.0)
    );

    let after_clip_mix = flows
        .set_clip_audio_mix(&project_id, "clip_bgm_main", 0.0, 500, 500)
        .expect("clip audio mix updated");
    let bgm_clip = &after_clip_mix
        .tracks
        .iter()
        .find(|t| t.id == "a_bgm")
        .unwrap()
        .clips[0];
    assert_eq!(bgm_clip.fade_in_ms, 500);
    assert_eq!(bgm_clip.fade_out_ms, 500);

    let faded_mp4 = ws.path("02_gain_minus12_fades.mp4");
    let faded_spec = export_spec(&faded_mp4, AudioMixPreset::FullMix);
    let faded_plan = flows
        .plan_video_export(&project_id, &faded_spec)
        .expect("render plan builds");
    assert!(faded_plan
        .filter_complex
        .contains("afade=t=in:st=0:d=0.500"));
    assert!(faded_plan
        .filter_complex
        .contains("afade=t=out:st=2.500:d=0.500"));
    assert!(faded_plan.filter_complex.contains("volume=-12.00dB"));

    let faded_outcome = flows
        .export_video(&project_id, &faded_spec)
        .expect("faded -12dB export succeeds");

    // 3. Hard-left pan (-1.0) + split gain (-6 dB clip + -6 dB track = -12 dB total) + fades
    flows
        .set_track_audio_mix(&project_id, "a_bgm", -6.0, -1.0)
        .expect("hard-left pan and -6dB track gain applied");
    flows
        .set_clip_audio_mix(&project_id, "clip_bgm_main", -6.0, 500, 500)
        .expect("-6dB clip gain and 500ms fades applied");

    let left_pan_mp4 = ws.path("03_hard_left_pan.mp4");
    let left_pan_spec = export_spec(&left_pan_mp4, AudioMixPreset::FullMix);
    let left_pan_plan = flows
        .plan_video_export(&project_id, &left_pan_spec)
        .expect("left pan plan builds");
    assert!(left_pan_plan
        .filter_complex
        .contains("pan=stereo|c0=1.0000*c0|c1=0.0000*c1"));
    assert_eq!(
        left_pan_plan.audio_tracks[0].clips[0].effective_base_db,
        -12.0
    );
    let left_pan_outcome = flows
        .export_video(&project_id, &left_pan_spec)
        .expect("hard-left pan export succeeds");

    // 4. Partial right pan (+0.5 -> L attenuated by ~6 dB relative to R)
    flows
        .set_track_audio_mix(&project_id, "a_bgm", 0.0, 0.5)
        .expect("right +0.5 pan applied");
    flows
        .set_clip_audio_mix(&project_id, "clip_bgm_main", 0.0, 0, 0)
        .expect("clip fades cleared");
    let right_pan_mp4 = ws.path("04_partial_right_pan.mp4");
    let right_pan_outcome = flows
        .export_video(
            &project_id,
            &export_spec(&right_pan_mp4, AudioMixPreset::FullMix),
        )
        .expect("partial right pan export succeeds");

    // 5. Multi-track FullMix (with ducking) vs MusicOnly vs VoiceOnly
    flows
        .add_clip(
            &project_id,
            "a_ambient",
            new_audio_clip("clip_voice_1", "Voice 880Hz", &voice_wav, 1_000, 1_000),
            ClipPlacementMode::Exact,
        )
        .expect("voice clip added");
    flows
        .set_track_audio_mix(&project_id, "a_bgm", -6.0, -1.0)
        .expect("BGM panned hard left at -6dB");
    flows
        .set_track_audio_mix(&project_id, "a_ambient", -3.0, 1.0)
        .expect("Voice panned hard right at -3dB");
    flows
        .upsert_ducking_rule(
            &project_id,
            DuckingRule {
                id: "duck_bgm".to_string(),
                trigger_track_id: "a_ambient".to_string(),
                target_track_id: "a_bgm".to_string(),
                attenuation_db: -12.0,
                attack_ms: 50,
                release_ms: 50,
                enabled: true,
            },
        )
        .expect("ducking rule configured");

    let full_mix_mp4 = ws.path("05_full_mix_ducked.mp4");
    let music_only_mp4 = ws.path("06_music_only.mp4");
    let voice_only_mp4 = ws.path("07_voice_only.mp4");

    let full_mix_outcome = flows
        .export_video(
            &project_id,
            &export_spec(&full_mix_mp4, AudioMixPreset::FullMix),
        )
        .expect("FullMix export succeeds");
    let music_only_outcome = flows
        .export_video(
            &project_id,
            &export_spec(&music_only_mp4, AudioMixPreset::MusicOnly),
        )
        .expect("MusicOnly export succeeds");
    let voice_only_outcome = flows
        .export_video(
            &project_id,
            &export_spec(&voice_only_mp4, AudioMixPreset::VoiceOnly),
        )
        .expect("VoiceOnly export succeeds");

    assert!(full_mix_outcome
        .ffmpeg_filter_summary
        .contains("ducking_rules=1"));
    assert_eq!(music_only_outcome.audible_track_ids, vec!["a_bgm"]);
    assert!(music_only_outcome
        .ffmpeg_filter_summary
        .contains("ducking_rules=0"));
    assert_eq!(voice_only_outcome.audible_track_ids, vec!["a_ambient"]);
    assert!(voice_only_outcome
        .ffmpeg_filter_summary
        .contains("ducking_rules=0"));

    if !has_ffmpeg {
        return;
    }

    assert!(baseline_outcome.executed_ffmpeg);
    assert!(faded_outcome.executed_ffmpeg);
    assert!(left_pan_outcome.executed_ffmpeg);
    assert!(right_pan_outcome.executed_ffmpeg);
    assert!(full_mix_outcome.executed_ffmpeg);
    assert!(music_only_outcome.executed_ffmpeg);
    assert!(voice_only_outcome.executed_ffmpeg);

    // Measure baseline (0 dB, center pan)
    let base_stereo_db = measure_mean_volume_db(&baseline_mp4, 0.8, 2.2, ChannelSelection::Stereo);
    let base_left_db = measure_mean_volume_db(&baseline_mp4, 0.8, 2.2, ChannelSelection::LeftOnly);
    let base_right_db =
        measure_mean_volume_db(&baseline_mp4, 0.8, 2.2, ChannelSelection::RightOnly);
    assert!(
        (base_left_db - base_right_db).abs() < 0.5,
        "Baseline stereo signal should be balanced: L={base_left_db}dB, R={base_right_db}dB"
    );

    // Verify -12 dB attenuation at center + fade-in at opening + fade-out at tail
    let faded_start_db = measure_mean_volume_db(&faded_mp4, 0.0, 0.4, ChannelSelection::Stereo);
    let faded_center_db = measure_mean_volume_db(&faded_mp4, 0.8, 2.2, ChannelSelection::Stereo);
    let faded_end_db = measure_mean_volume_db(&faded_mp4, 2.6, 3.0, ChannelSelection::Stereo);

    let measured_attenuation = faded_center_db - base_stereo_db;
    assert!(
        (measured_attenuation - (-12.0)).abs() < 0.8,
        "Expected -12.0 dB attenuation at center, got {measured_attenuation:.2} dB (base={base_stereo_db:.2}, faded={faded_center_db:.2})"
    );
    assert!(
        faded_start_db < faded_center_db - 4.0,
        "Expected fade-in opening to be significantly quieter than center: start={faded_start_db:.2} dB, center={faded_center_db:.2} dB"
    );
    assert!(
        faded_end_db < faded_center_db - 4.0,
        "Expected fade-out tail to be significantly quieter than center: end={faded_end_db:.2} dB, center={faded_center_db:.2} dB"
    );

    // Verify hard-left pan (-1.0) + combined -12 dB gain (clip -6 dB + track -6 dB) + fades
    let left_pan_l_center =
        measure_mean_volume_db(&left_pan_mp4, 0.8, 2.2, ChannelSelection::LeftOnly);
    let left_pan_r_center =
        measure_mean_volume_db(&left_pan_mp4, 0.8, 2.2, ChannelSelection::RightOnly);
    let left_pan_l_start =
        measure_mean_volume_db(&left_pan_mp4, 0.0, 0.4, ChannelSelection::LeftOnly);
    let left_pan_l_end =
        measure_mean_volume_db(&left_pan_mp4, 2.6, 3.0, ChannelSelection::LeftOnly);

    assert!(
        ((left_pan_l_center - base_left_db) - (-12.0)).abs() < 0.8,
        "Expected combined clip(-6dB)+track(-6dB)=-12dB on Left channel, got {:.2} dB",
        left_pan_l_center - base_left_db
    );
    assert!(
        left_pan_l_center - left_pan_r_center > 30.0,
        "Hard-left pan should silence Right channel: L={left_pan_l_center:.2} dB, R={left_pan_r_center:.2} dB"
    );
    assert!(
        left_pan_l_start < left_pan_l_center - 4.0 && left_pan_l_end < left_pan_l_center - 4.0,
        "Hard-left panned clip must retain fade-in and fade-out: start={left_pan_l_start:.2}, center={left_pan_l_center:.2}, end={left_pan_l_end:.2}"
    );

    // Verify partial right pan (+0.5 -> L attenuated by ~6 dB vs R)
    let right_pan_l = measure_mean_volume_db(&right_pan_mp4, 0.8, 2.2, ChannelSelection::LeftOnly);
    let right_pan_r = measure_mean_volume_db(&right_pan_mp4, 0.8, 2.2, ChannelSelection::RightOnly);
    let right_bias_db = right_pan_r - right_pan_l;
    assert!(
        (4.5..=7.5).contains(&right_bias_db),
        "pan=+0.5 should bias Right by ~6.0 dB over Left, got {right_bias_db:.2} dB (L={right_pan_l:.2}, R={right_pan_r:.2})"
    );

    // Verify FullMix ducking + pan separation vs MusicOnly vs VoiceOnly
    let full_bgm_pre_l =
        measure_mean_volume_db(&full_mix_mp4, 0.2, 0.8, ChannelSelection::LeftOnly);
    let full_bgm_ducked_l =
        measure_mean_volume_db(&full_mix_mp4, 1.15, 1.85, ChannelSelection::LeftOnly);
    let full_voice_active_r =
        measure_mean_volume_db(&full_mix_mp4, 1.15, 1.85, ChannelSelection::RightOnly);
    let full_voice_pre_r =
        measure_mean_volume_db(&full_mix_mp4, 0.2, 0.8, ChannelSelection::RightOnly);

    let measured_duck_drop = full_bgm_ducked_l - full_bgm_pre_l;
    assert!(
        (measured_duck_drop - (-12.0)).abs() < 1.0,
        "FullMix should duck hard-left BGM by -12 dB during voice window, got {measured_duck_drop:.2} dB"
    );
    assert!(
        full_voice_active_r > full_voice_pre_r + 30.0,
        "FullMix hard-right voice should only sound during voice window: pre={full_voice_pre_r:.2}, active={full_voice_active_r:.2}"
    );

    // MusicOnly: BGM unducked on Left, Voice excluded on Right
    let music_pre_l = measure_mean_volume_db(&music_only_mp4, 0.2, 0.8, ChannelSelection::LeftOnly);
    let music_mid_l =
        measure_mean_volume_db(&music_only_mp4, 1.15, 1.85, ChannelSelection::LeftOnly);
    let music_mid_r =
        measure_mean_volume_db(&music_only_mp4, 1.15, 1.85, ChannelSelection::RightOnly);
    assert!(
        (music_mid_l - music_pre_l).abs() < 0.8,
        "MusicOnly must not duck BGM: pre={music_pre_l:.2} dB, mid={music_mid_l:.2} dB"
    );
    assert!(
        music_mid_l - music_mid_r > 30.0,
        "MusicOnly must exclude hard-right Voice and preserve BGM hard-left pan: L={music_mid_l:.2}, R={music_mid_r:.2}"
    );

    // VoiceOnly: Voice present on Right, BGM excluded on Left
    let voice_mid_l =
        measure_mean_volume_db(&voice_only_mp4, 1.15, 1.85, ChannelSelection::LeftOnly);
    let voice_mid_r =
        measure_mean_volume_db(&voice_only_mp4, 1.15, 1.85, ChannelSelection::RightOnly);
    assert!(
        voice_mid_r - voice_mid_l > 30.0,
        "VoiceOnly must exclude hard-left BGM and preserve Voice hard-right pan: L={voice_mid_l:.2}, R={voice_mid_r:.2}"
    );
}

#[test]
fn scenario_audio_mix_invariants_split_sht_persistence_and_legacy_serde_compat() {
    let ws = TempAudioScenarioDir::new("invariants_serde");
    let app = ShitateyaApp::new();
    let created = app
        .create_project(
            "Audio Mix Invariants".to_string(),
            CanvasSpec {
                width: 1280,
                height: 720,
                fps: 30,
                background_hex: "#101010".to_string(),
            },
            "gui",
        )
        .expect("project created");
    let project_id = created.document.id;
    let flows = app.timeline_flows();

    flows
        .add_clip(
            &project_id,
            "a_bgm",
            new_audio_clip(
                "clip_a1",
                "Track 1",
                Path::new("/tmp/virtual_bgm.wav"),
                0,
                2_000,
            ),
            ClipPlacementMode::Append,
        )
        .expect("clip added");

    // 1. Track audio mix invariants
    assert!(matches!(
        flows.set_track_audio_mix(&project_id, "a_bgm", -60.1, 0.0),
        Err(TimelineError::InvalidSpec(_))
    ));
    assert!(matches!(
        flows.set_track_audio_mix(&project_id, "a_bgm", 24.1, 0.0),
        Err(TimelineError::InvalidSpec(_))
    ));
    assert!(matches!(
        flows.set_track_audio_mix(&project_id, "a_bgm", f64::NAN, 0.0),
        Err(TimelineError::InvalidSpec(_))
    ));
    assert!(matches!(
        flows.set_track_audio_mix(&project_id, "a_bgm", 0.0, -1.01),
        Err(TimelineError::InvalidSpec(_))
    ));
    assert!(matches!(
        flows.set_track_audio_mix(&project_id, "a_bgm", 0.0, 1.01),
        Err(TimelineError::InvalidSpec(_))
    ));
    assert!(matches!(
        flows.set_track_audio_mix(&project_id, "a_bgm", 0.0, f64::INFINITY),
        Err(TimelineError::InvalidSpec(_))
    ));
    assert!(matches!(
        flows.set_track_audio_mix(&project_id, "v1", -6.0, 0.0),
        Err(TimelineError::InvalidSpec(_))
    ));
    assert!(matches!(
        flows.set_track_audio_mix(&project_id, "nonexistent", 0.0, 0.0),
        Err(TimelineError::TrackNotFound(_))
    ));

    // 2. Clip audio mix invariants
    assert!(matches!(
        flows.set_clip_audio_mix(&project_id, "clip_a1", -61.0, 0, 0),
        Err(TimelineError::InvalidSpec(_))
    ));
    assert!(matches!(
        flows.set_clip_audio_mix(&project_id, "clip_a1", 25.0, 0, 0),
        Err(TimelineError::InvalidSpec(_))
    ));
    assert!(matches!(
        flows.set_clip_audio_mix(&project_id, "clip_a1", 0.0, 1_200, 900),
        Err(TimelineError::InvalidSpec(_))
    ));
    assert!(matches!(
        flows.set_clip_audio_mix(&project_id, "missing_clip", 0.0, 100, 100),
        Err(TimelineError::ClipNotFound(_))
    ));

    // 3. Valid boundary settings + split_clip behavior
    flows
        .set_track_audio_mix(&project_id, "a_bgm", -9.5, -0.35)
        .expect("valid track mix succeeds");
    flows
        .set_clip_audio_mix(&project_id, "clip_a1", -4.5, 500, 400)
        .expect("valid clip mix succeeds");

    let (after_split, right_id) = flows
        .split_clip(
            &project_id,
            "a_bgm",
            "clip_a1",
            1_000,
            Some("clip_a1_right".to_string()),
        )
        .expect("split clip succeeds");
    assert_eq!(right_id, "clip_a1_right");
    let bgm_clips = &after_split
        .tracks
        .iter()
        .find(|t| t.id == "a_bgm")
        .unwrap()
        .clips;
    assert_eq!(bgm_clips.len(), 2);
    assert!((bgm_clips[0].audio_gain_db - (-4.5)).abs() < 1e-6);
    assert_eq!(bgm_clips[0].fade_in_ms, 500);
    assert_eq!(bgm_clips[0].fade_out_ms, 0);
    assert!((bgm_clips[1].audio_gain_db - (-4.5)).abs() < 1e-6);
    assert_eq!(bgm_clips[1].fade_in_ms, 0);
    assert_eq!(bgm_clips[1].fade_out_ms, 400);

    // 4. .sht persistence round-trip preserves track gain/pan and clip gain/fades
    let sht_path = ws.path("audio_mix_project.sht");
    let saved = app
        .save_project_to_path(&project_id, sht_path.to_str().expect("utf8 path"))
        .expect("save .sht succeeds");
    let reloaded_app = ShitateyaApp::new();
    let reopened = reloaded_app
        .open_project_from_path(saved.file_path.as_deref().unwrap(), "gui")
        .expect("reopen .sht succeeds");
    let reloaded_tl = reloaded_app
        .get_timeline(&reopened.document.id)
        .expect("reloaded timeline exists");
    let reloaded_bgm = reloaded_tl
        .tracks
        .iter()
        .find(|t| t.id == "a_bgm")
        .expect("a_bgm restored");
    assert!((reloaded_bgm.gain_db - (-9.5)).abs() < 1e-6);
    assert!((reloaded_bgm.pan - (-0.35)).abs() < 1e-6);
    assert_eq!(reloaded_bgm.clips[0].fade_in_ms, 500);
    assert_eq!(reloaded_bgm.clips[1].fade_out_ms, 400);
    assert!((reloaded_bgm.clips[1].audio_gain_db - (-4.5)).abs() < 1e-6);

    // 5. Legacy JSON backward compatibility: missing new fields default cleanly to 0.0 / 0
    let legacy_json = r#"{
        "project_id": "legacy_proj",
        "width": 1920,
        "height": 1080,
        "fps": 30,
        "active_mix_preset": "full_mix",
        "tracks": [
            {
                "id": "a_bgm",
                "name": "BGM",
                "kind": "audio_bgm",
                "muted": false,
                "solo": false,
                "visible": true,
                "volume_db": -3.0,
                "clips": [
                    {
                        "id": "legacy_clip",
                        "name": "Legacy BGM",
                        "source_path": "/tmp/legacy.wav",
                        "start_ms": 0,
                        "duration_ms": 4000,
                        "source_in_ms": 0,
                        "transform": {
                            "crop_x": 0.0, "crop_y": 0.0, "crop_width": 1.0, "crop_height": 1.0,
                            "zoom": 1.0, "pan_x": 0.0, "pan_y": 0.0, "rotation_deg": 0.0, "opacity": 1.0
                        },
                        "adjustment": {
                            "exposure": 0.0, "contrast": 0.0, "highlights": 0.0, "shadows": 0.0,
                            "saturation": 0.0, "temperature": 0.0, "tint": 0.0
                        },
                        "transition_in": null,
                        "keyframes": [],
                        "effects": [],
                        "volume_db": -2.0,
                        "muted": false
                    }
                ],
                "subtitle_cues": []
            }
        ],
        "ducking_rules": [],
        "revision": 1
    }"#;
    let parsed: TimelineSequence =
        serde_json::from_str(legacy_json).expect("legacy TimelineSequence JSON must deserialize");
    assert_eq!(parsed.tracks[0].gain_db, 0.0);
    assert_eq!(parsed.tracks[0].pan, 0.0);
    assert_eq!(parsed.tracks[0].clips[0].audio_gain_db, 0.0);
    assert_eq!(parsed.tracks[0].clips[0].fade_in_ms, 0);
    assert_eq!(parsed.tracks[0].clips[0].fade_out_ms, 0);
    assert_eq!(parsed.tracks[0].effective_gain_db(), -3.0);
    assert_eq!(parsed.tracks[0].clips[0].effective_audio_gain_db(), -2.0);
}
