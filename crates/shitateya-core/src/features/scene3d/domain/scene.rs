use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::features::scene3d::domain::animation::{
    Camera3D, CameraKeyframe, Transform3D, TransformKeyframe,
};
use crate::features::scene3d::domain::dof::DepthOfFieldConfig;
use crate::features::scene3d::domain::math::{ColorRgb, ColorRgba, Vec3};
use crate::features::scene3d::domain::mesh::Mesh3D;
use crate::features::scene3d::domain::shadow_map::ShadowMapConfig;
use crate::features::scene3d::domain::studio_lighting::StudioEnvPreset;

/// Maximum supported software render target edge length in pixels.
pub const MAX_RENDER_DIMENSION: u32 = 8192;

/// Domain, parsing, rendering, and export errors for the 3D scene engine.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum Scene3DError {
    #[error("3Dシーン設定が無効です: {0}")]
    InvalidConfig(String),
    #[error("3Dモデルデータの解析に失敗しました: {0}")]
    ParseError(String),
    #[error("3Dアセットが見つかりません: {0}")]
    AssetNotFound(String),
    #[error("3Dレンダリングに失敗しました: {0}")]
    RenderError(String),
    #[error("3D出力・動画書き出しに失敗しました: {0}")]
    ExportError(String),
    #[error("外部メディア処理エンジンを利用できません: {0}")]
    EngineUnavailable(String),
}

/// Surface shading parameters combining Blinn-Phong specular with PBR-inspired metallic/roughness.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Material3D {
    pub base_color: ColorRgba,
    pub metallic: f32,
    pub roughness: f32,
    pub emissive: ColorRgb,
    pub double_sided: bool,
}

impl Default for Material3D {
    fn default() -> Self {
        Self {
            base_color: ColorRgba::new(0.86, 0.90, 0.96, 1.0),
            metallic: 0.25,
            roughness: 0.35,
            emissive: ColorRgb::BLACK,
            double_sided: true,
        }
    }
}

impl Material3D {
    pub fn validate(&self) -> Result<(), Scene3DError> {
        if !self.base_color.is_finite() || !self.emissive.is_finite() {
            return Err(Scene3DError::InvalidConfig(
                "material colors must be finite".to_string(),
            ));
        }
        if !(0.0..=1.0).contains(&self.base_color.a) {
            return Err(Scene3DError::InvalidConfig(format!(
                "material alpha ({}) must be within [0.0, 1.0]",
                self.base_color.a
            )));
        }
        if !self.metallic.is_finite() || !(0.0..=1.0).contains(&self.metallic) {
            return Err(Scene3DError::InvalidConfig(format!(
                "material metallic ({}) must be within [0.0, 1.0]",
                self.metallic
            )));
        }
        if !self.roughness.is_finite() || !(0.0..=1.0).contains(&self.roughness) {
            return Err(Scene3DError::InvalidConfig(format!(
                "material roughness ({}) must be within [0.0, 1.0]",
                self.roughness
            )));
        }
        Ok(())
    }
}

/// Omnidirectional ambient fill light.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct AmbientLight {
    pub color: ColorRgb,
    pub intensity: f32,
}

impl Default for AmbientLight {
    fn default() -> Self {
        Self {
            color: ColorRgb::new(0.88, 0.92, 1.0),
            intensity: 0.22,
        }
    }
}

/// Infinite directional light.
///
/// `direction` specifies the vector along which light rays travel through the scene
/// (e.g., `(0.0, 0.0, -1.0)` illuminates front faces oriented toward `+Z`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct DirectionalLight {
    pub direction: Vec3,
    pub color: ColorRgb,
    pub intensity: f32,
    pub enabled: bool,
}

impl Default for DirectionalLight {
    fn default() -> Self {
        Self {
            direction: Vec3::new(-0.35, -0.55, -0.75),
            color: ColorRgb::new(1.0, 0.98, 0.94),
            intensity: 1.25,
            enabled: true,
        }
    }
}

/// Local point light with smooth distance falloff.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct PointLight {
    pub position: Vec3,
    pub color: ColorRgb,
    pub intensity: f32,
    pub range: f32,
    pub enabled: bool,
}

