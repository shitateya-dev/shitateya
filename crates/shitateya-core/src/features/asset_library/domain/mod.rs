use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

pub const DEFAULT_ASSET_RATING: u8 = 5;
pub const MIN_ASSET_RATING: u8 = 1;
pub const MAX_ASSET_RATING: u8 = 5;
pub const THUMBNAIL_DIMENSION_PX: u32 = 256;

const MODEL3D_EXTENSIONS: &[&str] = &["glb", "gltf", "obj", "stl"];
const IMAGE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "avif", "bmp", "tif", "tiff", "gif", "psd",
];
const VIDEO_EXTENSIONS: &[&str] = &["mp4", "mov", "mkv", "webm", "avi", "m4v", "ts", "mts"];
const AUDIO_EXTENSIONS: &[&str] = &["mp3", "wav", "flac", "m4a", "aac", "ogg", "opus", "aiff"];

const MTL_TEXTURE_DIRECTIVES: &[&str] = &[
    "map_kd", "map_ka", "map_ks", "map_ns", "map_d", "map_bump", "bump", "norm", "disp", "decal",
    "refl", "map_pr", "map_pm", "map_ps", "map_ke",
];

fn default_rating() -> u8 {
    DEFAULT_ASSET_RATING
}

#[derive(Debug, Clone, Error, PartialEq, Eq)]
pub enum AssetLibraryError {
    #[error("Asset library entry not found: {0}")]
    NotFound(String),
    #[error("Invalid asset library specification: {0}")]
    InvalidSpec(String),
    #[error("Asset library storage error: {0}")]
    Storage(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssetLibraryKind {
    #[serde(rename = "model3d")]
    Model3d,
    Image,
    Video,
    Audio,
}

impl AssetLibraryKind {
    /// Auto-detects asset kind from a filename or path extension.
    pub fn from_filename(filename: &str) -> Option<Self> {
        let ext = extract_extension_lower(filename)?;
        if MODEL3D_EXTENSIONS.contains(&ext.as_str()) {
            Some(Self::Model3d)
        } else if IMAGE_EXTENSIONS.contains(&ext.as_str()) {
            Some(Self::Image)
        } else if VIDEO_EXTENSIONS.contains(&ext.as_str()) {
            Some(Self::Video)
        } else if AUDIO_EXTENSIONS.contains(&ext.as_str()) {
            Some(Self::Audio)
        } else {
            None
        }
    }

    pub fn from_str_loose(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "model3d" | "model_3d" | "3d" => Some(Self::Model3d),
            "image" => Some(Self::Image),
            "video" => Some(Self::Video),
            "audio" => Some(Self::Audio),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Model3d => "model3d",
            Self::Image => "image",
            Self::Video => "video",
            Self::Audio => "audio",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AssetGeometrySpecs {
    pub format: String,
    pub vertex_count: u32,
    pub triangle_count: u32,
    pub material_count: u32,
    pub bounds_size: [f32; 3],
    pub has_textures: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssetCreationRecipe {
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub script: Option<String>,
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default)]
    pub quality_notes: String,
    #[serde(default)]
    pub style_summary: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default = "default_rating")]
    pub rating: u8,
}

impl Default for AssetCreationRecipe {
    fn default() -> Self {
        Self {
            language: None,
            script: None,
            prompt: None,
            quality_notes: String::new(),
            style_summary: String::new(),
            tags: Vec::new(),
            rating: DEFAULT_ASSET_RATING,
        }
    }
}

impl AssetCreationRecipe {
    pub fn normalized(mut self) -> Self {
        self.language = self
            .language
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        self.script = self.script.filter(|s| !s.trim().is_empty());
        self.prompt = self
            .prompt
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        self.quality_notes = self.quality_notes.trim().to_string();
        self.style_summary = self.style_summary.trim().to_string();
        self.tags = normalize_tags(self.tags);
        if self.rating == 0 {
            self.rating = DEFAULT_ASSET_RATING;
        }
        self
    }

