//! Pure Photoshop-compatible Levels and Master + 8-band selective HSL color grading
//! evaluated in perceptual sRGB `[0.0, 1.0]` space and converted cleanly to/from `LinearCanvas`.

use serde::{Deserialize, Serialize};

use crate::features::render::domain::color_space::{linear_to_srgb, srgb_to_linear};
use crate::features::render::domain::{LinearCanvas, RenderError};

const fn default_levels_gamma() -> f64 {
    1.0
}

const fn default_levels_white() -> f64 {
    255.0
}

/// Single-channel Levels curve parameters in Photoshop 8-bit `[0..255]` tone units.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct RenderLevelsChannel {
    #[serde(default, alias = "inputBlack", alias = "input_black")]
    pub in_black: f64,
    #[serde(default = "default_levels_gamma")]
    pub gamma: f64,
    #[serde(
        default = "default_levels_white",
        alias = "inputWhite",
        alias = "input_white"
    )]
    pub in_white: f64,
    #[serde(default, alias = "outputBlack", alias = "output_black")]
    pub out_black: f64,
    #[serde(
        default = "default_levels_white",
        alias = "outputWhite",
        alias = "output_white"
    )]
    pub out_white: f64,
}

impl Default for RenderLevelsChannel {
    fn default() -> Self {
        Self {
            in_black: 0.0,
            gamma: 1.0,
            in_white: 255.0,
            out_black: 0.0,
            out_white: 255.0,
        }
    }
}

impl RenderLevelsChannel {
    pub fn is_identity(&self) -> bool {
        self.in_black.abs() <= 1e-6
            && (self.gamma - 1.0).abs() <= 1e-6
            && (self.in_white - 255.0).abs() <= 1e-6
            && self.out_black.abs() <= 1e-6
            && (self.out_white - 255.0).abs() <= 1e-6
    }

    pub fn validate(&self, channel_name: &str) -> Result<(), RenderError> {
        let checks = [
            ("in_black", self.in_black, 0.0, 254.0),
            ("gamma", self.gamma, 0.1, 10.0),
            ("in_white", self.in_white, 1.0, 255.0),
            ("out_black", self.out_black, 0.0, 255.0),
            ("out_white", self.out_white, 0.0, 255.0),
        ];
        for (field, val, min, max) in checks {
            if !val.is_finite() || val < min || val > max {
                return Err(RenderError::InvalidRequest(format!(
                    "Levels '{channel_name}.{field}' must be finite and within [{min}, {max}]"
                )));
            }
        }
        if self.in_white <= self.in_black {
            return Err(RenderError::InvalidRequest(format!(
                "Levels '{channel_name}.in_white' ({}) must exceed in_black ({})",
                self.in_white, self.in_black
            )));
        }
        Ok(())
    }
}

/// Multi-channel non-destructive Levels specification (Master RGB + per-channel R/G/B).
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct RenderLevelsAdjustment {
    #[serde(default)]
    pub rgb: RenderLevelsChannel,
    #[serde(default)]
    pub r: RenderLevelsChannel,
    #[serde(default)]
    pub g: RenderLevelsChannel,
    #[serde(default)]
    pub b: RenderLevelsChannel,
}

impl RenderLevelsAdjustment {
    pub fn rgb_only(
        in_black: f64,
        gamma: f64,
        in_white: f64,
        out_black: f64,
        out_white: f64,
    ) -> Self {
        Self {
            rgb: RenderLevelsChannel {
                in_black,
                gamma,
                in_white,
                out_black,
                out_white,
            },
            ..Self::default()
        }
    }

    pub fn is_identity(&self) -> bool {
        self.rgb.is_identity()
            && self.r.is_identity()
            && self.g.is_identity()
            && self.b.is_identity()
    }

    pub fn validate(&self) -> Result<(), RenderError> {
        self.rgb.validate("rgb")?;
        self.r.validate("r")?;
        self.g.validate("g")?;
        self.b.validate("b")?;
        Ok(())
    }
}

/// Single HSL band offset (`hue` in degrees `[-180, 180]`, `saturation`/`lightness` in `[-100, 100]`).
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct RenderHslBandAdjustment {
    #[serde(default, alias = "hue_deg", alias = "hueDeg")]
    pub hue: f64,
    #[serde(default)]
    pub saturation: f64,
    #[serde(default)]
    pub lightness: f64,
}

impl RenderHslBandAdjustment {
    pub fn is_identity(&self) -> bool {
        self.hue.abs() <= 1e-6 && self.saturation.abs() <= 1e-6 && self.lightness.abs() <= 1e-6
    }

