//! Pure domain specification and keyframe evaluation for 3D model clips on the Timeline.

use serde::{Deserialize, Serialize};

use super::{EasingKind, TimelineError};

const MODEL3D_EXTENSIONS: &[&str] = &["glb", "gltf", "obj", "stl"];
pub const MAX_MODEL3D_COORD_ABS: f64 = 1e15;
pub const MIN_MODEL3D_SCALE: f64 = 1e-6;
pub const MAX_MODEL3D_SCALE: f64 = 1_000.0;
pub const MIN_MODEL3D_LIGHT_DIR_LEN: f64 = 1e-6;
pub const MIN_MODEL3D_CAMERA_DISTANCE: f64 = 1e-5;

fn is_forbidden_model3d_char(ch: char) -> bool {
    ch.is_control()
        || matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}')
        || (ch.is_whitespace() && ch != ' ')
}

fn trim_ascii_space_and_tab(raw: &str) -> &str {
    raw.trim_matches(|ch| ch == ' ' || ch == '\t')
}

#[inline]
fn normalize_zero(value: f64) -> f64 {
    if value == 0.0 {
        0.0
    } else {
        value
    }
}

/// Returns `true` when `path` points to a supported 3D model file (`.glb`, `.gltf`, `.obj`, or `.stl`).
pub fn is_model3d_path(path: &str) -> bool {
    let trimmed = trim_ascii_space_and_tab(path);
    if trimmed.is_empty() || trimmed.chars().any(is_forbidden_model3d_char) {
        return false;
    }
    let file_name = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed);
    let Some((stem, ext)) = file_name.rsplit_once('.') else {
        return false;
    };
    !stem.is_empty() && MODEL3D_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str())
}

fn default_scale() -> [f64; 3] {
    [1.0, 1.0, 1.0]
}

fn default_camera_position() -> [f64; 3] {
    [0.0, 0.6, 5.0]
}

fn default_camera_fov_y_deg() -> f64 {
    45.0
}

fn default_ambient_intensity() -> f64 {
    0.25
}

fn default_key_light_direction() -> [f64; 3] {
    [-0.35, -0.55, -0.75]
}

fn default_key_light_intensity() -> f64 {
    1.25
}

fn default_key_light_color_hex() -> String {
    "#fffaf0".to_string()
}

fn default_base_color_hex() -> String {
    "#dbe6f5".to_string()
}

fn default_metallic() -> f64 {
    0.25
}

fn default_roughness() -> f64 {
    0.35
}

fn default_supersample() -> u8 {
    1
}

fn default_environment_intensity() -> f64 {
    0.85
}

fn default_ground_shadow_opacity() -> f64 {
    0.52
}

fn default_ground_shadow_softness() -> f64 {
    0.45
}

fn default_dof_focus_distance() -> f64 {
    5.0
}

fn default_dof_focus_range() -> f64 {
    1.2
}

fn default_dof_blur_radius() -> f64 {
    4.0
}

fn default_dof_auto_focus_subject() -> bool {
    true
}

/// Procedural studio HDRI environment reflection preset for 3D timeline clips.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Model3dEnvironmentPreset {
    #[default]
    None,
    StudioSoftbox,
    WarmSunset,
    CyberNeon,
    NaturalDaylight,
}

impl Model3dEnvironmentPreset {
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
        let trimmed = trim_ascii_space_and_tab(key);
        if trimmed.is_empty() || trimmed.chars().any(is_forbidden_model3d_char) {
            return None;
        }
        match trimmed.to_ascii_lowercase().as_str() {
            "none" | "off" => Some(Self::None),
            "studio_softbox" | "softbox" => Some(Self::StudioSoftbox),
            "warm_sunset" | "sunset" => Some(Self::WarmSunset),
            "cyber_neon" | "neon" => Some(Self::CyberNeon),
            "natural_daylight" | "daylight" => Some(Self::NaturalDaylight),
            _ => None,
        }
    }
}

/// Timed 3D transform keyframe relative to the clip start (`time_ms`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Model3dTransformKeyframeSpec {
    pub time_ms: u32,
    #[serde(default)]
    pub position: [f64; 3],
    #[serde(default)]
    pub rotation_deg: [f64; 3],
    #[serde(default = "default_scale")]
    pub scale: [f64; 3],
    #[serde(default)]
    pub easing: EasingKind,
}

impl Model3dTransformKeyframeSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        validate_vec3("model3d transform_keyframe.position", self.position)?;
        validate_vec3("model3d transform_keyframe.rotation_deg", self.rotation_deg)?;
        validate_scale_vec3("model3d transform_keyframe.scale", self.scale)?;
        self.easing.validate()?;
        Ok(())
    }
}

/// Timed 3D camera keyframe relative to the clip start (`time_ms`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Model3dCameraKeyframeSpec {
    pub time_ms: u32,
    #[serde(default = "default_camera_position")]
    pub position: [f64; 3],
    #[serde(default)]
    pub target: [f64; 3],
    #[serde(default = "default_camera_fov_y_deg")]
    pub fov_y_deg: f64,
    #[serde(default)]
    pub roll_deg: f64,
    #[serde(default)]
    pub easing: EasingKind,
    /// When `true`, holds this camera pose until the next keyframe's timestamp for instant cut transitions.
    #[serde(default)]
    pub hold: bool,
}

impl Model3dCameraKeyframeSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        validate_vec3("model3d camera_keyframe.position", self.position)?;
        validate_vec3("model3d camera_keyframe.target", self.target)?;
        validate_camera_distance(self.position, self.target)?;
        if !self.fov_y_deg.is_finite() || !(1.0..=175.0).contains(&self.fov_y_deg) {
            return Err(TimelineError::InvalidSpec(format!(
                "model3d camera_keyframe.fov_y_deg ({}) must be within [1.0, 175.0]",
                self.fov_y_deg
            )));
        }
        validate_angle_scalar("model3d camera_keyframe.roll_deg", self.roll_deg)?;
        self.easing.validate()?;
        Ok(())
    }
}

