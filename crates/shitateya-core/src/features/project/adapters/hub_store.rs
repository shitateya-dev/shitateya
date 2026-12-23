//! Filesystem-backed Project Hub persistence (`project_hub.json`) and bounded
//! recursive `.sht` project discovery adapter.

use std::collections::HashSet;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::UNIX_EPOCH;

use serde::de::IgnoredAny;
use serde::Deserialize;

use crate::features::project::application::ports::ProjectHubStorePort;
use crate::features::project::domain::hub::{
    format_parent_display_path, format_standalone_parent_path, should_skip_scan_dir,
    DiscoveredProjectFile, ProjectHubConfig, ProjectSourceKind,
};
use crate::features::project::domain::production::ProjectProductionContext;
use crate::features::project::domain::ProjectError;

use super::format_unix_secs_iso8601;

pub const ENV_PROJECT_HUB_PATH: &str = "SHITATEYA_PROJECT_HUB_PATH";
pub const ENV_PROJECTS_DIR: &str = "SHITATEYA_PROJECTS_DIR";

static GLOBAL_HUB_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_HUB_TMP_ATTEMPTS: usize = 32;

struct HubTempFileGuard {
    path: PathBuf,
    published: bool,
}

impl Drop for HubTempFileGuard {
    fn drop(&mut self) {
        if !self.published {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn create_unique_hub_temp(target: &Path) -> Result<(fs::File, HubTempFileGuard), ProjectError> {
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("project_hub.json");
    let pid = std::process::id();
    for _ in 0..MAX_HUB_TMP_ATTEMPTS {
        let seq = GLOBAL_HUB_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp_path = target.with_file_name(format!(".{file_name}.shitateya-tmp-{pid}-{seq}"));
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
        {
            Ok(file) => {
                return Ok((
                    file,
                    HubTempFileGuard {
                        path: tmp_path,
                        published: false,
                    },
                ));
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(ProjectError::Storage(format!(
                    "Failed to create temp project hub config '{}': {err}",
                    tmp_path.display()
                )));
            }
        }
    }
    Err(ProjectError::Storage(
        "Failed to allocate a unique temporary project hub config path".to_string(),
    ))
}

pub struct FsProjectHubStore {
    config_path_override: Option<PathBuf>,
    default_dir_override: Option<PathBuf>,
}

impl Default for FsProjectHubStore {
    fn default() -> Self {
        Self::new()
    }
}

impl FsProjectHubStore {
    pub fn new() -> Self {
        Self {
            config_path_override: None,
            default_dir_override: None,
        }
    }

    pub fn with_overrides(
        config_path: Option<PathBuf>,
        default_projects_dir: Option<PathBuf>,
    ) -> Self {
        Self {
            config_path_override: config_path,
            default_dir_override: default_projects_dir,
        }
    }

    fn resolve_config_path(&self) -> PathBuf {
        if let Some(ref explicit) = self.config_path_override {
            return explicit.clone();
        }
        if let Ok(env_path) = std::env::var(ENV_PROJECT_HUB_PATH) {
            let trimmed = env_path.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed);
            }
        }
        if let Ok(xdg_config) = std::env::var("XDG_CONFIG_HOME") {
            let trimmed = xdg_config.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed)
                    .join("shitateya")
                    .join("project_hub.json");
            }
        }
        #[cfg(target_os = "macos")]
        {
            if let Ok(home) = std::env::var("HOME") {
                let trimmed = home.trim();
                if !trimmed.is_empty() {
                    return PathBuf::from(trimmed)
                        .join("Library")
                        .join("Application Support")
                        .join("Shitateya")
                        .join("project_hub.json");
                }
            }
        }
        #[cfg(target_os = "windows")]
        {
            if let Ok(appdata) = std::env::var("APPDATA") {
                let trimmed = appdata.trim();
                if !trimmed.is_empty() {
                    return PathBuf::from(trimmed)
                        .join("Shitateya")
                        .join("project_hub.json");
                }
            }
        }
        if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
            let trimmed = home.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed)
                    .join(".config")
                    .join("shitateya")
                    .join("project_hub.json");
            }
        }
        std::env::temp_dir()
            .join("shitateya")
            .join("project_hub.json")
    }

    fn resolve_system_default_projects_dir(&self) -> PathBuf {
        if let Some(ref explicit) = self.default_dir_override {
            return explicit.clone();
        }
        if let Ok(env_dir) = std::env::var(ENV_PROJECTS_DIR) {
            let trimmed = env_dir.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed);
            }
        }
        if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
            let trimmed = home.trim();
            if !trimmed.is_empty() {
                let home_path = PathBuf::from(trimmed);
                let documents = home_path.join("Documents");
                if documents.is_dir() {
                    return documents.join("Shitateya").join("Projects");
                }
                return home_path.join("Shitateya").join("Projects");
            }
        }
        std::env::temp_dir().join("Shitateya").join("Projects")
    }
}

