//! Pure SVG validation, security sanitization, intrinsic dimension probing, and
//! resolution-independent rasterization backed by the bundled `usvg` / `resvg` / `tiny-skia`.
//!
//! Security model (defense in depth):
//! - Rejects oversized inputs (`> 4 MiB`), `.svgz` gzip streams, NUL bytes, invalid UTF-8,
//!   malformed XML, processing instructions other than a leading UTF-8 `<?xml ...?>`, and
//!   all `<!DOCTYPE>` / `<!ENTITY>` / DTD declarations (preventing XXE & Billion Laughs).
//! - Rejects active/external elements (`<script>`, `<foreignObject>`, `<image>`, `<feImage>`,
//!   embedded HTML/media elements), `on*` event attributes, `xml:base`, animation targeting of
//!   URI/event/`style` attributes, custom XML entity references, CSS `@import`/`@charset`/
//!   `expression()`/non-fragment `url()`, and all non-fragment URI attributes including
//!   `data:` URIs (bundled `resvg` disables `raster-images`, so rejecting `<image>` / `data:`
//!   also prevents silent disappearance of embedded bitmaps).
//! - Bounds XML nesting depth (`<= 64`), total element count (`<= 16_384`), `<use>` count,
//!   reference cycles, nesting depth (`<= 8`), and expanded instance count (`<= 1024`).
//! - Configures `usvg::Resolvers` so BOTH `resolve_string` and `resolve_data` unconditionally
//!   return `None`, eliminating any filesystem read or recursive sub-SVG load.
//! - Wraps `usvg::Tree::from_str` and `resvg::render` in `panic::catch_unwind`.

use std::collections::{HashMap, HashSet};
use std::panic::{self, AssertUnwindSafe};
use std::path::Path;

use resvg::tiny_skia::{Pixmap, Transform};
use resvg::usvg;

use crate::features::render::domain::transform::LayerTransformSpec;
use crate::features::render::domain::{DecodedLayerImage, RenderError};

/// Maximum accepted raw SVG byte length (`4 MiB`).
pub const MAX_SVG_BYTES: usize = 4 * 1024 * 1024;
/// Maximum allowed intrinsic or target SVG edge length in pixels.
pub const MAX_SVG_DIMENSION_PX: u32 = 16_384;
/// Maximum allowed SVG pixel area (`64M` pixels = `256 MiB` RGBA8).
pub const MAX_SVG_PIXELS: u64 = 64 * 1024 * 1024;
/// Maximum allowed XML element nesting depth.
pub const MAX_SVG_XML_DEPTH: u32 = 64;
/// Maximum allowed total element count in one SVG document.
pub const MAX_SVG_ELEMENTS: usize = 16_384;
/// Maximum allowed `<use>` element count in one SVG document.
pub const MAX_SVG_USE_ELEMENTS: usize = 128;
/// Maximum allowed recursive `<use>` reference depth.
pub const MAX_SVG_USE_DEPTH: usize = 8;
/// Maximum allowed expanded `<use>` instance count (stops DTD-free billion laughs).
pub const MAX_SVG_USE_EXPANSIONS: usize = 1_024;

const DPI: f64 = 96.0;

const FORBIDDEN_ELEMENTS: &[&str] = &[
    "script",
    "foreignobject",
    "image",
    "feimage",
    "iframe",
    "object",
    "embed",
    "applet",
    "link",
    "meta",
    "audio",
    "video",
    "source",
    "track",
];

const URI_ATTRS: &[&str] = &["href", "src", "action", "formaction", "poster", "data"];

const ANIMATION_ELEMENTS: &[&str] = &["set", "animate", "animatetransform", "animatemotion"];

/// Returns `true` when `path` carries an `.svg` extension (ASCII case-insensitive).
pub fn is_svg_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("svg"))
}

/// Returns `true` when `bytes` start with the gzip magic header (`.svgz`).
pub fn is_svgz_bytes(bytes: &[u8]) -> bool {
    bytes.len() >= 2 && bytes[0] == 0x1f && bytes[1] == 0x8b
}

