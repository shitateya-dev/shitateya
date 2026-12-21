//! Headless entrypoints invoked from `main.rs` before Tauri/WebView initialization,
//! plus shared project-bundle persistence used by MCP, CLI, and GUI live sync.

use std::collections::HashMap;
use std::fs;
use std::io::{self, BufRead, Read, Write};
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use serde_json::{json, Map, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::agent_bridge::application::flows::McpDispatchFlow;
use shitateya_core::features::agent_bridge::application::ports::McpToolExecutorPort;
use shitateya_core::features::agent_bridge::domain::{AgentBridgeError, FileFingerprint};
use shitateya_core::features::project::application::flows::{LayerPatch, ProjectSnapshot};
use shitateya_core::features::project::domain::{
    BlendMode, CanvasSpec, ColorAdjustment, CropRect, LayerKind,
};
use shitateya_core::features::render::domain::ImageExportFormat;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipTransform, DuckingRule, LyricsCue, TimelineClip,
    TimelineSequence, TrackKind, TransitionKind, TransitionSpec, VideoExportSpec,
};

static ATOMIC_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);

pub fn version_line() -> String {
    format!("shitateya {}", env!("CARGO_PKG_VERSION"))
}

pub fn usage_text() -> &'static str {
    "Shitateya — Non-destructive photo, composite & timeline video studio\n\
\n\
Usage:\n\
  shitateya                                        Launch desktop GUI\n\
  shitateya --version | -V                         Print version and exit\n\
  shitateya --help | -h                            Show this help message\n\
  shitateya cli <subcommand> [args...]             Run headless CLI against shitateya-core\n\
  shitateya mcp                                    Run headless stdio MCP server (JSON-RPC 2.0)\n\
\n\
CLI subcommands:\n\
  shitateya cli info                               Print engine capabilities as JSON\n\
  shitateya cli tools                              List available MCP tool descriptors as JSON\n\
  shitateya cli init <project.json> [options]      Create a non-destructive project JSON\n\
  shitateya cli inspect <project.json>             Inspect project layers, adjustments, and timeline\n\
  shitateya cli apply <project.json> <op> [json]   Execute an edit operation and persist JSON\n\
  shitateya cli export-image <project.json> <out>  Export rendered still image (png/jpeg/webp)\n\
  shitateya cli export-video <project.json> <out>  Export timeline video via FFmpeg (mp4)\n"
}

/// Reads the file mtime + size fingerprint used to detect external changes.
pub fn read_file_fingerprint(path: &str) -> Result<Option<FileFingerprint>, String> {
    let metadata = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("Failed to stat '{path}': {err}")),
    };
    let modified_unix_nanos = metadata
        .modified()
        .ok()
        .and_then(|ts| ts.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |dur| dur.as_nanos());
    Ok(Some(FileFingerprint {
        modified_unix_nanos,
        size_bytes: metadata.len(),
    }))
}

/// Loads both the `ProjectDocument` and any embedded `timeline` section from
/// a single Shitateya project JSON file into `app`.
pub fn load_project_bundle(
    app: &ShitateyaApp,
    project_path: &str,
    source: &str,
) -> Result<(ProjectSnapshot, TimelineSequence), String> {
    let snapshot = app
        .open_project_from_path(project_path, source)
        .map_err(|err| err.to_string())?;
    let project_id = snapshot.document.id.clone();

    if let Ok(raw) = fs::read_to_string(project_path) {
        if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&raw) {
            if let Some(timeline_val) = map.get("timeline") {
                if let Ok(mut seq) =
                    serde_json::from_value::<TimelineSequence>(timeline_val.clone())
                {
                    seq.project_id = project_id.clone();
                    app.timeline_flows()
                        .restore_timeline(seq)
                        .map_err(|err| err.to_string())?;
                }
            }
        }
    }

    let timeline = app
        .get_timeline(&project_id)
        .map_err(|err| err.to_string())?;
    Ok((snapshot, timeline))
}

/// Persists both `ProjectDocument` and its `TimelineSequence` into one atomic
/// JSON file compatible with `ProjectDocument` deserialization.
pub fn save_project_bundle(
    app: &ShitateyaApp,
    project_id: &str,
    project_path: &str,
) -> Result<(ProjectSnapshot, TimelineSequence), String> {
    let snapshot = app.get_project(project_id).map_err(|err| err.to_string())?;
    let timeline = app
        .get_timeline(project_id)
        .map_err(|err| err.to_string())?;

    let mut doc_value = serde_json::to_value(&snapshot.document)
        .map_err(|err| format!("Failed to serialize project document: {err}"))?;
    let timeline_value = serde_json::to_value(&timeline)
        .map_err(|err| format!("Failed to serialize timeline: {err}"))?;
    if let Value::Object(ref mut map) = doc_value {
        map.insert("timeline".to_string(), timeline_value);
    }

    let target = Path::new(project_path);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|err| format!("Failed to create project directory: {err}"))?;
        }
    }

    let serialized = serde_json::to_string_pretty(&doc_value)
        .map_err(|err| format!("Failed to format project JSON: {err}"))?;
    write_file_atomically(target, serialized.as_bytes())?;

    Ok((snapshot, timeline))
}

