//! Pure-domain procedural studio HDRI environment reflection sampler, 3-point rim/fill lighting,
//! and transparent-background soft ground contact shadow catcher.
//!
//! Designed for O(1) arithmetic per shaded pixel and < 1 ms/frame shadow catching so high-detail
//! 3D export maintains full 8x performance parity without external texture/HDRI I/O.

use serde::{Deserialize, Serialize};

use crate::features::scene3d::domain::animation::Camera3D;
use crate::features::scene3d::domain::math::{float_to_u8, Mat4, Vec3, Vec4};
use crate::features::scene3d::domain::scene::AlphaMode;

/// Analytical procedural studio HDRI environment reflection preset.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StudioEnvPreset {
    /// Disabled (legacy bit-compatible lighting path with zero IBL overhead).
    #[default]
    None,
    /// Commercial product studio with crisp overhead & side softbox panels.
    StudioSoftbox,
    /// Golden-hour warm amber sunset horizon, setting sun disc, and deep twilight indigo sky.
    WarmSunset,
    /// High-contrast dark studio with electric cyan & hot magenta dual neon strip lights.
    CyberNeon,
    /// Clear outdoor azure sky dome, warm daylight sun, and bright natural ground bounce.
    NaturalDaylight,
}

impl StudioEnvPreset {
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
        if key.chars().any(is_disallowed_preset_key_char) || has_non_ascii_outer_whitespace(key) {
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

    /// Default studio rim-light boost applied when `rim_light_intensity == 0.0` on an active preset.
    #[inline]
    pub fn default_rim_intensity(self) -> f32 {
        match self {
            Self::None => 0.0,
            Self::StudioSoftbox => 0.42,
            Self::WarmSunset => 0.58,
            Self::CyberNeon => 0.72,
            Self::NaturalDaylight => 0.34,
        }
    }
}

fn is_disallowed_preset_key_char(ch: char) -> bool {
    ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}')
}

fn has_non_ascii_outer_whitespace(raw: &str) -> bool {
    let inner = raw.trim_matches(' ');
    inner.chars().next().is_some_and(char::is_whitespace)
        || inner.chars().next_back().is_some_and(char::is_whitespace)
}

#[inline]
fn normalize_pos_zero(v: f32) -> f32 {
    if v == 0.0 {
        0.0
    } else {
        v
    }
}

#[inline]
fn sanitize_radiance(v: Vec3) -> Vec3 {
    Vec3::new(
        if v.x.is_finite() && v.x > 0.0 {
            v.x
        } else {
            0.0
        },
        if v.y.is_finite() && v.y > 0.0 {
            v.y
        } else {
            0.0
        },
        if v.z.is_finite() && v.z > 0.0 {
            v.z
        } else {
            0.0
        },
    )
}

#[inline]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    if !edge0.is_finite() || !edge1.is_finite() || !x.is_finite() || edge1 <= edge0 {
        return 0.0;
    }
    let denom = (edge1 - edge0).max(1e-5);
    let t = ((x - edge0) / denom).clamp(0.0, 1.0);
    normalize_pos_zero(t * t * (3.0 - 2.0 * t))
}

#[inline]
fn analytical_panel(dir: Vec3, panel_dir: Vec3, half_cos: f32, softness: f32) -> f32 {
    let d = dir.dot(panel_dir);
    smoothstep(half_cos - softness, half_cos + softness * 0.35, d)
}

