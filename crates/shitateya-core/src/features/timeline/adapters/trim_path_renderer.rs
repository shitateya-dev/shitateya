//! パスのトリミング（描き進む線）＋先端追従印の単一ラスタライザおよび FFmpeg ストリーミング供給器。
//!
//! 確認再生（`frame_renderer`）と実動画書き出し（`ffmpeg_exporter`）の両方が
//! [`render_trim_paths_frame_rgba`] を共有することで、曲がり角・曲線・先端印・完了フレームを
//! プレビュー PNG と書き出し MP4 で完全に一致させる。

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};

use image::RgbaImage;
use resvg::tiny_skia::{
    Color, FillRule, FilterQuality, LineCap, LineJoin, Paint, PathBuilder, Pixmap, PixmapPaint,
    PremultipliedColorU8, Stroke, StrokeDash, Transform,
};

use crate::features::timeline::domain::{
    evaluate_trim_path_at_frame_rational, parse_trim_path_hex_rgba,
    trim_paths_active_frame_span_rational, EvaluatedTrimPath, RationalFps, TimelineError,
    TrimPathLineCap, TrimPathLineJoin, TrimPathMarkerKind, TrimPathMarkerSpec, TrimPathOverlay,
};

static TRIM_PATH_FIFO_COUNTER: AtomicU64 = AtomicU64::new(1);

/// 確認再生用キャンバスへ、指定フレームで有効なトリミングパスと先端印を直接合成する（有理数 fps 基準）。
pub fn composite_trim_paths_onto_canvas_rational(
    canvas: &mut RgbaImage,
    overlays: &[TrimPathOverlay],
    frame_index: u64,
    rate: RationalFps,
    scale: f64,
) -> Result<(), TimelineError> {
    if overlays.is_empty() {
        return Ok(());
    }
    let mut image_cache = HashMap::new();
    let Some(rendered) = render_trim_paths_frame_rgba_rational(
        overlays,
        frame_index,
        rate,
        canvas.width(),
        canvas.height(),
        scale,
        &mut image_cache,
    )?
    else {
        return Ok(());
    };
    composite_straight_rgba_over(canvas, &rendered);
    Ok(())
}

/// 指定フレームの全有効トリミングパス＆先端印を透過フルキャンバス直アルファ RGBA 画像として描画する（有理数 fps 基準）。
///
/// 該当フレームに表示されるパスが 1 件も無い場合は `Ok(None)` を返す。
pub fn render_trim_paths_frame_rgba_rational(
    overlays: &[TrimPathOverlay],
    frame_index: u64,
    rate: RationalFps,
    width: u32,
    height: u32,
    scale: f64,
    image_cache: &mut HashMap<String, Pixmap>,
) -> Result<Option<RgbaImage>, TimelineError> {
    if overlays.is_empty() || width == 0 || height == 0 {
        return Ok(None);
    }

    let safe_scale = scale.clamp(1e-3, 16.0);
    let mut evaluated_items: Vec<(&TrimPathOverlay, EvaluatedTrimPath)> = Vec::new();
    for overlay in overlays {
        if let Some(eval) =
            evaluate_trim_path_at_frame_rational(overlay, frame_index, rate, width, height)
        {
            evaluated_items.push((overlay, eval));
        }
    }
    if evaluated_items.is_empty() {
        return Ok(None);
    }

    let mut pixmap = Pixmap::new(width, height).ok_or_else(|| {
        TimelineError::Preview(format!(
            "パスのトリミング描画サイズが不正です: {width}x{height}"
        ))
    })?;

    for (overlay, eval) in evaluated_items {
        draw_trimmed_stroke(&mut pixmap, overlay, &eval, safe_scale);
        if eval.show_marker {
            draw_tip_marker(
                &mut pixmap,
                &overlay.marker,
                &eval,
                overlay.opacity,
                safe_scale,
                image_cache,
            )?;
        }
    }

    let mut rgba = Vec::with_capacity(pixmap.data().len());
    for px in pixmap.pixels() {
        let c = px.demultiply();
        rgba.extend_from_slice(&[c.red(), c.green(), c.blue(), c.alpha()]);
    }
    let img = RgbaImage::from_raw(width, height, rgba).ok_or_else(|| {
        TimelineError::Preview("パスのトリミング RGBA バッファの組み立てに失敗しました".to_string())
    })?;
    Ok(Some(img))
}

