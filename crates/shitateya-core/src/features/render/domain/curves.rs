//! Pure Fritsch-Carlson monotone cubic Hermite spline tone curves (`RGB`, `R`, `G`, `B`)
//! producing 256-entry lookup tables evaluated smoothly in sRGB space.

use serde::{Deserialize, Serialize};

use crate::features::render::domain::color_space::{linear_to_srgb, srgb_to_linear};
use crate::features::render::domain::{LinearCanvas, RenderError};

/// Control point `(x, y)` on a normalized tone curve (`0.0..=1.0`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CurvePoint {
    pub x: f32,
    pub y: f32,
}

impl CurvePoint {
    pub const fn new(x: f32, y: f32) -> Self {
        Self { x, y }
    }
}

/// Non-destructive master RGB and per-channel Red/Green/Blue tone curve specification.
///
/// An empty vector for any channel represents the identity curve (`y = x`).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct ToneCurveSpec {
    #[serde(default)]
    pub rgb: Vec<CurvePoint>,
    #[serde(default)]
    pub red: Vec<CurvePoint>,
    #[serde(default)]
    pub green: Vec<CurvePoint>,
    #[serde(default)]
    pub blue: Vec<CurvePoint>,
}

/// Precomputed 256-entry sRGB lookup tables for the master RGB curve and per-channel curves.
#[derive(Debug, Clone, PartialEq)]
pub struct ToneCurveLuts {
    pub rgb: [f32; 256],
    pub red: [f32; 256],
    pub green: [f32; 256],
    pub blue: [f32; 256],
}

impl ToneCurveSpec {
    /// Returns an identity tone curve (`y = x` on all channels).
    pub fn identity() -> Self {
        Self::default()
    }

    /// Builds a smooth S-curve on the master RGB channel that deepens shadows and lifts highlights.
    /// `strength` is clamped to `0.0..=1.0`.
    pub fn s_curve(strength: f32) -> Self {
        let s = if strength.is_finite() {
            strength.clamp(0.0, 1.0)
        } else {
            0.0
        };
        let delta = 0.16 * s;
        Self {
            rgb: vec![
                CurvePoint::new(0.0, 0.0),
                CurvePoint::new(0.25, (0.25 - delta).clamp(0.0, 1.0)),
                CurvePoint::new(0.5, 0.5),
                CurvePoint::new(0.75, (0.75 + delta).clamp(0.0, 1.0)),
                CurvePoint::new(1.0, 1.0),
            ],
            ..Self::default()
        }
    }

    /// Returns `true` when all four channels map every input value identically to itself.
    pub fn is_identity(&self) -> bool {
        is_channel_identity(&self.rgb)
            && is_channel_identity(&self.red)
            && is_channel_identity(&self.green)
            && is_channel_identity(&self.blue)
    }

    /// Validates that all control points across all channels are finite, within `0.0..=1.0`,
    /// and strictly increasing in `x`.
    pub fn validate(&self) -> Result<(), RenderError> {
        validate_channel_points("rgb", &self.rgb)?;
        validate_channel_points("red", &self.red)?;
        validate_channel_points("green", &self.green)?;
        validate_channel_points("blue", &self.blue)?;
        Ok(())
    }
}

/// Builds a 256-entry `[0.0, 1.0]` lookup table for a single curve channel using
/// Fritsch-Carlson monotone cubic Hermite spline interpolation.
pub fn build_channel_lut(points: &[CurvePoint]) -> Result<[f32; 256], RenderError> {
    validate_channel_points("channel", points)?;

    let mut lut = [0.0_f32; 256];

    if points.is_empty() {
        for (i, slot) in lut.iter_mut().enumerate() {
            *slot = i as f32 / 255.0;
        }
        return Ok(lut);
    }

    if points.len() == 1 {
        let y = points[0].y.clamp(0.0, 1.0);
        lut.fill(y);
        return Ok(lut);
    }

    if points.len() == 2 {
        let p0 = points[0];
        let p1 = points[1];
        let dx = p1.x - p0.x;
        for (i, slot) in lut.iter_mut().enumerate() {
            let x = i as f32 / 255.0;
            let y = if x <= p0.x {
                p0.y
            } else if x >= p1.x {
                p1.y
            } else {
                let t = (x - p0.x) / dx;
                p0.y + t * (p1.y - p0.y)
            };
            *slot = y.clamp(0.0, 1.0);
        }
        return Ok(lut);
    }

    // Fritsch-Carlson (1980) monotone cubic Hermite interpolation
    let n = points.len();
    let mut h = vec![0.0_f32; n - 1];
    let mut delta = vec![0.0_f32; n - 1];
    for k in 0..(n - 1) {
        h[k] = points[k + 1].x - points[k].x;
        delta[k] = (points[k + 1].y - points[k].y) / h[k];
    }

    let mut tangents = vec![0.0_f32; n];
    tangents[0] = delta[0];
    tangents[n - 1] = delta[n - 2];
    for k in 1..(n - 1) {
        if delta[k - 1] * delta[k] <= 0.0 {
            tangents[k] = 0.0;
        } else {
            tangents[k] = 0.5 * (delta[k - 1] + delta[k]);
        }
    }

    for k in 0..(n - 1) {
        if delta[k].abs() <= 1e-8 {
            tangents[k] = 0.0;
            tangents[k + 1] = 0.0;
            continue;
        }

        let mut alpha = tangents[k] / delta[k];
        let mut beta = tangents[k + 1] / delta[k];
        if alpha < 0.0 {
            tangents[k] = 0.0;
            alpha = 0.0;
        }
        if beta < 0.0 {
            tangents[k + 1] = 0.0;
            beta = 0.0;
        }

        let mag_sq = alpha * alpha + beta * beta;
        if mag_sq > 9.0 {
            let tau = 3.0 / mag_sq.sqrt();
            tangents[k] = tau * alpha * delta[k];
            tangents[k + 1] = tau * beta * delta[k];
        }
    }

    let first = points[0];
    let last = points[n - 1];
    let mut seg = 0usize;

    for (i, slot) in lut.iter_mut().enumerate() {
        let x = i as f32 / 255.0;
        if x <= first.x {
            *slot = first.y.clamp(0.0, 1.0);
            continue;
        }
        if x >= last.x {
            *slot = last.y.clamp(0.0, 1.0);
            continue;
        }

        while seg + 1 < n - 1 && x > points[seg + 1].x {
            seg += 1;
        }

        let hk = h[seg];
        let t = ((x - points[seg].x) / hk).clamp(0.0, 1.0);
        let t2 = t * t;
        let t3 = t2 * t;

        let h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
        let h10 = t3 - 2.0 * t2 + t;
        let h01 = -2.0 * t3 + 3.0 * t2;
        let h11 = t3 - t2;

        let y = h00 * points[seg].y
            + h10 * hk * tangents[seg]
            + h01 * points[seg + 1].y
            + h11 * hk * tangents[seg + 1];

        *slot = y.clamp(0.0, 1.0);
    }

    Ok(lut)
}

