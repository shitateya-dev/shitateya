use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use image::codecs::png::{CompressionType, FilterType as PngFilterType, PngEncoder};
use image::imageops::{self, FilterType};
use image::{ColorType, ImageEncoder, ImageFormat, Rgba, RgbaImage};

use super::smooth_zoom_renderer::{render_smooth_zoom_frame, render_smooth_zoom_opaque_frame};
use super::subtitle_renderer::{composite_subtitle, render_subtitle_cue_rgba};
use crate::features::timeline::application::ports::TimelineFrameRendererPort;
use crate::features::timeline::domain::{
    fit_target_box, ActiveFrameLayer, ClipColorAdjustment, ClipFitMode, EffectKind,
    RenderedTimelineFrame, SmoothZoomMapping, SubtitleMotionPlan, TimelineError, TimelineFrameSpec,
};
use crate::media_binaries::{resolve_media_binary, MediaBinary};

struct CachedStillImage {
    path: PathBuf,
    file_len: u64,
    modified: Option<SystemTime>,
    image: Arc<RgbaImage>,
    is_opaque: bool,
}

static STILL_IMAGE_CACHE: Mutex<Option<CachedStillImage>> = Mutex::new(None);

/// Real timeline frame compositor backed by `image` and `ffmpeg` (for video
/// frame extraction). Composites all active visible photo/video layers at
/// `spec.time_ms` with keyframed transform, crop, color adjustments, and
/// visual effects into a PNG binary.
#[derive(Default)]
pub struct RealTimelineFrameRenderer;

fn load_still_cached(path: &Path) -> Option<(Arc<RgbaImage>, bool)> {
    let meta = fs::metadata(path).ok()?;
    let file_len = meta.len();
    let modified = meta.modified().ok();

    if let Ok(guard) = STILL_IMAGE_CACHE.lock() {
        if let Some(ref cached) = *guard {
            if cached.path == path && cached.file_len == file_len && cached.modified == modified {
                return Some((Arc::clone(&cached.image), cached.is_opaque));
            }
        }
    }

    let img = image::open(path).ok()?.to_rgba8();
    let is_opaque = img.pixels().all(|px| px[3] == 255);
    let arc_img = Arc::new(img);
    if let Ok(mut guard) = STILL_IMAGE_CACHE.lock() {
        *guard = Some(CachedStillImage {
            path: path.to_path_buf(),
            file_len,
            modified,
            image: Arc::clone(&arc_img),
            is_opaque,
        });
    }
    Some((arc_img, is_opaque))
}

impl TimelineFrameRendererPort for RealTimelineFrameRenderer {
    fn render_frame(
        &self,
        spec: &TimelineFrameSpec,
    ) -> Result<RenderedTimelineFrame, TimelineError> {
        let bg = parse_hex_rgba(&spec.background_hex).unwrap_or(Rgba([20, 21, 24, 255]));
        let mut canvas = RgbaImage::from_pixel(spec.width, spec.height, bg);
        let mut active_clip_ids = Vec::new();

        for layer in &spec.layers {
            if layer.smooth_zoom {
                let Some((raw_img, is_opaque)) = load_layer_frame_shared(layer) else {
                    continue;
                };
                let mapping = SmoothZoomMapping::compute(
                    raw_img.width(),
                    raw_img.height(),
                    spec.width,
                    spec.height,
                    layer.fit_mode,
                    &layer.transform,
                );
                let mut processed = if is_opaque {
                    render_smooth_zoom_opaque_frame(&raw_img, &mapping)
                } else {
                    render_smooth_zoom_frame(&raw_img, &mapping)
                };
                apply_color_adjustment(&mut processed, &layer.adjustment);
                processed = apply_visual_effects(processed, layer);
                composite_full_canvas(&mut canvas, &processed, layer.transform.opacity);
            } else {
                let Some(raw_img) = load_layer_frame(layer) else {
                    continue;
                };
                let mut processed = apply_crop_and_scale(raw_img, layer, spec.width, spec.height);
                apply_color_adjustment(&mut processed, &layer.adjustment);
                processed = apply_visual_effects(processed, layer);
                composite_layer(&mut canvas, &processed, layer);
            }
            active_clip_ids.push(layer.clip_id.clone());
        }

        for cue in &spec.subtitles {
            let subtitle = render_subtitle_cue_rgba(cue, spec.width, spec.height)?;
            let motion = SubtitleMotionPlan::for_cue(cue, spec.width, spec.height).at(spec.time_ms);
            composite_subtitle(&mut canvas, &subtitle, motion);
        }

        let mut cursor = Cursor::new(Vec::new());
        let encoder = PngEncoder::new_with_quality(
            &mut cursor,
            CompressionType::Fast,
            PngFilterType::NoFilter,
        );
        encoder
            .write_image(
                canvas.as_raw(),
                spec.width,
                spec.height,
                ColorType::Rgba8.into(),
            )
            .map_err(|err| TimelineError::Preview(format!("Failed to encode frame PNG: {err}")))?;

        Ok(RenderedTimelineFrame {
            project_id: spec.project_id.clone(),
            revision: spec.revision,
            time_ms: spec.time_ms,
            width: spec.width,
            height: spec.height,
            mime_type: "image/png".to_string(),
            bytes: cursor.into_inner(),
            active_clip_ids,
        })
    }
}

