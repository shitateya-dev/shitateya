use std::borrow::Cow;
use std::collections::BTreeMap;
use std::sync::OnceLock;

use super::advanced_color::CustomLutEntry;

const MIN_LUT_3D_SIZE: usize = 2;
const MAX_LUT_3D_SIZE: usize = 129;
const MIN_LUT_1D_SIZE: usize = 2;
const MAX_LUT_1D_SIZE: usize = 65_536;
const STUDIO_LUT_DIMENSION: usize = 17;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CubeLutKind {
    Lut3d,
    Lut1d,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedCubeLut {
    pub id: String,
    pub title: String,
    pub kind: CubeLutKind,
    pub size: usize,
    pub domain_min: [f32; 3],
    pub domain_max: [f32; 3],
    pub data: Vec<f32>,
}

#[inline]
fn clamp01(v: f64) -> f64 {
    if !v.is_finite() || v <= 0.0 {
        0.0
    } else if v >= 1.0 {
        1.0
    } else {
        v
    }
}

#[inline]
fn clamp01_f32(v: f32) -> f32 {
    if !v.is_finite() || v <= 0.0 {
        0.0
    } else if v >= 1.0 {
        1.0
    } else {
        v
    }
}

#[inline]
fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

#[inline]
fn smoothstep(edge0: f64, edge1: f64, x: f64) -> f64 {
    if (edge1 - edge0).abs() < 1e-12 {
        return if x < edge0 { 0.0 } else { 1.0 };
    }
    let t = clamp01((x - edge0) / (edge1 - edge0));
    t * t * (3.0 - 2.0 * t)
}

#[inline]
fn rec709_luma(r: f64, g: f64, b: f64) -> f64 {
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

#[inline]
fn apply_filmic_s_curve(value: f64, strength: f64) -> f64 {
    let x = clamp01(value);
    let s_curve = x * x * (3.0 - 2.0 * x);
    clamp01(lerp(x, s_curve, strength))
}

/// Parses a `.cube` `TITLE` line while preserving `#` inside leading quotes,
/// handling escaped quotes/backslashes (`\"`, `\'`, `\\`), keeping Windows-style
/// backslashes literal, and stripping trailing `#` comments only outside quotes.
/// Unquoted titles split at the first `#` so apostrophes (e.g. `Director's Look`)
/// never open a quote span.
fn parse_cube_title_line(raw_line: &str) -> Option<String> {
    let trimmed = raw_line.trim_start();
    let mut split_iter = trimmed.splitn(2, char::is_whitespace);
    let keyword = split_iter.next().unwrap_or("");
    if !keyword.eq_ignore_ascii_case("TITLE") {
        return None;
    }
    let rest = split_iter.next().unwrap_or("").trim_start();
    let Some(first_ch) = rest.chars().next() else {
        return Some(String::new());
    };
    if first_ch != '"' && first_ch != '\'' {
        let uncommented = rest.split('#').next().unwrap_or("").trim();
        return Some(uncommented.to_string());
    }

    let mut chars = rest[first_ch.len_utf8()..].chars().peekable();
    let mut out = String::new();
    let mut escaped = false;
    while let Some(ch) = chars.next() {
        if escaped {
            out.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' && matches!(chars.peek(), Some(&next) if next == first_ch || next == '\\') {
            escaped = true;
            continue;
        }
        if ch == first_ch {
            return Some(out.trim().to_string());
        }
        out.push(ch);
    }

    // Unclosed quote: preserve the rest verbatim instead of dropping `#...`.
    Some(rest.trim_end().to_string())
}

/// Parses an Adobe / Iridas `.cube` 3D or 1D LUT text into a validated [`ParsedCubeLut`].
pub fn parse_cube_lut(text: &str, id: &str, fallback_title: &str) -> Result<ParsedCubeLut, String> {
    let normalized = text.strip_prefix('\u{feff}').unwrap_or(text);
    if normalized.trim().is_empty() {
        return Err("LUT データが空です。有効な .cube ファイルを指定してください。".to_string());
    }

    let mut title = String::new();
    let mut kind: Option<CubeLutKind> = None;
    let mut size: usize = 0;
    let mut domain_min = [0.0_f32; 3];
    let mut domain_max = [1.0_f32; 3];
    let mut raw_values: Vec<f32> = Vec::new();

    for (index, raw_line) in normalized.lines().enumerate() {
        let line_no = index + 1;
        if let Some(parsed_title) = parse_cube_title_line(raw_line) {
            title = parsed_title;
            continue;
        }
        let uncommented = raw_line.split('#').next().unwrap_or("").trim();
        if uncommented.is_empty() {
            continue;
        }

        let mut split_iter = uncommented.splitn(2, char::is_whitespace);
        let keyword = split_iter.next().unwrap_or("").to_ascii_uppercase();
        let rest = split_iter.next().unwrap_or("").trim();

        if keyword == "LUT_3D_SIZE" || keyword == "LUT_1D_SIZE" {
            let parsed_kind = if keyword == "LUT_3D_SIZE" {
                CubeLutKind::Lut3d
            } else {
                CubeLutKind::Lut1d
            };
            if kind.is_some() {
                return Err(format!("{line_no}行目: {keyword} が重複指定されています。"));
            }
            let tokens: Vec<&str> = rest.split_whitespace().collect();
            if tokens.len() != 1 {
                return Err(format!(
                    "{line_no}行目: {keyword} の次元指定が不正です（1 つの整数が必要です）。"
                ));
            }
            let parsed_size: usize = tokens[0].parse().map_err(|_| {
                format!(
                    "{line_no}行目: {keyword} の値「{}」を整数として解釈できません。",
                    tokens[0]
                )
            })?;
            let (min_s, max_s) = match parsed_kind {
                CubeLutKind::Lut3d => (MIN_LUT_3D_SIZE, MAX_LUT_3D_SIZE),
                CubeLutKind::Lut1d => (MIN_LUT_1D_SIZE, MAX_LUT_1D_SIZE),
            };
            if parsed_size < min_s || parsed_size > max_s {
                return Err(format!(
                    "{line_no}行目: {keyword} の値 {parsed_size} は範囲外です（{min_s}〜{max_s}）。"
                ));
            }
            kind = Some(parsed_kind);
            size = parsed_size;
            continue;
        }

        if keyword == "DOMAIN_MIN" || keyword == "DOMAIN_MAX" {
            let tokens: Vec<&str> = rest.split_whitespace().collect();
            if tokens.len() != 3 {
                return Err(format!(
                    "{line_no}行目: {keyword} には R G B の 3 つの数値が必要です。"
                ));
            }
            let r: f32 = tokens[0]
                .parse()
                .ok()
                .filter(|v: &f32| v.is_finite())
                .ok_or_else(|| format!("{line_no}行目: {keyword} に数値以外の値があります。"))?;
            let g: f32 = tokens[1]
                .parse()
                .ok()
                .filter(|v: &f32| v.is_finite())
                .ok_or_else(|| format!("{line_no}行目: {keyword} に数値以外の値があります。"))?;
            let b: f32 = tokens[2]
                .parse()
                .ok()
                .filter(|v: &f32| v.is_finite())
                .ok_or_else(|| format!("{line_no}行目: {keyword} に数値以外の値があります。"))?;
            if keyword == "DOMAIN_MIN" {
                domain_min = [r, g, b];
            } else {
                domain_max = [r, g, b];
            }
            continue;
        }

        if keyword == "LUT_3D_INPUT_RANGE" || keyword == "LUT_1D_INPUT_RANGE" {
            let tokens: Vec<&str> = rest.split_whitespace().collect();
            if tokens.len() != 2 {
                return Err(format!(
                    "{line_no}行目: {keyword} には最小値・最大値の 2 つの数値が必要です。"
                ));
            }
            let min_val: f32 = tokens[0]
                .parse()
                .ok()
                .filter(|v: &f32| v.is_finite())
                .ok_or_else(|| format!("{line_no}行目: {keyword} に数値以外の値があります。"))?;
            let max_val: f32 = tokens[1]
                .parse()
                .ok()
                .filter(|v: &f32| v.is_finite())
                .ok_or_else(|| format!("{line_no}行目: {keyword} に数値以外の値があります。"))?;
            domain_min = [min_val; 3];
            domain_max = [max_val; 3];
            continue;
        }

        let tokens: Vec<&str> = uncommented.split_whitespace().collect();
        if tokens.len() != 3 {
            return Err(format!(
                "{line_no}行目: RGB エントリは 3 つの数値で構成する必要があります（検出: {} 項目）。",
                tokens.len()
            ));
        }
        let r: f32 = tokens[0]
            .parse()
            .ok()
            .filter(|v: &f32| v.is_finite())
            .ok_or_else(|| format!("{line_no}行目: 数値以外の値「{uncommented}」があります。"))?;
        let g: f32 = tokens[1]
            .parse()
            .ok()
            .filter(|v: &f32| v.is_finite())
            .ok_or_else(|| format!("{line_no}行目: 数値以外の値「{uncommented}」があります。"))?;
        let b: f32 = tokens[2]
            .parse()
            .ok()
            .filter(|v: &f32| v.is_finite())
            .ok_or_else(|| format!("{line_no}行目: 数値以外の値「{uncommented}」があります。"))?;
        raw_values.push(r);
        raw_values.push(g);
        raw_values.push(b);
    }

    let Some(kind) = kind else {
        return Err(
            ".cube ヘッダーに LUT_3D_SIZE または LUT_1D_SIZE が見つかりません。".to_string(),
        );
    };
    if size == 0 {
        return Err("LUT サイズが 0 です。".to_string());
    }

    for ch in 0..3 {
        let span = domain_max[ch] - domain_min[ch];
        let inv_span = ((size - 1) as f32) / span;
        if domain_min[ch] >= domain_max[ch]
            || !span.is_finite()
            || span <= 0.0
            || !inv_span.is_finite()
        {
            return Err(
                "DOMAIN_MIN / DOMAIN_MAX の範囲が不正（非有限または極小）です。".to_string(),
            );
        }
    }

    let expected_entries = match kind {
        CubeLutKind::Lut3d => size * size * size,
        CubeLutKind::Lut1d => size,
    };
    let actual_entries = raw_values.len() / 3;
    if actual_entries != expected_entries {
        return Err(format!(
            "色テーブルの行数が一致しません（期待: {expected_entries} 行、実際: {actual_entries} 行）。"
        ));
    }

    let resolved_title = if !title.is_empty() {
        title
    } else if !fallback_title.trim().is_empty() {
        fallback_title.trim().to_string()
    } else {
        "Custom LUT".to_string()
    };

    Ok(ParsedCubeLut {
        id: id.to_string(),
        title: resolved_title,
        kind,
        size,
        domain_min,
        domain_max,
        data: raw_values,
    })
}

fn build_procedural_3d_lut(
    id: &str,
    title: &str,
    transform: fn(f64, f64, f64) -> [f64; 3],
) -> ParsedCubeLut {
    let size = STUDIO_LUT_DIMENSION;
    let mut data = vec![0.0_f32; size * size * size * 3];
    let denom = (size - 1) as f64;
    let mut offset = 0usize;

    for b_idx in 0..size {
        let b = (b_idx as f64) / denom;
        for g_idx in 0..size {
            let g = (g_idx as f64) / denom;
            for r_idx in 0..size {
                let r = (r_idx as f64) / denom;
                let [out_r, out_g, out_b] = transform(r, g, b);
                data[offset] = clamp01(out_r) as f32;
                data[offset + 1] = clamp01(out_g) as f32;
                data[offset + 2] = clamp01(out_b) as f32;
                offset += 3;
            }
        }
    }

    ParsedCubeLut {
        id: id.to_string(),
        title: title.to_string(),
        kind: CubeLutKind::Lut3d,
        size,
        domain_min: [0.0, 0.0, 0.0],
        domain_max: [1.0, 1.0, 1.0],
        data,
    }
}

fn grade_kodak_2383(r: f64, g: f64, b: f64) -> [f64; 3] {
    let mut cr = apply_filmic_s_curve(r, 0.34);
    let mut cg = apply_filmic_s_curve(g, 0.34);
    let mut cb = apply_filmic_s_curve(b, 0.34);

    let luma = rec709_luma(cr, cg, cb);
    let shadow_weight = 1.0 - smoothstep(0.05, 0.52, luma);
    let highlight_weight = smoothstep(0.45, 0.96, luma);

    cr = cr - shadow_weight * 0.055 + highlight_weight * 0.068;
    cg = cg + shadow_weight * 0.018 + highlight_weight * 0.026;
    cb = cb + shadow_weight * 0.062 - highlight_weight * 0.074;

    let post_luma = rec709_luma(cr, cg, cb);
    let sat_gain = 1.07 - 0.12 * highlight_weight;
    cr = post_luma + (cr - post_luma) * sat_gain;
    cg = post_luma + (cg - post_luma) * sat_gain;
    cb = post_luma + (cb - post_luma) * sat_gain;

    [clamp01(cr), clamp01(cg), clamp01(cb)]
}

fn grade_teal_orange(r: f64, g: f64, b: f64) -> [f64; 3] {
    let mut cr = apply_filmic_s_curve(r, 0.28);
    let mut cg = apply_filmic_s_curve(g, 0.28);
    let mut cb = apply_filmic_s_curve(b, 0.28);

    let luma = rec709_luma(cr, cg, cb);
    let shadow_weight = 1.0 - smoothstep(0.08, 0.56, luma);
    let warm_weight = smoothstep(0.32, 0.92, luma);

    cr = cr - shadow_weight * 0.11 + warm_weight * 0.115;
    cg = cg + shadow_weight * 0.045 + warm_weight * 0.032;
    cb = cb + shadow_weight * 0.115 - warm_weight * 0.125;

    let post_luma = rec709_luma(cr, cg, cb);
    let sat_gain = 1.12;
    cr = post_luma + (cr - post_luma) * sat_gain;
    cg = post_luma + (cg - post_luma) * sat_gain;
    cb = post_luma + (cb - post_luma) * sat_gain;

    [clamp01(cr), clamp01(cg), clamp01(cb)]
}

fn grade_fuji_eterna(r: f64, g: f64, b: f64) -> [f64; 3] {
    let compress = |v: f64| 0.042 + clamp01(v) * 0.895;
    let mut cr = compress(r);
    let mut cg = compress(g);
    let mut cb = compress(b);

    let luma = rec709_luma(cr, cg, cb);
    cr = lerp(luma, cr, 0.76);
    cg = lerp(luma, cg, 0.76);
    cb = lerp(luma, cb, 0.76);

    let shadow_weight = 1.0 - smoothstep(0.1, 0.55, luma);
    let high_weight = smoothstep(0.55, 0.95, luma);
    cr = cr - shadow_weight * 0.018 + high_weight * 0.015;
    cg = cg + shadow_weight * 0.022 + high_weight * 0.01;
    cb = cb + shadow_weight * 0.016 - high_weight * 0.018;

    [clamp01(cr), clamp01(cg), clamp01(cb)]
}

fn grade_monochrome_noir(r: f64, g: f64, b: f64) -> [f64; 3] {
    let mono = clamp01(0.32 * r + 0.56 * g + 0.12 * b);
    let curved = apply_filmic_s_curve(mono, 0.68);
    let noir = clamp01((curved - 0.5) * 1.14 + 0.5);
    [noir, noir, noir]
}

fn grade_warm_golden(r: f64, g: f64, b: f64) -> [f64; 3] {
    let luma = rec709_luma(r, g, b);
    let mid_high_weight = smoothstep(0.18, 0.88, luma);
    let shadow_lift = (1.0 - smoothstep(0.0, 0.4, luma)) * 0.028;

    let mut cr = clamp01(r + shadow_lift + 0.032 + mid_high_weight * 0.092);
    let mut cg = clamp01(g + shadow_lift * 0.85 + 0.012 + mid_high_weight * 0.044);
    let mut cb = clamp01(b + shadow_lift * 0.4 - 0.024 - mid_high_weight * 0.088);

    let post_luma = rec709_luma(cr, cg, cb);
    let sat_gain = 1.09;
    cr = post_luma + (cr - post_luma) * sat_gain;
    cg = post_luma + (cg - post_luma) * sat_gain;
    cb = post_luma + (cb - post_luma) * sat_gain;

    [clamp01(cr), clamp01(cg), clamp01(cb)]
}

fn grade_clean_commercial(r: f64, g: f64, b: f64) -> [f64; 3] {
    let mut cr = apply_filmic_s_curve(r, 0.22);
    let mut cg = apply_filmic_s_curve(g, 0.22);
    let mut cb = apply_filmic_s_curve(b, 0.22);

    let mid_luma = rec709_luma(cr, cg, cb);
    let mid_bell = 4.0 * mid_luma * (1.0 - mid_luma);
    let lift = mid_bell * 0.024;
    cr = clamp01(cr + lift);
    cg = clamp01(cg + lift);
    cb = clamp01(cb + lift);

    let max_c = cr.max(cg).max(cb);
    let min_c = cr.min(cg).min(cb);
    let current_sat = if max_c > 0.0 {
        (max_c - min_c) / max_c
    } else {
        0.0
    };
    let vibrance_boost = 1.0 + 0.24 * (1.0 - current_sat * 0.65);
    let post_luma = rec709_luma(cr, cg, cb);

    cr = post_luma + (cr - post_luma) * vibrance_boost;
    cg = post_luma + (cg - post_luma) * vibrance_boost;
    cb = post_luma + (cb - post_luma) * vibrance_boost;

    [clamp01(cr), clamp01(cg), clamp01(cb)]
}

static STUDIO_LUT_PACK: OnceLock<Vec<ParsedCubeLut>> = OnceLock::new();

pub fn builtin_studio_luts() -> &'static [ParsedCubeLut] {
    STUDIO_LUT_PACK
        .get_or_init(|| {
            vec![
                build_procedural_3d_lut("kodak-2383", "Kodak 2383 Film Print", grade_kodak_2383),
                build_procedural_3d_lut(
                    "teal-orange",
                    "Cinematic Teal & Orange",
                    grade_teal_orange,
                ),
                build_procedural_3d_lut("fuji-eterna", "Fuji Eterna Soft", grade_fuji_eterna),
                build_procedural_3d_lut(
                    "monochrome-noir",
                    "Monochrome Noir",
                    grade_monochrome_noir,
                ),
                build_procedural_3d_lut("warm-golden", "Golden Hour Warm", grade_warm_golden),
                build_procedural_3d_lut(
                    "clean-commercial",
                    "Clean Commercial",
                    grade_clean_commercial,
                ),
            ]
        })
        .as_slice()
}

pub fn builtin_studio_lut_by_id(id: &str) -> Option<&'static ParsedCubeLut> {
    builtin_studio_luts().iter().find(|lut| lut.id == id)
}

