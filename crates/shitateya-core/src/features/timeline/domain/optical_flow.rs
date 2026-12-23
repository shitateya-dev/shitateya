//! Pure-domain multi-scale coarse-to-fine optical flow estimation,
//! forward-backward consistency occlusion detection, bidirectional
//! motion-compensated frame interpolation, hard-cut protection, and
//! deterministic retime cadence planning.
//!
//! Zero external I/O or extra crate dependencies. All RGBA inputs are
//! converted to premultiplied representation before analysis so hidden RGB
//! values inside fully transparent pixels (`alpha == 0`) cannot affect motion
//! estimation, occlusion detection, or synthesized intermediate pixels.

use serde::{Deserialize, Serialize};

use super::TimelineError;

/// Maximum supported frame pixel budget (`4096 * 4096`).
pub const MAX_OPTICAL_FLOW_PIXELS: usize = 16_777_216;
/// Maximum number of output samples allowed from [`plan_retime_frames`].
pub const MAX_RETIME_OUTPUT_FRAMES: usize = 1_000_000;
/// Maximum number of Gaussian pyramid levels.
pub const MAX_PYRAMID_LEVELS: usize = 8;
/// Default forward-backward consistency error threshold (in pixels).
pub const DEFAULT_OCCLUSION_THRESHOLD_PX: f64 = 1.5;
/// Default normalized scene-cut detection threshold in `(0.0, 2.0]`.
pub const DEFAULT_SCENE_CUT_THRESHOLD: f64 = 0.42;

const MIN_AUTO_PYRAMID_DIM: usize = 16;
const REC709_KR: f64 = 0.2126;
const REC709_KG: f64 = 0.7152;
const REC709_KB: f64 = 0.0722;
const HISTOGRAM_BINS: usize = 16;
const SNAP_EPS: f64 = 1e-12;

/// Dense 2D displacement field from frame A to frame B in pixel units.
///
/// A pixel at `(x, y)` in frame A corresponds to `(x + dx, y + dy)` in frame B.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OpticalFlowField {
    pub width: u32,
    pub height: u32,
    pub dx: Vec<f32>,
    pub dy: Vec<f32>,
}

impl OpticalFlowField {
    /// Returns `(dx, dy)` at `(x, y)` if inside bounds.
    pub fn displacement_at(&self, x: u32, y: u32) -> Option<(f32, f32)> {
        if x >= self.width || y >= self.height {
            return None;
        }
        let idx = (y as usize)
            .checked_mul(self.width as usize)?
            .checked_add(x as usize)?;
        Some((*self.dx.get(idx)?, *self.dy.get(idx)?))
    }

    /// Computes mean flow magnitude in pixels across all samples.
    pub fn mean_magnitude_px(&self) -> f64 {
        if self.dx.is_empty() {
            return 0.0;
        }
        let sum: f64 = self
            .dx
            .iter()
            .zip(self.dy.iter())
            .map(|(&u, &v)| (u as f64).hypot(v as f64))
            .sum();
        sum / self.dx.len() as f64
    }

    /// Computes maximum flow magnitude in pixels across all samples.
    pub fn max_magnitude_px(&self) -> f64 {
        self.dx
            .iter()
            .zip(self.dy.iter())
            .map(|(&u, &v)| (u as f64).hypot(v as f64))
            .fold(0.0f64, f64::max)
    }
}

/// Configuration for multi-scale optical flow and frame interpolation.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct OpticalFlowConfig {
    /// Number of Gaussian pyramid levels (`0` = automatic up to [`MAX_PYRAMID_LEVELS`]).
    pub pyramid_levels: usize,
    /// Lucas-Kanade window half-radius (`3` produces a `7x7` window).
    pub window_radius: usize,
    /// Iterative warp refinements performed at each pyramid level.
    pub iterations_per_level: usize,
    /// Tikhonov regularization term added to the structure tensor diagonal.
    pub regularization: f64,
    /// Forward-backward consistency error threshold (in pixels) for occlusion.
    pub occlusion_threshold_px: f64,
    /// Normalized scene-cut score threshold triggering hard-cut fallback.
    pub scene_cut_threshold: f64,
    /// Edge-preserving smoothing passes per pyramid level.
    pub smoothing_iterations: usize,
    /// Upper clamp for estimated flow magnitude (in pixels).
    pub max_displacement_px: f64,
}

impl Default for OpticalFlowConfig {
    fn default() -> Self {
        Self {
            pyramid_levels: 0,
            window_radius: 3,
            iterations_per_level: 6,
            regularization: 1e-3,
            occlusion_threshold_px: DEFAULT_OCCLUSION_THRESHOLD_PX,
            scene_cut_threshold: DEFAULT_SCENE_CUT_THRESHOLD,
            smoothing_iterations: 2,
            max_displacement_px: 64.0,
        }
    }
}

impl OpticalFlowConfig {
    /// Validates every parameter bound and finiteness invariant.
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.pyramid_levels > MAX_PYRAMID_LEVELS {
            return Err(TimelineError::InvalidSpec(format!(
                "pyramid_levels must be in 0..={MAX_PYRAMID_LEVELS}, got {}",
                self.pyramid_levels
            )));
        }
        if !(1..=7).contains(&self.window_radius) {
            return Err(TimelineError::InvalidSpec(format!(
                "window_radius must be in 1..=7, got {}",
                self.window_radius
            )));
        }
        if !(1..=20).contains(&self.iterations_per_level) {
            return Err(TimelineError::InvalidSpec(format!(
                "iterations_per_level must be in 1..=20, got {}",
                self.iterations_per_level
            )));
        }
        if !self.regularization.is_finite() || !(1e-6..=1e3).contains(&self.regularization) {
            return Err(TimelineError::InvalidSpec(format!(
                "regularization must be finite and within [1e-6, 1e3], got {}",
                self.regularization
            )));
        }
        if !self.occlusion_threshold_px.is_finite()
            || self.occlusion_threshold_px <= 0.0
            || self.occlusion_threshold_px > 64.0
        {
            return Err(TimelineError::InvalidSpec(format!(
                "occlusion_threshold_px must be finite and within (0.0, 64.0], got {}",
                self.occlusion_threshold_px
            )));
        }
        if !self.scene_cut_threshold.is_finite()
            || self.scene_cut_threshold <= 0.0
            || self.scene_cut_threshold > 2.0
        {
            return Err(TimelineError::InvalidSpec(format!(
                "scene_cut_threshold must be finite and within (0.0, 2.0], got {}",
                self.scene_cut_threshold
            )));
        }
        if self.smoothing_iterations > 5 {
            return Err(TimelineError::InvalidSpec(format!(
                "smoothing_iterations must be in 0..=5, got {}",
                self.smoothing_iterations
            )));
        }
        if !self.max_displacement_px.is_finite()
            || self.max_displacement_px <= 0.0
            || self.max_displacement_px > 512.0
        {
            return Err(TimelineError::InvalidSpec(format!(
                "max_displacement_px must be finite and within (0.0, 512.0], got {}",
                self.max_displacement_px
            )));
        }
        Ok(())
    }
}

/// Summary metrics emitted alongside each interpolated frame.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct FrameInterpolationStats {
    pub width: u32,
    pub height: u32,
    pub t: f64,
    pub scene_cut_detected: bool,
    pub scene_cut_score: f64,
    pub mean_motion_px: f64,
    pub max_motion_px: f64,
    pub occluded_pixels: usize,
    pub pyramid_levels: usize,
}

/// Output frame buffer paired with diagnostic interpolation statistics.
#[derive(Debug, Clone, PartialEq)]
pub struct InterpolatedFrameResult {
    pub rgba: Vec<u8>,
    pub stats: FrameInterpolationStats,
}

