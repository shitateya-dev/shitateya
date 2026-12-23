use std::f32::consts::TAU;

use serde::{Deserialize, Serialize};

use crate::features::scene3d::domain::math::{ColorRgb, ColorRgba, Vec2, Vec3};
use crate::features::scene3d::domain::scene::Scene3DError;

/// Maximum segment or ring count accepted by procedural mesh builders to prevent OOM/overflow.
const MAX_PRIMITIVE_SEGMENTS: u32 = 512;
/// Maximum subdivision count per axis accepted by `create_plane_mesh`.
const MAX_PLANE_SUBDIVISIONS: u32 = 256;
/// Maximum character count accepted by `create_extruded_text_mesh`.
const MAX_EXTRUDED_TEXT_CHARS: usize = 512;

#[inline]
fn normalize_zero_f32(value: f32) -> f32 {
    if value == 0.0 {
        0.0
    } else {
        value
    }
}

#[inline]
fn normalize_zero_vec2(v: Vec2) -> Vec2 {
    Vec2::new(normalize_zero_f32(v.x), normalize_zero_f32(v.y))
}

#[inline]
fn normalize_zero_vec3(v: Vec3) -> Vec3 {
    Vec3::new(
        normalize_zero_f32(v.x),
        normalize_zero_f32(v.y),
        normalize_zero_f32(v.z),
    )
}

#[inline]
fn has_forbidden_text_char(s: &str) -> bool {
    s.chars()
        .any(|ch| ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}'))
}

fn default_vertex_color() -> ColorRgba {
    ColorRgba::WHITE
}

/// Embedded RGBA8 texture image in sRGB straight-alpha space (pure domain type).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MeshTexture3D {
    pub width: u32,
    pub height: u32,
    /// Straight-alpha sRGB RGBA8 pixels (`width * height * 4` bytes).
    pub pixels: Vec<u8>,
}

impl MeshTexture3D {
    pub fn validate(&self) -> Result<(), Scene3DError> {
        let expected = (self.width as usize)
            .checked_mul(self.height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or_else(|| {
                Scene3DError::InvalidConfig("mesh texture dimensions overflow".to_string())
            })?;
        if self.width == 0 || self.height == 0 || self.pixels.len() != expected {
            return Err(Scene3DError::InvalidConfig(format!(
                "mesh texture pixel buffer ({}) does not match {}x{}x4 ({expected})",
                self.pixels.len(),
                self.width,
                self.height
            )));
        }
        Ok(())
    }

    /// Samples this sRGB RGBA8 texture at wrapped UV coordinates using bilinear filtering.
    #[inline]
    pub fn sample_bilinear(&self, uv: Vec2) -> ColorRgba {
        const INV_255: f32 = 1.0 / 255.0;
        let w = self.width as usize;
        let h = self.height as usize;
        let expected = w.checked_mul(h).and_then(|n| n.checked_mul(4));
        if w == 0 || h == 0 || expected.is_none_or(|n| self.pixels.len() < n) {
            return ColorRgba::WHITE;
        }
        let wrap01 = |t: f32| -> f64 {
            if !t.is_finite() {
                return 0.0;
            }
            let tf = f64::from(t);
            let r = tf - tf.floor();
            if (0.0..1.0).contains(&r) {
                r
            } else {
                0.0
            }
        };
        let u = wrap01(uv.x);
        let v = wrap01(uv.y);
        let max_xi = (w - 1) as isize;
        let max_yi = (h - 1) as isize;
        let fx_pos = u * (w as f64) - 0.5;
        let fy_pos = v * (h as f64) - 0.5;
        let x0_i = (fx_pos.floor() as isize).clamp(-1, max_xi);
        let y0_i = (fy_pos.floor() as isize).clamp(-1, max_yi);
        let tx = (fx_pos - x0_i as f64).clamp(0.0, 1.0) as f32;
        let ty = (fy_pos - y0_i as f64).clamp(0.0, 1.0) as f32;

        let x0 = if x0_i < 0 { w - 1 } else { x0_i as usize };
        let x1 = if x0 + 1 == w { 0 } else { x0 + 1 };
        let y0 = if y0_i < 0 { h - 1 } else { y0_i as usize };
        let y1 = if y0 + 1 == h { 0 } else { y0 + 1 };

        let row0 = y0 * w;
        let row1 = y1 * w;
        let o00 = (row0 + x0) * 4;
        let o10 = (row0 + x1) * 4;
        let o01 = (row1 + x0) * 4;
        let o11 = (row1 + x1) * 4;
        let px = &self.pixels;

        let w00 = (1.0 - tx) * (1.0 - ty) * INV_255;
        let w10 = tx * (1.0 - ty) * INV_255;
        let w01 = (1.0 - tx) * ty * INV_255;
        let w11 = tx * ty * INV_255;

        ColorRgba::new(
            normalize_zero_f32(
                f32::from(px[o00]) * w00
                    + f32::from(px[o10]) * w10
                    + f32::from(px[o01]) * w01
                    + f32::from(px[o11]) * w11,
            ),
            normalize_zero_f32(
                f32::from(px[o00 + 1]) * w00
                    + f32::from(px[o10 + 1]) * w10
                    + f32::from(px[o01 + 1]) * w01
                    + f32::from(px[o11 + 1]) * w11,
            ),
            normalize_zero_f32(
                f32::from(px[o00 + 2]) * w00
                    + f32::from(px[o10 + 2]) * w10
                    + f32::from(px[o01 + 2]) * w01
                    + f32::from(px[o11 + 2]) * w11,
            ),
            normalize_zero_f32(
                f32::from(px[o00 + 3]) * w00
                    + f32::from(px[o10 + 3]) * w10
                    + f32::from(px[o01 + 3]) * w01
                    + f32::from(px[o11 + 3]) * w11,
            ),
        )
    }
}

/// glTF 2.0 material alpha rendering mode.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AlphaMode3D {
    #[default]
    Opaque,
    Mask(f32),
    Blend,
}

impl AlphaMode3D {
    pub fn validate(&self) -> Result<(), Scene3DError> {
        if let Self::Mask(cutoff) = *self {
            if !cutoff.is_finite() || !(0.0..=1.0).contains(&cutoff) {
                return Err(Scene3DError::InvalidConfig(format!(
                    "mesh material alpha mask cutoff ({cutoff}) must be within [0.0, 1.0]"
                )));
            }
        }
        Ok(())
    }
}

/// Native per-primitive / per-face material parsed from glTF 2.0 (`.glb`/`.gltf`) or `.obj`/`.mtl`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct MeshMaterial3D {
    pub base_color: ColorRgba,
    pub metallic: f32,
    pub roughness: f32,
    pub emissive: ColorRgb,
    pub double_sided: bool,
    /// Optional index into `Mesh3D::textures` for the sRGB base-color texture map.
    #[serde(default)]
    pub base_color_texture: Option<u32>,
    /// Optional index into `Mesh3D::textures` for the sRGB emissive texture map (glTF 2.0 `emissiveTexture`).
    #[serde(default)]
    pub emissive_texture: Option<u32>,
    /// Alpha compositing mode (`Opaque`, `Mask(cutoff)`, or `Blend`).
    #[serde(default)]
    pub alpha_mode: AlphaMode3D,
    /// Linear-space self-illuminated emissive RGB factor (glTF 2.0 `emissiveFactor`).
    #[serde(default)]
    pub emissive_factor: [f32; 3],
}

