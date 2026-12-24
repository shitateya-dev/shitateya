//! Pure-Rust, MIT-only, deterministic photo restoration engine:
//! - Rec.709 Y/Cb/Cr-separated Summed-Area Table (SAT) accelerated Non-Local Means (NLM)
//!   spatial denoising with independent luma and chroma strength controls.
//! - Dark Channel Prior (DCP) dehazing with colored atmospheric-light estimation,
//!   edge-preserving guided-filter transmission refinement, and `t_min` black-crush guard.
//! - Midtone-weighted edge-preserving clarity (positive detail boost / negative soft focus).
//! - Thresholded, halo-suppressed luminance unsharp masking that avoids amplifying flat noise.
//! - Strict Straight Alpha isolation: `alpha == 0` pixels never bleed into neighbors and
//!   all alpha values (plus hidden RGB of fully transparent pixels) are preserved bit-exact.
//! - Transcendental-free rational approximations and sequential `f64` arithmetic for
//!   deterministic bit-identical outputs across macOS arm64 and Ubuntu x86_64.

use serde::{Deserialize, Serialize};

use crate::features::render::domain::RenderError;

/// Maximum allowed image pixel budget (`4096 * 4096 = 16,777,216` px).
pub const MAX_PHOTO_RESTORATION_PIXELS: usize = 16 * 1024 * 1024;
/// Minimum allowed NLM patch half-size (`3x3` patch).
pub const MIN_NLM_PATCH_RADIUS: u32 = 1;
/// Maximum allowed NLM patch half-size (`7x7` patch).
pub const MAX_NLM_PATCH_RADIUS: u32 = 3;
/// Minimum allowed NLM search window half-size.
pub const MIN_NLM_SEARCH_RADIUS: u32 = 2;
/// Maximum allowed NLM search window half-size.
pub const MAX_NLM_SEARCH_RADIUS: u32 = 10;
/// Maximum allowed unsharp mask sharpening amount.
pub const MAX_SHARPEN_AMOUNT: f32 = 2.0;
/// Minimum allowed unsharp mask Gaussian radius (sigma in pixels).
pub const MIN_SHARPEN_RADIUS: f32 = 0.5;
/// Maximum allowed unsharp mask Gaussian radius (sigma in pixels).
pub const MAX_SHARPEN_RADIUS: f32 = 5.0;
/// Maximum allowed unsharp mask luminance threshold (`0.0..=0.25`).
pub const MAX_SHARPEN_THRESHOLD: f32 = 0.25;
/// Lower bound on refined dehaze transmission map to prevent black crush.
pub const DEFAULT_DEHAZE_T_MIN: f64 = 0.15;

// Rec.709 Y/Cb/Cr constants.
const KR: f64 = 0.2126;
const KG: f64 = 0.7152;
const KB: f64 = 0.0722;
const CB_SCALE: f64 = 2.0 * (1.0 - KB); // 1.8556
const CR_SCALE: f64 = 2.0 * (1.0 - KR); // 1.5748

const DEHAZE_DARK_RADIUS: usize = 5;
const DEHAZE_GUIDE_RADIUS: usize = 6;
const DEHAZE_GUIDE_EPS: f64 = 0.002;
const DEHAZE_OMEGA_MAX: f64 = 0.95;

const CLARITY_GUIDE_RADIUS: usize = 6;
const CLARITY_GUIDE_EPS: f64 = 0.04;
const CLARITY_GAIN_SCALE: f64 = 0.95;

const SHARPEN_HALO_OVERSHOOT_RATIO: f64 = 0.03;
const WEIGHT_EPS: f64 = 1e-12;

/// Configuration for Rec.709 Y/Cb/Cr-separated SAT-accelerated NLM denoising.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct NlmDenoiseConfig {
    /// Luminance (Y) denoising strength (`0.0..=1.0`).
    pub luma_strength: f32,
    /// Chrominance (Cb, Cr) denoising strength (`0.0..=1.0`).
    pub chroma_strength: f32,
    /// Half-width of similarity comparison patch (`1..=3`).
    pub patch_radius: u32,
    /// Half-width of local non-local search window (`2..=10`).
    pub search_radius: u32,
}

impl Default for NlmDenoiseConfig {
    fn default() -> Self {
        Self {
            luma_strength: 0.35,
            chroma_strength: 0.55,
            patch_radius: 2,
            search_radius: 6,
        }
    }
}

impl NlmDenoiseConfig {
    /// Validates all NLM configuration parameters strictly.
    pub fn validate(&self) -> Result<(), RenderError> {
        if !self.luma_strength.is_finite() || !(0.0..=1.0).contains(&self.luma_strength) {
            return Err(RenderError::InvalidRequest(format!(
                "NLM luma_strength must be finite and in [0.0, 1.0] (got {})",
                self.luma_strength
            )));
        }
        if !self.chroma_strength.is_finite() || !(0.0..=1.0).contains(&self.chroma_strength) {
            return Err(RenderError::InvalidRequest(format!(
                "NLM chroma_strength must be finite and in [0.0, 1.0] (got {})",
                self.chroma_strength
            )));
        }
        if !(MIN_NLM_PATCH_RADIUS..=MAX_NLM_PATCH_RADIUS).contains(&self.patch_radius) {
            return Err(RenderError::InvalidRequest(format!(
                "NLM patch_radius must be in [{MIN_NLM_PATCH_RADIUS}, {MAX_NLM_PATCH_RADIUS}] (got {})",
                self.patch_radius
            )));
        }
        if !(MIN_NLM_SEARCH_RADIUS..=MAX_NLM_SEARCH_RADIUS).contains(&self.search_radius) {
            return Err(RenderError::InvalidRequest(format!(
                "NLM search_radius must be in [{MIN_NLM_SEARCH_RADIUS}, {MAX_NLM_SEARCH_RADIUS}] (got {})",
                self.search_radius
            )));
        }
        Ok(())
    }
}

/// Configuration for halo-suppressed sharpening, midtone clarity, and dehazing.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct PhotoDetailConfig {
    /// Thresholded luminance unsharp mask amount (`0.0..=2.0`).
    pub sharpen_amount: f32,
    /// Gaussian blur radius (sigma) in pixels for unsharp masking (`0.5..=5.0`).
    pub sharpen_radius: f32,
    /// Minimum local luminance difference before sharpening activates (`0.0..=0.25`).
    pub sharpen_threshold: f32,
    /// Edge-preserving midtone local contrast (`-1.0..=1.0`; negative softens midtones).
    pub clarity: f32,
    /// Dark Channel Prior atmospheric haze removal strength (`0.0..=1.0`).
    pub dehaze: f32,
}

