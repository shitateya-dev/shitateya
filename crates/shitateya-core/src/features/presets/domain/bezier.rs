use serde::{Deserialize, Serialize};

use super::PresetError;

const MIN_Y_CONTROL: f64 = -4.0;
const MAX_Y_CONTROL: f64 = 4.0;
const MAX_SAMPLE_STEPS: usize = 10_000;
const NEWTON_ITERATIONS: usize = 8;
const BISECTION_ITERATIONS: usize = 52;
const SOLVE_EPSILON: f64 = 1e-13;
const DERIVATIVE_EPSILON: f64 = 1e-9;
const EARLY_EXIT_MIN_DERIVATIVE: f64 = 1e-4;

/// Parametric cubic Bezier easing curve with endpoints fixed at `(0, 0)` and `(1, 1)`
/// and control handles `(x1, y1)` and `(x2, y2)`.
///
/// Horizontal control coordinates `x1` and `x2` remain in `[0.0, 1.0]` so time maps
/// monotonically to curve parameter `u`, while vertical control coordinates `y1` and
/// `y2` may exceed `[0.0, 1.0]` to express anticipation and overshoot curves.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CubicBezierCurve {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
}

impl Default for CubicBezierCurve {
    fn default() -> Self {
        Self::EASE_IN_OUT
    }
}

impl CubicBezierCurve {
    pub const LINEAR: Self = Self {
        x1: 0.0,
        y1: 0.0,
        x2: 1.0,
        y2: 1.0,
    };

    pub const EASE_IN: Self = Self {
        x1: 0.42,
        y1: 0.0,
        x2: 1.0,
        y2: 1.0,
    };

    pub const EASE_OUT: Self = Self {
        x1: 0.0,
        y1: 0.0,
        x2: 0.58,
        y2: 1.0,
    };

    pub const EASE_IN_OUT: Self = Self {
        x1: 0.42,
        y1: 0.0,
        x2: 0.58,
        y2: 1.0,
    };

    /// Elastic pop-out curve whose vertical response intentionally overshoots `1.0`
    /// before settling cleanly back to `1.0`.
    pub const OVERSHOOT_POP: Self = Self {
        x1: 0.34,
        y1: 1.56,
        x2: 0.64,
        y2: 1.0,
    };

    /// High-acceleration whip-pan / whip-zoom curve with a sharp velocity peak near `t = 0.5`.
    pub const WHIP_SNAP: Self = Self {
        x1: 0.85,
        y1: 0.0,
        x2: 0.15,
        y2: 1.0,
    };

    pub const fn new(x1: f64, y1: f64, x2: f64, y2: f64) -> Self {
        Self { x1, y1, x2, y2 }
    }

    pub fn from_named(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().as_str() {
            "linear" => Some(Self::LINEAR),
            "ease_in" | "ease-in" => Some(Self::EASE_IN),
            "ease_out" | "ease-out" => Some(Self::EASE_OUT),
            "ease_in_out" | "ease-in-out" => Some(Self::EASE_IN_OUT),
            "overshoot_pop" | "overshoot-pop" | "overshoot" => Some(Self::OVERSHOOT_POP),
            "whip_snap" | "whip-snap" | "whip" => Some(Self::WHIP_SNAP),
            _ => None,
        }
    }

    pub fn validate(&self) -> Result<(), PresetError> {
        let coords = [
            ("x1", self.x1),
            ("y1", self.y1),
            ("x2", self.x2),
            ("y2", self.y2),
        ];
        for (label, value) in coords {
            if !value.is_finite() {
                return Err(PresetError::InvalidSpec(format!(
                    "CubicBezierCurve {label} must be finite"
                )));
            }
        }
        if !(0.0..=1.0).contains(&self.x1) || !(0.0..=1.0).contains(&self.x2) {
            return Err(PresetError::InvalidSpec(format!(
                "CubicBezierCurve x1 ({}) and x2 ({}) must be within [0.0, 1.0]",
                self.x1, self.x2
            )));
        }
        if !(MIN_Y_CONTROL..=MAX_Y_CONTROL).contains(&self.y1)
            || !(MIN_Y_CONTROL..=MAX_Y_CONTROL).contains(&self.y2)
        {
            return Err(PresetError::InvalidSpec(format!(
                "CubicBezierCurve y1 ({}) and y2 ({}) must be within [{MIN_Y_CONTROL}, {MAX_Y_CONTROL}]",
                self.y1, self.y2
            )));
        }
        Ok(())
    }

