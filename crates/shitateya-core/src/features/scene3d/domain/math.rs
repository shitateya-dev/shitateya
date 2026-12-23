use std::ops::{Add, Mul, Neg, Sub};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

/// Interpolates between finite `f32` endpoints in `f64` so extreme spans never overflow
/// `b - a` into `NaN`/`Inf`, while preserving finite overshoot extrapolation.
#[inline]
pub(crate) fn lerp_f32_safe(a: f32, b: f32, t: f32) -> f32 {
    if t.is_nan() || t == f32::NEG_INFINITY {
        return a;
    }
    if t == f32::INFINITY {
        return b;
    }
    if t == 0.0 {
        return a;
    }
    if t == 1.0 {
        return b;
    }
    let tf = f64::from(t);
    (f64::from(a) * (1.0 - tf) + f64::from(b) * tf) as f32
}

/// 2D vector used for texture coordinates and 2D screen-space math.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct Vec2 {
    pub x: f32,
    pub y: f32,
}

impl Vec2 {
    pub const ZERO: Self = Self { x: 0.0, y: 0.0 };

    pub const fn new(x: f32, y: f32) -> Self {
        Self { x, y }
    }

    pub fn is_finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite()
    }
}

/// 3D Cartesian vector in right-handed coordinates (+X right, +Y up, +Z toward viewer).
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct Vec3 {
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

impl Vec3 {
    pub const ZERO: Self = Self {
        x: 0.0,
        y: 0.0,
        z: 0.0,
    };
    pub const ONE: Self = Self {
        x: 1.0,
        y: 1.0,
        z: 1.0,
    };
    pub const UNIT_X: Self = Self {
        x: 1.0,
        y: 0.0,
        z: 0.0,
    };
    pub const UNIT_Y: Self = Self {
        x: 0.0,
        y: 1.0,
        z: 0.0,
    };
    pub const UNIT_Z: Self = Self {
        x: 0.0,
        y: 0.0,
        z: 1.0,
    };

    pub const fn new(x: f32, y: f32, z: f32) -> Self {
        Self { x, y, z }
    }

    pub fn is_finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite() && self.z.is_finite()
    }

    #[inline]
    pub fn dot(self, rhs: Self) -> f32 {
        self.x * rhs.x + self.y * rhs.y + self.z * rhs.z
    }

    #[inline]
    pub fn cross(self, rhs: Self) -> Self {
        Self {
            x: self.y * rhs.z - self.z * rhs.y,
            y: self.z * rhs.x - self.x * rhs.z,
            z: self.x * rhs.y - self.y * rhs.x,
        }
    }

    #[inline]
    pub fn length_sq(self) -> f32 {
        self.dot(self)
    }

    #[inline]
    pub fn length(self) -> f32 {
        self.length_sq().sqrt()
    }

    #[inline]
    pub fn normalize(self) -> Option<Self> {
        let len_sq = self.length_sq();
        if len_sq > 1e-16 && len_sq < 1e30 && len_sq.is_finite() {
            let inv_len = 1.0 / len_sq.sqrt();
            return Some(Self::new(
                self.x * inv_len,
                self.y * inv_len,
                self.z * inv_len,
            ));
        }
        if !self.is_finite() {
            return None;
        }
        let max_abs = self.x.abs().max(self.y.abs()).max(self.z.abs());
        if max_abs <= 0.0 || !max_abs.is_finite() {
            return None;
        }
        let sx = self.x / max_abs;
        let sy = self.y / max_abs;
        let sz = self.z / max_abs;
        let scaled_len = (sx * sx + sy * sy + sz * sz).sqrt();
        if scaled_len > 0.0 && scaled_len.is_finite() {
            let inv_len = 1.0 / scaled_len;
            Some(Self::new(sx * inv_len, sy * inv_len, sz * inv_len))
        } else {
            None
        }
    }

    #[inline]
    pub fn normalize_or(self, fallback: Self) -> Self {
        self.normalize().unwrap_or(fallback)
    }

    #[inline]
    pub fn component_mul(self, rhs: Self) -> Self {
        Self::new(self.x * rhs.x, self.y * rhs.y, self.z * rhs.z)
    }

    #[inline]
    pub fn lerp(self, other: Self, t: f32) -> Self {
        Self::new(
            lerp_f32_safe(self.x, other.x, t),
            lerp_f32_safe(self.y, other.y, t),
            lerp_f32_safe(self.z, other.z, t),
        )
    }

    pub fn min(self, other: Self) -> Self {
        Self::new(
            self.x.min(other.x),
            self.y.min(other.y),
            self.z.min(other.z),
        )
    }

    pub fn max(self, other: Self) -> Self {
        Self::new(
            self.x.max(other.x),
            self.y.max(other.y),
            self.z.max(other.z),
        )
    }
}

