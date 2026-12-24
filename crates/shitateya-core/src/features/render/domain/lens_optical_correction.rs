//! Pure-Rust, MIT-only, deterministic physical lens optical correction engine.
//!
//! Capabilities:
//! - Brown-Conrady 5-coefficient distortion model (`k1`, `k2`, `k3`, `p1`, `p2`)
//!   with principal-point offset (`principal_offset_x`, `principal_offset_y`) on
//!   `half_diag`-normalized sensor coordinates (`r = 1.0` at image corners).
//! - Analytical 2x2 Jacobian damped Newton-Raphson inverse (`undistort_normalized_point`)
//!   with singular Jacobian, radial fold-over, opposite-branch, and non-convergence guards.
//! - Automatic safe crop zoom (`compute_auto_crop_zoom`) searching perimeter and
//!   interior `33x33` grids across all R/G/B channels so `out_of_bounds_pixels == 0`.
//! - RGBA8 backward-mapping optical correction (`apply_lens_optical_correction_rgba8`):
//!   - Anamorphic horizontal desqueeze (`1.0..=2.0`) with endpoint-aligned scaling.
//!   - Lateral chromatic aberration per-channel radial scaling (green reference).
//!   - `Bilinear` and negative-lobe-clamped `BicubicCatmullRom` resampling.
//!   - Closed-form optical `cos^4`-like vignette flattening in IEC 61966-2-1 linear
//!     light (reusing [`crate::features::render::domain::color_space`], bypassed when
//!     `vignette_amount == 0.0` or at exact center `gain == 1.0`).
//!   - Strict Straight Alpha isolation via premultiplied sampling, per-channel alpha
//!     unpremultiplication, zero reading of hidden RGB on `alpha == 0` pixels, and
//!     output `[0, 0, 0, 0]` normalization.

use serde::{Deserialize, Serialize};

use crate::features::render::domain::color_space::{linear_to_srgb, srgb_to_linear};
use crate::features::render::domain::RenderError;

/// Maximum pixel budget per image (`4096 * 4096 = 16,777,216` px), enforced on
/// both input and post-desqueeze output dimensions before allocation.
pub const MAX_LENS_CORRECTION_PIXELS: usize = 16 * 1024 * 1024;
/// Maximum absolute principal-point offset in normalized `half_diag` units.
pub const MAX_PRINCIPAL_OFFSET: f64 = 0.2;
/// Maximum absolute first-order radial distortion coefficient `k1`.
pub const MAX_RADIAL_K1: f64 = 0.8;
/// Maximum absolute second-order radial distortion coefficient `k2`.
pub const MAX_RADIAL_K2: f64 = 0.5;
/// Maximum absolute third-order radial distortion coefficient `k3`.
pub const MAX_RADIAL_K3: f64 = 0.3;
/// Maximum absolute tangential distortion coefficient `p1` / `p2`.
pub const MAX_TANGENTIAL_P: f64 = 0.15;
/// Minimum anamorphic horizontal desqueeze factor (identity).
pub const MIN_ANAMORPHIC_DESQUEEZE: f64 = 1.0;
/// Maximum anamorphic horizontal desqueeze factor.
pub const MAX_ANAMORPHIC_DESQUEEZE: f64 = 2.0;
/// Maximum absolute lateral chromatic aberration radial scale offset (`R` / `B`).
pub const MAX_CA_SCALE_OFFSET: f64 = 0.05;
/// Maximum absolute vignette correction/falloff strength.
pub const MAX_VIGNETTE_AMOUNT: f64 = 1.0;
/// Minimum vignette midpoint parameter.
pub const MIN_VIGNETTE_MIDPOINT: f64 = 0.0;
/// Maximum vignette midpoint parameter.
pub const MAX_VIGNETTE_MIDPOINT: f64 = 1.0;
/// Default vignette midpoint parameter.
pub const DEFAULT_VIGNETTE_MIDPOINT: f64 = 0.5;
/// Maximum absolute vignette roundness parameter.
pub const MAX_VIGNETTE_ROUNDNESS: f64 = 1.0;
/// Upper search bound for automatic safe crop uniform zoom.
pub const MAX_AUTO_CROP_ZOOM: f64 = 16.0;
/// Maximum damped Newton-Raphson iterations for `undistort_normalized_point`.
pub const DEFAULT_NEWTON_MAX_ITERS: usize = 24;
/// Target residual norm for damped Newton-Raphson termination.
pub const DEFAULT_NEWTON_TOL: f64 = 1e-10;

const NEWTON_ACCEPT_TOL: f64 = 1e-6;
const JACOBIAN_DET_FLOOR: f64 = 1e-12;
const NEWTON_BACKTRACK_STEPS: usize = 12;
const ORIGIN_BRANCH_EPS_SQ: f64 = 1e-12;
const AUTO_CROP_EDGE_SAMPLES: usize = 65;
const AUTO_CROP_INTERIOR_SAMPLES: usize = 33;
const AUTO_CROP_COARSE_STEPS: usize = 64;
const AUTO_CROP_BISECT_ITERS: usize = 48;
const AUTO_CROP_SAFETY_MARGIN: f64 = 1e-6;
const VIGNETTE_STRENGTH_SCALE: f64 = 0.72;
const VIGNETTE_MIN_GAIN: f64 = 0.25;
const VIGNETTE_MAX_GAIN: f64 = 4.0;
const DEGENERATE_HALF_EXTENT_FLOOR: f64 = 1e-9;
const BOUNDS_EPS: f64 = 1e-11;

/// Resampling kernel used during backward-mapped lens warping.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum LensWarpFilter {
    /// 4-tap bilinear interpolation.
    Bilinear,
    /// 4x4 Catmull-Rom bicubic interpolation (`a = -0.5`) with negative-lobe clamping.
    #[default]
    BicubicCatmullRom,
}

