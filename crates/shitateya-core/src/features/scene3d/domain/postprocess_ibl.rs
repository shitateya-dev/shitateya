//! Pure-domain 3D post-processing & procedural studio IBL engine.
//!
//! Provides zero-dependency, deterministic, MIT-clean implementations of:
//! 1. Hemisphere Screen-Space Ambient Occlusion (SSAO) with deterministic Halton /
//!    golden-angle kernel sampling, normal-aligned TBN frame rotation, range checking
//!    (zero dark halo across foreground/background step edges), and depth+normal-aware
//!    bilateral smoothing.
//! 2. Procedural studio HDR Image-Based Lighting (IBL) with 5 commercial HDR presets
//!    (`StudioIblPreset`), optional custom directional light lobes, Y-axis rotation,
//!    Schlick Fresnel, energy-conserving roughness-driven split-sum BRDF, and AO
//!    multiplication. Coexists beside the lightweight O(1) per-pixel `studio_lighting.rs`
//!    (`StudioEnvPreset`) without altering existing rasterizer paths.
//! 3. HDR soft-knee threshold bloom (alpha-weighted multi-stage separable Gaussian
//!    pyramid) and filmic tone mapping (`AcesFilmic` Narkowicz fit, `Reinhard`,
//!    Khronos PBR `Neutral`) with exposure compensation, exact IEC 61966-2-1 sRGB
//!    OETF conversion, strict Straight Alpha isolation, and detailed frame statistics.

use crate::features::scene3d::domain::math::{float_to_u8, linear_to_srgb, Vec3};
use crate::features::scene3d::domain::scene::Scene3DError;

/// Maximum allowed pixel count (`4096 x 4096`) for post-processing buffers to prevent OOM.
pub const MAX_POSTPROCESS_PIXELS: usize = 16_777_216;
/// Maximum allowed custom directional lobes composited into an IBL evaluation.
pub const MAX_IBL_CUSTOM_LOBES: usize = 16;

const GOLDEN_ANGLE_RAD: f32 = 2.399_963_2;
const TAU: f32 = std::f32::consts::TAU;
const DEFAULT_FOV_TAN_HALF: f32 = 0.577_350_26; // tan(30 deg) => 60 deg vertical FOV

#[inline]
fn norm_pos_zero(v: f32) -> f32 {
    if v == 0.0 {
        0.0
    } else {
        v
    }
}

#[inline]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    if !edge0.is_finite() || !edge1.is_finite() || !x.is_finite() || edge1 <= edge0 {
        return 0.0;
    }
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    norm_pos_zero(t * t * (3.0 - 2.0 * t))
}

#[inline]
fn validate_dimensions(width: u32, height: u32) -> Result<usize, Scene3DError> {
    if width == 0 || height == 0 {
        return Err(Scene3DError::InvalidConfig(format!(
            "buffer dimensions ({width}x{height}) must be strictly positive"
        )));
    }
    let w = width as usize;
    let h = height as usize;
    let pixel_count = w.checked_mul(h).ok_or_else(|| {
        Scene3DError::InvalidConfig(format!(
            "buffer dimensions ({width}x{height}) overflow pixel count"
        ))
    })?;
    if pixel_count > MAX_POSTPROCESS_PIXELS {
        return Err(Scene3DError::InvalidConfig(format!(
            "buffer pixel count ({pixel_count}) exceeds MAX_POSTPROCESS_PIXELS ({MAX_POSTPROCESS_PIXELS})"
        )));
    }
    Ok(pixel_count)
}

#[inline]
fn halton(mut index: u32, base: u32) -> f32 {
    let mut f = 1.0_f32;
    let mut r = 0.0_f32;
    let b = base as f32;
    while index > 0 {
        f /= b;
        r += f * ((index % base) as f32);
        index /= base;
    }
    r
}

#[inline]
fn interleaved_gradient_noise(x: u32, y: u32) -> f32 {
    let v = (0.067_110_56_f64 * f64::from(x) + 0.005_837_15_f64 * f64::from(y)).fract();
    (52.982_918_9_f64 * v).fract() as f32
}

#[inline]
fn sanitize_nonneg_rgb(rgb: [f32; 3]) -> [f32; 3] {
    [
        if rgb[0].is_finite() && rgb[0] > 0.0 {
            rgb[0]
        } else {
            0.0
        },
        if rgb[1].is_finite() && rgb[1] > 0.0 {
            rgb[1]
        } else {
            0.0
        },
        if rgb[2].is_finite() && rgb[2] > 0.0 {
            rgb[2]
        } else {
            0.0
        },
    ]
}

#[inline]
fn rec709_luminance(rgb: [f32; 3]) -> f32 {
    let l = 0.2126_f64 * f64::from(rgb[0])
        + 0.7152_f64 * f64::from(rgb[1])
        + 0.0722_f64 * f64::from(rgb[2]);
    if !l.is_finite() || l <= 0.0 {
        return 0.0;
    }
    if l >= f64::from(f32::MAX) {
        return f32::MAX;
    }
    norm_pos_zero(l as f32)
}

// ============================================================================
// 1. Deterministic Hemisphere SSAO & Depth/Normal-Aware Bilateral Blur
// ============================================================================

/// Configuration for deterministic hemisphere Screen-Space Ambient Occlusion (SSAO).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SsaoConfig {
    /// Sampling kernel radius in screen pixels `[1.0, 64.0]`.
    pub radius_px: f32,
    /// Cosine-angle occlusion bias suppressing flat/grazing self-occlusion `[0.0, 10.0]`.
    pub bias: f32,
    /// Occlusion contrast exponent `[0.1, 8.0]`.
    pub power: f32,
    /// Number of deterministic Halton/golden-angle hemisphere samples per pixel `[4, 64]`.
    pub sample_count: u32,
    /// Depth difference cutoff beyond which occlusion falls smoothly to exact `0.0` `(0.0, 10_000.0]`.
    pub range_check_depth: f32,
    /// Radius of the depth/normal-aware bilateral smoothing filter (`0` disables blur) `[0, 6]`.
    pub bilateral_blur_radius: u32,
}

impl Default for SsaoConfig {
    fn default() -> Self {
        Self {
            radius_px: 8.0,
            bias: 0.05,
            power: 1.5,
            sample_count: 24,
            range_check_depth: 2.0,
            bilateral_blur_radius: 2,
        }
    }
}

impl SsaoConfig {
    /// Validates all SSAO configuration bounds and finiteness.
    pub fn validate(&self) -> Result<(), Scene3DError> {
        if !self.radius_px.is_finite() || !(1.0..=64.0).contains(&self.radius_px) {
            return Err(Scene3DError::InvalidConfig(format!(
                "ssao.radius_px ({}) must be finite and within [1.0, 64.0]",
                self.radius_px
            )));
        }
        if !self.bias.is_finite() || !(0.0..=10.0).contains(&self.bias) {
            return Err(Scene3DError::InvalidConfig(format!(
                "ssao.bias ({}) must be finite and within [0.0, 10.0]",
                self.bias
            )));
        }
        if !self.power.is_finite() || !(0.1..=8.0).contains(&self.power) {
            return Err(Scene3DError::InvalidConfig(format!(
                "ssao.power ({}) must be finite and within [0.1, 8.0]",
                self.power
            )));
        }
        if !(4..=64).contains(&self.sample_count) {
            return Err(Scene3DError::InvalidConfig(format!(
                "ssao.sample_count ({}) must be within 4..=64",
                self.sample_count
            )));
        }
        if !self.range_check_depth.is_finite()
            || self.range_check_depth <= 0.0
            || self.range_check_depth > 10_000.0
        {
            return Err(Scene3DError::InvalidConfig(format!(
                "ssao.range_check_depth ({}) must be finite and within (0.0, 10_000.0]",
                self.range_check_depth
            )));
        }
        if self.bilateral_blur_radius > 6 {
            return Err(Scene3DError::InvalidConfig(format!(
                "ssao.bilateral_blur_radius ({}) must be within 0..=6",
                self.bilateral_blur_radius
            )));
        }
        Ok(())
    }
}