impl Default for PointLight {
    fn default() -> Self {
        Self {
            position: Vec3::new(-2.8, 2.2, 3.2),
            color: ColorRgb::new(0.75, 0.88, 1.0),
            intensity: 0.8,
            range: 14.0,
            enabled: true,
        }
    }
}

fn default_environment_intensity() -> f32 {
    0.85
}

fn default_ground_shadow_opacity() -> f32 {
    0.52
}

fn default_ground_shadow_softness() -> f32 {
    0.45
}

/// Complete scene lighting setup.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LightingRig {
    pub ambient: AmbientLight,
    pub directional_lights: Vec<DirectionalLight>,
    pub point_lights: Vec<PointLight>,
    /// Procedural studio HDRI environment reflection preset (`none` by default for legacy parity).
    #[serde(default)]
    pub environment_preset: StudioEnvPreset,
    /// Studio environment reflection strength `[0.0, 2.0]`.
    #[serde(default = "default_environment_intensity")]
    pub environment_intensity: f32,
    /// Studio 3-point rim/fill accent strength `[0.0, 2.0]` (`0.0` uses preset default when active).
    #[serde(default)]
    pub rim_light_intensity: f32,
    /// Transparent-background soft ground contact shadow catcher toggle.
    #[serde(default)]
    pub ground_shadow_enabled: bool,
    /// Ground contact shadow maximum darkness `[0.0, 1.0]`.
    #[serde(default = "default_ground_shadow_opacity")]
    pub ground_shadow_opacity: f32,
    /// Ground contact shadow feather softness `[0.0, 1.0]`.
    #[serde(default = "default_ground_shadow_softness")]
    pub ground_shadow_softness: f32,
}

impl Default for LightingRig {
    fn default() -> Self {
        Self {
            ambient: AmbientLight::default(),
            directional_lights: vec![DirectionalLight::default()],
            point_lights: vec![PointLight::default()],
            environment_preset: StudioEnvPreset::None,
            environment_intensity: default_environment_intensity(),
            rim_light_intensity: 0.0,
            ground_shadow_enabled: false,
            ground_shadow_opacity: default_ground_shadow_opacity(),
            ground_shadow_softness: default_ground_shadow_softness(),
        }
    }
}

impl LightingRig {
    pub fn validate(&self) -> Result<(), Scene3DError> {
        if !self.ambient.color.is_finite()
            || !self.ambient.intensity.is_finite()
            || self.ambient.intensity < 0.0
        {
            return Err(Scene3DError::InvalidConfig(
                "ambient light color and intensity must be finite and >= 0".to_string(),
            ));
        }
        for (i, d) in self.directional_lights.iter().enumerate() {
            if !d.direction.is_finite()
                || !d.color.is_finite()
                || !d.intensity.is_finite()
                || d.intensity < 0.0
            {
                return Err(Scene3DError::InvalidConfig(format!(
                    "directional light #{i} has invalid parameters"
                )));
            }
        }
        for (i, p) in self.point_lights.iter().enumerate() {
            if !p.position.is_finite()
                || !p.color.is_finite()
                || !p.intensity.is_finite()
                || p.intensity < 0.0
                || !p.range.is_finite()
                || p.range <= 0.0
            {
                return Err(Scene3DError::InvalidConfig(format!(
                    "point light #{i} has invalid parameters"
                )));
            }
        }
        if !self.environment_intensity.is_finite()
            || !(0.0..=2.0).contains(&self.environment_intensity)
        {
            return Err(Scene3DError::InvalidConfig(format!(
                "environment_intensity ({}) must be finite and within [0.0, 2.0]",
                self.environment_intensity
            )));
        }
        if !self.rim_light_intensity.is_finite() || !(0.0..=2.0).contains(&self.rim_light_intensity)
        {
            return Err(Scene3DError::InvalidConfig(format!(
                "rim_light_intensity ({}) must be finite and within [0.0, 2.0]",
                self.rim_light_intensity
            )));
        }
        if !self.ground_shadow_opacity.is_finite()
            || !(0.0..=1.0).contains(&self.ground_shadow_opacity)
        {
            return Err(Scene3DError::InvalidConfig(format!(
                "ground_shadow_opacity ({}) must be finite and within [0.0, 1.0]",
                self.ground_shadow_opacity
            )));
        }
        if !self.ground_shadow_softness.is_finite()
            || !(0.0..=1.0).contains(&self.ground_shadow_softness)
        {
            return Err(Scene3DError::InvalidConfig(format!(
                "ground_shadow_softness ({}) must be finite and within [0.0, 1.0]",
                self.ground_shadow_softness
            )));
        }
        Ok(())
    }
}

