use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AlphaMattingImageInput {
    pub input_path: String,
    pub trimap_path: String,
    pub output_path: String,
    pub output_matte_path: Option<String>,
    pub radius: Option<u32>,
    pub epsilon: Option<f64>,
    pub iterations: Option<u32>,
    pub edge_shift: Option<f64>,
    pub feather_radius: Option<u32>,
    pub contrast_boost: Option<f64>,
    pub decontaminate_strength: Option<f64>,
    pub overwrite: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AlphaMattingImageResultDto {
    pub output_path: String,
    pub output_matte_path: Option<String>,
    pub width: u32,
    pub height: u32,
    pub input_format: String,
    pub trimap_format: String,
    pub output_format: String,
    pub radius: u32,
    pub epsilon: f64,
    pub iterations: u32,
    pub edge_shift: f64,
    pub feather_radius: u32,
    pub contrast_boost: f64,
    pub decontaminate_strength: f64,
    pub foreground_pixels: u32,
    pub background_pixels: u32,
    pub unknown_pixels: u32,
    pub semi_transparent_pixels: u32,
    pub decontaminated_pixels: u32,
    pub transparent_normalized_pixels: u32,
    pub mean_unknown_alpha: f64,
    pub spill_green_mean_after: f64,
    pub spill_blue_mean_after: f64,
    pub output_bytes: u32,
    pub matte_bytes: Option<u32>,
    pub elapsed_ms: u32,
}
