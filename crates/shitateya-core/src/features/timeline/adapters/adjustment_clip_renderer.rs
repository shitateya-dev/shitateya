use image::imageops::{self, FilterType};
use image::{Rgba, RgbaImage};

use super::styled_transition_renderer::apply_film_burn_grain;
use crate::features::timeline::domain::{
    vignette_angle_for_intensity, AdjustmentClip, TransitionStyle, MAX_ADJUSTMENT_ZOOM,
    MIN_ADJUSTMENT_ZOOM,
};

#[inline]
fn finite_or(value: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        value
    } else {
        fallback
    }
}

#[derive(Debug, Clone, Copy, Default)]
struct ColorBalanceParams {
    rs: f64,
    gs: f64,
    bs: f64,
    rm: f64,
    gm: f64,
    bm: f64,
    rh: f64,
    gh: f64,
    bh: f64,
}

impl ColorBalanceParams {
    fn shadows(rs: f64, gs: f64, bs: f64) -> Self {
        Self {
            rs,
            gs,
            bs,
            ..Self::default()
        }
    }
}

/// Applies one active global `AdjustmentClip` to the composited video canvas in the
/// exact same effect order and mathematical formulation as FFmpeg export
/// (`append_adjustment_clip_filters` in `domain/render_plan.rs`):
///
/// 1. Zoom (`scale` bilinear + center `crop`/`pad`)
/// 2. Color adjustment (`eq` + `colorbalance`)
/// 3. Gaussian blur (`gblur`, scaled by `preview_scale`)
/// 4. Light leak (`eq` + `colorbalance`)
/// 5. RGB glitch shift (`rgbashift`, scaled by `preview_scale`)
/// 6. Vignette (`vignette` `cos^4` falloff in BT.601 YUV)
/// 7. Flash (`eq` + optional tinted `colorbalance`)
/// 8. Transition style (if set)
pub(super) fn apply_adjustment_clip(
    mut img: RgbaImage,
    adj: &AdjustmentClip,
    time_ms: u32,
    preview_scale: f64,
) -> RgbaImage {
    if !adj.enabled || adj.is_neutral() {
        return img;
    }

    let safe_scale = if preview_scale.is_finite() && preview_scale > 0.0 {
        preview_scale
    } else {
        1.0
    };

    // 1. Zoom
    let safe_zoom = if adj.zoom.is_finite() {
        adj.zoom.clamp(MIN_ADJUSTMENT_ZOOM, MAX_ADJUSTMENT_ZOOM)
    } else {
        1.0
    };
    img = apply_zoom(img, safe_zoom, safe_scale);

    // 2. Color adjustment (FFmpeg `eq` + `colorbalance`, matching `domain/render_plan.rs`)
    let ca = &adj.color_adjustment;
    let exposure = finite_or(ca.exposure, 0.0);
    let contrast_in = finite_or(ca.contrast, 0.0);
    let highlights = finite_or(ca.highlights, 0.0);
    let shadows = finite_or(ca.shadows, 0.0);
    let saturation_in = finite_or(ca.saturation, 0.0);
    let temperature = finite_or(ca.temperature, 0.0);
    let tint = finite_or(ca.tint, 0.0);
    let eq_active = exposure.abs() >= 1e-4
        || contrast_in.abs() >= 1e-4
        || highlights.abs() >= 1e-4
        || shadows.abs() >= 1e-4
        || saturation_in.abs() >= 1e-4;
    if eq_active {
        let brightness = (exposure * 0.12 + shadows * 0.08 - highlights * 0.04).clamp(-1.0, 1.0);
        let contrast = (1.0 + contrast_in * 0.5).clamp(0.1, 3.0);
        let saturation = (1.0 + saturation_in).clamp(0.0, 3.0);
        let gamma = (1.0 + shadows * 0.25 - highlights * 0.15).clamp(0.1, 3.0);
        apply_ffmpeg_eq(&mut img, brightness, contrast, saturation, gamma);
    }
    if temperature.abs() >= 1e-4 || tint.abs() >= 1e-4 {
        let rs = (temperature * 0.25).clamp(-1.0, 1.0);
        let bs = (-temperature * 0.25).clamp(-1.0, 1.0);
        let gs = (tint * 0.25).clamp(-1.0, 1.0);
        apply_ffmpeg_colorbalance(&mut img, ColorBalanceParams::shadows(rs, gs, bs));
    }

    // 3. Gaussian blur (radius scaled proportionally by safe_scale)
    if adj.gaussian_blur_sigma.is_finite() && adj.gaussian_blur_sigma > 0.01 {
        let safe_sigma = adj.gaussian_blur_sigma.clamp(0.0, 50.0);
        img = apply_scaled_blur(img, safe_sigma, safe_scale);
    }

    // 4. Light leak (`eq` + `colorbalance` with shadows + red highlights)
    if adj.light_leak_intensity.is_finite() && adj.light_leak_intensity > 0.01 {
        let leak = adj.light_leak_intensity.clamp(0.0, 1.0);
        let (rs, gs, bs) = hex_to_colorbalance_deltas(
            adj.light_leak_color_hex.as_deref().unwrap_or("#ffb347"),
            (0.45 * leak).clamp(0.1, 0.7),
        );
        let br = (0.22 * leak).clamp(0.05, 0.45);
        let sat = (1.0 + 0.25 * leak).clamp(1.0, 2.0);
        apply_ffmpeg_eq(&mut img, br, 1.0, sat, 1.0);
        apply_ffmpeg_colorbalance(
            &mut img,
            ColorBalanceParams {
                rs,
                gs,
                bs,
                rh: rs,
                ..ColorBalanceParams::default()
            },
        );
    }

    // 5. RGB glitch chromatic shift (`rgbashift=rh=s:bh=-s:gv=v:edge=smear`)
    if adj.rgb_glitch_px.is_finite() && adj.rgb_glitch_px >= 1.0 {
        let full_shift = (adj.rgb_glitch_px.round() as i32).clamp(1, 60);
        let full_vshift = (full_shift / 3).max(1);
        let shift = (f64::from(full_shift) * safe_scale).round() as i32;
        let vshift = (f64::from(full_vshift) * safe_scale).round() as i32;
        if shift != 0 || vshift != 0 {
            img = apply_ffmpeg_rgbashift(&img, shift, -shift, vshift);
        }
    }

    // 6. Vignette (`format=rgb24,vignette=angle=...:dither=0,format=rgba`) using the same
    // shared `vignette_angle_for_intensity` RGB cos^4 curve as clip-level `EffectKind::Vignette`.
    if adj.vignette_intensity.is_finite() && adj.vignette_intensity > 0.01 {
        let angle = vignette_angle_for_intensity(adj.vignette_intensity);
        apply_ffmpeg_vignette_rgb(&mut img, angle);
    }

    // 7. Flash (`eq=brightness=...` + optional tint)
    if adj.flash_intensity.is_finite() && adj.flash_intensity > 0.01 {
        let flash = adj.flash_intensity.clamp(0.0, 1.0);
        let br = (flash * 0.75).clamp(0.05, 0.90);
        apply_ffmpeg_eq(&mut img, br, 1.0, 1.0, 1.0);
        if let Some(ref hex) = adj.flash_color_hex {
            let norm = normalize_hex_arg(Some(hex), "#ffffff");
            if !norm.eq_ignore_ascii_case("#ffffff") {
                let (rs, gs, bs) = hex_to_colorbalance_deltas(&norm, flash * 0.35);
                apply_ffmpeg_colorbalance(&mut img, ColorBalanceParams::shadows(rs, gs, bs));
            }
        }
    }

    // 8. Transition style (if attached to the adjustment clip)
    if let Some(style) = adj.transition_style {
        img = apply_adjustment_transition_style(img, adj, style, time_ms, safe_scale);
    }

    img
}

