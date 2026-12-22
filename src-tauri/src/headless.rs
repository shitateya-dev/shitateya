//! Headless entrypoints invoked from `main.rs` before Tauri/WebView initialization,
//! plus shared `.sht` project-bundle persistence used by MCP, CLI, and GUI live sync.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io::{self, BufRead, Read, Write};
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;

use serde_json::{json, Map, Value};
use shitateya_core::app::{
    AppendMediaClipRequest, AppendMediaClipsOptions, ClipTrimPatch, CoreError, ShitateyaApp,
};
use shitateya_core::features::agent_bridge::application::flows::McpDispatchFlow;
use shitateya_core::features::agent_bridge::application::ports::McpToolExecutorPort;
use shitateya_core::features::agent_bridge::domain::{
    build_editing_recipes, default_mcp_tools, format_batch_step_entry, format_missing_id_hint,
    format_out_of_range_hint, format_unknown_parameter_hint, suggest_candidates,
    validate_batch_edit_envelope, validate_batch_plan, validate_tool_arguments_against_schema,
    AgentBridgeError, BatchOperationPlan, EditingRecipeCategory, FileFingerprint,
    McpToolDescriptor, PreflightIssue, PreflightSeverity,
};
use shitateya_core::features::presets::application::flows::PresetSearchQuery;
use shitateya_core::features::presets::domain::{
    CubicBezierCurve, CustomMacroInput, PresetCategory, PresetColorTemplate, PresetEffectTemplate,
    PresetKeyframeTemplate, PresetMaskTemplate, PresetParamValue, PresetSubtitleTemplate,
    PresetTuningOverrides,
};
use shitateya_core::features::project::application::flows::{LayerPatch, ProjectSnapshot};
use shitateya_core::features::project::domain::asset_links::{AssetMove, AssetRelinkRequest};
use shitateya_core::features::project::domain::{
    normalize_project_save_path, BlendMode, BrushStrokeMode, CanvasSelection, CanvasSpec,
    ColorAdjustment, ColorWheelOffset, ColorWheelsSpec, CropRect, CurveControlPoint, HslAdjustment,
    HslBandAdjustment, LayerBrushStroke, LayerEffectEntry, LayerEffectKind, LayerKind,
    LayerTransform, LevelsAdjustment, LevelsChannel, ProjectError, ProjectToneCurve,
    SelectionShape, ShapeKind, ShapeLayerPatch, ShapeLayerSpec, TextAlign, TextLayerPatch,
    TextLayerSpec,
};
use shitateya_core::features::render::domain::ImageExportFormat;
use shitateya_core::features::timeline::application::flows::TrackStatePatch;
use shitateya_core::features::timeline::domain::export_encoding::MAX_CRF;
use shitateya_core::features::timeline::domain::{
    AdjustmentClip, AudioMixPreset, AudioSplitEdit, AudioVolumeInterpolation, AudioVolumeKeyframe,
    BeatDetectionOptions, ClipColorAdjustment, ClipFitMode, ClipPlacementMode, ClipTransform,
    DuckingRule, EasingKind, EffectKind, EffectSpec, EncoderSpeed, ExportQuality, FrameRateMode,
    KeyframePatch, KeyframeProperty, KeyframeSpec, LoudnessPreset, SpeedKeyframe, SpeedRampSegment,
    SpeedRampSpec, StyledTransitionSpec, SubtitleAnimation, SubtitleCue, SubtitlePosition,
    SubtitleStyle, TimelineBlendMode, TimelineClip, TimelineError, TimelineMarker,
    TimelineMarkerKind, TimelineSequence, TrackKind, TransitionKind, TransitionSpec,
    TransitionStyle, VideoEncodingSettings, VideoExportSpec, MAX_AUDIO_GAIN_DB, MAX_AUDIO_PAN,
    MAX_COMPRESSOR_ATTACK_MS, MAX_COMPRESSOR_MAKEUP_DB, MAX_COMPRESSOR_RATIO,
    MAX_COMPRESSOR_RELEASE_MS, MAX_COMPRESSOR_THRESHOLD_DB, MAX_EQ_BAND_GAIN_DB, MAX_EQ_LOW_CUT_HZ,
    MAX_NOISE_REDUCTION_FLOOR_DB, MAX_VOLUME_KEYFRAME_DB, MIN_AUDIO_GAIN_DB, MIN_AUDIO_PAN,
    MIN_COMPRESSOR_ATTACK_MS, MIN_COMPRESSOR_MAKEUP_DB, MIN_COMPRESSOR_RATIO,
    MIN_COMPRESSOR_RELEASE_MS, MIN_COMPRESSOR_THRESHOLD_DB, MIN_EQ_BAND_GAIN_DB, MIN_EQ_LOW_CUT_HZ,
    MIN_NOISE_REDUCTION_FLOOR_DB, MIN_VOLUME_KEYFRAME_DB,
};
use shitateya_core::media_binaries::{is_media_binary_available, MediaBinary};
use shitateya_core::shared::font_catalog::FontResolution;

pub fn version_line() -> String {
    format!("shitateya {}", env!("CARGO_PKG_VERSION"))
}

pub fn usage_text() -> &'static str {
    "Shitateya — Non-destructive photo, composite & timeline video studio\n\
\n\
Usage:\n\
  shitateya [project.sht]                          Launch desktop GUI (optionally opening a .sht file)\n\
  shitateya --version | -V                         Print version and exit\n\
  shitateya --help | -h                            Show this help message\n\
  shitateya cli <subcommand> [args...]             Run headless CLI against shitateya-core\n\
  shitateya mcp                                    Run headless stdio MCP server (JSON-RPC 2.0)\n\
\n\
CLI subcommands:\n\
  shitateya cli info                               Print engine capabilities as JSON\n\
  shitateya cli tools                              List available MCP tool descriptors as JSON\n\
  shitateya cli init <project.sht> [options]       Create a non-destructive .sht project file\n\
  shitateya cli inspect <project.sht>              Inspect canvas, media pool, layers, and timeline\n\
  shitateya cli apply <project.sht> <op> [json]    Execute an edit operation and persist .sht\n\
  shitateya cli render-frame <project.sht> <ms> <out.png>  Render timeline preview frame PNG\n\
  shitateya cli export-image <project.sht> <out>   Export rendered still image (png/jpeg/webp)\n\
  shitateya cli export-psd <project.sht> <out.psd> Export Photoshop multi-layer .psd document\n\
  shitateya cli export-video <project.sht> <out>   Export timeline video via FFmpeg (mp4)\n"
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

/// Loads a `.sht` (or legacy `.json`) project bundle including Photo, MediaPool,
/// and Timeline into `app`.
pub fn load_project_bundle(
    app: &ShitateyaApp,
    project_path: &str,
    source: &str,
) -> Result<(ProjectSnapshot, TimelineSequence), String> {
    let snapshot = app
        .open_project_from_path(project_path, source)
        .map_err(|err| err.to_string())?;
    let timeline = app
        .get_timeline(&snapshot.document.id)
        .map_err(|err| err.to_string())?;
    Ok((snapshot, timeline))
}

/// Persists Photo, MediaPool, and Timeline atomically into a single `.sht` file.
pub fn save_project_bundle(
    app: &ShitateyaApp,
    project_id: &str,
    project_path: &str,
) -> Result<(ProjectSnapshot, TimelineSequence), String> {
    let snapshot = app
        .save_project_to_path(project_id, project_path)
        .map_err(|err| err.to_string())?;
    let timeline = app
        .get_timeline(project_id)
        .map_err(|err| err.to_string())?;
    Ok((snapshot, timeline))
}

struct LoadedSession {
    project_id: String,
    fingerprint: Option<FileFingerprint>,
}

/// Session-aware MCP tool executor backed by `ShitateyaApp` and atomic `.sht` files.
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
    ) -> Result<(ProjectSnapshot, TimelineSequence, String), AgentBridgeError> {
        let (snapshot, timeline) = save_project_bundle(self.app, project_id, project_path)
            .map_err(AgentBridgeError::SyncFailure)?;
        let saved_path = snapshot
            .file_path
            .clone()
            .unwrap_or_else(|| project_path.to_string());
        let fp = read_file_fingerprint(&saved_path).map_err(AgentBridgeError::SyncFailure)?;

        let mut guard = self
            .sessions
            .lock()
            .map_err(|_| AgentBridgeError::SyncFailure("MCP session lock poisoned".to_string()))?;
        guard.insert(
            saved_path.clone(),
            LoadedSession {
                project_id: project_id.to_string(),
                fingerprint: fp.clone(),
            },
        );
        if saved_path != project_path {
            guard.insert(
                project_path.to_string(),
                LoadedSession {
                    project_id: project_id.to_string(),
                    fingerprint: fp,
                },
            );
        }
        Ok((snapshot, timeline, saved_path))
    }

    fn map_core_error(&self, project_id: &str, err: CoreError) -> AgentBridgeError {
        match err {
            CoreError::Timeline(TimelineError::TrackNotFound(missing_id)) => {
                let track_ids: Vec<String> = self
                    .app
                    .get_timeline(project_id)
                    .map(|seq| seq.tracks.into_iter().map(|t| t.id).collect())
                    .unwrap_or_default();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "トラック",
                    &missing_id,
                    &track_ids,
                    3,
                ))
            }
            CoreError::Timeline(TimelineError::ClipNotFound(missing_id)) => {
                let clip_ids: Vec<String> = self
                    .app
                    .get_timeline(project_id)
                    .map(|seq| {
                        seq.tracks
                            .into_iter()
                            .flat_map(|t| t.clips.into_iter().map(|c| c.id))
                            .collect()
                    })
                    .unwrap_or_default();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "クリップ",
                    &missing_id,
                    &clip_ids,
                    3,
                ))
            }
            CoreError::Project(ProjectError::LayerNotFound(missing_id)) => {
                let layer_ids: Vec<String> = self
                    .app
                    .get_project(project_id)
                    .map(|snap| snap.document.layers.into_iter().map(|l| l.id).collect())
                    .unwrap_or_default();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "レイヤー",
                    &missing_id,
                    &layer_ids,
                    3,
                ))
            }
            CoreError::Project(ProjectError::MediaAssetNotFound(missing_id)) => {
                let asset_ids: Vec<String> = self
                    .app
                    .get_project(project_id)
                    .map(|snap| snap.document.media_pool.into_iter().map(|a| a.id).collect())
                    .unwrap_or_default();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "メディア素材",
                    &missing_id,
                    &asset_ids,
                    3,
                ))
            }
            CoreError::Timeline(TimelineError::KeyframeNotFound(missing_id)) => {
                let kf_ids: Vec<String> = self
                    .app
                    .get_timeline(project_id)
                    .map(|seq| {
                        seq.tracks
                            .into_iter()
                            .flat_map(|t| t.clips.into_iter())
                            .flat_map(|c| c.keyframes.into_iter().map(|k| k.id))
                            .collect()
                    })
                    .unwrap_or_default();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "キーフレーム",
                    &missing_id,
                    &kf_ids,
                    3,
                ))
            }
            CoreError::Timeline(TimelineError::EffectNotFound(missing_id)) => {
                let effect_ids: Vec<String> = self
                    .app
                    .get_timeline(project_id)
                    .map(|seq| {
                        seq.tracks
                            .into_iter()
                            .flat_map(|t| t.clips.into_iter())
                            .flat_map(|c| c.effects.into_iter().map(|e| e.id))
                            .collect()
                    })
                    .unwrap_or_default();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "エフェクト",
                    &missing_id,
                    &effect_ids,
                    3,
                ))
            }
            CoreError::Timeline(TimelineError::SubtitleCueNotFound(missing_id)) => {
                let cue_ids: Vec<String> = self
                    .app
                    .get_timeline(project_id)
                    .map(|seq| {
                        seq.tracks
                            .into_iter()
                            .flat_map(|t| t.subtitle_cues.into_iter().map(|c| c.id))
                            .collect()
                    })
                    .unwrap_or_default();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "字幕キュー",
                    &missing_id,
                    &cue_ids,
                    3,
                ))
            }
            other => AgentBridgeError::SyncFailure(other.to_string()),
        }
    }
}