    pub fn validate(&self) -> Result<(), AssetLibraryError> {
        if !(MIN_ASSET_RATING..=MAX_ASSET_RATING).contains(&self.rating) {
            return Err(AssetLibraryError::InvalidSpec(format!(
                "rating must be within {MIN_ASSET_RATING}..={MAX_ASSET_RATING}, got {}",
                self.rating
            )));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AssetLibraryEntry {
    pub id: String,
    pub title: String,
    pub kind: AssetLibraryKind,
    pub original_filename: String,
    pub stored_rel_path: String,
    #[serde(default)]
    pub companion_rel_paths: Vec<String>,
    #[serde(default)]
    pub thumbnail_rel_path: Option<String>,
    pub file_size_bytes: u64,
    #[serde(default)]
    pub geometry: Option<AssetGeometrySpecs>,
    #[serde(default)]
    pub recipe: AssetCreationRecipe,
    pub created_at_iso: String,
    pub updated_at_iso: String,
    #[serde(default)]
    pub used_in_projects: Vec<String>,
}

impl AssetLibraryEntry {
    pub fn validate(&self) -> Result<(), AssetLibraryError> {
        validate_entry_id(&self.id)?;
        if self.title.trim().is_empty() {
            return Err(AssetLibraryError::InvalidSpec(
                "asset library title must not be empty".to_string(),
            ));
        }
        if self.original_filename.trim().is_empty() {
            return Err(AssetLibraryError::InvalidSpec(
                "original_filename must not be empty".to_string(),
            ));
        }
        validate_safe_rel_path(&self.stored_rel_path)?;
        for companion in &self.companion_rel_paths {
            validate_safe_rel_path(companion)?;
        }
        if let Some(ref thumb) = self.thumbnail_rel_path {
            validate_safe_rel_path(thumb)?;
        }
        self.recipe.validate()?;
        Ok(())
    }

    pub fn matches_query(&self, query: &AssetLibraryQuery) -> bool {
        if let Some(kind) = query.kind {
            if self.kind != kind {
                return false;
            }
        }
        if let Some(min_rating) = query.min_rating {
            if self.recipe.rating < min_rating {
                return false;
            }
        }
        for raw_tag in &query.tags {
            let needle = raw_tag.trim().to_lowercase();
            if needle.is_empty() {
                continue;
            }
            let matched = self
                .recipe
                .tags
                .iter()
                .any(|tag| tag.to_lowercase().contains(&needle));
            if !matched {
                return false;
            }
        }
        if let Some(raw_text) = query.text.as_deref() {
            let trimmed = raw_text.trim();
            if !trimmed.is_empty() {
                let haystack = self.search_haystack_lower();
                let all_tokens_match = trimmed
                    .split_whitespace()
                    .all(|token| haystack.contains(&token.to_lowercase()));
                if !all_tokens_match {
                    return false;
                }
            }
        }
        true
    }

    pub fn record_project_usage(&mut self, project_label: &str, now_iso: &str) -> bool {
        let trimmed = project_label.trim();
        if trimmed.is_empty() {
            return false;
        }
        let changed = if self.used_in_projects.iter().any(|p| p == trimmed) {
            false
        } else {
            self.used_in_projects.push(trimmed.to_string());
            true
        };
        if changed && !now_iso.trim().is_empty() {
            self.updated_at_iso = now_iso.to_string();
        }
        changed
    }

    fn search_haystack_lower(&self) -> String {
        let mut parts = vec![
            self.title.to_lowercase(),
            self.original_filename.to_lowercase(),
            self.recipe.style_summary.to_lowercase(),
            self.recipe.quality_notes.to_lowercase(),
        ];
        if let Some(ref prompt) = self.recipe.prompt {
            parts.push(prompt.to_lowercase());
        }
        for tag in &self.recipe.tags {
            parts.push(tag.to_lowercase());
        }
        parts.join("\n")
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssetLibraryQuery {
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub kind: Option<AssetLibraryKind>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub min_rating: Option<u8>,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SaveAssetToLibraryRequest {
    pub source_path: String,
    pub title: String,
    #[serde(default)]
    pub kind: Option<AssetLibraryKind>,
    #[serde(default)]
    pub recipe: AssetCreationRecipe,
    #[serde(default)]
    pub source_project: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateAssetLibraryEntryRequest {
    pub entry_id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub script: Option<String>,
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default)]
    pub quality_notes: Option<String>,
    #[serde(default)]
    pub style_summary: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub rating: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectImportTarget {
    pub project_id: String,
    pub project_label: String,
    pub project_dir: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImportedLibraryAsset {
    pub entry: AssetLibraryEntry,
    pub imported_path: String,
    pub media_asset_id: String,
    pub project_id: String,
}

/// Persistence contract for the cross-project Shared Asset Library.
pub trait AssetLibraryPort: Send + Sync {
    fn save(
        &self,
        entry: &AssetLibraryEntry,
        source_asset_path: &str,
        rendered_thumbnail_png: Option<&[u8]>,
    ) -> Result<AssetLibraryEntry, AssetLibraryError>;

    fn list(&self) -> Result<Vec<AssetLibraryEntry>, AssetLibraryError>;

    fn get(&self, entry_id: &str) -> Result<Option<AssetLibraryEntry>, AssetLibraryError>;

    fn update(&self, entry: &AssetLibraryEntry) -> Result<AssetLibraryEntry, AssetLibraryError>;

    fn delete(&self, entry_id: &str) -> Result<bool, AssetLibraryError>;

    fn resolve_entry_asset_path(
        &self,
        entry: &AssetLibraryEntry,
    ) -> Result<String, AssetLibraryError>;

    fn resolve_entry_thumbnail_path(
        &self,
        entry: &AssetLibraryEntry,
    ) -> Result<Option<String>, AssetLibraryError>;

    fn copy_entry_assets_to_dir(
        &self,
        entry: &AssetLibraryEntry,
        target_dir: &str,
    ) -> Result<String, AssetLibraryError>;

    fn read_thumbnail_bytes(
        &self,
        entry: &AssetLibraryEntry,
    ) -> Result<Option<Vec<u8>>, AssetLibraryError>;
}

/// Optional 3D geometry & studio thumbnail inspector injected from the Composition Root.
pub trait AssetLibraryInspectorPort: Send + Sync {
    fn inspect_3d_geometry(&self, source_path: &str) -> Option<AssetGeometrySpecs>;
    fn render_3d_thumbnail_png(
        &self,
        source_path: &str,
        width: u32,
        height: u32,
    ) -> Option<Vec<u8>>;
}

/// Clock & unique ID generator port for library entries.
pub trait AssetLibraryClockPort: Send + Sync {
    fn now_iso8601(&self) -> String;
    fn generate_entry_id(&self, title_or_filename: &str) -> String;
}

/// Cross-slice project import bridge injected from the Composition Root.
pub trait ProjectAssetImportPort: Send + Sync {
    fn project_import_target(
        &self,
        project_id: &str,
    ) -> Result<ProjectImportTarget, AssetLibraryError>;

    fn register_media_asset(
        &self,
        project_id: &str,
        asset_path: &str,
        source: &str,
    ) -> Result<String, AssetLibraryError>;
}

/// Validates an asset library entry ID against path traversal and unsafe characters.
pub fn validate_entry_id(id: &str) -> Result<(), AssetLibraryError> {
    let trimmed = id.trim();
    if trimmed.is_empty() || trimmed != id || trimmed.len() > 80 {
        return Err(AssetLibraryError::InvalidSpec(format!(
            "asset library entry id '{id}' must be 1..=80 characters without leading/trailing whitespace"
        )));
    }
    if !trimmed
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
    {
        return Err(AssetLibraryError::InvalidSpec(format!(
            "asset library entry id '{id}' may only contain ASCII letters, digits, '-' and '_'"
        )));
    }
    Ok(())
}

/// Ensures a relative path stays strictly beneath its base directory (blocks `..` and absolute paths).
pub fn validate_safe_rel_path(raw: &str) -> Result<String, AssetLibraryError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(AssetLibraryError::InvalidSpec(
            "relative asset path must not be empty".to_string(),
        ));
    }
    let normalized = trimmed.replace('\\', "/");
    if normalized.starts_with('/') {
        return Err(AssetLibraryError::InvalidSpec(format!(
            "asset path '{raw}' must be relative, not absolute"
        )));
    }
    let bytes = normalized.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err(AssetLibraryError::InvalidSpec(format!(
            "asset path '{raw}' must not include a Windows drive prefix"
        )));
    }
    let mut clean_segments = Vec::new();
    for segment in normalized.split('/') {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." {
            return Err(AssetLibraryError::InvalidSpec(format!(
                "asset path '{raw}' must not traverse parent directories ('..')"
            )));
        }
        clean_segments.push(segment);
    }
    if clean_segments.is_empty() {
        return Err(AssetLibraryError::InvalidSpec(format!(
            "asset path '{raw}' has no valid file name"
        )));
    }
    Ok(clean_segments.join("/"))
}

/// Extracts the base filename from a POSIX or Windows path string.
pub fn extract_filename(path: &str) -> Result<String, AssetLibraryError> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AssetLibraryError::InvalidSpec(
            "source_path must not be empty".to_string(),
        ));
    }
    let name = trimmed
        .rsplit(['/', '\\'])
        .next()
        .map(str::trim)
        .unwrap_or("");
    if name.is_empty() || name == "." || name == ".." {
        return Err(AssetLibraryError::InvalidSpec(format!(
            "could not determine valid filename from '{path}'"
        )));
    }
    Ok(name.to_string())
}

pub fn extract_extension_lower(path_or_filename: &str) -> Option<String> {
    let base = path_or_filename.trim().rsplit(['/', '\\']).next()?;
    let dot_idx = base.rfind('.')?;
    let ext = &base[dot_idx + 1..];
    if ext.is_empty() {
        None
    } else {
        Some(ext.to_ascii_lowercase())
    }
}

pub fn sanitize_id_slug(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_sep = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_sep = false;
        } else if !prev_sep && !out.is_empty() {
            out.push('_');
            prev_sep = true;
        }
        if out.len() >= 24 {
            break;
        }
    }
    let trimmed = out.trim_matches('_').to_string();
    if trimmed.is_empty() {
        "asset".to_string()
    } else {
        trimmed
    }
}

