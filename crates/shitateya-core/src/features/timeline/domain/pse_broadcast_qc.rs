//! Pure-domain photosensitive epilepsy (PSE) broadcast safety analyzer and
//! selective non-destructive auto-mitigation engine for real RGBA8 frame sequences.
//!
//! Standards supported:
//! - `ItuBt1702` (ITU-R BT.1702-3)
//! - `OfcomUk` (UK Ofcom Broadcasting Code Guidance)
//! - `NabJapan` (NAB Japan / anime broadcast guidelines)
//! - `AnimeStrict` (strict animation / youth-oriented delivery profile)
//!
//! Zero external I/O or extra crate dependencies. All RGBA8 inputs are decoded
//! with exact IEC 61966-2-1 sRGB EOTF and composited over opaque black using
//! Straight Alpha so hidden RGB values inside fully transparent pixels
//! (`alpha == 0`) never leak into analysis or mitigation results.

use serde::{Deserialize, Serialize};

use super::TimelineError;

/// Maximum supported frame width in pixels.
pub const MAX_PSE_WIDTH: u32 = 8192;
/// Maximum supported frame height in pixels.
pub const MAX_PSE_HEIGHT: u32 = 8192;
/// Maximum supported number of frames per sequence.
pub const MAX_PSE_FRAMES: usize = 3600;
/// Maximum total pixel samples across a sequence (`width * height * frames.len()`).
/// Equivalent to 256 MiB of raw RGBA8 input data.
pub const MAX_PSE_TOTAL_PIXELS: usize = 67_108_864;
/// Minimum supported frame rate in frames per second.
pub const MIN_PSE_FPS: f64 = 1.0;
/// Maximum supported frame rate in frames per second.
pub const MAX_PSE_FPS: f64 = 240.0;

const REC709_KR: f64 = 0.2126;
const REC709_KG: f64 = 0.7152;
const REC709_KB: f64 = 0.0722;

const MIN_CHROMATICITY_Y: f64 = 0.02;
const MIN_CHROMATICITY_DENOM: f64 = 1e-9;
const MIN_RGB_SUM_EPS: f64 = 1e-9;
const RED_SCORE_SCALE: f64 = 320.0;
const RED_DESAT_PROXIMITY_FACTOR: f64 = 0.90;

/// Broadcast safety compliance profile used for PSE analysis and mitigation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PseStandardProfile {
    ItuBt1702,
    OfcomUk,
    NabJapan,
    AnimeStrict,
}

/// Threshold parameters for a [`PseStandardProfile`].
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct PseThresholds {
    pub max_flashes_per_sec: usize,
    pub min_luminance_delta: f64,
    pub max_darker_luminance: f64,
    pub min_area_fraction: f64,
    pub min_red_saturation_ratio: f64,
    pub min_red_transition_score: f64,
    pub min_red_uv_delta: f64,
    pub min_stripe_pairs: usize,
    pub min_stripe_contrast: f64,
    pub min_stripe_area_fraction: f64,
    pub max_mitigation_passes: usize,
}

impl PseStandardProfile {
    /// Returns the exact normative threshold table for this profile.
    pub fn thresholds(self) -> PseThresholds {
        match self {
            Self::ItuBt1702 | Self::OfcomUk => PseThresholds {
                max_flashes_per_sec: 3,
                min_luminance_delta: 0.10,
                max_darker_luminance: 0.80,
                min_area_fraction: 0.25,
                min_red_saturation_ratio: 0.80,
                min_red_transition_score: 20.0,
                min_red_uv_delta: 0.20,
                min_stripe_pairs: 5,
                min_stripe_contrast: 0.10,
                min_stripe_area_fraction: 0.25,
                max_mitigation_passes: 8,
            },
            Self::NabJapan => PseThresholds {
                max_flashes_per_sec: 3,
                min_luminance_delta: 0.10,
                max_darker_luminance: 0.80,
                min_area_fraction: 0.20,
                min_red_saturation_ratio: 0.75,
                min_red_transition_score: 18.0,
                min_red_uv_delta: 0.18,
                min_stripe_pairs: 5,
                min_stripe_contrast: 0.10,
                min_stripe_area_fraction: 0.20,
                max_mitigation_passes: 8,
            },
            Self::AnimeStrict => PseThresholds {
                max_flashes_per_sec: 2,
                min_luminance_delta: 0.08,
                max_darker_luminance: 0.85,
                min_area_fraction: 0.15,
                min_red_saturation_ratio: 0.72,
                min_red_transition_score: 15.0,
                min_red_uv_delta: 0.15,
                min_stripe_pairs: 4,
                min_stripe_contrast: 0.08,
                min_stripe_area_fraction: 0.15,
                max_mitigation_passes: 10,
            },
        }
    }
}

/// Classification of a detected PSE violation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PseViolationKind {
    GeneralFlash,
    SaturatedRedFlash,
    SpatialPattern,
}

/// Dominant stripe orientation for a [`PseViolationKind::SpatialPattern`] violation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StripeOrientation {
    Vertical,
    Horizontal,
    Diagonal,
}

/// Single merged violation interval reported by [`analyze_sequence`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PseViolation {
    pub kind: PseViolationKind,
    pub start_frame: usize,
    pub end_frame: usize,
    pub start_time_sec: f64,
    pub end_time_sec: f64,
    pub peak_flash_rate_hz: f64,
    pub affected_area_fraction: f64,
    pub peak_luminance_delta: f64,
    pub peak_red_score_delta: f64,
    pub peak_red_uv_delta: f64,
    pub stripe_pairs: usize,
    pub stripe_contrast: f64,
    pub stripe_orientation: Option<StripeOrientation>,
}

/// Summary report returned by [`analyze_sequence`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PseAnalysisReport {
    pub profile: PseStandardProfile,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub frame_count: usize,
    pub window_frames: usize,
    pub passed: bool,
    pub peak_general_flash_rate_hz: f64,
    pub peak_red_flash_rate_hz: f64,
    pub max_stripe_area_fraction: f64,
    pub violations: Vec<PseViolation>,
}