/// Returns `true` when `bytes` begin with an SVG/XML markup prolog (ignoring UTF-8 BOM,
/// leading ASCII whitespace, XML comments, and `<?xml ...?>` declaration).
///
/// Designed to detect `.svg` payloads disguised with a raster extension without false
/// positives on binary image headers (`PNG`, `JPEG`, `WebP`, `AVIF`, `GIF`, `BMP`, `TIFF`).
pub fn looks_like_svg_bytes(bytes: &[u8]) -> bool {
    let slice = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
    let mut i = 0usize;
    loop {
        while i < slice.len() && slice[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= slice.len() || slice[i] != b'<' {
            return false;
        }
        let rest = &slice[i..];
        if rest.starts_with(b"<!--") {
            let Some(end) = find_bytes(&rest[4..], b"-->") else {
                return false;
            };
            i += 4 + end + 3;
            continue;
        }
        if starts_with_ignore_ascii_case(rest, b"<?xml") {
            let after = rest.get(5).copied().unwrap_or(b' ');
            if after == b'-' {
                // `<?xml-stylesheet ...?>` is clearly an XML/SVG prolog.
                return starts_with_ignore_ascii_case(rest, b"<?xml-stylesheet");
            }
            if after.is_ascii_whitespace() || after == b'?' {
                let Some(end) = find_bytes(&rest[5..], b"?>") else {
                    return false;
                };
                i += 5 + end + 2;
                continue;
            }
            return false;
        }
        if starts_with_ignore_ascii_case(rest, b"<!doctype") {
            let after = rest.get(9).copied().unwrap_or(0);
            if after.is_ascii_whitespace() {
                let tail = trim_ascii_start(&rest[9..]);
                return starts_with_ignore_ascii_case(tail, b"svg");
            }
            return false;
        }
        if starts_with_ignore_ascii_case(rest, b"<svg") {
            let after = rest.get(4).copied().unwrap_or(0);
            return after.is_ascii_whitespace() || matches!(after, b'>' | b'/' | b':');
        }
        // Namespaced root such as `<s:svg`.
        if let Some(tag_end) = rest[1..]
            .iter()
            .position(|&b| b.is_ascii_whitespace() || matches!(b, b'>' | b'/'))
        {
            let name = &rest[1..1 + tag_end];
            if let Some(colon) = name.iter().position(|&b| b == b':') {
                return name[colon + 1..].eq_ignore_ascii_case(b"svg");
            }
        }
        return false;
    }
}

/// Computes a deterministic 128-bit content hash (double FNV-1a + length mix) for SVG caching.
pub fn compute_svg_content_hash(svg_bytes: &[u8]) -> [u64; 2] {
    let mut h1: u64 = 0xcbf2_9ce4_8422_2325;
    let mut h2: u64 = 0x8422_2325_cbf2_9ce4 ^ (svg_bytes.len() as u64).rotate_left(17);
    for &b in svg_bytes {
        h1 ^= u64::from(b);
        h1 = h1.wrapping_mul(0x0000_0100_0000_01b3);
        h2 ^= u64::from(b).wrapping_add(0x9e);
        h2 = h2.wrapping_mul(0x517c_c1b7_2722_0a95);
    }
    h1 ^= svg_bytes.len() as u64;
    h1 = h1.wrapping_mul(0xff51_afd7_ed55_8ccd);
    h2 ^= h1.rotate_left(31);
    h2 = h2.wrapping_mul(0xc4ce_b9fe_1a85_ec53);
    [h1, h2]
}

/// Validates and sanitizes raw SVG bytes, returning the BOM-stripped UTF-8 SVG document slice.
pub fn validate_and_sanitize_svg(svg_bytes: &[u8]) -> Result<&str, RenderError> {
    if svg_bytes.is_empty() {
        return Err(svg_err("SVG ファイルが空です"));
    }
    if is_svgz_bytes(svg_bytes) {
        return Err(svg_err(
            "圧縮形式の SVGZ（gzip）は非対応です。非圧縮の .svg ファイルを使用してください",
        ));
    }
    if svg_bytes.len() > MAX_SVG_BYTES {
        return Err(svg_err(format!(
            "SVG データサイズ（{} バイト）が上限（{MAX_SVG_BYTES} バイト / 4 MiB）を超えています",
            svg_bytes.len()
        )));
    }
    if svg_bytes.contains(&0u8) {
        return Err(svg_err("SVG データに不正な NUL バイトが含まれています"));
    }
    let raw_text = std::str::from_utf8(svg_bytes)
        .map_err(|err| svg_err(format!("SVG ファイルが正しい UTF-8 ではありません: {err}")))?;
    let text = raw_text.strip_prefix('\u{feff}').unwrap_or(raw_text);
    if text.trim().is_empty() {
        return Err(svg_err("SVG ファイルの内容が空です"));
    }

    scan_and_validate_xml(text)?;
    Ok(text)
}

/// Parses validated SVG bytes into a `usvg::Tree` with external image and data URL resolvers
/// unconditionally disabled and XML nesting capped.
pub fn parse_svg_tree(svg_bytes: &[u8]) -> Result<usvg::Tree, RenderError> {
    let sanitized = validate_and_sanitize_svg(svg_bytes)?;
    let opts = usvg::Options {
        resources_dir: None,
        max_depth: MAX_SVG_XML_DEPTH,
        ..usvg::Options::default()
    };
    let resolvers = strict_svg_resolvers();
    let tree = panic::catch_unwind(AssertUnwindSafe(|| {
        usvg::Tree::from_str(sanitized, &opts, &resolvers)
    }))
    .map_err(|_| svg_err("SVG の解析中に予期しない内部エラーが発生しました"))?
    .map_err(|err| svg_err(format!("SVG を解析できませんでした: {err}")))?;

    let size = tree.size();
    validate_float_dimensions(size.width() as f64, size.height() as f64, "SVG 固有サイズ")?;
    Ok(tree)
}

/// Returns the hardened `usvg::Resolvers` that unconditionally reject all external strings
/// and all `data:` URLs (preventing filesystem access, recursive sub-SVGs, and silent drops).
pub fn strict_svg_resolvers<'a>() -> usvg::Resolvers<'a> {
    usvg::Resolvers {
        image_href: usvg::ImageHrefResolver {
            resolve_data: Box::new(|_, _, _, _| None),
            resolve_string: Box::new(|_, _, _| None),
        },
        ..usvg::Resolvers::default()
    }
}

/// Probes `(intrinsic_width, intrinsic_height, has_alpha)` for an SVG byte payload.
///
/// Alpha presence is detected by rasterizing the intrinsic image (capped to a modest probe
/// resolution when huge so probing stays fast and bounded).
pub fn probe_svg_bytes(svg_bytes: &[u8]) -> Result<(u32, u32, bool), RenderError> {
    let tree = parse_svg_tree(svg_bytes)?;
    let intrinsic_w = rounded_svg_dim(tree.size().width())?;
    let intrinsic_h = rounded_svg_dim(tree.size().height())?;
    validate_target_dimensions(intrinsic_w, intrinsic_h)?;

    let probe_max = 512u32;
    let (probe_w, probe_h) =
        fit_dimensions_preserve_aspect(intrinsic_w, intrinsic_h, probe_max, probe_max);
    let rendered = render_tree_scaled(&tree, probe_w, probe_h)?;
    let has_alpha = rendered
        .rgba8
        .as_chunks::<4>()
        .0
        .iter()
        .any(|px| px[3] < 255);
    Ok((intrinsic_w, intrinsic_h, has_alpha))
}

/// Rasterizes validated SVG bytes once at their intrinsic dimensions (no redundant probe render).
pub fn rasterize_svg_intrinsic_rgba(svg_bytes: &[u8]) -> Result<DecodedLayerImage, RenderError> {
    let tree = parse_svg_tree(svg_bytes)?;
    let intrinsic_w = rounded_svg_dim(tree.size().width())?;
    let intrinsic_h = rounded_svg_dim(tree.size().height())?;
    validate_target_dimensions(intrinsic_w, intrinsic_h)?;
    render_tree_scaled(&tree, intrinsic_w, intrinsic_h)
}

/// Rasterizes validated SVG bytes into a straight-alpha sRGB RGBA8 buffer of exact size
/// `target_w x target_h`, preserving transparency and anti-aliasing directly from vector paths.
pub fn rasterize_svg_rgba(
    svg_bytes: &[u8],
    target_w: u32,
    target_h: u32,
) -> Result<DecodedLayerImage, RenderError> {
    validate_target_dimensions(target_w, target_h)?;
    let tree = parse_svg_tree(svg_bytes)?;
    render_tree_scaled(&tree, target_w, target_h)
}

/// Rasterizes validated SVG bytes preserving aspect ratio to fit within `max_w x max_h`
/// (upscaling small SVGs crisply from vector geometry for sharp thumbnails).
pub fn rasterize_svg_fit_rgba(
    svg_bytes: &[u8],
    max_w: u32,
    max_h: u32,
) -> Result<DecodedLayerImage, RenderError> {
    validate_target_dimensions(max_w, max_h)?;
    let tree = parse_svg_tree(svg_bytes)?;
    let intrinsic_w = rounded_svg_dim(tree.size().width())?;
    let intrinsic_h = rounded_svg_dim(tree.size().height())?;
    let (target_w, target_h) =
        fit_dimensions_preserve_aspect(intrinsic_w, intrinsic_h, max_w, max_h);
    render_tree_scaled(&tree, target_w, target_h)
}

/// Rasterizes validated SVG bytes directly into a `canvas_width x canvas_height` buffer through
/// `transform` (matching `LayerTransformSpec` semantics with zero intermediate bilinear scaling).
///
/// Returns `(decoded_canvas_layer, intrinsic_width, intrinsic_height)`.
pub fn rasterize_svg_placement_rgba(
    svg_bytes: &[u8],
    canvas_width: u32,
    canvas_height: u32,
    transform: &LayerTransformSpec,
) -> Result<(DecodedLayerImage, u32, u32), RenderError> {
    validate_target_dimensions(canvas_width, canvas_height)?;
    transform.validate()?;
    let tree = parse_svg_tree(svg_bytes)?;
    rasterize_svg_tree_placement(&tree, canvas_width, canvas_height, transform)
}

/// Rasterizes an already-parsed `usvg::Tree` directly into a `canvas_width x canvas_height`
/// straight-alpha sRGB RGBA8 buffer using `transform`.
pub fn rasterize_svg_tree_placement(
    tree: &usvg::Tree,
    canvas_width: u32,
    canvas_height: u32,
    transform: &LayerTransformSpec,
) -> Result<(DecodedLayerImage, u32, u32), RenderError> {
    validate_target_dimensions(canvas_width, canvas_height)?;
    transform.validate()?;

    let src_w = tree.size().width();
    let src_h = tree.size().height();
    let intrinsic_w = rounded_svg_dim(src_w)?;
    let intrinsic_h = rounded_svg_dim(src_h)?;

    let sx = transform.scale_x * if transform.flip_x { -1.0 } else { 1.0 };
    let sy = transform.scale_y * if transform.flip_y { -1.0 } else { 1.0 };
    let (sin_t, cos_t) = transform
        .rotation_deg
        .rem_euclid(360.0)
        .to_radians()
        .sin_cos();

    // Match `LayerTransformSpec::inverse_map_point`:
    //   forward: center-origin -> flip -> scale -> clockwise rotate -> canvas center + offset.
    // Using exact `f64` math before narrowing avoids drift at large offsets/rotations.
    let a = cos_t * sx;
    let b = sin_t * sx;
    let c = -sin_t * sy;
    let d = cos_t * sy;
    let src_cx = f64::from(src_w) * 0.5;
    let src_cy = f64::from(src_h) * 0.5;
    let dst_cx = f64::from(canvas_width) * 0.5 + transform.offset_x;
    let dst_cy = f64::from(canvas_height) * 0.5 + transform.offset_y;
    let tx = dst_cx - (a * src_cx + c * src_cy);
    let ty = dst_cy - (b * src_cx + d * src_cy);

    let affine = Transform::from_row(a as f32, b as f32, c as f32, d as f32, tx as f32, ty as f32);
    if !affine.is_finite() {
        return Err(svg_err("SVG の配置変換行列が有限値になりません"));
    }

    let image = render_tree_with_transform(tree, canvas_width, canvas_height, affine)?;
    Ok((image, intrinsic_w, intrinsic_h))
}

fn render_tree_scaled(
    tree: &usvg::Tree,
    target_w: u32,
    target_h: u32,
) -> Result<DecodedLayerImage, RenderError> {
    let sx = target_w as f32 / tree.size().width();
    let sy = target_h as f32 / tree.size().height();
    let transform = Transform::from_scale(sx, sy);
    if !transform.is_finite() {
        return Err(svg_err("SVG の拡大縮小倍率が有限値になりません"));
    }
    render_tree_with_transform(tree, target_w, target_h, transform)
}

fn render_tree_with_transform(
    tree: &usvg::Tree,
    target_w: u32,
    target_h: u32,
    transform: Transform,
) -> Result<DecodedLayerImage, RenderError> {
    validate_target_dimensions(target_w, target_h)?;
    let mut pixmap = Pixmap::new(target_w, target_h).ok_or_else(|| {
        svg_err(format!(
            "SVG 描画バッファ（{target_w}x{target_h}）を確保できませんでした"
        ))
    })?;

    panic::catch_unwind(AssertUnwindSafe(|| {
        resvg::render(tree, transform, &mut pixmap.as_mut());
    }))
    .map_err(|_| svg_err("SVG の描画中に予期しない内部エラーが発生しました"))?;

    let mut rgba8 = Vec::with_capacity(pixmap.data().len());
    for px in pixmap.pixels() {
        let straight = px.demultiply();
        rgba8.extend_from_slice(&[
            straight.red(),
            straight.green(),
            straight.blue(),
            straight.alpha(),
        ]);
    }
    Ok(DecodedLayerImage {
        width: target_w,
        height: target_h,
        rgba8,
    })
}

fn validate_target_dimensions(width: u32, height: u32) -> Result<(), RenderError> {
    if width == 0 || height == 0 || width > MAX_SVG_DIMENSION_PX || height > MAX_SVG_DIMENSION_PX {
        return Err(svg_err(format!(
            "SVG 描画サイズ（{width}x{height}）は 1..={MAX_SVG_DIMENSION_PX} の範囲で指定してください"
        )));
    }
    let pixels = u64::from(width)
        .checked_mul(u64::from(height))
        .ok_or_else(|| {
            svg_err(format!(
                "SVG 画素数がオーバーフローしました（{width}x{height}）"
            ))
        })?;
    if pixels > MAX_SVG_PIXELS {
        return Err(svg_err(format!(
            "SVG 画素数（{width}x{height} = {pixels} px）が上限（{MAX_SVG_PIXELS} px）を超えています"
        )));
    }
    Ok(())
}

fn validate_float_dimensions(w: f64, h: f64, label: &str) -> Result<(), RenderError> {
    if !w.is_finite() || !h.is_finite() || w <= 0.0 || h <= 0.0 {
        return Err(svg_err(format!(
            "{label}（{w}x{h}）は正の有限値である必要があります"
        )));
    }
    let max_f = f64::from(MAX_SVG_DIMENSION_PX);
    if w > max_f || h > max_f {
        return Err(svg_err(format!(
            "{label}（{w:.1}x{h:.1}）が上限（{MAX_SVG_DIMENSION_PX} px）を超えています"
        )));
    }
    let cw = w.ceil().max(1.0) as u64;
    let ch = h.ceil().max(1.0) as u64;
    let pixels = cw
        .checked_mul(ch)
        .ok_or_else(|| svg_err(format!("{label}の画素数がオーバーフローしました")))?;
    if pixels > MAX_SVG_PIXELS {
        return Err(svg_err(format!(
            "{label}の画素数（{cw}x{ch} = {pixels} px）が上限（{MAX_SVG_PIXELS} px）を超えています"
        )));
    }
    Ok(())
}

fn rounded_svg_dim(value: f32) -> Result<u32, RenderError> {
    if !value.is_finite() || value <= 0.0 {
        return Err(svg_err(format!("SVG の固有寸法が不正です（{value}）")));
    }
    let rounded_f = value.round().max(1.0);
    if !rounded_f.is_finite() || rounded_f > f32::from(MAX_SVG_DIMENSION_PX as u16) {
        return Err(svg_err(format!(
            "SVG の固有寸法（{value:.1}）は 1..={MAX_SVG_DIMENSION_PX} の範囲である必要があります"
        )));
    }
    Ok(rounded_f as u32)
}

fn fit_dimensions_preserve_aspect(src_w: u32, src_h: u32, max_w: u32, max_h: u32) -> (u32, u32) {
    let sx = f64::from(max_w) / f64::from(src_w.max(1));
    let sy = f64::from(max_h) / f64::from(src_h.max(1));
    let scale = sx.min(sy);
    let w = (f64::from(src_w) * scale)
        .round()
        .clamp(1.0, f64::from(max_w)) as u32;
    let h = (f64::from(src_h) * scale)
        .round()
        .clamp(1.0, f64::from(max_h)) as u32;
    (w, h)
}

fn svg_err(message: impl Into<String>) -> RenderError {
    RenderError::InvalidRequest(message.into())
}

fn local_name_lower(qname: &str) -> String {
    qname
        .rsplit_once(':')
        .map_or(qname, |(_, local)| local)
        .to_ascii_lowercase()
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn trim_ascii_start(bytes: &[u8]) -> &[u8] {
    let idx = bytes
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .unwrap_or(bytes.len());
    &bytes[idx..]
}

fn starts_with_ignore_ascii_case(haystack: &[u8], prefix: &[u8]) -> bool {
    haystack.len() >= prefix.len() && haystack[..prefix.len()].eq_ignore_ascii_case(prefix)
}

#[derive(Clone)]
enum RefEdge {
    Use(String),
    Contains(String),
}

#[derive(Default)]
struct UseGraph {
    id_stack: Vec<String>,
    /// Map from element `id` -> outgoing `<use>` edges (depth +1) and containment edges (depth +0).
    edges: HashMap<String, Vec<RefEdge>>,
    root_refs: Vec<String>,
    use_count: usize,
}

impl UseGraph {
    fn record_element_id(&mut self, child_id: &str) {
        if let Some(parent_id) = self.id_stack.last() {
            self.edges
                .entry(parent_id.clone())
                .or_default()
                .push(RefEdge::Contains(child_id.to_string()));
        }
    }

    fn record_use(&mut self, self_id: Option<&str>, target_id: String) -> Result<(), RenderError> {
        self.use_count += 1;
        if self.use_count > MAX_SVG_USE_ELEMENTS {
            return Err(svg_err(format!(
                "SVG の <use> 要素数が上限（{MAX_SVG_USE_ELEMENTS}）を超えています"
            )));
        }
        if let Some(sid) = self_id {
            if sid == target_id {
                return Err(svg_err(format!(
                    "SVG の <use> 参照に自己循環が検出されました（#{sid}）"
                )));
            }
            self.edges
                .entry(sid.to_string())
                .or_default()
                .push(RefEdge::Use(target_id));
            return Ok(());
        }
        if let Some(parent_id) = self.id_stack.last() {
            self.edges
                .entry(parent_id.clone())
                .or_default()
                .push(RefEdge::Use(target_id));
        } else {
            self.root_refs.push(target_id);
        }
        Ok(())
    }

    fn validate_expansions(&self) -> Result<(), RenderError> {
        if self.use_count == 0 {
            return Ok(());
        }
        // Memo maps node `id` -> `(expanded_cost, max_use_depth_in_subtree)`.
        let mut memo: HashMap<&str, (usize, usize)> = HashMap::new();
        let mut visiting: HashSet<&str> = HashSet::new();
        let mut total = 0usize;

        for target in &self.root_refs {
            let (cost, sub_depth) =
                self.compute_cost_and_depth(target, 1, &mut visiting, &mut memo)?;
            if 1 + sub_depth > MAX_SVG_USE_DEPTH {
                return Err(svg_err(format!(
                    "SVG の <use> ネスト深さが上限（{MAX_SVG_USE_DEPTH}）を超えています"
                )));
            }
            total = total.saturating_add(cost);
            if total > MAX_SVG_USE_EXPANSIONS {
                return Err(svg_err(format!(
                    "SVG の <use> 展開回数が上限（{MAX_SVG_USE_EXPANSIONS}）を超えています"
                )));
            }
        }
        // Also validate detached `<defs>` subgraphs that might cycle or exceed depth/expansion.
        for key in self.edges.keys() {
            let (cost, sub_depth) =
                self.compute_cost_and_depth(key, 0, &mut visiting, &mut memo)?;
            if sub_depth > MAX_SVG_USE_DEPTH {
                return Err(svg_err(format!(
                    "SVG の <use> ネスト深さが上限（{MAX_SVG_USE_DEPTH}）を超えています"
                )));
            }
            if cost > MAX_SVG_USE_EXPANSIONS {
                return Err(svg_err(format!(
                    "SVG の <use> 展開回数が上限（{MAX_SVG_USE_EXPANSIONS}）を超えています"
                )));
            }
        }
        Ok(())
    }

    fn compute_cost_and_depth<'a>(
        &'a self,
        id: &'a str,
        depth: usize,
        visiting: &mut HashSet<&'a str>,
        memo: &mut HashMap<&'a str, (usize, usize)>,
    ) -> Result<(usize, usize), RenderError> {
        if depth > MAX_SVG_USE_DEPTH {
            return Err(svg_err(format!(
                "SVG の <use> ネスト深さが上限（{MAX_SVG_USE_DEPTH}）を超えています"
            )));
        }
        if visiting.contains(id) {
            return Err(svg_err(format!(
                "SVG の <use> 参照に循環が検出されました（#{id}）"
            )));
        }
        if let Some(&(cached_cost, cached_depth)) = memo.get(id) {
            if depth.saturating_add(cached_depth) > MAX_SVG_USE_DEPTH {
                return Err(svg_err(format!(
                    "SVG の <use> ネスト深さが上限（{MAX_SVG_USE_DEPTH}）を超えています"
                )));
            }
            return Ok((cached_cost, cached_depth));
        }
        let mut total = 1usize;
        let mut max_sub_depth = 0usize;
        if let Some(edges) = self.edges.get(id) {
            visiting.insert(id);
            for edge in edges {
                let (next_id, hop) = match edge {
                    RefEdge::Use(t) => (t.as_str(), 1usize),
                    RefEdge::Contains(t) => (t.as_str(), 0usize),
                };
                let (child_cost, child_sub_depth) =
                    self.compute_cost_and_depth(next_id, depth + hop, visiting, memo)?;
                total = total.saturating_add(child_cost);
                max_sub_depth = max_sub_depth.max(hop.saturating_add(child_sub_depth));
                if total > MAX_SVG_USE_EXPANSIONS {
                    return Err(svg_err(format!(
                        "SVG の <use> 展開回数が上限（{MAX_SVG_USE_EXPANSIONS}）を超えています"
                    )));
                }
            }
            visiting.remove(id);
        }
        memo.insert(id, (total, max_sub_depth));
        Ok((total, max_sub_depth))
    }
}

struct OpenElem {
    name: String,
    id: Option<String>,
}

fn scan_and_validate_xml(text: &str) -> Result<(), RenderError> {
    let bytes = text.as_bytes();
    let mut pos = 0usize;
    let mut stack: Vec<OpenElem> = Vec::new();
    let mut element_count = 0usize;
    let mut root_seen = false;
    let mut style_depth = 0usize;
    let mut style_buf = String::new();
    let mut use_graph = UseGraph::default();
    let mut root_width: Option<String> = None;
    let mut root_height: Option<String> = None;
    let mut root_view_box: Option<String> = None;
    let mut seen_any_markup = false;

    while pos < bytes.len() {
        let Some(rel_lt) = bytes[pos..].iter().position(|&b| b == b'<') else {
            let tail = &text[pos..];
            let decoded_tail = decode_and_verify_xml_value(tail, "テキスト")?;
            if style_depth > 0 {
                style_buf.push_str(&decoded_tail);
            } else if root_seen && stack.is_empty() && !tail.trim().is_empty() {
                return Err(svg_err("SVG ルート要素の後ろに不正なテキストがあります"));
            } else if !root_seen && !tail.trim().is_empty() {
                return Err(svg_err("SVG ルート要素の前に不正なテキストがあります"));
            }
            break;
        };

        let chunk = &text[pos..pos + rel_lt];
        if !chunk.is_empty() {
            let decoded_chunk = decode_and_verify_xml_value(chunk, "テキスト")?;
            if style_depth > 0 {
                style_buf.push_str(&decoded_chunk);
            } else if stack.is_empty() && !chunk.trim().is_empty() {
                return Err(svg_err("SVG ルート要素の外側に不正なテキストがあります"));
            }
        }
        pos += rel_lt;

        if bytes[pos..].starts_with(b"<!--") {
            let Some(end) = find_bytes(&bytes[pos + 4..], b"-->") else {
                return Err(svg_err("SVG 内の XML コメントが閉じられていません"));
            };
            if find_bytes(&bytes[pos + 4..pos + 4 + end], b"--").is_some() {
                return Err(svg_err("SVG 内の XML コメント構文が不正です"));
            }
            pos += 4 + end + 3;
            continue;
        }

        if bytes[pos..].starts_with(b"<![CDATA[") {
            let Some(end) = find_bytes(&bytes[pos + 9..], b"]]>") else {
                return Err(svg_err("SVG 内の CDATA セクションが閉じられていません"));
            };
            let cdata = &text[pos + 9..pos + 9 + end];
            if style_depth > 0 {
                style_buf.push_str(cdata);
            }
            pos += 9 + end + 3;
            continue;
        }

        if bytes[pos..].starts_with(b"<!") {
            return Err(svg_err(
                "セキュリティ上の理由により、DTD・ENTITY 等の XML 宣言（<!...）を含む SVG は読み込めません",
            ));
        }

        if bytes[pos..].starts_with(b"<?") {
            let Some(end) = find_bytes(&bytes[pos + 2..], b"?>") else {
                return Err(svg_err("SVG 内の XML 処理命令が閉じられていません"));
            };
            let pi = &text[pos + 2..pos + 2 + end];
            validate_processing_instruction(pi, seen_any_markup)?;
            seen_any_markup = true;
            pos += 2 + end + 2;
            continue;
        }

        if bytes[pos..].starts_with(b"</") {
            let (end_name, next_pos) = parse_closing_tag(text, pos + 2)?;
            let Some(open) = stack.pop() else {
                return Err(svg_err(format!("余分な終了タグ </{end_name}> があります")));
            };
            if open.name != end_name {
                return Err(svg_err(format!(
                    "SVG のタグが一致しません（<{}> に対して </{end_name}>）",
                    open.name
                )));
            }
            if local_name_lower(&open.name) == "style" {
                style_depth = style_depth.saturating_sub(1);
                if style_depth == 0 {
                    validate_css_payload(&style_buf, "<style>")?;
                    style_buf.clear();
                }
            }
            if open.id.is_some() {
                use_graph.id_stack.pop();
            }
            pos = next_pos;
            continue;
        }

        // Opening or self-closing tag
        let (tag_name, attrs, self_closing, next_pos) = parse_opening_tag(text, pos + 1)?;
        seen_any_markup = true;
        element_count += 1;
        if element_count > MAX_SVG_ELEMENTS {
            return Err(svg_err(format!(
                "SVG の要素数が上限（{MAX_SVG_ELEMENTS}）を超えています"
            )));
        }

        let local = local_name_lower(&tag_name);
        if stack.is_empty() {
            if root_seen {
                return Err(svg_err("SVG に複数のルート要素が含まれています"));
            }
            if local != "svg" {
                return Err(svg_err(format!(
                    "ルート要素が <svg> ではありません（<{tag_name}>）"
                )));
            }
            root_seen = true;
        }

        if FORBIDDEN_ELEMENTS.contains(&local.as_str()) {
            return Err(svg_err(format!(
                "セキュリティまたは互換性上の理由により、<{tag_name}> 要素を含む SVG は読み込めません"
            )));
        }

        let next_depth = (stack.len() + 1) as u32;
        if next_depth > MAX_SVG_XML_DEPTH {
            return Err(svg_err(format!(
                "SVG の XML ネスト深さが上限（{MAX_SVG_XML_DEPTH}）を超えています"
            )));
        }

        let mut elem_id: Option<String> = None;
        let mut use_targets: Vec<String> = Vec::new();
        let is_anim = ANIMATION_ELEMENTS.contains(&local.as_str());
        let is_root_svg = stack.is_empty();

        for (attr_name, raw_value) in &attrs {
            let attr_lower = attr_name.to_ascii_lowercase();
            let attr_local = local_name_lower(attr_name);
            let decoded_value = decode_and_verify_xml_value(raw_value, attr_name)?;

            if attr_lower == "xml:base" {
                return Err(svg_err(
                    "セキュリティ上の理由により、xml:base 属性を含む SVG は読み込めません",
                ));
            }
            if is_event_handler_attr(&attr_local) {
                return Err(svg_err(format!(
                    "セキュリティ上の理由により、イベント属性 {attr_name} を含む SVG は読み込めません"
                )));
            }
            if is_anim && attr_local == "attributename" {
                let target_local = local_name_lower(decoded_value.trim());
                if URI_ATTRS.contains(&target_local.as_str())
                    || is_event_handler_attr(&target_local)
                    || target_local == "style"
                {
                    return Err(svg_err(format!(
                        "セキュリティ上の理由により、{attr_name}=\"{decoded_value}\" を含む SVG は読み込めません"
                    )));
                }
            }
            if URI_ATTRS.contains(&attr_local.as_str()) {
                let fragment = validate_uri_attr(attr_name, &decoded_value)?;
                if local == "use" {
                    use_targets.push(fragment);
                }
            } else if attr_local == "style" {
                validate_css_payload(&decoded_value, "style 属性")?;
            } else {
                // Guard against CSS `url(...)`, comments, escapes, `javascript:`, `vbscript:`, or `data:`.
                validate_non_uri_attr_value(&decoded_value, attr_name)?;
            }

            if attr_local == "id" {
                let trimmed = decoded_value.trim();
                if !trimmed.is_empty() {
                    elem_id = Some(trimmed.to_string());
                }
            }
            if is_root_svg {
                match attr_local.as_str() {
                    "width" => root_width = Some(decoded_value),
                    "height" => root_height = Some(decoded_value),
                    "viewbox" => root_view_box = Some(decoded_value),
                    _ => {}
                }
            }
        }

        if is_root_svg {
            validate_root_svg_dimensions(
                root_width.as_deref(),
                root_height.as_deref(),
                root_view_box.as_deref(),
            )?;
        }
        if let Some(ref id) = elem_id {
            use_graph.record_element_id(id);
        }
        if local == "use" && use_targets.len() > 1 {
            return Err(svg_err(
                "セキュリティ上の理由により、<use> 要素に複数の href 系属性（href と xlink:href の併記等）は指定できません",
            ));
        }
        for target_id in use_targets {
            use_graph.record_use(elem_id.as_deref(), target_id)?;
        }

        if !self_closing {
            if local == "style" {
                style_depth += 1;
            }
            if let Some(ref id) = elem_id {
                use_graph.id_stack.push(id.clone());
            }
            stack.push(OpenElem {
                name: tag_name,
                id: elem_id,
            });
        }
        pos = next_pos;
    }

    if !root_seen {
        return Err(svg_err("<svg> ルート要素が見つかりません"));
    }
    if let Some(unclosed) = stack.last() {
        return Err(svg_err(format!(
            "SVG タグ <{}> が閉じられていません",
            unclosed.name
        )));
    }
    use_graph.validate_expansions()?;
    Ok(())
}

fn validate_processing_instruction(pi: &str, seen_any_markup: bool) -> Result<(), RenderError> {
    if seen_any_markup {
        return Err(svg_err(
            "セキュリティ上の理由により、先頭以外の XML 処理命令を含む SVG は読み込めません",
        ));
    }
    let trimmed = pi.trim();
    let Some(rest) = trimmed.strip_prefix("xml") else {
        return Err(svg_err(
            "セキュリティ上の理由により、<?xml ...?> 以外の処理命令（<?xml-stylesheet?> 等）を含む SVG は読み込めません",
        ));
    };
    if !rest.is_empty() && !rest.starts_with(|c: char| c.is_ascii_whitespace()) {
        return Err(svg_err(
            "セキュリティ上の理由により、<?xml ...?> 以外の処理命令（<?xml-stylesheet?> 等）を含む SVG は読み込めません",
        ));
    }
    let attrs = parse_pi_attrs(rest)?;
    for (k, v) in attrs {
        match k.as_str() {
            "version" => {}
            "encoding" => {
                if !v.trim().eq_ignore_ascii_case("utf-8") {
                    return Err(svg_err(format!(
                        "UTF-8 以外の SVG encoding 宣言（{v}）は非対応です"
                    )));
                }
            }
            "standalone" => {}
            _ => {
                return Err(svg_err(format!(
                    "XML 宣言に許可されていない属性（{k}）があります"
                )));
            }
        }
    }
    Ok(())
}

fn parse_pi_attrs(mut s: &str) -> Result<Vec<(String, String)>, RenderError> {
    let mut attrs = Vec::new();
    while !s.is_empty() {
        s = s.trim_start_matches(|c: char| c.is_ascii_whitespace());
        if s.is_empty() {
            break;
        }
        let name_end = s
            .find(|c: char| c.is_ascii_whitespace() || c == '=')
            .ok_or_else(|| svg_err("XML 宣言の構文が不正です"))?;
        let name = &s[..name_end];
        s = s[name_end..].trim_start_matches(|c: char| c.is_ascii_whitespace());
        let Some(after_eq) = s.strip_prefix('=') else {
            return Err(svg_err("XML 宣言の属性値が不正です"));
        };
        s = after_eq.trim_start_matches(|c: char| c.is_ascii_whitespace());
        let quote = s
            .chars()
            .next()
            .filter(|&c| c == '"' || c == '\'')
            .ok_or_else(|| svg_err("XML 宣言の属性値が引用符で囲まれていません"))?;
        s = &s[1..];
        let val_end = s
            .find(quote)
            .ok_or_else(|| svg_err("XML 宣言の属性値が閉じられていません"))?;
        let val = &s[..val_end];
        attrs.push((name.to_string(), val.to_string()));
        s = &s[val_end + 1..];
    }
    Ok(attrs)
}

fn parse_closing_tag(text: &str, start: usize) -> Result<(String, usize), RenderError> {
    let s = &text[start..];
    let name_end = s
        .find(|c: char| c.is_ascii_whitespace() || c == '>')
        .ok_or_else(|| svg_err("SVG の終了タグが閉じられていません"))?;
    let name = s[..name_end].to_string();
    if name.is_empty() {
        return Err(svg_err("SVG の終了タグ名が空です"));
    }
    let rest = s[name_end..].trim_start_matches(|c: char| c.is_ascii_whitespace());
    let Some(_) = rest.strip_prefix('>') else {
        return Err(svg_err(format!(
            "SVG の終了タグ </{name}> の構文が不正です"
        )));
    };
    let consumed = text.len() - rest.len() + 1;
    Ok((name, consumed))
}

#[allow(clippy::type_complexity)]
fn parse_opening_tag(
    text: &str,
    start: usize,
) -> Result<(String, Vec<(String, String)>, bool, usize), RenderError> {
    let bytes = text.as_bytes();
    let mut pos = start;
    if pos >= bytes.len() || !is_xml_name_start(bytes[pos]) {
        return Err(svg_err("SVG のタグ構文が不正です"));
    }
    let name_start = pos;
    while pos < bytes.len() && is_xml_name_char(bytes[pos]) {
        pos += 1;
    }
    let tag_name = text[name_start..pos].to_string();
    let mut attrs: Vec<(String, String)> = Vec::new();
    let mut seen_attr_names: HashSet<String> = HashSet::new();

    loop {
        while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
            pos += 1;
        }
        if pos >= bytes.len() {
            return Err(svg_err(format!(
                "SVG タグ <{tag_name}> が閉じられていません"
            )));
        }
        if bytes[pos] == b'>' {
            return Ok((tag_name, attrs, false, pos + 1));
        }
        if bytes[pos] == b'/' {
            if pos + 1 < bytes.len() && bytes[pos + 1] == b'>' {
                return Ok((tag_name, attrs, true, pos + 2));
            }
            return Err(svg_err(format!("SVG タグ <{tag_name}> の終端が不正です")));
        }

        if !is_xml_name_start(bytes[pos]) {
            return Err(svg_err(format!("SVG タグ <{tag_name}> の属性名が不正です")));
        }
        let attr_start = pos;
        while pos < bytes.len() && is_xml_name_char(bytes[pos]) {
            pos += 1;
        }
        let attr_name = text[attr_start..pos].to_string();
        let attr_key = attr_name.to_ascii_lowercase();
        if !seen_attr_names.insert(attr_key) {
            return Err(svg_err(format!(
                "SVG タグ <{tag_name}> に重複属性 {attr_name} があります"
            )));
        }

        while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
            pos += 1;
        }
        if pos >= bytes.len() || bytes[pos] != b'=' {
            return Err(svg_err(format!(
                "SVG タグ <{tag_name}> の属性 {attr_name} に '=' がありません"
            )));
        }
        pos += 1;
        while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
            pos += 1;
        }
        if pos >= bytes.len() || (bytes[pos] != b'"' && bytes[pos] != b'\'') {
            return Err(svg_err(format!(
                "SVG タグ <{tag_name}> の属性 {attr_name} の値が引用符で囲まれていません"
            )));
        }
        let quote = bytes[pos];
        pos += 1;
        let val_start = pos;
        while pos < bytes.len() && bytes[pos] != quote {
            if bytes[pos] == b'<' {
                return Err(svg_err(format!(
                    "SVG タグ <{tag_name}> の属性 {attr_name} の値に不正な '<' が含まれています"
                )));
            }
            pos += 1;
        }
        if pos >= bytes.len() {
            return Err(svg_err(format!(
                "SVG タグ <{tag_name}> の属性 {attr_name} の引用符が閉じられていません"
            )));
        }
        let raw_value = text[val_start..pos].to_string();
        pos += 1;
        attrs.push((attr_name, raw_value));
    }
}