pub fn normalize_tags(tags: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen_lower = Vec::new();
    for tag in tags {
        let trimmed = tag.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_lowercase();
        if !seen_lower.contains(&lower) {
            seen_lower.push(lower);
            out.push(trimmed.to_string());
        }
    }
    out
}

const OBJ_MTL_EXTENSIONS: &[&str] = &[".mtl"];
const MTL_TEXTURE_EXTENSIONS: &[&str] = &[
    ".png", ".jpg", ".jpeg", ".webp", ".tga", ".bmp", ".tif", ".tiff", ".exr", ".hdr", ".dds",
    ".ktx", ".ktx2",
];

fn ends_with_any_ext_ignore_case(value: &str, exts: &[&str]) -> bool {
    let trimmed = value.trim_end();
    exts.iter().any(|ext| {
        trimmed.len() >= ext.len()
            && trimmed.is_char_boundary(trimmed.len() - ext.len())
            && trimmed[trimmed.len() - ext.len()..].eq_ignore_ascii_case(ext)
    })
}

/// Preserves `#` characters that belong to filenames while removing only trailing `#`
/// inline comments that appear after whitespace following a known companion extension.
fn strip_wavefront_inline_comment<'a>(raw: &'a str, known_exts: &[&str]) -> &'a str {
    let trimmed = raw.trim();
    for (idx, ch) in trimmed.char_indices() {
        if ch != '#' {
            continue;
        }
        let before = &trimmed[..idx];
        if !before.chars().next_back().is_some_and(char::is_whitespace) {
            continue;
        }
        let prefix = before.trim_end();
        let after = trimmed[idx + 1..].trim_end();
        if ends_with_any_ext_ignore_case(prefix, known_exts)
            && !ends_with_any_ext_ignore_case(after, known_exts)
        {
            return prefix;
        }
    }
    trimmed
}

