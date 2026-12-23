use serde::{Deserialize, Serialize};

use super::{ClipColorAdjustment, TimelineError};

pub const MIN_HALATION_THRESHOLD: f64 = 0.5;
pub const MAX_HALATION_THRESHOLD: f64 = 0.98;
pub const MIN_HALATION_SPREAD: f64 = 0.1;
pub const MAX_HALATION_SPREAD: f64 = 1.0;
pub const MIN_HALATION_HUE_SHIFT: f64 = -20.0;
pub const MAX_HALATION_HUE_SHIFT: f64 = 20.0;
pub const MIN_BLOOM_RADIUS: f64 = 0.1;
pub const MAX_BLOOM_RADIUS: f64 = 1.0;
pub const MAX_SHADOW_FADE: f64 = 0.35;

pub const MIN_HSL_HUE_WIDTH_DEG: f64 = 5.0;
pub const MAX_HSL_HUE_WIDTH_DEG: f64 = 180.0;
pub const MIN_HSL_HUE_SOFTNESS_DEG: f64 = 0.0;
pub const MAX_HSL_HUE_SOFTNESS_DEG: f64 = 60.0;
pub const MIN_HSL_GRADE_HUE_SHIFT_DEG: f64 = -180.0;
pub const MAX_HSL_GRADE_HUE_SHIFT_DEG: f64 = 180.0;
pub const MIN_HSL_GRADE_EXPOSURE: f64 = -2.0;
pub const MAX_HSL_GRADE_EXPOSURE: f64 = 2.0;

pub const MIN_POWER_WINDOW_FEATHER: f64 = 0.01;
pub const MAX_POWER_WINDOW_FEATHER: f64 = 0.8;
pub const MIN_POWER_WINDOW_RADIUS: f64 = 0.05;
pub const MAX_POWER_WINDOW_RADIUS: f64 = 1.0;

pub const MAX_COLOR_PIPELINE_NODES: usize = 8;

fn default_halation_threshold() -> f64 {
    0.78
}

fn default_halation_spread() -> f64 {
    0.45
}

fn default_bloom_radius() -> f64 {
    0.4
}

fn default_one_u32() -> u32 {
    1
}

fn default_one_f64() -> f64 {
    1.0
}

fn default_hsl_hue_center() -> f64 {
    210.0
}

fn default_hsl_hue_width() -> f64 {
    48.0
}

fn default_hsl_hue_softness() -> f64 {
    16.0
}

fn default_hsl_sat_min() -> f64 {
    0.15
}

fn default_hsl_sat_softness() -> f64 {
    0.08
}

fn default_hsl_lum_min() -> f64 {
    0.1
}

fn default_hsl_lum_max() -> f64 {
    0.92
}

fn default_hsl_lum_softness() -> f64 {
    0.1
}

fn default_half() -> f64 {
    0.5
}

fn default_pw_radius() -> f64 {
    0.28
}

fn default_pw_feather() -> f64 {
    0.25
}

