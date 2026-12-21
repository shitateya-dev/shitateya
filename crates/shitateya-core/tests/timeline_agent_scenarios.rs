use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{json, Value};
use shitateya_core::app::{CoreError, ShitateyaApp};
use shitateya_core::features::agent_bridge::application::flows::McpDispatchFlow;
use shitateya_core::features::agent_bridge::application::ports::McpToolExecutorPort;
use shitateya_core::features::agent_bridge::domain::AgentBridgeError;
use shitateya_core::features::project::domain::{
    CanvasSpec, ColorAdjustment, LayerKind, WorkspaceMode,
};
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipTransform, DuckingRule, LyricsCue, TimelineClip,
    TimelineError, TimelineSequence, TrackKind, TransitionKind, TransitionSpec, VideoExportSpec,
};

fn ffmpeg_available() -> bool {
    Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success())
}

fn generate_test_media(dir: &Path) -> (PathBuf, PathBuf, PathBuf, PathBuf, PathBuf) {
    fs::create_dir_all(dir).expect("create temp media dir");
    let base_video = dir.join("base_video.mp4");
    let collage_photo = dir.join("collage_photo.png");
    let bgm_wav = dir.join("bgm.wav");
    let voice_wav = dir.join("ambient_voice.wav");
    let sfx_wav = dir.join("sfx_chime.wav");

    let run = |args: &[&str]| {
        let out = Command::new("ffmpeg")
            .args(args)
            .output()
            .expect("invoke ffmpeg to create fixture");
        assert!(
            out.status.success(),
            "ffmpeg fixture creation failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    };

    run(&[
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=duration=3:size=320x180:rate=24",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        base_video.to_str().expect("utf8"),
    ]);
    run(&[
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=#e07a5f:s=160x160:d=0.1",
        "-frames:v",
        "1",
        collage_photo.to_str().expect("utf8"),
    ]);
    run(&[
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=3",
        bgm_wav.to_str().expect("utf8"),
    ]);
    run(&[
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=880:duration=1",
        voice_wav.to_str().expect("utf8"),
    ]);
    run(&[
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=1320:duration=0.5",
        sfx_wav.to_str().expect("utf8"),
    ]);

    (base_video, collage_photo, bgm_wav, voice_wav, sfx_wav)
}

#[test]
fn scenario_timeline_photo_video_collage_ducking_and_music_only_export() {
    let work_dir = std::env::temp_dir().join(format!(
        "shitateya_timeline_scenario_{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&work_dir);

    let has_ffmpeg = ffmpeg_available();
    let (base_video, collage_photo, bgm_wav, voice_wav, sfx_wav) = if has_ffmpeg {
        generate_test_media(&work_dir)
    } else {
        (
            work_dir.join("virtual_base.mp4"),
            work_dir.join("virtual_photo.png"),
            work_dir.join("virtual_bgm.wav"),
            work_dir.join("virtual_voice.wav"),
            work_dir.join("virtual_sfx.wav"),
        )
    };

    let app = ShitateyaApp::new();
    let created = app
        .create_project(
            "Family Trip Reel".to_string(),
            CanvasSpec {
                width: 320,
                height: 568,
                fps: 24,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("project created");
    let project_id = created.document.id;

    app.set_workspace(&project_id, WorkspaceMode::Timeline, "gui")
        .expect("switched to timeline");
    app.add_timeline_track(
        &project_id,
        "v3".to_string(),
        "Video 3 (Photo Collage)".to_string(),
        TrackKind::Video,
        "gui",
    )
    .expect("added v3 track");

    // Base video on V1 with anti-head-cut crop, slight zoom, brighten shadows, and Fade in
    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "clip_base".to_string(),
            name: "Main Scene".to_string(),
            source_path: base_video.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 3_000,
            source_in_ms: 0,
            transform: ClipTransform {
                crop_x: 0.05,
                crop_y: 0.05,
                crop_width: 0.90,
                crop_height: 0.90,
                zoom: 1.1,
                pan_x: 0.0,
                pan_y: -0.04,
                opacity: 1.0,
            },
            adjustment: ClipColorAdjustment {
                exposure: 0.5,
                contrast: 0.12,
                shadows: 0.30,
                temperature: 0.15,
                ..ClipColorAdjustment::default()
            },
            transition_in: Some(TransitionSpec {
                kind: TransitionKind::Fade,
                duration_ms: 400,
            }),
            volume_db: 0.0,
            muted: false,
        },
        "gui",
    )
    .expect("v1 clip added");

    // Photo collage / PiP overlay on V2 with opacity and CrossDissolve
    app.add_timeline_clip(
        &project_id,
        "v2",
        TimelineClip {
            id: "clip_photo_pip".to_string(),
            name: "Memory Photo PiP".to_string(),
            source_path: collage_photo.to_string_lossy().to_string(),
            start_ms: 500,
            duration_ms: 2_000,
            source_in_ms: 0,
            transform: ClipTransform {
                zoom: 0.45,
                pan_x: 0.22,
                pan_y: -0.18,
                opacity: 0.90,
                ..ClipTransform::default()
            },
            adjustment: ClipColorAdjustment::default(),
            transition_in: Some(TransitionSpec {
                kind: TransitionKind::CrossDissolve,
                duration_ms: 350,
            }),
            volume_db: 0.0,
            muted: false,
        },
        "gui",
    )
    .expect("v2 photo PiP added");

    // Multi-track audio: A1 BGM, A2 Ambient voice (1.0s-2.0s), A3 SFX (2.2s-2.7s)
    app.add_timeline_clip(
        &project_id,
        "a_bgm",
        TimelineClip {
            id: "clip_bgm".to_string(),
            name: "Acoustic Theme".to_string(),
            source_path: bgm_wav.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 3_000,
            source_in_ms: 0,
            transform: ClipTransform::default(),
            adjustment: ClipColorAdjustment::default(),
            transition_in: None,
            volume_db: 0.0,
            muted: false,
        },
        "gui",
    )
    .expect("BGM clip added");

    app.add_timeline_clip(
        &project_id,
        "a_ambient",
        TimelineClip {
            id: "clip_voice".to_string(),
            name: "Cheers & Laughter".to_string(),
            source_path: voice_wav.to_string_lossy().to_string(),
            start_ms: 1_000,
            duration_ms: 1_000,
            source_in_ms: 0,
            transform: ClipTransform::default(),
            adjustment: ClipColorAdjustment::default(),
            transition_in: None,
            volume_db: 0.0,
            muted: false,
        },
        "gui",
    )
    .expect("ambient voice clip added");

    app.add_timeline_clip(
        &project_id,
        "a_sfx",
        TimelineClip {
            id: "clip_sfx".to_string(),
            name: "Shutter Click".to_string(),
            source_path: sfx_wav.to_string_lossy().to_string(),
            start_ms: 2_200,
            duration_ms: 500,
            source_in_ms: 0,
            transform: ClipTransform::default(),
            adjustment: ClipColorAdjustment::default(),
            transition_in: None,
            volume_db: -3.0,
            muted: false,
        },
        "gui",
    )
    .expect("SFX clip added");

    // Duck A1 BGM by -12 dB whenever A2 Ambient voice plays
    app.upsert_ducking_rule(
        &project_id,
        DuckingRule {
            id: "duck_bgm_on_voice".to_string(),
            trigger_track_id: "a_ambient".to_string(),
            target_track_id: "a_bgm".to_string(),
            attenuation_db: -12.0,
            attack_ms: 80,
            release_ms: 300,
            enabled: true,
        },
        "gui",
    )
    .expect("ducking rule configured");

    // Timed lyrics cues
    app.upsert_lyrics_cue(
        &project_id,
        "lyrics_1",
        LyricsCue {
            id: "cue_1".to_string(),
            start_ms: 200,
            end_ms: 1_500,
            text: "Walking together at sunset".to_string(),
        },
        "gui",
    )
    .expect("lyrics cue 1 added");
    app.upsert_lyrics_cue(
        &project_id,
        "lyrics_1",
        LyricsCue {
            id: "cue_2".to_string(),
            start_ms: 1_500,
            end_ms: 2_800,
            text: "Holding onto this moment".to_string(),
        },
        "gui",
    )
    .expect("lyrics cue 2 added");

    // Verify pure domain gain rules across FullMix / MusicOnly / VoiceOnly
    let seq = app.get_timeline(&project_id).expect("timeline loaded");
    assert_eq!(
        seq.effective_audio_gain_db("a_bgm", 500, AudioMixPreset::FullMix),
        Some(0.0)
    );
    assert_eq!(
        seq.effective_audio_gain_db("a_bgm", 1_500, AudioMixPreset::FullMix),
        Some(-12.0)
    );
    assert_eq!(
        seq.effective_audio_gain_db("a_ambient", 1_500, AudioMixPreset::FullMix),
        Some(0.0)
    );
    // In MusicOnly, ambient & SFX are muted and BGM ducking is lifted back to 0 dB
    assert_eq!(
        seq.effective_audio_gain_db("a_bgm", 1_500, AudioMixPreset::MusicOnly),
        Some(0.0)
    );
    assert_eq!(
        seq.effective_audio_gain_db("a_ambient", 1_500, AudioMixPreset::MusicOnly),
        None
    );
    assert_eq!(
        seq.effective_audio_gain_db("a_sfx", 2_300, AudioMixPreset::MusicOnly),
        None
    );
    // In VoiceOnly, only ambient voice remains audible
    assert_eq!(
        seq.effective_audio_gain_db("a_ambient", 1_500, AudioMixPreset::VoiceOnly),
        Some(0.0)
    );
    assert_eq!(
        seq.effective_audio_gain_db("a_bgm", 1_500, AudioMixPreset::VoiceOnly),
        None
    );

    // Export 1: FullMix with lyrics enabled
    let full_mp4 = work_dir.join("out_full_mix.mp4");
    let full_outcome = app
        .export_video(
            &project_id,
            &VideoExportSpec {
                output_path: full_mp4.to_string_lossy().to_string(),
                width: 320,
                height: 568,
                fps: 24,
                mix_preset: AudioMixPreset::FullMix,
                include_lyrics: true,
            },
        )
        .expect("FullMix export succeeds");

    assert_eq!(full_outcome.audible_track_ids.len(), 3);
    assert!(full_outcome
        .ffmpeg_filter_summary
        .contains("ducking_rules=1"));
    assert!(full_outcome.ffmpeg_filter_summary.contains("lyrics=true"));
    let full_args_joined = full_outcome.ffmpeg_args.join(" ");
    assert!(full_args_joined.contains("eval=frame"));
    assert!(full_args_joined.contains("colorbalance="));
    assert!(full_args_joined.contains("eq=brightness="));

    if has_ffmpeg {
        assert!(full_outcome.executed_ffmpeg);
        assert!(full_args_joined.contains("mov_text"));
        let bytes = fs::read(&full_mp4).expect("read FullMix MP4");
        assert!(bytes.len() > 1024, "FullMix MP4 should be non-trivial");
        assert_eq!(&bytes[4..8], b"ftyp", "FullMix output must be valid MP4");
    }

    // Export 2: Switch to MusicOnly (ambient & SFX excluded, BGM unducked) and lyrics OFF
    app.set_audio_mix_preset(&project_id, AudioMixPreset::MusicOnly, "gui")
        .expect("switched to MusicOnly");
    let music_mp4 = work_dir.join("out_music_only.mp4");
    let music_outcome = app
        .export_video(
            &project_id,
            &VideoExportSpec {
                output_path: music_mp4.to_string_lossy().to_string(),
                width: 320,
                height: 568,
                fps: 24,
                mix_preset: AudioMixPreset::MusicOnly,
                include_lyrics: false,
            },
        )
        .expect("MusicOnly export succeeds");

    assert_eq!(music_outcome.audible_track_ids, vec!["a_bgm".to_string()]);
    assert!(music_outcome
        .ffmpeg_filter_summary
        .contains("ducking_rules=0"));
    assert!(music_outcome.ffmpeg_filter_summary.contains("lyrics=false"));
    let music_args_joined = music_outcome.ffmpeg_args.join(" ");
    assert!(
        !music_args_joined.contains("ambient_voice.wav"),
        "MusicOnly must exclude ambient audio"
    );
    assert!(
        !music_args_joined.contains("eval=frame"),
        "MusicOnly must remove BGM ducking envelope"
    );
    assert!(
        !music_args_joined.contains("mov_text"),
        "include_lyrics=false must omit subtitle stream"
    );

    if has_ffmpeg {
        assert!(music_outcome.executed_ffmpeg);
        let bytes = fs::read(&music_mp4).expect("read MusicOnly MP4");
        assert!(bytes.len() > 1024, "MusicOnly MP4 should be non-trivial");
        assert_eq!(&bytes[4..8], b"ftyp", "MusicOnly output must be valid MP4");

        // Error path: mixing real existing media with a missing media file yields Export error
        app.add_timeline_clip(
            &project_id,
            "v3",
            TimelineClip {
                id: "clip_missing".to_string(),
                name: "Missing Photo".to_string(),
                source_path: work_dir
                    .join("does_not_exist.png")
                    .to_string_lossy()
                    .to_string(),
                start_ms: 0,
                duration_ms: 1_000,
                source_in_ms: 0,
                transform: ClipTransform::default(),
                adjustment: ClipColorAdjustment::default(),
                transition_in: None,
                volume_db: 0.0,
                muted: false,
            },
            "gui",
        )
        .expect("missing clip added");
        let missing_err = app.export_video(
            &project_id,
            &VideoExportSpec {
                output_path: work_dir
                    .join("should_fail.mp4")
                    .to_string_lossy()
                    .to_string(),
                width: 320,
                height: 568,
                fps: 24,
                mix_preset: AudioMixPreset::MusicOnly,
                include_lyrics: false,
            },
        );
        assert!(matches!(
            missing_err,
            Err(CoreError::Timeline(TimelineError::Export(_)))
        ));
    }

    // Switching back to FullMix preserves all original ducking rules non-destructively
    let restored_full = app
        .set_audio_mix_preset(&project_id, AudioMixPreset::FullMix, "gui")
        .expect("restored FullMix");
    assert_eq!(restored_full.ducking_rules.len(), 1);
    assert_eq!(
        restored_full
            .active_ducking_rules(AudioMixPreset::FullMix)
            .len(),
        1
    );

    let _ = fs::remove_dir_all(&work_dir);
}

struct CoreScenarioMcpExecutor<'a> {
    app: &'a ShitateyaApp,
}

impl CoreScenarioMcpExecutor<'_> {
    fn save_bundle(&self, project_id: &str, project_path: &str) -> Result<Value, AgentBridgeError> {
        let snap = self
            .app
            .get_project(project_id)
            .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
        let tl = self
            .app
            .get_timeline(project_id)
            .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
        let mut doc = serde_json::to_value(&snap.document)
            .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
        let tl_val =
            serde_json::to_value(&tl).map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
        if let Value::Object(ref mut map) = doc {
            map.insert("timeline".to_string(), tl_val);
        }
        let body = serde_json::to_string_pretty(&doc)
            .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
        fs::write(project_path, body).map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
        Ok(json!({
            "project_path": project_path,
            "project": snap.document,
            "timeline": tl,
        }))
    }

    fn load_bundle(&self, project_path: &str) -> Result<String, AgentBridgeError> {
        let snap = self
            .app
            .open_project_from_path(project_path, "agent:mcp")
            .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
        let raw = fs::read_to_string(project_path)
            .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
        if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&raw) {
            if let Some(tl_val) = map.get("timeline") {
                if let Ok(mut seq) = serde_json::from_value::<TimelineSequence>(tl_val.clone()) {
                    seq.project_id = snap.document.id.clone();
                    self.app
                        .timeline_flows()
                        .restore_timeline(seq)
                        .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                }
            }
        }
        Ok(snap.document.id)
    }
}

impl McpToolExecutorPort for CoreScenarioMcpExecutor<'_> {
    fn execute_tool(&self, tool_name: &str, args: &Value) -> Result<Value, AgentBridgeError> {
        let path = args["project_path"]
            .as_str()
            .ok_or_else(|| AgentBridgeError::InvalidRequest("Missing project_path".to_string()))?;
        match tool_name {
            "create_project" => {
                let name = args["name"].as_str().unwrap_or("Untitled").to_string();
                let created = self
                    .app
                    .create_project(
                        name,
                        CanvasSpec {
                            width: args["width"].as_u64().unwrap_or(1920) as u32,
                            height: args["height"].as_u64().unwrap_or(1080) as u32,
                            fps: args["fps"].as_u64().unwrap_or(30) as u32,
                            background_hex: "#18191c".to_string(),
                        },
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.save_bundle(&created.document.id, path)
            }
            "add_layer" => {
                let pid = self.load_bundle(path)?;
                let name = args["name"].as_str().unwrap_or("Layer").to_string();
                self.app
                    .add_layer(
                        &pid,
                        name,
                        LayerKind::Image,
                        args["source_path"].as_str().map(str::to_string),
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.save_bundle(&pid, path)
            }
            "apply_adjustment" => {
                let pid = self.load_bundle(path)?;
                self.app
                    .apply_master_adjustment(
                        &pid,
                        ColorAdjustment {
                            exposure: args["exposure"].as_f64().unwrap_or(0.0),
                            contrast: args["contrast"].as_f64().unwrap_or(0.0),
                            ..ColorAdjustment::default()
                        },
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.save_bundle(&pid, path)
            }
            "add_timeline_clip" => {
                let pid = self.load_bundle(path)?;
                let track_id = args["track_id"].as_str().unwrap_or("v1");
                self.app
                    .add_timeline_clip(
                        &pid,
                        track_id,
                        TimelineClip {
                            id: args["id"].as_str().unwrap_or("clip_1").to_string(),
                            name: args["name"].as_str().unwrap_or("Clip").to_string(),
                            source_path: args["source_path"]
                                .as_str()
                                .unwrap_or("/tmp/clip.mp4")
                                .to_string(),
                            start_ms: args["start_ms"].as_u64().unwrap_or(0) as u32,
                            duration_ms: args["duration_ms"].as_u64().unwrap_or(2000) as u32,
                            source_in_ms: 0,
                            transform: ClipTransform::default(),
                            adjustment: ClipColorAdjustment::default(),
                            transition_in: None,
                            volume_db: 0.0,
                            muted: false,
                        },
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.save_bundle(&pid, path)
            }
            "set_audio_mix_preset" => {
                let pid = self.load_bundle(path)?;
                let preset = match args["preset"].as_str().unwrap_or("full_mix") {
                    "music_only" => AudioMixPreset::MusicOnly,
                    "voice_only" => AudioMixPreset::VoiceOnly,
                    _ => AudioMixPreset::FullMix,
                };
                self.app
                    .set_audio_mix_preset(&pid, preset, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.save_bundle(&pid, path)
            }
            "inspect_project" => {
                let pid = self.load_bundle(path)?;
                self.save_bundle(&pid, path)
            }
            other => Err(AgentBridgeError::InvalidRequest(format!(
                "Unhandled tool in test executor: {other}"
            ))),
        }
    }
}

#[test]
fn scenario_mcp_tools_call_edit_and_reload_consistency() {
    let project_path = std::env::temp_dir().join(format!(
        "shitateya_mcp_reload_scenario_{}.json",
        std::process::id()
    ));
    let path_str = project_path.to_string_lossy().to_string();

    // 1. Agent edits project exclusively via MCP JSON-RPC 2.0 protocol
    let agent_app = ShitateyaApp::new();
    let executor = CoreScenarioMcpExecutor { app: &agent_app };
    let flow = McpDispatchFlow::new("shitateya", "0.0.1", &executor);

    let init = flow
        .handle_json_line(r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#)
        .expect("initialize returns payload");
    assert_eq!(init["result"]["protocolVersion"], "2024-11-05");
    assert_eq!(init["result"]["serverInfo"]["name"], "shitateya");

    assert!(flow
        .handle_json_line(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#)
        .is_none());

    let listed = flow
        .handle_json_line(r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#)
        .expect("tools/list responds");
    let tool_names: Vec<&str> = listed["result"]["tools"]
        .as_array()
        .expect("tools array")
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert_eq!(tool_names.len(), 19);
    for required in [
        "create_project",
        "inspect_project",
        "add_layer",
        "import_psd",
        "update_layer",
        "apply_adjustment",
        "apply_crop",
        "undo_project",
        "redo_project",
        "add_timeline_track",
        "add_timeline_clip",
        "update_clip_transform",
        "update_clip_adjustment",
        "set_clip_transition",
        "upsert_ducking_rule",
        "set_audio_mix_preset",
        "upsert_lyrics_cue",
        "export_image",
        "export_video",
    ] {
        assert!(
            tool_names.contains(&required),
            "Missing required MCP tool '{required}'"
        );
    }

    let send_call = |id: u32, name: &str, arguments: Value| {
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": { "name": name, "arguments": arguments }
        });
        let resp = flow
            .handle_json_line(&req.to_string())
            .expect("tools/call responds");
        assert_eq!(resp["result"]["isError"], false, "unexpected error: {resp}");
        resp["result"]["structuredContent"].clone()
    };

    send_call(
        3,
        "create_project",
        json!({ "project_path": path_str, "name": "AI Basted Film", "width": 1080, "height": 1920, "fps": 30 }),
    );
    send_call(
        4,
        "add_layer",
        json!({ "project_path": path_str, "name": "Cover Still", "source_path": "/tmp/cover.png" }),
    );
    send_call(
        5,
        "apply_adjustment",
        json!({ "project_path": path_str, "exposure": 0.65, "contrast": 0.2 }),
    );
    send_call(
        6,
        "add_timeline_clip",
        json!({ "project_path": path_str, "track_id": "v1", "id": "c1", "name": "Opening", "source_path": "/tmp/open.mp4", "start_ms": 0, "duration_ms": 5000 }),
    );
    send_call(
        7,
        "set_audio_mix_preset",
        json!({ "project_path": path_str, "preset": "music_only" }),
    );

    // Unknown tool produces clean MCP tool error without panicking
    let unknown_resp = flow
        .handle_json_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 99,
                "method": "tools/call",
                "params": { "name": "nonexistent_tool", "arguments": {} }
            })
            .to_string(),
        )
        .expect("unknown tool responds");
    assert_eq!(unknown_resp["result"]["isError"], true);

    // 2. Reload the saved JSON in a brand-new ShitateyaApp instance (simulating GUI live reload)
    let gui_app = ShitateyaApp::new();
    let reloaded_project = gui_app
        .open_project_from_path(&path_str, "gui")
        .expect("GUI opens agent-saved project JSON");
    assert_eq!(reloaded_project.document.name, "AI Basted Film");
    assert_eq!(reloaded_project.document.layers.len(), 1);
    assert_eq!(reloaded_project.document.layers[0].name, "Cover Still");
    assert!((reloaded_project.document.master_adjustment.exposure - 0.65).abs() < 1e-6);

    let raw_json: Value =
        serde_json::from_str(&fs::read_to_string(&project_path).expect("read saved json"))
            .expect("valid json");
    let persisted_timeline: TimelineSequence =
        serde_json::from_value(raw_json["timeline"].clone()).expect("timeline persisted in JSON");
    gui_app
        .timeline_flows()
        .restore_timeline(persisted_timeline)
        .expect("timeline hydrated");

    let reloaded_timeline = gui_app
        .get_timeline(&reloaded_project.document.id)
        .expect("reloaded timeline readable");
    assert_eq!(
        reloaded_timeline.active_mix_preset,
        AudioMixPreset::MusicOnly
    );
    assert_eq!(reloaded_timeline.total_duration_ms(), 5_000);
    let v1 = reloaded_timeline
        .tracks
        .iter()
        .find(|t| t.id == "v1")
        .expect("v1 track present");
    assert_eq!(v1.clips.len(), 1);
    assert_eq!(v1.clips[0].name, "Opening");

    let _ = fs::remove_file(&project_path);
}