/// Evaluated 3D object transform at a single clip-local timestamp.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EvaluatedModel3dTransform {
    pub position: [f64; 3],
    pub rotation_deg: [f64; 3],
    pub scale: [f64; 3],
}

/// Evaluated 3D camera state at a single clip-local timestamp.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EvaluatedModel3dCamera {
    pub position: [f64; 3],
    pub target: [f64; 3],
    pub fov_y_deg: f64,
    pub roll_deg: f64,
}

/// Non-destructive 3D model clip specification attached to a Timeline video/overlay clip.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Model3dClipSpec {
    #[serde(default)]
    pub position: [f64; 3],
    #[serde(default)]
    pub rotation_deg: [f64; 3],
    #[serde(default = "default_scale")]
    pub scale: [f64; 3],
    #[serde(default = "default_camera_position")]
    pub camera_position: [f64; 3],
    #[serde(default)]
    pub camera_target: [f64; 3],
    #[serde(default = "default_camera_fov_y_deg")]
    pub camera_fov_y_deg: f64,
    #[serde(default)]
    pub camera_roll_deg: f64,
    #[serde(default = "default_ambient_intensity")]
    pub ambient_intensity: f64,
    #[serde(default = "default_key_light_direction")]
    pub key_light_direction: [f64; 3],
    #[serde(default = "default_key_light_intensity")]
    pub key_light_intensity: f64,
    #[serde(default = "default_key_light_color_hex")]
    pub key_light_color_hex: String,
    #[serde(default = "default_base_color_hex")]
    pub base_color_hex: String,
    #[serde(default = "default_metallic")]
    pub metallic: f64,
    #[serde(default = "default_roughness")]
    pub roughness: f64,
    #[serde(default = "default_supersample")]
    pub supersample: u8,
    #[serde(default)]
    pub environment_preset: Model3dEnvironmentPreset,
    #[serde(default = "default_environment_intensity")]
    pub environment_intensity: f64,
    #[serde(default)]
    pub rim_light_intensity: f64,
    #[serde(default)]
    pub ground_shadow_enabled: bool,
    #[serde(default = "default_ground_shadow_opacity")]
    pub ground_shadow_opacity: f64,
    #[serde(default = "default_ground_shadow_softness")]
    pub ground_shadow_softness: f64,
    #[serde(default)]
    pub dof_enabled: bool,
    #[serde(default = "default_dof_focus_distance")]
    pub dof_focus_distance: f64,
    #[serde(default = "default_dof_focus_range")]
    pub dof_focus_range: f64,
    #[serde(default = "default_dof_blur_radius")]
    pub dof_blur_radius: f64,
    #[serde(default = "default_dof_auto_focus_subject")]
    pub dof_auto_focus_subject: bool,
    #[serde(default)]
    pub transform_keyframes: Vec<Model3dTransformKeyframeSpec>,
    #[serde(default)]
    pub camera_keyframes: Vec<Model3dCameraKeyframeSpec>,
}

