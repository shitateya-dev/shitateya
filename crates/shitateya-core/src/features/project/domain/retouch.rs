use serde::{Deserialize, Serialize};

use super::layer_specs::validate_hex_color;
use super::{CanvasSpec, ProjectError};

pub const MAX_CURVE_CONTROL_POINTS: usize = 256;

fn default_identity_curve() -> Vec<CurveControlPoint> {
    vec![
        CurveControlPoint { x: 0.0, y: 0.0 },
        CurveControlPoint { x: 1.0, y: 1.0 },
    ]
}

fn default_brush_color_hex() -> String {
    "#ffffff".to_string()
}

fn default_brush_radius_px() -> f64 {
    16.0
}

fn default_brush_hardness() -> f64 {
    0.8
}

fn default_brush_opacity() -> f64 {
    1.0
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CurveControlPoint {
    pub x: f64,
    pub y: f64,
}

impl CurveControlPoint {
    pub fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }

    pub fn validate(&self, channel_name: &str) -> Result<(), ProjectError> {
        if !self.x.is_finite() || !(0.0..=1.0).contains(&self.x) {
            return Err(ProjectError::InvalidSpec(format!(
                "Tone curve '{channel_name}' point x must be finite and within [0.0, 1.0]"
            )));
        }
        if !self.y.is_finite() || !(0.0..=1.0).contains(&self.y) {
            return Err(ProjectError::InvalidSpec(format!(
                "Tone curve '{channel_name}' point y must be finite and within [0.0, 1.0]"
            )));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProjectToneCurve {
    #[serde(default = "default_identity_curve")]
    pub rgb: Vec<CurveControlPoint>,
    #[serde(default = "default_identity_curve")]
    pub red: Vec<CurveControlPoint>,
    #[serde(default = "default_identity_curve")]
    pub green: Vec<CurveControlPoint>,
    #[serde(default = "default_identity_curve")]
    pub blue: Vec<CurveControlPoint>,
}

impl Default for ProjectToneCurve {
    fn default() -> Self {
        Self {
            rgb: default_identity_curve(),
            red: default_identity_curve(),
            green: default_identity_curve(),
            blue: default_identity_curve(),
        }
    }
}

impl ProjectToneCurve {
    pub fn is_identity(&self) -> bool {
        is_identity_channel(&self.rgb)
            && is_identity_channel(&self.red)
            && is_identity_channel(&self.green)
            && is_identity_channel(&self.blue)
    }

    pub fn validate(&self) -> Result<(), ProjectError> {
        validate_curve_channel("rgb", &self.rgb)?;
        validate_curve_channel("red", &self.red)?;
        validate_curve_channel("green", &self.green)?;
        validate_curve_channel("blue", &self.blue)?;
        Ok(())
    }
}

fn is_identity_channel(points: &[CurveControlPoint]) -> bool {
    let (Some(first), Some(last)) = (points.first(), points.last()) else {
        return false;
    };
    if first.x.abs() > 1e-6 || (last.x - 1.0).abs() > 1e-6 {
        return false;
    }
    points.iter().all(|pt| (pt.y - pt.x).abs() <= 1e-6)
}

fn validate_curve_channel(
    channel_name: &str,
    points: &[CurveControlPoint],
) -> Result<(), ProjectError> {
    if points.len() < 2 {
        return Err(ProjectError::InvalidSpec(format!(
            "Tone curve '{channel_name}' must contain at least 2 control points"
        )));
    }
    if points.len() > MAX_CURVE_CONTROL_POINTS {
        return Err(ProjectError::InvalidSpec(format!(
            "Tone curve '{channel_name}' exceeds maximum of {MAX_CURVE_CONTROL_POINTS} control points"
        )));
    }
    let mut prev_x: Option<f64> = None;
    for pt in points {
        pt.validate(channel_name)?;
        if let Some(prev) = prev_x {
            if pt.x <= prev {
                return Err(ProjectError::InvalidSpec(format!(
                    "Tone curve '{channel_name}' control points must be strictly ascending in x"
                )));
            }
        }
        prev_x = Some(pt.x);
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct ColorWheelOffset {
    #[serde(default)]
    pub r: f64,
    #[serde(default)]
    pub g: f64,
    #[serde(default)]
    pub b: f64,
    #[serde(default)]
    pub luma: f64,
}

impl ColorWheelOffset {
    pub fn is_neutral(&self) -> bool {
        self.r.abs() <= 1e-6
            && self.g.abs() <= 1e-6
            && self.b.abs() <= 1e-6
            && self.luma.abs() <= 1e-6
    }

    pub fn validate(&self, wheel_name: &str) -> Result<(), ProjectError> {
        let components = [
            ("r", self.r),
            ("g", self.g),
            ("b", self.b),
            ("luma", self.luma),
        ];
        for (axis, value) in components {
            if !value.is_finite() || !(-1.0..=1.0).contains(&value) {
                return Err(ProjectError::InvalidSpec(format!(
                    "Color wheel '{wheel_name}.{axis}' must be finite and within [-1.0, 1.0]"
                )));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct ColorWheelsSpec {
    #[serde(default)]
    pub lift: ColorWheelOffset,
    #[serde(default)]
    pub gamma: ColorWheelOffset,
    #[serde(default)]
    pub gain: ColorWheelOffset,
}

impl ColorWheelsSpec {
    pub fn is_neutral(&self) -> bool {
        self.lift.is_neutral() && self.gamma.is_neutral() && self.gain.is_neutral()
    }

    pub fn validate(&self) -> Result<(), ProjectError> {
        self.lift.validate("lift")?;
        self.gamma.validate("gamma")?;
        self.gain.validate("gain")?;
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BrushStrokeMode {
    #[default]
    Paint,
    MaskHide,
    MaskReveal,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LayerBrushStroke {
    pub id: String,
    #[serde(default)]
    pub mode: BrushStrokeMode,
    #[serde(default = "default_brush_color_hex")]
    pub color_hex: String,
    #[serde(default = "default_brush_radius_px")]
    pub radius_px: f64,
    #[serde(default = "default_brush_hardness")]
    pub hardness: f64,
    #[serde(default = "default_brush_opacity")]
    pub opacity: f64,
    #[serde(default)]
    pub points: Vec<(f64, f64)>,
    /// Optional canvas selection snapshot captured when this stroke was applied so later
    /// `clear_selection` calls never cause painted or masked strokes to spill outside.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selection: Option<CanvasSelection>,
}

impl LayerBrushStroke {
    pub fn validate(&self) -> Result<(), ProjectError> {
        if self.id.trim().is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Brush stroke id must not be empty".to_string(),
            ));
        }
        validate_hex_color("brush_stroke.color_hex", &self.color_hex)?;
        if !self.radius_px.is_finite() || self.radius_px <= 0.0 || self.radius_px > 2048.0 {
            return Err(ProjectError::InvalidSpec(
                "Brush stroke radius_px must be finite and within (0.0, 2048.0]".to_string(),
            ));
        }
        if !self.hardness.is_finite() || !(0.0..=1.0).contains(&self.hardness) {
            return Err(ProjectError::InvalidSpec(
                "Brush stroke hardness must be finite and within [0.0, 1.0]".to_string(),
            ));
        }
        if !self.opacity.is_finite() || !(0.0..=1.0).contains(&self.opacity) {
            return Err(ProjectError::InvalidSpec(
                "Brush stroke opacity must be finite and within [0.0, 1.0]".to_string(),
            ));
        }
        if self.points.is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Brush stroke must contain at least one point".to_string(),
            ));
        }
        for &(x, y) in &self.points {
            if !x.is_finite()
                || !(-32_768.0..=32_768.0).contains(&x)
                || !y.is_finite()
                || !(-32_768.0..=32_768.0).contains(&y)
            {
                return Err(ProjectError::InvalidSpec(
                    "Brush stroke point coordinates must be finite and within [-32768.0, 32768.0]"
                        .to_string(),
                ));
            }
        }
        if let Some(ref sel) = self.selection {
            sel.validate()?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SelectionShape {
    #[default]
    Rectangle,
    Ellipse,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CanvasSelection {
    #[serde(default)]
    pub shape: SelectionShape,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub feather_px: f64,
    #[serde(default)]
    pub inverted: bool,
}

impl CanvasSelection {
    pub fn validate(&self) -> Result<(), ProjectError> {
        if !self.x.is_finite() || self.x < 0.0 || !self.y.is_finite() || self.y < 0.0 {
            return Err(ProjectError::InvalidSpec(
                "Canvas selection x and y must be finite and non-negative".to_string(),
            ));
        }
        if !self.width.is_finite()
            || self.width <= 0.0
            || !self.height.is_finite()
            || self.height <= 0.0
        {
            return Err(ProjectError::InvalidSpec(
                "Canvas selection width and height must be finite and positive".to_string(),
            ));
        }
        if !self.feather_px.is_finite() || !(0.0..=1024.0).contains(&self.feather_px) {
            return Err(ProjectError::InvalidSpec(
                "Canvas selection feather_px must be finite and within [0.0, 1024.0]".to_string(),
            ));
        }
        Ok(())
    }

    pub fn validate_against(&self, canvas: &CanvasSpec) -> Result<(), ProjectError> {
        self.validate()?;
        if self.x + self.width > f64::from(canvas.width)
            || self.y + self.height > f64::from(canvas.height)
        {
            return Err(ProjectError::InvalidSpec(
                "Canvas selection bounds must stay within canvas dimensions".to_string(),
            ));
        }
        Ok(())
    }
}