fn build_hemisphere_kernel(sample_count: u32) -> Vec<[f32; 4]> {
    let n = sample_count as usize;
    let mut kernel = Vec::with_capacity(n);
    for i in 0..n {
        let u1 = halton((i as u32) + 1, 2);
        let u2 = halton((i as u32) + 1, 3);
        let phi = (i as f32) * GOLDEN_ANGLE_RAD + u2 * (TAU / (n.max(1) as f32));
        // Cosine-weighted hemisphere concentrated near surface crease.
        let cos_theta = (1.0 - u1).max(0.0).sqrt();
        let sin_theta = u1.clamp(0.0, 1.0).sqrt();
        let lx = sin_theta * phi.cos();
        let ly = sin_theta * phi.sin();
        let lz = cos_theta;
        let t = (i as f32 + 0.5) / (n as f32);
        // Quadratic radial clustering keeps more samples close to 90-degree corners.
        let r_frac = 0.15 + 0.85 * (t * t);
        kernel.push([lx, ly, lz, r_frac]);
    }
    kernel
}

fn validate_ssao_inputs(
    depth: &[f32],
    normals: &[[f32; 3]],
    width: u32,
    height: u32,
    config: &SsaoConfig,
) -> Result<usize, Scene3DError> {
    let pixel_count = validate_dimensions(width, height)?;
    config.validate()?;
    if depth.len() != pixel_count {
        return Err(Scene3DError::InvalidConfig(format!(
            "ssao depth length ({}) does not match width*height ({pixel_count})",
            depth.len()
        )));
    }
    if normals.len() != pixel_count {
        return Err(Scene3DError::InvalidConfig(format!(
            "ssao normals length ({}) does not match width*height ({pixel_count})",
            normals.len()
        )));
    }
    for (idx, (&d, &n)) in depth.iter().zip(normals.iter()).enumerate() {
        if !n[0].is_finite() || !n[1].is_finite() || !n[2].is_finite() {
            return Err(Scene3DError::InvalidConfig(format!(
                "ssao normal at pixel {idx} contains non-finite component"
            )));
        }
        if d == f32::INFINITY {
            // Repository background mask convention (matches `dof.rs`). Zero-length normals allowed.
            continue;
        }
        if !d.is_finite() || d <= 0.0 {
            return Err(Scene3DError::InvalidConfig(format!(
                "ssao depth at pixel {idx} ({d}) must be strictly positive finite or +Infinity"
            )));
        }
        let len_sq = f64::from(n[0]) * f64::from(n[0])
            + f64::from(n[1]) * f64::from(n[1])
            + f64::from(n[2]) * f64::from(n[2]);
        if !len_sq.is_finite() || len_sq <= 1e-12 {
            return Err(Scene3DError::InvalidConfig(format!(
                "ssao normal at foreground pixel {idx} has zero length"
            )));
        }
    }
    Ok(pixel_count)
}

#[inline]
fn normalize_view_normal(n: [f32; 3]) -> Vec3 {
    Vec3::new(n[0], n[1], n[2]).normalize_or(Vec3::UNIT_Z)
}

#[inline]
fn build_rotated_tbn(normal: Vec3, angle_rad: f32) -> (Vec3, Vec3) {
    let helper = if normal.z.abs() < 0.9 {
        Vec3::UNIT_Z
    } else {
        Vec3::UNIT_X
    };
    let t0 = helper.cross(normal).normalize_or(Vec3::UNIT_X);
    let b0 = normal.cross(t0).normalize_or(Vec3::UNIT_Y);
    let (s, c) = angle_rad.sin_cos();
    let t = (t0 * c + b0 * s).normalize_or(t0);
    let b = normal.cross(t).normalize_or(b0);
    (t, b)
}

/// Computes a deterministic Screen-Space Ambient Occlusion (SSAO) buffer in `[0.0, 1.0]`.
///
/// Depth convention:
/// - Positive finite linear view-space distance (`> 0.0`, increasing away from camera).
/// - `f32::INFINITY` marks uncovered background/sky pixels (matches `dof.rs`).
///   Background pixels always output exact `1.0`, never occlude foreground, and allow
///   finite zero-length normals such as `[0.0, 0.0, 0.0]`.
///
/// View-space coordinate convention:
/// - Right-handed camera (`+X` right, `+Y` up, `+Z` toward viewer), standard 60° vertical FOV
///   pinhole metric `px_to_world = z_c / (0.8660254 * min(width, height))`.
pub fn compute_ssao_buffer(
    depth: &[f32],
    normals: &[[f32; 3]],
    width: u32,
    height: u32,
    config: &SsaoConfig,
) -> Result<Vec<f32>, Scene3DError> {
    let pixel_count = validate_ssao_inputs(depth, normals, width, height, config)?;
    let w = width as usize;
    let h = height as usize;
    let max_x = (w - 1) as i32;
    let max_y = (h - 1) as i32;

    let mut unit_normals = Vec::with_capacity(pixel_count);
    for (&d, &n) in depth.iter().zip(normals.iter()) {
        if d.is_finite() {
            unit_normals.push(normalize_view_normal(n));
        } else {
            unit_normals.push(Vec3::ZERO);
        }
    }

    let kernel = build_hemisphere_kernel(config.sample_count);
    let inv_samples = 1.0 / (kernel.len() as f32);
    let focal_px = (w.min(h) as f32 * 0.5 / DEFAULT_FOV_TAN_HALF).max(1.0);
    let inv_focal = 1.0 / focal_px;
    let cx_px = w as f32 * 0.5;
    let cy_px = h as f32 * 0.5;
    let range_half = config.range_check_depth * 0.5;
    let range_full = config.range_check_depth;

    let mut raw_ao = vec![1.0_f32; pixel_count];

    for py in 0..h {
        let row = py * w;
        let uy_c = (cy_px - py as f32) * inv_focal;
        for px in 0..w {
            let idx = row + px;
            let z_c = depth[idx];
            if !z_c.is_finite() {
                raw_ao[idx] = 1.0;
                continue;
            }
            let n = unit_normals[idx];
            let rot_angle = interleaved_gradient_noise(px as u32, py as u32) * TAU;
            let (tangent, bitangent) = build_rotated_tbn(n, rot_angle);
            // Exact pinhole 3D view-space position of center pixel (`+X` right, `+Y` up, `-Z` into screen).
            let p_cx = ((px as f32 - cx_px) * inv_focal) * z_c;
            let p_cy = uy_c * z_c;
            let p_cz = -z_c;

            let mut occ_sum = 0.0_f32;
            for s in &kernel {
                let dir = tangent * s[0] + bitangent * s[1] + n * s[2];
                let step_r = (config.radius_px * s[3]).max(1.0);
                // Ensure tangent-aligned sample steps at least 1 pixel when direction has planar component.
                let off_x = dir.x * step_r;
                let off_y = -dir.y * step_r;
                let dx_i = off_x.round() as i32;
                let dy_i = off_y.round() as i32;
                let (dx_i, dy_i) = if dx_i == 0 && dy_i == 0 {
                    let planar_len = (off_x * off_x + off_y * off_y).sqrt();
                    if planar_len > 1e-4 {
                        (
                            (off_x / planar_len).round() as i32,
                            (off_y / planar_len).round() as i32,
                        )
                    } else {
                        continue;
                    }
                } else {
                    (dx_i, dy_i)
                };
                if dx_i == 0 && dy_i == 0 {
                    continue;
                }
                let sx = (px as i32 + dx_i).clamp(0, max_x) as usize;
                let sy = (py as i32 + dy_i).clamp(0, max_y) as usize;
                if sx == px && sy == py {
                    continue;
                }
                let q_idx = sy * w + sx;
                let z_q = depth[q_idx];
                if !z_q.is_finite() {
                    continue;
                }
                let abs_diff = (z_c - z_q).abs();
                if abs_diff >= range_full {
                    continue;
                }
                // Exact pinhole 3D view-space displacement `p_q - p_c` eliminates slanted-plane self-occlusion.
                let p_qx = ((sx as f32 - cx_px) * inv_focal) * z_q;
                let p_qy = ((cy_px - sy as f32) * inv_focal) * z_q;
                let p_qz = -z_q;
                let v = Vec3::new(p_qx - p_cx, p_qy - p_cy, p_qz - p_cz);
                let dist_sq = v.length_sq();
                if !dist_sq.is_finite() || dist_sq <= 1e-12 {
                    continue;
                }
                let dist = dist_sq.sqrt();
                let cos_theta = n.dot(v) / dist;
                let contrib = (cos_theta - config.bias).max(0.0);
                if contrib <= 0.0 {
                    continue;
                }
                // Exact 0.0 cutoff at |z_c - z_q| >= range_check_depth eliminates step-edge black halos.
                let range_weight = 1.0 - smoothstep(range_half, range_full, abs_diff);
                occ_sum += contrib * range_weight;
            }

            let raw = (1.0 - occ_sum * inv_samples * 2.0).clamp(0.0, 1.0);
            raw_ao[idx] = norm_pos_zero(raw.powf(config.power).clamp(0.0, 1.0));
        }
    }

    if config.bilateral_blur_radius == 0 {
        return Ok(raw_ao);
    }

    Ok(apply_bilateral_ao_blur(
        &raw_ao,
        depth,
        &unit_normals,
        w,
        h,
        config.bilateral_blur_radius as i32,
        config.range_check_depth,
    ))
}

