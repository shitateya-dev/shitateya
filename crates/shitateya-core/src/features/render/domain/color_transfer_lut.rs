//! Pure-Rust, MIT-only, deterministic perceptual CIELAB color match transfer and
//! Adobe/DaVinci `.cube` 3D LUT distillation / tetrahedral interpolation engine.
//!
//! - Exact IEC 61966-2-1 sRGB <-> linear RGB <-> CIE XYZ (D65) <-> CIELAB (`f64`).
//! - Alpha-weighted CIELAB mean and 3x3 covariance statistics with strict exclusion of
//!   `alpha == 0` pixels so hidden RGB values never pollute statistics or visible pixels.
//! - Two transfer modes:
//!   - [`ColorTransferMode::ReinhardDiagonal`]: per-channel mean/std-dev matching with
//!     `max_gain` clamping.
//!   - [`ColorTransferMode::OptimalTransportCovariance`]: Monge-Kantorovich optimal
//!     transport covariance matching `T = S^{-1/2} (S^{1/2} R S^{1/2})^{1/2} S^{-1/2}`
//!     via deterministic 3x3 symmetric Jacobi eigendecomposition, `covariance_eps`
//!     regularization, and eigenvalue clamping to `[0.0, max_gain]`.
//! - Adobe/DaVinci `.cube` 3D LUT distillation (`2..=65`), strict serialization/parsing,
//!   and 6-tetrahedron interpolation (`apply_cube_lut_tetrahedral`).
//!
//! Straight Alpha output contract:
//! - Input `alpha` values are preserved bit-exact for all pixels.
//! - Fully transparent pixels (`alpha == 0`) are normalized to `[0, 0, 0, 0]` across all
//!   pixel-producing APIs (including `strength == 0.0`).
//! - Visible pixels (`alpha > 0`) are returned bit-exact when `strength == 0.0`.

use serde::{Deserialize, Serialize};

use crate::features::render::domain::RenderError;

/// Maximum pixel budget per image (`4096 * 4096 = 16,777,216` px).
pub const MAX_COLOR_TRANSFER_PIXELS: usize = 16 * 1024 * 1024;
/// Minimum valid `.cube` 3D LUT grid dimension.
pub const MIN_CUBE_LUT_SIZE: usize = 2;
/// Maximum valid `.cube` 3D LUT grid dimension.
pub const MAX_CUBE_LUT_SIZE: usize = 65;
/// Default `.cube` 3D LUT grid dimension (DaVinci Resolve standard).
pub const DEFAULT_CUBE_LUT_SIZE: usize = 33;
/// Minimum valid `max_gain` (ensures self-transfer identity `T = I` is never attenuated).
pub const MIN_COLOR_TRANSFER_MAX_GAIN: f64 = 1.0;
/// Maximum valid `max_gain`.
pub const MAX_COLOR_TRANSFER_MAX_GAIN: f64 = 16.0;
/// Default `max_gain` protecting shadow noise from over-amplification.
pub const DEFAULT_COLOR_TRANSFER_MAX_GAIN: f64 = 4.0;
/// Minimum valid covariance regularization epsilon.
pub const MIN_COVARIANCE_EPS: f64 = 1e-12;
/// Maximum valid covariance regularization epsilon.
pub const MAX_COVARIANCE_EPS: f64 = 100.0;
/// Default covariance regularization epsilon in CIELAB variance units.
pub const DEFAULT_COVARIANCE_EPS: f64 = 1e-4;
/// Maximum accepted `.cube` text payload size in bytes (32 MiB).
pub const MAX_CUBE_LUT_TEXT_BYTES: usize = 32 * 1024 * 1024;
/// Minimum allowed `.cube` axis domain span (`f64`).
pub const MIN_CUBE_DOMAIN_SPAN: f64 = 1e-12;
/// Maximum allowed `.cube` axis domain span (`f64`).
pub const MAX_CUBE_DOMAIN_SPAN: f64 = 1e12;

const DEGENERATE_VARIANCE_THRESHOLD: f64 = 1e-6;
const JACOBI_MAX_SWEEPS: usize = 64;
const JACOBI_TOL: f64 = 1e-14;

// D65 reference white point (CIE 1931 2-degree observer / IEC 61966-2-1).
const D65_XN: f64 = 0.950_47;
const D65_YN: f64 = 1.0;
const D65_ZN: f64 = 1.088_83;

// CIELAB constants.
const LAB_DELTA: f64 = 6.0 / 29.0;
const LAB_EPS: f64 = LAB_DELTA * LAB_DELTA * LAB_DELTA; // 216 / 24389
const LAB_KAPPA: f64 = 24_389.0 / 27.0;

const IDENTITY_MAT3: [[f64; 3]; 3] = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

const DEFAULT_SANITIZED_TITLE: &str = "Shitateya Color Transfer";

/// Color distribution matching algorithm in CIELAB space.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ColorTransferMode {
    /// Independent per-channel mean and standard-deviation matching (Reinhard et al.).
    ReinhardDiagonal,
    /// Multivariate Monge-Kantorovich optimal transport covariance matching.
    OptimalTransportCovariance,
}

/// Configuration for CIELAB color transfer model fitting and image application.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ColorTransferConfig {
    /// Transfer algorithm (`OptimalTransportCovariance` by default).
    pub mode: ColorTransferMode,
    /// Blend factor in `[0.0, 1.0]` (`0.0` = lossless identity on visible pixels).
    pub strength: f64,
    /// When `true`, keeps each source pixel's original `L*` and transfers only `(a*, b*)`.
    pub preserve_luminance: bool,
    /// Upper bound on transform singular values / channel gains in `[1.0, 16.0]`.
    pub max_gain: f64,
    /// Diagonal covariance regularization term in `[1e-12, 100.0]`.
    pub covariance_eps: f64,
}

impl Default for ColorTransferConfig {
    fn default() -> Self {
        Self {
            mode: ColorTransferMode::OptimalTransportCovariance,
            strength: 1.0,
            preserve_luminance: false,
            max_gain: DEFAULT_COLOR_TRANSFER_MAX_GAIN,
            covariance_eps: DEFAULT_COVARIANCE_EPS,
        }
    }
}

impl ColorTransferConfig {
    /// Strictly validates all numeric configuration bounds.
    pub fn validate(&self) -> Result<(), RenderError> {
        validate_unit_strength(self.strength, "strength")?;
        validate_max_gain(self.max_gain)?;
        validate_covariance_eps(self.covariance_eps)?;
        Ok(())
    }
}

/// Fitted CIELAB color transfer model reusable across frames and `.cube` LUT distillation.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ColorTransferModel {
    pub mode: ColorTransferMode,
    pub src_mean_lab: [f64; 3],
    pub ref_mean_lab: [f64; 3],
    pub src_cov_lab: [[f64; 3]; 3],
    pub ref_cov_lab: [[f64; 3]; 3],
    pub transform_matrix: [[f64; 3]; 3],
    pub max_gain: f64,
    pub covariance_eps: f64,
    pub valid_src_pixels: usize,
    pub valid_ref_pixels: usize,
}