/// Result returned by [`mitigate_sequence`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PseMitigationResult {
    pub frames: Vec<Vec<u8>>,
    pub report_before: PseAnalysisReport,
    pub report_after: PseAnalysisReport,
    pub modified_frame_indices: Vec<usize>,
    pub changed_pixel_count: u64,
    pub passes_executed: usize,
    pub converged: bool,
}

#[derive(Debug, Clone, Copy)]
struct LinearPixel {
    y: f64,
    red_ratio: f64,
    red_score: f64,
    uv: Option<(f64, f64)>,
}

#[derive(Debug, Clone, Copy)]
struct TransitionEvent {
    frame_index: usize,
    area_fraction: f64,
    peak_metric_a: f64,
    peak_metric_b: f64,
}

#[derive(Debug, Clone, Copy)]
struct SpatialFrameDetection {
    orientation: StripeOrientation,
    area_fraction: f64,
    max_pairs: usize,
    contrast: f64,
}

fn clean_f64(v: f64) -> f64 {
    if !v.is_finite() || v == 0.0 {
        0.0
    } else {
        v
    }
}

/// Exact IEC 61966-2-1 sRGB EOTF decoding `0..=255` to linear `[0.0, 1.0]`.
fn srgb_u8_to_linear(v: u8) -> f64 {
    let s = f64::from(v) / 255.0;
    if s <= 0.04045 {
        s / 12.92
    } else {
        ((s + 0.055) / 1.055).powf(2.4)
    }
}

/// Exact IEC 61966-2-1 inverse sRGB OETF encoding linear `[0.0, 1.0]` to `0..=255`.
fn linear_to_srgb_u8(l: f64) -> u8 {
    let c = if l.is_finite() {
        l.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let s = if c <= 0.003_130_8 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    };
    (s * 255.0).round().clamp(0.0, 255.0) as u8
}

fn decode_pixel_over_black(rgba: &[u8; 4], min_red_saturation_ratio: f64) -> LinearPixel {
    let a_u8 = rgba[3];
    if a_u8 == 0 {
        return LinearPixel {
            y: 0.0,
            red_ratio: 0.0,
            red_score: 0.0,
            uv: None,
        };
    }
    let a = f64::from(a_u8) / 255.0;
    let r = srgb_u8_to_linear(rgba[0]) * a;
    let g = srgb_u8_to_linear(rgba[1]) * a;
    let b = srgb_u8_to_linear(rgba[2]) * a;
    let y = REC709_KR * r + REC709_KG * g + REC709_KB * b;
    let sum = r + g + b;
    let red_ratio = if sum > MIN_RGB_SUM_EPS { r / sum } else { 0.0 };
    let red_score = if sum > MIN_RGB_SUM_EPS && red_ratio >= min_red_saturation_ratio {
        RED_SCORE_SCALE * (r - g - b).max(0.0)
    } else {
        0.0
    };
    let uv = if y >= MIN_CHROMATICITY_Y {
        let x = 0.412_456_4 * r + 0.357_576_1 * g + 0.180_437_5 * b;
        let y_xyz = 0.212_672_9 * r + 0.715_152_2 * g + 0.072_175_0 * b;
        let z = 0.019_333_9 * r + 0.119_192_0 * g + 0.950_304_1 * b;
        let denom = x + 15.0 * y_xyz + 3.0 * z;
        if denom > MIN_CHROMATICITY_DENOM {
            Some((4.0 * x / denom, 9.0 * y_xyz / denom))
        } else {
            None
        }
    } else {
        None
    };

    LinearPixel {
        y,
        red_ratio,
        red_score,
        uv,
    }
}

fn validate_sequence_inputs(
    width: u32,
    height: u32,
    fps: f64,
    frames: &[Vec<u8>],
) -> Result<(usize, usize), TimelineError> {
    if width == 0 || height == 0 {
        return Err(TimelineError::InvalidSpec(
            "PSE frame dimensions must be greater than zero".to_string(),
        ));
    }
    if width > MAX_PSE_WIDTH || height > MAX_PSE_HEIGHT {
        return Err(TimelineError::InvalidSpec(format!(
            "PSE frame dimensions exceed maximum {MAX_PSE_WIDTH}x{MAX_PSE_HEIGHT}"
        )));
    }
    if !fps.is_finite() || !(MIN_PSE_FPS..=MAX_PSE_FPS).contains(&fps) {
        return Err(TimelineError::InvalidSpec(format!(
            "PSE fps must be finite and within [{MIN_PSE_FPS}, {MAX_PSE_FPS}]"
        )));
    }
    if frames.is_empty() {
        return Err(TimelineError::InvalidSpec(
            "PSE frame sequence must not be empty".to_string(),
        ));
    }
    if frames.len() > MAX_PSE_FRAMES {
        return Err(TimelineError::InvalidSpec(format!(
            "PSE frame count exceeds maximum {MAX_PSE_FRAMES}"
        )));
    }

    let pixels_per_frame = (width as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| TimelineError::InvalidSpec("PSE frame pixel count overflow".to_string()))?;
    let total_pixels = pixels_per_frame.checked_mul(frames.len()).ok_or_else(|| {
        TimelineError::InvalidSpec("PSE total sequence pixel count overflow".to_string())
    })?;
    if total_pixels > MAX_PSE_TOTAL_PIXELS {
        return Err(TimelineError::InvalidSpec(format!(
            "PSE total pixel count exceeds maximum {MAX_PSE_TOTAL_PIXELS}"
        )));
    }
    let expected_bytes = pixels_per_frame
        .checked_mul(4)
        .ok_or_else(|| TimelineError::InvalidSpec("PSE frame byte length overflow".to_string()))?;

    for (idx, frame) in frames.iter().enumerate() {
        if frame.len() != expected_bytes {
            return Err(TimelineError::InvalidSpec(format!(
                "PSE frame {idx} byte length mismatch: expected {expected_bytes}, got {}",
                frame.len()
            )));
        }
    }

    Ok((pixels_per_frame, expected_bytes))
}