fn write_file_atomically(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let seq = ATOMIC_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let file_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("project.json");
    let tmp_path = target.with_file_name(format!(".{file_name}.tmp.{pid}.{seq}"));

    fs::write(&tmp_path, bytes)
        .map_err(|err| format!("Failed to write temporary project file: {err}"))?;
    if let Err(rename_err) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        fs::write(target, bytes).map_err(|write_err| {
            format!("Failed to persist project file ({rename_err}; fallback: {write_err})")
        })?;
    }
    Ok(())
}

struct LoadedSession {
    project_id: String,
    fingerprint: Option<FileFingerprint>,
}

/// Session-aware MCP tool executor backed by `ShitateyaApp` and atomic JSON files.
pub struct ShitateyaMcpExecutor<'a> {
    app: &'a ShitateyaApp,
    source: String,
    sessions: Mutex<HashMap<String, LoadedSession>>,
}

impl<'a> ShitateyaMcpExecutor<'a> {
    pub fn new(app: &'a ShitateyaApp, source: impl Into<String>) -> Self {
        Self {
            app,
            source: source.into(),
            sessions: Mutex::new(HashMap::new()),
        }
    }

    fn ensure_loaded(&self, project_path: &str) -> Result<String, AgentBridgeError> {
        let current_fp =
            read_file_fingerprint(project_path).map_err(AgentBridgeError::SyncFailure)?;
        {
            let guard = self.sessions.lock().map_err(|_| {
                AgentBridgeError::SyncFailure("MCP session lock poisoned".to_string())
            })?;
            if let Some(session) = guard.get(project_path) {
                if session.fingerprint == current_fp {
                    return Ok(session.project_id.clone());
                }
            }
        }

        let (snapshot, _) = load_project_bundle(self.app, project_path, &self.source)
            .map_err(AgentBridgeError::SyncFailure)?;
        let project_id = snapshot.document.id.clone();

        let mut guard = self
            .sessions
            .lock()
            .map_err(|_| AgentBridgeError::SyncFailure("MCP session lock poisoned".to_string()))?;
        guard.insert(
            project_path.to_string(),
            LoadedSession {
                project_id: project_id.clone(),
                fingerprint: current_fp,
            },
        );
        Ok(project_id)
    }

    fn persist_session(
        &self,
        project_path: &str,
        project_id: &str,
    ) -> Result<(ProjectSnapshot, TimelineSequence), AgentBridgeError> {
        let bundle = save_project_bundle(self.app, project_id, project_path)
            .map_err(AgentBridgeError::SyncFailure)?;
        let fp = read_file_fingerprint(project_path).map_err(AgentBridgeError::SyncFailure)?;

        let mut guard = self
            .sessions
            .lock()
            .map_err(|_| AgentBridgeError::SyncFailure("MCP session lock poisoned".to_string()))?;
        guard.insert(
            project_path.to_string(),
            LoadedSession {
                project_id: project_id.to_string(),
                fingerprint: fp,
            },
        );
        Ok(bundle)
    }
}