/// Evaluates the procedural studio HDRI environment radiance in linear RGB along `dir`
/// for a surface with PBR `roughness` in `[0.04, 1.0]`.
///
/// Runs in O(1) pure arithmetic (zero trig, zero loops, zero memory lookups).
#[inline]
pub fn sample_studio_environment(preset: StudioEnvPreset, dir: Vec3, roughness: f32) -> Vec3 {
    if preset == StudioEnvPreset::None {
        return Vec3::ZERO;
    }

    let d = dir.normalize_or(Vec3::UNIT_Y);
    let r = if roughness.is_finite() {
        roughness.clamp(0.04, 1.0)
    } else {
        0.45
    };
    let panel_soft = 0.08 + r * 0.46;
    let panel_energy = 1.0 / (1.0 + r * 1.9);
    let y = d.y.clamp(-1.0, 1.0);

    let raw = match preset {
        StudioEnvPreset::None => Vec3::ZERO,
        StudioEnvPreset::StudioSoftbox => {
            // Neutral commercial studio dome: crisp cool-white ceiling, subtle horizon, dark floor.
            let sky_t = smoothstep(-0.15, 0.75, y);
            let floor_col = Vec3::new(0.05, 0.055, 0.07);
            let horizon_col = Vec3::new(0.16, 0.18, 0.22);
            let ceil_col = Vec3::new(0.28, 0.31, 0.36);
            let mut env = if y >= 0.0 {
                horizon_col.lerp(ceil_col, sky_t)
            } else {
                floor_col.lerp(horizon_col, smoothstep(-0.65, 0.0, y))
            };

            // Overhead main softbox panel.
            let top_panel = analytical_panel(d, Vec3::new(0.07, 0.93, 0.36), 0.70, panel_soft);
            // Left warm-neutral key softbox strip.
            let left_panel = analytical_panel(d, Vec3::new(-0.78, 0.31, 0.54), 0.76, panel_soft);
            // Right cool-white fill softbox strip.
            let right_panel = analytical_panel(d, Vec3::new(0.81, 0.24, 0.53), 0.78, panel_soft);
            // Rear subtle rim softbox.
            let rim_panel = analytical_panel(d, Vec3::new(-0.22, 0.50, -0.84), 0.80, panel_soft);

            env = env
                + Vec3::new(2.25, 2.30, 2.38) * (top_panel * panel_energy)
                + Vec3::new(1.70, 1.62, 1.50) * (left_panel * panel_energy)
                + Vec3::new(1.28, 1.44, 1.68) * (right_panel * panel_energy)
                + Vec3::new(1.10, 1.18, 1.32) * (rim_panel * panel_energy);
            env
        }
        StudioEnvPreset::WarmSunset => {
            // Golden-hour warm amber sunset horizon melting into deep twilight sky.
            let horizon_band = (-((y - 0.08) / (0.28 + r * 0.18)).powi(2)).exp();
            let sky_upper = Vec3::new(0.14, 0.09, 0.22);
            let sky_mid = Vec3::new(0.72, 0.30, 0.12);
            let ground_warm = Vec3::new(0.24, 0.11, 0.04);

            let mut env = if y >= 0.0 {
                sky_mid.lerp(sky_upper, smoothstep(0.14, 0.82, y))
            } else {
                ground_warm.lerp(sky_mid * 0.72, smoothstep(-0.65, 0.0, y))
            };
            env = env + Vec3::new(2.15, 0.90, 0.18) * (horizon_band * (0.72 + 0.28 * d.x.max(0.0)));

            // Radiant low golden setting sun disc + warm amber sky wrap.
            let sun_disc = analytical_panel(d, Vec3::new(0.68, 0.24, 0.69), 0.78, panel_soft);
            let warm_glow =
                analytical_panel(d, Vec3::new(0.28, 0.34, 0.90), 0.48, panel_soft + 0.14);
            // Opposite warm rose-dusk fill reflection.
            let dusk_fill = analytical_panel(d, Vec3::new(-0.78, 0.36, 0.51), 0.66, panel_soft);

            env = env
                + Vec3::new(3.45, 1.50, 0.26) * (sun_disc * panel_energy)
                + Vec3::new(1.65, 0.74, 0.16) * (warm_glow * panel_energy * 0.70)
                + Vec3::new(0.62, 0.26, 0.34) * (dusk_fill * panel_energy);
            env
        }
        StudioEnvPreset::CyberNeon => {
            // Deep obsidian studio with opposing electric cyan and hot magenta neon strip tubes.
            let base_dark = Vec3::new(0.025, 0.025, 0.085);
            let floor_dark = Vec3::new(0.018, 0.022, 0.055);
            let mut env = floor_dark.lerp(base_dark, smoothstep(-0.4, 0.5, y));

            // Dual-color horizon neon bounce (cyan left, magenta right).
            let horizon_band = (-((y - 0.02) / (0.24 + r * 0.18)).powi(2)).exp();
            let left_weight = smoothstep(-0.85, 0.15, -d.x);
            let right_weight = smoothstep(-0.85, 0.15, d.x);
            env = env
                + Vec3::new(0.08, 0.82, 1.15) * (horizon_band * left_weight * 0.55)
                + Vec3::new(1.15, 0.12, 0.88) * (horizon_band * right_weight * 0.55);

            // Left electric cyan neon tube.
            let cyan_tube = analytical_panel(d, Vec3::new(-0.74, 0.24, 0.63), 0.74, panel_soft);
            // Right hot magenta neon tube.
            let magenta_tube = analytical_panel(d, Vec3::new(0.74, 0.22, 0.64), 0.74, panel_soft);
            // Overhead ultraviolet light bar.
            let uv_bar = analytical_panel(d, Vec3::new(0.0, 0.88, 0.47), 0.72, panel_soft);
            // Front-horizon neon accent so forward-facing reflective surfaces pick up vibrant chroma.
            let front_magenta = analytical_panel(d, Vec3::new(0.32, 0.12, 0.94), 0.78, panel_soft);

            env = env
                + Vec3::new(0.08, 2.45, 3.05) * (cyan_tube * panel_energy)
                + Vec3::new(2.95, 0.16, 2.35) * (magenta_tube * panel_energy)
                + Vec3::new(0.68, 0.24, 1.85) * (uv_bar * panel_energy)
                + Vec3::new(2.15, 0.18, 1.95) * (front_magenta * panel_energy * 0.7);
            env
        }
        StudioEnvPreset::NaturalDaylight => {
            // Clear outdoor sky dome: vibrant azure zenith, pale luminous horizon, neutral ground bounce.
            let zenith = Vec3::new(0.24, 0.58, 1.32);
            let horizon = Vec3::new(0.92, 1.00, 1.12);
            let ground = Vec3::new(0.36, 0.35, 0.31);

            let mut env = if y >= 0.0 {
                horizon.lerp(zenith, smoothstep(0.04, 0.78, y))
            } else {
                ground.lerp(horizon * 0.82, smoothstep(-0.55, 0.0, y))
            };

            // High crisp daylight sun + soft sky bounce.
            let sun = analytical_panel(d, Vec3::new(0.46, 0.72, 0.52), 0.82, panel_soft);
            let sky_glint = analytical_panel(d, Vec3::new(-0.48, 0.66, 0.58), 0.62, panel_soft);

            env = env
                + Vec3::new(2.65, 2.48, 2.08) * (sun * panel_energy)
                + Vec3::new(0.55, 0.85, 1.35) * (sky_glint * panel_energy * 0.75);
            env
        }
    };
    sanitize_radiance(raw)
}