fn push_opposing_event(
    events: &mut Vec<TransitionEvent>,
    last_dir: &mut Option<i8>,
    dir: i8,
    event: TransitionEvent,
) {
    if *last_dir == Some(dir) {
        if let Some(prev) = events.last_mut() {
            prev.area_fraction = prev.area_fraction.max(event.area_fraction);
            prev.peak_metric_a = prev.peak_metric_a.max(event.peak_metric_a);
            prev.peak_metric_b = prev.peak_metric_b.max(event.peak_metric_b);
        }
        return;
    }
    *last_dir = Some(dir);
    events.push(event);
}

fn collect_flash_violations(
    kind: PseViolationKind,
    events: &[TransitionEvent],
    frame_count: usize,
    fps: f64,
    window_frames: usize,
    max_flashes_per_sec: usize,
) -> (f64, Vec<PseViolation>) {
    let fail_transition_threshold = max_flashes_per_sec * 2 + 1;
    let mut peak_rate_hz = 0.0_f64;
    let mut violations: Vec<PseViolation> = Vec::new();
    let mut left = 0usize;
    let mut right = 0usize;

    for w_end in 0..frame_count {
        let w_start = w_end.saturating_sub(window_frames.saturating_sub(1));
        while right < events.len() && events[right].frame_index <= w_end {
            right += 1;
        }
        while left < right && events[left].frame_index < w_start {
            left += 1;
        }

        let count = right - left;
        if count == 0 {
            continue;
        }
        let rate_hz = count as f64 / 2.0;
        if rate_hz > peak_rate_hz {
            peak_rate_hz = rate_hz;
        }

        if count >= fail_transition_threshold {
            let win_slice = &events[left..right];
            let span_start = win_slice[0].frame_index;
            let span_end = win_slice[win_slice.len() - 1].frame_index;
            let mut max_area = 0.0_f64;
            let mut max_a = 0.0_f64;
            let mut max_b = 0.0_f64;
            for ev in win_slice {
                max_area = max_area.max(ev.area_fraction);
                max_a = max_a.max(ev.peak_metric_a);
                max_b = max_b.max(ev.peak_metric_b);
            }

            let merge = violations
                .last()
                .is_some_and(|last| span_start <= last.end_frame.saturating_add(1));
            if merge {
                if let Some(last) = violations.last_mut() {
                    last.end_frame = last.end_frame.max(span_end);
                    last.end_time_sec = clean_f64(last.end_frame as f64 / fps);
                    last.peak_flash_rate_hz = clean_f64(last.peak_flash_rate_hz.max(rate_hz));
                    last.affected_area_fraction =
                        clean_f64(last.affected_area_fraction.max(max_area));
                    match kind {
                        PseViolationKind::GeneralFlash => {
                            last.peak_luminance_delta =
                                clean_f64(last.peak_luminance_delta.max(max_a));
                        }
                        PseViolationKind::SaturatedRedFlash => {
                            last.peak_red_score_delta =
                                clean_f64(last.peak_red_score_delta.max(max_a));
                            last.peak_red_uv_delta = clean_f64(last.peak_red_uv_delta.max(max_b));
                        }
                        PseViolationKind::SpatialPattern => {}
                    }
                }
            } else {
                let (peak_lum, peak_red, peak_uv) = match kind {
                    PseViolationKind::GeneralFlash => (clean_f64(max_a), 0.0, 0.0),
                    PseViolationKind::SaturatedRedFlash => {
                        (0.0, clean_f64(max_a), clean_f64(max_b))
                    }
                    PseViolationKind::SpatialPattern => (0.0, 0.0, 0.0),
                };
                violations.push(PseViolation {
                    kind,
                    start_frame: span_start,
                    end_frame: span_end,
                    start_time_sec: clean_f64(span_start as f64 / fps),
                    end_time_sec: clean_f64(span_end as f64 / fps),
                    peak_flash_rate_hz: clean_f64(rate_hz),
                    affected_area_fraction: clean_f64(max_area.clamp(0.0, 1.0)),
                    peak_luminance_delta: peak_lum,
                    peak_red_score_delta: peak_red,
                    peak_red_uv_delta: peak_uv,
                    stripe_pairs: 0,
                    stripe_contrast: 0.0,
                    stripe_orientation: None,
                });
            }
        }
    }

    (clean_f64(peak_rate_hz), violations)
}

#[derive(Debug, Clone, Copy)]
struct StripeRun {
    start_pos: usize,
    end_pos: usize,
    pairs: usize,
    mean_contrast: f64,
}

fn extract_profile_stripe_runs(
    samples: &[f64],
    min_contrast: f64,
    max_darker: f64,
    min_pairs: usize,
    max_edge_gap: usize,
) -> Vec<StripeRun> {
    if samples.len() < min_pairs * 2 + 1 {
        return Vec::new();
    }

    let min_edges = min_pairs * 2;
    let mut edges: Vec<(usize, f64)> = Vec::new();

    #[derive(Clone, Copy)]
    enum State {
        Unset { min_y: f64, max_y: f64 },
        Rising { high_y: f64 },
        Falling { low_y: f64 },
    }

    let mut state = State::Unset {
        min_y: samples[0],
        max_y: samples[0],
    };

    for (pos, &y) in samples.iter().enumerate().skip(1) {
        match state {
            State::Unset {
                ref mut min_y,
                ref mut max_y,
            } => {
                if y < *min_y {
                    *min_y = y;
                }
                if y > *max_y {
                    *max_y = y;
                }
                let rise = y - *min_y;
                let fall = *max_y - y;
                if rise >= min_contrast && *min_y < max_darker {
                    edges.push((pos, rise));
                    state = State::Rising { high_y: y };
                } else if fall >= min_contrast && y < max_darker {
                    edges.push((pos, fall));
                    state = State::Falling { low_y: y };
                }
            }
            State::Rising { ref mut high_y } => {
                if y >= *high_y {
                    *high_y = y;
                } else {
                    let drop = *high_y - y;
                    if drop >= min_contrast && y < max_darker {
                        edges.push((pos, drop));
                        state = State::Falling { low_y: y };
                    }
                }
            }
            State::Falling { ref mut low_y } => {
                if y <= *low_y {
                    *low_y = y;
                } else {
                    let rise = y - *low_y;
                    if rise >= min_contrast && *low_y < max_darker {
                        edges.push((pos, rise));
                        state = State::Rising { high_y: y };
                    }
                }
            }
        }
    }

    if edges.len() < min_edges {
        return Vec::new();
    }

    let mut runs = Vec::new();
    let mut run_start = 0usize;
    for i in 1..=edges.len() {
        let split = i == edges.len() || edges[i].0.saturating_sub(edges[i - 1].0) > max_edge_gap;
        if split {
            let slice = &edges[run_start..i];
            if slice.len() >= min_edges {
                let first_pos = slice[0].0;
                let last_pos = slice[slice.len() - 1].0;
                let avg_gap = (last_pos - first_pos) as f64 / (slice.len() - 1) as f64;
                let pad = (avg_gap * 0.5).ceil() as usize;
                let sum_contrast: f64 = slice.iter().map(|&(_, c)| c).sum();
                runs.push(StripeRun {
                    start_pos: first_pos.saturating_sub(pad),
                    end_pos: last_pos.saturating_add(pad).min(samples.len() - 1),
                    pairs: slice.len() / 2,
                    mean_contrast: sum_contrast / slice.len() as f64,
                });
            }
            run_start = i;
        }
    }

    runs
}

