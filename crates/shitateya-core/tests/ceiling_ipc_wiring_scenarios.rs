use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::agent_bridge::application::flows::McpDispatchFlow;
use shitateya_core::features::agent_bridge::application::ports::McpToolExecutorPort;
use shitateya_core::features::agent_bridge::domain::AgentBridgeError;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::adapters::BeatDetectionAdapter;
use shitateya_core::features::timeline::domain::{
    AdjustmentClip, AudioMixPreset, AudioSplitEdit, BeatDetectionOptions, ClipColorAdjustment,
    ClipPlacementMode, ClipTransform, SpeedKeyframe, SpeedRampSegment, SpeedRampSpec,
    StyledTransitionSpec, TimelineClip, TimelineMarker, TimelineMarkerKind, TransitionStyle,
    VideoExportSpec,
};

static SCENARIO_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempCeilingWorkspace {
    root: PathBuf,
}

impl TempCeilingWorkspace {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_ceiling_ipc_wiring_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp workspace created");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempCeilingWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

/// Synthesizes a 4-second 120 BPM (500ms interval) percussive click WAV file in
/// pure Rust so `BeatDetectionAdapter` exercises real FFmpeg PCM decoding.
fn write_120_bpm_click_wav(path: &Path) {
    let sample_rate: u32 = 22_050;
    let total_seconds = 4u32;
    let num_samples = (sample_rate * total_seconds) as usize;
    let mut pcm: Vec<i16> = vec![0; num_samples];

    for beat_idx in 0..8usize {
        let beat_start = beat_idx * (sample_rate as usize / 2); // 500ms intervals
        let click_len = (sample_rate as usize) / 40; // 25ms percussive burst
        for offset in 0..click_len {
            let idx = beat_start + offset;
            if idx >= num_samples {
                break;
            }
            let env = 1.0 - (offset as f64 / click_len as f64);
            let t = offset as f64 / f64::from(sample_rate);
            let sample = (2.0 * std::f64::consts::PI * 880.0 * t).sin() * env * 0.92;
            pcm[idx] = (sample * f64::from(i16::MAX)) as i16;
        }
    }

    let data_bytes = (pcm.len() * 2) as u32;
    let mut wav = Vec::with_capacity(44 + data_bytes as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&1u16.to_le_bytes()); // mono
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());
    for s in pcm {
        wav.extend_from_slice(&s.to_le_bytes());
    }
    fs::write(path, wav).expect("120 BPM WAV fixture written");
}

fn generate_solid_video_with_tone(path: &Path, color: &str, freq_hz: u32, duration_sec: u32) {
    let status = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            &format!("color=c={color}:s=320x180:r=24:d={duration_sec}"),
            "-f",
            "lavfi",
            "-i",
            &format!("sine=frequency={freq_hz}:sample_rate=44100:duration={duration_sec}"),
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-shortest",
            path.to_str().expect("utf8 path"),
        ])
        .status()
        .expect("ffmpeg invoked for video fixture");
    assert!(status.success(), "ffmpeg fixture generation failed");
}

fn make_clip(
    id: &str,
    name: &str,
    source_path: &str,
    start_ms: u32,
    duration_ms: u32,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: source_path.to_string(),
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

struct CeilingBatchExecutor<'a> {
    app: &'a ShitateyaApp,
}

