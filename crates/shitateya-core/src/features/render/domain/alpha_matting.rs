//! Pure-Rust, MIT-only, deterministic color-guided alpha matting, foreground
//! color decontamination, and Straight Alpha background compositing engine.
//!
//! Pipeline:
//! 1. Local multi-scale foreground/background color projection from a 3-region
//!    trimap (`0` = background, `1..=254` = unknown, `255` = foreground) using
//!    O(N) 2D Summed-Area Tables (SAT).
//! 2. Iterative 3x3 RGB color-covariance Guided Filter (He et al.) with global
//!    mean centering for SAT numerical stability, explicit symmetric cofactor
//!    regularized inverse `(Sigma_I + eps * I)^{-1}`, and hard re-pinning of
//!    definite foreground/background constraints after every iteration.
//! 3. Unknown-band edge refinement (`edge_shift`, `contrast_boost`, separable
//!    2-pass SAT box `feather_radius`) with hard trimap constraints preserved.
//! 4. Foreground color decontamination on semi-transparent boundary pixels
//!    (`0 < alpha < 255`) by inverting `I = alpha * F + (1 - alpha) * B_est`
//!    and confidence-blending with local `F_est`, keeping definite foreground
//!    interior pixels bit-exact (when input `alpha > 0`) and normalizing
//!    `alpha == 0` pixels to `[0, 0, 0, 0]`.
//! 5. Straight Alpha premultiplied-over compositing onto any destination RGBA8
//!    background without ever reading hidden RGB of `alpha == 0` pixels.
//!
//! All floating-point paths use sequential `f64` arithmetic without
//! transcendental functions (`pow`/`exp`/`sin`/`cos`) for bit-exact determinism
//! across macOS arm64 and Ubuntu x86_64.

use serde::{Deserialize, Serialize};

use crate::features::render::domain::RenderError;

/// Maximum pixel budget per image (`4096 * 4096 = 16,777,216` px).
pub const MAX_ALPHA_MATTING_PIXELS: usize = 16 * 1024 * 1024;
/// Minimum guided filter box radius.
pub const MIN_GUIDED_RADIUS: u32 = 1;
/// Maximum guided filter box radius.
pub const MAX_GUIDED_RADIUS: u32 = 32;
/// Default guided filter box radius.
pub const DEFAULT_GUIDED_RADIUS: u32 = 6;
/// Minimum guided filter regularization epsilon.
pub const MIN_GUIDED_EPS: f64 = 1e-8;
/// Maximum guided filter regularization epsilon.
pub const MAX_GUIDED_EPS: f64 = 1.0;
/// Default guided filter regularization epsilon.
pub const DEFAULT_GUIDED_EPS: f64 = 1e-4;
/// Minimum guided filter refinement iterations.
pub const MIN_MATTING_ITERATIONS: u32 = 1;
/// Maximum guided filter refinement iterations.
pub const MAX_MATTING_ITERATIONS: u32 = 8;
/// Default guided filter refinement iterations.
pub const DEFAULT_MATTING_ITERATIONS: u32 = 3;
/// Maximum unknown-band feather radius in pixels.
pub const MAX_FEATHER_RADIUS: u32 = 16;
/// Minimum alpha divisor clamp used during foreground color decontamination.
pub const DEFAULT_DECONTAMINATE_ALPHA_MIN: f64 = 0.05;
/// Trimap label for definite background pixels.
pub const TRIMAP_BACKGROUND: u8 = 0;
/// Representative trimap label for unknown boundary pixels (`1..=254`).
pub const TRIMAP_UNKNOWN: u8 = 128;
/// Trimap label for definite foreground pixels.
pub const TRIMAP_FOREGROUND: u8 = 255;

const INIT_PROJ_EPS: f64 = 1e-6;
const INV_COV_DET_FLOOR: f64 = 1e-24;
const EDGE_SHIFT_SCALE: f64 = 0.45;
const CONTRAST_BOOST_GAIN_SCALE: f64 = 2.5;
const DECONTAM_FULL_TRUST_ALPHA: f64 = 0.25;

/// Configuration for [`extract_guided_alpha_matte`].
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct AlphaMattingConfig {
    /// Guided filter window half-size (`1..=32`, default `6`).
    pub radius: u32,
    /// Covariance ridge regularization epsilon (`1e-8..=1.0`, default `1e-4`).
    pub epsilon: f64,
    /// Iterative guided filter passes with hard trimap re-pinning (`1..=8`, default `3`).
    pub iterations: u32,
    /// Unknown-band alpha expansion/contraction shift (`-1.0..=1.0`, default `0.0`).
    pub edge_shift: f64,
    /// Unknown-band soft feather box radius (`0..=16`, default `0`).
    pub feather_radius: u32,
    /// Unknown-band contrast boost around `0.5` (`0.0..=1.0`, default `0.0`).
    pub contrast_boost: f64,
    /// Foreground boundary decontamination strength (`0.0..=1.0`, default `1.0`).
    pub decontaminate_strength: f64,
}

