use std::sync::Arc;

use shitateya_core::app::{
    execute_content_aware_fill_image, execute_photo_restoration_file, ContentAwareFillImageRequest,
    ContentAwareFillRect, PhotoRestorationFileRequest,
};
use shitateya_core::features::project::application::flows::{LayerPatch, ProjectSnapshot};
use shitateya_core::features::project::domain::{
    BlendMode, BrushStrokeMode, CanvasSelection, CanvasSpec, ColorAdjustment, ColorWheelOffset,
    ColorWheelsSpec, CropRect, CurveControlPoint, HslAdjustment, HslBandAdjustment, Layer,
    LayerBrushStroke, LayerEffectEntry, LayerEffectKind, LayerKind, LayerTransform,
    LevelsAdjustment, LevelsChannel, MediaAsset, MediaAssetKind, Model3dLayerSpec,
    ProjectToneCurve, SelectionShape, ShapeKind, ShapeLayerPatch, ShapeLayerSpec, TextAlign,
    TextLayerPatch, TextLayerSpec, WorkspaceMode,
};
use shitateya_core::features::render::domain::{
    CompareCropRect, ContentAwareFillConfig, ExportCandidateSpec, ExportComparisonRequest,
    ImageExportFormat, ImageExportOptions, RgbHistogram,
};
use shitateya_core::features::timeline::domain::RationalFps;
use tauri::State;