fn is_xml_name_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b == b':' || b >= 0x80
}

fn is_xml_name_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':') || b >= 0x80
}

fn is_event_handler_attr(local_lower: &str) -> bool {
    local_lower
        .strip_prefix("on")
        .is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_alphabetic()))
}

/// Decodes XML predefined 5 entities and numeric character references while rejecting
/// any custom/undeclared entity reference (`&xxe;`).
fn decode_and_verify_xml_value(raw: &str, context: &str) -> Result<String, RenderError> {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(amp_idx) = rest.find('&') {
        out.push_str(&rest[..amp_idx]);
        let after_amp = &rest[amp_idx + 1..];
        let Some(semi_idx) = after_amp.find(';') else {
            return Err(svg_err(format!(
                "SVG の {context} に不正な '&' 参照があります"
            )));
        };
        let entity = &after_amp[..semi_idx];
        let decoded = if let Some(hex) = entity
            .strip_prefix("#x")
            .or_else(|| entity.strip_prefix("#X"))
        {
            let code = u32::from_str_radix(hex, 16)
                .map_err(|_| svg_err(format!("SVG の {context} に不正な数値文字参照があります")))?;
            char::from_u32(code)
                .ok_or_else(|| svg_err(format!("SVG の {context} に不正な文字コードがあります")))?
        } else if let Some(dec) = entity.strip_prefix('#') {
            let code = dec
                .parse::<u32>()
                .map_err(|_| svg_err(format!("SVG の {context} に不正な数値文字参照があります")))?;
            char::from_u32(code)
                .ok_or_else(|| svg_err(format!("SVG の {context} に不正な文字コードがあります")))?
        } else {
            match entity {
                "lt" => '<',
                "gt" => '>',
                "amp" => '&',
                "quot" => '"',
                "apos" => '\'',
                other => {
                    return Err(svg_err(format!(
                        "セキュリティ上の理由により、未定義の XML エンティティ参照 &{other}; は拒否されました"
                    )));
                }
            }
        };
        if decoded == '\0' {
            return Err(svg_err(format!(
                "SVG の {context} に NUL 文字参照が含まれています"
            )));
        }
        out.push(decoded);
        rest = &after_amp[semi_idx + 1..];
    }
    out.push_str(rest);
    Ok(out)
}