fn detect_spatial_pattern(
    luma: &[f64],
    width: usize,
    height: usize,
    thresholds: PseThresholds,
) -> (f64, Option<SpatialFrameDetection>) {
    let total_pixels = width * height;
    let total_f = total_pixels as f64;
    let max_edge_gap_x = width.div_ceil(thresholds.min_stripe_pairs).max(2);
    let max_edge_gap_y = height.div_ceil(thresholds.min_stripe_pairs).max(2);
    let max_edge_gap_diag = width
        .max(height)
        .div_ceil(thresholds.min_stripe_pairs)
        .max(2);

    // 1. Vertical stripes (scan rows along X)
    let mut v_mask = vec![false; total_pixels];
    let mut v_pairs = 0usize;
    let mut v_contrast_sum = 0.0_f64;
    let mut v_run_count = 0usize;
    for y in 0..height {
        let row_offset = y * width;
        let row = &luma[row_offset..row_offset + width];
        let runs = extract_profile_stripe_runs(
            row,
            thresholds.min_stripe_contrast,
            thresholds.max_darker_luminance,
            thresholds.min_stripe_pairs,
            max_edge_gap_x,
        );
        for run in runs {
            for flag in &mut v_mask[row_offset + run.start_pos..=row_offset + run.end_pos] {
                *flag = true;
            }
            v_pairs = v_pairs.max(run.pairs);
            v_contrast_sum += run.mean_contrast;
            v_run_count += 1;
        }
    }
    let v_area = (v_mask.iter().filter(|&&b| b).count() as f64 / total_f).clamp(0.0, 1.0);

    // 2. Horizontal stripes (scan columns along Y)
    let mut h_mask = vec![false; total_pixels];
    let mut h_pairs = 0usize;
    let mut h_contrast_sum = 0.0_f64;
    let mut h_run_count = 0usize;
    let mut col_buf = Vec::with_capacity(height);
    for x in 0..width {
        col_buf.clear();
        for y in 0..height {
            col_buf.push(luma[y * width + x]);
        }
        let runs = extract_profile_stripe_runs(
            &col_buf,
            thresholds.min_stripe_contrast,
            thresholds.max_darker_luminance,
            thresholds.min_stripe_pairs,
            max_edge_gap_y,
        );
        for run in runs {
            for y in run.start_pos..=run.end_pos {
                h_mask[y * width + x] = true;
            }
            h_pairs = h_pairs.max(run.pairs);
            h_contrast_sum += run.mean_contrast;
            h_run_count += 1;
        }
    }
    let h_area = (h_mask.iter().filter(|&&b| b).count() as f64 / total_f).clamp(0.0, 1.0);

    // 3. Diagonal stripes (45° and 135° union mask so overlap is never double-counted)
    let mut d_mask = vec![false; total_pixels];
    let mut d_pairs = 0usize;
    let mut d_contrast_sum = 0.0_f64;
    let mut d_run_count = 0usize;
    let max_diag_len = width.min(height);
    let mut diag_buf = Vec::with_capacity(max_diag_len);
    let mut diag_coords: Vec<(usize, usize)> = Vec::with_capacity(max_diag_len);

    // +45° family (x + y = s)
    let num_sums = width + height - 1;
    for s in 0..num_sums {
        diag_buf.clear();
        diag_coords.clear();
        let x_start = s.saturating_sub(height - 1);
        let x_end = s.min(width - 1);
        for x in x_start..=x_end {
            let y = s - x;
            diag_buf.push(luma[y * width + x]);
            diag_coords.push((x, y));
        }
        let runs = extract_profile_stripe_runs(
            &diag_buf,
            thresholds.min_stripe_contrast,
            thresholds.max_darker_luminance,
            thresholds.min_stripe_pairs,
            max_edge_gap_diag,
        );
        for run in runs {
            for &(x, y) in &diag_coords[run.start_pos..=run.end_pos] {
                d_mask[y * width + x] = true;
            }
            d_pairs = d_pairs.max(run.pairs);
            d_contrast_sum += run.mean_contrast;
            d_run_count += 1;
        }
    }

    // -45° family (x - y = d, shifted by height - 1)
    let num_diffs = width + height - 1;
    let shift = (height - 1) as isize;
    for d_idx in 0..num_diffs {
        diag_buf.clear();
        diag_coords.clear();
        let diff = d_idx as isize - shift;
        let x_start = diff.max(0) as usize;
        let x_end = ((height - 1) as isize + diff).min((width - 1) as isize) as usize;
        if x_start <= x_end {
            for x in x_start..=x_end {
                let y = (x as isize - diff) as usize;
                diag_buf.push(luma[y * width + x]);
                diag_coords.push((x, y));
            }
        }
        let runs = extract_profile_stripe_runs(
            &diag_buf,
            thresholds.min_stripe_contrast,
            thresholds.max_darker_luminance,
            thresholds.min_stripe_pairs,
            max_edge_gap_diag,
        );
        for run in runs {
            for &(x, y) in &diag_coords[run.start_pos..=run.end_pos] {
                d_mask[y * width + x] = true;
            }
            d_pairs = d_pairs.max(run.pairs);
            d_contrast_sum += run.mean_contrast;
            d_run_count += 1;
        }
    }
    let d_area = (d_mask.iter().filter(|&&b| b).count() as f64 / total_f).clamp(0.0, 1.0);

    let candidates = [
        (
            StripeOrientation::Vertical,
            v_area,
            v_pairs,
            if v_run_count > 0 {
                v_contrast_sum / v_run_count as f64
            } else {
                0.0
            },
        ),
        (
            StripeOrientation::Horizontal,
            h_area,
            h_pairs,
            if h_run_count > 0 {
                h_contrast_sum / h_run_count as f64
            } else {
                0.0
            },
        ),
        (
            StripeOrientation::Diagonal,
            d_area,
            d_pairs,
            if d_run_count > 0 {
                d_contrast_sum / d_run_count as f64
            } else {
                0.0
            },
        ),
    ];

    // Diagonal gratings cross both X and Y axes; prefer Diagonal when both axes
    // saturate and the diagonal direction carries strictly higher pair frequency.
    let mut best = candidates[0];
    for &cand in &candidates[1..] {
        if cand.1 > best.1 {
            best = cand;
        }
    }
    let diag = candidates[2];
    if v_area >= thresholds.min_stripe_area_fraction
        && h_area >= thresholds.min_stripe_area_fraction
        && diag.1 >= thresholds.min_stripe_area_fraction
        && diag.2 > v_pairs.max(h_pairs).saturating_add(1)
    {
        best = diag;
    }

    let max_area = clean_f64(best.1);
    if max_area >= thresholds.min_stripe_area_fraction && best.2 >= thresholds.min_stripe_pairs {
        (
            max_area,
            Some(SpatialFrameDetection {
                orientation: best.0,
                area_fraction: max_area,
                max_pairs: best.2,
                contrast: clean_f64(best.3),
            }),
        )
    } else {
        (max_area, None)
    }
}