/// Complete physical lens optical correction profile.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct LensOpticalProfile {
    /// Normalized optical center X offset (`-0.2..=0.2`, `half_diag` units).
    pub principal_offset_x: f64,
    /// Normalized optical center Y offset (`-0.2..=0.2`, `half_diag` units).
    pub principal_offset_y: f64,
    /// First-order radial distortion coefficient (`-0.8..=0.8`).
    pub k1: f64,
    /// Second-order radial distortion coefficient (`-0.5..=0.5`).
    pub k2: f64,
    /// Third-order radial distortion coefficient (`-0.3..=0.3`).
    pub k3: f64,
    /// First tangential (decentering) distortion coefficient (`-0.15..=0.15`).
    pub p1: f64,
    /// Second tangential (decentering) distortion coefficient (`-0.15..=0.15`).
    pub p2: f64,
    /// Anamorphic horizontal desqueeze factor (`1.0..=2.0`, `1.0` = no desqueeze).
    pub anamorphic_desqueeze: f64,
    /// Lateral chromatic aberration red-channel radial scale offset (`-0.05..=0.05`).
    pub red_scale_offset: f64,
    /// Lateral chromatic aberration blue-channel radial scale offset (`-0.05..=0.05`).
    pub blue_scale_offset: f64,
    /// Vignette adjustment strength (`-1.0..=1.0`; positive brightens corners).
    pub vignette_amount: f64,
    /// Vignette falloff midpoint (`0.0..=1.0`, default `0.5`).
    pub vignette_midpoint: f64,
    /// Vignette shape roundness (`-1.0..=1.0`; `-1.0` = image-aspect ellipse, `+1.0` = circle).
    pub vignette_roundness: f64,
    /// Automatically zoom uniformly to eliminate out-of-bounds borders.
    pub auto_crop: bool,
    /// Interpolation filter used when sampling the source RGBA8 image.
    pub filter: LensWarpFilter,
}

impl Default for LensOpticalProfile {
    fn default() -> Self {
        Self {
            principal_offset_x: 0.0,
            principal_offset_y: 0.0,
            k1: 0.0,
            k2: 0.0,
            k3: 0.0,
            p1: 0.0,
            p2: 0.0,
            anamorphic_desqueeze: MIN_ANAMORPHIC_DESQUEEZE,
            red_scale_offset: 0.0,
            blue_scale_offset: 0.0,
            vignette_amount: 0.0,
            vignette_midpoint: DEFAULT_VIGNETTE_MIDPOINT,
            vignette_roundness: 0.0,
            auto_crop: false,
            filter: LensWarpFilter::BicubicCatmullRom,
        }
    }
}

impl LensOpticalProfile {
    /// Validates every parameter bound and rejects non-finite values regardless
    /// of sign bit.
    pub fn validate(&self) -> Result<(), RenderError> {
        check_finite_range(
            "principal_offset_x",
            self.principal_offset_x,
            -MAX_PRINCIPAL_OFFSET,
            MAX_PRINCIPAL_OFFSET,
        )?;
        check_finite_range(
            "principal_offset_y",
            self.principal_offset_y,
            -MAX_PRINCIPAL_OFFSET,
            MAX_PRINCIPAL_OFFSET,
        )?;
        check_finite_range("k1", self.k1, -MAX_RADIAL_K1, MAX_RADIAL_K1)?;
        check_finite_range("k2", self.k2, -MAX_RADIAL_K2, MAX_RADIAL_K2)?;
        check_finite_range("k3", self.k3, -MAX_RADIAL_K3, MAX_RADIAL_K3)?;
        check_finite_range("p1", self.p1, -MAX_TANGENTIAL_P, MAX_TANGENTIAL_P)?;
        check_finite_range("p2", self.p2, -MAX_TANGENTIAL_P, MAX_TANGENTIAL_P)?;
        check_finite_range(
            "anamorphic_desqueeze",
            self.anamorphic_desqueeze,
            MIN_ANAMORPHIC_DESQUEEZE,
            MAX_ANAMORPHIC_DESQUEEZE,
        )?;
        check_finite_range(
            "red_scale_offset",
            self.red_scale_offset,
            -MAX_CA_SCALE_OFFSET,
            MAX_CA_SCALE_OFFSET,
        )?;
        check_finite_range(
            "blue_scale_offset",
            self.blue_scale_offset,
            -MAX_CA_SCALE_OFFSET,
            MAX_CA_SCALE_OFFSET,
        )?;
        check_finite_range(
            "vignette_amount",
            self.vignette_amount,
            -MAX_VIGNETTE_AMOUNT,
            MAX_VIGNETTE_AMOUNT,
        )?;
        check_finite_range(
            "vignette_midpoint",
            self.vignette_midpoint,
            MIN_VIGNETTE_MIDPOINT,
            MAX_VIGNETTE_MIDPOINT,
        )?;
        check_finite_range(
            "vignette_roundness",
            self.vignette_roundness,
            -MAX_VIGNETTE_ROUNDNESS,
            MAX_VIGNETTE_ROUNDNESS,
        )?;
        Ok(())
    }

    fn normalized(&self) -> Self {
        Self {
            principal_offset_x: normalize_zero(self.principal_offset_x),
            principal_offset_y: normalize_zero(self.principal_offset_y),
            k1: normalize_zero(self.k1),
            k2: normalize_zero(self.k2),
            k3: normalize_zero(self.k3),
            p1: normalize_zero(self.p1),
            p2: normalize_zero(self.p2),
            anamorphic_desqueeze: normalize_zero(self.anamorphic_desqueeze),
            red_scale_offset: normalize_zero(self.red_scale_offset),
            blue_scale_offset: normalize_zero(self.blue_scale_offset),
            vignette_amount: normalize_zero(self.vignette_amount),
            vignette_midpoint: normalize_zero(self.vignette_midpoint),
            vignette_roundness: normalize_zero(self.vignette_roundness),
            auto_crop: self.auto_crop,
            filter: self.filter,
        }
    }

    fn has_distortion(&self) -> bool {
        self.k1 != 0.0 || self.k2 != 0.0 || self.k3 != 0.0 || self.p1 != 0.0 || self.p2 != 0.0
    }

    fn is_geometry_identity(&self) -> bool {
        !self.has_distortion()
            && self.principal_offset_x == 0.0
            && self.principal_offset_y == 0.0
            && self.red_scale_offset == 0.0
            && self.blue_scale_offset == 0.0
            && self.anamorphic_desqueeze == 1.0
    }

