use std::collections::BTreeMap;

use shitateya_core::features::presets::application::flows::PresetSearchQuery;
use shitateya_core::features::presets::domain::{
    CreativePreset, CubicBezierCurve, CustomMacroInput, PresetCategory, PresetColorTemplate,
    PresetEffectTemplate, PresetKeyframeTemplate, PresetMaskShape, PresetMaskTemplate,
    PresetParamValue, PresetSubtitleTemplate, PresetTuningOverrides,
};
use tauri::State;

use crate::commands::AppState;
use crate::contracts::{
    AppError, CreativePresetDto, CubicBezierCurveDto, CustomMacroInputDto, DeletePresetInput,
    DuplicatePresetInput, ExportPresetJsonInput, ImportPresetJsonInput, PresetCategoryDto,
    PresetColorTemplateDto, PresetEffectTemplateDto, PresetKeyframeTemplateDto, PresetMaskShapeDto,
    PresetMaskTemplateDto, PresetParamValueDto, PresetSubtitleTemplateDto,
    PresetTuningOverridesDto, SaveCustomMacroInput, SearchPresetsInput, TunePresetInput,
};

#[tauri::command]
#[specta::specta]
pub fn list_presets(state: State<'_, AppState>) -> Result<Vec<CreativePresetDto>, AppError> {
    let presets = state.core.list_presets()?;
    Ok(presets.into_iter().map(to_preset_dto).collect())
}

#[tauri::command]
#[specta::specta]
pub fn search_presets(
    state: State<'_, AppState>,
    input: SearchPresetsInput,
) -> Result<Vec<CreativePresetDto>, AppError> {
    let query = PresetSearchQuery {
        category: input.category.map(from_category_dto),
        tag: input.tag,
        text: input.text,
        builtin_only: input.builtin_only.unwrap_or(false),
        custom_only: input.custom_only.unwrap_or(false),
    };
    let presets = state.core.search_presets(&query)?;
    Ok(presets.into_iter().map(to_preset_dto).collect())
}

#[tauri::command]
#[specta::specta]
pub fn tune_preset(
    state: State<'_, AppState>,
    input: TunePresetInput,
) -> Result<CreativePresetDto, AppError> {
    let overrides = from_tuning_overrides_dto(input.overrides);
    let tuned = state.core.tune_preset(&input.base_preset_id, &overrides)?;
    Ok(to_preset_dto(tuned))
}

#[tauri::command]
#[specta::specta]
pub fn save_custom_macro(
    state: State<'_, AppState>,
    input: SaveCustomMacroInput,
) -> Result<CreativePresetDto, AppError> {
    let saved = state.core.save_custom_macro(
        from_custom_macro_input_dto(input.macro_input),
        &input.base_preset_ids,
    )?;
    Ok(to_preset_dto(saved))
}

#[tauri::command]
#[specta::specta]
pub fn duplicate_preset(
    state: State<'_, AppState>,
    input: DuplicatePresetInput,
) -> Result<CreativePresetDto, AppError> {
    let duplicated = state
        .core
        .duplicate_preset(&input.source_id, input.new_id, input.new_name)?;
    Ok(to_preset_dto(duplicated))
}

