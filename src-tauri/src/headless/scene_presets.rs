//! General N-slot Scene Composition Preset & Subtitle Default Preset MCP tools:
//! `list_scene_composition_presets`, `save_scene_composition_preset`,
//! `capture_timeline_range_as_scene_preset`, `apply_scene_composition_preset`,
//! and `apply_subtitle_default_preset`.

use serde_json::{json, Map, Value};
use shitateya_core::app::CoreError;
use shitateya_core::features::agent_bridge::domain::AgentBridgeError;
use shitateya_core::features::presets::domain::{PresetError, SceneCompositionPreset};

use super::args::{
    opt_bool, opt_object, opt_str, opt_string_vec, opt_u32, project_bundle_response,
    req_string_vec, required_str, required_u32,
};
use super::ShitateyaMcpExecutor;

pub(super) fn try_execute_stateless(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "list_scene_composition_presets" => executor.tool_list_scene_composition_presets(args),
        "save_scene_composition_preset" => executor.tool_save_scene_composition_preset(args),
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
        "capture_timeline_range_as_scene_preset" => {
            executor.tool_capture_timeline_range_as_scene_preset(project_path, args)
        }
        "apply_scene_composition_preset" => {
            executor.tool_apply_scene_composition_preset(project_path, args)
        }
        "apply_subtitle_default_preset" => {
            executor.tool_apply_subtitle_default_preset(project_path, args)
        }
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_list_scene_composition_presets(
        &self,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let text = opt_str(args, "text")?;
        let tag = opt_str(args, "tag")?;
        let builtin_only = opt_bool(args, "builtin_only")?.unwrap_or(false);
        let custom_only = opt_bool(args, "custom_only")?.unwrap_or(false);
        let presets = self
            .app
            .search_scene_composition_presets(text, tag, builtin_only, custom_only)
            .map_err(map_scene_preset_error)?;
        Ok(json!({
            "preset_count": presets.len(),
            "presets": presets,
        }))
    }

    fn tool_save_scene_composition_preset(
        &self,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let preset_val = match opt_object(args, "preset")? {
            Some(obj) => Value::Object(obj.clone()),
            None => Value::Object(args.clone()),
        };
        let preset: SceneCompositionPreset = serde_json::from_value(preset_val).map_err(|err| {
            AgentBridgeError::InvalidRequest(format!(
                "Invalid SceneCompositionPreset JSON specification: {err}"
            ))
        })?;
        let saved = self
            .app
            .save_scene_composition_preset(preset)
            .map_err(map_scene_preset_error)?;
        Ok(json!({
            "preset_id": saved.id,
            "preset": saved,
        }))
    }

    fn tool_capture_timeline_range_as_scene_preset(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let start_ms = required_u32(args, "start_ms")?;
        let end_ms = required_u32(args, "end_ms")?;
        let id = required_str(args, "id")?.to_string();
        let name = required_str(args, "name")?.to_string();
        let description = opt_str(args, "description")?
            .unwrap_or_default()
            .to_string();
        let tags = opt_string_vec(args, "tags")?;

        let project_id = self.ensure_loaded(project_path)?;
        let preset = self
            .app
            .capture_timeline_range_as_scene_preset(
                &project_id,
                start_ms,
                end_ms,
                id,
                name,
                description,
                tags,
            )
            .map_err(|err| match err {
                CoreError::Preset(_) => map_scene_preset_error(err),
                other => self.map_core_error(&project_id, other),
            })?;

        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "preset_id": preset.id,
            "slot_count": preset.slots.len(),
            "preset": preset,
        }))
    }

    fn tool_apply_scene_composition_preset(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let preset_id = required_str(args, "preset_id")?;
        let media_asset_ids = req_string_vec(args, "media_asset_ids")?;
        let insert_at_ms = opt_u32(args, "insert_at_ms")?.unwrap_or(0);
        let duration_ms = opt_u32(args, "duration_ms")?;
        let apply_subtitle_default = opt_bool(args, "apply_subtitle_default")?.unwrap_or(true);

        let project_id = self.ensure_loaded(project_path)?;
        let (_, outcome) = self
            .app
            .apply_scene_composition_preset(
                &project_id,
                preset_id,
                &media_asset_ids,
                insert_at_ms,
                duration_ms,
                apply_subtitle_default,
                &self.source,
            )
            .map_err(|err| match err {
                CoreError::Preset(_) => map_scene_preset_error(err),
                other => self.map_core_error(&project_id, other),
            })?;

        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("preset_id".to_string(), json!(outcome.preset_id));
            map.insert("preset_name".to_string(), json!(outcome.preset_name));
            map.insert("insert_at_ms".to_string(), json!(outcome.insert_at_ms));
            map.insert("duration_ms".to_string(), json!(outcome.duration_ms));
            map.insert(
                "created_clip_ids".to_string(),
                json!(outcome.created_clip_ids),
            );
            map.insert(
                "created_track_ids".to_string(),
                json!(outcome.created_track_ids),
            );
            map.insert(
                "overlay_asset_path".to_string(),
                json!(outcome.overlay_asset_path),
            );
            map.insert(
                "adjustment_clip_id".to_string(),
                json!(outcome.adjustment_clip_id),
            );
            map.insert(
                "subtitle_default_applied".to_string(),
                json!(outcome.subtitle_default_applied),
            );
        }
        Ok(resp)
    }

    fn tool_apply_subtitle_default_preset(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let preset_id = required_str(args, "preset_id")?;
        let track_id = opt_str(args, "track_id")?;
        let apply_to_existing_cues = opt_bool(args, "apply_to_existing_cues")?.unwrap_or(false);

        let project_id = self.ensure_loaded(project_path)?;
        let (_, outcome) = self
            .app
            .apply_subtitle_default_preset(
                &project_id,
                preset_id,
                track_id,
                apply_to_existing_cues,
                &self.source,
            )
            .map_err(|err| match err {
                CoreError::Preset(_) => map_scene_preset_error(err),
                other => self.map_core_error(&project_id, other),
            })?;

        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("preset_id".to_string(), json!(outcome.preset_id));
            map.insert("preset_name".to_string(), json!(outcome.preset_name));
            map.insert("track_id".to_string(), json!(outcome.track_id));
            map.insert(
                "updated_cue_count".to_string(),
                json!(outcome.updated_cue_count),
            );
            map.insert("style".to_string(), json!(outcome.style));
        }
        Ok(resp)
    }
}

fn map_scene_preset_error(err: CoreError) -> AgentBridgeError {
    match err {
        CoreError::Preset(PresetError::NotFound(msg)) => {
            AgentBridgeError::InvalidRequest(format!("Scene preset not found: {msg}"))
        }
        CoreError::Preset(PresetError::InvalidSpec(msg))
        | CoreError::Preset(PresetError::BuiltinProtected(msg))
        | CoreError::Preset(PresetError::AlreadyExists(msg)) => {
            AgentBridgeError::InvalidRequest(msg)
        }
        other => AgentBridgeError::SyncFailure(other.to_string()),
    }
}