impl Default for PhotoDetailConfig {
    fn default() -> Self {
        Self {
            sharpen_amount: 0.0,
            sharpen_radius: 1.2,
            sharpen_threshold: 0.02,
            clarity: 0.0,
            dehaze: 0.0,
        }
    }
}

impl PhotoDetailConfig {
    /// Validates all detail enhancement parameters strictly.
    pub fn validate(&self) -> Result<(), RenderError> {
        if !self.sharpen_amount.is_finite()
            || !(0.0..=MAX_SHARPEN_AMOUNT).contains(&self.sharpen_amount)
        {
            return Err(RenderError::InvalidRequest(format!(
                "Photo detail sharpen_amount must be finite and in [0.0, {MAX_SHARPEN_AMOUNT}] (got {})",
                self.sharpen_amount
            )));
        }
        if !self.sharpen_radius.is_finite()
            || !(MIN_SHARPEN_RADIUS..=MAX_SHARPEN_RADIUS).contains(&self.sharpen_radius)
        {
            return Err(RenderError::InvalidRequest(format!(
                "Photo detail sharpen_radius must be finite and in [{MIN_SHARPEN_RADIUS}, {MAX_SHARPEN_RADIUS}] (got {})",
                self.sharpen_radius
            )));
        }
        if !self.sharpen_threshold.is_finite()
            || !(0.0..=MAX_SHARPEN_THRESHOLD).contains(&self.sharpen_threshold)
        {
            return Err(RenderError::InvalidRequest(format!(
                "Photo detail sharpen_threshold must be finite and in [0.0, {MAX_SHARPEN_THRESHOLD}] (got {})",
                self.sharpen_threshold
            )));
        }
        if !self.clarity.is_finite() || !(-1.0..=1.0).contains(&self.clarity) {
            return Err(RenderError::InvalidRequest(format!(
                "Photo detail clarity must be finite and in [-1.0, 1.0] (got {})",
                self.clarity
            )));
        }
        if !self.dehaze.is_finite() || !(0.0..=1.0).contains(&self.dehaze) {
            return Err(RenderError::InvalidRequest(format!(
                "Photo detail dehaze must be finite and in [0.0, 1.0] (got {})",
                self.dehaze
            )));
        }
        Ok(())
    }
}

/// Combined configuration for [`restore_photo_rgba`].
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
pub struct PhotoRestorationConfig {
    pub denoise: NlmDenoiseConfig,
    pub detail: PhotoDetailConfig,
}

impl PhotoRestorationConfig {
    /// Validates both denoising and detail enhancement parameters.
    pub fn validate(&self) -> Result<(), RenderError> {
        self.denoise.validate()?;
        self.detail.validate()?;
        Ok(())
    }
}

/// Observable execution and image-quality statistics from [`restore_photo_rgba`].
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct PhotoRestorationStats {
    pub width: u32,
    pub height: u32,
    /// Number of pixels with `alpha > 0`.
    pub active_pixels: u64,
    /// Normalized reduction of high-frequency luminance residual after NLM (`0.0..=1.0`).
    pub luma_noise_reduction_score: f64,
    /// Normalized reduction of high-frequency Cb/Cr residual after NLM (`0.0..=1.0`).
    pub chroma_noise_reduction_score: f64,
    /// Estimated colored atmospheric light `[R, G, B]` in normalized `[0.0, 1.0]` space.
    /// `[0.0, 0.0, 0.0]` when dehaze is inactive or there are no active pixels.
    pub estimated_atmospheric_light: [f64; 3],
    /// Mean refined transmission across active pixels (`(0.0, 1.0]`; `1.0` when dehaze is inactive).
    pub mean_transmission: f64,
    /// Mean absolute per-channel RGB delta across active pixels in `0.0..=255.0` scale.
    pub mean_abs_delta_rgb: f64,
}

/// Output RGBA8 image and statistics from [`restore_photo_rgba`].
#[derive(Debug, Clone, PartialEq)]
pub struct PhotoRestorationResult {
    pub rgba8: Vec<u8>,
    pub stats: PhotoRestorationStats,
}

#[derive(Debug, Clone, Copy)]
struct DehazeReport {
    atmospheric_light: [f64; 3],
    mean_transmission: f64,
}

impl DehazeReport {
    fn inactive() -> Self {
        Self {
            atmospheric_light: [0.0, 0.0, 0.0],
            mean_transmission: 1.0,
        }
    }
}

#[inline]
fn normalize_signed_zero(v: f64) -> f64 {
    if v == 0.0 {
        0.0
    } else {
        v
    }
}

/// Monotonically decreasing rational approximation to `exp(-x)` for `x >= 0.0`.
/// Uses `(1 + x / 64)^(-64)` via six squarings so it contains zero transcendental calls
/// and yields bit-identical results across macOS arm64 and Ubuntu x86_64.
#[inline]
fn rational_exp_neg(x: f64) -> f64 {
    if x.is_nan() || x <= 0.0 {
        return 1.0;
    }
    if !x.is_finite() || x >= 32.0 {
        return 0.0;
    }
    let mut t = 1.0 + x * (1.0 / 64.0);
    t *= t;
    t *= t;
    t *= t;
    t *= t;
    t *= t;
    t *= t;
    1.0 / t
}

#[inline]
fn rgb_to_ycbcr(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let y = KR * r + KG * g + KB * b;
    let cb = (b - y) / CB_SCALE;
    let cr = (r - y) / CR_SCALE;
    (y, cb, cr)
}

#[inline]
fn ycbcr_to_rgb(y: f64, cb: f64, cr: f64) -> (f64, f64, f64) {
    let r = y + CR_SCALE * cr;
    let b = y + CB_SCALE * cb;
    let g = (y - KR * r - KB * b) / KG;
    (r.clamp(0.0, 1.0), g.clamp(0.0, 1.0), b.clamp(0.0, 1.0))
}

#[inline]
fn unit_to_u8(v: f64) -> u8 {
    if !v.is_finite() {
        0
    } else {
        (v.clamp(0.0, 1.0) * 255.0).round() as u8
    }
}