fn validate_uri_attr(attr_name: &str, decoded_value: &str) -> Result<String, RenderError> {
    let trimmed = decoded_value.trim();
    if let Some(fragment) = trimmed.strip_prefix('#') {
        if !fragment.is_empty()
            && fragment.chars().all(|c| {
                !c.is_control()
                    && !c.is_ascii_whitespace()
                    && !matches!(c, '\\' | '/' | ':' | '?' | '#')
            })
        {
            return Ok(fragment.to_string());
        }
    }
    Err(svg_err(format!(
        "セキュリティ上の理由により、{attr_name} の外部または危険な URI 参照（{trimmed}）は読み込めません"
    )))
}

fn validate_non_uri_attr_value(decoded_value: &str, attr_name: &str) -> Result<(), RenderError> {
    let compact_lower: String = decoded_value
        .chars()
        .filter(|c| !c.is_control() && !c.is_ascii_whitespace())
        .flat_map(|c| c.to_lowercase())
        .collect();
    if compact_lower.contains("javascript:")
        || compact_lower.contains("vbscript:")
        || compact_lower.contains("expression(")
    {
        return Err(svg_err(format!(
            "セキュリティ上の理由により、属性 {attr_name} に危険な式または URI が含まれています"
        )));
    }
    if contains_data_uri_scheme(&compact_lower) {
        return Err(svg_err(format!(
            "セキュリティ上の理由により、属性 {attr_name} に data: URI が含まれています"
        )));
    }
    if decoded_value.to_ascii_lowercase().contains("url(")
        || decoded_value.contains('\\')
        || decoded_value.contains("/*")
    {
        validate_css_payload(decoded_value, attr_name)?;
    }
    Ok(())
}

