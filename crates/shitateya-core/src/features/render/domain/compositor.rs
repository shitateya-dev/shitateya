//! Pure linear `f32` non-destructive canvas compositing, color grading, blending, and cropping.

use crate::features::render::domain::blend_modes::blend_linear_rgb;
use crate::features::render::domain::brush::{
    apply_brush_strokes, apply_brush_strokes_in_selection, apply_mask_stroke_to_mask_canvas,
    BrushStrokeSpec, BrushTarget, LayerBrushSession,
};
use crate::features::render::domain::color_space::{
    linear_luminance, linear_to_srgb, parse_hex_rgba, LinearRgba,
};
use crate::features::render::domain::curves::{apply_tone_curve, ToneCurveSpec};
use crate::features::render::domain::effects::{
    apply_alpha_mask, apply_drop_shadow, apply_gaussian_blur, apply_rounded_mask_in_transform,
    apply_stroke_border, AlphaMaskSpec, LayerEffectSpec,
};
use crate::features::render::domain::histogram::{compute_rgb_histogram, RgbHistogram};
use crate::features::render::domain::levels_hsl::{apply_hsl_to_canvas, apply_levels_to_canvas};
use crate::features::render::domain::presets::ColorGradePreset;
use crate::features::render::domain::selection::{
    apply_adjustment_in_selection, apply_tone_curve_in_selection, apply_with_selection,
    build_selection_mask, SelectionSpec,
};
use crate::features::render::domain::transform::{
    sample_bilinear_premultiplied, transform_layer_to_canvas, LayerTransformSpec,
};
use crate::features::render::domain::vector_layer::{
    paint_text_layer, render_shape_layer, TextCoverageMask, VectorContentSpec, VectorLayerSpec,
    VectorPlacement,
};
use crate::features::render::domain::{
    DecodedLayerImage, ProRenderRequest, RenderAdjustment, RenderBlendMode, RenderCropBounds,
    RenderError, RenderRequest, RetouchLayerSpec, RetouchRenderRequest,
};

/// Linear-light `f32` RGBA pixel buffer owned purely by the render domain.
#[derive(Debug, Clone)]
pub struct LinearCanvas {
    width: u32,
    height: u32,
    pixels: Vec<LinearRgba>,
}

impl LinearCanvas {
    pub fn solid(width: u32, height: u32, color: LinearRgba) -> Result<Self, RenderError> {
        let len = checked_pixel_count(width, height)?;
        Ok(Self {
            width,
            height,
            pixels: vec![color; len],
        })
    }

    pub fn from_decoded(decoded: &DecodedLayerImage) -> Result<Self, RenderError> {
        let pixel_count = checked_pixel_count(decoded.width, decoded.height)?;
        let expected_bytes = pixel_count.checked_mul(4).ok_or_else(|| {
            RenderError::InvalidRequest("Layer byte size exceeds memory bounds".to_string())
        })?;
        if decoded.rgba8.len() != expected_bytes {
            return Err(RenderError::InvalidRequest(format!(
                "Decoded layer buffer length {} does not match {}x{} RGBA8 ({})",
                decoded.rgba8.len(),
                decoded.width,
                decoded.height,
                expected_bytes
            )));
        }

        let mut pixels = Vec::with_capacity(pixel_count);
        for &[r, g, b, a] in decoded.rgba8.as_chunks::<4>().0 {
            pixels.push(LinearRgba::from_srgb_u8(r, g, b, a));
        }

        Ok(Self {
            width: decoded.width,
            height: decoded.height,
            pixels,
        })
    }

    /// Generates a deterministic neutral-toned color card when a layer has no external
    /// image file so empty/placeholder layers still composite into valid real images.
    pub fn color_card(
        width: u32,
        height: u32,
        layer_id: &str,
        layer_index: usize,
    ) -> Result<Self, RenderError> {
        let len = checked_pixel_count(width, height)?;
        let hash = layer_id
            .bytes()
            .fold((layer_index as u32).wrapping_mul(31), |acc, b| {
                acc.wrapping_mul(131).wrapping_add(u32::from(b))
            });
        let base_r = 46_u8.saturating_add((hash % 64) as u8);
        let base_g = 52_u8.saturating_add(((hash >> 6) % 64) as u8);
        let base_b = 60_u8.saturating_add(((hash >> 12) % 64) as u8);
        let accent = LinearRgba::from_srgb_u8(
            base_r.saturating_add(28),
            base_g.saturating_add(24),
            base_b.saturating_add(20),
            210,
        );
        let fill = LinearRgba::from_srgb_u8(base_r, base_g, base_b, 200);

        let mut pixels = vec![LinearRgba::TRANSPARENT; len];
        let margin_x = (width / 10).max(1).min(width / 2);
        let margin_y = (height / 10).max(1).min(height / 2);
        let border = (width.min(height) / 80).max(1);

        for y in margin_y..height.saturating_sub(margin_y) {
            let row = (y as usize) * (width as usize);
            let on_y_edge = y < margin_y + border || y.saturating_add(border) >= height - margin_y;
            for x in margin_x..width.saturating_sub(margin_x) {
                let on_x_edge =
                    x < margin_x + border || x.saturating_add(border) >= width - margin_x;
                pixels[row + x as usize] = if on_x_edge || on_y_edge { accent } else { fill };
            }
        }

        Ok(Self {
            width,
            height,
            pixels,
        })
    }

    pub fn width(&self) -> u32 {
        self.width
    }

    pub fn height(&self) -> u32 {
        self.height
    }

    pub(crate) fn from_pixels(
        width: u32,
        height: u32,
        pixels: Vec<LinearRgba>,
    ) -> Result<Self, RenderError> {
        let expected = checked_pixel_count(width, height)?;
        if pixels.len() != expected {
            return Err(RenderError::InvalidRequest(format!(
                "Linear pixel buffer length {} does not match {}x{}",
                pixels.len(),
                width,
                height
            )));
        }
        Ok(Self {
            width,
            height,
            pixels,
        })
    }

    pub(crate) fn pixels(&self) -> &[LinearRgba] {
        &self.pixels
    }

    pub(crate) fn pixels_mut(&mut self) -> &mut [LinearRgba] {
        &mut self.pixels
    }

