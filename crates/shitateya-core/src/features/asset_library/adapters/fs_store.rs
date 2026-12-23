use std::fs;
use std::io::{Cursor, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use image::imageops::{overlay, FilterType};
use image::{ImageFormat, Rgba, RgbaImage};

use crate::features::asset_library::domain::{
    extract_extension_lower, extract_gltf_companion_refs, extract_mtl_texture_refs,
    extract_obj_companion_refs, join_safe_rel_dir, sanitize_id_slug, validate_entry_id,
    validate_safe_rel_path, AssetLibraryClockPort, AssetLibraryEntry, AssetLibraryError,
    AssetLibraryKind, AssetLibraryPort, THUMBNAIL_DIMENSION_PX,
};

static GLOBAL_ENTRY_SEQ: AtomicU64 = AtomicU64::new(1);
static GLOBAL_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_ATOMIC_TMP_ATTEMPTS: usize = 32;

struct TempWriteGuard {
    path: PathBuf,
    published: bool,
}

impl Drop for TempWriteGuard {
    fn drop(&mut self) {
        if !self.published {
            let _ = fs::remove_file(&self.path);
        }
    }
}

const ENTRIES_DIR_NAME: &str = "entries";
const ASSET_SUBDIR_NAME: &str = "asset";
const METADATA_FILE_NAME: &str = "metadata.json";
const THUMBNAIL_FILE_NAME: &str = "thumbnail.png";
const RECIPE_SCRIPT_FILE_NAME: &str = "recipe_script.txt";

/// Cross-project filesystem-backed Shared Asset Library store.
///
/// Layout:
/// ```text
/// <root>/entries/<entry_id>/
///   metadata.json         (written atomically via temp file + rename)
///   thumbnail.png         (256x256 PNG)
///   recipe_script.txt     (optional plain-text mirror of recipe.script)
///   asset/<filename>      (primary asset + any bundled companions)
/// ```
pub struct FsAssetLibraryStore {
    explicit_root: Option<PathBuf>,
}

impl Default for FsAssetLibraryStore {
    fn default() -> Self {
        Self::from_env_or_default()
    }
}

impl FsAssetLibraryStore {
    /// Resolves the library root dynamically from `SHITATEYA_LIBRARY_DIR` / platform data dir
    /// on each operation, so environment overrides in CLI/MCP sessions are always respected.
    pub fn from_env_or_default() -> Self {
        Self {
            explicit_root: None,
        }
    }

    /// Pins the store to a specific root directory (ideal for isolated scenario tests).
    pub fn with_root_dir(root_dir: impl Into<PathBuf>) -> Self {
        Self {
            explicit_root: Some(root_dir.into()),
        }
    }

    /// Resolves the default cross-project Shared Asset Library root directory:
    /// 1. `SHITATEYA_LIBRARY_DIR`
    /// 2. `$XDG_DATA_HOME/shitateya/library`
    /// 3. `%LOCALAPPDATA%/shitateya/library` (Windows)
    /// 4. `$HOME/.local/share/shitateya/library`
    /// 5. Fallback temp dir
    pub fn resolve_default_root_dir() -> PathBuf {
        if let Ok(explicit) = std::env::var("SHITATEYA_LIBRARY_DIR") {
            let trimmed = explicit.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed);
            }
        }
        if let Ok(xdg_data) = std::env::var("XDG_DATA_HOME") {
            let trimmed = xdg_data.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed).join("shitateya").join("library");
            }
        }
        #[cfg(target_os = "windows")]
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let trimmed = local_app_data.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed).join("shitateya").join("library");
            }
        }
        if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
            let trimmed = home.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed)
                    .join(".local")
                    .join("share")
                    .join("shitateya")
                    .join("library");
            }
        }
        std::env::temp_dir().join("shitateya").join("library")
    }

    pub fn root_dir(&self) -> PathBuf {
        self.explicit_root
            .clone()
            .unwrap_or_else(Self::resolve_default_root_dir)
    }

    fn entries_dir(&self) -> PathBuf {
        self.root_dir().join(ENTRIES_DIR_NAME)
    }

    fn entry_dir(&self, entry_id: &str) -> Result<PathBuf, AssetLibraryError> {
        validate_entry_id(entry_id)?;
        Ok(self.entries_dir().join(entry_id))
    }

    fn validated_existing_entry_dir(
        &self,
        entry_id: &str,
    ) -> Result<Option<PathBuf>, AssetLibraryError> {
        let dir = self.entry_dir(entry_id)?;
        let Ok(meta) = fs::symlink_metadata(&dir) else {
            return Ok(None);
        };
        if meta.file_type().is_symlink() {
            return Err(AssetLibraryError::InvalidSpec(format!(
                "Asset library entry directory '{}' must not be a symlink",
                entry_id
            )));
        }
        if !is_canonical_within(&self.entries_dir(), &dir) {
            return Err(AssetLibraryError::InvalidSpec(format!(
                "Asset library entry directory '{}' escapes library root",
                entry_id
            )));
        }
        Ok(Some(dir))
    }

    fn atomic_write_bytes(&self, target: &Path, bytes: &[u8]) -> Result<(), AssetLibraryError> {
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|err| {
                AssetLibraryError::Storage(format!(
                    "Failed to create directory '{}': {err}",
                    parent.display()
                ))
            })?;
        }
        let file_name = target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file");
        let pid = std::process::id();
        let mut opened = None;
        for _ in 0..MAX_ATOMIC_TMP_ATTEMPTS {
            let seq = GLOBAL_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
            let tmp_path = target.with_file_name(format!(".{file_name}.shitateya-tmp-{pid}-{seq}"));
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp_path)
            {
                Ok(file) => {
                    opened = Some((
                        file,
                        TempWriteGuard {
                            path: tmp_path,
                            published: false,
                        },
                    ));
                    break;
                }
                Err(err) if err.kind() == ErrorKind::AlreadyExists => continue,
                Err(err) => {
                    return Err(AssetLibraryError::Storage(format!(
                        "Failed to create temporary file '{}': {err}",
                        tmp_path.display()
                    )));
                }
            }
        }
        let (mut file, mut guard) = opened.ok_or_else(|| {
            AssetLibraryError::Storage(format!(
                "Failed to allocate a unique temporary file for '{}'",
                target.display()
            ))
        })?;
        file.write_all(bytes).map_err(|err| {
            AssetLibraryError::Storage(format!(
                "Failed to write temporary file '{}': {err}",
                guard.path.display()
            ))
        })?;
        file.flush().map_err(|err| {
            AssetLibraryError::Storage(format!(
                "Failed to flush temporary file '{}': {err}",
                guard.path.display()
            ))
        })?;
        drop(file);
        fs::rename(&guard.path, target).map_err(|err| {
            AssetLibraryError::Storage(format!(
                "Atomic rename failed for '{}': {err}",
                target.display()
            ))
        })?;
        guard.published = true;
        Ok(())
    }

    fn write_entry_metadata(
        &self,
        entry_dir: &Path,
        entry: &AssetLibraryEntry,
    ) -> Result<(), AssetLibraryError> {
        let json = serde_json::to_string_pretty(entry).map_err(|err| {
            AssetLibraryError::Storage(format!(
                "Failed to serialize metadata for '{}': {err}",
                entry.id
            ))
        })?;
        self.atomic_write_bytes(&entry_dir.join(METADATA_FILE_NAME), json.as_bytes())?;

        let script_path = entry_dir.join(RECIPE_SCRIPT_FILE_NAME);
        if let Some(ref script) = entry.recipe.script {
            if !script.trim().is_empty() {
                self.atomic_write_bytes(&script_path, script.as_bytes())?;
            } else {
                let _ = fs::remove_file(&script_path);
            }
        } else {
            let _ = fs::remove_file(&script_path);
        }
        Ok(())
    }

    fn read_entry_metadata(path: &Path) -> Result<AssetLibraryEntry, AssetLibraryError> {
        let content = fs::read_to_string(path).map_err(|err| {
            AssetLibraryError::Storage(format!(
                "Failed to read metadata '{}': {err}",
                path.display()
            ))
        })?;
        let entry: AssetLibraryEntry = serde_json::from_str(&content).map_err(|err| {
            AssetLibraryError::Storage(format!(
                "Failed to deserialize metadata '{}': {err}",
                path.display()
            ))
        })?;
        entry.validate()?;
        Ok(entry)
    }

    fn copy_companions(
        source_path: &Path,
        asset_dir: &Path,
    ) -> Result<Vec<String>, AssetLibraryError> {
        let Some(source_parent) = source_path.parent() else {
            return Ok(Vec::new());
        };
        let ext = extract_extension_lower(&source_path.to_string_lossy()).unwrap_or_default();
        let mut companion_rels: Vec<String> = Vec::new();

        if ext == "obj" {
            if let Ok(obj_text) = fs::read_to_string(source_path) {
                for mtl_rel in extract_obj_companion_refs(&obj_text) {
                    if Self::copy_single_companion(
                        source_parent,
                        asset_dir,
                        &mtl_rel,
                        &mut companion_rels,
                    )? {
                        let mtl_source = source_parent.join(&mtl_rel);
                        if let Ok(mtl_text) = fs::read_to_string(&mtl_source) {
                            for tex_raw in extract_mtl_texture_refs(&mtl_text) {
                                if let Ok(tex_rel) = join_safe_rel_dir(&mtl_rel, &tex_raw) {
                                    let _ = Self::copy_single_companion(
                                        source_parent,
                                        asset_dir,
                                        &tex_rel,
                                        &mut companion_rels,
                                    )?;
                                }
                            }
                        }
                    }
                }
            }
        } else if ext == "gltf" {
            if let Ok(gltf_text) = fs::read_to_string(source_path) {
                for ref_rel in extract_gltf_companion_refs(&gltf_text) {
                    let _ = Self::copy_single_companion(
                        source_parent,
                        asset_dir,
                        &ref_rel,
                        &mut companion_rels,
                    )?;
                }
            }
        }

        Ok(companion_rels)
    }

    fn copy_single_companion(
        source_parent: &Path,
        asset_dir: &Path,
        rel_path: &str,
        recorded: &mut Vec<String>,
    ) -> Result<bool, AssetLibraryError> {
        let safe_rel = validate_safe_rel_path(rel_path)?;
        let src = source_parent.join(&safe_rel);
        let Ok(meta) = fs::metadata(&src) else {
            return Ok(false);
        };
        if !meta.is_file() {
            return Ok(false);
        }

        // Guard against symlinks escaping the source directory tree
        if let (Ok(canon_parent), Ok(canon_src)) =
            (fs::canonicalize(source_parent), fs::canonicalize(&src))
        {
            if !canon_src.starts_with(&canon_parent) {
                return Ok(false);
            }
        }

        let dst = asset_dir.join(&safe_rel);
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(|err| {
                AssetLibraryError::Storage(format!(
                    "Failed to create companion dir '{}': {err}",
                    parent.display()
                ))
            })?;
        }
        if !is_same_canonical_file(&src, &dst) {
            fs::copy(&src, &dst).map_err(|err| {
                AssetLibraryError::Storage(format!(
                    "Failed to copy companion '{}' to '{}': {err}",
                    src.display(),
                    dst.display()
                ))
            })?;
        }
        let stored_rel = format!("{ASSET_SUBDIR_NAME}/{safe_rel}");
        if !recorded.contains(&stored_rel) {
            recorded.push(stored_rel);
        }
        Ok(true)
    }

    fn build_thumbnail_png(
        kind: AssetLibraryKind,
        stored_asset_path: &Path,
        rendered_thumbnail_png: Option<&[u8]>,
    ) -> Option<Vec<u8>> {
        if let Some(bytes) = rendered_thumbnail_png {
            if !bytes.is_empty() {
                return Some(bytes.to_vec());
            }
        }
        if kind == AssetLibraryKind::Image {
            if let Some(png) = generate_image_thumbnail_png(stored_asset_path) {
                return Some(png);
            }
        }
        generate_placeholder_thumbnail_png(kind)
    }
}

