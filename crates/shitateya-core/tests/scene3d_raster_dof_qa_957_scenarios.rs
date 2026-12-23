//! 利用者シナリオ検証（Issue #957）:
//! 3D ソフトウェアラスタライザ・スタジオ照明・接地影・被写界深度における
//! 境界安全性・数値健全性・奥行き精度・透過合成の整合性を外部観測で検証する。

use std::f32::consts::FRAC_1_SQRT_2;
use std::panic::catch_unwind;

use shitateya_core::features::scene3d::domain::{
    apply_depth_of_field_rgba, composite_rgba_over, compute_coc_px, create_cube_mesh,
    evaluate_studio_rim_and_fill, ndc_z_to_camera_distance, render_scene_frame,
    render_single_mesh_into, sample_studio_environment, sample_studio_environment_irradiance,
    AlphaMode, AlphaMode3D, AmbientLight, BackgroundMode, Camera3D, ColorRgb, ColorRgba,
    DepthOfFieldConfig, DirectionalLight, LightingRig, Mat4, Material3D, Mesh3D, MeshMaterial3D,
    ObjectShadowFootprint, PointLight, PreparedGroundShadow, RasterScratch, RenderSettings,
    RgbaImageBuffer, Scene3D, Scene3DError, SceneObject3D, SingleMeshRenderParams, StudioEnvPreset,
    Transform3D, Vec2, Vec3, Vertex3D,
};

fn make_front_quad(x0: f32, x1: f32, y0: f32, y1: f32, z: f32) -> Mesh3D {
    let vertices = vec![
        Vertex3D::new(Vec3::new(x0, y0, z), Vec3::UNIT_Z, Vec2::new(0.0, 0.0)),
        Vertex3D::new(Vec3::new(x1, y0, z), Vec3::UNIT_Z, Vec2::new(1.0, 0.0)),
        Vertex3D::new(Vec3::new(x1, y1, z), Vec3::UNIT_Z, Vec2::new(1.0, 1.0)),
        Vertex3D::new(Vec3::new(x0, y1, z), Vec3::UNIT_Z, Vec2::new(0.0, 1.0)),
    ];
    Mesh3D::new("quad", vertices, vec![0, 1, 2, 0, 2, 3])
}

fn default_front_lighting() -> LightingRig {
    LightingRig {
        ambient: AmbientLight {
            color: ColorRgb::WHITE,
            intensity: 0.35,
        },
        directional_lights: vec![DirectionalLight {
            direction: Vec3::new(0.0, 0.0, -1.0),
            color: ColorRgb::WHITE,
            intensity: 1.0,
            enabled: true,
        }],
        point_lights: Vec::new(),
        environment_preset: StudioEnvPreset::None,
        environment_intensity: 0.0,
        rim_light_intensity: 0.0,
        ground_shadow_enabled: false,
        ground_shadow_opacity: 0.0,
        ground_shadow_softness: 0.4,
    }
}

fn default_front_camera() -> Camera3D {
    Camera3D {
        position: Vec3::new(0.0, 0.0, 5.0),
        target: Vec3::ZERO,
        up: Vec3::UNIT_Y,
        fov_y_deg: 60.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    }
}

// ---------------------------------------------------------------------------
// シナリオ 1: ソフトウェアラスタライザの境界保護・クリッピング・奥行き精度
// ---------------------------------------------------------------------------

#[test]
fn s1_1_buffer_allocation_overflow_and_composite_length_guards() {
    // (0x8000_0000 * 0x8000_0000 * 4) == 0 mod 2^64 on 64-bit platforms.
    let res = catch_unwind(|| {
        RgbaImageBuffer::new_transparent(0x8000_0000, 0x8000_0000, AlphaMode::Premultiplied)
    });
    let err = res.expect_err(
        "new_transparent must panic explicitly on overflow instead of wrapping to 0 bytes",
    );
    let msg = err
        .downcast_ref::<&str>()
        .copied()
        .or_else(|| err.downcast_ref::<String>().map(String::as_str))
        .unwrap_or("");
    assert!(
        msg.contains("RGBA buffer size"),
        "expected explicit checked_mul panic message, got: {msg:?}"
    );

    let valid_bg = RgbaImageBuffer {
        width: 2,
        height: 2,
        pixels: vec![
            50, 100, 150, 255, 50, 100, 150, 255, 50, 100, 150, 255, 50, 100, 150, 255,
        ],
        alpha_mode: AlphaMode::Premultiplied,
    };
    let valid_fg = RgbaImageBuffer {
        width: 2,
        height: 2,
        pixels: vec![
            128, 0, 0, 128, 128, 0, 0, 128, 128, 0, 0, 128, 128, 0, 0, 128,
        ],
        alpha_mode: AlphaMode::Premultiplied,
    };

    // Background / foreground short, long, and non-multiple-of-4 lengths must return RenderError.
    for (label, bg_len, fg_len) in [
        ("bg_short", 12, 16),
        ("bg_long", 20, 16),
        ("bg_non_mul4", 15, 16),
        ("fg_short", 12, 12),
        ("fg_long", 16, 20),
        ("fg_non_mul4", 16, 15),
    ] {
        let mut bg = valid_bg.clone();
        bg.pixels.resize(bg_len, 255);
        let mut fg = valid_fg.clone();
        fg.pixels.resize(fg_len, 128);
        if label == "fg_short" {
            bg.pixels.resize(16, 255);
        }
        let err = composite_rgba_over(&bg, &fg)
            .expect_err(&format!("{label}: mismatched buffer must fail"));
        assert!(
            matches!(err, Scene3DError::RenderError(_)),
            "{label}: expected RenderError, got {err:?}"
        );
    }

    // Positive control: Porter-Duff source-over for Premultiplied and Straight.
    let out_pm = composite_rgba_over(&valid_bg, &valid_fg).expect("valid premultiplied composite");
    let p0 = out_pm.pixel(0, 0);
    // fg = (0.5, 0, 0, 0.5), bg = (50/255, 100/255, 150/255, 1) -> (153, 50, 75, 255) approx
    assert!((i32::from(p0[0]) - 153).abs() <= 2, "pm r={}", p0[0]);
    assert!((i32::from(p0[1]) - 50).abs() <= 2, "pm g={}", p0[1]);
    assert!((i32::from(p0[2]) - 75).abs() <= 2, "pm b={}", p0[2]);
    assert_eq!(p0[3], 255);

    let bg_st = valid_bg.to_straight_rgba();
    let fg_st = valid_fg.to_straight_rgba();
    let out_st = composite_rgba_over(&bg_st, &fg_st).expect("valid straight composite");
    assert_eq!(out_st.alpha_mode, AlphaMode::Straight);
    let ps = out_st.pixel(0, 0);
    assert!((i32::from(ps[0]) - 153).abs() <= 2, "st r={}", ps[0]);
    assert!((i32::from(ps[1]) - 50).abs() <= 2, "st g={}", ps[1]);
    assert!((i32::from(ps[2]) - 75).abs() <= 2, "st b={}", ps[2]);
    assert_eq!(ps[3], 255);
}

