//! 利用者シナリオ: 3Dモデル解析とカラオケ字幕計算の境界値・異常値耐性・仕様整合 (Issue #1135)

use std::cell::Cell;

use serde_json::json;
use shitateya_core::features::scene3d::domain::math::Vec3;
use shitateya_core::features::scene3d::domain::{
    extract_mtl_map_kd_paths, extract_obj_mtllibs, parse_ascii_stl_str, parse_glb_bytes,
    parse_gltf_bytes_with_resolvers, parse_mtl_str, parse_mtl_str_with_textures, parse_obj_str,
    parse_obj_str_with_materials_and_textures, parse_stl_bytes, AlphaMode3D, MeshMaterial3D,
    MeshTexture3D, Scene3DError,
};
use shitateya_core::features::timeline::domain::{
    build_karaoke_subtitle_svg_with_font, build_karaoke_sweep_render_plan,
    build_reframed_sequence_for_variant, composite_karaoke_sweep_frame_rgba,
    evaluate_karaoke_cue_state, subtitle_scale, tokenize_subtitle_for_karaoke, KaraokeMode,
    KaraokeSubtitleSpec, KaraokeSweepLineGeometry, SubtitleCue, SubtitleStyle, TimelineSequence,
    VideoAspectReframeMode, VideoVariantTargetSpec,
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

fn vec3_bytes(verts: &[[f32; 3]]) -> Vec<u8> {
    let mut bin = Vec::with_capacity(verts.len() * 12);
    for v in verts {
        for c in v {
            bin.extend_from_slice(&c.to_le_bytes());
        }
    }
    bin
}

fn vec2_bytes(uvs: &[[f32; 2]]) -> Vec<u8> {
    let mut bin = Vec::with_capacity(uvs.len() * 8);
    for uv in uvs {
        for c in uv {
            bin.extend_from_slice(&c.to_le_bytes());
        }
    }
    bin
}

fn vec4_bytes(cols: &[[f32; 4]]) -> Vec<u8> {
    let mut bin = Vec::with_capacity(cols.len() * 16);
    for col in cols {
        for c in col {
            bin.extend_from_slice(&c.to_le_bytes());
        }
    }
    bin
}

fn minimal_triangle_bin() -> Vec<u8> {
    vec3_bytes(&[[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]])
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

fn valid_1x1_tex() -> MeshTexture3D {
    MeshTexture3D {
        width: 1,
        height: 1,
        pixels: vec![255, 255, 255, 255],
    }
}

fn make_cue(id: &str, start_ms: u32, end_ms: u32, text: &str) -> SubtitleCue {
    SubtitleCue {
        id: id.to_string(),
        start_ms,
        end_ms,
        text: text.to_string(),
        style: SubtitleStyle::default(),
        karaoke: None,
    }
}

fn contains_xml10_forbidden_ctrl(s: &str) -> bool {
    s.chars().any(|ch| {
        let cp = ch as u32;
        matches!(cp, 0x00..=0x08 | 0x0B | 0x0C | 0x0E..=0x1F)
    })
}

fn extract_svg_font_sizes(svg: &str) -> Vec<f64> {
    let needle = r#"font-size=""#;
    let mut out = Vec::new();
    let mut cursor = svg;
    while let Some(pos) = cursor.find(needle) {
        let rest = &cursor[pos + needle.len()..];
        let Some(end) = rest.find('"') else {
            break;
        };
        let val = rest[..end]
            .parse::<f64>()
            .expect("SVG font-size must be a valid finite number");
        assert!(val.is_finite(), "SVG font-size must be finite: {val}");
        out.push(val);
        cursor = &rest[end + 1..];
    }
    out
}

fn vertical_target() -> VideoVariantTargetSpec {
    VideoVariantTargetSpec {
        id: "vertical_9x16".to_string(),
        label: "Vertical 9:16".to_string(),
        width: 1080,
        height: 1920,
        reframe_mode: VideoAspectReframeMode::CoverCrop,
        output_suffix: "9x16".to_string(),
        subtitle_safe_reflow: true,
    }
}

fn build_reframe_sequence(cue: SubtitleCue) -> TimelineSequence {
    let mut seq =
        TimelineSequence::default_studio_layout("proj_qa_1135".to_string(), 1920, 1080, 30);
    seq.tracks[2].subtitle_cues.push(cue);
    seq
}

// ---------------------------------------------------------------------------
// S1. 3D 付属パス・外部 URI のパストラバーサル／危険参照拒否と正常相対パス保持
// ---------------------------------------------------------------------------

#[test]
fn s1_parsers_reject_unsafe_companion_paths_and_uris_while_preserving_safe_relative_paths() {
    let obj_source = "\
mtllib ../secret.mtl
mtllib ..\\secret.mtl
mtllib /etc/passwd.mtl
mtllib \\windows\\win.ini.mtl
mtllib C:\\secret.mtl
mtllib C:/secret.mtl
mtllib file:/etc/passwd.mtl
mtllib file:///etc/passwd.mtl
mtllib http:example.com/a.mtl
mtllib bad\0name.mtl
mtllib bad\tname.mtl
mtllib bad\x1b.mtl
mtllib std.mtl
mtllib sub/mat.mtl
mtllib model..v2.mtl
mtllib prop #2.mtl
mtllib UPPER #3.MTL
mtllib ./local.mtl
";
    assert_eq!(
        extract_obj_mtllibs(obj_source),
        vec![
            "std.mtl",
            "sub/mat.mtl",
            "model..v2.mtl",
            "prop #2.mtl",
            "UPPER #3.MTL",
            "./local.mtl",
        ],
        "OBJ mtllib must reject traversal/absolute/scheme/control paths and keep valid relative paths"
    );

    let mtl_source = "\
newmtl bad_parent
map_Kd textures/../../secret.png
newmtl bad_backslash
map_Kd dir\\..\\secret.png
newmtl bad_abs
map_Kd /etc/passwd.png
newmtl bad_drive
map_Kd C:\\secret.png
newmtl bad_scheme1
map_Kd file:/etc/passwd.png
newmtl bad_scheme2
map_Kd file:///etc/passwd.png
newmtl bad_scheme3
map_Kd http:example.com/a.png
newmtl bad_nul
map_Kd bad\0name.png
newmtl bad_tab
map_Kd bad\tname.png
newmtl bad_esc
map_Kd bad\x1b.png
newmtl ok_double_dot_name
map_Kd model..v2.png
newmtl ok_hash_spaces
map_Kd textures/wood  #2.png
newmtl ok_pack
map_Kd v1.png_pack/glow #4.png
newmtl ok_dot_slash
map_Kd ./emit.png
";
    let map_kd = extract_mtl_map_kd_paths(mtl_source);
    assert_eq!(map_kd.len(), 4, "got unexpected map_kd entries: {map_kd:?}");
    assert_eq!(
        map_kd.get("ok_double_dot_name").map(String::as_str),
        Some("model..v2.png")
    );
    assert_eq!(
        map_kd.get("ok_hash_spaces").map(String::as_str),
        Some("textures/wood  #2.png")
    );
    assert_eq!(
        map_kd.get("ok_pack").map(String::as_str),
        Some("v1.png_pack/glow #4.png")
    );
    assert_eq!(
        map_kd.get("ok_dot_slash").map(String::as_str),
        Some("./emit.png")
    );

    let mut loaded = Vec::new();
    let (_mats, texs) = parse_mtl_str_with_textures(mtl_source, |p| {
        loaded.push(p.to_string());
        Some(valid_1x1_tex())
    });
    assert_eq!(texs.len(), 4);
    assert_eq!(
        loaded,
        vec![
            "./emit.png",
            "model..v2.png",
            "textures/wood  #2.png",
            "v1.png_pack/glow #4.png",
        ]
    );

    // glTF dangerous buffer & image URIs must never invoke resolve_uri.
    let dangerous_uris = [
        "../secret.bin",
        "..%2fsecret.bin",
        "..%2F..%2Fetc%2Fpasswd",
        "..\\secret.bin",
        "/etc/passwd",
        "C:/secret.bin",
        "file:/etc/passwd",
        "http:example.com/a.bin",
        "buf%00.bin",
        "bad%FF%FE.bin",
        "%20/etc/passwd",
        "%20../secret.bin",
        "sub/..%20/secret.bin",
        "%20",
    ];
    let bin = minimal_triangle_bin();
    for bad_uri in dangerous_uris {
        let calls = Cell::new(0usize);
        let buf_json = json!({
            "asset": { "version": "2.0" },
            "buffers": [{ "uri": bad_uri, "byteLength": bin.len() }],
            "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
            "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }]
        })
        .to_string();
        let res = parse_gltf_bytes_with_resolvers(
            buf_json.as_bytes(),
            bad_uri,
            |_u| {
                calls.set(calls.get() + 1);
                Ok(bin.clone())
            },
            |_| None,
        );
        assert!(
            matches!(res, Err(Scene3DError::ParseError(_))),
            "dangerous buffer URI '{bad_uri}' must return ParseError, got {res:?}"
        );
        assert_eq!(
            calls.get(),
            0,
            "resolve_uri must NOT be called for dangerous buffer URI '{bad_uri}'"
        );

        let img_calls = Cell::new(0usize);
        let data_uri = format!(
            "data:application/octet-stream;base64,{}",
            base64_encode(&bin)
        );
        let img_json = json!({
            "asset": { "version": "2.0" },
            "buffers": [{ "uri": data_uri, "byteLength": bin.len() }],
            "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
            "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
            "images": [{ "uri": bad_uri }],
            "textures": [{ "source": 0 }],
            "materials": [{ "pbrMetallicRoughness": { "baseColorTexture": { "index": 0 } } }],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 }, "material": 0 }] }]
        })
        .to_string();
        let mesh = parse_gltf_bytes_with_resolvers(
            img_json.as_bytes(),
            bad_uri,
            |_u| {
                img_calls.set(img_calls.get() + 1);
                Ok(vec![1, 2, 3, 4])
            },
            |_| Some(valid_1x1_tex()),
        )
        .expect("glTF with unsafe image URI safely skips image");
        assert_eq!(
            img_calls.get(),
            0,
            "resolve_uri must NOT be called for dangerous image URI '{bad_uri}'"
        );
        assert!(
            mesh.textures.is_empty(),
            "unsafe image URI '{bad_uri}' must not load texture"
        );
    }

    // Non-regression: safe relative & non-ASCII & data URIs continue to work.
    for safe_uri in ["sub/mesh.bin", "./mesh.bin", "model..v2.bin", "あいう.bin"] {
        let json_str = json!({
            "asset": { "version": "2.0" },
            "buffers": [{ "uri": safe_uri, "byteLength": bin.len() }],
            "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
            "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }]
        })
        .to_string();
        let mesh = parse_gltf_bytes_with_resolvers(
            json_str.as_bytes(),
            "safe",
            |u| {
                assert_eq!(u, safe_uri);
                Ok(bin.clone())
            },
            |_| None,
        )
        .expect("safe relative glTF URI should parse");
        assert_eq!(mesh.triangle_count(), 1);
    }
}

