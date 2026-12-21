//! Pure non-destructive soft/hard brush rasterizer for layer painting (`Paint`) and
//! alpha-mask sculpting (`MaskHide` / `MaskReveal`) with arc-length stamp interpolation.

use serde::{Deserialize, Serialize};

use crate::features::render::domain::color_space::{parse_hex_rgba, LinearRgba};
use crate::features::render::domain::selection::{
    build_selection_mask, SelectionMask, SelectionSpec,
};
use crate::features::render::domain::{LinearCanvas, RenderError};

/// Target operation performed by a brush stroke.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BrushTarget {
    /// Paints pigment onto the layer canvas using straight-alpha source-over blending.
    Paint,
    /// Reveals masked-out areas of the layer smoothly back toward original layer opacity.
    MaskReveal,
    /// Hides (partially or fully erases) areas of the layer non-destructively via alpha masking.
    MaskHide,
}

/// Control point along a brush stroke path in canvas pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct BrushPoint {
    pub x: f32,
    pub y: f32,
    #[serde(default = "default_pressure")]
    pub pressure: f32,
}

impl BrushPoint {
    pub const fn new(x: f32, y: f32) -> Self {
        Self {
            x,
            y,
            pressure: 1.0,
        }
    }

    pub const fn with_pressure(x: f32, y: f32, pressure: f32) -> Self {
        Self { x, y, pressure }
    }
}

/// Non-destructive brush stroke specification rasterized as evenly spaced radial stamps.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BrushStrokeSpec {
    pub target: BrushTarget,
    pub points: Vec<BrushPoint>,
    pub radius_px: f32,
    #[serde(default = "default_hardness")]
    pub hardness: f32,
    #[serde(default = "default_opacity")]
    pub opacity: f32,
    #[serde(default = "default_color_hex")]
    pub color_hex: String,
    #[serde(default = "default_spacing")]
    pub spacing: f32,
}

impl BrushStrokeSpec {
    pub fn validate(&self) -> Result<(), RenderError> {
        if !self.radius_px.is_finite() || self.radius_px <= 0.0 || self.radius_px > 2048.0 {
            return Err(RenderError::InvalidRequest(
                "Brush radius_px must be finite and within (0.0, 2048.0]".to_string(),
            ));
        }
        if !self.hardness.is_finite() || !(0.0..=1.0).contains(&self.hardness) {
            return Err(RenderError::InvalidRequest(
                "Brush hardness must be finite and within [0.0, 1.0]".to_string(),
            ));
        }
        if !self.opacity.is_finite() || !(0.0..=1.0).contains(&self.opacity) {
            return Err(RenderError::InvalidRequest(
                "Brush opacity must be finite and within [0.0, 1.0]".to_string(),
            ));
        }
        if !self.spacing.is_finite() || !(0.05..=4.0).contains(&self.spacing) {
            return Err(RenderError::InvalidRequest(
                "Brush spacing must be finite and within [0.05, 4.0]".to_string(),
            ));
        }
        if self.target == BrushTarget::Paint && self.color_hex.trim().is_empty() {
            return Err(RenderError::InvalidRequest(
                "Paint brush color_hex must not be empty".to_string(),
            ));
        }
        for (idx, pt) in self.points.iter().enumerate() {
            if !pt.x.is_finite() || !pt.y.is_finite() {
                return Err(RenderError::InvalidRequest(format!(
                    "Brush point {idx} coordinates must be finite"
                )));
            }
            if !pt.pressure.is_finite() || !(0.0..=1.0).contains(&pt.pressure) {
                return Err(RenderError::InvalidRequest(format!(
                    "Brush point {idx} pressure must be finite and within [0.0, 1.0]"
                )));
            }
        }
        Ok(())
    }
}

/// Applies a single brush stroke (`Paint`, `MaskHide`, or `MaskReveal`) to `canvas`.
pub fn apply_brush_stroke(
    canvas: &mut LinearCanvas,
    stroke: &BrushStrokeSpec,
) -> Result<(), RenderError> {
    apply_brush_strokes(canvas, std::slice::from_ref(stroke))
}

/// Applies an ordered stack of brush strokes (`Paint`, `MaskHide`, `MaskReveal`) non-destructively.
///
/// Layer mask strokes (`MaskHide` / `MaskReveal`) operate on a dedicated mask channel rather than
/// destroying RGB pigment, so a subsequent `MaskReveal` stroke cleanly restores previously hidden
/// areas back to the layer's base opacity.
pub fn apply_brush_strokes(
    canvas: &mut LinearCanvas,
    strokes: &[BrushStrokeSpec],
) -> Result<(), RenderError> {
    apply_brush_strokes_with_mask(canvas, strokes, None)
}