#[test]
fn s1_2_huge_opposite_signed_clip_and_invalid_mesh_material_isolation() {
    // fov_y_deg = 90 => 1/tan(45°) = 1.0, aspect = 1.0 => clip.x = x = ±2.0e38 (finite!),
    // while d_cur - d_next = 4.0e38 overflows f32 to Inf inside clip_polygon_halfspace.
    let huge_mesh = make_front_quad(-2.0e38, 2.0e38, -2.0, 2.0, 0.0);
    let mut cam = Camera3D {
        position: Vec3::new(0.0, 0.0, 5.0),
        target: Vec3::ZERO,
        up: Vec3::UNIT_Y,
        fov_y_deg: 90.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    };
    let lighting = default_front_lighting();
    let settings = RenderSettings {
        width: 64,
        height: 64,
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Straight,
        supersample: 1,
    };
    let mut scene = Scene3D {
        camera: cam,
        lighting: lighting.clone(),
        ..Scene3D::default()
    };
    let mut obj = SceneObject3D::new("huge", "HugeQuad", huge_mesh);
    obj.material = Material3D {
        base_color: ColorRgba::new(0.2, 0.8, 0.3, 1.0),
        metallic: 0.0,
        roughness: 0.6,
        emissive: ColorRgb::BLACK,
        double_sided: true,
    };
    scene.add_object(obj);

    let img_huge = render_scene_frame(&scene, 0.0, &settings).expect("huge quad render");
    let center_px = img_huge.pixel(32, 32);
    assert!(
        img_huge.opaque_pixel_count(200) > 200 && center_px[3] == 255 && center_px[1] > 120,
        "huge opposite-signed clip quad must not vanish: opaque={}, center={center_px:?}",
        img_huge.opaque_pixel_count(200)
    );

    // Behind-camera quad must stay completely invisible.
    let behind_mesh = make_front_quad(-1.0, 1.0, -1.0, 1.0, 10.0);
    let mut behind_scene = Scene3D {
        camera: cam,
        lighting: lighting.clone(),
        ..Scene3D::default()
    };
    behind_scene.add_object(SceneObject3D::new("behind", "Behind", behind_mesh));
    let img_behind = render_scene_frame(&behind_scene, 0.0, &settings).expect("behind render");
    assert_eq!(img_behind.opaque_pixel_count(0), 0);

    // Coexisting valid triangle vs NaN vertex & non-finite mesh materials via
    // render_single_mesh_into(mesh_already_validated: true, use_mesh_materials: true).
    cam.fov_y_deg = 60.0;
    let valid_mat = MeshMaterial3D {
        base_color: ColorRgba::new(0.15, 0.65, 0.95, 1.0),
        metallic: 0.1,
        roughness: 0.5,
        emissive: ColorRgb::BLACK,
        double_sided: true,
        base_color_texture: None,
        emissive_texture: None,
        alpha_mode: AlphaMode3D::Opaque,
        emissive_factor: [0.0, 0.0, 0.0],
    };
    let bad_metallic_mat = MeshMaterial3D {
        metallic: f32::NAN,
        ..valid_mat
    };
    let bad_roughness_mat = MeshMaterial3D {
        roughness: f32::NAN,
        ..valid_mat
    };
    let bad_alpha_mat = MeshMaterial3D {
        base_color: ColorRgba::new(1.0, 0.0, 0.0, f32::NAN),
        alpha_mode: AlphaMode3D::Mask(0.5),
        ..valid_mat
    };
    let bad_mask_cutoff_mat = MeshMaterial3D {
        base_color: ColorRgba::new(1.0, 0.0, 0.0, 0.0),
        alpha_mode: AlphaMode3D::Mask(f32::NAN),
        ..valid_mat
    };
    let bad_emissive_mat = MeshMaterial3D {
        emissive_factor: [f32::NAN, f32::INFINITY, -1.0],
        ..valid_mat
    };

    // Baseline render with valid left quad AND valid non-emissive right quad.
    let mut base_mesh = make_front_quad(-2.5, -0.5, -1.2, 1.2, 0.0);
    base_mesh.materials = vec![valid_mat];
    base_mesh.triangle_materials = vec![Some(0), Some(0)];
    let rv = base_mesh.vertices.len() as u32;
    base_mesh.vertices.extend_from_slice(&[
        Vertex3D::new(Vec3::new(0.5, -1.2, 0.2), Vec3::UNIT_Z, Vec2::ZERO),
        Vertex3D::new(Vec3::new(2.5, -1.2, 0.2), Vec3::UNIT_Z, Vec2::UNIT_X_2D()),
        Vertex3D::new(Vec3::new(2.5, 1.2, 0.2), Vec3::UNIT_Z, Vec2::new(1.0, 1.0)),
        Vertex3D::new(Vec3::new(0.5, 1.2, 0.2), Vec3::UNIT_Z, Vec2::new(0.0, 1.0)),
    ]);
    base_mesh
        .indices
        .extend_from_slice(&[rv, rv + 1, rv + 2, rv, rv + 2, rv + 3]);
    base_mesh
        .triangle_materials
        .extend_from_slice(&[Some(0), Some(0)]);
    let mut base_out = vec![0_u8; 64 * 64 * 4];
    let mut scratch = RasterScratch::default();
    render_single_mesh_into(
        &SingleMeshRenderParams {
            mesh: &base_mesh,
            transform: Transform3D::default(),
            material: Material3D::default(),
            use_mesh_materials: true,
            camera: &cam,
            lighting: &lighting,
            dof: DepthOfFieldConfig::default(),
            settings,
            mesh_already_validated: true,
            allow_internal_parallel: false,
        },
        &mut scratch,
        &mut base_out,
    )
    .expect("baseline valid mesh render");

    // Combined mesh: valid left quad + invalid overlapping quads + sanitized emissive right quad + NaN vertex tri.
    let mut combo = base_mesh.clone();
    combo.vertices.truncate(4);
    combo.indices.truncate(6);
    combo.triangle_materials.truncate(2);
    combo.materials = vec![
        valid_mat,
        bad_metallic_mat,
        bad_roughness_mat,
        bad_alpha_mat,
        bad_emissive_mat,
        bad_mask_cutoff_mat,
    ];
    let bad_quads: [(f32, f32, u32); 5] = [
        (0.5, 2.5, 1),
        (0.5, 2.5, 2),
        (-2.5, -0.5, 3), // overlaps valid left quad with NaN Mask alpha
        (0.5, 2.5, 4), // sanitized emissive_factor must match clean non-emissive baseline right quad
        (-2.5, -0.5, 5), // overlaps valid left quad with NaN Mask cutoff
    ];
    for (x0, x1, mat_idx) in bad_quads {
        let base_v = combo.vertices.len() as u32;
        combo.vertices.extend_from_slice(&[
            Vertex3D::new(Vec3::new(x0, -1.2, 0.2), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(x1, -1.2, 0.2), Vec3::UNIT_Z, Vec2::UNIT_X_2D()),
            Vertex3D::new(Vec3::new(x1, 1.2, 0.2), Vec3::UNIT_Z, Vec2::new(1.0, 1.0)),
            Vertex3D::new(Vec3::new(x0, 1.2, 0.2), Vec3::UNIT_Z, Vec2::new(0.0, 1.0)),
        ]);
        combo.indices.extend_from_slice(&[
            base_v,
            base_v + 1,
            base_v + 2,
            base_v,
            base_v + 2,
            base_v + 3,
        ]);
        combo
            .triangle_materials
            .extend_from_slice(&[Some(mat_idx), Some(mat_idx)]);
    }
    // NaN vertex quad overlapping left side
    let nan_v = combo.vertices.len() as u32;
    combo.vertices.extend_from_slice(&[
        Vertex3D::new(Vec3::new(f32::NAN, -1.0, 0.5), Vec3::UNIT_Z, Vec2::ZERO),
        Vertex3D::new(Vec3::new(1.0, -1.0, 0.5), Vec3::UNIT_Z, Vec2::ZERO),
        Vertex3D::new(Vec3::new(0.0, 1.0, 0.5), Vec3::UNIT_Z, Vec2::ZERO),
    ]);
    combo
        .indices
        .extend_from_slice(&[nan_v, nan_v + 1, nan_v + 2]);
    combo.triangle_materials.push(Some(0));

    let mut combo_out = vec![0_u8; 64 * 64 * 4];
    render_single_mesh_into(
        &SingleMeshRenderParams {
            mesh: &combo,
            transform: Transform3D::default(),
            material: Material3D::default(),
            use_mesh_materials: true,
            camera: &cam,
            lighting: &lighting,
            dof: DepthOfFieldConfig::default(),
            settings,
            mesh_already_validated: true,
            allow_internal_parallel: false,
        },
        &mut scratch,
        &mut combo_out,
    )
    .expect("combo mesh render");

    let base_img = RgbaImageBuffer::from_raw_rgba(64, 64, base_out, AlphaMode::Straight).unwrap();
    let combo_img = RgbaImageBuffer::from_raw_rgba(64, 64, combo_out, AlphaMode::Straight).unwrap();

    // Left valid half must match baseline exactly (zero black-out from overlapping NaN triangles).
    let mut left_matched = 0usize;
    for y in 0..64 {
        for x in 0..28 {
            let bp = base_img.pixel(x, y);
            let cp = combo_img.pixel(x, y);
            assert_eq!(
                cp, bp,
                "valid region pixel ({x},{y}) corrupted by invalid/NaN material triangles"
            );
            if bp[3] == 255 {
                left_matched += 1;
            }
        }
    }
    assert!(
        left_matched > 200,
        "expected substantial valid left quad pixels, got {left_matched}"
    );

    // Bad emissive_factor [NaN, Inf, -1.0] must be sanitized to [0, 0, 0] and match the
    // clean non-emissive baseline right quad exactly (no green Inf saturation at channel [1]).
    let bad_em_px = combo_img.pixel(48, 32);
    let base_em_px = base_img.pixel(48, 32);
    assert_eq!(
        bad_em_px, base_em_px,
        "sanitized emissive_factor quad must match clean baseline RGBA exactly: got {bad_em_px:?}, expected {base_em_px:?}"
    );
}