fn validate_rgba_dimensions(
    rgba8: &[u8],
    width: u32,
    height: u32,
) -> Result<(usize, usize), RenderError> {
    if width == 0 || height == 0 {
        return Err(RenderError::InvalidRequest(format!(
            "Photo restoration dimensions must be positive (got {width}x{height})"
        )));
    }
    let w = width as usize;
    let h = height as usize;
    let pixel_count = w.checked_mul(h).ok_or_else(|| {
        RenderError::InvalidRequest(format!(
            "Photo restoration dimensions overflow pixel count ({width}x{height})"
        ))
    })?;
    if pixel_count > MAX_PHOTO_RESTORATION_PIXELS {
        return Err(RenderError::InvalidRequest(format!(
            "Photo restoration pixel count {pixel_count} exceeds budget {MAX_PHOTO_RESTORATION_PIXELS}"
        )));
    }
    let expected_len = pixel_count.checked_mul(4).ok_or_else(|| {
        RenderError::InvalidRequest(format!(
            "Photo restoration byte size overflows ({width}x{height}x4)"
        ))
    })?;
    if rgba8.len() != expected_len {
        return Err(RenderError::InvalidRequest(format!(
            "Photo restoration RGBA buffer length {} does not match expected {expected_len} for {width}x{height}",
            rgba8.len()
        )));
    }
    Ok((w, h))
}

struct DoubleSat {
    stride: usize,
    data: Vec<f64>,
}

impl DoubleSat {
    fn new(width: usize, height: usize) -> Self {
        let stride = width + 1;
        Self {
            stride,
            data: vec![0.0; stride * (height + 1)],
        }
    }

    fn rebuild_from_slice(&mut self, width: usize, height: usize, values: &[f64]) {
        let stride = self.stride;
        for x in 0..=width {
            self.data[x] = 0.0;
        }
        for y in 0..height {
            let mut row_sum = 0.0;
            let src_row = y * width;
            let dst_prev = y * stride;
            let dst_curr = (y + 1) * stride;
            self.data[dst_curr] = 0.0;
            for x in 0..width {
                row_sum += values[src_row + x];
                self.data[dst_curr + x + 1] = self.data[dst_prev + x + 1] + row_sum;
            }
        }
    }

    #[inline]
    fn rect_sum_signed(&self, x0: usize, y0: usize, x1: usize, y1: usize) -> f64 {
        let s = self.stride;
        let ex = x1 + 1;
        let ey = y1 + 1;
        self.data[ey * s + ex] + self.data[y0 * s + x0]
            - self.data[y0 * s + ex]
            - self.data[ey * s + x0]
    }

    #[inline]
    fn rect_sum_nonneg(&self, x0: usize, y0: usize, x1: usize, y1: usize) -> f64 {
        let sum = self.rect_sum_signed(x0, y0, x1, y1);
        if sum > 0.0 {
            sum
        } else {
            0.0
        }
    }
}

struct NlmPlanes<'a> {
    width: usize,
    height: usize,
    y_buf: &'a [f64],
    cb_buf: &'a [f64],
    cr_buf: &'a [f64],
    alpha_w: &'a [f64],
}

struct NlmScratch {
    diff_buf: Vec<f64>,
    mask_buf: Vec<f64>,
    sat_diff: DoubleSat,
    sat_mask: DoubleSat,
}

impl NlmScratch {
    fn new(width: usize, height: usize) -> Self {
        let n = width * height;
        Self {
            diff_buf: vec![0.0; n],
            mask_buf: vec![0.0; n],
            sat_diff: DoubleSat::new(width, height),
            sat_mask: DoubleSat::new(width, height),
        }
    }
}

/// Computes the shifted squared-difference SATs for offset `(dx, dy)` where `dy > 0 || (dy == 0 && dx > 0)`.
/// For every pixel `p = (x, y)` whose shifted partner `q = (x + dx, y + dy)` is in-bounds and both are
/// non-transparent (`alpha > 0`), records alpha-weighted squared patch distance and weight mask.
fn fill_shifted_sats(
    planes: &NlmPlanes<'_>,
    dx: i32,
    dy: i32,
    include_chroma: bool,
    scratch: &mut NlmScratch,
) {
    let width = planes.width;
    let height = planes.height;
    scratch.diff_buf.fill(0.0);
    scratch.mask_buf.fill(0.0);

    let w_i = width as i32;
    let h_i = height as i32;
    let x_start = (-dx).max(0);
    let x_end = (w_i - 1 - dx).min(w_i - 1);
    let y_start = (-dy).max(0);
    let y_end = (h_i - 1 - dy).min(h_i - 1);

    if x_start <= x_end && y_start <= y_end {
        for yi in y_start..=y_end {
            let y = yi as usize;
            let qy = (yi + dy) as usize;
            let row_p = y * width;
            let row_q = qy * width;
            for xi in x_start..=x_end {
                let x = xi as usize;
                let qx = (xi + dx) as usize;
                let p = row_p + x;
                let q = row_q + qx;
                let wp = planes.alpha_w[p];
                let wq = planes.alpha_w[q];
                if wp == 0.0 || wq == 0.0 {
                    continue;
                }
                let m = wp * wq;
                let dyv = planes.y_buf[p] - planes.y_buf[q];
                let d2 = if include_chroma {
                    let dcb = planes.cb_buf[p] - planes.cb_buf[q];
                    let dcr = planes.cr_buf[p] - planes.cr_buf[q];
                    // Luminance-guided chroma similarity protects both luminance edges
                    // and isoluminant chromatic boundaries without letting chroma noise
                    // break identical-color patches apart.
                    0.75 * dyv * dyv + 0.35 * (dcb * dcb + dcr * dcr)
                } else {
                    dyv * dyv
                };
                scratch.diff_buf[p] = d2 * m;
                scratch.mask_buf[p] = m;
            }
        }
    }

    scratch
        .sat_diff
        .rebuild_from_slice(width, height, &scratch.diff_buf);
    scratch
        .sat_mask
        .rebuild_from_slice(width, height, &scratch.mask_buf);
}

