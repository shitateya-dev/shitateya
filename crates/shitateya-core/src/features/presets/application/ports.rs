use crate::features::presets::domain::{CreativePreset, PresetError};

pub trait PresetStorePort: Send + Sync {
    fn save_preset(&self, preset: &CreativePreset) -> Result<(), PresetError>;
    fn load_preset(&self, id: &str) -> Result<Option<CreativePreset>, PresetError>;
    fn list_presets(&self) -> Result<Vec<CreativePreset>, PresetError>;
    fn delete_preset(&self, id: &str) -> Result<bool, PresetError>;
}