trait Vec2UnitX {
    #[allow(non_snake_case)]
    fn UNIT_X_2D() -> Vec2 {
        Vec2::new(1.0, 0.0)
    }
}
impl Vec2UnitX for Vec2 {}

#[test]
fn s1_3_lighting_validation_contract_and_extreme_valid_boundaries() {
    let cam = default_front_camera();
    let settings = RenderSettings {
        width: 32,
        height: 32,
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Straight,
        supersample: 1,
    };
    let mesh = create_cube_mesh(1.5);
    let mut scratch = RasterScratch::default();
    let mut out = vec![0_u8; 32 * 32 * 4];

    // Public API rejects non-finite / negative lighting parameters.
    let mut bad_rigs = Vec::new();
    let mut r = default_front_lighting();
    r.ambient.intensity = f32::NAN;
    bad_rigs.push(("ambient_nan", r));
    let mut r = default_front_lighting();
    r.directional_lights[0].intensity = f32::INFINITY;
    bad_rigs.push(("dir_inf", r));
    let mut r = default_front_lighting();
    r.directional_lights[0].direction = Vec3::new(f32::NAN, 0.0, -1.0);
    bad_rigs.push(("dir_nan_vec", r));
    let mut r = default_front_lighting();
    r.point_lights.push(PointLight {
        range: 0.0,
        ..PointLight::default()
    });
    bad_rigs.push(("point_zero_range", r));
    let mut r = default_front_lighting();
    r.environment_intensity = f32::NAN;
    bad_rigs.push(("env_nan", r));
    let mut r = default_front_lighting();
    r.rim_light_intensity = -0.1;
    bad_rigs.push(("rim_neg", r));

    for (label, rig) in bad_rigs {
        let err = render_single_mesh_into(
            &SingleMeshRenderParams {
                mesh: &mesh,
                transform: Transform3D::default(),
                material: Material3D::default(),
                use_mesh_materials: false,
                camera: &cam,
                lighting: &rig,
                dof: DepthOfFieldConfig::default(),
                settings,
                mesh_already_validated: true,
                allow_internal_parallel: false,
            },
            &mut scratch,
            &mut out,
        )
        .expect_err(&format!("{label}: must be rejected"));
        assert!(
            matches!(err, Scene3DError::InvalidConfig(_)),
            "{label}: {err:?}"
        );
    }

    // Valid extreme boundary lighting values must render cleanly without black-out.
    let mut extreme_cases = Vec::new();
    let mut r = default_front_lighting();
    r.directional_lights[0].direction = Vec3::ZERO;
    extreme_cases.push(("dir_zero_vec", r, false));

    let mut r = default_front_lighting();
    r.directional_lights.clear();
    r.point_lights.push(PointLight {
        position: Vec3::new(0.0, 0.0, 3.0),
        color: ColorRgb::WHITE,
        intensity: 2.0,
        range: 1e-20,
        enabled: true,
    });
    extreme_cases.push(("point_tiny_range", r, false));

    let mut r = default_front_lighting();
    r.directional_lights.clear();
    r.point_lights.push(PointLight {
        position: Vec3::new(0.0, 0.0, 3.0),
        color: ColorRgb::WHITE,
        intensity: 2.0,
        range: f32::MAX,
        enabled: true,
    });
    extreme_cases.push(("point_max_range", r, false));

    let mut r = default_front_lighting();
    r.directional_lights[0].intensity = f32::MAX;
    extreme_cases.push(("dir_f32_max", r, true));

    for (label, rig, expect_white) in extreme_cases {
        render_single_mesh_into(
            &SingleMeshRenderParams {
                mesh: &mesh,
                transform: Transform3D::default(),
                material: Material3D::default(),
                use_mesh_materials: false,
                camera: &cam,
                lighting: &rig,
                dof: DepthOfFieldConfig::default(),
                settings,
                mesh_already_validated: true,
                allow_internal_parallel: false,
            },
            &mut scratch,
            &mut out,
        )
        .unwrap_or_else(|e| panic!("{label}: extreme valid rig failed: {e}"));
        let img = RgbaImageBuffer::from_raw_rgba(32, 32, out.clone(), AlphaMode::Straight).unwrap();
        let px = img.pixel(16, 16);
        assert_eq!(px[3], 255, "{label}: center pixel must be opaque");
        if expect_white {
            assert!(
                px[0] >= 250 && px[1] >= 250 && px[2] >= 250,
                "{label}: expected saturated white, got {px:?}"
            );
        } else {
            assert!(
                px[0] > 40 && px[1] > 40 && px[2] > 40,
                "{label}: expected non-black lit pixel, got {px:?}"
            );
        }
    }
}