fn apply_bilateral_ao_blur(
    raw_ao: &[f32],
    depth: &[f32],
    unit_normals: &[Vec3],
    w: usize,
    h: usize,
    radius: i32,
    range_check_depth: f32,
) -> Vec<f32> {
    let mut out = vec![1.0_f32; raw_ao.len()];
    let sigma_s = ((radius as f32) * 0.65).max(0.75);
    let inv_two_sigma_s2 = 0.5 / (sigma_s * sigma_s);
    let sigma_d = (range_check_depth * 0.25).max(1e-4);
    let inv_sigma_d2 = 1.0 / (sigma_d * sigma_d);
    let max_depth_diff = range_check_depth * 0.5;
    let max_x = (w - 1) as i32;
    let max_y = (h - 1) as i32;

    for py in 0..h {
        let row = py * w;
        for px in 0..w {
            let idx = row + px;
            let z_c = depth[idx];
            if !z_c.is_finite() {
                out[idx] = 1.0;
                continue;
            }
            let n_c = unit_normals[idx];
            let mut sum = 0.0_f32;
            let mut weight_sum = 0.0_f32;

            for dy in -radius..=radius {
                let sy = (py as i32 + dy).clamp(0, max_y) as usize;
                let s_row = sy * w;
                for dx in -radius..=radius {
                    let sx = (px as i32 + dx).clamp(0, max_x) as usize;
                    let q_idx = s_row + sx;
                    let z_q = depth[q_idx];
                    if !z_q.is_finite() {
                        continue;
                    }
                    let dz = (z_c - z_q).abs();
                    if dz > max_depth_diff {
                        continue;
                    }
                    let n_q = unit_normals[q_idx];
                    let ndot = n_c.dot(n_q).max(0.0);
                    let w_n = ndot * ndot;
                    let w_n = w_n * w_n * w_n * w_n; // powi(8): preserves crisp 90-deg edges
                    if w_n <= 1e-4 {
                        continue;
                    }
                    let r2 = (dx * dx + dy * dy) as f32;
                    let w_s = (-r2 * inv_two_sigma_s2).exp();
                    let w_d = (-(dz * dz) * inv_sigma_d2).exp();
                    let w_tot = w_s * w_d * w_n;
                    sum += raw_ao[q_idx] * w_tot;
                    weight_sum += w_tot;
                }
            }

            out[idx] = if weight_sum > 1e-8 && sum.is_finite() {
                norm_pos_zero((sum / weight_sum).clamp(0.0, 1.0))
            } else {
                raw_ao[idx]
            };
        }
    }
    out
}

// ============================================================================
// 2. Procedural Studio HDR IBL & Roughness-Dependent PBR Evaluation
// ============================================================================

/// Procedural studio HDR environment presets for PBR Image-Based Lighting.
///
/// Distinct from `studio_lighting::StudioEnvPreset` (legacy lightweight O(1) rasterizer path).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StudioIblPreset {
    StudioSoftbox,
    GoldenHour,
    CyberpunkNeon,
    OvercastSky,
    NoirKey,
}

impl StudioIblPreset {
    /// Returns all 5 studio IBL presets in canonical order.
    pub const fn all() -> [Self; 5] {
        [
            Self::StudioSoftbox,
            Self::GoldenHour,
            Self::CyberpunkNeon,
            Self::OvercastSky,
            Self::NoirKey,
        ]
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::StudioSoftbox => "studio_softbox",
            Self::GoldenHour => "golden_hour",
            Self::CyberpunkNeon => "cyberpunk_neon",
            Self::OvercastSky => "overcast_sky",
            Self::NoirKey => "noir_key",
        }
    }
}

/// Optional custom directional light lobe composited with the studio HDR environment.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CustomDirectionalLobe {
    /// Direction pointing FROM the surface TOWARD the light source (must be non-zero finite).
    pub direction: [f32; 3],
    /// Linear HDR radiance color (each component finite and `>= 0.0`).
    pub color_rgb: [f32; 3],
    /// Angular softness in `[0.01, 1.0]` (`0.01`: crisp pinpoint, `1.0`: wide wrap lobe).
    pub angular_softness: f32,
}

impl CustomDirectionalLobe {
    pub fn validate(&self) -> Result<(), Scene3DError> {
        if !self.direction.iter().all(|v| v.is_finite()) {
            return Err(Scene3DError::InvalidConfig(
                "ibl custom lobe direction must be finite".to_string(),
            ));
        }
        let d = Vec3::new(self.direction[0], self.direction[1], self.direction[2]);
        if d.normalize().is_none() {
            return Err(Scene3DError::InvalidConfig(
                "ibl custom lobe direction must be non-zero".to_string(),
            ));
        }
        if !self.color_rgb.iter().all(|v| v.is_finite() && *v >= 0.0) {
            return Err(Scene3DError::InvalidConfig(
                "ibl custom lobe color_rgb must be finite and non-negative".to_string(),
            ));
        }
        if !self.angular_softness.is_finite() || !(0.01..=1.0).contains(&self.angular_softness) {
            return Err(Scene3DError::InvalidConfig(format!(
                "ibl custom lobe angular_softness ({}) must be finite and within [0.01, 1.0]",
                self.angular_softness
            )));
        }
        Ok(())
    }
}

/// Configuration for procedural studio IBL lighting.
#[derive(Debug, Clone, PartialEq)]
pub struct IblConfig {
    pub preset: StudioIblPreset,
    /// Environment intensity multiplier `[0.0, 16.0]`.
    pub intensity: f32,
    /// Y-axis environment rotation in radians (finite).
    pub rotation_rad: f32,
    /// Optional custom directional lobes composited into diffuse SH and specular prefilter.
    pub custom_lobes: Vec<CustomDirectionalLobe>,
}

impl Default for IblConfig {
    fn default() -> Self {
        Self {
            preset: StudioIblPreset::StudioSoftbox,
            intensity: 1.0,
            rotation_rad: 0.0,
            custom_lobes: Vec::new(),
        }
    }
}

impl IblConfig {
    pub fn validate(&self) -> Result<(), Scene3DError> {
        if !self.intensity.is_finite() || !(0.0..=16.0).contains(&self.intensity) {
            return Err(Scene3DError::InvalidConfig(format!(
                "ibl.intensity ({}) must be finite and within [0.0, 16.0]",
                self.intensity
            )));
        }
        if !self.rotation_rad.is_finite() {
            return Err(Scene3DError::InvalidConfig(format!(
                "ibl.rotation_rad ({}) must be finite",
                self.rotation_rad
            )));
        }
        if self.custom_lobes.len() > MAX_IBL_CUSTOM_LOBES {
            return Err(Scene3DError::InvalidConfig(format!(
                "ibl.custom_lobes len ({}) exceeds MAX_IBL_CUSTOM_LOBES ({MAX_IBL_CUSTOM_LOBES})",
                self.custom_lobes.len()
            )));
        }
        for lobe in &self.custom_lobes {
            lobe.validate()?;
        }
        Ok(())
    }
}

/// Material and geometric surface parameters for PBR IBL evaluation.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct IblSurfaceParams {
    pub normal: [f32; 3],
    /// Unit-normalizable vector pointing FROM the surface TOWARD the camera.
    pub view_dir: [f32; 3],
    /// Linear base albedo `[0.0, 1.0]^3`.
    pub albedo: [f32; 3],
    /// Metalness `[0.0, 1.0]`.
    pub metallic: f32,
    /// Perceptual roughness `[0.0, 1.0]`.
    pub roughness: f32,
    /// Ambient occlusion factor `[0.0, 1.0]`.
    pub ao: f32,
}

