use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

use shitateya_core::features::scene3d::adapters::{
    FfmpegScene3DVideoAdapter, FsScene3DAssetAdapter,
};
use shitateya_core::features::scene3d::application::flows::Scene3DFlows;
use shitateya_core::features::scene3d::application::ports::{Scene3DAssetPort, VideoExportFormat};
use shitateya_core::features::scene3d::domain::{
    create_extruded_text_mesh, create_primitive_mesh, evaluate_easing, parse_glb_bytes,
    parse_obj_str, AlphaMode, AmbientLight, BackgroundMode, Camera3D, CameraKeyframe, ColorRgb,
    ColorRgba, DirectionalLight, EasingKind, LightingRig, Material3D, PointLight, PrimitiveKind,
    RenderSettings, RgbaImageBuffer, Scene3D, Scene3DError, SceneObject3D, Text3DConfig,
    Transform3D, TransformKeyframe, Vec3,
};
use shitateya_core::media_binaries::{media_command, MediaBinary};

static SCENARIO_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempScene3DDir {
    root: PathBuf,
}

impl TempScene3DDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_scene3d_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp scene3d scenario directory should be created");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempScene3DDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

/// Builds a spec-compliant minimal glTF 2.0 binary (`.glb`) representing a centered 3D quad
/// (2 triangles, 4 vertices with POSITION + NORMAL + u16 indices) for scenario testing.
fn build_minimal_valid_glb() -> Vec<u8> {
    let positions: [[f32; 3]; 4] = [
        [-1.0, -1.0, 0.0],
        [1.0, -1.0, 0.0],
        [1.0, 1.0, 0.0],
        [-1.0, 1.0, 0.0],
    ];
    let normals: [[f32; 3]; 4] = [
        [0.0, 0.0, 1.0],
        [0.0, 0.0, 1.0],
        [0.0, 0.0, 1.0],
        [0.0, 0.0, 1.0],
    ];
    let indices: [u16; 6] = [0, 1, 2, 0, 2, 3];

    let mut bin = Vec::new();
    let pos_offset = bin.len();
    for p in positions {
        for c in p {
            bin.extend_from_slice(&c.to_le_bytes());
        }
    }
    let pos_len = bin.len() - pos_offset;

    let norm_offset = bin.len();
    for n in normals {
        for c in n {
            bin.extend_from_slice(&c.to_le_bytes());
        }
    }
    let norm_len = bin.len() - norm_offset;

    let idx_offset = bin.len();
    for idx in indices {
        bin.extend_from_slice(&idx.to_le_bytes());
    }
    let idx_len = bin.len() - idx_offset;
    while bin.len() % 4 != 0 {
        bin.push(0);
    }

    let json = format!(
        r#"{{
            "asset": {{"version": "2.0"}},
            "scene": 0,
            "scenes": [{{"nodes": [0]}}],
            "nodes": [{{"mesh": 0}}],
            "meshes": [{{
                "name": "MinimalGlbQuad",
                "primitives": [{{
                    "attributes": {{"POSITION": 0, "NORMAL": 1}},
                    "indices": 2,
                    "mode": 4
                }}]
            }}],
            "buffers": [{{"byteLength": {}}}],
            "bufferViews": [
                {{"buffer": 0, "byteOffset": {pos_offset}, "byteLength": {pos_len}}},
                {{"buffer": 0, "byteOffset": {norm_offset}, "byteLength": {norm_len}}},
                {{"buffer": 0, "byteOffset": {idx_offset}, "byteLength": {idx_len}}}
            ],
            "accessors": [
                {{"bufferView": 0, "componentType": 5126, "count": 4, "type": "VEC3"}},
                {{"bufferView": 1, "componentType": 5126, "count": 4, "type": "VEC3"}},
                {{"bufferView": 2, "componentType": 5123, "count": 6, "type": "SCALAR"}}
            ]
        }}"#,
        bin.len()
    );

    let mut json_bytes = json.into_bytes();
    while json_bytes.len() % 4 != 0 {
        json_bytes.push(b' ');
    }

    let total_length = 12 + 8 + json_bytes.len() + 8 + bin.len();
    let mut glb = Vec::with_capacity(total_length);
    glb.extend_from_slice(b"glTF");
    glb.extend_from_slice(&2_u32.to_le_bytes());
    glb.extend_from_slice(&(total_length as u32).to_le_bytes());

    // JSON chunk
    glb.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x4E4F_534A_u32.to_le_bytes());
    glb.extend_from_slice(&json_bytes);

    // BIN chunk
    glb.extend_from_slice(&(bin.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x004E_4942_u32.to_le_bytes());
    glb.extend_from_slice(&bin);

    glb
}

