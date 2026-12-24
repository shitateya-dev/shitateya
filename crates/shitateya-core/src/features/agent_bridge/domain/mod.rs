pub mod batch_plan;
pub mod catalog_discovery;
pub mod editing_recipes;
pub mod error_hints;
pub mod mcp_protocol;
pub mod preflight;
pub use batch_plan::{
    execute_atomic_batch, format_batch_step_entry, summarize_step_result,
    validate_batch_edit_envelope, validate_batch_plan, AtomicBatchFailure, AtomicBatchOutcome,
    AtomicStepResult, BatchOperationPlan, BatchResponseMode, BatchStepSpec, CompactStepSummary,
    ValidatedBatchPlan, ValidatedBatchStep, MAX_BATCH_STEPS,
};
pub use catalog_discovery::{
    categorize_mcp_tool, describe_catalog_op, discovery_meta_tools, execute_describe_tool,
    execute_search_tools, exposed_tools_for_config, format_cli_describe_op_text,
    format_cli_ops_text, is_core_resident_tool, is_discovery_meta_tool, parse_toolset_csv,
    search_catalog_tools, valid_toolset_names, validate_call_tool_arguments, McpToolCategory,
    McpToolExposure, McpToolExposureConfig, COMPACT_TOOLS_LIST_MAX_BYTES, CORE_RESIDENT_TOOL_NAMES,
    DEFAULT_SEARCH_LIMIT, DISCOVERY_META_TOOL_NAMES, MAX_DESCRIBE_TOOLS_BATCH,
    MAX_SEARCH_SUMMARY_CHARS,
};
pub use editing_recipes::{
    build_editing_recipes, EditingRecipe, EditingRecipeCategory, RecipeCanvasPreset, RecipeStep,
};
pub use error_hints::{
    format_missing_id_hint, format_out_of_range_hint, format_unknown_parameter_hint,
    levenshtein_distance, suggest_candidates,
};
pub use mcp_protocol::{
    build_initialize_response, build_tool_call_error, build_tool_call_error_with_structured,
    build_tool_call_success, build_tools_list_response, jsonrpc_error, jsonrpc_result,
    parse_mcp_message, FileFingerprint, McpRequestKind, ParsedMcpMessage, MCP_PROTOCOL_VERSION,
};
pub use preflight::{
    run_preflight, PreflightClip, PreflightFontCheck, PreflightIssue, PreflightIssueCode,
    PreflightLayer, PreflightMediaAsset, PreflightProject, PreflightReport, PreflightSeverity,
    PreflightSubtitleCue, PreflightTrack, PreflightTrackKind,
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use thiserror::Error;

#[derive(Debug, Clone, Error, PartialEq, Eq)]
pub enum AgentBridgeError {
    #[error("Invalid agent bridge request: {0}")]
    InvalidRequest(String),
    #[error("Sync channel failure: {0}")]
    SyncFailure(String),
    #[error("Batch aborted at step {failed_step_index} ({failed_tool}) and rolled back {rolled_back_steps} step(s) (rolled_back=true): {error}")]
    BatchRolledBack {
        failed_step_index: usize,
        failed_tool: String,
        rolled_back_steps: usize,
        error: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentSyncEvent {
    pub project_id: String,
    pub revision: u32,
    pub source: String,
    pub summary: String,
    pub occurred_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentBridgeStatus {
    pub mcp_ready: bool,
    pub cli_ready: bool,
    pub live_sync_enabled: bool,
    pub connected_project_id: Option<String>,
    pub last_revision: u32,
    pub recent_event_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpToolDescriptor {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

pub fn default_mcp_tools() -> Vec<McpToolDescriptor> {
    vec![
        tool(
            "create_project",
            "Create a new non-destructive Shitateya project (.sht) with default Photo canvas, empty MediaPool, and universal Timeline tracks. When project_path is omitted or a bare filename, automatically saves into the configured Default Project Save Folder.",
            json!({
                "type": "object",
                "required": ["name"],
                "properties": {
                    "project_path": { "type": "string", "description": "Optional destination path for the .sht project file; when omitted or a bare filename (e.g. 'ad-plan-1.sht'), resolves into the Default Project Save Folder" },
                    "name": { "type": "string", "description": "Human-readable project name" },
                    "width": { "type": "integer", "default": 1920 },
                    "height": { "type": "integer", "default": 1080 },
                    "fps": { "type": "integer", "default": 30 },
                    "background_hex": { "type": "string", "default": "#18191c" }
                }
            }),
        ),
        tool(
            "inspect_project",
            "Read a .sht (or legacy .json) project and inspect its canvas, layers, media_pool, adjustments, crop, and timeline state",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" }
                }
            }),
        ),
        tool(
            "add_media_assets",
            "Probe real local image, video, audio, or PSD files (dimensions, duration, FPS, audio waveform peaks) and register them into the project MediaPool",
            json!({
                "type": "object",
                "required": ["project_path", "paths"],
                "properties": {
                    "project_path": { "type": "string" },
                    "paths": { "type": "array", "items": { "type": "string" } }
                }
            }),
        ),
        tool(
            "remove_media_asset",
            "Remove a registered media asset from the project MediaPool by asset_id",
            json!({
                "type": "object",
                "required": ["project_path", "asset_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "asset_id": { "type": "string" }
                }
            }),
        ),
        tool(
            "add_layer",
            "Add a non-destructive layer (image, adjustment, text, solid_fill) to the Photo canvas and persist. Solid fill layers require 'fill_hex' (#RRGGBB or #RRGGBBAA); text layers require non-empty 'text' (or use add_text_layer).",
            json!({
                "type": "object",
                "required": ["project_path", "name"],
                "properties": {
                    "project_path": { "type": "string" },
                    "name": { "type": "string" },
                    "kind": { "type": "string", "enum": ["image", "adjustment", "text", "solid_fill"], "default": "image" },
                    "source_path": { "type": "string" },
                    "fill_hex": {
                        "type": "string",
                        "description": "Required #RRGGBB or #RRGGBBAA fill color when kind='solid_fill' (e.g. '#1e293b')"
                    },
                    "text": {
                        "type": "string",
                        "description": "Required non-empty text content when kind='text' (or use add_text_layer)"
                    },
                    "font_family": {
                        "type": "string",
                        "default": "Sans",
                        "description": "Optional font family when kind='text'"
                    },
                    "font_size": {
                        "type": "number",
                        "default": 48.0,
                        "description": "Optional font size in pixels when kind='text'"
                    },
                    "color_hex": {
                        "type": "string",
                        "default": "#ffffff",
                        "description": "Optional text color (#RRGGBB or #RRGGBBAA) when kind='text'"
                    },
                    "align": {
                        "type": "string",
                        "enum": ["left", "center", "right"],
                        "default": "left",
                        "description": "Optional text alignment when kind='text'"
                    },
                    "line_height": {
                        "type": "number",
                        "default": 1.2,
                        "description": "Optional line height multiplier when kind='text'"
                    },
                    "outline_color_hex": {
                        "type": "string",
                        "description": "Optional text outline color (#RRGGBB or #RRGGBBAA) when kind='text'"
                    },
                    "outline_width": {
                        "type": "number",
                        "default": 0.0,
                        "description": "Optional text outline width in pixels when kind='text'"
                    }
                }
            }),
        ),
        tool(
            "add_text_layer",
            "Add a non-destructive text layer with font, size, color, alignment, and outline styling to the Photo canvas",
            json!({
                "type": "object",
                "required": ["project_path", "name", "text"],
                "properties": {
                    "project_path": { "type": "string" },
                    "name": { "type": "string" },
                    "text": { "type": "string" },
                    "font_family": { "type": "string", "default": "Sans" },
                    "font_size": { "type": "number", "default": 48.0 },
                    "color_hex": { "type": "string", "default": "#ffffff" },
                    "align": { "type": "string", "enum": ["left", "center", "right"], "default": "left" },
                    "line_height": { "type": "number", "default": 1.2 },
                    "outline_color_hex": { "type": "string" },
                    "outline_width": { "type": "number", "default": 0.0 }
                }
            }),
        ),
        tool(
            "add_shape_layer",
            "Add a non-destructive vector shape layer (rectangle, ellipse, rounded_rect, line) with fill, stroke, corner radius, and optional exact pixel dimensions (width_px, height_px) and top-left placement (x, y)",
            json!({
                "type": "object",
                "required": ["project_path", "name"],
                "properties": {
                    "project_path": { "type": "string" },
                    "name": { "type": "string" },
                    "kind": { "type": "string", "enum": ["rectangle", "ellipse", "rounded_rect", "line"], "default": "rectangle" },
                    "fill_hex": { "type": "string" },
                    "stroke_hex": { "type": "string" },
                    "stroke_width": { "type": "number", "default": 0.0 },
                    "corner_radius": { "type": "number", "default": 0.0 },
                    "width_px": { "type": "integer", "minimum": 1, "maximum": 16384, "description": "Exact shape width in pixels (1..=16384); defaults to 36% of canvas width when omitted" },
                    "height_px": { "type": "integer", "minimum": 1, "maximum": 16384, "description": "Exact shape height in pixels (1..=16384); defaults to 36% of canvas height when omitted" },
                    "x": { "type": "number", "description": "Top-left X coordinate on the canvas in pixels; centered horizontally when omitted" },
                    "y": { "type": "number", "description": "Top-left Y coordinate on the canvas in pixels; centered vertically when omitted" }
                }
            }),
        ),
        tool(
            "update_text_layer",
            "Update an existing Photo text layer's content or styling (text, font_family, font_size, color_hex, align, line_height, outline_color_hex, outline_width) in place while preserving its transform, opacity, blend mode, and effects",
            json!({
                "type": "object",
                "required": ["project_path", "layer_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "layer_id": { "type": "string" },
                    "text": { "type": "string", "description": "Non-empty replacement text content" },
                    "font_family": { "type": "string" },
                    "font_size": { "type": "number" },
                    "color_hex": { "type": "string" },
                    "align": { "type": "string", "enum": ["left", "center", "right"] },
                    "line_height": { "type": "number" },
                    "outline_color_hex": { "type": "string", "description": "#RRGGBB/#RRGGBBAA outline color, or null to clear" },
                    "outline_width": { "type": "number" }
                }
            }),
        ),
        tool(
            "update_shape_layer",
            "Update an existing Photo vector shape layer's kind, fill_hex, stroke_hex, stroke_width, corner_radius, exact pixel dimensions (width_px, height_px), or top-left position (x, y) in place while preserving its remaining transform, opacity, blend mode, and effects",
            json!({
                "type": "object",
                "required": ["project_path", "layer_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "layer_id": { "type": "string" },
                    "kind": { "type": "string", "enum": ["rectangle", "ellipse", "rounded_rect", "line"] },
                    "fill_hex": { "type": "string", "description": "#RRGGBB/#RRGGBBAA fill color, or null to clear" },
                    "stroke_hex": { "type": "string", "description": "#RRGGBB/#RRGGBBAA stroke color, or null to clear" },
                    "stroke_width": { "type": "number" },
                    "corner_radius": { "type": "number" },
                    "width_px": { "type": "integer", "minimum": 1, "maximum": 16384, "description": "Exact shape width in pixels (1..=16384)" },
                    "height_px": { "type": "integer", "minimum": 1, "maximum": 16384, "description": "Exact shape height in pixels (1..=16384)" },
                    "x": { "type": "number", "description": "Top-left X coordinate on the canvas in pixels" },
                    "y": { "type": "number", "description": "Top-left Y coordinate on the canvas in pixels" }
                }
            }),
        ),
        tool(
            "duplicate_layer",
            "Duplicate an existing Photo layer directly above the source, preserving specs, transforms, and effects",
            json!({
                "type": "object",
                "required": ["project_path", "layer_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "layer_id": { "type": "string" }
                }
            }),
        ),
        tool(
            "remove_layer",
            "Remove an unlocked Photo layer from the project document",
            json!({
                "type": "object",
                "required": ["project_path", "layer_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "layer_id": { "type": "string" }
                }
            }),
        ),
        tool(
            "rename_layer",
            "Rename an unlocked Photo layer",
            json!({
                "type": "object",
                "required": ["project_path", "layer_id", "new_name"],
                "properties": {
                    "project_path": { "type": "string" },
                    "layer_id": { "type": "string" },
                    "new_name": { "type": "string" }
                }
            }),
        ),
        tool(
            "set_layer_locked",
            "Lock or unlock a Photo layer to protect it from accidental edits or deletion",
            json!({
                "type": "object",
                "required": ["project_path", "layer_id", "locked"],
                "properties": {
                    "project_path": { "type": "string" },
                    "layer_id": { "type": "string" },
                    "locked": { "type": "boolean" }
                }
            }),
        ),
        tool(
            "set_layer_transform",
            "Apply non-destructive 2D free transform (offset, scale, rotation, horizontal/vertical flip) to a Photo layer",
            json!({
                "type": "object",
                "required": ["project_path", "layer_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "layer_id": { "type": "string" },
                    "offset_x": { "type": "number" },
                    "offset_y": { "type": "number" },
                    "scale_x": { "type": "number" },
                    "scale_y": { "type": "number" },
                    "rotation_deg": { "type": "number" },
                    "flip_x": { "type": "boolean" },
                    "flip_y": { "type": "boolean" }
                }
            }),
        ),
        tool(
            "add_layer_effect",
            "Add or update a non-destructive layer effect (blur, drop_shadow, stroke, rounded_mask) on a Photo layer",
            json!({
                "type": "object",
                "required": ["project_path", "layer_id", "id", "type"],
                "properties": {
                    "project_path": { "type": "string" },
                    "layer_id": { "type": "string" },
                    "id": { "type": "string" },
                    "enabled": { "type": "boolean", "default": true },
                    "type": { "type": "string", "enum": ["blur", "drop_shadow", "stroke", "rounded_mask"] },
                    "radius": { "type": "number", "description": "Blur radius in pixels for type='blur' (alias: blur_radius)" },
                    "offset_x": { "type": "number", "description": "Horizontal shadow offset in pixels for type='drop_shadow'" },
                    "offset_y": { "type": "number", "description": "Vertical shadow offset in pixels for type='drop_shadow'" },
                    "blur_radius": { "type": "number", "description": "Shadow blur radius in pixels for type='drop_shadow'; also accepted as an alias for 'radius' when type='blur'" },
                    "width": { "type": "number", "description": "Border width in pixels for type='stroke'" },
                    "corner_radius": { "type": "number", "description": "Corner radius in pixels for type='rounded_mask'" },
                    "color_hex": { "type": "string", "description": "Hex color (e.g. '#000000') for type='drop_shadow' or type='stroke'" },
                    "opacity": { "type": "number", "description": "Effect opacity (0.0..=1.0) for type='drop_shadow' or type='stroke'" }
                }
            }),
        ),
        tool(
            "remove_layer_effect",
            "Remove a non-destructive layer effect from a Photo layer by effect_id",
            json!({
                "type": "object",
                "required": ["project_path", "layer_id", "effect_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "layer_id": { "type": "string" },
                    "effect_id": { "type": "string" }
                }
            }),
        ),
        tool(
            "get_photo_histogram",
            "Compute the real 256-bin RGB and Rec.709 luminance histogram from the composited Photo canvas",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" }
                }
            }),
        ),
        tool(
            "import_psd",
            "Import layers from a .psd file into the project non-destructively and persist",
            json!({
                "type": "object",
                "required": ["project_path", "psd_path"],
                "properties": {
                    "project_path": { "type": "string" },
                    "psd_path": { "type": "string" }
                }
            }),
        ),
        tool(
            "update_layer",
            "Update an existing layer's name, visibility, opacity, blend_mode, adjustment, or lock flag",
            json!({
                "type": "object",
                "required": ["project_path", "layer_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "layer_id": { "type": "string" },
                    "name": { "type": "string" },
                    "visible": { "type": "boolean" },
                    "opacity": { "type": "number" },
                    "blend_mode": {
                        "type": "string",
                        "enum": [
                            "normal",
                            "multiply",
                            "screen",
                            "overlay",
                            "darken",
                            "lighten",
                            "soft_light",
                            "hard_light",
                            "color_dodge",
                            "color_burn",
                            "linear_dodge",
                            "linear_burn",
                            "difference",
                            "exclusion",
                            "hue",
                            "saturation",
                            "color",
                            "luminosity"
                        ]
                    },
                    "locked": { "type": "boolean" },
                    "adjustment": { "type": "object" }
                }
            }),
        ),
        tool(
            "apply_adjustment",
            "Apply master non-destructive color adjustments (exposure, contrast, highlights, shadows, saturation, temperature, tint, sharpness, vignette, levels, hsl)",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" },
                    "exposure": { "type": "number" },
                    "contrast": { "type": "number" },
                    "highlights": { "type": "number" },
                    "shadows": { "type": "number" },
                    "saturation": { "type": "number" },
                    "temperature": { "type": "number" },
                    "tint": { "type": "number" },
                    "sharpness": { "type": "number" },
                    "vignette": { "type": "number" },
                    "levels": { "type": "object" },
                    "hsl": { "type": "object" }
                }
            }),
        ),
        tool(
            "apply_crop",
            "Set or clear the non-destructive canvas crop rectangle",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" },
                    "clear": { "type": "boolean", "default": false },
                    "x": { "type": "integer" },
                    "y": { "type": "integer" },
                    "width": { "type": "integer" },
                    "height": { "type": "integer" },
                    "rotation_deg": { "type": "number", "default": 0.0 }
                }
            }),
        ),
        tool(
            "undo_project",
            "Undo the most recent non-destructive project edit in the session and persist",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" }
                }
            }),
        ),
        tool(
            "redo_project",
            "Redo the previously undone project edit in the session and persist",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" }
                }
            }),
        ),
        tool(
            "add_timeline_track",
            "Add a video, audio (bgm/ambient/sfx), or subtitle track to the project timeline",
            json!({
                "type": "object",
                "required": ["project_path", "id", "name", "kind"],
                "properties": {
                    "project_path": { "type": "string" },
                    "id": { "type": "string" },
                    "name": { "type": "string" },
                    "kind": { "type": "string", "enum": ["video", "audio_bgm", "audio_ambient", "audio_sfx", "subtitle"] }
                }
            }),
        ),
        tool(
            "set_track_state",
            "Toggle mute, solo, visible, volume_db, or default_fit_mode (video tracks only) on a timeline track. Muting a video track hides its picture as well; to silence only a clip's sound, use set_clip_audio_mix with muted: true",
            json!({
                "type": "object",
                "required": ["project_path", "track_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "muted": { "type": "boolean" },
                    "solo": { "type": "boolean" },
                    "visible": { "type": "boolean" },
                    "volume_db": { "type": "number" },
                    "default_fit_mode": { "type": "string", "enum": ["cover", "contain", "auto"], "description": "Video tracks only. cover = fill the frame without bars (the picture is cropped; rotated clips still reach every corner), contain = show the whole picture with bars, auto = automatic rules (only the bottom, unrotated, unshrunk clip on a portrait canvas covers). A clip's own fit_mode wins over this" }
                }
            }),
        ),
        tool(
            "add_timeline_clip",
            "Add a photo, video, or audio clip to a timeline track without overlap (placement_mode: append | overlay | exact)",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "id", "name", "source_path", "duration_ms"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "placement_mode": { "type": "string", "enum": ["append", "overlay", "exact"], "default": "append" },
                    "id": { "type": "string" },
                    "name": { "type": "string" },
                    "source_path": { "type": "string" },
                    "start_ms": { "type": "integer", "default": 0 },
                    "duration_ms": { "type": "integer" },
                    "source_in_ms": { "type": "integer", "default": 0 },
                    "start_frame": { "type": "integer", "description": "Optional 0-based start frame index for frame-accurate video clips" },
                    "duration_frames": { "type": "integer", "description": "Optional positive frame count for frame-accurate video clips" },
                    "source_in_frame": { "type": "integer", "description": "Optional 0-based source-in frame index for frame-accurate video clips" },
                    "volume_db": { "type": "number", "default": 0.0 },
                    "muted": { "type": "boolean", "default": false, "description": "Silence only this clip's sound; the picture stays visible" },
                    "transform": { "type": "object" },
                    "adjustment": { "type": "object" },
                    "transition_in": { "type": "object" },
                    "fit_mode": { "type": "string", "enum": ["cover", "contain", "auto"], "default": "auto", "description": "cover = fill the frame without bars, contain = whole picture with bars, auto = track default then automatic rules" }
                }
            }),
        ),
        tool(
            "append_media_clips",
            "Batch-add multiple MediaPool assets or file paths onto the timeline serially (append) or onto auto-allocated non-overlapping upper tracks (overlay)",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string", "default": "v1" },
                    "placement_mode": { "type": "string", "enum": ["append", "overlay", "exact"], "default": "append" },
                    "start_ms": { "type": "integer" },
                    "default_image_duration_ms": { "type": "integer", "default": 3000 },
                    "asset_ids": { "type": "array", "items": { "type": "string" } },
                    "source_paths": { "type": "array", "items": { "type": "string" } }
                }
            }),
        ),
        tool(
            "move_timeline_clip",
            "Move a timeline clip to a new start_ms and/or another compatible track with automatic overlap snapping",
            json!({
                "type": "object",
                "required": ["project_path", "from_track_id", "clip_id", "to_track_id", "target_start_ms"],
                "properties": {
                    "project_path": { "type": "string" },
                    "from_track_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "to_track_id": { "type": "string" },
                    "target_start_ms": { "type": "integer" },
                    "target_start_frame": { "type": "integer", "description": "Optional 0-based target start frame index for frame-accurate video clips" }
                }
            }),
        ),
        tool(
            "trim_timeline_clip",
            "Adjust a timeline clip's start_ms, duration_ms, and/or source_in_ms without creating track overlap",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "clip_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "start_ms": { "type": "integer" },
                    "duration_ms": { "type": "integer" },
                    "source_in_ms": { "type": "integer" },
                    "start_frame": { "type": "integer" },
                    "duration_frames": { "type": "integer" },
                    "source_in_frame": { "type": "integer" }
                }
            }),
        ),
        tool(
            "split_timeline_clip",
            "Split a timeline clip into two consecutive clips at an absolute timeline timestamp (split_at_ms)",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "clip_id", "split_at_ms"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "split_at_ms": { "type": "integer" },
                    "right_clip_id": { "type": "string" }
                }
            }),
        ),
        tool(
            "remove_timeline_clip",
            "Remove a clip from a timeline track",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "clip_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "clip_id": { "type": "string" }
                }
            }),
        ),
        tool(
            "update_clip_transform",
            "Update crop, zoom, pan, rotation, and opacity of a timeline clip",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "clip_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "crop_x": { "type": "number" },
                    "crop_y": { "type": "number" },
                    "crop_width": { "type": "number" },
                    "crop_height": { "type": "number" },
                    "zoom": { "type": "number" },
                    "pan_x": { "type": "number" },
                    "pan_y": { "type": "number" },
                    "rotation_deg": { "type": "number" },
                    "opacity": { "type": "number" }
                }
            }),
        ),
        tool(
            "update_clip_adjustment",
            "Update color grading adjustments on a specific timeline clip",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "clip_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "exposure": { "type": "number" },
                    "contrast": { "type": "number" },
                    "highlights": { "type": "number" },
                    "shadows": { "type": "number" },
                    "saturation": { "type": "number" },
                    "temperature": { "type": "number" },
                    "tint": { "type": "number" }
                }
            }),
        ),
        tool(
            "set_clip_transition",
            "Set or clear the incoming transition (cross_dissolve, fade, dip_to_black, slide) on a timeline clip",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "clip_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "kind": { "type": "string", "enum": ["cross_dissolve", "fade", "dip_to_black", "slide"] },
                    "duration_ms": { "type": "integer" },
                    "clear": { "type": "boolean", "default": false }
                }
            }),
        ),
        tool(
            "upsert_clip_keyframe",
            "Create or update a generic keyframe (pan_x, pan_y, zoom, rotation, opacity, crop_*, blur_radius) on a timeline clip, supporting linear/ease_in/ease_out/ease_in_out/hold and custom cubic_bezier easing",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "clip_id", "id", "property", "time_ms", "value"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "id": { "type": "string" },
                    "property": { "type": "string", "enum": ["pan_x", "pan_y", "zoom", "rotation", "opacity", "crop_x", "crop_y", "crop_width", "crop_height", "blur_radius"] },
                    "time_ms": { "type": "integer" },
                    "value": { "type": "number" },
                    "easing": { "type": "string", "enum": ["linear", "ease_in", "ease_out", "ease_in_out", "hold", "cubic_bezier"], "default": "linear", "description": "Easing mode ('hold' keeps the value constant until the next keyframe; 'cubic_bezier' pairs with 'bezier': [x1, y1, x2, y2]; a structured easing object {\"cubic_bezier\": {\"x1\":..,\"y1\":..,\"x2\":..,\"y2\":..}} is also accepted)" },
                    "bezier": { "type": "array", "items": { "type": "number" }, "minItems": 4, "maxItems": 4, "description": "Cubic Bezier control points [x1, y1, x2, y2] with x1, x2 in [0, 1] and y1, y2 in [-2.5, 3.5]" }
                }
            }),
        ),
        tool(
            "update_clip_keyframe",
            "Update an existing timeline clip keyframe in place (timestamp, value, and/or easing including hold and cubic_bezier) without deleting it, identified by (property + old_offset_ms) or keyframe_id",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "clip_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "keyframe_id": { "type": "string", "description": "Existing keyframe ID (alternative to property + old_offset_ms)" },
                    "property": { "type": "string", "enum": ["pan_x", "pan_y", "zoom", "rotation", "opacity", "crop_x", "crop_y", "crop_width", "crop_height", "blur_radius"] },
                    "old_offset_ms": { "type": "integer", "description": "Existing keyframe timestamp in ms (used with property when keyframe_id is omitted)" },
                    "new_offset_ms": { "type": "integer", "description": "New keyframe timestamp in ms (alias: time_ms)" },
                    "time_ms": { "type": "integer", "description": "New keyframe timestamp in ms (alias: new_offset_ms)" },
                    "value": { "type": "number" },
                    "easing": { "type": "string", "enum": ["linear", "ease_in", "ease_out", "ease_in_out", "hold", "cubic_bezier"], "description": "New easing mode ('hold' keeps the value constant until the next keyframe; 'cubic_bezier' pairs with 'bezier': [x1, y1, x2, y2]; a structured easing object {\"cubic_bezier\": {\"x1\":..,\"y1\":..,\"x2\":..,\"y2\":..}} is also accepted)" },
                    "bezier": { "type": "array", "items": { "type": "number" }, "minItems": 4, "maxItems": 4, "description": "Cubic Bezier control points [x1, y1, x2, y2] with x1, x2 in [0, 1] and y1, y2 in [-2.5, 3.5]" }
                }
            }),
        ),
        tool(
            "set_clip_blend_mode",
            "Set the compositing blend mode (normal, screen, add, multiply, overlay, darken, lighten) of a timeline video clip",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id", "blend_mode"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string", "description": "Optional video track ID owning the clip (verified when supplied)" },
                    "clip_id": { "type": "string" },
                    "blend_mode": { "type": "string", "enum": ["normal", "screen", "add", "multiply", "overlay", "darken", "lighten"] }
                }
            }),
        ),
        tool(
            "remove_clip_keyframe",
            "Remove a keyframe from a timeline clip by keyframe_id",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "clip_id", "keyframe_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "keyframe_id": { "type": "string" }
                }
            }),
        ),
        tool(
            "add_clip_effect",
            "Add or update a stackable visual/speed effect (gaussian_blur, glow, drop_shadow, border, vignette, speed, chroma_key) on a timeline clip",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "clip_id", "id", "kind", "intensity"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "id": { "type": "string" },
                    "kind": { "type": "string", "enum": ["gaussian_blur", "glow", "drop_shadow", "border", "vignette", "speed", "chroma_key"] },
                    "enabled": { "type": "boolean", "default": true },
                    "intensity": { "type": "number" },
                    "color_hex": { "type": "string" },
                    "secondary": { "type": "number" }
                }
            }),
        ),
        tool(
            "remove_clip_effect",
            "Remove an effect from a timeline clip by effect_id",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "clip_id", "effect_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "effect_id": { "type": "string" }
                }
            }),
        ),
        tool(
            "upsert_ducking_rule",
            "Create or update an audio ducking rule (e.g., attenuate BGM when ambient voice speaks)",
            json!({
                "type": "object",
                "required": ["project_path", "id", "trigger_track_id", "target_track_id", "attenuation_db"],
                "properties": {
                    "project_path": { "type": "string" },
                    "id": { "type": "string" },
                    "trigger_track_id": { "type": "string" },
                    "target_track_id": { "type": "string" },
                    "attenuation_db": { "type": "number" },
                    "attack_ms": { "type": "integer", "default": 80 },
                    "release_ms": { "type": "integer", "default": 350 },
                    "enabled": { "type": "boolean", "default": true }
                }
            }),
        ),
        tool(
            "set_audio_mix_preset",
            "Switch active timeline audio mix preset non-destructively: full_mix (all audio tracks + embedded video audio), music_only (BGM tracks only; excludes embedded video audio), voice_only (voice/ambient tracks + embedded video audio)",
            json!({
                "type": "object",
                "required": ["project_path", "preset"],
                "properties": {
                    "project_path": { "type": "string" },
                    "preset": { "type": "string", "enum": ["full_mix", "music_only", "voice_only"] }
                }
            }),
        ),
        tool(
            "export_audio_stems",
            "Batch-export separated stereo WAV audio stems (dialogue, bgm, sfx, ambience, full_mix, me_mix) and QC check sheets (JSON/Markdown/CSV) directly from a .sht project timeline without mutating the project",
            json!({
                "type": "object",
                "required": ["project_path", "output_dir"],
                "properties": {
                    "project_path": { "type": "string" },
                    "output_dir": { "type": "string" },
                    "preset": { "type": "string", "enum": ["broadcast", "broadcast_cm", "program", "web", "web_streaming", "me_international"] },
                    "stems": { "type": "array", "items": { "type": "string", "enum": ["dialogue", "bgm", "sfx", "ambience", "full_mix", "me_mix"] } },
                    "bit_depth": { "type": "integer", "enum": [16, 24] },
                    "sample_rate_hz": { "type": "integer", "minimum": 8000, "maximum": 192000 },
                    "solo_policy": { "type": "string", "enum": ["ignore", "ignore_solo", "respect", "respect_solo"] },
                    "ducking_mode": { "type": "string", "enum": ["post", "post_ducking", "pre", "pre_ducking"] },
                    "keep_ducking_when_dialogue_excluded": { "type": "boolean" },
                    "normalize_enabled": { "type": "boolean" },
                    "target_lufs": { "type": "number" },
                    "lufs_tolerance_db": { "type": "number" },
                    "limiter_enabled": { "type": "boolean" },
                    "ceiling_dbtp": { "type": "number" },
                    "filename_template": { "type": "string" },
                    "checksheet_base_name": { "type": "string" },
                    "checksheet_formats": { "type": "array", "items": { "type": "string", "enum": ["json", "markdown", "csv"] } },
                    "role_overrides": { "type": "object", "additionalProperties": { "type": "string", "enum": ["dialogue", "bgm", "sfx", "ambience"] } }
                }
            }),
        ),
        tool(
            "restore_voice_audio",
            "Restore a WAV voice recording (1-8ch, 16/24-bit PCM or 32-bit IEEE float) using pure-Rust STFT spectral denoising (explicit noise profile window or auto noise floor), 50/60 Hz AC hum & harmonic notch filtering, dynamic de-plosive suppression, and LR4 3-band de-essing with atomic non-overwriting output and quantitative telemetry report",
            json!({
                "type": "object",
                "required": ["input_path", "output_path"],
                "properties": {
                    "input_path": { "type": "string" },
                    "output_path": { "type": "string" },
                    "output_bit_depth": { "type": "string", "enum": ["pcm16", "pcm24", "float32", "16", "24", "32"] },
                    "noise_profile_start_sec": { "type": "number", "minimum": 0.0 },
                    "noise_profile_end_sec": { "type": "number", "minimum": 0.0 },
                    "denoise_enabled": { "type": "boolean" },
                    "fft_size": { "type": "integer", "enum": [256, 512, 1024, 2048, 4096] },
                    "reduction_db": { "type": "number", "minimum": 0.0, "maximum": 36.0 },
                    "sensitivity": { "type": "number", "minimum": 0.5, "maximum": 4.0 },
                    "smoothing": { "type": "number", "minimum": 0.0, "maximum": 0.98 },
                    "spectral_floor_db": { "type": "number", "minimum": -60.0, "maximum": 0.0 },
                    "auto_noise_floor": { "type": "boolean" },
                    "auto_noise_percentile": { "type": "number", "minimum": 0.05, "maximum": 0.5 },
                    "link_stereo_gain": { "type": "boolean" },
                    "hum_enabled": { "type": "boolean" },
                    "hum_frequency_hz": { "type": "integer", "enum": [50, 60] },
                    "hum_harmonics": { "type": "integer", "minimum": 1, "maximum": 5 },
                    "hum_q": { "type": "number", "minimum": 5.0, "maximum": 100.0 },
                    "hum_stages": { "type": "integer", "minimum": 1, "maximum": 4 },
                    "de_plosive_enabled": { "type": "boolean" },
                    "de_plosive_cutoff_hz": { "type": "number", "minimum": 60.0, "maximum": 200.0 },
                    "de_plosive_threshold_db": { "type": "number", "minimum": -60.0, "maximum": 0.0 },
                    "de_plosive_max_reduction_db": { "type": "number", "minimum": 0.0, "maximum": 36.0 },
                    "de_plosive_attack_ms": { "type": "number", "minimum": 0.2, "maximum": 30.0 },
                    "de_plosive_release_ms": { "type": "number", "minimum": 5.0, "maximum": 300.0 },
                    "de_esser_enabled": { "type": "boolean" },
                    "de_esser_low_hz": { "type": "number", "minimum": 2000.0, "maximum": 10000.0 },
                    "de_esser_high_hz": { "type": "number", "minimum": 3000.0, "maximum": 16000.0 },
                    "de_esser_threshold_db": { "type": "number", "minimum": -60.0, "maximum": 0.0 },
                    "de_esser_ratio": { "type": "number", "minimum": 1.0, "maximum": 12.0 },
                    "de_esser_max_reduction_db": { "type": "number", "minimum": 0.0, "maximum": 36.0 },
                    "de_esser_attack_ms": { "type": "number", "minimum": 0.1, "maximum": 20.0 },
                    "de_esser_release_ms": { "type": "number", "minimum": 5.0, "maximum": 250.0 },
                    "overwrite": { "type": "boolean" }
                }
            }),
        ),
        tool(
            "audio_pitch_time_stretch",
            "Pure-Rust pitch-independent time stretching and duration-independent pitch shifting on a mono/stereo WAV file (16/24-bit PCM or 32-bit IEEE float, including WAVE_FORMAT_EXTENSIBLE) with WSOLA (speech), identity-phase-locked STFT phase vocoder (music), or deterministic auto mode, transient preservation, dry/wet mix, optional peak limiter, atomic non-overwriting output, and quantitative telemetry report",
            json!({
                "type": "object",
                "required": ["input_path", "output_path"],
                "properties": {
                    "input_path": { "type": "string" },
                    "output_path": { "type": "string" },
                    "mode": { "type": "string", "enum": ["auto", "speech_wsola", "wsola", "music_phase_vocoder", "phase_vocoder_locked"] },
                    "time_ratio": { "type": "number", "minimum": 0.25, "maximum": 4.0 },
                    "pitch_semitones": { "type": "number", "minimum": -24.0, "maximum": 24.0 },
                    "fft_size": { "type": "integer", "enum": [1024, 2048, 4096] },
                    "preserve_transients": { "type": "boolean" },
                    "transient_sensitivity": { "type": "number", "minimum": 0.5, "maximum": 5.0 },
                    "dry_wet_mix": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
                    "limiter_ceiling_linear": { "type": "number", "exclusiveMinimum": 0.0, "maximum": 1.0 },
                    "output_bit_depth": { "type": "string", "enum": ["pcm16", "pcm24", "float32", "16", "24", "32"] },
                    "overwrite": { "type": "boolean" }
                }
            }),
        ),
        tool(
            "upsert_subtitle_cue",
            "Create or update a timed subtitle cue with full styling and animation on a subtitle track",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "id", "start_ms", "end_ms", "text"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "id": { "type": "string" },
                    "start_ms": { "type": "integer" },
                    "end_ms": { "type": "integer" },
                    "text": { "type": "string" },
                    "style": {
                        "type": "object",
                        "description": "Optional SubtitleStyle fields: font_family, font_size (8..240), font_weight (100..900, default 700), letter_spacing (-10..50 px on 1080px short side, default 0), color_hex, outline_color_hex, outline_width, background_hex, background_opacity, position (top/center/bottom), offset_x, offset_y, animation (none/fade/slide_up/pop/typewriter), typewriter_reveal_ms (1..=cue_duration_ms)"
                    }
                }
            }),
        ),
        tool(
            "remove_subtitle_cue",
            "Remove a subtitle cue from a subtitle track by cue_id",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "cue_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "cue_id": { "type": "string" }
                }
            }),
        ),
        tool(
            "import_subtitles_srt",
            "Import standard SubRip (.srt) text into a subtitle track",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "srt"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "srt": { "type": "string" },
                    "replace_existing": { "type": "boolean", "default": false }
                }
            }),
        ),
        tool(
            "export_subtitles_srt",
            "Export subtitle cues from a subtitle track (or all visible subtitle tracks) as standard SubRip (.srt) text",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" }
                }
            }),
        ),
        tool(
            "export_timeline_interchange",
            "Export the timeline sequence as industry-standard CMX 3600 EDL ('edl') or FCPXML 1.11 ('fcpxml') for round-tripping with DaVinci Resolve, Final Cut Pro, or Premiere Pro",
            json!({
                "type": "object",
                "required": ["project_path", "format"],
                "properties": {
                    "project_path": { "type": "string" },
                    "format": { "type": "string", "enum": ["edl", "fcpxml"], "description": "Lowercase interchange format: 'edl' or 'fcpxml'" },
                    "title": { "type": "string", "description": "Optional sequence/EDL title" },
                    "include_audio": { "type": "boolean", "default": true },
                    "include_markers": { "type": "boolean", "default": true },
                    "start_timecode_frame": { "type": "integer", "minimum": 0, "default": 0 },
                    "output_path": { "type": "string", "description": "Optional destination path written atomically" }
                }
            }),
        ),
        tool(
            "import_timeline_interchange",
            "Import CMX 3600 EDL ('edl') or FCPXML 1.11 ('fcpxml') into a project timeline with strict validation (4 MiB cap, DTD/XXE rejection, control-char guards, rational FPS checks, Undo/Redo, and non-destructive append by default)",
            json!({
                "type": "object",
                "required": ["project_path", "format"],
                "properties": {
                    "project_path": { "type": "string" },
                    "format": { "type": "string", "enum": ["edl", "fcpxml"], "description": "Lowercase interchange format: 'edl' or 'fcpxml'" },
                    "content": { "type": "string", "description": "Raw EDL or FCPXML 1.11 text (mutually exclusive with input_path)" },
                    "input_path": { "type": "string", "description": "Path to a regular EDL/FCPXML file up to 4 MiB (mutually exclusive with content)" },
                    "replace_existing": { "type": "boolean", "default": false, "description": "When false (default), merges without overwriting existing tracks/clips/markers and cascades remapped IDs; when true, replaces the timeline" },
                    "fps_num": { "type": "integer", "minimum": 1, "description": "Optional fallback rational FPS numerator" },
                    "fps_den": { "type": "integer", "minimum": 1, "description": "Optional fallback rational FPS denominator" },
                    "drop_frame": { "type": "boolean", "description": "Optional drop-frame override for 29.97/59.94 fps" }
                }
            }),
        ),
        tool(
            "render_timeline_frame",
            "Composite visible photo/video clips at time_ms into a PNG preview frame and write it to output_path",
            json!({
                "type": "object",
                "required": ["project_path", "time_ms", "output_path"],
                "properties": {
                    "project_path": { "type": "string" },
                    "time_ms": { "type": "integer" },
                    "frame_index": { "type": "integer", "description": "Optional 0-based frame index for exact frame rendering" },
                    "output_path": { "type": "string" },
                    "max_width": { "type": "integer" }
                }
            }),
        ),
        tool(
            "export_image",
            "Render the current Photo composite and write PNG, JPEG, WebP, or AVIF output to disk (honoring quality 1..=100 for JPEG/AVIF and speed 1..=10 for AVIF; WebP is lossless)",
            json!({
                "type": "object",
                "required": ["project_path", "output_path"],
                "properties": {
                    "project_path": { "type": "string" },
                    "output_path": { "type": "string" },
                    "format": { "type": "string", "enum": ["png", "jpeg", "webp", "avif"], "default": "png" },
                    "quality": { "type": "integer", "minimum": 1, "maximum": 100, "description": "Compression quality (JPEG default 90, AVIF default 80; ignored by lossless PNG/WebP)" },
                    "speed": { "type": "integer", "minimum": 1, "maximum": 10, "description": "AVIF encoder speed (1=slowest/best, 10=fastest, default 6; ignored by PNG/WebP/JPEG)" }
                }
            }),
        ),
        tool(
            "compare_image_export_candidates",
            "Render the Photo composite once, round-trip encode+decode multiple format/quality candidates (default: PNG lossless, WebP lossless, JPEG q=85, AVIF q=60/75/85), and return byte sizes, savings vs PNG, PSNR (dB), 8x8 local SSIM, max pixel error, pixel-based alpha retention/loss warnings, optional crop preview PNGs, and recommended candidate index",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" },
                    "candidates": {
                        "type": "array",
                        "description": "Optional custom candidates (defaults to PNG lossless, WebP lossless, JPEG q=85, AVIF q=60/75/85)",
                        "items": {
                            "type": "object",
                            "required": ["format"],
                            "properties": {
                                "label": { "type": "string" },
                                "format": { "type": "string", "enum": ["png", "jpeg", "webp", "avif"] },
                                "quality": { "type": "integer", "minimum": 1, "maximum": 100 },
                                "speed": { "type": "integer", "minimum": 1, "maximum": 10 }
                            }
                        }
                    },
                    "target_max_bytes": { "type": "integer", "minimum": 0, "description": "Optional maximum byte budget for recommendation filtering" },
                    "crop": {
                        "type": "object",
                        "required": ["x", "y", "width", "height"],
                        "properties": {
                            "x": { "type": "integer", "minimum": 0 },
                            "y": { "type": "integer", "minimum": 0 },
                            "width": { "type": "integer", "minimum": 1 },
                            "height": { "type": "integer", "minimum": 1 }
                        }
                    },
                    "require_alpha": { "type": "boolean", "description": "When omitted, automatically preserves alpha if the compared source region contains transparency" },
                    "include_preview_base64": { "type": "boolean", "default": true },
                    "out_dir": { "type": "string", "description": "Optional directory where candidate files and decoded preview PNGs are written atomically" }
                }
            }),
        ),
        tool(
            "export_psd",
            "Render every Photo layer non-destructively (preserving layer order, names, opacity, blend modes, visibility, and flattened composite) and write a Photoshop-compatible multi-layer .psd file to disk",
            json!({
                "type": "object",
                "required": ["project_path", "output_path"],
                "properties": {
                    "project_path": { "type": "string" },
                    "output_path": { "type": "string", "description": "Destination path for the multi-layer .psd file" }
                }
            }),
        ),
        tool(
            "export_video",
            "Export the project timeline to MP4 via FFmpeg with keyframes, effects, audio ducking, mix preset, and subtitles. The output is H.264 recorded as BT.709 limited range; quality, encoder speed, bitrate cap, frame-rate handling and loudness normalization can be chosen per export without changing the project",
            json!({
                "type": "object",
                "required": ["project_path", "output_path"],
                "properties": {
                    "project_path": { "type": "string" },
                    "output_path": { "type": "string" },
                    "width": { "type": "integer" },
                    "height": { "type": "integer" },
                    "fps": { "type": "integer" },
                    "mix_preset": { "type": "string", "enum": ["full_mix", "music_only", "voice_only"] },
                    "include_subtitles": { "type": "boolean", "default": true },
                    "quality": { "type": "string", "enum": ["social_high", "balanced", "draft", "master"], "default": "social_high", "description": "social_high = x264 slow CRF 17 (SNS upload), balanced = medium CRF 21, draft = veryfast CRF 26 (quick check), master = slow CRF 14 (archive)" },
                    "crf": { "type": "integer", "minimum": 0, "maximum": 51, "description": "Overrides the CRF chosen by quality (lower = finer)" },
                    "encoder_preset": { "type": "string", "enum": ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow"], "description": "Overrides the x264 speed chosen by quality" },
                    "video_bitrate_kbps": { "type": "integer", "minimum": 100, "maximum": 200000, "description": "Use a bitrate cap instead of CRF; the average video bitrate stays at or below this value" },
                    "frame_rate_mode": { "type": "string", "enum": ["project", "match_source", "blend"], "default": "project", "description": "project = timeline fps (repeats frames for slower sources), match_source = output at the highest video source fps, blend = render at source fps and blend neighbouring frames up to the timeline fps" },
                    "loudness": { "type": "string", "enum": ["off", "social"], "default": "off", "description": "social = two-pass loudness normalization to -14 LUFS integrated with -1 dBTP true peak" },
                    "loudness_target_lufs": { "type": "number", "minimum": -70, "maximum": -5, "description": "Custom integrated loudness target; enables normalization even when loudness is off" },
                    "true_peak_dbtp": { "type": "number", "minimum": -9, "maximum": 0, "description": "Custom true-peak ceiling; enables normalization even when loudness is off" }
                }
            }),
        ),
        tool(
            "batch_edit",
            "Validate and execute multiple Shitateya MCP edit commands atomically in a single call (rolls back all project changes if any step fails when stop_on_error is true; supports dry_run pre-validation, response_mode='compact' concise summaries, and shared project_path inheritance)",
            json!({
                "type": "object",
                "required": ["steps"],
                "properties": {
                    "project_path": {
                        "type": "string",
                        "description": "Optional default .sht project path inherited by steps that omit project_path"
                    },
                    "dry_run": {
                        "type": "boolean",
                        "default": false,
                        "description": "When true, validate all steps and return the resolved plan without mutating the project"
                    },
                    "stop_on_error": {
                        "type": "boolean",
                        "default": true,
                        "description": "When true, abort immediately when any step fails and roll back all project files and state to the pre-batch snapshot"
                    },
                    "response_mode": {
                        "type": "string",
                        "enum": ["full", "compact"],
                        "default": "full",
                        "description": "Use 'compact' to return concise per-step summaries without duplicating full project payloads"
                    },
                    "steps": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": MAX_BATCH_STEPS,
                        "items": {
                            "type": "object",
                            "required": ["tool"],
                            "properties": {
                                "label": { "type": "string" },
                                "tool": { "type": "string" },
                                "arguments": { "type": "object" }
                            }
                        }
                    }
                }
            }),
        ),
        tool(
            "get_editing_recipes",
            "Return structured step-by-step Shitateya editing recipes (Photo & PSD, 9:16 short video & PiP, photo collage & Ken Burns, multi-track audio ducking & MusicOnly variants, styled Japanese subtitles)",
            json!({
                "type": "object",
                "properties": {
                    "recipe_id": {
                        "type": "string",
                        "description": "Optional recipe ID filter (photo_composite_and_psd, vertical_short_video_and_pip, photo_collage_ken_burns, multitrack_audio_ducking_and_variants, styled_japanese_subtitles)"
                    },
                    "category": {
                        "type": "string",
                        "enum": ["photo", "timeline", "audio", "subtitle"],
                        "description": "Optional category filter"
                    }
                }
            }),
        ),
        tool(
            "list_presets",
            "List and optionally filter the unified catalog of 35+ built-in presets and persisted custom user macros by category, tag, or text",
            json!({
                "type": "object",
                "properties": {
                    "category": {
                        "type": "string",
                        "enum": ["transition", "animation", "effect", "color_grade", "crop_mask", "subtitle_style", "audio_mix", "macro"]
                    },
                    "tag": { "type": "string" },
                    "text": { "type": "string" },
                    "builtin_only": { "type": "boolean", "default": false },
                    "custom_only": { "type": "boolean", "default": false }
                }
            }),
        ),
        tool(
            "tune_preset",
            "Non-destructively tune any built-in or custom preset's duration, cubic Bezier curve, decomposed parameters, keyframes, effects, or color grade",
            json!({
                "type": "object",
                "required": ["base_preset_id"],
                "properties": {
                    "base_preset_id": { "type": "string" },
                    "overrides": { "type": "object" },
                    "new_id": { "type": "string" },
                    "new_name": { "type": "string" },
                    "new_description": { "type": "string" },
                    "new_category": {
                        "type": "string",
                        "enum": ["transition", "animation", "effect", "color_grade", "crop_mask", "subtitle_style", "audio_mix", "macro"]
                    },
                    "extra_tags": { "type": "array", "items": { "type": "string" } },
                    "duration_ms": { "type": "integer" },
                    "curve": { "type": "object" },
                    "parameter_overrides": { "type": "object" },
                    "keyframes_override": { "type": "array" },
                    "effects_override": { "type": "array" },
                    "append_effects": { "type": "array" },
                    "color_grade_override": { "type": "object" },
                    "crop_mask_override": { "type": "object" },
                    "subtitle_style_override": { "type": "object" },
                    "save": { "type": "boolean", "default": false }
                }
            }),
        ),
        tool(
            "save_custom_macro",
            "Compose zero or more base presets with custom parameters, Bezier curve, keyframes, and effects into a persisted custom user macro",
            json!({
                "type": "object",
                "required": ["id", "name"],
                "properties": {
                    "id": { "type": "string" },
                    "name": { "type": "string" },
                    "description": { "type": "string" },
                    "category": {
                        "type": "string",
                        "enum": ["transition", "animation", "effect", "color_grade", "crop_mask", "subtitle_style", "audio_mix", "macro"]
                    },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "base_preset_ids": { "type": "array", "items": { "type": "string" } },
                    "duration_ms": { "type": "integer" },
                    "curve": { "type": "object" },
                    "parameters": { "type": "object" },
                    "keyframes": { "type": "array" },
                    "effects": { "type": "array" },
                    "color_grade": { "type": "object" },
                    "crop_mask": { "type": "object" },
                    "subtitle_style": { "type": "object" }
                }
            }),
        ),
        tool(
            "duplicate_preset",
            "Clone any built-in or user preset into a brand-new user-owned preset id",
            json!({
                "type": "object",
                "required": ["source_id", "new_id"],
                "properties": {
                    "source_id": { "type": "string" },
                    "new_id": { "type": "string" },
                    "new_name": { "type": "string" }
                }
            }),
        ),
        tool(
            "delete_preset",
            "Delete a custom user preset or macro by id (built-in presets are protected)",
            json!({
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string" }
                }
            }),
        ),
        tool(
            "export_preset_json",
            "Export any built-in or user preset as portable JSON",
            json!({
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string" }
                }
            }),
        ),
        tool(
            "import_preset_json",
            "Import a portable preset or custom macro from JSON into the user preset store",
            json!({
                "type": "object",
                "required": ["raw_json"],
                "properties": {
                    "raw_json": { "type": "string" },
                    "override_id": { "type": "string" },
                    "overwrite": { "type": "boolean", "default": false }
                }
            }),
        ),
        tool(
            "set_tone_curve",
            "Set non-destructive RGB and per-channel Red/Green/Blue monotone spline tone curves on the Photo project",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" },
                    "reset": { "type": "boolean", "default": false },
                    "tone_curve": { "type": "object" },
                    "rgb": { "type": "array" },
                    "red": { "type": "array" },
                    "green": { "type": "array" },
                    "blue": { "type": "array" }
                }
            }),
        ),
        tool(
            "set_color_wheels",
            "Configure 3-way Lift / Gamma / Gain color wheels on the Photo project non-destructively",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" },
                    "reset": { "type": "boolean", "default": false },
                    "color_wheels": { "type": "object" },
                    "lift": { "type": "object" },
                    "gamma": { "type": "object" },
                    "gain": { "type": "object" }
                }
            }),
        ),
        tool(
            "set_selection",
            "Set or clear a feathered rectangular or elliptical canvas selection for scoped retouching",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" },
                    "clear": { "type": "boolean", "default": false },
                    "selection": { "type": "object" },
                    "shape": { "type": "string", "enum": ["rectangle", "ellipse"], "default": "rectangle" },
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "width": { "type": "number" },
                    "height": { "type": "number" },
                    "feather_px": { "type": "number", "default": 0.0 },
                    "inverted": { "type": "boolean", "default": false }
                }
            }),
        ),
        tool(
            "clear_selection",
            "Clear the active Photo canvas selection non-destructively",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" }
                }
            }),
        ),
        tool(
            "append_layer_brush_stroke",
            "Append a non-destructive soft brush stroke (paint, mask_hide, or mask_reveal) to an unlocked Photo layer",
            json!({
                "type": "object",
                "required": ["project_path", "layer_id", "points"],
                "properties": {
                    "project_path": { "type": "string" },
                    "layer_id": { "type": "string" },
                    "id": { "type": "string" },
                    "mode": { "type": "string", "enum": ["paint", "mask_hide", "mask_reveal"], "default": "paint" },
                    "color_hex": { "type": "string", "default": "#ffffff" },
                    "radius_px": { "type": "number", "default": 16.0 },
                    "hardness": { "type": "number", "default": 0.8 },
                    "opacity": { "type": "number", "default": 1.0 },
                    "points": { "type": "array" }
                }
            }),
        ),
        tool(
            "clear_layer_brush_strokes",
            "Clear all non-destructive brush and mask strokes from an unlocked Photo layer",
            json!({
                "type": "object",
                "required": ["project_path", "layer_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "layer_id": { "type": "string" }
                }
            }),
        ),
        tool(
            "sample_photo_pixel",
            "Sample the exact rendered sRGB RGBA8 color at pixel coordinate (x, y) on the composited Photo canvas (eyedropper)",
            json!({
                "type": "object",
                "required": ["project_path", "x", "y"],
                "properties": {
                    "project_path": { "type": "string" },
                    "x": { "type": "integer" },
                    "y": { "type": "integer" }
                }
            }),
        ),
        tool(
            "content_aware_fill_image",
            "Remove unwanted objects from an image using pure-Rust exemplar Content-Aware Fill with optional red/green exclusion masks and rectangles, writing an atomic PNG output",
            json!({
                "type": "object",
                "required": ["input_path", "output_path"],
                "additionalProperties": false,
                "properties": {
                    "input_path": { "type": "string" },
                    "output_path": { "type": "string" },
                    "fill_mask_path": { "type": "string" },
                    "exclusion_mask_path": { "type": "string" },
                    "fill_rects": {
                        "type": "array",
                        "maxItems": 256,
                        "items": {
                            "type": "object",
                            "required": ["x", "y", "width", "height"],
                            "additionalProperties": false,
                            "properties": {
                                "x": { "type": "integer", "minimum": 0 },
                                "y": { "type": "integer", "minimum": 0 },
                                "width": { "type": "integer", "minimum": 1 },
                                "height": { "type": "integer", "minimum": 1 }
                            }
                        }
                    },
                    "exclusion_rects": {
                        "type": "array",
                        "maxItems": 256,
                        "items": {
                            "type": "object",
                            "required": ["x", "y", "width", "height"],
                            "additionalProperties": false,
                            "properties": {
                                "x": { "type": "integer", "minimum": 0 },
                                "y": { "type": "integer", "minimum": 0 },
                                "width": { "type": "integer", "minimum": 1 },
                                "height": { "type": "integer", "minimum": 1 }
                            }
                        }
                    },
                    "patch_radius": { "type": "integer", "minimum": 2, "maximum": 15 },
                    "search_radius": { "type": "integer", "minimum": 8, "maximum": 256 },
                    "color_adaptation": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
                    "feather_px": { "type": "integer", "minimum": 0, "maximum": 8 },
                    "seed": { "type": "integer", "minimum": 0 },
                    "max_iterations": { "type": "integer", "minimum": 1 },
                    "overwrite": { "type": "boolean" }
                }
            }),
        ),
        tool(
            "shitateya_restore_photo",
            "Restore a PNG/JPEG/WebP/AVIF image file with pure-Rust NLM luma/chroma denoising, DCP dehazing, midtone clarity, and halo-suppressed sharpening using 6 presets or manual overrides, returning before/after metrics and writing atomically",
            json!({
                "type": "object",
                "required": ["input_path", "output_path"],
                "additionalProperties": false,
                "properties": {
                    "input_path": { "type": "string" },
                    "output_path": { "type": "string" },
                    "preset": {
                        "type": "string",
                        "enum": ["night_iso", "portrait_skin", "haze_backlight", "arch_sharp", "product_macro", "film_clean"]
                    },
                    "luma_denoise": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
                    "chroma_denoise": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
                    "patch_radius": { "type": "integer", "minimum": 1, "maximum": 3 },
                    "search_radius": { "type": "integer", "minimum": 2, "maximum": 10 },
                    "dehaze": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
                    "clarity": { "type": "number", "minimum": -1.0, "maximum": 1.0 },
                    "sharpen_amount": { "type": "number", "minimum": 0.0, "maximum": 2.0 },
                    "sharpen_radius": { "type": "number", "minimum": 0.5, "maximum": 5.0 },
                    "sharpen_threshold": { "type": "number", "minimum": 0.0, "maximum": 0.25 },
                    "strength": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
                    "output_format": {
                        "type": "string",
                        "enum": ["png", "jpeg", "webp", "avif"]
                    },
                    "quality": { "type": "integer", "minimum": 1, "maximum": 100 },
                    "speed": { "type": "integer", "minimum": 1, "maximum": 10 },
                    "overwrite": { "type": "boolean" }
                }
            }),
        ),
        tool(
            "photo_alpha_matting",
            "Extract a Straight Alpha RGBA8 PNG cutout and optional grayscale L8 alpha matte PNG from a PNG/JPEG/WebP/AVIF image and same-size trimap using pure-Rust color-guided alpha matting and foreground boundary decontamination, returning deterministic pixel/spill metrics and writing atomically",
            json!({
                "type": "object",
                "required": ["input_path", "trimap_path", "output_path"],
                "additionalProperties": false,
                "properties": {
                    "input_path": { "type": "string" },
                    "trimap_path": { "type": "string" },
                    "output_path": { "type": "string" },
                    "output_matte_path": { "type": "string" },
                    "radius": { "type": "integer", "minimum": 1, "maximum": 32 },
                    "epsilon": { "type": "number", "minimum": 1e-8, "maximum": 1.0 },
                    "iterations": { "type": "integer", "minimum": 1, "maximum": 8 },
                    "edge_shift": { "type": "number", "minimum": -1.0, "maximum": 1.0 },
                    "feather_radius": { "type": "integer", "minimum": 0, "maximum": 16 },
                    "contrast_boost": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
                    "decontaminate_strength": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
                    "overwrite": { "type": "boolean" }
                }
            }),
        ),
        tool(
            "shitateya_color_transfer_lut",
            "Transfer CIELAB color look from a reference image (optimal transport covariance or Reinhard diagonal) with optional Adobe/DaVinci .cube 3D LUT distillation (2..=65, default 33), or apply an existing .cube 3D LUT via tetrahedral interpolation on PNG/JPEG/WebP/AVIF files with atomic output and before/after delta-E metrics",
            json!({
                "type": "object",
                "required": ["source_path", "output_path"],
                "additionalProperties": false,
                "properties": {
                    "source_path": { "type": "string" },
                    "reference_path": { "type": "string" },
                    "apply_cube_lut_path": { "type": "string" },
                    "output_path": { "type": "string" },
                    "method": {
                        "type": "string",
                        "enum": ["optimal_transport", "reinhard_diagonal"]
                    },
                    "strength": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
                    "preserve_luminance": { "type": "boolean" },
                    "max_gain": { "type": "number", "minimum": 1.0, "maximum": 16.0 },
                    "covariance_eps": { "type": "number", "minimum": 1e-12, "maximum": 100.0 },
                    "lut_grid_size": { "type": "integer", "minimum": 2, "maximum": 65 },
                    "output_cube_lut_path": { "type": "string" },
                    "lut_title": { "type": "string" },
                    "output_format": {
                        "type": "string",
                        "enum": ["png", "jpeg", "webp", "avif"]
                    },
                    "quality": { "type": "integer", "minimum": 1, "maximum": 100 },
                    "speed": { "type": "integer", "minimum": 1, "maximum": 10 },
                    "overwrite": { "type": "boolean" }
                }
            }),
        ),
        tool(
            "set_track_audio_mix",
            "Set track-level audio mixer gain_db ([-60.0, 24.0]) and stereo pan ([-1.0, 1.0]) on a timeline track",
            json!({
                "type": "object",
                "required": ["project_path", "track_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "gain_db": { "type": "number" },
                    "pan": { "type": "number" }
                }
            }),
        ),
        tool(
            "set_clip_audio_mix",
            "Set clip-level audio_gain_db ([-60.0, 24.0]), fade_in_ms / fade_out_ms, muted, time-varying volume_keyframes, 3-band EQ (+ optional low_cut_hz HPF), dynamic range compressor (with -0.5 dBFS brickwall limiter), noise_reduction gate/expander, stereo algorithmic reverb (room/hall/plate/ambient), stereo/ping-pong echo delay, time-varying constant-power pan_keyframes, duration-preserving pitch_semitones ([-12.0, +12.0]), and equal-power crossfade_in_ms / crossfade_out_ms / crossfade_ms on a timeline clip. muted: true silences only the clip's sound (including J/L and detached split audio); the picture stays visible. Omitted fields keep their current values",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "audio_gain_db": { "type": "number" },
                    "fade_in_ms": { "type": "integer" },
                    "fade_out_ms": { "type": "integer" },
                    "muted": { "type": "boolean", "description": "Silence only this clip's sound; the picture stays visible" },
                    "volume_keyframes": {
                        "type": "array",
                        "description": "Clip-local time-varying volume automation keyframes ([{ time_ms, gain_db, interpolation?: 'linear'|'smooth' }])",
                        "items": {
                            "type": "object",
                            "required": ["time_ms", "gain_db"],
                            "properties": {
                                "time_ms": { "type": "integer" },
                                "gain_db": { "type": "number" },
                                "interpolation": { "type": "string", "enum": ["linear", "smooth"] }
                            }
                        }
                    },
                    "eq": {
                        "type": "object",
                        "description": "3-band shelf/peaking EQ (120Hz low-shelf, 1.2kHz peaking mid, 6.5kHz high-shelf) + optional Butterworth HPF (low_cut_hz)",
                        "properties": {
                            "enabled": { "type": "boolean" },
                            "low_cut_hz": { "type": ["number", "null"] },
                            "low_gain_db": { "type": "number" },
                            "mid_gain_db": { "type": "number" },
                            "high_gain_db": { "type": "number" }
                        }
                    },
                    "compressor": {
                        "type": "object",
                        "description": "Dynamic range compressor with integrated -0.5 dBFS brickwall peak limiter",
                        "properties": {
                            "enabled": { "type": "boolean" },
                            "threshold_db": { "type": "number" },
                            "ratio": { "type": "number" },
                            "attack_ms": { "type": "number" },
                            "release_ms": { "type": "number" },
                            "makeup_gain_db": { "type": "number" }
                        }
                    },
                    "noise_reduction": {
                        "type": "object",
                        "description": "Smooth noise gate / downward expander with hysteresis (strength 0..1, floor_db -80..-10)",
                        "properties": {
                            "enabled": { "type": "boolean" },
                            "strength": { "type": "number" },
                            "floor_db": { "type": "number" }
                        }
                    },
                    "reverb": {
                        "type": "object",
                        "description": "Pure-Rust stereo algorithmic Schroeder/Freeverb reverb (preset: room|hall|plate|ambient, wet_mix 0..1, decay_sec 0.1..6.0, damping 0..1, pre_delay_ms 0..120)",
                        "properties": {
                            "enabled": { "type": "boolean" },
                            "preset": { "type": "string", "enum": ["room", "hall", "plate", "ambient"] },
                            "wet_mix": { "type": "number" },
                            "decay_sec": { "type": "number" },
                            "damping": { "type": "number" },
                            "pre_delay_ms": { "type": "number" }
                        }
                    },
                    "echo": {
                        "type": "object",
                        "description": "Pure-Rust stereo feedback delay / ping-pong echo (delay_ms 40..1500, feedback 0..0.85, wet_mix 0..1, ping_pong)",
                        "properties": {
                            "enabled": { "type": "boolean" },
                            "delay_ms": { "type": "number" },
                            "feedback": { "type": "number" },
                            "wet_mix": { "type": "number" },
                            "ping_pong": { "type": "boolean" }
                        }
                    },
                    "pan_keyframes": {
                        "type": "array",
                        "description": "Clip-local constant-power stereo pan automation keyframes ([{ offset_ms, pan: -1.0..=1.0, easing?: 'linear'|'smooth'|'ease_in'|'ease_out'|'ease_in_out' }])",
                        "items": {
                            "type": "object",
                            "required": ["offset_ms", "pan"],
                            "properties": {
                                "offset_ms": { "type": "integer" },
                                "pan": { "type": "number" },
                                "easing": { "type": "string", "enum": ["linear", "smooth", "ease_in", "ease_out", "ease_in_out"] }
                            }
                        }
                    },
                    "pitch_semitones": {
                        "type": "number",
                        "description": "Duration-preserving pitch shift in semitones ([-12.0, +12.0], default 0.0)"
                    },
                    "crossfade_in_ms": { "type": "integer", "description": "Equal-power sine crossfade-in duration in ms" },
                    "crossfade_out_ms": { "type": "integer", "description": "Equal-power cosine crossfade-out duration in ms" },
                    "crossfade_ms": { "type": "integer", "description": "Shorthand equal-power overlap crossfade duration in ms (sets crossfade_in_ms when omitted)" }
                }
            }),
        ),
        tool(
            "upsert_adjustment_clip",
            "Create or update a global or track-scoped AdjustmentClip spanning across timeline cut boundaries with color grading, zoom, blur, light leak, RGB glitch, vignette, flash, or transition styling (optionally restricted to specific target_track_ids or tracks below apply_below_track_id so upper titles/headings stay unaffected)",
            json!({
                "type": "object",
                "required": ["project_path", "id", "name", "start_ms", "duration_ms"],
                "properties": {
                    "project_path": { "type": "string" },
                    "id": { "type": "string" },
                    "name": { "type": "string" },
                    "start_ms": { "type": "integer" },
                    "duration_ms": { "type": "integer" },
                    "enabled": { "type": "boolean", "default": true },
                    "color_adjustment": { "type": "object" },
                    "zoom": { "type": "number", "default": 1.0 },
                    "gaussian_blur_sigma": { "type": "number", "default": 0.0 },
                    "light_leak_intensity": { "type": "number", "default": 0.0 },
                    "light_leak_color_hex": { "type": "string" },
                    "rgb_glitch_px": { "type": "number", "default": 0.0 },
                    "vignette_intensity": { "type": "number", "default": 0.0 },
                    "flash_intensity": { "type": "number", "default": 0.0 },
                    "flash_color_hex": { "type": "string" },
                    "transition_style": {
                        "type": "string",
                        "enum": [
                            "cross_dissolve",
                            "dip_black",
                            "white_flash",
                            "whip_zoom_in",
                            "whip_zoom_out",
                            "spin",
                            "blur_dissolve",
                            "light_leak",
                            "glitch_rgb",
                            "film_burn",
                            "angled_wipe"
                        ]
                    },
                    "target_track_ids": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Optional video track IDs to target (e.g. [\"v1\"]). Empty/omitted applies to all video tracks."
                    },
                    "apply_below_track_id": {
                        "type": "string",
                        "description": "Optional video track ID upper bound: applies only to video tracks stacked strictly below this track (e.g. \"v2\" affects \"v1\" while leaving titles on \"v2\" untouched)."
                    }
                }
            }),
        ),
        tool(
            "remove_adjustment_clip",
            "Remove a global AdjustmentClip from the timeline by adjustment_id",
            json!({
                "type": "object",
                "required": ["project_path", "adjustment_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "adjustment_id": { "type": "string" }
                }
            }),
        ),
        tool(
            "set_audio_split_edit",
            "Configure J-cut (audio lead-in), L-cut (audio trail-out), or detached audio placement linked to a video clip",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "audio_lead_in_ms": { "type": "integer", "default": 0 },
                    "audio_trail_out_ms": { "type": "integer", "default": 0 },
                    "detached": { "type": "boolean", "default": false },
                    "detached_start_ms": { "type": "integer" },
                    "detached_duration_ms": { "type": "integer" },
                    "audio_source_path": { "type": "string" },
                    "audio_gain_db": { "type": "number", "default": 0.0 },
                    "fade_in_ms": { "type": "integer", "default": 0 },
                    "fade_out_ms": { "type": "integer", "default": 0 },
                    "muted": { "type": "boolean", "default": false }
                }
            }),
        ),
        tool(
            "remove_audio_split_edit",
            "Remove a J-cut / L-cut / detached audio split edit from a video clip by clip_id",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "clip_id": { "type": "string" }
                }
            }),
        ),
        tool(
            "set_clip_speed_ramp",
            "Set a piecewise variable-speed ramp (via segments or speed keyframes) on a timeline clip for FFmpeg setpts/atempo concat rendering",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "segments": { "type": "array" },
                    "keyframes": { "type": "array" },
                    "steps_per_span": { "type": "integer", "default": 4 }
                }
            }),
        ),
        tool(
            "remove_clip_speed_ramp",
            "Remove a variable-speed ramp from a timeline clip by clip_id",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "clip_id": { "type": "string" }
                }
            }),
        ),
        tool(
            "set_styled_transition",
            "Attach one of the 11 pro-grade TransitionStyle entries (cross_dissolve, dip_black, white_flash, whip_zoom_in, whip_zoom_out, spin, blur_dissolve, light_leak, glitch_rgb, film_burn, angled_wipe) to a video clip",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id", "style", "duration_ms"],
                "properties": {
                    "project_path": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "style": {
                        "type": "string",
                        "enum": [
                            "cross_dissolve",
                            "dip_black",
                            "white_flash",
                            "whip_zoom_in",
                            "whip_zoom_out",
                            "spin",
                            "blur_dissolve",
                            "light_leak",
                            "glitch_rgb",
                            "film_burn",
                            "angled_wipe"
                        ]
                    },
                    "duration_ms": { "type": "integer" },
                    "intensity": { "type": "number", "default": 1.0 },
                    "color_hex": { "type": "string" },
                    "angle_deg": { "type": "number" }
                }
            }),
        ),
        tool(
            "remove_styled_transition",
            "Remove a styled transition from a video clip by clip_id",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "clip_id": { "type": "string" }
                }
            }),
        ),
        tool(
            "add_timeline_marker",
            "Add a named manual, beat, or section marker to the timeline",
            json!({
                "type": "object",
                "required": ["project_path", "id", "time_ms"],
                "properties": {
                    "project_path": { "type": "string" },
                    "id": { "type": "string" },
                    "time_ms": { "type": "integer" },
                    "label": { "type": "string", "default": "" },
                    "color_hex": { "type": "string", "default": "#4b8df8" },
                    "kind": { "type": "string", "enum": ["manual", "beat", "section"], "default": "manual" }
                }
            }),
        ),
        tool(
            "remove_timeline_marker",
            "Remove a timeline marker by marker_id",
            json!({
                "type": "object",
                "required": ["project_path", "marker_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "marker_id": { "type": "string" }
                }
            }),
        ),
        tool(
            "snap_to_nearest_marker",
            "Query the nearest timeline marker timestamp within tolerance_ms of time_ms for beat-synced cut snapping",
            json!({
                "type": "object",
                "required": ["project_path", "time_ms"],
                "properties": {
                    "project_path": { "type": "string" },
                    "time_ms": { "type": "integer" },
                    "tolerance_ms": { "type": "integer", "default": 100 }
                }
            }),
        ),
        tool(
            "detect_audio_beats_to_markers",
            "Analyze an audio file via FFmpeg PCM onset detection to estimate BPM and automatically place Beat timeline markers",
            json!({
                "type": "object",
                "required": ["project_path", "source_path"],
                "properties": {
                    "project_path": { "type": "string" },
                    "source_path": { "type": "string" },
                    "timeline_offset_ms": { "type": "integer", "default": 0 },
                    "source_in_ms": { "type": "integer", "default": 0 },
                    "max_duration_ms": { "type": "integer" },
                    "min_beat_interval_ms": { "type": "integer", "default": 250 },
                    "sensitivity": { "type": "number", "default": 1.5 },
                    "marker_color_hex": { "type": "string", "default": "#38bdf8" },
                    "replace_existing_beats": { "type": "boolean", "default": true }
                }
            }),
        ),
        tool(
            "set_clip_fit_mode",
            "Choose how one video/photo clip fits the frame: cover (fill without bars; the picture is cropped, and a rotated clip is enlarged so it still reaches every corner; with zoom < 1 the shrunken frame is covered), contain (whole picture with bars), or auto (track default_fit_mode, then automatic rules). Overrides the track default",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id", "fit_mode"],
                "properties": {
                    "project_path": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "fit_mode": { "type": "string", "enum": ["cover", "contain", "auto"] }
                }
            }),
        ),
        tool(
            "list_missing_assets",
            "List asset files (images, videos, audio, PSD) the project uses that cannot be found, with every layer, media pool asset, timeline clip, and separate audio that uses each one",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" }
                }
            }),
        ),
        tool(
            "collect_project_assets",
            "Copy every asset file the project uses into the '<project name>_assets' folder next to the .sht, then record them relative to the project so the folder can be moved or handed to another machine. Files with the same name are kept under different names; a failed copy changes nothing",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" }
                }
            }),
        ),
        tool(
            "bundle_projects",
            "Package multiple .sht projects into one portable delivery folder with content-addressed deduplication inside shared_assets/ (identical size + bytes stored once, same-name different-content disambiguated), per-variant manifests/, non-redistributable original guard (MediaAsset.redistributable: false and excluded_non_redistributable_paths), atomic staging/rollback, and lossless deduplication savings report. Never modifies original .sht or asset files",
            json!({
                "type": "object",
                "required": ["project_files", "output_dir"],
                "properties": {
                    "project_files": {
                        "type": "array",
                        "minItems": 1,
                        "items": { "type": "string" },
                        "description": "Paths to source .sht project files to bundle together"
                    },
                    "output_dir": {
                        "type": "string",
                        "description": "Destination bundle folder (must not exist as a file or non-empty directory)"
                    },
                    "excluded_non_redistributable_paths": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Optional explicit original asset paths that must never be copied into shared_assets/"
                    }
                }
            }),
        ),
        tool(
            "extract_bundle_project",
            "Extract a single bundled .sht variant and only the assets it uses (including 3D companions and its own settings manifest) into a standalone portable folder without modifying the source shared bundle",
            json!({
                "type": "object",
                "required": ["bundled_project_path", "output_dir"],
                "properties": {
                    "bundled_project_path": {
                        "type": "string",
                        "description": "Path to a .sht variant inside a shared bundle directory"
                    },
                    "output_dir": {
                        "type": "string",
                        "description": "Destination standalone folder (must not overlap the source bundle or be non-empty)"
                    }
                }
            }),
        ),
        tool(
            "relink_missing_assets",
            "Reconnect missing asset files: explicit replacements (from = missing path as listed by list_missing_assets, to = existing file) and/or a search_dir scanned recursively for files with the same name. Ambiguous names and size mismatches are returned for confirmation instead of being linked",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" },
                    "search_dir": { "type": "string" },
                    "replacements": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["from", "to"],
                            "properties": {
                                "from": { "type": "string" },
                                "to": { "type": "string" }
                            }
                        }
                    }
                }
            }),
        ),
        tool(
            "preflight_project",
            "Run pre-export preflight checks on a .sht project (missing assets, clip trims exceeding source duration, invalid time ranges, overlapping subtitles, silent/all-muted audio, invisible/offscreen clips) and return structured issues with Japanese guidance",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": {
                        "type": "string",
                        "description": "Path to the .sht project file to inspect before export"
                    }
                }
            }),
        ),
        tool(
            "apply_preset_to_clip",
            "Apply a built-in or saved custom preset (transition, animation, effect, color_grade, crop_mask, or macro) by ID or display name directly to a video clip in a single atomic Undo step. Returns the updated project/timeline along with 'applied' and 'skipped' (with reasons for any unsupported parts). Subtitle and audio mix presets are rejected.",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "clip_id", "preset_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "preset_id": {
                        "type": "string",
                        "description": "Built-in or custom preset ID (or exact preset display name)"
                    }
                }
            }),
        ),
        tool(
            "add_3d_layer",
            "Place an imported .glb/.gltf/.obj/.stl 3D model asset as a non-destructive Photo 3D layer with configurable rotation, scale, position, camera, lighting, and material settings. Renders transparently over background Photo layers in preview, PNG/JPEG/WebP, and PSD exports.",
            json!({
                "type": "object",
                "required": ["project_path", "name"],
                "properties": {
                    "project_path": { "type": "string" },
                    "name": { "type": "string", "description": "Display name of the new 3D model Photo layer" },
                    "asset_id": { "type": "string", "description": "Media pool asset ID of an imported .glb/.gltf/.obj/.stl 3D model (alternative to source_path)" },
                    "source_path": { "type": "string", "description": "Filesystem path to a .glb, .gltf, .obj, or .stl 3D model (alternative to asset_id)" },
                    "position": { "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3, "description": "3D world position [x, y, z]" },
                    "rotation_deg": { "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3, "description": "Euler rotation in degrees [rx, ry, rz] (pitch, yaw, roll)" },
                    "scale": { "type": ["number", "array"], "description": "Uniform positive scale number or [sx, sy, sz] array" },
                    "camera": {
                        "type": "object",
                        "description": "Optional camera override: { position?: [x,y,z], target?: [x,y,z], fov_y_deg?: number, roll_deg?: number }"
                    },
                    "lighting": {
                        "type": "object",
                        "description": "Optional lighting rig: { ambient_intensity?: number, key_light_direction?: [x,y,z], key_light_intensity?: number, key_light_color_hex?: string, environment_preset?: 'none'|'studio_softbox'|'warm_sunset'|'cyber_neon'|'natural_daylight', environment_intensity?: number, rim_light_intensity?: number, ground_shadow_enabled?: boolean, ground_shadow_opacity?: number, ground_shadow_softness?: number }"
                    },
                    "material": {
                        "type": "object",
                        "description": "Optional surface shading: { base_color_hex?: string, metallic?: number, roughness?: number }"
                    },
                    "supersample": { "type": "integer", "enum": [1, 2], "default": 1 },
                    "opacity": { "type": "number", "default": 1.0 },
                    "blend_mode": { "type": "string", "default": "normal" }
                }
            }),
        ),
        tool(
            "add_3d_timeline_clip",
            "Place an imported .glb/.gltf/.obj/.stl 3D model asset on a Timeline video/overlay track with time-varying rotation, scale, and camera keyframes plus lighting and material settings. Composites natively with true alpha transparency in both timeline preview frames and exported MP4 videos.",
            json!({
                "type": "object",
                "required": ["project_path", "id", "name", "duration_ms"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string", "default": "v2", "description": "Target video/overlay track ID (defaults to 'v2')" },
                    "placement_mode": { "type": "string", "enum": ["append", "overlay", "exact"], "default": "overlay" },
                    "id": { "type": "string", "description": "Unique clip ID" },
                    "name": { "type": "string", "description": "Display name of the 3D clip" },
                    "asset_id": { "type": "string", "description": "Media pool asset ID of an imported .glb/.gltf/.obj/.stl 3D model (alternative to source_path)" },
                    "source_path": { "type": "string", "description": "Filesystem path to a .glb, .gltf, .obj, or .stl 3D model (alternative to asset_id)" },
                    "start_ms": { "type": "integer", "default": 0 },
                    "duration_ms": { "type": "integer" },
                    "position": { "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3 },
                    "rotation_deg": { "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3 },
                    "rotation_start_deg": { "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3 },
                    "rotation_end_deg": { "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3 },
                    "yaw_start_deg": { "type": "number" },
                    "yaw_end_deg": { "type": "number" },
                    "scale": { "type": ["number", "array"] },
                    "scale_start": { "type": ["number", "array"] },
                    "scale_end": { "type": ["number", "array"] },
                    "easing": { "type": "string", "enum": ["linear", "ease_in", "ease_out", "ease_in_out"], "default": "ease_in_out" },
                    "camera": {
                        "type": "object",
                        "description": "Camera setup and optional zoom/orbit end state: { position?, end_position?, target?, end_target?, fov_y_deg?, end_fov_y_deg?, roll_deg? }"
                    },
                    "dof": {
                        "type": "object",
                        "description": "Depth-of-Field (Z-Buffer bokeh) settings: { enabled?, focus_distance?, focus_range?, blur_radius?, auto_focus_subject? }"
                    },
                    "lighting": {
                        "type": "object",
                        "description": "Lighting setup: { ambient_intensity?, key_light_direction?, key_light_intensity?, key_light_color_hex?, environment_preset?: 'none'|'studio_softbox'|'warm_sunset'|'cyber_neon'|'natural_daylight', environment_intensity?, rim_light_intensity?, ground_shadow_enabled?, ground_shadow_opacity?, ground_shadow_softness? }"
                    },
                    "material": {
                        "type": "object",
                        "description": "Material shading: { base_color_hex?, metallic?, roughness? }"
                    },
                    "transform_keyframes": { "type": "array", "description": "Explicit 3D transform keyframes [{ time_ms, position?, rotation_deg?, scale?, easing? }]" },
                    "camera_keyframes": { "type": "array", "description": "Explicit 3D camera keyframes [{ time_ms, position?, target?, fov_y_deg?, roll_deg?, easing?, hold? }]" },
                    "supersample": { "type": "integer", "enum": [1, 2], "default": 1 }
                }
            }),
        ),
        tool(
            "update_3d_clip_motion",
            "Update an existing 3D Timeline clip's rotation, scale, camera keyframes, lighting, or material in place without removing the clip (e.g., add_yaw_deg: 360 + stop_facing_front: true to rotate one more full turn and stop facing front).",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id"],
                "properties": {
                    "project_path": { "type": "string" },
                    "clip_id": { "type": "string", "description": "Existing 3D timeline clip ID" },
                    "position": { "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3 },
                    "rotation_deg": { "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3 },
                    "rotation_start_deg": { "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3 },
                    "rotation_end_deg": { "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3 },
                    "yaw_start_deg": { "type": "number" },
                    "yaw_end_deg": { "type": "number" },
                    "add_yaw_deg": { "type": "number", "description": "Incremental yaw degrees added to the final rotation keyframe (e.g., 360.0 for one extra turn)" },
                    "extra_turns": { "type": "number", "description": "Number of extra full 360-degree yaw turns added to the final keyframe (e.g., 1.0)" },
                    "stop_facing_front": { "type": "boolean", "description": "When true, snaps the final rotation keyframe cleanly to face front (nearest 360-degree yaw multiple, pitch=0, roll=0)" },
                    "scale": { "type": ["number", "array"] },
                    "scale_start": { "type": ["number", "array"] },
                    "scale_end": { "type": ["number", "array"] },
                    "easing": { "type": "string", "enum": ["linear", "ease_in", "ease_out", "ease_in_out"] },
                    "camera": { "type": "object" },
                    "dof": {
                        "type": "object",
                        "description": "Depth-of-Field (Z-Buffer bokeh) settings: { enabled?, focus_distance?, focus_range?, blur_radius?, auto_focus_subject? }"
                    },
                    "lighting": { "type": "object" },
                    "material": { "type": "object" },
                    "transform_keyframes": { "type": "array" },
                    "camera_keyframes": { "type": "array" },
                    "supersample": { "type": "integer", "enum": [1, 2] }
                }
            }),
        ),
        tool(
            "save_to_asset_library",
            "Save a local 3D model (.glb/.gltf/.obj/.stl), image, video, or audio asset into the cross-project Shared Asset Library together with an auto-generated thumbnail, 3D geometry specs, tags, quality notes, style summary, and its exact creation recipe (generator script or AI prompt).",
            json!({
                "type": "object",
                "required": ["source_path", "title"],
                "properties": {
                    "source_path": { "type": "string", "description": "Path to the local asset file to copy into the shared library" },
                    "title": { "type": "string", "description": "Human-readable title for the library entry" },
                    "kind": { "type": "string", "enum": ["model3d", "image", "video", "audio"], "description": "Optional asset kind (auto-detected from file extension when omitted)" },
                    "language": { "type": "string", "description": "Optional generator script language (e.g. 'python')" },
                    "script": { "type": "string", "description": "Optional exact generator script (e.g. trimesh/cadquery/bpy Python script) saved verbatim in the recipe card" },
                    "prompt": { "type": "string", "description": "Optional AI prompt used to create or refine the asset" },
                    "quality_notes": { "type": "string", "description": "Quality, finish, bevel, material, or lighting notes for matching the same quality bar" },
                    "style_summary": { "type": "string", "description": "Concise visual/style summary (e.g. '精密プロダクト調・スタジオ照明')" },
                    "tags": { "type": "array", "items": { "type": "string" }, "description": "Searchable tags" },
                    "rating": { "type": "integer", "minimum": 1, "maximum": 5, "default": 5 },
                    "source_project": { "type": "string", "description": "Optional project name or path where this asset originated" }
                }
            }),
        ),
        tool(
            "search_asset_library",
            "Search the cross-project Shared Asset Library by keyword (matching title, tags, style_summary, quality_notes, prompt, and filename), asset kind, tags, or minimum rating.",
            json!({
                "type": "object",
                "properties": {
                    "text": { "type": "string", "description": "Case-insensitive keyword query across title, tags, style_summary, quality_notes, prompt, and filename" },
                    "kind": { "type": "string", "enum": ["model3d", "image", "video", "audio"] },
                    "tags": { "type": "array", "items": { "type": "string" }, "description": "Required tags to filter by" },
                    "min_rating": { "type": "integer", "minimum": 1, "maximum": 5 },
                    "limit": { "type": "integer", "minimum": 1 }
                }
            }),
        ),
        tool(
            "get_asset_library_recipe",
            "Retrieve a Shared Asset Library entry together with its complete Quality/Style Recipe Card (exact generator script, AI prompt, quality notes, style summary, tags, 3D geometry specs, and stored asset/thumbnail paths) so humans and AI agents can match the same quality level.",
            json!({
                "type": "object",
                "required": ["entry_id"],
                "properties": {
                    "entry_id": { "type": "string", "description": "Shared Asset Library entry ID" }
                }
            }),
        ),
        tool(
            "import_from_asset_library",
            "Copy a Shared Asset Library entry (including .mtl/texture/binary companion files) into the target project's library_imports/ directory, register it into the project MediaPool, record project usage, and persist the .sht project.",
            json!({
                "type": "object",
                "required": ["project_path", "entry_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "entry_id": { "type": "string", "description": "Shared Asset Library entry ID to import" }
                }
            }),
        ),
        tool(
            "list_scene_composition_presets",
            "List built-in and saved custom general N-slot Scene Composition Presets (multi-track slot layouts, staggered CubicBezier animations, procedural 35mm film strip frames, cinema letterbox bars, split dividers, scene color grades, and subtitle defaults), with optional keyword, tag, or built-in/custom filters.",
            json!({
                "type": "object",
                "properties": {
                    "text": { "type": "string", "description": "Case-insensitive keyword filter matching preset ID, name, description, or tags" },
                    "tag": { "type": "string", "description": "Tag substring filter" },
                    "builtin_only": { "type": "boolean", "default": false },
                    "custom_only": { "type": "boolean", "default": false }
                }
            }),
        ),
        tool(
            "save_scene_composition_preset",
            "Create or update ANY arbitrary N-slot Scene Composition Preset as reusable JSON (supporting arbitrary slot count N >= 1, mixed image/video/3D accepted_kinds, arbitrary z_order, timing offsets, crops, blend modes, transforms, CubicBezier keyframes, clip effects/transitions, procedural overlays such as film_strip_frame/cinema_letterbox/split_divider, scene_color_grade, and subtitle_default).",
            json!({
                "type": "object",
                "required": ["id", "name", "default_duration_ms", "slots"],
                "properties": {
                    "id": { "type": "string", "description": "Unique ASCII preset ID (letters, digits, '_', '-', '.')" },
                    "name": { "type": "string", "description": "Human-readable preset display name" },
                    "description": { "type": "string", "default": "" },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "default_duration_ms": { "type": "integer", "minimum": 1 },
                    "slots": { "type": "array", "description": "Array of N >= 1 SceneSlotSpec objects defining spatial placement, z_order, timing, crops, blend_mode, CubicBezier keyframes, color_grade, effects, and transitions" },
                    "overlays": { "type": "array", "description": "Optional array of procedural SceneOverlaySpec objects (cinema_letterbox, film_strip_frame, split_divider)" },
                    "scene_color_grade": { "type": "object", "description": "Optional scene-wide PresetColorTemplate applied as an AdjustmentClip" },
                    "subtitle_default": { "type": "object", "description": "Optional PresetSubtitleTemplate applied as the subtitle track default style" }
                }
            }),
        ),
        tool(
            "capture_timeline_range_as_scene_preset",
            "Reverse-capture ANY existing timeline range [start_ms, end_ms] across all visible video tracks—preserving relative timing, z_order track stacking, transforms, crops, blend modes, CubicBezier keyframes, color grades, effects, transitions, overlapping AdjustmentClip color grade, and subtitle track default style—into a reusable custom SceneCompositionPreset.",
            json!({
                "type": "object",
                "required": ["project_path", "start_ms", "end_ms", "id", "name"],
                "properties": {
                    "project_path": { "type": "string", "description": "Source .sht project path" },
                    "start_ms": { "type": "integer", "minimum": 0, "description": "Start timestamp (ms) of the timeline range to capture" },
                    "end_ms": { "type": "integer", "minimum": 1, "description": "End timestamp (ms) of the timeline range to capture (must be > start_ms)" },
                    "id": { "type": "string", "description": "Unique preset ID to save the captured scene under" },
                    "name": { "type": "string", "description": "Display name for the captured scene preset" },
                    "description": { "type": "string", "default": "" },
                    "tags": { "type": "array", "items": { "type": "string" } }
                }
            }),
        ),
        tool(
            "apply_scene_composition_preset",
            "Instantiate ANY built-in or custom N-slot SceneCompositionPreset onto a project timeline at insert_at_ms with swapped media_asset_ids, auto-allocating video tracks by z_order, generating portable procedural overlay PNGs (35mm film strip, cinema letterbox, split dividers), adding scene-wide AdjustmentClip grading, and applying subtitle track default styles in one atomic Undo step.",
            json!({
                "type": "object",
                "required": ["project_path", "preset_id", "media_asset_ids"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "preset_id": { "type": "string", "description": "Built-in or custom scene preset ID or exact display name" },
                    "media_asset_ids": { "type": "array", "items": { "type": "string" }, "description": "MediaPool asset IDs (or local file paths) bound in order to the preset's slots" },
                    "insert_at_ms": { "type": "integer", "minimum": 0, "default": 0, "description": "Timeline insertion timestamp in milliseconds" },
                    "duration_ms": { "type": "integer", "minimum": 1, "description": "Optional scene duration override in milliseconds (defaults to preset.default_duration_ms)" },
                    "apply_subtitle_default": { "type": "boolean", "default": true, "description": "When true, applies preset.subtitle_default (if present) to the project's subtitle track" }
                }
            }),
        ),
        tool(
            "apply_subtitle_default_preset",
            "Set a subtitle track's default style (font, size, weight, colors, outline, box, position, animation) from ANY built-in or custom subtitle preset (or scene composition preset carrying subtitle_default), and optionally batch-update all existing cues on that track.",
            json!({
                "type": "object",
                "required": ["project_path", "preset_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "preset_id": { "type": "string", "description": "Subtitle preset ID/name or SceneCompositionPreset ID/name containing subtitle_default" },
                    "track_id": { "type": "string", "description": "Target subtitle track ID (defaults to the first subtitle track, e.g. 'sub_1')" },
                    "apply_to_existing_cues": { "type": "boolean", "default": false, "description": "When true, batch-updates every existing cue on the target subtitle track with the preset style" }
                }
            }),
        ),
        tool(
            "execute_idempotent_transaction",
            "Execute a multi-step automated timeline edit transaction atomically with idempotent retry deduplication, same-name scene disambiguation, cross-project isolation, and pre-apply human-edit conflict detection. Never silently duplicates or overwrites manual edits.",
            json!({
                "type": "object",
                "required": ["project_path", "steps"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "idempotency_key": { "type": "string", "description": "Optional caller idempotency key (same key + different steps returns an error)" },
                    "expected_project_id": { "type": "string", "description": "Optional project ID guard blocking edits to unrelated same-named projects" },
                    "label": { "type": "string", "default": "自動編集", "description": "Human-readable transaction label" },
                    "source_label": { "type": "string", "default": "CLI / MCP", "description": "Caller label" },
                    "steps": { "type": "array", "items": { "type": "object" }, "description": "Ordered transaction steps" },
                    "expected_target_hashes": { "type": "object", "description": "Optional map of target clip/compound ID to expected pre-edit hash for conflict detection" }
                }
            }),
        ),
        tool(
            "list_edit_transactions",
            "List persisted automated edit transactions (applied, conflicted, undone) recorded on a project timeline.",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" }
                }
            }),
        ),
        tool(
            "undo_edit_transaction",
            "Revert an applied automated edit transaction in one shot. Stops safely if a human edited any touched target after the transaction unless force is true.",
            json!({
                "type": "object",
                "required": ["project_path", "tx_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "tx_id": { "type": "string", "description": "Transaction ID to undo" },
                    "force": { "type": "boolean", "default": false, "description": "When true, overrides post-apply human-edit conflict stop" }
                }
            }),
        ),
        tool(
            "get_bible_context",
            "Resolve effective World Bible settings, adopted revisions, 5-layer casting overrides, intentional exclusions, and provenance for a project/episode/scene/cut. Strictly isolates cross-project entries and excludes restricted/internal notes by default.",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "episode_id": { "type": "string", "description": "Optional episode identifier" },
                    "scene_id": { "type": "string", "description": "Optional scene identifier" },
                    "cut_id": { "type": "string", "description": "Optional cut identifier" },
                    "include_internal": { "type": "boolean", "default": false, "description": "When true, includes internal notes (restricted entries remain excluded)" }
                }
            }),
        ),
        tool(
            "propose_bible_change",
            "Queue a World Bible create/update/adoption/casting-override change proposal with field-level diff preview, idempotent deduplication, and human-edit conflict detection. Never auto-applies changes.",
            json!({
                "type": "object",
                "required": ["project_path", "operation", "payload"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "operation": { "type": "string", "enum": ["create_entry", "update_entry", "set_adoption", "add_casting_override"], "description": "Proposed change kind" },
                    "target_entry_id": { "type": "string", "description": "Target bible entry ID (required for update_entry / set_adoption)" },
                    "target_scope_kind": { "type": "string", "enum": ["series", "project", "episode", "scene", "cut"], "description": "Optional scope level for adoption or casting override" },
                    "target_scope_id": { "type": "string", "description": "Optional scope ID for adoption or casting override" },
                    "base_revision_hash": { "type": "string", "description": "Optional revision hash read by caller for human-edit conflict detection" },
                    "idempotency_key": { "type": "string", "description": "Optional caller idempotency key to prevent duplicate proposals" },
                    "payload": { "type": "object", "description": "Proposed field changes" },
                    "reason": { "type": "string", "default": "", "description": "Human-readable change reason" },
                    "source_label": { "type": "string", "default": "CLI / MCP", "description": "Proposer label" }
                }
            }),
        ),
        tool(
            "list_bible_proposals",
            "List queued World Bible change proposals (pending, conflicted, applied, rejected, undone) including field diffs and conflict details.",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "status": { "type": "string", "enum": ["pending", "conflicted", "applied", "rejected", "undone"], "description": "Optional status filter" }
                }
            }),
        ),
        tool(
            "decide_bible_proposal",
            "Explicitly apply, reject, undo, or rebase_accept a queued World Bible change proposal with strict state-transition and pinned-episode protection guards.",
            json!({
                "type": "object",
                "required": ["project_path", "proposal_id", "decision"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "proposal_id": { "type": "string", "description": "Target proposal ID" },
                    "decision": { "type": "string", "enum": ["apply", "reject", "undo", "rebase_accept"], "description": "Decision action" },
                    "note": { "type": "string", "default": "", "description": "Optional reviewer decision note" },
                    "allow_unpin": { "type": "boolean", "default": false, "description": "Must be true to modify a pinned approved episode adoption" }
                }
            }),
        ),
        tool(
            "preview_bible_external_send",
            "Build a strictly scoped, explicit-allowlist external send preview package for World Bible entries. Defaults to off, never sends automatically, and hard-blocks cross-project and restricted entries.",
            json!({
                "type": "object",
                "required": ["project_path", "selected_entry_ids"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "selected_entry_ids": { "type": "array", "items": { "type": "string" }, "description": "Explicitly approved entry IDs to include in preview" },
                    "include_internal_notes": { "type": "boolean", "default": false, "description": "When true, permits selected internal notes (restricted entries remain blocked)" },
                    "episode_id": { "type": "string", "description": "Optional episode identifier" },
                    "scene_id": { "type": "string", "description": "Optional scene identifier" },
                    "cut_id": { "type": "string", "description": "Optional cut identifier" }
                }
            }),
        ),
        tool(
            "get_compositing_state",
            "Inspect R5 compositing settings persisted on a project sequence: 2.5D depth camera, per-clip depth planes, clip track mattes, and deterministic particle layers.",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" }
                }
            }),
        ),
        tool(
            "set_depth_camera",
            "Configure, partially update, or clear the sequence-wide 2.5D depth camera, depth of field, camera keyframes, and focus keyframes (Issue #496).",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "clear": { "type": "boolean", "default": false, "description": "When true, removes the depth camera from the sequence (cannot be combined with other fields)" },
                    "enabled": { "type": "boolean", "description": "Enable or disable the 2.5D depth camera" },
                    "camera_position": { "type": "array", "items": { "type": "number" }, "description": "Camera position [x, y, z]" },
                    "camera_target": { "type": "array", "items": { "type": "number" }, "description": "Camera look-at target [x, y, z]" },
                    "camera_fov_y_deg": { "type": "number", "description": "Vertical FOV in degrees (1.0..=175.0)" },
                    "camera_roll_deg": { "type": "number", "description": "Camera roll in degrees (finite)" },
                    "dof_enabled": { "type": "boolean", "description": "Enable or disable depth of field blur" },
                    "dof_focus_distance": { "type": "number", "description": "Manual focus distance (0.1..=500.0)" },
                    "dof_focus_range": { "type": "number", "description": "In-focus depth range (0.05..=200.0)" },
                    "dof_blur_radius": { "type": "number", "description": "Maximum DoF blur radius in px (0.0..=24.0)" },
                    "dof_focus_mode": { "type": "string", "enum": ["manual", "follow_target", "follow_clip"], "description": "Auto-focus mode (overridden when focus_keyframes is non-empty)" },
                    "dof_focus_target_clip_id": { "type": "string", "description": "Video clip ID for follow_clip auto-focus (pass null to clear)" },
                    "camera_keyframes": { "type": "array", "items": { "type": "object" }, "description": "Unique-time camera keyframes [{time_ms, position, target, fov_y_deg, roll_deg, easing, bezier}] (pass [] to clear)" },
                    "focus_keyframes": { "type": "array", "items": { "type": "object" }, "description": "Unique-time focus keyframes [{time_ms, focus_distance, focus_range, blur_radius, focus_target_clip_id, easing, bezier}] (pass [] to clear)" }
                }
            }),
        ),
        tool(
            "set_clip_depth_plane",
            "Configure, partially update, or clear the 2.5D depth plane transform (depth_z, offset, scale, tilt, auto_scale_for_depth) on a video clip (Issue #496).",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "clip_id": { "type": "string", "description": "Target video clip ID" },
                    "clear": { "type": "boolean", "default": false, "description": "When true, removes the depth plane from this clip (cannot be combined with other fields)" },
                    "enabled": { "type": "boolean", "description": "Enable or disable this clip depth plane" },
                    "depth_z": { "type": "number", "description": "Depth coordinate (-50.0..=50.0; positive is closer foreground)" },
                    "offset_x": { "type": "number", "description": "World horizontal offset (-20.0..=20.0)" },
                    "offset_y": { "type": "number", "description": "World vertical offset (-20.0..=20.0)" },
                    "scale": { "type": "number", "description": "Plane scale multiplier (0.05..=20.0)" },
                    "rotation_x_deg": { "type": "number", "description": "X tilt angle in degrees (-89.0..=89.0)" },
                    "rotation_y_deg": { "type": "number", "description": "Y tilt angle in degrees (-89.0..=89.0)" },
                    "rotation_z_deg": { "type": "number", "description": "Z roll angle in degrees (-360.0..=360.0)" },
                    "auto_scale_for_depth": { "type": "boolean", "description": "Auto-compensate apparent scale at the reference camera position" }
                }
            }),
        ),
        tool(
            "set_clip_track_matte",
            "Configure, partially update, or clear alpha/luma track matte masking on a video clip using another video clip as the matte source (Issue #497).",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "clip_id": { "type": "string", "description": "Target video clip ID to be masked" },
                    "clear": { "type": "boolean", "default": false, "description": "When true, removes the track matte from this clip (cannot be combined with other fields)" },
                    "matte_clip_id": { "type": "string", "description": "Source video clip ID providing the matte shape (required on create)" },
                    "mode": { "type": "string", "enum": ["alpha", "alpha_inverted", "luma", "luma_inverted"], "default": "alpha", "description": "Alpha or luminance matte mode (normal or inverted)" },
                    "hide_matte_source": { "type": "boolean", "default": true, "description": "Hide the matte source clip itself from final output" },
                    "feather_px": { "type": "number", "default": 0.0, "description": "Matte edge feather radius in px (0.0..=40.0)" },
                    "enabled": { "type": "boolean", "default": true, "description": "Enable or temporarily bypass the track matte while preserving settings" }
                }
            }),
        ),
        tool(
            "upsert_particle_layer",
            "Create or partially update a deterministic Rain or Confetti particle layer with depth ordering, seed, density, wind, and per-interval density overrides (Issue #499).",
            json!({
                "type": "object",
                "required": ["project_path", "id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "id": { "type": "string", "description": "Particle layer ID (explicit ID participates in deterministic seed hashing)" },
                    "name": { "type": "string", "description": "Display name (required when creating a new layer)" },
                    "enabled": { "type": "boolean", "default": true, "description": "Enable or disable the particle layer" },
                    "kind": { "type": "string", "enum": ["rain", "confetti"], "default": "rain", "description": "Particle kind (rain or confetti)" },
                    "depth": { "type": "string", "enum": ["behind", "front"], "default": "front", "description": "Composite behind foreground tracks or in front of all video tracks" },
                    "start_ms": { "type": "integer", "description": "Layer start time in ms (required on create)" },
                    "duration_ms": { "type": "integer", "description": "Layer duration in ms, >= 1 (required on create)" },
                    "seed": { "type": "integer", "default": 42, "description": "Deterministic random seed (u32)" },
                    "density": { "type": "integer", "default": 60, "description": "Base simultaneous particle count (0..=2000)" },
                    "angle_deg": { "type": "number", "default": 12.0, "description": "Fall angle in degrees (-75.0..=75.0)" },
                    "wind_speed": { "type": "number", "default": 0.0, "description": "Horizontal wind speed (-2.0..=2.0)" },
                    "size_px": { "type": "number", "default": 12.0, "description": "Particle size in px (1.0..=120.0)" },
                    "speed": { "type": "number", "default": 1.15, "description": "Fall speed multiplier (0.05..=6.0)" },
                    "opacity": { "type": "number", "default": 0.85, "description": "Particle opacity (0.0..=1.0)" },
                    "color_hex": { "type": "string", "default": "#bfe8ff", "description": "Particle hex color (#RGB/#RRGGBB/#RRGGBBAA; confetti uses its built-in palette for rendering)" },
                    "density_overrides": { "type": "array", "items": { "type": "object" }, "description": "Interval density overrides [{id, start_ms, end_ms, density}] (pass [] to clear)" }
                }
            }),
        ),
        tool(
            "remove_particle_layer",
            "Remove a deterministic particle layer from the project timeline by particle_layer_id (Issue #499).",
            json!({
                "type": "object",
                "required": ["project_path", "particle_layer_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "particle_layer_id": { "type": "string", "description": "ID of the particle layer to remove" }
                }
            }),
        ),
        tool(
            "get_mograph_state",
            "Read-only inspection of parent/child transform hierarchy & anchor points (#486), trim path overlays (#485), and image sequence clip specs (#489) on the project timeline.",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" }
                }
            }),
        ),
        tool(
            "set_clip_parent_anchor",
            "Set or update a video clip's anchor pivot point and/or parent clip relationship (#486), or detach from parent while preserving visual pose at at_time_ms. Validates both anchor and parent (including cycle rejection) upfront before mutating. When both anchor and parent change in one call, applies anchor first then parent (up to 2 undo entries; single-field changes push 1 undo entry). Idempotent when values are unchanged.",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "clip_id": { "type": "string", "description": "Target video clip ID" },
                    "anchor_x": { "type": "number", "description": "Normalized horizontal anchor offset (-2.0..=2.0)" },
                    "anchor_y": { "type": "number", "description": "Normalized vertical anchor offset (-2.0..=2.0)" },
                    "preserve_visual_position": { "type": "boolean", "default": true, "description": "Compensate local position when changing anchor so the clip stays visually in place" },
                    "parent_clip_id": { "type": "string", "description": "Parent video clip ID to follow, or null to unparent (omit to leave unchanged)" },
                    "preserve_visual_pose": { "type": "boolean", "default": true, "description": "Preserve on-screen pose at at_time_ms when attaching or detaching parent" },
                    "unparent_preserving_pose": { "type": "boolean", "default": false, "description": "Shorthand to detach from parent while preserving exact visual pose at at_time_ms" },
                    "at_time_ms": { "type": "integer", "description": "Timeline time in ms for visual pose/position compensation (defaults to clip start_ms)" }
                }
            }),
        ),
        tool(
            "upsert_trim_path",
            "Create or partially update a non-destructive Trim Path vector stroke animation and tip-following marker overlay (#485). Colors must use #RRGGBB or #RRGGBBAA (3-digit #RGB is rejected).",
            json!({
                "type": "object",
                "required": ["project_path", "id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "id": { "type": "string", "description": "Unique trim path overlay ID" },
                    "name": { "type": "string", "description": "Display name (required on create)" },
                    "enabled": { "type": "boolean", "default": true },
                    "start_ms": { "type": "integer", "description": "Start time in ms (required on create)" },
                    "duration_ms": { "type": "integer", "description": "Total display duration in ms >= 1 (required on create)" },
                    "draw_duration_ms": { "type": "integer", "description": "Optional draw completion duration in ms (1..=duration_ms); pass null to clear back to full duration_ms" },
                    "trim_start_pct": { "type": "number", "default": 0.0, "description": "Start fraction (0.0..=1.0)" },
                    "trim_end_pct": { "type": "number", "default": 1.0, "description": "End fraction (0.0..=1.0, >= trim_start_pct)" },
                    "easing": { "type": "string", "enum": ["linear", "ease_in", "ease_out", "ease_in_out", "hold", "cubic_bezier"], "default": "linear" },
                    "bezier": { "type": "array", "items": { "type": "number" }, "description": "[x1, y1, x2, y2] control points when easing='cubic_bezier'" },
                    "anchors": { "type": "array", "items": { "type": "object" }, "description": "2+ anchor objects {x, y, handle_in_x?, handle_in_y?, handle_out_x?, handle_out_y?} within -0.5..=1.5 (required on create)" },
                    "closed": { "type": "boolean", "default": false },
                    "stroke_color_hex": { "type": "string", "default": "#38bdf8", "description": "#RRGGBB or #RRGGBBAA stroke color" },
                    "stroke_width_px": { "type": "number", "default": 8.0, "description": "Stroke width in px (1.0..=200.0)" },
                    "line_cap": { "type": "string", "enum": ["round", "butt", "square"], "default": "round" },
                    "line_join": { "type": "string", "enum": ["round", "miter", "bevel"], "default": "round" },
                    "opacity": { "type": "number", "default": 1.0, "description": "Overlay opacity (0.0..=1.0)" },
                    "dashed": { "type": "boolean", "default": false },
                    "dash_length_px": { "type": "number", "default": 18.0 },
                    "dash_gap_px": { "type": "number", "default": 12.0 },
                    "marker": { "type": "object", "description": "Tip marker patch {kind?: none|arrow|pin|circle|image, size_px?, color_hex?, border_color_hex?, image_path?, orient_to_path?, rotation_offset_deg?, visible_at_start?}" }
                }
            }),
        ),
        tool(
            "remove_trim_path",
            "Remove a trim path overlay from the project timeline by trim_path_id (#485).",
            json!({
                "type": "object",
                "required": ["project_path", "trim_path_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "trim_path_id": { "type": "string", "description": "ID of the trim path overlay to remove" }
                }
            }),
        ),
        tool(
            "import_image_sequence",
            "Import numbered transparent PNG files (via either 'paths' or 'dir_path') in natural numeric order with missing-frame detection as a frame-accurate video clip (#489).",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "clip_id", "name"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "track_id": { "type": "string", "description": "Destination video track ID" },
                    "clip_id": { "type": "string", "description": "Unique new clip ID" },
                    "name": { "type": "string", "description": "Display clip name" },
                    "paths": { "type": "array", "items": { "type": "string" }, "description": "Explicit list of numbered PNG file paths (mutually exclusive with dir_path)" },
                    "dir_path": { "type": "string", "description": "Directory containing numbered PNG files (mutually exclusive with paths)" },
                    "gap_policy": { "type": "string", "enum": ["leave_blank", "hold_previous", "substitute_path"], "default": "leave_blank" },
                    "substitute_path": { "type": "string", "description": "Replacement PNG path when gap_policy='substitute_path'" },
                    "start_frame": { "type": "integer", "default": 0, "description": "Starting timeline frame index" },
                    "placement_mode": { "type": "string", "enum": ["append", "overlay", "exact"], "default": "exact" },
                    "transform": { "type": "object", "description": "Optional initial ClipTransform overrides" }
                }
            }),
        ),
        tool(
            "update_image_sequence",
            "Update an existing image sequence clip's gap handling policy and/or replace or fill a single numbered frame slot without shifting sibling frames (#489). Idempotent when gap_policy and substitute_path are unchanged without frame replacement.",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "clip_id": { "type": "string", "description": "Existing image sequence clip ID" },
                    "gap_policy": { "type": "string", "enum": ["leave_blank", "hold_previous", "substitute_path"] },
                    "substitute_path": { "type": "string", "description": "Replacement PNG path (required when gap_policy='substitute_path' and missing frames remain)" },
                    "replace_frame_number": { "type": "integer", "description": "Frame number to replace/fill (must be paired with replace_frame_path)" },
                    "replace_frame_path": { "type": "string", "description": "Existing replacement PNG path (must be paired with replace_frame_number)" }
                }
            }),
        ),
        tool(
            "export_timeline_png_sequence",
            "Export the timeline (or specified frame range) as a numbered lossless RGBA8 PNG sequence using the exact same renderer as Preview PNG (#489).",
            json!({
                "type": "object",
                "required": ["project_path", "output_dir"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "output_dir": { "type": "string", "description": "Destination folder path" },
                    "prefix": { "type": "string", "default": "frame_", "description": "Filename prefix (no '/', '\\', or '..')" },
                    "start_number": { "type": "integer", "default": 1, "description": "First output frame number" },
                    "pad_width": { "type": "integer", "default": 4, "description": "Zero-padding width (0..=12)" },
                    "width": { "type": "integer", "description": "Optional export width (16..=7680, requires height)" },
                    "height": { "type": "integer", "description": "Optional export height (16..=7680, requires width)" },
                    "start_frame": { "type": "integer", "description": "Optional inclusive start timeline frame index" },
                    "end_frame": { "type": "integer", "description": "Optional exclusive end timeline frame index" },
                    "transparent_background": { "type": "boolean", "default": true },
                    "background_hex": { "type": "string", "description": "Background hex color (#RRGGBB or #RRGGBBAA; 3-digit #RGB is rejected) when transparent_background=false" }
                }
            }),
        ),
        tool(
            "create_compound_clip",
            "Group selected top-level timeline clips into a 1-level nested compound clip definition and proxy clip (#477).",
            json!({
                "type": "object",
                "required": ["project_path", "selections"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "compound_id": { "type": "string", "description": "Optional explicit unique compound clip ID (cannot start with compound://)" },
                    "name": { "type": "string", "description": "Optional display name for the compound clip" },
                    "selections": {
                        "type": "array",
                        "description": "Array of { track_id, clip_id } objects to nest",
                        "items": { "type": "object" }
                    }
                }
            }),
        ),
        tool(
            "place_compound_clip_reference",
            "Place an additional linked (shared-reference) instance of an existing compound clip on a video track (#477).",
            json!({
                "type": "object",
                "required": ["project_path", "compound_id", "target_track_id", "start_ms"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "compound_id": { "type": "string", "description": "Existing compound clip definition ID" },
                    "target_track_id": { "type": "string", "description": "Destination video track ID" },
                    "start_ms": { "type": "integer", "description": "Placement start time in milliseconds" },
                    "clip_id": { "type": "string", "description": "Optional explicit unique proxy clip ID" },
                    "name": { "type": "string", "description": "Optional proxy clip display name" },
                    "usage_label": { "type": "string", "description": "Optional usage note label (e.g., flashback)" },
                    "episode_label": { "type": "string", "description": "Optional episode label for impact inspection" },
                    "scene_settings": { "type": "object", "description": "Optional scene setting references for this instance" }
                }
            }),
        ),
        tool(
            "update_compound_nested_clip",
            "Partially update a leaf clip inside a compound clip definition, propagating to all linked instances and syncing untrimmed proxy durations (#477). Idempotent when unchanged.",
            json!({
                "type": "object",
                "required": ["project_path", "compound_id", "track_id", "clip_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "compound_id": { "type": "string", "description": "Target compound clip definition ID" },
                    "track_id": { "type": "string", "description": "Nested track ID inside the compound clip" },
                    "clip_id": { "type": "string", "description": "Nested leaf clip ID inside the compound track" },
                    "name": { "type": "string", "description": "Updated display name" },
                    "source_path": { "type": "string", "description": "Updated media source path (compound:// is rejected)" },
                    "start_ms": { "type": "integer", "description": "Updated relative start time inside the compound clip (ms)" },
                    "duration_ms": { "type": "integer", "description": "Updated duration inside the compound clip (ms, >= 1)" },
                    "source_in_ms": { "type": "integer", "description": "Updated source trim-in offset (ms)" },
                    "transform": { "type": "object", "description": "Partial ClipTransform patch merged over existing transform" },
                    "adjustment": { "type": "object", "description": "Partial ClipColorAdjustment patch merged over existing adjustment" },
                    "muted": { "type": "boolean", "description": "Mute or unmute this nested clip" },
                    "volume_db": { "type": "number", "description": "Clip volume in dB (-60.0..=24.0)" },
                    "audio_gain_db": { "type": "number", "description": "Clip audio gain in dB (-60.0..=24.0)" },
                    "fit_mode": { "type": "string", "enum": ["cover", "contain", "auto"], "description": "Clip fit mode" },
                    "scene_settings": { "type": "object", "description": "Scene setting references (pass null to clear)" }
                }
            }),
        ),
        tool(
            "manage_compound_clip",
            "Inspect usages (read-only), unlink a single shared instance into an independent definition (or rename in place when usage_count==1), or decompose a proxy clip back into flat clips (#477).",
            json!({
                "type": "object",
                "required": ["project_path", "action"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "action": { "type": "string", "enum": ["inspect_usages", "unlink", "decompose"] },
                    "compound_id": { "type": "string", "description": "Required for action='inspect_usages'" },
                    "track_id": { "type": "string", "description": "Host track ID (required for 'unlink' and 'decompose')" },
                    "clip_id": { "type": "string", "description": "Proxy clip ID (required for 'unlink' and 'decompose')" },
                    "new_name": { "type": "string", "description": "Optional name for the unlinked/renamed definition ('unlink' only)" }
                }
            }),
        ),
        tool(
            "set_layer_mask_options",
            "Partially update Photo layer mask disabled and/or inverted flags (#627). Rejects locked layers even for identical values; idempotent no-op for unlocked identical values.",
            json!({
                "type": "object",
                "required": ["project_path", "layer_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "layer_id": { "type": "string", "description": "Target Photo layer ID" },
                    "mask_disabled": { "type": "boolean", "description": "Temporarily disable layer mask rendering" },
                    "mask_inverted": { "type": "boolean", "description": "Invert layer mask alpha" }
                }
            }),
        ),
        tool(
            "upsert_custom_lut",
            "Register or update an Adobe/Iridas .cube 3D/1D LUT, and optionally apply it to a top-level video clip. Rejects built-in LUT ID collisions; idempotent when unchanged.",
            json!({
                "type": "object",
                "required": ["project_path", "lut_id", "cube_text"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "lut_id": { "type": "string", "description": "Unique custom LUT ID (must not collide with built-in LUT IDs)" },
                    "title": { "type": "string", "description": "Optional fallback title (.cube TITLE takes precedence; falls back to lut_id)" },
                    "cube_text": { "type": "string", "description": "Full .cube 3D or 1D LUT text content" },
                    "apply_to_clip_id": { "type": "string", "description": "Optional top-level video clip ID to apply this LUT to" },
                    "intensity": { "type": "number", "description": "LUT blend intensity (0.0..=1.0, requires apply_to_clip_id)" },
                    "bypassed": { "type": "boolean", "description": "Bypass flag for the clip LUT binding (requires apply_to_clip_id)" }
                }
            }),
        ),
        tool(
            "delete_custom_lut",
            "Delete a registered custom LUT and clear selected_lut_id from all referencing top-level clips. Rejects unknown IDs, built-in IDs, and LUTs still referenced inside compound clips.",
            json!({
                "type": "object",
                "required": ["project_path", "lut_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "lut_id": { "type": "string", "description": "Registered custom LUT ID to delete" }
                }
            }),
        ),
        tool(
            "set_track_voice_cleanup",
            "Configure or clear Fairlight Voice Cleanup on an audio/video track or 'master' bus with optional preset initialization and per-field overrides. Idempotent when unchanged.",
            json!({
                "type": "object",
                "required": ["project_path", "track_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "track_id": { "type": "string", "description": "Target audio/video track ID or 'master'" },
                    "clear": { "type": "boolean", "description": "Set true to remove voice cleanup (mutually exclusive with other settings)" },
                    "preset_id": { "type": "string", "enum": ["custom", "interview_indoor", "outdoor_wind", "narration_deess", "room_hum_50hz", "podcast_clarity"] },
                    "enabled": { "type": "boolean" },
                    "bypassed": { "type": "boolean" },
                    "voice_isolation_pct": { "type": "number", "description": "Voice isolation amount (0.0..=100.0)" },
                    "rumble_cut_hz": { "type": "integer", "description": "High-pass cutoff frequency (0 to disable, or 20..=220 Hz)" },
                    "de_esser_reduction_db": { "type": "number", "description": "De-esser reduction in dB (0.0..=12.0)" },
                    "de_esser_freq_hz": { "type": "integer", "description": "De-esser center frequency in Hz (4000..=10000)" },
                    "hum_removal_mode": { "type": "string", "enum": ["off", "50hz_east_jp", "60hz_west_jp"] },
                    "clarity_boost_db": { "type": "number", "description": "Speech clarity boost in dB (0.0..=6.0)" }
                }
            }),
        ),
        tool(
            "get_clip_keyer_tracking_state",
            "Read-only inspection of Chroma/Luma keyer, motion tracking, tracked mosaic/blur, pin attachments, manual overrides, and camera stabilization for a single video clip (or the entire sequence when clip_id is omitted). Includes resolve_track_pin_for_clip (explicit and reverse target_clip_id).",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "clip_id": { "type": "string", "description": "Optional top-level video clip ID to inspect" }
                }
            }),
        ),
        tool(
            "set_clip_keyer",
            "Set, partially update, or clear Chroma/Luma keyer settings (#445) on a top-level video clip (strict #RRGGBB key_color_hex, spill suppression, edge choke/feather, invert, bypass). Idempotent when unchanged or clearing an already-unset keyer.",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "clip_id": { "type": "string", "description": "Target top-level video clip ID" },
                    "clear": { "type": "boolean", "description": "Set true to remove the keyer (mutually exclusive with other settings)" },
                    "enabled": { "type": "boolean" },
                    "mode": { "type": "string", "enum": ["chroma", "luma"] },
                    "key_color_hex": { "type": "string", "description": "Strict #RRGGBB chroma key color (case-insensitive)" },
                    "similarity": { "type": "number", "description": "Chroma distance radius (0.0..=1.0)" },
                    "smoothness": { "type": "number", "description": "Chroma transition width (0.0..=1.0)" },
                    "spill_suppression": { "type": "number", "description": "Key-color despill strength (0.0..=1.0)" },
                    "luma_mode": { "type": "string", "enum": ["black", "white", "band"] },
                    "luma_min": { "type": "number", "description": "Lower Rec.709 luminance threshold (0.0..=1.0)" },
                    "luma_max": { "type": "number", "description": "Upper Rec.709 luminance threshold (0.0..=1.0; >= luma_min in band mode)" },
                    "luma_softness": { "type": "number", "description": "Luma edge softness (0.0..=1.0)" },
                    "invert": { "type": "boolean" },
                    "edge_choke": { "type": "number", "description": "Matte shrink (>0) or expand (<0) within [-1.0, 1.0]" },
                    "edge_feather": { "type": "number", "description": "Alpha matte blur radius (0.0..=1.0)" },
                    "bypassed": { "type": "boolean" }
                }
            }),
        ),
        tool(
            "set_clip_motion_tracking",
            "Set, partially update, or clear motion tracking, tracked mosaic/blur, pin attachments, partial-interval manual overrides (#487), and stabilization settings on a top-level video clip. Top-level manual_overrides replaces motion_track.manual_overrides while preserving automatic points ([] clears all overrides). Idempotent when unchanged.",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "clip_id": { "type": "string", "description": "Target top-level video clip ID" },
                    "clear": { "type": "boolean", "description": "Remove all motion tracking, pin, and stabilization data (mutually exclusive)" },
                    "clear_motion_track": { "type": "boolean", "description": "Remove motion_track only, preserving stabilization and pin" },
                    "clear_stabilization": { "type": "boolean", "description": "Remove stabilization only, preserving motion_track and pin" },
                    "clear_pin": { "type": "boolean", "description": "Remove pin only, preserving motion_track and stabilization" },
                    "motion_track": { "type": "object", "description": "Partial ClipMotionTrackSpec patch (enabled, bypassed, region, ref_width, ref_height, points, attachment, manual_overrides)" },
                    "manual_overrides": { "type": "array", "items": { "type": "object" }, "description": "Replaces motion_track.manual_overrides while preserving points; pass [] to clear all overrides" },
                    "stabilization": { "type": "object", "description": "Partial ClipStabilizationSpec patch (enabled, bypassed, mode, smoothing_kernel, strength, camera_lock, auto_crop, max_zoom, ref_width, ref_height, samples)" },
                    "pin": { "type": "object", "description": "MotionTrackPinSpec linking this clip to another top-level video clip's motion track" }
                }
            }),
        ),
        tool(
            "analyze_clip_motion_track",
            "Run real FFmpeg frame-decoded 2D motion tracking analysis on a top-level video clip and persist tracked points into .sht (#450). Preserves existing stabilization and pin; replaces motion_track with the new analysis.",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "clip_id": { "type": "string", "description": "Target top-level video clip ID" },
                    "region": { "type": "object", "description": "Initial tracking box { x, y, width, height } (width/height >= 2)" },
                    "ref_width": { "type": "integer", "description": "Reference coordinate width (16..=16384, default timeline width)" },
                    "ref_height": { "type": "integer", "description": "Reference coordinate height (16..=16384, default timeline height)" },
                    "search_radius": { "type": "integer", "description": "Template search radius in reference pixels (8..=128, default 32)" },
                    "attachment": { "type": "object", "description": "Optional MotionTrackAttachmentSpec applied to the analyzed track" }
                }
            }),
        ),
        tool(
            "analyze_clip_stabilization",
            "Run real FFmpeg frame-decoded camera shake analysis on a top-level video clip and persist stabilization samples and zoom metrics into .sht. Preserves existing motion_track and pin.",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "clip_id": { "type": "string", "description": "Target top-level video clip ID" },
                    "mode": { "type": "string", "enum": ["perspective", "translation", "camera_lock"] },
                    "smoothing_kernel": { "type": "string", "enum": ["gaussian", "moving_average"] },
                    "strength": { "type": "number", "description": "Stabilization strength (0.0..=100.0, default 65.0)" },
                    "camera_lock": { "type": "boolean" },
                    "auto_crop": { "type": "boolean" },
                    "max_zoom": { "type": "number", "description": "Maximum auto-crop zoom (1.0..=2.5, default 1.25)" }
                }
            }),
        ),
        tool(
            "get_clip_advanced_color",
            "Read-only inspection of DaVinci-style ClipAdvancedColorSpec (film_look, node_graph, hsl_qualifier, color_curves, power_window, lut) for a single top-level video clip or all clips when clip_id is omitted. Includes has_active_effect, has_animated_grain, and LUT resolution status.",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "clip_id": { "type": "string", "description": "Optional top-level video clip ID to inspect" }
                }
            }),
        ),
        tool(
            "set_clip_advanced_color",
            "Set, partially update, individually clear (clear_*), or fully clear (clear: true) the 6 backend-persisted ClipAdvancedColorSpec stages on a top-level video clip with strict validation, Undo/Redo, empty-entry pruning, and idempotent no-op when unchanged.",
            json!({
                "type": "object",
                "required": ["project_path", "clip_id"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "clip_id": { "type": "string", "description": "Target top-level video clip ID" },
                    "clear": { "type": "boolean", "description": "Set true to remove all advanced color stages (mutually exclusive)" },
                    "clear_film_look": { "type": "boolean" },
                    "clear_node_graph": { "type": "boolean" },
                    "clear_hsl_qualifier": { "type": "boolean" },
                    "clear_color_curves": { "type": "boolean" },
                    "clear_power_window": { "type": "boolean" },
                    "clear_lut": { "type": "boolean" },
                    "film_look": { "type": "object", "description": "Partial FilmLookSpec patch (halation, bloom, grain, warmth, shadow_fade, vignette, split_tone, monochrome, preset_id)" },
                    "node_graph": { "type": "object", "description": "ColorNodeGraphSpec (version, topology, nodes, selected_node_id, active_template_id; max 8 nodes, unique IDs, primary node required when non-empty)" },
                    "hsl_qualifier": { "type": "object", "description": "Partial HslQualifierSpec patch (hue/sat/lum key ranges, invert, show_matte_overlay, grade)" },
                    "color_curves": { "type": "object", "description": "Partial ColorCurvesSpec patch (enabled, preset_id, hue_vs_hue, hue_vs_sat, hue_vs_lum, lum_vs_sat)" },
                    "power_window": { "type": "object", "description": "Partial PowerWindowSpec patch (shape, center, radius, rotation_deg, feather, invert, show_mask_overlay, grade)" },
                    "lut": { "type": "object", "description": "Partial ClipLutSpec patch (selected_lut_id validated against builtin/custom LUTs, intensity 0.0..=1.0, bypassed)" }
                }
            }),
        ),
        tool(
            "get_cel_timesheet",
            "Read-only inspection of the project's CelTimesheetSpec (fps, total_frames, layers, cells, exposures), with optional Toei XDTS v5 text export preview (include_xdts: true) and step-evaluated frame hits (evaluate_frame).",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "include_xdts": { "type": "boolean", "description": "Include Toei XDTS v5 text export preview when a timesheet is present" },
                    "evaluate_frame": { "type": "integer", "description": "Optional 0-based frame index to evaluate via step selection" }
                }
            }),
        ),
        tool(
            "set_cel_timesheet",
            "Set, import from Toei XDTS v5 text (xdts_text with optional cell_assets override; accepts SYMBOL_NULL_CELL and NULL blank markers), or clear (clear: true) the project CelTimesheetSpec with strict validation, Undo/Redo, .sht persistence, and idempotent no-op.",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "clear": { "type": "boolean", "description": "Set true to clear cel_timesheet (mutually exclusive)" },
                    "timesheet": { "type": "object", "description": "Full CelTimesheetSpec object { fps, total_frames, layers }" },
                    "xdts_text": { "type": "string", "description": "Toei XDTS v5 text (with or without exchangeDigitalTimeSheet Save Data header)" },
                    "cell_assets": { "type": "object", "description": "Optional map of layer_id -> { cell_key: asset_path } used with xdts_text" }
                }
            }),
        ),
        tool(
            "set_subtitle_karaoke",
            "Set, partially update, or clear KaraokeSubtitleSpec on a single subtitle cue (scope: 'cue') or as the project-wide default (scope: 'default', optional apply_to_existing_cues). Enforces strict lowercase #rrggbb hex and renderer-exact numeric bounds with Undo/Redo and idempotency.",
            json!({
                "type": "object",
                "required": ["project_path", "scope"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "scope": { "type": "string", "enum": ["cue", "default"], "description": "Target scope: 'cue' (single cue) or 'default' (project-wide default)" },
                    "track_id": { "type": "string", "description": "Subtitle track ID for scope='cue' (defaults to 'sub_1')" },
                    "cue_id": { "type": "string", "description": "Subtitle cue ID (required for scope='cue', forbidden for scope='default')" },
                    "apply_to_existing_cues": { "type": "boolean", "description": "For scope='default' only: also overwrite all existing subtitle cues" },
                    "clear": { "type": "boolean", "description": "Set true to clear karaoke configuration (mutually exclusive)" },
                    "karaoke": { "type": "object", "description": "Partial KaraokeSubtitleSpec patch (karaoke_mode, active_highlight_color, active_pill_color, active_pill_opacity, active_scale, active_glow_color, passed_color, unreached_opacity, font_weight, letter_spacing_em, box_border_color, box_border_radius_px, custom_token_weights, preset_id)" }
                }
            }),
        ),
        tool(
            "apply_aspect_reframe",
            "Inspect (dry_run: true) or apply (dry_run: false) a multi-aspect video reframe plan (16:9, 9:16, 1:1, 4:5, or custom even-normalized 16..=7680 dimensions) with cover_crop, blur_fill, or contain_letterbox framing and subtitle safe-margin reflow. Guards compound clips, preserves edit_transactions, prevents duplicate __reframe_blur_bg backdrops/ramps, and supports Undo/Redo.",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string", "description": "Target .sht project path" },
                    "preset": { "type": "string", "enum": ["16:9", "9:16", "1:1", "4:5", "custom"], "description": "Target aspect ratio preset (16:9=1920x1080, 9:16=1080x1920, 1:1=1080x1080, 4:5=1080x1350)" },
                    "width": { "type": "integer", "description": "Target width (16..=7680, rounded even); required for custom, allowed if matching non-custom preset" },
                    "height": { "type": "integer", "description": "Target height (16..=7680, rounded even); required for custom, allowed if matching non-custom preset" },
                    "reframe_mode": { "type": "string", "enum": ["cover_crop", "blur_fill", "contain_letterbox"], "default": "blur_fill" },
                    "subtitle_safe_reflow": { "type": "boolean", "default": true },
                    "dry_run": { "type": "boolean", "default": false, "description": "When true, return planned dimensions, backdrop insertion, and reflowed subtitles without mutating .sht" }
                }
            }),
        ),
    ]
}

