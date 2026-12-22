//! スタイル切替演出（急拡大・急縮小・回転・光漏れ・色ずれ・フィルム焼け）の
//! プレビュー 1 フレーム描画。
//!
//! `domain::render_plan::append_styled_transition_filters` が組み立てる FFmpeg フィルタ列
//! （`zoompan`・`rotate`・`gblur`・`eq`・`colorbalance`・`rgbashift`・`vignette`）と
//! 同じ数式・処理順・`preview_scale` スケーリングで 1 枚の RGBA 画像を加工する。

use std::f64::consts::FRAC_PI_2;

use image::imageops;
use image::{Rgba, RgbaImage};

use crate::features::timeline::domain::StyledPreviewTransitionEffect;

/// 評価済みスタイル切替演出パラメータを 1 レイヤー画像へ適用する。
pub(super) fn apply_styled_transition(
    mut img: RgbaImage,
    effect: &StyledPreviewTransitionEffect,
    target_box_w: u32,
    target_box_h: u32,
    preview_scale: f64,
) -> RgbaImage {
    match *effect {
        StyledPreviewTransitionEffect::WhipZoom {
            zoom, blur_sigma, ..
        } => {
            let box_w = target_box_w.max(img.width());
            let box_h = target_box_h.max(img.height());
            if img.width() < box_w || img.height() < box_h {
                let mut padded = RgbaImage::from_pixel(box_w, box_h, Rgba([0, 0, 0, 0]));
                let ox = i64::from(box_w.saturating_sub(img.width()) / 2);
                let oy = i64::from(box_h.saturating_sub(img.height()) / 2);
                imageops::overlay(&mut padded, &img, ox, oy);
                img = padded;
            }
            if (zoom - 1.0).abs() > 1e-4 {
                img = apply_center_zoom(&img, zoom);
            }
            let scaled_sigma = blur_sigma * preview_scale;
            if scaled_sigma > 0.05 {
                img = imageops::blur(&img, (scaled_sigma as f32).clamp(0.1, 30.0));
            }
            img
        }
        StyledPreviewTransitionEffect::Spin {
            rotation_rad,
            blur_sigma,
            ..
        } => {
            if rotation_rad.abs() > 1e-4 {
                img = apply_in_place_rotation(&img, rotation_rad);
            }
            let scaled_sigma = blur_sigma * preview_scale;
            if scaled_sigma > 0.05 {
                img = imageops::blur(&img, (scaled_sigma as f32).clamp(0.1, 30.0));
            }
            img
        }
        StyledPreviewTransitionEffect::LightLeak {
            brightness,
            saturation,
            colorbalance_rs,
            colorbalance_gs,
            colorbalance_bs,
            colorbalance_rh,
            bloom_blur_sigma,
            ..
        } => {
            apply_ffmpeg_eq(&mut img, brightness, 1.0, saturation);
            apply_ffmpeg_colorbalance(
                &mut img,
                colorbalance_rs,
                colorbalance_gs,
                colorbalance_bs,
                colorbalance_rh,
            );
            let scaled_bloom = bloom_blur_sigma * preview_scale;
            if scaled_bloom > 0.05 {
                img = imageops::blur(&img, (scaled_bloom as f32).clamp(0.1, 30.0));
            }
            img
        }
        StyledPreviewTransitionEffect::GlitchRgb {
            shift_x, shift_y, ..
        } => {
            let rh = f64::from(shift_x) * preview_scale;
            let bh = -rh;
            let gv = f64::from(shift_y) * preview_scale;
            apply_rgb_shift(&img, rh, gv, bh)
        }
        StyledPreviewTransitionEffect::FilmBurn {
            brightness,
            contrast,
            saturation,
            colorbalance_rs,
            colorbalance_gs,
            colorbalance_bs,
            colorbalance_rh,
            grain_strength,
            vignette_angle,
            ..
        } => {
            apply_ffmpeg_eq(&mut img, brightness, contrast, saturation);
            apply_ffmpeg_colorbalance(
                &mut img,
                colorbalance_rs,
                colorbalance_gs,
                colorbalance_bs,
                colorbalance_rh,
            );
            apply_film_burn_grain(&mut img, grain_strength);
            apply_ffmpeg_vignette(&mut img, vignette_angle);
            img
        }
    }
}