    /// Transforms this layer onto a `target_width x target_height` canvas using bilinear sampling.
    pub fn transform_to_canvas(
        &self,
        target_width: u32,
        target_height: u32,
        transform: &LayerTransformSpec,
    ) -> Result<Self, RenderError> {
        transform_layer_to_canvas(self, target_width, target_height, transform)
    }

    /// Applies separable Gaussian blur in premultiplied linear RGBA space.
    pub fn apply_gaussian_blur(&mut self, radius: f64) -> Result<(), RenderError> {
        apply_gaussian_blur(self, radius)
    }

    /// Renders an offset Gaussian-blurred drop shadow behind the current layer silhouette.
    pub fn apply_drop_shadow(
        &mut self,
        offset_x: f64,
        offset_y: f64,
        blur_radius: f64,
        color_hex: &str,
        opacity: f64,
    ) -> Result<(), RenderError> {
        apply_drop_shadow(self, offset_x, offset_y, blur_radius, color_hex, opacity)
    }

    /// Draws an anti-aliased interior stroke hugging the layer's alpha silhouette.
    pub fn apply_stroke_border(
        &mut self,
        width_px: f64,
        color_hex: &str,
        opacity: f64,
    ) -> Result<(), RenderError> {
        apply_stroke_border(self, width_px, color_hex, opacity)
    }

    /// Clips the canvas to an anti-aliased rounded rectangle with corner radius `radius_px`.
    pub fn apply_rounded_mask(&mut self, radius_px: f64) -> Result<(), RenderError> {
        let w = self.width;
        let h = self.height;
        apply_rounded_mask_in_transform(self, w, h, &LayerTransformSpec::default(), radius_px)
    }

    /// Applies an alpha or luminance mask to modulate pixel opacity smoothly.
    pub fn apply_alpha_mask(&mut self, mask: &AlphaMaskSpec) -> Result<(), RenderError> {
        apply_alpha_mask(self, mask)
    }

    /// Applies a non-destructive color grading preset in linear light.
    pub fn apply_preset(&mut self, preset: ColorGradePreset) {
        self.apply_adjustment(&preset.to_adjustment());
    }

    /// Applies master RGB and per-channel monotone cubic spline tone curves in sRGB space.
    pub fn apply_tone_curve(&mut self, curve: &ToneCurveSpec) -> Result<(), RenderError> {
        apply_tone_curve(self, curve)
    }

    /// Applies an ordered stack of brush/mask strokes (`Paint`, `MaskHide`, `MaskReveal`).
    pub fn apply_brush_strokes(&mut self, strokes: &[BrushStrokeSpec]) -> Result<(), RenderError> {
        apply_brush_strokes(self, strokes)
    }

    /// Applies brush/mask strokes optionally clipped by a feathered selection mask.
    pub fn apply_brush_strokes_in_selection(
        &mut self,
        strokes: &[BrushStrokeSpec],
        selection: Option<&SelectionSpec>,
    ) -> Result<(), RenderError> {
        apply_brush_strokes_in_selection(self, strokes, selection)
    }

    /// Applies color adjustments exclusively inside a feathered selection region.
    pub fn apply_adjustment_in_selection(
        &mut self,
        adjustment: &RenderAdjustment,
        selection: &SelectionSpec,
    ) -> Result<(), RenderError> {
        apply_adjustment_in_selection(self, adjustment, selection)
    }

    /// Applies a tone curve exclusively inside a feathered selection region.
    pub fn apply_tone_curve_in_selection(
        &mut self,
        curve: &ToneCurveSpec,
        selection: &SelectionSpec,
    ) -> Result<(), RenderError> {
        apply_tone_curve_in_selection(self, curve, selection)
    }

    /// Samples a single sRGB RGBA8 pixel at `(x, y)` (for eyedropper color picking).
    pub fn sample_srgb_pixel(&self, x: u32, y: u32) -> Option<[u8; 4]> {
        if x >= self.width || y >= self.height {
            return None;
        }
        Some(self.pixel_at(x, y).to_srgb_u8())
    }

    /// Returns `true` when every pixel's RGBA linear `f32` channels are finite (no `NaN`/`Inf`).
    pub fn all_pixels_finite(&self) -> bool {
        self.pixels
            .iter()
            .all(|px| px.r.is_finite() && px.g.is_finite() && px.b.is_finite() && px.a.is_finite())
    }

    /// Computes the 256-bin real RGB + Rec.709 luminance histogram for this canvas.
    pub fn histogram(&self) -> RgbHistogram {
        compute_rgb_histogram(self)
    }

