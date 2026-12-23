//! 利用者シナリオ: 3Dモデル形状生成・検証とシーン構成プリセットの境界・数値/文字列安全・後方互換 (Issue #1165)

use std::collections::BTreeMap;

use shitateya_core::features::presets::domain::{
    builtin_scene_composition_presets, find_builtin_scene_preset, is_builtin_scene_preset_id,
    FilmStripEdge, PresetError, SceneCompositionPreset, SceneOverlaySpec, SceneSlotSpec,
    SplitDividerOrientation,
};
use shitateya_core::features::scene3d::domain::math::{ColorRgb, ColorRgba, Vec2, Vec3};
use shitateya_core::features::scene3d::domain::{
    create_cube_mesh, create_cylinder_mesh, create_extruded_text_mesh, create_plane_mesh,
    create_primitive_mesh, create_sphere_mesh, create_torus_mesh, AlphaMode3D, Mesh3D,
    MeshMaterial3D, MeshTexture3D, PrimitiveKind, Scene3DError, Text3DConfig, Vertex3D,
};

const FORBIDDEN_CHARS: &[char] = &[
    '\0', '\x07', '\x1b', '\n', '\r', '\t', '\x7f', '\u{0085}', '\u{2028}', '\u{2029}', '\u{feff}',
];

fn assert_pos_zero_f32(v: f32, label: &str) {
    assert!(v.is_finite(), "{label}: non-finite value {v}");
    assert!(
        v != 0.0 || v.is_sign_positive(),
        "{label}: negative zero detected ({v:?})"
    );
}

fn assert_vec3_pos_zero(v: Vec3, label: &str) {
    assert_pos_zero_f32(v.x, label);
    assert_pos_zero_f32(v.y, label);
    assert_pos_zero_f32(v.z, label);
}

fn assert_vec2_pos_zero(v: Vec2, label: &str) {
    assert_pos_zero_f32(v.x, label);
    assert_pos_zero_f32(v.y, label);
}

fn assert_color_pos_zero(c: ColorRgba, label: &str) {
    assert_pos_zero_f32(c.r, label);
    assert_pos_zero_f32(c.g, label);
    assert_pos_zero_f32(c.b, label);
    assert_pos_zero_f32(c.a, label);
}

fn assert_mesh_vertices_clean(mesh: &Mesh3D, label: &str) {
    for (i, v) in mesh.vertices.iter().enumerate() {
        assert_vec3_pos_zero(v.position, &format!("{label}.v[{i}].pos"));
        assert_vec3_pos_zero(v.normal, &format!("{label}.v[{i}].nrm"));
        assert_vec2_pos_zero(v.uv, &format!("{label}.v[{i}].uv"));
        assert_color_pos_zero(v.color, &format!("{label}.v[{i}].col"));
    }
}

fn assert_triangles_non_degenerate(mesh: &Mesh3D, label: &str) {
    assert!(mesh.indices.len() >= 3 && mesh.indices.len().is_multiple_of(3));
    for (ti, tri) in mesh.indices.as_chunks::<3>().0.iter().enumerate() {
        let p0 = mesh.vertices[tri[0] as usize].position;
        let p1 = mesh.vertices[tri[1] as usize].position;
        let p2 = mesh.vertices[tri[2] as usize].position;
        let e1 = p1 - p0;
        let e2 = p2 - p0;
        let area2 = e1.cross(e2).length();
        assert!(
            area2.is_finite() && area2 > 0.0,
            "{label}.tri[{ti}] is degenerate (2*area={area2:?})"
        );
    }
}

fn make_minimal_triangle_mesh(name: &str) -> Mesh3D {
    Mesh3D::new(
        name,
        vec![
            Vertex3D::new(Vec3::new(0.0, 0.0, 0.0), Vec3::UNIT_Z, Vec2::new(0.0, 0.0)),
            Vertex3D::new(Vec3::new(1.0, 0.0, 0.0), Vec3::UNIT_Z, Vec2::new(1.0, 0.0)),
            Vertex3D::new(Vec3::new(0.0, 1.0, 0.0), Vec3::UNIT_Z, Vec2::new(0.0, 1.0)),
        ],
        vec![0, 1, 2],
    )
}

fn make_minimal_slot(slot_key: &str) -> SceneSlotSpec {
    SceneSlotSpec {
        slot_key: slot_key.to_string(),
        label: "テストスロット".to_string(),
        accepted_kinds: vec!["image".to_string(), "video".to_string()],
        z_order: 0,
        start_offset_ms: 0,
        duration_ms: None,
        fit_mode: Some("cover".to_string()),
        crop: None,
        blend_mode: Some("normal".to_string()),
        pos_x: 0.0,
        pos_y: 0.0,
        scale: 1.0,
        rotation: 0.0,
        opacity: 1.0,
        keyframes: Vec::new(),
        color_grade: None,
        effects: Vec::new(),
        transition_in: Some("fade".to_string()),
        transition_duration_ms: Some(300),
    }
}

