//! 利用者シナリオ & 性能実測ベンチマーク（Issue #414）:
//! 高精細 3D モデル（supersample=2）および多クリップ（76 クリップ・10 個の 3D 数字）の
//! 書き出し高速化と、変更前後での視覚的一貫性（PSNR / SSIM・プレビュー一致）を検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use image::{ImageFormat, Rgba, RgbaImage};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::scene3d::domain::{
    create_extruded_text_mesh, create_sphere_mesh, render_scene_frame, AlphaMode, AlphaMode3D,
    AmbientLight, BackgroundMode, Camera3D, ColorRgb, ColorRgba, DirectionalLight, LightingRig,
    MeshMaterial3D, MeshTexture3D, PointLight, RenderSettings, Scene3D, SceneObject3D,
    Text3DConfig, Transform3D, Vec3,
};
use shitateya_core::features::timeline::adapters::FfmpegVideoExporter;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, EasingKind,
    ExportQuality, Model3dClipSpec, Model3dTransformKeyframeSpec, TimelineClip, TrackKind,
    VideoEncodingSettings, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_issue414_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create scratch dir");
        Self { root }
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn make_clip(
    id: impl Into<String>,
    source_path: &Path,
    start_ms: u32,
    duration_ms: u32,
    transform: ClipTransform,
) -> TimelineClip {
    let id_str = id.into();
    TimelineClip {
        id: id_str.clone(),
        name: id_str,
        source_path: source_path.to_string_lossy().into_owned(),
        start_ms,
        duration_ms,
        source_in_ms: 0,
        transform,
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: true,
        fit_mode: None,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

/// Builds a high-poly glTF 2.0 `.glb` representing a detailed 3D numeral (extruded digit +
/// subdivided metallic badge emblem, ~2,500+ triangles) matching real high-detail 3D number assets.
fn build_detailed_number_glb(digit_label: &str, color_rgb: [f32; 3], detail_rings: u32) -> Vec<u8> {
    let text_mesh = create_extruded_text_mesh(&Text3DConfig {
        text: digit_label.to_string(),
        depth: 0.36,
        height: 1.55,
        letter_spacing: 0.14,
    })
    .expect("create extruded numeral mesh");

    let badge_mesh = create_sphere_mesh(0.95, detail_rings, detail_rings / 2 + 6);

    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut normals: Vec<[f32; 3]> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();

    for v in &text_mesh.vertices {
        positions.push([v.position.x, v.position.y, v.position.z + 0.18]);
        normals.push([v.normal.x, v.normal.y, v.normal.z]);
    }
    indices.extend_from_slice(&text_mesh.indices);

    let badge_base = positions.len() as u32;
    for v in &badge_mesh.vertices {
        positions.push([
            v.position.x * 1.15,
            v.position.y * 1.15,
            v.position.z * 0.22 - 0.12,
        ]);
        normals.push([v.normal.x, v.normal.y, v.normal.z]);
    }
    for &idx in &badge_mesh.indices {
        indices.push(badge_base + idx);
    }

    let mut bin = Vec::new();
    let pos_offset = bin.len();
    for p in &positions {
        for c in p {
            bin.extend_from_slice(&c.to_le_bytes());
        }
    }
    let pos_len = bin.len() - pos_offset;

    let norm_offset = bin.len();
    for n in &normals {
        for c in n {
            bin.extend_from_slice(&c.to_le_bytes());
        }
    }
    let norm_len = bin.len() - norm_offset;

    let idx_offset = bin.len();
    for &idx in &indices {
        bin.extend_from_slice(&idx.to_le_bytes());
    }
    let idx_len = bin.len() - idx_offset;

    while !bin.len().is_multiple_of(4) {
        bin.push(0);
    }

    let json = format!(
        r#"{{
            "asset": {{"version": "2.0"}},
            "scene": 0,
            "scenes": [{{"nodes": [0]}}],
            "nodes": [{{"mesh": 0}}],
            "materials": [{{
                "name": "NumeralMat_{digit_label}",
                "pbrMetallicRoughness": {{
                    "baseColorFactor": [{:.4}, {:.4}, {:.4}, 1.0],
                    "metallicFactor": 0.45,
                    "roughnessFactor": 0.28
                }},
                "doubleSided": true
            }}],
            "meshes": [{{
                "name": "Numeral3D_{digit_label}",
                "primitives": [{{
                    "attributes": {{"POSITION": 0, "NORMAL": 1}},
                    "indices": 2,
                    "material": 0,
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
                {{"bufferView": 0, "componentType": 5126, "count": {}, "type": "VEC3"}},
                {{"bufferView": 1, "componentType": 5126, "count": {}, "type": "VEC3"}},
                {{"bufferView": 2, "componentType": 5125, "count": {}, "type": "SCALAR"}}
            ]
        }}"#,
        color_rgb[0],
        color_rgb[1],
        color_rgb[2],
        bin.len(),
        positions.len(),
        normals.len(),
        indices.len(),
    );

    let mut json_bytes = json.into_bytes();
    while !json_bytes.len().is_multiple_of(4) {
        json_bytes.push(b' ');
    }

    let total_length = 12 + 8 + json_bytes.len() + 8 + bin.len();
    let mut glb = Vec::with_capacity(total_length);
    glb.extend_from_slice(b"glTF");
    glb.extend_from_slice(&2_u32.to_le_bytes());
    glb.extend_from_slice(&(total_length as u32).to_le_bytes());
    glb.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x4E4F_534A_u32.to_le_bytes());
    glb.extend_from_slice(&json_bytes);
    glb.extend_from_slice(&(bin.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x004E_4942_u32.to_le_bytes());
    glb.extend_from_slice(&bin);
    glb
}

fn generate_test_video_mp4(path: &Path, width: u32, height: u32, fps: u32, duration_sec: u32) {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg");
    let out = Command::new(&ffmpeg.path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            &format!("testsrc2=size={width}x{height}:rate={fps}:duration={duration_sec}"),
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "23",
            "-pix_fmt",
            "yuv420p",
        ])
        .arg(path)
        .output()
        .expect("spawn ffmpeg testsrc2");
    assert!(
        out.status.success(),
        "ffmpeg test video failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn extract_mp4_frame_at_sec(mp4_path: &Path, time_sec: f64) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg");
    let output = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-ss",
            &format!("{time_sec:.3}"),
            "-i",
            mp4_path.to_str().expect("utf8 path"),
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .expect("extract mp4 frame");
    assert!(
        output.status.success() && !output.stdout.is_empty(),
        "failed to extract frame at {time_sec:.3}s: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    image::load_from_memory_with_format(&output.stdout, ImageFormat::Png)
        .expect("decode png")
        .to_rgba8()
}

fn compute_psnr_rgba(a: &[u8], b: &[u8]) -> f64 {
    assert_eq!(a.len(), b.len());
    let mut sq = 0.0_f64;
    for (&pa, &pb) in a.iter().zip(b.iter()) {
        let d = f64::from(pa) - f64::from(pb);
        sq += d * d;
    }
    let mse = sq / a.len().max(1) as f64;
    if mse <= 1e-12 {
        f64::INFINITY
    } else {
        10.0 * (255.0_f64 * 255.0 / mse).log10()
    }
}

fn compute_psnr_rgb_img(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut sq = 0.0_f64;
    let mut count = 0_u64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let d = f64::from(pa[ch]) - f64::from(pb[ch]);
            sq += d * d;
            count += 1;
        }
    }
    let mse = sq / count.max(1) as f64;
    if mse <= 1e-12 {
        f64::INFINITY
    } else {
        10.0 * (255.0_f64 * 255.0 / mse).log10()
    }
}

fn compute_ssim_luma(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let luma = |px: &Rgba<u8>| -> f64 {
        0.2126 * f64::from(px[0]) + 0.7152 * f64::from(px[1]) + 0.0722 * f64::from(px[2])
    };
    let n = (a.width() as usize * a.height() as usize) as f64;
    let mut mean_x = 0.0;
    let mut mean_y = 0.0;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        mean_x += luma(pa);
        mean_y += luma(pb);
    }
    mean_x /= n;
    mean_y /= n;

    let mut var_x = 0.0;
    let mut var_y = 0.0;
    let mut cov_xy = 0.0;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        let dx = luma(pa) - mean_x;
        let dy = luma(pb) - mean_y;
        var_x += dx * dx;
        var_y += dy * dy;
        cov_xy += dx * dy;
    }
    var_x /= n;
    var_y /= n;
    cov_xy /= n;

    let c1 = (0.01 * 255.0_f64).powi(2);
    let c2 = (0.03 * 255.0_f64).powi(2);
    ((2.0 * mean_x * mean_y + c1) * (2.0 * cov_xy + c2))
        / ((mean_x * mean_x + mean_y * mean_y + c1) * (var_x + var_y + c2))
}

fn make_textured_scene_for_parity() -> Scene3D {
    let mut text_mesh = create_extruded_text_mesh(&Text3DConfig {
        text: "7".to_string(),
        depth: 0.4,
        height: 1.8,
        letter_spacing: 0.15,
    })
    .expect("text mesh");

    let mut tex_pixels = Vec::with_capacity(16 * 16 * 4);
    for y in 0..16u32 {
        for x in 0..16u32 {
            let bright = ((x / 4) + (y / 4)).is_multiple_of(2);
            let rgb = if bright {
                [245, 198, 72, 255]
            } else {
                [52, 96, 185, 255]
            };
            tex_pixels.extend_from_slice(&rgb);
        }
    }
    text_mesh.textures.push(MeshTexture3D {
        width: 16,
        height: 16,
        pixels: tex_pixels,
    });
    text_mesh.materials.push(MeshMaterial3D {
        base_color: ColorRgba::WHITE,
        metallic: 0.4,
        roughness: 0.3,
        emissive: ColorRgb::new(0.15, 0.04, 0.02),
        double_sided: true,
        base_color_texture: Some(0),
        emissive_texture: None,
        alpha_mode: AlphaMode3D::Opaque,
        emissive_factor: [0.05, 0.01, 0.0],
    });
    text_mesh.triangle_materials = vec![Some(0); text_mesh.triangle_count()];

    let mut glass_sphere = create_sphere_mesh(0.55, 24, 16);
    glass_sphere.materials.push(MeshMaterial3D {
        base_color: ColorRgba::new(0.75, 0.92, 1.0, 0.35),
        metallic: 0.05,
        roughness: 0.12,
        emissive: ColorRgb::BLACK,
        double_sided: true,
        base_color_texture: None,
        emissive_texture: None,
        alpha_mode: AlphaMode3D::Blend,
        emissive_factor: [0.0, 0.0, 0.0],
    });
    glass_sphere.triangle_materials = vec![Some(0); glass_sphere.triangle_count()];

    let mut obj_num = SceneObject3D::new("num7", "Numeral7", text_mesh);
    obj_num.transform = Transform3D {
        position: Vec3::new(-0.2, 0.0, 0.0),
        rotation_deg: Vec3::new(12.0, 28.0, -4.0),
        scale: Vec3::ONE,
    };

    let mut obj_glass = SceneObject3D::new("glass", "GlassOrb", glass_sphere);
    obj_glass.transform = Transform3D {
        position: Vec3::new(0.45, -0.25, 0.65),
        rotation_deg: Vec3::ZERO,
        scale: Vec3::ONE,
    };

    Scene3D {
        objects: vec![obj_num, obj_glass],
        camera: Camera3D {
            position: Vec3::new(0.0, 0.15, 4.2),
            target: Vec3::ZERO,
            up: Vec3::UNIT_Y,
            fov_y_deg: 42.0,
            roll_deg: 0.0,
            near: 0.1,
            far: 100.0,
        },
        camera_keyframes: Vec::new(),
        lighting: LightingRig {
            ambient: AmbientLight {
                color: ColorRgb::new(0.90, 0.94, 1.0),
                intensity: 0.28,
            },
            directional_lights: vec![DirectionalLight {
                direction: Vec3::new(-0.35, -0.55, -0.75),
                color: ColorRgb::new(1.0, 0.96, 0.90),
                intensity: 1.35,
                enabled: true,
            }],
            point_lights: vec![PointLight {
                position: Vec3::new(-2.4, 2.0, 3.0),
                color: ColorRgb::new(0.75, 0.88, 1.0),
                intensity: 0.85,
                range: 14.0,
                enabled: true,
            }],
            ..LightingRig::default()
        },
        duration_sec: 3.0,
        ..Scene3D::default()
    }
}

#[test]
fn scenario_1_high_detail_3d_rasterizer_preserves_all_modes_and_visual_fidelity() {
    let scene = make_textured_scene_for_parity();
    let cases = [
        (
            "transparent_straight_ss1",
            BackgroundMode::Transparent,
            AlphaMode::Straight,
            1,
        ),
        (
            "transparent_straight_ss2",
            BackgroundMode::Transparent,
            AlphaMode::Straight,
            2,
        ),
        (
            "transparent_premul_ss2",
            BackgroundMode::Transparent,
            AlphaMode::Premultiplied,
            2,
        ),
        (
            "solid_straight_ss2",
            BackgroundMode::Solid {
                color: ColorRgba::new(0.12, 0.16, 0.24, 1.0),
            },
            AlphaMode::Straight,
            2,
        ),
        (
            "gradient_straight_ss2",
            BackgroundMode::VerticalGradient {
                top: ColorRgba::new(0.08, 0.12, 0.22, 1.0),
                bottom: ColorRgba::new(0.24, 0.14, 0.18, 1.0),
            },
            AlphaMode::Straight,
            2,
        ),
    ];

    for (label, bg, alpha_mode, ss) in cases {
        let settings = RenderSettings {
            width: 360,
            height: 640,
            background: bg,
            alpha_mode,
            supersample: ss,
        };
        let buf = render_scene_frame(&scene, 0.0, &settings).expect("render scene");
        assert_eq!(buf.width, 360);
        assert_eq!(buf.height, 640);
        assert_eq!(buf.pixels.len(), 360 * 640 * 4);
        assert!(
            buf.opaque_pixel_count(20) > 4_000,
            "{label}: expected visible 3D pixels"
        );
        let luma = buf.mean_luminance_of_opaque(20);
        assert!(
            luma > 30.0 && luma < 245.0,
            "{label}: unexpected luminance {luma:.2}"
        );
    }

    let buf_ss1 = render_scene_frame(
        &scene,
        0.0,
        &RenderSettings {
            width: 360,
            height: 640,
            background: BackgroundMode::Transparent,
            alpha_mode: AlphaMode::Straight,
            supersample: 1,
        },
    )
    .expect("ss1");
    let buf_ss2 = render_scene_frame(
        &scene,
        0.0,
        &RenderSettings {
            width: 360,
            height: 640,
            background: BackgroundMode::Transparent,
            alpha_mode: AlphaMode::Straight,
            supersample: 2,
        },
    )
    .expect("ss2");
    let c1 = buf_ss1.alpha_centroid().expect("ss1 centroid");
    let c2 = buf_ss2.alpha_centroid().expect("ss2 centroid");
    assert!(
        (c1.0 - c2.0).abs() < 1.0 && (c1.1 - c2.1).abs() < 1.0,
        "ss1 centroid {c1:?} vs ss2 centroid {c2:?} drifted"
    );
}

#[test]
fn scenario_2_static_and_animated_3d_timeline_export_matches_preview_and_order() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("skipping: ffmpeg unavailable");
        return;
    }

    let dir = ScratchDir::new("static_anim_parity");
    let bg_video = dir.path("bg.mp4");
    generate_test_video_mp4(&bg_video, 360, 640, 30, 2);

    let glb_path = dir.path("num_3.glb");
    fs::write(
        &glb_path,
        build_detailed_number_glb("3", [0.95, 0.72, 0.18], 16),
    )
    .expect("write glb");

    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "Issue414 Static+Anim".to_string(),
            CanvasSpec {
                width: 360,
                height: 640,
                fps: 30,
                background_hex: "#0f172a".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = created.document.id.clone();

    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip("bg", &bg_video, 0, 2_000, ClipTransform::default()),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add bg");

    // Static 3D clip on [0..1000ms], animated 3D clip on [1000..2000ms]
    app.add_model3d_timeline_clip(
        &pid,
        "v2",
        make_clip("num_static", &glb_path, 0, 1_000, ClipTransform::default()),
        ClipPlacementMode::Exact,
        Model3dClipSpec {
            rotation_deg: [10.0, -25.0, 0.0],
            supersample: 2,
            ..Model3dClipSpec::default()
        },
        "gui",
    )
    .expect("add static 3d");

    app.add_model3d_timeline_clip(
        &pid,
        "v2",
        make_clip(
            "num_anim",
            &glb_path,
            1_000,
            1_000,
            ClipTransform::default(),
        ),
        ClipPlacementMode::Exact,
        Model3dClipSpec {
            supersample: 2,
            transform_keyframes: vec![
                Model3dTransformKeyframeSpec {
                    time_ms: 0,
                    position: [-0.8, 0.0, 0.0],
                    rotation_deg: [0.0, -40.0, 0.0],
                    scale: [1.0, 1.0, 1.0],
                    easing: EasingKind::Linear,
                },
                Model3dTransformKeyframeSpec {
                    time_ms: 1_000,
                    position: [0.8, 0.0, 0.0],
                    rotation_deg: [0.0, 40.0, 0.0],
                    scale: [1.0, 1.0, 1.0],
                    easing: EasingKind::Linear,
                },
            ],
            ..Model3dClipSpec::default()
        },
        "gui",
    )
    .expect("add anim 3d");

    let out_mp4 = dir.path("out.mp4");
    app.export_video_with_encoding(
        &pid,
        &VideoExportSpec {
            output_path: out_mp4.to_string_lossy().into_owned(),
            width: 360,
            height: 640,
            fps: 30,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        },
        &VideoEncodingSettings {
            quality: ExportQuality::Balanced,
            ..VideoEncodingSettings::default()
        },
    )
    .expect("export mp4");

    for &t_ms in &[500_u32, 1_200, 1_800] {
        let preview = app
            .render_timeline_frame(&pid, t_ms, None)
            .expect("render preview");
        let preview_img = image::load_from_memory_with_format(&preview.bytes, ImageFormat::Png)
            .expect("decode preview png")
            .to_rgba8();
        let exported_img = extract_mp4_frame_at_sec(&out_mp4, f64::from(t_ms) / 1_000.0);
        let psnr = compute_psnr_rgb_img(&preview_img, &exported_img);
        let ssim = compute_ssim_luma(&preview_img, &exported_img);
        assert!(
            psnr >= 26.0 && ssim >= 0.94,
            "t={t_ms}ms preview/export mismatch: PSNR={psnr:.2} dB, SSIM={ssim:.4}"
        );
    }

    let f_early = extract_mp4_frame_at_sec(&out_mp4, 1.1);
    let f_late = extract_mp4_frame_at_sec(&out_mp4, 1.9);
    let diff_psnr = compute_psnr_rgb_img(&f_early, &f_late);
    assert!(
        diff_psnr < 28.0,
        "expected animated 3D model to move across time, but early/late PSNR={diff_psnr:.2} dB"
    );
}