    pub fn validate(&self, band_name: &str) -> Result<(), RenderError> {
        let checks = [
            ("hue", self.hue, -180.0, 180.0),
            ("saturation", self.saturation, -100.0, 100.0),
            ("lightness", self.lightness, -100.0, 100.0),
        ];
        for (field, val, min, max) in checks {
            if !val.is_finite() || val < min || val > max {
                return Err(RenderError::InvalidRequest(format!(
                    "HSL '{band_name}.{field}' must be finite and within [{min}, {max}]"
                )));
            }
        }
        Ok(())
    }
}

/// Master + 8-band selective HSL mixer matching the frontend Photo Inspector 1:1.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct RenderHslAdjustment {
    #[serde(default)]
    pub master: RenderHslBandAdjustment,
    #[serde(default)]
    pub red: RenderHslBandAdjustment,
    #[serde(default)]
    pub orange: RenderHslBandAdjustment,
    #[serde(default)]
    pub yellow: RenderHslBandAdjustment,
    #[serde(default)]
    pub green: RenderHslBandAdjustment,
    #[serde(default)]
    pub aqua: RenderHslBandAdjustment,
    #[serde(default)]
    pub blue: RenderHslBandAdjustment,
    #[serde(default)]
    pub purple: RenderHslBandAdjustment,
    #[serde(default)]
    pub magenta: RenderHslBandAdjustment,
}

impl RenderHslAdjustment {
    pub fn master_only(hue: f64, saturation: f64, lightness: f64) -> Self {
        Self {
            master: RenderHslBandAdjustment {
                hue,
                saturation,
                lightness,
            },
            ..Self::default()
        }
    }

    pub fn is_identity(&self) -> bool {
        self.master.is_identity()
            && self.red.is_identity()
            && self.orange.is_identity()
            && self.yellow.is_identity()
            && self.green.is_identity()
            && self.aqua.is_identity()
            && self.blue.is_identity()
            && self.purple.is_identity()
            && self.magenta.is_identity()
    }

    pub fn validate(&self) -> Result<(), RenderError> {
        self.master.validate("master")?;
        self.red.validate("red")?;
        self.orange.validate("orange")?;
        self.yellow.validate("yellow")?;
        self.green.validate("green")?;
        self.aqua.validate("aqua")?;
        self.blue.validate("blue")?;
        self.purple.validate("purple")?;
        self.magenta.validate("magenta")?;
        Ok(())
    }
}

#[inline]
fn finite_f32(v: f32, fallback: f32) -> f32 {
    if v.is_finite() {
        v
    } else {
        fallback
    }
}

#[inline]
fn finite_f64_as_f32(v: f64, fallback: f32) -> f32 {
    let f = v as f32;
    if f.is_finite() {
        f
    } else {
        fallback
    }
}

#[inline]
fn wrap_hue_deg(deg: f32) -> f32 {
    if !deg.is_finite() {
        return 0.0;
    }
    let wrapped = deg.rem_euclid(360.0);
    if !wrapped.is_finite() || wrapped >= 360.0 {
        0.0
    } else {
        wrapped
    }
}

/// Evaluates a single sRGB channel `[0.0, 1.0]` through Photoshop-compatible Levels math.
#[inline]
pub fn evaluate_levels_channel(value: f32, spec: &RenderLevelsChannel) -> f32 {
    let v = finite_f32(value, 0.0).clamp(0.0, 1.0);
    let in_black = (finite_f64_as_f32(spec.in_black, 0.0) / 255.0).clamp(0.0, 1.0);
    let in_white = (finite_f64_as_f32(spec.in_white, 255.0) / 255.0).clamp(0.0, 1.0);
    let span = (in_white - in_black).max(1.0 / 255.0);
    let normalized = finite_f32((v - in_black) / span, 0.0).clamp(0.0, 1.0);
    let gamma = finite_f64_as_f32(spec.gamma, 1.0).clamp(0.1, 10.0);
    let gamma_applied = if normalized > 0.0 {
        finite_f32(normalized.powf(1.0 / gamma), normalized)
    } else {
        0.0
    };
    let out_black = (finite_f64_as_f32(spec.out_black, 0.0) / 255.0).clamp(0.0, 1.0);
    let out_white = (finite_f64_as_f32(spec.out_white, 255.0) / 255.0).clamp(0.0, 1.0);
    finite_f32(out_black + gamma_applied * (out_white - out_black), 0.0).clamp(0.0, 1.0)
}

