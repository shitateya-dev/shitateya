//! Rasterizes subtitle cues in-process from the domain's subtitle SVG using the shared
//! [`FontCatalog`].
//!
//! The preview frame and the exported video both come through here, and font discovery, alias
//! matching, weight matching, and per-character glyph fallbacks are driven by the exact same
//! [`FontCatalog`] used by Photo text layers. No external program (`rsvg-convert`, Pillow,
//! `pango-view`, FFmpeg `drawtext`) decides fonts, wrapping, or size.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use image::RgbaImage;
use resvg::tiny_skia::{Pixmap, Transform};
use resvg::usvg::{self, FontData, FontKey, FontResolver};

use crate::features::timeline::domain::{
    build_subtitle_overlay_svg_with_font, SubtitleCue, SubtitleMotion, TimelineError,
};
use crate::shared::font_catalog::{FontCatalog, FontCatalogError, FontResolution};

/// Resolves a Timeline subtitle's font family through the unified [`FontCatalog`].
pub fn resolve_subtitle_font(
    font_family: &str,
    sample_text: Option<&str>,
) -> Result<FontResolution, TimelineError> {
    resolve_subtitle_font_with_weight(font_family, None, sample_text)
}

/// Resolves a Timeline subtitle's font family and target numeric weight through [`FontCatalog`].
pub fn resolve_subtitle_font_with_weight(
    font_family: &str,
    font_weight: Option<u16>,
    sample_text: Option<&str>,
) -> Result<FontResolution, TimelineError> {
    let catalog = FontCatalog::shared().map_err(|err| map_catalog_error(err, None, font_family))?;
    catalog
        .resolve_with_weight(font_family, font_weight, sample_text)
        .map_err(|err| map_catalog_error(err, None, font_family))
}

/// Bridges a resolved [`FontResolution`] from [`FontCatalog`] directly into `usvg::FontResolver`
/// so `resvg` always selects the exact same primary face and per-character fallback order as Photo.
struct CatalogSubtitleFontResolver {
    catalog: Arc<FontCatalog>,
    resolution: FontResolution,
}

impl FontResolver for CatalogSubtitleFontResolver {
    fn select_font(&self, _font: &usvg::Font) -> Option<FontKey> {
        (!self.resolution.face_ids().is_empty()).then_some(FontKey(0))
    }

    fn select_fallback(&self, c: char, _font: &usvg::Font, used: &[FontKey]) -> Option<FontKey> {
        for (idx, &face_id) in self.resolution.face_ids().iter().enumerate() {
            let key = FontKey(idx as u64);
            if used.contains(&key) {
                continue;
            }
            if self.catalog.face_has_char(face_id, c) {
                return Some(key);
            }
        }
        None
    }

    fn load(&self, key: FontKey) -> Option<FontData> {
        let idx = usize::try_from(key.0).ok()?;
        let face_id = *self.resolution.face_ids().get(idx)?;
        let loaded = self.catalog.load_face_bytes(face_id).ok()?;
        Some(FontData {
            data: loaded.data,
            index: loaded.index,
        })
    }
}

fn map_catalog_error(
    err: FontCatalogError,
    cue_id: Option<&str>,
    requested_family: &str,
) -> TimelineError {
    match err {
        FontCatalogError::NoFontsFound { .. } => {
            if let Some(id) = cue_id {
                TimelineError::Preview(format!(
                    "字幕 {id} を描けるフォントが見つかりません（{requested_family} も日本語の代替フォントも利用できません）"
                ))
            } else {
                TimelineError::Preview(format!(
                    "字幕を描けるフォントが見つかりません（{requested_family} も日本語の代替フォントも利用できません）"
                ))
            }
        }
        other => TimelineError::Preview(format!("字幕のフォントを読み込めませんでした: {other}")),
    }
}