impl IblSurfaceParams {
    fn validate_and_normalize(&self) -> Result<(Vec3, Vec3), Scene3DError> {
        if !self.normal.iter().all(|v| v.is_finite()) {
            return Err(Scene3DError::InvalidConfig(
                "ibl surface normal must be finite".to_string(),
            ));
        }
        if !self.view_dir.iter().all(|v| v.is_finite()) {
            return Err(Scene3DError::InvalidConfig(
                "ibl surface view_dir must be finite".to_string(),
            ));
        }
        let n = Vec3::new(self.normal[0], self.normal[1], self.normal[2])
            .normalize()
            .ok_or_else(|| {
                Scene3DError::InvalidConfig("ibl surface normal must be non-zero".to_string())
            })?;
        let v = Vec3::new(self.view_dir[0], self.view_dir[1], self.view_dir[2])
            .normalize()
            .ok_or_else(|| {
                Scene3DError::InvalidConfig("ibl surface view_dir must be non-zero".to_string())
            })?;
        if !self
            .albedo
            .iter()
            .all(|c| c.is_finite() && (0.0..=1.0).contains(c))
        {
            return Err(Scene3DError::InvalidConfig(
                "ibl surface albedo channels must be finite and within [0.0, 1.0]".to_string(),
            ));
        }
        if !self.metallic.is_finite() || !(0.0..=1.0).contains(&self.metallic) {
            return Err(Scene3DError::InvalidConfig(format!(
                "ibl surface metallic ({}) must be finite and within [0.0, 1.0]",
                self.metallic
            )));
        }
        if !self.roughness.is_finite() || !(0.0..=1.0).contains(&self.roughness) {
            return Err(Scene3DError::InvalidConfig(format!(
                "ibl surface roughness ({}) must be finite and within [0.0, 1.0]",
                self.roughness
            )));
        }
        if !self.ao.is_finite() || !(0.0..=1.0).contains(&self.ao) {
            return Err(Scene3DError::InvalidConfig(format!(
                "ibl surface ao ({}) must be finite and within [0.0, 1.0]",
                self.ao
            )));
        }
        Ok((n, v))
    }
}

#[inline]
fn rotate_y(dir: Vec3, angle_rad: f32) -> Vec3 {
    let reduced = f64::from(angle_rad).rem_euclid(std::f64::consts::TAU);
    let (s, c) = reduced.sin_cos();
    let (s, c) = (s as f32, c as f32);
    // Rotating environment by +angle means sampling original env at -angle.
    Vec3::new(dir.x * c - dir.z * s, dir.y, dir.x * s + dir.z * c)
}

#[inline]
fn softbox_lobe(dir: Vec3, center: Vec3, half_cos: f32, roughness: f32) -> f32 {
    let c = center.normalize_or(Vec3::UNIT_Y);
    let dot = dir.dot(c).clamp(-1.0, 1.0);
    // Mirror (r=0.05) gets razor-sharp high-peak highlight; matte (r=0.95) spreads smoothly.
    let soft = 0.03 + roughness * roughness * 0.85;
    let shape = smoothstep(half_cos - soft, half_cos + soft * 0.25, dot);
    // Approximate energy conservation: narrower peak has higher radiance, wide lobe softens.
    let peak_gain = 1.0 / (0.18 + roughness * roughness * 2.4);
    shape * peak_gain
}

fn eval_preset_env_raw(preset: StudioIblPreset, dir: Vec3, roughness: f32) -> Vec3 {
    let d = dir.normalize_or(Vec3::UNIT_Y);
    let r = roughness.clamp(0.02, 1.0);
    let y = d.y.clamp(-1.0, 1.0);
    let sky_t = smoothstep(-0.2, 0.8, y);

    match preset {
        StudioIblPreset::StudioSoftbox => {
            let floor = Vec3::new(0.04, 0.045, 0.055);
            let horizon = Vec3::new(0.14, 0.16, 0.20);
            let ceil = Vec3::new(0.26, 0.29, 0.34);
            let base = if y >= 0.0 {
                horizon.lerp(ceil, sky_t)
            } else {
                floor.lerp(horizon, smoothstep(-0.7, 0.0, y))
            };
            let top = softbox_lobe(d, Vec3::new(0.08, 0.94, 0.32), 0.86, r);
            let key = softbox_lobe(d, Vec3::new(-0.74, 0.36, 0.56), 0.88, r);
            let fill = softbox_lobe(d, Vec3::new(0.80, 0.24, 0.54), 0.89, r);
            let rim = softbox_lobe(d, Vec3::new(-0.18, 0.45, -0.87), 0.90, r);
            base + Vec3::new(1.55, 1.58, 1.66) * top
                + Vec3::new(1.30, 1.22, 1.12) * key
                + Vec3::new(0.95, 1.08, 1.26) * fill
                + Vec3::new(0.75, 0.82, 0.96) * rim
        }
        StudioIblPreset::GoldenHour => {
            let ground = Vec3::new(0.18, 0.09, 0.04);
            let horizon = Vec3::new(0.76, 0.32, 0.10);
            let zenith = Vec3::new(0.11, 0.12, 0.28);
            let base = if y >= 0.0 {
                horizon.lerp(zenith, smoothstep(0.05, 0.85, y))
            } else {
                ground.lerp(horizon * 0.65, smoothstep(-0.65, 0.0, y))
            };
            let sun = softbox_lobe(d, Vec3::new(0.68, 0.24, 0.69), 0.92, r);
            let glow = softbox_lobe(d, Vec3::new(0.32, 0.18, 0.93), 0.65, r);
            let bounce = softbox_lobe(d, Vec3::new(-0.75, 0.28, 0.59), 0.82, r);
            base + Vec3::new(2.35, 1.05, 0.22) * sun
                + Vec3::new(0.85, 0.40, 0.12) * glow
                + Vec3::new(0.36, 0.16, 0.22) * bounce
        }
        StudioIblPreset::CyberpunkNeon => {
            let dark_floor = Vec3::new(0.015, 0.018, 0.045);
            let dark_sky = Vec3::new(0.025, 0.025, 0.095);
            let base = dark_floor.lerp(dark_sky, smoothstep(-0.5, 0.6, y));
            let cyan = softbox_lobe(d, Vec3::new(-0.78, 0.22, 0.59), 0.87, r);
            let magenta = softbox_lobe(d, Vec3::new(0.78, 0.20, 0.59), 0.87, r);
            let uv_top = softbox_lobe(d, Vec3::new(0.0, 0.88, 0.47), 0.88, r);
            base + Vec3::new(0.08, 1.95, 2.55) * cyan
                + Vec3::new(2.45, 0.14, 1.90) * magenta
                + Vec3::new(0.55, 0.18, 1.50) * uv_top
        }
        StudioIblPreset::OvercastSky => {
            // Broad, low-contrast neutral luminous dome with soft diffused zenith.
            let ground = Vec3::new(0.28, 0.29, 0.30);
            let horizon = Vec3::new(0.56, 0.60, 0.66);
            let zenith = Vec3::new(0.68, 0.74, 0.84);
            let base = if y >= 0.0 {
                horizon.lerp(zenith, smoothstep(0.0, 0.9, y))
            } else {
                ground.lerp(horizon, smoothstep(-0.8, 0.0, y))
            };
            let cloud_glow = softbox_lobe(d, Vec3::new(0.10, 0.95, 0.28), 0.35, r.max(0.55));
            base + Vec3::new(0.14, 0.15, 0.17) * cloud_glow
        }
        StudioIblPreset::NoirKey => {
            // High-contrast dark studio with one sharp side key and subtle cool rim.
            let base = Vec3::new(0.012, 0.012, 0.016);
            let key = softbox_lobe(d, Vec3::new(0.65, 0.58, 0.49), 0.93, r);
            let rim = softbox_lobe(d, Vec3::new(-0.78, 0.30, -0.55), 0.92, r);
            base + Vec3::new(2.60, 2.50, 2.35) * key + Vec3::new(0.28, 0.34, 0.44) * rim
        }
    }
}