// ---------------------------------------------------------------------------
// S2. 3D 形式パーサの制御文字名防御・極大座標法線・極大負行列巻き順・-0.0 正規化
// ---------------------------------------------------------------------------

#[test]
fn s2_parsers_sanitize_control_names_use_f64_normals_winding_and_normalize_neg_zero() {
    // 1. Control characters in OBJ / glTF names and explicit first-name pinning.
    let obj_ctrl = "o Bad\x07Name\ng GoodName\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";
    assert_eq!(
        parse_obj_str(obj_ctrl, "fallback").expect("obj").name,
        "GoodName"
    );
    let obj_all_ctrl = "o Bad\x07Name\ng Bad\x1bName\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";
    assert_eq!(
        parse_obj_str(obj_all_ctrl, "fallback").expect("obj").name,
        "fallback"
    );
    let obj_pin_default = "o fallback\ng LaterName\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";
    assert_eq!(
        parse_obj_str(obj_pin_default, "fallback")
            .expect("obj")
            .name,
        "fallback",
        "explicitly declaring default_name first must not be overwritten by later g/o"
    );

    let bin = minimal_triangle_bin();
    let gltf_node_fallback = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": [{ "name": "ValidNode", "mesh": 0 }],
        "buffers": [{ "byteLength": bin.len() }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "name": "Bad\u{0000}Name", "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    })
    .to_string();
    assert_eq!(
        parse_glb_bytes(&pack_glb(&gltf_node_fallback, &bin), "fallback")
            .expect("glb node fallback")
            .name,
        "ValidNode"
    );
    let gltf_both_ctrl = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": [{ "name": "Bad\nName", "mesh": 0 }],
        "buffers": [{ "byteLength": bin.len() }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "name": "Bad\u{0000}Name", "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    })
    .to_string();
    assert_eq!(
        parse_glb_bytes(&pack_glb(&gltf_both_ctrl, &bin), "fallback")
            .expect("glb fallback")
            .name,
        "fallback"
    );

    // 2. Huge 1e20 non-degenerate XZ triangle (exact normal +Y) across OBJ, Binary STL, ASCII STL, glTF.
    let obj_huge = "v 0 0 0\nv 0 0 1e20\nv 1e20 0 0\nf 1 2 3\n";
    let m_obj_huge = parse_obj_str(obj_huge, "huge_obj").expect("huge obj");
    for v in &m_obj_huge.vertices {
        assert!(
            v.normal.is_finite() && (v.normal.length() - 1.0).abs() < 1e-4 && v.normal.y > 0.99,
            "OBJ huge triangle must compute +Y normal in f64, got {:?}",
            v.normal
        );
    }

    let huge_tri_verts = [
        Vec3::ZERO,
        Vec3::new(0.0, 0.0, 1e20),
        Vec3::new(1e20, 0.0, 0.0),
    ];
    let bstl_huge = build_binary_stl(&[(Vec3::UNIT_Z, huge_tri_verts)]);
    let m_bstl_huge = parse_stl_bytes(&bstl_huge, "huge_bstl").expect("huge bstl");
    for v in &m_bstl_huge.vertices {
        assert!(
            v.normal.is_finite() && (v.normal.length() - 1.0).abs() < 1e-4 && v.normal.y > 0.99,
            "Binary STL huge triangle must compute +Y normal in f64, got {:?}",
            v.normal
        );
    }

    let astl_huge = "\
solid HugeAsc
  facet normal 0 0 1
    outer loop
      vertex 0 0 0
      vertex 0 0 1e20
      vertex 1e20 0 0
    endloop
  endfacet
endsolid HugeAsc
";
    let m_astl_huge = parse_ascii_stl_str(astl_huge, "huge_astl").expect("huge astl");
    for v in &m_astl_huge.vertices {
        assert!(
            v.normal.is_finite() && (v.normal.length() - 1.0).abs() < 1e-4 && v.normal.y > 0.99,
            "ASCII STL huge triangle must compute +Y normal in f64, got {:?}",
            v.normal
        );
    }

    let gltf_huge_bin = vec3_bytes(&[[0.0, 0.0, 0.0], [0.0, 0.0, 1e20], [1e20, 0.0, 0.0]]);
    let gltf_huge_json = json!({
        "asset": { "version": "2.0" },
        "buffers": [{ "byteLength": gltf_huge_bin.len() }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    })
    .to_string();
    let m_gltf_huge =
        parse_glb_bytes(&pack_glb(&gltf_huge_json, &gltf_huge_bin), "huge_gltf").expect("glb");
    for v in &m_gltf_huge.vertices {
        assert!(
            v.normal.is_finite() && (v.normal.length() - 1.0).abs() < 1e-4 && v.normal.y > 0.99,
            "glTF huge triangle without NORMAL must compute +Y normal in f64, got {:?}",
            v.normal
        );
    }

    // 3. glTF negative determinant matrix where f32 computes Inf - Inf = NaN (exact det = -1e60 < 0).
    let neg_mat_json = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": [{
            "mesh": 0,
            "matrix": [
                1e20, 1e20, 0.0, 0.0,
                2e20, 1e20, 0.0, 0.0,
                0.0,  0.0,  1e20, 0.0,
                0.0,  0.0,  0.0, 1.0
            ]
        }],
        "buffers": [{ "byteLength": bin.len() }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    })
    .to_string();
    let neg_mesh = parse_glb_bytes(&pack_glb(&neg_mat_json, &bin), "neg_det").expect("neg det");
    assert_eq!(
        neg_mesh.indices,
        vec![0, 2, 1],
        "negative huge matrix (f32 det NaN, f64 det -1e60) must flip triangle winding"
    );

    // 4. -0.0 normalization in MTL (isolated materials) and glTF material / COLOR_0.
    let mtl_neg_zero = "\
newmtl m_kd
Kd -0.0 -0.0 -0.0
newmtl m_ke
Ke -0.0 -0.0 -0.0
newmtl m_d
d -0.0
newmtl m_pm
Pm -0.0
newmtl m_tr
Tr -0.0
newmtl m_pr
Pr -0.0
newmtl m_ns
Ns -0.0
";
    let mats = parse_mtl_str(mtl_neg_zero);
    let m_kd = mats.get("m_kd").expect("m_kd");
    assert!(
        m_kd.base_color.r.is_sign_positive()
            && m_kd.base_color.g.is_sign_positive()
            && m_kd.base_color.b.is_sign_positive()
    );
    let m_ke = mats.get("m_ke").expect("m_ke");
    assert!(
        m_ke.emissive.r.is_sign_positive()
            && m_ke.emissive.g.is_sign_positive()
            && m_ke.emissive.b.is_sign_positive()
            && m_ke.emissive_factor.iter().all(|v| v.is_sign_positive())
    );
    let m_d = mats.get("m_d").expect("m_d");
    assert!(m_d.base_color.a == 0.0 && m_d.base_color.a.is_sign_positive());
    let m_pm = mats.get("m_pm").expect("m_pm");
    assert!(m_pm.metallic == 0.0 && m_pm.metallic.is_sign_positive());
    assert_eq!(mats.get("m_tr").expect("m_tr").base_color.a, 1.0);
    assert!((mats.get("m_pr").expect("m_pr").roughness - 0.04).abs() < 1e-6);
    assert!((mats.get("m_ns").expect("m_ns").roughness - 0.95).abs() < 1e-6);

    let mut nz_bin = bin.clone();
    let col_off = nz_bin.len();
    nz_bin.extend_from_slice(&vec4_bytes(&[
        [-0.0, -0.0, -0.0, -0.0],
        [-0.0, -0.0, -0.0, -0.0],
        [-0.0, -0.0, -0.0, -0.0],
    ]));
    // Use serde_json RawValue via raw string to preserve literal `-0.0` in JSON.
    let nz_json = format!(
        r#"{{
            "asset": {{ "version": "2.0" }},
            "buffers": [{{ "byteLength": {} }}],
            "bufferViews": [
                {{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }},
                {{ "buffer": 0, "byteOffset": {col_off}, "byteLength": 48 }}
            ],
            "accessors": [
                {{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }},
                {{ "bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC4" }}
            ],
            "materials": [{{
                "pbrMetallicRoughness": {{
                    "baseColorFactor": [-0.0, -0.0, -0.0, -0.0],
                    "metallicFactor": -0.0,
                    "roughnessFactor": -0.0
                }},
                "emissiveFactor": [-0.0, -0.0, -0.0],
                "alphaMode": "MASK",
                "alphaCutoff": -0.0
            }}],
            "meshes": [{{ "primitives": [{{ "attributes": {{ "POSITION": 0, "COLOR_0": 1 }}, "material": 0 }}] }}]
        }}"#,
        nz_bin.len()
    );
    let nz_mesh = parse_glb_bytes(&pack_glb(&nz_json, &nz_bin), "nz_glb").expect("nz glb");
    let gm = &nz_mesh.materials[0];
    assert!(
        gm.base_color.r.is_sign_positive()
            && gm.base_color.g.is_sign_positive()
            && gm.base_color.b.is_sign_positive()
            && gm.base_color.a.is_sign_positive()
            && gm.metallic.is_sign_positive()
            && gm.roughness.is_sign_positive()
            && gm.emissive.r.is_sign_positive()
            && gm.emissive.g.is_sign_positive()
            && gm.emissive.b.is_sign_positive()
            && gm.emissive_factor.iter().all(|v| v.is_sign_positive())
    );
    match gm.alpha_mode {
        AlphaMode3D::Mask(c) => assert!(c == 0.0 && c.is_sign_positive()),
        other => panic!("expected Mask(0.0), got {other:?}"),
    }
    for v in &nz_mesh.vertices {
        assert!(
            v.color.r.is_sign_positive()
                && v.color.g.is_sign_positive()
                && v.color.b.is_sign_positive()
                && v.color.a.is_sign_positive()
        );
    }
}

