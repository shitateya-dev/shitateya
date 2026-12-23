use std::thread;

use serde::{Deserialize, Serialize};

use crate::features::scene3d::domain::animation::{
    evaluate_camera_at_time, evaluate_transform_at_time, Camera3D, Transform3D,
};
use crate::features::scene3d::domain::dof::{apply_depth_of_field_rgba, DepthOfFieldConfig};
use crate::features::scene3d::domain::math::{
    fast_pow_unit, float_to_u8, linear_to_srgb_fast, transform_normal, ColorRgba, Vec2, Vec3, Vec4,
};
use crate::features::scene3d::domain::mesh::{AlphaMode3D, Mesh3D, MeshTexture3D};
use crate::features::scene3d::domain::scene::{
    validate_camera, AlphaMode, BackgroundMode, LightingRig, Material3D, RenderSettings, Scene3D,
    Scene3DError,
};
use crate::features::scene3d::domain::shadow_map::{
    PreparedShadowMap, ShadowMapConfig, ShadowObjectInput,
};
use crate::features::scene3d::domain::studio_lighting::{
    evaluate_studio_rim_and_fill, sample_studio_environment, sample_studio_environment_irradiance,
    ObjectShadowFootprint, PreparedGroundShadow, StudioEnvPreset,
};

/// Number of output pixel rows per L2-cache-resident rasterization strip.
/// At `ss=2` and 1080px width (`rw=2160`), 32 output rows = 64 supersampled rows:
/// depth + tri_id buffers total ~1.1 MB, staying completely L2-cache resident.
const STRIP_OUT_ROWS: u32 = 32;
/// Maximum threads used for internal single-frame row-band parallelism.
const MAX_INTERNAL_PARALLEL_THREADS: usize = 8;
/// Sentinel value in `tri_id_buf` indicating uncovered background subpixel.
const EMPTY_TRI_ID: u32 = u32::MAX;

/// Reusable per-worker scratch buffers for zero-allocation multi-frame 3D software rasterization.
#[derive(Default)]
pub struct RasterScratch {
    color_buf: Vec<[f32; 4]>,
    depth_buf: Vec<f32>,
    tri_id_buf: Vec<u32>,
    transformed_verts: Vec<ClipVertex>,
    out_depth_buf: Vec<f32>,
}

/// Zero-copy single-mesh render request used by bridge/export callers that already own a cached
/// `&Mesh3D` and want to render directly into a reusable RGBA8 frame buffer without cloning.
pub struct SingleMeshRenderParams<'a> {
    pub mesh: &'a Mesh3D,
    pub transform: Transform3D,
    pub material: Material3D,
    pub use_mesh_materials: bool,
    pub camera: &'a Camera3D,
    pub lighting: &'a LightingRig,
    pub dof: DepthOfFieldConfig,
    pub settings: RenderSettings,
    /// When `true`, assumes `mesh.validate()` was already verified when loaded into cache.
    pub mesh_already_validated: bool,
    /// When `true`, enables internal row-band multithreading for large single frames.
    /// Set to `false` when callers already parallelize across frames.
    pub allow_internal_parallel: bool,
}

/// Pure RGBA8 image buffer owned by the 3D domain layer (no external image-crate dependency).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RgbaImageBuffer {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
    pub alpha_mode: AlphaMode,
}

