//! Integration scenarios for Issue #1223 Part 3:
//! End-to-end audio stem batch export from `.sht` projects via:
//! - `ShitateyaApp::export_audio_stems` (composition root bridge)
//! - CLI (`shitateya export-audio-stems` & `shitateya cli export-audio-stems`)
//! - MCP (`export_audio_stems` in compact / full / `--toolset audio`)
//! - Error contract mapping (`CoreError::AudioDsp` -> `AppError`)
//! - Non-destructive rejections, WAV-only FFmpeg independence, `.sht` immutability.

use std::collections::BTreeMap;
use std::f64::consts::PI;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{json, Value};
use shitateya_core::app::{CoreError, ProjectStemExportOptions, ShitateyaApp};
use shitateya_core::features::agent_bridge::domain::McpToolExposureConfig;
use shitateya_core::features::audio_dsp::domain::{
    decode_wav_pcm, encode_wav_pcm, AudioDspError, StemBitDepth, StemDuckingMode, StemRole,
    StemSoloPolicy,
};
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::application::flows::TrackStatePatch;
use shitateya_core::features::timeline::domain::{
    AudioEqSpec, AudioSplitEdit, ClipAudioDspSpec, ClipColorAdjustment, ClipPlacementMode,
    ClipTransform, DuckingRule, TimelineClip, TrackKind, VoiceCleanupSpec,
};
use shitateya_lib::contracts::AppError;
use shitateya_lib::headless::{save_project_bundle, McpSession};

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

fn temp_test_dir(label: &str) -> PathBuf {
    let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "shitateya_stems_1223_{label}_{}_{seq}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn bin_path() -> &'static str {
    env!("CARGO_BIN_EXE_shitateya")
}

fn write_sine_wav(path: &Path, sample_rate_hz: u32, duration_sec: f64, freq_hz: f64, amp: f64) {
    let frames = (f64::from(sample_rate_hz) * duration_sec).round() as usize;
    let mut pcm = Vec::with_capacity(frames * 2);
    for i in 0..frames {
        let t = i as f64 / f64::from(sample_rate_hz);
        let sample = (amp * (2.0 * PI * freq_hz * t).sin()) as f32;
        pcm.push(sample);
        pcm.push(sample);
    }
    let wav = encode_wav_pcm(&pcm, sample_rate_hz, StemBitDepth::Pcm24).expect("encode wav");
    fs::write(path, wav).expect("write wav");
}

fn rms_of_pcm(samples: &[f32]) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum_sq: f64 = samples.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
    (sum_sq / samples.len() as f64).sqrt()
}

fn rms_slice_stereo(samples: &[f32], sample_rate_hz: u32, start_ms: u64, end_ms: u64) -> f64 {
    let s = (start_ms as usize * sample_rate_hz as usize / 1000).min(samples.len() / 2);
    let e = (end_ms as usize * sample_rate_hz as usize / 1000).min(samples.len() / 2);
    if e <= s {
        return 0.0;
    }
    rms_of_pcm(&samples[s * 2..e * 2])
}

struct StemFixture {
    _dir: PathBuf,
    dir: PathBuf,
    project_path: PathBuf,
    dialogue_wav: PathBuf,
    bgm_wav: PathBuf,
    sfx_wav: PathBuf,
    ambience_wav: PathBuf,
    dialogue_track_id: String,
    bgm_track_id: String,
    sfx_track_id: String,
    ambience_track_id: String,
}