    /// Evaluates the vertical progress `y(t)` for normalized time `t` in `[0.0, 1.0]`.
    ///
    /// Uses bracketed Newton-Raphson iterations with a bisection fallback so solutions
    /// stay accurate to `< 1e-10` even near zero-derivative inflection regions.
    pub fn evaluate(&self, t: f64) -> f64 {
        if !t.is_finite() || t <= 0.0 {
            return 0.0;
        }
        if t >= 1.0 {
            return 1.0;
        }
        if !self.x1.is_finite()
            || !self.y1.is_finite()
            || !self.x2.is_finite()
            || !self.y2.is_finite()
            || !(3.0 * self.y1).is_finite()
            || !(3.0 * self.y2).is_finite()
        {
            return t;
        }

        let clamped = Self {
            x1: self.x1.clamp(0.0, 1.0),
            y1: self.y1,
            x2: self.x2.clamp(0.0, 1.0),
            y2: self.y2,
        };
        if (clamped.x1 - clamped.y1).abs() < 1e-12 && (clamped.x2 - clamped.y2).abs() < 1e-12 {
            return t;
        }

        let u = clamped.solve_curve_parameter(t);
        let y = clamped.sample_y(u);
        if y.is_finite() {
            y
        } else {
            t
        }
    }

    /// Generates `steps + 1` evenly spaced `(t, y)` pairs across `[0.0, 1.0]` for UI previewing.
    pub fn sample_points(&self, steps: usize) -> Vec<(f64, f64)> {
        let count = steps.clamp(1, MAX_SAMPLE_STEPS);
        (0..=count)
            .map(|idx| {
                let t = idx as f64 / count as f64;
                (t, self.evaluate(t))
            })
            .collect()
    }

    fn solve_curve_parameter(&self, target_x: f64) -> f64 {
        let edge_dist = target_x.min(1.0 - target_x);
        let tol = SOLVE_EPSILON.min(edge_dist * 1e-6).max(1e-15);
        let mut lo = 0.0_f64;
        let mut hi = 1.0_f64;
        let mut u = target_x;

        for _ in 0..NEWTON_ITERATIONS {
            let err = self.sample_x(u) - target_x;
            if err == 0.0 {
                return u;
            }
            let dx = self.sample_dx(u);
            if err.abs() < tol && dx.abs() > EARLY_EXIT_MIN_DERIVATIVE {
                return u;
            }
            if err < 0.0 {
                lo = u;
            } else {
                hi = u;
            }

            if dx.abs() > DERIVATIVE_EPSILON {
                let candidate = u - err / dx;
                if candidate > lo && candidate < hi {
                    u = candidate;
                    continue;
                }
            }
            u = 0.5 * (lo + hi);
        }

        for _ in 0..BISECTION_ITERATIONS {
            let err = self.sample_x(u) - target_x;
            let dx = self.sample_dx(u);
            if err == 0.0
                || (hi - lo) < 1e-14
                || (err.abs() < tol && dx.abs() > EARLY_EXIT_MIN_DERIVATIVE)
            {
                break;
            }
            if err < 0.0 {
                lo = u;
            } else {
                hi = u;
            }
            u = 0.5 * (lo + hi);
        }

        u
    }

    fn sample_x(&self, u: f64) -> f64 {
        let omt = 1.0 - u;
        let omt2 = omt * omt;
        let u2 = u * u;
        (3.0 * omt2 * u) * self.x1 + (3.0 * omt * u2) * self.x2 + u2 * u
    }

    fn sample_dx(&self, u: f64) -> f64 {
        let omt = 1.0 - u;
        3.0 * omt * omt * self.x1
            + 6.0 * omt * u * (self.x2 - self.x1)
            + 3.0 * u * u * (1.0 - self.x2)
    }

    fn sample_y(&self, u: f64) -> f64 {
        let omt = 1.0 - u;
        let omt2 = omt * omt;
        let u2 = u * u;
        (3.0 * omt2 * u) * self.y1 + (3.0 * omt * u2) * self.y2 + u2 * u
    }
}