fn apply_zoom(img: RgbaImage, zoom: f64, preview_scale: f64) -> RgbaImage {
    let (w, h) = img.dimensions();
    let full_res = preview_scale >= 0.999;
    if zoom > 1.001 {
        let target_w = (f64::from(w) * zoom).max(f64::from(w));
        let target_h = (f64::from(h) * zoom).max(f64::from(h));
        let zw = if full_res {
            round_even_px(target_w)
        } else {
            (target_w.round().max(f64::from(w))) as u32
        };
        let zh = if full_res {
            round_even_px(target_h)
        } else {
            (target_h.round().max(f64::from(h))) as u32
        };
        let scaled = imageops::resize(&img, zw, zh, FilterType::Triangle);
        let crop_x = zw.saturating_sub(w) / 2;
        let crop_y = zh.saturating_sub(h) / 2;
        imageops::crop_imm(&scaled, crop_x, crop_y, w, h).to_image()
    } else if zoom < 0.999 {
        let min_dim = (16.0 * preview_scale).max(2.0);
        let target_w = (f64::from(w) * zoom).clamp(min_dim, f64::from(w));
        let target_h = (f64::from(h) * zoom).clamp(min_dim, f64::from(h));
        let zw = if full_res {
            round_even_px(target_w)
        } else {
            (target_w.round().max(2.0)) as u32
        };
        let zh = if full_res {
            round_even_px(target_h)
        } else {
            (target_h.round().max(2.0)) as u32
        };
        let scaled = imageops::resize(&img, zw, zh, FilterType::Triangle);
        let mut padded = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 255]));
        let pad_x = i64::from(w.saturating_sub(zw) / 2);
        let pad_y = i64::from(h.saturating_sub(zh) / 2);
        imageops::overlay(&mut padded, &scaled, pad_x, pad_y);
        padded
    } else {
        img
    }
}

