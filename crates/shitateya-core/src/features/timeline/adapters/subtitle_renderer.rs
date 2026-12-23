//! Rasterizes subtitle cues in-process from the domain's subtitle SVG using the shared
//! [`FontCatalog`].
//!
//! The preview frame and the exported video both come through here, and font discovery, alias
//! matching, weight matching, and per-character glyph fallbacks are driven by the exact same
//! [`FontCatalog`] used by Photo text layers. No external program (`rsvg-convert`, Pillow,
//! `pango-view`, FFmpeg `drawtext`) decides fonts, wrapping, or size.

use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};

use image::RgbaImage;
use resvg::tiny_skia::{Pixmap, Transform};
use resvg::usvg::{self, FontData, FontKey, FontResolver};

use crate::features::timeline::domain::{
    build_karaoke_subtitle_svg_with_font, build_karaoke_sweep_render_plan,
    build_subtitle_overlay_svg_at_ms_with_font, composite_karaoke_sweep_frame_rgba,
    evaluate_karaoke_cue_state, evaluate_typewriter_cue_visible_count, has_visible_karaoke_text,
    strip_karaoke_delimiters, KaraokeMode, KaraokeSubtitleSpec, KaraokeSweepLineGeometry,
    RationalFps, SubtitleCue, SubtitleMotion, TimelineError,
};
use crate::shared::font_catalog::{FontCatalog, FontCatalogError, FontResolution};

static KARAOKE_FIFO_COUNTER: AtomicU64 = AtomicU64::new(1);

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

fn cue_has_renderable_text(cue: &SubtitleCue) -> bool {
    if cue
        .karaoke
        .as_ref()
        .is_some_and(KaraokeSubtitleSpec::is_active)
    {
        has_visible_karaoke_text(&cue.text)
    } else {
        !cue.text.trim().is_empty()
    }
}

fn empty_transparent_subtitle_image(width: u32, height: u32) -> Result<RgbaImage, TimelineError> {
    if width == 0 || height == 0 {
        return Err(TimelineError::Preview(format!(
            "字幕の描画サイズが不正です: {width}x{height}"
        )));
    }
    Ok(RgbaImage::new(width, height))
}

