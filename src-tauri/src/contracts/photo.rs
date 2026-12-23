use serde::{Deserialize, Serialize};
use specta::Type;

use super::project_hub::ProjectProductionContextDto;
use super::timeline::TimelineSnapshotDto;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceModeDto {
    Photo,
    Timeline,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum MediaAssetKindDto {
    Image,
    Video,
    Audio,
    Psd,
    #[serde(rename = "model3d")]
    Model3d,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MediaAssetDto {
    pub id: String,
    pub name: String,
    pub path: String,
    pub kind: MediaAssetKindDto,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub duration_ms: Option<u32>,
    pub fps: Option<f64>,
    pub waveform_peaks: Vec<f64>,
    pub file_size_bytes: f64,
    pub thumbnail_uri: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub redistributable: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CanvasSpecDto {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub background_hex: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum BlendModeDto {
    Normal,
    Multiply,
    Screen,
    Overlay,
    Darken,
    Lighten,
    SoftLight,
    HardLight,
    ColorDodge,
    ColorBurn,
    LinearDodge,
    LinearBurn,
    Difference,
    Exclusion,
    Hue,
    Saturation,
    Color,
    Luminosity,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LevelsChannelDto {
    pub in_black: f64,
    pub gamma: f64,
    pub in_white: f64,
    pub out_black: f64,
    pub out_white: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LevelsAdjustmentDto {
    pub rgb: LevelsChannelDto,
    pub r: LevelsChannelDto,
    pub g: LevelsChannelDto,
    pub b: LevelsChannelDto,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HslBandAdjustmentDto {
    pub hue: f64,
    pub saturation: f64,
    pub lightness: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HslAdjustmentDto {
    pub master: HslBandAdjustmentDto,
    pub red: HslBandAdjustmentDto,
    pub orange: HslBandAdjustmentDto,
    pub yellow: HslBandAdjustmentDto,
    pub green: HslBandAdjustmentDto,
    pub aqua: HslBandAdjustmentDto,
    pub blue: HslBandAdjustmentDto,
    pub purple: HslBandAdjustmentDto,
    pub magenta: HslBandAdjustmentDto,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ColorAdjustmentDto {
    pub exposure: f64,
    pub contrast: f64,
    pub highlights: f64,
    pub shadows: f64,
    pub saturation: f64,
    pub temperature: f64,
    pub tint: f64,
    pub sharpness: f64,
    pub vignette: f64,
    #[serde(default)]
    #[specta(optional)]
    pub levels: Option<LevelsAdjustmentDto>,
    #[serde(default)]
    #[specta(optional)]
    pub hsl: Option<HslAdjustmentDto>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CropRectDto {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub rotation_deg: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum LayerKindDto {
    Image,
    Adjustment,
    Text,
    SolidFill,
    #[serde(rename = "model3d")]
    Model3d,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TextAlignDto {
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TextLayerSpecDto {
    pub text: String,
    pub font_family: String,
    pub font_size: f64,
    pub color_hex: String,
    pub align: TextAlignDto,
    pub line_height: f64,
    pub outline_color_hex: Option<String>,
    pub outline_width: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ShapeKindDto {
    Rectangle,
    Ellipse,
    RoundedRect,
    Line,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ShapeLayerSpecDto {
    pub kind: ShapeKindDto,
    pub fill_hex: Option<String>,
    pub stroke_hex: Option<String>,
    pub stroke_width: f64,
    pub corner_radius: f64,
    #[serde(default)]
    #[specta(optional)]
    pub width_px: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub height_px: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LayerTransformDto {
    pub offset_x: f64,
    pub offset_y: f64,
    pub scale_x: f64,
    pub scale_y: f64,
    pub rotation_deg: f64,
    pub flip_x: bool,
    pub flip_y: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum LayerEffectKindDto {
    Blur {
        radius: f64,
    },
    DropShadow {
        offset_x: f64,
        offset_y: f64,
        blur_radius: f64,
        color_hex: String,
        opacity: f64,
    },
    Stroke {
        width: f64,
        color_hex: String,
        opacity: f64,
    },
    RoundedMask {
        corner_radius: f64,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LayerEffectEntryDto {
    pub id: String,
    pub enabled: bool,
    pub effect: LayerEffectKindDto,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CurveControlPointDto {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProjectToneCurveDto {
    pub rgb: Vec<CurveControlPointDto>,
    pub red: Vec<CurveControlPointDto>,
    pub green: Vec<CurveControlPointDto>,
    pub blue: Vec<CurveControlPointDto>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ColorWheelOffsetDto {
    pub r: f64,
    pub g: f64,
    pub b: f64,
    pub luma: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ColorWheelsSpecDto {
    pub lift: ColorWheelOffsetDto,
    pub gamma: ColorWheelOffsetDto,
    pub gain: ColorWheelOffsetDto,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum BrushStrokeModeDto {
    Paint,
    MaskHide,
    MaskReveal,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BrushPointDto {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LayerBrushStrokeDto {
    pub id: String,
    pub mode: BrushStrokeModeDto,
    pub color_hex: String,
    pub radius_px: f64,
    pub hardness: f64,
    pub opacity: f64,
    pub points: Vec<BrushPointDto>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SelectionShapeDto {
    Rectangle,
    Ellipse,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CanvasSelectionDto {
    pub shape: SelectionShapeDto,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub feather_px: f64,
    pub inverted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SampledPixelDto {
    pub x: u32,
    pub y: u32,
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
    pub hex: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Model3dLayerSpecDto {
    pub position: [f64; 3],
    pub rotation_deg: [f64; 3],
    pub scale: [f64; 3],
    pub camera_position: [f64; 3],
    pub camera_target: [f64; 3],
    pub camera_fov_y_deg: f64,
    pub camera_roll_deg: f64,
    pub ambient_intensity: f64,
    pub key_light_direction: [f64; 3],
    pub key_light_intensity: f64,
    pub key_light_color_hex: String,
    pub base_color_hex: String,
    pub metallic: f64,
    pub roughness: f64,
    pub supersample: u8,
    pub environment_preset: String,
    pub environment_intensity: f64,
    pub rim_light_intensity: f64,
    pub ground_shadow_enabled: bool,
    pub ground_shadow_opacity: f64,
    pub ground_shadow_softness: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LayerDto {
    pub id: String,
    pub name: String,
    pub kind: LayerKindDto,
    pub visible: bool,
    pub opacity: f64,
    pub blend_mode: BlendModeDto,
    pub source_path: Option<String>,
    pub adjustment: ColorAdjustmentDto,
    pub locked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub transform: Option<LayerTransformDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub effects: Option<Vec<LayerEffectEntryDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub text_spec: Option<TextLayerSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub shape_spec: Option<ShapeLayerSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub fill_hex: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub model3d_spec: Option<Model3dLayerSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub brush_strokes: Option<Vec<LayerBrushStrokeDto>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSnapshotDto {
    pub id: String,
    pub name: String,
    pub revision: u32,
    pub created_at: String,
    pub updated_at: String,
    pub file_path: Option<String>,
    pub canvas: CanvasSpecDto,
    pub crop: Option<CropRectDto>,
    pub master_adjustment: ColorAdjustmentDto,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub tone_curve: Option<ProjectToneCurveDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub color_wheels: Option<ColorWheelsSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub selection: Option<CanvasSelectionDto>,
    pub layers: Vec<LayerDto>,
    pub media_pool: Vec<MediaAssetDto>,
    pub active_workspace: WorkspaceModeDto,
    pub can_undo: bool,
    pub can_redo: bool,
    pub preview_uri: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub production_context: Option<ProjectProductionContextDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectInput {
    pub name: String,
    pub canvas: CanvasSpecDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OpenProjectInput {
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SaveProjectInput {
    pub project_id: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetWorkspaceInput {
    pub project_id: String,
    pub workspace: WorkspaceModeDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProjectSettingsInput {
    pub project_id: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    #[serde(default)]
    #[specta(optional)]
    pub fps_num: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub fps_den: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub drop_frame_timecode: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub background_hex: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProjectSettingsResultDto {
    pub project: ProjectSnapshotDto,
    pub timeline: TimelineSnapshotDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AddMediaAssetsInput {
    pub project_id: String,
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AddMediaAssetsResultDto {
    pub project: ProjectSnapshotDto,
    pub added_assets: Vec<MediaAssetDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoveMediaAssetInput {
    pub project_id: String,
    pub asset_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AddLayerInput {
    pub project_id: String,
    pub name: String,
    pub kind: LayerKindDto,
    pub source_path: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub fill_hex: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub text_spec: Option<TextLayerSpecDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AddTextLayerInput {
    pub project_id: String,
    pub name: String,
    pub spec: TextLayerSpecDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AddShapeLayerInput {
    pub project_id: String,
    pub name: String,
    pub spec: ShapeLayerSpecDto,
    #[serde(default)]
    #[specta(optional)]
    pub x: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub y: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTextLayerInput {
    pub project_id: String,
    pub layer_id: String,
    #[serde(default)]
    #[specta(optional)]
    pub text: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub font_family: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub font_size: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub color_hex: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub align: Option<TextAlignDto>,
    #[serde(default)]
    #[specta(optional)]
    pub line_height: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub outline_color_hex: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub clear_outline_color: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub outline_width: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateShapeLayerInput {
    pub project_id: String,
    pub layer_id: String,
    #[serde(default)]
    #[specta(optional)]
    pub kind: Option<ShapeKindDto>,
    #[serde(default)]
    #[specta(optional)]
    pub fill_hex: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub clear_fill: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub stroke_hex: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub clear_stroke: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub stroke_width: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub corner_radius: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub width_px: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub height_px: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub x: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub y: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateLayerInput {
    pub project_id: String,
    pub layer_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoveLayerInput {
    pub project_id: String,
    pub layer_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RenameLayerInput {
    pub project_id: String,
    pub layer_id: String,
    pub new_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetLayerLockedInput {
    pub project_id: String,
    pub layer_id: String,
    pub locked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetLayerTransformInput {
    pub project_id: String,
    pub layer_id: String,
    pub transform: LayerTransformDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AddLayerEffectInput {
    pub project_id: String,
    pub layer_id: String,
    pub effect: LayerEffectEntryDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoveLayerEffectInput {
    pub project_id: String,
    pub layer_id: String,
    pub effect_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PhotoHistogramDto {
    pub r: Vec<u32>,
    pub g: Vec<u32>,
    pub b: Vec<u32>,
    pub luma: Vec<u32>,
    pub mean_luminance: f64,
    pub pixel_count: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportPsdInput {
    pub project_id: String,
    pub psd_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateLayerInput {
    pub project_id: String,
    pub layer_id: String,
    pub name: Option<String>,
    pub visible: Option<bool>,
    pub opacity: Option<f64>,
    pub blend_mode: Option<BlendModeDto>,
    pub adjustment: Option<ColorAdjustmentDto>,
    pub locked: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReorderLayersInput {
    pub project_id: String,
    pub ordered_layer_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ApplyAdjustmentInput {
    pub project_id: String,
    pub adjustment: ColorAdjustmentDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ApplyCropInput {
    pub project_id: String,
    pub crop: Option<CropRectDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetToneCurveInput {
    pub project_id: String,
    pub tone_curve: ProjectToneCurveDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetColorWheelsInput {
    pub project_id: String,
    pub color_wheels: ColorWheelsSpecDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetSelectionInput {
    pub project_id: String,
    pub selection: CanvasSelectionDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClearSelectionInput {
    pub project_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppendLayerBrushStrokeInput {
    pub project_id: String,
    pub layer_id: String,
    pub stroke: LayerBrushStrokeDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClearLayerBrushStrokesInput {
    pub project_id: String,
    pub layer_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SamplePhotoPixelInput {
    pub project_id: String,
    pub x: u32,
    pub y: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ImageExportFormatDto {
    Png,
    Jpeg,
    Webp,
    Avif,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportImageInput {
    pub project_id: String,
    pub output_path: String,
    pub format: ImageExportFormatDto,
    #[serde(default)]
    #[specta(optional)]
    pub quality: Option<u8>,
    #[serde(default)]
    #[specta(optional)]
    pub speed: Option<u8>,
    #[serde(default)]
    #[specta(optional)]
    pub scale: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub output_width: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub output_height: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportImageResultDto {
    pub output_path: String,
    pub format: ImageExportFormatDto,
    pub width: u32,
    pub height: u32,
    pub byte_size: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CompareCropRectDto {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportCandidateSpecDto {
    #[serde(default)]
    #[specta(optional)]
    pub label: Option<String>,
    pub format: ImageExportFormatDto,
    #[serde(default)]
    #[specta(optional)]
    pub quality: Option<u8>,
    #[serde(default)]
    #[specta(optional)]
    pub speed: Option<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CompareImageExportCandidatesInput {
    pub project_id: String,
    #[serde(default)]
    #[specta(optional)]
    pub candidates: Option<Vec<ExportCandidateSpecDto>>,
    #[serde(default)]
    #[specta(optional)]
    pub target_max_bytes: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub crop: Option<CompareCropRectDto>,
    #[serde(default)]
    #[specta(optional)]
    pub require_alpha: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub include_preview_base64: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub out_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportCandidateMetricsDto {
    pub index: u32,
    pub label: String,
    pub format: ImageExportFormatDto,
    #[serde(default)]
    #[specta(optional)]
    pub quality: Option<u8>,
    #[serde(default)]
    #[specta(optional)]
    pub speed: Option<u8>,
    pub quality_applied: bool,
    pub speed_applied: bool,
    pub byte_size: f64,
    pub savings_vs_png_percent: f64,
    pub within_target_budget: bool,
    pub psnr_db: f64,
    pub ssim: f64,
    pub max_pixel_error: u8,
    pub source_has_alpha: bool,
    pub alpha_match_rate: f64,
    pub alpha_lost: bool,
    #[serde(default)]
    #[specta(optional)]
    pub preview_png_base64: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub output_path: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub preview_output_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportComparisonResultDto {
    pub width: u32,
    pub height: u32,
    pub compared_region: CompareCropRectDto,
    pub source_has_alpha: bool,
    pub require_alpha_effective: bool,
    #[serde(default)]
    #[specta(optional)]
    pub target_max_bytes: Option<f64>,
    pub baseline_png_bytes: f64,
    #[serde(default)]
    #[specta(optional)]
    pub recommended_index: Option<u32>,
    pub candidates: Vec<ExportCandidateMetricsDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportPsdInput {
    pub project_id: String,
    pub output_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportPsdResultDto {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub layer_count: u32,
    pub byte_size: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PreviewMetaDto {
    pub project_id: String,
    pub revision: u32,
    pub width: u32,
    pub height: u32,
    pub mime_type: String,
    pub media_uri: String,
    pub byte_size: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum FontTargetKindDto {
    PhotoText,
    Subtitle,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CheckFontResolutionInput {
    pub font_family: String,
    pub text: String,
    #[serde(default)]
    #[specta(optional)]
    pub target: Option<FontTargetKindDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FontResolutionDiagnosticDto {
    pub requested_family: String,
    pub resolved_family: String,
    pub fell_back: bool,
    pub missing_glyphs: Vec<String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum AssetUserKindDto {
    Layer,
    MediaAsset,
    TimelineClip,
    AudioSplitEdit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AssetUserDto {
    pub kind: AssetUserKindDto,
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub track_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub compound_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub compound_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AssetReferenceDto {
    pub path: String,
    pub used_by: Vec<AssetUserDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AssetMoveDto {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BundleProjectsInput {
    pub project_files: Vec<String>,
    pub output_dir: String,
    #[serde(default)]
    #[specta(optional)]
    pub excluded_non_redistributable_paths: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BundledProjectEntryDto {
    pub original_path: String,
    pub bundled_project_path: String,
    pub project_name: String,
    pub asset_count: u32,
    pub missing_count: u32,
    pub excluded_count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub settings_manifest_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExcludedAssetEntryDto {
    pub path: String,
    pub reason: String,
    pub used_by_projects: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BundleMissingAssetDto {
    pub project_path: String,
    pub path: String,
    pub used_by: Vec<AssetUserDto>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MultiProjectBundleReportDto {
    pub output_dir: String,
    pub bundled_projects: Vec<BundledProjectEntryDto>,
    pub shared_assets_dir: String,
    pub unique_shared_assets: u32,
    pub total_asset_references: u32,
    pub deduplicated_reference_count: u32,
    pub naive_individual_bytes: f64,
    pub deduplicated_shared_bytes: f64,
    pub dedup_saved_bytes: f64,
    pub dedup_saved_percent: f64,
    pub savings_kind: String,
    pub excluded_non_redistributable: Vec<ExcludedAssetEntryDto>,
    pub missing: Vec<BundleMissingAssetDto>,
    pub copied_assets: Vec<AssetMoveDto>,
    pub reused_assets: Vec<AssetMoveDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExtractBundleProjectInput {
    pub bundled_project_path: String,
    pub output_dir: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedBundleProjectReportDto {
    pub source_project_path: String,
    pub output_dir: String,
    pub extracted_project_path: String,
    pub assets_dir: String,
    pub project_name: String,
    pub copied_assets: Vec<AssetMoveDto>,
    pub reused_assets: Vec<AssetMoveDto>,
    pub extracted_bytes: f64,
    pub excluded_non_redistributable: Vec<ExcludedAssetEntryDto>,
    pub missing: Vec<AssetReferenceDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub settings_manifest_path: Option<String>,
}
