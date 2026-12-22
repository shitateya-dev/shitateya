use serde::{Deserialize, Serialize};

use crate::features::scene3d::domain::animation::{
    evaluate_camera_at_time, evaluate_transform_at_time,
};
use crate::features::scene3d::domain::math::{
    float_to_u8, linear_to_srgb, transform_normal, ColorRgba, Vec2, Vec3, Vec4,
};
use crate::features::scene3d::domain::mesh::{AlphaMode3D, MeshTexture3D};
use crate::features::scene3d::domain::scene::{
    AlphaMode, BackgroundMode, LightingRig, Material3D, RenderSettings, Scene3D, Scene3DError,
};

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
        Self {
            width,
            height,
            pixels: vec![0; (width as usize) * (height as usize) * 4],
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
                dst[0] = float_to_u8((f32::from(src[0]) / 255.0) / a);
                dst[1] = float_to_u8((f32::from(src[1]) / 255.0) / a);
                dst[2] = float_to_u8((f32::from(src[2]) / 255.0) / a);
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
    uv: Vec2,
    color: ColorRgba,
}

impl ClipVertex {
    fn lerp(self, other: Self, t: f32) -> Self {
        Self {
            clip: self.clip.lerp(other.clip, t),
            world_pos: self.world_pos.lerp(other.world_pos, t),
            world_normal: self.world_normal.lerp(other.world_normal, t),
            uv: Vec2::new(
                self.uv.x + (other.uv.x - self.uv.x) * t,
                self.uv.y + (other.uv.y - self.uv.y) * t,
            ),
            color: self.color.lerp(other.color, t),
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
    apply_vertex_color: bool,
}

impl ResolvedTriangleMaterial<'_> {
    fn is_translucent(&self) -> bool {
        // Per glTF 2.0 §3.9.4: only `BLEND` renders in the translucent pass;
        // `OPAQUE` and `MASK` always render in the opaque z-write pass regardless
        // of `baseColorFactor[3]` or `baseColorTexture` alpha.
        matches!(self.alpha_mode, AlphaMode3D::Blend)
    }
}

struct QueuedTranslucentTriangle<'a> {
    tri: [ScreenVertex; 3],
    view_depth: f32,
    resolved: ResolvedTriangleMaterial<'a>,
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
    if !time_sec.is_finite() || time_sec < 0.0 {
        return Err(Scene3DError::InvalidConfig(format!(
            "render time_sec ({time_sec}) must be finite and >= 0"
        )));
    }
    scene.validate()?;
    settings.validate()?;

    let ss = u32::from(settings.supersample);
    let rw = settings.width * ss;
    let rh = settings.height * ss;
    let pixel_count = (rw as usize) * (rh as usize);

    // Internal accumulation buffer stores premultiplied linear-ish sRGB RGBA in [0.0, 1.0].
    let mut color_buf = vec![[0.0_f32; 4]; pixel_count];
    let mut depth_buf = vec![f32::INFINITY; pixel_count];

    fill_background(&mut color_buf, rw, rh, settings.background);

    let camera = evaluate_camera_at_time(&scene.camera, &scene.camera_keyframes, time_sec);
    let aspect = rw as f32 / rh as f32;
    let view_proj = camera
        .projection_matrix(aspect)
        .mul_mat4(camera.view_matrix());
    let eye_world = camera.position;

    let mut translucent_queue: Vec<QueuedTranslucentTriangle<'_>> = Vec::new();