    fn is_full_identity(&self) -> bool {
        self.is_geometry_identity() && self.vignette_amount == 0.0
    }
}

/// Metrics returned alongside a corrected RGBA8 frame.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct LensCorrectionReport {
    pub input_width: u32,
    pub input_height: u32,
    pub output_width: u32,
    pub output_height: u32,
    pub auto_crop_zoom: f64,
    pub out_of_bounds_pixels: usize,
    pub vignette_min_gain: f64,
    pub vignette_max_gain: f64,
    pub identity_bypassed: bool,
}

/// Output RGBA8 buffer and optical correction diagnostics.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LensCorrectionResult {
    pub rgba8: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub report: LensCorrectionReport,
}

/// Precomputed coordinate mapping geometry shared by auto-crop and warping.
#[derive(Debug, Clone, Copy)]
struct LensGeometry {
    in_w: u32,
    in_h: u32,
    out_w: u32,
    out_h: u32,
    max_x: f64,
    max_y: f64,
    half_w_norm: f64,
    half_h_norm: f64,
    norm_radius: f64,
    pcx: f64,
    pcy: f64,
    out_cx: f64,
    out_cy: f64,
    out_scale_x: f64,
    out_scale_y: f64,
}

impl LensGeometry {
    fn build(in_w: u32, in_h: u32, profile: &LensOpticalProfile) -> Result<Self, RenderError> {
        let in_pixels = checked_pixel_count(in_w, in_h, "input")?;
        let _ = in_pixels.checked_mul(4).ok_or_else(|| {
            RenderError::InvalidRequest("Input RGBA8 byte length overflows usize".to_string())
        })?;

        let out_w = if profile.anamorphic_desqueeze == 1.0 {
            in_w
        } else {
            let scaled = (f64::from(in_w) * profile.anamorphic_desqueeze)
                .round()
                .max(1.0);
            if !scaled.is_finite() || scaled > f64::from(u32::MAX) {
                return Err(RenderError::InvalidRequest(format!(
                    "Anamorphic output width overflows u32: {scaled}"
                )));
            }
            scaled as u32
        };
        let out_h = in_h;
        let out_pixels = checked_pixel_count(out_w, out_h, "output")?;
        let _ = out_pixels.checked_mul(4).ok_or_else(|| {
            RenderError::InvalidRequest("Output RGBA8 byte length overflows usize".to_string())
        })?;

        let cx = (f64::from(in_w) - 1.0) * 0.5;
        let cy = (f64::from(in_h) - 1.0) * 0.5;
        let norm_radius = if in_w == 1 && in_h == 1 {
            1.0
        } else {
            (cx * cx + cy * cy).sqrt()
        };
        let pcx = cx + profile.principal_offset_x * norm_radius;
        let pcy = cy + profile.principal_offset_y * norm_radius;
        let out_cx = (f64::from(out_w) - 1.0) * 0.5;
        let out_cy = (f64::from(out_h) - 1.0) * 0.5;
        let out_scale_x = if in_w > 1 && out_w > 1 {
            norm_radius * ((f64::from(out_w) - 1.0) / (f64::from(in_w) - 1.0))
        } else {
            norm_radius
        };

        Ok(Self {
            in_w,
            in_h,
            out_w,
            out_h,
            max_x: f64::from(in_w - 1),
            max_y: f64::from(in_h - 1),
            half_w_norm: (cx / norm_radius).max(DEGENERATE_HALF_EXTENT_FLOOR),
            half_h_norm: (cy / norm_radius).max(DEGENERATE_HALF_EXTENT_FLOOR),
            norm_radius,
            pcx,
            pcy,
            out_cx,
            out_cy,
            out_scale_x,
            out_scale_y: norm_radius,
        })
    }

    #[inline]
    fn sample_distorted_norm(
        &self,
        ox: f64,
        oy: f64,
        zoom: f64,
        profile: &LensOpticalProfile,
    ) -> Result<(f64, f64), RenderError> {
        let xu = (ox - self.out_cx) / (self.out_scale_x * zoom);
        let yu = (oy - self.out_cy) / (self.out_scale_y * zoom);
        distort_point_unchecked(xu, yu, profile)
    }

    #[inline]
    fn source_pixel(&self, xd: f64, yd: f64, scale_offset: f64) -> (f64, f64) {
        let scale = 1.0 + scale_offset;
        (
            xd * scale * self.norm_radius + self.pcx,
            yd * scale * self.norm_radius + self.pcy,
        )
    }

    #[inline]
    fn is_in_bounds(&self, sx: f64, sy: f64) -> bool {
        sx.is_finite()
            && sy.is_finite()
            && sx >= -BOUNDS_EPS
            && sx <= self.max_x + BOUNDS_EPS
            && sy >= -BOUNDS_EPS
            && sy <= self.max_y + BOUNDS_EPS
    }
}

/// Applies the forward Brown-Conrady radial and tangential distortion model to
/// principal-centered normalized coordinates `(x, y)`.
///
/// Formula:
/// - `r^2 = x^2 + y^2`, `radial = 1 + k1*r^2 + k2*r^4 + k3*r^6`
/// - `xd = x*radial + 2*p1*x*y + p2*(r^2 + 2*x^2)`
/// - `yd = y*radial + p1*(r^2 + 2*y^2) + 2*p2*x*y`
pub fn distort_normalized_point(
    x: f64,
    y: f64,
    profile: &LensOpticalProfile,
) -> Result<(f64, f64), RenderError> {
    if !x.is_finite() || !y.is_finite() {
        return Err(RenderError::InvalidRequest(format!(
            "distort_normalized_point requires finite coordinates, got ({x}, {y})"
        )));
    }
    profile.validate()?;
    let p = profile.normalized();
    distort_point_unchecked(normalize_zero(x), normalize_zero(y), &p)
}