/// Builds all four 256-entry lookup tables (`rgb`, `red`, `green`, `blue`) for a `ToneCurveSpec`.
pub fn build_tone_curve_luts(curve: &ToneCurveSpec) -> Result<ToneCurveLuts, RenderError> {
    curve.validate()?;
    Ok(ToneCurveLuts {
        rgb: build_channel_lut(&curve.rgb)?,
        red: build_channel_lut(&curve.red)?,
        green: build_channel_lut(&curve.green)?,
        blue: build_channel_lut(&curve.blue)?,
    })
}

/// Applies the master RGB and per-channel Red/Green/Blue monotone cubic spline tone curves
/// smoothly in sRGB space using 256-entry linearly interpolated lookup tables.
pub fn apply_tone_curve(
    canvas: &mut LinearCanvas,
    curve: &ToneCurveSpec,
) -> Result<(), RenderError> {
    curve.validate()?;
    if curve.is_identity() {
        return Ok(());
    }

    let luts = build_tone_curve_luts(curve)?;
    let has_rgb = !is_channel_identity(&curve.rgb);
    let has_red = !is_channel_identity(&curve.red);
    let has_green = !is_channel_identity(&curve.green);
    let has_blue = !is_channel_identity(&curve.blue);

    for px in canvas.pixels_mut() {
        if px.a <= 1e-6 {
            continue;
        }

        let mut sr = linear_to_srgb(px.r);
        let mut sg = linear_to_srgb(px.g);
        let mut sb = linear_to_srgb(px.b);

        if has_rgb {
            sr = sample_lut_linear(&luts.rgb, sr);
            sg = sample_lut_linear(&luts.rgb, sg);
            sb = sample_lut_linear(&luts.rgb, sb);
        }
        if has_red {
            sr = sample_lut_linear(&luts.red, sr);
        }
        if has_green {
            sg = sample_lut_linear(&luts.green, sg);
        }
        if has_blue {
            sb = sample_lut_linear(&luts.blue, sb);
        }

        px.r = srgb_to_linear(sr);
        px.g = srgb_to_linear(sg);
        px.b = srgb_to_linear(sb);
    }

    Ok(())
}

#[inline]
fn sample_lut_linear(lut: &[f32; 256], value: f32) -> f32 {
    let clamped = if value.is_finite() {
        value.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let scaled = clamped * 255.0;
    let idx0 = (scaled.floor() as usize).min(255);
    let idx1 = (idx0 + 1).min(255);
    let frac = scaled - idx0 as f32;
    lut[idx0] * (1.0 - frac) + lut[idx1] * frac
}

fn is_channel_identity(points: &[CurvePoint]) -> bool {
    if points.is_empty() {
        return true;
    }
    if points.len() < 2 {
        return false;
    }
    let first = points[0];
    let last = points[points.len() - 1];
    first.x.abs() <= 1e-5
        && (last.x - 1.0).abs() <= 1e-5
        && points.iter().all(|p| (p.y - p.x).abs() <= 1e-5)
}

fn validate_channel_points(channel_name: &str, points: &[CurvePoint]) -> Result<(), RenderError> {
    let mut prev_x: Option<f32> = None;
    for (idx, pt) in points.iter().enumerate() {
        if !pt.x.is_finite() || !pt.y.is_finite() {
            return Err(RenderError::InvalidRequest(format!(
                "Tone curve '{channel_name}' point {idx} must have finite coordinates"
            )));
        }
        if !(0.0..=1.0).contains(&pt.x) || !(0.0..=1.0).contains(&pt.y) {
            return Err(RenderError::InvalidRequest(format!(
                "Tone curve '{channel_name}' point {idx} coordinates ({}, {}) must be within [0.0, 1.0]",
                pt.x, pt.y
            )));
        }
        if let Some(px) = prev_x {
            if pt.x <= px + 1e-6 {
                return Err(RenderError::InvalidRequest(format!(
                    "Tone curve '{channel_name}' points must have strictly increasing x values"
                )));
            }
        }
        prev_x = Some(pt.x);
    }
    Ok(())
}