    pub fn to_rgba8(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.pixels.len() * 4);
        for pixel in &self.pixels {
            out.extend_from_slice(&pixel.to_srgb_u8());
        }
        out
    }

    /// Fits this layer into `target_width x target_height` preserving aspect ratio
    /// with bilinear sampling in linear light. Returns an exact copy on 1:1 size match.
    pub fn fit_to_canvas(
        &self,
        target_width: u32,
        target_height: u32,
    ) -> Result<Self, RenderError> {
        let len = checked_pixel_count(target_width, target_height)?;
        if self.width == 0 || self.height == 0 {
            return Err(RenderError::InvalidRequest(
                "Source canvas dimensions must be positive".to_string(),
            ));
        }
        if self.width == target_width && self.height == target_height {
            return Ok(self.clone());
        }

        let mut pixels = vec![LinearRgba::TRANSPARENT; len];

        let scale_x = target_width as f32 / self.width as f32;
        let scale_y = target_height as f32 / self.height as f32;
        let scale = scale_x.min(scale_y);
        let dst_w = ((self.width as f32 * scale).round() as u32).clamp(1, target_width);
        let dst_h = ((self.height as f32 * scale).round() as u32).clamp(1, target_height);
        let offset_x = (target_width - dst_w) / 2;
        let offset_y = (target_height - dst_h) / 2;

        let max_x = (self.width - 1) as f32;
        let max_y = (self.height - 1) as f32;
        for y in 0..dst_h {
            let src_y =
                (((y as f32 + 0.5) * (self.height as f32 / dst_h as f32)) - 0.5).clamp(0.0, max_y);
            let dst_row = ((offset_y + y) as usize) * (target_width as usize);
            for x in 0..dst_w {
                let src_x = (((x as f32 + 0.5) * (self.width as f32 / dst_w as f32)) - 0.5)
                    .clamp(0.0, max_x);
                pixels[dst_row + (offset_x + x) as usize] = sample_bilinear_premultiplied(
                    &self.pixels,
                    self.width,
                    self.height,
                    src_x,
                    src_y,
                );
            }
        }

        Ok(Self {
            width: target_width,
            height: target_height,
            pixels,
        })
    }

    /// Applies all 9 non-destructive color grading controls in linear `f32` space.
    pub fn apply_adjustment(&mut self, adj: &RenderAdjustment) {
        if adj.is_identity() {
            return;
        }

        let exposure = sanitize_param(adj.exposure, -5.0, 5.0) as f32;
        let contrast = sanitize_param(adj.contrast, -1.0, 1.0) as f32;
        let highlights = sanitize_param(adj.highlights, -1.0, 1.0) as f32;
        let shadows = sanitize_param(adj.shadows, -1.0, 1.0) as f32;
        let saturation = sanitize_param(adj.saturation, -1.0, 1.0) as f32;
        let temp = sanitize_param(adj.temperature, -1.0, 1.0) as f32;
        let tint = sanitize_param(adj.tint, -1.0, 1.0) as f32;
        let sharpness = sanitize_param(adj.sharpness, 0.0, 1.0) as f32;
        let vignette = sanitize_param(adj.vignette, -1.0, 1.0) as f32;

        let exposure_gain = exposure.exp2();
        let wb_r = (temp * 0.30 + tint * 0.10).exp2();
        let wb_g = (-tint * 0.20).exp2();
        let wb_b = (-temp * 0.30 + tint * 0.10).exp2();
        let contrast_factor = (1.0 + contrast).max(0.05);
        let sat_factor = (1.0 + saturation).max(0.0);

        for px in &mut self.pixels {
            if !px.a.is_finite() || px.a <= 0.0 {
                px.a = 0.0;
                px.r = sanitize_channel(px.r);
                px.g = sanitize_channel(px.g);
                px.b = sanitize_channel(px.b);
                continue;
            }
            px.a = px.a.clamp(0.0, 1.0);

            // 1. Exposure EV & white balance in linear light
            let mut r = sanitize_channel(px.r * exposure_gain * wb_r);
            let mut g = sanitize_channel(px.g * exposure_gain * wb_g);
            let mut b = sanitize_channel(px.b * exposure_gain * wb_b);

            // 2. Highlights & shadows tone shaping
            if highlights.abs() > 1e-6 || shadows.abs() > 1e-6 {
                let lum = linear_luminance(LinearRgba::new(r, g, b, px.a));
                let perceptual = linear_to_srgb(clamp_unit(lum));
                let shadow_weight = (1.0 - perceptual).powi(2);
                let highlight_weight = perceptual.powi(2);
                let tone_ev = shadows * 1.25 * shadow_weight + highlights * 1.25 * highlight_weight;
                let tone_gain = tone_ev.exp2();
                let shadow_toe = shadows.max(0.0) * 0.025 * shadow_weight;

                r = sanitize_channel(r * tone_gain + shadow_toe);
                g = sanitize_channel(g * tone_gain + shadow_toe);
                b = sanitize_channel(b * tone_gain + shadow_toe);
            }

            // 3. Contrast pivoted around linear 18% mid-gray
            if (contrast_factor - 1.0).abs() > 1e-6 {
                const PIVOT: f32 = 0.18;
                r = sanitize_channel((r - PIVOT) * contrast_factor + PIVOT);
                g = sanitize_channel((g - PIVOT) * contrast_factor + PIVOT);
                b = sanitize_channel((b - PIVOT) * contrast_factor + PIVOT);
            }

            // 4. Saturation around Rec.709 linear luminance
            if (sat_factor - 1.0).abs() > 1e-6 {
                let lum = linear_luminance(LinearRgba::new(r, g, b, px.a));
                r = sanitize_channel(lum + (r - lum) * sat_factor);
                g = sanitize_channel(lum + (g - lum) * sat_factor);
                b = sanitize_channel(lum + (b - lum) * sat_factor);
            }

            px.r = r;
            px.g = g;
            px.b = b;
        }

        if let Some(ref levels) = adj.levels {
            apply_levels_to_canvas(self, levels);
        }

        if let Some(ref hsl) = adj.hsl {
            apply_hsl_to_canvas(self, hsl);
        }

        if sharpness > 1e-6 {
            self.apply_unsharp_mask(sharpness * 1.5);
        }

        if vignette.abs() > 1e-6 {
            self.apply_vignette(vignette);
        }
    }

    /// Composites `top` over `self` using W3C straight-alpha compositing and the given blend mode.
    pub fn blend_over(&mut self, top: &Self, opacity: f32, mode: RenderBlendMode) {
        if self.width != top.width || self.height != top.height {
            return;
        }
        let layer_opacity = clamp_unit(opacity);
        if layer_opacity <= 0.0 {
            return;
        }

        for (dst, src) in self.pixels.iter_mut().zip(top.pixels.iter()) {
            let sa = clamp_unit(clamp_unit(src.a) * layer_opacity);
            if sa <= 0.0 {
                continue;
            }
            let da = clamp_unit(dst.a);
            let out_a = sa + da * (1.0 - sa);
            if !out_a.is_finite() || out_a <= 1e-6 {
                *dst = LinearRgba::TRANSPARENT;
                continue;
            }

            let d_rgb = [
                sanitize_channel(dst.r),
                sanitize_channel(dst.g),
                sanitize_channel(dst.b),
            ];
            let s_rgb = [
                sanitize_channel(src.r),
                sanitize_channel(src.g),
                sanitize_channel(src.b),
            ];
            let [br, bg, bb] = blend_linear_rgb(mode, d_rgb, s_rgb);
            let out_r = composite_blended_channel(d_rgb[0], s_rgb[0], br, da, sa, out_a);
            let out_g = composite_blended_channel(d_rgb[1], s_rgb[1], bg, da, sa, out_a);
            let out_b = composite_blended_channel(d_rgb[2], s_rgb[2], bb, da, sa, out_a);
            *dst = LinearRgba::new(out_r, out_g, out_b, out_a);
        }
    }

    /// Blends an evaluated non-destructive Adjustment layer (`adjusted`) back onto `self`,
    /// modulated by `opacity` and an optional per-pixel alpha `mask`, without altering canvas alpha.
    pub fn blend_adjustment_over(
        &mut self,
        adjusted: &Self,
        mask: Option<&Self>,
        opacity: f32,
        mode: RenderBlendMode,
    ) {
        if self.width != adjusted.width || self.height != adjusted.height {
            return;
        }
        if let Some(m) = mask {
            if m.width != self.width || m.height != self.height {
                return;
            }
        }
        let layer_opacity = clamp_unit(opacity);
        if layer_opacity <= 0.0 {
            return;
        }

        let mask_pixels = mask.map(Self::pixels);
        for (idx, (dst, adj)) in self
            .pixels
            .iter_mut()
            .zip(adjusted.pixels.iter())
            .enumerate()
        {
            if !dst.a.is_finite() {
                *dst = LinearRgba::TRANSPARENT;
                continue;
            }
            dst.a = clamp_unit(dst.a);
            if dst.a <= 1e-6 {
                continue;
            }
            let mask_alpha = mask_pixels
                .and_then(|mp| mp.get(idx))
                .map_or(1.0, |m| clamp_unit(m.a));
            let weight = clamp_unit(layer_opacity * mask_alpha);
            if weight <= 1e-6 {
                continue;
            }

            let d_rgb = [
                sanitize_channel(dst.r),
                sanitize_channel(dst.g),
                sanitize_channel(dst.b),
            ];
            let a_rgb = [
                sanitize_channel(adj.r),
                sanitize_channel(adj.g),
                sanitize_channel(adj.b),
            ];
            let [br, bg, bb] = blend_linear_rgb(mode, d_rgb, a_rgb);
            dst.r = sanitize_channel(d_rgb[0] + (br - d_rgb[0]) * weight);
            dst.g = sanitize_channel(d_rgb[1] + (bg - d_rgb[1]) * weight);
            dst.b = sanitize_channel(d_rgb[2] + (bb - d_rgb[2]) * weight);
        }
    }

    /// Crops the canvas to `bounds` non-destructively.
    pub fn crop(&self, bounds: &RenderCropBounds) -> Result<Self, RenderError> {
        if bounds.width == 0 || bounds.height == 0 {
            return Err(RenderError::InvalidRequest(
                "Crop width and height must be positive".to_string(),
            ));
        }
        let end_x = bounds.x.checked_add(bounds.width);
        let end_y = bounds.y.checked_add(bounds.height);
        if end_x.is_none_or(|x| x > self.width) || end_y.is_none_or(|y| y > self.height) {
            return Err(RenderError::InvalidRequest(format!(
                "Crop bounds ({}, {}, {}x{}) exceed canvas {}x{}",
                bounds.x, bounds.y, bounds.width, bounds.height, self.width, self.height
            )));
        }

        let len = checked_pixel_count(bounds.width, bounds.height)?;
        let mut pixels = Vec::with_capacity(len);
        let src_w = self.width as usize;
        let x0 = bounds.x as usize;
        let w = bounds.width as usize;

        for y in bounds.y..(bounds.y + bounds.height) {
            let row_start = (y as usize) * src_w + x0;
            pixels.extend_from_slice(&self.pixels[row_start..row_start + w]);
        }

        Ok(Self {
            width: bounds.width,
            height: bounds.height,
            pixels,
        })
    }

    #[inline]
    fn pixel_at(&self, x: u32, y: u32) -> LinearRgba {
        self.pixels[(y as usize) * (self.width as usize) + (x as usize)]
    }

    fn apply_unsharp_mask(&mut self, amount: f32) {
        if !amount.is_finite() || amount <= 0.0 || self.width < 3 || self.height < 3 {
            return;
        }
        let source = self.pixels.clone();
        let w = self.width as usize;
        let h = self.height as usize;

        for y in 0..h {
            let ym = y.saturating_sub(1);
            let yp = (y + 1).min(h - 1);
            for x in 0..w {
                let c11 = source[y * w + x];
                if !c11.a.is_finite() {
                    self.pixels[y * w + x] = LinearRgba::TRANSPARENT;
                    continue;
                }
                if c11.a <= 1e-6 {
                    continue;
                }
                let xm = x.saturating_sub(1);
                let xp = (x + 1).min(w - 1);

                // Alpha-weighted 3x3 Gaussian blur so transparent/semi-transparent neighbors
                // never inject halos or leak hidden RGB into visible edges.
                // Accumulate in f64 to avoid f32 overflow on finite high-HDR pixels.
                let neighbors = [
                    (source[ym * w + xm], 1.0_f64),
                    (source[ym * w + x], 2.0_f64),
                    (source[ym * w + xp], 1.0_f64),
                    (source[y * w + xm], 2.0_f64),
                    (c11, 4.0_f64),
                    (source[y * w + xp], 2.0_f64),
                    (source[yp * w + xm], 1.0_f64),
                    (source[yp * w + x], 2.0_f64),
                    (source[yp * w + xp], 1.0_f64),
                ];
                let mut sum_r = 0.0_f64;
                let mut sum_g = 0.0_f64;
                let mut sum_b = 0.0_f64;
                let mut sum_a = 0.0_f64;
                for (px, weight) in neighbors {
                    let wa = weight * f64::from(clamp_unit(px.a));
                    sum_r += f64::from(sanitize_channel(px.r)) * wa;
                    sum_g += f64::from(sanitize_channel(px.g)) * wa;
                    sum_b += f64::from(sanitize_channel(px.b)) * wa;
                    sum_a += wa;
                }
                if !sum_a.is_finite() || sum_a <= 1e-6 {
                    continue;
                }
                let blur_r = sum_r / sum_a;
                let blur_g = sum_g / sum_a;
                let blur_b = sum_b / sum_a;
                let c_r = f64::from(sanitize_channel(c11.r));
                let c_g = f64::from(sanitize_channel(c11.g));
                let c_b = f64::from(sanitize_channel(c11.b));
                let amt = f64::from(amount);

                let dst = &mut self.pixels[y * w + x];
                dst.r = sanitize_channel_f64(c_r + amt * (c_r - blur_r));
                dst.g = sanitize_channel_f64(c_g + amt * (c_g - blur_g));
                dst.b = sanitize_channel_f64(c_b + amt * (c_b - blur_b));
            }
        }
    }

    fn apply_vignette(&mut self, vignette: f32) {
        if self.width == 0 || self.height == 0 || !vignette.is_finite() {
            return;
        }
        let clamped_vig = vignette.clamp(-1.0, 1.0);
        let w = self.width as f32;
        let h = self.height as f32;
        for y in 0..self.height {
            let ny = ((y as f32 + 0.5) / h) * 2.0 - 1.0;
            let row = (y as usize) * (self.width as usize);
            for x in 0..self.width {
                let px = &mut self.pixels[row + x as usize];
                if !px.a.is_finite() || px.a <= 0.0 {
                    continue;
                }
                let nx = ((x as f32 + 0.5) / w) * 2.0 - 1.0;
                let radius_sq = (nx * nx + ny * ny) * 0.5;
                let falloff = smoothstep(0.20, 1.0, radius_sq);
                let gain = (clamped_vig * 2.0 * falloff).exp2();
                if gain.is_finite() {
                    px.r = sanitize_channel(sanitize_channel(px.r) * gain);
                    px.g = sanitize_channel(sanitize_channel(px.g) * gain);
                    px.b = sanitize_channel(sanitize_channel(px.b) * gain);
                }
            }
        }
    }
}