impl McpToolExecutorPort for ShitateyaMcpExecutor<'_> {
    fn execute_tool(&self, tool_name: &str, arguments: &Value) -> Result<Value, AgentBridgeError> {
        let args = arguments.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest("Tool arguments must be a JSON object".to_string())
        })?;
        let project_path = required_str(args, "project_path")?;

        match tool_name {
            "create_project" => self.tool_create_project(project_path, args),
            "inspect_project" => self.tool_inspect_project(project_path),
            "add_layer" => self.tool_add_layer(project_path, args),
            "import_psd" => self.tool_import_psd(project_path, args),
            "update_layer" => self.tool_update_layer(project_path, args),
            "apply_adjustment" => self.tool_apply_adjustment(project_path, args),
            "apply_crop" => self.tool_apply_crop(project_path, args),
            "undo_project" => self.tool_undo_or_redo(project_path, true),
            "redo_project" => self.tool_undo_or_redo(project_path, false),
            "add_timeline_track" => self.tool_add_timeline_track(project_path, args),
            "add_timeline_clip" => self.tool_add_timeline_clip(project_path, args),
            "update_clip_transform" => self.tool_update_clip_transform(project_path, args),
            "update_clip_adjustment" => self.tool_update_clip_adjustment(project_path, args),
            "set_clip_transition" => self.tool_set_clip_transition(project_path, args),
            "upsert_ducking_rule" => self.tool_upsert_ducking_rule(project_path, args),
            "set_audio_mix_preset" => self.tool_set_audio_mix_preset(project_path, args),
            "upsert_lyrics_cue" => self.tool_upsert_lyrics_cue(project_path, args),
            "export_image" => self.tool_export_image(project_path, args),
            "export_video" => self.tool_export_video(project_path, args),
            other => Err(AgentBridgeError::InvalidRequest(format!(
                "Unsupported tool: {other}"
            ))),
        }
    }
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_create_project(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let name = optional_str(args, "name")
            .unwrap_or("Untitled Project")
            .to_string();
        let canvas = CanvasSpec {
            width: optional_u32(args, "width").unwrap_or(1920),
            height: optional_u32(args, "height").unwrap_or(1080),
            fps: optional_u32(args, "fps").unwrap_or(30),
            background_hex: optional_str(args, "background_hex")
                .unwrap_or("#18191c")
                .to_string(),
        };
        let created = self
            .app
            .create_project(name, canvas, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline) = self.persist_session(project_path, &created.document.id)?;
        Ok(project_bundle_response(project_path, &snapshot, &timeline))
    }

    fn tool_inspect_project(&self, project_path: &str) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let snapshot = self
            .app
            .get_project(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        Ok(project_bundle_response(project_path, &snapshot, &timeline))
    }

    fn tool_add_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let name = required_str(args, "name")?.to_string();
        let kind = match optional_str(args, "kind").unwrap_or("image") {
            "image" => LayerKind::Image,
            "adjustment" => LayerKind::Adjustment,
            "text" => LayerKind::Text,
            "solid_fill" => LayerKind::SolidFill,
            other => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "Invalid layer kind '{other}'"
                )));
            }
        };
        let source_path = optional_str(args, "source_path").map(str::to_string);
        let updated = self
            .app
            .add_layer(&project_id, name, kind, source_path, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let added_layer_id = updated
            .document
            .layers
            .last()
            .map(|layer| layer.id.clone())
            .unwrap_or_default();
        let (snapshot, timeline) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(project_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("added_layer_id".to_string(), Value::String(added_layer_id));
        }
        Ok(resp)
    }

    fn tool_import_psd(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let psd_path = required_str(args, "psd_path")?;
        self.app
            .import_psd(&project_id, psd_path, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(project_path, &snapshot, &timeline))
    }

    fn tool_update_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let layer_id = required_str(args, "layer_id")?;
        let current = self
            .app
            .get_project(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let existing_layer = current
            .document
            .layers
            .iter()
            .find(|l| l.id == layer_id)
            .ok_or_else(|| AgentBridgeError::SyncFailure(format!("Layer not found: {layer_id}")))?;

        let blend_mode = match optional_str(args, "blend_mode") {
            Some(key) => Some(parse_blend_mode(key)?),
            None => None,
        };
        let adjustment = args
            .get("adjustment")
            .and_then(Value::as_object)
            .map(|adj_obj| merge_color_adjustment(&existing_layer.adjustment, adj_obj));

        let patch = LayerPatch {
            name: optional_str(args, "name").map(str::to_string),
            visible: optional_bool(args, "visible"),
            opacity: optional_f64(args, "opacity"),
            blend_mode,
            adjustment,
            locked: optional_bool(args, "locked"),
        };

        self.app
            .update_layer(&project_id, layer_id, patch, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(project_path, &snapshot, &timeline))
    }

    fn tool_apply_adjustment(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let current = self
            .app
            .get_project(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let source_map = args
            .get("adjustment")
            .and_then(Value::as_object)
            .unwrap_or(args);
        let merged = merge_color_adjustment(&current.document.master_adjustment, source_map);

        self.app
            .apply_master_adjustment(&project_id, merged, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(project_path, &snapshot, &timeline))
    }

    fn tool_apply_crop(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let clear = optional_bool(args, "clear").unwrap_or(false);
        let crop = if clear {
            None
        } else {
            let source_map = args.get("crop").and_then(Value::as_object).unwrap_or(args);
            Some(CropRect {
                x: optional_u32(source_map, "x").unwrap_or(0),
                y: optional_u32(source_map, "y").unwrap_or(0),
                width: required_u32(source_map, "width")?,
                height: required_u32(source_map, "height")?,
                rotation_deg: optional_f64(source_map, "rotation_deg").unwrap_or(0.0),
            })
        };

        self.app
            .apply_crop(&project_id, crop, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(project_path, &snapshot, &timeline))
    }

    fn tool_undo_or_redo(
        &self,
        project_path: &str,
        is_undo: bool,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let res = if is_undo {
            self.app.undo(&project_id, &self.source)
        } else {
            self.app.redo(&project_id, &self.source)
        };
        res.map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(project_path, &snapshot, &timeline))
    }

    fn tool_add_timeline_track(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let id = required_str(args, "id")?.to_string();
        let name = required_str(args, "name")?.to_string();
        let kind = parse_track_kind(required_str(args, "kind")?)?;

        self.app
            .add_timeline_track(&project_id, id, name, kind, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(project_path, &snapshot, &timeline))
    }

    fn tool_add_timeline_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let track_id = required_str(args, "track_id")?;
        let clip_map = args.get("clip").and_then(Value::as_object).unwrap_or(args);

        let transform = match clip_map.get("transform").and_then(Value::as_object) {
            Some(obj) => merge_clip_transform(&ClipTransform::default(), obj),
            None => ClipTransform::default(),
        };
        let adjustment = match clip_map.get("adjustment").and_then(Value::as_object) {
            Some(obj) => merge_clip_adjustment(&ClipColorAdjustment::default(), obj),
            None => ClipColorAdjustment::default(),
        };
        let transition_in = match clip_map.get("transition_in").and_then(Value::as_object) {
            Some(obj) => Some(parse_transition_spec(obj)?),
            None => None,
        };

        let clip = TimelineClip {
            id: required_str(clip_map, "id")?.to_string(),
            name: required_str(clip_map, "name")?.to_string(),
            source_path: required_str(clip_map, "source_path")?.to_string(),
            start_ms: optional_u32(clip_map, "start_ms").unwrap_or(0),
            duration_ms: required_u32(clip_map, "duration_ms")?,
            source_in_ms: optional_u32(clip_map, "source_in_ms").unwrap_or(0),
            transform,
            adjustment,
            transition_in,
            volume_db: optional_f64(clip_map, "volume_db").unwrap_or(0.0),
            muted: optional_bool(clip_map, "muted").unwrap_or(false),
        };

        self.app
            .add_timeline_clip(&project_id, track_id, clip, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(project_path, &snapshot, &timeline))
    }

    fn tool_update_clip_transform(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let current_seq = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let existing_clip = find_clip(&current_seq, track_id, clip_id)?;
        let source_map = args
            .get("transform")
            .and_then(Value::as_object)
            .unwrap_or(args);
        let merged = merge_clip_transform(&existing_clip.transform, source_map);

        self.app
            .update_clip_transform(&project_id, track_id, clip_id, merged, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(project_path, &snapshot, &timeline))
    }

    fn tool_update_clip_adjustment(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let current_seq = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let existing_clip = find_clip(&current_seq, track_id, clip_id)?;
        let source_map = args
            .get("adjustment")
            .and_then(Value::as_object)
            .unwrap_or(args);
        let merged = merge_clip_adjustment(&existing_clip.adjustment, source_map);

        self.app
            .update_clip_adjustment(&project_id, track_id, clip_id, merged, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(project_path, &snapshot, &timeline))
    }

    fn tool_set_clip_transition(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let clear = optional_bool(args, "clear").unwrap_or(false);
        let transition = if clear {
            None
        } else {
            let source_map = args
                .get("transition")
                .and_then(Value::as_object)
                .unwrap_or(args);
            Some(parse_transition_spec(source_map)?)
        };

        self.app
            .set_clip_transition(&project_id, track_id, clip_id, transition, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(project_path, &snapshot, &timeline))
    }

    fn tool_upsert_ducking_rule(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let source_map = args.get("rule").and_then(Value::as_object).unwrap_or(args);
        let rule = DuckingRule {
            id: required_str(source_map, "id")?.to_string(),
            trigger_track_id: required_str(source_map, "trigger_track_id")?.to_string(),
            target_track_id: required_str(source_map, "target_track_id")?.to_string(),
            attenuation_db: required_f64(source_map, "attenuation_db")?,
            attack_ms: optional_u32(source_map, "attack_ms").unwrap_or(80),
            release_ms: optional_u32(source_map, "release_ms").unwrap_or(350),
            enabled: optional_bool(source_map, "enabled").unwrap_or(true),
        };

        self.app
            .upsert_ducking_rule(&project_id, rule, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(project_path, &snapshot, &timeline))
    }

    fn tool_set_audio_mix_preset(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let preset = parse_mix_preset(required_str(args, "preset")?)?;

        self.app
            .set_audio_mix_preset(&project_id, preset, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(project_path, &snapshot, &timeline))
    }

    fn tool_upsert_lyrics_cue(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let track_id = optional_str(args, "track_id").unwrap_or("lyrics_1");
        let source_map = args.get("cue").and_then(Value::as_object).unwrap_or(args);
        let cue = LyricsCue {
            id: required_str(source_map, "id")?.to_string(),
            start_ms: required_u32(source_map, "start_ms")?,
            end_ms: required_u32(source_map, "end_ms")?,
            text: required_str(source_map, "text")?.to_string(),
        };

        self.app
            .upsert_lyrics_cue(&project_id, track_id, cue, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(project_path, &snapshot, &timeline))
    }

    fn tool_export_image(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let output_path = required_str(args, "output_path")?;
        let format = match optional_str(args, "format") {
            Some(fmt) => parse_image_format(fmt)?,
            None => infer_image_format(output_path),
        };
        let result = self
            .app
            .export_project_image(&project_id, output_path, format)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        serde_json::to_value(result).map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))
    }

    fn tool_export_video(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let output_path = required_str(args, "output_path")?.to_string();
        let mix_preset = match optional_str(args, "mix_preset") {
            Some(key) => parse_mix_preset(key)?,
            None => timeline.active_mix_preset,
        };
        let spec = VideoExportSpec {
            output_path,
            width: optional_u32(args, "width").unwrap_or(timeline.width),
            height: optional_u32(args, "height").unwrap_or(timeline.height),
            fps: optional_u32(args, "fps").unwrap_or(timeline.fps),
            mix_preset,
            include_lyrics: optional_bool(args, "include_lyrics").unwrap_or(true),
        };
        let outcome = self
            .app
            .export_video(&project_id, &spec)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        serde_json::to_value(outcome).map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))
    }
}