/// FFmpeg `zoompan`（中央基準・出力サイズ不変）と同一の中心ズームを双一次補間で適用する。
fn apply_center_zoom(src: &RgbaImage, zoom: f64) -> RgbaImage {
    let (w, h) = src.dimensions();
    if w == 0 || h == 0 || !zoom.is_finite() || zoom <= 1e-4 {
        return src.clone();
    }
    let wf = f64::from(w);
    let hf = f64::from(h);
    let inv_zoom = 1.0 / zoom;
    let x0 = wf * 0.5 * (1.0 - inv_zoom);
    let y0 = hf * 0.5 * (1.0 - inv_zoom);

    let mut out = RgbaImage::new(w, h);
    let src_raw = src.as_raw();
    let out_raw = out.as_mut();
    let w_usize = w as usize;
    let h_usize = h as usize;

    for dy in 0..h_usize {
        let sy = y0 + (dy as f64 + 0.5) * inv_zoom - 0.5;
        let out_row = dy * w_usize * 4;
        for dx in 0..w_usize {
            let sx = x0 + (dx as f64 + 0.5) * inv_zoom - 0.5;
            let px = sample_bilinear_clamped(src_raw, w_usize, h_usize, sx, sy);
            let off = out_row + dx * 4;
            out_raw[off] = px[0];
            out_raw[off + 1] = px[1];
            out_raw[off + 2] = px[2];
            out_raw[off + 3] = px[3];
        }
    }
    out
}

/// FFmpeg `rotate=angle:c=none`（時計回り・出力サイズ不変・外周透過）を双一次補間で適用する。
fn apply_in_place_rotation(src: &RgbaImage, angle_rad: f64) -> RgbaImage {
    let (w, h) = src.dimensions();
    if w == 0 || h == 0 {
        return src.clone();
    }
    let cos_a = angle_rad.cos();
    let sin_a = angle_rad.sin();
    let cx = f64::from(w) * 0.5;
    let cy = f64::from(h) * 0.5;
    let wf = f64::from(w);
    let hf = f64::from(h);

    let mut out = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
    let src_raw = src.as_raw();
    let out_raw = out.as_mut();
    let w_usize = w as usize;
    let h_usize = h as usize;

    for dy in 0..h_usize {
        let ry = dy as f64 + 0.5 - cy;
        let out_row = dy * w_usize * 4;
        for dx in 0..w_usize {
            let rx = dx as f64 + 0.5 - cx;
            let sx = rx * cos_a + ry * sin_a + cx - 0.5;
            let sy = -rx * sin_a + ry * cos_a + cy - 0.5;
            if sx < -0.5 || sx > wf - 0.5 || sy < -0.5 || sy > hf - 0.5 {
                continue;
            }
            let px = sample_bilinear_transparent_border(src_raw, w_usize, h_usize, sx, sy);
            let off = out_row + dx * 4;
            out_raw[off] = px[0];
            out_raw[off + 1] = px[1];
            out_raw[off + 2] = px[2];
            out_raw[off + 3] = px[3];
        }
    }
    out
}

/// FFmpeg `eq`（BT.601 リミテッドレンジ YUV 経由の固定小数点輝度・コントラスト・彩度）を適用する。
fn apply_ffmpeg_eq(img: &mut RgbaImage, brightness: f64, contrast: f64, saturation: f64) {
    let c_fp = (contrast * 4096.0) as i32;
    let b_fp = (((100.0 * brightness + 100.0) as i32) * 511) / 200 - 128 - (c_fp / 32);
    let s_fp = (saturation * 4096.0) as i32;
    let sb_fp = (100 * 511) / 200 - 128 - (s_fp / 32);

    let mut y_lut = [0u8; 256];
    let mut uv_lut = [0u8; 256];
    for i in 0..256 {
        let ii = i as i32;
        y_lut[i] = (((ii * c_fp) >> 12) + b_fp).clamp(0, 255) as u8;
        uv_lut[i] = (((ii * s_fp) >> 12) + sb_fp).clamp(0, 255) as u8;
    }

    const Y_INV_SCALE: f64 = 255.0 / 219.0;
    const UV_INV_SCALE: f64 = 255.0 / 224.0;

    for px in img.pixels_mut() {
        let r = f64::from(px[0]);
        let g = f64::from(px[1]);
        let b = f64::from(px[2]);

        let y_in = (16.0 + (65.481 * r + 128.553 * g + 24.966 * b) / 255.0)
            .round()
            .clamp(0.0, 255.0) as usize;
        let u_in = (128.0 + (-37.797 * r - 74.203 * g + 112.0 * b) / 255.0)
            .round()
            .clamp(0.0, 255.0) as usize;
        let v_in = (128.0 + (112.0 * r - 93.786 * g - 18.214 * b) / 255.0)
            .round()
            .clamp(0.0, 255.0) as usize;

        let yf = (f64::from(y_lut[y_in]) - 16.0) * Y_INV_SCALE;
        let uf = (f64::from(uv_lut[u_in]) - 128.0) * UV_INV_SCALE;
        let vf = (f64::from(uv_lut[v_in]) - 128.0) * UV_INV_SCALE;

        px[0] = (yf + 1.402 * vf).round().clamp(0.0, 255.0) as u8;
        px[1] = (yf - 0.344_136 * uf - 0.714_136 * vf)
            .round()
            .clamp(0.0, 255.0) as u8;
        px[2] = (yf + 1.772 * uf).round().clamp(0.0, 255.0) as u8;
    }
}