#[test]
fn s1_4_wide_shallow_depth_slope_preserves_z_order_without_ulp_stall() {
    // Camera at z=10 with near=0.1, far=10.0 puts z_world=0.001 at ndc_z ≈ 0.999900.
    // Over 1200 pixels wide, a tilt of delta_z = 2e-5 yields ddepth_dx ≈ 1.7e-8 < 0.5 * ulp(1.0)
    // (ulp(0.9999) ≈ 5.96e-8), causing f32 incremental `depth += ddepth_dx` to stall completely!
    let cam = Camera3D {
        position: Vec3::new(0.0, 0.0, 10.0),
        target: Vec3::ZERO,
        up: Vec3::UNIT_Y,
        fov_y_deg: 20.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 10.0,
    };
    let lighting = LightingRig {
        ambient: AmbientLight {
            color: ColorRgb::WHITE,
            intensity: 1.0,
        },
        directional_lights: Vec::new(),
        point_lights: Vec::new(),
        ..default_front_lighting()
    };

    // Tilted plane spanning the full 1200px width: left is closer to camera (z=0.0020),
    // right slopes slightly away (z=0.0010), yielding |ddepth_dx| < 0.5 * ulp(depth).
    // Intersecting flat plane sits at z=0.0015: left half should be BLUE (tilted in front),
    // right half should be RED (flat in front).
    let half_w = 50.0_f32;
    let half_h = 4.0_f32;
    let z_left = 0.0020_f32;
    let z_right = 0.0010_f32;
    let z_mid = 0.0015_f32;

    let mut mesh = Mesh3D::new(
        "depth_slope",
        vec![
            // Tilted BLUE quad
            Vertex3D::new(
                Vec3::new(-half_w, -half_h, z_left),
                Vec3::UNIT_Z,
                Vec2::ZERO,
            ),
            Vertex3D::new(
                Vec3::new(half_w, -half_h, z_right),
                Vec3::UNIT_Z,
                Vec2::ZERO,
            ),
            Vertex3D::new(Vec3::new(half_w, half_h, z_right), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(-half_w, half_h, z_left), Vec3::UNIT_Z, Vec2::ZERO),
            // Flat RED quad
            Vertex3D::new(Vec3::new(-half_w, -half_h, z_mid), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(half_w, -half_h, z_mid), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(half_w, half_h, z_mid), Vec3::UNIT_Z, Vec2::ZERO),
            Vertex3D::new(Vec3::new(-half_w, half_h, z_mid), Vec3::UNIT_Z, Vec2::ZERO),
        ],
        vec![0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7],
    );
    mesh.materials = vec![
        MeshMaterial3D {
            base_color: ColorRgba::new(0.05, 0.25, 0.95, 1.0),
            metallic: 0.0,
            roughness: 0.9,
            emissive: ColorRgb::BLACK,
            double_sided: true,
            base_color_texture: None,
            emissive_texture: None,
            alpha_mode: AlphaMode3D::Opaque,
            emissive_factor: [0.0, 0.0, 0.0],
        },
        MeshMaterial3D {
            base_color: ColorRgba::new(0.95, 0.15, 0.10, 1.0),
            metallic: 0.0,
            roughness: 0.9,
            emissive: ColorRgb::BLACK,
            double_sided: true,
            base_color_texture: None,
            emissive_texture: None,
            alpha_mode: AlphaMode3D::Opaque,
            emissive_factor: [0.0, 0.0, 0.0],
        },
    ];
    mesh.triangle_materials = vec![Some(0), Some(0), Some(1), Some(1)];

    let mut scene = Scene3D {
        camera: cam,
        lighting,
        ..Scene3D::default()
    };
    scene.add_object(SceneObject3D::new("slope", "Slope", mesh));

    for ss in [1_u8, 2_u8] {
        let settings = RenderSettings {
            width: 1200,
            height: 48,
            background: BackgroundMode::Transparent,
            alpha_mode: AlphaMode::Straight,
            supersample: ss,
        };
        let img = render_scene_frame(&scene, 0.0, &settings).expect("slope render");

        // Left region (x=100..400): BLUE must win completely.
        // Right region (x=800..1100): RED must win completely.
        let mut transitions = 0usize;
        let mut prev_is_red: Option<bool> = None;
        for x in 10..1190 {
            let px = img.pixel(x, 24);
            assert_eq!(px[3], 255, "ss={ss}: pixel ({x}, 24) must be opaque");
            let is_red = px[0] > px[2];
            if x < 400 {
                assert!(
                    !is_red,
                    "ss={ss}: left side x={x} should be BLUE (tilted in front), got {px:?}"
                );
            }
            if x > 800 {
                assert!(
                    is_red,
                    "ss={ss}: right side x={x} should be RED (flat in front), got {px:?}"
                );
            }
            if let Some(prev) = prev_is_red {
                if prev != is_red {
                    transitions += 1;
                }
            }
            prev_is_red = Some(is_red);
        }
        assert_eq!(
            transitions, 1,
            "ss={ss}: expected exactly 1 monotonic BLUE->RED depth transition, got {transitions}"
        );
    }
}

#[test]
fn s1_5_background_alpha_mask_and_blend_regression_matrix() {
    let cam = default_front_camera();
    let lighting = default_front_lighting();

    let mut mesh = make_front_quad(-1.0, 1.0, -1.0, 1.0, 0.0);
    mesh.materials = vec![
        MeshMaterial3D {
            base_color: ColorRgba::new(0.9, 0.2, 0.2, 0.5),
            metallic: 0.0,
            roughness: 0.5,
            emissive: ColorRgb::BLACK,
            double_sided: true,
            base_color_texture: None,
            emissive_texture: None,
            alpha_mode: AlphaMode3D::Blend,
            emissive_factor: [0.0, 0.0, 0.0],
        },
        MeshMaterial3D {
            base_color: ColorRgba::new(0.2, 0.9, 0.2, 0.8),
            metallic: 0.0,
            roughness: 0.5,
            emissive: ColorRgb::BLACK,
            double_sided: true,
            base_color_texture: None,
            emissive_texture: None,
            alpha_mode: AlphaMode3D::Mask(0.5),
            emissive_factor: [0.0, 0.0, 0.0],
        },
    ];
    // Left tri = Blend, Right tri = Mask (alpha=0.8 >= 0.5 => opaque)
    mesh.triangle_materials = vec![Some(0), Some(1)];

    let mut scene = Scene3D {
        camera: cam,
        lighting,
        ..Scene3D::default()
    };
    scene.add_object(SceneObject3D::new("mat_quad", "MatQuad", mesh));

    for bg in [
        BackgroundMode::Transparent,
        BackgroundMode::Solid {
            color: ColorRgba::new(0.1, 0.2, 0.4, 1.0),
        },
        BackgroundMode::VerticalGradient {
            top: ColorRgba::new(0.2, 0.3, 0.5, 1.0),
            bottom: ColorRgba::new(0.05, 0.05, 0.1, 1.0),
        },
    ] {
        for alpha_mode in [AlphaMode::Straight, AlphaMode::Premultiplied] {
            for ss in [1_u8, 2_u8] {
                let settings = RenderSettings {
                    width: 64,
                    height: 64,
                    background: bg,
                    alpha_mode,
                    supersample: ss,
                };
                let img = render_scene_frame(&scene, 0.0, &settings).expect("matrix render");
                if matches!(bg, BackgroundMode::Transparent) {
                    assert_eq!(
                        img.pixel(0, 0),
                        [0, 0, 0, 0],
                        "far corner must stay transparent"
                    );
                    // Tri 0 (0,1,2) covers lower-right (40,40), Tri 1 (0,2,3) covers upper-left (24,24).
                    let blend_px = img.pixel(40, 40);
                    assert!(
                        blend_px[3] > 20 && blend_px[3] < 252,
                        "blend tri should have intermediate alpha, got {blend_px:?}"
                    );
                    let mask_px = img.pixel(24, 24);
                    assert_eq!(mask_px[3], 255, "mask tri above cutoff must be opaque");
                } else if matches!(bg, BackgroundMode::Solid { .. })
                    && alpha_mode == AlphaMode::Straight
                {
                    let corner = img.pixel(0, 0);
                    assert_eq!(corner[3], 255);
                    assert!(
                        corner[2] > corner[0] && corner[0] > 10,
                        "solid bg corner mismatch: {corner:?}"
                    );
                } else if matches!(bg, BackgroundMode::VerticalGradient { .. })
                    && alpha_mode == AlphaMode::Straight
                {
                    let top = img.pixel(0, 0);
                    let bot = img.pixel(0, 63);
                    assert!(
                        top[2] > bot[2] + 30,
                        "vertical gradient top ({top:?}) must be brighter than bottom ({bot:?})"
                    );
                }
                if alpha_mode == AlphaMode::Premultiplied {
                    for px in img.pixels.as_chunks::<4>().0 {
                        assert!(
                            px[0] <= px[3] && px[1] <= px[3] && px[2] <= px[3],
                            "premultiplied invariant violated: {px:?}"
                        );
                    }
                }
            }
        }
    }

    // Also confirm Mask below cutoff is cleanly discarded (alpha == 0).
    let mut below_cutoff_scene = Scene3D {
        camera: default_front_camera(),
        lighting: default_front_lighting(),
        ..Scene3D::default()
    };
    let mut cut_mesh = make_front_quad(-1.0, 1.0, -1.0, 1.0, 0.0);
    cut_mesh.materials = vec![MeshMaterial3D {
        base_color: ColorRgba::new(0.2, 0.9, 0.2, 0.3),
        alpha_mode: AlphaMode3D::Mask(0.5),
        ..MeshMaterial3D::default()
    }];
    cut_mesh.triangle_materials = vec![Some(0), Some(0)];
    below_cutoff_scene.add_object(SceneObject3D::new("cut", "Cut", cut_mesh));
    let cut_img = render_scene_frame(
        &below_cutoff_scene,
        0.0,
        &RenderSettings {
            width: 32,
            height: 32,
            background: BackgroundMode::Transparent,
            alpha_mode: AlphaMode::Straight,
            supersample: 1,
        },
    )
    .expect("mask below cutoff render");
    assert_eq!(
        cut_img.opaque_pixel_count(0),
        0,
        "mask below cutoff must discard all pixels"
    );
}