impl Default for AlphaMattingConfig {
    fn default() -> Self {
        Self {
            radius: DEFAULT_GUIDED_RADIUS,
            epsilon: DEFAULT_GUIDED_EPS,
            iterations: DEFAULT_MATTING_ITERATIONS,
            edge_shift: 0.0,
            feather_radius: 0,
            contrast_boost: 0.0,
            decontaminate_strength: 1.0,
        }
    }
}

impl AlphaMattingConfig {
    /// Validates every parameter bound and rejects non-finite values regardless
    /// of sign bit.
    pub fn validate(&self) -> Result<(), RenderError> {
        if !(MIN_GUIDED_RADIUS..=MAX_GUIDED_RADIUS).contains(&self.radius) {
            return Err(RenderError::InvalidRequest(format!(
                "radius must be in {MIN_GUIDED_RADIUS}..={MAX_GUIDED_RADIUS}, got {}",
                self.radius
            )));
        }
        if !self.epsilon.is_finite() || !(MIN_GUIDED_EPS..=MAX_GUIDED_EPS).contains(&self.epsilon) {
            return Err(RenderError::InvalidRequest(format!(
                "epsilon must be finite and in {MIN_GUIDED_EPS}..={MAX_GUIDED_EPS}, got {}",
                self.epsilon
            )));
        }
        if !(MIN_MATTING_ITERATIONS..=MAX_MATTING_ITERATIONS).contains(&self.iterations) {
            return Err(RenderError::InvalidRequest(format!(
                "iterations must be in {MIN_MATTING_ITERATIONS}..={MAX_MATTING_ITERATIONS}, got {}",
                self.iterations
            )));
        }
        if !self.edge_shift.is_finite() || !(-1.0..=1.0).contains(&self.edge_shift) {
            return Err(RenderError::InvalidRequest(format!(
                "edge_shift must be finite and in -1.0..=1.0, got {}",
                self.edge_shift
            )));
        }
        if self.feather_radius > MAX_FEATHER_RADIUS {
            return Err(RenderError::InvalidRequest(format!(
                "feather_radius must be in 0..={MAX_FEATHER_RADIUS}, got {}",
                self.feather_radius
            )));
        }
        if !self.contrast_boost.is_finite() || !(0.0..=1.0).contains(&self.contrast_boost) {
            return Err(RenderError::InvalidRequest(format!(
                "contrast_boost must be finite and in 0.0..=1.0, got {}",
                self.contrast_boost
            )));
        }
        if !self.decontaminate_strength.is_finite()
            || !(0.0..=1.0).contains(&self.decontaminate_strength)
        {
            return Err(RenderError::InvalidRequest(format!(
                "decontaminate_strength must be finite and in 0.0..=1.0, got {}",
                self.decontaminate_strength
            )));
        }
        Ok(())
    }
}

/// Summary statistics produced by [`extract_guided_alpha_matte`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AlphaMattingReport {
    pub width: u32,
    pub height: u32,
    pub foreground_pixels: usize,
    pub background_pixels: usize,
    pub unknown_pixels: usize,
    pub semi_transparent_pixels: usize,
    pub decontaminated_pixels: usize,
    pub mean_unknown_alpha: f64,
}

/// Output buffers and diagnostics produced by [`extract_guided_alpha_matte`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AlphaMattingResult {
    pub foreground_rgba8: Vec<u8>,
    pub alpha_matte: Vec<u8>,
    pub report: AlphaMattingReport,
}

#[inline]
fn normalize_neg_zero(v: f64) -> f64 {
    if v == 0.0 {
        0.0
    } else {
        v
    }
}

#[inline]
fn quantize_u8(v: f64) -> u8 {
    (v * 255.0).round().clamp(0.0, 255.0) as u8
}

#[inline]
fn is_unknown(label: u8) -> bool {
    label != TRIMAP_BACKGROUND && label != TRIMAP_FOREGROUND
}

fn validate_dimensions(
    width: u32,
    height: u32,
) -> Result<(usize, usize, usize, usize), RenderError> {
    if width == 0 || height == 0 {
        return Err(RenderError::InvalidRequest(
            "Image dimensions must be positive".to_string(),
        ));
    }
    let pixels_u32 = width.checked_mul(height).ok_or_else(|| {
        RenderError::InvalidRequest(format!(
            "Image dimensions overflow u32 pixel count: {width}x{height}"
        ))
    })?;
    let pixels = usize::try_from(pixels_u32).map_err(|_| {
        RenderError::InvalidRequest(format!(
            "Image dimensions exceed platform addressable pixel count: {width}x{height}"
        ))
    })?;
    if pixels > MAX_ALPHA_MATTING_PIXELS {
        return Err(RenderError::InvalidRequest(format!(
            "Image dimensions {width}x{height} ({pixels} px) exceed limit {MAX_ALPHA_MATTING_PIXELS} px"
        )));
    }
    let rgba_len = pixels.checked_mul(4).ok_or_else(|| {
        RenderError::InvalidRequest(format!("RGBA byte length overflow for {width}x{height}"))
    })?;
    Ok((width as usize, height as usize, pixels, rgba_len))
}