fn tool(name: &str, description: &str, input_schema: Value) -> McpToolDescriptor {
    McpToolDescriptor {
        name: name.to_string(),
        description: description.to_string(),
        input_schema,
    }
}

/// Intentional backwards-compatible wrapper or alias parameter keys accepted by
/// `src-tauri/src/headless/` in addition to each tool's primary `inputSchema.properties`.
pub fn extra_accepted_tool_keys(tool_name: &str) -> &'static [&'static str] {
    match tool_name {
        "add_layer" => &["font_size_px"],
        "add_text_layer" | "add_shape_layer" => &["spec"],
        "rename_layer" => &["name"],
        "set_layer_transform" | "update_clip_transform" => &["transform"],
        "add_layer_effect" => &["effect", "kind", "width_px", "radius_px"],
        "update_layer" => &["color_adjust"],
        "apply_adjustment" | "update_clip_adjustment" | "upsert_adjustment_clip" => &["adjustment"],
        "apply_crop" => &["crop"],
        "append_layer_brush_stroke" => &["stroke"],
        "add_timeline_clip" => &["clip", "audio_gain_db", "fade_in_ms", "fade_out_ms"],
        "append_media_clips" => &["items"],
        "set_clip_transition" | "set_styled_transition" => &["transition"],
        "upsert_clip_keyframe" => &["keyframe"],
        "add_clip_effect" => &["effect"],
        "upsert_ducking_rule" => &["rule"],
        "upsert_subtitle_cue" => &["cue"],
        "set_audio_split_edit" => &["edit"],
        "set_clip_speed_ramp" => &["ramp"],
        "add_timeline_marker" => &["marker"],
        "apply_preset_to_clip" => &["preset_name"],
        "detect_audio_beats_to_markers" => &["audio_path"],
        "save_custom_macro" => &["macro_input"],
        "save_scene_composition_preset" => &["preset"],
        _ => &[],
    }
}