fn load_layer_frame_shared(layer: &ActiveFrameLayer) -> Option<(Arc<RgbaImage>, bool)> {
    let path = Path::new(&layer.source_path);
    if !path.is_file() {
        return None;
    }
    if layer.is_still_image {
        return load_still_cached(path);
    }
    load_layer_frame(layer).map(|img| (Arc::new(img), true))
}

fn load_layer_frame(layer: &ActiveFrameLayer) -> Option<RgbaImage> {
    let path = Path::new(&layer.source_path);
    if !path.is_file() {
        return None;
    }

    if layer.is_still_image {
        return image::open(path).ok().map(|img| img.to_rgba8());
    }

    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).ok()?;
    let sec = f64::from(layer.source_time_ms) / 1_000.0;
    let output = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-ss",
            &format!("{sec:.3}"),
            "-i",
            &layer.source_path,
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .ok()?;
    if output.status.success() && !output.stdout.is_empty() {
        return image::load_from_memory_with_format(&output.stdout, ImageFormat::Png)
            .ok()
            .map(|img| img.to_rgba8());
    }

    // Fallback to t=0 if seek went slightly past EOF
    let fallback = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-i",
            &layer.source_path,
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .ok()?;
    if fallback.status.success() && !fallback.stdout.is_empty() {
        return image::load_from_memory_with_format(&fallback.stdout, ImageFormat::Png)
            .ok()
            .map(|img| img.to_rgba8());
    }
    None
}

fn apply_crop_and_scale(
    src: RgbaImage,
    layer: &ActiveFrameLayer,
    canvas_w: u32,
    canvas_h: u32,
) -> RgbaImage {
    let (sw, sh) = src.dimensions();
    let tr = &layer.transform;

    let cropped = if tr.crop_x > 1e-4
        || tr.crop_y > 1e-4
        || tr.crop_width < 0.999_9
        || tr.crop_height < 0.999_9
    {
        let cx = ((f64::from(sw) * tr.crop_x).round() as u32).min(sw.saturating_sub(1));
        let cy = ((f64::from(sh) * tr.crop_y).round() as u32).min(sh.saturating_sub(1));
        let cw = ((f64::from(sw) * tr.crop_width).round().max(1.0) as u32).min(sw - cx);
        let ch = ((f64::from(sh) * tr.crop_height).round().max(1.0) as u32).min(sh - cy);
        imageops::crop_imm(&src, cx, cy, cw.max(1), ch.max(1)).to_image()
    } else {
        src
    };

    let (cw, ch) = cropped.dimensions();
    let (target_box_w, target_box_h) =
        fit_target_box(layer.fit_mode, canvas_w, canvas_h, tr.zoom, tr.rotation_deg);
    let scale_x = target_box_w / f64::from(cw.max(1));
    let scale_y = target_box_h / f64::from(ch.max(1));

    match layer.fit_mode {
        ClipFitMode::Cover => {
            let scale = scale_x.max(scale_y).clamp(0.01, 8.0);
            let dst_w = ((f64::from(cw) * scale).round().max(1.0) as u32).min(canvas_w * 4);
            let dst_h = ((f64::from(ch) * scale).round().max(1.0) as u32).min(canvas_h * 4);
            let resized = if dst_w == cw && dst_h == ch {
                cropped
            } else {
                imageops::resize(&cropped, dst_w, dst_h, FilterType::Triangle)
            };
            let crop_w = (target_box_w.round().max(1.0) as u32).min(resized.width());
            let crop_h = (target_box_h.round().max(1.0) as u32).min(resized.height());
            let crop_x = resized.width().saturating_sub(crop_w) / 2;
            let crop_y = resized.height().saturating_sub(crop_h) / 2;
            imageops::crop_imm(&resized, crop_x, crop_y, crop_w, crop_h).to_image()
        }
        ClipFitMode::Contain => {
            let scale = scale_x.min(scale_y).clamp(0.01, 8.0);
            let dst_w = ((f64::from(cw) * scale).round().max(1.0) as u32).min(canvas_w * 4);
            let dst_h = ((f64::from(ch) * scale).round().max(1.0) as u32).min(canvas_h * 4);
            if dst_w == cw && dst_h == ch {
                cropped
            } else {
                imageops::resize(&cropped, dst_w, dst_h, FilterType::Triangle)
            }
        }
    }
}