fn default_use_mesh_materials() -> bool {
    true
}

fn default_shadow_flag() -> bool {
    true
}

/// Single renderable 3D object inside a scene.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SceneObject3D {
    pub id: String,
    pub name: String,
    pub visible: bool,
    pub mesh: Mesh3D,
    pub transform: Transform3D,
    pub material: Material3D,
    /// When `true` (default), native per-primitive materials, vertex colors, and textures
    /// embedded in `mesh` are honored; set to `false` to override the entire mesh with `material`.
    #[serde(default = "default_use_mesh_materials")]
    pub use_mesh_materials: bool,
    /// When `true` (default), this object casts shadows into the primary directional shadow map.
    #[serde(default = "default_shadow_flag")]
    pub cast_shadows: bool,
    /// When `true` (default), this object receives shadows from the primary directional shadow map.
    #[serde(default = "default_shadow_flag")]
    pub receive_shadows: bool,
    pub keyframes: Vec<TransformKeyframe>,
}

impl SceneObject3D {
    pub fn new(id: impl Into<String>, name: impl Into<String>, mesh: Mesh3D) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            visible: true,
            mesh,
            transform: Transform3D::default(),
            material: Material3D::default(),
            use_mesh_materials: true,
            cast_shadows: true,
            receive_shadows: true,
            keyframes: Vec::new(),
        }
    }

    pub fn validate(&self) -> Result<(), Scene3DError> {
        if self.id.trim().is_empty() {
            return Err(Scene3DError::InvalidConfig(
                "scene object id must not be empty".to_string(),
            ));
        }
        self.mesh.validate()?;
        if !self.transform.is_finite() {
            return Err(Scene3DError::InvalidConfig(format!(
                "object '{}' transform contains non-finite values",
                self.id
            )));
        }
        self.material.validate()?;
        for (i, kf) in self.keyframes.iter().enumerate() {
            if !kf.time_sec.is_finite() || kf.time_sec < 0.0 || !kf.transform.is_finite() {
                return Err(Scene3DError::InvalidConfig(format!(
                    "object '{}' keyframe #{i} contains invalid values",
                    self.id
                )));
            }
        }
        Ok(())
    }
}

/// Background fill strategy for software rendering.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum BackgroundMode {
    #[default]
    Transparent,
    Solid {
        color: ColorRgba,
    },
    VerticalGradient {
        top: ColorRgba,
        bottom: ColorRgba,
    },
}

/// Alpha representation for rendered RGBA8 buffers.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AlphaMode {
    #[default]
    Straight,
    Premultiplied,
}

/// Render target configuration.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct RenderSettings {
    pub width: u32,
    pub height: u32,
    pub background: BackgroundMode,
    pub alpha_mode: AlphaMode,
    pub supersample: u8,
}

impl Default for RenderSettings {
    fn default() -> Self {
        Self {
            width: 640,
            height: 360,
            background: BackgroundMode::Transparent,
            alpha_mode: AlphaMode::Straight,
            supersample: 1,
        }
    }
}

impl RenderSettings {
    pub fn validate(&self) -> Result<(), Scene3DError> {
        if self.width == 0
            || self.height == 0
            || self.width > MAX_RENDER_DIMENSION
            || self.height > MAX_RENDER_DIMENSION
        {
            return Err(Scene3DError::InvalidConfig(format!(
                "render dimensions {}x{} must be within 1..={MAX_RENDER_DIMENSION}",
                self.width, self.height
            )));
        }
        if self.supersample != 1 && self.supersample != 2 {
            return Err(Scene3DError::InvalidConfig(format!(
                "supersample ({}) must be 1 or 2",
                self.supersample
            )));
        }
        match self.background {
            BackgroundMode::Transparent => {}
            BackgroundMode::Solid { color } => {
                if !color.is_finite() {
                    return Err(Scene3DError::InvalidConfig(
                        "solid background color must be finite".to_string(),
                    ));
                }
            }
            BackgroundMode::VerticalGradient { top, bottom } => {
                if !top.is_finite() || !bottom.is_finite() {
                    return Err(Scene3DError::InvalidConfig(
                        "gradient background colors must be finite".to_string(),
                    ));
                }
            }
        }
        Ok(())
    }
}

