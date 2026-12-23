use serde::{Deserialize, Serialize};

use super::ProjectError;

fn default_true() -> bool {
    true
}

fn default_font_family() -> String {
    "Sans".to_string()
}

fn default_font_size() -> f64 {
    48.0
}

fn default_text_color_hex() -> String {
    "#ffffff".to_string()
}

fn default_line_height() -> f64 {
    1.2
}

fn default_unit_scale() -> f64 {
    1.0
}

const MAX_SHAPE_STROKE_WIDTH: f64 = 500.0;
const MAX_MODEL3D_COORD: f64 = 1e15;
const MIN_MODEL3D_CAMERA_DIST: f64 = 1e-5;
const MIN_MODEL3D_LIGHT_DIR_LEN: f64 = 1e-6;

fn contains_disallowed_control_or_format(raw: &str, allow_multiline_ws: bool) -> bool {
    raw.chars().any(|ch| {
        if matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}') {
            return true;
        }
        if allow_multiline_ws && matches!(ch, '\n' | '\r' | '\t') {
            return false;
        }
        ch.is_control()
    })
}

fn is_blank_or_bom_only(raw: &str) -> bool {
    raw.chars().all(|ch| ch.is_whitespace() || ch == '\u{feff}')
}

fn normalize_zero_f64(value: f64) -> f64 {
    if value == 0.0 {
        0.0
    } else {
        value
    }
}

fn normalize_zero_vec3(values: [f64; 3]) -> [f64; 3] {
    [
        normalize_zero_f64(values[0]),
        normalize_zero_f64(values[1]),
        normalize_zero_f64(values[2]),
    ]
}