/// Returns all accepted top-level parameter keys for an MCP tool (its declared
/// `inputSchema.properties` plus any backwards-compatible aliases/wrappers).
pub fn accepted_tool_keys(descriptor: &McpToolDescriptor) -> Vec<String> {
    let mut keys: Vec<String> = descriptor
        .input_schema
        .get("properties")
        .and_then(Value::as_object)
        .map(|props| props.keys().cloned().collect())
        .unwrap_or_default();
    for &extra in extra_accepted_tool_keys(&descriptor.name) {
        if !keys.iter().any(|existing| existing == extra) {
            keys.push(extra.to_string());
        }
    }
    keys.sort();
    keys
}

/// Rejects any unknown or misspelled top-level parameter key on an MCP tool call,
/// returning a fuzzy "did you mean ...?" suggestion and the accepted parameter list.
pub fn validate_tool_unknown_keys(
    descriptor: &McpToolDescriptor,
    args: &Map<String, Value>,
) -> Result<(), AgentBridgeError> {
    let accepted = accepted_tool_keys(descriptor);
    let mut incoming: Vec<&str> = args.keys().map(String::as_str).collect();
    incoming.sort_unstable();

    for key in incoming {
        if !accepted.iter().any(|allowed| allowed == key) {
            let schema_keys: Vec<&str> = descriptor
                .input_schema
                .get("properties")
                .and_then(Value::as_object)
                .map(|props| props.keys().map(String::as_str).collect())
                .unwrap_or_default();
            return Err(AgentBridgeError::InvalidRequest(
                format_unknown_parameter_hint(
                    &format!("tool '{}'", descriptor.name),
                    key,
                    &schema_keys,
                ),
            ));
        }
    }
    Ok(())
}