/// Analyzes an RGBA8 frame sequence against the specified broadcast safety profile.
///
/// Frames must be non-empty, uniform in byte length (`width * height * 4`),
/// finite in `fps` within `[1.0, 240.0]`, and within global pixel budgets.
/// Straight Alpha pixels with `alpha == 0` never leak hidden RGB values.
pub fn analyze_sequence(
    frames: &[Vec<u8>],
    width: u32,
    height: u32,
    fps: f64,
    profile: PseStandardProfile,
) -> Result<PseAnalysisReport, TimelineError> {
    let (pixels_per_frame, _expected_bytes) = validate_sequence_inputs(width, height, fps, frames)?;
    let thresholds = profile.thresholds();
    let window_frames = (fps.ceil() as usize).max(1);
    let w = width as usize;
    let h = height as usize;

    let mut ref_y = vec![0.0_f64; pixels_per_frame];
    let mut ref_red_rgb = vec![
        LinearPixel {
            y: 0.0,
            red_ratio: 0.0,
            red_score: 0.0,
            uv: None,
        };
        pixels_per_frame
    ];
    let mut curr_pixels = Vec::with_capacity(pixels_per_frame);
    let mut curr_luma = Vec::with_capacity(pixels_per_frame);

    let mut lum_events: Vec<TransitionEvent> = Vec::new();
    let mut last_lum_dir: Option<i8> = None;

    let mut red_events: Vec<TransitionEvent> = Vec::new();
    let mut last_red_dir: Option<i8> = None;

    let mut spatial_violations: Vec<PseViolation> = Vec::new();
    let mut max_stripe_area = 0.0_f64;

    for (frame_idx, frame) in frames.iter().enumerate() {
        curr_pixels.clear();
        curr_luma.clear();
        for chunk in frame.as_chunks::<4>().0 {
            let px = decode_pixel_over_black(chunk, thresholds.min_red_saturation_ratio);
            curr_luma.push(px.y);
            curr_pixels.push(px);
        }

        // Spatial pattern check runs on every frame including single-frame sequences.
        let (frame_stripe_area, spatial_det) = detect_spatial_pattern(&curr_luma, w, h, thresholds);
        if frame_stripe_area > max_stripe_area {
            max_stripe_area = frame_stripe_area;
        }
        if let Some(det) = spatial_det {
            let merge = spatial_violations
                .last()
                .is_some_and(|last| frame_idx <= last.end_frame.saturating_add(1));
            if merge {
                if let Some(last) = spatial_violations.last_mut() {
                    last.end_frame = frame_idx;
                    last.end_time_sec = clean_f64(frame_idx as f64 / fps);
                    if det.area_fraction > last.affected_area_fraction {
                        last.affected_area_fraction = det.area_fraction;
                        last.stripe_orientation = Some(det.orientation);
                    }
                    last.stripe_pairs = last.stripe_pairs.max(det.max_pairs);
                    last.stripe_contrast = clean_f64(last.stripe_contrast.max(det.contrast));
                }
            } else {
                spatial_violations.push(PseViolation {
                    kind: PseViolationKind::SpatialPattern,
                    start_frame: frame_idx,
                    end_frame: frame_idx,
                    start_time_sec: clean_f64(frame_idx as f64 / fps),
                    end_time_sec: clean_f64(frame_idx as f64 / fps),
                    peak_flash_rate_hz: 0.0,
                    affected_area_fraction: det.area_fraction,
                    peak_luminance_delta: 0.0,
                    peak_red_score_delta: 0.0,
                    peak_red_uv_delta: 0.0,
                    stripe_pairs: det.max_pairs,
                    stripe_contrast: det.contrast,
                    stripe_orientation: Some(det.orientation),
                });
            }
        }

        if frame_idx == 0 {
            ref_y.copy_from_slice(&curr_luma);
            ref_red_rgb.copy_from_slice(&curr_pixels);
            continue;
        }

        // General luminance flash check (independent reference ref_y)
        let mut lum_pos = 0usize;
        let mut lum_neg = 0usize;
        let mut lum_peak_pos = 0.0_f64;
        let mut lum_peak_neg = 0.0_f64;
        for (&curr, &rf) in curr_luma.iter().zip(ref_y.iter()) {
            let delta = curr - rf;
            let abs_d = delta.abs();
            if abs_d >= thresholds.min_luminance_delta
                && curr.min(rf) < thresholds.max_darker_luminance
            {
                if delta > 0.0 {
                    lum_pos += 1;
                    if abs_d > lum_peak_pos {
                        lum_peak_pos = abs_d;
                    }
                } else {
                    lum_neg += 1;
                    if abs_d > lum_peak_neg {
                        lum_peak_neg = abs_d;
                    }
                }
            }
        }
        let lum_pos_frac = lum_pos as f64 / pixels_per_frame as f64;
        let lum_neg_frac = lum_neg as f64 / pixels_per_frame as f64;
        if lum_pos_frac >= thresholds.min_area_fraction
            || lum_neg_frac >= thresholds.min_area_fraction
        {
            let (dir, frac, peak_d) = if lum_pos >= lum_neg {
                (1_i8, lum_pos_frac, lum_peak_pos)
            } else {
                (-1_i8, lum_neg_frac, lum_peak_neg)
            };
            push_opposing_event(
                &mut lum_events,
                &mut last_lum_dir,
                dir,
                TransitionEvent {
                    frame_index: frame_idx,
                    area_fraction: frac.clamp(0.0, 1.0),
                    peak_metric_a: peak_d,
                    peak_metric_b: 0.0,
                },
            );
            ref_y.copy_from_slice(&curr_luma);
        }

        // Saturated red flash check (independent reference ref_red_rgb)
        let mut red_pos = 0usize;
        let mut red_neg = 0usize;
        let mut red_peak_score_pos = 0.0_f64;
        let mut red_peak_score_neg = 0.0_f64;
        let mut red_peak_uv_pos = 0.0_f64;
        let mut red_peak_uv_neg = 0.0_f64;
        for (curr, rf) in curr_pixels.iter().zip(ref_red_rgb.iter()) {
            let curr_is_sat_red = curr.red_ratio >= thresholds.min_red_saturation_ratio
                && curr.y >= MIN_CHROMATICITY_Y;
            let ref_is_sat_red =
                rf.red_ratio >= thresholds.min_red_saturation_ratio && rf.y >= MIN_CHROMATICITY_Y;
            if !curr_is_sat_red && !ref_is_sat_red {
                continue;
            }
            let score_delta = (curr.red_score - rf.red_score).abs();
            let uv_delta = match (curr.uv, rf.uv) {
                (Some((u1, v1)), Some((u0, v0))) => (u1 - u0).hypot(v1 - v0),
                _ => 0.0,
            };
            if score_delta >= thresholds.min_red_transition_score
                || uv_delta >= thresholds.min_red_uv_delta
            {
                let dir = if (curr.red_score - rf.red_score).abs() > 0.0 {
                    if curr.red_score > rf.red_score {
                        1_i8
                    } else {
                        -1_i8
                    }
                } else if curr.red_ratio >= rf.red_ratio {
                    1_i8
                } else {
                    -1_i8
                };
                if dir > 0 {
                    red_pos += 1;
                    red_peak_score_pos = red_peak_score_pos.max(score_delta);
                    red_peak_uv_pos = red_peak_uv_pos.max(uv_delta);
                } else {
                    red_neg += 1;
                    red_peak_score_neg = red_peak_score_neg.max(score_delta);
                    red_peak_uv_neg = red_peak_uv_neg.max(uv_delta);
                }
            }
        }
        let red_pos_frac = red_pos as f64 / pixels_per_frame as f64;
        let red_neg_frac = red_neg as f64 / pixels_per_frame as f64;
        if red_pos_frac >= thresholds.min_area_fraction
            || red_neg_frac >= thresholds.min_area_fraction
        {
            let (dir, frac, peak_s, peak_u) = if red_pos >= red_neg {
                (1_i8, red_pos_frac, red_peak_score_pos, red_peak_uv_pos)
            } else {
                (-1_i8, red_neg_frac, red_peak_score_neg, red_peak_uv_neg)
            };
            push_opposing_event(
                &mut red_events,
                &mut last_red_dir,
                dir,
                TransitionEvent {
                    frame_index: frame_idx,
                    area_fraction: frac.clamp(0.0, 1.0),
                    peak_metric_a: peak_s,
                    peak_metric_b: peak_u,
                },
            );
            ref_red_rgb.copy_from_slice(&curr_pixels);
        }
    }

    let (peak_general_flash_rate_hz, mut violations) = collect_flash_violations(
        PseViolationKind::GeneralFlash,
        &lum_events,
        frames.len(),
        fps,
        window_frames,
        thresholds.max_flashes_per_sec,
    );
    let (peak_red_flash_rate_hz, red_violations) = collect_flash_violations(
        PseViolationKind::SaturatedRedFlash,
        &red_events,
        frames.len(),
        fps,
        window_frames,
        thresholds.max_flashes_per_sec,
    );
    violations.extend(red_violations);
    violations.extend(spatial_violations);
    violations.sort_by_key(|v| (v.start_frame, v.end_frame, v.kind as u8));

    let passed = violations.is_empty();
    Ok(PseAnalysisReport {
        profile,
        width,
        height,
        fps: clean_f64(fps),
        frame_count: frames.len(),
        window_frames,
        passed,
        peak_general_flash_rate_hz,
        peak_red_flash_rate_hz,
        max_stripe_area_fraction: clean_f64(max_stripe_area.clamp(0.0, 1.0)),
        violations,
    })
}

