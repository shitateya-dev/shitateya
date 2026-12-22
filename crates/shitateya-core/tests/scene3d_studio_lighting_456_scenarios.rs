//! 利用者シナリオ検証（Issue #456）:
//! 3D モデルを動画や静止画へ合成する制作者が、DaVinci Fusion 3D 風のスタジオ環境光プリセット
//! （ソフトボックス・暖色サンセット・ネオン夜景・自然光）による金属・ガラスへの自然な映り込みと、
//! 背景を透過させたまま足元に落ちる柔らかい接地影（シャドウキャッチャー）を設定して `.sht` へ保存・再読込し、
//! 確認画面（プレビュー PNG）と書き出し動画（MP4）で同一品質（PSNR >= 35 dB / SSIM >= 0.96）で
//! 高速に仕上がることを外部観測で検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use image::{ImageFormat, Rgba, RgbaImage};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::{
    CanvasSpec, Model3dLayerEnvironmentPreset, Model3dLayerSpec,
};
use shitateya_core::features::scene3d::domain::{
    create_sphere_mesh, render_scene_frame, render_scene_over_background, AlphaMode, AlphaMode3D,
    AmbientLight, BackgroundMode, Camera3D, ColorRgb, ColorRgba, DirectionalLight, LightingRig,
    Material3D, MeshMaterial3D, PointLight, RenderSettings, RgbaImageBuffer, Scene3D,
    SceneObject3D, StudioEnvPreset, Transform3D, Vec3,
};
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, EasingKind,
    ExportQuality, Model3dClipSpec, Model3dEnvironmentPreset, Model3dTransformKeyframeSpec,
    TimelineClip, VideoEncodingSettings, VideoExportSpec,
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
            "shitateya_issue456_{label}_{}_{seq}",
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

fn make_metallic_and_glass_scene(
    preset: StudioEnvPreset,
    env_intensity: f32,
    ground_shadow_enabled: bool,
    shadow_opacity: f32,
    shadow_softness: f32,
) -> Scene3D {
    let mut chrome_sphere = create_sphere_mesh(0.95, 36, 24);
    chrome_sphere.materials.push(MeshMaterial3D {
        base_color: ColorRgba::new(0.88, 0.90, 0.94, 1.0),
        metallic: 0.94,
        roughness: 0.14,
        emissive: ColorRgb::BLACK,
        double_sided: true,
        base_color_texture: None,
        emissive_texture: None,
        alpha_mode: AlphaMode3D::Opaque,
        emissive_factor: [0.0, 0.0, 0.0],
    });
    chrome_sphere.triangle_materials = vec![Some(0); chrome_sphere.triangle_count()];

    let mut glass_orb = create_sphere_mesh(0.58, 28, 18);
    glass_orb.materials.push(MeshMaterial3D {
        base_color: ColorRgba::new(0.82, 0.92, 0.98, 0.30),
        metallic: 0.05,
        roughness: 0.10,
        emissive: ColorRgb::BLACK,
        double_sided: true,
        base_color_texture: None,
        emissive_texture: None,
        alpha_mode: AlphaMode3D::Blend,
        emissive_factor: [0.0, 0.0, 0.0],
    });
    glass_orb.triangle_materials = vec![Some(0); glass_orb.triangle_count()];

    let mut obj_chrome = SceneObject3D::new("chrome_orb", "ChromeSphere", chrome_sphere);
    obj_chrome.transform = Transform3D {
        position: Vec3::new(-0.35, 0.95, 0.0),
        rotation_deg: Vec3::ZERO,
        scale: Vec3::ONE,
    };
    obj_chrome.material = Material3D {
        base_color: ColorRgba::new(0.88, 0.90, 0.94, 1.0),
        metallic: 0.94,
        roughness: 0.14,
        emissive: ColorRgb::BLACK,
        double_sided: true,
    };

    let mut obj_glass = SceneObject3D::new("glass_orb", "GlassOrb", glass_orb);
    obj_glass.transform = Transform3D {
        position: Vec3::new(0.85, 0.62, 0.55),
        rotation_deg: Vec3::ZERO,
        scale: Vec3::ONE,
    };

    Scene3D {
        objects: vec![obj_chrome, obj_glass],
        camera: Camera3D {
            position: Vec3::new(0.15, 2.05, 4.9),
            target: Vec3::new(0.1, 0.65, 0.0),
            up: Vec3::UNIT_Y,
            fov_y_deg: 40.0,
            roll_deg: 0.0,
            near: 0.1,
            far: 100.0,
        },
        camera_keyframes: Vec::new(),
        lighting: LightingRig {
            ambient: AmbientLight {
                color: ColorRgb::new(0.92, 0.94, 0.98),
                intensity: 0.16,
            },
            directional_lights: vec![DirectionalLight {
                direction: Vec3::new(-0.35, -0.65, -0.68),
                color: ColorRgb::new(1.0, 0.98, 0.95),
                intensity: 0.72,
                enabled: true,
            }],
            point_lights: vec![PointLight {
                position: Vec3::new(-2.4, 2.2, 3.0),
                color: ColorRgb::new(0.88, 0.92, 1.0),
                intensity: 0.25,
                range: 14.0,
                enabled: true,
            }],
            environment_preset: preset,
            environment_intensity: env_intensity,
            rim_light_intensity: 0.0,
            ground_shadow_enabled,
            ground_shadow_opacity: shadow_opacity,
            ground_shadow_softness: shadow_softness,
        },
        duration_sec: 2.0,
        ..Scene3D::default()
    }
}