fn draw_trimmed_stroke(
    pixmap: &mut Pixmap,
    overlay: &TrimPathOverlay,
    eval: &EvaluatedTrimPath,
    scale: f64,
) {
    if eval.polyline.len() < 2 || eval.drawn_arc_length_px <= 1e-4 {
        return;
    }
    let Some([r, g, b, a]) = parse_trim_path_hex_rgba(&overlay.stroke_color_hex) else {
        return;
    };
    let effective_alpha = ((f64::from(a) / 255.0) * overlay.opacity).clamp(0.0, 1.0) as f32;
    if effective_alpha <= 1e-4 {
        return;
    }

    let mut pb = PathBuilder::new();
    let first = eval.polyline[0];
    pb.move_to(first.x as f32, first.y as f32);
    for pt in &eval.polyline[1..] {
        pb.line_to(pt.x as f32, pt.y as f32);
    }
    let Some(path) = pb.finish() else {
        return;
    };

    let mut paint = Paint {
        anti_alias: true,
        ..Paint::default()
    };
    paint.set_color(
        Color::from_rgba(
            f32::from(r) / 255.0,
            f32::from(g) / 255.0,
            f32::from(b) / 255.0,
            effective_alpha,
        )
        .unwrap_or(Color::WHITE),
    );

    let line_cap = match overlay.line_cap {
        TrimPathLineCap::Round => LineCap::Round,
        TrimPathLineCap::Butt => LineCap::Butt,
        TrimPathLineCap::Square => LineCap::Square,
    };
    let line_join = match overlay.line_join {
        TrimPathLineJoin::Round => LineJoin::Round,
        TrimPathLineJoin::Miter => LineJoin::Miter,
        TrimPathLineJoin::Bevel => LineJoin::Bevel,
    };
    let dash = if overlay.dashed && overlay.dash_length_px > 0.0 && overlay.dash_gap_px > 0.0 {
        StrokeDash::new(
            vec![
                (overlay.dash_length_px * scale).max(1.0) as f32,
                (overlay.dash_gap_px * scale).max(1.0) as f32,
            ],
            0.0,
        )
    } else {
        None
    };

    let stroke = Stroke {
        width: (overlay.stroke_width_px * scale).max(1.0) as f32,
        miter_limit: 4.0,
        line_cap,
        line_join,
        dash,
    };
    pixmap.stroke_path(&path, &paint, &stroke, Transform::identity(), None);
}