impl Default for Model3dClipSpec {
    fn default() -> Self {
        Self {
            position: [0.0, 0.0, 0.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: default_scale(),
            camera_position: default_camera_position(),
            camera_target: [0.0, 0.0, 0.0],
            camera_fov_y_deg: default_camera_fov_y_deg(),
            camera_roll_deg: 0.0,
            ambient_intensity: default_ambient_intensity(),
            key_light_direction: default_key_light_direction(),
            key_light_intensity: default_key_light_intensity(),
            key_light_color_hex: default_key_light_color_hex(),
            base_color_hex: default_base_color_hex(),
            metallic: default_metallic(),
            roughness: default_roughness(),
            supersample: default_supersample(),
            environment_preset: Model3dEnvironmentPreset::None,
            environment_intensity: default_environment_intensity(),
            rim_light_intensity: 0.0,
            ground_shadow_enabled: false,
            ground_shadow_opacity: default_ground_shadow_opacity(),
            ground_shadow_softness: default_ground_shadow_softness(),
            dof_enabled: false,
            dof_focus_distance: default_dof_focus_distance(),
            dof_focus_range: default_dof_focus_range(),
            dof_blur_radius: default_dof_blur_radius(),
            dof_auto_focus_subject: default_dof_auto_focus_subject(),
            transform_keyframes: Vec::new(),
            camera_keyframes: Vec::new(),
        }
    }
}

impl Model3dClipSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        validate_vec3("model3d.position", self.position)?;
        validate_vec3("model3d.rotation_deg", self.rotation_deg)?;
        validate_scale_vec3("model3d.scale", self.scale)?;
        validate_vec3("model3d.camera_position", self.camera_position)?;
        validate_vec3("model3d.camera_target", self.camera_target)?;
        validate_camera_distance(self.camera_position, self.camera_target)?;
        if !self.camera_fov_y_deg.is_finite() || !(1.0..=175.0).contains(&self.camera_fov_y_deg) {
            return Err(TimelineError::InvalidSpec(format!(
                "model3d.camera_fov_y_deg ({}) must be within [1.0, 175.0]",
                self.camera_fov_y_deg
            )));
        }
        validate_angle_scalar("model3d.camera_roll_deg", self.camera_roll_deg)?;
        if !self.ambient_intensity.is_finite() || !(0.0..=10.0).contains(&self.ambient_intensity) {
            return Err(TimelineError::InvalidSpec(format!(
                "model3d.ambient_intensity ({}) must be within [0.0, 10.0]",
                self.ambient_intensity
            )));
        }
        validate_light_direction("model3d.key_light_direction", self.key_light_direction)?;
        if !self.key_light_intensity.is_finite()
            || !(0.0..=10.0).contains(&self.key_light_intensity)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "model3d.key_light_intensity ({}) must be within [0.0, 10.0]",
                self.key_light_intensity
            )));
        }
        validate_hex_color("model3d.key_light_color_hex", &self.key_light_color_hex)?;
        validate_hex_color("model3d.base_color_hex", &self.base_color_hex)?;
        if !self.metallic.is_finite() || !(0.0..=1.0).contains(&self.metallic) {
            return Err(TimelineError::InvalidSpec(format!(
                "model3d.metallic ({}) must be within [0.0, 1.0]",
                self.metallic
            )));
        }
        if !self.roughness.is_finite() || !(0.0..=1.0).contains(&self.roughness) {
            return Err(TimelineError::InvalidSpec(format!(
                "model3d.roughness ({}) must be within [0.0, 1.0]",
                self.roughness
            )));
        }
        if self.supersample != 1 && self.supersample != 2 {
            return Err(TimelineError::InvalidSpec(format!(
                "model3d.supersample ({}) must be 1 or 2",
                self.supersample
            )));
        }
        if !self.environment_intensity.is_finite()
            || !(0.0..=2.0).contains(&self.environment_intensity)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "model3d.environment_intensity ({}) must be within [0.0, 2.0]",
                self.environment_intensity
            )));
        }
        if !self.rim_light_intensity.is_finite() || !(0.0..=2.0).contains(&self.rim_light_intensity)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "model3d.rim_light_intensity ({}) must be within [0.0, 2.0]",
                self.rim_light_intensity
            )));
        }
        if !self.ground_shadow_opacity.is_finite()
            || !(0.0..=1.0).contains(&self.ground_shadow_opacity)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "model3d.ground_shadow_opacity ({}) must be within [0.0, 1.0]",
                self.ground_shadow_opacity
            )));
        }
        if !self.ground_shadow_softness.is_finite()
            || !(0.0..=1.0).contains(&self.ground_shadow_softness)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "model3d.ground_shadow_softness ({}) must be within [0.0, 1.0]",
                self.ground_shadow_softness
            )));
        }
        if !self.dof_focus_distance.is_finite() || !(0.1..=500.0).contains(&self.dof_focus_distance)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "model3d.dof_focus_distance ({}) must be within [0.1, 500.0]",
                self.dof_focus_distance
            )));
        }
        if !self.dof_focus_range.is_finite() || !(0.05..=200.0).contains(&self.dof_focus_range) {
            return Err(TimelineError::InvalidSpec(format!(
                "model3d.dof_focus_range ({}) must be within [0.05, 200.0]",
                self.dof_focus_range
            )));
        }
        if !self.dof_blur_radius.is_finite() || !(0.0..=24.0).contains(&self.dof_blur_radius) {
            return Err(TimelineError::InvalidSpec(format!(
                "model3d.dof_blur_radius ({}) must be within [0.0, 24.0]",
                self.dof_blur_radius
            )));
        }
        for kf in &self.transform_keyframes {
            kf.validate()?;
        }
        for kf in &self.camera_keyframes {
            kf.validate()?;
        }
        Ok(())
    }

    /// Evaluates the 3D object transform at `local_time_ms` (relative to clip start).
    pub fn evaluate_transform_at_ms(&self, local_time_ms: f64) -> EvaluatedModel3dTransform {
        let zero = [0.0, 0.0, 0.0];
        let one = default_scale();
        if self.transform_keyframes.is_empty() {
            return EvaluatedModel3dTransform {
                position: sanitize_vec3(self.position, zero),
                rotation_deg: sanitize_vec3(self.rotation_deg, zero),
                scale: sanitize_vec3(self.scale, one),
            };
        }

        let mut sorted: Vec<&Model3dTransformKeyframeSpec> =
            self.transform_keyframes.iter().collect();
        sorted.sort_by_key(|kf| kf.time_ms);

        let t = local_time_ms.max(0.0);
        if t <= f64::from(sorted[0].time_ms) {
            return EvaluatedModel3dTransform {
                position: sanitize_vec3(sorted[0].position, zero),
                rotation_deg: sanitize_vec3(sorted[0].rotation_deg, zero),
                scale: sanitize_vec3(sorted[0].scale, one),
            };
        }
        let last = sorted[sorted.len() - 1];
        if t >= f64::from(last.time_ms) {
            return EvaluatedModel3dTransform {
                position: sanitize_vec3(last.position, zero),
                rotation_deg: sanitize_vec3(last.rotation_deg, zero),
                scale: sanitize_vec3(last.scale, one),
            };
        }

        for pair in sorted.windows(2) {
            let a = pair[0];
            let b = pair[1];
            let ta = f64::from(a.time_ms);
            let tb = f64::from(b.time_ms);
            if t >= ta && t <= tb {
                let span = tb - ta;
                if span <= 1e-9 {
                    return EvaluatedModel3dTransform {
                        position: sanitize_vec3(b.position, zero),
                        rotation_deg: sanitize_vec3(b.rotation_deg, zero),
                        scale: sanitize_vec3(b.scale, one),
                    };
                }
                let u = (t - ta) / span;
                let easing = resolve_segment_easing(a.easing, b.easing);
                let eased = easing.apply(u);
                return EvaluatedModel3dTransform {
                    position: lerp_vec3(a.position, b.position, eased, zero),
                    rotation_deg: lerp_vec3(a.rotation_deg, b.rotation_deg, eased, zero),
                    scale: lerp_vec3(a.scale, b.scale, eased, one),
                };
            }
        }

        EvaluatedModel3dTransform {
            position: sanitize_vec3(last.position, zero),
            rotation_deg: sanitize_vec3(last.rotation_deg, zero),
            scale: sanitize_vec3(last.scale, one),
        }
    }

    /// Evaluates the 3D camera at `local_time_ms` (relative to clip start).
    pub fn evaluate_camera_at_ms(&self, local_time_ms: f64) -> EvaluatedModel3dCamera {
        let default_pos = default_camera_position();
        let zero = [0.0, 0.0, 0.0];
        let default_fov = default_camera_fov_y_deg();
        if self.camera_keyframes.is_empty() {
            return EvaluatedModel3dCamera {
                position: sanitize_vec3(self.camera_position, default_pos),
                target: sanitize_vec3(self.camera_target, zero),
                fov_y_deg: finite_or(self.camera_fov_y_deg, default_fov),
                roll_deg: finite_or(self.camera_roll_deg, 0.0),
            };
        }

        let mut sorted: Vec<&Model3dCameraKeyframeSpec> = self.camera_keyframes.iter().collect();
        sorted.sort_by_key(|kf| kf.time_ms);

        let t = local_time_ms.max(0.0);
        if t <= f64::from(sorted[0].time_ms) {
            return EvaluatedModel3dCamera {
                position: sanitize_vec3(sorted[0].position, default_pos),
                target: sanitize_vec3(sorted[0].target, zero),
                fov_y_deg: finite_or(sorted[0].fov_y_deg, default_fov),
                roll_deg: finite_or(sorted[0].roll_deg, 0.0),
            };
        }
        let last = sorted[sorted.len() - 1];
        if t >= f64::from(last.time_ms) {
            return EvaluatedModel3dCamera {
                position: sanitize_vec3(last.position, default_pos),
                target: sanitize_vec3(last.target, zero),
                fov_y_deg: finite_or(last.fov_y_deg, default_fov),
                roll_deg: finite_or(last.roll_deg, 0.0),
            };
        }

        for pair in sorted.windows(2) {
            let a = pair[0];
            let b = pair[1];
            let ta = f64::from(a.time_ms);
            let tb = f64::from(b.time_ms);
            if t >= ta && t < tb {
                let span = tb - ta;
                if span <= 1e-9 {
                    return EvaluatedModel3dCamera {
                        position: sanitize_vec3(b.position, default_pos),
                        target: sanitize_vec3(b.target, zero),
                        fov_y_deg: finite_or(b.fov_y_deg, default_fov),
                        roll_deg: finite_or(b.roll_deg, 0.0),
                    };
                }
                if a.hold {
                    return EvaluatedModel3dCamera {
                        position: sanitize_vec3(a.position, default_pos),
                        target: sanitize_vec3(a.target, zero),
                        fov_y_deg: finite_or(a.fov_y_deg, default_fov),
                        roll_deg: finite_or(a.roll_deg, 0.0),
                    };
                }
                let u = (t - ta) / span;
                let easing = resolve_segment_easing(a.easing, b.easing);
                let eased = easing.apply(u);
                return EvaluatedModel3dCamera {
                    position: lerp_vec3(a.position, b.position, eased, default_pos),
                    target: lerp_vec3(a.target, b.target, eased, zero),
                    fov_y_deg: safe_lerp(a.fov_y_deg, b.fov_y_deg, eased, default_fov),
                    roll_deg: safe_lerp(a.roll_deg, b.roll_deg, eased, 0.0),
                };
            }
        }

        EvaluatedModel3dCamera {
            position: sanitize_vec3(last.position, default_pos),
            target: sanitize_vec3(last.target, zero),
            fov_y_deg: finite_or(last.fov_y_deg, default_fov),
            roll_deg: finite_or(last.roll_deg, 0.0),
        }
    }

    /// Resolves the effective camera-space Depth-of-Field focus distance for `camera`.
    /// When `dof_auto_focus_subject` is enabled, uses the distance from `camera.position` to
    /// `camera.target`; otherwise returns `dof_focus_distance` clamped to `[0.1, 500.0]`.
    pub fn resolve_dof_focus_distance(&self, camera: &EvaluatedModel3dCamera) -> f64 {
        let fallback = if self.dof_focus_distance.is_finite() {
            self.dof_focus_distance.clamp(0.1, 500.0)
        } else {
            default_dof_focus_distance()
        };
        if self.dof_auto_focus_subject {
            if !camera.position.iter().all(|v| v.is_finite())
                || !camera.target.iter().all(|v| v.is_finite())
            {
                return fallback;
            }
            let dx = camera.target[0] - camera.position[0];
            let dy = camera.target[1] - camera.position[1];
            let dz = camera.target[2] - camera.position[2];
            let raw = (dx * dx + dy * dy + dz * dz).sqrt();
            if raw.is_finite() {
                raw.clamp(0.1, 500.0)
            } else if dx.is_finite() && dy.is_finite() && dz.is_finite() {
                dx.hypot(dy).hypot(dz).clamp(0.1, 500.0)
            } else {
                500.0
            }
        } else {
            fallback
        }
    }

    /// Splits the keyframe tracks when a clip is cut at `left_duration_ms`,
    /// preserving interpolated boundary poses, active easing/hold state, and
    /// clamped poses when splitting before the first or after the last keyframe.
    pub fn split_at(&self, left_duration_ms: u32) -> (Self, Self) {
        let mut left = self.clone();
        let mut right = self.clone();
        let (lt, rt) = self.split_transform_keyframes(left_duration_ms);
        let (lc, rc) = self.split_camera_keyframes(left_duration_ms);
        left.transform_keyframes = lt;
        right.transform_keyframes = rt;
        left.camera_keyframes = lc;
        right.camera_keyframes = rc;
        (left, right)
    }

    fn split_transform_keyframes(
        &self,
        left_duration_ms: u32,
    ) -> (
        Vec<Model3dTransformKeyframeSpec>,
        Vec<Model3dTransformKeyframeSpec>,
    ) {
        if self.transform_keyframes.is_empty() {
            return (Vec::new(), Vec::new());
        }

        let mut sorted = self.transform_keyframes.clone();
        sorted.sort_by_key(|kf| kf.time_ms);

        let mut left: Vec<Model3dTransformKeyframeSpec> = sorted
            .iter()
            .filter(|kf| kf.time_ms <= left_duration_ms)
            .cloned()
            .collect();
        let mut right: Vec<Model3dTransformKeyframeSpec> = sorted
            .iter()
            .filter(|kf| kf.time_ms >= left_duration_ms)
            .map(|kf| {
                let mut shifted = kf.clone();
                shifted.time_ms = shifted.time_ms.saturating_sub(left_duration_ms);
                shifted
            })
            .collect();

        if sorted.iter().any(|kf| kf.time_ms == left_duration_ms) {
            return (left, right);
        }

        if left.is_empty() {
            let first = &sorted[0];
            left.push(Model3dTransformKeyframeSpec {
                time_ms: left_duration_ms,
                position: first.position,
                rotation_deg: first.rotation_deg,
                scale: first.scale,
                easing: EasingKind::Linear,
            });
        } else if right.is_empty() {
            let last = sorted.last().expect("sorted non-empty");
            right.insert(
                0,
                Model3dTransformKeyframeSpec {
                    time_ms: 0,
                    position: last.position,
                    rotation_deg: last.rotation_deg,
                    scale: last.scale,
                    easing: EasingKind::Linear,
                },
            );
        } else {
            let a = left.last().expect("left non-empty");
            let b = sorted
                .iter()
                .find(|kf| kf.time_ms > left_duration_ms)
                .expect("straddling next transform keyframe");
            let active_easing = resolve_segment_easing(a.easing, b.easing);
            let eval = self.evaluate_transform_at_ms(f64::from(left_duration_ms));
            left.push(Model3dTransformKeyframeSpec {
                time_ms: left_duration_ms,
                position: eval.position,
                rotation_deg: eval.rotation_deg,
                scale: eval.scale,
                easing: active_easing,
            });
            right.insert(
                0,
                Model3dTransformKeyframeSpec {
                    time_ms: 0,
                    position: eval.position,
                    rotation_deg: eval.rotation_deg,
                    scale: eval.scale,
                    easing: active_easing,
                },
            );
        }

        (left, right)
    }

    fn split_camera_keyframes(
        &self,
        left_duration_ms: u32,
    ) -> (
        Vec<Model3dCameraKeyframeSpec>,
        Vec<Model3dCameraKeyframeSpec>,
    ) {
        if self.camera_keyframes.is_empty() {
            return (Vec::new(), Vec::new());
        }

        let mut sorted = self.camera_keyframes.clone();
        sorted.sort_by_key(|kf| kf.time_ms);

        let mut left: Vec<Model3dCameraKeyframeSpec> = sorted
            .iter()
            .filter(|kf| kf.time_ms <= left_duration_ms)
            .cloned()
            .collect();
        let mut right: Vec<Model3dCameraKeyframeSpec> = sorted
            .iter()
            .filter(|kf| kf.time_ms >= left_duration_ms)
            .map(|kf| {
                let mut shifted = kf.clone();
                shifted.time_ms = shifted.time_ms.saturating_sub(left_duration_ms);
                shifted
            })
            .collect();

        if sorted.iter().any(|kf| kf.time_ms == left_duration_ms) {
            return (left, right);
        }

        if left.is_empty() {
            let first = &sorted[0];
            left.push(Model3dCameraKeyframeSpec {
                time_ms: left_duration_ms,
                position: first.position,
                target: first.target,
                fov_y_deg: first.fov_y_deg,
                roll_deg: first.roll_deg,
                easing: EasingKind::Linear,
                hold: false,
            });
        } else if right.is_empty() {
            let last = sorted.last().expect("sorted non-empty");
            right.insert(
                0,
                Model3dCameraKeyframeSpec {
                    time_ms: 0,
                    position: last.position,
                    target: last.target,
                    fov_y_deg: last.fov_y_deg,
                    roll_deg: last.roll_deg,
                    easing: EasingKind::Linear,
                    hold: false,
                },
            );
        } else {
            let a = left.last().expect("left non-empty");
            let a_hold = a.hold;
            let a_easing = a.easing;
            let b = sorted
                .iter()
                .find(|kf| kf.time_ms > left_duration_ms)
                .expect("straddling next camera keyframe");
            let boundary_easing = if a_hold {
                a_easing
            } else {
                resolve_segment_easing(a_easing, b.easing)
            };
            let eval = self.evaluate_camera_at_ms(f64::from(left_duration_ms));
            left.push(Model3dCameraKeyframeSpec {
                time_ms: left_duration_ms,
                position: eval.position,
                target: eval.target,
                fov_y_deg: eval.fov_y_deg,
                roll_deg: eval.roll_deg,
                easing: boundary_easing,
                hold: a_hold,
            });
            right.insert(
                0,
                Model3dCameraKeyframeSpec {
                    time_ms: 0,
                    position: eval.position,
                    target: eval.target,
                    fov_y_deg: eval.fov_y_deg,
                    roll_deg: eval.roll_deg,
                    easing: boundary_easing,
                    hold: a_hold,
                },
            );
        }

        (left, right)
    }
}