/// Deterministic output sample plan for retiming / frame-rate conversion.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct RetimeFrameSample {
    pub output_frame_index: usize,
    pub frame_a_idx: usize,
    pub frame_b_idx: usize,
    pub t: f64,
}

/// Internal premultiplied RGBA image stored in compact `f32` channels (`[ra, ga, ba, a]`).
#[derive(Clone)]
struct PremulImage {
    width: usize,
    height: usize,
    data: Vec<f32>,
}

impl PremulImage {
    fn from_straight_rgba(rgba: &[u8], width: usize, height: usize) -> Self {
        let pixels = width * height;
        let mut data = vec![0.0f32; pixels * 4];
        for i in 0..pixels {
            let b = i * 4;
            let a_u8 = rgba[b + 3];
            if a_u8 == 0 {
                // Hidden RGB inside fully transparent pixels is strictly discarded.
                continue;
            }
            let a = a_u8 as f64 / 255.0;
            data[b] = ((rgba[b] as f64 / 255.0) * a) as f32;
            data[b + 1] = ((rgba[b + 1] as f64 / 255.0) * a) as f32;
            data[b + 2] = ((rgba[b + 2] as f64 / 255.0) * a) as f32;
            data[b + 3] = a as f32;
        }
        Self {
            width,
            height,
            data,
        }
    }

    #[inline]
    fn pixel(&self, x: usize, y: usize) -> [f64; 4] {
        let b = (y * self.width + x) * 4;
        [
            self.data[b] as f64,
            self.data[b + 1] as f64,
            self.data[b + 2] as f64,
            self.data[b + 3] as f64,
        ]
    }

    #[inline]
    fn pixel_clamped(&self, x: isize, y: isize) -> [f64; 4] {
        let cx = x.clamp(0, self.width as isize - 1) as usize;
        let cy = y.clamp(0, self.height as isize - 1) as usize;
        self.pixel(cx, cy)
    }

    /// Catmull-Rom bicubic sampling with local 2x2 min/max anti-ringing clamp.
    /// Preserves sharp texture detail on subpixel warps without halo overshoot.
    fn sample_bicubic_clamped(&self, x: f64, y: f64) -> [f64; 4] {
        let max_x = (self.width - 1) as f64;
        let max_y = (self.height - 1) as f64;
        let cx = x.clamp(0.0, max_x);
        let cy = y.clamp(0.0, max_y);
        let x0 = cx.floor() as isize;
        let y0 = cy.floor() as isize;
        let fx = cx - x0 as f64;
        let fy = cy - y0 as f64;

        let cubic_weights = |t: f64| -> [f64; 4] {
            let t2 = t * t;
            let t3 = t2 * t;
            [
                -0.5 * t + t2 - 0.5 * t3,
                1.0 - 2.5 * t2 + 1.5 * t3,
                0.5 * t + 2.0 * t2 - 1.5 * t3,
                -0.5 * t2 + 0.5 * t3,
            ]
        };

        let wx = cubic_weights(fx);
        let wy = cubic_weights(fy);

        let mut out = [0.0f64; 4];
        for (j, &wj) in wy.iter().enumerate() {
            let sy = y0 + j as isize - 1;
            let mut row = [0.0f64; 4];
            for (i, &wi) in wx.iter().enumerate() {
                let p = self.pixel_clamped(x0 + i as isize - 1, sy);
                for c in 0..4 {
                    row[c] += wi * p[c];
                }
            }
            for c in 0..4 {
                out[c] += wj * row[c];
            }
        }

        // Clamp against the 2x2 neighborhood to eliminate ringing and negative alpha.
        let p00 = self.pixel_clamped(x0, y0);
        let p10 = self.pixel_clamped(x0 + 1, y0);
        let p01 = self.pixel_clamped(x0, y0 + 1);
        let p11 = self.pixel_clamped(x0 + 1, y0 + 1);
        for c in 0..4 {
            let lo = p00[c].min(p10[c]).min(p01[c]).min(p11[c]);
            let hi = p00[c].max(p10[c]).max(p01[c]).max(p11[c]);
            out[c] = out[c].clamp(lo, hi);
        }
        out
    }

    #[inline]
    fn in_bounds(&self, x: f64, y: f64) -> bool {
        let max_x = (self.width - 1) as f64;
        let max_y = (self.height - 1) as f64;
        x >= -0.25 && x <= max_x + 0.25 && y >= -0.25 && y <= max_y + 0.25
    }

    fn sample_bilinear(&self, x: f64, y: f64) -> [f64; 4] {
        let max_x = (self.width - 1) as f64;
        let max_y = (self.height - 1) as f64;
        let cx = x.clamp(0.0, max_x);
        let cy = y.clamp(0.0, max_y);
        let x0 = cx.floor() as usize;
        let y0 = cy.floor() as usize;
        let x1 = (x0 + 1).min(self.width - 1);
        let y1 = (y0 + 1).min(self.height - 1);
        let fx = cx - x0 as f64;
        let fy = cy - y0 as f64;

        let p00 = self.pixel(x0, y0);
        let p10 = self.pixel(x1, y0);
        let p01 = self.pixel(x0, y1);
        let p11 = self.pixel(x1, y1);

        let w00 = (1.0 - fx) * (1.0 - fy);
        let w10 = fx * (1.0 - fy);
        let w01 = (1.0 - fx) * fy;
        let w11 = fx * fy;

        [
            w00 * p00[0] + w10 * p10[0] + w01 * p01[0] + w11 * p11[0],
            w00 * p00[1] + w10 * p10[1] + w01 * p01[1] + w11 * p11[1],
            w00 * p00[2] + w10 * p10[2] + w01 * p01[2] + w11 * p11[2],
            w00 * p00[3] + w10 * p10[3] + w01 * p01[3] + w11 * p11[3],
        ]
    }
}

fn validate_dimensions(width: u32, height: u32) -> Result<(usize, usize, usize), TimelineError> {
    if width == 0 || height == 0 {
        return Err(TimelineError::InvalidSpec(format!(
            "Optical flow frame dimensions must be positive, got {width}x{height}"
        )));
    }
    let w = width as usize;
    let h = height as usize;
    let pixels = w.checked_mul(h).ok_or_else(|| {
        TimelineError::InvalidSpec(format!(
            "Optical flow frame dimensions overflow MAX_OPTICAL_FLOW_PIXELS ({MAX_OPTICAL_FLOW_PIXELS}): {width}x{height}"
        ))
    })?;
    if pixels > MAX_OPTICAL_FLOW_PIXELS {
        return Err(TimelineError::InvalidSpec(format!(
            "Optical flow pixel budget exceeded ({pixels} > MAX_OPTICAL_FLOW_PIXELS={MAX_OPTICAL_FLOW_PIXELS})"
        )));
    }
    Ok((w, h, pixels))
}

fn validate_frames(
    frame_a_rgba: &[u8],
    frame_b_rgba: &[u8],
    width: u32,
    height: u32,
) -> Result<(usize, usize, usize), TimelineError> {
    let (w, h, pixels) = validate_dimensions(width, height)?;
    let expected_len = pixels.checked_mul(4).ok_or_else(|| {
        TimelineError::InvalidSpec(format!(
            "Optical flow RGBA buffer size overflow for {width}x{height}"
        ))
    })?;
    if frame_a_rgba.len() != expected_len || frame_b_rgba.len() != expected_len {
        return Err(TimelineError::InvalidSpec(format!(
            "RGBA buffer length mismatch for {width}x{height}: expected {expected_len}, got {} and {}",
            frame_a_rgba.len(),
            frame_b_rgba.len()
        )));
    }
    Ok((w, h, pixels))
}