// ---------------------------------------------------------------------------
// S3. glTF 2.0 / GLB 仕様整合・サイレント欠損防止・OBJ 未検証テクスチャ防御
// ---------------------------------------------------------------------------

#[test]
fn s3_gltf_spec_validation_and_obj_invalid_texture_isolation() {
    let bin = minimal_triangle_bin();

    // 1. GLB buffers[1] with uri: None must not silently alias BIN chunk.
    let multi_bin_json = json!({
        "asset": { "version": "2.0" },
        "buffers": [{ "byteLength": bin.len() }, { "byteLength": bin.len() }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    })
    .to_string();
    assert!(matches!(
        parse_glb_bytes(&pack_glb(&multi_bin_json, &bin), "multi_bin"),
        Err(Scene3DError::ParseError(_))
    ));

    // 2. Out-of-bounds scene index must return ParseError (both with and without nodes).
    let bad_scene_json = json!({
        "asset": { "version": "2.0" },
        "scene": 5,
        "scenes": [{ "nodes": [0] }],
        "nodes": [{ "mesh": 0 }],
        "buffers": [{ "byteLength": bin.len() }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    })
    .to_string();
    assert!(matches!(
        parse_glb_bytes(&pack_glb(&bad_scene_json, &bin), "bad_scene"),
        Err(Scene3DError::ParseError(_))
    ));
    let bad_scene_no_nodes_json = json!({
        "asset": { "version": "2.0" },
        "scene": 5,
        "scenes": [],
        "buffers": [{ "byteLength": bin.len() }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    })
    .to_string();
    assert!(matches!(
        parse_glb_bytes(&pack_glb(&bad_scene_no_nodes_json, &bin), "bad_scene_empty"),
        Err(Scene3DError::ParseError(_))
    ));

    // 3. Attribute count mismatch (NORMAL / TEXCOORD_0 / COLOR_0 shorter or longer than POSITION).
    for (attr, attr_type, attr_count, extra_bytes) in [
        (
            "NORMAL",
            "VEC3",
            2usize,
            vec3_bytes(&[[0.0, 0.0, 1.0], [0.0, 0.0, 1.0]]),
        ),
        (
            "NORMAL",
            "VEC3",
            4usize,
            vec3_bytes(&[
                [0.0, 0.0, 1.0],
                [0.0, 0.0, 1.0],
                [0.0, 0.0, 1.0],
                [0.0, 0.0, 1.0],
            ]),
        ),
        (
            "TEXCOORD_0",
            "VEC2",
            2usize,
            vec2_bytes(&[[0.0, 0.0], [1.0, 0.0]]),
        ),
        (
            "TEXCOORD_0",
            "VEC2",
            4usize,
            vec2_bytes(&[[0.0, 0.0], [1.0, 0.0], [0.0, 1.0], [1.0, 1.0]]),
        ),
        (
            "COLOR_0",
            "VEC4",
            2usize,
            vec4_bytes(&[[1.0, 1.0, 1.0, 1.0], [1.0, 1.0, 1.0, 1.0]]),
        ),
        (
            "COLOR_0",
            "VEC4",
            4usize,
            vec4_bytes(&[
                [1.0, 1.0, 1.0, 1.0],
                [1.0, 1.0, 1.0, 1.0],
                [1.0, 1.0, 1.0, 1.0],
                [1.0, 1.0, 1.0, 1.0],
            ]),
        ),
    ] {
        let mut abin = bin.clone();
        let off = abin.len();
        abin.extend_from_slice(&extra_bytes);
        let mut attrs = serde_json::Map::new();
        attrs.insert("POSITION".to_string(), json!(0));
        attrs.insert(attr.to_string(), json!(1));
        let json_str = json!({
            "asset": { "version": "2.0" },
            "buffers": [{ "byteLength": abin.len() }],
            "bufferViews": [
                { "buffer": 0, "byteOffset": 0, "byteLength": 36 },
                { "buffer": 0, "byteOffset": off, "byteLength": extra_bytes.len() }
            ],
            "accessors": [
                { "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" },
                { "bufferView": 1, "componentType": 5126, "count": attr_count, "type": attr_type }
            ],
            "meshes": [{ "primitives": [{ "attributes": attrs }] }]
        })
        .to_string();
        assert!(
            matches!(
                parse_glb_bytes(&pack_glb(&json_str, &abin), "mismatch"),
                Err(Scene3DError::ParseError(_))
            ),
            "attribute {attr} count={attr_count} mismatch vs POSITION count=3 must return ParseError"
        );
    }

    // 4. Out-of-bounds primitive material index must return ParseError.
    let bad_mat_json = json!({
        "asset": { "version": "2.0" },
        "buffers": [{ "byteLength": bin.len() }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 }, "material": 99 }] }]
    })
    .to_string();
    assert!(matches!(
        parse_glb_bytes(&pack_glb(&bad_mat_json, &bin), "bad_mat"),
        Err(Scene3DError::ParseError(_))
    ));

    // 5. TRIANGLES primitive index count not divisible by 3 must return ParseError.
    let mut idx_bin = bin.clone();
    let idx_off = idx_bin.len();
    for i in [0_u16, 1, 2, 0] {
        idx_bin.extend_from_slice(&i.to_le_bytes());
    }
    let bad_idx_count_json = json!({
        "asset": { "version": "2.0" },
        "buffers": [{ "byteLength": idx_bin.len() }],
        "bufferViews": [
            { "buffer": 0, "byteOffset": 0, "byteLength": 36 },
            { "buffer": 0, "byteOffset": idx_off, "byteLength": 8 }
        ],
        "accessors": [
            { "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" },
            { "bufferView": 1, "componentType": 5123, "count": 4, "type": "SCALAR" }
        ],
        "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 }, "indices": 1, "mode": 4 }] }]
    })
    .to_string();
    assert!(matches!(
        parse_glb_bytes(&pack_glb(&bad_idx_count_json, &idx_bin), "bad_idx_count"),
        Err(Scene3DError::ParseError(_))
    ));

    // 6. OBJ with one invalid texture and one valid texture isolates invalid texture and remaps valid to Some(0).
    let mut mtl_mats = std::collections::BTreeMap::new();
    mtl_mats.insert(
        "mat_bad".to_string(),
        MeshMaterial3D {
            base_color_texture: Some(0),
            ..MeshMaterial3D::default()
        },
    );
    mtl_mats.insert(
        "mat_good".to_string(),
        MeshMaterial3D {
            base_color_texture: Some(1),
            ..MeshMaterial3D::default()
        },
    );
    let invalid_tex = MeshTexture3D {
        width: 1,
        height: 1,
        pixels: vec![255],
    };
    let textures = vec![invalid_tex, valid_1x1_tex()];
    let obj_mixed_tex = "\
v 0 0 0
v 1 0 0
v 0 1 0
v 1 1 0
usemtl mat_bad
f 1 2 3
usemtl mat_good
f 2 4 3
";
    let mesh =
        parse_obj_str_with_materials_and_textures(obj_mixed_tex, "mixed_tex", &mtl_mats, &textures)
            .expect("invalid OBJ texture should be stripped without failing mesh load");
    mesh.validate().expect("resulting mesh must be valid");
    assert_eq!(mesh.textures.len(), 1);
    assert_eq!(mesh.materials.len(), 2);
    assert_eq!(mesh.materials[0].base_color_texture, None);
    assert_eq!(mesh.materials[1].base_color_texture, Some(0));
}

