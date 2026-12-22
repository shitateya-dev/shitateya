use std::sync::Arc;

use shitateya_core::features::project::domain::hub::{
    DialogDirs, DialogKind, DiscoveredProjectFile, ProjectHubSnapshot, ProjectSourceKind,
    RecentProjectEntry, RegisteredFolder,
};
use tauri::State;

use crate::commands::{run_blocking, AppState};
use crate::contracts::{
    AddRegisteredProjectFolderInput, AppError, DialogDirsDto, DialogKindDto,
    DiscoveredProjectFileDto, GetDialogDirInput, ProjectHubSnapshotDto, ProjectSourceKindDto,
    RecentProjectEntryDto, RecordRecentProjectInput, RegisteredFolderDto,
    RemoveRegisteredProjectFolderInput, ResolveNewProjectSavePathInput, SetDefaultProjectsDirInput,
    SetDialogDirInput,
};

#[tauri::command]
#[specta::specta]
pub async fn get_project_hub(
    state: State<'_, AppState>,
) -> Result<ProjectHubSnapshotDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || Ok(to_hub_snapshot_dto(core.get_project_hub()?))).await
}

#[tauri::command]
#[specta::specta]
pub async fn set_default_projects_dir(
    state: State<'_, AppState>,
    input: SetDefaultProjectsDirInput,
) -> Result<ProjectHubSnapshotDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        Ok(to_hub_snapshot_dto(
            core.set_default_projects_dir(&input.dir)?,
        ))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn add_registered_project_folder(
    state: State<'_, AppState>,
    input: AddRegisteredProjectFolderInput,
) -> Result<ProjectHubSnapshotDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        Ok(to_hub_snapshot_dto(core.add_registered_project_folder(
            &input.path,
            input.label.as_deref(),
        )?))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn remove_registered_project_folder(
    state: State<'_, AppState>,
    input: RemoveRegisteredProjectFolderInput,
) -> Result<ProjectHubSnapshotDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        Ok(to_hub_snapshot_dto(core.remove_registered_project_folder(
            &input.folder_id_or_path,
        )?))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn record_recent_project(
    state: State<'_, AppState>,
    input: RecordRecentProjectInput,
) -> Result<ProjectHubSnapshotDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        Ok(to_hub_snapshot_dto(
            core.record_recent_project(&input.path, &input.title)?,
        ))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub fn get_dialog_dir(
    state: State<'_, AppState>,
    input: GetDialogDirInput,
) -> Result<Option<String>, AppError> {
    Ok(state
        .core
        .get_dialog_dir(from_dialog_kind_dto(input.kind))?)
}

#[tauri::command]
#[specta::specta]
pub fn set_dialog_dir(
    state: State<'_, AppState>,
    input: SetDialogDirInput,
) -> Result<DialogDirsDto, AppError> {
    let dirs = state
        .core
        .set_dialog_dir(from_dialog_kind_dto(input.kind), &input.dir)?;
    Ok(to_dialog_dirs_dto(dirs))
}

#[tauri::command]
#[specta::specta]
pub fn resolve_new_project_save_path(
    state: State<'_, AppState>,
    input: ResolveNewProjectSavePathInput,
) -> Result<String, AppError> {
    Ok(state
        .core
        .resolve_new_project_save_path(input.requested_path.as_deref(), &input.project_name)?)
}

fn from_dialog_kind_dto(kind: DialogKindDto) -> DialogKind {
    match kind {
        DialogKindDto::ProjectOpen => DialogKind::ProjectOpen,
        DialogKindDto::ProjectSave => DialogKind::ProjectSave,
        DialogKindDto::MediaImport => DialogKind::MediaImport,
        DialogKindDto::ExportOutput => DialogKind::ExportOutput,
    }
}

fn to_dialog_dirs_dto(dirs: DialogDirs) -> DialogDirsDto {
    DialogDirsDto {
        project_open: dirs.project_open,
        project_save: dirs.project_save,
        media_import: dirs.media_import,
        export_output: dirs.export_output,
    }
}

fn to_source_kind_dto(kind: ProjectSourceKind) -> ProjectSourceKindDto {
    match kind {
        ProjectSourceKind::DefaultFolder => ProjectSourceKindDto::DefaultFolder,
        ProjectSourceKind::RegisteredFolder => ProjectSourceKindDto::RegisteredFolder,
        ProjectSourceKind::Recent => ProjectSourceKindDto::Recent,
    }
}

fn to_registered_folder_dto(folder: RegisteredFolder) -> RegisteredFolderDto {
    RegisteredFolderDto {
        id: folder.id,
        label: folder.label,
        path: folder.path,
        added_at: folder.added_at,
    }
}

fn to_recent_entry_dto(entry: RecentProjectEntry) -> RecentProjectEntryDto {
    RecentProjectEntryDto {
        path: entry.path,
        title: entry.title,
        last_opened_at: entry.last_opened_at,
    }
}

fn to_discovered_project_dto(item: DiscoveredProjectFile) -> DiscoveredProjectFileDto {
    DiscoveredProjectFileDto {
        path: item.path,
        canonical_path: item.canonical_path,
        file_name: item.file_name,
        title: item.title,
        width: item.width,
        height: item.height,
        fps: item.fps,
        layer_count: item.layer_count,
        clip_count: item.clip_count,
        modified_at: item.modified_at,
        modified_unix_secs: item.modified_unix_secs as f64,
        source_kind: to_source_kind_dto(item.source_kind),
        source_folder_id: item.source_folder_id,
        source_folder_label: item.source_folder_label,
        source_folder_path: item.source_folder_path,
        relative_path: item.relative_path,
        parent_display_path: item.parent_display_path,
        is_recent: item.is_recent,
        is_last_opened: item.is_last_opened,
        last_opened_at: item.last_opened_at,
    }
}

fn to_hub_snapshot_dto(snapshot: ProjectHubSnapshot) -> ProjectHubSnapshotDto {
    ProjectHubSnapshotDto {
        default_projects_dir: snapshot.default_projects_dir,
        default_projects_dir_is_custom: snapshot.default_projects_dir_is_custom,
        registered_folders: snapshot
            .registered_folders
            .into_iter()
            .map(to_registered_folder_dto)
            .collect(),
        recent_projects: snapshot
            .recent_projects
            .into_iter()
            .map(to_recent_entry_dto)
            .collect(),
        last_opened_project_path: snapshot.last_opened_project_path,
        dialog_dirs: to_dialog_dirs_dto(snapshot.dialog_dirs),
        projects: snapshot
            .projects
            .into_iter()
            .map(to_discovered_project_dto)
            .collect(),
    }
}
