//! Pure non-destructive layer effects:
//! - Separable Gaussian blur (premultiplied linear RGBA and single-channel alpha)
//! - Drop shadow (offset + Gaussian blurred alpha silhouette behind foreground)
//! - Stroke border (exact linear-time 2D Euclidean Distance Transform contour stroke)
//! - Rounded corner clipping (exact SDF anti-aliased rounded rectangle)
//! - Alpha / luminance mask compositing (rectangle, radial vignette, linear gradient, luminance buffer)

use serde::{Deserialize, Serialize};

use crate::features::render::domain::brush::BrushStrokeSpec;
use crate::features::render::domain::color_space::{parse_hex_rgba, LinearRgba};
use crate::features::render::domain::curves::ToneCurveSpec;
use crate::features::render::domain::transform::LayerTransformSpec;
use crate::features::render::domain::{
    DecodedLayerImage, LinearCanvas, RenderBlendMode, RenderError,
};

/// Procedural or luminance-based alpha mask applied to a layer in normalized `[0.0, 1.0]` space.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AlphaMaskSpec {
    /// Axis-aligned rectangular mask with optional smooth feathering.
    Rect {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        #[serde(default)]
        feather: f64,
        #[serde(default)]
        invert: bool,
    },
    /// Circular/radial vignette mask fading smoothly from `inner_radius` (opaque) to `outer_radius` (transparent).
    RadialVignette {
        center_x: f64,
        center_y: f64,
        inner_radius: f64,
        outer_radius: f64,
        #[serde(default)]
        invert: bool,
    },
    /// Linear gradient mask fading smoothly from `(start_x, start_y)` (opaque) to `(end_x, end_y)` (transparent).
    LinearGradient {
        start_x: f64,
        start_y: f64,
        end_x: f64,
        end_y: f64,
        #[serde(default)]
        invert: bool,
    },
    /// Grayscale 8-bit luminance mask (`0` = transparent, `255` = opaque), bilinear-sampled to canvas size.
    LuminanceBuffer {
        width: u32,
        height: u32,
        luma8: Vec<u8>,
        #[serde(default)]
        invert: bool,
    },
}

impl AlphaMaskSpec {
    /// Builds a luminance mask from a decoded RGBA image using Rec.709 sRGB relative luminance.
    pub fn from_decoded_luminance(
        decoded: &DecodedLayerImage,
        invert: bool,
    ) -> Result<Self, RenderError> {
        let pixel_count = (decoded.width as usize)
            .checked_mul(decoded.height as usize)
            .ok_or_else(|| {
                RenderError::InvalidRequest("Luminance mask dimensions overflow".to_string())
            })?;
        let expected_bytes = pixel_count.checked_mul(4).ok_or_else(|| {
            RenderError::InvalidRequest("Luminance mask byte size overflow".to_string())
        })?;
        if decoded.width == 0 || decoded.height == 0 || decoded.rgba8.len() != expected_bytes {
            return Err(RenderError::InvalidRequest(
                "Decoded image buffer does not match dimensions for luminance mask".to_string(),
            ));
        }

        let mut luma8 = Vec::with_capacity(pixel_count);
        for &[r, g, b, a] in decoded.rgba8.as_chunks::<4>().0 {
            let luma = (0.2126 * f32::from(r) + 0.7152 * f32::from(g) + 0.0722 * f32::from(b))
                * (f32::from(a) / 255.0);
            luma8.push(luma.round().clamp(0.0, 255.0) as u8);
        }

        Ok(Self::LuminanceBuffer {
            width: decoded.width,
            height: decoded.height,
            luma8,
            invert,
        })
    }

