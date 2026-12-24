//! Pure-Rust, MIT-only, deterministic 2D skeleton forward/inverse kinematics
//! and Linear Blend Skinning (LBS) RGBA8 mesh deformation engine.
//!
//! Capabilities:
//! - Hierarchical 2D skeleton validation (max 32 bones, parent bounds, self-parent,
//!   arbitrary-length cycle rejection, positive finite bone lengths, ordered angle
//!   limits, finite `root_origin` on all bones) and topological FK evaluation.
//! - Analytical 2-bone IK solver (`solve_two_bone_ik`) using the Law of Cosines
//!   with explicit screen-space bend direction (`Clockwise` / `CounterClockwise`),
//!   wrap-around safe angle-limit clamping, exact unreachable projection, and
//!   deterministic singularity handling (`d == 0.0`).
//! - Angle-constrained multi-joint FABRIK solver (`solve_fabrik_ik`) for chains of
//!   2..=16 bones with per-iteration joint-limit clamping, bone-length preservation,
//!   and constrained CCD refinement.
//! - Automatic bone-segment distance weights or explicit vertex-bone weights with
//!   Linear Blend Skinning (`M_j = T_pose,j * T_bind,j^-1`), deterministic
//!   triangle fold-over priority, barycentric rasterization, premultiplied
//!   Straight Alpha-safe `Bilinear` / negative-lobe-clamped `BicubicCatmullRom`
//!   inverse sampling, identity short-circuit, pre-allocation OOM guards, and
//!   bit-exact `-0.0`-free determinism.

use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

use crate::features::render::domain::RenderError;

/// Maximum number of bones allowed in a single skeleton hierarchy.
pub const MAX_SKELETON_BONES: usize = 32;
/// Minimum bone count for a FABRIK multi-joint chain.
pub const MIN_FABRIK_CHAIN_BONES: usize = 2;
/// Maximum bone count for a FABRIK multi-joint chain.
pub const MAX_FABRIK_CHAIN_BONES: usize = 16;
/// Maximum iteration limit permitted for FABRIK solving.
pub const MAX_FABRIK_ITERATIONS: u32 = 512;
/// Maximum pixel budget per image (`4096 * 4096 = 16,777,216` px).
pub const MAX_SKINNING_PIXELS: usize = 16 * 1024 * 1024;
/// Maximum mesh grid subdivisions per axis (`mesh_cols` / `mesh_rows`).
pub const MAX_MESH_DIVISIONS: u32 = 256;
/// Maximum mesh vertex count `(mesh_cols + 1) * (mesh_rows + 1)`.
pub const MAX_SKINNING_VERTICES: usize = 65_536;
/// Maximum distance-weight falloff exponent for `AutoDistance`.
pub const MAX_FALLOFF_POWER: f64 = 16.0;

const TWO_PI: f64 = 2.0 * PI;
const BARY_EDGE_EPS: f64 = 1e-6;
const BOUNDS_SNAP_EPS: f64 = 1e-6;
const DEGENERATE_AREA_EPS: f64 = 1e-12;
const RIGID_DET_EPS: f64 = 1e-12;

/// 2D point in right-handed screen coordinates (`+X` right, `+Y` down).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Point2D {
    pub x: f64,
    pub y: f64,
}

impl Point2D {
    #[inline]
    pub fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }

    #[inline]
    fn dist(self, other: Self) -> f64 {
        (self.x - other.x).hypot(self.y - other.y)
    }

    #[inline]
    fn normalize_zero(self) -> Self {
        Self {
            x: normalize_zero(self.x),
            y: normalize_zero(self.y),
        }
    }
}

/// 2D affine transform mapping `(x, y)` to `(a*x + b*y + tx, c*x + d*y + ty)`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Affine2D {
    pub a: f64,
    pub b: f64,
    pub c: f64,
    pub d: f64,
    pub tx: f64,
    pub ty: f64,
}

impl Affine2D {
    /// Builds a rigid 2D transform (rotation by `angle` radians followed by translation).
    #[inline]
    pub fn from_rigid(origin: Point2D, angle: f64) -> Self {
        let (s, c) = angle.sin_cos();
        Self {
            a: c,
            b: -s,
            c: s,
            d: c,
            tx: origin.x,
            ty: origin.y,
        }
        .normalize_zero()
    }

    /// Computes the inverse of an invertible 2D affine transform.
    #[inline]
    pub fn inverse(&self) -> Result<Self, RenderError> {
        let det = self.a * self.d - self.b * self.c;
        if !det.is_finite() || det.abs() < RIGID_DET_EPS {
            return Err(RenderError::InvalidRequest(
                "Affine2D transform is singular or non-finite".to_string(),
            ));
        }
        let inv_det = 1.0 / det;
        let a = self.d * inv_det;
        let b = -self.b * inv_det;
        let c = -self.c * inv_det;
        let d = self.a * inv_det;
        let tx = -(a * self.tx + b * self.ty);
        let ty = -(c * self.tx + d * self.ty);
        let inv = Self { a, b, c, d, tx, ty };
        if !inv.is_finite() {
            return Err(RenderError::InvalidRequest(
                "Affine2D inverse became non-finite".to_string(),
            ));
        }
        Ok(inv.normalize_zero())
    }

    /// Multiplies `self * rhs`.
    #[inline]
    pub fn mul(&self, rhs: &Self) -> Self {
        Self {
            a: self.a * rhs.a + self.b * rhs.c,
            b: self.a * rhs.b + self.b * rhs.d,
            c: self.c * rhs.a + self.d * rhs.c,
            d: self.c * rhs.b + self.d * rhs.d,
            tx: self.a * rhs.tx + self.b * rhs.ty + self.tx,
            ty: self.c * rhs.tx + self.d * rhs.ty + self.ty,
        }
        .normalize_zero()
    }

    /// Applies this transform to a 2D point.
    #[inline]
    pub fn transform_point(&self, p: Point2D) -> Point2D {
        Point2D {
            x: self.a * p.x + self.b * p.y + self.tx,
            y: self.c * p.x + self.d * p.y + self.ty,
        }
        .normalize_zero()
    }

    #[inline]
    fn is_finite(&self) -> bool {
        self.a.is_finite()
            && self.b.is_finite()
            && self.c.is_finite()
            && self.d.is_finite()
            && self.tx.is_finite()
            && self.ty.is_finite()
    }

    #[inline]
    fn normalize_zero(self) -> Self {
        Self {
            a: normalize_zero(self.a),
            b: normalize_zero(self.b),
            c: normalize_zero(self.c),
            d: normalize_zero(self.d),
            tx: normalize_zero(self.tx),
            ty: normalize_zero(self.ty),
        }
    }
}

/// Definition of a single bone in a 2D skeleton hierarchy.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct BoneDef {
    /// Parent bone index (`None` for root bones).
    pub parent: Option<usize>,
    /// Strictly positive finite bone length in pixels.
    pub length: f64,
    /// Local bind-pose rotation angle in radians relative to parent world angle.
    pub local_bind_angle: f64,
    /// Minimum allowed local rotation angle in radians.
    pub min_local_angle: f64,
    /// Maximum allowed local rotation angle in radians (`>= min_local_angle`).
    pub max_local_angle: f64,
    /// Root joint position in world space (used when `parent == None`; finite-checked on all bones).
    pub root_origin: Point2D,
}

