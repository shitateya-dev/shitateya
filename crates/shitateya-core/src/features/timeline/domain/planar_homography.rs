//! Pure-domain 2D projective homography estimation (Hartley Normalized DLT,
//! deterministic RANSAC outlier rejection, Levenberg-Marquardt reprojection
//! refinement), RGBA8 inverse-mapped corner-pin perspective warping and
//! straight-alpha-safe background compositing, and temporal 4-corner keyframe
//! interpolation.
//!
//! Zero external I/O or extra crate dependencies. All RGBA8 inputs are
//! converted to premultiplied representation before filtering or compositing so
//! hidden RGB inside fully transparent pixels (`alpha == 0`) cannot leak into
//! neighbors or blended edges.

use serde::{Deserialize, Serialize};

use super::TimelineError;

/// Maximum supported image pixel budget (`4096 * 4096`), matching `optical_flow`.
pub const MAX_PLANAR_WARP_PIXELS: usize = 16_777_216;
/// Minimum allowed absolute area (in px^2) for a valid convex planar quad.
pub const MIN_QUAD_AREA_PX2: f64 = 1e-4;
/// Maximum allowed inward edge feather width (in px).
pub const MAX_EDGE_FEATHER_PX: f64 = 64.0;
/// Default deterministic PRNG seed (`SplitMix64`) used by RANSAC sampling.
pub const DEFAULT_RANSAC_SEED: u64 = 0x51A7_E7A1_3210_9876;
/// Maximum allowed RANSAC iterations.
pub const MAX_RANSAC_ITERATIONS: usize = 10_000;
/// Maximum allowed correspondence count for DLT / RANSAC estimation.
pub const MAX_RANSAC_CORRESPONDENCES: usize = 100_000;
/// Maximum allowed temporal planar quad keyframes.
pub const MAX_PLANAR_KEYFRAMES: usize = 10_000;
/// Maximum allowed Levenberg-Marquardt refinement iterations.
pub const MAX_REFINE_ITERATIONS: usize = 50;

const SINGULAR_EPS: f64 = 1e-12;
const COLLINEAR_REL_EPS: f64 = 1e-9;
const MIN_EDGE_LEN_PX: f64 = 1e-6;
const JACOBI_MAX_ROTATIONS: usize = 36 * 50;
const JACOBI_OFF_DIAG_EPS: f64 = 1e-15;
const SQRT_2: f64 = std::f64::consts::SQRT_2;

/// Normalizes `-0.0` to `+0.0` while leaving every other value intact.
#[inline]
fn normalize_zero(v: f64) -> f64 {
    if v == 0.0 {
        0.0
    } else {
        v
    }
}

/// Deterministic `SplitMix64` PRNG for reproducible RANSAC sampling.
#[derive(Debug, Clone)]
struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self { state: seed }
    }

    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn gen_index(&mut self, upper: usize) -> usize {
        (self.next_u64() % (upper as u64)) as usize
    }
}

/// 3×3 projective homography matrix in row-major order.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Homography3x3 {
    pub m: [[f64; 3]; 3],
}

impl Homography3x3 {
    /// Returns the 3×3 identity homography matrix.
    pub fn identity() -> Self {
        Self {
            m: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
        }
    }

    /// Builds a homography from row-major values, rejecting non-finite entries
    /// and normalizing `-0.0` to `0.0` without dividing by `m[2][2]`.
    pub fn from_rows(rows: [[f64; 3]; 3]) -> Result<Self, TimelineError> {
        let mut m = [[0.0f64; 3]; 3];
        for (dst_row, src_row) in m.iter_mut().zip(rows.iter()) {
            for (dst, &val) in dst_row.iter_mut().zip(src_row.iter()) {
                if !val.is_finite() {
                    return Err(TimelineError::InvalidSpec(
                        "homography matrix contains non-finite value".to_string(),
                    ));
                }
                *dst = normalize_zero(val);
            }
        }
        Ok(Self { m })
    }

    /// Returns `true` when every entry is finite.
    pub fn is_finite(&self) -> bool {
        self.m.iter().all(|row| row.iter().all(|v| v.is_finite()))
    }

    /// Normalizes the matrix so `m[2][2] == 1.0` and converts `-0.0` to `0.0`.
    pub fn normalize(&self) -> Result<Self, TimelineError> {
        if !self.is_finite() {
            return Err(TimelineError::InvalidSpec(
                "homography matrix contains non-finite value".to_string(),
            ));
        }
        let scale = self.m[2][2];
        if scale.abs() <= SINGULAR_EPS {
            return Err(TimelineError::InvalidSpec(
                "homography normalization failed: |m[2][2]| is too small".to_string(),
            ));
        }
        let mut out = [[0.0f64; 3]; 3];
        for (dst_row, src_row) in out.iter_mut().zip(self.m.iter()) {
            for (dst, &val) in dst_row.iter_mut().zip(src_row.iter()) {
                let norm = val / scale;
                if !norm.is_finite() {
                    return Err(TimelineError::InvalidSpec(
                        "homography normalization produced non-finite value".to_string(),
                    ));
                }
                *dst = normalize_zero(norm);
            }
        }
        out[2][2] = 1.0;
        Ok(Self { m: out })
    }

    /// Computes the determinant of the 3×3 matrix with `-0.0` normalized to `0.0`.
    pub fn determinant(&self) -> f64 {
        let a = &self.m;
        normalize_zero(
            a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1])
                - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0])
                + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]),
        )
    }

    /// Computes the exact algebraic inverse `adj(self) / det(self)` preserving sign.
    fn raw_inverse(&self) -> Result<Self, TimelineError> {
        if !self.is_finite() {
            return Err(TimelineError::InvalidSpec(
                "cannot invert non-finite homography matrix".to_string(),
            ));
        }
        let mut max_abs = 0.0f64;
        for row in &self.m {
            for &v in row {
                max_abs = max_abs.max(v.abs());
            }
        }
        let det = self.determinant();
        let tol = max_abs.powi(3).max(1.0) * SINGULAR_EPS;
        if !det.is_finite() || det.abs() <= tol {
            return Err(TimelineError::InvalidSpec(
                "homography matrix is singular or ill-conditioned".to_string(),
            ));
        }
        let a = &self.m;
        let inv_det = 1.0 / det;
        let raw = [
            [
                (a[1][1] * a[2][2] - a[1][2] * a[2][1]) * inv_det,
                (a[0][2] * a[2][1] - a[0][1] * a[2][2]) * inv_det,
                (a[0][1] * a[1][2] - a[0][2] * a[1][1]) * inv_det,
            ],
            [
                (a[1][2] * a[2][0] - a[1][0] * a[2][2]) * inv_det,
                (a[0][0] * a[2][2] - a[0][2] * a[2][0]) * inv_det,
                (a[0][2] * a[1][0] - a[0][0] * a[1][2]) * inv_det,
            ],
            [
                (a[1][0] * a[2][1] - a[1][1] * a[2][0]) * inv_det,
                (a[0][1] * a[2][0] - a[0][0] * a[2][1]) * inv_det,
                (a[0][0] * a[1][1] - a[0][1] * a[1][0]) * inv_det,
            ],
        ];
        Self::from_rows(raw)
    }

    /// Computes the exact 3×3 inverse matrix with scale-relative singularity checking.
    ///
    /// Normalizes `m[2][2] == 1.0` when `|inv[2][2]| > 1e-12`; otherwise preserves the
    /// finite cofactor/`det` values with `-0.0` normalized.
    pub fn inverse(&self) -> Result<Self, TimelineError> {
        let checked = self.raw_inverse()?;
        if checked.m[2][2].abs() > SINGULAR_EPS {
            checked.normalize()
        } else {
            Ok(checked)
        }
    }

    /// Multiplies `self * other` and checks finiteness with `-0.0` normalization.
    pub fn mul(&self, other: &Self) -> Result<Self, TimelineError> {
        if !self.is_finite() || !other.is_finite() {
            return Err(TimelineError::InvalidSpec(
                "cannot multiply non-finite homography matrices".to_string(),
            ));
        }
        let mut out = [[0.0f64; 3]; 3];
        for (i, out_row) in out.iter_mut().enumerate() {
            for (j, slot) in out_row.iter_mut().enumerate() {
                let sum = self.m[i][0] * other.m[0][j]
                    + self.m[i][1] * other.m[1][j]
                    + self.m[i][2] * other.m[2][j];
                if !sum.is_finite() {
                    return Err(TimelineError::InvalidSpec(
                        "homography multiplication produced non-finite value".to_string(),
                    ));
                }
                *slot = normalize_zero(sum);
            }
        }
        Ok(Self { m: out })
    }

    /// Applies the projective transform to `(x, y)`, rejecting singular points (`w <= 1e-12`).
    pub fn transform_point(&self, x: f64, y: f64) -> Result<[f64; 2], TimelineError> {
        if !self.is_finite() || !x.is_finite() || !y.is_finite() {
            return Err(TimelineError::InvalidSpec(
                "transform_point requires finite homography and coordinates".to_string(),
            ));
        }
        let m = &self.m;
        let w = m[2][0] * x + m[2][1] * y + m[2][2];
        if !w.is_finite() || w <= SINGULAR_EPS {
            return Err(TimelineError::InvalidSpec(
                "transform_point hit singular or behind-camera homogeneous denominator".to_string(),
            ));
        }
        let px = (m[0][0] * x + m[0][1] * y + m[0][2]) / w;
        let py = (m[1][0] * x + m[1][1] * y + m[1][2]) / w;
        if !px.is_finite() || !py.is_finite() {
            return Err(TimelineError::InvalidSpec(
                "transform_point produced non-finite result".to_string(),
            ));
        }
        Ok([normalize_zero(px), normalize_zero(py)])
    }

    /// Evaluates homogeneous denominator `w` at `(x, y)`.
    fn homogeneous_w(&self, x: f64, y: f64) -> f64 {
        self.m[2][0] * x + self.m[2][1] * y + self.m[2][2]
    }

    /// Internal signed projective transform allowing a pre-verified consistent sign of `w`
    /// (used for inverse mapping valid destination quads even when a vanishing line
    /// separates the origin from the quad).
    fn transform_point_with_sign(
        &self,
        x: f64,
        y: f64,
        w_sign: f64,
    ) -> Result<[f64; 2], TimelineError> {
        let m = &self.m;
        let w = m[2][0] * x + m[2][1] * y + m[2][2];
        if !w.is_finite() || w * w_sign <= SINGULAR_EPS {
            return Err(TimelineError::InvalidSpec(
                "inverse warp mapping hit singular denominator".to_string(),
            ));
        }
        let px = (m[0][0] * x + m[0][1] * y + m[0][2]) / w;
        let py = (m[1][0] * x + m[1][1] * y + m[1][2]) / w;
        if !px.is_finite() || !py.is_finite() {
            return Err(TimelineError::InvalidSpec(
                "inverse warp mapping produced non-finite coordinate".to_string(),
            ));
        }
        Ok([normalize_zero(px), normalize_zero(py)])
    }
}

