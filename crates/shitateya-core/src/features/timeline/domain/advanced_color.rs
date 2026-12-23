use std::collections::BTreeSet;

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
    let out = if !value.is_finite() {
        fallback
    } else {
        value.clamp(min, max)
    };
    if out == 0.0 {
        0.0
    } else {
        out
    }
}

fn has_forbidden_control_chars(value: &str) -> bool {
    value
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{feff}'))
}

fn sanitize_single_line_id(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control() && !matches!(c, '\u{2028}' | '\u{2029}' | '\u{feff}'))
        .collect::<String>()
        .trim()
        .to_string()
}

fn check_finite_range(field: &str, value: f64, min: f64, max: f64) -> Result<(), TimelineError> {
    if !value.is_finite() || value < min || value > max {
        return Err(TimelineError::InvalidSpec(format!(
            "{field} must be a finite number within [{min}, {max}]"
        )));
    }
    Ok(())
}

fn validate_non_empty_id(
    field: &str,
    value: &str,
    forbid_edge_ws: bool,
) -> Result<(), TimelineError> {
    if has_forbidden_control_chars(value) {
        return Err(TimelineError::InvalidSpec(format!(
            "{field} must not contain control or invisible separator characters"
        )));
    }
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(TimelineError::InvalidSpec(format!(
            "{field} must not be empty"
        )));
    }
    if forbid_edge_ws && value != trimmed {
        return Err(TimelineError::InvalidSpec(format!(
            "{field} must not have leading or trailing whitespace"
        )));
    }
    Ok(())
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
            .map(sanitize_single_line_id)
            .filter(|s| !s.is_empty());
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
        if self.topology != ColorNodeTopology::Serial
            || self.active_template_id.as_deref() != Some("standard_4node")
            || self.nodes.len() != 4
        {
            return false;
        }
        let mut has_primary = false;
        let mut has_hsl = false;
        let mut has_window = false;
        let mut has_lut = false;
        for node in &self.nodes {
            if node.bypassed {
                return false;
            }
            match node.kind {
                ColorNodeKind::Primary if !has_primary => has_primary = true,
                ColorNodeKind::HslQualifier if !has_hsl => has_hsl = true,
                ColorNodeKind::PowerWindow if !has_window => has_window = true,
                ColorNodeKind::LutFilm if !has_lut => has_lut = true,
                _ => return false,
            }
        }
        has_primary && has_hsl && has_window && has_lut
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
    let safe_base = ClipColorAdjustment {
        exposure: clamp_finite(base.exposure, -5.0, 5.0, 0.0),
        contrast: clamp_finite(base.contrast, -1.0, 1.0, 0.0),
        highlights: clamp_finite(base.highlights, -1.0, 1.0, 0.0),
        shadows: clamp_finite(base.shadows, -1.0, 1.0, 0.0),
        saturation: clamp_finite(base.saturation, -1.0, 1.0, 0.0),
        temperature: clamp_finite(base.temperature, -1.0, 1.0, 0.0),
        tint: clamp_finite(base.tint, -1.0, 1.0, 0.0),
    };
    let Some(graph) = graph else {
        return safe_base;
    };
    if graph.nodes.is_empty() {
        return safe_base;
    }

    let has_primary = graph.nodes.iter().any(|n| n.kind == ColorNodeKind::Primary);
    let primary_active = has_primary
        && !graph
            .nodes
            .iter()
            .any(|n| n.kind == ColorNodeKind::Primary && n.bypassed);

    let mut exposure = if primary_active {
        safe_base.exposure
    } else {
        0.0
    };
    let mut contrast = if primary_active {
        safe_base.contrast
    } else {
        0.0
    };
    let highlights = if primary_active {
        safe_base.highlights
    } else {
        0.0
    };
    let shadows = if primary_active {
        safe_base.shadows
    } else {
        0.0
    };
    let mut saturation = if primary_active {
        safe_base.saturation
    } else {
        0.0
    };
    let mut temperature = if primary_active {
        safe_base.temperature
    } else {
        0.0
    };
    let mut tint = if primary_active { safe_base.tint } else { 0.0 };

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
                .is_some_and(|id| !sanitize_single_line_id(id).is_empty())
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
        validate_non_empty_id("Custom LUT id", &self.id, true)?;
        if has_forbidden_control_chars(&self.title) {
            return Err(TimelineError::InvalidSpec(
                "Custom LUT title must not contain control or invisible separator characters"
                    .to_string(),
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
        if let Some(ref fl) = self.film_look {
            if let Some(ref pid) = fl.preset_id {
                validate_non_empty_id("film_look.preset_id", pid, false)?;
            }
            check_finite_range(
                "film_look.halation_strength",
                fl.halation_strength,
                0.0,
                1.0,
            )?;
            check_finite_range(
                "film_look.halation_threshold",
                fl.halation_threshold,
                MIN_HALATION_THRESHOLD,
                MAX_HALATION_THRESHOLD,
            )?;
            check_finite_range(
                "film_look.halation_spread",
                fl.halation_spread,
                MIN_HALATION_SPREAD,
                MAX_HALATION_SPREAD,
            )?;
            check_finite_range(
                "film_look.halation_hue_shift",
                fl.halation_hue_shift,
                MIN_HALATION_HUE_SHIFT,
                MAX_HALATION_HUE_SHIFT,
            )?;
            check_finite_range("film_look.bloom_strength", fl.bloom_strength, 0.0, 1.0)?;
            check_finite_range(
                "film_look.bloom_radius",
                fl.bloom_radius,
                MIN_BLOOM_RADIUS,
                MAX_BLOOM_RADIUS,
            )?;
            check_finite_range("film_look.grain_amount", fl.grain_amount, 0.0, 1.0)?;
            check_finite_range("film_look.warmth", fl.warmth, -1.0, 1.0)?;
            check_finite_range(
                "film_look.shadow_fade",
                fl.shadow_fade,
                0.0,
                MAX_SHADOW_FADE,
            )?;
            check_finite_range("film_look.vignette", fl.vignette, 0.0, 1.0)?;
            check_finite_range("film_look.split_tone", fl.split_tone, -1.0, 1.0)?;
        }

        if let Some(ref graph) = self.node_graph {
            if graph.version == 0 {
                return Err(TimelineError::InvalidSpec(
                    "node_graph.version must be >= 1".to_string(),
                ));
            }
            if graph.nodes.len() > MAX_COLOR_PIPELINE_NODES {
                return Err(TimelineError::InvalidSpec(format!(
                    "Color node graph cannot exceed {MAX_COLOR_PIPELINE_NODES} nodes"
                )));
            }
            let mut seen_ids = BTreeSet::new();
            let mut primary_count = 0_usize;
            for node in &graph.nodes {
                validate_non_empty_id("node_graph.nodes[].id", &node.id, true)?;
                if !seen_ids.insert(node.id.as_str()) {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Color node graph contains duplicate node id '{}'",
                        node.id
                    )));
                }
                if node.kind == ColorNodeKind::Primary {
                    primary_count += 1;
                }
                if has_forbidden_control_chars(&node.label) {
                    return Err(TimelineError::InvalidSpec(
                        "node_graph.nodes[].label must not contain control or invisible separator characters"
                            .to_string(),
                    ));
                }
                if let Some(ref role) = node.role_hint {
                    validate_non_empty_id("node_graph.nodes[].role_hint", role, false)?;
                }
                if let Some(ref delta) = node.grade_delta {
                    check_finite_range(
                        "node_graph.grade_delta.exposure",
                        delta.exposure,
                        -2.0,
                        2.0,
                    )?;
                    check_finite_range(
                        "node_graph.grade_delta.contrast",
                        delta.contrast,
                        -1.0,
                        1.0,
                    )?;
                    check_finite_range(
                        "node_graph.grade_delta.saturation",
                        delta.saturation,
                        -1.0,
                        1.0,
                    )?;
                    check_finite_range(
                        "node_graph.grade_delta.temperature",
                        delta.temperature,
                        -1.0,
                        1.0,
                    )?;
                    check_finite_range("node_graph.grade_delta.tint", delta.tint, -1.0, 1.0)?;
                }
            }
            if !graph.nodes.is_empty() && primary_count != 1 {
                return Err(TimelineError::InvalidSpec(format!(
                    "Non-empty color node graph must contain exactly one primary node (found {primary_count})"
                )));
            }
            if let Some(ref tpl) = graph.active_template_id {
                validate_non_empty_id("node_graph.active_template_id", tpl, false)?;
            }
            if let Some(ref sel) = graph.selected_node_id {
                validate_non_empty_id("node_graph.selected_node_id", sel, false)?;
                if !seen_ids.contains(sel.as_str()) {
                    return Err(TimelineError::InvalidSpec(format!(
                        "node_graph.selected_node_id '{sel}' does not match any node id"
                    )));
                }
            }
        }

        if let Some(ref hsl) = self.hsl_qualifier {
            check_finite_range(
                "hsl_qualifier.hue_center_deg",
                hsl.hue_center_deg,
                0.0,
                360.0,
            )?;
            check_finite_range(
                "hsl_qualifier.hue_width_deg",
                hsl.hue_width_deg,
                MIN_HSL_HUE_WIDTH_DEG,
                MAX_HSL_HUE_WIDTH_DEG,
            )?;
            check_finite_range(
                "hsl_qualifier.hue_softness_deg",
                hsl.hue_softness_deg,
                MIN_HSL_HUE_SOFTNESS_DEG,
                MAX_HSL_HUE_SOFTNESS_DEG,
            )?;
            check_finite_range("hsl_qualifier.sat_min", hsl.sat_min, 0.0, 1.0)?;
            check_finite_range("hsl_qualifier.sat_max", hsl.sat_max, 0.0, 1.0)?;
            check_finite_range("hsl_qualifier.sat_softness", hsl.sat_softness, 0.0, 1.0)?;
            check_finite_range("hsl_qualifier.lum_min", hsl.lum_min, 0.0, 1.0)?;
            check_finite_range("hsl_qualifier.lum_max", hsl.lum_max, 0.0, 1.0)?;
            check_finite_range("hsl_qualifier.lum_softness", hsl.lum_softness, 0.0, 1.0)?;
            if hsl.sat_min > hsl.sat_max {
                return Err(TimelineError::InvalidSpec(
                    "hsl_qualifier.sat_min must be <= sat_max".to_string(),
                ));
            }
            if hsl.lum_min > hsl.lum_max {
                return Err(TimelineError::InvalidSpec(
                    "hsl_qualifier.lum_min must be <= lum_max".to_string(),
                ));
            }
            check_finite_range(
                "hsl_qualifier.grade.hue_shift_deg",
                hsl.grade.hue_shift_deg,
                MIN_HSL_GRADE_HUE_SHIFT_DEG,
                MAX_HSL_GRADE_HUE_SHIFT_DEG,
            )?;
            check_finite_range(
                "hsl_qualifier.grade.saturation",
                hsl.grade.saturation,
                -1.0,
                1.0,
            )?;
            check_finite_range(
                "hsl_qualifier.grade.exposure",
                hsl.grade.exposure,
                MIN_HSL_GRADE_EXPOSURE,
                MAX_HSL_GRADE_EXPOSURE,
            )?;
            check_finite_range(
                "hsl_qualifier.grade.temperature",
                hsl.grade.temperature,
                -1.0,
                1.0,
            )?;
        }

        if let Some(ref curves) = self.color_curves {
            if let Some(ref pid) = curves.preset_id {
                validate_non_empty_id("color_curves.preset_id", pid, false)?;
            }
            for (name, pts) in [
                ("color_curves.hue_vs_hue", &curves.hue_vs_hue),
                ("color_curves.hue_vs_sat", &curves.hue_vs_sat),
                ("color_curves.hue_vs_lum", &curves.hue_vs_lum),
                ("color_curves.lum_vs_sat", &curves.lum_vs_sat),
            ] {
                for pt in pts {
                    check_finite_range(&format!("{name}.x"), pt.x, 0.0, 1.0)?;
                    check_finite_range(&format!("{name}.y"), pt.y, -1.0, 1.0)?;
                }
            }
        }

        if let Some(ref pw) = self.power_window {
            check_finite_range("power_window.center_x", pw.center_x, 0.0, 1.0)?;
            check_finite_range("power_window.center_y", pw.center_y, 0.0, 1.0)?;
            check_finite_range(
                "power_window.radius_x",
                pw.radius_x,
                MIN_POWER_WINDOW_RADIUS,
                MAX_POWER_WINDOW_RADIUS,
            )?;
            check_finite_range(
                "power_window.radius_y",
                pw.radius_y,
                MIN_POWER_WINDOW_RADIUS,
                MAX_POWER_WINDOW_RADIUS,
            )?;
            check_finite_range("power_window.rotation_deg", pw.rotation_deg, -180.0, 180.0)?;
            check_finite_range(
                "power_window.feather",
                pw.feather,
                MIN_POWER_WINDOW_FEATHER,
                MAX_POWER_WINDOW_FEATHER,
            )?;
            check_finite_range("power_window.grade.exposure", pw.grade.exposure, -2.0, 2.0)?;
            check_finite_range("power_window.grade.contrast", pw.grade.contrast, -1.0, 1.0)?;
            check_finite_range(
                "power_window.grade.saturation",
                pw.grade.saturation,
                -1.0,
                1.0,
            )?;
            check_finite_range(
                "power_window.grade.temperature",
                pw.grade.temperature,
                -1.0,
                1.0,
            )?;
        }

        if let Some(ref lut) = self.lut {
            if let Some(ref lut_id) = lut.selected_lut_id {
                validate_non_empty_id("lut.selected_lut_id", lut_id, false)?;
            }
            check_finite_range("lut.intensity", lut.intensity, 0.0, 1.0)?;
        }

        Ok(())
    }
}