impl RgbaImageBuffer {
    pub fn new_transparent(width: u32, height: u32, alpha_mode: AlphaMode) -> Self {
        let byte_len = (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
            .expect("image dimensions overflow RGBA buffer size");
        Self {
            width,
            height,
            pixels: vec![0; byte_len],
            alpha_mode,
        }
    }

    pub fn from_raw_rgba(
        width: u32,
        height: u32,
        pixels: Vec<u8>,
        alpha_mode: AlphaMode,
    ) -> Result<Self, Scene3DError> {
        let expected = (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or_else(|| {
                Scene3DError::InvalidConfig("image dimensions overflow buffer size".to_string())
            })?;
        if width == 0 || height == 0 || pixels.len() != expected {
            return Err(Scene3DError::InvalidConfig(format!(
                "RGBA buffer length ({}) does not match {}x{}x4 ({expected})",
                pixels.len(),
                width,
                height
            )));
        }
        Ok(Self {
            width,
            height,
            pixels,
            alpha_mode,
        })
    }

    pub fn pixel(&self, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        [
            self.pixels[idx],
            self.pixels[idx + 1],
            self.pixels[idx + 2],
            self.pixels[idx + 3],
        ]
    }

    /// Counts pixels whose alpha channel exceeds `alpha_threshold`.
    pub fn opaque_pixel_count(&self, alpha_threshold: u8) -> usize {
        self.pixels
            .as_chunks::<4>()
            .0
            .iter()
            .filter(|px| px[3] > alpha_threshold)
            .count()
    }

    /// Computes alpha-weighted `(cx, cy)` screen-space centroid of visible pixels.
    pub fn alpha_centroid(&self) -> Option<(f32, f32)> {
        let mut sum_x = 0.0_f64;
        let mut sum_y = 0.0_f64;
        let mut sum_w = 0.0_f64;

        for y in 0..self.height {
            for x in 0..self.width {
                let px = self.pixel(x, y);
                if px[3] > 0 {
                    let w = f64::from(px[3]) / 255.0;
                    sum_x += (f64::from(x) + 0.5) * w;
                    sum_y += (f64::from(y) + 0.5) * w;
                    sum_w += w;
                }
            }
        }
        if sum_w <= 1e-6 {
            None
        } else {
            Some(((sum_x / sum_w) as f32, (sum_y / sum_w) as f32))
        }
    }

    /// Computes mean Rec.709 sRGB luminance `[0.0, 255.0]` over pixels with alpha > `alpha_threshold`.
    pub fn mean_luminance_of_opaque(&self, alpha_threshold: u8) -> f32 {
        let straight = self.to_straight_rgba();
        let mut sum = 0.0_f64;
        let mut count = 0_usize;
        for px in straight.pixels.as_chunks::<4>().0 {
            if px[3] > alpha_threshold {
                let luma = 0.2126 * f64::from(px[0])
                    + 0.7152 * f64::from(px[1])
                    + 0.0722 * f64::from(px[2]);
                sum += luma;
                count += 1;
            }
        }
        if count == 0 {
            0.0
        } else {
            (sum / count as f64) as f32
        }
    }

    /// Returns a straight-alpha RGBA8 copy suitable for PNG encoding and standard inspection.
    pub fn to_straight_rgba(&self) -> Self {
        if self.alpha_mode == AlphaMode::Straight {
            return self.clone();
        }
        let mut out = vec![0_u8; self.pixels.len()];
        for (src, dst) in self
            .pixels
            .as_chunks::<4>()
            .0
            .iter()
            .zip(out.as_chunks_mut::<4>().0.iter_mut())
        {
            let a = f32::from(src[3]) / 255.0;
            if a > 1e-5 {
                let inv_a = 1.0 / (255.0 * a);
                dst[0] = float_to_u8(f32::from(src[0]) * inv_a);
                dst[1] = float_to_u8(f32::from(src[1]) * inv_a);
                dst[2] = float_to_u8(f32::from(src[2]) * inv_a);
                dst[3] = src[3];
            } else {
                dst.copy_from_slice(&[0, 0, 0, 0]);
            }
        }
        Self {
            width: self.width,
            height: self.height,
            pixels: out,
            alpha_mode: AlphaMode::Straight,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct ClipVertex {
    clip: Vec4,
    world_pos: Vec3,
    world_normal: Vec3,
    world_tangent: [f32; 4],
    uv: Vec2,
    color: ColorRgba,
}

impl ClipVertex {
    #[inline]
    fn lerp(self, other: Self, t: f64) -> Self {
        let omt = 1.0 - t;
        let t32 = t as f32;
        let lerp_f64 = |a: f32, b: f32| -> f32 { (f64::from(a) * omt + f64::from(b) * t) as f32 };
        Self {
            clip: Vec4::new(
                lerp_f64(self.clip.x, other.clip.x),
                lerp_f64(self.clip.y, other.clip.y),
                lerp_f64(self.clip.z, other.clip.z),
                lerp_f64(self.clip.w, other.clip.w),
            ),
            world_pos: Vec3::new(
                lerp_f64(self.world_pos.x, other.world_pos.x),
                lerp_f64(self.world_pos.y, other.world_pos.y),
                lerp_f64(self.world_pos.z, other.world_pos.z),
            ),
            world_normal: self.world_normal.lerp(other.world_normal, t32),
            world_tangent: [
                lerp_f64(self.world_tangent[0], other.world_tangent[0]),
                lerp_f64(self.world_tangent[1], other.world_tangent[1]),
                lerp_f64(self.world_tangent[2], other.world_tangent[2]),
                self.world_tangent[3],
            ],
            uv: Vec2::new(
                self.uv.x + (other.uv.x - self.uv.x) * t32,
                self.uv.y + (other.uv.y - self.uv.y) * t32,
            ),
            color: self.color.lerp(other.color, t32),
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct ScreenVertex {
    sx: f32,
    sy: f32,
    sz: f32,
    inv_w: f32,
    world_pos_over_w: Vec3,
    world_normal_over_w: Vec3,
    world_tangent_over_w: [f32; 4],
    uv_over_w: Vec2,
    color_over_w: [f32; 4],
}

#[derive(Debug, Clone, Copy)]
struct ResolvedTriangleMaterial<'a> {
    material: Material3D,
    alpha_mode: AlphaMode3D,
    emissive_linear: Vec3,
    base_color_texture: Option<&'a MeshTexture3D>,
    emissive_texture: Option<&'a MeshTexture3D>,
    normal_texture: Option<&'a MeshTexture3D>,
    normal_scale: f32,
    apply_vertex_color: bool,
    receive_shadows: bool,
}

#[derive(Debug, Clone, Copy)]
struct PreparedDirectionalLight {
    light_dir: Vec3,
    radiance: Vec3,
}

#[derive(Debug, Clone, Copy)]
struct PreparedPointLight {
    position: Vec3,
    inv_range_sq_4: f32,
    radiance_base: Vec3,
}

struct PreparedLighting {
    ambient_linear: Vec3,
    directional: Vec<PreparedDirectionalLight>,
    point: Vec<PreparedPointLight>,
    environment_preset: StudioEnvPreset,
    environment_intensity: f32,
    effective_rim_intensity: f32,
    has_studio_ibl: bool,
}

impl PreparedLighting {
    fn from_rig(lighting: &LightingRig) -> Self {
        let amb_int = if lighting.ambient.intensity.is_finite() && lighting.ambient.intensity > 0.0
        {
            lighting.ambient.intensity
        } else {
            0.0
        };
        let ambient_linear = lighting.ambient.color.to_linear() * amb_int;
        let directional = lighting
            .directional_lights
            .iter()
            .filter(|l| {
                l.enabled && l.intensity.is_finite() && l.intensity > 0.0 && l.direction.is_finite()
            })
            .map(|l| PreparedDirectionalLight {
                light_dir: (-l.direction).normalize_or(Vec3::UNIT_Z),
                radiance: l.color.to_linear() * l.intensity,
            })
            .collect();
        let point = lighting
            .point_lights
            .iter()
            .filter(|l| {
                l.enabled
                    && l.intensity.is_finite()
                    && l.intensity > 0.0
                    && l.range.is_finite()
                    && l.range > 0.0
                    && l.position.is_finite()
            })
            .map(|l| {
                let r = l.range.max(0.01);
                PreparedPointLight {
                    position: l.position,
                    inv_range_sq_4: 4.0 / (r * r),
                    radiance_base: l.color.to_linear() * l.intensity,
                }
            })
            .collect();
        let environment_preset = lighting.environment_preset;
        let environment_intensity = if lighting.environment_intensity.is_finite() {
            lighting.environment_intensity.clamp(0.0, 2.0)
        } else {
            0.0
        };
        let effective_rim_intensity =
            if lighting.rim_light_intensity.is_finite() && lighting.rim_light_intensity > 0.0 {
                lighting.rim_light_intensity.clamp(0.0, 2.0)
            } else {
                environment_preset.default_rim_intensity()
            };
        let has_studio_ibl = (environment_preset != StudioEnvPreset::None
            && environment_intensity > 0.0)
            || effective_rim_intensity > 0.0;
        Self {
            ambient_linear,
            directional,
            point,
            environment_preset,
            environment_intensity,
            effective_rim_intensity,
            has_studio_ibl,
        }
    }
}

struct PreparedTriangle<'a> {
    a: ScreenVertex,
    b: ScreenVertex,
    c: ScreenVertex,
    inv_area: f32,
    is_backface: bool,
    min_x: i32,
    max_x: i32,
    min_y: i32,
    max_y: i32,
    dw0_dx: f32,
    dw0_dy: f32,
    dw1_dx: f32,
    dw1_dy: f32,
    dw2_dx: f32,
    dw2_dy: f32,
    ddepth_dx_64: f64,
    resolved: ResolvedTriangleMaterial<'a>,
    base_albedo: Vec3,
    base_alpha: f32,
    metallic: f32,
    one_minus_metallic: f32,
    roughness: f32,
    shininess: f32,
    spec_energy: f32,
    spec_cutoff: f32,
    ambient_scale: f32,
    metal_fill_coeff: f32,
    base_f0: Vec3,
    base_ambient_lit: Vec3,
    has_per_pixel_albedo: bool,
    has_any_texture: bool,
    view_depth: f32,
}

struct RenderObjectInput<'a> {
    mesh: &'a Mesh3D,
    transform: Transform3D,
    material: Material3D,
    use_mesh_materials: bool,
    cast_shadows: bool,
    receive_shadows: bool,
}

/// Renders a 3D scene at `time_sec` using a pure-Rust software Z-buffer triangle rasterizer.
///
/// Supports transparent RGBA8 (straight or premultiplied), solid, and vertical gradient
/// backgrounds, Blinn-Phong + metallic/roughness shading, near-plane clipping, two-pass
/// back-to-front translucent glass blending with Fresnel highlights, unattenuated emissive
/// materials, and optional 2x2 supersampled antialiasing (`settings.supersample == 2`).
pub fn render_scene_frame(
    scene: &Scene3D,
    time_sec: f64,
    settings: &RenderSettings,
) -> Result<RgbaImageBuffer, Scene3DError> {
    let mut scratch = RasterScratch::default();
    render_scene_frame_with_scratch(scene, time_sec, settings, &mut scratch, true)
}

/// Renders a 3D scene reusing `scratch` buffers across frames.
pub fn render_scene_frame_with_scratch(
    scene: &Scene3D,
    time_sec: f64,
    settings: &RenderSettings,
    scratch: &mut RasterScratch,
    allow_internal_parallel: bool,
) -> Result<RgbaImageBuffer, Scene3DError> {
    if !time_sec.is_finite() || time_sec < 0.0 {
        return Err(Scene3DError::InvalidConfig(format!(
            "render time_sec ({time_sec}) must be finite and >= 0"
        )));
    }
    scene.validate()?;
    settings.validate()?;

    let camera = evaluate_camera_at_time(&scene.camera, &scene.camera_keyframes, time_sec);
    let mut objects = Vec::with_capacity(scene.objects.len());
    for obj in &scene.objects {
        if !obj.visible {
            continue;
        }
        let transform = evaluate_transform_at_time(&obj.transform, &obj.keyframes, time_sec);
        objects.push(RenderObjectInput {
            mesh: &obj.mesh,
            transform,
            material: obj.material,
            use_mesh_materials: obj.use_mesh_materials,
            cast_shadows: obj.cast_shadows,
            receive_shadows: obj.receive_shadows,
        });
    }

    let expected = (settings.width as usize) * (settings.height as usize) * 4;
    let mut out_pixels = vec![0_u8; expected];
    render_objects_into_rgba(
        &objects,
        &camera,
        &scene.lighting,
        scene.dof,
        Some(scene.shadow_map),
        *settings,
        scratch,
        allow_internal_parallel,
        true,
        &mut out_pixels,
    );
    RgbaImageBuffer::from_raw_rgba(
        settings.width,
        settings.height,
        out_pixels,
        settings.alpha_mode,
    )
}

/// Zero-copy single-mesh render directly into a caller-supplied RGBA8 output slice
/// (`settings.width * settings.height * 4` bytes).
pub fn render_single_mesh_into(
    params: &SingleMeshRenderParams<'_>,
    scratch: &mut RasterScratch,
    out_pixels: &mut [u8],
) -> Result<(), Scene3DError> {
    params.settings.validate()?;
    validate_camera(params.camera)?;
    params.lighting.validate()?;
    params.dof.validate()?;
    params.material.validate()?;
    if !params.transform.is_finite() {
        return Err(Scene3DError::InvalidConfig(
            "object transform contains non-finite values".to_string(),
        ));
    }
    if !params.mesh_already_validated {
        params.mesh.validate()?;
    }

    let expected = (params.settings.width as usize) * (params.settings.height as usize) * 4;
    if out_pixels.len() != expected {
        return Err(Scene3DError::InvalidConfig(format!(
            "RGBA output slice length ({}) does not match {}x{}x4 ({expected})",
            out_pixels.len(),
            params.settings.width,
            params.settings.height
        )));
    }

    let objects = [RenderObjectInput {
        mesh: params.mesh,
        transform: params.transform,
        material: params.material,
        use_mesh_materials: params.use_mesh_materials,
        cast_shadows: false,
        receive_shadows: false,
    }];
    render_objects_into_rgba(
        &objects,
        params.camera,
        params.lighting,
        params.dof,
        None,
        params.settings,
        scratch,
        params.allow_internal_parallel,
        false,
        out_pixels,
    );
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn render_objects_into_rgba(
    objects: &[RenderObjectInput<'_>],
    camera: &Camera3D,
    lighting_rig: &LightingRig,
    dof: DepthOfFieldConfig,
    shadow_map_config: Option<ShadowMapConfig>,
    settings: RenderSettings,
    scratch: &mut RasterScratch,
    allow_internal_parallel: bool,
    out_already_zeroed: bool,
    out_pixels: &mut [u8],
) {
    let ss = u32::from(settings.supersample);
    let rw = settings.width * ss;
    let rh = settings.height * ss;

    let aspect = rw as f32 / rh as f32;
    let view_proj = camera
        .projection_matrix(aspect)
        .mul_mat4(camera.view_matrix());
    let w_min = if camera.near.is_finite() && camera.near > 0.0 {
        (camera.near * 0.5).clamp(1e-7, 1e-5)
    } else {
        1e-5
    };
    let eye_world = camera.position;
    let lighting = PreparedLighting::from_rig(lighting_rig);

    let shadow_map: Option<PreparedShadowMap> = shadow_map_config
        .filter(ShadowMapConfig::is_active)
        .and_then(|cfg| {
            // Match `PreparedLighting::from_rig` so `lighting.directional[0]` is always the caster light.
            let primary_ray = lighting_rig
                .directional_lights
                .iter()
                .find(|l| {
                    l.enabled
                        && l.intensity.is_finite()
                        && l.intensity > 0.0
                        && l.direction.is_finite()
                })
                .map(|l| l.direction)?;
            let shadow_objs: Vec<ShadowObjectInput<'_>> = objects
                .iter()
                .map(|o| {
                    let fb_alpha_mode = if o.material.base_color.a < 0.99 {
                        AlphaMode3D::Blend
                    } else {
                        AlphaMode3D::Opaque
                    };
                    ShadowObjectInput {
                        mesh: o.mesh,
                        transform: o.transform,
                        use_mesh_materials: o.use_mesh_materials,
                        fallback_double_sided: o.material.double_sided,
                        fallback_alpha_mode: fb_alpha_mode,
                        fallback_alpha: o.material.base_color.a,
                        cast_shadows: o.cast_shadows,
                        receive_shadows: o.receive_shadows,
                    }
                })
                .collect();
            PreparedShadowMap::build(&shadow_objs, primary_ray, cfg)
        });

    let mut opaque_tris: Vec<PreparedTriangle<'_>> = Vec::new();
    let mut masked_tris: Vec<PreparedTriangle<'_>> = Vec::new();
    let mut translucent_tris: Vec<PreparedTriangle<'_>> = Vec::new();

    let mut union_min_x = i32::MAX;
    let mut union_min_y = i32::MAX;
    let mut union_max_x = i32::MIN;
    let mut union_max_y = i32::MIN;
    let collect_footprints =
        lighting_rig.ground_shadow_enabled && lighting_rig.ground_shadow_opacity > 0.001;
    let mut shadow_footprints: Vec<ObjectShadowFootprint> = if collect_footprints {
        Vec::with_capacity(objects.len())
    } else {
        Vec::new()
    };

    // Geometry stage: transform unique vertices once per object, stack-clip, cull, and build
    // prepared triangle lists + tight screen-space bounding box.
    for obj in objects {
        let model_mat = obj.transform.to_matrix();
        let mvp = view_proj.mul_mat4(model_mat);
        let normal_mat = model_mat.normal_matrix_3x3();
        let mc0 = Vec3::new(
            model_mat.cols[0][0],
            model_mat.cols[0][1],
            model_mat.cols[0][2],
        );
        let mc1 = Vec3::new(
            model_mat.cols[1][0],
            model_mat.cols[1][1],
            model_mat.cols[1][2],
        );
        let mc2 = Vec3::new(
            model_mat.cols[2][0],
            model_mat.cols[2][1],
            model_mat.cols[2][2],
        );
        // Negative-determinant transforms reverse triangle winding while `normal_matrix_3x3`
        // keeps outward normals correct; swap winding before clipping/culling/shading.
        let flip_winding = mc0.dot(mc1.cross(mc2)) < 0.0;
        let apply_vertex_color = obj.use_mesh_materials && obj.mesh.has_vertex_colors;

        scratch.transformed_verts.clear();
        scratch.transformed_verts.reserve(obj.mesh.vertices.len());
        let mut fp_min = Vec3::new(f32::INFINITY, f32::INFINITY, f32::INFINITY);
        let mut fp_max = Vec3::new(f32::NEG_INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY);
        let has_mesh_tangents = obj.mesh.tangents.len() == obj.mesh.vertices.len();
        for (v_idx, v) in obj.mesh.vertices.iter().enumerate() {
            if !v.position.is_finite()
                || !v.normal.is_finite()
                || !v.uv.is_finite()
                || !v.color.is_finite()
            {
                scratch.transformed_verts.push(ClipVertex {
                    clip: Vec4::new(f32::NAN, f32::NAN, f32::NAN, f32::NAN),
                    world_pos: Vec3::ZERO,
                    world_normal: Vec3::UNIT_Z,
                    world_tangent: [1.0, 0.0, 0.0, 1.0],
                    uv: Vec2::ZERO,
                    color: ColorRgba::WHITE,
                });
                continue;
            }
            let world_pos = model_mat.transform_point(v.position);
            if collect_footprints && world_pos.is_finite() {
                fp_min = fp_min.min(world_pos);
                fp_max = fp_max.max(world_pos);
            }
            let world_normal = transform_normal(&normal_mat, v.normal);
            let world_tangent = if has_mesh_tangents {
                let raw_t = obj.mesh.tangents[v_idx];
                let tx = model_mat.cols[0][0] * raw_t[0]
                    + model_mat.cols[1][0] * raw_t[1]
                    + model_mat.cols[2][0] * raw_t[2];
                let ty = model_mat.cols[0][1] * raw_t[0]
                    + model_mat.cols[1][1] * raw_t[1]
                    + model_mat.cols[2][1] * raw_t[2];
                let tz = model_mat.cols[0][2] * raw_t[0]
                    + model_mat.cols[1][2] * raw_t[1]
                    + model_mat.cols[2][2] * raw_t[2];
                let dir = Vec3::new(tx, ty, tz).normalize_or(Vec3::UNIT_X);
                let mut handedness = if raw_t[3] < 0.0 { -1.0_f32 } else { 1.0_f32 };
                if flip_winding {
                    handedness = -handedness;
                }
                [dir.x, dir.y, dir.z, handedness]
            } else {
                [1.0, 0.0, 0.0, 1.0]
            };
            scratch.transformed_verts.push(ClipVertex {
                clip: mvp.mul_vec4(Vec4::from_vec3(v.position, 1.0)),
                world_pos,
                world_normal,
                world_tangent,
                uv: v.uv,
                color: v.color,
            });
        }
        if collect_footprints && fp_min.is_finite() && fp_max.is_finite() {
            shadow_footprints.push(ObjectShadowFootprint {
                min: fp_min,
                max: fp_max,
            });
        }

        let mut fallback_mat = obj.material;
        if apply_vertex_color {
            fallback_mat.base_color = ColorRgba::WHITE;
        }
        let fallback_alpha_mode = if fallback_mat.base_color.a < 0.99 {
            AlphaMode3D::Blend
        } else {
            AlphaMode3D::Opaque
        };
        let fallback_resolved = ResolvedTriangleMaterial {
            material: fallback_mat,
            alpha_mode: fallback_alpha_mode,
            emissive_linear: fallback_mat.emissive.to_linear(),
            base_color_texture: None,
            emissive_texture: None,
            normal_texture: None,
            normal_scale: 0.0,
            apply_vertex_color,
            receive_shadows: obj.receive_shadows,
        };

        let resolved_mesh_mats: Vec<ResolvedTriangleMaterial<'_>> = if obj.use_mesh_materials {
            obj.mesh
                .materials
                .iter()
                .enumerate()
                .map(|(mat_idx, mesh_mat)| {
                    let ef = mesh_mat.emissive_factor;
                    let san_ef = |v: f32| if v.is_finite() && v > 0.0 { v } else { 0.0 };
                    let ef_s = [san_ef(ef[0]), san_ef(ef[1]), san_ef(ef[2])];
                    let emissive_linear = if ef_s[0] > 0.0 || ef_s[1] > 0.0 || ef_s[2] > 0.0 {
                        Vec3::new(ef_s[0], ef_s[1], ef_s[2])
                    } else {
                        mesh_mat.emissive.to_linear()
                    };
                    let (normal_texture, normal_scale) = match obj.mesh.material_normal_map(mat_idx)
                    {
                        Some(nm) if nm.scale.is_finite() && nm.scale > 0.0 => (
                            obj.mesh.textures.get(nm.texture_index as usize),
                            nm.scale.clamp(0.0, 4.0),
                        ),
                        _ => (None, 0.0),
                    };
                    ResolvedTriangleMaterial {
                        material: Material3D {
                            base_color: mesh_mat.base_color,
                            metallic: mesh_mat.metallic,
                            roughness: mesh_mat.roughness,
                            emissive: mesh_mat.emissive,
                            double_sided: mesh_mat.double_sided,
                        },
                        alpha_mode: mesh_mat.alpha_mode,
                        emissive_linear,
                        base_color_texture: mesh_mat
                            .base_color_texture
                            .and_then(|tex_idx| obj.mesh.textures.get(tex_idx as usize)),
                        emissive_texture: mesh_mat
                            .emissive_texture
                            .and_then(|tex_idx| obj.mesh.textures.get(tex_idx as usize)),
                        normal_texture,
                        normal_scale,
                        apply_vertex_color,
                        receive_shadows: obj.receive_shadows,
                    }
                })
                .collect()
        } else {
            Vec::new()
        };

        let tris = obj.mesh.indices.as_chunks::<3>().0;
        let rw_f = rw as f32;
        let rh_f = rh as f32;

        for (tri_idx, tri) in tris.iter().enumerate() {
            let c0 = scratch.transformed_verts[tri[0] as usize];
            let (c1, c2) = if flip_winding {
                (
                    scratch.transformed_verts[tri[2] as usize],
                    scratch.transformed_verts[tri[1] as usize],
                )
            } else {
                (
                    scratch.transformed_verts[tri[1] as usize],
                    scratch.transformed_verts[tri[2] as usize],
                )
            };

            if !c0.clip.x.is_finite()
                || !c0.clip.y.is_finite()
                || !c0.clip.z.is_finite()
                || !c0.clip.w.is_finite()
                || !c1.clip.x.is_finite()
                || !c1.clip.y.is_finite()
                || !c1.clip.z.is_finite()
                || !c1.clip.w.is_finite()
                || !c2.clip.x.is_finite()
                || !c2.clip.y.is_finite()
                || !c2.clip.z.is_finite()
                || !c2.clip.w.is_finite()
            {
                continue;
            }

            if (c0.clip.z < 0.0 || c0.clip.w < w_min)
                && (c1.clip.z < 0.0 || c1.clip.w < w_min)
                && (c2.clip.z < 0.0 || c2.clip.w < w_min)
            {
                continue;
            }
            // Trivial 6-plane frustum outcode reject before invoking the clipper.
            let outcode = |c: Vec4| -> u8 {
                let mut code = 0_u8;
                if c.z < 0.0 {
                    code |= 1;
                }
                if c.w < w_min {
                    code |= 2;
                }
                if c.z > c.w {
                    code |= 4;
                }
                if c.x < -c.w {
                    code |= 8;
                }
                if c.x > c.w {
                    code |= 16;
                }
                if c.y < -c.w {
                    code |= 32;
                }
                if c.y > c.w {
                    code |= 64;
                }
                code
            };
            let oc0 = outcode(c0.clip);
            let oc1 = outcode(c1.clip);
            let oc2 = outcode(c2.clip);
            if (oc0 & oc1 & oc2) != 0 {
                continue;
            }

            let resolved = if obj.use_mesh_materials {
                obj.mesh
                    .triangle_materials
                    .get(tri_idx)
                    .copied()
                    .flatten()
                    .and_then(|idx| resolved_mesh_mats.get(idx as usize).copied())
                    .unwrap_or(fallback_resolved)
            } else {
                fallback_resolved
            };

            let all_inside = (oc0 | oc1 | oc2) == 0;

            let mut clipped_poly = [c0; 12];
            let poly_len = if all_inside {
                clipped_poly[0] = c0;
                clipped_poly[1] = c1;
                clipped_poly[2] = c2;
                3
            } else {
                clip_triangle_frustum_stack([c0, c1, c2], w_min, &mut clipped_poly)
            };

            if poly_len >= 3 {
                let s0 = project_to_screen(clipped_poly[0], rw_f, rh_f, w_min);
                for k in 1..(poly_len - 1) {
                    let s1 = project_to_screen(clipped_poly[k], rw_f, rh_f, w_min);
                    let s2 = project_to_screen(clipped_poly[k + 1], rw_f, rh_f, w_min);

                    if let Some(prepared) =
                        prepare_triangle([s0, s1, s2], resolved, &lighting, rw, rh)
                    {
                        union_min_x = union_min_x.min(prepared.min_x);
                        union_min_y = union_min_y.min(prepared.min_y);
                        union_max_x = union_max_x.max(prepared.max_x);
                        union_max_y = union_max_y.max(prepared.max_y);
                        match resolved.alpha_mode {
                            AlphaMode3D::Opaque => opaque_tris.push(prepared),
                            AlphaMode3D::Mask(_) => masked_tris.push(prepared),
                            AlphaMode3D::Blend => translucent_tris.push(prepared),
                        }
                    }
                }
            }
        }
    }

    let is_transparent_bg = matches!(settings.background, BackgroundMode::Transparent);
    if is_transparent_bg {
        if !out_already_zeroed {
            out_pixels.fill(0);
        }
        if opaque_tris.is_empty() && masked_tris.is_empty() && translucent_tris.is_empty() {
            return;
        }
    }

    let ground_shadow = if collect_footprints && !shadow_footprints.is_empty() {
        let key_ray_dir = lighting_rig
            .directional_lights
            .iter()
            .find(|l| {
                l.enabled && l.intensity.is_finite() && l.intensity > 0.0 && l.direction.is_finite()
            })
            .map(|l| l.direction)
            .unwrap_or(Vec3::new(-0.35, -0.55, -0.75));
        PreparedGroundShadow::build(
            &shadow_footprints,
            key_ray_dir,
            lighting_rig.ground_shadow_opacity,
            lighting_rig.ground_shadow_softness,
            camera,
            view_proj,
            settings.width,
            settings.height,
        )
    } else {
        None
    };
    let bg_ground_shadow = if is_transparent_bg {
        None
    } else {
        ground_shadow.as_ref()
    };

    if !translucent_tris.is_empty() {
        translucent_tris.sort_by(|a, b| b.view_depth.total_cmp(&a.view_depth));
    }

    let (out_x0, out_x1, out_y0, out_y1) = if is_transparent_bg {
        let ox0 = ((union_min_x.max(0) as u32) / ss).min(settings.width);
        let oy0 = ((union_min_y.max(0) as u32) / ss).min(settings.height);
        let ox1 = (((union_max_x.max(0) as u32) / ss) + 1).min(settings.width);
        let oy1 = (((union_max_y.max(0) as u32) / ss) + 1).min(settings.height);
        if ox0 >= ox1 || oy0 >= oy1 {
            return;
        }
        (ox0, ox1, oy0, oy1)
    } else {
        (0, settings.width, 0, settings.height)
    };

    let tile_out_h = out_y1 - out_y0;
    let total_tris = opaque_tris.len() + masked_tris.len() + translucent_tris.len();
    let parallel_threads = if allow_internal_parallel && tile_out_h >= 64 && total_tris >= 8 {
        thread::available_parallelism()
            .map(|n| n.get().min(MAX_INTERNAL_PARALLEL_THREADS))
            .unwrap_or(1)
            .min((tile_out_h / STRIP_OUT_ROWS).max(1) as usize)
    } else {
        1
    };

    let dof_active = dof.is_active();
    let frame_pixel_count = (settings.width as usize) * (settings.height as usize);
    if dof_active {
        if scratch.out_depth_buf.len() < frame_pixel_count {
            scratch
                .out_depth_buf
                .resize(frame_pixel_count, f32::INFINITY);
        }
        scratch.out_depth_buf[..frame_pixel_count].fill(f32::INFINITY);
    }

    if parallel_threads <= 1 {
        let out_row_bytes = (settings.width as usize) * 4;
        let out_row_depth = settings.width as usize;
        let band_depth_opt = if dof_active {
            Some(
                &mut scratch.out_depth_buf
                    [(out_y0 as usize) * out_row_depth..(out_y1 as usize) * out_row_depth],
            )
        } else {
            None
        };
        render_band_in_strips(
            &opaque_tris,
            &masked_tris,
            &translucent_tris,
            &lighting,
            shadow_map.as_ref(),
            bg_ground_shadow,
            eye_world,
            settings,
            out_x0,
            out_x1,
            out_y0,
            out_y1,
            out_y0,
            &mut scratch.color_buf,
            &mut scratch.depth_buf,
            &mut scratch.tri_id_buf,
            &mut out_pixels[(out_y0 as usize) * out_row_bytes..(out_y1 as usize) * out_row_bytes],
            band_depth_opt,
        );
    } else {
        let out_row_bytes = (settings.width as usize) * 4;
        let out_row_depth = settings.width as usize;
        let rows_per_band = tile_out_h.div_ceil(parallel_threads as u32);
        let active_slice =
            &mut out_pixels[(out_y0 as usize) * out_row_bytes..(out_y1 as usize) * out_row_bytes];
        let mut active_depth_slice = if dof_active {
            Some(
                &mut scratch.out_depth_buf
                    [(out_y0 as usize) * out_row_depth..(out_y1 as usize) * out_row_depth],
            )
        } else {
            None
        };

        let opaque_ref = &opaque_tris;
        let masked_ref = &masked_tris;
        let translucent_ref = &translucent_tris;
        let lighting_ref = &lighting;
        let shadow_map_ref = shadow_map.as_ref();

        thread::scope(|scope| {
            let mut remaining = active_slice;
            let mut cur_y = out_y0;
            while cur_y < out_y1 && !remaining.is_empty() {
                let band_h = rows_per_band.min(out_y1 - cur_y);
                let band_bytes = (band_h as usize) * out_row_bytes;
                let (band_slice, rest) = remaining.split_at_mut(band_bytes);
                let band_depth_opt = active_depth_slice.take().map(|depth_rem| {
                    let (d_band, d_rest) =
                        depth_rem.split_at_mut((band_h as usize) * out_row_depth);
                    active_depth_slice = Some(d_rest);
                    d_band
                });
                let band_y0 = cur_y;
                let band_y1 = cur_y + band_h;
                cur_y = band_y1;
                remaining = rest;

                scope.spawn(move || {
                    let mut local_color = Vec::new();
                    let mut local_depth = Vec::new();
                    let mut local_tri_id = Vec::new();
                    render_band_in_strips(
                        opaque_ref,
                        masked_ref,
                        translucent_ref,
                        lighting_ref,
                        shadow_map_ref,
                        bg_ground_shadow,
                        eye_world,
                        settings,
                        out_x0,
                        out_x1,
                        band_y0,
                        band_y1,
                        band_y0,
                        &mut local_color,
                        &mut local_depth,
                        &mut local_tri_id,
                        band_slice,
                        band_depth_opt,
                    );
                });
            }
        });
    }

    if dof_active {
        apply_depth_of_field_rgba(
            out_pixels,
            &scratch.out_depth_buf[..frame_pixel_count],
            settings.width,
            settings.height,
            (out_x0, out_x1, out_y0, out_y1),
            camera,
            &dof,
            settings.alpha_mode,
            allow_internal_parallel,
        );
    }

    if is_transparent_bg {
        if let Some(ref shadow) = ground_shadow {
            shadow.composite_under_transparent_rgba(
                out_pixels,
                settings.width,
                settings.alpha_mode,
            );
        }
    }
}

/// Renders output rows `[band_y0, band_y1)` in L2-cache-resident horizontal strips using:
/// - Pass 1: Depth + Triangle-ID rasterization for all opaque triangles (zero overdraw shading!).
/// - Pass 2: Deferred opaque shading with 4x MSAA fast path for interior untextured 2x2 blocks
///   and full 4-subpixel shading on silhouette/crease edges & textured triangles.
/// - Pass 3 (when needed): Alpha-masked and back-to-front translucent passes.
#[allow(clippy::too_many_arguments)]
fn render_band_in_strips(
    opaque_tris: &[PreparedTriangle<'_>],
    masked_tris: &[PreparedTriangle<'_>],
    translucent_tris: &[PreparedTriangle<'_>],
    lighting: &PreparedLighting,
    shadow_map: Option<&PreparedShadowMap>,
    bg_ground_shadow: Option<&PreparedGroundShadow>,
    eye_world: Vec3,
    settings: RenderSettings,
    out_x0: u32,
    out_x1: u32,
    band_y0: u32,
    band_y1: u32,
    band_slice_base_y: u32,
    color_buf: &mut Vec<[f32; 4]>,
    depth_buf: &mut Vec<f32>,
    tri_id_buf: &mut Vec<u32>,
    band_out_pixels: &mut [u8],
    mut band_out_depth: Option<&mut [f32]>,
) {
    let ss = u32::from(settings.supersample);
    let rh_total = settings.height * ss;
    let tile_out_w = out_x1 - out_x0;
    let tile_rw = tile_out_w * ss;
    let tile_ox = (out_x0 * ss) as i32;
    let out_w = settings.width as usize;

    let max_strip_rows_out = STRIP_OUT_ROWS.min(band_y1 - band_y0);
    let max_strip_pixels = (tile_rw as usize) * ((max_strip_rows_out * ss) as usize);
    if depth_buf.len() < max_strip_pixels {
        depth_buf.resize(max_strip_pixels, f32::INFINITY);
    }
    if tri_id_buf.len() < max_strip_pixels {
        tri_id_buf.resize(max_strip_pixels, EMPTY_TRI_ID);
    }

    let mut strip_out_y0 = band_y0;
    let num_strips = (band_y1 - band_y0).div_ceil(STRIP_OUT_ROWS) as usize;
    let mut opaque_bins: Vec<Vec<u32>> = vec![Vec::new(); num_strips];
    let band_sy0 = (band_y0 * ss) as i32;
    let strip_ss_rows = (STRIP_OUT_ROWS * ss) as i32;

    for (tri_idx, tri) in opaque_tris.iter().enumerate() {
        if tri.max_y < band_sy0 || tri.min_y >= (band_y1 * ss) as i32 {
            continue;
        }
        let s0 = ((tri.min_y - band_sy0).max(0) / strip_ss_rows) as usize;
        let s1 = (((tri.max_y - band_sy0).max(0) / strip_ss_rows) as usize).min(num_strips - 1);
        for bin in &mut opaque_bins[s0..=s1] {
            bin.push(tri_idx as u32);
        }
    }

    let mut strip_idx = 0usize;
    while strip_out_y0 < band_y1 {
        let strip_out_y1 = (strip_out_y0 + STRIP_OUT_ROWS).min(band_y1);
        let strip_out_h = strip_out_y1 - strip_out_y0;
        let strip_sy0 = (strip_out_y0 * ss) as i32;
        let strip_sy1 = (strip_out_y1 * ss) as i32;
        let strip_rh = strip_out_h * ss;
        let strip_pixels = (tile_rw as usize) * (strip_rh as usize);

        let depth_slice = &mut depth_buf[..strip_pixels];
        let tri_id_slice = &mut tri_id_buf[..strip_pixels];
        depth_slice.fill(f32::INFINITY);
        tri_id_slice.fill(EMPTY_TRI_ID);

        // Pass 1: Depth + Triangle-ID only for opaque triangles binned into this strip.
        for &tri_id in &opaque_bins[strip_idx] {
            let tri = &opaque_tris[tri_id as usize];
            rasterize_opaque_depth_id_in_strip(
                tri,
                tri_id,
                tile_ox,
                tile_rw as usize,
                strip_sy0,
                strip_sy1,
                depth_slice,
                tri_id_slice,
            );
        }

        let strip_has_post_opaque = masked_tris
            .iter()
            .any(|t| t.max_y >= strip_sy0 && t.min_y < strip_sy1)
            || translucent_tris
                .iter()
                .any(|t| t.max_y >= strip_sy0 && t.min_y < strip_sy1);

        let strip_rel_y0 = (strip_out_y0 - band_slice_base_y) as usize;

        if !strip_has_post_opaque {
            // Fast path (99% of scenes): shade visible opaque pixels directly into RGBA8 output
            // with 4x MSAA interior optimization and zero `color_buf` memory traffic!
            resolve_opaque_strip_direct_to_rgba8(
                opaque_tris,
                tri_id_slice,
                depth_slice,
                lighting,
                shadow_map,
                bg_ground_shadow,
                eye_world,
                settings,
                tile_ox,
                strip_sy0,
                rh_total,
                tile_out_w as usize,
                strip_out_h as usize,
                out_x0 as usize,
                strip_rel_y0,
                out_w,
                band_out_pixels,
            );
        } else {
            // General path (alpha-masked or translucent triangles present in this strip):
            // resolve opaque pixels into `color_buf`, composite masked/translucent passes on top,
            // then fused downsample + pack into RGBA8.
            if color_buf.len() < max_strip_pixels {
                color_buf.resize(max_strip_pixels, [0.0_f32; 4]);
            }
            let color_slice = &mut color_buf[..strip_pixels];
            fill_background_strip(
                color_slice,
                tile_rw,
                tile_ox as u32,
                strip_sy0 as u32,
                strip_rh,
                rh_total,
                ss,
                settings.background,
                bg_ground_shadow,
            );
            resolve_opaque_strip_into_color_buf(
                opaque_tris,
                tri_id_slice,
                lighting,
                shadow_map,
                eye_world,
                ss,
                tile_ox,
                strip_sy0,
                tile_out_w as usize,
                strip_out_h as usize,
                color_slice,
            );

            for tri in masked_tris {
                if tri.max_y < strip_sy0 || tri.min_y >= strip_sy1 {
                    continue;
                }
                rasterize_prepared_triangle_in_strip(
                    tri,
                    false,
                    lighting,
                    shadow_map,
                    eye_world,
                    tile_ox,
                    tile_rw as usize,
                    strip_sy0,
                    strip_sy1,
                    color_slice,
                    depth_slice,
                );
            }

            for tri in translucent_tris {
                if tri.max_y < strip_sy0 || tri.min_y >= strip_sy1 {
                    continue;
                }
                rasterize_prepared_triangle_in_strip(
                    tri,
                    true,
                    lighting,
                    shadow_map,
                    eye_world,
                    tile_ox,
                    tile_rw as usize,
                    strip_sy0,
                    strip_sy1,
                    color_slice,
                    depth_slice,
                );
            }

            downsample_and_pack_strip(
                color_slice,
                ss,
                tile_out_w as usize,
                strip_out_h as usize,
                out_x0 as usize,
                strip_rel_y0,
                out_w,
                settings.alpha_mode,
                matches!(settings.background, BackgroundMode::Transparent),
                band_out_pixels,
            );
        }

        if let Some(ref mut out_depth) = band_out_depth {
            write_strip_depth_to_out(
                depth_slice,
                ss,
                tile_out_w as usize,
                strip_out_h as usize,
                out_x0 as usize,
                strip_rel_y0,
                out_w,
                out_depth,
            );
        }

        strip_out_y0 = strip_out_y1;
        strip_idx += 1;
    }
}

#[allow(clippy::too_many_arguments)]
fn write_strip_depth_to_out(
    depth_slice: &[f32],
    ss: u32,
    tile_out_w: usize,
    strip_out_h: usize,
    out_x0: usize,
    strip_rel_y0: usize,
    out_w: usize,
    band_out_depth: &mut [f32],
) {
    if ss == 2 {
        let src_w = tile_out_w * 2;
        for ly in 0..strip_out_h {
            let row0 = (ly * 2) * src_w;
            let row1 = row0 + src_w;
            let dst_row = (strip_rel_y0 + ly) * out_w + out_x0;
            for lx in 0..tile_out_w {
                let sx = lx * 2;
                let d00 = depth_slice[row0 + sx];
                let d10 = depth_slice[row0 + sx + 1];
                let d01 = depth_slice[row1 + sx];
                let d11 = depth_slice[row1 + sx + 1];
                band_out_depth[dst_row + lx] = d00.min(d10).min(d01).min(d11);
            }
        }
    } else {
        for ly in 0..strip_out_h {
            let src_row = ly * tile_out_w;
            let dst_row = (strip_rel_y0 + ly) * out_w + out_x0;
            band_out_depth[dst_row..dst_row + tile_out_w]
                .copy_from_slice(&depth_slice[src_row..src_row + tile_out_w]);
        }
    }
}

/// Ultra-tight Pass 1 depth + triangle-ID rasterizer for opaque triangles.
/// Performs only incremental edge/depth stepping with zero shading or attribute math.
#[allow(clippy::too_many_arguments)]
fn rasterize_opaque_depth_id_in_strip(
    tri: &PreparedTriangle<'_>,
    tri_id: u32,
    tile_ox: i32,
    tile_rw: usize,
    strip_sy0: i32,
    strip_sy1: i32,
    depth_buf: &mut [f32],
    tri_id_buf: &mut [u32],
) {
    let y_start = tri.min_y.max(strip_sy0);
    let y_end = tri.max_y.min(strip_sy1 - 1);
    if y_start > y_end {
        return;
    }

    let a = &tri.a;
    let b = &tri.b;
    let c = &tri.c;
    let inv_area = tri.inv_area;
    let max_off_i = tri.max_x - tri.min_x;
    let max_off_f = max_off_i as f32;

    let start_sample_x = tri.min_x as f32 + 0.5;
    let start_sample_y = y_start as f32 + 0.5;
    let mut w0_row = edge_fn(b.sx, b.sy, c.sx, c.sy, start_sample_x, start_sample_y);
    let mut w1_row = edge_fn(c.sx, c.sy, a.sx, a.sy, start_sample_x, start_sample_y);
    let mut w2_row = edge_fn(a.sx, a.sy, b.sx, b.sy, start_sample_x, start_sample_y);

    for py in y_start..=y_end {
        let mut lo = 0.0_f32;
        let mut hi = max_off_f;
        let mut row_empty = false;

        for (w_val, dw) in [
            (w0_row, tri.dw0_dx),
            (w1_row, tri.dw1_dx),
            (w2_row, tri.dw2_dx),
        ] {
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
                let local_row_offset = ((py - strip_sy0) as usize) * tile_rw;
                let off_f = off_start as f32;
                let mut w0 = w0_row + tri.dw0_dx * off_f;
                let mut w1 = w1_row + tri.dw1_dx * off_f;
                let mut w2 = w2_row + tri.dw2_dx * off_f;
                let mut depth_64 = (f64::from(w0) * f64::from(a.sz)
                    + f64::from(w1) * f64::from(b.sz)
                    + f64::from(w2) * f64::from(c.sz))
                    * f64::from(inv_area);
                let idx_start = local_row_offset + ((tri.min_x + off_start - tile_ox) as usize);
                let idx_end = idx_start + ((off_end - off_start) as usize);

                for idx in idx_start..=idx_end {
                    let depth = depth_64 as f32;
                    if w0 >= -1e-5
                        && w1 >= -1e-5
                        && w2 >= -1e-5
                        && (0.0..=1.0).contains(&depth)
                        && depth < depth_buf[idx]
                    {
                        depth_buf[idx] = depth;
                        tri_id_buf[idx] = tri_id;
                    }
                    w0 += tri.dw0_dx;
                    w1 += tri.dw1_dx;
                    w2 += tri.dw2_dx;
                    depth_64 += tri.ddepth_dx_64;
                }
            }
        }

        w0_row += tri.dw0_dy;
        w1_row += tri.dw1_dy;
        w2_row += tri.dw2_dy;
    }
}

/// Applies a linear tangent-space normal map perturbation using Gram-Schmidt orthogonalized TBN.
/// Falls back cleanly to `geom_normal` on degenerate or non-finite samples/tangents.
#[inline]
fn perturb_world_normal(
    geom_normal: Vec3,
    interp_tangent: Vec3,
    handedness: f32,
    normal_tex: &MeshTexture3D,
    uv: Vec2,
    normal_scale: f32,
) -> Vec3 {
    if !normal_scale.is_finite() || normal_scale <= 0.0 {
        return geom_normal;
    }
    let sample = normal_tex.sample_bilinear(uv);
    // Normal maps encode linear tangent-space vectors directly in [0, 1] -> [-1, 1] (never sRGB).
    let nx = (sample.r * 2.0 - 1.0) * normal_scale;
    let ny = (sample.g * 2.0 - 1.0) * normal_scale;
    let nz = sample.b * 2.0 - 1.0;
    // Reject zero/negative/near-zero Z (including quantized mid-byte 128 -> +0.00392) so
    // degenerate normal maps fall back cleanly to the geometric normal without tilting wildly.
    if !nx.is_finite() || !ny.is_finite() || !nz.is_finite() || nz <= 0.01 {
        return geom_normal;
    }
    let nt = match Vec3::new(nx, ny, nz).normalize() {
        Some(v) => v,
        None => return geom_normal,
    };
    let n = geom_normal;
    let t_ortho = interp_tangent - n * n.dot(interp_tangent);
    let t = match t_ortho.normalize() {
        Some(v) => v,
        None => return geom_normal,
    };
    let sign = if handedness < 0.0 { -1.0_f32 } else { 1.0_f32 };
    let b = n.cross(t) * sign;
    (t * nt.x + b * nt.y + n * nt.z).normalize_or(geom_normal)
}

/// Shades an opaque triangle at supersampled coordinate `(sample_x, sample_y)` and returns
/// sRGB `[0.0, 1.0]` RGB.
#[inline]
fn shade_opaque_triangle_at(
    tri: &PreparedTriangle<'_>,
    sample_x: f32,
    sample_y: f32,
    lighting: &PreparedLighting,
    shadow_map: Option<&PreparedShadowMap>,
    eye_world: Vec3,
) -> Vec3 {
    let a = &tri.a;
    let b = &tri.b;
    let c = &tri.c;
    let inv_area = tri.inv_area;
    let l0 = edge_fn(b.sx, b.sy, c.sx, c.sy, sample_x, sample_y) * inv_area;
    let l1 = edge_fn(c.sx, c.sy, a.sx, a.sy, sample_x, sample_y) * inv_area;
    let l2 = edge_fn(a.sx, a.sy, b.sx, b.sy, sample_x, sample_y) * inv_area;

    let inv_w = (l0 * a.inv_w + l1 * b.inv_w + l2 * c.inv_w).max(1e-7);
    let w = 1.0 / inv_w;

    let world_pos = Vec3::new(
        (a.world_pos_over_w.x * l0 + b.world_pos_over_w.x * l1 + c.world_pos_over_w.x * l2) * w,
        (a.world_pos_over_w.y * l0 + b.world_pos_over_w.y * l1 + c.world_pos_over_w.y * l2) * w,
        (a.world_pos_over_w.z * l0 + b.world_pos_over_w.z * l1 + c.world_pos_over_w.z * l2) * w,
    );
    let front_normal = Vec3::new(
        (a.world_normal_over_w.x * l0
            + b.world_normal_over_w.x * l1
            + c.world_normal_over_w.x * l2)
            * w,
        (a.world_normal_over_w.y * l0
            + b.world_normal_over_w.y * l1
            + c.world_normal_over_w.y * l2)
            * w,
        (a.world_normal_over_w.z * l0
            + b.world_normal_over_w.z * l1
            + c.world_normal_over_w.z * l2)
            * w,
    )
    .normalize_or(Vec3::UNIT_Z);
    let geom_normal = if tri.is_backface {
        -front_normal
    } else {
        front_normal
    };

    let mut albedo = tri.base_albedo;
    let uv = if tri.has_any_texture {
        Vec2::new(
            (a.uv_over_w.x * l0 + b.uv_over_w.x * l1 + c.uv_over_w.x * l2) * w,
            (a.uv_over_w.y * l0 + b.uv_over_w.y * l1 + c.uv_over_w.y * l2) * w,
        )
    } else {
        Vec2::ZERO
    };
    let shading_normal = if let Some(norm_tex) = tri.resolved.normal_texture {
        let interp_t = Vec3::new(
            (a.world_tangent_over_w[0] * l0
                + b.world_tangent_over_w[0] * l1
                + c.world_tangent_over_w[0] * l2)
                * w,
            (a.world_tangent_over_w[1] * l0
                + b.world_tangent_over_w[1] * l1
                + c.world_tangent_over_w[1] * l2)
                * w,
            (a.world_tangent_over_w[2] * l0
                + b.world_tangent_over_w[2] * l1
                + c.world_tangent_over_w[2] * l2)
                * w,
        );
        // Perturb with unflipped front TBN and negate the result on backfaces (glTF 2.0 spec:
        // negates T, B, and N uniformly on double-sided backfaces).
        let perturbed = perturb_world_normal(
            front_normal,
            interp_t,
            a.world_tangent_over_w[3],
            norm_tex,
            uv,
            tri.resolved.normal_scale,
        );
        if tri.is_backface {
            -perturbed
        } else {
            perturbed
        }
    } else {
        geom_normal
    };
    if let Some(tex) = tri.resolved.base_color_texture {
        let sample = tex.sample_bilinear(uv);
        albedo = albedo.component_mul(sample.rgb().to_linear_fast());
    }
    if tri.resolved.apply_vertex_color {
        let vcol = ColorRgba::new(
            ((a.color_over_w[0] * l0 + b.color_over_w[0] * l1 + c.color_over_w[0] * l2) * w)
                .clamp(0.0, 1.0),
            ((a.color_over_w[1] * l0 + b.color_over_w[1] * l1 + c.color_over_w[1] * l2) * w)
                .clamp(0.0, 1.0),
            ((a.color_over_w[2] * l0 + b.color_over_w[2] * l1 + c.color_over_w[2] * l2) * w)
                .clamp(0.0, 1.0),
            1.0,
        );
        albedo = albedo.component_mul(vcol.rgb().to_linear_fast());
    }

    let emissive_linear = if let Some(em_tex) = tri.resolved.emissive_texture {
        let sample = em_tex.sample_bilinear(uv);
        tri.resolved
            .emissive_linear
            .component_mul(sample.rgb().to_linear_fast())
    } else {
        tri.resolved.emissive_linear
    };

    let primary_shadow = if tri.resolved.receive_shadows {
        shadow_map
            .map(|sm| sm.sample_visibility(world_pos, geom_normal))
            .unwrap_or(1.0)
    } else {
        1.0
    };

    let view_dir = (eye_world - world_pos).normalize_or(Vec3::UNIT_Z);
    shade_prepared_fragment(
        world_pos,
        shading_normal,
        view_dir,
        albedo,
        tri,
        emissive_linear,
        0.0,
        primary_shadow,
        lighting,
    )
}

#[inline]
fn background_premul_at_sy(mode: BackgroundMode, sy: u32, total_rh: u32) -> [f32; 4] {
    match mode {
        BackgroundMode::Transparent => [0.0, 0.0, 0.0, 0.0],
        BackgroundMode::Solid { color } => premul_color(color),
        BackgroundMode::VerticalGradient { top, bottom } => {
            let denom = (total_rh.saturating_sub(1)).max(1) as f32;
            let t = sy as f32 / denom;
            premul_color(top.lerp(bottom, t))
        }
    }
}

#[inline]
fn darken_bg_premul(bg: [f32; 4], shadow_a: f32) -> [f32; 4] {
    if shadow_a <= 0.002 {
        return bg;
    }
    let keep = (1.0 - shadow_a).clamp(0.0, 1.0);
    [
        bg[0] * keep,
        bg[1] * keep,
        bg[2] * keep,
        (bg[3] + shadow_a * (1.0 - bg[3])).clamp(0.0, 1.0),
    ]
}

/// Pass 2 fast path: resolves visible opaque `tri_id_buf` directly to RGBA8 output without
/// touching `color_buf`, applying 4x MSAA single-center shading on interior untextured blocks
/// and full 4-subpixel shading on silhouette/crease edges & textured surfaces.
#[allow(clippy::too_many_arguments)]
fn resolve_opaque_strip_direct_to_rgba8(
    opaque_tris: &[PreparedTriangle<'_>],
    tri_id_buf: &[u32],
    depth_buf: &[f32],
    lighting: &PreparedLighting,
    shadow_map: Option<&PreparedShadowMap>,
    bg_ground_shadow: Option<&PreparedGroundShadow>,
    eye_world: Vec3,
    settings: RenderSettings,
    tile_ox: i32,
    strip_sy0: i32,
    total_rh: u32,
    tile_out_w: usize,
    strip_out_h: usize,
    out_x0: usize,
    strip_rel_y0: usize,
    out_w: usize,
    band_out_pixels: &mut [u8],
) {
    let ss = u32::from(settings.supersample);
    let is_transparent = matches!(settings.background, BackgroundMode::Transparent);
    let alpha_mode = settings.alpha_mode;

    if ss == 2 {
        let src_w = tile_out_w * 2;
        for ly in 0..strip_out_h {
            let row0 = (ly * 2) * src_w;
            let row1 = row0 + src_w;
            let gy0 = strip_sy0 + (ly * 2) as i32;
            let out_y = (gy0 / 2) as u32;
            let row_in_shadow = bg_ground_shadow
                .is_some_and(|sh| out_y >= sh.screen_min_y && out_y < sh.screen_max_y);
            let bg0 = background_premul_at_sy(settings.background, gy0 as u32, total_rh);
            let bg1 = background_premul_at_sy(settings.background, (gy0 + 1) as u32, total_rh);
            let bg_avg = [
                (bg0[0] + bg1[0]) * 0.5,
                (bg0[1] + bg1[1]) * 0.5,
                (bg0[2] + bg1[2]) * 0.5,
                (bg0[3] + bg1[3]) * 0.5,
            ];
            let mut bg_avg_u8 = [0_u8; 4];
            if !is_transparent {
                pack_pixel_rgba8(
                    bg_avg[0],
                    bg_avg[1],
                    bg_avg[2],
                    bg_avg[3],
                    alpha_mode,
                    &mut bg_avg_u8,
                );
            }
            let dst_row = ((strip_rel_y0 + ly) * out_w + out_x0) * 4;

            for lx in 0..tile_out_w {
                let sx = lx * 2;
                let id00 = tri_id_buf[row0 + sx];
                let id10 = tri_id_buf[row0 + sx + 1];
                let id01 = tri_id_buf[row1 + sx];
                let id11 = tri_id_buf[row1 + sx + 1];

                let dst = &mut band_out_pixels[dst_row + lx * 4..dst_row + lx * 4 + 4];
                let out_x = (out_x0 + lx) as u32;

                if id00 == EMPTY_TRI_ID
                    && id10 == EMPTY_TRI_ID
                    && id01 == EMPTY_TRI_ID
                    && id11 == EMPTY_TRI_ID
                {
                    if !is_transparent {
                        if row_in_shadow {
                            if let Some(sh) = bg_ground_shadow {
                                if out_x >= sh.screen_min_x && out_x < sh.screen_max_x {
                                    let sa = sh.sample_shadow_alpha(
                                        out_x as f32 + 0.5,
                                        out_y as f32 + 0.5,
                                    );
                                    if sa > 0.002 {
                                        let darkened = darken_bg_premul(bg_avg, sa);
                                        pack_pixel_rgba8(
                                            darkened[0],
                                            darkened[1],
                                            darkened[2],
                                            darkened[3],
                                            alpha_mode,
                                            dst,
                                        );
                                        continue;
                                    }
                                }
                            }
                        }
                        dst.copy_from_slice(&bg_avg_u8);
                    }
                    continue;
                }

                let gx0 = tile_ox + sx as i32;

                // 4x MSAA fast path: all 4 subpixels belong to the same untextured, unshadowed opaque triangle.
                if id00 != EMPTY_TRI_ID && id00 == id10 && id00 == id01 && id00 == id11 {
                    let tri = &opaque_tris[id00 as usize];
                    let shadow_active = shadow_map.is_some() && tri.resolved.receive_shadows;
                    if !tri.has_any_texture && !shadow_active {
                        let rgb = shade_opaque_triangle_at(
                            tri,
                            gx0 as f32 + 1.0,
                            gy0 as f32 + 1.0,
                            lighting,
                            shadow_map,
                            eye_world,
                        );
                        dst[0] = float_to_u8(rgb.x);
                        dst[1] = float_to_u8(rgb.y);
                        dst[2] = float_to_u8(rgb.z);
                        dst[3] = 255;
                        continue;
                    }
                }

                // Interior smooth-mesh seam fast path: all 4 subpixels are opaque, depth-continuous,
                // untextured, unshadowed, and share identical material & smooth facing (no silhouette or crease).
                if shadow_map.is_none()
                    && id00 != EMPTY_TRI_ID
                    && id10 != EMPTY_TRI_ID
                    && id01 != EMPTY_TRI_ID
                    && id11 != EMPTY_TRI_ID
                {
                    let d00 = depth_buf[row0 + sx];
                    let d10 = depth_buf[row0 + sx + 1];
                    let d01 = depth_buf[row1 + sx];
                    let d11 = depth_buf[row1 + sx + 1];
                    let d_min = d00.min(d10).min(d01).min(d11);
                    let d_max = d00.max(d10).max(d01).max(d11);
                    if d_max - d_min < 0.0008 {
                        let t0 = &opaque_tris[id00 as usize];
                        let t1 = &opaque_tris[id10 as usize];
                        let t2 = &opaque_tris[id01 as usize];
                        let t3 = &opaque_tris[id11 as usize];
                        if !t0.has_per_pixel_albedo
                            && !t1.has_per_pixel_albedo
                            && !t2.has_per_pixel_albedo
                            && !t3.has_per_pixel_albedo
                            && !t0.has_any_texture
                            && !t1.has_any_texture
                            && !t2.has_any_texture
                            && !t3.has_any_texture
                            && t0.base_albedo == t1.base_albedo
                            && t0.base_albedo == t2.base_albedo
                            && t0.base_albedo == t3.base_albedo
                            && t0.metallic == t1.metallic
                            && t0.metallic == t2.metallic
                            && t0.metallic == t3.metallic
                            && t0.roughness == t1.roughness
                            && t0.roughness == t2.roughness
                            && t0.roughness == t3.roughness
                            && t0.resolved.emissive_linear == t1.resolved.emissive_linear
                            && t0.resolved.emissive_linear == t2.resolved.emissive_linear
                            && t0.resolved.emissive_linear == t3.resolved.emissive_linear
                            && t0.is_backface == t1.is_backface
                            && t0.is_backface == t2.is_backface
                            && t0.is_backface == t3.is_backface
                        {
                            // Verify smooth normal continuity across adjacent triangles (skip sharp creases).
                            let n0 = t0.a.world_normal_over_w;
                            let n1 = t1.a.world_normal_over_w;
                            let n2 = t2.a.world_normal_over_w;
                            let n3 = t3.a.world_normal_over_w;
                            let dot_ok = n0.dot(n1)
                                > 0.96 * (n0.length_sq() * n1.length_sq()).sqrt()
                                && n0.dot(n2) > 0.96 * (n0.length_sq() * n2.length_sq()).sqrt()
                                && n0.dot(n3) > 0.96 * (n0.length_sq() * n3.length_sq()).sqrt();
                            if dot_ok {
                                let rgb = shade_opaque_triangle_at(
                                    t0,
                                    gx0 as f32 + 0.5,
                                    gy0 as f32 + 0.5,
                                    lighting,
                                    shadow_map,
                                    eye_world,
                                );
                                dst[0] = float_to_u8(rgb.x);
                                dst[1] = float_to_u8(rgb.y);
                                dst[2] = float_to_u8(rgb.z);
                                dst[3] = 255;
                                continue;
                            }
                        }
                    }
                }

                let (px_bg0, px_bg1) = if row_in_shadow {
                    if let Some(sh) = bg_ground_shadow {
                        if out_x >= sh.screen_min_x && out_x < sh.screen_max_x {
                            let sa = sh.sample_shadow_alpha(out_x as f32 + 0.5, out_y as f32 + 0.5);
                            (darken_bg_premul(bg0, sa), darken_bg_premul(bg1, sa))
                        } else {
                            (bg0, bg1)
                        }
                    } else {
                        (bg0, bg1)
                    }
                } else {
                    (bg0, bg1)
                };

                // Edge, crease, shadowed, or textured pixel: shade all 4 subpixels accurately.
                let c00 = if id00 == EMPTY_TRI_ID {
                    px_bg0
                } else {
                    let rgb = shade_opaque_triangle_at(
                        &opaque_tris[id00 as usize],
                        gx0 as f32 + 0.5,
                        gy0 as f32 + 0.5,
                        lighting,
                        shadow_map,
                        eye_world,
                    );
                    [rgb.x, rgb.y, rgb.z, 1.0]
                };
                let c10 = if id10 == EMPTY_TRI_ID {
                    px_bg0
                } else {
                    let rgb = shade_opaque_triangle_at(
                        &opaque_tris[id10 as usize],
                        gx0 as f32 + 1.5,
                        gy0 as f32 + 0.5,
                        lighting,
                        shadow_map,
                        eye_world,
                    );
                    [rgb.x, rgb.y, rgb.z, 1.0]
                };
                let c01 = if id01 == EMPTY_TRI_ID {
                    px_bg1
                } else {
                    let rgb = shade_opaque_triangle_at(
                        &opaque_tris[id01 as usize],
                        gx0 as f32 + 0.5,
                        gy0 as f32 + 1.5,
                        lighting,
                        shadow_map,
                        eye_world,
                    );
                    [rgb.x, rgb.y, rgb.z, 1.0]
                };
                let c11 = if id11 == EMPTY_TRI_ID {
                    px_bg1
                } else {
                    let rgb = shade_opaque_triangle_at(
                        &opaque_tris[id11 as usize],
                        gx0 as f32 + 1.5,
                        gy0 as f32 + 1.5,
                        lighting,
                        shadow_map,
                        eye_world,
                    );
                    [rgb.x, rgb.y, rgb.z, 1.0]
                };

                let pr = (c00[0] + c10[0] + c01[0] + c11[0]) * 0.25;
                let pg = (c00[1] + c10[1] + c01[1] + c11[1]) * 0.25;
                let pb = (c00[2] + c10[2] + c01[2] + c11[2]) * 0.25;
                let a = (c00[3] + c10[3] + c01[3] + c11[3]) * 0.25;
                pack_pixel_rgba8(pr, pg, pb, a, alpha_mode, dst);
            }
        }
    } else {
        for ly in 0..strip_out_h {
            let row = ly * tile_out_w;
            let gy = strip_sy0 + ly as i32;
            let out_y = gy as u32;
            let row_in_shadow = bg_ground_shadow
                .is_some_and(|sh| out_y >= sh.screen_min_y && out_y < sh.screen_max_y);
            let bg = if !is_transparent {
                background_premul_at_sy(settings.background, out_y, total_rh)
            } else {
                [0.0; 4]
            };
            let mut bg_u8 = [0_u8; 4];
            if !is_transparent {
                pack_pixel_rgba8(bg[0], bg[1], bg[2], bg[3], alpha_mode, &mut bg_u8);
            }
            let dst_row = ((strip_rel_y0 + ly) * out_w + out_x0) * 4;

            for lx in 0..tile_out_w {
                let id = tri_id_buf[row + lx];
                let dst = &mut band_out_pixels[dst_row + lx * 4..dst_row + lx * 4 + 4];
                if id == EMPTY_TRI_ID {
                    if !is_transparent {
                        if row_in_shadow {
                            if let Some(sh) = bg_ground_shadow {
                                let out_x = (out_x0 + lx) as u32;
                                if out_x >= sh.screen_min_x && out_x < sh.screen_max_x {
                                    let sa = sh.sample_shadow_alpha(
                                        out_x as f32 + 0.5,
                                        out_y as f32 + 0.5,
                                    );
                                    if sa > 0.002 {
                                        let darkened = darken_bg_premul(bg, sa);
                                        pack_pixel_rgba8(
                                            darkened[0],
                                            darkened[1],
                                            darkened[2],
                                            darkened[3],
                                            alpha_mode,
                                            dst,
                                        );
                                        continue;
                                    }
                                }
                            }
                        }
                        dst.copy_from_slice(&bg_u8);
                    }
                    continue;
                }
                let gx = tile_ox + lx as i32;
                let rgb = shade_opaque_triangle_at(
                    &opaque_tris[id as usize],
                    gx as f32 + 0.5,
                    gy as f32 + 0.5,
                    lighting,
                    shadow_map,
                    eye_world,
                );
                dst[0] = float_to_u8(rgb.x);
                dst[1] = float_to_u8(rgb.y);
                dst[2] = float_to_u8(rgb.z);
                dst[3] = 255;
            }
        }
    }
}

/// Resolves visible opaque pixels from `tri_id_buf` into `color_buf` before masked/translucent passes.
#[allow(clippy::too_many_arguments)]
fn resolve_opaque_strip_into_color_buf(
    opaque_tris: &[PreparedTriangle<'_>],
    tri_id_buf: &[u32],
    lighting: &PreparedLighting,
    shadow_map: Option<&PreparedShadowMap>,
    eye_world: Vec3,
    ss: u32,
    tile_ox: i32,
    strip_sy0: i32,
    tile_out_w: usize,
    strip_out_h: usize,
    color_buf: &mut [[f32; 4]],
) {
    if ss == 2 {
        let src_w = tile_out_w * 2;
        for ly in 0..strip_out_h {
            let row0 = (ly * 2) * src_w;
            let row1 = row0 + src_w;
            let gy0 = strip_sy0 + (ly * 2) as i32;
            for lx in 0..tile_out_w {
                let sx = lx * 2;
                let id00 = tri_id_buf[row0 + sx];
                let id10 = tri_id_buf[row0 + sx + 1];
                let id01 = tri_id_buf[row1 + sx];
                let id11 = tri_id_buf[row1 + sx + 1];

                if id00 == EMPTY_TRI_ID
                    && id10 == EMPTY_TRI_ID
                    && id01 == EMPTY_TRI_ID
                    && id11 == EMPTY_TRI_ID
                {
                    continue;
                }

                let gx0 = tile_ox + sx as i32;
                if id00 != EMPTY_TRI_ID && id00 == id10 && id00 == id01 && id00 == id11 {
                    let tri = &opaque_tris[id00 as usize];
                    let shadow_active = shadow_map.is_some() && tri.resolved.receive_shadows;
                    if !tri.has_any_texture && !shadow_active {
                        let rgb = shade_opaque_triangle_at(
                            tri,
                            gx0 as f32 + 1.0,
                            gy0 as f32 + 1.0,
                            lighting,
                            shadow_map,
                            eye_world,
                        );
                        let px = [rgb.x, rgb.y, rgb.z, 1.0];
                        color_buf[row0 + sx] = px;
                        color_buf[row0 + sx + 1] = px;
                        color_buf[row1 + sx] = px;
                        color_buf[row1 + sx + 1] = px;
                        continue;
                    }
                }

                if id00 != EMPTY_TRI_ID {
                    let rgb = shade_opaque_triangle_at(
                        &opaque_tris[id00 as usize],
                        gx0 as f32 + 0.5,
                        gy0 as f32 + 0.5,
                        lighting,
                        shadow_map,
                        eye_world,
                    );
                    color_buf[row0 + sx] = [rgb.x, rgb.y, rgb.z, 1.0];
                }
                if id10 != EMPTY_TRI_ID {
                    let rgb = shade_opaque_triangle_at(
                        &opaque_tris[id10 as usize],
                        gx0 as f32 + 1.5,
                        gy0 as f32 + 0.5,
                        lighting,
                        shadow_map,
                        eye_world,
                    );
                    color_buf[row0 + sx + 1] = [rgb.x, rgb.y, rgb.z, 1.0];
                }
                if id01 != EMPTY_TRI_ID {
                    let rgb = shade_opaque_triangle_at(
                        &opaque_tris[id01 as usize],
                        gx0 as f32 + 0.5,
                        gy0 as f32 + 1.5,
                        lighting,
                        shadow_map,
                        eye_world,
                    );
                    color_buf[row1 + sx] = [rgb.x, rgb.y, rgb.z, 1.0];
                }
                if id11 != EMPTY_TRI_ID {
                    let rgb = shade_opaque_triangle_at(
                        &opaque_tris[id11 as usize],
                        gx0 as f32 + 1.5,
                        gy0 as f32 + 1.5,
                        lighting,
                        shadow_map,
                        eye_world,
                    );
                    color_buf[row1 + sx + 1] = [rgb.x, rgb.y, rgb.z, 1.0];
                }
            }
        }
    } else {
        for ly in 0..strip_out_h {
            let row = ly * tile_out_w;
            let gy = strip_sy0 + ly as i32;
            for lx in 0..tile_out_w {
                let id = tri_id_buf[row + lx];
                if id == EMPTY_TRI_ID {
                    continue;
                }
                let gx = tile_ox + lx as i32;
                let rgb = shade_opaque_triangle_at(
                    &opaque_tris[id as usize],
                    gx as f32 + 0.5,
                    gy as f32 + 0.5,
                    lighting,
                    shadow_map,
                    eye_world,
                );
                color_buf[row + lx] = [rgb.x, rgb.y, rgb.z, 1.0];
            }
        }
    }
}

/// Composites a foreground RGBA8 image (typically a transparent 3D render) over a
/// background RGBA8 image (photo or video frame) using Porter-Duff `source-over`.
pub fn composite_rgba_over(
    background: &RgbaImageBuffer,
    foreground: &RgbaImageBuffer,
) -> Result<RgbaImageBuffer, Scene3DError> {
    if background.width != foreground.width || background.height != foreground.height {
        return Err(Scene3DError::RenderError(format!(
            "cannot composite {}x{} foreground over {}x{} background",
            foreground.width, foreground.height, background.width, background.height
        )));
    }
    let expected = (background.width as usize)
        .checked_mul(background.height as usize)
        .and_then(|n| n.checked_mul(4))
        .ok_or_else(|| {
            Scene3DError::RenderError("composite image dimensions overflow buffer size".to_string())
        })?;
    if background.pixels.len() != expected || foreground.pixels.len() != expected {
        return Err(Scene3DError::RenderError(format!(
            "composite buffer length mismatch: bg={}, fg={}, expected={expected}",
            background.pixels.len(),
            foreground.pixels.len()
        )));
    }

    let mut out = vec![0_u8; background.pixels.len()];
    let target_mode = background.alpha_mode;

    for ((bg, fg), dst) in background
        .pixels
        .as_chunks::<4>()
        .0
        .iter()
        .zip(foreground.pixels.as_chunks::<4>().0.iter())
        .zip(out.as_chunks_mut::<4>().0.iter_mut())
    {
        if fg[3] == 0 {
            dst.copy_from_slice(bg);
            continue;
        }
        let (bg_r, bg_g, bg_b, bg_a) = to_premultiplied_f32(bg, background.alpha_mode);
        let (fg_r, fg_g, fg_b, fg_a) = to_premultiplied_f32(fg, foreground.alpha_mode);

        let inv_fg_a = 1.0 - fg_a;
        let out_a = (fg_a + bg_a * inv_fg_a).clamp(0.0, 1.0);
        let out_pr = (fg_r + bg_r * inv_fg_a).clamp(0.0, 1.0);
        let out_pg = (fg_g + bg_g * inv_fg_a).clamp(0.0, 1.0);
        let out_pb = (fg_b + bg_b * inv_fg_a).clamp(0.0, 1.0);

        match target_mode {
            AlphaMode::Premultiplied => {
                dst[0] = float_to_u8(out_pr);
                dst[1] = float_to_u8(out_pg);
                dst[2] = float_to_u8(out_pb);
                dst[3] = float_to_u8(out_a);
            }
            AlphaMode::Straight => {
                if out_a > 1e-5 {
                    let inv_out_a = 1.0 / out_a;
                    dst[0] = float_to_u8(out_pr * inv_out_a);
                    dst[1] = float_to_u8(out_pg * inv_out_a);
                    dst[2] = float_to_u8(out_pb * inv_out_a);
                    dst[3] = float_to_u8(out_a);
                } else {
                    dst.copy_from_slice(&[0, 0, 0, 0]);
                }
            }
        }
    }

    RgbaImageBuffer::from_raw_rgba(background.width, background.height, out, target_mode)
}

/// Renders a 3D scene onto a transparent layer matching `background` dimensions and
/// alpha-composites it cleanly onto the background photo/video frame.
pub fn render_scene_over_background(
    scene: &Scene3D,
    time_sec: f64,
    background: &RgbaImageBuffer,
    supersample: u8,
) -> Result<RgbaImageBuffer, Scene3DError> {
    let settings = RenderSettings {
        width: background.width,
        height: background.height,
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Premultiplied,
        supersample,
    };
    let rendered_3d = render_scene_frame(scene, time_sec, &settings)?;
    composite_rgba_over(background, &rendered_3d)
}

#[allow(clippy::too_many_arguments)]
fn fill_background_strip(
    buf: &mut [[f32; 4]],
    tile_rw: u32,
    tile_sx0: u32,
    strip_sy0: u32,
    strip_rh: u32,
    total_rh: u32,
    ss: u32,
    mode: BackgroundMode,
    bg_ground_shadow: Option<&PreparedGroundShadow>,
) {
    match mode {
        BackgroundMode::Transparent => {
            buf.fill([0.0_f32; 4]);
        }
        BackgroundMode::Solid { color } => {
            let premul = premul_color(color);
            buf.fill(premul);
        }
        BackgroundMode::VerticalGradient { top, bottom } => {
            let denom = (total_rh.saturating_sub(1)).max(1) as f32;
            let row_w = tile_rw as usize;
            for local_y in 0..strip_rh {
                let global_y = strip_sy0 + local_y;
                let t = global_y as f32 / denom;
                let premul = premul_color(top.lerp(bottom, t));
                let row_start = (local_y as usize) * row_w;
                buf[row_start..row_start + row_w].fill(premul);
            }
        }
    }

    if let Some(sh) = bg_ground_shadow {
        let row_w = tile_rw as usize;
        let inv_ss = 1.0 / (ss.max(1) as f32);
        for local_y in 0..strip_rh {
            let global_sy = strip_sy0 + local_y;
            let out_y = global_sy / ss;
            if out_y < sh.screen_min_y || out_y >= sh.screen_max_y {
                continue;
            }
            let py_center = (global_sy as f32 + 0.5) * inv_ss;
            let row_start = (local_y as usize) * row_w;
            for local_x in 0..tile_rw {
                let global_sx = tile_sx0 + local_x;
                let out_x = global_sx / ss;
                if out_x < sh.screen_min_x || out_x >= sh.screen_max_x {
                    continue;
                }
                let sa = sh.sample_shadow_alpha((global_sx as f32 + 0.5) * inv_ss, py_center);
                if sa > 0.002 {
                    let cell = &mut buf[row_start + (local_x as usize)];
                    *cell = darken_bg_premul(*cell, sa);
                }
            }
        }
    }
}

#[inline]
fn premul_color(color: ColorRgba) -> [f32; 4] {
    let a = color.a.clamp(0.0, 1.0);
    [
        color.r.clamp(0.0, 1.0) * a,
        color.g.clamp(0.0, 1.0) * a,
        color.b.clamp(0.0, 1.0) * a,
        a,
    ]
}

/// Zero-allocation stack Sutherland-Hodgman clipper against a single clip-space halfspace.
#[inline]
fn clip_polygon_halfspace(
    input: &[ClipVertex],
    dist_fn: impl Fn(&ClipVertex) -> f32,
    out: &mut [ClipVertex; 12],
) -> usize {
    let n = input.len();
    if n == 0 {
        return 0;
    }
    let mut len = 0usize;
    for i in 0..n {
        let cur = input[i];
        let next = input[(i + 1) % n];
        let d_cur = dist_fn(&cur);
        let d_next = dist_fn(&next);
        if !d_cur.is_finite() || !d_next.is_finite() {
            return 0;
        }
        let cur_in = d_cur >= 0.0;
        let next_in = d_next >= 0.0;
        if cur_in && len < out.len() {
            out[len] = cur;
            len += 1;
        }
        if cur_in != next_in && len < out.len() {
            let d_cur_64 = f64::from(d_cur);
            let d_next_64 = f64::from(d_next);
            let denom_64 = d_cur_64 - d_next_64;
            if denom_64.is_finite() && denom_64.abs() > 1e-12 {
                let t = (d_cur_64 / denom_64).clamp(0.0, 1.0);
                if t.is_finite() {
                    let interp = cur.lerp(next, t);
                    if interp.clip.x.is_finite()
                        && interp.clip.y.is_finite()
                        && interp.clip.z.is_finite()
                        && interp.clip.w.is_finite()
                    {
                        out[len] = interp;
                        len += 1;
                    }
                }
            }
        }
    }
    len
}

/// Clips a triangle against all 6 view frustum planes plus `w >= w_min` so near-straddling
/// huge triangles (and tiny `near` planes like `1e-6`) never suffer `f32` screen-space
/// precision collapse or `edge_fn` overflow.
#[inline]
fn clip_triangle_frustum_stack(
    tri: [ClipVertex; 3],
    w_min: f32,
    out: &mut [ClipVertex; 12],
) -> usize {
    let mut buf_a = [tri[0]; 12];
    let mut buf_b = [tri[0]; 12];
    buf_a[0] = tri[0];
    buf_a[1] = tri[1];
    buf_a[2] = tri[2];
    let mut len = 3usize;

    let planes: [fn(&ClipVertex, f32) -> f32; 7] = [
        |v, _| v.clip.z,
        |v, wm| v.clip.w - wm,
        |v, _| v.clip.w - v.clip.z,
        |v, _| v.clip.w + v.clip.x,
        |v, _| v.clip.w - v.clip.x,
        |v, _| v.clip.w + v.clip.y,
        |v, _| v.clip.w - v.clip.y,
    ];
    for (step, plane_fn) in planes.iter().enumerate() {
        len = if step % 2 == 0 {
            clip_polygon_halfspace(&buf_a[..len], |v| plane_fn(v, w_min), &mut buf_b)
        } else {
            clip_polygon_halfspace(&buf_b[..len], |v| plane_fn(v, w_min), &mut buf_a)
        };
        if len < 3 {
            return 0;
        }
    }
    // 7 planes (odd count) => final result resides in `buf_b`.
    out[..len].copy_from_slice(&buf_b[..len]);
    len
}

#[inline]
fn project_to_screen(v: ClipVertex, width: f32, height: f32, w_min: f32) -> ScreenVertex {
    let inv_w = 1.0 / v.clip.w.max(w_min);
    let ndc_x = v.clip.x * inv_w;
    let ndc_y = v.clip.y * inv_w;
    let ndc_z = v.clip.z * inv_w;
    ScreenVertex {
        sx: (ndc_x * 0.5 + 0.5) * width,
        sy: (0.5 - ndc_y * 0.5) * height,
        sz: ndc_z,
        inv_w,
        world_pos_over_w: v.world_pos * inv_w,
        world_normal_over_w: v.world_normal * inv_w,
        world_tangent_over_w: [
            v.world_tangent[0] * inv_w,
            v.world_tangent[1] * inv_w,
            v.world_tangent[2] * inv_w,
            v.world_tangent[3],
        ],
        uv_over_w: Vec2::new(v.uv.x * inv_w, v.uv.y * inv_w),
        color_over_w: [
            v.color.r * inv_w,
            v.color.g * inv_w,
            v.color.b * inv_w,
            v.color.a * inv_w,
        ],
    }
}

#[inline]
fn prepare_triangle<'a>(
    tri: [ScreenVertex; 3],
    resolved: ResolvedTriangleMaterial<'a>,
    lighting: &PreparedLighting,
    width: u32,
    height: u32,
) -> Option<PreparedTriangle<'a>> {
    let [v0, v1, v2] = tri;
    for v in &tri {
        if !v.sx.is_finite()
            || !v.sy.is_finite()
            || !v.sz.is_finite()
            || !v.inv_w.is_finite()
            || !v.world_pos_over_w.is_finite()
            || !v.world_normal_over_w.is_finite()
            || v.world_tangent_over_w.iter().any(|c| !c.is_finite())
            || !v.uv_over_w.is_finite()
            || v.color_over_w.iter().any(|c| !c.is_finite())
        {
            return None;
        }
    }
    let area = edge_fn(v0.sx, v0.sy, v1.sx, v1.sy, v2.sx, v2.sy);
    if !area.is_finite() || area.abs() < 1e-5 {
        return None;
    }

    let is_backface = area < 0.0;
    if is_backface && !resolved.material.double_sided {
        return None;
    }

    let min_z = v0.sz.min(v1.sz).min(v2.sz);
    let max_z = v0.sz.max(v1.sz).max(v2.sz);
    if max_z < 0.0 || min_z > 1.0 {
        return None;
    }

    let (a, b, c, inv_area) = if area > 0.0 {
        (v0, v1, v2, 1.0 / area)
    } else {
        (v0, v2, v1, -1.0 / area)
    };

    let min_x = a.sx.min(b.sx).min(c.sx).floor().max(0.0) as i32;
    let max_x = a.sx.max(b.sx).max(c.sx).ceil().min((width as f32) - 1.0) as i32;
    let min_y = a.sy.min(b.sy).min(c.sy).floor().max(0.0) as i32;
    let max_y = a.sy.max(b.sy).max(c.sy).ceil().min((height as f32) - 1.0) as i32;

    if min_x > max_x || min_y > max_y {
        return None;
    }

    if !resolved.material.base_color.a.is_finite()
        || !resolved.material.metallic.is_finite()
        || !resolved.material.roughness.is_finite()
        || matches!(resolved.alpha_mode, AlphaMode3D::Mask(c) if !c.is_finite())
    {
        return None;
    }
    let base_alpha = if matches!(resolved.alpha_mode, AlphaMode3D::Opaque) {
        1.0
    } else {
        resolved.material.base_color.a.clamp(0.0, 1.0)
    };
    if base_alpha <= 0.0 {
        return None;
    }

    let base_albedo = resolved.material.base_color.rgb().to_linear_fast();
    let metallic = resolved.material.metallic.clamp(0.0, 1.0);
    let one_minus_metallic = 1.0 - metallic;
    let roughness = resolved.material.roughness.clamp(0.04, 1.0);
    let shininess = 4.0 + (1.0 - roughness) * (1.0 - roughness) * 124.0;
    let spec_energy = ((shininess + 2.0) * 0.125) * (1.0 - roughness * 0.65);
    let spec_cutoff = (1e-4_f32 / spec_energy.max(1e-4)).powf(1.0 / shininess);
    let ambient_scale = 1.0 - 0.35 * metallic;
    let metal_fill_coeff = metallic * 0.45;
    let base_f0 = Vec3::new(0.04, 0.04, 0.04).lerp(base_albedo, metallic);
    let base_ambient_lit = base_albedo.component_mul(lighting.ambient_linear) * ambient_scale;
    let has_normal_map = resolved.normal_texture.is_some() && resolved.normal_scale > 0.0;
    let has_any_texture = resolved.base_color_texture.is_some()
        || resolved.emissive_texture.is_some()
        || has_normal_map;
    let has_per_pixel_albedo = resolved.base_color_texture.is_some() || resolved.apply_vertex_color;

    let dw0_dx = c.sy - b.sy;
    let dw0_dy = b.sx - c.sx;
    let dw1_dx = a.sy - c.sy;
    let dw1_dy = c.sx - a.sx;
    let dw2_dx = b.sy - a.sy;
    let dw2_dy = a.sx - b.sx;
    let ddepth_dx_64 = (f64::from(dw0_dx) * f64::from(a.sz)
        + f64::from(dw1_dx) * f64::from(b.sz)
        + f64::from(dw2_dx) * f64::from(c.sz))
        * f64::from(inv_area);
    let view_depth = ((1.0 / v0.inv_w) + (1.0 / v1.inv_w) + (1.0 / v2.inv_w)) * (1.0 / 3.0);
    if !dw0_dx.is_finite()
        || !dw0_dy.is_finite()
        || !dw1_dx.is_finite()
        || !dw1_dy.is_finite()
        || !dw2_dx.is_finite()
        || !dw2_dy.is_finite()
        || !ddepth_dx_64.is_finite()
        || !view_depth.is_finite()
    {
        return None;
    }

    Some(PreparedTriangle {
        a,
        b,
        c,
        inv_area,
        is_backface,
        min_x,
        max_x,
        min_y,
        max_y,
        dw0_dx,
        dw0_dy,
        dw1_dx,
        dw1_dy,
        dw2_dx,
        dw2_dy,
        ddepth_dx_64,
        resolved,
        base_albedo,
        base_alpha,
        metallic,
        one_minus_metallic,
        roughness,
        shininess,
        spec_energy,
        spec_cutoff,
        ambient_scale,
        metal_fill_coeff,
        base_f0,
        base_ambient_lit,
        has_per_pixel_albedo,
        has_any_texture,
        view_depth,
    })
}

/// Forward rasterizer used for alpha-masked (`MASK`) and translucent (`BLEND`) triangles.
#[allow(clippy::too_many_arguments)]
fn rasterize_prepared_triangle_in_strip(
    tri: &PreparedTriangle<'_>,
    is_translucent_pass: bool,
    lighting: &PreparedLighting,
    shadow_map: Option<&PreparedShadowMap>,
    eye_world: Vec3,
    tile_ox: i32,
    tile_rw: usize,
    strip_sy0: i32,
    strip_sy1: i32,
    color_buf: &mut [[f32; 4]],
    depth_buf: &mut [f32],
) {
    let y_start = tri.min_y.max(strip_sy0);
    let y_end = tri.max_y.min(strip_sy1 - 1);
    if y_start > y_end {
        return;
    }

    let a = &tri.a;
    let b = &tri.b;
    let c = &tri.c;
    let inv_area = tri.inv_area;
    let max_off_i = tri.max_x - tri.min_x;
    let max_off_f = max_off_i as f32;

    let start_sample_x = tri.min_x as f32 + 0.5;
    let start_sample_y = y_start as f32 + 0.5;
    let mut w0_row = edge_fn(b.sx, b.sy, c.sx, c.sy, start_sample_x, start_sample_y);
    let mut w1_row = edge_fn(c.sx, c.sy, a.sx, a.sy, start_sample_x, start_sample_y);
    let mut w2_row = edge_fn(a.sx, a.sy, b.sx, b.sy, start_sample_x, start_sample_y);

    let compute_fresnel = is_translucent_pass && tri.metallic < 0.5;

    for py in y_start..=y_end {
        let mut lo = 0.0_f32;
        let mut hi = max_off_f;
        let mut row_empty = false;

        for (w_val, dw) in [
            (w0_row, tri.dw0_dx),
            (w1_row, tri.dw1_dx),
            (w2_row, tri.dw2_dx),
        ] {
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
                let local_row_offset = ((py - strip_sy0) as usize) * tile_rw;
                let off_f = off_start as f32;
                let mut w0 = w0_row + tri.dw0_dx * off_f;
                let mut w1 = w1_row + tri.dw1_dx * off_f;
                let mut w2 = w2_row + tri.dw2_dx * off_f;

                for off in off_start..=off_end {
                    if w0 >= -1e-5 && w1 >= -1e-5 && w2 >= -1e-5 {
                        let l0 = w0 * inv_area;
                        let l1 = w1 * inv_area;
                        let l2 = w2 * inv_area;

                        let depth = l0 * a.sz + l1 * b.sz + l2 * c.sz;
                        if (0.0..=1.0).contains(&depth) {
                            let lx = (tri.min_x + off - tile_ox) as usize;
                            let idx = local_row_offset + lx;
                            if depth < depth_buf[idx] {
                                let inv_w = l0 * a.inv_w + l1 * b.inv_w + l2 * c.inv_w;
                                if inv_w > 1e-7 {
                                    let w = 1.0 / inv_w;

                                    let world_pos = Vec3::new(
                                        (a.world_pos_over_w.x * l0
                                            + b.world_pos_over_w.x * l1
                                            + c.world_pos_over_w.x * l2)
                                            * w,
                                        (a.world_pos_over_w.y * l0
                                            + b.world_pos_over_w.y * l1
                                            + c.world_pos_over_w.y * l2)
                                            * w,
                                        (a.world_pos_over_w.z * l0
                                            + b.world_pos_over_w.z * l1
                                            + c.world_pos_over_w.z * l2)
                                            * w,
                                    );
                                    let front_normal = Vec3::new(
                                        (a.world_normal_over_w.x * l0
                                            + b.world_normal_over_w.x * l1
                                            + c.world_normal_over_w.x * l2)
                                            * w,
                                        (a.world_normal_over_w.y * l0
                                            + b.world_normal_over_w.y * l1
                                            + c.world_normal_over_w.y * l2)
                                            * w,
                                        (a.world_normal_over_w.z * l0
                                            + b.world_normal_over_w.z * l1
                                            + c.world_normal_over_w.z * l2)
                                            * w,
                                    )
                                    .normalize_or(Vec3::UNIT_Z);
                                    let world_normal = if tri.is_backface {
                                        -front_normal
                                    } else {
                                        front_normal
                                    };

                                    let uv = if tri.has_any_texture {
                                        Vec2::new(
                                            (a.uv_over_w.x * l0
                                                + b.uv_over_w.x * l1
                                                + c.uv_over_w.x * l2)
                                                * w,
                                            (a.uv_over_w.y * l0
                                                + b.uv_over_w.y * l1
                                                + c.uv_over_w.y * l2)
                                                * w,
                                        )
                                    } else {
                                        Vec2::ZERO
                                    };

                                    let mut albedo = tri.base_albedo;
                                    let mut alpha = tri.base_alpha;
                                    if let Some(tex) = tri.resolved.base_color_texture {
                                        let sample = tex.sample_bilinear(uv);
                                        albedo =
                                            albedo.component_mul(sample.rgb().to_linear_fast());
                                        alpha *= sample.a.clamp(0.0, 1.0);
                                    }
                                    if tri.resolved.apply_vertex_color {
                                        let vcol = ColorRgba::new(
                                            ((a.color_over_w[0] * l0
                                                + b.color_over_w[0] * l1
                                                + c.color_over_w[0] * l2)
                                                * w)
                                                .clamp(0.0, 1.0),
                                            ((a.color_over_w[1] * l0
                                                + b.color_over_w[1] * l1
                                                + c.color_over_w[1] * l2)
                                                * w)
                                                .clamp(0.0, 1.0),
                                            ((a.color_over_w[2] * l0
                                                + b.color_over_w[2] * l1
                                                + c.color_over_w[2] * l2)
                                                * w)
                                                .clamp(0.0, 1.0),
                                            ((a.color_over_w[3] * l0
                                                + b.color_over_w[3] * l1
                                                + c.color_over_w[3] * l2)
                                                * w)
                                                .clamp(0.0, 1.0),
                                        );
                                        albedo = albedo.component_mul(vcol.rgb().to_linear_fast());
                                        alpha *= vcol.a;
                                    }

                                    let passed_alpha = match tri.resolved.alpha_mode {
                                        AlphaMode3D::Opaque => {
                                            alpha = 1.0;
                                            true
                                        }
                                        AlphaMode3D::Mask(cutoff) => {
                                            if alpha < cutoff {
                                                false
                                            } else {
                                                alpha = 1.0;
                                                true
                                            }
                                        }
                                        AlphaMode3D::Blend => alpha > 0.0,
                                    };

                                    if passed_alpha {
                                        let emissive_linear =
                                            if let Some(em_tex) = tri.resolved.emissive_texture {
                                                let sample = em_tex.sample_bilinear(uv);
                                                tri.resolved
                                                    .emissive_linear
                                                    .component_mul(sample.rgb().to_linear_fast())
                                            } else {
                                                tri.resolved.emissive_linear
                                            };

                                        let shading_normal =
                                            if let Some(norm_tex) = tri.resolved.normal_texture {
                                                let interp_t = Vec3::new(
                                                    (a.world_tangent_over_w[0] * l0
                                                        + b.world_tangent_over_w[0] * l1
                                                        + c.world_tangent_over_w[0] * l2)
                                                        * w,
                                                    (a.world_tangent_over_w[1] * l0
                                                        + b.world_tangent_over_w[1] * l1
                                                        + c.world_tangent_over_w[1] * l2)
                                                        * w,
                                                    (a.world_tangent_over_w[2] * l0
                                                        + b.world_tangent_over_w[2] * l1
                                                        + c.world_tangent_over_w[2] * l2)
                                                        * w,
                                                );
                                                let perturbed = perturb_world_normal(
                                                    front_normal,
                                                    interp_t,
                                                    a.world_tangent_over_w[3],
                                                    norm_tex,
                                                    uv,
                                                    tri.resolved.normal_scale,
                                                );
                                                if tri.is_backface {
                                                    -perturbed
                                                } else {
                                                    perturbed
                                                }
                                            } else {
                                                world_normal
                                            };

                                        let primary_shadow = if tri.resolved.receive_shadows {
                                            shadow_map
                                                .map(|sm| {
                                                    sm.sample_visibility(world_pos, world_normal)
                                                })
                                                .unwrap_or(1.0)
                                        } else {
                                            1.0
                                        };

                                        let view_dir =
                                            (eye_world - world_pos).normalize_or(Vec3::UNIT_Z);
                                        let fresnel_glass = if compute_fresnel {
                                            let n_dot_v =
                                                shading_normal.dot(view_dir).abs().clamp(0.0, 1.0);
                                            let om = 1.0 - n_dot_v;
                                            let om2 = om * om;
                                            0.04 + 0.96 * om2 * om2 * om
                                        } else {
                                            0.0
                                        };

                                        let shaded_rgb = shade_prepared_fragment(
                                            world_pos,
                                            shading_normal,
                                            view_dir,
                                            albedo,
                                            tri,
                                            emissive_linear,
                                            fresnel_glass,
                                            primary_shadow,
                                            lighting,
                                        );

                                        let effective_alpha = if is_translucent_pass {
                                            (alpha + fresnel_glass * 0.16 * (1.0 - alpha))
                                                .clamp(0.0, 0.98)
                                        } else {
                                            alpha
                                        };

                                        let src_premul = [
                                            shaded_rgb.x * effective_alpha,
                                            shaded_rgb.y * effective_alpha,
                                            shaded_rgb.z * effective_alpha,
                                            effective_alpha,
                                        ];

                                        if !is_translucent_pass && effective_alpha >= 0.999 {
                                            depth_buf[idx] = depth;
                                            color_buf[idx] = src_premul;
                                        } else {
                                            let dst = color_buf[idx];
                                            let inv_a = 1.0 - effective_alpha;
                                            color_buf[idx] = [
                                                src_premul[0] + dst[0] * inv_a,
                                                src_premul[1] + dst[1] * inv_a,
                                                src_premul[2] + dst[2] * inv_a,
                                                effective_alpha + dst[3] * inv_a,
                                            ];
                                        }
                                    }
                                }
                            }
                        }
                    }

                    w0 += tri.dw0_dx;
                    w1 += tri.dw1_dx;
                    w2 += tri.dw2_dx;
                }
            }
        }

        w0_row += tri.dw0_dy;
        w1_row += tri.dw1_dy;
        w2_row += tri.dw2_dy;
    }
}

#[inline]
fn edge_fn(ax: f32, ay: f32, bx: f32, by: f32, px: f32, py: f32) -> f32 {
    (px - ax) * (by - ay) - (py - ay) * (bx - ax)
}

#[inline]
#[allow(clippy::too_many_arguments)]
fn shade_prepared_fragment(
    world_pos: Vec3,
    normal: Vec3,
    view_dir: Vec3,
    albedo: Vec3,
    tri: &PreparedTriangle<'_>,
    emissive_linear: Vec3,
    fresnel_glass: f32,
    primary_shadow: f32,
    lighting: &PreparedLighting,
) -> Vec3 {
    let (f0, mut lit_rgb) = if tri.has_per_pixel_albedo {
        let f0 = Vec3::new(0.04, 0.04, 0.04).lerp(albedo, tri.metallic);
        let amb = albedo.component_mul(lighting.ambient_linear) * tri.ambient_scale;
        (f0, amb)
    } else {
        (tri.base_f0, tri.base_ambient_lit)
    };

    if fresnel_glass > 0.0 {
        let glass_refl = fresnel_glass * 0.22 * (1.0 - tri.roughness * 0.5);
        lit_rgb = lit_rgb + Vec3::new(0.88, 0.94, 1.0) * glass_refl;
    }

    if lighting.has_studio_ibl {
        let raw_ndv = normal.dot(view_dir);
        let n_dot_v = if raw_ndv.is_finite() {
            raw_ndv.clamp(0.0, 1.0)
        } else {
            0.0
        };
        if lighting.environment_preset != StudioEnvPreset::None
            && lighting.environment_intensity > 0.0
        {
            let reflect_dir = normal * (2.0 * normal.dot(view_dir)) - view_dir;
            let env_spec =
                sample_studio_environment(lighting.environment_preset, reflect_dir, tri.roughness);
            let om = 1.0 - n_dot_v;
            let om2 = om * om;
            let om5 = om2 * om2 * om;
            let inv_r = 1.0 - tri.roughness;
            let max_f = Vec3::new(inv_r.max(f0.x), inv_r.max(f0.y), inv_r.max(f0.z));
            let fresnel = f0 + (max_f - f0) * om5;
            lit_rgb = lit_rgb + env_spec.component_mul(fresnel) * lighting.environment_intensity;

            let env_diff =
                sample_studio_environment_irradiance(lighting.environment_preset, normal);
            lit_rgb = lit_rgb
                + albedo.component_mul(env_diff)
                    * (tri.one_minus_metallic * 0.24 * lighting.environment_intensity);

            if fresnel_glass > 0.0 {
                let glass_env_scale = fresnel_glass
                    * 0.65
                    * lighting.environment_intensity
                    * (1.0 - tri.roughness * 0.45);
                lit_rgb = lit_rgb + env_spec * glass_env_scale;
            }
        }

        if lighting.effective_rim_intensity > 0.0 {
            lit_rgb = lit_rgb
                + evaluate_studio_rim_and_fill(
                    lighting.environment_preset,
                    normal,
                    n_dot_v,
                    lighting.effective_rim_intensity,
                );
        }
    }

    for (light_idx, light) in lighting.directional.iter().enumerate() {
        let n_dot_l = normal.dot(light.light_dir);
        if n_dot_l <= 0.0 {
            continue;
        }
        let shadow_vis = if light_idx == 0 { primary_shadow } else { 1.0 };
        if shadow_vis <= 0.0 {
            continue;
        }
        lit_rgb = lit_rgb
            + accumulate_prepared_light(
                normal,
                view_dir,
                light.light_dir,
                light.radiance,
                n_dot_l,
                albedo,
                f0,
                tri,
            ) * shadow_vis;
    }

    for light in &lighting.point {
        let to_light = light.position - world_pos;
        let dist_sq = to_light.length_sq();
        if !dist_sq.is_finite() || dist_sq <= 1e-12 {
            continue;
        }
        let inv_dist = 1.0 / dist_sq.sqrt();
        let light_dir = to_light * inv_dist;
        let n_dot_l = normal.dot(light_dir);
        if !n_dot_l.is_finite() || n_dot_l <= 0.0 {
            continue;
        }
        let falloff_term = dist_sq * light.inv_range_sq_4;
        let attenuation = if falloff_term.is_finite() && falloff_term >= 0.0 {
            1.0 / (1.0 + falloff_term)
        } else {
            0.0
        };
        let radiance = light.radiance_base * attenuation;
        lit_rgb = lit_rgb
            + accumulate_prepared_light(
                normal, view_dir, light_dir, radiance, n_dot_l, albedo, f0, tri,
            );
    }

    let tone_map = |c: f32| -> f32 {
        if c.is_nan() || c <= 0.0 {
            0.0
        } else if !c.is_finite() {
            1.0 / 0.35
        } else {
            c / (1.0 + 0.35 * c)
        }
    };
    let sanitize_emissive = |e: f32| -> f32 {
        if e.is_nan() || e <= 0.0 {
            0.0
        } else if !e.is_finite() {
            1.0
        } else {
            e
        }
    };
    let mapped_x = tone_map(lit_rgb.x);
    let mapped_y = tone_map(lit_rgb.y);
    let mapped_z = tone_map(lit_rgb.z);

    Vec3::new(
        linear_to_srgb_fast(mapped_x + sanitize_emissive(emissive_linear.x)),
        linear_to_srgb_fast(mapped_y + sanitize_emissive(emissive_linear.y)),
        linear_to_srgb_fast(mapped_z + sanitize_emissive(emissive_linear.z)),
    )
}

#[inline]
#[allow(clippy::too_many_arguments)]
fn accumulate_prepared_light(
    normal: Vec3,
    view_dir: Vec3,
    light_dir: Vec3,
    radiance: Vec3,
    n_dot_l: f32,
    albedo: Vec3,
    f0: Vec3,
    tri: &PreparedTriangle<'_>,
) -> Vec3 {
    let diffuse = albedo * (tri.one_minus_metallic * n_dot_l);
    let half_vec = (light_dir + view_dir).normalize_or(normal);
    let n_dot_h = normal.dot(half_vec);
    let spec_factor = if n_dot_h >= tri.spec_cutoff {
        fast_pow_unit(n_dot_h, tri.shininess) * tri.spec_energy * n_dot_l
    } else {
        0.0
    };
    let metal_fill = tri.metal_fill_coeff * n_dot_l;
    let specular = f0 * (spec_factor + metal_fill);
    (diffuse + specular).component_mul(radiance)
}

#[allow(clippy::too_many_arguments)]
fn downsample_and_pack_strip(
    src: &[[f32; 4]],
    ss: u32,
    tile_out_w: usize,
    strip_out_h: usize,
    out_x0: usize,
    strip_rel_y0: usize,
    out_w: usize,
    alpha_mode: AlphaMode,
    out_is_zeroed: bool,
    band_out_pixels: &mut [u8],
) {
    if ss == 2 {
        let src_w = tile_out_w * 2;
        for ly in 0..strip_out_h {
            let src_row0 = (ly * 2) * src_w;
            let src_row1 = src_row0 + src_w;
            let dst_row = ((strip_rel_y0 + ly) * out_w + out_x0) * 4;
            for lx in 0..tile_out_w {
                let sx = lx * 2;
                let s00 = src[src_row0 + sx];
                let s10 = src[src_row0 + sx + 1];
                let s01 = src[src_row1 + sx];
                let s11 = src[src_row1 + sx + 1];
                let a = (s00[3] + s10[3] + s01[3] + s11[3]) * 0.25;
                let dst = &mut band_out_pixels[dst_row + lx * 4..dst_row + lx * 4 + 4];
                if !a.is_finite() || a <= 1e-5 {
                    if !out_is_zeroed {
                        dst.copy_from_slice(&[0, 0, 0, 0]);
                    }
                    continue;
                }
                let pr = (s00[0] + s10[0] + s01[0] + s11[0]) * 0.25;
                let pg = (s00[1] + s10[1] + s01[1] + s11[1]) * 0.25;
                let pb = (s00[2] + s10[2] + s01[2] + s11[2]) * 0.25;
                pack_pixel_rgba8(pr, pg, pb, a, alpha_mode, dst);
            }
        }
    } else {
        for ly in 0..strip_out_h {
            let src_row = ly * tile_out_w;
            let dst_row = ((strip_rel_y0 + ly) * out_w + out_x0) * 4;
            for lx in 0..tile_out_w {
                let [pr, pg, pb, a] = src[src_row + lx];
                let dst = &mut band_out_pixels[dst_row + lx * 4..dst_row + lx * 4 + 4];
                if !a.is_finite() || a <= 1e-5 {
                    if !out_is_zeroed {
                        dst.copy_from_slice(&[0, 0, 0, 0]);
                    }
                    continue;
                }
                pack_pixel_rgba8(pr, pg, pb, a, alpha_mode, dst);
            }
        }
    }
}

#[inline]
fn pack_pixel_rgba8(pr: f32, pg: f32, pb: f32, a: f32, alpha_mode: AlphaMode, dst: &mut [u8]) {
    let clamped_a = if a.is_finite() {
        a.clamp(0.0, 1.0)
    } else {
        0.0
    };
    match alpha_mode {
        AlphaMode::Premultiplied => {
            dst[0] = float_to_u8(pr);
            dst[1] = float_to_u8(pg);
            dst[2] = float_to_u8(pb);
            dst[3] = float_to_u8(clamped_a);
        }
        AlphaMode::Straight => {
            if clamped_a > 1e-5 {
                let inv_a = 1.0 / clamped_a;
                dst[0] = float_to_u8(pr * inv_a);
                dst[1] = float_to_u8(pg * inv_a);
                dst[2] = float_to_u8(pb * inv_a);
                dst[3] = float_to_u8(clamped_a);
            } else {
                dst[0] = 0;
                dst[1] = 0;
                dst[2] = 0;
                dst[3] = 0;
            }
        }
    }
}

#[inline]
fn to_premultiplied_f32(px: &[u8; 4], mode: AlphaMode) -> (f32, f32, f32, f32) {
    const INV_255: f32 = 1.0 / 255.0;
    let r = f32::from(px[0]) * INV_255;
    let g = f32::from(px[1]) * INV_255;
    let b = f32::from(px[2]) * INV_255;
    let a = f32::from(px[3]) * INV_255;
    match mode {
        AlphaMode::Premultiplied => (r, g, b, a),
        AlphaMode::Straight => (r * a, g * a, b * a, a),
    }
}