impl McpToolExecutorPort for ShitateyaMcpExecutor<'_> {
    fn execute_batch_edit(&self, arguments: &Value) -> Option<Result<Value, AgentBridgeError>> {
        Some(self.tool_batch_edit(arguments))
    }

    fn execute_tool(&self, tool_name: &str, arguments: &Value) -> Result<Value, AgentBridgeError> {
        let args = arguments.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest("Tool arguments must be a JSON object".to_string())
        })?;
        validate_known_tool_arguments(tool_name, args)?;

        match tool_name {
            "get_editing_recipes" => return self.tool_get_editing_recipes(args),
            "batch_edit" => return self.tool_batch_edit(arguments),
            "list_presets" => return self.tool_list_presets(args),
            "tune_preset" => return self.tool_tune_preset(args),
            "save_custom_macro" => return self.tool_save_custom_macro(args),
            "duplicate_preset" => return self.tool_duplicate_preset(args),
            "delete_preset" => return self.tool_delete_preset(args),
            "export_preset_json" => return self.tool_export_preset_json(args),
            "import_preset_json" => return self.tool_import_preset_json(args),
            _ => {}
        }

        let project_path = required_str(args, "project_path")?;

        match tool_name {
            "create_project" => self.tool_create_project(project_path, args),
            "inspect_project" => self.tool_inspect_project(project_path),
            "preflight_project" => self.tool_preflight_project(project_path),
            "add_media_assets" => self.tool_add_media_assets(project_path, args),
            "remove_media_asset" => self.tool_remove_media_asset(project_path, args),
            "add_layer" => self.tool_add_layer(project_path, args),
            "add_text_layer" => self.tool_add_text_layer(project_path, args),
            "add_shape_layer" => self.tool_add_shape_layer(project_path, args),
            "update_text_layer" => self.tool_update_text_layer(project_path, args),
            "update_shape_layer" => self.tool_update_shape_layer(project_path, args),
            "duplicate_layer" => self.tool_duplicate_layer(project_path, args),
            "remove_layer" => self.tool_remove_layer(project_path, args),
            "rename_layer" => self.tool_rename_layer(project_path, args),
            "set_layer_locked" => self.tool_set_layer_locked(project_path, args),
            "set_layer_transform" => self.tool_set_layer_transform(project_path, args),
            "add_layer_effect" => self.tool_add_layer_effect(project_path, args),
            "remove_layer_effect" => self.tool_remove_layer_effect(project_path, args),
            "get_photo_histogram" => self.tool_get_photo_histogram(project_path),
            "import_psd" => self.tool_import_psd(project_path, args),
            "update_layer" => self.tool_update_layer(project_path, args),
            "apply_adjustment" => self.tool_apply_adjustment(project_path, args),
            "apply_crop" => self.tool_apply_crop(project_path, args),
            "set_tone_curve" => self.tool_set_tone_curve(project_path, args),
            "set_color_wheels" => self.tool_set_color_wheels(project_path, args),
            "set_selection" => self.tool_set_selection(project_path, args),
            "clear_selection" => self.tool_clear_selection(project_path),
            "append_layer_brush_stroke" => self.tool_append_layer_brush_stroke(project_path, args),
            "clear_layer_brush_strokes" => self.tool_clear_layer_brush_strokes(project_path, args),
            "sample_photo_pixel" => self.tool_sample_photo_pixel(project_path, args),
            "undo_project" => self.tool_undo_or_redo(project_path, true),
            "redo_project" => self.tool_undo_or_redo(project_path, false),
            "add_timeline_track" => self.tool_add_timeline_track(project_path, args),
            "set_track_state" => self.tool_set_track_state(project_path, args),
            "set_track_audio_mix" => self.tool_set_track_audio_mix(project_path, args),
            "set_clip_audio_mix" => self.tool_set_clip_audio_mix(project_path, args),
            "add_timeline_clip" => self.tool_add_timeline_clip(project_path, args),
            "append_media_clips" => self.tool_append_media_clips(project_path, args),
            "move_timeline_clip" => self.tool_move_timeline_clip(project_path, args),
            "trim_timeline_clip" => self.tool_trim_timeline_clip(project_path, args),
            "split_timeline_clip" => self.tool_split_timeline_clip(project_path, args),
            "remove_timeline_clip" => self.tool_remove_timeline_clip(project_path, args),
            "update_clip_transform" => self.tool_update_clip_transform(project_path, args),
            "update_clip_adjustment" => self.tool_update_clip_adjustment(project_path, args),
            "set_clip_transition" => self.tool_set_clip_transition(project_path, args),
            "upsert_clip_keyframe" => self.tool_upsert_clip_keyframe(project_path, args),
            "update_clip_keyframe" => self.tool_update_clip_keyframe(project_path, args),
            "remove_clip_keyframe" => self.tool_remove_clip_keyframe(project_path, args),
            "set_clip_blend_mode" => self.tool_set_clip_blend_mode(project_path, args),
            "add_clip_effect" => self.tool_add_clip_effect(project_path, args),
            "remove_clip_effect" => self.tool_remove_clip_effect(project_path, args),
            "upsert_ducking_rule" => self.tool_upsert_ducking_rule(project_path, args),
            "set_audio_mix_preset" => self.tool_set_audio_mix_preset(project_path, args),
            "upsert_subtitle_cue" => self.tool_upsert_subtitle_cue(project_path, args),
            "remove_subtitle_cue" => self.tool_remove_subtitle_cue(project_path, args),
            "import_subtitles_srt" => self.tool_import_subtitles_srt(project_path, args),
            "export_subtitles_srt" => self.tool_export_subtitles_srt(project_path, args),
            "render_timeline_frame" => self.tool_render_timeline_frame(project_path, args),
            "export_image" => self.tool_export_image(project_path, args),
            "export_psd" => self.tool_export_psd(project_path, args),
            "export_video" => self.tool_export_video(project_path, args),
            "upsert_adjustment_clip" => self.tool_upsert_adjustment_clip(project_path, args),
            "remove_adjustment_clip" => self.tool_remove_adjustment_clip(project_path, args),
            "set_audio_split_edit" => self.tool_set_audio_split_edit(project_path, args),
            "remove_audio_split_edit" => self.tool_remove_audio_split_edit(project_path, args),
            "set_clip_speed_ramp" => self.tool_set_clip_speed_ramp(project_path, args),
            "remove_clip_speed_ramp" => self.tool_remove_clip_speed_ramp(project_path, args),
            "set_styled_transition" => self.tool_set_styled_transition(project_path, args),
            "remove_styled_transition" => self.tool_remove_styled_transition(project_path, args),
            "add_timeline_marker" => self.tool_add_timeline_marker(project_path, args),
            "remove_timeline_marker" => self.tool_remove_timeline_marker(project_path, args),
            "snap_to_nearest_marker" => self.tool_snap_to_nearest_marker(project_path, args),
            "set_clip_fit_mode" => self.tool_set_clip_fit_mode(project_path, args),
            "apply_preset_to_clip" => self.tool_apply_preset_to_clip(project_path, args),
            "detect_audio_beats_to_markers" => {
                self.tool_detect_audio_beats_to_markers(project_path, args)
            }
            "list_missing_assets" => self.tool_list_missing_assets(project_path),
            "collect_project_assets" => self.tool_collect_project_assets(project_path),
            "relink_missing_assets" => self.tool_relink_missing_assets(project_path, args),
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
        let name = opt_str(args, "name")?
            .unwrap_or("Untitled Project")
            .to_string();
        let canvas = CanvasSpec {
            width: opt_u32(args, "width")?.unwrap_or(1920),
            height: opt_u32(args, "height")?.unwrap_or(1080),
            fps: opt_u32(args, "fps")?.unwrap_or(30),
            background_hex: opt_str(args, "background_hex")?
                .unwrap_or("#18191c")
                .to_string(),
        };
        validate_f64_range("width", f64::from(canvas.width), 1.0, 16_384.0, Some("px"))?;
        validate_f64_range(
            "height",
            f64::from(canvas.height),
            1.0,
            16_384.0,
            Some("px"),
        )?;
        validate_f64_range("fps", f64::from(canvas.fps), 1.0, 240.0, Some("fps"))?;
        let created = self
            .app
            .create_project(name, canvas, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) =
            self.persist_session(project_path, &created.document.id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_inspect_project(&self, project_path: &str) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let snapshot = self
            .app
            .get_project(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let missing_assets = self
            .app
            .list_missing_assets(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let mut response = project_bundle_response(project_path, &snapshot, &timeline);
        response["missing_assets"] = json!(missing_assets);
        Ok(response)
    }

    fn tool_preflight_project(&self, project_path: &str) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let report = self
            .app
            .preflight_project(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let warnings: Vec<&PreflightIssue> = report
            .issues
            .iter()
            .filter(|issue| issue.severity == PreflightSeverity::Warning)
            .collect();
        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "ok": report.ok,
            "error_count": report.error_count,
            "warning_count": report.warning_count,
            "issues": report.issues,
            "warnings": warnings,
        }))
    }

    fn tool_add_media_assets(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let paths = req_string_vec(args, "paths")?;
        let project_id = self.ensure_loaded(project_path)?;
        let (_, added) = self
            .app
            .add_media_assets(&project_id, &paths, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("added_assets".to_string(), json!(added));
        }
        Ok(resp)
    }

    fn tool_remove_media_asset(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let asset_id = required_str(args, "asset_id")?;
        self.app
            .remove_media_asset(&project_id, asset_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_add_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let name = required_str(args, "name")?.to_string();
        let kind = match opt_str(args, "kind")?.unwrap_or("image") {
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
        let prepared = match kind {
            LayerKind::SolidFill => {
                let raw_fill = opt_str(args, "fill_hex")?
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(
                            "Solid fill layer requires a fill color: specify 'fill_hex' as #RRGGBB or #RRGGBBAA (e.g. \"#1e293b\")"
                                .to_string(),
                        )
                    })?
                    .to_string();
                PreparedLayerAdd::SolidFill(raw_fill)
            }
            LayerKind::Text => PreparedLayerAdd::Text(parse_text_layer_spec_from_args(args)?),
            LayerKind::Image | LayerKind::Adjustment => {
                let source_path = opt_str(args, "source_path")?.map(str::to_string);
                PreparedLayerAdd::Basic { kind, source_path }
            }
        };
        let project_id = self.ensure_loaded(project_path)?;
        let text_font_resolution = if let PreparedLayerAdd::Text(ref spec) = prepared {
            Some(
                self.app
                    .resolve_photo_text_font(&spec.font_family, Some(&spec.text)),
            )
        } else {
            None
        };
        let updated = match prepared {
            PreparedLayerAdd::SolidFill(fill_hex) => self
                .app
                .add_solid_fill_layer(&project_id, name, fill_hex, &self.source)
                .map_err(map_layer_spec_error)?,
            PreparedLayerAdd::Text(spec) => self
                .app
                .add_text_layer(&project_id, name, spec, &self.source)
                .map_err(map_layer_spec_error)?,
            PreparedLayerAdd::Basic { kind, source_path } => self
                .app
                .add_layer(&project_id, name, kind, source_path, &self.source)
                .map_err(map_layer_spec_error)?,
        };
        let added_layer_id = updated
            .document
            .layers
            .last()
            .map(|layer| layer.id.clone())
            .unwrap_or_default();
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("added_layer_id".to_string(), Value::String(added_layer_id));
            if let Some(resolution) = text_font_resolution {
                attach_font_diagnostics(map, resolution);
            }
        }
        Ok(resp)
    }

    fn tool_add_text_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let name = required_str(args, "name")?.to_string();
        let nested_spec = opt_object(args, "spec")?;
        if let Some(obj) = nested_spec {
            validate_object_keys(
                "parameter 'spec'",
                obj,
                &[
                    "align",
                    "color_hex",
                    "font_family",
                    "font_size",
                    "line_height",
                    "outline_color_hex",
                    "outline_width",
                    "text",
                ],
            )?;
        }
        let spec_map = nested_spec.unwrap_or(args);
        let spec = parse_text_layer_spec_from_args(spec_map)?;
        let project_id = self.ensure_loaded(project_path)?;
        let font_resolution = self
            .app
            .resolve_photo_text_font(&spec.font_family, Some(&spec.text));
        let updated = self
            .app
            .add_text_layer(&project_id, name, spec, &self.source)
            .map_err(map_layer_spec_error)?;
        let added_layer_id = updated
            .document
            .layers
            .last()
            .map(|layer| layer.id.clone())
            .unwrap_or_default();
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("added_layer_id".to_string(), Value::String(added_layer_id));
            attach_font_diagnostics(map, font_resolution);
        }
        Ok(resp)
    }

    fn tool_add_shape_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let name = required_str(args, "name")?.to_string();
        let nested_spec = opt_object(args, "spec")?;
        if let Some(obj) = nested_spec {
            validate_object_keys(
                "parameter 'spec'",
                obj,
                &[
                    "corner_radius",
                    "fill_hex",
                    "height_px",
                    "kind",
                    "stroke_hex",
                    "stroke_width",
                    "width_px",
                ],
            )?;
        }
        let spec_map = nested_spec.unwrap_or(args);
        let kind = match opt_str(spec_map, "kind")? {
            Some(key) => parse_shape_kind(key)?,
            None => ShapeKind::Rectangle,
        };
        let explicit_fill = spec_map.contains_key("fill_hex");
        let stroke_hex = opt_str(spec_map, "stroke_hex")?.map(str::to_string);
        let fill_hex = if explicit_fill {
            opt_str(spec_map, "fill_hex")?.map(str::to_string)
        } else if stroke_hex.is_some() {
            None
        } else {
            Some("#ffffff".to_string())
        };
        let width_px = opt_u32(spec_map, "width_px")?;
        let height_px = opt_u32(spec_map, "height_px")?;
        let x = opt_f64(args, "x")?;
        let y = opt_f64(args, "y")?;
        let spec = ShapeLayerSpec {
            kind,
            fill_hex,
            stroke_hex,
            stroke_width: opt_f64(spec_map, "stroke_width")?.unwrap_or(0.0),
            corner_radius: opt_f64(spec_map, "corner_radius")?.unwrap_or(0.0),
            width_px,
            height_px,
        };
        let project_id = self.ensure_loaded(project_path)?;
        let updated = self
            .app
            .add_shape_layer_at(&project_id, name, spec, x, y, &self.source)
            .map_err(|err| match err {
                CoreError::Project(ProjectError::InvalidSpec(msg)) => {
                    AgentBridgeError::InvalidRequest(msg)
                }
                other => self.map_core_error(&project_id, other),
            })?;
        let added_layer_id = updated
            .document
            .layers
            .last()
            .map(|layer| layer.id.clone())
            .unwrap_or_default();
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("added_layer_id".to_string(), Value::String(added_layer_id));
        }
        Ok(resp)
    }

    fn tool_update_text_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let layer_id = required_str(args, "layer_id")?;
        let text = match args.get("text") {
            None => None,
            Some(Value::Null) => {
                return Err(AgentBridgeError::InvalidRequest(
                    "Text layer parameter 'text' must not be null or empty".to_string(),
                ));
            }
            Some(Value::String(s)) if s.trim().is_empty() => {
                return Err(AgentBridgeError::InvalidRequest(
                    "Text layer parameter 'text' must not be empty or whitespace-only".to_string(),
                ));
            }
            Some(Value::String(s)) => Some(s.clone()),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'text' must be a string, got {} {other}",
                    json_type_name(other)
                )));
            }
        };
        let font_family = match args.get("font_family") {
            None => None,
            Some(Value::Null) => {
                return Err(AgentBridgeError::InvalidRequest(
                    "Text layer parameter 'font_family' must not be null or empty".to_string(),
                ));
            }
            Some(Value::String(s)) if s.trim().is_empty() => {
                return Err(AgentBridgeError::InvalidRequest(
                    "Text layer parameter 'font_family' must not be empty".to_string(),
                ));
            }
            Some(Value::String(s)) => Some(s.clone()),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'font_family' must be a string, got {} {other}",
                    json_type_name(other)
                )));
            }
        };
        let color_hex = match args.get("color_hex") {
            None => None,
            Some(Value::Null) => {
                return Err(AgentBridgeError::InvalidRequest(
                    "Text layer parameter 'color_hex' must not be null".to_string(),
                ));
            }
            Some(Value::String(s)) => Some(s.clone()),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'color_hex' must be a string, got {} {other}",
                    json_type_name(other)
                )));
            }
        };
        let align = match args.get("align") {
            None => None,
            Some(Value::Null) => {
                return Err(AgentBridgeError::InvalidRequest(
                    "Text layer parameter 'align' must not be null".to_string(),
                ));
            }
            Some(Value::String(key)) => Some(parse_text_align(key)?),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'align' must be a string, got {} {other}",
                    json_type_name(other)
                )));
            }
        };
        let outline_color_hex = match args.get("outline_color_hex") {
            None => None,
            Some(Value::Null) => Some(None),
            Some(Value::String(s)) => Some(Some(s.clone())),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'outline_color_hex' must be a string or null, got {} {other}",
                    json_type_name(other)
                )));
            }
        };
        let patch = TextLayerPatch {
            text,
            font_family,
            font_size: opt_f64(args, "font_size")?,
            color_hex,
            align,
            line_height: opt_f64(args, "line_height")?,
            outline_color_hex,
            outline_width: opt_f64(args, "outline_width")?,
        };
        let project_id = self.ensure_loaded(project_path)?;
        let updated = self
            .app
            .update_text_layer(&project_id, layer_id, patch, &self.source)
            .map_err(|err| match err {
                CoreError::Project(ProjectError::InvalidSpec(msg)) => {
                    AgentBridgeError::InvalidRequest(msg)
                }
                other => self.map_core_error(&project_id, other),
            })?;
        let font_resolution = updated
            .document
            .layers
            .iter()
            .find(|l| l.id == layer_id)
            .and_then(|l| l.text_spec.as_ref())
            .map(|spec| {
                self.app
                    .resolve_photo_text_font(&spec.font_family, Some(&spec.text))
            });
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert(
                "updated_layer_id".to_string(),
                Value::String(layer_id.to_string()),
            );
            if let Some(resolution) = font_resolution {
                attach_font_diagnostics(map, resolution);
            }
        }
        Ok(resp)
    }

    fn tool_update_shape_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let layer_id = required_str(args, "layer_id")?;
        let kind = match args.get("kind") {
            None => None,
            Some(Value::Null) => {
                return Err(AgentBridgeError::InvalidRequest(
                    "Shape layer parameter 'kind' must not be null".to_string(),
                ));
            }
            Some(Value::String(key)) => Some(parse_shape_kind(key)?),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'kind' must be a string, got {} {other}",
                    json_type_name(other)
                )));
            }
        };
        let fill_hex = match args.get("fill_hex") {
            None => None,
            Some(Value::Null) => Some(None),
            Some(Value::String(s)) => Some(Some(s.clone())),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'fill_hex' must be a string or null, got {} {other}",
                    json_type_name(other)
                )));
            }
        };
        let stroke_hex = match args.get("stroke_hex") {
            None => None,
            Some(Value::Null) => Some(None),
            Some(Value::String(s)) => Some(Some(s.clone())),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'stroke_hex' must be a string or null, got {} {other}",
                    json_type_name(other)
                )));
            }
        };
        let patch = ShapeLayerPatch {
            kind,
            fill_hex,
            stroke_hex,
            stroke_width: opt_f64(args, "stroke_width")?,
            corner_radius: opt_f64(args, "corner_radius")?,
            width_px: opt_u32(args, "width_px")?,
            height_px: opt_u32(args, "height_px")?,
            x: opt_f64(args, "x")?,
            y: opt_f64(args, "y")?,
        };
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .update_shape_layer(&project_id, layer_id, patch, &self.source)
            .map_err(|err| match err {
                CoreError::Project(ProjectError::InvalidSpec(msg)) => {
                    AgentBridgeError::InvalidRequest(msg)
                }
                other => self.map_core_error(&project_id, other),
            })?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert(
                "updated_layer_id".to_string(),
                Value::String(layer_id.to_string()),
            );
        }
        Ok(resp)
    }

    fn tool_duplicate_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let layer_id = required_str(args, "layer_id")?;
        let updated = self
            .app
            .duplicate_layer(&project_id, layer_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let duplicated_layer_id = updated
            .document
            .layers
            .iter()
            .position(|layer| layer.id == layer_id)
            .and_then(|idx| updated.document.layers.get(idx + 1))
            .map(|layer| layer.id.clone())
            .unwrap_or_default();
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert(
                "duplicated_layer_id".to_string(),
                Value::String(duplicated_layer_id),
            );
        }
        Ok(resp)
    }

    fn tool_remove_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let layer_id = required_str(args, "layer_id")?;
        self.app
            .remove_layer(&project_id, layer_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_rename_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let layer_id = required_str(args, "layer_id")?;
        let new_name = match opt_str(args, "new_name")? {
            Some(s) => s,
            None => opt_str(args, "name")?.ok_or_else(|| {
                AgentBridgeError::InvalidRequest(
                    "Missing required string argument 'new_name'".to_string(),
                )
            })?,
        };
        if new_name.trim().is_empty() {
            return Err(AgentBridgeError::InvalidRequest(
                "parameter 'new_name' must be a non-empty string".to_string(),
            ));
        }
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .rename_layer(&project_id, layer_id, new_name.to_string(), &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_layer_locked(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let layer_id = required_str(args, "layer_id")?;
        let locked = required_bool(args, "locked")?;
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .set_layer_locked(&project_id, layer_id, locked, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_layer_transform(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let layer_id = required_str(args, "layer_id")?;
        let nested_transform = opt_object(args, "transform")?;
        let source_map = nested_transform.unwrap_or(args);
        let project_id = self.ensure_loaded(project_path)?;
        let current = self
            .app
            .get_project(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let existing_layer = current
            .document
            .layers
            .iter()
            .find(|l| l.id == layer_id)
            .ok_or_else(|| {
                let layer_ids: Vec<&str> = current
                    .document
                    .layers
                    .iter()
                    .map(|l| l.id.as_str())
                    .collect();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "レイヤー",
                    layer_id,
                    &layer_ids,
                    3,
                ))
            })?;
        let merged = merge_layer_transform(
            &existing_layer.transform,
            source_map,
            nested_transform.is_some(),
        )?;

        self.app
            .set_layer_transform(&project_id, layer_id, merged, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_add_layer_effect(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let layer_id = required_str(args, "layer_id")?;
        let outer_effect = opt_object(args, "effect")?;
        let entry_is_nested =
            outer_effect.is_some_and(|obj| obj.contains_key("id") || obj.contains_key("effect"));
        let entry_map = if entry_is_nested {
            let obj = outer_effect.expect("checked above");
            validate_object_keys(
                "parameter 'effect'",
                obj,
                &[
                    "blur_radius",
                    "color_hex",
                    "corner_radius",
                    "effect",
                    "enabled",
                    "id",
                    "kind",
                    "offset_x",
                    "offset_y",
                    "opacity",
                    "radius",
                    "radius_px",
                    "type",
                    "width",
                    "width_px",
                ],
            )?;
            obj
        } else {
            args
        };
        let id = required_str(entry_map, "id")?.to_string();
        let enabled = opt_bool(entry_map, "enabled")?.unwrap_or(true);
        let inner_effect = opt_object(entry_map, "effect")?;
        if let Some(obj) = inner_effect {
            validate_object_keys(
                "parameter 'effect'",
                obj,
                &[
                    "blur_radius",
                    "color_hex",
                    "corner_radius",
                    "kind",
                    "offset_x",
                    "offset_y",
                    "opacity",
                    "radius",
                    "radius_px",
                    "type",
                    "width",
                    "width_px",
                ],
            )?;
        }
        let kind_map = inner_effect.unwrap_or(entry_map);
        let effect = parse_layer_effect_kind(kind_map)?;

        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .add_layer_effect(
                &project_id,
                layer_id,
                LayerEffectEntry {
                    id,
                    enabled,
                    effect,
                },
                &self.source,
            )
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_remove_layer_effect(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let layer_id = required_str(args, "layer_id")?;
        let effect_id = required_str(args, "effect_id")?;
        self.app
            .remove_layer_effect(&project_id, layer_id, effect_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_get_photo_histogram(&self, project_path: &str) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let histogram = self
            .app
            .get_photo_histogram(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "histogram": histogram,
        }))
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
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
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
            .ok_or_else(|| {
                let layer_ids: Vec<&str> = current
                    .document
                    .layers
                    .iter()
                    .map(|l| l.id.as_str())
                    .collect();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "レイヤー",
                    layer_id,
                    &layer_ids,
                    3,
                ))
            })?;

        let blend_mode = match opt_str(args, "blend_mode")? {
            Some(key) => Some(parse_blend_mode(key)?),
            None => None,
        };
        let opacity = opt_f64(args, "opacity")?;
        if let Some(op) = opacity {
            validate_f64_range("opacity", op, 0.0, 1.0, None)?;
        }
        let adj_obj = match opt_object(args, "adjustment")? {
            Some(obj) => Some(obj),
            None => opt_object(args, "color_adjust")?,
        };
        let adjustment = match adj_obj {
            Some(obj) => Some(merge_color_adjustment(
                &existing_layer.adjustment,
                obj,
                true,
            )?),
            None => None,
        };
        if let Some(ref adj) = adjustment {
            validate_color_adjustment_args(adj)?;
        }

        let patch = LayerPatch {
            name: opt_str(args, "name")?.map(str::to_string),
            visible: opt_bool(args, "visible")?,
            opacity,
            blend_mode,
            adjustment,
            locked: opt_bool(args, "locked")?,
        };

        self.app
            .update_layer(&project_id, layer_id, patch, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_apply_adjustment(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let nested_adj = opt_object(args, "adjustment")?;
        let source_map = nested_adj.unwrap_or(args);
        let project_id = self.ensure_loaded(project_path)?;
        let current = self
            .app
            .get_project(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let merged = merge_color_adjustment(
            &current.document.master_adjustment,
            source_map,
            nested_adj.is_some(),
        )?;
        validate_color_adjustment_args(&merged)?;

        self.app
            .apply_master_adjustment(&project_id, merged, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_apply_crop(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let clear = opt_bool(args, "clear")?.unwrap_or(false);
        let crop = if clear {
            None
        } else {
            let nested_crop = opt_object(args, "crop")?;
            if let Some(obj) = nested_crop {
                validate_object_keys(
                    "parameter 'crop'",
                    obj,
                    &["height", "rotation_deg", "width", "x", "y"],
                )?;
            }
            let source_map = nested_crop.unwrap_or(args);
            Some(CropRect {
                x: opt_u32(source_map, "x")?.unwrap_or(0),
                y: opt_u32(source_map, "y")?.unwrap_or(0),
                width: required_u32(source_map, "width")?,
                height: required_u32(source_map, "height")?,
                rotation_deg: opt_f64(source_map, "rotation_deg")?.unwrap_or(0.0),
            })
        };
        let project_id = self.ensure_loaded(project_path)?;

        self.app
            .apply_crop(&project_id, crop, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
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
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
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
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_track_state(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let default_fit_mode = optional_fit_choice(args, "default_fit_mode")?;
        let volume_db = opt_f64(args, "volume_db")?;
        if let Some(db) = volume_db {
            validate_f64_range(
                "volume_db",
                db,
                MIN_AUDIO_GAIN_DB,
                MAX_AUDIO_GAIN_DB,
                Some("dB"),
            )?;
        }
        let patch = TrackStatePatch {
            muted: opt_bool(args, "muted")?,
            solo: opt_bool(args, "solo")?,
            visible: opt_bool(args, "visible")?,
            volume_db,
        };
        let project_id = self.ensure_loaded(project_path)?;
        let changes_state = ["muted", "solo", "visible", "volume_db"]
            .iter()
            .any(|key| args.contains_key(*key));
        if changes_state || default_fit_mode.is_none() {
            self.app
                .set_track_state(&project_id, track_id, patch, &self.source)
                .map_err(|err| self.map_core_error(&project_id, err))?;
        }
        if let Some(fit_mode) = default_fit_mode {
            self.app
                .set_track_default_fit_mode(&project_id, track_id, fit_mode, &self.source)
                .map_err(|err| self.map_core_error(&project_id, err))?;
        }
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_add_timeline_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let placement_mode = match opt_str(args, "placement_mode")? {
            Some(key) => parse_placement_mode(key)?,
            None => ClipPlacementMode::Append,
        };
        let nested_clip = opt_object(args, "clip")?;
        if let Some(obj) = nested_clip {
            validate_object_keys(
                "parameter 'clip'",
                obj,
                &[
                    "adjustment",
                    "audio_gain_db",
                    "duration_ms",
                    "fade_in_ms",
                    "fade_out_ms",
                    "fit_mode",
                    "id",
                    "muted",
                    "name",
                    "source_in_ms",
                    "source_path",
                    "start_ms",
                    "transform",
                    "transition_in",
                    "volume_db",
                ],
            )?;
        }
        let clip_map = nested_clip.unwrap_or(args);

        let transform = match opt_object(clip_map, "transform")? {
            Some(obj) => merge_clip_transform(&ClipTransform::default(), obj, true)?,
            None => ClipTransform::default(),
        };
        let adjustment = match opt_object(clip_map, "adjustment")? {
            Some(obj) => merge_clip_adjustment(&ClipColorAdjustment::default(), obj, true)?,
            None => ClipColorAdjustment::default(),
        };
        let transition_in = match opt_object(clip_map, "transition_in")? {
            Some(obj) => Some(parse_transition_spec(obj, true)?),
            None => None,
        };

        validate_clip_transform_args(&transform)?;
        validate_clip_adjustment_args(&adjustment)?;
        let volume_db = opt_f64(clip_map, "volume_db")?.unwrap_or(0.0);
        validate_f64_range(
            "volume_db",
            volume_db,
            MIN_AUDIO_GAIN_DB,
            MAX_AUDIO_GAIN_DB,
            Some("dB"),
        )?;
        let audio_gain_db = opt_f64(clip_map, "audio_gain_db")?.unwrap_or(0.0);
        validate_f64_range(
            "audio_gain_db",
            audio_gain_db,
            MIN_AUDIO_GAIN_DB,
            MAX_AUDIO_GAIN_DB,
            Some("dB"),
        )?;
        let duration_ms = required_u32(clip_map, "duration_ms")?;
        if duration_ms == 0 {
            return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
                "duration_ms",
                0.0,
                1.0,
                f64::from(u32::MAX),
                Some("ms"),
            )));
        }

        let clip = TimelineClip {
            id: required_str(clip_map, "id")?.to_string(),
            name: required_str(clip_map, "name")?.to_string(),
            source_path: required_str(clip_map, "source_path")?.to_string(),
            start_ms: opt_u32(clip_map, "start_ms")?.unwrap_or(0),
            duration_ms,
            source_in_ms: opt_u32(clip_map, "source_in_ms")?.unwrap_or(0),
            transform,
            adjustment,
            transition_in,
            keyframes: Vec::new(),
            effects: Vec::new(),
            volume_db,
            audio_gain_db,
            fade_in_ms: opt_u32(clip_map, "fade_in_ms")?.unwrap_or(0),
            fade_out_ms: opt_u32(clip_map, "fade_out_ms")?.unwrap_or(0),
            muted: opt_bool(clip_map, "muted")?.unwrap_or(false),
            fit_mode: optional_fit_choice(clip_map, "fit_mode")?.flatten(),
        };

        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .add_timeline_clip(&project_id, track_id, clip, placement_mode, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_append_media_clips(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = opt_str(args, "track_id")?;
        let placement_mode = match opt_str(args, "placement_mode")? {
            Some(key) => parse_placement_mode(key)?,
            None => ClipPlacementMode::Append,
        };
        let start_ms = opt_u32(args, "start_ms")?;
        let default_image_duration_ms = opt_u32(args, "default_image_duration_ms")?;

        let mut items = Vec::new();
        if let Some(arr) = opt_array(args, "items")? {
            for (idx, entry) in arr.iter().enumerate() {
                let obj = entry.as_object().ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "parameter 'items[{idx}]' must be a JSON object, got {} {entry}",
                        json_type_name(entry)
                    ))
                })?;
                validate_object_keys(
                    &format!("parameter 'items[{idx}]'"),
                    obj,
                    &["asset_id", "duration_ms", "name", "source_path"],
                )?;
                items.push(AppendMediaClipRequest {
                    asset_id: opt_str(obj, "asset_id")?.map(str::to_string),
                    source_path: opt_str(obj, "source_path")?.map(str::to_string),
                    name: opt_str(obj, "name")?.map(str::to_string),
                    duration_ms: opt_u32(obj, "duration_ms")?,
                });
            }
        }
        for aid in opt_string_vec(args, "asset_ids")? {
            items.push(AppendMediaClipRequest {
                asset_id: Some(aid),
                source_path: None,
                name: None,
                duration_ms: None,
            });
        }
        for sp in opt_string_vec(args, "source_paths")? {
            items.push(AppendMediaClipRequest {
                asset_id: None,
                source_path: Some(sp),
                name: None,
                duration_ms: None,
            });
        }

        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .append_media_clips(
                &project_id,
                &items,
                AppendMediaClipsOptions {
                    track_id: track_id.map(str::to_string),
                    placement_mode,
                    start_ms,
                    default_image_duration_ms,
                },
                &self.source,
            )
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_move_timeline_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let from_track_id = required_str(args, "from_track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let to_track_id = opt_str(args, "to_track_id")?.unwrap_or(from_track_id);
        let target_start_ms = required_u32(args, "target_start_ms")?;
        let project_id = self.ensure_loaded(project_path)?;

        self.app
            .move_timeline_clip(
                &project_id,
                from_track_id,
                clip_id,
                to_track_id,
                target_start_ms,
                &self.source,
            )
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_trim_timeline_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let duration_ms = opt_u32(args, "duration_ms")?;
        if duration_ms == Some(0) {
            return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
                "duration_ms",
                0.0,
                1.0,
                f64::from(u32::MAX),
                Some("ms"),
            )));
        }
        let patch = ClipTrimPatch {
            start_ms: opt_u32(args, "start_ms")?,
            duration_ms,
            source_in_ms: opt_u32(args, "source_in_ms")?,
        };
        let project_id = self.ensure_loaded(project_path)?;

        self.app
            .trim_timeline_clip(&project_id, track_id, clip_id, patch, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_split_timeline_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let split_at_ms = required_u32(args, "split_at_ms")?;
        let right_clip_id = opt_str(args, "right_clip_id")?.map(str::to_string);
        let project_id = self.ensure_loaded(project_path)?;

        let (_, created_right_id) = self
            .app
            .split_timeline_clip(
                &project_id,
                track_id,
                clip_id,
                split_at_ms,
                right_clip_id,
                &self.source,
            )
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("right_clip_id".to_string(), Value::String(created_right_id));
        }
        Ok(resp)
    }

    fn tool_remove_timeline_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        self.app
            .remove_timeline_clip(&project_id, track_id, clip_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_update_clip_transform(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let nested_transform = opt_object(args, "transform")?;
        let source_map = nested_transform.unwrap_or(args);
        let project_id = self.ensure_loaded(project_path)?;
        let current_seq = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let existing_clip = find_clip(&current_seq, track_id, clip_id)?;
        let merged = merge_clip_transform(
            &existing_clip.transform,
            source_map,
            nested_transform.is_some(),
        )?;
        validate_clip_transform_args(&merged)?;

        self.app
            .update_clip_transform(&project_id, track_id, clip_id, merged, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_update_clip_adjustment(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let nested_adj = opt_object(args, "adjustment")?;
        let source_map = nested_adj.unwrap_or(args);
        let project_id = self.ensure_loaded(project_path)?;
        let current_seq = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let existing_clip = find_clip(&current_seq, track_id, clip_id)?;
        let merged =
            merge_clip_adjustment(&existing_clip.adjustment, source_map, nested_adj.is_some())?;
        validate_clip_adjustment_args(&merged)?;

        self.app
            .update_clip_adjustment(&project_id, track_id, clip_id, merged, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_clip_transition(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let clear = opt_bool(args, "clear")?.unwrap_or(false);
        let transition = if clear {
            None
        } else {
            let nested_transition = opt_object(args, "transition")?;
            let source_map = nested_transition.unwrap_or(args);
            let spec = parse_transition_spec(source_map, nested_transition.is_some())?;
            validate_f64_range(
                "duration_ms",
                f64::from(spec.duration_ms),
                1.0,
                10_000.0,
                Some("ms"),
            )?;
            Some(spec)
        };
        let project_id = self.ensure_loaded(project_path)?;

        self.app
            .set_clip_transition(&project_id, track_id, clip_id, transition, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_upsert_clip_keyframe(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let nested_kf = opt_object(args, "keyframe")?;
        if let Some(obj) = nested_kf {
            validate_object_keys(
                "parameter 'keyframe'",
                obj,
                &["bezier", "easing", "id", "property", "time_ms", "value"],
            )?;
        }
        let source_map = nested_kf.unwrap_or(args);
        let easing = parse_opt_keyframe_easing(source_map)?.unwrap_or(EasingKind::Linear);
        let keyframe = KeyframeSpec {
            id: required_str(source_map, "id")?.to_string(),
            property: parse_keyframe_property(required_str(source_map, "property")?)?,
            time_ms: required_u32(source_map, "time_ms")?,
            value: required_f64(source_map, "value")?,
            easing,
        };
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .upsert_clip_keyframe(&project_id, track_id, clip_id, keyframe, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_update_clip_keyframe(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        // Parse & type-validate every declared parameter first so wrong-type calls always report the exact field.
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let keyframe_id = opt_str(args, "keyframe_id")?;
        let property = match opt_str(args, "property")? {
            Some(key) => Some(parse_keyframe_property(key)?),
            None => None,
        };
        let old_offset_ms = opt_u32(args, "old_offset_ms")?;
        let new_offset_ms = opt_u32(args, "new_offset_ms")?;
        let time_ms_alias = opt_u32(args, "time_ms")?;
        let value = opt_f64(args, "value")?;
        let easing = parse_opt_keyframe_easing(args)?;

        let resolved_new_time_ms = match (new_offset_ms, time_ms_alias) {
            (Some(a), Some(b)) if a != b => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "Conflicting timestamps: 'new_offset_ms' ({a}) and 'time_ms' ({b}) must match when both are provided"
                )));
            }
            (Some(ms), _) | (None, Some(ms)) => Some(ms),
            (None, None) => None,
        };

        if resolved_new_time_ms.is_none() && value.is_none() && easing.is_none() {
            return Err(AgentBridgeError::InvalidRequest(
                "update_clip_keyframe requires at least one of 'new_offset_ms' (or 'time_ms'), 'value', 'easing', or 'bezier'".to_string(),
            ));
        }

        let project_id = self.ensure_loaded(project_path)?;
        let resolved_kf_id = match keyframe_id {
            Some(id) => {
                if id.trim().is_empty() {
                    return Err(AgentBridgeError::InvalidRequest(
                        "parameter 'keyframe_id' must be a non-empty string".to_string(),
                    ));
                }
                if property.is_some() || old_offset_ms.is_some() {
                    let seq = self
                        .app
                        .get_timeline(&project_id)
                        .map_err(|err| self.map_core_error(&project_id, err))?;
                    let track = seq
                        .tracks
                        .iter()
                        .find(|t| t.id == track_id)
                        .ok_or_else(|| {
                            self.map_core_error(
                                &project_id,
                                CoreError::Timeline(TimelineError::TrackNotFound(
                                    track_id.to_string(),
                                )),
                            )
                        })?;
                    let clip = track
                        .clips
                        .iter()
                        .find(|c| c.id == clip_id)
                        .ok_or_else(|| {
                            self.map_core_error(
                                &project_id,
                                CoreError::Timeline(TimelineError::ClipNotFound(
                                    clip_id.to_string(),
                                )),
                            )
                        })?;
                    let kf = clip.keyframes.iter().find(|k| k.id == id).ok_or_else(|| {
                        self.map_core_error(
                            &project_id,
                            CoreError::Timeline(TimelineError::KeyframeNotFound(id.to_string())),
                        )
                    })?;
                    if let Some(expected_prop) = property {
                        if kf.property != expected_prop {
                            return Err(AgentBridgeError::InvalidRequest(format!(
                                "Keyframe '{id}' belongs to property {:?}, not {:?}",
                                kf.property, expected_prop
                            )));
                        }
                    }
                    if let Some(expected_ms) = old_offset_ms {
                        if kf.time_ms != expected_ms {
                            return Err(AgentBridgeError::InvalidRequest(format!(
                                "Keyframe '{id}' is at {}ms, not old_offset_ms={}ms",
                                kf.time_ms, expected_ms
                            )));
                        }
                    }
                }
                id.to_string()
            }
            None => {
                let target_prop = property.ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(
                        "Provide either 'keyframe_id' or both 'property' and 'old_offset_ms' to identify the keyframe".to_string(),
                    )
                })?;
                let target_ms = old_offset_ms.ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(
                        "Missing required unsigned integer 'old_offset_ms' (required alongside 'property' when 'keyframe_id' is omitted)".to_string(),
                    )
                })?;
                let seq = self
                    .app
                    .get_timeline(&project_id)
                    .map_err(|err| self.map_core_error(&project_id, err))?;
                let track = seq
                    .tracks
                    .iter()
                    .find(|t| t.id == track_id)
                    .ok_or_else(|| {
                        self.map_core_error(
                            &project_id,
                            CoreError::Timeline(TimelineError::TrackNotFound(track_id.to_string())),
                        )
                    })?;
                let clip = track
                    .clips
                    .iter()
                    .find(|c| c.id == clip_id)
                    .ok_or_else(|| {
                        self.map_core_error(
                            &project_id,
                            CoreError::Timeline(TimelineError::ClipNotFound(clip_id.to_string())),
                        )
                    })?;
                match clip
                    .keyframes
                    .iter()
                    .find(|kf| kf.property == target_prop && kf.time_ms == target_ms)
                {
                    Some(kf) => kf.id.clone(),
                    None => {
                        let available: Vec<String> = clip
                            .keyframes
                            .iter()
                            .filter(|kf| kf.property == target_prop)
                            .map(|kf| format!("{}ms (id={})", kf.time_ms, kf.id))
                            .collect();
                        let hint = if available.is_empty() {
                            format!(
                                "clip '{clip_id}' has no keyframes for property '{target_prop:?}'"
                            )
                        } else {
                            format!(
                                "available offsets for '{target_prop:?}': [{}]",
                                available.join(", ")
                            )
                        };
                        return Err(AgentBridgeError::InvalidRequest(format!(
                            "Keyframe not found on clip '{clip_id}' for property '{target_prop:?}' at old_offset_ms={target_ms}ms ({hint})"
                        )));
                    }
                }
            }
        };

        let patch = KeyframePatch {
            time_ms: resolved_new_time_ms,
            value,
            easing,
        };
        self.app
            .update_clip_keyframe(
                &project_id,
                track_id,
                clip_id,
                &resolved_kf_id,
                patch,
                &self.source,
            )
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_clip_blend_mode(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = opt_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let blend_mode = parse_timeline_blend_mode(required_str(args, "blend_mode")?)?;
        let project_id = self.ensure_loaded(project_path)?;
        if let Some(tid) = track_id {
            if tid.trim().is_empty() {
                return Err(AgentBridgeError::InvalidRequest(
                    "parameter 'track_id' must be a non-empty string".to_string(),
                ));
            }
            let seq = self
                .app
                .get_timeline(&project_id)
                .map_err(|err| self.map_core_error(&project_id, err))?;
            let track = seq.tracks.iter().find(|t| t.id == tid).ok_or_else(|| {
                self.map_core_error(
                    &project_id,
                    CoreError::Timeline(TimelineError::TrackNotFound(tid.to_string())),
                )
            })?;
            if !track.clips.iter().any(|c| c.id == clip_id) {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "Clip '{clip_id}' does not exist on track '{tid}'"
                )));
            }
        }
        self.app
            .set_clip_blend_mode(&project_id, clip_id, blend_mode, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_remove_clip_keyframe(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let keyframe_id = required_str(args, "keyframe_id")?;
        self.app
            .remove_clip_keyframe(&project_id, track_id, clip_id, keyframe_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_add_clip_effect(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let nested_effect = opt_object(args, "effect")?;
        if let Some(obj) = nested_effect {
            validate_object_keys(
                "parameter 'effect'",
                obj,
                &[
                    "color_hex",
                    "enabled",
                    "id",
                    "intensity",
                    "kind",
                    "secondary",
                ],
            )?;
        }
        let source_map = nested_effect.unwrap_or(args);
        let effect = EffectSpec {
            id: required_str(source_map, "id")?.to_string(),
            kind: parse_effect_kind(required_str(source_map, "kind")?)?,
            enabled: opt_bool(source_map, "enabled")?.unwrap_or(true),
            intensity: required_f64(source_map, "intensity")?,
            color_hex: opt_str(source_map, "color_hex")?.map(str::to_string),
            secondary: opt_f64(source_map, "secondary")?,
        };
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .add_clip_effect(&project_id, track_id, clip_id, effect, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_remove_clip_effect(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let effect_id = required_str(args, "effect_id")?;
        self.app
            .remove_clip_effect(&project_id, track_id, clip_id, effect_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_upsert_ducking_rule(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let nested_rule = opt_object(args, "rule")?;
        if let Some(obj) = nested_rule {
            validate_object_keys(
                "parameter 'rule'",
                obj,
                &[
                    "attack_ms",
                    "attenuation_db",
                    "enabled",
                    "id",
                    "release_ms",
                    "target_track_id",
                    "trigger_track_id",
                ],
            )?;
        }
        let source_map = nested_rule.unwrap_or(args);
        let attenuation_db = required_f64(source_map, "attenuation_db")?;
        validate_f64_range("attenuation_db", attenuation_db, -48.0, -1.0, Some("dB"))?;
        let rule = DuckingRule {
            id: required_str(source_map, "id")?.to_string(),
            trigger_track_id: required_str(source_map, "trigger_track_id")?.to_string(),
            target_track_id: required_str(source_map, "target_track_id")?.to_string(),
            attenuation_db,
            attack_ms: opt_u32(source_map, "attack_ms")?.unwrap_or(80),
            release_ms: opt_u32(source_map, "release_ms")?.unwrap_or(350),
            enabled: opt_bool(source_map, "enabled")?.unwrap_or(true),
        };
        let project_id = self.ensure_loaded(project_path)?;

        self.app
            .upsert_ducking_rule(&project_id, rule, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_audio_mix_preset(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let preset = parse_mix_preset(required_str(args, "preset")?)?;
        let project_id = self.ensure_loaded(project_path)?;

        self.app
            .set_audio_mix_preset(&project_id, preset, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_upsert_subtitle_cue(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = opt_str(args, "track_id")?.unwrap_or("sub_1");
        let nested_cue = opt_object(args, "cue")?;
        if let Some(obj) = nested_cue {
            validate_object_keys(
                "parameter 'cue'",
                obj,
                &["end_ms", "id", "start_ms", "style", "text"],
            )?;
        }
        let source_map = nested_cue.unwrap_or(args);
        let style = match opt_object(source_map, "style")? {
            Some(style_obj) => merge_subtitle_style(&SubtitleStyle::default(), style_obj)?,
            None => SubtitleStyle::default(),
        };
        let cue = SubtitleCue {
            id: required_str(source_map, "id")?.to_string(),
            start_ms: required_u32(source_map, "start_ms")?,
            end_ms: required_u32(source_map, "end_ms")?,
            text: required_str(source_map, "text")?.to_string(),
            style,
        };
        let project_id = self.ensure_loaded(project_path)?;
        let font_resolution = self.app.resolve_subtitle_font_with_weight(
            &cue.style.font_family,
            Some(cue.style.font_weight),
            Some(&cue.text),
        );

        self.app
            .upsert_subtitle_cue(&project_id, track_id, cue, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            attach_font_diagnostics(map, font_resolution);
        }
        Ok(resp)
    }

    fn tool_remove_subtitle_cue(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = opt_str(args, "track_id")?.unwrap_or("sub_1");
        let cue_id = required_str(args, "cue_id")?;
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .remove_subtitle_cue(&project_id, track_id, cue_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_import_subtitles_srt(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = opt_str(args, "track_id")?.unwrap_or("sub_1");
        let raw_srt = required_str(args, "srt")?;
        let replace_existing = opt_bool(args, "replace_existing")?.unwrap_or(false);
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .import_subtitles_srt(
                &project_id,
                track_id,
                raw_srt,
                replace_existing,
                &self.source,
            )
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut warnings: Vec<String> = Vec::new();
        let mut seen_warnings: BTreeSet<String> = BTreeSet::new();
        if let Some(track) = timeline.tracks.iter().find(|t| t.id == track_id) {
            for cue in &track.subtitle_cues {
                if let Ok(res) = self
                    .app
                    .resolve_subtitle_font(&cue.style.font_family, Some(&cue.text))
                {
                    for msg in res.warning_messages_ja() {
                        if seen_warnings.insert(msg.clone()) {
                            warnings.push(msg);
                        }
                    }
                }
            }
        }
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("warnings".to_string(), json!(warnings));
        }
        Ok(resp)
    }

    fn tool_export_subtitles_srt(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = opt_str(args, "track_id")?;
        let project_id = self.ensure_loaded(project_path)?;
        let srt = self
            .app
            .export_subtitles_srt(&project_id, track_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "srt": srt,
        }))
    }

    fn tool_render_timeline_frame(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let time_ms = required_u32(args, "time_ms")?;
        let output_path = required_str(args, "output_path")?;
        let max_width = opt_u32(args, "max_width")?;
        let project_id = self.ensure_loaded(project_path)?;

        let frame = self
            .app
            .render_timeline_frame(&project_id, time_ms, max_width)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;

        let target = Path::new(output_path);
        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|err| {
                    AgentBridgeError::SyncFailure(format!(
                        "Failed to create frame output directory: {err}"
                    ))
                })?;
            }
        }
        fs::write(target, &frame.bytes).map_err(|err| {
            AgentBridgeError::SyncFailure(format!("Failed to write timeline frame PNG: {err}"))
        })?;

        Ok(json!({
            "output_path": output_path,
            "project_id": frame.project_id,
            "revision": frame.revision,
            "time_ms": frame.time_ms,
            "width": frame.width,
            "height": frame.height,
            "byte_size": frame.bytes.len(),
            "active_clip_ids": frame.active_clip_ids,
        }))
    }

    fn tool_export_image(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let output_path = required_str(args, "output_path")?;
        let format = match opt_str(args, "format")? {
            Some(fmt) => parse_image_format(fmt)?,
            None => infer_image_format(output_path),
        };
        let project_id = self.ensure_loaded(project_path)?;
        let result = self
            .app
            .export_project_image(&project_id, output_path, format)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        serde_json::to_value(result).map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))
    }

    fn tool_export_psd(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let output_path = required_str(args, "output_path")?;
        let project_id = self.ensure_loaded(project_path)?;
        let result = self
            .app
            .export_project_psd(&project_id, output_path)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        serde_json::to_value(result).map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))
    }

    fn tool_export_video(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let output_path = required_str(args, "output_path")?.to_string();
        let width_opt = opt_u32(args, "width")?;
        let height_opt = opt_u32(args, "height")?;
        let fps_opt = opt_u32(args, "fps")?;
        let mix_preset_opt = match opt_str(args, "mix_preset")? {
            Some(key) => Some(parse_mix_preset(key)?),
            None => None,
        };
        let include_subtitles = opt_bool(args, "include_subtitles")?.unwrap_or(true);
        let settings = parse_video_encoding_settings(args)?;

        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let spec = VideoExportSpec {
            output_path,
            width: width_opt.unwrap_or(timeline.width),
            height: height_opt.unwrap_or(timeline.height),
            fps: fps_opt.unwrap_or(timeline.fps),
            mix_preset: mix_preset_opt.unwrap_or(timeline.active_mix_preset),
            include_subtitles,
        };
        let outcome = self
            .app
            .export_video_with_encoding(&project_id, &spec, &settings)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        serde_json::to_value(outcome).map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))
    }

    fn tool_get_editing_recipes(
        &self,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let mut recipes = build_editing_recipes();

        if let Some(category_raw) = opt_str(args, "category")? {
            let trimmed = category_raw.trim();
            if !trimmed.is_empty() {
                let category = EditingRecipeCategory::parse_key(trimmed).ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "Invalid recipe category '{trimmed}'; expected photo, timeline, audio, or subtitle"
                    ))
                })?;
                recipes.retain(|recipe| recipe.category == category);
            }
        }

        if let Some(recipe_id_raw) = opt_str(args, "recipe_id")? {
            let trimmed = recipe_id_raw.trim();
            if !trimmed.is_empty() {
                recipes.retain(|recipe| recipe.id == trimmed);
                if recipes.is_empty() {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "Unknown editing recipe_id '{trimmed}'"
                    )));
                }
            }
        }

        Ok(json!({
            "recipe_count": recipes.len(),
            "recipes": recipes,
        }))
    }

    fn tool_batch_edit(&self, arguments: &Value) -> Result<Value, AgentBridgeError> {
        let response_mode = validate_batch_edit_envelope(arguments)?;

        let plan: BatchOperationPlan =
            serde_json::from_value(arguments.clone()).map_err(|err| {
                AgentBridgeError::InvalidRequest(format!("Invalid batch_edit plan: {err}"))
            })?;
        let available_tools = self.app.list_mcp_tools();
        let validated = validate_batch_plan(&plan, &available_tools)?;

        if validated.dry_run {
            return Ok(json!({
                "dry_run": true,
                "valid": true,
                "response_mode": response_mode,
                "project_path": validated.project_path,
                "stop_on_error": validated.stop_on_error,
                "step_count": validated.step_count,
                "steps": validated.steps,
            }));
        }

        let snapshots = if validated.stop_on_error {
            capture_batch_project_snapshots(&validated)?
        } else {
            Vec::new()
        };

        let mut results = Vec::with_capacity(validated.steps.len());
        let mut succeeded_count = 0usize;
        let mut failed_count = 0usize;

        for step in &validated.steps {
            match self.execute_tool(&step.tool, &step.arguments) {
                Ok(payload) => {
                    succeeded_count += 1;
                    results.push(format_batch_step_entry(
                        response_mode,
                        step.index,
                        step.label.as_deref(),
                        &step.tool,
                        &payload,
                    ));
                }
                Err(err) => {
                    failed_count += 1;
                    if validated.stop_on_error {
                        self.rollback_batch_snapshots(&snapshots)?;
                        return Err(AgentBridgeError::BatchRolledBack {
                            failed_step_index: step.index,
                            failed_tool: step.tool.clone(),
                            rolled_back_steps: succeeded_count,
                            error: err.to_string(),
                        });
                    }
                    results.push(json!({
                        "index": step.index,
                        "label": step.label,
                        "tool": step.tool,
                        "status": "error",
                        "error": err.to_string(),
                    }));
                }
            }
        }

        Ok(json!({
            "committed": failed_count == 0,
            "rolled_back": false,
            "dry_run": false,
            "response_mode": response_mode,
            "project_path": validated.project_path,
            "step_count": validated.step_count,
            "executed_count": results.len(),
            "succeeded_count": succeeded_count,
            "failed_count": failed_count,
            "results": results,
        }))
    }

    fn rollback_batch_snapshots(
        &self,
        snapshots: &[BatchProjectSnapshot],
    ) -> Result<(), AgentBridgeError> {
        for snap in snapshots {
            match &snap.pre_bytes {
                Some(bytes) => {
                    atomic_write_bytes(&snap.canonical_path, bytes)?;
                    let (restored, _) =
                        load_project_bundle(self.app, &snap.canonical_path, &self.source)
                            .map_err(AgentBridgeError::SyncFailure)?;
                    let fp = read_file_fingerprint(&snap.canonical_path)
                        .map_err(AgentBridgeError::SyncFailure)?;
                    let mut guard = self.sessions.lock().map_err(|_| {
                        AgentBridgeError::SyncFailure("MCP session lock poisoned".to_string())
                    })?;
                    for alias in &snap.session_keys {
                        guard.insert(
                            alias.clone(),
                            LoadedSession {
                                project_id: restored.document.id.clone(),
                                fingerprint: fp.clone(),
                            },
                        );
                    }
                }
                None => {
                    if Path::new(&snap.canonical_path).exists() {
                        fs::remove_file(&snap.canonical_path).map_err(|err| {
                            AgentBridgeError::SyncFailure(format!(
                                "Failed to remove newly created project '{}' during rollback: {err}",
                                snap.canonical_path
                            ))
                        })?;
                    }
                    let mut guard = self.sessions.lock().map_err(|_| {
                        AgentBridgeError::SyncFailure("MCP session lock poisoned".to_string())
                    })?;
                    for alias in &snap.session_keys {
                        guard.remove(alias);
                    }
                }
            }
        }
        Ok(())
    }

    fn tool_list_presets(&self, args: &Map<String, Value>) -> Result<Value, AgentBridgeError> {
        let category = match opt_str(args, "category")? {
            Some(key) if !key.trim().is_empty() => Some(parse_preset_category(key)?),
            _ => None,
        };
        let query = PresetSearchQuery {
            category,
            tag: opt_str(args, "tag")?.map(str::to_string),
            text: opt_str(args, "text")?.map(str::to_string),
            builtin_only: opt_bool(args, "builtin_only")?.unwrap_or(false),
            custom_only: opt_bool(args, "custom_only")?.unwrap_or(false),
        };
        let presets = self
            .app
            .search_presets(&query)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        Ok(json!({
            "preset_count": presets.len(),
            "presets": presets,
        }))
    }

    fn tool_tune_preset(&self, args: &Map<String, Value>) -> Result<Value, AgentBridgeError> {
        let base_preset_id = required_str(args, "base_preset_id")?;
        let nested_overrides = opt_object(args, "overrides")?;
        if let Some(obj) = nested_overrides {
            validate_object_keys(
                "parameter 'overrides'",
                obj,
                &[
                    "append_effects",
                    "color_grade_override",
                    "crop_mask_override",
                    "curve",
                    "duration_ms",
                    "effects_override",
                    "extra_tags",
                    "keyframes_override",
                    "new_category",
                    "new_description",
                    "new_id",
                    "new_name",
                    "parameter_overrides",
                    "subtitle_style_override",
                ],
            )?;
        }
        let source_map = nested_overrides.unwrap_or(args);
        let overrides = parse_preset_tuning_overrides(source_map)?;
        let save = opt_bool(args, "save")?.unwrap_or(false);
        let tuned = self
            .app
            .tune_preset(base_preset_id, &overrides)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let final_preset = if save {
            self.app
                .save_custom_preset(tuned)
                .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?
        } else {
            tuned
        };
        Ok(json!({
            "preset": final_preset,
        }))
    }

    fn tool_save_custom_macro(&self, args: &Map<String, Value>) -> Result<Value, AgentBridgeError> {
        let nested_macro = opt_object(args, "macro_input")?;
        if let Some(obj) = nested_macro {
            validate_object_keys(
                "parameter 'macro_input'",
                obj,
                &[
                    "category",
                    "color_grade",
                    "crop_mask",
                    "curve",
                    "description",
                    "duration_ms",
                    "effects",
                    "id",
                    "keyframes",
                    "name",
                    "parameters",
                    "subtitle_style",
                    "tags",
                ],
            )?;
        }
        let macro_map = nested_macro.unwrap_or(args);
        let base_preset_ids = opt_string_vec(args, "base_preset_ids")?;
        let macro_input = parse_custom_macro_input(macro_map)?;
        let saved = self
            .app
            .save_custom_macro(macro_input, &base_preset_ids)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        Ok(json!({
            "preset": saved,
        }))
    }

    fn tool_duplicate_preset(&self, args: &Map<String, Value>) -> Result<Value, AgentBridgeError> {
        let source_id = required_str(args, "source_id")?;
        let new_id = required_str(args, "new_id")?.to_string();
        let new_name = opt_str(args, "new_name")?.map(str::to_string);
        let duplicated = self
            .app
            .duplicate_preset(source_id, new_id, new_name)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        Ok(json!({
            "preset": duplicated,
        }))
    }

    fn tool_delete_preset(&self, args: &Map<String, Value>) -> Result<Value, AgentBridgeError> {
        let id = required_str(args, "id")?;
        self.app
            .delete_preset(id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        Ok(json!({
            "deleted_id": id,
        }))
    }

    fn tool_export_preset_json(
        &self,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let id = required_str(args, "id")?;
        let exported = self
            .app
            .export_preset_json(id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        Ok(json!({
            "id": id,
            "json": exported,
        }))
    }

    fn tool_import_preset_json(
        &self,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let raw_json = required_str(args, "raw_json")?;
        let override_id = opt_str(args, "override_id")?.map(str::to_string);
        let overwrite = opt_bool(args, "overwrite")?.unwrap_or(false);
        let imported = self
            .app
            .import_preset_json(raw_json, override_id, overwrite)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        Ok(json!({
            "preset": imported,
        }))
    }

    fn tool_set_tone_curve(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let reset = opt_bool(args, "reset")?.unwrap_or(false);
        let nested_curve = opt_object(args, "tone_curve")?;
        if let Some(obj) = nested_curve {
            validate_object_keys(
                "parameter 'tone_curve'",
                obj,
                &["blue", "green", "red", "rgb"],
            )?;
        }
        let source_map = nested_curve.unwrap_or(args);
        let rgb_pts = source_map
            .get("rgb")
            .map(|val| parse_curve_points(val, "rgb"))
            .transpose()?;
        let red_pts = source_map
            .get("red")
            .map(|val| parse_curve_points(val, "red"))
            .transpose()?;
        let green_pts = source_map
            .get("green")
            .map(|val| parse_curve_points(val, "green"))
            .transpose()?;
        let blue_pts = source_map
            .get("blue")
            .map(|val| parse_curve_points(val, "blue"))
            .transpose()?;

        let project_id = self.ensure_loaded(project_path)?;
        let tone_curve = if reset {
            ProjectToneCurve::default()
        } else {
            let current = self
                .app
                .get_project(&project_id)
                .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
            let mut merged = current.document.tone_curve;
            if let Some(pts) = rgb_pts {
                merged.rgb = pts;
            }
            if let Some(pts) = red_pts {
                merged.red = pts;
            }
            if let Some(pts) = green_pts {
                merged.green = pts;
            }
            if let Some(pts) = blue_pts {
                merged.blue = pts;
            }
            merged
        };

        self.app
            .set_tone_curve(&project_id, tone_curve, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_color_wheels(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let reset = opt_bool(args, "reset")?.unwrap_or(false);
        let nested_wheels = opt_object(args, "color_wheels")?;
        if let Some(obj) = nested_wheels {
            validate_object_keys("parameter 'color_wheels'", obj, &["gain", "gamma", "lift"])?;
        }
        let source_map = nested_wheels.unwrap_or(args);
        let lift_obj = opt_object(source_map, "lift")?;
        let gamma_obj = opt_object(source_map, "gamma")?;
        let gain_obj = opt_object(source_map, "gain")?;

        let project_id = self.ensure_loaded(project_path)?;
        let wheels = if reset {
            ColorWheelsSpec::default()
        } else {
            let current = self
                .app
                .get_project(&project_id)
                .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
            let base = current.document.color_wheels;
            ColorWheelsSpec {
                lift: match lift_obj {
                    Some(obj) => merge_color_wheel_offset(&base.lift, obj, "lift")?,
                    None => base.lift,
                },
                gamma: match gamma_obj {
                    Some(obj) => merge_color_wheel_offset(&base.gamma, obj, "gamma")?,
                    None => base.gamma,
                },
                gain: match gain_obj {
                    Some(obj) => merge_color_wheel_offset(&base.gain, obj, "gain")?,
                    None => base.gain,
                },
            }
        };

        self.app
            .set_color_wheels(&project_id, wheels, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_selection(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let clear = opt_bool(args, "clear")?.unwrap_or(false);
        let selection_opt = if clear {
            None
        } else {
            let nested_sel = opt_object(args, "selection")?;
            if let Some(obj) = nested_sel {
                validate_object_keys(
                    "parameter 'selection'",
                    obj,
                    &[
                        "feather_px",
                        "height",
                        "inverted",
                        "shape",
                        "width",
                        "x",
                        "y",
                    ],
                )?;
            }
            let source_map = nested_sel.unwrap_or(args);
            let shape = match opt_str(source_map, "shape")? {
                Some("ellipse") => SelectionShape::Ellipse,
                Some("rectangle") | None => SelectionShape::Rectangle,
                Some(other) => {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "Invalid selection shape '{other}'"
                    )));
                }
            };
            Some(CanvasSelection {
                shape,
                x: opt_f64(source_map, "x")?.unwrap_or(0.0),
                y: opt_f64(source_map, "y")?.unwrap_or(0.0),
                width: required_f64(source_map, "width")?,
                height: required_f64(source_map, "height")?,
                feather_px: opt_f64(source_map, "feather_px")?.unwrap_or(0.0),
                inverted: opt_bool(source_map, "inverted")?.unwrap_or(false),
            })
        };

        let project_id = self.ensure_loaded(project_path)?;
        match selection_opt {
            None => {
                self.app
                    .clear_selection(&project_id, &self.source)
                    .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
            }
            Some(selection) => {
                self.app
                    .set_selection(&project_id, selection, &self.source)
                    .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
            }
        }

        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_clear_selection(&self, project_path: &str) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .clear_selection(&project_id, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_append_layer_brush_stroke(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let layer_id = required_str(args, "layer_id")?;
        let nested_stroke = opt_object(args, "stroke")?;
        if let Some(obj) = nested_stroke {
            validate_object_keys(
                "parameter 'stroke'",
                obj,
                &[
                    "color_hex",
                    "hardness",
                    "id",
                    "mode",
                    "opacity",
                    "points",
                    "radius_px",
                ],
            )?;
        }
        let stroke_map = nested_stroke.unwrap_or(args);
        let explicit_id = opt_str(stroke_map, "id")?
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string);
        let mode = match opt_str(stroke_map, "mode")?.unwrap_or("paint") {
            "paint" => BrushStrokeMode::Paint,
            "mask_hide" => BrushStrokeMode::MaskHide,
            "mask_reveal" => BrushStrokeMode::MaskReveal,
            other => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "Invalid brush stroke mode '{other}'"
                )));
            }
        };
        let points_val = stroke_map.get("points").ok_or_else(|| {
            AgentBridgeError::InvalidRequest("Missing required array argument 'points'".to_string())
        })?;
        let points = parse_brush_points(points_val)?;
        let color_hex = opt_str(stroke_map, "color_hex")?
            .unwrap_or("#ffffff")
            .to_string();
        let radius_px = opt_f64(stroke_map, "radius_px")?.unwrap_or(16.0);
        let hardness = opt_f64(stroke_map, "hardness")?.unwrap_or(0.8);
        let opacity = opt_f64(stroke_map, "opacity")?.unwrap_or(1.0);

        let project_id = self.ensure_loaded(project_path)?;
        let id = match explicit_id {
            Some(explicit) => explicit,
            None => {
                let current = self
                    .app
                    .get_project(&project_id)
                    .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
                let existing_count = current
                    .document
                    .layers
                    .iter()
                    .find(|l| l.id == layer_id)
                    .map_or(0, |l| l.brush_strokes.len());
                let mut candidate_num = existing_count + 1;
                loop {
                    let candidate = format!("stroke_{candidate_num}");
                    let exists = current
                        .document
                        .layers
                        .iter()
                        .find(|l| l.id == layer_id)
                        .is_some_and(|l| l.brush_strokes.iter().any(|s| s.id == candidate));
                    if !exists {
                        break candidate;
                    }
                    candidate_num += 1;
                }
            }
        };

        let stroke = LayerBrushStroke {
            id: id.clone(),
            mode,
            color_hex,
            radius_px,
            hardness,
            opacity,
            points,
        };

        self.app
            .append_layer_brush_stroke(&project_id, layer_id, stroke, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("added_stroke_id".to_string(), Value::String(id));
        }
        Ok(resp)
    }

    fn tool_clear_layer_brush_strokes(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let layer_id = required_str(args, "layer_id")?;
        self.app
            .clear_layer_brush_strokes(&project_id, layer_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_sample_photo_pixel(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let x = required_u32(args, "x")?;
        let y = required_u32(args, "y")?;
        let [r, g, b, a] = self
            .app
            .sample_photo_pixel(&project_id, x, y)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "x": x,
            "y": y,
            "r": r,
            "g": g,
            "b": b,
            "a": a,
            "hex": format!("#{r:02x}{g:02x}{b:02x}"),
        }))
    }

    fn tool_set_track_audio_mix(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let track_id = required_str(args, "track_id")?;
        let current_seq = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let existing_track = current_seq
            .tracks
            .iter()
            .find(|t| t.id == track_id)
            .ok_or_else(|| {
                let track_ids: Vec<&str> =
                    current_seq.tracks.iter().map(|t| t.id.as_str()).collect();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "トラック",
                    track_id,
                    &track_ids,
                    3,
                ))
            })?;
        let gain_db_opt = opt_f64(args, "gain_db")?;
        let pan_opt = opt_f64(args, "pan")?;
        let gain_db = gain_db_opt.unwrap_or(existing_track.gain_db);
        let pan = pan_opt.unwrap_or(existing_track.pan);
        validate_f64_range(
            "gain_db",
            gain_db,
            MIN_AUDIO_GAIN_DB,
            MAX_AUDIO_GAIN_DB,
            Some("dB"),
        )?;
        validate_f64_range("pan", pan, MIN_AUDIO_PAN, MAX_AUDIO_PAN, None)?;

        self.app
            .set_track_audio_mix(&project_id, track_id, gain_db, pan, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_clip_audio_mix(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let clip_id = required_str(args, "clip_id")?;
        let audio_gain_db_opt = opt_f64(args, "audio_gain_db")?;
        let fade_in_ms_opt = opt_u32(args, "fade_in_ms")?;
        let fade_out_ms_opt = opt_u32(args, "fade_out_ms")?;
        let muted = opt_bool(args, "muted")?;
        let volume_keyframes_opt = opt_array(args, "volume_keyframes")?;
        let eq_opt = opt_object(args, "eq")?;
        let compressor_opt = opt_object(args, "compressor")?;
        let noise_reduction_opt = opt_object(args, "noise_reduction")?;
        let crossfade_in_ms_opt = opt_u32(args, "crossfade_in_ms")?;
        let crossfade_out_ms_opt = opt_u32(args, "crossfade_out_ms")?;
        let crossfade_ms_opt = opt_u32(args, "crossfade_ms")?;

        if let Some(gain) = audio_gain_db_opt {
            validate_f64_range(
                "audio_gain_db",
                gain,
                MIN_AUDIO_GAIN_DB,
                MAX_AUDIO_GAIN_DB,
                Some("dB"),
            )?;
        }

        let project_id = self.ensure_loaded(project_path)?;
        let current_seq = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let existing_clip = current_seq
            .tracks
            .iter()
            .flat_map(|t| t.clips.iter())
            .find(|c| c.id == clip_id)
            .ok_or_else(|| {
                let clip_ids: Vec<&str> = current_seq
                    .tracks
                    .iter()
                    .flat_map(|t| t.clips.iter().map(|c| c.id.as_str()))
                    .collect();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "クリップ",
                    clip_id,
                    &clip_ids,
                    3,
                ))
            })?;
        let audio_gain_db = audio_gain_db_opt.unwrap_or(existing_clip.audio_gain_db);
        validate_f64_range(
            "audio_gain_db",
            audio_gain_db,
            MIN_AUDIO_GAIN_DB,
            MAX_AUDIO_GAIN_DB,
            Some("dB"),
        )?;
        let fade_in_ms = fade_in_ms_opt.unwrap_or(existing_clip.fade_in_ms);
        let fade_out_ms = fade_out_ms_opt.unwrap_or(existing_clip.fade_out_ms);

        let changes_dsp = [
            "volume_keyframes",
            "eq",
            "compressor",
            "noise_reduction",
            "crossfade_in_ms",
            "crossfade_out_ms",
            "crossfade_ms",
        ]
        .iter()
        .any(|key| args.contains_key(*key));

        let dsp_patch = if changes_dsp {
            let mut dsp = current_seq.clip_audio_dsp(clip_id);

            if let Some(raw_kfs) = volume_keyframes_opt {
                let mut parsed_kfs = Vec::with_capacity(raw_kfs.len());
                for (idx, item) in raw_kfs.iter().enumerate() {
                    let obj = item.as_object().ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(format!(
                            "parameter 'volume_keyframes[{idx}]' must be an object"
                        ))
                    })?;
                    validate_object_keys(
                        &format!("parameter 'volume_keyframes[{idx}]'"),
                        obj,
                        &["gain_db", "interpolation", "time_ms"],
                    )?;
                    let time_ms = required_u32(obj, "time_ms")?;
                    let gain_db = required_f64(obj, "gain_db")?;
                    validate_f64_range(
                        &format!("volume_keyframes[{idx}].gain_db"),
                        gain_db,
                        MIN_VOLUME_KEYFRAME_DB,
                        MAX_VOLUME_KEYFRAME_DB,
                        Some("dB"),
                    )?;
                    let interpolation = match opt_str(obj, "interpolation")? {
                        Some(raw) => AudioVolumeInterpolation::parse_key(raw)
                            .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?,
                        None => AudioVolumeInterpolation::Linear,
                    };
                    parsed_kfs.push(AudioVolumeKeyframe {
                        time_ms,
                        gain_db,
                        interpolation,
                    });
                }
                dsp.volume_keyframes = parsed_kfs;
            }

            if let Some(obj) = eq_opt {
                validate_object_keys(
                    "parameter 'eq'",
                    obj,
                    &[
                        "enabled",
                        "high_gain_db",
                        "low_cut_hz",
                        "low_gain_db",
                        "mid_gain_db",
                    ],
                )?;
                let mut touched_band = false;
                if let Some(low_cut_val) = obj.get("low_cut_hz") {
                    if low_cut_val.is_null() {
                        dsp.eq.low_cut_hz = None;
                    } else if let Some(hz) = low_cut_val.as_f64() {
                        validate_f64_range(
                            "eq.low_cut_hz",
                            hz,
                            MIN_EQ_LOW_CUT_HZ,
                            MAX_EQ_LOW_CUT_HZ,
                            Some("Hz"),
                        )?;
                        dsp.eq.low_cut_hz = Some(hz);
                        touched_band = true;
                    } else {
                        return Err(AgentBridgeError::InvalidRequest(
                            "parameter 'eq.low_cut_hz' must be a number or null".to_string(),
                        ));
                    }
                }
                if let Some(v) = opt_f64(obj, "low_gain_db")? {
                    validate_f64_range(
                        "eq.low_gain_db",
                        v,
                        MIN_EQ_BAND_GAIN_DB,
                        MAX_EQ_BAND_GAIN_DB,
                        Some("dB"),
                    )?;
                    dsp.eq.low_gain_db = v;
                    touched_band = true;
                }
                if let Some(v) = opt_f64(obj, "mid_gain_db")? {
                    validate_f64_range(
                        "eq.mid_gain_db",
                        v,
                        MIN_EQ_BAND_GAIN_DB,
                        MAX_EQ_BAND_GAIN_DB,
                        Some("dB"),
                    )?;
                    dsp.eq.mid_gain_db = v;
                    touched_band = true;
                }
                if let Some(v) = opt_f64(obj, "high_gain_db")? {
                    validate_f64_range(
                        "eq.high_gain_db",
                        v,
                        MIN_EQ_BAND_GAIN_DB,
                        MAX_EQ_BAND_GAIN_DB,
                        Some("dB"),
                    )?;
                    dsp.eq.high_gain_db = v;
                    touched_band = true;
                }
                if let Some(enabled) = opt_bool(obj, "enabled")? {
                    dsp.eq.enabled = enabled;
                } else if touched_band {
                    dsp.eq.enabled = true;
                }
            }

            if let Some(obj) = compressor_opt {
                validate_object_keys(
                    "parameter 'compressor'",
                    obj,
                    &[
                        "attack_ms",
                        "enabled",
                        "makeup_gain_db",
                        "ratio",
                        "release_ms",
                        "threshold_db",
                    ],
                )?;
                let mut touched = false;
                if let Some(v) = opt_f64(obj, "threshold_db")? {
                    validate_f64_range(
                        "compressor.threshold_db",
                        v,
                        MIN_COMPRESSOR_THRESHOLD_DB,
                        MAX_COMPRESSOR_THRESHOLD_DB,
                        Some("dB"),
                    )?;
                    dsp.compressor.threshold_db = v;
                    touched = true;
                }
                if let Some(v) = opt_f64(obj, "ratio")? {
                    validate_f64_range(
                        "compressor.ratio",
                        v,
                        MIN_COMPRESSOR_RATIO,
                        MAX_COMPRESSOR_RATIO,
                        None,
                    )?;
                    dsp.compressor.ratio = v;
                    touched = true;
                }
                if let Some(v) = opt_f64(obj, "attack_ms")? {
                    validate_f64_range(
                        "compressor.attack_ms",
                        v,
                        MIN_COMPRESSOR_ATTACK_MS,
                        MAX_COMPRESSOR_ATTACK_MS,
                        Some("ms"),
                    )?;
                    dsp.compressor.attack_ms = v;
                    touched = true;
                }
                if let Some(v) = opt_f64(obj, "release_ms")? {
                    validate_f64_range(
                        "compressor.release_ms",
                        v,
                        MIN_COMPRESSOR_RELEASE_MS,
                        MAX_COMPRESSOR_RELEASE_MS,
                        Some("ms"),
                    )?;
                    dsp.compressor.release_ms = v;
                    touched = true;
                }
                if let Some(v) = opt_f64(obj, "makeup_gain_db")? {
                    validate_f64_range(
                        "compressor.makeup_gain_db",
                        v,
                        MIN_COMPRESSOR_MAKEUP_DB,
                        MAX_COMPRESSOR_MAKEUP_DB,
                        Some("dB"),
                    )?;
                    dsp.compressor.makeup_gain_db = v;
                    touched = true;
                }
                if let Some(enabled) = opt_bool(obj, "enabled")? {
                    dsp.compressor.enabled = enabled;
                } else if touched {
                    dsp.compressor.enabled = true;
                }
            }

            if let Some(obj) = noise_reduction_opt {
                validate_object_keys(
                    "parameter 'noise_reduction'",
                    obj,
                    &["enabled", "floor_db", "strength"],
                )?;
                let mut touched = false;
                if let Some(v) = opt_f64(obj, "strength")? {
                    validate_f64_range("noise_reduction.strength", v, 0.0, 1.0, None)?;
                    dsp.noise_reduction.strength = v;
                    touched = true;
                }
                if let Some(v) = opt_f64(obj, "floor_db")? {
                    validate_f64_range(
                        "noise_reduction.floor_db",
                        v,
                        MIN_NOISE_REDUCTION_FLOOR_DB,
                        MAX_NOISE_REDUCTION_FLOOR_DB,
                        Some("dB"),
                    )?;
                    dsp.noise_reduction.floor_db = v;
                    touched = true;
                }
                if let Some(enabled) = opt_bool(obj, "enabled")? {
                    dsp.noise_reduction.enabled = enabled;
                } else if touched {
                    dsp.noise_reduction.enabled = true;
                }
            }

            if let Some(in_ms) = crossfade_in_ms_opt {
                dsp.crossfade_in_ms = in_ms;
            } else if let Some(xfade_ms) = crossfade_ms_opt {
                dsp.crossfade_in_ms = xfade_ms;
            }
            if let Some(out_ms) = crossfade_out_ms_opt {
                dsp.crossfade_out_ms = out_ms;
            }

            Some(dsp)
        } else {
            None
        };

        let changes_mix = ["audio_gain_db", "fade_in_ms", "fade_out_ms"]
            .iter()
            .any(|key| args.contains_key(*key));

        // A call that only flips `muted` must not record an unchanged gain/fade revision.
        if changes_mix || changes_dsp || muted.is_none() {
            self.app
                .set_clip_audio_mix_with_dsp(
                    &project_id,
                    clip_id,
                    audio_gain_db,
                    fade_in_ms,
                    fade_out_ms,
                    dsp_patch,
                    &self.source,
                )
                .map_err(|err| self.map_core_error(&project_id, err))?;
        }
        if let Some(muted) = muted {
            self.app
                .set_clip_muted(&project_id, clip_id, muted, &self.source)
                .map_err(|err| self.map_core_error(&project_id, err))?;
        }
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_upsert_adjustment_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let nested_adj = opt_object(args, "adjustment")?;
        if let Some(obj) = nested_adj {
            validate_object_keys(
                "parameter 'adjustment'",
                obj,
                &[
                    "color_adjustment",
                    "duration_ms",
                    "enabled",
                    "flash_color_hex",
                    "flash_intensity",
                    "gaussian_blur_sigma",
                    "id",
                    "light_leak_color_hex",
                    "light_leak_intensity",
                    "name",
                    "rgb_glitch_px",
                    "start_ms",
                    "transition_style",
                    "vignette_intensity",
                    "zoom",
                ],
            )?;
        }
        let src = nested_adj.unwrap_or(args);
        let color_adjustment = match opt_object(src, "color_adjustment")? {
            Some(obj) => merge_clip_adjustment(&ClipColorAdjustment::default(), obj, true)?,
            None => ClipColorAdjustment::default(),
        };
        validate_clip_adjustment_args(&color_adjustment)?;
        let transition_style = match opt_str(src, "transition_style")? {
            Some(key) if !key.trim().is_empty() => Some(parse_transition_style(key)?),
            _ => None,
        };
        let adjustment = AdjustmentClip {
            id: required_str(src, "id")?.to_string(),
            name: required_str(src, "name")?.to_string(),
            start_ms: required_u32(src, "start_ms")?,
            duration_ms: required_u32(src, "duration_ms")?,
            enabled: opt_bool(src, "enabled")?.unwrap_or(true),
            color_adjustment,
            zoom: opt_f64(src, "zoom")?.unwrap_or(1.0),
            gaussian_blur_sigma: opt_f64(src, "gaussian_blur_sigma")?.unwrap_or(0.0),
            light_leak_intensity: opt_f64(src, "light_leak_intensity")?.unwrap_or(0.0),
            light_leak_color_hex: opt_str(src, "light_leak_color_hex")?.map(str::to_string),
            rgb_glitch_px: opt_f64(src, "rgb_glitch_px")?.unwrap_or(0.0),
            vignette_intensity: opt_f64(src, "vignette_intensity")?.unwrap_or(0.0),
            flash_intensity: opt_f64(src, "flash_intensity")?.unwrap_or(0.0),
            flash_color_hex: opt_str(src, "flash_color_hex")?.map(str::to_string),
            transition_style,
        };
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .upsert_adjustment_clip(&project_id, adjustment, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_remove_adjustment_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let adjustment_id = required_str(args, "adjustment_id")?;
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .remove_adjustment_clip(&project_id, adjustment_id, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_audio_split_edit(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let nested_edit = opt_object(args, "edit")?;
        if let Some(obj) = nested_edit {
            validate_object_keys(
                "parameter 'edit'",
                obj,
                &[
                    "audio_gain_db",
                    "audio_lead_in_ms",
                    "audio_source_path",
                    "audio_trail_out_ms",
                    "clip_id",
                    "detached",
                    "detached_duration_ms",
                    "detached_start_ms",
                    "fade_in_ms",
                    "fade_out_ms",
                    "muted",
                ],
            )?;
        }
        let src = nested_edit.unwrap_or(args);
        let audio_gain_db = opt_f64(src, "audio_gain_db")?.unwrap_or(0.0);
        validate_f64_range(
            "audio_gain_db",
            audio_gain_db,
            MIN_AUDIO_GAIN_DB,
            MAX_AUDIO_GAIN_DB,
            Some("dB"),
        )?;
        let edit = AudioSplitEdit {
            clip_id: required_str(src, "clip_id")?.to_string(),
            audio_lead_in_ms: opt_u32(src, "audio_lead_in_ms")?.unwrap_or(0),
            audio_trail_out_ms: opt_u32(src, "audio_trail_out_ms")?.unwrap_or(0),
            detached: opt_bool(src, "detached")?.unwrap_or(false),
            detached_start_ms: opt_u32(src, "detached_start_ms")?,
            detached_duration_ms: opt_u32(src, "detached_duration_ms")?,
            audio_source_path: opt_str(src, "audio_source_path")?.map(str::to_string),
            audio_gain_db,
            fade_in_ms: opt_u32(src, "fade_in_ms")?.unwrap_or(0),
            fade_out_ms: opt_u32(src, "fade_out_ms")?.unwrap_or(0),
            muted: opt_bool(src, "muted")?.unwrap_or(false),
        };
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .set_audio_split_edit(&project_id, edit, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_remove_audio_split_edit(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let clip_id = required_str(args, "clip_id")?;
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .remove_audio_split_edit(&project_id, clip_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_clip_speed_ramp(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let nested_ramp = opt_object(args, "ramp")?;
        if let Some(obj) = nested_ramp {
            validate_object_keys(
                "parameter 'ramp'",
                obj,
                &["clip_id", "keyframes", "segments", "steps_per_span"],
            )?;
        }
        let src = nested_ramp.unwrap_or(args);
        let clip_id = required_str(src, "clip_id")?.to_string();
        let ramp = if let Some(seg_val) = src.get("segments") {
            SpeedRampSpec::new(clip_id, parse_speed_ramp_segments(seg_val)?)
        } else if let Some(kf_val) = src.get("keyframes") {
            let keyframes = parse_speed_keyframes(kf_val)?;
            let steps = opt_u32(src, "steps_per_span")?.unwrap_or(4) as usize;
            SpeedRampSpec::from_keyframes(clip_id, &keyframes, steps)
                .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?
        } else {
            return Err(AgentBridgeError::InvalidRequest(
                "Missing required array argument 'segments' or 'keyframes'".to_string(),
            ));
        };
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .set_clip_speed_ramp(&project_id, ramp, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_remove_clip_speed_ramp(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let clip_id = required_str(args, "clip_id")?;
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .remove_clip_speed_ramp(&project_id, clip_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_styled_transition(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let nested_transition = opt_object(args, "transition")?;
        if let Some(obj) = nested_transition {
            validate_object_keys(
                "parameter 'transition'",
                obj,
                &[
                    "angle_deg",
                    "clip_id",
                    "color_hex",
                    "duration_ms",
                    "intensity",
                    "style",
                ],
            )?;
        }
        let src = nested_transition.unwrap_or(args);
        let spec = StyledTransitionSpec {
            clip_id: required_str(src, "clip_id")?.to_string(),
            style: parse_transition_style(required_str(src, "style")?)?,
            duration_ms: required_u32(src, "duration_ms")?,
            intensity: opt_f64(src, "intensity")?.unwrap_or(1.0),
            color_hex: opt_str(src, "color_hex")?.map(str::to_string),
            angle_deg: opt_f64(src, "angle_deg")?,
        };
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .set_styled_transition(&project_id, spec, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_remove_styled_transition(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let clip_id = required_str(args, "clip_id")?;
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .remove_styled_transition(&project_id, clip_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_add_timeline_marker(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let nested_marker = opt_object(args, "marker")?;
        if let Some(obj) = nested_marker {
            validate_object_keys(
                "parameter 'marker'",
                obj,
                &["color_hex", "id", "kind", "label", "time_ms"],
            )?;
        }
        let src = nested_marker.unwrap_or(args);
        let kind = match opt_str(src, "kind")? {
            Some(key) => parse_marker_kind(key)?,
            None => TimelineMarkerKind::Manual,
        };
        let marker = TimelineMarker {
            id: required_str(src, "id")?.to_string(),
            time_ms: required_u32(src, "time_ms")?,
            label: opt_str(src, "label")?.unwrap_or_default().to_string(),
            color_hex: opt_str(src, "color_hex")?.unwrap_or("#4b8df8").to_string(),
            kind,
        };
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .add_timeline_marker(&project_id, marker, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_remove_timeline_marker(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let marker_id = required_str(args, "marker_id")?;
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .remove_timeline_marker(&project_id, marker_id, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_snap_to_nearest_marker(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let time_ms = required_u32(args, "time_ms")?;
        let tolerance_ms = opt_u32(args, "tolerance_ms")?.unwrap_or(100);
        let project_id = self.ensure_loaded(project_path)?;
        let snapped_time_ms = self
            .app
            .snap_to_nearest_marker(&project_id, time_ms, tolerance_ms)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "time_ms": time_ms,
            "tolerance_ms": tolerance_ms,
            "snapped_time_ms": snapped_time_ms,
        }))
    }

    fn tool_detect_audio_beats_to_markers(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let source_path = match opt_str(args, "source_path")? {
            Some(s) => s,
            None => opt_str(args, "audio_path")?.ok_or_else(|| {
                AgentBridgeError::InvalidRequest(
                    "Missing required string argument 'source_path'".to_string(),
                )
            })?,
        };
        if source_path.trim().is_empty() {
            return Err(AgentBridgeError::InvalidRequest(
                "parameter 'source_path' must be a non-empty string".to_string(),
            ));
        }
        let defaults = BeatDetectionOptions::default();
        let timeline_offset_ms =
            opt_u32(args, "timeline_offset_ms")?.unwrap_or(defaults.timeline_offset_ms);
        let options = BeatDetectionOptions {
            timeline_offset_ms,
            source_in_ms: opt_u32(args, "source_in_ms")?.unwrap_or(defaults.source_in_ms),
            max_duration_ms: opt_u32(args, "max_duration_ms")?.or(defaults.max_duration_ms),
            min_beat_interval_ms: opt_u32(args, "min_beat_interval_ms")?
                .unwrap_or(defaults.min_beat_interval_ms),
            sensitivity: opt_f64(args, "sensitivity")?.unwrap_or(defaults.sensitivity),
            marker_color_hex: opt_str(args, "marker_color_hex")?
                .map(str::to_string)
                .unwrap_or(defaults.marker_color_hex),
            replace_existing_beats: opt_bool(args, "replace_existing_beats")?
                .unwrap_or(defaults.replace_existing_beats),
        };
        let project_id = self.ensure_loaded(project_path)?;
        let (_, detected) = self
            .app
            .detect_audio_beats_to_markers(&project_id, source_path, &options, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let shifted_beats: Vec<u32> = detected
            .beat_times_ms
            .iter()
            .map(|&t| t.saturating_add(timeline_offset_ms))
            .collect();
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("estimated_bpm".to_string(), json!(detected.estimated_bpm));
            map.insert("beat_times_ms".to_string(), json!(shifted_beats));
            map.insert("detected_beats".to_string(), json!(detected));
        }
        Ok(resp)
    }
}

impl ShitateyaMcpExecutor<'_> {
    /// Chooses cover / contain / auto (= defer to the track and automatic rules) for one clip.
    fn tool_set_clip_fit_mode(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let clip_id = required_str(args, "clip_id")?;
        let fit_mode = optional_fit_choice(args, "fit_mode")?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest(
                "Missing required string argument 'fit_mode' (cover, contain, auto)".to_string(),
            )
        })?;
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .set_clip_fit_mode(&project_id, clip_id, fit_mode, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_apply_preset_to_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let preset_ref = match opt_str(args, "preset_id")? {
            Some(s) => s,
            None => opt_str(args, "preset_name")?.ok_or_else(|| {
                AgentBridgeError::InvalidRequest(
                    "Missing required string argument 'preset_id'".to_string(),
                )
            })?,
        };
        if preset_ref.trim().is_empty() {
            return Err(AgentBridgeError::InvalidRequest(
                "parameter 'preset_id' must be a non-empty string".to_string(),
            ));
        }

        let project_id = self.ensure_loaded(project_path)?;
        let (_, outcome) = self
            .app
            .apply_preset_to_clip(&project_id, track_id, clip_id, preset_ref, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;

        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("preset_id".to_string(), json!(outcome.preset_id));
            map.insert("preset_name".to_string(), json!(outcome.preset_name));
            map.insert("category".to_string(), json!(outcome.category));
            map.insert("track_id".to_string(), json!(outcome.track_id));
            map.insert("clip_id".to_string(), json!(outcome.clip_id));
            map.insert("applied".to_string(), json!(outcome.applied));
            map.insert("skipped".to_string(), json!(outcome.skipped));
        }
        Ok(resp)
    }
}

/// Reads an optional fit choice: absent → `None`, `"auto"` → `Some(None)`,
/// `"cover"`/`"contain"` → `Some(Some(mode))`; anything else is rejected before any edit.
fn optional_fit_choice(
    args: &Map<String, Value>,
    key: &str,
) -> Result<Option<Option<ClipFitMode>>, AgentBridgeError> {
    opt_str(args, key)?
        .map(|raw| {
            ClipFitMode::parse_choice(raw)
                .map_err(|err| AgentBridgeError::InvalidRequest(format!("{key}: {err}")))
        })
        .transpose()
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

struct CliSubcommandSpec {
    name: &'static str,
    usage: &'static str,
    positional_args: &'static [(usize, &'static str)],
}

const CLI_SUBCOMMANDS: &[CliSubcommandSpec] = &[
    CliSubcommandSpec {
        name: "info",
        usage: "Usage: shitateya cli info\n  Print engine capabilities as JSON",
        positional_args: &[],
    },
    CliSubcommandSpec {
        name: "tools",
        usage: "Usage: shitateya cli tools\n  List available MCP tool descriptors as JSON",
        positional_args: &[],
    },
    CliSubcommandSpec {
        name: "init",
        usage: "Usage: shitateya cli init <project.sht> [--name <name>] [--width <w>] [--height <h>] [--fps <fps>]",
        positional_args: &[(0, "<project.sht>")],
    },
    CliSubcommandSpec {
        name: "inspect",
        usage: "Usage: shitateya cli inspect <project.sht>",
        positional_args: &[(0, "<project.sht>")],
    },
    CliSubcommandSpec {
        name: "apply",
        usage: "Usage: shitateya cli apply <project.sht> <operation> ['{\"key\":\"value\"}' | -]",
        positional_args: &[(0, "<project.sht>"), (1, "<operation>")],
    },
    CliSubcommandSpec {
        name: "render-frame",
        usage: "Usage: shitateya cli render-frame <project.sht> <time_ms> <output.png> [--max-width <px>]",
        positional_args: &[(0, "<project.sht>"), (2, "<output.png>")],
    },
    CliSubcommandSpec {
        name: "export-image",
        usage: "Usage: shitateya cli export-image <project.sht> <output_path> [--format png|jpeg|webp]",
        positional_args: &[(0, "<project.sht>"), (1, "<output_path>")],
    },
    CliSubcommandSpec {
        name: "export-psd",
        usage: "Usage: shitateya cli export-psd <project.sht> <output.psd>",
        positional_args: &[(0, "<project.sht>"), (1, "<output.psd>")],
    },
    CliSubcommandSpec {
        name: "export-video",
        usage: "Usage: shitateya cli export-video <project.sht> <output.mp4> [--preset full_mix|music_only|voice_only] [--width <w>] [--height <h>] [--fps <fps>] [--no-subtitles] [--quality social_high|balanced|draft] [--crf <0-51>] [--encoder-preset <x264 preset>] [--video-bitrate <kbps>] [--frame-rate-mode project|match_source|blend] [--loudness off|social] [--loudness-target <LUFS>] [--true-peak <dBTP>]",
        positional_args: &[(0, "<project.sht>"), (1, "<output.mp4>")],
    },
];

fn find_cli_subcommand(name: &str) -> Option<&'static CliSubcommandSpec> {
    CLI_SUBCOMMANDS.iter().find(|spec| spec.name == name)
}

fn is_help_flag(arg: &str) -> bool {
    arg == "--help" || arg == "-h"
}

pub fn run_cli(args: &[String]) -> i32 {
    match args.first().map(String::as_str) {
        None | Some("--help") | Some("-h") => {
            print!("{}", usage_text());
            return 0;
        }
        Some("help") => {
            if let Some(target) = args.get(1).map(String::as_str) {
                if let Some(spec) = find_cli_subcommand(target) {
                    println!("{}", spec.usage);
                    return 0;
                }
                eprintln!(
                    "Error: unknown cli subcommand '{target}'.\n\n{}",
                    usage_text()
                );
                return 2;
            }
            print!("{}", usage_text());
            return 0;
        }
        _ => {}
    }

    let subcommand = args[0].as_str();
    let Some(spec) = find_cli_subcommand(subcommand) else {
        eprintln!(
            "Error: unknown cli subcommand '{subcommand}'.\n\n{}",
            usage_text()
        );
        return 2;
    };

    let sub_args = &args[1..];
    if sub_args.iter().any(|arg| is_help_flag(arg)) {
        println!("{}", spec.usage);
        return 0;
    }

    for &(index, label) in spec.positional_args {
        match sub_args.get(index) {
            Some(arg) if arg.starts_with('-') => {
                eprintln!(
                    "Error: missing {label} (got option '{arg}' where {label} is expected).\n{}",
                    spec.usage
                );
                return 2;
            }
            None => {
                eprintln!("Error: missing {label}.\n{}", spec.usage);
                return 2;
            }
            Some(_) => {}
        }
    }

    let app = ShitateyaApp::new();
    let executor = ShitateyaMcpExecutor::new(&app, "headless:cli");

    match subcommand {
        "info" => {
            let ffmpeg_available = is_media_binary_available(MediaBinary::Ffmpeg);
            let ffprobe_available = is_media_binary_available(MediaBinary::Ffprobe);
            let payload = json!({
                "name": "Shitateya",
                "version": env!("CARGO_PKG_VERSION"),
                "mode": "headless-cli",
                "project_extension": ".sht",
                "workspaces": ["photo", "timeline"],
                "mcp_ready": true,
                "ffmpeg_available": ffmpeg_available,
                "ffprobe_available": ffprobe_available,
                "commands": ["info", "tools", "init", "inspect", "apply", "render-frame", "export-image", "export-psd", "export-video"],
            });
            println!("{payload}");
            0
        }
        "tools" => {
            let tools = app.list_mcp_tools();
            print_pretty_json(&json!(tools))
        }
        "init" => run_cli_init(&executor, sub_args),
        "inspect" => run_cli_inspect(&executor, sub_args),
        "apply" => run_cli_apply(&executor, sub_args),
        "render-frame" => run_cli_render_frame(&executor, sub_args),
        "export-image" => run_cli_export_image(&executor, sub_args),
        "export-psd" => run_cli_export_psd(&executor, sub_args, spec.usage),
        "export-video" => run_cli_export_video(&executor, sub_args),
        _ => unreachable!("subcommand validated against CLI_SUBCOMMANDS"),
    }
}

fn run_cli_init(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
    let path = &args[0];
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
    let path = &args[0];
    execute_cli_tool(executor, "inspect_project", json!({ "project_path": path }))
}

fn run_cli_apply(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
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

fn run_cli_render_frame(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
    let Ok(time_ms) = args[1].parse::<u32>() else {
        eprintln!("Error: invalid time_ms value '{}'", args[1]);
        return 2;
    };
    let mut payload = Map::new();
    payload.insert("project_path".to_string(), Value::String(args[0].clone()));
    payload.insert("time_ms".to_string(), json!(time_ms));
    payload.insert("output_path".to_string(), Value::String(args[2].clone()));

    let mut idx = 3;
    while idx < args.len() {
        if args[idx] == "--max-width" && idx + 1 < args.len() {
            if let Ok(v) = args[idx + 1].parse::<u32>() {
                payload.insert("max_width".to_string(), json!(v));
            } else {
                eprintln!("Error: invalid --max-width value");
                return 2;
            }
            idx += 2;
        } else {
            eprintln!(
                "Error: unrecognized option '{}' for render-frame",
                args[idx]
            );
            return 2;
        }
    }
    execute_cli_tool(executor, "render_timeline_frame", Value::Object(payload))
}

fn run_cli_export_image(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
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

fn run_cli_export_psd(executor: &ShitateyaMcpExecutor<'_>, args: &[String], usage: &str) -> i32 {
    if args.len() != 2 {
        eprintln!("Error: unexpected extra arguments for export-psd.\n{usage}");
        return 2;
    }
    let mut payload = Map::new();
    payload.insert("project_path".to_string(), Value::String(args[0].clone()));
    payload.insert("output_path".to_string(), Value::String(args[1].clone()));
    execute_cli_tool(executor, "export_psd", Value::Object(payload))
}

fn run_cli_export_video(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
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
            "--no-subtitles" => {
                payload.insert("include_subtitles".to_string(), Value::Bool(false));
                idx += 1;
            }
            flag if idx + 1 < args.len() && export_encoding_flag_key(flag).is_some() => {
                let (key, kind) = export_encoding_flag_key(flag).expect("checked above");
                let raw = &args[idx + 1];
                let value = match kind {
                    CliValueKind::Text => Value::String(raw.clone()),
                    CliValueKind::Unsigned => match raw.parse::<u64>() {
                        Ok(v) => json!(v),
                        Err(_) => {
                            eprintln!("Error: {flag} expects a non-negative integer (got '{raw}')");
                            return 2;
                        }
                    },
                    CliValueKind::Number => match raw.parse::<f64>() {
                        Ok(v) if v.is_finite() => json!(v),
                        _ => {
                            eprintln!("Error: {flag} expects a number (got '{raw}')");
                            return 2;
                        }
                    },
                };
                payload.insert(key.to_string(), value);
                idx += 2;
            }
            flag if export_encoding_flag_key(flag).is_some() => {
                eprintln!("Error: {flag} needs a value");
                return 2;
            }
            flag => {
                eprintln!("Error: unrecognized option '{flag}' for export-video");
                return 2;
            }
        }
    }
    execute_cli_tool(executor, "export_video", Value::Object(payload))
}

#[derive(Clone, Copy)]
enum CliValueKind {
    Text,
    Unsigned,
    Number,
}

/// `export-video` の仕上げの引数と、MCP `export_video` の項目名・値の型の対応。
fn export_encoding_flag_key(flag: &str) -> Option<(&'static str, CliValueKind)> {
    Some(match flag {
        "--quality" => ("quality", CliValueKind::Text),
        "--crf" => ("crf", CliValueKind::Unsigned),
        "--encoder-preset" => ("encoder_preset", CliValueKind::Text),
        "--video-bitrate" => ("video_bitrate_kbps", CliValueKind::Unsigned),
        "--frame-rate-mode" => ("frame_rate_mode", CliValueKind::Text),
        "--loudness" => ("loudness", CliValueKind::Text),
        "--loudness-target" => ("loudness_target_lufs", CliValueKind::Number),
        "--true-peak" => ("true_peak_dbtp", CliValueKind::Number),
        _ => return None,
    })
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

fn attach_font_diagnostics(
    map: &mut Map<String, Value>,
    resolution: Result<FontResolution, CoreError>,
) {
    match resolution {
        Ok(res) => {
            let warnings = res.warning_messages_ja();
            let missing_glyphs: Vec<String> =
                res.missing_glyphs.iter().map(|ch| ch.to_string()).collect();
            map.insert(
                "font_resolution".to_string(),
                json!({
                    "requested_family": res.requested_family,
                    "resolved_family": res.resolved_family,
                    "fell_back": res.fell_back,
                    "missing_glyphs": missing_glyphs,
                }),
            );
            map.insert("warnings".to_string(), json!(warnings));
        }
        Err(err) => {
            map.insert("warnings".to_string(), json!([err.to_string()]));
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
        .ok_or_else(|| {
            let track_ids: Vec<&str> = seq.tracks.iter().map(|t| t.id.as_str()).collect();
            AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "トラック",
                track_id,
                &track_ids,
                3,
            ))
        })?;
    track.clips.iter().find(|c| c.id == clip_id).ok_or_else(|| {
        let mut clip_ids: Vec<&str> = track.clips.iter().map(|c| c.id.as_str()).collect();
        for other_track in &seq.tracks {
            if other_track.id != track_id {
                clip_ids.extend(other_track.clips.iter().map(|c| c.id.as_str()));
            }
        }
        AgentBridgeError::InvalidRequest(format_missing_id_hint("クリップ", clip_id, &clip_ids, 3))
    })
}

struct BatchProjectSnapshot {
    canonical_path: String,
    session_keys: Vec<String>,
    pre_bytes: Option<Vec<u8>>,
}

fn capture_batch_project_snapshots(
    validated: &shitateya_core::features::agent_bridge::domain::ValidatedBatchPlan,
) -> Result<Vec<BatchProjectSnapshot>, AgentBridgeError> {
    let mut alias_groups: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut record = |raw: &str| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return;
        }
        let canonical =
            normalize_project_save_path(trimmed).unwrap_or_else(|_| trimmed.to_string());
        let entry = alias_groups.entry(canonical.clone()).or_default();
        entry.insert(canonical);
        entry.insert(trimmed.to_string());
    };

    if let Some(ref shared) = validated.project_path {
        record(shared);
    }
    for step in &validated.steps {
        if let Some(step_path) = step.arguments.get("project_path").and_then(Value::as_str) {
            record(step_path);
        }
    }

    let mut snapshots = Vec::with_capacity(alias_groups.len());
    for (canonical_path, aliases) in alias_groups {
        let pre_bytes = match fs::read(&canonical_path) {
            Ok(bytes) => Some(bytes),
            Err(err) if err.kind() == io::ErrorKind::NotFound => None,
            Err(err) => {
                return Err(AgentBridgeError::SyncFailure(format!(
                    "Failed to snapshot project '{}' before batch_edit: {err}",
                    canonical_path
                )));
            }
        };
        snapshots.push(BatchProjectSnapshot {
            canonical_path,
            session_keys: aliases.into_iter().collect(),
            pre_bytes,
        });
    }
    Ok(snapshots)
}

fn atomic_write_bytes(path: &str, bytes: &[u8]) -> Result<(), AgentBridgeError> {
    let target = Path::new(path);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|err| {
                AgentBridgeError::SyncFailure(format!(
                    "Failed to create directory for rollback '{path}': {err}"
                ))
            })?;
        }
    }
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("project.sht");
    let tmp_path = target.with_file_name(format!(
        ".{file_name}.shitateya-rollback-{}",
        std::process::id()
    ));
    fs::write(&tmp_path, bytes).map_err(|err| {
        AgentBridgeError::SyncFailure(format!(
            "Failed to write rollback temp file for '{path}': {err}"
        ))
    })?;
    if let Err(err) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(AgentBridgeError::SyncFailure(format!(
            "Failed to restore '{path}' during batch rollback: {err}"
        )));
    }
    Ok(())
}

fn validate_f64_range(
    field: &str,
    value: f64,
    min: f64,
    max: f64,
    unit: Option<&str>,
) -> Result<(), AgentBridgeError> {
    if !value.is_finite() || value < min || value > max {
        return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
            field, value, min, max, unit,
        )));
    }
    Ok(())
}

fn validate_clip_transform_args(transform: &ClipTransform) -> Result<(), AgentBridgeError> {
    validate_f64_range("crop_x", transform.crop_x, 0.0, 1.0, None)?;
    validate_f64_range("crop_y", transform.crop_y, 0.0, 1.0, None)?;
    validate_f64_range("crop_width", transform.crop_width, 0.01, 1.0, None)?;
    validate_f64_range("crop_height", transform.crop_height, 0.01, 1.0, None)?;
    validate_f64_range("zoom", transform.zoom, 0.1, 10.0, None)?;
    validate_f64_range(
        "rotation_deg",
        transform.rotation_deg,
        -3600.0,
        3600.0,
        Some("deg"),
    )?;
    validate_f64_range("opacity", transform.opacity, 0.0, 1.0, None)?;
    Ok(())
}

fn validate_color_adjustment_args(adj: &ColorAdjustment) -> Result<(), AgentBridgeError> {
    for (name, value, min, max) in [
        ("exposure", adj.exposure, -5.0, 5.0),
        ("contrast", adj.contrast, -1.0, 1.0),
        ("highlights", adj.highlights, -1.0, 1.0),
        ("shadows", adj.shadows, -1.0, 1.0),
        ("saturation", adj.saturation, -1.0, 1.0),
        ("temperature", adj.temperature, -1.0, 1.0),
        ("tint", adj.tint, -1.0, 1.0),
        ("sharpness", adj.sharpness, 0.0, 1.0),
        ("vignette", adj.vignette, -1.0, 1.0),
    ] {
        validate_f64_range(name, value, min, max, None)?;
    }
    Ok(())
}

fn validate_clip_adjustment_args(adj: &ClipColorAdjustment) -> Result<(), AgentBridgeError> {
    for (name, value, min, max) in [
        ("exposure", adj.exposure, -5.0, 5.0),
        ("contrast", adj.contrast, -1.0, 1.0),
        ("highlights", adj.highlights, -1.0, 1.0),
        ("shadows", adj.shadows, -1.0, 1.0),
        ("saturation", adj.saturation, -1.0, 1.0),
        ("temperature", adj.temperature, -1.0, 1.0),
        ("tint", adj.tint, -1.0, 1.0),
    ] {
        validate_f64_range(name, value, min, max, None)?;
    }
    Ok(())
}

/// `export_video` の仕上げの指定を読む。指定された項目は型と値を厳密に検査し、
/// 黙って既定値に戻さない（文字列の数値・小数・負の数・未知の名前はすべて理由付きで断る）。
fn parse_video_encoding_settings(
    args: &Map<String, Value>,
) -> Result<VideoEncodingSettings, AgentBridgeError> {
    let mut settings = VideoEncodingSettings::default();
    if let Some(key) = strict_choice(args, "quality", ExportQuality::KEYS)? {
        settings.quality = ExportQuality::parse_key(key).expect("checked against KEYS");
    }
    if let Some(crf) = strict_unsigned(args, "crf")? {
        settings.crf = Some(u8::try_from(crf).map_err(|_| {
            AgentBridgeError::InvalidRequest(format!(
                "crf must be an integer within 0..={MAX_CRF} (got {crf})"
            ))
        })?);
    }
    if let Some(key) = strict_choice(args, "encoder_preset", EncoderSpeed::KEYS)? {
        settings.encoder_preset = EncoderSpeed::parse_key(key);
    }
    if let Some(kbps) = strict_unsigned(args, "video_bitrate_kbps")? {
        settings.video_bitrate_kbps = Some(u32::try_from(kbps).unwrap_or(u32::MAX));
    }
    if let Some(key) = strict_choice(args, "frame_rate_mode", FrameRateMode::KEYS)? {
        settings.frame_rate_mode = FrameRateMode::parse_key(key).expect("checked against KEYS");
    }
    if let Some(key) = strict_choice(args, "loudness", LoudnessPreset::KEYS)? {
        settings.loudness = LoudnessPreset::parse_key(key).expect("checked against KEYS");
    }
    settings.loudness_target_lufs = strict_number(args, "loudness_target_lufs")?;
    settings.true_peak_dbtp = strict_number(args, "true_peak_dbtp")?;
    settings
        .validate()
        .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
    Ok(settings)
}

fn strict_choice<'a>(
    map: &'a Map<String, Value>,
    key: &str,
    allowed: &[&str],
) -> Result<Option<&'a str>, AgentBridgeError> {
    let Some(value) = map.get(key) else {
        return Ok(None);
    };
    match value.as_str() {
        Some(text) if allowed.contains(&text) => Ok(Some(text)),
        _ => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid {key} {value}; expected one of: {}",
            allowed.join(", ")
        ))),
    }
}