fn apply_color_adjustment(img: &mut RgbaImage, adj: &ClipColorAdjustment) {
    let neutral = adj.exposure.abs() < 1e-4
        && adj.contrast.abs() < 1e-4
        && adj.highlights.abs() < 1e-4
        && adj.shadows.abs() < 1e-4
        && adj.saturation.abs() < 1e-4
        && adj.temperature.abs() < 1e-4
        && adj.tint.abs() < 1e-4;
    if neutral {
        return;
    }

    let exp_mult = 2.0_f64.powf(adj.exposure * 0.5);
    let contrast_mult = 1.0 + adj.contrast * 0.6;
    let sat_mult = (1.0 + adj.saturation).max(0.0);

    for pixel in img.pixels_mut() {
        let mut r = f64::from(pixel[0]) / 255.0;
        let mut g = f64::from(pixel[1]) / 255.0;
        let mut b = f64::from(pixel[2]) / 255.0;

        r *= exp_mult;
        g *= exp_mult;
        b *= exp_mult;

        // Shadows / highlights lift
        let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        let shadow_lift = adj.shadows * 0.2 * (1.0 - luma).max(0.0);
        let highlight_shift = adj.highlights * 0.15 * luma.min(1.0);
        r += shadow_lift + highlight_shift;
        g += shadow_lift + highlight_shift;
        b += shadow_lift + highlight_shift;

        // Contrast around 0.5
        r = (r - 0.5) * contrast_mult + 0.5;
        g = (g - 0.5) * contrast_mult + 0.5;
        b = (b - 0.5) * contrast_mult + 0.5;

        // Saturation
        let l2 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = l2 + (r - l2) * sat_mult;
        g = l2 + (g - l2) * sat_mult;
        b = l2 + (b - l2) * sat_mult;

        // Temperature & tint
        r += adj.temperature * 0.12;
        b -= adj.temperature * 0.12;
        g += adj.tint * 0.10;

        pixel[0] = (r.clamp(0.0, 1.0) * 255.0).round() as u8;
        pixel[1] = (g.clamp(0.0, 1.0) * 255.0).round() as u8;
        pixel[2] = (b.clamp(0.0, 1.0) * 255.0).round() as u8;
    }
}