#[test]
fn scenario_1_obj_mesh_renders_to_transparent_background_and_roundtrips_png() {
    let tmp = TempScene3DDir::new("obj_transparent_png");
    let obj_path = tmp.path("cube.obj");
    let png_path = tmp.path("cube_transparent.png");

    // Wavefront OBJ cube with quad faces (exercises fan triangulation + face normal synthesis)
    let obj_source = r#"
# Shitateya scenario cube
o ScenarioCube
v -0.8 -0.8  0.8
v  0.8 -0.8  0.8
v  0.8  0.8  0.8
v -0.8  0.8  0.8
v -0.8 -0.8 -0.8
v  0.8 -0.8 -0.8
v  0.8  0.8 -0.8
v -0.8  0.8 -0.8
f 1 2 3 4
f 6 5 8 7
f 2 6 7 3
f 5 1 4 8
f 4 3 7 8
f 5 6 2 1
"#;
    fs::write(&obj_path, obj_source).expect("write test obj file");

    let assets = FsScene3DAssetAdapter;
    let video = FfmpegScene3DVideoAdapter;
    let flows = Scene3DFlows::new(&assets, &video);

    let mut cube_obj = flows
        .load_scene_object_from_file(
            "cube-1",
            "Imported Cube",
            obj_path.to_str().unwrap(),
            Transform3D {
                position: Vec3::ZERO,
                rotation_deg: Vec3::new(15.0, 28.0, 0.0),
                scale: Vec3::ONE,
            },
            Material3D {
                base_color: ColorRgba::new(0.25, 0.58, 0.95, 1.0),
                metallic: 0.2,
                roughness: 0.35,
                emissive: ColorRgb::BLACK,
                double_sided: true,
            },
        )
        .expect("OBJ mesh should load and validate cleanly");
    cube_obj.mesh = cube_obj.mesh.normalize_to_bounds(1.8);
    assert_eq!(cube_obj.mesh.triangle_count(), 12);

    let mut scene = Scene3D::new();
    scene.camera = Camera3D {
        position: Vec3::new(0.0, 0.0, 4.5),
        target: Vec3::ZERO,
        ..Camera3D::default()
    };
    scene.add_object(cube_obj);

    let settings = RenderSettings {
        width: 240,
        height: 180,
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Straight,
        supersample: 1,
    };

    let outcome = flows
        .render_frame_to_png(&scene, 0.0, &settings, png_path.to_str().unwrap())
        .expect("transparent 3D PNG render should succeed");
    assert_eq!(outcome.width, 240);
    assert_eq!(outcome.height, 180);
    assert!(
        outcome.opaque_pixels > 1_500,
        "rendered OBJ cube should cover significant pixels, got {}",
        outcome.opaque_pixels
    );

    // Reload PNG from disk and verify opaque center & transparent outer border
    let reloaded = assets
        .read_rgba_image(png_path.to_str().unwrap())
        .expect("saved PNG should decode cleanly");
    assert_eq!(reloaded.width, 240);
    assert_eq!(reloaded.height, 180);

    let center = reloaded.pixel(120, 90);
    assert_eq!(
        center[3], 255,
        "center pixel of rendered OBJ cube must be fully opaque, got {:?}",
        center
    );
    assert!(
        center[2] > center[0],
        "blue-tinted cube material should have B > R at center, got {:?}",
        center
    );

    for (x, y) in [(0, 0), (239, 0), (0, 179), (239, 179)] {
        let corner = reloaded.pixel(x, y);
        assert_eq!(
            corner[3], 0,
            "outer corner ({x},{y}) must remain fully transparent, got {:?}",
            corner
        );
    }

    // Invalid OBJ must return a clear ParseError
    assert!(matches!(
        parse_obj_str("v 0 0 0\nf 1 99 2\n", "broken"),
        Err(Scene3DError::ParseError(_))
    ));
}