    // Pass 1: Render opaque & alpha-masked triangles with z-write enabled; queue translucent triangles.
    for obj in &scene.objects {
        if !obj.visible {
            continue;
        }
        let transform = evaluate_transform_at_time(&obj.transform, &obj.keyframes, time_sec);
        let model_mat = transform.to_matrix();
        let mvp = view_proj.mul_mat4(model_mat);
        let normal_mat = model_mat.normal_matrix_3x3();

        let apply_vertex_color = obj.use_mesh_materials && obj.mesh.has_vertex_colors;

        for (tri_idx, tri) in obj.mesh.indices.as_chunks::<3>().0.iter().enumerate() {
            let v0 = obj.mesh.vertices[tri[0] as usize];
            let v1 = obj.mesh.vertices[tri[1] as usize];
            let v2 = obj.mesh.vertices[tri[2] as usize];

            let tri_mat_idx = if obj.use_mesh_materials {
                obj.mesh.triangle_materials.get(tri_idx).copied().flatten()
            } else {
                None
            };
            let resolved = match tri_mat_idx.and_then(|idx| obj.mesh.materials.get(idx as usize)) {
                Some(mesh_mat) => {
                    let ef = mesh_mat.emissive_factor;
                    let emissive_linear = if ef[0] > 0.0 || ef[1] > 0.0 || ef[2] > 0.0 {
                        Vec3::new(ef[0], ef[1], ef[2])
                    } else {
                        mesh_mat.emissive.to_linear()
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
                        apply_vertex_color,
                    }
                }
                None => {
                    let mut fallback = obj.material;
                    if apply_vertex_color {
                        fallback.base_color = ColorRgba::WHITE;
                    }
                    let alpha_mode = if fallback.base_color.a < 0.99 {
                        AlphaMode3D::Blend
                    } else {
                        AlphaMode3D::Opaque
                    };
                    ResolvedTriangleMaterial {
                        material: fallback,
                        alpha_mode,
                        emissive_linear: fallback.emissive.to_linear(),
                        base_color_texture: None,
                        emissive_texture: None,
                        apply_vertex_color,
                    }
                }
            };

            let c0 = ClipVertex {
                clip: mvp.mul_vec4(Vec4::from_vec3(v0.position, 1.0)),
                world_pos: model_mat.transform_point(v0.position),
                world_normal: transform_normal(&normal_mat, v0.normal),
                uv: v0.uv,
                color: v0.color,
            };
            let c1 = ClipVertex {
                clip: mvp.mul_vec4(Vec4::from_vec3(v1.position, 1.0)),
                world_pos: model_mat.transform_point(v1.position),
                world_normal: transform_normal(&normal_mat, v1.normal),
                uv: v1.uv,
                color: v1.color,
            };
            let c2 = ClipVertex {
                clip: mvp.mul_vec4(Vec4::from_vec3(v2.position, 1.0)),
                world_pos: model_mat.transform_point(v2.position),
                world_normal: transform_normal(&normal_mat, v2.normal),
                uv: v2.uv,
                color: v2.color,
            };

            let is_translucent = resolved.is_translucent();
            let clipped = clip_triangle_near_plane([c0, c1, c2]);
            for clipped_tri in clipped {
                let s0 = project_to_screen(clipped_tri[0], rw as f32, rh as f32);
                let s1 = project_to_screen(clipped_tri[1], rw as f32, rh as f32);
                let s2 = project_to_screen(clipped_tri[2], rw as f32, rh as f32);
                if is_translucent {
                    // `clip.w == -view_z` in right-handed perspective projection, so `1 / inv_w`
                    // is the positive linear view-space depth from the camera.
                    let view_depth = ((1.0 / s0.inv_w) + (1.0 / s1.inv_w) + (1.0 / s2.inv_w)) / 3.0;
                    translucent_queue.push(QueuedTranslucentTriangle {
                        tri: [s0, s1, s2],
                        view_depth,
                        resolved,
                    });
                } else {
                    rasterize_triangle(
                        [s0, s1, s2],
                        &resolved,
                        false,
                        &scene.lighting,
                        eye_world,
                        rw,
                        rh,
                        &mut color_buf,
                        &mut depth_buf,
                    );
                }
            }
        }
    }

    // Pass 2: Sort translucent triangles back-to-front by view-space depth and alpha-composite
    // with depth testing against opaque geometry and z-write disabled.
    if !translucent_queue.is_empty() {
        translucent_queue.sort_by(|a, b| b.view_depth.total_cmp(&a.view_depth));
        for item in &translucent_queue {
            rasterize_triangle(
                item.tri,
                &item.resolved,
                true,
                &scene.lighting,
                eye_world,
                rw,
                rh,
                &mut color_buf,
                &mut depth_buf,
            );
        }
    }

    let final_premul = if ss == 2 {
        downsample_2x2(&color_buf, settings.width, settings.height)
    } else {
        color_buf
    };

