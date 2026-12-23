//! Pure-domain export comparison request/response contracts, round-trip quality metrics
//! (PSNR, 8x8 local luma SSIM, max pixel error, pixel-based alpha retention/loss),
//! budget filtering, candidate recommendation, and RFC 4648 base64 encoding.

use serde::{Deserialize, Serialize};

use super::{ImageExportFormat, RenderError};

/// Finite upper bound reported for `psnr_db` on exact round-trip matches (no `Infinity`/`NaN`).
pub const MAX_FINITE_PSNR_DB: f64 = 99.0;
/// Mean alpha absolute error threshold over `src_a < 255` pixels above which alpha is considered lost.
const ALPHA_LOSS_MEAN_ERROR_THRESHOLD: f64 = 16.0;
/// Fraction of fully transparent (`src_a == 0`) pixels turned opaque (`dec_a >= 250`) indicating alpha loss.
const ALPHA_LOSS_TRANSPARENT_COLLAPSE_RATIO: f64 = 0.90;
/// Tie-breaker epsilon for SSIM comparisons when selecting the recommended candidate.
const SSIM_TIE_EPSILON: f64 = 1e-6;
/// Tie-breaker epsilon for PSNR (dB) comparisons when selecting the recommended candidate.
const PSNR_TIE_EPSILON: f64 = 0.01;
/// Default JPEG quality used in the standard comparison candidate set.
pub const DEFAULT_JPEG_QUALITY: u8 = 85;
/// Default AVIF quality when omitted.
pub const DEFAULT_AVIF_QUALITY: u8 = 80;
/// Default AVIF speed (`1..=10`) when omitted.
pub const DEFAULT_AVIF_SPEED: u8 = 6;

/// Rectangular crop region used to evaluate both objective metrics and preview PNGs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompareCropRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

impl CompareCropRect {
    pub fn full_canvas(width: u32, height: u32) -> Self {
        Self {
            x: 0,
            y: 0,
            width,
            height,
        }
    }

    pub fn validate_within(
        &self,
        canvas_width: u32,
        canvas_height: u32,
    ) -> Result<(), RenderError> {
        if self.width == 0 || self.height == 0 {
            return Err(RenderError::InvalidRequest(
                "Compare crop width and height must be positive".to_string(),
            ));
        }
        let end_x = self.x.checked_add(self.width).ok_or_else(|| {
            RenderError::InvalidRequest("Compare crop x + width overflows u32".to_string())
        })?;
        let end_y = self.y.checked_add(self.height).ok_or_else(|| {
            RenderError::InvalidRequest("Compare crop y + height overflows u32".to_string())
        })?;
        if end_x > canvas_width || end_y > canvas_height {
            return Err(RenderError::InvalidRequest(format!(
                "Compare crop ({}, {}, {}x{}) exceeds canvas bounds {}x{}",
                self.x, self.y, self.width, self.height, canvas_width, canvas_height
            )));
        }
        Ok(())
    }
}

/// Specification for one export candidate inside a parallel comparison run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExportCandidateSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub format: ImageExportFormat,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quality: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speed: Option<u8>,
}

impl ExportCandidateSpec {
    pub fn validate(&self) -> Result<(), RenderError> {
        if let Some(q) = self.quality {
            if !(1..=100).contains(&q) {
                return Err(RenderError::InvalidRequest(format!(
                    "Candidate quality must be between 1 and 100 (got {q})"
                )));
            }
        }
        if let Some(s) = self.speed {
            if !(1..=10).contains(&s) {
                return Err(RenderError::InvalidRequest(format!(
                    "Candidate speed must be between 1 and 10 (got {s})"
                )));
            }
        }
        Ok(())
    }