/// Configuration for deterministic RANSAC homography estimation and refinement.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct RansacHomographyConfig {
    pub max_iterations: usize,
    pub inlier_threshold_px: f64,
    pub min_inliers: usize,
    pub refine_iterations: usize,
    pub seed: u64,
}

impl Default for RansacHomographyConfig {
    fn default() -> Self {
        Self {
            max_iterations: 500,
            inlier_threshold_px: 2.0,
            min_inliers: 4,
            refine_iterations: 5,
            seed: DEFAULT_RANSAC_SEED,
        }
    }
}

impl RansacHomographyConfig {
    /// Validates every parameter bound and finiteness invariant.
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.max_iterations == 0 || self.max_iterations > MAX_RANSAC_ITERATIONS {
            return Err(TimelineError::InvalidSpec(format!(
                "max_iterations must be in 1..={MAX_RANSAC_ITERATIONS}"
            )));
        }
        if !self.inlier_threshold_px.is_finite() || self.inlier_threshold_px <= 0.0 {
            return Err(TimelineError::InvalidSpec(
                "inlier_threshold_px must be finite and > 0.0".to_string(),
            ));
        }
        if self.min_inliers < 4 || self.min_inliers > MAX_RANSAC_CORRESPONDENCES {
            return Err(TimelineError::InvalidSpec(format!(
                "min_inliers must be in 4..={MAX_RANSAC_CORRESPONDENCES}"
            )));
        }
        if self.refine_iterations > MAX_REFINE_ITERATIONS {
            return Err(TimelineError::InvalidSpec(format!(
                "refine_iterations must be in 0..={MAX_REFINE_ITERATIONS}"
            )));
        }
        Ok(())
    }
}

/// Result summary of deterministic RANSAC homography estimation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RansacHomographyReport {
    pub homography: Homography3x3,
    pub inlier_mask: Vec<bool>,
    pub inlier_count: usize,
    pub inlier_ratio: f64,
    pub inlier_rmse_px: f64,
    pub iterations_run: usize,
}

/// Reconstruction filter used when inverse-mapping source pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WarpFilterMode {
    #[default]
    Bilinear,
    BicubicCatmullRom,
}

/// Anti-aliasing supersampling mode for corner-pin warping.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SupersampleMode {
    #[default]
    None,
    Ssaa2x2,
}

/// Configuration for RGBA8 projective corner-pin warping and compositing.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct CornerPinWarpConfig {
    pub filter: WarpFilterMode,
    pub supersample: SupersampleMode,
    pub edge_feather_px: f64,
    pub opacity: f64,
}

impl Default for CornerPinWarpConfig {
    fn default() -> Self {
        Self {
            filter: WarpFilterMode::Bilinear,
            supersample: SupersampleMode::None,
            edge_feather_px: 0.0,
            opacity: 1.0,
        }
    }
}

impl CornerPinWarpConfig {
    /// Validates filter feather width and opacity bounds.
    pub fn validate(&self) -> Result<(), TimelineError> {
        if !self.edge_feather_px.is_finite()
            || !(0.0..=MAX_EDGE_FEATHER_PX).contains(&self.edge_feather_px)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "edge_feather_px must be finite and within [0.0, {MAX_EDGE_FEATHER_PX}]"
            )));
        }
        if !self.opacity.is_finite() || !(0.0..=1.0).contains(&self.opacity) {
            return Err(TimelineError::InvalidSpec(
                "opacity must be finite and within [0.0, 1.0]".to_string(),
            ));
        }
        Ok(())
    }
}

/// Interpolation easing applied on outgoing segment `[kf[i], kf[i+1]]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanarQuadEasing {
    #[default]
    Linear,
    EaseInOut,
    CubicHermite,
}

/// Keyframed 4-corner planar quad state on the timeline.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct PlanarQuadKeyframe {
    pub time_ms: f64,
    pub corners: [[f64; 2]; 4],
    pub easing: PlanarQuadEasing,
}

/// Validates that 4 corners form a finite, strictly convex, non-self-intersecting,
/// non-collinear quadrilateral with area >= [`MIN_QUAD_AREA_PX2`].
pub fn validate_planar_quad(corners: &[[f64; 2]; 4]) -> Result<(), TimelineError> {
    for pt in corners {
        if !pt[0].is_finite() || !pt[1].is_finite() {
            return Err(TimelineError::InvalidSpec(
                "planar quad contains non-finite coordinate".to_string(),
            ));
        }
    }

    // Strict convexity on a 4-gon guarantees no concavity, no self-intersection (bowtie),
    // and no collinear consecutive triple.
    let mut ref_sign = 0.0f64;
    let mut twice_area = 0.0f64;
    for i in 0..4 {
        let a = corners[i];
        let b = corners[(i + 1) % 4];
        let c = corners[(i + 2) % 4];
        twice_area += a[0] * b[1] - b[0] * a[1];

        let e1x = b[0] - a[0];
        let e1y = b[1] - a[1];
        let e2x = c[0] - b[0];
        let e2y = c[1] - b[1];
        let len1 = e1x.hypot(e1y);
        let len2 = e2x.hypot(e2y);
        if len1 <= MIN_EDGE_LEN_PX || len2 <= MIN_EDGE_LEN_PX {
            return Err(TimelineError::InvalidSpec(
                "planar quad has degenerate zero-length edge".to_string(),
            ));
        }
        let cross = e1x * e2y - e1y * e2x;
        let tol = (len1 * len2 * COLLINEAR_REL_EPS).max(SINGULAR_EPS);
        if !cross.is_finite() || cross.abs() <= tol {
            return Err(TimelineError::InvalidSpec(
                "planar quad contains collinear vertices".to_string(),
            ));
        }
        let sign = cross.signum();
        if ref_sign == 0.0 {
            ref_sign = sign;
        } else if sign != ref_sign {
            return Err(TimelineError::InvalidSpec(
                "planar quad must be strictly convex and non-self-intersecting".to_string(),
            ));
        }
    }

    let area = 0.5 * twice_area.abs();
    if !area.is_finite() || area < MIN_QUAD_AREA_PX2 {
        return Err(TimelineError::InvalidSpec(format!(
            "planar quad area ({area}) is below minimum {MIN_QUAD_AREA_PX2}"
        )));
    }
    Ok(())
}