#[test]
fn scenario_2_minimal_valid_glb_parses_geometry_and_renders_cleanly() {
    let tmp = TempScene3DDir::new("glb_import");
    let glb_path = tmp.path("minimal_quad.glb");
    let glb_bytes = build_minimal_valid_glb();
    fs::write(&glb_path, &glb_bytes).expect("write minimal GLB file");

    let assets = FsScene3DAssetAdapter;
    let video = FfmpegScene3DVideoAdapter;
    let flows = Scene3DFlows::new(&assets, &video);

    let mesh = flows
        .load_mesh_from_file(glb_path.to_str().unwrap())
        .expect("minimal valid GLB should parse cleanly");
    assert_eq!(mesh.name, "MinimalGlbQuad");
    assert_eq!(mesh.vertices.len(), 4);
    assert_eq!(mesh.triangle_count(), 2);

    let mut scene = Scene3D::new();
    scene.camera = Camera3D {
        position: Vec3::new(0.0, 0.0, 4.0),
        target: Vec3::ZERO,
        ..Camera3D::default()
    };
    let mut obj = SceneObject3D::new("glb-1", "GLB Quad", mesh);
    obj.material.base_color = ColorRgba::new(0.92, 0.42, 0.18, 1.0);
    scene.add_object(obj);

    let settings = RenderSettings {
        width: 160,
        height: 120,
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Premultiplied,
        supersample: 2,
    };
    let rendered = flows
        .render_frame(&scene, 0.0, &settings)
        .expect("GLB mesh should render cleanly with 2x SSAA");
    assert!(
        rendered.opaque_pixel_count(200) > 1_200,
        "GLB quad should render solid opaque pixels"
    );
    assert_eq!(rendered.pixel(80, 60)[3], 255);
    assert_eq!(rendered.pixel(0, 0)[3], 0);

    // Corrupt / truncated GLB must fail explicitly with ParseError
    assert!(matches!(
        parse_glb_bytes(b"NOT_A_GLB_HEADER", "corrupt"),
        Err(Scene3DError::ParseError(_))
    ));
    assert!(matches!(
        parse_glb_bytes(&glb_bytes[..20], "truncated"),
        Err(Scene3DError::ParseError(_))
    ));
}

#[test]
fn scenario_3_extruded_3d_text_luminance_responds_markedly_to_lighting_direction_and_intensity() {
    let text_mesh = create_extruded_text_mesh(&Text3DConfig {
        text: "HERO".to_string(),
        depth: 0.40,
        height: 1.25,
        letter_spacing: 0.14,
    })
    .expect("3D extruded text mesh should generate cleanly");
    assert!(
        text_mesh.triangle_count() >= 100,
        "3D extruded text should produce rich multi-face geometry"
    );

    let assets = FsScene3DAssetAdapter;
    let video = FfmpegScene3DVideoAdapter;
    let flows = Scene3DFlows::new(&assets, &video);

    let mut base_scene = Scene3D::new();
    base_scene.camera = Camera3D {
        position: Vec3::new(0.0, 0.0, 5.2),
        target: Vec3::ZERO,
        fov_y_deg: 42.0,
        ..Camera3D::default()
    };
    let mut text_obj = SceneObject3D::new("title-1", "3D Title", text_mesh);
    text_obj.material = Material3D {
        base_color: ColorRgba::new(0.90, 0.92, 0.96, 1.0),
        metallic: 0.10,
        roughness: 0.40,
        emissive: ColorRgb::BLACK,
        double_sided: true,
    };
    base_scene.add_object(text_obj);

    let settings = RenderSettings {
        width: 240,
        height: 120,
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Straight,
        supersample: 1,
    };

    // Case A: Backlight only (light rays traveling +Z hit only the rear face, leaving front face in ambient shadow)
    let mut backlit_scene = base_scene.clone();
    backlit_scene.lighting = LightingRig {
        ambient: AmbientLight {
            color: ColorRgb::WHITE,
            intensity: 0.08,
        },
        directional_lights: vec![DirectionalLight {
            direction: Vec3::new(0.0, 0.0, 1.0),
            color: ColorRgb::WHITE,
            intensity: 1.5,
            enabled: true,
        }],
        point_lights: Vec::new(),
        ..LightingRig::default()
    };
    let backlit_img = flows
        .render_frame(&backlit_scene, 0.0, &settings)
        .expect("backlit 3D text render should succeed");

    // Case B: Strong frontal key + frontal point fill light
    let mut frontlit_scene = base_scene;
    frontlit_scene.lighting = LightingRig {
        ambient: AmbientLight {
            color: ColorRgb::WHITE,
            intensity: 0.15,
        },
        directional_lights: vec![DirectionalLight {
            direction: Vec3::new(0.0, -0.1, -1.0),
            color: ColorRgb::WHITE,
            intensity: 2.2,
            enabled: true,
        }],
        point_lights: vec![PointLight {
            position: Vec3::new(0.0, 0.4, 4.0),
            color: ColorRgb::WHITE,
            intensity: 1.4,
            range: 12.0,
            enabled: true,
        }],
        ..LightingRig::default()
    };
    let frontlit_img = flows
        .render_frame(&frontlit_scene, 0.0, &settings)
        .expect("frontlit 3D text render should succeed");

    let backlit_pixels = backlit_img.opaque_pixel_count(128);
    let frontlit_pixels = frontlit_img.opaque_pixel_count(128);
    assert!(
        backlit_pixels > 800 && frontlit_pixels > 800,
        "3D text should occupy visible pixels (backlit={backlit_pixels}, frontlit={frontlit_pixels})"
    );

    let backlit_luma = backlit_img.mean_luminance_of_opaque(128);
    let frontlit_luma = frontlit_img.mean_luminance_of_opaque(128);
    assert!(
        frontlit_luma > backlit_luma + 95.0,
        "strong frontal lighting must markedly brighten 3D text compared to backlight \
         (backlit={backlit_luma:.1}, frontlit={frontlit_luma:.1})"
    );
}

