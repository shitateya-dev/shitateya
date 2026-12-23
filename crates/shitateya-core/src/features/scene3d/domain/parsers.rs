use std::collections::{BTreeMap, HashMap};

use serde::Deserialize;

use crate::features::scene3d::domain::math::{
    linear_to_srgb, srgb_to_linear, transform_normal, ColorRgb, ColorRgba, Mat4, Vec2, Vec3,
};
use crate::features::scene3d::domain::mesh::{
    compute_tangents_from_uv_range, height_map_to_normal_map, is_grayscale_texture, AlphaMode3D,
    Mesh3D, MeshMaterial3D, MeshTexture3D, NormalMapBinding3D, Vertex3D, MAX_NORMAL_MAP_SCALE,
};
use crate::features::scene3d::domain::scene::Scene3DError;

const GLB_MAGIC: &[u8; 4] = b"glTF";
const GLB_VERSION: u32 = 2;
const GLB_CHUNK_JSON: u32 = 0x4E4F_534A;
const GLB_CHUNK_BIN: u32 = 0x004E_4942;

const GLTF_COMPONENT_UNSIGNED_BYTE: u32 = 5121;
const GLTF_COMPONENT_UNSIGNED_SHORT: u32 = 5123;
const GLTF_COMPONENT_UNSIGNED_INT: u32 = 5125;
const GLTF_COMPONENT_FLOAT: u32 = 5126;

const GLTF_MODE_TRIANGLES: u32 = 4;
const GLTF_MODE_TRIANGLE_STRIP: u32 = 5;
const GLTF_MODE_TRIANGLE_FAN: u32 = 6;

const STL_WELD_EPSILON: f32 = 1e-5;
const STL_CREASE_ANGLE_DEG: f32 = 45.0;

const OBJ_MTL_EXTENSIONS: &[&str] = &[".mtl"];
const MTL_TEXTURE_EXTENSIONS: &[&str] = &[
    ".png", ".jpg", ".jpeg", ".webp", ".tga", ".bmp", ".tif", ".tiff", ".exr", ".hdr", ".dds",
    ".ktx", ".ktx2",
];

fn ends_with_any_ext_ignore_case(value: &str, exts: &[&str]) -> bool {
    let trimmed = value.trim_end();
    exts.iter().any(|ext| {
        trimmed.len() >= ext.len()
            && trimmed.is_char_boundary(trimmed.len() - ext.len())
            && trimmed[trimmed.len() - ext.len()..].eq_ignore_ascii_case(ext)
    })
}

/// Preserves `#` characters that belong to filenames while removing only trailing `#`
/// inline comments that appear after whitespace following a known companion extension.
fn strip_wavefront_inline_comment<'a>(raw: &'a str, known_exts: &[&str]) -> &'a str {
    let trimmed = raw.trim();
    for (idx, ch) in trimmed.char_indices() {
        if ch != '#' {
            continue;
        }
        let before = &trimmed[..idx];
        if !before.chars().next_back().is_some_and(char::is_whitespace) {
            continue;
        }
        let prefix = before.trim_end();
        let after = trimmed[idx + 1..].trim_end();
        if ends_with_any_ext_ignore_case(prefix, known_exts)
            && !ends_with_any_ext_ignore_case(after, known_exts)
        {
            return prefix;
        }
    }
    trimmed
}

/// Splits off the first whitespace-delimited token while preserving the exact remaining slice.
fn split_first_token_preserve_rest(input: &str) -> Option<(&str, &str)> {
    let trimmed = input.trim_start();
    if trimmed.is_empty() {
        return None;
    }
    let end = trimmed
        .char_indices()
        .find(|(_, ch)| ch.is_whitespace())
        .map_or(trimmed.len(), |(idx, _)| idx);
    Some((&trimmed[..end], &trimmed[end..]))
}

fn strip_utf8_bom(s: &str) -> &str {
    s.strip_prefix('\u{feff}').unwrap_or(s)
}

#[inline]
fn normalize_zero_f32(v: f32) -> f32 {
    if v == 0.0 {
        0.0
    } else {
        v
    }
}

/// Validates that an external companion asset path (`.mtl`, texture, `.bin`, image URI)
/// stays strictly within the parent directory and contains no control chars, drive prefixes,
/// URI schemes, or `..` traversal segments.
fn is_safe_relative_asset_path(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || raw.chars().any(char::is_control) {
        return false;
    }
    if trimmed.starts_with(['/', '\\']) || raw.contains(':') {
        return false;
    }
    raw.split(['/', '\\']).all(|seg| seg.trim() != "..")
}

fn is_valid_display_name(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty() && !trimmed.chars().any(char::is_control)
}

/// Computes a unit face normal in `f64` with max-component scaling so extreme coordinates
/// (e.g. `1e20`) never overflow `f32` cross products into `Inf`/`NaN`.
fn face_normal_f64(p0: Vec3, p1: Vec3, p2: Vec3, fallback: Vec3) -> Vec3 {
    let ux = f64::from(p1.x) - f64::from(p0.x);
    let uy = f64::from(p1.y) - f64::from(p0.y);
    let uz = f64::from(p1.z) - f64::from(p0.z);
    let vx = f64::from(p2.x) - f64::from(p0.x);
    let vy = f64::from(p2.y) - f64::from(p0.y);
    let vz = f64::from(p2.z) - f64::from(p0.z);
    let u_max = ux.abs().max(uy.abs()).max(uz.abs());
    let v_max = vx.abs().max(vy.abs()).max(vz.abs());
    if !u_max.is_finite() || !v_max.is_finite() || u_max == 0.0 || v_max == 0.0 {
        return fallback;
    }
    let sux = ux / u_max;
    let suy = uy / u_max;
    let suz = uz / u_max;
    let svx = vx / v_max;
    let svy = vy / v_max;
    let svz = vz / v_max;
    let cx = suy * svz - suz * svy;
    let cy = suz * svx - sux * svz;
    let cz = sux * svy - suy * svx;
    let c_max = cx.abs().max(cy.abs()).max(cz.abs());
    if !c_max.is_finite() || c_max <= 1e-30 {
        return fallback;
    }
    let ncx = cx / c_max;
    let ncy = cy / c_max;
    let ncz = cz / c_max;
    let len = (ncx * ncx + ncy * ncy + ncz * ncz).sqrt();
    if len.is_finite() && len > 0.0 {
        Vec3::new(
            normalize_zero_f32((ncx / len) as f32),
            normalize_zero_f32((ncy / len) as f32),
            normalize_zero_f32((ncz / len) as f32),
        )
    } else {
        fallback
    }
}

fn checked_vertex_index_u32(len: usize, label: &str) -> Result<u32, Scene3DError> {
    u32::try_from(len)
        .map_err(|_| Scene3DError::ParseError(format!("{label} vertex count exceeds u32::MAX")))
}

/// Extracts referenced `.mtl` library paths declared via `mtllib` lines in an OBJ source.
pub fn extract_obj_mtllibs(source: &str) -> Vec<String> {
    let mut libs = Vec::new();
    for raw_line in strip_utf8_bom(source).lines() {
        let line = raw_line.trim_start();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("mtllib") {
            if rest.chars().next().is_some_and(char::is_whitespace) {
                let candidate = strip_wavefront_inline_comment(rest, OBJ_MTL_EXTENSIONS);
                if is_safe_relative_asset_path(candidate) {
                    libs.push(candidate.to_string());
                }
            }
        }
    }
    libs
}

/// Parses a Wavefront `.mtl` material library into a map of material names to `MeshMaterial3D`.
///
/// Supports `newmtl`, `Kd` (diffuse RGB), `Ke` (emissive RGB), `d` / `Tr` (opacity),
/// `Pm` (metallic), `Pr` (roughness), and `Ns` (Blinn-Phong shininess fallback).
pub fn parse_mtl_str(source: &str) -> BTreeMap<String, MeshMaterial3D> {
    let mut out = BTreeMap::new();
    let mut current_name: Option<String> = None;
    let mut current_mat = MeshMaterial3D::default();
    let mut has_explicit_roughness = false;

    for raw_line in strip_utf8_bom(source).lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let mut tokens = line.split_whitespace();
        let Some(tag) = tokens.next() else {
            continue;
        };
        match tag {
            "newmtl" => {
                if let Some(prev) = current_name.take() {
                    out.insert(prev, current_mat);
                }
                let name = tokens.collect::<Vec<_>>().join(" ");
                if !name.is_empty() {
                    current_name = Some(name);
                    current_mat = MeshMaterial3D::default();
                    has_explicit_roughness = false;
                }
            }
            "Kd" if current_name.is_some() => {
                if let (Some(r), Some(g), Some(b)) = (
                    parse_opt_f32(tokens.next()),
                    parse_opt_f32(tokens.next()),
                    parse_opt_f32(tokens.next()),
                ) {
                    current_mat.base_color.r = normalize_zero_f32(r.clamp(0.0, 1.0));
                    current_mat.base_color.g = normalize_zero_f32(g.clamp(0.0, 1.0));
                    current_mat.base_color.b = normalize_zero_f32(b.clamp(0.0, 1.0));
                }
            }
            "Ke" if current_name.is_some() => {
                if let (Some(r), Some(g), Some(b)) = (
                    parse_opt_f32(tokens.next()),
                    parse_opt_f32(tokens.next()),
                    parse_opt_f32(tokens.next()),
                ) {
                    let rc = normalize_zero_f32(r.clamp(0.0, 1.0));
                    let gc = normalize_zero_f32(g.clamp(0.0, 1.0));
                    let bc = normalize_zero_f32(b.clamp(0.0, 1.0));
                    current_mat.emissive = ColorRgb::new(rc, gc, bc);
                    current_mat.emissive_factor = [
                        normalize_zero_f32(srgb_to_linear(rc)),
                        normalize_zero_f32(srgb_to_linear(gc)),
                        normalize_zero_f32(srgb_to_linear(bc)),
                    ];
                }
            }
            "d" if current_name.is_some() => {
                if let Some(alpha) = parse_opt_f32(tokens.next()) {
                    let a = normalize_zero_f32(alpha.clamp(0.0, 1.0));
                    current_mat.base_color.a = a;
                    current_mat.alpha_mode = if a < 0.99 {
                        AlphaMode3D::Blend
                    } else {
                        AlphaMode3D::Opaque
                    };
                }
            }
            "Tr" if current_name.is_some() => {
                if let Some(tr) = parse_opt_f32(tokens.next()) {
                    let a = normalize_zero_f32((1.0 - tr).clamp(0.0, 1.0));
                    current_mat.base_color.a = a;
                    current_mat.alpha_mode = if a < 0.99 {
                        AlphaMode3D::Blend
                    } else {
                        AlphaMode3D::Opaque
                    };
                }
            }
            "Pm" if current_name.is_some() => {
                if let Some(pm) = parse_opt_f32(tokens.next()) {
                    current_mat.metallic = normalize_zero_f32(pm.clamp(0.0, 1.0));
                }
            }
            "Pr" if current_name.is_some() => {
                if let Some(pr) = parse_opt_f32(tokens.next()) {
                    current_mat.roughness = normalize_zero_f32(pr.clamp(0.04, 1.0));
                    has_explicit_roughness = true;
                }
            }
            "Ns" if current_name.is_some() && !has_explicit_roughness => {
                if let Some(ns) = parse_opt_f32(tokens.next()) {
                    let clamped_ns = normalize_zero_f32(ns.max(0.0));
                    current_mat.roughness =
                        normalize_zero_f32((2.0 / (clamped_ns + 2.0)).powf(0.25).clamp(0.08, 0.95));
                }
            }
            _ => {}
        }
    }
    if let Some(last) = current_name {
        out.insert(last, current_mat);
    }
    out
}

/// Extracts `map_Kd` diffuse texture relative paths keyed by `newmtl` material name.
pub fn extract_mtl_map_kd_paths(source: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let mut current_name: Option<String> = None;

    for raw_line in strip_utf8_bom(source).lines() {
        let line = raw_line.trim_start();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((tag, rest)) = split_first_token_preserve_rest(line) else {
            continue;
        };
        if tag == "newmtl" {
            let name = rest
                .split('#')
                .next()
                .unwrap_or("")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            current_name = (!name.is_empty()).then_some(name);
        } else if tag.eq_ignore_ascii_case("map_Kd") {
            if let Some(ref name) = current_name {
                if let Some(path) = parse_mtl_texture_path(rest) {
                    out.insert(name.clone(), path);
                }
            }
        }
    }
    out
}