/// Checks whether any 3 of 4 points are collinear.
fn has_collinear_triple(pts: &[[f64; 2]; 4]) -> bool {
    const TRIPLES: [[usize; 3]; 4] = [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]];
    for &[i, j, k] in &TRIPLES {
        let e1x = pts[j][0] - pts[i][0];
        let e1y = pts[j][1] - pts[i][1];
        let e2x = pts[k][0] - pts[i][0];
        let e2y = pts[k][1] - pts[i][1];
        let len1 = e1x.hypot(e1y);
        let len2 = e2x.hypot(e2y);
        if len1 <= MIN_EDGE_LEN_PX || len2 <= MIN_EDGE_LEN_PX {
            return true;
        }
        let cross = e1x * e2y - e1y * e2x;
        let tol = (len1 * len2 * COLLINEAR_REL_EPS).max(SINGULAR_EPS);
        if !cross.is_finite() || cross.abs() <= tol {
            return true;
        }
    }
    false
}

/// Computes Hartley isotropic normalization transform `T` (translate centroid to origin
/// and scale mean Euclidean distance to `sqrt(2)`) along with its inverse `T^{-1}`.
fn hartley_normalize(
    points: &[[f64; 2]],
) -> Result<(Vec<[f64; 2]>, Homography3x3, Homography3x3), TimelineError> {
    let n = points.len() as f64;
    let mut sum_x = 0.0f64;
    let mut sum_y = 0.0f64;
    for pt in points {
        if !pt[0].is_finite() || !pt[1].is_finite() {
            return Err(TimelineError::InvalidSpec(
                "correspondence contains non-finite coordinate".to_string(),
            ));
        }
        sum_x += pt[0];
        sum_y += pt[1];
    }
    let mx = sum_x / n;
    let my = sum_y / n;
    let mut dist_sum = 0.0f64;
    for pt in points {
        dist_sum += (pt[0] - mx).hypot(pt[1] - my);
    }
    let mean_dist = dist_sum / n;
    if !mean_dist.is_finite() || mean_dist <= SINGULAR_EPS {
        return Err(TimelineError::InvalidSpec(
            "correspondence points are degenerate (zero spread)".to_string(),
        ));
    }
    let s = SQRT_2 / mean_dist;
    let inv_s = mean_dist / SQRT_2;
    let t = Homography3x3::from_rows([[s, 0.0, -s * mx], [0.0, s, -s * my], [0.0, 0.0, 1.0]])?;
    let t_inv = Homography3x3::from_rows([[inv_s, 0.0, mx], [0.0, inv_s, my], [0.0, 0.0, 1.0]])?;
    let normalized = points
        .iter()
        .map(|pt| [(pt[0] - mx) * s, (pt[1] - my) * s])
        .collect();
    Ok((normalized, t, t_inv))
}

/// Solves an `8×8` linear system `A x = b` via Gaussian elimination with partial pivoting.
fn solve_linear_8x8(mut a: [[f64; 8]; 8], mut b: [f64; 8]) -> Option<[f64; 8]> {
    for col in 0..8 {
        let mut pivot_row = col;
        let mut pivot_abs = a[col][col].abs();
        for (r, row) in a.iter().enumerate().skip(col + 1) {
            let cand = row[col].abs();
            if cand > pivot_abs {
                pivot_abs = cand;
                pivot_row = r;
            }
        }
        if !pivot_abs.is_finite() || pivot_abs <= SINGULAR_EPS {
            return None;
        }
        if pivot_row != col {
            a.swap(col, pivot_row);
            b.swap(col, pivot_row);
        }
        let pivot = a[col][col];
        let pivot_row_vals = a[col];
        let pivot_rhs = b[col];
        for (r, row) in a.iter_mut().enumerate().skip(col + 1) {
            let factor = row[col] / pivot;
            row[col] = 0.0;
            for (dst, &src_v) in row[col + 1..]
                .iter_mut()
                .zip(pivot_row_vals[col + 1..].iter())
            {
                *dst -= factor * src_v;
            }
            b[r] -= factor * pivot_rhs;
        }
    }

    let mut x = [0.0f64; 8];
    for i in (0..8).rev() {
        let mut sum = b[i];
        for (a_val, x_val) in a[i][i + 1..].iter().zip(x[i + 1..].iter()) {
            sum -= a_val * x_val;
        }
        let val = sum / a[i][i];
        if !val.is_finite() {
            return None;
        }
        x[i] = val;
    }
    Some(x)
}

/// Computes the unit eigenvector corresponding to the smallest eigenvalue of a
/// symmetric `9×9` matrix using deterministic cyclic/largest-pivot Jacobi rotations.
fn smallest_eigenvector_sym_9x9(mut a: [[f64; 9]; 9]) -> Option<[f64; 9]> {
    let mut v = [[0.0f64; 9]; 9];
    for (i, row) in v.iter_mut().enumerate() {
        row[i] = 1.0;
    }

    let mut scale = 1.0f64;
    for row in &a {
        for &val in row {
            scale = scale.max(val.abs());
        }
    }
    let off_tol = scale * JACOBI_OFF_DIAG_EPS;

    for _ in 0..JACOBI_MAX_ROTATIONS {
        let mut p = 0usize;
        let mut q = 1usize;
        let mut max_off = 0.0f64;
        for (i, row) in a.iter().enumerate() {
            for (j, &val) in row.iter().enumerate().skip(i + 1) {
                let av = val.abs();
                if av > max_off {
                    max_off = av;
                    p = i;
                    q = j;
                }
            }
        }
        if max_off <= off_tol {
            break;
        }
        let app = a[p][p];
        let aqq = a[q][q];
        let apq = a[p][q];
        let phi = 0.5 * (2.0 * apq).atan2(aqq - app);
        let c = phi.cos();
        let s = phi.sin();

        // Update symmetric matrix A <- J^T A J
        let mut col_p = [0.0f64; 9];
        let mut col_q = [0.0f64; 9];
        for (k, row) in a.iter_mut().enumerate() {
            if k != p && k != q {
                let akp = row[p];
                let akq = row[q];
                let new_p = c * akp - s * akq;
                let new_q = s * akp + c * akq;
                row[p] = new_p;
                row[q] = new_q;
                col_p[k] = new_p;
                col_q[k] = new_q;
            }
        }
        for (k, (&vp, &vq)) in col_p.iter().zip(col_q.iter()).enumerate() {
            if k != p && k != q {
                a[p][k] = vp;
                a[q][k] = vq;
            }
        }
        a[p][p] = c * c * app - 2.0 * s * c * apq + s * s * aqq;
        a[q][q] = s * s * app + 2.0 * s * c * apq + c * c * aqq;
        a[p][q] = 0.0;
        a[q][p] = 0.0;

        // Accumulate eigenvector matrix V <- V J
        for row in &mut v {
            let vip = row[p];
            let viq = row[q];
            row[p] = c * vip - s * viq;
            row[q] = s * vip + c * viq;
        }
    }

    let mut min_idx = 0usize;
    let mut min_val = a[0][0];
    for (i, row) in a.iter().enumerate().skip(1) {
        if row[i] < min_val {
            min_val = row[i];
            min_idx = i;
        }
    }

    let mut eig = [0.0f64; 9];
    let mut norm_sq = 0.0f64;
    for (dst, row) in eig.iter_mut().zip(v.iter()) {
        *dst = row[min_idx];
        norm_sq += (*dst) * (*dst);
    }
    let norm = norm_sq.sqrt();
    if !norm.is_finite() || norm <= SINGULAR_EPS {
        return None;
    }
    for val in &mut eig {
        *val /= norm;
    }
    Some(eig)
}