/// Inverts the Brown-Conrady distortion model using damped Newton-Raphson with
/// an exact analytical 2x2 Jacobian.
///
/// Rejects singular Jacobians (`|det| < 1e-12`), radial sign flips
/// (`radial <= 0.0`), opposite-branch convergence (`x*xd + y*yd < 0.0` away from
/// the origin), and non-convergence (final residual `>= 1e-6`).
pub fn undistort_normalized_point(
    xd: f64,
    yd: f64,
    profile: &LensOpticalProfile,
) -> Result<(f64, f64), RenderError> {
    if !xd.is_finite() || !yd.is_finite() {
        return Err(RenderError::InvalidRequest(format!(
            "undistort_normalized_point requires finite coordinates, got ({xd}, {yd})"
        )));
    }
    profile.validate()?;
    let p = profile.normalized();
    let xd = normalize_zero(xd);
    let yd = normalize_zero(yd);
    if !p.has_distortion() {
        return Ok((xd, yd));
    }

    let dist_d_sq = xd * xd + yd * yd;
    let mut x = xd;
    let mut y = yd;

    for _ in 0..DEFAULT_NEWTON_MAX_ITERS {
        let eval = eval_distort_and_jacobian(x, y, &p)?;
        let rx = eval.xd - xd;
        let ry = eval.yd - yd;
        let err_sq = rx * rx + ry * ry;
        if err_sq <= DEFAULT_NEWTON_TOL * DEFAULT_NEWTON_TOL {
            ensure_physical_branch(x, y, xd, yd, dist_d_sq, eval.radial)?;
            return Ok((normalize_zero(x), normalize_zero(y)));
        }

        let det = eval.j00 * eval.j11 - eval.j01 * eval.j10;
        if !det.is_finite() || det.abs() < JACOBIAN_DET_FLOOR {
            return Err(RenderError::InvalidRequest(
                "Brown-Conrady Jacobian is singular or near-singular at requested point"
                    .to_string(),
            ));
        }

        let step_x = (eval.j11 * rx - eval.j01 * ry) / det;
        let step_y = (-eval.j10 * rx + eval.j00 * ry) / det;
        if !step_x.is_finite() || !step_y.is_finite() {
            return Err(RenderError::InvalidRequest(
                "Brown-Conrady Newton step became non-finite".to_string(),
            ));
        }

        let mut alpha = 1.0;
        let mut accepted = false;
        for _ in 0..NEWTON_BACKTRACK_STEPS {
            let nx = x - alpha * step_x;
            let ny = y - alpha * step_y;
            if nx.is_finite() && ny.is_finite() {
                if let Ok((nfx, nfy, nradial)) = distort_point_with_radial(nx, ny, &p) {
                    let nrx = nfx - xd;
                    let nry = nfy - yd;
                    let nerr_sq = nrx * nrx + nry * nry;
                    let same_branch = dist_d_sq <= ORIGIN_BRANCH_EPS_SQ || nx * xd + ny * yd >= 0.0;
                    if nerr_sq.is_finite() && nradial > 0.0 && same_branch && nerr_sq < err_sq {
                        x = nx;
                        y = ny;
                        accepted = true;
                        break;
                    }
                }
            }
            alpha *= 0.5;
        }

        if !accepted {
            break;
        }
    }

    let (fx, fy, radial) = distort_point_with_radial(x, y, &p)?;
    let rx = fx - xd;
    let ry = fy - yd;
    let err_sq = rx * rx + ry * ry;
    if !err_sq.is_finite() || err_sq >= NEWTON_ACCEPT_TOL * NEWTON_ACCEPT_TOL {
        return Err(RenderError::InvalidRequest(format!(
            "Brown-Conrady inverse failed to converge at ({xd}, {yd})"
        )));
    }
    ensure_physical_branch(x, y, xd, yd, dist_d_sq, radial)?;
    Ok((normalize_zero(x), normalize_zero(y)))
}

/// Computes the minimum uniform zoom factor `>= 1.0` so that perimeter and
/// interior `33x33` output samples across all R/G/B channels map strictly
/// inside `[0, width - 1] x [0, height - 1]`.
///
/// Returns `1.0` exactly when the profile is geometrically identical
/// (including `anamorphic_desqueeze == 1.0`). Rejects configurations that
/// remain out of bounds even at `MAX_AUTO_CROP_ZOOM`.
pub fn compute_auto_crop_zoom(
    width: u32,
    height: u32,
    profile: &LensOpticalProfile,
) -> Result<f64, RenderError> {
    profile.validate()?;
    let p = profile.normalized();
    let geom = LensGeometry::build(width, height, &p)?;
    if p.is_geometry_identity() {
        return Ok(1.0);
    }

    if all_crop_samples_in_bounds(&geom, 1.0, &p)?
        && all_perimeter_pixels_in_bounds(&geom, 1.0, &p)?
    {
        return Ok(1.0);
    }

    // Coarse forward scan finds the lowest feasible zoom bracket even for
    // non-monotonic higher-order radial polynomials (e.g. k1=+0.8, k2=-0.5, k3=-0.3).
    let mut prev_zoom = 1.0;
    let mut feasible_hi = None;
    for step in 1..=AUTO_CROP_COARSE_STEPS {
        let frac = step as f64 / AUTO_CROP_COARSE_STEPS as f64;
        let zoom = 1.0 + (MAX_AUTO_CROP_ZOOM - 1.0) * (frac * frac);
        if all_crop_samples_in_bounds(&geom, zoom, &p)? {
            feasible_hi = Some(zoom);
            break;
        }
        prev_zoom = zoom;
    }

    let mut hi = feasible_hi.ok_or_else(|| {
        RenderError::InvalidRequest(format!(
            "Auto-crop could not fit frame within source bounds up to zoom {MAX_AUTO_CROP_ZOOM}"
        ))
    })?;
    let mut lo = prev_zoom;

    for _ in 0..AUTO_CROP_BISECT_ITERS {
        let mid = (lo + hi) * 0.5;
        if all_crop_samples_in_bounds(&geom, mid, &p)? {
            hi = mid;
        } else {
            lo = mid;
        }
    }

    let padded = (hi * (1.0 + AUTO_CROP_SAFETY_MARGIN)).min(MAX_AUTO_CROP_ZOOM);
    let mut result = if all_crop_samples_in_bounds(&geom, padded, &p)? {
        padded
    } else {
        hi
    };

    // Exhaustively verify every integer perimeter pixel so discrete lattice gaps
    // on high-order non-monotonic polynomials can never leak out-of-bounds pixels.
    let mut verified = all_perimeter_pixels_in_bounds(&geom, result, &p)?;
    if !verified {
        let mut grow_lo = result;
        let mut grow_hi = (result * 1.005).min(MAX_AUTO_CROP_ZOOM);
        let mut found = false;
        while grow_lo < MAX_AUTO_CROP_ZOOM {
            if all_perimeter_pixels_in_bounds(&geom, grow_hi, &p)?
                && all_crop_samples_in_bounds(&geom, grow_hi, &p)?
            {
                found = true;
                break;
            }
            if grow_hi >= MAX_AUTO_CROP_ZOOM {
                break;
            }
            grow_lo = grow_hi;
            grow_hi = (grow_hi * 1.02).min(MAX_AUTO_CROP_ZOOM);
        }
        if !found {
            return Err(RenderError::InvalidRequest(format!(
                "Auto-crop could not fit all perimeter pixels within source bounds up to zoom {MAX_AUTO_CROP_ZOOM}"
            )));
        }
        for _ in 0..24 {
            let mid = (grow_lo + grow_hi) * 0.5;
            if all_perimeter_pixels_in_bounds(&geom, mid, &p)?
                && all_crop_samples_in_bounds(&geom, mid, &p)?
            {
                grow_hi = mid;
            } else {
                grow_lo = mid;
            }
        }
        result = grow_hi;
        verified = all_perimeter_pixels_in_bounds(&geom, result, &p)?;
    }
    if !verified {
        return Err(RenderError::InvalidRequest(
            "Auto-crop perimeter verification failed".to_string(),
        ));
    }

    Ok(normalize_zero(result.max(1.0)))
}

