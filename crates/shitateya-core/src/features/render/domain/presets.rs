//! Non-destructive color grading presets producing calibrated `RenderAdjustment` parameters.

use serde::{Deserialize, Serialize};

use crate::features::render::domain::{RenderAdjustment, RenderError};

/// Curated non-destructive color grading presets for one-click photo look development.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ColorGradePreset {
    /// Lifts dark/night photos into bright, lively, clean tones while preserving highlights.
    BrightVibrant,
    /// Adds warm golden tones, deeper contrast, and subtle studio edge vignetting.
    CinematicWarm,
    /// Softens contrast with creamy rolled-off highlights, lifted shadows, and gentle film tones.
    FilmSoft,
    /// Converts to rich Rec.709 grayscale with crisp tonal separation.
    Monochrome,
}

impl ColorGradePreset {
    pub fn from_key(key: &str) -> Result<Self, RenderError> {
        match key.trim().to_ascii_lowercase().as_str() {
            "bright_vibrant" => Ok(Self::BrightVibrant),
            "cinematic_warm" => Ok(Self::CinematicWarm),
            "film_soft" => Ok(Self::FilmSoft),
            "monochrome" => Ok(Self::Monochrome),
            other => Err(RenderError::InvalidRequest(format!(
                "Unsupported color grade preset key: {other}"
            ))),
        }
    }

    /// Generates the non-destructive `RenderAdjustment` parameter set for this preset.
    pub fn to_adjustment(self) -> RenderAdjustment {
        match self {
            Self::BrightVibrant => RenderAdjustment {
                exposure: 1.05,
                contrast: 0.08,
                highlights: -0.15,
                shadows: 0.65,
                saturation: 0.30,
                temperature: 0.08,
                tint: 0.02,
                sharpness: 0.18,
                vignette: 0.0,
                levels: None,
                hsl: None,
            },
            Self::CinematicWarm => RenderAdjustment {
                exposure: 0.15,
                contrast: 0.08,
                highlights: -0.18,
                shadows: 0.25,
                saturation: -0.04,
                temperature: 0.72,
                tint: -0.03,
                sharpness: 0.12,
                vignette: -0.18,
                levels: None,
                hsl: None,
            },
            Self::FilmSoft => RenderAdjustment {
                exposure: 0.15,
                contrast: -0.15,
                highlights: -0.25,
                shadows: 0.30,
                saturation: -0.14,
                temperature: 0.10,
                tint: 0.06,
                sharpness: 0.0,
                vignette: -0.12,
                levels: None,
                hsl: None,
            },
            Self::Monochrome => RenderAdjustment {
                exposure: 0.10,
                contrast: 0.26,
                highlights: -0.10,
                shadows: 0.15,
                saturation: -1.0,
                temperature: 0.0,
                tint: 0.0,
                sharpness: 0.20,
                vignette: -0.15,
                levels: None,
                hsl: None,
            },
        }
    }

    /// Combines this preset with manual user adjustments, clamping all parameters into valid bounds.
    /// Non-finite manual offsets (`NaN` / `±inf`) leave the preset's baseline value intact.
    pub fn with_manual_offset(self, offset: &RenderAdjustment) -> RenderAdjustment {
        let base = self.to_adjustment();
        RenderAdjustment {
            exposure: add_clamped(base.exposure, offset.exposure, -5.0, 5.0),
            contrast: add_clamped(base.contrast, offset.contrast, -1.0, 1.0),
            highlights: add_clamped(base.highlights, offset.highlights, -1.0, 1.0),
            shadows: add_clamped(base.shadows, offset.shadows, -1.0, 1.0),
            saturation: add_clamped(base.saturation, offset.saturation, -1.0, 1.0),
            temperature: add_clamped(base.temperature, offset.temperature, -1.0, 1.0),
            tint: add_clamped(base.tint, offset.tint, -1.0, 1.0),
            sharpness: add_clamped(base.sharpness, offset.sharpness, 0.0, 1.0),
            vignette: add_clamped(base.vignette, offset.vignette, -1.0, 1.0),
            levels: offset.levels.or(base.levels),
            hsl: offset.hsl.or(base.hsl),
        }
    }
}

#[inline]
fn add_clamped(base: f64, offset: f64, min: f64, max: f64) -> f64 {
    if !offset.is_finite() {
        base.clamp(min, max)
    } else {
        (base + offset).clamp(min, max)
    }
}