/// Validates `#RRGGBB` or `#RRGGBBAA` hexadecimal color strings.
pub fn validate_hex_color(field_name: &str, raw: &str) -> Result<(), ProjectError> {
    if contains_disallowed_control_or_format(raw, false) {
        return Err(ProjectError::InvalidSpec(format!(
            "{field_name} must not contain control or invisible format characters"
        )));
    }
    let trimmed = raw.trim_matches(' ');
    let hex = trimmed.strip_prefix('#').ok_or_else(|| {
        ProjectError::InvalidSpec(format!(
            "{field_name} must start with '#' (got '{trimmed}')"
        ))
    })?;
    let valid_len = hex.len() == 6 || hex.len() == 8;
    if !valid_len || !hex.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return Err(ProjectError::InvalidSpec(format!(
            "{field_name} must be #RRGGBB or #RRGGBBAA (got '{trimmed}')"
        )));
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextAlign {
    #[default]
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TextLayerSpec {
    pub text: String,
    #[serde(default = "default_font_family")]
    pub font_family: String,
    #[serde(default = "default_font_size")]
    pub font_size: f64,
    #[serde(default = "default_text_color_hex")]
    pub color_hex: String,
    #[serde(default)]
    pub align: TextAlign,
    #[serde(default = "default_line_height")]
    pub line_height: f64,
    #[serde(default)]
    pub outline_color_hex: Option<String>,
    #[serde(default)]
    pub outline_width: f64,
}

impl Default for TextLayerSpec {
    fn default() -> Self {
        Self {
            text: String::new(),
            font_family: default_font_family(),
            font_size: default_font_size(),
            color_hex: default_text_color_hex(),
            align: TextAlign::Left,
            line_height: default_line_height(),
            outline_color_hex: None,
            outline_width: 0.0,
        }
    }
}

impl TextLayerSpec {
    pub fn validate(&self) -> Result<(), ProjectError> {
        if is_blank_or_bom_only(&self.text) {
            return Err(ProjectError::InvalidSpec(
                "Text layer content must not be empty: specify non-empty 'text' (or use add_text_layer)"
                    .to_string(),
            ));
        }
        if contains_disallowed_control_or_format(&self.text, true) {
            return Err(ProjectError::InvalidSpec(
                "Text layer content must not contain disallowed control or invisible format characters"
                    .to_string(),
            ));
        }
        if is_blank_or_bom_only(&self.font_family) {
            return Err(ProjectError::InvalidSpec(
                "Text layer font_family must not be empty".to_string(),
            ));
        }
        if contains_disallowed_control_or_format(&self.font_family, false) {
            return Err(ProjectError::InvalidSpec(
                "Text layer font_family must not contain control or invisible format characters"
                    .to_string(),
            ));
        }
        if !self.font_size.is_finite() || !(4.0..=1000.0).contains(&self.font_size) {
            return Err(ProjectError::InvalidSpec(
                "Text layer font_size must be finite and within [4.0, 1000.0]".to_string(),
            ));
        }
        validate_hex_color("text_spec.color_hex", &self.color_hex)?;
        if !self.line_height.is_finite() || !(0.5..=5.0).contains(&self.line_height) {
            return Err(ProjectError::InvalidSpec(
                "Text layer line_height must be finite and within [0.5, 5.0]".to_string(),
            ));
        }
        if !self.outline_width.is_finite() || !(0.0..=100.0).contains(&self.outline_width) {
            return Err(ProjectError::InvalidSpec(
                "Text layer outline_width must be finite and within [0.0, 100.0]".to_string(),
            ));
        }
        if let Some(ref outline_hex) = self.outline_color_hex {
            validate_hex_color("text_spec.outline_color_hex", outline_hex)?;
        }
        Ok(())
    }
}

/// Partial in-place update patch for an existing Photo text layer.
/// Only `Some(...)` fields are modified; omitted (`None`) fields retain their current values.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TextLayerPatch {
    pub text: Option<String>,
    pub font_family: Option<String>,
    pub font_size: Option<f64>,
    pub color_hex: Option<String>,
    pub align: Option<TextAlign>,
    pub line_height: Option<f64>,
    /// `None` keeps the current outline color; `Some(None)` clears it; `Some(Some(hex))` replaces it.
    pub outline_color_hex: Option<Option<String>>,
    pub outline_width: Option<f64>,
}

impl TextLayerPatch {
    /// Applies this partial patch onto `current` and validates the resulting [`TextLayerSpec`]
    /// without mutating `current` on failure.
    pub fn apply_to(&self, current: &TextLayerSpec) -> Result<TextLayerSpec, ProjectError> {
        let mut next = current.clone();
        if let Some(ref text) = self.text {
            next.text = text.clone();
        }
        if let Some(ref font_family) = self.font_family {
            next.font_family = font_family.clone();
        }
        if let Some(font_size) = self.font_size {
            next.font_size = normalize_zero_f64(font_size);
        }
        if let Some(ref color_hex) = self.color_hex {
            next.color_hex = color_hex.clone();
        }
        if let Some(align) = self.align {
            next.align = align;
        }
        if let Some(line_height) = self.line_height {
            next.line_height = normalize_zero_f64(line_height);
        }
        if let Some(ref outline_color_hex) = self.outline_color_hex {
            next.outline_color_hex = outline_color_hex.clone();
        }
        if let Some(outline_width) = self.outline_width {
            next.outline_width = normalize_zero_f64(outline_width);
        }
        next.validate()?;
        Ok(next)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShapeKind {
    #[default]
    Rectangle,
    Ellipse,
    RoundedRect,
    Line,
}

/// Default ratio of canvas width/height used when a shape layer omits explicit pixel dimensions.
pub const DEFAULT_SHAPE_BOX_RATIO: f64 = 0.36;

/// Maximum allowed explicit pixel dimension for a shape layer.
pub const MAX_SHAPE_DIMENSION_PX: u32 = 16_384;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShapeLayerSpec {
    #[serde(default)]
    pub kind: ShapeKind,
    #[serde(default)]
    pub fill_hex: Option<String>,
    #[serde(default)]
    pub stroke_hex: Option<String>,
    #[serde(default)]
    pub stroke_width: f64,
    #[serde(default)]
    pub corner_radius: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width_px: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height_px: Option<u32>,
}

impl Default for ShapeLayerSpec {
    fn default() -> Self {
        Self {
            kind: ShapeKind::Rectangle,
            fill_hex: Some("#ffffff".to_string()),
            stroke_hex: None,
            stroke_width: 0.0,
            corner_radius: 0.0,
            width_px: None,
            height_px: None,
        }
    }
}

impl ShapeLayerSpec {
    /// Returns the shape's base width in document pixels before layer scaling.
    pub fn effective_width(&self, canvas_width: u32) -> f64 {
        self.width_px.map_or_else(
            || f64::from(canvas_width) * DEFAULT_SHAPE_BOX_RATIO,
            f64::from,
        )
    }

    /// Returns the shape's base height in document pixels before layer scaling.
    pub fn effective_height(&self, canvas_height: u32) -> f64 {
        if let Some(h) = self.height_px {
            return f64::from(h);
        }
        if self.kind == ShapeKind::Line {
            return if self.stroke_width.is_finite() && self.stroke_width > 0.0 {
                self.stroke_width.min(MAX_SHAPE_STROKE_WIDTH)
            } else {
                2.0
            };
        }
        f64::from(canvas_height) * DEFAULT_SHAPE_BOX_RATIO
    }

    pub fn validate(&self) -> Result<(), ProjectError> {
        if self.fill_hex.is_none() && self.stroke_hex.is_none() {
            return Err(ProjectError::InvalidSpec(
                "Shape layer must specify at least fill_hex or stroke_hex".to_string(),
            ));
        }
        if let Some(ref fill) = self.fill_hex {
            validate_hex_color("shape_spec.fill_hex", fill)?;
        }
        if let Some(ref stroke) = self.stroke_hex {
            validate_hex_color("shape_spec.stroke_hex", stroke)?;
        }
        if !self.stroke_width.is_finite()
            || !(0.0..=MAX_SHAPE_STROKE_WIDTH).contains(&self.stroke_width)
        {
            return Err(ProjectError::InvalidSpec(
                "Shape layer stroke_width must be finite and within [0.0, 500.0]".to_string(),
            ));
        }
        if !self.corner_radius.is_finite() || !(0.0..=4096.0).contains(&self.corner_radius) {
            return Err(ProjectError::InvalidSpec(
                "Shape layer corner_radius must be finite and within [0.0, 4096.0]".to_string(),
            ));
        }
        if let Some(width_px) = self.width_px {
            if width_px == 0 || width_px > MAX_SHAPE_DIMENSION_PX {
                return Err(ProjectError::InvalidSpec(format!(
                    "Shape layer width_px must be within [1, {MAX_SHAPE_DIMENSION_PX}] (got {width_px})"
                )));
            }
        }
        if let Some(height_px) = self.height_px {
            if height_px == 0 || height_px > MAX_SHAPE_DIMENSION_PX {
                return Err(ProjectError::InvalidSpec(format!(
                    "Shape layer height_px must be within [1, {MAX_SHAPE_DIMENSION_PX}] (got {height_px})"
                )));
            }
        }
        Ok(())
    }
}

/// Partial in-place update patch for an existing Photo shape layer.
/// Only `Some(...)` fields are modified; omitted (`None`) fields retain their current values.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ShapeLayerPatch {
    pub kind: Option<ShapeKind>,
    /// `None` keeps the current fill; `Some(None)` clears it; `Some(Some(hex))` replaces it.
    pub fill_hex: Option<Option<String>>,
    /// `None` keeps the current stroke; `Some(None)` clears it; `Some(Some(hex))` replaces it.
    pub stroke_hex: Option<Option<String>>,
    pub stroke_width: Option<f64>,
    pub corner_radius: Option<f64>,
    #[serde(default)]
    pub width_px: Option<u32>,
    #[serde(default)]
    pub height_px: Option<u32>,
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
}

impl ShapeLayerPatch {
    /// Applies this partial patch onto `current` and validates the resulting [`ShapeLayerSpec`]
    /// without mutating `current` on failure.
    pub fn apply_to(&self, current: &ShapeLayerSpec) -> Result<ShapeLayerSpec, ProjectError> {
        let mut next = current.clone();
        if let Some(kind) = self.kind {
            next.kind = kind;
        }
        if let Some(ref fill_hex) = self.fill_hex {
            next.fill_hex = fill_hex.clone();
        }
        if let Some(ref stroke_hex) = self.stroke_hex {
            next.stroke_hex = stroke_hex.clone();
        }
        if let Some(stroke_width) = self.stroke_width {
            next.stroke_width = normalize_zero_f64(stroke_width);
        }
        if let Some(corner_radius) = self.corner_radius {
            next.corner_radius = normalize_zero_f64(corner_radius);
        }
        if let Some(width_px) = self.width_px {
            next.width_px = Some(width_px);
        }
        if let Some(height_px) = self.height_px {
            next.height_px = Some(height_px);
        }
        if let Some(x) = self.x {
            if !x.is_finite() || !(-32_768.0..=32_768.0).contains(&x) {
                return Err(ProjectError::InvalidSpec(format!(
                    "Shape layer x must be finite and within [-32768.0, 32768.0] (got {x})"
                )));
            }
        }
        if let Some(y) = self.y {
            if !y.is_finite() || !(-32_768.0..=32_768.0).contains(&y) {
                return Err(ProjectError::InvalidSpec(format!(
                    "Shape layer y must be finite and within [-32768.0, 32768.0] (got {y})"
                )));
            }
        }
        next.validate()?;
        Ok(next)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LayerTransform {
    #[serde(default)]
    pub offset_x: f64,
    #[serde(default)]
    pub offset_y: f64,
    #[serde(default = "default_unit_scale")]
    pub scale_x: f64,
    #[serde(default = "default_unit_scale")]
    pub scale_y: f64,
    #[serde(default)]
    pub rotation_deg: f64,
    #[serde(default)]
    pub flip_x: bool,
    #[serde(default)]
    pub flip_y: bool,
}

impl Default for LayerTransform {
    fn default() -> Self {
        Self {
            offset_x: 0.0,
            offset_y: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotation_deg: 0.0,
            flip_x: false,
            flip_y: false,
        }
    }
}

impl LayerTransform {
    pub fn is_identity(&self) -> bool {
        self.offset_x.abs() <= 1e-6
            && self.offset_y.abs() <= 1e-6
            && (self.scale_x - 1.0).abs() <= 1e-6
            && (self.scale_y - 1.0).abs() <= 1e-6
            && self.rotation_deg.abs() <= 1e-6
            && !self.flip_x
            && !self.flip_y
    }

    pub fn validate(&self) -> Result<(), ProjectError> {
        if !self.offset_x.is_finite()
            || !(-32_768.0..=32_768.0).contains(&self.offset_x)
            || !self.offset_y.is_finite()
            || !(-32_768.0..=32_768.0).contains(&self.offset_y)
        {
            return Err(ProjectError::InvalidSpec(
                "Layer transform offset_x and offset_y must be finite and within [-32768.0, 32768.0]"
                    .to_string(),
            ));
        }
        if !self.scale_x.is_finite()
            || !(0.01..=100.0).contains(&self.scale_x)
            || !self.scale_y.is_finite()
            || !(0.01..=100.0).contains(&self.scale_y)
        {
            return Err(ProjectError::InvalidSpec(
                "Layer transform scale_x and scale_y must be finite and within [0.01, 100.0]"
                    .to_string(),
            ));
        }
        if !self.rotation_deg.is_finite() || !(-3600.0..=3600.0).contains(&self.rotation_deg) {
            return Err(ProjectError::InvalidSpec(
                "Layer transform rotation_deg must be finite and within [-3600.0, 3600.0]"
                    .to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LayerEffectKind {
    Blur {
        radius: f64,
    },
    DropShadow {
        offset_x: f64,
        offset_y: f64,
        blur_radius: f64,
        color_hex: String,
        opacity: f64,
    },
    Stroke {
        width: f64,
        color_hex: String,
        opacity: f64,
    },
    RoundedMask {
        corner_radius: f64,
    },
}

impl LayerEffectKind {
    pub fn validate(&self) -> Result<(), ProjectError> {
        match self {
            Self::Blur { radius } => {
                if !radius.is_finite() || !(0.0..=256.0).contains(radius) {
                    return Err(ProjectError::InvalidSpec(
                        "Blur effect radius must be finite and within [0.0, 256.0]".to_string(),
                    ));
                }
            }
            Self::DropShadow {
                offset_x,
                offset_y,
                blur_radius,
                color_hex,
                opacity,
            } => {
                if !offset_x.is_finite()
                    || !(-2048.0..=2048.0).contains(offset_x)
                    || !offset_y.is_finite()
                    || !(-2048.0..=2048.0).contains(offset_y)
                {
                    return Err(ProjectError::InvalidSpec(
                        "DropShadow offset_x and offset_y must be finite and within [-2048.0, 2048.0]"
                            .to_string(),
                    ));
                }
                if !blur_radius.is_finite() || !(0.0..=256.0).contains(blur_radius) {
                    return Err(ProjectError::InvalidSpec(
                        "DropShadow blur_radius must be finite and within [0.0, 256.0]".to_string(),
                    ));
                }
                validate_hex_color("drop_shadow.color_hex", color_hex)?;
                if !opacity.is_finite() || !(0.0..=1.0).contains(opacity) {
                    return Err(ProjectError::InvalidSpec(
                        "DropShadow opacity must be finite and within [0.0, 1.0]".to_string(),
                    ));
                }
            }
            Self::Stroke {
                width,
                color_hex,
                opacity,
            } => {
                if !width.is_finite() || !(0.0..=256.0).contains(width) {
                    return Err(ProjectError::InvalidSpec(
                        "Stroke effect width must be finite and within [0.0, 256.0]".to_string(),
                    ));
                }
                validate_hex_color("stroke.color_hex", color_hex)?;
                if !opacity.is_finite() || !(0.0..=1.0).contains(opacity) {
                    return Err(ProjectError::InvalidSpec(
                        "Stroke effect opacity must be finite and within [0.0, 1.0]".to_string(),
                    ));
                }
            }
            Self::RoundedMask { corner_radius } => {
                if !corner_radius.is_finite() || !(0.0..=4096.0).contains(corner_radius) {
                    return Err(ProjectError::InvalidSpec(
                        "RoundedMask corner_radius must be finite and within [0.0, 4096.0]"
                            .to_string(),
                    ));
                }
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LayerEffectEntry {
    pub id: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub effect: LayerEffectKind,
}

impl LayerEffectEntry {
    pub fn validate(&self) -> Result<(), ProjectError> {
        if is_blank_or_bom_only(&self.id) {
            return Err(ProjectError::InvalidSpec(
                "Layer effect id must not be empty".to_string(),
            ));
        }
        if contains_disallowed_control_or_format(&self.id, false) {
            return Err(ProjectError::InvalidSpec(
                "Layer effect id must not contain control or invisible format characters"
                    .to_string(),
            ));
        }
        if self.id != self.id.trim() {
            return Err(ProjectError::InvalidSpec(
                "Layer effect id must not have leading or trailing whitespace".to_string(),
            ));
        }
        self.effect.validate()
    }
}

fn default_model3d_scale() -> [f64; 3] {
    [1.0, 1.0, 1.0]
}

fn default_model3d_camera_position() -> [f64; 3] {
    [0.0, 0.6, 5.0]
}

fn default_model3d_camera_fov_y_deg() -> f64 {
    45.0
}

fn default_model3d_ambient_intensity() -> f64 {
    0.25
}

fn default_model3d_key_light_direction() -> [f64; 3] {
    [-0.35, -0.55, -0.75]
}

fn default_model3d_key_light_intensity() -> f64 {
    1.25
}

fn default_model3d_key_light_color_hex() -> String {
    "#fffaf0".to_string()
}

fn default_model3d_base_color_hex() -> String {
    "#dbe6f5".to_string()
}

fn default_model3d_metallic() -> f64 {
    0.25
}

fn default_model3d_roughness() -> f64 {
    0.35
}

fn default_model3d_supersample() -> u8 {
    1
}

fn default_model3d_environment_intensity() -> f64 {
    0.85
}

fn default_model3d_ground_shadow_opacity() -> f64 {
    0.52
}

fn default_model3d_ground_shadow_softness() -> f64 {
    0.45
}

/// Procedural studio HDRI environment reflection preset for Photo 3D layers.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Model3dLayerEnvironmentPreset {
    #[default]
    None,
    StudioSoftbox,
    WarmSunset,
    CyberNeon,
    NaturalDaylight,
}

impl Model3dLayerEnvironmentPreset {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::StudioSoftbox => "studio_softbox",
            Self::WarmSunset => "warm_sunset",
            Self::CyberNeon => "cyber_neon",
            Self::NaturalDaylight => "natural_daylight",
        }
    }

    pub fn from_str_key(key: &str) -> Option<Self> {
        if contains_disallowed_control_or_format(key, false) {
            return None;
        }
        match key.trim_matches(' ').to_ascii_lowercase().as_str() {
            "none" | "off" => Some(Self::None),
            "studio_softbox" | "softbox" => Some(Self::StudioSoftbox),
            "warm_sunset" | "sunset" => Some(Self::WarmSunset),
            "cyber_neon" | "neon" => Some(Self::CyberNeon),
            "natural_daylight" | "daylight" => Some(Self::NaturalDaylight),
            _ => None,
        }
    }
}

/// Non-destructive 3D model placement, camera, material, and lighting parameters
/// for a Photo `LayerKind::Model3d` layer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Model3dLayerSpec {
    #[serde(default)]
    pub position: [f64; 3],
    #[serde(default)]
    pub rotation_deg: [f64; 3],
    #[serde(default = "default_model3d_scale")]
    pub scale: [f64; 3],
    #[serde(default = "default_model3d_camera_position")]
    pub camera_position: [f64; 3],
    #[serde(default)]
    pub camera_target: [f64; 3],
    #[serde(default = "default_model3d_camera_fov_y_deg")]
    pub camera_fov_y_deg: f64,
    #[serde(default)]
    pub camera_roll_deg: f64,
    #[serde(default = "default_model3d_ambient_intensity")]
    pub ambient_intensity: f64,
    #[serde(default = "default_model3d_key_light_direction")]
    pub key_light_direction: [f64; 3],
    #[serde(default = "default_model3d_key_light_intensity")]
    pub key_light_intensity: f64,
    #[serde(default = "default_model3d_key_light_color_hex")]
    pub key_light_color_hex: String,
    #[serde(default = "default_model3d_base_color_hex")]
    pub base_color_hex: String,
    #[serde(default = "default_model3d_metallic")]
    pub metallic: f64,
    #[serde(default = "default_model3d_roughness")]
    pub roughness: f64,
    #[serde(default = "default_model3d_supersample")]
    pub supersample: u8,
    #[serde(default)]
    pub environment_preset: Model3dLayerEnvironmentPreset,
    #[serde(default = "default_model3d_environment_intensity")]
    pub environment_intensity: f64,
    #[serde(default)]
    pub rim_light_intensity: f64,
    #[serde(default)]
    pub ground_shadow_enabled: bool,
    #[serde(default = "default_model3d_ground_shadow_opacity")]
    pub ground_shadow_opacity: f64,
    #[serde(default = "default_model3d_ground_shadow_softness")]
    pub ground_shadow_softness: f64,
}

impl Default for Model3dLayerSpec {
    fn default() -> Self {
        Self {
            position: [0.0, 0.0, 0.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: default_model3d_scale(),
            camera_position: default_model3d_camera_position(),
            camera_target: [0.0, 0.0, 0.0],
            camera_fov_y_deg: default_model3d_camera_fov_y_deg(),
            camera_roll_deg: 0.0,
            ambient_intensity: default_model3d_ambient_intensity(),
            key_light_direction: default_model3d_key_light_direction(),
            key_light_intensity: default_model3d_key_light_intensity(),
            key_light_color_hex: default_model3d_key_light_color_hex(),
            base_color_hex: default_model3d_base_color_hex(),
            metallic: default_model3d_metallic(),
            roughness: default_model3d_roughness(),
            supersample: default_model3d_supersample(),
            environment_preset: Model3dLayerEnvironmentPreset::None,
            environment_intensity: default_model3d_environment_intensity(),
            rim_light_intensity: 0.0,
            ground_shadow_enabled: false,
            ground_shadow_opacity: default_model3d_ground_shadow_opacity(),
            ground_shadow_softness: default_model3d_ground_shadow_softness(),
        }
    }
}

impl Model3dLayerSpec {
    pub fn validate(&self) -> Result<(), ProjectError> {
        for (label, vec) in [
            ("model3d_spec.position", self.position),
            ("model3d_spec.rotation_deg", self.rotation_deg),
            ("model3d_spec.camera_position", self.camera_position),
            ("model3d_spec.camera_target", self.camera_target),
        ] {
            if !vec
                .iter()
                .all(|v| v.is_finite() && v.abs() <= MAX_MODEL3D_COORD)
            {
                return Err(ProjectError::InvalidSpec(format!(
                    "{label} must contain finite numbers within [-{MAX_MODEL3D_COORD:.0e}, {MAX_MODEL3D_COORD:.0e}]"
                )));
            }
        }
        for (label, vec) in [
            ("model3d_spec.scale", self.scale),
            ("model3d_spec.key_light_direction", self.key_light_direction),
        ] {
            if !vec.iter().all(|v| v.is_finite()) {
                return Err(ProjectError::InvalidSpec(format!(
                    "{label} must contain finite numbers"
                )));
            }
        }
        if self.scale.iter().any(|&s| s <= 0.0 || s > 1_000.0) {
            return Err(ProjectError::InvalidSpec(
                "model3d_spec.scale components must be within (0.0, 1000.0]".to_string(),
            ));
        }
        let dir_len = self.key_light_direction[0]
            .hypot(self.key_light_direction[1])
            .hypot(self.key_light_direction[2]);
        if !dir_len.is_finite()
            || dir_len <= MIN_MODEL3D_LIGHT_DIR_LEN
            || dir_len > MAX_MODEL3D_COORD
        {
            return Err(ProjectError::InvalidSpec(
                "model3d_spec.key_light_direction length must be within (1e-6, 1e15]".to_string(),
            ));
        }
        let dx = self.camera_target[0] - self.camera_position[0];
        let dy = self.camera_target[1] - self.camera_position[1];
        let dz = self.camera_target[2] - self.camera_position[2];
        let cam_dist = dx.hypot(dy).hypot(dz);
        if !cam_dist.is_finite() || cam_dist <= MIN_MODEL3D_CAMERA_DIST {
            return Err(ProjectError::InvalidSpec(
                "model3d_spec camera_position and camera_target must not coincide".to_string(),
            ));
        }
        if !self.camera_fov_y_deg.is_finite() || !(1.0..=175.0).contains(&self.camera_fov_y_deg) {
            return Err(ProjectError::InvalidSpec(format!(
                "model3d_spec.camera_fov_y_deg ({}) must be within [1.0, 175.0]",
                self.camera_fov_y_deg
            )));
        }
        if !self.camera_roll_deg.is_finite() || self.camera_roll_deg.abs() > MAX_MODEL3D_COORD {
            return Err(ProjectError::InvalidSpec(
                "model3d_spec.camera_roll_deg must be finite and within [-1e15, 1e15]".to_string(),
            ));
        }
        if !self.ambient_intensity.is_finite() || !(0.0..=10.0).contains(&self.ambient_intensity) {
            return Err(ProjectError::InvalidSpec(format!(
                "model3d_spec.ambient_intensity ({}) must be within [0.0, 10.0]",
                self.ambient_intensity
            )));
        }
        if !self.key_light_intensity.is_finite()
            || !(0.0..=10.0).contains(&self.key_light_intensity)
        {
            return Err(ProjectError::InvalidSpec(format!(
                "model3d_spec.key_light_intensity ({}) must be within [0.0, 10.0]",
                self.key_light_intensity
            )));
        }
        validate_hex_color(
            "model3d_spec.key_light_color_hex",
            &self.key_light_color_hex,
        )?;
        validate_hex_color("model3d_spec.base_color_hex", &self.base_color_hex)?;
        if !self.metallic.is_finite() || !(0.0..=1.0).contains(&self.metallic) {
            return Err(ProjectError::InvalidSpec(format!(
                "model3d_spec.metallic ({}) must be within [0.0, 1.0]",
                self.metallic
            )));
        }
        if !self.roughness.is_finite() || !(0.0..=1.0).contains(&self.roughness) {
            return Err(ProjectError::InvalidSpec(format!(
                "model3d_spec.roughness ({}) must be within [0.0, 1.0]",
                self.roughness
            )));
        }
        if self.supersample != 1 && self.supersample != 2 {
            return Err(ProjectError::InvalidSpec(format!(
                "model3d_spec.supersample ({}) must be 1 or 2",
                self.supersample
            )));
        }
        if !self.environment_intensity.is_finite()
            || !(0.0..=2.0).contains(&self.environment_intensity)
        {
            return Err(ProjectError::InvalidSpec(format!(
                "model3d_spec.environment_intensity ({}) must be within [0.0, 2.0]",
                self.environment_intensity
            )));
        }
        if !self.rim_light_intensity.is_finite() || !(0.0..=2.0).contains(&self.rim_light_intensity)
        {
            return Err(ProjectError::InvalidSpec(format!(
                "model3d_spec.rim_light_intensity ({}) must be within [0.0, 2.0]",
                self.rim_light_intensity
            )));
        }
        if !self.ground_shadow_opacity.is_finite()
            || !(0.0..=1.0).contains(&self.ground_shadow_opacity)
        {
            return Err(ProjectError::InvalidSpec(format!(
                "model3d_spec.ground_shadow_opacity ({}) must be within [0.0, 1.0]",
                self.ground_shadow_opacity
            )));
        }
        if !self.ground_shadow_softness.is_finite()
            || !(0.0..=1.0).contains(&self.ground_shadow_softness)
        {
            return Err(ProjectError::InvalidSpec(format!(
                "model3d_spec.ground_shadow_softness ({}) must be within [0.0, 1.0]",
                self.ground_shadow_softness
            )));
        }
        Ok(())
    }
}

/// Partial in-place update patch for an existing Photo `LayerKind::Model3d` layer.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Model3dLayerPatch {
    pub position: Option<[f64; 3]>,
    pub rotation_deg: Option<[f64; 3]>,
    pub scale: Option<[f64; 3]>,
    pub camera_position: Option<[f64; 3]>,
    pub camera_target: Option<[f64; 3]>,
    pub camera_fov_y_deg: Option<f64>,
    pub camera_roll_deg: Option<f64>,
    pub ambient_intensity: Option<f64>,
    pub key_light_direction: Option<[f64; 3]>,
    pub key_light_intensity: Option<f64>,
    pub key_light_color_hex: Option<String>,
    pub base_color_hex: Option<String>,
    pub metallic: Option<f64>,
    pub roughness: Option<f64>,
    pub supersample: Option<u8>,
    pub environment_preset: Option<Model3dLayerEnvironmentPreset>,
    pub environment_intensity: Option<f64>,
    pub rim_light_intensity: Option<f64>,
    pub ground_shadow_enabled: Option<bool>,
    pub ground_shadow_opacity: Option<f64>,
    pub ground_shadow_softness: Option<f64>,
}

impl Model3dLayerPatch {
    pub fn apply_to(&self, current: &Model3dLayerSpec) -> Result<Model3dLayerSpec, ProjectError> {
        let mut next = current.clone();
        if let Some(position) = self.position {
            next.position = normalize_zero_vec3(position);
        }
        if let Some(rotation_deg) = self.rotation_deg {
            next.rotation_deg = normalize_zero_vec3(rotation_deg);
        }
        if let Some(scale) = self.scale {
            next.scale = normalize_zero_vec3(scale);
        }
        if let Some(camera_position) = self.camera_position {
            next.camera_position = normalize_zero_vec3(camera_position);
        }
        if let Some(camera_target) = self.camera_target {
            next.camera_target = normalize_zero_vec3(camera_target);
        }
        if let Some(camera_fov_y_deg) = self.camera_fov_y_deg {
            next.camera_fov_y_deg = normalize_zero_f64(camera_fov_y_deg);
        }
        if let Some(camera_roll_deg) = self.camera_roll_deg {
            next.camera_roll_deg = normalize_zero_f64(camera_roll_deg);
        }
        if let Some(ambient_intensity) = self.ambient_intensity {
            next.ambient_intensity = normalize_zero_f64(ambient_intensity);
        }
        if let Some(key_light_direction) = self.key_light_direction {
            next.key_light_direction = normalize_zero_vec3(key_light_direction);
        }
        if let Some(key_light_intensity) = self.key_light_intensity {
            next.key_light_intensity = normalize_zero_f64(key_light_intensity);
        }
        if let Some(ref key_light_color_hex) = self.key_light_color_hex {
            next.key_light_color_hex = key_light_color_hex.clone();
        }
        if let Some(ref base_color_hex) = self.base_color_hex {
            next.base_color_hex = base_color_hex.clone();
        }
        if let Some(metallic) = self.metallic {
            next.metallic = normalize_zero_f64(metallic);
        }
        if let Some(roughness) = self.roughness {
            next.roughness = normalize_zero_f64(roughness);
        }
        if let Some(supersample) = self.supersample {
            next.supersample = supersample;
        }
        if let Some(environment_preset) = self.environment_preset {
            next.environment_preset = environment_preset;
        }
        if let Some(environment_intensity) = self.environment_intensity {
            next.environment_intensity = normalize_zero_f64(environment_intensity);
        }
        if let Some(rim_light_intensity) = self.rim_light_intensity {
            next.rim_light_intensity = normalize_zero_f64(rim_light_intensity);
        }
        if let Some(ground_shadow_enabled) = self.ground_shadow_enabled {
            next.ground_shadow_enabled = ground_shadow_enabled;
        }
        if let Some(ground_shadow_opacity) = self.ground_shadow_opacity {
            next.ground_shadow_opacity = normalize_zero_f64(ground_shadow_opacity);
        }
        if let Some(ground_shadow_softness) = self.ground_shadow_softness {
            next.ground_shadow_softness = normalize_zero_f64(ground_shadow_softness);
        }
        next.validate()?;
        Ok(next)
    }
}