fn default_canvas() -> CanvasSpec {
    CanvasSpec {
        width: 1920,
        height: 1080,
        fps: 30,
        background_hex: "#18191c".to_string(),
    }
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

fn create_4stem_project(label: &str, project_name: &str, ambience_name: &str) -> StemFixture {
    let dir = temp_test_dir(label);
    let dialogue_wav = dir.join("dialogue.wav");
    let bgm_wav = dir.join("bgm.wav");
    let sfx_wav = dir.join("sfx.wav");
    let ambience_wav = dir.join("ambience.wav");

    write_sine_wav(&dialogue_wav, 48_000, 1.0, 440.0, 0.20);
    write_sine_wav(&bgm_wav, 48_000, 1.0, 220.0, 0.15);
    write_sine_wav(&sfx_wav, 48_000, 1.0, 880.0, 0.10);
    write_sine_wav(&ambience_wav, 48_000, 1.0, 330.0, 0.08);

    let app = ShitateyaApp::with_in_memory_presets();
    let snap = app
        .create_project(project_name.to_string(), default_canvas(), "test")
        .expect("create project");
    let pid = snap.document.id.clone();

    let seq = app.get_timeline(&pid).expect("get timeline");
    let existing_tracks = seq.tracks;
    let dialogue_track_id = existing_tracks
        .iter()
        .find(|t| t.kind == TrackKind::AudioAmbient)
        .expect("default ambient/voice track")
        .id
        .clone();
    let bgm_track_id = existing_tracks
        .iter()
        .find(|t| t.kind == TrackKind::AudioBgm)
        .expect("default bgm track")
        .id
        .clone();

    // Add dedicated SFX and Ambience tracks.
    let sfx_track_id = "track_sfx".to_string();
    app.add_timeline_track(
        &pid,
        sfx_track_id.clone(),
        "効果音 SFX".to_string(),
        TrackKind::AudioSfx,
        "test",
    )
    .expect("add sfx track");

    let ambience_track_id = "track_amb".to_string();
    app.add_timeline_track(
        &pid,
        ambience_track_id.clone(),
        ambience_name.to_string(),
        TrackKind::AudioAmbient,
        "test",
    )
    .expect("add ambience track");

    app.add_timeline_clip(
        &pid,
        &dialogue_track_id,
        make_clip("c_dlg", "ナレーション", &dialogue_wav, 0, 1_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add dialogue clip");
    app.add_timeline_clip(
        &pid,
        &bgm_track_id,
        make_clip("c_bgm", "BGMループ", &bgm_wav, 0, 1_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add bgm clip");
    app.add_timeline_clip(
        &pid,
        &sfx_track_id,
        make_clip("c_sfx", "効果音1", &sfx_wav, 0, 1_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add sfx clip");
    app.add_timeline_clip(
        &pid,
        &ambience_track_id,
        make_clip("c_amb", "環境音1", &ambience_wav, 0, 1_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add ambience clip");

    let project_path = dir.join("project.sht");
    save_project_bundle(&app, &pid, &project_path.to_string_lossy()).expect("save .sht");

    StemFixture {
        _dir: dir.clone(),
        dir,
        project_path,
        dialogue_wav,
        bgm_wav,
        sfx_wav,
        ambience_wav,
        dialogue_track_id,
        bgm_track_id,
        sfx_track_id,
        ambience_track_id,
    }
}

fn run_cmd(args: &[&str], env_overrides: &[(&str, &str)]) -> Output {
    let mut cmd = Command::new(bin_path());
    cmd.args(args);
    for &(k, v) in env_overrides {
        cmd.env(k, v);
    }
    cmd.output().expect("spawn shitateya binary")
}

fn run_mcp_stdio(cli_args: &[&str], lines: &[Value]) -> (Output, Vec<Value>) {
    let mut cmd = Command::new(bin_path());
    cmd.arg("mcp")
        .args(cli_args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().expect("spawn mcp");
    {
        let stdin = child.stdin.as_mut().expect("stdin");
        for line in lines {
            writeln!(stdin, "{line}").expect("write jsonrpc line");
        }
    }
    let out = child.wait_with_output().expect("wait mcp");
    let stdout = String::from_utf8_lossy(&out.stdout);
    let parsed: Vec<Value> = stdout
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).expect("valid jsonrpc response line"))
        .collect();
    (out, parsed)
}

#[test]
fn s1_cli_export_audio_stems_presets_parity_and_ffmpeg_free_wav() {
    let fx = create_4stem_project("s1_cli", "広告作品", "環境音 Ambience");
    let before_sht_bytes = fs::read(&fx.project_path).expect("read .sht before");

    // 1. Top-level CLI with --no-normalize --no-limiter and disabled FFmpeg env (WAV-only path).
    let out_linear = fx.dir.join("out_linear");
    let out = run_cmd(
        &[
            "export-audio-stems",
            "--project",
            fx.project_path.to_str().unwrap(),
            "--output-dir",
            out_linear.to_str().unwrap(),
            "--stems",
            "dialogue,bgm,sfx,ambience,full_mix,me_mix",
            "--bit-depth",
            "24",
            "--sample-rate",
            "48000",
            "--no-normalize",
            "--no-limiter",
            "--json",
        ],
        &[
            ("SHITATEYA_FFMPEG_PATH", "/nonexistent/ffmpeg"),
            ("SHITATEYA_FFPROBE_PATH", "/nonexistent/ffprobe"),
        ],
    );
    assert_eq!(
        out.status.code(),
        Some(0),
        "stdout={} stderr={}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    let parsed: Value = serde_json::from_slice(&out.stdout).expect("valid RFC 8259 JSON");
    assert_eq!(parsed["rendered_wav_count"], 6);
    assert_eq!(parsed["checksheet"]["overall_pass"], true);
    assert_eq!(parsed["checksheet"]["bit_depth"], 24);
    assert_eq!(parsed["checksheet"]["sample_rate_hz"], 48_000);
    assert!(
        parsed["checksheet"]["full_mix_linear_sum_diff"]
            .as_f64()
            .unwrap()
            <= 1e-5
    );
    assert!(
        parsed["checksheet"]["me_mix_linear_sum_diff"]
            .as_f64()
            .unwrap()
            <= 1e-5
    );
    for stem in parsed["checksheet"]["stems"].as_array().unwrap() {
        assert_eq!(stem["leakage_max_abs"].as_f64().unwrap(), 0.0);
        assert_eq!(stem["pass"], true);
    }

    // Verify all 6 WAVs + 3 checksheets exist and checksheets redact local paths.
    let wav_paths = parsed["written_wav_paths"].as_array().unwrap();
    let sheet_paths = parsed["written_checksheet_paths"].as_array().unwrap();
    assert_eq!(wav_paths.len(), 6);
    assert_eq!(sheet_paths.len(), 3);
    for p in wav_paths {
        let wav_bytes = fs::read(p.as_str().unwrap()).expect("read exported wav");
        let decoded = decode_wav_pcm(&wav_bytes, 64 * 1024 * 1024).expect("decode exported wav");
        assert_eq!(decoded.sample_rate_hz, 48_000);
        assert_eq!(decoded.frames(), 48_000);
        assert!(decoded.samples.iter().all(|s| s.is_finite()));
    }
    for p in sheet_paths {
        let text = fs::read_to_string(p.as_str().unwrap()).expect("read checksheet");
        assert!(!text.contains("/Users/"));
        assert!(!text.contains("/home/"));
        assert!(!text.contains("file://"));
        assert!(!text.contains("NaN"));
        assert!(!text.contains("Infinity"));
    }

    // 2. `shitateya cli export-audio-stems` with broadcast preset + negative flags (`-14` and `=-1.5`).
    let out_preset = fx.dir.join("out_preset");
    let out2 = run_cmd(
        &[
            "cli",
            "export-audio-stems",
            "--project",
            fx.project_path.to_str().unwrap(),
            "--output-dir",
            out_preset.to_str().unwrap(),
            "--preset",
            "me_international",
            "--bit-depth",
            "16",
            "--target-lufs",
            "-14",
            "--ceiling-dbtp=-1.5",
            "--json",
        ],
        &[],
    );
    assert_eq!(
        out2.status.code(),
        Some(0),
        "stderr={}",
        String::from_utf8_lossy(&out2.stderr)
    );
    let parsed2: Value = serde_json::from_slice(&out2.stdout).expect("valid preset json");
    assert_eq!(parsed2["checksheet"]["preset_id"], "me_international");
    assert_eq!(parsed2["checksheet"]["bit_depth"], 16);
    assert_eq!(parsed2["rendered_wav_count"], 6);
    for stem in parsed2["checksheet"]["stems"].as_array().unwrap() {
        assert_eq!(stem["target_lufs"].as_f64(), Some(-14.0));
        let dbtp = stem["post_quant_true_peak_dbtp"].as_f64().unwrap();
        assert!(dbtp <= -1.5, "expected dbtp <= -1.5, got {dbtp}");
    }

    // 3. `.sht` file must remain byte-for-byte unchanged.
    let after_sht_bytes = fs::read(&fx.project_path).expect("read .sht after");
    assert_eq!(before_sht_bytes, after_sht_bytes);

    // 4. `cli info` lists `export-audio-stems`.
    let info_out = run_cmd(&["cli", "info"], &[]);
    assert_eq!(info_out.status.code(), Some(0));
    let info_json: Value = serde_json::from_slice(&info_out.stdout).expect("info json");
    assert!(info_json["commands"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c == "export-audio-stems"));

    let _ = fs::remove_dir_all(&fx.dir);
}

#[test]
fn s2_timeline_semantics_roles_solo_ducking_and_fail_closed_guards() {
    let dir = temp_test_dir("s2_sem");
    let voice_wav = dir.join("voice.wav");
    let bgm_wav = dir.join("bgm.wav");
    let amb_wav = dir.join("amb.wav");
    write_sine_wav(&voice_wav, 48_000, 1.0, 440.0, 0.25);
    write_sine_wav(&bgm_wav, 48_000, 1.5, 220.0, 0.25);
    write_sine_wav(&amb_wav, 48_000, 1.0, 330.0, 0.15);

    let app = ShitateyaApp::with_in_memory_presets();
    let snap = app
        .create_project("CON".to_string(), default_canvas(), "test") // Windows reserved name -> fallback "project"
        .expect("create project");
    let pid = snap.document.id.clone();
    let seq = app.get_timeline(&pid).expect("get timeline");
    let amb_voice_id = seq
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::AudioAmbient)
        .unwrap()
        .id
        .clone();
    let bgm_id = seq
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::AudioBgm)
        .unwrap()
        .id
        .clone();
    let amb_dup_id = "track_amb_dup".to_string();
    app.add_timeline_track(
        &pid,
        amb_dup_id.clone(),
        "Ambient / Voice".to_string(),
        TrackKind::AudioAmbient,
        "test",
    )
    .expect("add ambiguous track");

    app.add_timeline_clip(
        &pid,
        &amb_voice_id,
        make_clip("c_voice", "セリフ", &voice_wav, 250, 750),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("voice clip");
    app.add_timeline_clip(
        &pid,
        &bgm_id,
        make_clip("c_bgm_s2", "BGM", &bgm_wav, 0, 1_500),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("bgm clip");
    app.add_timeline_clip(
        &pid,
        &amb_dup_id,
        make_clip("c_amb_s2", "環境音", &amb_wav, 0, 1_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("amb clip");

    // Set solo=true on BGM track; default ignore_solo must preserve dialogue AND ducking!
    app.set_track_state(
        &pid,
        &bgm_id,
        TrackStatePatch {
            muted: None,
            solo: Some(true),
            visible: None,
            volume_db: None,
        },
        "test",
    )
    .expect("set bgm solo");
    app.upsert_ducking_rule(
        &pid,
        DuckingRule {
            id: "duck_1".to_string(),
            trigger_track_id: amb_voice_id.clone(),
            target_track_id: bgm_id.clone(),
            attenuation_db: -12.0,
            attack_ms: 0,
            release_ms: 0,
            enabled: true,
        },
        "test",
    )
    .expect("add ducking rule");

    // 1. Without role_override, `"Ambient / Voice"` is classified fail-closed to dialogue w/ ambiguous_match.
    let out_post = dir.join("out_post");
    let opts_post = ProjectStemExportOptions {
        output_dir: out_post.clone(),
        roles: Some(vec![StemRole::Dialogue, StemRole::Bgm, StemRole::MeMix]),
        bit_depth: Some(StemBitDepth::Pcm24),
        sample_rate_hz: Some(48_000),
        solo_policy: Some(StemSoloPolicy::IgnoreSolo),
        ducking_mode: Some(StemDuckingMode::PostDucking),
        normalize_enabled: Some(false),
        limiter_enabled: Some(false),
        ..ProjectStemExportOptions::default()
    };
    let post = app
        .export_audio_stems(&pid, &opts_post)
        .expect("export post ducking");
    // Windows reserved project name "CON" fell back to safe "project_*".
    assert!(post.checksheet.stems[0].file_name.starts_with("project_"));
    let amb_cls = post
        .checksheet
        .classifications
        .iter()
        .find(|c| c.track_id == amb_dup_id)
        .unwrap();
    assert_eq!(amb_cls.role, StemRole::Dialogue);
    assert!(amb_cls.ambiguous_match);
    assert!(post
        .checksheet
        .global_warnings
        .iter()
        .any(|w| w.contains("solo_conflict_ignored")));

    // Compare ducked vs un-ducked BGM region (400..800 ms during voice trigger).
    let bgm_post_wav = fs::read(&post.written_wav_paths[1]).unwrap();
    let bgm_post_pcm = decode_wav_pcm(&bgm_post_wav, 64 * 1024 * 1024).unwrap();
    let rms_during_voice = rms_slice_stereo(&bgm_post_pcm.samples, 48_000, 400, 800);
    let rms_after_voice = rms_slice_stereo(&bgm_post_pcm.samples, 48_000, 1_100, 1_400);
    assert!(
        rms_during_voice < rms_after_voice * 0.35,
        "expected ducking under IgnoreSolo: during={rms_during_voice} after={rms_after_voice}"
    );

    // 2. With role_override -> ambience, `amb_dup_id` enters ambience & me_mix!
    let out_ov = dir.join("out_override");
    let mut role_overrides = BTreeMap::new();
    role_overrides.insert(amb_dup_id.clone(), StemRole::Ambience);
    let opts_ov = ProjectStemExportOptions {
        output_dir: out_ov,
        roles: Some(vec![
            StemRole::Dialogue,
            StemRole::Bgm,
            StemRole::Ambience,
            StemRole::MeMix,
        ]),
        ducking_mode: Some(StemDuckingMode::PreDucking),
        normalize_enabled: Some(false),
        limiter_enabled: Some(false),
        role_overrides,
        ..ProjectStemExportOptions::default()
    };
    let ov = app
        .export_audio_stems(&pid, &opts_ov)
        .expect("export override");
    let amb_ov_cls = ov
        .checksheet
        .classifications
        .iter()
        .find(|c| c.track_id == amb_dup_id)
        .unwrap();
    assert_eq!(amb_ov_cls.role, StemRole::Ambience);
    assert!(amb_ov_cls.manual_override);
    let bgm_pre_pcm = decode_wav_pcm(
        &fs::read(&ov.written_wav_paths[1]).unwrap(),
        64 * 1024 * 1024,
    )
    .unwrap();
    let rms_pre_during = rms_slice_stereo(&bgm_pre_pcm.samples, 48_000, 400, 800);
    assert!(
        rms_pre_during > rms_during_voice * 2.5,
        "pre_ducking should be unducked: pre={rms_pre_during} post={rms_during_voice}"
    );

    // 3. Fail-closed: non-BGM ducking rule target rejected without creating output_dir.
    app.upsert_ducking_rule(
        &pid,
        DuckingRule {
            id: "duck_bad".to_string(),
            trigger_track_id: amb_voice_id.clone(),
            target_track_id: amb_dup_id.clone(),
            attenuation_db: -6.0,
            attack_ms: 0,
            release_ms: 0,
            enabled: true,
        },
        "test",
    )
    .expect("add non-bgm ducking");
    let bad_dir = dir.join("should_not_exist_bad_duck");
    let mut ov_bad = BTreeMap::new();
    ov_bad.insert(amb_dup_id.clone(), StemRole::Ambience);
    let err = app
        .export_audio_stems(
            &pid,
            &ProjectStemExportOptions {
                output_dir: bad_dir.clone(),
                role_overrides: ov_bad,
                ..ProjectStemExportOptions::default()
            },
        )
        .unwrap_err();
    assert!(err.to_string().contains("BGM"), "unexpected err: {err}");
    assert!(!bad_dir.exists());

    // 4. Fail-closed: active VoiceCleanupSpec rejected without creating output_dir.
    let app_vc = ShitateyaApp::with_in_memory_presets();
    let snap_vc = app_vc
        .create_project("VC Test".to_string(), default_canvas(), "test")
        .unwrap();
    let pid_vc = snap_vc.document.id;
    let seq_vc = app_vc.get_timeline(&pid_vc).unwrap();
    let vc_tid = seq_vc
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::AudioAmbient)
        .unwrap()
        .id
        .clone();
    app_vc
        .add_timeline_clip(
            &pid_vc,
            &vc_tid,
            make_clip("c_vc", "voice", &voice_wav, 0, 1_000),
            ClipPlacementMode::Exact,
            "test",
        )
        .unwrap();
    app_vc
        .set_track_voice_cleanup(
            &pid_vc,
            "master",
            Some(VoiceCleanupSpec::from_preset("interview_indoor").unwrap()),
            "test",
        )
        .unwrap();
    let vc_out = dir.join("should_not_exist_vc");
    let vc_err = app_vc
        .export_audio_stems(
            &pid_vc,
            &ProjectStemExportOptions {
                output_dir: vc_out.clone(),
                ..ProjectStemExportOptions::default()
            },
        )
        .unwrap_err();
    assert!(
        vc_err.to_string().contains("VoiceCleanupSpec"),
        "unexpected err: {vc_err}"
    );
    assert!(!vc_out.exists());

    // 5. Fail-closed: active ClipAudioDspSpec rejected without creating output_dir.
    let app_dsp = ShitateyaApp::with_in_memory_presets();
    let snap_dsp = app_dsp
        .create_project("DSP Test".to_string(), default_canvas(), "test")
        .unwrap();
    let pid_dsp = snap_dsp.document.id;
    let seq_dsp = app_dsp.get_timeline(&pid_dsp).unwrap();
    let dsp_tid = seq_dsp
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::AudioAmbient)
        .unwrap()
        .id
        .clone();
    app_dsp
        .add_timeline_clip(
            &pid_dsp,
            &dsp_tid,
            make_clip("c_dsp", "voice", &voice_wav, 0, 1_000),
            ClipPlacementMode::Exact,
            "test",
        )
        .unwrap();
    let eq = AudioEqSpec {
        enabled: true,
        mid_gain_db: 3.0,
        ..AudioEqSpec::default()
    };
    app_dsp
        .set_clip_audio_dsp(
            &pid_dsp,
            "c_dsp",
            ClipAudioDspSpec {
                eq,
                ..ClipAudioDspSpec::default()
            },
            "test",
        )
        .unwrap();
    let dsp_out = dir.join("should_not_exist_dsp");
    let dsp_err = app_dsp
        .export_audio_stems(
            &pid_dsp,
            &ProjectStemExportOptions {
                output_dir: dsp_out.clone(),
                ..ProjectStemExportOptions::default()
            },
        )
        .unwrap_err();
    assert!(
        dsp_err.to_string().contains("ClipAudioDspSpec"),
        "unexpected err: {dsp_err}"
    );
    assert!(!dsp_out.exists());

    // 6. AudioSplitEdit combined gain at boundary (+48 dB passes) + fade inheritance.
    let app_sp = ShitateyaApp::with_in_memory_presets();
    let snap_sp = app_sp
        .create_project("Split Test".to_string(), default_canvas(), "test")
        .unwrap();
    let pid_sp = snap_sp.document.id;
    let seq_sp = app_sp.get_timeline(&pid_sp).unwrap();
    let vid_tid = seq_sp
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::Video)
        .unwrap()
        .id
        .clone();
    app_sp
        .add_timeline_clip(
            &pid_sp,
            &vid_tid,
            make_clip("c_vid", "vid", &voice_wav, 0, 1_000),
            ClipPlacementMode::Exact,
            "test",
        )
        .unwrap();
    app_sp
        .set_clip_audio_mix(&pid_sp, "c_vid", 24.0, 0, 0, "test")
        .unwrap();
    app_sp
        .set_audio_split_edit(
            &pid_sp,
            AudioSplitEdit {
                clip_id: "c_vid".to_string(),
                audio_lead_in_ms: 0,
                audio_trail_out_ms: 0,
                detached: true,
                detached_start_ms: Some(0),
                detached_duration_ms: Some(1_000),
                audio_source_path: Some(voice_wav.to_string_lossy().to_string()),
                audio_gain_db: 24.0,
                fade_in_ms: 0,
                fade_out_ms: 0,
                muted: false,
            },
            "test",
        )
        .unwrap();
    // Push clip volume_db too? Clip effective_audio_gain_db = volume_db + audio_gain_db.
    // Max combined gain with AudioSplitEdit is already tested if volume_db > 0, so also test explicit override error.
    let sp_out = dir.join("out_split_ok");
    let sp_ok = app_sp
        .export_audio_stems(
            &pid_sp,
            &ProjectStemExportOptions {
                output_dir: sp_out,
                roles: Some(vec![StemRole::Dialogue]),
                normalize_enabled: Some(false),
                limiter_enabled: Some(false),
                ..ProjectStemExportOptions::default()
            },
        )
        .expect("48.0 dB combined gain should pass");
    assert_eq!(sp_ok.rendered_wav_count, 1);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn s3_mcp_discovery_full_toolset_audio_and_strict_rejections() {
    let fx = create_4stem_project("s3_mcp", "MCPテスト", "環境音");
    let out_dir = fx.dir.join("mcp_out");

    // 1. Compact mode discovery + call_tool + direct call.
    let app = ShitateyaApp::with_in_memory_presets();
    let compact = McpSession::new(&app);
    let list_compact = compact
        .handle_line(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }).to_string())
        .unwrap();
    let compact_tools = list_compact["result"]["tools"].as_array().unwrap();
    assert_eq!(compact_tools.len(), 10);
    assert!(list_compact.to_string().len() <= 12_000);

    let search = compact
        .handle_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "search_tools", "arguments": { "query": "ステム" } }
            })
            .to_string(),
        )
        .unwrap();
    let search_text = search["result"]["content"][0]["text"].as_str().unwrap();
    assert!(search_text.contains("export_audio_stems"), "{search_text}");

    let desc = compact
        .handle_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "describe_tool", "arguments": { "name": "export_audio_stems" } }
            })
            .to_string(),
        )
        .unwrap();
    let desc_text = desc["result"]["content"][0]["text"].as_str().unwrap();
    let desc_json: Value = serde_json::from_str(desc_text).unwrap();
    assert_eq!(desc_json["category"], "audio");

    let called = compact
        .handle_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "call_tool",
                    "arguments": {
                        "name": "export_audio_stems",
                        "arguments": {
                            "project_path": fx.project_path.to_str().unwrap(),
                            "output_dir": out_dir.to_str().unwrap(),
                            "preset": "broadcast",
                            "stems": ["dialogue", "bgm", "full_mix"],
                            "role_overrides": { fx.ambience_track_id.clone(): "ambience" }
                        }
                    }
                }
            })
            .to_string(),
        )
        .unwrap();
    assert_eq!(called["result"]["isError"], false, "{called}");
    let call_payload: Value =
        serde_json::from_str(called["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(call_payload["rendered_wav_count"], 3);
    assert_eq!(call_payload["checksheet"]["preset_id"], "broadcast_cm");

    // 2. Unknown key / invalid enum / path traversal must fail without creating output_dir.
    for (id, bad_args) in [
        (
            10,
            json!({
                "project_path": fx.project_path.to_str().unwrap(),
                "output_dir": fx.dir.join("bad_unknown").to_str().unwrap(),
                "unknown_flag": true
            }),
        ),
        (
            11,
            json!({
                "project_path": fx.project_path.to_str().unwrap(),
                "output_dir": fx.dir.join("bad_tpl").to_str().unwrap(),
                "filename_template": "../escape_{role}.wav"
            }),
        ),
        (
            12,
            json!({
                "project_path": fx.project_path.to_str().unwrap(),
                "output_dir": fx.dir.join("bad_role").to_str().unwrap(),
                "role_overrides": { fx.bgm_track_id.clone(): "full_mix" }
            }),
        ),
        (
            13,
            json!({
                "project_path": fx.project_path.to_str().unwrap(),
                "output_dir": fx.dir.join("bad_track").to_str().unwrap(),
                "role_overrides": { "no_such_track": "bgm" }
            }),
        ),
        (
            14,
            json!({
                "project_path": fx.project_path.to_str().unwrap(),
                "output_dir": fx.dir.join("bad_contra").to_str().unwrap(),
                "normalize_enabled": false,
                "target_lufs": -14.0
            }),
        ),
    ] {
        let resp = compact
            .handle_line(
                &json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "method": "tools/call",
                    "params": { "name": "export_audio_stems", "arguments": bad_args }
                })
                .to_string(),
            )
            .unwrap();
        assert_eq!(resp["result"]["isError"], true, "id={id} resp={resp}");
        assert!(
            !Path::new(bad_args["output_dir"].as_str().unwrap()).exists(),
            "failed call id={id} must not create output_dir"
        );
    }

    // 3. Full mode = 150 tools; --toolset audio = 3 meta + 10 audio = 13 tools.
    let full = McpSession::with_exposure(&app, McpToolExposureConfig::full());
    let full_list = full
        .handle_line(&json!({ "jsonrpc": "2.0", "id": 20, "method": "tools/list" }).to_string())
        .unwrap();
    assert_eq!(full_list["result"]["tools"].as_array().unwrap().len(), 150);

    let (ts_out, ts_lines) = run_mcp_stdio(
        &["--toolset", "audio"],
        &[json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })],
    );
    assert_eq!(ts_out.status.code(), Some(0));
    let audio_tools = ts_lines[0]["result"]["tools"].as_array().unwrap();
    assert_eq!(audio_tools.len(), 13, "3 meta + 10 audio = 13");
    assert!(audio_tools
        .iter()
        .any(|t| t["name"] == "export_audio_stems"));

    // 4. CLI syntax errors exit with code 2.
    let bad_cli = run_cmd(&["export-audio-stems", "--unknown-flag"], &[]);
    assert_eq!(bad_cli.status.code(), Some(2));
    let dup_cli = run_cmd(
        &[
            "export-audio-stems",
            "--project",
            "a.sht",
            "--project",
            "b.sht",
            "--output-dir",
            "out",
        ],
        &[],
    );
    assert_eq!(dup_cli.status.code(), Some(2));

    // 5. Hardlink collision against input WAV is rejected without overwriting input.
    #[cfg(unix)]
    {
        let collision_dir = fx.dir.join("collision_out");
        fs::create_dir_all(&collision_dir).unwrap();
        let target = collision_dir.join("dialogue.wav");
        fs::hard_link(&fx.dialogue_wav, &target).unwrap();
        let orig_bytes = fs::read(&fx.dialogue_wav).unwrap();
        let col_res = run_cmd(
            &[
                "export-audio-stems",
                "--project",
                fx.project_path.to_str().unwrap(),
                "--output-dir",
                collision_dir.to_str().unwrap(),
                "--stems",
                "dialogue",
                "--filename-template",
                "{role}.wav",
            ],
            &[],
        );
        assert_eq!(col_res.status.code(), Some(1));
        assert_eq!(fs::read(&fx.dialogue_wav).unwrap(), orig_bytes);
    }

    // 6. CoreError::AudioDsp -> AppError contract mapping parity.
    assert!(matches!(
        AppError::from(CoreError::AudioDsp(AudioDspError::InvalidConfig(
            "x".into()
        ))),
        AppError::InvalidInput(_)
    ));
    assert!(matches!(
        AppError::from(CoreError::AudioDsp(AudioDspError::PresetNotFound(
            "x".into()
        ))),
        AppError::NotFound(_)
    ));
    assert!(matches!(
        AppError::from(CoreError::AudioDsp(AudioDspError::EngineUnavailable(
            "x".into()
        ))),
        AppError::IoError(_)
    ));
    assert!(matches!(
        AppError::from(CoreError::AudioDsp(AudioDspError::ProcessingFailed(
            "x".into()
        ))),
        AppError::ExportError(_)
    ));

    // Unused fields kept explicit for readability.
    let _ = (
        &fx.dialogue_track_id,
        &fx.sfx_track_id,
        &fx.bgm_wav,
        &fx.sfx_wav,
        &fx.ambience_wav,
    );

    let _ = fs::remove_dir_all(&fx.dir);
}