fn strict_unsigned(map: &Map<String, Value>, key: &str) -> Result<Option<u64>, AgentBridgeError> {
    let Some(value) = map.get(key) else {
        return Ok(None);
    };
    value.as_u64().map(Some).ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "{key} must be a non-negative integer (got {value})"
        ))
    })
}

fn strict_number(map: &Map<String, Value>, key: &str) -> Result<Option<f64>, AgentBridgeError> {
    let Some(value) = map.get(key) else {
        return Ok(None);
    };
    value.as_f64().map(Some).ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!("{key} must be a number (got {value})"))
    })
}

fn mcp_tool_descriptors() -> &'static HashMap<String, McpToolDescriptor> {
    static CACHE: OnceLock<HashMap<String, McpToolDescriptor>> = OnceLock::new();
    CACHE.get_or_init(|| {
        default_mcp_tools()
            .into_iter()
            .map(|descriptor| (descriptor.name.clone(), descriptor))
            .collect()
    })
}

fn validate_known_tool_arguments(
    tool_name: &str,
    args: &Map<String, Value>,
) -> Result<(), AgentBridgeError> {
    if let Some(descriptor) = mcp_tool_descriptors().get(tool_name) {
        validate_tool_arguments_against_schema(descriptor, args)?;
    }
    Ok(())
}