// ---------------------------------------------------------------------------
// S4. カラオケ字幕の XML 1.0 制御文字除去・-0.0 正規化・is_active・font_size クランプ
// ---------------------------------------------------------------------------

#[test]
fn s4_karaoke_strips_xml_control_chars_normalizes_neg_zero_is_active_and_clamps_font_size() {
    let dirty_text = "今\u{0000}日\u{0007}|は\u{0008}\u{000B}晴\u{000C}れ\u{001B}た\u{001F}";
    let dirty_font = "Sa\u{0000}n\u{0007}s\u{001B}";
    let cue = make_cue("k_xml", 0, 2_000, dirty_text);

    for mode in [
        KaraokeMode::Off,
        KaraokeMode::Word,
        KaraokeMode::Char,
        KaraokeMode::Sweep,
    ] {
        let spec = KaraokeSubtitleSpec {
            karaoke_mode: mode,
            ..KaraokeSubtitleSpec::default()
        };
        let svg =
            build_karaoke_subtitle_svg_with_font(&cue, &spec, 1_000, 1280, 720, dirty_font, 700);
        assert!(
            !contains_xml10_forbidden_ctrl(&svg),
            "mode={mode:?}: SVG must not contain XML 1.0 forbidden control chars"
        );
        assert!(svg.contains("Sans"), "sanitized font name must be retained");
        assert!(svg.contains("晴"), "visible lyrics must be retained");
        if mode == KaraokeMode::Sweep {
            let plan = build_karaoke_sweep_render_plan(&cue, &spec, 1280, 720, dirty_font, 700);
            assert!(!contains_xml10_forbidden_ctrl(&plan.base_svg));
            assert!(!contains_xml10_forbidden_ctrl(&plan.highlight_svg));
        }
    }

    // -0.0 inputs across all 4 modes must not emit "-0.0" in SVG.
    let mut nz_cue = make_cue("k_nz", 0, 2_000, "今日|も|晴れた");
    nz_cue.style.offset_x = -0.0;
    nz_cue.style.offset_y = -0.0;
    nz_cue.style.outline_width = -0.0;
    nz_cue.style.background_opacity = -0.0;
    nz_cue.style.letter_spacing = -0.0;
    for mode in [
        KaraokeMode::Off,
        KaraokeMode::Word,
        KaraokeMode::Char,
        KaraokeMode::Sweep,
    ] {
        let spec = KaraokeSubtitleSpec {
            karaoke_mode: mode,
            letter_spacing_em: -0.0,
            active_pill_opacity: -0.0,
            unreached_opacity: -0.0,
            ..KaraokeSubtitleSpec::default()
        };
        let svg =
            build_karaoke_subtitle_svg_with_font(&nz_cue, &spec, 1_000, 1280, 720, "Sans", 700);
        assert!(
            !svg.contains("-0.0"),
            "mode={mode:?}: SVG must not contain '-0.0': {svg}"
        );
    }

    // is_active() rejects non-finite letter_spacing_em.
    for bad in [f64::INFINITY, f64::NEG_INFINITY, f64::NAN] {
        let spec = KaraokeSubtitleSpec {
            karaoke_mode: KaraokeMode::Off,
            letter_spacing_em: bad,
            ..KaraokeSubtitleSpec::default()
        };
        assert!(
            !spec.is_active(),
            "Off spec with non-finite letter_spacing_em={bad} must not be active"
        );
    }
    let active_ls = KaraokeSubtitleSpec {
        karaoke_mode: KaraokeMode::Off,
        letter_spacing_em: 0.05,
        ..KaraokeSubtitleSpec::default()
    };
    assert!(active_ls.is_active());

    // Extreme font_size (0 and u32::MAX) clamped cleanly across all 4 modes + active_scale.
    let (w, h) = (1280_u32, 720_u32);
    let scale = subtitle_scale(w, h);
    let min_fs = 8.0 * scale - 0.02;
    let max_base_fs = 240.0 * scale + 0.02;
    for raw_fs in [0_u32, u32::MAX] {
        for mode in [
            KaraokeMode::Off,
            KaraokeMode::Word,
            KaraokeMode::Char,
            KaraokeMode::Sweep,
        ] {
            for active_scale in [1.05_f64, 1.25_f64] {
                let mut fc = make_cue("k_fs", 0, 2_000, "今日|も|晴れた");
                fc.style.font_size = raw_fs;
                let spec = KaraokeSubtitleSpec {
                    karaoke_mode: mode,
                    active_scale,
                    ..KaraokeSubtitleSpec::default()
                };
                let svg =
                    build_karaoke_subtitle_svg_with_font(&fc, &spec, 1_000, w, h, "Sans", 700);
                let sizes = extract_svg_font_sizes(&svg);
                assert!(!sizes.is_empty(), "mode={mode:?} must emit font-size");
                let max_allowed = if matches!(mode, KaraokeMode::Word | KaraokeMode::Char) {
                    240.0 * scale * active_scale + 0.02
                } else {
                    max_base_fs
                };
                for fs in sizes {
                    assert!(
                        (min_fs..=max_allowed).contains(&fs),
                        "mode={mode:?} raw_fs={raw_fs} active_scale={active_scale}: font-size {fs} out of [{min_fs}, {max_allowed}]"
                    );
                }
                if mode == KaraokeMode::Sweep {
                    let plan = build_karaoke_sweep_render_plan(&fc, &spec, w, h, "Sans", 700);
                    for s in extract_svg_font_sizes(&plan.base_svg)
                        .into_iter()
                        .chain(extract_svg_font_sizes(&plan.highlight_svg))
                    {
                        assert!(
                            (min_fs..=max_base_fs).contains(&s),
                            "sweep plan font-size {s} out of [{min_fs}, {max_base_fs}]"
                        );
                    }
                }

                // Public reframe entry keeps font_size within [8, 240].
                fc.karaoke = Some(spec);
                let seq = build_reframe_sequence(fc);
                let reframed = build_reframed_sequence_for_variant(&seq, &vertical_target());
                let out_fs = reframed.tracks[2].subtitle_cues[0].style.font_size;
                assert!((8..=240).contains(&out_fs), "reframed font_size={out_fs}");
            }
        }
    }
}

