use shitateya_core::features::project::application::flows::{LayerPatch, ProjectSnapshot};
use shitateya_core::features::project::domain::{
    BlendMode, CanvasSpec, ColorAdjustment, CropRect, Layer, LayerKind, MediaAsset, MediaAssetKind,
    WorkspaceMode,
};
use shitateya_core::features::render::domain::ImageExportFormat;
use tauri::State;

use crate::commands::AppState;
use crate::contracts::{
    AddLayerInput, AddMediaAssetsInput, AddMediaAssetsResultDto, AppError, ApplyAdjustmentInput,
    ApplyCropInput, BlendModeDto, CanvasSpecDto, ColorAdjustmentDto, CreateProjectInput,
    CropRectDto, ExportImageInput, ExportImageResultDto, ImageExportFormatDto, ImportPsdInput,
    LayerDto, LayerKindDto, MediaAssetDto, MediaAssetKindDto, OpenProjectInput, PreviewMetaDto,
    ProjectSnapshotDto, RemoveMediaAssetInput, ReorderLayersInput, SaveProjectInput,
    SetWorkspaceInput, UpdateLayerInput, WorkspaceModeDto,
};

pub const MEDIA_PROTOCOL_SCHEME: &str = "shitateya-media";

#[tauri::command]
#[specta::specta]
pub fn create_project(
    state: State<'_, AppState>,
    input: CreateProjectInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state
        .core
        .create_project(input.name, from_canvas_dto(input.canvas), "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn get_project(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.get_project(&project_id)?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn open_project(
    state: State<'_, AppState>,
    input: OpenProjectInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.open_project_from_path(&input.path, "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn save_project(
    state: State<'_, AppState>,
    input: SaveProjectInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state
        .core
        .save_project_to_path(&input.project_id, &input.path)?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn set_workspace(
    state: State<'_, AppState>,
    input: SetWorkspaceInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.set_workspace(
        &input.project_id,
        from_workspace_dto(input.workspace),
        "gui",
    )?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn add_media_assets(
    state: State<'_, AppState>,
    input: AddMediaAssetsInput,
) -> Result<AddMediaAssetsResultDto, AppError> {
    let (snapshot, added) = state
        .core
        .add_media_assets(&input.project_id, &input.paths, "gui")?;
    let project_id = snapshot.document.id.clone();
    Ok(AddMediaAssetsResultDto {
        project: to_project_snapshot_dto(snapshot),
        added_assets: added
            .into_iter()
            .map(|asset| to_media_asset_dto(&project_id, asset))
            .collect(),
    })
}

#[tauri::command]
#[specta::specta]
pub fn remove_media_asset(
    state: State<'_, AppState>,
    input: RemoveMediaAssetInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state
        .core
        .remove_media_asset(&input.project_id, &input.asset_id, "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn add_layer(
    state: State<'_, AppState>,
    input: AddLayerInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.add_layer(
        &input.project_id,
        input.name,
        from_layer_kind_dto(input.kind),
        input.source_path,
        "gui",
    )?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn import_psd(
    state: State<'_, AppState>,
    input: ImportPsdInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state
        .core
        .import_psd(&input.project_id, &input.psd_path, "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn update_layer(
    state: State<'_, AppState>,
    input: UpdateLayerInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let patch = LayerPatch {
        name: input.name,
        visible: input.visible,
        opacity: input.opacity,
        blend_mode: input.blend_mode.map(from_blend_mode_dto),
        adjustment: input.adjustment.map(from_adjustment_dto),
        locked: input.locked,
    };
    let snapshot = state
        .core
        .update_layer(&input.project_id, &input.layer_id, patch, "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn reorder_layers(
    state: State<'_, AppState>,
    input: ReorderLayersInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state
        .core
        .reorder_layers(&input.project_id, &input.ordered_layer_ids, "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn apply_master_adjustment(
    state: State<'_, AppState>,
    input: ApplyAdjustmentInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.apply_master_adjustment(
        &input.project_id,
        from_adjustment_dto(input.adjustment),
        "gui",
    )?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn apply_crop(
    state: State<'_, AppState>,
    input: ApplyCropInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot =
        state
            .core
            .apply_crop(&input.project_id, input.crop.map(from_crop_dto), "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn undo_project(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.undo(&project_id, "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn redo_project(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.redo(&project_id, "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn get_preview_meta(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<PreviewMetaDto, AppError> {
    let rendered = state.core.render_project_preview(&project_id)?;
    let byte_size = u32::try_from(rendered.bytes.len()).unwrap_or(u32::MAX);
    Ok(PreviewMetaDto {
        media_uri: format!(
            "{MEDIA_PROTOCOL_SCHEME}://localhost/preview/{}/{}",
            rendered.project_id, rendered.revision
        ),
        project_id: rendered.project_id,
        revision: rendered.revision,
        width: rendered.width,
        height: rendered.height,
        mime_type: rendered.mime_type,
        byte_size,
    })
}

#[tauri::command]
#[specta::specta]
pub fn export_image(
    state: State<'_, AppState>,
    input: ExportImageInput,
) -> Result<ExportImageResultDto, AppError> {
    let format = match input.format {
        ImageExportFormatDto::Png => ImageExportFormat::Png,
        ImageExportFormatDto::Jpeg => ImageExportFormat::Jpeg,
        ImageExportFormatDto::Webp => ImageExportFormat::Webp,
    };
    let result = state
        .core
        .export_project_image(&input.project_id, &input.output_path, format)?;
    Ok(ExportImageResultDto {
        output_path: result.output_path,
        format: input.format,
        width: result.width,
        height: result.height,
        byte_size: result.byte_size,
    })
}

fn from_canvas_dto(dto: CanvasSpecDto) -> CanvasSpec {
    CanvasSpec {
        width: dto.width,
        height: dto.height,
        fps: dto.fps,
        background_hex: dto.background_hex,
    }
}

fn from_workspace_dto(dto: WorkspaceModeDto) -> WorkspaceMode {
    match dto {
        WorkspaceModeDto::Photo => WorkspaceMode::Photo,
        WorkspaceModeDto::Timeline => WorkspaceMode::Timeline,
    }
}

fn to_workspace_dto(mode: WorkspaceMode) -> WorkspaceModeDto {
    match mode {
        WorkspaceMode::Photo => WorkspaceModeDto::Photo,
        WorkspaceMode::Timeline => WorkspaceModeDto::Timeline,
    }
}

fn to_media_asset_kind_dto(kind: MediaAssetKind) -> MediaAssetKindDto {
    match kind {
        MediaAssetKind::Image => MediaAssetKindDto::Image,
        MediaAssetKind::Video => MediaAssetKindDto::Video,
        MediaAssetKind::Audio => MediaAssetKindDto::Audio,
        MediaAssetKind::Psd => MediaAssetKindDto::Psd,
    }
}

fn to_media_asset_dto(project_id: &str, asset: MediaAsset) -> MediaAssetDto {
    let thumbnail_uri = format!(
        "{MEDIA_PROTOCOL_SCHEME}://localhost/media-thumb/{project_id}/{}",
        asset.id
    );
    MediaAssetDto {
        id: asset.id,
        name: asset.name,
        path: asset.path,
        kind: to_media_asset_kind_dto(asset.kind),
        width: asset.width,
        height: asset.height,
        duration_ms: asset.duration_ms,
        fps: asset.fps,
        waveform_peaks: asset.waveform_peaks,
        file_size_bytes: asset.file_size_bytes as f64,
        thumbnail_uri,
    }
}

fn from_layer_kind_dto(dto: LayerKindDto) -> LayerKind {
    match dto {
        LayerKindDto::Image => LayerKind::Image,
        LayerKindDto::Adjustment => LayerKind::Adjustment,
        LayerKindDto::Text => LayerKind::Text,
        LayerKindDto::SolidFill => LayerKind::SolidFill,
    }
}

fn to_layer_kind_dto(kind: LayerKind) -> LayerKindDto {
    match kind {
        LayerKind::Image => LayerKindDto::Image,
        LayerKind::Adjustment => LayerKindDto::Adjustment,
        LayerKind::Text => LayerKindDto::Text,
        LayerKind::SolidFill => LayerKindDto::SolidFill,
    }
}

fn from_blend_mode_dto(dto: BlendModeDto) -> BlendMode {
    match dto {
        BlendModeDto::Normal => BlendMode::Normal,
        BlendModeDto::Multiply => BlendMode::Multiply,
        BlendModeDto::Screen => BlendMode::Screen,
        BlendModeDto::Overlay => BlendMode::Overlay,
        BlendModeDto::Darken => BlendMode::Darken,
        BlendModeDto::Lighten => BlendMode::Lighten,
    }
}

fn to_blend_mode_dto(mode: BlendMode) -> BlendModeDto {
    match mode {
        BlendMode::Normal => BlendModeDto::Normal,
        BlendMode::Multiply => BlendModeDto::Multiply,
        BlendMode::Screen => BlendModeDto::Screen,
        BlendMode::Overlay => BlendModeDto::Overlay,
        BlendMode::Darken => BlendModeDto::Darken,
        BlendMode::Lighten => BlendModeDto::Lighten,
    }
}

fn from_adjustment_dto(dto: ColorAdjustmentDto) -> ColorAdjustment {
    ColorAdjustment {
        exposure: dto.exposure,
        contrast: dto.contrast,
        highlights: dto.highlights,
        shadows: dto.shadows,
        saturation: dto.saturation,
        temperature: dto.temperature,
        tint: dto.tint,
        sharpness: dto.sharpness,
        vignette: dto.vignette,
    }
}

fn to_adjustment_dto(adj: ColorAdjustment) -> ColorAdjustmentDto {
    ColorAdjustmentDto {
        exposure: adj.exposure,
        contrast: adj.contrast,
        highlights: adj.highlights,
        shadows: adj.shadows,
        saturation: adj.saturation,
        temperature: adj.temperature,
        tint: adj.tint,
        sharpness: adj.sharpness,
        vignette: adj.vignette,
    }
}

fn from_crop_dto(dto: CropRectDto) -> CropRect {
    CropRect {
        x: dto.x,
        y: dto.y,
        width: dto.width,
        height: dto.height,
        rotation_deg: dto.rotation_deg,
    }
}

fn to_crop_dto(crop: CropRect) -> CropRectDto {
    CropRectDto {
        x: crop.x,
        y: crop.y,
        width: crop.width,
        height: crop.height,
        rotation_deg: crop.rotation_deg,
    }
}

fn to_layer_dto(layer: Layer) -> LayerDto {
    LayerDto {
        id: layer.id,
        name: layer.name,
        kind: to_layer_kind_dto(layer.kind),
        visible: layer.visible,
        opacity: layer.opacity,
        blend_mode: to_blend_mode_dto(layer.blend_mode),
        source_path: layer.source_path,
        adjustment: to_adjustment_dto(layer.adjustment),
        locked: layer.locked,
    }
}

pub fn to_project_snapshot_dto(snapshot: ProjectSnapshot) -> ProjectSnapshotDto {
    let doc = snapshot.document;
    let project_id = doc.id.clone();
    let preview_uri = format!(
        "{MEDIA_PROTOCOL_SCHEME}://localhost/preview/{}/{}",
        doc.id, doc.revision
    );
    ProjectSnapshotDto {
        id: doc.id,
        name: doc.name,
        revision: doc.revision,
        created_at: doc.created_at,
        updated_at: doc.updated_at,
        file_path: snapshot.file_path,
        canvas: CanvasSpecDto {
            width: doc.canvas.width,
            height: doc.canvas.height,
            fps: doc.canvas.fps,
            background_hex: doc.canvas.background_hex,
        },
        crop: doc.crop.map(to_crop_dto),
        master_adjustment: to_adjustment_dto(doc.master_adjustment),
        layers: doc.layers.into_iter().map(to_layer_dto).collect(),
        media_pool: doc
            .media_pool
            .into_iter()
            .map(|asset| to_media_asset_dto(&project_id, asset))
            .collect(),
        active_workspace: to_workspace_dto(doc.active_workspace),
        can_undo: snapshot.can_undo,
        can_redo: snapshot.can_redo,
        preview_uri,
    }
}
