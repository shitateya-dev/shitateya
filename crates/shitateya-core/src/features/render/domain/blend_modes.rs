//! Pure W3C Compositing & Blending Level 1 / Adobe Photoshop blend mode formulas
//! for all 18 supported layer blend modes (14 separable + 4 non-separable component modes).

use crate::features::render::domain::color_space::{linear_to_srgb, srgb_to_linear};
use crate::features::render::domain::RenderBlendMode;

/// Evaluates the blend function `B(dst, src)` for a pair of linear RGB triplets.
///
/// Separable modes operate per channel in clamped `[0.0, 1.0]` linear light; non-separable
/// component modes (`Hue`, `Saturation`, `Color`, `Luminosity`) operate via W3C Rec.601
/// `Lum` / `Sat` / `SetLum` / `SetSat` in perceptual sRGB `[0.0, 1.0]` space so exported
/// PNG/PSD pixels match Photoshop and HTML Canvas 2D 1:1.
#[inline]
fn clamp_unit(v: f32) -> f32 {
    if v.is_nan() {
        0.0
    } else {
        v.clamp(0.0, 1.0)
    }
}

#[inline]
fn sanitize_nonneg(v: f32) -> f32 {
    if v.is_finite() {
        v.max(0.0)
    } else if v.is_infinite() && v.is_sign_positive() {
        1.0
    } else {
        0.0
    }
}

#[inline]
pub fn blend_linear_rgb(mode: RenderBlendMode, dst: [f32; 3], src: [f32; 3]) -> [f32; 3] {
    match mode {
        RenderBlendMode::Normal => [
            sanitize_nonneg(src[0]),
            sanitize_nonneg(src[1]),
            sanitize_nonneg(src[2]),
        ],
        RenderBlendMode::Hue
        | RenderBlendMode::Saturation
        | RenderBlendMode::Color
        | RenderBlendMode::Luminosity => {
            let d_srgb = [
                linear_to_srgb(clamp_unit(dst[0])),
                linear_to_srgb(clamp_unit(dst[1])),
                linear_to_srgb(clamp_unit(dst[2])),
            ];
            let s_srgb = [
                linear_to_srgb(clamp_unit(src[0])),
                linear_to_srgb(clamp_unit(src[1])),
                linear_to_srgb(clamp_unit(src[2])),
            ];
            let b_srgb = blend_non_separable_srgb(mode, d_srgb, s_srgb);
            [
                srgb_to_linear(clamp_unit(b_srgb[0])),
                srgb_to_linear(clamp_unit(b_srgb[1])),
                srgb_to_linear(clamp_unit(b_srgb[2])),
            ]
        }
        _ => [
            blend_separable_channel(mode, dst[0], src[0]),
            blend_separable_channel(mode, dst[1], src[1]),
            blend_separable_channel(mode, dst[2], src[2]),
        ],
    }
}

/// Evaluates any separable W3C / Photoshop blend mode on a single channel pair.
#[inline]
pub fn blend_separable_channel(mode: RenderBlendMode, dst: f32, src: f32) -> f32 {
    let d = clamp_unit(dst);
    let s = clamp_unit(src);
    match mode {
        RenderBlendMode::Normal => s,
        RenderBlendMode::Multiply => d * s,
        RenderBlendMode::Screen => 1.0 - (1.0 - d) * (1.0 - s),
        RenderBlendMode::Overlay => {
            if d <= 0.5 {
                2.0 * d * s
            } else {
                1.0 - 2.0 * (1.0 - d) * (1.0 - s)
            }
        }
        RenderBlendMode::Darken => d.min(s),
        RenderBlendMode::Lighten => d.max(s),
        RenderBlendMode::HardLight => {
            if s <= 0.5 {
                2.0 * d * s
            } else {
                1.0 - 2.0 * (1.0 - d) * (1.0 - s)
            }
        }
        RenderBlendMode::SoftLight => {
            if s <= 0.5 {
                d - (1.0 - 2.0 * s) * d * (1.0 - d)
            } else {
                let d_fn = if d <= 0.25 {
                    ((16.0 * d - 12.0) * d + 4.0) * d
                } else {
                    d.sqrt()
                };
                d + (2.0 * s - 1.0) * (d_fn - d)
            }
        }
        RenderBlendMode::ColorDodge => {
            if d <= 0.0 {
                0.0
            } else if s >= 1.0 {
                1.0
            } else {
                (d / (1.0 - s)).min(1.0)
            }
        }
        RenderBlendMode::ColorBurn => {
            if d >= 1.0 {
                1.0
            } else if s <= 0.0 {
                0.0
            } else {
                1.0 - ((1.0 - d) / s).min(1.0)
            }
        }
        RenderBlendMode::LinearDodge => (d + s).min(1.0),
        RenderBlendMode::LinearBurn => (d + s - 1.0).max(0.0),
        RenderBlendMode::Difference => (d - s).abs(),
        RenderBlendMode::Exclusion => (d + s - 2.0 * d * s).clamp(0.0, 1.0),
        RenderBlendMode::Hue
        | RenderBlendMode::Saturation
        | RenderBlendMode::Color
        | RenderBlendMode::Luminosity => s,
    }
}

