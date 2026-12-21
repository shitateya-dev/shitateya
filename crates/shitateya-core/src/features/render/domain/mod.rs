pub mod brush;
pub mod color_space;
pub mod compositor;
pub mod curves;
pub mod effects;
pub mod histogram;
pub mod presets;
pub mod psd_writer;
pub mod selection;
pub mod transform;
pub mod vector_layer;

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub use brush::{
    apply_brush_stroke, apply_brush_strokes, apply_brush_strokes_in_selection, BrushPoint,
    BrushStrokeSpec, BrushTarget,
};
pub use color_space::{linear_to_srgb, parse_hex_rgba, srgb_to_linear, LinearRgba};
pub use compositor::{
    composite_pro_scene, composite_retouch_layers, composite_retouch_scene, composite_scene,
    LinearCanvas, RetouchLayerSource,
};
pub use curves::{
    apply_tone_curve, build_channel_lut, build_tone_curve_luts, CurvePoint, ToneCurveLuts,
    ToneCurveSpec,
};
pub use effects::{
    apply_alpha_mask, apply_drop_shadow, apply_gaussian_blur, apply_rounded_mask_in_transform,
    apply_stroke_border, AlphaMaskSpec, LayerEffectSpec,
};
pub use histogram::{compute_rgb_histogram, compute_rgb_histogram_from_rgba8, RgbHistogram};
pub use presets::ColorGradePreset;
pub use psd_writer::{
    build_retouch_psd_document, build_retouch_psd_document_from_sources, export_psd_bytes,
    PsdExportDocument, PsdExportLayer, PsdExportResult,
};
pub use selection::{
    apply_adjustment_in_selection, apply_tone_curve_in_selection, apply_with_selection,
    blend_canvas_with_selection, build_selection_mask, SelectionMask, SelectionShape,
    SelectionSpec,
};
pub use transform::{transform_layer_to_canvas, LayerTransformSpec};
pub use vector_layer::{
    paint_text_layer, plan_text_lines, render_shape_layer, split_text_lines, ShapeKindSpec,
    ShapeRenderSpec, TextAlignSpec, TextCoverageMask, TextLinePlacement, TextRenderSpec,
    VectorContentSpec, VectorLayerSpec, VectorPlacement,
};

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RenderBlendMode {
    Normal,
    Multiply,
    Screen,
    Overlay,
    Darken,
    Lighten,
}

impl RenderBlendMode {
    pub fn from_key(key: &str) -> Result<Self, RenderError> {
        match key.trim().to_ascii_lowercase().as_str() {
            "normal" => Ok(Self::Normal),
            "multiply" => Ok(Self::Multiply),
            "screen" => Ok(Self::Screen),
            "overlay" => Ok(Self::Overlay),
            "darken" => Ok(Self::Darken),
            "lighten" => Ok(Self::Lighten),
            other => Err(RenderError::InvalidRequest(format!(
                "Unsupported blend mode key: {other}"
            ))),
        }
    }
}

/// Pure sRGB RGBA8 pixel payload handed across the port boundary into the domain compositor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedLayerImage {
    pub width: u32,
    pub height: u32,
    pub rgba8: Vec<u8>,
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

impl RenderAdjustment {
    pub fn is_identity(&self) -> bool {
        self.exposure.abs() <= 1e-6
            && self.contrast.abs() <= 1e-6
            && self.highlights.abs() <= 1e-6
            && self.shadows.abs() <= 1e-6
            && self.saturation.abs() <= 1e-6
            && self.temperature.abs() <= 1e-6
            && self.tint.abs() <= 1e-6
            && self.sharpness.abs() <= 1e-6
            && self.vignette.abs() <= 1e-6
    }