// ---------------------------------------------------------------------------
// シナリオ 2: スタジオ照明・環境光・接地影の数値健全性と境界保護
// ---------------------------------------------------------------------------

#[test]
fn s2_1_ground_shadow_screen_bounds_do_not_overflow_i32_max() {
    // Place camera looking at a valid footprint whose 8 sample points are ALL in front of near
    // (behind_near == false), while projecting to sx > i32::MAX (X case) and sy > i32::MAX (Y case).
    let cam_x = Camera3D {
        position: Vec3::new(0.0, 5.0, 10.0),
        target: Vec3::new(0.0, 0.0, 0.0),
        up: Vec3::UNIT_Y,
        fov_y_deg: 60.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    };
    let vp_x = cam_x.projection_matrix(1.0).mul_mat4(cam_x.view_matrix());

    // Choose footprint in front of camera (z = -1..1), spanning huge +X so right corners have sx >> i32::MAX
    // while keeping all 8 corners with clip.w > 0.1 (behind_near == false).
    let fp_huge_x = [ObjectShadowFootprint {
        min: Vec3::new(-1.0, 0.0, -1.0),
        max: Vec3::new(1.0e10, 1.0, 1.0),
    }];
    let sh_x = PreparedGroundShadow::build(
        &fp_huge_x,
        Vec3::new(0.0, -1.0, -0.2),
        0.65,
        0.4,
        &cam_x,
        vp_x,
        128,
        128,
    )
    .expect("X overflow footprint must still build valid ground shadow");
    assert!(
        sh_x.screen_min_x < sh_x.screen_max_x
            && sh_x.screen_min_y < sh_x.screen_max_y
            && sh_x.screen_min_y > 0
            && sh_x.screen_max_y < 128,
        "X case bounds must be tight (not behind_near fallback) and non-empty: x={}..{}, y={}..{}",
        sh_x.screen_min_x,
        sh_x.screen_max_x,
        sh_x.screen_min_y,
        sh_x.screen_max_y
    );
    let sx_alpha = sh_x.sample_shadow_alpha(
        (sh_x.screen_min_x + sh_x.screen_max_x) as f32 * 0.5,
        (sh_x.screen_min_y + sh_x.screen_max_y) as f32 * 0.5,
    );
    assert!(
        sx_alpha > 0.01 && sx_alpha <= 0.92,
        "X overflow shadow must have visible alpha inside bounds, got {sx_alpha}"
    );

    // Y-axis case: camera straight above (0, 20, 0) with up = (0, 0, -1) makes forward = (0, -1, 0)
    // exact-orthogonal to Z, so clip.w = 20.002 > 0.1 for ALL 8 sample points (behind_near == false)
    // while projecting huge +Z to sy >> i32::MAX (or negative -i32::MAX).
    let cam_y = Camera3D {
        position: Vec3::new(0.0, 20.0, 0.0),
        target: Vec3::new(0.0, 0.0, 0.0),
        up: Vec3::new(0.0, 0.0, -1.0),
        fov_y_deg: 60.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    };
    let vp_y = cam_y.projection_matrix(1.0).mul_mat4(cam_y.view_matrix());
    let fp_huge_y = [ObjectShadowFootprint {
        min: Vec3::new(-1.0, 0.0, -1.0),
        max: Vec3::new(1.0, 1.0, 1.0e10),
    }];
    let sh_y = PreparedGroundShadow::build(
        &fp_huge_y,
        Vec3::new(0.0, -1.0, -0.1),
        0.65,
        0.4,
        &cam_y,
        vp_y,
        128,
        128,
    )
    .expect("Y overflow footprint must still build valid ground shadow");
    assert!(
        sh_y.screen_min_x < sh_y.screen_max_x
            && sh_y.screen_min_y < sh_y.screen_max_y
            && sh_y.screen_min_x > 0
            && sh_y.screen_max_x < 128,
        "Y case bounds must be tight (not behind_near fallback) and non-empty: x={}..{}, y={}..{}",
        sh_y.screen_min_x,
        sh_y.screen_max_x,
        sh_y.screen_min_y,
        sh_y.screen_max_y
    );
    let sy_alpha = sh_y.sample_shadow_alpha(
        (sh_y.screen_min_x + sh_y.screen_max_x) as f32 * 0.5,
        (sh_y.screen_min_y + sh_y.screen_max_y) as f32 * 0.5,
    );
    assert!(
        sy_alpha > 0.01 && sy_alpha <= 0.92,
        "Y overflow shadow must have visible alpha inside bounds, got {sy_alpha}"
    );

    // Confirm real non-zero shadow alpha is produced with normal footprint on same camera.
    let fp_normal = [ObjectShadowFootprint {
        min: Vec3::new(-1.0, 0.0, -1.0),
        max: Vec3::new(1.0, 1.0, 1.0),
    }];
    let sh_n = PreparedGroundShadow::build(
        &fp_normal,
        Vec3::new(0.0, -1.0, -0.2),
        0.65,
        0.4,
        &cam_x,
        vp_x,
        128,
        128,
    )
    .expect("normal shadow");
    let alpha = sh_n.sample_shadow_alpha(64.0, 64.0);
    assert!(
        alpha > 0.01 && alpha <= 0.92,
        "expected visible shadow alpha, got {alpha}"
    );
}

