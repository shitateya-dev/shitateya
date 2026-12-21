use serde::Deserialize;

use crate::features::scene3d::domain::math::{transform_normal, Mat4, Vec2, Vec3};
use crate::features::scene3d::domain::mesh::{Mesh3D, Vertex3D};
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

/// Parses a UTF-8 Wavefront `.obj` byte slice into a validated `Mesh3D`.
pub fn parse_obj_bytes(bytes: &[u8], default_name: &str) -> Result<Mesh3D, Scene3DError> {
    let source = std::str::from_utf8(bytes)
        .map_err(|err| Scene3DError::ParseError(format!("OBJ file is not valid UTF-8: {err}")))?;
    parse_obj_str(source, default_name)
}

/// Parses a Wavefront `.obj` text document into a validated `Mesh3D`.
///
/// Supports `v`, `vt`, `vn`, `f` (`v`, `v/vt`, `v//vn`, `v/vt/vn`), positive and
/// negative relative indices, and fan triangulation of quads / convex n-gons.
pub fn parse_obj_str(source: &str, default_name: &str) -> Result<Mesh3D, Scene3DError> {
    let mut positions: Vec<Vec3> = Vec::new();
    let mut texcoords: Vec<Vec2> = Vec::new();
    let mut normals: Vec<Vec3> = Vec::new();

    let mut vertices: Vec<Vertex3D> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    let mut mesh_name = default_name.to_string();

    for (line_idx, raw_line) in source.lines().enumerate() {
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
                if !label.is_empty() && mesh_name == default_name {
                    mesh_name = label.join(" ");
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
                    let face_normal = (c1.0 - c0.0).cross(c2.0 - c0.0).normalize_or(Vec3::UNIT_Z);

                    let base = vertices.len() as u32;
                    for (pos, norm_opt, uv) in [c0, c1, c2] {
                        vertices.push(Vertex3D::new(pos, norm_opt.unwrap_or(face_normal), uv));
                    }
                    indices.extend_from_slice(&[base, base + 1, base + 2]);
                }
            }
            _ => {
                // Ignore unsupported non-geometry directives (mtllib, usemtl, s, l, etc.)
            }
        }
    }

    if vertices.is_empty() || indices.is_empty() {
        return Err(Scene3DError::ParseError(
            "OBJ file contains no renderable triangle faces".to_string(),
        ));
    }

    let mesh = Mesh3D::new(mesh_name, vertices, indices);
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

#[derive(Debug, Deserialize)]
struct GltfDocument {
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
}

#[derive(Debug, Deserialize)]
struct GltfScene {
    #[serde(default)]
    nodes: Vec<usize>,
}

#[derive(Debug, Deserialize)]
struct GltfNode {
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
}

#[derive(Debug, Deserialize)]
struct GltfAttributes {
    #[serde(rename = "POSITION")]
    position: Option<usize>,
    #[serde(rename = "NORMAL")]
    normal: Option<usize>,
    #[serde(rename = "TEXCOORD_0")]
    texcoord_0: Option<usize>,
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
    #[serde(default, rename = "byteOffset")]
    byte_offset: usize,
    #[serde(rename = "byteLength")]
    byte_length: usize,
    #[serde(rename = "byteStride")]
    byte_stride: Option<usize>,
}