impl Default for MeshMaterial3D {
    fn default() -> Self {
        Self {
            base_color: ColorRgba::WHITE,
            metallic: 0.20,
            roughness: 0.45,
            emissive: ColorRgb::BLACK,
            double_sided: true,
            base_color_texture: None,
            emissive_texture: None,
            alpha_mode: AlphaMode3D::Opaque,
            emissive_factor: [0.0, 0.0, 0.0],
        }
    }
}

impl MeshMaterial3D {
    pub fn validate(&self, texture_count: usize) -> Result<(), Scene3DError> {
        if !self.base_color.is_finite() || !self.emissive.is_finite() {
            return Err(Scene3DError::InvalidConfig(
                "mesh material colors must be finite".to_string(),
            ));
        }
        if self.base_color.r < 0.0 || self.base_color.g < 0.0 || self.base_color.b < 0.0 {
            return Err(Scene3DError::InvalidConfig(
                "mesh material base_color RGB components must be >= 0.0".to_string(),
            ));
        }
        if self.emissive.r < 0.0 || self.emissive.g < 0.0 || self.emissive.b < 0.0 {
            return Err(Scene3DError::InvalidConfig(
                "mesh material emissive RGB components must be >= 0.0".to_string(),
            ));
        }
        if self
            .emissive_factor
            .iter()
            .any(|v| !v.is_finite() || *v < 0.0)
        {
            return Err(Scene3DError::InvalidConfig(
                "mesh material emissive_factor components must be finite and >= 0.0".to_string(),
            ));
        }
        self.alpha_mode.validate()?;
        if !(0.0..=1.0).contains(&self.base_color.a) {
            return Err(Scene3DError::InvalidConfig(format!(
                "mesh material alpha ({}) must be within [0.0, 1.0]",
                self.base_color.a
            )));
        }
        if !self.metallic.is_finite() || !(0.0..=1.0).contains(&self.metallic) {
            return Err(Scene3DError::InvalidConfig(format!(
                "mesh material metallic ({}) must be within [0.0, 1.0]",
                self.metallic
            )));
        }
        if !self.roughness.is_finite() || !(0.0..=1.0).contains(&self.roughness) {
            return Err(Scene3DError::InvalidConfig(format!(
                "mesh material roughness ({}) must be within [0.0, 1.0]",
                self.roughness
            )));
        }
        if let Some(tex_idx) = self.base_color_texture {
            if !usize::try_from(tex_idx).is_ok_and(|idx| idx < texture_count) {
                return Err(Scene3DError::InvalidConfig(format!(
                    "mesh material base_color_texture index {tex_idx} out of bounds (textures={texture_count})"
                )));
            }
        }
        if let Some(tex_idx) = self.emissive_texture {
            if !usize::try_from(tex_idx).is_ok_and(|idx| idx < texture_count) {
                return Err(Scene3DError::InvalidConfig(format!(
                    "mesh material emissive_texture index {tex_idx} out of bounds (textures={texture_count})"
                )));
            }
        }
        Ok(())
    }
}

/// Single 3D mesh vertex with position, surface normal, UV coordinate, and optional vertex color.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Vertex3D {
    pub position: Vec3,
    pub normal: Vec3,
    pub uv: Vec2,
    #[serde(default = "default_vertex_color")]
    pub color: ColorRgba,
}

impl Vertex3D {
    pub const fn new(position: Vec3, normal: Vec3, uv: Vec2) -> Self {
        Self {
            position,
            normal,
            uv,
            color: ColorRgba::WHITE,
        }
    }

    pub const fn with_color(position: Vec3, normal: Vec3, uv: Vec2, color: ColorRgba) -> Self {
        Self {
            position,
            normal,
            uv,
            color,
        }
    }
}

/// Maximum allowed tangent-space normal perturbation scale (glTF 2.0 `normalTexture.scale`).
pub const MAX_NORMAL_MAP_SCALE: f32 = 4.0;

/// Tangent-space normal map binding paired with a `MeshMaterial3D` slot by index.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct NormalMapBinding3D {
    /// Index into `Mesh3D::textures` storing the linear RGB tangent-space normal map.
    pub texture_index: u32,
    /// Perturbation strength multiplier within `[0.0, 4.0]` (glTF 2.0 default `1.0`).
    pub scale: f32,
}

impl NormalMapBinding3D {
    pub const fn new(texture_index: u32, scale: f32) -> Self {
        Self {
            texture_index,
            scale,
        }
    }

    pub fn validate(&self, texture_count: usize) -> Result<(), Scene3DError> {
        if !usize::try_from(self.texture_index).is_ok_and(|idx| idx < texture_count) {
            return Err(Scene3DError::InvalidConfig(format!(
                "mesh normal map texture_index {} out of bounds (textures={texture_count})",
                self.texture_index
            )));
        }
        if !self.scale.is_finite() || !(0.0..=MAX_NORMAL_MAP_SCALE).contains(&self.scale) {
            return Err(Scene3DError::InvalidConfig(format!(
                "mesh normal map scale ({}) must be finite and within [0.0, {MAX_NORMAL_MAP_SCALE}]",
                self.scale
            )));
        }
        Ok(())
    }
}

/// Returns `true` when every pixel of `texture` has identical RGB channels (grayscale height map).
pub fn is_grayscale_texture(texture: &MeshTexture3D) -> bool {
    let expected = (texture.width as usize)
        .checked_mul(texture.height as usize)
        .and_then(|n| n.checked_mul(4));
    if texture.width == 0
        || texture.height == 0
        || expected.is_none_or(|n| texture.pixels.len() != n)
    {
        return false;
    }
    texture
        .pixels
        .as_chunks::<4>()
        .0
        .iter()
        .all(|px| px[0] == px[1] && px[1] == px[2])
}