fn apply_visual_effects(mut img: RgbaImage, layer: &ActiveFrameLayer) -> RgbaImage {
    for effect in &layer.effects {
        match effect.kind {
            EffectKind::GaussianBlur if effect.intensity > 0.05 => {
                img = imageops::blur(&img, (effect.intensity as f32).clamp(0.1, 30.0));
            }
            EffectKind::Border if effect.intensity >= 1.0 => {
                let px = (effect.intensity.round() as u32).min(64);
                let color = effect
                    .color_hex
                    .as_deref()
                    .and_then(parse_hex_rgba)
                    .unwrap_or(Rgba([255, 255, 255, 255]));
                let mut framed =
                    RgbaImage::from_pixel(img.width() + px * 2, img.height() + px * 2, color);
                imageops::overlay(&mut framed, &img, i64::from(px), i64::from(px));
                img = framed;
            }
            EffectKind::Vignette if effect.intensity > 0.01 => {
                let (w, h) = img.dimensions();
                let cx = f64::from(w) * 0.5;
                let cy = f64::from(h) * 0.5;
                let max_r = (cx * cx + cy * cy).sqrt().max(1.0);
                for (x, y, px) in img.enumerate_pixels_mut() {
                    let dx = f64::from(x) - cx;
                    let dy = f64::from(y) - cy;
                    let dist = ((dx * dx + dy * dy).sqrt() / max_r).clamp(0.0, 1.0);
                    let factor = (1.0 - dist * dist * effect.intensity * 0.85).clamp(0.0, 1.0);
                    px[0] = (f64::from(px[0]) * factor).round() as u8;
                    px[1] = (f64::from(px[1]) * factor).round() as u8;
                    px[2] = (f64::from(px[2]) * factor).round() as u8;
                }
            }
            EffectKind::ChromaKey => {
                let key = effect
                    .color_hex
                    .as_deref()
                    .and_then(parse_hex_rgba)
                    .unwrap_or(Rgba([0, 255, 0, 255]));
                let threshold = effect.intensity * 442.0;
                for px in img.pixels_mut() {
                    let dr = f64::from(px[0]) - f64::from(key[0]);
                    let dg = f64::from(px[1]) - f64::from(key[1]);
                    let db = f64::from(px[2]) - f64::from(key[2]);
                    let dist = (dr * dr + dg * dg + db * db).sqrt();
                    if dist < threshold {
                        px[3] = 0;
                    }
                }
            }
            EffectKind::Glow if effect.intensity > 0.05 => {
                let radius = effect.secondary.unwrap_or(4.0).clamp(1.0, 18.0) as f32;
                let blurred = imageops::blur(&img, radius);
                let strength = effect.intensity.clamp(0.0, 1.0);
                for (px, bpx) in img.pixels_mut().zip(blurred.pixels()) {
                    for ch in 0..3 {
                        let a = f64::from(px[ch]) / 255.0;
                        let b = f64::from(bpx[ch]) / 255.0;
                        let screened = 1.0 - (1.0 - a) * (1.0 - b);
                        let mixed = a + (screened - a) * strength;
                        px[ch] = (mixed.clamp(0.0, 1.0) * 255.0).round() as u8;
                    }
                }
            }
            EffectKind::DropShadow if effect.intensity > 0.01 => {
                let offset = effect
                    .secondary
                    .unwrap_or(6.0)
                    .abs()
                    .clamp(2.0, 32.0)
                    .round() as u32;
                let shadow_alpha = (effect.intensity.clamp(0.0, 1.0) * 200.0).round() as u8;
                let mut shadowed = RgbaImage::from_pixel(
                    img.width() + offset,
                    img.height() + offset,
                    Rgba([0, 0, 0, 0]),
                );
                for y in 0..img.height() {
                    for x in 0..img.width() {
                        if img.get_pixel(x, y)[3] > 16 {
                            shadowed.put_pixel(
                                x + offset,
                                y + offset,
                                Rgba([0, 0, 0, shadow_alpha]),
                            );
                        }
                    }
                }
                imageops::overlay(&mut shadowed, &img, 0, 0);
                img = shadowed;
            }
            EffectKind::Speed
            | EffectKind::GaussianBlur
            | EffectKind::Border
            | EffectKind::Vignette
            | EffectKind::Glow
            | EffectKind::DropShadow => {}
        }
    }
    img
}

fn composite_full_canvas(canvas: &mut RgbaImage, src: &RgbaImage, opacity: f64) {
    let opacity = opacity.clamp(0.0, 1.0);
    if opacity <= 0.001 {
        return;
    }
    let w = canvas.width().min(src.width()) as usize;
    let h = canvas.height().min(src.height()) as usize;
    let cw = canvas.width() as usize;
    let sw = src.width() as usize;
    let dst_raw = canvas.as_mut();
    let src_raw = src.as_raw();
    let opaque_layer = opacity >= 0.999;

    for y in 0..h {
        let mut d_off = y * cw * 4;
        let mut s_off = y * sw * 4;
        for _ in 0..w {
            let sa = src_raw[s_off + 3];
            if sa == 0 {
                // 透明画素はスキップ
            } else if opaque_layer && sa == 255 {
                dst_raw[d_off] = src_raw[s_off];
                dst_raw[d_off + 1] = src_raw[s_off + 1];
                dst_raw[d_off + 2] = src_raw[s_off + 2];
                dst_raw[d_off + 3] = 255;
            } else {
                let mut dst_px = Rgba([
                    dst_raw[d_off],
                    dst_raw[d_off + 1],
                    dst_raw[d_off + 2],
                    dst_raw[d_off + 3],
                ]);
                let src_px = Rgba([src_raw[s_off], src_raw[s_off + 1], src_raw[s_off + 2], sa]);
                blend_pixel(&mut dst_px, src_px, opacity);
                dst_raw[d_off] = dst_px[0];
                dst_raw[d_off + 1] = dst_px[1];
                dst_raw[d_off + 2] = dst_px[2];
                dst_raw[d_off + 3] = dst_px[3];
            }
            d_off += 4;
            s_off += 4;
        }
    }
}

