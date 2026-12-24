pub mod alpha_matting;
pub mod blend_modes;
pub mod brush;
pub mod color_space;
pub mod color_transfer_lut;
pub mod compositor;
pub mod content_aware_fill;
pub mod curves;
pub mod effects;
pub mod export_compare;
pub mod histogram;
pub mod lens_optical_correction;
pub mod levels_hsl;
pub mod photo_restoration;
pub mod presets;
pub mod psd_writer;
pub mod selection;
pub mod skeleton_ik_skinning;
pub mod svg_vector;
pub mod transform;
pub mod vector_layer;

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub use alpha_matting::{
    composite_matted_foreground_rgba8, extract_guided_alpha_matte, AlphaMattingConfig,
    AlphaMattingReport, AlphaMattingResult, DEFAULT_DECONTAMINATE_ALPHA_MIN, DEFAULT_GUIDED_EPS,
    DEFAULT_GUIDED_RADIUS, DEFAULT_MATTING_ITERATIONS, MAX_ALPHA_MATTING_PIXELS,
    MAX_FEATHER_RADIUS, MAX_GUIDED_EPS, MAX_GUIDED_RADIUS, MAX_MATTING_ITERATIONS, MIN_GUIDED_EPS,
    MIN_GUIDED_RADIUS, MIN_MATTING_ITERATIONS, TRIMAP_BACKGROUND, TRIMAP_FOREGROUND,
    TRIMAP_UNKNOWN,
};
pub use blend_modes::{blend_linear_rgb, blend_non_separable_srgb, blend_separable_channel};
pub use brush::{
    apply_brush_stroke, apply_brush_strokes, apply_brush_strokes_in_selection, BrushPoint,
    BrushStrokeSpec, BrushTarget,
};
pub use color_space::{linear_to_srgb, parse_hex_rgba, srgb_to_linear, LinearRgba};
pub use color_transfer_lut::{
    apply_cube_lut_tetrahedral, cielab_to_srgb_u8, delta_e76, fit_color_transfer_model,
    generate_color_transfer_cube_lut, parse_cube_lut, serialize_cube_lut, srgb_u8_to_cielab,
    transfer_color_look, ColorTransferConfig, ColorTransferMode, ColorTransferModel,
    ColorTransferReport, ColorTransferResult, CubeLut3D, DEFAULT_COLOR_TRANSFER_MAX_GAIN,
    DEFAULT_COVARIANCE_EPS, DEFAULT_CUBE_LUT_SIZE, MAX_COLOR_TRANSFER_MAX_GAIN,
    MAX_COLOR_TRANSFER_PIXELS, MAX_COVARIANCE_EPS, MAX_CUBE_DOMAIN_SPAN, MAX_CUBE_LUT_SIZE,
    MAX_CUBE_LUT_TEXT_BYTES, MIN_COLOR_TRANSFER_MAX_GAIN, MIN_COVARIANCE_EPS, MIN_CUBE_DOMAIN_SPAN,
    MIN_CUBE_LUT_SIZE,
};
pub use compositor::{
    composite_pro_scene, composite_retouch_layers, composite_retouch_scene, composite_scene,
    LinearCanvas, RetouchLayerSource,
};
pub use content_aware_fill::{
    content_aware_fill_rgba8, ContentAwareFillConfig, ContentAwareFillResult,
    COARSE_TO_FINE_CANDIDATE_THRESHOLD, MAX_CONTENT_AWARE_FILL_PIXELS, MAX_FEATHER_PX,
    MAX_PATCH_RADIUS, MAX_SEARCH_RADIUS, MIN_PATCH_RADIUS, MIN_SEARCH_RADIUS,
};
pub use curves::{
    apply_tone_curve, build_channel_lut, build_tone_curve_luts, CurvePoint, ToneCurveLuts,
    ToneCurveSpec,
};
pub use effects::{
    apply_alpha_mask, apply_drop_shadow, apply_gaussian_blur, apply_rounded_mask_in_transform,
    apply_stroke_border, AlphaMaskSpec, LayerEffectSpec,
};
pub use export_compare::{
    candidate_file_stem, crop_rgba8, default_export_candidates, encode_base64_standard,
    evaluate_roundtrip_metrics, savings_vs_png_percent, select_recommended_candidate,
    CompareCropRect, ExportCandidateMetrics, ExportCandidateSpec, ExportComparisonRequest,
    ExportComparisonResult, RoundtripMetrics, DEFAULT_AVIF_QUALITY, DEFAULT_AVIF_SPEED,
    DEFAULT_JPEG_QUALITY, MAX_FINITE_PSNR_DB,
};
pub use histogram::{compute_rgb_histogram, compute_rgb_histogram_from_rgba8, RgbHistogram};
pub use lens_optical_correction::{
    apply_lens_optical_correction_rgba8, compute_auto_crop_zoom, distort_normalized_point,
    undistort_normalized_point, LensCorrectionReport, LensCorrectionResult, LensOpticalProfile,
    LensWarpFilter, DEFAULT_NEWTON_MAX_ITERS, DEFAULT_NEWTON_TOL, DEFAULT_VIGNETTE_MIDPOINT,
    MAX_ANAMORPHIC_DESQUEEZE, MAX_AUTO_CROP_ZOOM, MAX_CA_SCALE_OFFSET, MAX_LENS_CORRECTION_PIXELS,
    MAX_PRINCIPAL_OFFSET, MAX_RADIAL_K1, MAX_RADIAL_K2, MAX_RADIAL_K3, MAX_TANGENTIAL_P,
    MAX_VIGNETTE_AMOUNT, MAX_VIGNETTE_MIDPOINT, MAX_VIGNETTE_ROUNDNESS, MIN_ANAMORPHIC_DESQUEEZE,
    MIN_VIGNETTE_MIDPOINT,
};
pub use levels_hsl::{
    apply_hsl_srgb, apply_hsl_to_canvas, apply_levels_srgb, apply_levels_to_canvas,
    evaluate_levels_channel, hsl_to_rgb, rgb_to_hsl, RenderHslAdjustment, RenderHslBandAdjustment,
    RenderLevelsAdjustment, RenderLevelsChannel,
};
pub use photo_restoration::{
    denoise_image_nlm, enhance_photo_detail, restore_photo_rgba, NlmDenoiseConfig,
    PhotoDetailConfig, PhotoRestorationConfig, PhotoRestorationResult, PhotoRestorationStats,
    DEFAULT_DEHAZE_T_MIN, MAX_NLM_PATCH_RADIUS, MAX_NLM_SEARCH_RADIUS,
    MAX_PHOTO_RESTORATION_PIXELS, MAX_SHARPEN_AMOUNT, MAX_SHARPEN_RADIUS, MAX_SHARPEN_THRESHOLD,
    MIN_NLM_PATCH_RADIUS, MIN_NLM_SEARCH_RADIUS, MIN_SHARPEN_RADIUS,
};
pub use presets::ColorGradePreset;
pub use psd_writer::{
    build_retouch_psd_document, build_retouch_psd_document_from_sources, export_psd_bytes,
    psd_blend_mode_key, PsdExportDocument, PsdExportLayer, PsdExportResult,
};
pub use selection::{
    apply_adjustment_in_selection, apply_tone_curve_in_selection, apply_with_selection,
    blend_canvas_with_selection, build_selection_mask, SelectionMask, SelectionShape,
    SelectionSpec,
};
pub use skeleton_ik_skinning::{
    deform_rgba8_with_skeleton, evaluate_fk, solve_fabrik_ik, solve_two_bone_ik, validate_skeleton,
    Affine2D, BendDirection, BoneDef, BoneWorldTransform, FabrikIkResult, Point2D, SkinningConfig,
    SkinningFilter, SkinningReport, SkinningResult, SkinningWeightSource, TwoBoneIkResult,
    MAX_FABRIK_CHAIN_BONES, MAX_FABRIK_ITERATIONS, MAX_FALLOFF_POWER, MAX_MESH_DIVISIONS,
    MAX_SKELETON_BONES, MAX_SKINNING_PIXELS, MAX_SKINNING_VERTICES, MIN_FABRIK_CHAIN_BONES,
};
pub use svg_vector::{
    compute_svg_content_hash, is_svg_path, is_svgz_bytes, looks_like_svg_bytes, probe_svg_bytes,
    rasterize_svg_fit_rgba, rasterize_svg_intrinsic_rgba, rasterize_svg_placement_rgba,
    rasterize_svg_rgba, strict_svg_resolvers, validate_and_sanitize_svg, MAX_SVG_BYTES,
    MAX_SVG_DIMENSION_PX, MAX_SVG_PIXELS,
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

pub fn format_missing_layer_images_error(missing: &[(&str, &str)]) -> String {
    let details: Vec<String> = missing
        .iter()
        .map(|(layer_label, path)| {
            let trimmed = layer_label.trim();
            if trimmed.is_empty() {
                (*path).to_string()
            } else {
                format!("「{trimmed}」({path})")
            }
        })
        .collect();
    format!(
        "見つからない画像ファイルがあるため書き出せません（出力ファイルは作成されていません）: {}。画像ファイルの場所を確認するか、欠損素材をつなぎ直してから再度書き出してください。",
        details.join("、")
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImageExportFormat {
    Png,
    Jpeg,
    Webp,
    Avif,
}

/// Optional encoding quality, speed, and output resize settings for still image export.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
pub struct ImageExportOptions {
    /// Lossy compression quality (`1..=100`, honored by JPEG and AVIF).
    /// `None` defaults to `90` for JPEG and `80` for AVIF.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quality: Option<u8>,
    /// Encoder speed (`1..=10`, honored by AVIF; 1 = slowest/best, 10 = fastest).
    /// `None` defaults to `6` for AVIF. Ignored by PNG/WebP/JPEG.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speed: Option<u8>,
    /// Uniform output scale multiplier (e.g. `0.5`, `1.0`, `2.0`).
    /// Ignored when explicit `output_width` or `output_height` is provided.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scale: Option<f64>,
    /// Explicit target output width in pixels (`1..=16384`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_width: Option<u32>,
    /// Explicit target output height in pixels (`1..=16384`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_height: Option<u32>,
}

impl ImageExportOptions {
    pub fn validate(&self) -> Result<(), RenderError> {
        if let Some(q) = self.quality {
            if !(1..=100).contains(&q) {
                return Err(RenderError::InvalidRequest(format!(
                    "Image export quality must be between 1 and 100 (got {q})"
                )));
            }
        }
        if let Some(speed) = self.speed {
            if !(1..=10).contains(&speed) {
                return Err(RenderError::InvalidRequest(format!(
                    "Image export speed must be between 1 and 10 (got {speed})"
                )));
            }
        }
        if let Some(s) = self.scale {
            if !s.is_finite() || !(0.05..=8.0).contains(&s) {
                return Err(RenderError::InvalidRequest(format!(
                    "Image export scale must be finite and within [0.05, 8.0] (got {s})"
                )));
            }
        }
        if let Some(w) = self.output_width {
            if w == 0 || w > 16_384 {
                return Err(RenderError::InvalidRequest(format!(
                    "Image export output_width must be between 1 and 16384 (got {w})"
                )));
            }
        }
        if let Some(h) = self.output_height {
            if h == 0 || h > 16_384 {
                return Err(RenderError::InvalidRequest(format!(
                    "Image export output_height must be between 1 and 16384 (got {h})"
                )));
            }
        }
        Ok(())
    }

    /// Resolves final `(width, height)` in pixels given the composited canvas dimensions.
    pub fn resolve_output_dimensions(
        &self,
        src_width: u32,
        src_height: u32,
    ) -> Result<(u32, u32), RenderError> {
        self.validate()?;
        if src_width == 0 || src_height == 0 {
            return Err(RenderError::InvalidRequest(
                "Source canvas dimensions must be positive".to_string(),
            ));
        }
        let (target_w, target_h) = match (self.output_width, self.output_height) {
            (Some(w), Some(h)) => (w, h),
            (Some(w), None) => {
                let h = ((f64::from(w) / f64::from(src_width)) * f64::from(src_height))
                    .round()
                    .clamp(1.0, 16_384.0) as u32;
                (w, h)
            }
            (None, Some(h)) => {
                let w = ((f64::from(h) / f64::from(src_height)) * f64::from(src_width))
                    .round()
                    .clamp(1.0, 16_384.0) as u32;
                (w, h)
            }
            (None, None) => match self.scale {
                Some(scale) if (scale - 1.0).abs() > 1e-6 => {
                    let w = (f64::from(src_width) * scale).round().clamp(1.0, 16_384.0) as u32;
                    let h = (f64::from(src_height) * scale).round().clamp(1.0, 16_384.0) as u32;
                    (w, h)
                }
                _ => (src_width, src_height),
            },
        };
        if target_w == 0 || target_h == 0 || target_w > 16_384 || target_h > 16_384 {
            return Err(RenderError::InvalidRequest(format!(
                "Resolved image export dimensions {target_w}x{target_h} exceed [1, 16384]"
            )));
        }
        Ok((target_w, target_h))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RenderBlendMode {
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

impl RenderBlendMode {
    pub fn from_key(key: &str) -> Result<Self, RenderError> {
        // Match exact 4-byte Adobe PSD blend keys first (case-sensitive for `sLit` / `hLit`).
        match key {
            "norm" => return Ok(Self::Normal),
            "mul " => return Ok(Self::Multiply),
            "scrn" => return Ok(Self::Screen),
            "over" => return Ok(Self::Overlay),
            "dark" => return Ok(Self::Darken),
            "lite" => return Ok(Self::Lighten),
            "sLit" => return Ok(Self::SoftLight),
            "hLit" => return Ok(Self::HardLight),
            "div " => return Ok(Self::ColorDodge),
            "idiv" => return Ok(Self::ColorBurn),
            "lddg" => return Ok(Self::LinearDodge),
            "lbrn" => return Ok(Self::LinearBurn),
            "diff" => return Ok(Self::Difference),
            "smud" => return Ok(Self::Exclusion),
            "hue " => return Ok(Self::Hue),
            "sat " => return Ok(Self::Saturation),
            "colr" => return Ok(Self::Color),
            "lum " => return Ok(Self::Luminosity),
            _ => {}
        }

        match key.trim().to_ascii_lowercase().as_str() {
            "normal" | "norm" => Ok(Self::Normal),
            "multiply" | "mul" => Ok(Self::Multiply),
            "screen" | "scrn" => Ok(Self::Screen),
            "overlay" | "over" => Ok(Self::Overlay),
            "darken" | "dark" => Ok(Self::Darken),
            "lighten" | "lite" => Ok(Self::Lighten),
            "soft_light" | "soft-light" | "softlight" | "slit" => Ok(Self::SoftLight),
            "hard_light" | "hard-light" | "hardlight" | "hlit" => Ok(Self::HardLight),
            "color_dodge" | "color-dodge" | "colordodge" | "div" => Ok(Self::ColorDodge),
            "color_burn" | "color-burn" | "colorburn" | "idiv" => Ok(Self::ColorBurn),
            "linear_dodge" | "linear-dodge" | "lineardodge" | "add" | "lighter" | "lddg" => {
                Ok(Self::LinearDodge)
            }
            "linear_burn" | "linear-burn" | "linearburn" | "lbrn" => Ok(Self::LinearBurn),
            "difference" | "diff" => Ok(Self::Difference),
            "exclusion" | "smud" => Ok(Self::Exclusion),
            "hue" => Ok(Self::Hue),
            "saturation" | "sat" => Ok(Self::Saturation),
            "color" | "colr" => Ok(Self::Color),
            "luminosity" | "lum" => Ok(Self::Luminosity),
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub levels: Option<RenderLevelsAdjustment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hsl: Option<RenderHslAdjustment>,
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
            levels: None,
            hsl: None,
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
            && self
                .levels
                .as_ref()
                .is_none_or(RenderLevelsAdjustment::is_identity)
            && self
                .hsl
                .as_ref()
                .is_none_or(RenderHslAdjustment::is_identity)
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
        if let Some(ref levels) = self.levels {
            levels.validate()?;
        }
        if let Some(ref hsl) = self.hsl {
            hsl.validate()?;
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

fn default_render_env_intensity() -> f64 {
    0.85
}

fn default_render_ground_shadow_opacity() -> f64 {
    0.52
}

fn default_render_ground_shadow_softness() -> f64 {
    0.45
}

/// Studio HDRI environment preset identifier for Photo 3D layer rendering.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Model3dRenderEnvPreset {
    #[default]
    None,
    StudioSoftbox,
    WarmSunset,
    CyberNeon,
    NaturalDaylight,
}

/// Non-destructive 3D model placement, camera, lighting, and material settings
/// rendered directly into a transparent RGBA8 layer buffer during Photo compositing.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Model3dLayerRenderSpec {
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
    #[serde(default)]
    pub environment_preset: Model3dRenderEnvPreset,
    #[serde(default = "default_render_env_intensity")]
    pub environment_intensity: f64,
    #[serde(default)]
    pub rim_light_intensity: f64,
    #[serde(default)]
    pub ground_shadow_enabled: bool,
    #[serde(default = "default_render_ground_shadow_opacity")]
    pub ground_shadow_opacity: f64,
    #[serde(default = "default_render_ground_shadow_softness")]
    pub ground_shadow_softness: f64,
}

impl Default for Model3dLayerRenderSpec {
    fn default() -> Self {
        Self {
            position: [0.0, 0.0, 0.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            camera_position: [0.0, 0.6, 5.0],
            camera_target: [0.0, 0.0, 0.0],
            camera_fov_y_deg: 45.0,
            camera_roll_deg: 0.0,
            ambient_intensity: 0.25,
            key_light_direction: [-0.35, -0.55, -0.75],
            key_light_intensity: 1.25,
            key_light_color_hex: "#fffaf0".to_string(),
            base_color_hex: "#dbe6f5".to_string(),
            metallic: 0.25,
            roughness: 0.35,
            supersample: 1,
            environment_preset: Model3dRenderEnvPreset::None,
            environment_intensity: default_render_env_intensity(),
            rim_light_intensity: 0.0,
            ground_shadow_enabled: false,
            ground_shadow_opacity: default_render_ground_shadow_opacity(),
            ground_shadow_softness: default_render_ground_shadow_softness(),
        }
    }
}

impl ProLayerSpec {
    /// Upgrades this `ProLayerSpec` into a `RetouchLayerSpec` supporting tone curves,
    /// non-destructive brush/mask strokes, and feathered selection scoping.
    pub fn into_retouch(self) -> RetouchLayerSpec {
        RetouchLayerSpec {
            base: self,
            name: None,
            is_adjustment: false,
            tone_curve: None,
            brush_strokes: Vec::new(),
            mask_disabled: false,
            mask_inverted: false,
            selection: None,
            vector: None,
            solid_fill_hex: None,
            model3d: None,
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
    /// Optional human-readable layer name used in user-facing diagnostics.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// When true, evaluates this layer as a non-destructive Adjustment layer over the
    /// accumulated canvas below it (never drawing a placeholder color card).
    #[serde(default)]
    pub is_adjustment: bool,
    #[serde(default)]
    pub tone_curve: Option<ToneCurveSpec>,
    #[serde(default)]
    pub brush_strokes: Vec<BrushStrokeSpec>,
    /// Temporarily disables this layer's mask without discarding mask strokes.
    #[serde(default)]
    pub mask_disabled: bool,
    /// Inverts this layer's mask alpha (`1.0 - mask`) when a mask is present.
    #[serde(default)]
    pub mask_inverted: bool,
    #[serde(default)]
    pub selection: Option<SelectionSpec>,
    /// Text or shape content drawn in place of a raster source (`None` for raster layers).
    #[serde(default)]
    pub vector: Option<VectorLayerSpec>,
    /// Explicit solid fill color (`#RRGGBB` or `#RRGGBBAA`) for full-canvas solid fill layers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub solid_fill_hex: Option<String>,
    /// Non-destructive 3D model layer specification rendered via `Model3dRasterizerPort`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model3d: Option<Model3dLayerRenderSpec>,
}

impl From<&ProLayerSpec> for RetouchLayerSpec {
    fn from(spec: &ProLayerSpec) -> Self {
        Self {
            base: spec.clone(),
            name: None,
            is_adjustment: false,
            tone_curve: None,
            brush_strokes: Vec::new(),
            mask_disabled: false,
            mask_inverted: false,
            selection: None,
            vector: None,
            solid_fill_hex: None,
            model3d: None,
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
    pub fn display_name(&self) -> &str {
        self.name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .unwrap_or(self.base.id.as_str())
    }

    pub fn as_adjustment(mut self) -> Self {
        self.is_adjustment = true;
        self
    }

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

    pub fn with_solid_fill_hex(mut self, fill_hex: impl Into<String>) -> Self {
        self.solid_fill_hex = Some(fill_hex.into());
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