/// World-space kinematic state produced by forward kinematics.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct BoneWorldTransform {
    pub head: Point2D,
    pub tail: Point2D,
    pub world_angle: f64,
    pub transform: Affine2D,
}

/// Elbow/knee bend direction in right-handed screen coordinates (`+X` right, `+Y` down).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum BendDirection {
    /// Positive distal bend angle (`cross(mid - prox, target - prox) > 0` when non-collinear).
    #[default]
    Clockwise,
    /// Negative distal bend angle (`cross(mid - prox, target - prox) < 0` when non-collinear).
    CounterClockwise,
}

/// Result of analytical 2-bone inverse kinematics.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TwoBoneIkResult {
    pub local_angles: Vec<f64>,
    pub end_effector_error: f64,
    pub max_bone_length_error: f64,
    pub clamped_count: usize,
    pub reachable: bool,
}

/// Result of angle-constrained multi-joint FABRIK inverse kinematics.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FabrikIkResult {
    pub local_angles: Vec<f64>,
    pub iterations_used: u32,
    pub end_effector_error: f64,
    pub max_bone_length_error: f64,
    pub angle_limit_violations: usize,
    pub reached: bool,
}

/// Inverse-mapping resampling filter for RGBA8 mesh skinning.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SkinningFilter {
    /// 4-tap premultiplied bilinear interpolation.
    #[default]
    Bilinear,
    /// 4x4 premultiplied Catmull-Rom bicubic interpolation (`a = -0.5`) with negative-lobe clamp.
    BicubicCatmullRom,
}

/// Bone-weight assignment strategy for Linear Blend Skinning.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkinningWeightSource {
    /// Automatic smooth weights computed from shortest distance to each bind-pose bone segment.
    AutoDistance {
        /// Distance falloff exponent (`0.0 < falloff_power <= 16.0`).
        falloff_power: f64,
        /// Optional positive influence radius in pixels (`None` = global influence).
        influence_radius: Option<f64>,
    },
    /// Explicit per-vertex weight rows (`vertex_count` rows, each with `bones.len()` non-negative values).
    Explicit(Vec<Vec<f64>>),
}

/// Configuration for [`deform_rgba8_with_skeleton`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SkinningConfig {
    pub mesh_cols: u32,
    pub mesh_rows: u32,
    pub filter: SkinningFilter,
    pub weights: SkinningWeightSource,
}

/// Diagnostics report returned alongside a skinned RGBA8 image.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkinningReport {
    pub width: u32,
    pub height: u32,
    pub mesh_cols: u32,
    pub mesh_rows: u32,
    pub vertex_count: usize,
    pub triangle_count: usize,
    pub identity_short_circuit: bool,
    pub folded_triangle_count: usize,
    pub covered_pixels: usize,
    pub normalized_transparent_pixels: usize,
}

/// Output image and metrics produced by [`deform_rgba8_with_skeleton`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkinningResult {
    pub rgba8: Vec<u8>,
    pub report: SkinningReport,
}

#[inline]
fn normalize_zero(v: f64) -> f64 {
    if v == 0.0 {
        0.0
    } else {
        v
    }
}

#[inline]
fn wrap_pi(angle: f64) -> f64 {
    (angle + PI).rem_euclid(TWO_PI) - PI
}

/// Wraps `angle` onto the shortest arc centered at `0.5 * (min + max)` and clamps
/// to `[min, max]`, safely supporting intervals that cross `±PI`.
#[inline]
fn clamp_local_angle(angle: f64, min: f64, max: f64) -> (f64, bool) {
    let span = max - min;
    if span >= TWO_PI {
        if (min..=max).contains(&angle) {
            return (normalize_zero(angle), false);
        }
        let mid = min + 0.5 * span;
        return (normalize_zero(mid + wrap_pi(angle - mid)), false);
    }
    let mid = min + 0.5 * span;
    let wrapped = mid + wrap_pi(angle - mid);
    if wrapped < min {
        (normalize_zero(min), true)
    } else if wrapped > max {
        (normalize_zero(max), true)
    } else {
        (normalize_zero(wrapped), false)
    }
}

#[inline]
fn is_angle_within_limits(angle: f64, min: f64, max: f64, eps: f64) -> bool {
    let span = max - min;
    if span >= TWO_PI {
        return true;
    }
    let mid = min + 0.5 * span;
    let wrapped = mid + wrap_pi(angle - mid);
    wrapped >= min - eps && wrapped <= max + eps
}

/// Validates a skeleton hierarchy and returns a topological evaluation order (parents before children).
fn validate_and_toposort(bones: &[BoneDef]) -> Result<Vec<usize>, RenderError> {
    if bones.is_empty() || bones.len() > MAX_SKELETON_BONES {
        return Err(RenderError::InvalidRequest(format!(
            "Skeleton bone count must be in 1..={MAX_SKELETON_BONES} (got {})",
            bones.len()
        )));
    }

    for (i, bone) in bones.iter().enumerate() {
        if !bone.length.is_finite() || bone.length <= 0.0 {
            return Err(RenderError::InvalidRequest(format!(
                "Bone {i} length must be finite and > 0.0 (got {})",
                bone.length
            )));
        }
        if !bone.local_bind_angle.is_finite()
            || !bone.min_local_angle.is_finite()
            || !bone.max_local_angle.is_finite()
        {
            return Err(RenderError::InvalidRequest(format!(
                "Bone {i} angles must be finite"
            )));
        }
        if bone.min_local_angle > bone.max_local_angle {
            return Err(RenderError::InvalidRequest(format!(
                "Bone {i} min_local_angle ({}) exceeds max_local_angle ({})",
                bone.min_local_angle, bone.max_local_angle
            )));
        }
        if !bone.root_origin.x.is_finite() || !bone.root_origin.y.is_finite() {
            return Err(RenderError::InvalidRequest(format!(
                "Bone {i} root_origin must be finite"
            )));
        }
        if let Some(parent) = bone.parent {
            if parent >= bones.len() {
                return Err(RenderError::InvalidRequest(format!(
                    "Bone {i} parent index {parent} is out of bounds (len={})",
                    bones.len()
                )));
            }
            if parent == i {
                return Err(RenderError::InvalidRequest(format!(
                    "Bone {i} cannot be its own parent"
                )));
            }
        }
    }

    // 3-color iterative DFS cycle detection + topological ordering.
    // 0 = unvisited, 1 = visiting, 2 = done.
    let mut state = vec![0_u8; bones.len()];
    let mut order = Vec::with_capacity(bones.len());
    let mut stack = Vec::with_capacity(bones.len());

    for start in 0..bones.len() {
        if state[start] != 0 {
            continue;
        }
        let mut cur = start;
        loop {
            state[cur] = 1;
            stack.push(cur);
            match bones[cur].parent {
                Some(p) if state[p] == 0 => {
                    cur = p;
                }
                Some(p) if state[p] == 1 => {
                    return Err(RenderError::InvalidRequest(format!(
                        "Skeleton hierarchy contains a cycle involving bone {p}"
                    )));
                }
                _ => break,
            }
        }
        while let Some(idx) = stack.pop() {
            if state[idx] != 2 {
                state[idx] = 2;
                order.push(idx);
            }
        }
    }

    Ok(order)
}