fn run_nlm_pass(
    planes: &NlmPlanes<'_>,
    patch_radius: usize,
    search_radius: usize,
    h_param: f64,
    include_chroma: bool,
) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let width = planes.width;
    let height = planes.height;
    let n = width * height;
    let inv_h2 = 1.0 / (h_param * h_param);
    let mut sum_w = vec![0.0; n];
    let mut max_w = vec![0.0; n];
    let mut acc_y = if include_chroma {
        Vec::new()
    } else {
        vec![0.0; n]
    };
    let mut acc_cb = if include_chroma {
        vec![0.0; n]
    } else {
        Vec::new()
    };
    let mut acc_cr = if include_chroma {
        vec![0.0; n]
    } else {
        Vec::new()
    };

    let mut scratch = NlmScratch::new(width, height);

    let sr = search_radius as i32;
    let pr = patch_radius;
    let w_i = width as i32;
    let h_i = height as i32;

    // Visit half the search offsets and update both (p, q) symmetrically to cut SAT work in half.
    for dy in 0..=sr {
        let dx_start = if dy == 0 { 1 } else { -sr };
        for dx in dx_start..=sr {
            fill_shifted_sats(planes, dx, dy, include_chroma, &mut scratch);

            let x_start = (-dx).max(0);
            let x_end = (w_i - 1 - dx).min(w_i - 1);
            let y_start = (-dy).max(0);
            let y_end = (h_i - 1 - dy).min(h_i - 1);
            if x_start > x_end || y_start > y_end {
                continue;
            }

            let xs = x_start as usize;
            let xe = x_end as usize;
            let ys = y_start as usize;
            let ye = y_end as usize;

            for yi in y_start..=y_end {
                let y = yi as usize;
                let qy = (yi + dy) as usize;
                let row_p = y * width;
                let row_q = qy * width;
                let ry0 = y.saturating_sub(pr).max(ys);
                let ry1 = (y + pr).min(ye);

                for xi in x_start..=x_end {
                    let x = xi as usize;
                    let qx = (xi + dx) as usize;
                    let p = row_p + x;
                    let q = row_q + qx;
                    let wp = planes.alpha_w[p];
                    let wq = planes.alpha_w[q];
                    if wp == 0.0 || wq == 0.0 {
                        continue;
                    }

                    let rx0 = x.saturating_sub(pr).max(xs);
                    let rx1 = (x + pr).min(xe);
                    let sum_m = scratch.sat_mask.rect_sum_nonneg(rx0, ry0, rx1, ry1);
                    if sum_m <= WEIGHT_EPS {
                        continue;
                    }
                    let mse = scratch.sat_diff.rect_sum_nonneg(rx0, ry0, rx1, ry1) / sum_m;
                    let weight = rational_exp_neg(mse * inv_h2);
                    if weight <= WEIGHT_EPS {
                        continue;
                    }

                    let w_pq = weight * wq;
                    let w_qp = weight * wp;
                    sum_w[p] += w_pq;
                    sum_w[q] += w_qp;
                    if weight > max_w[p] {
                        max_w[p] = weight;
                    }
                    if weight > max_w[q] {
                        max_w[q] = weight;
                    }

                    if include_chroma {
                        acc_cb[p] += w_pq * planes.cb_buf[q];
                        acc_cr[p] += w_pq * planes.cr_buf[q];
                        acc_cb[q] += w_qp * planes.cb_buf[p];
                        acc_cr[q] += w_qp * planes.cr_buf[p];
                    } else {
                        acc_y[p] += w_pq * planes.y_buf[q];
                        acc_y[q] += w_qp * planes.y_buf[p];
                    }
                }
            }
        }
    }

    if include_chroma {
        let mut out_cb = planes.cb_buf.to_vec();
        let mut out_cr = planes.cr_buf.to_vec();
        for i in 0..n {
            if planes.alpha_w[i] == 0.0 {
                continue;
            }
            let w_self = if max_w[i] > WEIGHT_EPS {
                max_w[i] * planes.alpha_w[i]
            } else {
                planes.alpha_w[i]
            };
            let denom = sum_w[i] + w_self;
            if denom > WEIGHT_EPS {
                out_cb[i] = (acc_cb[i] + w_self * planes.cb_buf[i]) / denom;
                out_cr[i] = (acc_cr[i] + w_self * planes.cr_buf[i]) / denom;
            }
        }
        (planes.y_buf.to_vec(), out_cb, out_cr)
    } else {
        let mut out_y = planes.y_buf.to_vec();
        for i in 0..n {
            if planes.alpha_w[i] == 0.0 {
                continue;
            }
            let w_self = if max_w[i] > WEIGHT_EPS {
                max_w[i] * planes.alpha_w[i]
            } else {
                planes.alpha_w[i]
            };
            let denom = sum_w[i] + w_self;
            if denom > WEIGHT_EPS {
                out_y[i] = ((acc_y[i] + w_self * planes.y_buf[i]) / denom).clamp(0.0, 1.0);
            }
        }
        (out_y, planes.cb_buf.to_vec(), planes.cr_buf.to_vec())
    }
}

