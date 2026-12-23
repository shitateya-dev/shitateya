//! Pure-Rust Photoshop-grade Content-Aware Fill / object removal engine.
//!
//! Combines:
//! - Strict exclusion masking (Photoshop sampling-exclusion equivalent) isolated across
//!   candidate pool validation, isophote gradient computation, SSD matching, color
//!   adaptation, and boundary seam feathering.
//! - Structure-first Criminisi exemplar patch synthesis (`P(p) = C(p) * (D(p) + floor)`)
//!   with straight-edge and repeating-texture preservation.
//! - Variance-attenuated RGB-only local color adaptation for smooth gradients and
//!   alpha-aware edge-preserving seam feathering.
//! - Fully sequential, transcendental-free, quantized deterministic execution across
//!   macOS arm64 and Ubuntu x86_64.

use std::collections::VecDeque;

use serde::{Deserialize, Serialize};

use crate::features::render::domain::RenderError;

/// Minimum allowed exemplar patch radius (`5x5` patch).
pub const MIN_PATCH_RADIUS: u32 = 2;
/// Maximum allowed exemplar patch radius (`31x31` patch).
pub const MAX_PATCH_RADIUS: u32 = 15;
/// Minimum allowed local search radius around a fill-front pixel.
pub const MIN_SEARCH_RADIUS: u32 = 8;
/// Maximum allowed local search radius around a fill-front pixel.
pub const MAX_SEARCH_RADIUS: u32 = 256;
/// Maximum allowed interior seam feather width in pixels.
pub const MAX_FEATHER_PX: u32 = 8;
/// Maximum allowed image pixel budget (`4096 * 4096 = 16,777,216` px).
pub const MAX_CONTENT_AWARE_FILL_PIXELS: usize = 16 * 1024 * 1024;
/// Valid candidate count threshold above which deterministic coarse-to-fine search is used.
pub const COARSE_TO_FINE_CANDIDATE_THRESHOLD: usize = 12_000;

const DATA_TERM_FLOOR: f64 = 0.01;
const ALPHA_SSD_WEIGHT: f64 = 0.5;
const DISTANCE_PENALTY_WEIGHT: f64 = 0.002;
const COLOR_ADAPT_MAX_SHIFT: f64 = 0.35;
const COLOR_ADAPT_SIGMA_VAR: f64 = 0.15;
const COARSE_TOP_K: usize = 16;
const PRIORITY_QUANT_SCALE: f64 = 1e5;
const COST_QUANT_SCALE: f64 = 1e6;
const INVALIDATE_MARGIN_PX: i32 = 2;
const FEATHER_COLOR_SIGMA: f64 = 0.14;
const FEATHER_ALPHA_SIGMA: f64 = 0.2;

/// Configuration parameters for [`content_aware_fill_rgba8`].
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ContentAwareFillConfig {
    /// Exemplar patch half-size (`2..=15`, default `4` -> `9x9` patch).
    pub patch_radius: u32,
    /// Local candidate search half-size (`8..=256`, default `48`).
    pub search_radius: u32,
    /// Strength of variance-attenuated RGB color adaptation (`0.0..=1.0`, default `0.35`).
    pub color_adaptation: f32,
    /// Interior edge-preserving seam feather width in pixels (`0..=8`, default `1`).
    pub feather_px: u32,
    /// Deterministic seed used for tie-breaking between equal-priority/cost candidates.
    pub seed: u64,
    /// Optional explicit upper bound on patch-fill iterations.
    /// `Some(0)` is rejected; exhausting the cap while unfilled pixels remain returns an error.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_iterations: Option<u32>,
}

impl Default for ContentAwareFillConfig {
    fn default() -> Self {
        Self {
            patch_radius: 4,
            search_radius: 48,
            color_adaptation: 0.35,
            feather_px: 1,
            seed: 0,
            max_iterations: None,
        }
    }
}

impl ContentAwareFillConfig {
    /// Validates all configuration bounds before allocating working buffers.
    pub fn validate(&self) -> Result<(), RenderError> {
        if !(MIN_PATCH_RADIUS..=MAX_PATCH_RADIUS).contains(&self.patch_radius) {
            return Err(RenderError::InvalidRequest(format!(
                "Content-aware fill patch_radius must be in [{MIN_PATCH_RADIUS}, {MAX_PATCH_RADIUS}] (got {})",
                self.patch_radius
            )));
        }
        if !(MIN_SEARCH_RADIUS..=MAX_SEARCH_RADIUS).contains(&self.search_radius) {
            return Err(RenderError::InvalidRequest(format!(
                "Content-aware fill search_radius must be in [{MIN_SEARCH_RADIUS}, {MAX_SEARCH_RADIUS}] (got {})",
                self.search_radius
            )));
        }
        if !self.color_adaptation.is_finite() || !(0.0..=1.0).contains(&self.color_adaptation) {
            return Err(RenderError::InvalidRequest(format!(
                "Content-aware fill color_adaptation must be finite and in [0.0, 1.0] (got {})",
                self.color_adaptation
            )));
        }
        if self.feather_px > MAX_FEATHER_PX {
            return Err(RenderError::InvalidRequest(format!(
                "Content-aware fill feather_px must be in [0, {MAX_FEATHER_PX}] (got {})",
                self.feather_px
            )));
        }
        if let Some(limit) = self.max_iterations {
            if limit == 0 {
                return Err(RenderError::InvalidRequest(
                    "Content-aware fill max_iterations must be at least 1 when specified"
                        .to_string(),
                ));
            }
        }
        Ok(())
    }
}

/// Output buffer and observable execution statistics from [`content_aware_fill_rgba8`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContentAwareFillResult {
    /// Output straight-alpha RGBA8 pixels with all non-masked pixels bit-exact preserved.
    pub rgba8: Vec<u8>,
    /// Output image width in pixels.
    pub width: u32,
    /// Output image height in pixels.
    pub height: u32,
    /// Total number of pixels with `fill_mask[i] > 0`.
    pub filled_pixels: u64,
    /// Number of exemplar patch-fill iterations executed (`1 <= iterations <= filled_pixels`).
    pub iterations: u32,
    /// Total number of pixels with `exclusion_mask[i] > 0` (including overlaps with `fill_mask`).
    pub excluded_pixels: u64,
    /// Total number of initial valid exemplar source patch centers across the whole image.
    pub candidate_patches: usize,
}