impl ColorTransferModel {
    /// Strictly validates a fitted (or deserialized) model before LUT distillation.
    pub fn validate(&self) -> Result<(), RenderError> {
        validate_max_gain(self.max_gain)?;
        validate_covariance_eps(self.covariance_eps)?;
        if self.valid_src_pixels == 0 || self.valid_ref_pixels == 0 {
            return Err(RenderError::InvalidRequest(
                "ColorTransferModel requires positive valid_src_pixels and valid_ref_pixels"
                    .to_string(),
            ));
        }
        validate_lab_mean(&self.src_mean_lab, "src_mean_lab")?;
        validate_lab_mean(&self.ref_mean_lab, "ref_mean_lab")?;
        validate_covariance_mat3(&self.src_cov_lab, "src_cov_lab")?;
        validate_covariance_mat3(&self.ref_cov_lab, "ref_cov_lab")?;
        validate_transform_mat3(&self.transform_matrix, self.mode, self.max_gain)?;
        Ok(())
    }
}

/// Quantitative before/after CIELAB distribution metrics for a color transfer run.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ColorTransferReport {
    pub width: u32,
    pub height: u32,
    pub mode: ColorTransferMode,
    pub strength: f64,
    pub preserve_luminance: bool,
    pub valid_src_pixels: usize,
    pub valid_ref_pixels: usize,
    pub src_mean_lab: [f64; 3],
    pub ref_mean_lab: [f64; 3],
    pub out_mean_lab: [f64; 3],
    pub delta_e_before: f64,
    pub delta_e_after: f64,
    pub cov_frobenius_before: f64,
    pub cov_frobenius_after: f64,
    pub src_cov_lab: [[f64; 3]; 3],
    pub ref_cov_lab: [[f64; 3]; 3],
    pub out_cov_lab: [[f64; 3]; 3],
}

/// Output image buffer paired with its quantitative CIELAB transfer report.
#[derive(Debug, Clone, PartialEq)]
pub struct ColorTransferResult {
    pub rgba: Vec<u8>,
    pub report: ColorTransferReport,
}

/// Adobe / DaVinci `.cube` 3D LUT container with entries ordered R-fastest, then G, then B.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CubeLut3D {
    pub title: String,
    pub grid_size: usize,
    pub domain_min: [f64; 3],
    pub domain_max: [f64; 3],
    pub entries: Vec<[f64; 3]>,
}

impl CubeLut3D {
    /// Strictly validates grid size, domain bounds, entry count, finiteness, and `[0.0, 1.0]` range.
    pub fn validate(&self) -> Result<(), RenderError> {
        let expected_len = validate_grid_size(self.grid_size)?;
        validate_domain(&self.domain_min, &self.domain_max)?;
        if self.entries.len() != expected_len {
            return Err(RenderError::InvalidRequest(format!(
                "CubeLut3D entry count mismatch: expected {expected_len}, got {}",
                self.entries.len()
            )));
        }
        for (idx, entry) in self.entries.iter().enumerate() {
            if !entry
                .iter()
                .all(|v| v.is_finite() && (0.0..=1.0).contains(v))
            {
                return Err(RenderError::InvalidRequest(format!(
                    "CubeLut3D entry {idx} out of finite [0.0, 1.0] range: {entry:?}"
                )));
            }
        }
        Ok(())
    }
}

#[inline]
fn normalize_zero(v: f64) -> f64 {
    if v == 0.0 {
        0.0
    } else {
        v
    }
}

#[inline]
fn normalize_vec3(v: [f64; 3]) -> [f64; 3] {
    [
        normalize_zero(v[0]),
        normalize_zero(v[1]),
        normalize_zero(v[2]),
    ]
}

#[inline]
fn normalize_mat3(m: [[f64; 3]; 3]) -> [[f64; 3]; 3] {
    [
        normalize_vec3(m[0]),
        normalize_vec3(m[1]),
        normalize_vec3(m[2]),
    ]
}

#[inline]
fn is_finite_mat3(m: &[[f64; 3]; 3]) -> bool {
    m.iter().all(|row| row.iter().all(|v| v.is_finite()))
}

fn validate_lab_mean(mean: &[f64; 3], label: &str) -> Result<(), RenderError> {
    if !mean.iter().all(|v| v.is_finite()) {
        return Err(RenderError::InvalidRequest(format!(
            "ColorTransferModel {label} must contain only finite values"
        )));
    }
    if !(-100.0..=200.0).contains(&mean[0])
        || !(-500.0..=500.0).contains(&mean[1])
        || !(-500.0..=500.0).contains(&mean[2])
    {
        return Err(RenderError::InvalidRequest(format!(
            "ColorTransferModel {label} out of safe CIELAB range: {mean:?}"
        )));
    }
    Ok(())
}

fn validate_covariance_mat3(cov: &[[f64; 3]; 3], label: &str) -> Result<(), RenderError> {
    if !is_finite_mat3(cov) {
        return Err(RenderError::InvalidRequest(format!(
            "ColorTransferModel {label} must contain only finite values"
        )));
    }
    for (i, j) in [(0usize, 1usize), (0, 2), (1, 2)] {
        if (cov[i][j] - cov[j][i]).abs() > 1e-6 {
            return Err(RenderError::InvalidRequest(format!(
                "ColorTransferModel {label} must be symmetric"
            )));
        }
    }
    for (c, row) in cov.iter().enumerate() {
        if row[c] < -1e-9 {
            return Err(RenderError::InvalidRequest(format!(
                "ColorTransferModel {label} diagonal variance on axis {c} must be non-negative (got {})",
                row[c]
            )));
        }
    }
    let scale = cov
        .iter()
        .flat_map(|row| row.iter())
        .fold(0.0_f64, |acc, &x| acc.max(x.abs()))
        .max(1.0);
    let (eigs, _) = sym3_jacobi_eigen(cov);
    if eigs.iter().any(|&e| !e.is_finite() || e < -1e-6 * scale) {
        return Err(RenderError::InvalidRequest(format!(
            "ColorTransferModel {label} must be positive semidefinite (eigs={eigs:?})"
        )));
    }
    Ok(())
}

fn validate_transform_mat3(
    mat: &[[f64; 3]; 3],
    mode: ColorTransferMode,
    max_gain: f64,
) -> Result<(), RenderError> {
    if !is_finite_mat3(mat) {
        return Err(RenderError::InvalidRequest(
            "ColorTransferModel transform_matrix must contain only finite values".to_string(),
        ));
    }
    for (i, j) in [(0usize, 1usize), (0, 2), (1, 2)] {
        if (mat[i][j] - mat[j][i]).abs() > 1e-6 {
            return Err(RenderError::InvalidRequest(
                "ColorTransferModel transform_matrix must be symmetric".to_string(),
            ));
        }
        if mode == ColorTransferMode::ReinhardDiagonal
            && (mat[i][j].abs() > 1e-6 || mat[j][i].abs() > 1e-6)
        {
            return Err(RenderError::InvalidRequest(
                "ColorTransferModel transform_matrix must be diagonal for ReinhardDiagonal"
                    .to_string(),
            ));
        }
    }
    let (eigs, _) = sym3_jacobi_eigen(mat);
    if eigs
        .iter()
        .any(|&e| !e.is_finite() || e < -1e-6 || e > max_gain + 1e-6)
    {
        return Err(RenderError::InvalidRequest(format!(
            "ColorTransferModel transform_matrix eigenvalues {eigs:?} exceed [0.0, {max_gain}]"
        )));
    }
    Ok(())
}