fn validate_t(t: f64) -> Result<(), TimelineError> {
    if !t.is_finite() || !(0.0..=1.0).contains(&t) {
        return Err(TimelineError::InvalidSpec(format!(
            "Interpolation parameter t must be finite and within [0.0, 1.0], got {t}"
        )));
    }
    Ok(())
}

fn validate_flow_field(
    flow: &OpticalFlowField,
    width: u32,
    height: u32,
    label: &str,
) -> Result<(), TimelineError> {
    if flow.width != width || flow.height != height {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} dimensions mismatch: expected {width}x{height}, got {}x{}",
            flow.width, flow.height
        )));
    }
    let expected = (width as usize) * (height as usize);
    if flow.dx.len() != expected || flow.dy.len() != expected {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} vector length mismatch: expected {expected}, got dx={} dy={}",
            flow.dx.len(),
            flow.dy.len()
        )));
    }
    for (&u, &v) in flow.dx.iter().zip(flow.dy.iter()) {
        if !u.is_finite() || !v.is_finite() {
            return Err(TimelineError::InvalidSpec(format!(
                "{label} contains non-finite displacement vector ({u}, {v})"
            )));
        }
    }
    Ok(())
}

fn compute_pyramid_level_count(width: usize, height: usize, config: &OpticalFlowConfig) -> usize {
    let mut w = width;
    let mut h = height;
    let mut count = 1usize;
    if config.pyramid_levels == 0 {
        while count < MAX_PYRAMID_LEVELS && w.min(h) >= MIN_AUTO_PYRAMID_DIM {
            w = w.div_ceil(2);
            h = h.div_ceil(2);
            count += 1;
        }
    } else {
        while count < config.pyramid_levels && w.min(h) > 1 {
            w = w.div_ceil(2);
            h = h.div_ceil(2);
            count += 1;
        }
    }
    count
}

fn gaussian_downsample(src: &PremulImage) -> PremulImage {
    let w = src.width;
    let h = src.height;
    let kernel = [1.0f64, 4.0, 6.0, 4.0, 1.0];

    // Separable horizontal blur.
    let mut tmp = vec![0.0f32; w * h * 4];
    for y in 0..h {
        for x in 0..w {
            let mut acc = [0.0f64; 4];
            for (k_idx, &kw) in kernel.iter().enumerate() {
                let px = src.pixel_clamped(x as isize + k_idx as isize - 2, y as isize);
                for c in 0..4 {
                    acc[c] += px[c] * kw;
                }
            }
            let b = (y * w + x) * 4;
            for c in 0..4 {
                tmp[b + c] = (acc[c] / 16.0) as f32;
            }
        }
    }

    // Vertical blur + 2x subsampling.
    let nw = w.div_ceil(2);
    let nh = h.div_ceil(2);
    let mut out = vec![0.0f32; nw * nh * 4];
    for ny in 0..nh {
        let sy = (ny * 2).min(h - 1) as isize;
        for nx in 0..nw {
            let sx = (nx * 2).min(w - 1);
            let mut acc = [0.0f64; 4];
            for (k_idx, &kw) in kernel.iter().enumerate() {
                let cy = (sy + k_idx as isize - 2).clamp(0, h as isize - 1) as usize;
                let b = (cy * w + sx) * 4;
                for c in 0..4 {
                    acc[c] += tmp[b + c] as f64 * kw;
                }
            }
            let ob = (ny * nw + nx) * 4;
            for c in 0..4 {
                out[ob + c] = (acc[c] / 16.0) as f32;
            }
        }
    }
    PremulImage {
        width: nw,
        height: nh,
        data: out,
    }
}

fn build_pyramid(base: PremulImage, levels: usize) -> Vec<PremulImage> {
    let mut pyr = Vec::with_capacity(levels);
    pyr.push(base);
    while pyr.len() < levels {
        let next = gaussian_downsample(pyr.last().expect("pyramid non-empty"));
        pyr.push(next);
    }
    pyr
}

fn sample_flow_bilinear(
    dx: &[f64],
    dy: &[f64],
    width: usize,
    height: usize,
    x: f64,
    y: f64,
) -> (f64, f64) {
    let cx = x.clamp(0.0, (width - 1) as f64);
    let cy = y.clamp(0.0, (height - 1) as f64);
    let x0 = cx.floor() as usize;
    let y0 = cy.floor() as usize;
    let x1 = (x0 + 1).min(width - 1);
    let y1 = (y0 + 1).min(height - 1);
    let fx = cx - x0 as f64;
    let fy = cy - y0 as f64;

    let i00 = y0 * width + x0;
    let i10 = y0 * width + x1;
    let i01 = y1 * width + x0;
    let i11 = y1 * width + x1;

    let w00 = (1.0 - fx) * (1.0 - fy);
    let w10 = fx * (1.0 - fy);
    let w01 = (1.0 - fx) * fy;
    let w11 = fx * fy;

    let u = w00 * dx[i00] + w10 * dx[i10] + w01 * dx[i01] + w11 * dx[i11];
    let v = w00 * dy[i00] + w10 * dy[i10] + w01 * dy[i01] + w11 * dy[i11];
    (u, v)
}

fn sample_flow_f32_bilinear(flow: &OpticalFlowField, x: f64, y: f64) -> (f64, f64) {
    let w = flow.width as usize;
    let h = flow.height as usize;
    let cx = x.clamp(0.0, (w - 1) as f64);
    let cy = y.clamp(0.0, (h - 1) as f64);
    let x0 = cx.floor() as usize;
    let y0 = cy.floor() as usize;
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let fx = cx - x0 as f64;
    let fy = cy - y0 as f64;

    let i00 = y0 * w + x0;
    let i10 = y0 * w + x1;
    let i01 = y1 * w + x0;
    let i11 = y1 * w + x1;

    let w00 = (1.0 - fx) * (1.0 - fy);
    let w10 = fx * (1.0 - fy);
    let w01 = (1.0 - fx) * fy;
    let w11 = fx * fy;

    let u = w00 * flow.dx[i00] as f64
        + w10 * flow.dx[i10] as f64
        + w01 * flow.dx[i01] as f64
        + w11 * flow.dx[i11] as f64;
    let v = w00 * flow.dy[i00] as f64
        + w10 * flow.dy[i10] as f64
        + w01 * flow.dy[i01] as f64
        + w11 * flow.dy[i11] as f64;
    (u, v)
}

fn upsample_flow(
    src_dx: &[f64],
    src_dy: &[f64],
    cw: usize,
    ch: usize,
    fw: usize,
    fh: usize,
    max_disp: f64,
) -> (Vec<f64>, Vec<f64>) {
    let sx = fw as f64 / cw as f64;
    let sy = fh as f64 / ch as f64;
    let mut dst_dx = vec![0.0f64; fw * fh];
    let mut dst_dy = vec![0.0f64; fw * fh];
    for y in 0..fh {
        let cy = (y as f64 + 0.5) / sy - 0.5;
        for x in 0..fw {
            let cx = (x as f64 + 0.5) / sx - 0.5;
            let (u, v) = sample_flow_bilinear(src_dx, src_dy, cw, ch, cx, cy);
            let (cu, cv) = clamp_magnitude(u * sx, v * sy, max_disp);
            let idx = y * fw + x;
            dst_dx[idx] = cu;
            dst_dy[idx] = cv;
        }
    }
    (dst_dx, dst_dy)
}

