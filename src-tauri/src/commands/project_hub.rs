use std::sync::Arc;

use shitateya_core::features::project::domain::hub::{
    DialogDirs, DialogKind, DiscoveredProjectFile, ProjectHubSnapshot, ProjectSourceKind,
    RecentProjectEntry, RegisteredFolder,
};
use shitateya_core::features::project::domain::production::{
    ProductionDeliverableKind, ProjectProductionContext, SeriesEpisodeRecord, SeriesRecord,
};
use tauri::State;

use crate::commands::photo::to_project_snapshot_dto;
use crate::commands::{run_blocking, AppState};
use crate::contracts::{
    AddRegisteredProjectFolderInput, AddSeriesEpisodeInput, AddSeriesEpisodeResultDto, AppError,
    AssignProjectFileProductionInput, AssignProjectProductionInput, CreateProjectSeriesInput,
    CreateProjectSeriesResultDto, DialogDirsDto, DialogKindDto, DiscoveredProjectFileDto,
    GetDialogDirInput, ProductionDeliverableKindDto, ProjectHubSnapshotDto,
    ProjectProductionContextDto, ProjectSnapshotDto, ProjectSourceKindDto, RecentProjectEntryDto,
    RecordRecentProjectInput, RegisteredFolderDto, RemoveRegisteredProjectFolderInput,
    RenameProjectSeriesInput, RenameSeriesEpisodeInput, ReorderSeriesEpisodesInput,
    ResolveNewProjectSavePathInput, SeriesEpisodeRecordDto, SeriesRecordDto,
    SetDefaultProjectsDirInput, SetDialogDirInput,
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

#[tauri::command]
#[specta::specta]
pub async fn create_project_series(
    state: State<'_, AppState>,
    input: CreateProjectSeriesInput,
) -> Result<CreateProjectSeriesResultDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let (series, hub) = core.create_series(&input.title)?;
        Ok(CreateProjectSeriesResultDto {
            series: to_series_record_dto(series),
            hub: to_hub_snapshot_dto(hub),
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn rename_project_series(
    state: State<'_, AppState>,
    input: RenameProjectSeriesInput,
) -> Result<ProjectHubSnapshotDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        Ok(to_hub_snapshot_dto(
            core.rename_series(&input.series_id, &input.new_title)?,
        ))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn add_series_episode(
    state: State<'_, AppState>,
    input: AddSeriesEpisodeInput,
) -> Result<AddSeriesEpisodeResultDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let (episode, hub) =
            core.add_series_episode(&input.series_id, &input.title, input.episode_number)?;
        Ok(AddSeriesEpisodeResultDto {
            episode: to_series_episode_dto(episode),
            hub: to_hub_snapshot_dto(hub),
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn rename_series_episode(
    state: State<'_, AppState>,
    input: RenameSeriesEpisodeInput,
) -> Result<ProjectHubSnapshotDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        Ok(to_hub_snapshot_dto(core.rename_series_episode(
            &input.series_id,
            &input.episode_id,
            &input.new_title,
        )?))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn reorder_series_episodes(
    state: State<'_, AppState>,
    input: ReorderSeriesEpisodesInput,
) -> Result<ProjectHubSnapshotDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        Ok(to_hub_snapshot_dto(core.reorder_series_episodes(
            &input.series_id,
            &input.ordered_episode_ids,
        )?))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub fn assign_project_production(
    state: State<'_, AppState>,
    input: AssignProjectProductionInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.assign_project_production(
        &input.project_id,
        input.series_id.as_deref(),
        input.episode_id.as_deref(),
        from_deliverable_kind_dto(input.deliverable_kind),
        input.share_series_settings,
        "gui",
    )?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub async fn assign_project_file_production(
    state: State<'_, AppState>,
    input: AssignProjectFileProductionInput,
) -> Result<ProjectHubSnapshotDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        Ok(to_hub_snapshot_dto(core.assign_project_file_production(
            &input.path,
            input.series_id.as_deref(),
            input.episode_id.as_deref(),
            from_deliverable_kind_dto(input.deliverable_kind),
            input.share_series_settings,
        )?))
    })
    .await
}

pub(crate) fn to_deliverable_kind_dto(
    kind: ProductionDeliverableKind,
) -> ProductionDeliverableKindDto {
    match kind {
        ProductionDeliverableKind::Standalone => ProductionDeliverableKindDto::Standalone,
        ProductionDeliverableKind::Main => ProductionDeliverableKindDto::Main,
        ProductionDeliverableKind::Trailer => ProductionDeliverableKindDto::Trailer,
        ProductionDeliverableKind::Teaser => ProductionDeliverableKindDto::Teaser,
        ProductionDeliverableKind::Digest => ProductionDeliverableKindDto::Digest,
        ProductionDeliverableKind::Bonus => ProductionDeliverableKindDto::Bonus,
    }
}

fn from_deliverable_kind_dto(kind: ProductionDeliverableKindDto) -> ProductionDeliverableKind {
    match kind {
        ProductionDeliverableKindDto::Standalone => ProductionDeliverableKind::Standalone,
        ProductionDeliverableKindDto::Main => ProductionDeliverableKind::Main,
        ProductionDeliverableKindDto::Trailer => ProductionDeliverableKind::Trailer,
        ProductionDeliverableKindDto::Teaser => ProductionDeliverableKind::Teaser,
        ProductionDeliverableKindDto::Digest => ProductionDeliverableKind::Digest,
        ProductionDeliverableKindDto::Bonus => ProductionDeliverableKind::Bonus,
    }
}

pub(crate) fn to_production_context_dto(
    ctx: ProjectProductionContext,
) -> ProjectProductionContextDto {
    ProjectProductionContextDto {
        production_uid: ctx.production_uid,
        series_id: ctx.series_id,
        series_title: ctx.series_title,
        episode_id: ctx.episode_id,
        episode_number: ctx.episode_number,
        episode_order: ctx.episode_order,
        episode_title: ctx.episode_title,
        deliverable_kind: to_deliverable_kind_dto(ctx.deliverable_kind),
        shared_scope_id: ctx.shared_scope_id,
    }
}

fn to_series_episode_dto(ep: SeriesEpisodeRecord) -> SeriesEpisodeRecordDto {
    SeriesEpisodeRecordDto {
        id: ep.id,
        episode_number: ep.episode_number,
        episode_order: ep.episode_order,
        title: ep.title,
        created_at: ep.created_at,
        updated_at: ep.updated_at,
    }
}

fn to_series_record_dto(series: SeriesRecord) -> SeriesRecordDto {
    SeriesRecordDto {
        id: series.id,
        title: series.title,
        shared_scope_id: series.shared_scope_id,
        episodes: series
            .episodes
            .into_iter()
            .map(to_series_episode_dto)
            .collect(),
        created_at: series.created_at,
        updated_at: series.updated_at,
    }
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
        production_context: item.production_context.map(to_production_context_dto),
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
        series: snapshot
            .series
            .into_iter()
            .map(to_series_record_dto)
            .collect(),
    }
}