/// FFmpeg `colorbalance`（`rs`/`gs`/`bs`/`rh`、`preserve_lightness=0`）と同一の数式を適用する。
fn apply_ffmpeg_colorbalance(img: &mut RgbaImage, rs: f64, gs: f64, bs: f64, rh: f64) {
    const A: f64 = 4.0;
    const B: f64 = 0.333;
    const SCALE: f64 = 0.7;

    for px in img.pixels_mut() {
        let r = f64::from(px[0]) / 255.0;
        let g = f64::from(px[1]) / 255.0;
        let b = f64::from(px[2]) / 255.0;

        // FFmpeg `vf_colorbalance.c` uses `l = max(r,g,b) + min(r,g,b)` directly.
        let l = r.max(g).max(b) + r.min(g).min(b);
        let sw = ((B - l) * A + 0.5).clamp(0.0, 1.0) * SCALE;
        let hw = ((l + B - 1.0) * A + 0.5).clamp(0.0, 1.0) * SCALE;

        px[0] = ((r + rs * sw + rh * hw).clamp(0.0, 1.0) * 255.0).round() as u8;
        px[1] = ((g + gs * sw).clamp(0.0, 1.0) * 255.0).round() as u8;
        px[2] = ((b + bs * sw).clamp(0.0, 1.0) * 255.0).round() as u8;
    }
}

/// FFmpeg `rgbashift=rh=...:bh=...:gv=...:edge=smear` と同一のチャンネルシフトを適用する。
fn apply_rgb_shift(src: &RgbaImage, rh: f64, gv: f64, bh: f64) -> RgbaImage {
    let (w, h) = src.dimensions();
    if w == 0 || h == 0 {
        return src.clone();
    }
    let mut out = RgbaImage::new(w, h);
    let src_raw = src.as_raw();
    let out_raw = out.as_mut();
    let w_usize = w as usize;
    let h_usize = h as usize;

    for y in 0..h_usize {
        let yf = y as f64;
        let gy = yf - gv;
        let row_off = y * w_usize * 4;
        for x in 0..w_usize {
            let xf = x as f64;
            let r = sample_channel_clamped(src_raw, w_usize, h_usize, xf - rh, yf, 0);
            let g = sample_channel_clamped(src_raw, w_usize, h_usize, xf, gy, 1);
            let b = sample_channel_clamped(src_raw, w_usize, h_usize, xf - bh, yf, 2);
            let off = row_off + x * 4;
            out_raw[off] = r;
            out_raw[off + 1] = g;
            out_raw[off + 2] = b;
            out_raw[off + 3] = src_raw[off + 3];
        }
    }
    out
}

/// FFmpeg `noise=alls={grain_strength}:allf=t` と整合する繊細な決定的フィルム粒子を適用する。
pub(super) fn apply_film_burn_grain(img: &mut RgbaImage, grain_strength: u32) {
    if grain_strength == 0 {
        return;
    }
    let scale = f64::from(grain_strength) * 0.45;
    for (x, y, px) in img.enumerate_pixels_mut() {
        if px[3] == 0 {
            continue;
        }
        // 2 つの独立ハッシュ差分でゼロ平均の三角分布ノイズを生成し、自然な粒子質感を与える。
        let n1 = pixel_hash_unit(x, y, 0x9E37_79B9);
        let n2 = pixel_hash_unit(x, y, 0x85EB_CA6B);
        let delta = ((n1 - n2) * scale).round() as i32;
        px[0] = (i32::from(px[0]) + delta).clamp(0, 255) as u8;
        px[1] = (i32::from(px[1]) + delta).clamp(0, 255) as u8;
        px[2] = (i32::from(px[2]) + delta).clamp(0, 255) as u8;
    }
}

#[inline]
fn pixel_hash_unit(x: u32, y: u32, seed: u32) -> f64 {
    let mut h = x
        .wrapping_mul(0x27D4_EB2D)
        .wrapping_add(y.wrapping_mul(0x1656_67B1))
        .wrapping_add(seed);
    h ^= h >> 15;
    h = h.wrapping_mul(0x2C1B_3C6D);
    h ^= h >> 12;
    h = h.wrapping_mul(0x297A_2D39);
    h ^= h >> 15;
    f64::from(h) / f64::from(u32::MAX)
}