/// Validates a 2D skeleton hierarchy for bounds, non-cyclic parentage, finite parameters, and positive lengths.
pub fn validate_skeleton(bones: &[BoneDef]) -> Result<(), RenderError> {
    validate_and_toposort(bones).map(|_| ())
}

fn validate_local_angles(bones: &[BoneDef], local_angles: &[f64]) -> Result<Vec<f64>, RenderError> {
    if local_angles.len() != bones.len() {
        return Err(RenderError::InvalidRequest(format!(
            "local_angles length ({}) does not match skeleton bone count ({})",
            local_angles.len(),
            bones.len()
        )));
    }
    let mut normalized = Vec::with_capacity(local_angles.len());
    for (i, &angle) in local_angles.iter().enumerate() {
        if !angle.is_finite() {
            return Err(RenderError::InvalidRequest(format!(
                "local_angles[{i}] must be finite (got {angle})"
            )));
        }
        normalized.push(normalize_zero(angle));
    }
    Ok(normalized)
}

fn evaluate_fk_with_order(
    bones: &[BoneDef],
    local_angles: &[f64],
    order: &[usize],
) -> Result<Vec<BoneWorldTransform>, RenderError> {
    let dummy = BoneWorldTransform {
        head: Point2D::new(0.0, 0.0),
        tail: Point2D::new(0.0, 0.0),
        world_angle: 0.0,
        transform: Affine2D::from_rigid(Point2D::new(0.0, 0.0), 0.0),
    };
    let mut out = vec![dummy; bones.len()];

    for &idx in order {
        let bone = &bones[idx];
        let local_angle = normalize_zero(local_angles[idx]);
        let (head, world_angle) = match bone.parent {
            Some(p) => {
                let parent_xform = &out[p];
                (
                    parent_xform.tail,
                    normalize_zero(parent_xform.world_angle + local_angle),
                )
            }
            None => (bone.root_origin.normalize_zero(), local_angle),
        };
        let (sin_a, cos_a) = world_angle.sin_cos();
        let tail = Point2D::new(head.x + bone.length * cos_a, head.y + bone.length * sin_a)
            .normalize_zero();
        let transform = Affine2D::from_rigid(head, world_angle);
        if !head.x.is_finite()
            || !head.y.is_finite()
            || !tail.x.is_finite()
            || !tail.y.is_finite()
            || !world_angle.is_finite()
            || !transform.is_finite()
        {
            return Err(RenderError::InvalidRequest(format!(
                "Forward kinematics produced non-finite value at bone {idx}"
            )));
        }
        out[idx] = BoneWorldTransform {
            head,
            tail,
            world_angle,
            transform,
        };
    }

    Ok(out)
}

/// Evaluates forward kinematics for all bones in the skeleton hierarchy.
pub fn evaluate_fk(
    bones: &[BoneDef],
    local_angles: &[f64],
) -> Result<Vec<BoneWorldTransform>, RenderError> {
    let order = validate_and_toposort(bones)?;
    let angles = validate_local_angles(bones, local_angles)?;
    evaluate_fk_with_order(bones, &angles, &order)
}

/// Solves analytical 2-bone inverse kinematics using the Law of Cosines.
///
/// Screen-space bend sign convention (`+X` right, `+Y` down):
/// - [`BendDirection::Clockwise`]: `distal_local >= 0.0`, `cross(mid - prox, target - prox) > 0.0` when non-collinear.
/// - [`BendDirection::CounterClockwise`]: `distal_local <= 0.0`, `cross(mid - prox, target - prox) < 0.0` when non-collinear.
pub fn solve_two_bone_ik(
    bones: &[BoneDef],
    local_angles: &[f64],
    proximal_index: usize,
    distal_index: usize,
    target: Point2D,
    bend: BendDirection,
) -> Result<TwoBoneIkResult, RenderError> {
    let order = validate_and_toposort(bones)?;
    let mut out_angles = validate_local_angles(bones, local_angles)?;
    if !target.x.is_finite() || !target.y.is_finite() {
        return Err(RenderError::InvalidRequest(
            "2-bone IK target must be finite".to_string(),
        ));
    }
    let target = target.normalize_zero();

    if proximal_index >= bones.len() || distal_index >= bones.len() {
        return Err(RenderError::InvalidRequest(format!(
            "2-bone IK indices ({proximal_index}, {distal_index}) out of bounds (len={})",
            bones.len()
        )));
    }
    if proximal_index == distal_index {
        return Err(RenderError::InvalidRequest(
            "2-bone IK proximal and distal indices must differ".to_string(),
        ));
    }
    if bones[distal_index].parent != Some(proximal_index) {
        return Err(RenderError::InvalidRequest(format!(
            "2-bone IK distal bone {distal_index} must be a direct child of proximal bone {proximal_index}"
        )));
    }

    let base_fk = evaluate_fk_with_order(bones, &out_angles, &order)?;
    let prox_head = base_fk[proximal_index].head;
    let parent_world_angle = match bones[proximal_index].parent {
        Some(p) => base_fk[p].world_angle,
        None => 0.0,
    };

    let l1 = bones[proximal_index].length;
    let l2 = bones[distal_index].length;
    let dx = target.x - prox_head.x;
    let dy = target.y - prox_head.y;
    let d = dx.hypot(dy);
    let max_reach = l1 + l2;
    let min_reach = (l1 - l2).abs();

    let (raw_prox_world, raw_dist_local, geom_reachable) = if d == 0.0 {
        let theta_dir = parent_world_angle + out_angles[proximal_index];
        let prox_world = if l1 >= l2 { theta_dir } else { theta_dir + PI };
        let fold_angle = match bend {
            BendDirection::Clockwise => PI,
            BendDirection::CounterClockwise => -PI,
        };
        (prox_world, fold_angle, min_reach == 0.0)
    } else if d >= max_reach {
        let theta_target = dy.atan2(dx);
        (theta_target, 0.0, (d - max_reach).abs() <= 1e-12)
    } else if d <= min_reach {
        let theta_target = dy.atan2(dx);
        let prox_world = if l1 >= l2 {
            theta_target
        } else {
            theta_target + PI
        };
        let fold_angle = match bend {
            BendDirection::Clockwise => PI,
            BendDirection::CounterClockwise => -PI,
        };
        (prox_world, fold_angle, (d - min_reach).abs() <= 1e-12)
    } else {
        let theta_target = dy.atan2(dx);
        let cos_alpha = ((l1 * l1 + d * d - l2 * l2) / (2.0 * l1 * d)).clamp(-1.0, 1.0);
        let alpha = cos_alpha.acos();
        let cos_beta = ((l1 * l1 + l2 * l2 - d * d) / (2.0 * l1 * l2)).clamp(-1.0, 1.0);
        let bend_angle = PI - cos_beta.acos();
        match bend {
            BendDirection::Clockwise => (theta_target - alpha, bend_angle, true),
            BendDirection::CounterClockwise => (theta_target + alpha, -bend_angle, true),
        }
    };

    let raw_prox_local = raw_prox_world - parent_world_angle;
    let (clamped_prox, prox_clamped) = clamp_local_angle(
        raw_prox_local,
        bones[proximal_index].min_local_angle,
        bones[proximal_index].max_local_angle,
    );
    let (clamped_dist, dist_clamped) = clamp_local_angle(
        raw_dist_local,
        bones[distal_index].min_local_angle,
        bones[distal_index].max_local_angle,
    );

    out_angles[proximal_index] = clamped_prox;
    out_angles[distal_index] = clamped_dist;
    let clamped_count = usize::from(prox_clamped) + usize::from(dist_clamped);

    let final_fk = evaluate_fk_with_order(bones, &out_angles, &order)?;
    let prox_err = (final_fk[proximal_index]
        .head
        .dist(final_fk[proximal_index].tail)
        - l1)
        .abs();
    let dist_err = (final_fk[distal_index]
        .head
        .dist(final_fk[distal_index].tail)
        - l2)
        .abs();
    let end_effector_error = normalize_zero(final_fk[distal_index].tail.dist(target));
    let max_bone_length_error = normalize_zero(prox_err.max(dist_err));
    if !end_effector_error.is_finite() || !max_bone_length_error.is_finite() {
        return Err(RenderError::InvalidRequest(
            "2-bone IK produced non-finite error metrics".to_string(),
        ));
    }

    Ok(TwoBoneIkResult {
        local_angles: out_angles,
        end_effector_error,
        max_bone_length_error,
        clamped_count,
        reachable: geom_reachable && clamped_count == 0,
    })
}