/// W3C Compositing & Blending Level 1 Rec.601 luminance helper (`Lum(C)`).
#[inline]
fn w3c_lum(c: [f32; 3]) -> f32 {
    0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]
}

/// W3C saturation helper (`Sat(C) = max(C) - min(C)`).
#[inline]
fn w3c_sat(c: [f32; 3]) -> f32 {
    c[0].max(c[1]).max(c[2]) - c[0].min(c[1]).min(c[2])
}

/// W3C gamut-preserving clipping helper (`ClipColor(C)`).
#[inline]
fn w3c_clip_color(mut c: [f32; 3]) -> [f32; 3] {
    let l = w3c_lum(c);
    let n = c[0].min(c[1]).min(c[2]);
    let x = c[0].max(c[1]).max(c[2]);

    if n < 0.0 && (l - n).abs() > 1e-7 {
        let scale = l / (l - n);
        c[0] = l + (c[0] - l) * scale;
        c[1] = l + (c[1] - l) * scale;
        c[2] = l + (c[2] - l) * scale;
    }
    if x > 1.0 && (x - l).abs() > 1e-7 {
        let scale = (1.0 - l) / (x - l);
        c[0] = l + (c[0] - l) * scale;
        c[1] = l + (c[1] - l) * scale;
        c[2] = l + (c[2] - l) * scale;
    }

    [clamp_unit(c[0]), clamp_unit(c[1]), clamp_unit(c[2])]
}

/// W3C `SetLum(C, l)` helper.
#[inline]
fn w3c_set_lum(c: [f32; 3], l: f32) -> [f32; 3] {
    let d = l - w3c_lum(c);
    w3c_clip_color([c[0] + d, c[1] + d, c[2] + d])
}

/// W3C `SetSat(C, s)` helper.
#[inline]
fn w3c_set_sat(c: [f32; 3], s: f32) -> [f32; 3] {
    let mut indexed = [(0usize, c[0]), (1usize, c[1]), (2usize, c[2])];
    // 3-element sorting network (deterministic, allocation-free).
    if indexed[0].1 > indexed[1].1 {
        indexed.swap(0, 1);
    }
    if indexed[1].1 > indexed[2].1 {
        indexed.swap(1, 2);
    }
    if indexed[0].1 > indexed[1].1 {
        indexed.swap(0, 1);
    }

    let (min_idx, min_val) = indexed[0];
    let (mid_idx, mid_val) = indexed[1];
    let (max_idx, max_val) = indexed[2];

    let mut out = [0.0f32; 3];
    if max_val > min_val {
        out[mid_idx] = ((mid_val - min_val) * s) / (max_val - min_val);
        out[max_idx] = s;
    }
    out[min_idx] = 0.0;
    out
}

/// Evaluates W3C non-separable component blend modes (`Hue`, `Saturation`, `Color`, `Luminosity`)
/// in perceptual sRGB `[0.0, 1.0]` space.
#[inline]
pub fn blend_non_separable_srgb(mode: RenderBlendMode, base: [f32; 3], top: [f32; 3]) -> [f32; 3] {
    let b = [
        clamp_unit(base[0]),
        clamp_unit(base[1]),
        clamp_unit(base[2]),
    ];
    let t = [clamp_unit(top[0]), clamp_unit(top[1]), clamp_unit(top[2])];
    match mode {
        RenderBlendMode::Hue => w3c_set_lum(w3c_set_sat(t, w3c_sat(b)), w3c_lum(b)),
        RenderBlendMode::Saturation => w3c_set_lum(w3c_set_sat(b, w3c_sat(t)), w3c_lum(b)),
        RenderBlendMode::Color => w3c_set_lum(t, w3c_lum(b)),
        RenderBlendMode::Luminosity => w3c_set_lum(b, w3c_lum(t)),
        _ => t,
    }
}
