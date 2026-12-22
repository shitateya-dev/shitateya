use crate::features::presets::application::ports::ScenePresetStorePort;
use crate::features::presets::domain::{
    builtin_scene_composition_presets, find_builtin_scene_preset, is_builtin_scene_preset_id,
    validate_preset_id, PresetError, SceneCompositionPreset,
};

/// Application workflows for browsing, authoring, saving, deleting, and importing/exporting
/// general N-slot scene composition presets.
pub struct ScenePresetFlows<'a> {
    store: &'a dyn ScenePresetStorePort,
}

impl<'a> ScenePresetFlows<'a> {
    pub fn new(store: &'a dyn ScenePresetStorePort) -> Self {
        Self { store }
    }

    pub fn list_all(&self) -> Result<Vec<SceneCompositionPreset>, PresetError> {
        let mut combined = builtin_scene_composition_presets();
        let mut custom = self.store.list_scene_presets()?;
        custom.retain(|preset| !is_builtin_scene_preset_id(&preset.id));
        for preset in &mut custom {
            preset.is_builtin = false;
        }
        custom.sort_by(|a, b| a.id.cmp(&b.id));
        combined.extend(custom);
        Ok(combined)
    }

    pub fn search(
        &self,
        text: Option<&str>,
        tag: Option<&str>,
        builtin_only: bool,
        custom_only: bool,
    ) -> Result<Vec<SceneCompositionPreset>, PresetError> {
        let all = self.list_all()?;
        let tag_filter = tag
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase);
        let text_filter = text
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase);

        Ok(all
            .into_iter()
            .filter(|preset| {
                if builtin_only && !preset.is_builtin {
                    return false;
                }
                if custom_only && preset.is_builtin {
                    return false;
                }
                if let Some(ref wanted_tag) = tag_filter {
                    let matched = preset
                        .tags
                        .iter()
                        .any(|candidate| candidate.to_lowercase().contains(wanted_tag));
                    if !matched {
                        return false;
                    }
                }
                if let Some(ref wanted_text) = text_filter {
                    let in_meta = preset.id.to_lowercase().contains(wanted_text)
                        || preset.name.to_lowercase().contains(wanted_text)
                        || preset.description.to_lowercase().contains(wanted_text);
                    let in_tags = preset
                        .tags
                        .iter()
                        .any(|candidate| candidate.to_lowercase().contains(wanted_text));
                    if !in_meta && !in_tags {
                        return false;
                    }
                }
                true
            })
            .collect())
    }

    pub fn get_preset(&self, id: &str) -> Result<SceneCompositionPreset, PresetError> {
        if let Some(builtin) = find_builtin_scene_preset(id) {
            return Ok(builtin);
        }
        let Some(mut custom) = self.store.load_scene_preset(id)? else {
            return Err(PresetError::NotFound(id.to_string()));
        };
        custom.is_builtin = false;
        Ok(custom)
    }

    pub fn resolve_preset(&self, id_or_name: &str) -> Result<SceneCompositionPreset, PresetError> {
        let query = id_or_name.trim();
        if query.is_empty() {
            return Err(PresetError::NotFound(id_or_name.to_string()));
        }
        if let Some(builtin) = find_builtin_scene_preset(query) {
            return Ok(builtin);
        }
        if validate_preset_id(query).is_ok() {
            if let Some(mut custom) = self.store.load_scene_preset(query)? {
                custom.is_builtin = false;
                return Ok(custom);
            }
        }
        let all = self.list_all()?;
        if let Some(exact) = all.iter().find(|preset| preset.name.trim() == query) {
            return Ok(exact.clone());
        }
        let lower = query.to_lowercase();
        if let Some(ci) = all
            .iter()
            .find(|preset| preset.name.trim().to_lowercase() == lower)
        {
            return Ok(ci.clone());
        }
        Err(PresetError::NotFound(query.to_string()))
    }

    pub fn save_custom_preset(
        &self,
        mut preset: SceneCompositionPreset,
    ) -> Result<SceneCompositionPreset, PresetError> {
        preset.id = preset.id.trim().to_string();
        preset.name = preset.name.trim().to_string();
        preset.is_builtin = false;
        preset.validate()?;
        if is_builtin_scene_preset_id(&preset.id) {
            return Err(PresetError::BuiltinProtected(preset.id));
        }
        self.store.save_scene_preset(&preset)?;
        Ok(preset)
    }

    pub fn delete_preset(&self, id: &str) -> Result<(), PresetError> {
        if is_builtin_scene_preset_id(id) {
            return Err(PresetError::BuiltinProtected(id.to_string()));
        }
        let deleted = self.store.delete_scene_preset(id)?;
        if !deleted {
            return Err(PresetError::NotFound(id.to_string()));
        }
        Ok(())
    }

    pub fn export_json(&self, id: &str) -> Result<String, PresetError> {
        let preset = self.get_preset(id)?;
        serde_json::to_string_pretty(&preset).map_err(|err| {
            PresetError::Storage(format!("Failed to serialize scene preset '{id}': {err}"))
        })
    }

    pub fn import_json(
        &self,
        raw_json: &str,
        override_id: Option<String>,
        overwrite: bool,
    ) -> Result<SceneCompositionPreset, PresetError> {
        let mut preset: SceneCompositionPreset = serde_json::from_str(raw_json).map_err(|err| {
            PresetError::InvalidSpec(format!("Failed to parse scene preset JSON: {err}"))
        })?;
        if let Some(id) = override_id {
            preset.id = id.trim().to_string();
        }
        preset.is_builtin = false;
        preset.validate()?;
        if is_builtin_scene_preset_id(&preset.id) {
            return Err(PresetError::BuiltinProtected(preset.id));
        }
        if !overwrite && self.store.load_scene_preset(&preset.id)?.is_some() {
            return Err(PresetError::AlreadyExists(preset.id));
        }
        self.store.save_scene_preset(&preset)?;
        Ok(preset)
    }
}