    pub fn validate(&self) -> Result<(), RenderError> {
        match self {
            Self::Rect {
                x,
                y,
                width,
                height,
                feather,
                ..
            } => {
                if ![*x, *y, *width, *height, *feather]
                    .iter()
                    .all(|v| v.is_finite())
                {
                    return Err(RenderError::InvalidRequest(
                        "Rect mask parameters must be finite".to_string(),
                    ));
                }
                if *width <= 0.0 || *height <= 0.0 {
                    return Err(RenderError::InvalidRequest(
                        "Rect mask width and height must be positive".to_string(),
                    ));
                }
                if *feather < 0.0 {
                    return Err(RenderError::InvalidRequest(
                        "Rect mask feather must be non-negative".to_string(),
                    ));
                }
                Ok(())
            }
            Self::RadialVignette {
                center_x,
                center_y,
                inner_radius,
                outer_radius,
                ..
            } => {
                if ![*center_x, *center_y, *inner_radius, *outer_radius]
                    .iter()
                    .all(|v| v.is_finite())
                {
                    return Err(RenderError::InvalidRequest(
                        "RadialVignette mask parameters must be finite".to_string(),
                    ));
                }
                if *inner_radius < 0.0 || *outer_radius < *inner_radius {
                    return Err(RenderError::InvalidRequest(
                        "RadialVignette requires 0.0 <= inner_radius <= outer_radius".to_string(),
                    ));
                }
                Ok(())
            }
            Self::LinearGradient {
                start_x,
                start_y,
                end_x,
                end_y,
                ..
            } => {
                if ![*start_x, *start_y, *end_x, *end_y]
                    .iter()
                    .all(|v| v.is_finite())
                {
                    return Err(RenderError::InvalidRequest(
                        "LinearGradient mask coordinates must be finite".to_string(),
                    ));
                }
                let dx = end_x - start_x;
                let dy = end_y - start_y;
                let len = dx.hypot(dy);
                if !dx.is_finite() || !dy.is_finite() || !len.is_finite() || len <= 1e-6 {
                    return Err(RenderError::InvalidRequest(
                        "LinearGradient start and end points must be distinct and finite in range"
                            .to_string(),
                    ));
                }
                Ok(())
            }
            Self::LuminanceBuffer {
                width,
                height,
                luma8,
                ..
            } => {
                if *width == 0 || *height == 0 {
                    return Err(RenderError::InvalidRequest(
                        "LuminanceBuffer mask dimensions must be positive".to_string(),
                    ));
                }
                let expected =
                    (*width as usize)
                        .checked_mul(*height as usize)
                        .ok_or_else(|| {
                            RenderError::InvalidRequest(
                                "LuminanceBuffer dimensions overflow".to_string(),
                            )
                        })?;
                if luma8.len() != expected {
                    return Err(RenderError::InvalidRequest(format!(
                        "LuminanceBuffer length {} does not match {}x{}",
                        luma8.len(),
                        width,
                        height
                    )));
                }
                Ok(())
            }
        }
    }
}

/// Non-destructive layer effects evaluated in order on a layer canvas.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "effect", rename_all = "snake_case")]
pub enum LayerEffectSpec {
    GaussianBlur {
        radius: f64,
    },
    DropShadow {
        offset_x: f64,
        offset_y: f64,
        blur_radius: f64,
        color_hex: String,
        opacity: f64,
    },
    StrokeBorder {
        width_px: f64,
        color_hex: String,
        opacity: f64,
    },
    RoundedMask {
        radius_px: f64,
    },
    AlphaMask(AlphaMaskSpec),
    ToneCurve(ToneCurveSpec),
    BrushStroke(BrushStrokeSpec),
}

impl LayerEffectSpec {
    pub fn validate(&self) -> Result<(), RenderError> {
        match self {
            Self::GaussianBlur { radius } => {
                if !radius.is_finite() || *radius < 0.0 || *radius > 256.0 {
                    return Err(RenderError::InvalidRequest(
                        "GaussianBlur radius must be finite and within [0.0, 256.0]".to_string(),
                    ));
                }
                Ok(())
            }
            Self::DropShadow {
                offset_x,
                offset_y,
                blur_radius,
                color_hex,
                opacity,
            } => {
                if !offset_x.is_finite()
                    || !offset_y.is_finite()
                    || offset_x.abs() > 4096.0
                    || offset_y.abs() > 4096.0
                {
                    return Err(RenderError::InvalidRequest(
                        "DropShadow offset must be finite and within [-4096, 4096]".to_string(),
                    ));
                }
                if !blur_radius.is_finite() || *blur_radius < 0.0 || *blur_radius > 256.0 {
                    return Err(RenderError::InvalidRequest(
                        "DropShadow blur_radius must be finite and within [0.0, 256.0]".to_string(),
                    ));
                }
                if !opacity.is_finite() || !(0.0..=1.0).contains(opacity) {
                    return Err(RenderError::InvalidRequest(
                        "DropShadow opacity must be finite and within [0.0, 1.0]".to_string(),
                    ));
                }
                if color_hex.trim().is_empty() {
                    return Err(RenderError::InvalidRequest(
                        "DropShadow color_hex must not be empty".to_string(),
                    ));
                }
                Ok(())
            }
            Self::StrokeBorder {
                width_px,
                color_hex,
                opacity,
            } => {
                if !width_px.is_finite() || *width_px < 0.0 || *width_px > 512.0 {
                    return Err(RenderError::InvalidRequest(
                        "StrokeBorder width_px must be finite and within [0.0, 512.0]".to_string(),
                    ));
                }
                if !opacity.is_finite() || !(0.0..=1.0).contains(opacity) {
                    return Err(RenderError::InvalidRequest(
                        "StrokeBorder opacity must be finite and within [0.0, 1.0]".to_string(),
                    ));
                }
                if color_hex.trim().is_empty() {
                    return Err(RenderError::InvalidRequest(
                        "StrokeBorder color_hex must not be empty".to_string(),
                    ));
                }
                Ok(())
            }
            Self::RoundedMask { radius_px } => {
                if !radius_px.is_finite() || *radius_px < 0.0 {
                    return Err(RenderError::InvalidRequest(
                        "RoundedMask radius_px must be finite and non-negative".to_string(),
                    ));
                }
                Ok(())
            }
            Self::AlphaMask(mask) => mask.validate(),
            Self::ToneCurve(curve) => curve.validate(),
            Self::BrushStroke(stroke) => stroke.validate(),
        }
    }
}