/// Estimates a 3×3 projective homography using Hartley Normalized DLT.
///
/// Uses an exact `8×8` linear solve for 4 correspondences (falling back to the
/// `9×9` `A^T A` Jacobi symmetric eigensolver if the normalized `h[2][2]` pivot is
/// near zero) and always uses `A^T A` Jacobi eigendecomposition for `N > 4`.
pub fn estimate_homography_dlt(
    src_points: &[[f64; 2]],
    dst_points: &[[f64; 2]],
) -> Result<Homography3x3, TimelineError> {
    if src_points.len() != dst_points.len() {
        return Err(TimelineError::InvalidSpec(
            "src_points and dst_points length mismatch".to_string(),
        ));
    }
    if src_points.len() < 4 {
        return Err(TimelineError::InvalidSpec(
            "at least 4 point correspondences are required".to_string(),
        ));
    }
    if src_points.len() > MAX_RANSAC_CORRESPONDENCES {
        return Err(TimelineError::InvalidSpec(format!(
            "correspondence count exceeds limit {MAX_RANSAC_CORRESPONDENCES}"
        )));
    }

    let (norm_src, t_src, _t_src_inv) = hartley_normalize(src_points)?;
    let (norm_dst, _t_dst, t_dst_inv) = hartley_normalize(dst_points)?;

    let h_norm = if src_points.len() == 4 {
        let mut mat = [[0.0f64; 8]; 8];
        let mut rhs = [0.0f64; 8];
        for (i, (s, d)) in norm_src.iter().zip(norm_dst.iter()).enumerate() {
            let (sx, sy) = (s[0], s[1]);
            let (dx, dy) = (d[0], d[1]);
            mat[2 * i] = [sx, sy, 1.0, 0.0, 0.0, 0.0, -dx * sx, -dx * sy];
            rhs[2 * i] = dx;
            mat[2 * i + 1] = [0.0, 0.0, 0.0, sx, sy, 1.0, -dy * sx, -dy * sy];
            rhs[2 * i + 1] = dy;
        }
        if let Some(x) = solve_linear_8x8(mat, rhs) {
            Homography3x3::from_rows([[x[0], x[1], x[2]], [x[3], x[4], x[5]], [x[6], x[7], 1.0]])?
        } else {
            solve_dlt_ata(&norm_src, &norm_dst)?
        }
    } else {
        solve_dlt_ata(&norm_src, &norm_dst)?
    };

    let mut h_unnorm = t_dst_inv.mul(&h_norm)?.mul(&t_src)?;
    // Align projective sign so the source centroid sits on the positive side (w > 0),
    // preserving valid front-facing projections even when the vanishing line separates
    // the origin from the quad (e.g., rectifying a right-side 1080p billboard).
    let cx = src_points.iter().map(|p| p[0]).sum::<f64>() / src_points.len() as f64;
    let cy = src_points.iter().map(|p| p[1]).sum::<f64>() / src_points.len() as f64;
    let mut w_ref = h_unnorm.homogeneous_w(cx, cy);
    if w_ref.abs() <= SINGULAR_EPS {
        for pt in src_points {
            let w_pt = h_unnorm.homogeneous_w(pt[0], pt[1]);
            if w_pt.abs() > SINGULAR_EPS {
                w_ref = w_pt;
                break;
            }
        }
    }
    if w_ref < 0.0 {
        for row in &mut h_unnorm.m {
            for val in row {
                *val = normalize_zero(-*val);
            }
        }
    }
    let h = if h_unnorm.m[2][2].abs() > SINGULAR_EPS {
        let denom = h_unnorm.m[2][2].abs();
        let mut rows = [[0.0f64; 3]; 3];
        for (dst_row, src_row) in rows.iter_mut().zip(h_unnorm.m.iter()) {
            for (dst, &val) in dst_row.iter_mut().zip(src_row.iter()) {
                *dst = normalize_zero(val / denom);
            }
        }
        let norm_h = Homography3x3::from_rows(rows)?;
        if norm_h.m[2][2] > 0.0 {
            Homography3x3::from_rows([
                norm_h.m[0],
                norm_h.m[1],
                [norm_h.m[2][0], norm_h.m[2][1], 1.0],
            ])?
        } else {
            Homography3x3::from_rows([
                norm_h.m[0],
                norm_h.m[1],
                [norm_h.m[2][0], norm_h.m[2][1], -1.0],
            ])?
        }
    } else {
        h_unnorm
    };
    // Verify non-singularity.
    let _ = h.raw_inverse()?;
    Ok(h)
}

fn solve_dlt_ata(
    norm_src: &[[f64; 2]],
    norm_dst: &[[f64; 2]],
) -> Result<Homography3x3, TimelineError> {
    let mut ata = [[0.0f64; 9]; 9];
    for (s, d) in norm_src.iter().zip(norm_dst.iter()) {
        let (sx, sy) = (s[0], s[1]);
        let (dx, dy) = (d[0], d[1]);
        let r1 = [-sx, -sy, -1.0, 0.0, 0.0, 0.0, dx * sx, dx * sy, dx];
        let r2 = [0.0, 0.0, 0.0, -sx, -sy, -1.0, dy * sx, dy * sy, dy];
        for row_vec in [&r1, &r2] {
            for (i, dst_row) in ata.iter_mut().enumerate() {
                let vi = row_vec[i];
                for (dst, &vj) in dst_row.iter_mut().zip(row_vec.iter()) {
                    *dst += vi * vj;
                }
            }
        }
    }
    let eig = smallest_eigenvector_sym_9x9(ata).ok_or_else(|| {
        TimelineError::InvalidSpec("DLT eigendecomposition failed to converge".to_string())
    })?;
    Homography3x3::from_rows([
        [eig[0], eig[1], eig[2]],
        [eig[3], eig[4], eig[5]],
        [eig[6], eig[7], eig[8]],
    ])
}

/// Validates both source and destination quads strictly and estimates the
/// projective homography mapping `src_corners` -> `dst_corners`.
pub fn estimate_homography_from_quad(
    src_corners: &[[f64; 2]; 4],
    dst_corners: &[[f64; 2]; 4],
) -> Result<Homography3x3, TimelineError> {
    validate_planar_quad(src_corners)?;
    validate_planar_quad(dst_corners)?;
    estimate_homography_dlt(src_corners, dst_corners)
}

/// Computes forward reprojection RMSE (in pixels) for all correspondences.
pub fn compute_reprojection_rmse(
    homography: &Homography3x3,
    src_points: &[[f64; 2]],
    dst_points: &[[f64; 2]],
) -> Result<f64, TimelineError> {
    if src_points.len() != dst_points.len() || src_points.is_empty() {
        return Err(TimelineError::InvalidSpec(
            "compute_reprojection_rmse requires non-empty equal-length point slices".to_string(),
        ));
    }
    let mut sum_sq = 0.0f64;
    for (s, d) in src_points.iter().zip(dst_points.iter()) {
        if !d[0].is_finite() || !d[1].is_finite() {
            return Err(TimelineError::InvalidSpec(
                "destination point contains non-finite coordinate".to_string(),
            ));
        }
        let proj = homography.transform_point(s[0], s[1])?;
        let ex = proj[0] - d[0];
        let ey = proj[1] - d[1];
        sum_sq += ex * ex + ey * ey;
    }
    let rmse = (sum_sq / src_points.len() as f64).sqrt();
    if !rmse.is_finite() {
        return Err(TimelineError::InvalidSpec(
            "reprojection RMSE is non-finite".to_string(),
        ));
    }
    Ok(normalize_zero(rmse))
}

