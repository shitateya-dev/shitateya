use serde::{Deserialize, Serialize};

use crate::features::scene3d::domain::math::{lerp_f32_safe, Mat4, Vec3};

/// Interpolation curve applied between two keyframes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum EasingKind {
    #[default]
    Linear,
    EaseInOut,
    CubicBezier {
        x1: f32,
        y1: f32,
        x2: f32,
        y2: f32,
    },
}

/// Evaluates an easing curve for normalized progress `t` in `[0.0, 1.0]`.
pub fn evaluate_easing(easing: EasingKind, t: f32) -> f32 {
    if t.is_nan() {
        return 0.0;
    }
    if !t.is_finite() {
        return if t.is_sign_positive() { 1.0 } else { 0.0 };
    }
    let clamped = t.clamp(0.0, 1.0);
    match easing {
        EasingKind::Linear => clamped,
        EasingKind::EaseInOut => {
            if clamped < 0.5 {
                4.0 * clamped * clamped * clamped
            } else {
                1.0 - (-2.0 * clamped + 2.0).powi(3) * 0.5
            }
        }
        EasingKind::CubicBezier { x1, y1, x2, y2 } => {
            let sx1 = if x1.is_finite() {
                x1.clamp(0.0, 1.0)
            } else {
                0.0
            };
            let sy1 = if y1.is_finite() { y1 } else { 0.0 };
            let sx2 = if x2.is_finite() {
                x2.clamp(0.0, 1.0)
            } else {
                1.0
            };
            let sy2 = if y2.is_finite() { y2 } else { 1.0 };
            let res = evaluate_cubic_bezier(sx1, sy1, sx2, sy2, clamped);
            if res.is_finite() {
                res
            } else {
                clamped
            }
        }
    }
}

fn cubic_bezier_sample(p1: f32, p2: f32, u: f32) -> f32 {
    let inv = 1.0 - u;
    3.0 * inv * inv * u * p1 + 3.0 * inv * u * u * p2 + u * u * u
}

fn cubic_bezier_derivative(p1: f32, p2: f32, u: f32) -> f32 {
    let inv = 1.0 - u;
    3.0 * inv * inv * p1 + 6.0 * inv * u * (p2 - p1) + 3.0 * u * u * (1.0 - p2)
}

fn evaluate_cubic_bezier(x1: f32, y1: f32, x2: f32, y2: f32, target_x: f32) -> f32 {
    if target_x <= 0.0 {
        return 0.0;
    }
    if target_x >= 1.0 {
        return 1.0;
    }

    // Newton-Raphson with safe bisection fallback guarantees convergence for monotonic X(u).
    let mut u = target_x;
    let mut lo = 0.0_f32;
    let mut hi = 1.0_f32;

    for _ in 0..8 {
        let x = cubic_bezier_sample(x1, x2, u);
        let err = x - target_x;
        if err.abs() < 1e-6 {
            return cubic_bezier_sample(y1, y2, u);
        }
        if err < 0.0 {
            lo = u;
        } else {
            hi = u;
        }
        let dx = cubic_bezier_derivative(x1, x2, u);
        if dx.abs() > 1e-6 {
            let next = u - err / dx;
            if next > lo && next < hi {
                u = next;
                continue;
            }
        }
        u = 0.5 * (lo + hi);
    }

    for _ in 0..16 {
        let x = cubic_bezier_sample(x1, x2, u);
        let err = x - target_x;
        if err.abs() < 1e-6 {
            break;
        }
        if err < 0.0 {
            lo = u;
        } else {
            hi = u;
        }
        u = 0.5 * (lo + hi);
    }

    cubic_bezier_sample(y1, y2, u)
}

/// 3D object spatial transform (translation, Euler rotation in degrees, and scale).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Transform3D {
    pub position: Vec3,
    pub rotation_deg: Vec3,
    pub scale: Vec3,
}

impl Default for Transform3D {
    fn default() -> Self {
        Self {
            position: Vec3::ZERO,
            rotation_deg: Vec3::ZERO,
            scale: Vec3::ONE,
        }
    }
}

impl Transform3D {
    pub fn to_matrix(self) -> Mat4 {
        Mat4::from_trs(self.position, self.rotation_deg, self.scale)
    }

    pub fn lerp(self, other: Self, t: f32) -> Self {
        Self {
            position: self.position.lerp(other.position, t),
            rotation_deg: self.rotation_deg.lerp(other.rotation_deg, t),
            scale: self.scale.lerp(other.scale, t),
        }
    }

    pub fn is_finite(self) -> bool {
        self.position.is_finite() && self.rotation_deg.is_finite() && self.scale.is_finite()
    }
}

/// Timed keyframe for an object's 3D transform.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct TransformKeyframe {
    pub time_sec: f64,
    pub transform: Transform3D,
    pub easing: EasingKind,
}

/// Perspective 3D camera with target look-at, vertical FOV, and roll angle.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Camera3D {
    pub position: Vec3,
    pub target: Vec3,
    pub up: Vec3,
    pub fov_y_deg: f32,
    pub roll_deg: f32,
    pub near: f32,
    pub far: f32,
}

impl Default for Camera3D {
    fn default() -> Self {
        Self {
            position: Vec3::new(0.0, 0.6, 5.0),
            target: Vec3::ZERO,
            up: Vec3::UNIT_Y,
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            near: 0.1,
            far: 200.0,
        }
    }
}