fn validate_rgba_len(buf: &[u8], expected: usize, label: &str) -> Result<(), RenderError> {
    if buf.len() != expected {
        return Err(RenderError::InvalidRequest(format!(
            "{label} byte length {} does not match expected {expected}",
            buf.len()
        )));
    }
    Ok(())
}

/// 2D Summed-Area Table (prefix sum with zero-padded top row and left column).
struct Sat2D {
    stride: usize,
    data: Vec<f64>,
}

impl Sat2D {
    fn from_slice(width: usize, height: usize, values: &[f64]) -> Self {
        let stride = width + 1;
        let mut data = vec![0.0_f64; stride * (height + 1)];
        for (y, row) in values.chunks_exact(width).enumerate() {
            let prev_row_off = y * stride;
            let cur_row_off = (y + 1) * stride;
            let mut row_acc = 0.0_f64;
            for (x, &v) in row.iter().enumerate() {
                row_acc += v;
                data[cur_row_off + x + 1] = data[prev_row_off + x + 1] + row_acc;
            }
        }
        Self { stride, data }
    }

    #[inline]
    fn sum_rect(&self, x0: usize, y0: usize, x1_incl: usize, y1_incl: usize) -> f64 {
        let r0 = y0 * self.stride;
        let r1 = (y1_incl + 1) * self.stride;
        self.data[r1 + x1_incl + 1] - self.data[r0 + x1_incl + 1] - self.data[r1 + x0]
            + self.data[r0 + x0]
    }
}

#[inline]
fn box_bounds(
    x: usize,
    y: usize,
    width: usize,
    height: usize,
    radius: usize,
) -> (usize, usize, usize, usize) {
    (
        x.saturating_sub(radius),
        y.saturating_sub(radius),
        x.saturating_add(radius).min(width - 1),
        y.saturating_add(radius).min(height - 1),
    )
}

fn box_mean_into(width: usize, height: usize, input: &[f64], radius: usize, out: &mut [f64]) {
    let sat = Sat2D::from_slice(width, height, input);
    for (y, out_row) in out.chunks_exact_mut(width).enumerate() {
        let y0 = y.saturating_sub(radius);
        let y1 = y.saturating_add(radius).min(height - 1);
        let row_h = (y1 - y0 + 1) as f64;
        for (x, dst) in out_row.iter_mut().enumerate() {
            let x0 = x.saturating_sub(radius);
            let x1 = x.saturating_add(radius).min(width - 1);
            let area = row_h * (x1 - x0 + 1) as f64;
            *dst = sat.sum_rect(x0, y0, x1, y1) / area;
        }
    }
}

struct GuidePlanes {
    width: usize,
    height: usize,
    r: Vec<f64>,
    g: Vec<f64>,
    b: Vec<f64>,
    input_alpha: Vec<u8>,
}

impl GuidePlanes {
    fn from_rgba8(width: usize, height: usize, image_rgba8: &[u8]) -> Self {
        let n = width * height;
        let mut r = vec![0.0_f64; n];
        let mut g = vec![0.0_f64; n];
        let mut b = vec![0.0_f64; n];
        let mut input_alpha = vec![0_u8; n];
        for (i, px) in image_rgba8.as_chunks::<4>().0.iter().enumerate() {
            input_alpha[i] = px[3];
            if px[3] > 0 {
                r[i] = px[0] as f64 / 255.0;
                g[i] = px[1] as f64 / 255.0;
                b[i] = px[2] as f64 / 255.0;
            }
        }
        Self {
            width,
            height,
            r,
            g,
            b,
            input_alpha,
        }
    }
}

struct MaskedColorSats {
    weight: Sat2D,
    r: Sat2D,
    g: Sat2D,
    b: Sat2D,
    total_weight: f64,
    global_mean: Option<[f64; 3]>,
}