/// Partial in-place update patch for a 3D timeline clip's animation, camera, and lighting.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Model3dClipMotionPatch {
    pub position: Option<[f64; 3]>,
    pub rotation_deg: Option<[f64; 3]>,
    pub scale: Option<[f64; 3]>,
    pub rotation_start_deg: Option<[f64; 3]>,
    pub rotation_end_deg: Option<[f64; 3]>,
    pub yaw_start_deg: Option<f64>,
    pub yaw_end_deg: Option<f64>,
    /// Adds incremental yaw degrees to the final keyframe (e.g., `+360.0` for "one more full turn").
    pub add_yaw_deg: Option<f64>,
    /// When `true`, snaps the final keyframe rotation to face front (`[0, nearest_360_multiple, 0]`).
    pub stop_facing_front: Option<bool>,
    pub scale_start: Option<[f64; 3]>,
    pub scale_end: Option<[f64; 3]>,
    pub camera_position: Option<[f64; 3]>,
    pub camera_end_position: Option<[f64; 3]>,
    pub camera_target: Option<[f64; 3]>,
    pub camera_end_target: Option<[f64; 3]>,
    pub camera_fov_y_deg: Option<f64>,
    pub camera_end_fov_y_deg: Option<f64>,
    pub camera_roll_deg: Option<f64>,
    pub easing: Option<EasingKind>,
    pub ambient_intensity: Option<f64>,
    pub key_light_direction: Option<[f64; 3]>,
    pub key_light_intensity: Option<f64>,
    pub key_light_color_hex: Option<String>,
    pub base_color_hex: Option<String>,
    pub metallic: Option<f64>,
    pub roughness: Option<f64>,
    pub supersample: Option<u8>,
    pub environment_preset: Option<Model3dEnvironmentPreset>,
    pub environment_intensity: Option<f64>,
    pub rim_light_intensity: Option<f64>,
    pub ground_shadow_enabled: Option<bool>,
    pub ground_shadow_opacity: Option<f64>,
    pub ground_shadow_softness: Option<f64>,
    pub dof_enabled: Option<bool>,
    pub dof_focus_distance: Option<f64>,
    pub dof_focus_range: Option<f64>,
    pub dof_blur_radius: Option<f64>,
    pub dof_auto_focus_subject: Option<bool>,
    pub transform_keyframes: Option<Vec<Model3dTransformKeyframeSpec>>,
    pub camera_keyframes: Option<Vec<Model3dCameraKeyframeSpec>>,
}