impl McpToolExecutorPort for CeilingBatchExecutor<'_> {
    fn execute_tool(&self, tool_name: &str, args: &Value) -> Result<Value, AgentBridgeError> {
        let path = args["project_path"].as_str().unwrap_or_default();
        match tool_name {
            "create_project" => {
                let created = self
                    .app
                    .create_project(
                        args["name"].as_str().unwrap_or("Ceiling Batch").to_string(),
                        CanvasSpec {
                            width: args["width"].as_u64().unwrap_or(320) as u32,
                            height: args["height"].as_u64().unwrap_or(180) as u32,
                            fps: args["fps"].as_u64().unwrap_or(24) as u32,
                            background_hex: "#141518".to_string(),
                        },
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .save_project_to_path(&created.document.id, path)
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "project_id": created.document.id }))
            }
            "add_timeline_clip" => {
                let snap = self
                    .app
                    .open_project_from_path(path, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .add_timeline_clip(
                        &snap.document.id,
                        args["track_id"].as_str().unwrap_or("v1"),
                        make_clip(
                            args["id"].as_str().unwrap_or("c1"),
                            args["name"].as_str().unwrap_or("Clip"),
                            args["source_path"].as_str().unwrap_or("/tmp/v.mp4"),
                            args["start_ms"].as_u64().unwrap_or(0) as u32,
                            args["duration_ms"].as_u64().unwrap_or(2000) as u32,
                        ),
                        ClipPlacementMode::Append,
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .save_project_to_path(&snap.document.id, path)
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "added": true }))
            }
            "upsert_adjustment_clip" => {
                let snap = self
                    .app
                    .open_project_from_path(path, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                let mut adj = AdjustmentClip::new(
                    args["id"].as_str().unwrap_or("adj_1"),
                    args["name"].as_str().unwrap_or("Adj"),
                    args["start_ms"].as_u64().unwrap_or(0) as u32,
                    args["duration_ms"].as_u64().unwrap_or(1000) as u32,
                );
                adj.zoom = args["zoom"].as_f64().unwrap_or(1.0);
                adj.flash_intensity = args["flash_intensity"].as_f64().unwrap_or(0.0);
                self.app
                    .upsert_adjustment_clip(&snap.document.id, adj, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .save_project_to_path(&snap.document.id, path)
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "upserted": true }))
            }
            "set_audio_split_edit" => {
                let snap = self
                    .app
                    .open_project_from_path(path, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                let edit = AudioSplitEdit::new(
                    args["clip_id"].as_str().unwrap_or_default(),
                    args["audio_lead_in_ms"].as_u64().unwrap_or(0) as u32,
                    args["audio_trail_out_ms"].as_u64().unwrap_or(0) as u32,
                    args["detached"].as_bool().unwrap_or(false),
                );
                self.app
                    .set_audio_split_edit(&snap.document.id, edit, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .save_project_to_path(&snap.document.id, path)
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "updated": true }))
            }
            "set_clip_speed_ramp" => {
                let snap = self
                    .app
                    .open_project_from_path(path, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                let segments = args["segments"]
                    .as_array()
                    .expect("segments array")
                    .iter()
                    .map(|seg| {
                        SpeedRampSegment::new(
                            seg["start_ms"].as_u64().unwrap_or(0) as u32,
                            seg["end_ms"].as_u64().unwrap_or(1000) as u32,
                            seg["speed"].as_f64().unwrap_or(1.0),
                        )
                    })
                    .collect();
                let ramp =
                    SpeedRampSpec::new(args["clip_id"].as_str().unwrap_or_default(), segments);
                self.app
                    .set_clip_speed_ramp(&snap.document.id, ramp, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .save_project_to_path(&snap.document.id, path)
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "updated": true }))
            }
            "set_styled_transition" => {
                let snap = self
                    .app
                    .open_project_from_path(path, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                let style = match args["style"].as_str().unwrap_or("cross_dissolve") {
                    "whip_zoom_in" => TransitionStyle::WhipZoomIn,
                    "film_burn" => TransitionStyle::FilmBurn,
                    _ => TransitionStyle::CrossDissolve,
                };
                let spec = StyledTransitionSpec::new(
                    args["clip_id"].as_str().unwrap_or_default(),
                    style,
                    args["duration_ms"].as_u64().unwrap_or(400) as u32,
                );
                self.app
                    .set_styled_transition(&snap.document.id, spec, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .save_project_to_path(&snap.document.id, path)
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "updated": true }))
            }
            "add_timeline_marker" => {
                let snap = self
                    .app
                    .open_project_from_path(path, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                let marker = TimelineMarker::new(
                    args["id"].as_str().unwrap_or("m1"),
                    args["time_ms"].as_u64().unwrap_or(0) as u32,
                    args["label"].as_str().unwrap_or("Cue"),
                    args["color_hex"].as_str().unwrap_or("#4b8df8"),
                    TimelineMarkerKind::Manual,
                );
                self.app
                    .add_timeline_marker(&snap.document.id, marker, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .save_project_to_path(&snap.document.id, path)
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "added": true }))
            }
            "snap_to_nearest_marker" => {
                let snap = self
                    .app
                    .open_project_from_path(path, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                let snapped = self
                    .app
                    .snap_to_nearest_marker(
                        &snap.document.id,
                        args["time_ms"].as_u64().unwrap_or(0) as u32,
                        args["tolerance_ms"].as_u64().unwrap_or(100) as u32,
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "snapped_time_ms": snapped }))
            }
            "detect_audio_beats_to_markers" => {
                let snap = self
                    .app
                    .open_project_from_path(path, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                let options = BeatDetectionOptions {
                    timeline_offset_ms: args["timeline_offset_ms"].as_u64().unwrap_or(0) as u32,
                    ..BeatDetectionOptions::default()
                };
                let (_, detected) = self
                    .app
                    .detect_audio_beats_to_markers(
                        &snap.document.id,
                        args["source_path"].as_str().unwrap_or_default(),
                        &options,
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .save_project_to_path(&snap.document.id, path)
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({
                    "estimated_bpm": detected.estimated_bpm,
                    "beat_count": detected.beat_times_ms.len(),
                }))
            }
            other => Err(AgentBridgeError::InvalidRequest(format!(
                "Unhandled tool in ceiling batch test: {other}"
            ))),
        }
    }
}