impl Add for Vec3 {
    type Output = Self;

    fn add(self, rhs: Self) -> Self::Output {
        Self::new(self.x + rhs.x, self.y + rhs.y, self.z + rhs.z)
    }
}

impl Sub for Vec3 {
    type Output = Self;

    fn sub(self, rhs: Self) -> Self::Output {
        Self::new(self.x - rhs.x, self.y - rhs.y, self.z - rhs.z)
    }
}

impl Mul<f32> for Vec3 {
    type Output = Self;

    fn mul(self, rhs: f32) -> Self::Output {
        Self::new(self.x * rhs, self.y * rhs, self.z * rhs)
    }
}

impl Neg for Vec3 {
    type Output = Self;

    fn neg(self) -> Self::Output {
        Self::new(-self.x, -self.y, -self.z)
    }
}

/// 4D homogeneous vector used in clip-space projection and clipping.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct Vec4 {
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub w: f32,
}

impl Vec4 {
    pub const fn new(x: f32, y: f32, z: f32, w: f32) -> Self {
        Self { x, y, z, w }
    }

    pub const fn from_vec3(v: Vec3, w: f32) -> Self {
        Self {
            x: v.x,
            y: v.y,
            z: v.z,
            w,
        }
    }

    pub fn lerp(self, other: Self, t: f32) -> Self {
        Self::new(
            lerp_f32_safe(self.x, other.x, t),
            lerp_f32_safe(self.y, other.y, t),
            lerp_f32_safe(self.z, other.z, t),
            lerp_f32_safe(self.w, other.w, t),
        )
    }
}

/// RGB color in normalized `[0.0, 1.0]` sRGB/display space.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ColorRgb {
    pub r: f32,
    pub g: f32,
    pub b: f32,
}

impl Default for ColorRgb {
    fn default() -> Self {
        Self::WHITE
    }
}

impl ColorRgb {
    pub const BLACK: Self = Self {
        r: 0.0,
        g: 0.0,
        b: 0.0,
    };
    pub const WHITE: Self = Self {
        r: 1.0,
        g: 1.0,
        b: 1.0,
    };

    pub const fn new(r: f32, g: f32, b: f32) -> Self {
        Self { r, g, b }
    }

    pub fn from_u8(r: u8, g: u8, b: u8) -> Self {
        Self {
            r: f32::from(r) / 255.0,
            g: f32::from(g) / 255.0,
            b: f32::from(b) / 255.0,
        }
    }

    pub fn is_finite(self) -> bool {
        self.r.is_finite() && self.g.is_finite() && self.b.is_finite()
    }

    #[inline]
    pub fn to_linear(self) -> Vec3 {
        Vec3::new(
            srgb_to_linear(self.r.clamp(0.0, 1.0)),
            srgb_to_linear(self.g.clamp(0.0, 1.0)),
            srgb_to_linear(self.b.clamp(0.0, 1.0)),
        )
    }

