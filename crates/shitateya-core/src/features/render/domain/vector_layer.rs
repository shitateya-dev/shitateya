//! Vector text and shape layer content drawn straight into the transformed canvas.
//!
//! Text and shapes are laid out in the document (layout) canvas and mapped through the layer's
//! free transform before rasterization, so scaling, rotation and flips stay crisp and content that
//! overflows the layout canvas is never clipped before the transform brings it back into view.

use serde::{Deserialize, Serialize};

use crate::features::render::domain::color_space::{parse_hex_rgba, LinearRgba};
use crate::features::render::domain::effects::squared_distance_to_mask;
use crate::features::render::domain::transform::LayerTransformSpec;
use crate::features::render::domain::{LinearCanvas, RenderError};

/// Horizontal text anchors as a ratio of the layout width (left / center / right alignment).
const TEXT_ANCHOR_LEFT: f32 = 0.10;
const TEXT_ANCHOR_CENTER: f32 = 0.50;
const TEXT_ANCHOR_RIGHT: f32 = 0.90;
/// Shapes are drawn inside a centered box spanning this ratio of the layout width and height.
const SHAPE_BOX_RATIO: f32 = 0.36;
/// Line shapes without an explicit stroke width are drawn with this width.
const DEFAULT_LINE_WIDTH: f32 = 2.0;
const MAX_VECTOR_DIMENSION_PX: u32 = 16_384;
const MAX_EFFECTIVE_STROKE_WIDTH: f64 = 500.0;

#[inline]
fn normalize_zero_f32(value: f32) -> f32 {
    if value == 0.0 {
        0.0
    } else {
        value
    }
}

fn contains_disallowed_control_or_format(raw: &str, allow_multiline_ws: bool) -> bool {
    raw.chars().any(|ch| {
        if matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}') {
            return true;
        }
        if allow_multiline_ws && matches!(ch, '\n' | '\r' | '\t') {
            return false;
        }
        ch.is_control()
    })
}

fn is_blank_or_bom_only(raw: &str) -> bool {
    raw.chars().all(|ch| ch.is_whitespace() || ch == '\u{feff}')
}

fn is_valid_vector_hex_color(raw: &str) -> bool {
    if contains_disallowed_control_or_format(raw, false) {
        return false;
    }
    let trimmed = raw.trim_matches(' ');
    let Some(hex) = trimmed.strip_prefix('#') else {
        return false;
    };
    matches!(hex.len(), 3 | 6 | 8) && hex.chars().all(|ch| ch.is_ascii_hexdigit())
}