/// Converts a grayscale height/bump map into a linear tangent-space RGB normal map using
/// wrapped central differences so seamless tiling textures remain continuous across borders.
pub fn height_map_to_normal_map(
    texture: &MeshTexture3D,
    strength: f32,
) -> Result<MeshTexture3D, Scene3DError> {
    texture.validate()?;
    if !strength.is_finite() || !(0.0..=MAX_NORMAL_MAP_SCALE).contains(&strength) {
        return Err(Scene3DError::InvalidConfig(format!(
            "bump-to-normal strength ({strength}) must be finite and within [0.0, {MAX_NORMAL_MAP_SCALE}]"
        )));
    }
    let w = texture.width as usize;
    let h = texture.height as usize;
    let height_at = |x: usize, y: usize| -> f32 {
        let off = (y * w + x) * 4;
        f32::from(texture.pixels[off]) / 255.0
    };
    let mut pixels = vec![0_u8; w * h * 4];
    for y in 0..h {
        let ym = if y == 0 { h - 1 } else { y - 1 };
        let yp = if y + 1 == h { 0 } else { y + 1 };
        for x in 0..w {
            let xm = if x == 0 { w - 1 } else { x - 1 };
            let xp = if x + 1 == w { 0 } else { x + 1 };
            let dx = (height_at(xp, y) - height_at(xm, y)) * strength;
            let dy = (height_at(x, yp) - height_at(x, ym)) * strength;
            // OpenGL / glTF 2.0 Green-Up tangent space: image row `y+1` moves down (`-Y`),
            // so height increasing downward tilts the surface normal upward (`+dy`).
            let n = Vec3::new(-dx, dy, 1.0).normalize_or(Vec3::UNIT_Z);
            let off = (y * w + x) * 4;
            pixels[off] = ((n.x * 0.5 + 0.5).clamp(0.0, 1.0) * 255.0).round() as u8;
            pixels[off + 1] = ((n.y * 0.5 + 0.5).clamp(0.0, 1.0) * 255.0).round() as u8;
            pixels[off + 2] = ((n.z * 0.5 + 0.5).clamp(0.0, 1.0) * 255.0).round() as u8;
            pixels[off + 3] = 255;
        }
    }
    Ok(MeshTexture3D {
        width: texture.width,
        height: texture.height,
        pixels,
    })
}

/// Indexed triangle mesh in local object space, with optional native per-primitive materials and textures.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Mesh3D {
    pub name: String,
    pub vertices: Vec<Vertex3D>,
    pub indices: Vec<u32>,
    #[serde(default)]
    pub materials: Vec<MeshMaterial3D>,
    #[serde(default)]
    pub triangle_materials: Vec<Option<u32>>,
    #[serde(default)]
    pub textures: Vec<MeshTexture3D>,
    #[serde(default)]
    pub has_vertex_colors: bool,
    /// Optional tangent-space normal map bindings parallel to `materials` (empty for legacy meshes).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub material_normal_maps: Vec<Option<NormalMapBinding3D>>,
    /// Optional per-vertex tangents `[tx, ty, tz, handedness]` parallel to `vertices`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tangents: Vec<[f32; 4]>,
}

impl Mesh3D {
    pub fn new(name: impl Into<String>, vertices: Vec<Vertex3D>, indices: Vec<u32>) -> Self {
        Self {
            name: name.into(),
            vertices,
            indices,
            materials: Vec::new(),
            triangle_materials: Vec::new(),
            textures: Vec::new(),
            has_vertex_colors: false,
            material_normal_maps: Vec::new(),
            tangents: Vec::new(),
        }
    }

    /// Returns the optional tangent-space normal map binding for `material_index`.
    pub fn material_normal_map(&self, material_index: usize) -> Option<NormalMapBinding3D> {
        self.material_normal_maps
            .get(material_index)
            .copied()
            .flatten()
    }

    /// Attaches or replaces the tangent-space normal map binding for `material_index`.
    pub fn set_material_normal_map(
        &mut self,
        material_index: usize,
        texture_index: u32,
        scale: f32,
    ) -> Result<(), Scene3DError> {
        if material_index >= self.materials.len() {
            return Err(Scene3DError::InvalidConfig(format!(
                "mesh '{}' material index {material_index} out of bounds (materials={})",
                self.name,
                self.materials.len()
            )));
        }
        let binding = NormalMapBinding3D::new(texture_index, scale);
        binding.validate(self.textures.len())?;
        if self.material_normal_maps.len() != self.materials.len() {
            self.material_normal_maps.resize(self.materials.len(), None);
        }
        self.material_normal_maps[material_index] = Some(binding);
        Ok(())
    }

    /// Deterministically computes orthogonalized per-vertex tangents `[tx, ty, tz, handedness]`
    /// from triangle UV derivatives, falling back to an orthonormal basis on degenerate UVs.
    pub fn compute_tangents_from_uv(&mut self) {
        self.tangents = vec![[1.0, 0.0, 0.0, 1.0]; self.vertices.len()];
        compute_tangents_from_uv_range(&self.vertices, &self.indices, 0, &mut self.tangents);
    }

    pub fn has_native_materials(&self) -> bool {
        !self.materials.is_empty() || self.has_vertex_colors
    }

    pub fn triangle_count(&self) -> usize {
        self.indices.len() / 3
    }

    pub fn validate(&self) -> Result<(), Scene3DError> {
        if has_forbidden_text_char(&self.name) {
            return Err(Scene3DError::InvalidConfig(
                "mesh name must not contain control or invisible separator characters".to_string(),
            ));
        }
        if self.vertices.is_empty() {
            return Err(Scene3DError::InvalidConfig(format!(
                "mesh '{}' has no vertices",
                self.name
            )));
        }
        if self.indices.len() < 3 || !self.indices.len().is_multiple_of(3) {
            return Err(Scene3DError::InvalidConfig(format!(
                "mesh '{}' index count ({}) must be a non-zero multiple of 3",
                self.name,
                self.indices.len()
            )));
        }
        let vcount = self.vertices.len();
        for (idx, v) in self.vertices.iter().enumerate() {
            if !v.position.is_finite()
                || !v.normal.is_finite()
                || !v.uv.is_finite()
                || !v.color.is_finite()
            {
                return Err(Scene3DError::InvalidConfig(format!(
                    "mesh '{}' vertex #{idx} contains non-finite coordinates",
                    self.name
                )));
            }
            if v.color.r < 0.0
                || v.color.g < 0.0
                || v.color.b < 0.0
                || !(0.0..=1.0).contains(&v.color.a)
            {
                return Err(Scene3DError::InvalidConfig(format!(
                    "mesh '{}' vertex #{idx} color must have RGB >= 0.0 and alpha within [0.0, 1.0]",
                    self.name
                )));
            }
        }
        for &i in &self.indices {
            if !usize::try_from(i).is_ok_and(|idx| idx < vcount) {
                return Err(Scene3DError::InvalidConfig(format!(
                    "mesh '{}' index {i} out of bounds (vertices={vcount})",
                    self.name
                )));
            }
        }
        for tex in &self.textures {
            tex.validate()?;
        }
        for mat in &self.materials {
            mat.validate(self.textures.len())?;
        }
        if !self.triangle_materials.is_empty()
            && self.triangle_materials.len() != self.triangle_count()
        {
            return Err(Scene3DError::InvalidConfig(format!(
                "mesh '{}' triangle_materials length ({}) must match triangle_count ({})",
                self.name,
                self.triangle_materials.len(),
                self.triangle_count()
            )));
        }
        for (tri_idx, mat_opt) in self.triangle_materials.iter().enumerate() {
            if let Some(mat_idx) = *mat_opt {
                if !usize::try_from(mat_idx).is_ok_and(|idx| idx < self.materials.len()) {
                    return Err(Scene3DError::InvalidConfig(format!(
                        "mesh '{}' triangle #{tri_idx} material index {mat_idx} out of bounds (materials={})",
                        self.name,
                        self.materials.len()
                    )));
                }
            }
        }
        if !self.material_normal_maps.is_empty()
            && self.material_normal_maps.len() != self.materials.len()
        {
            return Err(Scene3DError::InvalidConfig(format!(
                "mesh '{}' material_normal_maps length ({}) must match materials length ({})",
                self.name,
                self.material_normal_maps.len(),
                self.materials.len()
            )));
        }
        for nm in self.material_normal_maps.iter().flatten() {
            nm.validate(self.textures.len())?;
        }
        if !self.tangents.is_empty() && self.tangents.len() != self.vertices.len() {
            return Err(Scene3DError::InvalidConfig(format!(
                "mesh '{}' tangents length ({}) must match vertices length ({})",
                self.name,
                self.tangents.len(),
                self.vertices.len()
            )));
        }
        for (idx, t) in self.tangents.iter().enumerate() {
            if t.iter().any(|c| !c.is_finite()) {
                return Err(Scene3DError::InvalidConfig(format!(
                    "mesh '{}' tangent #{idx} contains non-finite values",
                    self.name
                )));
            }
        }
        Ok(())
    }