/// Evaluates the full non-destructive scene graph in linear `f32` space:
/// background -> visible layers (with per-layer grading & blend mode) -> master grade -> crop.
pub fn composite_scene(
    request: &RenderRequest,
    decoded_layers: &[Option<DecodedLayerImage>],
) -> Result<LinearCanvas, RenderError> {
    if decoded_layers.len() != request.layers.len() {
        return Err(RenderError::InvalidRequest(
            "Decoded layer count does not match render request layer count".to_string(),
        ));
    }
    validate_scene_dimensions(request.width, request.height)?;

    let background = parse_hex_rgba(&request.background_hex);
    let mut canvas = LinearCanvas::solid(request.width, request.height, background)?;

    for (index, (spec, decoded)) in request.layers.iter().zip(decoded_layers.iter()).enumerate() {
        validate_layer_opacity(&spec.id, spec.opacity)?;
        if !spec.visible || spec.opacity <= 0.0 {
            continue;
        }

        let mut layer_canvas = match decoded {
            Some(img) => {
                LinearCanvas::from_decoded(img)?.fit_to_canvas(request.width, request.height)?
            }
            None => LinearCanvas::color_card(request.width, request.height, &spec.id, index)?,
        };

        layer_canvas.apply_adjustment(&spec.adjustment);
        let blend_mode = RenderBlendMode::from_key(&spec.blend_mode_key)?;
        canvas.blend_over(&layer_canvas, spec.opacity as f32, blend_mode);
    }

    canvas.apply_adjustment(&request.master_adjustment);

    if let Some(ref crop_bounds) = request.crop {
        canvas = canvas.crop(crop_bounds)?;
    }

    Ok(canvas)
}

