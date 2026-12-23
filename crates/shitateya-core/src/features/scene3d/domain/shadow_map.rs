//! Pure-domain primary directional light shadow mapping with bilinear-weighted PCF filtering.
//!
//! Fits a tight right-handed orthographic light-space frustum around all visible shadow casters
//! and receivers, rasterizes opaque and alpha-masked (`ALPHA_MODE_MASK`) depth into a bounded
//! shadow buffer (`256..=2048`), and samples soft percentage-closer filtered visibility with
//! combined normal-offset, slope-scale, and constant depth biases to suppress shadow acne
//! without introducing peter-panning.

use serde::{Deserialize, Serialize};

use crate::features::scene3d::domain::animation::Transform3D;
use crate::features::scene3d::domain::math::{Mat4, Vec2, Vec3, Vec4};
use crate::features::scene3d::domain::mesh::{AlphaMode3D, Mesh3D, MeshTexture3D};
use crate::features::scene3d::domain::scene::Scene3DError;

/// Minimum allowed shadow map edge resolution in texels.
pub const MIN_SHADOW_MAP_RESOLUTION: u32 = 256;
/// Maximum allowed shadow map edge resolution in texels (prevents OOM on software rasterizer).
pub const MAX_SHADOW_MAP_RESOLUTION: u32 = 2048;
/// Default shadow map edge resolution in texels.
pub const DEFAULT_SHADOW_MAP_RESOLUTION: u32 = 1024;
/// Maximum allowed Percentage-Closer Filtering kernel radius (`(2r+1)x(2r+1)`).
pub const MAX_PCF_RADIUS: u32 = 3;
/// Default PCF kernel radius (`2` => 5x5 soft penumbra).
pub const DEFAULT_PCF_RADIUS: u32 = 2;

fn default_shadow_resolution() -> u32 {
    DEFAULT_SHADOW_MAP_RESOLUTION
}

fn default_pcf_radius() -> u32 {
    DEFAULT_PCF_RADIUS
}

fn default_shadow_strength() -> f32 {
    0.78
}

fn default_depth_bias() -> f32 {
    0.0025
}

fn default_slope_bias() -> f32 {
    0.008
}

fn default_normal_bias() -> f32 {
    0.015
}

/// Primary directional light soft PCF shadow-mapping configuration.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ShadowMapConfig {
    /// Enables primary directional light shadow mapping (default `false` for legacy parity).
    #[serde(default)]
    pub enabled: bool,
    /// Square shadow depth map edge length in texels `[256, 2048]`.
    #[serde(default = "default_shadow_resolution")]
    pub resolution: u32,
    /// PCF filter radius `0..=3` (`0`: hard 1x1, `1`: 3x3, `2`: 5x5, `3`: 7x7).
    #[serde(default = "default_pcf_radius")]
    pub pcf_radius: u32,
    /// Maximum shadow darkening applied to the primary directional light `[0.0, 1.0]`.
    #[serde(default = "default_shadow_strength")]
    pub strength: f32,
    /// Constant NDC depth comparison bias `[0.0, 0.1]`.
    #[serde(default = "default_depth_bias")]
    pub depth_bias: f32,
    /// Grazing-angle slope-scaled NDC depth bias `[0.0, 0.1]`.
    #[serde(default = "default_slope_bias")]
    pub slope_bias: f32,
    /// World-normal offset bias multiplier `[0.0, 0.2]` (mapped cleanly to texel world size).
    #[serde(default = "default_normal_bias")]
    pub normal_bias: f32,
}

impl Default for ShadowMapConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            resolution: default_shadow_resolution(),
            pcf_radius: default_pcf_radius(),
            strength: default_shadow_strength(),
            depth_bias: default_depth_bias(),
            slope_bias: default_slope_bias(),
            normal_bias: default_normal_bias(),
        }
    }
}

impl ShadowMapConfig {
    /// Studio-quality soft PCF shadow preset (1024px, 5x5 PCF, strength 0.78).
    pub fn soft_studio() -> Self {
        Self {
            enabled: true,
            ..Self::default()
        }
    }