fn parse_mtl_texture_path_and_bm(rest: &str) -> Option<(String, Option<f32>)> {
    let mut cursor = rest.trim_start();
    let mut bm_scale: Option<f32> = None;
    while let Some((tok, tail)) = split_first_token_preserve_rest(cursor) {
        match tok {
            "-bm" => {
                if let Some((val_tok, after_val)) = split_first_token_preserve_rest(tail) {
                    if let Ok(v) = val_tok.parse::<f32>() {
                        if v.is_finite() && (0.0..=MAX_NORMAL_MAP_SCALE).contains(&v) {
                            bm_scale = Some(normalize_zero_f32(v));
                        } else {
                            return None;
                        }
                    } else {
                        return None;
                    }
                    cursor = after_val.trim_start();
                } else {
                    return None;
                }
            }
            "-blendu" | "-blendv" | "-boost" | "-cc" | "-clamp" | "-imfchan" | "-texres" => {
                if let Some((_, after_val)) = split_first_token_preserve_rest(tail) {
                    cursor = after_val.trim_start();
                } else {
                    return None;
                }
            }
            "-mm" => {
                let mut next = tail;
                let mut skipped = 0;
                while skipped < 2 {
                    if let Some((_, after_val)) = split_first_token_preserve_rest(next) {
                        next = after_val;
                        skipped += 1;
                    } else {
                        return None;
                    }
                }
                cursor = next.trim_start();
            }
            "-o" | "-s" | "-t" => {
                let mut next = tail;
                let mut consumed = 0;
                while consumed < 3 {
                    let Some((num_tok, after_num)) = split_first_token_preserve_rest(next) else {
                        break;
                    };
                    if num_tok.parse::<f32>().is_ok_and(f32::is_finite) {
                        next = after_num;
                        consumed += 1;
                    } else {
                        break;
                    }
                }
                cursor = next.trim_start();
            }
            _ => break,
        }
    }
    let path = strip_wavefront_inline_comment(cursor, MTL_TEXTURE_EXTENSIONS);
    is_safe_relative_asset_path(path).then(|| (path.to_string(), bm_scale))
}

fn parse_mtl_texture_path(rest: &str) -> Option<String> {
    parse_mtl_texture_path_and_bm(rest).map(|(path, _)| path)
}

/// Extracts `norm` (explicit tangent-space normal map) and `map_Bump` / `bump` entries
/// keyed by `newmtl` material name. Returns `(relative_path, scale, is_explicit_norm)`.
pub fn extract_mtl_normal_map_paths(source: &str) -> BTreeMap<String, (String, f32, bool)> {
    let mut out = BTreeMap::new();
    let mut current_name: Option<String> = None;

    for raw_line in strip_utf8_bom(source).lines() {
        let line = raw_line.trim_start();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((tag, rest)) = split_first_token_preserve_rest(line) else {
            continue;
        };
        if tag == "newmtl" {
            let name = rest
                .split('#')
                .next()
                .unwrap_or("")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            current_name = (!name.is_empty()).then_some(name);
        } else if tag.eq_ignore_ascii_case("norm") {
            if let Some(ref name) = current_name {
                if let Some((path, bm_opt)) = parse_mtl_texture_path_and_bm(rest) {
                    out.insert(name.clone(), (path, bm_opt.unwrap_or(1.0), true));
                }
            }
        } else if tag.eq_ignore_ascii_case("map_Bump") || tag.eq_ignore_ascii_case("bump") {
            if let Some(ref name) = current_name {
                // Prefer an explicit `norm` declaration when both appear on the same material.
                if out.get(name).is_some_and(|(_, _, is_norm)| *is_norm) {
                    continue;
                }
                if let Some((path, bm_opt)) = parse_mtl_texture_path_and_bm(rest) {
                    out.insert(name.clone(), (path, bm_opt.unwrap_or(1.0), false));
                }
            }
        }
    }
    out
}

/// Parses an `.mtl` library and decodes `map_Kd` diffuse textures plus `norm` / `map_Bump` /
/// `bump` normal maps via `load_texture`. Grayscale `map_Bump` / `bump` height maps are
/// automatically converted to tangent-space RGB normal maps via central differences.
pub fn parse_mtl_str_with_textures_and_normals<F>(
    source: &str,
    mut load_texture: F,
) -> (
    BTreeMap<String, MeshMaterial3D>,
    BTreeMap<String, NormalMapBinding3D>,
    Vec<MeshTexture3D>,
)
where
    F: FnMut(&str) -> Option<MeshTexture3D>,
{
    let mut materials = parse_mtl_str(source);
    let map_kd_paths = extract_mtl_map_kd_paths(source);
    let normal_paths = extract_mtl_normal_map_paths(source);
    let mut normal_bindings: BTreeMap<String, NormalMapBinding3D> = BTreeMap::new();
    let mut textures: Vec<MeshTexture3D> = Vec::new();
    let mut loaded_by_key: BTreeMap<(String, bool), u32> = BTreeMap::new();

    for (mat_name, rel_path) in map_kd_paths {
        let Some(mat) = materials.get_mut(&mat_name) else {
            continue;
        };
        let cache_key = (rel_path.clone(), false);
        if let Some(&cached_idx) = loaded_by_key.get(&cache_key) {
            mat.base_color_texture = Some(cached_idx);
            continue;
        }
        if let Some(tex) = load_texture(&rel_path) {
            if tex.validate().is_ok() {
                let Ok(idx) = u32::try_from(textures.len()) else {
                    break;
                };
                textures.push(tex);
                loaded_by_key.insert(cache_key, idx);
                mat.base_color_texture = Some(idx);
            }
        }
    }

    for (mat_name, (rel_path, scale, is_explicit_norm)) in normal_paths {
        if !materials.contains_key(&mat_name) {
            continue;
        }
        if !scale.is_finite() || !(0.0..=MAX_NORMAL_MAP_SCALE).contains(&scale) {
            continue;
        }
        let cache_key = (rel_path.clone(), !is_explicit_norm);
        if let Some(&cached_idx) = loaded_by_key.get(&cache_key) {
            normal_bindings.insert(mat_name, NormalMapBinding3D::new(cached_idx, scale));
            continue;
        }
        if let Some(raw_tex) = load_texture(&rel_path) {
            if raw_tex.validate().is_err() {
                continue;
            }
            let final_tex = if !is_explicit_norm && is_grayscale_texture(&raw_tex) {
                match height_map_to_normal_map(&raw_tex, 2.0) {
                    Ok(converted) => converted,
                    Err(_) => continue,
                }
            } else {
                raw_tex
            };
            let Ok(idx) = u32::try_from(textures.len()) else {
                break;
            };
            textures.push(final_tex);
            loaded_by_key.insert(cache_key, idx);
            normal_bindings.insert(mat_name, NormalMapBinding3D::new(idx, scale));
        }
    }

    (materials, normal_bindings, textures)
}

/// Parses an `.mtl` library and decodes any referenced `map_Kd` diffuse textures via `load_texture`.
pub fn parse_mtl_str_with_textures<F>(
    source: &str,
    mut load_texture: F,
) -> (BTreeMap<String, MeshMaterial3D>, Vec<MeshTexture3D>)
where
    F: FnMut(&str) -> Option<MeshTexture3D>,
{
    let mut materials = parse_mtl_str(source);
    let map_kd_paths = extract_mtl_map_kd_paths(source);
    let mut textures: Vec<MeshTexture3D> = Vec::new();
    let mut loaded_by_path: BTreeMap<String, u32> = BTreeMap::new();

    for (mat_name, rel_path) in map_kd_paths {
        let Some(mat) = materials.get_mut(&mat_name) else {
            continue;
        };
        if let Some(&cached_idx) = loaded_by_path.get(&rel_path) {
            mat.base_color_texture = Some(cached_idx);
            continue;
        }
        if let Some(tex) = load_texture(&rel_path) {
            if tex.validate().is_ok() {
                let Ok(idx) = u32::try_from(textures.len()) else {
                    break;
                };
                textures.push(tex);
                loaded_by_path.insert(rel_path, idx);
                mat.base_color_texture = Some(idx);
            }
        }
    }

    (materials, textures)
}

fn parse_opt_f32(token: Option<&str>) -> Option<f32> {
    token
        .and_then(|raw| raw.parse::<f32>().ok())
        .filter(|v| v.is_finite())
}

/// Parses a UTF-8 Wavefront `.obj` byte slice into a validated `Mesh3D`.
pub fn parse_obj_bytes(bytes: &[u8], default_name: &str) -> Result<Mesh3D, Scene3DError> {
    parse_obj_bytes_with_materials(bytes, default_name, &BTreeMap::new())
}

/// Parses a UTF-8 Wavefront `.obj` byte slice with resolved `.mtl` materials into a validated `Mesh3D`.
pub fn parse_obj_bytes_with_materials(
    bytes: &[u8],
    default_name: &str,
    mtl_materials: &BTreeMap<String, MeshMaterial3D>,
) -> Result<Mesh3D, Scene3DError> {
    let source = std::str::from_utf8(bytes)
        .map_err(|err| Scene3DError::ParseError(format!("OBJ file is not valid UTF-8: {err}")))?;
    parse_obj_str_with_materials(source, default_name, mtl_materials)
}

/// Parses a Wavefront `.obj` text document into a validated `Mesh3D`.
///
/// Supports `v`, `vt`, `vn`, `f` (`v`, `v/vt`, `v//vn`, `v/vt/vn`), positive and
/// negative relative indices, and fan triangulation of quads / convex n-gons.
pub fn parse_obj_str(source: &str, default_name: &str) -> Result<Mesh3D, Scene3DError> {
    parse_obj_str_with_materials(source, default_name, &BTreeMap::new())
}

/// Parses a Wavefront `.obj` text document with optional `.mtl` material definitions.
pub fn parse_obj_str_with_materials(
    source: &str,
    default_name: &str,
    mtl_materials: &BTreeMap<String, MeshMaterial3D>,
) -> Result<Mesh3D, Scene3DError> {
    parse_obj_str_with_materials_and_textures(source, default_name, mtl_materials, &[])
}

/// Parses a Wavefront `.obj` text document with optional `.mtl` materials and decoded textures.
pub fn parse_obj_str_with_materials_and_textures(
    source: &str,
    default_name: &str,
    mtl_materials: &BTreeMap<String, MeshMaterial3D>,
    mtl_textures: &[MeshTexture3D],
) -> Result<Mesh3D, Scene3DError> {
    parse_obj_str_with_materials_textures_and_normals(
        source,
        default_name,
        mtl_materials,
        &BTreeMap::new(),
        mtl_textures,
    )
}