#[test]
fn scenario_3_ten_distinct_3d_models_export_cleanly_without_cache_thrashing() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("skipping: ffmpeg unavailable");
        return;
    }

    let dir = ScratchDir::new("ten_3d_models");
    let bg_video = dir.path("bg.mp4");
    generate_test_video_mp4(&bg_video, 270, 480, 30, 5);

    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "Issue414 Ten3D".to_string(),
            CanvasSpec {
                width: 270,
                height: 480,
                fps: 30,
                background_hex: "#0f172a".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = created.document.id.clone();

    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip("bg", &bg_video, 0, 5_000, ClipTransform::default()),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add bg");

    let palette = [
        [0.95, 0.25, 0.25],
        [0.95, 0.55, 0.15],
        [0.95, 0.85, 0.15],
        [0.35, 0.88, 0.28],
        [0.15, 0.82, 0.78],
        [0.22, 0.55, 0.96],
        [0.52, 0.35, 0.96],
        [0.88, 0.30, 0.82],
        [0.96, 0.96, 0.96],
        [0.95, 0.75, 0.45],
    ];

    // 10 distinct .glb files (> old MAX_CACHED_MESHES = 8)
    for (idx, &rgb) in palette.iter().enumerate() {
        let label = format!("{}", idx + 1);
        let glb_path = dir.path(&format!("num_{:02}.glb", idx + 1));
        fs::write(&glb_path, build_detailed_number_glb(&label, rgb, 10)).expect("write glb");

        let clip_id = format!("num_{:02}", idx + 1);
        let start_ms = (idx as u32) * 500;
        app.add_model3d_timeline_clip(
            &pid,
            "v2",
            make_clip(&clip_id, &glb_path, start_ms, 500, ClipTransform::default()),
            ClipPlacementMode::Exact,
            Model3dClipSpec {
                supersample: 2,
                transform_keyframes: vec![
                    Model3dTransformKeyframeSpec {
                        time_ms: 0,
                        position: [0.0, 0.0, 0.0],
                        rotation_deg: [0.0, -20.0, 0.0],
                        scale: [1.0, 1.0, 1.0],
                        easing: EasingKind::Linear,
                    },
                    Model3dTransformKeyframeSpec {
                        time_ms: 500,
                        position: [0.0, 0.0, 0.0],
                        rotation_deg: [0.0, 20.0, 0.0],
                        scale: [1.0, 1.0, 1.0],
                        easing: EasingKind::Linear,
                    },
                ],
                ..Model3dClipSpec::default()
            },
            "gui",
        )
        .expect("add 3d clip");
    }

    let out_mp4 = dir.path("ten_models.mp4");
    app.export_video_with_encoding(
        &pid,
        &VideoExportSpec {
            output_path: out_mp4.to_string_lossy().into_owned(),
            width: 270,
            height: 480,
            fps: 30,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        },
        &VideoEncodingSettings {
            quality: ExportQuality::Draft,
            ..VideoEncodingSettings::default()
        },
    )
    .expect("export 10 models mp4");

    for &t_ms in &[250_u32, 2_250, 4_750] {
        let preview = app
            .render_timeline_frame(&pid, t_ms, None)
            .expect("preview");
        let preview_img = image::load_from_memory_with_format(&preview.bytes, ImageFormat::Png)
            .expect("decode preview")
            .to_rgba8();
        let exported_img = extract_mp4_frame_at_sec(&out_mp4, f64::from(t_ms) / 1_000.0);
        let ssim = compute_ssim_luma(&preview_img, &exported_img);
        assert!(
            ssim >= 0.90,
            "10-model export mismatch at {t_ms}ms: SSIM={ssim:.4}"
        );
    }
}