    /// Crisp tighter shadow preset (1024px, 3x3 PCF, strength 0.85).
    pub fn crisp() -> Self {
        Self {
            enabled: true,
            pcf_radius: 1,
            strength: 0.85,
            ..Self::default()
        }
    }

    /// Returns `true` when shadows are enabled and have non-zero strength.
    #[inline]
    pub fn is_active(&self) -> bool {
        self.enabled && self.strength.is_finite() && self.strength > 0.0
    }

    /// Validates all shadow map parameters against safe domain bounds.
    pub fn validate(&self) -> Result<(), Scene3DError> {
        if !(MIN_SHADOW_MAP_RESOLUTION..=MAX_SHADOW_MAP_RESOLUTION).contains(&self.resolution) {
            return Err(Scene3DError::InvalidConfig(format!(
                "shadow_map.resolution ({}) must be within {MIN_SHADOW_MAP_RESOLUTION}..={MAX_SHADOW_MAP_RESOLUTION}",
                self.resolution
            )));
        }
        if self.pcf_radius > MAX_PCF_RADIUS {
            return Err(Scene3DError::InvalidConfig(format!(
                "shadow_map.pcf_radius ({}) must be within 0..={MAX_PCF_RADIUS}",
                self.pcf_radius
            )));
        }
        if !self.strength.is_finite() || !(0.0..=1.0).contains(&self.strength) {
            return Err(Scene3DError::InvalidConfig(format!(
                "shadow_map.strength ({}) must be finite and within [0.0, 1.0]",
                self.strength
            )));
        }
        if !self.depth_bias.is_finite() || !(0.0..=0.1).contains(&self.depth_bias) {
            return Err(Scene3DError::InvalidConfig(format!(
                "shadow_map.depth_bias ({}) must be finite and within [0.0, 0.1]",
                self.depth_bias
            )));
        }
        if !self.slope_bias.is_finite() || !(0.0..=0.1).contains(&self.slope_bias) {
            return Err(Scene3DError::InvalidConfig(format!(
                "shadow_map.slope_bias ({}) must be finite and within [0.0, 0.1]",
                self.slope_bias
            )));
        }
        if !self.normal_bias.is_finite() || !(0.0..=0.2).contains(&self.normal_bias) {
            return Err(Scene3DError::InvalidConfig(format!(
                "shadow_map.normal_bias ({}) must be finite and within [0.0, 0.2]",
                self.normal_bias
            )));
        }
        Ok(())
    }
}

/// Borrowed object entry passed into the shadow map builder.
pub(crate) struct ShadowObjectInput<'a> {
    pub mesh: &'a Mesh3D,
    pub transform: Transform3D,
    pub use_mesh_materials: bool,
    pub fallback_double_sided: bool,
    pub fallback_alpha_mode: AlphaMode3D,
    pub fallback_alpha: f32,
    pub cast_shadows: bool,
    pub receive_shadows: bool,
}

/// Rasterized orthographic depth shadow map for the primary directional light.
pub struct PreparedShadowMap {
    resolution: usize,
    depths: Vec<f32>,
    light_view_proj: Mat4,
    light_dir: Vec3,
    texel_world: f32,
    depth_span: f32,
    config: ShadowMapConfig,
}

#[derive(Clone, Copy)]
struct ShadowVertex {
    sx: f32,
    sy: f32,
    sz: f32,
    uv: Vec2,
}