fn draw_tip_marker(
    pixmap: &mut Pixmap,
    marker: &TrimPathMarkerSpec,
    eval: &EvaluatedTrimPath,
    overlay_opacity: f64,
    scale: f64,
    image_cache: &mut HashMap<String, Pixmap>,
) -> Result<(), TimelineError> {
    let size_px = (marker.size_px * scale).max(2.0) as f32;
    let tip_x = eval.tip.x as f32;
    let tip_y = eval.tip.y as f32;
    let angle_deg = eval.marker_angle_rad.to_degrees() as f32;

    match marker.kind {
        TrimPathMarkerKind::None => Ok(()),
        TrimPathMarkerKind::Image => {
            let path_str = marker
                .image_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    TimelineError::Preview(
                        "先端印の画像ファイルパスが指定されていません".to_string(),
                    )
                })?;
            let marker_pixmap = load_cached_marker_pixmap(path_str, image_cache)?;
            let src_w = marker_pixmap.width() as f32;
            let src_h = marker_pixmap.height() as f32;
            let fit_scale = size_px / src_w.max(src_h).max(1.0);
            let transform = Transform::from_translate(-src_w * 0.5, -src_h * 0.5)
                .post_scale(fit_scale, fit_scale)
                .post_rotate(angle_deg)
                .post_translate(tip_x, tip_y);
            let paint = PixmapPaint {
                opacity: overlay_opacity.clamp(0.0, 1.0) as f32,
                quality: FilterQuality::Bilinear,
                ..PixmapPaint::default()
            };
            pixmap.draw_pixmap(0, 0, marker_pixmap.as_ref(), &paint, transform, None);
            Ok(())
        }
        TrimPathMarkerKind::Circle => {
            let transform = Transform::from_rotate(angle_deg).post_translate(tip_x, tip_y);
            let mut pb = PathBuilder::new();
            pb.push_circle(0.0, 0.0, size_px * 0.5);
            if let Some(path) = pb.finish() {
                fill_and_outline_marker_path(
                    pixmap,
                    &path,
                    marker,
                    overlay_opacity,
                    size_px,
                    transform,
                );
            }
            Ok(())
        }
        TrimPathMarkerKind::Arrow => {
            // 面積重心が正確に (0, 0) になる対称ダーツ型矢印（+X 方向が進行先頭）。
            let transform = Transform::from_rotate(angle_deg).post_translate(tip_x, tip_y);
            let mut pb = PathBuilder::new();
            pb.move_to(0.5333 * size_px, 0.0);
            pb.line_to(-0.3867 * size_px, -0.38 * size_px);
            pb.line_to(-0.1467 * size_px, 0.0);
            pb.line_to(-0.3867 * size_px, 0.38 * size_px);
            pb.close();
            if let Some(path) = pb.finish() {
                fill_and_outline_marker_path(
                    pixmap,
                    &path,
                    marker,
                    overlay_opacity,
                    size_px,
                    transform,
                );
            }
            Ok(())
        }
        TrimPathMarkerKind::Pin => {
            // 円形ヘッド＋進行先頭ポインタのマップピン（重心がほぼ (0, 0) になるバランス）。
            let transform = Transform::from_rotate(angle_deg).post_translate(tip_x, tip_y);
            let r = 0.34 * size_px;
            let cx = -0.10 * size_px;
            let mut pb = PathBuilder::new();
            pb.move_to(0.50 * size_px, 0.0);
            pb.quad_to(0.18 * size_px, -0.34 * size_px, cx, -r);
            pb.quad_to(cx - r, -r, cx - r, 0.0);
            pb.quad_to(cx - r, r, cx, r);
            pb.quad_to(0.18 * size_px, 0.34 * size_px, 0.50 * size_px, 0.0);
            pb.close();
            if let Some(path) = pb.finish() {
                fill_and_outline_marker_path(
                    pixmap,
                    &path,
                    marker,
                    overlay_opacity,
                    size_px,
                    transform,
                );
            }
            // 中央の白丸アクセント
            let mut dot = PathBuilder::new();
            dot.push_circle(cx, 0.0, 0.14 * size_px);
            if let Some(dot_path) = dot.finish() {
                let mut dot_paint = Paint {
                    anti_alias: true,
                    ..Paint::default()
                };
                dot_paint.set_color(
                    Color::from_rgba(1.0, 1.0, 1.0, overlay_opacity.clamp(0.0, 1.0) as f32)
                        .unwrap_or(Color::WHITE),
                );
                pixmap.fill_path(&dot_path, &dot_paint, FillRule::Winding, transform, None);
            }
            Ok(())
        }
    }
}

fn fill_and_outline_marker_path(
    pixmap: &mut Pixmap,
    path: &resvg::tiny_skia::Path,
    marker: &TrimPathMarkerSpec,
    overlay_opacity: f64,
    size_px: f32,
    transform: Transform,
) {
    if let Some([r, g, b, a]) = parse_trim_path_hex_rgba(&marker.color_hex) {
        let alpha = ((f64::from(a) / 255.0) * overlay_opacity).clamp(0.0, 1.0) as f32;
        if alpha > 1e-4 {
            let mut fill_paint = Paint {
                anti_alias: true,
                ..Paint::default()
            };
            fill_paint.set_color(
                Color::from_rgba(
                    f32::from(r) / 255.0,
                    f32::from(g) / 255.0,
                    f32::from(b) / 255.0,
                    alpha,
                )
                .unwrap_or(Color::WHITE),
            );
            pixmap.fill_path(path, &fill_paint, FillRule::Winding, transform, None);
        }
    }

    if let Some(ref border_hex) = marker.border_color_hex {
        if let Some([r, g, b, a]) = parse_trim_path_hex_rgba(border_hex) {
            let alpha = ((f64::from(a) / 255.0) * overlay_opacity).clamp(0.0, 1.0) as f32;
            if alpha > 1e-4 {
                let mut stroke_paint = Paint {
                    anti_alias: true,
                    ..Paint::default()
                };
                stroke_paint.set_color(
                    Color::from_rgba(
                        f32::from(r) / 255.0,
                        f32::from(g) / 255.0,
                        f32::from(b) / 255.0,
                        alpha,
                    )
                    .unwrap_or(Color::WHITE),
                );
                let stroke = Stroke {
                    width: (size_px * 0.08).clamp(1.0, 4.0),
                    line_cap: LineCap::Round,
                    line_join: LineJoin::Round,
                    ..Stroke::default()
                };
                pixmap.stroke_path(path, &stroke_paint, &stroke, transform, None);
            }
        }
    }
}