    let pixels = pack_rgba8(&final_premul, settings.alpha_mode);
    RgbaImageBuffer::from_raw_rgba(settings.width, settings.height, pixels, settings.alpha_mode)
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
                    dst[0] = float_to_u8(out_pr / out_a);
                    dst[1] = float_to_u8(out_pg / out_a);
                    dst[2] = float_to_u8(out_pb / out_a);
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

fn fill_background(buf: &mut [[f32; 4]], width: u32, height: u32, mode: BackgroundMode) {
    match mode {
        BackgroundMode::Transparent => {}
        BackgroundMode::Solid { color } => {
            let premul = premul_color(color);
            buf.fill(premul);
        }
        BackgroundMode::VerticalGradient { top, bottom } => {
            let denom = (height.saturating_sub(1)).max(1) as f32;
            for y in 0..height {
                let t = y as f32 / denom;
                let premul = premul_color(top.lerp(bottom, t));
                let row_start = (y as usize) * (width as usize);
                buf[row_start..row_start + width as usize].fill(premul);
            }
        }
    }
}

fn premul_color(color: ColorRgba) -> [f32; 4] {
    let a = color.a.clamp(0.0, 1.0);
    [
        color.r.clamp(0.0, 1.0) * a,
        color.g.clamp(0.0, 1.0) * a,
        color.b.clamp(0.0, 1.0) * a,
        a,
    ]
}

/// Clips a triangle against the near plane `z_clip >= 0.0` (with `w_clip > 0`) in clip space.
fn clip_triangle_near_plane(tri: [ClipVertex; 3]) -> Vec<[ClipVertex; 3]> {
    let mut poly: Vec<ClipVertex> = Vec::with_capacity(4);
    let inside = |v: &ClipVertex| v.clip.z >= 0.0 && v.clip.w > 1e-5;

    for i in 0..3 {
        let cur = tri[i];
        let next = tri[(i + 1) % 3];
        let cur_in = inside(&cur);
        let next_in = inside(&next);

        if cur_in {
            poly.push(cur);
        }
        if cur_in != next_in {
            let denom = cur.clip.z - next.clip.z;
            if denom.abs() > 1e-7 {
                let t = (cur.clip.z / denom).clamp(0.0, 1.0);
                poly.push(cur.lerp(next, t));
            }
        }
    }

    match poly.len() {
        3 => vec![[poly[0], poly[1], poly[2]]],
        4 => vec![[poly[0], poly[1], poly[2]], [poly[0], poly[2], poly[3]]],
        _ => Vec::new(),
    }
}

fn project_to_screen(v: ClipVertex, width: f32, height: f32) -> ScreenVertex {
    let inv_w = 1.0 / v.clip.w.max(1e-5);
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
        uv_over_w: Vec2::new(v.uv.x * inv_w, v.uv.y * inv_w),
        color_over_w: [
            v.color.r * inv_w,
            v.color.g * inv_w,
            v.color.b * inv_w,
            v.color.a * inv_w,
        ],
    }
}