enum PreparedLayerAdd {
    SolidFill(String),
    Text(TextLayerSpec),
    Basic {
        kind: LayerKind,
        source_path: Option<String>,
    },
}

fn map_layer_spec_error(err: CoreError) -> AgentBridgeError {
    match err {
        CoreError::Project(ProjectError::InvalidSpec(msg)) => AgentBridgeError::InvalidRequest(msg),
        other => AgentBridgeError::SyncFailure(other.to_string()),
    }
}

fn parse_text_layer_spec_from_args(
    spec_map: &Map<String, Value>,
) -> Result<TextLayerSpec, AgentBridgeError> {
    let text = match spec_map.get("text") {
        None | Some(Value::Null) => {
            return Err(AgentBridgeError::InvalidRequest(
                "Text layer requires non-empty text content: specify 'text' (or use add_text_layer)"
                    .to_string(),
            ));
        }
        Some(Value::String(s)) if !s.trim().is_empty() => s.clone(),
        Some(Value::String(_)) => {
            return Err(AgentBridgeError::InvalidRequest(
                "Text layer parameter 'text' must not be empty or whitespace-only: specify non-empty 'text' (or use add_text_layer)"
                    .to_string(),
            ));
        }
        Some(other) => {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "parameter 'text' must be a string, got {} {other}",
                json_type_name(other)
            )));
        }
    };
    let defaults = TextLayerSpec::default();
    let align = match opt_str(spec_map, "align")? {
        Some(key) => parse_text_align(key)?,
        None => defaults.align,
    };
    let font_size = match (
        opt_f64(spec_map, "font_size")?,
        opt_f64(spec_map, "font_size_px")?,
    ) {
        (Some(v), _) | (None, Some(v)) => v,
        (None, None) => defaults.font_size,
    };
    Ok(TextLayerSpec {
        text,
        font_family: opt_str(spec_map, "font_family")?
            .map(str::to_string)
            .unwrap_or(defaults.font_family),
        font_size,
        color_hex: opt_str(spec_map, "color_hex")?
            .map(str::to_string)
            .unwrap_or(defaults.color_hex),
        align,
        line_height: opt_f64(spec_map, "line_height")?.unwrap_or(defaults.line_height),
        outline_color_hex: opt_str(spec_map, "outline_color_hex")?.map(str::to_string),
        outline_width: opt_f64(spec_map, "outline_width")?.unwrap_or(defaults.outline_width),
    })
}