fn apply_scaled_blur(img: RgbaImage, full_sigma: f64, preview_scale: f64) -> RgbaImage {
    let scaled_sigma = full_sigma * preview_scale;
    if scaled_sigma > 0.05 {
        imageops::blur(&img, (scaled_sigma as f32).clamp(0.1, 50.0))
    } else {
        img
    }
}

/// Builds the exact 256-entry plane LUT used by FFmpeg `libavfilter/vf_eq.c`:
/// - When `gamma == 1.0`, `vf_eq` uses fixed-point `process_c`:
///   `c = (int)(contrast * 4096)`,
///   `b = ((int)(100.0 * brightness + 100.0) * 511) / 200 - 128 - c / 32`,
///   `pel = ((src * c) >> 12) + b`.
/// - Otherwise `vf_eq` builds the gamma LUT on `[0, 1]`.
fn build_vf_eq_lut(contrast: f64, brightness: f64, gamma: f64) -> [f64; 256] {
    let mut lut = [0.0_f64; 256];
    let identity =
        (contrast - 1.0).abs() <= 1e-6 && brightness.abs() <= 1e-6 && (gamma - 1.0).abs() <= 1e-6;
    if identity {
        for (i, slot) in lut.iter_mut().enumerate() {
            *slot = i as f64;
        }
        return lut;
    }

    if (gamma - 1.0).abs() <= 1e-6 {
        let c = (contrast * 4096.0) as i32;
        let b = (((100.0 * brightness + 100.0) as i32) * 511) / 200 - 128 - (c / 32);
        for (i, slot) in lut.iter_mut().enumerate() {
            let pel = (((i as i32) * c) >> 12) + b;
            *slot = f64::from(pel.clamp(0, 255));
        }
    } else {
        let inv_gamma = 1.0 / gamma;
        for (i, slot) in lut.iter_mut().enumerate() {
            let v = (((i as f64 / 255.0) - 0.5) * contrast + 0.5 + brightness).clamp(0.0, 1.0);
            *slot = (v.powf(inv_gamma) * 255.0).round().clamp(0.0, 255.0);
        }
    }
    lut
}

/// Matches FFmpeg `vf_eq` operating on BT.601 limited-range YUV (`yuva444p` / `yuv420p`).
fn apply_ffmpeg_eq(
    img: &mut RgbaImage,
    brightness: f64,
    contrast: f64,
    saturation: f64,
    gamma: f64,
) {
    let y_lut = build_vf_eq_lut(contrast, brightness, gamma);
    let uv_lut = build_vf_eq_lut(saturation, 0.0, 1.0);

    for px in img.pixels_mut() {
        let (y, u, v) = rgb_to_yuv601_tv(px[0], px[1], px[2]);
        let y2 = y_lut[y.round().clamp(0.0, 255.0) as usize];
        let u2 = uv_lut[u.round().clamp(0.0, 255.0) as usize];
        let v2 = uv_lut[v.round().clamp(0.0, 255.0) as usize];
        let (r, g, b) = yuv601_tv_to_rgb(y2, u2, v2);
        px[0] = r;
        px[1] = g;
        px[2] = b;
    }
}