fn eval_preset_diffuse_sh(preset: StudioIblPreset, normal: Vec3) -> Vec3 {
    let n = normal.normalize_or(Vec3::UNIT_Y);
    let y_t = (n.y * 0.5 + 0.5).clamp(0.0, 1.0);
    let x_t = (n.x * 0.5 + 0.5).clamp(0.0, 1.0);
    match preset {
        StudioIblPreset::StudioSoftbox => {
            Vec3::new(0.14, 0.15, 0.18).lerp(Vec3::new(0.66, 0.70, 0.76), y_t)
        }
        StudioIblPreset::GoldenHour => {
            let cool = Vec3::new(0.20, 0.17, 0.32);
            let warm = Vec3::new(0.86, 0.42, 0.16);
            let side = cool.lerp(warm, x_t);
            Vec3::new(0.18, 0.10, 0.06).lerp(side, 0.3 + 0.7 * y_t)
        }
        StudioIblPreset::CyberpunkNeon => {
            let cyan = Vec3::new(0.06, 0.58, 0.78);
            let magenta = Vec3::new(0.76, 0.10, 0.62);
            cyan.lerp(magenta, x_t) * (0.35 + 0.65 * y_t)
        }
        StudioIblPreset::OvercastSky => {
            Vec3::new(0.30, 0.31, 0.33).lerp(Vec3::new(0.68, 0.72, 0.80), y_t)
        }
        StudioIblPreset::NoirKey => {
            let dark = Vec3::new(0.02, 0.02, 0.028);
            let key_side = Vec3::new(0.48, 0.46, 0.42);
            let key_ndotl = n
                .dot(Vec3::new(0.65, 0.58, 0.49).normalize_or(Vec3::UNIT_Y))
                .max(0.0);
            dark + key_side * (key_ndotl * 0.85)
        }
    }
}

fn eval_custom_lobes_specular(lobes: &[CustomDirectionalLobe], dir: Vec3, roughness: f32) -> Vec3 {
    let mut sum = Vec3::ZERO;
    for lobe in lobes {
        let l_dir = Vec3::new(lobe.direction[0], lobe.direction[1], lobe.direction[2])
            .normalize_or(Vec3::UNIT_Y);
        let eff_r = (roughness.powi(2) + lobe.angular_softness.powi(2))
            .sqrt()
            .clamp(0.02, 1.0);
        let cos_a = dir.dot(l_dir).clamp(0.0, 1.0);
        // Normalized Phong/GGX-like lobe exponent mapped cleanly from effective roughness.
        let exponent = (2.0 / (eff_r * eff_r) - 2.0).clamp(1.0, 256.0);
        let weight = cos_a.powf(exponent);
        sum = sum + Vec3::new(lobe.color_rgb[0], lobe.color_rgb[1], lobe.color_rgb[2]) * weight;
    }
    sum
}

fn eval_custom_lobes_diffuse(lobes: &[CustomDirectionalLobe], normal: Vec3) -> Vec3 {
    let mut sum = Vec3::ZERO;
    for lobe in lobes {
        let l_dir = Vec3::new(lobe.direction[0], lobe.direction[1], lobe.direction[2])
            .normalize_or(Vec3::UNIT_Y);
        let wrap = (normal.dot(l_dir) * 0.5 + 0.5).clamp(0.0, 1.0);
        let diffuse = wrap * wrap * (1.0 - 0.35 * (1.0 - lobe.angular_softness));
        sum = sum + Vec3::new(lobe.color_rgb[0], lobe.color_rgb[1], lobe.color_rgb[2]) * diffuse;
    }
    sum
}

/// Samples a procedural studio HDRI environment map along `dir` for `roughness ∈ [0, 1]`.
pub fn sample_ibl_environment(
    preset: StudioIblPreset,
    dir: [f32; 3],
    roughness: f32,
    rotation_rad: f32,
) -> Result<[f32; 3], Scene3DError> {
    if !dir.iter().all(|v| v.is_finite()) {
        return Err(Scene3DError::InvalidConfig(
            "ibl sample direction must be finite".to_string(),
        ));
    }
    let d = Vec3::new(dir[0], dir[1], dir[2])
        .normalize()
        .ok_or_else(|| {
            Scene3DError::InvalidConfig("ibl sample direction must be non-zero".to_string())
        })?;
    if !roughness.is_finite() || !(0.0..=1.0).contains(&roughness) {
        return Err(Scene3DError::InvalidConfig(format!(
            "ibl sample roughness ({roughness}) must be finite and within [0.0, 1.0]"
        )));
    }
    if !rotation_rad.is_finite() {
        return Err(Scene3DError::InvalidConfig(format!(
            "ibl sample rotation_rad ({rotation_rad}) must be finite"
        )));
    }
    let r_dir = rotate_y(d, rotation_rad);
    let sharp = eval_preset_env_raw(preset, r_dir, roughness);
    let diffuse_wrap = eval_preset_diffuse_sh(preset, r_dir);
    // Physically blend high-roughness prefiltered radiance smoothly into broad diffuse SH wrap.
    let wrap_t = smoothstep(0.45, 0.98, roughness);
    let raw = sharp.lerp(diffuse_wrap, wrap_t * 0.92);
    let clean = sanitize_nonneg_rgb([raw.x, raw.y, raw.z]);
    Ok([
        norm_pos_zero(clean[0]),
        norm_pos_zero(clean[1]),
        norm_pos_zero(clean[2]),
    ])
}

#[inline]
fn fresnel_schlick_roughness(n_dot_v: f32, f0: [f32; 3], roughness: f32) -> [f32; 3] {
    let om = (1.0 - n_dot_v).clamp(0.0, 1.0);
    let om2 = om * om;
    let om5 = om2 * om2 * om;
    let max_r = 1.0 - roughness;
    [
        f0[0] + (max_r.max(f0[0]) - f0[0]) * om5,
        f0[1] + (max_r.max(f0[1]) - f0[1]) * om5,
        f0[2] + (max_r.max(f0[2]) - f0[2]) * om5,
    ]
}

#[inline]
fn env_brdf_approx(roughness: f32, n_dot_v: f32) -> (f32, f32) {
    // Analytical split-sum BRDF approximation (Karis / UE4).
    let r = roughness.clamp(0.04, 1.0);
    let q0 = -r + 1.0;
    let q1 = -0.0275 * r + 0.0425;
    let q2 = -0.572 * r + 1.04;
    let q3 = 0.022 * r - 0.04;
    let a004 = (q0 * q0).min(2.0_f32.powf(-9.28 * n_dot_v)) * q0 + q1;
    let scale = (-1.04 * a004 + q2).clamp(0.0, 1.0);
    let bias = (1.04 * a004 + q3).clamp(0.0, 1.0);
    (scale, bias)
}

#[inline]
fn compute_specular_occlusion(n_dot_v: f32, ao: f32, roughness: f32) -> f32 {
    // Lagarde / Filament physically plausible specular micro-occlusion.
    let exp = (-16.0 * roughness - 1.0).exp2();
    ((n_dot_v + ao).powf(exp) - 1.0 + ao).clamp(0.0, 1.0)
}

#[inline]
fn shade_split_sum_ibl(
    irradiance: [f32; 3],
    prefiltered: [f32; 3],
    surface: &IblSurfaceParams,
    n_dot_v: f32,
    intensity: f32,
) -> [f32; 3] {
    let f0 = [
        0.04 + (surface.albedo[0] - 0.04) * surface.metallic,
        0.04 + (surface.albedo[1] - 0.04) * surface.metallic,
        0.04 + (surface.albedo[2] - 0.04) * surface.metallic,
    ];
    let f = fresnel_schlick_roughness(n_dot_v, f0, surface.roughness);
    let (brdf_scale, brdf_bias) = env_brdf_approx(surface.roughness, n_dot_v);
    let spec_ao = compute_specular_occlusion(n_dot_v, surface.ao, surface.roughness);

    let mut out = [0.0_f32; 3];
    for c in 0..3 {
        let spec_weight = (f[c] * brdf_scale + brdf_bias).clamp(0.0, 1.0);
        // Strict per-channel energy conservation: kD + spec_weight <= 1.0, kD == 0.0 for metallic == 1.0.
        let k_d = ((1.0 - spec_weight).max(0.0)) * (1.0 - surface.metallic);
        let diffuse = k_d * surface.albedo[c] * irradiance[c] * surface.ao;
        let specular = prefiltered[c] * spec_weight * spec_ao;
        let total = (diffuse + specular) * intensity;
        out[c] = if total.is_finite() && total > 0.0 {
            total
        } else {
            0.0
        };
    }
    out
}

