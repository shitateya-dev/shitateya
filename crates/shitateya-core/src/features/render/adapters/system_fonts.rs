//! Text layout and glyph rasterization backed by installed system fonts (`fontdb` + `ab_glyph`).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use ab_glyph::{Font, FontVec, GlyphId, OutlineCurve};
use ab_glyph_rasterizer::{point, Point, Rasterizer};
use fontdb::{Database, Family, Query, Stretch, Style, Weight, ID};

use crate::features::render::application::ports::TextRasterizerPort;
use crate::features::render::domain::{
    plan_text_lines, split_text_lines, RenderError, TextCoverageMask, TextRenderSpec,
    VectorPlacement,
};

/// Colon-separated font directories that replace system font discovery when set.
const FONT_DIRS_ENV: &str = "SHITATEYA_FONT_DIRS";

/// Japanese-capable gothic (sans-serif) families, most preferred first.
const SANS_FAMILIES: &[&str] = &[
    "Noto Sans CJK JP",
    "Noto Sans JP",
    "Source Han Sans JP",
    "IPAexGothic",
    "IPAGothic",
    "TakaoGothic",
    "VL Gothic",
    "Hiragino Sans",
    "Hiragino Kaku Gothic ProN",
    "Yu Gothic",
    "Meiryo",
    "DejaVu Sans",
    "Liberation Sans",
    "Noto Sans",
];

/// Japanese-capable mincho (serif) families, most preferred first.
const SERIF_FAMILIES: &[&str] = &[
    "Noto Serif CJK JP",
    "Noto Serif JP",
    "Source Han Serif JP",
    "IPAexMincho",
    "IPAMincho",
    "TakaoMincho",
    "Hiragino Mincho ProN",
    "Yu Mincho",
    "DejaVu Serif",
    "Liberation Serif",
    "Noto Serif",
];

const MONO_FAMILIES: &[&str] = &[
    "Noto Sans Mono CJK JP",
    "DejaVu Sans Mono",
    "Liberation Mono",
    "Noto Sans Mono",
];

/// Trailing style words accepted in a family name ("Noto Sans CJK JP Bold") and their weights.
const WEIGHT_SUFFIXES: &[(&str, u16)] = &[
    ("thin", 100),
    ("extralight", 200),
    ("ultralight", 200),
    ("light", 300),
    ("demilight", 350),
    ("semilight", 350),
    ("regular", 400),
    ("normal", 400),
    ("book", 400),
    ("medium", 500),
    ("semibold", 600),
    ("demibold", 600),
    ("bold", 700),
    ("extrabold", 800),
    ("ultrabold", 800),
    ("black", 900),
    ("heavy", 900),
];

/// Resolves fonts from the system (or `SHITATEYA_FONT_DIRS`) and rasterizes laid-out text.
///
/// The font index is built on first use and kept once it holds at least one face, so installing
/// fonts after a failed attempt takes effect without restarting the app.
#[derive(Default)]
pub struct SystemFontTextRasterizer {
    library: Mutex<Option<Arc<FontLibrary>>>,
}

impl TextRasterizerPort for SystemFontTextRasterizer {
    fn rasterize_text(
        &self,
        spec: &TextRenderSpec,
        placement: &VectorPlacement,
    ) -> Result<TextCoverageMask, RenderError> {
        let library = self.library()?;
        let faces = library.resolve_faces(&spec.font_family)?;
        let layout = layout_text(spec, placement, &faces);
        Ok(rasterize_glyphs(&layout, spec, placement, &faces))
    }
}

impl SystemFontTextRasterizer {
    fn library(&self) -> Result<Arc<FontLibrary>, RenderError> {
        let mut slot = self
            .library
            .lock()
            .map_err(|_| RenderError::Backend("Font library lock poisoned".to_string()))?;
        if let Some(library) = slot.as_ref() {
            return Ok(Arc::clone(library));
        }
        let library = Arc::new(FontLibrary::load()?);
        *slot = Some(Arc::clone(&library));
        Ok(library)
    }
}

struct FontLibrary {
    db: Database,
    loaded: Mutex<HashMap<ID, Arc<FontVec>>>,
}