fn json_type_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn validate_object_keys(
    context: &str,
    map: &Map<String, Value>,
    accepted: &[&str],
) -> Result<(), AgentBridgeError> {
    let mut keys: Vec<&str> = map.keys().map(String::as_str).collect();
    keys.sort_unstable();
    for key in keys {
        if !accepted.contains(&key) {
            return Err(AgentBridgeError::InvalidRequest(
                format_unknown_parameter_hint(context, key, accepted),
            ));
        }
    }
    Ok(())
}

fn required_str<'a>(map: &'a Map<String, Value>, key: &str) -> Result<&'a str, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Err(AgentBridgeError::InvalidRequest(format!(
            "Missing required string argument '{key}'"
        ))),
        Some(Value::String(s)) if !s.trim().is_empty() => Ok(s.as_str()),
        Some(Value::String(_)) => Err(AgentBridgeError::InvalidRequest(format!(
            "parameter '{key}' must be a non-empty string"
        ))),
        Some(other) => Err(AgentBridgeError::InvalidRequest(format!(
            "parameter '{key}' must be a string, got {} {other}",
            json_type_name(other)
        ))),
    }
}

fn opt_str<'a>(
    map: &'a Map<String, Value>,
    key: &str,
) -> Result<Option<&'a str>, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.as_str())),
        Some(other) => Err(AgentBridgeError::InvalidRequest(format!(
            "parameter '{key}' must be a string, got {} {other}",
            json_type_name(other)
        ))),
    }
}

fn required_u32(map: &Map<String, Value>, key: &str) -> Result<u32, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Err(AgentBridgeError::InvalidRequest(format!(
            "Missing required unsigned integer '{key}'"
        ))),
        Some(_) => opt_u32(map, key)?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("Missing required unsigned integer '{key}'"))
        }),
    }
}

fn opt_u32(map: &Map<String, Value>, key: &str) -> Result<Option<u32>, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(val) => match val.as_u64() {
            Some(n) => u32::try_from(n).map(Some).map_err(|_| {
                AgentBridgeError::InvalidRequest(format!(
                    "parameter '{key}' must be a non-negative integer within 0..={}, got {n}",
                    u32::MAX
                ))
            }),
            None => Err(AgentBridgeError::InvalidRequest(format!(
                "parameter '{key}' must be a non-negative integer, got {} {val}",
                json_type_name(val)
            ))),
        },
    }
}

fn required_f64(map: &Map<String, Value>, key: &str) -> Result<f64, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Err(AgentBridgeError::InvalidRequest(format!(
            "Missing required numeric argument '{key}'"
        ))),
        Some(_) => opt_f64(map, key)?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("Missing required numeric argument '{key}'"))
        }),
    }
}

fn opt_f64(map: &Map<String, Value>, key: &str) -> Result<Option<f64>, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(val) => match val.as_f64() {
            Some(n) if n.is_finite() => Ok(Some(n)),
            _ => Err(AgentBridgeError::InvalidRequest(format!(
                "parameter '{key}' must be a number, got {} {val}",
                json_type_name(val)
            ))),
        },
    }
}

fn required_bool(map: &Map<String, Value>, key: &str) -> Result<bool, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Err(AgentBridgeError::InvalidRequest(format!(
            "Missing required boolean argument '{key}'"
        ))),
        Some(Value::Bool(flag)) => Ok(*flag),
        Some(other) => Err(AgentBridgeError::InvalidRequest(format!(
            "parameter '{key}' must be a boolean (true or false), got {} {other}",
            json_type_name(other)
        ))),
    }
}

fn opt_bool(map: &Map<String, Value>, key: &str) -> Result<Option<bool>, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(flag)) => Ok(Some(*flag)),
        Some(other) => Err(AgentBridgeError::InvalidRequest(format!(
            "parameter '{key}' must be a boolean (true or false), got {} {other}",
            json_type_name(other)
        ))),
    }
}

fn opt_object<'a>(
    map: &'a Map<String, Value>,
    key: &str,
) -> Result<Option<&'a Map<String, Value>>, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Object(obj)) => Ok(Some(obj)),
        Some(other) => Err(AgentBridgeError::InvalidRequest(format!(
            "parameter '{key}' must be a JSON object, got {} {other}",
            json_type_name(other)
        ))),
    }
}

fn opt_array<'a>(
    map: &'a Map<String, Value>,
    key: &str,
) -> Result<Option<&'a Vec<Value>>, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(arr)) => Ok(Some(arr)),
        Some(other) => Err(AgentBridgeError::InvalidRequest(format!(
            "parameter '{key}' must be an array, got {} {other}",
            json_type_name(other)
        ))),
    }
}

fn req_string_vec(map: &Map<String, Value>, key: &str) -> Result<Vec<String>, AgentBridgeError> {
    let Some(val) = map.get(key) else {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "Missing required string array '{key}'"
        )));
    };
    if val.is_null() {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "Missing required string array '{key}'"
        )));
    }
    let arr = val.as_array().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "parameter '{key}' must be an array of strings, got {} {val}",
            json_type_name(val)
        ))
    })?;
    arr.iter()
        .enumerate()
        .map(|(idx, entry)| {
            entry.as_str().map(str::to_string).ok_or_else(|| {
                AgentBridgeError::InvalidRequest(format!(
                    "parameter '{key}[{idx}]' must be a string, got {} {entry}",
                    json_type_name(entry)
                ))
            })
        })
        .collect()
}

fn opt_string_vec(map: &Map<String, Value>, key: &str) -> Result<Vec<String>, AgentBridgeError> {
    let Some(arr) = opt_array(map, key)? else {
        return Ok(Vec::new());
    };
    arr.iter()
        .enumerate()
        .map(|(idx, entry)| {
            entry.as_str().map(str::to_string).ok_or_else(|| {
                AgentBridgeError::InvalidRequest(format!(
                    "parameter '{key}[{idx}]' must be a string, got {} {entry}",
                    json_type_name(entry)
                ))
            })
        })
        .collect()
}

fn parse_blend_mode(key: &str) -> Result<BlendMode, AgentBridgeError> {
    match key {
        "norm" => return Ok(BlendMode::Normal),
        "mul " => return Ok(BlendMode::Multiply),
        "scrn" => return Ok(BlendMode::Screen),
        "over" => return Ok(BlendMode::Overlay),
        "dark" => return Ok(BlendMode::Darken),
        "lite" => return Ok(BlendMode::Lighten),
        "sLit" => return Ok(BlendMode::SoftLight),
        "hLit" => return Ok(BlendMode::HardLight),
        "div " => return Ok(BlendMode::ColorDodge),
        "idiv" => return Ok(BlendMode::ColorBurn),
        "lddg" => return Ok(BlendMode::LinearDodge),
        "lbrn" => return Ok(BlendMode::LinearBurn),
        "diff" => return Ok(BlendMode::Difference),
        "smud" => return Ok(BlendMode::Exclusion),
        "hue " => return Ok(BlendMode::Hue),
        "sat " => return Ok(BlendMode::Saturation),
        "colr" => return Ok(BlendMode::Color),
        "lum " => return Ok(BlendMode::Luminosity),
        _ => {}
    }
    match key.trim().to_ascii_lowercase().as_str() {
        "normal" | "norm" => Ok(BlendMode::Normal),
        "multiply" | "mul" => Ok(BlendMode::Multiply),
        "screen" | "scrn" => Ok(BlendMode::Screen),
        "overlay" | "over" => Ok(BlendMode::Overlay),
        "darken" | "dark" => Ok(BlendMode::Darken),
        "lighten" | "lite" => Ok(BlendMode::Lighten),
        "soft_light" | "soft-light" | "softlight" | "slit" => Ok(BlendMode::SoftLight),
        "hard_light" | "hard-light" | "hardlight" | "hlit" => Ok(BlendMode::HardLight),
        "color_dodge" | "color-dodge" | "colordodge" | "div" => Ok(BlendMode::ColorDodge),
        "color_burn" | "color-burn" | "colorburn" | "idiv" => Ok(BlendMode::ColorBurn),
        "linear_dodge" | "linear-dodge" | "lineardodge" | "add" | "lighter" | "lddg" => {
            Ok(BlendMode::LinearDodge)
        }
        "linear_burn" | "linear-burn" | "linearburn" | "lbrn" => Ok(BlendMode::LinearBurn),
        "difference" | "diff" => Ok(BlendMode::Difference),
        "exclusion" | "smud" => Ok(BlendMode::Exclusion),
        "hue" => Ok(BlendMode::Hue),
        "saturation" | "sat" => Ok(BlendMode::Saturation),
        "color" | "colr" => Ok(BlendMode::Color),
        "luminosity" | "lum" => Ok(BlendMode::Luminosity),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid blend_mode '{other}'"
        ))),
    }
}