#[test]
fn s4_audit_regressions_split_inactive_nonwav_dsp_solo_and_cli() {
    let dir = temp_test_dir("s4_audit");
    let voice_wav = dir.join("voice.wav");
    let bgm_wav = dir.join("bgm.wav");
    let bgm2_wav = dir.join("bgm2.wav");
    write_sine_wav(&voice_wav, 48_000, 1.0, 440.0, 0.25);
    write_sine_wav(&bgm_wav, 48_000, 1.0, 220.0, 0.20);
    write_sine_wav(&bgm2_wav, 48_000, 1.0, 277.18, 0.20);

    // 1. Disabled ClipAudioDspSpec (enabled: false with non-default slider) MUST PASS;
    //    inactive muted track with non-WAV (.mp3) MUST NOT fail on WAV-only FFmpeg-free run!
    let app = ShitateyaApp::with_in_memory_presets();
    let snap = app
        .create_project("Audit1".to_string(), default_canvas(), "test")
        .unwrap();
    let pid = snap.document.id.clone();
    let seq = app.get_timeline(&pid).unwrap();
    let dlg_tid = seq
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::AudioAmbient)
        .unwrap()
        .id
        .clone();
    let bgm_tid = seq
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::AudioBgm)
        .unwrap()
        .id
        .clone();
    let inactive_mp3_tid = "track_muted_mp3".to_string();
    app.add_timeline_track(
        &pid,
        inactive_mp3_tid.clone(),
        "BGM Alt".to_string(),
        TrackKind::AudioBgm,
        "test",
    )
    .unwrap();
    app.set_track_state(
        &pid,
        &inactive_mp3_tid,
        TrackStatePatch {
            muted: Some(true),
            solo: None,
            visible: None,
            volume_db: None,
        },
        "test",
    )
    .unwrap();
    let fake_mp3 = dir.join("muted_alt.mp3");
    fs::write(&fake_mp3, b"not decoded because muted").unwrap();
    app.add_timeline_clip(
        &pid,
        &dlg_tid,
        make_clip("c_dlg_ok", "voice", &voice_wav, 0, 1_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .unwrap();
    app.add_timeline_clip(
        &pid,
        &bgm_tid,
        make_clip("c_bgm_ok", "bgm", &bgm_wav, 0, 1_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .unwrap();
    // Muted clip inside active track must be excluded.
    let mut muted_clip = make_clip("c_muted", "muted", &bgm2_wav, 0, 1_000);
    muted_clip.muted = true;
    app.add_timeline_clip(&pid, &bgm_tid, muted_clip, ClipPlacementMode::Exact, "test")
        .unwrap();
    app.add_timeline_clip(
        &pid,
        &inactive_mp3_tid,
        make_clip("c_mp3_muted", "alt_bgm", &fake_mp3, 0, 1_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .unwrap();
    // Disabled EQ with non-default gain passes cleanly.
    app.set_clip_audio_dsp(
        &pid,
        "c_dlg_ok",
        ClipAudioDspSpec {
            eq: AudioEqSpec {
                enabled: false,
                mid_gain_db: 5.0,
                ..AudioEqSpec::default()
            },
            ..ClipAudioDspSpec::default()
        },
        "test",
    )
    .unwrap();

    let proj_path = dir.join("audit1.sht");
    save_project_bundle(&app, &pid, &proj_path.to_string_lossy()).unwrap();

    let out_text = dir.join("out_text");
    let text_res = run_cmd(
        &[
            "export-audio-stems",
            "--project",
            proj_path.to_str().unwrap(),
            "--output-dir",
            out_text.to_str().unwrap(),
            "--stems",
            "dialogue,bgm,full_mix",
            "--no-normalize",
            "--no-limiter",
        ],
        &[
            ("SHITATEYA_FFMPEG_PATH", "/nonexistent/ffmpeg"),
            ("SHITATEYA_FFPROBE_PATH", "/nonexistent/ffprobe"),
        ],
    );
    assert_eq!(
        text_res.status.code(),
        Some(0),
        "stdout={} stderr={}",
        String::from_utf8_lossy(&text_res.stdout),
        String::from_utf8_lossy(&text_res.stderr)
    );
    let stdout_text = String::from_utf8_lossy(&text_res.stdout);
    assert!(stdout_text.contains("Exported 3 WAV stem(s)"));
    assert!(stdout_text.contains("overall_pass=true"));
    assert!(stdout_text.contains("checksheet:"));

    // 2. Duplicate --json returns exit code 2, --help returns exit code 0.
    let dup_json = run_cmd(
        &[
            "export-audio-stems",
            "--project",
            proj_path.to_str().unwrap(),
            "--output-dir",
            dir.join("never").to_str().unwrap(),
            "--json",
            "--json",
        ],
        &[],
    );
    assert_eq!(dup_json.status.code(), Some(2));
    let help_res = run_cmd(&["export-audio-stems", "--help"], &[]);
    assert_eq!(help_res.status.code(), Some(0));
    assert!(String::from_utf8_lossy(&help_res.stdout).contains("--output-dir"));

    // 3. RespectSolo producing empty_after_solo still exits 0 with overall_pass=false.
    app.set_track_state(
        &pid,
        &dlg_tid,
        TrackStatePatch {
            muted: None,
            solo: Some(true),
            visible: None,
            volume_db: None,
        },
        "test",
    )
    .unwrap();
    save_project_bundle(&app, &pid, &proj_path.to_string_lossy()).unwrap();
    let out_solo = dir.join("out_solo");
    let solo_res = run_cmd(
        &[
            "export-audio-stems",
            "--project",
            proj_path.to_str().unwrap(),
            "--output-dir",
            out_solo.to_str().unwrap(),
            "--stems",
            "dialogue,bgm",
            "--solo-policy",
            "respect",
            "--json",
        ],
        &[],
    );
    assert_eq!(solo_res.status.code(), Some(0));
    let solo_json: Value = serde_json::from_slice(&solo_res.stdout).unwrap();
    assert_eq!(solo_json["checksheet"]["overall_pass"], false);
    assert!(solo_json["checksheet"]["stems"][1]["failure_reasons"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r == "empty_after_solo"));

    // 4. AudioSplitEdit: attached (detached=false) respects parent video visibility/mute;
    //    detached=true survives hidden parent; RespectSolo isolates solo vs non-solo video tracks;
    //    combined gain > +48.0 dB rejected!
    let app_sp = ShitateyaApp::with_in_memory_presets();
    let snap_sp = app_sp
        .create_project("SplitAudit".to_string(), default_canvas(), "test")
        .unwrap();
    let pid_sp = snap_sp.document.id;
    let seq_sp = app_sp.get_timeline(&pid_sp).unwrap();
    let v1 = seq_sp
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::Video)
        .unwrap()
        .id
        .clone();
    let v2 = "track_v2".to_string();
    app_sp
        .add_timeline_track(
            &pid_sp,
            v2.clone(),
            "V2".to_string(),
            TrackKind::Video,
            "test",
        )
        .unwrap();
    app_sp
        .add_timeline_clip(
            &pid_sp,
            &v1,
            make_clip("c_v1", "v1_clip", &voice_wav, 0, 1_000),
            ClipPlacementMode::Exact,
            "test",
        )
        .unwrap();
    app_sp
        .add_timeline_clip(
            &pid_sp,
            &v2,
            make_clip("c_v2", "v2_clip", &bgm_wav, 0, 1_000),
            ClipPlacementMode::Exact,
            "test",
        )
        .unwrap();
    // Hide V1: attached split edit on V1 must be excluded!
    app_sp
        .set_track_state(
            &pid_sp,
            &v1,
            TrackStatePatch {
                muted: None,
                solo: None,
                visible: Some(false),
                volume_db: None,
            },
            "test",
        )
        .unwrap();
    app_sp
        .set_audio_split_edit(
            &pid_sp,
            AudioSplitEdit {
                clip_id: "c_v1".to_string(),
                audio_lead_in_ms: 0,
                audio_trail_out_ms: 0,
                detached: false,
                detached_start_ms: None,
                detached_duration_ms: None,
                audio_source_path: Some(voice_wav.to_string_lossy().to_string()),
                audio_gain_db: 0.0,
                fade_in_ms: 0,
                fade_out_ms: 0,
                muted: false,
            },
            "test",
        )
        .unwrap();
    // V2 muted split edit must also be excluded -> no audible clips left!
    app_sp
        .set_audio_split_edit(
            &pid_sp,
            AudioSplitEdit {
                clip_id: "c_v2".to_string(),
                audio_lead_in_ms: 0,
                audio_trail_out_ms: 0,
                detached: false,
                detached_start_ms: None,
                detached_duration_ms: None,
                audio_source_path: Some(bgm_wav.to_string_lossy().to_string()),
                audio_gain_db: 0.0,
                fade_in_ms: 0,
                fade_out_ms: 0,
                muted: true,
            },
            "test",
        )
        .unwrap();
    let hidden_out = dir.join("should_not_exist_hidden_split");
    let hidden_err = app_sp
        .export_audio_stems(
            &pid_sp,
            &ProjectStemExportOptions {
                output_dir: hidden_out.clone(),
                roles: Some(vec![StemRole::Dialogue]),
                ..ProjectStemExportOptions::default()
            },
        )
        .unwrap_err();
    assert!(!hidden_out.exists(), "unexpected ok/dir: {hidden_err}");

    // Flip V1 split edit to detached=true -> survives hidden V1!
    app_sp
        .set_audio_split_edit(
            &pid_sp,
            AudioSplitEdit {
                clip_id: "c_v1".to_string(),
                audio_lead_in_ms: 0,
                audio_trail_out_ms: 0,
                detached: true,
                detached_start_ms: Some(0),
                detached_duration_ms: Some(1_000),
                audio_source_path: Some(voice_wav.to_string_lossy().to_string()),
                audio_gain_db: 0.0,
                fade_in_ms: 0,
                fade_out_ms: 0,
                muted: false,
            },
            "test",
        )
        .unwrap();
    let det_out = dir.join("out_detached_ok");
    let det_ok = app_sp
        .export_audio_stems(
            &pid_sp,
            &ProjectStemExportOptions {
                output_dir: det_out,
                roles: Some(vec![StemRole::Dialogue]),
                normalize_enabled: Some(false),
                limiter_enabled: Some(false),
                ..ProjectStemExportOptions::default()
            },
        )
        .expect("detached split survives hidden parent");
    assert_eq!(det_ok.rendered_wav_count, 1);

    // Unmute V2 split (solo=false) while V1 has solo=true -> RespectSolo must exclude V2 split!
    app_sp
        .set_track_state(
            &pid_sp,
            &v1,
            TrackStatePatch {
                muted: None,
                solo: Some(true),
                visible: None,
                volume_db: None,
            },
            "test",
        )
        .unwrap();
    app_sp
        .set_audio_split_edit(
            &pid_sp,
            AudioSplitEdit {
                clip_id: "c_v2".to_string(),
                audio_lead_in_ms: 0,
                audio_trail_out_ms: 0,
                detached: true,
                detached_start_ms: Some(0),
                detached_duration_ms: Some(1_000),
                audio_source_path: Some(bgm_wav.to_string_lossy().to_string()),
                audio_gain_db: 0.0,
                fade_in_ms: 0,
                fade_out_ms: 0,
                muted: false,
            },
            "test",
        )
        .unwrap();
    let solo_sp_out = dir.join("out_split_solo");
    let solo_sp_res = app_sp
        .export_audio_stems(
            &pid_sp,
            &ProjectStemExportOptions {
                output_dir: solo_sp_out,
                roles: Some(vec![StemRole::Dialogue]),
                solo_policy: Some(StemSoloPolicy::RespectSolo),
                normalize_enabled: Some(false),
                limiter_enabled: Some(false),
                ..ProjectStemExportOptions::default()
            },
        )
        .expect("solo split export");
    let solo_sp_pcm = decode_wav_pcm(
        &fs::read(&solo_sp_res.written_wav_paths[0]).unwrap(),
        64 * 1024 * 1024,
    )
    .unwrap();
    let v1_ref_pcm = decode_wav_pcm(&fs::read(&voice_wav).unwrap(), 64 * 1024 * 1024).unwrap();
    let max_diff = solo_sp_pcm
        .samples
        .iter()
        .zip(v1_ref_pcm.samples.iter())
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f32, f32::max);
    assert!(
        max_diff < 1e-4,
        "V2 non-solo split leaked into V1 solo export: max_diff={max_diff}"
    );

    // Combined AudioSplitEdit gain > +48.0 dB (volume_db=24 + audio_gain_db=24 + edit=1 = 49 dB) -> rejected!
    let app_over = ShitateyaApp::with_in_memory_presets();
    let snap_over = app_over
        .create_project("Over48".to_string(), default_canvas(), "test")
        .unwrap();
    let pid_over = snap_over.document.id;
    let v_over = app_over
        .get_timeline(&pid_over)
        .unwrap()
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::Video)
        .unwrap()
        .id
        .clone();
    let mut over_clip = make_clip("c_over", "over", &voice_wav, 0, 1_000);
    over_clip.volume_db = 24.0;
    over_clip.audio_gain_db = 24.0;
    app_over
        .add_timeline_clip(
            &pid_over,
            &v_over,
            over_clip,
            ClipPlacementMode::Exact,
            "test",
        )
        .unwrap();
    app_over
        .set_audio_split_edit(
            &pid_over,
            AudioSplitEdit {
                clip_id: "c_over".to_string(),
                audio_lead_in_ms: 0,
                audio_trail_out_ms: 0,
                detached: true,
                detached_start_ms: Some(0),
                detached_duration_ms: Some(1_000),
                audio_source_path: Some(voice_wav.to_string_lossy().to_string()),
                audio_gain_db: 1.0,
                fade_in_ms: 0,
                fade_out_ms: 0,
                muted: false,
            },
            "test",
        )
        .unwrap();
    let over_out = dir.join("should_not_exist_over48");
    let over_err = app_over
        .export_audio_stems(
            &pid_over,
            &ProjectStemExportOptions {
                output_dir: over_out.clone(),
                ..ProjectStemExportOptions::default()
            },
        )
        .unwrap_err();
    assert!(over_err.to_string().contains("48.0"), "err={over_err}");
    assert!(!over_out.exists());

    // 5. Multiple active BGM tracks with subset ducking warning (`ducking_bus_wide`)
    //    + non-dialogue trigger warning (`non_dialogue_ducking_trigger`).
    let app_w = ShitateyaApp::with_in_memory_presets();
    let snap_w = app_w
        .create_project("WarnTest".to_string(), default_canvas(), "test")
        .unwrap();
    let pid_w = snap_w.document.id;
    let seq_w = app_w.get_timeline(&pid_w).unwrap();
    let b1 = seq_w
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::AudioBgm)
        .unwrap()
        .id
        .clone();
    let b2 = "track_b2".to_string();
    let sfx_t = "track_sfx_trig".to_string();
    app_w
        .add_timeline_track(
            &pid_w,
            b2.clone(),
            "BGM 2".to_string(),
            TrackKind::AudioBgm,
            "test",
        )
        .unwrap();
    app_w
        .add_timeline_track(
            &pid_w,
            sfx_t.clone(),
            "SFX".to_string(),
            TrackKind::AudioSfx,
            "test",
        )
        .unwrap();
    app_w
        .add_timeline_clip(
            &pid_w,
            &b1,
            make_clip("cb1", "b1", &bgm_wav, 0, 1_000),
            ClipPlacementMode::Exact,
            "test",
        )
        .unwrap();
    app_w
        .add_timeline_clip(
            &pid_w,
            &b2,
            make_clip("cb2", "b2", &bgm2_wav, 0, 1_000),
            ClipPlacementMode::Exact,
            "test",
        )
        .unwrap();
    app_w
        .add_timeline_clip(
            &pid_w,
            &sfx_t,
            make_clip("cs1", "s1", &voice_wav, 0, 500),
            ClipPlacementMode::Exact,
            "test",
        )
        .unwrap();
    app_w
        .upsert_ducking_rule(
            &pid_w,
            DuckingRule {
                id: "duck_sfx_b1".to_string(),
                trigger_track_id: sfx_t,
                target_track_id: b1,
                attenuation_db: -6.0,
                attack_ms: 0,
                release_ms: 0,
                enabled: true,
            },
            "test",
        )
        .unwrap();
    let warn_res = app_w
        .export_audio_stems(
            &pid_w,
            &ProjectStemExportOptions {
                output_dir: dir.join("out_warn"),
                roles: Some(vec![StemRole::Bgm, StemRole::Sfx]),
                normalize_enabled: Some(false),
                limiter_enabled: Some(false),
                ..ProjectStemExportOptions::default()
            },
        )
        .expect("warn export");
    assert!(warn_res
        .checksheet
        .global_warnings
        .iter()
        .any(|w| w.contains("ducking_bus_wide")));
    assert!(warn_res
        .checksheet
        .global_warnings
        .iter()
        .any(|w| w.contains("non_dialogue_ducking_trigger")));

    // 6. Track-level VoiceCleanupSpec rejected; output_dir symlink / regular file rejected.
    let app_tvc = ShitateyaApp::with_in_memory_presets();
    let snap_tvc = app_tvc
        .create_project("TrackVC".to_string(), default_canvas(), "test")
        .unwrap();
    let pid_tvc = snap_tvc.document.id;
    let dlg_tvc = app_tvc
        .get_timeline(&pid_tvc)
        .unwrap()
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::AudioAmbient)
        .unwrap()
        .id
        .clone();
    app_tvc
        .add_timeline_clip(
            &pid_tvc,
            &dlg_tvc,
            make_clip("ctvc", "v", &voice_wav, 0, 1_000),
            ClipPlacementMode::Exact,
            "test",
        )
        .unwrap();
    app_tvc
        .set_track_voice_cleanup(
            &pid_tvc,
            &dlg_tvc,
            Some(VoiceCleanupSpec::from_preset("interview_indoor").unwrap()),
            "test",
        )
        .unwrap();
    let tvc_out = dir.join("should_not_exist_tvc");
    assert!(app_tvc
        .export_audio_stems(
            &pid_tvc,
            &ProjectStemExportOptions {
                output_dir: tvc_out.clone(),
                ..ProjectStemExportOptions::default()
            },
        )
        .is_err());
    assert!(!tvc_out.exists());

    // Non-unity speed rejected.
    let app_spd = ShitateyaApp::with_in_memory_presets();
    let snap_spd = app_spd
        .create_project("SpeedReject".to_string(), default_canvas(), "test")
        .unwrap();
    let pid_spd = snap_spd.document.id;
    let dlg_spd = app_spd
        .get_timeline(&pid_spd)
        .unwrap()
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::AudioAmbient)
        .unwrap()
        .id
        .clone();
    let mut fast_clip = make_clip("cspd", "fast", &voice_wav, 0, 1_000);
    fast_clip
        .effects
        .push(shitateya_core::features::timeline::domain::EffectSpec {
            id: "ef_spd".to_string(),
            kind: shitateya_core::features::timeline::domain::EffectKind::Speed,
            intensity: 1.5,
            secondary: None,
            enabled: true,
            color_hex: None,
        });
    app_spd
        .add_timeline_clip(
            &pid_spd,
            &dlg_spd,
            fast_clip,
            ClipPlacementMode::Exact,
            "test",
        )
        .unwrap();
    let spd_out = dir.join("should_not_exist_spd");
    let spd_err = app_spd
        .export_audio_stems(
            &pid_spd,
            &ProjectStemExportOptions {
                output_dir: spd_out.clone(),
                ..ProjectStemExportOptions::default()
            },
        )
        .unwrap_err();
    assert!(spd_err.to_string().contains("speed"), "err={spd_err}");
    assert!(!spd_out.exists());

    // output_dir pointing to regular file rejected.
    let reg_file = dir.join("not_a_dir");
    fs::write(&reg_file, b"hello").unwrap();
    assert!(app
        .export_audio_stems(
            &pid,
            &ProjectStemExportOptions {
                output_dir: reg_file.clone(),
                ..ProjectStemExportOptions::default()
            },
        )
        .is_err());
    assert_eq!(fs::read(&reg_file).unwrap(), b"hello");

    // output_dir symlink rejected on Unix.
    #[cfg(unix)]
    {
        let real_dir = dir.join("real_out");
        fs::create_dir_all(&real_dir).unwrap();
        let sym_dir = dir.join("sym_out");
        std::os::unix::fs::symlink(&real_dir, &sym_dir).unwrap();
        assert!(app
            .export_audio_stems(
                &pid,
                &ProjectStemExportOptions {
                    output_dir: sym_dir,
                    ..ProjectStemExportOptions::default()
                },
            )
            .is_err());
        assert!(fs::read_dir(&real_dir).unwrap().next().is_none());
    }

    // 7. Solo silent video track + non-solo WAV under RespectSolo MUST fail (never revive non-solo).
    if Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|o| o.status.success())
    {
        let silent_mp4 = dir.join("silent.mp4");
        let gen = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=64x64:d=0.5",
                "-an",
                silent_mp4.to_str().unwrap(),
            ])
            .output()
            .expect("ffmpeg silent mp4");
        if gen.status.success() {
            let app_sv = ShitateyaApp::with_in_memory_presets();
            let snap_sv = app_sv
                .create_project("SilentSolo".to_string(), default_canvas(), "test")
                .unwrap();
            let pid_sv = snap_sv.document.id;
            let seq_sv = app_sv.get_timeline(&pid_sv).unwrap();
            let v_sv = seq_sv
                .tracks
                .iter()
                .find(|t| t.kind == TrackKind::Video)
                .unwrap()
                .id
                .clone();
            let b_sv = seq_sv
                .tracks
                .iter()
                .find(|t| t.kind == TrackKind::AudioBgm)
                .unwrap()
                .id
                .clone();
            app_sv
                .add_timeline_clip(
                    &pid_sv,
                    &v_sv,
                    make_clip("csv", "silent", &silent_mp4, 0, 500),
                    ClipPlacementMode::Exact,
                    "test",
                )
                .unwrap();
            app_sv
                .add_timeline_clip(
                    &pid_sv,
                    &b_sv,
                    make_clip("cbsv", "bgm", &bgm_wav, 0, 1_000),
                    ClipPlacementMode::Exact,
                    "test",
                )
                .unwrap();
            app_sv
                .set_track_state(
                    &pid_sv,
                    &v_sv,
                    TrackStatePatch {
                        muted: None,
                        solo: Some(true),
                        visible: None,
                        volume_db: None,
                    },
                    "test",
                )
                .unwrap();
            let sv_out = dir.join("should_not_exist_sv");
            assert!(
                app_sv
                    .export_audio_stems(
                        &pid_sv,
                        &ProjectStemExportOptions {
                            output_dir: sv_out.clone(),
                            solo_policy: Some(StemSoloPolicy::RespectSolo),
                            ..ProjectStemExportOptions::default()
                        },
                    )
                    .is_err(),
                "solo silent video must NOT revive non-solo BGM under RespectSolo"
            );
            assert!(!sv_out.exists());
        }

        // Corrupt .mp4 MUST fail (never treated as silent video).
        let corrupt_mp4 = dir.join("corrupt.mp4");
        fs::write(&corrupt_mp4, b"not a valid mp4 container").unwrap();
        let app_bad = ShitateyaApp::with_in_memory_presets();
        let snap_bad = app_bad
            .create_project("CorruptVid".to_string(), default_canvas(), "test")
            .unwrap();
        let pid_bad = snap_bad.document.id;
        let v_bad = app_bad
            .get_timeline(&pid_bad)
            .unwrap()
            .tracks
            .iter()
            .find(|t| t.kind == TrackKind::Video)
            .unwrap()
            .id
            .clone();
        app_bad
            .add_timeline_clip(
                &pid_bad,
                &v_bad,
                make_clip("cbad", "corrupt", &corrupt_mp4, 0, 500),
                ClipPlacementMode::Exact,
                "test",
            )
            .unwrap();
        let bad_out = dir.join("should_not_exist_corrupt");
        assert!(app_bad
            .export_audio_stems(
                &pid_bad,
                &ProjectStemExportOptions {
                    output_dir: bad_out.clone(),
                    ..ProjectStemExportOptions::default()
                },
            )
            .is_err());
        assert!(!bad_out.exists());

        // Real non-WAV (.flac) audio decodes and exports cleanly!
        let flac_path = dir.join("tone.flac");
        let gen_flac = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-i",
                voice_wav.to_str().unwrap(),
                flac_path.to_str().unwrap(),
            ])
            .output()
            .expect("ffmpeg flac");
        if gen_flac.status.success() {
            let app_fl = ShitateyaApp::with_in_memory_presets();
            let snap_fl = app_fl
                .create_project("FlacTest".to_string(), default_canvas(), "test")
                .unwrap();
            let pid_fl = snap_fl.document.id;
            let t_fl = app_fl
                .get_timeline(&pid_fl)
                .unwrap()
                .tracks
                .iter()
                .find(|t| t.kind == TrackKind::AudioAmbient)
                .unwrap()
                .id
                .clone();
            app_fl
                .add_timeline_clip(
                    &pid_fl,
                    &t_fl,
                    make_clip("cfl", "flac", &flac_path, 0, 1_000),
                    ClipPlacementMode::Exact,
                    "test",
                )
                .unwrap();
            let fl_res = app_fl
                .export_audio_stems(
                    &pid_fl,
                    &ProjectStemExportOptions {
                        output_dir: dir.join("out_flac"),
                        roles: Some(vec![StemRole::Dialogue]),
                        normalize_enabled: Some(false),
                        limiter_enabled: Some(false),
                        ..ProjectStemExportOptions::default()
                    },
                )
                .expect("non-WAV FLAC export");
            assert_eq!(fl_res.rendered_wav_count, 1);
            assert!(fl_res.checksheet.overall_pass);
        }
    }

    let _ = fs::remove_dir_all(&dir);
}