impl PreparedShadowMap {
    /// Builds and rasterizes a primary directional light shadow map fitting all visible
    /// shadow-casting and shadow-receiving objects. Returns `None` safely for disabled configs,
    /// empty/degenerate scenes, non-finite bounds, or zero-length light directions.
    pub(crate) fn build(
        objects: &[ShadowObjectInput<'_>],
        light_ray_dir: Vec3,
        config: ShadowMapConfig,
    ) -> Option<Self> {
        if !config.is_active() || config.validate().is_err() || objects.is_empty() {
            return None;
        }
        let ray_dir = light_ray_dir.normalize()?;
        if !ray_dir.is_finite() {
            return None;
        }
        // Unit vector pointing FROM the scene TOWARD the directional light source.
        let light_dir = -ray_dir;

        let mut world_min = Vec3::new(f32::INFINITY, f32::INFINITY, f32::INFINITY);
        let mut world_max = Vec3::new(f32::NEG_INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY);
        let mut has_any_caster = false;
        let mut has_any_receiver = false;

        let mut model_mats: Vec<Option<Mat4>> = Vec::with_capacity(objects.len());
        for obj in objects {
            if !obj.cast_shadows && !obj.receive_shadows {
                model_mats.push(None);
                continue;
            }
            let model_mat = obj.transform.to_matrix();
            if model_mat.cols.iter().flatten().any(|v| !v.is_finite()) {
                model_mats.push(None);
                continue;
            }
            let Some((lmin, lmax)) = obj.mesh.bounds() else {
                model_mats.push(None);
                continue;
            };
            let corners = [
                Vec3::new(lmin.x, lmin.y, lmin.z),
                Vec3::new(lmax.x, lmin.y, lmin.z),
                Vec3::new(lmin.x, lmax.y, lmin.z),
                Vec3::new(lmax.x, lmax.y, lmin.z),
                Vec3::new(lmin.x, lmin.y, lmax.z),
                Vec3::new(lmax.x, lmin.y, lmax.z),
                Vec3::new(lmin.x, lmax.y, lmax.z),
                Vec3::new(lmax.x, lmax.y, lmax.z),
            ];
            let mut obj_valid = true;
            let mut obj_min = Vec3::new(f32::INFINITY, f32::INFINITY, f32::INFINITY);
            let mut obj_max = Vec3::new(f32::NEG_INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY);
            for corner in corners {
                let wp = model_mat.transform_point(corner);
                if !wp.is_finite() {
                    obj_valid = false;
                    break;
                }
                obj_min = obj_min.min(wp);
                obj_max = obj_max.max(wp);
            }
            if !obj_valid {
                model_mats.push(None);
                continue;
            }
            world_min = world_min.min(obj_min);
            world_max = world_max.max(obj_max);
            has_any_caster |= obj.cast_shadows;
            has_any_receiver |= obj.receive_shadows;
            model_mats.push(Some(model_mat));
        }

        if !has_any_caster || !has_any_receiver || !world_min.is_finite() || !world_max.is_finite()
        {
            return None;
        }

        let center = Vec3::new(
            ((f64::from(world_min.x) + f64::from(world_max.x)) * 0.5) as f32,
            ((f64::from(world_min.y) + f64::from(world_max.y)) * 0.5) as f32,
            ((f64::from(world_min.z) + f64::from(world_max.z)) * 0.5) as f32,
        );
        let dx = f64::from(world_max.x) - f64::from(world_min.x);
        let dy = f64::from(world_max.y) - f64::from(world_min.y);
        let dz = f64::from(world_max.z) - f64::from(world_min.z);
        let diag = (dx * dx + dy * dy + dz * dz).sqrt();
        if !center.is_finite() || !diag.is_finite() || diag <= 1e-5 {
            return None;
        }
        // Guard against extreme coordinate ranges that would destroy f32 ortho precision.
        if diag > 1e6 {
            return None;
        }
        let radius = (diag * 0.5) as f32;
        let back_dist = (radius * 2.5 + 2.0).max(4.0);
        let eye = center + light_dir * back_dist;
        if !eye.is_finite() {
            return None;
        }
        let up = if ray_dir.y.abs() > 0.95 {
            Vec3::UNIT_Z
        } else {
            Vec3::UNIT_Y
        };
        let light_view = Mat4::look_at_rh_with_roll(eye, center, up, 0.0);
        if light_view.cols.iter().flatten().any(|v| !v.is_finite()) {
            return None;
        }

        // Fit tight orthographic bounds to all 8 world AABB corners in light view space.
        let aabb_corners = [
            Vec3::new(world_min.x, world_min.y, world_min.z),
            Vec3::new(world_max.x, world_min.y, world_min.z),
            Vec3::new(world_min.x, world_max.y, world_min.z),
            Vec3::new(world_max.x, world_max.y, world_min.z),
            Vec3::new(world_min.x, world_min.y, world_max.z),
            Vec3::new(world_max.x, world_min.y, world_max.z),
            Vec3::new(world_min.x, world_max.y, world_max.z),
            Vec3::new(world_max.x, world_max.y, world_max.z),
        ];
        let mut lmin = Vec3::new(f32::INFINITY, f32::INFINITY, f32::INFINITY);
        let mut lmax = Vec3::new(f32::NEG_INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY);
        for c in aabb_corners {
            let lv = light_view.transform_point(c);
            if !lv.is_finite() {
                return None;
            }
            lmin = lmin.min(lv);
            lmax = lmax.max(lv);
        }

        let xy_span = (lmax.x - lmin.x).max(lmax.y - lmin.y).max(0.2);
        let xy_pad = (xy_span * 0.06).max(0.1);
        let left = lmin.x - xy_pad;
        let right = lmax.x + xy_pad;
        let bottom = lmin.y - xy_pad;
        let top = lmax.y + xy_pad;

        let depth_pad = (radius * 0.15).max(0.5);
        // Right-handed view space: visible points lie along -Z, so -lmax.z is closest.
        let near = (-lmax.z - depth_pad).max(0.05);
        let far = (-lmin.z + depth_pad).max(near + 0.5);
        let width_world = right - left;
        let height_world = top - bottom;
        let depth_span = far - near;
        if !width_world.is_finite()
            || !height_world.is_finite()
            || !depth_span.is_finite()
            || width_world <= 1e-4
            || height_world <= 1e-4
            || depth_span <= 1e-4
        {
            return None;
        }

        let ortho = orthographic_rh(left, right, bottom, top, near, far);
        let light_view_proj = ortho.mul_mat4(light_view);
        if light_view_proj
            .cols
            .iter()
            .flatten()
            .any(|v| !v.is_finite())
        {
            return None;
        }

        let resolution = config.resolution as usize;
        let texel_count = resolution.checked_mul(resolution)?;
        let mut depths = vec![1.0_f32; texel_count];
        let res_f = resolution as f32;
        let texel_world = width_world.max(height_world) / res_f;

        let mut verts: Vec<ShadowVertex> = Vec::new();
        for (obj, model_opt) in objects.iter().zip(model_mats.iter()) {
            if !obj.cast_shadows {
                continue;
            }
            let Some(model_mat) = *model_opt else {
                continue;
            };
            let light_mvp = light_view_proj.mul_mat4(model_mat);
            if light_mvp.cols.iter().flatten().any(|v| !v.is_finite()) {
                continue;
            }
            verts.clear();
            verts.reserve(obj.mesh.vertices.len());
            for v in &obj.mesh.vertices {
                if !v.position.is_finite() || !v.uv.is_finite() {
                    verts.push(ShadowVertex {
                        sx: f32::NAN,
                        sy: f32::NAN,
                        sz: f32::NAN,
                        uv: Vec2::ZERO,
                    });
                    continue;
                }
                let clip = light_mvp.mul_vec4(Vec4::from_vec3(v.position, 1.0));
                if !clip.x.is_finite()
                    || !clip.y.is_finite()
                    || !clip.z.is_finite()
                    || !clip.w.is_finite()
                    || clip.w.abs() <= 1e-8
                {
                    verts.push(ShadowVertex {
                        sx: f32::NAN,
                        sy: f32::NAN,
                        sz: f32::NAN,
                        uv: Vec2::ZERO,
                    });
                    continue;
                }
                let inv_w = 1.0 / clip.w;
                let ndc_x = clip.x * inv_w;
                let ndc_y = clip.y * inv_w;
                let ndc_z = clip.z * inv_w;
                verts.push(ShadowVertex {
                    sx: (ndc_x * 0.5 + 0.5) * res_f,
                    sy: (0.5 - ndc_y * 0.5) * res_f,
                    sz: ndc_z,
                    uv: v.uv,
                });
            }

            let tris = obj.mesh.indices.as_chunks::<3>().0;
            for (tri_idx, tri) in tris.iter().enumerate() {
                let v0 = verts[tri[0] as usize];
                let v1 = verts[tri[1] as usize];
                let v2 = verts[tri[2] as usize];
                if !v0.sx.is_finite()
                    || !v0.sy.is_finite()
                    || !v0.sz.is_finite()
                    || !v1.sx.is_finite()
                    || !v1.sy.is_finite()
                    || !v1.sz.is_finite()
                    || !v2.sx.is_finite()
                    || !v2.sy.is_finite()
                    || !v2.sz.is_finite()
                {
                    continue;
                }

                let (alpha_mode, base_alpha, base_tex, double_sided) = if obj.use_mesh_materials {
                    let mat_opt = obj
                        .mesh
                        .triangle_materials
                        .get(tri_idx)
                        .copied()
                        .flatten()
                        .and_then(|idx| obj.mesh.materials.get(idx as usize));
                    match mat_opt {
                        Some(m) => (
                            m.alpha_mode,
                            m.base_color.a,
                            m.base_color_texture
                                .and_then(|ti| obj.mesh.textures.get(ti as usize)),
                            m.double_sided,
                        ),
                        None => (
                            obj.fallback_alpha_mode,
                            obj.fallback_alpha,
                            None,
                            obj.fallback_double_sided,
                        ),
                    }
                } else {
                    (
                        obj.fallback_alpha_mode,
                        obj.fallback_alpha,
                        None,
                        obj.fallback_double_sided,
                    )
                };

                // Translucent glass/blend surfaces do not cast opaque shadows.
                if matches!(alpha_mode, AlphaMode3D::Blend) {
                    continue;
                }
                let mask_cutoff = match alpha_mode {
                    AlphaMode3D::Mask(c) if c.is_finite() => Some(c.clamp(0.0, 1.0)),
                    AlphaMode3D::Opaque => None,
                    _ => continue,
                };
                if mask_cutoff.is_some() && !base_alpha.is_finite() {
                    continue;
                }
                let _ = double_sided;

                rasterize_shadow_triangle(
                    v0,
                    v1,
                    v2,
                    mask_cutoff,
                    base_alpha,
                    base_tex,
                    resolution,
                    &mut depths,
                );
            }
        }

        Some(Self {
            resolution,
            depths,
            light_view_proj,
            light_dir,
            texel_world,
            depth_span,
            config,
        })
    }

    /// Samples primary directional light visibility in `[1.0 - strength, 1.0]` at `world_pos`.
    /// Uses the unperturbed **geometric** `geom_normal` for bias calculation so normal mapping
    /// never triggers self-shadow acne.
    #[inline]
    pub(crate) fn sample_visibility(&self, world_pos: Vec3, geom_normal: Vec3) -> f32 {
        if !world_pos.is_finite() || !geom_normal.is_finite() {
            return 1.0;
        }
        let n = geom_normal.normalize_or(self.light_dir);
        let ndotl = n.dot(self.light_dir).clamp(0.0, 1.0);
        // Scale world-normal offset proportionally to texel world size, capped at 2.5 texels
        // to avoid detaching shadows from grounded contacts (peter-panning).
        let normal_offset =
            (self.config.normal_bias * self.texel_world * 100.0).clamp(0.0, self.texel_world * 2.5);
        let biased_pos = world_pos + n * normal_offset;

        let clip = self
            .light_view_proj
            .mul_vec4(Vec4::from_vec3(biased_pos, 1.0));
        if !clip.x.is_finite()
            || !clip.y.is_finite()
            || !clip.z.is_finite()
            || !clip.w.is_finite()
            || clip.w.abs() <= 1e-8
        {
            return 1.0;
        }
        let inv_w = 1.0 / clip.w;
        let ndc_x = clip.x * inv_w;
        let ndc_y = clip.y * inv_w;
        let ref_z = clip.z * inv_w;

        let u = ndc_x * 0.5 + 0.5;
        let v = 0.5 - ndc_y * 0.5;
        if !(0.0..=1.0).contains(&u) || !(0.0..=1.0).contains(&v) || !(0.0..=1.0).contains(&ref_z) {
            return 1.0;
        }

        let slope = ((1.0 - ndotl * ndotl).max(0.0).sqrt() / ndotl.max(0.05)).min(4.0);
        let slope_scale = (self.texel_world / self.depth_span.max(0.1)).max(0.05);
        let bias = self.config.depth_bias + self.config.slope_bias * slope * slope_scale;
        let compare_z = ref_z - bias;

        let res_f = self.resolution as f32;
        let px = u * res_f - 0.5;
        let py = v * res_f - 0.5;
        let radius = self.config.pcf_radius as i32;

        let lit_fraction = if radius <= 0 {
            let tx = (u * res_f).floor() as i32;
            let ty = (v * res_f).floor() as i32;
            self.compare_texel(tx, ty, compare_z)
        } else {
            let mut sum = 0.0_f32;
            let mut count = 0_u32;
            for dy in -radius..=radius {
                let sy = py + dy as f32;
                for dx in -radius..=radius {
                    let sx = px + dx as f32;
                    sum += self.compare_bilinear(sx, sy, compare_z);
                    count += 1;
                }
            }
            if count > 0 {
                sum / count as f32
            } else {
                1.0
            }
        };

        (1.0 - (1.0 - lit_fraction) * self.config.strength).clamp(0.0, 1.0)
    }

    #[inline]
    fn compare_texel(&self, tx: i32, ty: i32, compare_z: f32) -> f32 {
        let max_i = (self.resolution - 1) as i32;
        if tx < 0 || ty < 0 || tx > max_i || ty > max_i {
            return 1.0;
        }
        let d = self.depths[(ty as usize) * self.resolution + (tx as usize)];
        if compare_z <= d {
            1.0
        } else {
            0.0
        }
    }

    #[inline]
    fn compare_bilinear(&self, px: f32, py: f32, compare_z: f32) -> f32 {
        let x0 = px.floor() as i32;
        let y0 = py.floor() as i32;
        let fx = (px - x0 as f32).clamp(0.0, 1.0);
        let fy = (py - y0 as f32).clamp(0.0, 1.0);
        let s00 = self.compare_texel(x0, y0, compare_z);
        let s10 = self.compare_texel(x0 + 1, y0, compare_z);
        let s01 = self.compare_texel(x0, y0 + 1, compare_z);
        let s11 = self.compare_texel(x0 + 1, y0 + 1, compare_z);
        let top = s00 + (s10 - s00) * fx;
        let bot = s01 + (s11 - s01) * fx;
        top + (bot - top) * fy
    }
}

/// Right-handed orthographic projection mapping `[left, right] x [bottom, top] x [-near, -far]`
/// to NDC `[-1, 1] x [-1, 1] x [0, 1]`.
fn orthographic_rh(left: f32, right: f32, bottom: f32, top: f32, near: f32, far: f32) -> Mat4 {
    let inv_w = 1.0 / (right - left);
    let inv_h = 1.0 / (top - bottom);
    let inv_d = 1.0 / (far - near);
    Mat4::from_cols([
        [2.0 * inv_w, 0.0, 0.0, 0.0],
        [0.0, 2.0 * inv_h, 0.0, 0.0],
        [0.0, 0.0, -inv_d, 0.0],
        [
            -(right + left) * inv_w,
            -(top + bottom) * inv_h,
            -near * inv_d,
            1.0,
        ],
    ])
}

#[inline]
fn edge_fn(ax: f32, ay: f32, bx: f32, by: f32, px: f32, py: f32) -> f32 {
    (px - ax) * (by - ay) - (py - ay) * (bx - ax)
}

#[allow(clippy::too_many_arguments)]
fn rasterize_shadow_triangle(
    v0: ShadowVertex,
    v1: ShadowVertex,
    v2: ShadowVertex,
    mask_cutoff: Option<f32>,
    base_alpha: f32,
    base_tex: Option<&MeshTexture3D>,
    resolution: usize,
    depths: &mut [f32],
) {
    let area = edge_fn(v0.sx, v0.sy, v1.sx, v1.sy, v2.sx, v2.sy);
    if !area.is_finite() || area.abs() < 1e-5 {
        return;
    }
    let min_z = v0.sz.min(v1.sz).min(v2.sz);
    let max_z = v0.sz.max(v1.sz).max(v2.sz);
    if max_z < 0.0 || min_z > 1.0 {
        return;
    }

    let (a, b, c, inv_area) = if area > 0.0 {
        (v0, v1, v2, 1.0 / area)
    } else {
        (v0, v2, v1, -1.0 / area)
    };

    let max_coord = (resolution - 1) as f32;
    let min_x = a.sx.min(b.sx).min(c.sx).floor().max(0.0) as i32;
    let max_x = a.sx.max(b.sx).max(c.sx).ceil().min(max_coord) as i32;
    let min_y = a.sy.min(b.sy).min(c.sy).floor().max(0.0) as i32;
    let max_y = a.sy.max(b.sy).max(c.sy).ceil().min(max_coord) as i32;
    if min_x > max_x || min_y > max_y {
        return;
    }

    let dw0_dx = c.sy - b.sy;
    let dw0_dy = b.sx - c.sx;
    let dw1_dx = a.sy - c.sy;
    let dw1_dy = c.sx - a.sx;
    let dw2_dx = b.sy - a.sy;
    let dw2_dy = a.sx - b.sx;

    let max_off_i = max_x - min_x;
    let max_off_f = max_off_i as f32;
    let start_x = min_x as f32 + 0.5;
    let start_y = min_y as f32 + 0.5;
    let mut w0_row = edge_fn(b.sx, b.sy, c.sx, c.sy, start_x, start_y);
    let mut w1_row = edge_fn(c.sx, c.sy, a.sx, a.sy, start_x, start_y);
    let mut w2_row = edge_fn(a.sx, a.sy, b.sx, b.sy, start_x, start_y);

    for py in min_y..=max_y {
        let mut lo = 0.0_f32;
        let mut hi = max_off_f;
        let mut row_empty = false;
        for (w_val, dw) in [(w0_row, dw0_dx), (w1_row, dw1_dx), (w2_row, dw2_dx)] {
            if dw > 1e-12 {
                let t = (-1e-5 - w_val) / dw;
                if t > lo {
                    lo = t;
                }
            } else if dw < -1e-12 {
                let t = (-1e-5 - w_val) / dw;
                if t < hi {
                    hi = t;
                }
            } else if w_val < -1e-5 {
                row_empty = true;
                break;
            }
        }
        if !row_empty && lo <= hi {
            let off_start = (lo.floor() as i32).max(0);
            let off_end = (hi.ceil() as i32).min(max_off_i);
            if off_start <= off_end {
                let row_offset = (py as usize) * resolution;
                let off_f = off_start as f32;
                let mut w0 = w0_row + dw0_dx * off_f;
                let mut w1 = w1_row + dw1_dx * off_f;
                let mut w2 = w2_row + dw2_dx * off_f;

                for off in off_start..=off_end {
                    if w0 >= -1e-5 && w1 >= -1e-5 && w2 >= -1e-5 {
                        let l0 = w0 * inv_area;
                        let l1 = w1 * inv_area;
                        let l2 = w2 * inv_area;
                        let depth = l0 * a.sz + l1 * b.sz + l2 * c.sz;
                        if (0.0..=1.0).contains(&depth) {
                            let idx = row_offset + (min_x + off) as usize;
                            if depth < depths[idx] {
                                let opaque = match mask_cutoff {
                                    None => true,
                                    Some(cutoff) => {
                                        let mut alpha = base_alpha.clamp(0.0, 1.0);
                                        if let Some(tex) = base_tex {
                                            let uv = Vec2::new(
                                                a.uv.x * l0 + b.uv.x * l1 + c.uv.x * l2,
                                                a.uv.y * l0 + b.uv.y * l1 + c.uv.y * l2,
                                            );
                                            alpha *= tex.sample_bilinear(uv).a.clamp(0.0, 1.0);
                                        }
                                        alpha >= cutoff
                                    }
                                };
                                if opaque {
                                    depths[idx] = depth;
                                }
                            }
                        }
                    }
                    w0 += dw0_dx;
                    w1 += dw1_dx;
                    w2 += dw2_dx;
                }
            }
        }
        w0_row += dw0_dy;
        w1_row += dw1_dy;
        w2_row += dw2_dy;
    }
}