/// Fast hemisphere diffuse irradiance approximation for studio wrap lighting on matte & semi-metal surfaces.
#[inline]
pub fn sample_studio_environment_irradiance(preset: StudioEnvPreset, normal: Vec3) -> Vec3 {
    if preset == StudioEnvPreset::None {
        return Vec3::ZERO;
    }
    let n = normal.normalize_or(Vec3::UNIT_Y);
    let y_t = (n.y * 0.5 + 0.5).clamp(0.0, 1.0);
    let x_t = (n.x * 0.5 + 0.5).clamp(0.0, 1.0);
    let raw = match preset {
        StudioEnvPreset::None => Vec3::ZERO,
        StudioEnvPreset::StudioSoftbox => {
            let down = Vec3::new(0.14, 0.15, 0.18);
            let up = Vec3::new(0.68, 0.71, 0.76);
            down.lerp(up, y_t)
        }
        StudioEnvPreset::WarmSunset => {
            let cool_side = Vec3::new(0.24, 0.18, 0.36);
            let warm_side = Vec3::new(0.88, 0.44, 0.18);
            let side = cool_side.lerp(warm_side, x_t);
            let ground = Vec3::new(0.22, 0.12, 0.08);
            ground.lerp(side, 0.35 + 0.65 * y_t)
        }
        StudioEnvPreset::CyberNeon => {
            let cyan_side = Vec3::new(0.08, 0.66, 0.85);
            let magenta_side = Vec3::new(0.82, 0.14, 0.72);
            let side = cyan_side.lerp(magenta_side, x_t);
            side * (0.45 + 0.55 * y_t)
        }
        StudioEnvPreset::NaturalDaylight => {
            let ground = Vec3::new(0.38, 0.37, 0.33);
            let sky = Vec3::new(0.54, 0.76, 1.08);
            ground.lerp(sky, y_t)
        }
    };
    sanitize_radiance(raw)
}