fn parse_text_align(key: &str) -> Result<TextAlign, AgentBridgeError> {
    match key {
        "left" => Ok(TextAlign::Left),
        "center" => Ok(TextAlign::Center),
        "right" => Ok(TextAlign::Right),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid text align '{other}'"
        ))),
    }
}

fn parse_shape_kind(key: &str) -> Result<ShapeKind, AgentBridgeError> {
    match key {
        "rectangle" => Ok(ShapeKind::Rectangle),
        "ellipse" => Ok(ShapeKind::Ellipse),
        "rounded_rect" => Ok(ShapeKind::RoundedRect),
        "line" => Ok(ShapeKind::Line),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid shape kind '{other}'"
        ))),
    }
}

fn merge_layer_transform(
    base: &LayerTransform,
    patch: &Map<String, Value>,
    validate_keys: bool,
) -> Result<LayerTransform, AgentBridgeError> {
    if validate_keys {
        validate_object_keys(
            "parameter 'transform'",
            patch,
            &[
                "flip_x",
                "flip_y",
                "offset_x",
                "offset_y",
                "rotation_deg",
                "scale_x",
                "scale_y",
            ],
        )?;
    }
    Ok(LayerTransform {
        offset_x: opt_f64(patch, "offset_x")?.unwrap_or(base.offset_x),
        offset_y: opt_f64(patch, "offset_y")?.unwrap_or(base.offset_y),
        scale_x: opt_f64(patch, "scale_x")?.unwrap_or(base.scale_x),
        scale_y: opt_f64(patch, "scale_y")?.unwrap_or(base.scale_y),
        rotation_deg: opt_f64(patch, "rotation_deg")?.unwrap_or(base.rotation_deg),
        flip_x: opt_bool(patch, "flip_x")?.unwrap_or(base.flip_x),
        flip_y: opt_bool(patch, "flip_y")?.unwrap_or(base.flip_y),
    })
}

fn parse_layer_effect_kind(map: &Map<String, Value>) -> Result<LayerEffectKind, AgentBridgeError> {
    let kind_key = match opt_str(map, "type")? {
        Some(key) => key,
        None => opt_str(map, "kind")?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest("Missing required string argument 'type'".to_string())
        })?,
    };
    match kind_key {
        "blur" | "gaussian_blur" => {
            let radius = match (opt_f64(map, "radius")?, opt_f64(map, "blur_radius")?) {
                (Some(val), _) => val,
                (None, Some(val)) => val,
                (None, None) => {
                    return Err(AgentBridgeError::InvalidRequest(
                        "Missing required numeric argument 'radius' (or 'blur_radius') for blur effect"
                            .to_string(),
                    ));
                }
            };
            Ok(LayerEffectKind::Blur { radius })
        }
        "drop_shadow" => Ok(LayerEffectKind::DropShadow {
            offset_x: opt_f64(map, "offset_x")?.unwrap_or(0.0),
            offset_y: opt_f64(map, "offset_y")?.unwrap_or(8.0),
            blur_radius: opt_f64(map, "blur_radius")?.unwrap_or(12.0),
            color_hex: opt_str(map, "color_hex")?.unwrap_or("#000000").to_string(),
            opacity: opt_f64(map, "opacity")?.unwrap_or(0.5),
        }),
        "stroke" | "stroke_border" => {
            let width = match (opt_f64(map, "width")?, opt_f64(map, "width_px")?) {
                (Some(val), _) => val,
                (None, Some(val)) => val,
                (None, None) => {
                    return Err(AgentBridgeError::InvalidRequest(
                        "Missing required numeric argument 'width'".to_string(),
                    ));
                }
            };
            Ok(LayerEffectKind::Stroke {
                width,
                color_hex: opt_str(map, "color_hex")?.unwrap_or("#ffffff").to_string(),
                opacity: opt_f64(map, "opacity")?.unwrap_or(1.0),
            })
        }
        "rounded_mask" => {
            let corner_radius = match (opt_f64(map, "corner_radius")?, opt_f64(map, "radius_px")?) {
                (Some(val), _) => val,
                (None, Some(val)) => val,
                (None, None) => {
                    return Err(AgentBridgeError::InvalidRequest(
                        "Missing required numeric argument 'corner_radius'".to_string(),
                    ));
                }
            };
            Ok(LayerEffectKind::RoundedMask { corner_radius })
        }
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid layer effect type '{other}'"
        ))),
    }
}

fn parse_track_kind(key: &str) -> Result<TrackKind, AgentBridgeError> {
    match key {
        "video" => Ok(TrackKind::Video),
        "audio_bgm" => Ok(TrackKind::AudioBgm),
        "audio_ambient" => Ok(TrackKind::AudioAmbient),
        "audio_sfx" => Ok(TrackKind::AudioSfx),
        "subtitle" => Ok(TrackKind::Subtitle),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid track kind '{other}'"
        ))),
    }
}

fn parse_placement_mode(key: &str) -> Result<ClipPlacementMode, AgentBridgeError> {
    match key {
        "append" => Ok(ClipPlacementMode::Append),
        "overlay" => Ok(ClipPlacementMode::Overlay),
        "exact" => Ok(ClipPlacementMode::Exact),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid placement_mode '{other}'"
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

fn parse_transition_spec(
    map: &Map<String, Value>,
    validate_keys: bool,
) -> Result<TransitionSpec, AgentBridgeError> {
    if validate_keys {
        validate_object_keys("parameter 'transition'", map, &["duration_ms", "kind"])?;
    }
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
    let duration_ms = opt_u32(map, "duration_ms")?.unwrap_or(500);
    Ok(TransitionSpec { kind, duration_ms })
}

fn parse_keyframe_property(key: &str) -> Result<KeyframeProperty, AgentBridgeError> {
    match key {
        "pan_x" => Ok(KeyframeProperty::PanX),
        "pan_y" => Ok(KeyframeProperty::PanY),
        "zoom" => Ok(KeyframeProperty::Zoom),
        "rotation" => Ok(KeyframeProperty::Rotation),
        "opacity" => Ok(KeyframeProperty::Opacity),
        "crop_x" => Ok(KeyframeProperty::CropX),
        "crop_y" => Ok(KeyframeProperty::CropY),
        "crop_width" => Ok(KeyframeProperty::CropWidth),
        "crop_height" => Ok(KeyframeProperty::CropHeight),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid keyframe property '{other}'"
        ))),
    }
}

fn parse_timeline_blend_mode(key: &str) -> Result<TimelineBlendMode, AgentBridgeError> {
    const ALLOWED: &[&str] = &[
        "normal", "screen", "add", "multiply", "overlay", "darken", "lighten",
    ];
    let normalized = key.trim().to_ascii_lowercase();
    TimelineBlendMode::parse_key(&normalized).map_err(|_| {
        let suggestions = suggest_candidates(&normalized, ALLOWED, 3);
        let did_you_mean = if suggestions.is_empty() {
            String::new()
        } else {
            format!("; did you mean: {}?", suggestions.join(", "))
        };
        AgentBridgeError::InvalidRequest(format!(
            "Invalid blend_mode '{key}'{did_you_mean} (expected one of: [{}])",
            ALLOWED.join(", ")
        ))
    })
}

fn parse_opt_bezier_array(
    map: &Map<String, Value>,
    key: &str,
) -> Result<Option<[f64; 4]>, AgentBridgeError> {
    let Some(arr) = opt_array(map, key)? else {
        return Ok(None);
    };
    if arr.len() != 4 {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "parameter '{key}' must be an array of 4 numbers [x1, y1, x2, y2], got {} element(s)",
            arr.len()
        )));
    }
    let mut pts = [0.0_f64; 4];
    for (idx, item) in arr.iter().enumerate() {
        let num = item.as_f64().filter(|v| v.is_finite()).ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!(
                "parameter '{key}[{idx}]' must be a finite number, got {} {item}",
                json_type_name(item)
            ))
        })?;
        pts[idx] = num;
    }
    validate_cubic_bezier_points(pts[0], pts[1], pts[2], pts[3])?;
    Ok(Some(pts))
}

fn validate_cubic_bezier_points(
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
) -> Result<EasingKind, AgentBridgeError> {
    if !(0.0..=1.0).contains(&x1) {
        return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
            "bezier.x1",
            x1,
            0.0,
            1.0,
            None,
        )));
    }
    if !(0.0..=1.0).contains(&x2) {
        return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
            "bezier.x2",
            x2,
            0.0,
            1.0,
            None,
        )));
    }
    if !(-2.5..=3.5).contains(&y1) {
        return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
            "bezier.y1",
            y1,
            -2.5,
            3.5,
            None,
        )));
    }
    if !(-2.5..=3.5).contains(&y2) {
        return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
            "bezier.y2",
            y2,
            -2.5,
            3.5,
            None,
        )));
    }
    Ok(EasingKind::CubicBezier { x1, y1, x2, y2 })
}

fn parse_cubic_bezier_object(
    obj: &Map<String, Value>,
    context: &str,
) -> Result<EasingKind, AgentBridgeError> {
    validate_object_keys(context, obj, &["x1", "x2", "y1", "y2"])?;
    let x1 = required_f64(obj, "x1")?;
    let y1 = required_f64(obj, "y1")?;
    let x2 = required_f64(obj, "x2")?;
    let y2 = required_f64(obj, "y2")?;
    validate_cubic_bezier_points(x1, y1, x2, y2)
}

fn parse_opt_keyframe_easing(
    map: &Map<String, Value>,
) -> Result<Option<EasingKind>, AgentBridgeError> {
    const ALLOWED_EASINGS: &[&str] = &[
        "linear",
        "ease_in",
        "ease_out",
        "ease_in_out",
        "cubic_bezier",
    ];
    let bezier = parse_opt_bezier_array(map, "bezier")?;
    match map.get("easing") {
        None | Some(Value::Null) => {
            Ok(bezier.map(|[x1, y1, x2, y2]| EasingKind::CubicBezier { x1, y1, x2, y2 }))
        }
        Some(Value::String(key)) => {
            let trimmed = key.trim();
            if trimmed == "cubic_bezier" {
                let [x1, y1, x2, y2] = bezier.ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(
                        "easing 'cubic_bezier' requires parameter 'bezier' as [x1, y1, x2, y2]"
                            .to_string(),
                    )
                })?;
                Ok(Some(EasingKind::CubicBezier { x1, y1, x2, y2 }))
            } else {
                if bezier.is_some() {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "parameter 'bezier' is only valid when 'easing' is 'cubic_bezier' (or omitted), got easing='{trimmed}'"
                    )));
                }
                match trimmed {
                    "linear" => Ok(Some(EasingKind::Linear)),
                    "ease_in" => Ok(Some(EasingKind::EaseIn)),
                    "ease_out" => Ok(Some(EasingKind::EaseOut)),
                    "ease_in_out" => Ok(Some(EasingKind::EaseInOut)),
                    other => {
                        let suggestions = suggest_candidates(other, ALLOWED_EASINGS, 3);
                        let did_you_mean = if suggestions.is_empty() {
                            String::new()
                        } else {
                            format!("; did you mean: {}?", suggestions.join(", "))
                        };
                        Err(AgentBridgeError::InvalidRequest(format!(
                            "Invalid easing kind '{other}'{did_you_mean} (expected one of: [{}])",
                            ALLOWED_EASINGS.join(", ")
                        )))
                    }
                }
            }
        }
        Some(Value::Object(obj)) => {
            if bezier.is_some() {
                return Err(AgentBridgeError::InvalidRequest(
                    "Do not pass both structured object 'easing' and separate 'bezier' array"
                        .to_string(),
                ));
            }
            if let Some(inner) = obj.get("cubic_bezier") {
                validate_object_keys("parameter 'easing'", obj, &["cubic_bezier"])?;
                let inner_obj = inner.as_object().ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "parameter 'easing.cubic_bezier' must be an object with x1, y1, x2, y2, got {} {inner}",
                        json_type_name(inner)
                    ))
                })?;
                return parse_cubic_bezier_object(inner_obj, "parameter 'easing.cubic_bezier'")
                    .map(Some);
            }
            if obj.contains_key("kind") || obj.contains_key("type") {
                validate_object_keys(
                    "parameter 'easing'",
                    obj,
                    &["bezier", "kind", "type", "x1", "x2", "y1", "y2"],
                )?;
                let kind_val =
                    opt_str(obj, "kind")?
                        .or(opt_str(obj, "type")?)
                        .ok_or_else(|| {
                            AgentBridgeError::InvalidRequest(
                                "parameter 'easing' object requires 'kind' or 'type'".to_string(),
                            )
                        })?;
                if kind_val != "cubic_bezier" {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "parameter 'easing' object only supports 'cubic_bezier', got '{kind_val}'"
                    )));
                }
                if let Some([x1, y1, x2, y2]) = parse_opt_bezier_array(obj, "bezier")? {
                    return Ok(Some(EasingKind::CubicBezier { x1, y1, x2, y2 }));
                }
                let x1 = required_f64(obj, "x1")?;
                let y1 = required_f64(obj, "y1")?;
                let x2 = required_f64(obj, "x2")?;
                let y2 = required_f64(obj, "y2")?;
                return validate_cubic_bezier_points(x1, y1, x2, y2).map(Some);
            }
            parse_cubic_bezier_object(obj, "parameter 'easing'").map(Some)
        }
        Some(other) => Err(AgentBridgeError::InvalidRequest(format!(
            "parameter 'easing' must be a string or cubic_bezier object, got {} {other}",
            json_type_name(other)
        ))),
    }
}

fn parse_effect_kind(key: &str) -> Result<EffectKind, AgentBridgeError> {
    match key {
        "gaussian_blur" => Ok(EffectKind::GaussianBlur),
        "glow" => Ok(EffectKind::Glow),
        "drop_shadow" => Ok(EffectKind::DropShadow),
        "border" => Ok(EffectKind::Border),
        "vignette" => Ok(EffectKind::Vignette),
        "speed" => Ok(EffectKind::Speed),
        "chroma_key" => Ok(EffectKind::ChromaKey),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid effect kind '{other}'"
        ))),
    }
}

fn merge_subtitle_style(
    base: &SubtitleStyle,
    patch: &Map<String, Value>,
) -> Result<SubtitleStyle, AgentBridgeError> {
    validate_object_keys(
        "parameter 'style'",
        patch,
        &[
            "animation",
            "background_hex",
            "background_opacity",
            "color_hex",
            "font_family",
            "font_size",
            "font_weight",
            "letter_spacing",
            "offset_x",
            "offset_y",
            "outline_color_hex",
            "outline_width",
            "position",
        ],
    )?;
    let position = match opt_str(patch, "position")? {
        Some("top") => SubtitlePosition::Top,
        Some("center") => SubtitlePosition::Center,
        Some("bottom") => SubtitlePosition::Bottom,
        Some(other) => {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "Invalid subtitle position '{other}'"
            )));
        }
        None => base.position,
    };
    let animation = match opt_str(patch, "animation")? {
        Some("none") => SubtitleAnimation::None,
        Some("fade") => SubtitleAnimation::Fade,
        Some("slide_up") => SubtitleAnimation::SlideUp,
        Some("pop") => SubtitleAnimation::Pop,
        Some(other) => {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "Invalid subtitle animation '{other}'"
            )));
        }
        None => base.animation,
    };
    let font_weight = match opt_u32(patch, "font_weight")? {
        Some(raw) => u16::try_from(raw).map_err(|_| {
            AgentBridgeError::InvalidRequest(format!("Invalid subtitle font_weight '{raw}'"))
        })?,
        None => base.font_weight,
    };
    Ok(SubtitleStyle {
        font_family: opt_str(patch, "font_family")?
            .unwrap_or(&base.font_family)
            .to_string(),
        font_size: opt_u32(patch, "font_size")?.unwrap_or(base.font_size),
        font_weight,
        color_hex: opt_str(patch, "color_hex")?
            .unwrap_or(&base.color_hex)
            .to_string(),
        outline_color_hex: opt_str(patch, "outline_color_hex")?
            .unwrap_or(&base.outline_color_hex)
            .to_string(),
        outline_width: opt_f64(patch, "outline_width")?.unwrap_or(base.outline_width),
        background_hex: opt_str(patch, "background_hex")?
            .unwrap_or(&base.background_hex)
            .to_string(),
        background_opacity: opt_f64(patch, "background_opacity")?
            .unwrap_or(base.background_opacity),
        position,
        offset_x: opt_f64(patch, "offset_x")?.unwrap_or(base.offset_x),
        offset_y: opt_f64(patch, "offset_y")?.unwrap_or(base.offset_y),
        letter_spacing: opt_f64(patch, "letter_spacing")?.unwrap_or(base.letter_spacing),
        animation,
    })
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

fn parse_levels_channel(
    val: &Value,
    channel_name: &str,
) -> Result<LevelsChannel, AgentBridgeError> {
    let context = format!("parameter 'levels.{channel_name}'");
    let obj = val.as_object().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "{context} must be a JSON object, got {} {val}",
            json_type_name(val)
        ))
    })?;
    validate_object_keys(
        &context,
        obj,
        &[
            "gamma",
            "in_black",
            "in_white",
            "inputBlack",
            "inputWhite",
            "input_black",
            "input_white",
            "out_black",
            "out_white",
            "outputBlack",
            "outputWhite",
            "output_black",
            "output_white",
        ],
    )?;
    let pick_f64 = |keys: &[&str], default: f64| -> Result<f64, AgentBridgeError> {
        for &key in keys {
            if let Some(v) = obj.get(key) {
                if v.is_null() {
                    continue;
                }
                return v.as_f64().filter(|n| n.is_finite()).ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "parameter 'levels.{channel_name}.{key}' must be a number, got {} {v}",
                        json_type_name(v)
                    ))
                });
            }
        }
        Ok(default)
    };
    let defaults = LevelsChannel::default();
    let ch = LevelsChannel {
        in_black: pick_f64(
            &["in_black", "input_black", "inputBlack"],
            defaults.in_black,
        )?,
        gamma: pick_f64(&["gamma"], defaults.gamma)?,
        in_white: pick_f64(
            &["in_white", "input_white", "inputWhite"],
            defaults.in_white,
        )?,
        out_black: pick_f64(
            &["out_black", "output_black", "outputBlack"],
            defaults.out_black,
        )?,
        out_white: pick_f64(
            &["out_white", "output_white", "outputWhite"],
            defaults.out_white,
        )?,
    };
    ch.validate(channel_name)
        .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
    Ok(ch)
}

fn parse_levels_adjustment(val: &Value) -> Result<LevelsAdjustment, AgentBridgeError> {
    let obj = val.as_object().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "parameter 'levels' must be a JSON object, got {} {val}",
            json_type_name(val)
        ))
    })?;
    validate_object_keys("parameter 'levels'", obj, &["b", "g", "r", "rgb"])?;
    let parse_opt = |key: &str| -> Result<LevelsChannel, AgentBridgeError> {
        match obj.get(key) {
            None | Some(Value::Null) => Ok(LevelsChannel::default()),
            Some(v) => parse_levels_channel(v, key),
        }
    };
    let levels = LevelsAdjustment {
        rgb: parse_opt("rgb")?,
        r: parse_opt("r")?,
        g: parse_opt("g")?,
        b: parse_opt("b")?,
    };
    levels
        .validate()
        .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
    Ok(levels)
}

fn parse_hsl_band(val: &Value, band_name: &str) -> Result<HslBandAdjustment, AgentBridgeError> {
    let context = format!("parameter 'hsl.{band_name}'");
    let obj = val.as_object().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "{context} must be a JSON object, got {} {val}",
            json_type_name(val)
        ))
    })?;
    validate_object_keys(
        &context,
        obj,
        &["hue", "hueDeg", "hue_deg", "lightness", "saturation"],
    )?;
    let pick_f64 = |keys: &[&str]| -> Result<f64, AgentBridgeError> {
        for &key in keys {
            if let Some(v) = obj.get(key) {
                if v.is_null() {
                    continue;
                }
                return v.as_f64().filter(|n| n.is_finite()).ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "parameter 'hsl.{band_name}.{key}' must be a number, got {} {v}",
                        json_type_name(v)
                    ))
                });
            }
        }
        Ok(0.0)
    };
    let band = HslBandAdjustment {
        hue: pick_f64(&["hue", "hue_deg", "hueDeg"])?,
        saturation: pick_f64(&["saturation"])?,
        lightness: pick_f64(&["lightness"])?,
    };
    band.validate(band_name)
        .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
    Ok(band)
}

fn parse_hsl_adjustment(val: &Value) -> Result<HslAdjustment, AgentBridgeError> {
    let obj = val.as_object().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "parameter 'hsl' must be a JSON object, got {} {val}",
            json_type_name(val)
        ))
    })?;
    validate_object_keys(
        "parameter 'hsl'",
        obj,
        &[
            "aqua", "blue", "green", "magenta", "master", "orange", "purple", "red", "yellow",
        ],
    )?;
    let parse_opt = |key: &str| -> Result<HslBandAdjustment, AgentBridgeError> {
        match obj.get(key) {
            None | Some(Value::Null) => Ok(HslBandAdjustment::default()),
            Some(v) => parse_hsl_band(v, key),
        }
    };
    let hsl = HslAdjustment {
        master: parse_opt("master")?,
        red: parse_opt("red")?,
        orange: parse_opt("orange")?,
        yellow: parse_opt("yellow")?,
        green: parse_opt("green")?,
        aqua: parse_opt("aqua")?,
        blue: parse_opt("blue")?,
        purple: parse_opt("purple")?,
        magenta: parse_opt("magenta")?,
    };
    hsl.validate()
        .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
    Ok(hsl)
}

fn merge_color_adjustment(
    base: &ColorAdjustment,
    patch: &Map<String, Value>,
    validate_keys: bool,
) -> Result<ColorAdjustment, AgentBridgeError> {
    if validate_keys {
        validate_object_keys(
            "parameter 'adjustment'",
            patch,
            &[
                "contrast",
                "exposure",
                "highlights",
                "hsl",
                "levels",
                "saturation",
                "shadows",
                "sharpness",
                "temperature",
                "tint",
                "vignette",
            ],
        )?;
    }
    let levels = match patch.get("levels") {
        Some(Value::Null) => None,
        Some(val) => Some(parse_levels_adjustment(val)?),
        None => base.levels,
    };
    let hsl = match patch.get("hsl") {
        Some(Value::Null) => None,
        Some(val) => Some(parse_hsl_adjustment(val)?),
        None => base.hsl,
    };
    Ok(ColorAdjustment {
        exposure: opt_f64(patch, "exposure")?.unwrap_or(base.exposure),
        contrast: opt_f64(patch, "contrast")?.unwrap_or(base.contrast),
        highlights: opt_f64(patch, "highlights")?.unwrap_or(base.highlights),
        shadows: opt_f64(patch, "shadows")?.unwrap_or(base.shadows),
        saturation: opt_f64(patch, "saturation")?.unwrap_or(base.saturation),
        temperature: opt_f64(patch, "temperature")?.unwrap_or(base.temperature),
        tint: opt_f64(patch, "tint")?.unwrap_or(base.tint),
        sharpness: opt_f64(patch, "sharpness")?.unwrap_or(base.sharpness),
        vignette: opt_f64(patch, "vignette")?.unwrap_or(base.vignette),
        levels,
        hsl,
    })
}

fn merge_clip_transform(
    base: &ClipTransform,
    patch: &Map<String, Value>,
    validate_keys: bool,
) -> Result<ClipTransform, AgentBridgeError> {
    if validate_keys {
        validate_object_keys(
            "parameter 'transform'",
            patch,
            &[
                "crop_height",
                "crop_width",
                "crop_x",
                "crop_y",
                "opacity",
                "pan_x",
                "pan_y",
                "rotation_deg",
                "zoom",
            ],
        )?;
    }
    Ok(ClipTransform {
        crop_x: opt_f64(patch, "crop_x")?.unwrap_or(base.crop_x),
        crop_y: opt_f64(patch, "crop_y")?.unwrap_or(base.crop_y),
        crop_width: opt_f64(patch, "crop_width")?.unwrap_or(base.crop_width),
        crop_height: opt_f64(patch, "crop_height")?.unwrap_or(base.crop_height),
        zoom: opt_f64(patch, "zoom")?.unwrap_or(base.zoom),
        pan_x: opt_f64(patch, "pan_x")?.unwrap_or(base.pan_x),
        pan_y: opt_f64(patch, "pan_y")?.unwrap_or(base.pan_y),
        rotation_deg: opt_f64(patch, "rotation_deg")?.unwrap_or(base.rotation_deg),
        opacity: opt_f64(patch, "opacity")?.unwrap_or(base.opacity),
    })
}

fn merge_clip_adjustment(
    base: &ClipColorAdjustment,
    patch: &Map<String, Value>,
    validate_keys: bool,
) -> Result<ClipColorAdjustment, AgentBridgeError> {
    if validate_keys {
        validate_object_keys(
            "parameter 'adjustment'",
            patch,
            &[
                "contrast",
                "exposure",
                "highlights",
                "saturation",
                "shadows",
                "temperature",
                "tint",
            ],
        )?;
    }
    Ok(ClipColorAdjustment {
        exposure: opt_f64(patch, "exposure")?.unwrap_or(base.exposure),
        contrast: opt_f64(patch, "contrast")?.unwrap_or(base.contrast),
        highlights: opt_f64(patch, "highlights")?.unwrap_or(base.highlights),
        shadows: opt_f64(patch, "shadows")?.unwrap_or(base.shadows),
        saturation: opt_f64(patch, "saturation")?.unwrap_or(base.saturation),
        temperature: opt_f64(patch, "temperature")?.unwrap_or(base.temperature),
        tint: opt_f64(patch, "tint")?.unwrap_or(base.tint),
    })
}