fn schema_json_type_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

/// Validates incoming top-level tool arguments against the tool's declared
/// `inputSchema` (both unknown keys and primitive/composite JSON types) before
/// any handler logic or state mutation runs.
pub fn validate_tool_arguments_against_schema(
    descriptor: &McpToolDescriptor,
    args: &Map<String, Value>,
) -> Result<(), AgentBridgeError> {
    validate_tool_unknown_keys(descriptor, args)?;

    let Some(properties) = descriptor
        .input_schema
        .get("properties")
        .and_then(Value::as_object)
    else {
        return Ok(());
    };

    let mut incoming: Vec<&str> = args.keys().map(String::as_str).collect();
    incoming.sort_unstable();

    for key in incoming {
        let Some(value) = args.get(key) else {
            continue;
        };
        if value.is_null() {
            continue;
        }
        let Some(prop_schema) = properties.get(key) else {
            continue;
        };
        let Some(expected_type) = prop_schema.get("type").and_then(Value::as_str) else {
            continue;
        };
        let (ok, expected_label) = match expected_type {
            "boolean" => (value.is_boolean(), "a boolean (true or false)"),
            "integer" => (value.as_u64().is_some(), "a non-negative integer"),
            "number" => (value.as_f64().is_some_and(f64::is_finite), "a number"),
            "string" => (
                value.is_string() || (key == "easing" && value.is_object()),
                "a string",
            ),
            "array" => (value.is_array(), "an array"),
            "object" => (
                value.is_object() || (key == "curve" && value.is_string()),
                "a JSON object",
            ),
            _ => (true, expected_type),
        };
        if !ok {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "parameter '{key}' must be {expected_label}, got {} {value}",
                schema_json_type_name(value)
            )));
        }
    }

    Ok(())
}