impl Camera3D {
    pub fn view_matrix(&self) -> Mat4 {
        Mat4::look_at_rh_with_roll(self.position, self.target, self.up, self.roll_deg)
    }

    pub fn projection_matrix(&self, aspect: f32) -> Mat4 {
        Mat4::perspective_rh(self.fov_y_deg, aspect, self.near, self.far)
    }
}

/// Timed keyframe for camera position, target, FOV, and roll.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CameraKeyframe {
    pub time_sec: f64,
    pub position: Vec3,
    pub target: Vec3,
    pub fov_y_deg: f32,
    pub roll_deg: f32,
    pub easing: EasingKind,
    /// When `true`, holds this camera pose completely static until the next keyframe's exact
    /// timestamp, producing an instantaneous multi-camera cut instead of smooth interpolation.
    #[serde(default)]
    pub hold: bool,
}

#[inline]
fn normalized_segment_progress(time_sec: f64, start_sec: f64, end_sec: f64) -> Option<f32> {
    let span = end_sec - start_sec;
    if span.is_finite() {
        if span <= 1e-9 {
            return None;
        }
        Some(((time_sec - start_sec) / span).clamp(0.0, 1.0) as f32)
    } else {
        // Scale both endpoints by 0.5 when `end - start` overflows `f64` (e.g. `-MAX..+MAX`).
        let half_span = end_sec * 0.5 - start_sec * 0.5;
        if !half_span.is_finite() || half_span <= 0.0 {
            return None;
        }
        let half_num = time_sec * 0.5 - start_sec * 0.5;
        if !half_num.is_finite() {
            return None;
        }
        Some((half_num / half_span).clamp(0.0, 1.0) as f32)
    }
}

/// Evaluates an object's transform at `time_sec` by interpolating sorted keyframes.
pub fn evaluate_transform_at_time(
    base: &Transform3D,
    keyframes: &[TransformKeyframe],
    time_sec: f64,
) -> Transform3D {
    if keyframes.is_empty() || time_sec.is_nan() {
        return *base;
    }

    let mut sorted: Vec<TransformKeyframe> = keyframes
        .iter()
        .copied()
        .filter(|kf| kf.time_sec.is_finite())
        .collect();
    if sorted.is_empty() {
        return *base;
    }
    sorted.sort_by(|a, b| a.time_sec.total_cmp(&b.time_sec));

    if time_sec <= sorted[0].time_sec {
        return sorted[0].transform;
    }
    if let Some(last) = sorted.last() {
        if time_sec >= last.time_sec {
            return last.transform;
        }
    }

    for pair in sorted.windows(2) {
        let a = pair[0];
        let b = pair[1];
        if time_sec >= a.time_sec && time_sec <= b.time_sec {
            let Some(linear_t) = normalized_segment_progress(time_sec, a.time_sec, b.time_sec)
            else {
                return b.transform;
            };
            let eased_t = evaluate_easing(b.easing, linear_t);
            return a.transform.lerp(b.transform, eased_t);
        }
    }

    *base
}

/// Evaluates a camera at `time_sec` by interpolating sorted camera keyframes.
pub fn evaluate_camera_at_time(
    base: &Camera3D,
    keyframes: &[CameraKeyframe],
    time_sec: f64,
) -> Camera3D {
    if keyframes.is_empty() || time_sec.is_nan() {
        return *base;
    }

    let mut sorted: Vec<CameraKeyframe> = keyframes
        .iter()
        .copied()
        .filter(|kf| kf.time_sec.is_finite())
        .collect();
    if sorted.is_empty() {
        return *base;
    }
    sorted.sort_by(|a, b| a.time_sec.total_cmp(&b.time_sec));

    if time_sec <= sorted[0].time_sec {
        let first = sorted[0];
        return Camera3D {
            position: first.position,
            target: first.target,
            fov_y_deg: first.fov_y_deg,
            roll_deg: first.roll_deg,
            ..*base
        };
    }
    if let Some(last) = sorted.last() {
        if time_sec >= last.time_sec {
            return Camera3D {
                position: last.position,
                target: last.target,
                fov_y_deg: last.fov_y_deg,
                roll_deg: last.roll_deg,
                ..*base
            };
        }
    }

    for pair in sorted.windows(2) {
        let a = pair[0];
        let b = pair[1];
        if time_sec >= a.time_sec && time_sec < b.time_sec {
            if a.hold {
                return Camera3D {
                    position: a.position,
                    target: a.target,
                    fov_y_deg: a.fov_y_deg,
                    roll_deg: a.roll_deg,
                    ..*base
                };
            }
            let Some(linear_t) = normalized_segment_progress(time_sec, a.time_sec, b.time_sec)
            else {
                return Camera3D {
                    position: b.position,
                    target: b.target,
                    fov_y_deg: b.fov_y_deg,
                    roll_deg: b.roll_deg,
                    ..*base
                };
            };
            let eased_t = evaluate_easing(b.easing, linear_t);
            return Camera3D {
                position: a.position.lerp(b.position, eased_t),
                target: a.target.lerp(b.target, eased_t),
                fov_y_deg: lerp_f32_safe(a.fov_y_deg, b.fov_y_deg, eased_t),
                roll_deg: lerp_f32_safe(a.roll_deg, b.roll_deg, eased_t),
                ..*base
            };
        }
    }

    *base
}