fn load_cached_marker_pixmap<'a>(
    path_str: &str,
    cache: &'a mut HashMap<String, Pixmap>,
) -> Result<&'a Pixmap, TimelineError> {
    if !cache.contains_key(path_str) {
        let img = image::open(path_str)
            .map_err(|err| {
                TimelineError::Preview(format!(
                    "先端印の画像ファイル '{path_str}' を読み込めませんでした: {err}"
                ))
            })?
            .to_rgba8();
        let pixmap = rgba_image_to_pixmap(&img).ok_or_else(|| {
            TimelineError::Preview(format!(
                "先端印の画像ファイル '{path_str}' の変換に失敗しました"
            ))
        })?;
        cache.insert(path_str.to_string(), pixmap);
    }
    Ok(cache.get(path_str).expect("marker pixmap inserted"))
}

fn rgba_image_to_pixmap(img: &RgbaImage) -> Option<Pixmap> {
    let mut pixmap = Pixmap::new(img.width(), img.height())?;
    let dst = pixmap.pixels_mut();
    for (dst_px, src_px) in dst.iter_mut().zip(img.pixels()) {
        let [r, g, b, a] = src_px.0;
        let a_u16 = u16::from(a);
        let pr = ((u16::from(r) * a_u16 + 127) / 255) as u8;
        let pg = ((u16::from(g) * a_u16 + 127) / 255) as u8;
        let pb = ((u16::from(b) * a_u16 + 127) / 255) as u8;
        *dst_px = PremultipliedColorU8::from_rgba(pr, pg, pb, a)
            .unwrap_or(PremultipliedColorU8::TRANSPARENT);
    }
    Some(pixmap)
}

fn composite_straight_rgba_over(dst: &mut RgbaImage, src: &RgbaImage) {
    let dst_raw = dst.as_mut();
    let src_raw = src.as_raw();
    debug_assert_eq!(dst_raw.len(), src_raw.len());
    for (d, s) in dst_raw
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(src_raw.as_chunks::<4>().0.iter())
    {
        let sa = f32::from(s[3]) / 255.0;
        if sa <= 0.0 {
            continue;
        }
        if sa >= 1.0 {
            d.copy_from_slice(s);
            continue;
        }
        let da = f32::from(d[3]) / 255.0;
        let out_a = sa + da * (1.0 - sa);
        if out_a <= 1e-6 {
            d.copy_from_slice(&[0, 0, 0, 0]);
            continue;
        }
        let inv_out = 1.0 / out_a;
        for c in 0..3 {
            let sr = f32::from(s[c]) / 255.0;
            let dr = f32::from(d[c]) / 255.0;
            let out_c = (sr * sa + dr * da * (1.0 - sa)) * inv_out;
            d[c] = (out_c.clamp(0.0, 1.0) * 255.0).round() as u8;
        }
        d[3] = (out_a.clamp(0.0, 1.0) * 255.0).round() as u8;
    }
}

/// FFmpeg 実書き出しへパスのトリミング＋先端追従印をフレーム単位の raw RGBA ストリームで供給するセッション。
#[cfg(unix)]
pub(crate) struct TrimPathFifoSession {
    fifo_dir: PathBuf,
    fifo_path: PathBuf,
    overlays: Vec<TrimPathOverlay>,
    preloaded_images: HashMap<String, Pixmap>,
    start_frame: u64,
    end_frame: u64,
    width: u32,
    height: u32,
    rate: RationalFps,
    scale: f64,
    cancel: Arc<AtomicBool>,
    handle: Option<JoinHandle<Result<(), String>>>,
}

