use std::sync::Arc;

use shitateya_core::features::presets::domain::{
    FilmStripEdge, SceneCompositionPreset, SceneOverlaySpec, SceneSlotSpec, SplitDividerOrientation,
};
use tauri::State;

use crate::commands::presets::{
    from_color_template_dto, from_effect_template_dto, from_keyframe_template_dto,
    from_mask_template_dto, from_subtitle_template_dto, to_color_template_dto,
    to_effect_template_dto, to_keyframe_template_dto, to_mask_template_dto,
    to_subtitle_template_dto,
};
use crate::commands::timeline::{to_subtitle_style_dto, to_timeline_snapshot_dto};
use crate::commands::{run_blocking, AppState};
use crate::contracts::{
    AppError, ApplySceneCompositionPresetInput, ApplySceneCompositionPresetResultDto,
    ApplySubtitleDefaultPresetInput, ApplySubtitleDefaultPresetResultDto,
    CaptureTimelineRangeAsScenePresetInput, DeleteSceneCompositionPresetInput, FilmStripEdgeDto,
    SaveSceneCompositionPresetInput, SceneCompositionPresetDto, SceneOverlaySpecDto,
    SceneSlotSpecDto, SplitDividerOrientationDto,
};

#[tauri::command]
#[specta::specta]
pub async fn list_scene_composition_presets(
    state: State<'_, AppState>,
) -> Result<Vec<SceneCompositionPresetDto>, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let presets = core.list_scene_composition_presets()?;
        Ok(presets.into_iter().map(to_scene_preset_dto).collect())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn save_scene_composition_preset(
    state: State<'_, AppState>,
    input: SaveSceneCompositionPresetInput,
) -> Result<SceneCompositionPresetDto, AppError> {
    let core = Arc::clone(&state.core);
    let preset = from_scene_preset_dto(input.preset);
    run_blocking(move || {
        let saved = core.save_scene_composition_preset(preset)?;
        Ok(to_scene_preset_dto(saved))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn delete_scene_composition_preset(
    state: State<'_, AppState>,
    input: DeleteSceneCompositionPresetInput,
) -> Result<(), AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        core.delete_scene_composition_preset(&input.id)?;
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn capture_timeline_range_as_scene_preset(
    state: State<'_, AppState>,
    input: CaptureTimelineRangeAsScenePresetInput,
) -> Result<SceneCompositionPresetDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let captured = core.capture_timeline_range_as_scene_preset(
            &input.project_id,
            input.start_ms,
            input.end_ms,
            input.id,
            input.name,
            input.description,
            input.tags,
        )?;
        Ok(to_scene_preset_dto(captured))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn apply_scene_composition_preset(
    state: State<'_, AppState>,
    input: ApplySceneCompositionPresetInput,
) -> Result<ApplySceneCompositionPresetResultDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let (seq, outcome) = core.apply_scene_composition_preset(
            &input.project_id,
            &input.preset_id,
            &input.media_asset_ids,
            input.insert_at_ms,
            input.duration_ms,
            input.apply_subtitle_default.unwrap_or(true),
            "gui",
        )?;
        Ok(ApplySceneCompositionPresetResultDto {
            timeline: to_timeline_snapshot_dto(seq),
            preset_id: outcome.preset_id,
            preset_name: outcome.preset_name,
            insert_at_ms: outcome.insert_at_ms,
            duration_ms: outcome.duration_ms,
            created_clip_ids: outcome.created_clip_ids,
            created_track_ids: outcome.created_track_ids,
            overlay_asset_path: outcome.overlay_asset_path,
            adjustment_clip_id: outcome.adjustment_clip_id,
            subtitle_default_applied: outcome.subtitle_default_applied,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn apply_subtitle_default_preset(
    state: State<'_, AppState>,
    input: ApplySubtitleDefaultPresetInput,
) -> Result<ApplySubtitleDefaultPresetResultDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let (seq, outcome) = core.apply_subtitle_default_preset(
            &input.project_id,
            &input.preset_id,
            input.track_id.as_deref(),
            input.apply_to_existing_cues.unwrap_or(false),
            "gui",
        )?;
        Ok(ApplySubtitleDefaultPresetResultDto {
            timeline: to_timeline_snapshot_dto(seq),
            preset_id: outcome.preset_id,
            preset_name: outcome.preset_name,
            track_id: outcome.track_id,
            updated_cue_count: u32::try_from(outcome.updated_cue_count).unwrap_or(u32::MAX),
            style: to_subtitle_style_dto(outcome.style),
        })
    })
    .await
}

fn from_film_strip_edge_dto(dto: FilmStripEdgeDto) -> FilmStripEdge {
    match dto {
        FilmStripEdgeDto::TopBottom => FilmStripEdge::TopBottom,
        FilmStripEdgeDto::LeftRight => FilmStripEdge::LeftRight,
    }
}

fn to_film_strip_edge_dto(edge: FilmStripEdge) -> FilmStripEdgeDto {
    match edge {
        FilmStripEdge::TopBottom => FilmStripEdgeDto::TopBottom,
        FilmStripEdge::LeftRight => FilmStripEdgeDto::LeftRight,
    }
}

fn from_divider_orientation_dto(dto: SplitDividerOrientationDto) -> SplitDividerOrientation {
    match dto {
        SplitDividerOrientationDto::Horizontal => SplitDividerOrientation::Horizontal,
        SplitDividerOrientationDto::Vertical => SplitDividerOrientation::Vertical,
    }
}

fn to_divider_orientation_dto(ori: SplitDividerOrientation) -> SplitDividerOrientationDto {
    match ori {
        SplitDividerOrientation::Horizontal => SplitDividerOrientationDto::Horizontal,
        SplitDividerOrientation::Vertical => SplitDividerOrientationDto::Vertical,
    }
}

fn from_overlay_dto(dto: SceneOverlaySpecDto) -> SceneOverlaySpec {
    match dto {
        SceneOverlaySpecDto::CinemaLetterbox {
            aspect_ratio,
            color_hex,
            opacity,
        } => SceneOverlaySpec::CinemaLetterbox {
            aspect_ratio,
            color_hex,
            opacity,
        },
        SceneOverlaySpecDto::FilmStripFrame {
            edge,
            bar_ratio,
            frame_color_hex,
            hole_color_hex,
            hole_count,
            border_px,
        } => SceneOverlaySpec::FilmStripFrame {
            edge: from_film_strip_edge_dto(edge),
            bar_ratio,
            frame_color_hex,
            hole_color_hex,
            hole_count,
            border_px,
        },
        SceneOverlaySpecDto::SplitDivider {
            orientation,
            positions,
            thickness_px,
            color_hex,
        } => SceneOverlaySpec::SplitDivider {
            orientation: from_divider_orientation_dto(orientation),
            positions,
            thickness_px,
            color_hex,
        },
    }
}

fn to_overlay_dto(spec: SceneOverlaySpec) -> SceneOverlaySpecDto {
    match spec {
        SceneOverlaySpec::CinemaLetterbox {
            aspect_ratio,
            color_hex,
            opacity,
        } => SceneOverlaySpecDto::CinemaLetterbox {
            aspect_ratio,
            color_hex,
            opacity,
        },
        SceneOverlaySpec::FilmStripFrame {
            edge,
            bar_ratio,
            frame_color_hex,
            hole_color_hex,
            hole_count,
            border_px,
        } => SceneOverlaySpecDto::FilmStripFrame {
            edge: to_film_strip_edge_dto(edge),
            bar_ratio,
            frame_color_hex,
            hole_color_hex,
            hole_count,
            border_px,
        },
        SceneOverlaySpec::SplitDivider {
            orientation,
            positions,
            thickness_px,
            color_hex,
        } => SceneOverlaySpecDto::SplitDivider {
            orientation: to_divider_orientation_dto(orientation),
            positions,
            thickness_px,
            color_hex,
        },
    }
}

fn from_slot_dto(dto: SceneSlotSpecDto) -> SceneSlotSpec {
    SceneSlotSpec {
        slot_key: dto.slot_key,
        label: dto.label,
        accepted_kinds: if dto.accepted_kinds.is_empty() {
            vec!["any".to_string()]
        } else {
            dto.accepted_kinds
        },
        z_order: dto.z_order,
        start_offset_ms: dto.start_offset_ms,
        duration_ms: dto.duration_ms,
        fit_mode: dto.fit_mode,
        crop: dto.crop.map(from_mask_template_dto),
        blend_mode: dto.blend_mode,
        pos_x: dto.pos_x,
        pos_y: dto.pos_y,
        scale: dto.scale,
        rotation: dto.rotation,
        opacity: dto.opacity,
        keyframes: dto
            .keyframes
            .into_iter()
            .map(from_keyframe_template_dto)
            .collect(),
        color_grade: dto.color_grade.map(from_color_template_dto),
        effects: dto
            .effects
            .into_iter()
            .map(from_effect_template_dto)
            .collect(),
        transition_in: dto.transition_in,
        transition_duration_ms: dto.transition_duration_ms,
    }
}

fn to_slot_dto(slot: SceneSlotSpec) -> SceneSlotSpecDto {
    SceneSlotSpecDto {
        slot_key: slot.slot_key,
        label: slot.label,
        accepted_kinds: slot.accepted_kinds,
        z_order: slot.z_order,
        start_offset_ms: slot.start_offset_ms,
        duration_ms: slot.duration_ms,
        fit_mode: slot.fit_mode,
        crop: slot.crop.map(to_mask_template_dto),
        blend_mode: slot.blend_mode,
        pos_x: slot.pos_x,
        pos_y: slot.pos_y,
        scale: slot.scale,
        rotation: slot.rotation,
        opacity: slot.opacity,
        keyframes: slot
            .keyframes
            .into_iter()
            .map(to_keyframe_template_dto)
            .collect(),
        color_grade: slot.color_grade.map(to_color_template_dto),
        effects: slot
            .effects
            .into_iter()
            .map(to_effect_template_dto)
            .collect(),
        transition_in: slot.transition_in,
        transition_duration_ms: slot.transition_duration_ms,
    }
}

fn from_scene_preset_dto(dto: SceneCompositionPresetDto) -> SceneCompositionPreset {
    SceneCompositionPreset {
        id: dto.id,
        name: dto.name,
        description: dto.description,
        is_builtin: dto.is_builtin,
        tags: dto.tags,
        default_duration_ms: dto.default_duration_ms,
        slots: dto.slots.into_iter().map(from_slot_dto).collect(),
        overlays: dto.overlays.into_iter().map(from_overlay_dto).collect(),
        scene_color_grade: dto.scene_color_grade.map(from_color_template_dto),
        subtitle_default: dto.subtitle_default.map(from_subtitle_template_dto),
    }
}

fn to_scene_preset_dto(preset: SceneCompositionPreset) -> SceneCompositionPresetDto {
    SceneCompositionPresetDto {
        id: preset.id,
        name: preset.name,
        description: preset.description,
        is_builtin: preset.is_builtin,
        tags: preset.tags,
        default_duration_ms: preset.default_duration_ms,
        slots: preset.slots.into_iter().map(to_slot_dto).collect(),
        overlays: preset.overlays.into_iter().map(to_overlay_dto).collect(),
        scene_color_grade: preset.scene_color_grade.map(to_color_template_dto),
        subtitle_default: preset.subtitle_default.map(to_subtitle_template_dto),
    }
}
