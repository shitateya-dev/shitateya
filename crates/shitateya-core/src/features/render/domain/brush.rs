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
    /// Optional per-stroke selection snapshot. When `Some`, overrides the session's
    /// active selection mask for this stroke only so cleared selections stay bounded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selection: Option<SelectionSpec>,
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
        if let Some(ref sel) = self.selection {
            sel.validate()?;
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
    let mut session = LayerBrushSession::from_selection_mask(selection_mask.cloned(), pixel_count);
    for stroke in strokes {
        session.apply_stroke(canvas, stroke)?;
    }
    Ok(())
}

/// Stateful non-destructive brush & mask session shared across `spec.brush_strokes` and
/// consecutive `LayerEffectSpec::BrushStroke` entries on a single layer canvas so `MaskReveal`
/// can restore areas hidden by an earlier `MaskHide` while respecting `spec.selection` and
/// preserving originally transparent pixels (`a == 0`).
pub(crate) struct LayerBrushSession {
    selection_mask: Option<SelectionMask>,
    unmasked_alpha: Option<Vec<f32>>,
    mask_coverage: Option<Vec<f32>>,
    mask_disabled: bool,
    mask_inverted: bool,
    inverted_applied: bool,
    stroke_buffer: Vec<f32>,
}

#[inline]
fn clamp_unit_finite(v: f32) -> f32 {
    if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

#[inline]
fn sanitize_finite(v: f32) -> f32 {
    if v.is_finite() {
        v
    } else {
        0.0
    }
}

impl LayerBrushSession {
    pub(crate) fn new(
        width: u32,
        height: u32,
        selection: Option<&SelectionSpec>,
        mask_disabled: bool,
        mask_inverted: bool,
    ) -> Result<Self, RenderError> {
        let selection_mask = match selection {
            Some(spec) => Some(build_selection_mask(width, height, spec)?),
            None => None,
        };
        Ok(Self {
            mask_disabled,
            mask_inverted,
            ..Self::from_selection_mask(selection_mask, (width as usize) * (height as usize))
        })
    }

    fn from_selection_mask(selection_mask: Option<SelectionMask>, pixel_count: usize) -> Self {
        Self {
            selection_mask,
            unmasked_alpha: None,
            mask_coverage: None,
            mask_disabled: false,
            mask_inverted: false,
            inverted_applied: false,
            stroke_buffer: vec![0.0_f32; pixel_count],
        }
    }

    /// Commits the current mask phase into `canvas.a` (inverting coverage at most once when
    /// `mask_inverted` is enabled and at least one mask stroke ran in the phase) and resets
    /// tracking before a rasterizing/alpha-modifying effect (`DropShadow`, `GaussianBlur`,
    /// `StrokeBorder`, `RoundedMask`, `AlphaMask`) or final layer output.
    pub(crate) fn flush_mask_phase(&mut self, canvas: &mut LinearCanvas) {
        if self.mask_inverted && !self.mask_disabled && !self.inverted_applied {
            if let Some(ref cov) = self.mask_coverage {
                let pixels = canvas.pixels_mut();
                if cov.len() == pixels.len() {
                    for (px, &m) in pixels.iter_mut().zip(cov.iter()) {
                        let eff = clamp_unit_finite(1.0 - clamp_unit_finite(m));
                        px.a = clamp_unit_finite(clamp_unit_finite(px.a) * eff);
                    }
                    self.inverted_applied = true;
                }
            }
        }
        self.unmasked_alpha = None;
        self.mask_coverage = None;
    }

    pub(crate) fn apply_stroke(
        &mut self,
        canvas: &mut LinearCanvas,
        stroke: &BrushStrokeSpec,
    ) -> Result<(), RenderError> {
        stroke.validate()?;
        if stroke.points.is_empty() || stroke.opacity <= 1e-6 {
            return Ok(());
        }
        if self.mask_disabled
            && matches!(
                stroke.target,
                BrushTarget::MaskHide | BrushTarget::MaskReveal
            )
        {
            return Ok(());
        }

        let w = canvas.width();
        let h = canvas.height();
        validate_selection_mask_size(self.selection_mask.as_ref(), w, h)?;
        let pixel_count = (w as usize) * (h as usize);
        if self
            .unmasked_alpha
            .as_ref()
            .is_some_and(|buf| buf.len() != pixel_count)
            || self
                .mask_coverage
                .as_ref()
                .is_some_and(|buf| buf.len() != pixel_count)
        {
            self.flush_mask_phase(canvas);
        }
        if self.stroke_buffer.len() != pixel_count {
            self.stroke_buffer.resize(pixel_count, 0.0);
        }
        self.stroke_buffer.fill(0.0);
        rasterize_stroke_envelope(stroke, w, h, &mut self.stroke_buffer);

        let owned_stroke_mask = match stroke.selection.as_ref() {
            Some(sel) => Some(build_selection_mask(w, h, sel)?),
            None => None,
        };
        let sel_values = owned_stroke_mask
            .as_ref()
            .or(self.selection_mask.as_ref())
            .map(SelectionMask::values);
        let stroke_opacity = clamp_unit_finite(stroke.opacity);

        match stroke.target {
            BrushTarget::Paint => {
                let paint_color = parse_hex_rgba(&stroke.color_hex);
                let paint_r = sanitize_finite(paint_color.r);
                let paint_g = sanitize_finite(paint_color.g);
                let paint_b = sanitize_finite(paint_color.b);
                let paint_alpha_scale = stroke_opacity * clamp_unit_finite(paint_color.a);
                if paint_alpha_scale <= 1e-6 {
                    return Ok(());
                }
                let pixels = canvas.pixels_mut();
                for i in 0..pixel_count {
                    let env = clamp_unit_finite(self.stroke_buffer[i]);
                    if env <= 1e-6 {
                        continue;
                    }
                    let sel = sel_values.map_or(1.0, |vals| clamp_unit_finite(vals[i]));
                    let sa = clamp_unit_finite(env * paint_alpha_scale * sel);
                    if sa <= 1e-6 {
                        continue;
                    }
                    let dst = pixels[i];
                    let dr = sanitize_finite(dst.r);
                    let dg = sanitize_finite(dst.g);
                    let db = sanitize_finite(dst.b);
                    let da = clamp_unit_finite(dst.a);
                    let out_a = clamp_unit_finite(sa + da * (1.0 - sa));
                    if out_a <= 1e-6 {
                        pixels[i] = LinearRgba::TRANSPARENT;
                    } else {
                        let inv_sa = 1.0 - sa;
                        let out_r = sanitize_finite((paint_r * sa + dr * da * inv_sa) / out_a);
                        let out_g = sanitize_finite((paint_g * sa + dg * da * inv_sa) / out_a);
                        let out_b = sanitize_finite((paint_b * sa + db * da * inv_sa) / out_a);
                        pixels[i] = LinearRgba::new(out_r, out_g, out_b, out_a);
                    }
                    if let (Some(ref mut unmasked), Some(ref mut cov)) =
                        (&mut self.unmasked_alpha, &mut self.mask_coverage)
                    {
                        let u = clamp_unit_finite(sa + clamp_unit_finite(unmasked[i]) * (1.0 - sa));
                        unmasked[i] = u;
                        if u > 1e-6 && clamp_unit_finite(cov[i]) < 1.0 {
                            cov[i] = clamp_unit_finite(pixels[i].a / u);
                        }
                    }
                }
            }
            BrushTarget::MaskHide => {
                if self.mask_inverted && !self.inverted_applied {
                    let cov = self
                        .mask_coverage
                        .get_or_insert_with(|| vec![1.0_f32; pixel_count]);
                    for i in 0..pixel_count {
                        let env = self.stroke_buffer[i];
                        if env <= 1e-6 {
                            continue;
                        }
                        let sel = sel_values.map_or(1.0, |vals| vals[i]);
                        let strength = (env * stroke_opacity * sel).clamp(0.0, 1.0);
                        if strength <= 1e-6 {
                            continue;
                        }
                        cov[i] = (cov[i] * (1.0 - strength)).clamp(0.0, 1.0);
                    }
                } else {
                    let (unmasked, cov) = ensure_mask_buffers(
                        canvas,
                        &mut self.unmasked_alpha,
                        &mut self.mask_coverage,
                        pixel_count,
                    );
                    let pixels = canvas.pixels_mut();
                    for i in 0..pixel_count {
                        let env = clamp_unit_finite(self.stroke_buffer[i]);
                        if env <= 1e-6 {
                            continue;
                        }
                        let sel = sel_values.map_or(1.0, |vals| clamp_unit_finite(vals[i]));
                        let strength = clamp_unit_finite(env * stroke_opacity * sel);
                        if strength <= 1e-6 {
                            continue;
                        }
                        cov[i] = clamp_unit_finite(clamp_unit_finite(cov[i]) * (1.0 - strength));
                        pixels[i].a = clamp_unit_finite(clamp_unit_finite(unmasked[i]) * cov[i]);
                    }
                }
            }
            BrushTarget::MaskReveal => {
                if self.mask_inverted && !self.inverted_applied {
                    let cov = self
                        .mask_coverage
                        .get_or_insert_with(|| vec![1.0_f32; pixel_count]);
                    for i in 0..pixel_count {
                        let env = self.stroke_buffer[i];
                        if env <= 1e-6 {
                            continue;
                        }
                        let sel = sel_values.map_or(1.0, |vals| vals[i]);
                        let strength = (env * stroke_opacity * sel).clamp(0.0, 1.0);
                        if strength <= 1e-6 {
                            continue;
                        }
                        cov[i] = (cov[i] + (1.0 - cov[i]) * strength).clamp(0.0, 1.0);
                    }
                } else {
                    let (unmasked, cov) = ensure_mask_buffers(
                        canvas,
                        &mut self.unmasked_alpha,
                        &mut self.mask_coverage,
                        pixel_count,
                    );
                    let pixels = canvas.pixels_mut();
                    for i in 0..pixel_count {
                        let env = clamp_unit_finite(self.stroke_buffer[i]);
                        if env <= 1e-6 {
                            continue;
                        }
                        let sel = sel_values.map_or(1.0, |vals| clamp_unit_finite(vals[i]));
                        let strength = clamp_unit_finite(env * stroke_opacity * sel);
                        if strength <= 1e-6 {
                            continue;
                        }
                        let cur_cov = clamp_unit_finite(cov[i]);
                        cov[i] = clamp_unit_finite(cur_cov + (1.0 - cur_cov) * strength);
                        pixels[i].a = clamp_unit_finite(clamp_unit_finite(unmasked[i]) * cov[i]);
                    }
                }
            }
        }

        Ok(())
    }
}

fn ensure_mask_buffers<'a>(
    canvas: &LinearCanvas,
    unmasked_alpha: &'a mut Option<Vec<f32>>,
    mask_coverage: &'a mut Option<Vec<f32>>,
    pixel_count: usize,
) -> (&'a mut Vec<f32>, &'a mut Vec<f32>) {
    let unmasked = unmasked_alpha.get_or_insert_with(|| {
        canvas
            .pixels()
            .iter()
            .map(|px| clamp_unit_finite(px.a))
            .collect()
    });
    let cov = mask_coverage.get_or_insert_with(|| vec![1.0_f32; pixel_count]);
    (unmasked, cov)
}