fn make_minimal_scene(
    slots: Vec<SceneSlotSpec>,
    overlays: Vec<SceneOverlaySpec>,
) -> SceneCompositionPreset {
    SceneCompositionPreset {
        id: "qa_1165_scene".to_string(),
        name: "境界検証用シーン".to_string(),
        description: "説明文".to_string(),
        is_builtin: false,
        tags: vec!["qa".to_string(), "scene".to_string()],
        default_duration_ms: 4_000,
        slots,
        overlays,
        scene_color_grade: None,
        subtitle_default: None,
    }
}

// ---------------------------------------------------------------------------
// S1. テクスチャ検証・極小負/非有限 UV バイリニアサンプリングと -0.0 ゼロ化
// ---------------------------------------------------------------------------

#[test]
fn s1_mesh_texture_validate_and_f64_bilinear_wrap_precision() {
    // 1. validate(): zero dimensions, overflow, buffer length mismatch
    for bad in [
        MeshTexture3D {
            width: 0,
            height: 2,
            pixels: Vec::new(),
        },
        MeshTexture3D {
            width: 2,
            height: 0,
            pixels: Vec::new(),
        },
        MeshTexture3D {
            width: u32::MAX,
            height: u32::MAX,
            pixels: Vec::new(),
        },
        MeshTexture3D {
            width: 2,
            height: 2,
            pixels: vec![0; 15],
        },
    ] {
        assert!(matches!(
            bad.validate(),
            Err(Scene3DError::InvalidConfig(_))
        ));
    }

    // 2. Pre-condition confirming f32 wraps -1e-8 to 1.0_f32
    let tiny_neg = -1e-8_f32;
    assert_eq!(tiny_neg - tiny_neg.floor(), 1.0_f32);

    // Wide 4096x1 texture: pixel 0 = red, pixel 4095 = blue
    let w = 4096_u32;
    let mut wide_px = vec![0_u8; (w as usize) * 4];
    wide_px[0] = 255;
    wide_px[3] = 255;
    let last = ((w - 1) as usize) * 4;
    wide_px[last + 2] = 255;
    wide_px[last + 3] = 255;
    let wide_tex = MeshTexture3D {
        width: w,
        height: 1,
        pixels: wide_px,
    };
    wide_tex.validate().expect("wide texture valid");

    let sampled_tiny_neg = wide_tex.sample_bilinear(Vec2::new(tiny_neg, 0.0));
    assert_color_pos_zero(sampled_tiny_neg, "wide_tiny_neg");
    assert!(
        sampled_tiny_neg.b > sampled_tiny_neg.r,
        "f64 wrap of -1e-8 on width=4096 must favor last pixel (blue) over pixel 0 (red), got {sampled_tiny_neg:?}"
    );

    // Sub-ulp negative values that even round to 1.0 in f64 must clamp safely to 0.0
    let zero_sample = wide_tex.sample_bilinear(Vec2::new(0.0, 0.0));
    for uv in [
        Vec2::new(-1e-17_f32, 0.0),
        Vec2::new(-f32::from_bits(1), -f32::from_bits(1)),
    ] {
        let s = wide_tex.sample_bilinear(uv);
        assert_color_pos_zero(s, "sub_ulp_neg");
        assert_eq!(s, zero_sample);
    }

    // 3. 2x2 texture: non-finite, extreme finite, periodic wrap, short/zero fallback
    let tex2 = MeshTexture3D {
        width: 2,
        height: 2,
        pixels: vec![
            255, 0, 0, 255, // (0,0) red
            0, 255, 0, 255, // (1,0) green
            0, 0, 255, 255, // (0,1) blue
            255, 255, 0, 255, // (1,1) yellow
        ],
    };
    tex2.validate().expect("2x2 valid");
    for uv in [
        Vec2::new(f32::NAN, f32::INFINITY),
        Vec2::new(f32::NEG_INFINITY, -0.0_f32),
        Vec2::new(f32::MAX, -f32::MAX),
        Vec2::new(1e30_f32, -1e30_f32),
        Vec2::new(0.25, 0.25),
        Vec2::new(1.25, -0.75),
    ] {
        let c = tex2.sample_bilinear(uv);
        assert_color_pos_zero(c, "tex2_sample");
        assert!((0.0..=1.0).contains(&c.r));
        assert!((0.0..=1.0).contains(&c.g));
        assert!((0.0..=1.0).contains(&c.b));
        assert!((0.0..=1.0).contains(&c.a));
    }
    assert_eq!(
        tex2.sample_bilinear(Vec2::new(0.25, 0.25)),
        tex2.sample_bilinear(Vec2::new(1.25, -0.75))
    );

    let short = MeshTexture3D {
        width: 2,
        height: 2,
        pixels: vec![0; 4],
    };
    assert_eq!(short.sample_bilinear(Vec2::new(0.5, 0.5)), ColorRgba::WHITE);
    let zero_w = MeshTexture3D {
        width: 0,
        height: 2,
        pixels: Vec::new(),
    };
    assert_eq!(
        zero_w.sample_bilinear(Vec2::new(0.5, 0.5)),
        ColorRgba::WHITE
    );
}

// ---------------------------------------------------------------------------
// S2. 材質・頂点・名前検証の負色拒否・制御文字拒否と HDR/既存互換維持
// ---------------------------------------------------------------------------