/// Stateful MCP JSON-RPC 2.0 session keeping Undo/Redo history across calls.
pub struct McpSession<'a> {
    executor: ShitateyaMcpExecutor<'a>,
}

impl<'a> McpSession<'a> {
    pub fn new(app: &'a ShitateyaApp) -> Self {
        Self {
            executor: ShitateyaMcpExecutor::new(app, "agent:mcp"),
        }
    }

    pub fn handle_line(&self, raw: &str) -> Option<Value> {
        let flow = McpDispatchFlow::new("shitateya", env!("CARGO_PKG_VERSION"), &self.executor);
        flow.handle_json_line(raw)
    }
}

pub fn run_mcp() -> i32 {
    let app = ShitateyaApp::new();
    let session = McpSession::new(&app);
    let stdin = io::stdin();
    let mut stdout = io::stdout();

    for line in stdin.lock().lines() {
        let Ok(raw) = line else {
            break;
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(response) = session.handle_line(trimmed) {
            if writeln!(stdout, "{response}").is_err() || stdout.flush().is_err() {
                return 1;
            }
        }
    }
    0
}

/// Single-line stateless convenience entry retained for compatibility.
pub fn handle_mcp_json_line(app: &ShitateyaApp, raw: &str) -> Value {
    let session = McpSession::new(app);
    session.handle_line(raw).unwrap_or(Value::Null)
}

pub fn run_cli(args: &[String]) -> i32 {
    let app = ShitateyaApp::new();
    let executor = ShitateyaMcpExecutor::new(&app, "headless:cli");

    match args.first().map(String::as_str) {
        None | Some("--help") | Some("-h") | Some("help") => {
            print!("{}", usage_text());
            0
        }
        Some("info") => {
            let ffmpeg_available = Command::new("ffmpeg")
                .arg("-version")
                .output()
                .is_ok_and(|out| out.status.success());
            let payload = json!({
                "name": "Shitateya",
                "version": env!("CARGO_PKG_VERSION"),
                "mode": "headless-cli",
                "workspaces": ["photo", "timeline"],
                "mcp_ready": true,
                "ffmpeg_available": ffmpeg_available,
                "commands": ["info", "tools", "init", "inspect", "apply", "export-image", "export-video"],
            });
            println!("{payload}");
            0
        }
        Some("tools") => {
            let tools = app.list_mcp_tools();
            print_pretty_json(&json!(tools))
        }
        Some("init") => run_cli_init(&executor, &args[1..]),
        Some("inspect") => run_cli_inspect(&executor, &args[1..]),
        Some("apply") => run_cli_apply(&executor, &args[1..]),
        Some("export-image") => run_cli_export_image(&executor, &args[1..]),
        Some("export-video") => run_cli_export_video(&executor, &args[1..]),
        Some(other) => {
            eprintln!(
                "Error: unknown cli subcommand '{other}'.\n\n{}",
                usage_text()
            );
            2
        }
    }
}

fn run_cli_init(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
    let Some(path) = args.first() else {
        eprintln!(
            "Error: missing output path. Usage: shitateya cli init <project.json> [--name <name>] [--width <w>] [--height <h>] [--fps <fps>]"
        );
        return 2;
    };
    let mut payload = Map::new();
    payload.insert("project_path".to_string(), Value::String(path.clone()));
    let mut idx = 1;
    while idx < args.len() {
        match args[idx].as_str() {
            "--name" if idx + 1 < args.len() => {
                payload.insert("name".to_string(), Value::String(args[idx + 1].clone()));
                idx += 2;
            }
            "--width" if idx + 1 < args.len() => {
                if let Ok(val) = args[idx + 1].parse::<u32>() {
                    payload.insert("width".to_string(), json!(val));
                } else {
                    eprintln!("Error: invalid --width value");
                    return 2;
                }
                idx += 2;
            }
            "--height" if idx + 1 < args.len() => {
                if let Ok(val) = args[idx + 1].parse::<u32>() {
                    payload.insert("height".to_string(), json!(val));
                } else {
                    eprintln!("Error: invalid --height value");
                    return 2;
                }
                idx += 2;
            }
            "--fps" if idx + 1 < args.len() => {
                if let Ok(val) = args[idx + 1].parse::<u32>() {
                    payload.insert("fps".to_string(), json!(val));
                } else {
                    eprintln!("Error: invalid --fps value");
                    return 2;
                }
                idx += 2;
            }
            flag => {
                eprintln!("Error: unrecognized option '{flag}' for init");
                return 2;
            }
        }
    }
    execute_cli_tool(executor, "create_project", Value::Object(payload))
}

fn run_cli_inspect(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
    let Some(path) = args.first() else {
        eprintln!("Error: missing project path. Usage: shitateya cli inspect <project.json>");
        return 2;
    };
    execute_cli_tool(executor, "inspect_project", json!({ "project_path": path }))
}

fn run_cli_apply(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
    if args.len() < 2 {
        eprintln!(
            "Error: Usage: shitateya cli apply <project.json> <operation> ['{{\"key\":\"value\"}}' | -]"
        );
        return 2;
    }
    let project_path = &args[0];
    let operation = &args[1];
    let raw_json = match args.get(2).map(String::as_str) {
        None => "{}".to_string(),
        Some("-") => {
            let mut buf = String::new();
            if let Err(err) = io::stdin().read_to_string(&mut buf) {
                eprintln!("Error reading JSON from stdin: {err}");
                return 1;
            }
            buf
        }
        Some(text) => text.to_string(),
    };

    let mut payload: Value = match serde_json::from_str::<Value>(&raw_json) {
        Ok(val) if val.is_object() => val,
        Ok(_) => {
            eprintln!("Error: apply JSON payload must be a JSON object");
            return 2;
        }
        Err(err) => {
            eprintln!("Error parsing apply JSON payload: {err}");
            return 2;
        }
    };

    if let Value::Object(ref mut map) = payload {
        map.insert(
            "project_path".to_string(),
            Value::String(project_path.clone()),
        );
    }

    execute_cli_tool(executor, operation, payload)
}

fn run_cli_export_image(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
    if args.len() < 2 {
        eprintln!(
            "Error: Usage: shitateya cli export-image <project.json> <output_path> [--format png|jpeg|webp]"
        );
        return 2;
    }
    let mut payload = Map::new();
    payload.insert("project_path".to_string(), Value::String(args[0].clone()));
    payload.insert("output_path".to_string(), Value::String(args[1].clone()));

    let mut idx = 2;
    while idx < args.len() {
        if args[idx] == "--format" && idx + 1 < args.len() {
            payload.insert("format".to_string(), Value::String(args[idx + 1].clone()));
            idx += 2;
        } else {
            eprintln!(
                "Error: unrecognized option '{}' for export-image",
                args[idx]
            );
            return 2;
        }
    }
    execute_cli_tool(executor, "export_image", Value::Object(payload))
}

fn run_cli_export_video(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
    if args.len() < 2 {
        eprintln!(
            "Error: Usage: shitateya cli export-video <project.json> <output.mp4> [--preset full_mix|music_only|voice_only] [--width <w>] [--height <h>] [--fps <fps>] [--no-lyrics]"
        );
        return 2;
    }
    let mut payload = Map::new();
    payload.insert("project_path".to_string(), Value::String(args[0].clone()));
    payload.insert("output_path".to_string(), Value::String(args[1].clone()));

    let mut idx = 2;
    while idx < args.len() {
        match args[idx].as_str() {
            "--preset" if idx + 1 < args.len() => {
                payload.insert(
                    "mix_preset".to_string(),
                    Value::String(args[idx + 1].clone()),
                );
                idx += 2;
            }
            "--width" if idx + 1 < args.len() => {
                if let Ok(v) = args[idx + 1].parse::<u32>() {
                    payload.insert("width".to_string(), json!(v));
                } else {
                    eprintln!("Error: invalid --width value");
                    return 2;
                }
                idx += 2;
            }
            "--height" if idx + 1 < args.len() => {
                if let Ok(v) = args[idx + 1].parse::<u32>() {
                    payload.insert("height".to_string(), json!(v));
                } else {
                    eprintln!("Error: invalid --height value");
                    return 2;
                }
                idx += 2;
            }
            "--fps" if idx + 1 < args.len() => {
                if let Ok(v) = args[idx + 1].parse::<u32>() {
                    payload.insert("fps".to_string(), json!(v));
                } else {
                    eprintln!("Error: invalid --fps value");
                    return 2;
                }
                idx += 2;
            }
            "--no-lyrics" => {
                payload.insert("include_lyrics".to_string(), Value::Bool(false));
                idx += 1;
            }
            flag => {
                eprintln!("Error: unrecognized option '{flag}' for export-video");
                return 2;
            }
        }
    }
    execute_cli_tool(executor, "export_video", Value::Object(payload))
}

fn execute_cli_tool(executor: &ShitateyaMcpExecutor<'_>, name: &str, payload: Value) -> i32 {
    match executor.execute_tool(name, &payload) {
        Ok(result) => print_pretty_json(&result),
        Err(err) => {
            eprintln!("Error: {err}");
            1
        }
    }
}

fn print_pretty_json(value: &Value) -> i32 {
    match serde_json::to_string_pretty(value) {
        Ok(text) => {
            println!("{text}");
            0
        }
        Err(err) => {
            eprintln!("Error serializing JSON: {err}");
            1
        }
    }
}

fn project_bundle_response(
    project_path: &str,
    snapshot: &ProjectSnapshot,
    timeline: &TimelineSequence,
) -> Value {
    json!({
        "project_path": project_path,
        "project_id": snapshot.document.id,
        "revision": snapshot.document.revision,
        "can_undo": snapshot.can_undo,
        "can_redo": snapshot.can_redo,
        "project": snapshot.document,
        "timeline": timeline,
        "total_duration_ms": timeline.total_duration_ms(),
        "audible_track_ids": timeline.audible_track_ids(timeline.active_mix_preset),
    })
}

fn find_clip<'a>(
    seq: &'a TimelineSequence,
    track_id: &str,
    clip_id: &str,
) -> Result<&'a TimelineClip, AgentBridgeError> {
    let track = seq
        .tracks
        .iter()
        .find(|t| t.id == track_id)
        .ok_or_else(|| AgentBridgeError::SyncFailure(format!("Track not found: {track_id}")))?;
    track
        .clips
        .iter()
        .find(|c| c.id == clip_id)
        .ok_or_else(|| AgentBridgeError::SyncFailure(format!("Clip not found: {clip_id}")))
}