fn validate_selection_mask_size(
    selection_mask: Option<&SelectionMask>,
    width: u32,
    height: u32,
) -> Result<(), RenderError> {
    if let Some(mask) = selection_mask {
        if mask.width() != width || mask.height() != height {
            return Err(RenderError::InvalidRequest(format!(
                "Selection mask {}x{} does not match canvas {}x{}",
                mask.width(),
                mask.height(),
                width,
                height
            )));
        }
    }
    Ok(())
}

/// Applies a single `MaskHide` or `MaskReveal` stroke directly onto an adjustment layer's mask
/// canvas so `MaskReveal` can restore regions hidden by earlier `MaskHide` strokes or `AlphaMask`
/// while strictly honoring an optional feathered `SelectionMask`.
pub(crate) fn apply_mask_stroke_to_mask_canvas(
    mask_canvas: &mut LinearCanvas,
    stroke: &BrushStrokeSpec,
    selection_mask: Option<&SelectionMask>,
) -> Result<(), RenderError> {
    stroke.validate()?;
    if stroke.points.is_empty() || stroke.opacity <= 1e-6 {
        return Ok(());
    }
    let w = mask_canvas.width();
    let h = mask_canvas.height();
    validate_selection_mask_size(selection_mask, w, h)?;
    let pixel_count = (w as usize) * (h as usize);
    let mut stroke_buffer = vec![0.0_f32; pixel_count];
    rasterize_stroke_envelope(stroke, w, h, &mut stroke_buffer);

    let owned_stroke_mask = match stroke.selection.as_ref() {
        Some(sel) => Some(build_selection_mask(w, h, sel)?),
        None => None,
    };
    let sel_values = owned_stroke_mask
        .as_ref()
        .or(selection_mask)
        .map(SelectionMask::values);
    let stroke_opacity = stroke.opacity.clamp(0.0, 1.0);
    let pixels = mask_canvas.pixels_mut();
    for i in 0..pixel_count {
        let env = stroke_buffer[i];
        if env <= 1e-6 {
            continue;
        }
        let sel = sel_values.map_or(1.0, |vals| vals[i]);
        let strength = (env * stroke_opacity * sel).clamp(0.0, 1.0);
        if strength <= 1e-6 {
            continue;
        }
        let a = clamp_unit_finite(pixels[i].a);
        pixels[i].a = match stroke.target {
            BrushTarget::MaskHide => clamp_unit_finite(a * (1.0 - strength)),
            BrushTarget::MaskReveal => clamp_unit_finite(a + (1.0 - a) * strength),
            BrushTarget::Paint => a,
        };
    }
    Ok(())
}