impl MaskedColorSats {
    fn build(guide: &GuidePlanes, trimap: &[u8], target_label: u8) -> Self {
        let width = guide.width;
        let height = guide.height;
        let n = width * height;
        let mut w = vec![0.0_f64; n];
        let mut sr = vec![0.0_f64; n];
        let mut sg = vec![0.0_f64; n];
        let mut sb = vec![0.0_f64; n];
        let mut total_w = 0.0_f64;
        let mut sum_r = 0.0_f64;
        let mut sum_g = 0.0_f64;
        let mut sum_b = 0.0_f64;

        for ((((((&gr, &gg), &gb), &ia), &tl), dw), ((dr, dg), db)) in guide
            .r
            .iter()
            .zip(guide.g.iter())
            .zip(guide.b.iter())
            .zip(guide.input_alpha.iter())
            .zip(trimap.iter())
            .zip(w.iter_mut())
            .zip(sr.iter_mut().zip(sg.iter_mut()).zip(sb.iter_mut()))
        {
            if tl == target_label && ia > 0 {
                *dw = 1.0;
                *dr = gr;
                *dg = gg;
                *db = gb;
                total_w += 1.0;
                sum_r += gr;
                sum_g += gg;
                sum_b += gb;
            }
        }

        let global_mean = if total_w > 0.0 {
            Some([sum_r / total_w, sum_g / total_w, sum_b / total_w])
        } else {
            None
        };

        Self {
            weight: Sat2D::from_slice(width, height, &w),
            r: Sat2D::from_slice(width, height, &sr),
            g: Sat2D::from_slice(width, height, &sg),
            b: Sat2D::from_slice(width, height, &sb),
            total_weight: total_w,
            global_mean,
        }
    }

    fn estimate_local(
        &self,
        x: usize,
        y: usize,
        width: usize,
        height: usize,
        radii: &[usize; 5],
    ) -> Option<[f64; 3]> {
        if self.total_weight <= 0.0 {
            return None;
        }
        for &rad in radii {
            let (x0, y0, x1, y1) = box_bounds(x, y, width, height, rad);
            let w_sum = self.weight.sum_rect(x0, y0, x1, y1);
            if w_sum > 0.0 {
                return Some([
                    self.r.sum_rect(x0, y0, x1, y1) / w_sum,
                    self.g.sum_rect(x0, y0, x1, y1) / w_sum,
                    self.b.sum_rect(x0, y0, x1, y1) / w_sum,
                ]);
            }
        }
        self.global_mean
    }
}

/// Precomputed 3x3 RGB color-covariance model for He et al. Guided Filter.
struct ColorGuidedModel {
    width: usize,
    height: usize,
    radius: usize,
    ir: Vec<f64>,
    ig: Vec<f64>,
    ib: Vec<f64>,
    mean_r: Vec<f64>,
    mean_g: Vec<f64>,
    mean_b: Vec<f64>,
    inv00: Vec<f64>,
    inv01: Vec<f64>,
    inv02: Vec<f64>,
    inv11: Vec<f64>,
    inv12: Vec<f64>,
    inv22: Vec<f64>,
}