/// Applies physical Brown-Conrady distortion correction, anamorphic desqueeze,
/// lateral chromatic aberration R/B alignment, optional auto-crop zoom, linear
/// optical vignette flattening, and Straight-Alpha-safe resampling to an RGBA8
/// image buffer.
pub fn apply_lens_optical_correction_rgba8(
    src_rgba8: &[u8],
    width: u32,
    height: u32,
    profile: &LensOpticalProfile,
) -> Result<LensCorrectionResult, RenderError> {
    profile.validate()?;
    let p = profile.normalized();
    let geom = LensGeometry::build(width, height, &p)?;

    let expected_src_len = checked_pixel_count(width, height, "input")?
        .checked_mul(4)
        .ok_or_else(|| {
            RenderError::InvalidRequest("Input RGBA8 byte length overflows usize".to_string())
        })?;
    if src_rgba8.len() != expected_src_len {
        return Err(RenderError::InvalidRequest(format!(
            "Input RGBA8 buffer length mismatch: expected {expected_src_len}, got {}",
            src_rgba8.len()
        )));
    }

    let out_len = checked_pixel_count(geom.out_w, geom.out_h, "output")?
        .checked_mul(4)
        .ok_or_else(|| {
            RenderError::InvalidRequest("Output RGBA8 byte length overflows usize".to_string())
        })?;

    if p.is_full_identity() {
        let mut rgba8 = vec![0_u8; out_len];
        for (dst, src) in rgba8
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .zip(src_rgba8.as_chunks::<4>().0.iter())
        {
            if src[3] != 0 {
                *dst = *src;
            }
        }
        return Ok(LensCorrectionResult {
            rgba8,
            width: geom.out_w,
            height: geom.out_h,
            report: LensCorrectionReport {
                input_width: geom.in_w,
                input_height: geom.in_h,
                output_width: geom.out_w,
                output_height: geom.out_h,
                auto_crop_zoom: 1.0,
                out_of_bounds_pixels: 0,
                vignette_min_gain: 1.0,
                vignette_max_gain: 1.0,
                identity_bypassed: true,
            },
        });
    }

    let zoom = if p.auto_crop {
        compute_auto_crop_zoom(width, height, &p)?
    } else {
        1.0
    };

    let apply_vignette = p.vignette_amount != 0.0;
    let vignette_corner_falloff = if apply_vignette {
        vignette_corner_norm(p.vignette_midpoint)
    } else {
        1.0
    };
    let same_channel_coords = p.red_scale_offset == 0.0 && p.blue_scale_offset == 0.0;

    let mut rgba8 = vec![0_u8; out_len];
    let mut out_of_bounds_pixels = 0_usize;
    let mut min_gain = f64::INFINITY;
    let mut max_gain = f64::NEG_INFINITY;

    let out_w_usize = geom.out_w as usize;
    for (oy, row) in rgba8.chunks_exact_mut(out_w_usize * 4).enumerate() {
        let oy_f = oy as f64;
        for (ox, px) in row.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            let (xd, yd) = geom.sample_distorted_norm(ox as f64, oy_f, zoom, &p)?;
            let (sgx, sgy) = geom.source_pixel(xd, yd, 0.0);

            let (out_r_init, out_g_init, out_b_init, out_a_f, any_oob) = if same_channel_coords {
                if !geom.is_in_bounds(sgx, sgy) {
                    (0.0, 0.0, 0.0, 0.0, true)
                } else {
                    let g_s =
                        sample_premultiplied(src_rgba8, geom.in_w, geom.in_h, sgx, sgy, p.filter);
                    (
                        unpremultiply_channel(g_s[0], g_s[3]),
                        unpremultiply_channel(g_s[1], g_s[3]),
                        unpremultiply_channel(g_s[2], g_s[3]),
                        g_s[3],
                        false,
                    )
                }
            } else {
                let (srx, sry) = geom.source_pixel(xd, yd, p.red_scale_offset);
                let (sbx, sby) = geom.source_pixel(xd, yd, p.blue_scale_offset);
                let r_ok = geom.is_in_bounds(srx, sry);
                let g_ok = geom.is_in_bounds(sgx, sgy);
                let b_ok = geom.is_in_bounds(sbx, sby);
                let r_s = if r_ok {
                    sample_premultiplied(src_rgba8, geom.in_w, geom.in_h, srx, sry, p.filter)
                } else {
                    [0.0, 0.0, 0.0, 0.0]
                };
                let g_s = if g_ok {
                    sample_premultiplied(src_rgba8, geom.in_w, geom.in_h, sgx, sgy, p.filter)
                } else {
                    [0.0, 0.0, 0.0, 0.0]
                };
                let b_s = if b_ok {
                    sample_premultiplied(src_rgba8, geom.in_w, geom.in_h, sbx, sby, p.filter)
                } else {
                    [0.0, 0.0, 0.0, 0.0]
                };
                (
                    unpremultiply_channel(r_s[0], r_s[3]),
                    unpremultiply_channel(g_s[1], g_s[3]),
                    unpremultiply_channel(b_s[2], b_s[3]),
                    g_s[3],
                    !(r_ok && g_ok && b_ok),
                )
            };

            if any_oob {
                out_of_bounds_pixels += 1;
            }

            let out_a = (out_a_f.clamp(0.0, 1.0) * 255.0).round().clamp(0.0, 255.0) as u8;
            if out_a == 0 {
                px.fill(0);
                continue;
            }

            let mut out_r = out_r_init;
            let mut out_g = out_g_init;
            let mut out_b = out_b_init;

            if apply_vignette {
                let gain = eval_vignette_gain(
                    xd,
                    yd,
                    geom.half_w_norm,
                    geom.half_h_norm,
                    p.vignette_amount,
                    p.vignette_midpoint,
                    p.vignette_roundness,
                    vignette_corner_falloff,
                );
                if gain < min_gain {
                    min_gain = gain;
                }
                if gain > max_gain {
                    max_gain = gain;
                }
                if gain != 1.0 {
                    out_r = apply_linear_gain(out_r, gain);
                    out_g = apply_linear_gain(out_g, gain);
                    out_b = apply_linear_gain(out_b, gain);
                }
            }

            px[0] = to_u8_channel(out_r);
            px[1] = to_u8_channel(out_g);
            px[2] = to_u8_channel(out_b);
            px[3] = out_a;
        }
    }

    let (vignette_min_gain, vignette_max_gain) = if apply_vignette && min_gain.is_finite() {
        (normalize_zero(min_gain), normalize_zero(max_gain))
    } else {
        (1.0, 1.0)
    };

    Ok(LensCorrectionResult {
        rgba8,
        width: geom.out_w,
        height: geom.out_h,
        report: LensCorrectionReport {
            input_width: geom.in_w,
            input_height: geom.in_h,
            output_width: geom.out_w,
            output_height: geom.out_h,
            auto_crop_zoom: normalize_zero(zoom),
            out_of_bounds_pixels,
            vignette_min_gain,
            vignette_max_gain,
            identity_bypassed: false,
        },
    })
}