use crate::commands::timeline::to_timeline_snapshot_dto;
use crate::commands::{run_blocking, AppState};
use crate::contracts::{
    AddLayerEffectInput, AddLayerInput, AddMediaAssetsInput, AddMediaAssetsResultDto,
    AddShapeLayerInput, AddTextLayerInput, AppError, AppendLayerBrushStrokeInput,
    ApplyAdjustmentInput, ApplyCropInput, AssetMoveDto, AssetReferenceDto, AssetUserDto,
    AssetUserKindDto, BlendModeDto, BrushPointDto, BrushStrokeModeDto, BundleMissingAssetDto,
    BundleProjectsInput, BundledProjectEntryDto, CanvasSelectionDto, CanvasSpecDto,
    CheckFontResolutionInput, ClearLayerBrushStrokesInput, ClearSelectionInput, ColorAdjustmentDto,
    ColorWheelOffsetDto, ColorWheelsSpecDto, CompareCropRectDto, CompareImageExportCandidatesInput,
    ContentAwareFillImageInput, ContentAwareFillImageResultDto, CreateProjectInput, CropRectDto,
    CurveControlPointDto, DuplicateLayerInput, ExcludedAssetEntryDto, ExportCandidateMetricsDto,
    ExportComparisonResultDto, ExportImageInput, ExportImageResultDto, ExportPsdInput,
    ExportPsdResultDto, ExtractBundleProjectInput, ExtractedBundleProjectReportDto,
    FontResolutionDiagnosticDto, FontTargetKindDto, HslAdjustmentDto, HslBandAdjustmentDto,
    ImageExportFormatDto, ImportPsdInput, LayerBrushStrokeDto, LayerDto, LayerEffectEntryDto,
    LayerEffectKindDto, LayerKindDto, LayerTransformDto, LevelsAdjustmentDto, LevelsChannelDto,
    MediaAssetDto, MediaAssetKindDto, Model3dLayerSpecDto, MultiProjectBundleReportDto,
    OpenProjectInput, PhotoHistogramDto, PreviewMetaDto, ProjectSnapshotDto, ProjectToneCurveDto,
    RemoveLayerEffectInput, RemoveLayerInput, RemoveMediaAssetInput, RenameLayerInput,
    ReorderLayersInput, RestorePhotoImageInput, RestorePhotoImageResultDto, SamplePhotoPixelInput,
    SampledPixelDto, SaveProjectInput, SelectionShapeDto, SetColorWheelsInput, SetLayerLockedInput,
    SetLayerTransformInput, SetSelectionInput, SetToneCurveInput, SetWorkspaceInput, ShapeKindDto,
    ShapeLayerSpecDto, TextAlignDto, TextLayerSpecDto, UpdateLayerInput,
    UpdateProjectSettingsInput, UpdateProjectSettingsResultDto, UpdateShapeLayerInput,
    UpdateTextLayerInput, WorkspaceModeDto,
};
use shitateya_core::features::project::domain::asset_links::{
    AssetMove, AssetReference, AssetUser, AssetUserKind, BundleMissingAsset, BundledProjectEntry,
    ExcludedAssetEntry, MultiProjectBundleRequest,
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
pub async fn open_project(
    state: State<'_, AppState>,
    input: OpenProjectInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let snapshot = core.open_project_from_path(&input.path, "gui")?;
        let recorded_path = snapshot.file_path.as_deref().unwrap_or(input.path.as_str());
        let _ = core.record_recent_project(recorded_path, &snapshot.document.name);
        Ok(to_project_snapshot_dto(snapshot))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn save_project(
    state: State<'_, AppState>,
    input: SaveProjectInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let snapshot = core.save_project_to_path(&input.project_id, &input.path)?;
        let recorded_path = snapshot.file_path.as_deref().unwrap_or(input.path.as_str());
        let _ = core.record_recent_project(recorded_path, &snapshot.document.name);
        Ok(to_project_snapshot_dto(snapshot))
    })
    .await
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
pub fn update_project_settings(
    state: State<'_, AppState>,
    input: UpdateProjectSettingsInput,
) -> Result<UpdateProjectSettingsResultDto, AppError> {
    let (snapshot, timeline) = match (input.fps_num, input.fps_den) {
        (Some(num), Some(den)) => {
            let rate =
                RationalFps::new(num, den).map_err(shitateya_core::app::CoreError::Timeline)?;
            state.core.update_project_settings_rational(
                &input.project_id,
                input.width,
                input.height,
                rate,
                input.drop_frame_timecode.unwrap_or(false),
                input.background_hex,
                "gui",
            )?
        }
        _ => state.core.update_project_settings(
            &input.project_id,
            input.width,
            input.height,
            input.fps,
            input.background_hex,
            "gui",
        )?,
    };
    Ok(UpdateProjectSettingsResultDto {
        project: to_project_snapshot_dto(snapshot),
        timeline: to_timeline_snapshot_dto(timeline),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn add_media_assets(
    state: State<'_, AppState>,
    input: AddMediaAssetsInput,
) -> Result<AddMediaAssetsResultDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let (snapshot, added) = core.add_media_assets(&input.project_id, &input.paths, "gui")?;
        let project_id = snapshot.document.id.clone();
        Ok(AddMediaAssetsResultDto {
            project: to_project_snapshot_dto(snapshot),
            added_assets: added
                .into_iter()
                .map(|asset| to_media_asset_dto(&project_id, asset))
                .collect(),
        })
    })
    .await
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
    let snapshot = match input.kind {
        LayerKindDto::SolidFill => match input.fill_hex {
            Some(fill_hex) => {
                state
                    .core
                    .add_solid_fill_layer(&input.project_id, input.name, fill_hex, "gui")?
            }
            None => state.core.add_layer(
                &input.project_id,
                input.name,
                LayerKind::SolidFill,
                None,
                "gui",
            )?,
        },
        LayerKindDto::Text => match input.text_spec {
            Some(spec) => state.core.add_text_layer(
                &input.project_id,
                input.name,
                from_text_spec_dto(spec),
                "gui",
            )?,
            None => {
                state
                    .core
                    .add_layer(&input.project_id, input.name, LayerKind::Text, None, "gui")?
            }
        },
        LayerKindDto::Image | LayerKindDto::Adjustment | LayerKindDto::Model3d => {
            state.core.add_layer(
                &input.project_id,
                input.name,
                from_layer_kind_dto(input.kind),
                input.source_path,
                "gui",
            )?
        }
    };
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn check_font_resolution(
    state: State<'_, AppState>,
    input: CheckFontResolutionInput,
) -> Result<FontResolutionDiagnosticDto, AppError> {
    let resolution = match input.target.unwrap_or(FontTargetKindDto::PhotoText) {
        FontTargetKindDto::PhotoText => state
            .core
            .resolve_photo_text_font(&input.font_family, Some(&input.text))?,
        FontTargetKindDto::Subtitle => state
            .core
            .resolve_subtitle_font(&input.font_family, Some(&input.text))?,
    };
    let warnings = resolution.warning_messages_ja();
    let missing_glyphs = resolution
        .missing_glyphs
        .iter()
        .map(|ch| ch.to_string())
        .collect();
    Ok(FontResolutionDiagnosticDto {
        requested_family: resolution.requested_family,
        resolved_family: resolution.resolved_family,
        fell_back: resolution.fell_back,
        missing_glyphs,
        warnings,
    })
}

#[tauri::command]
#[specta::specta]
pub fn add_text_layer(
    state: State<'_, AppState>,
    input: AddTextLayerInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.add_text_layer(
        &input.project_id,
        input.name,
        from_text_spec_dto(input.spec),
        "gui",
    )?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn add_shape_layer(
    state: State<'_, AppState>,
    input: AddShapeLayerInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.add_shape_layer_at(
        &input.project_id,
        input.name,
        from_shape_spec_dto(input.spec),
        input.x,
        input.y,
        "gui",
    )?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn update_text_layer(
    state: State<'_, AppState>,
    input: UpdateTextLayerInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let outline_color_hex = if input.clear_outline_color.unwrap_or(false) {
        Some(None)
    } else {
        input.outline_color_hex.map(Some)
    };
    let patch = TextLayerPatch {
        text: input.text,
        font_family: input.font_family,
        font_size: input.font_size,
        color_hex: input.color_hex,
        align: input.align.map(from_text_align_dto),
        line_height: input.line_height,
        outline_color_hex,
        outline_width: input.outline_width,
    };
    let snapshot =
        state
            .core
            .update_text_layer(&input.project_id, &input.layer_id, patch, "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn update_shape_layer(
    state: State<'_, AppState>,
    input: UpdateShapeLayerInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let fill_hex = if input.clear_fill.unwrap_or(false) {
        Some(None)
    } else {
        input.fill_hex.map(Some)
    };
    let stroke_hex = if input.clear_stroke.unwrap_or(false) {
        Some(None)
    } else {
        input.stroke_hex.map(Some)
    };
    let patch = ShapeLayerPatch {
        kind: input.kind.map(from_shape_kind_dto),
        fill_hex,
        stroke_hex,
        stroke_width: input.stroke_width,
        corner_radius: input.corner_radius,
        width_px: input.width_px,
        height_px: input.height_px,
        x: input.x,
        y: input.y,
    };
    let snapshot =
        state
            .core
            .update_shape_layer(&input.project_id, &input.layer_id, patch, "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn duplicate_layer(
    state: State<'_, AppState>,
    input: DuplicateLayerInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state
        .core
        .duplicate_layer(&input.project_id, &input.layer_id, "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn remove_layer(
    state: State<'_, AppState>,
    input: RemoveLayerInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state
        .core
        .remove_layer(&input.project_id, &input.layer_id, "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn rename_layer(
    state: State<'_, AppState>,
    input: RenameLayerInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot =
        state
            .core
            .rename_layer(&input.project_id, &input.layer_id, input.new_name, "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn set_layer_locked(
    state: State<'_, AppState>,
    input: SetLayerLockedInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot =
        state
            .core
            .set_layer_locked(&input.project_id, &input.layer_id, input.locked, "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn set_layer_transform(
    state: State<'_, AppState>,
    input: SetLayerTransformInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.set_layer_transform(
        &input.project_id,
        &input.layer_id,
        from_layer_transform_dto(input.transform),
        "gui",
    )?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn add_layer_effect(
    state: State<'_, AppState>,
    input: AddLayerEffectInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.add_layer_effect(
        &input.project_id,
        &input.layer_id,
        from_layer_effect_entry_dto(input.effect),
        "gui",
    )?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn remove_layer_effect(
    state: State<'_, AppState>,
    input: RemoveLayerEffectInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.remove_layer_effect(
        &input.project_id,
        &input.layer_id,
        &input.effect_id,
        "gui",
    )?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub async fn get_photo_histogram(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<PhotoHistogramDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let histogram = core.get_photo_histogram(&project_id)?;
        Ok(to_histogram_dto(histogram))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn import_psd(
    state: State<'_, AppState>,
    input: ImportPsdInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let snapshot = core.import_psd(&input.project_id, &input.psd_path, "gui")?;
        Ok(to_project_snapshot_dto(snapshot))
    })
    .await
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
pub fn set_tone_curve(
    state: State<'_, AppState>,
    input: SetToneCurveInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.set_tone_curve(
        &input.project_id,
        from_tone_curve_dto(input.tone_curve),
        "gui",
    )?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn set_color_wheels(
    state: State<'_, AppState>,
    input: SetColorWheelsInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.set_color_wheels(
        &input.project_id,
        from_color_wheels_dto(input.color_wheels),
        "gui",
    )?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn set_selection(
    state: State<'_, AppState>,
    input: SetSelectionInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.set_selection(
        &input.project_id,
        from_selection_dto(input.selection),
        "gui",
    )?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn clear_selection(
    state: State<'_, AppState>,
    input: ClearSelectionInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.clear_selection(&input.project_id, "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn append_layer_brush_stroke(
    state: State<'_, AppState>,
    input: AppendLayerBrushStrokeInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot = state.core.append_layer_brush_stroke(
        &input.project_id,
        &input.layer_id,
        from_brush_stroke_dto(input.stroke),
        "gui",
    )?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub fn clear_layer_brush_strokes(
    state: State<'_, AppState>,
    input: ClearLayerBrushStrokesInput,
) -> Result<ProjectSnapshotDto, AppError> {
    let snapshot =
        state
            .core
            .clear_layer_brush_strokes(&input.project_id, &input.layer_id, "gui")?;
    Ok(to_project_snapshot_dto(snapshot))
}

#[tauri::command]
#[specta::specta]
pub async fn content_aware_fill_image(
    input: ContentAwareFillImageInput,
) -> Result<ContentAwareFillImageResultDto, AppError> {
    run_blocking(move || {
        let mut config = ContentAwareFillConfig::default();
        if let Some(patch_radius) = input.patch_radius {
            config.patch_radius = patch_radius;
        }
        if let Some(search_radius) = input.search_radius {
            config.search_radius = search_radius;
        }
        if let Some(color_adaptation) = input.color_adaptation {
            if !color_adaptation.is_finite() || !(0.0..=1.0).contains(&color_adaptation) {
                return Err(AppError::InvalidInput(
                    "color_adaptation は有限数（0.0〜1.0）で指定してください。".to_string(),
                ));
            }
            config.color_adaptation = color_adaptation as f32;
        }
        if let Some(feather_px) = input.feather_px {
            config.feather_px = feather_px;
        }
        if let Some(seed) = input.seed {
            config.seed = u64::from(seed);
        }
        config.max_iterations = input.max_iterations;

        let req = ContentAwareFillImageRequest {
            input_path: std::path::PathBuf::from(input.input_path),
            output_path: std::path::PathBuf::from(input.output_path),
            fill_mask_path: input.fill_mask_path.map(std::path::PathBuf::from),
            exclusion_mask_path: input.exclusion_mask_path.map(std::path::PathBuf::from),
            fill_rects: input
                .fill_rects
                .unwrap_or_default()
                .into_iter()
                .map(|r| ContentAwareFillRect {
                    x: r.x,
                    y: r.y,
                    width: r.width,
                    height: r.height,
                })
                .collect(),
            exclusion_rects: input
                .exclusion_rects
                .unwrap_or_default()
                .into_iter()
                .map(|r| ContentAwareFillRect {
                    x: r.x,
                    y: r.y,
                    width: r.width,
                    height: r.height,
                })
                .collect(),
            config,
            overwrite: input.overwrite.unwrap_or(false),
        };

        let report = execute_content_aware_fill_image(&req)?;
        let filled_pixels = u32::try_from(report.filled_pixels).unwrap_or(u32::MAX);
        let excluded_pixels = u32::try_from(report.excluded_pixels).unwrap_or(u32::MAX);
        let candidate_patches = u32::try_from(report.candidate_patches).unwrap_or(u32::MAX);
        Ok(ContentAwareFillImageResultDto {
            output_path: report.output_path,
            width: report.width,
            height: report.height,
            filled_pixels,
            excluded_pixels,
            iterations: report.iterations,
            candidate_patches,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn shitateya_restore_photo(
    input: RestorePhotoImageInput,
) -> Result<RestorePhotoImageResultDto, AppError> {
    run_blocking(move || {
        let req = PhotoRestorationFileRequest {
            input_path: std::path::PathBuf::from(input.input_path),
            output_path: std::path::PathBuf::from(input.output_path),
            preset: input.preset,
            luma_denoise: input.luma_denoise,
            chroma_denoise: input.chroma_denoise,
            patch_radius: input.patch_radius,
            search_radius: input.search_radius,
            dehaze: input.dehaze,
            clarity: input.clarity,
            sharpen_amount: input.sharpen_amount,
            sharpen_radius: input.sharpen_radius,
            sharpen_threshold: input.sharpen_threshold,
            strength: input.strength,
            output_format: input.output_format,
            quality: input.quality,
            speed: input.speed,
            overwrite: input.overwrite.unwrap_or(false),
        };
        let report = execute_photo_restoration_file(&req)?;
        Ok(RestorePhotoImageResultDto {
            output_path: report.output_path,
            width: report.width,
            height: report.height,
            input_format: report.input_format,
            output_format: report.output_format,
            applied_preset: report.applied_preset,
            strength: report.strength,
            active_pixels: u32::try_from(report.active_pixels).unwrap_or(u32::MAX),
            transparent_pixels: u32::try_from(report.transparent_pixels).unwrap_or(u32::MAX),
            alpha_preserved: report.alpha_preserved,
            luma_noise_reduction_score: report.luma_noise_reduction_score,
            chroma_noise_reduction_score: report.chroma_noise_reduction_score,
            noise_reduction_db: report.noise_reduction_db,
            sharpness_delta: report.sharpness_delta,
            dehaze_contrast_gain: report.dehaze_contrast_gain,
            estimated_atmospheric_light: report.estimated_atmospheric_light.to_vec(),
            mean_transmission: report.mean_transmission,
            mean_abs_delta_rgb: report.mean_abs_delta_rgb,
            output_bytes: u32::try_from(report.output_bytes).unwrap_or(u32::MAX),
            elapsed_ms: u32::try_from(report.elapsed_ms).unwrap_or(u32::MAX),
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn sample_photo_pixel(
    state: State<'_, AppState>,
    input: SamplePhotoPixelInput,
) -> Result<SampledPixelDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let [r, g, b, a] = core.sample_photo_pixel(&input.project_id, input.x, input.y)?;
        Ok(SampledPixelDto {
            x: input.x,
            y: input.y,
            r,
            g,
            b,
            a,
            hex: format!("#{r:02x}{g:02x}{b:02x}"),
        })
    })
    .await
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
pub async fn get_preview_meta(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<PreviewMetaDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let rendered = core.render_project_preview_bounded(&project_id, 1600)?;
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
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn export_image(
    state: State<'_, AppState>,
    input: ExportImageInput,
) -> Result<ExportImageResultDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let format = to_image_export_format(input.format);
        let options = ImageExportOptions {
            quality: input.quality,
            speed: input.speed,
            scale: input.scale,
            output_width: input.output_width,
            output_height: input.output_height,
        };
        let result = core.export_project_image_with_options(
            &input.project_id,
            &input.output_path,
            format,
            &options,
        )?;
        Ok(ExportImageResultDto {
            output_path: result.output_path,
            format: input.format,
            width: result.width,
            height: result.height,
            byte_size: result.byte_size,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn compare_image_export_candidates(
    state: State<'_, AppState>,
    input: CompareImageExportCandidatesInput,
) -> Result<ExportComparisonResultDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let target_max_bytes = match input.target_max_bytes {
            Some(v) if !v.is_finite() || v < 0.0 || v.fract() != 0.0 || v > u64::MAX as f64 => {
                return Err(AppError::InvalidInput(
                    "targetMaxBytes must be a non-negative integer".to_string(),
                ));
            }
            Some(v) => Some(v as u64),
            None => None,
        };
        let candidates = input.candidates.map(|list| {
            list.into_iter()
                .map(|c| ExportCandidateSpec {
                    label: c.label,
                    format: to_image_export_format(c.format),
                    quality: c.quality,
                    speed: c.speed,
                })
                .collect()
        });
        let crop = input.crop.map(|c| CompareCropRect {
            x: c.x,
            y: c.y,
            width: c.width,
            height: c.height,
        });
        let request = ExportComparisonRequest {
            candidates,
            target_max_bytes,
            crop,
            require_alpha: input.require_alpha,
            include_preview_base64: input.include_preview_base64.unwrap_or(true),
            out_dir: input.out_dir,
        };
        let result = core.compare_project_export_candidates(&input.project_id, &request)?;
        Ok(ExportComparisonResultDto {
            width: result.width,
            height: result.height,
            compared_region: CompareCropRectDto {
                x: result.compared_region.x,
                y: result.compared_region.y,
                width: result.compared_region.width,
                height: result.compared_region.height,
            },
            source_has_alpha: result.source_has_alpha,
            require_alpha_effective: result.require_alpha_effective,
            target_max_bytes: result.target_max_bytes.map(|b| b as f64),
            baseline_png_bytes: result.baseline_png_bytes as f64,
            recommended_index: result.recommended_index.and_then(|i| u32::try_from(i).ok()),
            candidates: result
                .candidates
                .into_iter()
                .map(|c| ExportCandidateMetricsDto {
                    index: u32::try_from(c.index).unwrap_or(u32::MAX),
                    label: c.label,
                    format: to_image_export_format_dto(c.format),
                    quality: c.quality,
                    speed: c.speed,
                    quality_applied: c.quality_applied,
                    speed_applied: c.speed_applied,
                    byte_size: c.byte_size as f64,
                    savings_vs_png_percent: c.savings_vs_png_percent,
                    within_target_budget: c.within_target_budget,
                    psnr_db: c.psnr_db,
                    ssim: c.ssim,
                    max_pixel_error: c.max_pixel_error,
                    source_has_alpha: c.source_has_alpha,
                    alpha_match_rate: c.alpha_match_rate,
                    alpha_lost: c.alpha_lost,
                    preview_png_base64: c.preview_png_base64,
                    output_path: c.output_path,
                    preview_output_path: c.preview_output_path,
                })
                .collect(),
        })
    })
    .await
}

fn to_image_export_format(dto: ImageExportFormatDto) -> ImageExportFormat {
    match dto {
        ImageExportFormatDto::Png => ImageExportFormat::Png,
        ImageExportFormatDto::Jpeg => ImageExportFormat::Jpeg,
        ImageExportFormatDto::Webp => ImageExportFormat::Webp,
        ImageExportFormatDto::Avif => ImageExportFormat::Avif,
    }
}

fn to_image_export_format_dto(format: ImageExportFormat) -> ImageExportFormatDto {
    match format {
        ImageExportFormat::Png => ImageExportFormatDto::Png,
        ImageExportFormat::Jpeg => ImageExportFormatDto::Jpeg,
        ImageExportFormat::Webp => ImageExportFormatDto::Webp,
        ImageExportFormat::Avif => ImageExportFormatDto::Avif,
    }
}

#[tauri::command]
#[specta::specta]
pub async fn export_psd(
    state: State<'_, AppState>,
    input: ExportPsdInput,
) -> Result<ExportPsdResultDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let result = core.export_project_psd(&input.project_id, &input.output_path)?;
        Ok(ExportPsdResultDto {
            output_path: result.output_path,
            width: result.width,
            height: result.height,
            layer_count: result.layer_count,
            byte_size: result.byte_size,
        })
    })
    .await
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
        MediaAssetKind::Model3d => MediaAssetKindDto::Model3d,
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
        redistributable: asset.redistributable,
    }
}

#[tauri::command]
#[specta::specta]
pub async fn bundle_projects(
    state: State<'_, AppState>,
    input: BundleProjectsInput,
) -> Result<MultiProjectBundleReportDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let request = MultiProjectBundleRequest {
            project_files: input.project_files,
            output_dir: input.output_dir,
            excluded_non_redistributable_paths: input
                .excluded_non_redistributable_paths
                .unwrap_or_default(),
        };
        let report = core.bundle_projects(&request)?;
        Ok(MultiProjectBundleReportDto {
            output_dir: report.output_dir,
            bundled_projects: report
                .bundled_projects
                .into_iter()
                .map(to_bundled_project_entry_dto)
                .collect(),
            shared_assets_dir: report.shared_assets_dir,
            unique_shared_assets: report.unique_shared_assets,
            total_asset_references: report.total_asset_references,
            deduplicated_reference_count: report.deduplicated_reference_count,
            naive_individual_bytes: report.naive_individual_bytes as f64,
            deduplicated_shared_bytes: report.deduplicated_shared_bytes as f64,
            dedup_saved_bytes: report.dedup_saved_bytes as f64,
            dedup_saved_percent: report.dedup_saved_percent,
            savings_kind: report.savings_kind,
            excluded_non_redistributable: report
                .excluded_non_redistributable
                .into_iter()
                .map(to_excluded_asset_entry_dto)
                .collect(),
            missing: report
                .missing
                .into_iter()
                .map(to_bundle_missing_asset_dto)
                .collect(),
            copied_assets: report
                .copied_assets
                .into_iter()
                .map(to_asset_move_dto)
                .collect(),
            reused_assets: report
                .reused_assets
                .into_iter()
                .map(to_asset_move_dto)
                .collect(),
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn extract_bundle_project(
    state: State<'_, AppState>,
    input: ExtractBundleProjectInput,
) -> Result<ExtractedBundleProjectReportDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let report = core.extract_bundle_project(&input.bundled_project_path, &input.output_dir)?;
        Ok(ExtractedBundleProjectReportDto {
            source_project_path: report.source_project_path,
            output_dir: report.output_dir,
            extracted_project_path: report.extracted_project_path,
            assets_dir: report.assets_dir,
            project_name: report.project_name,
            copied_assets: report
                .copied_assets
                .into_iter()
                .map(to_asset_move_dto)
                .collect(),
            reused_assets: report
                .reused_assets
                .into_iter()
                .map(to_asset_move_dto)
                .collect(),
            extracted_bytes: report.extracted_bytes as f64,
            excluded_non_redistributable: report
                .excluded_non_redistributable
                .into_iter()
                .map(to_excluded_asset_entry_dto)
                .collect(),
            missing: report
                .missing
                .into_iter()
                .map(to_asset_reference_dto)
                .collect(),
            settings_manifest_path: report.settings_manifest_path,
        })
    })
    .await
}

fn to_asset_user_kind_dto(kind: AssetUserKind) -> AssetUserKindDto {
    match kind {
        AssetUserKind::Layer => AssetUserKindDto::Layer,
        AssetUserKind::MediaAsset => AssetUserKindDto::MediaAsset,
        AssetUserKind::TimelineClip => AssetUserKindDto::TimelineClip,
        AssetUserKind::AudioSplitEdit => AssetUserKindDto::AudioSplitEdit,
    }
}

fn to_asset_user_dto(user: AssetUser) -> AssetUserDto {
    AssetUserDto {
        kind: to_asset_user_kind_dto(user.kind),
        id: user.id,
        name: user.name,
        track_id: user.track_id,
        compound_id: user.compound_id,
        compound_name: user.compound_name,
    }
}

fn to_asset_reference_dto(reference: AssetReference) -> AssetReferenceDto {
    AssetReferenceDto {
        path: reference.path,
        used_by: reference
            .used_by
            .into_iter()
            .map(to_asset_user_dto)
            .collect(),
    }
}

fn to_asset_move_dto(mv: AssetMove) -> AssetMoveDto {
    AssetMoveDto {
        from: mv.from,
        to: mv.to,
    }
}

fn to_bundled_project_entry_dto(entry: BundledProjectEntry) -> BundledProjectEntryDto {
    BundledProjectEntryDto {
        original_path: entry.original_path,
        bundled_project_path: entry.bundled_project_path,
        project_name: entry.project_name,
        asset_count: entry.asset_count,
        missing_count: entry.missing_count,
        excluded_count: entry.excluded_count,
        settings_manifest_path: entry.settings_manifest_path,
    }
}

fn to_excluded_asset_entry_dto(entry: ExcludedAssetEntry) -> ExcludedAssetEntryDto {
    ExcludedAssetEntryDto {
        path: entry.path,
        reason: entry.reason,
        used_by_projects: entry.used_by_projects,
    }
}

fn to_bundle_missing_asset_dto(entry: BundleMissingAsset) -> BundleMissingAssetDto {
    BundleMissingAssetDto {
        project_path: entry.project_path,
        path: entry.path,
        used_by: entry.used_by.into_iter().map(to_asset_user_dto).collect(),
    }
}

fn from_layer_kind_dto(dto: LayerKindDto) -> LayerKind {
    match dto {
        LayerKindDto::Image => LayerKind::Image,
        LayerKindDto::Adjustment => LayerKind::Adjustment,
        LayerKindDto::Text => LayerKind::Text,
        LayerKindDto::SolidFill => LayerKind::SolidFill,
        LayerKindDto::Model3d => LayerKind::Model3d,
    }
}

fn to_layer_kind_dto(kind: LayerKind) -> LayerKindDto {
    match kind {
        LayerKind::Image => LayerKindDto::Image,
        LayerKind::Adjustment => LayerKindDto::Adjustment,
        LayerKind::Text => LayerKindDto::Text,
        LayerKind::SolidFill => LayerKindDto::SolidFill,
        LayerKind::Model3d => LayerKindDto::Model3d,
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
        BlendModeDto::SoftLight => BlendMode::SoftLight,
        BlendModeDto::HardLight => BlendMode::HardLight,
        BlendModeDto::ColorDodge => BlendMode::ColorDodge,
        BlendModeDto::ColorBurn => BlendMode::ColorBurn,
        BlendModeDto::LinearDodge => BlendMode::LinearDodge,
        BlendModeDto::LinearBurn => BlendMode::LinearBurn,
        BlendModeDto::Difference => BlendMode::Difference,
        BlendModeDto::Exclusion => BlendMode::Exclusion,
        BlendModeDto::Hue => BlendMode::Hue,
        BlendModeDto::Saturation => BlendMode::Saturation,
        BlendModeDto::Color => BlendMode::Color,
        BlendModeDto::Luminosity => BlendMode::Luminosity,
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
        BlendMode::SoftLight => BlendModeDto::SoftLight,
        BlendMode::HardLight => BlendModeDto::HardLight,
        BlendMode::ColorDodge => BlendModeDto::ColorDodge,
        BlendMode::ColorBurn => BlendModeDto::ColorBurn,
        BlendMode::LinearDodge => BlendModeDto::LinearDodge,
        BlendMode::LinearBurn => BlendModeDto::LinearBurn,
        BlendMode::Difference => BlendModeDto::Difference,
        BlendMode::Exclusion => BlendModeDto::Exclusion,
        BlendMode::Hue => BlendModeDto::Hue,
        BlendMode::Saturation => BlendModeDto::Saturation,
        BlendMode::Color => BlendModeDto::Color,
        BlendMode::Luminosity => BlendModeDto::Luminosity,
    }
}

fn from_levels_channel_dto(dto: LevelsChannelDto) -> LevelsChannel {
    LevelsChannel {
        in_black: dto.in_black,
        gamma: dto.gamma,
        in_white: dto.in_white,
        out_black: dto.out_black,
        out_white: dto.out_white,
    }
}

fn to_levels_channel_dto(ch: LevelsChannel) -> LevelsChannelDto {
    LevelsChannelDto {
        in_black: ch.in_black,
        gamma: ch.gamma,
        in_white: ch.in_white,
        out_black: ch.out_black,
        out_white: ch.out_white,
    }
}

fn from_levels_dto(dto: LevelsAdjustmentDto) -> LevelsAdjustment {
    LevelsAdjustment {
        rgb: from_levels_channel_dto(dto.rgb),
        r: from_levels_channel_dto(dto.r),
        g: from_levels_channel_dto(dto.g),
        b: from_levels_channel_dto(dto.b),
    }
}

fn to_levels_dto(levels: LevelsAdjustment) -> LevelsAdjustmentDto {
    LevelsAdjustmentDto {
        rgb: to_levels_channel_dto(levels.rgb),
        r: to_levels_channel_dto(levels.r),
        g: to_levels_channel_dto(levels.g),
        b: to_levels_channel_dto(levels.b),
    }
}

fn from_hsl_band_dto(dto: HslBandAdjustmentDto) -> HslBandAdjustment {
    HslBandAdjustment {
        hue: dto.hue,
        saturation: dto.saturation,
        lightness: dto.lightness,
    }
}

fn to_hsl_band_dto(band: HslBandAdjustment) -> HslBandAdjustmentDto {
    HslBandAdjustmentDto {
        hue: band.hue,
        saturation: band.saturation,
        lightness: band.lightness,
    }
}

fn from_hsl_dto(dto: HslAdjustmentDto) -> HslAdjustment {
    HslAdjustment {
        master: from_hsl_band_dto(dto.master),
        red: from_hsl_band_dto(dto.red),
        orange: from_hsl_band_dto(dto.orange),
        yellow: from_hsl_band_dto(dto.yellow),
        green: from_hsl_band_dto(dto.green),
        aqua: from_hsl_band_dto(dto.aqua),
        blue: from_hsl_band_dto(dto.blue),
        purple: from_hsl_band_dto(dto.purple),
        magenta: from_hsl_band_dto(dto.magenta),
    }
}

fn to_hsl_dto(hsl: HslAdjustment) -> HslAdjustmentDto {
    HslAdjustmentDto {
        master: to_hsl_band_dto(hsl.master),
        red: to_hsl_band_dto(hsl.red),
        orange: to_hsl_band_dto(hsl.orange),
        yellow: to_hsl_band_dto(hsl.yellow),
        green: to_hsl_band_dto(hsl.green),
        aqua: to_hsl_band_dto(hsl.aqua),
        blue: to_hsl_band_dto(hsl.blue),
        purple: to_hsl_band_dto(hsl.purple),
        magenta: to_hsl_band_dto(hsl.magenta),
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
        levels: dto.levels.map(from_levels_dto),
        hsl: dto.hsl.map(from_hsl_dto),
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
        levels: adj.levels.map(to_levels_dto),
        hsl: adj.hsl.map(to_hsl_dto),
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

fn from_text_align_dto(dto: TextAlignDto) -> TextAlign {
    match dto {
        TextAlignDto::Left => TextAlign::Left,
        TextAlignDto::Center => TextAlign::Center,
        TextAlignDto::Right => TextAlign::Right,
    }
}

fn to_text_align_dto(align: TextAlign) -> TextAlignDto {
    match align {
        TextAlign::Left => TextAlignDto::Left,
        TextAlign::Center => TextAlignDto::Center,
        TextAlign::Right => TextAlignDto::Right,
    }
}

fn from_text_spec_dto(dto: TextLayerSpecDto) -> TextLayerSpec {
    TextLayerSpec {
        text: dto.text,
        font_family: dto.font_family,
        font_size: dto.font_size,
        color_hex: dto.color_hex,
        align: from_text_align_dto(dto.align),
        line_height: dto.line_height,
        outline_color_hex: dto.outline_color_hex,
        outline_width: dto.outline_width,
    }
}

fn to_text_spec_dto(spec: TextLayerSpec) -> TextLayerSpecDto {
    TextLayerSpecDto {
        text: spec.text,
        font_family: spec.font_family,
        font_size: spec.font_size,
        color_hex: spec.color_hex,
        align: to_text_align_dto(spec.align),
        line_height: spec.line_height,
        outline_color_hex: spec.outline_color_hex,
        outline_width: spec.outline_width,
    }
}

fn from_shape_kind_dto(dto: ShapeKindDto) -> ShapeKind {
    match dto {
        ShapeKindDto::Rectangle => ShapeKind::Rectangle,
        ShapeKindDto::Ellipse => ShapeKind::Ellipse,
        ShapeKindDto::RoundedRect => ShapeKind::RoundedRect,
        ShapeKindDto::Line => ShapeKind::Line,
    }
}

fn to_shape_kind_dto(kind: ShapeKind) -> ShapeKindDto {
    match kind {
        ShapeKind::Rectangle => ShapeKindDto::Rectangle,
        ShapeKind::Ellipse => ShapeKindDto::Ellipse,
        ShapeKind::RoundedRect => ShapeKindDto::RoundedRect,
        ShapeKind::Line => ShapeKindDto::Line,
    }
}

fn from_shape_spec_dto(dto: ShapeLayerSpecDto) -> ShapeLayerSpec {
    ShapeLayerSpec {
        kind: from_shape_kind_dto(dto.kind),
        fill_hex: dto.fill_hex,
        stroke_hex: dto.stroke_hex,
        stroke_width: dto.stroke_width,
        corner_radius: dto.corner_radius,
        width_px: dto.width_px,
        height_px: dto.height_px,
    }
}

fn to_shape_spec_dto(spec: ShapeLayerSpec) -> ShapeLayerSpecDto {
    ShapeLayerSpecDto {
        kind: to_shape_kind_dto(spec.kind),
        fill_hex: spec.fill_hex,
        stroke_hex: spec.stroke_hex,
        stroke_width: spec.stroke_width,
        corner_radius: spec.corner_radius,
        width_px: spec.width_px,
        height_px: spec.height_px,
    }
}

fn from_layer_transform_dto(dto: LayerTransformDto) -> LayerTransform {
    LayerTransform {
        offset_x: dto.offset_x,
        offset_y: dto.offset_y,
        scale_x: dto.scale_x,
        scale_y: dto.scale_y,
        rotation_deg: dto.rotation_deg,
        flip_x: dto.flip_x,
        flip_y: dto.flip_y,
    }
}

fn to_layer_transform_dto(transform: LayerTransform) -> LayerTransformDto {
    LayerTransformDto {
        offset_x: transform.offset_x,
        offset_y: transform.offset_y,
        scale_x: transform.scale_x,
        scale_y: transform.scale_y,
        rotation_deg: transform.rotation_deg,
        flip_x: transform.flip_x,
        flip_y: transform.flip_y,
    }
}

fn from_layer_effect_kind_dto(dto: LayerEffectKindDto) -> LayerEffectKind {
    match dto {
        LayerEffectKindDto::Blur { radius } => LayerEffectKind::Blur { radius },
        LayerEffectKindDto::DropShadow {
            offset_x,
            offset_y,
            blur_radius,
            color_hex,
            opacity,
        } => LayerEffectKind::DropShadow {
            offset_x,
            offset_y,
            blur_radius,
            color_hex,
            opacity,
        },
        LayerEffectKindDto::Stroke {
            width,
            color_hex,
            opacity,
        } => LayerEffectKind::Stroke {
            width,
            color_hex,
            opacity,
        },
        LayerEffectKindDto::RoundedMask { corner_radius } => {
            LayerEffectKind::RoundedMask { corner_radius }
        }
    }
}

fn to_layer_effect_kind_dto(kind: LayerEffectKind) -> LayerEffectKindDto {
    match kind {
        LayerEffectKind::Blur { radius } => LayerEffectKindDto::Blur { radius },
        LayerEffectKind::DropShadow {
            offset_x,
            offset_y,
            blur_radius,
            color_hex,
            opacity,
        } => LayerEffectKindDto::DropShadow {
            offset_x,
            offset_y,
            blur_radius,
            color_hex,
            opacity,
        },
        LayerEffectKind::Stroke {
            width,
            color_hex,
            opacity,
        } => LayerEffectKindDto::Stroke {
            width,
            color_hex,
            opacity,
        },
        LayerEffectKind::RoundedMask { corner_radius } => {
            LayerEffectKindDto::RoundedMask { corner_radius }
        }
    }
}

fn from_layer_effect_entry_dto(dto: LayerEffectEntryDto) -> LayerEffectEntry {
    LayerEffectEntry {
        id: dto.id,
        enabled: dto.enabled,
        effect: from_layer_effect_kind_dto(dto.effect),
    }
}

fn to_layer_effect_entry_dto(entry: LayerEffectEntry) -> LayerEffectEntryDto {
    LayerEffectEntryDto {
        id: entry.id,
        enabled: entry.enabled,
        effect: to_layer_effect_kind_dto(entry.effect),
    }
}

fn from_tone_curve_dto(dto: ProjectToneCurveDto) -> ProjectToneCurve {
    let map_pts = |pts: Vec<CurveControlPointDto>| {
        pts.into_iter()
            .map(|pt| CurveControlPoint { x: pt.x, y: pt.y })
            .collect()
    };
    ProjectToneCurve {
        rgb: map_pts(dto.rgb),
        red: map_pts(dto.red),
        green: map_pts(dto.green),
        blue: map_pts(dto.blue),
    }
}

fn to_tone_curve_dto(curve: ProjectToneCurve) -> ProjectToneCurveDto {
    let map_pts = |pts: Vec<CurveControlPoint>| {
        pts.into_iter()
            .map(|pt| CurveControlPointDto { x: pt.x, y: pt.y })
            .collect()
    };
    ProjectToneCurveDto {
        rgb: map_pts(curve.rgb),
        red: map_pts(curve.red),
        green: map_pts(curve.green),
        blue: map_pts(curve.blue),
    }
}

fn from_color_wheel_offset_dto(dto: ColorWheelOffsetDto) -> ColorWheelOffset {
    ColorWheelOffset {
        r: dto.r,
        g: dto.g,
        b: dto.b,
        luma: dto.luma,
    }
}

fn to_color_wheel_offset_dto(offset: ColorWheelOffset) -> ColorWheelOffsetDto {
    ColorWheelOffsetDto {
        r: offset.r,
        g: offset.g,
        b: offset.b,
        luma: offset.luma,
    }
}

fn from_color_wheels_dto(dto: ColorWheelsSpecDto) -> ColorWheelsSpec {
    ColorWheelsSpec {
        lift: from_color_wheel_offset_dto(dto.lift),
        gamma: from_color_wheel_offset_dto(dto.gamma),
        gain: from_color_wheel_offset_dto(dto.gain),
    }
}

fn to_color_wheels_dto(wheels: ColorWheelsSpec) -> ColorWheelsSpecDto {
    ColorWheelsSpecDto {
        lift: to_color_wheel_offset_dto(wheels.lift),
        gamma: to_color_wheel_offset_dto(wheels.gamma),
        gain: to_color_wheel_offset_dto(wheels.gain),
    }
}

fn from_selection_dto(dto: CanvasSelectionDto) -> CanvasSelection {
    CanvasSelection {
        shape: match dto.shape {
            SelectionShapeDto::Rectangle => SelectionShape::Rectangle,
            SelectionShapeDto::Ellipse => SelectionShape::Ellipse,
        },
        x: dto.x,
        y: dto.y,
        width: dto.width,
        height: dto.height,
        feather_px: dto.feather_px,
        inverted: dto.inverted,
    }
}

fn to_selection_dto(selection: CanvasSelection) -> CanvasSelectionDto {
    CanvasSelectionDto {
        shape: match selection.shape {
            SelectionShape::Rectangle => SelectionShapeDto::Rectangle,
            SelectionShape::Ellipse => SelectionShapeDto::Ellipse,
        },
        x: selection.x,
        y: selection.y,
        width: selection.width,
        height: selection.height,
        feather_px: selection.feather_px,
        inverted: selection.inverted,
    }
}

fn from_brush_stroke_dto(dto: LayerBrushStrokeDto) -> LayerBrushStroke {
    LayerBrushStroke {
        id: dto.id,
        mode: match dto.mode {
            BrushStrokeModeDto::Paint => BrushStrokeMode::Paint,
            BrushStrokeModeDto::MaskHide => BrushStrokeMode::MaskHide,
            BrushStrokeModeDto::MaskReveal => BrushStrokeMode::MaskReveal,
        },
        color_hex: dto.color_hex,
        radius_px: dto.radius_px,
        hardness: dto.hardness,
        opacity: dto.opacity,
        points: dto.points.into_iter().map(|pt| (pt.x, pt.y)).collect(),
        selection: None,
    }
}

fn to_brush_stroke_dto(stroke: LayerBrushStroke) -> LayerBrushStrokeDto {
    LayerBrushStrokeDto {
        id: stroke.id,
        mode: match stroke.mode {
            BrushStrokeMode::Paint => BrushStrokeModeDto::Paint,
            BrushStrokeMode::MaskHide => BrushStrokeModeDto::MaskHide,
            BrushStrokeMode::MaskReveal => BrushStrokeModeDto::MaskReveal,
        },
        color_hex: stroke.color_hex,
        radius_px: stroke.radius_px,
        hardness: stroke.hardness,
        opacity: stroke.opacity,
        points: stroke
            .points
            .into_iter()
            .map(|(x, y)| BrushPointDto { x, y })
            .collect(),
    }
}

fn to_histogram_dto(histogram: RgbHistogram) -> PhotoHistogramDto {
    PhotoHistogramDto {
        r: histogram.r.to_vec(),
        g: histogram.g.to_vec(),
        b: histogram.b.to_vec(),
        luma: histogram.luma.to_vec(),
        mean_luminance: histogram.mean_luminance,
        pixel_count: histogram.pixel_count as f64,
    }
}

fn to_model3d_layer_spec_dto(spec: Model3dLayerSpec) -> Model3dLayerSpecDto {
    Model3dLayerSpecDto {
        position: spec.position,
        rotation_deg: spec.rotation_deg,
        scale: spec.scale,
        camera_position: spec.camera_position,
        camera_target: spec.camera_target,
        camera_fov_y_deg: spec.camera_fov_y_deg,
        camera_roll_deg: spec.camera_roll_deg,
        ambient_intensity: spec.ambient_intensity,
        key_light_direction: spec.key_light_direction,
        key_light_intensity: spec.key_light_intensity,
        key_light_color_hex: spec.key_light_color_hex,
        base_color_hex: spec.base_color_hex,
        metallic: spec.metallic,
        roughness: spec.roughness,
        supersample: spec.supersample,
        environment_preset: spec.environment_preset.as_str().to_string(),
        environment_intensity: spec.environment_intensity,
        rim_light_intensity: spec.rim_light_intensity,
        ground_shadow_enabled: spec.ground_shadow_enabled,
        ground_shadow_opacity: spec.ground_shadow_opacity,
        ground_shadow_softness: spec.ground_shadow_softness,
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
        transform: Some(to_layer_transform_dto(layer.transform)),
        effects: Some(
            layer
                .effects
                .into_iter()
                .map(to_layer_effect_entry_dto)
                .collect(),
        ),
        text_spec: layer.text_spec.map(to_text_spec_dto),
        shape_spec: layer.shape_spec.map(to_shape_spec_dto),
        fill_hex: layer.fill_hex,
        model3d_spec: layer.model3d_spec.map(to_model3d_layer_spec_dto),
        brush_strokes: Some(
            layer
                .brush_strokes
                .into_iter()
                .map(to_brush_stroke_dto)
                .collect(),
        ),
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
        tone_curve: Some(to_tone_curve_dto(doc.tone_curve)),
        color_wheels: Some(to_color_wheels_dto(doc.color_wheels)),
        selection: doc.selection.map(to_selection_dto),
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
        production_context: doc
            .production_context
            .map(crate::commands::project_hub::to_production_context_dto),
    }
}