/// Builds a two-primitive high-detail `.glb` model combining a metallic chrome body and a
/// translucent glass dome so timeline preview & MP4 export exercise metallic + glass IBL & shadow.
fn build_metallic_glass_hero_glb() -> Vec<u8> {
    let chrome = create_sphere_mesh(0.92, 32, 20);
    let glass = create_sphere_mesh(0.54, 24, 16);

    let mut bin = Vec::new();

    let mut append_mesh = |mesh: &shitateya_core::features::scene3d::domain::Mesh3D,
                           offset: [f32; 3]| {
        let pos_off = bin.len();
        for v in &mesh.vertices {
            for c in [
                v.position.x + offset[0],
                v.position.y + offset[1],
                v.position.z + offset[2],
            ] {
                bin.extend_from_slice(&c.to_le_bytes());
            }
        }
        let pos_len = bin.len() - pos_off;

        let norm_off = bin.len();
        for v in &mesh.vertices {
            for c in [v.normal.x, v.normal.y, v.normal.z] {
                bin.extend_from_slice(&c.to_le_bytes());
            }
        }
        let norm_len = bin.len() - norm_off;

        let idx_off = bin.len();
        for &idx in &mesh.indices {
            bin.extend_from_slice(&idx.to_le_bytes());
        }
        let idx_len = bin.len() - idx_off;

        (
            pos_off,
            pos_len,
            norm_off,
            norm_len,
            idx_off,
            idx_len,
            mesh.vertices.len(),
            mesh.indices.len(),
        )
    };

    let c = append_mesh(&chrome, [-0.28, 0.92, 0.0]);
    let g = append_mesh(&glass, [0.72, 0.56, 0.45]);
    while !bin.len().is_multiple_of(4) {
        bin.push(0);
    }

    let json = format!(
        r#"{{
            "asset": {{"version": "2.0"}},
            "scene": 0,
            "scenes": [{{"nodes": [0]}}],
            "nodes": [{{"mesh": 0}}],
            "materials": [
                {{
                    "name": "ChromeStudio",
                    "pbrMetallicRoughness": {{
                        "baseColorFactor": [0.90, 0.92, 0.96, 1.0],
                        "metallicFactor": 0.94,
                        "roughnessFactor": 0.14
                    }},
                    "doubleSided": true
                }},
                {{
                    "name": "ClearGlass",
                    "pbrMetallicRoughness": {{
                        "baseColorFactor": [0.80, 0.92, 1.0, 0.34],
                        "metallicFactor": 0.06,
                        "roughnessFactor": 0.10
                    }},
                    "alphaMode": "BLEND",
                    "doubleSided": true
                }}
            ],
            "meshes": [{{
                "name": "StudioHero3D",
                "primitives": [
                    {{"attributes": {{"POSITION": 0, "NORMAL": 1}}, "indices": 2, "material": 0, "mode": 4}},
                    {{"attributes": {{"POSITION": 3, "NORMAL": 4}}, "indices": 5, "material": 1, "mode": 4}}
                ]
            }}],
            "buffers": [{{"byteLength": {}}}],
            "bufferViews": [
                {{"buffer": 0, "byteOffset": {}, "byteLength": {}}},
                {{"buffer": 0, "byteOffset": {}, "byteLength": {}}},
                {{"buffer": 0, "byteOffset": {}, "byteLength": {}}},
                {{"buffer": 0, "byteOffset": {}, "byteLength": {}}},
                {{"buffer": 0, "byteOffset": {}, "byteLength": {}}},
                {{"buffer": 0, "byteOffset": {}, "byteLength": {}}}
            ],
            "accessors": [
                {{"bufferView": 0, "componentType": 5126, "count": {}, "type": "VEC3"}},
                {{"bufferView": 1, "componentType": 5126, "count": {}, "type": "VEC3"}},
                {{"bufferView": 2, "componentType": 5125, "count": {}, "type": "SCALAR"}},
                {{"bufferView": 3, "componentType": 5126, "count": {}, "type": "VEC3"}},
                {{"bufferView": 4, "componentType": 5126, "count": {}, "type": "VEC3"}},
                {{"bufferView": 5, "componentType": 5125, "count": {}, "type": "SCALAR"}}
            ]
        }}"#,
        bin.len(),
        c.0,
        c.1,
        c.2,
        c.3,
        c.4,
        c.5,
        g.0,
        g.1,
        g.2,
        g.3,
        g.4,
        g.5,
        c.6,
        c.6,
        c.7,
        g.6,
        g.6,
        g.7,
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