    /// Computes axis-aligned bounding box `(min, max)` over finite vertex positions.
    pub fn bounds(&self) -> Option<(Vec3, Vec3)> {
        let mut iter = self
            .vertices
            .iter()
            .map(|v| v.position)
            .filter(|p| p.is_finite());
        let first = iter.next()?;
        let mut min_p = first;
        let mut max_p = first;
        for pos in iter {
            min_p = min_p.min(pos);
            max_p = max_p.max(pos);
        }
        Some((min_p, max_p))
    }

    /// Centers the mesh at the origin and uniformly scales its largest extent to `target_extent`.
    pub fn normalize_to_bounds(&self, target_extent: f32) -> Self {
        let Some((min_p, max_p)) = self.bounds() else {
            if self.vertices.is_empty() {
                return self.clone();
            }
            let mut sanitized = self.clone();
            for v in &mut sanitized.vertices {
                v.position = Vec3::ZERO;
            }
            return sanitized;
        };
        let cx = (f64::from(min_p.x) + f64::from(max_p.x)) * 0.5;
        let cy = (f64::from(min_p.y) + f64::from(max_p.y)) * 0.5;
        let cz = (f64::from(min_p.z) + f64::from(max_p.z)) * 0.5;
        let dx = f64::from(max_p.x) - f64::from(min_p.x);
        let dy = f64::from(max_p.y) - f64::from(min_p.y);
        let dz = f64::from(max_p.z) - f64::from(min_p.z);
        let max_dim = dx.max(dy).max(dz);
        let scale = if max_dim.is_finite()
            && max_dim > 1e-6
            && target_extent.is_finite()
            && target_extent > 0.0
        {
            let s = f64::from(target_extent) / max_dim;
            if s.is_finite() && s > 0.0 {
                s
            } else {
                1.0
            }
        } else {
            1.0
        };
        let mut vertices = Vec::with_capacity(self.vertices.len());
        for v in &self.vertices {
            let px = ((f64::from(v.position.x) - cx) * scale) as f32;
            let py = ((f64::from(v.position.y) - cy) * scale) as f32;
            let pz = ((f64::from(v.position.z) - cz) * scale) as f32;
            let position = if px.is_finite() && py.is_finite() && pz.is_finite() {
                normalize_zero_vec3(Vec3::new(px, py, pz))
            } else if v.position.is_finite() {
                normalize_zero_vec3(v.position)
            } else {
                Vec3::ZERO
            };
            vertices.push(Vertex3D {
                position,
                normal: v.normal,
                uv: v.uv,
                color: v.color,
            });
        }
        Self {
            name: self.name.clone(),
            vertices,
            indices: self.indices.clone(),
            materials: self.materials.clone(),
            triangle_materials: self.triangle_materials.clone(),
            textures: self.textures.clone(),
            has_vertex_colors: self.has_vertex_colors,
            material_normal_maps: self.material_normal_maps.clone(),
            tangents: self.tangents.clone(),
        }
    }

    /// Recomputes area-weighted smooth vertex normals from triangle geometry using `f64`
    /// intermediates so large triangles never overflow `f32` cross products and poison neighbors.
    pub fn recompute_smooth_normals(&mut self) {
        let mut accum = vec![[0.0_f64; 3]; self.vertices.len()];
        for tri in self.indices.as_chunks::<3>().0 {
            let (Ok(i0), Ok(i1), Ok(i2)) = (
                usize::try_from(tri[0]),
                usize::try_from(tri[1]),
                usize::try_from(tri[2]),
            ) else {
                continue;
            };
            if i0 >= self.vertices.len() || i1 >= self.vertices.len() || i2 >= self.vertices.len() {
                continue;
            }
            let p0 = self.vertices[i0].position;
            let p1 = self.vertices[i1].position;
            let p2 = self.vertices[i2].position;
            if !p0.is_finite() || !p1.is_finite() || !p2.is_finite() {
                continue;
            }
            let e1x = f64::from(p1.x) - f64::from(p0.x);
            let e1y = f64::from(p1.y) - f64::from(p0.y);
            let e1z = f64::from(p1.z) - f64::from(p0.z);
            let e2x = f64::from(p2.x) - f64::from(p0.x);
            let e2y = f64::from(p2.y) - f64::from(p0.y);
            let e2z = f64::from(p2.z) - f64::from(p0.z);
            let fx = e1y * e2z - e1z * e2y;
            let fy = e1z * e2x - e1x * e2z;
            let fz = e1x * e2y - e1y * e2x;
            if !fx.is_finite() || !fy.is_finite() || !fz.is_finite() {
                continue;
            }
            for idx in [i0, i1, i2] {
                accum[idx][0] += fx;
                accum[idx][1] += fy;
                accum[idx][2] += fz;
            }
        }
        for (v, acc) in self.vertices.iter_mut().zip(accum) {
            let max_abs = acc[0].abs().max(acc[1].abs()).max(acc[2].abs());
            if !max_abs.is_finite() || max_abs <= 0.0 {
                v.normal = Vec3::UNIT_Z;
                continue;
            }
            let sx = acc[0] / max_abs;
            let sy = acc[1] / max_abs;
            let sz = acc[2] / max_abs;
            let len = (sx * sx + sy * sy + sz * sz).sqrt();
            if len.is_finite() && len > 0.0 {
                v.normal = normalize_zero_vec3(Vec3::new(
                    (sx / len) as f32,
                    (sy / len) as f32,
                    (sz / len) as f32,
                ));
            } else {
                v.normal = Vec3::UNIT_Z;
            }
        }
    }
}