impl AssetLibraryPort for FsAssetLibraryStore {
    fn save(
        &self,
        entry: &AssetLibraryEntry,
        source_asset_path: &str,
        rendered_thumbnail_png: Option<&[u8]>,
    ) -> Result<AssetLibraryEntry, AssetLibraryError> {
        entry.validate()?;
        let source = Path::new(source_asset_path);
        let source_meta = fs::metadata(source).map_err(|err| {
            AssetLibraryError::InvalidSpec(format!(
                "Source asset '{}' is not accessible: {err}",
                source.display()
            ))
        })?;
        if !source_meta.is_file() {
            return Err(AssetLibraryError::InvalidSpec(format!(
                "Source asset '{}' is not a regular file",
                source.display()
            )));
        }

        let entry_dir = self.entry_dir(&entry.id)?;
        if let Ok(meta) = fs::symlink_metadata(&entry_dir) {
            if meta.file_type().is_symlink() {
                return Err(AssetLibraryError::InvalidSpec(format!(
                    "Asset library entry directory '{}' must not be a symlink",
                    entry.id
                )));
            }
            if !is_canonical_within(&self.entries_dir(), &entry_dir) {
                return Err(AssetLibraryError::InvalidSpec(format!(
                    "Asset library entry directory '{}' escapes library root",
                    entry.id
                )));
            }
        }
        let stored_rel = validate_safe_rel_path(&entry.stored_rel_path)?;
        if has_symlink_component_under(&entry_dir, Path::new(ASSET_SUBDIR_NAME))
            || has_symlink_component_under(&entry_dir, Path::new(&stored_rel))
            || has_symlink_component_under(&entry_dir, Path::new(THUMBNAIL_FILE_NAME))
            || has_symlink_component_under(&entry_dir, Path::new(METADATA_FILE_NAME))
            || has_symlink_component_under(&entry_dir, Path::new(RECIPE_SCRIPT_FILE_NAME))
        {
            return Err(AssetLibraryError::InvalidSpec(format!(
                "Asset library entry '{}' must not contain symlink targets",
                entry.id
            )));
        }
        if entry.kind == AssetLibraryKind::Image {
            let ext = extract_extension_lower(&entry.original_filename).unwrap_or_default();
            if ext == "avif" || ext == "svg" {
                crate::shared::image_io::inspect_image_file_metadata(source).map_err(|err| {
                    AssetLibraryError::InvalidSpec(format!(
                        "画像ファイル '{}' を検証できないため共有素材ライブラリーへ登録できません: {err}",
                        source.display()
                    ))
                })?;
            } else if ext != "psd" {
                crate::shared::image_io::reject_disguised_svg_file(source).map_err(|err| {
                    AssetLibraryError::InvalidSpec(format!(
                        "画像ファイル '{}' を検証できないため共有素材ライブラリーへ登録できません: {err}",
                        source.display()
                    ))
                })?;
            }
        }
        let asset_dir = entry_dir.join(ASSET_SUBDIR_NAME);
        fs::create_dir_all(&asset_dir).map_err(|err| {
            AssetLibraryError::Storage(format!(
                "Failed to create asset library directory '{}': {err}",
                asset_dir.display()
            ))
        })?;

        let dest_asset_path = entry_dir.join(&stored_rel);
        if let Some(parent) = dest_asset_path.parent() {
            fs::create_dir_all(parent).map_err(|err| {
                AssetLibraryError::Storage(format!(
                    "Failed to create asset target directory '{}': {err}",
                    parent.display()
                ))
            })?;
        }
        if !is_same_canonical_file(source, &dest_asset_path) {
            fs::copy(source, &dest_asset_path).map_err(|err| {
                AssetLibraryError::Storage(format!(
                    "Failed to copy asset '{}' into library '{}': {err}",
                    source.display(),
                    dest_asset_path.display()
                ))
            })?;
        }

        let companion_rel_paths = Self::copy_companions(source, &asset_dir)?;

        let thumbnail_rel_path = if let Some(thumb_png) =
            Self::build_thumbnail_png(entry.kind, &dest_asset_path, rendered_thumbnail_png)
        {
            let thumb_path = entry_dir.join(THUMBNAIL_FILE_NAME);
            match self.atomic_write_bytes(&thumb_path, &thumb_png) {
                Ok(()) => Some(THUMBNAIL_FILE_NAME.to_string()),
                Err(_) => None,
            }
        } else {
            None
        };

        let mut stored = entry.clone();
        stored.stored_rel_path = stored_rel;
        stored.companion_rel_paths = companion_rel_paths;
        stored.thumbnail_rel_path = thumbnail_rel_path;
        stored.file_size_bytes = source_meta.len();
        stored.validate()?;

        self.write_entry_metadata(&entry_dir, &stored)?;
        Ok(stored)
    }

