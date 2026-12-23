//! Pure-domain Chroma Key / Luma Key, Rec.709 Spill Suppression,
//! 2D Matte Choke (morphological erosion/dilation), and Matte Feathering.
//!
//! Zero external image/IO dependencies — operates purely on straight-alpha
//! RGBA byte slices so both Preview (`frame_renderer.rs`) and MP4 Export
//! (`smooth_zoom_renderer.rs`) execute bit-identical keying math.

use serde::{Deserialize, Serialize};

use super::TimelineError;

// ITU-R BT.709 (Rec.709) luma & chroma conversion constants (exact match with `keyerMath.ts`)
const REC709_KR: f64 = 0.2126;
const REC709_KG: f64 = 0.7152;
const REC709_KB: f64 = 0.0722;
const REC709_CB_DIVISOR: f64 = 2.0 * (1.0 - REC709_KB); // 1.8556
const REC709_CR_DIVISOR: f64 = 2.0 * (1.0 - REC709_KR); // 1.5748

/// Default broadcast green (`#00b140`) matching `src/features/keying/keyerMath.ts`.
pub const DEFAULT_KEY_COLOR_RGB: [u8; 3] = [0, 177, 64];

const MAX_CHOKE_RADIUS_PX: f64 = 4.0;
const MAX_FEATHER_RADIUS_PX: f64 = 8.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum KeyerMode {
    #[default]
    Chroma,
    Luma,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum LumaKeyMode {
    #[default]
    Black,
    White,
    Band,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ClipKeyerSpec {
    pub enabled: bool,
    pub mode: KeyerMode,
    /// Target chroma key RGB color `[r, g, b]` (default `[0, 177, 64]` = `#00b140`).
    pub key_color: [u8; 3],
    /// Rec.709 Cb/Cr chroma distance radius treated as fully transparent `[0..1]`.
    pub similarity: f64,
    /// Feather transition width above `similarity` `[0..1]`.
    pub smoothness: f64,
    /// Despill strength for suppressing key-color bleed while preserving Rec.709 luma `[0..1]`.
    pub spill_suppression: f64,
    /// Luma keying mode: black background removal, white background removal, or luma band.
    pub luma_mode: LumaKeyMode,
    /// Lower Rec.709 luminance threshold `[0..1]`.
    pub luma_min: f64,
    /// Upper Rec.709 luminance threshold `[0..1]`.
    pub luma_max: f64,
    /// Luma edge feather softness `[0..1]`.
    pub luma_softness: f64,
    /// Inverts the generated key matte when true.
    pub invert: bool,
    /// 2D matte shrink (`> 0` erodes foreground) / expand (`< 0` dilates foreground) `[-1..1]`.
    pub edge_choke: f64,
    /// Optional 2D separable blur radius on the alpha matte `[0..1]`.
    pub edge_feather: f64,
    /// Temporary bypass toggle (preserves parameters in `.sht` while disabling rendering).
    pub bypassed: bool,
}

impl Default for ClipKeyerSpec {
    fn default() -> Self {
        Self {
            enabled: false,
            mode: KeyerMode::Chroma,
            key_color: DEFAULT_KEY_COLOR_RGB,
            similarity: 0.28,
            smoothness: 0.07,
            spill_suppression: 0.65,
            luma_mode: LumaKeyMode::Black,
            luma_min: 0.12,
            luma_max: 0.88,
            luma_softness: 0.08,
            invert: false,
            edge_choke: 0.0,
            edge_feather: 0.0,
            bypassed: false,
        }
    }
}

impl ClipKeyerSpec {
    /// Returns `true` when keying should actively run on preview and export frames.
    pub fn is_active(&self) -> bool {
        self.enabled && !self.bypassed
    }

    /// Returns `true` when this spec equals the inactive default (safe to prune from `.sht`).
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        let check_unit = |name: &str, v: f64| -> Result<(), TimelineError> {
            if !v.is_finite() || !(0.0..=1.0).contains(&v) {
                return Err(TimelineError::InvalidSpec(format!(
                    "keyer.{name} must be finite and within [0.0, 1.0] (got {v})"
                )));
            }
            Ok(())
        };
        check_unit("similarity", self.similarity)?;
        check_unit("smoothness", self.smoothness)?;
        check_unit("spill_suppression", self.spill_suppression)?;
        check_unit("luma_min", self.luma_min)?;
        check_unit("luma_max", self.luma_max)?;
        check_unit("luma_softness", self.luma_softness)?;
        check_unit("edge_feather", self.edge_feather)?;
        if !self.edge_choke.is_finite() || !(-1.0..=1.0).contains(&self.edge_choke) {
            return Err(TimelineError::InvalidSpec(format!(
                "keyer.edge_choke must be finite and within [-1.0, 1.0] (got {})",
                self.edge_choke
            )));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SpillChannel {
    Green,
    Blue,
    Red,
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
fn clamp01(v: f64) -> f64 {
    if !v.is_finite() {
        0.0
    } else {
        normalize_zero(v.clamp(0.0, 1.0))
    }
}

#[inline]
fn sanitize_scale(scale: f64) -> f64 {
    if scale.is_finite() && scale > 0.0 {
        scale.clamp(0.1, 1.0)
    } else {
        1.0
    }
}

#[inline]
fn smoothstep01(t: f64) -> f64 {
    let x = clamp01(t);
    x * x * (3.0 - 2.0 * x)
}

#[inline]
fn rgb_to_ycbcr709(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let r0 = clamp01(r);
    let g0 = clamp01(g);
    let b0 = clamp01(b);
    let y = normalize_zero(REC709_KR * r0 + REC709_KG * g0 + REC709_KB * b0);
    let cb = normalize_zero((b0 - y) / REC709_CB_DIVISOR);
    let cr = normalize_zero((r0 - y) / REC709_CR_DIVISOR);
    (y, cb, cr)
}

#[inline]
fn compute_rec709_luma(r: f64, g: f64, b: f64) -> f64 {
    normalize_zero(REC709_KR * clamp01(r) + REC709_KG * clamp01(g) + REC709_KB * clamp01(b))
}

#[inline]
fn compute_chroma_matte_alpha(
    r: f64,
    g: f64,
    b: f64,
    key_cb: f64,
    key_cr: f64,
    similarity: f64,
    smoothness: f64,
) -> f64 {
    if !key_cb.is_finite() || !key_cr.is_finite() {
        return 1.0;
    }
    let (_, cb, cr) = rgb_to_ycbcr709(r, g, b);
    let dist = (cb - key_cb).hypot(cr - key_cr);
    let sim = clamp01(similarity);
    let smooth = clamp01(smoothness);

    if sim <= 1e-6 && smooth <= 1e-6 {
        return if dist <= 1e-6 { 0.0 } else { 1.0 };
    }
    if dist <= sim {
        return 0.0;
    }
    if smooth <= 1e-6 || dist >= sim + smooth {
        return 1.0;
    }
    smoothstep01((dist - sim) / smooth)
}

#[inline]
fn compute_luma_matte_alpha(
    r: f64,
    g: f64,
    b: f64,
    luma_mode: LumaKeyMode,
    luma_min: f64,
    luma_max: f64,
    luma_softness: f64,
) -> f64 {
    let y = compute_rec709_luma(r, g, b);
    let soft = clamp01(luma_softness);

    match luma_mode {
        LumaKeyMode::Black => {
            let low = clamp01(luma_min);
            if y <= low {
                0.0
            } else if soft <= 1e-6 || y >= low + soft {
                1.0
            } else {
                smoothstep01((y - low) / soft)
            }
        }
        LumaKeyMode::White => {
            let high = clamp01(luma_max);
            if y >= high {
                0.0
            } else if soft <= 1e-6 || y <= high - soft {
                1.0
            } else {
                smoothstep01((high - y) / soft)
            }
        }
        LumaKeyMode::Band => {
            let low = clamp01(luma_min).min(clamp01(luma_max));
            let high = clamp01(luma_min).max(clamp01(luma_max));

            let low_alpha = if y < low {
                if soft <= 1e-6 || y <= low - soft {
                    0.0
                } else {
                    smoothstep01((y - (low - soft)) / soft)
                }
            } else {
                1.0
            };

            let high_alpha = if y > high {
                if soft <= 1e-6 || y >= high + soft {
                    0.0
                } else {
                    smoothstep01((high + soft - y) / soft)
                }
            } else {
                1.0
            };

            low_alpha.min(high_alpha)
        }
    }
}

#[inline]
fn detect_dominant_spill_channel(key_rgb: [f64; 3]) -> SpillChannel {
    let [kr, kg, kb] = key_rgb;
    if kg >= kr && kg >= kb {
        SpillChannel::Green
    } else if kb >= kr && kb >= kg {
        SpillChannel::Blue
    } else {
        SpillChannel::Red
    }
}

#[inline]
fn apply_spill_suppression_rgb(
    r: f64,
    g: f64,
    b: f64,
    channel: SpillChannel,
    strength: f64,
) -> (f64, f64, f64) {
    let r0 = clamp01(r);
    let g0 = clamp01(g);
    let b0 = clamp01(b);
    let s = clamp01(strength);
    if s <= 1e-6 {
        return (r0, g0, b0);
    }
    match channel {
        SpillChannel::Green => {
            let avg_other = (r0 + b0) * 0.5;
            let spill = (g0 - avg_other).max(0.0);
            if spill <= 1e-6 {
                return (r0, g0, b0);
            }
            let reduction = spill * s;
            let g_suppressed = g0 - reduction;
            let luma_delta = REC709_KG * reduction;
            (
                clamp01(r0 + luma_delta),
                clamp01(g_suppressed + luma_delta),
                clamp01(b0 + luma_delta),
            )
        }
        SpillChannel::Blue => {
            let avg_other = (r0 + g0) * 0.5;
            let spill = (b0 - avg_other).max(0.0);
            if spill <= 1e-6 {
                return (r0, g0, b0);
            }
            let reduction = spill * s;
            let b_suppressed = b0 - reduction;
            let luma_delta = REC709_KB * reduction;
            (
                clamp01(r0 + luma_delta),
                clamp01(g0 + luma_delta),
                clamp01(b_suppressed + luma_delta),
            )
        }
        SpillChannel::Red => {
            let avg_other = (g0 + b0) * 0.5;
            let spill = (r0 - avg_other).max(0.0);
            if spill <= 1e-6 {
                return (r0, g0, b0);
            }
            let reduction = spill * s;
            let r_suppressed = r0 - reduction;
            let luma_delta = REC709_KR * reduction;
            (
                clamp01(r_suppressed + luma_delta),
                clamp01(g0 + luma_delta),
                clamp01(b0 + luma_delta),
            )
        }
    }
}

fn morph_pass_2d(src: &[f32], width: usize, height: usize, radius: usize, erode: bool) -> Vec<f32> {
    if radius == 0 || width == 0 || height == 0 {
        return src.to_vec();
    }
    let Some(len) = width.checked_mul(height) else {
        return src.to_vec();
    };
    if src.len() < len {
        return src.to_vec();
    }
    let mut horiz = vec![0.0_f32; len];
    let mut out = vec![0.0_f32; len];

    for y in 0..height {
        let row = y * width;
        for x in 0..width {
            let x_start = x.saturating_sub(radius);
            let x_end = x.saturating_add(radius).min(width - 1);
            let mut best = if erode { 1.0_f32 } else { 0.0_f32 };
            for k in x_start..=x_end {
                let val = src[row + k];
                if (erode && val < best) || (!erode && val > best) {
                    best = val;
                }
            }
            horiz[row + x] = best;
        }
    }

    for y in 0..height {
        let y_start = y.saturating_sub(radius);
        let y_end = y.saturating_add(radius).min(height - 1);
        for x in 0..width {
            let mut best = if erode { 1.0_f32 } else { 0.0_f32 };
            for k in y_start..=y_end {
                let val = horiz[k * width + x];
                if (erode && val < best) || (!erode && val > best) {
                    best = val;
                }
            }
            out[y * width + x] = best;
        }
    }

    out
}

fn apply_matte_choke_2d(
    matte: Vec<f32>,
    width: usize,
    height: usize,
    choke: f64,
    scale: f64,
) -> Vec<f32> {
    let c = if choke.is_finite() {
        choke.clamp(-1.0, 1.0)
    } else {
        0.0
    };
    if c.abs() < 1e-4 || width == 0 || height == 0 {
        return matte;
    }

    let erode = c > 0.0;
    let scaled_radius = c.abs() * MAX_CHOKE_RADIUS_PX * sanitize_scale(scale);
    let radius_ceil = (scaled_radius.ceil() as usize).max(1);
    let radius_floor = scaled_radius.floor() as usize;
    let frac = (scaled_radius - (radius_floor as f64)) as f32;

    let base = if radius_floor > 0 {
        morph_pass_2d(&matte, width, height, radius_floor, erode)
    } else {
        matte.clone()
    };
    if frac < 1e-4 {
        return base;
    }
    let upper = morph_pass_2d(&matte, width, height, radius_ceil, erode);
    let mut blended = vec![0.0_f32; matte.len()];
    for i in 0..blended.len() {
        blended[i] = clamp01(f64::from(base[i] + (upper[i] - base[i]) * frac)) as f32;
    }
    blended
}

/// O(W * H) separable box blur on a normalized `[0..1]` alpha matte buffer.
fn box_blur_2d(src: &[f32], width: usize, height: usize, radius: usize) -> Vec<f32> {
    if radius == 0 || width == 0 || height == 0 {
        return src.to_vec();
    }
    let Some(len) = width.checked_mul(height) else {
        return src.to_vec();
    };
    if src.len() < len {
        return src.to_vec();
    }
    let mut horiz = vec![0.0_f32; len];
    let mut out = vec![0.0_f32; len];

    // Horizontal pass with running sum
    for y in 0..height {
        let row = y * width;
        let mut sum = 0.0_f64;
        let init_end = radius.min(width - 1);
        for k in 0..=init_end {
            sum += f64::from(src[row + k]);
        }
        let mut count = (init_end + 1) as f64;
        horiz[row] = clamp01(sum / count) as f32;

        for x in 1..width {
            if x.saturating_add(radius) < width {
                sum += f64::from(src[row + x + radius]);
                count += 1.0;
            }
            if x > radius {
                sum -= f64::from(src[row + x - radius - 1]);
                count -= 1.0;
            }
            horiz[row + x] = clamp01(sum / count.max(1.0)) as f32;
        }
    }

    // Vertical pass with running sum
    for x in 0..width {
        let mut sum = 0.0_f64;
        let init_end = radius.min(height - 1);
        for k in 0..=init_end {
            sum += f64::from(horiz[k * width + x]);
        }
        let mut count = (init_end + 1) as f64;
        out[x] = clamp01(sum / count) as f32;

        for y in 1..height {
            if y.saturating_add(radius) < height {
                sum += f64::from(horiz[(y + radius) * width + x]);
                count += 1.0;
            }
            if y > radius {
                sum -= f64::from(horiz[(y - radius - 1) * width + x]);
                count -= 1.0;
            }
            out[y * width + x] = clamp01(sum / count.max(1.0)) as f32;
        }
    }

    out
}

fn apply_matte_feather_2d(
    matte: Vec<f32>,
    width: usize,
    height: usize,
    feather: f64,
    scale: f64,
) -> Vec<f32> {
    let f = clamp01(feather);
    if f < 1e-4 || width == 0 || height == 0 {
        return matte;
    }
    let scaled_radius = f * MAX_FEATHER_RADIUS_PX * sanitize_scale(scale);
    let radius_floor = scaled_radius.floor() as usize;
    let radius_ceil = (scaled_radius.ceil() as usize).max(1);
    let frac = (scaled_radius - (radius_floor as f64)) as f32;

    // 2-pass separable box blur approximates a smooth tent/Gaussian kernel cleanly
    let blur_once = |buf: &[f32], r: usize| -> Vec<f32> {
        let pass1 = box_blur_2d(buf, width, height, r);
        box_blur_2d(&pass1, width, height, r)
    };

    let base = if radius_floor > 0 {
        blur_once(&matte, radius_floor)
    } else {
        matte.clone()
    };
    if frac < 1e-4 {
        return base;
    }
    let upper = blur_once(&matte, radius_ceil);
    let mut blended = vec![0.0_f32; matte.len()];
    for i in 0..blended.len() {
        blended[i] = clamp01(f64::from(base[i] + (upper[i] - base[i]) * frac)) as f32;
    }
    blended
}

/// Applies Chroma Key / Luma Key, Rec.709 Spill Suppression, 2D Matte Choke,
/// 2D Matte Feather, and Invert Matte in-place to a straight-alpha RGBA buffer.
///
/// Full-resolution scale (`1.0`). Use [`apply_clip_keyer_rgba_scaled`] when
/// rendering downscaled proxy previews so spatial choke/feather radii match visually.
pub fn apply_clip_keyer_rgba(rgba: &mut [u8], width: u32, height: u32, spec: &ClipKeyerSpec) {
    apply_clip_keyer_rgba_scaled(rgba, width, height, spec, 1.0);
}

/// Resolution-scaled variant of [`apply_clip_keyer_rgba`] for proxy previews.
pub fn apply_clip_keyer_rgba_scaled(
    rgba: &mut [u8],
    width: u32,
    height: u32,
    spec: &ClipKeyerSpec,
    preview_scale: f64,
) {
    if !spec.is_active() || width == 0 || height == 0 {
        return;
    }
    let w = width as usize;
    let h = height as usize;
    let Some(pixel_count) = w.checked_mul(h) else {
        return;
    };
    let Some(required_len) = pixel_count.checked_mul(4) else {
        return;
    };
    if pixel_count == 0 || rgba.len() < required_len {
        return;
    }

    let scale = sanitize_scale(preview_scale);

    let key_rgb = [
        f64::from(spec.key_color[0]) / 255.0,
        f64::from(spec.key_color[1]) / 255.0,
        f64::from(spec.key_color[2]) / 255.0,
    ];
    let (_, key_cb, key_cr) = rgb_to_ycbcr709(key_rgb[0], key_rgb[1], key_rgb[2]);
    let spill_channel = detect_dominant_spill_channel(key_rgb);

    // 1. Raw matte generation (per-pixel Rec.709 Cb/Cr chroma distance or Rec.709 luma)
    let mut matte = vec![0.0_f32; pixel_count];
    for (i, m) in matte.iter_mut().enumerate() {
        let idx = i * 4;
        if rgba[idx + 3] == 0 {
            *m = 0.0;
            continue;
        }
        let r = f64::from(rgba[idx]) / 255.0;
        let g = f64::from(rgba[idx + 1]) / 255.0;
        let b = f64::from(rgba[idx + 2]) / 255.0;
        let alpha = match spec.mode {
            KeyerMode::Chroma => compute_chroma_matte_alpha(
                r,
                g,
                b,
                key_cb,
                key_cr,
                spec.similarity,
                spec.smoothness,
            ),
            KeyerMode::Luma => compute_luma_matte_alpha(
                r,
                g,
                b,
                spec.luma_mode,
                spec.luma_min,
                spec.luma_max,
                spec.luma_softness,
            ),
        };
        *m = alpha as f32;
    }

    // 2. Spatial 2D Matte Choke (erode > 0 / dilate < 0)
    matte = apply_matte_choke_2d(matte, w, h, spec.edge_choke, scale);

    // 3. Spatial 2D Matte Feather (separable smooth blur on alpha matte)
    matte = apply_matte_feather_2d(matte, w, h, spec.edge_feather, scale);

    // 4. Write keyed alpha + Rec.709 luminance-preserving spill suppression
    let apply_spill = spec.mode == KeyerMode::Chroma && clamp01(spec.spill_suppression) > 1e-6;
    for (i, &m_raw) in matte.iter().enumerate() {
        let idx = i * 4;
        let src_a_u8 = rgba[idx + 3];
        if src_a_u8 == 0 {
            continue;
        }
        let m = clamp01(f64::from(m_raw));
        let final_matte = if spec.invert { 1.0 - m } else { m };
        let src_a = f64::from(src_a_u8) / 255.0;
        rgba[idx + 3] = (clamp01(src_a * final_matte) * 255.0).round() as u8;

        if apply_spill {
            let r = f64::from(rgba[idx]) / 255.0;
            let g = f64::from(rgba[idx + 1]) / 255.0;
            let b = f64::from(rgba[idx + 2]) / 255.0;
            let (out_r, out_g, out_b) =
                apply_spill_suppression_rgb(r, g, b, spill_channel, spec.spill_suppression);
            rgba[idx] = (out_r * 255.0).round() as u8;
            rgba[idx + 1] = (out_g * 255.0).round() as u8;
            rgba[idx + 2] = (out_b * 255.0).round() as u8;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_rgba(w: u32, h: u32, fill: [u8; 4]) -> Vec<u8> {
        let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
        for px in buf.as_chunks_mut::<4>().0 {
            *px = fill;
        }
        buf
    }

    fn set_px(buf: &mut [u8], w: u32, x: u32, y: u32, px: [u8; 4]) {
        let idx = ((y * w + x) as usize) * 4;
        buf[idx..idx + 4].copy_from_slice(&px);
    }

    fn get_px(buf: &mut [u8], w: u32, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y * w + x) as usize) * 4;
        [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
    }

    #[test]
    fn chroma_key_removes_green_background_and_suppresses_spill() {
        let (w, h) = (12, 12);
        let mut buf = make_rgba(w, h, [0, 177, 64, 255]);
        // Warm skin subject in center + green spill halo pixel
        for y in 4..8 {
            for x in 4..8 {
                set_px(&mut buf, w, x, y, [220, 36, 42, 255]);
            }
        }
        // Skin-tone pixel contaminated with green spill (g >> avg(r,b), clearly outside key chroma)
        set_px(&mut buf, w, 5, 5, [235, 225, 130, 255]);

        let spec = ClipKeyerSpec {
            enabled: true,
            mode: KeyerMode::Chroma,
            key_color: [0, 177, 64],
            similarity: 0.28,
            smoothness: 0.07,
            spill_suppression: 0.85,
            ..ClipKeyerSpec::default()
        };
        apply_clip_keyer_rgba(&mut buf, w, h, &spec);

        // Background green becomes transparent
        assert_eq!(get_px(&mut buf, w, 1, 1)[3], 0);
        // Red subject stays opaque
        assert_eq!(get_px(&mut buf, w, 4, 4)[3], 255);
        // Green spill pixel has green excess measurably reduced while staying opaque
        let despilled = get_px(&mut buf, w, 5, 5);
        assert_eq!(despilled[3], 255);
        let orig_excess = 225.0 - (235.0 + 130.0) * 0.5;
        let after_excess =
            f64::from(despilled[1]) - (f64::from(despilled[0]) + f64::from(despilled[2])) * 0.5;
        assert!(
            after_excess < orig_excess * 0.3,
            "expected green spill excess reduced: before={orig_excess}, after={after_excess}"
        );
    }

    #[test]
    fn luma_key_black_and_white_cutout() {
        let (w, h) = (8, 8);
        let mut buf = make_rgba(w, h, [8, 8, 8, 255]);
        for y in 2..6 {
            for x in 2..6 {
                set_px(&mut buf, w, x, y, [245, 240, 230, 255]);
            }
        }
        let spec = ClipKeyerSpec {
            enabled: true,
            mode: KeyerMode::Luma,
            luma_mode: LumaKeyMode::Black,
            luma_min: 0.12,
            luma_softness: 0.08,
            ..ClipKeyerSpec::default()
        };
        apply_clip_keyer_rgba(&mut buf, w, h, &spec);
        assert_eq!(get_px(&mut buf, w, 0, 0)[3], 0);
        assert_eq!(get_px(&mut buf, w, 3, 3)[3], 255);
    }

    #[test]
    fn matte_choke_and_feather_modify_edge_alpha() {
        let (w, h) = (16, 16);
        let mut buf = make_rgba(w, h, [0, 255, 0, 255]);
        for y in 4..12 {
            for x in 4..12 {
                set_px(&mut buf, w, x, y, [220, 40, 40, 255]);
            }
        }
        let mut choked = buf.clone();
        let choke_spec = ClipKeyerSpec {
            enabled: true,
            mode: KeyerMode::Chroma,
            key_color: [0, 255, 0],
            similarity: 0.25,
            smoothness: 0.05,
            edge_choke: 0.25,
            ..ClipKeyerSpec::default()
        };
        apply_clip_keyer_rgba(&mut choked, w, h, &choke_spec);
        // 1px erosion shrinks edge pixel (4,4) to transparent while interior (6,6) stays opaque
        assert_eq!(get_px(&mut choked, w, 4, 4)[3], 0);
        assert_eq!(get_px(&mut choked, w, 6, 6)[3], 255);

        let mut feathered = buf;
        let feather_spec = ClipKeyerSpec {
            enabled: true,
            mode: KeyerMode::Chroma,
            key_color: [0, 255, 0],
            similarity: 0.25,
            smoothness: 0.0,
            edge_feather: 0.25,
            ..ClipKeyerSpec::default()
        };
        apply_clip_keyer_rgba(&mut feathered, w, h, &feather_spec);
        let edge_alpha = get_px(&mut feathered, w, 4, 8)[3];
        assert!(
            edge_alpha > 10 && edge_alpha < 245,
            "expected feathered semi-transparent edge alpha, got {edge_alpha}"
        );
    }

    #[test]
    fn serde_default_backward_compat() {
        let parsed: ClipKeyerSpec = serde_json::from_str("{}").expect("empty object deserializes");
        assert_eq!(parsed, ClipKeyerSpec::default());
        assert!(!parsed.is_active());
        assert!(parsed.validate().is_ok());
    }

    #[test]
    fn negative_zero_nonfinite_scale_and_blur_bounds() {
        let pos_zero_bits = 0.0_f64.to_bits();
        assert_eq!(clamp01(-0.0).to_bits(), pos_zero_bits);
        assert_eq!(clamp01(f64::NAN).to_bits(), pos_zero_bits);
        assert_eq!(clamp01(f64::NEG_INFINITY).to_bits(), pos_zero_bits);
        let (y, cb, cr) = rgb_to_ycbcr709(-0.0, -0.0, -0.0);
        assert_eq!(y.to_bits(), pos_zero_bits);
        assert_eq!(cb.to_bits(), pos_zero_bits);
        assert_eq!(cr.to_bits(), pos_zero_bits);
        assert_eq!(
            compute_rec709_luma(-0.0, -0.0, -0.0).to_bits(),
            pos_zero_bits
        );

        let (sr, sg, sb) =
            apply_spill_suppression_rgb(f64::NAN, -0.0, 2.0, SpillChannel::Green, 0.0);
        assert_eq!(sr.to_bits(), pos_zero_bits);
        assert_eq!(sg.to_bits(), pos_zero_bits);
        assert_eq!(sb, 1.0);

        let alpha_nf = compute_chroma_matte_alpha(0.0, 1.0, 0.0, f64::NAN, 0.0, 0.2, 0.0);
        assert_eq!(alpha_nf, 1.0);

        // Non-finite scale must sanitize to 1.0 instead of poisoning the matte with NaN.
        let sample = vec![0.0_f32, 0.0, 1.0, 1.0];
        let choked_nf = apply_matte_choke_2d(sample.clone(), 2, 2, 0.37, f64::NAN);
        let choked_1 = apply_matte_choke_2d(sample.clone(), 2, 2, 0.37, 1.0);
        assert_eq!(choked_nf, choked_1);
        let feather_nf = apply_matte_feather_2d(sample.clone(), 2, 2, 0.31, f64::NAN);
        let feather_1 = apply_matte_feather_2d(sample, 2, 2, 0.31, 1.0);
        assert_eq!(feather_nf, feather_1);

        // Running-sum blur stays strictly within [+0.0, 1.0].
        let blurred = box_blur_2d(&[-0.0_f32, 1.5, f32::NAN, 0.5], 2, 2, 1);
        for v in blurred {
            assert!(v.is_finite() && (0.0..=1.0).contains(&v));
            assert!(!v.is_sign_negative());
        }
    }
}