/// Evaluates an sRGB `[0.0, 1.0]` triplet through per-channel R/G/B Levels followed by master RGB Levels.
#[inline]
pub fn apply_levels_srgb(rgb: [f32; 3], levels: &RenderLevelsAdjustment) -> [f32; 3] {
    let r = evaluate_levels_channel(evaluate_levels_channel(rgb[0], &levels.r), &levels.rgb);
    let g = evaluate_levels_channel(evaluate_levels_channel(rgb[1], &levels.g), &levels.rgb);
    let b = evaluate_levels_channel(evaluate_levels_channel(rgb[2], &levels.b), &levels.rgb);
    [r, g, b]
}

/// Applies non-destructive Levels to a `LinearCanvas` in perceptual sRGB space.
pub fn apply_levels_to_canvas(canvas: &mut LinearCanvas, levels: &RenderLevelsAdjustment) {
    if levels.is_identity() {
        return;
    }
    for px in canvas.pixels_mut() {
        if px.a <= 0.0 {
            continue;
        }
        let srgb = [
            linear_to_srgb(px.r),
            linear_to_srgb(px.g),
            linear_to_srgb(px.b),
        ];
        let graded = apply_levels_srgb(srgb, levels);
        px.r = srgb_to_linear(graded[0]);
        px.g = srgb_to_linear(graded[1]);
        px.b = srgb_to_linear(graded[2]);
    }
}

/// Center hue angles (degrees) of the 8 chromatic bands, matching `HSL_CHROMATIC_BANDS` on the frontend.
const CHROMATIC_BAND_CENTERS: [f32; 8] = [0.0, 30.0, 60.0, 120.0, 180.0, 240.0, 280.0, 320.0];

/// Converts sRGB `[0.0, 1.0]` to HSL (`hue` in `[0, 360)`, `saturation` in `[0, 1]`, `lightness` in `[0, 1]`).
#[inline]
pub fn rgb_to_hsl(r: f32, g: f32, b: f32) -> [f32; 3] {
    let cr = finite_f32(r, 0.0).clamp(0.0, 1.0);
    let cg = finite_f32(g, 0.0).clamp(0.0, 1.0);
    let cb = finite_f32(b, 0.0).clamp(0.0, 1.0);
    let max = cr.max(cg).max(cb);
    let min = cr.min(cg).min(cb);
    let delta = max - min;
    let l = (max + min) * 0.5;

    if delta <= 1e-7 {
        return [0.0, 0.0, l];
    }

    let s = if l > 0.5 {
        delta / (2.0 - max - min)
    } else {
        delta / (max + min)
    };
    let h = if (max - cr).abs() <= f32::EPSILON {
        ((cg - cb) / delta + if cg < cb { 6.0 } else { 0.0 }) * 60.0
    } else if (max - cg).abs() <= f32::EPSILON {
        ((cb - cr) / delta + 2.0) * 60.0
    } else {
        ((cr - cg) / delta + 4.0) * 60.0
    };
    let wrapped_hue = wrap_hue_deg(h);
    [
        wrapped_hue,
        finite_f32(s, 0.0).clamp(0.0, 1.0),
        finite_f32(l, 0.0).clamp(0.0, 1.0),
    ]
}

/// Converts HSL (`hue` in degrees, `saturation` in `[0, 1]`, `lightness` in `[0, 1]`) back to sRGB `[0.0, 1.0]`.
#[inline]
pub fn hsl_to_rgb(h_deg: f32, s: f32, l: f32) -> [f32; 3] {
    let h = wrap_hue_deg(h_deg) / 360.0;
    let cs = finite_f32(s, 0.0).clamp(0.0, 1.0);
    let cl = finite_f32(l, 0.0).clamp(0.0, 1.0);

    if cs <= 1e-7 {
        return [cl, cl, cl];
    }

    let q = if cl < 0.5 {
        cl * (1.0 + cs)
    } else {
        cl + cs - cl * cs
    };
    let p = 2.0 * cl - q;

    let hue2rgb = |mut t: f32| -> f32 {
        if t < 0.0 {
            t += 1.0;
        }
        if t > 1.0 {
            t -= 1.0;
        }
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 0.5 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };

    [
        hue2rgb(h + 1.0 / 3.0).clamp(0.0, 1.0),
        hue2rgb(h).clamp(0.0, 1.0),
        hue2rgb(h - 1.0 / 3.0).clamp(0.0, 1.0),
    ]
}

#[inline]
fn smoothstep01(t: f32) -> f32 {
    let x = finite_f32(t, 0.0).clamp(0.0, 1.0);
    x * x * (3.0 - 2.0 * x)
}