#[derive(Deserialize)]
struct ShtPeekCanvas {
    width: Option<u32>,
    height: Option<u32>,
    fps: Option<u32>,
}

#[derive(Deserialize)]
struct ShtPeekTrack {
    #[serde(default)]
    clips: Vec<IgnoredAny>,
}

#[derive(Deserialize)]
struct ShtPeekTimeline {
    #[serde(default)]
    tracks: Vec<ShtPeekTrack>,
}

#[derive(Deserialize)]
struct ShtPeekHeader {
    name: Option<String>,
    canvas: Option<ShtPeekCanvas>,
    #[serde(default)]
    layers: Vec<IgnoredAny>,
    timeline: Option<ShtPeekTimeline>,
    #[serde(default)]
    production_context: Option<ProjectProductionContext>,
}

fn is_sht_file(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("sht"))
}

fn canonicalize_string(path: &Path) -> String {
    fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

fn read_modified_secs(path: &Path) -> u64 {
    fs::metadata(path)
        .ok()
        .and_then(|meta| meta.modified().ok())
        .and_then(|ts| ts.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |dur| dur.as_secs())
}

fn peek_sht_metadata(
    file_path: &Path,
    source_kind: ProjectSourceKind,
    source_folder_id: Option<&str>,
    source_folder_label: &str,
    source_folder_path: &str,
    relative_path: String,
    parent_display_path: String,
) -> Option<DiscoveredProjectFile> {
    if !file_path.is_file() {
        return None;
    }

    let file_name = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("project.sht")
        .to_string();
    let fallback_title = file_path
        .file_stem()
        .and_then(|n| n.to_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&file_name)
        .to_string();

    let modified_unix_secs = read_modified_secs(file_path);
    let modified_at = format_unix_secs_iso8601(modified_unix_secs);

    let parsed = fs::read_to_string(file_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<ShtPeekHeader>(&raw).ok());

    let (title, width, height, fps, layer_count, clip_count, production_context) = match parsed {
        Some(header) => {
            let title = header
                .name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or(fallback_title);
            let width = header.canvas.as_ref().and_then(|c| c.width).unwrap_or(1920);
            let height = header
                .canvas
                .as_ref()
                .and_then(|c| c.height)
                .unwrap_or(1080);
            let fps = header.canvas.as_ref().and_then(|c| c.fps).unwrap_or(30);
            let layer_count = u32::try_from(header.layers.len()).unwrap_or(u32::MAX);
            let clip_count = header
                .timeline
                .as_ref()
                .map(|tl| tl.tracks.iter().map(|t| t.clips.len()).sum::<usize>())
                .and_then(|n| u32::try_from(n).ok())
                .unwrap_or(0);
            let production_context = header
                .production_context
                .filter(|ctx| ctx.validate().is_ok());
            (
                title,
                width,
                height,
                fps,
                layer_count,
                clip_count,
                production_context,
            )
        }
        None => (fallback_title, 1920, 1080, 30, 0, 0, None),
    };

    let canonical_path = canonicalize_string(file_path);
    Some(DiscoveredProjectFile {
        path: file_path.to_string_lossy().into_owned(),
        canonical_path,
        file_name,
        title,
        width,
        height,
        fps,
        layer_count,
        clip_count,
        modified_at,
        modified_unix_secs,
        source_kind,
        source_folder_id: source_folder_id.map(str::to_string),
        source_folder_label: source_folder_label.to_string(),
        source_folder_path: source_folder_path.to_string(),
        relative_path,
        parent_display_path,
        is_recent: source_kind == ProjectSourceKind::Recent,
        is_last_opened: false,
        last_opened_at: None,
        production_context,
    })
}

struct ScanContext<'a> {
    root: &'a Path,
    max_depth: usize,
    max_entries: usize,
    source_kind: ProjectSourceKind,
    source_folder_id: Option<&'a str>,
    source_folder_label: &'a str,
    source_folder_path: &'a str,
}

