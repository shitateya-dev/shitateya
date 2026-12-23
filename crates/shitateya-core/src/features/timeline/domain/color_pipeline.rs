use std::collections::BTreeMap;

use super::advanced_color::{
    evaluate_effective_grade_with_node_graph, ClipAdvancedColorSpec, ColorCurvePoint,
    ColorCurvesSpec, ColorNodeTopology, CustomLutEntry, FilmLookSpec, HslQualifierSpec,
    PowerWindowShape, PowerWindowSpec, MAX_HSL_GRADE_EXPOSURE, MAX_HSL_GRADE_HUE_SHIFT_DEG,
    MAX_HSL_HUE_SOFTNESS_DEG, MAX_HSL_HUE_WIDTH_DEG, MAX_POWER_WINDOW_FEATHER,
    MAX_POWER_WINDOW_RADIUS, MIN_HSL_GRADE_EXPOSURE, MIN_HSL_GRADE_HUE_SHIFT_DEG,
    MIN_HSL_HUE_SOFTNESS_DEG, MIN_HSL_HUE_WIDTH_DEG, MIN_POWER_WINDOW_FEATHER,
    MIN_POWER_WINDOW_RADIUS,
};
use super::cube_lut::{apply_cube_lut_rgba, resolve_cube_lut};
use super::ClipColorAdjustment;

const COLOR_CURVE_LUT_SIZE: usize = 256;
const MAX_HUE_VS_HUE_SHIFT_DEG: f64 = 60.0;
const MAX_HUE_VS_LUM_SHIFT: f64 = 0.35;
const CURVE_FLAT_EPSILON: f64 = 1e-4;
const CURVE_MERGE_EPSILON: f64 = 0.004;

#[inline]
fn clamp_byte_f64(value: f64) -> f64 {
    if !value.is_finite() || value <= 0.0 {
        0.0
    } else if value >= 255.0 {
        255.0
    } else {
        value
    }
}

#[inline]
fn clamp_u8(value: f64) -> u8 {
    clamp_byte_f64(value).round() as u8
}

#[inline]
fn clamp_unit(value: f64) -> f64 {
    if !value.is_finite() || value <= 0.0 {
        0.0
    } else if value >= 1.0 {
        1.0
    } else {
        value
    }
}

#[inline]
fn clamp_range(value: f64, min: f64, max: f64, fallback: f64) -> f64 {
    if !value.is_finite() {
        return fallback;
    }
    value.clamp(min, max)
}

#[inline]
fn smoothstep(edge0: f64, edge1: f64, x: f64) -> f64 {
    if edge1 <= edge0 {
        return if x < edge0 { 0.0 } else { 1.0 };
    }
    let t = clamp_unit((x - edge0) / (edge1 - edge0));
    t * t * (3.0 - 2.0 * t)
}

#[inline]
fn normalize_hue_deg(deg: f64) -> f64 {
    if !deg.is_finite() {
        return 0.0;
    }
    let wrapped = deg.rem_euclid(360.0);
    if wrapped >= 360.0 {
        0.0
    } else {
        wrapped
    }
}

#[inline]
fn wrap_hue_unit(x: f64) -> f64 {
    if !x.is_finite() {
        return 0.0;
    }
    let wrapped = x.rem_euclid(1.0);
    if wrapped >= 1.0 {
        0.0
    } else {
        wrapped
    }
}

#[inline]
fn circular_hue_distance_deg(hue_a: f64, hue_b: f64) -> f64 {
    let a = normalize_hue_deg(hue_a);
    let b = normalize_hue_deg(hue_b);
    let diff = (a - b).abs();
    if diff > 180.0 {
        360.0 - diff
    } else {
        diff
    }
}

#[inline]
fn rgb_to_hsl_deg(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let rn = clamp_byte_f64(r) / 255.0;
    let gn = clamp_byte_f64(g) / 255.0;
    let bn = clamp_byte_f64(b) / 255.0;
    let max = rn.max(gn).max(bn);
    let min = rn.min(gn).min(bn);
    let l = (max + min) * 0.5;
    let d = max - min;
    if d <= 1e-7 {
        return (0.0, 0.0, l);
    }
    let s = if l > 0.5 {
        d / (2.0 - max - min)
    } else {
        d / (max + min)
    };
    let h_raw = if (max - rn).abs() < 1e-12 {
        ((gn - bn) / d + if gn < bn { 6.0 } else { 0.0 }) * 60.0
    } else if (max - gn).abs() < 1e-12 {
        ((bn - rn) / d + 2.0) * 60.0
    } else {
        ((rn - gn) / d + 4.0) * 60.0
    };
    (normalize_hue_deg(h_raw), clamp_unit(s), clamp_unit(l))
}

#[inline]
fn hue_channel_to_rgb(p: f64, q: f64, t_in: f64) -> f64 {
    let t = wrap_hue_unit(t_in);
    if t < 1.0 / 6.0 {
        return p + (q - p) * 6.0 * t;
    }
    if t < 0.5 {
        return q;
    }
    if t < 2.0 / 3.0 {
        return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
    }
    p
}

#[inline]
fn hsl_deg_to_rgb(h: f64, s: f64, l: f64) -> (f64, f64, f64) {
    let sat = clamp_unit(s);
    let lum = clamp_unit(l);
    if sat <= 1e-7 {
        let v = lum * 255.0;
        return (v, v, v);
    }
    let q = if lum < 0.5 {
        lum * (1.0 + sat)
    } else {
        lum + sat - lum * sat
    };
    let p = 2.0 * lum - q;
    let hk = normalize_hue_deg(h) / 360.0;
    (
        hue_channel_to_rgb(p, q, hk + 1.0 / 3.0) * 255.0,
        hue_channel_to_rgb(p, q, hk) * 255.0,
        hue_channel_to_rgb(p, q, hk - 1.0 / 3.0) * 255.0,
    )
}