/// Evaluates 3-point studio rim & subtle fill lighting in linear RGB.
#[inline]
pub fn evaluate_studio_rim_and_fill(
    preset: StudioEnvPreset,
    normal: Vec3,
    n_dot_v: f32,
    rim_intensity: f32,
) -> Vec3 {
    if !rim_intensity.is_finite() || rim_intensity <= 0.0 || !normal.is_finite() {
        return Vec3::ZERO;
    }

    let n = normal.normalize_or(Vec3::UNIT_Y);
    let rim_int = rim_intensity.clamp(0.0, 2.0);
    let safe_ndv = if n_dot_v.is_finite() {
        n_dot_v.clamp(0.0, 1.0)
    } else {
        1.0
    };
    let om = (1.0 - safe_ndv).clamp(0.0, 1.0);
    let fresnel_rim = om * om * om;

    let (rim_dir, rim_color, fill_dir, fill_color) = match preset {
        StudioEnvPreset::None | StudioEnvPreset::StudioSoftbox => (
            Vec3::new(-0.34, 0.58, -0.74),
            Vec3::new(0.95, 0.98, 1.05),
            Vec3::new(0.75, 0.25, 0.61),
            Vec3::new(0.18, 0.21, 0.26),
        ),
        StudioEnvPreset::WarmSunset => (
            Vec3::new(-0.42, 0.45, -0.79),
            Vec3::new(1.35, 0.72, 0.30),
            Vec3::new(-0.72, 0.30, 0.62),
            Vec3::new(0.16, 0.12, 0.26),
        ),
        StudioEnvPreset::CyberNeon => (
            Vec3::new(0.48, 0.42, -0.77),
            Vec3::new(1.35, 0.22, 1.18),
            Vec3::new(-0.76, 0.25, 0.60),
            Vec3::new(0.08, 0.38, 0.48),
        ),
        StudioEnvPreset::NaturalDaylight => (
            Vec3::new(-0.30, 0.68, -0.67),
            Vec3::new(0.90, 1.02, 1.18),
            Vec3::new(-0.68, 0.36, 0.64),
            Vec3::new(0.18, 0.24, 0.32),
        ),
    };

    let rim_align = (n.dot(rim_dir) * 0.5 + 0.5).clamp(0.15, 1.0);
    let rim = rim_color * (fresnel_rim * rim_align * rim_int * 0.85);
    let fill_ndotl = n.dot(fill_dir).max(0.0);
    let fill = fill_color * (fill_ndotl * rim_int * 0.28);
    sanitize_radiance(rim + fill)
}

/// World-space bounding footprint of a single visible 3D object used for analytical shadow catching.
#[derive(Debug, Clone, Copy)]
pub struct ObjectShadowFootprint {
    pub min: Vec3,
    pub max: Vec3,
}

#[derive(Debug, Clone, Copy)]
struct PreparedShadowCaster {
    cx: f32,
    cz: f32,
    cx_cast: f32,
    cz_cast: f32,
    inv_rx_ao: f32,
    inv_rz_ao: f32,
    inv_rx_soft: f32,
    inv_rz_soft: f32,
    ao_weight: f32,
    cast_exp: f32,
    max_alpha: f32,
    world_min_x: f32,
    world_max_x: f32,
    world_min_z: f32,
    world_max_z: f32,
}

/// Precomputed perspective-accurate analytical ground contact shadow catcher for one frame.
pub struct PreparedGroundShadow {
    ground_y: f32,
    eye: Vec3,
    cam_forward: Vec3,
    cam_right_half_w: Vec3,
    cam_up_half_h: Vec3,
    near: f32,
    far: f32,
    inv_width: f32,
    inv_height: f32,
    pub screen_min_x: u32,
    pub screen_max_x: u32,
    pub screen_min_y: u32,
    pub screen_max_y: u32,
    casters: Vec<PreparedShadowCaster>,
}