/// Parses a glTF 2.0 binary (`.glb`) payload into a validated `Mesh3D`.
///
/// Validates header magic/version/length, JSON and BIN chunks, accessor/bufferView
/// bounds, node transforms, triangle primitives, and index ranges.
pub fn parse_glb_bytes(bytes: &[u8], default_name: &str) -> Result<Mesh3D, Scene3DError> {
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
    let json_str = std::str::from_utf8(json_bytes)
        .map_err(|err| Scene3DError::ParseError(format!("GLB JSON chunk is invalid UTF-8: {err}")))?
        .trim_end_matches('\0');
    let doc: GltfDocument = serde_json::from_str(json_str)
        .map_err(|err| Scene3DError::ParseError(format!("GLB JSON parse failed: {err}")))?;
    let bin = bin_chunk.ok_or_else(|| {
        Scene3DError::ParseError("GLB file is missing BIN geometry chunk".to_string())
    })?;

    if doc.meshes.is_empty() {
        return Err(Scene3DError::ParseError(
            "GLB document contains no meshes".to_string(),
        ));
    }

    // Collect (mesh_index, world_matrix) placements from active scene graph or direct meshes.
    let mut placements: Vec<(usize, Mat4)> = Vec::new();
    if !doc.nodes.is_empty() {
        let root_nodes: Vec<usize> = if let Some(scene) = doc.scene.and_then(|i| doc.scenes.get(i))
        {
            scene.nodes.clone()
        } else if let Some(first_scene) = doc.scenes.first() {
            first_scene.nodes.clone()
        } else {
            (0..doc.nodes.len()).collect()
        };
        let mut visited = vec![false; doc.nodes.len()];
        for root_idx in root_nodes {
            collect_gltf_node_placements(
                &doc.nodes,
                root_idx,
                Mat4::IDENTITY,
                &mut visited,
                &mut placements,
            )?;
        }
    }
    if placements.is_empty() {
        for mesh_idx in 0..doc.meshes.len() {
            placements.push((mesh_idx, Mat4::IDENTITY));
        }
    }

    let mut out_vertices = Vec::new();
    let mut out_indices = Vec::new();
    let mut chosen_name: Option<String> = None;

    for (mesh_idx, world_mat) in placements {
        let gltf_mesh = doc.meshes.get(mesh_idx).ok_or_else(|| {
            Scene3DError::ParseError(format!("GLB node references invalid mesh index {mesh_idx}"))
        })?;
        if chosen_name.is_none() {
            if let Some(ref name) = gltf_mesh.name {
                if !name.trim().is_empty() {
                    chosen_name = Some(name.clone());
                }
            }
        }
        let normal_mat = world_mat.normal_matrix_3x3();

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
                    "GLB mesh primitive missing POSITION attribute".to_string(),
                )
            })?;
            let raw_positions = read_gltf_vec3_accessor(&doc, bin, pos_acc_idx, "POSITION")?;
            let raw_normals = match prim.attributes.normal {
                Some(idx) => Some(read_gltf_vec3_accessor(&doc, bin, idx, "NORMAL")?),
                None => None,
            };
            let raw_uvs = match prim.attributes.texcoord_0 {
                Some(idx) => Some(read_gltf_vec2_accessor(&doc, bin, idx, "TEXCOORD_0")?),
                None => None,
            };

            let raw_indices = match prim.indices {
                Some(idx) => read_gltf_indices_accessor(&doc, bin, idx)?,
                None => (0..raw_positions.len() as u32).collect(),
            };
            let tri_indices = expand_gltf_primitive_indices(mode, &raw_indices)?;
            if tri_indices.is_empty() {
                continue;
            }

            let base_vertex = out_vertices.len() as u32;
            let local_vcount = raw_positions.len();
            for (v_i, &pos) in raw_positions.iter().enumerate() {
                let world_pos = world_mat.transform_point(pos);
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
                out_vertices.push(Vertex3D::new(world_pos, world_norm, uv));
            }

            for idx in tri_indices {
                if (idx as usize) >= local_vcount {
                    return Err(Scene3DError::ParseError(format!(
                        "GLB primitive index {idx} out of bounds (vertices={local_vcount})"
                    )));
                }
                out_indices.push(base_vertex + idx);
            }

            if raw_normals.is_none() {
                recompute_normals_for_range(&mut out_vertices, &out_indices, base_vertex as usize);
            }
        }
    }

    if out_vertices.is_empty() || out_indices.is_empty() {
        return Err(Scene3DError::ParseError(
            "GLB file contains no renderable triangle primitives".to_string(),
        ));
    }

    let mesh = Mesh3D::new(
        chosen_name.unwrap_or_else(|| default_name.to_string()),
        out_vertices,
        out_indices,
    );
    mesh.validate()?;
    Ok(mesh)
}

fn collect_gltf_node_placements(
    nodes: &[GltfNode],
    node_idx: usize,
    parent_mat: Mat4,
    visited: &mut [bool],
    out: &mut Vec<(usize, Mat4)>,
) -> Result<(), Scene3DError> {
    if node_idx >= nodes.len() {
        return Err(Scene3DError::ParseError(format!(
            "GLB scene references invalid node index {node_idx}"
        )));
    }
    if visited[node_idx] {
        return Err(Scene3DError::ParseError(format!(
            "GLB node hierarchy contains a cycle at node {node_idx}"
        )));
    }
    visited[node_idx] = true;

    let node = &nodes[node_idx];
    let local = gltf_node_matrix(node);
    let world = parent_mat.mul_mat4(local);
    if let Some(mesh_idx) = node.mesh {
        out.push((mesh_idx, world));
    }
    for &child_idx in &node.children {
        collect_gltf_node_placements(nodes, child_idx, world, visited, out)?;
    }

    visited[node_idx] = false;
    Ok(())
}