/// Applies a separable 2-pass Gaussian blur in premultiplied linear RGBA space.
pub fn apply_gaussian_blur(canvas: &mut LinearCanvas, radius: f64) -> Result<(), RenderError> {
    if !radius.is_finite() || !(0.0..=256.0).contains(&radius) {
        return Err(RenderError::InvalidRequest(
            "GaussianBlur radius must be finite and within [0.0, 256.0]".to_string(),
        ));
    }
    if radius <= 1e-4 {
        return Ok(());
    }

    let w = canvas.width() as usize;
    let h = canvas.height() as usize;
    if w == 0 || h == 0 {
        return Ok(());
    }
    let count = w
        .checked_mul(h)
        .ok_or_else(|| RenderError::InvalidRequest("GaussianBlur buffer overflow".to_string()))?;
    count
        .checked_mul(std::mem::size_of::<[f32; 4]>())
        .ok_or_else(|| {
            RenderError::InvalidRequest("GaussianBlur byte buffer overflow".to_string())
        })?;
    let kernel = build_gaussian_kernel(radius as f32);
    let half = (kernel.len() - 1) / 2;

    let premul: Vec<[f32; 4]> = canvas
        .pixels()
        .iter()
        .map(|px| {
            let a = clamp_unit(px.a);
            if a <= 0.0 {
                [0.0; 4]
            } else {
                [
                    sanitize_nonneg(px.r) * a,
                    sanitize_nonneg(px.g) * a,
                    sanitize_nonneg(px.b) * a,
                    a,
                ]
            }
        })
        .collect();

    let mut horizontal = vec![[0.0_f32; 4]; count];
    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let mut acc = [0.0_f32; 4];
            for (k_idx, &weight) in kernel.iter().enumerate() {
                let offset = k_idx as isize - half as isize;
                let sx = (x as isize + offset).clamp(0, (w - 1) as isize) as usize;
                let p = premul[row + sx];
                acc[0] += p[0] * weight;
                acc[1] += p[1] * weight;
                acc[2] += p[2] * weight;
                acc[3] += p[3] * weight;
            }
            horizontal[row + x] = acc;
        }
    }

    let out = canvas.pixels_mut();
    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let mut acc = [0.0_f32; 4];
            for (k_idx, &weight) in kernel.iter().enumerate() {
                let offset = k_idx as isize - half as isize;
                let sy = (y as isize + offset).clamp(0, (h - 1) as isize) as usize;
                let p = horizontal[sy * w + x];
                acc[0] += p[0] * weight;
                acc[1] += p[1] * weight;
                acc[2] += p[2] * weight;
                acc[3] += p[3] * weight;
            }
            let a = clamp_unit(acc[3]);
            out[row + x] = if a <= 1e-6 {
                LinearRgba::TRANSPARENT
            } else {
                LinearRgba::new(
                    sanitize_nonneg(acc[0] / a),
                    sanitize_nonneg(acc[1] / a),
                    sanitize_nonneg(acc[2] / a),
                    a,
                )
            };
        }
    }

    Ok(())
}