/// Detects `data:` URI schemes without false positives on prose such as `aria-label="Export data: 2026"`
/// or identifiers like `id="metadata:1"`.
fn contains_data_uri_scheme(compact_lower: &str) -> bool {
    let mut rest = compact_lower;
    while let Some(idx) = rest.find("data:") {
        let preceded_by_ident = rest[..idx]
            .chars()
            .next_back()
            .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
        if !preceded_by_ident {
            return true;
        }
        rest = &rest[idx + 5..];
    }
    false
}

fn validate_css_payload(decoded: &str, context: &str) -> Result<(), RenderError> {
    let normalized = strip_css_comments_and_unescape(decoded)?;
    let lower = normalized.to_ascii_lowercase();
    let compact: String = lower
        .chars()
        .filter(|c| !c.is_control() && !c.is_ascii_whitespace())
        .collect();

    for forbidden in [
        "@import",
        "@charset",
        "expression(",
        "javascript:",
        "vbscript:",
        "data:",
    ] {
        if compact.contains(forbidden) {
            return Err(svg_err(format!(
                "セキュリティ上の理由により、{context} 内の {forbidden} は許可されていません"
            )));
        }
    }

    // Validate every `url(...)` strictly allows only internal `#id` fragments.
    let mut rest = lower.as_str();
    while let Some(idx) = rest.find("url(") {
        let after = &rest[idx + 4..];
        let Some(close_idx) = after.find(')') else {
            return Err(svg_err(format!(
                "{context} 内の url(...) が閉じられていません"
            )));
        };
        let raw_target = after[..close_idx].trim();
        let unquoted = raw_target
            .strip_prefix('"')
            .and_then(|s| s.strip_suffix('"'))
            .or_else(|| {
                raw_target
                    .strip_prefix('\'')
                    .and_then(|s| s.strip_suffix('\''))
            })
            .unwrap_or(raw_target)
            .trim();
        if unquoted.is_empty() || !unquoted.starts_with('#') {
            return Err(svg_err(format!(
                "セキュリティ上の理由により、{context} 内の外部または非フラグメント url({raw_target}) は許可されていません"
            )));
        }
        let frag = &unquoted[1..];
        if frag.is_empty()
            || frag.chars().any(|c| {
                c.is_control()
                    || c.is_ascii_whitespace()
                    || matches!(c, '\\' | '/' | ':' | '?' | '#')
            })
        {
            return Err(svg_err(format!(
                "セキュリティ上の理由により、{context} 内の不正な url({raw_target}) は許可されていません"
            )));
        }
        rest = &after[close_idx + 1..];
    }
    Ok(())
}