/// Applies an ordered stack of brush strokes optionally clipped to a feathered `SelectionSpec`.
pub fn apply_brush_strokes_in_selection(
    canvas: &mut LinearCanvas,
    strokes: &[BrushStrokeSpec],
    selection: Option<&SelectionSpec>,
) -> Result<(), RenderError> {
    let mask = match selection {
        Some(spec) => Some(build_selection_mask(canvas.width(), canvas.height(), spec)?),
        None => None,
    };
    apply_brush_strokes_with_mask(canvas, strokes, mask.as_ref())
}

pub(crate) fn apply_brush_strokes_with_mask(
    canvas: &mut LinearCanvas,
    strokes: &[BrushStrokeSpec],
    selection_mask: Option<&SelectionMask>,
) -> Result<(), RenderError> {
    if strokes.is_empty() {
        return Ok(());
    }
    for stroke in strokes {
        stroke.validate()?;
    }

    let w = canvas.width();
    let h = canvas.height();
    if let Some(mask) = selection_mask {
        if mask.width() != w || mask.height() != h {
            return Err(RenderError::InvalidRequest(format!(
                "Selection mask {}x{} does not match canvas {}x{}",
                mask.width(),
                mask.height(),
                w,
                h
            )));
        }
    }

    let pixel_count = (w as usize) * (h as usize);
    let mut mask_coverage = vec![1.0_f32; pixel_count];
    let mut has_mask_edits = false;
    let mut stroke_buffer = vec![0.0_f32; pixel_count];

    for stroke in strokes {
        if stroke.points.is_empty() || stroke.opacity <= 1e-6 {
            continue;
        }

        stroke_buffer.fill(0.0);
        rasterize_stroke_envelope(stroke, w, h, &mut stroke_buffer);

        let sel_values = selection_mask.map(SelectionMask::values);
        let stroke_opacity = stroke.opacity.clamp(0.0, 1.0);

        match stroke.target {
            BrushTarget::Paint => {
                let paint_color = parse_hex_rgba(&stroke.color_hex);
                let paint_alpha_scale = stroke_opacity * paint_color.a.clamp(0.0, 1.0);
                if paint_alpha_scale <= 1e-6 {
                    continue;
                }
                let pixels = canvas.pixels_mut();
                for i in 0..pixel_count {
                    let env = stroke_buffer[i];
                    if env <= 1e-6 {
                        continue;
                    }
                    let sel = sel_values.map_or(1.0, |vals| vals[i]);
                    let sa = (env * paint_alpha_scale * sel).clamp(0.0, 1.0);
                    if sa <= 1e-6 {
                        continue;
                    }
                    let dst = pixels[i];
                    let da = dst.a.clamp(0.0, 1.0);
                    let out_a = sa + da * (1.0 - sa);
                    if out_a <= 1e-6 {
                        pixels[i] = LinearRgba::TRANSPARENT;
                    } else {
                        let inv_sa = 1.0 - sa;
                        let out_r = (paint_color.r * sa + dst.r * da * inv_sa) / out_a;
                        let out_g = (paint_color.g * sa + dst.g * da * inv_sa) / out_a;
                        let out_b = (paint_color.b * sa + dst.b * da * inv_sa) / out_a;
                        pixels[i] = LinearRgba::new(out_r, out_g, out_b, out_a);
                    }
                }
            }
            BrushTarget::MaskHide => {
                has_mask_edits = true;
                for i in 0..pixel_count {
                    let env = stroke_buffer[i];
                    if env <= 1e-6 {
                        continue;
                    }
                    let sel = sel_values.map_or(1.0, |vals| vals[i]);
                    let strength = (env * stroke_opacity * sel).clamp(0.0, 1.0);
                    mask_coverage[i] = (mask_coverage[i] * (1.0 - strength)).clamp(0.0, 1.0);
                }
            }
            BrushTarget::MaskReveal => {
                has_mask_edits = true;
                for i in 0..pixel_count {
                    let env = stroke_buffer[i];
                    if env <= 1e-6 {
                        continue;
                    }
                    let sel = sel_values.map_or(1.0, |vals| vals[i]);
                    let strength = (env * stroke_opacity * sel).clamp(0.0, 1.0);
                    mask_coverage[i] =
                        (mask_coverage[i] + (1.0 - mask_coverage[i]) * strength).clamp(0.0, 1.0);
                }
            }
        }
    }

    if has_mask_edits {
        let pixels = canvas.pixels_mut();
        for (px, &m) in pixels.iter_mut().zip(mask_coverage.iter()) {
            px.a = (px.a * m).clamp(0.0, 1.0);
        }
    }

    Ok(())
}

