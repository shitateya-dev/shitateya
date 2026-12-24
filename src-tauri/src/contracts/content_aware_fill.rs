use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ContentAwareFillRectInput {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ContentAwareFillImageInput {
    pub input_path: String,
    pub output_path: String,
    pub fill_mask_path: Option<String>,
    pub exclusion_mask_path: Option<String>,
    pub fill_rects: Option<Vec<ContentAwareFillRectInput>>,
    pub exclusion_rects: Option<Vec<ContentAwareFillRectInput>>,
    pub patch_radius: Option<u32>,
    pub search_radius: Option<u32>,
    pub color_adaptation: Option<f64>,
    pub feather_px: Option<u32>,
    pub seed: Option<u32>,
    pub max_iterations: Option<u32>,
    pub overwrite: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ContentAwareFillImageResultDto {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub filled_pixels: u32,
    pub excluded_pixels: u32,
    pub iterations: u32,
    pub candidate_patches: u32,
}