/// Applies separable box blur in premultiplied linear RGB space while
/// preserving every pixel's exact original alpha byte and leaving `alpha == 0`
/// pixels untouched.
fn apply_spatial_mitigation_to_frame(
    frame: &[u8],
    width: usize,
    height: usize,
    radius: usize,
    contrast_keep: f64,
) -> Vec<u8> {
    let pixel_count = width * height;
    let mut pr = vec![0.0_f64; pixel_count];
    let mut pg = vec![0.0_f64; pixel_count];
    let mut pb = vec![0.0_f64; pixel_count];
    let mut alphas = vec![0.0_f64; pixel_count];
    let mut mean_r = 0.0_f64;
    let mut mean_g = 0.0_f64;
    let mut mean_b = 0.0_f64;
    let mut active_weight = 0.0_f64;

    for (i, chunk) in frame.as_chunks::<4>().0.iter().enumerate() {
        let a_u8 = chunk[3];
        if a_u8 == 0 {
            continue;
        }
        let a = f64::from(a_u8) / 255.0;
        let rl = srgb_u8_to_linear(chunk[0]);
        let gl = srgb_u8_to_linear(chunk[1]);
        let bl = srgb_u8_to_linear(chunk[2]);
        pr[i] = rl * a;
        pg[i] = gl * a;
        pb[i] = bl * a;
        alphas[i] = a;
        mean_r += rl * a;
        mean_g += gl * a;
        mean_b += bl * a;
        active_weight += a;
    }

    if active_weight > 0.0 {
        mean_r /= active_weight;
        mean_g /= active_weight;
        mean_b /= active_weight;
    }

    // Horizontal pass
    let mut tr = vec![0.0_f64; pixel_count];
    let mut tg = vec![0.0_f64; pixel_count];
    let mut tb = vec![0.0_f64; pixel_count];
    let mut ta = vec![0.0_f64; pixel_count];
    for y in 0..height {
        let row = y * width;
        for x in 0..width {
            let x0 = x.saturating_sub(radius);
            let x1 = x.saturating_add(radius).min(width - 1);
            let mut sr = 0.0;
            let mut sg = 0.0;
            let mut sb = 0.0;
            let mut sa = 0.0;
            for sx in x0..=x1 {
                let idx = row + sx;
                sr += pr[idx];
                sg += pg[idx];
                sb += pb[idx];
                sa += alphas[idx];
            }
            let out_idx = row + x;
            tr[out_idx] = sr;
            tg[out_idx] = sg;
            tb[out_idx] = sb;
            ta[out_idx] = sa;
        }
    }

    // Vertical pass + contrast compression around frame mean luminance
    let mut out = frame.to_vec();
    for y in 0..height {
        for x in 0..width {
            let idx = y * width + x;
            let a_u8 = frame[idx * 4 + 3];
            if a_u8 == 0 {
                continue;
            }
            let y0 = y.saturating_sub(radius);
            let y1 = y.saturating_add(radius).min(height - 1);
            let mut sr = 0.0;
            let mut sg = 0.0;
            let mut sb = 0.0;
            let mut sa = 0.0;
            for sy in y0..=y1 {
                let sidx = sy * width + x;
                sr += tr[sidx];
                sg += tg[sidx];
                sb += tb[sidx];
                sa += ta[sidx];
            }
            let (br, bg, bb) = if sa > 1e-9 {
                (sr / sa, sg / sa, sb / sa)
            } else {
                (mean_r, mean_g, mean_b)
            };
            let out_r = mean_r + (br - mean_r) * contrast_keep;
            let out_g = mean_g + (bg - mean_g) * contrast_keep;
            let out_b = mean_b + (bb - mean_b) * contrast_keep;
            let byte_idx = idx * 4;
            out[byte_idx] = linear_to_srgb_u8(out_r);
            out[byte_idx + 1] = linear_to_srgb_u8(out_g);
            out[byte_idx + 2] = linear_to_srgb_u8(out_b);
            out[byte_idx + 3] = a_u8;
        }
    }
    out
}