/// Evaluates the full extended non-destructive scene graph in linear `f32` space:
/// background -> visible layers (preset & grade -> free transform -> ordered effects & masks -> blend)
/// -> master preset & grade -> crop.
pub fn composite_pro_scene(
    request: &ProRenderRequest,
    decoded_layers: &[Option<DecodedLayerImage>],
) -> Result<LinearCanvas, RenderError> {
    let retouch_request = RetouchRenderRequest::from(request);
    composite_retouch_scene(&retouch_request, decoded_layers)
}

/// Source content of one retouch layer handed to the compositor.
#[derive(Debug, Clone, Copy)]
pub enum RetouchLayerSource<'a> {
    /// No external content: shape layers draw themselves, text layers stay empty, and
    /// other layers fall back to a neutral placeholder card.
    Empty,
    /// Decoded raster image placed through the layer's free transform.
    Raster(&'a DecodedLayerImage),
    /// Vector SVG already rasterized directly into the canvas grid through the layer's transform,
    /// paired with its intrinsic SVG dimensions so transform-aware effects (e.g. `RoundedMask`)
    /// stay exact without intermediate bilinear scaling.
    PretransformedSvg {
        image: &'a DecodedLayerImage,
        intrinsic_width: u32,
        intrinsic_height: u32,
    },
    /// Glyph coverage already laid out through the layer's placement on the canvas grid.
    Text(&'a TextCoverageMask),
}

impl<'a> From<Option<&'a DecodedLayerImage>> for RetouchLayerSource<'a> {
    fn from(decoded: Option<&'a DecodedLayerImage>) -> Self {
        decoded.map_or(Self::Empty, Self::Raster)
    }
}

/// Evaluates the full retouching scene graph in linear `f32` space, unifying tone curves,
/// soft brush/mask strokes, feathered selections, free transforms, ordered effects, and crop.
pub fn composite_retouch_scene(
    request: &RetouchRenderRequest,
    decoded_layers: &[Option<DecodedLayerImage>],
) -> Result<LinearCanvas, RenderError> {
    let sources: Vec<RetouchLayerSource<'_>> = decoded_layers
        .iter()
        .map(|decoded| RetouchLayerSource::from(decoded.as_ref()))
        .collect();
    composite_retouch_layers(request, &sources)
}

