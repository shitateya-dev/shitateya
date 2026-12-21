use serde::{Deserialize, Serialize};
use specta::Type;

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
    pub layers: Vec<LayerDto>,
    pub media_pool: Vec<MediaAssetDto>,
    pub active_workspace: WorkspaceModeDto,
    pub can_undo: bool,
    pub can_redo: bool,
    pub preview_uri: String,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ImageExportFormatDto {
    Png,
    Jpeg,
    Webp,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportImageInput {
    pub project_id: String,
    pub output_path: String,
    pub format: ImageExportFormatDto,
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