    pub fn resolved_label(&self) -> String {
        if let Some(custom) = self
            .label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return custom.to_string();
        }
        match self.format {
            ImageExportFormat::Png => "PNG (lossless)".to_string(),
            ImageExportFormat::Webp => "WebP (lossless)".to_string(),
            ImageExportFormat::Jpeg => {
                format!("JPEG q={}", self.quality.unwrap_or(90))
            }
            ImageExportFormat::Avif => {
                format!("AVIF q={}", self.quality.unwrap_or(DEFAULT_AVIF_QUALITY))
            }
        }
    }

    pub fn format_extension(&self) -> &'static str {
        match self.format {
            ImageExportFormat::Png => "png",
            ImageExportFormat::Webp => "webp",
            ImageExportFormat::Jpeg => "jpg",
            ImageExportFormat::Avif => "avif",
        }
    }

    pub fn quality_applied(&self) -> bool {
        matches!(
            self.format,
            ImageExportFormat::Jpeg | ImageExportFormat::Avif
        )
    }

    pub fn speed_applied(&self) -> bool {
        matches!(self.format, ImageExportFormat::Avif)
    }
}

/// Honest default candidate set reflecting the actual encoders compiled in Shitateya
/// (`image-webp` is currently lossless-only, so it is explicitly labeled `WebP (lossless)`).
pub fn default_export_candidates() -> Vec<ExportCandidateSpec> {
    vec![
        ExportCandidateSpec {
            label: Some("PNG (lossless)".to_string()),
            format: ImageExportFormat::Png,
            quality: None,
            speed: None,
        },
        ExportCandidateSpec {
            label: Some("WebP (lossless)".to_string()),
            format: ImageExportFormat::Webp,
            quality: None,
            speed: None,
        },
        ExportCandidateSpec {
            label: Some("JPEG q=85".to_string()),
            format: ImageExportFormat::Jpeg,
            quality: Some(DEFAULT_JPEG_QUALITY),
            speed: None,
        },
        ExportCandidateSpec {
            label: Some("AVIF q=60".to_string()),
            format: ImageExportFormat::Avif,
            quality: Some(60),
            speed: Some(DEFAULT_AVIF_SPEED),
        },
        ExportCandidateSpec {
            label: Some("AVIF q=75".to_string()),
            format: ImageExportFormat::Avif,
            quality: Some(75),
            speed: Some(DEFAULT_AVIF_SPEED),
        },
        ExportCandidateSpec {
            label: Some("AVIF q=85".to_string()),
            format: ImageExportFormat::Avif,
            quality: Some(85),
            speed: Some(DEFAULT_AVIF_SPEED),
        },
    ]
}

fn default_true() -> bool {
    true
}

/// Request payload for `compare_image_export_candidates`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExportComparisonRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub candidates: Option<Vec<ExportCandidateSpec>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_max_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crop: Option<CompareCropRect>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub require_alpha: Option<bool>,
    #[serde(default = "default_true")]
    pub include_preview_base64: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub out_dir: Option<String>,
}

impl Default for ExportComparisonRequest {
    fn default() -> Self {
        Self {
            candidates: None,
            target_max_bytes: None,
            crop: None,
            require_alpha: None,
            include_preview_base64: true,
            out_dir: None,
        }
    }
}

impl ExportComparisonRequest {
    /// Resolves and validates candidate specs up front before any encoding or disk I/O.
    pub fn resolve_and_validate_candidates(
        &self,
        canvas_width: u32,
        canvas_height: u32,
    ) -> Result<(Vec<ExportCandidateSpec>, CompareCropRect), RenderError> {
        if canvas_width == 0 || canvas_height == 0 {
            return Err(RenderError::InvalidRequest(
                "Canvas dimensions must be positive for export comparison".to_string(),
            ));
        }
        let crop = match self.crop {
            Some(rect) => {
                rect.validate_within(canvas_width, canvas_height)?;
                rect
            }
            None => CompareCropRect::full_canvas(canvas_width, canvas_height),
        };
        let candidates = match self.candidates.as_ref() {
            Some(list) if list.is_empty() => {
                return Err(RenderError::InvalidRequest(
                    "Export comparison candidates list must not be empty".to_string(),
                ));
            }
            Some(list) => list.clone(),
            None => default_export_candidates(),
        };
        for candidate in &candidates {
            candidate.validate()?;
        }
        Ok((candidates, crop))
    }
}

