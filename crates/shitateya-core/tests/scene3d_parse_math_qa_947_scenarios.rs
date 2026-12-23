//! 利用者シナリオ: 3D素材読み込み・形状生成・数学計算・場面検証・アニメーションの堅牢性 (Issue #947)

use std::time::Instant;

use serde_json::json;
use shitateya_core::features::scene3d::domain::math::{ColorRgba, Mat4, Vec3, Vec4};
use shitateya_core::features::scene3d::domain::{
    create_cylinder_mesh, create_extruded_text_mesh, create_plane_mesh, create_sphere_mesh,
    create_torus_mesh, evaluate_camera_at_time, evaluate_transform_at_time,
    extract_mtl_map_kd_paths, extract_obj_mtllibs, parse_ascii_stl_str, parse_glb_bytes,
    parse_gltf_bytes, parse_mtl_str, parse_mtl_str_with_textures, parse_obj_bytes, parse_obj_str,
    parse_stl_bytes, render_scene_frame, validate_camera, AlphaMode, BackgroundMode, Camera3D,
    CameraKeyframe, EasingKind, Mesh3D, MeshTexture3D, RenderSettings, Scene3D, Scene3DError,
    SceneObject3D, Text3DConfig, Transform3D, TransformKeyframe, Vec2, Vertex3D,
};

fn pack_glb(json_text: &str, bin: &[u8]) -> Vec<u8> {
    let mut json_bytes = json_text.as_bytes().to_vec();
    while !json_bytes.len().is_multiple_of(4) {
        json_bytes.push(b' ');
    }
    let mut bin_bytes = bin.to_vec();
    while !bin_bytes.len().is_multiple_of(4) {
        bin_bytes.push(0);
    }
    let total = 12 + 8 + json_bytes.len() + 8 + bin_bytes.len();
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2_u32.to_le_bytes());
    out.extend_from_slice(&(total as u32).to_le_bytes());
    out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x4E4F_534A_u32.to_le_bytes());
    out.extend_from_slice(&json_bytes);
    out.extend_from_slice(&(bin_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x004E_4942_u32.to_le_bytes());
    out.extend_from_slice(&bin_bytes);
    out
}

fn minimal_triangle_bin() -> Vec<u8> {
    let mut bin = Vec::new();
    let pos: [f32; 9] = [-1.0, -1.0, 0.0, 1.0, -1.0, 0.0, 0.0, 1.0, 0.0];
    for v in pos {
        bin.extend_from_slice(&v.to_le_bytes());
    }
    bin
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = if chunk.len() > 1 { chunk[1] } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] } else { 0 };
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b1 & 0x0F) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b2 & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn build_binary_stl(tris: &[(Vec3, [Vec3; 3])]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(84 + tris.len() * 50);
    bytes.extend_from_slice(&[0_u8; 80]);
    bytes.extend_from_slice(&(tris.len() as u32).to_le_bytes());
    for (n, verts) in tris {
        for v in [*n, verts[0], verts[1], verts[2]] {
            bytes.extend_from_slice(&v.x.to_le_bytes());
            bytes.extend_from_slice(&v.y.to_le_bytes());
            bytes.extend_from_slice(&v.z.to_le_bytes());
        }
        bytes.extend_from_slice(&0_u16.to_le_bytes());
    }
    bytes
}

fn assert_view_orthonormal_rh(view: &Mat4, label: &str) {
    for (c, col) in view.cols.iter().enumerate() {
        for (r, val) in col.iter().enumerate() {
            assert!(val.is_finite(), "{label}: mat[{c}][{r}] = {val}");
        }
    }
    let r = Vec3::new(view.cols[0][0], view.cols[1][0], view.cols[2][0]);
    let u = Vec3::new(view.cols[0][1], view.cols[1][1], view.cols[2][1]);
    let b = Vec3::new(view.cols[0][2], view.cols[1][2], view.cols[2][2]);
    assert!(
        (r.length() - 1.0).abs() < 1e-4,
        "{label}: |r|={}",
        r.length()
    );
    assert!(
        (u.length() - 1.0).abs() < 1e-4,
        "{label}: |u|={}",
        u.length()
    );
    assert!(
        (b.length() - 1.0).abs() < 1e-4,
        "{label}: |b|={}",
        b.length()
    );
    assert!(r.dot(u).abs() < 1e-4, "{label}: r.u={}", r.dot(u));
    assert!(r.dot(b).abs() < 1e-4, "{label}: r.b={}", r.dot(b));
    assert!(u.dot(b).abs() < 1e-4, "{label}: u.b={}", u.dot(b));
    assert!(
        (r.dot(u.cross(b)) - 1.0).abs() < 1e-4,
        "{label}: det={}",
        r.dot(u.cross(b))
    );
}