    /// Fast linearly-interpolated LUT conversion (max error < 1e-6 vs exact `powf(2.4)`).
    #[inline]
    pub fn to_linear_fast(self) -> Vec3 {
        Vec3::new(
            srgb_to_linear_fast(self.r),
            srgb_to_linear_fast(self.g),
            srgb_to_linear_fast(self.b),
        )
    }
}

/// RGBA color in normalized `[0.0, 1.0]` space.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ColorRgba {
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
}

impl Default for ColorRgba {
    fn default() -> Self {
        Self::WHITE
    }
}

impl ColorRgba {
    pub const TRANSPARENT: Self = Self {
        r: 0.0,
        g: 0.0,
        b: 0.0,
        a: 0.0,
    };
    pub const WHITE: Self = Self {
        r: 1.0,
        g: 1.0,
        b: 1.0,
        a: 1.0,
    };

    pub const fn new(r: f32, g: f32, b: f32, a: f32) -> Self {
        Self { r, g, b, a }
    }

    pub fn from_u8(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self {
            r: f32::from(r) / 255.0,
            g: f32::from(g) / 255.0,
            b: f32::from(b) / 255.0,
            a: f32::from(a) / 255.0,
        }
    }

    pub fn rgb(self) -> ColorRgb {
        ColorRgb::new(self.r, self.g, self.b)
    }

    pub fn is_finite(self) -> bool {
        self.r.is_finite() && self.g.is_finite() && self.b.is_finite() && self.a.is_finite()
    }

    pub fn lerp(self, other: Self, t: f32) -> Self {
        Self::new(
            lerp_f32_safe(self.r, other.r, t),
            lerp_f32_safe(self.g, other.g, t),
            lerp_f32_safe(self.b, other.b, t),
            lerp_f32_safe(self.a, other.a, t),
        )
    }

    pub fn to_u8_rgba(self) -> [u8; 4] {
        [
            float_to_u8(self.r),
            float_to_u8(self.g),
            float_to_u8(self.b),
            float_to_u8(self.a),
        ]
    }
}

const SRGB_LUT_STEPS: usize = 4096;

fn srgb_to_linear_lut() -> &'static [f32; SRGB_LUT_STEPS + 1] {
    static LUT: OnceLock<[f32; SRGB_LUT_STEPS + 1]> = OnceLock::new();
    LUT.get_or_init(|| {
        let mut table = [0.0_f32; SRGB_LUT_STEPS + 1];
        for (i, slot) in table.iter_mut().enumerate() {
            let c = (i as f32) / (SRGB_LUT_STEPS as f32);
            *slot = srgb_to_linear(c);
        }
        table
    })
}

fn linear_to_srgb_lut() -> &'static [f32; SRGB_LUT_STEPS + 1] {
    static LUT: OnceLock<[f32; SRGB_LUT_STEPS + 1]> = OnceLock::new();
    LUT.get_or_init(|| {
        let mut table = [0.0_f32; SRGB_LUT_STEPS + 1];
        for (i, slot) in table.iter_mut().enumerate() {
            let c = (i as f32) / (SRGB_LUT_STEPS as f32);
            *slot = linear_to_srgb(c);
        }
        table
    })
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