impl ColorGuidedModel {
    fn build(
        width: usize,
        height: usize,
        radius: usize,
        epsilon: f64,
        guide_r: &[f64],
        guide_g: &[f64],
        guide_b: &[f64],
    ) -> Self {
        let n = width * height;
        let inv_n = 1.0 / n as f64;
        let gm_r = guide_r.iter().sum::<f64>() * inv_n;
        let gm_g = guide_g.iter().sum::<f64>() * inv_n;
        let gm_b = guide_b.iter().sum::<f64>() * inv_n;

        // Global mean-centering prevents SAT DC cancellation at small epsilon.
        let ir: Vec<f64> = guide_r.iter().map(|&v| v - gm_r).collect();
        let ig: Vec<f64> = guide_g.iter().map(|&v| v - gm_g).collect();
        let ib: Vec<f64> = guide_b.iter().map(|&v| v - gm_b).collect();

        let mut mean_r = vec![0.0_f64; n];
        let mut mean_g = vec![0.0_f64; n];
        let mut mean_b = vec![0.0_f64; n];
        box_mean_into(width, height, &ir, radius, &mut mean_r);
        box_mean_into(width, height, &ig, radius, &mut mean_g);
        box_mean_into(width, height, &ib, radius, &mut mean_b);

        let mut prod = vec![0.0_f64; n];
        let mut m_rr = vec![0.0_f64; n];
        let mut m_rg = vec![0.0_f64; n];
        let mut m_rb = vec![0.0_f64; n];
        let mut m_gg = vec![0.0_f64; n];
        let mut m_gb = vec![0.0_f64; n];
        let mut m_bb = vec![0.0_f64; n];

        let mut compute_mean_prod = |a: &[f64], b: &[f64], dst: &mut [f64]| {
            for ((&va, &vb), out) in a.iter().zip(b.iter()).zip(prod.iter_mut()) {
                *out = va * vb;
            }
            box_mean_into(width, height, &prod, radius, dst);
        };
        compute_mean_prod(&ir, &ir, &mut m_rr);
        compute_mean_prod(&ir, &ig, &mut m_rg);
        compute_mean_prod(&ir, &ib, &mut m_rb);
        compute_mean_prod(&ig, &ig, &mut m_gg);
        compute_mean_prod(&ig, &ib, &mut m_gb);
        compute_mean_prod(&ib, &ib, &mut m_bb);

        let mut inv00 = vec![0.0_f64; n];
        let mut inv01 = vec![0.0_f64; n];
        let mut inv02 = vec![0.0_f64; n];
        let mut inv11 = vec![0.0_f64; n];
        let mut inv12 = vec![0.0_f64; n];
        let mut inv22 = vec![0.0_f64; n];

        for i in 0..n {
            let mr = mean_r[i];
            let mg = mean_g[i];
            let mb = mean_b[i];

            let s00 = (m_rr[i] - mr * mr).max(0.0) + epsilon;
            let s01 = m_rg[i] - mr * mg;
            let s02 = m_rb[i] - mr * mb;
            let s11 = (m_gg[i] - mg * mg).max(0.0) + epsilon;
            let s12 = m_gb[i] - mg * mb;
            let s22 = (m_bb[i] - mb * mb).max(0.0) + epsilon;

            // Symmetric 3x3 cofactor inverse.
            let c00 = s11 * s22 - s12 * s12;
            let c01 = -(s01 * s22 - s12 * s02);
            let c02 = s01 * s12 - s11 * s02;
            let c11 = s00 * s22 - s02 * s02;
            let c12 = -(s00 * s12 - s01 * s02);
            let c22 = s00 * s11 - s01 * s01;
            let det = s00 * c00 + s01 * c01 + s02 * c02;

            if det > INV_COV_DET_FLOOR && det.is_finite() {
                let inv_det = 1.0 / det;
                inv00[i] = c00 * inv_det;
                inv01[i] = c01 * inv_det;
                inv02[i] = c02 * inv_det;
                inv11[i] = c11 * inv_det;
                inv12[i] = c12 * inv_det;
                inv22[i] = c22 * inv_det;
            } else {
                // Safe diagonal ridge fallback for degenerate near-zero determinant.
                inv00[i] = 1.0 / s00;
                inv11[i] = 1.0 / s11;
                inv22[i] = 1.0 / s22;
            }
        }

        Self {
            width,
            height,
            radius,
            ir,
            ig,
            ib,
            mean_r,
            mean_g,
            mean_b,
            inv00,
            inv01,
            inv02,
            inv11,
            inv12,
            inv22,
        }
    }

    fn filter(&self, input: &[f64], out: &mut [f64], scratch: &mut GuidedScratch) {
        let w = self.width;
        let h = self.height;
        let rad = self.radius;

        box_mean_into(w, h, input, rad, &mut scratch.mean_p);

        for ((&r, &p), dst) in self
            .ir
            .iter()
            .zip(input.iter())
            .zip(scratch.prod.iter_mut())
        {
            *dst = r * p;
        }
        box_mean_into(w, h, &scratch.prod, rad, &mut scratch.mean_rp);

        for ((&g, &p), dst) in self
            .ig
            .iter()
            .zip(input.iter())
            .zip(scratch.prod.iter_mut())
        {
            *dst = g * p;
        }
        box_mean_into(w, h, &scratch.prod, rad, &mut scratch.mean_gp);

        for ((&b, &p), dst) in self
            .ib
            .iter()
            .zip(input.iter())
            .zip(scratch.prod.iter_mut())
        {
            *dst = b * p;
        }
        box_mean_into(w, h, &scratch.prod, rad, &mut scratch.mean_bp);

        for i in 0..input.len() {
            let mp = scratch.mean_p[i];
            let mr = self.mean_r[i];
            let mg = self.mean_g[i];
            let mb = self.mean_b[i];

            let cov_r = scratch.mean_rp[i] - mr * mp;
            let cov_g = scratch.mean_gp[i] - mg * mp;
            let cov_b = scratch.mean_bp[i] - mb * mp;

            let ar = self.inv00[i] * cov_r + self.inv01[i] * cov_g + self.inv02[i] * cov_b;
            let ag = self.inv01[i] * cov_r + self.inv11[i] * cov_g + self.inv12[i] * cov_b;
            let ab = self.inv02[i] * cov_r + self.inv12[i] * cov_g + self.inv22[i] * cov_b;

            scratch.a_r[i] = ar;
            scratch.a_g[i] = ag;
            scratch.a_b[i] = ab;
            scratch.b[i] = mp - (ar * mr + ag * mg + ab * mb);
        }

        box_mean_into(w, h, &scratch.a_r, rad, &mut scratch.mean_ar);
        box_mean_into(w, h, &scratch.a_g, rad, &mut scratch.mean_ag);
        box_mean_into(w, h, &scratch.a_b, rad, &mut scratch.mean_ab);
        box_mean_into(w, h, &scratch.b, rad, &mut scratch.mean_b);

        for (i, dst) in out.iter_mut().enumerate() {
            let q = scratch.mean_ar[i] * self.ir[i]
                + scratch.mean_ag[i] * self.ig[i]
                + scratch.mean_ab[i] * self.ib[i]
                + scratch.mean_b[i];
            *dst = q.clamp(0.0, 1.0);
        }
    }
}