#[inline]
fn clamp_magnitude(u: f64, v: f64, max_mag: f64) -> (f64, f64) {
    let mag = u.hypot(v);
    if mag > max_mag && mag > 0.0 {
        let s = max_mag / mag;
        (u * s, v * s)
    } else {
        (u, v)
    }
}

fn box_sum_scalar(src: &[f64], width: usize, height: usize, radius: usize) -> Vec<f64> {
    let mut tmp = vec![0.0f64; width * height];
    let mut dst = vec![0.0f64; width * height];
    let r = radius as isize;

    for y in 0..height {
        let row = y * width;
        for x in 0..width {
            let mut sum = 0.0f64;
            for k in -r..=r {
                let cx = (x as isize + k).clamp(0, width as isize - 1) as usize;
                sum += src[row + cx];
            }
            tmp[row + x] = sum;
        }
    }
    for y in 0..height {
        for x in 0..width {
            let mut sum = 0.0f64;
            for k in -r..=r {
                let cy = (y as isize + k).clamp(0, height as isize - 1) as usize;
                sum += tmp[cy * width + x];
            }
            dst[y * width + x] = sum;
        }
    }
    dst
}

fn compute_scharr_gradients(img: &PremulImage) -> (Vec<[f32; 4]>, Vec<[f32; 4]>) {
    let w = img.width;
    let h = img.height;
    let mut gx = vec![[0.0f32; 4]; w * h];
    let mut gy = vec![[0.0f32; 4]; w * h];
    if w < 2 && h < 2 {
        return (gx, gy);
    }
    for y in 0..h {
        let yi = y as isize;
        for x in 0..w {
            let xi = x as isize;
            let tl = img.pixel_clamped(xi - 1, yi - 1);
            let t = img.pixel_clamped(xi, yi - 1);
            let tr = img.pixel_clamped(xi + 1, yi - 1);
            let l = img.pixel_clamped(xi - 1, yi);
            let r = img.pixel_clamped(xi + 1, yi);
            let bl = img.pixel_clamped(xi - 1, yi + 1);
            let b = img.pixel_clamped(xi, yi + 1);
            let br = img.pixel_clamped(xi + 1, yi + 1);
            let idx = y * w + x;
            for c in 0..4 {
                gx[idx][c] = ((-3.0 * tl[c] + 3.0 * tr[c] - 10.0 * l[c] + 10.0 * r[c]
                    - 3.0 * bl[c]
                    + 3.0 * br[c])
                    / 32.0) as f32;
                gy[idx][c] = ((-3.0 * tl[c] - 10.0 * t[c] - 3.0 * tr[c]
                    + 3.0 * bl[c]
                    + 10.0 * b[c]
                    + 3.0 * br[c])
                    / 32.0) as f32;
            }
        }
    }
    (gx, gy)
}

fn initialize_coarse_block_match(
    img_a: &PremulImage,
    img_b: &PremulImage,
    search_radius: isize,
    patch_radius: isize,
    max_disp: f64,
) -> (Vec<f64>, Vec<f64>) {
    let w = img_a.width;
    let h = img_a.height;
    let mut u = vec![0.0f64; w * h];
    let mut v = vec![0.0f64; w * h];
    if w <= 2 || h <= 2 {
        return (u, v);
    }

    for y in 0..h {
        for x in 0..w {
            let mut best_cost = f64::INFINITY;
            let mut best_dx = 0.0f64;
            let mut best_dy = 0.0f64;

            for dy in -search_radius..=search_radius {
                for dx in -search_radius..=search_radius {
                    if (dx as f64).hypot(dy as f64) > max_disp {
                        continue;
                    }
                    let mut cost = 0.0f64;
                    let mut count = 0.0f64;
                    for py in -patch_radius..=patch_radius {
                        let ay = y as isize + py;
                        let by = ay + dy;
                        if ay < 0 || ay >= h as isize || by < 0 || by >= h as isize {
                            continue;
                        }
                        for px in -patch_radius..=patch_radius {
                            let ax = x as isize + px;
                            let bx = ax + dx;
                            if ax < 0 || ax >= w as isize || bx < 0 || bx >= w as isize {
                                continue;
                            }
                            let pa = img_a.pixel(ax as usize, ay as usize);
                            let pb = img_b.pixel(bx as usize, by as usize);
                            for c in 0..4 {
                                let d = pa[c] - pb[c];
                                cost += d * d;
                            }
                            count += 1.0;
                        }
                    }
                    if count == 0.0 {
                        continue;
                    }
                    // Small displacement penalty breaks periodic aliasing ties in favor of shortest motion.
                    let norm_cost =
                        cost / count + 5e-5 * (dx as f64 * dx as f64 + dy as f64 * dy as f64);
                    if norm_cost < best_cost {
                        best_cost = norm_cost;
                        best_dx = dx as f64;
                        best_dy = dy as f64;
                    }
                }
            }
            let idx = y * w + x;
            u[idx] = best_dx;
            v[idx] = best_dy;
        }
    }
    (u, v)
}

fn median_of_slice(vals: &mut [f64]) -> f64 {
    vals.sort_by(|a, b| a.total_cmp(b));
    let mid = vals.len() / 2;
    if vals.len().is_multiple_of(2) {
        0.5 * (vals[mid - 1] + vals[mid])
    } else {
        vals[mid]
    }
}

fn median_filter_3x3(u: &mut [f64], v: &mut [f64], width: usize, height: usize) {
    if width < 3 || height < 3 {
        return;
    }
    let src_u = u.to_vec();
    let src_v = v.to_vec();
    let mut nu = [0.0f64; 9];
    let mut nv = [0.0f64; 9];

    for y in 0..height {
        for x in 0..width {
            let mut k = 0usize;
            for oy in -1isize..=1 {
                let cy = (y as isize + oy).clamp(0, height as isize - 1) as usize;
                for ox in -1isize..=1 {
                    let cx = (x as isize + ox).clamp(0, width as isize - 1) as usize;
                    let idx = cy * width + cx;
                    nu[k] = src_u[idx];
                    nv[k] = src_v[idx];
                    k += 1;
                }
            }
            let idx = y * width + x;
            u[idx] = median_of_slice(&mut nu[..k]);
            v[idx] = median_of_slice(&mut nv[..k]);
        }
    }
}

/// Edge-preserving bilateral flow smoothing using rational Cauchy weights
/// (avoids transcendental `exp` drift across CPU architectures).
fn bilateral_smooth_flow(
    u: &mut [f64],
    v: &mut [f64],
    guide: &PremulImage,
    radius: isize,
    sigma_color_sq: f64,
    sigma_space_sq: f64,
) {
    let w = guide.width;
    let h = guide.height;
    let src_u = u.to_vec();
    let src_v = v.to_vec();
    for y in 0..h {
        for x in 0..w {
            let p0 = guide.pixel(x, y);
            let mut sum_u = 0.0f64;
            let mut sum_v = 0.0f64;
            let mut sum_w = 0.0f64;
            for oy in -radius..=radius {
                let ny = (y as isize + oy).clamp(0, h as isize - 1) as usize;
                for ox in -radius..=radius {
                    let nx = (x as isize + ox).clamp(0, w as isize - 1) as usize;
                    let p1 = guide.pixel(nx, ny);
                    let mut cdist2 = 0.0f64;
                    for c in 0..4 {
                        let d = p0[c] - p1[c];
                        cdist2 += d * d;
                    }
                    let sdist2 = (ox * ox + oy * oy) as f64;
                    let weight = (1.0 / (1.0 + sdist2 / sigma_space_sq))
                        * (1.0 / (1.0 + cdist2 / sigma_color_sq));
                    let nidx = ny * w + nx;
                    sum_u += src_u[nidx] * weight;
                    sum_v += src_v[nidx] * weight;
                    sum_w += weight;
                }
            }
            if sum_w > 0.0 {
                let idx = y * w + x;
                u[idx] = sum_u / sum_w;
                v[idx] = sum_v / sum_w;
            }
        }
    }
}