fn scan_dir_recursive(
    ctx: &ScanContext<'_>,
    current: &Path,
    depth: usize,
    visited_dirs: &mut HashSet<PathBuf>,
    out: &mut Vec<DiscoveredProjectFile>,
) {
    if out.len() >= ctx.max_entries || depth > ctx.max_depth {
        return;
    }

    let canonical_dir = fs::canonicalize(current).unwrap_or_else(|_| current.to_path_buf());
    if !visited_dirs.insert(canonical_dir) {
        return;
    }

    let Ok(read_dir) = fs::read_dir(current) else {
        return;
    };

    let mut entries: Vec<PathBuf> = read_dir
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .collect();
    entries.sort();

    for path in entries {
        if out.len() >= ctx.max_entries {
            break;
        }
        if path.is_dir() {
            let dir_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default();
            if should_skip_scan_dir(dir_name) {
                continue;
            }
            if depth < ctx.max_depth {
                scan_dir_recursive(ctx, &path, depth + 1, visited_dirs, out);
            }
        } else if path.is_file() && is_sht_file(&path) {
            let rel_path = path
                .strip_prefix(ctx.root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            let parent_display = format_parent_display_path(ctx.source_folder_label, &rel_path);
            if let Some(item) = peek_sht_metadata(
                &path,
                ctx.source_kind,
                ctx.source_folder_id,
                ctx.source_folder_label,
                ctx.source_folder_path,
                rel_path,
                parent_display,
            ) {
                out.push(item);
            }
        }
    }
}

impl ProjectHubStorePort for FsProjectHubStore {
    fn load_config(&self) -> Result<ProjectHubConfig, ProjectError> {
        let path = self.resolve_config_path();
        match fs::read_to_string(&path) {
            Ok(raw) => serde_json::from_str::<ProjectHubConfig>(&raw).map_err(|err| {
                ProjectError::Storage(format!(
                    "Failed to parse project hub config '{}': {err}",
                    path.display()
                ))
            }),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(ProjectHubConfig::default()),
            Err(err) => Err(ProjectError::Storage(format!(
                "Failed to read project hub config '{}': {err}",
                path.display()
            ))),
        }
    }

    fn save_config(&self, config: &ProjectHubConfig) -> Result<(), ProjectError> {
        let target = self.resolve_config_path();
        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|err| {
                    ProjectError::Storage(format!(
                        "Failed to create project hub config directory '{}': {err}",
                        parent.display()
                    ))
                })?;
            }
        }

        let json = serde_json::to_string_pretty(config).map_err(|err| {
            ProjectError::Storage(format!("Failed to serialize project hub config: {err}"))
        })?;

        let (mut file, mut guard) = create_unique_hub_temp(&target)?;
        file.write_all(json.as_bytes()).map_err(|err| {
            ProjectError::Storage(format!(
                "Failed to write temp project hub config '{}': {err}",
                guard.path.display()
            ))
        })?;
        file.flush().map_err(|err| {
            ProjectError::Storage(format!(
                "Failed to flush temp project hub config '{}': {err}",
                guard.path.display()
            ))
        })?;
        drop(file);
        fs::rename(&guard.path, &target).map_err(|err| {
            ProjectError::Storage(format!(
                "Failed to atomically replace project hub config '{}': {err}",
                target.display()
            ))
        })?;
        guard.published = true;
        Ok(())
    }

    fn system_default_projects_dir(&self) -> String {
        self.resolve_system_default_projects_dir()
            .to_string_lossy()
            .into_owned()
    }

    fn ensure_directory(&self, dir: &str) -> Result<(), ProjectError> {
        fs::create_dir_all(dir).map_err(|err| {
            ProjectError::Storage(format!("Failed to create directory '{dir}': {err}"))
        })
    }

    fn canonicalize_path(&self, path: &str) -> String {
        canonicalize_string(Path::new(path))
    }

    fn path_exists_file(&self, path: &str) -> bool {
        Path::new(path).is_file()
    }

    fn scan_project_folder(
        &self,
        root_dir: &str,
        source_kind: ProjectSourceKind,
        source_folder_id: Option<&str>,
        source_folder_label: &str,
        max_depth: usize,
        max_entries: usize,
    ) -> Result<Vec<DiscoveredProjectFile>, ProjectError> {
        let root = Path::new(root_dir);
        if !root.is_dir() {
            return Ok(Vec::new());
        }
        let mut visited = HashSet::new();
        let mut results = Vec::new();
        let ctx = ScanContext {
            root,
            max_depth,
            max_entries,
            source_kind,
            source_folder_id,
            source_folder_label,
            source_folder_path: root_dir,
        };
        scan_dir_recursive(&ctx, root, 0, &mut visited, &mut results);
        Ok(results)
    }

    fn peek_project_file(
        &self,
        path: &str,
        source_kind: ProjectSourceKind,
        source_folder_id: Option<&str>,
        source_folder_label: &str,
        source_folder_path: &str,
    ) -> Option<DiscoveredProjectFile> {
        let file_path = Path::new(path);
        let file_name = file_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(path)
            .to_string();
        let parent_display = format_standalone_parent_path(path);
        peek_sht_metadata(
            file_path,
            source_kind,
            source_folder_id,
            source_folder_label,
            source_folder_path,
            file_name,
            parent_display,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_config_cleans_up_temp_file_when_target_is_directory() {
        let root =
            std::env::temp_dir().join(format!("shitateya_hub_cleanup_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let dir_target = root.join("project_hub.json");
        fs::create_dir_all(&dir_target).unwrap();

        let store = FsProjectHubStore::with_overrides(Some(dir_target), None);
        assert!(store.save_config(&ProjectHubConfig::default()).is_err());

        let leftovers: Vec<_> = fs::read_dir(&root)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains("shitateya-tmp"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "orphaned hub tmp files: {leftovers:?}"
        );

        let _ = fs::remove_dir_all(&root);
    }
}