    fn list(&self) -> Result<Vec<AssetLibraryEntry>, AssetLibraryError> {
        let dir = self.entries_dir();
        if !dir.exists() {
            return Ok(Vec::new());
        }
        let read_dir = fs::read_dir(&dir).map_err(|err| {
            AssetLibraryError::Storage(format!(
                "Failed to read asset library directory '{}': {err}",
                dir.display()
            ))
        })?;

        let mut entries = Vec::new();
        for item_res in read_dir {
            let item = item_res.map_err(|err| {
                AssetLibraryError::Storage(format!("Failed to iterate library entries: {err}"))
            })?;
            let path = item.path();
            if is_symlink_path(&path) || !path.is_dir() || !is_canonical_within(&dir, &path) {
                continue;
            }
            let Some(dir_name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let meta_path = path.join(METADATA_FILE_NAME);
            if is_symlink_path(&meta_path)
                || !meta_path.is_file()
                || !is_canonical_within(&path, &meta_path)
            {
                continue;
            }
            if let Ok(entry) = Self::read_entry_metadata(&meta_path) {
                if entry.id == dir_name {
                    entries.push(entry);
                }
            }
        }
        Ok(entries)
    }

    fn get(&self, entry_id: &str) -> Result<Option<AssetLibraryEntry>, AssetLibraryError> {
        let Some(entry_dir) = self.validated_existing_entry_dir(entry_id)? else {
            return Ok(None);
        };
        if has_symlink_component_under(&entry_dir, Path::new(METADATA_FILE_NAME)) {
            return Err(AssetLibraryError::InvalidSpec(format!(
                "Asset library metadata for '{}' must not be a symlink",
                entry_id
            )));
        }
        let meta_path = entry_dir.join(METADATA_FILE_NAME);
        if !meta_path.is_file() || !is_canonical_within(&entry_dir, &meta_path) {
            return Ok(None);
        }
        let entry = Self::read_entry_metadata(&meta_path)?;
        if entry.id != entry_id {
            return Ok(None);
        }
        Ok(Some(entry))
    }

    fn update(&self, entry: &AssetLibraryEntry) -> Result<AssetLibraryEntry, AssetLibraryError> {
        entry.validate()?;
        let Some(entry_dir) = self.validated_existing_entry_dir(&entry.id)? else {
            return Err(AssetLibraryError::NotFound(entry.id.clone()));
        };
        if has_symlink_component_under(&entry_dir, Path::new(METADATA_FILE_NAME))
            || has_symlink_component_under(&entry_dir, Path::new(RECIPE_SCRIPT_FILE_NAME))
        {
            return Err(AssetLibraryError::InvalidSpec(format!(
                "Asset library metadata for '{}' must not be a symlink",
                entry.id
            )));
        }
        let meta_path = entry_dir.join(METADATA_FILE_NAME);
        if !meta_path.is_file() || !is_canonical_within(&entry_dir, &meta_path) {
            return Err(AssetLibraryError::NotFound(entry.id.clone()));
        }
        self.write_entry_metadata(&entry_dir, entry)?;
        Ok(entry.clone())
    }

    fn delete(&self, entry_id: &str) -> Result<bool, AssetLibraryError> {
        let Some(entry_dir) = self.validated_existing_entry_dir(entry_id)? else {
            return Ok(false);
        };
        match fs::remove_dir_all(&entry_dir) {
            Ok(()) => Ok(true),
            Err(err) if err.kind() == ErrorKind::NotFound => Ok(false),
            Err(err) => Err(AssetLibraryError::Storage(format!(
                "Failed to delete asset library entry '{}': {err}",
                entry_dir.display()
            ))),
        }
    }

    fn resolve_entry_asset_path(
        &self,
        entry: &AssetLibraryEntry,
    ) -> Result<String, AssetLibraryError> {
        let Some(entry_dir) = self.validated_existing_entry_dir(&entry.id)? else {
            return Err(AssetLibraryError::Storage(format!(
                "Stored asset directory missing for '{}'",
                entry.id
            )));
        };
        let safe_rel = validate_safe_rel_path(&entry.stored_rel_path)?;
        if has_symlink_component_under(&entry_dir, Path::new(&safe_rel)) {
            return Err(AssetLibraryError::InvalidSpec(format!(
                "Stored asset path must not contain symlinks for '{}'",
                entry.id
            )));
        }
        let full = entry_dir.join(safe_rel);
        if fs::symlink_metadata(&full).is_err() {
            return Err(AssetLibraryError::Storage(format!(
                "Stored asset file missing for '{}': {}",
                entry.id,
                full.display()
            )));
        }
        if !is_canonical_within(&entry_dir, &full) {
            return Err(AssetLibraryError::InvalidSpec(format!(
                "Stored asset file escapes library entry '{}'",
                entry.id
            )));
        }
        if !full.is_file() {
            return Err(AssetLibraryError::Storage(format!(
                "Stored asset file missing for '{}': {}",
                entry.id,
                full.display()
            )));
        }
        Ok(full.to_string_lossy().into_owned())
    }

    fn resolve_entry_thumbnail_path(
        &self,
        entry: &AssetLibraryEntry,
    ) -> Result<Option<String>, AssetLibraryError> {
        let Some(ref thumb_rel) = entry.thumbnail_rel_path else {
            return Ok(None);
        };
        let Some(entry_dir) = self.validated_existing_entry_dir(&entry.id)? else {
            return Ok(None);
        };
        let safe_rel = validate_safe_rel_path(thumb_rel)?;
        if has_symlink_component_under(&entry_dir, Path::new(&safe_rel)) {
            return Ok(None);
        }
        let full = entry_dir.join(safe_rel);
        if full.is_file() && is_canonical_within(&entry_dir, &full) {
            Ok(Some(full.to_string_lossy().into_owned()))
        } else {
            Ok(None)
        }
    }

    fn copy_entry_assets_to_dir(
        &self,
        entry: &AssetLibraryEntry,
        target_dir: &str,
    ) -> Result<String, AssetLibraryError> {
        let Some(entry_dir) = self.validated_existing_entry_dir(&entry.id)? else {
            return Err(AssetLibraryError::Storage(format!(
                "Stored asset directory missing for '{}'",
                entry.id
            )));
        };
        let safe_main = validate_safe_rel_path(&entry.stored_rel_path)?;
        if has_symlink_component_under(&entry_dir, Path::new(&safe_main)) {
            return Err(AssetLibraryError::InvalidSpec(format!(
                "Stored asset path must not contain symlinks for '{}'",
                entry.id
            )));
        }
        let src_main = entry_dir.join(&safe_main);
        if fs::symlink_metadata(&src_main).is_err() {
            return Err(AssetLibraryError::Storage(format!(
                "Stored asset file missing for '{}': {}",
                entry.id,
                src_main.display()
            )));
        }
        if !is_canonical_within(&entry_dir, &src_main) {
            return Err(AssetLibraryError::InvalidSpec(format!(
                "Stored asset file escapes library entry '{}'",
                entry.id
            )));
        }
        if !src_main.is_file() {
            return Err(AssetLibraryError::Storage(format!(
                "Stored asset file missing for '{}': {}",
                entry.id,
                src_main.display()
            )));
        }

        let mut verified_companions = Vec::new();
        for companion_rel in &entry.companion_rel_paths {
            let safe_comp = validate_safe_rel_path(companion_rel)?;
            if has_symlink_component_under(&entry_dir, Path::new(&safe_comp)) {
                return Err(AssetLibraryError::InvalidSpec(format!(
                    "Stored companion '{}' must not be a symlink in library entry '{}'",
                    companion_rel, entry.id
                )));
            }
            let src_comp = entry_dir.join(&safe_comp);
            if fs::symlink_metadata(&src_comp).is_err() {
                continue;
            }
            if !is_canonical_within(&entry_dir, &src_comp) {
                return Err(AssetLibraryError::InvalidSpec(format!(
                    "Stored companion '{}' escapes library entry '{}'",
                    companion_rel, entry.id
                )));
            }
            if src_comp.is_file() {
                verified_companions.push((safe_comp, src_comp));
            }
        }

        let target_root = Path::new(target_dir);
        fs::create_dir_all(target_root).map_err(|err| {
            AssetLibraryError::Storage(format!(
                "Failed to create project import directory '{}': {err}",
                target_root.display()
            ))
        })?;

        let main_rel_inside_asset = strip_asset_prefix(&safe_main);
        let dst_main = target_root.join(main_rel_inside_asset);
        if let Some(parent) = dst_main.parent() {
            fs::create_dir_all(parent).map_err(|err| {
                AssetLibraryError::Storage(format!(
                    "Failed to create target subdirectory '{}': {err}",
                    parent.display()
                ))
            })?;
        }
        fs::copy(&src_main, &dst_main).map_err(|err| {
            AssetLibraryError::Storage(format!(
                "Failed to copy library asset '{}' to '{}': {err}",
                src_main.display(),
                dst_main.display()
            ))
        })?;

        for (safe_comp, src_comp) in verified_companions {
            let comp_inside_asset = strip_asset_prefix(&safe_comp);
            let dst_comp = target_root.join(comp_inside_asset);
            if let Some(parent) = dst_comp.parent() {
                fs::create_dir_all(parent).map_err(|err| {
                    AssetLibraryError::Storage(format!(
                        "Failed to create companion target dir '{}': {err}",
                        parent.display()
                    ))
                })?;
            }
            fs::copy(&src_comp, &dst_comp).map_err(|err| {
                AssetLibraryError::Storage(format!(
                    "Failed to copy companion '{}' to '{}': {err}",
                    src_comp.display(),
                    dst_comp.display()
                ))
            })?;
        }

        Ok(dst_main.to_string_lossy().into_owned())
    }

    fn read_thumbnail_bytes(
        &self,
        entry: &AssetLibraryEntry,
    ) -> Result<Option<Vec<u8>>, AssetLibraryError> {
        let Some(path) = self.resolve_entry_thumbnail_path(entry)? else {
            return Ok(None);
        };
        let bytes = fs::read(&path).map_err(|err| {
            AssetLibraryError::Storage(format!("Failed to read thumbnail '{path}': {err}"))
        })?;
        Ok(Some(bytes))
    }
}

fn strip_asset_prefix(rel: &str) -> &str {
    rel.strip_prefix("asset/").unwrap_or(rel)
}

fn is_symlink_path(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink())
}

