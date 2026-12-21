//! Text layout and glyph rasterization backed by the unified [`FontCatalog`] (`fontdb` + `ab_glyph`).

use std::sync::Arc;

use ab_glyph::{Font, FontVec, GlyphId, OutlineCurve};
use ab_glyph_rasterizer::{point, Point, Rasterizer};

use crate::features::render::application::ports::TextRasterizerPort;
use crate::features::render::domain::{
    plan_text_lines, split_text_lines, RenderError, TextCoverageMask, TextRenderSpec,
    VectorPlacement,
};
use crate::shared::font_catalog::{FontCatalog, FontCatalogError, FontResolution};

/// Resolves fonts through the shared [`FontCatalog`] (system fonts or `SHITATEYA_FONT_DIRS`)
/// and rasterizes laid-out text.
///
/// The shared font index is built on first use and cached once it holds at least one face, so
/// installing fonts after a failed attempt takes effect without restarting the app.
#[derive(Default)]
pub struct SystemFontTextRasterizer;

impl TextRasterizerPort for SystemFontTextRasterizer {
    fn rasterize_text(
        &self,
        spec: &TextRenderSpec,
        placement: &VectorPlacement,
    ) -> Result<TextCoverageMask, RenderError> {
        let catalog = FontCatalog::shared().map_err(map_catalog_error)?;
        let resolution = catalog
            .resolve(&spec.font_family, None)
            .map_err(map_catalog_error)?;
        let faces = catalog
            .load_ab_glyph_faces(resolution.face_ids())
            .map_err(map_catalog_error)?;
        let layout = layout_text(spec, placement, &faces);
        Ok(rasterize_glyphs(&layout, spec, placement, &faces))
    }

    fn font_environment_fingerprint(&self) -> u64 {
        FontCatalog::shared_fingerprint()
    }
}

/// Resolves a Photo text layer's font family through the unified [`FontCatalog`].
pub fn resolve_photo_text_font(
    font_family: &str,
    sample_text: Option<&str>,
) -> Result<FontResolution, RenderError> {
    let catalog = FontCatalog::shared().map_err(map_catalog_error)?;
    catalog
        .resolve(font_family, sample_text)
        .map_err(map_catalog_error)
}

fn map_catalog_error(err: FontCatalogError) -> RenderError {
    RenderError::Backend(err.to_string())
}

struct LaidOutGlyph {
    face: usize,
    id: GlyphId,
    /// Pen position in layout pixels.
    x: f32,
    baseline_y: f32,
}

/// One shaped line: `(face index, glyph, pen x)` per glyph and the line's advance width.
struct ShapedLine {
    glyphs: Vec<(usize, GlyphId, f32)>,
    width: f32,
}

/// Shapes each line left-to-right with kerning, picking per character the first face that has
/// the glyph, then places the lines with the domain's alignment rules.
fn layout_text(
    spec: &TextRenderSpec,
    placement: &VectorPlacement,
    faces: &[Arc<FontVec>],
) -> Vec<LaidOutGlyph> {
    let font_size = spec.font_size as f32;
    let px_per_unit = |face: &FontVec| font_size / face.units_per_em().unwrap_or(1000.0).max(1.0);

    let mut lines: Vec<ShapedLine> = Vec::new();
    for line in split_text_lines(&spec.text) {
        let mut glyphs = Vec::new();
        let mut pen = 0.0_f32;
        let mut previous: Option<(usize, GlyphId)> = None;
        for ch in line.chars() {
            let ch = if ch == '\t' { ' ' } else { ch };
            if ch.is_control() {
                continue;
            }
            let face_index = faces
                .iter()
                .position(|face| face.glyph_id(ch).0 != 0)
                .unwrap_or(0);
            let face = &faces[face_index];
            let id = face.glyph_id(ch);
            let scale = px_per_unit(face);
            if let Some((prev_face, prev_id)) = previous {
                if prev_face == face_index {
                    pen += face.kern_unscaled(prev_id, id) * scale;
                }
            }
            glyphs.push((face_index, id, pen));
            pen += face.h_advance_unscaled(id) * scale;
            previous = Some((face_index, id));
        }
        lines.push(ShapedLine { glyphs, width: pen });
    }

    let primary = &faces[0];
    let primary_scale = px_per_unit(primary);
    let widths: Vec<f32> = lines.iter().map(|line| line.width).collect();
    let (layout_w, layout_h) = placement.layout_size();
    let placements = plan_text_lines(
        spec,
        layout_w,
        layout_h,
        &widths,
        primary.ascent_unscaled() * primary_scale,
        primary.descent_unscaled() * primary_scale,
    );

    lines
        .into_iter()
        .zip(placements)
        .flat_map(|(shaped, line)| {
            shaped
                .glyphs
                .into_iter()
                .map(move |(face, id, x)| LaidOutGlyph {
                    face,
                    id,
                    x: line.origin_x + x,
                    baseline_y: line.baseline_y,
                })
        })
        .collect()
}