/// Matches FFmpeg `vf_colorbalance` (RGB shadows / midtones / highlights with `a = 0.25`,
/// `b = 0.333`, `scale = 0.7`, and lightness `l = (max(r, g, b) + min(r, g, b)) / 255.0`).
fn apply_ffmpeg_colorbalance(img: &mut RgbaImage, params: ColorBalanceParams) {
    const A: f64 = 0.25;
    const B: f64 = 0.333;
    const SCALE: f64 = 0.7;

    for px in img.pixels_mut() {
        let r_u8 = px[0];
        let g_u8 = px[1];
        let b_u8 = px[2];
        let max_c = r_u8.max(g_u8).max(b_u8);
        let min_c = r_u8.min(g_u8).min(b_u8);
        let l = (f64::from(max_c) + f64::from(min_c)) / 255.0;

        let ws = ((l - B) / (-A) + 0.5).clamp(0.0, 1.0) * SCALE;
        let wm = ((l - B) / A + 0.5).clamp(0.0, 1.0)
            * ((l + B - 1.0) / (-A) + 0.5).clamp(0.0, 1.0)
            * SCALE;
        let wh = ((l + B - 1.0) / A + 0.5).clamp(0.0, 1.0) * SCALE;

        let r = f64::from(r_u8) / 255.0 + params.rs * ws + params.rm * wm + params.rh * wh;
        let g = f64::from(g_u8) / 255.0 + params.gs * ws + params.gm * wm + params.gh * wh;
        let b = f64::from(b_u8) / 255.0 + params.bs * ws + params.bm * wm + params.bh * wh;

        px[0] = (r.clamp(0.0, 1.0) * 255.0).round() as u8;
        px[1] = (g.clamp(0.0, 1.0) * 255.0).round() as u8;
        px[2] = (b.clamp(0.0, 1.0) * 255.0).round() as u8;
    }
}

/// Matches FFmpeg `rgbashift=rh={rh}:bh={bh}:gv={gv}:edge=smear`.
fn apply_ffmpeg_rgbashift(src: &RgbaImage, rh: i32, bh: i32, gv: i32) -> RgbaImage {
    let (w, h) = src.dimensions();
    if w == 0 || h == 0 {
        return src.clone();
    }
    let max_x = (w - 1) as i32;
    let max_y = (h - 1) as i32;
    let w_usize = w as usize;
    let src_raw = src.as_raw();
    let mut dst = RgbaImage::new(w, h);
    let dst_raw = dst.as_mut();

    for y in 0..h {
        let gy = (y as i32 - gv).clamp(0, max_y) as usize;
        let row_off = y as usize * w_usize;
        let gy_row_off = gy * w_usize;
        for x in 0..w {
            let rx = (x as i32 - rh).clamp(0, max_x) as usize;
            let bx = (x as i32 - bh).clamp(0, max_x) as usize;
            let dst_idx = (row_off + x as usize) * 4;
            let r_idx = (row_off + rx) * 4;
            let g_idx = (gy_row_off + x as usize) * 4;
            let b_idx = (row_off + bx) * 4;

            dst_raw[dst_idx] = src_raw[r_idx];
            dst_raw[dst_idx + 1] = src_raw[g_idx + 1];
            dst_raw[dst_idx + 2] = src_raw[b_idx + 2];
            dst_raw[dst_idx + 3] = src_raw[dst_idx + 3];
        }
    }
    dst
}

/// Matches FFmpeg `format=rgb24,vignette=angle={angle}:dither=0,format=rgba`
/// (`cos^4(angle * dnorm)` directly in RGB, preserving alpha).
fn apply_ffmpeg_vignette_rgb(img: &mut RgbaImage, angle: f64) {
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return;
    }
    let x0 = f64::from(w) * 0.5;
    let y0 = f64::from(h) * 0.5;
    let dmax = x0.hypot(y0).max(1.0);
    let angle_div_dmax = angle / dmax;

    for (x, y, px) in img.enumerate_pixels_mut() {
        let dx = f64::from(x) - x0;
        let dy = f64::from(y) - y0;
        let theta = (dx.hypot(dy) * angle_div_dmax).min(std::f64::consts::FRAC_PI_2);
        let c = theta.cos();
        let factor = c * c * c * c;
        px[0] = (f64::from(px[0]) * factor).round().clamp(0.0, 255.0) as u8;
        px[1] = (f64::from(px[1]) * factor).round().clamp(0.0, 255.0) as u8;
        px[2] = (f64::from(px[2]) * factor).round().clamp(0.0, 255.0) as u8;
    }
}