fn validate_unit_strength(strength: f64, name: &str) -> Result<(), RenderError> {
    if !strength.is_finite() || !(0.0..=1.0).contains(&strength) {
        return Err(RenderError::InvalidRequest(format!(
            "{name} must be finite and in [0.0, 1.0] (got {strength})"
        )));
    }
    Ok(())
}

fn validate_max_gain(max_gain: f64) -> Result<(), RenderError> {
    if !max_gain.is_finite()
        || !(MIN_COLOR_TRANSFER_MAX_GAIN..=MAX_COLOR_TRANSFER_MAX_GAIN).contains(&max_gain)
    {
        return Err(RenderError::InvalidRequest(format!(
            "max_gain must be finite and in [{MIN_COLOR_TRANSFER_MAX_GAIN}, {MAX_COLOR_TRANSFER_MAX_GAIN}] (got {max_gain})"
        )));
    }
    Ok(())
}

fn validate_covariance_eps(eps: f64) -> Result<(), RenderError> {
    if !eps.is_finite() || !(MIN_COVARIANCE_EPS..=MAX_COVARIANCE_EPS).contains(&eps) {
        return Err(RenderError::InvalidRequest(format!(
            "covariance_eps must be finite and in [{MIN_COVARIANCE_EPS}, {MAX_COVARIANCE_EPS}] (got {eps})"
        )));
    }
    Ok(())
}

fn validate_grid_size(grid_size: usize) -> Result<usize, RenderError> {
    if !(MIN_CUBE_LUT_SIZE..=MAX_CUBE_LUT_SIZE).contains(&grid_size) {
        return Err(RenderError::InvalidRequest(format!(
            "grid_size must be in [{MIN_CUBE_LUT_SIZE}, {MAX_CUBE_LUT_SIZE}] (got {grid_size})"
        )));
    }
    grid_size
        .checked_mul(grid_size)
        .and_then(|v| v.checked_mul(grid_size))
        .ok_or_else(|| RenderError::InvalidRequest("grid_size cubed overflowed usize".to_string()))
}

fn validate_domain(domain_min: &[f64; 3], domain_max: &[f64; 3]) -> Result<(), RenderError> {
    for c in 0..3 {
        let lo = domain_min[c];
        let hi = domain_max[c];
        if !lo.is_finite() || !hi.is_finite() {
            return Err(RenderError::InvalidRequest(format!(
                "DOMAIN bounds on axis {c} must be finite (got {lo}, {hi})"
            )));
        }
        let span = hi - lo;
        if !span.is_finite()
            || !(MIN_CUBE_DOMAIN_SPAN..=MAX_CUBE_DOMAIN_SPAN).contains(&span)
            || !(1.0 / span).is_finite()
        {
            return Err(RenderError::InvalidRequest(format!(
                "DOMAIN span on axis {c} is invalid or degenerate (min={lo}, max={hi}, span={span})"
            )));
        }
    }
    Ok(())
}

fn validate_image_buffer(
    rgba: &[u8],
    width: u32,
    height: u32,
    label: &str,
) -> Result<(), RenderError> {
    if width == 0 || height == 0 {
        return Err(RenderError::InvalidRequest(format!(
            "{label} dimensions must be positive (got {width}x{height})"
        )));
    }
    let pixels = (width as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| {
            RenderError::InvalidRequest(format!(
                "{label} pixel count overflowed for {width}x{height}"
            ))
        })?;
    if pixels > MAX_COLOR_TRANSFER_PIXELS {
        return Err(RenderError::InvalidRequest(format!(
            "{label} pixel count {pixels} exceeds budget {MAX_COLOR_TRANSFER_PIXELS}"
        )));
    }
    let expected_bytes = pixels.checked_mul(4).ok_or_else(|| {
        RenderError::InvalidRequest(format!(
            "{label} byte length overflowed for {width}x{height}"
        ))
    })?;
    if rgba.len() != expected_bytes {
        return Err(RenderError::InvalidRequest(format!(
            "{label} buffer length mismatch: expected {expected_bytes}, got {}",
            rgba.len()
        )));
    }
    Ok(())
}

#[inline]
fn srgb_to_linear_f64(c: f64) -> f64 {
    if !c.is_finite() {
        return if c.is_sign_positive() { 1.0 } else { 0.0 };
    }
    let x = c.clamp(0.0, 1.0);
    if x <= 0.040_45 {
        x / 12.92
    } else {
        ((x + 0.055) / 1.055).powf(2.4)
    }
}

#[inline]
fn linear_to_srgb_f64(c: f64) -> f64 {
    if !c.is_finite() {
        return if c.is_sign_positive() { 1.0 } else { 0.0 };
    }
    let x = c.clamp(0.0, 1.0);
    if x <= 0.003_130_8 {
        x * 12.92
    } else {
        1.055 * x.powf(1.0 / 2.4) - 0.055
    }
}

#[inline]
fn lab_f(t: f64) -> f64 {
    if t > LAB_EPS {
        t.cbrt()
    } else {
        (LAB_KAPPA * t + 16.0) / 116.0
    }
}

#[inline]
fn lab_f_inv(u: f64) -> f64 {
    if u > LAB_DELTA {
        u * u * u
    } else {
        (116.0 * u - 16.0) / LAB_KAPPA
    }
}

fn srgb_norm_to_cielab(rgb: [f64; 3]) -> [f64; 3] {
    let r = srgb_to_linear_f64(rgb[0]);
    let g = srgb_to_linear_f64(rgb[1]);
    let b = srgb_to_linear_f64(rgb[2]);

    let x = 0.412_456_4 * r + 0.357_576_1 * g + 0.180_437_5 * b;
    let y = 0.212_672_9 * r + 0.715_152_2 * g + 0.072_175_0 * b;
    let z = 0.019_333_9 * r + 0.119_192_0 * g + 0.950_304_1 * b;

    let fx = lab_f(x / D65_XN);
    let fy = lab_f(y / D65_YN);
    let fz = lab_f(z / D65_ZN);

    normalize_vec3([116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)])
}