/// Applies Rec.709 Y/Cb/Cr-separated SAT-accelerated Non-Local Means spatial denoising.
///
/// Validates dimensions, pixel budget, buffer length, and config bounds even when both
/// `luma_strength` and `chroma_strength` are `0.0`. When both strengths are `0.0`, returns
/// a bit-exact copy of `rgba8`. All `alpha == 0` pixels are completely isolated and left
/// untouched; output alpha is preserved bit-exact for every pixel.
pub fn denoise_image_nlm(
    rgba8: &[u8],
    width: u32,
    height: u32,
    config: &NlmDenoiseConfig,
) -> Result<Vec<u8>, RenderError> {
    config.validate()?;
    let (w, h) = validate_rgba_dimensions(rgba8, width, height)?;

    if config.luma_strength == 0.0 && config.chroma_strength == 0.0 {
        return Ok(rgba8.to_vec());
    }

    let n = w * h;
    let mut y_buf = vec![0.0; n];
    let mut cb_buf = vec![0.0; n];
    let mut cr_buf = vec![0.0; n];
    let mut alpha_w = vec![0.0; n];
    let mut has_active = false;

    for i in 0..n {
        let base = i * 4;
        let a = rgba8[base + 3];
        if a == 0 {
            continue;
        }
        has_active = true;
        alpha_w[i] = f64::from(a) / 255.0;
        let (y, cb, cr) = rgb_to_ycbcr(
            f64::from(rgba8[base]) / 255.0,
            f64::from(rgba8[base + 1]) / 255.0,
            f64::from(rgba8[base + 2]) / 255.0,
        );
        y_buf[i] = y;
        cb_buf[i] = cb;
        cr_buf[i] = cr;
    }

    if !has_active {
        return Ok(rgba8.to_vec());
    }

    let pr = config.patch_radius as usize;
    let sr = config.search_radius as usize;

    let out_y = if config.luma_strength > 0.0 {
        let h_luma = 0.02 + 0.14 * f64::from(config.luma_strength);
        let planes = NlmPlanes {
            width: w,
            height: h,
            y_buf: &y_buf,
            cb_buf: &cb_buf,
            cr_buf: &cr_buf,
            alpha_w: &alpha_w,
        };
        let (dy, _, _) = run_nlm_pass(&planes, pr, sr, h_luma, false);
        dy
    } else {
        y_buf.clone()
    };

    let (out_cb, out_cr) = if config.chroma_strength > 0.0 {
        let h_chroma = 0.04 + 0.24 * f64::from(config.chroma_strength);
        let planes = NlmPlanes {
            width: w,
            height: h,
            y_buf: &out_y,
            cb_buf: &cb_buf,
            cr_buf: &cr_buf,
            alpha_w: &alpha_w,
        };
        let (_, dcb, dcr) = run_nlm_pass(&planes, pr, sr, h_chroma, true);
        (dcb, dcr)
    } else {
        (cb_buf, cr_buf)
    };

    let chroma_only = config.luma_strength == 0.0 && config.chroma_strength > 0.0;
    let mut out = rgba8.to_vec();
    for i in 0..n {
        if alpha_w[i] == 0.0 {
            continue;
        }
        let base = i * 4;
        let (r, g, b) = ycbcr_to_rgb(out_y[i], out_cb[i], out_cr[i]);
        let (r_u8, g_u8, b_u8) = if chroma_only {
            // Preserve original Rec.709 luminance Y through 8-bit RGB quantization by solving G
            // (largest weight) and trying ±1 on B (smallest weight) to minimize |Y_out - Y_in|.
            let y_target_255 = out_y[i] * 255.0;
            let r_q = unit_to_u8(r);
            let b_q = unit_to_u8(b);
            let mut best = (r_q, unit_to_u8(g), b_q);
            let mut best_err = f64::INFINITY;
            for db in [0_i32, -1, 1, -2, 2] {
                let b_cand_i = i32::from(b_q) + db;
                if !(0..=255).contains(&b_cand_i) {
                    continue;
                }
                let b_cand = b_cand_i as u8;
                let g_comp = (y_target_255 - KR * f64::from(r_q) - KB * f64::from(b_cand)) / KG;
                if !g_comp.is_finite() {
                    continue;
                }
                let g_cand = g_comp.round().clamp(0.0, 255.0) as u8;
                let y_cand = KR * f64::from(r_q) + KG * f64::from(g_cand) + KB * f64::from(b_cand);
                let err = (y_cand - y_target_255).abs();
                if err < best_err {
                    best_err = err;
                    best = (r_q, g_cand, b_cand);
                }
                if best_err <= 0.02 {
                    break;
                }
            }
            best
        } else {
            (unit_to_u8(r), unit_to_u8(g), unit_to_u8(b))
        };
        out[base] = r_u8;
        out[base + 1] = g_u8;
        out[base + 2] = b_u8;
    }

    Ok(out)
}

/// Computes an alpha-isolated box mean using a Summed-Area Table.
/// Pixels with `mask[i] == 0.0` contribute zero weight to neighboring averages.
fn alpha_box_mean(
    width: usize,
    height: usize,
    values: &[f64],
    mask: &[f64],
    radius: usize,
) -> Vec<f64> {
    let n = width * height;
    let mut weighted = vec![0.0; n];
    for i in 0..n {
        weighted[i] = values[i] * mask[i];
    }
    let mut sat_v = DoubleSat::new(width, height);
    let mut sat_m = DoubleSat::new(width, height);
    sat_v.rebuild_from_slice(width, height, &weighted);
    sat_m.rebuild_from_slice(width, height, mask);

    let mut out = vec![0.0; n];
    for y in 0..height {
        let y0 = y.saturating_sub(radius);
        let y1 = (y + radius).min(height - 1);
        let row = y * width;
        for x in 0..width {
            let idx = row + x;
            if mask[idx] == 0.0 {
                continue;
            }
            let x0 = x.saturating_sub(radius);
            let x1 = (x + radius).min(width - 1);
            let msum = sat_m.rect_sum_nonneg(x0, y0, x1, y1);
            if msum > WEIGHT_EPS {
                out[idx] = sat_v.rect_sum_signed(x0, y0, x1, y1) / msum;
            } else {
                out[idx] = values[idx];
            }
        }
    }
    out
}

/// Alpha-isolated edge-preserving Guided Filter (He et al., 2010).
fn guided_filter_gray(
    width: usize,
    height: usize,
    guide: &[f64],
    input: &[f64],
    mask: &[f64],
    radius: usize,
    eps: f64,
) -> Vec<f64> {
    let n = width * height;
    let mean_g = alpha_box_mean(width, height, guide, mask, radius);
    let mean_p = alpha_box_mean(width, height, input, mask, radius);

    let mut gg = vec![0.0; n];
    let mut gp = vec![0.0; n];
    for i in 0..n {
        if mask[i] > 0.0 {
            gg[i] = guide[i] * guide[i];
            gp[i] = guide[i] * input[i];
        }
    }
    let mean_gg = alpha_box_mean(width, height, &gg, mask, radius);
    let mean_gp = alpha_box_mean(width, height, &gp, mask, radius);

    let mut a = vec![0.0; n];
    let mut b = vec![0.0; n];
    for i in 0..n {
        if mask[i] == 0.0 {
            continue;
        }
        let var_g = (mean_gg[i] - mean_g[i] * mean_g[i]).max(0.0);
        let cov_gp = mean_gp[i] - mean_g[i] * mean_p[i];
        let ai = cov_gp / (var_g + eps);
        a[i] = ai;
        b[i] = mean_p[i] - ai * mean_g[i];
    }

    let mean_a = alpha_box_mean(width, height, &a, mask, radius);
    let mean_b = alpha_box_mean(width, height, &b, mask, radius);

    let mut out = vec![0.0; n];
    for i in 0..n {
        if mask[i] > 0.0 {
            out[i] = mean_a[i] * guide[i] + mean_b[i];
        }
    }
    out
}