#[test]
fn ceiling_pro_edits_app_wiring_persistence_export_and_mcp_catalog_scenario() {
    let ws = TempCeilingWorkspace::new("full_wiring");
    let app = ShitateyaApp::with_in_memory_presets();

    // 1. Verify MCP catalog exposes 71+ tools including all 12 pro video ceiling tools
    let mcp_tools = app.list_mcp_tools();
    assert!(
        mcp_tools.len() >= 75,
        "expected at least 75 MCP tools (71+ target), got {}",
        mcp_tools.len()
    );
    let tool_names: HashSet<&str> = mcp_tools.iter().map(|t| t.name.as_str()).collect();
    for expected in [
        "upsert_adjustment_clip",
        "remove_adjustment_clip",
        "set_audio_split_edit",
        "remove_audio_split_edit",
        "set_clip_speed_ramp",
        "remove_clip_speed_ramp",
        "set_styled_transition",
        "remove_styled_transition",
        "add_timeline_marker",
        "remove_timeline_marker",
        "snap_to_nearest_marker",
        "detect_audio_beats_to_markers",
    ] {
        assert!(
            tool_names.contains(expected),
            "MCP tool '{expected}' must be registered in default_mcp_tools()"
        );
    }

    // 2. Create project with two video clips and a real 120 BPM WAV BGM
    let created = app
        .create_project(
            "Ceiling Wiring Pro Studio".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 24,
                background_hex: "#101216".to_string(),
            },
            "gui",
        )
        .expect("project created");
    let project_id = created.document.id.clone();

    let clip_a_path = ws.path("clip_a.mp4");
    let clip_b_path = ws.path("clip_b.mp4");
    let bgm_wav_path = ws.path("bgm_120bpm.wav");
    write_120_bpm_click_wav(&bgm_wav_path);

    let has_ffmpeg = BeatDetectionAdapter::is_ffmpeg_available();
    if has_ffmpeg {
        generate_solid_video_with_tone(&clip_a_path, "0x1d4ed8", 440, 2);
        generate_solid_video_with_tone(&clip_b_path, "0xdc2626", 660, 2);
    }

    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip(
            "clip_a",
            "Scene A",
            clip_a_path.to_str().expect("utf8"),
            0,
            2_000,
        ),
        ClipPlacementMode::Append,
        "gui",
    )
    .expect("clip A added");
    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip(
            "clip_b",
            "Scene B",
            clip_b_path.to_str().expect("utf8"),
            2_000,
            2_000,
        ),
        ClipPlacementMode::Append,
        "gui",
    )
    .expect("clip B added");

    // 3. Upsert and update an AdjustmentClip spanning across the 2000ms cut boundary
    let mut adj = AdjustmentClip::new("adj_cut_flash", "カット跨ぎ演出", 1_500, 1_000);
    adj.color_adjustment.contrast = 0.25;
    adj.zoom = 1.15;
    adj.light_leak_intensity = 0.4;
    adj.light_leak_color_hex = Some("#ff9d3b".to_string());
    adj.flash_intensity = 0.35;
    adj.flash_color_hex = Some("#ffffff".to_string());
    adj.transition_style = Some(TransitionStyle::WhiteFlash);

    let after_adj = app
        .upsert_adjustment_clip(&project_id, adj.clone(), "gui")
        .expect("adjustment clip upserted");
    assert_eq!(after_adj.adjustment_clips.len(), 1);
    assert_eq!(after_adj.adjustment_clips[0].id, "adj_cut_flash");

    // 4. Configure J/L cut AudioSplitEdit on Scene B
    let mut split_edit = AudioSplitEdit::new("clip_b", 500, 350, false);
    split_edit.audio_gain_db = -2.0;
    split_edit.fade_in_ms = 120;
    split_edit.fade_out_ms = 180;
    let after_jl = app
        .set_audio_split_edit(&project_id, split_edit.clone(), "gui")
        .expect("J/L cut configured");
    assert_eq!(after_jl.audio_split_edits.len(), 1);
    assert_eq!(after_jl.audio_split_edits[0].audio_lead_in_ms, 500);
    assert_eq!(after_jl.audio_split_edits[0].audio_trail_out_ms, 350);

    // 5. Configure SpeedRamp on Scene A (from keyframes)
    let ramp = SpeedRampSpec::from_keyframes(
        "clip_a",
        &[
            SpeedKeyframe {
                time_ms: 0,
                speed: 2.0,
            },
            SpeedKeyframe {
                time_ms: 1_000,
                speed: 0.5,
            },
            SpeedKeyframe {
                time_ms: 2_000,
                speed: 1.0,
            },
        ],
        2,
    )
    .expect("speed ramp built from keyframes");
    let after_ramp = app
        .set_clip_speed_ramp(&project_id, ramp.clone(), "gui")
        .expect("speed ramp set");
    assert_eq!(after_ramp.speed_ramps.len(), 1);
    assert_eq!(after_ramp.speed_ramps[0].segments.len(), 4);

    // 6. Verify all 11 TransitionStyle variants can be wired through ShitateyaApp
    for style in TransitionStyle::ALL {
        let mut spec = StyledTransitionSpec::new("clip_b", style, 450);
        spec.intensity = 0.85;
        spec.color_hex = Some("#ffaa33".to_string());
        spec.angle_deg = Some(45.0);
        let updated = app
            .set_styled_transition(&project_id, spec, "gui")
            .expect("styled transition set");
        assert_eq!(
            updated
                .styled_transition_for_clip("clip_b")
                .map(|s| s.style),
            Some(style)
        );
    }

    // 7. Add manual + section markers, run real FFmpeg beat detection with timeline offset, and snap
    app.add_timeline_marker(
        &project_id,
        TimelineMarker::new(
            "m_intro",
            250,
            "イントロ開始",
            "#4b8df8",
            TimelineMarkerKind::Manual,
        ),
        "gui",
    )
    .expect("manual marker added");

    if has_ffmpeg {
        let options = BeatDetectionOptions {
            timeline_offset_ms: 500,
            replace_existing_beats: true,
            ..BeatDetectionOptions::default()
        };
        let (seq_after_beats, detected) = app
            .detect_audio_beats_to_markers(
                &project_id,
                bgm_wav_path.to_str().expect("utf8"),
                &options,
                "gui",
            )
            .expect("FFmpeg beat detection succeeded via ShitateyaApp");
        assert!(
            (115.0..=125.0).contains(&detected.estimated_bpm),
            "expected ~120 BPM, got {}",
            detected.estimated_bpm
        );
        assert!(detected.beat_times_ms.len() >= 6);
        assert!(
            seq_after_beats.markers.iter().any(|m| m.id == "m_intro"),
            "manual marker must be preserved when replacing beat markers"
        );
        let beat_markers: Vec<&TimelineMarker> = seq_after_beats
            .markers
            .iter()
            .filter(|m| m.kind == TimelineMarkerKind::Beat)
            .collect();
        assert_eq!(beat_markers.len(), detected.beat_times_ms.len());
        assert!(
            beat_markers[0].time_ms >= 500,
            "beat markers must include timeline_offset_ms=500, got {:?}",
            beat_markers[0]
        );

        let snapped = app
            .snap_to_nearest_marker(&project_id, beat_markers[1].time_ms + 18, 40)
            .expect("snap query succeeds");
        assert_eq!(snapped, Some(beat_markers[1].time_ms));
    }

    // 8. Save .sht bundle and reopen in a fresh ShitateyaApp -> all 5 pro-edit collections survive intact
    let sht_path = ws.path("ceiling_roundtrip.sht");
    let sht_str = sht_path.to_str().expect("utf8");
    app.save_project_to_path(&project_id, sht_str)
        .expect(".sht saved");

    let reopened_app = ShitateyaApp::with_in_memory_presets();
    let reopened = reopened_app
        .open_project_from_path(sht_str, "gui")
        .expect(".sht reopened");
    let reopened_tl = reopened_app
        .get_timeline(&reopened.document.id)
        .expect("reopened timeline loaded");
    assert_eq!(reopened_tl.adjustment_clips.len(), 1);
    assert_eq!(reopened_tl.audio_split_edits.len(), 1);
    assert_eq!(reopened_tl.speed_ramps.len(), 1);
    assert_eq!(reopened_tl.styled_transitions.len(), 1);
    assert_eq!(
        reopened_tl.styled_transitions[0].style,
        TransitionStyle::AngledWipe
    );
    assert!(reopened_tl.markers.iter().any(|m| m.id == "m_intro"));

    // 9. Export real MP4 via ShitateyaApp::export_video confirming filter summary includes all pro edits
    if has_ffmpeg {
        let out_mp4 = ws.path("ceiling_export.mp4");
        let outcome = reopened_app
            .export_video(
                &reopened.document.id,
                &VideoExportSpec {
                    output_path: out_mp4.to_string_lossy().into_owned(),
                    width: 320,
                    height: 180,
                    fps: 24,
                    mix_preset: AudioMixPreset::FullMix,
                    include_subtitles: false,
                },
            )
            .expect("real MP4 export with pro edits succeeds");
        assert!(out_mp4.is_file());
        assert!(outcome.ffmpeg_filter_summary.contains("adjustment_clips=1"));
        assert!(outcome
            .ffmpeg_filter_summary
            .contains("styled_transitions=1"));
        assert!(outcome.ffmpeg_filter_summary.contains("speed_ramps=1"));
    }

    // 10. Exercise remove_* operations cleanly on the reopened app
    let after_rm = reopened_app
        .remove_adjustment_clip(&reopened.document.id, "adj_cut_flash", "gui")
        .expect("remove adjustment clip");
    assert!(after_rm.adjustment_clips.is_empty());
    let after_rm = reopened_app
        .remove_audio_split_edit(&reopened.document.id, "clip_b", "gui")
        .expect("remove audio split edit");
    assert!(after_rm.audio_split_edits.is_empty());
    let after_rm = reopened_app
        .remove_clip_speed_ramp(&reopened.document.id, "clip_a", "gui")
        .expect("remove speed ramp");
    assert!(after_rm.speed_ramps.is_empty());
    let after_rm = reopened_app
        .remove_styled_transition(&reopened.document.id, "clip_b", "gui")
        .expect("remove styled transition");
    assert!(after_rm.styled_transitions.is_empty());
    let after_rm = reopened_app
        .remove_timeline_marker(&reopened.document.id, "m_intro", "gui")
        .expect("remove marker");
    assert!(!after_rm.markers.iter().any(|m| m.id == "m_intro"));

    // 11. Verify MCP batch_edit validates and executes a full pro-video pipeline over McpDispatchFlow
    let batch_sht = ws.path("ceiling_batch.sht");
    let batch_sht_str = batch_sht.to_string_lossy().to_string();
    let batch_app = ShitateyaApp::with_in_memory_presets();
    let executor = CeilingBatchExecutor { app: &batch_app };
    let flow = McpDispatchFlow::new("shitateya", "0.0.4", &executor);

    let mut steps = vec![
        json!({
            "label": "Create project",
            "tool": "create_project",
            "arguments": { "name": "Batch Pro Video", "width": 320, "height": 180, "fps": 24 }
        }),
        json!({
            "label": "Add video clip 1",
            "tool": "add_timeline_clip",
            "arguments": {
                "track_id": "v1",
                "id": "v_clip_1",
                "name": "Intro",
                "source_path": "/tmp/a.mp4",
                "duration_ms": 2000
            }
        }),
        json!({
            "label": "Add video clip 2",
            "tool": "add_timeline_clip",
            "arguments": {
                "track_id": "v1",
                "id": "v_clip_2",
                "name": "Main",
                "source_path": "/tmp/b.mp4",
                "duration_ms": 2000
            }
        }),
        json!({
            "label": "Add adjustment clip",
            "tool": "upsert_adjustment_clip",
            "arguments": {
                "id": "adj_batch",
                "name": "Beat Flash",
                "start_ms": 1800,
                "duration_ms": 400,
                "zoom": 1.2,
                "flash_intensity": 0.4
            }
        }),
        json!({
            "label": "Apply J/L cut",
            "tool": "set_audio_split_edit",
            "arguments": { "clip_id": "v_clip_2", "audio_lead_in_ms": 400, "audio_trail_out_ms": 200 }
        }),
        json!({
            "label": "Apply speed ramp",
            "tool": "set_clip_speed_ramp",
            "arguments": {
                "clip_id": "v_clip_1",
                "segments": [
                    { "start_ms": 0, "end_ms": 1000, "speed": 2.0 },
                    { "start_ms": 1000, "end_ms": 2000, "speed": 0.5 }
                ]
            }
        }),
        json!({
            "label": "Apply styled transition",
            "tool": "set_styled_transition",
            "arguments": { "clip_id": "v_clip_2", "style": "whip_zoom_in", "duration_ms": 350 }
        }),
        json!({
            "label": "Add manual marker",
            "tool": "add_timeline_marker",
            "arguments": { "id": "m_drop", "time_ms": 2000, "label": "Drop" }
        }),
        json!({
            "label": "Snap near marker",
            "tool": "snap_to_nearest_marker",
            "arguments": { "time_ms": 2025, "tolerance_ms": 50 }
        }),
    ];
    if has_ffmpeg {
        steps.push(json!({
            "label": "Detect BGM beats to markers",
            "tool": "detect_audio_beats_to_markers",
            "arguments": { "source_path": bgm_wav_path.to_str().expect("utf8"), "timeline_offset_ms": 0 }
        }));
    }
    let expected_steps = steps.len();

    let resp = flow
        .handle_json_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 99,
                "method": "tools/call",
                "params": {
                    "name": "batch_edit",
                    "arguments": {
                        "project_path": batch_sht_str,
                        "steps": steps
                    }
                }
            })
            .to_string(),
        )
        .expect("batch_edit responds");
    assert_eq!(
        resp["result"]["isError"], false,
        "batch_edit failed: {resp}"
    );
    let sc = &resp["result"]["structuredContent"];
    assert_eq!(sc["succeeded_count"], expected_steps);
    assert_eq!(sc["failed_count"], 0);
    assert_eq!(sc["results"][8]["result"]["snapped_time_ms"], 2000);
}