#[test]
fn s2_2_extreme_footprints_and_invalid_camera_or_view_proj_are_safe() {
    let cam = Camera3D {
        position: Vec3::new(0.0, 3.0, 6.0),
        target: Vec3::ZERO,
        up: Vec3::UNIT_Y,
        fov_y_deg: 45.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    };
    let vp = cam.projection_matrix(1.0).mul_mat4(cam.view_matrix());

    for (label, fp, expect_far_zero) in [
        (
            "far_1e38_point",
            ObjectShadowFootprint {
                min: Vec3::new(1e38, 0.0, 1e38),
                max: Vec3::new(1e38, 1.0, 1e38),
            },
            true,
        ),
        (
            "overflow_3e38_span",
            ObjectShadowFootprint {
                min: Vec3::new(-3e38, 0.0, -3e38),
                max: Vec3::new(3e38, 1.0, 3e38),
            },
            true,
        ),
        (
            "finite_1e38_universe_span",
            ObjectShadowFootprint {
                min: Vec3::new(-1e38, 0.0, -1e38),
                max: Vec3::new(1e38, 1.0, 1e38),
            },
            false,
        ),
        (
            "inverted_min_max",
            ObjectShadowFootprint {
                min: Vec3::new(2.0, 1.0, 2.0),
                max: Vec3::new(-2.0, 0.0, -2.0),
            },
            true,
        ),
    ] {
        if let Some(sh) = PreparedGroundShadow::build(
            &[fp],
            Vec3::new(0.0, -1.0, -0.3),
            0.7,
            0.4,
            &cam,
            vp,
            64,
            64,
        ) {
            for (px, py) in [
                (0.5, 0.5),
                (32.0, 32.0),
                (f32::NAN, 10.0),
                (10.0, f32::INFINITY),
                (1e30, 1e30),
            ] {
                let a = sh.sample_shadow_alpha(px, py);
                assert!(
                    a.is_finite() && (0.0..=0.92).contains(&a),
                    "{label}: bad shadow alpha: {a}"
                );
            }
            if expect_far_zero {
                let far_a = sh.sample_shadow_alpha(0.5, 0.5);
                assert_eq!(
                    far_a, 0.0,
                    "{label}: extreme/inverted footprint must not paint far pixel"
                );
            }
        }
    }

    let fp_ok = [ObjectShadowFootprint {
        min: Vec3::new(-1.0, 0.0, -1.0),
        max: Vec3::new(1.0, 1.0, 1.0),
    }];
    // Inverted footprint with camera.position.y between normalized min.y (0.0) and max.y (1.0):
    // ground_y must be placed at normalized min.y = 0.0 (not unnormalized fp.min.y = 1.0).
    let cam_mid_y = Camera3D {
        position: Vec3::new(0.0, 0.8, 4.0),
        target: Vec3::new(0.0, 0.0, 0.0),
        ..cam
    };
    let vp_mid_y = cam_mid_y
        .projection_matrix(1.0)
        .mul_mat4(cam_mid_y.view_matrix());
    let fp_inv_y = [ObjectShadowFootprint {
        min: Vec3::new(-1.0, 1.0, -1.0),
        max: Vec3::new(1.0, 0.0, 1.0),
    }];
    let sh_norm_y = PreparedGroundShadow::build(
        &fp_ok,
        Vec3::new(0.0, -1.0, -0.3),
        0.7,
        0.4,
        &cam_mid_y,
        vp_mid_y,
        64,
        64,
    )
    .expect("normalized footprint shadow must build");
    let sh_inv_y = PreparedGroundShadow::build(
        &fp_inv_y,
        Vec3::new(0.0, -1.0, -0.3),
        0.7,
        0.4,
        &cam_mid_y,
        vp_mid_y,
        64,
        64,
    )
    .expect("inverted footprint must normalize ground_y to min(min.y, max.y) = 0.0");
    assert_eq!(
        (
            sh_inv_y.screen_min_x,
            sh_inv_y.screen_max_x,
            sh_inv_y.screen_min_y,
            sh_inv_y.screen_max_y
        ),
        (
            sh_norm_y.screen_min_x,
            sh_norm_y.screen_max_x,
            sh_norm_y.screen_min_y,
            sh_norm_y.screen_max_y
        ),
        "inverted footprint screen bounds must match normalized twin"
    );
    assert!(
        (sh_inv_y.sample_shadow_alpha(32.0, 32.0) - sh_norm_y.sample_shadow_alpha(32.0, 32.0))
            .abs()
            < 1e-6
    );
    let bad_vp = Mat4::from_cols([
        [f32::NAN, 0.0, 0.0, 0.0],
        [0.0, 1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ]);
    assert!(
        PreparedGroundShadow::build(
            &fp_ok,
            Vec3::new(0.0, -1.0, -0.3),
            0.6,
            0.4,
            &Camera3D {
                target: Vec3::new(f32::NAN, 0.0, 0.0),
                ..cam
            },
            vp,
            64,
            64,
        )
        .is_none(),
        "NaN camera target must return None"
    );
    assert!(
        PreparedGroundShadow::build(
            &fp_ok,
            Vec3::new(0.0, -1.0, -0.3),
            0.6,
            0.4,
            &Camera3D {
                up: Vec3::new(0.0, f32::INFINITY, 0.0),
                ..cam
            },
            vp,
            64,
            64,
        )
        .is_none(),
        "Inf camera up must return None"
    );
    assert!(
        PreparedGroundShadow::build(
            &fp_ok,
            Vec3::new(0.0, -1.0, -0.3),
            0.6,
            0.4,
            &Camera3D {
                roll_deg: f32::NAN,
                ..cam
            },
            vp,
            64,
            64,
        )
        .is_none(),
        "NaN camera roll_deg must return None"
    );
    assert!(
        PreparedGroundShadow::build(
            &fp_ok,
            Vec3::new(0.0, -1.0, -0.3),
            0.6,
            0.4,
            &cam,
            bad_vp,
            64,
            64
        )
        .is_none(),
        "non-finite view_proj must return None"
    );
}

#[test]
fn s2_3_composite_under_transparent_rgba_bounds_and_porter_duff() {
    let cam = Camera3D {
        position: Vec3::new(0.0, 3.0, 6.0),
        target: Vec3::ZERO,
        up: Vec3::UNIT_Y,
        fov_y_deg: 45.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    };
    let vp = cam.projection_matrix(1.0).mul_mat4(cam.view_matrix());
    let fp = [ObjectShadowFootprint {
        min: Vec3::new(-1.0, 0.0, -1.0),
        max: Vec3::new(1.0, 1.0, 1.0),
    }];
    let sh =
        PreparedGroundShadow::build(&fp, Vec3::new(0.0, -1.0, -0.2), 0.7, 0.4, &cam, vp, 64, 64)
            .expect("valid shadow");

    // Bounds safety: zero width, short slice, non-multiple-of-4 slice must not panic.
    let mut empty = Vec::new();
    sh.composite_under_transparent_rgba(&mut empty, 0, AlphaMode::Premultiplied);
    let mut short = vec![0_u8; 16];
    sh.composite_under_transparent_rgba(&mut short, 64, AlphaMode::Premultiplied);
    let mut odd = vec![0_u8; 64 * 20 * 4 + 3];
    sh.composite_under_transparent_rgba(&mut odd, 64, AlphaMode::Straight);

    // Positive control: exact Porter-Duff fg OVER shadow on both Premultiplied & Straight.
    for alpha_mode in [AlphaMode::Premultiplied, AlphaMode::Straight] {
        let mut buf = vec![0_u8; 64 * 64 * 4];
        let cx = 32_usize;
        let cy = 32_usize;
        let sa = sh.sample_shadow_alpha(cx as f32 + 0.5, cy as f32 + 0.5);
        assert!(
            sa > 0.05,
            "center should have visible shadow alpha, got {sa}"
        );

        // Place translucent foreground at (32, 32)
        let idx = (cy * 64 + cx) * 4;
        if alpha_mode == AlphaMode::Premultiplied {
            buf[idx..idx + 4].copy_from_slice(&[128, 0, 0, 128]);
        } else {
            buf[idx..idx + 4].copy_from_slice(&[255, 0, 0, 128]);
        }
        sh.composite_under_transparent_rgba(&mut buf, 64, alpha_mode);

        // Far corner stays completely transparent.
        assert_eq!(
            &buf[0..4],
            &[0, 0, 0, 0],
            "far corner must stay transparent"
        );
        // Under-object transparent neighbor gets pure shadow (0,0,0,a) with 0 < a < 255.
        let n_idx = (cy * 64 + (cx + 1)) * 4;
        assert_eq!(buf[n_idx], 0);
        assert_eq!(buf[n_idx + 1], 0);
        assert_eq!(buf[n_idx + 2], 0);
        assert!(buf[n_idx + 3] > 5 && buf[n_idx + 3] < 255);

        // Semi-transparent foreground over shadow follows exact Porter-Duff.
        let fg_a = 128.0_f32 / 255.0;
        let exp_a = fg_a + sa * (1.0 - fg_a);
        assert!(
            (f32::from(buf[idx + 3]) / 255.0 - exp_a).abs() < 0.02,
            "{alpha_mode:?}: alpha mismatch got={} expected={exp_a}",
            buf[idx + 3]
        );
        if alpha_mode == AlphaMode::Premultiplied {
            assert_eq!(
                buf[idx], 128,
                "premultiplied FG RGB must stay unchanged over black shadow"
            );
        } else {
            let exp_r = fg_a / exp_a;
            assert!(
                (f32::from(buf[idx]) / 255.0 - exp_r).abs() < 0.02,
                "straight FG R mismatch got={} expected={}",
                buf[idx],
                exp_r * 255.0
            );
        }
    }
}

#[test]
fn s2_4_unnormalized_zero_normals_and_rim_clamp_and_preset_controls() {
    let unit_diag = Vec3::new(FRAC_1_SQRT_2, FRAC_1_SQRT_2, 0.0);
    let expected_irr = sample_studio_environment_irradiance(StudioEnvPreset::WarmSunset, unit_diag);
    let expected_rim =
        evaluate_studio_rim_and_fill(StudioEnvPreset::CyberNeon, unit_diag, 0.25, 1.0);

    for n in [
        Vec3::new(10.0, 10.0, 0.0),
        Vec3::new(1e38, 1e38, 0.0),
        Vec3::new(0.2, 0.2, 0.0),
    ] {
        let irr = sample_studio_environment_irradiance(StudioEnvPreset::WarmSunset, n);
        assert!(
            (irr - expected_irr).length() < 1e-4,
            "irradiance must normalize {n:?}: got={irr:?}, expected={expected_irr:?}"
        );
        let rim = evaluate_studio_rim_and_fill(StudioEnvPreset::CyberNeon, n, 0.25, 1.0);
        assert!(
            (rim - expected_rim).length() < 1e-4,
            "rim/fill must normalize {n:?}: got={rim:?}, expected={expected_rim:?}"
        );
    }

    // Zero-length normal falls back cleanly to UNIT_Y.
    assert_eq!(
        sample_studio_environment_irradiance(StudioEnvPreset::NaturalDaylight, Vec3::ZERO),
        sample_studio_environment_irradiance(StudioEnvPreset::NaturalDaylight, Vec3::UNIT_Y)
    );
    assert_eq!(
        evaluate_studio_rim_and_fill(StudioEnvPreset::StudioSoftbox, Vec3::ZERO, 0.2, 0.8),
        evaluate_studio_rim_and_fill(StudioEnvPreset::StudioSoftbox, Vec3::UNIT_Y, 0.2, 0.8)
    );

    // Huge rim_intensity clamps cleanly to 2.0.
    let rim_100 = evaluate_studio_rim_and_fill(StudioEnvPreset::CyberNeon, unit_diag, 0.1, 100.0);
    let rim_2 = evaluate_studio_rim_and_fill(StudioEnvPreset::CyberNeon, unit_diag, 0.1, 2.0);
    assert!(
        (rim_100 - rim_2).length() < 1e-5,
        "rim_intensity=100.0 must clamp to 2.0: got={rim_100:?}, expected={rim_2:?}"
    );

    // Negative control: StudioEnvPreset::None returns Vec3::ZERO.
    assert_eq!(
        sample_studio_environment(StudioEnvPreset::None, Vec3::UNIT_Y, 0.2),
        Vec3::ZERO
    );
    assert_eq!(
        sample_studio_environment_irradiance(StudioEnvPreset::None, Vec3::UNIT_Y),
        Vec3::ZERO
    );

    // Positive controls: 4 active presets return distinct non-zero samples.
    let presets = [
        StudioEnvPreset::StudioSoftbox,
        StudioEnvPreset::WarmSunset,
        StudioEnvPreset::CyberNeon,
        StudioEnvPreset::NaturalDaylight,
    ];
    let samples: Vec<Vec3> = presets
        .iter()
        .map(|&p| sample_studio_environment(p, Vec3::new(0.6, 0.2, 0.7), 0.15))
        .collect();
    for (i, a) in samples.iter().enumerate() {
        assert!(
            a.is_finite() && a.length() > 0.1,
            "preset {:?} too dim: {a:?}",
            presets[i]
        );
        for (j, b) in samples.iter().enumerate().skip(i + 1) {
            assert!(
                (*a - *b).length() > 0.1,
                "presets {:?} and {:?} must differ",
                presets[i],
                presets[j]
            );
        }
    }
}

// ---------------------------------------------------------------------------
// シナリオ 3: 被写界深度（DoF / ボケ）の境界保護・奥行き安全性・品質保持
// ---------------------------------------------------------------------------

#[test]
fn s3_1_dof_dimension_overflow_and_empty_active_rect_guards() {
    let cam = Camera3D::default();
    let dof = DepthOfFieldConfig {
        enabled: true,
        focus_distance: 5.0,
        focus_range: 1.0,
        blur_radius: 8.0,
        auto_focus_subject: false,
    };

    // Overflow (0x8000_0000, 0x8000_0000) wraps to 0 on 64-bit without checked_mul!
    let mut small = vec![42_u8; 64];
    let depth = vec![0.99_f32; 16];
    let orig = small.clone();
    apply_depth_of_field_rgba(
        &mut small,
        &depth,
        0x8000_0000,
        0x8000_0000,
        (0, 4, 0, 4),
        &cam,
        &dof,
        AlphaMode::Straight,
        false,
    );
    assert_eq!(small, orig, "overflow dimensions must return untouched");

    // 0x0 and short buffers return untouched.
    apply_depth_of_field_rgba(
        &mut small,
        &depth,
        0,
        0,
        (0, 0, 0, 0),
        &cam,
        &dof,
        AlphaMode::Straight,
        false,
    );
    assert_eq!(small, orig);
    apply_depth_of_field_rgba(
        &mut small,
        &depth,
        10,
        10,
        (0, 10, 0, 10),
        &cam,
        &dof,
        AlphaMode::Straight,
        false,
    );
    assert_eq!(small, orig);

    // Empty / inverted active_rect with blur_radius=8.0 (pad=8 >= 6) must NOT touch
    // non-uniform out-of-focus pixels sitting inside the padded region.
    let w = 32_u32;
    let h = 32_u32;
    let mut img = vec![0_u8; (w * h * 4) as usize];
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            let v = if (x / 2 + y / 2).is_multiple_of(2) {
                255
            } else {
                0
            };
            img[idx..idx + 4].copy_from_slice(&[v, v, v, 255]);
        }
    }
    let ndc = vec![0.99_f32; (w * h) as usize];
    let img_orig = img.clone();
    for rect in [(10, 10, 5, 5), (20, 10, 0, 10), (0, 10, 20, 10)] {
        apply_depth_of_field_rgba(
            &mut img,
            &ndc,
            w,
            h,
            rect,
            &cam,
            &dof,
            AlphaMode::Straight,
            false,
        );
        assert_eq!(
            img, img_orig,
            "empty/inverted active_rect {rect:?} must leave image untouched"
        );
    }
}