/// Renders an offset Gaussian-blurred drop shadow behind the current layer silhouette.
pub fn apply_drop_shadow(
    canvas: &mut LinearCanvas,
    offset_x: f64,
    offset_y: f64,
    blur_radius: f64,
    color_hex: &str,
    opacity: f64,
) -> Result<(), RenderError> {
    LayerEffectSpec::DropShadow {
        offset_x,
        offset_y,
        blur_radius,
        color_hex: color_hex.to_string(),
        opacity,
    }
    .validate()?;

    if opacity <= 1e-6 {
        return Ok(());
    }

    let w = canvas.width();
    let h = canvas.height();
    if w == 0 || h == 0 {
        return Ok(());
    }
    let count = (w as usize)
        .checked_mul(h as usize)
        .ok_or_else(|| RenderError::InvalidRequest("DropShadow buffer overflow".to_string()))?;
    count
        .checked_mul(std::mem::size_of::<f32>())
        .ok_or_else(|| {
            RenderError::InvalidRequest("DropShadow byte buffer overflow".to_string())
        })?;
    let src_pixels = canvas.pixels();
    let ox = offset_x as f32;
    let oy = offset_y as f32;

    let mut shadow_alpha = vec![0.0_f32; count];
    for y in 0..h {
        let sy = y as f32 - oy;
        let row = (y as usize) * (w as usize);
        for x in 0..w {
            let sx = x as f32 - ox;
            shadow_alpha[row + x as usize] = sample_alpha_bilinear(src_pixels, w, h, sx, sy);
        }
    }

    if blur_radius > 1e-4 {
        blur_scalar_channel(
            &mut shadow_alpha,
            w as usize,
            h as usize,
            blur_radius as f32,
        );
    }

    let shadow_color = parse_hex_rgba(color_hex);
    let eff_opacity = (opacity as f32).clamp(0.0, 1.0) * shadow_color.a.clamp(0.0, 1.0);
    let shadow_pixels: Vec<LinearRgba> = shadow_alpha
        .into_iter()
        .map(|a| {
            let sa = (a * eff_opacity).clamp(0.0, 1.0);
            if sa <= 1e-6 {
                LinearRgba::TRANSPARENT
            } else {
                LinearRgba::new(shadow_color.r, shadow_color.g, shadow_color.b, sa)
            }
        })
        .collect();

    let mut combined = LinearCanvas::from_pixels(w, h, shadow_pixels)?;
    combined.blend_over(canvas, 1.0, RenderBlendMode::Normal);
    *canvas = combined;
    Ok(())
}

/// Draws a crisp anti-aliased interior stroke hugging the layer's alpha silhouette (and canvas edges
/// for full-bleed opaque layers) using an exact linear-time 2D Euclidean Distance Transform.
pub fn apply_stroke_border(
    canvas: &mut LinearCanvas,
    width_px: f64,
    color_hex: &str,
    opacity: f64,
) -> Result<(), RenderError> {
    LayerEffectSpec::StrokeBorder {
        width_px,
        color_hex: color_hex.to_string(),
        opacity,
    }
    .validate()?;

    if width_px <= 1e-4 || opacity <= 1e-6 {
        return Ok(());
    }

    let w = canvas.width() as usize;
    let h = canvas.height() as usize;
    if w == 0 || h == 0 {
        return Ok(());
    }
    let pw = w
        .checked_add(2)
        .ok_or_else(|| RenderError::InvalidRequest("StrokeBorder width overflow".to_string()))?;
    let ph = h
        .checked_add(2)
        .ok_or_else(|| RenderError::InvalidRequest("StrokeBorder height overflow".to_string()))?;
    let padded_count = pw
        .checked_mul(ph)
        .ok_or_else(|| RenderError::InvalidRequest("StrokeBorder buffer overflow".to_string()))?;
    padded_count
        .checked_mul(std::mem::size_of::<f64>())
        .ok_or_else(|| {
            RenderError::InvalidRequest("StrokeBorder byte buffer overflow".to_string())
        })?;
    const DIST_INF: f64 = 1e12;

    // Padded grid: 1px outer ring is outside (0.0), interior pixels with alpha <= 0.05 are outside (0.0).
    let mut grid = vec![0.0_f64; padded_count];
    let src_pixels = canvas.pixels();
    for y in 0..h {
        let src_row = y * w;
        let dst_row = (y + 1) * pw + 1;
        for x in 0..w {
            let a = src_pixels[src_row + x].a;
            if a.is_finite() && a > 0.05 {
                grid[dst_row + x] = DIST_INF;
            }
        }
    }

    // Exact Felzenszwalb-Huttenlocher 2D Euclidean Distance Transform (separable 1D passes).
    let mut temp = vec![0.0_f64; padded_count];
    let mut row_out = vec![0.0_f64; pw];
    for y in 0..ph {
        let row_start = y * pw;
        edt_1d(&grid[row_start..row_start + pw], &mut row_out);
        temp[row_start..row_start + pw].copy_from_slice(&row_out);
    }

    let mut col_in = vec![0.0_f64; ph];
    let mut col_out = vec![0.0_f64; ph];
    for x in 0..pw {
        for y in 0..ph {
            col_in[y] = temp[y * pw + x];
        }
        edt_1d(&col_in, &mut col_out);
        for y in 0..ph {
            grid[y * pw + x] = col_out[y];
        }
    }

    let stroke_color = parse_hex_rgba(color_hex);
    let base_alpha = (opacity as f32).clamp(0.0, 1.0) * stroke_color.a.clamp(0.0, 1.0);
    let width_f = width_px as f32;

    let pixels = canvas.pixels_mut();
    for y in 0..h {
        let dst_row = y * w;
        let edt_row = (y + 1) * pw + 1;
        for x in 0..w {
            let px = &mut pixels[dst_row + x];
            if !px.a.is_finite() || px.a <= 1e-6 {
                if !px.a.is_finite() {
                    *px = LinearRgba::TRANSPARENT;
                }
                continue;
            }
            px.a = clamp_unit(px.a);
            let dist = grid[edt_row + x].sqrt() as f32;
            let coverage = clamp_unit(width_f + 1.0 - dist);
            if coverage <= 1e-6 {
                continue;
            }
            let mix = clamp_unit(base_alpha * coverage);
            let inv = 1.0 - mix;
            px.r = sanitize_nonneg(px.r) * inv + stroke_color.r * mix;
            px.g = sanitize_nonneg(px.g) * inv + stroke_color.g * mix;
            px.b = sanitize_nonneg(px.b) * inv + stroke_color.b * mix;
        }
    }

    Ok(())
}