/// Splits off the first whitespace-delimited token while preserving the exact remaining slice
/// (including consecutive spaces inside filenames).
fn split_first_token_preserve_rest(input: &str) -> Option<(&str, &str)> {
    let trimmed = input.trim_start();
    if trimmed.is_empty() {
        return None;
    }
    let end = trimmed
        .char_indices()
        .find(|(_, ch)| ch.is_whitespace())
        .map_or(trimmed.len(), |(idx, _)| idx);
    Some((&trimmed[..end], &trimmed[end..]))
}

/// Skips Wavefront `.mtl` texture option flags on the raw slice so consecutive spaces
/// inside texture filenames are preserved verbatim.
fn skip_mtl_map_options(raw_args: &str) -> &str {
    let mut cursor = raw_args.trim_start();
    while let Some((tok, rest)) = split_first_token_preserve_rest(cursor) {
        match tok {
            "-blendu" | "-blendv" | "-bm" | "-boost" | "-cc" | "-clamp" | "-imfchan"
            | "-texres" => {
                if let Some((_, after_val)) = split_first_token_preserve_rest(rest) {
                    cursor = after_val.trim_start();
                } else {
                    return "";
                }
            }
            "-mm" => {
                let mut next = rest;
                let mut skipped = 0;
                while skipped < 2 {
                    if let Some((_, after_val)) = split_first_token_preserve_rest(next) {
                        next = after_val;
                        skipped += 1;
                    } else {
                        return "";
                    }
                }
                cursor = next.trim_start();
            }
            "-o" | "-s" | "-t" => {
                let mut next = rest;
                let mut consumed = 0;
                while consumed < 3 {
                    let Some((num_tok, after_num)) = split_first_token_preserve_rest(next) else {
                        break;
                    };
                    if num_tok.parse::<f32>().is_ok() {
                        next = after_num;
                        consumed += 1;
                    } else {
                        break;
                    }
                }
                cursor = next.trim_start();
            }
            _ => break,
        }
    }
    cursor
}