/// Rasterizes evenly arc-length-spaced brush stamps into a single-stroke maximum-coverage envelope
/// (`0.0..=1.0`), avoiding unintended opacity buildup where adjacent stamps overlap.
fn rasterize_stroke_envelope(stroke: &BrushStrokeSpec, width: u32, height: u32, out: &mut [f32]) {
    let stamps = interpolate_stamps(&stroke.points, stroke.radius_px, stroke.spacing);
    let radius = stroke.radius_px;
    let hardness = stroke.hardness;
    let w_i = width as i32;
    let h_i = height as i32;
    let w_usize = width as usize;
    let pad = radius.ceil() as i32 + 1;

    for stamp in stamps {
        let pressure = stamp.pressure.clamp(0.0, 1.0);
        if pressure <= 1e-6 {
            continue;
        }
        let min_x = ((stamp.x.floor() as i32) - pad).max(0);
        let max_x = ((stamp.x.ceil() as i32) + pad).min(w_i - 1);
        let min_y = ((stamp.y.floor() as i32) - pad).max(0);
        let max_y = ((stamp.y.ceil() as i32) + pad).min(h_i - 1);

        if min_x > max_x || min_y > max_y {
            continue;
        }

        for y in min_y..=max_y {
            let dy = (y as f32 + 0.5) - stamp.y;
            let row = (y as usize) * w_usize;
            for x in min_x..=max_x {
                let dx = (x as f32 + 0.5) - stamp.x;
                let dist = dx.hypot(dy);
                let falloff = radial_falloff(dist, radius, hardness);
                if falloff <= 1e-6 {
                    continue;
                }
                let val = (falloff * pressure).clamp(0.0, 1.0);
                let slot = &mut out[row + x as usize];
                if val > *slot {
                    *slot = val;
                }
            }
        }
    }
}

fn interpolate_stamps(points: &[BrushPoint], radius_px: f32, spacing: f32) -> Vec<BrushPoint> {
    if points.is_empty() {
        return Vec::new();
    }
    if points.len() == 1 {
        return vec![points[0]];
    }

    let step = (radius_px * 2.0 * spacing).max(0.5);
    let mut stamps = Vec::with_capacity(points.len() * 4);
    stamps.push(points[0]);
    let mut dist_since_last = 0.0_f32;

    for segment in points.windows(2) {
        let p0 = segment[0];
        let p1 = segment[1];
        let dx = p1.x - p0.x;
        let dy = p1.y - p0.y;
        let seg_len = dx.hypot(dy);
        if seg_len <= 1e-6 {
            continue;
        }

        let mut pos = step - dist_since_last;
        while pos <= seg_len {
            let t = (pos / seg_len).clamp(0.0, 1.0);
            stamps.push(BrushPoint {
                x: p0.x + dx * t,
                y: p0.y + dy * t,
                pressure: p0.pressure + (p1.pressure - p0.pressure) * t,
            });
            pos += step;
        }
        dist_since_last = (seg_len - (pos - step)).max(0.0);
    }

    // Ensure the final stroke endpoint is stamped when it moved noticeably past the last sample.
    if let (Some(last_emitted), Some(end_pt)) = (stamps.last().copied(), points.last().copied()) {
        if (end_pt.x - last_emitted.x).hypot(end_pt.y - last_emitted.y) > 0.5 {
            stamps.push(end_pt);
        }
    }

    stamps
}

#[inline]
fn radial_falloff(dist: f32, radius: f32, hardness: f32) -> f32 {
    if dist >= radius + 0.5 {
        return 0.0;
    }
    if hardness >= 0.999 {
        return (radius - dist + 0.5).clamp(0.0, 1.0);
    }
    if dist >= radius {
        return 0.0;
    }
    let d_norm = dist / radius;
    if d_norm <= hardness {
        return 1.0;
    }
    let u = ((d_norm - hardness) / (1.0 - hardness)).clamp(0.0, 1.0);
    1.0 - u * u * (3.0 - 2.0 * u)
}

fn default_pressure() -> f32 {
    1.0
}

fn default_hardness() -> f32 {
    0.5
}

fn default_opacity() -> f32 {
    1.0
}

fn default_color_hex() -> String {
    "#ffffff".to_string()
}

fn default_spacing() -> f32 {
    0.25
}
