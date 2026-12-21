use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PresetCategoryDto {
    Transition,
    Animation,
    Effect,
    ColorGrade,
    CropMask,
    SubtitleStyle,
    AudioMix,
    Macro,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CubicBezierCurveDto {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum PresetParamValueDto {
    Number {
        value: f64,
    },
    Range {
        value: f64,
        min: f64,
        max: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[specta(optional)]
        step: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[specta(optional)]
        unit: Option<String>,
    },
    ColorHex {
        value: String,
    },
    Text {
        value: String,
    },
    Bool {
        value: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PresetKeyframeTemplateDto {
    pub property: String,
    pub normalized_time: f64,
    pub value: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub curve: Option<CubicBezierCurveDto>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PresetEffectTemplateDto {
    pub kind: String,
    pub enabled: bool,
    pub intensity: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub color_hex: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub secondary: Option<f64>,
    #[serde(default)]
    pub params: BTreeMap<String, PresetParamValueDto>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PresetColorTemplateDto {
    pub exposure: f64,
    pub contrast: f64,
    pub highlights: f64,
    pub shadows: f64,
    pub saturation: f64,
    pub temperature: f64,
    pub tint: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PresetMaskShapeDto {
    Rectangle,
    RoundedRect,
    Circle,
    Ellipse,
    LinearGradientFade,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PresetMaskTemplateDto {
    pub shape: PresetMaskShapeDto,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub aspect_ratio: Option<String>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub corner_radius: f64,
    pub feather: f64,
    pub gradient_angle_deg: f64,
    pub invert: bool,
    pub fit_cover: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PresetSubtitleTemplateDto {
    pub font_family: String,
    pub font_size: u32,
    pub font_weight: u16,
    pub color_hex: String,
    pub outline_color_hex: String,
    pub outline_width: f64,
    pub background_hex: String,
    pub background_opacity: f64,
    pub position: String,
    pub offset_x: f64,
    pub offset_y: f64,
    pub letter_spacing: f64,
    pub animation: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreativePresetDto {
    pub id: String,
    pub name: String,
    pub category: PresetCategoryDto,
    pub is_builtin: bool,
    pub tags: Vec<String>,
    pub description: String,
    pub duration_ms: Option<u32>,
    pub curve: CubicBezierCurveDto,
    pub parameters: BTreeMap<String, PresetParamValueDto>,
    pub keyframes: Vec<PresetKeyframeTemplateDto>,
    pub effects: Vec<PresetEffectTemplateDto>,
    pub color_grade: Option<PresetColorTemplateDto>,
    pub crop_mask: Option<PresetMaskTemplateDto>,
    pub subtitle_style: Option<PresetSubtitleTemplateDto>,
    pub source_preset_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SearchPresetsInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub category: Option<PresetCategoryDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub tag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub builtin_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub custom_only: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PresetTuningOverridesDto {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub new_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub new_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub new_description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub new_category: Option<PresetCategoryDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub extra_tags: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub duration_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub curve: Option<CubicBezierCurveDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub parameter_overrides: Option<BTreeMap<String, PresetParamValueDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub keyframes_override: Option<Vec<PresetKeyframeTemplateDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub effects_override: Option<Vec<PresetEffectTemplateDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub append_effects: Option<Vec<PresetEffectTemplateDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub color_grade_override: Option<PresetColorTemplateDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub crop_mask_override: Option<PresetMaskTemplateDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub subtitle_style_override: Option<PresetSubtitleTemplateDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TunePresetInput {
    pub base_preset_id: String,
    pub overrides: PresetTuningOverridesDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CustomMacroInputDto {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub category: Option<PresetCategoryDto>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub duration_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub curve: Option<CubicBezierCurveDto>,
    #[serde(default)]
    pub parameters: BTreeMap<String, PresetParamValueDto>,
    #[serde(default)]
    pub keyframes: Vec<PresetKeyframeTemplateDto>,
    #[serde(default)]
    pub effects: Vec<PresetEffectTemplateDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub color_grade: Option<PresetColorTemplateDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub crop_mask: Option<PresetMaskTemplateDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub subtitle_style: Option<PresetSubtitleTemplateDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SaveCustomMacroInput {
    pub macro_input: CustomMacroInputDto,
    #[serde(default)]
    pub base_preset_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DuplicatePresetInput {
    pub source_id: String,
    pub new_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub new_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeletePresetInput {
    pub id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportPresetJsonInput {
    pub id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportPresetJsonInput {
    pub raw_json: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub override_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub overwrite: Option<bool>,
}
