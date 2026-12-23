//! Pure feathered rectangular & elliptical selection mask generator and selection-scoped
//! partial adjustment / tone-curve application in linear-light RGBA space.

use serde::{Deserialize, Serialize};

use crate::features::render::domain::color_space::LinearRgba;
use crate::features::render::domain::curves::{apply_tone_curve, ToneCurveSpec};
use crate::features::render::domain::{LinearCanvas, RenderAdjustment, RenderError};

/// Geometric primitive shape of a canvas selection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SelectionShape {
    Rectangle,
    Ellipse,
}

/// Non-destructive rectangular or elliptical selection in canvas pixel coordinates with smooth feathering.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SelectionSpec {
    pub shape: SelectionShape,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    #[serde(default)]
    pub feather_px: f32,
    #[serde(default)]
    pub inverted: bool,
}

impl SelectionSpec {
    pub fn rectangle(x: f32, y: f32, width: f32, height: f32, feather_px: f32) -> Self {
        Self {
            shape: SelectionShape::Rectangle,
            x,
            y,
            width,
            height,
            feather_px,
            inverted: false,
        }
    }

    pub fn ellipse(x: f32, y: f32, width: f32, height: f32, feather_px: f32) -> Self {
        Self {
            shape: SelectionShape::Ellipse,
            x,
            y,
            width,
            height,
            feather_px,
            inverted: false,
        }
    }

    pub fn validate(&self) -> Result<(), RenderError> {
        if ![self.x, self.y, self.width, self.height, self.feather_px]
            .iter()
            .all(|v| v.is_finite())
        {
            return Err(RenderError::InvalidRequest(
                "Selection parameters must be finite".to_string(),
            ));
        }
        if self.width <= 0.0 || self.height <= 0.0 {
            return Err(RenderError::InvalidRequest(
                "Selection width and height must be positive".to_string(),
            ));
        }
        if self.feather_px < 0.0 || self.feather_px > 1024.0 {
            return Err(RenderError::InvalidRequest(
                "Selection feather_px must be within [0.0, 1024.0]".to_string(),
            ));
        }
        Ok(())
    }
}

/// Continuous `0.0..=1.0` per-pixel selection coverage buffer matching canvas dimensions.
#[derive(Debug, Clone, PartialEq)]
pub struct SelectionMask {
    width: u32,
    height: u32,
    values: Vec<f32>,
}

impl SelectionMask {
    pub fn width(&self) -> u32 {
        self.width
    }

    pub fn height(&self) -> u32 {
        self.height
    }

    pub fn values(&self) -> &[f32] {
        &self.values
    }

    #[inline]
    pub fn at(&self, x: u32, y: u32) -> f32 {
        self.values[(y as usize) * (self.width as usize) + (x as usize)]
    }
}

/// Generates a `0.0..=1.0` feathered selection mask buffer for a `width x height` canvas.
pub fn build_selection_mask(
    width: u32,
    height: u32,
    spec: &SelectionSpec,
) -> Result<SelectionMask, RenderError> {
    spec.validate()?;
    if width == 0 || height == 0 {
        return Err(RenderError::InvalidRequest(
            "Selection mask dimensions must be positive".to_string(),
        ));
    }

    let len = (width as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| {
            RenderError::InvalidRequest("Selection mask dimensions overflow".to_string())
        })?;

    let cx_f64 = f64::from(spec.x) + f64::from(spec.width) * 0.5;
    let cy_f64 = f64::from(spec.y) + f64::from(spec.height) * 0.5;
    let hx_f64 = f64::from(spec.width) * 0.5;
    let hy_f64 = f64::from(spec.height) * 0.5;
    let feather = spec.feather_px;

    let mut values = Vec::with_capacity(len);
    for y in 0..height {
        let py = f64::from(y) + 0.5;
        for x in 0..width {
            let px = f64::from(x) + 0.5;
            let sdf = match spec.shape {
                SelectionShape::Rectangle => {
                    let qx = (px - cx_f64).abs() - hx_f64;
                    let qy = (py - cy_f64).abs() - hy_f64;
                    (qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0)) as f32
                }
                SelectionShape::Ellipse => {
                    let u = (px - cx_f64) / hx_f64;
                    let v = (py - cy_f64) / hy_f64;
                    let k0 = u.hypot(v);
                    let dist = if k0 <= 1e-12 {
                        -hx_f64.min(hy_f64)
                    } else {
                        let k1 = (u / hx_f64).hypot(v / hy_f64);
                        if !k0.is_finite() || !k1.is_finite() || k1 <= 0.0 {
                            let fallback = (px - cx_f64).hypot(py - cy_f64);
                            if fallback.is_finite() {
                                fallback
                            } else {
                                f32::MAX as f64
                            }
                        } else {
                            k0 * (k0 - 1.0) / k1
                        }
                    };
                    if dist.is_finite() {
                        dist as f32
                    } else {
                        f32::MAX
                    }
                }
            };

            let mut cov = if !sdf.is_finite() {
                0.0
            } else if feather <= 1e-4 {
                (0.5 - sdf).clamp(0.0, 1.0)
            } else {
                1.0 - smoothstep(-feather, feather, sdf)
            };

            if spec.inverted {
                cov = 1.0 - cov;
            }

            values.push(if cov.is_finite() {
                cov.clamp(0.0, 1.0)
            } else {
                0.0
            });
        }
    }

    Ok(SelectionMask {
        width,
        height,
        values,
    })
}

