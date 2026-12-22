//! Pure domain model and path/discovery rules for the Project Hub
//! (default project save folder, registered client/team folders, persistent recent
//! projects, and strictly separated dialog folder memories).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::production::{ProjectProductionContext, SeriesRecord};
use super::{normalize_project_save_path, ProjectError, PROJECT_FILE_EXTENSION};

pub const PROJECT_HUB_CONFIG_VERSION: u32 = 1;
pub const MAX_RECENT_PROJECTS: usize = 30;
pub const DEFAULT_SCAN_MAX_DEPTH: usize = 4;
pub const MAX_DISCOVERED_PROJECTS: usize = 500;
pub const DEFAULT_FOLDER_LABEL_JA: &str = "既定の保存先";
pub const RECENT_FOLDER_LABEL_JA: &str = "最近開いた作品";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DialogKind {
    ProjectOpen,
    ProjectSave,
    MediaImport,
    ExportOutput,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct DialogDirs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_open: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_save: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_import: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub export_output: Option<String>,
}

impl DialogDirs {
    pub fn get(&self, kind: DialogKind) -> Option<&str> {
        match kind {
            DialogKind::ProjectOpen => self.project_open.as_deref(),
            DialogKind::ProjectSave => self.project_save.as_deref(),
            DialogKind::MediaImport => self.media_import.as_deref(),
            DialogKind::ExportOutput => self.export_output.as_deref(),
        }
    }