impl PreparedGroundShadow {
    /// Builds a shadow catcher positioned cleanly at `y = min_y` beneath all visible meshes.
    /// Returns `None` when disabled, invisible, or viewed from below the ground plane.
    #[allow(clippy::too_many_arguments)]
    pub fn build(
        footprints: &[ObjectShadowFootprint],
        key_light_ray_dir: Vec3,
        opacity: f32,
        softness: f32,
        camera: &Camera3D,
        view_proj: Mat4,
        width: u32,
        height: u32,
    ) -> Option<Self> {
        if !opacity.is_finite()
            || !camera.position.is_finite()
            || !camera.target.is_finite()
            || !camera.up.is_finite()
            || !camera.roll_deg.is_finite()
            || !camera.fov_y_deg.is_finite()
            || !(1.0..=175.0).contains(&camera.fov_y_deg)
            || !camera.near.is_finite()
            || !camera.far.is_finite()
            || camera.near <= 0.0
            || camera.far <= camera.near
            || view_proj.cols.iter().flatten().any(|v| !v.is_finite())
        {
            return None;
        }
        let clamped_opacity = opacity.clamp(0.0, 1.0);
        if footprints.is_empty() || clamped_opacity <= 0.001 || width == 0 || height == 0 {
            return None;
        }
        let dx_cam = f64::from(camera.target.x) - f64::from(camera.position.x);
        let dy_cam = f64::from(camera.target.y) - f64::from(camera.position.y);
        let dz_cam = f64::from(camera.target.z) - f64::from(camera.position.z);
        let view_dist_sq = dx_cam * dx_cam + dy_cam * dy_cam + dz_cam * dz_cam;
        if !view_dist_sq.is_finite() || view_dist_sq <= 1e-12 {
            return None;
        }

        let mut ground_y = f32::INFINITY;
        for fp in footprints {
            if fp.min.is_finite() && fp.max.is_finite() {
                ground_y = ground_y.min(fp.min.y.min(fp.max.y));
            }
        }
        if !ground_y.is_finite() {
            return None;
        }
        ground_y = normalize_pos_zero(ground_y - 0.002);

        // If the camera is at or below the ground plane, or vertical span overflows, skip shadow.
        if !(camera.position.y - ground_y).is_finite() || camera.position.y <= ground_y + 0.02 {
            return None;
        }

        let soft = if softness.is_finite() {
            softness.clamp(0.0, 1.0)
        } else {
            0.45
        };
        let mut light_ray = key_light_ray_dir.normalize_or(Vec3::new(-0.35, -0.55, -0.75));
        if light_ray.y > -0.22 {
            light_ray.y = -0.38;
            light_ray = light_ray.normalize_or(Vec3::new(-0.35, -0.55, -0.75));
        }

        let view = camera.view_matrix();
        let cam_right = Vec3::new(view.cols[0][0], view.cols[1][0], view.cols[2][0]);
        let cam_up = Vec3::new(view.cols[0][1], view.cols[1][1], view.cols[2][1]);
        let cam_forward = Vec3::new(-view.cols[0][2], -view.cols[1][2], -view.cols[2][2]);

        let aspect = width as f32 / height as f32;
        let half_h = (camera.fov_y_deg.to_radians() * 0.5).tan();
        let half_w = half_h * aspect;
        if !cam_right.is_finite()
            || !cam_up.is_finite()
            || !cam_forward.is_finite()
            || cam_right.length_sq() <= 1e-8
            || cam_up.length_sq() <= 1e-8
            || cam_forward.length_sq() <= 1e-8
            || !half_h.is_finite()
            || !half_w.is_finite()
            || half_h <= 0.0
            || half_w <= 0.0
        {
            return None;
        }

        let mut casters = Vec::with_capacity(footprints.len().min(4096));
        let mut s_min_x = width;
        let mut s_max_x = 0_u32;
        let mut s_min_y = height;
        let mut s_max_y = 0_u32;
        let mut any_visible = false;

        let w_f = width as f32;
        let h_f = height as f32;

        for fp in footprints {
            if !fp.min.is_finite() || !fp.max.is_finite() {
                continue;
            }
            let min_x = f64::from(fp.min.x.min(fp.max.x));
            let max_x = f64::from(fp.min.x.max(fp.max.x));
            let min_y = f64::from(fp.min.y.min(fp.max.y));
            let max_y = f64::from(fp.min.y.max(fp.max.y));
            let min_z = f64::from(fp.min.z.min(fp.max.z));
            let max_z = f64::from(fp.min.z.max(fp.max.z));
            let cx = ((min_x + max_x) * 0.5) as f32;
            let cy = ((min_y + max_y) * 0.5) as f32;
            let cz = ((min_z + max_z) * 0.5) as f32;
            let hx = (((max_x - min_x) * 0.5) as f32).max(0.16);
            let hz = (((max_z - min_z) * 0.5) as f32).max(0.16);
            let elevation = ((min_y - f64::from(ground_y)).max(0.0)) as f32;
            let center_h = (cy - ground_y).max(0.08);
            if !cx.is_finite()
                || !cy.is_finite()
                || !cz.is_finite()
                || !hx.is_finite()
                || !hz.is_finite()
                || !elevation.is_finite()
                || !center_h.is_finite()
            {
                continue;
            }

            // Key-light projected offset along the ground plane.
            let proj_scale = (center_h * 0.42).min(1.8) / (-light_ray.y).max(0.35);
            let max_shift = hx.max(hz) * 1.15;
            if !proj_scale.is_finite() || !max_shift.is_finite() {
                continue;
            }
            let offset_x = (light_ray.x * proj_scale).clamp(-max_shift, max_shift);
            let offset_z = (light_ray.z * proj_scale).clamp(-max_shift, max_shift);
            if !offset_x.is_finite() || !offset_z.is_finite() {
                continue;
            }

            let cx_cast = cx + offset_x * 0.58;
            let cz_cast = cz + offset_z * 0.58;

            let rx_ao = (hx * (0.90 + soft * 0.26)).max(0.14);
            let rz_ao = (hz * (0.90 + soft * 0.26)).max(0.14);

            let spread = 1.08 + soft * 0.78 + elevation * 0.26;
            let rx_soft = (hx * spread).max(0.20);
            let rz_soft = (hz * spread).max(0.20);

            let elev_fade = 1.0 / (1.0 + elevation * 0.55);
            let max_alpha = (clamped_opacity * elev_fade).clamp(0.0, 0.92);
            if max_alpha <= 0.004 {
                continue;
            }

            let ao_weight = (1.0 - elevation * 0.65).clamp(0.0, 1.0) * 0.56;
            let cast_exp = 1.55 + (1.0 - soft) * 1.90;

            let reach_x = rx_soft * 1.95 + offset_x.abs() + rx_ao * 0.5;
            let reach_z = rz_soft * 1.95 + offset_z.abs() + rz_ao * 0.5;
            let world_min_x = cx - reach_x;
            let world_max_x = cx + reach_x;
            let world_min_z = cz - reach_z;
            let world_max_z = cz + reach_z;
            let inv_rx_ao = 1.0 / rx_ao;
            let inv_rz_ao = 1.0 / rz_ao;
            let inv_rx_soft = 1.0 / rx_soft;
            let inv_rz_soft = 1.0 / rz_soft;
            if !world_min_x.is_finite()
                || !world_max_x.is_finite()
                || !world_min_z.is_finite()
                || !world_max_z.is_finite()
                || !inv_rx_ao.is_finite()
                || !inv_rz_ao.is_finite()
                || !inv_rx_soft.is_finite()
                || !inv_rz_soft.is_finite()
                || inv_rx_ao <= 0.0
                || inv_rz_ao <= 0.0
                || inv_rx_soft <= 0.0
                || inv_rz_soft <= 0.0
            {
                continue;
            }

            // Project 4 corners + 4 midpoints of the world shadow quad to get tight screen bounds.
            let sample_pts = [
                Vec3::new(world_min_x, ground_y, world_min_z),
                Vec3::new(world_max_x, ground_y, world_min_z),
                Vec3::new(world_min_x, ground_y, world_max_z),
                Vec3::new(world_max_x, ground_y, world_max_z),
                Vec3::new(cx, ground_y, world_min_z),
                Vec3::new(cx, ground_y, world_max_z),
                Vec3::new(world_min_x, ground_y, cz),
                Vec3::new(world_max_x, ground_y, cz),
            ];

            let mut behind_near = false;
            let mut local_min_x = f32::INFINITY;
            let mut local_max_x = f32::NEG_INFINITY;
            let mut local_min_y = f32::INFINITY;
            let mut local_max_y = f32::NEG_INFINITY;

            for pt in sample_pts {
                let clip = view_proj.mul_vec4(Vec4::from_vec3(pt, 1.0));
                if !clip.x.is_finite()
                    || !clip.y.is_finite()
                    || !clip.w.is_finite()
                    || clip.w <= camera.near.max(0.05)
                {
                    behind_near = true;
                    break;
                }
                let inv_w = 1.0 / clip.w;
                let sx = (clip.x * inv_w * 0.5 + 0.5) * w_f;
                let sy = (0.5 - clip.y * inv_w * 0.5) * h_f;
                if !sx.is_finite() || !sy.is_finite() {
                    behind_near = true;
                    break;
                }
                local_min_x = local_min_x.min(sx);
                local_max_x = local_max_x.max(sx);
                local_min_y = local_min_y.min(sy);
                local_max_y = local_max_y.max(sy);
            }

            if behind_near {
                s_min_x = 0;
                s_max_x = width;
                s_min_y = 0;
                s_max_y = height;
                any_visible = true;
            } else if local_max_x >= 0.0
                && local_min_x <= w_f
                && local_max_y >= 0.0
                && local_min_y <= h_f
            {
                let x0 = (local_min_x.floor().clamp(0.0, w_f) as u32).min(width);
                let x1 = (local_max_x.ceil().clamp(0.0, w_f) as u32)
                    .saturating_add(1)
                    .min(width);
                let y0 = (local_min_y.floor().clamp(0.0, h_f) as u32).min(height);
                let y1 = (local_max_y.ceil().clamp(0.0, h_f) as u32)
                    .saturating_add(1)
                    .min(height);
                if x0 < x1 && y0 < y1 {
                    s_min_x = s_min_x.min(x0);
                    s_max_x = s_max_x.max(x1);
                    s_min_y = s_min_y.min(y0);
                    s_max_y = s_max_y.max(y1);
                    any_visible = true;
                }
            }

            casters.push(PreparedShadowCaster {
                cx,
                cz,
                cx_cast,
                cz_cast,
                inv_rx_ao,
                inv_rz_ao,
                inv_rx_soft,
                inv_rz_soft,
                ao_weight,
                cast_exp,
                max_alpha,
                world_min_x,
                world_max_x,
                world_min_z,
                world_max_z,
            });
        }

        if casters.is_empty() || !any_visible || s_min_x >= s_max_x || s_min_y >= s_max_y {
            return None;
        }

        Some(Self {
            ground_y,
            eye: camera.position,
            cam_forward,
            cam_right_half_w: cam_right * half_w,
            cam_up_half_h: cam_up * half_h,
            near: camera.near,
            far: camera.far,
            inv_width: 1.0 / w_f,
            inv_height: 1.0 / h_f,
            screen_min_x: s_min_x,
            screen_max_x: s_max_x,
            screen_min_y: s_min_y,
            screen_max_y: s_max_y,
            casters,
        })
    }