fn has_symlink_component_under(base_dir: &Path, rel_path: &Path) -> bool {
    let mut current = base_dir.to_path_buf();
    for component in rel_path.components() {
        current.push(component);
        if is_symlink_path(&current) {
            return true;
        }
    }
    false
}

fn is_canonical_within(base_dir: &Path, target: &Path) -> bool {
    let (Ok(canon_base), Ok(canon_target)) = (fs::canonicalize(base_dir), fs::canonicalize(target))
    else {
        return false;
    };
    canon_target.starts_with(&canon_base)
}

fn is_same_canonical_file(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}

fn generate_image_thumbnail_png(path: &Path) -> Option<Vec<u8>> {
    let fitted = if crate::shared::image_io::is_svg_path(path) {
        crate::shared::image_io::decode_svg_fit_image_file(
            path,
            THUMBNAIL_DIMENSION_PX,
            THUMBNAIL_DIMENSION_PX,
        )
        .ok()?
    } else {
        let decoded = crate::shared::image_io::decode_image_file(path).ok()?;
        decoded.resize(
            THUMBNAIL_DIMENSION_PX,
            THUMBNAIL_DIMENSION_PX,
            FilterType::Triangle,
        )
    };
    let fitted_rgba = fitted.to_rgba8();
    let mut canvas = build_studio_backdrop(THUMBNAIL_DIMENSION_PX, THUMBNAIL_DIMENSION_PX);
    let offset_x = ((THUMBNAIL_DIMENSION_PX.saturating_sub(fitted_rgba.width())) / 2) as i64;
    let offset_y = ((THUMBNAIL_DIMENSION_PX.saturating_sub(fitted_rgba.height())) / 2) as i64;
    overlay(&mut canvas, &fitted_rgba, offset_x, offset_y);

    encode_rgba_png(&canvas)
}