fn cielab_to_srgb_norm(lab: [f64; 3]) -> [f64; 3] {
    let l = if lab[0].is_finite() {
        lab[0].clamp(-1000.0, 1000.0)
    } else if lab[0].is_sign_positive() {
        1000.0
    } else {
        0.0
    };
    let a = if lab[1].is_finite() {
        lab[1].clamp(-2000.0, 2000.0)
    } else {
        0.0
    };
    let b = if lab[2].is_finite() {
        lab[2].clamp(-2000.0, 2000.0)
    } else {
        0.0
    };

    let fy = (l + 16.0) / 116.0;
    let fx = fy + a / 500.0;
    let fz = fy - b / 200.0;

    let x = D65_XN * lab_f_inv(fx);
    let y = D65_YN * lab_f_inv(fy);
    let z = D65_ZN * lab_f_inv(fz);

    let r_lin = 3.240_454_2 * x - 1.537_138_5 * y - 0.498_531_4 * z;
    let g_lin = -0.969_266_0 * x + 1.876_010_8 * y + 0.041_556_0 * z;
    let b_lin = 0.055_643_4 * x - 0.204_025_9 * y + 1.057_225_2 * z;

    normalize_vec3([
        linear_to_srgb_f64(r_lin).clamp(0.0, 1.0),
        linear_to_srgb_f64(g_lin).clamp(0.0, 1.0),
        linear_to_srgb_f64(b_lin).clamp(0.0, 1.0),
    ])
}

/// Converts an 8-bit sRGB triplet to CIE `L* a* b*` (D65) in `f64`.
pub fn srgb_u8_to_cielab(rgb: [u8; 3]) -> [f64; 3] {
    srgb_norm_to_cielab([
        f64::from(rgb[0]) / 255.0,
        f64::from(rgb[1]) / 255.0,
        f64::from(rgb[2]) / 255.0,
    ])
}

/// Converts a CIE `L* a* b*` (D65) triplet to an 8-bit sRGB triplet (gamut-clamped).
pub fn cielab_to_srgb_u8(lab: [f64; 3]) -> [u8; 3] {
    let srgb = cielab_to_srgb_norm(lab);
    [
        (srgb[0] * 255.0).round().clamp(0.0, 255.0) as u8,
        (srgb[1] * 255.0).round().clamp(0.0, 255.0) as u8,
        (srgb[2] * 255.0).round().clamp(0.0, 255.0) as u8,
    ]
}

/// Computes CIE76 Euclidean color difference (`ΔE*ab`) between two CIELAB vectors.
pub fn delta_e76(a: [f64; 3], b: [f64; 3]) -> f64 {
    let dl = a[0] - b[0];
    let da = a[1] - b[1];
    let db = a[2] - b[2];
    let dist = (dl * dl + da * da + db * db).sqrt();
    if dist.is_finite() {
        normalize_zero(dist)
    } else {
        0.0
    }
}

struct LabStats {
    valid_pixels: usize,
    mean: [f64; 3],
    cov: [[f64; 3]; 3],
}

fn compute_alpha_weighted_lab_stats(rgba: &[u8], label: &str) -> Result<LabStats, RenderError> {
    let mut valid_pixels = 0usize;
    let mut weight_sum = 0.0f64;
    let mut sum = [0.0f64; 3];

    for px in rgba.as_chunks::<4>().0 {
        if px[3] == 0 {
            continue;
        }
        valid_pixels += 1;
        let w = f64::from(px[3]) / 255.0;
        let lab = srgb_u8_to_cielab([px[0], px[1], px[2]]);
        weight_sum += w;
        sum[0] += w * lab[0];
        sum[1] += w * lab[1];
        sum[2] += w * lab[2];
    }

    if valid_pixels == 0 || weight_sum <= 0.0 {
        return Err(RenderError::InvalidRequest(format!(
            "{label} image has no visible pixels (all alpha == 0)"
        )));
    }

    let mean = normalize_vec3([
        sum[0] / weight_sum,
        sum[1] / weight_sum,
        sum[2] / weight_sum,
    ]);

    let mut cov = [[0.0f64; 3]; 3];
    for px in rgba.as_chunks::<4>().0 {
        if px[3] == 0 {
            continue;
        }
        let w = f64::from(px[3]) / 255.0;
        let lab = srgb_u8_to_cielab([px[0], px[1], px[2]]);
        let d = [lab[0] - mean[0], lab[1] - mean[1], lab[2] - mean[2]];
        for (i, row) in cov.iter_mut().enumerate() {
            for (j, cell) in row.iter_mut().enumerate() {
                *cell += w * d[i] * d[j];
            }
        }
    }
    for row in &mut cov {
        for cell in row.iter_mut() {
            *cell = normalize_zero(*cell / weight_sum);
        }
    }

    Ok(LabStats {
        valid_pixels,
        mean,
        cov: sym3_symmetrize(&cov),
    })
}

fn mat3_mul(a: &[[f64; 3]; 3], b: &[[f64; 3]; 3]) -> [[f64; 3]; 3] {
    let mut out = [[0.0f64; 3]; 3];
    for (out_row, a_row) in out.iter_mut().zip(a.iter()) {
        for (j, cell) in out_row.iter_mut().enumerate() {
            *cell = a_row[0] * b[0][j] + a_row[1] * b[1][j] + a_row[2] * b[2][j];
        }
    }
    out
}

fn sym3_symmetrize(m: &[[f64; 3]; 3]) -> [[f64; 3]; 3] {
    let mut out = *m;
    let m01 = 0.5 * (m[0][1] + m[1][0]);
    let m02 = 0.5 * (m[0][2] + m[2][0]);
    let m12 = 0.5 * (m[1][2] + m[2][1]);
    out[0][1] = m01;
    out[1][0] = m01;
    out[0][2] = m02;
    out[2][0] = m02;
    out[1][2] = m12;
    out[2][1] = m12;
    normalize_mat3(out)
}

fn add_regularization(m: &[[f64; 3]; 3], eps: f64) -> [[f64; 3]; 3] {
    let mut out = *m;
    out[0][0] += eps;
    out[1][1] += eps;
    out[2][2] += eps;
    sym3_symmetrize(&out)
}

fn frobenius_diff(a: &[[f64; 3]; 3], b: &[[f64; 3]; 3]) -> f64 {
    let mut sum_sq = 0.0f64;
    for (ra, rb) in a.iter().zip(b.iter()) {
        for (va, vb) in ra.iter().zip(rb.iter()) {
            let d = va - vb;
            sum_sq += d * d;
        }
    }
    normalize_zero(sum_sq.sqrt())
}

/// Deterministic 3x3 symmetric Jacobi eigendecomposition returning `(eigenvalues, V)`
/// where columns of `V` are orthonormal eigenvectors (`M ≈ V diag(λ) V^T`).
fn sym3_jacobi_eigen(mat: &[[f64; 3]; 3]) -> ([f64; 3], [[f64; 3]; 3]) {
    let mut a = sym3_symmetrize(mat);
    let mut v = IDENTITY_MAT3;

    let scale = a
        .iter()
        .flat_map(|row| row.iter())
        .fold(0.0_f64, |acc, &x| acc.max(x.abs()));
    if scale == 0.0 || !scale.is_finite() {
        return ([a[0][0], a[1][1], a[2][2]], v);
    }
    let tol = JACOBI_TOL * scale;

    for _ in 0..JACOBI_MAX_SWEEPS {
        let mut p = 0usize;
        let mut q = 1usize;
        let mut max_off = a[0][1].abs();
        if a[0][2].abs() > max_off {
            p = 0;
            q = 2;
            max_off = a[0][2].abs();
        }
        if a[1][2].abs() > max_off {
            p = 1;
            q = 2;
            max_off = a[1][2].abs();
        }
        if max_off <= tol {
            break;
        }

        let app = a[p][p];
        let aqq = a[q][q];
        let apq = a[p][q];
        let phi = 0.5 * (2.0 * apq).atan2(aqq - app);
        let c = phi.cos();
        let s = phi.sin();

        let third = 3 - p - q;
        let atp = a[third][p];
        let atq = a[third][q];
        a[third][p] = c * atp - s * atq;
        a[p][third] = a[third][p];
        a[third][q] = s * atp + c * atq;
        a[q][third] = a[third][q];

        a[p][p] = c * c * app - 2.0 * s * c * apq + s * s * aqq;
        a[q][q] = s * s * app + 2.0 * s * c * apq + c * c * aqq;
        a[p][q] = 0.0;
        a[q][p] = 0.0;

        for row in &mut v {
            let vrp = row[p];
            let vrq = row[q];
            row[p] = c * vrp - s * vrq;
            row[q] = s * vrp + c * vrq;
        }
    }

    ([a[0][0], a[1][1], a[2][2]], v)
}