/// Parses a Wavefront `.obj` text document with optional `.mtl` materials, normal map bindings,
/// and decoded textures. Computes UV-derivative tangents automatically when any normal map is bound.
pub fn parse_obj_str_with_materials_textures_and_normals(
    source: &str,
    default_name: &str,
    mtl_materials: &BTreeMap<String, MeshMaterial3D>,
    mtl_normal_maps: &BTreeMap<String, NormalMapBinding3D>,
    mtl_textures: &[MeshTexture3D],
) -> Result<Mesh3D, Scene3DError> {
    let mut positions: Vec<Vec3> = Vec::new();
    let mut texcoords: Vec<Vec2> = Vec::new();
    let mut normals: Vec<Vec3> = Vec::new();

    let mut vertices: Vec<Vertex3D> = Vec::new();
    let mut explicit_normal_flags: Vec<bool> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    let mut out_materials: Vec<MeshMaterial3D> = Vec::new();
    let mut out_normal_maps: Vec<Option<NormalMapBinding3D>> = Vec::new();
    let mut out_textures: Vec<MeshTexture3D> = Vec::new();
    let mut remapped_tex: BTreeMap<u32, u32> = BTreeMap::new();
    let mut mat_name_to_idx: BTreeMap<String, u32> = BTreeMap::new();
    let mut triangle_materials: Vec<Option<u32>> = Vec::new();
    let mut active_material: Option<u32> = None;
    let mut mesh_name = default_name.to_string();
    let mut has_explicit_name = false;

    for (line_idx, raw_line) in strip_utf8_bom(source).lines().enumerate() {
        let line_no = line_idx + 1;
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }

        let mut tokens = line.split_whitespace();
        let Some(tag) = tokens.next() else {
            continue;
        };

        match tag {
            "o" | "g" => {
                let label: Vec<&str> = tokens.collect();
                if !label.is_empty() && !has_explicit_name {
                    let candidate = label.join(" ");
                    if is_valid_display_name(&candidate) {
                        mesh_name = candidate;
                        has_explicit_name = true;
                    }
                }
            }
            "usemtl" => {
                let mat_name = tokens.collect::<Vec<_>>().join(" ");
                if let Some(&existing_idx) = mat_name_to_idx.get(&mat_name) {
                    active_material = Some(existing_idx);
                } else if let Some(&raw_mat) = mtl_materials.get(&mat_name) {
                    let mut mat = raw_mat;
                    for tex_slot in [&mut mat.base_color_texture, &mut mat.emissive_texture] {
                        if let Some(src_tex_idx) = *tex_slot {
                            if let Some(&mapped) = remapped_tex.get(&src_tex_idx) {
                                *tex_slot = Some(mapped);
                            } else if let Some(tex) = mtl_textures.get(src_tex_idx as usize) {
                                if tex.validate().is_ok() {
                                    if let Ok(new_idx) = u32::try_from(out_textures.len()) {
                                        out_textures.push(tex.clone());
                                        remapped_tex.insert(src_tex_idx, new_idx);
                                        *tex_slot = Some(new_idx);
                                    } else {
                                        *tex_slot = None;
                                    }
                                } else {
                                    *tex_slot = None;
                                }
                            } else {
                                *tex_slot = None;
                            }
                        }
                    }
                    let mapped_normal = mtl_normal_maps.get(&mat_name).copied().and_then(|nm| {
                        if !nm.scale.is_finite()
                            || !(0.0..=MAX_NORMAL_MAP_SCALE).contains(&nm.scale)
                        {
                            return None;
                        }
                        let src_tex_idx = nm.texture_index;
                        let new_idx = if let Some(&mapped) = remapped_tex.get(&src_tex_idx) {
                            mapped
                        } else {
                            let tex = mtl_textures.get(src_tex_idx as usize)?;
                            if tex.validate().is_ok() {
                                let idx = u32::try_from(out_textures.len()).ok()?;
                                out_textures.push(tex.clone());
                                remapped_tex.insert(src_tex_idx, idx);
                                idx
                            } else {
                                return None;
                            }
                        };
                        Some(NormalMapBinding3D::new(new_idx, nm.scale))
                    });
                    let idx = u32::try_from(out_materials.len()).map_err(|_| {
                        Scene3DError::ParseError("OBJ material count exceeds u32::MAX".to_string())
                    })?;
                    out_materials.push(mat);
                    out_normal_maps.push(mapped_normal);
                    mat_name_to_idx.insert(mat_name, idx);
                    active_material = Some(idx);
                } else {
                    active_material = None;
                }
            }
            "v" => {
                let x = parse_finite_f32(tokens.next(), "vertex x", line_no)?;
                let y = parse_finite_f32(tokens.next(), "vertex y", line_no)?;
                let z = parse_finite_f32(tokens.next(), "vertex z", line_no)?;
                positions.push(Vec3::new(x, y, z));
            }
            "vt" => {
                let u = parse_finite_f32(tokens.next(), "texcoord u", line_no)?;
                let v = match tokens.next() {
                    Some(tok) => parse_finite_f32(Some(tok), "texcoord v", line_no)?,
                    None => 0.0,
                };
                texcoords.push(Vec2::new(u, v));
            }
            "vn" => {
                let nx = parse_finite_f32(tokens.next(), "normal x", line_no)?;
                let ny = parse_finite_f32(tokens.next(), "normal y", line_no)?;
                let nz = parse_finite_f32(tokens.next(), "normal z", line_no)?;
                normals.push(Vec3::new(nx, ny, nz).normalize_or(Vec3::UNIT_Z));
            }
            "f" => {
                let face_tokens: Vec<&str> = tokens.collect();
                if face_tokens.len() < 3 {
                    return Err(Scene3DError::ParseError(format!(
                        "OBJ line {line_no}: face must reference at least 3 vertices"
                    )));
                }

                let mut corners: Vec<(Vec3, Option<Vec3>, Vec2)> =
                    Vec::with_capacity(face_tokens.len());
                for tok in face_tokens {
                    let (v_idx, vt_idx, vn_idx) = parse_obj_face_vertex(tok, line_no)?;
                    let pos = resolve_obj_index(&positions, v_idx, "vertex position", line_no)?;
                    let uv = match vt_idx {
                        Some(idx) => resolve_obj_index(&texcoords, idx, "texcoord", line_no)?,
                        None => Vec2::ZERO,
                    };
                    let norm = match vn_idx {
                        Some(idx) => Some(resolve_obj_index(&normals, idx, "normal", line_no)?),
                        None => None,
                    };
                    corners.push((pos, norm, uv));
                }

                // Fan triangulation: (0, k, k + 1)
                for k in 1..(corners.len() - 1) {
                    let c0 = corners[0];
                    let c1 = corners[k];
                    let c2 = corners[k + 1];
                    let face_normal = face_normal_f64(c0.0, c1.0, c2.0, Vec3::UNIT_Z);

                    let base = checked_vertex_index_u32(vertices.len(), "OBJ")?;
                    let base_1 = base.checked_add(1).ok_or_else(|| {
                        Scene3DError::ParseError("OBJ vertex index overflow".to_string())
                    })?;
                    let base_2 = base.checked_add(2).ok_or_else(|| {
                        Scene3DError::ParseError("OBJ vertex index overflow".to_string())
                    })?;
                    for (pos, norm_opt, uv) in [c0, c1, c2] {
                        explicit_normal_flags.push(norm_opt.is_some());
                        vertices.push(Vertex3D::new(pos, norm_opt.unwrap_or(face_normal), uv));
                    }
                    indices.extend_from_slice(&[base, base_1, base_2]);
                    triangle_materials.push(active_material);
                }
            }
            _ => {
                // Ignore unsupported non-geometry directives (mtllib, s, l, etc.)
            }
        }
    }

    if vertices.is_empty() || indices.is_empty() {
        return Err(Scene3DError::ParseError(
            "OBJ file contains no renderable triangle faces".to_string(),
        ));
    }

    if explicit_normal_flags
        .iter()
        .any(|&has_explicit| !has_explicit)
    {
        compute_crease_smooth_normals(
            &mut vertices,
            &indices,
            Some(&explicit_normal_flags),
            STL_WELD_EPSILON,
            STL_CREASE_ANGLE_DEG,
        );
    }

    let mut mesh = Mesh3D::new(mesh_name, vertices, indices);
    if !out_materials.is_empty() && triangle_materials.iter().any(Option::is_some) {
        let has_any_normal_map = out_normal_maps.iter().any(Option::is_some);
        mesh.materials = out_materials;
        mesh.triangle_materials = triangle_materials;
        mesh.textures = out_textures;
        if has_any_normal_map {
            mesh.material_normal_maps = out_normal_maps;
            mesh.compute_tangents_from_uv();
        }
    }
    mesh.validate()?;
    Ok(mesh)
}

fn parse_finite_f32(token: Option<&str>, label: &str, line_no: usize) -> Result<f32, Scene3DError> {
    let raw = token.ok_or_else(|| {
        Scene3DError::ParseError(format!("OBJ line {line_no}: missing {label} value"))
    })?;
    let val: f32 = raw.parse().map_err(|_| {
        Scene3DError::ParseError(format!(
            "OBJ line {line_no}: invalid float '{raw}' for {label}"
        ))
    })?;
    if !val.is_finite() {
        return Err(Scene3DError::ParseError(format!(
            "OBJ line {line_no}: non-finite float '{raw}' for {label}"
        )));
    }
    Ok(val)
}

fn parse_obj_face_vertex(
    token: &str,
    line_no: usize,
) -> Result<(isize, Option<isize>, Option<isize>), Scene3DError> {
    let parts: Vec<&str> = token.split('/').collect();
    if parts.is_empty() || parts.len() > 3 {
        return Err(Scene3DError::ParseError(format!(
            "OBJ line {line_no}: malformed face vertex token '{token}'"
        )));
    }
    let v = parse_obj_index_part(parts[0], "position", line_no)?;
    let vt = if parts.len() >= 2 && !parts[1].is_empty() {
        Some(parse_obj_index_part(parts[1], "texcoord", line_no)?)
    } else {
        None
    };
    let vn = if parts.len() == 3 && !parts[2].is_empty() {
        Some(parse_obj_index_part(parts[2], "normal", line_no)?)
    } else {
        None
    };
    Ok((v, vt, vn))
}

fn parse_obj_index_part(raw: &str, label: &str, line_no: usize) -> Result<isize, Scene3DError> {
    let idx: isize = raw.parse().map_err(|_| {
        Scene3DError::ParseError(format!("OBJ line {line_no}: invalid {label} index '{raw}'"))
    })?;
    if idx == 0 {
        return Err(Scene3DError::ParseError(format!(
            "OBJ line {line_no}: OBJ {label} index 0 is invalid (1-based)"
        )));
    }
    Ok(idx)
}

fn resolve_obj_index<T: Copy>(
    table: &[T],
    raw_idx: isize,
    label: &str,
    line_no: usize,
) -> Result<T, Scene3DError> {
    let len = table.len() as isize;
    let resolved = if raw_idx > 0 {
        raw_idx - 1
    } else {
        len + raw_idx
    };
    if resolved < 0 || resolved >= len {
        return Err(Scene3DError::ParseError(format!(
            "OBJ line {line_no}: {label} index {raw_idx} out of range (available={len})"
        )));
    }
    Ok(table[resolved as usize])
}

// ---------------------------------------------------------------------------
// STL (Binary & ASCII) Parser with Crease-Aware Smooth Vertex Normal Welding
// ---------------------------------------------------------------------------

/// Parses either a Binary or ASCII `.stl` byte slice into a validated `Mesh3D`.
///
/// Binary STL files whose 80-byte header happens to begin with `"solid"` are detected
/// unambiguously via `bytes.len() >= 84 && 84 + triangle_count * 50 == bytes.len()`.
pub fn parse_stl_bytes(bytes: &[u8], default_name: &str) -> Result<Mesh3D, Scene3DError> {
    if is_binary_stl_bytes(bytes) {
        return parse_binary_stl_bytes(bytes, default_name);
    }
    let text = std::str::from_utf8(bytes).map_err(|err| {
        Scene3DError::ParseError(format!(
            "STL payload is neither a valid Binary STL nor valid UTF-8 ASCII STL: {err}"
        ))
    })?;
    parse_ascii_stl_str(text, default_name)
}

fn is_binary_stl_bytes(bytes: &[u8]) -> bool {
    if bytes.len() < 84 {
        return false;
    }
    let tri_count = u32::from_le_bytes([bytes[80], bytes[81], bytes[82], bytes[83]]) as usize;
    if tri_count == 0 {
        return false;
    }
    tri_count
        .checked_mul(50)
        .and_then(|body| body.checked_add(84))
        .is_some_and(|expected| expected == bytes.len())
}

/// Parses a Binary STL payload (80-byte header + u32 triangle count + 50-byte triangle records).
pub fn parse_binary_stl_bytes(bytes: &[u8], default_name: &str) -> Result<Mesh3D, Scene3DError> {
    if bytes.len() < 84 {
        return Err(Scene3DError::ParseError(format!(
            "Binary STL payload too short ({} bytes, minimum 84-byte header required)",
            bytes.len()
        )));
    }
    let tri_count = read_u32_le(bytes, 80)? as usize;
    if tri_count == 0 {
        return Err(Scene3DError::ParseError(
            "Binary STL contains 0 triangles".to_string(),
        ));
    }
    let expected_len = tri_count
        .checked_mul(50)
        .and_then(|body| body.checked_add(84))
        .ok_or_else(|| {
            Scene3DError::ParseError("Binary STL triangle count overflow".to_string())
        })?;
    if bytes.len() != expected_len {
        return Err(Scene3DError::ParseError(format!(
            "Binary STL size mismatch: expected {expected_len} bytes for {tri_count} triangles, got {}",
            bytes.len()
        )));
    }

    let mut vertices = Vec::with_capacity(tri_count * 3);
    let mut indices = Vec::with_capacity(tri_count * 3);

    for t in 0..tri_count {
        let base_off = 84 + t * 50;
        let nx = read_f32_le(bytes, base_off)?;
        let ny = read_f32_le(bytes, base_off + 4)?;
        let nz = read_f32_le(bytes, base_off + 8)?;
        let v0 = read_stl_vec3(bytes, base_off + 12, t, 0)?;
        let v1 = read_stl_vec3(bytes, base_off + 24, t, 1)?;
        let v2 = read_stl_vec3(bytes, base_off + 36, t, 2)?;

        let declared = if nx.is_finite() && ny.is_finite() && nz.is_finite() {
            Vec3::new(nx, ny, nz).normalize_or(Vec3::UNIT_Z)
        } else {
            Vec3::UNIT_Z
        };
        let face_normal = face_normal_f64(v0, v1, v2, declared);

        let v_base = checked_vertex_index_u32(vertices.len(), "Binary STL")?;
        let v_base_1 = v_base.checked_add(1).ok_or_else(|| {
            Scene3DError::ParseError("Binary STL vertex index overflow".to_string())
        })?;
        let v_base_2 = v_base.checked_add(2).ok_or_else(|| {
            Scene3DError::ParseError("Binary STL vertex index overflow".to_string())
        })?;
        vertices.push(Vertex3D::new(v0, face_normal, Vec2::ZERO));
        vertices.push(Vertex3D::new(v1, face_normal, Vec2::ZERO));
        vertices.push(Vertex3D::new(v2, face_normal, Vec2::ZERO));
        indices.extend_from_slice(&[v_base, v_base_1, v_base_2]);
    }

    compute_crease_smooth_normals(
        &mut vertices,
        &indices,
        None,
        STL_WELD_EPSILON,
        STL_CREASE_ANGLE_DEG,
    );

    let mesh = Mesh3D::new(default_name.to_string(), vertices, indices);
    mesh.validate()?;
    Ok(mesh)
}

fn read_stl_vec3(
    bytes: &[u8],
    offset: usize,
    tri_idx: usize,
    corner_idx: usize,
) -> Result<Vec3, Scene3DError> {
    let x = read_f32_le(bytes, offset)?;
    let y = read_f32_le(bytes, offset + 4)?;
    let z = read_f32_le(bytes, offset + 8)?;
    if !x.is_finite() || !y.is_finite() || !z.is_finite() {
        return Err(Scene3DError::ParseError(format!(
            "Binary STL triangle #{tri_idx} vertex #{corner_idx} contains non-finite coordinates"
        )));
    }
    Ok(Vec3::new(x, y, z))
}

