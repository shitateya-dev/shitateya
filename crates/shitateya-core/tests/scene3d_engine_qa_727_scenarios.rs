//! 利用者シナリオ: 破損・極端な 3D 素材および特殊カメラ・照明・動き設定における安全性と描画品質の保証 (Issue #727)

use std::panic::{catch_unwind, AssertUnwindSafe};

use serde_json::json;
use shitateya_core::features::scene3d::domain::math::{
    fast_pow_unit, linear_to_srgb, linear_to_srgb_fast, srgb_to_linear, srgb_to_linear_fast,
    transform_normal, ColorRgb, ColorRgba, Mat4, Vec2, Vec3, Vec4,
};
use shitateya_core::features::scene3d::domain::studio_lighting::ObjectShadowFootprint;
use shitateya_core::features::scene3d::domain::{
    apply_depth_of_field_rgba, compute_coc_px, create_cube_mesh, create_cylinder_mesh,
    create_extruded_text_mesh, create_plane_mesh, create_sphere_mesh, create_torus_mesh,
    evaluate_camera_at_time, evaluate_easing, evaluate_studio_rim_and_fill,
    evaluate_transform_at_time, ndc_z_to_camera_distance, parse_glb_bytes, parse_gltf_bytes,
    parse_gltf_bytes_with_resolvers, parse_obj_str, parse_stl_bytes, render_scene_frame,
    render_single_mesh_into, sample_studio_environment, sample_studio_environment_irradiance,
    AlphaMode, AlphaMode3D, AmbientLight, BackgroundMode, Camera3D, CameraKeyframe,
    DepthOfFieldConfig, DirectionalLight, EasingKind, LightingRig, Material3D, Mesh3D,
    MeshMaterial3D, MeshTexture3D, PointLight, PreparedGroundShadow, RasterScratch, RenderSettings,
    Scene3D, Scene3DError, SceneObject3D, SingleMeshRenderParams, StudioEnvPreset, Text3DConfig,
    Transform3D, TransformKeyframe, Vertex3D,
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

fn minimal_triangle_gltf_json(buffer_obj: serde_json::Value) -> String {
    json!({
        "asset": { "version": "2.0" },
        "buffers": [buffer_obj],
        "bufferViews": [
            { "buffer": 0, "byteOffset": 0, "byteLength": 36 }
        ],
        "accessors": [
            { "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }
        ],
        "meshes": [{
            "name": "Tri",
            "primitives": [{ "attributes": { "POSITION": 0 } }]
        }]
    })
    .to_string()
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

fn assert_mat4_finite(m: &Mat4, label: &str) {
    for (c, col) in m.cols.iter().enumerate() {
        for (r, val) in col.iter().enumerate() {
            assert!(
                val.is_finite(),
                "{label}: mat[{c}][{r}] = {val} is not finite",
            );
        }
    }
}

fn assert_view_orthonormal_rh(view: &Mat4, label: &str) {
    assert_mat4_finite(view, label);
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
    let det = r.dot(u.cross(b));
    assert!((det - 1.0).abs() < 1e-4, "{label}: det={det}");
}

fn assert_mesh_all_finite(mesh: &Mesh3D, label: &str) {
    for (i, v) in mesh.vertices.iter().enumerate() {
        assert!(
            v.position.is_finite()
                && v.normal.is_finite()
                && v.uv.is_finite()
                && v.color.is_finite(),
            "{label}: vertex #{i} contains non-finite field: {v:?}"
        );
    }
}

fn build_front_quad(z: f32, half: f32, alpha_mode: AlphaMode3D, base_color: ColorRgba) -> Mesh3D {
    let vertices = vec![
        Vertex3D::new(
            Vec3::new(-half, -half, z),
            Vec3::UNIT_Z,
            Vec2::new(0.0, 0.0),
        ),
        Vertex3D::new(Vec3::new(half, -half, z), Vec3::UNIT_Z, Vec2::new(1.0, 0.0)),
        Vertex3D::new(Vec3::new(half, half, z), Vec3::UNIT_Z, Vec2::new(1.0, 1.0)),
        Vertex3D::new(Vec3::new(-half, half, z), Vec3::UNIT_Z, Vec2::new(0.0, 1.0)),
    ];
    let mut mesh = Mesh3D::new("Quad", vertices, vec![0, 1, 2, 0, 2, 3]);
    mesh.materials = vec![MeshMaterial3D {
        base_color,
        metallic: 0.0,
        roughness: 0.5,
        emissive: ColorRgb::BLACK,
        double_sided: true,
        base_color_texture: None,
        emissive_texture: None,
        alpha_mode,
        emissive_factor: [0.0, 0.0, 0.0],
    }];
    mesh.triangle_materials = vec![Some(0), Some(0)];
    mesh
}

// ---------------------------------------------------------------------------
// Scenario 1: Parsers & Mesh Safety
// ---------------------------------------------------------------------------

#[test]
fn s1_parsers_and_mesh_reject_malformed_assets_and_guard_bounds() {
    let bin = minimal_triangle_bin();

    // 1. Non-ASCII external glTF URI (`あいう.bin` has len > 5 and byte index 5 is mid-char).
    let non_ascii_json = minimal_triangle_gltf_json(json!({
        "uri": "あいう.bin",
        "byteLength": bin.len()
    }));
    let res = catch_unwind(AssertUnwindSafe(|| {
        parse_gltf_bytes_with_resolvers(
            non_ascii_json.as_bytes(),
            "non_ascii",
            |uri| {
                assert_eq!(uri, "あいう.bin");
                Ok(bin.clone())
            },
            |_| None,
        )
    }));
    let parsed_non_ascii = res
        .expect("non-ASCII URI must NOT panic on UTF-8 byte slicing")
        .expect("non-ASCII URI should resolve cleanly");
    assert_eq!(parsed_non_ascii.triangle_count(), 1);
    assert_mesh_all_finite(&parsed_non_ascii, "non_ascii_gltf");

    // 2. GLB buffer.byteLength > actual BIN chunk length.
    let truncated_glb_json = minimal_triangle_gltf_json(json!({ "byteLength": bin.len() + 64 }));
    let truncated_glb = pack_glb(&truncated_glb_json, &bin);
    assert!(
        matches!(
            parse_glb_bytes(&truncated_glb, "trunc_bin"),
            Err(Scene3DError::ParseError(_))
        ),
        "GLB with declared byteLength exceeding BIN chunk must be rejected"
    );

    // 2b. GLB data URI buffer.byteLength > decoded length & non-data: URI rejected.
    let data_uri = format!(
        "data:application/octet-stream;base64,{}",
        base64_encode(&bin)
    );
    let truncated_data_glb_json = minimal_triangle_gltf_json(json!({
        "uri": data_uri,
        "byteLength": bin.len() + 32
    }));
    let truncated_data_glb = pack_glb(&truncated_data_glb_json, &[]);
    assert!(
        matches!(
            parse_glb_bytes(&truncated_data_glb, "trunc_data_uri"),
            Err(Scene3DError::ParseError(_))
        ),
        "GLB with data URI byteLength exceeding decoded payload must be rejected"
    );
    let non_data_glb_json = minimal_triangle_gltf_json(json!({ "uri": "hello,world" }));
    assert!(
        matches!(
            parse_glb_bytes(&pack_glb(&non_data_glb_json, &bin), "non_data_uri"),
            Err(Scene3DError::ParseError(_))
        ),
        "GLB buffer URI without 'data:' prefix must be rejected"
    );

    // 3. Invalid Base64 padding & trailing data after padded quantum.
    for bad_b64 in ["====", "A===", "AA==AAAA"] {
        let bad_uri = format!("data:application/octet-stream;base64,{bad_b64}");
        let bad_json = minimal_triangle_gltf_json(json!({ "uri": bad_uri }));
        assert!(
            matches!(
                parse_gltf_bytes(bad_json.as_bytes(), bad_b64),
                Err(Scene3DError::ParseError(_))
            ),
            "malformed base64 '{bad_b64}' must return ParseError"
        );
    }

    // Valid Base64 data URI positive control.
    let valid_b64_json = minimal_triangle_gltf_json(json!({
        "uri": data_uri,
        "byteLength": bin.len()
    }));
    assert!(
        parse_gltf_bytes(valid_b64_json.as_bytes(), "valid_b64").is_ok(),
        "valid base64 data URI glTF must still parse cleanly"
    );

    // 4. Diamond DAG explosion (30 levels -> 2^30 placements if uncapped) & deep chain.
    let mut dag_nodes = Vec::new();
    for i in 0..30 {
        dag_nodes.push(json!({ "children": [i + 1, i + 1] }));
    }
    dag_nodes.push(json!({ "mesh": 0 }));
    let dag_json = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": dag_nodes,
        "buffers": [{ "byteLength": bin.len() }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    })
    .to_string();
    let dag_glb = pack_glb(&dag_json, &bin);
    assert!(
        matches!(
            parse_glb_bytes(&dag_glb, "diamond_dag"),
            Err(Scene3DError::ParseError(_))
        ),
        "exponential diamond DAG glTF must be rejected instead of hanging/OOMing"
    );

    // 4b. Meshless diamond DAG (leaf node has NO mesh!) must also be rejected immediately.
    let mut meshless_dag_nodes = Vec::new();
    for i in 0..40 {
        meshless_dag_nodes.push(json!({ "children": [i + 1, i + 1] }));
    }
    meshless_dag_nodes.push(json!({}));
    let meshless_dag_json = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": meshless_dag_nodes,
        "buffers": [{ "byteLength": bin.len() }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    })
    .to_string();
    assert!(
        matches!(
            parse_glb_bytes(&pack_glb(&meshless_dag_json, &bin), "meshless_diamond_dag"),
            Err(Scene3DError::ParseError(_))
        ),
        "meshless diamond DAG glTF must be rejected by traversal visit cap"
    );

    let chain_len = 600_usize;
    let mut chain_nodes = Vec::with_capacity(chain_len);
    for i in 0..(chain_len - 1) {
        chain_nodes.push(json!({ "children": [i + 1] }));
    }
    chain_nodes.push(json!({ "mesh": 0 }));
    let chain_json = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": chain_nodes,
        "buffers": [{ "byteLength": bin.len() }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    })
    .to_string();
    let chain_glb = pack_glb(&chain_json, &bin);
    assert!(
        matches!(
            parse_glb_bytes(&chain_glb, "deep_chain"),
            Err(Scene3DError::ParseError(_))
        ),
        "excessively deep glTF node chain must return ParseError"
    );

    // 5. Non-finite TEXCOORD_0 / COLOR_0 in GLB must return ParseError (not silently sanitized).
    for (bad_val, label) in [
        (f32::NAN, "nan"),
        (f32::INFINITY, "inf"),
        (f32::NEG_INFINITY, "neg_inf"),
    ] {
        // Bad TEXCOORD_0
        let mut uv_bin = bin.clone();
        let uv_offset = uv_bin.len();
        for v in [bad_val, 0.0, 1.0, 0.0, 0.5, 1.0] {
            uv_bin.extend_from_slice(&v.to_le_bytes());
        }
        let uv_json = json!({
            "asset": { "version": "2.0" },
            "buffers": [{ "byteLength": uv_bin.len() }],
            "bufferViews": [
                { "buffer": 0, "byteOffset": 0, "byteLength": 36 },
                { "buffer": 0, "byteOffset": uv_offset, "byteLength": 24 }
            ],
            "accessors": [
                { "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" },
                { "bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC2" }
            ],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0, "TEXCOORD_0": 1 } }] }]
        })
        .to_string();
        assert!(
            matches!(
                parse_glb_bytes(&pack_glb(&uv_json, &uv_bin), label),
                Err(Scene3DError::ParseError(_))
            ),
            "GLB with {label} TEXCOORD_0 must be rejected"
        );

        // Bad COLOR_0 (float VEC4)
        let mut col_bin = bin.clone();
        let col_offset = col_bin.len();
        for v in [
            bad_val, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0,
        ] {
            col_bin.extend_from_slice(&v.to_le_bytes());
        }
        let col_json = json!({
            "asset": { "version": "2.0" },
            "buffers": [{ "byteLength": col_bin.len() }],
            "bufferViews": [
                { "buffer": 0, "byteOffset": 0, "byteLength": 36 },
                { "buffer": 0, "byteOffset": col_offset, "byteLength": 48 }
            ],
            "accessors": [
                { "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" },
                { "bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC4" }
            ],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0, "COLOR_0": 1 } }] }]
        })
        .to_string();
        assert!(
            matches!(
                parse_glb_bytes(&pack_glb(&col_json, &col_bin), label),
                Err(Scene3DError::ParseError(_))
            ),
            "GLB with {label} COLOR_0 must be rejected"
        );
    }

    // 6. Short MeshTexture3D buffer must not panic on sample_bilinear.
    let short_tex = MeshTexture3D {
        width: 4,
        height: 4,
        pixels: vec![255, 0, 0, 255],
    };
    let sampled = catch_unwind(AssertUnwindSafe(|| {
        short_tex.sample_bilinear(Vec2::new(0.75, 0.75))
    }))
    .expect("short texture sample_bilinear must NOT panic");
    assert!(sampled.is_finite());

    // 7. normalize_to_bounds overflow / non-finite target_extent & huge AABB.
    let tiny_mesh = Mesh3D::new(
        "Tiny",
        vec![
            Vertex3D::new(Vec3::new(0.0, 0.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(1e-5, 0.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(0.0, 1e-5, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
        ],
        vec![0, 1, 2],
    );
    assert_mesh_all_finite(&tiny_mesh.normalize_to_bounds(f32::INFINITY), "norm_inf");
    assert_mesh_all_finite(&tiny_mesh.normalize_to_bounds(f32::NAN), "norm_nan");
    assert_mesh_all_finite(
        &tiny_mesh.normalize_to_bounds(1e38),
        "norm_tiny_to_1e38_overflow",
    );

    let huge_mesh = Mesh3D::new(
        "Huge",
        vec![
            Vertex3D::new(Vec3::new(-1e38, 0.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(1e38, 0.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(0.0, 1e38, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
        ],
        vec![0, 1, 2],
    );
    assert_mesh_all_finite(&huge_mesh.normalize_to_bounds(2.0), "norm_huge_aabb");

    // Procedural primitives with Inf / NaN / f32::MAX must remain all-finite.
    for val in [f32::INFINITY, f32::NAN, f32::MAX] {
        assert_mesh_all_finite(&create_cube_mesh(val), "cube_extreme");
        assert_mesh_all_finite(&create_sphere_mesh(val, 8, 6), "sphere_extreme");
        assert_mesh_all_finite(&create_plane_mesh(val, val, 1), "plane_extreme");
        assert_mesh_all_finite(&create_cylinder_mesh(val, val, 8), "cylinder_extreme");
        assert_mesh_all_finite(&create_torus_mesh(val, val, 8, 6), "torus_extreme");
    }
    assert!(
        matches!(
            create_extruded_text_mesh(&Text3DConfig {
                text: "HI".to_string(),
                depth: 1.0,
                height: 1e38,
                letter_spacing: 10.0,
            }),
            Err(Scene3DError::InvalidConfig(_))
        ),
        "create_extruded_text_mesh overflowing dimensions must return InvalidConfig"
    );

    // 8. OBJ & STL regression/negative checks.
    for bad_obj in [
        "v 0 0 0\nv 1 0 0\nv 0 1 0\nf -100 -2 -1\n",
        "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 0 1 2\n",
        "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\n",
        "v NaN 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n",
        "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2\n",
        "",
    ] {
        assert!(
            matches!(
                parse_obj_str(bad_obj, "bad_obj"),
                Err(Scene3DError::ParseError(_))
            ),
            "bad OBJ must fail: {bad_obj:?}"
        );
    }
    let valid_obj = parse_obj_str(
        "v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 0\nf -4 -3 -2\nf 1 1 4\n",
        "valid_rel_degen",
    )
    .expect("valid OBJ with relative indices, missing normals/UV, and degenerate face must parse");
    assert_mesh_all_finite(&valid_obj, "valid_obj");

    assert!(parse_stl_bytes(&[0_u8; 40], "short_stl").is_err());
    let mut zero_stl = vec![0_u8; 84];
    zero_stl[80..84].copy_from_slice(&0_u32.to_le_bytes());
    assert!(parse_stl_bytes(&zero_stl, "zero_stl").is_err());
    let bad_ascii_stl =
        "solid bad\nfacet normal 0 0 1\nouter loop\nvertex NaN 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid bad\n";
    assert!(parse_stl_bytes(bad_ascii_stl.as_bytes(), "bad_ascii_stl").is_err());
}

// ---------------------------------------------------------------------------
// Scenario 2: 3D Math, Camera & Transform Numerical Soundness
// ---------------------------------------------------------------------------

#[test]
fn s2_math_camera_and_transforms_resist_extreme_and_non_finite_values() {
    // 1. Color conversions & fast_pow_unit with NaN/Inf/extreme exponents.
    for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        for (name, v) in [
            ("srgb_to_linear", srgb_to_linear(bad)),
            ("srgb_to_linear_fast", srgb_to_linear_fast(bad)),
            ("linear_to_srgb", linear_to_srgb(bad)),
            ("linear_to_srgb_fast", linear_to_srgb_fast(bad)),
        ] {
            assert!(
                v.is_finite() && (0.0..=1.0).contains(&v),
                "{name}({bad}) = {v}"
            );
        }
    }
    assert_eq!(srgb_to_linear(0.0), 0.0);
    assert!((srgb_to_linear_fast(0.5) - srgb_to_linear(0.5)).abs() < 1e-4);
    assert!((linear_to_srgb_fast(0.5) - linear_to_srgb(0.5)).abs() < 1e-4);

    for (x, p) in [
        (f32::NAN, 16.0),
        (0.5, f32::NAN),
        (0.5, -2.0),
        (0.5, f32::INFINITY),
        (0.99, 1e30),
        (1e-20, -200.0),
    ] {
        let v = fast_pow_unit(x, p);
        assert!(v.is_finite() && v >= 0.0, "fast_pow_unit({x}, {p}) = {v}");
    }

    // 2. Vec3::normalize & Mat4::from_quaternion overflow/underflow safety.
    let big_n = Vec3::new(1e20, 1e20, 0.0)
        .normalize()
        .expect("large finite Vec3 must normalize without overflowing");
    assert!(big_n.is_finite() && (big_n.length() - 1.0).abs() < 1e-4);
    assert!(
        (big_n.x - std::f32::consts::FRAC_1_SQRT_2).abs() < 1e-4
            && (big_n.y - std::f32::consts::FRAC_1_SQRT_2).abs() < 1e-4
    );

    let tiny_n = Vec3::new(1e-12, 1e-12, 0.0)
        .normalize()
        .expect("tiny finite Vec3 must normalize without underflowing");
    assert!(tiny_n.is_finite() && (tiny_n.length() - 1.0).abs() < 1e-4);
    assert!(Vec3::ZERO.normalize().is_none());
    assert!(Vec3::new(f32::NAN, 1.0, 0.0).normalize().is_none());

    let s45 = std::f32::consts::FRAC_1_SQRT_2;
    let q_big = Mat4::from_quaternion([0.0, 0.0, s45 * 1e20, s45 * 1e20]);
    let rotated = q_big.transform_point(Vec3::UNIT_X);
    assert!(
        rotated.is_finite() && (rotated - Vec3::UNIT_Y).length() < 1e-4,
        "large quaternion must still represent 90deg Z rotation, got {rotated:?}"
    );
    assert_eq!(Mat4::from_quaternion([0.0, 0.0, 0.0, 0.0]), Mat4::IDENTITY);
    assert_eq!(
        Mat4::from_quaternion([f32::NAN, 0.0, 0.0, 1.0]),
        Mat4::IDENTITY
    );

    // 3. perspective_rh concrete RH invariants across invalid & overflowing params.
    let invalid_persp_cases = [
        (0.0, 16.0 / 9.0, 0.1, 100.0, "fov_zero"),
        (-30.0, 1.0, 0.1, 100.0, "fov_neg"),
        (180.0, 1.0, 0.1, 100.0, "fov_180"),
        (f32::NAN, 1.0, 0.1, 100.0, "fov_nan"),
        (45.0, 0.0, 0.1, 100.0, "aspect_zero"),
        (45.0, -1.0, 0.1, 100.0, "aspect_neg"),
        (45.0, f32::NAN, 0.1, 100.0, "aspect_nan"),
        (45.0, 1.0, 0.0, 100.0, "near_zero"),
        (45.0, 1.0, -1.0, 100.0, "near_neg"),
        (45.0, 1.0, 10.0, 5.0, "near_gt_far"),
        (45.0, 1.0, 10.0, 10.0, "near_eq_far"),
        (45.0, 1.0, f32::NAN, 100.0, "near_nan"),
        (45.0, 1.0, 0.1, f32::INFINITY, "far_inf"),
        (45.0, 1.0, 1e25, 2e25, "near_far_mul_overflow"),
    ];
    for (fov, aspect, near, far, label) in invalid_persp_cases {
        let p = Mat4::perspective_rh(fov, aspect, near, far);
        assert_mat4_finite(&p, label);
        assert!(p.cols[0][0] > 0.0, "{label}: cols[0][0]={}", p.cols[0][0]);
        assert!(p.cols[1][1] > 0.0, "{label}: cols[1][1]={}", p.cols[1][1]);
        assert!(p.cols[2][2] < 0.0, "{label}: cols[2][2]={}", p.cols[2][2]);
        assert!(p.cols[3][2] < 0.0, "{label}: cols[3][2]={}", p.cols[3][2]);
        assert_eq!(p.cols[2][3], -1.0, "{label}: cols[2][3] must be -1.0");
    }
    let valid_p = Mat4::perspective_rh(45.0, 1.5, 0.5, 100.0);
    let c_near = valid_p.mul_vec4(Vec4::new(0.0, 0.0, -0.5, 1.0));
    let c_far = valid_p.mul_vec4(Vec4::new(0.0, 0.0, -100.0, 1.0));
    assert!((c_near.z / c_near.w - 0.0).abs() < 1e-4);
    assert!((c_far.z / c_far.w - 1.0).abs() < 1e-4);

    // 4. Rotation & look_at_rh_with_roll safety on non-finite inputs.
    for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        assert_eq!(Mat4::from_rotation_x(bad), Mat4::IDENTITY);
        assert_eq!(Mat4::from_rotation_y(bad), Mat4::IDENTITY);
        assert_eq!(Mat4::from_rotation_z(bad), Mat4::IDENTITY);
        let v = Mat4::look_at_rh_with_roll(Vec3::new(0.0, 0.0, 5.0), Vec3::ZERO, Vec3::UNIT_Y, bad);
        assert_view_orthonormal_rh(&v, "look_at_bad_roll");
    }
    let v_nan_eye =
        Mat4::look_at_rh_with_roll(Vec3::new(f32::NAN, 0.0, 5.0), Vec3::ZERO, Vec3::UNIT_Y, 0.0);
    assert_view_orthonormal_rh(&v_nan_eye, "look_at_nan_eye");
    let v_coinc = Mat4::look_at_rh_with_roll(Vec3::ONE, Vec3::ONE, Vec3::ZERO, 0.0);
    assert_view_orthonormal_rh(&v_coinc, "look_at_coincident_zero_up");

    // 5. Normal matrix & transform_normal under anisotropic extreme, flat singular, and normal scale.
    let aniso_mat = Mat4::from_scale(Vec3::new(1e20, 1e20, 1e-20));
    let aniso_nm = aniso_mat.normal_matrix_3x3();
    for col in aniso_nm {
        for val in col {
            assert!(
                val.is_finite(),
                "aniso normal matrix contains non-finite {val}"
            );
        }
    }
    let az = transform_normal(&aniso_nm, Vec3::UNIT_Z);
    assert!(
        az.is_finite() && (az - Vec3::UNIT_Z).length() < 1e-3,
        "aniso UNIT_Z={az:?}"
    );
    let ax = transform_normal(&aniso_nm, Vec3::UNIT_X);
    assert!(
        ax.is_finite() && (ax - Vec3::UNIT_X).length() < 1e-3,
        "aniso UNIT_X={ax:?}"
    );

    let flat_nm = Mat4::from_scale(Vec3::new(1.0, 0.0, 1.0)).normal_matrix_3x3();
    let flat_y = transform_normal(&flat_nm, Vec3::UNIT_Y);
    assert!(
        flat_y.is_finite() && flat_y.y.abs() > 0.99,
        "flat scale (1,0,1) must preserve UNIT_Y normal orientation, got {flat_y:?}"
    );

    // Tiny reflected scale (-1e-12, 1e-12, 1e-12): preserve reflection sign (det < 0).
    let tiny_refl_nm = Mat4::from_scale(Vec3::new(-1e-12, 1e-12, 1e-12)).normal_matrix_3x3();
    let tr_x = transform_normal(&tiny_refl_nm, Vec3::UNIT_X);
    let tr_y = transform_normal(&tiny_refl_nm, Vec3::UNIT_Y);
    assert!(
        (tr_x - (-Vec3::UNIT_X)).length() < 1e-3 && (tr_y - Vec3::UNIT_Y).length() < 1e-3,
        "tiny reflected scale must preserve negative-det sign: tr_x={tr_x:?} tr_y={tr_y:?}"
    );

    // Tiny uniform scale (1e-16, 1e-16, 1e-16): must NOT collapse UNIT_X/UNIT_Y to UNIT_Z.
    let tiny_uni_nm = Mat4::from_scale(Vec3::new(1e-16, 1e-16, 1e-16)).normal_matrix_3x3();
    let tu_x = transform_normal(&tiny_uni_nm, Vec3::UNIT_X);
    let tu_y = transform_normal(&tiny_uni_nm, Vec3::UNIT_Y);
    assert!(
        (tu_x - Vec3::UNIT_X).length() < 1e-3 && (tu_y - Vec3::UNIT_Y).length() < 1e-3,
        "tiny uniform scale must preserve X/Y axes: tu_x={tu_x:?} tu_y={tu_y:?}"
    );

    // Rotated huge flat scale Rx(90°) * S(1e20, 0, 1e20): UNIT_Y rotates to +/-Z (not lost to IDENTITY).
    let rot_huge_flat = Mat4::from_rotation_x(std::f32::consts::FRAC_PI_2)
        .mul_mat4(Mat4::from_scale(Vec3::new(1e20, 0.0, 1e20)))
        .normal_matrix_3x3();
    let rhf_y = transform_normal(&rot_huge_flat, Vec3::UNIT_Y);
    assert!(
        rhf_y.is_finite() && rhf_y.z.abs() > 0.99,
        "rotated huge flat scale must map UNIT_Y onto +/-Z, got {rhf_y:?}"
    );

    let huge_norm = transform_normal(
        &Mat4::IDENTITY.normal_matrix_3x3(),
        Vec3::new(1e20, 0.0, 0.0),
    );
    assert!(
        huge_norm.is_finite() && (huge_norm - Vec3::UNIT_X).length() < 1e-4,
        "huge non-unit normal must stay aligned with +X, got {huge_norm:?}"
    );
    let nan_nm = [[f32::NAN; 3]; 3];
    let nan_res = transform_normal(&nan_nm, Vec3::UNIT_Y);
    assert!(nan_res.is_finite() && (nan_res.length() - 1.0).abs() < 1e-4);

    // Negative control: standard non-uniform scale inverse-transpose.
    let reg_nm = Mat4::from_scale(Vec3::new(2.0, 1.0, 0.5)).normal_matrix_3x3();
    let reg_n = transform_normal(&reg_nm, Vec3::new(1.0, 1.0, 0.0));
    let expected_reg = Vec3::new(0.5, 1.0, 0.0).normalize().unwrap();
    assert!((reg_n - expected_reg).length() < 1e-4);

    // 6. CameraKeyframe validation rejects explicit position == target,
    //    while mid-flight interpolation crossing position == target renders cleanly.
    let mut bad_scene = Scene3D::new();
    bad_scene.camera_keyframes.push(CameraKeyframe {
        time_sec: 0.0,
        position: Vec3::new(1.0, 2.0, 3.0),
        target: Vec3::new(1.0, 2.0, 3.0),
        fov_y_deg: 45.0,
        roll_deg: 0.0,
        easing: EasingKind::Linear,
        hold: false,
    });
    assert!(
        matches!(bad_scene.validate(), Err(Scene3DError::InvalidConfig(_))),
        "Scene3D::validate must reject camera keyframe with position == target"
    );

    let mut crossing_scene = Scene3D::new();
    crossing_scene.camera_keyframes = vec![
        CameraKeyframe {
            time_sec: 0.0,
            position: Vec3::new(0.0, 0.0, 5.0),
            target: Vec3::new(0.0, 0.0, -5.0),
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: false,
        },
        CameraKeyframe {
            time_sec: 1.0,
            position: Vec3::new(0.0, 0.0, -5.0),
            target: Vec3::new(0.0, 0.0, 5.0),
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: false,
        },
    ];
    let mut target_obj = SceneObject3D::new("front_cube", "FrontCube", create_cube_mesh(1.4));
    target_obj.transform.position = Vec3::new(0.0, 0.0, -4.0);
    crossing_scene.add_object(target_obj);
    let mid_cam = evaluate_camera_at_time(
        &crossing_scene.camera,
        &crossing_scene.camera_keyframes,
        0.5,
    );
    assert_view_orthonormal_rh(&mid_cam.view_matrix(), "crossing_mid_cam");

    let settings = RenderSettings {
        width: 64,
        height: 64,
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Straight,
        supersample: 1,
    };
    let mid_img = render_scene_frame(&crossing_scene, 0.5, &settings)
        .expect("interpolated camera crossing target must still render safely");
    assert!(
        mid_img.opaque_pixel_count(200) > 100 && mid_img.mean_luminance_of_opaque(200) > 20.0,
        "crossing midpoint frame must visibly render the forward cube, got count={} luma={}",
        mid_img.opaque_pixel_count(200),
        mid_img.mean_luminance_of_opaque(200)
    );
}

// ---------------------------------------------------------------------------
// Scenario 3: Rasterizer, Near-Plane Clipping, Studio Lighting & DoF
// ---------------------------------------------------------------------------

#[test]
fn s3_extreme_lighting_near_clip_studio_lighting_and_dof_stay_sound() {
    let settings = RenderSettings {
        width: 64,
        height: 64,
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Straight,
        supersample: 1,
    };

    let base_scene = |lighting: LightingRig, emissive_factor: [f32; 3], alpha_mode: AlphaMode3D| {
        let mut s = Scene3D::new();
        s.camera = Camera3D {
            position: Vec3::new(0.0, 0.0, 4.0),
            target: Vec3::ZERO,
            up: Vec3::UNIT_Y,
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            near: 0.1,
            far: 100.0,
        };
        s.lighting = lighting;
        let alpha = if matches!(alpha_mode, AlphaMode3D::Blend) {
            0.95
        } else {
            1.0
        };
        let mut mesh = build_front_quad(0.0, 1.5, alpha_mode, ColorRgba::new(0.8, 0.8, 0.8, alpha));
        mesh.materials[0].emissive_factor = emissive_factor;
        let obj = SceneObject3D::new("quad", "Quad", mesh);
        s.add_object(obj);
        s
    };

    let zero_lighting = LightingRig {
        ambient: AmbientLight {
            color: ColorRgb::WHITE,
            intensity: 0.0,
        },
        directional_lights: Vec::new(),
        point_lights: Vec::new(),
        ..LightingRig::default()
    };

    // Baseline normal directional light
    let mut normal_rig = zero_lighting.clone();
    normal_rig.directional_lights.push(DirectionalLight {
        direction: Vec3::new(0.0, 0.0, -1.0),
        color: ColorRgb::WHITE,
        intensity: 1.25,
        enabled: true,
    });
    let base_img = render_scene_frame(
        &base_scene(normal_rig, [0.0; 3], AlphaMode3D::Opaque),
        0.0,
        &settings,
    )
    .unwrap();
    let base_px = base_img.pixel(32, 32);

    // (a) Directional only f32::MAX (with specular roughness -> lit_rgb hits +Inf!)
    let mut dir_rig = zero_lighting.clone();
    dir_rig.directional_lights.push(DirectionalLight {
        direction: Vec3::new(0.0, 0.0, -1.0),
        color: ColorRgb::WHITE,
        intensity: f32::MAX,
        enabled: true,
    });
    let dir_img = render_scene_frame(
        &base_scene(dir_rig.clone(), [0.0; 3], AlphaMode3D::Opaque),
        0.0,
        &settings,
    )
    .unwrap();
    let dir_px = dir_img.pixel(32, 32);
    assert!(
        dir_px[0] >= 250 && dir_px[1] >= 250 && dir_px[2] >= 250 && dir_px[3] == 255,
        "extreme directional light must saturate white (not NaN->0 black): {dir_px:?}"
    );
    assert!(dir_px[0] > base_px[0]);

    // (b) Point only f32::MAX
    let mut pt_rig = zero_lighting.clone();
    pt_rig.point_lights.push(PointLight {
        position: Vec3::new(0.0, 0.0, 2.0),
        color: ColorRgb::WHITE,
        intensity: f32::MAX,
        range: 10.0,
        enabled: true,
    });
    let pt_px = render_scene_frame(
        &base_scene(pt_rig, [0.0; 3], AlphaMode3D::Opaque),
        0.0,
        &settings,
    )
    .unwrap()
    .pixel(32, 32);
    assert!(
        pt_px[0] >= 250 && pt_px[1] >= 250 && pt_px[2] >= 250 && pt_px[3] == 255,
        "extreme point light must saturate white: {pt_px:?}"
    );

    // (c) Ambient only f32::MAX
    let mut amb_rig = zero_lighting.clone();
    amb_rig.ambient.intensity = f32::MAX;
    let amb_px = render_scene_frame(
        &base_scene(amb_rig, [0.0; 3], AlphaMode3D::Opaque),
        0.0,
        &settings,
    )
    .unwrap()
    .pixel(32, 32);
    assert!(
        amb_px[0] >= 250 && amb_px[1] >= 250 && amb_px[2] >= 250 && amb_px[3] == 255,
        "extreme ambient light must saturate white: {amb_px:?}"
    );

    // (d) Emissive factor only f32::MAX (lights off)
    let em_px = render_scene_frame(
        &base_scene(
            zero_lighting.clone(),
            [f32::MAX, f32::MAX, f32::MAX],
            AlphaMode3D::Opaque,
        ),
        0.0,
        &settings,
    )
    .unwrap()
    .pixel(32, 32);
    assert!(
        em_px[0] >= 250 && em_px[1] >= 250 && em_px[2] >= 250 && em_px[3] == 255,
        "extreme emissive_factor must saturate white: {em_px:?}"
    );

    // (e) Huge point light position (1e20) + huge range (1e20) must NOT produce Inf*0.0=NaN blackout!
    let mut amb_only = zero_lighting.clone();
    amb_only.ambient.intensity = 0.25;
    let amb_ref_px = render_scene_frame(
        &base_scene(amb_only.clone(), [0.0; 3], AlphaMode3D::Opaque),
        0.0,
        &settings,
    )
    .unwrap()
    .pixel(32, 32);
    let mut huge_pt_rig = amb_only;
    huge_pt_rig.point_lights.push(PointLight {
        position: Vec3::new(0.0, 0.0, 1e20),
        color: ColorRgb::WHITE,
        intensity: 1.0,
        range: 1e20,
        enabled: true,
    });
    let huge_pt_px = render_scene_frame(
        &base_scene(huge_pt_rig, [0.0; 3], AlphaMode3D::Opaque),
        0.0,
        &settings,
    )
    .unwrap()
    .pixel(32, 32);
    assert!(
        huge_pt_px[0] >= amb_ref_px[0] && amb_ref_px[0] > 40,
        "huge point light pos+range must not black out ambient: got {huge_pt_px:?} vs ambient {amb_ref_px:?}"
    );

    // (f) Blend & Mask paths extreme directional light (rasterize_prepared_triangle_in_strip)
    let blend_px = render_scene_frame(
        &base_scene(dir_rig.clone(), [0.0; 3], AlphaMode3D::Blend),
        0.0,
        &settings,
    )
    .unwrap()
    .pixel(32, 32);
    assert!(
        blend_px[0] >= 245 && blend_px[1] >= 245 && blend_px[2] >= 245 && blend_px[3] >= 200,
        "Blend path extreme directional light must saturate bright: {blend_px:?}"
    );
    let mask_px = render_scene_frame(
        &base_scene(dir_rig, [0.0; 3], AlphaMode3D::Mask(0.5)),
        0.0,
        &settings,
    )
    .unwrap()
    .pixel(32, 32);
    assert!(
        mask_px[0] >= 250 && mask_px[1] >= 250 && mask_px[2] >= 250 && mask_px[3] == 255,
        "Mask path extreme directional light must saturate white: {mask_px:?}"
    );

    // 2. Near-plane clipping: tiny near = 1e-6 with triangle fully inside (-1e-5, -near)
    let tiny_near_cam = Camera3D {
        position: Vec3::new(0.0, 0.0, 0.0),
        target: Vec3::new(0.0, 0.0, -1.0),
        up: Vec3::UNIT_Y,
        fov_y_deg: 60.0,
        roll_deg: 0.0,
        near: 1e-6,
        far: 100.0,
    };
    let mut tiny_scene = Scene3D::new();
    tiny_scene.camera = tiny_near_cam;
    tiny_scene.add_object(SceneObject3D::new(
        "in_near_band",
        "InNearBand",
        build_front_quad(-5e-6, 1e-4, AlphaMode3D::Opaque, ColorRgba::WHITE),
    ));
    let tiny_band_img = render_scene_frame(&tiny_scene, 0.0, &settings).unwrap();
    assert!(
        tiny_band_img.opaque_pixel_count(200) > 500,
        "triangle inside z_view in (-1e-5, -1e-6) must not be culled by hardcoded 1e-5 w threshold: count={}",
        tiny_band_img.opaque_pixel_count(200)
    );

    // Straddling triangle parity: near=1e-6 vs near=0.01 baseline
    let build_straddle = |near: f32| {
        let mut s = Scene3D::new();
        s.camera = Camera3D {
            position: Vec3::new(0.0, 0.0, 0.0),
            target: Vec3::new(0.0, 0.0, -1.0),
            up: Vec3::UNIT_Y,
            fov_y_deg: 60.0,
            roll_deg: 0.0,
            near,
            far: 100.0,
        };
        let mesh = Mesh3D::new(
            "Straddle",
            vec![
                Vertex3D::new(Vec3::new(-1.0, -1.0, 0.5), Vec3::UNIT_Z, Vec2::ZERO),
                Vertex3D::new(Vec3::new(1.0, -1.0, -2.0), Vec3::UNIT_Z, Vec2::ZERO),
                Vertex3D::new(Vec3::new(0.0, 1.5, -2.0), Vec3::UNIT_Z, Vec2::ZERO),
            ],
            vec![0, 1, 2],
        );
        s.add_object(SceneObject3D::new("straddle", "Straddle", mesh));
        render_scene_frame(&s, 0.0, &settings).unwrap()
    };
    let straddle_base = build_straddle(0.01);
    let straddle_tiny = build_straddle(1e-6);
    let c_base = straddle_base.opaque_pixel_count(200) as f32;
    let c_tiny = straddle_tiny.opaque_pixel_count(200) as f32;
    assert!(
        c_base > 200.0 && (c_tiny - c_base).abs() <= c_base * 0.25,
        "straddling near=1e-6 coverage ({c_tiny}) must stay consistent with near=0.01 ({c_base})"
    );
    let (bx, by) = straddle_base.alpha_centroid().unwrap();
    let (tx, ty) = straddle_tiny.alpha_centroid().unwrap();
    assert!(
        (tx - bx).abs() < 8.0 && (ty - by).abs() < 8.0,
        "straddling centroid drifted: ({tx},{ty}) vs ({bx},{by})"
    );

    // Behind-camera triangle produces 0 pixels.
    let mut behind_scene = Scene3D::new();
    behind_scene.camera.position = Vec3::new(0.0, 0.0, 0.0);
    behind_scene.camera.target = Vec3::new(0.0, 0.0, -1.0);
    behind_scene.add_object(SceneObject3D::new(
        "behind",
        "Behind",
        build_front_quad(2.0, 1.0, AlphaMode3D::Opaque, ColorRgba::WHITE),
    ));
    assert_eq!(
        render_scene_frame(&behind_scene, 0.0, &settings)
            .unwrap()
            .opaque_pixel_count(0),
        0
    );

    // Overflowing projected area triangle & mesh_already_validated=true with NaN vertices
    let mut scratch = RasterScratch::default();
    let mut overflow_out = vec![0_u8; 64 * 64 * 4];
    let overflow_mesh = Mesh3D::new(
        "OverflowArea",
        vec![
            Vertex3D::new(Vec3::new(-1e22, -1e22, 1.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(1e22, -1e22, -1.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(0.0, 1e22, -1.0), Vec3::UNIT_Z, Vec2::ZERO),
        ],
        vec![0, 1, 2],
    );
    render_single_mesh_into(
        &SingleMeshRenderParams {
            mesh: &overflow_mesh,
            transform: Transform3D::default(),
            material: Material3D::default(),
            use_mesh_materials: false,
            camera: &Camera3D {
                position: Vec3::ZERO,
                target: Vec3::new(0.0, 0.0, -1.0),
                up: Vec3::UNIT_Y,
                fov_y_deg: 60.0,
                roll_deg: 0.0,
                near: 0.1,
                far: 100.0,
            },
            lighting: &LightingRig::default(),
            dof: DepthOfFieldConfig::default(),
            settings,
            mesh_already_validated: true,
            allow_internal_parallel: false,
        },
        &mut scratch,
        &mut overflow_out,
    )
    .expect("overflowing area triangle must not panic or hang");

    // Normal large quad crossing near plane fills viewport center continuously without holes.
    let mut near_quad_scene = Scene3D::new();
    near_quad_scene.camera = Camera3D {
        position: Vec3::ZERO,
        target: Vec3::new(0.0, 0.0, -1.0),
        up: Vec3::UNIT_Y,
        fov_y_deg: 60.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    };
    let near_quad_mesh = Mesh3D::new(
        "NearSpanQuad",
        vec![
            Vertex3D::new(Vec3::new(-4.0, -4.0, 1.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(4.0, -4.0, 1.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(4.0, 4.0, -2.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(-4.0, 4.0, -2.0), Vec3::UNIT_Z, Vec2::ZERO),
        ],
        vec![0, 1, 2, 0, 2, 3],
    );
    near_quad_scene.add_object(SceneObject3D::new("nq", "NQ", near_quad_mesh));
    let nq_img = render_scene_frame(&near_quad_scene, 0.0, &settings).unwrap();
    for y in 24..40 {
        for x in 24..40 {
            assert_eq!(
                nq_img.pixel(x, y)[3],
                255,
                "near-crossing quad must fill center without holes at ({x},{y})"
            );
        }
    }

    // Corrupt NaN position / NaN normal / NaN UV triangles with mesh_already_validated=true
    // must each be rejected (0 opaque pixels), and must not disturb a coexisting valid triangle.
    for (bad_v, label) in [
        (
            Vertex3D::new(Vec3::new(f32::NAN, 0.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            "nan_pos",
        ),
        (
            Vertex3D::new(
                Vec3::new(-1.0, -1.0, 0.0),
                Vec3::new(f32::NAN, 0.0, 1.0),
                Vec2::ZERO,
            ),
            "nan_normal",
        ),
        (
            Vertex3D::new(
                Vec3::new(-1.0, -1.0, 0.0),
                Vec3::UNIT_Z,
                Vec2::new(f32::NAN, 0.0),
            ),
            "nan_uv",
        ),
    ] {
        let nan_mesh = Mesh3D::new(
            label,
            vec![
                bad_v,
                Vertex3D::new(Vec3::new(1.0, -1.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
                Vertex3D::new(Vec3::new(0.0, 1.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
                // Second coexisting valid triangle covering top-right quadrant
                Vertex3D::new(Vec3::new(0.1, 0.1, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
                Vertex3D::new(Vec3::new(1.2, 0.1, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
                Vertex3D::new(Vec3::new(0.1, 1.2, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            ],
            vec![0, 1, 2],
        );
        let mut nan_out = vec![0_u8; 64 * 64 * 4];
        render_single_mesh_into(
            &SingleMeshRenderParams {
                mesh: &nan_mesh,
                transform: Transform3D::default(),
                material: Material3D::default(),
                use_mesh_materials: false,
                camera: &Camera3D::default(),
                lighting: &LightingRig::default(),
                dof: DepthOfFieldConfig::default(),
                settings,
                mesh_already_validated: true,
                allow_internal_parallel: false,
            },
            &mut scratch,
            &mut nan_out,
        )
        .expect("NaN vertex triangle with mesh_already_validated=true must not panic");
        assert!(
            nan_out.as_chunks::<4>().0.iter().all(|px| px[3] == 0),
            "{label} triangle must be safely rejected (0 opaque pixels)"
        );

        let mixed_mesh = Mesh3D::new(label, nan_mesh.vertices, vec![0, 1, 2, 3, 4, 5]);
        let mut mixed_out = vec![0_u8; 64 * 64 * 4];
        render_single_mesh_into(
            &SingleMeshRenderParams {
                mesh: &mixed_mesh,
                transform: Transform3D::default(),
                material: Material3D::default(),
                use_mesh_materials: false,
                camera: &Camera3D::default(),
                lighting: &LightingRig::default(),
                dof: DepthOfFieldConfig::default(),
                settings,
                mesh_already_validated: true,
                allow_internal_parallel: false,
            },
            &mut scratch,
            &mut mixed_out,
        )
        .expect("mixed corrupt+valid mesh must not panic");
        let valid_px = mixed_out
            .as_chunks::<4>()
            .0
            .iter()
            .filter(|px| px[3] == 255)
            .count();
        assert!(
            valid_px > 50,
            "{label}: coexisting valid triangle must still render cleanly (got {valid_px})"
        );
    }

    // 3. Studio lighting & ground shadow NaN guards + positive controls.
    for r in [f32::NAN, -1.0, 2.5] {
        assert!(
            sample_studio_environment(StudioEnvPreset::StudioSoftbox, Vec3::UNIT_Y, r).is_finite()
        );
    }
    assert!(sample_studio_environment(
        StudioEnvPreset::CyberNeon,
        Vec3::new(f32::NAN, 1.0, 0.0),
        0.3
    )
    .is_finite());
    assert!(sample_studio_environment_irradiance(
        StudioEnvPreset::WarmSunset,
        Vec3::new(f32::NAN, f32::NAN, 0.0)
    )
    .is_finite());
    for (ndv, rim) in [
        (f32::NAN, 0.5),
        (0.5, f32::NAN),
        (0.5, f32::INFINITY),
        (f32::NAN, f32::NAN),
    ] {
        assert!(evaluate_studio_rim_and_fill(
            StudioEnvPreset::StudioSoftbox,
            Vec3::new(f32::NAN, 0.0, 1.0),
            ndv,
            rim
        )
        .is_finite());
    }
    // Positive controls for studio lighting
    assert!(
        sample_studio_environment(StudioEnvPreset::StudioSoftbox, Vec3::UNIT_Y, 0.2).length() > 0.1
    );
    assert!(
        sample_studio_environment_irradiance(StudioEnvPreset::NaturalDaylight, Vec3::UNIT_Y)
            .length()
            > 0.1
    );
    assert!(
        evaluate_studio_rim_and_fill(StudioEnvPreset::CyberNeon, Vec3::UNIT_X, 0.1, 0.8).length()
            > 0.1
    );

    let fp_valid = [ObjectShadowFootprint {
        min: Vec3::new(-1.0, 0.0, -1.0),
        max: Vec3::new(1.0, 1.0, 1.0),
    }];
    let cam_ok = Camera3D::default();
    let vp_ok = cam_ok.projection_matrix(1.0).mul_mat4(cam_ok.view_matrix());
    for (op, soft, cam, fps) in [
        (f32::NAN, 0.5, cam_ok, &fp_valid[..]),
        (0.5, f32::NAN, cam_ok, &fp_valid[..]),
        (
            0.5,
            0.5,
            Camera3D {
                position: Vec3::new(0.0, f32::NAN, 5.0),
                ..cam_ok
            },
            &fp_valid[..],
        ),
        (
            0.5,
            0.5,
            Camera3D {
                fov_y_deg: f32::NAN,
                ..cam_ok
            },
            &fp_valid[..],
        ),
        (
            0.5,
            0.5,
            cam_ok,
            &[ObjectShadowFootprint {
                min: Vec3::new(f32::NAN, f32::NAN, f32::NAN),
                max: Vec3::new(f32::NAN, f32::NAN, f32::NAN),
            }][..],
        ),
    ] {
        if let Some(sh) = PreparedGroundShadow::build(
            fps,
            Vec3::new(0.0, -1.0, -0.5),
            op,
            soft,
            &cam,
            vp_ok,
            64,
            64,
        ) {
            let a_nan = sh.sample_shadow_alpha(f32::NAN, 32.0);
            assert!(a_nan.is_finite() && (0.0..=0.92).contains(&a_nan));
            let a_valid = sh.sample_shadow_alpha(32.0, 36.0);
            assert!(a_valid.is_finite() && (0.0..=0.92).contains(&a_valid));
        }
    }
    let sh_ok = PreparedGroundShadow::build(
        &fp_valid,
        Vec3::new(0.0, -1.0, -0.3),
        0.7,
        0.4,
        &cam_ok,
        vp_ok,
        64,
        64,
    )
    .expect("valid ground shadow should build");
    let a_nan_px = sh_ok.sample_shadow_alpha(f32::NAN, 32.0);
    assert!(a_nan_px.is_finite() && (0.0..=0.92).contains(&a_nan_px));
    assert!(sh_ok.sample_shadow_alpha(32.0, 36.0) > 0.01);

    // 4. DoF guards and unambiguous apply_depth_of_field_rgba contract
    assert!(ndc_z_to_camera_distance(0.5, f32::NAN, 100.0).is_infinite());
    assert!(ndc_z_to_camera_distance(0.5, 0.0, 100.0).is_infinite());
    assert!(ndc_z_to_camera_distance(0.5, 10.0, 5.0).is_infinite());
    assert!(ndc_z_to_camera_distance(0.5, 1e25, 2e25).is_infinite());

    for (ld, fd, fr, br) in [
        (f32::NAN, 5.0, 1.0, 6.0),
        (10.0, f32::NAN, 1.0, 6.0),
        (10.0, 5.0, f32::NAN, 6.0),
        (10.0, 5.0, 1.0, f32::NAN),
        (10.0, 5.0, 1.0, f32::INFINITY),
        (-2e38, 2e38, 1.0, 8.0),
    ] {
        let coc = compute_coc_px(ld, fd, fr, br);
        assert!(
            coc.is_finite() && coc >= 0.0,
            "compute_coc_px({ld},{fd},{fr},{br})={coc}"
        );
    }

    let dof_nan = DepthOfFieldConfig {
        enabled: true,
        focus_distance: f32::NAN,
        focus_range: f32::NAN,
        blur_radius: 10.0,
        auto_focus_subject: false,
    };
    let resolved_fd = dof_nan.resolve_focus_distance(&cam_ok);
    assert!(resolved_fd.is_finite() && (0.1..=500.0).contains(&resolved_fd));
    let dof_nan_auto = DepthOfFieldConfig {
        auto_focus_subject: true,
        ..dof_nan
    };
    let cam_nan_pos = Camera3D {
        position: Vec3::new(f32::NAN, 0.0, 5.0),
        ..cam_ok
    };
    let resolved_auto = dof_nan_auto.resolve_focus_distance(&cam_nan_pos);
    assert!(resolved_auto.is_finite() && (0.1..=500.0).contains(&resolved_auto));

    // Build a 32x32 checkerboard: left half far out-of-focus (z_ndc=0.99),
    // right half right at the default focal plane (linear_depth ≈ 5.0 for near=0.1, far=200.0).
    let w = 32_u32;
    let h = 32_u32;
    let ndc_at_5 = (200.0 * (5.0 - 0.1) / (5.0 * (200.0 - 0.1))) as f32;
    let mut base_rgba = vec![0_u8; (w * h * 4) as usize];
    let mut ndc_depth = vec![0.99_f32; (w * h) as usize];
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            let white = ((x / 2 + y / 2) % 2) == 0;
            let v = if white { 255 } else { 0 };
            base_rgba[idx..idx + 4].copy_from_slice(&[v, v, v, 255]);
            if x >= w / 2 {
                ndc_depth[(y * w + x) as usize] = ndc_at_5;
            }
        }
    }
    // Sprinkle one NaN depth pixel in the out-of-focus half
    ndc_depth[5 * w as usize + 5] = f32::NAN;

    // NaN focus_distance / focus_range must fall back to defaults (5.0 / 1.2), visibly blur
    // out-of-focus left pixels, AND keep right in-focus pixels bit-exact sharp!
    let mut blurred = base_rgba.clone();
    apply_depth_of_field_rgba(
        &mut blurred,
        &ndc_depth,
        w,
        h,
        (0, w, 0, h),
        &cam_ok,
        &dof_nan,
        AlphaMode::Straight,
        false,
    );
    let mut far_diff = 0_usize;
    let mut sharp_diff = 0_usize;
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            if x < w / 2 && base_rgba[idx] != blurred[idx] {
                far_diff += 1;
            } else if x >= w / 2 && base_rgba[idx] != blurred[idx] {
                sharp_diff += 1;
            }
        }
    }
    assert!(
        far_diff > 100 && sharp_diff == 0,
        "DoF with NaN focus_distance/focus_range must blur far ({far_diff}) while keeping in-focus sharp ({sharp_diff})"
    );

    // Invalid camera near/far must early-return untouched (bit-identical)
    for (bad_near, bad_far) in [(f32::NAN, 100.0), (0.0, 100.0), (10.0, 5.0), (1e25, 2e25)] {
        let mut untouched = base_rgba.clone();
        let bad_cam = Camera3D {
            near: bad_near,
            far: bad_far,
            ..cam_ok
        };
        let valid_dof = DepthOfFieldConfig {
            enabled: true,
            focus_distance: 5.0,
            focus_range: 1.2,
            blur_radius: 8.0,
            auto_focus_subject: false,
        };
        apply_depth_of_field_rgba(
            &mut untouched,
            &ndc_depth,
            w,
            h,
            (0, w, 0, h),
            &bad_cam,
            &valid_dof,
            AlphaMode::Straight,
            false,
        );
        assert_eq!(
            untouched, base_rgba,
            "DoF with invalid near={bad_near}, far={bad_far} must early-return untouched"
        );
    }
}

// ---------------------------------------------------------------------------
// Scenario 4: 3D Keyframe Animation Edge Cases & Continuity
// ---------------------------------------------------------------------------

#[test]
fn s4_animation_handles_non_finite_times_extreme_spans_and_boundaries() {
    // 1. evaluate_easing guards NaN/Inf & invalid CubicBezier control points while preserving finite overshoot.
    let easings = [
        EasingKind::Linear,
        EasingKind::EaseInOut,
        EasingKind::CubicBezier {
            x1: 0.42,
            y1: 0.0,
            x2: 0.58,
            y2: 1.0,
        },
        EasingKind::CubicBezier {
            x1: f32::NAN,
            y1: f32::INFINITY,
            x2: f32::NEG_INFINITY,
            y2: f32::NAN,
        },
    ];
    for e in easings {
        assert_eq!(evaluate_easing(e, f32::NAN), 0.0);
        assert_eq!(evaluate_easing(e, f32::NEG_INFINITY), 0.0);
        assert_eq!(evaluate_easing(e, f32::INFINITY), 1.0);
        let mid = evaluate_easing(e, 0.5);
        assert!(mid.is_finite(), "easing {e:?} at 0.5 returned {mid}");
    }
    let overshoot = evaluate_easing(
        EasingKind::CubicBezier {
            x1: 0.3,
            y1: -0.6,
            x2: 0.7,
            y2: 1.8,
        },
        0.8,
    );
    assert!(
        overshoot > 1.0,
        "finite overshoot CubicBezier must stay un-clamped, got {overshoot}"
    );

    // 2. Non-finite keyframe timestamps must be filtered out instead of breaking sorted.last().
    let base_t = Transform3D {
        position: Vec3::new(9.0, 9.0, 9.0),
        ..Transform3D::default()
    };
    let kfs_with_nan = vec![
        TransformKeyframe {
            time_sec: 2.0,
            transform: Transform3D {
                position: Vec3::new(10.0, 0.0, 0.0),
                ..Transform3D::default()
            },
            easing: EasingKind::Linear,
        },
        TransformKeyframe {
            time_sec: f64::NAN,
            transform: Transform3D {
                position: Vec3::new(f32::NAN, f32::NAN, f32::NAN),
                ..Transform3D::default()
            },
            easing: EasingKind::Linear,
        },
        TransformKeyframe {
            time_sec: 0.0,
            transform: Transform3D {
                position: Vec3::new(0.0, 0.0, 0.0),
                ..Transform3D::default()
            },
            easing: EasingKind::Linear,
        },
    ];
    let after_last = evaluate_transform_at_time(&base_t, &kfs_with_nan, 5.0);
    assert_eq!(after_last.position, Vec3::new(10.0, 0.0, 0.0));
    let at_pos_inf = evaluate_transform_at_time(&base_t, &kfs_with_nan, f64::INFINITY);
    assert_eq!(at_pos_inf.position, Vec3::new(10.0, 0.0, 0.0));
    let at_neg_inf = evaluate_transform_at_time(&base_t, &kfs_with_nan, f64::NEG_INFINITY);
    assert_eq!(at_neg_inf.position, Vec3::new(0.0, 0.0, 0.0));
    let at_nan = evaluate_transform_at_time(&base_t, &kfs_with_nan, f64::NAN);
    assert_eq!(at_nan.position, base_t.position);

    let base_c = Camera3D::default();
    let cam_kfs_nan = vec![
        CameraKeyframe {
            time_sec: 0.0,
            position: Vec3::new(0.0, 0.0, 5.0),
            target: Vec3::ZERO,
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: false,
        },
        CameraKeyframe {
            time_sec: 2.0,
            position: Vec3::new(4.0, 0.0, 5.0),
            target: Vec3::ZERO,
            fov_y_deg: 35.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: false,
        },
        CameraKeyframe {
            time_sec: f64::NAN,
            position: Vec3::new(f32::NAN, 0.0, 0.0),
            target: Vec3::ZERO,
            fov_y_deg: f32::NAN,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: false,
        },
    ];
    let cam_after = evaluate_camera_at_time(&base_c, &cam_kfs_nan, 5.0);
    assert_eq!(cam_after.position, Vec3::new(4.0, 0.0, 5.0));
    assert_eq!(
        evaluate_camera_at_time(&base_c, &cam_kfs_nan, f64::NAN).position,
        base_c.position
    );

    // 3. Extreme span [-f64::MAX, +f64::MAX]: midpoint 0.0 ≈ 0.5 AND 1e308 must NOT produce Inf/Inf = NaN.
    let extreme_t_kfs = vec![
        TransformKeyframe {
            time_sec: -f64::MAX,
            transform: Transform3D {
                position: Vec3::new(0.0, 0.0, 0.0),
                ..Transform3D::default()
            },
            easing: EasingKind::Linear,
        },
        TransformKeyframe {
            time_sec: f64::MAX,
            transform: Transform3D {
                position: Vec3::new(100.0, 0.0, 0.0),
                ..Transform3D::default()
            },
            easing: EasingKind::Linear,
        },
    ];
    let mid_t = evaluate_transform_at_time(&base_t, &extreme_t_kfs, 0.0);
    assert!(
        mid_t.position.x.is_finite() && (mid_t.position.x - 50.0).abs() < 1.0,
        "extreme span midpoint at 0.0 must be ~50.0, got {}",
        mid_t.position.x
    );
    let far_t = evaluate_transform_at_time(&base_t, &extreme_t_kfs, 1e308);
    assert!(
        far_t.position.x.is_finite() && far_t.position.x > 0.0 && far_t.position.x < 100.0,
        "extreme span at 1e308 must be finite in (0, 100), got {}",
        far_t.position.x
    );

    let extreme_c_kfs = vec![
        CameraKeyframe {
            time_sec: -f64::MAX,
            position: Vec3::new(0.0, 0.0, 5.0),
            target: Vec3::ZERO,
            fov_y_deg: 40.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: false,
        },
        CameraKeyframe {
            time_sec: f64::MAX,
            position: Vec3::new(100.0, 0.0, 5.0),
            target: Vec3::ZERO,
            fov_y_deg: 60.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: false,
        },
    ];
    let mid_c = evaluate_camera_at_time(&base_c, &extreme_c_kfs, 0.0);
    assert!(
        mid_c.position.x.is_finite() && (mid_c.position.x - 50.0).abs() < 1.0,
        "extreme camera span midpoint at 0.0 must be ~50.0, got {}",
        mid_c.position.x
    );
    let far_c = evaluate_camera_at_time(&base_c, &extreme_c_kfs, 1e308);
    assert!(
        far_c.position.x.is_finite() && far_c.position.x > 0.0 && far_c.position.x < 100.0,
        "extreme camera span at 1e308 must be finite in (0, 100), got {}",
        far_c.position.x
    );

    // 4. Regression checks: single keyframe, unsorted, duplicate timestamps, hold cut, 0->360 Y rotation.
    let single = vec![kfs_with_nan[0]];
    assert_eq!(
        evaluate_transform_at_time(&base_t, &single, -10.0).position,
        Vec3::new(10.0, 0.0, 0.0)
    );
    assert_eq!(
        evaluate_transform_at_time(&base_t, &single, 10.0).position,
        Vec3::new(10.0, 0.0, 0.0)
    );

    let spin = vec![
        TransformKeyframe {
            time_sec: 0.0,
            transform: Transform3D {
                rotation_deg: Vec3::new(0.0, 0.0, 0.0),
                ..Transform3D::default()
            },
            easing: EasingKind::Linear,
        },
        TransformKeyframe {
            time_sec: 2.0,
            transform: Transform3D {
                rotation_deg: Vec3::new(0.0, 360.0, 0.0),
                ..Transform3D::default()
            },
            easing: EasingKind::Linear,
        },
    ];
    let spin_mid = evaluate_transform_at_time(&base_t, &spin, 1.0);
    assert!(
        (spin_mid.rotation_deg.y - 180.0).abs() < 1e-3,
        "0->360 linear spin must pass through 180deg, got {}",
        spin_mid.rotation_deg.y
    );

    let hold_kfs = vec![
        CameraKeyframe {
            time_sec: 0.0,
            position: Vec3::new(0.0, 0.0, 5.0),
            target: Vec3::ZERO,
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: true,
        },
        CameraKeyframe {
            time_sec: 1.0,
            position: Vec3::new(5.0, 0.0, 0.0),
            target: Vec3::ZERO,
            fov_y_deg: 30.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: false,
        },
    ];
    assert_eq!(
        evaluate_camera_at_time(&base_c, &hold_kfs, 0.999).position,
        Vec3::new(0.0, 0.0, 5.0)
    );
    assert_eq!(
        evaluate_camera_at_time(&base_c, &hold_kfs, 1.0).position,
        Vec3::new(5.0, 0.0, 0.0)
    );

    // Duplicate timestamps contract: transform uses `<= b.time_sec` (first), camera uses `< b.time_sec` (second).
    let dup_t_kfs = vec![
        TransformKeyframe {
            time_sec: 0.0,
            transform: Transform3D {
                position: Vec3::new(0.0, 0.0, 0.0),
                ..Transform3D::default()
            },
            easing: EasingKind::Linear,
        },
        TransformKeyframe {
            time_sec: 1.0,
            transform: Transform3D {
                position: Vec3::new(1.0, 0.0, 0.0),
                ..Transform3D::default()
            },
            easing: EasingKind::Linear,
        },
        TransformKeyframe {
            time_sec: 1.0,
            transform: Transform3D {
                position: Vec3::new(2.0, 0.0, 0.0),
                ..Transform3D::default()
            },
            easing: EasingKind::Linear,
        },
        TransformKeyframe {
            time_sec: 2.0,
            transform: Transform3D {
                position: Vec3::new(3.0, 0.0, 0.0),
                ..Transform3D::default()
            },
            easing: EasingKind::Linear,
        },
    ];
    assert_eq!(
        evaluate_transform_at_time(&base_t, &dup_t_kfs, 1.0).position,
        Vec3::new(1.0, 0.0, 0.0)
    );

    let dup_c_kfs = vec![
        CameraKeyframe {
            time_sec: 0.0,
            position: Vec3::new(0.0, 0.0, 5.0),
            target: Vec3::ZERO,
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: false,
        },
        CameraKeyframe {
            time_sec: 1.0,
            position: Vec3::new(1.0, 0.0, 5.0),
            target: Vec3::ZERO,
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: false,
        },
        CameraKeyframe {
            time_sec: 1.0,
            position: Vec3::new(2.0, 0.0, 5.0),
            target: Vec3::ZERO,
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: false,
        },
        CameraKeyframe {
            time_sec: 2.0,
            position: Vec3::new(3.0, 0.0, 5.0),
            target: Vec3::ZERO,
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: false,
        },
    ];
    assert_eq!(
        evaluate_camera_at_time(&base_c, &dup_c_kfs, 1.0).position,
        Vec3::new(2.0, 0.0, 5.0)
    );
}