/// Validates a FABRIK chain and computes angle-constrained multi-joint IK.
pub fn solve_fabrik_ik(
    bones: &[BoneDef],
    local_angles: &[f64],
    chain_bone_indices: &[usize],
    target: Point2D,
    max_iterations: u32,
    tolerance_px: f64,
) -> Result<FabrikIkResult, RenderError> {
    let order = validate_and_toposort(bones)?;
    let mut out_angles = validate_local_angles(bones, local_angles)?;

    let n = chain_bone_indices.len();
    if !(MIN_FABRIK_CHAIN_BONES..=MAX_FABRIK_CHAIN_BONES).contains(&n) {
        return Err(RenderError::InvalidRequest(format!(
            "FABRIK chain length must be in {MIN_FABRIK_CHAIN_BONES}..={MAX_FABRIK_CHAIN_BONES} (got {n})"
        )));
    }
    if !target.x.is_finite() || !target.y.is_finite() {
        return Err(RenderError::InvalidRequest(
            "FABRIK target must be finite".to_string(),
        ));
    }
    let target = target.normalize_zero();
    if max_iterations == 0 || max_iterations > MAX_FABRIK_ITERATIONS {
        return Err(RenderError::InvalidRequest(format!(
            "FABRIK max_iterations must be in 1..={MAX_FABRIK_ITERATIONS} (got {max_iterations})"
        )));
    }
    if !tolerance_px.is_finite() || tolerance_px <= 0.0 {
        return Err(RenderError::InvalidRequest(format!(
            "FABRIK tolerance_px must be finite and > 0.0 (got {tolerance_px})"
        )));
    }

    // Validate chain indices: bounds, uniqueness, contiguous parent-child linkage.
    let mut seen = [false; MAX_SKELETON_BONES];
    for (pos, &bone_idx) in chain_bone_indices.iter().enumerate() {
        if bone_idx >= bones.len() {
            return Err(RenderError::InvalidRequest(format!(
                "FABRIK chain bone index {bone_idx} out of bounds (len={})",
                bones.len()
            )));
        }
        if seen[bone_idx] {
            return Err(RenderError::InvalidRequest(format!(
                "FABRIK chain contains duplicate bone index {bone_idx}"
            )));
        }
        seen[bone_idx] = true;
        if pos > 0 {
            let prev = chain_bone_indices[pos - 1];
            if bones[bone_idx].parent != Some(prev) {
                return Err(RenderError::InvalidRequest(format!(
                    "FABRIK chain is not contiguous: bone {bone_idx} parent is {:?}, expected Some({prev})",
                    bones[bone_idx].parent
                )));
            }
        }
    }

    let base_fk = evaluate_fk_with_order(bones, &out_angles, &order)?;
    let root = base_fk[chain_bone_indices[0]].head;
    let parent_world_angle = match bones[chain_bone_indices[0]].parent {
        Some(p) => base_fk[p].world_angle,
        None => 0.0,
    };

    let lengths: Vec<f64> = chain_bone_indices
        .iter()
        .map(|&i| bones[i].length)
        .collect();
    let mut chain_local: Vec<f64> = chain_bone_indices
        .iter()
        .map(|&i| {
            let (clamped, _) = clamp_local_angle(
                out_angles[i],
                bones[i].min_local_angle,
                bones[i].max_local_angle,
            );
            clamped
        })
        .collect();

    let mut pts = vec![Point2D::new(0.0, 0.0); n + 1];
    reconstruct_chain_points(root, parent_world_angle, &lengths, &chain_local, &mut pts);

    let mut best_local = chain_local.clone();
    let mut best_err = pts[n].dist(target);
    let mut iterations_used = 0_u32;

    if best_err > tolerance_px {
        let mut world_angles = vec![0.0_f64; n];
        for iter in 1..=max_iterations {
            iterations_used = iter;

            // 1. Forward reaching: drag tip to target and project lengths toward root.
            // If the chain is nearly collinear while target sits strictly inside max reach,
            // nudge an interior joint slightly off-axis so FABRIK breaks straight-line deadlock.
            let tip_from_root = target.dist(root);
            let total_reach: f64 = lengths.iter().sum();
            let chain_err = pts[n].dist(target);
            if chain_err > tolerance_px && tip_from_root < total_reach - 1e-6 && iter % 4 == 1 {
                let is_collinear = (0..n).all(|k| {
                    if k == 0 {
                        true
                    } else {
                        let a = wrap_pi(chain_local[k]).abs();
                        a < 1e-3
                    }
                });
                if is_collinear && n >= 2 {
                    if let Some(mid_idx) = (1..n).rev().find(|&k| {
                        let b = &bones[chain_bone_indices[k]];
                        b.max_local_angle > b.min_local_angle
                    }) {
                        let bone_idx = chain_bone_indices[mid_idx];
                        let nudge = 0.25_f64;
                        let (pos_n, _) = clamp_local_angle(
                            chain_local[mid_idx] + nudge,
                            bones[bone_idx].min_local_angle,
                            bones[bone_idx].max_local_angle,
                        );
                        let (neg_n, _) = clamp_local_angle(
                            chain_local[mid_idx] - nudge,
                            bones[bone_idx].min_local_angle,
                            bones[bone_idx].max_local_angle,
                        );
                        chain_local[mid_idx] = if (pos_n - chain_local[mid_idx]).abs()
                            >= (neg_n - chain_local[mid_idx]).abs()
                        {
                            pos_n
                        } else {
                            neg_n
                        };
                        reconstruct_chain_points(
                            root,
                            parent_world_angle,
                            &lengths,
                            &chain_local,
                            &mut pts,
                        );
                    }
                }
            }

            pts[n] = target;
            for k in (0..n).rev() {
                let dx = pts[k].x - pts[k + 1].x;
                let dy = pts[k].y - pts[k + 1].y;
                let dist = dx.hypot(dy);
                let len = lengths[k];
                if dist > 1e-12 {
                    let scale = len / dist;
                    pts[k] = Point2D::new(pts[k + 1].x + dx * scale, pts[k + 1].y + dy * scale)
                        .normalize_zero();
                } else {
                    let fallback = compute_world_angle(parent_world_angle, &chain_local, k) + PI;
                    let (s, c) = fallback.sin_cos();
                    pts[k] = Point2D::new(pts[k + 1].x + len * c, pts[k + 1].y + len * s)
                        .normalize_zero();
                }
            }

            // 2. Backward reaching: anchor root and strictly enforce local angle limits + bone lengths.
            pts[0] = root;
            let mut prev_world = parent_world_angle;
            for k in 0..n {
                let bone_idx = chain_bone_indices[k];
                let dx = pts[k + 1].x - pts[k].x;
                let dy = pts[k + 1].y - pts[k].y;
                let dir_angle = if dx == 0.0 && dy == 0.0 {
                    prev_world + chain_local[k]
                } else {
                    dy.atan2(dx)
                };
                let (clamped, _) = clamp_local_angle(
                    dir_angle - prev_world,
                    bones[bone_idx].min_local_angle,
                    bones[bone_idx].max_local_angle,
                );
                let world = prev_world + clamped;
                let (s, c) = world.sin_cos();
                pts[k + 1] = Point2D::new(pts[k].x + lengths[k] * c, pts[k].y + lengths[k] * s)
                    .normalize_zero();
                chain_local[k] = clamped;
                world_angles[k] = world;
                prev_world = world;
            }

            let fabrik_err = pts[n].dist(target);
            if fabrik_err < best_err {
                best_err = fabrik_err;
                best_local.clone_from(&chain_local);
            }

            // 3. Monotonic constrained CCD refinement: only keep per-joint updates that
            //    strictly reduce tip error, preventing over-curling deadlocks on angle limits.
            if fabrik_err > tolerance_px && iter.is_multiple_of(2) {
                let mut cur_err = fabrik_err;
                for k in (0..n).rev() {
                    let bone_idx = chain_bone_indices[k];
                    let pivot = pts[k];
                    let tip = pts[n];
                    let tip_dx = tip.x - pivot.x;
                    let tip_dy = tip.y - pivot.y;
                    let tgt_dx = target.x - pivot.x;
                    let tgt_dy = target.y - pivot.y;
                    let tip_len = tip_dx.hypot(tip_dy);
                    let tgt_len = tgt_dx.hypot(tgt_dy);
                    if tip_len <= 1e-12 || tgt_len <= 1e-12 {
                        continue;
                    }
                    let delta = wrap_pi(tgt_dy.atan2(tgt_dx) - tip_dy.atan2(tip_dx));
                    let (clamped, _) = clamp_local_angle(
                        chain_local[k] + delta,
                        bones[bone_idx].min_local_angle,
                        bones[bone_idx].max_local_angle,
                    );
                    if (clamped - chain_local[k]).abs() > 0.0 {
                        let mut trial_pts = pts.clone();
                        let mut trial_world = world_angles.clone();
                        let mut pw = if k == 0 {
                            parent_world_angle
                        } else {
                            trial_world[k - 1]
                        };
                        for m in k..n {
                            let local_m = if m == k { clamped } else { chain_local[m] };
                            pw += local_m;
                            trial_world[m] = pw;
                            let (s, c) = pw.sin_cos();
                            trial_pts[m + 1] = Point2D::new(
                                trial_pts[m].x + lengths[m] * c,
                                trial_pts[m].y + lengths[m] * s,
                            )
                            .normalize_zero();
                        }
                        let trial_err = trial_pts[n].dist(target);
                        if trial_err < cur_err {
                            chain_local[k] = clamped;
                            pts = trial_pts;
                            world_angles = trial_world;
                            cur_err = trial_err;
                        }
                    }
                }
            }

            let cur_err = pts[n].dist(target);
            if cur_err < best_err {
                best_err = cur_err;
                best_local.clone_from(&chain_local);
            }
            if best_err <= tolerance_px {
                break;
            }
        }
    }

    for (&bone_idx, &angle) in chain_bone_indices.iter().zip(best_local.iter()) {
        out_angles[bone_idx] = normalize_zero(angle);
    }

    // Re-evaluate through FK as single source of truth for all reported metrics.
    let final_fk = evaluate_fk_with_order(bones, &out_angles, &order)?;
    let tip_bone = *chain_bone_indices
        .last()
        .expect("validated FABRIK chain is non-empty");
    let end_effector_error = normalize_zero(final_fk[tip_bone].tail.dist(target));

    let mut max_bone_length_error = 0.0_f64;
    let mut angle_limit_violations = 0_usize;
    for &bone_idx in chain_bone_indices {
        let len_err =
            (final_fk[bone_idx].head.dist(final_fk[bone_idx].tail) - bones[bone_idx].length).abs();
        if len_err > max_bone_length_error {
            max_bone_length_error = len_err;
        }
        if !is_angle_within_limits(
            out_angles[bone_idx],
            bones[bone_idx].min_local_angle,
            bones[bone_idx].max_local_angle,
            1e-9,
        ) {
            angle_limit_violations += 1;
        }
    }
    max_bone_length_error = normalize_zero(max_bone_length_error);
    if !end_effector_error.is_finite() || !max_bone_length_error.is_finite() {
        return Err(RenderError::InvalidRequest(
            "FABRIK produced non-finite error metrics".to_string(),
        ));
    }

    Ok(FabrikIkResult {
        local_angles: out_angles,
        iterations_used,
        end_effector_error,
        max_bone_length_error,
        angle_limit_violations,
        reached: end_effector_error <= tolerance_px,
    })
}