fn required_str<'a>(map: &'a Map<String, Value>, key: &str) -> Result<&'a str, AgentBridgeError> {
    map.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("Missing required string argument '{key}'"))
        })
}

fn optional_str<'a>(map: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    map.get(key).and_then(Value::as_str)
}

fn required_u32(map: &Map<String, Value>, key: &str) -> Result<u32, AgentBridgeError> {
    optional_u32(map, key).ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!("Missing required unsigned integer '{key}'"))
    })
}

fn optional_u32(map: &Map<String, Value>, key: &str) -> Option<u32> {
    map.get(key)
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok())
}

fn required_f64(map: &Map<String, Value>, key: &str) -> Result<f64, AgentBridgeError> {
    optional_f64(map, key).ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!("Missing required numeric argument '{key}'"))
    })
}

fn optional_f64(map: &Map<String, Value>, key: &str) -> Option<f64> {
    map.get(key).and_then(Value::as_f64)
}

fn optional_bool(map: &Map<String, Value>, key: &str) -> Option<bool> {
    map.get(key).and_then(Value::as_bool)
}

fn parse_blend_mode(key: &str) -> Result<BlendMode, AgentBridgeError> {
    match key {
        "normal" => Ok(BlendMode::Normal),
        "multiply" => Ok(BlendMode::Multiply),
        "screen" => Ok(BlendMode::Screen),
        "overlay" => Ok(BlendMode::Overlay),
        "darken" => Ok(BlendMode::Darken),
        "lighten" => Ok(BlendMode::Lighten),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid blend_mode '{other}'"
        ))),
    }
}