/// FFmpeg `vignette=angle=...` と同一の `cos^4` 自然周辺減光を適用する。
fn apply_ffmpeg_vignette(img: &mut RgbaImage, angle: f64) {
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
        let theta = (dx.hypot(dy) * angle_div_dmax).min(FRAC_PI_2);
        let c = theta.cos();
        let factor = c * c * c * c;
        px[0] = (f64::from(px[0]) * factor).round().clamp(0.0, 255.0) as u8;
        px[1] = (f64::from(px[1]) * factor).round().clamp(0.0, 255.0) as u8;
        px[2] = (f64::from(px[2]) * factor).round().clamp(0.0, 255.0) as u8;
    }
}

#[inline]
fn sample_bilinear_clamped(raw: &[u8], w: usize, h: usize, x: f64, y: f64) -> [u8; 4] {
    let cx = x.clamp(0.0, (w - 1) as f64);
    let cy = y.clamp(0.0, (h - 1) as f64);
    let x0 = cx.floor() as usize;
    let y0 = cy.floor() as usize;
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let fx = cx - x0 as f64;
    let fy = cy - y0 as f64;

    let i00 = (y0 * w + x0) * 4;
    let i10 = (y0 * w + x1) * 4;
    let i01 = (y1 * w + x0) * 4;
    let i11 = (y1 * w + x1) * 4;

    let w00 = (1.0 - fx) * (1.0 - fy);
    let w10 = fx * (1.0 - fy);
    let w01 = (1.0 - fx) * fy;
    let w11 = fx * fy;

    let mut out = [0u8; 4];
    for ch in 0..4 {
        let v = f64::from(raw[i00 + ch]) * w00
            + f64::from(raw[i10 + ch]) * w10
            + f64::from(raw[i01 + ch]) * w01
            + f64::from(raw[i11 + ch]) * w11;
        out[ch] = v.round().clamp(0.0, 255.0) as u8;
    }
    out
}

#[inline]
fn sample_bilinear_transparent_border(raw: &[u8], w: usize, h: usize, x: f64, y: f64) -> [u8; 4] {
    let x0 = x.floor() as isize;
    let y0 = y.floor() as isize;
    let fx = x - x0 as f64;
    let fy = y - y0 as f64;

    let fetch = |px: isize, py: isize| -> [f64; 4] {
        if px < 0 || py < 0 || px >= w as isize || py >= h as isize {
            [0.0, 0.0, 0.0, 0.0]
        } else {
            let off = (py as usize * w + px as usize) * 4;
            [
                f64::from(raw[off]),
                f64::from(raw[off + 1]),
                f64::from(raw[off + 2]),
                f64::from(raw[off + 3]),
            ]
        }
    };

    let p00 = fetch(x0, y0);
    let p10 = fetch(x0 + 1, y0);
    let p01 = fetch(x0, y0 + 1);
    let p11 = fetch(x0 + 1, y0 + 1);

    let w00 = (1.0 - fx) * (1.0 - fy);
    let w10 = fx * (1.0 - fy);
    let w01 = (1.0 - fx) * fy;
    let w11 = fx * fy;

    let mut out = [0u8; 4];
    for ch in 0..4 {
        let v = p00[ch] * w00 + p10[ch] * w10 + p01[ch] * w01 + p11[ch] * w11;
        out[ch] = v.round().clamp(0.0, 255.0) as u8;
    }
    out
}

#[inline]
fn sample_channel_clamped(raw: &[u8], w: usize, h: usize, x: f64, y: f64, ch: usize) -> u8 {
    let cx = x.clamp(0.0, (w - 1) as f64);
    let cy = y.clamp(0.0, (h - 1) as f64);
    let x0 = cx.floor() as usize;
    let y0 = cy.floor() as usize;
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let fx = cx - x0 as f64;
    let fy = cy - y0 as f64;

    if fx <= 1e-6 && fy <= 1e-6 {
        return raw[(y0 * w + x0) * 4 + ch];
    }

    let v00 = f64::from(raw[(y0 * w + x0) * 4 + ch]);
    let v10 = f64::from(raw[(y0 * w + x1) * 4 + ch]);
    let v01 = f64::from(raw[(y1 * w + x0) * 4 + ch]);
    let v11 = f64::from(raw[(y1 * w + x1) * 4 + ch]);

    let v = v00 * (1.0 - fx) * (1.0 - fy)
        + v10 * fx * (1.0 - fy)
        + v01 * (1.0 - fx) * fy
        + v11 * fx * fy;
    v.round().clamp(0.0, 255.0) as u8
}
