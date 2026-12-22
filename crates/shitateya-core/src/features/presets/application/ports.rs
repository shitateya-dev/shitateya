use crate::features::presets::domain::{CreativePreset, PresetError, SceneCompositionPreset};

pub trait PresetStorePort: Send + Sync {
    fn save_preset(&self, preset: &CreativePreset) -> Result<(), PresetError>;
    fn load_preset(&self, id: &str) -> Result<Option<CreativePreset>, PresetError>;
    fn list_presets(&self) -> Result<Vec<CreativePreset>, PresetError>;
    fn delete_preset(&self, id: &str) -> Result<bool, PresetError>;
}

pub trait ScenePresetStorePort: Send + Sync {
    fn save_scene_preset(&self, preset: &SceneCompositionPreset) -> Result<(), PresetError>;
    fn load_scene_preset(&self, id: &str) -> Result<Option<SceneCompositionPreset>, PresetError>;
    fn list_scene_presets(&self) -> Result<Vec<SceneCompositionPreset>, PresetError>;
    fn delete_scene_preset(&self, id: &str) -> Result<bool, PresetError>;
}