pub fn resolve_cube_lut(
    selected_lut_id: &str,
    custom_luts: &BTreeMap<String, CustomLutEntry>,
) -> Option<Cow<'static, ParsedCubeLut>> {
    if let Some(custom) = custom_luts.get(selected_lut_id) {
        if let Ok(parsed) = parse_cube_lut(&custom.cube_text, &custom.id, &custom.title) {
            return Some(Cow::Owned(parsed));
        }
    }
    builtin_studio_lut_by_id(selected_lut_id).map(Cow::Borrowed)
}

fn has_valid_cube_domain(lut: &ParsedCubeLut) -> bool {
    if lut.size < 2 {
        return false;
    }
    let expected_entries = match lut.kind {
        CubeLutKind::Lut3d => lut
            .size
            .checked_mul(lut.size)
            .and_then(|v| v.checked_mul(lut.size)),
        CubeLutKind::Lut1d => Some(lut.size),
    };
    let Some(entries) = expected_entries.and_then(|e| e.checked_mul(3)) else {
        return false;
    };
    if lut.data.len() < entries {
        return false;
    }
    let max_idx = (lut.size - 1) as f32;
    for ch in 0..3 {
        let min_v = lut.domain_min[ch];
        let max_v = lut.domain_max[ch];
        let span = max_v - min_v;
        if !min_v.is_finite()
            || !max_v.is_finite()
            || !span.is_finite()
            || span <= 0.0
            || !(max_idx / span).is_finite()
        {
            return false;
        }
    }
    true
}