fn parse_preset_category(key: &str) -> Result<PresetCategory, AgentBridgeError> {
    match key.trim().to_ascii_lowercase().as_str() {
        "transition" => Ok(PresetCategory::Transition),
        "animation" => Ok(PresetCategory::Animation),
        "effect" => Ok(PresetCategory::Effect),
        "color_grade" => Ok(PresetCategory::ColorGrade),
        "crop_mask" => Ok(PresetCategory::CropMask),
        "subtitle_style" => Ok(PresetCategory::SubtitleStyle),
        "audio_mix" => Ok(PresetCategory::AudioMix),
        "macro" => Ok(PresetCategory::Macro),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid preset category '{other}'"
        ))),
    }
}

fn parse_bezier_curve(value: &Value) -> Result<CubicBezierCurve, AgentBridgeError> {
    if let Some(name) = value.as_str() {
        return CubicBezierCurve::from_named(name).ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("Unknown named Bezier curve '{name}'"))
        });
    }
    serde_json::from_value(value.clone())
        .map_err(|err| AgentBridgeError::InvalidRequest(format!("Invalid curve object: {err}")))
}

fn parse_preset_param_value(value: &Value) -> Result<PresetParamValue, AgentBridgeError> {
    if let Some(num) = value.as_f64() {
        return Ok(PresetParamValue::Number { value: num });
    }
    if let Some(flag) = value.as_bool() {
        return Ok(PresetParamValue::Bool { value: flag });
    }
    if let Some(text) = value.as_str() {
        if text.starts_with('#') && (text.len() == 7 || text.len() == 9) {
            return Ok(PresetParamValue::ColorHex {
                value: text.to_string(),
            });
        }
        return Ok(PresetParamValue::Text {
            value: text.to_string(),
        });
    }
    serde_json::from_value(value.clone()).map_err(|err| {
        AgentBridgeError::InvalidRequest(format!("Invalid preset parameter value: {err}"))
    })
}

fn parse_preset_params_map(
    value: Option<&Value>,
) -> Result<BTreeMap<String, PresetParamValue>, AgentBridgeError> {
    let Some(val) = value else {
        return Ok(BTreeMap::new());
    };
    if val.is_null() {
        return Ok(BTreeMap::new());
    }
    let obj = val.as_object().ok_or_else(|| {
        AgentBridgeError::InvalidRequest("Preset parameters must be a JSON object".to_string())
    })?;
    let mut out = BTreeMap::new();
    for (k, v) in obj {
        out.insert(k.clone(), parse_preset_param_value(v)?);
    }
    Ok(out)
}

fn parse_preset_color_template(
    val: &Value,
    field: &str,
) -> Result<PresetColorTemplate, AgentBridgeError> {
    let obj = val.as_object().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "parameter '{field}' must be a JSON object, got {} {val}",
            json_type_name(val)
        ))
    })?;
    validate_object_keys(
        &format!("parameter '{field}'"),
        obj,
        &[
            "contrast",
            "exposure",
            "highlights",
            "saturation",
            "shadows",
            "temperature",
            "tint",
        ],
    )?;
    serde_json::from_value(val.clone())
        .map_err(|err| AgentBridgeError::InvalidRequest(format!("Invalid {field}: {err}")))
}

fn parse_preset_tuning_overrides(
    map: &Map<String, Value>,
) -> Result<PresetTuningOverrides, AgentBridgeError> {
    let new_category = match opt_str(map, "new_category")? {
        Some(key) => Some(parse_preset_category(key)?),
        None => None,
    };
    let curve = match map.get("curve") {
        Some(val) if !val.is_null() => Some(parse_bezier_curve(val)?),
        _ => None,
    };
    let keyframes_override: Option<Vec<PresetKeyframeTemplate>> =
        match map.get("keyframes_override") {
            Some(val) if !val.is_null() => {
                Some(serde_json::from_value(val.clone()).map_err(|err| {
                    AgentBridgeError::InvalidRequest(format!("Invalid keyframes_override: {err}"))
                })?)
            }
            _ => None,
        };
    let effects_override: Option<Vec<PresetEffectTemplate>> = match map.get("effects_override") {
        Some(val) if !val.is_null() => {
            Some(serde_json::from_value(val.clone()).map_err(|err| {
                AgentBridgeError::InvalidRequest(format!("Invalid effects_override: {err}"))
            })?)
        }
        _ => None,
    };
    let append_effects: Vec<PresetEffectTemplate> = match map.get("append_effects") {
        Some(val) if !val.is_null() => serde_json::from_value(val.clone()).map_err(|err| {
            AgentBridgeError::InvalidRequest(format!("Invalid append_effects: {err}"))
        })?,
        _ => Vec::new(),
    };
    let color_grade_override: Option<PresetColorTemplate> = match map.get("color_grade_override") {
        Some(val) if !val.is_null() => {
            Some(parse_preset_color_template(val, "color_grade_override")?)
        }
        _ => None,
    };
    let crop_mask_override: Option<PresetMaskTemplate> = match map.get("crop_mask_override") {
        Some(val) if !val.is_null() => {
            Some(serde_json::from_value(val.clone()).map_err(|err| {
                AgentBridgeError::InvalidRequest(format!("Invalid crop_mask_override: {err}"))
            })?)
        }
        _ => None,
    };
    let subtitle_style_override: Option<PresetSubtitleTemplate> = match map
        .get("subtitle_style_override")
    {
        Some(val) if !val.is_null() => {
            Some(serde_json::from_value(val.clone()).map_err(|err| {
                AgentBridgeError::InvalidRequest(format!("Invalid subtitle_style_override: {err}"))
            })?)
        }
        _ => None,
    };

    Ok(PresetTuningOverrides {
        new_id: opt_str(map, "new_id")?.map(str::to_string),
        new_name: opt_str(map, "new_name")?.map(str::to_string),
        new_description: opt_str(map, "new_description")?.map(str::to_string),
        new_category,
        extra_tags: opt_string_vec(map, "extra_tags")?,
        duration_ms: opt_u32(map, "duration_ms")?,
        curve,
        parameter_overrides: parse_preset_params_map(map.get("parameter_overrides"))?,
        keyframes_override,
        effects_override,
        append_effects,
        color_grade_override,
        crop_mask_override,
        subtitle_style_override,
    })
}

fn parse_custom_macro_input(
    map: &Map<String, Value>,
) -> Result<CustomMacroInput, AgentBridgeError> {
    let category = match opt_str(map, "category")? {
        Some(key) => Some(parse_preset_category(key)?),
        None => None,
    };
    let curve = match map.get("curve") {
        Some(val) if !val.is_null() => Some(parse_bezier_curve(val)?),
        _ => None,
    };
    let keyframes: Vec<PresetKeyframeTemplate> = match map.get("keyframes") {
        Some(val) if !val.is_null() => serde_json::from_value(val.clone())
            .map_err(|err| AgentBridgeError::InvalidRequest(format!("Invalid keyframes: {err}")))?,
        _ => Vec::new(),
    };
    let effects: Vec<PresetEffectTemplate> = match map.get("effects") {
        Some(val) if !val.is_null() => serde_json::from_value(val.clone())
            .map_err(|err| AgentBridgeError::InvalidRequest(format!("Invalid effects: {err}")))?,
        _ => Vec::new(),
    };
    let color_grade: Option<PresetColorTemplate> = match map.get("color_grade") {
        Some(val) if !val.is_null() => Some(parse_preset_color_template(val, "color_grade")?),
        _ => None,
    };
    let crop_mask: Option<PresetMaskTemplate> = match map.get("crop_mask") {
        Some(val) if !val.is_null() => {
            Some(serde_json::from_value(val.clone()).map_err(|err| {
                AgentBridgeError::InvalidRequest(format!("Invalid crop_mask: {err}"))
            })?)
        }
        _ => None,
    };
    let subtitle_style: Option<PresetSubtitleTemplate> = match map.get("subtitle_style") {
        Some(val) if !val.is_null() => {
            Some(serde_json::from_value(val.clone()).map_err(|err| {
                AgentBridgeError::InvalidRequest(format!("Invalid subtitle_style: {err}"))
            })?)
        }
        _ => None,
    };

    Ok(CustomMacroInput {
        id: required_str(map, "id")?.to_string(),
        name: required_str(map, "name")?.to_string(),
        description: opt_str(map, "description")?.unwrap_or_default().to_string(),
        category,
        tags: opt_string_vec(map, "tags")?,
        duration_ms: opt_u32(map, "duration_ms")?,
        curve,
        parameters: parse_preset_params_map(map.get("parameters"))?,
        keyframes,
        effects,
        color_grade,
        crop_mask,
        subtitle_style,
    })
}

fn parse_curve_points(
    value: &Value,
    channel: &str,
) -> Result<Vec<CurveControlPoint>, AgentBridgeError> {
    let arr = value.as_array().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "Tone curve channel '{channel}' must be an array of points"
        ))
    })?;
    let mut points = Vec::with_capacity(arr.len());
    for (idx, entry) in arr.iter().enumerate() {
        if let Some(obj) = entry.as_object() {
            validate_object_keys(&format!("tone curve '{channel}[{idx}]'"), obj, &["x", "y"])?;
            points.push(CurveControlPoint {
                x: required_f64(obj, "x")?,
                y: required_f64(obj, "y")?,
            });
        } else if let Some(pair) = entry.as_array() {
            if pair.len() != 2 {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "Tone curve '{channel}' tuple point must have 2 elements"
                )));
            }
            let x = pair[0].as_f64().filter(|n| n.is_finite()).ok_or_else(|| {
                AgentBridgeError::InvalidRequest(format!(
                    "Tone curve '{channel}' point x must be a number"
                ))
            })?;
            let y = pair[1].as_f64().filter(|n| n.is_finite()).ok_or_else(|| {
                AgentBridgeError::InvalidRequest(format!(
                    "Tone curve '{channel}' point y must be a number"
                ))
            })?;
            points.push(CurveControlPoint { x, y });
        } else {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "Tone curve '{channel}' point must be {{x, y}} or [x, y]"
            )));
        }
    }
    Ok(points)
}

fn merge_color_wheel_offset(
    base: &ColorWheelOffset,
    patch: &Map<String, Value>,
    wheel_name: &str,
) -> Result<ColorWheelOffset, AgentBridgeError> {
    validate_object_keys(
        &format!("parameter '{wheel_name}'"),
        patch,
        &["b", "g", "luma", "r"],
    )?;
    Ok(ColorWheelOffset {
        r: opt_f64(patch, "r")?.unwrap_or(base.r),
        g: opt_f64(patch, "g")?.unwrap_or(base.g),
        b: opt_f64(patch, "b")?.unwrap_or(base.b),
        luma: opt_f64(patch, "luma")?.unwrap_or(base.luma),
    })
}

fn parse_transition_style(key: &str) -> Result<TransitionStyle, AgentBridgeError> {
    match key.trim().to_ascii_lowercase().as_str() {
        "cross_dissolve" => Ok(TransitionStyle::CrossDissolve),
        "dip_black" => Ok(TransitionStyle::DipBlack),
        "white_flash" => Ok(TransitionStyle::WhiteFlash),
        "whip_zoom_in" => Ok(TransitionStyle::WhipZoomIn),
        "whip_zoom_out" => Ok(TransitionStyle::WhipZoomOut),
        "spin" => Ok(TransitionStyle::Spin),
        "blur_dissolve" => Ok(TransitionStyle::BlurDissolve),
        "light_leak" => Ok(TransitionStyle::LightLeak),
        "glitch_rgb" => Ok(TransitionStyle::GlitchRgb),
        "film_burn" => Ok(TransitionStyle::FilmBurn),
        "angled_wipe" => Ok(TransitionStyle::AngledWipe),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid transition style '{other}'"
        ))),
    }
}

fn parse_marker_kind(key: &str) -> Result<TimelineMarkerKind, AgentBridgeError> {
    match key.trim().to_ascii_lowercase().as_str() {
        "manual" => Ok(TimelineMarkerKind::Manual),
        "beat" => Ok(TimelineMarkerKind::Beat),
        "section" => Ok(TimelineMarkerKind::Section),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid timeline marker kind '{other}'"
        ))),
    }
}

fn parse_speed_ramp_segments(value: &Value) -> Result<Vec<SpeedRampSegment>, AgentBridgeError> {
    let arr = value.as_array().ok_or_else(|| {
        AgentBridgeError::InvalidRequest("Speed ramp 'segments' must be an array".to_string())
    })?;
    let mut out = Vec::with_capacity(arr.len());
    for (idx, entry) in arr.iter().enumerate() {
        let obj = entry.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest(
                "Each speed ramp segment must be a JSON object".to_string(),
            )
        })?;
        validate_object_keys(
            &format!("parameter 'segments[{idx}]'"),
            obj,
            &["end_ms", "speed", "start_ms"],
        )?;
        out.push(SpeedRampSegment::new(
            required_u32(obj, "start_ms")?,
            required_u32(obj, "end_ms")?,
            required_f64(obj, "speed")?,
        ));
    }
    Ok(out)
}

fn parse_speed_keyframes(value: &Value) -> Result<Vec<SpeedKeyframe>, AgentBridgeError> {
    let arr = value.as_array().ok_or_else(|| {
        AgentBridgeError::InvalidRequest("Speed ramp 'keyframes' must be an array".to_string())
    })?;
    let mut out = Vec::with_capacity(arr.len());
    for (idx, entry) in arr.iter().enumerate() {
        let obj = entry.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest(
                "Each speed keyframe must be a JSON object".to_string(),
            )
        })?;
        validate_object_keys(
            &format!("parameter 'keyframes[{idx}]'"),
            obj,
            &["speed", "time_ms"],
        )?;
        out.push(SpeedKeyframe {
            time_ms: required_u32(obj, "time_ms")?,
            speed: required_f64(obj, "speed")?,
        });
    }
    Ok(out)
}

fn parse_brush_points(value: &Value) -> Result<Vec<(f64, f64)>, AgentBridgeError> {
    let arr = value.as_array().ok_or_else(|| {
        AgentBridgeError::InvalidRequest("Brush stroke 'points' must be an array".to_string())
    })?;
    let mut out = Vec::with_capacity(arr.len());
    for (idx, entry) in arr.iter().enumerate() {
        if let Some(obj) = entry.as_object() {
            validate_object_keys(&format!("parameter 'points[{idx}]'"), obj, &["x", "y"])?;
            out.push((required_f64(obj, "x")?, required_f64(obj, "y")?));
        } else if let Some(pair) = entry.as_array() {
            if pair.len() != 2 {
                return Err(AgentBridgeError::InvalidRequest(
                    "Brush point tuple must have 2 numbers [x, y]".to_string(),
                ));
            }
            let x = pair[0].as_f64().filter(|n| n.is_finite()).ok_or_else(|| {
                AgentBridgeError::InvalidRequest("Brush point x must be a number".to_string())
            })?;
            let y = pair[1].as_f64().filter(|n| n.is_finite()).ok_or_else(|| {
                AgentBridgeError::InvalidRequest("Brush point y must be a number".to_string())
            })?;
            out.push((x, y));
        } else {
            return Err(AgentBridgeError::InvalidRequest(
                "Brush point must be {x, y} or [x, y]".to_string(),
            ));
        }
    }
    Ok(out)
}

/// 素材ごと持ち運べるプロジェクト（Issue #59）: 見つからない素材の一覧・まとめ・つなぎ直し。
impl ShitateyaMcpExecutor<'_> {
    fn tool_list_missing_assets(&self, project_path: &str) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let missing = self
            .app
            .list_missing_assets(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        Ok(json!({
            "project_path": project_path,
            "missing_count": missing.len(),
            "missing": missing,
        }))
    }

    fn tool_collect_project_assets(&self, project_path: &str) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let report = self
            .app
            .collect_project_assets(&project_id, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (_, _, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut response = json!(report);
        response["project_path"] = json!(saved_path);
        Ok(response)
    }

    fn tool_relink_missing_assets(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let search_dir = opt_str(args, "search_dir")?.map(str::to_string);
        let mut replacements = Vec::new();
        if let Some(arr) = opt_array(args, "replacements")? {
            for (idx, item) in arr.iter().enumerate() {
                let obj = item.as_object().ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "parameter 'replacements[{idx}]' must be a JSON object, got {} {item}",
                        json_type_name(item)
                    ))
                })?;
                validate_object_keys(
                    &format!("parameter 'replacements[{idx}]'"),
                    obj,
                    &["from", "to"],
                )?;
                replacements.push(AssetMove {
                    from: required_str(obj, "from")?.to_string(),
                    to: required_str(obj, "to")?.to_string(),
                });
            }
        }
        let request = AssetRelinkRequest {
            search_dir,
            replacements,
        };
        let project_id = self.ensure_loaded(project_path)?;
        let report = self
            .app
            .relink_missing_assets(&project_id, &request, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (_, _, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut response = json!(report);
        response["project_path"] = json!(saved_path);
        Ok(response)
    }
}

#[cfg(test)]
mod photo_pro_mcp_tests {
    use serde_json::json;
    use shitateya_core::app::ShitateyaApp;

    use super::McpSession;

