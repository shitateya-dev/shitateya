pub mod overlay_renderer;

pub use overlay_renderer::render_scene_overlays_png;

use std::collections::BTreeMap;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::RwLock;

use crate::features::presets::application::ports::{PresetStorePort, ScenePresetStorePort};
use crate::features::presets::domain::{
    validate_preset_id, CreativePreset, PresetError, SceneCompositionPreset,
};

const PRESET_FILE_SUFFIX: &str = ".preset.json";
const SCENE_PRESET_FILE_SUFFIX: &str = ".json";

static GLOBAL_PRESET_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_PRESET_TMP_ATTEMPTS: usize = 32;

struct PresetTempFileGuard {
    path: PathBuf,
    published: bool,
}

impl Drop for PresetTempFileGuard {
    fn drop(&mut self) {
        if !self.published {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn write_preset_json_atomically(
    root_dir: &Path,
    target: &Path,
    id: &str,
    suffix: &str,
    json: &str,
    kind_label: &str,
) -> Result<(), PresetError> {
    let pid = std::process::id();
    let mut opened = None;
    for _ in 0..MAX_PRESET_TMP_ATTEMPTS {
        let seq = GLOBAL_PRESET_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp_path = root_dir.join(format!(".{id}{suffix}.shitateya-tmp-{pid}-{seq}"));
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
        {
            Ok(file) => {
                opened = Some((
                    file,
                    PresetTempFileGuard {
                        path: tmp_path,
                        published: false,
                    },
                ));
                break;
            }
            Err(err) if err.kind() == ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(PresetError::Storage(format!(
                    "Failed to create temporary {kind_label} '{}': {err}",
                    tmp_path.display()
                )));
            }
        }
    }
    let (mut file, mut guard) = opened.ok_or_else(|| {
        PresetError::Storage(format!(
            "Failed to allocate a unique temporary {kind_label} path for '{id}'"
        ))
    })?;
    file.write_all(json.as_bytes()).map_err(|err| {
        PresetError::Storage(format!(
            "Failed to write temporary {kind_label} '{}': {err}",
            guard.path.display()
        ))
    })?;
    file.flush().map_err(|err| {
        PresetError::Storage(format!(
            "Failed to flush temporary {kind_label} '{}': {err}",
            guard.path.display()
        ))
    })?;
    drop(file);
    fs::rename(&guard.path, target).map_err(|err| {
        PresetError::Storage(format!(
            "Atomic rename failed for {kind_label} '{}': {err}",
            target.display()
        ))
    })?;
    guard.published = true;
    Ok(())
}

/// Thread-safe in-memory store for custom user presets and macros.
#[derive(Default)]
pub struct InMemoryPresetStore {
    presets: RwLock<BTreeMap<String, CreativePreset>>,
}

impl PresetStorePort for InMemoryPresetStore {
    fn save_preset(&self, preset: &CreativePreset) -> Result<(), PresetError> {
        preset.validate()?;
        let mut guard = self
            .presets
            .write()
            .map_err(|_| PresetError::Storage("Preset store lock poisoned".to_string()))?;
        let mut stored = preset.clone();
        stored.is_builtin = false;
        guard.insert(stored.id.clone(), stored);
        Ok(())
    }

    fn load_preset(&self, id: &str) -> Result<Option<CreativePreset>, PresetError> {
        validate_preset_id(id)?;
        let guard = self
            .presets
            .read()
            .map_err(|_| PresetError::Storage("Preset store lock poisoned".to_string()))?;
        Ok(guard.get(id).cloned())
    }

    fn list_presets(&self) -> Result<Vec<CreativePreset>, PresetError> {
        let guard = self
            .presets
            .read()
            .map_err(|_| PresetError::Storage("Preset store lock poisoned".to_string()))?;
        Ok(guard.values().cloned().collect())
    }

    fn delete_preset(&self, id: &str) -> Result<bool, PresetError> {
        validate_preset_id(id)?;
        let mut guard = self
            .presets
            .write()
            .map_err(|_| PresetError::Storage("Preset store lock poisoned".to_string()))?;
        Ok(guard.remove(id).is_some())
    }
}

/// Directory-backed JSON preset repository that atomically persists each user preset
/// or custom macro as `<id>.preset.json`.
pub struct JsonFilePresetStore {
    root_dir: PathBuf,
}

impl JsonFilePresetStore {
    pub fn new(root_dir: impl Into<PathBuf>) -> Self {
        Self {
            root_dir: root_dir.into(),
        }
    }

    pub fn root_dir(&self) -> &Path {
        &self.root_dir
    }

    fn preset_file_path(&self, id: &str) -> Result<PathBuf, PresetError> {
        validate_preset_id(id)?;
        Ok(self.root_dir.join(format!("{id}{PRESET_FILE_SUFFIX}")))
    }

    fn read_preset_file(path: &Path) -> Result<CreativePreset, PresetError> {
        let content = fs::read_to_string(path).map_err(|err| {
            PresetError::Storage(format!("Failed to read preset '{}': {err}", path.display()))
        })?;
        let mut preset: CreativePreset = serde_json::from_str(&content).map_err(|err| {
            PresetError::Storage(format!(
                "Failed to deserialize preset '{}': {err}",
                path.display()
            ))
        })?;
        preset.is_builtin = false;
        preset.validate()?;
        Ok(preset)
    }
}

impl PresetStorePort for JsonFilePresetStore {
    fn save_preset(&self, preset: &CreativePreset) -> Result<(), PresetError> {
        preset.validate()?;
        let target = self.preset_file_path(&preset.id)?;
        fs::create_dir_all(&self.root_dir).map_err(|err| {
            PresetError::Storage(format!(
                "Failed to create preset directory '{}': {err}",
                self.root_dir.display()
            ))
        })?;

        let mut stored = preset.clone();
        stored.is_builtin = false;
        let json = serde_json::to_string_pretty(&stored).map_err(|err| {
            PresetError::Storage(format!("Failed to serialize preset '{}': {err}", stored.id))
        })?;

        write_preset_json_atomically(
            &self.root_dir,
            &target,
            &stored.id,
            PRESET_FILE_SUFFIX,
            &json,
            "preset",
        )
    }

    fn load_preset(&self, id: &str) -> Result<Option<CreativePreset>, PresetError> {
        let target = self.preset_file_path(id)?;
        if !target.exists() {
            return Ok(None);
        }
        Self::read_preset_file(&target).map(Some)
    }

    fn list_presets(&self) -> Result<Vec<CreativePreset>, PresetError> {
        if !self.root_dir.exists() {
            return Ok(Vec::new());
        }

        let entries = fs::read_dir(&self.root_dir).map_err(|err| {
            PresetError::Storage(format!(
                "Failed to read preset directory '{}': {err}",
                self.root_dir.display()
            ))
        })?;

        let mut presets = Vec::new();
        for entry_res in entries {
            let entry = entry_res.map_err(|err| {
                PresetError::Storage(format!("Failed to iterate preset directory: {err}"))
            })?;
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if file_name.starts_with('.') || !file_name.ends_with(PRESET_FILE_SUFFIX) {
                continue;
            }
            if let Ok(preset) = Self::read_preset_file(&path) {
                presets.push(preset);
            }
        }

        presets.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(presets)
    }

    fn delete_preset(&self, id: &str) -> Result<bool, PresetError> {
        let target = self.preset_file_path(id)?;
        match fs::remove_file(&target) {
            Ok(()) => Ok(true),
            Err(err) if err.kind() == ErrorKind::NotFound => Ok(false),
            Err(err) => Err(PresetError::Storage(format!(
                "Failed to delete preset '{}': {err}",
                target.display()
            ))),
        }
    }
}

/// Thread-safe in-memory store for custom N-slot scene composition presets.
#[derive(Default)]
pub struct InMemoryScenePresetStore {
    presets: RwLock<BTreeMap<String, SceneCompositionPreset>>,
}

impl ScenePresetStorePort for InMemoryScenePresetStore {
    fn save_scene_preset(&self, preset: &SceneCompositionPreset) -> Result<(), PresetError> {
        preset.validate()?;
        let mut guard = self
            .presets
            .write()
            .map_err(|_| PresetError::Storage("Scene preset store lock poisoned".to_string()))?;
        let mut stored = preset.clone();
        stored.is_builtin = false;
        guard.insert(stored.id.clone(), stored);
        Ok(())
    }

    fn load_scene_preset(&self, id: &str) -> Result<Option<SceneCompositionPreset>, PresetError> {
        validate_preset_id(id)?;
        let guard = self
            .presets
            .read()
            .map_err(|_| PresetError::Storage("Scene preset store lock poisoned".to_string()))?;
        Ok(guard.get(id).cloned())
    }

    fn list_scene_presets(&self) -> Result<Vec<SceneCompositionPreset>, PresetError> {
        let guard = self
            .presets
            .read()
            .map_err(|_| PresetError::Storage("Scene preset store lock poisoned".to_string()))?;
        Ok(guard.values().cloned().collect())
    }

    fn delete_scene_preset(&self, id: &str) -> Result<bool, PresetError> {
        validate_preset_id(id)?;
        let mut guard = self
            .presets
            .write()
            .map_err(|_| PresetError::Storage("Scene preset store lock poisoned".to_string()))?;
        Ok(guard.remove(id).is_some())
    }
}

/// Directory-backed JSON repository that atomically persists each custom
/// `SceneCompositionPreset` as `<scenes_dir>/<id>.json`.
pub struct JsonFileScenePresetStore {
    root_dir: PathBuf,
}

impl JsonFileScenePresetStore {
    pub fn new(root_dir: impl Into<PathBuf>) -> Self {
        Self {
            root_dir: root_dir.into(),
        }
    }

    pub fn root_dir(&self) -> &Path {
        &self.root_dir
    }

    fn scene_file_path(&self, id: &str) -> Result<PathBuf, PresetError> {
        validate_preset_id(id)?;
        Ok(self
            .root_dir
            .join(format!("{id}{SCENE_PRESET_FILE_SUFFIX}")))
    }

    fn read_scene_file(path: &Path) -> Result<SceneCompositionPreset, PresetError> {
        let content = fs::read_to_string(path).map_err(|err| {
            PresetError::Storage(format!(
                "Failed to read scene preset '{}': {err}",
                path.display()
            ))
        })?;
        let mut preset: SceneCompositionPreset = serde_json::from_str(&content).map_err(|err| {
            PresetError::Storage(format!(
                "Failed to deserialize scene preset '{}': {err}",
                path.display()
            ))
        })?;
        preset.is_builtin = false;
        preset.validate()?;
        Ok(preset)
    }
}

impl ScenePresetStorePort for JsonFileScenePresetStore {
    fn save_scene_preset(&self, preset: &SceneCompositionPreset) -> Result<(), PresetError> {
        preset.validate()?;
        let target = self.scene_file_path(&preset.id)?;
        fs::create_dir_all(&self.root_dir).map_err(|err| {
            PresetError::Storage(format!(
                "Failed to create scene preset directory '{}': {err}",
                self.root_dir.display()
            ))
        })?;

        let mut stored = preset.clone();
        stored.is_builtin = false;
        let json = serde_json::to_string_pretty(&stored).map_err(|err| {
            PresetError::Storage(format!(
                "Failed to serialize scene preset '{}': {err}",
                stored.id
            ))
        })?;

        write_preset_json_atomically(
            &self.root_dir,
            &target,
            &stored.id,
            SCENE_PRESET_FILE_SUFFIX,
            &json,
            "scene preset",
        )
    }

    fn load_scene_preset(&self, id: &str) -> Result<Option<SceneCompositionPreset>, PresetError> {
        let target = self.scene_file_path(id)?;
        if !target.exists() {
            return Ok(None);
        }
        Self::read_scene_file(&target).map(Some)
    }

    fn list_scene_presets(&self) -> Result<Vec<SceneCompositionPreset>, PresetError> {
        if !self.root_dir.exists() {
            return Ok(Vec::new());
        }
        let entries = fs::read_dir(&self.root_dir).map_err(|err| {
            PresetError::Storage(format!(
                "Failed to read scene preset directory '{}': {err}",
                self.root_dir.display()
            ))
        })?;

        let mut presets = Vec::new();
        for entry_res in entries {
            let entry = entry_res.map_err(|err| {
                PresetError::Storage(format!("Failed to iterate scene preset directory: {err}"))
            })?;
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if file_name.starts_with('.') || !file_name.ends_with(SCENE_PRESET_FILE_SUFFIX) {
                continue;
            }
            if let Ok(preset) = Self::read_scene_file(&path) {
                presets.push(preset);
            }
        }
        presets.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(presets)
    }

    fn delete_scene_preset(&self, id: &str) -> Result<bool, PresetError> {
        let target = self.scene_file_path(id)?;
        match fs::remove_file(&target) {
            Ok(()) => Ok(true),
            Err(err) if err.kind() == ErrorKind::NotFound => Ok(false),
            Err(err) => Err(PresetError::Storage(format!(
                "Failed to delete scene preset '{}': {err}",
                target.display()
            ))),
        }
    }
}