/// Computes orthogonalized tangent-space vectors `[tx, ty, tz, handedness]` for vertices
/// starting at `start_vertex` from triangle UV derivatives in `f64`. Degenerate UVs and
/// zero-area triangles fall back deterministically to an orthonormal basis from the vertex normal.
pub(crate) fn compute_tangents_from_uv_range(
    vertices: &[Vertex3D],
    indices: &[u32],
    start_vertex: usize,
    out_tangents: &mut [[f32; 4]],
) {
    if start_vertex >= vertices.len() || out_tangents.len() < vertices.len() {
        return;
    }
    let count = vertices.len() - start_vertex;
    let mut tan_acc = vec![[0.0_f64; 3]; count];
    let mut bitan_acc = vec![[0.0_f64; 3]; count];

    for tri in indices.as_chunks::<3>().0 {
        let (Ok(i0), Ok(i1), Ok(i2)) = (
            usize::try_from(tri[0]),
            usize::try_from(tri[1]),
            usize::try_from(tri[2]),
        ) else {
            continue;
        };
        if i0 < start_vertex
            || i1 < start_vertex
            || i2 < start_vertex
            || i0 >= vertices.len()
            || i1 >= vertices.len()
            || i2 >= vertices.len()
        {
            continue;
        }
        let v0 = vertices[i0];
        let v1 = vertices[i1];
        let v2 = vertices[i2];
        if !v0.position.is_finite()
            || !v1.position.is_finite()
            || !v2.position.is_finite()
            || !v0.uv.is_finite()
            || !v1.uv.is_finite()
            || !v2.uv.is_finite()
        {
            continue;
        }

        let e1 = [
            f64::from(v1.position.x) - f64::from(v0.position.x),
            f64::from(v1.position.y) - f64::from(v0.position.y),
            f64::from(v1.position.z) - f64::from(v0.position.z),
        ];
        let e2 = [
            f64::from(v2.position.x) - f64::from(v0.position.x),
            f64::from(v2.position.y) - f64::from(v0.position.y),
            f64::from(v2.position.z) - f64::from(v0.position.z),
        ];
        let du1 = f64::from(v1.uv.x) - f64::from(v0.uv.x);
        let dv1 = f64::from(v1.uv.y) - f64::from(v0.uv.y);
        let du2 = f64::from(v2.uv.x) - f64::from(v0.uv.x);
        let dv2 = f64::from(v2.uv.y) - f64::from(v0.uv.y);

        let det = du1 * dv2 - du2 * dv1;
        if !det.is_finite() || det.abs() <= 1e-12 {
            continue;
        }
        let inv_det = 1.0 / det;
        let t = [
            (e1[0] * dv2 - e2[0] * dv1) * inv_det,
            (e1[1] * dv2 - e2[1] * dv1) * inv_det,
            (e1[2] * dv2 - e2[2] * dv1) * inv_det,
        ];
        let b = [
            (e2[0] * du1 - e1[0] * du2) * inv_det,
            (e2[1] * du1 - e1[1] * du2) * inv_det,
            (e2[2] * du1 - e1[2] * du2) * inv_det,
        ];
        if t.iter().chain(b.iter()).any(|c| !c.is_finite()) {
            continue;
        }
        for idx in [i0, i1, i2] {
            let local = idx - start_vertex;
            for k in 0..3 {
                tan_acc[local][k] += t[k];
                bitan_acc[local][k] += b[k];
            }
        }
    }

    for local in 0..count {
        let vi = start_vertex + local;
        let n = vertices[vi].normal.normalize_or(Vec3::UNIT_Z);
        let nx = f64::from(n.x);
        let ny = f64::from(n.y);
        let nz = f64::from(n.z);
        let t = tan_acc[local];
        let b = bitan_acc[local];
        let dot_nt = nx * t[0] + ny * t[1] + nz * t[2];
        let ox = t[0] - nx * dot_nt;
        let oy = t[1] - ny * dot_nt;
        let oz = t[2] - nz * dot_nt;
        let max_abs = ox.abs().max(oy.abs()).max(oz.abs());

        let (tx, ty, tz, w) = if max_abs.is_finite() && max_abs > 1e-8 {
            let sx = ox / max_abs;
            let sy = oy / max_abs;
            let sz = oz / max_abs;
            let len = (sx * sx + sy * sy + sz * sz).sqrt();
            if len.is_finite() && len > 0.0 {
                let ux = sx / len;
                let uy = sy / len;
                let uz = sz / len;
                let cx = ny * uz - nz * uy;
                let cy = nz * ux - nx * uz;
                let cz = nx * uy - ny * ux;
                // glTF 2.0 uses top-left UV origin with OpenGL Green-Up normal maps (`+G` = `-dP/dv`),
                // so `N x T` aligns with `-b`; flip handedness only when `(N x T) · b > 0`.
                let handedness = if cx * b[0] + cy * b[1] + cz * b[2] > 0.0 {
                    -1.0_f32
                } else {
                    1.0_f32
                };
                (ux as f32, uy as f32, uz as f32, handedness)
            } else {
                fallback_tangent_from_normal(n)
            }
        } else {
            fallback_tangent_from_normal(n)
        };
        out_tangents[vi] = [
            normalize_zero_f32(tx),
            normalize_zero_f32(ty),
            normalize_zero_f32(tz),
            w,
        ];
    }
}

fn fallback_tangent_from_normal(n: Vec3) -> (f32, f32, f32, f32) {
    let ref_axis = if n.y.abs() < 0.9 {
        Vec3::UNIT_Y
    } else {
        Vec3::UNIT_X
    };
    let t = ref_axis.cross(n).normalize_or(Vec3::UNIT_X);
    (t.x, t.y, t.z, 1.0)
}

/// Built-in procedural 3D primitive mesh types.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PrimitiveKind {
    Cube,
    Sphere,
    Plane,
    Cylinder,
    Torus,
}

/// Parameters for generating extruded 3D text geometry.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Text3DConfig {
    pub text: String,
    pub depth: f32,
    pub height: f32,
    pub letter_spacing: f32,
}

impl Default for Text3DConfig {
    fn default() -> Self {
        Self {
            text: "SHITATEYA".to_string(),
            depth: 0.35,
            height: 1.0,
            letter_spacing: 0.16,
        }
    }
}

impl Text3DConfig {
    pub fn new(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            ..Self::default()
        }
    }
}

/// Generates a default-sized mesh for the requested primitive kind.
pub fn create_primitive_mesh(kind: PrimitiveKind) -> Mesh3D {
    match kind {
        PrimitiveKind::Cube => create_cube_mesh(1.4),
        PrimitiveKind::Sphere => create_sphere_mesh(0.85, 28, 18),
        PrimitiveKind::Plane => create_plane_mesh(2.4, 2.4, 4),
        PrimitiveKind::Cylinder => create_cylinder_mesh(0.7, 1.5, 28),
        PrimitiveKind::Torus => create_torus_mesh(0.85, 0.28, 32, 18),
    }
}

fn sanitize_positive_dim(value: f32, min: f32, default: f32) -> f32 {
    if value.is_finite() {
        value.abs().clamp(min, 1e6)
    } else {
        default
    }
}