fn gltf_node_matrix(node: &GltfNode) -> Mat4 {
    if let Some(m) = node.matrix {
        return Mat4::from_cols_slice(&m);
    }
    let t = node
        .translation
        .map(|v| Mat4::from_translation(Vec3::new(v[0], v[1], v[2])))
        .unwrap_or(Mat4::IDENTITY);
    let r = node
        .rotation
        .map(Mat4::from_quaternion)
        .unwrap_or(Mat4::IDENTITY);
    let s = node
        .scale
        .map(|v| Mat4::from_scale(Vec3::new(v[0], v[1], v[2])))
        .unwrap_or(Mat4::IDENTITY);
    t.mul_mat4(r).mul_mat4(s)
}

fn resolve_accessor_slice<'a>(
    doc: &'a GltfDocument,
    bin: &'a [u8],
    accessor_idx: usize,
    expected_type: &str,
    expected_component_size: usize,
    components_per_elem: usize,
) -> Result<(&'a GltfAccessor, &'a [u8], usize), Scene3DError> {
    let acc = doc.accessors.get(accessor_idx).ok_or_else(|| {
        Scene3DError::ParseError(format!("GLB accessor index {accessor_idx} out of bounds"))
    })?;
    if acc.accessor_type != expected_type {
        return Err(Scene3DError::ParseError(format!(
            "GLB accessor {accessor_idx} has type '{}', expected '{expected_type}'",
            acc.accessor_type
        )));
    }
    let view_idx = acc.buffer_view.ok_or_else(|| {
        Scene3DError::ParseError(format!("GLB accessor {accessor_idx} is missing bufferView"))
    })?;
    let view = doc.buffer_views.get(view_idx).ok_or_else(|| {
        Scene3DError::ParseError(format!("GLB bufferView index {view_idx} out of bounds"))
    })?;

    let elem_size = expected_component_size * components_per_elem;
    let stride = view.byte_stride.unwrap_or(elem_size);
    if stride < elem_size {
        return Err(Scene3DError::ParseError(format!(
            "GLB bufferView {view_idx} byteStride ({stride}) < element size ({elem_size})"
        )));
    }

    let view_end = view
        .byte_offset
        .checked_add(view.byte_length)
        .ok_or_else(|| Scene3DError::ParseError("GLB bufferView overflow".to_string()))?;
    if view_end > bin.len() {
        return Err(Scene3DError::ParseError(format!(
            "GLB bufferView {view_idx} exceeds BIN chunk ({view_end} > {})",
            bin.len()
        )));
    }

    let start = view
        .byte_offset
        .checked_add(acc.byte_offset)
        .ok_or_else(|| Scene3DError::ParseError("GLB accessor offset overflow".to_string()))?;
    let required_bytes = if acc.count == 0 {
        0
    } else {
        (acc.count - 1)
            .checked_mul(stride)
            .and_then(|v| v.checked_add(elem_size))
            .ok_or_else(|| Scene3DError::ParseError("GLB accessor size overflow".to_string()))?
    };
    let end = start
        .checked_add(required_bytes)
        .ok_or_else(|| Scene3DError::ParseError("GLB accessor end overflow".to_string()))?;
    if end > view_end {
        return Err(Scene3DError::ParseError(format!(
            "GLB accessor {accessor_idx} exceeds bufferView bounds ({end} > {view_end})"
        )));
    }

    Ok((acc, &bin[start..end], stride))
}

fn read_gltf_vec3_accessor(
    doc: &GltfDocument,
    bin: &[u8],
    accessor_idx: usize,
    label: &str,
) -> Result<Vec<Vec3>, Scene3DError> {
    let acc = doc.accessors.get(accessor_idx).ok_or_else(|| {
        Scene3DError::ParseError(format!(
            "GLB {label} accessor index {accessor_idx} out of bounds"
        ))
    })?;
    if acc.component_type != GLTF_COMPONENT_FLOAT {
        return Err(Scene3DError::ParseError(format!(
            "GLB {label} accessor {accessor_idx} must use FLOAT (5126), got {}",
            acc.component_type
        )));
    }
    let (acc, data, stride) = resolve_accessor_slice(doc, bin, accessor_idx, "VEC3", 4, 3)?;
    let mut out = Vec::with_capacity(acc.count);
    for i in 0..acc.count {
        let base = i * stride;
        let x = read_f32_le(data, base)?;
        let y = read_f32_le(data, base + 4)?;
        let z = read_f32_le(data, base + 8)?;
        if !x.is_finite() || !y.is_finite() || !z.is_finite() {
            return Err(Scene3DError::ParseError(format!(
                "GLB {label} accessor {accessor_idx} element {i} is non-finite"
            )));
        }
        out.push(Vec3::new(x, y, z));
    }
    Ok(out)
}