/// Luminance-preserving selective desaturation for saturated red pixels.
fn apply_red_desaturation_to_frame(
    frame: &[u8],
    min_red_saturation_ratio: f64,
    mix: f64,
) -> Vec<u8> {
    let mut out = frame.to_vec();
    let trigger_ratio = min_red_saturation_ratio * RED_DESAT_PROXIMITY_FACTOR;
    for chunk in out.as_chunks_mut::<4>().0 {
        let a_u8 = chunk[3];
        if a_u8 == 0 {
            continue;
        }
        let rl = srgb_u8_to_linear(chunk[0]);
        let gl = srgb_u8_to_linear(chunk[1]);
        let bl = srgb_u8_to_linear(chunk[2]);
        let sum = rl + gl + bl;
        if sum <= MIN_RGB_SUM_EPS || (rl / sum) < trigger_ratio {
            continue;
        }
        let y = REC709_KR * rl + REC709_KG * gl + REC709_KB * bl;
        let nr = rl + (y - rl) * mix;
        let ng = gl + (y - gl) * mix;
        let nb = bl + (y - bl) * mix;
        chunk[0] = linear_to_srgb_u8(nr);
        chunk[1] = linear_to_srgb_u8(ng);
        chunk[2] = linear_to_srgb_u8(nb);
        chunk[3] = a_u8;
    }
    out
}

/// Computes per-pixel temporal mean linear RGB across `[start..=end]` and blends
/// each frame in that span toward it, preserving the span's mean brightness and
/// keeping all alpha bytes untouched.
fn apply_general_flash_mitigation_to_span(
    frames: &mut [Vec<u8>],
    start: usize,
    end: usize,
    pixels_per_frame: usize,
    blend_strength: f64,
) {
    let span_len = end - start + 1;
    let mut sum_r = vec![0.0_f64; pixels_per_frame];
    let mut sum_g = vec![0.0_f64; pixels_per_frame];
    let mut sum_b = vec![0.0_f64; pixels_per_frame];
    let mut weights = vec![0.0_f64; pixels_per_frame];

    for frame in &frames[start..=end] {
        for (i, chunk) in frame.as_chunks::<4>().0.iter().enumerate() {
            let a_u8 = chunk[3];
            if a_u8 == 0 {
                continue;
            }
            let a = f64::from(a_u8) / 255.0;
            sum_r[i] += srgb_u8_to_linear(chunk[0]) * a;
            sum_g[i] += srgb_u8_to_linear(chunk[1]) * a;
            sum_b[i] += srgb_u8_to_linear(chunk[2]) * a;
            weights[i] += a;
        }
    }

    let _ = span_len;
    for frame in &mut frames[start..=end] {
        for (i, chunk) in frame.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            let a_u8 = chunk[3];
            if a_u8 == 0 || weights[i] <= MIN_RGB_SUM_EPS {
                continue;
            }
            let mr = sum_r[i] / weights[i];
            let mg = sum_g[i] / weights[i];
            let mb = sum_b[i] / weights[i];
            let rl = srgb_u8_to_linear(chunk[0]);
            let gl = srgb_u8_to_linear(chunk[1]);
            let bl = srgb_u8_to_linear(chunk[2]);
            chunk[0] = linear_to_srgb_u8(rl + (mr - rl) * blend_strength);
            chunk[1] = linear_to_srgb_u8(gl + (mg - gl) * blend_strength);
            chunk[2] = linear_to_srgb_u8(bl + (mb - bl) * blend_strength);
            chunk[3] = a_u8;
        }
    }
}