/// Creates a centered axis-aligned cube of edge length `size` with crisp per-face outward normals.
pub fn create_cube_mesh(size: f32) -> Mesh3D {
    let h = sanitize_positive_dim(size, 0.01, 1.4) * 0.5;
    let mut vertices = Vec::with_capacity(24);
    let mut indices = Vec::with_capacity(36);

    let faces: [([Vec3; 4], Vec3); 6] = [
        // +Z front
        (
            [
                Vec3::new(-h, -h, h),
                Vec3::new(h, -h, h),
                Vec3::new(h, h, h),
                Vec3::new(-h, h, h),
            ],
            Vec3::UNIT_Z,
        ),
        // -Z back
        (
            [
                Vec3::new(h, -h, -h),
                Vec3::new(-h, -h, -h),
                Vec3::new(-h, h, -h),
                Vec3::new(h, h, -h),
            ],
            -Vec3::UNIT_Z,
        ),
        // +X right
        (
            [
                Vec3::new(h, -h, h),
                Vec3::new(h, -h, -h),
                Vec3::new(h, h, -h),
                Vec3::new(h, h, h),
            ],
            Vec3::UNIT_X,
        ),
        // -X left
        (
            [
                Vec3::new(-h, -h, -h),
                Vec3::new(-h, -h, h),
                Vec3::new(-h, h, h),
                Vec3::new(-h, h, -h),
            ],
            -Vec3::UNIT_X,
        ),
        // +Y top
        (
            [
                Vec3::new(-h, h, h),
                Vec3::new(h, h, h),
                Vec3::new(h, h, -h),
                Vec3::new(-h, h, -h),
            ],
            Vec3::UNIT_Y,
        ),
        // -Y bottom
        (
            [
                Vec3::new(-h, -h, -h),
                Vec3::new(h, -h, -h),
                Vec3::new(h, -h, h),
                Vec3::new(-h, -h, h),
            ],
            -Vec3::UNIT_Y,
        ),
    ];

    for (corners, normal) in faces {
        push_quad(&mut vertices, &mut indices, corners, normal);
    }

    Mesh3D::new("Cube", vertices, indices)
}

/// Creates a UV sphere centered at the origin with smooth outward normals.
pub fn create_sphere_mesh(radius: f32, segments: u32, rings: u32) -> Mesh3D {
    let r = sanitize_positive_dim(radius, 0.01, 0.85);
    let segs = segments.clamp(6, MAX_PRIMITIVE_SEGMENTS);
    let rgs = rings.clamp(4, MAX_PRIMITIVE_SEGMENTS);
    let mut vertices = Vec::with_capacity(((rgs + 1) * (segs + 1)) as usize);
    let mut indices = Vec::with_capacity((rgs * segs * 6) as usize);

    for ring in 0..=rgs {
        let v = ring as f32 / rgs as f32;
        let phi = v * std::f32::consts::PI;
        let sin_phi = phi.sin();
        let cos_phi = phi.cos();

        for seg in 0..=segs {
            let u = seg as f32 / segs as f32;
            let theta = u * TAU;
            let (sin_theta, cos_theta) = theta.sin_cos();

            let normal =
                normalize_zero_vec3(Vec3::new(sin_phi * cos_theta, cos_phi, sin_phi * sin_theta));
            vertices.push(Vertex3D::new(
                normalize_zero_vec3(normal * r),
                normal,
                normalize_zero_vec2(Vec2::new(u, v)),
            ));
        }
    }

    let stride = segs + 1;
    for ring in 0..rgs {
        for seg in 0..segs {
            let a = ring * stride + seg;
            let b = a + 1;
            let c = (ring + 1) * stride + seg;
            let d = c + 1;

            if ring > 0 {
                indices.extend_from_slice(&[a, b, c]);
            }
            if ring + 1 < rgs {
                indices.extend_from_slice(&[b, d, c]);
            }
        }
    }

    Mesh3D::new("Sphere", vertices, indices)
}

/// Creates a subdivided XZ plane facing `+Y` centered at the origin.
pub fn create_plane_mesh(width: f32, depth: f32, subdivisions: u32) -> Mesh3D {
    let w = sanitize_positive_dim(width, 0.01, 2.4);
    let d = sanitize_positive_dim(depth, 0.01, 2.4);
    let divs = subdivisions.clamp(1, MAX_PLANE_SUBDIVISIONS);
    let mut vertices = Vec::with_capacity(((divs + 1) * (divs + 1)) as usize);
    let mut indices = Vec::with_capacity((divs * divs * 6) as usize);

    for iz in 0..=divs {
        let v = iz as f32 / divs as f32;
        let z = (v - 0.5) * d;
        for ix in 0..=divs {
            let u = ix as f32 / divs as f32;
            let x = (u - 0.5) * w;
            vertices.push(Vertex3D::new(
                normalize_zero_vec3(Vec3::new(x, 0.0, z)),
                Vec3::UNIT_Y,
                normalize_zero_vec2(Vec2::new(u, v)),
            ));
        }
    }

    let stride = divs + 1;
    for iz in 0..divs {
        for ix in 0..divs {
            let a = iz * stride + ix;
            let b = a + 1;
            let c = (iz + 1) * stride + ix;
            let d_idx = c + 1;
            indices.extend_from_slice(&[a, c, b, b, c, d_idx]);
        }
    }

    Mesh3D::new("Plane", vertices, indices)
}

/// Creates a closed cylinder aligned along the Y axis with top and bottom caps.
pub fn create_cylinder_mesh(radius: f32, height: f32, segments: u32) -> Mesh3D {
    let r = sanitize_positive_dim(radius, 0.01, 0.7);
    let half_h = sanitize_positive_dim(height, 0.01, 1.5) * 0.5;
    let segs = segments.clamp(6, MAX_PRIMITIVE_SEGMENTS);
    let mut vertices = Vec::new();
    let mut indices = Vec::new();

    // Side wall
    let side_base = vertices.len() as u32;
    for s in 0..=segs {
        let u = s as f32 / segs as f32;
        let theta = u * TAU;
        let (sin_t, cos_t) = theta.sin_cos();
        let normal = normalize_zero_vec3(Vec3::new(cos_t, 0.0, sin_t));
        vertices.push(Vertex3D::new(
            normalize_zero_vec3(Vec3::new(cos_t * r, -half_h, sin_t * r)),
            normal,
            normalize_zero_vec2(Vec2::new(u, 0.0)),
        ));
        vertices.push(Vertex3D::new(
            normalize_zero_vec3(Vec3::new(cos_t * r, half_h, sin_t * r)),
            normal,
            normalize_zero_vec2(Vec2::new(u, 1.0)),
        ));
    }
    for s in 0..segs {
        let i0 = side_base + s * 2;
        let i1 = i0 + 1;
        let i2 = i0 + 2;
        let i3 = i0 + 3;
        indices.extend_from_slice(&[i0, i1, i2, i2, i1, i3]);
    }

    // Top cap (+Y)
    let top_center = vertices.len() as u32;
    vertices.push(Vertex3D::new(
        Vec3::new(0.0, half_h, 0.0),
        Vec3::UNIT_Y,
        Vec2::new(0.5, 0.5),
    ));
    let top_ring = vertices.len() as u32;
    for s in 0..=segs {
        let theta = (s as f32 / segs as f32) * TAU;
        let (sin_t, cos_t) = theta.sin_cos();
        vertices.push(Vertex3D::new(
            Vec3::new(cos_t * r, half_h, sin_t * r),
            Vec3::UNIT_Y,
            Vec2::new(0.5 + 0.5 * cos_t, 0.5 + 0.5 * sin_t),
        ));
    }
    for s in 0..segs {
        indices.extend_from_slice(&[top_center, top_ring + s + 1, top_ring + s]);
    }

    // Bottom cap (-Y)
    let bot_center = vertices.len() as u32;
    let bot_normal = normalize_zero_vec3(-Vec3::UNIT_Y);
    vertices.push(Vertex3D::new(
        Vec3::new(0.0, -half_h, 0.0),
        bot_normal,
        Vec2::new(0.5, 0.5),
    ));
    let bot_ring = vertices.len() as u32;
    for s in 0..=segs {
        let theta = (s as f32 / segs as f32) * TAU;
        let (sin_t, cos_t) = theta.sin_cos();
        vertices.push(Vertex3D::new(
            normalize_zero_vec3(Vec3::new(cos_t * r, -half_h, sin_t * r)),
            bot_normal,
            normalize_zero_vec2(Vec2::new(0.5 + 0.5 * cos_t, 0.5 + 0.5 * sin_t)),
        ));
    }
    for s in 0..segs {
        indices.extend_from_slice(&[bot_center, bot_ring + s, bot_ring + s + 1]);
    }

    Mesh3D::new("Cylinder", vertices, indices)
}