// ---------------------------------------------------------------------------
// S5. カラオケ再分割重み安全性・Sweep 極端座標・u32::MAX 整合・連続開き括弧
// ---------------------------------------------------------------------------

#[test]
fn s5_karaoke_reflow_weights_sweep_extreme_coords_max_time_and_nested_brackets() {
    // 1A. Step 3 split with abnormal custom_token_weights.
    let long_tok = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789".repeat(3);
    let mut cue_a = make_cue("k_wa", 0, 5_000, &format!("{long_tok}|二|三|四|五"));
    cue_a.style.font_size = 48;
    cue_a.karaoke = Some(KaraokeSubtitleSpec {
        karaoke_mode: KaraokeMode::Word,
        custom_token_weights: Some(vec![100.0, f64::NAN, -5.0, f64::INFINITY, 0.0]),
        ..KaraokeSubtitleSpec::default()
    });
    let seq_a = build_reframe_sequence(cue_a);
    let reframed_a = build_reframed_sequence_for_variant(&seq_a, &vertical_target());
    let out_cue_a = &reframed_a.tracks[2].subtitle_cues[0];
    let out_w_a = out_cue_a
        .karaoke
        .as_ref()
        .and_then(|k| k.custom_token_weights.as_ref())
        .expect("weights preserved");
    assert!(
        out_w_a.len() > 5,
        "expected long token to trigger Step 3 split (got {} weights)",
        out_w_a.len()
    );
    for &w in out_w_a {
        assert!(
            w.is_finite() && (0.1..=20.0).contains(&w),
            "reframed weight {w} must be finite within [0.1, 20.0]"
        );
    }
    let split_prefix_len = out_w_a.len() - 4;
    let split_sum: f64 = out_w_a[..split_prefix_len].iter().sum();
    assert!(
        split_sum <= 20.0 + 1e-6,
        "split weights for clamped 100.0 token must not inflate above 20.0 (got {split_sum})"
    );
    for &tail_w in &out_w_a[split_prefix_len..] {
        assert!(
            (0.5..=20.0).contains(&tail_w),
            "unsplit invalid weight must fall back to default weight in [0.5, 20.0] (got {tail_w})"
        );
    }

    // 1B. Short custom_token_weights where orig_w == None gets split into >20 char chunk.
    let long_ascii = "A".repeat(160);
    let mut cue_b = make_cue("k_wb", 0, 5_000, &format!("一|{long_ascii}"));
    cue_b.style.font_size = 48;
    cue_b.karaoke = Some(KaraokeSubtitleSpec {
        karaoke_mode: KaraokeMode::Word,
        custom_token_weights: Some(vec![1.5]),
        ..KaraokeSubtitleSpec::default()
    });
    let seq_b = build_reframe_sequence(cue_b);
    let reframed_b = build_reframed_sequence_for_variant(&seq_b, &vertical_target());
    let out_w_b = reframed_b.tracks[2].subtitle_cues[0]
        .karaoke
        .as_ref()
        .and_then(|k| k.custom_token_weights.as_ref())
        .expect("weights present");
    assert!(
        out_w_b.len() > 2,
        "expected pattern B long token to split in Step 3 (got {} weights)",
        out_w_b.len()
    );
    assert_eq!(out_w_b[0], 1.5, "first weight must be preserved");
    for &w in out_w_b {
        assert!(
            w.is_finite() && (0.1..=20.0).contains(&w),
            "pattern B weight {w} must be finite within [0.1, 20.0]"
        );
    }

    // 2. composite_karaoke_sweep_frame_rgba extreme finite coords & tight inverted rects.
    let w = 8_u32;
    let h = 2_u32;
    let base = vec![10_u8; (w * h * 4) as usize];
    let hi = vec![240_u8; (w * h * 4) as usize];
    let mut out = vec![0_u8; base.len()];

    let extreme_line = KaraokeSweepLineGeometry {
        line_index: 0,
        start_ms: 0,
        end_ms: 1_000,
        left_x: -1e308,
        right_x: 1e308,
        top_y: 0.0,
        bottom_y: 2.0,
    };
    composite_karaoke_sweep_frame_rgba(&base, &hi, w, h, &[extreme_line], 500, &mut out);
    assert_eq!(
        out, base,
        "extreme -1e308..1e308 at progress=0.5 must compute sweep_x=0.0 and keep base_rgba"
    );

    for (lx, rx) in [(1e308, -1e308), (4.9, 4.1)] {
        let inv = KaraokeSweepLineGeometry {
            line_index: 0,
            start_ms: 0,
            end_ms: 1_000,
            left_x: lx,
            right_x: rx,
            top_y: 0.0,
            bottom_y: 2.0,
        };
        composite_karaoke_sweep_frame_rgba(&base, &hi, w, h, &[inv], 500, &mut out);
        assert_eq!(
            out, base,
            "inverted rect ({lx}..{rx}) at progress=0.5 must not draw any highlight pixels"
        );
    }

    let overhang = KaraokeSweepLineGeometry {
        line_index: 0,
        start_ms: 0,
        end_ms: 1_000,
        left_x: -4.0,
        right_x: 4.0,
        top_y: 0.0,
        bottom_y: 2.0,
    };
    composite_karaoke_sweep_frame_rgba(&base, &hi, w, h, &[overhang], 500, &mut out);
    assert_eq!(out[0], 10, "px(0,0) must remain base_rgba (sweep_x == 0.0)");
    assert_eq!(out[4], 10, "px(1,0) must remain base_rgba (sweep_x == 0.0)");

    // 3. start_ms == end_ms == u32::MAX && playhead_ms == u32::MAX -> cue_progress & sweep_progress == 1.0.
    let max_cue = make_cue("k_max_eq", u32::MAX, u32::MAX, "今日|も|晴れた");
    let word_spec = KaraokeSubtitleSpec {
        karaoke_mode: KaraokeMode::Word,
        ..KaraokeSubtitleSpec::default()
    };
    let eval_max = evaluate_karaoke_cue_state(&max_cue, u32::MAX, &word_spec);
    assert_eq!(eval_max.cue_progress, 1.0);
    assert!(eval_max.lines.iter().all(|l| l.sweep_progress == 1.0));

    // Also match Preview/Export in composite_karaoke_sweep_frame_rgba at start_ms == end_ms == u32::MAX.
    let max_line = KaraokeSweepLineGeometry {
        line_index: 0,
        start_ms: u32::MAX,
        end_ms: u32::MAX,
        left_x: 0.0,
        right_x: f64::from(w),
        top_y: 0.0,
        bottom_y: f64::from(h),
    };
    composite_karaoke_sweep_frame_rgba(&base, &hi, w, h, &[max_line], u32::MAX, &mut out);
    assert_eq!(
        out, hi,
        "composite_karaoke_sweep_frame_rgba at start_ms==end_ms==time_ms==u32::MAX must render 100% highlight"
    );

    // Trigger wrap_evaluated_karaoke_lines_for_width definitely into >=2 lines via Sweep SVG.
    let mut long_max_cue = make_cue(
        "k_max_wrap",
        u32::MAX,
        u32::MAX,
        "これはとても長いテスト字幕で必ず複数行に折り返されて二行目以降も検証されます",
    );
    long_max_cue.style.font_size = 80;
    let sweep_spec = KaraokeSubtitleSpec {
        karaoke_mode: KaraokeMode::Sweep,
        ..KaraokeSubtitleSpec::default()
    };
    let sweep_svg = build_karaoke_subtitle_svg_with_font(
        &long_max_cue,
        &sweep_spec,
        u32::MAX,
        320,
        240,
        "Sans",
        700,
    );
    assert!(
        sweep_svg.contains(r#"id="sweep_clip_1""#),
        "long Sweep at u32::MAX must wrap into >=2 lines (got {sweep_svg})"
    );
    let mut clip_count = 0usize;
    let mut rest = sweep_svg.as_str();
    while let Some(pos) = rest.find(r#"<clipPath id="sweep_clip_"#) {
        let after = &rest[pos..];
        let w_pos = after.find(r#"width=""#).expect("clipPath rect width");
        let w_rest = &after[w_pos + r#"width=""#.len()..];
        let w_end = w_rest.find('"').expect("closing quote");
        let clip_w: f64 = w_rest[..w_end].parse().expect("finite clip width");
        assert!(
            clip_w > 0.0,
            "wrapped Sweep clipPath #{clip_count} must have width > 0 at u32::MAX (got {clip_w})"
        );
        clip_count += 1;
        rest = &after[w_pos + w_end..];
    }
    assert!(clip_count >= 2, "expected >=2 clipPaths, got {clip_count}");

    // 4. Consecutive opening brackets must not split into standalone '「' token.
    let bracket_tokens =
        tokenize_subtitle_for_karaoke("「「今日」」", KaraokeMode::Word, 0, 2_000, None);
    assert!(
        !bracket_tokens.iter().any(|t| t.text == "「"),
        "consecutive opening brackets must stay attached to following text: {bracket_tokens:?}"
    );
    assert!(
        bracket_tokens
            .iter()
            .any(|t| t.text.starts_with("「「今日")),
        "expected '「「今日...' token, got {bracket_tokens:?}"
    );
}