#[inline]
fn compute_world_angle(parent_world_angle: f64, chain_local: &[f64], up_to: usize) -> f64 {
    let mut w = parent_world_angle;
    for &a in chain_local.iter().take(up_to + 1) {
        w += a;
    }
    w
}

#[inline]
fn reconstruct_chain_points(
    root: Point2D,
    parent_world_angle: f64,
    lengths: &[f64],
    chain_local: &[f64],
    pts: &mut [Point2D],
) {
    pts[0] = root.normalize_zero();
    let mut w = parent_world_angle;
    for (k, (&len, &ang)) in lengths.iter().zip(chain_local.iter()).enumerate() {
        w += ang;
        let (s, c) = w.sin_cos();
        pts[k + 1] = Point2D::new(pts[k].x + len * c, pts[k].y + len * s).normalize_zero();
    }
}

/// Deforms an RGBA8 image using a 2D skeleton hierarchy and Linear Blend Skinning (LBS)
/// over a regular grid triangle mesh with Straight Alpha protection.
pub fn deform_rgba8_with_skeleton(
    src: &[u8],
    width: u32,
    height: u32,
    bones: &[BoneDef],
    pose_local_angles: &[f64],
    config: &SkinningConfig,
) -> Result<SkinningResult, RenderError> {
    // 1. Validate dimensions, pixel budget, mesh divisions, and vertex budget BEFORE buffer length.
    if width == 0 || height == 0 {
        return Err(RenderError::InvalidRequest(format!(
            "Invalid image dimensions ({width}x{height}): width and height must be positive"
        )));
    }
    let pixel_count = (width as usize)
        .checked_mul(height as usize)
        .filter(|&p| p <= MAX_SKINNING_PIXELS)
        .ok_or_else(|| {
            RenderError::InvalidRequest(format!(
                "Image exceeds pixel budget ({width}x{height}, max {MAX_SKINNING_PIXELS})"
            ))
        })?;

    let cols = config.mesh_cols;
    let rows = config.mesh_rows;
    if cols == 0 || rows == 0 || cols > MAX_MESH_DIVISIONS || rows > MAX_MESH_DIVISIONS {
        return Err(RenderError::InvalidRequest(format!(
            "Invalid mesh divisions ({cols}x{rows}): must be in 1..={MAX_MESH_DIVISIONS}"
        )));
    }
    let vx_count = (cols as usize)
        .checked_add(1)
        .ok_or_else(|| RenderError::InvalidRequest("Mesh exceeds vertex budget".to_string()))?;
    let vy_count = (rows as usize)
        .checked_add(1)
        .ok_or_else(|| RenderError::InvalidRequest("Mesh exceeds vertex budget".to_string()))?;
    let vertex_count = vx_count
        .checked_mul(vy_count)
        .filter(|&v| v <= MAX_SKINNING_VERTICES)
        .ok_or_else(|| {
            RenderError::InvalidRequest(format!(
                "Mesh exceeds vertex budget ({cols}x{rows} -> {vx_count}x{vy_count}, max {MAX_SKINNING_VERTICES})"
            ))
        })?;

    let expected_bytes = pixel_count
        .checked_mul(4)
        .ok_or_else(|| RenderError::InvalidRequest("Image buffer length overflow".to_string()))?;
    if src.len() != expected_bytes {
        return Err(RenderError::InvalidRequest(format!(
            "Source buffer length mismatch: expected {expected_bytes} bytes, got {}",
            src.len()
        )));
    }

    // 2. Validate skeleton, pose angles, and weights (always before identity short-circuit).
    let order = validate_and_toposort(bones)?;
    let pose_angles = validate_local_angles(bones, pose_local_angles)?;
    let bind_angles: Vec<f64> = bones
        .iter()
        .map(|b| normalize_zero(b.local_bind_angle))
        .collect();
    let bind_fk = evaluate_fk_with_order(bones, &bind_angles, &order)?;

    let rest_vertices = build_grid_vertices(width, height, cols, rows, vertex_count);
    let weights = build_normalized_weights(&config.weights, &rest_vertices, &bind_fk)?;

    let triangle_count = (cols as usize) * (rows as usize) * 2;

    // 3. Identity short-circuit when pose matches bind pose exactly (+0.0 == -0.0).
    let is_identity = pose_angles
        .iter()
        .zip(bind_angles.iter())
        .all(|(&p, &b)| normalize_zero(p) == normalize_zero(b));
    if is_identity {
        let mut rgba8 = vec![0_u8; expected_bytes];
        let mut normalized_transparent_pixels = 0_usize;
        let mut covered_pixels = 0_usize;
        for (dst_px, src_px) in rgba8
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .zip(src.as_chunks::<4>().0.iter())
        {
            if src_px[3] == 0 {
                *dst_px = [0, 0, 0, 0];
                normalized_transparent_pixels += 1;
            } else {
                *dst_px = *src_px;
                covered_pixels += 1;
            }
        }
        return Ok(SkinningResult {
            rgba8,
            report: SkinningReport {
                width,
                height,
                mesh_cols: cols,
                mesh_rows: rows,
                vertex_count,
                triangle_count,
                identity_short_circuit: true,
                folded_triangle_count: 0,
                covered_pixels,
                normalized_transparent_pixels,
            },
        });
    }

    // 4. Compute relative bone transforms M_j = T_pose,j * T_bind,j^-1 and deform mesh vertices.
    let pose_fk = evaluate_fk_with_order(bones, &pose_angles, &order)?;
    let mut skin_mats = Vec::with_capacity(bones.len());
    for (pose_b, bind_b) in pose_fk.iter().zip(bind_fk.iter()) {
        let inv_bind = bind_b.transform.inverse()?;
        skin_mats.push(pose_b.transform.mul(&inv_bind));
    }

    let bone_count = bones.len();
    let mut posed_vertices = Vec::with_capacity(vertex_count);
    for (v_idx, &v0) in rest_vertices.iter().enumerate() {
        let row = &weights[v_idx * bone_count..(v_idx + 1) * bone_count];
        let mut px = 0.0_f64;
        let mut py = 0.0_f64;
        for (&w, mat) in row.iter().zip(skin_mats.iter()) {
            if w > 0.0 {
                let tp = mat.transform_point(v0);
                px += w * tp.x;
                py += w * tp.y;
            }
        }
        if !px.is_finite() || !py.is_finite() {
            return Err(RenderError::InvalidRequest(
                "LBS vertex deformation produced non-finite coordinate".to_string(),
            ));
        }
        posed_vertices.push(Point2D::new(px, py).normalize_zero());
    }

    // 5. Barycentric rasterization with deterministic fold-over priority:
    //    (1) non-inverted > inverted, (2) higher alpha > lower alpha, (3) smaller tri_idx.
    let mut rgba8 = vec![0_u8; expected_bytes];
    let mut best_orient = vec![0_u8; pixel_count]; // 0 = empty, 1 = inverted, 2 = non-inverted
    let mut best_alpha = vec![-1.0_f64; pixel_count];
    let mut best_tri = vec![u32::MAX; pixel_count];
    let mut folded_triangle_count = 0_usize;

    let wu = width as usize;
    let max_x = (width - 1) as f64;
    let max_y = (height - 1) as f64;
    let stride = vx_count;

    let mut tri_idx = 0_u32;
    for r in 0..rows as usize {
        for c in 0..cols as usize {
            let tl = r * stride + c;
            let tr = tl + 1;
            let bl = (r + 1) * stride + c;
            let br = bl + 1;
            let cell_tris = [(tl, tr, bl), (tr, br, bl)];
            for (i0, i1, i2) in cell_tris {
                let r0 = rest_vertices[i0];
                let r1 = rest_vertices[i1];
                let r2 = rest_vertices[i2];
                let p0 = posed_vertices[i0];
                let p1 = posed_vertices[i1];
                let p2 = posed_vertices[i2];

                let bind_area = signed_area_x2(r0, r1, r2);
                let pose_area = signed_area_x2(p0, p1, p2);
                if pose_area.abs() < DEGENERATE_AREA_EPS {
                    tri_idx += 1;
                    continue;
                }
                let is_non_inverted =
                    (bind_area > 0.0 && pose_area > 0.0) || (bind_area < 0.0 && pose_area < 0.0);
                let orient_rank = if is_non_inverted {
                    2_u8
                } else {
                    folded_triangle_count += 1;
                    1_u8
                };

                let min_x = p0.x.min(p1.x).min(p2.x).floor().clamp(0.0, max_x) as usize;
                let max_bx = p0.x.max(p1.x).max(p2.x).ceil().clamp(0.0, max_x) as usize;
                let min_y = p0.y.min(p1.y).min(p2.y).floor().clamp(0.0, max_y) as usize;
                let max_by = p0.y.max(p1.y).max(p2.y).ceil().clamp(0.0, max_y) as usize;

                let inv_area = 1.0 / pose_area;
                for oy in min_y..=max_by {
                    let py = oy as f64;
                    for ox in min_x..=max_bx {
                        let px = ox as f64;
                        let pt = Point2D::new(px, py);
                        let b0 = signed_area_x2(pt, p1, p2) * inv_area;
                        let b1 = signed_area_x2(p0, pt, p2) * inv_area;
                        let b2 = 1.0 - b0 - b1;
                        if b0 < -BARY_EDGE_EPS || b1 < -BARY_EDGE_EPS || b2 < -BARY_EDGE_EPS {
                            continue;
                        }
                        let sx = b0 * r0.x + b1 * r1.x + b2 * r2.x;
                        let sy = b0 * r0.y + b1 * r1.y + b2 * r2.y;
                        let premul =
                            sample_premultiplied_bounded(src, width, height, sx, sy, config.filter);
                        let alpha = premul[3];
                        let pix = oy * wu + ox;
                        let prev_o = best_orient[pix];
                        let wins = if orient_rank != prev_o {
                            orient_rank > prev_o
                        } else if alpha != best_alpha[pix] {
                            alpha > best_alpha[pix]
                        } else {
                            tri_idx < best_tri[pix]
                        };
                        if wins {
                            best_orient[pix] = orient_rank;
                            best_alpha[pix] = alpha;
                            best_tri[pix] = tri_idx;
                            let out_a = to_u8_channel(alpha);
                            let dst = &mut rgba8[pix * 4..pix * 4 + 4];
                            if out_a == 0 {
                                dst.copy_from_slice(&[0, 0, 0, 0]);
                            } else {
                                dst[0] = to_u8_channel(unpremultiply(premul[0], alpha));
                                dst[1] = to_u8_channel(unpremultiply(premul[1], alpha));
                                dst[2] = to_u8_channel(unpremultiply(premul[2], alpha));
                                dst[3] = out_a;
                            }
                        }
                    }
                }
                tri_idx += 1;
            }
        }
    }

    let mut covered_pixels = 0_usize;
    let mut normalized_transparent_pixels = 0_usize;
    for px in rgba8.as_chunks_mut::<4>().0 {
        if px[3] == 0 {
            *px = [0, 0, 0, 0];
            normalized_transparent_pixels += 1;
        } else {
            covered_pixels += 1;
        }
    }

    Ok(SkinningResult {
        rgba8,
        report: SkinningReport {
            width,
            height,
            mesh_cols: cols,
            mesh_rows: rows,
            vertex_count,
            triangle_count,
            identity_short_circuit: false,
            folded_triangle_count,
            covered_pixels,
            normalized_transparent_pixels,
        },
    })
}

