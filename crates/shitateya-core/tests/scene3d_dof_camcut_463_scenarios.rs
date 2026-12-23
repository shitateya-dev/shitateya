//! 利用者シナリオ検証（Issue #463）:
//! 3D モデルを用いた商品紹介や映像演出を行う制作者が、
//! 1. Z-Buffer 被写界深度（Depth-of-Field）を有効化してピント面を鮮明に保ちながら
//!    手前・奥のパーツを滑らかにボカし、`.sht` 保存→再読込後のタイムライン確認画面（Preview PNG）と
//!    書き出し MP4 動画が一致する（PSNR >= 36 dB / SSIM >= 0.98）こと
//! 2. マルチカメラ瞬時カット切替（`hold: true`）を設定し、カット直前までカメラがドリフトせず
//!    切替時刻で瞬時に別アングルへ切り替わることを、`.sht` 保存→再読込後の Preview PNG と
//!    実 FFmpeg MP4 書き出しの双方で定量検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use image::{ImageFormat, Rgba, RgbaImage};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::scene3d::domain::{
    create_cube_mesh, render_scene_frame, AlphaMode, AmbientLight, BackgroundMode, Camera3D,
    ColorRgb, ColorRgba, DepthOfFieldConfig, DirectionalLight, LightingRig, Material3D, Mesh3D,
    PointLight, RenderSettings, RgbaImageBuffer, Scene3D, SceneObject3D, Transform3D, Vec3,
};
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, EasingKind,
    ExportQuality, Model3dCameraKeyframeSpec, Model3dClipSpec, TimelineClip, VideoEncodingSettings,
    VideoExportSpec,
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
            "shitateya_issue463_{label}_{}_{seq}",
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

/// Builds a multi-primitive `.glb` containing three depth-separated, screen-X-separated cubes:
/// - Foreground (left, z = +2.1): vivid crimson red
/// - Subject / Focus plane (center, z = 0.0): crisp cyan-blue
/// - Background (right, z = -3.0): warm amber-yellow
fn build_three_depth_cubes_glb() -> Vec<u8> {
    let cube_fg = create_cube_mesh(0.95);
    let cube_mid = create_cube_mesh(1.15);
    let cube_bg = create_cube_mesh(1.45);

    let mut bin = Vec::new();
    let mut append_mesh = |mesh: &Mesh3D, offset: [f32; 3]| {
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

    let fg = append_mesh(&cube_fg, [-1.75, 0.0, 2.1]);
    let mid = append_mesh(&cube_mid, [0.0, 0.0, 0.0]);
    let bg = append_mesh(&cube_bg, [3.55, 0.0, -3.0]);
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
                    "name": "ForegroundRed",
                    "pbrMetallicRoughness": {{
                        "baseColorFactor": [0.92, 0.18, 0.18, 1.0],
                        "metallicFactor": 0.15,
                        "roughnessFactor": 0.35
                    }},
                    "doubleSided": true
                }},
                {{
                    "name": "FocusCyan",
                    "pbrMetallicRoughness": {{
                        "baseColorFactor": [0.14, 0.76, 0.94, 1.0],
                        "metallicFactor": 0.25,
                        "roughnessFactor": 0.30
                    }},
                    "doubleSided": true
                }},
                {{
                    "name": "BackgroundGold",
                    "pbrMetallicRoughness": {{
                        "baseColorFactor": [0.96, 0.78, 0.16, 1.0],
                        "metallicFactor": 0.15,
                        "roughnessFactor": 0.35
                    }},
                    "doubleSided": true
                }}
            ],
            "meshes": [{{
                "name": "ThreeDepthCubes",
                "primitives": [
                    {{"attributes": {{"POSITION": 0, "NORMAL": 1}}, "indices": 2, "material": 0, "mode": 4}},
                    {{"attributes": {{"POSITION": 3, "NORMAL": 4}}, "indices": 5, "material": 1, "mode": 4}},
                    {{"attributes": {{"POSITION": 6, "NORMAL": 7}}, "indices": 8, "material": 2, "mode": 4}}
                ]
            }}],
            "buffers": [{{"byteLength": {}}}],
            "bufferViews": [
                {{"buffer": 0, "byteOffset": {}, "byteLength": {}}},
                {{"buffer": 0, "byteOffset": {}, "byteLength": {}}},
                {{"buffer": 0, "byteOffset": {}, "byteLength": {}}},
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
                {{"bufferView": 5, "componentType": 5125, "count": {}, "type": "SCALAR"}},
                {{"bufferView": 6, "componentType": 5126, "count": {}, "type": "VEC3"}},
                {{"bufferView": 7, "componentType": 5126, "count": {}, "type": "VEC3"}},
                {{"bufferView": 8, "componentType": 5125, "count": {}, "type": "SCALAR"}}
            ]
        }}"#,
        bin.len(),
        fg.0,
        fg.1,
        fg.2,
        fg.3,
        fg.4,
        fg.5,
        mid.0,
        mid.1,
        mid.2,
        mid.3,
        mid.4,
        mid.5,
        bg.0,
        bg.1,
        bg.2,
        bg.3,
        bg.4,
        bg.5,
        fg.6,
        fg.6,
        fg.7,
        mid.6,
        mid.6,
        mid.7,
        bg.6,
        bg.6,
        bg.7,
    );

    pack_glb(&json, &bin)
}