impl Model3dClipMotionPatch {
    pub fn apply_to(
        &self,
        current: &Model3dClipSpec,
        clip_duration_ms: u32,
    ) -> Result<Model3dClipSpec, TimelineError> {
        let mut next = current.clone();
        if let Some(position) = self.position {
            next.position = position;
        }
        if let Some(rotation_deg) = self.rotation_deg {
            next.rotation_deg = rotation_deg;
        }
        if let Some(scale) = self.scale {
            next.scale = scale;
        }
        if let Some(camera_position) = self.camera_position {
            next.camera_position = camera_position;
        }
        if let Some(camera_target) = self.camera_target {
            next.camera_target = camera_target;
        }
        if let Some(camera_fov_y_deg) = self.camera_fov_y_deg {
            next.camera_fov_y_deg = camera_fov_y_deg;
        }
        if let Some(camera_roll_deg) = self.camera_roll_deg {
            next.camera_roll_deg = camera_roll_deg;
        }
        if let Some(ambient_intensity) = self.ambient_intensity {
            next.ambient_intensity = ambient_intensity;
        }
        if let Some(key_light_direction) = self.key_light_direction {
            next.key_light_direction = key_light_direction;
        }
        if let Some(key_light_intensity) = self.key_light_intensity {
            next.key_light_intensity = key_light_intensity;
        }
        if let Some(ref key_light_color_hex) = self.key_light_color_hex {
            next.key_light_color_hex = key_light_color_hex.clone();
        }
        if let Some(ref base_color_hex) = self.base_color_hex {
            next.base_color_hex = base_color_hex.clone();
        }
        if let Some(metallic) = self.metallic {
            next.metallic = metallic;
        }
        if let Some(roughness) = self.roughness {
            next.roughness = roughness;
        }
        if let Some(supersample) = self.supersample {
            next.supersample = supersample;
        }
        if let Some(environment_preset) = self.environment_preset {
            next.environment_preset = environment_preset;
        }
        if let Some(environment_intensity) = self.environment_intensity {
            next.environment_intensity = environment_intensity;
        }
        if let Some(rim_light_intensity) = self.rim_light_intensity {
            next.rim_light_intensity = rim_light_intensity;
        }
        if let Some(ground_shadow_enabled) = self.ground_shadow_enabled {
            next.ground_shadow_enabled = ground_shadow_enabled;
        }
        if let Some(ground_shadow_opacity) = self.ground_shadow_opacity {
            next.ground_shadow_opacity = ground_shadow_opacity;
        }
        if let Some(ground_shadow_softness) = self.ground_shadow_softness {
            next.ground_shadow_softness = ground_shadow_softness;
        }
        if let Some(dof_enabled) = self.dof_enabled {
            next.dof_enabled = dof_enabled;
        }
        if let Some(dof_focus_distance) = self.dof_focus_distance {
            next.dof_focus_distance = dof_focus_distance;
        }
        if let Some(dof_focus_range) = self.dof_focus_range {
            next.dof_focus_range = dof_focus_range;
        }
        if let Some(dof_blur_radius) = self.dof_blur_radius {
            next.dof_blur_radius = dof_blur_radius;
        }
        if let Some(dof_auto_focus_subject) = self.dof_auto_focus_subject {
            next.dof_auto_focus_subject = dof_auto_focus_subject;
        }

        if let Some(ref explicit_t_kfs) = self.transform_keyframes {
            next.transform_keyframes = explicit_t_kfs.clone();
        } else {
            let needs_transform_kfs = self.rotation_start_deg.is_some()
                || self.rotation_end_deg.is_some()
                || self.yaw_start_deg.is_some()
                || self.yaw_end_deg.is_some()
                || self.add_yaw_deg.is_some()
                || self.stop_facing_front.unwrap_or(false)
                || self.scale_start.is_some()
                || self.scale_end.is_some();

            if needs_transform_kfs {
                // Validate raw source yaw before evaluate_transform_at_ms can silently sanitize
                // non-finite values to 0.0 when fewer than two keyframes exist.
                if next.transform_keyframes.len() < 2
                    && (self.add_yaw_deg.is_some() || self.stop_facing_front.unwrap_or(false))
                    && self.yaw_end_deg.is_none()
                    && self.rotation_end_deg.is_none()
                {
                    let source_yaw = next
                        .transform_keyframes
                        .first()
                        .map(|kf| kf.rotation_deg[1])
                        .unwrap_or(next.rotation_deg[1]);
                    validate_angle_scalar("model3d.rotation_deg[1]", source_yaw)?;
                }
                if next.transform_keyframes.len() < 2 {
                    let start_eval = next.evaluate_transform_at_ms(0.0);
                    let end_eval = next.evaluate_transform_at_ms(f64::from(clip_duration_ms));
                    let easing = self.easing.unwrap_or(EasingKind::EaseInOut);
                    next.transform_keyframes = vec![
                        Model3dTransformKeyframeSpec {
                            time_ms: 0,
                            position: start_eval.position,
                            rotation_deg: start_eval.rotation_deg,
                            scale: start_eval.scale,
                            easing: EasingKind::Linear,
                        },
                        Model3dTransformKeyframeSpec {
                            time_ms: clip_duration_ms.max(1),
                            position: end_eval.position,
                            rotation_deg: end_eval.rotation_deg,
                            scale: end_eval.scale,
                            easing,
                        },
                    ];
                } else {
                    next.transform_keyframes.sort_by_key(|kf| kf.time_ms);
                }

                if let Some(position) = self.position {
                    for kf in &mut next.transform_keyframes {
                        kf.position = position;
                    }
                }
                if let Some(scale) = self.scale {
                    for kf in &mut next.transform_keyframes {
                        kf.scale = scale;
                    }
                }
                if let Some(rot_start) = self.rotation_start_deg {
                    next.transform_keyframes[0].rotation_deg = rot_start;
                }
                if let Some(yaw_start) = self.yaw_start_deg {
                    validate_angle_scalar("yaw_start_deg", yaw_start)?;
                    next.transform_keyframes[0].rotation_deg[1] = yaw_start;
                }
                if let Some(scale_start) = self.scale_start {
                    next.transform_keyframes[0].scale = scale_start;
                }

                let last_idx = next.transform_keyframes.len() - 1;
                if let Some(rot_end) = self.rotation_end_deg {
                    next.transform_keyframes[last_idx].rotation_deg = rot_end;
                }
                if let Some(yaw_end) = self.yaw_end_deg {
                    validate_angle_scalar("yaw_end_deg", yaw_end)?;
                    next.transform_keyframes[last_idx].rotation_deg[1] = yaw_end;
                }
                if let Some(delta_yaw) = self.add_yaw_deg {
                    validate_angle_scalar("add_yaw_deg", delta_yaw)?;
                    let sum = next.transform_keyframes[last_idx].rotation_deg[1] + delta_yaw;
                    validate_angle_scalar("add_yaw_deg result", sum)?;
                    next.transform_keyframes[last_idx].rotation_deg[1] = normalize_zero(sum);
                }
                if self.stop_facing_front.unwrap_or(false) {
                    let yaw = next.transform_keyframes[last_idx].rotation_deg[1];
                    validate_angle_scalar("stop_facing_front yaw", yaw)?;
                    let turns = (yaw / 360.0).round();
                    next.transform_keyframes[last_idx].rotation_deg =
                        [0.0, normalize_zero(turns * 360.0), 0.0];
                }
                if let Some(scale_end) = self.scale_end {
                    next.transform_keyframes[last_idx].scale = scale_end;
                }
                if let Some(easing) = self.easing {
                    next.transform_keyframes[last_idx].easing = easing;
                }
            } else if let Some(easing) = self.easing {
                if let Some(last) = next.transform_keyframes.last_mut() {
                    last.easing = easing;
                }
            }
        }

        if let Some(ref explicit_c_kfs) = self.camera_keyframes {
            next.camera_keyframes = explicit_c_kfs.clone();
        } else {
            let needs_camera_kfs = self.camera_end_position.is_some()
                || self.camera_end_target.is_some()
                || self.camera_end_fov_y_deg.is_some();

            if needs_camera_kfs {
                if next.camera_keyframes.len() < 2 {
                    let start_cam = next.evaluate_camera_at_ms(0.0);
                    let end_cam = next.evaluate_camera_at_ms(f64::from(clip_duration_ms));
                    let easing = self.easing.unwrap_or(EasingKind::EaseInOut);
                    next.camera_keyframes = vec![
                        Model3dCameraKeyframeSpec {
                            time_ms: 0,
                            position: start_cam.position,
                            target: start_cam.target,
                            fov_y_deg: start_cam.fov_y_deg,
                            roll_deg: start_cam.roll_deg,
                            easing: EasingKind::Linear,
                            hold: false,
                        },
                        Model3dCameraKeyframeSpec {
                            time_ms: clip_duration_ms.max(1),
                            position: end_cam.position,
                            target: end_cam.target,
                            fov_y_deg: end_cam.fov_y_deg,
                            roll_deg: end_cam.roll_deg,
                            easing,
                            hold: false,
                        },
                    ];
                } else {
                    next.camera_keyframes.sort_by_key(|kf| kf.time_ms);
                }

                if let Some(cam_pos) = self.camera_position {
                    next.camera_keyframes[0].position = cam_pos;
                }
                if let Some(cam_target) = self.camera_target {
                    next.camera_keyframes[0].target = cam_target;
                }
                if let Some(cam_fov) = self.camera_fov_y_deg {
                    next.camera_keyframes[0].fov_y_deg = cam_fov;
                }
                let last_idx = next.camera_keyframes.len() - 1;
                if let Some(end_pos) = self.camera_end_position {
                    next.camera_keyframes[last_idx].position = end_pos;
                }
                if let Some(end_target) = self.camera_end_target {
                    next.camera_keyframes[last_idx].target = end_target;
                }
                if let Some(end_fov) = self.camera_end_fov_y_deg {
                    next.camera_keyframes[last_idx].fov_y_deg = end_fov;
                }
                if let Some(easing) = self.easing {
                    next.camera_keyframes[last_idx].easing = easing;
                }
            }
        }

        next.validate()?;
        Ok(next)
    }
}