#[test]
fn s2_material_vertex_name_validation_rejects_negative_colors_and_control_chars() {
    // 1. MeshMaterial3D::validate rejects negative base_color RGB and emissive RGB
    for neg_base in [
        ColorRgba::new(-0.01, 0.5, 0.5, 1.0),
        ColorRgba::new(0.5, -0.01, 0.5, 1.0),
        ColorRgba::new(0.5, 0.5, -0.01, 1.0),
        ColorRgba::new(0.5, 0.5, 0.5, -0.01),
        ColorRgba::new(0.5, 0.5, 0.5, 1.01),
        ColorRgba::new(0.5, 0.5, 0.5, f32::NAN),
        ColorRgba::new(0.5, 0.5, 0.5, f32::INFINITY),
    ] {
        let mat = MeshMaterial3D {
            base_color: neg_base,
            ..MeshMaterial3D::default()
        };
        assert!(
            matches!(mat.validate(0), Err(Scene3DError::InvalidConfig(_))),
            "expected base_color {neg_base:?} rejected"
        );
    }
    for neg_em in [
        ColorRgb::new(-0.01, 0.0, 0.0),
        ColorRgb::new(0.0, -0.01, 0.0),
        ColorRgb::new(0.0, 0.0, -0.01),
        ColorRgb::new(f32::NAN, 0.0, 0.0),
    ] {
        let mat = MeshMaterial3D {
            emissive: neg_em,
            ..MeshMaterial3D::default()
        };
        assert!(
            matches!(mat.validate(0), Err(Scene3DError::InvalidConfig(_))),
            "expected emissive {neg_em:?} rejected"
        );
    }
    for bad_ef in [
        [-0.01, 0.0, 0.0],
        [f32::NAN, 0.0, 0.0],
        [0.0, f32::INFINITY, 0.0],
    ] {
        let mat = MeshMaterial3D {
            emissive_factor: bad_ef,
            ..MeshMaterial3D::default()
        };
        assert!(matches!(
            mat.validate(0),
            Err(Scene3DError::InvalidConfig(_))
        ));
    }
    for bad_scalar in [-0.01_f32, 1.01, f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        let m = MeshMaterial3D {
            metallic: bad_scalar,
            ..MeshMaterial3D::default()
        };
        assert!(matches!(m.validate(0), Err(Scene3DError::InvalidConfig(_))));
        let m = MeshMaterial3D {
            roughness: bad_scalar,
            ..MeshMaterial3D::default()
        };
        assert!(matches!(m.validate(0), Err(Scene3DError::InvalidConfig(_))));
        let m = MeshMaterial3D {
            alpha_mode: AlphaMode3D::Mask(bad_scalar),
            ..MeshMaterial3D::default()
        };
        assert!(matches!(m.validate(0), Err(Scene3DError::InvalidConfig(_))));
    }
    for idx in [0_u32, 1, u32::MAX] {
        let m = MeshMaterial3D {
            base_color_texture: Some(idx),
            ..MeshMaterial3D::default()
        };
        assert!(matches!(m.validate(0), Err(Scene3DError::InvalidConfig(_))));
        let m = MeshMaterial3D {
            emissive_texture: Some(idx),
            ..MeshMaterial3D::default()
        };
        assert!(matches!(m.validate(0), Err(Scene3DError::InvalidConfig(_))));
    }

    // Backward compat: HDR (> 1.0) and -0.0 allowed
    let hdr_mat = MeshMaterial3D {
        base_color: ColorRgba::new(2.5, 1.5, 0.5, 1.0),
        emissive: ColorRgb::new(3.0, -0.0, 0.0),
        emissive_factor: [2.0, 1.0, -0.0],
        metallic: -0.0,
        roughness: -0.0,
        alpha_mode: AlphaMode3D::Mask(-0.0),
        ..MeshMaterial3D::default()
    };
    hdr_mat.validate(0).expect("HDR and -0.0 material allowed");

    // 2. Mesh3D::validate rejects control/invisible chars in name
    for &ch in FORBIDDEN_CHARS {
        let mesh = make_minimal_triangle_mesh(&format!("Mesh{ch}Name"));
        assert!(
            matches!(mesh.validate(), Err(Scene3DError::InvalidConfig(_))),
            "mesh name with {ch:?} must be rejected"
        );
    }

    // Rejects negative v.color and v.color.a > 1.0
    for bad_col in [
        ColorRgba::new(-0.01, 0.5, 0.5, 1.0),
        ColorRgba::new(0.5, -0.01, 0.5, 1.0),
        ColorRgba::new(0.5, 0.5, -0.01, 1.0),
        ColorRgba::new(0.5, 0.5, 0.5, -0.01),
        ColorRgba::new(0.5, 0.5, 0.5, 1.01),
        ColorRgba::new(f32::NAN, 0.0, 0.0, 1.0),
    ] {
        let mut mesh = make_minimal_triangle_mesh("BadVertexColor");
        mesh.vertices[0].color = bad_col;
        assert!(
            matches!(mesh.validate(), Err(Scene3DError::InvalidConfig(_))),
            "vertex color {bad_col:?} must be rejected"
        );
    }

    // Regression: empty vertices, bad index counts, out-of-bounds indices, non-finite coords, triangle_materials
    assert!(matches!(
        Mesh3D::new("Empty", Vec::new(), Vec::new()).validate(),
        Err(Scene3DError::InvalidConfig(_))
    ));
    let mut bad_idx = make_minimal_triangle_mesh("BadIdx");
    bad_idx.indices = vec![0, 1];
    assert!(matches!(
        bad_idx.validate(),
        Err(Scene3DError::InvalidConfig(_))
    ));
    let mut oob_idx = make_minimal_triangle_mesh("OobIdx");
    oob_idx.indices = vec![0, 1, u32::MAX];
    assert!(matches!(
        oob_idx.validate(),
        Err(Scene3DError::InvalidConfig(_))
    ));
    let mut bad_pos = make_minimal_triangle_mesh("BadPos");
    bad_pos.vertices[0].position.x = f32::INFINITY;
    assert!(matches!(
        bad_pos.validate(),
        Err(Scene3DError::InvalidConfig(_))
    ));
    let mut bad_tri_len = make_minimal_triangle_mesh("BadTriLen");
    bad_tri_len.triangle_materials = vec![None, None];
    assert!(matches!(
        bad_tri_len.validate(),
        Err(Scene3DError::InvalidConfig(_))
    ));
    let mut bad_tri_idx = make_minimal_triangle_mesh("BadTriIdx");
    bad_tri_idx.triangle_materials = vec![Some(u32::MAX)];
    assert!(matches!(
        bad_tri_idx.validate(),
        Err(Scene3DError::InvalidConfig(_))
    ));

    // Backward compat: empty name, Japanese name, HDR vertex color, -0.0 vertex color, zero normal
    make_minimal_triangle_mesh("")
        .validate()
        .expect("empty name compat");
    let mut compat = make_minimal_triangle_mesh("立体形状");
    compat.vertices[0].color = ColorRgba::new(2.0, 1.0, 0.5, 1.0);
    compat.vertices[1].color = ColorRgba::new(-0.0, -0.0, -0.0, -0.0);
    compat.vertices[2].normal = Vec3::ZERO;
    compat.validate().expect("HDR / -0.0 / zero normal compat");

    // 3. serde_json roundtrip
    let mut full = make_minimal_triangle_mesh("Roundtrip");
    full.textures = vec![MeshTexture3D {
        width: 1,
        height: 1,
        pixels: vec![128, 64, 32, 255],
    }];
    full.materials = vec![MeshMaterial3D {
        base_color: ColorRgba::new(0.8, 0.6, 0.4, 0.9),
        metallic: 0.3,
        roughness: 0.7,
        emissive: ColorRgb::new(0.1, 0.2, 0.3),
        double_sided: false,
        base_color_texture: Some(0),
        emissive_texture: None,
        alpha_mode: AlphaMode3D::Mask(0.5),
        emissive_factor: [0.2, 0.1, 0.0],
    }];
    full.triangle_materials = vec![Some(0)];
    full.has_vertex_colors = true;
    full.validate().expect("full mesh valid");
    let json = serde_json::to_string(&full).expect("serialize");
    let restored: Mesh3D = serde_json::from_str(&json).expect("deserialize");
    assert_eq!(full, restored);
    restored.validate().expect("restored valid");
}