/// Alpha-isolated separable 2D minimum filter.
fn alpha_min_filter(
    width: usize,
    height: usize,
    values: &[f64],
    mask: &[f64],
    radius: usize,
) -> Vec<f64> {
    let n = width * height;
    let mut horiz = vec![f64::INFINITY; n];
    for y in 0..height {
        let row = y * width;
        for x in 0..width {
            let x0 = x.saturating_sub(radius);
            let x1 = (x + radius).min(width - 1);
            let mut m = f64::INFINITY;
            for kx in x0..=x1 {
                let idx = row + kx;
                if mask[idx] > 0.0 && values[idx] < m {
                    m = values[idx];
                }
            }
            horiz[row + x] = m;
        }
    }

    let mut out = vec![0.0; n];
    for y in 0..height {
        let y0 = y.saturating_sub(radius);
        let y1 = (y + radius).min(height - 1);
        let row = y * width;
        for x in 0..width {
            let idx = row + x;
            if mask[idx] == 0.0 {
                continue;
            }
            let mut m = f64::INFINITY;
            for ky in y0..=y1 {
                let hv = horiz[ky * width + x];
                if hv < m {
                    m = hv;
                }
            }
            out[idx] = if m.is_finite() { m } else { values[idx] };
        }
    }
    out
}

fn apply_dehaze_in_place(
    width: usize,
    height: usize,
    rgb: &mut [[f64; 3]],
    mask: &[f64],
    strength: f64,
) -> DehazeReport {
    let n = width * height;
    let mut min_chan = vec![0.0; n];
    let mut luma = vec![0.0; n];
    let mut active_indices = Vec::new();
    for i in 0..n {
        if mask[i] == 0.0 {
            continue;
        }
        let [r, g, b] = rgb[i];
        min_chan[i] = r.min(g).min(b);
        luma[i] = KR * r + KG * g + KB * b;
        active_indices.push(i);
    }

    if active_indices.is_empty() {
        return DehazeReport::inactive();
    }

    let dark = alpha_min_filter(width, height, &min_chan, mask, DEHAZE_DARK_RADIUS);

    // Deterministic selection of top 0.1% dark-channel pixels to estimate colored atmospheric light A.
    let mut candidates = active_indices.clone();
    candidates.sort_by(|&a, &b| dark[b].total_cmp(&dark[a]).then_with(|| a.cmp(&b)));
    let top_k = (candidates.len() / 1000).max(1).min(candidates.len());

    // Average the top dark-channel candidates with high brightness to avoid single-pixel spikes
    // while capturing non-pure-white atmospheric light tints accurately.
    let mut a_sum = [0.0_f64; 3];
    for &idx in &candidates[..top_k] {
        a_sum[0] += rgb[idx][0];
        a_sum[1] += rgb[idx][1];
        a_sum[2] += rgb[idx][2];
    }
    let inv_k = 1.0 / (top_k as f64);
    let atm = [a_sum[0] * inv_k, a_sum[1] * inv_k, a_sum[2] * inv_k];
    if atm[0].max(atm[1]).max(atm[2]) <= 1e-4 {
        return DehazeReport {
            atmospheric_light: atm,
            mean_transmission: 1.0,
        };
    }
    let atm_safe = [atm[0].max(1e-4), atm[1].max(1e-4), atm[2].max(1e-4)];

    let mut norm_min = vec![0.0; n];
    for &i in &active_indices {
        let [r, g, b] = rgb[i];
        norm_min[i] = (r / atm_safe[0])
            .min(g / atm_safe[1])
            .min(b / atm_safe[2])
            .clamp(0.0, 2.0);
    }
    let norm_dark = alpha_min_filter(width, height, &norm_min, mask, DEHAZE_DARK_RADIUS);

    let omega = DEHAZE_OMEGA_MAX * strength;
    let mut t_raw = vec![0.0; n];
    for &i in &active_indices {
        t_raw[i] = (1.0 - omega * norm_dark[i]).clamp(0.0, 1.0);
    }

    let t_refined = guided_filter_gray(
        width,
        height,
        &luma,
        &t_raw,
        mask,
        DEHAZE_GUIDE_RADIUS,
        DEHAZE_GUIDE_EPS,
    );

    let mut t_sum = 0.0;
    for &i in &active_indices {
        let t = t_refined[i].clamp(DEFAULT_DEHAZE_T_MIN, 1.0);
        t_sum += t;
        for c in 0..3 {
            let recovered = (rgb[i][c] - atm[c]) / t + atm[c];
            rgb[i][c] = recovered.clamp(0.0, 1.0);
        }
    }

    DehazeReport {
        atmospheric_light: [
            normalize_signed_zero(atm[0]),
            normalize_signed_zero(atm[1]),
            normalize_signed_zero(atm[2]),
        ],
        mean_transmission: normalize_signed_zero(t_sum / (active_indices.len() as f64)),
    }
}

fn apply_clarity_in_place(
    width: usize,
    height: usize,
    rgb: &mut [[f64; 3]],
    mask: &[f64],
    clarity: f64,
) {
    let n = width * height;
    let mut luma = vec![0.0; n];
    for i in 0..n {
        if mask[i] > 0.0 {
            let [r, g, b] = rgb[i];
            luma[i] = KR * r + KG * g + KB * b;
        }
    }

    let base = guided_filter_gray(
        width,
        height,
        &luma,
        &luma,
        mask,
        CLARITY_GUIDE_RADIUS,
        CLARITY_GUIDE_EPS,
    );

    for i in 0..n {
        if mask[i] == 0.0 {
            continue;
        }
        let y = luma[i];
        // Strictly symmetric midtone bell peaking at Y = 0.5 and tapering to 0 at shadows/highlights.
        let midtone_w = (4.0 * y * (1.0 - y)).clamp(0.0, 1.0);
        let detail = y - base[i];
        let soft_detail = detail / (1.0 + 2.0 * detail.abs());
        let delta_y = CLARITY_GAIN_SCALE * clarity * midtone_w * soft_detail;
        let y_target = (y + delta_y).clamp(0.0, 1.0);
        let shift = y_target - y;
        rgb[i][0] = (rgb[i][0] + shift).clamp(0.0, 1.0);
        rgb[i][1] = (rgb[i][1] + shift).clamp(0.0, 1.0);
        rgb[i][2] = (rgb[i][2] + shift).clamp(0.0, 1.0);
    }
}