fn strip_css_comments_and_unescape(input: &str) -> Result<String, RenderError> {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i] == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
            i += 2;
            let mut closed = false;
            while i + 1 < chars.len() {
                if chars[i] == '*' && chars[i + 1] == '/' {
                    i += 2;
                    closed = true;
                    break;
                }
                i += 1;
            }
            if !closed {
                return Err(svg_err("SVG の CSS コメントが閉じられていません"));
            }
            continue;
        }
        if chars[i] == '\\' && i + 1 < chars.len() {
            i += 1;
            // CSS line continuation: backslash followed by CRLF / LF / CR / FF drops both.
            if chars[i] == '\r' {
                i += 1;
                if i < chars.len() && chars[i] == '\n' {
                    i += 1;
                }
                continue;
            }
            if matches!(chars[i], '\n' | '\u{000c}') {
                i += 1;
                continue;
            }
            if chars[i].is_ascii_hexdigit() {
                let start = i;
                while i < chars.len() && i - start < 6 && chars[i].is_ascii_hexdigit() {
                    i += 1;
                }
                let hex: String = chars[start..i].iter().collect();
                let code = u32::from_str_radix(&hex, 16)
                    .map_err(|_| svg_err("SVG の CSS エスケープが不正です"))?;
                if code == 0 {
                    return Err(svg_err("SVG の CSS に NUL エスケープが含まれています"));
                }
                let ch = char::from_u32(code)
                    .ok_or_else(|| svg_err("SVG の CSS エスケープ文字が不正です"))?;
                out.push(ch);
                // Per CSS Syntax Level 3, CRLF counts as a single whitespace terminator after hex escape.
                if i < chars.len() && chars[i] == '\r' {
                    i += 1;
                    if i < chars.len() && chars[i] == '\n' {
                        i += 1;
                    }
                } else if i < chars.len() && chars[i].is_ascii_whitespace() {
                    i += 1;
                }
            } else {
                out.push(chars[i]);
                i += 1;
            }
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    Ok(out)
}