/// Creates a torus centered at the origin lying in the XY plane (ring visible from +Z).
pub fn create_torus_mesh(
    major_radius: f32,
    minor_radius: f32,
    major_segments: u32,
    minor_segments: u32,
) -> Mesh3D {
    let big_r = sanitize_positive_dim(major_radius, 0.05, 0.85);
    let small_r = sanitize_positive_dim(minor_radius, 0.01, 0.28);
    let maj = major_segments.clamp(8, MAX_PRIMITIVE_SEGMENTS);
    let min = minor_segments.clamp(6, MAX_PRIMITIVE_SEGMENTS);

    let mut vertices = Vec::with_capacity(((maj + 1) * (min + 1)) as usize);
    let mut indices = Vec::with_capacity((maj * min * 6) as usize);

    for i in 0..=maj {
        let u = i as f32 / maj as f32;
        let phi = u * TAU;
        let (sin_phi, cos_phi) = phi.sin_cos();

        for j in 0..=min {
            let v = j as f32 / min as f32;
            let theta = v * TAU;
            let (sin_theta, cos_theta) = theta.sin_cos();

            let radial = big_r + small_r * cos_theta;
            let pos = normalize_zero_vec3(Vec3::new(
                radial * cos_phi,
                radial * sin_phi,
                small_r * sin_theta,
            ));
            let normal = normalize_zero_vec3(
                Vec3::new(cos_theta * cos_phi, cos_theta * sin_phi, sin_theta)
                    .normalize_or(Vec3::UNIT_Z),
            );
            vertices.push(Vertex3D::new(
                pos,
                normal,
                normalize_zero_vec2(Vec2::new(u, v)),
            ));
        }
    }

    let stride = min + 1;
    for i in 0..maj {
        for j in 0..min {
            let a = i * stride + j;
            let b = (i + 1) * stride + j;
            let c = a + 1;
            let d = b + 1;
            indices.extend_from_slice(&[a, b, c, b, d, c]);
        }
    }

    Mesh3D::new("Torus", vertices, indices)
}

/// Generates a 3D extruded solid mesh for an arbitrary text string.
///
/// The resulting geometry is centered around the origin with front faces oriented
/// toward `+Z` and clean outward-facing normals on front, back, and perimeter side walls.
pub fn create_extruded_text_mesh(config: &Text3DConfig) -> Result<Mesh3D, Scene3DError> {
    if !config.depth.is_finite() || config.depth <= 0.0 {
        return Err(Scene3DError::InvalidConfig(format!(
            "3D text depth ({}) must be finite and > 0",
            config.depth
        )));
    }
    if !config.height.is_finite() || config.height <= 0.0 {
        return Err(Scene3DError::InvalidConfig(format!(
            "3D text height ({}) must be finite and > 0",
            config.height
        )));
    }
    if !config.letter_spacing.is_finite() || config.letter_spacing < 0.0 {
        return Err(Scene3DError::InvalidConfig(format!(
            "3D text letter_spacing ({}) must be finite and >= 0",
            config.letter_spacing
        )));
    }
    if has_forbidden_text_char(&config.text) {
        return Err(Scene3DError::InvalidConfig(
            "3D text string must not contain control or invisible separator characters".to_string(),
        ));
    }

    let trimmed = config.text.trim();
    if trimmed.is_empty() {
        return Err(Scene3DError::InvalidConfig(
            "3D text string must not be empty".to_string(),
        ));
    }

    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() > MAX_EXTRUDED_TEXT_CHARS {
        return Err(Scene3DError::InvalidConfig(format!(
            "3D text length ({}) exceeds maximum ({MAX_EXTRUDED_TEXT_CHARS})",
            chars.len()
        )));
    }
    let letter_spacing = normalize_zero_f32(config.letter_spacing);
    let glyph_cols = 5_usize;
    let glyph_rows = 7_usize;
    let height_f64 = f64::from(config.height);
    let cell_f64 = height_f64 / glyph_rows as f64;
    let glyph_width_f64 = cell_f64 * glyph_cols as f64;
    let advance_f64 = glyph_width_f64 + f64::from(letter_spacing) * height_f64;
    let total_width_f64 = glyph_width_f64 + advance_f64 * (chars.len().saturating_sub(1) as f64);
    let half_w_f64 = total_width_f64 * 0.5;
    let cell = cell_f64 as f32;
    let advance = advance_f64 as f32;
    let half_w = half_w_f64 as f32;
    let half_h = config.height * 0.5;
    let half_d = config.depth * 0.5;
    if !cell.is_finite()
        || cell <= 0.0
        || !advance.is_finite()
        || !half_w.is_finite()
        || !half_h.is_finite()
        || half_h <= 0.0
        || !half_d.is_finite()
        || half_d <= 0.0
    {
        return Err(Scene3DError::InvalidConfig(
            "3D text dimensions overflow finite coordinates".to_string(),
        ));
    }
    // Reject precision-collapsed dimensions where voxel quads lose positive width, height, or depth.
    if -half_w + cell <= -half_w
        || half_w - cell >= half_w
        || half_h - cell >= half_h
        || -half_d >= half_d
    {
        return Err(Scene3DError::InvalidConfig(
            "3D text dimensions lose precision and collapse to degenerate geometry".to_string(),
        ));
    }

    let mut vertices = Vec::new();
    let mut indices = Vec::new();

    for (char_idx, &ch) in chars.iter().enumerate() {
        if ch.is_whitespace() {
            continue;
        }
        let pattern = glyph_5x7(ch.to_ascii_uppercase());
        let origin_x = (-half_w_f64 + char_idx as f64 * advance_f64) as f32;

        let is_filled = |r: isize, c: isize| -> bool {
            if r < 0 || c < 0 || r >= glyph_rows as isize || c >= glyph_cols as isize {
                return false;
            }
            let row_bits = pattern[r as usize];
            (row_bits >> (glyph_cols - 1 - c as usize)) & 1 == 1
        };

        for r in 0..glyph_rows {
            for c in 0..glyph_cols {
                if !is_filled(r as isize, c as isize) {
                    continue;
                }
                let x0 = origin_x + c as f32 * cell;
                let x1 = x0 + cell;
                let y1 = half_h - r as f32 * cell;
                let y0 = y1 - cell;
                if !x0.is_finite()
                    || !x1.is_finite()
                    || !y0.is_finite()
                    || !y1.is_finite()
                    || x1 <= x0
                    || y1 <= y0
                {
                    return Err(Scene3DError::InvalidConfig(
                        "3D text voxel dimensions collapse to degenerate geometry".to_string(),
                    ));
                }

                // Front face (+Z)
                push_quad(
                    &mut vertices,
                    &mut indices,
                    [
                        Vec3::new(x0, y0, half_d),
                        Vec3::new(x1, y0, half_d),
                        Vec3::new(x1, y1, half_d),
                        Vec3::new(x0, y1, half_d),
                    ],
                    Vec3::UNIT_Z,
                );
                // Back face (-Z)
                push_quad(
                    &mut vertices,
                    &mut indices,
                    [
                        Vec3::new(x1, y0, -half_d),
                        Vec3::new(x0, y0, -half_d),
                        Vec3::new(x0, y1, -half_d),
                        Vec3::new(x1, y1, -half_d),
                    ],
                    -Vec3::UNIT_Z,
                );
                // Exposed left wall (-X)
                if !is_filled(r as isize, c as isize - 1) {
                    push_quad(
                        &mut vertices,
                        &mut indices,
                        [
                            Vec3::new(x0, y0, -half_d),
                            Vec3::new(x0, y0, half_d),
                            Vec3::new(x0, y1, half_d),
                            Vec3::new(x0, y1, -half_d),
                        ],
                        -Vec3::UNIT_X,
                    );
                }
                // Exposed right wall (+X)
                if !is_filled(r as isize, c as isize + 1) {
                    push_quad(
                        &mut vertices,
                        &mut indices,
                        [
                            Vec3::new(x1, y0, half_d),
                            Vec3::new(x1, y0, -half_d),
                            Vec3::new(x1, y1, -half_d),
                            Vec3::new(x1, y1, half_d),
                        ],
                        Vec3::UNIT_X,
                    );
                }
                // Exposed top wall (+Y)
                if !is_filled(r as isize - 1, c as isize) {
                    push_quad(
                        &mut vertices,
                        &mut indices,
                        [
                            Vec3::new(x0, y1, half_d),
                            Vec3::new(x1, y1, half_d),
                            Vec3::new(x1, y1, -half_d),
                            Vec3::new(x0, y1, -half_d),
                        ],
                        Vec3::UNIT_Y,
                    );
                }
                // Exposed bottom wall (-Y)
                if !is_filled(r as isize + 1, c as isize) {
                    push_quad(
                        &mut vertices,
                        &mut indices,
                        [
                            Vec3::new(x0, y0, -half_d),
                            Vec3::new(x1, y0, -half_d),
                            Vec3::new(x1, y0, half_d),
                            Vec3::new(x0, y0, half_d),
                        ],
                        -Vec3::UNIT_Y,
                    );
                }
            }
        }
    }

    if vertices.is_empty() {
        return Err(Scene3DError::InvalidConfig(
            "3D text produced no visible glyph geometry".to_string(),
        ));
    }

    let mesh = Mesh3D::new(format!("Text3D({trimmed})"), vertices, indices);
    mesh.validate()?;
    Ok(mesh)
}