#[inline]
fn finite_or(value: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        value
    } else {
        fallback
    }
}

#[inline]
fn sanitize_vec3(v: [f64; 3], fallback: [f64; 3]) -> [f64; 3] {
    [
        finite_or(v[0], fallback[0]),
        finite_or(v[1], fallback[1]),
        finite_or(v[2], fallback[2]),
    ]
}

fn safe_lerp(a: f64, b: f64, t: f64, fallback: f64) -> f64 {
    match (a.is_finite(), b.is_finite()) {
        (false, false) => fallback,
        (false, true) => b,
        (true, false) => a,
        (true, true) => {
            if !t.is_finite() {
                return a;
            }
            let diff = b - a;
            let out = if diff.is_finite() {
                a + diff * t
            } else {
                // Guard against difference overflow when endpoints span more than `f64::MAX`.
                a * (1.0 - t) + b * t
            };
            if out.is_finite() {
                out
            } else {
                fallback
            }
        }
    }
}

fn lerp_vec3(a: [f64; 3], b: [f64; 3], t: f64, fallback: [f64; 3]) -> [f64; 3] {
    [
        safe_lerp(a[0], b[0], t, fallback[0]),
        safe_lerp(a[1], b[1], t, fallback[1]),
        safe_lerp(a[2], b[2], t, fallback[2]),
    ]
}