fn assert_mesh_all_finite(mesh: &Mesh3D, label: &str) {
    for (i, v) in mesh.vertices.iter().enumerate() {
        assert!(
            v.position.is_finite()
                && v.normal.is_finite()
                && v.uv.is_finite()
                && v.color.is_finite(),
            "{label}: vertex #{i} non-finite: {v:?}"
        );
    }
}

// ---------------------------------------------------------------------------
// S1. 3D 形式パーサの先頭 BOM・ASCII STL 面状態・glTF 階層変換・頂点色フラグ
// ---------------------------------------------------------------------------

#[test]
fn s1_parsers_handle_utf8_bom_strict_stl_facets_and_gltf_matrix_overflow() {
    // 1. UTF-8 BOM across all text parser entry points must match BOM-free output exactly.
    let obj_mtllib = "mtllib prop #2.mtl\nmtllib hero#1.mtl\n";
    let obj_mtllib_bom = format!("\u{feff}{obj_mtllib}");
    assert_eq!(
        extract_obj_mtllibs(&obj_mtllib_bom),
        extract_obj_mtllibs(obj_mtllib)
    );

    let obj_v_first = "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";
    let obj_v_first_bom = format!("\u{feff}{obj_v_first}");
    assert_eq!(
        parse_obj_str(&obj_v_first_bom, "tri").expect("BOM OBJ starting with v"),
        parse_obj_str(obj_v_first, "tri").expect("plain OBJ starting with v")
    );
    assert_eq!(
        parse_obj_bytes(obj_v_first_bom.as_bytes(), "tri").expect("BOM OBJ bytes"),
        parse_obj_bytes(obj_v_first.as_bytes(), "tri").expect("plain OBJ bytes")
    );

    let obj_o_first = "o HeroMesh\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";
    let obj_o_first_bom = format!("\u{feff}{obj_o_first}");
    let mesh_o_bom = parse_obj_str(&obj_o_first_bom, "fallback").expect("BOM OBJ starting with o");
    let mesh_o_plain = parse_obj_str(obj_o_first, "fallback").expect("plain OBJ starting with o");
    assert_eq!(mesh_o_bom.name, "HeroMesh");
    assert_eq!(mesh_o_bom, mesh_o_plain);

    let mtl = "newmtl WoodMat\nKd 0.8 0.4 0.2\nmap_Kd wood  #2.png\n";
    let mtl_bom = format!("\u{feff}{mtl}");
    assert_eq!(parse_mtl_str(&mtl_bom), parse_mtl_str(mtl));
    assert_eq!(
        extract_mtl_map_kd_paths(&mtl_bom),
        extract_mtl_map_kd_paths(mtl)
    );
    let mut loaded_bom = Vec::new();
    let mut loaded_plain = Vec::new();
    let res_bom = parse_mtl_str_with_textures(&mtl_bom, |p| {
        loaded_bom.push(p.to_string());
        Some(MeshTexture3D {
            width: 1,
            height: 1,
            pixels: vec![255, 255, 255, 255],
        })
    });
    let res_plain = parse_mtl_str_with_textures(mtl, |p| {
        loaded_plain.push(p.to_string());
        Some(MeshTexture3D {
            width: 1,
            height: 1,
            pixels: vec![255, 255, 255, 255],
        })
    });
    assert_eq!(res_bom, res_plain);
    assert_eq!(loaded_bom, loaded_plain);

    let ascii_stl = "\
solid BomPart
  facet normal 0 0 1
    outer loop
      vertex 0 0 0
      vertex 1 0 0
      vertex 0 1 0
    endloop
  endfacet
endsolid BomPart
";
    let ascii_stl_bom = format!("\u{feff}{ascii_stl}");
    assert_eq!(
        parse_ascii_stl_str(&ascii_stl_bom, "stl").expect("BOM ASCII STL"),
        parse_ascii_stl_str(ascii_stl, "stl").expect("plain ASCII STL")
    );
    assert_eq!(
        parse_stl_bytes(ascii_stl_bom.as_bytes(), "stl").expect("BOM STL bytes"),
        parse_stl_bytes(ascii_stl.as_bytes(), "stl").expect("plain STL bytes")
    );

    let bin = minimal_triangle_bin();
    let data_uri = format!(
        "data:application/octet-stream;base64,{}",
        base64_encode(&bin)
    );
    let gltf_json = json!({
        "asset": { "version": "2.0" },
        "buffers": [{ "uri": data_uri, "byteLength": bin.len() }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "name": "BomTri", "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    })
    .to_string();
    let gltf_bom = format!("\u{feff}{gltf_json}");
    assert_eq!(
        parse_gltf_bytes(gltf_bom.as_bytes(), "gltf").expect("BOM glTF"),
        parse_gltf_bytes(gltf_json.as_bytes(), "gltf").expect("plain glTF")
    );

    let glb_json = json!({
        "asset": { "version": "2.0" },
        "buffers": [{ "byteLength": bin.len() }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "name": "BomGlb", "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    })
    .to_string();
    let glb_bom = pack_glb(&format!("\u{feff}{glb_json}"), &bin);
    let glb_plain = pack_glb(&glb_json, &bin);
    assert_eq!(
        parse_glb_bytes(&glb_bom, "glb").expect("BOM GLB"),
        parse_glb_bytes(&glb_plain, "glb").expect("plain GLB")
    );

    // 2. ASCII STL strict facet state machine rejects stray vertices, bare endfacet, nested & unclosed facets.
    let bad_stls = [
        (
            "stray_vertex_before_facet",
            "solid s\nvertex 9 9 9\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid s\n",
        ),
        (
            "stray_vertex_after_endfacet",
            "solid s\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nvertex 1 1 1\nendsolid s\n",
        ),
        (
            "bare_endfacet_only",
            "solid s\nendfacet\nendsolid s\n",
        ),
        (
            "bare_endfacet_with_stray_vertices",
            "solid s\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendfacet\nendsolid s\n",
        ),
        (
            "nested_facet",
            "solid s\nfacet normal 0 0 1\nfacet normal 0 0 1\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendfacet\nendfacet\nendsolid s\n",
        ),
        (
            "unclosed_facet_at_eof",
            "solid s\nfacet normal 0 0 1\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendsolid s\n",
        ),
    ];
    for (label, body) in bad_stls {
        assert!(
            matches!(
                parse_ascii_stl_str(body, label),
                Err(Scene3DError::ParseError(_))
            ),
            "malformed ASCII STL '{label}' must return ParseError"
        );
    }

    // 3. glTF node transform overflow (single node world position overflow, parent*child with & without mesh).
    let single_overflow_json = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": [{
            "mesh": 0,
            "translation": [3.0e38, 0.0, 0.0],
            "rotation": [0.0, 0.0, 0.0, 1.0],
            "scale": [3.0e38, 1.0, 1.0]
        }],
        "buffers": [{ "byteLength": bin.len() }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    })
    .to_string();
    assert!(
        matches!(
            parse_glb_bytes(&pack_glb(&single_overflow_json, &bin), "single_overflow"),
            Err(Scene3DError::ParseError(_))
        ),
        "single glTF node world position overflow must return ParseError"
    );

    for child_has_mesh in [true, false] {
        let child = if child_has_mesh {
            json!({ "mesh": 0, "scale": [1e25, 1e25, 1e25] })
        } else {
            json!({ "scale": [1e25, 1e25, 1e25] })
        };
        let hierarchy_json = json!({
            "asset": { "version": "2.0" },
            "scene": 0,
            "scenes": [{ "nodes": [0] }],
            "nodes": [
                { "scale": [1e25, 1e25, 1e25], "children": [1] },
                child
            ],
            "buffers": [{ "byteLength": bin.len() }],
            "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
            "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }]
        })
        .to_string();
        assert!(
            matches!(
                parse_glb_bytes(&pack_glb(&hierarchy_json, &bin), "hierarchy_overflow"),
                Err(Scene3DError::ParseError(_))
            ),
            "glTF hierarchy matrix overflow (child_has_mesh={child_has_mesh}) must return ParseError"
        );
    }

    // 4. Non-triangle primitive (mode: 0 POINTS) with COLOR_0 must not set has_vertex_colors.
    let mut col_bin = bin.clone();
    let col_off = col_bin.len();
    for v in [
        1.0_f32, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0,
    ] {
        col_bin.extend_from_slice(&v.to_le_bytes());
    }
    let mixed_prim_json = json!({
        "asset": { "version": "2.0" },
        "buffers": [{ "byteLength": col_bin.len() }],
        "bufferViews": [
            { "buffer": 0, "byteOffset": 0, "byteLength": 36 },
            { "buffer": 0, "byteOffset": col_off, "byteLength": 48 }
        ],
        "accessors": [
            { "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" },
            { "bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC4" }
        ],
        "meshes": [{
            "primitives": [
                { "mode": 0, "attributes": { "POSITION": 0, "COLOR_0": 1 } },
                { "mode": 4, "attributes": { "POSITION": 0 } }
            ]
        }]
    })
    .to_string();
    let mixed_mesh =
        parse_glb_bytes(&pack_glb(&mixed_prim_json, &col_bin), "mixed_prim").expect("mixed GLB");
    assert!(
        !mixed_mesh.has_vertex_colors,
        "POINTS primitive COLOR_0 must not falsely mark has_vertex_colors"
    );

    let colored_tri_json = json!({
        "asset": { "version": "2.0" },
        "buffers": [{ "byteLength": col_bin.len() }],
        "bufferViews": [
            { "buffer": 0, "byteOffset": 0, "byteLength": 36 },
            { "buffer": 0, "byteOffset": col_off, "byteLength": 48 }
        ],
        "accessors": [
            { "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" },
            { "bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC4" }
        ],
        "meshes": [{
            "primitives": [
                { "mode": 4, "attributes": { "POSITION": 0, "COLOR_0": 1 } }
            ]
        }]
    })
    .to_string();
    let colored_mesh = parse_glb_bytes(&pack_glb(&colored_tri_json, &col_bin), "colored_tri")
        .expect("colored GLB");
    assert!(colored_mesh.has_vertex_colors);
}

// ---------------------------------------------------------------------------
// S2. 頂点密集・大座標モデルの滑らか法線計算の安全収束
// ---------------------------------------------------------------------------

#[test]
fn s2_crease_smooth_normals_avoid_quadratic_hang_and_far_coord_clamping() {
    // 1. 2,000 coincident triangles at origin must complete quickly with finite unit normals.
    let coincident_tris: Vec<(Vec3, [Vec3; 3])> = (0..2_000)
        .map(|_| (Vec3::UNIT_Z, [Vec3::ZERO, Vec3::ZERO, Vec3::ZERO]))
        .collect();
    let coincident_stl = build_binary_stl(&coincident_tris);
    let t0 = Instant::now();
    let mesh0 = parse_stl_bytes(&coincident_stl, "coincident").expect("coincident STL");
    assert!(
        t0.elapsed().as_secs_f64() < 1.0,
        "coincident STL smoothing took too long: {:?}",
        t0.elapsed()
    );
    assert_mesh_all_finite(&mesh0, "coincident_stl");
    for v in &mesh0.vertices {
        assert!((v.normal.length() - 1.0).abs() < 1e-4);
    }

    // 2. 2,000 dispersed triangles near x = 1e9 (f32 ULP = 64.0 -> non-degenerate edge >= 64.0).
    let far_tris: Vec<(Vec3, [Vec3; 3])> = (0..2_000)
        .map(|i| {
            let x = 1e9_f32 + (i as f32) * 256.0;
            (
                Vec3::UNIT_Z,
                [
                    Vec3::new(x, 0.0, 0.0),
                    Vec3::new(x + 64.0, 0.0, 0.0),
                    Vec3::new(x, 64.0, 0.0),
                ],
            )
        })
        .collect();
    let far_stl = build_binary_stl(&far_tris);
    let t1 = Instant::now();
    let far_mesh = parse_stl_bytes(&far_stl, "far_1e9").expect("far 1e9 STL");
    assert!(
        t1.elapsed().as_secs_f64() < 1.0,
        "far 1e9 STL smoothing took too long: {:?}",
        t1.elapsed()
    );
    assert_mesh_all_finite(&far_mesh, "far_1e9_stl");
    for v in &far_mesh.vertices {
        assert!((v.normal.length() - 1.0).abs() < 1e-4);
    }

    // 3. 1,000 smooth dihedral pairs near x = 1e8 (f32 ULP = 8.0 -> edge >= 16.0).
    let mut pairs = Vec::with_capacity(2_000);
    for i in 0..1_000 {
        let x = 1e8_f32 + (i as f32) * 128.0;
        let a = Vec3::new(x, 0.0, 0.0);
        let b = Vec3::new(x + 32.0, 0.0, 0.0);
        let c1 = Vec3::new(x, 32.0, 0.0);
        // Fold angle ~ 26.6 deg (< 45 deg crease threshold)
        let c2 = Vec3::new(x, -32.0, -16.0);
        pairs.push((Vec3::UNIT_Z, [a, b, c1]));
        pairs.push((Vec3::new(0.0, -1.0, 2.0), [b, a, c2]));
    }
    let pair_stl = build_binary_stl(&pairs);
    let t2 = Instant::now();
    let pair_mesh = parse_stl_bytes(&pair_stl, "far_1e8_pairs").expect("far 1e8 pair STL");
    assert!(
        t2.elapsed().as_secs_f64() < 1.0,
        "far 1e8 dihedral smoothing took too long: {:?}",
        t2.elapsed()
    );
    assert_mesh_all_finite(&pair_mesh, "far_1e8_pairs");
    // Shared edge vertex 0 must blend face 0 (+Z) with face 1 (0, -0.447, +0.894) -> negative Y!
    let shared_n = pair_mesh.vertices[0].normal;
    assert!(
        shared_n.y < -0.1 && shared_n.z > 0.8 && (shared_n.length() - 1.0).abs() < 1e-4,
        "expected smoothed dihedral normal at x=1e8, got {shared_n:?}"
    );
}

// ---------------------------------------------------------------------------
// S3. メッシュ形状生成・境界・法線計算・立体文字の堅牢性
// ---------------------------------------------------------------------------

#[test]
fn s3_mesh_builders_bounds_normals_and_text_are_hardened() {
    // 1. Primitive segment upper caps prevent overflow/OOM and preserve normal sizes.
    let sphere_cap = create_sphere_mesh(1.0, u32::MAX, u32::MAX);
    sphere_cap.validate().expect("capped sphere valid");
    assert_eq!(sphere_cap.vertices.len(), 513 * 513);
    assert_eq!(sphere_cap.triangle_count(), 512 * 512 * 2 - 512 * 2);

    let plane_cap = create_plane_mesh(2.0, 2.0, u32::MAX);
    plane_cap.validate().expect("capped plane valid");
    assert_eq!(plane_cap.vertices.len(), 257 * 257);
    assert_eq!(plane_cap.triangle_count(), 256 * 256 * 2);

    let cyl_cap = create_cylinder_mesh(1.0, 2.0, u32::MAX);
    let cyl_512 = create_cylinder_mesh(1.0, 2.0, 512);
    cyl_cap.validate().expect("capped cylinder valid");
    assert_eq!(cyl_cap.vertices.len(), cyl_512.vertices.len());
    assert_eq!(cyl_cap.triangle_count(), cyl_512.triangle_count());

    let torus_cap = create_torus_mesh(1.0, 0.3, u32::MAX, 100_000);
    torus_cap.validate().expect("capped torus valid");
    assert_eq!(torus_cap.vertices.len(), 513 * 513);
    assert_eq!(torus_cap.triangle_count(), 512 * 512 * 2);

    let normal_sphere = create_sphere_mesh(0.85, 28, 18);
    assert_eq!(normal_sphere.vertices.len(), 19 * 29);

    // 2. bounds() and normalize_to_bounds() on non-finite and empty meshes.
    let all_nan = Mesh3D::new(
        "AllNaN",
        vec![
            Vertex3D::new(
                Vec3::new(f32::NAN, f32::NAN, f32::NAN),
                Vec3::UNIT_Z,
                Vec2::ZERO,
            ),
            Vertex3D::new(Vec3::new(f32::INFINITY, 0.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(
                Vec3::new(0.0, f32::NEG_INFINITY, 0.0),
                Vec3::UNIT_Z,
                Vec2::ZERO,
            ),
        ],
        vec![0, 1, 2],
    );
    assert_eq!(
        all_nan.bounds(),
        None,
        "all non-finite mesh bounds must be None"
    );
    let norm_all_nan = all_nan.normalize_to_bounds(2.0);
    assert_mesh_all_finite(&norm_all_nan, "norm_all_nan");
    for v in &norm_all_nan.vertices {
        assert_eq!(v.position, Vec3::ZERO);
    }

    let mixed = Mesh3D::new(
        "Mixed",
        vec![
            Vertex3D::new(Vec3::new(f32::NAN, 0.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(f32::INFINITY, 0.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(1.0, 2.0, 3.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(5.0, 2.0, 3.0), Vec3::UNIT_Z, Vec2::ZERO),
        ],
        vec![0, 1, 2],
    );
    assert_eq!(
        mixed.bounds(),
        Some((Vec3::new(1.0, 2.0, 3.0), Vec3::new(5.0, 2.0, 3.0)))
    );
    let norm_mixed = mixed.normalize_to_bounds(2.0);
    assert_eq!(norm_mixed.vertices[0].position, Vec3::ZERO);
    assert_eq!(norm_mixed.vertices[1].position, Vec3::ZERO);
    assert_mesh_all_finite(&norm_mixed, "norm_mixed");

    let empty = Mesh3D::new("Empty", Vec::new(), Vec::new());
    assert_eq!(empty.bounds(), None);
    assert!(empty.normalize_to_bounds(2.0).vertices.is_empty());

    // 3. recompute_smooth_normals() with huge non-degenerate & degenerate triangles (f64 precision).
    // 3a. Non-degenerate huge triangle in XZ plane (+Y normal) sharing vertex 0 with small YZ triangle (+X normal).
    let mut huge_nondegen = Mesh3D::new(
        "HugeNonDegen",
        vec![
            Vertex3D::new(Vec3::ZERO, Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(0.0, 0.0, 1e20), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(1e20, 0.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(0.0, 1.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(0.0, 0.0, 1.0), Vec3::UNIT_Z, Vec2::ZERO),
        ],
        vec![0, 1, 2, 0, 3, 4],
    );
    huge_nondegen.recompute_smooth_normals();
    let n_huge = huge_nondegen.vertices[0].normal;
    assert!(
        n_huge.is_finite() && n_huge.y > 0.99 && (n_huge.length() - 1.0).abs() < 1e-4,
        "huge XZ triangle must compute +Y normal in f64 instead of falling back to +Z, got {n_huge:?}"
    );

    // 3b. Strictly collinear huge triangle (f32 cross -> Inf-Inf = NaN, f64 cross == 0)
    //     sharing vertex 0 with small YZ triangle (+X normal).
    let mut huge_collinear = Mesh3D::new(
        "HugeCollinear",
        vec![
            Vertex3D::new(Vec3::ZERO, Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(1e20, 1e20, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(2e20, 2e20, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(0.0, 1.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(0.0, 0.0, 1.0), Vec3::UNIT_Z, Vec2::ZERO),
        ],
        vec![0, 1, 2, 0, 3, 4],
    );
    huge_collinear.recompute_smooth_normals();
    let n_col = huge_collinear.vertices[0].normal;
    assert!(
        n_col.is_finite() && n_col.x > 0.99 && (n_col.length() - 1.0).abs() < 1e-4,
        "collinear huge triangle must not poison shared +X vertex normal, got {n_col:?}"
    );

    // 4. create_extruded_text_mesh length cap and subnormal cell == 0.0 guard.
    assert!(matches!(
        create_extruded_text_mesh(&Text3DConfig::new("A".repeat(513))),
        Err(Scene3DError::InvalidConfig(_))
    ));
    assert!(matches!(
        create_extruded_text_mesh(&Text3DConfig {
            text: "HI".to_string(),
            depth: 1.0,
            height: 1e-45_f32,
            letter_spacing: 0.16,
        }),
        Err(Scene3DError::InvalidConfig(_))
    ));
    let valid_text = create_extruded_text_mesh(&Text3DConfig::new("HI")).expect("valid text");
    valid_text.validate().expect("valid text mesh");
}

// ---------------------------------------------------------------------------
// S4. 3D 数学の極端値補間・大角度回転・遠方視点計算
// ---------------------------------------------------------------------------

#[test]
fn s4_math_lerp_large_angles_and_far_look_at_stay_accurate() {
    // 1. Overflow-safe lerp for Vec3, Vec4, ColorRgba (preserving finite overshoot).
    let a3 = Vec3::new(-3e38, 0.0, 0.0);
    let b3 = Vec3::new(3e38, 0.0, 0.0);
    assert_eq!(a3.lerp(b3, 0.0), a3);
    assert_eq!(a3.lerp(b3, 1.0), b3);
    assert!(a3.lerp(b3, 0.5).x.is_finite() && a3.lerp(b3, 0.5).x.abs() < 1e32);
    assert_eq!(a3.lerp(b3, f32::NAN), a3);
    assert_eq!(a3.lerp(b3, f32::NEG_INFINITY), a3);
    assert_eq!(a3.lerp(b3, f32::INFINITY), b3);
    assert!((Vec3::ZERO.lerp(Vec3::new(10.0, 0.0, 0.0), 1.5).x - 15.0).abs() < 1e-4);
    assert!((Vec3::ZERO.lerp(Vec3::new(10.0, 0.0, 0.0), -0.5).x + 5.0).abs() < 1e-4);

    let a4 = Vec4::new(-3e38, 0.0, 0.0, 1.0);
    let b4 = Vec4::new(3e38, 0.0, 0.0, 1.0);
    assert_eq!(a4.lerp(b4, 0.0), a4);
    assert_eq!(a4.lerp(b4, 1.0), b4);
    assert!(a4.lerp(b4, 0.5).x.is_finite() && a4.lerp(b4, 0.5).x.abs() < 1e32);
    assert_eq!(a4.lerp(b4, f32::NAN), a4);
    assert_eq!(a4.lerp(b4, f32::INFINITY), b4);
    assert!(
        (Vec4::new(0.0, 0.0, 0.0, 0.0)
            .lerp(Vec4::new(10.0, 0.0, 0.0, 0.0), 1.5)
            .x
            - 15.0)
            .abs()
            < 1e-4
    );

    let ac = ColorRgba::new(-3e38, 0.0, 0.0, 1.0);
    let bc = ColorRgba::new(3e38, 0.0, 0.0, 1.0);
    assert_eq!(ac.lerp(bc, 0.0), ac);
    assert_eq!(ac.lerp(bc, 1.0), bc);
    assert!(ac.lerp(bc, 0.5).r.is_finite() && ac.lerp(bc, 0.5).r.abs() < 1e32);
    assert_eq!(ac.lerp(bc, f32::NAN), ac);
    assert_eq!(ac.lerp(bc, f32::INFINITY), bc);

    // 2. Large exact-f32 degree angles in from_trs and look_at_rh_with_roll.
    let m0 = Mat4::from_trs(Vec3::ZERO, Vec3::new(0.0, 360_000_000.0, 0.0), Vec3::ONE);
    let p0 = m0.transform_point(Vec3::UNIT_X);
    assert!(
        (p0 - Vec3::UNIT_X).length() < 1e-4,
        "360_000_000 deg Y rotation must equal identity, got {p0:?}"
    );

    let m90 = Mat4::from_trs(Vec3::ZERO, Vec3::new(0.0, 3_600_090.0, 0.0), Vec3::ONE);
    let p90 = m90.transform_point(Vec3::UNIT_X);
    assert!(
        (p90 - Vec3::new(0.0, 0.0, -1.0)).length() < 1e-4,
        "3_600_090 deg Y rotation must equal +90 deg Y, got {p90:?}"
    );

    let v_roll = Mat4::look_at_rh_with_roll(
        Vec3::new(0.0, 0.0, 5.0),
        Vec3::ZERO,
        Vec3::UNIT_Y,
        360_000_000.0,
    );
    let v_base =
        Mat4::look_at_rh_with_roll(Vec3::new(0.0, 0.0, 5.0), Vec3::ZERO, Vec3::UNIT_Y, 0.0);
    for (c, (col_r, col_b)) in v_roll.cols.iter().zip(v_base.cols.iter()).enumerate() {
        for (r, (&val_r, &val_b)) in col_r.iter().zip(col_b.iter()).enumerate() {
            assert!(
                (val_r - val_b).abs() < 1e-4,
                "360_000_000 deg roll mismatch at [{c}][{r}]: {val_r} vs {val_b}"
            );
        }
    }

    // Extreme finite radians remain orthonormal and finite.
    for (label, m) in [
        ("rot_x_1e30", Mat4::from_rotation_x(1e30_f32)),
        ("rot_y_1e30", Mat4::from_rotation_y(1e30_f32)),
        ("rot_z_1e30", Mat4::from_rotation_z(1e30_f32)),
    ] {
        assert_view_orthonormal_rh(&m, label);
    }

    // 3. Extremely distant look_at_rh_with_roll preserves +X forward direction without f32 overflow.
    let v_far = Mat4::look_at_rh_with_roll(
        Vec3::new(-f32::MAX, 0.0, 0.0),
        Vec3::new(f32::MAX, 0.0, 0.0),
        Vec3::UNIT_Y,
        0.0,
    );
    assert_view_orthonormal_rh(&v_far, "look_at_far_x");
    let forward = Vec3::new(-v_far.cols[0][2], -v_far.cols[1][2], -v_far.cols[2][2]);
    assert!(
        (forward - Vec3::UNIT_X).length() < 1e-4,
        "expected +X forward from -MAX to +MAX, got {forward:?}"
    );
}

// ---------------------------------------------------------------------------
// S5. カメラ・場面検証とアニメーション静止保持・補間安全性
// ---------------------------------------------------------------------------

#[test]
fn s5_camera_validation_hold_cut_epsilon_and_extreme_roll_lerp() {
    // 1. Camera validation f64 separation + #609 compatibility (up = Vec3::ZERO allowed).
    let far_cam = Camera3D {
        position: Vec3::new(-f32::MAX, 0.0, 0.0),
        target: Vec3::new(f32::MAX, 0.0, 0.0),
        ..Camera3D::default()
    };
    validate_camera(&far_cam).expect("far separated camera valid");

    let mut scene_far = Scene3D::new();
    scene_far.camera = far_cam;
    scene_far.camera_keyframes.push(CameraKeyframe {
        time_sec: 0.0,
        position: Vec3::new(-f32::MAX, 0.0, 0.0),
        target: Vec3::new(f32::MAX, 0.0, 0.0),
        fov_y_deg: 45.0,
        roll_deg: 0.0,
        easing: EasingKind::Linear,
        hold: false,
    });
    scene_far.validate().expect("far camera keyframe valid");

    let coinc_cam = Camera3D {
        position: Vec3::new(1.0, 2.0, 3.0),
        target: Vec3::new(1.0, 2.0, 3.0 + 1e-6),
        ..Camera3D::default()
    };
    assert!(matches!(
        validate_camera(&coinc_cam),
        Err(Scene3DError::InvalidConfig(_))
    ));

    // #609 compatibility: up = Vec3::ZERO must remain accepted and render safely.
    let mut zero_up_scene = Scene3D::new();
    zero_up_scene.camera = Camera3D {
        position: Vec3::new(5.0, 0.0, 0.0),
        target: Vec3::ZERO,
        up: Vec3::ZERO,
        ..Camera3D::default()
    };
    zero_up_scene.add_object(SceneObject3D::new(
        "c",
        "Cube",
        shitateya_core::features::scene3d::domain::create_cube_mesh(1.2),
    ));
    let settings = RenderSettings {
        width: 32,
        height: 32,
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Straight,
        supersample: 1,
    };
    render_scene_frame(&zero_up_scene, 0.0, &settings)
        .expect("#609 contract: zero-up camera must remain renderable");

    // 2. Tiny-span hold: true segment must hold A at t = 1.0 and t = 1.0 + 2e-10 (exercising windows(2)).
    let base_c = Camera3D::default();
    let pos_z = Vec3::new(-5.0, 0.0, 5.0);
    let pos_a = Vec3::new(0.0, 0.0, 5.0);
    let pos_b = Vec3::new(10.0, 0.0, 5.0);
    let pos_c = Vec3::new(20.0, 0.0, 5.0);
    let tiny_hold_kfs = vec![
        CameraKeyframe {
            time_sec: 0.0,
            position: pos_z,
            target: Vec3::ZERO,
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: false,
        },
        CameraKeyframe {
            time_sec: 1.0,
            position: pos_a,
            target: Vec3::ZERO,
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: true,
        },
        CameraKeyframe {
            time_sec: 1.0 + 5e-10,
            position: pos_b,
            target: Vec3::ZERO,
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: false,
        },
        CameraKeyframe {
            time_sec: 2.0,
            position: pos_c,
            target: Vec3::ZERO,
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: false,
        },
    ];
    assert_eq!(
        evaluate_camera_at_time(&base_c, &tiny_hold_kfs, 1.0).position,
        pos_a,
        "hold=true tiny span at start timestamp 1.0 must hold A"
    );
    assert_eq!(
        evaluate_camera_at_time(&base_c, &tiny_hold_kfs, 1.0 + 2e-10).position,
        pos_a,
        "hold=true tiny span inside interval must hold A"
    );
    assert_eq!(
        evaluate_camera_at_time(&base_c, &tiny_hold_kfs, 1.0 + 5e-10).position,
        pos_b,
        "at next keyframe timestamp must cut to B"
    );

    // 3. Extreme finite roll_deg interpolation with Linear and EaseInOut must stay finite.
    for easing in [EasingKind::Linear, EasingKind::EaseInOut] {
        let roll_kfs = vec![
            CameraKeyframe {
                time_sec: 0.0,
                position: Vec3::new(0.0, 0.0, 5.0),
                target: Vec3::ZERO,
                fov_y_deg: 45.0,
                roll_deg: -3e38,
                easing,
                hold: false,
            },
            CameraKeyframe {
                time_sec: 2.0,
                position: Vec3::new(0.0, 0.0, 5.0),
                target: Vec3::ZERO,
                fov_y_deg: 45.0,
                roll_deg: 3e38,
                easing,
                hold: false,
            },
        ];
        assert_eq!(
            evaluate_camera_at_time(&base_c, &roll_kfs, 0.0).roll_deg,
            -3e38
        );
        assert_eq!(
            evaluate_camera_at_time(&base_c, &roll_kfs, 2.0).roll_deg,
            3e38
        );
        let mid_roll = evaluate_camera_at_time(&base_c, &roll_kfs, 1.0).roll_deg;
        assert!(
            mid_roll.is_finite() && mid_roll.abs() < 1e32,
            "extreme roll_deg midpoint ({easing:?}) must be ~0.0, got {mid_roll}"
        );
    }

    // Transform3D interpolation regression sanity check
    let base_t = Transform3D::default();
    let t_kfs = vec![
        TransformKeyframe {
            time_sec: 0.0,
            transform: Transform3D {
                position: Vec3::new(-3e38, 0.0, 0.0),
                ..base_t
            },
            easing: EasingKind::Linear,
        },
        TransformKeyframe {
            time_sec: 2.0,
            transform: Transform3D {
                position: Vec3::new(3e38, 0.0, 0.0),
                ..base_t
            },
            easing: EasingKind::Linear,
        },
    ];
    let t_mid = evaluate_transform_at_time(&base_t, &t_kfs, 1.0);
    assert!(t_mid.position.x.is_finite() && t_mid.position.x.abs() < 1e32);
}
