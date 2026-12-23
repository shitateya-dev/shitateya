//! Deterministic procedural renderer for scene composition overlays (`CinemaLetterbox`,
//! `FilmStripFrame`, and `SplitDivider`) producing transparent RGBA PNG images that
//! composite identically in both timeline preview stills and FFmpeg MP4 exports.

use std::io::Cursor;

use image::{ImageFormat, Rgba, RgbaImage};

use crate::features::presets::domain::{
    FilmStripEdge, PresetError, SceneOverlaySpec, SplitDividerOrientation,
};

/// Renders one or more declarative `SceneOverlaySpec` entries into a single transparent
/// RGBA PNG of size `(width, height)`.
pub fn render_scene_overlays_png(
    width: u32,
    height: u32,
    overlays: &[SceneOverlaySpec],
) -> Result<Vec<u8>, PresetError> {
    if width == 0 || height == 0 {
        return Err(PresetError::InvalidSpec(
            "Overlay canvas width and height must be positive".to_string(),
        ));
    }
    let mut canvas = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    for overlay in overlays {
        overlay.validate()?;
        match overlay {
            SceneOverlaySpec::CinemaLetterbox {
                aspect_ratio,
                color_hex,
                opacity,
            } => {
                draw_cinema_letterbox(&mut canvas, *aspect_ratio, color_hex, *opacity);
            }
            SceneOverlaySpec::FilmStripFrame {
                edge,
                bar_ratio,
                frame_color_hex,
                hole_color_hex,
                hole_count,
                border_px,
            } => {
                draw_film_strip_frame(
                    &mut canvas,
                    *edge,
                    *bar_ratio,
                    frame_color_hex,
                    hole_color_hex,
                    *hole_count,
                    *border_px,
                );
            }
            SceneOverlaySpec::SplitDivider {
                orientation,
                positions,
                thickness_px,
                color_hex,
            } => {
                draw_split_divider(
                    &mut canvas,
                    *orientation,
                    positions,
                    *thickness_px,
                    color_hex,
                );
            }
        }
    }

    let mut cursor = Cursor::new(Vec::new());
    canvas
        .write_to(&mut cursor, ImageFormat::Png)
        .map_err(|err| PresetError::Storage(format!("Failed to encode overlay PNG: {err}")))?;
    Ok(cursor.into_inner())
}

fn draw_cinema_letterbox(canvas: &mut RgbaImage, aspect_ratio: f64, color_hex: &str, opacity: f64) {
    let (w, h) = canvas.dimensions();
    let mut color = parse_hex_rgba(color_hex).unwrap_or(Rgba([0, 0, 0, 255]));
    color[3] = ((f64::from(color[3]) * opacity.clamp(0.0, 1.0)).round() as u32).min(255) as u8;

    let current_aspect = f64::from(w) / f64::from(h.max(1));
    if aspect_ratio > current_aspect + 1e-4 {
        let target_h = (f64::from(w) / aspect_ratio).round() as u32;
        let bar_h = h.saturating_sub(target_h) / 2;
        if bar_h > 0 {
            fill_rect_over(canvas, 0, 0, w, bar_h, color);
            fill_rect_over(canvas, 0, h.saturating_sub(bar_h), w, bar_h, color);
        }
    } else if aspect_ratio + 1e-4 < current_aspect {
        let target_w = (f64::from(h) * aspect_ratio).round() as u32;
        let bar_w = w.saturating_sub(target_w) / 2;
        if bar_w > 0 {
            fill_rect_over(canvas, 0, 0, bar_w, h, color);
            fill_rect_over(canvas, w.saturating_sub(bar_w), 0, bar_w, h, color);
        }
    }
}

