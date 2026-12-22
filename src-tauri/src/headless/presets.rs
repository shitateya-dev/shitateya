//! Preset library, custom macros, JSON import/export, and clip preset application MCP tools.

use std::collections::BTreeMap;

use serde_json::{json, Map, Value};
use shitateya_core::features::agent_bridge::domain::AgentBridgeError;
use shitateya_core::features::presets::application::flows::PresetSearchQuery;
use shitateya_core::features::presets::domain::{
    CubicBezierCurve, CustomMacroInput, PresetCategory, PresetColorTemplate, PresetEffectTemplate,
    PresetKeyframeTemplate, PresetMaskTemplate, PresetParamValue, PresetSubtitleTemplate,
    PresetTuningOverrides,
};

use super::args::{
    json_type_name, opt_bool, opt_object, opt_str, opt_string_vec, opt_u32,
    project_bundle_response, required_str, validate_object_keys,
};
use super::ShitateyaMcpExecutor;

pub(super) fn try_execute_stateless(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "list_presets" => executor.tool_list_presets(args),
        "tune_preset" => executor.tool_tune_preset(args),
        "save_custom_macro" => executor.tool_save_custom_macro(args),
        "duplicate_preset" => executor.tool_duplicate_preset(args),
        "delete_preset" => executor.tool_delete_preset(args),
        "export_preset_json" => executor.tool_export_preset_json(args),
        "import_preset_json" => executor.tool_import_preset_json(args),
        _ => return None,
    })
}

pub(super) fn try_execute(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    project_path: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "apply_preset_to_clip" => executor.tool_apply_preset_to_clip(project_path, args),
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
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
