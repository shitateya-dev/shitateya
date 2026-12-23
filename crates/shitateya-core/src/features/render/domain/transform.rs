//! Pure bilinear free-transform sampling (translation, scale, rotation, horizontal/vertical flip)
//! in linear-light RGBA space.

use serde::{Deserialize, Serialize};

use crate::features::render::domain::color_space::LinearRgba;
use crate::features::render::domain::{LinearCanvas, RenderError};

/// Non-destructive 2D affine free transform centered on the layer and target canvas.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LayerTransformSpec {
    #[serde(default)]
    pub offset_x: f64,
    #[serde(default)]
    pub offset_y: f64,
    #[serde(default = "default_scale")]
    pub scale_x: f64,
    #[serde(default = "default_scale")]
    pub scale_y: f64,
    #[serde(default)]
    pub rotation_deg: f64,
    #[serde(default)]
    pub flip_x: bool,
    #[serde(default)]
    pub flip_y: bool,
}

/// Minimum allowed positive layer transform scale (matches bounded-preview clamping and prevents
/// `f32` underflow to `0.0` / division-by-zero `NaN` during inverse mapping).
pub const MIN_TRANSFORM_SCALE: f64 = 1e-4;

fn default_scale() -> f64 {
    1.0
}

impl Default for LayerTransformSpec {
    fn default() -> Self {
        Self {
            offset_x: 0.0,
            offset_y: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotation_deg: 0.0,
            flip_x: false,
            flip_y: false,
        }
    }
}

impl LayerTransformSpec {
    pub fn is_identity(&self) -> bool {
        self.offset_x.abs() <= 1e-6
            && self.offset_y.abs() <= 1e-6
            && (self.scale_x - 1.0).abs() <= 1e-6
            && (self.scale_y - 1.0).abs() <= 1e-6
            && self.rotation_deg.abs() <= 1e-6
            && !self.flip_x
            && !self.flip_y
    }

    pub fn validate(&self) -> Result<(), RenderError> {
        if !self.offset_x.is_finite() || !self.offset_y.is_finite() {
            return Err(RenderError::InvalidRequest(
                "Transform offset_x and offset_y must be finite".to_string(),
            ));
        }
        if !self.scale_x.is_finite()
            || !self.scale_y.is_finite()
            || self.scale_x < MIN_TRANSFORM_SCALE
            || self.scale_y < MIN_TRANSFORM_SCALE
            || self.scale_x > 100.0
            || self.scale_y > 100.0
        {
            return Err(RenderError::InvalidRequest(format!(
                "Transform scale_x and scale_y must be finite and within [{MIN_TRANSFORM_SCALE}, 100.0]"
            )));
        }
        if !self.rotation_deg.is_finite() {
            return Err(RenderError::InvalidRequest(
                "Transform rotation_deg must be finite".to_string(),
            ));
        }
        Ok(())
    }

    /// Maps a destination canvas pixel center `(dst_x + 0.5, dst_y + 0.5)` inversely back to
    /// source-layer continuous coordinates in `[0.0, src_w] x [0.0, src_h]` (origin at top-left
    /// corner of the source image).
    #[inline]
    pub fn inverse_map_point(
        &self,
        dst_x: f32,
        dst_y: f32,
        target_width: u32,
        target_height: u32,
        src_width: u32,
        src_height: u32,
    ) -> (f32, f32) {
        let dst_cx = target_width as f32 * 0.5 + self.offset_x as f32;
        let dst_cy = target_height as f32 * 0.5 + self.offset_y as f32;
        let dx = dst_x - dst_cx;
        let dy = dst_y - dst_cy;

        let theta = (self.rotation_deg as f32).to_radians();
        let (sin_t, cos_t) = theta.sin_cos();

        // Inverse of clockwise screen-space rotation:
        // forward:  x' = x*cos - y*sin, y' = x*sin + y*cos
        // inverse:  x  = x'*cos + y'*sin, y = -x'*sin + y'*cos
        let rx = dx * cos_t + dy * sin_t;
        let ry = -dx * sin_t + dy * cos_t;

        let mut sx_rel = rx / self.scale_x as f32;
        let mut sy_rel = ry / self.scale_y as f32;

        if self.flip_x {
            sx_rel = -sx_rel;
        }
        if self.flip_y {
            sy_rel = -sy_rel;
        }

        let src_cx = src_width as f32 * 0.5;
        let src_cy = src_height as f32 * 0.5;
        (sx_rel + src_cx, sy_rel + src_cy)
    }

    /// Converts a local-space signed distance measured along unit normal `(nx, ny)` into
    /// canvas pixel distance using the inverse-transpose Jacobian (`1 / |A^-T n|`).
    #[inline]
    pub(crate) fn canvas_distance_along_normal(
        &self,
        local_distance: f32,
        nx: f32,
        ny: f32,
    ) -> f32 {
        let sx = self.scale_x as f32 * if self.flip_x { -1.0 } else { 1.0 };
        let sy = self.scale_y as f32 * if self.flip_y { -1.0 } else { 1.0 };
        let (sin_t, cos_t) = (self.rotation_deg as f32).to_radians().sin_cos();
        let a = cos_t * sx;
        let b = -sin_t * sy;
        let c = sin_t * sx;
        let d = cos_t * sy;
        let det = a * d - b * c;
        if !det.is_finite() || det.abs() <= 1e-12 {
            return local_distance;
        }
        let tx = (d * nx - c * ny) / det;
        let ty = (-b * nx + a * ny) / det;
        let norm = tx.hypot(ty);
        if !norm.is_finite() || norm <= 1e-9 {
            local_distance * det.abs().sqrt()
        } else {
            local_distance / norm
        }
    }
}