fn composite_layer(canvas: &mut RgbaImage, src: &RgbaImage, layer: &ActiveFrameLayer) {
    let (cw, ch) = canvas.dimensions();
    let (sw, sh) = src.dimensions();
    let opacity = layer.transform.opacity.clamp(0.0, 1.0);
    if opacity <= 0.001 {
        return;
    }

    let center_x = f64::from(cw) * 0.5 + layer.transform.pan_x * f64::from(cw);
    let center_y = f64::from(ch) * 0.5 + layer.transform.pan_y * f64::from(ch);
    let rot_rad = layer.transform.rotation_deg.to_radians();

    if rot_rad.abs() < 1e-3 {
        let origin_x = (center_x - f64::from(sw) * 0.5).round() as i64;
        let origin_y = (center_y - f64::from(sh) * 0.5).round() as i64;
        for sy in 0..sh {
            let dy = origin_y + i64::from(sy);
            if dy < 0 || dy >= i64::from(ch) {
                continue;
            }
            for sx in 0..sw {
                let dx = origin_x + i64::from(sx);
                if dx < 0 || dx >= i64::from(cw) {
                    continue;
                }
                blend_pixel(
                    canvas.get_pixel_mut(dx as u32, dy as u32),
                    *src.get_pixel(sx, sy),
                    opacity,
                );
            }
        }
    } else {
        // Inverse-mapped rotation around clip center
        let cos_r = rot_rad.cos();
        let sin_r = rot_rad.sin();
        let half_sw = f64::from(sw) * 0.5;
        let half_sh = f64::from(sh) * 0.5;
        let bound_r = (half_sw * half_sw + half_sh * half_sh).sqrt();
        let min_x = ((center_x - bound_r).floor() as i64).clamp(0, i64::from(cw)) as u32;
        let max_x = ((center_x + bound_r).ceil() as i64).clamp(0, i64::from(cw)) as u32;
        let min_y = ((center_y - bound_r).floor() as i64).clamp(0, i64::from(ch)) as u32;
        let max_y = ((center_y + bound_r).ceil() as i64).clamp(0, i64::from(ch)) as u32;

        for dy in min_y..max_y {
            let rel_y = f64::from(dy) - center_y;
            for dx in min_x..max_x {
                let rel_x = f64::from(dx) - center_x;
                let src_x = rel_x * cos_r + rel_y * sin_r + half_sw;
                let src_y = -rel_x * sin_r + rel_y * cos_r + half_sh;
                if src_x >= 0.0 && src_x < f64::from(sw) && src_y >= 0.0 && src_y < f64::from(sh) {
                    let px = *src.get_pixel(src_x as u32, src_y as u32);
                    blend_pixel(canvas.get_pixel_mut(dx, dy), px, opacity);
                }
            }
        }
    }
}

fn blend_pixel(dst: &mut Rgba<u8>, src: Rgba<u8>, opacity: f64) {
    let sa = (f64::from(src[3]) / 255.0) * opacity;
    if sa <= 0.001 {
        return;
    }
    let da = f64::from(dst[3]) / 255.0;
    let out_a = sa + da * (1.0 - sa);
    if out_a <= 1e-6 {
        return;
    }
    for ch in 0..3 {
        let sc = f64::from(src[ch]) / 255.0;
        let dc = f64::from(dst[ch]) / 255.0;
        let out_c = (sc * sa + dc * da * (1.0 - sa)) / out_a;
        dst[ch] = (out_c.clamp(0.0, 1.0) * 255.0).round() as u8;
    }
    dst[3] = (out_a.clamp(0.0, 1.0) * 255.0).round() as u8;
}

fn parse_hex_rgba(hex: &str) -> Option<Rgba<u8>> {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&clean[0..2], 16).ok()?;
    let g = u8::from_str_radix(&clean[2..4], 16).ok()?;
    let b = u8::from_str_radix(&clean[4..6], 16).ok()?;
    Some(Rgba([r, g, b, 255]))
}