#[test]
fn s3_2_ndc_z_to_camera_distance_negative_rejection_and_far_precision() {
    assert_eq!(ndc_z_to_camera_distance(0.0, 0.1, 100.0), 0.1);
    assert!(ndc_z_to_camera_distance(1.0, 0.1, 100.0).is_infinite());

    // Negative ndc_z must be rejected as INFINITY, never clamped to near.
    for z in [-0.5_f32, -1e-3, -f32::MAX] {
        assert!(
            ndc_z_to_camera_distance(z, 0.1, 100.0).is_infinite(),
            "negative ndc_z={z} must return INFINITY"
        );
    }

    // Existing contract preserved.
    assert!(ndc_z_to_camera_distance(0.5, 0.0, 100.0).is_infinite());
    assert!(ndc_z_to_camera_distance(0.5, 10.0, 5.0).is_infinite());
    assert!(ndc_z_to_camera_distance(0.5, f32::NAN, 100.0).is_infinite());
    assert!(ndc_z_to_camera_distance(0.5, 1e25, 2e25).is_infinite());

    // High-precision monotonicity near far plane with large near/far ratio.
    let near = 0.01_f32;
    let far = 10_000.0_f32;
    let zs = [1.0_f32 - 1e-6, 1.0_f32 - 5e-7, 1.0_f32 - 2e-7];
    let ds: Vec<f32> = zs
        .iter()
        .map(|&z| {
            let d = ndc_z_to_camera_distance(z, near, far);
            let exp = (f64::from(far) * f64::from(near))
                / (f64::from(far) - f64::from(z) * (f64::from(far) - f64::from(near)));
            assert!(
                d.is_finite() && ((f64::from(d) - exp).abs() / exp) < 1e-5,
                "z={z}: got {d}, expected f64 analytic {exp}"
            );
            d
        })
        .collect();
    assert!(
        ds[0] < ds[1] && ds[1] < ds[2],
        "expected strict monotonicity near far: {ds:?}"
    );
}