/// Clips the canvas to an anti-aliased rounded rectangle evaluated in the layer's local space
/// (accounting for any free transform applied to the layer).
pub fn apply_rounded_mask_in_transform(
    canvas: &mut LinearCanvas,
    local_width: u32,
    local_height: u32,
    transform: &LayerTransformSpec,
    radius_px: f64,
) -> Result<(), RenderError> {
    LayerEffectSpec::RoundedMask { radius_px }.validate()?;
    transform.validate()?;
    if local_width == 0 || local_height == 0 {
        return Err(RenderError::InvalidRequest(
            "RoundedMask local dimensions must be positive".to_string(),
        ));
    }
    if radius_px <= 1e-4 {
        return Ok(());
    }

    let w = canvas.width();
    let h = canvas.height();
    let lw = local_width as f32;
    let lh = local_height as f32;
    let hx = lw * 0.5;
    let hy = lh * 0.5;
    let r = (radius_px as f32).min(hx).min(hy);
    let inner_x = (hx - r).max(0.0);
    let inner_y = (hy - r).max(0.0);

    let pixels = canvas.pixels_mut();
    for y in 0..h {
        let row = (y as usize) * (w as usize);
        let dy = y as f32 + 0.5;
        for x in 0..w {
            let px = &mut pixels[row + x as usize];
            if !px.a.is_finite() || px.a <= 1e-6 {
                if !px.a.is_finite() {
                    *px = LinearRgba::TRANSPARENT;
                }
                continue;
            }
            let (lx, ly) =
                transform.inverse_map_point(x as f32 + 0.5, dy, w, h, local_width, local_height);
            if !lx.is_finite() || !ly.is_finite() {
                *px = LinearRgba::TRANSPARENT;
                continue;
            }
            let dx_center = lx - hx;
            let dy_center = ly - hy;
            let qx = dx_center.abs() - inner_x;
            let qy = dy_center.abs() - inner_y;
            let out_x = qx.max(0.0);
            let out_y = qy.max(0.0);
            let out_len = out_x.hypot(out_y);
            let sdf = out_len + qx.max(qy).min(0.0) - r;
            if !sdf.is_finite() {
                *px = LinearRgba::TRANSPARENT;
                continue;
            }
            let sign_x = if dx_center >= 0.0 { 1.0 } else { -1.0 };
            let sign_y = if dy_center >= 0.0 { 1.0 } else { -1.0 };
            let (nx, ny) = if out_len > 1e-6 {
                (sign_x * (out_x / out_len), sign_y * (out_y / out_len))
            } else if qx > qy {
                (sign_x, 0.0)
            } else {
                (0.0, sign_y)
            };
            let canvas_sdf = transform.canvas_distance_along_normal(sdf, nx, ny);
            let cov = if canvas_sdf.is_finite() {
                (0.5 - canvas_sdf).clamp(0.0, 1.0)
            } else {
                0.0
            };
            px.a = clamp_unit(px.a * cov);
            if px.a <= 1e-6 {
                *px = LinearRgba::TRANSPARENT;
            }
        }
    }

    Ok(())
}