/// Evaluates the full retouching scene graph from per-layer sources (raster images, laid-out text
/// coverage, or self-drawn shapes) in linear `f32` space.
pub fn composite_retouch_layers(
    request: &RetouchRenderRequest,
    sources: &[RetouchLayerSource<'_>],
) -> Result<LinearCanvas, RenderError> {
    if sources.len() != request.layers.len() {
        return Err(RenderError::InvalidRequest(
            "Decoded layer count does not match retouch render request layer count".to_string(),
        ));
    }
    validate_scene_dimensions(request.width, request.height)?;

    let background = parse_hex_rgba(&request.background_hex);
    let mut canvas = LinearCanvas::solid(request.width, request.height, background)?;

    for (index, (spec, source)) in request.layers.iter().zip(sources.iter()).enumerate() {
        let base = &spec.base;
        validate_layer_opacity(&base.id, base.opacity)?;
        if !base.visible || base.opacity <= 0.0 {
            continue;
        }
        let blend_mode = RenderBlendMode::from_key(&base.blend_mode_key)?;
        if spec.is_adjustment {
            let (adjusted, mask) = render_adjustment_layer(&canvas, spec)?;
            canvas.blend_adjustment_over(&adjusted, mask.as_ref(), base.opacity as f32, blend_mode);
        } else {
            let layer_canvas =
                render_retouch_layer(request.width, request.height, spec, *source, index)?;
            canvas.blend_over(&layer_canvas, base.opacity as f32, blend_mode);
        }
    }

    apply_grade_and_curve(
        &mut canvas,
        request.master_preset,
        &request.master_adjustment,
        request.tone_curve.as_ref(),
        request.selection.as_ref(),
    )?;

    if let Some(ref crop_bounds) = request.crop {
        canvas = canvas.crop(crop_bounds)?;
    }

    Ok(canvas)
}

/// Renders one retouch layer onto a `canvas_width x canvas_height` grid: places its content
/// (raster through the free transform, or text/shapes drawn directly at the transformed position),
/// applies grade, tone curve, brush strokes, and ordered effects, ready for blending.
pub(crate) fn render_retouch_layer(
    canvas_width: u32,
    canvas_height: u32,
    spec: &RetouchLayerSpec,
    source: RetouchLayerSource<'_>,
    index: usize,
) -> Result<LinearCanvas, RenderError> {
    let base = &spec.base;
    let (mut layer_canvas, (src_w, src_h)) = match (&spec.vector, source) {
        (Some(vector), RetouchLayerSource::Empty | RetouchLayerSource::Text(_)) => {
            let mut placed =
                place_vector_content(canvas_width, canvas_height, spec, vector, source)?;
            apply_grade_and_curve(
                &mut placed,
                base.color_preset,
                &base.adjustment,
                spec.tone_curve.as_ref(),
                spec.selection.as_ref(),
            )?;
            (placed, (vector.layout_width, vector.layout_height))
        }
        (
            _,
            RetouchLayerSource::PretransformedSvg {
                image,
                intrinsic_width,
                intrinsic_height,
            },
        ) => {
            if image.width != canvas_width || image.height != canvas_height {
                return Err(RenderError::InvalidRequest(format!(
                    "Pretransformed SVG layer size {}x{} does not match canvas {}x{}",
                    image.width, image.height, canvas_width, canvas_height
                )));
            }
            let mut placed = LinearCanvas::from_decoded(image)?;
            apply_grade_and_curve(
                &mut placed,
                base.color_preset,
                &base.adjustment,
                spec.tone_curve.as_ref(),
                spec.selection.as_ref(),
            )?;
            (placed, (intrinsic_width, intrinsic_height))
        }
        _ => place_raster_content(canvas_width, canvas_height, spec, source, index)?,
    };

    let has_brush_effects = base
        .effects
        .iter()
        .any(|fx| matches!(fx, LayerEffectSpec::BrushStroke(_)));
    let mut brush_session = if !spec.brush_strokes.is_empty() || has_brush_effects {
        Some(LayerBrushSession::new(
            layer_canvas.width(),
            layer_canvas.height(),
            spec.selection.as_ref(),
            spec.mask_disabled,
            spec.mask_inverted,
        )?)
    } else {
        None
    };

    if let Some(ref mut session) = brush_session {
        for stroke in &spec.brush_strokes {
            session.apply_stroke(&mut layer_canvas, stroke)?;
        }
    }

    for effect in &base.effects {
        match effect {
            LayerEffectSpec::GaussianBlur { radius } => {
                if let Some(ref mut session) = brush_session {
                    session.flush_mask_phase(&mut layer_canvas);
                }
                if let Some(sel) = spec.selection.as_ref() {
                    apply_with_selection(&mut layer_canvas, sel, |working| {
                        working.apply_gaussian_blur(*radius)
                    })?;
                } else {
                    layer_canvas.apply_gaussian_blur(*radius)?;
                }
            }
            LayerEffectSpec::DropShadow {
                offset_x,
                offset_y,
                blur_radius,
                color_hex,
                opacity,
            } => {
                if let Some(ref mut session) = brush_session {
                    session.flush_mask_phase(&mut layer_canvas);
                }
                layer_canvas.apply_drop_shadow(
                    *offset_x,
                    *offset_y,
                    *blur_radius,
                    color_hex,
                    *opacity,
                )?;
            }
            LayerEffectSpec::StrokeBorder {
                width_px,
                color_hex,
                opacity,
            } => {
                if let Some(ref mut session) = brush_session {
                    session.flush_mask_phase(&mut layer_canvas);
                }
                layer_canvas.apply_stroke_border(*width_px, color_hex, *opacity)?;
            }
            LayerEffectSpec::RoundedMask { radius_px } => {
                if let Some(ref mut session) = brush_session {
                    session.flush_mask_phase(&mut layer_canvas);
                }
                apply_rounded_mask_in_transform(
                    &mut layer_canvas,
                    src_w,
                    src_h,
                    &base.transform,
                    *radius_px,
                )?;
            }
            LayerEffectSpec::AlphaMask(mask) => {
                if let Some(ref mut session) = brush_session {
                    session.flush_mask_phase(&mut layer_canvas);
                }
                layer_canvas.apply_alpha_mask(mask)?;
            }
            LayerEffectSpec::ToneCurve(curve) => {
                if let Some(sel) = spec.selection.as_ref() {
                    apply_tone_curve_in_selection(&mut layer_canvas, curve, sel)?;
                } else {
                    layer_canvas.apply_tone_curve(curve)?;
                }
            }
            LayerEffectSpec::BrushStroke(stroke) => {
                if let Some(ref mut session) = brush_session {
                    session.apply_stroke(&mut layer_canvas, stroke)?;
                }
            }
        }
    }

    if let Some(ref mut session) = brush_session {
        session.flush_mask_phase(&mut layer_canvas);
    }

    Ok(layer_canvas)
}

/// Draws text coverage or a shape at its transformed position on the canvas grid.
fn place_vector_content(
    canvas_width: u32,
    canvas_height: u32,
    spec: &RetouchLayerSpec,
    vector: &VectorLayerSpec,
    source: RetouchLayerSource<'_>,
) -> Result<LinearCanvas, RenderError> {
    let placement = VectorPlacement::new(
        vector.layout_width,
        vector.layout_height,
        canvas_width,
        canvas_height,
        &spec.base.transform,
    );
    match (&vector.content, source) {
        (VectorContentSpec::Shape(shape), _) => render_shape_layer(shape, &placement),
        (VectorContentSpec::Text(text), RetouchLayerSource::Text(mask)) => {
            paint_text_layer(mask, text, &placement)
        }
        // Text without laid-out glyphs has nothing to draw; never show a placeholder card.
        (VectorContentSpec::Text(_), _) => {
            LinearCanvas::solid(canvas_width, canvas_height, LinearRgba::TRANSPARENT)
        }
    }
}

/// Places a raster image (or the neutral placeholder card) through the layer's free transform,
/// returning the canvas and the source dimensions used by transform-aware effects.
fn place_raster_content(
    canvas_width: u32,
    canvas_height: u32,
    spec: &RetouchLayerSpec,
    source: RetouchLayerSource<'_>,
    index: usize,
) -> Result<(LinearCanvas, (u32, u32)), RenderError> {
    let base = &spec.base;
    let mut source_canvas = match source {
        RetouchLayerSource::Raster(img) => LinearCanvas::from_decoded(img)?,
        _ => match spec.solid_fill_hex.as_deref() {
            Some(hex) => LinearCanvas::solid(canvas_width, canvas_height, parse_hex_rgba(hex))?,
            None => LinearCanvas::color_card(canvas_width, canvas_height, &base.id, index)?,
        },
    };
    let source_size = (source_canvas.width(), source_canvas.height());

    let layer_canvas = if let Some(ref layer_selection) = spec.selection {
        // Selection coordinates live in canvas pixel space, so transform first then apply
        // selection-scoped color grading and tone curves cleanly on the canvas grid.
        let mut transformed =
            source_canvas.transform_to_canvas(canvas_width, canvas_height, &base.transform)?;
        apply_grade_and_curve(
            &mut transformed,
            base.color_preset,
            &base.adjustment,
            spec.tone_curve.as_ref(),
            Some(layer_selection),
        )?;
        transformed
    } else {
        apply_grade_and_curve(
            &mut source_canvas,
            base.color_preset,
            &base.adjustment,
            spec.tone_curve.as_ref(),
            None,
        )?;
        source_canvas.transform_to_canvas(canvas_width, canvas_height, &base.transform)?
    };
    Ok((layer_canvas, source_size))
}

pub(crate) fn apply_grade_and_curve(
    canvas: &mut LinearCanvas,
    preset: Option<ColorGradePreset>,
    adjustment: &RenderAdjustment,
    tone_curve: Option<&ToneCurveSpec>,
    selection: Option<&SelectionSpec>,
) -> Result<(), RenderError> {
    let has_preset = preset.is_some();
    let has_adj = !adjustment.is_identity();
    let has_curve = tone_curve.is_some_and(|c| !c.is_identity());
    if !has_preset && !has_adj && !has_curve {
        return Ok(());
    }

    let apply_ops = |target: &mut LinearCanvas| -> Result<(), RenderError> {
        if let Some(p) = preset {
            target.apply_preset(p);
        }
        target.apply_adjustment(adjustment);
        if let Some(curve) = tone_curve {
            target.apply_tone_curve(curve)?;
        }
        Ok(())
    };

    if let Some(sel) = selection {
        apply_with_selection(canvas, sel, apply_ops)
    } else {
        apply_ops(canvas)
    }
}

/// Evaluates a non-destructive Adjustment layer directly over the accumulated `below` canvas.
/// Never draws a placeholder color card: grades `below` with the layer's color adjustment,
/// tone curve, and optional mask effects/brush strokes, returning `(graded_canvas, optional_mask)`.
pub(crate) fn render_adjustment_layer(
    below: &LinearCanvas,
    spec: &RetouchLayerSpec,
) -> Result<(LinearCanvas, Option<LinearCanvas>), RenderError> {
    let base = &spec.base;
    let mut adjusted = below.clone();

    apply_grade_and_curve(
        &mut adjusted,
        base.color_preset,
        &base.adjustment,
        spec.tone_curve.as_ref(),
        spec.selection.as_ref(),
    )?;

    let selection_mask = match spec.selection.as_ref() {
        Some(sel) => Some(build_selection_mask(below.width(), below.height(), sel)?),
        None => None,
    };

    let mut mask: Option<LinearCanvas> = None;
    let mut mask_strokes: Vec<BrushStrokeSpec> = Vec::new();
    for stroke in &spec.brush_strokes {
        if matches!(
            stroke.target,
            BrushTarget::MaskHide | BrushTarget::MaskReveal
        ) {
            stroke.validate()?;
            if !stroke.points.is_empty() && stroke.opacity > 1e-6 {
                mask_strokes.push(stroke.clone());
            }
        }
    }
    if !mask_strokes.is_empty() {
        let mut mask_canvas = LinearCanvas::solid(
            below.width(),
            below.height(),
            LinearRgba::new(1.0, 1.0, 1.0, 1.0),
        )?;
        for stroke in &mask_strokes {
            apply_mask_stroke_to_mask_canvas(&mut mask_canvas, stroke, selection_mask.as_ref())?;
        }
        mask = Some(mask_canvas);
    }

    for effect in &base.effects {
        match effect {
            LayerEffectSpec::GaussianBlur { radius } => {
                if let Some(sel) = spec.selection.as_ref() {
                    apply_with_selection(&mut adjusted, sel, |working| {
                        working.apply_gaussian_blur(*radius)
                    })?;
                } else {
                    adjusted.apply_gaussian_blur(*radius)?;
                }
            }
            LayerEffectSpec::ToneCurve(curve) => {
                if let Some(sel) = spec.selection.as_ref() {
                    apply_tone_curve_in_selection(&mut adjusted, curve, sel)?;
                } else {
                    adjusted.apply_tone_curve(curve)?;
                }
            }
            LayerEffectSpec::AlphaMask(alpha_mask) => {
                let mask_canvas = match mask.as_mut() {
                    Some(existing) => existing,
                    None => {
                        mask = Some(LinearCanvas::solid(
                            below.width(),
                            below.height(),
                            LinearRgba::new(1.0, 1.0, 1.0, 1.0),
                        )?);
                        mask.as_mut().expect("mask canvas just initialized")
                    }
                };
                mask_canvas.apply_alpha_mask(alpha_mask)?;
            }
            LayerEffectSpec::RoundedMask { radius_px } => {
                let mask_canvas = match mask.as_mut() {
                    Some(existing) => existing,
                    None => {
                        mask = Some(LinearCanvas::solid(
                            below.width(),
                            below.height(),
                            LinearRgba::new(1.0, 1.0, 1.0, 1.0),
                        )?);
                        mask.as_mut().expect("mask canvas just initialized")
                    }
                };
                apply_rounded_mask_in_transform(
                    mask_canvas,
                    below.width(),
                    below.height(),
                    &base.transform,
                    *radius_px,
                )?;
            }
            LayerEffectSpec::BrushStroke(stroke)
                if matches!(
                    stroke.target,
                    BrushTarget::MaskHide | BrushTarget::MaskReveal
                ) =>
            {
                stroke.validate()?;
                if stroke.points.is_empty() || stroke.opacity <= 1e-6 {
                    continue;
                }
                let mask_canvas = match mask.as_mut() {
                    Some(existing) => existing,
                    None => {
                        mask = Some(LinearCanvas::solid(
                            below.width(),
                            below.height(),
                            LinearRgba::new(1.0, 1.0, 1.0, 1.0),
                        )?);
                        mask.as_mut().expect("mask canvas just initialized")
                    }
                };
                apply_mask_stroke_to_mask_canvas(mask_canvas, stroke, selection_mask.as_ref())?;
            }
            LayerEffectSpec::DropShadow { .. }
            | LayerEffectSpec::StrokeBorder { .. }
            | LayerEffectSpec::BrushStroke(_) => {}
        }
    }

    if spec.mask_disabled {
        mask = None;
    } else if spec.mask_inverted {
        if let Some(ref mut mask_canvas) = mask {
            for px in mask_canvas.pixels_mut() {
                px.a = clamp_unit(1.0 - clamp_unit(px.a));
            }
        }
    }

    Ok((adjusted, mask))
}

const MAX_SCENE_DIMENSION: u32 = 16_384;

fn validate_scene_dimensions(width: u32, height: u32) -> Result<(), RenderError> {
    if width == 0 || height == 0 {
        return Err(RenderError::InvalidRequest(
            "Render dimensions must be positive".to_string(),
        ));
    }
    if width > MAX_SCENE_DIMENSION || height > MAX_SCENE_DIMENSION {
        return Err(RenderError::InvalidRequest(format!(
            "Render dimensions exceed {MAX_SCENE_DIMENSION}px limit"
        )));
    }
    Ok(())
}

fn validate_layer_opacity(layer_id: &str, opacity: f64) -> Result<(), RenderError> {
    if !opacity.is_finite() || !(0.0..=1.0).contains(&opacity) {
        return Err(RenderError::InvalidRequest(format!(
            "Layer '{layer_id}' opacity must be finite and between 0.0 and 1.0"
        )));
    }
    Ok(())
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
fn sanitize_channel(v: f32) -> f32 {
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

#[inline]
fn sanitize_channel_f64(v: f64) -> f32 {
    if v.is_finite() {
        if v <= 0.0 {
            0.0
        } else {
            v.min(f64::from(f32::MAX)) as f32
        }
    } else if v.is_infinite() && v.is_sign_positive() {
        1.0
    } else {
        0.0
    }
}

#[inline]
fn sanitize_param(v: f64, min: f64, max: f64) -> f64 {
    if v.is_finite() {
        let clamped = v.clamp(min, max);
        if clamped == 0.0 {
            0.0
        } else {
            clamped
        }
    } else {
        0.0
    }
}

#[inline]
fn composite_blended_channel(
    dst: f32,
    src: f32,
    blended: f32,
    da: f32,
    sa: f32,
    out_a: f32,
) -> f32 {
    let da64 = f64::from(da);
    let sa64 = f64::from(sa);
    let out_a64 = f64::from(out_a);
    let mixed_src = (1.0 - da64) * f64::from(src) + da64 * f64::from(blended);
    sanitize_channel_f64((sa64 * mixed_src + da64 * (1.0 - sa64) * f64::from(dst)) / out_a64)
}

#[inline]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = clamp_unit((x - edge0) / (edge1 - edge0));
    t * t * (3.0 - 2.0 * t)
}

fn checked_pixel_count(width: u32, height: u32) -> Result<usize, RenderError> {
    if width == 0 || height == 0 {
        return Err(RenderError::InvalidRequest(
            "Canvas dimensions must be positive".to_string(),
        ));
    }
    let count = (width as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| {
            RenderError::InvalidRequest("Canvas dimensions overflow pixel buffer size".to_string())
        })?;
    count
        .checked_mul(std::mem::size_of::<LinearRgba>())
        .ok_or_else(|| {
            RenderError::InvalidRequest("Canvas dimensions overflow byte buffer size".to_string())
        })?;
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn negative_zero_normalizes_to_positive_zero() {
        assert_eq!(clamp_unit(-0.0).to_bits(), 0.0_f32.to_bits());
        assert_eq!(sanitize_channel(-0.0).to_bits(), 0.0_f32.to_bits());
        assert_eq!(sanitize_channel_f64(-0.0).to_bits(), 0.0_f32.to_bits());
        assert_eq!(sanitize_param(-0.0, -5.0, 5.0).to_bits(), 0.0_f64.to_bits());
    }

    #[test]
    fn blend_adjustment_over_normalizes_out_of_range_and_negative_zero_alpha() {
        let adjusted =
            LinearCanvas::solid(2, 2, LinearRgba::new(0.8, 0.2, 0.2, 1.0)).expect("adjusted");

        let mut high_a =
            LinearCanvas::solid(2, 2, LinearRgba::new(0.2, 0.4, 0.6, 5.0)).expect("high_a");
        high_a.blend_adjustment_over(&adjusted, None, 0.5, RenderBlendMode::Normal);
        assert_eq!(high_a.pixels()[0].a, 1.0);

        let mut neg_a =
            LinearCanvas::solid(2, 2, LinearRgba::new(0.2, 0.4, 0.6, -0.5)).expect("neg_a");
        neg_a.blend_adjustment_over(&adjusted, None, 0.5, RenderBlendMode::Normal);
        assert_eq!(neg_a.pixels()[0].a.to_bits(), 0.0_f32.to_bits());

        let mut neg_zero_a =
            LinearCanvas::solid(2, 2, LinearRgba::new(0.2, 0.4, 0.6, -0.0)).expect("neg_zero_a");
        neg_zero_a.blend_adjustment_over(&adjusted, None, 0.5, RenderBlendMode::Normal);
        assert_eq!(neg_zero_a.pixels()[0].a.to_bits(), 0.0_f32.to_bits());
    }
}