#[inline]
fn normalize_zero(v: f64) -> f64 {
    if v == 0.0 {
        0.0
    } else {
        v
    }
}

fn check_finite_range(name: &str, value: f64, min: f64, max: f64) -> Result<(), RenderError> {
    if !value.is_finite() || !(min..=max).contains(&value) {
        return Err(RenderError::InvalidRequest(format!(
            "{name} must be finite and in {min}..={max}, got {value}"
        )));
    }
    Ok(())
}

fn checked_pixel_count(width: u32, height: u32, label: &str) -> Result<usize, RenderError> {
    if width == 0 || height == 0 {
        return Err(RenderError::InvalidRequest(format!(
            "{label} image dimensions must be positive, got {width}x{height}"
        )));
    }
    let pixels_u32 = width.checked_mul(height).ok_or_else(|| {
        RenderError::InvalidRequest(format!(
            "{label} pixel count overflows u32 for {width}x{height}"
        ))
    })?;
    let pixels = usize::try_from(pixels_u32).map_err(|_| {
        RenderError::InvalidRequest(format!(
            "{label} pixel count overflows usize for {width}x{height}"
        ))
    })?;
    if pixels > MAX_LENS_CORRECTION_PIXELS {
        return Err(RenderError::InvalidRequest(format!(
            "{label} pixel count {pixels} exceeds budget {MAX_LENS_CORRECTION_PIXELS}"
        )));
    }
    Ok(pixels)
}

#[inline]
fn distort_point_with_radial(
    x: f64,
    y: f64,
    p: &LensOpticalProfile,
) -> Result<(f64, f64, f64), RenderError> {
    let r2 = x * x + y * y;
    let r4 = r2 * r2;
    let r6 = r4 * r2;
    let radial = 1.0 + p.k1 * r2 + p.k2 * r4 + p.k3 * r6;
    let two_xy = 2.0 * x * y;
    let xd = x * radial + p.p1 * two_xy + p.p2 * (r2 + 2.0 * x * x);
    let yd = y * radial + p.p1 * (r2 + 2.0 * y * y) + p.p2 * two_xy;
    if !xd.is_finite() || !yd.is_finite() || !radial.is_finite() {
        return Err(RenderError::InvalidRequest(
            "Brown-Conrady distortion produced non-finite coordinates".to_string(),
        ));
    }
    Ok((normalize_zero(xd), normalize_zero(yd), radial))
}

#[inline]
fn distort_point_unchecked(
    x: f64,
    y: f64,
    p: &LensOpticalProfile,
) -> Result<(f64, f64), RenderError> {
    let (xd, yd, _) = distort_point_with_radial(x, y, p)?;
    Ok((xd, yd))
}

#[derive(Debug, Clone, Copy)]
struct DistortJacobian {
    xd: f64,
    yd: f64,
    radial: f64,
    j00: f64,
    j01: f64,
    j10: f64,
    j11: f64,
}

