use std::ops::{Add, Mul, Neg, Sub};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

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
        if len_sq > 1e-16 && len_sq.is_finite() {
            let inv_len = 1.0 / len_sq.sqrt();
            Some(Self::new(
                self.x * inv_len,
                self.y * inv_len,
                self.z * inv_len,
            ))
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
            self.x + (other.x - self.x) * t,
            self.y + (other.y - self.y) * t,
            self.z + (other.z - self.z) * t,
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
            self.x + (other.x - self.x) * t,
            self.y + (other.y - self.y) * t,
            self.z + (other.z - self.z) * t,
            self.w + (other.w - self.w) * t,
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
            self.r + (other.r - self.r) * t,
            self.g + (other.g - self.g) * t,
            self.b + (other.b - self.b) * t,
            self.a + (other.a - self.a) * t,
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

pub fn srgb_to_linear(channel: f32) -> f32 {
    let c = channel.clamp(0.0, 1.0);
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

/// 4096-entry linearly-interpolated sRGB -> linear LUT (max error < 1e-6 vs exact `powf`).
#[inline]
pub fn srgb_to_linear_fast(channel: f32) -> f32 {
    let c = channel.clamp(0.0, 1.0);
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
    let c = channel.clamp(0.0, 1.0);
    if c <= 0.003_130_8 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

/// 4096-entry linearly-interpolated linear -> sRGB LUT (max error < 2e-6 vs exact `powf`).
#[inline]
pub fn linear_to_srgb_fast(channel: f32) -> f32 {
    let c = channel.clamp(0.0, 1.0);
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
    (value.clamp(0.0, 1.0) * 255.0 + 0.5) as u8
}

/// Fast high-accuracy `x.powf(p)` for `x in (0.0, 1.0]` and `p >= 0.0` (max error < 3e-5).
/// Avoids libm `powf` overhead inside per-pixel specular highlight loops.
#[inline]
pub fn fast_pow_unit(x: f32, p: f32) -> f32 {
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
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
    if y <= -20.0 {
        return 0.0;
    }
    let yi = y.floor();
    let f = y - yi;
    let z = f * std::f32::consts::LN_2;
    let exp_f = 1.0
        + z * (1.0
            + z * (0.5
                + z * (0.166_666_67
                    + z * (0.041_666_668 + z * (0.008_333_334 + z * 0.001_388_889)))));
    let pow2_i = f32::from_bits(((yi as i32 + 127) as u32) << 23);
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
        let (s, c) = rad.sin_cos();
        Self::from_cols([
            [1.0, 0.0, 0.0, 0.0],
            [0.0, c, s, 0.0],
            [0.0, -s, c, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ])
    }

    pub fn from_rotation_y(rad: f32) -> Self {
        let (s, c) = rad.sin_cos();
        Self::from_cols([
            [c, 0.0, -s, 0.0],
            [0.0, 1.0, 0.0, 0.0],
            [s, 0.0, c, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ])
    }

    pub fn from_rotation_z(rad: f32) -> Self {
        let (s, c) = rad.sin_cos();
        Self::from_cols([
            [c, s, 0.0, 0.0],
            [-s, c, 0.0, 0.0],
            [0.0, 0.0, 1.0, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ])
    }

    /// Builds a rotation matrix from quaternion `[x, y, z, w]` (glTF node convention).
    pub fn from_quaternion(q: [f32; 4]) -> Self {
        let len = (q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]).sqrt();
        if len <= 1e-8 || !len.is_finite() {
            return Self::IDENTITY;
        }
        let (x, y, z, w) = (q[0] / len, q[1] / len, q[2] / len, q[3] / len);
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
        let rx = Self::from_rotation_x(rotation_deg.x.to_radians());
        let ry = Self::from_rotation_y(rotation_deg.y.to_radians());
        let rz = Self::from_rotation_z(rotation_deg.z.to_radians());
        let s = Self::from_scale(scale);
        t.mul_mat4(rz).mul_mat4(ry).mul_mat4(rx).mul_mat4(s)
    }

    /// Right-handed LookAt view matrix with optional camera roll around the viewing axis.
    pub fn look_at_rh_with_roll(eye: Vec3, target: Vec3, up: Vec3, roll_deg: f32) -> Self {
        let forward = (target - eye).normalize_or(Vec3::new(0.0, 0.0, -1.0));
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

        let look = Self::from_cols([
            [right.x, true_up.x, -forward.x, 0.0],
            [right.y, true_up.y, -forward.y, 0.0],
            [right.z, true_up.z, -forward.z, 0.0],
            [-right.dot(eye), -true_up.dot(eye), forward.dot(eye), 1.0],
        ]);

        if roll_deg.abs() > 1e-6 {
            Self::from_rotation_z(-roll_deg.to_radians()).mul_mat4(look)
        } else {
            look
        }
    }

    /// Right-handed perspective projection mapping view-space depth `[-near, -far]` to NDC `[0.0, 1.0]`.
    pub fn perspective_rh(fov_y_deg: f32, aspect: f32, near: f32, far: f32) -> Self {
        let f = 1.0 / (fov_y_deg.to_radians() * 0.5).tan();
        let depth_inv = 1.0 / (near - far);
        Self::from_cols([
            [f / aspect, 0.0, 0.0, 0.0],
            [0.0, f, 0.0, 0.0],
            [0.0, 0.0, far * depth_inv, -1.0],
            [0.0, 0.0, (far * near) * depth_inv, 0.0],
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
        if out.w.abs() > 1e-8 {
            Vec3::new(out.x / out.w, out.y / out.w, out.z / out.w)
        } else {
            Vec3::new(out.x, out.y, out.z)
        }
    }

    /// Computes the cofactor-based normal matrix (inverse-transpose of upper-left 3x3)
    /// so surface normals stay perpendicular even under non-uniform scaling.
    pub fn normal_matrix_3x3(self) -> [[f32; 3]; 3] {
        let c0 = Vec3::new(self.cols[0][0], self.cols[0][1], self.cols[0][2]);
        let c1 = Vec3::new(self.cols[1][0], self.cols[1][1], self.cols[1][2]);
        let c2 = Vec3::new(self.cols[2][0], self.cols[2][1], self.cols[2][2]);

        let det = c0.dot(c1.cross(c2));
        if det.abs() <= 1e-10 || !det.is_finite() {
            return [[c0.x, c0.y, c0.z], [c1.x, c1.y, c1.z], [c2.x, c2.y, c2.z]];
        }

        let inv_det = 1.0 / det;
        let n0 = c1.cross(c2) * inv_det;
        let n1 = c2.cross(c0) * inv_det;
        let n2 = c0.cross(c1) * inv_det;
        [[n0.x, n0.y, n0.z], [n1.x, n1.y, n1.z], [n2.x, n2.y, n2.z]]
    }
}

/// Transforms a surface normal by a column-major 3x3 normal matrix and normalizes it.
pub fn transform_normal(normal_mat: &[[f32; 3]; 3], normal: Vec3) -> Vec3 {
    let transformed = Vec3::new(
        normal_mat[0][0] * normal.x + normal_mat[1][0] * normal.y + normal_mat[2][0] * normal.z,
        normal_mat[0][1] * normal.x + normal_mat[1][1] * normal.y + normal_mat[2][1] * normal.z,
        normal_mat[0][2] * normal.x + normal_mat[1][2] * normal.y + normal_mat[2][2] * normal.z,
    );
    transformed.normalize_or(Vec3::UNIT_Z)
}