fn patch_photometric_error(
    img_a: &PremulImage,
    img_b: &PremulImage,
    x: usize,
    y: usize,
    dx: f64,
    dy: f64,
    radius: isize,
) -> f64 {
    let mut err = 0.0f64;
    let mut count = 0.0f64;
    for oy in -radius..=radius {
        let ay = (y as isize + oy).clamp(0, img_a.height as isize - 1) as usize;
        for ox in -radius..=radius {
            let ax = (x as isize + ox).clamp(0, img_a.width as isize - 1) as usize;
            let pa = img_a.pixel(ax, ay);
            let pb = img_b.sample_bilinear(ax as f64 + dx, ay as f64 + dy);
            for c in 0..4 {
                err += (pa[c] - pb[c]).abs();
            }
            count += 1.0;
        }
    }
    err / count.max(1.0)
}

fn refine_flow_level(
    img_a: &PremulImage,
    img_b: &PremulImage,
    u: &mut [f64],
    v: &mut [f64],
    config: &OpticalFlowConfig,
    is_coarsest: bool,
) {
    let w = img_a.width;
    let h = img_a.height;
    let n = w * h;
    if w < 2 && h < 2 {
        return;
    }

    let (ix, iy) = compute_scharr_gradients(img_a);
    let mut gxx_raw = vec![0.0f64; n];
    let mut gyy_raw = vec![0.0f64; n];
    let mut gxy_raw = vec![0.0f64; n];
    for i in 0..n {
        let mut sxx = 0.0f64;
        let mut syy = 0.0f64;
        let mut sxy = 0.0f64;
        for c in 0..4 {
            let gx = ix[i][c] as f64;
            let gy = iy[i][c] as f64;
            sxx += gx * gx;
            syy += gy * gy;
            sxy += gx * gy;
        }
        gxx_raw[i] = sxx;
        gyy_raw[i] = syy;
        gxy_raw[i] = sxy;
    }

    let radius = config.window_radius.min(w.max(h).saturating_sub(1).max(1));
    let gxx = box_sum_scalar(&gxx_raw, w, h, radius);
    let gyy = box_sum_scalar(&gyy_raw, w, h, radius);
    let gxy = box_sum_scalar(&gxy_raw, w, h, radius);
    let win_area = ((2 * radius + 1) * (2 * radius + 1)) as f64;
    let reg = config.regularization * win_area;
    let max_step = if is_coarsest { 3.0 } else { 2.5 };

    let mut bx_raw = vec![0.0f64; n];
    let mut by_raw = vec![0.0f64; n];

    for _iter in 0..config.iterations_per_level {
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                let pa = img_a.pixel(x, y);
                let pb = img_b.sample_bilinear(x as f64 + u[i], y as f64 + v[i]);
                let mut sx = 0.0f64;
                let mut sy = 0.0f64;
                for c in 0..4 {
                    let it = pa[c] - pb[c];
                    sx += ix[i][c] as f64 * it;
                    sy += iy[i][c] as f64 * it;
                }
                bx_raw[i] = sx;
                by_raw[i] = sy;
            }
        }
        let bx = box_sum_scalar(&bx_raw, w, h, radius);
        let by = box_sum_scalar(&by_raw, w, h, radius);

        for i in 0..n {
            // Skip nearly flat regions so bilateral propagation fills them cleanly.
            if gxx[i] + gyy[i] < 1e-6 * win_area {
                continue;
            }
            let a11 = gxx[i] + reg;
            let a22 = gyy[i] + reg;
            let a12 = gxy[i];
            let det = a11 * a22 - a12 * a12;
            if det <= 1e-12 {
                continue;
            }
            let raw_du = (a22 * bx[i] - a12 * by[i]) / det;
            let raw_dv = (-a12 * bx[i] + a11 * by[i]) / det;
            if !raw_du.is_finite() || !raw_dv.is_finite() {
                continue;
            }
            let (du, dv) = clamp_magnitude(raw_du, raw_dv, max_step);
            let (nu, nv) = clamp_magnitude(u[i] + du, v[i] + dv, config.max_displacement_px);
            u[i] = nu;
            v[i] = nv;
        }
    }

    // Reject spurious inherited motion on strongly textured static regions.
    if !is_coarsest && w >= 8 && h >= 8 {
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                if u[i].hypot(v[i]) < 0.75 {
                    continue;
                }
                let err_cur = patch_photometric_error(img_a, img_b, x, y, u[i], v[i], 1);
                let err_zero = patch_photometric_error(img_a, img_b, x, y, 0.0, 0.0, 1);
                if err_zero < err_cur * 0.5 && err_cur > 0.04 {
                    u[i] = 0.0;
                    v[i] = 0.0;
                }
            }
        }
    }

    for pass in 0..config.smoothing_iterations {
        median_filter_3x3(u, v, w, h);
        if pass + 1 < config.smoothing_iterations || config.smoothing_iterations == 1 {
            bilateral_smooth_flow(u, v, img_a, 2, 0.015, 4.0);
        }
    }
}

/// Estimates a dense forward optical flow field from `frame_a_rgba` to `frame_b_rgba`.
pub fn estimate_optical_flow(
    frame_a_rgba: &[u8],
    frame_b_rgba: &[u8],
    width: u32,
    height: u32,
    config: &OpticalFlowConfig,
) -> Result<OpticalFlowField, TimelineError> {
    config.validate()?;
    let (w, h, _pixels) = validate_frames(frame_a_rgba, frame_b_rgba, width, height)?;

    // Fast exact-zero path for identical frames.
    if frame_a_rgba == frame_b_rgba {
        let count = w * h;
        return Ok(OpticalFlowField {
            width,
            height,
            dx: vec![0.0; count],
            dy: vec![0.0; count],
        });
    }

    let img_a = PremulImage::from_straight_rgba(frame_a_rgba, w, h);
    let img_b = PremulImage::from_straight_rgba(frame_b_rgba, w, h);

    // Exact-zero path when premultiplied content is identical (e.g. only hidden RGB differs).
    if img_a.data == img_b.data {
        let count = w * h;
        return Ok(OpticalFlowField {
            width,
            height,
            dx: vec![0.0; count],
            dy: vec![0.0; count],
        });
    }

    let level_count = compute_pyramid_level_count(w, h, config);
    let pyr_a = build_pyramid(img_a, level_count);
    let pyr_b = build_pyramid(img_b, level_count);

    let coarsest_idx = level_count - 1;
    let cw = pyr_a[coarsest_idx].width;
    let ch = pyr_a[coarsest_idx].height;
    let coarse_search = if cw.min(ch) >= 10 { 4 } else { 2 };
    let (mut u, mut v) = initialize_coarse_block_match(
        &pyr_a[coarsest_idx],
        &pyr_b[coarsest_idx],
        coarse_search,
        2,
        config.max_displacement_px,
    );
    refine_flow_level(
        &pyr_a[coarsest_idx],
        &pyr_b[coarsest_idx],
        &mut u,
        &mut v,
        config,
        true,
    );

    for level in (0..coarsest_idx).rev() {
        let prev_w = pyr_a[level + 1].width;
        let prev_h = pyr_a[level + 1].height;
        let curr_w = pyr_a[level].width;
        let curr_h = pyr_a[level].height;
        let (mut up_u, mut up_v) = upsample_flow(
            &u,
            &v,
            prev_w,
            prev_h,
            curr_w,
            curr_h,
            config.max_displacement_px,
        );
        refine_flow_level(
            &pyr_a[level],
            &pyr_b[level],
            &mut up_u,
            &mut up_v,
            config,
            false,
        );
        u = up_u;
        v = up_v;
    }

    let dx: Vec<f32> = u.into_iter().map(|val| val as f32).collect();
    let dy: Vec<f32> = v.into_iter().map(|val| val as f32).collect();
    Ok(OpticalFlowField {
        width,
        height,
        dx,
        dy,
    })
}