fn draw_film_strip_frame(
    canvas: &mut RgbaImage,
    edge: FilmStripEdge,
    bar_ratio: f64,
    frame_color_hex: &str,
    hole_color_hex: &str,
    hole_count: u16,
    border_px: u16,
) {
    let (w, h) = canvas.dimensions();
    let frame_color = parse_hex_rgba(frame_color_hex).unwrap_or(Rgba([13, 13, 15, 255]));
    let hole_color = parse_hex_rgba(hole_color_hex).unwrap_or(Rgba([242, 239, 233, 255]));
    let accent_color = Rgba([
        frame_color[0].saturating_add(44),
        frame_color[1].saturating_add(44),
        frame_color[2].saturating_add(48),
        frame_color[3],
    ]);
    let holes = u32::from(hole_count.max(1));
    let border = u32::from(border_px);

    match edge {
        FilmStripEdge::TopBottom => {
            let max_bar_h = (h / 2).max(1);
            let min_bar_h = if max_bar_h >= 6 { 6 } else { 1 };
            let bar_h = ((f64::from(h) * bar_ratio).round() as u32).clamp(min_bar_h, max_bar_h);
            let bottom_y = h.saturating_sub(bar_h);

            // Top & bottom opaque 35mm film strips
            fill_rect_over(canvas, 0, 0, w, bar_h, frame_color);
            fill_rect_over(canvas, 0, bottom_y, w, bar_h, frame_color);

            // Subtle inner film frame rail lines
            if border > 0 {
                let rail_h = border.min(bar_h / 2).max(1);
                fill_rect_over(
                    canvas,
                    0,
                    bar_h.saturating_sub(rail_h),
                    w,
                    rail_h,
                    accent_color,
                );
                fill_rect_over(canvas, 0, bottom_y, w, rail_h, accent_color);
            }

            // Evenly spaced rounded-rectangle 35mm sprocket holes along top & bottom bars.
            // Constrain height relative to pitch-derived width (and vice versa) so perforations
            // stay crisply proportioned on both 16:9 landscape and 9:16 portrait canvases.
            let pitch = f64::from(w) / f64::from(holes);
            let max_hole_w = pitch * 0.80;
            let max_hole_h = f64::from(bar_h) * 0.82;
            if max_hole_w >= 3.0 && max_hole_h >= 3.0 {
                let raw_w = (pitch * 0.46).clamp(3.0, max_hole_w);
                let raw_h = (f64::from(bar_h) * 0.48).clamp(3.0, max_hole_h);
                let hole_w = raw_w.min(raw_h * 1.50).clamp(3.0, max_hole_w);
                let hole_h = raw_h.min(hole_w * 0.95).clamp(3.0, max_hole_h);
                let corner_r = (hole_w.min(hole_h) * 0.22).max(1.0);
                let top_center_y = f64::from(bar_h) * 0.48;
                let bottom_center_y = f64::from(bottom_y) + f64::from(bar_h) * 0.52;

                for idx in 0..holes {
                    let cx = (f64::from(idx) + 0.5) * pitch;
                    fill_rounded_rect_replace(
                        canvas,
                        cx - hole_w * 0.5,
                        top_center_y - hole_h * 0.5,
                        hole_w,
                        hole_h,
                        corner_r,
                        hole_color,
                    );
                    fill_rounded_rect_replace(
                        canvas,
                        cx - hole_w * 0.5,
                        bottom_center_y - hole_h * 0.5,
                        hole_w,
                        hole_h,
                        corner_r,
                        hole_color,
                    );
                }
            }
        }
        FilmStripEdge::LeftRight => {
            let max_bar_w = (w / 2).max(1);
            let min_bar_w = if max_bar_w >= 6 { 6 } else { 1 };
            let bar_w = ((f64::from(w) * bar_ratio).round() as u32).clamp(min_bar_w, max_bar_w);
            let right_x = w.saturating_sub(bar_w);

            fill_rect_over(canvas, 0, 0, bar_w, h, frame_color);
            fill_rect_over(canvas, right_x, 0, bar_w, h, frame_color);

            if border > 0 {
                let rail_w = border.min(bar_w / 2).max(1);
                fill_rect_over(
                    canvas,
                    bar_w.saturating_sub(rail_w),
                    0,
                    rail_w,
                    h,
                    accent_color,
                );
                fill_rect_over(canvas, right_x, 0, rail_w, h, accent_color);
            }

            let pitch = f64::from(h) / f64::from(holes);
            let max_hole_h = pitch * 0.80;
            let max_hole_w = f64::from(bar_w) * 0.82;
            if max_hole_h >= 3.0 && max_hole_w >= 3.0 {
                let raw_h = (pitch * 0.46).clamp(3.0, max_hole_h);
                let raw_w = (f64::from(bar_w) * 0.48).clamp(3.0, max_hole_w);
                let hole_h = raw_h.min(raw_w * 1.50).clamp(3.0, max_hole_h);
                let hole_w = raw_w.min(hole_h * 0.95).clamp(3.0, max_hole_w);
                let corner_r = (hole_w.min(hole_h) * 0.22).max(1.0);
                let left_center_x = f64::from(bar_w) * 0.48;
                let right_center_x = f64::from(right_x) + f64::from(bar_w) * 0.52;

                for idx in 0..holes {
                    let cy = (f64::from(idx) + 0.5) * pitch;
                    fill_rounded_rect_replace(
                        canvas,
                        left_center_x - hole_w * 0.5,
                        cy - hole_h * 0.5,
                        hole_w,
                        hole_h,
                        corner_r,
                        hole_color,
                    );
                    fill_rounded_rect_replace(
                        canvas,
                        right_center_x - hole_w * 0.5,
                        cy - hole_h * 0.5,
                        hole_w,
                        hole_h,
                        corner_r,
                        hole_color,
                    );
                }
            }
        }
    }
}