#[inline]
fn chromatic_band_weight(hue_deg: f32, band_idx: usize) -> f32 {
    let h = wrap_hue_deg(hue_deg);
    let count = CHROMATIC_BAND_CENTERS.len();
    let center = CHROMATIC_BAND_CENTERS[band_idx];
    let prev_center = CHROMATIC_BAND_CENTERS[(band_idx + count - 1) % count];
    let next_center = CHROMATIC_BAND_CENTERS[(band_idx + 1) % count];

    let left_span = (center - prev_center).rem_euclid(360.0);
    let right_span = (next_center - center).rem_euclid(360.0);

    let mut offset = wrap_hue_deg(h - center + 540.0) - 180.0;
    if (offset + 180.0).abs() <= f32::EPSILON && center == 0.0 {
        offset = 180.0;
    }

    if offset.abs() <= f32::EPSILON {
        return 1.0;
    }
    if offset < 0.0 {
        let dist = -offset;
        if dist >= left_span {
            return 0.0;
        }
        return 0.5 * (1.0 + (std::f32::consts::PI * dist / left_span).cos());
    }
    if offset >= right_span {
        return 0.0;
    }
    0.5 * (1.0 + (std::f32::consts::PI * offset / right_span).cos())
}

/// Evaluates an sRGB `[0.0, 1.0]` triplet through Master + 8-band selective HSL grading.
pub fn apply_hsl_srgb(rgb: [f32; 3], hsl: &RenderHslAdjustment) -> [f32; 3] {
    let r = finite_f32(rgb[0], 0.0).clamp(0.0, 1.0);
    let g = finite_f32(rgb[1], 0.0).clamp(0.0, 1.0);
    let b = finite_f32(rgb[2], 0.0).clamp(0.0, 1.0);

    if hsl.is_identity() {
        return [r, g, b];
    }

    let [h, s, l] = rgb_to_hsl(r, g, b);
    let chroma_mask = smoothstep01(s / 0.08);

    let mut delta_hue = finite_f64_as_f32(hsl.master.hue, 0.0);
    let mut delta_sat = finite_f64_as_f32(hsl.master.saturation, 0.0);
    let mut delta_light = finite_f64_as_f32(hsl.master.lightness, 0.0);

    if chroma_mask > 0.0 {
        let bands = [
            &hsl.red,
            &hsl.orange,
            &hsl.yellow,
            &hsl.green,
            &hsl.aqua,
            &hsl.blue,
            &hsl.purple,
            &hsl.magenta,
        ];
        for (idx, band) in bands.iter().enumerate() {
            if band.is_identity() {
                continue;
            }
            let weight = chromatic_band_weight(h, idx) * chroma_mask;
            if weight <= 0.0 {
                continue;
            }
            delta_hue = finite_f32(delta_hue + finite_f64_as_f32(band.hue, 0.0) * weight, 0.0);
            delta_sat = finite_f32(
                delta_sat + finite_f64_as_f32(band.saturation, 0.0) * weight,
                0.0,
            );
            delta_light = finite_f32(
                delta_light + finite_f64_as_f32(band.lightness, 0.0) * weight,
                0.0,
            );
        }
    }

    let next_h = wrap_hue_deg(h + delta_hue);

    let sat_factor = finite_f32(delta_sat / 100.0, 0.0).clamp(-1.0, 1.0);
    let next_s = if sat_factor >= 0.0 {
        s + (1.0 - s) * sat_factor
    } else {
        s * (1.0 + sat_factor)
    };

    let light_factor = finite_f32(delta_light / 100.0, 0.0).clamp(-1.0, 1.0);
    let next_l = if light_factor >= 0.0 {
        l + (1.0 - l) * light_factor
    } else {
        l * (1.0 + light_factor)
    };

    hsl_to_rgb(
        next_h,
        finite_f32(next_s, s).clamp(0.0, 1.0),
        finite_f32(next_l, l).clamp(0.0, 1.0),
    )
}

/// Applies non-destructive Master + 8-band selective HSL grading to a `LinearCanvas` in sRGB space.
pub fn apply_hsl_to_canvas(canvas: &mut LinearCanvas, hsl: &RenderHslAdjustment) {
    if hsl.is_identity() {
        return;
    }
    for px in canvas.pixels_mut() {
        if px.a <= 0.0 {
            continue;
        }
        let srgb = [
            linear_to_srgb(px.r),
            linear_to_srgb(px.g),
            linear_to_srgb(px.b),
        ];
        let graded = apply_hsl_srgb(srgb, hsl);
        px.r = srgb_to_linear(graded[0]);
        px.g = srgb_to_linear(graded[1]);
        px.b = srgb_to_linear(graded[2]);
    }
}