/// Text or shape content of a layer together with the layout canvas it is positioned in.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VectorLayerSpec {
    pub layout_width: u32,
    pub layout_height: u32,
    pub content: VectorContentSpec,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum VectorContentSpec {
    Text(TextRenderSpec),
    Shape(ShapeRenderSpec),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextAlignSpec {
    #[default]
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TextRenderSpec {
    pub text: String,
    pub font_family: String,
    pub font_size: f64,
    pub color_hex: String,
    #[serde(default)]
    pub align: TextAlignSpec,
    pub line_height: f64,
    #[serde(default)]
    pub outline_color_hex: Option<String>,
    #[serde(default)]
    pub outline_width: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShapeKindSpec {
    #[default]
    Rectangle,
    Ellipse,
    RoundedRect,
    Line,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShapeRenderSpec {
    #[serde(default)]
    pub kind: ShapeKindSpec,
    #[serde(default)]
    pub fill_hex: Option<String>,
    #[serde(default)]
    pub stroke_hex: Option<String>,
    #[serde(default)]
    pub stroke_width: f64,
    #[serde(default)]
    pub corner_radius: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width_px: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height_px: Option<u32>,
}

impl VectorLayerSpec {
    pub fn validate(&self) -> Result<(), RenderError> {
        if self.layout_width == 0
            || self.layout_height == 0
            || self.layout_width > MAX_VECTOR_DIMENSION_PX
            || self.layout_height > MAX_VECTOR_DIMENSION_PX
        {
            return Err(RenderError::InvalidRequest(format!(
                "Vector layer layout dimensions must be within [1, {MAX_VECTOR_DIMENSION_PX}]"
            )));
        }
        match &self.content {
            VectorContentSpec::Text(text) => {
                if is_blank_or_bom_only(&text.text)
                    || contains_disallowed_control_or_format(&text.text, true)
                {
                    return Err(RenderError::InvalidRequest(
                        "Text content must be non-empty and free of disallowed control or invisible format characters"
                            .to_string(),
                    ));
                }
                if is_blank_or_bom_only(&text.font_family)
                    || contains_disallowed_control_or_format(&text.font_family, false)
                {
                    return Err(RenderError::InvalidRequest(
                        "Text font_family must be non-empty and free of control or invisible format characters"
                            .to_string(),
                    ));
                }
                if !is_valid_vector_hex_color(&text.color_hex) {
                    return Err(RenderError::InvalidRequest(
                        "Text color_hex must be #RGB, #RRGGBB, or #RRGGBBAA without control characters"
                            .to_string(),
                    ));
                }
                if let Some(ref outline_hex) = text.outline_color_hex {
                    if !is_valid_vector_hex_color(outline_hex) {
                        return Err(RenderError::InvalidRequest(
                            "Text outline_color_hex must be #RGB, #RRGGBB, or #RRGGBBAA without control characters"
                                .to_string(),
                        ));
                    }
                }
                let sizes_valid = text.font_size.is_finite()
                    && (text.font_size as f32).is_finite()
                    && text.font_size > 0.0
                    && text.line_height.is_finite()
                    && (text.line_height as f32).is_finite()
                    && text.line_height > 0.0
                    && text.outline_width.is_finite()
                    && (text.outline_width as f32).is_finite()
                    && text.outline_width >= 0.0;
                if !sizes_valid {
                    return Err(RenderError::InvalidRequest(
                        "Text font_size and line_height must be positive and outline_width non-negative"
                            .to_string(),
                    ));
                }
            }
            VectorContentSpec::Shape(shape) => {
                if shape.fill_hex.is_none() && shape.stroke_hex.is_none() {
                    return Err(RenderError::InvalidRequest(
                        "Shape must specify at least fill_hex or stroke_hex".to_string(),
                    ));
                }
                if let Some(ref fill_hex) = shape.fill_hex {
                    if !is_valid_vector_hex_color(fill_hex) {
                        return Err(RenderError::InvalidRequest(
                            "Shape fill_hex must be #RGB, #RRGGBB, or #RRGGBBAA without control characters"
                                .to_string(),
                        ));
                    }
                }
                if let Some(ref stroke_hex) = shape.stroke_hex {
                    if !is_valid_vector_hex_color(stroke_hex) {
                        return Err(RenderError::InvalidRequest(
                            "Shape stroke_hex must be #RGB, #RRGGBB, or #RRGGBBAA without control characters"
                                .to_string(),
                        ));
                    }
                }
                let sizes_valid = shape.stroke_width.is_finite()
                    && (shape.stroke_width as f32).is_finite()
                    && shape.stroke_width >= 0.0
                    && shape.corner_radius.is_finite()
                    && (shape.corner_radius as f32).is_finite()
                    && shape.corner_radius >= 0.0;
                if !sizes_valid {
                    return Err(RenderError::InvalidRequest(
                        "Shape stroke_width and corner_radius must be finite and non-negative"
                            .to_string(),
                    ));
                }
                let dims_valid = shape
                    .width_px
                    .is_none_or(|w| (1..=MAX_VECTOR_DIMENSION_PX).contains(&w))
                    && shape
                        .height_px
                        .is_none_or(|h| (1..=MAX_VECTOR_DIMENSION_PX).contains(&h));
                if !dims_valid {
                    return Err(RenderError::InvalidRequest(
                        "Shape width_px and height_px must be within [1, 16384]".to_string(),
                    ));
                }
            }
        }
        Ok(())
    }
}

/// Affine mapping from layout (document) coordinates into target canvas coordinates, matching the
/// free transform semantics of raster layers (centered translation, scale, flip, then rotation).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VectorPlacement {
    layout_width: u32,
    layout_height: u32,
    canvas_width: u32,
    canvas_height: u32,
    // Forward linear part: [a b; c d] applied to layout coordinates relative to the layout center.
    a: f32,
    b: f32,
    c: f32,
    d: f32,
    dst_cx: f32,
    dst_cy: f32,
}

impl VectorPlacement {
    pub fn new(
        layout_width: u32,
        layout_height: u32,
        canvas_width: u32,
        canvas_height: u32,
        transform: &LayerTransformSpec,
    ) -> Self {
        let sx = transform.scale_x as f32 * if transform.flip_x { -1.0 } else { 1.0 };
        let sy = transform.scale_y as f32 * if transform.flip_y { -1.0 } else { 1.0 };
        let (sin_t, cos_t) = if transform.rotation_deg.is_finite() {
            let (s, c) = transform
                .rotation_deg
                .rem_euclid(360.0)
                .to_radians()
                .sin_cos();
            (s as f32, c as f32)
        } else {
            (f32::NAN, f32::NAN)
        };
        Self {
            layout_width,
            layout_height,
            canvas_width,
            canvas_height,
            a: normalize_zero_f32(cos_t * sx),
            b: normalize_zero_f32(-sin_t * sy),
            c: normalize_zero_f32(sin_t * sx),
            d: normalize_zero_f32(cos_t * sy),
            dst_cx: normalize_zero_f32(canvas_width as f32 * 0.5 + transform.offset_x as f32),
            dst_cy: normalize_zero_f32(canvas_height as f32 * 0.5 + transform.offset_y as f32),
        }
    }

    pub fn layout_size(&self) -> (u32, u32) {
        (self.layout_width, self.layout_height)
    }

    pub fn canvas_size(&self) -> (u32, u32) {
        (self.canvas_width, self.canvas_height)
    }

    /// Maps a continuous layout point (corner origin) into continuous canvas coordinates.
    pub fn map(&self, x: f32, y: f32) -> (f32, f32) {
        let u = x - self.layout_width as f32 * 0.5;
        let v = y - self.layout_height as f32 * 0.5;
        (
            normalize_zero_f32(self.a * u + self.b * v + self.dst_cx),
            normalize_zero_f32(self.c * u + self.d * v + self.dst_cy),
        )
    }

    #[inline]
    fn det_f64(&self) -> f64 {
        f64::from(self.a) * f64::from(self.d) - f64::from(self.b) * f64::from(self.c)
    }

    /// Returns `true` when the placement transform has finite entries and a non-degenerate determinant.
    #[inline]
    fn is_invertible(&self) -> bool {
        if !(self.a.is_finite()
            && self.b.is_finite()
            && self.c.is_finite()
            && self.d.is_finite()
            && self.dst_cx.is_finite()
            && self.dst_cy.is_finite())
        {
            return false;
        }
        let det = self.det_f64();
        det.is_finite() && det.abs() > 1e-12
    }

    /// Maps a continuous canvas point back into continuous layout coordinates.
    fn unmap(&self, x: f32, y: f32) -> (f32, f32) {
        let det = self.det_f64();
        if !det.is_finite() || det.abs() <= 1e-12 {
            return (f32::INFINITY, f32::INFINITY);
        }
        let dx = f64::from(x) - f64::from(self.dst_cx);
        let dy = f64::from(y) - f64::from(self.dst_cy);
        let u = (f64::from(self.d) * dx - f64::from(self.b) * dy) / det;
        let v = (-f64::from(self.c) * dx + f64::from(self.a) * dy) / det;
        let lx = (u + f64::from(self.layout_width) * 0.5) as f32;
        let ly = (v + f64::from(self.layout_height) * 0.5) as f32;
        if lx.is_finite() && ly.is_finite() {
            (normalize_zero_f32(lx), normalize_zero_f32(ly))
        } else {
            (f32::INFINITY, f32::INFINITY)
        }
    }

    /// Geometric mean scale of the placement, used for isotropic widths such as text outlines.
    pub fn mean_scale(&self) -> f32 {
        let det = self.det_f64();
        if det.is_finite() {
            let scale = det.abs().sqrt() as f32;
            if scale.is_finite() {
                normalize_zero_f32(scale)
            } else {
                0.0
            }
        } else {
            0.0
        }
    }

    /// Converts a layout-space distance measured along the unit normal `(nx, ny)` into canvas pixels.
    fn canvas_distance(&self, layout_distance: f32, nx: f32, ny: f32) -> f32 {
        if !layout_distance.is_finite() {
            return layout_distance;
        }
        // For dst = A * src, a level-set distance scales by 1 / |A^-T n|.
        let det = self.det_f64();
        if !det.is_finite() || det.abs() <= 1e-12 {
            return normalize_zero_f32(layout_distance * self.mean_scale());
        }
        let nxf = f64::from(nx);
        let nyf = f64::from(ny);
        let tx = (f64::from(self.d) * nxf - f64::from(self.c) * nyf) / det;
        let ty = (-f64::from(self.b) * nxf + f64::from(self.a) * nyf) / det;
        let norm = tx.hypot(ty);
        if !norm.is_finite() || norm <= 1e-9 {
            normalize_zero_f32(layout_distance * self.mean_scale())
        } else {
            normalize_zero_f32((f64::from(layout_distance) / norm) as f32)
        }
    }

    /// Canvas-space pixel bounds `(x0, y0, x1, y1)` covering the layout rectangle expanded by
    /// `margin` layout pixels, clamped to the target canvas. `None` when fully outside.
    fn canvas_bounds(
        &self,
        min: (f32, f32),
        max: (f32, f32),
        margin: f32,
    ) -> Option<(u32, u32, u32, u32)> {
        let corners = [
            self.map(min.0 - margin, min.1 - margin),
            self.map(max.0 + margin, min.1 - margin),
            self.map(min.0 - margin, max.1 + margin),
            self.map(max.0 + margin, max.1 + margin),
        ];
        if corners.iter().any(|p| !p.0.is_finite() || !p.1.is_finite()) {
            return None;
        }
        let min_x = corners.iter().map(|p| p.0).fold(f32::INFINITY, f32::min) - 2.0;
        let max_x = corners
            .iter()
            .map(|p| p.0)
            .fold(f32::NEG_INFINITY, f32::max)
            + 2.0;
        let min_y = corners.iter().map(|p| p.1).fold(f32::INFINITY, f32::min) - 2.0;
        let max_y = corners
            .iter()
            .map(|p| p.1)
            .fold(f32::NEG_INFINITY, f32::max)
            + 2.0;
        let x0 = min_x.floor().max(0.0) as u32;
        let y0 = min_y.floor().max(0.0) as u32;
        let x1 = (max_x.ceil().max(0.0) as u32).min(self.canvas_width);
        let y1 = (max_y.ceil().max(0.0) as u32).min(self.canvas_height);
        (x0 < x1 && y0 < y1).then_some((x0, y0, x1, y1))
    }
}

/// Anti-aliased glyph coverage in `[0.0, 1.0]` laid out on the target canvas grid.
#[derive(Debug, Clone, PartialEq)]
pub struct TextCoverageMask {
    pub width: u32,
    pub height: u32,
    pub coverage: Vec<f32>,
}

/// Left edge and baseline of one laid-out text line in layout coordinates.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TextLinePlacement {
    pub origin_x: f32,
    pub baseline_y: f32,
}

/// Splits text into display lines on `\n` (also accepting `\r\n`).
pub fn split_text_lines(text: &str) -> Vec<&str> {
    text.split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .collect()
}

/// Places text lines in the layout canvas: the block is vertically centered, each line advances by
/// `font_size * line_height`, the em box middle of a line sits on its line center, and lines align
/// to 10% / 50% / 90% of the layout width.
///
/// `line_widths` are measured advances in layout pixels, `ascent`/`descent` are the em-scaled
/// vertical metrics of the primary face (descent negative).
pub fn plan_text_lines(
    spec: &TextRenderSpec,
    layout_width: u32,
    layout_height: u32,
    line_widths: &[f32],
    ascent: f32,
    descent: f32,
) -> Vec<TextLinePlacement> {
    let raw_font_size = spec.font_size as f32;
    let raw_line_height = spec.line_height as f32;
    let raw_advance = raw_font_size * raw_line_height;
    let advance = if raw_font_size.is_finite()
        && raw_font_size > 0.0
        && raw_line_height.is_finite()
        && raw_line_height > 0.0
        && raw_advance.is_finite()
    {
        raw_advance
    } else {
        0.0
    };
    let anchor_x = layout_width as f32
        * match spec.align {
            TextAlignSpec::Left => TEXT_ANCHOR_LEFT,
            TextAlignSpec::Center => TEXT_ANCHOR_CENTER,
            TextAlignSpec::Right => TEXT_ANCHOR_RIGHT,
        };
    let raw_block_height = advance * line_widths.len() as f32;
    let block_height = if raw_block_height.is_finite() {
        raw_block_height
    } else {
        0.0
    };
    let first_center_y = layout_height as f32 * 0.5 - block_height * 0.5 + advance * 0.5;
    let safe_ascent = if ascent.is_finite() { ascent } else { 0.0 };
    let safe_descent = if descent.is_finite() { descent } else { 0.0 };
    let middle_to_baseline = (safe_ascent + safe_descent) * 0.5;

    line_widths
        .iter()
        .enumerate()
        .map(|(index, &raw_width)| {
            let width = if raw_width.is_finite() {
                raw_width
            } else {
                0.0
            };
            let baseline = first_center_y + advance * index as f32 + middle_to_baseline;
            let raw_origin_x = match spec.align {
                TextAlignSpec::Left => anchor_x,
                TextAlignSpec::Center => anchor_x - width * 0.5,
                TextAlignSpec::Right => anchor_x - width,
            };
            TextLinePlacement {
                origin_x: normalize_zero_f32(if raw_origin_x.is_finite() {
                    raw_origin_x
                } else {
                    0.0
                }),
                baseline_y: normalize_zero_f32(if baseline.is_finite() {
                    baseline
                } else {
                    layout_height as f32 * 0.5
                }),
            }
        })
        .collect()
}

/// Paints glyph coverage with the text color over an outline that grows outward from the glyph
/// silhouette by `outline_width` (scaled by the placement).
pub fn paint_text_layer(
    mask: &TextCoverageMask,
    spec: &TextRenderSpec,
    placement: &VectorPlacement,
) -> Result<LinearCanvas, RenderError> {
    let (width, height) = placement.canvas_size();
    let expected_len = (width as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| RenderError::InvalidRequest("Text coverage dimensions overflow".into()))?;
    if mask.width != width || mask.height != height || mask.coverage.len() != expected_len {
        return Err(RenderError::InvalidRequest(format!(
            "Text coverage {}x{} ({} samples) does not match canvas {}x{} ({expected_len} samples)",
            mask.width,
            mask.height,
            mask.coverage.len(),
            width,
            height
        )));
    }
    if !placement.is_invertible() {
        return LinearCanvas::solid(width, height, LinearRgba::TRANSPARENT);
    }
    let fill = parse_hex_rgba(&spec.color_hex);
    let outline = spec
        .outline_color_hex
        .as_deref()
        .filter(|_| spec.outline_width.is_finite() && spec.outline_width > 0.0)
        .map(parse_hex_rgba);
    let outline_coverage = match outline {
        Some(_) => dilate_coverage(
            mask,
            (spec.outline_width * f64::from(placement.mean_scale())) as f32,
        ),
        None => Vec::new(),
    };

    let mut pixels = vec![LinearRgba::TRANSPARENT; mask.coverage.len()];
    for (index, pixel) in pixels.iter_mut().enumerate() {
        let top = with_alpha(fill, mask.coverage[index]);
        *pixel = match outline {
            Some(color) => over(top, with_alpha(color, outline_coverage[index])),
            None => top,
        };
    }
    LinearCanvas::from_pixels(width, height, pixels)
}

/// Draws a filled and/or stroked shape inside the centered shape box, evaluated per canvas pixel
/// through the placement with signed distance fields so edges stay crisp under any transform.
pub fn render_shape_layer(
    spec: &ShapeRenderSpec,
    placement: &VectorPlacement,
) -> Result<LinearCanvas, RenderError> {
    let (canvas_w, canvas_h) = placement.canvas_size();
    let mut canvas = LinearCanvas::solid(canvas_w, canvas_h, LinearRgba::TRANSPARENT)?;
    if spec.width_px == Some(0) || spec.height_px == Some(0) {
        return Ok(canvas);
    }
    if !placement.is_invertible() {
        return Ok(canvas);
    }
    let geometry = ShapeGeometry::new(spec, placement.layout_size());
    let paint = ShapePaint::new(spec);
    if paint.is_empty() {
        return Ok(canvas);
    }

    let margin = paint.stroke_half_width + 2.0;
    let Some((x0, y0, x1, y1)) = placement.canvas_bounds(geometry.min(), geometry.max(), margin)
    else {
        return Ok(canvas);
    };

    let pixels = canvas.pixels_mut();
    for y in y0..y1 {
        let row = (y as usize) * (canvas_w as usize);
        for x in x0..x1 {
            let (u, v) = placement.unmap(x as f32 + 0.5, y as f32 + 0.5);
            let distance = geometry.signed_distance(u, v);
            let (nx, ny) = geometry.normal(u, v);
            let to_canvas =
                |layout_distance: f32| placement.canvas_distance(layout_distance, nx, ny);

            let coverage = |canvas_dist: f32| {
                if !canvas_dist.is_finite() {
                    0.0
                } else {
                    (0.5 - canvas_dist).clamp(0.0, 1.0)
                }
            };
            let fill_alpha = paint.fill.map_or(0.0, |_| coverage(to_canvas(distance)));
            let stroke_alpha = paint.stroke.map_or(0.0, |_| {
                coverage(to_canvas(distance.abs() - paint.stroke_half_width))
            });
            if fill_alpha <= 0.0 && stroke_alpha <= 0.0 {
                continue;
            }
            let fill = paint
                .fill
                .map_or(LinearRgba::TRANSPARENT, |c| with_alpha(c, fill_alpha));
            let stroke = paint
                .stroke
                .map_or(LinearRgba::TRANSPARENT, |c| with_alpha(c, stroke_alpha));
            pixels[row + x as usize] = over(stroke, fill);
        }
    }
    Ok(canvas)
}

/// Fill and centered stroke colors of a shape. Lines are a stroke-only shape.
struct ShapePaint {
    fill: Option<LinearRgba>,
    stroke: Option<LinearRgba>,
    stroke_half_width: f32,
}

impl ShapePaint {
    fn new(spec: &ShapeRenderSpec) -> Self {
        if spec.kind == ShapeKindSpec::Line {
            // A line is a capsule filled with the stroke color (fill color when no stroke color).
            return Self {
                fill: spec
                    .stroke_hex
                    .as_deref()
                    .or(spec.fill_hex.as_deref())
                    .map(parse_hex_rgba),
                stroke: None,
                stroke_half_width: 0.0,
            };
        }
        let stroke_width = spec.stroke_width as f32;
        let has_valid_stroke = spec.stroke_width.is_finite()
            && spec.stroke_width > 0.0
            && spec.stroke_width <= MAX_EFFECTIVE_STROKE_WIDTH
            && stroke_width.is_finite();
        Self {
            fill: spec.fill_hex.as_deref().map(parse_hex_rgba),
            stroke: spec
                .stroke_hex
                .as_deref()
                .filter(|_| has_valid_stroke)
                .map(parse_hex_rgba),
            stroke_half_width: if has_valid_stroke {
                stroke_width * 0.5
            } else {
                0.0
            },
        }
    }

    fn is_empty(&self) -> bool {
        self.fill.is_none() && self.stroke.is_none()
    }
}

/// Signed distance geometry of a shape in layout coordinates (negative inside).
struct ShapeGeometry {
    kind: ShapeKindSpec,
    center: (f32, f32),
    half: (f32, f32),
    corner_radius: f32,
    line_half_width: f32,
    /// When true, line capsule endpoints are inset by `line_half_width` so the rendered
    /// bounding box (including rounded endcaps) matches the exact requested pixel dimensions.
    exact_line_bounds: bool,
    /// When true, a line taller than wide (`height_px > width_px`) is oriented vertically.
    line_vertical: bool,
}

impl ShapeGeometry {
    fn new(spec: &ShapeRenderSpec, (layout_w, layout_h): (u32, u32)) -> Self {
        let half = (
            spec.width_px
                .map_or(layout_w as f32 * SHAPE_BOX_RATIO * 0.5, |w| w as f32 * 0.5),
            spec.height_px
                .map_or(layout_h as f32 * SHAPE_BOX_RATIO * 0.5, |h| h as f32 * 0.5),
        );
        let safe_stroke_width = || {
            let sw = spec.stroke_width as f32;
            if spec.stroke_width.is_finite()
                && spec.stroke_width > 0.0
                && spec.stroke_width <= MAX_EFFECTIVE_STROKE_WIDTH
                && sw.is_finite()
            {
                sw
            } else {
                DEFAULT_LINE_WIDTH
            }
        };
        let (line_half_width, exact_line_bounds, line_vertical) = if spec.kind
            == ShapeKindSpec::Line
        {
            match (spec.width_px, spec.height_px) {
                (Some(w), Some(h)) if h > w => (w as f32 * 0.5, true, true),
                (Some(w), Some(h)) => ((h as f32 * 0.5).min(w as f32 * 0.5), true, false),
                (Some(w), None) => ((safe_stroke_width() * 0.5).min(w as f32 * 0.5), true, false),
                (None, Some(h)) => (h as f32 * 0.5, false, false),
                (None, None) => (safe_stroke_width() * 0.5, false, false),
            }
        } else {
            (safe_stroke_width() * 0.5, false, false)
        };
        let max_corner = half.0.min(half.1);
        let corner_radius = if spec.corner_radius.is_finite() && spec.corner_radius > 0.0 {
            normalize_zero_f32((spec.corner_radius as f32).clamp(0.0, max_corner))
        } else {
            0.0
        };
        Self {
            kind: spec.kind,
            center: (layout_w as f32 * 0.5, layout_h as f32 * 0.5),
            half,
            corner_radius,
            line_half_width,
            exact_line_bounds,
            line_vertical,
        }
    }

    fn min(&self) -> (f32, f32) {
        let pad = self.line_half_width;
        (
            self.center.0 - self.half.0 - pad,
            self.center.1 - self.half.1 - pad,
        )
    }

    fn max(&self) -> (f32, f32) {
        let pad = self.line_half_width;
        (
            self.center.0 + self.half.0 + pad,
            self.center.1 + self.half.1 + pad,
        )
    }

    fn signed_distance(&self, x: f32, y: f32) -> f32 {
        let px = x - self.center.0;
        let py = y - self.center.1;
        let (hw, hh) = self.half;
        match self.kind {
            ShapeKindSpec::Rectangle => rounded_box_distance(px, py, hw, hh, 0.0),
            ShapeKindSpec::RoundedRect => rounded_box_distance(px, py, hw, hh, self.corner_radius),
            ShapeKindSpec::Ellipse => ellipse_distance(px, py, hw, hh),
            ShapeKindSpec::Line => {
                if self.line_vertical {
                    let span = (hh - self.line_half_width).max(0.0);
                    let along = py.clamp(-span, span);
                    px.hypot(py - along) - self.line_half_width
                } else {
                    let span = if self.exact_line_bounds {
                        (hw - self.line_half_width).max(0.0)
                    } else {
                        hw
                    };
                    let along = px.clamp(-span, span);
                    (px - along).hypot(py) - self.line_half_width
                }
            }
        }
    }

    /// Unit outward normal estimated by central differences of the distance field.
    fn normal(&self, x: f32, y: f32) -> (f32, f32) {
        const EPS: f32 = 0.5;
        let gx = self.signed_distance(x + EPS, y) - self.signed_distance(x - EPS, y);
        let gy = self.signed_distance(x, y + EPS) - self.signed_distance(x, y - EPS);
        let len = gx.hypot(gy);
        if !len.is_finite() || len <= 1e-9 {
            (1.0, 0.0)
        } else {
            (gx / len, gy / len)
        }
    }
}

fn rounded_box_distance(px: f32, py: f32, hw: f32, hh: f32, radius: f32) -> f32 {
    let qx = px.abs() - hw + radius;
    let qy = py.abs() - hh + radius;
    let outside = qx.max(0.0).hypot(qy.max(0.0));
    outside + qx.max(qy).min(0.0) - radius
}

/// First-order ellipse distance `f / |grad f|`, exact on the boundary where anti-aliasing and
/// strokes are evaluated.
fn ellipse_distance(px: f32, py: f32, rx: f32, ry: f32) -> f32 {
    let rx = rx.max(1e-3);
    let ry = ry.max(1e-3);
    let k = (px / rx).powi(2) + (py / ry).powi(2);
    let gx = 2.0 * px / (rx * rx);
    let gy = 2.0 * py / (ry * ry);
    let grad = (gx * gx + gy * gy).sqrt();
    if !k.is_finite() || !grad.is_finite() {
        f32::INFINITY
    } else if grad <= 1e-9 {
        -rx.min(ry)
    } else {
        (k - 1.0) / grad
    }
}

/// Outline coverage that grows `radius` canvas pixels outward from the glyph silhouette,
/// evaluated only around the glyphs' bounding box.
fn dilate_coverage(mask: &TextCoverageMask, radius: f32) -> Vec<f32> {
    let width = mask.width as usize;
    let height = mask.height as usize;
    let mut out = vec![0.0_f32; mask.coverage.len()];
    if radius.is_nan() || radius <= 0.0 {
        return out;
    }
    let Some((gx0, gy0, gx1, gy1)) = coverage_bounds(mask) else {
        return out;
    };
    let max_span = width.max(height);
    let pad = if radius.is_infinite() || radius >= max_span as f32 {
        max_span
    } else {
        (radius.ceil() as usize).saturating_add(2).min(max_span)
    };
    let x0 = gx0.saturating_sub(pad);
    let y0 = gy0.saturating_sub(pad);
    let x1 = gx1.saturating_add(pad).min(width);
    let y1 = gy1.saturating_add(pad).min(height);
    let region_w = x1 - x0;
    let region_h = y1 - y0;
    let Some(region_len) = region_w.checked_mul(region_h) else {
        return out;
    };

    let mut inside = vec![false; region_len];
    let mut any_inside = false;
    for y in 0..region_h {
        for x in 0..region_w {
            let v = mask.coverage[(y0 + y) * width + x0 + x];
            let is_core = v.is_finite() && v >= 0.5;
            if is_core {
                any_inside = true;
            }
            inside[y * region_w + x] = is_core;
        }
    }
    if !any_inside {
        return out;
    }
    let squared = squared_distance_to_mask(&inside, region_w, region_h);
    for y in 0..region_h {
        for x in 0..region_w {
            let distance = squared[y * region_w + x].max(0.0).sqrt() as f32;
            out[(y0 + y) * width + x0 + x] = clamp_unit(radius + 1.0 - distance);
        }
    }
    out
}

fn coverage_bounds(mask: &TextCoverageMask) -> Option<(usize, usize, usize, usize)> {
    let width = mask.width as usize;
    if width == 0 {
        return None;
    }
    let mut bounds: Option<(usize, usize, usize, usize)> = None;
    for (index, &value) in mask.coverage.iter().enumerate() {
        if !value.is_finite() || value <= 0.0 {
            continue;
        }
        let (x, y) = (index % width, index / width);
        bounds = Some(match bounds {
            None => (x, y, x + 1, y + 1),
            Some((x0, y0, x1, y1)) => (x0.min(x), y0.min(y), x1.max(x + 1), y1.max(y + 1)),
        });
    }
    bounds
}

#[inline]
fn clamp_unit(v: f32) -> f32 {
    if v.is_nan() || v <= 0.0 {
        0.0
    } else if v >= 1.0 {
        1.0
    } else {
        v
    }
}

#[inline]
fn with_alpha(color: LinearRgba, coverage: f32) -> LinearRgba {
    let safe_ch = |c: f32| {
        if c.is_finite() && c > 0.0 {
            c
        } else {
            0.0
        }
    };
    LinearRgba::new(
        safe_ch(color.r),
        safe_ch(color.g),
        safe_ch(color.b),
        clamp_unit(clamp_unit(color.a) * clamp_unit(coverage)),
    )
}

/// Straight-alpha "source over" of `top` onto `bottom`.
#[inline]
fn over(top: LinearRgba, bottom: LinearRgba) -> LinearRgba {
    let ta = clamp_unit(top.a);
    let ba = clamp_unit(bottom.a);
    let out_a = ta + ba * (1.0 - ta);
    if !out_a.is_finite() || out_a <= 1e-6 {
        return LinearRgba::TRANSPARENT;
    }
    let mix = |t: f32, b: f32| {
        let v = (t * ta + b * ba * (1.0 - ta)) / out_a;
        if v.is_finite() && v > 0.0 {
            v
        } else {
            0.0
        }
    };
    LinearRgba::new(
        mix(top.r, bottom.r),
        mix(top.g, bottom.g),
        mix(top.b, bottom.b),
        clamp_unit(out_a),
    )
}