/// Evaluates symmetric transfer inlier mask and forward squared error sum.
fn evaluate_symmetric_inliers(
    h: &Homography3x3,
    h_inv: &Homography3x3,
    src_points: &[[f64; 2]],
    dst_points: &[[f64; 2]],
    threshold_px: f64,
) -> (Vec<bool>, usize, f64) {
    let mut mask = Vec::with_capacity(src_points.len());
    let mut count = 0usize;
    let mut fwd_sq_sum = 0.0f64;
    for (s, d) in src_points.iter().zip(dst_points.iter()) {
        let Ok(p_fwd) = h.transform_point(s[0], s[1]) else {
            mask.push(false);
            continue;
        };
        let Ok(p_bwd) = h_inv.transform_point(d[0], d[1]) else {
            mask.push(false);
            continue;
        };
        let d_fwd = (p_fwd[0] - d[0]).hypot(p_fwd[1] - d[1]);
        let d_bwd = (p_bwd[0] - s[0]).hypot(p_bwd[1] - s[1]);
        if d_fwd.is_finite() && d_bwd.is_finite() && d_fwd.max(d_bwd) <= threshold_px {
            mask.push(true);
            count += 1;
            fwd_sq_sum += d_fwd * d_fwd;
        } else {
            mask.push(false);
        }
    }
    (mask, count, fwd_sq_sum)
}

/// Refines a homography (preserving `h[2][2]` scale/sign so front-facing `w > 0`
/// remains intact even across vanishing-line sign flips) over the given inliers
/// using damped Levenberg-Marquardt minimization of forward reprojection error.
fn refine_homography_lm(
    initial: Homography3x3,
    src_inliers: &[[f64; 2]],
    dst_inliers: &[[f64; 2]],
    iterations: usize,
) -> Homography3x3 {
    if iterations == 0 || src_inliers.len() < 4 || !initial.is_finite() {
        return initial;
    }
    let mut cur = initial;
    let h22_fixed = cur.m[2][2];
    let Ok(mut cur_rmse) = compute_reprojection_rmse(&cur, src_inliers, dst_inliers) else {
        return initial;
    };
    let mut lambda = 1e-3f64;

    for _ in 0..iterations {
        let mut jtj = [[0.0f64; 8]; 8];
        let mut jtr = [0.0f64; 8];
        let m = &cur.m;

        let mut valid_all = true;
        for (s, d) in src_inliers.iter().zip(dst_inliers.iter()) {
            let (sx, sy) = (s[0], s[1]);
            let wx = m[0][0] * sx + m[0][1] * sy + m[0][2];
            let wy = m[1][0] * sx + m[1][1] * sy + m[1][2];
            let w = m[2][0] * sx + m[2][1] * sy + m[2][2];
            if !w.is_finite() || w <= SINGULAR_EPS {
                valid_all = false;
                break;
            }
            let px = wx / w;
            let py = wy / w;
            let rx = px - d[0];
            let ry = py - d[1];
            let inv_w = 1.0 / w;

            let jx = [
                sx * inv_w,
                sy * inv_w,
                inv_w,
                0.0,
                0.0,
                0.0,
                -px * sx * inv_w,
                -px * sy * inv_w,
            ];
            let jy = [
                0.0,
                0.0,
                0.0,
                sx * inv_w,
                sy * inv_w,
                inv_w,
                -py * sx * inv_w,
                -py * sy * inv_w,
            ];
            for (j_row, r_val) in [(&jx, rx), (&jy, ry)] {
                for (i, dst_row) in jtj.iter_mut().enumerate() {
                    let ji = j_row[i];
                    jtr[i] -= ji * r_val;
                    for (dst, &jj) in dst_row.iter_mut().zip(j_row.iter()) {
                        *dst += ji * jj;
                    }
                }
            }
        }
        if !valid_all {
            break;
        }

        let mut damped = jtj;
        for (i, row) in damped.iter_mut().enumerate() {
            let diag = row[i].max(1e-6);
            row[i] += lambda * diag;
        }
        let Some(delta) = solve_linear_8x8(damped, jtr) else {
            lambda = (lambda * 4.0).min(1e12);
            continue;
        };

        let cand_rows = [
            [m[0][0] + delta[0], m[0][1] + delta[1], m[0][2] + delta[2]],
            [m[1][0] + delta[3], m[1][1] + delta[4], m[1][2] + delta[5]],
            [m[2][0] + delta[6], m[2][1] + delta[7], h22_fixed],
        ];
        let Ok(cand) = Homography3x3::from_rows(cand_rows) else {
            lambda = (lambda * 4.0).min(1e12);
            continue;
        };
        if cand.raw_inverse().is_err() {
            lambda = (lambda * 4.0).min(1e12);
            continue;
        }
        let Ok(cand_rmse) = compute_reprojection_rmse(&cand, src_inliers, dst_inliers) else {
            lambda = (lambda * 4.0).min(1e12);
            continue;
        };
        if cand_rmse < cur_rmse {
            cur = cand;
            cur_rmse = cand_rmse;
            lambda = (lambda * 0.25).max(1e-12);
            if cur_rmse < 1e-13 {
                break;
            }
        } else {
            lambda = (lambda * 4.0).min(1e12);
        }
    }

    cur
}

/// Estimates a robust 3×3 projective homography from noisy/outlier-contaminated
/// correspondences using deterministic RANSAC with symmetric transfer error,
/// full-inlier Hartley Normalized DLT re-estimation, and damped Levenberg-Marquardt
/// forward reprojection refinement.
pub fn estimate_homography_ransac(
    src_points: &[[f64; 2]],
    dst_points: &[[f64; 2]],
    config: &RansacHomographyConfig,
) -> Result<RansacHomographyReport, TimelineError> {
    config.validate()?;
    if src_points.len() != dst_points.len() {
        return Err(TimelineError::InvalidSpec(
            "src_points and dst_points length mismatch".to_string(),
        ));
    }
    if src_points.len() > MAX_RANSAC_CORRESPONDENCES {
        return Err(TimelineError::InvalidSpec(format!(
            "correspondence count exceeds limit {MAX_RANSAC_CORRESPONDENCES}"
        )));
    }
    if src_points.len() < config.min_inliers {
        return Err(TimelineError::InvalidSpec(
            "fewer correspondences than min_inliers".to_string(),
        ));
    }
    for (s, d) in src_points.iter().zip(dst_points.iter()) {
        if !s[0].is_finite() || !s[1].is_finite() || !d[0].is_finite() || !d[1].is_finite() {
            return Err(TimelineError::InvalidSpec(
                "correspondence contains non-finite coordinate".to_string(),
            ));
        }
    }

    let n = src_points.len();
    let mut rng = SplitMix64::new(config.seed);
    let mut best_count = 0usize;
    let mut best_sq_sum = f64::INFINITY;
    let mut best_mask = vec![false; n];
    let mut best_h: Option<Homography3x3> = None;
    let mut iterations_run = 0usize;

    for iter in 0..config.max_iterations {
        iterations_run = iter + 1;
        // Draw 4 distinct indices deterministically.
        let mut idx = [0usize; 4];
        let mut picked = 0usize;
        while picked < 4 {
            let cand = rng.gen_index(n);
            if !idx[..picked].contains(&cand) {
                idx[picked] = cand;
                picked += 1;
            }
        }
        let s4 = [
            src_points[idx[0]],
            src_points[idx[1]],
            src_points[idx[2]],
            src_points[idx[3]],
        ];
        let d4 = [
            dst_points[idx[0]],
            dst_points[idx[1]],
            dst_points[idx[2]],
            dst_points[idx[3]],
        ];
        if has_collinear_triple(&s4) || has_collinear_triple(&d4) {
            continue;
        }
        let Ok(cand_h) = estimate_homography_dlt(&s4, &d4) else {
            continue;
        };
        let Ok(cand_inv) = cand_h.raw_inverse() else {
            continue;
        };

        let (mask, count, sq_sum) = evaluate_symmetric_inliers(
            &cand_h,
            &cand_inv,
            src_points,
            dst_points,
            config.inlier_threshold_px,
        );
        if count > best_count || (count == best_count && sq_sum < best_sq_sum) {
            best_count = count;
            best_sq_sum = sq_sum;
            best_mask = mask;
            best_h = Some(cand_h);
            if count == n && sq_sum / (n as f64) < 1e-18 {
                break;
            }
        }
    }

    let Some(seed_h) = best_h else {
        return Err(TimelineError::InvalidSpec(
            "RANSAC failed to find a non-degenerate homography model".to_string(),
        ));
    };
    if best_count < config.min_inliers {
        return Err(TimelineError::InvalidSpec(format!(
            "RANSAC found only {best_count} inliers (minimum required: {})",
            config.min_inliers
        )));
    }

    let inlier_src: Vec<[f64; 2]> = src_points
        .iter()
        .zip(best_mask.iter())
        .filter_map(|(&p, &ok)| ok.then_some(p))
        .collect();
    let inlier_dst: Vec<[f64; 2]> = dst_points
        .iter()
        .zip(best_mask.iter())
        .filter_map(|(&p, &ok)| ok.then_some(p))
        .collect();

    let refit_h = estimate_homography_dlt(&inlier_src, &inlier_dst).unwrap_or(seed_h);
    let refined_h =
        refine_homography_lm(refit_h, &inlier_src, &inlier_dst, config.refine_iterations);

    // Strictly compare each candidate with its own algebraic inverse (never cross-pair),
    // choosing the best valid model by (inlier_count desc, forward sq_sum asc).
    let mut chosen_h = seed_h;
    let mut chosen_mask = best_mask;
    let mut chosen_count = best_count;
    let mut chosen_sq_sum = best_sq_sum;
    for cand in [refit_h, refined_h] {
        let Ok(inv) = cand.raw_inverse() else {
            continue;
        };
        let (mask, count, sq_sum) = evaluate_symmetric_inliers(
            &cand,
            &inv,
            src_points,
            dst_points,
            config.inlier_threshold_px,
        );
        if count >= config.min_inliers
            && (count > chosen_count || (count == chosen_count && sq_sum < chosen_sq_sum))
        {
            chosen_h = cand;
            chosen_mask = mask;
            chosen_count = count;
            chosen_sq_sum = sq_sum;
        }
    }

    let inlier_ratio = normalize_zero(chosen_count as f64 / n as f64);
    let inlier_rmse_px = normalize_zero((chosen_sq_sum / chosen_count as f64).sqrt());

    Ok(RansacHomographyReport {
        homography: chosen_h,
        inlier_mask: chosen_mask,
        inlier_count: chosen_count,
        inlier_ratio,
        inlier_rmse_px,
        iterations_run,
    })
}