/// Evaluates roughness-dependent PBR diffuse + specular IBL radiance for a single surface point.
pub fn evaluate_ibl_pbr(
    config: &IblConfig,
    surface: &IblSurfaceParams,
) -> Result<[f32; 3], Scene3DError> {
    config.validate()?;
    let (n, v) = surface.validate_and_normalize()?;
    let n_dot_v = n.dot(v).clamp(0.001, 1.0);
    // Reflect incoming view ray (-V) around N.
    let r = (n * (2.0 * n.dot(v)) - v).normalize_or(n);

    let n_rot = rotate_y(n, config.rotation_rad);
    let r_rot = rotate_y(r, config.rotation_rad);

    let irr_vec = eval_preset_diffuse_sh(config.preset, n_rot)
        + eval_custom_lobes_diffuse(&config.custom_lobes, n_rot);
    let sharp_env = eval_preset_env_raw(config.preset, r_rot, surface.roughness);
    let wrap_env = eval_preset_diffuse_sh(config.preset, r_rot);
    let wrap_t = smoothstep(0.45, 0.98, surface.roughness);
    let pre_vec = sharp_env.lerp(wrap_env, wrap_t * 0.92)
        + eval_custom_lobes_specular(&config.custom_lobes, r_rot, surface.roughness);

    let irradiance = sanitize_nonneg_rgb([irr_vec.x, irr_vec.y, irr_vec.z]);
    let prefiltered = sanitize_nonneg_rgb([pre_vec.x, pre_vec.y, pre_vec.z]);

    Ok(shade_split_sum_ibl(
        irradiance,
        prefiltered,
        surface,
        n_dot_v,
        config.intensity,
    ))
}

/// Evaluates PBR IBL response under a perfectly uniform isotropic HDR radiance field.
/// Useful for verifying exact Schlick Fresnel and energy conservation without panel confounding.
pub fn evaluate_ibl_pbr_uniform_radiance(
    radiance: [f32; 3],
    surface: &IblSurfaceParams,
    intensity: f32,
) -> Result<[f32; 3], Scene3DError> {
    if !radiance.iter().all(|v| v.is_finite() && *v >= 0.0) {
        return Err(Scene3DError::InvalidConfig(
            "uniform ibl radiance must be finite and non-negative".to_string(),
        ));
    }
    if !intensity.is_finite() || !(0.0..=16.0).contains(&intensity) {
        return Err(Scene3DError::InvalidConfig(format!(
            "uniform ibl intensity ({intensity}) must be finite and within [0.0, 16.0]"
        )));
    }
    let (n, v) = surface.validate_and_normalize()?;
    let n_dot_v = n.dot(v).clamp(0.001, 1.0);
    Ok(shade_split_sum_ibl(
        radiance, radiance, surface, n_dot_v, intensity,
    ))
}

// ============================================================================
// 3. HDR Soft-Knee Bloom & Filmic Tone Mapping / sRGB OETF
// ============================================================================

/// Filmic tone mapping operator applied to linear HDR RGB after bloom and exposure.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ToneMapMode {
    /// Narkowicz (2015) ACES Filmic approximation curve.
    #[default]
    AcesFilmic,
    /// Classic Reinhard global tone mapping (`x / (1 + x)`).
    Reinhard,
    /// Khronos PBR Neutral tone mapper preserving midtone hue fidelity.
    Neutral,
}

/// Configuration for the HDR bloom, exposure, tone mapping, and sRGB post-process pipeline.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct HdrPostprocessConfig {
    /// Linear luminance threshold above which bloom is extracted `[0.0, 1000.0]`.
    pub bloom_threshold: f32,
    /// Smooth quadratic soft-knee fraction relative to `bloom_threshold` `[0.0, 1.0]`.
    pub bloom_soft_knee: f32,
    /// Additive bloom strength `[0.0, 10.0]`.
    pub bloom_intensity: f32,
    /// Base Gaussian blur sigma radius in pixels `[0.0, 64.0]`.
    pub bloom_radius_px: f32,
    /// Number of downsample/blur/upsample mip stages `[1, 6]`.
    pub bloom_mip_levels: u32,
    /// Exposure compensation in photographic stops (`2^exposure_ev`) `[-16.0, 16.0]`.
    pub exposure_ev: f32,
    /// Tone mapping operator.
    pub tone_map: ToneMapMode,
}

impl Default for HdrPostprocessConfig {
    fn default() -> Self {
        Self {
            bloom_threshold: 1.0,
            bloom_soft_knee: 0.5,
            bloom_intensity: 0.35,
            bloom_radius_px: 6.0,
            bloom_mip_levels: 4,
            exposure_ev: 0.0,
            tone_map: ToneMapMode::AcesFilmic,
        }
    }
}

impl HdrPostprocessConfig {
    pub fn validate(&self) -> Result<(), Scene3DError> {
        if !self.bloom_threshold.is_finite() || !(0.0..=1000.0).contains(&self.bloom_threshold) {
            return Err(Scene3DError::InvalidConfig(format!(
                "hdr.bloom_threshold ({}) must be finite and within [0.0, 1000.0]",
                self.bloom_threshold
            )));
        }
        if !self.bloom_soft_knee.is_finite() || !(0.0..=1.0).contains(&self.bloom_soft_knee) {
            return Err(Scene3DError::InvalidConfig(format!(
                "hdr.bloom_soft_knee ({}) must be finite and within [0.0, 1.0]",
                self.bloom_soft_knee
            )));
        }
        if !self.bloom_intensity.is_finite() || !(0.0..=10.0).contains(&self.bloom_intensity) {
            return Err(Scene3DError::InvalidConfig(format!(
                "hdr.bloom_intensity ({}) must be finite and within [0.0, 10.0]",
                self.bloom_intensity
            )));
        }
        if !self.bloom_radius_px.is_finite() || !(0.0..=64.0).contains(&self.bloom_radius_px) {
            return Err(Scene3DError::InvalidConfig(format!(
                "hdr.bloom_radius_px ({}) must be finite and within [0.0, 64.0]",
                self.bloom_radius_px
            )));
        }
        if !(1..=6).contains(&self.bloom_mip_levels) {
            return Err(Scene3DError::InvalidConfig(format!(
                "hdr.bloom_mip_levels ({}) must be within 1..=6",
                self.bloom_mip_levels
            )));
        }
        if !self.exposure_ev.is_finite() || !(-16.0..=16.0).contains(&self.exposure_ev) {
            return Err(Scene3DError::InvalidConfig(format!(
                "hdr.exposure_ev ({}) must be finite and within [-16.0, 16.0]",
                self.exposure_ev
            )));
        }
        Ok(())
    }
}

/// Quantitative diagnostic summary returned with `apply_hdr_postprocess`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PostprocessReport {
    pub width: u32,
    pub height: u32,
    pub mean_ao: f32,
    pub min_ao: f32,
    pub bloom_active_pixels: usize,
    pub peak_hdr_luminance: f32,
    pub clipped_output_pixels: usize,
    pub transparent_pixels: usize,
}

/// Output of the HDR post-processing pipeline: RGBA8 sRGB pixels plus quantitative report.
#[derive(Debug, Clone, PartialEq)]
pub struct HdrPostprocessOutput {
    pub rgba8: Vec<u8>,
    pub report: PostprocessReport,
}

#[inline]
fn extract_bloom_soft_knee(rgb: [f32; 3], threshold: f32, soft_knee: f32) -> [f32; 3] {
    let lum = 0.2126_f64 * f64::from(rgb[0])
        + 0.7152_f64 * f64::from(rgb[1])
        + 0.0722_f64 * f64::from(rgb[2]);
    if !lum.is_finite() || lum <= 0.0 {
        return [0.0, 0.0, 0.0];
    }
    let thresh = f64::from(threshold);
    let knee = thresh * f64::from(soft_knee);
    let contribution = if knee > 0.0 {
        let soft = (lum - thresh + knee).clamp(0.0, 2.0 * knee);
        let soft_term = (soft * soft) / (4.0 * knee + 1e-6);
        (lum - thresh).max(soft_term)
    } else {
        (lum - thresh).max(0.0)
    };
    if !contribution.is_finite() || contribution <= 0.0 {
        return [0.0, 0.0, 0.0];
    }
    let scale = (contribution / lum).clamp(0.0, 1.0);
    // Cap extracted bloom values well below f32 overflow so multi-tap blurs/downsamples never Inf/NaN.
    const MAX_BLOOM_CHANNEL: f64 = 1.0e12;
    let clamp_ch = |c: f32| {
        let v = (f64::from(c) * scale).clamp(0.0, MAX_BLOOM_CHANNEL);
        norm_pos_zero(v as f32)
    };
    [clamp_ch(rgb[0]), clamp_ch(rgb[1]), clamp_ch(rgb[2])]
}

