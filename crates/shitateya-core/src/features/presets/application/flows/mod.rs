mod scene_presets;

pub use scene_presets::ScenePresetFlows;

use serde::{Deserialize, Serialize};

use crate::features::presets::application::ports::PresetStorePort;
use crate::features::presets::domain::{
    builtin_presets, create_custom_macro, find_builtin_preset, is_builtin_preset_id, tune_preset,
    validate_preset_id, CreativePreset, CustomMacroInput, PresetCategory, PresetError,
    PresetTuningOverrides,
};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PresetSearchQuery {
    #[serde(default)]
    pub category: Option<PresetCategory>,
    #[serde(default)]
    pub tag: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub builtin_only: bool,
    #[serde(default)]
    pub custom_only: bool,
}

/// Application workflows for browsing built-in and user-defined presets,
/// non-destructively tuning parameters/curves, composing custom macros, and
/// importing/exporting portable JSON definitions.
pub struct PresetLibraryFlows<'a> {
    store: &'a dyn PresetStorePort,
}

impl<'a> PresetLibraryFlows<'a> {
    pub fn new(store: &'a dyn PresetStorePort) -> Self {
        Self { store }
    }

    /// Returns the integrated catalog containing all built-in presets followed by
    /// persisted user macros sorted deterministically by ID.
    pub fn list_all(&self) -> Result<Vec<CreativePreset>, PresetError> {
        let mut combined = builtin_presets();
        let mut custom = self.store.list_presets()?;
        custom.retain(|preset| !is_builtin_preset_id(&preset.id));
        for preset in &mut custom {
            preset.is_builtin = false;
        }
        custom.sort_by(|a, b| a.id.cmp(&b.id));
        combined.extend(custom);
        Ok(combined)
    }