/// Matches FFmpeg `vignette=angle={angle}` operating in BT.601 YUV (`cos^4(angle * dnorm)`),
/// used by FilmBurn transition style.
fn apply_ffmpeg_vignette_yuv(img: &mut RgbaImage, angle: f64, trailing_flash_br: Option<f64>) {
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return;
    }
    let flash_y_lut = trailing_flash_br.map(|br| build_vf_eq_lut(1.0, br, 1.0));
    let x0 = f64::from(w) * 0.5;
    let y0 = f64::from(h) * 0.5;
    let dmax = x0.hypot(y0).max(1.0);

    for (x, y, px) in img.enumerate_pixels_mut() {
        let dx = f64::from(x) - x0;
        let dy = f64::from(y) - y0;
        let dnorm = dx.hypot(dy) / dmax;
        let factor = if dnorm > 1.0 {
            0.0
        } else {
            let c = (angle * dnorm).cos();
            let c2 = c * c;
            c2 * c2
        };
        let (yv, uv, vv) = rgb_to_yuv601_tv(px[0], px[1], px[2]);
        let mut y2 = (yv * factor).clamp(0.0, 255.0);
        if let Some(ref lut) = flash_y_lut {
            y2 = lut[y2.round().clamp(0.0, 255.0) as usize];
        }
        let u2 = ((uv - 128.0) * factor + 128.0).clamp(0.0, 255.0);
        let v2 = ((vv - 128.0) * factor + 128.0).clamp(0.0, 255.0);
        let (r, g, b) = yuv601_tv_to_rgb(y2, u2, v2);
        px[0] = r;
        px[1] = g;
        px[2] = b;
    }
}

fn apply_adjustment_transition_style(
    mut img: RgbaImage,
    adj: &AdjustmentClip,
    style: TransitionStyle,
    time_ms: u32,
    preview_scale: f64,
) -> RgbaImage {
    match style {
        TransitionStyle::CrossDissolve => apply_scaled_blur(img, 1.50, preview_scale),
        TransitionStyle::DipBlack => {
            apply_ffmpeg_eq(&mut img, -0.650, 1.0, 1.0, 1.0);
            img
        }
        TransitionStyle::WhiteFlash => {
            apply_ffmpeg_eq(&mut img, 0.550, 1.0, 1.0, 1.0);
            img
        }
        TransitionStyle::WhipZoomIn => {
            img = apply_zoom(img, 1.35, preview_scale);
            apply_scaled_blur(img, 8.00, preview_scale)
        }
        TransitionStyle::WhipZoomOut => {
            img = apply_zoom(img, 1.20, preview_scale);
            apply_scaled_blur(img, 6.00, preview_scale)
        }
        TransitionStyle::Spin => {
            let dur_sec = (f64::from(adj.duration_ms) / 1_000.0).max(0.04);
            let elapsed_sec = f64::from(time_ms.saturating_sub(adj.start_ms)) / 1_000.0;
            let progress = (elapsed_sec / dur_sec).clamp(0.0, 1.0);
            let angle_rad = 0.35 * (progress * std::f64::consts::PI).sin();
            if angle_rad.abs() > 1e-4 {
                img = rotate_same_canvas(&img, angle_rad);
            }
            apply_scaled_blur(img, 5.00, preview_scale)
        }
        TransitionStyle::BlurDissolve => apply_scaled_blur(img, 14.00, preview_scale),
        TransitionStyle::LightLeak => {
            apply_ffmpeg_eq(&mut img, 0.220, 1.0, 1.250, 1.0);
            apply_ffmpeg_colorbalance(
                &mut img,
                ColorBalanceParams {
                    rs: 0.350,
                    gs: 0.140,
                    bs: -0.220,
                    rh: 0.350,
                    ..ColorBalanceParams::default()
                },
            );
            img
        }
        TransitionStyle::GlitchRgb => {
            let shift = (12.0 * preview_scale).round() as i32;
            let vshift = (4.0 * preview_scale).round() as i32;
            if shift != 0 || vshift != 0 {
                apply_ffmpeg_rgbashift(&img, shift, -shift, vshift)
            } else {
                img
            }
        }
        TransitionStyle::FilmBurn => {
            apply_ffmpeg_eq(&mut img, 0.280, 1.200, 1.300, 1.0);
            apply_ffmpeg_colorbalance(
                &mut img,
                ColorBalanceParams {
                    rs: 0.450,
                    gs: 0.080,
                    bs: -0.300,
                    rh: 0.450,
                    ..ColorBalanceParams::default()
                },
            );
            apply_film_burn_grain(&mut img, 5);
            apply_ffmpeg_vignette_yuv(&mut img, 1.100, None);
            img
        }
        TransitionStyle::AngledWipe => {
            img = apply_scaled_blur(img, 4.00, preview_scale);
            apply_ffmpeg_eq(&mut img, 0.120, 1.0, 1.0, 1.0);
            img
        }
    }
}