/// Measured round-trip metrics for a single candidate export.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExportCandidateMetrics {
    pub index: usize,
    pub label: String,
    pub format: ImageExportFormat,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quality: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speed: Option<u8>,
    pub quality_applied: bool,
    pub speed_applied: bool,
    pub byte_size: u64,
    pub savings_vs_png_percent: f64,
    pub within_target_budget: bool,
    pub psnr_db: f64,
    pub ssim: f64,
    pub max_pixel_error: u8,
    pub source_has_alpha: bool,
    pub alpha_match_rate: f64,
    pub alpha_lost: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_png_base64: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_output_path: Option<String>,
}

/// Aggregate result returned by `compare_image_export_candidates`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExportComparisonResult {
    pub width: u32,
    pub height: u32,
    pub compared_region: CompareCropRect,
    pub source_has_alpha: bool,
    pub require_alpha_effective: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_max_bytes: Option<u64>,
    pub baseline_png_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recommended_index: Option<usize>,
    pub candidates: Vec<ExportCandidateMetrics>,
}

/// Objective round-trip comparison metrics between two equal-sized RGBA8 buffers.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RoundtripMetrics {
    pub psnr_db: f64,
    pub ssim: f64,
    pub max_pixel_error: u8,
    pub source_has_alpha: bool,
    pub alpha_match_rate: f64,
    pub alpha_lost: bool,
}

/// Crops a tight straight-alpha RGBA8 buffer to `rect`.
pub fn crop_rgba8(
    rgba: &[u8],
    width: u32,
    height: u32,
    rect: CompareCropRect,
) -> Result<Vec<u8>, RenderError> {
    rect.validate_within(width, height)?;
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| RenderError::InvalidRequest("Source buffer size overflow".to_string()))?;
    if rgba.len() != expected {
        return Err(RenderError::InvalidRequest(format!(
            "Source RGBA buffer length {} does not match {}x{} ({expected})",
            rgba.len(),
            width,
            height
        )));
    }
    if rect.x == 0 && rect.y == 0 && rect.width == width && rect.height == height {
        return Ok(rgba.to_vec());
    }

    let stride = (width as usize) * 4;
    let row_bytes = (rect.width as usize) * 4;
    let mut out = Vec::with_capacity(row_bytes * (rect.height as usize));
    for dy in 0..(rect.height as usize) {
        let src_start = ((rect.y as usize) + dy) * stride + (rect.x as usize) * 4;
        out.extend_from_slice(&rgba[src_start..src_start + row_bytes]);
    }
    Ok(out)
}