    /// Evaluates the combined soft ground shadow alpha `[0.0, 0.92]` at normalized pixel center
    /// `(px_center, py_center)` in `[0..width, 0..height]` coordinates.
    #[inline]
    pub fn sample_shadow_alpha(&self, px_center: f32, py_center: f32) -> f32 {
        if !px_center.is_finite() || !py_center.is_finite() {
            return 0.0;
        }
        let ndc_x = px_center * self.inv_width * 2.0 - 1.0;
        let ndc_y = 1.0 - py_center * self.inv_height * 2.0;
        let ray_dir = self.cam_forward + self.cam_right_half_w * ndc_x + self.cam_up_half_h * ndc_y;

        if !ray_dir.is_finite() || ray_dir.y >= -1e-5 {
            return 0.0;
        }
        let t = (self.ground_y - self.eye.y) / ray_dir.y;
        if !t.is_finite() || t < self.near || t > self.far {
            return 0.0;
        }

        let hit_x = self.eye.x + ray_dir.x * t;
        let hit_z = self.eye.z + ray_dir.z * t;
        if !hit_x.is_finite() || !hit_z.is_finite() {
            return 0.0;
        }

        let mut transmittance = 1.0_f32;
        for c in &self.casters {
            if hit_x < c.world_min_x
                || hit_x > c.world_max_x
                || hit_z < c.world_min_z
                || hit_z > c.world_max_z
            {
                continue;
            }

            let dx_cast = (hit_x - c.cx_cast) * c.inv_rx_soft;
            let dz_cast = (hit_z - c.cz_cast) * c.inv_rz_soft;
            let d2_cast = dx_cast * dx_cast + dz_cast * dz_cast;
            let cast_term = if d2_cast.is_finite() && d2_cast < 3.6 {
                let win = 1.0 - smoothstep(2.4, 3.6, d2_cast);
                (-c.cast_exp * d2_cast).exp() * win * 0.74
            } else {
                0.0
            };

            let dx_ao = (hit_x - c.cx) * c.inv_rx_ao;
            let dz_ao = (hit_z - c.cz) * c.inv_rz_ao;
            let d2_ao = dx_ao * dx_ao + dz_ao * dz_ao;
            let ao_term = if d2_ao.is_finite() && d2_ao < 3.2 && c.ao_weight > 0.001 {
                let win = 1.0 - smoothstep(2.0, 3.2, d2_ao);
                (-2.35 * d2_ao).exp() * win * c.ao_weight
            } else {
                0.0
            };

            let obj_a = (cast_term + ao_term).min(1.0) * c.max_alpha;
            if obj_a.is_finite() && obj_a > 0.001 {
                transmittance *= 1.0 - obj_a;
            }
        }

        normalize_pos_zero((1.0 - transmittance).clamp(0.0, 0.92))
    }