fn rotate_same_canvas(src: &RgbaImage, angle_rad: f64) -> RgbaImage {
    let (w, h) = src.dimensions();
    let mut dst = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 255]));
    let cx = f64::from(w) * 0.5;
    let cy = f64::from(h) * 0.5;
    let cos_r = angle_rad.cos();
    let sin_r = angle_rad.sin();

    for dy in 0..h {
        let rel_y = f64::from(dy) + 0.5 - cy;
        for dx in 0..w {
            let rel_x = f64::from(dx) + 0.5 - cx;
            let sx = rel_x * cos_r + rel_y * sin_r + cx;
            let sy = -rel_x * sin_r + rel_y * cos_r + cy;
            if sx >= 0.0 && sx < f64::from(w) && sy >= 0.0 && sy < f64::from(h) {
                dst.put_pixel(dx, dy, *src.get_pixel(sx as u32, sy as u32));
            }
        }
    }
    dst
}

#[inline]
fn rgb_to_yuv601_tv(r: u8, g: u8, b: u8) -> (f64, f64, f64) {
    let rf = f64::from(r);
    let gf = f64::from(g);
    let bf = f64::from(b);
    let y = 16.0 + (0.256_788 * rf + 0.504_129 * gf + 0.097_906 * bf);
    let u = 128.0 + (-0.148_223 * rf - 0.290_993 * gf + 0.439_216 * bf);
    let v = 128.0 + (0.439_216 * rf - 0.367_788 * gf - 0.071_427 * bf);
    (y, u, v)
}

#[inline]
fn yuv601_tv_to_rgb(y: f64, u: f64, v: f64) -> (u8, u8, u8) {
    let yp = y - 16.0;
    let up = u - 128.0;
    let vp = v - 128.0;
    let r = (1.164_383 * yp + 1.596_027 * vp).round().clamp(0.0, 255.0) as u8;
    let g = (1.164_383 * yp - 0.391_762 * up - 0.812_968 * vp)
        .round()
        .clamp(0.0, 255.0) as u8;
    let b = (1.164_383 * yp + 2.017_232 * up).round().clamp(0.0, 255.0) as u8;
    (r, g, b)
}

fn normalize_hex_arg(raw: Option<&str>, fallback: &str) -> String {
    let trimmed = raw.unwrap_or(fallback).trim().trim_start_matches('#');
    if trimmed.len() == 6 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        format!("#{trimmed}")
    } else {
        fallback.to_string()
    }
}

fn hex_to_colorbalance_deltas(raw_hex: &str, strength: f64) -> (f64, f64, f64) {
    if !strength.is_finite() {
        return (0.0, 0.0, 0.0);
    }
    let norm = normalize_hex_arg(Some(raw_hex), "#ffb347");
    let hex = norm.trim_start_matches('#');
    let r = f64::from(u8::from_str_radix(&hex[0..2], 16).unwrap_or(255)) / 255.0;
    let g = f64::from(u8::from_str_radix(&hex[2..4], 16).unwrap_or(179)) / 255.0;
    let b = f64::from(u8::from_str_radix(&hex[4..6], 16).unwrap_or(71)) / 255.0;
    let rs = ((r - 0.5) * 2.0 * strength).clamp(-0.9, 0.9);
    let gs = ((g - 0.5) * 2.0 * strength).clamp(-0.9, 0.9);
    let bs = ((b - 0.5) * 2.0 * strength).clamp(-0.9, 0.9);
    (rs, gs, bs)
}

fn round_even_px(value: f64) -> u32 {
    let rounded = (value.round().max(2.0)) as u32;
    if rounded.is_multiple_of(2) {
        rounded
    } else {
        rounded.saturating_add(1)
    }
}