#[derive(Debug, Clone, Copy)]
struct OffsetSample {
    dx: i32,
    dy: i32,
    premul_r: f64,
    premul_g: f64,
    premul_b: f64,
    rgb: [f64; 3],
    a: f64,
    weight: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FrontierKey {
    has_template: bool,
    priority_q: u64,
    confidence_q: u64,
    tie_hash: u64,
}

impl FrontierKey {
    fn beats(&self, other: &Self) -> bool {
        (
            self.has_template,
            self.priority_q,
            self.confidence_q,
            self.tie_hash,
        ) > (
            other.has_template,
            other.priority_q,
            other.confidence_q,
            other.tie_hash,
        )
    }
}

#[derive(Debug, Clone, Copy)]
struct CandidateScore {
    qx: u32,
    qy: u32,
    cost_q: u64,
    tie_hash: u64,
}

impl CandidateScore {
    fn is_better_than(&self, other: &Self) -> bool {
        (self.cost_q, self.tie_hash) < (other.cost_q, other.tie_hash)
    }
}

struct SummedInvalidTable {
    stride: usize,
    data: Vec<u32>,
}

impl SummedInvalidTable {
    fn build(width: usize, height: usize, is_hole: &[bool], is_excluded: &[bool]) -> Self {
        let stride = width + 1;
        let mut data = vec![0_u32; stride * (height + 1)];
        for y in 0..height {
            let mut row_sum = 0_u32;
            let row_off = y * width;
            let sat_row = (y + 1) * stride;
            let sat_prev = y * stride;
            for x in 0..width {
                let idx = row_off + x;
                let invalid = u32::from(is_hole[idx] || is_excluded[idx]);
                row_sum += invalid;
                data[sat_row + x + 1] = data[sat_prev + x + 1] + row_sum;
            }
        }
        Self { stride, data }
    }

    #[inline]
    fn rect_sum(&self, x0: usize, y0: usize, x1: usize, y1: usize) -> u32 {
        let s = self.stride;
        let ex = x1 + 1;
        let ey = y1 + 1;
        self.data[ey * s + ex] + self.data[y0 * s + x0]
            - self.data[y0 * s + ex]
            - self.data[ey * s + x0]
    }