/// Evaluates PSNR, 8x8 local premultiplied-luma SSIM, max pixel error, and
/// pixel-based alpha retention/loss between equal-sized RGBA8 buffers.
pub fn evaluate_roundtrip_metrics(
    src_rgba: &[u8],
    dec_rgba: &[u8],
    width: u32,
    height: u32,
) -> Result<RoundtripMetrics, RenderError> {
    let pixel_count = (width as usize)
        .checked_mul(height as usize)
        .filter(|&n| n > 0)
        .ok_or_else(|| {
            RenderError::InvalidRequest("Comparison dimensions must be positive".to_string())
        })?;
    let expected_len = pixel_count
        .checked_mul(4)
        .ok_or_else(|| RenderError::InvalidRequest("Comparison buffer overflow".to_string()))?;
    if src_rgba.len() != expected_len || dec_rgba.len() != expected_len {
        return Err(RenderError::InvalidRequest(
            "Source and decoded RGBA8 buffers must have identical expected dimensions".to_string(),
        ));
    }

    let mut sum_sq_err = 0.0_f64;
    let mut max_err: u8 = 0;
    let mut sum_alpha_abs_err: u64 = 0;
    let mut source_has_alpha = false;
    let mut decoded_all_opaque = true;
    let mut src_transparent_count: u64 = 0;
    let mut src_transparent_alpha_err_sum: u64 = 0;
    let mut src_zero_alpha_count: u64 = 0;
    let mut src_zero_turned_opaque_count: u64 = 0;

    for (src, dec) in src_rgba
        .as_chunks::<4>()
        .0
        .iter()
        .zip(dec_rgba.as_chunks::<4>().0.iter())
    {
        let sa = src[3];
        let da = dec[3];
        if sa < 255 {
            source_has_alpha = true;
            src_transparent_count += 1;
            src_transparent_alpha_err_sum += u64::from(sa.abs_diff(da));
        }
        if da < 255 {
            decoded_all_opaque = false;
        }
        if sa == 0 {
            src_zero_alpha_count += 1;
            if da >= 250 {
                src_zero_turned_opaque_count += 1;
            }
        }
        let da_err = sa.abs_diff(da);
        sum_alpha_abs_err += u64::from(da_err);
        max_err = max_err.max(da_err);
        sum_sq_err += f64::from(da_err) * f64::from(da_err);

        // When both pixels are completely transparent, hidden RGB payload does not affect rendering.
        if !(sa == 0 && da == 0) {
            for ch in 0..3 {
                let err = src[ch].abs_diff(dec[ch]);
                max_err = max_err.max(err);
                sum_sq_err += f64::from(err) * f64::from(err);
            }
        }
    }

    let mse = sum_sq_err / ((pixel_count * 4) as f64);
    let psnr_db = if mse <= 0.0 {
        MAX_FINITE_PSNR_DB
    } else {
        (10.0 * ((255.0_f64 * 255.0_f64) / mse).log10()).clamp(0.0, MAX_FINITE_PSNR_DB)
    };

    let ssim = if mse <= 0.0 {
        1.0
    } else {
        compute_local_ssim_luma(src_rgba, dec_rgba, width as usize, height as usize)
    };
    let alpha_match_rate =
        (1.0 - (sum_alpha_abs_err as f64) / ((pixel_count as f64) * 255.0)).clamp(0.0, 1.0);

    let alpha_lost = if !source_has_alpha {
        false
    } else {
        let mean_transparent_err = if src_transparent_count > 0 {
            (src_transparent_alpha_err_sum as f64) / (src_transparent_count as f64)
        } else {
            0.0
        };
        let zero_collapse_ratio = if src_zero_alpha_count > 0 {
            (src_zero_turned_opaque_count as f64) / (src_zero_alpha_count as f64)
        } else {
            0.0
        };
        decoded_all_opaque
            || mean_transparent_err > ALPHA_LOSS_MEAN_ERROR_THRESHOLD
            || zero_collapse_ratio >= ALPHA_LOSS_TRANSPARENT_COLLAPSE_RATIO
    };

    Ok(RoundtripMetrics {
        psnr_db,
        ssim,
        max_pixel_error: max_err,
        source_has_alpha,
        alpha_match_rate,
        alpha_lost,
    })
}

/// Computes 8x8 local window average SSIM on alpha-premultiplied BT.709 luma.
/// Images smaller than 8px on either side use a single full-region window.
fn compute_local_ssim_luma(src_rgba: &[u8], dec_rgba: &[u8], width: usize, height: usize) -> f64 {
    const C1: f64 = (0.01 * 255.0) * (0.01 * 255.0);
    const C2: f64 = (0.03 * 255.0) * (0.03 * 255.0);

    let win_w = width.min(8);
    let win_h = height.min(8);
    let mut ssim_sum = 0.0_f64;
    let mut window_count: usize = 0;

    let mut y0 = 0;
    while y0 < height {
        let y1 = (y0 + win_h).min(height);
        let mut x0 = 0;
        while x0 < width {
            let x1 = (x0 + win_w).min(width);
            let mut n = 0.0_f64;
            let mut sum_x = 0.0_f64;
            let mut sum_y = 0.0_f64;
            let mut sum_xx = 0.0_f64;
            let mut sum_yy = 0.0_f64;
            let mut sum_xy = 0.0_f64;

            for y in y0..y1 {
                let row_off = y * width * 4;
                for x in x0..x1 {
                    let i = row_off + x * 4;
                    let lx = premultiplied_luma(&src_rgba[i..i + 4]);
                    let ly = premultiplied_luma(&dec_rgba[i..i + 4]);
                    n += 1.0;
                    sum_x += lx;
                    sum_y += ly;
                    sum_xx += lx * lx;
                    sum_yy += ly * ly;
                    sum_xy += lx * ly;
                }
            }

            if n > 0.0 {
                let mean_x = sum_x / n;
                let mean_y = sum_y / n;
                let var_x = (sum_xx / n - mean_x * mean_x).max(0.0);
                let var_y = (sum_yy / n - mean_y * mean_y).max(0.0);
                let cov_xy = sum_xy / n - mean_x * mean_y;
                let num = (2.0 * mean_x * mean_y + C1) * (2.0 * cov_xy + C2);
                let den = (mean_x * mean_x + mean_y * mean_y + C1) * (var_x + var_y + C2);
                let window_ssim = if den > 0.0 {
                    (num / den).clamp(0.0, 1.0)
                } else {
                    1.0
                };
                ssim_sum += window_ssim;
                window_count += 1;
            }
            x0 += win_w;
        }
        y0 += win_h;
    }

    if window_count == 0 {
        1.0
    } else {
        (ssim_sum / (window_count as f64)).clamp(0.0, 1.0)
    }
}

