use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ColorTransferLutInput {
    pub source_path: String,
    pub reference_path: Option<String>,
    pub apply_cube_lut_path: Option<String>,
    pub output_path: String,
    pub method: Option<String>,
    pub strength: Option<f64>,
    pub preserve_luminance: Option<bool>,
    pub max_gain: Option<f64>,
    pub covariance_eps: Option<f64>,
    pub lut_grid_size: Option<u32>,
    pub output_cube_lut_path: Option<String>,
    pub lut_title: Option<String>,
    pub output_format: Option<String>,
    pub quality: Option<u32>,
    pub speed: Option<u32>,
    pub overwrite: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ColorTransferLutResultDto {
    pub operation: String,
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub source_format: String,
    pub reference_format: Option<String>,
    pub output_format: String,
    pub method: Option<String>,
    pub strength: f64,
    pub preserve_luminance: bool,
    pub max_gain: Option<f64>,
    pub covariance_eps: Option<f64>,
    pub valid_src_pixels: u32,
    pub valid_ref_pixels: Option<u32>,
    pub transparent_pixels: u32,
    pub alpha_preserved: bool,
    pub delta_e_before: Option<f64>,
    pub delta_e_after: Option<f64>,
    pub delta_e_reduction_pct: Option<f64>,
    pub cov_frobenius_before: Option<f64>,
    pub cov_frobenius_after: Option<f64>,
    pub mean_abs_delta_rgb: f64,
    pub lut_generated: bool,
    pub lut_applied: bool,
    pub lut_grid_size: Option<u32>,
    pub lut_bytes: Option<u32>,
    pub output_cube_lut_path: Option<String>,
    pub lut_title: Option<String>,
    pub output_bytes: u32,
    pub elapsed_ms: u32,
}