/// Applies an `AlphaMaskSpec` (rectangular, radial vignette, linear gradient, or luminance buffer)
/// by modulating each pixel's alpha channel smoothly.
pub fn apply_alpha_mask(
    canvas: &mut LinearCanvas,
    mask: &AlphaMaskSpec,
) -> Result<(), RenderError> {
    mask.validate()?;

    let w = canvas.width();
    let h = canvas.height();
    if w == 0 || h == 0 {
        return Ok(());
    }
    let wf = w as f32;
    let hf = h as f32;
    let pixels = canvas.pixels_mut();

    for y in 0..h {
        let ny = (y as f32 + 0.5) / hf;
        let row = (y as usize) * (w as usize);
        for x in 0..w {
            let px = &mut pixels[row + x as usize];
            if !px.a.is_finite() || px.a <= 1e-6 {
                if !px.a.is_finite() {
                    *px = LinearRgba::TRANSPARENT;
                }
                continue;
            }
            let nx = (x as f32 + 0.5) / wf;
            let m = evaluate_mask_factor(mask, nx, ny);
            px.a = clamp_unit(px.a * m);
            if px.a <= 1e-6 {
                *px = LinearRgba::TRANSPARENT;
            }
        }
    }

    Ok(())
}

fn evaluate_mask_factor(mask: &AlphaMaskSpec, nx: f32, ny: f32) -> f32 {
    let nx64 = f64::from(nx);
    let ny64 = f64::from(ny);
    let (raw, invert) = match mask {
        AlphaMaskSpec::Rect {
            x,
            y,
            width,
            height,
            feather,
            invert,
        } => {
            let dx = (*x - nx64).max((nx64 - *x) - *width);
            let dy = (*y - ny64).max((ny64 - *y) - *height);
            let dist = dx.max(0.0).hypot(dy.max(0.0)) + dx.max(dy).min(0.0);
            let val = if !dist.is_finite() {
                0.0
            } else if *feather <= 1e-6 {
                if dist <= 0.0 {
                    1.0
                } else {
                    0.0
                }
            } else {
                let f = *feather;
                let t = (dist / f + 0.5).clamp(0.0, 1.0);
                (1.0 - t * t * (3.0 - 2.0 * t)) as f32
            };
            (val, *invert)
        }
        AlphaMaskSpec::RadialVignette {
            center_x,
            center_y,
            inner_radius,
            outer_radius,
            invert,
        } => {
            let d = (nx64 - *center_x).hypot(ny64 - *center_y);
            let span = *outer_radius - *inner_radius;
            let val = if !d.is_finite() {
                0.0
            } else if span.abs() <= 1e-6 {
                if d <= *inner_radius {
                    1.0
                } else {
                    0.0
                }
            } else {
                let t = ((d - *inner_radius) / span).clamp(0.0, 1.0);
                (1.0 - t * t * (3.0 - 2.0 * t)) as f32
            };
            (val, *invert)
        }
        AlphaMaskSpec::LinearGradient {
            start_x,
            start_y,
            end_x,
            end_y,
            invert,
        } => {
            let vx = *end_x - *start_x;
            let vy = *end_y - *start_y;
            let len = vx.hypot(vy);
            let val = if len <= 0.0 || !len.is_finite() {
                1.0
            } else {
                let ux = vx / len;
                let uy = vy / len;
                let t_raw = if len > 1.0 {
                    ((nx64 - *start_x) / len) * ux + ((ny64 - *start_y) / len) * uy
                } else {
                    ((nx64 - *start_x) * ux + (ny64 - *start_y) * uy) / len
                };
                let t = if t_raw.is_nan() {
                    0.0
                } else {
                    t_raw.clamp(0.0, 1.0)
                };
                (1.0 - t * t * (3.0 - 2.0 * t)) as f32
            };
            (val, *invert)
        }
        AlphaMaskSpec::LuminanceBuffer {
            width,
            height,
            luma8,
            invert,
        } => {
            let max_x = (*width - 1) as f64;
            let max_y = (*height - 1) as f64;
            let sx = (nx64 * f64::from(*width) - 0.5).clamp(0.0, max_x);
            let sy = (ny64 * f64::from(*height) - 0.5).clamp(0.0, max_y);
            let x0 = (sx.floor() as u32).min(*width - 1);
            let y0 = (sy.floor() as u32).min(*height - 1);
            let x1 = (x0 + 1).min(*width - 1);
            let y1 = (y0 + 1).min(*height - 1);
            let tx = (sx - f64::from(x0)) as f32;
            let ty = (sy - f64::from(y0)) as f32;

            let l00 = f32::from(luma8[(y0 as usize) * (*width as usize) + (x0 as usize)]) / 255.0;
            let l10 = f32::from(luma8[(y0 as usize) * (*width as usize) + (x1 as usize)]) / 255.0;
            let l01 = f32::from(luma8[(y1 as usize) * (*width as usize) + (x0 as usize)]) / 255.0;
            let l11 = f32::from(luma8[(y1 as usize) * (*width as usize) + (x1 as usize)]) / 255.0;
            let top = l00 * (1.0 - tx) + l10 * tx;
            let bottom = l01 * (1.0 - tx) + l11 * tx;
            (top * (1.0 - ty) + bottom * ty, *invert)
        }
    };

    let out = if invert { 1.0 - raw } else { raw };
    if out.is_finite() {
        clamp_unit(out)
    } else {
        0.0
    }
}

