//! Shared strict JSON parameter parsing, schema validation, and response helpers
//! used across all headless MCP domain modules.

use std::collections::HashMap;
use std::sync::OnceLock;

use serde_json::{json, Map, Value};
use shitateya_core::app::CoreError;
use shitateya_core::features::agent_bridge::domain::{
    default_mcp_tools, format_out_of_range_hint, format_unknown_parameter_hint,
    validate_tool_arguments_against_schema, AgentBridgeError, McpToolDescriptor,
};
use shitateya_core::features::project::application::flows::ProjectSnapshot;
use shitateya_core::features::timeline::domain::{AudioMixPreset, TimelineSequence};
use shitateya_core::shared::font_catalog::FontResolution;

pub(super) fn attach_font_diagnostics(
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

pub(super) fn project_bundle_response(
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

pub(super) fn validate_f64_range(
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

pub(super) fn strict_choice<'a>(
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

pub(super) fn strict_unsigned(
    map: &Map<String, Value>,
    key: &str,
) -> Result<Option<u64>, AgentBridgeError> {
    let Some(value) = map.get(key) else {
        return Ok(None);
    };
    value.as_u64().map(Some).ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "{key} must be a non-negative integer (got {value})"
        ))
    })
}

pub(super) fn strict_number(
    map: &Map<String, Value>,
    key: &str,
) -> Result<Option<f64>, AgentBridgeError> {
    let Some(value) = map.get(key) else {
        return Ok(None);
    };
    value.as_f64().map(Some).ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!("{key} must be a number (got {value})"))
    })
}

pub(super) fn mcp_tool_descriptors() -> &'static HashMap<String, McpToolDescriptor> {
    static CACHE: OnceLock<HashMap<String, McpToolDescriptor>> = OnceLock::new();
    CACHE.get_or_init(|| {
        default_mcp_tools()
            .into_iter()
            .map(|descriptor| (descriptor.name.clone(), descriptor))
            .collect()
    })
}

pub(super) fn validate_known_tool_arguments(
    tool_name: &str,
    args: &Map<String, Value>,
) -> Result<(), AgentBridgeError> {
    if let Some(descriptor) = mcp_tool_descriptors().get(tool_name) {
        validate_tool_arguments_against_schema(descriptor, args)?;
    }
    Ok(())
}

pub(super) fn json_type_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

pub(super) fn validate_object_keys(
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

pub(super) fn required_str<'a>(
    map: &'a Map<String, Value>,
    key: &str,
) -> Result<&'a str, AgentBridgeError> {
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

pub(super) fn opt_str<'a>(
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

pub(super) fn required_u32(map: &Map<String, Value>, key: &str) -> Result<u32, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Err(AgentBridgeError::InvalidRequest(format!(
            "Missing required unsigned integer '{key}'"
        ))),
        Some(_) => opt_u32(map, key)?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("Missing required unsigned integer '{key}'"))
        }),
    }
}

pub(super) fn opt_u32(
    map: &Map<String, Value>,
    key: &str,
) -> Result<Option<u32>, AgentBridgeError> {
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

pub(super) fn required_f64(map: &Map<String, Value>, key: &str) -> Result<f64, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Err(AgentBridgeError::InvalidRequest(format!(
            "Missing required numeric argument '{key}'"
        ))),
        Some(_) => opt_f64(map, key)?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("Missing required numeric argument '{key}'"))
        }),
    }
}

pub(super) fn opt_f64(
    map: &Map<String, Value>,
    key: &str,
) -> Result<Option<f64>, AgentBridgeError> {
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

pub(super) fn required_bool(map: &Map<String, Value>, key: &str) -> Result<bool, AgentBridgeError> {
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

pub(super) fn opt_bool(
    map: &Map<String, Value>,
    key: &str,
) -> Result<Option<bool>, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(flag)) => Ok(Some(*flag)),
        Some(other) => Err(AgentBridgeError::InvalidRequest(format!(
            "parameter '{key}' must be a boolean (true or false), got {} {other}",
            json_type_name(other)
        ))),
    }
}

pub(super) fn opt_object<'a>(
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

pub(super) fn opt_array<'a>(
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

pub(super) fn req_string_vec(
    map: &Map<String, Value>,
    key: &str,
) -> Result<Vec<String>, AgentBridgeError> {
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

pub(super) fn opt_string_vec(
    map: &Map<String, Value>,
    key: &str,
) -> Result<Vec<String>, AgentBridgeError> {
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

pub(super) fn parse_mix_preset(key: &str) -> Result<AudioMixPreset, AgentBridgeError> {
    match key {
        "full_mix" => Ok(AudioMixPreset::FullMix),
        "music_only" => Ok(AudioMixPreset::MusicOnly),
        "voice_only" => Ok(AudioMixPreset::VoiceOnly),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid audio mix preset '{other}'"
        ))),
    }
}