fn validate_root_svg_dimensions(
    width_attr: Option<&str>,
    height_attr: Option<&str>,
    view_box_attr: Option<&str>,
) -> Result<(), RenderError> {
    if width_attr.is_none() && height_attr.is_none() && view_box_attr.is_none() {
        return Err(svg_err(
            "SVG の width / height / viewBox がすべて欠落しています",
        ));
    }

    let vb_dims = match view_box_attr {
        Some(raw) => Some(parse_view_box(raw)?),
        None => None,
    };

    let w_px = match width_attr {
        Some(raw) => parse_svg_length_px(raw, "width", vb_dims.map(|(w, _)| w))?,
        None => vb_dims.map(|(w, _)| w),
    };
    let h_px = match height_attr {
        Some(raw) => parse_svg_length_px(raw, "height", vb_dims.map(|(_, h)| h))?,
        None => vb_dims.map(|(_, h)| h),
    };

    let (eff_w, eff_h) = match (w_px, h_px, vb_dims) {
        (Some(w), Some(h), _) => (w, h),
        (Some(w), None, Some((vb_w, vb_h))) => (w, w * (vb_h / vb_w)),
        (None, Some(h), Some((vb_w, vb_h))) => (h * (vb_w / vb_h), h),
        (None, None, Some((vb_w, vb_h))) => (vb_w, vb_h),
        _ => {
            return Err(svg_err(
                "SVG の固有寸法（width / height / viewBox）を確定できません",
            ));
        }
    };

    validate_float_dimensions(eff_w, eff_h, "SVG 寸法")
}