fn sym3_reconstruct(eigs: [f64; 3], v: &[[f64; 3]; 3]) -> [[f64; 3]; 3] {
    let mut out = [[0.0f64; 3]; 3];
    for (i, out_row) in out.iter_mut().enumerate() {
        for (j, cell) in out_row.iter_mut().enumerate() {
            *cell = v[i][0] * eigs[0] * v[j][0]
                + v[i][1] * eigs[1] * v[j][1]
                + v[i][2] * eigs[2] * v[j][2];
        }
    }
    sym3_symmetrize(&out)
}

fn sym3_power(mat: &[[f64; 3]; 3], exp: f64, eig_floor: f64) -> [[f64; 3]; 3] {
    let (eigs, v) = sym3_jacobi_eigen(mat);
    let mapped = [
        eigs[0].max(eig_floor).powf(exp),
        eigs[1].max(eig_floor).powf(exp),
        eigs[2].max(eig_floor).powf(exp),
    ];
    sym3_reconstruct(mapped, &v)
}

fn compute_transform_matrix(
    src_cov: &[[f64; 3]; 3],
    ref_cov: &[[f64; 3]; 3],
    mode: ColorTransferMode,
    max_gain: f64,
    eps: f64,
) -> [[f64; 3]; 3] {
    let max_src_var = src_cov[0][0].max(src_cov[1][1]).max(src_cov[2][2]);
    if max_src_var <= DEGENERATE_VARIANCE_THRESHOLD {
        // Pure mean shift for solid/degenerate sources keeps distilled LUT corners smooth.
        return IDENTITY_MAT3;
    }

    match mode {
        ColorTransferMode::ReinhardDiagonal => {
            let mut diag = [[0.0f64; 3]; 3];
            for (c, row) in diag.iter_mut().enumerate() {
                if src_cov[c][c] <= DEGENERATE_VARIANCE_THRESHOLD {
                    row[c] = 1.0;
                } else {
                    let std_s = (src_cov[c][c] + eps).max(eps).sqrt();
                    let std_r = (ref_cov[c][c] + eps).max(eps).sqrt();
                    row[c] = normalize_zero((std_r / std_s).clamp(0.0, max_gain));
                }
            }
            diag
        }
        ColorTransferMode::OptimalTransportCovariance => {
            let src_reg = add_regularization(src_cov, eps);
            let ref_reg = add_regularization(ref_cov, eps);
            let s_half = sym3_power(&src_reg, 0.5, eps);
            let s_inv_half = sym3_power(&src_reg, -0.5, eps);
            let inner = sym3_symmetrize(&mat3_mul(&mat3_mul(&s_half, &ref_reg), &s_half));
            let inner_half = sym3_power(&inner, 0.5, 0.0);
            let raw = sym3_symmetrize(&mat3_mul(&mat3_mul(&s_inv_half, &inner_half), &s_inv_half));
            let (eigs, v) = sym3_jacobi_eigen(&raw);
            let clamped = [
                eigs[0].clamp(0.0, max_gain),
                eigs[1].clamp(0.0, max_gain),
                eigs[2].clamp(0.0, max_gain),
            ];
            sym3_reconstruct(clamped, &v)
        }
    }
}

fn transform_lab_pixel(
    lab: [f64; 3],
    model: &ColorTransferModel,
    preserve_luminance: bool,
    strength: f64,
) -> [f64; 3] {
    let t = &model.transform_matrix;
    let d0 = lab[0] - model.src_mean_lab[0];
    let d1 = lab[1] - model.src_mean_lab[1];
    let d2 = lab[2] - model.src_mean_lab[2];

    let mapped = [
        model.ref_mean_lab[0] + t[0][0] * d0 + t[0][1] * d1 + t[0][2] * d2,
        model.ref_mean_lab[1] + t[1][0] * d0 + t[1][1] * d1 + t[1][2] * d2,
        model.ref_mean_lab[2] + t[2][0] * d0 + t[2][1] * d1 + t[2][2] * d2,
    ];

    let out_l = if preserve_luminance {
        lab[0]
    } else {
        lab[0] + strength * (mapped[0] - lab[0])
    };
    let out_a = lab[1] + strength * (mapped[1] - lab[1]);
    let out_b = lab[2] + strength * (mapped[2] - lab[2]);

    normalize_vec3([out_l, out_a, out_b])
}

/// Fits a CIELAB color transfer model from source and reference Straight-Alpha RGBA8 images.
pub fn fit_color_transfer_model(
    src_rgba: &[u8],
    src_width: u32,
    src_height: u32,
    ref_rgba: &[u8],
    ref_width: u32,
    ref_height: u32,
    config: ColorTransferConfig,
) -> Result<ColorTransferModel, RenderError> {
    config.validate()?;
    validate_image_buffer(src_rgba, src_width, src_height, "source")?;
    validate_image_buffer(ref_rgba, ref_width, ref_height, "reference")?;

    let src_stats = compute_alpha_weighted_lab_stats(src_rgba, "source")?;
    let ref_stats = compute_alpha_weighted_lab_stats(ref_rgba, "reference")?;
    let transform_matrix = compute_transform_matrix(
        &src_stats.cov,
        &ref_stats.cov,
        config.mode,
        config.max_gain,
        config.covariance_eps,
    );

    Ok(ColorTransferModel {
        mode: config.mode,
        src_mean_lab: src_stats.mean,
        ref_mean_lab: ref_stats.mean,
        src_cov_lab: src_stats.cov,
        ref_cov_lab: ref_stats.cov,
        transform_matrix,
        max_gain: normalize_zero(config.max_gain),
        covariance_eps: normalize_zero(config.covariance_eps),
        valid_src_pixels: src_stats.valid_pixels,
        valid_ref_pixels: ref_stats.valid_pixels,
    })
}

