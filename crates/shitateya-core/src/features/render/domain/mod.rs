use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, Error, PartialEq, Eq)]
pub enum RenderError {
    #[error("Invalid render request: {0}")]
    InvalidRequest(String),
    #[error("Render backend failure: {0}")]
    Backend(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImageExportFormat {
    Png,
    Jpeg,
    Webp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RenderAdjustment {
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

impl Default for RenderAdjustment {
    fn default() -> Self {
        Self {
            exposure: 0.0,
            contrast: 0.0,
            highlights: 0.0,
            shadows: 0.0,
            saturation: 0.0,
            temperature: 0.0,
            tint: 0.0,
            sharpness: 0.0,
            vignette: 0.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RenderLayerSpec {
    pub id: String,
    pub visible: bool,
    pub opacity: f64,
    pub blend_mode_key: String,
    pub source_path: Option<String>,
    pub adjustment: RenderAdjustment,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RenderCropBounds {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RenderRequest {
    pub project_id: String,
    pub revision: u32,
    pub width: u32,
    pub height: u32,
    pub background_hex: String,
    pub layers: Vec<RenderLayerSpec>,
    pub master_adjustment: RenderAdjustment,
    pub crop: Option<RenderCropBounds>,
}

impl RenderRequest {
    pub fn validate(&self) -> Result<(), RenderError> {
        if self.width == 0 || self.height == 0 {
            return Err(RenderError::InvalidRequest(
                "Render dimensions must be positive".to_string(),
            ));
        }
        if let Some(ref crop) = self.crop {
            if crop.width == 0 || crop.height == 0 {
                return Err(RenderError::InvalidRequest(
                    "Crop dimensions must be positive".to_string(),
                ));
            }
        }
        Ok(())
    }

    pub fn effective_dimensions(&self) -> (u32, u32) {
        if let Some(ref crop) = self.crop {
            (crop.width, crop.height)
        } else {
            (self.width, self.height)
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenderedPreview {
    pub project_id: String,
    pub revision: u32,
    pub width: u32,
    pub height: u32,
    pub mime_type: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageExportResult {
    pub output_path: String,
    pub format: ImageExportFormat,
    pub width: u32,
    pub height: u32,
    pub byte_size: u32,
}
