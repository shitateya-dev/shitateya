pub mod mcp_protocol;
pub use mcp_protocol::{
    build_initialize_response, build_tool_call_error, build_tool_call_success,
    build_tools_list_response, jsonrpc_error, jsonrpc_result, parse_mcp_message, FileFingerprint,
    McpRequestKind, ParsedMcpMessage, MCP_PROTOCOL_VERSION,
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use thiserror::Error;

#[derive(Debug, Clone, Error, PartialEq, Eq)]
pub enum AgentBridgeError {
    #[error("Invalid agent bridge request: {0}")]
    InvalidRequest(String),
    #[error("Sync channel failure: {0}")]
    SyncFailure(String),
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
            "Create a new non-destructive Shitateya project JSON with default Photo canvas and Timeline tracks",
            json!({
                "type": "object",
                "required": ["project_path", "name"],
                "properties": {
                    "project_path": { "type": "string", "description": "Destination path for the project JSON file" },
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
            "Read a project JSON and inspect its canvas, layers, adjustments, crop, and timeline state",
            json!({
                "type": "object",
                "required": ["project_path"],
                "properties": {
                    "project_path": { "type": "string" }
                }
            }),
        ),
        tool(
            "add_layer",
            "Add a non-destructive layer (image, adjustment, text, solid_fill) to the project and persist",
            json!({
                "type": "object",
                "required": ["project_path", "name"],
                "properties": {
                    "project_path": { "type": "string" },
                    "name": { "type": "string" },
                    "kind": { "type": "string", "enum": ["image", "adjustment", "text", "solid_fill"], "default": "image" },
                    "source_path": { "type": "string" }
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
                    "blend_mode": { "type": "string", "enum": ["normal", "multiply", "screen", "overlay", "darken", "lighten"] },
                    "locked": { "type": "boolean" },
                    "adjustment": { "type": "object" }
                }
            }),
        ),
        tool(
            "apply_adjustment",
            "Apply master non-destructive color adjustments (exposure, contrast, highlights, shadows, saturation, temperature, tint, sharpness, vignette)",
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
                    "vignette": { "type": "number" }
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
            "Add a video, audio (bgm/ambient/sfx), or lyrics track to the project timeline",
            json!({
                "type": "object",
                "required": ["project_path", "id", "name", "kind"],
                "properties": {
                    "project_path": { "type": "string" },
                    "id": { "type": "string" },
                    "name": { "type": "string" },
                    "kind": { "type": "string", "enum": ["video", "audio_bgm", "audio_ambient", "audio_sfx", "lyrics"] }
                }
            }),
        ),
        tool(
            "add_timeline_clip",
            "Add a photo, video, or audio clip to a timeline track with optional transform, color adjustment, and transition",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "id", "name", "source_path", "start_ms", "duration_ms"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "id": { "type": "string" },
                    "name": { "type": "string" },
                    "source_path": { "type": "string" },
                    "start_ms": { "type": "integer" },
                    "duration_ms": { "type": "integer" },
                    "source_in_ms": { "type": "integer", "default": 0 },
                    "volume_db": { "type": "number", "default": 0.0 },
                    "muted": { "type": "boolean", "default": false },
                    "transform": { "type": "object" },
                    "adjustment": { "type": "object" },
                    "transition_in": { "type": "object" }
                }
            }),
        ),
        tool(
            "update_clip_transform",
            "Update crop, zoom, pan, and opacity of a timeline clip",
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
            "Switch active timeline audio mix preset (full_mix, music_only, voice_only) non-destructively",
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
            "upsert_lyrics_cue",
            "Create or update a timed lyrics/subtitle cue on a lyrics track",
            json!({
                "type": "object",
                "required": ["project_path", "track_id", "id", "start_ms", "end_ms", "text"],
                "properties": {
                    "project_path": { "type": "string" },
                    "track_id": { "type": "string" },
                    "id": { "type": "string" },
                    "start_ms": { "type": "integer" },
                    "end_ms": { "type": "integer" },
                    "text": { "type": "string" }
                }
            }),
        ),
        tool(
            "export_image",
            "Render the current Photo composite and write PNG, JPEG, or WebP output to disk",
            json!({
                "type": "object",
                "required": ["project_path", "output_path"],
                "properties": {
                    "project_path": { "type": "string" },
                    "output_path": { "type": "string" },
                    "format": { "type": "string", "enum": ["png", "jpeg", "webp"], "default": "png" }
                }
            }),
        ),
        tool(
            "export_video",
            "Export the project timeline to MP4 via FFmpeg with selected audio mix preset and lyrics toggle",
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
                    "include_lyrics": { "type": "boolean", "default": true }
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