    /// Composites the transparent-background soft ground shadow BEHIND the already-rendered 3D
    /// foreground pixels (`fg OVER (0, 0, 0, shadow_alpha)`), preserving 100% transparency outside
    /// the soft shadow and smoothly showing through antialiased edges and translucent glass.
    pub fn composite_under_transparent_rgba(
        &self,
        out_pixels: &mut [u8],
        width: u32,
        alpha_mode: AlphaMode,
    ) {
        let out_w = width as usize;
        let Some(row_stride) = out_w.checked_mul(4) else {
            return;
        };
        if row_stride == 0 {
            return;
        }
        let max_rows = out_pixels.len() / row_stride;
        let y_start = (self.screen_min_y as usize).min(max_rows);
        let y_end = (self.screen_max_y as usize).min(max_rows);
        let x_start = (self.screen_min_x as usize).min(out_w);
        let x_end = (self.screen_max_x as usize).min(out_w);
        if y_start >= y_end || x_start >= x_end {
            return;
        }
        const INV_255: f32 = 1.0 / 255.0;

        for oy in y_start..y_end {
            let py_center = oy as f32 + 0.5;
            let row_base = oy * row_stride;

            for ox in x_start..x_end {
                let idx = row_base + ox * 4;
                let fg_a_u8 = out_pixels[idx + 3];
                // Opaque 3D model pixels completely occlude the shadow underneath.
                if fg_a_u8 == 255 {
                    continue;
                }

                let shadow_a = self.sample_shadow_alpha(ox as f32 + 0.5, py_center);
                if !shadow_a.is_finite() || shadow_a <= 0.002 {
                    continue;
                }

                if fg_a_u8 == 0 {
                    // Pure transparent shadow catcher pixel: RGB = (0, 0, 0), Alpha = shadow_a.
                    out_pixels[idx] = 0;
                    out_pixels[idx + 1] = 0;
                    out_pixels[idx + 2] = 0;
                    out_pixels[idx + 3] = float_to_u8(shadow_a);
                } else {
                    // Translucent glass or AA edge over shadow: exact Porter-Duff `fg OVER shadow`.
                    let fg_a = f32::from(fg_a_u8) * INV_255;
                    let out_a = (fg_a + shadow_a * (1.0 - fg_a)).clamp(0.0, 1.0);
                    match alpha_mode {
                        AlphaMode::Premultiplied => {
                            // Shadow RGB is 0, so premultiplied foreground RGB stays unchanged!
                            out_pixels[idx + 3] = float_to_u8(out_a);
                        }
                        AlphaMode::Straight => {
                            if out_a > 1e-5 {
                                let scale = fg_a / out_a;
                                out_pixels[idx] =
                                    float_to_u8(f32::from(out_pixels[idx]) * INV_255 * scale);
                                out_pixels[idx + 1] =
                                    float_to_u8(f32::from(out_pixels[idx + 1]) * INV_255 * scale);
                                out_pixels[idx + 2] =
                                    float_to_u8(f32::from(out_pixels[idx + 2]) * INV_255 * scale);
                                out_pixels[idx + 3] = float_to_u8(out_a);
                            }
                        }
                    }
                }
            }
        }
    }
}
