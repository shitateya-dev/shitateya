use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RestorePhotoImageInput {
    pub input_path: String,
    pub output_path: String,
    pub preset: Option<String>,
    pub luma_denoise: Option<f64>,
    pub chroma_denoise: Option<f64>,
    pub patch_radius: Option<u32>,
    pub search_radius: Option<u32>,
    pub dehaze: Option<f64>,
    pub clarity: Option<f64>,
    pub sharpen_amount: Option<f64>,
    pub sharpen_radius: Option<f64>,
    pub sharpen_threshold: Option<f64>,
    pub strength: Option<f64>,
    pub output_format: Option<String>,
    pub quality: Option<u32>,
    pub speed: Option<u32>,
    pub overwrite: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RestorePhotoImageResultDto {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub input_format: String,
    pub output_format: String,
    pub applied_preset: Option<String>,
    pub strength: f64,
    pub active_pixels: u32,
    pub transparent_pixels: u32,
    pub alpha_preserved: bool,
    pub luma_noise_reduction_score: f64,
    pub chroma_noise_reduction_score: f64,
    pub noise_reduction_db: f64,
    pub sharpness_delta: f64,
    pub dehaze_contrast_gain: f64,
    pub estimated_atmospheric_light: Vec<f64>,
    pub mean_transmission: f64,
    pub mean_abs_delta_rgb: f64,
    pub output_bytes: u32,
    pub elapsed_ms: u32,
}