fn parse_track_kind(key: &str) -> Result<TrackKind, AgentBridgeError> {
    match key {
        "video" => Ok(TrackKind::Video),
        "audio_bgm" => Ok(TrackKind::AudioBgm),
        "audio_ambient" => Ok(TrackKind::AudioAmbient),
        "audio_sfx" => Ok(TrackKind::AudioSfx),
        "lyrics" => Ok(TrackKind::Lyrics),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid track kind '{other}'"
        ))),
    }
}

fn parse_mix_preset(key: &str) -> Result<AudioMixPreset, AgentBridgeError> {
    match key {
        "full_mix" => Ok(AudioMixPreset::FullMix),
        "music_only" => Ok(AudioMixPreset::MusicOnly),
        "voice_only" => Ok(AudioMixPreset::VoiceOnly),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid audio mix preset '{other}'"
        ))),
    }
}

fn parse_transition_spec(map: &Map<String, Value>) -> Result<TransitionSpec, AgentBridgeError> {
    let kind = match required_str(map, "kind")? {
        "cross_dissolve" => TransitionKind::CrossDissolve,
        "fade" | "light_leak" => TransitionKind::Fade,
        "dip_to_black" => TransitionKind::DipToBlack,
        "slide" => TransitionKind::Slide,
        other => {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "Invalid transition kind '{other}'"
            )));
        }
    };
    let duration_ms = optional_u32(map, "duration_ms").unwrap_or(500);
    Ok(TransitionSpec { kind, duration_ms })
}