/// Fits and applies a CIELAB color transfer look to `src_rgba`, returning the transformed
/// RGBA8 buffer (with `alpha == 0` pixels normalized to `[0, 0, 0, 0]`) and a full report.
pub fn transfer_color_look(
    src_rgba: &[u8],
    src_width: u32,
    src_height: u32,
    ref_rgba: &[u8],
    ref_width: u32,
    ref_height: u32,
    config: ColorTransferConfig,
) -> Result<ColorTransferResult, RenderError> {
    let model = fit_color_transfer_model(
        src_rgba, src_width, src_height, ref_rgba, ref_width, ref_height, config,
    )?;

    let mut out = vec![0u8; src_rgba.len()];
    for (src_px, dst_px) in src_rgba
        .as_chunks::<4>()
        .0
        .iter()
        .zip(out.as_chunks_mut::<4>().0.iter_mut())
    {
        if src_px[3] == 0 {
            dst_px.fill(0);
            continue;
        }
        if config.strength == 0.0 {
            dst_px.copy_from_slice(src_px);
            continue;
        }
        let lab = srgb_u8_to_cielab([src_px[0], src_px[1], src_px[2]]);
        let out_lab = transform_lab_pixel(lab, &model, config.preserve_luminance, config.strength);
        let out_rgb = cielab_to_srgb_u8(out_lab);
        dst_px[0] = out_rgb[0];
        dst_px[1] = out_rgb[1];
        dst_px[2] = out_rgb[2];
        dst_px[3] = src_px[3];
    }

    let out_stats = compute_alpha_weighted_lab_stats(&out, "output")?;
    let report = ColorTransferReport {
        width: src_width,
        height: src_height,
        mode: model.mode,
        strength: normalize_zero(config.strength),
        preserve_luminance: config.preserve_luminance,
        valid_src_pixels: model.valid_src_pixels,
        valid_ref_pixels: model.valid_ref_pixels,
        src_mean_lab: model.src_mean_lab,
        ref_mean_lab: model.ref_mean_lab,
        out_mean_lab: out_stats.mean,
        delta_e_before: delta_e76(model.src_mean_lab, model.ref_mean_lab),
        delta_e_after: delta_e76(out_stats.mean, model.ref_mean_lab),
        cov_frobenius_before: frobenius_diff(&model.src_cov_lab, &model.ref_cov_lab),
        cov_frobenius_after: frobenius_diff(&out_stats.cov, &model.ref_cov_lab),
        src_cov_lab: model.src_cov_lab,
        ref_cov_lab: model.ref_cov_lab,
        out_cov_lab: out_stats.cov,
    };

    Ok(ColorTransferResult { rgba: out, report })
}

/// Sanitizes a `.cube` LUT title by replacing control/line-break characters with spaces,
/// collapsing runs of whitespace, and trimming ends while preserving safe Unicode text.
fn sanitize_cube_title(raw: &str) -> String {
    let mut cleaned = String::with_capacity(raw.len());
    let mut last_was_ws = false;
    for ch in raw.chars() {
        let is_bad = ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}');
        if is_bad || ch.is_whitespace() {
            if !last_was_ws && !cleaned.is_empty() {
                cleaned.push(' ');
                last_was_ws = true;
            }
        } else {
            cleaned.push(ch);
            last_was_ws = false;
        }
    }
    cleaned.trim_end().to_string()
}

fn escape_cube_title(sanitized: &str) -> String {
    let mut escaped = String::with_capacity(sanitized.len());
    for ch in sanitized.chars() {
        match ch {
            '\\' => escaped.push_str("\\\\"),
            '"' => escaped.push_str("\\\""),
            other => escaped.push(other),
        }
    }
    escaped
}

/// Distills a fitted [`ColorTransferModel`] into an Adobe/DaVinci-compatible [`CubeLut3D`].
pub fn generate_color_transfer_cube_lut(
    model: &ColorTransferModel,
    grid_size: usize,
    title: &str,
    preserve_luminance: bool,
    strength: f64,
) -> Result<CubeLut3D, RenderError> {
    model.validate()?;
    let total_entries = validate_grid_size(grid_size)?;
    validate_unit_strength(strength, "strength")?;

    let mut clean_title = sanitize_cube_title(title);
    if clean_title.is_empty() {
        clean_title = DEFAULT_SANITIZED_TITLE.to_string();
    }

    let denom = (grid_size - 1) as f64;
    let mut entries = Vec::with_capacity(total_entries);
    // Adobe .cube order: R fastest, then G, then B.
    for bi in 0..grid_size {
        let b = bi as f64 / denom;
        for gi in 0..grid_size {
            let g = gi as f64 / denom;
            for ri in 0..grid_size {
                let r = ri as f64 / denom;
                let out_rgb = if strength == 0.0 {
                    normalize_vec3([r, g, b])
                } else {
                    let lab = srgb_norm_to_cielab([r, g, b]);
                    let out_lab = transform_lab_pixel(lab, model, preserve_luminance, strength);
                    cielab_to_srgb_norm(out_lab)
                };
                entries.push(out_rgb);
            }
        }
    }

    let lut = CubeLut3D {
        title: clean_title,
        grid_size,
        domain_min: [0.0, 0.0, 0.0],
        domain_max: [1.0, 1.0, 1.0],
        entries,
    };
    lut.validate()?;
    Ok(lut)
}

fn format_domain_value(raw: f64) -> String {
    let v = normalize_zero(raw);
    let fixed = format!("{v:.6}");
    let normalized_fixed = if fixed == "-0.000000" {
        "0.000000".to_string()
    } else {
        fixed
    };
    if let Ok(parsed) = normalized_fixed.parse::<f64>() {
        if (parsed - v).abs() <= 1e-12 && (v == 0.0 || parsed != 0.0) {
            return normalized_fixed;
        }
    }
    let exact = format!("{v}");
    if exact == "-0" {
        "0".to_string()
    } else {
        exact
    }
}

fn format_entry_value(raw: f64) -> String {
    let fixed = format!("{:.6}", normalize_zero(raw));
    if fixed == "-0.000000" {
        "0.000000".to_string()
    } else {
        fixed
    }
}

/// Serializes a validated [`CubeLut3D`] to Adobe / DaVinci `.cube` text format.
pub fn serialize_cube_lut(lut: &CubeLut3D) -> Result<String, RenderError> {
    lut.validate()?;
    let safe_title = escape_cube_title(&sanitize_cube_title(&lut.title));
    let mut out = String::with_capacity(128 + lut.entries.len() * 28);
    out.push_str(&format!("TITLE \"{safe_title}\"\n"));
    out.push_str(&format!("LUT_3D_SIZE {}\n", lut.grid_size));
    out.push_str(&format!(
        "DOMAIN_MIN {} {} {}\n",
        format_domain_value(lut.domain_min[0]),
        format_domain_value(lut.domain_min[1]),
        format_domain_value(lut.domain_min[2]),
    ));
    out.push_str(&format!(
        "DOMAIN_MAX {} {} {}\n",
        format_domain_value(lut.domain_max[0]),
        format_domain_value(lut.domain_max[1]),
        format_domain_value(lut.domain_max[2]),
    ));
    for entry in &lut.entries {
        out.push_str(&format!(
            "{} {} {}\n",
            format_entry_value(entry[0]),
            format_entry_value(entry[1]),
            format_entry_value(entry[2]),
        ));
    }
    if out.len() > MAX_CUBE_LUT_TEXT_BYTES {
        return Err(RenderError::InvalidRequest(format!(
            "Serialized .cube text exceeds limit {MAX_CUBE_LUT_TEXT_BYTES} bytes"
        )));
    }
    Ok(out)
}