fn generate_placeholder_thumbnail_png(kind: AssetLibraryKind) -> Option<Vec<u8>> {
    let size = THUMBNAIL_DIMENSION_PX;
    let mut canvas = build_studio_backdrop(size, size);
    let accent = match kind {
        AssetLibraryKind::Model3d => Rgba([99, 130, 245, 255]),
        AssetLibraryKind::Image => Rgba([66, 196, 140, 255]),
        AssetLibraryKind::Video => Rgba([235, 166, 72, 255]),
        AssetLibraryKind::Audio => Rgba([72, 198, 224, 255]),
    };
    let soft = Rgba([
        (u16::from(accent[0]) * 3 / 5) as u8,
        (u16::from(accent[1]) * 3 / 5) as u8,
        (u16::from(accent[2]) * 3 / 5) as u8,
        255,
    ]);

    // Subtle inset frame border
    for i in 12..(size - 12) {
        canvas.put_pixel(i, 12, soft);
        canvas.put_pixel(i, size - 13, soft);
        canvas.put_pixel(12, i, soft);
        canvas.put_pixel(size - 13, i, soft);
    }

    // Center geometric emblem representing the asset kind
    match kind {
        AssetLibraryKind::Model3d => {
            // Isometric wireframe/shaded diamond cube silhouette
            let cx = (size / 2) as i32;
            let cy = (size / 2) as i32;
            for y in 64..192 {
                for x in 64..192 {
                    let dx = (x as i32 - cx).abs();
                    let dy = (y as i32 - cy).abs();
                    if dx + dy <= 58 {
                        let color = if (y as i32) < cy {
                            accent
                        } else if (x as i32) < cx {
                            soft
                        } else {
                            Rgba([
                                (u16::from(accent[0]) * 4 / 5) as u8,
                                (u16::from(accent[1]) * 4 / 5) as u8,
                                (u16::from(accent[2]) * 4 / 5) as u8,
                                255,
                            ])
                        };
                        canvas.put_pixel(x, y, color);
                    }
                }
            }
        }
        AssetLibraryKind::Audio => {
            // Centered waveform bars
            let heights = [24u32, 48, 84, 118, 72, 104, 56, 30];
            let bar_w = 14u32;
            let gap = 8u32;
            let total_w = heights.len() as u32 * bar_w + (heights.len() as u32 - 1) * gap;
            let start_x = (size - total_w) / 2;
            for (idx, h) in heights.iter().enumerate() {
                let bx = start_x + idx as u32 * (bar_w + gap);
                let top = (size - h) / 2;
                for y in top..(top + h) {
                    for x in bx..(bx + bar_w) {
                        canvas.put_pixel(x, y, accent);
                    }
                }
            }
        }
        AssetLibraryKind::Video => {
            // Play triangle inside rounded frame
            let left = 96u32;
            let right = 176u32;
            let cy = (size / 2) as i32;
            for x in left..right {
                let progress = (x - left) as f32 / (right - left) as f32;
                let half_h = ((1.0 - progress) * 48.0) as i32;
                for y in (cy - half_h)..=(cy + half_h) {
                    if y >= 0 && (y as u32) < size {
                        canvas.put_pixel(x, y as u32, accent);
                    }
                }
            }
        }
        AssetLibraryKind::Image => {
            // Simple framed landscape glyph
            for y in 76..180 {
                for x in 64..192 {
                    let on_border = !(80..176).contains(&y) || !(68..188).contains(&x);
                    if on_border {
                        canvas.put_pixel(x, y, accent);
                    }
                }
            }
        }
    }

    encode_rgba_png(&canvas)
}