// ---------------------------------------------------------------------------
// S3. プリミティブ生成・境界正規化・法線再計算の異常値耐性と -0.0 ゼロ化
// ---------------------------------------------------------------------------

#[test]
fn s3_primitives_bounds_normals_eliminate_negative_zero_and_stay_compatible() {
    // 1. Default 5 primitives: counts and clean vertices
    let expected = [
        (PrimitiveKind::Cube, 24_usize, 12_usize),
        (PrimitiveKind::Sphere, 19 * 29, 18 * 28 * 2 - 28 * 2),
        (PrimitiveKind::Plane, 25, 32),
        (PrimitiveKind::Cylinder, 2 * 29 + 2 * 30, 28 * 2 + 28 * 2),
        (PrimitiveKind::Torus, 33 * 19, 32 * 18 * 2),
    ];
    for (kind, v_cnt, t_cnt) in expected {
        let mesh = create_primitive_mesh(kind);
        mesh.validate().expect("default primitive valid");
        assert_eq!(mesh.vertices.len(), v_cnt, "{kind:?} vertex count");
        assert_eq!(mesh.triangle_count(), t_cnt, "{kind:?} triangle count");
        assert_mesh_vertices_clean(&mesh, &format!("{kind:?}"));
        for v in &mesh.vertices {
            let len = v.normal.length();
            assert!((0.999..=1.001).contains(&len), "{kind:?} |n|={len}");
        }
        assert_triangles_non_degenerate(&mesh, &format!("{kind:?}"));
    }

    // Extreme dimensions & segment bounds
    for val in [
        f32::NAN,
        f32::INFINITY,
        f32::NEG_INFINITY,
        -0.0_f32,
        0.0,
        -2.0,
        1e30,
    ] {
        for mesh in [
            create_cube_mesh(val),
            create_sphere_mesh(val, 0, 0),
            create_plane_mesh(val, val, 0),
            create_cylinder_mesh(val, val, 0),
            create_torus_mesh(val, val, 0, 0),
        ] {
            mesh.validate().expect("extreme primitive valid");
            assert_mesh_vertices_clean(&mesh, &format!("extreme({val})"));
            for v in &mesh.vertices {
                let len = v.normal.length();
                assert!((0.999..=1.001).contains(&len));
            }
        }
    }
    let sphere_max = create_sphere_mesh(1.0, u32::MAX, u32::MAX);
    assert_eq!(sphere_max.vertices.len(), 513 * 513);
    assert_triangles_non_degenerate(&create_sphere_mesh(0.85, 16, 12), "sphere_poles");

    // 2. normalize_to_bounds eliminates -0.0 including fallback path
    let neg_zero_mesh = Mesh3D::new(
        "NegZero",
        vec![
            Vertex3D::new(Vec3::new(-0.0, -0.0, -0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(0.0, 0.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(1.0, 0.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
        ],
        vec![0, 1, 2],
    );
    let single_pt = Mesh3D::new(
        "SinglePt",
        vec![Vertex3D::new(
            Vec3::new(-0.0, -0.0, -0.0),
            Vec3::UNIT_Z,
            Vec2::ZERO,
        )],
        vec![0, 0, 0],
    );
    let all_nonfinite = Mesh3D::new(
        "AllNonFinite",
        vec![
            Vertex3D::new(Vec3::new(f32::NAN, 0.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(0.0, f32::INFINITY, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
        ],
        vec![0, 1, 0],
    );
    let mixed = Mesh3D::new(
        "Mixed",
        vec![
            Vertex3D::new(Vec3::new(f32::NAN, 0.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(-0.0, 2.0, -0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(2.0, 2.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
        ],
        vec![0, 1, 2],
    );
    for (label, m) in [
        ("neg_zero", &neg_zero_mesh),
        ("single_pt", &single_pt),
        ("all_nonfinite", &all_nonfinite),
        ("mixed", &mixed),
    ] {
        for target in [
            2.0_f32,
            0.0,
            -0.0,
            -1.0,
            f32::NAN,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::MAX,
        ] {
            let norm = m.normalize_to_bounds(target);
            for (i, v) in norm.vertices.iter().enumerate() {
                assert_vec3_pos_zero(v.position, &format!("{label}({target}).v[{i}].pos"));
            }
        }
    }

    // Overflow fallback path inside normalize_to_bounds preserves finite position without -0.0
    let tiny_with_neg_zero = Mesh3D::new(
        "TinyNegZero",
        vec![
            Vertex3D::new(Vec3::new(-0.0, -0.0, -0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(2e-6, 0.0, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(0.0, 2e-6, 0.0), Vec3::UNIT_Z, Vec2::ZERO),
        ],
        vec![0, 1, 2],
    );
    let norm_overflow = tiny_with_neg_zero.normalize_to_bounds(f32::MAX);
    for (i, v) in norm_overflow.vertices.iter().enumerate() {
        assert_vec3_pos_zero(v.position, &format!("overflow_fallback.v[{i}].pos"));
    }

    // 3. recompute_smooth_normals: degenerate, unreferenced, oob, extra index, NaN neighbor, huge coords
    let mut mixed_n = Mesh3D::new(
        "Normals",
        vec![
            Vertex3D::new(Vec3::ZERO, Vec3::ZERO, Vec2::ZERO),
            Vertex3D::new(Vec3::new(0.0, 0.0, 1e20), Vec3::ZERO, Vec2::ZERO),
            Vertex3D::new(Vec3::new(1e20, 0.0, 0.0), Vec3::ZERO, Vec2::ZERO),
            Vertex3D::new(Vec3::new(f32::NAN, 0.0, 0.0), Vec3::ZERO, Vec2::ZERO),
            Vertex3D::new(Vec3::new(1.0, 0.0, 0.0), Vec3::ZERO, Vec2::ZERO), // degenerate & unreferenced
        ],
        vec![0, 1, 2, 0, 3, 2, 0, 1, u32::MAX, 4, 4, 4, 0, 1],
    );
    mixed_n.recompute_smooth_normals();
    for (i, v) in mixed_n.vertices.iter().enumerate() {
        assert_vec3_pos_zero(v.normal, &format!("recompute.v[{i}].nrm"));
        assert!((0.999..=1.001).contains(&v.normal.length()));
    }
    assert!(mixed_n.vertices[0].normal.y > 0.99);
    assert_eq!(mixed_n.vertices[4].normal, Vec3::UNIT_Z);
}

// ---------------------------------------------------------------------------
// S4. 押し出し立体文字の制御文字・不可視文字拒否と極端字間/極小寸法退化防止
// ---------------------------------------------------------------------------

#[test]
fn s4_extruded_text_rejects_control_chars_and_degenerate_dimensions() {
    // 1. Blank and whitespace-only strings
    for blank in ["", "   ", "   \u{2028}   "] {
        assert!(matches!(
            create_extruded_text_mesh(&Text3DConfig::new(blank)),
            Err(Scene3DError::InvalidConfig(_))
        ));
    }

    // Internal control / invisible chars
    for &ch in FORBIDDEN_CHARS {
        let s = format!("HI{ch}X");
        assert!(
            matches!(
                create_extruded_text_mesh(&Text3DConfig::new(s)),
                Err(Scene3DError::InvalidConfig(_))
            ),
            "text containing {ch:?} must be rejected"
        );
    }
    for solo in ["\0", "\u{feff}", "\u{0085}"] {
        assert!(matches!(
            create_extruded_text_mesh(&Text3DConfig::new(solo)),
            Err(Scene3DError::InvalidConfig(_))
        ));
    }

    // Leading/trailing whitespace-classified control chars (must be checked BEFORE trim)
    for edge in [
        "\nHI",
        "HI\t",
        "HI\r",
        "\u{2028}HI",
        "HI\u{2029}",
        "\u{0085}HI",
    ] {
        assert!(
            matches!(
                create_extruded_text_mesh(&Text3DConfig::new(edge)),
                Err(Scene3DError::InvalidConfig(_))
            ),
            "text with edge control char {edge:?} must be rejected before trim()"
        );
    }

    // Length cap
    assert!(matches!(
        create_extruded_text_mesh(&Text3DConfig::new("A".repeat(513))),
        Err(Scene3DError::InvalidConfig(_))
    ));

    // 2. Degenerate dimensions (extreme letter_spacing precision loss & height/depth underflow)
    for cfg in [
        Text3DConfig {
            text: "AB".to_string(),
            depth: 1.0,
            height: 1.0,
            letter_spacing: 1e35,
        },
        Text3DConfig {
            text: "HI".to_string(),
            depth: 1.0,
            height: 1e-45,
            letter_spacing: 0.16,
        },
        Text3DConfig {
            text: "HI".to_string(),
            depth: 1e-45,
            height: 1.0,
            letter_spacing: 0.16,
        },
    ] {
        assert!(
            matches!(
                create_extruded_text_mesh(&cfg),
                Err(Scene3DError::InvalidConfig(_))
            ),
            "degenerate text config {cfg:?} must be rejected"
        );
    }

    // 3. Invalid depth/height/letter_spacing regression
    for bad in [
        0.0_f32,
        -0.0,
        -1.0,
        f32::NAN,
        f32::INFINITY,
        f32::NEG_INFINITY,
    ] {
        assert!(create_extruded_text_mesh(&Text3DConfig {
            text: "A".to_string(),
            depth: bad,
            height: 1.0,
            letter_spacing: 0.1,
        })
        .is_err());
        assert!(create_extruded_text_mesh(&Text3DConfig {
            text: "A".to_string(),
            depth: 0.3,
            height: bad,
            letter_spacing: 0.1,
        })
        .is_err());
    }
    for bad in [-1.0_f32, f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        assert!(create_extruded_text_mesh(&Text3DConfig {
            text: "A".to_string(),
            depth: 0.3,
            height: 1.0,
            letter_spacing: bad,
        })
        .is_err());
    }

    // 4. Backward compat & zero-sign cleanliness & non-degenerate triangles
    for cfg in [
        Text3DConfig {
            text: "  HI!  ".to_string(),
            depth: 0.35,
            height: 1.0,
            letter_spacing: -0.0,
        },
        Text3DConfig::new("AZ09-+!.:#/"),
        Text3DConfig::new("字幕"),
    ] {
        let mesh = create_extruded_text_mesh(&cfg).expect("valid text mesh");
        mesh.validate().expect("valid text mesh passes validate");
        assert_mesh_vertices_clean(&mesh, &cfg.text);
        assert_triangles_non_degenerate(&mesh, &cfg.text);
    }
}

// ---------------------------------------------------------------------------
// S5. シーン構成プリセットの文字列衛生・制御文字/不可視文字拒否・タグ検証・既存互換
// ---------------------------------------------------------------------------

#[test]
fn s5_scene_composition_string_hygiene_and_backward_compat() {
    // 1. Control/invisible chars rejected in all string fields
    for &ch in FORBIDDEN_CHARS {
        let mut p = make_minimal_scene(vec![make_minimal_slot("row_top")], Vec::new());
        p.name = format!("名前{ch}値");
        assert!(
            matches!(p.validate(), Err(PresetError::InvalidSpec(_))),
            "name with {ch:?} must be rejected"
        );

        let mut p = make_minimal_scene(vec![make_minimal_slot("row_top")], Vec::new());
        p.description = format!("説明{ch}文");
        assert!(
            matches!(p.validate(), Err(PresetError::InvalidSpec(_))),
            "description with {ch:?} must be rejected"
        );

        let mut p = make_minimal_scene(vec![make_minimal_slot("row_top")], Vec::new());
        p.tags = vec![format!("tag{ch}x")];
        assert!(
            matches!(p.validate(), Err(PresetError::InvalidSpec(_))),
            "tag with {ch:?} must be rejected"
        );

        let s = make_minimal_slot(&format!("row{ch}top"));
        assert!(
            matches!(
                make_minimal_scene(vec![s], Vec::new()).validate(),
                Err(PresetError::InvalidSpec(_))
            ),
            "slot_key with internal {ch:?} must be rejected"
        );

        let mut s = make_minimal_slot("row_top");
        s.label = format!("ラベル{ch}名");
        assert!(
            matches!(
                make_minimal_scene(vec![s], Vec::new()).validate(),
                Err(PresetError::InvalidSpec(_))
            ),
            "label with {ch:?} must be rejected"
        );
    }

    // Empty / whitespace-only tags
    for bad_tag in ["", "   "] {
        let mut p = make_minimal_scene(vec![make_minimal_slot("row_top")], Vec::new());
        p.tags = vec![bad_tag.to_string()];
        assert!(matches!(p.validate(), Err(PresetError::InvalidSpec(_))));
    }

    // Padded / duplicate slot_key regression
    assert!(matches!(
        make_minimal_scene(vec![make_minimal_slot(" key ")], Vec::new()).validate(),
        Err(PresetError::InvalidSpec(_))
    ));
    assert!(matches!(
        make_minimal_scene(
            vec![make_minimal_slot("row_top"), make_minimal_slot("row_top")],
            Vec::new()
        )
        .validate(),
        Err(PresetError::InvalidSpec(_))
    ));

    // Control chars smuggled into allowlisted enums before trim()
    for bad_kind in ["\nimage\t", "video\u{2028}", "\u{feff}any"] {
        let mut s = make_minimal_slot("row_top");
        s.accepted_kinds = vec![bad_kind.to_string()];
        assert!(
            matches!(s.validate(4_000), Err(PresetError::InvalidSpec(_))),
            "accepted_kind {bad_kind:?} must be rejected"
        );
    }
    for bad_fit in [" cover\r", "contain\u{2029}", "\u{feff}auto"] {
        let mut s = make_minimal_slot("row_top");
        s.fit_mode = Some(bad_fit.to_string());
        assert!(
            matches!(s.validate(4_000), Err(PresetError::InvalidSpec(_))),
            "fit_mode {bad_fit:?} must be rejected"
        );
    }
    for bad_blend in ["\tmultiply\n", "screen\u{feff}", "normal\u{2028}"] {
        let mut s = make_minimal_slot("row_top");
        s.blend_mode = Some(bad_blend.to_string());
        assert!(
            matches!(s.validate(4_000), Err(PresetError::InvalidSpec(_))),
            "blend_mode {bad_blend:?} must be rejected"
        );
    }
    for bad_tr in ["\tfade\n", "slide\u{2028}", "\u{feff}fade"] {
        let mut s = make_minimal_slot("row_top");
        s.transition_in = Some(bad_tr.to_string());
        assert!(
            matches!(s.validate(4_000), Err(PresetError::InvalidSpec(_))),
            "transition_in {bad_tr:?} must be rejected"
        );
    }

    // 2. Backward compatibility
    let builtins = builtin_scene_composition_presets();
    assert_eq!(builtins.len(), 4);
    for b in &builtins {
        b.validate().expect("builtin preset valid");
        assert!(is_builtin_scene_preset_id(&b.id));
        assert_eq!(find_builtin_scene_preset(&b.id).as_ref(), Some(b));
        let json = serde_json::to_string(b).expect("serialize builtin");
        let back: SceneCompositionPreset = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(*b, back);
    }
    for unknown in ["", "\0", "\u{feff}", "nonexistent_scene"] {
        assert!(!is_builtin_scene_preset_id(unknown));
        assert!(find_builtin_scene_preset(unknown).is_none());
    }

    // Empty description, empty tags, padded (non-empty) name/label, explicit duration > default_duration_ms
    let mut compat = make_minimal_scene(vec![make_minimal_slot("row_top")], Vec::new());
    compat.description = String::new();
    compat.tags = Vec::new();
    compat.name = "  名前  ".to_string();
    compat.slots[0].label = "  ラベル  ".to_string();
    compat.slots[0].start_offset_ms = 3_500;
    compat.slots[0].duration_ms = Some(800);
    compat.validate().expect("compat preset must pass");

    // Whitespace-only name/label still rejected
    let mut ws_name = compat.clone();
    ws_name.name = "   ".to_string();
    assert!(matches!(
        ws_name.validate(),
        Err(PresetError::InvalidSpec(_))
    ));
    let mut ws_label = compat;
    ws_label.slots[0].label = "   ".to_string();
    assert!(matches!(
        ws_label.validate(),
        Err(PresetError::InvalidSpec(_))
    ));
}

// ---------------------------------------------------------------------------
// S6. シーン構成プリセットの数値境界・オーバーフロー安全時間解決・決定性（回帰確認）
// ---------------------------------------------------------------------------

#[test]
fn s6_scene_composition_numeric_bounds_timing_and_determinism_regression() {
    // 1. Overlays: valid boundary & invalid cases
    let ok_overlays = [
        SceneOverlaySpec::CinemaLetterbox {
            aspect_ratio: 0.2,
            color_hex: "#000000ff".to_string(),
            opacity: -0.0,
        },
        SceneOverlaySpec::CinemaLetterbox {
            aspect_ratio: 10.0,
            color_hex: "#FFFFFF".to_string(),
            opacity: 1.0,
        },
        SceneOverlaySpec::FilmStripFrame {
            edge: FilmStripEdge::LeftRight,
            bar_ratio: 0.02,
            frame_color_hex: "#0d0d0f".to_string(),
            hole_color_hex: "#f2efe9".to_string(),
            hole_count: 1,
            border_px: 0,
        },
        SceneOverlaySpec::SplitDivider {
            orientation: SplitDividerOrientation::Vertical,
            positions: vec![0.001, 0.999],
            thickness_px: 128,
            color_hex: "#112233".to_string(),
        },
    ];
    for ov in &ok_overlays {
        ov.validate().expect("boundary overlay valid");
    }
    let bad_overlays = [
        SceneOverlaySpec::CinemaLetterbox {
            aspect_ratio: f64::NAN,
            color_hex: "#000000".to_string(),
            opacity: 1.0,
        },
        SceneOverlaySpec::CinemaLetterbox {
            aspect_ratio: 2.35,
            color_hex: "#000".to_string(),
            opacity: 1.0,
        },
        SceneOverlaySpec::SplitDivider {
            orientation: SplitDividerOrientation::Horizontal,
            positions: vec![-0.0],
            thickness_px: 2,
            color_hex: "#000000".to_string(),
        },
        SceneOverlaySpec::SplitDivider {
            orientation: SplitDividerOrientation::Horizontal,
            positions: vec![f64::INFINITY],
            thickness_px: 2,
            color_hex: "#000000".to_string(),
        },
    ];
    for ov in &bad_overlays {
        assert!(matches!(ov.validate(), Err(PresetError::InvalidSpec(_))));
    }

    // 2. Slot numeric bounds & -0.0
    let mut edge_slot = make_minimal_slot("edge");
    edge_slot.pos_x = -0.0;
    edge_slot.pos_y = -0.0;
    edge_slot.rotation = -3600.0;
    edge_slot.scale = 0.1;
    edge_slot.opacity = -0.0;
    edge_slot
        .validate(4_000)
        .expect("lower boundary slot valid");
    edge_slot.rotation = 3600.0;
    edge_slot.scale = 10.0;
    edge_slot.opacity = 1.0;
    edge_slot
        .validate(4_000)
        .expect("upper boundary slot valid");

    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        for field in 0..5 {
            let mut s = make_minimal_slot("bad");
            match field {
                0 => s.pos_x = bad,
                1 => s.pos_y = bad,
                2 => s.scale = bad,
                3 => s.rotation = bad,
                _ => s.opacity = bad,
            }
            assert!(matches!(
                s.validate(4_000),
                Err(PresetError::InvalidSpec(_))
            ));
        }
    }

    // 3. Extreme u32 overflow check & determinism
    let mut overflow_slot = make_minimal_slot("overflow");
    overflow_slot.start_offset_ms = u32::MAX - 5;
    overflow_slot.duration_ms = Some(100);
    let mut overflow_scene = make_minimal_scene(vec![overflow_slot.clone()], Vec::new());
    overflow_scene.default_duration_ms = u32::MAX;
    assert!(overflow_scene.needs_proportional_time_scaling(u32::MAX - 1));

    for def_ms in [0_u32, 4_000, u32::MAX] {
        for scene_ms in [0_u32, 1, 750, 4_000, 600_000, u32::MAX] {
            let bound = scene_ms.max(1);
            for scale_timing in [false, true] {
                let r1 = overflow_slot.resolve_timing(def_ms, scene_ms, scale_timing);
                let r2 = overflow_slot.resolve_timing(def_ms, scene_ms, scale_timing);
                assert_eq!(r1, r2, "resolve_timing must be deterministic");
                assert!(r1.0 < bound);
                assert!(r1.1 >= 1);
                assert!(r1.0.checked_add(r1.1).is_some_and(|e| e <= bound));
            }
        }
    }
    let mut zero_dur = make_minimal_slot("zd");
    zero_dur.duration_ms = Some(0);
    assert_eq!(zero_dur.resolved_duration_ms(1_000), 1);
    let mut past_end = make_minimal_slot("pe");
    past_end.start_offset_ms = 5_000;
    assert_eq!(past_end.resolved_duration_ms(1_000), 1);

    // 4. 256-slot cap & deterministic lookup map check
    let slots_256: Vec<SceneSlotSpec> = (0..256)
        .map(|i| make_minimal_slot(&format!("slot_{i:03}")))
        .collect();
    let p256 = make_minimal_scene(slots_256, Vec::new());
    p256.validate().expect("256 slots valid");
    let map: BTreeMap<&str, (u32, u32)> = p256
        .slots
        .iter()
        .map(|s| (s.slot_key.as_str(), s.resolve_timing(4_000, 2_000, true)))
        .collect();
    assert_eq!(map.len(), 256);
    assert!(map.values().all(|&(st, dur)| st == 0 && dur == 2_000));
}