fn parse_title_value(rest: &str) -> Result<String, RenderError> {
    let trimmed = rest.trim_start();
    if let Some(after_open) = trimmed.strip_prefix('"') {
        let mut decoded = String::new();
        let mut chars = after_open.chars();
        let mut closed = false;
        while let Some(ch) = chars.next() {
            match ch {
                '\\' => match chars.next() {
                    Some('\\') => decoded.push('\\'),
                    Some('"') => decoded.push('"'),
                    Some(other) => {
                        return Err(RenderError::InvalidRequest(format!(
                            "Unsupported escape sequence \\{other} in .cube TITLE"
                        )));
                    }
                    None => {
                        return Err(RenderError::InvalidRequest(
                            "Unterminated escape in .cube TITLE".to_string(),
                        ));
                    }
                },
                '"' => {
                    closed = true;
                    break;
                }
                other => decoded.push(other),
            }
        }
        if !closed {
            return Err(RenderError::InvalidRequest(
                "Unclosed quoted .cube TITLE".to_string(),
            ));
        }
        let trailing = chars.as_str().trim_start();
        if !trailing.is_empty() && !trailing.starts_with('#') {
            return Err(RenderError::InvalidRequest(
                "Unexpected trailing tokens after .cube TITLE".to_string(),
            ));
        }
        Ok(sanitize_cube_title(&decoded))
    } else {
        let unquoted = trimmed.split('#').next().unwrap_or("").trim();
        Ok(sanitize_cube_title(unquoted))
    }
}

fn parse_triplet_f64(line: &str, label: &str) -> Result<[f64; 3], RenderError> {
    let content = line.split('#').next().unwrap_or("").trim();
    let mut parts = content.split_ascii_whitespace();
    let a = parts
        .next()
        .ok_or_else(|| RenderError::InvalidRequest(format!("Missing 3 values in {label}")))?;
    let b = parts
        .next()
        .ok_or_else(|| RenderError::InvalidRequest(format!("Missing 3 values in {label}")))?;
    let c = parts
        .next()
        .ok_or_else(|| RenderError::InvalidRequest(format!("Missing 3 values in {label}")))?;
    if parts.next().is_some() {
        return Err(RenderError::InvalidRequest(format!(
            "Too many values in {label}"
        )));
    }
    let parse_one = |tok: &str| -> Result<f64, RenderError> {
        tok.parse::<f64>()
            .ok()
            .filter(|v| v.is_finite())
            .map(normalize_zero)
            .ok_or_else(|| {
                RenderError::InvalidRequest(format!(
                    "Non-finite or invalid number '{tok}' in {label}"
                ))
            })
    };
    Ok([parse_one(a)?, parse_one(b)?, parse_one(c)?])
}

/// Strictly parses an Adobe / DaVinci `.cube` 3D LUT text into a validated [`CubeLut3D`].
pub fn parse_cube_lut(text: &str) -> Result<CubeLut3D, RenderError> {
    if text.len() > MAX_CUBE_LUT_TEXT_BYTES {
        return Err(RenderError::InvalidRequest(format!(
            ".cube payload length {} exceeds limit {MAX_CUBE_LUT_TEXT_BYTES}",
            text.len()
        )));
    }
    let body = text.strip_prefix('\u{feff}').unwrap_or(text);

    let mut title: Option<String> = None;
    let mut grid_size: Option<usize> = None;
    let mut expected_entries: usize = 0;
    let mut domain_min: Option<[f64; 3]> = None;
    let mut domain_max: Option<[f64; 3]> = None;
    let mut entries: Vec<[f64; 3]> = Vec::new();
    let mut started_data = false;

    for (line_idx, raw_line) in body.split_inclusive('\n').enumerate() {
        let line_no = line_idx + 1;
        let line = match raw_line.strip_suffix('\n') {
            Some(no_lf) => no_lf.strip_suffix('\r').unwrap_or(no_lf),
            None => raw_line,
        };
        if line.chars().any(|c| {
            (c.is_control() && c != '\t') || matches!(c, '\u{2028}' | '\u{2029}' | '\u{feff}')
        }) {
            return Err(RenderError::InvalidRequest(format!(
                "Forbidden control or separator character on .cube line {line_no}"
            )));
        }

        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }

        let first_token = trimmed.split_ascii_whitespace().next().unwrap_or("");
        let keyword = first_token.to_ascii_uppercase();
        let is_header = matches!(
            keyword.as_str(),
            "TITLE" | "LUT_3D_SIZE" | "LUT_1D_SIZE" | "DOMAIN_MIN" | "DOMAIN_MAX"
        );

        if is_header {
            if started_data {
                return Err(RenderError::InvalidRequest(format!(
                    "Header keyword {keyword} appeared after LUT data on line {line_no}"
                )));
            }
            let rest = &trimmed[first_token.len()..];
            match keyword.as_str() {
                "TITLE" => {
                    if title.is_some() {
                        return Err(RenderError::InvalidRequest(format!(
                            "Duplicate TITLE directive on line {line_no}"
                        )));
                    }
                    title = Some(parse_title_value(rest)?);
                }
                "LUT_1D_SIZE" => {
                    return Err(RenderError::InvalidRequest(format!(
                        "LUT_1D_SIZE is not supported on line {line_no}; expected LUT_3D_SIZE"
                    )));
                }
                "LUT_3D_SIZE" => {
                    if grid_size.is_some() {
                        return Err(RenderError::InvalidRequest(format!(
                            "Duplicate LUT_3D_SIZE directive on line {line_no}"
                        )));
                    }
                    let size_tok = rest.split('#').next().unwrap_or("").trim();
                    let size_parts: Vec<&str> = size_tok.split_ascii_whitespace().collect();
                    if size_parts.len() != 1 {
                        return Err(RenderError::InvalidRequest(format!(
                            "Invalid LUT_3D_SIZE syntax on line {line_no}"
                        )));
                    }
                    let n = size_parts[0].parse::<usize>().map_err(|_| {
                        RenderError::InvalidRequest(format!(
                            "Invalid LUT_3D_SIZE integer on line {line_no}"
                        ))
                    })?;
                    expected_entries = validate_grid_size(n)?;
                    grid_size = Some(n);
                    entries.reserve(expected_entries);
                }
                "DOMAIN_MIN" => {
                    if domain_min.is_some() {
                        return Err(RenderError::InvalidRequest(format!(
                            "Duplicate DOMAIN_MIN directive on line {line_no}"
                        )));
                    }
                    domain_min = Some(parse_triplet_f64(rest, "DOMAIN_MIN")?);
                }
                "DOMAIN_MAX" => {
                    if domain_max.is_some() {
                        return Err(RenderError::InvalidRequest(format!(
                            "Duplicate DOMAIN_MAX directive on line {line_no}"
                        )));
                    }
                    domain_max = Some(parse_triplet_f64(rest, "DOMAIN_MAX")?);
                }
                _ => {}
            }
            continue;
        }

        // Reject unknown alphabetic directives explicitly.
        if first_token
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        {
            return Err(RenderError::InvalidRequest(format!(
                "Unsupported .cube keyword '{first_token}' on line {line_no}"
            )));
        }

        if grid_size.is_none() {
            return Err(RenderError::InvalidRequest(format!(
                "LUT data appeared before LUT_3D_SIZE on line {line_no}"
            )));
        }
        started_data = true;
        if entries.len() >= expected_entries {
            return Err(RenderError::InvalidRequest(format!(
                "Too many LUT entries (expected {expected_entries}) on line {line_no}"
            )));
        }
        let rgb = parse_triplet_f64(trimmed, &format!("line {line_no}"))?;
        if !rgb.iter().all(|v| (0.0..=1.0).contains(v)) {
            return Err(RenderError::InvalidRequest(format!(
                "LUT entry out of [0.0, 1.0] range on line {line_no}: {rgb:?}"
            )));
        }
        entries.push(rgb);
    }

    let n = grid_size.ok_or_else(|| {
        RenderError::InvalidRequest("Missing required LUT_3D_SIZE directive".to_string())
    })?;
    if entries.len() != expected_entries {
        return Err(RenderError::InvalidRequest(format!(
            "Insufficient LUT entries: expected {expected_entries}, got {}",
            entries.len()
        )));
    }

    let dmin = domain_min.unwrap_or([0.0, 0.0, 0.0]);
    let dmax = domain_max.unwrap_or([1.0, 1.0, 1.0]);
    validate_domain(&dmin, &dmax)?;

    let lut = CubeLut3D {
        title: title.unwrap_or_else(|| DEFAULT_SANITIZED_TITLE.to_string()),
        grid_size: n,
        domain_min: normalize_vec3(dmin),
        domain_max: normalize_vec3(dmax),
        entries,
    };
    lut.validate()?;
    Ok(lut)
}