#[inline]
fn clamp_unit(v: f32) -> f32 {
    if v.is_nan() || v == 0.0 {
        0.0
    } else {
        v.clamp(0.0, 1.0)
    }
}

#[inline]
fn sanitize_nonneg(v: f32) -> f32 {
    if v.is_finite() {
        if v <= 0.0 {
            0.0
        } else {
            v
        }
    } else if v.is_infinite() && v.is_sign_positive() {
        1.0
    } else {
        0.0
    }
}

fn build_gaussian_kernel(sigma: f32) -> Vec<f32> {
    if !sigma.is_finite() || sigma <= 0.0 {
        return vec![1.0];
    }
    let half = (sigma * 3.0).ceil().max(1.0) as usize;
    let size = half * 2 + 1;
    let inv_two_sigma_sq = 1.0 / (2.0 * sigma * sigma);
    if !inv_two_sigma_sq.is_finite() {
        return vec![1.0];
    }
    let mut weights = Vec::with_capacity(size);
    let mut sum = 0.0_f32;
    for i in 0..size {
        let d = i as f32 - half as f32;
        let w = (-d * d * inv_two_sigma_sq).exp();
        weights.push(w);
        sum += w;
    }
    if !sum.is_finite() || sum <= 0.0 {
        return vec![1.0];
    }
    for w in &mut weights {
        *w /= sum;
    }
    weights
}

fn blur_scalar_channel(channel: &mut [f32], w: usize, h: usize, sigma: f32) {
    if w == 0 || h == 0 || !sigma.is_finite() || sigma <= 1e-4 {
        return;
    }
    let kernel = build_gaussian_kernel(sigma);
    let half = (kernel.len() - 1) / 2;
    let Some(count) = w.checked_mul(h) else {
        return;
    };
    let mut horizontal = vec![0.0_f32; count];

    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let mut acc = 0.0_f32;
            for (k_idx, &weight) in kernel.iter().enumerate() {
                let offset = k_idx as isize - half as isize;
                let sx = x as isize + offset;
                if (0..w as isize).contains(&sx) {
                    acc += clamp_unit(channel[row + sx as usize]) * weight;
                }
            }
            horizontal[row + x] = acc;
        }
    }

    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let mut acc = 0.0_f32;
            for (k_idx, &weight) in kernel.iter().enumerate() {
                let offset = k_idx as isize - half as isize;
                let sy = y as isize + offset;
                if (0..h as isize).contains(&sy) {
                    acc += horizontal[(sy as usize) * w + x] * weight;
                }
            }
            channel[row + x] = clamp_unit(acc);
        }
    }
}