fn collect_merged_spans(
    violations: &[PseViolation],
    kind: PseViolationKind,
) -> Vec<(usize, usize)> {
    let mut spans: Vec<(usize, usize)> = violations
        .iter()
        .filter(|v| v.kind == kind)
        .map(|v| (v.start_frame, v.end_frame))
        .collect();
    spans.sort_unstable();
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for (s, e) in spans {
        if let Some(last) = merged.last_mut() {
            if s <= last.1.saturating_add(1) {
                last.1 = last.1.max(e);
                continue;
            }
        }
        merged.push((s, e));
    }
    merged
}

/// Selectively mitigates PSE violations in an RGBA8 frame sequence and re-analyzes
/// the quantized output frames after each pass.
///
/// Safe sequences return an exact bit-identical copy with zero modified frames
/// and zero passes executed. Only frames within violation spans reported in the
/// initial analysis are modified; all alpha bytes are preserved identically.
/// If `max_mitigation_passes` is reached before zero violations are attained,
/// this returns `Ok` with `converged: false` and the exact residual `report_after`.
pub fn mitigate_sequence(
    frames: &[Vec<u8>],
    width: u32,
    height: u32,
    fps: f64,
    profile: PseStandardProfile,
) -> Result<PseMitigationResult, TimelineError> {
    let (pixels_per_frame, _expected_bytes) = validate_sequence_inputs(width, height, fps, frames)?;
    let report_before = analyze_sequence(frames, width, height, fps, profile)?;
    if report_before.violations.is_empty() {
        return Ok(PseMitigationResult {
            frames: frames.to_vec(),
            report_after: report_before.clone(),
            report_before,
            modified_frame_indices: Vec::new(),
            changed_pixel_count: 0,
            passes_executed: 0,
            converged: true,
        });
    }

    let thresholds = profile.thresholds();
    let w = width as usize;
    let h = height as usize;
    let mut working = frames.to_vec();
    let mut current_report = report_before.clone();
    let mut passes_executed = 0usize;

    let allowed_red_spans = collect_merged_spans(
        &report_before.violations,
        PseViolationKind::SaturatedRedFlash,
    );
    let allowed_flash_spans =
        collect_merged_spans(&report_before.violations, PseViolationKind::GeneralFlash);
    let allowed_spatial_spans =
        collect_merged_spans(&report_before.violations, PseViolationKind::SpatialPattern);

    for pass in 0..thresholds.max_mitigation_passes {
        if current_report.violations.is_empty() {
            break;
        }
        passes_executed += 1;

        let active_red = current_report
            .violations
            .iter()
            .any(|v| v.kind == PseViolationKind::SaturatedRedFlash);
        let active_flash = current_report
            .violations
            .iter()
            .any(|v| v.kind == PseViolationKind::GeneralFlash);
        let active_spatial = current_report
            .violations
            .iter()
            .any(|v| v.kind == PseViolationKind::SpatialPattern);

        // 1. Saturated red selective luminance-preserving desaturation
        if active_red {
            let mix = (0.55 + 0.12 * pass as f64).min(1.0);
            for &(s, e) in &allowed_red_spans {
                for frame in &mut working[s..=e] {
                    *frame = apply_red_desaturation_to_frame(
                        frame,
                        thresholds.min_red_saturation_ratio,
                        mix,
                    );
                }
            }
        }

        // 2. General flash temporal mean blending within violation span only
        if active_flash {
            let blend = (0.60 + 0.12 * pass as f64).min(1.0);
            for &(s, e) in &allowed_flash_spans {
                apply_general_flash_mitigation_to_span(&mut working, s, e, pixels_per_frame, blend);
            }
        }

        // 3. Spatial stripe separable low-pass blur + progressive contrast compression
        if active_spatial {
            let radius = (2 + pass * 2).min(w.max(h));
            let contrast_keep = if pass == 0 {
                0.70
            } else {
                (0.45_f64).powi(pass as i32)
            };
            for &(s, e) in &allowed_spatial_spans {
                for frame in &mut working[s..=e] {
                    *frame = apply_spatial_mitigation_to_frame(frame, w, h, radius, contrast_keep);
                }
            }
        }

        current_report = analyze_sequence(&working, width, height, fps, profile)?;
    }

    let mut modified_frame_indices = Vec::new();
    let mut changed_pixel_count = 0u64;
    for (idx, (orig, mitigated)) in frames.iter().zip(working.iter()).enumerate() {
        let mut frame_changed = false;
        for (op, mp) in orig
            .as_chunks::<4>()
            .0
            .iter()
            .zip(mitigated.as_chunks::<4>().0.iter())
        {
            if op != mp {
                changed_pixel_count += 1;
                frame_changed = true;
            }
        }
        if frame_changed {
            modified_frame_indices.push(idx);
        }
    }

    let converged = current_report.violations.is_empty();
    Ok(PseMitigationResult {
        frames: working,
        report_before,
        report_after: current_report,
        modified_frame_indices,
        changed_pixel_count,
        passes_executed,
        converged,
    })
}