#[inline]
fn eval_distort_and_jacobian(
    x: f64,
    y: f64,
    p: &LensOpticalProfile,
) -> Result<DistortJacobian, RenderError> {
    let r2 = x * x + y * y;
    let r4 = r2 * r2;
    let r6 = r4 * r2;
    let radial = 1.0 + p.k1 * r2 + p.k2 * r4 + p.k3 * r6;
    let two_xy = 2.0 * x * y;
    let xd = x * radial + p.p1 * two_xy + p.p2 * (r2 + 2.0 * x * x);
    let yd = y * radial + p.p1 * (r2 + 2.0 * y * y) + p.p2 * two_xy;

    let d_radial_dr2 = p.k1 + 2.0 * p.k2 * r2 + 3.0 * p.k3 * r4;
    let dr_dx = 2.0 * x * d_radial_dr2;
    let dr_dy = 2.0 * y * d_radial_dr2;

    let j00 = radial + x * dr_dx + 2.0 * p.p1 * y + 6.0 * p.p2 * x;
    let j01 = x * dr_dy + 2.0 * p.p1 * x + 2.0 * p.p2 * y;
    let j10 = y * dr_dx + 2.0 * p.p1 * x + 2.0 * p.p2 * y;
    let j11 = radial + y * dr_dy + 6.0 * p.p1 * y + 2.0 * p.p2 * x;

    if !xd.is_finite()
        || !yd.is_finite()
        || !radial.is_finite()
        || !j00.is_finite()
        || !j01.is_finite()
        || !j10.is_finite()
        || !j11.is_finite()
    {
        return Err(RenderError::InvalidRequest(
            "Brown-Conrady distortion/Jacobian became non-finite".to_string(),
        ));
    }
    Ok(DistortJacobian {
        xd,
        yd,
        radial,
        j00,
        j01,
        j10,
        j11,
    })
}

#[inline]
fn ensure_physical_branch(
    x: f64,
    y: f64,
    xd: f64,
    yd: f64,
    dist_d_sq: f64,
    radial: f64,
) -> Result<(), RenderError> {
    if radial <= 0.0 {
        return Err(RenderError::InvalidRequest(
            "Brown-Conrady inverse hit radial fold-over (radial <= 0.0)".to_string(),
        ));
    }
    if dist_d_sq > ORIGIN_BRANCH_EPS_SQ && x * xd + y * yd < 0.0 {
        return Err(RenderError::InvalidRequest(
            "Brown-Conrady inverse converged to an opposite-sign branch".to_string(),
        ));
    }
    Ok(())
}

fn check_sample_point_in_bounds(
    geom: &LensGeometry,
    ox: f64,
    oy: f64,
    zoom: f64,
    p: &LensOpticalProfile,
) -> Result<bool, RenderError> {
    let (xd, yd) = geom.sample_distorted_norm(ox, oy, zoom, p)?;
    let offsets = [0.0, p.red_scale_offset, p.blue_scale_offset];
    for offset in offsets {
        let (sx, sy) = geom.source_pixel(xd, yd, offset);
        if !geom.is_in_bounds(sx, sy) {
            return Ok(false);
        }
    }
    Ok(true)
}

fn all_crop_samples_in_bounds(
    geom: &LensGeometry,
    zoom: f64,
    p: &LensOpticalProfile,
) -> Result<bool, RenderError> {
    let max_ox = f64::from(geom.out_w - 1);
    let max_oy = f64::from(geom.out_h - 1);

    // Dense perimeter sampling across all 4 edges (includes all 4 corners).
    let edge_den = (AUTO_CROP_EDGE_SAMPLES - 1) as f64;
    for i in 0..AUTO_CROP_EDGE_SAMPLES {
        let t = i as f64 / edge_den;
        let ox = t * max_ox;
        let oy = t * max_oy;
        if !check_sample_point_in_bounds(geom, ox, 0.0, zoom, p)?
            || !check_sample_point_in_bounds(geom, ox, max_oy, zoom, p)?
            || !check_sample_point_in_bounds(geom, 0.0, oy, zoom, p)?
            || !check_sample_point_in_bounds(geom, max_ox, oy, zoom, p)?
        {
            return Ok(false);
        }
    }

    // Interior 33x33 lattice catches non-monotonic higher-order radial humps
    // where corners stay inside bounds while intermediate radii bulge out.
    let int_den = (AUTO_CROP_INTERIOR_SAMPLES - 1) as f64;
    for j in 1..(AUTO_CROP_INTERIOR_SAMPLES - 1) {
        let oy = (j as f64 / int_den) * max_oy;
        for i in 1..(AUTO_CROP_INTERIOR_SAMPLES - 1) {
            let ox = (i as f64 / int_den) * max_ox;
            if !check_sample_point_in_bounds(geom, ox, oy, zoom, p)? {
                return Ok(false);
            }
        }
    }

    Ok(true)
}

fn all_perimeter_pixels_in_bounds(
    geom: &LensGeometry,
    zoom: f64,
    p: &LensOpticalProfile,
) -> Result<bool, RenderError> {
    const MAX_EXACT_PERIMETER_DIM: u32 = 32_768;
    let max_oy = f64::from(geom.out_h - 1);
    let max_ox = f64::from(geom.out_w - 1);

    let step_x = if geom.out_w <= MAX_EXACT_PERIMETER_DIM {
        1
    } else {
        geom.out_w.div_ceil(MAX_EXACT_PERIMETER_DIM)
    };
    let mut ox = 0_u32;
    loop {
        let ox_f = f64::from(ox);
        if !check_sample_point_in_bounds(geom, ox_f, 0.0, zoom, p)?
            || !check_sample_point_in_bounds(geom, ox_f, max_oy, zoom, p)?
        {
            return Ok(false);
        }
        if ox == geom.out_w - 1 {
            break;
        }
        ox = (ox + step_x).min(geom.out_w - 1);
    }

    let step_y = if geom.out_h <= MAX_EXACT_PERIMETER_DIM {
        1
    } else {
        geom.out_h.div_ceil(MAX_EXACT_PERIMETER_DIM)
    };
    let mut oy = 0_u32;
    loop {
        let oy_f = f64::from(oy);
        if !check_sample_point_in_bounds(geom, 0.0, oy_f, zoom, p)?
            || !check_sample_point_in_bounds(geom, max_ox, oy_f, zoom, p)?
        {
            return Ok(false);
        }
        if oy == geom.out_h - 1 {
            break;
        }
        oy = (oy + step_y).min(geom.out_h - 1);
    }

    Ok(true)
}