/// Validates image dimensions against zero, multiplication overflow, and pixel budget
/// **before** any buffer length comparison or heap allocation.
fn validate_image_dimensions(label: &str, width: u32, height: u32) -> Result<usize, TimelineError> {
    if width == 0 || height == 0 {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} image dimensions must be non-zero ({width}x{height})"
        )));
    }
    let pixels = (width as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| {
            TimelineError::InvalidSpec(format!(
                "{label} image pixel count overflow ({width}x{height})"
            ))
        })?;
    if pixels > MAX_PLANAR_WARP_PIXELS {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} image pixel budget exceeded ({pixels} > {MAX_PLANAR_WARP_PIXELS})"
        )));
    }
    pixels.checked_mul(4).ok_or_else(|| {
        TimelineError::InvalidSpec(format!(
            "{label} RGBA byte length overflow ({width}x{height})"
        ))
    })
}

/// Converts a Straight Alpha RGBA8 buffer to premultiplied `[pr, pg, pb, pa]` floats.
/// Fully transparent pixels (`alpha == 0`) strictly become `[0.0, 0.0, 0.0, 0.0]`.
fn rgba8_to_premultiplied(rgba: &[u8]) -> Vec<[f64; 4]> {
    rgba.as_chunks::<4>()
        .0
        .iter()
        .map(|px| {
            let a = px[3];
            if a == 0 {
                [0.0, 0.0, 0.0, 0.0]
            } else {
                let af = a as f64 / 255.0;
                [
                    (px[0] as f64 / 255.0) * af,
                    (px[1] as f64 / 255.0) * af,
                    (px[2] as f64 / 255.0) * af,
                    af,
                ]
            }
        })
        .collect()
}

#[inline]
fn premultiplied_to_rgba8(pm: [f64; 4]) -> [u8; 4] {
    let pa = pm[3].clamp(0.0, 1.0);
    let a_u8 = (pa * 255.0).round() as u8;
    if a_u8 == 0 || pa <= 0.0 {
        return [0, 0, 0, 0];
    }
    let inv_a = 1.0 / pa;
    let r = (pm[0].clamp(0.0, pa) * inv_a * 255.0)
        .round()
        .clamp(0.0, 255.0) as u8;
    let g = (pm[1].clamp(0.0, pa) * inv_a * 255.0)
        .round()
        .clamp(0.0, 255.0) as u8;
    let b = (pm[2].clamp(0.0, pa) * inv_a * 255.0)
        .round()
        .clamp(0.0, 255.0) as u8;
    [r, g, b, a_u8]
}

#[inline]
fn fetch_pm_clamped(src: &[[f64; 4]], w: usize, h: usize, x: isize, y: isize) -> [f64; 4] {
    let cx = x.clamp(0, (w - 1) as isize) as usize;
    let cy = y.clamp(0, (h - 1) as isize) as usize;
    src[cy * w + cx]
}