/// Computes forward-backward consistency occlusion mask aligned to `flow_ab`.
///
/// Marks pixel `p` as occluded (`true`) when
/// `|flow_ab(p) + flow_ba(p + flow_ab(p))| > threshold_px` or when `p + flow_ab(p)`
/// leaves frame bounds.
pub fn compute_occlusion_mask(
    flow_ab: &OpticalFlowField,
    flow_ba: &OpticalFlowField,
    threshold_px: f64,
) -> Result<Vec<bool>, TimelineError> {
    if !threshold_px.is_finite() || threshold_px <= 0.0 || threshold_px > 64.0 {
        return Err(TimelineError::InvalidSpec(format!(
            "occlusion threshold_px must be finite and within (0.0, 64.0], got {threshold_px}"
        )));
    }
    let (w, h, pixels) = validate_dimensions(flow_ab.width, flow_ab.height)?;
    validate_flow_field(flow_ab, flow_ab.width, flow_ab.height, "flow_ab")?;
    validate_flow_field(flow_ba, flow_ab.width, flow_ab.height, "flow_ba")?;

    let mut mask = vec![false; pixels];
    let max_x = (w - 1) as f64;
    let max_y = (h - 1) as f64;
    for y in 0..h {
        for x in 0..w {
            let idx = y * w + x;
            let u = flow_ab.dx[idx] as f64;
            let v = flow_ab.dy[idx] as f64;
            let tx = x as f64 + u;
            let ty = y as f64 + v;
            if tx < -0.5 || tx > max_x + 0.5 || ty < -0.5 || ty > max_y + 0.5 {
                mask[idx] = true;
                continue;
            }
            let (bx, by) = sample_flow_f32_bilinear(flow_ba, tx, ty);
            let consistency_err = (u + bx).hypot(v + by);
            mask[idx] = consistency_err > threshold_px;
        }
    }
    Ok(mask)
}

/// Computes a normalized scene-cut score combining premultiplied Rec.709 mean
/// luma shift, luma histogram L1 distance, and per-channel RGB histogram L1
/// distance so isoluminant palette flips are detected alongside luminance cuts.
///
/// Returns `0.0` for identical frames or pairs whose pixels are all fully transparent.
pub fn detect_scene_cut_score(
    frame_a_rgba: &[u8],
    frame_b_rgba: &[u8],
    width: u32,
    height: u32,
) -> Result<f64, TimelineError> {
    let (_w, _h, pixels) = validate_frames(frame_a_rgba, frame_b_rgba, width, height)?;

    let mut hist_la = [0.0f64; HISTOGRAM_BINS];
    let mut hist_lb = [0.0f64; HISTOGRAM_BINS];
    let mut hist_ra = [0.0f64; HISTOGRAM_BINS];
    let mut hist_rb = [0.0f64; HISTOGRAM_BINS];
    let mut hist_ga = [0.0f64; HISTOGRAM_BINS];
    let mut hist_gb = [0.0f64; HISTOGRAM_BINS];
    let mut hist_ba = [0.0f64; HISTOGRAM_BINS];
    let mut hist_bb = [0.0f64; HISTOGRAM_BINS];
    let mut luma_sum_a = 0.0f64;
    let mut luma_sum_b = 0.0f64;
    let mut active_a = false;
    let mut active_b = false;

    let to_bin = |v: f64| -> usize {
        ((v * HISTOGRAM_BINS as f64).floor() as usize).min(HISTOGRAM_BINS - 1)
    };

    for i in 0..pixels {
        let base = i * 4;
        let (ra, ga, ba, la) = if frame_a_rgba[base + 3] == 0 {
            (0.0, 0.0, 0.0, 0.0)
        } else {
            active_a = true;
            let a = frame_a_rgba[base + 3] as f64 / 255.0;
            let r = a * frame_a_rgba[base] as f64 / 255.0;
            let g = a * frame_a_rgba[base + 1] as f64 / 255.0;
            let b = a * frame_a_rgba[base + 2] as f64 / 255.0;
            (r, g, b, REC709_KR * r + REC709_KG * g + REC709_KB * b)
        };
        let (rb, gb, bb, lb) = if frame_b_rgba[base + 3] == 0 {
            (0.0, 0.0, 0.0, 0.0)
        } else {
            active_b = true;
            let a = frame_b_rgba[base + 3] as f64 / 255.0;
            let r = a * frame_b_rgba[base] as f64 / 255.0;
            let g = a * frame_b_rgba[base + 1] as f64 / 255.0;
            let b = a * frame_b_rgba[base + 2] as f64 / 255.0;
            (r, g, b, REC709_KR * r + REC709_KG * g + REC709_KB * b)
        };

        luma_sum_a += la;
        luma_sum_b += lb;

        hist_la[to_bin(la)] += 1.0;
        hist_lb[to_bin(lb)] += 1.0;
        hist_ra[to_bin(ra)] += 1.0;
        hist_rb[to_bin(rb)] += 1.0;
        hist_ga[to_bin(ga)] += 1.0;
        hist_gb[to_bin(gb)] += 1.0;
        hist_ba[to_bin(ba)] += 1.0;
        hist_bb[to_bin(bb)] += 1.0;
    }

    if !active_a && !active_b {
        return Ok(0.0);
    }

    let inv_n = 1.0 / pixels as f64;
    let luma_diff = (luma_sum_a - luma_sum_b).abs() * inv_n;
    let mut luma_l1 = 0.0f64;
    let mut r_l1 = 0.0f64;
    let mut g_l1 = 0.0f64;
    let mut b_l1 = 0.0f64;
    for k in 0..HISTOGRAM_BINS {
        luma_l1 += (hist_la[k] - hist_lb[k]).abs() * inv_n;
        r_l1 += (hist_ra[k] - hist_rb[k]).abs() * inv_n;
        g_l1 += (hist_ga[k] - hist_gb[k]).abs() * inv_n;
        b_l1 += (hist_ba[k] - hist_bb[k]).abs() * inv_n;
    }
    let luma_hist_diff = 0.5 * luma_l1;
    let rgb_hist_diff = 0.5 * (r_l1 + g_l1 + b_l1) / 3.0;
    let hist_diff = luma_hist_diff.max(rgb_hist_diff);
    Ok((0.35 * luma_diff + 0.65 * hist_diff).clamp(0.0, 1.0))
}

#[inline]
fn premul_to_straight_rgba(p: [f64; 4]) -> [u8; 4] {
    let a = p[3].clamp(0.0, 1.0);
    let a_u8 = (a * 255.0).round() as u8;
    if a_u8 == 0 || a <= 0.0 {
        return [0, 0, 0, 0];
    }
    let r = ((p[0] / a).clamp(0.0, 1.0) * 255.0).round() as u8;
    let g = ((p[1] / a).clamp(0.0, 1.0) * 255.0).round() as u8;
    let b = ((p[2] / a).clamp(0.0, 1.0) * 255.0).round() as u8;
    [r, g, b, a_u8]
}