    #[inline]
    fn is_valid_patch(&self, qx: usize, qy: usize, r: usize) -> bool {
        self.rect_sum(qx - r, qy - r, qx + r, qy + r) == 0
    }
}

struct ValidSourcePool {
    all: Vec<(u32, u32)>,
    boundary: Vec<(u32, u32)>,
}

struct FillState {
    width: usize,
    height: usize,
    patch_r: i32,
    search_r: i32,
    color_adaptation: f64,
    seed: u64,
    is_hole: Vec<bool>,
    is_excluded: Vec<bool>,
    filled: Vec<bool>,
    confidence: Vec<f64>,
    work_rgb: Vec<[f64; 3]>,
    work_a: Vec<f64>,
    work_luma: Vec<f64>,
    valid_sources: Vec<(u32, u32)>,
    valid_source_sat: SummedInvalidTable,
    boundary_sources: Vec<(u32, u32)>,
    in_front: Vec<bool>,
    front: Vec<usize>,
    cached_priority: Vec<Option<FrontierKey>>,
    remaining: usize,
}

/// Performs deterministic, structure-first exemplar-based content-aware fill on a
/// straight-alpha RGBA8 image.
///
/// Pixels with `fill_mask[i] > 0` are repaired using only patches whose every pixel is
/// in-bounds, initially known (`fill_mask == 0`), and not excluded (`exclusion_mask == 0`).
/// Pixels with `fill_mask[i] == 0` are never modified and remain bit-exact identical.
pub fn content_aware_fill_rgba8(
    rgba8: &[u8],
    width: u32,
    height: u32,
    fill_mask: &[u8],
    exclusion_mask: Option<&[u8]>,
    config: &ContentAwareFillConfig,
) -> Result<ContentAwareFillResult, RenderError> {
    config.validate()?;
    let (w, h, pixel_count) =
        validate_dimensions_and_buffers(rgba8, width, height, fill_mask, exclusion_mask)?;

    let (is_hole, is_excluded, filled_pixels, excluded_pixels) =
        classify_masks(fill_mask, exclusion_mask)?;

    let r = config.patch_radius as usize;
    if w <= 2 * r || h <= 2 * r {
        return Err(RenderError::InvalidRequest(format!(
            "Image dimensions {w}x{h} are too small for patch_radius {}",
            config.patch_radius
        )));
    }

    let invalid_sat = SummedInvalidTable::build(w, h, &is_hole, &is_excluded);
    let source_pool = collect_valid_sources(w, h, r, &invalid_sat);
    if source_pool.all.is_empty() {
        return Err(RenderError::InvalidRequest(
            "No valid source exemplar patches remain outside fill_mask and exclusion_mask"
                .to_string(),
        ));
    }

    let candidate_patches = source_pool.all.len();
    let max_iters = match config.max_iterations {
        Some(limit) => usize::try_from(limit).unwrap_or(usize::MAX),
        None => pixel_count,
    };

    let mut state = FillState::new(
        rgba8,
        w,
        h,
        is_hole,
        is_excluded,
        source_pool,
        &invalid_sat,
        config,
    );
    drop(invalid_sat);
    let iterations = state.run_synthesis(max_iters)?;

    let mut out_rgba = rgba8.to_vec();
    if config.feather_px > 0 {
        state.write_back_with_feather(&mut out_rgba, config.feather_px);
    } else {
        state.write_back_raw(&mut out_rgba);
    }

    Ok(ContentAwareFillResult {
        rgba8: out_rgba,
        width,
        height,
        filled_pixels,
        iterations,
        excluded_pixels,
        candidate_patches,
    })
}

fn validate_dimensions_and_buffers(
    rgba8: &[u8],
    width: u32,
    height: u32,
    fill_mask: &[u8],
    exclusion_mask: Option<&[u8]>,
) -> Result<(usize, usize, usize), RenderError> {
    if width == 0 || height == 0 {
        return Err(RenderError::InvalidRequest(
            "Content-aware fill image dimensions must be positive".to_string(),
        ));
    }
    let w = width as usize;
    let h = height as usize;
    let pixel_count = w.checked_mul(h).ok_or_else(|| {
        RenderError::InvalidRequest("Content-aware fill dimensions overflow".to_string())
    })?;
    if pixel_count > MAX_CONTENT_AWARE_FILL_PIXELS {
        return Err(RenderError::InvalidRequest(format!(
            "Content-aware fill pixel count {pixel_count} exceeds maximum budget {MAX_CONTENT_AWARE_FILL_PIXELS}"
        )));
    }
    let expected_rgba_len = pixel_count.checked_mul(4).ok_or_else(|| {
        RenderError::InvalidRequest("Content-aware fill RGBA byte length overflow".to_string())
    })?;
    if rgba8.len() != expected_rgba_len {
        return Err(RenderError::InvalidRequest(format!(
            "RGBA8 buffer length {} does not match {width}x{height} ({expected_rgba_len})",
            rgba8.len()
        )));
    }
    if fill_mask.len() != pixel_count {
        return Err(RenderError::InvalidRequest(format!(
            "fill_mask length {} does not match {width}x{height} ({pixel_count})",
            fill_mask.len()
        )));
    }
    if let Some(ex) = exclusion_mask {
        if ex.len() != pixel_count {
            return Err(RenderError::InvalidRequest(format!(
                "exclusion_mask length {} does not match {width}x{height} ({pixel_count})",
                ex.len()
            )));
        }
    }
    Ok((w, h, pixel_count))
}

fn classify_masks(
    fill_mask: &[u8],
    exclusion_mask: Option<&[u8]>,
) -> Result<(Vec<bool>, Vec<bool>, u64, u64), RenderError> {
    let pixel_count = fill_mask.len();
    let mut is_hole = Vec::with_capacity(pixel_count);
    let mut filled_pixels = 0_u64;
    for &m in fill_mask {
        let hole = m > 0;
        if hole {
            filled_pixels += 1;
        }
        is_hole.push(hole);
    }
    if filled_pixels == 0 {
        return Err(RenderError::InvalidRequest(
            "Content-aware fill requires at least one masked pixel in fill_mask".to_string(),
        ));
    }
    if filled_pixels == pixel_count as u64 {
        return Err(RenderError::InvalidRequest(
            "Content-aware fill cannot repair a fully masked image with no known source pixels"
                .to_string(),
        ));
    }

    let mut is_excluded = vec![false; pixel_count];
    let mut excluded_pixels = 0_u64;
    if let Some(ex) = exclusion_mask {
        for (dst, &m) in is_excluded.iter_mut().zip(ex.iter()) {
            if m > 0 {
                *dst = true;
                excluded_pixels += 1;
            }
        }
    }
    Ok((is_hole, is_excluded, filled_pixels, excluded_pixels))
}

fn collect_valid_sources(
    w: usize,
    h: usize,
    r: usize,
    invalid_sat: &SummedInvalidTable,
) -> ValidSourcePool {
    let mut all = Vec::new();
    let mut boundary = Vec::new();
    let min_x = r;
    let max_x = w - 1 - r;
    let min_y = r;
    let max_y = h - 1 - r;

    for y in min_y..=max_y {
        for x in min_x..=max_x {
            if !invalid_sat.is_valid_patch(x, y, r) {
                continue;
            }
            let coord = (x as u32, y as u32);
            all.push(coord);
            let on_edge = x == min_x
                || x == max_x
                || y == min_y
                || y == max_y
                || !invalid_sat.is_valid_patch(x - 1, y, r)
                || !invalid_sat.is_valid_patch(x + 1, y, r)
                || !invalid_sat.is_valid_patch(x, y - 1, r)
                || !invalid_sat.is_valid_patch(x, y + 1, r);
            if on_edge {
                boundary.push(coord);
            }
        }
    }
    ValidSourcePool { all, boundary }
}

impl FillState {
    #[allow(clippy::too_many_arguments)]
    fn new(
        rgba8: &[u8],
        width: usize,
        height: usize,
        is_hole: Vec<bool>,
        is_excluded: Vec<bool>,
        source_pool: ValidSourcePool,
        invalid_sat: &SummedInvalidTable,
        config: &ContentAwareFillConfig,
    ) -> Self {
        let count = width * height;
        let mut filled = Vec::with_capacity(count);
        let mut confidence = Vec::with_capacity(count);
        let mut work_rgb = Vec::with_capacity(count);
        let mut work_a = Vec::with_capacity(count);
        let mut work_luma = Vec::with_capacity(count);
        let mut remaining = 0_usize;

        for (i, &[cr, cg, cb, ca]) in rgba8.as_chunks::<4>().0.iter().enumerate() {
            let hole = is_hole[i];
            let excluded = is_excluded[i];
            filled.push(!hole);
            confidence.push(if hole { 0.0 } else { 1.0 });
            if hole {
                remaining += 1;
            }
            // Zero out both hole and excluded pixels in working buffers so neither initial
            // unwanted-object colors nor excluded colors can ever leak into any stage.
            if hole || excluded {
                work_rgb.push([0.0, 0.0, 0.0]);
                work_a.push(0.0);
                work_luma.push(0.0);
            } else {
                let r = f64::from(cr) / 255.0;
                let g = f64::from(cg) / 255.0;
                let b = f64::from(cb) / 255.0;
                let a = f64::from(ca) / 255.0;
                let luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) * a;
                work_rgb.push([r, g, b]);
                work_a.push(a);
                work_luma.push(luma);
            }
        }

        let mut in_front = vec![false; count];
        let mut front = Vec::new();
        for y in 0..height {
            for x in 0..width {
                let idx = y * width + x;
                if is_hole[idx] && has_filled_4_neighbor(x, y, width, height, &filled) {
                    in_front[idx] = true;
                    front.push(idx);
                }
            }
        }

        Self {
            width,
            height,
            patch_r: config.patch_radius as i32,
            search_r: config.search_radius as i32,
            color_adaptation: f64::from(config.color_adaptation),
            seed: config.seed,
            is_hole,
            is_excluded,
            filled,
            confidence,
            work_rgb,
            work_a,
            work_luma,
            valid_sources: source_pool.all,
            valid_source_sat: Self::build_valid_source_sat(
                width,
                height,
                config.patch_radius as usize,
                invalid_sat,
            ),
            boundary_sources: source_pool.boundary,
            in_front,
            front,
            cached_priority: vec![None; count],
            remaining,
        }
    }

    /// Stores a summed-area table where `0` marks a valid exemplar center and `1` marks invalid.
    fn build_valid_source_sat(
        width: usize,
        height: usize,
        r: usize,
        invalid_sat: &SummedInvalidTable,
    ) -> SummedInvalidTable {
        let stride = width + 1;
        let mut data = vec![0_u32; stride * (height + 1)];
        let min_x = r;
        let max_x = width - 1 - r;
        let min_y = r;
        let max_y = height - 1 - r;
        for y in 0..height {
            let mut row_sum = 0_u32;
            let sat_row = (y + 1) * stride;
            let sat_prev = y * stride;
            for x in 0..width {
                let in_bounds = x >= min_x && x <= max_x && y >= min_y && y <= max_y;
                let invalid = u32::from(!in_bounds || !invalid_sat.is_valid_patch(x, y, r));
                row_sum += invalid;
                data[sat_row + x + 1] = data[sat_prev + x + 1] + row_sum;
            }
        }
        SummedInvalidTable { stride, data }
    }