/// Resamples `source` into a `target_width x target_height` canvas using premultiplied-alpha
/// bilinear interpolation with a transparent exterior border.
pub fn transform_layer_to_canvas(
    source: &LinearCanvas,
    target_width: u32,
    target_height: u32,
    transform: &LayerTransformSpec,
) -> Result<LinearCanvas, RenderError> {
    transform.validate()?;
    if target_width == 0 || target_height == 0 {
        return Err(RenderError::InvalidRequest(
            "Target canvas dimensions must be positive".to_string(),
        ));
    }

    if source.width() == target_width && source.height() == target_height && transform.is_identity()
    {
        return Ok(source.clone());
    }

    let pixel_count = (target_width as usize)
        .checked_mul(target_height as usize)
        .ok_or_else(|| {
            RenderError::InvalidRequest("Target canvas dimensions overflow buffer size".to_string())
        })?;

    let src_w = source.width();
    let src_h = source.height();
    let src_pixels = source.pixels();
    let dst_cx = target_width as f32 * 0.5 + transform.offset_x as f32;
    let dst_cy = target_height as f32 * 0.5 + transform.offset_y as f32;
    let src_cx = src_w as f32 * 0.5;
    let src_cy = src_h as f32 * 0.5;

    let theta = (transform.rotation_deg as f32).to_radians();
    let (sin_t, cos_t) = theta.sin_cos();
    let inv_scale_x = (if transform.flip_x { -1.0 } else { 1.0 }) / transform.scale_x as f32;
    let inv_scale_y = (if transform.flip_y { -1.0 } else { 1.0 }) / transform.scale_y as f32;

    let mut out = vec![LinearRgba::TRANSPARENT; pixel_count];

    for y in 0..target_height {
        let dy = (y as f32 + 0.5) - dst_cy;
        let row_offset = (y as usize) * (target_width as usize);
        for x in 0..target_width {
            let dx = (x as f32 + 0.5) - dst_cx;
            let rx = dx * cos_t + dy * sin_t;
            let ry = -dx * sin_t + dy * cos_t;

            // Convert corner-origin local coordinates to pixel-center coordinates.
            let sx = rx * inv_scale_x + src_cx - 0.5;
            let sy = ry * inv_scale_y + src_cy - 0.5;

            if sx <= -1.0 || sx >= src_w as f32 || sy <= -1.0 || sy >= src_h as f32 {
                continue;
            }

            out[row_offset + x as usize] =
                sample_bilinear_premultiplied(src_pixels, src_w, src_h, sx, sy);
        }
    }

    LinearCanvas::from_pixels(target_width, target_height, out)
}

#[inline]
pub(crate) fn sample_bilinear_premultiplied(
    pixels: &[LinearRgba],
    width: u32,
    height: u32,
    x: f32,
    y: f32,
) -> LinearRgba {
    let x0 = x.floor() as i32;
    let y0 = y.floor() as i32;
    let tx = x - x0 as f32;
    let ty = y - y0 as f32;

    let p00 = fetch_premultiplied(pixels, width, height, x0, y0);
    let p10 = fetch_premultiplied(pixels, width, height, x0 + 1, y0);
    let p01 = fetch_premultiplied(pixels, width, height, x0, y0 + 1);
    let p11 = fetch_premultiplied(pixels, width, height, x0 + 1, y0 + 1);

    let w00 = (1.0 - tx) * (1.0 - ty);
    let w10 = tx * (1.0 - ty);
    let w01 = (1.0 - tx) * ty;
    let w11 = tx * ty;

    let pr = p00[0] * w00 + p10[0] * w10 + p01[0] * w01 + p11[0] * w11;
    let pg = p00[1] * w00 + p10[1] * w10 + p01[1] * w01 + p11[1] * w11;
    let pb = p00[2] * w00 + p10[2] * w10 + p01[2] * w01 + p11[2] * w11;
    let a = (p00[3] * w00 + p10[3] * w10 + p01[3] * w01 + p11[3] * w11).clamp(0.0, 1.0);

    if a <= 1e-6 {
        LinearRgba::TRANSPARENT
    } else {
        LinearRgba::new((pr / a).max(0.0), (pg / a).max(0.0), (pb / a).max(0.0), a)
    }
}

#[inline]
fn fetch_premultiplied(pixels: &[LinearRgba], width: u32, height: u32, x: i32, y: i32) -> [f32; 4] {
    if x < 0 || y < 0 || x >= width as i32 || y >= height as i32 {
        return [0.0, 0.0, 0.0, 0.0];
    }
    let px = pixels[(y as usize) * (width as usize) + (x as usize)];
    let a = px.a.clamp(0.0, 1.0);
    [px.r * a, px.g * a, px.b * a, a]
}