fn validate_vec3(label: &str, vec: [f64; 3]) -> Result<(), TimelineError> {
    if !vec
        .iter()
        .all(|v| v.is_finite() && v.abs() <= MAX_MODEL3D_COORD_ABS)
    {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} must contain finite numbers within [-{MAX_MODEL3D_COORD_ABS:e}, {MAX_MODEL3D_COORD_ABS:e}]"
        )));
    }
    Ok(())
}

fn validate_angle_scalar(label: &str, value: f64) -> Result<(), TimelineError> {
    if !value.is_finite() || value.abs() > MAX_MODEL3D_COORD_ABS {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} must be finite and within [-{MAX_MODEL3D_COORD_ABS:e}, {MAX_MODEL3D_COORD_ABS:e}]"
        )));
    }
    Ok(())
}

fn validate_scale_vec3(label: &str, scale: [f64; 3]) -> Result<(), TimelineError> {
    validate_vec3(label, scale)?;
    if scale
        .iter()
        .any(|&s| !(MIN_MODEL3D_SCALE..=MAX_MODEL3D_SCALE).contains(&s))
    {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} components must be within [{MIN_MODEL3D_SCALE:e}, {MAX_MODEL3D_SCALE}]"
        )));
    }
    Ok(())
}

fn validate_light_direction(label: &str, dir: [f64; 3]) -> Result<(), TimelineError> {
    validate_vec3(label, dir)?;
    let len = dir[0].hypot(dir[1]).hypot(dir[2]);
    if !len.is_finite() || !(MIN_MODEL3D_LIGHT_DIR_LEN..=MAX_MODEL3D_COORD_ABS).contains(&len) {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} length must be within [{MIN_MODEL3D_LIGHT_DIR_LEN:e}, {MAX_MODEL3D_COORD_ABS:e}]"
        )));
    }
    Ok(())
}