#[test]
fn scenario_4_camera_and_object_keyframes_shift_rendered_centroid_over_time() {
    // Verify easing curves (Linear, EaseInOut, CubicBezier) evaluate accurately
    assert!((evaluate_easing(EasingKind::Linear, 0.25) - 0.25).abs() < 1e-5);
    assert!(evaluate_easing(EasingKind::EaseInOut, 0.25) < 0.25);
    assert!((evaluate_easing(EasingKind::EaseInOut, 0.5) - 0.5).abs() < 1e-5);
    let bezier_mid = evaluate_easing(
        EasingKind::CubicBezier {
            x1: 0.2,
            y1: 0.9,
            x2: 0.4,
            y2: 1.0,
        },
        0.5,
    );
    assert!(
        bezier_mid > 0.7,
        "fast-out CubicBezier at t=0.5 should exceed 0.7, got {bezier_mid:.3}"
    );

    // Exercise all 5 built-in primitives validate cleanly
    for kind in [
        PrimitiveKind::Cube,
        PrimitiveKind::Sphere,
        PrimitiveKind::Plane,
        PrimitiveKind::Cylinder,
        PrimitiveKind::Torus,
    ] {
        create_primitive_mesh(kind)
            .validate()
            .expect("every built-in primitive mesh must be valid");
    }

    let mut scene = Scene3D::new();
    scene.camera = Camera3D {
        position: Vec3::new(0.0, 0.0, 6.0),
        target: Vec3::ZERO,
        fov_y_deg: 45.0,
        ..Camera3D::default()
    };
    scene.camera_keyframes = vec![
        CameraKeyframe {
            time_sec: 0.0,
            position: Vec3::new(-0.6, 0.2, 6.2),
            target: Vec3::ZERO,
            fov_y_deg: 46.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: false,
        },
        CameraKeyframe {
            time_sec: 1.0,
            position: Vec3::new(0.6, -0.2, 5.6),
            target: Vec3::ZERO,
            fov_y_deg: 42.0,
            roll_deg: 6.0,
            easing: EasingKind::EaseInOut,
            hold: false,
        },
    ];

    let mut torus = SceneObject3D::new(
        "torus-1",
        "Animated Torus",
        create_primitive_mesh(PrimitiveKind::Torus),
    );
    torus.keyframes = vec![
        TransformKeyframe {
            time_sec: 0.0,
            transform: Transform3D {
                position: Vec3::new(-1.5, -0.6, 0.0),
                rotation_deg: Vec3::new(0.0, 0.0, 0.0),
                scale: Vec3::new(0.85, 0.85, 0.85),
            },
            easing: EasingKind::Linear,
        },
        TransformKeyframe {
            time_sec: 1.0,
            transform: Transform3D {
                position: Vec3::new(1.5, 0.7, 0.0),
                rotation_deg: Vec3::new(20.0, 75.0, 0.0),
                scale: Vec3::new(1.0, 1.0, 1.0),
            },
            easing: EasingKind::CubicBezier {
                x1: 0.25,
                y1: 0.1,
                x2: 0.25,
                y2: 1.0,
            },
        },
    ];
    scene.add_object(torus);

    let assets = FsScene3DAssetAdapter;
    let video = FfmpegScene3DVideoAdapter;
    let flows = Scene3DFlows::new(&assets, &video);
    let settings = RenderSettings {
        width: 240,
        height: 160,
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Straight,
        supersample: 1,
    };

    let frame_0 = flows
        .render_frame(&scene, 0.0, &settings)
        .expect("frame at t=0.0s should render");
    let frame_1 = flows
        .render_frame(&scene, 1.0, &settings)
        .expect("frame at t=1.0s should render");

    let (cx0, cy0) = frame_0
        .alpha_centroid()
        .expect("frame at t=0.0s must have visible pixels");
    let (cx1, cy1) = frame_1
        .alpha_centroid()
        .expect("frame at t=1.0s must have visible pixels");

    assert!(
        cx1 - cx0 > 45.0,
        "animated torus centroid X should shift markedly right from t=0.0s to t=1.0s \
         (cx0={cx0:.1}, cx1={cx1:.1})"
    );
    assert!(
        cy0 - cy1 > 20.0,
        "animated torus centroid Y should shift markedly upward from t=0.0s to t=1.0s \
         (cy0={cy0:.1}, cy1={cy1:.1})"
    );
}