/// Alpha-isolated separable Gaussian blur for luminance using transcendental-free weights.
fn alpha_gaussian_blur_luma(
    width: usize,
    height: usize,
    luma: &[f64],
    mask: &[f64],
    sigma: f64,
) -> Vec<f64> {
    let n = width * height;
    let radius = ((sigma * 3.0).ceil() as usize).clamp(1, 15);
    let inv_two_sigma2 = 1.0 / (2.0 * sigma * sigma);
    let mut kernel = Vec::with_capacity(radius + 1);
    for d in 0..=radius {
        let df = d as f64;
        kernel.push(rational_exp_neg(df * df * inv_two_sigma2));
    }

    let mut horiz_v = vec![0.0; n];
    let mut horiz_w = vec![0.0; n];
    for y in 0..height {
        let row = y * width;
        for x in 0..width {
            let x0 = x.saturating_sub(radius);
            let x1 = (x + radius).min(width - 1);
            let mut sv = 0.0;
            let mut sw = 0.0;
            for kx in x0..=x1 {
                let idx = row + kx;
                if mask[idx] == 0.0 {
                    continue;
                }
                let dist = kx.abs_diff(x);
                let w = kernel[dist] * mask[idx];
                sv += luma[idx] * w;
                sw += w;
            }
            horiz_v[row + x] = sv;
            horiz_w[row + x] = sw;
        }
    }

    let mut out = vec![0.0; n];
    for y in 0..height {
        let y0 = y.saturating_sub(radius);
        let y1 = (y + radius).min(height - 1);
        let row = y * width;
        for x in 0..width {
            let idx = row + x;
            if mask[idx] == 0.0 {
                continue;
            }
            let mut sv = 0.0;
            let mut sw = 0.0;
            for ky in y0..=y1 {
                let kidx = ky * width + x;
                let h_w = horiz_w[kidx];
                if h_w == 0.0 {
                    continue;
                }
                let dist = ky.abs_diff(y);
                let kw = kernel[dist];
                sv += horiz_v[kidx] * kw;
                sw += h_w * kw;
            }
            out[idx] = if sw > WEIGHT_EPS { sv / sw } else { luma[idx] };
        }
    }
    out
}

fn apply_sharpen_in_place(
    width: usize,
    height: usize,
    rgb: &mut [[f64; 3]],
    mask: &[f64],
    amount: f64,
    radius: f64,
    threshold: f64,
) {
    let n = width * height;
    let mut luma = vec![0.0; n];
    for i in 0..n {
        if mask[i] > 0.0 {
            let [r, g, b] = rgb[i];
            luma[i] = KR * r + KG * g + KB * b;
        }
    }

    let blurred = alpha_gaussian_blur_luma(width, height, &luma, mask, radius);

    for y in 0..height {
        let y0 = y.saturating_sub(1);
        let y1 = (y + 1).min(height - 1);
        let row = y * width;
        for x in 0..width {
            let idx = row + x;
            if mask[idx] == 0.0 {
                continue;
            }
            let yc = luma[idx];
            let diff = yc - blurred[idx];
            let abs_d = diff.abs();
            if abs_d <= threshold {
                continue;
            }
            let excess = abs_d - threshold;
            let cored = if diff > 0.0 { excess } else { -excess };

            // Local 3x3 active min/max bounds suppress bright/dark edge halos.
            let x0 = x.saturating_sub(1);
            let x1 = (x + 1).min(width - 1);
            let mut y_min = yc;
            let mut y_max = yc;
            for ky in y0..=y1 {
                let krow = ky * width;
                for kx in x0..=x1 {
                    let kidx = krow + kx;
                    if mask[kidx] == 0.0 {
                        continue;
                    }
                    let lv = luma[kidx];
                    if lv < y_min {
                        y_min = lv;
                    }
                    if lv > y_max {
                        y_max = lv;
                    }
                }
            }
            let allowance = (y_max - y_min) * SHARPEN_HALO_OVERSHOOT_RATIO;
            let lo = (y_min - allowance).max(0.0);
            let hi = (y_max + allowance).min(1.0);
            let y_target = (yc + amount * cored).clamp(lo, hi);
            let shift = y_target - yc;
            rgb[idx][0] = (rgb[idx][0] + shift).clamp(0.0, 1.0);
            rgb[idx][1] = (rgb[idx][1] + shift).clamp(0.0, 1.0);
            rgb[idx][2] = (rgb[idx][2] + shift).clamp(0.0, 1.0);
        }
    }
}

fn enhance_photo_detail_inner(
    rgba8: &[u8],
    w: usize,
    h: usize,
    config: &PhotoDetailConfig,
) -> (Vec<u8>, DehazeReport) {
    if config.sharpen_amount == 0.0 && config.clarity == 0.0 && config.dehaze == 0.0 {
        return (rgba8.to_vec(), DehazeReport::inactive());
    }

    let n = w * h;
    let mut rgb = vec![[0.0_f64; 3]; n];
    let mut mask = vec![0.0_f64; n];
    let mut has_active = false;
    for i in 0..n {
        let base = i * 4;
        if rgba8[base + 3] == 0 {
            continue;
        }
        has_active = true;
        mask[i] = 1.0;
        rgb[i] = [
            f64::from(rgba8[base]) / 255.0,
            f64::from(rgba8[base + 1]) / 255.0,
            f64::from(rgba8[base + 2]) / 255.0,
        ];
    }

    if !has_active {
        return (rgba8.to_vec(), DehazeReport::inactive());
    }

    // Internal order: dehaze -> clarity -> thresholded halo-suppressed sharpening.
    let dehaze_report = if config.dehaze > 0.0 {
        apply_dehaze_in_place(w, h, &mut rgb, &mask, f64::from(config.dehaze))
    } else {
        DehazeReport::inactive()
    };

    if config.clarity != 0.0 {
        apply_clarity_in_place(w, h, &mut rgb, &mask, f64::from(config.clarity));
    }

    if config.sharpen_amount > 0.0 {
        apply_sharpen_in_place(
            w,
            h,
            &mut rgb,
            &mask,
            f64::from(config.sharpen_amount),
            f64::from(config.sharpen_radius),
            f64::from(config.sharpen_threshold),
        );
    }

    let mut out = rgba8.to_vec();
    for i in 0..n {
        if mask[i] == 0.0 {
            continue;
        }
        let base = i * 4;
        out[base] = unit_to_u8(rgb[i][0]);
        out[base + 1] = unit_to_u8(rgb[i][1]);
        out[base + 2] = unit_to_u8(rgb[i][2]);
    }

    (out, dehaze_report)
}