#[allow(clippy::too_many_arguments)]
fn rasterize_triangle(
    tri: [ScreenVertex; 3],
    resolved: &ResolvedTriangleMaterial<'_>,
    is_translucent_pass: bool,
    lighting: &LightingRig,
    eye_world: Vec3,
    width: u32,
    height: u32,
    color_buf: &mut [[f32; 4]],
    depth_buf: &mut [f32],
) {
    let material = &resolved.material;
    let base_color_texture = resolved.base_color_texture;
    let emissive_texture = resolved.emissive_texture;
    let apply_vertex_color = resolved.apply_vertex_color;

    let [v0, v1, v2] = tri;
    // Screen coordinates have +Y downward, and `edge_fn(a, b, p) = (p - a) x (b - a)`.
    // Therefore CCW front-facing triangles in world/NDC space produce `area > 0.0`.
    let area = edge_fn(v0.sx, v0.sy, v1.sx, v1.sy, v2.sx, v2.sy);
    if area.abs() < 1e-5 {
        return;
    }

    let is_backface = area < 0.0;
    if is_backface && !material.double_sided {
        return;
    }

    // Reorder winding so `signed_area` is always positive for unified edge tests.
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
        return;
    }

    let base_alpha = if matches!(resolved.alpha_mode, AlphaMode3D::Opaque) {
        1.0
    } else {
        material.base_color.a.clamp(0.0, 1.0)
    };
    if base_alpha <= 0.0 {
        return;
    }
    let base_albedo = material.base_color.rgb().to_linear();

    for py in min_y..=max_y {
        let sample_y = py as f32 + 0.5;
        let row_offset = (py as usize) * (width as usize);

        for px in min_x..=max_x {
            let sample_x = px as f32 + 0.5;
            let w0 = edge_fn(b.sx, b.sy, c.sx, c.sy, sample_x, sample_y);
            let w1 = edge_fn(c.sx, c.sy, a.sx, a.sy, sample_x, sample_y);
            let w2 = edge_fn(a.sx, a.sy, b.sx, b.sy, sample_x, sample_y);

            if w0 < -1e-5 || w1 < -1e-5 || w2 < -1e-5 {
                continue;
            }

            let l0 = w0 * inv_area;
            let l1 = w1 * inv_area;
            let l2 = w2 * inv_area;

            let depth = l0 * a.sz + l1 * b.sz + l2 * c.sz;
            if !(0.0..=1.0).contains(&depth) {
                continue;
            }

            let idx = row_offset + (px as usize);
            if depth >= depth_buf[idx] {
                continue;
            }

            let inv_w = l0 * a.inv_w + l1 * b.inv_w + l2 * c.inv_w;
            if inv_w <= 1e-7 {
                continue;
            }
            let w = 1.0 / inv_w;

            let world_pos =
                (a.world_pos_over_w * l0 + b.world_pos_over_w * l1 + c.world_pos_over_w * l2) * w;
            let mut world_normal = (a.world_normal_over_w * l0
                + b.world_normal_over_w * l1
                + c.world_normal_over_w * l2)
                * w;
            world_normal = world_normal.normalize_or(Vec3::UNIT_Z);
            if is_backface {
                world_normal = -world_normal;
            }

            let mut albedo = base_albedo;
            let mut alpha = base_alpha;
            let uv = if base_color_texture.is_some() || emissive_texture.is_some() {
                Some(Vec2::new(
                    (a.uv_over_w.x * l0 + b.uv_over_w.x * l1 + c.uv_over_w.x * l2) * w,
                    (a.uv_over_w.y * l0 + b.uv_over_w.y * l1 + c.uv_over_w.y * l2) * w,
                ))
            } else {
                None
            };
            if let Some(tex) = base_color_texture {
                let sample = tex.sample_bilinear(uv.expect("uv computed for base_color_texture"));
                albedo = albedo.component_mul(sample.rgb().to_linear());
                alpha *= sample.a.clamp(0.0, 1.0);
            }
            if apply_vertex_color {
                let vcol = ColorRgba::new(
                    ((a.color_over_w[0] * l0 + b.color_over_w[0] * l1 + c.color_over_w[0] * l2)
                        * w)
                        .clamp(0.0, 1.0),
                    ((a.color_over_w[1] * l0 + b.color_over_w[1] * l1 + c.color_over_w[1] * l2)
                        * w)
                        .clamp(0.0, 1.0),
                    ((a.color_over_w[2] * l0 + b.color_over_w[2] * l1 + c.color_over_w[2] * l2)
                        * w)
                        .clamp(0.0, 1.0),
                    ((a.color_over_w[3] * l0 + b.color_over_w[3] * l1 + c.color_over_w[3] * l2)
                        * w)
                        .clamp(0.0, 1.0),
                );
                albedo = albedo.component_mul(vcol.rgb().to_linear());
                alpha *= vcol.a;
            }

            match resolved.alpha_mode {
                AlphaMode3D::Opaque => {
                    // Per glTF 2.0 §3.9.4: `OPAQUE` ignores alpha from `baseColorFactor`,
                    // `baseColorTexture`, and `COLOR_0` and always writes full opacity + depth.
                    alpha = 1.0;
                }
                AlphaMode3D::Mask(cutoff) => {
                    if alpha < cutoff {
                        continue;
                    }
                    alpha = 1.0;
                }
                AlphaMode3D::Blend => {}
            }

            if alpha <= 0.0 {
                continue;
            }

            let emissive_linear = if let Some(em_tex) = emissive_texture {
                let sample = em_tex.sample_bilinear(uv.expect("uv computed for emissive_texture"));
                resolved
                    .emissive_linear
                    .component_mul(sample.rgb().to_linear())
            } else {
                resolved.emissive_linear
            };

            let fresnel_glass = if is_translucent_pass && material.metallic < 0.5 {
                let view_dir = (eye_world - world_pos).normalize_or(Vec3::UNIT_Z);
                let n_dot_v = world_normal.dot(view_dir).abs().clamp(0.0, 1.0);
                0.04 + 0.96 * (1.0 - n_dot_v).powi(5)
            } else {
                0.0
            };

            let shaded_rgb = shade_fragment_with_albedo(
                world_pos,
                world_normal,
                eye_world,
                albedo,
                material,
                emissive_linear,
                fresnel_glass,
                lighting,
            );

            let effective_alpha = if is_translucent_pass {
                (alpha + fresnel_glass * 0.16 * (1.0 - alpha)).clamp(0.0, 0.98)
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

fn edge_fn(ax: f32, ay: f32, bx: f32, by: f32, px: f32, py: f32) -> f32 {
    (px - ax) * (by - ay) - (py - ay) * (bx - ax)
}

/// Evaluates Blinn-Phong + metallic-roughness PBR-inspired direct + ambient illumination,
/// adding subtle Fresnel glass reflection and unattenuated linear emissive emission.
#[allow(clippy::too_many_arguments)]
fn shade_fragment_with_albedo(
    world_pos: Vec3,
    normal: Vec3,
    eye_world: Vec3,
    albedo: Vec3,
    material: &Material3D,
    emissive_linear: Vec3,
    fresnel_glass: f32,
    lighting: &LightingRig,
) -> Vec3 {
    let metallic = material.metallic.clamp(0.0, 1.0);
    let roughness = material.roughness.clamp(0.04, 1.0);

    let view_dir = (eye_world - world_pos).normalize_or(Vec3::UNIT_Z);
    let f0 = Vec3::new(0.04, 0.04, 0.04).lerp(albedo, metallic);
    let shininess = 4.0 + (1.0 - roughness).powi(2) * 124.0;
    let spec_energy = ((shininess + 2.0) / 8.0) * (1.0 - roughness * 0.65);

    let ambient_color = lighting.ambient.color.to_linear() * lighting.ambient.intensity;
    let mut lit_rgb = albedo.component_mul(ambient_color) * (1.0 - 0.35 * metallic);

    // Subtle Fresnel specular rim reflection on translucent dielectric glass surfaces.
    if fresnel_glass > 0.0 {
        let glass_refl = fresnel_glass * 0.22 * (1.0 - roughness * 0.5);
        lit_rgb = lit_rgb + Vec3::new(0.88, 0.94, 1.0) * glass_refl;
    }

    // Directional lights (`direction` is ray travel direction; surface->light is `-direction`).
    for light in &lighting.directional_lights {
        if !light.enabled || light.intensity <= 0.0 {
            continue;
        }
        let light_dir = (-light.direction).normalize_or(Vec3::UNIT_Z);
        let radiance = light.color.to_linear() * light.intensity;
        lit_rgb = lit_rgb
            + accumulate_light(
                normal,
                view_dir,
                light_dir,
                radiance,
                albedo,
                f0,
                metallic,
                shininess,
                spec_energy,
            );
    }

    // Point lights with smooth range falloff.
    for light in &lighting.point_lights {
        if !light.enabled || light.intensity <= 0.0 {
            continue;
        }
        let to_light = light.position - world_pos;
        let dist_sq = to_light.length_sq();
        let dist = dist_sq.sqrt();
        if dist <= 1e-6 {
            continue;
        }
        let light_dir = to_light * (1.0 / dist);
        let range_norm = dist / light.range.max(0.01);
        let attenuation = 1.0 / (1.0 + range_norm * range_norm * 4.0);
        let radiance = light.color.to_linear() * (light.intensity * attenuation);
        lit_rgb = lit_rgb
            + accumulate_light(
                normal,
                view_dir,
                light_dir,
                radiance,
                albedo,
                f0,
                metallic,
                shininess,
                spec_energy,
            );
    }

    // Gentle highlight compression on lit reflections; self-illuminated emissive is added
    // unattenuated so LED/neon materials glow vividly even on shadowed faces or dark ambient.
    let mapped_lit = Vec3::new(
        lit_rgb.x / (1.0 + 0.35 * lit_rgb.x),
        lit_rgb.y / (1.0 + 0.35 * lit_rgb.y),
        lit_rgb.z / (1.0 + 0.35 * lit_rgb.z),
    );
    let total_linear = Vec3::new(
        (mapped_lit.x + emissive_linear.x).clamp(0.0, 1.0),
        (mapped_lit.y + emissive_linear.y).clamp(0.0, 1.0),
        (mapped_lit.z + emissive_linear.z).clamp(0.0, 1.0),
    );
    Vec3::new(
        linear_to_srgb(total_linear.x),
        linear_to_srgb(total_linear.y),
        linear_to_srgb(total_linear.z),
    )
}

#[allow(clippy::too_many_arguments)]
fn accumulate_light(
    normal: Vec3,
    view_dir: Vec3,
    light_dir: Vec3,
    radiance: Vec3,
    albedo: Vec3,
    f0: Vec3,
    metallic: f32,
    shininess: f32,
    spec_energy: f32,
) -> Vec3 {
    let n_dot_l = normal.dot(light_dir).max(0.0);
    if n_dot_l <= 0.0 {
        return Vec3::ZERO;
    }
    let diffuse = albedo * ((1.0 - metallic) * n_dot_l);
    let half_vec = (light_dir + view_dir).normalize_or(normal);
    let n_dot_h = normal.dot(half_vec).max(0.0);
    let spec_factor = n_dot_h.powf(shininess) * spec_energy * n_dot_l;
    // Broad studio reflection fill keeps high-metallic surfaces (e.g. gold) vivid without an IBL cubemap.
    let metal_fill = metallic * 0.45 * n_dot_l;
    let specular = f0 * (spec_factor + metal_fill);
    (diffuse + specular).component_mul(radiance)
}

fn downsample_2x2(src: &[[f32; 4]], width: u32, height: u32) -> Vec<[f32; 4]> {
    let src_w = (width * 2) as usize;
    let mut out = vec![[0.0_f32; 4]; (width as usize) * (height as usize)];

    for y in 0..height as usize {
        for x in 0..width as usize {
            let s00 = src[(y * 2) * src_w + (x * 2)];
            let s10 = src[(y * 2) * src_w + (x * 2 + 1)];
            let s01 = src[(y * 2 + 1) * src_w + (x * 2)];
            let s11 = src[(y * 2 + 1) * src_w + (x * 2 + 1)];
            out[y * (width as usize) + x] = [
                (s00[0] + s10[0] + s01[0] + s11[0]) * 0.25,
                (s00[1] + s10[1] + s01[1] + s11[1]) * 0.25,
                (s00[2] + s10[2] + s01[2] + s11[2]) * 0.25,
                (s00[3] + s10[3] + s01[3] + s11[3]) * 0.25,
            ];
        }
    }
    out
}

fn pack_rgba8(premul_pixels: &[[f32; 4]], alpha_mode: AlphaMode) -> Vec<u8> {
    let mut out = Vec::with_capacity(premul_pixels.len() * 4);
    for &[pr, pg, pb, a] in premul_pixels {
        let clamped_a = a.clamp(0.0, 1.0);
        match alpha_mode {
            AlphaMode::Premultiplied => {
                out.push(float_to_u8(pr));
                out.push(float_to_u8(pg));
                out.push(float_to_u8(pb));
                out.push(float_to_u8(clamped_a));
            }
            AlphaMode::Straight => {
                if clamped_a > 1e-5 {
                    out.push(float_to_u8(pr / clamped_a));
                    out.push(float_to_u8(pg / clamped_a));
                    out.push(float_to_u8(pb / clamped_a));
                    out.push(float_to_u8(clamped_a));
                } else {
                    out.extend_from_slice(&[0, 0, 0, 0]);
                }
            }
        }
    }
    out
}

fn to_premultiplied_f32(px: &[u8; 4], mode: AlphaMode) -> (f32, f32, f32, f32) {
    let r = f32::from(px[0]) / 255.0;
    let g = f32::from(px[1]) / 255.0;
    let b = f32::from(px[2]) / 255.0;
    let a = f32::from(px[3]) / 255.0;
    match mode {
        AlphaMode::Premultiplied => (r, g, b, a),
        AlphaMode::Straight => (r * a, g * a, b * a, a),
    }
}
