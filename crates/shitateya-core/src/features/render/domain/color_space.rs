//! Pure IEC 61966-2-1 sRGB <-> linear `f32` color space math and hex color parsing.

/// Linear-light RGBA pixel with straight (unpremultiplied) alpha in `[0.0, 1.0]`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LinearRgba {
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
}

impl LinearRgba {
    pub const TRANSPARENT: Self = Self {
        r: 0.0,
        g: 0.0,
        b: 0.0,
        a: 0.0,
    };

    pub const fn new(r: f32, g: f32, b: f32, a: f32) -> Self {
        Self { r, g, b, a }
    }

    pub fn from_srgb_u8(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self {
            r: srgb_u8_to_linear(r),
            g: srgb_u8_to_linear(g),
            b: srgb_u8_to_linear(b),
            a: f32::from(a) / 255.0,
        }
    }

    pub fn to_srgb_u8(self) -> [u8; 4] {
        [
            linear_to_srgb_u8(self.r),
            linear_to_srgb_u8(self.g),
            linear_to_srgb_u8(self.b),
            (clamp_unit_finite(self.a) * 255.0).round() as u8,
        ]
    }
}

#[inline]
fn clamp_unit_finite(channel: f32) -> f32 {
    if channel.is_nan() {
        0.0
    } else if !channel.is_finite() {
        if channel.is_sign_positive() {
            1.0
        } else {
            0.0
        }
    } else {
        channel.clamp(0.0, 1.0)
    }
}

/// Converts a normalized sRGB channel (`0.0..=1.0`) to linear light (`0.0..=1.0`).
#[inline]
pub fn srgb_to_linear(channel: f32) -> f32 {
    let c = clamp_unit_finite(channel);
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

/// Converts a linear light channel (`0.0..=1.0`) to normalized sRGB (`0.0..=1.0`).
#[inline]
pub fn linear_to_srgb(channel: f32) -> f32 {
    let c = clamp_unit_finite(channel);
    if c <= 0.003_130_8 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

#[inline]
pub fn srgb_u8_to_linear(value: u8) -> f32 {
    srgb_to_linear(f32::from(value) / 255.0)
}

#[inline]
pub fn linear_to_srgb_u8(value: f32) -> u8 {
    (linear_to_srgb(value) * 255.0).round().clamp(0.0, 255.0) as u8
}

/// Rec.709 relative luminance in linear light.
#[inline]
pub fn linear_luminance(color: LinearRgba) -> f32 {
    let r = if color.r.is_finite() { color.r } else { 0.0 };
    let g = if color.g.is_finite() { color.g } else { 0.0 };
    let b = if color.b.is_finite() { color.b } else { 0.0 };
    let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if lum.is_finite() {
        lum
    } else {
        0.0
    }
}

/// Parses `#RGB`, `#RRGGBB`, or `#RRGGBBAA` into linear RGBA.
/// Falls back to neutral studio dark (`#18191c`) if the hex string is malformed.
pub fn parse_hex_rgba(hex: &str) -> LinearRgba {
    let trimmed = hex.trim().trim_start_matches('#');
    if !trimmed.is_ascii() {
        return LinearRgba::from_srgb_u8(0x18, 0x19, 0x1c, 0xff);
    }
    let parsed = match trimmed.len() {
        3 => {
            let r = parse_hex_nibble(trimmed.as_bytes()[0]);
            let g = parse_hex_nibble(trimmed.as_bytes()[1]);
            let b = parse_hex_nibble(trimmed.as_bytes()[2]);
            match (r, g, b) {
                (Some(r), Some(g), Some(b)) => Some((r * 17, g * 17, b * 17, 255)),
                _ => None,
            }
        }
        6 => {
            let r = u8::from_str_radix(&trimmed[0..2], 16).ok();
            let g = u8::from_str_radix(&trimmed[2..4], 16).ok();
            let b = u8::from_str_radix(&trimmed[4..6], 16).ok();
            match (r, g, b) {
                (Some(r), Some(g), Some(b)) => Some((r, g, b, 255)),
                _ => None,
            }
        }
        8 => {
            let r = u8::from_str_radix(&trimmed[0..2], 16).ok();
            let g = u8::from_str_radix(&trimmed[2..4], 16).ok();
            let b = u8::from_str_radix(&trimmed[4..6], 16).ok();
            let a = u8::from_str_radix(&trimmed[6..8], 16).ok();
            match (r, g, b, a) {
                (Some(r), Some(g), Some(b), Some(a)) => Some((r, g, b, a)),
                _ => None,
            }
        }
        _ => None,
    };

    let (r, g, b, a) = parsed.unwrap_or((0x18, 0x19, 0x1c, 0xff));
    LinearRgba::from_srgb_u8(r, g, b, a)
}

fn parse_hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}