    fn run_synthesis(&mut self, max_iters: usize) -> Result<u32, RenderError> {
        let mut iterations = 0_u32;
        let mut template = Vec::new();
        let mut coarse_top = Vec::with_capacity(COARSE_TOP_K);

        while self.remaining > 0 {
            if iterations as usize >= max_iters {
                return Err(RenderError::InvalidRequest(format!(
                    "Content-aware fill reached max_iterations ({max_iters}) with {} unfilled pixels remaining",
                    self.remaining
                )));
            }

            let (target_idx, target_key, target_conf) = self.select_next_frontier_pixel();
            let px = (target_idx % self.width) as i32;
            let py = (target_idx / self.width) as i32;

            let (best_qx, best_qy, delta_rgb) = if target_key.has_template {
                self.collect_template(px, py, &mut template);
                let (qx, qy) = self.find_best_source_patch(px, py, &template, &mut coarse_top);
                let delta = self.compute_color_adaptation(qx, qy, &template);
                (qx, qy, delta)
            } else {
                let (qx, qy) = self.find_nearest_valid_source(px, py);
                (qx, qy, [0.0, 0.0, 0.0])
            };

            self.apply_patch(px, py, best_qx, best_qy, target_conf, delta_rgb);
            iterations += 1;
        }

        Ok(iterations)
    }

    fn select_next_frontier_pixel(&mut self) -> (usize, FrontierKey, f64) {
        let mut best_idx = self.front[0];
        let mut best_key = self.priority_for(best_idx);
        let mut best_conf = self.patch_confidence(best_idx % self.width, best_idx / self.width);

        for i in 1..self.front.len() {
            let idx = self.front[i];
            let key = self.priority_for(idx);
            if key.beats(&best_key) {
                best_idx = idx;
                best_key = key;
                best_conf = self.patch_confidence(idx % self.width, idx / self.width);
            }
        }
        (best_idx, best_key, best_conf)
    }

    fn priority_for(&mut self, idx: usize) -> FrontierKey {
        if let Some(cached) = self.cached_priority[idx] {
            return cached;
        }
        let x = idx % self.width;
        let y = idx / self.width;
        let has_template = self.patch_has_usable_template(x as i32, y as i32);
        let key = if has_template {
            let conf = self.patch_confidence(x, y);
            let data = self.isophote_data_term(x as i32, y as i32);
            let priority = conf * (data + DATA_TERM_FLOOR);
            FrontierKey {
                has_template: true,
                priority_q: quantize_nonneg(priority, PRIORITY_QUANT_SCALE),
                confidence_q: quantize_nonneg(conf, PRIORITY_QUANT_SCALE),
                tie_hash: mix64(self.seed ^ coord_key(x as u32, y as u32)),
            }
        } else {
            let (qx, qy) = self.find_nearest_valid_source(x as i32, y as i32);
            let dx = x as i64 - i64::from(qx);
            let dy = y as i64 - i64::from(qy);
            let dist2 = (dx * dx + dy * dy) as u64;
            FrontierKey {
                has_template: false,
                // Invert distance so closer frontier pixels win when all templates are empty.
                priority_q: u64::MAX - dist2,
                confidence_q: 0,
                tie_hash: mix64(self.seed ^ coord_key(x as u32, y as u32)),
            }
        };
        self.cached_priority[idx] = Some(key);
        key
    }

    #[inline]
    fn is_usable_sample(&self, idx: usize) -> bool {
        self.filled[idx] && !self.is_excluded[idx]
    }

    fn patch_has_usable_template(&self, px: i32, py: i32) -> bool {
        let r = self.patch_r;
        let w = self.width as i32;
        let h = self.height as i32;
        let y0 = (py - r).max(0);
        let y1 = (py + r).min(h - 1);
        let x0 = (px - r).max(0);
        let x1 = (px + r).min(w - 1);
        for y in y0..=y1 {
            let row = (y as usize) * self.width;
            for x in x0..=x1 {
                if self.is_usable_sample(row + x as usize) {
                    return true;
                }
            }
        }
        false
    }

    fn patch_confidence(&self, px: usize, py: usize) -> f64 {
        let r = self.patch_r;
        let w = self.width as i32;
        let h = self.height as i32;
        let mut sum = 0.0_f64;
        let mut area = 0_usize;
        for dy in -r..=r {
            let y = py as i32 + dy;
            if y < 0 || y >= h {
                continue;
            }
            let row = (y as usize) * self.width;
            for dx in -r..=r {
                let x = px as i32 + dx;
                if x < 0 || x >= w {
                    continue;
                }
                area += 1;
                let idx = row + x as usize;
                if self.is_usable_sample(idx) {
                    sum += self.confidence[idx];
                }
            }
        }
        if area == 0 {
            0.0
        } else {
            sum / area as f64
        }
    }

    fn isophote_data_term(&self, px: i32, py: i32) -> f64 {
        let (nx, ny) = self.fill_front_normal(px, py);
        if nx == 0.0 && ny == 0.0 {
            return 0.0;
        }
        let (gx, gy) = self.max_patch_gradient(px, py);
        // Isophote I_perp = (-gy, gx); dot with unit normal n_p = (nx, ny).
        ((-gy) * nx + gx * ny).abs()
    }

    fn fill_front_normal(&self, px: i32, py: i32) -> (f64, f64) {
        let filled_at = |x: i32, y: i32| -> f64 {
            let out_of_bounds = x < 0 || x >= self.width as i32 || y < 0 || y >= self.height as i32;
            if out_of_bounds || self.filled[(y as usize) * self.width + x as usize] {
                1.0
            } else {
                0.0
            }
        };
        let gx = (filled_at(px + 1, py - 1) - filled_at(px - 1, py - 1))
            + 2.0 * (filled_at(px + 1, py) - filled_at(px - 1, py))
            + (filled_at(px + 1, py + 1) - filled_at(px - 1, py + 1));
        let gy = (filled_at(px - 1, py + 1) - filled_at(px - 1, py - 1))
            + 2.0 * (filled_at(px, py + 1) - filled_at(px, py - 1))
            + (filled_at(px + 1, py + 1) - filled_at(px + 1, py - 1));
        let norm = (gx * gx + gy * gy).sqrt();
        if norm <= 1e-12 {
            (0.0, 0.0)
        } else {
            (gx / norm, gy / norm)
        }
    }