#[cfg(unix)]
impl TrimPathFifoSession {
    pub(crate) fn prepare(
        overlays: &[TrimPathOverlay],
        width: u32,
        height: u32,
        rate: RationalFps,
        scale: f64,
    ) -> Result<Option<Self>, TimelineError> {
        let Some((start_frame, end_frame)) = trim_paths_active_frame_span_rational(overlays, rate)
        else {
            return Ok(None);
        };

        // FFmpeg 起動前にすべての差し替え印画像を検証・先読みし、不備を即座に検知する。
        let mut preloaded_images = HashMap::new();
        for overlay in overlays {
            if !overlay.enabled {
                continue;
            }
            if overlay.marker.kind == TrimPathMarkerKind::Image {
                let path_str = overlay
                    .marker
                    .image_path
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        TimelineError::Export(format!(
                            "パス '{}' の先端印画像パスが空です",
                            overlay.name
                        ))
                    })?;
                load_cached_marker_pixmap(path_str, &mut preloaded_images)
                    .map_err(|err| TimelineError::Export(err.to_string()))?;
            }
        }

        let seq = TRIM_PATH_FIFO_COUNTER.fetch_add(1, Ordering::Relaxed);
        let fifo_dir = std::env::temp_dir().join(format!(
            "shitateya_trim_path_fifo_{}_{}",
            std::process::id(),
            seq
        ));
        fs::create_dir_all(&fifo_dir).map_err(|err| {
            TimelineError::Export(format!(
                "パストリミング FIFO ディレクトリを作成できませんでした: {err}"
            ))
        })?;
        let fifo_path = fifo_dir.join("trim_paths.rgba");
        create_trim_path_fifo(&fifo_path).map_err(TimelineError::Export)?;

        Ok(Some(Self {
            fifo_dir,
            fifo_path,
            overlays: overlays.to_vec(),
            preloaded_images,
            start_frame,
            end_frame,
            width,
            height,
            rate,
            scale,
            cancel: Arc::new(AtomicBool::new(false)),
            handle: None,
        }))
    }

    pub(crate) fn fifo_path(&self) -> &Path {
        &self.fifo_path
    }

    pub(crate) fn start_feeders(&mut self) {
        let fifo_path = self.fifo_path.clone();
        let overlays = self.overlays.clone();
        let mut image_cache = std::mem::take(&mut self.preloaded_images);
        let start_frame = self.start_frame;
        let end_frame = self.end_frame;
        let width = self.width;
        let height = self.height;
        let rate = self.rate;
        let scale = self.scale;
        let cancel = Arc::clone(&self.cancel);
        let handle = thread::spawn(move || {
            feed_trim_paths_to_fifo(
                &fifo_path,
                &overlays,
                &mut image_cache,
                start_frame,
                end_frame,
                width,
                height,
                rate,
                scale,
                &cancel,
            )
        });
        self.handle = Some(handle);
    }

    pub(crate) fn finish(mut self, ffmpeg_succeeded: bool) -> Result<(), TimelineError> {
        self.cancel.store(true, Ordering::SeqCst);
        let _ = OpenOptions::new()
            .read(true)
            .write(true)
            .open(&self.fifo_path);
        let mut first_error: Option<String> = None;
        if let Some(handle) = self.handle.take() {
            match handle.join() {
                Ok(Ok(())) => {}
                Ok(Err(err)) => first_error = Some(err),
                Err(_) => {
                    first_error = Some("パストリミング供給スレッドが異常終了しました".to_string());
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
impl Drop for TrimPathFifoSession {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::SeqCst);
        let _ = OpenOptions::new()
            .read(true)
            .write(true)
            .open(&self.fifo_path);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
        let _ = fs::remove_dir_all(&self.fifo_dir);
    }
}

#[cfg(unix)]
fn create_trim_path_fifo(path: &Path) -> Result<(), String> {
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
            "パストリミング FIFO の作成に失敗しました: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(())
}

#[cfg(unix)]
#[allow(clippy::too_many_arguments)]
fn feed_trim_paths_to_fifo(
    fifo_path: &Path,
    overlays: &[TrimPathOverlay],
    image_cache: &mut HashMap<String, Pixmap>,
    start_frame: u64,
    end_frame: u64,
    width: u32,
    height: u32,
    rate: RationalFps,
    scale: f64,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let frame_bytes = (width as usize) * (height as usize) * 4;
    let transparent_frame = vec![0u8; frame_bytes];

    let fifo_file = File::create(fifo_path)
        .map_err(|err| format!("パストリミング FIFO を開けませんでした: {err}"))?;
    if cancel.load(Ordering::SeqCst) {
        return Ok(());
    }
    let mut writer = BufWriter::with_capacity(frame_bytes.min(4 * 1024 * 1024), fifo_file);

    // 末尾フレームまで確実に FFmpeg へ届けるため +1 余裕フレームも供給する。
    for frame_idx in start_frame..=end_frame {
        if cancel.load(Ordering::SeqCst) {
            return Ok(());
        }
        let write_result = match render_trim_paths_frame_rgba_rational(
            overlays,
            frame_idx,
            rate,
            width,
            height,
            scale,
            image_cache,
        ) {
            Ok(Some(img)) => writer.write_all(img.as_raw()),
            Ok(None) => writer.write_all(&transparent_frame),
            Err(err) => return Err(err.to_string()),
        };
        if let Err(err) = write_result {
            if cancel.load(Ordering::SeqCst) || err.kind() == std::io::ErrorKind::BrokenPipe {
                return Ok(());
            }
            return Err(format!("パストリミング FIFO 書き込み失敗: {err}"));
        }
    }

    let _ = writer.flush();
    Ok(())
}