fn fill_missing_flow_nearest(
    has_hit: &[bool],
    dx: &mut [f64],
    dy: &mut [f64],
    width: usize,
    height: usize,
) -> Vec<bool> {
    let n = width * height;
    let mut filled = has_hit.to_vec();
    let mut dist = vec![u32::MAX; n];
    for i in 0..n {
        if filled[i] {
            dist[i] = 0;
        }
    }
    // Forward chamfer pass (top-left -> bottom-right).
    for y in 0..height {
        for x in 0..width {
            let idx = y * width + x;
            let mut best_d = dist[idx];
            if best_d == 0 {
                continue;
            }
            let mut best_u = dx[idx];
            let mut best_v = dy[idx];
            if x > 0 {
                let ni = idx - 1;
                if dist[ni] != u32::MAX && dist[ni] + 1 < best_d {
                    best_d = dist[ni] + 1;
                    best_u = dx[ni];
                    best_v = dy[ni];
                }
            }
            if y > 0 {
                let ni = idx - width;
                if dist[ni] != u32::MAX && dist[ni] + 1 < best_d {
                    best_d = dist[ni] + 1;
                    best_u = dx[ni];
                    best_v = dy[ni];
                }
            }
            if best_d < dist[idx] {
                dist[idx] = best_d;
                dx[idx] = best_u;
                dy[idx] = best_v;
                filled[idx] = true;
            }
        }
    }
    // Backward chamfer pass (bottom-right -> top-left).
    for y in (0..height).rev() {
        for x in (0..width).rev() {
            let idx = y * width + x;
            let mut best_d = dist[idx];
            if best_d == 0 {
                continue;
            }
            let mut best_u = dx[idx];
            let mut best_v = dy[idx];
            if x + 1 < width {
                let ni = idx + 1;
                if dist[ni] != u32::MAX && dist[ni] + 1 < best_d {
                    best_d = dist[ni] + 1;
                    best_u = dx[ni];
                    best_v = dy[ni];
                }
            }
            if y + 1 < height {
                let ni = idx + width;
                if dist[ni] != u32::MAX && dist[ni] + 1 < best_d {
                    best_d = dist[ni] + 1;
                    best_u = dx[ni];
                    best_v = dy[ni];
                }
            }
            if best_d < dist[idx] {
                dist[idx] = best_d;
                dx[idx] = best_u;
                dy[idx] = best_v;
                filled[idx] = true;
            }
        }
    }
    filled
}

fn project_mid_flow(
    flow: &OpticalFlowField,
    occ: &[bool],
    img_src: &PremulImage,
    img_dst: &PremulImage,
    scale_t: f64,
) -> (Vec<bool>, Vec<f64>, Vec<f64>, Vec<bool>) {
    let w = flow.width as usize;
    let h = flow.height as usize;
    let n = w * h;
    let mut has_hit = vec![false; n];
    let mut best_err = vec![f64::INFINITY; n];
    let mut best_occ = vec![true; n];
    let mut out_dx = vec![0.0f64; n];
    let mut out_dy = vec![0.0f64; n];

    for y in 0..h {
        for x in 0..w {
            let idx = y * w + x;
            let u = flow.dx[idx] as f64;
            let v = flow.dy[idx] as f64;
            let is_occ = occ[idx];
            // Only project reliable, in-frame matches so border exits cannot poison
            // midpoint coordinates during camera pans or large frame shifts.
            if is_occ || !img_dst.in_bounds(x as f64 + u, y as f64 + v) {
                continue;
            }
            let tx = (x as f64 + scale_t * u).round() as isize;
            let ty = (y as f64 + scale_t * v).round() as isize;
            if tx < 0 || tx >= w as isize || ty < 0 || ty >= h as isize {
                continue;
            }
            let pidx = ty as usize * w + tx as usize;
            let ps = img_src.pixel(x, y);
            let pd = img_dst.sample_bilinear(x as f64 + u, y as f64 + v);
            let err = (ps[0] - pd[0]).abs()
                + (ps[1] - pd[1]).abs()
                + (ps[2] - pd[2]).abs()
                + (ps[3] - pd[3]).abs();

            let better = !has_hit[pidx] || err < best_err[pidx];
            if better {
                has_hit[pidx] = true;
                best_occ[pidx] = false;
                best_err[pidx] = err;
                out_dx[pidx] = u;
                out_dy[pidx] = v;
            }
        }
    }
    // Note: `filled_a`/`filled_b` marks border/disoccluded holes filled from nearest reliable flow.
    // We keep `has_hit` for occlusion preference while returning filled vectors for coordinates.
    let _filled = fill_missing_flow_nearest(&has_hit, &mut out_dx, &mut out_dy, w, h);
    (has_hit, out_dx, out_dy, best_occ)
}

/// Interpolates an intermediate frame at `t in [0.0, 1.0]` using precomputed
/// bidirectional flow fields `flow_ab` (A→B) and `flow_ba` (B→A).
pub fn interpolate_frame_with_flow(
    frame_a_rgba: &[u8],
    frame_b_rgba: &[u8],
    flow_ab: &OpticalFlowField,
    flow_ba: &OpticalFlowField,
    t: f64,
    config: &OpticalFlowConfig,
) -> Result<InterpolatedFrameResult, TimelineError> {
    config.validate()?;
    validate_t(t)?;
    let (w, h, pixels) =
        validate_frames(frame_a_rgba, frame_b_rgba, flow_ab.width, flow_ab.height)?;
    validate_flow_field(flow_ab, flow_ab.width, flow_ab.height, "flow_ab")?;
    validate_flow_field(flow_ba, flow_ab.width, flow_ab.height, "flow_ba")?;

    let pyramid_levels = compute_pyramid_level_count(w, h, config);
    let scene_cut_score =
        detect_scene_cut_score(frame_a_rgba, frame_b_rgba, flow_ab.width, flow_ab.height)?;
    let scene_cut_detected = scene_cut_score >= config.scene_cut_threshold;

    // Priority rule: endpoints (t == 0.0 / 1.0) and hard cuts return exact raw source bytes
    // with zeroed motion/occlusion metrics matching `interpolate_frame`.
    if t == 0.0 || t == 1.0 || scene_cut_detected {
        let chosen = if t == 0.0 {
            frame_a_rgba
        } else if t == 1.0 {
            frame_b_rgba
        } else if t < 0.5 {
            frame_a_rgba
        } else {
            frame_b_rgba
        };
        return Ok(InterpolatedFrameResult {
            rgba: chosen.to_vec(),
            stats: FrameInterpolationStats {
                width: flow_ab.width,
                height: flow_ab.height,
                t,
                scene_cut_detected,
                scene_cut_score,
                mean_motion_px: 0.0,
                max_motion_px: 0.0,
                occluded_pixels: 0,
                pyramid_levels,
            },
        });
    }

    let mean_motion_px = flow_ab.mean_magnitude_px();
    let max_motion_px = flow_ab.max_magnitude_px();

    let occ_ab = compute_occlusion_mask(flow_ab, flow_ba, config.occlusion_threshold_px)?;
    let occ_ba = compute_occlusion_mask(flow_ba, flow_ab, config.occlusion_threshold_px)?;
    let occluded_pixels = occ_ab.iter().filter(|&&b| b).count();

    let img_a = PremulImage::from_straight_rgba(frame_a_rgba, w, h);
    let img_b = PremulImage::from_straight_rgba(frame_b_rgba, w, h);

    let (hit_a, mid_ax, mid_ay, _mid_occ_a) = project_mid_flow(flow_ab, &occ_ab, &img_a, &img_b, t);
    let (hit_b, mid_bx, mid_by, _mid_occ_b) =
        project_mid_flow(flow_ba, &occ_ba, &img_b, &img_a, 1.0 - t);

    let mut out = vec![0u8; pixels * 4];
    for y in 0..h {
        for x in 0..w {
            let idx = y * w + x;
            let xf = x as f64;
            let yf = y as f64;

            let (ua, va) = (mid_ax[idx], mid_ay[idx]);
            let (ub, vb) = (mid_bx[idx], mid_by[idx]);

            let qa_x = xf - t * ua;
            let qa_y = yf - t * va;
            let qb_x = xf - (1.0 - t) * ub;
            let qb_y = yf - (1.0 - t) * vb;
            let in_a = img_a.in_bounds(qa_x, qa_y);
            let in_b = img_b.in_bounds(qb_x, qb_y);

            let sa = img_a.sample_bicubic_clamped(qa_x, qa_y);
            let sb = img_b.sample_bicubic_clamped(qb_x, qb_y);

            let (wa, wb) = if in_a && !in_b {
                (1.0, 0.0)
            } else if !in_a && in_b {
                (0.0, 1.0)
            } else if hit_a[idx] && !hit_b[idx] {
                (1.0, 0.0)
            } else if hit_b[idx] && !hit_a[idx] {
                (0.0, 1.0)
            } else {
                (1.0 - t, t)
            };

            let blended = [
                wa * sa[0] + wb * sb[0],
                wa * sa[1] + wb * sb[1],
                wa * sa[2] + wb * sb[2],
                wa * sa[3] + wb * sb[3],
            ];
            let rgba = premul_to_straight_rgba(blended);
            let b = idx * 4;
            out[b..b + 4].copy_from_slice(&rgba);
        }
    }

    Ok(InterpolatedFrameResult {
        rgba: out,
        stats: FrameInterpolationStats {
            width: flow_ab.width,
            height: flow_ab.height,
            t,
            scene_cut_detected: false,
            scene_cut_score,
            mean_motion_px,
            max_motion_px,
            occluded_pixels,
            pyramid_levels,
        },
    })
}