    pub fn validate(&self) -> Result<(), RenderError> {
        let fields = [
            ("exposure", self.exposure, -5.0, 5.0),
            ("contrast", self.contrast, -1.0, 1.0),
            ("highlights", self.highlights, -1.0, 1.0),
            ("shadows", self.shadows, -1.0, 1.0),
            ("saturation", self.saturation, -1.0, 1.0),
            ("temperature", self.temperature, -1.0, 1.0),
            ("tint", self.tint, -1.0, 1.0),
            ("sharpness", self.sharpness, 0.0, 1.0),
            ("vignette", self.vignette, -1.0, 1.0),
        ];
        for (name, val, min, max) in fields {
            if !val.is_finite() || val < min || val > max {
                return Err(RenderError::InvalidRequest(format!(
                    "Adjustment '{name}' must be finite and within [{min}, {max}]"
                )));
            }
        }
        Ok(())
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
        if self.width > 16_384 || self.height > 16_384 {
            return Err(RenderError::InvalidRequest(
                "Render dimensions exceed 16384px limit".to_string(),
            ));
        }
        if let Some(ref crop) = self.crop {
            if crop.width == 0 || crop.height == 0 {
                return Err(RenderError::InvalidRequest(
                    "Crop dimensions must be positive".to_string(),
                ));
            }
            if crop.x.saturating_add(crop.width) > self.width
                || crop.y.saturating_add(crop.height) > self.height
            {
                return Err(RenderError::InvalidRequest(
                    "Crop bounds must stay within canvas dimensions".to_string(),
                ));
            }
        }
        self.master_adjustment.validate()?;
        for layer in &self.layers {
            if !layer.opacity.is_finite() || !(0.0..=1.0).contains(&layer.opacity) {
                return Err(RenderError::InvalidRequest(format!(
                    "Layer '{}' opacity must be between 0.0 and 1.0",
                    layer.id
                )));
            }
            RenderBlendMode::from_key(&layer.blend_mode_key)?;
            layer.adjustment.validate()?;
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

/// Extended layer specification supporting free transforms, non-destructive effect stacks,
/// alpha/luminance masks, and color grading presets while staying compatible with `RenderLayerSpec`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProLayerSpec {
    pub id: String,
    pub visible: bool,
    pub opacity: f64,
    pub blend_mode_key: String,
    pub source_path: Option<String>,
    #[serde(default)]
    pub adjustment: RenderAdjustment,
    #[serde(default)]
    pub color_preset: Option<ColorGradePreset>,
    #[serde(default)]
    pub transform: LayerTransformSpec,
    #[serde(default)]
    pub effects: Vec<LayerEffectSpec>,
}

impl From<&RenderLayerSpec> for ProLayerSpec {
    fn from(spec: &RenderLayerSpec) -> Self {
        Self {
            id: spec.id.clone(),
            visible: spec.visible,
            opacity: spec.opacity,
            blend_mode_key: spec.blend_mode_key.clone(),
            source_path: spec.source_path.clone(),
            adjustment: spec.adjustment.clone(),
            color_preset: None,
            transform: LayerTransformSpec::default(),
            effects: Vec::new(),
        }
    }
}

/// Extended non-destructive scene graph request for pro photo compositing and histogram analysis.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProRenderRequest {
    pub project_id: String,
    pub revision: u32,
    pub width: u32,
    pub height: u32,
    pub background_hex: String,
    pub layers: Vec<ProLayerSpec>,
    #[serde(default)]
    pub master_adjustment: RenderAdjustment,
    #[serde(default)]
    pub master_preset: Option<ColorGradePreset>,
    #[serde(default)]
    pub crop: Option<RenderCropBounds>,
}

impl From<&RenderRequest> for ProRenderRequest {
    fn from(req: &RenderRequest) -> Self {
        Self {
            project_id: req.project_id.clone(),
            revision: req.revision,
            width: req.width,
            height: req.height,
            background_hex: req.background_hex.clone(),
            layers: req.layers.iter().map(ProLayerSpec::from).collect(),
            master_adjustment: req.master_adjustment.clone(),
            master_preset: None,
            crop: req.crop.clone(),
        }
    }
}

impl ProRenderRequest {
    pub fn validate(&self) -> Result<(), RenderError> {
        if self.width == 0 || self.height == 0 {
            return Err(RenderError::InvalidRequest(
                "Render dimensions must be positive".to_string(),
            ));
        }
        if self.width > 16_384 || self.height > 16_384 {
            return Err(RenderError::InvalidRequest(
                "Render dimensions exceed 16384px limit".to_string(),
            ));
        }
        if let Some(ref crop) = self.crop {
            if crop.width == 0 || crop.height == 0 {
                return Err(RenderError::InvalidRequest(
                    "Crop dimensions must be positive".to_string(),
                ));
            }
            if crop.x.saturating_add(crop.width) > self.width
                || crop.y.saturating_add(crop.height) > self.height
            {
                return Err(RenderError::InvalidRequest(
                    "Crop bounds must stay within canvas dimensions".to_string(),
                ));
            }
        }
        self.master_adjustment.validate()?;
        for layer in &self.layers {
            if !layer.opacity.is_finite() || !(0.0..=1.0).contains(&layer.opacity) {
                return Err(RenderError::InvalidRequest(format!(
                    "Layer '{}' opacity must be between 0.0 and 1.0",
                    layer.id
                )));
            }
            RenderBlendMode::from_key(&layer.blend_mode_key)?;
            layer.adjustment.validate()?;
            layer.transform.validate()?;
            for effect in &layer.effects {
                effect.validate()?;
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

/// Preview PNG output paired with the exact 256-bin RGB + luminance histogram of the rendered frame.
#[derive(Debug, Clone, PartialEq)]
pub struct ProRenderedPreview {
    pub preview: RenderedPreview,
    pub histogram: RgbHistogram,
}

/// Encoded image bytes (PNG/JPEG/WebP) paired with dimensions and 256-bin RGB + luminance histogram.
#[derive(Debug, Clone, PartialEq)]
pub struct ProRenderedBuffer {
    pub width: u32,
    pub height: u32,
    pub format: ImageExportFormat,
    pub mime_type: String,
    pub bytes: Vec<u8>,
    pub histogram: RgbHistogram,
}

/// Persisted image export metadata paired with the exact 256-bin RGB + luminance histogram.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProImageExportResult {
    pub export: ImageExportResult,
    pub histogram: RgbHistogram,
}

impl ProLayerSpec {
    /// Upgrades this `ProLayerSpec` into a `RetouchLayerSpec` supporting tone curves,
    /// non-destructive brush/mask strokes, and feathered selection scoping.
    pub fn into_retouch(self) -> RetouchLayerSpec {
        RetouchLayerSpec {
            base: self,
            tone_curve: None,
            brush_strokes: Vec::new(),
            selection: None,
            vector: None,
        }
    }
}

impl ProRenderRequest {
    /// Upgrades this `ProRenderRequest` into a `RetouchRenderRequest` supporting master tone
    /// curves, feathered selection scoping, and per-layer brush/mask strokes.
    pub fn into_retouch(self) -> RetouchRenderRequest {
        RetouchRenderRequest {
            project_id: self.project_id,
            revision: self.revision,
            width: self.width,
            height: self.height,
            background_hex: self.background_hex,
            layers: self
                .layers
                .into_iter()
                .map(ProLayerSpec::into_retouch)
                .collect(),
            master_adjustment: self.master_adjustment,
            master_preset: self.master_preset,
            tone_curve: None,
            selection: None,
            crop: self.crop,
        }
    }
}

/// Extended non-destructive layer specification adding tone curves, brush/mask strokes,
/// and optional feathered selection scoping while remaining 100% compatible with `ProLayerSpec`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RetouchLayerSpec {
    #[serde(flatten)]
    pub base: ProLayerSpec,
    #[serde(default)]
    pub tone_curve: Option<ToneCurveSpec>,
    #[serde(default)]
    pub brush_strokes: Vec<BrushStrokeSpec>,
    #[serde(default)]
    pub selection: Option<SelectionSpec>,
    /// Text or shape content drawn in place of a raster source (`None` for raster layers).
    #[serde(default)]
    pub vector: Option<VectorLayerSpec>,
}

impl From<&ProLayerSpec> for RetouchLayerSpec {
    fn from(spec: &ProLayerSpec) -> Self {
        Self {
            base: spec.clone(),
            tone_curve: None,
            brush_strokes: Vec::new(),
            selection: None,
            vector: None,
        }
    }
}

impl From<ProLayerSpec> for RetouchLayerSpec {
    fn from(base: ProLayerSpec) -> Self {
        base.into_retouch()
    }
}

impl From<&RenderLayerSpec> for RetouchLayerSpec {
    fn from(spec: &RenderLayerSpec) -> Self {
        ProLayerSpec::from(spec).into_retouch()
    }
}

impl RetouchLayerSpec {
    pub fn with_tone_curve(mut self, tone_curve: ToneCurveSpec) -> Self {
        self.tone_curve = Some(tone_curve);
        self
    }

    pub fn with_brush_strokes(mut self, brush_strokes: Vec<BrushStrokeSpec>) -> Self {
        self.brush_strokes = brush_strokes;
        self
    }

    pub fn with_selection(mut self, selection: SelectionSpec) -> Self {
        self.selection = Some(selection);
        self
    }

    pub fn with_vector(mut self, vector: VectorLayerSpec) -> Self {
        self.vector = Some(vector);
        self
    }
}

/// Extended non-destructive scene graph request adding master RGB/channel tone curves,
/// feathered canvas selection scoping, and per-layer brush/mask strokes on top of `ProRenderRequest`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RetouchRenderRequest {
    pub project_id: String,
    pub revision: u32,
    pub width: u32,
    pub height: u32,
    pub background_hex: String,
    pub layers: Vec<RetouchLayerSpec>,
    #[serde(default)]
    pub master_adjustment: RenderAdjustment,
    #[serde(default)]
    pub master_preset: Option<ColorGradePreset>,
    #[serde(default, alias = "master_tone_curve")]
    pub tone_curve: Option<ToneCurveSpec>,
    #[serde(default)]
    pub selection: Option<SelectionSpec>,
    #[serde(default)]
    pub crop: Option<RenderCropBounds>,
}

impl From<&ProRenderRequest> for RetouchRenderRequest {
    fn from(req: &ProRenderRequest) -> Self {
        Self {
            project_id: req.project_id.clone(),
            revision: req.revision,
            width: req.width,
            height: req.height,
            background_hex: req.background_hex.clone(),
            layers: req.layers.iter().map(RetouchLayerSpec::from).collect(),
            master_adjustment: req.master_adjustment.clone(),
            master_preset: req.master_preset,
            tone_curve: None,
            selection: None,
            crop: req.crop.clone(),
        }
    }
}

impl From<ProRenderRequest> for RetouchRenderRequest {
    fn from(req: ProRenderRequest) -> Self {
        req.into_retouch()
    }
}

impl From<&RenderRequest> for RetouchRenderRequest {
    fn from(req: &RenderRequest) -> Self {
        ProRenderRequest::from(req).into_retouch()
    }
}

impl RetouchRenderRequest {
    pub fn validate(&self) -> Result<(), RenderError> {
        if self.width == 0 || self.height == 0 {
            return Err(RenderError::InvalidRequest(
                "Render dimensions must be positive".to_string(),
            ));
        }
        if self.width > 16_384 || self.height > 16_384 {
            return Err(RenderError::InvalidRequest(
                "Render dimensions exceed 16384px limit".to_string(),
            ));
        }
        if let Some(ref crop) = self.crop {
            if crop.width == 0 || crop.height == 0 {
                return Err(RenderError::InvalidRequest(
                    "Crop dimensions must be positive".to_string(),
                ));
            }
            if crop.x.saturating_add(crop.width) > self.width
                || crop.y.saturating_add(crop.height) > self.height
            {
                return Err(RenderError::InvalidRequest(
                    "Crop bounds must stay within canvas dimensions".to_string(),
                ));
            }
        }
        self.master_adjustment.validate()?;
        if let Some(ref curve) = self.tone_curve {
            curve.validate()?;
        }
        if let Some(ref selection) = self.selection {
            selection.validate()?;
        }
        for layer in &self.layers {
            let base = &layer.base;
            if !base.opacity.is_finite() || !(0.0..=1.0).contains(&base.opacity) {
                return Err(RenderError::InvalidRequest(format!(
                    "Layer '{}' opacity must be between 0.0 and 1.0",
                    base.id
                )));
            }
            RenderBlendMode::from_key(&base.blend_mode_key)?;
            base.adjustment.validate()?;
            base.transform.validate()?;
            for effect in &base.effects {
                effect.validate()?;
            }
            if let Some(ref curve) = layer.tone_curve {
                curve.validate()?;
            }
            for stroke in &layer.brush_strokes {
                stroke.validate()?;
            }
            if let Some(ref selection) = layer.selection {
                selection.validate()?;
            }
            if let Some(ref vector) = layer.vector {
                vector.validate()?;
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