fn build_gaussian_kernel_1d(sigma: f32) -> Vec<f32> {
    let radius = (sigma * 3.0).ceil().clamp(1.0, 24.0) as usize;
    let mut k = Vec::with_capacity(radius * 2 + 1);
    let inv_two_sigma2 = 0.5 / (sigma * sigma);
    let mut sum = 0.0_f32;
    for i in -(radius as i32)..=(radius as i32) {
        let x = i as f32;
        let w = (-(x * x) * inv_two_sigma2).exp();
        k.push(w);
        sum += w;
    }
    if sum > 0.0 {
        let inv = 1.0 / sum;
        for w in &mut k {
            *w *= inv;
        }
    }
    k
}

fn separable_gaussian_blur(src: &[[f32; 3]], w: usize, h: usize, sigma: f32) -> Vec<[f32; 3]> {
    if sigma <= 0.05 || (w <= 1 && h <= 1) {
        return src.to_vec();
    }
    let kernel = build_gaussian_kernel_1d(sigma);
    let r = (kernel.len() / 2) as i32;
    let max_x = (w - 1) as i32;
    let max_y = (h - 1) as i32;

    let mut tmp = vec![[0.0_f32; 3]; w * h];
    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let mut acc = [0.0_f32; 3];
            for (ki, &weight) in kernel.iter().enumerate() {
                let dx = ki as i32 - r;
                let sx = (x as i32 + dx).clamp(0, max_x) as usize;
                let p = src[row + sx];
                acc[0] += p[0] * weight;
                acc[1] += p[1] * weight;
                acc[2] += p[2] * weight;
            }
            tmp[row + x] = acc;
        }
    }

    let mut dst = vec![[0.0_f32; 3]; w * h];
    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let mut acc = [0.0_f32; 3];
            for (ki, &weight) in kernel.iter().enumerate() {
                let dy = ki as i32 - r;
                let sy = (y as i32 + dy).clamp(0, max_y) as usize;
                let p = tmp[sy * w + x];
                acc[0] += p[0] * weight;
                acc[1] += p[1] * weight;
                acc[2] += p[2] * weight;
            }
            dst[row + x] = acc;
        }
    }
    dst
}

fn downsample_2x(src: &[[f32; 3]], w: usize, h: usize) -> (Vec<[f32; 3]>, usize, usize) {
    let nw = (w / 2).max(1);
    let nh = (h / 2).max(1);
    let mut dst = vec![[0.0_f32; 3]; nw * nh];
    for ny in 0..nh {
        let y0 = (ny * 2).min(h - 1);
        let y1 = (y0 + 1).min(h - 1);
        for nx in 0..nw {
            let x0 = (nx * 2).min(w - 1);
            let x1 = (x0 + 1).min(w - 1);
            let p00 = src[y0 * w + x0];
            let p10 = src[y0 * w + x1];
            let p01 = src[y1 * w + x0];
            let p11 = src[y1 * w + x1];
            dst[ny * nw + nx] = [
                (p00[0] + p10[0] + p01[0] + p11[0]) * 0.25,
                (p00[1] + p10[1] + p01[1] + p11[1]) * 0.25,
                (p00[2] + p10[2] + p01[2] + p11[2]) * 0.25,
            ];
        }
    }
    (dst, nw, nh)
}

fn upsample_bilinear_add(
    dst: &mut [[f32; 3]],
    dw: usize,
    dh: usize,
    src: &[[f32; 3]],
    sw: usize,
    sh: usize,
    weight: f32,
) {
    let scale_x = sw as f32 / dw as f32;
    let scale_y = sh as f32 / dh as f32;
    let max_sx = (sw - 1) as i32;
    let max_sy = (sh - 1) as i32;
    for y in 0..dh {
        let fy = ((y as f32 + 0.5) * scale_y - 0.5).max(0.0);
        let y0 = (fy.floor() as i32).clamp(0, max_sy) as usize;
        let y1 = (y0 as i32 + 1).min(max_sy) as usize;
        let ty = (fy - y0 as f32).clamp(0.0, 1.0);
        let row = y * dw;
        for x in 0..dw {
            let fx = ((x as f32 + 0.5) * scale_x - 0.5).max(0.0);
            let x0 = (fx.floor() as i32).clamp(0, max_sx) as usize;
            let x1 = (x0 as i32 + 1).min(max_sx) as usize;
            let tx = (fx - x0 as f32).clamp(0.0, 1.0);
            let p00 = src[y0 * sw + x0];
            let p10 = src[y0 * sw + x1];
            let p01 = src[y1 * sw + x0];
            let p11 = src[y1 * sw + x1];
            for c in 0..3 {
                let top = p00[c] + (p10[c] - p00[c]) * tx;
                let bot = p01[c] + (p11[c] - p01[c]) * tx;
                dst[row + x][c] += (top + (bot - top) * ty) * weight;
            }
        }
    }
}

#[inline]
fn tonemap_rgb(rgb: [f32; 3], mode: ToneMapMode) -> [f32; 3] {
    match mode {
        ToneMapMode::AcesFilmic => {
            // Narkowicz (2015) ACES Filmic approximation evaluated in f64 with +Inf saturation.
            let map = |x: f32| {
                if !x.is_finite() {
                    return if x.is_sign_positive() { 1.0 } else { 0.0 };
                }
                let v = f64::from(x.max(0.0));
                if v > 1.0e12 {
                    return 1.0;
                }
                let num = v * (2.51 * v + 0.03);
                let den = v * (2.43 * v + 0.59) + 0.14;
                if !num.is_finite() || !den.is_finite() || den <= 0.0 {
                    return 1.0;
                }
                norm_pos_zero((num / den).clamp(0.0, 1.0) as f32)
            };
            [map(rgb[0]), map(rgb[1]), map(rgb[2])]
        }
        ToneMapMode::Reinhard => {
            let map = |x: f32| {
                if !x.is_finite() {
                    return if x.is_sign_positive() { 1.0 } else { 0.0 };
                }
                let v = f64::from(x.max(0.0));
                norm_pos_zero((v / (1.0 + v)).clamp(0.0, 1.0) as f32)
            };
            [map(rgb[0]), map(rgb[1]), map(rgb[2])]
        }
        ToneMapMode::Neutral => {
            // Khronos PBR Neutral tone mapper evaluated in f64 with safe +Inf saturation.
            const START_COMPRESSION: f64 = 0.8 - 0.04;
            const DESATURATION: f64 = 0.15;
            const D: f64 = 1.0 - START_COMPRESSION;

            let sanitize = |c: f32| {
                if !c.is_finite() {
                    if c.is_sign_positive() {
                        1.0e12
                    } else {
                        0.0
                    }
                } else {
                    f64::from(c.max(0.0)).min(1.0e12)
                }
            };
            let r = sanitize(rgb[0]);
            let g = sanitize(rgb[1]);
            let b = sanitize(rgb[2]);
            let x = r.min(g).min(b);
            let offset = if x < 0.08 { x - 6.25 * x * x } else { 0.04 };
            let cr = (r - offset).max(0.0);
            let cg = (g - offset).max(0.0);
            let cb = (b - offset).max(0.0);
            let peak = cr.max(cg).max(cb);
            if peak < START_COMPRESSION {
                return [
                    norm_pos_zero(cr.clamp(0.0, 1.0) as f32),
                    norm_pos_zero(cg.clamp(0.0, 1.0) as f32),
                    norm_pos_zero(cb.clamp(0.0, 1.0) as f32),
                ];
            }
            let new_peak = 1.0 - (D * D) / (peak + D - START_COMPRESSION);
            let scale = new_peak / peak;
            let desat = 1.0 - 1.0 / (DESATURATION * (peak - new_peak) + 1.0);
            let out_r = cr * scale;
            let out_g = cg * scale;
            let out_b = cb * scale;
            [
                norm_pos_zero((out_r + (new_peak - out_r) * desat).clamp(0.0, 1.0) as f32),
                norm_pos_zero((out_g + (new_peak - out_g) * desat).clamp(0.0, 1.0) as f32),
                norm_pos_zero((out_b + (new_peak - out_b) * desat).clamp(0.0, 1.0) as f32),
            ]
        }
    }
}