fn clamp_finite(value: f64, min: f64, max: f64, fallback: f64) -> f64 {
    if !value.is_finite() {
        return fallback;
    }
    value.clamp(min, max)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum FilmGrainSize {
    #[default]
    #[serde(rename = "35mm")]
    Gauge35mm,
    #[serde(rename = "16mm")]
    Gauge16mm,
    #[serde(rename = "8mm")]
    Gauge8mm,
}

impl FilmGrainSize {
    pub fn cell_px(self) -> i32 {
        match self {
            Self::Gauge35mm => 1,
            Self::Gauge16mm => 2,
            Self::Gauge8mm => 3,
        }
    }

    pub fn strength_scale(self) -> f64 {
        match self {
            Self::Gauge35mm => 0.72,
            Self::Gauge16mm => 1.0,
            Self::Gauge8mm => 1.38,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FilmLookSpec {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset_id: Option<String>,
    #[serde(default)]
    pub halation_strength: f64,
    #[serde(default = "default_halation_threshold")]
    pub halation_threshold: f64,
    #[serde(default = "default_halation_spread")]
    pub halation_spread: f64,
    #[serde(default)]
    pub halation_hue_shift: f64,
    #[serde(default)]
    pub bloom_strength: f64,
    #[serde(default = "default_bloom_radius")]
    pub bloom_radius: f64,
    #[serde(default)]
    pub grain_amount: f64,
    #[serde(default)]
    pub grain_size: FilmGrainSize,
    #[serde(default)]
    pub warmth: f64,
    #[serde(default)]
    pub shadow_fade: f64,
    #[serde(default)]
    pub vignette: f64,
    #[serde(default)]
    pub split_tone: f64,
    #[serde(default)]
    pub monochrome: bool,
}

impl Default for FilmLookSpec {
    fn default() -> Self {
        Self {
            enabled: false,
            preset_id: None,
            halation_strength: 0.0,
            halation_threshold: default_halation_threshold(),
            halation_spread: default_halation_spread(),
            halation_hue_shift: 0.0,
            bloom_strength: 0.0,
            bloom_radius: default_bloom_radius(),
            grain_amount: 0.0,
            grain_size: FilmGrainSize::Gauge35mm,
            warmth: 0.0,
            shadow_fade: 0.0,
            vignette: 0.0,
            split_tone: 0.0,
            monochrome: false,
        }
    }
}

impl FilmLookSpec {
    pub fn normalized(&self) -> Self {
        let preset_id = self
            .preset_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        Self {
            enabled: self.enabled,
            preset_id: preset_id.clone(),
            halation_strength: clamp_finite(self.halation_strength, 0.0, 1.0, 0.0),
            halation_threshold: clamp_finite(
                self.halation_threshold,
                MIN_HALATION_THRESHOLD,
                MAX_HALATION_THRESHOLD,
                default_halation_threshold(),
            ),
            halation_spread: clamp_finite(
                self.halation_spread,
                MIN_HALATION_SPREAD,
                MAX_HALATION_SPREAD,
                default_halation_spread(),
            ),
            halation_hue_shift: clamp_finite(
                self.halation_hue_shift,
                MIN_HALATION_HUE_SHIFT,
                MAX_HALATION_HUE_SHIFT,
                0.0,
            ),
            bloom_strength: clamp_finite(self.bloom_strength, 0.0, 1.0, 0.0),
            bloom_radius: clamp_finite(
                self.bloom_radius,
                MIN_BLOOM_RADIUS,
                MAX_BLOOM_RADIUS,
                default_bloom_radius(),
            ),
            grain_amount: clamp_finite(self.grain_amount, 0.0, 1.0, 0.0),
            grain_size: self.grain_size,
            warmth: clamp_finite(self.warmth, -1.0, 1.0, 0.0),
            shadow_fade: clamp_finite(self.shadow_fade, 0.0, MAX_SHADOW_FADE, 0.0),
            vignette: clamp_finite(self.vignette, 0.0, 1.0, 0.0),
            split_tone: clamp_finite(
                self.split_tone,
                -1.0,
                1.0,
                if preset_id.as_deref() == Some("cinema_2383") {
                    0.68
                } else {
                    0.0
                },
            ),
            monochrome: self.monochrome || preset_id.as_deref() == Some("silver_bw"),
        }
    }

    pub fn has_active_effect(&self) -> bool {
        if !self.enabled {
            return false;
        }
        let n = self.normalized();
        n.halation_strength > 0.002
            || n.bloom_strength > 0.002
            || n.grain_amount > 0.002
            || n.warmth.abs() > 0.002
            || n.shadow_fade > 0.002
            || n.vignette > 0.002
            || n.split_tone.abs() > 0.002
            || n.monochrome
            || n.preset_id.as_deref() == Some("silver_bw")
            || n.preset_id.as_deref() == Some("cinema_2383")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ColorNodeKind {
    Primary,
    HslQualifier,
    PowerWindow,
    LutFilm,
    SerialCustom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ColorNodeTopology {
    #[default]
    Serial,
    Parallel,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct SerialCustomGradeDelta {
    #[serde(default)]
    pub exposure: f64,
    #[serde(default)]
    pub contrast: f64,
    #[serde(default)]
    pub saturation: f64,
    #[serde(default)]
    pub temperature: f64,
    #[serde(default)]
    pub tint: f64,
}

impl SerialCustomGradeDelta {
    pub fn normalized(&self) -> Self {
        Self {
            exposure: clamp_finite(self.exposure, -2.0, 2.0, 0.0),
            contrast: clamp_finite(self.contrast, -1.0, 1.0, 0.0),
            saturation: clamp_finite(self.saturation, -1.0, 1.0, 0.0),
            temperature: clamp_finite(self.temperature, -1.0, 1.0, 0.0),
            tint: clamp_finite(self.tint, -1.0, 1.0, 0.0),
        }
    }

    pub fn is_modified(&self) -> bool {
        let n = self.normalized();
        n.exposure.abs() > 0.004
            || n.contrast.abs() > 0.004
            || n.saturation.abs() > 0.004
            || n.temperature.abs() > 0.004
            || n.tint.abs() > 0.004
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ColorPipelineNode {
    pub id: String,
    pub kind: ColorNodeKind,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub bypassed: bool,
    #[serde(default)]
    pub removable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grade_delta: Option<SerialCustomGradeDelta>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role_hint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ColorNodeGraphSpec {
    #[serde(default = "default_one_u32")]
    pub version: u32,
    #[serde(default)]
    pub topology: ColorNodeTopology,
    #[serde(default)]
    pub nodes: Vec<ColorPipelineNode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_node_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_template_id: Option<String>,
}

impl Default for ColorNodeGraphSpec {
    fn default() -> Self {
        Self {
            version: 1,
            topology: ColorNodeTopology::Serial,
            nodes: vec![
                ColorPipelineNode {
                    id: "node_primary".to_string(),
                    kind: ColorNodeKind::Primary,
                    label: "プライマリ色調".to_string(),
                    bypassed: false,
                    removable: false,
                    grade_delta: None,
                    role_hint: None,
                },
                ColorPipelineNode {
                    id: "node_hsl".to_string(),
                    kind: ColorNodeKind::HslQualifier,
                    label: "特定色キー".to_string(),
                    bypassed: false,
                    removable: false,
                    grade_delta: None,
                    role_hint: None,
                },
                ColorPipelineNode {
                    id: "node_window".to_string(),
                    kind: ColorNodeKind::PowerWindow,
                    label: "部分補正ウィンドウ".to_string(),
                    bypassed: false,
                    removable: false,
                    grade_delta: None,
                    role_hint: None,
                },
                ColorPipelineNode {
                    id: "node_lut".to_string(),
                    kind: ColorNodeKind::LutFilm,
                    label: "LUT・フィルム表現".to_string(),
                    bypassed: false,
                    removable: false,
                    grade_delta: None,
                    role_hint: None,
                },
            ],
            selected_node_id: Some("node_primary".to_string()),
            active_template_id: Some("standard_4node".to_string()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ColorNodePipelineSummary {
    pub primary_bypassed: bool,
    pub hsl_bypassed: bool,
    pub power_window_bypassed: bool,
    pub lut_bypassed: bool,
    pub has_active_custom_serial: bool,
}

impl ColorNodeGraphSpec {
    pub fn summarize(&self) -> ColorNodePipelineSummary {
        let mut summary = ColorNodePipelineSummary::default();
        for node in &self.nodes {
            match node.kind {
                ColorNodeKind::Primary if node.bypassed => summary.primary_bypassed = true,
                ColorNodeKind::HslQualifier if node.bypassed => summary.hsl_bypassed = true,
                ColorNodeKind::PowerWindow if node.bypassed => summary.power_window_bypassed = true,
                ColorNodeKind::LutFilm if node.bypassed => summary.lut_bypassed = true,
                ColorNodeKind::SerialCustom
                    if !node.bypassed
                        && node
                            .grade_delta
                            .as_ref()
                            .is_some_and(SerialCustomGradeDelta::is_modified) =>
                {
                    summary.has_active_custom_serial = true;
                }
                _ => {}
            }
        }
        summary
    }

    pub fn is_default_graph(&self) -> bool {
        self.topology == ColorNodeTopology::Serial
            && self.active_template_id.as_deref() == Some("standard_4node")
            && self.nodes.len() == 4
            && self
                .nodes
                .iter()
                .all(|node| !node.bypassed && node.kind != ColorNodeKind::SerialCustom)
    }

    pub fn has_active_effect(&self) -> bool {
        if self.is_default_graph() {
            return false;
        }
        let summary = self.summarize();
        self.topology == ColorNodeTopology::Parallel
            || summary.has_active_custom_serial
            || summary.primary_bypassed
            || summary.hsl_bypassed
            || summary.power_window_bypassed
            || summary.lut_bypassed
    }
}

/// Evaluates the effective primary + custom serial `ClipColorAdjustment`
/// honoring `Primary` bypass and summing all active `SerialCustom` nodes.
pub fn evaluate_effective_grade_with_node_graph(
    base: &ClipColorAdjustment,
    graph: Option<&ColorNodeGraphSpec>,
) -> ClipColorAdjustment {
    let Some(graph) = graph else {
        return base.clone();
    };
    if graph.nodes.is_empty() {
        return base.clone();
    }

    let primary_active = graph
        .nodes
        .iter()
        .find(|n| n.kind == ColorNodeKind::Primary)
        .is_some_and(|n| !n.bypassed);

    let mut exposure = if primary_active {
        clamp_finite(base.exposure, -5.0, 5.0, 0.0)
    } else {
        0.0
    };
    let mut contrast = if primary_active {
        clamp_finite(base.contrast, -1.0, 1.0, 0.0)
    } else {
        0.0
    };
    let highlights = if primary_active {
        clamp_finite(base.highlights, -1.0, 1.0, 0.0)
    } else {
        0.0
    };
    let shadows = if primary_active {
        clamp_finite(base.shadows, -1.0, 1.0, 0.0)
    } else {
        0.0
    };
    let mut saturation = if primary_active {
        clamp_finite(base.saturation, -1.0, 1.0, 0.0)
    } else {
        0.0
    };
    let mut temperature = if primary_active {
        clamp_finite(base.temperature, -1.0, 1.0, 0.0)
    } else {
        0.0
    };
    let mut tint = if primary_active {
        clamp_finite(base.tint, -1.0, 1.0, 0.0)
    } else {
        0.0
    };

    for node in &graph.nodes {
        if node.kind != ColorNodeKind::SerialCustom || node.bypassed {
            continue;
        }
        if let Some(ref delta) = node.grade_delta {
            let d = delta.normalized();
            exposure += d.exposure;
            contrast += d.contrast;
            saturation += d.saturation;
            temperature += d.temperature;
            tint += d.tint;
        }
    }

    ClipColorAdjustment {
        exposure: clamp_finite(exposure, -3.0, 3.0, 0.0),
        contrast: clamp_finite(contrast, -1.0, 1.0, 0.0),
        highlights: clamp_finite(highlights, -1.0, 1.0, 0.0),
        shadows: clamp_finite(shadows, -1.0, 1.0, 0.0),
        saturation: clamp_finite(saturation, -1.0, 1.0, 0.0),
        temperature: clamp_finite(temperature, -1.0, 1.0, 0.0),
        tint: clamp_finite(tint, -1.0, 1.0, 0.0),
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct HslQualifierGrade {
    #[serde(default)]
    pub hue_shift_deg: f64,
    #[serde(default)]
    pub saturation: f64,
    #[serde(default)]
    pub exposure: f64,
    #[serde(default)]
    pub temperature: f64,
}

impl HslQualifierGrade {
    pub fn is_active(&self) -> bool {
        clamp_finite(
            self.hue_shift_deg,
            MIN_HSL_GRADE_HUE_SHIFT_DEG,
            MAX_HSL_GRADE_HUE_SHIFT_DEG,
            0.0,
        )
        .abs()
            > 0.01
            || clamp_finite(self.saturation, -1.0, 1.0, 0.0).abs() > 0.001
            || clamp_finite(
                self.exposure,
                MIN_HSL_GRADE_EXPOSURE,
                MAX_HSL_GRADE_EXPOSURE,
                0.0,
            )
            .abs()
                > 0.001
            || clamp_finite(self.temperature, -1.0, 1.0, 0.0).abs() > 0.001
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HslQualifierSpec {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_hsl_hue_center")]
    pub hue_center_deg: f64,
    #[serde(default = "default_hsl_hue_width")]
    pub hue_width_deg: f64,
    #[serde(default = "default_hsl_hue_softness")]
    pub hue_softness_deg: f64,
    #[serde(default = "default_hsl_sat_min")]
    pub sat_min: f64,
    #[serde(default = "default_one_f64")]
    pub sat_max: f64,
    #[serde(default = "default_hsl_sat_softness")]
    pub sat_softness: f64,
    #[serde(default = "default_hsl_lum_min")]
    pub lum_min: f64,
    #[serde(default = "default_hsl_lum_max")]
    pub lum_max: f64,
    #[serde(default = "default_hsl_lum_softness")]
    pub lum_softness: f64,
    #[serde(default)]
    pub invert: bool,
    #[serde(default)]
    pub show_matte_overlay: bool,
    #[serde(default)]
    pub grade: HslQualifierGrade,
}

impl Default for HslQualifierSpec {
    fn default() -> Self {
        Self {
            enabled: false,
            hue_center_deg: default_hsl_hue_center(),
            hue_width_deg: default_hsl_hue_width(),
            hue_softness_deg: default_hsl_hue_softness(),
            sat_min: default_hsl_sat_min(),
            sat_max: 1.0,
            sat_softness: default_hsl_sat_softness(),
            lum_min: default_hsl_lum_min(),
            lum_max: default_hsl_lum_max(),
            lum_softness: default_hsl_lum_softness(),
            invert: false,
            show_matte_overlay: false,
            grade: HslQualifierGrade::default(),
        }
    }
}

impl HslQualifierSpec {
    pub fn is_active(&self, include_preview_overlays: bool) -> bool {
        self.enabled
            && (self.grade.is_active() || (include_preview_overlays && self.show_matte_overlay))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ColorCurvePoint {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct ColorCurvesSpec {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset_id: Option<String>,
    #[serde(default)]
    pub hue_vs_hue: Vec<ColorCurvePoint>,
    #[serde(default)]
    pub hue_vs_sat: Vec<ColorCurvePoint>,
    #[serde(default)]
    pub hue_vs_lum: Vec<ColorCurvePoint>,
    #[serde(default)]
    pub lum_vs_sat: Vec<ColorCurvePoint>,
}

impl ColorCurvesSpec {
    pub fn has_active_effect(&self) -> bool {
        if !self.enabled {
            return false;
        }
        let non_flat = |pts: &[ColorCurvePoint]| {
            pts.iter()
                .any(|p| p.x.is_finite() && p.y.is_finite() && p.y.abs() > 1e-4)
        };
        non_flat(&self.hue_vs_hue)
            || non_flat(&self.hue_vs_sat)
            || non_flat(&self.hue_vs_lum)
            || non_flat(&self.lum_vs_sat)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PowerWindowShape {
    #[default]
    Oval,
    Rectangle,
    Linear,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct PowerWindowGrade {
    #[serde(default)]
    pub exposure: f64,
    #[serde(default)]
    pub contrast: f64,
    #[serde(default)]
    pub saturation: f64,
    #[serde(default)]
    pub temperature: f64,
}

impl PowerWindowGrade {
    pub fn is_active(&self) -> bool {
        clamp_finite(self.exposure, -2.0, 2.0, 0.0).abs() > 0.001
            || clamp_finite(self.contrast, -1.0, 1.0, 0.0).abs() > 0.001
            || clamp_finite(self.saturation, -1.0, 1.0, 0.0).abs() > 0.001
            || clamp_finite(self.temperature, -1.0, 1.0, 0.0).abs() > 0.001
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PowerWindowSpec {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub shape: PowerWindowShape,
    #[serde(default = "default_half")]
    pub center_x: f64,
    #[serde(default = "default_half")]
    pub center_y: f64,
    #[serde(default = "default_pw_radius")]
    pub radius_x: f64,
    #[serde(default = "default_pw_radius")]
    pub radius_y: f64,
    #[serde(default)]
    pub rotation_deg: f64,
    #[serde(default = "default_pw_feather")]
    pub feather: f64,
    #[serde(default)]
    pub invert: bool,
    #[serde(default)]
    pub show_mask_overlay: bool,
    #[serde(default)]
    pub grade: PowerWindowGrade,
}

impl Default for PowerWindowSpec {
    fn default() -> Self {
        Self {
            enabled: false,
            shape: PowerWindowShape::Oval,
            center_x: 0.5,
            center_y: 0.5,
            radius_x: default_pw_radius(),
            radius_y: default_pw_radius(),
            rotation_deg: 0.0,
            feather: default_pw_feather(),
            invert: false,
            show_mask_overlay: false,
            grade: PowerWindowGrade::default(),
        }
    }
}

impl PowerWindowSpec {
    pub fn is_active(&self, include_preview_overlays: bool) -> bool {
        self.enabled
            && (self.grade.is_active() || (include_preview_overlays && self.show_mask_overlay))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClipLutSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_lut_id: Option<String>,
    #[serde(default = "default_one_f64")]
    pub intensity: f64,
    #[serde(default)]
    pub bypassed: bool,
}

impl Default for ClipLutSpec {
    fn default() -> Self {
        Self {
            selected_lut_id: None,
            intensity: 1.0,
            bypassed: false,
        }
    }
}

impl ClipLutSpec {
    pub fn is_active(&self) -> bool {
        !self.bypassed
            && self
                .selected_lut_id
                .as_deref()
                .is_some_and(|id| !id.trim().is_empty())
            && clamp_finite(self.intensity, 0.0, 1.0, 0.0) > 1e-4
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CustomLutEntry {
    pub id: String,
    pub title: String,
    pub cube_text: String,
}

impl CustomLutEntry {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.id.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Custom LUT id must not be empty".to_string(),
            ));
        }
        if self.cube_text.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Custom LUT cube_text must not be empty".to_string(),
            ));
        }
        super::cube_lut::parse_cube_lut(&self.cube_text, &self.id, &self.title)
            .map(|_| ())
            .map_err(TimelineError::InvalidSpec)
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct ClipAdvancedColorSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub film_look: Option<FilmLookSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_graph: Option<ColorNodeGraphSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hsl_qualifier: Option<HslQualifierSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_curves: Option<ColorCurvesSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power_window: Option<PowerWindowSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lut: Option<ClipLutSpec>,
}

impl ClipAdvancedColorSpec {
    /// Returns `true` when any of the 6 advanced color stages alters rendered pixels
    /// during export (`include_preview_overlays = false`).
    pub fn is_active(&self) -> bool {
        self.is_active_for_mode(false)
    }

    pub fn is_active_for_mode(&self, include_preview_overlays: bool) -> bool {
        let summary = self
            .node_graph
            .as_ref()
            .map(ColorNodeGraphSpec::summarize)
            .unwrap_or_default();

        if self
            .node_graph
            .as_ref()
            .is_some_and(ColorNodeGraphSpec::has_active_effect)
        {
            return true;
        }
        if !summary.power_window_bypassed
            && self
                .power_window
                .as_ref()
                .is_some_and(|pw| pw.is_active(include_preview_overlays))
        {
            return true;
        }
        if !summary.hsl_bypassed
            && self
                .hsl_qualifier
                .as_ref()
                .is_some_and(|hsl| hsl.is_active(include_preview_overlays))
        {
            return true;
        }
        if !summary.hsl_bypassed
            && self
                .color_curves
                .as_ref()
                .is_some_and(ColorCurvesSpec::has_active_effect)
        {
            return true;
        }
        if !summary.lut_bypassed && self.lut.as_ref().is_some_and(ClipLutSpec::is_active) {
            return true;
        }
        if !summary.lut_bypassed
            && self
                .film_look
                .as_ref()
                .is_some_and(FilmLookSpec::has_active_effect)
        {
            return true;
        }
        false
    }

    /// Returns `true` when all 6 fields are absent or represent inactive defaults
    /// (safe to prune from `TimelineSequence::clip_advanced_color` if also no overlays/metadata).
    pub fn is_empty(&self) -> bool {
        self.film_look.is_none()
            && self.node_graph.is_none()
            && self.hsl_qualifier.is_none()
            && self.color_curves.is_none()
            && self.power_window.is_none()
            && self.lut.is_none()
    }

    /// Returns `true` if frame-varying film grain is active (requiring per-frame rendering
    /// even on static still images).
    pub fn has_animated_grain(&self) -> bool {
        let lut_bypassed = self
            .node_graph
            .as_ref()
            .is_some_and(|g| g.summarize().lut_bypassed);
        if lut_bypassed {
            return false;
        }
        self.film_look
            .as_ref()
            .is_some_and(|fl| fl.enabled && fl.normalized().grain_amount > 0.002)
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if let Some(ref graph) = self.node_graph {
            if graph.nodes.len() > MAX_COLOR_PIPELINE_NODES {
                return Err(TimelineError::InvalidSpec(format!(
                    "Color node graph cannot exceed {MAX_COLOR_PIPELINE_NODES} nodes"
                )));
            }
        }
        Ok(())
    }
}