#[inline]
fn vignette_corner_norm(midpoint: f64) -> f64 {
    let midpoint_eff = 0.15 + 0.85 * midpoint;
    let s_corner = 1.0 / midpoint_eff;
    let denom = 1.0 + 0.5 * s_corner * s_corner;
    (1.0 - 1.0 / (denom * denom)).max(1e-12)
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn eval_vignette_gain(
    xd: f64,
    yd: f64,
    half_w_norm: f64,
    half_h_norm: f64,
    amount: f64,
    midpoint: f64,
    roundness: f64,
    corner_falloff: f64,
) -> f64 {
    let r_circ = (xd * xd + yd * yd).sqrt();
    let ex = xd / half_w_norm;
    let ey = yd / half_h_norm;
    let r_ell = ((ex * ex + ey * ey) * 0.5).sqrt();
    let t_round = (roundness + 1.0) * 0.5;
    let r_v = (r_ell * (1.0 - t_round) + r_circ * t_round).clamp(0.0, 2.0);
    if r_v == 0.0 {
        return 1.0;
    }

    let midpoint_eff = 0.15 + 0.85 * midpoint;
    let s = r_v / midpoint_eff;
    let denom = 1.0 + 0.5 * s * s;
    let raw_falloff = 1.0 - 1.0 / (denom * denom);
    let falloff = (raw_falloff / corner_falloff).clamp(0.0, 1.0);

    if amount > 0.0 {
        let divisor = (1.0 - amount * VIGNETTE_STRENGTH_SCALE * falloff).max(1e-6);
        (1.0 / divisor).clamp(1.0, VIGNETTE_MAX_GAIN)
    } else {
        (1.0 + amount * VIGNETTE_STRENGTH_SCALE * falloff).clamp(VIGNETTE_MIN_GAIN, 1.0)
    }
}

#[inline]
fn apply_linear_gain(srgb: f64, gain: f64) -> f64 {
    let lin = f64::from(srgb_to_linear(srgb.clamp(0.0, 1.0) as f32)) * gain;
    f64::from(linear_to_srgb(lin.clamp(0.0, 1.0) as f32))
}

#[inline]
fn read_premultiplied(src: &[u8], w: u32, h: u32, x: i64, y: i64) -> [f64; 4] {
    let cx = x.clamp(0, i64::from(w - 1)) as usize;
    let cy = y.clamp(0, i64::from(h - 1)) as usize;
    let idx = (cy * w as usize + cx) * 4;
    let a_u8 = src[idx + 3];
    if a_u8 == 0 {
        return [0.0, 0.0, 0.0, 0.0];
    }
    let a = f64::from(a_u8) / 255.0;
    let inv_255 = a / 255.0;
    [
        f64::from(src[idx]) * inv_255,
        f64::from(src[idx + 1]) * inv_255,
        f64::from(src[idx + 2]) * inv_255,
        a,
    ]
}

#[inline]
fn catmull_rom_weights(t: f64) -> [f64; 4] {
    let t2 = t * t;
    let t3 = t2 * t;
    [
        0.5 * (-t + 2.0 * t2 - t3),
        0.5 * (2.0 - 5.0 * t2 + 3.0 * t3),
        0.5 * (t + 4.0 * t2 - 3.0 * t3),
        0.5 * (-t2 + t3),
    ]
}

#[inline]
fn sample_premultiplied(
    src: &[u8],
    w: u32,
    h: u32,
    sx: f64,
    sy: f64,
    filter: LensWarpFilter,
) -> [f64; 4] {
    let ix = sx.floor() as i64;
    let iy = sy.floor() as i64;
    let fx = sx - ix as f64;
    let fy = sy - iy as f64;

    match filter {
        LensWarpFilter::Bilinear => {
            let p00 = read_premultiplied(src, w, h, ix, iy);
            let p10 = read_premultiplied(src, w, h, ix + 1, iy);
            let p01 = read_premultiplied(src, w, h, ix, iy + 1);
            let p11 = read_premultiplied(src, w, h, ix + 1, iy + 1);
            let wx0 = 1.0 - fx;
            let wy0 = 1.0 - fy;
            let mut out = [0.0; 4];
            for (c, slot) in out.iter_mut().enumerate() {
                let top = p00[c] * wx0 + p10[c] * fx;
                let bot = p01[c] * wx0 + p11[c] * fx;
                *slot = top * wy0 + bot * fy;
            }
            clamp_premultiplied(out)
        }
        LensWarpFilter::BicubicCatmullRom => {
            let wx = catmull_rom_weights(fx);
            let wy = catmull_rom_weights(fy);
            let mut out = [0.0; 4];
            for (dy_idx, &y_weight) in wy.iter().enumerate() {
                let y = iy + dy_idx as i64 - 1;
                let mut row_acc = [0.0; 4];
                for (dx_idx, &x_weight) in wx.iter().enumerate() {
                    let tap = read_premultiplied(src, w, h, ix + dx_idx as i64 - 1, y);
                    for (acc, &val) in row_acc.iter_mut().zip(tap.iter()) {
                        *acc += val * x_weight;
                    }
                }
                for (acc, &val) in out.iter_mut().zip(row_acc.iter()) {
                    *acc += val * y_weight;
                }
            }
            clamp_premultiplied(out)
        }
    }
}

#[inline]
fn clamp_premultiplied(p: [f64; 4]) -> [f64; 4] {
    let a = p[3].clamp(0.0, 1.0);
    [
        p[0].clamp(0.0, a),
        p[1].clamp(0.0, a),
        p[2].clamp(0.0, a),
        a,
    ]
}

#[inline]
fn unpremultiply_channel(premul: f64, alpha: f64) -> f64 {
    if alpha > 0.0 {
        (premul / alpha).clamp(0.0, 1.0)
    } else {
        0.0
    }
}

#[inline]
fn to_u8_channel(v: f64) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0).round().clamp(0.0, 255.0) as u8
}