#[test]
fn scenario_5_transparent_3d_layer_composites_cleanly_over_photo_rgba8_background() {
    let tmp = TempScene3DDir::new("photo_composite");
    let bg_png = tmp.path("photo_bg.png");
    let out_png = tmp.path("photo_with_3d.png");

    // Create a vivid teal photo background RGBA8 buffer (200x150)
    let width = 200_u32;
    let height = 150_u32;
    let bg_color = [24_u8, 165_u8, 148_u8, 255_u8];
    let mut bg_pixels = Vec::with_capacity((width * height * 4) as usize);
    for _ in 0..(width * height) {
        bg_pixels.extend_from_slice(&bg_color);
    }
    let background = RgbaImageBuffer::from_raw_rgba(width, height, bg_pixels, AlphaMode::Straight)
        .expect("background buffer should be valid");

    let assets = FsScene3DAssetAdapter;
    let video = FfmpegScene3DVideoAdapter;
    let flows = Scene3DFlows::new(&assets, &video);
    assets
        .write_png(bg_png.to_str().unwrap(), &background)
        .expect("write background photo PNG");
    let bg_bytes_before = fs::read(&bg_png).expect("read original background PNG");

    // Place a bright crimson sphere dead-center
    let mut scene = Scene3D::new();
    scene.camera = Camera3D {
        position: Vec3::new(0.0, 0.0, 4.2),
        target: Vec3::ZERO,
        ..Camera3D::default()
    };
    let mut sphere = SceneObject3D::new(
        "sphere-1",
        "Crimson Sphere",
        create_primitive_mesh(PrimitiveKind::Sphere),
    );
    sphere.material = Material3D {
        base_color: ColorRgba::new(0.95, 0.14, 0.18, 1.0),
        metallic: 0.1,
        roughness: 0.3,
        emissive: ColorRgb::new(0.15, 0.0, 0.0),
        double_sided: true,
    };
    scene.add_object(sphere);

    // Non-destructive guard: overwriting background path must fail
    assert!(matches!(
        flows.render_frame_over_image_file(
            &scene,
            0.0,
            bg_png.to_str().unwrap(),
            bg_png.to_str().unwrap(),
            1
        ),
        Err(Scene3DError::InvalidConfig(_))
    ));

    // File-based non-destructive compositing
    flows
        .render_frame_over_image_file(
            &scene,
            0.0,
            bg_png.to_str().unwrap(),
            out_png.to_str().unwrap(),
            1,
        )
        .expect("3D compositing over photo background should succeed");

    // Verify original photo untouched
    assert_eq!(
        fs::read(&bg_png).expect("re-read original background"),
        bg_bytes_before,
        "original background photo must not be modified"
    );

    let composited = assets
        .read_rgba_image(out_png.to_str().unwrap())
        .expect("composited PNG should decode cleanly");

    // Outer background pixels must preserve the exact teal photo color
    for (x, y) in [(4, 4), (195, 4), (4, 145), (195, 145)] {
        assert_eq!(
            composited.pixel(x, y),
            bg_color,
            "background region ({x},{y}) must preserve exact photo pixel color"
        );
    }

    // Center pixel must show the crimson 3D sphere (R dramatically greater than G and B)
    let center = composited.pixel(100, 75);
    assert_eq!(center[3], 255);
    assert!(
        center[0] > 140 && center[0] > center[1] + 70 && center[0] > center[2] + 70,
        "center pixel must contain the crimson 3D sphere over teal background, got {:?}",
        center
    );

    // Also verify in-memory RGBA8 compositing matches
    let in_mem = flows
        .render_frame_over_rgba(&scene, 0.0, &background, 1)
        .expect("in-memory RGBA8 compositing should succeed");
    assert_eq!(in_mem.pixel(4, 4), bg_color);
    assert_eq!(in_mem.pixel(100, 75), center);
}