fn build_grid_vertices(
    width: u32,
    height: u32,
    cols: u32,
    rows: u32,
    vertex_count: usize,
) -> Vec<Point2D> {
    let mut vertices = Vec::with_capacity(vertex_count);
    let max_x = f64::from(width - 1);
    let max_y = f64::from(height - 1);
    let cols_f = f64::from(cols);
    let rows_f = f64::from(rows);
    for r in 0..=rows {
        let y = (f64::from(r) / rows_f) * max_y;
        for c in 0..=cols {
            let x = (f64::from(c) / cols_f) * max_x;
            vertices.push(Point2D::new(x, y).normalize_zero());
        }
    }
    vertices
}

fn build_normalized_weights(
    source: &SkinningWeightSource,
    vertices: &[Point2D],
    bind_fk: &[BoneWorldTransform],
) -> Result<Vec<f64>, RenderError> {
    let vertex_count = vertices.len();
    let bone_count = bind_fk.len();
    let mut flat = vec![0.0_f64; vertex_count * bone_count];

    match source {
        SkinningWeightSource::AutoDistance {
            falloff_power,
            influence_radius,
        } => {
            if !falloff_power.is_finite()
                || *falloff_power <= 0.0
                || *falloff_power > MAX_FALLOFF_POWER
            {
                return Err(RenderError::InvalidRequest(format!(
                    "AutoDistance falloff_power must be finite and in (0.0, {MAX_FALLOFF_POWER}] (got {falloff_power})"
                )));
            }
            if let Some(radius) = influence_radius {
                if !radius.is_finite() || *radius <= 0.0 {
                    return Err(RenderError::InvalidRequest(format!(
                        "AutoDistance influence_radius must be finite and > 0.0 (got {radius})"
                    )));
                }
            }
            let power = normalize_zero(*falloff_power);
            let radius_opt = influence_radius.map(normalize_zero);
            let mut dists = vec![0.0_f64; bone_count];

            for (v_idx, &v) in vertices.iter().enumerate() {
                let mut zero_count = 0_usize;
                let mut nearest_idx = 0_usize;
                let mut nearest_dist = f64::INFINITY;
                for (b_idx, b) in bind_fk.iter().enumerate() {
                    let d = point_to_segment_distance(v, b.head, b.tail);
                    dists[b_idx] = d;
                    if d == 0.0 {
                        zero_count += 1;
                    }
                    if d < nearest_dist {
                        nearest_dist = d;
                        nearest_idx = b_idx;
                    }
                }
                let row = &mut flat[v_idx * bone_count..(v_idx + 1) * bone_count];
                if zero_count > 0 {
                    let share = 1.0 / (zero_count as f64);
                    for (slot, &d) in row.iter_mut().zip(dists.iter()) {
                        *slot = if d == 0.0 { share } else { 0.0 };
                    }
                    continue;
                }
                let mut sum = 0.0_f64;
                for (slot, &d) in row.iter_mut().zip(dists.iter()) {
                    let w = match radius_opt {
                        Some(r) if d >= r => 0.0,
                        Some(r) => {
                            let falloff = (1.0 - d / r).max(0.0);
                            falloff * (nearest_dist / d).powf(power)
                        }
                        None => (nearest_dist / d).powf(power),
                    };
                    if w.is_finite() && w > 0.0 {
                        *slot = w;
                        sum += w;
                    } else {
                        *slot = 0.0;
                    }
                }
                if sum > 0.0 && sum.is_finite() {
                    let inv_sum = 1.0 / sum;
                    for slot in row.iter_mut() {
                        *slot = normalize_zero(*slot * inv_sum);
                    }
                } else {
                    row[nearest_idx] = 1.0;
                }
            }
        }
        SkinningWeightSource::Explicit(rows) => {
            if rows.len() != vertex_count {
                return Err(RenderError::InvalidRequest(format!(
                    "Explicit weight rows ({}) must match vertex count ({vertex_count})",
                    rows.len()
                )));
            }
            for (v_idx, src_row) in rows.iter().enumerate() {
                if src_row.len() != bone_count {
                    return Err(RenderError::InvalidRequest(format!(
                        "Explicit weight row {v_idx} length ({}) must match bone count ({bone_count})",
                        src_row.len()
                    )));
                }
                let mut sum = 0.0_f64;
                for (b_idx, &val) in src_row.iter().enumerate() {
                    if !val.is_finite() || val < 0.0 {
                        return Err(RenderError::InvalidRequest(format!(
                            "Explicit weight [{v_idx}][{b_idx}] must be finite and >= 0.0 (got {val})"
                        )));
                    }
                    sum += normalize_zero(val);
                }
                if !sum.is_finite() || sum <= 0.0 {
                    return Err(RenderError::InvalidRequest(format!(
                        "Explicit weight row {v_idx} sum must be finite and > 0.0"
                    )));
                }
                let inv_sum = 1.0 / sum;
                let dst_row = &mut flat[v_idx * bone_count..(v_idx + 1) * bone_count];
                for (slot, &val) in dst_row.iter_mut().zip(src_row.iter()) {
                    *slot = normalize_zero(normalize_zero(val) * inv_sum);
                }
            }
        }
    }

    Ok(flat)
}