#[inline]
fn sample_tetrahedral(lut: &CubeLut3D, r_in: f64, g_in: f64, b_in: f64) -> [f64; 3] {
    let n = lut.grid_size;
    let max_idx = (n - 1) as f64;
    let r = ((r_in - lut.domain_min[0]) / (lut.domain_max[0] - lut.domain_min[0])).clamp(0.0, 1.0);
    let g = ((g_in - lut.domain_min[1]) / (lut.domain_max[1] - lut.domain_min[1])).clamp(0.0, 1.0);
    let b = ((b_in - lut.domain_min[2]) / (lut.domain_max[2] - lut.domain_min[2])).clamp(0.0, 1.0);

    let sr = r * max_idx;
    let sg = g * max_idx;
    let sb = b * max_idx;
    let r0 = (sr.floor() as usize).min(n - 2);
    let g0 = (sg.floor() as usize).min(n - 2);
    let b0 = (sb.floor() as usize).min(n - 2);
    let fr = sr - r0 as f64;
    let fg = sg - g0 as f64;
    let fb = sb - b0 as f64;

    let stride_g = n;
    let stride_b = n * n;
    let idx = |ri: usize, gi: usize, bi: usize| bi * stride_b + gi * stride_g + ri;

    let c000 = lut.entries[idx(r0, g0, b0)];
    let c100 = lut.entries[idx(r0 + 1, g0, b0)];
    let c010 = lut.entries[idx(r0, g0 + 1, b0)];
    let c110 = lut.entries[idx(r0 + 1, g0 + 1, b0)];
    let c001 = lut.entries[idx(r0, g0, b0 + 1)];
    let c101 = lut.entries[idx(r0 + 1, g0, b0 + 1)];
    let c011 = lut.entries[idx(r0, g0 + 1, b0 + 1)];
    let c111 = lut.entries[idx(r0 + 1, g0 + 1, b0 + 1)];

    let mut out = [0.0f64; 3];
    for (c, out_ch) in out.iter_mut().enumerate() {
        let v = if fr >= fg && fg >= fb {
            c000[c] + fr * (c100[c] - c000[c]) + fg * (c110[c] - c100[c]) + fb * (c111[c] - c110[c])
        } else if fr >= fb && fb > fg {
            c000[c] + fr * (c100[c] - c000[c]) + fb * (c101[c] - c100[c]) + fg * (c111[c] - c101[c])
        } else if fb > fr && fr >= fg {
            c000[c] + fb * (c001[c] - c000[c]) + fr * (c101[c] - c001[c]) + fg * (c111[c] - c101[c])
        } else if fg > fr && fr >= fb {
            c000[c] + fg * (c010[c] - c000[c]) + fr * (c110[c] - c010[c]) + fb * (c111[c] - c110[c])
        } else if fg >= fb && fb > fr {
            c000[c] + fg * (c010[c] - c000[c]) + fb * (c011[c] - c010[c]) + fr * (c111[c] - c011[c])
        } else {
            c000[c] + fb * (c001[c] - c000[c]) + fg * (c011[c] - c001[c]) + fr * (c111[c] - c011[c])
        };
        *out_ch = v.clamp(0.0, 1.0);
    }
    out
}

/// Applies a validated [`CubeLut3D`] to a Straight-Alpha RGBA8 image using DaVinci Resolve
/// standard 6-tetrahedron interpolation.
///
/// `alpha` is preserved bit-exact; `alpha == 0` pixels are normalized to `[0, 0, 0, 0]`.
/// When `strength == 0.0`, visible pixels are returned bit-exact.
pub fn apply_cube_lut_tetrahedral(
    rgba: &[u8],
    width: u32,
    height: u32,
    lut: &CubeLut3D,
    strength: f64,
) -> Result<Vec<u8>, RenderError> {
    validate_image_buffer(rgba, width, height, "image")?;
    lut.validate()?;
    validate_unit_strength(strength, "strength")?;

    let mut out = vec![0u8; rgba.len()];
    for (src_px, dst_px) in rgba
        .as_chunks::<4>()
        .0
        .iter()
        .zip(out.as_chunks_mut::<4>().0.iter_mut())
    {
        if src_px[3] == 0 {
            dst_px.fill(0);
            continue;
        }
        if strength == 0.0 {
            dst_px.copy_from_slice(src_px);
            continue;
        }
        let r = f64::from(src_px[0]) / 255.0;
        let g = f64::from(src_px[1]) / 255.0;
        let b = f64::from(src_px[2]) / 255.0;
        let mapped = sample_tetrahedral(lut, r, g, b);
        let out_r = (r + strength * (mapped[0] - r)).clamp(0.0, 1.0);
        let out_g = (g + strength * (mapped[1] - g)).clamp(0.0, 1.0);
        let out_b = (b + strength * (mapped[2] - b)).clamp(0.0, 1.0);
        dst_px[0] = (out_r * 255.0).round().clamp(0.0, 255.0) as u8;
        dst_px[1] = (out_g * 255.0).round().clamp(0.0, 255.0) as u8;
        dst_px[2] = (out_b * 255.0).round().clamp(0.0, 255.0) as u8;
        dst_px[3] = src_px[3];
    }
    Ok(out)
}