#[test]
fn scenario_6_ffmpeg_exports_animated_3d_scene_to_valid_mp4_video() {
    if !FfmpegScene3DVideoAdapter::is_ffmpeg_available() {
        return;
    }

    let tmp = TempScene3DDir::new("mp4_export");
    let mp4_path = tmp.path("scene3d_anim.mp4");

    let mut scene = Scene3D::new();
    scene.duration_sec = 0.5;
    scene.camera = Camera3D {
        position: Vec3::new(0.0, 0.4, 4.8),
        target: Vec3::ZERO,
        ..Camera3D::default()
    };

    let mut cube = SceneObject3D::new(
        "spin-cube",
        "Spinning Cube",
        create_primitive_mesh(PrimitiveKind::Cube),
    );
    cube.material.base_color = ColorRgba::new(0.30, 0.72, 0.96, 1.0);
    cube.keyframes = vec![
        TransformKeyframe {
            time_sec: 0.0,
            transform: Transform3D {
                position: Vec3::new(-0.5, 0.0, 0.0),
                rotation_deg: Vec3::new(0.0, 0.0, 0.0),
                scale: Vec3::ONE,
            },
            easing: EasingKind::Linear,
        },
        TransformKeyframe {
            time_sec: 0.5,
            transform: Transform3D {
                position: Vec3::new(0.5, 0.0, 0.0),
                rotation_deg: Vec3::new(15.0, 90.0, 0.0),
                scale: Vec3::ONE,
            },
            easing: EasingKind::EaseInOut,
        },
    ];
    scene.add_object(cube);

    let settings = RenderSettings {
        width: 192,
        height: 108,
        background: BackgroundMode::VerticalGradient {
            top: ColorRgba::new(0.08, 0.12, 0.22, 1.0),
            bottom: ColorRgba::new(0.02, 0.03, 0.07, 1.0),
        },
        alpha_mode: AlphaMode::Straight,
        supersample: 1,
    };

    let assets = FsScene3DAssetAdapter;
    let video = FfmpegScene3DVideoAdapter;
    let flows = Scene3DFlows::new(&assets, &video);

    let outcome = flows
        .export_animation_video(
            &scene,
            0.0,
            0.5,
            12,
            &settings,
            mp4_path.to_str().unwrap(),
            VideoExportFormat::Mp4H264,
            None,
        )
        .expect("FFmpeg 3D animation MP4 export should succeed");

    assert_eq!(outcome.frame_count, 6);
    assert_eq!(outcome.fps, 12);
    assert_eq!(outcome.width, 192);
    assert_eq!(outcome.height, 108);

    let meta = fs::metadata(&mp4_path).expect("exported MP4 file must exist");
    assert!(
        meta.len() > 1_000,
        "exported MP4 must be a non-trivial video file, got {} bytes",
        meta.len()
    );

    // Verify MP4 container header (`ftyp` atom) and probe video stream with ffprobe when available
    let header = fs::read(&mp4_path).expect("read MP4 bytes");
    assert!(
        header.len() >= 12 && &header[4..8] == b"ftyp",
        "exported MP4 must start with a valid ISO BMFF ftyp box"
    );

    if let Ok(mut probe) = media_command(MediaBinary::Ffprobe) {
        let out = probe
            .args([
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=codec_name,width,height",
                "-of",
                "csv=p=0",
            ])
            .arg(&mp4_path)
            .output()
            .expect("ffprobe should execute");
        assert!(
            out.status.success(),
            "ffprobe validation failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        let probed = String::from_utf8_lossy(&out.stdout).trim().to_string();
        assert!(
            probed.contains("h264") && probed.contains("192") && probed.contains("108"),
            "ffprobe should report 192x108 h264 stream, got '{probed}'"
        );
    }
}