/// Heavy `--release` benchmark reproducing Issue #414's exact user scenarios:
/// 1. 1080x1920 high-detail (`ss=2`) rasterizer throughput & visual parity vs BEFORE refs
/// 2. 3s 1080x1920 30fps video alone vs +1 std 3D vs +1 HD animated 3D vs +1 HD static 3D
/// 3. 44s 1080x1920 30fps vertical video (76 clips: 66 clips + 10 distinct HD 3D numbers, Master quality)
#[test]
#[ignore = "heavy --release benchmark for Issue #414 before/after measurement"]
fn benchmark_issue_414_full_suite() {
    assert!(
        FfmpegVideoExporter::is_ffmpeg_available(),
        "ffmpeg is required for Issue #414 benchmark"
    );

    let ref_dir = std::env::var("SHITATEYA_414_REF_DIR")
        .ok()
        .map(PathBuf::from);
    let save_ref = std::env::var("SHITATEYA_414_SAVE_REF").as_deref() == Ok("1");
    let compare_ref = std::env::var("SHITATEYA_414_COMPARE_REF").as_deref() == Ok("1");
    let enforce_targets = std::env::var("SHITATEYA_414_ENFORCE").as_deref() == Ok("1");

    if save_ref {
        if let Some(ref d) = ref_dir {
            fs::create_dir_all(d).expect("create ref dir");
        }
    }

    let dir = ScratchDir::new("bench414");

    // --- Part 1: 1080x1920 High-Detail (ss=2) Software Rasterizer Microbenchmark + Parity ---
    let mut parity_scene = make_textured_scene_for_parity();
    let hd_settings = RenderSettings {
        width: 1080,
        height: 1920,
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Straight,
        supersample: 2,
    };

    let t_rast_start = Instant::now();
    let mut sample_frame_0 = None;
    let mut sample_frame_15 = None;
    let rast_frames = 30_u32;
    for i in 0..rast_frames {
        parity_scene.objects[0].transform.rotation_deg.y = -30.0 + (i as f32) * 2.0;
        let buf = render_scene_frame(&parity_scene, 0.0, &hd_settings).expect("render hd frame");
        if i == 0 {
            sample_frame_0 = Some(buf);
        } else if i == 15 {
            sample_frame_15 = Some(buf);
        }
    }
    let rast_elapsed = t_rast_start.elapsed().as_secs_f64();
    let rast_ms_per_frame = (rast_elapsed * 1_000.0) / f64::from(rast_frames);
    let rast_fps = f64::from(rast_frames) / rast_elapsed;
    println!(
        "[BENCH-1] Rasterizer 1080x1920 ss=2 ({rast_frames} frames): {rast_elapsed:.3}s ({rast_ms_per_frame:.2} ms/frame, {rast_fps:.2} fps)"
    );

    if let Some(ref d) = ref_dir {
        for (name, buf_opt) in [
            ("rast_frame_00.png", &sample_frame_0),
            ("rast_frame_15.png", &sample_frame_15),
        ] {
            let buf = buf_opt.as_ref().expect("sample frame");
            let img =
                RgbaImage::from_raw(buf.width, buf.height, buf.pixels.clone()).expect("rgba img");
            let p = d.join(name);
            if save_ref {
                img.save_with_format(&p, ImageFormat::Png)
                    .expect("save ref");
            }
            if compare_ref {
                let ref_img = image::open(&p).expect("open ref png").to_rgba8();
                let psnr_rgba = compute_psnr_rgba(ref_img.as_raw(), img.as_raw());
                let ssim = compute_ssim_luma(&ref_img, &img);
                println!("[PARITY] {name}: RGBA PSNR={psnr_rgba:.2} dB, SSIM={ssim:.6}");
                assert!(
                    psnr_rgba >= 48.0 && ssim >= 0.999,
                    "{name} visual regression: PSNR={psnr_rgba:.2} dB, SSIM={ssim:.6}"
                );
            }
        }
    }

    // --- Part 2: 3s 1080x1920 30fps Export (Video Alone vs +1 Std 3D vs +1 HD Anim 3D vs +1 HD Static 3D) ---
    let src_3s = dir.path("src_3s_1080x1920.mp4");
    generate_test_video_mp4(&src_3s, 1080, 1920, 30, 3);

    let glb_num = dir.path("num_01.glb");
    fs::write(
        &glb_num,
        build_detailed_number_glb("1", [0.96, 0.78, 0.22], 32),
    )
    .expect("write detailed glb");

    let run_3s_export = |label: &str, model3d: Option<Model3dClipSpec>| -> (f64, PathBuf) {
        let app = ShitateyaApp::with_in_memory_presets();
        let created = app
            .create_project(
                label.to_string(),
                CanvasSpec {
                    width: 1080,
                    height: 1920,
                    fps: 30,
                    background_hex: "#0f172a".to_string(),
                },
                "gui",
            )
            .expect("create project");
        let pid = created.document.id.clone();

        app.add_timeline_clip(
            &pid,
            "v1",
            make_clip("bg", &src_3s, 0, 3_000, ClipTransform::default()),
            ClipPlacementMode::Exact,
            "gui",
        )
        .expect("add bg");

        if let Some(spec) = model3d {
            app.add_model3d_timeline_clip(
                &pid,
                "v2",
                make_clip("num3d", &glb_num, 0, 3_000, ClipTransform::default()),
                ClipPlacementMode::Exact,
                spec,
                "gui",
            )
            .expect("add 3d");
        }

        let out_mp4 = dir.path(&format!("{label}.mp4"));
        let start = Instant::now();
        app.export_video_with_encoding(
            &pid,
            &VideoExportSpec {
                output_path: out_mp4.to_string_lossy().into_owned(),
                width: 1080,
                height: 1920,
                fps: 30,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
            &VideoEncodingSettings {
                quality: ExportQuality::SocialHigh,
                ..VideoEncodingSettings::default()
            },
        )
        .expect("export 3s mp4");
        (start.elapsed().as_secs_f64(), out_mp4)
    };

    let (t_video_only, _) = run_3s_export("3s_video_only", None);

    let anim_kfs = vec![
        Model3dTransformKeyframeSpec {
            time_ms: 0,
            position: [0.0, 0.0, 0.0],
            rotation_deg: [-10.0, -35.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            easing: EasingKind::EaseInOut,
        },
        Model3dTransformKeyframeSpec {
            time_ms: 3_000,
            position: [0.0, 0.0, 0.0],
            rotation_deg: [10.0, 35.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            easing: EasingKind::EaseInOut,
        },
    ];

    let (t_std_3d, _) = run_3s_export(
        "3s_std_3d_anim",
        Some(Model3dClipSpec {
            supersample: 1,
            transform_keyframes: anim_kfs.clone(),
            ..Model3dClipSpec::default()
        }),
    );

    let (t_hd_3d_anim, mp4_hd_anim) = run_3s_export(
        "3s_hd_3d_anim",
        Some(Model3dClipSpec {
            supersample: 2,
            transform_keyframes: anim_kfs,
            ..Model3dClipSpec::default()
        }),
    );

    let (t_hd_3d_static, mp4_hd_static) = run_3s_export(
        "3s_hd_3d_static",
        Some(Model3dClipSpec {
            rotation_deg: [10.0, -20.0, 0.0],
            supersample: 2,
            ..Model3dClipSpec::default()
        }),
    );

    let ratio_anim = t_hd_3d_anim / t_video_only.max(0.001);
    let ratio_static = t_hd_3d_static / t_video_only.max(0.001);
    println!("[BENCH-2] 3s 1080x1920 30fps (SocialHigh):");
    println!("  video only        : {t_video_only:.3}s (1.00x)");
    println!(
        "  +1 std 3D (anim)  : {t_std_3d:.3}s ({:.2}x)",
        t_std_3d / t_video_only.max(0.001)
    );
    println!("  +1 HD 3D (anim)   : {t_hd_3d_anim:.3}s ({ratio_anim:.2}x) [target <= 2.00x]");
    println!("  +1 HD 3D (static) : {t_hd_3d_static:.3}s ({ratio_static:.2}x) [target <= 2.00x]");

    if let Some(ref d) = ref_dir {
        for (name, mp4, ts) in [
            ("mp4_hd_anim_1.5s.png", &mp4_hd_anim, 1.5),
            ("mp4_hd_static_1.5s.png", &mp4_hd_static, 1.5),
        ] {
            let img = extract_mp4_frame_at_sec(mp4, ts);
            let p = d.join(name);
            if save_ref {
                img.save_with_format(&p, ImageFormat::Png)
                    .expect("save mp4 ref");
            }
            if compare_ref {
                let ref_img = image::open(&p).expect("open mp4 ref").to_rgba8();
                let psnr = compute_psnr_rgb_img(&ref_img, &img);
                let ssim = compute_ssim_luma(&ref_img, &img);
                println!("[PARITY] {name}: RGB PSNR={psnr:.2} dB, SSIM={ssim:.6}");
                assert!(
                    psnr >= 40.0 && ssim >= 0.998,
                    "{name} export visual regression: PSNR={psnr:.2} dB, SSIM={ssim:.6}"
                );
            }
        }
    }

    if enforce_targets {
        assert!(
            ratio_anim <= 2.0,
            "3s HD animated 3D ratio {ratio_anim:.2}x exceeded 2.0x ({t_hd_3d_anim:.2}s vs {t_video_only:.2}s)"
        );
        assert!(
            ratio_static <= 2.0,
            "3s HD static 3D ratio {ratio_static:.2}x exceeded 2.0x ({t_hd_3d_static:.2}s vs {t_video_only:.2}s)"
        );
    }

    // --- Part 3: 44s 1080x1920 30fps Vertical Video (76 clips: 66 clips + 10 distinct HD 3D numbers, Master quality) ---
    let skip_44s = std::env::var("SHITATEYA_414_SKIP_44S").as_deref() == Ok("1");
    if !skip_44s {
        let src_base_4s = dir.path("src_4s_1080x1920.mp4");
        generate_test_video_mp4(&src_base_4s, 1080, 1920, 30, 4);

        let overlay_png = dir.path("badge.png");
        let mut badge_img = RgbaImage::new(360, 180);
        for (x, y, px) in badge_img.enumerate_pixels_mut() {
            *px = Rgba([((x * 255) / 360) as u8, ((y * 255) / 180) as u8, 210, 220]);
        }
        badge_img
            .save_with_format(&overlay_png, ImageFormat::Png)
            .expect("save badge");

        let app = ShitateyaApp::with_in_memory_presets();
        let created = app
            .create_project(
                "Issue414 44s 76clips 10x3D".to_string(),
                CanvasSpec {
                    width: 1080,
                    height: 1920,
                    fps: 30,
                    background_hex: "#0f172a".to_string(),
                },
                "gui",
            )
            .expect("create 44s project");
        let pid = created.document.id.clone();

        app.add_timeline_track(
            &pid,
            "v3".to_string(),
            "Video 3".to_string(),
            TrackKind::Video,
            "gui",
        )
        .expect("add v3 track");

        // 44 sequential 1s base video clips on v1 (44 clips)
        for i in 0..44_u32 {
            app.add_timeline_clip(
                &pid,
                "v1",
                make_clip(
                    format!("base_{i:02}"),
                    &src_base_4s,
                    i * 1_000,
                    1_000,
                    ClipTransform::default(),
                ),
                ClipPlacementMode::Exact,
                "gui",
            )
            .expect("add base clip");
        }

        // 22 overlay still clips on v2 (44 + 22 = 66 clips)
        for i in 0..22_u32 {
            let tr = ClipTransform {
                zoom: 0.35,
                pan_y: -0.35,
                ..ClipTransform::default()
            };
            app.add_timeline_clip(
                &pid,
                "v2",
                make_clip(format!("ov_{i:02}"), &overlay_png, i * 2_000, 1_500, tr),
                ClipPlacementMode::Exact,
                "gui",
            )
            .expect("add overlay clip");
        }

        // 10 distinct high-detail animated 3D numbers on v3 (66 + 10 = 76 clips total!)
        let palette = [
            [0.95, 0.25, 0.25],
            [0.95, 0.55, 0.15],
            [0.95, 0.85, 0.15],
            [0.35, 0.88, 0.28],
            [0.15, 0.82, 0.78],
            [0.22, 0.55, 0.96],
            [0.52, 0.35, 0.96],
            [0.88, 0.30, 0.82],
            [0.96, 0.96, 0.96],
            [0.95, 0.75, 0.45],
        ];
        for (idx, &rgb) in palette.iter().enumerate() {
            let label = format!("{}", idx + 1);
            let glb_path = dir.path(&format!("44s_num_{:02}.glb", idx + 1));
            fs::write(&glb_path, build_detailed_number_glb(&label, rgb, 32))
                .expect("write 44s glb");
            let clip_id = format!("num3d_{:02}", idx + 1);
            let start_ms = (idx as u32) * 4_400;
            app.add_model3d_timeline_clip(
                &pid,
                "v3",
                make_clip(
                    &clip_id,
                    &glb_path,
                    start_ms,
                    4_000,
                    ClipTransform::default(),
                ),
                ClipPlacementMode::Exact,
                Model3dClipSpec {
                    supersample: 2,
                    transform_keyframes: vec![
                        Model3dTransformKeyframeSpec {
                            time_ms: 0,
                            position: [0.0, 0.0, 0.0],
                            rotation_deg: [-8.0, -35.0, 0.0],
                            scale: [1.0, 1.0, 1.0],
                            easing: EasingKind::EaseInOut,
                        },
                        Model3dTransformKeyframeSpec {
                            time_ms: 4_000,
                            position: [0.0, 0.0, 0.0],
                            rotation_deg: [8.0, 35.0, 0.0],
                            scale: [1.0, 1.0, 1.0],
                            easing: EasingKind::EaseInOut,
                        },
                    ],
                    ..Model3dClipSpec::default()
                },
                "gui",
            )
            .expect("add 44s 3d clip");
        }

        let out_44s = dir.path("out_44s_76clips_10x3d.mp4");
        let start_44s = Instant::now();
        app.export_video_with_encoding(
            &pid,
            &VideoExportSpec {
                output_path: out_44s.to_string_lossy().into_owned(),
                width: 1080,
                height: 1920,
                fps: 30,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
            &VideoEncodingSettings {
                quality: ExportQuality::Master,
                ..VideoEncodingSettings::default()
            },
        )
        .expect("export 44s mp4");
        let elapsed_44s = start_44s.elapsed().as_secs_f64();
        println!(
            "[BENCH-3] 44s 1080x1920 30fps (76 clips, 10 HD 3D numbers, Master): {elapsed_44s:.2}s [target <= 240.00s]"
        );

        if let Some(ref d) = ref_dir {
            let img = extract_mp4_frame_at_sec(&out_44s, 24.0);
            let p = d.join("mp4_44s_24s.png");
            if save_ref {
                img.save_with_format(&p, ImageFormat::Png)
                    .expect("save 44s ref");
            }
            if compare_ref {
                let ref_img = image::open(&p).expect("open 44s ref").to_rgba8();
                let psnr = compute_psnr_rgb_img(&ref_img, &img);
                let ssim = compute_ssim_luma(&ref_img, &img);
                println!("[PARITY] mp4_44s_24s.png: RGB PSNR={psnr:.2} dB, SSIM={ssim:.6}");
                assert!(
                    psnr >= 40.0 && ssim >= 0.998,
                    "44s export visual regression: PSNR={psnr:.2} dB, SSIM={ssim:.6}"
                );
            }
        }

        if enforce_targets {
            assert!(
                elapsed_44s <= 240.0,
                "44s 76-clip 10-3D-number Master export took {elapsed_44s:.2}s (> 240s target)"
            );
        }
    }
}