fn read_gltf_vec2_accessor(
    doc: &GltfDocument,
    bin: &[u8],
    accessor_idx: usize,
    label: &str,
) -> Result<Vec<Vec2>, Scene3DError> {
    let acc = doc.accessors.get(accessor_idx).ok_or_else(|| {
        Scene3DError::ParseError(format!(
            "GLB {label} accessor index {accessor_idx} out of bounds"
        ))
    })?;
    if acc.component_type != GLTF_COMPONENT_FLOAT {
        return Err(Scene3DError::ParseError(format!(
            "GLB {label} accessor {accessor_idx} must use FLOAT (5126), got {}",
            acc.component_type
        )));
    }
    let (acc, data, stride) = resolve_accessor_slice(doc, bin, accessor_idx, "VEC2", 4, 2)?;
    let mut out = Vec::with_capacity(acc.count);
    for i in 0..acc.count {
        let base = i * stride;
        let u = read_f32_le(data, base)?;
        let v = read_f32_le(data, base + 4)?;
        out.push(Vec2::new(
            if u.is_finite() { u } else { 0.0 },
            if v.is_finite() { v } else { 0.0 },
        ));
    }
    Ok(out)
}

fn read_gltf_indices_accessor(
    doc: &GltfDocument,
    bin: &[u8],
    accessor_idx: usize,
) -> Result<Vec<u32>, Scene3DError> {
    let acc = doc.accessors.get(accessor_idx).ok_or_else(|| {
        Scene3DError::ParseError(format!(
            "GLB indices accessor index {accessor_idx} out of bounds"
        ))
    })?;
    let comp_size = match acc.component_type {
        GLTF_COMPONENT_UNSIGNED_BYTE => 1,
        GLTF_COMPONENT_UNSIGNED_SHORT => 2,
        GLTF_COMPONENT_UNSIGNED_INT => 4,
        other => {
            return Err(Scene3DError::ParseError(format!(
                "GLB indices accessor {accessor_idx} has unsupported componentType {other}"
            )));
        }
    };
    let (acc, data, stride) =
        resolve_accessor_slice(doc, bin, accessor_idx, "SCALAR", comp_size, 1)?;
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
            "GLB triangle primitive has fewer than 3 indices".to_string(),
        ));
    }
    match mode {
        GLTF_MODE_TRIANGLES => {
            let tri_count = raw.len() / 3;
            Ok(raw[..tri_count * 3].to_vec())
        }
        GLTF_MODE_TRIANGLE_STRIP => {
            let mut out = Vec::with_capacity((raw.len() - 2) * 3);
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
            let mut out = Vec::with_capacity((raw.len() - 2) * 3);
            for i in 1..(raw.len() - 1) {
                out.extend_from_slice(&[raw[0], raw[i], raw[i + 1]]);
            }
            Ok(out)
        }
        _ => Ok(Vec::new()),
    }
}

fn recompute_normals_for_range(vertices: &mut [Vertex3D], indices: &[u32], start_vertex: usize) {
    let mut accum = vec![Vec3::ZERO; vertices.len() - start_vertex];
    for tri in indices.as_chunks::<3>().0 {
        let (i0, i1, i2) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
        if i0 < start_vertex || i1 < start_vertex || i2 < start_vertex {
            continue;
        }
        let p0 = vertices[i0].position;
        let p1 = vertices[i1].position;
        let p2 = vertices[i2].position;
        let face_n = (p1 - p0).cross(p2 - p0);
        accum[i0 - start_vertex] = accum[i0 - start_vertex] + face_n;
        accum[i1 - start_vertex] = accum[i1 - start_vertex] + face_n;
        accum[i2 - start_vertex] = accum[i2 - start_vertex] + face_n;
    }
    for (offset, n) in accum.into_iter().enumerate() {
        vertices[start_vertex + offset].normal = n.normalize_or(Vec3::UNIT_Z);
    }
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Result<u32, Scene3DError> {
    let slice: [u8; 4] = bytes
        .get(offset..offset + 4)
        .and_then(|s| s.try_into().ok())
        .ok_or_else(|| {
            Scene3DError::ParseError(format!(
                "unexpected end of GLB buffer reading u32 at offset {offset}"
            ))
        })?;
    Ok(u32::from_le_bytes(slice))
}

fn read_f32_le(bytes: &[u8], offset: usize) -> Result<f32, Scene3DError> {
    let slice: [u8; 4] = bytes
        .get(offset..offset + 4)
        .and_then(|s| s.try_into().ok())
        .ok_or_else(|| {
            Scene3DError::ParseError(format!(
                "unexpected end of GLB buffer reading f32 at offset {offset}"
            ))
        })?;
    Ok(f32::from_le_bytes(slice))
}