#[inline]
fn sample_bilinear_pm(src: &[[f64; 4]], w: usize, h: usize, u: f64, v: f64) -> [f64; 4] {
    let cu = u.clamp(0.0, (w - 1) as f64);
    let cv = v.clamp(0.0, (h - 1) as f64);
    let x0 = cu.floor() as isize;
    let y0 = cv.floor() as isize;
    let fx = cu - x0 as f64;
    let fy = cv - y0 as f64;

    let p00 = fetch_pm_clamped(src, w, h, x0, y0);
    let p10 = fetch_pm_clamped(src, w, h, x0 + 1, y0);
    let p01 = fetch_pm_clamped(src, w, h, x0, y0 + 1);
    let p11 = fetch_pm_clamped(src, w, h, x0 + 1, y0 + 1);

    let w00 = (1.0 - fx) * (1.0 - fy);
    let w10 = fx * (1.0 - fy);
    let w01 = (1.0 - fx) * fy;
    let w11 = fx * fy;

    let mut out = [0.0f64; 4];
    for i in 0..4 {
        out[i] = p00[i] * w00 + p10[i] * w10 + p01[i] * w01 + p11[i] * w11;
    }
    out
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

fn sample_bicubic_catmull_rom_pm(src: &[[f64; 4]], w: usize, h: usize, u: f64, v: f64) -> [f64; 4] {
    let cu = u.clamp(0.0, (w - 1) as f64);
    let cv = v.clamp(0.0, (h - 1) as f64);
    let x_base = cu.floor() as isize;
    let y_base = cv.floor() as isize;
    let wx = catmull_rom_weights(cu - x_base as f64);
    let wy = catmull_rom_weights(cv - y_base as f64);

    let mut out = [0.0f64; 4];
    for (dy, &wyk) in (-1isize..=2).zip(wy.iter()) {
        let mut row_acc = [0.0f64; 4];
        for (dx, &wxk) in (-1isize..=2).zip(wx.iter()) {
            let p = fetch_pm_clamped(src, w, h, x_base + dx, y_base + dy);
            for (acc, &pv) in row_acc.iter_mut().zip(p.iter()) {
                *acc += pv * wxk;
            }
        }
        for (acc, &rv) in out.iter_mut().zip(row_acc.iter()) {
            *acc += rv * wyk;
        }
    }
    // Clamp negative lobes / ringing overshoot in premultiplied space so rgb <= alpha.
    let pa = out[3].clamp(0.0, 1.0);
    [
        out[0].clamp(0.0, pa),
        out[1].clamp(0.0, pa),
        out[2].clamp(0.0, pa),
        pa,
    ]
}

/// Precomputed inward-pointing unit edge normals for exact convex quad distance tests.
struct QuadEdge {
    ax: f64,
    ay: f64,
    nx: f64,
    ny: f64,
}

fn build_inward_quad_edges(corners: &[[f64; 2]; 4]) -> [QuadEdge; 4] {
    let mut twice_area = 0.0f64;
    for i in 0..4 {
        let a = corners[i];
        let b = corners[(i + 1) % 4];
        twice_area += a[0] * b[1] - b[0] * a[1];
    }
    let ccw_sign = if twice_area >= 0.0 { 1.0 } else { -1.0 };
    std::array::from_fn(|i| {
        let a = corners[i];
        let b = corners[(i + 1) % 4];
        let dx = b[0] - a[0];
        let dy = b[1] - a[1];
        let len = dx.hypot(dy);
        // For CCW polygon in (x right, y down), left-hand normal (-dy, dx) points inward.
        QuadEdge {
            ax: a[0],
            ay: a[1],
            nx: (-dy / len) * ccw_sign,
            ny: (dx / len) * ccw_sign,
        }
    })
}

/// Returns signed minimum inward distance to quad edges (`>= 0.0` iff inside convex quad).
#[inline]
fn quad_inward_distance(edges: &[QuadEdge; 4], x: f64, y: f64) -> f64 {
    let mut min_d = f64::INFINITY;
    for e in edges {
        let d = (x - e.ax) * e.nx + (y - e.ay) * e.ny;
        min_d = min_d.min(d);
    }
    min_d
}

/// Computes clipped inclusive pixel bounding box `(x0, y0, x1, y1)` for a quad.
fn quad_bounding_box(
    corners: &[[f64; 2]; 4],
    dst_w: u32,
    dst_h: u32,
) -> Option<(u32, u32, u32, u32)> {
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for pt in corners {
        min_x = min_x.min(pt[0]);
        max_x = max_x.max(pt[0]);
        min_y = min_y.min(pt[1]);
        max_y = max_y.max(pt[1]);
    }
    let x0 = min_x.floor().max(0.0) as i64;
    let y0 = min_y.floor().max(0.0) as i64;
    let x1 = max_x.ceil().min(dst_w as f64) as i64;
    let y1 = max_y.ceil().min(dst_h as f64) as i64;
    if x1 <= x0 || y1 <= y0 || x0 >= dst_w as i64 || y0 >= dst_h as i64 {
        None
    } else {
        Some((
            x0 as u32,
            y0 as u32,
            (x1 - 1).min((dst_w - 1) as i64) as u32,
            (y1 - 1).min((dst_h - 1) as i64) as u32,
        ))
    }
}

struct PreparedWarp {
    src_pm: Vec<[f64; 4]>,
    src_w: usize,
    src_h: usize,
    h_inv: Homography3x3,
    w_sign: f64,
    edges: [QuadEdge; 4],
    bbox: Option<(u32, u32, u32, u32)>,
}

fn prepare_corner_pin_warp(
    src_rgba: &[u8],
    src_width: u32,
    src_height: u32,
    dst_width: u32,
    dst_height: u32,
    dst_corners: [[f64; 2]; 4],
    config: &CornerPinWarpConfig,
) -> Result<PreparedWarp, TimelineError> {
    let src_bytes = validate_image_dimensions("source", src_width, src_height)?;
    let _dst_bytes = validate_image_dimensions("destination", dst_width, dst_height)?;
    if src_rgba.len() != src_bytes {
        return Err(TimelineError::InvalidSpec(format!(
            "source RGBA buffer length mismatch: expected {src_bytes}, got {}",
            src_rgba.len()
        )));
    }
    config.validate()?;
    validate_planar_quad(&dst_corners)?;

    let src_quad = [
        [0.0, 0.0],
        [src_width as f64, 0.0],
        [src_width as f64, src_height as f64],
        [0.0, src_height as f64],
    ];
    let h = estimate_homography_from_quad(&src_quad, &dst_corners)?;
    let h_inv = h.inverse()?;
    let cx = dst_corners.iter().map(|p| p[0]).sum::<f64>() * 0.25;
    let cy = dst_corners.iter().map(|p| p[1]).sum::<f64>() * 0.25;
    let w_center = h_inv.homogeneous_w(cx, cy);
    if !w_center.is_finite() || w_center.abs() <= SINGULAR_EPS {
        return Err(TimelineError::InvalidSpec(
            "inverse homography is singular at destination quad center".to_string(),
        ));
    }
    let w_sign = if w_center >= 0.0 { 1.0 } else { -1.0 };

    Ok(PreparedWarp {
        src_pm: rgba8_to_premultiplied(src_rgba),
        src_w: src_width as usize,
        src_h: src_height as usize,
        h_inv,
        w_sign,
        edges: build_inward_quad_edges(&dst_corners),
        bbox: quad_bounding_box(&dst_corners, dst_width, dst_height),
    })
}

fn sample_warp_pixel_pm(
    prep: &PreparedWarp,
    px: u32,
    py: u32,
    config: &CornerPinWarpConfig,
) -> [f64; 4] {
    const SSAA_OFFSETS: [(f64, f64); 4] = [(0.25, 0.25), (0.75, 0.25), (0.25, 0.75), (0.75, 0.75)];
    const SINGLE_OFFSET: [(f64, f64); 1] = [(0.5, 0.5)];
    let offsets: &[(f64, f64)] = match config.supersample {
        SupersampleMode::None => &SINGLE_OFFSET,
        SupersampleMode::Ssaa2x2 => &SSAA_OFFSETS,
    };

    let mut acc = [0.0f64; 4];
    for &(ox, oy) in offsets {
        let sx = px as f64 + ox;
        let sy = py as f64 + oy;
        let d_in = quad_inward_distance(&prep.edges, sx, sy);
        if d_in < 0.0 {
            continue;
        }
        let cov = if config.edge_feather_px > 0.0 {
            (d_in / config.edge_feather_px).clamp(0.0, 1.0)
        } else {
            1.0
        };
        if cov <= 0.0 {
            continue;
        }
        let Ok([ux, uy]) = prep.h_inv.transform_point_with_sign(sx, sy, prep.w_sign) else {
            continue;
        };
        let u = ux - 0.5;
        let v = uy - 0.5;
        let sample = match config.filter {
            WarpFilterMode::Bilinear => {
                sample_bilinear_pm(&prep.src_pm, prep.src_w, prep.src_h, u, v)
            }
            WarpFilterMode::BicubicCatmullRom => {
                sample_bicubic_catmull_rom_pm(&prep.src_pm, prep.src_w, prep.src_h, u, v)
            }
        };
        for (dst, &sv) in acc.iter_mut().zip(sample.iter()) {
            *dst += sv * cov;
        }
    }

    let inv_n = (1.0 / offsets.len() as f64) * config.opacity;
    [
        acc[0] * inv_n,
        acc[1] * inv_n,
        acc[2] * inv_n,
        acc[3] * inv_n,
    ]
}

/// Warps a Straight Alpha RGBA8 source image into a transparent destination canvas
/// mapped to the convex 4-corner quad `dst_corners`.
pub fn warp_corner_pin_rgba8(
    src_rgba: &[u8],
    src_width: u32,
    src_height: u32,
    dst_width: u32,
    dst_height: u32,
    dst_corners: [[f64; 2]; 4],
    config: &CornerPinWarpConfig,
) -> Result<Vec<u8>, TimelineError> {
    let dst_bytes = validate_image_dimensions("destination", dst_width, dst_height)?;
    let prep = prepare_corner_pin_warp(
        src_rgba,
        src_width,
        src_height,
        dst_width,
        dst_height,
        dst_corners,
        config,
    )?;
    let mut out = vec![0u8; dst_bytes];
    if config.opacity == 0.0 {
        return Ok(out);
    }
    let Some((x0, y0, x1, y1)) = prep.bbox else {
        return Ok(out);
    };

    let dst_w = dst_width as usize;
    for y in y0..=y1 {
        let row_base = (y as usize) * dst_w * 4;
        for x in x0..=x1 {
            let pm = sample_warp_pixel_pm(&prep, x, y, config);
            let px = premultiplied_to_rgba8(pm);
            let idx = row_base + (x as usize) * 4;
            out[idx..idx + 4].copy_from_slice(&px);
        }
    }
    Ok(out)
}

/// Composites a Straight Alpha RGBA8 source image onto a Straight Alpha RGBA8 background
/// inside `dst_corners` using bounding-box-restricted premultiplied-over blending.
#[allow(clippy::too_many_arguments)]
pub fn composite_corner_pin_rgba8(
    bg_rgba: &[u8],
    bg_width: u32,
    bg_height: u32,
    src_rgba: &[u8],
    src_width: u32,
    src_height: u32,
    dst_corners: [[f64; 2]; 4],
    config: &CornerPinWarpConfig,
) -> Result<Vec<u8>, TimelineError> {
    let bg_bytes = validate_image_dimensions("background", bg_width, bg_height)?;
    let src_bytes = validate_image_dimensions("source", src_width, src_height)?;
    if bg_rgba.len() != bg_bytes {
        return Err(TimelineError::InvalidSpec(format!(
            "background RGBA buffer length mismatch: expected {bg_bytes}, got {}",
            bg_rgba.len()
        )));
    }
    if src_rgba.len() != src_bytes {
        return Err(TimelineError::InvalidSpec(format!(
            "source RGBA buffer length mismatch: expected {src_bytes}, got {}",
            src_rgba.len()
        )));
    }
    let prep = prepare_corner_pin_warp(
        src_rgba,
        src_width,
        src_height,
        bg_width,
        bg_height,
        dst_corners,
        config,
    )?;

    let mut out = bg_rgba.to_vec();
    if config.opacity == 0.0 {
        return Ok(out);
    }
    let Some((x0, y0, x1, y1)) = prep.bbox else {
        return Ok(out);
    };

    let bg_w = bg_width as usize;
    for y in y0..=y1 {
        let row_base = (y as usize) * bg_w * 4;
        for x in x0..=x1 {
            let fg_pm = sample_warp_pixel_pm(&prep, x, y, config);
            let idx = row_base + (x as usize) * 4;
            let bg_a_u8 = bg_rgba[idx + 3];
            if fg_pm[3] <= 0.0 {
                if bg_a_u8 == 0
                    && quad_inward_distance(&prep.edges, x as f64 + 0.5, y as f64 + 0.5) >= 0.0
                {
                    out[idx..idx + 4].copy_from_slice(&[0, 0, 0, 0]);
                }
                continue;
            }
            let bg_pm = if bg_a_u8 == 0 {
                [0.0, 0.0, 0.0, 0.0]
            } else {
                let af = bg_a_u8 as f64 / 255.0;
                [
                    (bg_rgba[idx] as f64 / 255.0) * af,
                    (bg_rgba[idx + 1] as f64 / 255.0) * af,
                    (bg_rgba[idx + 2] as f64 / 255.0) * af,
                    af,
                ]
            };
            let inv_fg_a = 1.0 - fg_pm[3].clamp(0.0, 1.0);
            let comp_pm = [
                fg_pm[0] + bg_pm[0] * inv_fg_a,
                fg_pm[1] + bg_pm[1] * inv_fg_a,
                fg_pm[2] + bg_pm[2] * inv_fg_a,
                fg_pm[3] + bg_pm[3] * inv_fg_a,
            ];
            let px = premultiplied_to_rgba8(comp_pm);
            out[idx..idx + 4].copy_from_slice(&px);
        }
    }
    Ok(out)
}

fn normalize_quad_zero(corners: [[f64; 2]; 4]) -> [[f64; 2]; 4] {
    corners.map(|p| [normalize_zero(p[0]), normalize_zero(p[1])])
}

/// Computes finite-difference tangent (units per ms) for corner `c`, axis `a` at keyframe `k`.
fn hermite_tangent(keyframes: &[PlanarQuadKeyframe], k: usize, corner: usize, axis: usize) -> f64 {
    let n = keyframes.len();
    if n < 2 {
        return 0.0;
    }
    if k == 0 {
        let dt = keyframes[1].time_ms - keyframes[0].time_ms;
        (keyframes[1].corners[corner][axis] - keyframes[0].corners[corner][axis]) / dt
    } else if k + 1 == n {
        let dt = keyframes[n - 1].time_ms - keyframes[n - 2].time_ms;
        (keyframes[n - 1].corners[corner][axis] - keyframes[n - 2].corners[corner][axis]) / dt
    } else {
        let dt = keyframes[k + 1].time_ms - keyframes[k - 1].time_ms;
        (keyframes[k + 1].corners[corner][axis] - keyframes[k - 1].corners[corner][axis]) / dt
    }
}

/// Interpolates a strictly convex 4-corner planar quad across sorted timeline keyframes.
///
/// The easing of segment `[kf[i], kf[i+1]]` is taken from `kf[i].easing`. Times outside
/// `[first.time_ms, last.time_ms]` are clamped to the nearest endpoint. The resulting quad
/// is validated with [`validate_planar_quad`] so mid-transition convexity collapses are rejected.
pub fn interpolate_planar_quad_keyframes(
    keyframes: &[PlanarQuadKeyframe],
    time_ms: f64,
) -> Result<[[f64; 2]; 4], TimelineError> {
    if keyframes.is_empty() {
        return Err(TimelineError::InvalidSpec(
            "keyframes slice must not be empty".to_string(),
        ));
    }
    if keyframes.len() > MAX_PLANAR_KEYFRAMES {
        return Err(TimelineError::InvalidSpec(format!(
            "keyframe count exceeds limit {MAX_PLANAR_KEYFRAMES}"
        )));
    }
    if !time_ms.is_finite() {
        return Err(TimelineError::InvalidSpec(
            "interpolation time_ms must be finite".to_string(),
        ));
    }

    for (i, kf) in keyframes.iter().enumerate() {
        if !kf.time_ms.is_finite() {
            return Err(TimelineError::InvalidSpec(
                "keyframe time_ms must be finite".to_string(),
            ));
        }
        if i > 0 && kf.time_ms <= keyframes[i - 1].time_ms {
            return Err(TimelineError::InvalidSpec(
                "keyframe timestamps must be strictly increasing".to_string(),
            ));
        }
        validate_planar_quad(&kf.corners)?;
    }

    if keyframes.len() == 1 || time_ms <= keyframes[0].time_ms {
        return Ok(normalize_quad_zero(keyframes[0].corners));
    }
    let last = keyframes.len() - 1;
    if time_ms >= keyframes[last].time_ms {
        return Ok(normalize_quad_zero(keyframes[last].corners));
    }

    let seg = keyframes
        .windows(2)
        .position(|w| time_ms >= w[0].time_ms && time_ms <= w[1].time_ms)
        .expect("segment must exist after clamping");
    let k0 = &keyframes[seg];
    let k1 = &keyframes[seg + 1];
    if time_ms == k0.time_ms {
        return Ok(normalize_quad_zero(k0.corners));
    }
    if time_ms == k1.time_ms {
        return Ok(normalize_quad_zero(k1.corners));
    }

    let dt = k1.time_ms - k0.time_ms;
    let u = (time_ms - k0.time_ms) / dt;
    let mut out = [[0.0f64; 2]; 4];

    match k0.easing {
        PlanarQuadEasing::Linear => {
            for (dst, (p0, p1)) in out.iter_mut().zip(k0.corners.iter().zip(k1.corners.iter())) {
                dst[0] = normalize_zero(p0[0] + (p1[0] - p0[0]) * u);
                dst[1] = normalize_zero(p0[1] + (p1[1] - p0[1]) * u);
            }
        }
        PlanarQuadEasing::EaseInOut => {
            let s = u * u * (3.0 - 2.0 * u);
            for (dst, (p0, p1)) in out.iter_mut().zip(k0.corners.iter().zip(k1.corners.iter())) {
                dst[0] = normalize_zero(p0[0] + (p1[0] - p0[0]) * s);
                dst[1] = normalize_zero(p0[1] + (p1[1] - p0[1]) * s);
            }
        }
        PlanarQuadEasing::CubicHermite => {
            let u2 = u * u;
            let u3 = u2 * u;
            let h00 = 2.0 * u3 - 3.0 * u2 + 1.0;
            let h10 = u3 - 2.0 * u2 + u;
            let h01 = -2.0 * u3 + 3.0 * u2;
            let h11 = u3 - u2;
            for (c, dst) in out.iter_mut().enumerate() {
                for (a, slot) in dst.iter_mut().enumerate() {
                    let p0 = k0.corners[c][a];
                    let p1 = k1.corners[c][a];
                    let m0 = hermite_tangent(keyframes, seg, c, a) * dt;
                    let m1 = hermite_tangent(keyframes, seg + 1, c, a) * dt;
                    let val = h00 * p0 + h10 * m0 + h01 * p1 + h11 * m1;
                    *slot = normalize_zero(val);
                }
            }
        }
    }

    validate_planar_quad(&out)?;
    Ok(out)
}