struct GuidedScratch {
    prod: Vec<f64>,
    mean_p: Vec<f64>,
    mean_rp: Vec<f64>,
    mean_gp: Vec<f64>,
    mean_bp: Vec<f64>,
    a_r: Vec<f64>,
    a_g: Vec<f64>,
    a_b: Vec<f64>,
    b: Vec<f64>,
    mean_ar: Vec<f64>,
    mean_ag: Vec<f64>,
    mean_ab: Vec<f64>,
    mean_b: Vec<f64>,
}

impl GuidedScratch {
    fn new(n: usize) -> Self {
        Self {
            prod: vec![0.0; n],
            mean_p: vec![0.0; n],
            mean_rp: vec![0.0; n],
            mean_gp: vec![0.0; n],
            mean_bp: vec![0.0; n],
            a_r: vec![0.0; n],
            a_g: vec![0.0; n],
            a_b: vec![0.0; n],
            b: vec![0.0; n],
            mean_ar: vec![0.0; n],
            mean_ag: vec![0.0; n],
            mean_ab: vec![0.0; n],
            mean_b: vec![0.0; n],
        }
    }
}

fn radius_ladder(start_radius: usize, width: usize, height: usize) -> [usize; 5] {
    let base = start_radius.max(1);
    let max_dim = width.max(height);
    [
        base.min(max_dim),
        base.saturating_mul(2).min(max_dim),
        base.saturating_mul(4).min(max_dim),
        base.saturating_mul(8).min(max_dim),
        max_dim,
    ]
}

fn initialize_alpha_and_counts(
    guide: &GuidePlanes,
    trimap: &[u8],
    fg_sats: &MaskedColorSats,
    bg_sats: &MaskedColorSats,
    start_radius: usize,
) -> (Vec<f64>, usize, usize, usize) {
    let width = guide.width;
    let height = guide.height;
    let n = width * height;
    let ladder = radius_ladder(start_radius, width, height);
    let mut alpha = vec![0.0_f64; n];
    let mut fg_count = 0usize;
    let mut bg_count = 0usize;
    let mut unk_count = 0usize;

    for y in 0..height {
        let row_off = y * width;
        for x in 0..width {
            let i = row_off + x;
            match trimap[i] {
                TRIMAP_FOREGROUND => {
                    alpha[i] = 1.0;
                    fg_count += 1;
                }
                TRIMAP_BACKGROUND => {
                    alpha[i] = 0.0;
                    bg_count += 1;
                }
                _ => {
                    unk_count += 1;
                    let f_opt = fg_sats.estimate_local(x, y, width, height, &ladder);
                    let b_opt = bg_sats.estimate_local(x, y, width, height, &ladder);
                    alpha[i] = match (f_opt, b_opt) {
                        (Some(f), Some(b)) => {
                            let dr = f[0] - b[0];
                            let dg = f[1] - b[1];
                            let db = f[2] - b[2];
                            let denom = dr * dr + dg * dg + db * db + INIT_PROJ_EPS;
                            let num = (guide.r[i] - b[0]) * dr
                                + (guide.g[i] - b[1]) * dg
                                + (guide.b[i] - b[2]) * db;
                            (num / denom).clamp(0.0, 1.0)
                        }
                        (Some(_), None) => 1.0,
                        (None, Some(_)) => 0.0,
                        (None, None) => 0.5,
                    };
                }
            }
        }
    }

    (alpha, fg_count, bg_count, unk_count)
}

fn repin_hard_constraints(alpha: &mut [f64], trimap: &[u8]) {
    for (a, &t) in alpha.iter_mut().zip(trimap.iter()) {
        match t {
            TRIMAP_FOREGROUND => *a = 1.0,
            TRIMAP_BACKGROUND => *a = 0.0,
            _ => *a = a.clamp(0.0, 1.0),
        }
    }
}