fn validate_hdr_inputs(
    hdr_rgba: &[[f32; 4]],
    width: u32,
    height: u32,
    ao_buffer: Option<&[f32]>,
    config: &HdrPostprocessConfig,
) -> Result<usize, Scene3DError> {
    let pixel_count = validate_dimensions(width, height)?;
    config.validate()?;
    if hdr_rgba.len() != pixel_count {
        return Err(Scene3DError::InvalidConfig(format!(
            "hdr_rgba length ({}) does not match width*height ({pixel_count})",
            hdr_rgba.len()
        )));
    }
    if let Some(ao) = ao_buffer {
        if ao.len() != pixel_count {
            return Err(Scene3DError::InvalidConfig(format!(
                "ao_buffer length ({}) does not match width*height ({pixel_count})",
                ao.len()
            )));
        }
        for (idx, &v) in ao.iter().enumerate() {
            if !v.is_finite() || !(0.0..=1.0).contains(&v) {
                return Err(Scene3DError::InvalidConfig(format!(
                    "ao_buffer value at pixel {idx} ({v}) must be finite and within [0.0, 1.0]"
                )));
            }
        }
    }
    for (idx, px) in hdr_rgba.iter().enumerate() {
        if !px.iter().all(|v| v.is_finite()) {
            return Err(Scene3DError::InvalidConfig(format!(
                "hdr_rgba pixel {idx} contains non-finite component"
            )));
        }
        if !(0.0..=1.0).contains(&px[3]) {
            return Err(Scene3DError::InvalidConfig(format!(
                "hdr_rgba alpha at pixel {idx} ({}) must be within [0.0, 1.0]",
                px[3]
            )));
        }
        if px[0] < 0.0 || px[1] < 0.0 || px[2] < 0.0 {
            return Err(Scene3DError::InvalidConfig(format!(
                "hdr_rgba RGB at pixel {idx} must be non-negative"
            )));
        }
    }
    Ok(pixel_count)
}

/// Applies AO multiplication, alpha-weighted soft-knee multi-stage Gaussian HDR bloom,
/// exposure compensation, filmic tone mapping, and exact IEC 61966-2-1 sRGB OETF conversion.
///
/// Straight Alpha isolation guarantee:
/// - Pixels with `alpha == 0.0` are excluded from bloom extraction, luminance statistics,
///   and clipping counts, and always emit exact `[0, 0, 0, 0]`.
/// - Perturbing finite hidden RGB values on `alpha == 0.0` pixels has zero effect on any
///   output byte or report field.
pub fn apply_hdr_postprocess(
    hdr_rgba: &[[f32; 4]],
    width: u32,
    height: u32,
    ao_buffer: Option<&[f32]>,
    config: &HdrPostprocessConfig,
) -> Result<HdrPostprocessOutput, Scene3DError> {
    let pixel_count = validate_hdr_inputs(hdr_rgba, width, height, ao_buffer, config)?;
    let w = width as usize;
    let h = height as usize;

    // 1. Extract alpha-weighted soft-knee bloom buffer & visible peak HDR luminance.
    let mut bloom_src = vec![[0.0_f32; 3]; pixel_count];
    let mut bloom_active_pixels = 0_usize;
    let mut peak_hdr_luminance = 0.0_f32;
    let mut transparent_pixels = 0_usize;

    for (i, px) in hdr_rgba.iter().enumerate() {
        let a = px[3];
        if a == 0.0 {
            transparent_pixels += 1;
            continue;
        }
        let ao_val = ao_buffer.map_or(1.0, |buf| buf[i]);
        let straight = [px[0] * ao_val, px[1] * ao_val, px[2] * ao_val];
        let lum = rec709_luminance(straight);
        if lum > peak_hdr_luminance {
            peak_hdr_luminance = lum;
        }
        let extracted =
            extract_bloom_soft_knee(straight, config.bloom_threshold, config.bloom_soft_knee);
        if extracted[0] > 0.0 || extracted[1] > 0.0 || extracted[2] > 0.0 {
            bloom_active_pixels += 1;
            // Weight by alpha so semi-transparent pixels contribute proportionally and alpha==0 leaks 0.
            bloom_src[i] = [extracted[0] * a, extracted[1] * a, extracted[2] * a];
        }
    }

    // 2. AO report stats: `1.0` when `ao_buffer == None` OR frame is all-transparent
    //    (alpha-only gate keeps hidden RGB perturbation invariance intact).
    let (mean_ao, min_ao) = if transparent_pixels == pixel_count {
        (1.0, 1.0)
    } else {
        match ao_buffer {
            Some(ao) => {
                let mut sum = 0.0_f64;
                let mut min_v = 1.0_f32;
                for &v in ao {
                    sum += f64::from(v);
                    if v < min_v {
                        min_v = v;
                    }
                }
                (
                    norm_pos_zero((sum / pixel_count as f64) as f32),
                    norm_pos_zero(min_v),
                )
            }
            None => (1.0, 1.0),
        }
    };

    // 3. Multi-stage separable Gaussian bloom pyramid.
    let bloom_composite = if bloom_active_pixels > 0
        && config.bloom_intensity > 0.0
        && config.bloom_radius_px > 0.0
    {
        let mut levels: Vec<(Vec<[f32; 3]>, usize, usize)> = Vec::new();
        let sigma0 = (config.bloom_radius_px * 0.5).max(0.25);
        levels.push((separable_gaussian_blur(&bloom_src, w, h, sigma0), w, h));

        for lvl in 1..config.bloom_mip_levels {
            let (prev_buf, pw, ph) = levels.last().expect("at least one mip level");
            if *pw <= 1 && *ph <= 1 {
                break;
            }
            let (ds, nw, nh) = downsample_2x(prev_buf, *pw, *ph);
            let sigma_lvl = (sigma0 * (0.75 + 0.35 * lvl as f32)).max(0.5);
            let blurred = separable_gaussian_blur(&ds, nw, nh, sigma_lvl);
            levels.push((blurred, nw, nh));
        }

        let level_weight = 1.0 / (levels.len() as f32);
        let mut acc = vec![[0.0_f32; 3]; pixel_count];
        for (buf, lw, lh) in &levels {
            if *lw == w && *lh == h {
                for (dst_px, src_px) in acc.iter_mut().zip(buf.iter()) {
                    dst_px[0] += src_px[0] * level_weight;
                    dst_px[1] += src_px[1] * level_weight;
                    dst_px[2] += src_px[2] * level_weight;
                }
            } else {
                upsample_bilinear_add(&mut acc, w, h, buf, *lw, *lh, level_weight);
            }
        }
        Some(acc)
    } else {
        None
    };

    // 4. Composite bloom, apply exposure, filmic tone mapping, and exact sRGB OETF -> RGBA8.
    let exposure_scale = config.exposure_ev.exp2();
    let mut rgba8 = vec![0_u8; pixel_count * 4];
    let mut clipped_output_pixels = 0_usize;

    for (i, px) in hdr_rgba.iter().enumerate() {
        let a = px[3];
        let o = i * 4;
        if a == 0.0 {
            rgba8[o] = 0;
            rgba8[o + 1] = 0;
            rgba8[o + 2] = 0;
            rgba8[o + 3] = 0;
            continue;
        }
        let ao_val = ao_buffer.map_or(1.0, |buf| buf[i]);
        let mut hdr = [px[0] * ao_val, px[1] * ao_val, px[2] * ao_val];
        if let Some(ref bloom) = bloom_composite {
            let b = bloom[i];
            hdr[0] += b[0] * config.bloom_intensity;
            hdr[1] += b[1] * config.bloom_intensity;
            hdr[2] += b[2] * config.bloom_intensity;
        }
        let scale_f64 = f64::from(exposure_scale);
        let exposed = [
            ((f64::from(hdr[0]) * scale_f64).min(1.0e12)) as f32,
            ((f64::from(hdr[1]) * scale_f64).min(1.0e12)) as f32,
            ((f64::from(hdr[2]) * scale_f64).min(1.0e12)) as f32,
        ];
        let mapped = tonemap_rgb(exposed, config.tone_map);
        let r8 = float_to_u8(linear_to_srgb(mapped[0]));
        let g8 = float_to_u8(linear_to_srgb(mapped[1]));
        let b8 = float_to_u8(linear_to_srgb(mapped[2]));
        let a8 = float_to_u8(a);
        if r8 == 255 || g8 == 255 || b8 == 255 {
            clipped_output_pixels += 1;
        }
        rgba8[o] = r8;
        rgba8[o + 1] = g8;
        rgba8[o + 2] = b8;
        rgba8[o + 3] = a8;
    }

    Ok(HdrPostprocessOutput {
        rgba8,
        report: PostprocessReport {
            width,
            height,
            mean_ao,
            min_ao,
            bloom_active_pixels,
            peak_hdr_luminance,
            clipped_output_pixels,
            transparent_pixels,
        },
    })
}