pub fn srgb_to_linear(channel: f32) -> f32 {
    let c = clamp_unit_finite(channel);
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

/// 4096-entry linearly-interpolated sRGB -> linear LUT (max error < 1e-6 vs exact `powf`).
#[inline]
pub fn srgb_to_linear_fast(channel: f32) -> f32 {
    let c = clamp_unit_finite(channel);
    if c <= 0.04045 {
        return c * (1.0 / 12.92);
    }
    let lut = srgb_to_linear_lut();
    let scaled = c * (SRGB_LUT_STEPS as f32);
    let idx = (scaled as usize).min(SRGB_LUT_STEPS - 1);
    let frac = scaled - idx as f32;
    let a = lut[idx];
    a + (lut[idx + 1] - a) * frac
}

pub fn linear_to_srgb(channel: f32) -> f32 {
    let c = clamp_unit_finite(channel);
    if c <= 0.003_130_8 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

/// 4096-entry linearly-interpolated linear -> sRGB LUT (max error < 2e-6 vs exact `powf`).
#[inline]
pub fn linear_to_srgb_fast(channel: f32) -> f32 {
    let c = clamp_unit_finite(channel);
    if c <= 0.003_130_8 {
        return c * 12.92;
    }
    let lut = linear_to_srgb_lut();
    let scaled = c * (SRGB_LUT_STEPS as f32);
    let idx = (scaled as usize).min(SRGB_LUT_STEPS - 1);
    let frac = scaled - idx as f32;
    let a = lut[idx];
    a + (lut[idx + 1] - a) * frac
}

#[inline]
pub fn float_to_u8(value: f32) -> u8 {
    (clamp_unit_finite(value) * 255.0 + 0.5) as u8
}

/// Fast high-accuracy `x.powf(p)` for `x in (0.0, 1.0]` and `p >= 0.0` (max error < 3e-5).
/// Avoids libm `powf` overhead inside per-pixel specular highlight loops.
#[inline]
pub fn fast_pow_unit(x: f32, p: f32) -> f32 {
    if !x.is_finite() || x <= 0.0 || !p.is_finite() || p < 0.0 {
        return 0.0;
    }
    if x >= 1.0 || p == 0.0 {
        return 1.0;
    }
    let bits = x.to_bits();
    let exp = ((bits >> 23) as i32 - 127) as f32;
    let m = f32::from_bits((bits & 0x007F_FFFF) | 0x3F80_0000);
    let t = (m - 1.0) / (m + 1.0);
    let t2 = t * t;
    let log2_m = (2.0 * std::f32::consts::LOG2_E)
        * t
        * (1.0 + t2 * (0.333_333_34 + t2 * (0.2 + t2 * 0.142_857_15)));
    let y = p * (exp + log2_m);
    if !y.is_finite() || y <= -20.0 {
        return 0.0;
    }
    let y_clamped = y.min(0.0);
    let yi = y_clamped.floor();
    let f = y_clamped - yi;
    let z = f * std::f32::consts::LN_2;
    let exp_f = 1.0
        + z * (1.0
            + z * (0.5
                + z * (0.166_666_67
                    + z * (0.041_666_668 + z * (0.008_333_334 + z * 0.001_388_889)))));
    let exp_bits = (yi as i32 + 127).clamp(0, 254) as u32;
    let pow2_i = f32::from_bits(exp_bits << 23);
    pow2_i * exp_f
}

/// Column-major 4x4 transformation matrix (`cols[col][row]`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Mat4 {
    pub cols: [[f32; 4]; 4],
}

impl Default for Mat4 {
    fn default() -> Self {
        Self::IDENTITY
    }
}

impl Mat4 {
    pub const IDENTITY: Self = Self {
        cols: [
            [1.0, 0.0, 0.0, 0.0],
            [0.0, 1.0, 0.0, 0.0],
            [0.0, 0.0, 1.0, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ],
    };

    pub const fn from_cols(cols: [[f32; 4]; 4]) -> Self {
        Self { cols }
    }

    pub fn from_cols_slice(slice: &[f32; 16]) -> Self {
        Self {
            cols: [
                [slice[0], slice[1], slice[2], slice[3]],
                [slice[4], slice[5], slice[6], slice[7]],
                [slice[8], slice[9], slice[10], slice[11]],
                [slice[12], slice[13], slice[14], slice[15]],
            ],
        }
    }

    pub fn from_translation(t: Vec3) -> Self {
        Self::from_cols([
            [1.0, 0.0, 0.0, 0.0],
            [0.0, 1.0, 0.0, 0.0],
            [0.0, 0.0, 1.0, 0.0],
            [t.x, t.y, t.z, 1.0],
        ])
    }

    pub fn from_scale(s: Vec3) -> Self {
        Self::from_cols([
            [s.x, 0.0, 0.0, 0.0],
            [0.0, s.y, 0.0, 0.0],
            [0.0, 0.0, s.z, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ])
    }

    pub fn from_rotation_x(rad: f32) -> Self {
        if !rad.is_finite() {
            return Self::IDENTITY;
        }
        let (s, c) = f64::from(rad).rem_euclid(std::f64::consts::TAU).sin_cos();
        let (s, c) = (s as f32, c as f32);
        Self::from_cols([
            [1.0, 0.0, 0.0, 0.0],
            [0.0, c, s, 0.0],
            [0.0, -s, c, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ])
    }

    pub fn from_rotation_y(rad: f32) -> Self {
        if !rad.is_finite() {
            return Self::IDENTITY;
        }
        let (s, c) = f64::from(rad).rem_euclid(std::f64::consts::TAU).sin_cos();
        let (s, c) = (s as f32, c as f32);
        Self::from_cols([
            [c, 0.0, -s, 0.0],
            [0.0, 1.0, 0.0, 0.0],
            [s, 0.0, c, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ])
    }

    pub fn from_rotation_z(rad: f32) -> Self {
        if !rad.is_finite() {
            return Self::IDENTITY;
        }
        let (s, c) = f64::from(rad).rem_euclid(std::f64::consts::TAU).sin_cos();
        let (s, c) = (s as f32, c as f32);
        Self::from_cols([
            [c, s, 0.0, 0.0],
            [-s, c, 0.0, 0.0],
            [0.0, 0.0, 1.0, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ])
    }

    fn deg_sin_cos(deg: f32) -> (f32, f32) {
        if !deg.is_finite() {
            return (0.0, 1.0);
        }
        let (s, c) = f64::from(deg).rem_euclid(360.0).to_radians().sin_cos();
        (s as f32, c as f32)
    }

    /// Builds a rotation matrix from quaternion `[x, y, z, w]` (glTF node convention).
    pub fn from_quaternion(q: [f32; 4]) -> Self {
        if q.iter().any(|c| !c.is_finite()) {
            return Self::IDENTITY;
        }
        let max_abs = q[0].abs().max(q[1].abs()).max(q[2].abs()).max(q[3].abs());
        if max_abs <= 1e-8 || !max_abs.is_finite() {
            return Self::IDENTITY;
        }
        let q0 = q[0] / max_abs;
        let q1 = q[1] / max_abs;
        let q2 = q[2] / max_abs;
        let q3 = q[3] / max_abs;
        let len = (q0 * q0 + q1 * q1 + q2 * q2 + q3 * q3).sqrt();
        if len <= 1e-8 || !len.is_finite() {
            return Self::IDENTITY;
        }
        let (x, y, z, w) = (q0 / len, q1 / len, q2 / len, q3 / len);
        let xx = x * x;
        let yy = y * y;
        let zz = z * z;
        let xy = x * y;
        let xz = x * z;
        let yz = y * z;
        let wx = w * x;
        let wy = w * y;
        let wz = w * z;

        Self::from_cols([
            [1.0 - 2.0 * (yy + zz), 2.0 * (xy + wz), 2.0 * (xz - wy), 0.0],
            [2.0 * (xy - wz), 1.0 - 2.0 * (xx + zz), 2.0 * (yz + wx), 0.0],
            [2.0 * (xz + wy), 2.0 * (yz - wx), 1.0 - 2.0 * (xx + yy), 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ])
    }

    /// Builds a TRS transform matrix `T * Rz * Ry * Rx * S` from Euler angles in degrees.
    pub fn from_trs(position: Vec3, rotation_deg: Vec3, scale: Vec3) -> Self {
        let t = Self::from_translation(position);
        let (sx, cx) = Self::deg_sin_cos(rotation_deg.x);
        let rx = Self::from_cols([
            [1.0, 0.0, 0.0, 0.0],
            [0.0, cx, sx, 0.0],
            [0.0, -sx, cx, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ]);
        let (sy, cy) = Self::deg_sin_cos(rotation_deg.y);
        let ry = Self::from_cols([
            [cy, 0.0, -sy, 0.0],
            [0.0, 1.0, 0.0, 0.0],
            [sy, 0.0, cy, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ]);
        let (sz, cz) = Self::deg_sin_cos(rotation_deg.z);
        let rz = Self::from_cols([
            [cz, sz, 0.0, 0.0],
            [-sz, cz, 0.0, 0.0],
            [0.0, 0.0, 1.0, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ]);
        let s = Self::from_scale(scale);
        t.mul_mat4(rz).mul_mat4(ry).mul_mat4(rx).mul_mat4(s)
    }

    /// Right-handed LookAt view matrix with optional camera roll around the viewing axis.
    pub fn look_at_rh_with_roll(eye: Vec3, target: Vec3, up: Vec3, roll_deg: f32) -> Self {
        let safe_eye = if eye.is_finite() { eye } else { Vec3::ZERO };
        let safe_target = if target.is_finite() {
            target
        } else {
            safe_eye + Vec3::new(0.0, 0.0, -1.0)
        };
        let dx = f64::from(safe_target.x) - f64::from(safe_eye.x);
        let dy = f64::from(safe_target.y) - f64::from(safe_eye.y);
        let dz = f64::from(safe_target.z) - f64::from(safe_eye.z);
        let d_max = dx.abs().max(dy.abs()).max(dz.abs());
        let forward = if d_max.is_finite() && d_max > 0.0 {
            let sx = dx / d_max;
            let sy = dy / d_max;
            let sz = dz / d_max;
            let len = (sx * sx + sy * sy + sz * sz).sqrt();
            if len.is_finite() && len > 0.0 {
                Vec3::new((sx / len) as f32, (sy / len) as f32, (sz / len) as f32)
            } else {
                Vec3::new(0.0, 0.0, -1.0)
            }
        } else {
            Vec3::new(0.0, 0.0, -1.0)
        };
        let fallback_up = if forward.y.abs() > 0.98 {
            Vec3::UNIT_Z
        } else {
            Vec3::UNIT_Y
        };
        let up_norm = up.normalize_or(fallback_up);
        let raw_right = forward.cross(up_norm);
        // Reject near-collinear cross products above f32 rounding noise (`sin(theta) > 1e-3`)
        // so diagonal collinear `up` vectors cleanly fall back to an orthogonal axis.
        let right = if raw_right.length_sq() > 1e-6 {
            raw_right.normalize()
        } else {
            None
        }
        .or_else(|| forward.cross(fallback_up).normalize())
        .unwrap_or(Vec3::UNIT_X);
        let true_up = right.cross(forward).normalize_or(Vec3::UNIT_Y);

        let tx = -right.dot(safe_eye);
        let ty = -true_up.dot(safe_eye);
        let tz = forward.dot(safe_eye);
        let look = Self::from_cols([
            [right.x, true_up.x, -forward.x, 0.0],
            [right.y, true_up.y, -forward.y, 0.0],
            [right.z, true_up.z, -forward.z, 0.0],
            [
                if tx.is_finite() { tx } else { 0.0 },
                if ty.is_finite() { ty } else { 0.0 },
                if tz.is_finite() { tz } else { 0.0 },
                1.0,
            ],
        ]);

        if roll_deg.is_finite() {
            let reduced_roll = f64::from(roll_deg).rem_euclid(360.0);
            if reduced_roll > 1e-6 && (360.0 - reduced_roll) > 1e-6 {
                let (sr, cr) = (-reduced_roll.to_radians()).sin_cos();
                let (sr, cr) = (sr as f32, cr as f32);
                let roll_mat = Self::from_cols([
                    [cr, sr, 0.0, 0.0],
                    [-sr, cr, 0.0, 0.0],
                    [0.0, 0.0, 1.0, 0.0],
                    [0.0, 0.0, 0.0, 1.0],
                ]);
                roll_mat.mul_mat4(look)
            } else {
                look
            }
        } else {
            look
        }
    }

    /// Right-handed perspective projection mapping view-space depth `[-near, -far]` to NDC `[0.0, 1.0]`.
    pub fn perspective_rh(fov_y_deg: f32, aspect: f32, near: f32, far: f32) -> Self {
        let safe_fov = if fov_y_deg.is_finite() {
            fov_y_deg.clamp(1.0, 175.0)
        } else {
            45.0
        };
        let safe_aspect = if aspect.is_finite() && aspect > 0.0 {
            aspect.max(1e-4)
        } else {
            1.0
        };
        let (safe_near, safe_far) = if near.is_finite()
            && far.is_finite()
            && near > 0.0
            && far > near
            && (far * near).is_finite()
        {
            (f64::from(near), f64::from(far))
        } else {
            (0.1_f64, 200.0_f64)
        };
        let f = 1.0 / (safe_fov.to_radians() * 0.5).tan();
        let depth_inv = 1.0 / (safe_near - safe_far);
        let m22 = (safe_far * depth_inv) as f32;
        let m32 = ((safe_far * safe_near) * depth_inv) as f32;
        let (m22, m32) = if m22.is_finite() && m32.is_finite() && m22 < 0.0 && m32 < 0.0 {
            (m22, m32)
        } else {
            let di = 1.0 / (0.1_f64 - 200.0_f64);
            ((200.0 * di) as f32, (200.0 * 0.1 * di) as f32)
        };
        let m00 = f / safe_aspect;
        Self::from_cols([
            [
                if m00.is_finite() && m00 > 0.0 { m00 } else { f },
                0.0,
                0.0,
                0.0,
            ],
            [0.0, f, 0.0, 0.0],
            [0.0, 0.0, m22, -1.0],
            [0.0, 0.0, m32, 0.0],
        ])
    }

    pub fn mul_mat4(self, rhs: Self) -> Self {
        let mut out = [[0.0; 4]; 4];
        for (c, out_col) in out.iter_mut().enumerate() {
            for (r, cell) in out_col.iter_mut().enumerate() {
                *cell = self.cols[0][r] * rhs.cols[c][0]
                    + self.cols[1][r] * rhs.cols[c][1]
                    + self.cols[2][r] * rhs.cols[c][2]
                    + self.cols[3][r] * rhs.cols[c][3];
            }
        }
        Self { cols: out }
    }

    pub fn mul_vec4(self, v: Vec4) -> Vec4 {
        Vec4::new(
            self.cols[0][0] * v.x
                + self.cols[1][0] * v.y
                + self.cols[2][0] * v.z
                + self.cols[3][0] * v.w,
            self.cols[0][1] * v.x
                + self.cols[1][1] * v.y
                + self.cols[2][1] * v.z
                + self.cols[3][1] * v.w,
            self.cols[0][2] * v.x
                + self.cols[1][2] * v.y
                + self.cols[2][2] * v.z
                + self.cols[3][2] * v.w,
            self.cols[0][3] * v.x
                + self.cols[1][3] * v.y
                + self.cols[2][3] * v.z
                + self.cols[3][3] * v.w,
        )
    }

    pub fn transform_point(self, p: Vec3) -> Vec3 {
        let out = self.mul_vec4(Vec4::from_vec3(p, 1.0));
        if out.w.is_finite() && out.w.abs() > 1e-8 {
            Vec3::new(out.x / out.w, out.y / out.w, out.z / out.w)
        } else {
            Vec3::new(out.x, out.y, out.z)
        }
    }

    /// Computes the cofactor-based normal matrix (inverse-transpose of upper-left 3x3)
    /// so surface normals stay perpendicular even under non-uniform scaling.
    pub fn normal_matrix_3x3(self) -> [[f32; 3]; 3] {
        let c0 = [
            f64::from(self.cols[0][0]),
            f64::from(self.cols[0][1]),
            f64::from(self.cols[0][2]),
        ];
        let c1 = [
            f64::from(self.cols[1][0]),
            f64::from(self.cols[1][1]),
            f64::from(self.cols[1][2]),
        ];
        let c2 = [
            f64::from(self.cols[2][0]),
            f64::from(self.cols[2][1]),
            f64::from(self.cols[2][2]),
        ];
        let cross = |a: [f64; 3], b: [f64; 3]| {
            [
                a[1] * b[2] - a[2] * b[1],
                a[2] * b[0] - a[0] * b[2],
                a[0] * b[1] - a[1] * b[0],
            ]
        };
        let n0 = cross(c1, c2);
        let n1 = cross(c2, c0);
        let n2 = cross(c0, c1);
        let det = c0[0] * n0[0] + c0[1] * n0[1] + c0[2] * n0[2];

        let scale = if det.is_finite() && det.abs() > 1e-30 {
            1.0 / det
        } else {
            let max_cof = n0
                .iter()
                .chain(n1.iter())
                .chain(n2.iter())
                .fold(0.0_f64, |acc, v| acc.max(v.abs()));
            if max_cof.is_finite() && max_cof > 0.0 {
                let sign = if det.is_finite() && det < 0.0 {
                    -1.0
                } else {
                    1.0
                };
                sign / max_cof
            } else {
                return [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
            }
        };
        let out = [
            [
                (n0[0] * scale) as f32,
                (n0[1] * scale) as f32,
                (n0[2] * scale) as f32,
            ],
            [
                (n1[0] * scale) as f32,
                (n1[1] * scale) as f32,
                (n1[2] * scale) as f32,
            ],
            [
                (n2[0] * scale) as f32,
                (n2[1] * scale) as f32,
                (n2[2] * scale) as f32,
            ],
        ];
        if out.iter().flatten().all(|v| v.is_finite()) {
            out
        } else {
            [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
        }
    }
}

/// Transforms a surface normal by a column-major 3x3 normal matrix and normalizes it.
pub fn transform_normal(normal_mat: &[[f32; 3]; 3], normal: Vec3) -> Vec3 {
    let tx = f64::from(normal_mat[0][0]) * f64::from(normal.x)
        + f64::from(normal_mat[1][0]) * f64::from(normal.y)
        + f64::from(normal_mat[2][0]) * f64::from(normal.z);
    let ty = f64::from(normal_mat[0][1]) * f64::from(normal.x)
        + f64::from(normal_mat[1][1]) * f64::from(normal.y)
        + f64::from(normal_mat[2][1]) * f64::from(normal.z);
    let tz = f64::from(normal_mat[0][2]) * f64::from(normal.x)
        + f64::from(normal_mat[1][2]) * f64::from(normal.y)
        + f64::from(normal_mat[2][2]) * f64::from(normal.z);
    if !tx.is_finite() || !ty.is_finite() || !tz.is_finite() {
        return Vec3::UNIT_Z;
    }
    let max_abs = tx.abs().max(ty.abs()).max(tz.abs());
    if max_abs <= 1e-30 {
        return Vec3::UNIT_Z;
    }
    let sx = tx / max_abs;
    let sy = ty / max_abs;
    let sz = tz / max_abs;
    let len = (sx * sx + sy * sy + sz * sz).sqrt();
    if len > 0.0 && len.is_finite() {
        Vec3::new((sx / len) as f32, (sy / len) as f32, (sz / len) as f32)
    } else {
        Vec3::UNIT_Z
    }
}