fn parse_image_format(key: &str) -> Result<ImageExportFormat, AgentBridgeError> {
    match key.to_ascii_lowercase().as_str() {
        "png" => Ok(ImageExportFormat::Png),
        "jpg" | "jpeg" => Ok(ImageExportFormat::Jpeg),
        "webp" => Ok(ImageExportFormat::Webp),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid image format '{other}'"
        ))),
    }
}

fn infer_image_format(output_path: &str) -> ImageExportFormat {
    match output_path
        .rsplit('.')
        .next()
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("jpg" | "jpeg") => ImageExportFormat::Jpeg,
        Some("webp") => ImageExportFormat::Webp,
        _ => ImageExportFormat::Png,
    }
}

fn merge_color_adjustment(base: &ColorAdjustment, patch: &Map<String, Value>) -> ColorAdjustment {
    ColorAdjustment {
        exposure: optional_f64(patch, "exposure").unwrap_or(base.exposure),
        contrast: optional_f64(patch, "contrast").unwrap_or(base.contrast),
        highlights: optional_f64(patch, "highlights").unwrap_or(base.highlights),
        shadows: optional_f64(patch, "shadows").unwrap_or(base.shadows),
        saturation: optional_f64(patch, "saturation").unwrap_or(base.saturation),
        temperature: optional_f64(patch, "temperature").unwrap_or(base.temperature),
        tint: optional_f64(patch, "tint").unwrap_or(base.tint),
        sharpness: optional_f64(patch, "sharpness").unwrap_or(base.sharpness),
        vignette: optional_f64(patch, "vignette").unwrap_or(base.vignette),
    }
}

