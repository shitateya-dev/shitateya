//! Rasterizes subtitle cues in-process from the domain's subtitle SVG.
//!
//! The preview frame and the exported video both come through here, so a cue
//! looks the same in both, and no external program (`rsvg-convert`, Pillow,
//! `pango-view`, FFmpeg `drawtext`) decides fonts, wrapping or size.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use image::RgbaImage;
use resvg::tiny_skia::{Pixmap, Transform};
use resvg::usvg::{self, fontdb, FontdbResolver};

use crate::features::timeline::domain::{
    build_subtitle_overlay_svg, SubtitleCue, SubtitleMotion, TimelineError,
};

/// Colon-separated font directories that replace system font discovery when set
/// (the same switch the Photo text renderer honors).
const FONT_DIRS_ENV: &str = "SHITATEYA_FONT_DIRS";

/// Faces the generic `sans-serif` / `serif` families resolve to, most preferred
/// first, so that a fallback still has Japanese glyphs.
const SANS_FAMILIES: &[&str] = &[
    "Noto Sans CJK JP",
    "Noto Sans JP",
    "Source Han Sans JP",
    "IPAexGothic",
    "IPAGothic",
    "Hiragino Sans",
    "Hiragino Kaku Gothic ProN",
    "Yu Gothic",
    "Meiryo",
    "DejaVu Sans",
];
const SERIF_FAMILIES: &[&str] = &[
    "Noto Serif CJK JP",
    "Noto Serif JP",
    "Source Han Serif JP",
    "IPAexMincho",
    "IPAMincho",
    "Hiragino Mincho ProN",
    "Yu Mincho",
    "DejaVu Serif",
];

static FONT_RESOLVER: OnceLock<FontdbResolver> = OnceLock::new();

fn font_resolver() -> &'static FontdbResolver {
    FONT_RESOLVER.get_or_init(|| FontdbResolver::new(load_font_database))
}

fn load_font_database() -> fontdb::Database {
    let mut db = fontdb::Database::new();
    match std::env::var(FONT_DIRS_ENV) {
        Ok(dirs) if !dirs.trim().is_empty() => {
            for dir in dirs.split(':').filter(|d| !d.trim().is_empty()) {
                db.load_fonts_dir(dir);
            }
        }
        _ => db.load_system_fonts(),
    }
    if let Some(family) = first_installed_family(&db, SANS_FAMILIES) {
        db.set_sans_serif_family(family);
    }
    if let Some(family) = first_installed_family(&db, SERIF_FAMILIES) {
        db.set_serif_family(family);
    }
    db
}

fn first_installed_family(db: &fontdb::Database, candidates: &[&str]) -> Option<String> {
    candidates
        .iter()
        .find(|name| {
            db.faces()
                .any(|face| face.families.iter().any(|(family, _)| family == *name))
        })
        .map(|name| (*name).to_string())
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
    let svg = build_subtitle_overlay_svg(cue, width, height);
    let resolvers = usvg::Resolvers {
        font: font_resolver(),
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