fn push_quad(vertices: &mut Vec<Vertex3D>, indices: &mut Vec<u32>, corners: [Vec3; 4], n: Vec3) {
    let base = vertices.len() as u32;
    let normal = normalize_zero_vec3(n);
    let uvs = [
        Vec2::new(0.0, 0.0),
        Vec2::new(1.0, 0.0),
        Vec2::new(1.0, 1.0),
        Vec2::new(0.0, 1.0),
    ];
    for (pos, uv) in corners.into_iter().zip(uvs) {
        vertices.push(Vertex3D::new(normalize_zero_vec3(pos), normal, uv));
    }
    indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
}

/// Compact 5x7 bitmapped glyph patterns (MSB = leftmost column).
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch {
        'A' => [
            0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001,
        ],
        'B' => [
            0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110,
        ],
        'C' => [
            0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110,
        ],
        'D' => [
            0b11110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b11110,
        ],
        'E' => [
            0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111,
        ],
        'F' => [
            0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000,
        ],
        'G' => [
            0b01110, 0b10001, 0b10000, 0b10111, 0b10001, 0b10001, 0b01111,
        ],
        'H' => [
            0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001,
        ],
        'I' => [
            0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b11111,
        ],
        'J' => [
            0b00111, 0b00010, 0b00010, 0b00010, 0b10010, 0b10010, 0b01100,
        ],
        'K' => [
            0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001,
        ],
        'L' => [
            0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111,
        ],
        'M' => [
            0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001,
        ],
        'N' => [
            0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001,
        ],
        'O' => [
            0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110,
        ],
        'P' => [
            0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000,
        ],
        'Q' => [
            0b01110, 0b10001, 0b10001, 0b10001, 0b10101, 0b10010, 0b01101,
        ],
        'R' => [
            0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001,
        ],
        'S' => [
            0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110,
        ],
        'T' => [
            0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100,
        ],
        'U' => [
            0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110,
        ],
        'V' => [
            0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01010, 0b00100,
        ],
        'W' => [
            0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b11011, 0b10001,
        ],
        'X' => [
            0b10001, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b10001,
        ],
        'Y' => [
            0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100,
        ],
        'Z' => [
            0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111,
        ],
        '0' => [
            0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110,
        ],
        '1' => [
            0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110,
        ],
        '2' => [
            0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111,
        ],
        '3' => [
            0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110,
        ],
        '4' => [
            0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010,
        ],
        '5' => [
            0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110,
        ],
        '6' => [
            0b01110, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b01110,
        ],
        '7' => [
            0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000,
        ],
        '8' => [
            0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110,
        ],
        '9' => [
            0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00001, 0b01110,
        ],
        '-' => [
            0b00000, 0b00000, 0b00000, 0b11111, 0b00000, 0b00000, 0b00000,
        ],
        '+' => [
            0b00000, 0b00100, 0b00100, 0b11111, 0b00100, 0b00100, 0b00000,
        ],
        '!' => [
            0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00000, 0b00100,
        ],
        '.' => [
            0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b01100, 0b01100,
        ],
        ':' => [
            0b00000, 0b01100, 0b01100, 0b00000, 0b01100, 0b01100, 0b00000,
        ],
        '#' => [
            0b01010, 0b11111, 0b01010, 0b01010, 0b11111, 0b01010, 0b00000,
        ],
        '/' => [
            0b00001, 0b00010, 0b00100, 0b00100, 0b01000, 0b10000, 0b00000,
        ],
        _ => [
            // Solid stylized emblem block for unsupported Unicode / Japanese glyphs
            0b11111, 0b10001, 0b10101, 0b10101, 0b10101, 0b10001, 0b11111,
        ],
    }
}