    pub fn set(&mut self, kind: DialogKind, dir: Option<String>) {
        let cleaned = dir.and_then(|value| {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        });
        match kind {
            DialogKind::ProjectOpen => self.project_open = cleaned,
            DialogKind::ProjectSave => self.project_save = cleaned,
            DialogKind::MediaImport => self.media_import = cleaned,
            DialogKind::ExportOutput => self.export_output = cleaned,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RegisteredFolder {
    pub id: String,
    pub label: String,
    pub path: String,
    pub added_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecentProjectEntry {
    pub path: String,
    pub title: String,
    pub last_opened_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectHubConfig {
    #[serde(default = "default_hub_config_version")]
    pub version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_projects_dir: Option<String>,
    #[serde(default)]
    pub registered_folders: Vec<RegisteredFolder>,
    #[serde(default)]
    pub recent_projects: Vec<RecentProjectEntry>,
    #[serde(default)]
    pub dialog_dirs: DialogDirs,
    #[serde(default)]
    pub series: Vec<SeriesRecord>,
    #[serde(default)]
    pub next_production_uid_seq: u64,
}

fn default_hub_config_version() -> u32 {
    PROJECT_HUB_CONFIG_VERSION
}

impl Default for ProjectHubConfig {
    fn default() -> Self {
        Self {
            version: PROJECT_HUB_CONFIG_VERSION,
            default_projects_dir: None,
            registered_folders: Vec::new(),
            recent_projects: Vec::new(),
            dialog_dirs: DialogDirs::default(),
            series: Vec::new(),
            next_production_uid_seq: 0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProjectSourceKind {
    DefaultFolder,
    RegisteredFolder,
    Recent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiscoveredProjectFile {
    pub path: String,
    pub canonical_path: String,
    pub file_name: String,
    pub title: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub layer_count: u32,
    pub clip_count: u32,
    pub modified_at: String,
    pub modified_unix_secs: u64,
    pub source_kind: ProjectSourceKind,
    pub source_folder_id: Option<String>,
    pub source_folder_label: String,
    pub source_folder_path: String,
    pub relative_path: String,
    pub parent_display_path: String,
    pub is_recent: bool,
    pub is_last_opened: bool,
    pub last_opened_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub production_context: Option<ProjectProductionContext>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectHubSnapshot {
    pub default_projects_dir: String,
    pub default_projects_dir_is_custom: bool,
    pub registered_folders: Vec<RegisteredFolder>,
    pub recent_projects: Vec<RecentProjectEntry>,
    pub last_opened_project_path: Option<String>,
    pub dialog_dirs: DialogDirs,
    pub projects: Vec<DiscoveredProjectFile>,
    #[serde(default)]
    pub series: Vec<SeriesRecord>,
}

/// Sanitizes an arbitrary project title into a safe, human-readable filename stem
/// (preserving Unicode/Japanese letters while stripping illegal path characters).
pub fn sanitize_project_filename_stem(raw: &str) -> String {
    let trimmed = raw.trim();
    let mut out = String::new();
    let mut prev_space = false;

    for ch in trimmed.chars() {
        if ch.is_control()
            || matches!(
                ch,
                '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0'
            )
        {
            if !prev_space && !out.is_empty() {
                out.push('-');
                prev_space = true;
            }
            continue;
        }
        if ch.is_whitespace() {
            if !prev_space && !out.is_empty() {
                out.push('-');
                prev_space = true;
            }
            continue;
        }
        prev_space = false;
        out.push(ch);
        if out.chars().count() >= 80 {
            break;
        }
    }

    let cleaned = out.trim_matches(|ch: char| ch == '.' || ch == '-' || ch == '_' || ch == ' ');
    if cleaned.is_empty() {
        "untitled-project".to_string()
    } else {
        cleaned.to_string()
    }
}

/// Returns `true` when `raw` is a bare project filename without any directory component
/// (e.g. `"ad-plan-1"` or `"ad-plan-1.sht"`), as opposed to an explicit path like
/// `"/tmp/foo.sht"`, `"./demo.sht"`, or `"client-a/banner.sht"`.
pub fn is_bare_project_filename(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." || trimmed.starts_with('~') {
        return false;
    }
    !trimmed.contains('/') && !trimmed.contains('\\')
}

/// Joins a directory path and child filename without introducing duplicate separators.
pub fn join_dir_and_filename(dir: &str, filename: &str) -> String {
    let trimmed_dir = dir.trim_end_matches(['/', '\\']);
    let trimmed_file = filename.trim_start_matches(['/', '\\']);
    if trimmed_dir.is_empty() {
        trimmed_file.to_string()
    } else if trimmed_dir.contains('\\') && !trimmed_dir.contains('/') {
        format!("{trimmed_dir}\\{trimmed_file}")
    } else {
        format!("{trimmed_dir}/{trimmed_file}")
    }
}

/// Builds the default save file path inside `default_projects_dir` for a project name.
pub fn resolve_default_save_file_path(default_projects_dir: &str, project_name: &str) -> String {
    let stem = sanitize_project_filename_stem(project_name);
    let file_name = format!("{stem}.{PROJECT_FILE_EXTENSION}");
    join_dir_and_filename(default_projects_dir, &file_name)
}

/// Resolves the target `.sht` path when creating a project via GUI, CLI, or MCP:
/// - `requested_path` omitted/blank -> `<default_projects_dir>/<sanitized(project_name)>.sht`
/// - `requested_path` bare filename -> `<default_projects_dir>/<normalized_filename>`
/// - `requested_path` with directory -> normalized explicit path unchanged
pub fn resolve_project_create_path(
    default_projects_dir: &str,
    requested_path: Option<&str>,
    project_name: &str,
) -> Result<(String, bool), ProjectError> {
    match requested_path.map(str::trim).filter(|s| !s.is_empty()) {
        None => {
            if default_projects_dir.trim().is_empty() {
                return Err(ProjectError::InvalidSpec(
                    "Default project save directory must not be empty".to_string(),
                ));
            }
            Ok((
                resolve_default_save_file_path(default_projects_dir, project_name),
                true,
            ))
        }
        Some(raw) if is_bare_project_filename(raw) => {
            if default_projects_dir.trim().is_empty() {
                return Err(ProjectError::InvalidSpec(
                    "Default project save directory must not be empty".to_string(),
                ));
            }
            let normalized_name = normalize_project_save_path(raw)?;
            Ok((
                join_dir_and_filename(default_projects_dir, &normalized_name),
                true,
            ))
        }
        Some(explicit) => Ok((normalize_project_save_path(explicit)?, false)),
    }
}

/// Returns a readable folder label, falling back to the folder's final path segment.
pub fn normalize_folder_label(path: &str, custom_label: Option<&str>) -> String {
    if let Some(label) = custom_label.map(str::trim).filter(|s| !s.is_empty()) {
        return label.to_string();
    }
    let trimmed = path.trim().trim_end_matches(['/', '\\']);
    trimmed
        .rsplit(['/', '\\'])
        .find(|segment| !segment.is_empty())
        .unwrap_or("案件フォルダ")
        .to_string()
}

/// Inserts or promotes a project path to the front of `recent_projects` (deduplicated),
/// preserving at most `MAX_RECENT_PROJECTS` entries.
pub fn upsert_recent_project(
    recents: &mut Vec<RecentProjectEntry>,
    path: String,
    canonical_key: &str,
    title: String,
    opened_at: String,
    normalize_key: impl Fn(&str) -> String,
) {
    let clean_path = path.trim().to_string();
    if clean_path.is_empty() {
        return;
    }
    let clean_title = if title.trim().is_empty() {
        clean_path
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("Untitled Project")
            .to_string()
    } else {
        title.trim().to_string()
    };

    recents.retain(|entry| normalize_key(&entry.path) != canonical_key);
    recents.insert(
        0,
        RecentProjectEntry {
            path: clean_path,
            title: clean_title,
            last_opened_at: opened_at,
        },
    );
    if recents.len() > MAX_RECENT_PROJECTS {
        recents.truncate(MAX_RECENT_PROJECTS);
    }
}

/// Returns `true` for directories that must never be descended into during project discovery.
pub fn should_skip_scan_dir(dir_name: &str) -> bool {
    let trimmed = dir_name.trim();
    if trimmed.is_empty() || trimmed.starts_with('.') {
        return true;
    }
    matches!(
        trimmed,
        "node_modules" | "target" | "dist" | "build" | "__pycache__" | "venv"
    )
}

/// Computes a human-friendly parent directory display string relative to a root folder
/// (e.g. `""` -> `"Client A"`, `"spring/banner.sht"` -> `"Client A / spring"`).
pub fn format_parent_display_path(source_folder_label: &str, relative_path: &str) -> String {
    let normalized = relative_path.replace('\\', "/");
    let parent = match normalized.rsplit_once('/') {
        Some((dir, _)) if !dir.trim().is_empty() => dir.trim_matches('/'),
        _ => "",
    };
    if parent.is_empty() {
        source_folder_label.to_string()
    } else {
        format!("{source_folder_label} / {parent}")
    }
}

/// Extracts the last 2 parent segments of an absolute path for recent-only files
/// located outside the default or registered folders.
pub fn format_standalone_parent_path(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let without_file = match normalized.rsplit_once('/') {
        Some((dir, _)) => dir,
        None => "",
    };
    let parts: Vec<&str> = without_file
        .split('/')
        .filter(|seg| !seg.is_empty())
        .collect();
    if parts.is_empty() {
        RECENT_FOLDER_LABEL_JA.to_string()
    } else if parts.len() <= 2 {
        parts.join(" / ")
    } else {
        parts[parts.len() - 2..].join(" / ")
    }
}

fn source_priority(kind: ProjectSourceKind) -> u8 {
    match kind {
        ProjectSourceKind::DefaultFolder => 0,
        ProjectSourceKind::RegisteredFolder => 1,
        ProjectSourceKind::Recent => 2,
    }
}

/// Deduplicates discovered projects by `canonical_path`, annotates recent / last-opened flags,
/// and sorts most recently updated first (with deterministic tie-breakers).
pub fn merge_and_sort_discovered_projects(
    discovered: Vec<DiscoveredProjectFile>,
    recent_canonical_map: &BTreeMap<String, String>,
    last_opened_canonical: Option<&str>,
) -> Vec<DiscoveredProjectFile> {
    let mut by_canonical: BTreeMap<String, DiscoveredProjectFile> = BTreeMap::new();

    for mut item in discovered {
        let key = item.canonical_path.clone();
        if let Some(opened_at) = recent_canonical_map.get(&key) {
            item.is_recent = true;
            item.last_opened_at = Some(opened_at.clone());
        }
        if last_opened_canonical == Some(key.as_str()) {
            item.is_last_opened = true;
            item.is_recent = true;
        }

        match by_canonical.get(&key) {
            Some(existing)
                if source_priority(existing.source_kind) <= source_priority(item.source_kind) =>
            {
                // Keep the higher-priority folder source (DefaultFolder / RegisteredFolder over Recent).
            }
            _ => {
                by_canonical.insert(key, item);
            }
        }
    }

    let mut merged: Vec<DiscoveredProjectFile> = by_canonical.into_values().collect();
    merged.sort_by(|a, b| {
        b.modified_unix_secs
            .cmp(&a.modified_unix_secs)
            .then_with(|| b.last_opened_at.cmp(&a.last_opened_at))
            .then_with(|| a.canonical_path.cmp(&b.canonical_path))
    });
    merged
}