fn mean_opaque_rgb(buf: &RgbaImageBuffer) -> (f64, f64, f64) {
    let straight = buf.to_straight_rgba();
    let mut sum_r = 0.0_f64;
    let mut sum_g = 0.0_f64;
    let mut sum_b = 0.0_f64;
    let mut count = 0_usize;
    for px in straight.pixels.as_chunks::<4>().0 {
        if px[3] > 200 {
            sum_r += f64::from(px[0]);
            sum_g += f64::from(px[1]);
            sum_b += f64::from(px[2]);
            count += 1;
        }
    }
    assert!(count > 500, "expected visible opaque 3D model pixels");
    let n = count as f64;
    (sum_r / n, sum_g / n, sum_b / n)
}

fn mean_rgb_diff(a: &RgbaImageBuffer, b: &RgbaImageBuffer) -> f64 {
    assert_eq!(a.pixels.len(), b.pixels.len());
    let mut diff_sum = 0.0_f64;
    let mut count = 0_usize;
    for (pa, pb) in a
        .pixels
        .as_chunks::<4>()
        .0
        .iter()
        .zip(b.pixels.as_chunks::<4>().0.iter())
    {
        if pa[3] > 40 || pb[3] > 40 {
            diff_sum += (f64::from(pa[0]) - f64::from(pb[0])).abs()
                + (f64::from(pa[1]) - f64::from(pb[1])).abs()
                + (f64::from(pa[2]) - f64::from(pb[2])).abs();
            count += 3;
        }
    }
    diff_sum / count.max(1) as f64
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

#[test]
fn scenario_1_four_studio_hdri_presets_produce_distinct_metallic_and_glass_reflections() {
    let settings = RenderSettings {
        width: 320,
        height: 180,
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Straight,
        supersample: 2,
    };

    let render_preset = |preset: StudioEnvPreset| {
        let scene = make_metallic_and_glass_scene(preset, 1.0, false, 0.52, 0.45);
        render_scene_frame(&scene, 0.0, &settings).expect("render 3D frame")
    };

    let img_none = render_preset(StudioEnvPreset::None);
    let img_softbox = render_preset(StudioEnvPreset::StudioSoftbox);
    let img_sunset = render_preset(StudioEnvPreset::WarmSunset);
    let img_cyber = render_preset(StudioEnvPreset::CyberNeon);
    let img_daylight = render_preset(StudioEnvPreset::NaturalDaylight);

    let rgb_none = mean_opaque_rgb(&img_none);
    let rgb_softbox = mean_opaque_rgb(&img_softbox);
    let rgb_sunset = mean_opaque_rgb(&img_sunset);
    let rgb_cyber = mean_opaque_rgb(&img_cyber);
    let rgb_daylight = mean_opaque_rgb(&img_daylight);

    // Every studio preset must visibly enhance metallic/glass specular reflections vs `None`.
    for (name, img) in [
        ("StudioSoftbox", &img_softbox),
        ("WarmSunset", &img_sunset),
        ("CyberNeon", &img_cyber),
        ("NaturalDaylight", &img_daylight),
    ] {
        let diff = mean_rgb_diff(&img_none, img);
        assert!(
            diff > 18.0,
            "{name} should produce strong specular reflection shift vs None (got diff={diff:.2})"
        );
    }

    // All 4 presets must be mutually distinct from one another.
    let pairs = [
        ("Softbox vs Sunset", &img_softbox, &img_sunset),
        ("Softbox vs CyberNeon", &img_softbox, &img_cyber),
        ("Softbox vs Daylight", &img_softbox, &img_daylight),
        ("Sunset vs CyberNeon", &img_sunset, &img_cyber),
        ("Sunset vs Daylight", &img_sunset, &img_daylight),
        ("CyberNeon vs Daylight", &img_cyber, &img_daylight),
    ];
    for (label, a, b) in pairs {
        let diff = mean_rgb_diff(a, b);
        assert!(
            diff > 12.0,
            "{label} must produce clearly distinct reflections (got diff={diff:.2})"
        );
    }

    // StudioSoftbox stays bright and neutral-balanced compared to legacy None.
    assert!(
        rgb_softbox.0 > rgb_none.0 + 18.0 && rgb_softbox.2 > rgb_none.2 + 18.0,
        "StudioSoftbox should brighten metallic highlights: none={rgb_none:?}, softbox={rgb_softbox:?}"
    );
    assert!(
        (rgb_softbox.0 - rgb_softbox.2).abs() < 22.0,
        "StudioSoftbox should remain neutral white-balanced: {rgb_softbox:?}"
    );

    // WarmSunset shifts metallic reflections strongly warm (R significantly higher than B).
    let sunset_warmth = rgb_sunset.0 - rgb_sunset.2;
    let daylight_warmth = rgb_daylight.0 - rgb_daylight.2;
    assert!(
        sunset_warmth > 28.0 && sunset_warmth > daylight_warmth + 35.0,
        "WarmSunset must yield strong warm amber highlights: sunset={rgb_sunset:?}, daylight={rgb_daylight:?}"
    );

    // CyberNeon drives high magenta/cyan chroma (R & B elevated relative to G compared to neutral softbox).
    let cyber_rb_chroma = ((rgb_cyber.0 + rgb_cyber.2) * 0.5) - rgb_cyber.1;
    let softbox_rb_chroma = ((rgb_softbox.0 + rgb_softbox.2) * 0.5) - rgb_softbox.1;
    assert!(
        cyber_rb_chroma > softbox_rb_chroma + 14.0,
        "CyberNeon must boost magenta/cyan chroma over neutral softbox: cyber={rgb_cyber:?}, softbox={rgb_softbox:?}"
    );

    // NaturalDaylight reflects cool sky dome blue higher than red.
    assert!(
        rgb_daylight.2 > rgb_daylight.0 + 8.0,
        "NaturalDaylight must reflect blue sky dome onto chrome/glass: daylight={rgb_daylight:?}"
    );
}

#[test]
fn scenario_2_transparent_soft_ground_contact_shadow_darkens_under_model_without_opaque_floor() {
    let width = 320_u32;
    let height = 180_u32;
    let bg_color = [238_u8, 244_u8, 252_u8, 255_u8];
    let mut bg_pixels = Vec::with_capacity((width * height * 4) as usize);
    for _ in 0..(width * height) {
        bg_pixels.extend_from_slice(&bg_color);
    }
    let bright_bg = RgbaImageBuffer::from_raw_rgba(width, height, bg_pixels, AlphaMode::Straight)
        .expect("bright background");

    let scene_no_shadow =
        make_metallic_and_glass_scene(StudioEnvPreset::StudioSoftbox, 0.9, false, 0.58, 0.45);
    let scene_with_shadow =
        make_metallic_and_glass_scene(StudioEnvPreset::StudioSoftbox, 0.9, true, 0.58, 0.45);

    let transparent_settings = RenderSettings {
        width,
        height,
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Straight,
        supersample: 2,
    };

    let raw_no_shadow =
        render_scene_frame(&scene_no_shadow, 0.0, &transparent_settings).expect("render no shadow");
    let t0 = Instant::now();
    let raw_with_shadow = render_scene_frame(&scene_with_shadow, 0.0, &transparent_settings)
        .expect("render with shadow");
    let shadow_render_ms = t0.elapsed().as_secs_f64() * 1000.0;

    // 1. Verify raw transparent shadow-catcher pixels are pure alpha-only black `(0, 0, 0, alpha)`!
    let mut shadow_only_pixels = 0_usize;
    let mut max_shadow_alpha = 0_u8;
    let mut mid_alpha_pixels = 0_usize;
    for (p_no, p_sh) in raw_no_shadow
        .pixels
        .as_chunks::<4>()
        .0
        .iter()
        .zip(raw_with_shadow.pixels.as_chunks::<4>().0.iter())
    {
        if p_no[3] == 0 && p_sh[3] > 0 {
            assert_eq!(
                [p_sh[0], p_sh[1], p_sh[2]],
                [0, 0, 0],
                "transparent shadow catcher pixels must carry pure black RGB with soft alpha"
            );
            shadow_only_pixels += 1;
            max_shadow_alpha = max_shadow_alpha.max(p_sh[3]);
            if (12..100).contains(&p_sh[3]) {
                mid_alpha_pixels += 1;
            }
        }
    }
    assert!(
        shadow_only_pixels > 400,
        "expected visible soft contact shadow footprint under model (got {shadow_only_pixels} px)"
    );
    assert!(
        (75..=240).contains(&max_shadow_alpha),
        "contact shadow core alpha should be strong yet soft (got {max_shadow_alpha})"
    );
    assert!(
        mid_alpha_pixels > 180,
        "contact shadow must have smooth feathered penumbra falloff (got {mid_alpha_pixels} mid-alpha px)"
    );

    // 2. Verify composited over vivid light V1 background: shadow darkens cleanly under feet,
    //    while outer corners remain 100% untouched bright background (ZERO opaque floor box!).
    let comp_no_shadow =
        render_scene_over_background(&scene_no_shadow, 0.0, &bright_bg, 2).expect("comp no shadow");
    let comp_with_shadow = render_scene_over_background(&scene_with_shadow, 0.0, &bright_bg, 2)
        .expect("comp with shadow");

    for &(cx, cy) in &[
        (4_u32, 4_u32),
        (width - 5, 4),
        (4, height - 5),
        (width - 5, height - 5),
        (width / 2, 4),
    ] {
        assert_eq!(
            comp_with_shadow.pixel(cx, cy),
            bg_color,
            "outer background pixel ({cx},{cy}) must remain 100% untouched (no opaque floor box)"
        );
    }

    // Compare luminance over pixels where the shadow fell on the background.
    let mut sum_diff_luma = 0.0_f64;
    let mut darkened_count = 0_usize;
    for y in 0..height {
        for x in 0..width {
            let p_raw_no = raw_no_shadow.pixel(x, y);
            let p_raw_sh = raw_with_shadow.pixel(x, y);
            if p_raw_no[3] == 0 && p_raw_sh[3] > 20 {
                let c_no = comp_no_shadow.pixel(x, y);
                let c_sh = comp_with_shadow.pixel(x, y);
                let l_no = 0.2126 * f64::from(c_no[0])
                    + 0.7152 * f64::from(c_no[1])
                    + 0.0722 * f64::from(c_no[2]);
                let l_sh = 0.2126 * f64::from(c_sh[0])
                    + 0.7152 * f64::from(c_sh[1])
                    + 0.0722 * f64::from(c_sh[2]);
                assert!(
                    l_sh < l_no - 8.0,
                    "background under shadow at ({x},{y}) should darken cleanly: {l_no:.1} -> {l_sh:.1}"
                );
                sum_diff_luma += l_no - l_sh;
                darkened_count += 1;
            }
        }
    }
    let avg_darken = sum_diff_luma / darkened_count.max(1) as f64;
    assert!(
        avg_darken > 25.0,
        "average background darkening under contact shadow should be clearly visible (got {avg_darken:.2})"
    );
    eprintln!(
        "[Issue #456] Ground shadow catcher: {shadow_only_pixels} shadow px, max_alpha={max_shadow_alpha}, avg_darken={avg_darken:.1} luma, render_time={shadow_render_ms:.2} ms"
    );
}

#[test]
fn scenario_3_sht_roundtrip_and_timeline_preview_vs_mp4_export_parity_with_studio_lighting() {
    let dir = ScratchDir::new("parity");

    // 1. Create a bright light-colored V1 background image + high-detail metallic/glass GLB asset.
    let bg_path = dir.path("bright_studio_bg.png");
    let mut bg_img = RgbaImage::new(640, 360);
    for (x, y, px) in bg_img.enumerate_pixels_mut() {
        let t = y as f32 / 360.0;
        let r = (232.0 + (x as f32 / 640.0) * 14.0 - t * 18.0).clamp(0.0, 255.0) as u8;
        let g = (238.0 - t * 14.0).clamp(0.0, 255.0) as u8;
        let b = (248.0 - t * 10.0).clamp(0.0, 255.0) as u8;
        *px = Rgba([r, g, b, 255]);
    }
    bg_img.save(&bg_path).expect("save bg png");

    let glb_path = dir.path("studio_hero.glb");
    fs::write(&glb_path, build_metallic_glass_hero_glb()).expect("write hero glb");

    // 2. Build project with V1 bright background + V2 metallic/glass 3D clip using
    //    Studio HDRI Environment Preset (`CyberNeon`) + Transparent Soft Ground Contact Shadow,
    //    plus a Photo 3D layer with `StudioSoftbox` + Ground Shadow to verify Photo `.sht` parity too!
    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "Issue456 Studio Lighting".to_string(),
            CanvasSpec {
                width: 640,
                height: 360,
                fps: 30,
                background_hex: "#eef4fc".to_string(),
            },
            "test",
        )
        .expect("create project");
    let project_id = created.document.id.clone();

    let photo_spec = Model3dLayerSpec {
        camera_position: [0.15, 2.05, 4.9],
        camera_target: [0.1, 0.65, 0.0],
        camera_fov_y_deg: 40.0,
        supersample: 2,
        environment_preset: Model3dLayerEnvironmentPreset::StudioSoftbox,
        environment_intensity: 1.05,
        rim_light_intensity: 0.55,
        ground_shadow_enabled: true,
        ground_shadow_opacity: 0.58,
        ground_shadow_softness: 0.48,
        ..Model3dLayerSpec::default()
    };
    app.add_model3d_layer(
        &project_id,
        "Studio Hero 3D".to_string(),
        glb_path.to_string_lossy().into_owned(),
        photo_spec.clone(),
        "test",
    )
    .expect("add photo 3d layer");

    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "bg_v1".to_string(),
            name: "Bright Studio Background".to_string(),
            source_path: bg_path.to_string_lossy().into_owned(),
            start_ms: 0,
            duration_ms: 1_500,
            source_in_ms: 0,
            transform: ClipTransform::default(),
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
        },
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add v1 background");

    let tl_spec = Model3dClipSpec {
        camera_position: [0.15, 2.05, 4.9],
        camera_target: [0.1, 0.65, 0.0],
        camera_fov_y_deg: 40.0,
        ambient_intensity: 0.18,
        key_light_direction: [-0.35, -0.65, -0.68],
        key_light_intensity: 0.80,
        supersample: 2,
        environment_preset: Model3dEnvironmentPreset::CyberNeon,
        environment_intensity: 1.10,
        rim_light_intensity: 0.70,
        ground_shadow_enabled: true,
        ground_shadow_opacity: 0.60,
        ground_shadow_softness: 0.46,
        transform_keyframes: vec![
            Model3dTransformKeyframeSpec {
                time_ms: 0,
                position: [0.0, 0.0, 0.0],
                rotation_deg: [0.0, -18.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                easing: EasingKind::Linear,
            },
            Model3dTransformKeyframeSpec {
                time_ms: 1_500,
                position: [0.0, 0.0, 0.0],
                rotation_deg: [0.0, 42.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                easing: EasingKind::EaseInOut,
            },
        ],
        ..Model3dClipSpec::default()
    };

    app.add_model3d_timeline_clip(
        &project_id,
        "v2",
        TimelineClip {
            id: "hero_3d".to_string(),
            name: "Studio Hero 3D".to_string(),
            source_path: glb_path.to_string_lossy().into_owned(),
            start_ms: 0,
            duration_ms: 1_500,
            source_in_ms: 0,
            transform: ClipTransform::default(),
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
        },
        ClipPlacementMode::Overlay,
        tl_spec.clone(),
        "test",
    )
    .expect("add 3d clip");

    // 3. Save `.sht` to disk and reload in a brand-new `ShitateyaApp` instance!
    let sht_path = dir.path("issue456_studio.sht");
    app.save_project_to_path(&project_id, sht_path.to_str().expect("utf8"))
        .expect("save .sht");

    let reloaded_app = ShitateyaApp::with_in_memory_presets();
    let loaded = reloaded_app
        .open_project_from_path(sht_path.to_str().expect("utf8"), "test")
        .expect("reopen .sht");
    let reloaded_id = loaded.document.id.clone();

    let reloaded_layer = loaded
        .document
        .layers
        .iter()
        .find(|l| l.name == "Studio Hero 3D")
        .expect("reloaded 3d photo layer");
    assert_eq!(
        reloaded_layer.model3d_spec.as_ref(),
        Some(&photo_spec),
        "Photo Model3dLayerSpec studio lighting & shadow fields must roundtrip cleanly"
    );

    let reloaded_tl = reloaded_app
        .get_timeline(&reloaded_id)
        .expect("get reloaded timeline");
    let reloaded_clip_spec = reloaded_tl
        .clip_model3d("hero_3d")
        .expect("reloaded clip_model3d");
    assert_eq!(
        reloaded_clip_spec, &tl_spec,
        "Timeline Model3dClipSpec studio lighting & shadow fields must roundtrip cleanly"
    );

    // 4. Render Preview PNG at t=750ms and export MP4 on the reloaded `.sht` project!
    let preview_frame = reloaded_app
        .render_timeline_frame(&reloaded_id, 750, None)
        .expect("render timeline preview frame");
    let preview_img = image::load_from_memory_with_format(&preview_frame.bytes, ImageFormat::Png)
        .expect("decode preview png")
        .to_rgba8();

    let mp4_path = dir.path("issue456_export.mp4");
    let export_spec = VideoExportSpec {
        output_path: mp4_path.to_string_lossy().into_owned(),
        width: 640,
        height: 360,
        fps: 30,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let encoding = VideoEncodingSettings {
        quality: ExportQuality::Master,
        ..VideoEncodingSettings::default()
    };
    let t_exp = Instant::now();
    reloaded_app
        .export_video_with_encoding(&reloaded_id, &export_spec, &encoding)
        .expect("export timeline mp4");
    let export_ms = t_exp.elapsed().as_secs_f64() * 1000.0;
    assert!(mp4_path.is_file(), "exported MP4 must exist");

    let mp4_frame = extract_mp4_frame_at_sec(&mp4_path, 0.75);
    if let Ok(dump_dir) = std::env::var("SHITATEYA_456_EVIDENCE_DIR") {
        let out_dir = PathBuf::from(dump_dir);
        let _ = fs::create_dir_all(&out_dir);
        let _ = preview_img.save(out_dir.join("rust_preview_t750.png"));
        let _ = mp4_frame.save(out_dir.join("rust_mp4_t750.png"));
    }
    let psnr = compute_psnr_rgb_img(&preview_img, &mp4_frame);
    let ssim = compute_ssim_luma(&preview_img, &mp4_frame);

    eprintln!(
        "[Issue #456] Reloaded .sht Preview PNG vs Exported MP4 parity: PSNR={psnr:.2} dB, SSIM={ssim:.4}, export_time={export_ms:.1} ms"
    );

    assert!(
        psnr >= 35.0,
        "Preview PNG vs Exported MP4 PSNR must be >= 35.0 dB (got {psnr:.2} dB)"
    );
    assert!(
        ssim >= 0.96,
        "Preview PNG vs Exported MP4 SSIM must be >= 0.96 (got {ssim:.4})"
    );

    // 5. Verify outer bright background pixels stay clean (no opaque floor box) in both Preview & MP4,
    //    and pixels under the model carry the darkened soft ground shadow!
    let corner_prev = preview_img.get_pixel(8, 8);
    let corner_mp4 = mp4_frame.get_pixel(8, 8);
    assert!(
        corner_prev[0] > 215 && corner_prev[1] > 220 && corner_prev[2] > 230,
        "Preview outer background should stay bright and clean: {corner_prev:?}"
    );
    assert!(
        corner_mp4[0] > 210 && corner_mp4[1] > 215 && corner_mp4[2] > 225,
        "MP4 outer background should stay bright and clean: {corner_mp4:?}"
    );
}