/// Extracts safe relative `mtllib` companion filenames from a Wavefront `.obj` file.
pub fn extract_obj_companion_refs(obj_text: &str) -> Vec<String> {
    let mut refs = Vec::new();
    for raw_line in obj_text.lines() {
        let line = raw_line.trim_start();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("mtllib") {
            if rest.starts_with(char::is_whitespace) {
                let candidate = strip_wavefront_inline_comment(rest, OBJ_MTL_EXTENSIONS);
                if !candidate.is_empty() {
                    if let Ok(safe) = validate_safe_rel_path(candidate) {
                        if !refs.contains(&safe) {
                            refs.push(safe);
                        }
                    }
                }
            }
        }
    }
    refs
}

/// Extracts safe relative texture filenames referenced by `map_*` / `bump` directives in an `.mtl` file.
pub fn extract_mtl_texture_refs(mtl_text: &str) -> Vec<String> {
    let mut refs = Vec::new();
    for raw_line in mtl_text.lines() {
        let line = raw_line.trim_start();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((directive, rest)) = split_first_token_preserve_rest(line) else {
            continue;
        };
        if !MTL_TEXTURE_DIRECTIVES.contains(&directive.to_ascii_lowercase().as_str()) {
            continue;
        }
        let candidate_raw = skip_mtl_map_options(rest);
        let candidate = strip_wavefront_inline_comment(candidate_raw, MTL_TEXTURE_EXTENSIONS);
        if !candidate.is_empty() {
            if let Ok(safe) = validate_safe_rel_path(candidate) {
                if !refs.contains(&safe) {
                    refs.push(safe);
                }
            }
        }
    }
    refs
}

/// Extracts safe relative external buffer/image URIs from a glTF 2.0 `.gltf` JSON document.
pub fn extract_gltf_companion_refs(gltf_json: &str) -> Vec<String> {
    let Ok(root) = serde_json::from_str::<Value>(gltf_json) else {
        return Vec::new();
    };
    let mut refs = Vec::new();
    for section in ["buffers", "images"] {
        let Some(items) = root.get(section).and_then(Value::as_array) else {
            continue;
        };
        for item in items {
            let Some(uri) = item.get("uri").and_then(Value::as_str) else {
                continue;
            };
            let trimmed = uri.trim();
            let lower = trimmed.to_ascii_lowercase();
            if trimmed.is_empty()
                || lower.starts_with("data:")
                || lower.starts_with("http://")
                || lower.starts_with("https://")
            {
                continue;
            }
            let decoded = percent_decode_simple(trimmed);
            if let Ok(safe) = validate_safe_rel_path(&decoded) {
                if !refs.contains(&safe) {
                    refs.push(safe);
                }
            }
        }
    }
    refs
}

fn percent_decode_simple(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| raw.to_string())
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Joins a relative companion path beneath an optional subdirectory (e.g., an `.mtl` in `sub/`).
pub fn join_safe_rel_dir(
    base_rel_file: &str,
    child_rel: &str,
) -> Result<String, AssetLibraryError> {
    let clean_child = validate_safe_rel_path(child_rel)?;
    let normalized_base = base_rel_file.replace('\\', "/");
    if let Some((parent, _)) = normalized_base.rsplit_once('/') {
        if !parent.is_empty() {
            return validate_safe_rel_path(&format!("{parent}/{clean_child}"));
        }
    }
    Ok(clean_child)
}