    fn max_patch_gradient(&self, px: i32, py: i32) -> (f64, f64) {
        let r = self.patch_r;
        let w = self.width as i32;
        let h = self.height as i32;
        let mut best_mag2 = -1.0_f64;
        let mut best_g = (0.0_f64, 0.0_f64);

        // Prefer full 3x3 Sobel stencils using strictly usable (filled && !excluded) pixels.
        for dy in -r..=r {
            let y = py + dy;
            if y < 1 || y >= h - 1 {
                continue;
            }
            for dx in -r..=r {
                let x = px + dx;
                if x < 1 || x >= w - 1 {
                    continue;
                }
                if let Some((gx, gy)) = self.sobel_if_fully_usable(x, y) {
                    let mag2 = gx * gx + gy * gy;
                    if mag2 > best_mag2 {
                        best_mag2 = mag2;
                        best_g = (gx, gy);
                    }
                }
            }
        }
        if best_mag2 >= 0.0 {
            return best_g;
        }

        // Fallback to pairwise differences strictly within usable pixels when no full 3x3 fits.
        for dy in -r..=r {
            let y = py + dy;
            if y < 0 || y >= h {
                continue;
            }
            for dx in -r..=r {
                let x = px + dx;
                if x < 0 || x >= w {
                    continue;
                }
                let idx = (y as usize) * self.width + x as usize;
                if !self.is_usable_sample(idx) {
                    continue;
                }
                let l0 = self.work_luma[idx];
                let gx = if x + 1 < w && self.is_usable_sample(idx + 1) {
                    self.work_luma[idx + 1] - l0
                } else if x > 0 && self.is_usable_sample(idx - 1) {
                    l0 - self.work_luma[idx - 1]
                } else {
                    0.0
                };
                let gy = if y + 1 < h && self.is_usable_sample(idx + self.width) {
                    self.work_luma[idx + self.width] - l0
                } else if y > 0 && self.is_usable_sample(idx - self.width) {
                    l0 - self.work_luma[idx - self.width]
                } else {
                    0.0
                };
                let mag2 = gx * gx + gy * gy;
                if mag2 > best_mag2 {
                    best_mag2 = mag2;
                    best_g = (gx, gy);
                }
            }
        }
        best_g
    }

    fn sobel_if_fully_usable(&self, x: i32, y: i32) -> Option<(f64, f64)> {
        let w = self.width;
        let row_t = (y - 1) as usize * w;
        let row_m = y as usize * w;
        let row_b = (y + 1) as usize * w;
        let xl = (x - 1) as usize;
        let xm = x as usize;
        let xr = (x + 1) as usize;
        let idxs = [
            row_t + xl,
            row_t + xm,
            row_t + xr,
            row_m + xl,
            row_m + xm,
            row_m + xr,
            row_b + xl,
            row_b + xm,
            row_b + xr,
        ];
        if idxs.iter().any(|&i| !self.is_usable_sample(i)) {
            return None;
        }
        let l = |k: usize| self.work_luma[idxs[k]];
        let gx = ((l(2) - l(0)) + 2.0 * (l(5) - l(3)) + (l(8) - l(6))) * 0.125;
        let gy = ((l(6) - l(0)) + 2.0 * (l(7) - l(1)) + (l(8) - l(2))) * 0.125;
        Some((gx, gy))
    }

    fn collect_template(&self, px: i32, py: i32, out: &mut Vec<OffsetSample>) {
        out.clear();
        let r = self.patch_r;
        let w = self.width as i32;
        let h = self.height as i32;
        let sigma2 = ((r * r) as f64).max(1.0) * 1.5;

        for dy in -r..=r {
            let y = py + dy;
            if y < 0 || y >= h {
                continue;
            }
            let row = (y as usize) * self.width;
            for dx in -r..=r {
                let x = px + dx;
                if x < 0 || x >= w {
                    continue;
                }
                let idx = row + x as usize;
                if !self.is_usable_sample(idx) {
                    continue;
                }
                let rgb = self.work_rgb[idx];
                let a = self.work_a[idx];
                let dist2 = (dx * dx + dy * dy) as f64;
                let weight = 1.0 / (1.0 + dist2 / sigma2);
                out.push(OffsetSample {
                    dx,
                    dy,
                    premul_r: rgb[0] * a,
                    premul_g: rgb[1] * a,
                    premul_b: rgb[2] * a,
                    rgb,
                    a,
                    weight,
                });
            }
        }
    }

    fn find_best_source_patch(
        &self,
        px: i32,
        py: i32,
        template: &[OffsetSample],
        coarse_top: &mut Vec<CandidateScore>,
    ) -> (u32, u32) {
        let r = self.patch_r;
        let s = self.search_r;
        let min_qx = r;
        let max_qx = self.width as i32 - 1 - r;
        let min_qy = r;
        let max_qy = self.height as i32 - 1 - r;

        let x0 = (px - s).max(min_qx);
        let x1 = (px + s).min(max_qx);
        let y0 = (py - s).max(min_qy);
        let y1 = (py + s).min(max_qy);

        let weight_sum: f64 = template.iter().map(|sample| sample.weight).sum();
        let norm_dist2 = (2.0 * f64::from(s) * f64::from(s)).max(1.0);

        let local_valid_count = if x0 <= x1 && y0 <= y1 {
            let win_area = ((x1 - x0 + 1) as usize) * ((y1 - y0 + 1) as usize);
            let invalid =
                self.valid_source_sat
                    .rect_sum(x0 as usize, y0 as usize, x1 as usize, y1 as usize)
                    as usize;
            win_area - invalid
        } else {
            0
        };

        if local_valid_count == 0 {
            return self.search_exact_list(
                px,
                py,
                template,
                weight_sum,
                norm_dist2,
                &self.valid_sources,
            );
        }

        if local_valid_count > COARSE_TO_FINE_CANDIDATE_THRESHOLD {
            let stride = if local_valid_count > 80_000 { 4 } else { 2 };
            return self.search_coarse_to_fine(
                px, py, x0, x1, y0, y1, stride, template, weight_sum, norm_dist2, coarse_top,
            );
        }

        self.search_exact_window(px, py, x0, x1, y0, y1, template, weight_sum, norm_dist2)
    }

    #[allow(clippy::too_many_arguments)]
    fn search_exact_window(
        &self,
        px: i32,
        py: i32,
        x0: i32,
        x1: i32,
        y0: i32,
        y1: i32,
        template: &[OffsetSample],
        weight_sum: f64,
        norm_dist2: f64,
    ) -> (u32, u32) {
        let mut best: Option<(f64, CandidateScore)> = None;
        for qy in y0..=y1 {
            for qx in x0..=x1 {
                if !self.is_valid_source_center(qx as usize, qy as usize) {
                    continue;
                }
                let best_cost = best.map_or(f64::INFINITY, |(c, _)| c);
                if let Some((cost, score)) = self
                    .score_candidate(px, py, qx, qy, template, weight_sum, norm_dist2, best_cost)
                {
                    if best.is_none_or(|(_, prev)| score.is_better_than(&prev)) {
                        best = Some((cost, score));
                    }
                }
            }
        }
        best.map_or_else(
            || self.find_nearest_valid_source(px, py),
            |(_, b)| (b.qx, b.qy),
        )
    }