fn parse_view_box(raw: &str) -> Result<(f64, f64), RenderError> {
    let parts: Vec<&str> = raw
        .split(|c: char| c.is_ascii_whitespace() || c == ',')
        .filter(|s| !s.is_empty())
        .collect();
    if parts.len() != 4 {
        return Err(svg_err(format!("SVG の viewBox 形式が不正です（{raw}）")));
    }
    let vals: Vec<f64> = parts
        .iter()
        .map(|s| {
            s.parse::<f64>()
                .map_err(|_| svg_err(format!("SVG の viewBox 数値が不正です（{raw}）")))
        })
        .collect::<Result<_, _>>()?;
    if !vals.iter().all(|v| v.is_finite()) {
        return Err(svg_err(format!(
            "SVG の viewBox に非有限値が含まれています（{raw}）"
        )));
    }
    let (vb_w, vb_h) = (vals[2], vals[3]);
    validate_float_dimensions(vb_w, vb_h, "SVG viewBox")?;
    Ok((vb_w, vb_h))
}

fn split_svg_number_and_unit(s: &str) -> (&str, &str) {
    let bytes = s.as_bytes();
    let mut i = 0usize;
    if i < bytes.len() && matches!(bytes[i], b'+' | b'-') {
        i += 1;
    }
    let mut has_digits = false;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        has_digits = true;
        i += 1;
    }
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            has_digits = true;
            i += 1;
        }
    }
    if has_digits && i < bytes.len() && matches!(bytes[i], b'e' | b'E') {
        let exp_start = i;
        i += 1;
        if i < bytes.len() && matches!(bytes[i], b'+' | b'-') {
            i += 1;
        }
        let mut has_exp_digits = false;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            has_exp_digits = true;
            i += 1;
        }
        if !has_exp_digits {
            i = exp_start;
        }
    }
    (&s[..i], &s[i..])
}

fn parse_svg_length_px(
    raw: &str,
    label: &str,
    vb_fallback: Option<f64>,
) -> Result<Option<f64>, RenderError> {
    let s = raw.trim();
    if s.is_empty() {
        return Err(svg_err(format!("SVG の {label} が空です")));
    }
    let (num_str, unit_raw) = split_svg_number_and_unit(s);
    let unit = unit_raw.trim().to_ascii_lowercase();
    let num = num_str
        .parse::<f64>()
        .map_err(|_| svg_err(format!("SVG の {label} 数値が不正です（{raw}）")))?;
    if !num.is_finite() || num <= 0.0 {
        return Err(svg_err(format!(
            "SVG の {label}（{raw}）は正の有限値である必要があります"
        )));
    }
    if unit == "%" {
        if vb_fallback.is_none() {
            return Err(svg_err(format!(
                "SVG の {label} が % 指定（{raw}）ですが viewBox がありません"
            )));
        }
        return Ok(vb_fallback.map(|base| base * (num / 100.0)));
    }
    let factor = match unit.as_str() {
        "" | "px" => 1.0,
        "pt" => DPI / 72.0,
        "pc" => DPI / 6.0,
        "in" => DPI,
        "cm" => DPI / 2.54,
        "mm" => DPI / 25.4,
        "q" => DPI / 101.6,
        "em" | "rem" => 16.0,
        "ex" | "ch" => 8.0,
        other => {
            return Err(svg_err(format!(
                "SVG の {label} に未対応の単位（{other}）が指定されています"
            )));
        }
    };
    let px = num * factor;
    if !px.is_finite() || px <= 0.0 || px > f64::from(MAX_SVG_DIMENSION_PX) {
        return Err(svg_err(format!(
            "SVG の {label}（{raw} → {px:.1} px）が上限（{MAX_SVG_DIMENSION_PX} px）を超えています"
        )));
    }
    Ok(Some(px))
}