fn rasterize_subtitle_svg(
    cue: &SubtitleCue,
    svg: &str,
    catalog: Arc<FontCatalog>,
    resolution: FontResolution,
    width: u32,
    height: u32,
) -> Result<RgbaImage, TimelineError> {
    let font_resolver = CatalogSubtitleFontResolver {
        catalog,
        resolution,
    };
    let resolvers = usvg::Resolvers {
        font: &font_resolver,
        ..usvg::Resolvers::default()
    };
    let tree = usvg::Tree::from_str(svg, &usvg::Options::default(), &resolvers).map_err(|err| {
        TimelineError::Preview(format!("字幕 {} を描画できませんでした: {err}", cue.id))
    })?;
    if cue_has_renderable_text(cue) && !has_drawn_text(tree.root()) {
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

fn resolve_cue_font(
    cue: &SubtitleCue,
    override_weight: Option<u16>,
) -> Result<(Arc<FontCatalog>, FontResolution), TimelineError> {
    let catalog = FontCatalog::shared()
        .map_err(|err| map_catalog_error(err, Some(&cue.id), &cue.style.font_family))?;
    let weight = override_weight.unwrap_or(cue.style.font_weight);
    let sample_text = if cue
        .karaoke
        .as_ref()
        .is_some_and(KaraokeSubtitleSpec::is_active)
    {
        strip_karaoke_delimiters(&cue.text)
    } else {
        cue.text.clone()
    };
    let resolution = catalog
        .resolve_with_weight(&cue.style.font_family, Some(weight), Some(&sample_text))
        .map_err(|err| map_catalog_error(err, Some(&cue.id), &cue.style.font_family))?;
    Ok((catalog, resolution))
}

/// Pre-rasterized RGBA layers and line geometry for fast per-frame `KaraokeMode::Sweep` compositing.
pub struct KaraokeSweepLayers {
    pub base_rgba: Vec<u8>,
    pub highlight_rgba: Vec<u8>,
    pub lines: Vec<KaraokeSweepLineGeometry>,
}

/// Pre-rasterizes the base (unreached) and highlight RGBA plates for a `KaraokeMode::Sweep` cue.
pub fn prepare_karaoke_sweep_layers(
    cue: &SubtitleCue,
    karaoke: &KaraokeSubtitleSpec,
    width: u32,
    height: u32,
) -> Result<KaraokeSweepLayers, TimelineError> {
    if !has_visible_karaoke_text(&cue.text) {
        let empty = empty_transparent_subtitle_image(width, height)?;
        let raw = empty.into_raw();
        return Ok(KaraokeSweepLayers {
            base_rgba: raw.clone(),
            highlight_rgba: raw,
            lines: Vec::new(),
        });
    }
    let weight = karaoke.font_weight.max(cue.style.font_weight);
    let (catalog, resolution) = resolve_cue_font(cue, Some(weight))?;
    let plan = build_karaoke_sweep_render_plan(
        cue,
        karaoke,
        width,
        height,
        &resolution.resolved_family,
        resolution.resolved_weight,
    );
    let base_img = rasterize_subtitle_svg(
        cue,
        &plan.base_svg,
        Arc::clone(&catalog),
        resolution.clone(),
        width,
        height,
    )?;
    let highlight_img =
        rasterize_subtitle_svg(cue, &plan.highlight_svg, catalog, resolution, width, height)?;
    Ok(KaraokeSweepLayers {
        base_rgba: base_img.into_raw(),
        highlight_rgba: highlight_img.into_raw(),
        lines: plan.lines,
    })
}

/// Renders `cue` at `time_ms` as a transparent full-frame RGBA image, honoring broadcast box
/// styling and karaoke highlight/sweep animations (`Off`, `Word`, `Char`, `Sweep`).
pub fn render_subtitle_cue_rgba_at_ms(
    cue: &SubtitleCue,
    time_ms: u32,
    width: u32,
    height: u32,
) -> Result<RgbaImage, TimelineError> {
    if !cue_has_renderable_text(cue) {
        return empty_transparent_subtitle_image(width, height);
    }
    if let Some(ref karaoke) = cue.karaoke {
        if karaoke.is_active() {
            if karaoke.karaoke_mode == KaraokeMode::Sweep {
                let layers = prepare_karaoke_sweep_layers(cue, karaoke, width, height)?;
                let mut out = vec![0u8; layers.base_rgba.len()];
                composite_karaoke_sweep_frame_rgba(
                    &layers.base_rgba,
                    &layers.highlight_rgba,
                    width,
                    height,
                    &layers.lines,
                    time_ms,
                    &mut out,
                );
                return RgbaImage::from_raw(width, height, out).ok_or_else(|| {
                    TimelineError::Preview("スイープ字幕画像の組み立てに失敗しました".to_string())
                });
            }
            let weight = karaoke.font_weight.max(cue.style.font_weight);
            let (catalog, resolution) = resolve_cue_font(cue, Some(weight))?;
            let svg = build_karaoke_subtitle_svg_with_font(
                cue,
                karaoke,
                time_ms,
                width,
                height,
                &resolution.resolved_family,
                resolution.resolved_weight,
            );
            return rasterize_subtitle_svg(cue, &svg, catalog, resolution, width, height);
        }
    }

    let (catalog, resolution) = resolve_cue_font(cue, None)?;
    let svg = build_subtitle_overlay_svg_at_ms_with_font(
        cue,
        time_ms,
        width,
        height,
        &resolution.resolved_family,
        resolution.resolved_weight,
    );
    rasterize_subtitle_svg(cue, &svg, catalog, resolution, width, height)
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
    render_subtitle_cue_rgba_at_ms(cue, cue.start_ms, width, height)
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

/// Represents how each subtitle cue is fed into FFmpeg during export:
/// - `StaticPng`: single looped transparent PNG (standard subtitles & `karaoke_mode == Off` broadcast box)
/// - `AnimatedRawFifo`: rawvideo RGBA FIFO streaming frame-accurate karaoke animation (`Word` / `Char` / `Sweep`)
#[derive(Debug, Clone)]
pub enum SubtitleOverlayMedia {
    StaticPng(PathBuf),
    AnimatedRawFifo(PathBuf),
}

/// Writes one transparent PNG per cue (in `cues` order) for the export to overlay.
#[allow(dead_code)]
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

/// Manages rawvideo RGBA FIFO pipes for animated karaoke subtitle cues (`Word` / `Char` / `Sweep`)
/// アニメーション字幕 FIFO 供給で使う総フレーム数（厳密な有理数切り上げ＋末尾余白 1 コマ）。
pub(crate) fn animated_subtitle_frame_count(dur_ms: u32, rate: RationalFps) -> u32 {
    let num = u128::from(rate.num.max(1));
    let den_ms = u128::from(rate.den.max(1)) * 1_000;
    let safe_dur = u128::from(dur_ms.max(1));
    let ceil_frames = safe_dur.saturating_mul(num).div_ceil(den_ms).max(1);
    ceil_frames.min(u128::from(u32::MAX - 1)) as u32 + 1
}

/// アニメーション字幕 FIFO の指定ローカルフレームに対するタイムライン時刻（ms）。
pub(crate) fn animated_subtitle_timeline_ms(
    start_ms: u32,
    frame_idx: u32,
    rate: RationalFps,
) -> u32 {
    start_ms.saturating_add(rate.frame_to_time_ms(u64::from(frame_idx)))
}

/// during FFmpeg export, using state-change caching (`Word`/`Char`) and pre-rasterized layer
/// compositing (`Sweep`) for both exact Preview parity and high export speed.
#[cfg(unix)]
pub(crate) struct KaraokeSubtitleFifoSession {
    fifo_dir: PathBuf,
    specs: Vec<(usize, PathBuf, SubtitleCue)>,
    width: u32,
    height: u32,
    rate: RationalFps,
    cancel: Arc<AtomicBool>,
    handles: Vec<JoinHandle<Result<(), String>>>,
}

#[cfg(unix)]
impl KaraokeSubtitleFifoSession {
    pub(crate) fn prepare(
        cues: &[SubtitleCue],
        width: u32,
        height: u32,
        rate: RationalFps,
        out_dir: &Path,
    ) -> Result<(Vec<SubtitleOverlayMedia>, Option<Self>), TimelineError> {
        fs::create_dir_all(out_dir).map_err(|err| {
            TimelineError::Export(format!("字幕画像の一時フォルダを作れませんでした: {err}"))
        })?;

        let has_animated = cues.iter().any(SubtitleCue::has_animated_frames);
        let fifo_dir = if has_animated {
            let seq = KARAOKE_FIFO_COUNTER.fetch_add(1, Ordering::Relaxed);
            let pid = std::process::id();
            let dir = std::env::temp_dir().join(format!("shitateya_karaoke_fifo_{pid}_{seq}"));
            fs::create_dir_all(&dir).map_err(|err| {
                TimelineError::Export(format!(
                    "アニメーション字幕 FIFO フォルダを作れません: {err}"
                ))
            })?;
            Some(dir)
        } else {
            None
        };

        let mut media = Vec::with_capacity(cues.len());
        let mut fifo_specs = Vec::new();

        for (idx, cue) in cues.iter().enumerate() {
            if cue.has_animated_frames() {
                let dir = fifo_dir.as_ref().expect("fifo_dir created");
                let fifo_path = dir.join(format!("animated_cue_{idx:04}.raw"));
                create_karaoke_fifo(&fifo_path).map_err(|err| {
                    let _ = fs::remove_dir_all(dir);
                    TimelineError::Export(err)
                })?;
                media.push(SubtitleOverlayMedia::AnimatedRawFifo(fifo_path.clone()));
                fifo_specs.push((idx, fifo_path, cue.clone()));
            } else {
                let image = render_subtitle_cue_rgba(cue, width, height)
                    .map_err(|err| TimelineError::Export(err.to_string()))?;
                let path = out_dir.join(format!("cue_{idx:04}.png"));
                image.save(&path).map_err(|err| {
                    TimelineError::Export(format!("字幕画像を保存できませんでした: {err}"))
                })?;
                media.push(SubtitleOverlayMedia::StaticPng(path));
            }
        }

        let session = fifo_dir.map(|dir| Self {
            fifo_dir: dir,
            specs: fifo_specs,
            width,
            height,
            rate,
            cancel: Arc::new(AtomicBool::new(false)),
            handles: Vec::new(),
        });
        Ok((media, session))
    }

    pub(crate) fn start_feeders(&mut self) {
        for (_cue_idx, fifo_path, cue) in &self.specs {
            let fifo_path = fifo_path.clone();
            let cue = cue.clone();
            let width = self.width;
            let height = self.height;
            let rate = self.rate;
            let cancel = Arc::clone(&self.cancel);
            let handle = thread::spawn(move || {
                feed_karaoke_cue_to_fifo(&fifo_path, &cue, width, height, rate, &cancel)
            });
            self.handles.push(handle);
        }
    }

    pub(crate) fn finish(mut self, ffmpeg_succeeded: bool) -> Result<(), TimelineError> {
        self.cancel.store(true, Ordering::SeqCst);
        for (_, fifo_path, _) in &self.specs {
            let _ = OpenOptions::new().read(true).write(true).open(fifo_path);
        }
        let mut first_error: Option<String> = None;
        for handle in self.handles.drain(..) {
            match handle.join() {
                Ok(Ok(())) => {}
                Ok(Err(err)) => {
                    if first_error.is_none() {
                        first_error = Some(err);
                    }
                }
                Err(_) => {
                    if first_error.is_none() {
                        first_error =
                            Some("カラオケ字幕供給スレッドが異常終了しました".to_string());
                    }
                }
            }
        }
        if ffmpeg_succeeded {
            if let Some(err) = first_error {
                return Err(TimelineError::Export(err));
            }
        }
        Ok(())
    }
}

#[cfg(unix)]
impl Drop for KaraokeSubtitleFifoSession {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::SeqCst);
        for (_, fifo_path, _) in &self.specs {
            let _ = OpenOptions::new().read(true).write(true).open(fifo_path);
        }
        for handle in self.handles.drain(..) {
            let _ = handle.join();
        }
        let _ = fs::remove_dir_all(&self.fifo_dir);
    }
}

#[cfg(unix)]
fn create_karaoke_fifo(path: &Path) -> Result<(), String> {
    let mkfifo_bin = if Path::new("/usr/bin/mkfifo").is_file() {
        "/usr/bin/mkfifo"
    } else {
        "mkfifo"
    };
    let output = Command::new(mkfifo_bin)
        .arg(path)
        .output()
        .map_err(|err| format!("mkfifo の起動に失敗しました: {err}"))?;
    if !output.status.success() {
        return Err(format!(
            "カラオケ字幕 FIFO の作成に失敗しました: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn feed_karaoke_cue_to_fifo(
    fifo_path: &Path,
    cue: &SubtitleCue,
    width: u32,
    height: u32,
    rate: RationalFps,
    cancel: &AtomicBool,
) -> Result<(), String> {
    if cue.has_animated_typewriter() {
        return feed_typewriter_cue_to_fifo(fifo_path, cue, width, height, rate, cancel);
    }
    let karaoke = cue
        .karaoke
        .as_ref()
        .ok_or_else(|| "カラオケ字幕設定が欠落しています".to_string())?;
    let dur_ms = cue.end_ms.saturating_sub(cue.start_ms).max(1);
    let frame_count = animated_subtitle_frame_count(dur_ms, rate);
    let frame_bytes = (width as usize) * (height as usize) * 4;

    // Pre-prepare Sweep layers before blocking on FIFO open
    let sweep_prepared = if karaoke.karaoke_mode == KaraokeMode::Sweep {
        Some(
            prepare_karaoke_sweep_layers(cue, karaoke, width, height)
                .map_err(|err| err.to_string())?,
        )
    } else {
        None
    };

    let fifo_file = File::create(fifo_path)
        .map_err(|err| format!("カラオケ字幕 FIFO を開けませんでした: {err}"))?;
    if cancel.load(Ordering::SeqCst) {
        return Ok(());
    }
    let mut writer = BufWriter::with_capacity(frame_bytes.min(4 * 1024 * 1024), fifo_file);

    if let Some(layers) = sweep_prepared {
        let mut frame_buf = vec![0u8; frame_bytes];
        for frame_idx in 0..frame_count {
            if cancel.load(Ordering::SeqCst) {
                return Ok(());
            }
            let timeline_ms = animated_subtitle_timeline_ms(cue.start_ms, frame_idx, rate);
            composite_karaoke_sweep_frame_rgba(
                &layers.base_rgba,
                &layers.highlight_rgba,
                width,
                height,
                &layers.lines,
                timeline_ms,
                &mut frame_buf,
            );
            if let Err(err) = writer.write_all(&frame_buf) {
                if cancel.load(Ordering::SeqCst) || err.kind() == std::io::ErrorKind::BrokenPipe {
                    return Ok(());
                }
                return Err(format!("カラオケ字幕 FIFO 書き込み失敗: {err}"));
            }
        }
    } else {
        // Word / Char mode: re-rasterize ONLY when discrete active token state changes
        let mut last_state: Option<(Option<usize>, bool, bool)> = None;
        let mut cached_rgba: Vec<u8> = Vec::new();
        for frame_idx in 0..frame_count {
            if cancel.load(Ordering::SeqCst) {
                return Ok(());
            }
            let timeline_ms = animated_subtitle_timeline_ms(cue.start_ms, frame_idx, rate);
            let eval = evaluate_karaoke_cue_state(cue, timeline_ms, karaoke);
            let state_key = (
                eval.active_token_index,
                eval.is_within_cue,
                timeline_ms >= cue.end_ms,
            );
            if last_state != Some(state_key) {
                let img = render_subtitle_cue_rgba_at_ms(cue, timeline_ms, width, height)
                    .map_err(|err| err.to_string())?;
                cached_rgba = img.into_raw();
                last_state = Some(state_key);
            }
            if let Err(err) = writer.write_all(&cached_rgba) {
                if cancel.load(Ordering::SeqCst) || err.kind() == std::io::ErrorKind::BrokenPipe {
                    return Ok(());
                }
                return Err(format!("カラオケ字幕 FIFO 書き込み失敗: {err}"));
            }
        }
    }

    let _ = writer.flush();
    Ok(())
}

#[cfg(unix)]
fn feed_typewriter_cue_to_fifo(
    fifo_path: &Path,
    cue: &SubtitleCue,
    width: u32,
    height: u32,
    rate: RationalFps,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let dur_ms = cue.end_ms.saturating_sub(cue.start_ms).max(1);
    let frame_count = animated_subtitle_frame_count(dur_ms, rate);
    let frame_bytes = (width as usize) * (height as usize) * 4;

    let fifo_file = File::create(fifo_path)
        .map_err(|err| format!("タイプライター字幕 FIFO を開けませんでした: {err}"))?;
    if cancel.load(Ordering::SeqCst) {
        return Ok(());
    }
    let mut writer = BufWriter::with_capacity(frame_bytes.min(4 * 1024 * 1024), fifo_file);

    // Re-rasterize only when the discrete revealed character count advances.
    let mut last_visible_count: Option<usize> = None;
    let mut cached_rgba: Vec<u8> = Vec::new();
    for frame_idx in 0..frame_count {
        if cancel.load(Ordering::SeqCst) {
            return Ok(());
        }
        let timeline_ms = animated_subtitle_timeline_ms(cue.start_ms, frame_idx, rate);
        let visible_count = evaluate_typewriter_cue_visible_count(cue, timeline_ms, width, height);
        if last_visible_count != Some(visible_count) {
            let img = render_subtitle_cue_rgba_at_ms(cue, timeline_ms, width, height)
                .map_err(|err| err.to_string())?;
            cached_rgba = img.into_raw();
            last_visible_count = Some(visible_count);
        }
        if let Err(err) = writer.write_all(&cached_rgba) {
            if cancel.load(Ordering::SeqCst) || err.kind() == std::io::ErrorKind::BrokenPipe {
                return Ok(());
            }
            return Err(format!("タイプライター字幕 FIFO 書き込み失敗: {err}"));
        }
    }

    let _ = writer.flush();
    Ok(())
}