    fn search_exact_list(
        &self,
        px: i32,
        py: i32,
        template: &[OffsetSample],
        weight_sum: f64,
        norm_dist2: f64,
        candidates: &[(u32, u32)],
    ) -> (u32, u32) {
        let wf = self.width as f64;
        let hf = self.height as f64;
        let global_norm = (wf * wf + hf * hf).max(norm_dist2);
        let mut best: Option<(f64, CandidateScore)> = None;
        for &(qx_u, qy_u) in candidates {
            let best_cost = best.map_or(f64::INFINITY, |(c, _)| c);
            if let Some((cost, score)) = self.score_candidate(
                px,
                py,
                qx_u as i32,
                qy_u as i32,
                template,
                weight_sum,
                global_norm,
                best_cost,
            ) {
                if best.is_none_or(|(_, prev)| score.is_better_than(&prev)) {
                    best = Some((cost, score));
                }
            }
        }
        best.map_or_else(
            || self.find_nearest_valid_source(px, py),
            |(_, b)| (b.qx, b.qy),
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn search_coarse_to_fine(
        &self,
        px: i32,
        py: i32,
        x0: i32,
        x1: i32,
        y0: i32,
        y1: i32,
        stride: i32,
        template: &[OffsetSample],
        weight_sum: f64,
        norm_dist2: f64,
        coarse_top: &mut Vec<CandidateScore>,
    ) -> (u32, u32) {
        coarse_top.clear();
        let mut qy = y0;
        while qy <= y1 {
            let mut qx = x0;
            while qx <= x1 {
                if self.is_valid_source_center(qx as usize, qy as usize) {
                    if let Some((_, score)) = self.score_candidate(
                        px,
                        py,
                        qx,
                        qy,
                        template,
                        weight_sum,
                        norm_dist2,
                        f64::INFINITY,
                    ) {
                        insert_top_k(coarse_top, score, COARSE_TOP_K);
                    }
                }
                qx += stride;
            }
            qy += stride;
        }

        if coarse_top.is_empty() {
            return self
                .search_exact_window(px, py, x0, x1, y0, y1, template, weight_sum, norm_dist2);
        }

        let mut best: Option<(f64, CandidateScore)> = None;
        for seed in coarse_top.iter() {
            let sx = seed.qx as i32;
            let sy = seed.qy as i32;
            let rx0 = (sx - stride).max(x0);
            let rx1 = (sx + stride).min(x1);
            let ry0 = (sy - stride).max(y0);
            let ry1 = (sy + stride).min(y1);
            for fy in ry0..=ry1 {
                for fx in rx0..=rx1 {
                    if !self.is_valid_source_center(fx as usize, fy as usize) {
                        continue;
                    }
                    let best_cost = best.map_or(f64::INFINITY, |(c, _)| c);
                    if let Some((cost, score)) = self.score_candidate(
                        px, py, fx, fy, template, weight_sum, norm_dist2, best_cost,
                    ) {
                        if best.is_none_or(|(_, prev)| score.is_better_than(&prev)) {
                            best = Some((cost, score));
                        }
                    }
                }
            }
        }
        best.map_or_else(
            || self.find_nearest_valid_source(px, py),
            |(_, b)| (b.qx, b.qy),
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn score_candidate(
        &self,
        px: i32,
        py: i32,
        qx: i32,
        qy: i32,
        template: &[OffsetSample],
        weight_sum: f64,
        norm_dist2: f64,
        best_cost: f64,
    ) -> Option<(f64, CandidateScore)> {
        let ddx = f64::from(qx - px);
        let ddy = f64::from(qy - py);
        let dist_pen = DISTANCE_PENALTY_WEIGHT * ((ddx * ddx + ddy * ddy) / norm_dist2);
        // Allow tiny slack for quantized tie-breaking near the current best cost.
        let slack = 1.5 / COST_QUANT_SCALE;
        if dist_pen > best_cost + slack {
            return None;
        }
        let max_ssd = (best_cost + slack - dist_pen) * weight_sum;
        let mut ssd = 0.0_f64;
        for sample in template {
            let sx = (qx + sample.dx) as usize;
            let sy = (qy + sample.dy) as usize;
            let idx = sy * self.width + sx;
            let srgb = self.work_rgb[idx];
            let sa = self.work_a[idx];
            let dr = sample.premul_r - srgb[0] * sa;
            let dg = sample.premul_g - srgb[1] * sa;
            let db = sample.premul_b - srgb[2] * sa;
            let da = sample.a - sa;
            ssd += sample.weight * (dr * dr + dg * dg + db * db + ALPHA_SSD_WEIGHT * da * da);
            if ssd > max_ssd {
                return None;
            }
        }
        let cost = ssd / weight_sum + dist_pen;
        let score = CandidateScore {
            qx: qx as u32,
            qy: qy as u32,
            cost_q: quantize_nonneg(cost, COST_QUANT_SCALE),
            tie_hash: mix64(self.seed ^ coord_key(qx as u32, qy as u32)),
        };
        Some((cost, score))
    }

    #[inline]
    fn is_valid_source_center(&self, qx: usize, qy: usize) -> bool {
        self.valid_source_sat.rect_sum(qx, qy, qx, qy) == 0
    }

    fn find_nearest_valid_source(&self, px: i32, py: i32) -> (u32, u32) {
        let candidates = if self.boundary_sources.is_empty() {
            &self.valid_sources
        } else {
            &self.boundary_sources
        };
        let mut best_dist2 = u64::MAX;
        let mut best_hash = u64::MAX;
        let mut best_coord = candidates[0];
        for &(qx, qy) in candidates {
            let dx = px as i64 - i64::from(qx);
            let dy = py as i64 - i64::from(qy);
            let dist2 = (dx * dx + dy * dy) as u64;
            let h = mix64(self.seed ^ coord_key(qx, qy));
            if (dist2, h) < (best_dist2, best_hash) {
                best_dist2 = dist2;
                best_hash = h;
                best_coord = (qx, qy);
            }
        }
        best_coord
    }

    fn compute_color_adaptation(&self, qx: u32, qy: u32, template: &[OffsetSample]) -> [f64; 3] {
        if self.color_adaptation <= 0.0 || template.is_empty() {
            return [0.0, 0.0, 0.0];
        }
        let mut w_sum = 0.0_f64;
        let mut sum_d = [0.0_f64; 3];
        let mut sum_d2 = [0.0_f64; 3];
        for sample in template {
            if sample.a <= 0.0 {
                continue;
            }
            let sx = (qx as i32 + sample.dx) as usize;
            let sy = (qy as i32 + sample.dy) as usize;
            let idx = sy * self.width + sx;
            if self.work_a[idx] <= 0.0 {
                continue;
            }
            let srgb = self.work_rgb[idx];
            let w = sample.weight * sample.a.min(self.work_a[idx]);
            w_sum += w;
            for c in 0..3 {
                let diff = sample.rgb[c] - srgb[c];
                sum_d[c] += w * diff;
                sum_d2[c] += w * diff * diff;
            }
        }
        if w_sum <= 1e-12 {
            return [0.0, 0.0, 0.0];
        }
        let mean_d = [sum_d[0] / w_sum, sum_d[1] / w_sum, sum_d[2] / w_sum];
        let var = (0..3)
            .map(|c| (sum_d2[c] / w_sum - mean_d[c] * mean_d[c]).max(0.0))
            .sum::<f64>()
            / 3.0;
        let coherence = 1.0 / (1.0 + var / (COLOR_ADAPT_SIGMA_VAR * COLOR_ADAPT_SIGMA_VAR));
        let gain = self.color_adaptation * coherence;
        [
            (mean_d[0] * gain).clamp(-COLOR_ADAPT_MAX_SHIFT, COLOR_ADAPT_MAX_SHIFT),
            (mean_d[1] * gain).clamp(-COLOR_ADAPT_MAX_SHIFT, COLOR_ADAPT_MAX_SHIFT),
            (mean_d[2] * gain).clamp(-COLOR_ADAPT_MAX_SHIFT, COLOR_ADAPT_MAX_SHIFT),
        ]
    }

    fn apply_patch(
        &mut self,
        px: i32,
        py: i32,
        qx: u32,
        qy: u32,
        target_conf: f64,
        delta_rgb: [f64; 3],
    ) {
        let r = self.patch_r;
        let w = self.width as i32;
        let h = self.height as i32;
        let mut newly_filled = Vec::new();

        for dy in -r..=r {
            let ty = py + dy;
            if ty < 0 || ty >= h {
                continue;
            }
            for dx in -r..=r {
                let tx = px + dx;
                if tx < 0 || tx >= w {
                    continue;
                }
                let tidx = (ty as usize) * self.width + tx as usize;
                if self.filled[tidx] {
                    continue;
                }
                let sx = (qx as i32 + dx) as usize;
                let sy = (qy as i32 + dy) as usize;
                let sidx = sy * self.width + sx;
                let sa = self.work_a[sidx];
                let srgb = self.work_rgb[sidx];
                let (nr, ng, nb) = if sa > 0.0 {
                    (
                        (srgb[0] + delta_rgb[0]).clamp(0.0, 1.0),
                        (srgb[1] + delta_rgb[1]).clamp(0.0, 1.0),
                        (srgb[2] + delta_rgb[2]).clamp(0.0, 1.0),
                    )
                } else {
                    (0.0, 0.0, 0.0)
                };
                // Store synthesized pixels for final output; `is_excluded` still prevents
                // overlapping hole+excluded pixels from being read by subsequent stages.
                self.work_rgb[tidx] = [nr, ng, nb];
                self.work_a[tidx] = sa;
                self.work_luma[tidx] = (0.2126 * nr + 0.7152 * ng + 0.0722 * nb) * sa;
                self.filled[tidx] = true;
                self.confidence[tidx] = target_conf;
                self.remaining -= 1;
                newly_filled.push((tx as usize, ty as usize));
            }
        }

        // Remove newly filled pixels from frontier and add newly exposed hole neighbors.
        let mut i = 0;
        while i < self.front.len() {
            let idx = self.front[i];
            if self.filled[idx] {
                self.in_front[idx] = false;
                self.cached_priority[idx] = None;
                self.front.swap_remove(i);
            } else {
                i += 1;
            }
        }
        for (fx, fy) in newly_filled {
            let neighbors = [
                (fx.checked_sub(1), Some(fy)),
                (Some(fx + 1), Some(fy)),
                (Some(fx), fy.checked_sub(1)),
                (Some(fx), Some(fy + 1)),
            ];
            for (nx_opt, ny_opt) in neighbors {
                let (Some(nx), Some(ny)) = (nx_opt, ny_opt) else {
                    continue;
                };
                if nx >= self.width || ny >= self.height {
                    continue;
                }
                let nidx = ny * self.width + nx;
                if !self.filled[nidx] && !self.in_front[nidx] {
                    self.in_front[nidx] = true;
                    self.front.push(nidx);
                }
            }
        }

        // Invalidate cached priorities only for frontier pixels near the newly filled patch.
        let inv_r = self.patch_r * 2 + INVALIDATE_MARGIN_PX;
        for &idx in &self.front {
            let fx = (idx % self.width) as i32;
            let fy = (idx / self.width) as i32;
            if (fx - px).abs() <= inv_r && (fy - py).abs() <= inv_r {
                self.cached_priority[idx] = None;
            }
        }
    }

    fn write_back_raw(&self, out_rgba: &mut [u8]) {
        for (i, &hole) in self.is_hole.iter().enumerate() {
            if !hole {
                continue;
            }
            let base = i * 4;
            let rgb = self.work_rgb[i];
            let a = self.work_a[i];
            out_rgba[base] = unit_to_u8(rgb[0]);
            out_rgba[base + 1] = unit_to_u8(rgb[1]);
            out_rgba[base + 2] = unit_to_u8(rgb[2]);
            out_rgba[base + 3] = unit_to_u8(a);
        }
    }

    fn write_back_with_feather(&self, out_rgba: &mut [u8], feather_px: u32) {
        let dist_map = self.hole_boundary_distances(feather_px);
        let radius = feather_px as i32;
        let sigma_s2 = f64::from(feather_px * feather_px).max(1.0);
        let sigma_r2 = FEATHER_COLOR_SIGMA * FEATHER_COLOR_SIGMA;
        let sigma_a2 = FEATHER_ALPHA_SIGMA * FEATHER_ALPHA_SIGMA;
        let w = self.width as i32;
        let h = self.height as i32;

        for (i, &hole) in self.is_hole.iter().enumerate() {
            if !hole {
                continue;
            }
            let base = i * 4;
            let d = dist_map[i];
            let orig_rgb = self.work_rgb[i];
            let orig_a = self.work_a[i];
            if d == 0 || d > feather_px {
                out_rgba[base] = unit_to_u8(orig_rgb[0]);
                out_rgba[base + 1] = unit_to_u8(orig_rgb[1]);
                out_rgba[base + 2] = unit_to_u8(orig_rgb[2]);
                out_rgba[base + 3] = unit_to_u8(orig_a);
                continue;
            }

            let cx = (i % self.width) as i32;
            let cy = (i / self.width) as i32;
            let mut a_sum = 0.0_f64;
            let mut a_wsum = 0.0_f64;
            let mut rgb_sum = [0.0_f64; 3];
            let mut rgb_wsum = 0.0_f64;

            for dy in -radius..=radius {
                let ny = cy + dy;
                if ny < 0 || ny >= h {
                    continue;
                }
                let row = (ny as usize) * self.width;
                for dx in -radius..=radius {
                    let nx = cx + dx;
                    if nx < 0 || nx >= w {
                        continue;
                    }
                    let nidx = row + nx as usize;
                    // Strictly exclude exclusion_mask pixels from feathering (including hole-overlap).
                    if self.is_excluded[nidx] {
                        continue;
                    }
                    let dist2 = (dx * dx + dy * dy) as f64;
                    let sw = 1.0 / (1.0 + dist2 / sigma_s2);
                    let na = self.work_a[nidx];
                    let da = na - orig_a;
                    let aw = sw / (1.0 + (da * da) / sigma_a2);
                    a_sum += aw * na;
                    a_wsum += aw;

                    // Skip fully transparent pixels so hidden RGB never bleeds across alpha edges.
                    if na > 0.0 {
                        let nrgb = self.work_rgb[nidx];
                        let rw = if orig_a > 0.0 {
                            let dr = nrgb[0] - orig_rgb[0];
                            let dg = nrgb[1] - orig_rgb[1];
                            let db = nrgb[2] - orig_rgb[2];
                            let diff2 = (dr * dr + dg * dg + db * db) / 3.0;
                            (sw * na) / (1.0 + diff2 / sigma_r2)
                        } else {
                            // Do not penalize against dummy [0, 0, 0] RGB on transparent pixels.
                            sw * na
                        };
                        rgb_sum[0] += rw * nrgb[0];
                        rgb_sum[1] += rw * nrgb[1];
                        rgb_sum[2] += rw * nrgb[2];
                        rgb_wsum += rw;
                    }
                }
            }

            let falloff = 1.0 - f64::from(d - 1) / f64::from(feather_px + 1);
            let final_a = if a_wsum > 1e-12 {
                orig_a * (1.0 - falloff) + (a_sum / a_wsum) * falloff
            } else {
                orig_a
            };
            let final_rgb = if unit_to_u8(final_a) == 0 {
                [0.0, 0.0, 0.0]
            } else if orig_a > 0.0 && rgb_wsum > 1e-12 {
                [
                    orig_rgb[0] * (1.0 - falloff) + (rgb_sum[0] / rgb_wsum) * falloff,
                    orig_rgb[1] * (1.0 - falloff) + (rgb_sum[1] / rgb_wsum) * falloff,
                    orig_rgb[2] * (1.0 - falloff) + (rgb_sum[2] / rgb_wsum) * falloff,
                ]
            } else if rgb_wsum > 1e-12 {
                // Transparent pixel lifted to semi-transparent by alpha feathering inherits neighbor RGB.
                [
                    rgb_sum[0] / rgb_wsum,
                    rgb_sum[1] / rgb_wsum,
                    rgb_sum[2] / rgb_wsum,
                ]
            } else {
                orig_rgb
            };

            out_rgba[base] = unit_to_u8(final_rgb[0]);
            out_rgba[base + 1] = unit_to_u8(final_rgb[1]);
            out_rgba[base + 2] = unit_to_u8(final_rgb[2]);
            out_rgba[base + 3] = unit_to_u8(final_a);
        }
    }

    fn hole_boundary_distances(&self, max_dist: u32) -> Vec<u32> {
        let count = self.width * self.height;
        let mut dist = vec![u32::MAX; count];
        let mut queue = VecDeque::new();
        for (i, &hole) in self.is_hole.iter().enumerate() {
            if !hole {
                dist[i] = 0;
                queue.push_back(i);
            }
        }
        while let Some(idx) = queue.pop_front() {
            let d = dist[idx];
            if d >= max_dist {
                continue;
            }
            let x = idx % self.width;
            let y = idx / self.width;
            let next_d = d + 1;
            let neighbors = [
                (x.checked_sub(1), Some(y)),
                (Some(x + 1), Some(y)),
                (Some(x), y.checked_sub(1)),
                (Some(x), Some(y + 1)),
            ];
            for (nx_opt, ny_opt) in neighbors {
                let (Some(nx), Some(ny)) = (nx_opt, ny_opt) else {
                    continue;
                };
                if nx >= self.width || ny >= self.height {
                    continue;
                }
                let nidx = ny * self.width + nx;
                if next_d < dist[nidx] {
                    dist[nidx] = next_d;
                    queue.push_back(nidx);
                }
            }
        }
        dist
    }
}

#[inline]
fn has_filled_4_neighbor(x: usize, y: usize, width: usize, height: usize, filled: &[bool]) -> bool {
    (x > 0 && filled[y * width + (x - 1)])
        || (x + 1 < width && filled[y * width + (x + 1)])
        || (y > 0 && filled[(y - 1) * width + x])
        || (y + 1 < height && filled[(y + 1) * width + x])
}

fn insert_top_k(top: &mut Vec<CandidateScore>, candidate: CandidateScore, k: usize) {
    if top.len() == k && !candidate.is_better_than(&top[k - 1]) {
        return;
    }
    let pos = top
        .iter()
        .position(|existing| candidate.is_better_than(existing))
        .unwrap_or(top.len());
    top.insert(pos, candidate);
    if top.len() > k {
        top.pop();
    }
}

#[inline]
fn quantize_nonneg(value: f64, scale: f64) -> u64 {
    if !value.is_finite() || value <= 0.0 {
        0
    } else {
        (value * scale).round().clamp(0.0, u64::MAX as f64) as u64
    }
}

#[inline]
fn unit_to_u8(value: f64) -> u8 {
    if !value.is_finite() {
        0
    } else {
        (value.clamp(0.0, 1.0) * 255.0).round() as u8
    }
}

#[inline]
fn coord_key(x: u32, y: u32) -> u64 {
    (u64::from(y) << 32) | u64::from(x)
}

#[inline]
fn mix64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}
