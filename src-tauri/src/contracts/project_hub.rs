use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum DialogKindDto {
    ProjectOpen,
    ProjectSave,
    MediaImport,
    ExportOutput,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DialogDirsDto {
    pub project_open: Option<String>,
    pub project_save: Option<String>,
    pub media_import: Option<String>,
    pub export_output: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RegisteredFolderDto {
    pub id: String,
    pub label: String,
    pub path: String,
    pub added_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RecentProjectEntryDto {
    pub path: String,
    pub title: String,
    pub last_opened_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ProjectSourceKindDto {
    DefaultFolder,
    RegisteredFolder,
    Recent,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredProjectFileDto {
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
    pub modified_unix_secs: f64,
    pub source_kind: ProjectSourceKindDto,
    pub source_folder_id: Option<String>,
    pub source_folder_label: String,
    pub source_folder_path: String,
    pub relative_path: String,
    pub parent_display_path: String,
    pub is_recent: bool,
    pub is_last_opened: bool,
    pub last_opened_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProjectHubSnapshotDto {
    pub default_projects_dir: String,
    pub default_projects_dir_is_custom: bool,
    pub registered_folders: Vec<RegisteredFolderDto>,
    pub recent_projects: Vec<RecentProjectEntryDto>,
    pub last_opened_project_path: Option<String>,
    pub dialog_dirs: DialogDirsDto,
    pub projects: Vec<DiscoveredProjectFileDto>,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetDefaultProjectsDirInput {
    pub dir: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AddRegisteredProjectFolderInput {
    pub path: String,
    pub label: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoveRegisteredProjectFolderInput {
    pub folder_id_or_path: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RecordRecentProjectInput {
    pub path: String,
    pub title: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GetDialogDirInput {
    pub kind: DialogKindDto,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetDialogDirInput {
    pub kind: DialogKindDto,
    pub dir: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ResolveNewProjectSavePathInput {
    pub requested_path: Option<String>,
    pub project_name: String,
}