/// Builds an asymmetric multi-color `.glb` hero sculpture so Front, Side Closeup, and Top-Down
/// camera cuts produce unmistakably distinct silhouettes and color distributions.
fn build_asymmetric_multicam_glb() -> Vec<u8> {
    let base = create_cube_mesh(1.4);
    let side_fin = create_cube_mesh(0.8);
    let top_spire = create_cube_mesh(0.65);

    let mut bin = Vec::new();
    let mut append_scaled = |mesh: &Mesh3D, scale: [f32; 3], offset: [f32; 3]| {
        let pos_off = bin.len();
        for v in &mesh.vertices {
            for c in [
                v.position.x * scale[0] + offset[0],
                v.position.y * scale[1] + offset[1],
                v.position.z * scale[2] + offset[2],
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

    let b = append_scaled(&base, [1.5, 0.7, 0.8], [0.0, 0.0, 0.0]);
    let s = append_scaled(&side_fin, [0.4, 1.8, 0.5], [1.25, 0.55, 0.2]);
    let t = append_scaled(&top_spire, [0.5, 0.4, 1.9], [-0.85, 0.85, -0.5]);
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
                    "name": "BodyBlue",
                    "pbrMetallicRoughness": {{
                        "baseColorFactor": [0.18, 0.48, 0.92, 1.0],
                        "metallicFactor": 0.25,
                        "roughnessFactor": 0.35
                    }},
                    "doubleSided": true
                }},
                {{
                    "name": "FinCrimson",
                    "pbrMetallicRoughness": {{
                        "baseColorFactor": [0.95, 0.22, 0.24, 1.0],
                        "metallicFactor": 0.20,
                        "roughnessFactor": 0.30
                    }},
                    "doubleSided": true
                }},
                {{
                    "name": "SpireEmerald",
                    "pbrMetallicRoughness": {{
                        "baseColorFactor": [0.16, 0.88, 0.48, 1.0],
                        "metallicFactor": 0.20,
                        "roughnessFactor": 0.30
                    }},
                    "doubleSided": true
                }}
            ],
            "meshes": [{{
                "name": "AsymmetricMulticamHero",
                "primitives": [
                    {{"attributes": {{"POSITION": 0, "NORMAL": 1}}, "indices": 2, "material": 0, "mode": 4}},
                    {{"attributes": {{"POSITION": 3, "NORMAL": 4}}, "indices": 5, "material": 1, "mode": 4}},
                    {{"attributes": {{"POSITION": 6, "NORMAL": 7}}, "indices": 8, "material": 2, "mode": 4}}
                ]
            }}],
            "buffers": [{{"byteLength": {}}}],
            "bufferViews": [
                {{"buffer": 0, "byteOffset": {}, "byteLength": {}}},
                {{"buffer": 0, "byteOffset": {}, "byteLength": {}}},
                {{"buffer": 0, "byteOffset": {}, "byteLength": {}}},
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
                {{"bufferView": 5, "componentType": 5125, "count": {}, "type": "SCALAR"}},
                {{"bufferView": 6, "componentType": 5126, "count": {}, "type": "VEC3"}},
                {{"bufferView": 7, "componentType": 5126, "count": {}, "type": "VEC3"}},
                {{"bufferView": 8, "componentType": 5125, "count": {}, "type": "SCALAR"}}
            ]
        }}"#,
        bin.len(),
        b.0,
        b.1,
        b.2,
        b.3,
        b.4,
        b.5,
        s.0,
        s.1,
        s.2,
        s.3,
        s.4,
        s.5,
        t.0,
        t.1,
        t.2,
        t.3,
        t.4,
        t.5,
        b.6,
        b.6,
        b.7,
        s.6,
        s.6,
        s.7,
        t.6,
        t.6,
        t.7,
    );

    pack_glb(&json, &bin)
}