/// Maps every glyph outline through the placement and accumulates its coverage on the canvas.
fn rasterize_glyphs(
    glyphs: &[LaidOutGlyph],
    spec: &TextRenderSpec,
    placement: &VectorPlacement,
    faces: &[Arc<FontVec>],
) -> TextCoverageMask {
    let (canvas_w, canvas_h) = placement.canvas_size();
    let mut mask = TextCoverageMask {
        width: canvas_w,
        height: canvas_h,
        coverage: vec![0.0; (canvas_w as usize) * (canvas_h as usize)],
    };

    let segments = glyph_segments(glyphs, spec, placement, faces);
    let Some((x0, y0, x1, y1)) = segment_bounds(&segments, canvas_w, canvas_h) else {
        return mask;
    };

    // One guard column on each side keeps out-of-region winding inside the accumulation rows.
    let region_w = (x1 - x0) as usize;
    let region_h = (y1 - y0) as usize;
    let left = x0 as f32 - 1.0;
    let right_edge = region_w as f32 + 1.0;
    let mut rasterizer = Rasterizer::new(region_w + 2, region_h);
    let mut clipped = Vec::new();
    for &(p0, p1) in &segments {
        let local0 = point(p0.x - left, p0.y - y0 as f32);
        let local1 = point(p1.x - left, p1.y - y0 as f32);
        clipped.clear();
        clip_segment_x(local0, local1, 0.0, right_edge, &mut clipped);
        for &(a, b) in &clipped {
            rasterizer.draw_line(a, b);
        }
    }

    let stride = canvas_w as usize;
    rasterizer.for_each_pixel_2d(|x, y, alpha| {
        let column = x as usize;
        if column == 0 || column > region_w {
            return;
        }
        let canvas_x = x0 as usize + column - 1;
        let canvas_y = y0 as usize + y as usize;
        mask.coverage[canvas_y * stride + canvas_x] = alpha.min(1.0);
    });
    mask
}

/// Flattens every glyph outline into straight canvas-space segments.
fn glyph_segments(
    glyphs: &[LaidOutGlyph],
    spec: &TextRenderSpec,
    placement: &VectorPlacement,
    faces: &[Arc<FontVec>],
) -> Vec<(Point, Point)> {
    let font_size = spec.font_size as f32;
    let mut segments = Vec::new();
    for glyph in glyphs {
        let face = &faces[glyph.face];
        let Some(outline) = face.outline(glyph.id) else {
            continue;
        };
        let scale = font_size / face.units_per_em().unwrap_or(1000.0).max(1.0);
        let to_canvas = |p: Point| {
            let (x, y) = placement.map(glyph.x + p.x * scale, glyph.baseline_y - p.y * scale);
            point(x, y)
        };
        for curve in &outline.curves {
            match *curve {
                OutlineCurve::Line(a, b) => segments.push((to_canvas(a), to_canvas(b))),
                OutlineCurve::Quad(a, b, c) => {
                    flatten(&[to_canvas(a), to_canvas(b), to_canvas(c)], &mut segments)
                }
                OutlineCurve::Cubic(a, b, c, d) => flatten(
                    &[to_canvas(a), to_canvas(b), to_canvas(c), to_canvas(d)],
                    &mut segments,
                ),
            }
        }
    }
    segments
}