impl FontLibrary {
    fn load() -> Result<Self, RenderError> {
        let mut db = Database::new();
        let override_dirs = std::env::var_os(FONT_DIRS_ENV).map(|raw| {
            std::env::split_paths(&raw)
                .filter(|dir| !dir.as_os_str().is_empty())
                .collect::<Vec<PathBuf>>()
        });
        match &override_dirs {
            Some(dirs) => dirs.iter().for_each(|dir| db.load_fonts_dir(dir)),
            None => db.load_system_fonts(),
        }
        if db.is_empty() {
            let searched = match override_dirs {
                Some(dirs) => format!(
                    "{FONT_DIRS_ENV} で指定された場所（{}）",
                    dirs.iter()
                        .map(|dir| dir.display().to_string())
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
                None => "端末に導入された書体".to_string(),
            };
            return Err(RenderError::Backend(format!(
                "文字を描くための書体が見つかりません（探した場所: {searched}）。\
                 日本語の書体を導入してください（Ubuntu: sudo apt install fonts-noto-cjk）。"
            )));
        }
        Ok(Self {
            db,
            loaded: Mutex::new(HashMap::new()),
        })
    }

    /// Primary face for `family` followed by fallback faces used per character for missing glyphs.
    fn resolve_faces(&self, family: &str) -> Result<Vec<Arc<FontVec>>, RenderError> {
        let requested = family.trim();
        let lowered = requested.to_lowercase();
        let generic = match lowered.as_str() {
            "sans" | "sans-serif" | "sans serif" | "gothic" | "ゴシック" => Some(SANS_FAMILIES),
            "serif" | "mincho" | "明朝" => Some(SERIF_FAMILIES),
            "mono" | "monospace" => Some(MONO_FAMILIES),
            _ => None,
        };
        let serif_like = ["serif", "mincho", "明朝"]
            .iter()
            .any(|word| lowered.contains(word))
            && !lowered.contains("sans");
        let style_chain = if serif_like {
            SERIF_FAMILIES
        } else {
            SANS_FAMILIES
        };

        let mut ids: Vec<ID> = Vec::new();
        if generic.is_none() {
            ids.extend(self.find_family(requested));
        }
        for name in generic
            .unwrap_or(&[])
            .iter()
            .chain(style_chain)
            .chain(SANS_FAMILIES)
        {
            ids.extend(self.query_family(name, 400));
        }
        if ids.is_empty() {
            ids.extend(self.db.faces().next().map(|face| face.id));
        }
        let mut seen = Vec::new();
        ids.retain(|id| {
            let fresh = !seen.contains(id);
            seen.push(*id);
            fresh
        });
        ids.into_iter().map(|id| self.font(id)).collect()
    }

    /// Finds `name` as a family, or as a family plus a trailing weight word such as "Bold".
    fn find_family(&self, name: &str) -> Option<ID> {
        if let Some(id) = self.query_family(name, 400) {
            return Some(id);
        }
        let (stem, last) = name.rsplit_once(' ')?;
        let compact = last.to_lowercase().replace('-', "");
        let weight = WEIGHT_SUFFIXES
            .iter()
            .find(|(word, _)| *word == compact)
            .map(|(_, weight)| *weight)?;
        self.query_family(stem.trim(), weight)
    }

    fn query_family(&self, name: &str, weight: u16) -> Option<ID> {
        let canonical = self.db.faces().find_map(|face| {
            face.families
                .iter()
                .find(|(family, _)| family.eq_ignore_ascii_case(name))
                .map(|(family, _)| family.clone())
        })?;
        self.db.query(&Query {
            families: &[Family::Name(&canonical)],
            weight: Weight(weight),
            stretch: Stretch::Normal,
            style: Style::Normal,
        })
    }

    fn font(&self, id: ID) -> Result<Arc<FontVec>, RenderError> {
        let mut loaded = self
            .loaded
            .lock()
            .map_err(|_| RenderError::Backend("Font cache lock poisoned".to_string()))?;
        if let Some(font) = loaded.get(&id) {
            return Ok(Arc::clone(font));
        }
        let font = self
            .db
            .with_face_data(id, |data, index| {
                FontVec::try_from_vec_and_index(data.to_vec(), index)
            })
            .ok_or_else(|| RenderError::Backend("Font file could not be read".to_string()))?
            .map_err(|err| RenderError::Backend(format!("Font file could not be parsed: {err}")))?;
        let font = Arc::new(font);
        loaded.insert(id, Arc::clone(&font));
        Ok(font)
    }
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

fn bezier_point(control: &[Point], t: f32) -> Point {
    let mut points = control.to_vec();
    while points.len() > 1 {
        points = points
            .windows(2)
            .map(|pair| {
                point(
                    pair[0].x + (pair[1].x - pair[0].x) * t,
                    pair[0].y + (pair[1].y - pair[0].y) * t,
                )
            })
            .collect();
    }
    points[0]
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
    let mut cuts = vec![0.0_f32, 1.0];
    let dx = p1.x - p0.x;
    if dx.abs() > f32::EPSILON {
        for edge in [lo, hi] {
            let t = (edge - p0.x) / dx;
            if t > 0.0 && t < 1.0 {
                cuts.push(t);
            }
        }
    }
    cuts.sort_by(f32::total_cmp);
    let at = |t: f32| point((p0.x + dx * t).clamp(lo, hi), p0.y + (p1.y - p0.y) * t);
    for pair in cuts.windows(2) {
        out.push((at(pair[0]), at(pair[1])));
    }
}