/// Renders `cue` at rest (no motion) as a transparent full-frame RGBA image.
///
/// Fails instead of returning an empty picture when no installed font can
/// draw the text, so a subtitle never silently disappears from a frame or an
/// export.
pub fn render_subtitle_cue_rgba(
    cue: &SubtitleCue,
    width: u32,
    height: u32,
) -> Result<RgbaImage, TimelineError> {
    let catalog = FontCatalog::shared()
        .map_err(|err| map_catalog_error(err, Some(&cue.id), &cue.style.font_family))?;
    let resolution = catalog
        .resolve_with_weight(
            &cue.style.font_family,
            Some(cue.style.font_weight),
            Some(&cue.text),
        )
        .map_err(|err| map_catalog_error(err, Some(&cue.id), &cue.style.font_family))?;

    let svg = build_subtitle_overlay_svg_with_font(
        cue,
        width,
        height,
        &resolution.resolved_family,
        resolution.resolved_weight,
    );
    let font_resolver = CatalogSubtitleFontResolver {
        catalog,
        resolution,
    };
    let resolvers = usvg::Resolvers {
        font: &font_resolver,
        ..usvg::Resolvers::default()
    };
    let tree =
        usvg::Tree::from_str(&svg, &usvg::Options::default(), &resolvers).map_err(|err| {
            TimelineError::Preview(format!("字幕 {} を描画できませんでした: {err}", cue.id))
        })?;
    if !cue.text.trim().is_empty() && !has_drawn_text(tree.root()) {
        return Err(TimelineError::Preview(format!(
            "字幕 {} を描けるフォントが見つかりません（{} も日本語の代替フォントも利用できません）",
            cue.id, cue.style.font_family
        )));
    }

    let mut pixmap = Pixmap::new(width, height).ok_or_else(|| {
        TimelineError::Preview(format!("字幕の描画サイズが不正です: {width}x{height}"))
    })?;
    resvg::render(&tree, Transform::identity(), &mut pixmap.as_mut());

    let mut rgba = Vec::with_capacity(pixmap.data().len());
    for px in pixmap.pixels() {
        let c = px.demultiply();
        rgba.extend_from_slice(&[c.red(), c.green(), c.blue(), c.alpha()]);
    }
    RgbaImage::from_raw(width, height, rgba)
        .ok_or_else(|| TimelineError::Preview("字幕画像の組み立てに失敗しました".to_string()))
}

fn has_drawn_text(group: &usvg::Group) -> bool {
    group.children().iter().any(|node| match node {
        usvg::Node::Text(text) => text.flattened().has_children(),
        usvg::Node::Group(child) => has_drawn_text(child),
        _ => false,
    })
}

/// Places a rendered cue on `canvas` the way the export's `overlay` does:
/// moved by the motion's offset and faded by its opacity.
pub fn composite_subtitle(canvas: &mut RgbaImage, subtitle: &RgbaImage, motion: SubtitleMotion) {
    let opacity = motion.opacity.clamp(0.0, 1.0);
    if opacity <= 0.0 {
        return;
    }
    let mut faded = subtitle.clone();
    if opacity < 1.0 {
        for px in faded.pixels_mut() {
            px.0[3] = (f64::from(px.0[3]) * opacity).round() as u8;
        }
    }
    image::imageops::overlay(canvas, &faded, 0, motion.overlay_offset_y());
}

/// Writes one transparent PNG per cue (in `cues` order) for the export to overlay.
pub fn render_subtitle_cues_to_pngs(
    cues: &[SubtitleCue],
    width: u32,
    height: u32,
    out_dir: &Path,
) -> Result<Vec<PathBuf>, TimelineError> {
    fs::create_dir_all(out_dir).map_err(|err| {
        TimelineError::Export(format!("字幕画像の一時フォルダを作れませんでした: {err}"))
    })?;
    cues.iter()
        .enumerate()
        .map(|(idx, cue)| {
            let image = render_subtitle_cue_rgba(cue, width, height)
                .map_err(|err| TimelineError::Export(err.to_string()))?;
            let path = out_dir.join(format!("cue_{idx:04}.png"));
            image.save(&path).map_err(|err| {
                TimelineError::Export(format!("字幕画像を保存できませんでした: {err}"))
            })?;
            Ok(path)
        })
        .collect()
}