fn merge_clip_transform(base: &ClipTransform, patch: &Map<String, Value>) -> ClipTransform {
    ClipTransform {
        crop_x: optional_f64(patch, "crop_x").unwrap_or(base.crop_x),
        crop_y: optional_f64(patch, "crop_y").unwrap_or(base.crop_y),
        crop_width: optional_f64(patch, "crop_width").unwrap_or(base.crop_width),
        crop_height: optional_f64(patch, "crop_height").unwrap_or(base.crop_height),
        zoom: optional_f64(patch, "zoom").unwrap_or(base.zoom),
        pan_x: optional_f64(patch, "pan_x").unwrap_or(base.pan_x),
        pan_y: optional_f64(patch, "pan_y").unwrap_or(base.pan_y),
        opacity: optional_f64(patch, "opacity").unwrap_or(base.opacity),
    }
}

fn merge_clip_adjustment(
    base: &ClipColorAdjustment,
    patch: &Map<String, Value>,
) -> ClipColorAdjustment {
    ClipColorAdjustment {
        exposure: optional_f64(patch, "exposure").unwrap_or(base.exposure),
        contrast: optional_f64(patch, "contrast").unwrap_or(base.contrast),
        highlights: optional_f64(patch, "highlights").unwrap_or(base.highlights),
        shadows: optional_f64(patch, "shadows").unwrap_or(base.shadows),
        saturation: optional_f64(patch, "saturation").unwrap_or(base.saturation),
        temperature: optional_f64(patch, "temperature").unwrap_or(base.temperature),
        tint: optional_f64(patch, "tint").unwrap_or(base.tint),
    }
}
