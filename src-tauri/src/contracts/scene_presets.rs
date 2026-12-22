use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    PresetColorTemplateDto, PresetEffectTemplateDto, PresetKeyframeTemplateDto,
    PresetMaskTemplateDto, PresetSubtitleTemplateDto, SubtitleStyleDto, TimelineSnapshotDto,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum FilmStripEdgeDto {
    TopBottom,
    LeftRight,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SplitDividerOrientationDto {
    Horizontal,
    Vertical,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum SceneOverlaySpecDto {
    CinemaLetterbox {
        aspect_ratio: f64,
        color_hex: String,
        opacity: f64,
    },
    FilmStripFrame {
        edge: FilmStripEdgeDto,
        bar_ratio: f64,
        frame_color_hex: String,
        hole_color_hex: String,
        hole_count: u16,
        border_px: u16,
    },
    SplitDivider {
        orientation: SplitDividerOrientationDto,
        positions: Vec<f64>,
        thickness_px: u16,
        color_hex: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SceneSlotSpecDto {
    pub slot_key: String,
    pub label: String,
    #[serde(default)]
    pub accepted_kinds: Vec<String>,
    pub z_order: u32,
    pub start_offset_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub duration_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub fit_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub crop: Option<PresetMaskTemplateDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub blend_mode: Option<String>,
    pub pos_x: f64,
    pub pos_y: f64,
    pub scale: f64,
    pub rotation: f64,
    pub opacity: f64,
    #[serde(default)]
    pub keyframes: Vec<PresetKeyframeTemplateDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub color_grade: Option<PresetColorTemplateDto>,
    #[serde(default)]
    pub effects: Vec<PresetEffectTemplateDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub transition_in: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub transition_duration_ms: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SceneCompositionPresetDto {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub is_builtin: bool,
    #[serde(default)]
    pub tags: Vec<String>,
    pub default_duration_ms: u32,
    pub slots: Vec<SceneSlotSpecDto>,
    #[serde(default)]
    pub overlays: Vec<SceneOverlaySpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub scene_color_grade: Option<PresetColorTemplateDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub subtitle_default: Option<PresetSubtitleTemplateDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SaveSceneCompositionPresetInput {
    pub preset: SceneCompositionPresetDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeleteSceneCompositionPresetInput {
    pub id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CaptureTimelineRangeAsScenePresetInput {
    pub project_id: String,
    pub start_ms: u32,
    pub end_ms: u32,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ApplySceneCompositionPresetInput {
    pub project_id: String,
    pub preset_id: String,
    pub media_asset_ids: Vec<String>,
    pub insert_at_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub duration_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub apply_subtitle_default: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ApplySceneCompositionPresetResultDto {
    pub timeline: TimelineSnapshotDto,
    pub preset_id: String,
    pub preset_name: String,
    pub insert_at_ms: u32,
    pub duration_ms: u32,
    pub created_clip_ids: Vec<String>,
    pub created_track_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub overlay_asset_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub adjustment_clip_id: Option<String>,
    pub subtitle_default_applied: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ApplySubtitleDefaultPresetInput {
    pub project_id: String,
    pub preset_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub track_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub apply_to_existing_cues: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ApplySubtitleDefaultPresetResultDto {
    pub timeline: TimelineSnapshotDto,
    pub preset_id: String,
    pub preset_name: String,
    pub track_id: String,
    pub updated_cue_count: u32,
    pub style: SubtitleStyleDto,
}