fn premultiplied_luma(rgba: &[u8]) -> f64 {
    let alpha = f64::from(rgba[3]) / 255.0;
    let y = 0.2126 * f64::from(rgba[0]) + 0.7152 * f64::from(rgba[1]) + 0.0722 * f64::from(rgba[2]);
    y * alpha
}

/// Computes savings percent relative to baseline PNG bytes (negative when larger than PNG).
pub fn savings_vs_png_percent(candidate_bytes: u64, baseline_png_bytes: u64) -> f64 {
    if baseline_png_bytes == 0 {
        return 0.0;
    }
    (1.0 - (candidate_bytes as f64) / (baseline_png_bytes as f64)) * 100.0
}

/// Selects the best qualifying candidate index according to budget and alpha retention rules.
/// Returns `None` when zero candidates meet the constraints.
pub fn select_recommended_candidate(
    candidates: &[ExportCandidateMetrics],
    require_alpha_effective: bool,
    target_max_bytes: Option<u64>,
) -> Option<usize> {
    let mut best: Option<&ExportCandidateMetrics> = None;
    for candidate in candidates {
        if target_max_bytes.is_some() && !candidate.within_target_budget {
            continue;
        }
        if require_alpha_effective && candidate.alpha_lost {
            continue;
        }
        best = match best {
            None => Some(candidate),
            Some(current) => {
                if is_better_candidate(candidate, current) {
                    Some(candidate)
                } else {
                    Some(current)
                }
            }
        };
    }
    best.map(|c| c.index)
}

fn is_better_candidate(a: &ExportCandidateMetrics, b: &ExportCandidateMetrics) -> bool {
    if (a.ssim - b.ssim).abs() >= SSIM_TIE_EPSILON {
        return a.ssim > b.ssim;
    }
    if (a.psnr_db - b.psnr_db).abs() >= PSNR_TIE_EPSILON {
        return a.psnr_db > b.psnr_db;
    }
    if a.byte_size != b.byte_size {
        return a.byte_size < b.byte_size;
    }
    a.index < b.index
}

/// Generates a deterministic, collision-safe filename stem for `--out-dir` exports.
pub fn candidate_file_stem(index: usize, label: &str) -> String {
    let mut slug = String::with_capacity(label.len());
    let mut prev_dash = false;
    for ch in label.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }
    let trimmed = slug.trim_matches('-');
    if trimmed.is_empty() {
        format!("candidate-{:02}", index + 1)
    } else {
        format!("candidate-{:02}-{trimmed}", index + 1)
    }
}

/// Encodes raw bytes using RFC 4648 standard Base64 with `=` padding.
pub fn encode_base64_standard(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = if chunk.len() > 1 {
            u32::from(chunk[1])
        } else {
            0
        };
        let b2 = if chunk.len() > 2 {
            u32::from(chunk[2])
        } else {
            0
        };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}