/// Rasterizes evenly arc-length-spaced brush stamps into a single-stroke maximum-coverage envelope
/// (`0.0..=1.0`), avoiding unintended opacity buildup where adjacent stamps overlap.
///
/// Segments are clipped in `f64` against the padded canvas bounding box before stamp generation so
/// off-canvas coordinates can never stall `f32` step accumulation or allocate unbounded stamps.
fn rasterize_stroke_envelope(stroke: &BrushStrokeSpec, width: u32, height: u32, out: &mut [f32]) {
    let radius = stroke.radius_px;
    let hardness = stroke.hardness;
    let w_i = width as i32;
    let h_i = height as i32;
    let w_usize = width as usize;
    let pad = radius.ceil() as i32 + 1;

    let min_bx = -(pad as f64);
    let max_bx = (w_i as f64) + (pad as f64);
    let min_by = -(pad as f64);
    let max_by = (h_i as f64) + (pad as f64);

    let stamps = if stroke.points.len() == 1 {
        let p = stroke.points[0];
        if f64::from(p.x) >= min_bx
            && f64::from(p.x) <= max_bx
            && f64::from(p.y) >= min_by
            && f64::from(p.y) <= max_by
        {
            vec![p]
        } else {
            return;
        }
    } else {
        interpolate_stamps_clipped(
            &stroke.points,
            radius,
            stroke.spacing,
            (min_bx, min_by, max_bx, max_by),
        )
    };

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

/// Liang-Barsky clip of a 2D line segment against an axis-aligned box in `f64`.
/// Returns `Some((t_enter, t_exit))` in `[0.0, 1.0]` when the segment intersects the box.
fn clip_segment_to_box(
    x0: f64,
    y0: f64,
    dx: f64,
    dy: f64,
    (min_x, min_y, max_x, max_y): (f64, f64, f64, f64),
) -> Option<(f64, f64)> {
    let mut t0 = 0.0_f64;
    let mut t1 = 1.0_f64;
    let edges = [
        (-dx, x0 - min_x),
        (dx, max_x - x0),
        (-dy, y0 - min_y),
        (dy, max_y - y0),
    ];
    for (p, q) in edges {
        if p == 0.0 {
            if q < 0.0 {
                return None;
            }
        } else {
            let r = q / p;
            if p < 0.0 {
                if r > t1 {
                    return None;
                }
                if r > t0 {
                    t0 = r;
                }
            } else {
                if r < t0 {
                    return None;
                }
                if r < t1 {
                    t1 = r;
                }
            }
        }
    }
    (t0 <= t1).then_some((t0, t1))
}

fn interpolate_stamps_clipped(
    points: &[BrushPoint],
    radius_px: f32,
    spacing: f32,
    bounds: (f64, f64, f64, f64),
) -> Vec<BrushPoint> {
    if points.is_empty() {
        return Vec::new();
    }
    let step = (f64::from(radius_px) * 2.0 * f64::from(spacing)).max(0.5);
    let mut stamps = Vec::with_capacity(points.len() * 4);
    let mut dist_since_last = 0.0_f64;

    let in_bounds = |x: f64, y: f64| -> bool {
        x >= bounds.0 && x <= bounds.2 && y >= bounds.1 && y <= bounds.3
    };

    if in_bounds(f64::from(points[0].x), f64::from(points[0].y)) {
        stamps.push(points[0]);
    }

    for segment in points.windows(2) {
        let p0 = segment[0];
        let p1 = segment[1];
        let x0 = f64::from(p0.x);
        let y0 = f64::from(p0.y);
        let dx = f64::from(p1.x) - x0;
        let dy = f64::from(p1.y) - y0;
        let seg_len = dx.hypot(dy);
        if seg_len <= 1e-6 || !seg_len.is_finite() {
            continue;
        }

        let Some((t_enter, t_exit)) = clip_segment_to_box(x0, y0, dx, dy, bounds) else {
            dist_since_last = (dist_since_last + seg_len).rem_euclid(step);
            continue;
        };

        let start_dist = t_enter * seg_len;
        let end_dist = t_exit * seg_len;

        // Step locally over `0.0..=(end_dist - start_dist)` so extreme off-canvas `start_dist`
        // values never lose precision when accumulating `step`.
        let first_pos = if start_dist <= 0.0 {
            step - dist_since_last
        } else {
            let k = ((start_dist + dist_since_last) / step).ceil();
            let candidate = k * step - dist_since_last;
            if candidate < start_dist {
                candidate + step
            } else {
                candidate
            }
        };

        let pr0 = f64::from(p0.pressure);
        let dpr = f64::from(p1.pressure) - pr0;

        if t_enter > 0.0 && first_pos > start_dist + 0.5 {
            stamps.push(BrushPoint {
                x: (x0 + dx * t_enter) as f32,
                y: (y0 + dy * t_enter) as f32,
                pressure: (pr0 + dpr * t_enter) as f32,
            });
        }

        let clipped_span = (end_dist - start_dist).max(0.0);
        let mut local_pos = (first_pos - start_dist).max(0.0);
        while local_pos <= clipped_span {
            let t = ((start_dist + local_pos) / seg_len).clamp(0.0, 1.0);
            stamps.push(BrushPoint {
                x: (x0 + dx * t) as f32,
                y: (y0 + dy * t) as f32,
                pressure: (pr0 + dpr * t) as f32,
            });
            let next_local = local_pos + step;
            if next_local <= local_pos {
                break;
            }
            local_pos = next_local;
        }

        let last_emitted_dist = start_dist + (local_pos - step);
        if t_exit < 1.0 && end_dist - last_emitted_dist > 0.5 {
            stamps.push(BrushPoint {
                x: (x0 + dx * t_exit) as f32,
                y: (y0 + dy * t_exit) as f32,
                pressure: (pr0 + dpr * t_exit) as f32,
            });
        }
        dist_since_last = (seg_len - last_emitted_dist).rem_euclid(step);
    }

    // Ensure the final stroke endpoint is stamped when visible and noticeably past the last sample.
    if let Some(end_pt) = points.last().copied() {
        if in_bounds(f64::from(end_pt.x), f64::from(end_pt.y)) {
            let should_push = stamps.last().is_none_or(|last_emitted| {
                (end_pt.x - last_emitted.x).hypot(end_pt.y - last_emitted.y) > 0.5
            });
            if should_push {
                stamps.push(end_pt);
            }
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