/// Complete non-destructive 3D scene specification.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Scene3D {
    pub objects: Vec<SceneObject3D>,
    pub camera: Camera3D,
    pub camera_keyframes: Vec<CameraKeyframe>,
    pub lighting: LightingRig,
    /// Optional Z-Buffer Depth-of-Field (bokeh blur) post-processing configuration.
    #[serde(default)]
    pub dof: DepthOfFieldConfig,
    /// Optional primary directional light soft PCF shadow-mapping configuration.
    #[serde(default)]
    pub shadow_map: ShadowMapConfig,
    pub duration_sec: f64,
}

impl Default for Scene3D {
    fn default() -> Self {
        Self {
            objects: Vec::new(),
            camera: Camera3D::default(),
            camera_keyframes: Vec::new(),
            lighting: LightingRig::default(),
            dof: DepthOfFieldConfig::default(),
            shadow_map: ShadowMapConfig::default(),
            duration_sec: 5.0,
        }
    }
}

impl Scene3D {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add_object(&mut self, object: SceneObject3D) {
        self.objects.push(object);
    }

    pub fn validate(&self) -> Result<(), Scene3DError> {
        if !self.duration_sec.is_finite() || self.duration_sec <= 0.0 {
            return Err(Scene3DError::InvalidConfig(format!(
                "scene duration_sec ({}) must be finite and > 0",
                self.duration_sec
            )));
        }
        validate_camera(&self.camera)?;
        for (i, kf) in self.camera_keyframes.iter().enumerate() {
            if !kf.time_sec.is_finite()
                || kf.time_sec < 0.0
                || !kf.position.is_finite()
                || !kf.target.is_finite()
                || !kf.fov_y_deg.is_finite()
                || !(1.0..=175.0).contains(&kf.fov_y_deg)
                || !kf.roll_deg.is_finite()
                || !has_valid_camera_separation(kf.position, kf.target)
            {
                return Err(Scene3DError::InvalidConfig(format!(
                    "camera keyframe #{i} contains invalid values"
                )));
            }
        }
        self.lighting.validate()?;
        self.dof.validate()?;
        self.shadow_map.validate()?;
        for obj in &self.objects {
            obj.validate()?;
        }
        Ok(())
    }
}

fn has_valid_camera_separation(position: Vec3, target: Vec3) -> bool {
    let dx = f64::from(target.x) - f64::from(position.x);
    let dy = f64::from(target.y) - f64::from(position.y);
    let dz = f64::from(target.z) - f64::from(position.z);
    dx * dx + dy * dy + dz * dz > 1e-10
}

pub fn validate_camera(camera: &Camera3D) -> Result<(), Scene3DError> {
    if !camera.position.is_finite()
        || !camera.target.is_finite()
        || !camera.up.is_finite()
        || !camera.fov_y_deg.is_finite()
        || !camera.roll_deg.is_finite()
        || !camera.near.is_finite()
        || !camera.far.is_finite()
    {
        return Err(Scene3DError::InvalidConfig(
            "camera parameters must be finite".to_string(),
        ));
    }
    if !(1.0..=175.0).contains(&camera.fov_y_deg) {
        return Err(Scene3DError::InvalidConfig(format!(
            "camera fov_y_deg ({}) must be within [1.0, 175.0]",
            camera.fov_y_deg
        )));
    }
    if camera.near <= 0.0 || camera.far <= camera.near {
        return Err(Scene3DError::InvalidConfig(format!(
            "camera near/far ({}, {}) must satisfy 0 < near < far",
            camera.near, camera.far
        )));
    }
    if !has_valid_camera_separation(camera.position, camera.target) {
        return Err(Scene3DError::InvalidConfig(
            "camera position and target must not coincide".to_string(),
        ));
    }
    Ok(())
}