fn draw_split_divider(
    canvas: &mut RgbaImage,
    orientation: SplitDividerOrientation,
    positions: &[f64],
    thickness_px: u16,
    color_hex: &str,
) {
    let (w, h) = canvas.dimensions();
    let color = parse_hex_rgba(color_hex).unwrap_or(Rgba([13, 13, 15, 255]));
    let thick = u32::from(thickness_px.max(1));
    let half = thick / 2;

    match orientation {
        SplitDividerOrientation::Horizontal => {
            for &pos in positions {
                let center_y = (f64::from(h) * pos).round() as u32;
                let y0 = center_y.saturating_sub(half);
                fill_rect_over(canvas, 0, y0, w, thick, color);
            }
        }
        SplitDividerOrientation::Vertical => {
            for &pos in positions {
                let center_x = (f64::from(w) * pos).round() as u32;
                let x0 = center_x.saturating_sub(half);
                fill_rect_over(canvas, x0, 0, thick, h, color);
            }
        }
    }
}

fn fill_rect_over(canvas: &mut RgbaImage, x0: u32, y0: u32, rw: u32, rh: u32, src: Rgba<u8>) {
    let (w, h) = canvas.dimensions();
    let x_end = x0.saturating_add(rw).min(w);
    let y_end = y0.saturating_add(rh).min(h);
    for y in y0..y_end {
        for x in x0..x_end {
            blend_over(canvas.get_pixel_mut(x, y), src);
        }
    }
}

fn fill_rounded_rect_replace(
    canvas: &mut RgbaImage,
    rx: f64,
    ry: f64,
    rw: f64,
    rh: f64,
    radius: f64,
    color: Rgba<u8>,
) {
    let (w, h) = canvas.dimensions();
    let r = radius.clamp(0.0, (rw.min(rh) * 0.5).max(0.0));
    let min_x = (rx.floor() as i64).clamp(0, i64::from(w)) as u32;
    let max_x = ((rx + rw).ceil() as i64).clamp(0, i64::from(w)) as u32;
    let min_y = (ry.floor() as i64).clamp(0, i64::from(h)) as u32;
    let max_y = ((ry + rh).ceil() as i64).clamp(0, i64::from(h)) as u32;

    let inner_left = rx + r;
    let inner_right = rx + rw - r;
    let inner_top = ry + r;
    let inner_bottom = ry + rh - r;
    let r_sq = r * r;

    for y in min_y..max_y {
        let py = f64::from(y) + 0.5;
        for x in min_x..max_x {
            let px = f64::from(x) + 0.5;
            if px < rx || px > rx + rw || py < ry || py > ry + rh {
                continue;
            }
            let cx = px.clamp(inner_left, inner_right);
            let cy = py.clamp(inner_top, inner_bottom);
            let dx = px - cx;
            let dy = py - cy;
            if dx * dx + dy * dy <= r_sq + 1e-6 {
                canvas.put_pixel(x, y, color);
            }
        }
    }
}

fn blend_over(dst: &mut Rgba<u8>, src: Rgba<u8>) {
    let sa = f64::from(src[3]) / 255.0;
    if sa <= 0.0 {
        return;
    }
    if sa >= 0.999 {
        *dst = src;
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

fn parse_hex_rgba(raw: &str) -> Option<Rgba<u8>> {
    let clean = raw.trim().trim_start_matches('#');
    if !clean.is_ascii() || (clean.len() != 6 && clean.len() != 8) {
        return None;
    }
    let r = u8::from_str_radix(&clean[0..2], 16).ok()?;
    let g = u8::from_str_radix(&clean[2..4], 16).ok()?;
    let b = u8::from_str_radix(&clean[4..6], 16).ok()?;
    let a = if clean.len() == 8 {
        u8::from_str_radix(&clean[6..8], 16).ok()?
    } else {
        255
    };
    Some(Rgba([r, g, b, a]))
}