    #[test]
    fn mcp_photo_pro_layer_transform_effects_and_histogram_scenario() {
        let app = ShitateyaApp::new();
        let session = McpSession::new(&app);
        let project_path = std::env::temp_dir().join(format!(
            "shitateya_mcp_photo_pro_{}.sht",
            std::process::id()
        ));
        let path_str = project_path.to_string_lossy().to_string();

        let call = |id: u32, name: &str, args: serde_json::Value| {
            let req = json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": { "name": name, "arguments": args }
            });
            let resp = session
                .handle_line(&req.to_string())
                .expect("MCP tool responds");
            assert_eq!(
                resp["result"]["isError"], false,
                "tool {name} failed: {resp}"
            );
            resp["result"]["structuredContent"].clone()
        };

        call(
            1,
            "create_project",
            json!({
                "project_path": path_str,
                "name": "MCP Photo Pro",
                "width": 120,
                "height": 80,
                "fps": 30
            }),
        );

        let text_res = call(
            2,
            "add_text_layer",
            json!({
                "project_path": path_str,
                "name": "Headline",
                "text": "HELLO PRO",
                "font_size": 42.0,
                "align": "center"
            }),
        );
        let text_id = text_res["added_layer_id"]
            .as_str()
            .expect("text layer id")
            .to_string();

        let shape_res = call(
            3,
            "add_shape_layer",
            json!({
                "project_path": path_str,
                "name": "Card",
                "kind": "rounded_rect",
                "fill_hex": "#2563eb",
                "corner_radius": 12.0
            }),
        );
        let shape_id = shape_res["added_layer_id"]
            .as_str()
            .expect("shape layer id")
            .to_string();

        call(
            4,
            "set_layer_transform",
            json!({
                "project_path": path_str,
                "layer_id": shape_id,
                "offset_x": 10.0,
                "scale_x": 0.7,
                "scale_y": 0.7,
                "rotation_deg": 15.0
            }),
        );
        call(
            5,
            "add_layer_effect",
            json!({
                "project_path": path_str,
                "layer_id": shape_id,
                "id": "fx_ds",
                "type": "drop_shadow",
                "offset_x": 6.0,
                "offset_y": 8.0,
                "blur_radius": 5.0,
                "color_hex": "#000000",
                "opacity": 0.75
            }),
        );

        let hist_res = call(
            6,
            "get_photo_histogram",
            json!({ "project_path": path_str }),
        );
        assert_eq!(hist_res["histogram"]["pixel_count"], 120 * 80);
        assert_eq!(
            hist_res["histogram"]["r"].as_array().expect("r bins").len(),
            256
        );
        assert_eq!(
            hist_res["histogram"]["luma"]
                .as_array()
                .expect("luma bins")
                .len(),
            256
        );

        let dup_res = call(
            7,
            "duplicate_layer",
            json!({
                "project_path": path_str,
                "layer_id": shape_id
            }),
        );
        let dup_id = dup_res["duplicated_layer_id"]
            .as_str()
            .expect("duplicated layer id")
            .to_string();

        call(
            8,
            "rename_layer",
            json!({
                "project_path": path_str,
                "layer_id": dup_id,
                "new_name": "Card Secondary"
            }),
        );
        call(
            9,
            "remove_layer_effect",
            json!({
                "project_path": path_str,
                "layer_id": dup_id,
                "effect_id": "fx_ds"
            }),
        );
        call(
            10,
            "set_layer_locked",
            json!({
                "project_path": path_str,
                "layer_id": text_id,
                "locked": true
            }),
        );
        let after_remove = call(
            11,
            "remove_layer",
            json!({
                "project_path": path_str,
                "layer_id": dup_id
            }),
        );
        assert_eq!(
            after_remove["project"]["layers"]
                .as_array()
                .expect("layers")
                .len(),
            2
        );

        let _ = std::fs::remove_file(&project_path);
    }

    #[test]
    fn mcp_presets_retouch_audio_mix_recipes_and_batch_edit_full_scenario() {
        let app = ShitateyaApp::with_in_memory_presets();
        let session = McpSession::new(&app);
        let project_path = std::env::temp_dir().join(format!(
            "shitateya_mcp_presets_retouch_batch_{}.sht",
            std::process::id()
        ));
        let export_png = std::env::temp_dir().join(format!(
            "shitateya_mcp_presets_retouch_batch_{}.png",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&project_path);
        let _ = std::fs::remove_file(&export_png);
        let path_str = project_path.to_string_lossy().to_string();
        let png_str = export_png.to_string_lossy().to_string();

        // 1. Verify tools/list exposes 60+ tools
        let listed = session
            .handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#)
            .expect("tools/list responds");
        let tools = listed["result"]["tools"].as_array().expect("tools array");
        assert!(
            tools.len() >= 60,
            "expected at least 60 MCP tools, got {}",
            tools.len()
        );

        let call = |id: u32, name: &str, args: serde_json::Value| {
            let req = json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": { "name": name, "arguments": args }
            });
            let resp = session
                .handle_line(&req.to_string())
                .expect("MCP tool responds");
            assert_eq!(
                resp["result"]["isError"], false,
                "tool {name} failed: {resp}"
            );
            resp["result"]["structuredContent"].clone()
        };

        // 2. get_editing_recipes works directly over live MCP server
        let recipes = call(2, "get_editing_recipes", json!({ "category": "photo" }));
        assert_eq!(recipes["recipe_count"], 1);

        // 3. Preset catalog, tuning, macro save, export/import/delete via live MCP
        let listed_presets = call(3, "list_presets", json!({ "builtin_only": true }));
        assert!(listed_presets["preset_count"].as_u64().unwrap_or(0) >= 35);

        let tuned = call(
            4,
            "tune_preset",
            json!({
                "base_preset_id": "builtin_transition_whip_zoom_in",
                "new_id": "custom_mcp_whip",
                "duration_ms": 340,
                "parameter_overrides": { "zoom_peak": 1.6 }
            }),
        );
        assert_eq!(tuned["preset"]["id"], "custom_mcp_whip");
        assert_eq!(tuned["preset"]["duration_ms"], 340);

        let saved_macro = call(
            5,
            "save_custom_macro",
            json!({
                "id": "macro_mcp_signature",
                "name": "MCP シグネチャ演出",
                "base_preset_ids": ["builtin_transition_whip_zoom_in", "builtin_look_bright_vivid_rescue"],
                "tags": ["mcp", "signature"]
            }),
        );
        assert_eq!(saved_macro["preset"]["id"], "macro_mcp_signature");

        let exported_preset = call(
            6,
            "export_preset_json",
            json!({ "id": "macro_mcp_signature" }),
        );
        let imported_preset = call(
            7,
            "import_preset_json",
            json!({
                "raw_json": exported_preset["json"].as_str().expect("json string"),
                "override_id": "macro_mcp_imported"
            }),
        );
        assert_eq!(imported_preset["preset"]["id"], "macro_mcp_imported");
        call(8, "delete_preset", json!({ "id": "macro_mcp_imported" }));

        // 4. Create project + add layer, then execute batch_edit combining retouching, brush, eyedropper, audio mix, and PNG export
        call(
            9,
            "create_project",
            json!({
                "project_path": path_str,
                "name": "Live MCP Retouch & Mix",
                "width": 100,
                "height": 80,
                "fps": 30,
                "background_hex": "#202020"
            }),
        );
        let added_layer = call(
            10,
            "add_layer",
            json!({
                "project_path": path_str,
                "name": "Canvas",
                "kind": "solid_fill",
                "fill_hex": "#404854"
            }),
        );
        let layer_id = added_layer["added_layer_id"]
            .as_str()
            .expect("added layer id")
            .to_string();

        let batch_result = call(
            11,
            "batch_edit",
            json!({
                "project_path": path_str,
                "steps": [
                    {
                        "label": "Set S-curve",
                        "tool": "set_tone_curve",
                        "arguments": {
                            "rgb": [
                                { "x": 0.0, "y": 0.0 },
                                { "x": 0.5, "y": 0.72 },
                                { "x": 1.0, "y": 1.0 }
                            ]
                        }
                    },
                    {
                        "label": "Set color wheels",
                        "tool": "set_color_wheels",
                        "arguments": {
                            "gain": { "r": 0.15, "g": 0.05, "b": -0.1, "luma": 0.05 }
                        }
                    },
                    {
                        "label": "Set elliptical selection",
                        "tool": "set_selection",
                        "arguments": {
                            "shape": "ellipse",
                            "x": 10.0,
                            "y": 10.0,
                            "width": 60.0,
                            "height": 60.0,
                            "feather_px": 4.0
                        }
                    },
                    {
                        "label": "Paint brush stroke",
                        "tool": "append_layer_brush_stroke",
                        "arguments": {
                            "layer_id": layer_id,
                            "mode": "paint",
                            "color_hex": "#00ff00",
                            "radius_px": 10.0,
                            "hardness": 1.0,
                            "opacity": 1.0,
                            "points": [[30.0, 30.0], [40.0, 30.0]]
                        }
                    },
                    {
                        "label": "Sample painted pixel",
                        "tool": "sample_photo_pixel",
                        "arguments": { "x": 35, "y": 30 }
                    },
                    {
                        "label": "Add BGM clip",
                        "tool": "add_timeline_clip",
                        "arguments": {
                            "track_id": "a_bgm",
                            "id": "clip_live_bgm",
                            "name": "Live BGM",
                            "source_path": "/tmp/bgm.wav",
                            "start_ms": 0,
                            "duration_ms": 5000
                        }
                    },
                    {
                        "label": "Mix track gain & pan",
                        "tool": "set_track_audio_mix",
                        "arguments": { "track_id": "a_bgm", "gain_db": -5.0, "pan": -0.4 }
                    },
                    {
                        "label": "Mix clip gain & fades",
                        "tool": "set_clip_audio_mix",
                        "arguments": {
                            "clip_id": "clip_live_bgm",
                            "audio_gain_db": -2.5,
                            "fade_in_ms": 500,
                            "fade_out_ms": 750
                        }
                    },
                    {
                        "label": "Export final PNG",
                        "tool": "export_image",
                        "arguments": { "output_path": png_str, "format": "png" }
                    }
                ]
            }),
        );
        assert_eq!(batch_result["succeeded_count"], 9);
        assert_eq!(batch_result["failed_count"], 0);
        let sampled = &batch_result["results"][4]["result"];
        assert!(
            sampled["g"].as_u64().unwrap_or(0) > 180,
            "eyedropper at green paint stroke must observe high green channel: {sampled}"
        );
        assert!(export_png.is_file());

        let _ = std::fs::remove_file(&project_path);
        let _ = std::fs::remove_file(&export_png);
    }

    #[test]
    fn mcp_pro_video_ceiling_75_tools_and_beat_detection_scenario() {
        let app = ShitateyaApp::with_in_memory_presets();
        let session = McpSession::new(&app);
        let project_path =
            std::env::temp_dir().join(format!("shitateya_mcp_ceiling_{}.sht", std::process::id()));
        let click_wav = std::env::temp_dir().join(format!(
            "shitateya_mcp_ceiling_120bpm_{}.wav",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&project_path);
        let _ = std::fs::remove_file(&click_wav);
        let path_str = project_path.to_string_lossy().to_string();
        let wav_str = click_wav.to_string_lossy().to_string();

        // Write a 3-second 120 BPM click track WAV
        let sample_rate: u32 = 22_050;
        let num_samples = (sample_rate * 3) as usize;
        let mut pcm: Vec<i16> = vec![0; num_samples];
        for beat_idx in 0..6usize {
            let start = beat_idx * (sample_rate as usize / 2);
            let len = sample_rate as usize / 40;
            for offset in 0..len {
                if start + offset >= num_samples {
                    break;
                }
                let env = 1.0 - (offset as f64 / len as f64);
                let t = offset as f64 / f64::from(sample_rate);
                let s = (2.0 * std::f64::consts::PI * 880.0 * t).sin() * env * 0.92;
                pcm[start + offset] = (s * f64::from(i16::MAX)) as i16;
            }
        }
        let data_bytes = (pcm.len() * 2) as u32;
        let mut wav = Vec::with_capacity(44 + data_bytes as usize);
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&sample_rate.to_le_bytes());
        wav.extend_from_slice(&(sample_rate * 2).to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&data_bytes.to_le_bytes());
        for s in pcm {
            wav.extend_from_slice(&s.to_le_bytes());
        }
        std::fs::write(&click_wav, wav).expect("click wav written");

        // 1. tools/list advertises 75 tools (71+ target)
        let listed = session
            .handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#)
            .expect("tools/list responds");
        let tools = listed["result"]["tools"].as_array().expect("tools array");
        assert!(
            tools.len() >= 75,
            "expected at least 75 MCP tools, got {}",
            tools.len()
        );

        let call = |id: u32, name: &str, args: serde_json::Value| {
            let req = json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": { "name": name, "arguments": args }
            });
            let resp = session
                .handle_line(&req.to_string())
                .expect("MCP tool responds");
            assert_eq!(
                resp["result"]["isError"], false,
                "tool {name} failed: {resp}"
            );
            resp["result"]["structuredContent"].clone()
        };

        call(
            2,
            "create_project",
            json!({
                "project_path": path_str,
                "name": "MCP Pro Video Ceiling",
                "width": 1080,
                "height": 1920,
                "fps": 30
            }),
        );
        call(
            3,
            "add_timeline_clip",
            json!({
                "project_path": path_str,
                "track_id": "v1",
                "id": "v_clip_a",
                "name": "Opener",
                "source_path": "/tmp/a.mp4",
                "duration_ms": 2000
            }),
        );
        call(
            4,
            "add_timeline_clip",
            json!({
                "project_path": path_str,
                "track_id": "v1",
                "id": "v_clip_b",
                "name": "Hero",
                "source_path": "/tmp/b.mp4",
                "duration_ms": 2000
            }),
        );

        // 2. Adjustment clip, J/L cut, speed ramp (keyframes), styled transition, manual marker, snap
        let adj_res = call(
            5,
            "upsert_adjustment_clip",
            json!({
                "project_path": path_str,
                "id": "adj_1",
                "name": "Boundary Flash",
                "start_ms": 1700,
                "duration_ms": 600,
                "zoom": 1.15,
                "flash_intensity": 0.5,
                "flash_color_hex": "#ffffff",
                "transition_style": "white_flash"
            }),
        );
        assert_eq!(
            adj_res["timeline"]["adjustment_clips"]
                .as_array()
                .expect("adj")
                .len(),
            1
        );

        let jl_res = call(
            6,
            "set_audio_split_edit",
            json!({
                "project_path": path_str,
                "clip_id": "v_clip_b",
                "audio_lead_in_ms": 400,
                "audio_trail_out_ms": 250,
                "audio_gain_db": -1.5
            }),
        );
        assert_eq!(
            jl_res["timeline"]["audio_split_edits"]
                .as_array()
                .expect("jl")
                .len(),
            1
        );

        let ramp_res = call(
            7,
            "set_clip_speed_ramp",
            json!({
                "project_path": path_str,
                "clip_id": "v_clip_a",
                "keyframes": [
                    { "time_ms": 0, "speed": 2.5 },
                    { "time_ms": 1000, "speed": 0.4 },
                    { "time_ms": 2000, "speed": 1.0 }
                ],
                "steps_per_span": 2
            }),
        );
        assert_eq!(
            ramp_res["timeline"]["speed_ramps"]
                .as_array()
                .expect("ramps")
                .len(),
            1
        );

        let tr_res = call(
            8,
            "set_styled_transition",
            json!({
                "project_path": path_str,
                "clip_id": "v_clip_b",
                "style": "film_burn",
                "duration_ms": 480,
                "intensity": 0.9,
                "color_hex": "#ff5c1a"
            }),
        );
        assert_eq!(
            tr_res["timeline"]["styled_transitions"][0]["style"],
            "film_burn"
        );

        call(
            9,
            "add_timeline_marker",
            json!({
                "project_path": path_str,
                "id": "m_hook",
                "time_ms": 1500,
                "label": "Hook",
                "color_hex": "#f59e0b",
                "kind": "section"
            }),
        );
        let snap_res = call(
            10,
            "snap_to_nearest_marker",
            json!({
                "project_path": path_str,
                "time_ms": 1520,
                "tolerance_ms": 50
            }),
        );
        assert_eq!(snap_res["snapped_time_ms"], 1500);

        if shitateya_core::features::timeline::adapters::BeatDetectionAdapter::is_ffmpeg_available()
        {
            let beats_res = call(
                11,
                "detect_audio_beats_to_markers",
                json!({
                    "project_path": path_str,
                    "source_path": wav_str,
                    "timeline_offset_ms": 200,
                    "replace_existing_beats": true
                }),
            );
            let bpm = beats_res["estimated_bpm"].as_f64().unwrap_or(0.0);
            assert!(
                (115.0..=125.0).contains(&bpm),
                "expected ~120 BPM, got {bpm}"
            );
            assert!(beats_res["beat_times_ms"].as_array().expect("beats").len() >= 4);
        }

        // 3. Remove operations via batch_edit
        let batch_rm = call(
            12,
            "batch_edit",
            json!({
                "project_path": path_str,
                "steps": [
                    { "tool": "remove_adjustment_clip", "arguments": { "adjustment_id": "adj_1" } },
                    { "tool": "remove_audio_split_edit", "arguments": { "clip_id": "v_clip_b" } },
                    { "tool": "remove_clip_speed_ramp", "arguments": { "clip_id": "v_clip_a" } },
                    { "tool": "remove_styled_transition", "arguments": { "clip_id": "v_clip_b" } },
                    { "tool": "remove_timeline_marker", "arguments": { "marker_id": "m_hook" } }
                ]
            }),
        );
        assert_eq!(batch_rm["succeeded_count"], 5);
        assert_eq!(batch_rm["failed_count"], 0);

        let _ = std::fs::remove_file(&project_path);
        let _ = std::fs::remove_file(&click_wav);
    }

    #[test]
    fn mcp_export_psd_roundtrip_and_cli_apply_preserve_layers() {
        let app = ShitateyaApp::with_in_memory_presets();
        let session = McpSession::new(&app);

        let pid = std::process::id();
        let src_project = std::env::temp_dir().join(format!("shitateya_mcp_psd_src_{pid}.sht"));
        let dst_project = std::env::temp_dir().join(format!("shitateya_mcp_psd_dst_{pid}.sht"));
        let sample_png = std::env::temp_dir().join(format!("shitateya_mcp_psd_layer_{pid}.png"));
        let mcp_psd = std::env::temp_dir().join(format!("shitateya_mcp_export_{pid}.psd"));
        let cli_apply_psd =
            std::env::temp_dir().join(format!("shitateya_cli_apply_export_{pid}.psd"));
        let cli_subcmd_psd =
            std::env::temp_dir().join(format!("shitateya_cli_subcmd_export_{pid}.psd"));

        let src_str = src_project.to_string_lossy().to_string();
        let dst_str = dst_project.to_string_lossy().to_string();
        let png_str = sample_png.to_string_lossy().to_string();
        let mcp_psd_str = mcp_psd.to_string_lossy().to_string();
        let cli_apply_str = cli_apply_psd.to_string_lossy().to_string();
        let cli_subcmd_str = cli_subcmd_psd.to_string_lossy().to_string();

        // 1. tools/list advertises 76+ tools including export_psd
        let listed = session
            .handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#)
            .expect("tools/list responds");
        let tools = listed["result"]["tools"].as_array().expect("tools array");
        assert!(
            tools.len() >= 76,
            "expected at least 76 MCP tools including export_psd, got {}",
            tools.len()
        );
        assert!(
            tools.iter().any(|t| t["name"] == "export_psd"),
            "export_psd tool must be present in MCP tools/list"
        );

        let call = |id: u32, name: &str, args: serde_json::Value| {
            let req = json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": { "name": name, "arguments": args }
            });
            let resp = session
                .handle_line(&req.to_string())
                .expect("MCP tool responds");
            assert_eq!(
                resp["result"]["isError"], false,
                "tool {name} failed: {resp}"
            );
            resp["result"]["structuredContent"].clone()
        };

        // 2. Build a multi-layer project with a real PNG layer + blend mode + hidden layer
        call(
            2,
            "create_project",
            json!({
                "project_path": src_str,
                "name": "PSD MCP Roundtrip",
                "width": 64,
                "height": 48,
                "fps": 30,
                "background_hex": "#224466"
            }),
        );
        call(
            3,
            "export_image",
            json!({
                "project_path": src_str,
                "output_path": png_str,
                "format": "png"
            }),
        );
        assert!(sample_png.is_file());

        call(
            4,
            "add_layer",
            json!({
                "project_path": src_str,
                "name": "背景写真",
                "kind": "image",
                "source_path": png_str
            }),
        );
        let accent = call(
            5,
            "add_layer",
            json!({
                "project_path": src_str,
                "name": "乗算レイヤー",
                "kind": "image",
                "source_path": png_str
            }),
        );
        let accent_id = accent["added_layer_id"].as_str().expect("accent layer id");
        call(
            6,
            "update_layer",
            json!({
                "project_path": src_str,
                "layer_id": accent_id,
                "opacity": 0.75,
                "blend_mode": "multiply"
            }),
        );

        let hidden = call(
            7,
            "add_layer",
            json!({
                "project_path": src_str,
                "name": "非表示下書き",
                "kind": "solid_fill",
                "fill_hex": "#334155"
            }),
        );
        let hidden_id = hidden["added_layer_id"].as_str().expect("hidden layer id");
        call(
            8,
            "update_layer",
            json!({
                "project_path": src_str,
                "layer_id": hidden_id,
                "visible": false,
                "opacity": 0.4,
                "blend_mode": "screen"
            }),
        );

        // 3. Export multi-layer PSD via MCP tool `export_psd`
        let exported = call(
            9,
            "export_psd",
            json!({
                "project_path": src_str,
                "output_path": mcp_psd_str
            }),
        );
        assert_eq!(exported["output_path"], mcp_psd_str);
        assert_eq!(exported["width"], 64);
        assert_eq!(exported["height"], 48);
        assert_eq!(exported["layer_count"], 3);
        assert!(exported["byte_size"].as_u64().unwrap_or(0) > 128);
        assert!(mcp_psd.is_file());

        // 4. Re-import exported .psd into a fresh project via MCP `import_psd` and verify layers
        call(
            10,
            "create_project",
            json!({
                "project_path": dst_str,
                "name": "PSD MCP Reimport",
                "width": 64,
                "height": 48,
                "fps": 30
            }),
        );
        let reimported = call(
            11,
            "import_psd",
            json!({
                "project_path": dst_str,
                "psd_path": mcp_psd_str
            }),
        );
        let layers = reimported["project"]["layers"]
            .as_array()
            .expect("reimported layers");
        assert_eq!(layers.len(), 3);
        assert_eq!(layers[0]["name"], "背景写真");
        assert_eq!(layers[0]["visible"], true);
        assert_eq!(layers[0]["blend_mode"], "normal");

        assert_eq!(layers[1]["name"], "乗算レイヤー");
        assert_eq!(layers[1]["visible"], true);
        assert_eq!(layers[1]["blend_mode"], "multiply");
        let opacity_1 = layers[1]["opacity"].as_f64().unwrap_or(0.0);
        assert!((opacity_1 - 0.75).abs() < 0.01);

        assert_eq!(layers[2]["name"], "非表示下書き");
        assert_eq!(layers[2]["visible"], false);
        assert_eq!(layers[2]["blend_mode"], "screen");
        let opacity_2 = layers[2]["opacity"].as_f64().unwrap_or(0.0);
        assert!((opacity_2 - 0.4).abs() < 0.01);

        // 5. CLI `apply` and `export-psd` subcommand both export valid .psd files
        assert_eq!(
            super::run_cli(&[
                "apply".to_string(),
                src_str.clone(),
                "export_psd".to_string(),
                json!({ "output_path": cli_apply_str }).to_string(),
            ]),
            0
        );
        assert!(cli_apply_psd.is_file());
        assert_eq!(
            super::run_cli(&[
                "export-psd".to_string(),
                src_str.clone(),
                cli_subcmd_str.clone(),
            ]),
            0
        );
        assert!(cli_subcmd_psd.is_file());

        let _ = std::fs::remove_file(&src_project);
        let _ = std::fs::remove_file(&dst_project);
        let _ = std::fs::remove_file(&sample_png);
        let _ = std::fs::remove_file(&mcp_psd);
        let _ = std::fs::remove_file(&cli_apply_psd);
        let _ = std::fs::remove_file(&cli_subcmd_psd);
    }
}

/// 利用者シナリオ: SNS 投稿用の書き出しの仕上げ（docs/system/scenarios/sns-export-finish.md）の
/// MCP `export_video` と CLI `export-video` の入口。書き出したファイルの実測で確かめる。
#[cfg(test)]
mod sns_export_finish_entry_tests {
    use std::path::{Path, PathBuf};
    use std::process::Command;

    use serde_json::{json, Value};
    use shitateya_core::app::ShitateyaApp;
    use shitateya_core::media_binaries::{
        is_media_binary_available, resolve_media_binary, MediaBinary,
    };

    use super::McpSession;

    struct Dir(PathBuf);

    impl Dir {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "shitateya_sns_entry_{label}_{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).expect("temp dir");
            Self(dir)
        }

        fn path(&self, name: &str) -> String {
            self.0.join(name).to_string_lossy().to_string()
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn tools_available() -> bool {
        is_media_binary_available(MediaBinary::Ffmpeg)
            && is_media_binary_available(MediaBinary::Ffprobe)
    }

    fn ffmpeg(args: &[&str]) {
        let status = Command::new(resolve_media_binary(MediaBinary::Ffmpeg).unwrap().path)
            .args(["-y", "-hide_banner", "-loglevel", "error"])
            .args(args)
            .status()
            .expect("ffmpeg runs");
        assert!(status.success(), "ffmpeg {args:?}");
    }

    fn probe(path: &str, selector: &str, key: &str) -> String {
        let out = Command::new(resolve_media_binary(MediaBinary::Ffprobe).unwrap().path)
            .args(["-v", "error", "-select_streams", selector, "-show_entries"])
            .arg(format!("stream={key}"))
            .args(["-of", "default=nw=1:nk=1", path])
            .output()
            .expect("ffprobe runs");
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    /// 書き出したファイルの統合ラウドネス（LUFS）と真のピーク（dBTP）。
    fn loudness(path: &str) -> (f64, f64) {
        let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg");
        let out = Command::new(&ffmpeg.path)
            .args(["-hide_banner", "-nostats", "-i", path])
            .args(["-map", "0:a", "-af", "ebur128=peak=true", "-f", "null", "-"])
            .output()
            .expect("ebur128");
        let text = String::from_utf8_lossy(&out.stderr);
        let summary = &text[text.rfind("Summary:").expect("summary")..];
        let read = |label: &str| -> f64 {
            let rest = &summary[summary.find(label).expect(label) + label.len()..];
            rest.split_whitespace().next().unwrap().parse().unwrap()
        };
        (read("I:"), read("Peak:"))
    }

    fn call(session: &McpSession<'_>, name: &str, args: Value) -> Value {
        let req = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": { "name": name, "arguments": args }
        });
        session.handle_line(&req.to_string()).expect("MCP responds")["result"].clone()
    }

    /// 20fps の試験映像と小さな正弦波を置いた 30fps の縦長の作品を MCP で作る。
    fn build_project(session: &McpSession<'_>, dir: &Dir) -> String {
        let video = dir.path("motion20.mp4");
        ffmpeg(&[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=180x320:rate=20:duration=4",
            "-pix_fmt",
            "yuv420p",
            &video,
        ]);
        let tone = dir.path("tone.wav");
        ffmpeg(&[
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=4",
            "-af",
            "volume=0.05",
            "-ac",
            "2",
            &tone,
        ]);
        let project = dir.path("reel.sht");
        let created = call(
            session,
            "create_project",
            json!({ "project_path": project, "name": "SNS reel", "width": 180, "height": 320, "fps": 30 }),
        );
        assert_eq!(created["isError"], false, "{created}");
        for (track, id, source) in [("v1", "motion", &video), ("a_bgm", "tone", &tone)] {
            let added = call(
                session,
                "add_timeline_clip",
                json!({
                    "project_path": project,
                    "track_id": track,
                    "id": id,
                    "name": id,
                    "source_path": source,
                    "start_ms": 0,
                    "duration_ms": 4000
                }),
            );
            assert_eq!(added["isError"], false, "{added}");
        }
        project
    }

    #[test]
    fn mcp_export_video_rejects_unknown_or_wrongly_typed_settings_without_touching_files() {
        if !tools_available() {
            return;
        }
        let dir = Dir::new("mcp_invalid");
        let app = ShitateyaApp::new();
        let session = McpSession::new(&app);
        let project = build_project(&session, &dir);
        let existing = dir.path("existing.mp4");
        std::fs::write(&existing, b"previous export").unwrap();
        let fresh = dir.path("fresh.mp4");

        let cases = [
            json!({ "quality": "ultra" }),
            json!({ "encoder_preset": "turbo" }),
            json!({ "frame_rate_mode": "smooth" }),
            json!({ "loudness": "broadcast" }),
            json!({ "crf": "18" }),
            json!({ "crf": 3.5 }),
            json!({ "crf": -5 }),
            json!({ "crf": 52 }),
            json!({ "video_bitrate_kbps": 0 }),
            json!({ "loudness_target_lufs": "-14" }),
            json!({ "true_peak_dbtp": 1.0 }),
        ];
        for extra in cases {
            for output in [&existing, &fresh] {
                let mut args = json!({ "project_path": project, "output_path": output });
                args.as_object_mut()
                    .unwrap()
                    .extend(extra.as_object().unwrap().clone());
                let result = call(&session, "export_video", args);
                assert_eq!(
                    result["isError"], true,
                    "{extra} must be rejected: {result}"
                );
                let message = result["content"][0]["text"].as_str().unwrap_or_default();
                assert!(
                    message.contains("expected one of") || message.contains("must be"),
                    "{extra}: reason should list what is accepted: {message}"
                );
            }
        }
        assert_eq!(std::fs::read(&existing).unwrap(), b"previous export");
        assert!(
            !Path::new(&fresh).exists(),
            "rejected export must not create a file"
        );
    }

    #[test]
    fn mcp_export_video_applies_settings_once_and_keeps_the_project_file() {
        if !tools_available() {
            return;
        }
        let dir = Dir::new("mcp_apply");
        let app = ShitateyaApp::new();
        let session = McpSession::new(&app);
        let project = build_project(&session, &dir);
        let project_bytes = std::fs::read(&project).unwrap();

        let out = dir.path("match_social.mp4");
        let result = call(
            &session,
            "export_video",
            json!({
                "project_path": project,
                "output_path": out,
                "quality": "draft",
                "frame_rate_mode": "match_source",
                "loudness": "social"
            }),
        );
        assert_eq!(result["isError"], false, "{result}");
        let encoding = &result["structuredContent"]["encoding"];
        assert_eq!(encoding["quality"], "draft");
        assert_eq!(encoding["encoder_preset"], "veryfast");
        assert_eq!(encoding["frame_rate"]["output_fps"], 20);
        assert_eq!(encoding["color"]["matrix"], "bt709");
        assert_eq!(encoding["loudness"]["status"], "normalized");
        assert_eq!(encoding["loudness"]["target"]["integrated_lufs"], -14.0);

        assert_eq!(probe(&out, "v:0", "avg_frame_rate"), "20/1");
        assert_eq!(probe(&out, "v:0", "color_space"), "bt709");
        assert_eq!(probe(&out, "v:0", "color_range"), "tv");
        assert_eq!(
            std::fs::read(&project).unwrap(),
            project_bytes,
            "export settings must not be written into the .sht"
        );

        // 数値の目標（loudness は指定しない）: 書き出したファイルで -16 LUFS ±1・-2 dBTP 以下。
        let custom = dir.path("custom_target.mp4");
        let result = call(
            &session,
            "export_video",
            json!({
                "project_path": project,
                "output_path": custom,
                "quality": "draft",
                "loudness_target_lufs": -16,
                "true_peak_dbtp": -2
            }),
        );
        assert_eq!(result["isError"], false, "{result}");
        let (integrated, peak) = loudness(&custom);
        assert!((integrated + 16.0).abs() <= 1.0, "{integrated} LUFS");
        assert!(peak <= -2.0, "{peak} dBTP");
    }

    #[test]
    fn cli_export_video_accepts_finishing_flags_and_rejects_bad_values() {
        if !tools_available() {
            return;
        }
        let dir = Dir::new("cli");
        let app = ShitateyaApp::new();
        let session = McpSession::new(&app);
        let project = build_project(&session, &dir);
        let out = dir.path("cli_blend.mp4");
        let cli = |extra: &[&str]| -> i32 {
            let mut args = vec!["export-video".to_string(), project.clone(), out.clone()];
            args.extend(extra.iter().map(|s| s.to_string()));
            super::run_cli(&args)
        };

        assert_eq!(
            cli(&[
                "--quality",
                "draft",
                "--frame-rate-mode",
                "blend",
                "--loudness-target",
                "-16",
                "--true-peak",
                "-2",
                "--video-bitrate",
                "100",
                "--encoder-preset",
                "veryfast"
            ]),
            0
        );
        assert_eq!(probe(&out, "v:0", "avg_frame_rate"), "30/1");
        assert_eq!(probe(&out, "v:0", "color_primaries"), "bt709");
        // 指定が効いたことを書き出したファイルで測る（この素材は上限なしだと約 170kbps になる）。
        let kbps = probe(&out, "v:0", "bit_rate").parse::<f64>().unwrap() / 1000.0;
        assert!(
            (70.0..=105.0).contains(&kbps),
            "--video-bitrate 100 gave {kbps}kbps"
        );
        let (integrated, peak) = loudness(&out);
        assert!((integrated + 16.0).abs() <= 1.0, "{integrated} LUFS");
        assert!(peak <= -2.0, "{peak} dBTP");

        // 不正な値: 既存の同名ファイルは変わらない。
        std::fs::write(&out, b"previous export").unwrap();
        assert_eq!(cli(&["--crf", "abc"]), 2);
        assert_eq!(cli(&["--loudness-target", "loud"]), 2);
        assert_ne!(cli(&["--quality", "ultra"]), 0);
        assert_ne!(cli(&["--crf", "60"]), 0);
        assert_eq!(
            cli(&["--quality"]),
            2,
            "a flag without its value is refused"
        );
        assert_eq!(
            std::fs::read(&out).unwrap(),
            b"previous export",
            "rejected CLI export must not touch the existing file"
        );
    }

    /// エージェントが読む道具一覧の選択肢・範囲が、実際に受け付ける値と食い違わないこと。
    #[test]
    fn export_video_schema_matches_the_accepted_settings() {
        use shitateya_core::features::agent_bridge::domain::default_mcp_tools;
        use shitateya_core::features::timeline::domain::export_encoding::{
            MAX_CRF, MAX_LOUDNESS_TARGET_LUFS, MAX_TRUE_PEAK_DBTP, MAX_VIDEO_BITRATE_KBPS,
            MIN_LOUDNESS_TARGET_LUFS, MIN_TRUE_PEAK_DBTP, MIN_VIDEO_BITRATE_KBPS,
        };
        use shitateya_core::features::timeline::domain::{
            EncoderSpeed, ExportQuality, FrameRateMode, LoudnessPreset,
        };

        let tool = default_mcp_tools()
            .into_iter()
            .find(|tool| tool.name == "export_video")
            .expect("export_video tool");
        let props = &tool.input_schema["properties"];
        let choices = |key: &str| -> Vec<String> {
            props[key]["enum"]
                .as_array()
                .unwrap_or_else(|| panic!("{key} has enum"))
                .iter()
                .map(|v| v.as_str().unwrap().to_string())
                .collect()
        };
        let keys = |list: &[&str]| -> Vec<String> { list.iter().map(|k| k.to_string()).collect() };
        assert_eq!(choices("quality"), keys(ExportQuality::KEYS));
        assert_eq!(choices("encoder_preset"), keys(EncoderSpeed::KEYS));
        assert_eq!(choices("frame_rate_mode"), keys(FrameRateMode::KEYS));
        assert_eq!(choices("loudness"), keys(LoudnessPreset::KEYS));
        for key in EncoderSpeed::KEYS {
            assert_eq!(EncoderSpeed::parse_key(key).unwrap().as_key(), *key);
        }

        let range = |key: &str| -> (f64, f64) {
            (
                props[key]["minimum"].as_f64().unwrap(),
                props[key]["maximum"].as_f64().unwrap(),
            )
        };
        assert_eq!(range("crf"), (0.0, f64::from(MAX_CRF)));
        assert_eq!(
            range("video_bitrate_kbps"),
            (
                f64::from(MIN_VIDEO_BITRATE_KBPS),
                f64::from(MAX_VIDEO_BITRATE_KBPS)
            )
        );
        assert_eq!(
            range("loudness_target_lufs"),
            (MIN_LOUDNESS_TARGET_LUFS, MAX_LOUDNESS_TARGET_LUFS)
        );
        assert_eq!(
            range("true_peak_dbtp"),
            (MIN_TRUE_PEAK_DBTP, MAX_TRUE_PEAK_DBTP)
        );
    }
}