#[test]
fn s3_3_coc_bounds_negative_depth_isolation_and_focus_distance_f64() {
    assert_eq!(compute_coc_px(0.0, 5.0, 1.0, 8.0), 0.0);
    assert_eq!(compute_coc_px(-5.0, 5.0, 1.0, 8.0), 0.0);
    assert_eq!(compute_coc_px(10.0, -5.0, 1.0, 8.0), 0.0);
    assert_eq!(compute_coc_px(10.0, 0.0, 1.0, 8.0), 0.0);
    assert_eq!(compute_coc_px(10.0, 5.0, 0.0, 8.0), 0.0);
    assert_eq!(compute_coc_px(10.0, 5.0, -2.0, 8.0), 0.0);

    // Huge blur_radius must clamp cleanly to 24.0 (matching exact value at 24.0 and > 0.0).
    let coc_huge = compute_coc_px(20.0, 5.0, 1.0, 1e30);
    let coc_24 = compute_coc_px(20.0, 5.0, 1.0, 24.0);
    assert!(coc_24 > 1.0, "expected visible CoC > 1.0, got {coc_24}");
    assert_eq!(coc_huge, coc_24, "huge blur_radius must clamp to 24.0");

    // Negative ndc_depth sprinkled next to in-focus plane must NOT scatter fake foreground bokeh.
    let w = 32_u32;
    let h = 32_u32;
    let ndc_at_5 = (200.0 * (5.0 - 0.1) / (5.0 * (200.0 - 0.1))) as f32;
    let mut img = vec![0_u8; (w * h * 4) as usize];
    let mut ndc = vec![ndc_at_5; (w * h) as usize];
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            let v = if x < 16 { 255 } else { 0 };
            img[idx..idx + 4].copy_from_slice(&[v, 0, 0, 255]);
            if x < 16 {
                ndc[(y * w + x) as usize] = -0.5; // invalid negative depth!
            }
        }
    }
    let orig = img.clone();
    let cam = Camera3D::default();
    let dof = DepthOfFieldConfig {
        enabled: true,
        focus_distance: 5.0,
        focus_range: 1.2,
        blur_radius: 10.0,
        auto_focus_subject: false,
    };
    apply_depth_of_field_rgba(
        &mut img,
        &ndc,
        w,
        h,
        (0, w, 0, h),
        &cam,
        &dof,
        AlphaMode::Straight,
        false,
    );
    assert_eq!(
        img, orig,
        "negative ndc_depth pixels must not bleed fake bokeh onto sharp plane"
    );

    // resolve_focus_distance in f64: huge distances clamp to 500.0, normal returns 8.0, NaN returns 5.0.
    let auto_dof = DepthOfFieldConfig {
        auto_focus_subject: true,
        ..dof
    };
    assert_eq!(
        auto_dof.resolve_focus_distance(&Camera3D {
            position: Vec3::new(-1e20, 0.0, 0.0),
            target: Vec3::new(1e20, 0.0, 0.0),
            ..cam
        }),
        500.0
    );
    assert_eq!(
        auto_dof.resolve_focus_distance(&Camera3D {
            position: Vec3::new(-1e38, 0.0, 0.0),
            target: Vec3::new(1e38, 0.0, 0.0),
            ..cam
        }),
        500.0
    );
    assert!(
        (auto_dof.resolve_focus_distance(&Camera3D {
            position: Vec3::new(0.0, 0.0, 8.0),
            target: Vec3::ZERO,
            ..cam
        }) - 8.0)
            .abs()
            < 1e-4
    );
    assert_eq!(
        auto_dof.resolve_focus_distance(&Camera3D {
            position: Vec3::new(f32::NAN, 0.0, 0.0),
            target: Vec3::ZERO,
            ..cam
        }),
        5.0
    );
}

#[test]
fn s3_4_dof_transparent_magenta_no_leak_and_parallel_determinism() {
    // roi_h == 64 exercises the real parallel worker band split in apply_depth_of_field_rgba.
    let w = 64_u32;
    let h = 64_u32;
    let ndc_at_5 = (200.0 * (5.0 - 0.1) / (5.0 * (200.0 - 0.1))) as f32;
    let ndc_far = 0.995_f32; // linear depth ~18.2 -> coc > 2.0

    let make_scene = |trans_rgb: [u8; 3]| -> (Vec<u8>, Vec<f32>) {
        let mut rgba = vec![0_u8; (w * h * 4) as usize];
        let mut ndc = vec![ndc_far; (w * h) as usize];
        for y in 0..h {
            for x in 0..w {
                let idx = ((y * w + x) * 4) as usize;
                if x < 24 {
                    // Transparent background with either extreme magenta or black RGB.
                    rgba[idx..idx + 4].copy_from_slice(&[
                        trans_rgb[0],
                        trans_rgb[1],
                        trans_rgb[2],
                        0,
                    ]);
                    ndc[(y * w + x) as usize] = f32::INFINITY;
                } else if x < 44 {
                    // Out-of-focus green opaque strip (coc > 2.0) adjacent to transparent magenta.
                    let bright = if ((x + y) % 4) < 2 { 220 } else { 80 };
                    rgba[idx..idx + 4].copy_from_slice(&[30, bright, 40, 255]);
                    ndc[(y * w + x) as usize] = ndc_far;
                } else {
                    // In-focus sharp cyan checkerboard.
                    let c = if (x / 2 + y / 2).is_multiple_of(2) {
                        240
                    } else {
                        20
                    };
                    rgba[idx..idx + 4].copy_from_slice(&[0, c, c, 255]);
                    ndc[(y * w + x) as usize] = ndc_at_5;
                }
            }
        }
        (rgba, ndc)
    };

    let cam = Camera3D::default();
    let dof = DepthOfFieldConfig {
        enabled: true,
        focus_distance: 5.0,
        focus_range: 1.0,
        blur_radius: 10.0,
        auto_focus_subject: false,
    };

    let (mut mag_serial, ndc) = make_scene([255, 0, 255]);
    let (mut blk_serial, _) = make_scene([0, 0, 0]);
    let mut mag_parallel = mag_serial.clone();
    let orig_mag = mag_serial.clone();

    apply_depth_of_field_rgba(
        &mut mag_serial,
        &ndc,
        w,
        h,
        (0, w, 0, h),
        &cam,
        &dof,
        AlphaMode::Straight,
        false,
    );
    apply_depth_of_field_rgba(
        &mut blk_serial,
        &ndc,
        w,
        h,
        (0, w, 0, h),
        &cam,
        &dof,
        AlphaMode::Straight,
        false,
    );
    apply_depth_of_field_rgba(
        &mut mag_parallel,
        &ndc,
        w,
        h,
        (0, w, 0, h),
        &cam,
        &dof,
        AlphaMode::Straight,
        true,
    );

    // Zero magenta leak: blurred pixels (x >= 24) and any semi-transparent bokeh halo
    // in x < 24 must be bit-identical regardless of RGB under alpha == 0.
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            let pm = &mag_serial[idx..idx + 4];
            let pb = &blk_serial[idx..idx + 4];
            if x >= 24 || pm[3] > 0 || pb[3] > 0 {
                assert_eq!(
                    pm, pb,
                    "transparent magenta leaked RGB at ({x},{y}): mag={pm:?}, blk={pb:?}"
                );
            }
        }
    }
    // Parallel vs single-thread must be bit-identical.
    assert_eq!(
        mag_serial, mag_parallel,
        "parallel DoF must match single-thread output bit-for-bit"
    );

    // Out-of-focus green strip must visibly blur while sharp right strip stays bit-exact.
    let mut oof_diff = 0usize;
    let mut sharp_diff = 0usize;
    for y in 0..h {
        for x in 24..w {
            let idx = ((y * w + x) * 4) as usize;
            if x < 44 && mag_serial[idx..idx + 4] != orig_mag[idx..idx + 4] {
                oof_diff += 1;
            } else if x >= 44 && mag_serial[idx..idx + 4] != orig_mag[idx..idx + 4] {
                sharp_diff += 1;
            }
        }
    }
    assert!(
        oof_diff > 200,
        "out-of-focus region must blur visibly, got {oof_diff}"
    );
    assert_eq!(
        sharp_diff, 0,
        "in-focus region must stay bit-exact sharp, got {sharp_diff}"
    );
}