/// Applies dehaze -> clarity -> thresholded halo-suppressed unsharp masking to straight-alpha RGBA8.
///
/// Validates dimensions, pixel budget, buffer length, and config bounds even when all
/// detail strengths are `0.0`. When all strengths are `0.0`, returns a bit-exact copy.
pub fn enhance_photo_detail(
    rgba8: &[u8],
    width: u32,
    height: u32,
    config: &PhotoDetailConfig,
) -> Result<Vec<u8>, RenderError> {
    config.validate()?;
    let (w, h) = validate_rgba_dimensions(rgba8, width, height)?;
    let (out, _) = enhance_photo_detail_inner(rgba8, w, h, config);
    Ok(out)
}

/// Measures mean squared high-frequency local Laplacian energy over active (`alpha > 0`) pixels.
fn measure_hf_ycbcr_energy(rgba8: &[u8], width: usize, height: usize) -> (f64, f64) {
    if width < 2 || height < 2 {
        return (0.0, 0.0);
    }
    let mut sum_y = 0.0;
    let mut sum_c = 0.0;
    let mut count = 0_u64;

    for y in 0..height {
        for x in 0..width {
            let idx = y * width + x;
            let base = idx * 4;
            if rgba8[base + 3] == 0 {
                continue;
            }
            let (yc, cbc, crc) = rgb_to_ycbcr(
                f64::from(rgba8[base]) / 255.0,
                f64::from(rgba8[base + 1]) / 255.0,
                f64::from(rgba8[base + 2]) / 255.0,
            );
            let mut ny = 0.0;
            let mut ncb = 0.0;
            let mut ncr = 0.0;
            let mut nc = 0_u32;
            let neighbors = [
                (x.wrapping_sub(1), y, x > 0),
                (x + 1, y, x + 1 < width),
                (x, y.wrapping_sub(1), y > 0),
                (x, y + 1, y + 1 < height),
            ];
            for (nx, nyi, in_bounds) in neighbors {
                if !in_bounds {
                    continue;
                }
                let nbase = (nyi * width + nx) * 4;
                if rgba8[nbase + 3] == 0 {
                    continue;
                }
                let (yn, cbn, crn) = rgb_to_ycbcr(
                    f64::from(rgba8[nbase]) / 255.0,
                    f64::from(rgba8[nbase + 1]) / 255.0,
                    f64::from(rgba8[nbase + 2]) / 255.0,
                );
                ny += yn;
                ncb += cbn;
                ncr += crn;
                nc += 1;
            }
            if nc == 0 {
                continue;
            }
            let inv = 1.0 / f64::from(nc);
            let dy = yc - ny * inv;
            let dcb = cbc - ncb * inv;
            let dcr = crc - ncr * inv;
            sum_y += dy * dy;
            sum_c += dcb * dcb + dcr * dcr;
            count += 1;
        }
    }

    if count == 0 {
        (0.0, 0.0)
    } else {
        let inv = 1.0 / (count as f64);
        (sum_y * inv, sum_c * inv)
    }
}

/// Executes the full restoration pipeline: NLM denoise -> dehaze -> clarity -> edge sharpening.
///
/// The returned `rgba8` is guaranteed bit-identical to invoking [`denoise_image_nlm`] followed by
/// [`enhance_photo_detail`]. All validation runs strictly even when every strength is `0.0`.
pub fn restore_photo_rgba(
    rgba8: &[u8],
    width: u32,
    height: u32,
    config: &PhotoRestorationConfig,
) -> Result<PhotoRestorationResult, RenderError> {
    config.validate()?;
    let (w, h) = validate_rgba_dimensions(rgba8, width, height)?;

    let denoised = denoise_image_nlm(rgba8, width, height, &config.denoise)?;
    let (restored, dehaze_report) = enhance_photo_detail_inner(&denoised, w, h, &config.detail);

    let n = w * h;
    let mut active_pixels = 0_u64;
    let mut abs_delta_sum = 0.0_f64;
    for i in 0..n {
        let base = i * 4;
        if rgba8[base + 3] == 0 {
            continue;
        }
        active_pixels += 1;
        let dr = (i32::from(restored[base]) - i32::from(rgba8[base])).unsigned_abs();
        let dg = (i32::from(restored[base + 1]) - i32::from(rgba8[base + 1])).unsigned_abs();
        let db = (i32::from(restored[base + 2]) - i32::from(rgba8[base + 2])).unsigned_abs();
        abs_delta_sum += f64::from(dr + dg + db) / 3.0;
    }

    let (luma_score, chroma_score) = if active_pixels > 0
        && (config.denoise.luma_strength > 0.0 || config.denoise.chroma_strength > 0.0)
    {
        let (ey_in, ec_in) = measure_hf_ycbcr_energy(rgba8, w, h);
        let (ey_out, ec_out) = measure_hf_ycbcr_energy(&denoised, w, h);
        let ly = if config.denoise.luma_strength > 0.0 && ey_in > WEIGHT_EPS {
            ((ey_in - ey_out) / ey_in).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let lc = if config.denoise.chroma_strength > 0.0 && ec_in > WEIGHT_EPS {
            ((ec_in - ec_out) / ec_in).clamp(0.0, 1.0)
        } else {
            0.0
        };
        (ly, lc)
    } else {
        (0.0, 0.0)
    };

    let mean_abs_delta_rgb = if active_pixels > 0 {
        abs_delta_sum / (active_pixels as f64)
    } else {
        0.0
    };

    let (estimated_atmospheric_light, mean_transmission) = if active_pixels > 0 {
        (
            dehaze_report.atmospheric_light,
            dehaze_report.mean_transmission,
        )
    } else {
        ([0.0, 0.0, 0.0], 1.0)
    };

    Ok(PhotoRestorationResult {
        rgba8: restored,
        stats: PhotoRestorationStats {
            width,
            height,
            active_pixels,
            luma_noise_reduction_score: normalize_signed_zero(luma_score),
            chroma_noise_reduction_score: normalize_signed_zero(chroma_score),
            estimated_atmospheric_light,
            mean_transmission: normalize_signed_zero(mean_transmission),
            mean_abs_delta_rgb: normalize_signed_zero(mean_abs_delta_rgb),
        },
    })
}