#[inline]
fn point_to_segment_distance(p: Point2D, a: Point2D, b: Point2D) -> f64 {
    let abx = b.x - a.x;
    let aby = b.y - a.y;
    let len_sq = abx * abx + aby * aby;
    if len_sq <= 1e-24 {
        return p.dist(a);
    }
    let t = (((p.x - a.x) * abx + (p.y - a.y) * aby) / len_sq).clamp(0.0, 1.0);
    let proj = Point2D::new(a.x + t * abx, a.y + t * aby);
    p.dist(proj)
}

#[inline]
fn signed_area_x2(a: Point2D, b: Point2D, c: Point2D) -> f64 {
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

#[inline]
fn read_premultiplied_bounded(src: &[u8], w: u32, h: u32, x: i64, y: i64) -> [f64; 4] {
    if x < 0 || y < 0 || x >= i64::from(w) || y >= i64::from(h) {
        return [0.0, 0.0, 0.0, 0.0];
    }
    let idx = (y as usize * w as usize + x as usize) * 4;
    let a_u8 = src[idx + 3];
    if a_u8 == 0 {
        return [0.0, 0.0, 0.0, 0.0];
    }
    let a = f64::from(a_u8) / 255.0;
    let scale = a / 255.0;
    [
        f64::from(src[idx]) * scale,
        f64::from(src[idx + 1]) * scale,
        f64::from(src[idx + 2]) * scale,
        a,
    ]
}

#[inline]
fn catmull_rom_weights(t: f64) -> [f64; 4] {
    let t2 = t * t;
    let t3 = t2 * t;
    [
        0.5 * (-t + 2.0 * t2 - t3),
        0.5 * (2.0 - 5.0 * t2 + 3.0 * t3),
        0.5 * (t + 4.0 * t2 - 3.0 * t3),
        0.5 * (-t2 + t3),
    ]
}

#[inline]
fn sample_premultiplied_bounded(
    src: &[u8],
    w: u32,
    h: u32,
    sx: f64,
    sy: f64,
    filter: SkinningFilter,
) -> [f64; 4] {
    let max_x = f64::from(w - 1);
    let max_y = f64::from(h - 1);
    if !sx.is_finite()
        || !sy.is_finite()
        || sx < -BOUNDS_SNAP_EPS
        || sy < -BOUNDS_SNAP_EPS
        || sx > max_x + BOUNDS_SNAP_EPS
        || sy > max_y + BOUNDS_SNAP_EPS
    {
        return [0.0, 0.0, 0.0, 0.0];
    }
    let sx = sx.clamp(0.0, max_x);
    let sy = sy.clamp(0.0, max_y);
    let ix = sx.floor() as i64;
    let iy = sy.floor() as i64;
    let fx = sx - ix as f64;
    let fy = sy - iy as f64;

    match filter {
        SkinningFilter::Bilinear => {
            let p00 = read_premultiplied_bounded(src, w, h, ix, iy);
            let p10 = read_premultiplied_bounded(src, w, h, ix + 1, iy);
            let p01 = read_premultiplied_bounded(src, w, h, ix, iy + 1);
            let p11 = read_premultiplied_bounded(src, w, h, ix + 1, iy + 1);
            let wx0 = 1.0 - fx;
            let wy0 = 1.0 - fy;
            let mut out = [0.0_f64; 4];
            for (c, slot) in out.iter_mut().enumerate() {
                let top = p00[c] * wx0 + p10[c] * fx;
                let bot = p01[c] * wx0 + p11[c] * fx;
                *slot = top * wy0 + bot * fy;
            }
            clamp_premultiplied(out)
        }
        SkinningFilter::BicubicCatmullRom => {
            let wx = catmull_rom_weights(fx);
            let wy = catmull_rom_weights(fy);
            let mut out = [0.0_f64; 4];
            for (dy_idx, &y_weight) in wy.iter().enumerate() {
                let y = iy + dy_idx as i64 - 1;
                let mut row_acc = [0.0_f64; 4];
                for (dx_idx, &x_weight) in wx.iter().enumerate() {
                    let tap = read_premultiplied_bounded(src, w, h, ix + dx_idx as i64 - 1, y);
                    for (acc, &val) in row_acc.iter_mut().zip(tap.iter()) {
                        *acc += val * x_weight;
                    }
                }
                for (acc, &val) in out.iter_mut().zip(row_acc.iter()) {
                    *acc += val * y_weight;
                }
            }
            clamp_premultiplied(out)
        }
    }
}

#[inline]
fn clamp_premultiplied(p: [f64; 4]) -> [f64; 4] {
    let a = p[3].clamp(0.0, 1.0);
    [
        p[0].clamp(0.0, a),
        p[1].clamp(0.0, a),
        p[2].clamp(0.0, a),
        a,
    ]
}

#[inline]
fn unpremultiply(premul: f64, alpha: f64) -> f64 {
    if alpha > 0.0 {
        (premul / alpha).clamp(0.0, 1.0)
    } else {
        0.0
    }
}

#[inline]
fn to_u8_channel(v: f64) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0).round().clamp(0.0, 255.0) as u8
}