fn build_studio_backdrop(width: u32, height: u32) -> RgbaImage {
    let mut img = RgbaImage::new(width, height);
    let w_f = width.max(1) as f32;
    let h_f = height.max(1) as f32;
    for y in 0..height {
        let ty = y as f32 / h_f;
        for x in 0..width {
            let tx = (x as f32 / w_f - 0.5).abs() * 2.0;
            let vig = (1.0 - 0.25 * tx * tx).clamp(0.65, 1.0);
            let r = ((28.0 + (1.0 - ty) * 14.0) * vig) as u8;
            let g = ((32.0 + (1.0 - ty) * 16.0) * vig) as u8;
            let b = ((42.0 + (1.0 - ty) * 20.0) * vig) as u8;
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    img
}

fn encode_rgba_png(img: &RgbaImage) -> Option<Vec<u8>> {
    let mut cursor = Cursor::new(Vec::new());
    img.write_to(&mut cursor, ImageFormat::Png).ok()?;
    Some(cursor.into_inner())
}

/// System clock & collision-free entry ID generator for the Shared Asset Library.
#[derive(Default)]
pub struct SystemLibraryClock {
    _private: (),
}

impl AssetLibraryClockPort for SystemLibraryClock {
    fn now_iso8601(&self) -> String {
        let secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|dur| dur.as_secs())
            .unwrap_or(0);
        format_unix_secs_iso8601(secs)
    }

    fn generate_entry_id(&self, title_or_filename: &str) -> String {
        let slug = sanitize_id_slug(title_or_filename);
        let millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|dur| dur.as_millis())
            .unwrap_or(0);
        let pid = std::process::id();
        let seq = GLOBAL_ENTRY_SEQ.fetch_add(1, Ordering::Relaxed);
        format!("lib_{slug}_{millis}_{pid}_{seq:02}")
    }
}