#[tauri::command]
#[specta::specta]
pub fn delete_preset(state: State<'_, AppState>, input: DeletePresetInput) -> Result<(), AppError> {
    state.core.delete_preset(&input.id)?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn export_preset_json(
    state: State<'_, AppState>,
    input: ExportPresetJsonInput,
) -> Result<String, AppError> {
    Ok(state.core.export_preset_json(&input.id)?)
}

#[tauri::command]
#[specta::specta]
pub fn import_preset_json(
    state: State<'_, AppState>,
    input: ImportPresetJsonInput,
) -> Result<CreativePresetDto, AppError> {
    let imported = state.core.import_preset_json(
        &input.raw_json,
        input.override_id,
        input.overwrite.unwrap_or(false),
    )?;
    Ok(to_preset_dto(imported))
}

fn from_category_dto(dto: PresetCategoryDto) -> PresetCategory {
    match dto {
        PresetCategoryDto::Transition => PresetCategory::Transition,
        PresetCategoryDto::Animation => PresetCategory::Animation,
        PresetCategoryDto::Effect => PresetCategory::Effect,
        PresetCategoryDto::ColorGrade => PresetCategory::ColorGrade,
        PresetCategoryDto::CropMask => PresetCategory::CropMask,
        PresetCategoryDto::SubtitleStyle => PresetCategory::SubtitleStyle,
        PresetCategoryDto::AudioMix => PresetCategory::AudioMix,
        PresetCategoryDto::Macro => PresetCategory::Macro,
    }
}

fn to_category_dto(category: PresetCategory) -> PresetCategoryDto {
    match category {
        PresetCategory::Transition => PresetCategoryDto::Transition,
        PresetCategory::Animation => PresetCategoryDto::Animation,
        PresetCategory::Effect => PresetCategoryDto::Effect,
        PresetCategory::ColorGrade => PresetCategoryDto::ColorGrade,
        PresetCategory::CropMask => PresetCategoryDto::CropMask,
        PresetCategory::SubtitleStyle => PresetCategoryDto::SubtitleStyle,
        PresetCategory::AudioMix => PresetCategoryDto::AudioMix,
        PresetCategory::Macro => PresetCategoryDto::Macro,
    }
}

fn from_bezier_dto(dto: CubicBezierCurveDto) -> CubicBezierCurve {
    CubicBezierCurve {
        x1: dto.x1,
        y1: dto.y1,
        x2: dto.x2,
        y2: dto.y2,
    }
}

fn to_bezier_dto(curve: CubicBezierCurve) -> CubicBezierCurveDto {
    CubicBezierCurveDto {
        x1: curve.x1,
        y1: curve.y1,
        x2: curve.x2,
        y2: curve.y2,
    }
}

fn from_param_value_dto(dto: PresetParamValueDto) -> PresetParamValue {
    match dto {
        PresetParamValueDto::Number { value } => PresetParamValue::Number { value },
        PresetParamValueDto::Range {
            value,
            min,
            max,
            step,
            unit,
        } => PresetParamValue::Range {
            value,
            min,
            max,
            step,
            unit,
        },
        PresetParamValueDto::ColorHex { value } => PresetParamValue::ColorHex { value },
        PresetParamValueDto::Text { value } => PresetParamValue::Text { value },
        PresetParamValueDto::Bool { value } => PresetParamValue::Bool { value },
    }
}

fn to_param_value_dto(val: PresetParamValue) -> PresetParamValueDto {
    match val {
        PresetParamValue::Number { value } => PresetParamValueDto::Number { value },
        PresetParamValue::Range {
            value,
            min,
            max,
            step,
            unit,
        } => PresetParamValueDto::Range {
            value,
            min,
            max,
            step,
            unit,
        },
        PresetParamValue::ColorHex { value } => PresetParamValueDto::ColorHex { value },
        PresetParamValue::Text { value } => PresetParamValueDto::Text { value },
        PresetParamValue::Bool { value } => PresetParamValueDto::Bool { value },
    }
}

fn from_params_map_dto(
    map: BTreeMap<String, PresetParamValueDto>,
) -> BTreeMap<String, PresetParamValue> {
    map.into_iter()
        .map(|(k, v)| (k, from_param_value_dto(v)))
        .collect()
}

fn to_params_map_dto(
    map: BTreeMap<String, PresetParamValue>,
) -> BTreeMap<String, PresetParamValueDto> {
    map.into_iter()
        .map(|(k, v)| (k, to_param_value_dto(v)))
        .collect()
}

pub(crate) fn from_keyframe_template_dto(dto: PresetKeyframeTemplateDto) -> PresetKeyframeTemplate {
    PresetKeyframeTemplate {
        property: dto.property,
        normalized_time: dto.normalized_time,
        value: dto.value,
        curve: dto.curve.map(from_bezier_dto),
    }
}

pub(crate) fn to_keyframe_template_dto(kf: PresetKeyframeTemplate) -> PresetKeyframeTemplateDto {
    PresetKeyframeTemplateDto {
        property: kf.property,
        normalized_time: kf.normalized_time,
        value: kf.value,
        curve: kf.curve.map(to_bezier_dto),
    }
}

pub(crate) fn from_effect_template_dto(dto: PresetEffectTemplateDto) -> PresetEffectTemplate {
    PresetEffectTemplate {
        kind: dto.kind,
        enabled: dto.enabled,
        intensity: dto.intensity,
        color_hex: dto.color_hex,
        secondary: dto.secondary,
        params: from_params_map_dto(dto.params),
    }
}

pub(crate) fn to_effect_template_dto(eff: PresetEffectTemplate) -> PresetEffectTemplateDto {
    PresetEffectTemplateDto {
        kind: eff.kind,
        enabled: eff.enabled,
        intensity: eff.intensity,
        color_hex: eff.color_hex,
        secondary: eff.secondary,
        params: to_params_map_dto(eff.params),
    }
}

pub(crate) fn from_color_template_dto(dto: PresetColorTemplateDto) -> PresetColorTemplate {
    PresetColorTemplate {
        exposure: dto.exposure,
        contrast: dto.contrast,
        highlights: dto.highlights,
        shadows: dto.shadows,
        saturation: dto.saturation,
        temperature: dto.temperature,
        tint: dto.tint,
    }
}

pub(crate) fn to_color_template_dto(grade: PresetColorTemplate) -> PresetColorTemplateDto {
    PresetColorTemplateDto {
        exposure: grade.exposure,
        contrast: grade.contrast,
        highlights: grade.highlights,
        shadows: grade.shadows,
        saturation: grade.saturation,
        temperature: grade.temperature,
        tint: grade.tint,
    }
}

fn from_mask_shape_dto(dto: PresetMaskShapeDto) -> PresetMaskShape {
    match dto {
        PresetMaskShapeDto::Rectangle => PresetMaskShape::Rectangle,
        PresetMaskShapeDto::RoundedRect => PresetMaskShape::RoundedRect,
        PresetMaskShapeDto::Circle => PresetMaskShape::Circle,
        PresetMaskShapeDto::Ellipse => PresetMaskShape::Ellipse,
        PresetMaskShapeDto::LinearGradientFade => PresetMaskShape::LinearGradientFade,
    }
}

fn to_mask_shape_dto(shape: PresetMaskShape) -> PresetMaskShapeDto {
    match shape {
        PresetMaskShape::Rectangle => PresetMaskShapeDto::Rectangle,
        PresetMaskShape::RoundedRect => PresetMaskShapeDto::RoundedRect,
        PresetMaskShape::Circle => PresetMaskShapeDto::Circle,
        PresetMaskShape::Ellipse => PresetMaskShapeDto::Ellipse,
        PresetMaskShape::LinearGradientFade => PresetMaskShapeDto::LinearGradientFade,
    }
}

pub(crate) fn from_mask_template_dto(dto: PresetMaskTemplateDto) -> PresetMaskTemplate {
    PresetMaskTemplate {
        shape: from_mask_shape_dto(dto.shape),
        aspect_ratio: dto.aspect_ratio,
        x: dto.x,
        y: dto.y,
        width: dto.width,
        height: dto.height,
        corner_radius: dto.corner_radius,
        feather: dto.feather,
        gradient_angle_deg: dto.gradient_angle_deg,
        invert: dto.invert,
        fit_cover: dto.fit_cover,
    }
}

pub(crate) fn to_mask_template_dto(mask: PresetMaskTemplate) -> PresetMaskTemplateDto {
    PresetMaskTemplateDto {
        shape: to_mask_shape_dto(mask.shape),
        aspect_ratio: mask.aspect_ratio,
        x: mask.x,
        y: mask.y,
        width: mask.width,
        height: mask.height,
        corner_radius: mask.corner_radius,
        feather: mask.feather,
        gradient_angle_deg: mask.gradient_angle_deg,
        invert: mask.invert,
        fit_cover: mask.fit_cover,
    }
}

pub(crate) fn from_subtitle_template_dto(dto: PresetSubtitleTemplateDto) -> PresetSubtitleTemplate {
    PresetSubtitleTemplate {
        font_family: dto.font_family,
        font_size: dto.font_size,
        font_weight: dto.font_weight,
        color_hex: dto.color_hex,
        outline_color_hex: dto.outline_color_hex,
        outline_width: dto.outline_width,
        background_hex: dto.background_hex,
        background_opacity: dto.background_opacity,
        position: dto.position,
        offset_x: dto.offset_x,
        offset_y: dto.offset_y,
        letter_spacing: dto.letter_spacing,
        animation: dto.animation,
    }
}

pub(crate) fn to_subtitle_template_dto(sub: PresetSubtitleTemplate) -> PresetSubtitleTemplateDto {
    PresetSubtitleTemplateDto {
        font_family: sub.font_family,
        font_size: sub.font_size,
        font_weight: sub.font_weight,
        color_hex: sub.color_hex,
        outline_color_hex: sub.outline_color_hex,
        outline_width: sub.outline_width,
        background_hex: sub.background_hex,
        background_opacity: sub.background_opacity,
        position: sub.position,
        offset_x: sub.offset_x,
        offset_y: sub.offset_y,
        letter_spacing: sub.letter_spacing,
        animation: sub.animation,
    }
}

fn from_tuning_overrides_dto(dto: PresetTuningOverridesDto) -> PresetTuningOverrides {
    PresetTuningOverrides {
        new_id: dto.new_id,
        new_name: dto.new_name,
        new_description: dto.new_description,
        new_category: dto.new_category.map(from_category_dto),
        extra_tags: dto.extra_tags.unwrap_or_default(),
        duration_ms: dto.duration_ms,
        curve: dto.curve.map(from_bezier_dto),
        parameter_overrides: dto
            .parameter_overrides
            .map(from_params_map_dto)
            .unwrap_or_default(),
        keyframes_override: dto
            .keyframes_override
            .map(|items| items.into_iter().map(from_keyframe_template_dto).collect()),
        effects_override: dto
            .effects_override
            .map(|items| items.into_iter().map(from_effect_template_dto).collect()),
        append_effects: dto
            .append_effects
            .unwrap_or_default()
            .into_iter()
            .map(from_effect_template_dto)
            .collect(),
        color_grade_override: dto.color_grade_override.map(from_color_template_dto),
        crop_mask_override: dto.crop_mask_override.map(from_mask_template_dto),
        subtitle_style_override: dto.subtitle_style_override.map(from_subtitle_template_dto),
    }
}

fn from_custom_macro_input_dto(dto: CustomMacroInputDto) -> CustomMacroInput {
    CustomMacroInput {
        id: dto.id,
        name: dto.name,
        description: dto.description,
        category: dto.category.map(from_category_dto),
        tags: dto.tags,
        duration_ms: dto.duration_ms,
        curve: dto.curve.map(from_bezier_dto),
        parameters: from_params_map_dto(dto.parameters),
        keyframes: dto
            .keyframes
            .into_iter()
            .map(from_keyframe_template_dto)
            .collect(),
        effects: dto
            .effects
            .into_iter()
            .map(from_effect_template_dto)
            .collect(),
        color_grade: dto.color_grade.map(from_color_template_dto),
        crop_mask: dto.crop_mask.map(from_mask_template_dto),
        subtitle_style: dto.subtitle_style.map(from_subtitle_template_dto),
    }
}

fn to_preset_dto(preset: CreativePreset) -> CreativePresetDto {
    CreativePresetDto {
        id: preset.id,
        name: preset.name,
        category: to_category_dto(preset.category),
        is_builtin: preset.is_builtin,
        tags: preset.tags,
        description: preset.description,
        duration_ms: preset.duration_ms,
        curve: to_bezier_dto(preset.curve),
        parameters: to_params_map_dto(preset.parameters),
        keyframes: preset
            .keyframes
            .into_iter()
            .map(to_keyframe_template_dto)
            .collect(),
        effects: preset
            .effects
            .into_iter()
            .map(to_effect_template_dto)
            .collect(),
        color_grade: preset.color_grade.map(to_color_template_dto),
        crop_mask: preset.crop_mask.map(to_mask_template_dto),
        subtitle_style: preset.subtitle_style.map(to_subtitle_template_dto),
        source_preset_ids: preset.source_preset_ids,
    }
}