fn apply_boundary_refinements(
    width: usize,
    height: usize,
    alpha: &mut [f64],
    trimap: &[u8],
    edge_shift: f64,
    contrast_boost: f64,
    feather_radius: u32,
) {
    if edge_shift != 0.0 || contrast_boost != 0.0 {
        let shift = edge_shift * EDGE_SHIFT_SCALE;
        let gain = 1.0 + contrast_boost * CONTRAST_BOOST_GAIN_SCALE;
        for (a, &t) in alpha.iter_mut().zip(trimap.iter()) {
            if is_unknown(t) {
                let shifted = (*a + shift).clamp(0.0, 1.0);
                *a = if contrast_boost != 0.0 {
                    (0.5 + (shifted - 0.5) * gain).clamp(0.0, 1.0)
                } else {
                    shifted
                };
            }
        }
    }

    if feather_radius > 0 {
        let rad = feather_radius as usize;
        let mut tmp = vec![0.0_f64; alpha.len()];
        // Two separable box passes produce smooth near-Gaussian feathering.
        box_mean_into(width, height, alpha, rad, &mut tmp);
        box_mean_into(width, height, &tmp, rad, alpha);
    }

    repin_hard_constraints(alpha, trimap);
}

/// Extracts a high-precision alpha matte and decontaminated Straight Alpha
/// foreground RGBA8 buffer from an image and trimap using an iterative 3x3 RGB
/// color-covariance Guided Filter.
pub fn extract_guided_alpha_matte(
    width: u32,
    height: u32,
    image_rgba8: &[u8],
    trimap: &[u8],
    config: &AlphaMattingConfig,
) -> Result<AlphaMattingResult, RenderError> {
    let (w, h, n, rgba_len) = validate_dimensions(width, height)?;
    validate_rgba_len(image_rgba8, rgba_len, "image_rgba8")?;
    if trimap.len() != n {
        return Err(RenderError::InvalidRequest(format!(
            "trimap length {} does not match expected {n}",
            trimap.len()
        )));
    }
    config.validate()?;

    let edge_shift = normalize_neg_zero(config.edge_shift);
    let contrast_boost = normalize_neg_zero(config.contrast_boost);
    let decontam_strength = normalize_neg_zero(config.decontaminate_strength);

    // Mask hidden RGB under input alpha == 0 so transparent pixels never leak.
    let guide = GuidePlanes::from_rgba8(w, h, image_rgba8);
    let fg_sats = MaskedColorSats::build(&guide, trimap, TRIMAP_FOREGROUND);
    let bg_sats = MaskedColorSats::build(&guide, trimap, TRIMAP_BACKGROUND);

    let (mut alpha, foreground_pixels, background_pixels, unknown_pixels) =
        initialize_alpha_and_counts(&guide, trimap, &fg_sats, &bg_sats, config.radius as usize);

    if unknown_pixels > 0 {
        let model = ColorGuidedModel::build(
            w,
            h,
            config.radius as usize,
            config.epsilon,
            &guide.r,
            &guide.g,
            &guide.b,
        );
        let mut scratch = GuidedScratch::new(n);
        let mut next_alpha = vec![0.0_f64; n];
        for _ in 0..config.iterations {
            model.filter(&alpha, &mut next_alpha, &mut scratch);
            repin_hard_constraints(&mut next_alpha, trimap);
            alpha.copy_from_slice(&next_alpha);
        }
        apply_boundary_refinements(
            w,
            h,
            &mut alpha,
            trimap,
            edge_shift,
            contrast_boost,
            config.feather_radius,
        );
    }

    let decontam_ladder = radius_ladder((config.radius as usize).max(4), w, h);
    let mut foreground_rgba8 = vec![0_u8; rgba_len];
    let mut alpha_matte = vec![0_u8; n];
    let mut semi_transparent_pixels = 0usize;
    let mut decontaminated_pixels = 0usize;
    let mut unknown_alpha_sum = 0.0_f64;

    for y in 0..h {
        let row_off = y * w;
        for x in 0..w {
            let i = row_off + x;
            let t = trimap[i];
            let a_f = alpha[i].clamp(0.0, 1.0);
            let out_a = match t {
                TRIMAP_BACKGROUND => 0,
                TRIMAP_FOREGROUND => 255,
                _ => quantize_u8(a_f),
            };
            if is_unknown(t) {
                unknown_alpha_sum += out_a as f64 / 255.0;
            }
            alpha_matte[i] = out_a;

            let dst = &mut foreground_rgba8[i * 4..i * 4 + 4];
            let src = &image_rgba8[i * 4..i * 4 + 4];

            if out_a == 0 {
                dst.copy_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            if t == TRIMAP_FOREGROUND || out_a == 255 {
                if src[3] > 0 {
                    dst.copy_from_slice(&[src[0], src[1], src[2], 255]);
                } else {
                    dst.copy_from_slice(&[0, 0, 0, 255]);
                }
                continue;
            }

            semi_transparent_pixels += 1;
            let base_rgb = if src[3] > 0 {
                [src[0], src[1], src[2]]
            } else {
                [0, 0, 0]
            };

            if decontam_strength == 0.0 {
                dst.copy_from_slice(&[base_rgb[0], base_rgb[1], base_rgb[2], out_a]);
                continue;
            }

            let obs = [guide.r[i], guide.g[i], guide.b[i]];
            let f_est = fg_sats
                .estimate_local(x, y, w, h, &decontam_ladder)
                .unwrap_or(obs);
            let b_est = bg_sats.estimate_local(x, y, w, h, &decontam_ladder);

            let out_rgb = if let Some(b) = b_est {
                let alpha_eff = a_f.max(DEFAULT_DECONTAMINATE_ALPHA_MIN);
                let inv_a = 1.0 - a_f;
                let trust = (a_f / DECONTAM_FULL_TRUST_ALPHA).clamp(0.0, 1.0);
                let mut res_rgb = [0_u8; 3];
                for (dst_c, (&obs_c, (&f_c, &b_c))) in res_rgb
                    .iter_mut()
                    .zip(obs.iter().zip(f_est.iter().zip(b.iter())))
                {
                    let raw_f = ((obs_c - inv_a * b_c) / alpha_eff).clamp(0.0, 1.0);
                    let f_clean = raw_f * trust + f_c * (1.0 - trust);
                    let blended = obs_c * (1.0 - decontam_strength) + f_clean * decontam_strength;
                    *dst_c = quantize_u8(blended);
                }
                res_rgb
            } else {
                base_rgb
            };

            if out_rgb != base_rgb {
                decontaminated_pixels += 1;
            }
            dst.copy_from_slice(&[out_rgb[0], out_rgb[1], out_rgb[2], out_a]);
        }
    }

    let mean_unknown_alpha = if unknown_pixels > 0 {
        normalize_neg_zero(unknown_alpha_sum / unknown_pixels as f64)
    } else {
        0.0
    };

    Ok(AlphaMattingResult {
        foreground_rgba8,
        alpha_matte,
        report: AlphaMattingReport {
            width,
            height,
            foreground_pixels,
            background_pixels,
            unknown_pixels,
            semi_transparent_pixels,
            decontaminated_pixels,
            mean_unknown_alpha,
        },
    })
}

/// Composites a Straight Alpha matted foreground RGBA8 image onto a destination
/// background RGBA8 image using premultiplied-over blending in normalized sRGB.
///
/// Hidden RGB values of `alpha == 0` pixels in either input are never read, and
/// any output pixel with `alpha == 0` is normalized to `[0, 0, 0, 0]`.
pub fn composite_matted_foreground_rgba8(
    width: u32,
    height: u32,
    foreground_rgba8: &[u8],
    background_rgba8: &[u8],
) -> Result<Vec<u8>, RenderError> {
    let (_w, _h, _n, rgba_len) = validate_dimensions(width, height)?;
    validate_rgba_len(foreground_rgba8, rgba_len, "foreground_rgba8")?;
    validate_rgba_len(background_rgba8, rgba_len, "background_rgba8")?;

    let mut out = vec![0_u8; rgba_len];
    for ((fg, bg), dst) in foreground_rgba8
        .as_chunks::<4>()
        .0
        .iter()
        .zip(background_rgba8.as_chunks::<4>().0.iter())
        .zip(out.as_chunks_mut::<4>().0.iter_mut())
    {
        let fg_a = fg[3];
        let bg_a = bg[3];
        if fg_a == 0 && bg_a == 0 {
            dst.copy_from_slice(&[0, 0, 0, 0]);
        } else if fg_a == 255 {
            dst.copy_from_slice(&[fg[0], fg[1], fg[2], 255]);
        } else if fg_a == 0 {
            dst.copy_from_slice(&[bg[0], bg[1], bg[2], bg_a]);
        } else if bg_a == 0 {
            dst.copy_from_slice(&[fg[0], fg[1], fg[2], fg_a]);
        } else {
            let fa = fg_a as f64 / 255.0;
            let ba = bg_a as f64 / 255.0;
            let inv_fa = 1.0 - fa;
            let out_a = fa + ba * inv_fa;
            let out_a_u8 = quantize_u8(out_a);
            if out_a_u8 == 0 || out_a <= 0.0 {
                dst.copy_from_slice(&[0, 0, 0, 0]);
            } else {
                let r =
                    ((fg[0] as f64 / 255.0) * fa + (bg[0] as f64 / 255.0) * ba * inv_fa) / out_a;
                let g =
                    ((fg[1] as f64 / 255.0) * fa + (bg[1] as f64 / 255.0) * ba * inv_fa) / out_a;
                let b =
                    ((fg[2] as f64 / 255.0) * fa + (bg[2] as f64 / 255.0) * ba * inv_fa) / out_a;
                dst.copy_from_slice(&[quantize_u8(r), quantize_u8(g), quantize_u8(b), out_a_u8]);
            }
        }
    }

    Ok(out)
}