fn sample_lut_1d(lut: &ParsedCubeLut, r: f32, g: f32, b: f32) -> [f32; 3] {
    let max_idx = (lut.size - 1) as f32;
    let max_idx_usize = lut.size - 1;
    let sample_ch = |val: f32, ch: usize| -> f32 {
        let span = lut.domain_max[ch] - lut.domain_min[ch];
        let u = if span.is_finite() && span > 0.0 {
            clamp01_f32((val - lut.domain_min[ch]) / span)
        } else {
            0.0
        };
        let scaled = u * max_idx;
        let i0 = (scaled.floor() as usize).min(max_idx_usize);
        let i1 = (i0 + 1).min(max_idx_usize);
        let frac = scaled - (i0 as f32);
        let v0 = lut.data[i0 * 3 + ch];
        let v1 = lut.data[i1 * 3 + ch];
        clamp01_f32(v0 + (v1 - v0) * frac)
    };
    [sample_ch(r, 0), sample_ch(g, 1), sample_ch(b, 2)]
}

/// Applies a 3D or 1D `.cube` LUT in-place to an RGBA buffer, blending by `intensity` in `[0, 1]`.
pub fn apply_cube_lut_rgba(rgba: &mut [u8], lut: &ParsedCubeLut, intensity: f64) {
    let mix = clamp01(intensity) as f32;
    if mix <= 1e-6 || !has_valid_cube_domain(lut) {
        return;
    }

    let inv255 = 1.0_f32 / 255.0_f32;

    if lut.kind == CubeLutKind::Lut1d {
        for px in rgba.as_chunks_mut::<4>().0 {
            if px[3] == 0 {
                continue;
            }
            let sr = f32::from(px[0]) * inv255;
            let sg = f32::from(px[1]) * inv255;
            let sb = f32::from(px[2]) * inv255;
            let [tr, tg, tb] = sample_lut_1d(lut, sr, sg, sb);
            px[0] = ((sr + (tr - sr) * mix).clamp(0.0, 1.0) * 255.0).round() as u8;
            px[1] = ((sg + (tg - sg) * mix).clamp(0.0, 1.0) * 255.0).round() as u8;
            px[2] = ((sb + (tb - sb) * mix).clamp(0.0, 1.0) * 255.0).round() as u8;
        }
        return;
    }

    let size = lut.size;
    let max_idx_usize = size - 1;
    let max_idx = max_idx_usize as f32;
    let min_r = lut.domain_min[0];
    let min_g = lut.domain_min[1];
    let min_b = lut.domain_min[2];
    let inv_span_r = if lut.domain_max[0] > min_r {
        max_idx / (lut.domain_max[0] - min_r)
    } else {
        0.0
    };
    let inv_span_g = if lut.domain_max[1] > min_g {
        max_idx / (lut.domain_max[1] - min_g)
    } else {
        0.0
    };
    let inv_span_b = if lut.domain_max[2] > min_b {
        max_idx / (lut.domain_max[2] - min_b)
    } else {
        0.0
    };
    let stride_g = size;
    let stride_b = size * size;
    let data = lut.data.as_slice();

    for px in rgba.as_chunks_mut::<4>().0 {
        if px[3] == 0 {
            continue;
        }
        let sr = f32::from(px[0]) * inv255;
        let sg = f32::from(px[1]) * inv255;
        let sb = f32::from(px[2]) * inv255;

        let fr_scaled = ((sr - min_r) * inv_span_r).clamp(0.0, max_idx);
        let fg_scaled = ((sg - min_g) * inv_span_g).clamp(0.0, max_idx);
        let fb_scaled = ((sb - min_b) * inv_span_b).clamp(0.0, max_idx);

        let r0 = fr_scaled.floor() as usize;
        let g0 = fg_scaled.floor() as usize;
        let b0 = fb_scaled.floor() as usize;
        let r1 = (r0 + 1).min(max_idx_usize);
        let g1 = (g0 + 1).min(max_idx_usize);
        let b1 = (b0 + 1).min(max_idx_usize);

        let dr = fr_scaled - (r0 as f32);
        let dg = fg_scaled - (g0 as f32);
        let db = fb_scaled - (b0 as f32);

        let o000 = (b0 * stride_b + g0 * stride_g + r0) * 3;
        let o100 = (b0 * stride_b + g0 * stride_g + r1) * 3;
        let o010 = (b0 * stride_b + g1 * stride_g + r0) * 3;
        let o110 = (b0 * stride_b + g1 * stride_g + r1) * 3;
        let o001 = (b1 * stride_b + g0 * stride_g + r0) * 3;
        let o101 = (b1 * stride_b + g0 * stride_g + r1) * 3;
        let o011 = (b1 * stride_b + g1 * stride_g + r0) * 3;
        let o111 = (b1 * stride_b + g1 * stride_g + r1) * 3;

        let interp = |ch: usize| -> f32 {
            let c00 = data[o000 + ch] + (data[o100 + ch] - data[o000 + ch]) * dr;
            let c10 = data[o010 + ch] + (data[o110 + ch] - data[o010 + ch]) * dr;
            let c01 = data[o001 + ch] + (data[o101 + ch] - data[o001 + ch]) * dr;
            let c11 = data[o011 + ch] + (data[o111 + ch] - data[o011 + ch]) * dr;
            let c0 = c00 + (c10 - c00) * dg;
            let c1 = c01 + (c11 - c01) * dg;
            clamp01_f32(c0 + (c1 - c0) * db)
        };

        let tr = interp(0);
        let tg = interp(1);
        let tb = interp(2);

        px[0] = ((sr + (tr - sr) * mix).clamp(0.0, 1.0) * 255.0).round() as u8;
        px[1] = ((sg + (tg - sg) * mix).clamp(0.0, 1.0) * 255.0).round() as u8;
        px[2] = ((sb + (tb - sb) * mix).clamp(0.0, 1.0) * 255.0).round() as u8;
    }
}