/// Blends `modified` onto `original` per pixel weighted by `mask` (`0.0` = keep original,
/// `1.0` = take modified).
pub fn blend_canvas_with_selection(
    original: &mut LinearCanvas,
    modified: &LinearCanvas,
    mask: &SelectionMask,
) -> Result<(), RenderError> {
    if original.width() != modified.width()
        || original.height() != modified.height()
        || original.width() != mask.width()
        || original.height() != mask.height()
    {
        return Err(RenderError::InvalidRequest(
            "Canvas and selection mask dimensions must match".to_string(),
        ));
    }

    for ((dst, src), &m) in original
        .pixels_mut()
        .iter_mut()
        .zip(modified.pixels().iter())
        .zip(mask.values().iter())
    {
        let w = if m.is_finite() {
            m.clamp(0.0, 1.0)
        } else {
            0.0
        };
        if w <= 1e-6 {
            continue;
        }
        if w >= 1.0 - 1e-6 {
            *dst = LinearRgba::new(
                sanitize_finite(src.r),
                sanitize_finite(src.g),
                sanitize_finite(src.b),
                clamp_unit_finite(src.a),
            );
            continue;
        }
        let inv = 1.0 - w;
        let dr = sanitize_finite(dst.r);
        let dg = sanitize_finite(dst.g);
        let db = sanitize_finite(dst.b);
        let da = clamp_unit_finite(dst.a);
        let sr = sanitize_finite(src.r);
        let sg = sanitize_finite(src.g);
        let sb = sanitize_finite(src.b);
        let sa = clamp_unit_finite(src.a);
        *dst = LinearRgba::new(
            sanitize_finite(dr * inv + sr * w).max(0.0),
            sanitize_finite(dg * inv + sg * w).max(0.0),
            sanitize_finite(db * inv + sb * w).max(0.0),
            clamp_unit_finite(da * inv + sa * w),
        );
    }

    Ok(())
}

/// Runs a canvas mutation `op` on a working copy and smoothly blends the result back through
/// the feathered `selection` mask.
pub fn apply_with_selection<F>(
    canvas: &mut LinearCanvas,
    selection: &SelectionSpec,
    op: F,
) -> Result<(), RenderError>
where
    F: FnOnce(&mut LinearCanvas) -> Result<(), RenderError>,
{
    let mask = build_selection_mask(canvas.width(), canvas.height(), selection)?;
    let mut modified = canvas.clone();
    op(&mut modified)?;
    blend_canvas_with_selection(canvas, &modified, &mask)
}

/// Applies non-destructive color adjustments exclusively inside a feathered selection region.
pub fn apply_adjustment_in_selection(
    canvas: &mut LinearCanvas,
    adjustment: &RenderAdjustment,
    selection: &SelectionSpec,
) -> Result<(), RenderError> {
    adjustment.validate()?;
    selection.validate()?;
    if adjustment.is_identity() {
        return Ok(());
    }
    apply_with_selection(canvas, selection, |working| {
        working.apply_adjustment(adjustment);
        Ok(())
    })
}

/// Applies a tone curve exclusively inside a feathered selection region.
pub fn apply_tone_curve_in_selection(
    canvas: &mut LinearCanvas,
    curve: &ToneCurveSpec,
    selection: &SelectionSpec,
) -> Result<(), RenderError> {
    curve.validate()?;
    selection.validate()?;
    if curve.is_identity() {
        return Ok(());
    }
    apply_with_selection(canvas, selection, |working| {
        apply_tone_curve(working, curve)
    })
}

#[inline]
fn sanitize_finite(v: f32) -> f32 {
    if v.is_finite() {
        v
    } else {
        0.0
    }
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
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    if !x.is_finite() || !edge0.is_finite() || !edge1.is_finite() || edge1 <= edge0 {
        return 0.0;
    }
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}