/// Parses an ASCII `.stl` document (`solid ... facet normal ... vertex ... endsolid`).
pub fn parse_ascii_stl_str(source: &str, default_name: &str) -> Result<Mesh3D, Scene3DError> {
    let mut mesh_name = default_name.to_string();
    let mut saw_solid = false;
    let mut in_facet = false;
    let mut vertices: Vec<Vertex3D> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    let mut current_normal: Option<Vec3> = None;
    let mut facet_verts: Vec<Vec3> = Vec::with_capacity(3);

    for (line_idx, raw_line) in strip_utf8_bom(source).lines().enumerate() {
        let line_no = line_idx + 1;
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let mut tokens = line.split_whitespace();
        let Some(head) = tokens.next() else {
            continue;
        };
        if head.eq_ignore_ascii_case("solid") {
            saw_solid = true;
            if mesh_name == default_name {
                let label: Vec<&str> = tokens.collect();
                if !label.is_empty() {
                    let candidate = label.join(" ");
                    if !candidate.chars().any(char::is_control) {
                        mesh_name = candidate;
                    }
                }
            }
        } else if head.eq_ignore_ascii_case("facet") {
            if in_facet {
                return Err(Scene3DError::ParseError(format!(
                    "ASCII STL line {line_no}: nested 'facet' before 'endfacet'"
                )));
            }
            in_facet = true;
            facet_verts.clear();
            current_normal = None;
            if tokens
                .next()
                .is_some_and(|kw| kw.eq_ignore_ascii_case("normal"))
            {
                if let (Some(nx), Some(ny), Some(nz)) = (
                    parse_opt_f32(tokens.next()),
                    parse_opt_f32(tokens.next()),
                    parse_opt_f32(tokens.next()),
                ) {
                    current_normal = Vec3::new(nx, ny, nz).normalize();
                }
            }
        } else if head.eq_ignore_ascii_case("vertex") {
            if !in_facet {
                return Err(Scene3DError::ParseError(format!(
                    "ASCII STL line {line_no}: 'vertex' encountered outside 'facet' block"
                )));
            }
            let x = parse_stl_ascii_f32(tokens.next(), "vertex x", line_no)?;
            let y = parse_stl_ascii_f32(tokens.next(), "vertex y", line_no)?;
            let z = parse_stl_ascii_f32(tokens.next(), "vertex z", line_no)?;
            facet_verts.push(Vec3::new(x, y, z));
        } else if head.eq_ignore_ascii_case("endfacet") {
            if !in_facet {
                return Err(Scene3DError::ParseError(format!(
                    "ASCII STL line {line_no}: 'endfacet' without matching 'facet'"
                )));
            }
            if facet_verts.len() < 3 {
                return Err(Scene3DError::ParseError(format!(
                    "ASCII STL line {line_no}: facet has fewer than 3 vertices"
                )));
            }
            for k in 1..(facet_verts.len() - 1) {
                let v0 = facet_verts[0];
                let v1 = facet_verts[k];
                let v2 = facet_verts[k + 1];
                let fallback = current_normal.unwrap_or(Vec3::UNIT_Z);
                let face_normal = face_normal_f64(v0, v1, v2, fallback);
                let v_base = checked_vertex_index_u32(vertices.len(), "ASCII STL")?;
                let v_base_1 = v_base.checked_add(1).ok_or_else(|| {
                    Scene3DError::ParseError("ASCII STL vertex index overflow".to_string())
                })?;
                let v_base_2 = v_base.checked_add(2).ok_or_else(|| {
                    Scene3DError::ParseError("ASCII STL vertex index overflow".to_string())
                })?;
                vertices.push(Vertex3D::new(v0, face_normal, Vec2::ZERO));
                vertices.push(Vertex3D::new(v1, face_normal, Vec2::ZERO));
                vertices.push(Vertex3D::new(v2, face_normal, Vec2::ZERO));
                indices.extend_from_slice(&[v_base, v_base_1, v_base_2]);
            }
            facet_verts.clear();
            current_normal = None;
            in_facet = false;
        }
    }

    if in_facet {
        return Err(Scene3DError::ParseError(
            "ASCII STL file ended with unclosed 'facet' block".to_string(),
        ));
    }

    if !saw_solid || vertices.is_empty() || indices.is_empty() {
        return Err(Scene3DError::ParseError(
            "ASCII STL file contains no renderable triangle facets".to_string(),
        ));
    }

    compute_crease_smooth_normals(
        &mut vertices,
        &indices,
        None,
        STL_WELD_EPSILON,
        STL_CREASE_ANGLE_DEG,
    );

    let mesh = Mesh3D::new(mesh_name, vertices, indices);
    mesh.validate()?;
    Ok(mesh)
}

fn parse_stl_ascii_f32(
    token: Option<&str>,
    label: &str,
    line_no: usize,
) -> Result<f32, Scene3DError> {
    let raw = token.ok_or_else(|| {
        Scene3DError::ParseError(format!("ASCII STL line {line_no}: missing {label}"))
    })?;
    let val: f32 = raw.parse().map_err(|_| {
        Scene3DError::ParseError(format!(
            "ASCII STL line {line_no}: invalid float '{raw}' for {label}"
        ))
    })?;
    if !val.is_finite() {
        return Err(Scene3DError::ParseError(format!(
            "ASCII STL line {line_no}: non-finite float '{raw}' for {label}"
        )));
    }
    Ok(val)
}

#[derive(Clone, Copy)]
struct WeldedCorner {
    vertex_idx: usize,
    face_unit: Vec3,
    weighted_normal: Vec3,
}

/// Computes angle-weighted smooth vertex normals by welding coincident vertices within `epsilon`
/// whenever adjacent face normals differ by at most `crease_angle_deg`, preserving crisp sharp
/// edges above the threshold while making curved CAD geometry silky smooth.
fn compute_crease_smooth_normals(
    vertices: &mut [Vertex3D],
    indices: &[u32],
    explicit_mask: Option<&[bool]>,
    epsilon: f32,
    crease_angle_deg: f32,
) {
    let tris = indices.as_chunks::<3>().0;
    if tris.is_empty() {
        return;
    }

    let cos_crease = crease_angle_deg.to_radians().cos();
    let eps_sq = epsilon * epsilon;
    let cell_size = f64::from(epsilon * 10.0).max(1e-4);
    let inv_cell = 1.0 / cell_size;
    // Cap per-cell neighbor scans to prevent O(N^2) stalls on singular vertex pileups.
    const MAX_WELD_BUCKET_ENTRIES: usize = 256;

    let quantize = |p: Vec3| -> (i64, i64, i64) {
        (
            (f64::from(p.x) * inv_cell).clamp(-1e15, 1e15).floor() as i64,
            (f64::from(p.y) * inv_cell).clamp(-1e15, 1e15).floor() as i64,
            (f64::from(p.z) * inv_cell).clamp(-1e15, 1e15).floor() as i64,
        )
    };

    let mut tri_face_units: Vec<Vec3> = Vec::with_capacity(tris.len());
    let mut grid: HashMap<(i64, i64, i64), Vec<WeldedCorner>> =
        HashMap::with_capacity(tris.len() * 2);

    for tri in tris {
        let (i0, i1, i2) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
        if i0 >= vertices.len() || i1 >= vertices.len() || i2 >= vertices.len() {
            tri_face_units.push(Vec3::UNIT_Z);
            continue;
        }
        let p0 = vertices[i0].position;
        let p1 = vertices[i1].position;
        let p2 = vertices[i2].position;
        let fallback = vertices[i0].normal.normalize_or(Vec3::UNIT_Z);
        let face_unit = face_normal_f64(p0, p1, p2, fallback);
        tri_face_units.push(face_unit);

        let a0 = corner_interior_angle(p0, p1, p2);
        let a1 = corner_interior_angle(p1, p2, p0);
        let a2 = corner_interior_angle(p2, p0, p1);

        for (vi, pos, angle) in [(i0, p0, a0), (i1, p1, a1), (i2, p2, a2)] {
            grid.entry(quantize(pos)).or_default().push(WeldedCorner {
                vertex_idx: vi,
                face_unit,
                weighted_normal: face_unit * angle,
            });
        }
    }

    let mut smoothed_normals: Vec<Option<Vec3>> = vec![None; vertices.len()];
    for (tri_idx, tri) in tris.iter().enumerate() {
        let ref_face = tri_face_units[tri_idx];
        for &raw_idx in tri {
            let vi = raw_idx as usize;
            if vi >= vertices.len() {
                continue;
            }
            if explicit_mask.is_some_and(|mask| mask.get(vi).copied().unwrap_or(false)) {
                continue;
            }
            let pos = vertices[vi].position;
            let (cx, cy, cz) = quantize(pos);
            let mut accum = Vec3::ZERO;

            for dx in -1..=1 {
                for dy in -1..=1 {
                    for dz in -1..=1 {
                        let Some(bucket) = grid.get(&(cx + dx, cy + dy, cz + dz)) else {
                            continue;
                        };
                        if bucket.len() > MAX_WELD_BUCKET_ENTRIES {
                            continue;
                        }
                        for entry in bucket {
                            let d = vertices[entry.vertex_idx].position - pos;
                            if d.length_sq() <= eps_sq
                                && ref_face.dot(entry.face_unit) >= cos_crease
                            {
                                accum = accum + entry.weighted_normal;
                            }
                        }
                    }
                }
            }

            smoothed_normals[vi] = Some(accum.normalize_or(ref_face));
        }
    }

    for (vi, norm_opt) in smoothed_normals.into_iter().enumerate() {
        if let Some(norm) = norm_opt {
            vertices[vi].normal = norm;
        }
    }
}

fn normalize_vec_f64(dx: f64, dy: f64, dz: f64) -> Option<[f64; 3]> {
    let max_abs = dx.abs().max(dy.abs()).max(dz.abs());
    if !max_abs.is_finite() || max_abs == 0.0 {
        return None;
    }
    let sx = dx / max_abs;
    let sy = dy / max_abs;
    let sz = dz / max_abs;
    let len = (sx * sx + sy * sy + sz * sz).sqrt();
    if len.is_finite() && len > 0.0 {
        Some([sx / len, sy / len, sz / len])
    } else {
        None
    }
}

fn corner_interior_angle(origin: Vec3, a: Vec3, b: Vec3) -> f32 {
    let Some(u) = normalize_vec_f64(
        f64::from(a.x) - f64::from(origin.x),
        f64::from(a.y) - f64::from(origin.y),
        f64::from(a.z) - f64::from(origin.z),
    ) else {
        return 1.0;
    };
    let Some(v) = normalize_vec_f64(
        f64::from(b.x) - f64::from(origin.x),
        f64::from(b.y) - f64::from(origin.y),
        f64::from(b.z) - f64::from(origin.z),
    ) else {
        return 1.0;
    };
    let dot = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]).clamp(-1.0, 1.0);
    (dot.acos() as f32).max(1e-4)
}

// ---------------------------------------------------------------------------
// glTF 2.0 (`.glb` & External-Reference `.gltf`) Parser
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct GltfDocument {
    #[serde(default)]
    buffers: Vec<GltfBuffer>,
    #[serde(default)]
    meshes: Vec<GltfMesh>,
    #[serde(default)]
    nodes: Vec<GltfNode>,
    #[serde(default)]
    scenes: Vec<GltfScene>,
    scene: Option<usize>,
    #[serde(default)]
    accessors: Vec<GltfAccessor>,
    #[serde(default, rename = "bufferViews")]
    buffer_views: Vec<GltfBufferView>,
    #[serde(default)]
    materials: Vec<GltfMaterial>,
    #[serde(default)]
    textures: Vec<GltfTexture>,
    #[serde(default)]
    images: Vec<GltfImage>,
}