fn pack_glb(json: &str, bin: &[u8]) -> Vec<u8> {
    let mut json_bytes = json.as_bytes().to_vec();
    while !json_bytes.len().is_multiple_of(4) {
        json_bytes.push(b' ');
    }
    let total_len = 12 + 8 + json_bytes.len() + 8 + bin.len();
    let mut glb = Vec::with_capacity(total_len);
    glb.extend_from_slice(b"glTF");
    glb.extend_from_slice(&2u32.to_le_bytes());
    glb.extend_from_slice(&(total_len as u32).to_le_bytes());
    glb.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x4E4F_534Au32.to_le_bytes());
    glb.extend_from_slice(&json_bytes);
    glb.extend_from_slice(&(bin.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x004E_4942u32.to_le_bytes());
    glb.extend_from_slice(bin);
    glb
}

fn make_three_depth_scene(dof: DepthOfFieldConfig) -> Scene3D {
    let mut fg = SceneObject3D::new("fg_cube", "ForegroundCube", create_cube_mesh(0.90));
    fg.transform = Transform3D {
        position: Vec3::new(-1.75, 0.0, 2.1),
        rotation_deg: Vec3::new(12.0, 20.0, 0.0),
        scale: Vec3::ONE,
    };
    fg.material = Material3D {
        base_color: ColorRgba::new(0.92, 0.18, 0.18, 1.0),
        metallic: 0.15,
        roughness: 0.35,
        emissive: ColorRgb::BLACK,
        double_sided: true,
    };

    let mut mid = SceneObject3D::new("focus_cube", "FocusCube", create_cube_mesh(0.95));
    mid.transform = Transform3D {
        position: Vec3::new(0.0, 0.0, 0.0),
        rotation_deg: Vec3::new(10.0, 24.0, 0.0),
        scale: Vec3::ONE,
    };
    mid.material = Material3D {
        base_color: ColorRgba::new(0.14, 0.76, 0.94, 1.0),
        metallic: 0.25,
        roughness: 0.30,
        emissive: ColorRgb::BLACK,
        double_sided: true,
    };

    let mut bg = SceneObject3D::new("bg_cube", "BackgroundCube", create_cube_mesh(1.45));
    bg.transform = Transform3D {
        position: Vec3::new(3.55, 0.0, -3.0),
        rotation_deg: Vec3::new(12.0, -22.0, 0.0),
        scale: Vec3::ONE,
    };
    bg.material = Material3D {
        base_color: ColorRgba::new(0.96, 0.78, 0.16, 1.0),
        metallic: 0.15,
        roughness: 0.35,
        emissive: ColorRgb::BLACK,
        double_sided: true,
    };

    Scene3D {
        objects: vec![fg, mid, bg],
        camera: Camera3D {
            position: Vec3::new(0.0, 0.2, 6.0),
            target: Vec3::new(0.0, 0.0, 0.0),
            up: Vec3::UNIT_Y,
            fov_y_deg: 44.0,
            roll_deg: 0.0,
            near: 0.1,
            far: 100.0,
        },
        camera_keyframes: Vec::new(),
        lighting: LightingRig {
            ambient: AmbientLight {
                color: ColorRgb::new(0.92, 0.94, 0.98),
                intensity: 0.28,
            },
            directional_lights: vec![DirectionalLight {
                direction: Vec3::new(-0.35, -0.55, -0.75),
                color: ColorRgb::new(1.0, 0.98, 0.95),
                intensity: 1.25,
                enabled: true,
            }],
            point_lights: vec![PointLight {
                position: Vec3::new(-2.4, 2.2, 3.0),
                color: ColorRgb::new(0.85, 0.92, 1.0),
                intensity: 0.35,
                range: 14.0,
                enabled: true,
            }],
            ..LightingRig::default()
        },
        dof,
        duration_sec: 2.0,
        ..Scene3D::default()
    }
}