/// Subdivides a quadratic or cubic Bézier curve into line segments (about one per 2px).
fn flatten(control: &[Point], segments: &mut Vec<(Point, Point)>) {
    let length: f32 = control
        .windows(2)
        .map(|pair| ((pair[1].x - pair[0].x).powi(2) + (pair[1].y - pair[0].y).powi(2)).sqrt())
        .sum();
    let steps = ((length / 2.0).ceil() as usize).clamp(1, 64);
    let mut previous = control[0];
    for step in 1..=steps {
        let t = step as f32 / steps as f32;
        let next = bezier_point(control, t);
        segments.push((previous, next));
        previous = next;
    }
}

#[inline]
fn lerp_point(a: Point, b: Point, t: f32) -> Point {
    point(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)
}

fn bezier_point(control: &[Point], t: f32) -> Point {
    match control {
        [a, b, c] => {
            let ab = lerp_point(*a, *b, t);
            let bc = lerp_point(*b, *c, t);
            lerp_point(ab, bc, t)
        }
        [a, b, c, d] => {
            let ab = lerp_point(*a, *b, t);
            let bc = lerp_point(*b, *c, t);
            let cd = lerp_point(*c, *d, t);
            let abc = lerp_point(ab, bc, t);
            let bcd = lerp_point(bc, cd, t);
            lerp_point(abc, bcd, t)
        }
        _ => {
            let mut points = control.to_vec();
            while points.len() > 1 {
                points = points
                    .windows(2)
                    .map(|pair| lerp_point(pair[0], pair[1], t))
                    .collect();
            }
            points[0]
        }
    }
}

/// Canvas pixel bounds `(x0, y0, x1, y1)` of the segments, clamped to the canvas.
fn segment_bounds(
    segments: &[(Point, Point)],
    canvas_w: u32,
    canvas_h: u32,
) -> Option<(u32, u32, u32, u32)> {
    let mut min = (f32::INFINITY, f32::INFINITY);
    let mut max = (f32::NEG_INFINITY, f32::NEG_INFINITY);
    for (a, b) in segments {
        for p in [a, b] {
            min = (min.0.min(p.x), min.1.min(p.y));
            max = (max.0.max(p.x), max.1.max(p.y));
        }
    }
    if !min.0.is_finite() {
        return None;
    }
    let x0 = min.0.floor().max(0.0) as u32;
    let y0 = min.1.floor().max(0.0) as u32;
    let x1 = (max.0.ceil().max(0.0) as u32 + 1).min(canvas_w);
    let y1 = (max.1.ceil().max(0.0) as u32 + 1).min(canvas_h);
    (x0 < x1 && y0 < y1).then_some((x0, y0, x1, y1))
}

/// Splits a segment where it crosses `lo` / `hi` and pins outside parts onto those edges, which
/// keeps the winding of off-region contours intact for the accumulation rasterizer.
fn clip_segment_x(p0: Point, p1: Point, lo: f32, hi: f32, out: &mut Vec<(Point, Point)>) {
    let mut cuts = [0.0_f32, 1.0, 0.0, 0.0];
    let mut len = 2_usize;
    let dx = p1.x - p0.x;
    if dx.abs() > f32::EPSILON {
        for edge in [lo, hi] {
            let t = (edge - p0.x) / dx;
            if t > 0.0 && t < 1.0 {
                cuts[len] = t;
                len += 1;
            }
        }
    }
    cuts[..len].sort_by(f32::total_cmp);
    let at = |t: f32| point((p0.x + dx * t).clamp(lo, hi), p0.y + (p1.y - p0.y) * t);
    for pair in cuts[..len].windows(2) {
        out.push((at(pair[0]), at(pair[1])));
    }
}