fn format_unix_secs_iso8601(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let rem = unix_secs % 86_400;
    let hour = rem / 3_600;
    let minute = (rem % 3_600) / 60;
    let second = rem % 60;

    // Howard Hinnant's civil-from-days algorithm (UTC, proleptic Gregorian)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(month <= 2);

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::features::asset_library::domain::AssetCreationRecipe;

    #[test]
    fn self_copy_resave_preserves_main_asset_and_obj_companions() {
        let seq = GLOBAL_ENTRY_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_fs_store_selfcopy_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        let src_dir = root.join("src");
        fs::create_dir_all(src_dir.join("textures")).expect("create src textures");
        let store = FsAssetLibraryStore::with_root_dir(root.join("lib"));

        // 1. PNG self-copy re-save
        let png_src = src_dir.join("card.png");
        let png_bytes = b"\x89PNG\r\n\x1a\nCARD_CONTENT".to_vec();
        fs::write(&png_src, &png_bytes).expect("write png");
        let img_entry = AssetLibraryEntry {
            id: "lib_selfcopy_img".to_string(),
            title: "同一ファイル画像".to_string(),
            kind: AssetLibraryKind::Image,
            original_filename: "card.png".to_string(),
            stored_rel_path: "asset/card.png".to_string(),
            companion_rel_paths: Vec::new(),
            thumbnail_rel_path: None,
            file_size_bytes: 0,
            geometry: None,
            recipe: AssetCreationRecipe::default(),
            created_at_iso: "2026-12-23T00:00:00Z".to_string(),
            updated_at_iso: "2026-12-23T00:00:00Z".to_string(),
            used_in_projects: Vec::new(),
        };
        let saved_img = store
            .save(&img_entry, &png_src.to_string_lossy(), None)
            .expect("initial image save");
        let stored_img_path = store
            .resolve_entry_asset_path(&saved_img)
            .expect("resolve image path");
        let resaved_img = store
            .save(&saved_img, &stored_img_path, None)
            .expect("self-copy image resave");
        assert_eq!(resaved_img.file_size_bytes, png_bytes.len() as u64);
        assert_eq!(
            fs::read(&stored_img_path).expect("read resaved image"),
            png_bytes
        );

        // 2. OBJ + MTL + texture self-copy re-save
        let obj_bytes = b"mtllib lamp.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n".to_vec();
        let mtl_bytes = b"newmtl Brass\nmap_Kd textures/brass.png\n".to_vec();
        let tex_bytes = b"\x89PNG\r\n\x1a\nBRASS_TEX".to_vec();
        let obj_src = src_dir.join("lamp.obj");
        fs::write(&obj_src, &obj_bytes).expect("write obj");
        fs::write(src_dir.join("lamp.mtl"), &mtl_bytes).expect("write mtl");
        fs::write(src_dir.join("textures/brass.png"), &tex_bytes).expect("write tex");

        let obj_entry = AssetLibraryEntry {
            id: "lib_selfcopy_obj".to_string(),
            title: "同一ファイルOBJ".to_string(),
            kind: AssetLibraryKind::Model3d,
            original_filename: "lamp.obj".to_string(),
            stored_rel_path: "asset/lamp.obj".to_string(),
            companion_rel_paths: Vec::new(),
            thumbnail_rel_path: None,
            file_size_bytes: 0,
            geometry: None,
            recipe: AssetCreationRecipe::default(),
            created_at_iso: "2026-12-23T00:00:00Z".to_string(),
            updated_at_iso: "2026-12-23T00:00:00Z".to_string(),
            used_in_projects: Vec::new(),
        };
        let saved_obj = store
            .save(&obj_entry, &obj_src.to_string_lossy(), None)
            .expect("initial obj save");
        let stored_obj_path = store
            .resolve_entry_asset_path(&saved_obj)
            .expect("resolve obj path");
        let resaved_obj = store
            .save(&saved_obj, &stored_obj_path, None)
            .expect("self-copy obj resave");
        assert_eq!(resaved_obj.file_size_bytes, obj_bytes.len() as u64);
        assert_eq!(
            fs::read(&stored_obj_path).expect("read resaved obj"),
            obj_bytes
        );
        let obj_dir = Path::new(&stored_obj_path).parent().expect("obj dir");
        assert_eq!(
            fs::read(obj_dir.join("lamp.mtl")).expect("read resaved mtl"),
            mtl_bytes
        );
        assert_eq!(
            fs::read(obj_dir.join("textures/brass.png")).expect("read resaved tex"),
            tex_bytes
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn save_rejects_internal_symlink_entry_without_touching_target() {
        use std::os::unix::fs::symlink;

        let root = std::env::temp_dir().join(format!(
            "shitateya_fs_store_symlink_627_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        let src_file = root.join("src/sample.png");
        fs::create_dir_all(src_file.parent().unwrap()).expect("create src dir");
        let img = RgbaImage::from_pixel(8, 8, Rgba([10, 20, 200, 255]));
        img.save_with_format(&src_file, ImageFormat::Png)
            .expect("write png");

        let store = FsAssetLibraryStore::with_root_dir(root.join("library"));
        let real_entry = AssetLibraryEntry {
            id: "real_entry".to_string(),
            title: "正規素材".to_string(),
            kind: AssetLibraryKind::Image,
            original_filename: "sample.png".to_string(),
            stored_rel_path: "asset/sample.png".to_string(),
            companion_rel_paths: Vec::new(),
            thumbnail_rel_path: None,
            file_size_bytes: 0,
            geometry: None,
            recipe: AssetCreationRecipe::default(),
            created_at_iso: "2026-12-23T00:00:00Z".to_string(),
            updated_at_iso: "2026-12-23T00:00:00Z".to_string(),
            used_in_projects: Vec::new(),
        };
        store
            .save(&real_entry, &src_file.to_string_lossy(), None)
            .expect("save real entry");
        let real_dir = root.join("library/entries/real_entry");
        let orig_meta = fs::read_to_string(real_dir.join("metadata.json")).expect("read meta");

        let alias_dir = root.join("library/entries/alias_save_internal");
        symlink(&real_dir, &alias_dir).expect("create internal symlink");
        let mut forged = real_entry.clone();
        forged.id = "alias_save_internal".to_string();
        forged.title = "上書き試行".to_string();

        assert!(
            store
                .save(&forged, &src_file.to_string_lossy(), None)
                .is_err(),
            "save must reject internal symlink entry"
        );
        assert_eq!(
            fs::read_to_string(real_dir.join("metadata.json")).expect("meta unchanged"),
            orig_meta
        );
        assert!(store.delete("alias_save_internal").is_err());
        assert!(real_dir.is_dir());

        // Also reject direct update/copy/resolve when files or parent dirs inside a real entry are symlinked
        let mut inner_entry = real_entry;
        inner_entry.id = "inner_symlink_entry".to_string();
        inner_entry.thumbnail_rel_path = Some("thumbnail.png".to_string());
        inner_entry.companion_rel_paths = vec!["asset/comp.mtl".to_string()];
        store
            .save(&inner_entry, &src_file.to_string_lossy(), None)
            .expect("save inner_symlink_entry");
        let inner_dir = root.join("library/entries/inner_symlink_entry");
        let inner_asset = inner_dir.join("asset/sample.png");
        let _ = fs::remove_file(&inner_asset);
        symlink(inner_dir.join("metadata.json"), &inner_asset).expect("symlink asset to metadata");
        assert!(store.resolve_entry_asset_path(&inner_entry).is_err());
        assert!(store
            .copy_entry_assets_to_dir(&inner_entry, &root.join("import_out").to_string_lossy())
            .is_err());
        assert!(store
            .save(&inner_entry, &src_file.to_string_lossy(), None)
            .is_err());

        // Replace asset with real file, then symlink thumbnail & companion internally
        let _ = fs::remove_file(&inner_asset);
        fs::copy(&src_file, &inner_asset).expect("restore real asset");
        let inner_thumb = inner_dir.join("thumbnail.png");
        let _ = fs::remove_file(&inner_thumb);
        symlink(inner_dir.join("metadata.json"), &inner_thumb)
            .expect("symlink thumbnail to metadata");
        assert!(store
            .resolve_entry_thumbnail_path(&inner_entry)
            .expect("thumb returns None")
            .is_none());
        let inner_comp = inner_dir.join("asset/comp.mtl");
        symlink(inner_dir.join("metadata.json"), &inner_comp)
            .expect("symlink companion to metadata");
        assert!(store
            .copy_entry_assets_to_dir(&inner_entry, &root.join("import_out2").to_string_lossy())
            .is_err());

        // Symlink metadata.json inside entry -> get/update must reject
        let inner_meta = inner_dir.join("metadata.json");
        let backup_meta = root.join("backup_meta.json");
        fs::copy(&inner_meta, &backup_meta).expect("backup meta");
        let _ = fs::remove_file(&inner_meta);
        symlink(&backup_meta, &inner_meta).expect("symlink metadata");
        assert!(store.get("inner_symlink_entry").is_err());
        assert!(store.update(&inner_entry).is_err());

        let _ = fs::remove_dir_all(&root);
    }
}