/// Applies primary `ClipColorAdjustment` in-place to an RGBA buffer.
/// Matches `frame_renderer::apply_color_adjustment` identically.
pub fn apply_base_color_adjustment_rgba(rgba: &mut [u8], adj: &ClipColorAdjustment) {
    let safe_adj = ClipColorAdjustment {
        exposure: clamp_range(adj.exposure, -5.0, 5.0, 0.0),
        contrast: clamp_range(adj.contrast, -1.0, 1.0, 0.0),
        highlights: clamp_range(adj.highlights, -1.0, 1.0, 0.0),
        shadows: clamp_range(adj.shadows, -1.0, 1.0, 0.0),
        saturation: clamp_range(adj.saturation, -1.0, 1.0, 0.0),
        temperature: clamp_range(adj.temperature, -1.0, 1.0, 0.0),
        tint: clamp_range(adj.tint, -1.0, 1.0, 0.0),
    };
    if safe_adj.is_neutral() {
        return;
    }

    let exp_mult = 2.0_f64.powf(safe_adj.exposure * 0.5);
    let contrast_mult = 1.0 + safe_adj.contrast * 0.6;
    let sat_mult = (1.0 + safe_adj.saturation).max(0.0);

    for px in rgba.as_chunks_mut::<4>().0 {
        if px[3] == 0 {
            continue;
        }
        let mut r = f64::from(px[0]) / 255.0;
        let mut g = f64::from(px[1]) / 255.0;
        let mut b = f64::from(px[2]) / 255.0;

        r *= exp_mult;
        g *= exp_mult;
        b *= exp_mult;

        let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        let shadow_lift = safe_adj.shadows * 0.2 * (1.0 - luma).max(0.0);
        let highlight_shift = safe_adj.highlights * 0.15 * luma.min(1.0);
        r += shadow_lift + highlight_shift;
        g += shadow_lift + highlight_shift;
        b += shadow_lift + highlight_shift;

        r = (r - 0.5) * contrast_mult + 0.5;
        g = (g - 0.5) * contrast_mult + 0.5;
        b = (b - 0.5) * contrast_mult + 0.5;

        let l2 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = l2 + (r - l2) * sat_mult;
        g = l2 + (g - l2) * sat_mult;
        b = l2 + (b - l2) * sat_mult;

        r += safe_adj.temperature * 0.12;
        b -= safe_adj.temperature * 0.12;
        g += safe_adj.tint * 0.10;

        px[0] = clamp_u8(clamp_unit(r) * 255.0);
        px[1] = clamp_u8(clamp_unit(g) * 255.0);
        px[2] = clamp_u8(clamp_unit(b) * 255.0);
    }
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn evaluate_power_window_mask_internal(
    dx: f64,
    dy: f64,
    cos: f64,
    sin: f64,
    shape: PowerWindowShape,
    inv_rx: f64,
    inv_ry: f64,
    feather: f64,
    invert: bool,
) -> f64 {
    let lx = dx * cos - dy * sin;
    let ly = dx * sin + dy * cos;

    let raw_mask = match shape {
        PowerWindowShape::Oval => {
            let sdf = (lx * inv_rx).hypot(ly * inv_ry) - 1.0;
            1.0 - smoothstep(-feather, feather, sdf)
        }
        PowerWindowShape::Rectangle => {
            let qx = lx.abs() * inv_rx - 1.0;
            let qy = ly.abs() * inv_ry - 1.0;
            let outside = qx.max(0.0).hypot(qy.max(0.0));
            let inside = qx.max(qy).min(0.0);
            let sdf = outside + inside;
            1.0 - smoothstep(-feather, feather, sdf)
        }
        PowerWindowShape::Linear => {
            let half_band = feather * 0.5;
            1.0 - smoothstep(-half_band, half_band, ly)
        }
    };

    let mask = if invert { 1.0 - raw_mask } else { raw_mask };
    clamp_unit(mask)
}

/// Applies Power Window local grading in-place to an RGBA buffer.
/// `show_mask_overlay` is strictly suppressed when `include_preview_overlays == false` (MP4 export).
pub fn apply_power_window_rgba(
    rgba: &mut [u8],
    width: u32,
    height: u32,
    spec: &PowerWindowSpec,
    include_preview_overlays: bool,
) {
    if !spec.enabled || width == 0 || height == 0 {
        return;
    }
    let has_grade = spec.grade.is_active();
    let show_overlay = include_preview_overlays && spec.show_mask_overlay;
    if !has_grade && !show_overlay {
        return;
    }

    let w = width as usize;
    let h = height as usize;
    let Some(total_px) = w.checked_mul(h) else {
        return;
    };
    if total_px.checked_mul(4).is_none() {
        return;
    }
    let valid_px = total_px.min(rgba.len() / 4);
    if valid_px == 0 {
        return;
    }

    let safe_rotation_deg = if spec.rotation_deg.is_finite() {
        spec.rotation_deg.rem_euclid(360.0)
    } else {
        0.0
    };
    let rad = (-safe_rotation_deg * std::f64::consts::PI) / 180.0;
    let cos = rad.cos();
    let sin = rad.sin();
    let rx = clamp_range(
        spec.radius_x,
        MIN_POWER_WINDOW_RADIUS,
        MAX_POWER_WINDOW_RADIUS,
        0.28,
    );
    let ry = clamp_range(
        spec.radius_y,
        MIN_POWER_WINDOW_RADIUS,
        MAX_POWER_WINDOW_RADIUS,
        0.28,
    );
    let inv_rx = 1.0 / rx;
    let inv_ry = 1.0 / ry;
    let feather = clamp_range(
        spec.feather,
        MIN_POWER_WINDOW_FEATHER,
        MAX_POWER_WINDOW_FEATHER,
        0.25,
    );

    let exposure_gain = 2.0_f64.powf(clamp_range(spec.grade.exposure, -2.0, 2.0, 0.0));
    let contrast_factor = 1.0 + clamp_range(spec.grade.contrast, -1.0, 1.0, 0.0) * 0.85;
    let sat_factor = 1.0 + clamp_range(spec.grade.saturation, -1.0, 1.0, 0.0);
    let temp_shift = clamp_range(spec.grade.temperature, -1.0, 1.0, 0.0) * 28.0;

    let inv_w = 1.0 / (w as f64);
    let inv_h = 1.0 / (h as f64);
    let center_x = clamp_range(spec.center_x, 0.0, 1.0, 0.5);
    let center_y = clamp_range(spec.center_y, 0.0, 1.0, 0.5);
    let max_y = valid_px.div_ceil(w);

    for y in 0..max_y {
        let dy = (y as f64 + 0.5) * inv_h - center_y;
        let row_offset = y * w;
        let row_len = (valid_px - row_offset).min(w);
        for x in 0..row_len {
            let idx = (row_offset + x) * 4;
            if rgba[idx + 3] == 0 {
                continue;
            }

            let dx = (x as f64 + 0.5) * inv_w - center_x;
            let mask = evaluate_power_window_mask_internal(
                dx,
                dy,
                cos,
                sin,
                spec.shape,
                inv_rx,
                inv_ry,
                feather,
                spec.invert,
            );

            let mut out_r = f64::from(rgba[idx]);
            let mut out_g = f64::from(rgba[idx + 1]);
            let mut out_b = f64::from(rgba[idx + 2]);

            if has_grade && mask > 0.0 {
                let mut r = out_r * exposure_gain + temp_shift;
                let mut g = out_g * exposure_gain;
                let mut b = out_b * exposure_gain - temp_shift;

                r = (r - 128.0) * contrast_factor + 128.0;
                g = (g - 128.0) * contrast_factor + 128.0;
                b = (b - 128.0) * contrast_factor + 128.0;

                let gray = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                r = clamp_byte_f64(gray + (r - gray) * sat_factor);
                g = clamp_byte_f64(gray + (g - gray) * sat_factor);
                b = clamp_byte_f64(gray + (b - gray) * sat_factor);

                out_r += (r - out_r) * mask;
                out_g += (g - out_g) * mask;
                out_b += (b - out_b) * mask;
            }

            if show_overlay {
                let outside = 1.0 - mask;
                if outside > 0.001 {
                    let dim_alpha = outside * 0.48;
                    out_r = out_r * (1.0 - dim_alpha) + 22.0 * dim_alpha;
                    out_g = out_g * (1.0 - dim_alpha) + 30.0 * dim_alpha;
                    out_b = out_b * (1.0 - dim_alpha) + 46.0 * dim_alpha;
                }
                let edge_band = (1.0 - (mask - 0.5).abs() * 9.0).max(0.0);
                if edge_band > 0.01 {
                    let edge_alpha = edge_band * 0.6;
                    out_r = out_r * (1.0 - edge_alpha) + 75.0 * edge_alpha;
                    out_g = out_g * (1.0 - edge_alpha) + 141.0 * edge_alpha;
                    out_b = out_b * (1.0 - edge_alpha) + 248.0 * edge_alpha;
                }
            }

            if (has_grade && mask > 0.0) || show_overlay {
                rgba[idx] = clamp_u8(out_r);
                rgba[idx + 1] = clamp_u8(out_g);
                rgba[idx + 2] = clamp_u8(out_b);
            }
        }
    }
}

#[inline]
fn evaluate_range_mask(value: f64, min: f64, max: f64, softness: f64) -> f64 {
    let lo = min.min(max);
    let hi = min.max(max);
    let soft = softness.max(0.0);

    let low_mask = if value < lo {
        if soft <= 1e-6 {
            0.0
        } else {
            smoothstep(lo - soft, lo, value)
        }
    } else {
        1.0
    };

    let high_mask = if value > hi {
        if soft <= 1e-6 {
            0.0
        } else {
            1.0 - smoothstep(hi, hi + soft, value)
        }
    } else {
        1.0
    };

    low_mask * high_mask
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn evaluate_hsl_mask_from_hsl(
    h: f64,
    s: f64,
    l: f64,
    hue_center: f64,
    hue_half_width: f64,
    hue_softness: f64,
    sat_min: f64,
    sat_max: f64,
    sat_softness: f64,
    lum_min: f64,
    lum_max: f64,
    lum_softness: f64,
    invert: bool,
) -> f64 {
    let hue_dist = circular_hue_distance_deg(h, hue_center);
    let hue_mask = if hue_dist <= hue_half_width {
        1.0
    } else if hue_softness <= 1e-6 || hue_dist >= hue_half_width + hue_softness {
        0.0
    } else {
        1.0 - smoothstep(hue_half_width, hue_half_width + hue_softness, hue_dist)
    };
    let sat_mask = evaluate_range_mask(s, sat_min, sat_max, sat_softness);
    let lum_mask = evaluate_range_mask(l, lum_min, lum_max, lum_softness);
    let raw_mask = hue_mask * sat_mask * lum_mask;
    clamp_unit(if invert { 1.0 - raw_mask } else { raw_mask })
}

/// Applies Secondary HSL Qualifier grading in-place to an RGBA buffer.
/// `show_matte_overlay` is strictly suppressed when `include_preview_overlays == false` (MP4 export).
pub fn apply_hsl_qualifier_rgba(
    rgba: &mut [u8],
    width: u32,
    height: u32,
    spec: &HslQualifierSpec,
    include_preview_overlays: bool,
) {
    if !spec.enabled || width == 0 || height == 0 {
        return;
    }
    let has_grade = spec.grade.is_active();
    let show_matte = include_preview_overlays && spec.show_matte_overlay;
    if !has_grade && !show_matte {
        return;
    }

    let hue_center = normalize_hue_deg(spec.hue_center_deg);
    let hue_half_width = clamp_range(
        spec.hue_width_deg,
        MIN_HSL_HUE_WIDTH_DEG,
        MAX_HSL_HUE_WIDTH_DEG,
        48.0,
    ) * 0.5;
    let hue_softness = clamp_range(
        spec.hue_softness_deg,
        MIN_HSL_HUE_SOFTNESS_DEG,
        MAX_HSL_HUE_SOFTNESS_DEG,
        16.0,
    );
    let sat_min = clamp_range(spec.sat_min, 0.0, 1.0, 0.15);
    let sat_max = clamp_range(spec.sat_max, 0.0, 1.0, 1.0);
    let sat_softness = clamp_range(spec.sat_softness, 0.0, 1.0, 0.08);
    let lum_min = clamp_range(spec.lum_min, 0.0, 1.0, 0.1);
    let lum_max = clamp_range(spec.lum_max, 0.0, 1.0, 0.92);
    let lum_softness = clamp_range(spec.lum_softness, 0.0, 1.0, 0.1);

    let hue_shift_deg = clamp_range(
        spec.grade.hue_shift_deg,
        MIN_HSL_GRADE_HUE_SHIFT_DEG,
        MAX_HSL_GRADE_HUE_SHIFT_DEG,
        0.0,
    );
    let sat_factor = 1.0 + clamp_range(spec.grade.saturation, -1.0, 1.0, 0.0);
    let exposure_gain = 2.0_f64.powf(clamp_range(
        spec.grade.exposure,
        MIN_HSL_GRADE_EXPOSURE,
        MAX_HSL_GRADE_EXPOSURE,
        0.0,
    ));
    let temp_shift = clamp_range(spec.grade.temperature, -1.0, 1.0, 0.0) * 28.0;
    let has_hsl_adjust = hue_shift_deg.abs() > 0.01 || (sat_factor - 1.0).abs() > 0.001;

    let Some(total_px) = (width as usize).checked_mul(height as usize) else {
        return;
    };
    if total_px.checked_mul(4).is_none() {
        return;
    }
    let pixel_count = total_px.min(rgba.len() / 4);
    for px in rgba.as_chunks_mut::<4>().0.iter_mut().take(pixel_count) {
        if px[3] == 0 {
            continue;
        }
        let orig_r = f64::from(px[0]);
        let orig_g = f64::from(px[1]);
        let orig_b = f64::from(px[2]);

        let (h, s, l) = rgb_to_hsl_deg(orig_r, orig_g, orig_b);
        let mask = evaluate_hsl_mask_from_hsl(
            h,
            s,
            l,
            hue_center,
            hue_half_width,
            hue_softness,
            sat_min,
            sat_max,
            sat_softness,
            lum_min,
            lum_max,
            lum_softness,
            spec.invert,
        );

        if mask <= 0.0 && !show_matte {
            continue;
        }

        let mut out_r = orig_r;
        let mut out_g = orig_g;
        let mut out_b = orig_b;

        if has_grade && mask > 0.0 {
            let (mut gr, mut gg, mut gb) = if has_hsl_adjust {
                hsl_deg_to_rgb(
                    normalize_hue_deg(h + hue_shift_deg),
                    clamp_unit(s * sat_factor),
                    l,
                )
            } else {
                (orig_r, orig_g, orig_b)
            };

            gr = clamp_byte_f64(gr * exposure_gain + temp_shift);
            gg = clamp_byte_f64(gg * exposure_gain);
            gb = clamp_byte_f64(gb * exposure_gain - temp_shift);

            out_r = orig_r + (gr - orig_r) * mask;
            out_g = orig_g + (gg - orig_g) * mask;
            out_b = orig_b + (gb - orig_b) * mask;
        }

        if show_matte {
            let outside = 1.0 - mask;
            if outside > 0.001 {
                let gray = 0.2126 * out_r + 0.7152 * out_g + 0.0722 * out_b;
                let dim_gray = gray * 0.35 + 42.0;
                out_r = out_r * mask + dim_gray * outside;
                out_g = out_g * mask + dim_gray * outside;
                out_b = out_b * mask + dim_gray * outside;
            }
        }

        px[0] = clamp_u8(out_r);
        px[1] = clamp_u8(out_g);
        px[2] = clamp_u8(out_b);
    }
}

fn normalize_curve_points(raw: &[ColorCurvePoint], periodic: bool) -> Vec<ColorCurvePoint> {
    if raw.is_empty() {
        return Vec::new();
    }
    let mut parsed: Vec<ColorCurvePoint> = raw
        .iter()
        .filter(|pt| pt.x.is_finite() && pt.y.is_finite())
        .map(|pt| ColorCurvePoint {
            x: if periodic {
                wrap_hue_unit(pt.x)
            } else {
                pt.x.clamp(0.0, 1.0)
            },
            y: pt.y.clamp(-1.0, 1.0),
        })
        .collect();
    parsed.sort_by(|a, b| a.x.total_cmp(&b.x));

    let mut deduped: Vec<ColorCurvePoint> = Vec::with_capacity(parsed.len());
    for pt in parsed {
        if let Some(last) = deduped.last_mut() {
            if (pt.x - last.x).abs() < CURVE_MERGE_EPSILON {
                *last = pt;
                continue;
            }
        }
        deduped.push(pt);
    }
    if periodic
        && deduped.len() > 1
        && (1.0 - deduped[deduped.len() - 1].x + deduped[0].x) < CURVE_MERGE_EPSILON
    {
        deduped.pop();
    }
    deduped
}

fn evaluate_monotone_hermite(points: &[ColorCurvePoint], query_x: f64, periodic: bool) -> f64 {
    let n = points.len();
    if n == 0 {
        return 0.0;
    }
    if n == 1 {
        return points[0].y.clamp(-1.0, 1.0);
    }
    if !periodic {
        if query_x <= points[0].x {
            return points[0].y.clamp(-1.0, 1.0);
        }
        if query_x >= points[n - 1].x {
            return points[n - 1].y.clamp(-1.0, 1.0);
        }
    }

    let mut ex: Vec<f64>;
    let mut ey: Vec<f64>;
    let mut qx = query_x;

    if periodic {
        ex = Vec::with_capacity(n + 3);
        ey = Vec::with_capacity(n + 3);
        ex.push(points[n - 1].x - 1.0);
        ey.push(points[n - 1].y);
        for pt in points {
            ex.push(pt.x);
            ey.push(pt.y);
        }
        ex.push(points[0].x + 1.0);
        ey.push(points[0].y);
        ex.push(points[1].x + 1.0);
        ey.push(points[1].y);
        if qx < points[0].x {
            qx += 1.0;
        }
    } else {
        ex = points.iter().map(|p| p.x).collect();
        ey = points.iter().map(|p| p.y).collect();
    }

    let m = ex.len();
    let mut h = vec![0.0_f64; m - 1];
    let mut delta = vec![0.0_f64; m - 1];
    for i in 0..(m - 1) {
        h[i] = (ex[i + 1] - ex[i]).max(1e-9);
        delta[i] = (ey[i + 1] - ey[i]) / h[i];
    }

    let mut tangents = vec![0.0_f64; m];
    if !periodic {
        tangents[0] = delta[0];
        tangents[m - 1] = delta[m - 2];
    }
    for i in 1..(m - 1) {
        let d_prev = delta[i - 1];
        let d_next = delta[i];
        if d_prev.abs() < 1e-9 || d_next.abs() < 1e-9 || d_prev * d_next <= 0.0 {
            tangents[i] = 0.0;
        } else {
            let w1 = 2.0 * h[i] + h[i - 1];
            let w2 = h[i] + 2.0 * h[i - 1];
            let t = (w1 + w2) / (w1 / d_prev + w2 / d_next);
            tangents[i] = if t.is_finite() { t } else { 0.0 };
        }
    }

    if !periodic && m >= 3 {
        if delta[0].abs() < 1e-9 || tangents[0] * delta[0] <= 0.0 {
            tangents[0] = 0.0;
        } else if tangents[0].abs() > 3.0 * delta[0].abs() {
            tangents[0] = 3.0 * delta[0];
        }

        let last_d = delta[m - 2];
        if last_d.abs() < 1e-9 || tangents[m - 1] * last_d <= 0.0 {
            tangents[m - 1] = 0.0;
        } else if tangents[m - 1].abs() > 3.0 * last_d.abs() {
            tangents[m - 1] = 3.0 * last_d;
        }
    }

    let mut seg = if periodic { 1 } else { 0 };
    let max_seg = if periodic { n } else { m - 2 };
    while seg < max_seg && qx > ex[seg + 1] {
        seg += 1;
    }

    let dx = h[seg];
    let t = clamp_unit((qx - ex[seg]) / dx);
    let t2 = t * t;
    let t3 = t2 * t;

    let h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
    let h10 = t3 - 2.0 * t2 + t;
    let h01 = -2.0 * t3 + 3.0 * t2;
    let h11 = t3 - t2;

    let val =
        h00 * ey[seg] + h10 * dx * tangents[seg] + h01 * ey[seg + 1] + h11 * dx * tangents[seg + 1];
    if val.is_finite() {
        val.clamp(-1.0, 1.0)
    } else {
        0.0
    }
}

fn build_curve_lut(
    raw_points: &[ColorCurvePoint],
    periodic: bool,
) -> (bool, [f32; COLOR_CURVE_LUT_SIZE]) {
    let mut lut = [0.0_f32; COLOR_CURVE_LUT_SIZE];
    let normalized = normalize_curve_points(raw_points, periodic);
    if normalized.iter().all(|p| p.y.abs() <= CURVE_FLAT_EPSILON) {
        return (false, lut);
    }
    let denom = if periodic {
        COLOR_CURVE_LUT_SIZE as f64
    } else {
        (COLOR_CURVE_LUT_SIZE - 1) as f64
    };
    for (i, slot) in lut.iter_mut().enumerate() {
        let qx = if periodic {
            wrap_hue_unit((i as f64) / denom)
        } else {
            ((i as f64) / denom).clamp(0.0, 1.0)
        };
        *slot = evaluate_monotone_hermite(&normalized, qx, periodic) as f32;
    }
    (true, lut)
}

#[inline]
fn sample_periodic_curve_lut(lut: &[f32; COLOR_CURVE_LUT_SIZE], unit_x: f64) -> f64 {
    let pos = wrap_hue_unit(unit_x) * (COLOR_CURVE_LUT_SIZE as f64);
    let i0 = (pos.floor() as usize) & (COLOR_CURVE_LUT_SIZE - 1);
    let i1 = (i0 + 1) & (COLOR_CURVE_LUT_SIZE - 1);
    let t = pos - pos.floor();
    f64::from(lut[i0]) + f64::from(lut[i1] - lut[i0]) * t
}

#[inline]
fn sample_clamped_curve_lut(lut: &[f32; COLOR_CURVE_LUT_SIZE], unit_x: f64) -> f64 {
    let max_idx = COLOR_CURVE_LUT_SIZE - 1;
    let pos = clamp_unit(unit_x) * (max_idx as f64);
    let i0 = (pos.floor() as usize).min(max_idx);
    let i1 = (i0 + 1).min(max_idx);
    let t = pos - (i0 as f64);
    f64::from(lut[i0]) + f64::from(lut[i1] - lut[i0]) * t
}

/// Applies the 4 DaVinci Selective Color Curves (Hue vs Hue, Hue vs Sat, Hue vs Lum, Lum vs Sat)
/// in-place to an RGBA buffer using Fritsch-Carlson PCHIP 256-entry 1D LUTs.
pub fn apply_color_curves_rgba(rgba: &mut [u8], spec: &ColorCurvesSpec) {
    if !spec.enabled {
        return;
    }
    let (has_hvh, hvh_lut) = build_curve_lut(&spec.hue_vs_hue, true);
    let (has_hvs, hvs_lut) = build_curve_lut(&spec.hue_vs_sat, true);
    let (has_hvl, hvl_lut) = build_curve_lut(&spec.hue_vs_lum, true);
    let (has_lvs, lvs_lut) = build_curve_lut(&spec.lum_vs_sat, false);

    if !has_hvh && !has_hvs && !has_hvl && !has_lvs {
        return;
    }

    let need_hue_curves = has_hvh || has_hvs || has_hvl;

    for px in rgba.as_chunks_mut::<4>().0 {
        if px[3] == 0 {
            continue;
        }
        let rn = f64::from(px[0]) / 255.0;
        let gn = f64::from(px[1]) / 255.0;
        let bn = f64::from(px[2]) / 255.0;

        let max = rn.max(gn).max(bn);
        let min = rn.min(gn).min(bn);
        let delta = max - min;

        let luma = 0.2126 * rn + 0.7152 * gn + 0.0722 * bn;
        let lum_sat_adj = if has_lvs {
            sample_clamped_curve_lut(&lvs_lut, luma)
        } else {
            0.0
        };

        let mut hue_adj = 0.0;
        let mut hue_sat_adj = 0.0;
        let mut hue_lum_adj = 0.0;
        let mut h = 0.0;
        let mut s = 0.0;
        let l = (max + min) * 0.5;

        if delta > 1e-6 {
            let denom = 1.0 - (2.0 * l - 1.0).abs();
            s = if denom > 1e-6 {
                (delta / denom).min(1.0)
            } else {
                0.0
            };
            if need_hue_curves {
                h = if (max - rn).abs() < 1e-12 {
                    ((gn - bn) / delta + if gn < bn { 6.0 } else { 0.0 }) / 6.0
                } else if (max - gn).abs() < 1e-12 {
                    ((bn - rn) / delta + 2.0) / 6.0
                } else {
                    ((rn - gn) / delta + 4.0) / 6.0
                };
                h = wrap_hue_unit(h);
                let chroma_weight = if delta >= 0.04 { 1.0 } else { delta / 0.04 };
                if has_hvh {
                    hue_adj = sample_periodic_curve_lut(&hvh_lut, h) * chroma_weight;
                }
                if has_hvs {
                    hue_sat_adj = sample_periodic_curve_lut(&hvs_lut, h) * chroma_weight;
                }
                if has_hvl {
                    hue_lum_adj = sample_periodic_curve_lut(&hvl_lut, h) * chroma_weight;
                }
            }
        }

        if hue_adj.abs() < 1e-5
            && hue_sat_adj.abs() < 1e-5
            && hue_lum_adj.abs() < 1e-5
            && lum_sat_adj.abs() < 1e-5
        {
            continue;
        }

        let mut r_out = rn;
        let mut g_out = gn;
        let mut b_out = bn;

        let lum_sat_boost = lum_sat_adj.max(0.0);
        if hue_adj.abs() >= 1e-5
            || hue_sat_adj.abs() >= 1e-5
            || hue_lum_adj.abs() >= 1e-5
            || lum_sat_boost >= 1e-5
        {
            if delta > 1e-6 && !need_hue_curves {
                h = if (max - rn).abs() < 1e-12 {
                    ((gn - bn) / delta + if gn < bn { 6.0 } else { 0.0 }) / 6.0
                } else if (max - gn).abs() < 1e-12 {
                    ((bn - rn) / delta + 2.0) / 6.0
                } else {
                    ((rn - gn) / delta + 4.0) / 6.0
                };
                h = wrap_hue_unit(h);
            }

            let h_next = wrap_hue_unit(h + (hue_adj * MAX_HUE_VS_HUE_SHIFT_DEG) / 360.0);
            let sat_mult = ((1.0 + hue_sat_adj) * (1.0 + lum_sat_boost)).max(0.0);
            let s_next = (s * sat_mult).min(1.0);
            let l_next = (l + hue_lum_adj * MAX_HUE_VS_LUM_SHIFT).clamp(0.0, 1.0);

            if s_next <= 1e-6 {
                r_out = l_next;
                g_out = l_next;
                b_out = l_next;
            } else {
                let q = if l_next < 0.5 {
                    l_next * (1.0 + s_next)
                } else {
                    l_next + s_next - l_next * s_next
                };
                let p = 2.0 * l_next - q;
                r_out = hue_channel_to_rgb(p, q, h_next + 1.0 / 3.0);
                g_out = hue_channel_to_rgb(p, q, h_next);
                b_out = hue_channel_to_rgb(p, q, h_next - 1.0 / 3.0);
            }
        }

        if lum_sat_adj < -1e-5 {
            let keep_chroma = (1.0 + lum_sat_adj).max(0.0);
            let y_out = 0.2126 * r_out + 0.7152 * g_out + 0.0722 * b_out;
            r_out = y_out + (r_out - y_out) * keep_chroma;
            g_out = y_out + (g_out - y_out) * keep_chroma;
            b_out = y_out + (b_out - y_out) * keep_chroma;
        }

        px[0] = (clamp_unit(r_out) * 255.0).round() as u8;
        px[1] = (clamp_unit(g_out) * 255.0).round() as u8;
        px[2] = (clamp_unit(b_out) * 255.0).round() as u8;
    }
}

fn box_blur_horizontal(src: &[f32], dst: &mut [f32], width: usize, height: usize, radius: usize) {
    if width == 0 || height == 0 {
        return;
    }
    let window_size = (radius * 2 + 1) as f32;
    let inv_window = 1.0 / window_size;
    let max_x = width - 1;
    for y in 0..height {
        let row_offset = y * width;
        let mut sum = src[row_offset] * ((radius + 1) as f32);
        for k in 1..=radius {
            let clamped_x = k.min(max_x);
            sum += src[row_offset + clamped_x];
        }
        for x in 0..width {
            let blurred = sum * inv_window;
            dst[row_offset + x] = if blurred.is_finite() && blurred > 0.0 {
                blurred
            } else {
                0.0
            };
            let left_idx = x.saturating_sub(radius);
            let right_idx = (x + radius + 1).min(max_x);
            sum += src[row_offset + right_idx] - src[row_offset + left_idx];
        }
    }
}

fn box_blur_vertical(src: &[f32], dst: &mut [f32], width: usize, height: usize, radius: usize) {
    if width == 0 || height == 0 {
        return;
    }
    let window_size = (radius * 2 + 1) as f32;
    let inv_window = 1.0 / window_size;
    let max_y = height - 1;
    for x in 0..width {
        let mut sum = src[x] * ((radius + 1) as f32);
        for k in 1..=radius {
            let clamped_y = k.min(max_y);
            sum += src[clamped_y * width + x];
        }
        for y in 0..height {
            let blurred = sum * inv_window;
            dst[y * width + x] = if blurred.is_finite() && blurred > 0.0 {
                blurred
            } else {
                0.0
            };
            let top_idx = y.saturating_sub(radius);
            let bot_idx = (y + radius + 1).min(max_y);
            sum += src[bot_idx * width + x] - src[top_idx * width + x];
        }
    }
}

fn separable_gaussian_approx_blur(
    buffer: &mut [f32],
    scratch: &mut [f32],
    width: usize,
    height: usize,
    radius: usize,
) {
    let safe_radius = radius.clamp(1, width.max(height));
    box_blur_horizontal(buffer, scratch, width, height, safe_radius);
    box_blur_vertical(scratch, buffer, width, height, safe_radius);
    box_blur_horizontal(buffer, scratch, width, height, safe_radius);
    box_blur_vertical(scratch, buffer, width, height, safe_radius);
}

#[inline]
fn deterministic_hash_unit(x: i32, y: i32, seed: i32) -> f64 {
    let mut h: u32 = (x as u32).wrapping_mul(374_761_393)
        ^ (y as u32).wrapping_mul(668_265_263)
        ^ (seed as u32).wrapping_mul(2_246_822_519);
    h = (h ^ (h >> 13)).wrapping_mul(1_274_126_177);
    h ^= h >> 16;
    f64::from(h) / 4_294_967_296.0
}

#[inline]
fn deterministic_bell_noise(x: i32, y: i32, seed: i32) -> f64 {
    let u1 = deterministic_hash_unit(x, y, seed);
    let u2 = deterministic_hash_unit(
        x.wrapping_add(1013),
        y.wrapping_add(1619),
        seed ^ (0x5bd1_e995_u32 as i32),
    );
    u1 + u2 - 1.0
}

/// Applies Film Look (Halation + Bloom + Cinema Print Finish + Shadow Fade + Vignette + Film Grain)
/// in-place to an RGBA buffer, matching `filmLookEngine.ts` 1:1.
pub fn apply_film_look_rgba(
    rgba: &mut [u8],
    width: u32,
    height: u32,
    spec: &FilmLookSpec,
    frame_seed: i32,
) {
    if !spec.enabled || width == 0 || height == 0 {
        return;
    }
    let normalized = spec.normalized();
    if !normalized.has_active_effect() {
        return;
    }

    let w = width as usize;
    let h = height as usize;
    let Some(pixel_count) = w.checked_mul(h) else {
        return;
    };
    let Some(required_bytes) = pixel_count.checked_mul(4) else {
        return;
    };
    if rgba.len() < required_bytes {
        return;
    }

    let base_dim = f64::from(width.min(height));
    let use_halation = normalized.halation_strength > 0.002;
    let use_bloom = normalized.bloom_strength > 0.002;
    let use_grain = normalized.grain_amount > 0.002;
    let use_monochrome =
        normalized.monochrome || normalized.preset_id.as_deref() == Some("silver_bw");
    let split_tone = normalized.split_tone;
    let use_split_tone = split_tone.abs() > 0.002;
    let use_warmth = normalized.warmth.abs() > 0.002;
    let use_shadow_fade = normalized.shadow_fade > 0.002;
    let use_vignette = normalized.vignette > 0.002;

    let mut scratch = if use_halation || use_bloom {
        vec![0.0_f32; pixel_count]
    } else {
        Vec::new()
    };

    // Stage 1: Highlight Mask Extraction & Separable Red-Orange Halation
    let mut halation_field: Option<Vec<f32>> = None;
    let mut hal_r = 1.0_f64;
    let mut hal_g = 0.35_f64;
    let mut hal_b = 0.05_f64;
    if use_halation {
        let mut field = vec![0.0_f32; pixel_count];
        let thresh = normalized.halation_threshold;
        let inv_span = 1.0 / (1.0 - thresh).max(0.02);

        for (i, slot) in field.iter_mut().enumerate() {
            let o = i * 4;
            if rgba[o + 3] == 0 {
                continue;
            }
            let r = f64::from(rgba[o]);
            let g = f64::from(rgba[o + 1]);
            let b = f64::from(rgba[o + 2]);
            let luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0;
            let peak = r.max(g).max(b) / 255.0;
            let energy = luma.max(peak * 0.94);
            if energy > thresh {
                let excess = ((energy - thresh) * inv_span).min(1.0);
                *slot = (excess * excess.sqrt()) as f32;
            }
        }

        let hal_radius = (normalized.halation_spread * (base_dim * 0.042).max(6.0))
            .round()
            .clamp(2.0, 28.0) as usize;
        separable_gaussian_approx_blur(&mut field, &mut scratch, w, h, hal_radius);

        let hue_t = (normalized.halation_hue_shift + 20.0) / 40.0;
        hal_r = 1.0;
        hal_g = 0.14 + hue_t * 0.42;
        hal_b = 0.02 + hue_t * 0.06;
        halation_field = Some(field);
    }

    // Stage 2: Optical Bloom / Pro-Mist Highlight Diffusion
    let mut bloom_rgb: Option<(Vec<f32>, Vec<f32>, Vec<f32>)> = None;
    if use_bloom {
        let mut br = vec![0.0_f32; pixel_count];
        let mut bg = vec![0.0_f32; pixel_count];
        let mut bb = vec![0.0_f32; pixel_count];
        let bloom_threshold = 0.46_f64;
        let inv_bloom_span = 1.0 / (1.0 - bloom_threshold);

        for i in 0..pixel_count {
            let o = i * 4;
            if rgba[o + 3] == 0 {
                continue;
            }
            let r = f64::from(rgba[o]);
            let g = f64::from(rgba[o + 1]);
            let b = f64::from(rgba[o + 2]);
            let luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0;
            if luma > bloom_threshold {
                let excess = ((luma - bloom_threshold) * inv_bloom_span).min(1.0);
                let weight = excess * excess;
                br[i] = (r * weight) as f32;
                bg[i] = (g * weight) as f32;
                bb[i] = (b * weight) as f32;
            }
        }

        let bloom_radius_px = (normalized.bloom_radius * (base_dim * 0.052).max(8.0))
            .round()
            .clamp(2.0, 32.0) as usize;
        separable_gaussian_approx_blur(&mut br, &mut scratch, w, h, bloom_radius_px);
        separable_gaussian_approx_blur(&mut bg, &mut scratch, w, h, bloom_radius_px);
        separable_gaussian_approx_blur(&mut bb, &mut scratch, w, h, bloom_radius_px);
        bloom_rgb = Some((br, bg, bb));
    }

    // Stage 3-5: Per-pixel composite
    let grain_cell = normalized.grain_size.cell_px();
    let grain_base_amp = normalized.grain_amount * normalized.grain_size.strength_scale() * 42.0;
    let halation_scale = normalized.halation_strength * 1.55;
    let bloom_scale = normalized.bloom_strength * 0.92;
    let shadow_floor = normalized.shadow_fade * 255.0 * 0.48;
    let shadow_scale = 1.0 - shadow_floor / 255.0;
    let inv_w = 1.0 / (w as f64);
    let inv_h = 1.0 / (h as f64);

    for y in 0..h {
        let ny = (y as f64 + 0.5) * inv_h - 0.5;
        let ny2 = ny * ny;
        let grain_y = if grain_cell > 1 {
            (y as i32) / grain_cell
        } else {
            y as i32
        };

        for x in 0..w {
            let i = y * w + x;
            let o = i * 4;
            if rgba[o + 3] == 0 {
                continue;
            }
            let mut r = f64::from(rgba[o]);
            let mut g = f64::from(rgba[o + 1]);
            let mut b = f64::from(rgba[o + 2]);

            if let Some(ref field) = halation_field {
                let h_val = f64::from(field[i]) * halation_scale;
                if h_val > 0.0005 {
                    r += h_val * hal_r * (255.0 - r * 0.42);
                    g += h_val * hal_g * (255.0 - g * 0.42);
                    b += h_val * hal_b * (255.0 - b * 0.42);
                }
            }

            if let Some((ref br_buf, ref bg_buf, ref bb_buf)) = bloom_rgb {
                let br = ((f64::from(br_buf[i]) / 255.0) * bloom_scale).clamp(0.0, 0.95);
                let bg = ((f64::from(bg_buf[i]) / 255.0) * bloom_scale).clamp(0.0, 0.95);
                let bb = ((f64::from(bb_buf[i]) / 255.0) * bloom_scale).clamp(0.0, 0.95);
                r = 255.0 - (255.0 - r.min(255.0)) * (1.0 - br);
                g = 255.0 - (255.0 - g.min(255.0)) * (1.0 - bg);
                b = 255.0 - (255.0 - b.min(255.0)) * (1.0 - bb);
            }

            if use_monochrome {
                let mono_raw = 0.28 * r + 0.6 * g + 0.12 * b;
                let m = (mono_raw / 255.0).clamp(0.0, 1.0);
                let s_curve = m + 0.065
                    * (std::f64::consts::PI * (2.0 * m - 1.0)).sin()
                    * (1.0 - (2.0 * m - 1.0).abs());
                let mono = (s_curve * 255.0).clamp(0.0, 255.0);
                r = mono;
                g = mono;
                b = mono;
                if use_warmth {
                    r += normalized.warmth * 16.0 * m;
                    g += normalized.warmth * 5.0 * m;
                    b -= normalized.warmth * 14.0 * m;
                }
            } else {
                let luma_norm = ((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0).clamp(0.0, 1.0);
                if use_split_tone {
                    let shadow_weight = (1.0 - luma_norm) * (1.0 - luma_norm);
                    let highlight_weight = luma_norm * luma_norm;
                    let st_shift = split_tone * 22.0;
                    r -= st_shift * 0.85 * shadow_weight;
                    g += st_shift * 0.34 * shadow_weight;
                    b += st_shift * 0.78 * shadow_weight;
                    r += st_shift * 0.92 * highlight_weight;
                    g += st_shift * 0.3 * highlight_weight;
                    b -= st_shift * 0.72 * highlight_weight;
                }
                if use_warmth {
                    let warm_weight = 0.38 + 0.62 * luma_norm;
                    r += normalized.warmth * 24.0 * warm_weight;
                    g += normalized.warmth * 7.0 * warm_weight;
                    b -= normalized.warmth * 22.0 * warm_weight;
                }
            }

            if use_shadow_fade {
                r = shadow_floor + r.max(0.0) * shadow_scale;
                g = shadow_floor + g.max(0.0) * shadow_scale;
                b = shadow_floor + b.max(0.0) * shadow_scale;
            }

            if use_vignette {
                let nx = (x as f64 + 0.5) * inv_w - 0.5;
                let d2 = (nx * nx + ny2) * 4.0;
                if d2 > 0.25 {
                    let v = ((d2 - 0.25) / 1.75).min(1.0);
                    let atten = (1.0 - normalized.vignette * 0.72 * v * v).max(0.18);
                    r *= atten;
                    g *= atten;
                    b *= atten;
                }
            }

            if use_grain {
                let luma_for_grain =
                    ((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0).clamp(0.0, 1.0);
                let midtone_bell = 4.0 * luma_for_grain * (1.0 - luma_for_grain);
                let grain_envelope = 0.18 + 0.82 * midtone_bell;
                let grain_x = if grain_cell > 1 {
                    (x as i32) / grain_cell
                } else {
                    x as i32
                };

                let mut n_luma = deterministic_bell_noise(grain_x, grain_y, frame_seed);
                if grain_cell > 1 {
                    let sub_noise =
                        deterministic_bell_noise(x as i32, y as i32, frame_seed.wrapping_add(31));
                    n_luma = n_luma * 0.78 + sub_noise * 0.22;
                }

                let delta_luma = n_luma * grain_base_amp * grain_envelope;
                if use_monochrome {
                    r += delta_luma;
                    g += delta_luma;
                    b += delta_luma;
                } else {
                    let chroma_r =
                        deterministic_bell_noise(grain_x, grain_y, frame_seed.wrapping_add(97))
                            * 0.16;
                    let chroma_b =
                        deterministic_bell_noise(grain_x, grain_y, frame_seed.wrapping_add(193))
                            * 0.16;
                    let chroma_amp = grain_base_amp * grain_envelope;
                    r += delta_luma + chroma_r * chroma_amp;
                    g += delta_luma;
                    b += delta_luma + chroma_b * chroma_amp;
                }
            }

            rgba[o] = clamp_u8(r);
            rgba[o + 1] = clamp_u8(g);
            rgba[o + 2] = clamp_u8(b);
        }
    }
}

/// Computes the deterministic frame seed shared between Preview (`render_timeline_frame`)
/// and Export (`feed_layer_to_fifo`) so film grain matches identically on the same timestamp.
pub fn film_grain_frame_seed(time_ms: u32, fps: u32) -> i32 {
    let fps_f = f64::from(fps.max(1));
    ((f64::from(time_ms) * fps_f) / 1_000.0).round() as i32
}

/// Unified pure-domain clip color pipeline shared identically by still-frame Preview
/// (`frame_renderer`) and MP4 Export (`smooth_zoom_renderer`).
///
/// Pipeline order:
/// 1. Primary + custom serial nodes (`evaluate_effective_grade_with_node_graph`)
/// 2. Secondary stage honoring `serial` vs `parallel` topology & node bypass flags:
///    - Power Window (`show_mask_overlay` ONLY when `include_preview_overlays == true`)
///    - Secondary HSL Qualifier (`show_matte_overlay` ONLY when `include_preview_overlays == true`)
///    - Selective Color Curves (Hue vs Hue/Sat/Lum + Lum vs Sat)
/// 3. Output stage (if `!lut_bypassed`):
///    - 3D/1D `.cube` LUT (built-in 6 studio LUTs or project custom `.cube`)
///    - Film Look (Halation -> Bloom -> Print Finish -> Shadow Fade -> Vignette -> Deterministic Grain)
#[allow(clippy::too_many_arguments)]
pub fn apply_clip_color_pipeline_rgba(
    rgba: &mut [u8],
    width: u32,
    height: u32,
    base_adjustment: &ClipColorAdjustment,
    advanced_color: Option<&ClipAdvancedColorSpec>,
    custom_luts: &BTreeMap<String, CustomLutEntry>,
    frame_seed: i32,
    include_preview_overlays: bool,
) {
    let node_graph = advanced_color.and_then(|c| c.node_graph.as_ref());
    let effective_adj = evaluate_effective_grade_with_node_graph(base_adjustment, node_graph);
    apply_base_color_adjustment_rgba(rgba, &effective_adj);

    let Some(adv) = advanced_color else {
        return;
    };

    let summary = node_graph.map(|g| g.summarize()).unwrap_or_default();
    let topology = node_graph.map_or(ColorNodeTopology::Serial, |g| g.topology);

    let active_pw = (!summary.power_window_bypassed)
        .then(|| {
            adv.power_window
                .as_ref()
                .filter(|pw| pw.is_active(include_preview_overlays))
        })
        .flatten();
    let active_hsl = (!summary.hsl_bypassed)
        .then(|| {
            adv.hsl_qualifier
                .as_ref()
                .filter(|hsl| hsl.is_active(include_preview_overlays))
        })
        .flatten();

    match (topology, active_pw, active_hsl) {
        (ColorNodeTopology::Parallel, Some(pw), Some(hsl)) => {
            let valid_px = (width as usize)
                .checked_mul(height as usize)
                .filter(|total_px| total_px.checked_mul(4).is_some())
                .map_or(0, |total_px| total_px.min(rgba.len() / 4));
            if valid_px > 0 {
                let valid_bytes = valid_px * 4;
                let base_rgba = rgba[..valid_bytes].to_vec();
                let mut branch_a = base_rgba.clone();
                let mut branch_b = base_rgba.clone();
                apply_power_window_rgba(&mut branch_a, width, height, pw, include_preview_overlays);
                apply_hsl_qualifier_rgba(
                    &mut branch_b,
                    width,
                    height,
                    hsl,
                    include_preview_overlays,
                );
                for (((dst_px, base_px), a_px), b_px) in rgba[..valid_bytes]
                    .as_chunks_mut::<4>()
                    .0
                    .iter_mut()
                    .zip(base_rgba.as_chunks::<4>().0.iter())
                    .zip(branch_a.as_chunks::<4>().0.iter())
                    .zip(branch_b.as_chunks::<4>().0.iter())
                {
                    if dst_px[3] == 0 {
                        continue;
                    }
                    for ch in 0..3 {
                        let base_v = i32::from(base_px[ch]);
                        let a_v = i32::from(a_px[ch]);
                        let b_v = i32::from(b_px[ch]);
                        let mixed = (base_v + (a_v - base_v) + (b_v - base_v)).clamp(0, 255);
                        dst_px[ch] = mixed as u8;
                    }
                }
            }
        }
        (_, pw_opt, hsl_opt) => {
            if let Some(pw) = pw_opt {
                apply_power_window_rgba(rgba, width, height, pw, include_preview_overlays);
            }
            if let Some(hsl) = hsl_opt {
                apply_hsl_qualifier_rgba(rgba, width, height, hsl, include_preview_overlays);
            }
        }
    }

    if !summary.hsl_bypassed {
        if let Some(ref curves) = adv.color_curves {
            if curves.has_active_effect() {
                apply_color_curves_rgba(rgba, curves);
            }
        }
    }

    if !summary.lut_bypassed {
        if let Some(ref lut_spec) = adv.lut {
            if lut_spec.is_active() {
                if let Some(ref lut_id) = lut_spec.selected_lut_id {
                    if let Some(parsed) = resolve_cube_lut(lut_id, custom_luts) {
                        apply_cube_lut_rgba(rgba, parsed.as_ref(), lut_spec.intensity);
                    }
                }
            }
        }
        if let Some(ref film_look) = adv.film_look {
            if film_look.has_active_effect() {
                apply_film_look_rgba(rgba, width, height, film_look, frame_seed);
            }
        }
    }
}