fn validate_camera_distance(pos: [f64; 3], target: [f64; 3]) -> Result<(), TimelineError> {
    let dx = target[0] - pos[0];
    let dy = target[1] - pos[1];
    let dz = target[2] - pos[2];
    let dist = dx.hypot(dy).hypot(dz);
    if !dist.is_finite() || dist <= MIN_MODEL3D_CAMERA_DISTANCE {
        return Err(TimelineError::InvalidSpec(
            "model3d camera position and target must not coincide or overflow".to_string(),
        ));
    }
    Ok(())
}

fn validate_hex_color(field_name: &str, raw: &str) -> Result<(), TimelineError> {
    if raw.chars().any(is_forbidden_model3d_char) {
        return Err(TimelineError::InvalidSpec(format!(
            "{field_name} must not contain control, line-separator, BOM, or non-ASCII whitespace characters"
        )));
    }
    let trimmed = raw.trim_matches(' ');
    let hex = trimmed.strip_prefix('#').ok_or_else(|| {
        TimelineError::InvalidSpec(format!(
            "{field_name} must start with '#' (got '{trimmed}')"
        ))
    })?;
    let valid_len = hex.len() == 6 || hex.len() == 8;
    if !valid_len || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(TimelineError::InvalidSpec(format!(
            "{field_name} must be #RRGGBB or #RRGGBBAA (got '{trimmed}')"
        )));
    }
    Ok(())
}

fn resolve_segment_easing(a_easing: EasingKind, b_easing: EasingKind) -> EasingKind {
    if a_easing == EasingKind::Hold {
        EasingKind::Hold
    } else if b_easing != EasingKind::Linear && b_easing != EasingKind::Hold {
        b_easing
    } else {
        a_easing
    }
}