/// Estimates bidirectional optical flow and synthesizes an intermediate frame at `t in [0.0, 1.0]`.
pub fn interpolate_frame(
    frame_a_rgba: &[u8],
    frame_b_rgba: &[u8],
    width: u32,
    height: u32,
    t: f64,
    config: &OpticalFlowConfig,
) -> Result<InterpolatedFrameResult, TimelineError> {
    config.validate()?;
    validate_t(t)?;
    let (w, h, _pixels) = validate_frames(frame_a_rgba, frame_b_rgba, width, height)?;

    let pyramid_levels = compute_pyramid_level_count(w, h, config);
    let scene_cut_score = detect_scene_cut_score(frame_a_rgba, frame_b_rgba, width, height)?;
    let scene_cut_detected = scene_cut_score >= config.scene_cut_threshold;

    // Fast path for exact endpoints and hard cuts avoids unnecessary bidirectional flow cost.
    if t == 0.0 || t == 1.0 || scene_cut_detected {
        let chosen = if t == 0.0 {
            frame_a_rgba
        } else if t == 1.0 {
            frame_b_rgba
        } else if t < 0.5 {
            frame_a_rgba
        } else {
            frame_b_rgba
        };
        return Ok(InterpolatedFrameResult {
            rgba: chosen.to_vec(),
            stats: FrameInterpolationStats {
                width,
                height,
                t,
                scene_cut_detected,
                scene_cut_score,
                mean_motion_px: 0.0,
                max_motion_px: 0.0,
                occluded_pixels: 0,
                pyramid_levels,
            },
        });
    }

    let flow_ab = estimate_optical_flow(frame_a_rgba, frame_b_rgba, width, height, config)?;
    let flow_ba = estimate_optical_flow(frame_b_rgba, frame_a_rgba, width, height, config)?;
    interpolate_frame_with_flow(frame_a_rgba, frame_b_rgba, &flow_ab, &flow_ba, t, config)
}

/// Deterministically plans frame pairs and interpolation fractions for retiming
/// and frame-rate conversion (e.g. 2x/4x slow-motion, 24fps → 60fps).
pub fn plan_retime_frames(
    input_frame_count: usize,
    input_fps: f64,
    output_fps: f64,
    speed_factor: f64,
) -> Result<Vec<RetimeFrameSample>, TimelineError> {
    if input_frame_count == 0 {
        return Err(TimelineError::InvalidSpec(
            "input_frame_count must be at least 1".to_string(),
        ));
    }
    if !input_fps.is_finite() || input_fps <= 0.0 {
        return Err(TimelineError::InvalidSpec(format!(
            "input_fps must be finite and positive, got {input_fps}"
        )));
    }
    if !output_fps.is_finite() || output_fps <= 0.0 {
        return Err(TimelineError::InvalidSpec(format!(
            "output_fps must be finite and positive, got {output_fps}"
        )));
    }
    if !speed_factor.is_finite() || speed_factor <= 0.0 {
        return Err(TimelineError::InvalidSpec(format!(
            "speed_factor must be finite and positive, got {speed_factor}"
        )));
    }

    let denom = input_fps * speed_factor;
    if !denom.is_finite() || denom <= 0.0 {
        return Err(TimelineError::InvalidSpec(
            "input_fps * speed_factor must be finite and positive".to_string(),
        ));
    }
    let raw_count = (input_frame_count as f64) * (output_fps / denom);
    if !raw_count.is_finite() || raw_count <= 0.0 {
        return Err(TimelineError::InvalidSpec(
            "computed retime output frame count is invalid".to_string(),
        ));
    }
    let rounded_count = raw_count.round().max(1.0);
    if rounded_count > MAX_RETIME_OUTPUT_FRAMES as f64 {
        return Err(TimelineError::InvalidSpec(format!(
            "retime output frame count exceeds MAX_RETIME_OUTPUT_FRAMES ({MAX_RETIME_OUTPUT_FRAMES}): {rounded_count}"
        )));
    }

    let out_count = rounded_count as usize;
    let max_idx = input_frame_count - 1;
    let max_pos = max_idx as f64;
    let step = denom / output_fps;
    if !step.is_finite() || step <= 0.0 {
        return Err(TimelineError::InvalidSpec(format!(
            "computed retime step is invalid (input_fps={input_fps}, output_fps={output_fps}, speed_factor={speed_factor})"
        )));
    }

    let mut samples = Vec::with_capacity(out_count);
    for i in 0..out_count {
        let raw_pos = i as f64 * step;
        if !raw_pos.is_finite() {
            return Err(TimelineError::InvalidSpec(format!(
                "computed retime source position is non-finite at output frame {i}"
            )));
        }
        let src_pos = raw_pos.clamp(0.0, max_pos);
        let mut frame_a_idx = src_pos.floor() as usize;
        let raw_t = src_pos - frame_a_idx as f64;

        let (frame_b_idx, t) = if frame_a_idx >= max_idx {
            frame_a_idx = max_idx;
            (max_idx, 0.0)
        } else if raw_t <= SNAP_EPS {
            (frame_a_idx, 0.0)
        } else if 1.0 - raw_t <= SNAP_EPS {
            frame_a_idx = (frame_a_idx + 1).min(max_idx);
            (frame_a_idx, 0.0)
        } else {
            (frame_a_idx + 1, raw_t)
        };

        samples.push(RetimeFrameSample {
            output_frame_index: i,
            frame_a_idx,
            frame_b_idx,
            t,
        });
    }
    Ok(samples)
}