/// Measures high-frequency edge sharpness (mean squared Sobel gradient over edge pixels) inside
/// horizontal X band `[x0, x1)` of an RGBA8 buffer composited over a dark slate backdrop.
fn measure_zone_edge_sharpness(buf: &RgbaImageBuffer, x0: u32, x1: u32) -> (f64, f64, usize) {
    let w = buf.width;
    let h = buf.height;
    let straight = buf.to_straight_rgba();

    // Composite onto dark slate (20, 24, 32) so silhouette edges are measured faithfully.
    let luma_at = |x: u32, y: u32| -> f64 {
        let px = straight.pixel(x, y);
        let a = f64::from(px[3]) / 255.0;
        let r = f64::from(px[0]) * a + 20.0 * (1.0 - a);
        let g = f64::from(px[1]) * a + 24.0 * (1.0 - a);
        let b = f64::from(px[2]) * a + 32.0 * (1.0 - a);
        0.2126 * r + 0.7152 * g + 0.0722 * b
    };

    let mut max_grad = 0.0_f64;
    let mut grad_sq_sum = 0.0_f64;
    let mut semi_alpha_count = 0usize;
    let mut active_count = 0usize;

    for y in 1..(h - 1) {
        for x in x0.max(1)..x1.min(w - 1) {
            let a = straight.pixel(x, y)[3];
            if a > 8 && a < 247 {
                semi_alpha_count += 1;
            }
            let gx = -luma_at(x - 1, y - 1) + luma_at(x + 1, y - 1) - 2.0 * luma_at(x - 1, y)
                + 2.0 * luma_at(x + 1, y)
                - luma_at(x - 1, y + 1)
                + luma_at(x + 1, y + 1);
            let gy = -luma_at(x - 1, y - 1) - 2.0 * luma_at(x, y - 1) - luma_at(x + 1, y - 1)
                + luma_at(x - 1, y + 1)
                + 2.0 * luma_at(x, y + 1)
                + luma_at(x + 1, y + 1);
            let mag = (gx * gx + gy * gy).sqrt() / 4.0;
            if mag > max_grad {
                max_grad = mag;
            }
            if mag > 4.0 {
                grad_sq_sum += mag * mag;
                active_count += 1;
            }
        }
    }

    let rms_edge = if active_count == 0 {
        0.0
    } else {
        (grad_sq_sum / active_count as f64).sqrt()
    };
    (rms_edge, max_grad, semi_alpha_count)
}

fn write_studio_backdrop_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        let t = y as f32 / (height.saturating_sub(1).max(1) as f32);
        let r = (24.0 + t * 18.0).round() as u8;
        let g = (28.0 + t * 22.0).round() as u8;
        let b = (38.0 + t * 28.0).round() as u8;
        for x in 0..width {
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    img.save(path).expect("save studio backdrop png");
}

fn extract_mp4_frame_at_sec(mp4_path: &Path, sec: f64) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg binary");
    let out_png = mp4_path.with_extension(format!("frame_{}.png", (sec * 1000.0).round() as u32));
    let status = Command::new(&ffmpeg.path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{sec:.3}"),
            "-i",
            mp4_path.to_str().expect("mp4 path utf8"),
            "-frames:v",
            "1",
            out_png.to_str().expect("png path utf8"),
        ])
        .status()
        .expect("spawn ffmpeg for frame extraction");
    assert!(
        status.success(),
        "ffmpeg frame extraction failed for {}",
        mp4_path.display()
    );
    image::open(&out_png)
        .expect("decode extracted mp4 frame")
        .to_rgba8()
}

fn compute_psnr_rgb_img(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut mse = 0.0_f64;
    let total = (a.width() as usize) * (a.height() as usize) * 3;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            let d = f64::from(pa[c]) - f64::from(pb[c]);
            mse += d * d;
        }
    }
    mse /= total.max(1) as f64;
    if mse <= 1e-12 {
        99.9
    } else {
        10.0 * ((255.0_f64 * 255.0_f64) / mse).log10()
    }
}

fn compute_ssim_luma(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let luma = |p: &Rgba<u8>| -> f64 {
        0.2126 * f64::from(p[0]) + 0.7152 * f64::from(p[1]) + 0.0722 * f64::from(p[2])
    };
    let n = (a.width() as usize) * (a.height() as usize);
    let mut mu_x = 0.0_f64;
    let mut mu_y = 0.0_f64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        mu_x += luma(pa);
        mu_y += luma(pb);
    }
    mu_x /= n as f64;
    mu_y /= n as f64;

    let mut var_x = 0.0_f64;
    let mut var_y = 0.0_f64;
    let mut cov_xy = 0.0_f64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        let dx = luma(pa) - mu_x;
        let dy = luma(pb) - mu_y;
        var_x += dx * dx;
        var_y += dy * dy;
        cov_xy += dx * dy;
    }
    var_x /= n as f64;
    var_y /= n as f64;
    cov_xy /= n as f64;

    let c1 = (0.01 * 255.0_f64).powi(2);
    let c2 = (0.03 * 255.0_f64).powi(2);
    ((2.0 * mu_x * mu_y + c1) * (2.0 * cov_xy + c2))
        / ((mu_x * mu_x + mu_y * mu_y + c1) * (var_x + var_y + c2))
}