#[derive(Debug, Deserialize)]
struct GltfBuffer {
    uri: Option<String>,
    #[serde(rename = "byteLength")]
    byte_length: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct GltfMaterial {
    #[serde(rename = "pbrMetallicRoughness")]
    pbr_metallic_roughness: Option<GltfPbrMetallicRoughness>,
    #[serde(rename = "normalTexture")]
    normal_texture: Option<GltfNormalTextureInfo>,
    #[serde(rename = "emissiveFactor")]
    emissive_factor: Option<[f32; 3]>,
    #[serde(rename = "emissiveTexture")]
    emissive_texture: Option<GltfTextureInfo>,
    #[serde(rename = "doubleSided")]
    double_sided: Option<bool>,
    #[serde(rename = "alphaMode")]
    alpha_mode: Option<String>,
    #[serde(rename = "alphaCutoff")]
    alpha_cutoff: Option<f32>,
}

#[derive(Debug, Deserialize)]
struct GltfNormalTextureInfo {
    index: usize,
    scale: Option<f32>,
}

#[derive(Debug, Deserialize)]
struct GltfPbrMetallicRoughness {
    #[serde(rename = "baseColorFactor")]
    base_color_factor: Option<[f32; 4]>,
    #[serde(rename = "metallicFactor")]
    metallic_factor: Option<f32>,
    #[serde(rename = "roughnessFactor")]
    roughness_factor: Option<f32>,
    #[serde(rename = "baseColorTexture")]
    base_color_texture: Option<GltfTextureInfo>,
}

#[derive(Debug, Deserialize)]
struct GltfTextureInfo {
    index: usize,
}

#[derive(Debug, Deserialize)]
struct GltfTexture {
    source: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct GltfImage {
    #[serde(rename = "bufferView")]
    buffer_view: Option<usize>,
    uri: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GltfScene {
    #[serde(default)]
    nodes: Vec<usize>,
}

#[derive(Debug, Deserialize)]
struct GltfNode {
    name: Option<String>,
    mesh: Option<usize>,
    #[serde(default)]
    children: Vec<usize>,
    matrix: Option<[f32; 16]>,
    translation: Option<[f32; 3]>,
    rotation: Option<[f32; 4]>,
    scale: Option<[f32; 3]>,
}

#[derive(Debug, Deserialize)]
struct GltfMesh {
    name: Option<String>,
    #[serde(default)]
    primitives: Vec<GltfPrimitive>,
}

#[derive(Debug, Deserialize)]
struct GltfPrimitive {
    attributes: GltfAttributes,
    indices: Option<usize>,
    mode: Option<u32>,
    material: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct GltfAttributes {
    #[serde(rename = "POSITION")]
    position: Option<usize>,
    #[serde(rename = "NORMAL")]
    normal: Option<usize>,
    #[serde(rename = "TANGENT")]
    tangent: Option<usize>,
    #[serde(rename = "TEXCOORD_0")]
    texcoord_0: Option<usize>,
    #[serde(rename = "COLOR_0")]
    color_0: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct GltfAccessor {
    #[serde(rename = "bufferView")]
    buffer_view: Option<usize>,
    #[serde(default, rename = "byteOffset")]
    byte_offset: usize,
    #[serde(rename = "componentType")]
    component_type: u32,
    count: usize,
    #[serde(rename = "type")]
    accessor_type: String,
}

#[derive(Debug, Deserialize)]
struct GltfBufferView {
    #[serde(default)]
    buffer: usize,
    #[serde(default, rename = "byteOffset")]
    byte_offset: usize,
    #[serde(rename = "byteLength")]
    byte_length: usize,
    #[serde(rename = "byteStride")]
    byte_stride: Option<usize>,
}

/// Parses a self-contained glTF 2.0 JSON (`.gltf` with `data:` URIs) payload into a validated `Mesh3D`.
pub fn parse_gltf_bytes(bytes: &[u8], default_name: &str) -> Result<Mesh3D, Scene3DError> {
    parse_gltf_bytes_with_resolvers(
        bytes,
        default_name,
        |uri| {
            Err(Scene3DError::AssetNotFound(format!(
                "external glTF URI '{uri}' cannot be resolved without a file resolver"
            )))
        },
        |_| None,
    )
}

/// Parses a glTF 2.0 JSON (`.gltf`) payload into a validated `Mesh3D`, resolving external
/// `.bin` buffers and external PNG/JPEG texture URIs via `resolve_uri` and `decode_texture`.
pub fn parse_gltf_bytes_with_resolvers<FB, FT>(
    bytes: &[u8],
    default_name: &str,
    mut resolve_uri: FB,
    mut decode_texture: FT,
) -> Result<Mesh3D, Scene3DError>
where
    FB: FnMut(&str) -> Result<Vec<u8>, Scene3DError>,
    FT: FnMut(&[u8]) -> Option<MeshTexture3D>,
{
    let json_str = strip_utf8_bom(
        std::str::from_utf8(bytes)
            .map_err(|err| {
                Scene3DError::ParseError(format!("glTF JSON is not valid UTF-8: {err}"))
            })?
            .trim_end_matches('\0'),
    );
    let doc: GltfDocument = serde_json::from_str(json_str)
        .map_err(|err| Scene3DError::ParseError(format!("glTF JSON parse failed: {err}")))?;

    let mut resolved_buffers: Vec<Vec<u8>> = Vec::with_capacity(doc.buffers.len());
    for (idx, buf) in doc.buffers.iter().enumerate() {
        let uri = buf.uri.as_deref().ok_or_else(|| {
            Scene3DError::ParseError(format!(
                "glTF buffer #{idx} is missing required 'uri' field"
            ))
        })?;
        let data = resolve_gltf_uri_bytes(uri, &mut resolve_uri)?;
        if let Some(declared) = buf.byte_length {
            if data.len() < declared {
                return Err(Scene3DError::ParseError(format!(
                    "glTF buffer #{idx} ('{uri}') is shorter than declared byteLength ({} < {declared})",
                    data.len()
                )));
            }
        }
        resolved_buffers.push(data);
    }

    let buffer_slices: Vec<&[u8]> = resolved_buffers.iter().map(Vec::as_slice).collect();
    build_mesh_from_gltf_doc(
        &doc,
        &buffer_slices,
        default_name,
        &mut resolve_uri,
        &mut decode_texture,
    )
}

/// Parses a glTF 2.0 binary (`.glb`) payload into a validated `Mesh3D`.
///
/// Validates header magic/version/length, JSON and BIN chunks, accessor/bufferView
/// bounds, node transforms, triangle primitives, index ranges, PBR materials, and `COLOR_0`.
pub fn parse_glb_bytes(bytes: &[u8], default_name: &str) -> Result<Mesh3D, Scene3DError> {
    parse_glb_bytes_with_texture_decoder(bytes, default_name, |_| None)
}

/// Parses a glTF 2.0 binary (`.glb`) payload into a validated `Mesh3D`, optionally
/// decoding embedded PNG/JPEG `baseColorTexture` image payloads via `decode_texture`.
pub fn parse_glb_bytes_with_texture_decoder<F>(
    bytes: &[u8],
    default_name: &str,
    mut decode_texture: F,
) -> Result<Mesh3D, Scene3DError>
where
    F: FnMut(&[u8]) -> Option<MeshTexture3D>,
{
    if bytes.len() < 12 {
        return Err(Scene3DError::ParseError(format!(
            "GLB payload too short ({} bytes, minimum 12-byte header required)",
            bytes.len()
        )));
    }
    if &bytes[0..4] != GLB_MAGIC {
        return Err(Scene3DError::ParseError(
            "invalid GLB magic header (expected 'glTF')".to_string(),
        ));
    }
    let version = read_u32_le(bytes, 4)?;
    if version != GLB_VERSION {
        return Err(Scene3DError::ParseError(format!(
            "unsupported GLB version {version} (expected 2)"
        )));
    }
    let total_length = read_u32_le(bytes, 8)? as usize;
    if total_length < 12 || total_length > bytes.len() {
        return Err(Scene3DError::ParseError(format!(
            "invalid GLB declared length {total_length} (actual buffer {} bytes)",
            bytes.len()
        )));
    }

    let mut offset = 12_usize;
    let mut json_chunk: Option<&[u8]> = None;
    let mut bin_chunk: Option<&[u8]> = None;

    while offset < total_length {
        if offset + 8 > total_length {
            return Err(Scene3DError::ParseError(format!(
                "truncated GLB chunk header at offset {offset}"
            )));
        }
        let chunk_len = read_u32_le(bytes, offset)? as usize;
        let chunk_type = read_u32_le(bytes, offset + 4)?;
        let data_start = offset + 8;
        let data_end = data_start.checked_add(chunk_len).ok_or_else(|| {
            Scene3DError::ParseError("GLB chunk length arithmetic overflow".to_string())
        })?;
        if data_end > total_length {
            return Err(Scene3DError::ParseError(format!(
                "GLB chunk at offset {offset} exceeds declared file length ({data_end} > {total_length})"
            )));
        }
        let payload = &bytes[data_start..data_end];
        if json_chunk.is_none() {
            if chunk_type != GLB_CHUNK_JSON {
                return Err(Scene3DError::ParseError(
                    "first GLB chunk must be JSON (0x4E4F534A)".to_string(),
                ));
            }
            json_chunk = Some(payload);
        } else if chunk_type == GLB_CHUNK_BIN && bin_chunk.is_none() {
            bin_chunk = Some(payload);
        }
        offset = data_end;
    }

    let json_bytes = json_chunk.ok_or_else(|| {
        Scene3DError::ParseError("GLB file is missing required JSON chunk".to_string())
    })?;
    let json_str = strip_utf8_bom(
        std::str::from_utf8(json_bytes)
            .map_err(|err| {
                Scene3DError::ParseError(format!("GLB JSON chunk is invalid UTF-8: {err}"))
            })?
            .trim_end_matches('\0'),
    );
    let doc: GltfDocument = serde_json::from_str(json_str)
        .map_err(|err| Scene3DError::ParseError(format!("GLB JSON parse failed: {err}")))?;
    let bin = bin_chunk.ok_or_else(|| {
        Scene3DError::ParseError("GLB file is missing BIN geometry chunk".to_string())
    })?;

    let mut extra_buffers: Vec<Vec<u8>> = Vec::new();
    let mut buffer_slices: Vec<&[u8]> = Vec::with_capacity(doc.buffers.len().max(1));
    if doc.buffers.is_empty() {
        buffer_slices.push(bin);
    } else {
        for (idx, buf) in doc.buffers.iter().enumerate() {
            if idx == 0 && buf.uri.is_none() {
                if let Some(declared) = buf.byte_length {
                    if bin.len() < declared {
                        return Err(Scene3DError::ParseError(format!(
                            "GLB buffer #{idx} BIN chunk is shorter than declared byteLength ({} < {declared})",
                            bin.len()
                        )));
                    }
                }
                buffer_slices.push(bin);
            } else if let Some(ref uri) = buf.uri {
                let decoded = decode_data_uri(uri)?;
                if let Some(declared) = buf.byte_length {
                    if decoded.len() < declared {
                        return Err(Scene3DError::ParseError(format!(
                            "GLB buffer #{idx} data URI is shorter than declared byteLength ({} < {declared})",
                            decoded.len()
                        )));
                    }
                }
                extra_buffers.push(decoded);
                buffer_slices.push(&[]);
            } else {
                return Err(Scene3DError::ParseError(format!(
                    "GLB buffer #{idx} is missing 'uri' (only buffer #0 may reference the BIN chunk)"
                )));
            }
        }
        let mut extra_iter = extra_buffers.iter();
        for (idx, buf) in doc.buffers.iter().enumerate() {
            if !(idx == 0 && buf.uri.is_none()) && buf.uri.is_some() {
                if let Some(vec_ref) = extra_iter.next() {
                    buffer_slices[idx] = vec_ref.as_slice();
                }
            }
        }
    }

    let mut no_external = |uri: &str| {
        Err(Scene3DError::AssetNotFound(format!(
            "GLB cannot resolve external URI '{uri}'"
        )))
    };

    build_mesh_from_gltf_doc(
        &doc,
        &buffer_slices,
        default_name,
        &mut no_external,
        &mut decode_texture,
    )
}

fn build_mesh_from_gltf_doc<FB, FT>(
    doc: &GltfDocument,
    buffers: &[&[u8]],
    default_name: &str,
    resolve_uri: &mut FB,
    decode_texture: &mut FT,
) -> Result<Mesh3D, Scene3DError>
where
    FB: FnMut(&str) -> Result<Vec<u8>, Scene3DError>,
    FT: FnMut(&[u8]) -> Option<MeshTexture3D>,
{
    if doc.meshes.is_empty() {
        return Err(Scene3DError::ParseError(
            "glTF document contains no meshes".to_string(),
        ));
    }

    if let Some(scene_idx) = doc.scene {
        if scene_idx >= doc.scenes.len() {
            return Err(Scene3DError::ParseError(format!(
                "glTF active scene index {scene_idx} out of bounds"
            )));
        }
    }

    // Collect (mesh_index, world_matrix, optional_node_name) placements from active scene graph.
    let mut placements: Vec<(usize, Mat4, Option<&str>)> = Vec::new();
    if !doc.nodes.is_empty() {
        let root_nodes: Vec<usize> = if let Some(scene_idx) = doc.scene {
            let scene = doc.scenes.get(scene_idx).ok_or_else(|| {
                Scene3DError::ParseError(format!(
                    "glTF active scene index {scene_idx} out of bounds"
                ))
            })?;
            scene.nodes.clone()
        } else if let Some(first_scene) = doc.scenes.first() {
            first_scene.nodes.clone()
        } else {
            let mut is_child = vec![false; doc.nodes.len()];
            for node in &doc.nodes {
                for &c in &node.children {
                    if c < is_child.len() {
                        is_child[c] = true;
                    }
                }
            }
            (0..doc.nodes.len()).filter(|&i| !is_child[i]).collect()
        };
        let mut visited = vec![false; doc.nodes.len()];
        let mut visits = 0_usize;
        for root_idx in root_nodes {
            collect_gltf_node_placements(
                &doc.nodes,
                root_idx,
                Mat4::IDENTITY,
                0,
                &mut visits,
                &mut visited,
                &mut placements,
            )?;
        }
    }
    if placements.is_empty() {
        for mesh_idx in 0..doc.meshes.len() {
            placements.push((mesh_idx, Mat4::IDENTITY, None));
        }
    }

    // Parse glTF 2.0 PBR materials (including alphaMode, emissiveFactor, normalTexture, and textures).
    let mut out_textures: Vec<MeshTexture3D> = Vec::new();
    let mut decoded_image_to_tex: BTreeMap<usize, u32> = BTreeMap::new();
    let mut out_materials: Vec<MeshMaterial3D> = Vec::with_capacity(doc.materials.len());
    let mut out_material_normal_maps: Vec<Option<NormalMapBinding3D>> =
        Vec::with_capacity(doc.materials.len());

    for (mat_idx, gltf_mat) in doc.materials.iter().enumerate() {
        let pbr = gltf_mat.pbr_metallic_roughness.as_ref();
        let base_color = match pbr.and_then(|p| p.base_color_factor) {
            Some([r, g, b, a]) => ColorRgba::new(
                normalize_zero_f32(linear_to_srgb(if r.is_finite() {
                    r.clamp(0.0, 1.0)
                } else {
                    1.0
                })),
                normalize_zero_f32(linear_to_srgb(if g.is_finite() {
                    g.clamp(0.0, 1.0)
                } else {
                    1.0
                })),
                normalize_zero_f32(linear_to_srgb(if b.is_finite() {
                    b.clamp(0.0, 1.0)
                } else {
                    1.0
                })),
                normalize_zero_f32(if a.is_finite() {
                    a.clamp(0.0, 1.0)
                } else {
                    1.0
                }),
            ),
            None => ColorRgba::WHITE,
        };
        let metallic = normalize_zero_f32(
            pbr.and_then(|p| p.metallic_factor)
                .filter(|v| v.is_finite())
                .map_or(0.20, |v| v.clamp(0.0, 1.0)),
        );
        let roughness = normalize_zero_f32(
            pbr.and_then(|p| p.roughness_factor)
                .filter(|v| v.is_finite())
                .map_or(0.45, |v| v.clamp(0.04, 1.0)),
        );
        let emissive_factor = match gltf_mat.emissive_factor {
            Some([r, g, b]) => [
                normalize_zero_f32(if r.is_finite() { r.max(0.0) } else { 0.0 }),
                normalize_zero_f32(if g.is_finite() { g.max(0.0) } else { 0.0 }),
                normalize_zero_f32(if b.is_finite() { b.max(0.0) } else { 0.0 }),
            ],
            None => [0.0, 0.0, 0.0],
        };
        let emissive = ColorRgb::new(
            normalize_zero_f32(linear_to_srgb(emissive_factor[0].clamp(0.0, 1.0))),
            normalize_zero_f32(linear_to_srgb(emissive_factor[1].clamp(0.0, 1.0))),
            normalize_zero_f32(linear_to_srgb(emissive_factor[2].clamp(0.0, 1.0))),
        );
        let alpha_mode = match gltf_mat.alpha_mode.as_deref() {
            Some("MASK") => AlphaMode3D::Mask(normalize_zero_f32(
                gltf_mat
                    .alpha_cutoff
                    .filter(|v| v.is_finite())
                    .unwrap_or(0.5)
                    .clamp(0.0, 1.0),
            )),
            Some("BLEND") => AlphaMode3D::Blend,
            _ => AlphaMode3D::Opaque,
        };
        let double_sided = gltf_mat.double_sided.unwrap_or(true);

        let mut resolve_gltf_texture_info = |tex_info: Option<&GltfTextureInfo>| -> Option<u32> {
            let img_idx = tex_info
                .and_then(|info| doc.textures.get(info.index))
                .and_then(|tex| tex.source)?;
            if let Some(&cached) = decoded_image_to_tex.get(&img_idx) {
                return Some(cached);
            }
            let img = doc.images.get(img_idx)?;
            let decoded = if let Some(bv_idx) = img.buffer_view {
                let bv = doc.buffer_views.get(bv_idx)?;
                let buf = buffers.get(bv.buffer)?;
                let bv_end = bv.byte_offset.checked_add(bv.byte_length)?;
                let img_bytes = buf.get(bv.byte_offset..bv_end)?;
                decode_texture(img_bytes)?
            } else {
                let uri = img.uri.as_deref()?;
                let img_bytes = resolve_gltf_uri_bytes(uri, resolve_uri).ok()?;
                decode_texture(&img_bytes)?
            };
            if decoded.validate().is_err() {
                return None;
            }
            let tex_idx = u32::try_from(out_textures.len()).ok()?;
            out_textures.push(decoded);
            decoded_image_to_tex.insert(img_idx, tex_idx);
            Some(tex_idx)
        };

        // Strictly validate glTF normalTexture index & scale before resolving image bytes.
        let validated_normal_info = if let Some(ref info) = gltf_mat.normal_texture {
            if info.index >= doc.textures.len() {
                return Err(Scene3DError::ParseError(format!(
                    "glTF material #{mat_idx} normalTexture index {} out of bounds (textures={})",
                    info.index,
                    doc.textures.len()
                )));
            }
            let scale = info.scale.unwrap_or(1.0);
            if !scale.is_finite() || !(0.0..=MAX_NORMAL_MAP_SCALE).contains(&scale) {
                return Err(Scene3DError::ParseError(format!(
                    "glTF material #{mat_idx} normalTexture scale ({scale}) must be finite and within [0.0, {MAX_NORMAL_MAP_SCALE}]"
                )));
            }
            Some((info.index, normalize_zero_f32(scale)))
        } else {
            None
        };

        let base_color_texture =
            resolve_gltf_texture_info(pbr.and_then(|p| p.base_color_texture.as_ref()));
        let emissive_texture = resolve_gltf_texture_info(gltf_mat.emissive_texture.as_ref());
        let normal_map_binding = validated_normal_info.and_then(|(tex_idx, scale)| {
            let tex_info = GltfTextureInfo { index: tex_idx };
            let resolved_idx = resolve_gltf_texture_info(Some(&tex_info))?;
            Some(NormalMapBinding3D::new(resolved_idx, scale))
        });

        out_materials.push(MeshMaterial3D {
            base_color,
            metallic,
            roughness,
            emissive,
            double_sided,
            base_color_texture,
            emissive_texture,
            alpha_mode,
            emissive_factor,
        });
        out_material_normal_maps.push(normal_map_binding);
    }

    let has_any_normal_map = out_material_normal_maps.iter().any(Option::is_some);
    let mut has_any_explicit_tangent = false;
    let mut out_vertices = Vec::new();
    let mut out_tangents: Vec<[f32; 4]> = Vec::new();
    let mut out_indices = Vec::new();
    let mut out_triangle_materials: Vec<Option<u32>> = Vec::new();
    let mut has_any_vertex_colors = false;
    let mut chosen_name: Option<String> = None;

    for (mesh_idx, world_mat, node_name) in placements {
        let gltf_mesh = doc.meshes.get(mesh_idx).ok_or_else(|| {
            Scene3DError::ParseError(format!(
                "glTF node references invalid mesh index {mesh_idx}"
            ))
        })?;
        if chosen_name.is_none() {
            if let Some(ref name) = gltf_mesh.name {
                if is_valid_display_name(name) {
                    chosen_name = Some(name.clone());
                }
            }
            if chosen_name.is_none() {
                if let Some(name) = node_name {
                    if is_valid_display_name(name) {
                        chosen_name = Some(name.to_string());
                    }
                }
            }
        }
        let normal_mat = world_mat.normal_matrix_3x3();
        let c0 = [
            f64::from(world_mat.cols[0][0]),
            f64::from(world_mat.cols[0][1]),
            f64::from(world_mat.cols[0][2]),
        ];
        let c1 = [
            f64::from(world_mat.cols[1][0]),
            f64::from(world_mat.cols[1][1]),
            f64::from(world_mat.cols[1][2]),
        ];
        let c2 = [
            f64::from(world_mat.cols[2][0]),
            f64::from(world_mat.cols[2][1]),
            f64::from(world_mat.cols[2][2]),
        ];
        let cross_12 = [
            c1[1] * c2[2] - c1[2] * c2[1],
            c1[2] * c2[0] - c1[0] * c2[2],
            c1[0] * c2[1] - c1[1] * c2[0],
        ];
        let det_f64 = c0[0] * cross_12[0] + c0[1] * cross_12[1] + c0[2] * cross_12[2];
        let flip_winding = det_f64.is_finite() && det_f64 < 0.0;

        for prim in &gltf_mesh.primitives {
            let mode = prim.mode.unwrap_or(GLTF_MODE_TRIANGLES);
            if mode != GLTF_MODE_TRIANGLES
                && mode != GLTF_MODE_TRIANGLE_STRIP
                && mode != GLTF_MODE_TRIANGLE_FAN
            {
                continue;
            }

            let pos_acc_idx = prim.attributes.position.ok_or_else(|| {
                Scene3DError::ParseError(
                    "glTF mesh primitive missing POSITION attribute".to_string(),
                )
            })?;
            let raw_positions = read_gltf_vec3_accessor(doc, buffers, pos_acc_idx, "POSITION")?;
            let raw_normals = match prim.attributes.normal {
                Some(idx) => {
                    let norms = read_gltf_vec3_accessor(doc, buffers, idx, "NORMAL")?;
                    if norms.len() != raw_positions.len() {
                        return Err(Scene3DError::ParseError(format!(
                            "glTF NORMAL count ({}) does not match POSITION count ({})",
                            norms.len(),
                            raw_positions.len()
                        )));
                    }
                    Some(norms)
                }
                None => None,
            };
            let raw_tangents = match prim.attributes.tangent {
                Some(idx) => {
                    let tans = read_gltf_vec4_accessor(doc, buffers, idx, "TANGENT")?;
                    if tans.len() != raw_positions.len() {
                        return Err(Scene3DError::ParseError(format!(
                            "glTF TANGENT count ({}) does not match POSITION count ({})",
                            tans.len(),
                            raw_positions.len()
                        )));
                    }
                    has_any_explicit_tangent = true;
                    Some(tans)
                }
                None => None,
            };
            let raw_uvs = match prim.attributes.texcoord_0 {
                Some(idx) => {
                    let uvs = read_gltf_vec2_accessor(doc, buffers, idx, "TEXCOORD_0")?;
                    if uvs.len() != raw_positions.len() {
                        return Err(Scene3DError::ParseError(format!(
                            "glTF TEXCOORD_0 count ({}) does not match POSITION count ({})",
                            uvs.len(),
                            raw_positions.len()
                        )));
                    }
                    Some(uvs)
                }
                None => None,
            };
            let raw_colors = match prim.attributes.color_0 {
                Some(idx) => {
                    let cols = read_gltf_color_accessor(doc, buffers, idx)?;
                    if cols.len() != raw_positions.len() {
                        return Err(Scene3DError::ParseError(format!(
                            "glTF COLOR_0 count ({}) does not match POSITION count ({})",
                            cols.len(),
                            raw_positions.len()
                        )));
                    }
                    Some(cols)
                }
                None => None,
            };

            let raw_indices = match prim.indices {
                Some(idx) => read_gltf_indices_accessor(doc, buffers, idx)?,
                None => {
                    let count_u32 = checked_vertex_index_u32(raw_positions.len(), "glTF")?;
                    (0..count_u32).collect()
                }
            };
            let tri_indices = expand_gltf_primitive_indices(mode, &raw_indices)?;
            if tri_indices.is_empty() {
                continue;
            }
            if raw_colors.is_some() {
                has_any_vertex_colors = true;
            }

            let prim_mat_idx = match prim.material {
                Some(m) if m < out_materials.len() => Some(u32::try_from(m).map_err(|_| {
                    Scene3DError::ParseError("glTF material index exceeds u32::MAX".to_string())
                })?),
                Some(m) => {
                    return Err(Scene3DError::ParseError(format!(
                        "glTF primitive material index {m} out of bounds (materials={})",
                        out_materials.len()
                    )));
                }
                None => None,
            };

            let base_vertex = checked_vertex_index_u32(out_vertices.len(), "glTF")?;
            let base_index = out_indices.len();
            let local_vcount = raw_positions.len();
            for (v_i, &pos) in raw_positions.iter().enumerate() {
                let world_pos = world_mat.transform_point(pos);
                if !world_pos.is_finite() {
                    return Err(Scene3DError::ParseError(format!(
                        "glTF primitive vertex #{v_i} world position overflowed to non-finite values"
                    )));
                }
                let world_norm = match &raw_normals {
                    Some(norms) => {
                        let n = norms.get(v_i).copied().unwrap_or(Vec3::UNIT_Z);
                        transform_normal(&normal_mat, n)
                    }
                    None => Vec3::ZERO,
                };
                let uv = raw_uvs
                    .as_ref()
                    .and_then(|uvs| uvs.get(v_i).copied())
                    .unwrap_or(Vec2::ZERO);
                let color = raw_colors
                    .as_ref()
                    .and_then(|cols| cols.get(v_i).copied())
                    .unwrap_or(ColorRgba::WHITE);
                out_vertices.push(Vertex3D::with_color(world_pos, world_norm, uv, color));
                let world_tan = match &raw_tangents {
                    Some(tans) => {
                        let raw_t = tans[v_i];
                        let tx = world_mat.cols[0][0] * raw_t[0]
                            + world_mat.cols[1][0] * raw_t[1]
                            + world_mat.cols[2][0] * raw_t[2];
                        let ty = world_mat.cols[0][1] * raw_t[0]
                            + world_mat.cols[1][1] * raw_t[1]
                            + world_mat.cols[2][1] * raw_t[2];
                        let tz = world_mat.cols[0][2] * raw_t[0]
                            + world_mat.cols[1][2] * raw_t[1]
                            + world_mat.cols[2][2] * raw_t[2];
                        let dir = Vec3::new(tx, ty, tz).normalize_or(Vec3::UNIT_X);
                        let mut handedness = if raw_t[3] < 0.0 { -1.0_f32 } else { 1.0_f32 };
                        if flip_winding {
                            handedness = -handedness;
                        }
                        [
                            normalize_zero_f32(dir.x),
                            normalize_zero_f32(dir.y),
                            normalize_zero_f32(dir.z),
                            handedness,
                        ]
                    }
                    None => [1.0, 0.0, 0.0, 1.0],
                };
                out_tangents.push(world_tan);
            }

            let tri_count = tri_indices.len() / 3;
            for tri in tri_indices.as_chunks::<3>().0 {
                let mut abs_tri = [0_u32; 3];
                for (slot, &idx) in abs_tri.iter_mut().zip(tri.iter()) {
                    if (idx as usize) >= local_vcount {
                        return Err(Scene3DError::ParseError(format!(
                            "glTF primitive index {idx} out of bounds (vertices={local_vcount})"
                        )));
                    }
                    *slot = base_vertex.checked_add(idx).ok_or_else(|| {
                        Scene3DError::ParseError("glTF vertex index overflow".to_string())
                    })?;
                }
                if flip_winding {
                    out_indices.extend_from_slice(&[abs_tri[0], abs_tri[2], abs_tri[1]]);
                } else {
                    out_indices.extend_from_slice(&[abs_tri[0], abs_tri[1], abs_tri[2]]);
                }
            }
            out_triangle_materials.extend(std::iter::repeat_n(prim_mat_idx, tri_count));

            if raw_normals.is_none() {
                recompute_normals_for_range(
                    &mut out_vertices,
                    &out_indices[base_index..],
                    base_vertex as usize,
                );
            }
            if raw_tangents.is_none() && has_any_normal_map {
                compute_tangents_from_uv_range(
                    &out_vertices,
                    &out_indices[base_index..],
                    base_vertex as usize,
                    &mut out_tangents,
                );
            }
        }
    }

    if out_vertices.is_empty() || out_indices.is_empty() {
        return Err(Scene3DError::ParseError(
            "glTF file contains no renderable triangle primitives".to_string(),
        ));
    }

    let mut mesh = Mesh3D::new(
        chosen_name.unwrap_or_else(|| default_name.to_string()),
        out_vertices,
        out_indices,
    );
    if !out_materials.is_empty() && out_triangle_materials.iter().any(Option::is_some) {
        mesh.materials = out_materials;
        mesh.triangle_materials = out_triangle_materials;
        mesh.textures = out_textures;
        if has_any_normal_map {
            mesh.material_normal_maps = out_material_normal_maps;
        }
    }
    if has_any_normal_map || has_any_explicit_tangent {
        mesh.tangents = out_tangents;
    }
    mesh.has_vertex_colors = has_any_vertex_colors;
    mesh.validate()?;
    Ok(mesh)
}

fn resolve_gltf_uri_bytes<FB>(uri: &str, resolve_uri: &mut FB) -> Result<Vec<u8>, Scene3DError>
where
    FB: FnMut(&str) -> Result<Vec<u8>, Scene3DError>,
{
    let trimmed = uri.trim();
    if trimmed.is_empty() {
        return Err(Scene3DError::ParseError(
            "empty glTF resource URI".to_string(),
        ));
    }
    if trimmed
        .get(..5)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("data:"))
    {
        return decode_data_uri(trimmed);
    }
    if trimmed.contains("://") {
        return Err(Scene3DError::ParseError(format!(
            "unsupported remote glTF resource URI '{trimmed}'"
        )));
    }
    let decoded_path = percent_decode_uri_strict(trimmed)?;
    if !is_safe_relative_asset_path(&decoded_path) {
        return Err(Scene3DError::ParseError(format!(
            "unsafe glTF resource URI '{trimmed}'"
        )));
    }
    resolve_uri(&decoded_path)
}

fn decode_data_uri(uri: &str) -> Result<Vec<u8>, Scene3DError> {
    let trimmed = uri.trim();
    if !trimmed
        .get(..5)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("data:"))
    {
        return Err(Scene3DError::ParseError(
            "glTF embedded buffer URI must begin with 'data:'".to_string(),
        ));
    }
    let rest = trimmed
        .get(5..)
        .ok_or_else(|| Scene3DError::ParseError("malformed glTF data URI".to_string()))?;
    let (meta, payload) = rest.split_once(',').ok_or_else(|| {
        Scene3DError::ParseError("glTF data URI missing comma separator".to_string())
    })?;
    let is_base64 = meta
        .split(';')
        .any(|part| part.trim().eq_ignore_ascii_case("base64"));
    if is_base64 {
        decode_base64(payload)
    } else {
        Ok(percent_decode_bytes(payload))
    }
}

fn decode_base64(input: &str) -> Result<Vec<u8>, Scene3DError> {
    let mut out = Vec::with_capacity((input.len() / 4) * 3);
    let mut buf = [0_u8; 4];
    let mut count = 0_usize;
    let mut pad = 0_usize;
    let mut saw_padded_quantum = false;

    for byte in input.bytes() {
        if byte.is_ascii_whitespace() {
            continue;
        }
        if saw_padded_quantum {
            return Err(Scene3DError::ParseError(
                "unexpected trailing data after glTF base64 padding".to_string(),
            ));
        }
        if byte == b'=' {
            if count < 2 || pad >= 2 {
                return Err(Scene3DError::ParseError(
                    "invalid glTF base64 data URI padding".to_string(),
                ));
            }
            buf[count] = 0;
            count += 1;
            pad += 1;
        } else {
            if pad > 0 {
                return Err(Scene3DError::ParseError(
                    "invalid glTF base64 data URI padding".to_string(),
                ));
            }
            let val = match byte {
                b'A'..=b'Z' => byte - b'A',
                b'a'..=b'z' => byte - b'a' + 26,
                b'0'..=b'9' => byte - b'0' + 52,
                b'+' | b'-' => 62,
                b'/' | b'_' => 63,
                _ => {
                    return Err(Scene3DError::ParseError(format!(
                        "invalid base64 byte 0x{byte:02x} in glTF data URI"
                    )));
                }
            };
            buf[count] = val;
            count += 1;
        }
        if count == 4 {
            out.push((buf[0] << 2) | (buf[1] >> 4));
            if pad < 2 {
                out.push((buf[1] << 4) | (buf[2] >> 2));
            }
            if pad < 1 {
                out.push((buf[2] << 6) | buf[3]);
            }
            if pad > 0 {
                saw_padded_quantum = true;
            }
            count = 0;
            pad = 0;
        }
    }
    if count != 0 {
        return Err(Scene3DError::ParseError(
            "truncated base64 payload in glTF data URI".to_string(),
        ));
    }
    Ok(out)
}

fn percent_decode_uri_strict(uri: &str) -> Result<String, Scene3DError> {
    let bytes = percent_decode_bytes(uri);
    String::from_utf8(bytes).map_err(|_| {
        Scene3DError::ParseError(format!(
            "glTF resource URI '{uri}' is not valid UTF-8 after percent decoding"
        ))
    })
}

fn percent_decode_bytes(input: &str) -> Vec<u8> {
    let raw = input.as_bytes();
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'%' && i + 2 < raw.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(raw[i + 1]), hex_nibble(raw[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(raw[i]);
        i += 1;
    }
    out
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

const MAX_GLTF_NODE_DEPTH: usize = 128;
const MAX_GLTF_NODE_VISITS: usize = 65_536;
const MAX_GLTF_NODE_PLACEMENTS: usize = 65_536;

fn collect_gltf_node_placements<'a>(
    nodes: &'a [GltfNode],
    node_idx: usize,
    parent_mat: Mat4,
    depth: usize,
    visits: &mut usize,
    visited: &mut [bool],
    out: &mut Vec<(usize, Mat4, Option<&'a str>)>,
) -> Result<(), Scene3DError> {
    if depth > MAX_GLTF_NODE_DEPTH {
        return Err(Scene3DError::ParseError(format!(
            "glTF node hierarchy depth exceeds maximum ({MAX_GLTF_NODE_DEPTH})"
        )));
    }
    if *visits >= MAX_GLTF_NODE_VISITS {
        return Err(Scene3DError::ParseError(format!(
            "glTF node hierarchy traversal exceeds maximum visits ({MAX_GLTF_NODE_VISITS})"
        )));
    }
    *visits += 1;
    if node_idx >= nodes.len() {
        return Err(Scene3DError::ParseError(format!(
            "glTF scene references invalid node index {node_idx}"
        )));
    }
    if visited[node_idx] {
        return Err(Scene3DError::ParseError(format!(
            "glTF node hierarchy contains a cycle at node {node_idx}"
        )));
    }
    visited[node_idx] = true;

    let node = &nodes[node_idx];
    let local = gltf_node_matrix(node, node_idx)?;
    let world = parent_mat.mul_mat4(local);
    if world.cols.iter().flatten().any(|v| !v.is_finite()) {
        return Err(Scene3DError::ParseError(format!(
            "glTF node {node_idx} world transform overflowed to non-finite values"
        )));
    }
    if let Some(mesh_idx) = node.mesh {
        if out.len() >= MAX_GLTF_NODE_PLACEMENTS {
            return Err(Scene3DError::ParseError(format!(
                "glTF node hierarchy expands beyond maximum placements ({MAX_GLTF_NODE_PLACEMENTS})"
            )));
        }
        out.push((mesh_idx, world, node.name.as_deref()));
    }
    for &child_idx in &node.children {
        collect_gltf_node_placements(nodes, child_idx, world, depth + 1, visits, visited, out)?;
    }

    visited[node_idx] = false;
    Ok(())
}

fn gltf_node_matrix(node: &GltfNode, node_idx: usize) -> Result<Mat4, Scene3DError> {
    if let Some(m) = node.matrix {
        if m.iter().any(|v| !v.is_finite()) {
            return Err(Scene3DError::ParseError(format!(
                "glTF node {node_idx} matrix contains non-finite values"
            )));
        }
        return Ok(Mat4::from_cols_slice(&m));
    }
    let t = match node.translation {
        Some(v) => {
            if v.iter().any(|c| !c.is_finite()) {
                return Err(Scene3DError::ParseError(format!(
                    "glTF node {node_idx} translation contains non-finite values"
                )));
            }
            Mat4::from_translation(Vec3::new(v[0], v[1], v[2]))
        }
        None => Mat4::IDENTITY,
    };
    let r = match node.rotation {
        Some(q) => {
            if q.iter().any(|c| !c.is_finite()) {
                return Err(Scene3DError::ParseError(format!(
                    "glTF node {node_idx} rotation quaternion contains non-finite values"
                )));
            }
            Mat4::from_quaternion(q)
        }
        None => Mat4::IDENTITY,
    };
    let s = match node.scale {
        Some(v) => {
            if v.iter().any(|c| !c.is_finite()) {
                return Err(Scene3DError::ParseError(format!(
                    "glTF node {node_idx} scale contains non-finite values"
                )));
            }
            Mat4::from_scale(Vec3::new(v[0], v[1], v[2]))
        }
        None => Mat4::IDENTITY,
    };
    let out = t.mul_mat4(r).mul_mat4(s);
    if out.cols.iter().flatten().any(|v| !v.is_finite()) {
        return Err(Scene3DError::ParseError(format!(
            "glTF node {node_idx} TRS transform overflowed to non-finite values"
        )));
    }
    Ok(out)
}

fn resolve_accessor_slice<'a>(
    doc: &'a GltfDocument,
    buffers: &'a [&'a [u8]],
    accessor_idx: usize,
    expected_type: &str,
    expected_component_size: usize,
    components_per_elem: usize,
) -> Result<(&'a GltfAccessor, &'a [u8], usize), Scene3DError> {
    let acc = doc.accessors.get(accessor_idx).ok_or_else(|| {
        Scene3DError::ParseError(format!("glTF accessor index {accessor_idx} out of bounds"))
    })?;
    if acc.accessor_type != expected_type {
        return Err(Scene3DError::ParseError(format!(
            "glTF accessor {accessor_idx} has type '{}', expected '{expected_type}'",
            acc.accessor_type
        )));
    }
    let view_idx = acc.buffer_view.ok_or_else(|| {
        Scene3DError::ParseError(format!(
            "glTF accessor {accessor_idx} is missing bufferView"
        ))
    })?;
    let view = doc.buffer_views.get(view_idx).ok_or_else(|| {
        Scene3DError::ParseError(format!("glTF bufferView index {view_idx} out of bounds"))
    })?;
    let bin = buffers.get(view.buffer).copied().ok_or_else(|| {
        Scene3DError::ParseError(format!(
            "glTF bufferView {view_idx} references out-of-bounds buffer {}",
            view.buffer
        ))
    })?;

    let elem_size = expected_component_size * components_per_elem;
    let stride = view.byte_stride.unwrap_or(elem_size);
    if stride < elem_size {
        return Err(Scene3DError::ParseError(format!(
            "glTF bufferView {view_idx} byteStride ({stride}) < element size ({elem_size})"
        )));
    }

    let view_end = view
        .byte_offset
        .checked_add(view.byte_length)
        .ok_or_else(|| Scene3DError::ParseError("glTF bufferView overflow".to_string()))?;
    if view_end > bin.len() {
        return Err(Scene3DError::ParseError(format!(
            "glTF bufferView {view_idx} exceeds buffer {} length ({view_end} > {})",
            view.buffer,
            bin.len()
        )));
    }

    let start = view
        .byte_offset
        .checked_add(acc.byte_offset)
        .ok_or_else(|| Scene3DError::ParseError("glTF accessor offset overflow".to_string()))?;
    let required_bytes = if acc.count == 0 {
        0
    } else {
        (acc.count - 1)
            .checked_mul(stride)
            .and_then(|v| v.checked_add(elem_size))
            .ok_or_else(|| Scene3DError::ParseError("glTF accessor size overflow".to_string()))?
    };
    let end = start
        .checked_add(required_bytes)
        .ok_or_else(|| Scene3DError::ParseError("glTF accessor end overflow".to_string()))?;
    if end > view_end {
        return Err(Scene3DError::ParseError(format!(
            "glTF accessor {accessor_idx} exceeds bufferView bounds ({end} > {view_end})"
        )));
    }

    Ok((acc, &bin[start..end], stride))
}

fn read_gltf_vec3_accessor(
    doc: &GltfDocument,
    buffers: &[&[u8]],
    accessor_idx: usize,
    label: &str,
) -> Result<Vec<Vec3>, Scene3DError> {
    let acc = doc.accessors.get(accessor_idx).ok_or_else(|| {
        Scene3DError::ParseError(format!(
            "glTF {label} accessor index {accessor_idx} out of bounds"
        ))
    })?;
    if acc.component_type != GLTF_COMPONENT_FLOAT {
        return Err(Scene3DError::ParseError(format!(
            "glTF {label} accessor {accessor_idx} must use FLOAT (5126), got {}",
            acc.component_type
        )));
    }
    let (acc, data, stride) = resolve_accessor_slice(doc, buffers, accessor_idx, "VEC3", 4, 3)?;
    let mut out = Vec::with_capacity(acc.count);
    for i in 0..acc.count {
        let base = i * stride;
        let x = read_f32_le(data, base)?;
        let y = read_f32_le(data, base + 4)?;
        let z = read_f32_le(data, base + 8)?;
        if !x.is_finite() || !y.is_finite() || !z.is_finite() {
            return Err(Scene3DError::ParseError(format!(
                "glTF {label} accessor {accessor_idx} element {i} is non-finite"
            )));
        }
        out.push(Vec3::new(x, y, z));
    }
    Ok(out)
}

fn read_gltf_vec4_accessor(
    doc: &GltfDocument,
    buffers: &[&[u8]],
    accessor_idx: usize,
    label: &str,
) -> Result<Vec<[f32; 4]>, Scene3DError> {
    let acc = doc.accessors.get(accessor_idx).ok_or_else(|| {
        Scene3DError::ParseError(format!(
            "glTF {label} accessor index {accessor_idx} out of bounds"
        ))
    })?;
    if acc.component_type != GLTF_COMPONENT_FLOAT {
        return Err(Scene3DError::ParseError(format!(
            "glTF {label} accessor {accessor_idx} must use FLOAT (5126), got {}",
            acc.component_type
        )));
    }
    let (acc, data, stride) = resolve_accessor_slice(doc, buffers, accessor_idx, "VEC4", 4, 4)?;
    let mut out = Vec::with_capacity(acc.count);
    for i in 0..acc.count {
        let base = i * stride;
        let x = read_f32_le(data, base)?;
        let y = read_f32_le(data, base + 4)?;
        let z = read_f32_le(data, base + 8)?;
        let w = read_f32_le(data, base + 12)?;
        if !x.is_finite() || !y.is_finite() || !z.is_finite() || !w.is_finite() {
            return Err(Scene3DError::ParseError(format!(
                "glTF {label} accessor {accessor_idx} element {i} is non-finite"
            )));
        }
        out.push([x, y, z, w]);
    }
    Ok(out)
}

fn read_gltf_vec2_accessor(
    doc: &GltfDocument,
    buffers: &[&[u8]],
    accessor_idx: usize,
    label: &str,
) -> Result<Vec<Vec2>, Scene3DError> {
    let acc = doc.accessors.get(accessor_idx).ok_or_else(|| {
        Scene3DError::ParseError(format!(
            "glTF {label} accessor index {accessor_idx} out of bounds"
        ))
    })?;
    if acc.component_type != GLTF_COMPONENT_FLOAT {
        return Err(Scene3DError::ParseError(format!(
            "glTF {label} accessor {accessor_idx} must use FLOAT (5126), got {}",
            acc.component_type
        )));
    }
    let (acc, data, stride) = resolve_accessor_slice(doc, buffers, accessor_idx, "VEC2", 4, 2)?;
    let mut out = Vec::with_capacity(acc.count);
    for i in 0..acc.count {
        let base = i * stride;
        let u = read_f32_le(data, base)?;
        let v = read_f32_le(data, base + 4)?;
        if !u.is_finite() || !v.is_finite() {
            return Err(Scene3DError::ParseError(format!(
                "glTF {label} accessor {accessor_idx} element {i} is non-finite"
            )));
        }
        out.push(Vec2::new(u, v));
    }
    Ok(out)
}

fn read_gltf_color_accessor(
    doc: &GltfDocument,
    buffers: &[&[u8]],
    accessor_idx: usize,
) -> Result<Vec<ColorRgba>, Scene3DError> {
    let acc = doc.accessors.get(accessor_idx).ok_or_else(|| {
        Scene3DError::ParseError(format!(
            "glTF COLOR_0 accessor index {accessor_idx} out of bounds"
        ))
    })?;
    let (expected_type, comps) = match acc.accessor_type.as_str() {
        "VEC3" => ("VEC3", 3_usize),
        "VEC4" => ("VEC4", 4_usize),
        other => {
            return Err(Scene3DError::ParseError(format!(
                "glTF COLOR_0 accessor {accessor_idx} has unsupported type '{other}'"
            )));
        }
    };
    let comp_size = match acc.component_type {
        GLTF_COMPONENT_UNSIGNED_BYTE => 1,
        GLTF_COMPONENT_UNSIGNED_SHORT => 2,
        GLTF_COMPONENT_FLOAT => 4,
        other => {
            return Err(Scene3DError::ParseError(format!(
                "glTF COLOR_0 accessor {accessor_idx} has unsupported componentType {other}"
            )));
        }
    };
    let (acc, data, stride) =
        resolve_accessor_slice(doc, buffers, accessor_idx, expected_type, comp_size, comps)?;
    let mut out = Vec::with_capacity(acc.count);
    for i in 0..acc.count {
        let base = i * stride;
        let read_ch = |c: usize| -> Result<f32, Scene3DError> {
            let off = base + c * comp_size;
            let raw = match acc.component_type {
                GLTF_COMPONENT_UNSIGNED_BYTE => f32::from(data[off]) / 255.0,
                GLTF_COMPONENT_UNSIGNED_SHORT => {
                    f32::from(u16::from_le_bytes([data[off], data[off + 1]])) / 65_535.0
                }
                GLTF_COMPONENT_FLOAT => read_f32_le(data, off)?,
                _ => unreachable!(),
            };
            if !raw.is_finite() {
                return Err(Scene3DError::ParseError(format!(
                    "glTF COLOR_0 accessor {accessor_idx} element {i} channel {c} is non-finite"
                )));
            }
            Ok(raw.clamp(0.0, 1.0))
        };
        let r_lin = read_ch(0)?;
        let g_lin = read_ch(1)?;
        let b_lin = read_ch(2)?;
        let a = if comps == 4 { read_ch(3)? } else { 1.0 };
        out.push(ColorRgba::new(
            normalize_zero_f32(linear_to_srgb(r_lin)),
            normalize_zero_f32(linear_to_srgb(g_lin)),
            normalize_zero_f32(linear_to_srgb(b_lin)),
            normalize_zero_f32(a),
        ));
    }
    Ok(out)
}

fn read_gltf_indices_accessor(
    doc: &GltfDocument,
    buffers: &[&[u8]],
    accessor_idx: usize,
) -> Result<Vec<u32>, Scene3DError> {
    let acc = doc.accessors.get(accessor_idx).ok_or_else(|| {
        Scene3DError::ParseError(format!(
            "glTF indices accessor index {accessor_idx} out of bounds"
        ))
    })?;
    let comp_size = match acc.component_type {
        GLTF_COMPONENT_UNSIGNED_BYTE => 1,
        GLTF_COMPONENT_UNSIGNED_SHORT => 2,
        GLTF_COMPONENT_UNSIGNED_INT => 4,
        other => {
            return Err(Scene3DError::ParseError(format!(
                "glTF indices accessor {accessor_idx} has unsupported componentType {other}"
            )));
        }
    };
    let (acc, data, stride) =
        resolve_accessor_slice(doc, buffers, accessor_idx, "SCALAR", comp_size, 1)?;
    let mut out = Vec::with_capacity(acc.count);
    for i in 0..acc.count {
        let base = i * stride;
        let value = match acc.component_type {
            GLTF_COMPONENT_UNSIGNED_BYTE => u32::from(data[base]),
            GLTF_COMPONENT_UNSIGNED_SHORT => {
                u32::from(u16::from_le_bytes([data[base], data[base + 1]]))
            }
            GLTF_COMPONENT_UNSIGNED_INT => read_u32_le(data, base)?,
            _ => unreachable!(),
        };
        out.push(value);
    }
    Ok(out)
}

fn expand_gltf_primitive_indices(mode: u32, raw: &[u32]) -> Result<Vec<u32>, Scene3DError> {
    if raw.len() < 3 {
        return Err(Scene3DError::ParseError(
            "glTF triangle primitive has fewer than 3 indices".to_string(),
        ));
    }
    match mode {
        GLTF_MODE_TRIANGLES => {
            if !raw.len().is_multiple_of(3) {
                return Err(Scene3DError::ParseError(format!(
                    "glTF TRIANGLES primitive index count ({}) must be a multiple of 3",
                    raw.len()
                )));
            }
            Ok(raw.to_vec())
        }
        GLTF_MODE_TRIANGLE_STRIP => {
            let cap = (raw.len() - 2).checked_mul(3).ok_or_else(|| {
                Scene3DError::ParseError("glTF TRIANGLE_STRIP index expansion overflow".to_string())
            })?;
            let mut out = Vec::with_capacity(cap);
            for i in 0..(raw.len() - 2) {
                if i % 2 == 0 {
                    out.extend_from_slice(&[raw[i], raw[i + 1], raw[i + 2]]);
                } else {
                    out.extend_from_slice(&[raw[i + 1], raw[i], raw[i + 2]]);
                }
            }
            Ok(out)
        }
        GLTF_MODE_TRIANGLE_FAN => {
            let cap = (raw.len() - 2).checked_mul(3).ok_or_else(|| {
                Scene3DError::ParseError("glTF TRIANGLE_FAN index expansion overflow".to_string())
            })?;
            let mut out = Vec::with_capacity(cap);
            for i in 1..(raw.len() - 1) {
                out.extend_from_slice(&[raw[0], raw[i], raw[i + 1]]);
            }
            Ok(out)
        }
        _ => Ok(Vec::new()),
    }
}

fn recompute_normals_for_range(vertices: &mut [Vertex3D], indices: &[u32], start_vertex: usize) {
    if start_vertex > vertices.len() {
        return;
    }
    let mut accum = vec![Vec3::ZERO; vertices.len() - start_vertex];
    let mut use_counts = vec![0_u32; vertices.len() - start_vertex];
    for tri in indices.as_chunks::<3>().0 {
        let (i0, i1, i2) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
        if i0 < start_vertex || i1 < start_vertex || i2 < start_vertex {
            continue;
        }
        let p0 = vertices[i0].position;
        let p1 = vertices[i1].position;
        let p2 = vertices[i2].position;
        let face_unit = face_normal_f64(p0, p1, p2, Vec3::UNIT_Z);
        let a0 = corner_interior_angle(p0, p1, p2);
        let a1 = corner_interior_angle(p1, p2, p0);
        let a2 = corner_interior_angle(p2, p0, p1);
        accum[i0 - start_vertex] = accum[i0 - start_vertex] + face_unit * a0;
        accum[i1 - start_vertex] = accum[i1 - start_vertex] + face_unit * a1;
        accum[i2 - start_vertex] = accum[i2 - start_vertex] + face_unit * a2;
        use_counts[i0 - start_vertex] += 1;
        use_counts[i1 - start_vertex] += 1;
        use_counts[i2 - start_vertex] += 1;
    }
    let has_shared_vertices = use_counts.iter().any(|&c| c > 1);
    for (offset, n) in accum.into_iter().enumerate() {
        vertices[start_vertex + offset].normal = n.normalize_or(Vec3::UNIT_Z);
    }
    if !has_shared_vertices {
        compute_crease_smooth_normals(
            vertices,
            indices,
            None,
            STL_WELD_EPSILON,
            STL_CREASE_ANGLE_DEG,
        );
    }
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Result<u32, Scene3DError> {
    let end = offset.checked_add(4).ok_or_else(|| {
        Scene3DError::ParseError(format!(
            "offset overflow reading u32 from 3D binary buffer at offset {offset}"
        ))
    })?;
    let slice: [u8; 4] = bytes
        .get(offset..end)
        .and_then(|s| s.try_into().ok())
        .ok_or_else(|| {
            Scene3DError::ParseError(format!(
                "unexpected end of 3D binary buffer reading u32 at offset {offset}"
            ))
        })?;
    Ok(u32::from_le_bytes(slice))
}

fn read_f32_le(bytes: &[u8], offset: usize) -> Result<f32, Scene3DError> {
    let end = offset.checked_add(4).ok_or_else(|| {
        Scene3DError::ParseError(format!(
            "offset overflow reading f32 from 3D binary buffer at offset {offset}"
        ))
    })?;
    let slice: [u8; 4] = bytes
        .get(offset..end)
        .and_then(|s| s.try_into().ok())
        .ok_or_else(|| {
            Scene3DError::ParseError(format!(
                "unexpected end of 3D binary buffer reading f32 at offset {offset}"
            ))
        })?;
    Ok(f32::from_le_bytes(slice))
}