#[inline]
fn sample_alpha_bilinear(pixels: &[LinearRgba], width: u32, height: u32, x: f32, y: f32) -> f32 {
    if !(x > -1.0 && x < width as f32 && y > -1.0 && y < height as f32) {
        return 0.0;
    }
    let x0 = x.floor() as i32;
    let y0 = y.floor() as i32;
    let tx = x - x0 as f32;
    let ty = y - y0 as f32;

    let a00 = fetch_alpha(pixels, width, height, x0, y0);
    let a10 = fetch_alpha(pixels, width, height, x0 + 1, y0);
    let a01 = fetch_alpha(pixels, width, height, x0, y0 + 1);
    let a11 = fetch_alpha(pixels, width, height, x0 + 1, y0 + 1);

    let top = a00 * (1.0 - tx) + a10 * tx;
    let bottom = a01 * (1.0 - tx) + a11 * tx;
    clamp_unit(top * (1.0 - ty) + bottom * ty)
}

#[inline]
fn fetch_alpha(pixels: &[LinearRgba], width: u32, height: u32, x: i32, y: i32) -> f32 {
    if x < 0 || y < 0 || (x as u32) >= width || (y as u32) >= height {
        0.0
    } else {
        clamp_unit(pixels[(y as usize) * (width as usize) + (x as usize)].a)
    }
}

/// Exact squared Euclidean distance from every cell of a `width x height` grid to the nearest
/// `inside` cell (0.0 for inside cells), using separable linear-time passes.
pub(crate) fn squared_distance_to_mask(inside: &[bool], width: usize, height: usize) -> Vec<f64> {
    if width == 0 || height == 0 || width.checked_mul(height) != Some(inside.len()) {
        return Vec::new();
    }
    const DIST_INF: f64 = 1e12;
    let mut grid: Vec<f64> = inside
        .iter()
        .map(|&is_inside| if is_inside { 0.0 } else { DIST_INF })
        .collect();
    let mut row_out = vec![0.0_f64; width];
    for y in 0..height {
        let row = y * width;
        edt_1d(&grid[row..row + width], &mut row_out);
        grid[row..row + width].copy_from_slice(&row_out);
    }
    let mut col_in = vec![0.0_f64; height];
    let mut col_out = vec![0.0_f64; height];
    for x in 0..width {
        for y in 0..height {
            col_in[y] = grid[y * width + x];
        }
        edt_1d(&col_in, &mut col_out);
        for y in 0..height {
            grid[y * width + x] = col_out[y];
        }
    }
    grid
}

/// Felzenszwalb-Huttenlocher exact 1D squared Euclidean distance transform in `O(n)`.
fn edt_1d(f: &[f64], out: &mut [f64]) {
    let n = f.len();
    if n == 0 {
        return;
    }
    let mut v = vec![0usize; n];
    let mut z = vec![0.0_f64; n + 1];
    let mut k = 0usize;
    v[0] = 0;
    z[0] = f64::NEG_INFINITY;
    z[1] = f64::INFINITY;

    for q in 1..n {
        let fq = f[q];
        let qf = q as f64;
        let mut s;
        loop {
            let vk = v[k];
            let vkf = vk as f64;
            s = ((fq + qf * qf) - (f[vk] + vkf * vkf)) / (2.0 * (qf - vkf));
            if s <= z[k] && k > 0 {
                k -= 1;
            } else {
                break;
            }
        }
        k += 1;
        v[k] = q;
        z[k] = s;
        z[k + 1] = f64::INFINITY;
    }

    let mut env = 0usize;
    for (q, slot) in out.iter_mut().enumerate() {
        let qf = q as f64;
        while z[env + 1] < qf {
            env += 1;
        }
        let dx = qf - v[env] as f64;
        *slot = dx * dx + f[v[env]];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn luminance_buffer_f32_boundary_and_tiny_gaussian_kernel_stay_safe() {
        let width: u32 = 16_777_220;
        let mut luma8 = vec![0u8; width as usize];
        luma8[(width - 1) as usize] = 255;
        let mask = AlphaMaskSpec::LuminanceBuffer {
            width,
            height: 1,
            luma8,
            invert: false,
        };
        let edge = evaluate_mask_factor(&mask, 1.0, 0.5);
        assert!(edge.is_finite());
        assert!((edge - 1.0).abs() < 1e-6);

        let kernel = build_gaussian_kernel(1e-25);
        assert_eq!(kernel, vec![1.0]);

        assert_eq!(clamp_unit(-0.0).to_bits(), 0.0_f32.to_bits());
        assert_eq!(sanitize_nonneg(-0.0).to_bits(), 0.0_f32.to_bits());
    }
}