fn mean_abs_rgb_diff(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut sum = 0.0_f64;
    let total = (a.width() as usize) * (a.height() as usize) * 3;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            sum += (f64::from(pa[c]) - f64::from(pb[c])).abs();
        }
    }
    sum / total.max(1) as f64
}

#[test]
fn scenario_1_dof_zbuffer_bokeh_sharpness_and_sht_preview_vs_mp4_parity() {
    let settings = RenderSettings {
        width: 640,
        height: 360,
        background: BackgroundMode::Transparent,
        alpha_mode: AlphaMode::Straight,
        supersample: 1,
    };

    // 1. Direct Z-Buffer DoF sharpness verification across 3 distinct depth planes:
    //    Left = Foreground (z=+2.1, d=3.9), Center = Focus plane (z=0.0, d=6.0), Right = Background (z=-3.0, d=9.0).
    let scene_off = make_three_depth_scene(DepthOfFieldConfig::default());
    let scene_zero_radius = make_three_depth_scene(DepthOfFieldConfig {
        enabled: true,
        blur_radius: 0.0,
        ..DepthOfFieldConfig::default()
    });
    let scene_dof = make_three_depth_scene(DepthOfFieldConfig {
        enabled: true,
        focus_distance: 6.0,
        focus_range: 1.4,
        blur_radius: 8.5,
        auto_focus_subject: true,
    });

    let img_off = render_scene_frame(&scene_off, 0.0, &settings).expect("render dof off");
    let img_zero =
        render_scene_frame(&scene_zero_radius, 0.0, &settings).expect("render dof zero radius");
    assert_eq!(
        img_off.pixels, img_zero.pixels,
        "blur_radius == 0.0 must be a complete bit-exact no-op"
    );

    let t_dof = Instant::now();
    let img_dof = render_scene_frame(&scene_dof, 0.0, &settings).expect("render dof on");
    let dof_render_ms = t_dof.elapsed().as_secs_f64() * 1000.0;

    let (fg_rms_off, fg_max_off, _) = measure_zone_edge_sharpness(&img_off, 0, 220);
    let (mid_rms_off, mid_max_off, _) = measure_zone_edge_sharpness(&img_off, 220, 420);
    let (bg_rms_off, bg_max_off, _) = measure_zone_edge_sharpness(&img_off, 420, 640);

    let (fg_rms_dof, fg_max_dof, fg_semi) = measure_zone_edge_sharpness(&img_dof, 0, 220);
    let (mid_rms_dof, mid_max_dof, _) = measure_zone_edge_sharpness(&img_dof, 220, 420);
    let (bg_rms_dof, bg_max_dof, bg_semi) = measure_zone_edge_sharpness(&img_dof, 420, 640);

    eprintln!(
        "[Issue #463 DoF] render={dof_render_ms:.1}ms | FG rms {fg_rms_off:.1}->{fg_rms_dof:.1} (max {fg_max_off:.1}->{fg_max_dof:.1}, semi_a={fg_semi}) | FOCUS rms {mid_rms_off:.1}->{mid_rms_dof:.1} (max {mid_max_off:.1}->{mid_max_dof:.1}) | BG rms {bg_rms_off:.1}->{bg_rms_dof:.1} (max {bg_max_off:.1}->{bg_max_dof:.1}, semi_a={bg_semi})"
    );

    // Focus subject stays razor-sharp (nearly identical edge energy)
    assert!(
        mid_rms_dof >= mid_rms_off * 0.94 && mid_max_dof >= mid_max_off * 0.94,
        "In-focus center cube must remain sharp: off=({mid_rms_off:.1}, {mid_max_off:.1}) vs dof=({mid_rms_dof:.1}, {mid_max_dof:.1})"
    );
    // Both Foreground and Background objects exhibit clear optical bokeh blur (sharp drop in edge gradient)
    assert!(
        fg_rms_dof < fg_rms_off * 0.72 && fg_max_dof < fg_max_off * 0.68,
        "Out-of-focus foreground cube must blur significantly: off=({fg_rms_off:.1}, {fg_max_off:.1}) vs dof=({fg_rms_dof:.1}, {fg_max_dof:.1})"
    );
    assert!(
        bg_rms_dof < bg_rms_off * 0.72 && bg_max_dof < bg_max_off * 0.68,
        "Out-of-focus background cube must blur significantly: off=({bg_rms_off:.1}, {bg_max_off:.1}) vs dof=({bg_rms_dof:.1}, {bg_max_dof:.1})"
    );
    // Transparent bokeh edges generate smooth semi-transparent alpha halo pixels
    assert!(
        fg_semi > 400 && bg_semi > 400,
        "Blurred transparent silhouettes must produce smooth semi-transparent bokeh halos (fg={fg_semi}, bg={bg_semi})"
    );

    // 2. End-to-end Timeline `.sht` save -> reload -> Preview PNG vs Exported MP4 parity!
    let dir = ScratchDir::new("dof_parity");
    let glb_path = dir.path("three_depth_cubes.glb");
    fs::write(&glb_path, build_three_depth_cubes_glb()).expect("write glb");

    let bg_path = dir.path("studio_bg.png");
    write_studio_backdrop_png(&bg_path, 640, 360);

    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "Issue463 DoF Parity".to_string(),
            CanvasSpec {
                width: 640,
                height: 360,
                fps: 30,
                background_hex: "#181c26".to_string(),
            },
            "test",
        )
        .expect("create project");
    let project_id = created.document.id.clone();

    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "bg_v1".to_string(),
            name: "Studio Backdrop".to_string(),
            source_path: bg_path.to_string_lossy().into_owned(),
            start_ms: 0,
            duration_ms: 1_200,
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
    .expect("add backdrop clip");

    let tl_spec = Model3dClipSpec {
        camera_position: [0.0, 0.2, 6.0],
        camera_target: [0.0, 0.0, 0.0],
        camera_fov_y_deg: 44.0,
        ambient_intensity: 0.28,
        key_light_direction: [-0.35, -0.55, -0.75],
        key_light_intensity: 1.25,
        supersample: 1,
        dof_enabled: true,
        dof_focus_distance: 6.0,
        dof_focus_range: 1.4,
        dof_blur_radius: 8.5,
        dof_auto_focus_subject: true,
        ..Model3dClipSpec::default()
    };

    app.add_model3d_timeline_clip(
        &project_id,
        "v2",
        TimelineClip {
            id: "dof_3d_clip".to_string(),
            name: "Three Depth Cubes 3D".to_string(),
            source_path: glb_path.to_string_lossy().into_owned(),
            start_ms: 0,
            duration_ms: 1_200,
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
    .expect("add 3d dof clip");

    let sht_path = dir.path("issue463_dof.sht");
    app.save_project_to_path(&project_id, sht_path.to_str().expect("utf8"))
        .expect("save .sht");

    let reloaded_app = ShitateyaApp::with_in_memory_presets();
    let loaded = reloaded_app
        .open_project_from_path(sht_path.to_str().expect("utf8"), "test")
        .expect("reopen .sht");
    let reloaded_id = loaded.document.id.clone();

    let reloaded_tl = reloaded_app
        .get_timeline(&reloaded_id)
        .expect("get reloaded timeline");
    assert_eq!(
        reloaded_tl.clip_model3d("dof_3d_clip"),
        Some(&tl_spec),
        "Model3dClipSpec DoF fields must roundtrip cleanly across .sht save/reload"
    );

    let preview_frame = reloaded_app
        .render_timeline_frame(&reloaded_id, 500, None)
        .expect("render timeline preview frame");
    let preview_img = image::load_from_memory_with_format(&preview_frame.bytes, ImageFormat::Png)
        .expect("decode preview png")
        .to_rgba8();

    let mp4_path = dir.path("issue463_dof_export.mp4");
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
    reloaded_app
        .export_video_with_encoding(&reloaded_id, &export_spec, &encoding)
        .expect("export dof timeline mp4");
    assert!(mp4_path.is_file(), "exported DoF MP4 must exist");

    let mp4_frame = extract_mp4_frame_at_sec(&mp4_path, 0.50);
    if let Ok(dump_dir) = std::env::var("SHITATEYA_463_EVIDENCE_DIR") {
        let out_dir = PathBuf::from(dump_dir);
        let _ = fs::create_dir_all(&out_dir);
        let _ = preview_img.save(out_dir.join("dof_preview_t500.png"));
        let _ = mp4_frame.save(out_dir.join("dof_mp4_t500.png"));
    }

    let psnr = compute_psnr_rgb_img(&preview_img, &mp4_frame);
    let ssim = compute_ssim_luma(&preview_img, &mp4_frame);
    eprintln!("[Issue #463 DoF Parity] Preview PNG vs MP4: PSNR={psnr:.2} dB, SSIM={ssim:.4}");

    assert!(
        psnr >= 36.0,
        "DoF Preview PNG vs Exported MP4 PSNR must be >= 36.0 dB (got {psnr:.2} dB)"
    );
    assert!(
        ssim >= 0.98,
        "DoF Preview PNG vs Exported MP4 SSIM must be >= 0.98 (got {ssim:.4})"
    );
}

#[test]
fn scenario_2_multicam_instant_hold_cut_and_sht_preview_vs_mp4_parity() {
    let dir = ScratchDir::new("multicam_hold");
    let glb_path = dir.path("asymmetric_hero.glb");
    fs::write(&glb_path, build_asymmetric_multicam_glb()).expect("write asymmetric glb");

    let bg_path = dir.path("studio_bg.png");
    write_studio_backdrop_png(&bg_path, 640, 360);

    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "Issue463 MultiCam Hold Cuts".to_string(),
            CanvasSpec {
                width: 640,
                height: 360,
                fps: 30,
                background_hex: "#181c26".to_string(),
            },
            "test",
        )
        .expect("create project");
    let project_id = created.document.id.clone();

    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "bg_v1".to_string(),
            name: "Studio Backdrop".to_string(),
            source_path: bg_path.to_string_lossy().into_owned(),
            start_ms: 0,
            duration_ms: 2_600,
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
    .expect("add backdrop");

    let tl_spec = Model3dClipSpec {
        camera_position: [0.0, 0.3, 6.2],
        camera_target: [0.0, 0.2, 0.0],
        camera_fov_y_deg: 44.0,
        ambient_intensity: 0.28,
        key_light_direction: [-0.35, -0.55, -0.75],
        key_light_intensity: 1.25,
        supersample: 1,
        camera_keyframes: vec![
            Model3dCameraKeyframeSpec {
                time_ms: 0,
                position: [0.0, 0.3, 6.2],
                target: [0.0, 0.2, 0.0],
                fov_y_deg: 44.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
                hold: true,
            },
            Model3dCameraKeyframeSpec {
                time_ms: 1_000,
                position: [4.2, 0.4, 0.2],
                target: [0.0, 0.2, 0.0],
                fov_y_deg: 32.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
                hold: true,
            },
            Model3dCameraKeyframeSpec {
                time_ms: 2_000,
                position: [0.0, 6.5, 0.6],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 46.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
                hold: false,
            },
        ],
        ..Model3dClipSpec::default()
    };

    // Pure domain evaluation checks before persistence
    let cam_500 = tl_spec.evaluate_camera_at_ms(500.0);
    let cam_900 = tl_spec.evaluate_camera_at_ms(900.0);
    let cam_1000 = tl_spec.evaluate_camera_at_ms(1_000.0);
    let cam_1100 = tl_spec.evaluate_camera_at_ms(1_100.0);
    let cam_2000 = tl_spec.evaluate_camera_at_ms(2_000.0);
    assert_eq!(cam_500.position, [0.0, 0.3, 6.2]);
    assert_eq!(cam_900.position, [0.0, 0.3, 6.2]);
    assert_eq!(cam_1000.position, [4.2, 0.4, 0.2]);
    assert_eq!(cam_1100.position, [4.2, 0.4, 0.2]);
    assert_eq!(cam_2000.position, [0.0, 6.5, 0.6]);

    app.add_model3d_timeline_clip(
        &project_id,
        "v2",
        TimelineClip {
            id: "camcut_3d_clip".to_string(),
            name: "MultiCam Hero 3D".to_string(),
            source_path: glb_path.to_string_lossy().into_owned(),
            start_ms: 0,
            duration_ms: 2_600,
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
    .expect("add multicam clip");

    let sht_path = dir.path("issue463_camcut.sht");
    app.save_project_to_path(&project_id, sht_path.to_str().expect("utf8"))
        .expect("save .sht");

    let reloaded_app = ShitateyaApp::with_in_memory_presets();
    let loaded = reloaded_app
        .open_project_from_path(sht_path.to_str().expect("utf8"), "test")
        .expect("reopen .sht");
    let reloaded_id = loaded.document.id.clone();

    let reloaded_tl = reloaded_app
        .get_timeline(&reloaded_id)
        .expect("get reloaded timeline");
    assert_eq!(
        reloaded_tl.clip_model3d("camcut_3d_clip"),
        Some(&tl_spec),
        "Model3dCameraKeyframeSpec.hold must roundtrip cleanly across .sht save/reload"
    );

    let render_prev = |ms: u32| -> RgbaImage {
        let frame = reloaded_app
            .render_timeline_frame(&reloaded_id, ms, None)
            .expect("render preview");
        image::load_from_memory_with_format(&frame.bytes, ImageFormat::Png)
            .expect("decode png")
            .to_rgba8()
    };

    let prev_500 = render_prev(500);
    let prev_900 = render_prev(900);
    let prev_1100 = render_prev(1_100);
    let prev_1800 = render_prev(1_800);
    let prev_2200 = render_prev(2_200);

    // Hold guarantees bit-exact zero camera drift within each cut segment
    assert_eq!(
        prev_500.as_raw(),
        prev_900.as_raw(),
        "Preview at t=500ms and t=900ms must be bit-identical under hold=true"
    );
    assert_eq!(
        prev_1100.as_raw(),
        prev_1800.as_raw(),
        "Preview at t=1100ms and t=1800ms must be bit-identical under second hold=true"
    );

    // Crossing t=1000ms and t=2000ms switches camera angle instantaneously
    let cut1_diff = mean_abs_rgb_diff(&prev_900, &prev_1100);
    let cut2_diff = mean_abs_rgb_diff(&prev_1800, &prev_2200);
    assert!(
        cut1_diff > 10.0,
        "Cut 1 (900ms -> 1100ms) must switch camera angle sharply (diff={cut1_diff:.2})"
    );
    assert!(
        cut2_diff > 10.0,
        "Cut 2 (1800ms -> 2200ms) must switch camera angle sharply (diff={cut2_diff:.2})"
    );

    // Export real MP4 and verify hold consistency + instantaneous cut + Preview vs MP4 parity!
    let mp4_path = dir.path("issue463_camcut_export.mp4");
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
    reloaded_app
        .export_video_with_encoding(&reloaded_id, &export_spec, &encoding)
        .expect("export multicam mp4");
    assert!(mp4_path.is_file(), "exported multicam MP4 must exist");

    let mp4_500 = extract_mp4_frame_at_sec(&mp4_path, 0.50);
    let mp4_900 = extract_mp4_frame_at_sec(&mp4_path, 0.90);
    let mp4_1100 = extract_mp4_frame_at_sec(&mp4_path, 1.10);
    let mp4_2200 = extract_mp4_frame_at_sec(&mp4_path, 2.20);

    if let Ok(dump_dir) = std::env::var("SHITATEYA_463_EVIDENCE_DIR") {
        let out_dir = PathBuf::from(dump_dir);
        let _ = fs::create_dir_all(&out_dir);
        let _ = prev_900.save(out_dir.join("camcut_prev_t900.png"));
        let _ = prev_1100.save(out_dir.join("camcut_prev_t1100.png"));
        let _ = mp4_900.save(out_dir.join("camcut_mp4_t900.png"));
        let _ = mp4_1100.save(out_dir.join("camcut_mp4_t1100.png"));
    }

    // In exported MP4, t=0.5s and t=0.9s remain static (zero drift), while t=1.1s jumps instantaneously
    let mp4_hold_psnr = compute_psnr_rgb_img(&mp4_500, &mp4_900);
    let mp4_cut1_diff = mean_abs_rgb_diff(&mp4_900, &mp4_1100);
    assert!(
        mp4_hold_psnr >= 42.0,
        "MP4 hold segment (0.5s vs 0.9s) must remain static without drift (PSNR={mp4_hold_psnr:.2} dB)"
    );
    assert!(
        mp4_cut1_diff > 10.0,
        "MP4 cut (0.9s -> 1.1s) must switch camera angle instantaneously (diff={mp4_cut1_diff:.2})"
    );

    // Preview PNG vs MP4 parity across all 3 camera cuts
    for (label, prev, mp4) in [
        ("t=500ms (Cut1 Front)", &prev_500, &mp4_500),
        ("t=1100ms (Cut2 Side)", &prev_1100, &mp4_1100),
        ("t=2200ms (Cut3 Top)", &prev_2200, &mp4_2200),
    ] {
        let psnr = compute_psnr_rgb_img(prev, mp4);
        let ssim = compute_ssim_luma(prev, mp4);
        eprintln!("[Issue #463 CamCut Parity] {label}: PSNR={psnr:.2} dB, SSIM={ssim:.4}");
        assert!(
            psnr >= 36.0,
            "{label} Preview vs MP4 PSNR must be >= 36.0 dB (got {psnr:.2} dB)"
        );
        assert!(
            ssim >= 0.98,
            "{label} Preview vs MP4 SSIM must be >= 0.98 (got {ssim:.4})"
        );
    }
}