    pub fn search(&self, query: &PresetSearchQuery) -> Result<Vec<CreativePreset>, PresetError> {
        let all = self.list_all()?;
        let tag_filter = query
            .tag
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase);
        let text_filter = query
            .text
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase);

        Ok(all
            .into_iter()
            .filter(|preset| {
                if query.builtin_only && !preset.is_builtin {
                    return false;
                }
                if query.custom_only && preset.is_builtin {
                    return false;
                }
                if let Some(category) = query.category {
                    if preset.category != category {
                        return false;
                    }
                }
                if let Some(ref tag) = tag_filter {
                    let matched = preset
                        .tags
                        .iter()
                        .any(|candidate| candidate.to_lowercase().contains(tag));
                    if !matched {
                        return false;
                    }
                }
                if let Some(ref text) = text_filter {
                    let in_meta = preset.id.to_lowercase().contains(text)
                        || preset.name.to_lowercase().contains(text)
                        || preset.description.to_lowercase().contains(text);
                    let in_tags = preset
                        .tags
                        .iter()
                        .any(|candidate| candidate.to_lowercase().contains(text));
                    if !in_meta && !in_tags {
                        return false;
                    }
                }
                true
            })
            .collect())
    }

    pub fn get_preset(&self, id: &str) -> Result<CreativePreset, PresetError> {
        if let Some(builtin) = find_builtin_preset(id) {
            return Ok(builtin);
        }
        let Some(mut custom) = self.store.load_preset(id)? else {
            return Err(PresetError::NotFound(id.to_string()));
        };
        custom.is_builtin = false;
        Ok(custom)
    }

    /// Resolves a preset by exact ID first, then by exact display name
    /// (case-insensitive fallback) across built-in and saved custom presets.
    pub fn resolve_preset(&self, id_or_name: &str) -> Result<CreativePreset, PresetError> {
        let query = id_or_name.trim();
        if query.is_empty() {
            return Err(PresetError::NotFound(id_or_name.to_string()));
        }
        if let Some(builtin) = find_builtin_preset(query) {
            return Ok(builtin);
        }
        if validate_preset_id(query).is_ok() {
            if let Some(mut custom) = self.store.load_preset(query)? {
                custom.is_builtin = false;
                return Ok(custom);
            }
        }
        let all = self.list_all()?;
        if let Some(exact_name) = all.iter().find(|preset| preset.name.trim() == query) {
            return Ok(exact_name.clone());
        }
        let lower = query.to_lowercase();
        if let Some(ci_name) = all
            .iter()
            .find(|preset| preset.name.trim().to_lowercase() == lower)
        {
            return Ok(ci_name.clone());
        }
        Err(PresetError::NotFound(query.to_string()))
    }

    /// Produces a tuned derivative preset in memory without modifying the source preset.
    pub fn tune_preset(
        &self,
        base_preset_id: &str,
        overrides: &PresetTuningOverrides,
    ) -> Result<CreativePreset, PresetError> {
        let base = self.get_preset(base_preset_id)?;
        tune_preset(&base, overrides)
    }

    /// Tunes an existing preset and persists the derived configuration as a user macro.
    pub fn tune_and_save_macro(
        &self,
        base_preset_id: &str,
        overrides: &PresetTuningOverrides,
    ) -> Result<CreativePreset, PresetError> {
        let tuned = self.tune_preset(base_preset_id, overrides)?;
        self.save_custom_preset(tuned)
    }

    /// Composes multiple base presets and custom overrides into a new persisted user macro.
    pub fn create_and_save_macro(
        &self,
        input: CustomMacroInput,
        base_preset_ids: &[String],
    ) -> Result<CreativePreset, PresetError> {
        let mut bases = Vec::with_capacity(base_preset_ids.len());
        for base_id in base_preset_ids {
            bases.push(self.get_preset(base_id)?);
        }
        let macro_preset = create_custom_macro(input, &bases)?;
        self.ensure_custom_id_writable(&macro_preset.id, false)?;
        self.store.save_preset(&macro_preset)?;
        Ok(macro_preset)
    }

    /// Persists a user-authored or tuned preset after enforcing built-in ID protection.
    pub fn save_custom_preset(
        &self,
        mut preset: CreativePreset,
    ) -> Result<CreativePreset, PresetError> {
        preset.is_builtin = false;
        preset.validate()?;
        self.ensure_custom_id_writable(&preset.id, true)?;
        self.store.save_preset(&preset)?;
        Ok(preset)
    }

    /// Updates an existing persisted user preset in place; refuses to mutate built-in presets.
    pub fn update_custom_preset(
        &self,
        preset_id: &str,
        overrides: &PresetTuningOverrides,
    ) -> Result<CreativePreset, PresetError> {
        if is_builtin_preset_id(preset_id) {
            return Err(PresetError::BuiltinProtected(preset_id.to_string()));
        }
        if let Some(new_id) = &overrides.new_id {
            if new_id.trim() != preset_id {
                return Err(PresetError::InvalidSpec(
                    "update_custom_preset keeps the existing preset id; use duplicate_preset to create a new id".to_string(),
                ));
            }
        }
        let Some(existing) = self.store.load_preset(preset_id)? else {
            return Err(PresetError::NotFound(preset_id.to_string()));
        };
        let mut updated = tune_preset(&existing, overrides)?;
        updated.id = preset_id.to_string();
        updated.is_builtin = false;
        updated.validate()?;
        self.store.save_preset(&updated)?;
        Ok(updated)
    }

    /// Clones any built-in or custom preset into a brand-new user-owned preset.
    pub fn duplicate_preset(
        &self,
        source_id: &str,
        new_id: String,
        new_name: Option<String>,
    ) -> Result<CreativePreset, PresetError> {
        let source = self.get_preset(source_id)?;
        let target_id = new_id.trim().to_string();
        validate_preset_id(&target_id)?;
        self.ensure_custom_id_writable(&target_id, false)?;

        let mut duplicated = source.clone();
        duplicated.id = target_id;
        duplicated.name = new_name
            .map(|name| name.trim().to_string())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| format!("{} (コピー)", source.name));
        duplicated.is_builtin = false;
        if !duplicated
            .source_preset_ids
            .iter()
            .any(|id| id == &source.id)
        {
            duplicated.source_preset_ids.push(source.id);
        }
        duplicated.validate()?;
        self.store.save_preset(&duplicated)?;
        Ok(duplicated)
    }

    /// Deletes a user preset while strictly blocking deletion of built-in presets.
    pub fn delete_preset(&self, id: &str) -> Result<(), PresetError> {
        if is_builtin_preset_id(id) {
            return Err(PresetError::BuiltinProtected(id.to_string()));
        }
        let deleted = self.store.delete_preset(id)?;
        if !deleted {
            return Err(PresetError::NotFound(id.to_string()));
        }
        Ok(())
    }

    pub fn export_preset_json(&self, id: &str) -> Result<String, PresetError> {
        let preset = self.get_preset(id)?;
        serde_json::to_string_pretty(&preset).map_err(|err| {
            PresetError::Storage(format!("Failed to serialize preset '{id}': {err}"))
        })
    }

    pub fn import_preset_json(
        &self,
        raw_json: &str,
        override_id: Option<String>,
        overwrite: bool,
    ) -> Result<CreativePreset, PresetError> {
        let mut preset: CreativePreset = serde_json::from_str(raw_json).map_err(|err| {
            PresetError::InvalidSpec(format!("Failed to parse preset JSON: {err}"))
        })?;
        if let Some(id) = override_id {
            preset.id = id.trim().to_string();
        }
        preset.is_builtin = false;
        preset.validate()?;
        self.ensure_custom_id_writable(&preset.id, overwrite)?;
        self.store.save_preset(&preset)?;
        Ok(preset)
    }

    fn ensure_custom_id_writable(&self, id: &str, overwrite: bool) -> Result<(), PresetError> {
        if is_builtin_preset_id(id) {
            return Err(PresetError::BuiltinProtected(id.to_string()));
        }
        if !overwrite && self.store.load_preset(id)?.is_some() {
            return Err(PresetError::AlreadyExists(id.to_string()));
        }
        Ok(())
    }
}
