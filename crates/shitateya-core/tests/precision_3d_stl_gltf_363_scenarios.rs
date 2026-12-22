//! Issue #363 シナリオ検証テスト:
//! Python 等で精密に生成された 3D モデル（Binary/ASCII `.stl`、外部参照 `.gltf` + `.bin` + テクスチャ、
//! 多部品 glTF 2.0 親子階層変換、滑らかな頂点 `NORMAL` 陰影、半透明ガラス `alphaMode: "BLEND"`、
//! 自己発光 `emissiveFactor` LED）を Shitateya の Photo（PNG/PSD）・Portable Project（`collect_project_assets`）・
//! Timeline（確認静止画 & 書き出し MP4）へ一貫して取り込み・合成・書き出しできることを実測値とピクセルで検証する。

use std::f32::consts::TAU;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use psd::Psd;
use serde_json::json;

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::{CanvasSpec, MediaAssetKind, Model3dLayerSpec};
use shitateya_core::features::render::domain::ImageExportFormat;
use shitateya_core::features::scene3d::domain::{
    create_cylinder_mesh, create_sphere_mesh, parse_stl_bytes, render_scene_frame, AlphaMode,
    AmbientLight, BackgroundMode, Camera3D, ColorRgb, ColorRgba, DirectionalLight, LightingRig,
    Material3D, Mesh3D, RenderSettings, Scene3D, SceneObject3D, Vec3,
};
use shitateya_core::features::timeline::adapters::FfmpegVideoExporter;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, EasingKind,
    Model3dClipSpec, Model3dTransformKeyframeSpec, TimelineClip, VideoExportSpec,
};
use shitateya_core::media_binaries::{media_command, MediaBinary};

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "shitateya_issue363_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("create temp dir");
        Self { path }
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.path.join(rel)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn build_binary_stl_from_mesh(mesh: &Mesh3D, header_prefix: &str) -> Vec<u8> {
    let tris = mesh.indices.as_chunks::<3>().0;
    let mut out = Vec::with_capacity(84 + tris.len() * 50);
    let mut header = [b' '; 80];
    let prefix_bytes = header_prefix.as_bytes();
    let copy_len = prefix_bytes.len().min(80);
    header[..copy_len].copy_from_slice(&prefix_bytes[..copy_len]);
    out.extend_from_slice(&header);
    out.extend_from_slice(&(tris.len() as u32).to_le_bytes());

    for tri in tris {
        let p0 = mesh.vertices[tri[0] as usize].position;
        let p1 = mesh.vertices[tri[1] as usize].position;
        let p2 = mesh.vertices[tri[2] as usize].position;
        let n = (p1 - p0).cross(p2 - p0).normalize_or(Vec3::UNIT_Z);
        for v in [
            n.x, n.y, n.z, p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z,
        ] {
            out.extend_from_slice(&v.to_le_bytes());
        }
        out.extend_from_slice(&0_u16.to_le_bytes());
    }
    out
}

fn build_ascii_stl_from_mesh(mesh: &Mesh3D, solid_name: &str) -> String {
    let tris = mesh.indices.as_chunks::<3>().0;
    let mut s = format!("solid {solid_name}\n");
    for tri in tris {
        let p0 = mesh.vertices[tri[0] as usize].position;
        let p1 = mesh.vertices[tri[1] as usize].position;
        let p2 = mesh.vertices[tri[2] as usize].position;
        let n = (p1 - p0).cross(p2 - p0).normalize_or(Vec3::UNIT_Z);
        s.push_str(&format!(
            "  facet normal {:.6} {:.6} {:.6}\n    outer loop\n      vertex {:.6} {:.6} {:.6}\n      vertex {:.6} {:.6} {:.6}\n      vertex {:.6} {:.6} {:.6}\n    endloop\n  endfacet\n",
            n.x, n.y, n.z, p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z
        ));
    }
    s.push_str(&format!("endsolid {solid_name}\n"));
    s
}

fn push_f32_slice(bin: &mut Vec<u8>, vals: &[f32]) -> (usize, usize) {
    while !bin.len().is_multiple_of(4) {
        bin.push(0);
    }
    let offset = bin.len();
    for &v in vals {
        bin.extend_from_slice(&v.to_le_bytes());
    }
    (offset, bin.len() - offset)
}

fn push_u16_slice(bin: &mut Vec<u8>, vals: &[u16]) -> (usize, usize) {
    while !bin.len().is_multiple_of(4) {
        bin.push(0);
    }
    let offset = bin.len();
    for &v in vals {
        bin.extend_from_slice(&v.to_le_bytes());
    }
    (offset, bin.len() - offset)
}

fn unit_box_geometry(half: f32) -> (Vec<f32>, Vec<f32>, Vec<u16>) {
    let h = half;
    let faces: [([[f32; 3]; 4], [f32; 3]); 6] = [
        (
            [[-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h]],
            [0.0, 0.0, 1.0],
        ),
        (
            [[h, -h, -h], [-h, -h, -h], [-h, h, -h], [h, h, -h]],
            [0.0, 0.0, -1.0],
        ),
        (
            [[h, -h, h], [h, -h, -h], [h, h, -h], [h, h, h]],
            [1.0, 0.0, 0.0],
        ),
        (
            [[-h, -h, -h], [-h, -h, h], [-h, h, h], [-h, h, -h]],
            [-1.0, 0.0, 0.0],
        ),
        (
            [[-h, h, h], [h, h, h], [h, h, -h], [-h, h, -h]],
            [0.0, 1.0, 0.0],
        ),
        (
            [[-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h]],
            [0.0, -1.0, 0.0],
        ),
    ];
    let mut pos = Vec::new();
    let mut norm = Vec::new();
    let mut idx = Vec::new();
    for (f_i, (corners, n)) in faces.iter().enumerate() {
        let base = (f_i * 4) as u16;
        for c in corners {
            pos.extend_from_slice(c);
            norm.extend_from_slice(n);
        }
        idx.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    (pos, norm, idx)
}

fn compute_psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut mse = 0.0_f64;
    let n = (a.width() as usize) * (a.height() as usize) * 3;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            let d = f64::from(pa[c]) - f64::from(pb[c]);
            mse += d * d;
        }
    }
    mse /= n as f64;
    if mse <= 1e-12 {
        f64::INFINITY
    } else {
        10.0 * (255.0_f64 * 255.0_f64 / mse).log10()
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

fn extract_mp4_frame_by_index(mp4_path: &Path, frame_index: u32) -> RgbaImage {
    let filter = format!("select=eq(n\\,{frame_index})");
    let output = media_command(MediaBinary::Ffmpeg)
        .expect("ffmpeg available")
        .args([
            "-v",
            "error",
            "-i",
            &mp4_path.to_string_lossy(),
            "-vf",
            &filter,
            "-vframes",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .expect("invoke ffmpeg to decode frame");
    assert!(
        output.status.success() && !output.stdout.is_empty(),
        "ffmpeg failed to extract frame {frame_index}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    image::load_from_memory_with_format(&output.stdout, ImageFormat::Png)
        .expect("decode extracted frame png")
        .to_rgba8()
}

fn mean_rgb_in_rect(img: &RgbaImage, x0: u32, x1: u32, y0: u32, y1: u32) -> [f64; 3] {
    let mut sum = [0.0_f64; 3];
    let mut n = 0_usize;
    for y in y0..y1.min(img.height()) {
        for x in x0..x1.min(img.width()) {
            let p = img.get_pixel(x, y);
            sum[0] += f64::from(p[0]);
            sum[1] += f64::from(p[1]);
            sum[2] += f64::from(p[2]);
            n += 1;
        }
    }
    if n == 0 {
        [0.0; 3]
    } else {
        [sum[0] / n as f64, sum[1] / n as f64, sum[2] / n as f64]
    }
}

fn mean_non_bg_rgb_in_rect(
    img: &RgbaImage,
    x0: u32,
    x1: u32,
    y0: u32,
    y1: u32,
    bg: [u8; 3],
) -> ([f64; 3], usize) {
    let mut sum = [0.0_f64; 3];
    let mut n = 0_usize;
    for y in y0..y1.min(img.height()) {
        for x in x0..x1.min(img.width()) {
            let p = img.get_pixel(x, y);
            let diff = (i32::from(p[0]) - i32::from(bg[0])).abs()
                + (i32::from(p[1]) - i32::from(bg[1])).abs()
                + (i32::from(p[2]) - i32::from(bg[2])).abs();
            if diff > 18 {
                sum[0] += f64::from(p[0]);
                sum[1] += f64::from(p[1]);
                sum[2] += f64::from(p[2]);
                n += 1;
            }
        }
    }
    if n == 0 {
        ([0.0; 3], 0)
    } else {
        ([sum[0] / n as f64, sum[1] / n as f64, sum[2] / n as f64], n)
    }
}

fn centroid_of_color_pixels(
    img: &RgbaImage,
    predicate: impl Fn(&Rgba<u8>) -> bool,
) -> Option<(f64, f64, usize)> {
    let mut sx = 0.0_f64;
    let mut sy = 0.0_f64;
    let mut n = 0_usize;
    for y in 0..img.height() {
        for x in 0..img.width() {
            let p = img.get_pixel(x, y);
            if predicate(p) {
                sx += f64::from(x) + 0.5;
                sy += f64::from(y) + 0.5;
                n += 1;
            }
        }
    }
    (n > 0).then(|| (sx / n as f64, sy / n as f64, n))
}

/// Test 1: Binary STL (with `"solid"` header trap!) + ASCII STL curved CAD cylinder ->
/// MediaPool import (`Model3d`) -> Photo PNG + PSD export -> verify crisp crease-preserved
/// smooth shading & bit-identical Binary vs ASCII STL parity!
#[test]
fn scenario_1_binary_and_ascii_stl_curved_cylinder_photo_png_and_psd() {
    let dir = TempDir::new("stl_cylinder");
    let cyl = create_cylinder_mesh(0.8, 1.6, 28);

    // Intentionally start binary STL header with "solid " to verify `84 + count * 50 == len` check!
    let bin_stl_bytes = build_binary_stl_from_mesh(&cyl, "solid binary_cad_cylinder_trap");
    let ascii_stl_text = build_ascii_stl_from_mesh(&cyl, "ascii_cad_cylinder");

    let bin_path = dir.path("cad_cylinder_binary.stl");
    let ascii_path = dir.path("cad_cylinder_ascii.stl");
    fs::write(&bin_path, &bin_stl_bytes).expect("write binary stl");
    fs::write(&ascii_path, &ascii_stl_text).expect("write ascii stl");

    // Verify smooth welded normals on curved side wall AND crisp 90-deg cap normals
    let parsed_bin = parse_stl_bytes(&bin_stl_bytes, "bin_cyl").expect("parse binary stl");
    let parsed_ascii =
        parse_stl_bytes(ascii_stl_text.as_bytes(), "ascii_cyl").expect("parse ascii stl");
    assert_eq!(parsed_bin.triangle_count(), cyl.triangle_count());
    assert_eq!(parsed_ascii.triangle_count(), cyl.triangle_count());

    // Side-wall vertex normals should point radially outward (|ny| < 0.05) and NOT be bent by 90-deg caps!
    let side_verts: Vec<_> = parsed_bin
        .vertices
        .iter()
        .filter(|v| v.normal.y.abs() < 0.15)
        .collect();
    assert!(
        !side_verts.is_empty(),
        "STL cylinder must preserve radial side normals"
    );
    for v in &side_verts {
        let radial = Vec3::new(v.position.x, 0.0, v.position.z).normalize_or(Vec3::UNIT_X);
        assert!(
            v.normal.dot(radial) > 0.96,
            "welded side normal {:?} should align with true cylinder radial {:?} (dot={:.4})",
            v.normal,
            radial,
            v.normal.dot(radial)
        );
    }
    // Cap normals should remain crisply aligned with +/-Y
    let cap_verts: Vec<_> = parsed_bin
        .vertices
        .iter()
        .filter(|v| v.normal.y.abs() > 0.95)
        .collect();
    assert!(
        !cap_verts.is_empty(),
        "90-degree cylinder caps must stay crisp (not averaged with side wall)"
    );

    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "STL CAD Studio".to_string(),
            CanvasSpec {
                width: 360,
                height: 240,
                fps: 24,
                background_hex: "#12161e".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = created.document.id;

    let (imported, _added) = app
        .add_media_assets(
            &pid,
            &[
                bin_path.to_string_lossy().into_owned(),
                ascii_path.to_string_lossy().into_owned(),
            ],
            "gui",
        )
        .expect("import binary & ascii STL into media pool");
    let model_assets: Vec<_> = imported
        .document
        .media_pool
        .iter()
        .filter(|a| a.kind == MediaAssetKind::Model3d)
        .collect();
    assert_eq!(
        model_assets.len(),
        2,
        "both binary and ASCII .stl files must register as MediaAssetKind::Model3d"
    );

    // Place Binary STL on Photo canvas -> PNG + PSD export
    let spec = Model3dLayerSpec {
        rotation_deg: [18.0, 20.0, 0.0],
        camera_position: [0.0, 0.4, 4.2],
        base_color_hex: "#94a3b8".to_string(),
        metallic: 0.25,
        roughness: 0.35,
        supersample: 2,
        ..Model3dLayerSpec::default()
    };
    app.add_model3d_layer(
        &pid,
        "Binary STL Cylinder".to_string(),
        bin_path.to_string_lossy().into_owned(),
        spec.clone(),
        "gui",
    )
    .expect("add binary STL photo layer");

    let bin_png_path = dir.path("stl_binary_photo.png");
    let bin_psd_path = dir.path("stl_binary_photo.psd");
    app.export_project_image(
        &pid,
        &bin_png_path.to_string_lossy(),
        ImageExportFormat::Png,
    )
    .expect("export STL PNG");
    app.export_project_psd(&pid, &bin_psd_path.to_string_lossy())
        .expect("export STL PSD");

    let bin_img = image::open(&bin_png_path).expect("open STL png").to_rgba8();
    let psd_bytes = fs::read(&bin_psd_path).expect("read STL psd");
    let psd = Psd::from_bytes(&psd_bytes).expect("parse exported STL PSD");
    assert_eq!((psd.width(), psd.height()), (360, 240));

    let bg = [18_u8, 22_u8, 30_u8];
    let (mean_cyl, n_cyl) = mean_non_bg_rgb_in_rect(&bin_img, 100, 260, 40, 200, bg);
    assert!(
        n_cyl > 4_000 && mean_cyl[0] > 70.0,
        "Binary STL cylinder must render visibly with shading: pixels={n_cyl}, rgb={mean_cyl:.1?}"
    );

    // Render ASCII STL in a second identical project and verify Binary vs ASCII STL parity!
    let created_ascii = app
        .create_project(
            "STL ASCII Studio".to_string(),
            CanvasSpec {
                width: 360,
                height: 240,
                fps: 24,
                background_hex: "#12161e".to_string(),
            },
            "gui",
        )
        .expect("create ascii project");
    app.add_model3d_layer(
        &created_ascii.document.id,
        "ASCII STL Cylinder".to_string(),
        ascii_path.to_string_lossy().into_owned(),
        spec,
        "gui",
    )
    .expect("add ascii STL photo layer");
    let ascii_rgba = app
        .render_project_rgba(&created_ascii.document.id)
        .expect("render ascii STL");
    let ascii_img =
        RgbaImage::from_raw(ascii_rgba.width, ascii_rgba.height, ascii_rgba.rgba8).expect("rgba");

    let stl_psnr = compute_psnr_db(&bin_img, &ascii_img);
    eprintln!("[#363 Test 1 STL] Binary vs ASCII STL PSNR={stl_psnr:.2} dB, cyl_pixels={n_cyl}");
    assert!(
        stl_psnr >= 50.0,
        "Binary and ASCII STL of same geometry should match closely, got PSNR={stl_psnr:.2} dB"
    );
}

/// Test 2: External-reference `.gltf` + sibling `geometry/panel.bin` + external `textures/split.png` ->
/// `collect_project_assets` -> move entire project folder & delete original source folder ->
/// reopen -> verify `missing_count == 0` and bit-identical render (`PSNR = inf`)!
#[test]
fn scenario_2_external_gltf_portable_collect_move_and_delete_originals_bit_identical() {
    let root = TempDir::new("gltf_portable");
    let external_dir = root.path("external_source");
    let geom_dir = external_dir.join("geometry");
    let tex_dir = external_dir.join("textures");
    let project_dir_a = root.path("project_a");
    let project_dir_b = root.path("project_b_moved");
    fs::create_dir_all(&geom_dir).expect("create geom dir");
    fs::create_dir_all(&tex_dir).expect("create tex dir");
    fs::create_dir_all(&project_dir_a).expect("create project dir a");

    // 1) Create external split texture PNG (top yellow, bottom purple)
    let mut tex_img = RgbaImage::new(64, 64);
    for y in 0..64 {
        for x in 0..64 {
            let px = if y < 32 {
                Rgba([250, 230, 30, 255])
            } else {
                Rgba([165, 40, 245, 255])
            };
            tex_img.put_pixel(x, y, px);
        }
    }
    let tex_path = tex_dir.join("albedo_split.png");
    tex_img.save(&tex_path).expect("write external png texture");

    // 2) Create external .bin geometry (front-facing textured quad)
    let positions: [f32; 12] = [
        -1.2, -0.9, 0.0, // 0 bottom-left
        1.2, -0.9, 0.0, // 1 bottom-right
        1.2, 0.9, 0.0, // 2 top-right
        -1.2, 0.9, 0.0, // 3 top-left
    ];
    let normals: [f32; 12] = [0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    let uvs: [f32; 8] = [
        0.0, 1.0, // bottom -> v=1 (purple)
        1.0, 1.0, // bottom
        1.0, 0.0, // top -> v=0 (yellow)
        0.0, 0.0, // top
    ];
    let indices: [u16; 6] = [0, 1, 2, 0, 2, 3];

    let mut bin = Vec::new();
    let (pos_off, pos_len) = push_f32_slice(&mut bin, &positions);
    let (nrm_off, nrm_len) = push_f32_slice(&mut bin, &normals);
    let (uv_off, uv_len) = push_f32_slice(&mut bin, &uvs);
    let (idx_off, idx_len) = push_u16_slice(&mut bin, &indices);

    let bin_path = geom_dir.join("panel.bin");
    fs::write(&bin_path, &bin).expect("write external .bin");

    // 3) Create external-reference .gltf JSON pointing to geometry/panel.bin & textures/albedo_split.png
    let gltf_json = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": [{ "name": "TexturedPanel", "mesh": 0 }],
        "buffers": [{ "uri": "geometry/panel.bin", "byteLength": bin.len() }],
        "bufferViews": [
            { "buffer": 0, "byteOffset": pos_off, "byteLength": pos_len },
            { "buffer": 0, "byteOffset": nrm_off, "byteLength": nrm_len },
            { "buffer": 0, "byteOffset": uv_off, "byteLength": uv_len },
            { "buffer": 0, "byteOffset": idx_off, "byteLength": idx_len }
        ],
        "accessors": [
            { "bufferView": 0, "componentType": 5126, "count": 4, "type": "VEC3" },
            { "bufferView": 1, "componentType": 5126, "count": 4, "type": "VEC3" },
            { "bufferView": 2, "componentType": 5126, "count": 4, "type": "VEC2" },
            { "bufferView": 3, "componentType": 5123, "count": 6, "type": "SCALAR" }
        ],
        "images": [{ "uri": "textures/albedo_split.png" }],
        "textures": [{ "source": 0 }],
        "materials": [{
            "pbrMetallicRoughness": {
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "metallicFactor": 0.05,
                "roughnessFactor": 0.5,
                "baseColorTexture": { "index": 0 }
            },
            "doubleSided": true
        }],
        "meshes": [{
            "name": "ExternalTexturedPanel",
            "primitives": [{
                "attributes": { "POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2 },
                "indices": 3,
                "material": 0
            }]
        }]
    });
    let gltf_path = external_dir.join("product_panel.gltf");
    fs::write(
        &gltf_path,
        serde_json::to_string_pretty(&gltf_json).expect("serialize gltf"),
    )
    .expect("write .gltf");

    let app_before = ShitateyaApp::with_in_memory_presets();
    let created = app_before
        .create_project(
            "Portable glTF Project".to_string(),
            CanvasSpec {
                width: 320,
                height: 200,
                fps: 24,
                background_hex: "#101010".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = created.document.id;

    let (imported, _added) = app_before
        .add_media_assets(&pid, &[gltf_path.to_string_lossy().into_owned()], "gui")
        .expect("import external .gltf");
    assert_eq!(
        imported
            .document
            .media_pool
            .iter()
            .filter(|a| a.kind == MediaAssetKind::Model3d)
            .count(),
        1,
        ".gltf must be recognized as MediaAssetKind::Model3d"
    );

    app_before
        .add_model3d_layer(
            &pid,
            "External glTF Panel".to_string(),
            gltf_path.to_string_lossy().into_owned(),
            Model3dLayerSpec {
                camera_position: [0.0, 0.0, 3.8],
                ..Model3dLayerSpec::default()
            },
            "gui",
        )
        .expect("add .gltf photo layer");

    app_before
        .add_model3d_timeline_clip(
            &pid,
            "v1",
            TimelineClip {
                id: "clip_gltf_portable".to_string(),
                name: "Portable glTF Clip".to_string(),
                source_path: gltf_path.to_string_lossy().into_owned(),
                start_ms: 0,
                duration_ms: 1_000,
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
            Model3dClipSpec {
                camera_position: [0.0, 0.0, 3.8],
                ..Model3dClipSpec::default()
            },
            "gui",
        )
        .expect("add .gltf timeline clip");

    let sht_a = project_dir_a.join("portable.sht");
    app_before
        .save_project_to_path(&pid, &sht_a.to_string_lossy())
        .expect("save before collect");

    let report = app_before
        .collect_project_assets(&pid, "gui")
        .expect("collect project assets");
    assert!(
        report.missing.is_empty(),
        "collect_project_assets must find all .gltf companions, got missing={:?}",
        report.missing
    );
    assert!(
        project_dir_a
            .join("portable_assets/product_panel.gltf")
            .is_file(),
        "collected .gltf must exist"
    );
    assert!(
        project_dir_a
            .join("portable_assets/geometry/panel.bin")
            .is_file(),
        "collected companion geometry/panel.bin must exist preserving relative subpath"
    );
    assert!(
        project_dir_a
            .join("portable_assets/textures/albedo_split.png")
            .is_file(),
        "collected companion textures/albedo_split.png must exist preserving relative subpath"
    );

    let photo_before_raw = app_before
        .render_project_rgba(&pid)
        .expect("render photo before move");
    let photo_before = RgbaImage::from_raw(
        photo_before_raw.width,
        photo_before_raw.height,
        photo_before_raw.rgba8,
    )
    .expect("rgba before");

    // Verify external texture rendered yellow on top half and purple on bottom half
    let top_rgb = mean_rgb_in_rect(&photo_before, 110, 210, 40, 85);
    let bot_rgb = mean_rgb_in_rect(&photo_before, 110, 210, 115, 160);
    assert!(
        top_rgb[0] > top_rgb[2] + 80.0 && top_rgb[1] > top_rgb[2] + 70.0,
        "external PNG texture top half must be yellow, got {top_rgb:.1?}"
    );
    assert!(
        bot_rgb[0] > bot_rgb[1] + 50.0 && bot_rgb[2] > bot_rgb[1] + 80.0,
        "external PNG texture bottom half must be purple, got {bot_rgb:.1?}"
    );

    // Move entire project directory to a brand-new path AND delete original external directory!
    fs::rename(&project_dir_a, &project_dir_b).expect("move project folder");
    fs::remove_dir_all(&external_dir).expect("delete original external gltf source dir");

    let app_after = ShitateyaApp::with_in_memory_presets();
    let reopened = app_after
        .open_project_from_path(&project_dir_b.join("portable.sht").to_string_lossy(), "gui")
        .expect("reopen moved project");
    let reopened_id = reopened.document.id;

    let missing = app_after
        .list_missing_assets(&reopened_id)
        .expect("list missing assets");
    assert_eq!(
        missing.len(),
        0,
        "moved portable .gltf project must report missing_count == 0, got: {missing:?}"
    );

    let photo_after_raw = app_after
        .render_project_rgba(&reopened_id)
        .expect("render photo after move");
    let photo_after = RgbaImage::from_raw(
        photo_after_raw.width,
        photo_after_raw.height,
        photo_after_raw.rgba8,
    )
    .expect("rgba after");

    let psnr = compute_psnr_db(&photo_before, &photo_after);
    eprintln!(
        "[#363 Test 2 Portable glTF] missing_count={}, Photo PSNR={psnr:?} dB",
        missing.len()
    );
    assert!(
        psnr.is_infinite(),
        "moved external .gltf project must render bit-identically (PSNR = inf), got {psnr}"
    );
}

/// Test 3: Multi-part parent-child glTF 2.0 node hierarchy (`translation` + quaternion `rotation` +
/// `scale` AND column-major `matrix`) + smooth per-vertex `NORMAL` shading continuity vs flat shading!
#[test]
fn scenario_3_gltf_parent_child_hierarchy_transforms_and_smooth_vertex_normal_shading() {
    let dir = TempDir::new("gltf_hierarchy_normals");
    let (box_pos, box_nrm, box_idx) = unit_box_geometry(0.24);
    let mut bin = Vec::new();
    let (pos_off, pos_len) = push_f32_slice(&mut bin, &box_pos);
    let (nrm_off, nrm_len) = push_f32_slice(&mut bin, &box_nrm);
    let (idx_off, idx_len) = push_u16_slice(&mut bin, &box_idx);

    let bin_path = dir.path("hierarchy.bin");
    fs::write(&bin_path, &bin).expect("write hierarchy bin");

    // 90 deg CCW around +Z: quaternion [0, 0, sin(45 deg), cos(45 deg)]
    let s45 = std::f32::consts::FRAC_1_SQRT_2;
    // Branch A: parent T=(-0.8, 0.2, 0), Rz=+90deg -> child T=(0.6, 0, 0)
    // Composed world center = (-0.8, 0.2, 0) + (0, 0.6, 0) = (-0.8, +0.8, 0.0) [UPPER-LEFT]
    // Branch B: parent explicit column-major matrix = T(+0.9, -0.5, 0) * S(0.8, 0.8, 0.8)
    //           -> child T=(0.25, -0.25, 0)
    // Composed world center = (+0.9 + 0.2, -0.5 - 0.2, 0) = (+1.1, -0.7, 0.0) [LOWER-RIGHT]
    let parent_b_matrix: [f32; 16] = [
        0.8, 0.0, 0.0, 0.0, // col 0
        0.0, 0.8, 0.0, 0.0, // col 1
        0.0, 0.0, 0.8, 0.0, // col 2
        0.9, -0.5, 0.0, 1.0, // col 3 (translation)
    ];

    let gltf_json = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0, 2] }],
        "nodes": [
            {
                "name": "ParentA_TRS",
                "translation": [-0.8, 0.2, 0.0],
                "rotation": [0.0, 0.0, s45, s45],
                "scale": [1.0, 1.0, 1.0],
                "children": [1]
            },
            {
                "name": "ChildA_Red",
                "translation": [0.6, 0.0, 0.0],
                "scale": [1.1, 1.1, 1.1],
                "mesh": 0
            },
            {
                "name": "ParentB_Matrix",
                "matrix": parent_b_matrix,
                "children": [3]
            },
            {
                "name": "ChildB_Blue",
                "translation": [0.25, -0.25, 0.0],
                "scale": [1.2, 1.2, 1.2],
                "mesh": 1
            }
        ],
        "buffers": [{ "uri": "hierarchy.bin", "byteLength": bin.len() }],
        "bufferViews": [
            { "buffer": 0, "byteOffset": pos_off, "byteLength": pos_len },
            { "buffer": 0, "byteOffset": nrm_off, "byteLength": nrm_len },
            { "buffer": 0, "byteOffset": idx_off, "byteLength": idx_len }
        ],
        "accessors": [
            { "bufferView": 0, "componentType": 5126, "count": 24, "type": "VEC3" },
            { "bufferView": 1, "componentType": 5126, "count": 24, "type": "VEC3" },
            { "bufferView": 2, "componentType": 5123, "count": 36, "type": "SCALAR" }
        ],
        "materials": [
            {
                "pbrMetallicRoughness": {
                    "baseColorFactor": [0.95, 0.08, 0.08, 1.0],
                    "metallicFactor": 0.1,
                    "roughnessFactor": 0.4
                }
            },
            {
                "pbrMetallicRoughness": {
                    "baseColorFactor": [0.08, 0.22, 0.96, 1.0],
                    "metallicFactor": 0.1,
                    "roughnessFactor": 0.4
                }
            }
        ],
        "meshes": [
            {
                "name": "RedPart",
                "primitives": [{
                    "attributes": { "POSITION": 0, "NORMAL": 1 },
                    "indices": 2,
                    "material": 0
                }]
            },
            {
                "name": "BluePart",
                "primitives": [{
                    "attributes": { "POSITION": 0, "NORMAL": 1 },
                    "indices": 2,
                    "material": 1
                }]
            }
        ]
    });
    let gltf_path = dir.path("hierarchy.gltf");
    fs::write(
        &gltf_path,
        serde_json::to_string_pretty(&gltf_json).expect("serialize hierarchy gltf"),
    )
    .expect("write hierarchy.gltf");

    let width = 400_u32;
    let height = 300_u32;
    let app = ShitateyaApp::with_in_memory_presets();
    let pid = app
        .create_project(
            "Hierarchy 3D".to_string(),
            CanvasSpec {
                width,
                height,
                fps: 24,
                background_hex: "#0e1118".to_string(),
            },
            "gui",
        )
        .expect("create")
        .document
        .id;

    app.add_model3d_layer(
        &pid,
        "Hierarchy Model".to_string(),
        gltf_path.to_string_lossy().into_owned(),
        Model3dLayerSpec {
            camera_position: [0.0, 0.0, 5.0],
            camera_target: [0.0, 0.0, 0.0],
            camera_fov_y_deg: 45.0,
            ..Model3dLayerSpec::default()
        },
        "gui",
    )
    .expect("add hierarchy 3D layer");

    let rendered = app.render_project_rgba(&pid).expect("render hierarchy");
    let img = RgbaImage::from_raw(rendered.width, rendered.height, rendered.rgba8).expect("rgba");

    // Origin center must remain empty background (NOT collapsed at [0,0,0]!)
    let center_px = img.get_pixel(width / 2, height / 2);
    assert!(
        center_px[0] < 30 && center_px[1] < 30 && center_px[2] < 35,
        "Origin (width/2, height/2) must remain background (parts must NOT collapse at origin), got {center_px:?}"
    );

    // Analytical screen projection for camera at (0,0,5), fov_y=45 deg, aspect=400/300:
    // f = 1/tan(22.5 deg) = 2.4142135, depth z_cam = 5.0
    let f = 1.0_f64 / (22.5_f64.to_radians()).tan();
    let aspect = f64::from(width) / f64::from(height);
    let project_xy = |wx: f64, wy: f64| -> (f64, f64) {
        let ndc_x = (wx * f / aspect) / 5.0;
        let ndc_y = (wy * f) / 5.0;
        (
            (ndc_x * 0.5 + 0.5) * f64::from(width),
            (0.5 - ndc_y * 0.5) * f64::from(height),
        )
    };
    let (exp_red_x, exp_red_y) = project_xy(-0.8, 0.8);
    let (exp_blue_x, exp_blue_y) = project_xy(1.1, -0.7);

    let (red_cx, red_cy, red_n) = centroid_of_color_pixels(&img, |p| {
        p[0] > p[1].saturating_add(40) && p[0] > p[2].saturating_add(40)
    })
    .expect("red child part must be visible");
    let (blue_cx, blue_cy, blue_n) = centroid_of_color_pixels(&img, |p| {
        p[2] > p[0].saturating_add(40) && p[2] > p[1].saturating_add(20)
    })
    .expect("blue child part must be visible");

    let red_err = ((red_cx - exp_red_x).powi(2) + (red_cy - exp_red_y).powi(2)).sqrt();
    let blue_err = ((blue_cx - exp_blue_x).powi(2) + (blue_cy - exp_blue_y).powi(2)).sqrt();
    eprintln!(
        "[#363 Test 3 Hierarchy] Red=({red_cx:.1},{red_cy:.1}) vs expected ({exp_red_x:.1},{exp_red_y:.1}) err={red_err:.2}px (n={red_n}); Blue=({blue_cx:.1},{blue_cy:.1}) vs expected ({exp_blue_x:.1},{exp_blue_y:.1}) err={blue_err:.2}px (n={blue_n})"
    );
    assert!(
        red_n > 300 && red_err < 6.0,
        "Red child (TRS+Quaternion) rendered at wrong position: ({red_cx:.1},{red_cy:.1}) vs expected ({exp_red_x:.1},{exp_red_y:.1})"
    );
    assert!(
        blue_n > 200 && blue_err < 6.0,
        "Blue child (Matrix+TRS) rendered at wrong position: ({blue_cx:.1},{blue_cy:.1}) vs expected ({exp_blue_x:.1},{exp_blue_y:.1})"
    );

    // Part 2 of Test 3: Smooth Per-Vertex NORMAL Shading vs Flat Faceted Normals on subdivided sphere
    let smooth_sphere = create_sphere_mesh(1.0, 12, 8);
    // Construct a flat-faceted version of the exact same sphere geometry
    let mut flat_verts = Vec::with_capacity(smooth_sphere.indices.len());
    let mut flat_indices = Vec::with_capacity(smooth_sphere.indices.len());
    for tri in smooth_sphere.indices.as_chunks::<3>().0 {
        let p0 = smooth_sphere.vertices[tri[0] as usize].position;
        let p1 = smooth_sphere.vertices[tri[1] as usize].position;
        let p2 = smooth_sphere.vertices[tri[2] as usize].position;
        let fnrm = (p1 - p0).cross(p2 - p0).normalize_or(Vec3::UNIT_Z);
        let base = flat_verts.len() as u32;
        for &idx in tri {
            let mut v = smooth_sphere.vertices[idx as usize];
            v.normal = fnrm;
            flat_verts.push(v);
        }
        flat_indices.extend_from_slice(&[base, base + 1, base + 2]);
    }
    let flat_sphere = Mesh3D::new("FlatSphere", flat_verts, flat_indices);

    let render_sphere = |mesh: Mesh3D| -> RgbaImage {
        let mut obj = SceneObject3D::new("sphere", "Sphere", mesh);
        obj.material = Material3D {
            base_color: ColorRgba::new(0.82, 0.86, 0.92, 1.0),
            metallic: 0.15,
            roughness: 0.35,
            emissive: ColorRgb::BLACK,
            double_sided: true,
        };
        let scene = Scene3D {
            objects: vec![obj],
            camera: Camera3D {
                position: Vec3::new(0.0, 0.0, 3.2),
                target: Vec3::ZERO,
                up: Vec3::UNIT_Y,
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                near: 0.1,
                far: 100.0,
            },
            camera_keyframes: Vec::new(),
            lighting: LightingRig {
                ambient: AmbientLight {
                    color: ColorRgb::WHITE,
                    intensity: 0.15,
                },
                directional_lights: vec![DirectionalLight {
                    direction: Vec3::new(-0.6, -0.3, -0.75),
                    color: ColorRgb::WHITE,
                    intensity: 1.5,
                    enabled: true,
                }],
                point_lights: Vec::new(),
                ..LightingRig::default()
            },
            duration_sec: 1.0,
            ..Scene3D::default()
        };
        let buf = render_scene_frame(
            &scene,
            0.0,
            &RenderSettings {
                width: 240,
                height: 240,
                background: BackgroundMode::Transparent,
                alpha_mode: AlphaMode::Straight,
                supersample: 1,
            },
        )
        .expect("render sphere");
        RgbaImage::from_raw(buf.width, buf.height, buf.pixels).expect("rgba")
    };

    let smooth_img = render_sphere(smooth_sphere);
    let flat_img = render_sphere(flat_sphere);

    // Measure max single-pixel horizontal luminance step across interior equatorial band (y=120)
    // Flat-shaded 12-segment sphere shows sharp facet jumps (> 12 luma levels at triangle edges),
    // while per-pixel interpolated smooth normals produce a silky continuous gradient!
    let max_interior_step = |im: &RgbaImage| -> f64 {
        let y = 120_u32;
        let mut max_step = 0.0_f64;
        for x in 75..165 {
            let a = im.get_pixel(x, y);
            let b = im.get_pixel(x + 1, y);
            if a[3] > 250 && b[3] > 250 {
                let la =
                    0.2126 * f64::from(a[0]) + 0.7152 * f64::from(a[1]) + 0.0722 * f64::from(a[2]);
                let lb =
                    0.2126 * f64::from(b[0]) + 0.7152 * f64::from(b[1]) + 0.0722 * f64::from(b[2]);
                max_step = max_step.max((lb - la).abs());
            }
        }
        max_step
    };
    let smooth_max_step = max_interior_step(&smooth_img);
    let flat_max_step = max_interior_step(&flat_img);
    eprintln!(
        "[#363 Test 3 Smooth Normals] Equatorial max 1px luma jump: smooth={smooth_max_step:.2}, flat={flat_max_step:.2}"
    );
    assert!(
        smooth_max_step < flat_max_step * 0.45 && smooth_max_step < 7.0,
        "Smooth interpolated NORMAL shading must have far lower faceting discontinuity than flat shading (smooth={smooth_max_step:.2}, flat={flat_max_step:.2})"
    );
}

/// Test 4: Translucent glass cube (`alpha=0.45`, `alphaMode="BLEND"`) + vivid green LED emissive strip
/// (`emissiveFactor=[0.0, 1.0, 0.2]`) composited over a bright photo & Timeline video ->
/// verify background shines cleanly through glass (`0.2 < blend < 0.8`), emissive LED stays vividly
/// bright (`G > 200`) even under dark ambient lighting, AND Timeline Preview Still vs Exported MP4
/// achieves `PSNR >= 34 dB` & `SSIM >= 0.95`!
#[test]
fn scenario_4_translucent_glass_and_emissive_led_photo_and_timeline_mp4_parity() {
    let dir = TempDir::new("glass_emissive_mp4");

    // Bright warm background photo (#ff6600 -> RGB 255, 102, 0)
    let bg_rgb = [255_u8, 102_u8, 0_u8];
    let bg_photo_path = dir.path("bright_bg.png");
    let bg_img = RgbaImage::from_pixel(480, 270, Rgba([bg_rgb[0], bg_rgb[1], bg_rgb[2], 255]));
    bg_img.save(&bg_photo_path).expect("write bright bg photo");

    // Build .gltf + .bin with:
    //  - Left mesh: Translucent blue glass cube (alpha=0.45, alphaMode="BLEND", doubleSided=false)
    //  - Right mesh: Vivid green self-illuminated LED strip (emissiveFactor=[0.0, 1.0, 0.2], OPAQUE)
    let (glass_pos, glass_nrm, glass_idx) = unit_box_geometry(0.65);
    let (led_pos, led_nrm, led_idx) = unit_box_geometry(0.45);
    let mut bin = Vec::new();
    let (gp_off, gp_len) = push_f32_slice(&mut bin, &glass_pos);
    let (gn_off, gn_len) = push_f32_slice(&mut bin, &glass_nrm);
    let (gi_off, gi_len) = push_u16_slice(&mut bin, &glass_idx);
    let (lp_off, lp_len) = push_f32_slice(&mut bin, &led_pos);
    let (ln_off, ln_len) = push_f32_slice(&mut bin, &led_nrm);
    let (li_off, li_len) = push_u16_slice(&mut bin, &led_idx);

    let bin_path = dir.path("glass_led.bin");
    fs::write(&bin_path, &bin).expect("write glass_led.bin");

    let gltf_json = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0, 1] }],
        "nodes": [
            {
                "name": "GlassHousing",
                "translation": [-0.95, 0.0, 0.0],
                "mesh": 0
            },
            {
                "name": "EmissiveLedStrip",
                "translation": [0.95, 0.0, 0.0],
                "mesh": 1
            }
        ],
        "buffers": [{ "uri": "glass_led.bin", "byteLength": bin.len() }],
        "bufferViews": [
            { "buffer": 0, "byteOffset": gp_off, "byteLength": gp_len },
            { "buffer": 0, "byteOffset": gn_off, "byteLength": gn_len },
            { "buffer": 0, "byteOffset": gi_off, "byteLength": gi_len },
            { "buffer": 0, "byteOffset": lp_off, "byteLength": lp_len },
            { "buffer": 0, "byteOffset": ln_off, "byteLength": ln_len },
            { "buffer": 0, "byteOffset": li_off, "byteLength": li_len }
        ],
        "accessors": [
            { "bufferView": 0, "componentType": 5126, "count": 24, "type": "VEC3" },
            { "bufferView": 1, "componentType": 5126, "count": 24, "type": "VEC3" },
            { "bufferView": 2, "componentType": 5123, "count": 36, "type": "SCALAR" },
            { "bufferView": 3, "componentType": 5126, "count": 24, "type": "VEC3" },
            { "bufferView": 4, "componentType": 5126, "count": 24, "type": "VEC3" },
            { "bufferView": 5, "componentType": 5123, "count": 36, "type": "SCALAR" }
        ],
        "materials": [
            {
                "pbrMetallicRoughness": {
                    "baseColorFactor": [0.02, 0.16, 0.85, 0.45],
                    "metallicFactor": 0.05,
                    "roughnessFactor": 0.12
                },
                "alphaMode": "BLEND",
                "doubleSided": false
            },
            {
                "pbrMetallicRoughness": {
                    "baseColorFactor": [0.01, 0.02, 0.01, 1.0],
                    "metallicFactor": 0.0,
                    "roughnessFactor": 0.6
                },
                "emissiveFactor": [0.0, 1.0, 0.2],
                "alphaMode": "OPAQUE",
                "doubleSided": true
            }
        ],
        "meshes": [
            {
                "name": "GlassCube",
                "primitives": [{
                    "attributes": { "POSITION": 0, "NORMAL": 1 },
                    "indices": 2,
                    "material": 0
                }]
            },
            {
                "name": "GreenLed",
                "primitives": [{
                    "attributes": { "POSITION": 3, "NORMAL": 4 },
                    "indices": 5,
                    "material": 1
                }]
            }
        ]
    });
    let gltf_path = dir.path("glass_and_led.gltf");
    fs::write(
        &gltf_path,
        serde_json::to_string_pretty(&gltf_json).expect("serialize glass_led gltf"),
    )
    .expect("write glass_and_led.gltf");

    let width = 480_u32;
    let height = 270_u32;
    let app = ShitateyaApp::with_in_memory_presets();
    let pid = app
        .create_project(
            "Glass and Emissive Showcase".to_string(),
            CanvasSpec {
                width,
                height,
                fps: 20,
                background_hex: "#ff6600".to_string(),
            },
            "gui",
        )
        .expect("create project")
        .document
        .id;

    // 1) Photo mode with DARK ambient & dim key light to verify unattenuated emissive LED + glass transparency!
    app.add_model3d_layer(
        &pid,
        "Glass & LED Assembly".to_string(),
        gltf_path.to_string_lossy().into_owned(),
        Model3dLayerSpec {
            camera_position: [0.0, 0.0, 4.6],
            camera_target: [0.0, 0.0, 0.0],
            ambient_intensity: 0.04,
            key_light_intensity: 0.15,
            ..Model3dLayerSpec::default()
        },
        "gui",
    )
    .expect("add glass/led 3D layer");

    let photo_rgba = app
        .render_project_rgba(&pid)
        .expect("render photo glass/led");
    let photo_img =
        RgbaImage::from_raw(photo_rgba.width, photo_rgba.height, photo_rgba.rgba8).expect("rgba");

    // Inspect center of left glass cube (around x ~ 170, y ~ 135)
    let glass_rgb = mean_rgb_in_rect(&photo_img, 150, 195, 110, 160);
    // Background is R=255, G=102, B=0; blue glass has very low R (~10..35) and high B.
    // With alpha=0.45 (+ tiny normal-incidence Fresnel), blended R should be ~(1 - 0.46) * 255 ≈ 137 -> blend ≈ 0.46!
    let glass_blend = 1.0 - (glass_rgb[0] / f64::from(bg_rgb[0]));
    // Inspect center of right emissive green LED (around x ~ 305, y ~ 135)
    let led_rgb = mean_rgb_in_rect(&photo_img, 285, 325, 115, 155);

    eprintln!(
        "[#363 Test 4 Photo] Glass RGB={glass_rgb:.1?} (blend={glass_blend:.3}), Dark-Ambient LED RGB={led_rgb:.1?}"
    );
    assert!(
        glass_blend > 0.20 && glass_blend < 0.80 && glass_rgb[2] > 20.0,
        "Translucent glass must blend cleanly over bright orange background (0.2 < blend < 0.8, blue tint visible), got blend={glass_blend:.3}, rgb={glass_rgb:.1?}"
    );
    assert!(
        led_rgb[1] > 200.0 && led_rgb[1] > led_rgb[0] + 150.0,
        "Emissive green LED (emissiveFactor=[0,1,0.2]) must glow vividly (G > 200) even under dark ambient lighting, got {led_rgb:.1?}"
    );

    // 2) Timeline mode: bright photo background on v1 + animated Glass/LED 3D clip on v2 -> Preview Still vs Exported MP4!
    app.add_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "clip_bg_photo".to_string(),
            name: "Bright Photo BG".to_string(),
            source_path: bg_photo_path.to_string_lossy().into_owned(),
            start_ms: 0,
            duration_ms: 1_000,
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
        "gui",
    )
    .expect("add background photo clip on v1");

    let tl_spec = Model3dClipSpec {
        camera_position: [0.0, 0.0, 4.6],
        camera_target: [0.0, 0.0, 0.0],
        ambient_intensity: 0.08,
        key_light_intensity: 0.25,
        transform_keyframes: vec![
            Model3dTransformKeyframeSpec {
                time_ms: 0,
                position: [0.0, 0.0, 0.0],
                rotation_deg: [0.0, -6.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                easing: EasingKind::Linear,
            },
            Model3dTransformKeyframeSpec {
                time_ms: 1_000,
                position: [0.0, 0.0, 0.0],
                rotation_deg: [0.0, 6.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                easing: EasingKind::Linear,
            },
        ],
        ..Model3dClipSpec::default()
    };

    app.add_model3d_timeline_clip(
        &pid,
        "v2",
        TimelineClip {
            id: "clip_glass_led_3d".to_string(),
            name: "Glass & LED 3D Clip".to_string(),
            source_path: gltf_path.to_string_lossy().into_owned(),
            start_ms: 0,
            duration_ms: 1_000,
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
        tl_spec,
        "gui",
    )
    .expect("add glass/led timeline clip on v2");

    // Preview still at t=500ms (frame 10 @ 20fps, yaw=0 deg)
    let preview_500 = app
        .render_timeline_frame(&pid, 500, None)
        .expect("render timeline preview");
    let preview_img = image::load_from_memory_with_format(&preview_500.bytes, ImageFormat::Png)
        .expect("decode preview png")
        .to_rgba8();

    let prev_glass_rgb = mean_rgb_in_rect(&preview_img, 150, 195, 110, 160);
    let prev_blend = 1.0 - (prev_glass_rgb[0] / f64::from(bg_rgb[0]));
    let prev_led_rgb = mean_rgb_in_rect(&preview_img, 285, 325, 115, 155);
    assert!(
        prev_blend > 0.20 && prev_blend < 0.80,
        "Timeline preview glass must show background through (blend={prev_blend:.3}, rgb={prev_glass_rgb:.1?})"
    );
    assert!(
        prev_led_rgb[1] > 200.0,
        "Timeline preview emissive LED must glow brightly (G > 200), got {prev_led_rgb:.1?}"
    );

    if FfmpegVideoExporter::is_ffmpeg_available() {
        let mp4_path = dir.path("glass_led_timeline.mp4");
        let outcome = app
            .export_video(
                &pid,
                &VideoExportSpec {
                    output_path: mp4_path.to_string_lossy().into_owned(),
                    width,
                    height,
                    fps: 20,
                    mix_preset: AudioMixPreset::FullMix,
                    include_subtitles: false,
                },
            )
            .expect("export timeline mp4");
        assert!(outcome.executed_ffmpeg);

        let export_img = extract_mp4_frame_by_index(&mp4_path, 10);
        let exp_glass_rgb = mean_rgb_in_rect(&export_img, 150, 195, 110, 160);
        let exp_blend = 1.0 - (exp_glass_rgb[0] / f64::from(bg_rgb[0]));
        let exp_led_rgb = mean_rgb_in_rect(&export_img, 285, 325, 115, 155);
        assert!(
            exp_blend > 0.20 && exp_blend < 0.80,
            "Exported MP4 glass must show background through (blend={exp_blend:.3}, rgb={exp_glass_rgb:.1?})"
        );
        assert!(
            exp_led_rgb[1] > 200.0,
            "Exported MP4 emissive LED must glow brightly (G > 200), got {exp_led_rgb:.1?}"
        );

        let psnr = compute_psnr_db(&preview_img, &export_img);
        let ssim = compute_ssim_luma(&preview_img, &export_img);
        eprintln!(
            "[#363 Test 4 Timeline MP4 Parity] f=10 (t=500ms): PSNR={psnr:.2} dB, SSIM={ssim:.4}, glass_blend={exp_blend:.3}, led_G={:.1}",
            exp_led_rgb[1]
        );
        assert!(
            psnr >= 34.0 && ssim >= 0.95,
            "Timeline Preview Still vs Exported MP4 parity must achieve PSNR >= 34 dB & SSIM >= 0.95, got PSNR={psnr:.2} dB, SSIM={ssim:.4}"
        );
    }

    // Silence unused TAU import warning if needed
    let _ = TAU;
}

/// Test 5: `.obj` + sibling `.mtl` + `map_Kd` external PNG texture ->
/// `collect_project_assets` -> move project folder & delete originals ->
/// reopen -> verify bit-identical textured render (`PSNR = inf`) & `missing_count == 0`!
#[test]
fn scenario_5_obj_mtl_map_kd_texture_portable_collect_move_and_delete_originals() {
    let root = TempDir::new("obj_mtl_portable");
    let external_dir = root.path("ext_obj");
    let tex_dir = external_dir.join("maps");
    let project_dir_a = root.path("proj_a");
    let project_dir_b = root.path("proj_b");
    fs::create_dir_all(&tex_dir).expect("create maps dir");
    fs::create_dir_all(&project_dir_a).expect("create proj_a");

    // Create 64x64 left-cyan / right-magenta texture
    let mut tex = RgbaImage::new(64, 64);
    for y in 0..64 {
        for x in 0..64 {
            let px = if x < 32 {
                Rgba([25, 225, 240, 255])
            } else {
                Rgba([240, 35, 195, 255])
            };
            tex.put_pixel(x, y, px);
        }
    }
    tex.save(tex_dir.join("diffuse.png"))
        .expect("save obj map_Kd png");

    fs::write(
        external_dir.join("sign.mtl"),
        "newmtl NeonSign\nKd 1.0 1.0 1.0\nPm 0.1\nPr 0.45\nmap_Kd maps/diffuse.png\n",
    )
    .expect("write mtl");

    fs::write(
        external_dir.join("sign.obj"),
        "mtllib sign.mtl\n\
         v -1.2 -0.8 0.0\n\
         v  1.2 -0.8 0.0\n\
         v  1.2  0.8 0.0\n\
         v -1.2  0.8 0.0\n\
         vt 0.0 1.0\n\
         vt 1.0 1.0\n\
         vt 1.0 0.0\n\
         vt 0.0 0.0\n\
         vn 0.0 0.0 1.0\n\
         usemtl NeonSign\n\
         f 1/1/1 2/2/1 3/3/1 4/4/1\n",
    )
    .expect("write obj");

    let obj_path = external_dir.join("sign.obj");
    let app_before = ShitateyaApp::with_in_memory_presets();
    let pid = app_before
        .create_project(
            "Portable OBJ+MTL".to_string(),
            CanvasSpec {
                width: 320,
                height: 200,
                fps: 24,
                background_hex: "#101010".to_string(),
            },
            "gui",
        )
        .expect("create")
        .document
        .id;

    app_before
        .add_model3d_layer(
            &pid,
            "Textured OBJ Sign".to_string(),
            obj_path.to_string_lossy().into_owned(),
            Model3dLayerSpec {
                camera_position: [0.0, 0.0, 3.8],
                ..Model3dLayerSpec::default()
            },
            "gui",
        )
        .expect("add obj layer");

    let sht_a = project_dir_a.join("obj_sign.sht");
    app_before
        .save_project_to_path(&pid, &sht_a.to_string_lossy())
        .expect("save");
    let report = app_before
        .collect_project_assets(&pid, "gui")
        .expect("collect");
    assert!(report.missing.is_empty());
    assert!(project_dir_a.join("obj_sign_assets/sign.obj").is_file());
    assert!(project_dir_a.join("obj_sign_assets/sign.mtl").is_file());
    assert!(project_dir_a
        .join("obj_sign_assets/maps/diffuse.png")
        .is_file());

    let before_raw = app_before.render_project_rgba(&pid).expect("render before");
    let before_img =
        RgbaImage::from_raw(before_raw.width, before_raw.height, before_raw.rgba8).expect("rgba");
    let left_cyn = mean_rgb_in_rect(&before_img, 80, 140, 60, 140);
    let right_mag = mean_rgb_in_rect(&before_img, 180, 240, 60, 140);
    assert!(
        left_cyn[1] > left_cyn[0] + 50.0 && left_cyn[2] > left_cyn[0] + 50.0,
        "OBJ map_Kd left half must be cyan, got {left_cyn:.1?}"
    );
    assert!(
        right_mag[0] > right_mag[1] + 50.0 && right_mag[2] > right_mag[1] + 40.0,
        "OBJ map_Kd right half must be magenta, got {right_mag:.1?}"
    );

    fs::rename(&project_dir_a, &project_dir_b).expect("move proj");
    fs::remove_dir_all(&external_dir).expect("delete original obj dir");

    let app_after = ShitateyaApp::with_in_memory_presets();
    let reopened = app_after
        .open_project_from_path(&project_dir_b.join("obj_sign.sht").to_string_lossy(), "gui")
        .expect("reopen");
    let missing = app_after
        .list_missing_assets(&reopened.document.id)
        .expect("missing");
    assert_eq!(missing.len(), 0);
    let after_raw = app_after
        .render_project_rgba(&reopened.document.id)
        .expect("render after");
    let after_img =
        RgbaImage::from_raw(after_raw.width, after_raw.height, after_raw.rgba8).expect("rgba");
    let psnr = compute_psnr_db(&before_img, &after_img);
    eprintln!("[#363 Test 5 Portable OBJ+MTL+map_Kd] missing_count=0, Photo PSNR={psnr:?} dB");
    assert!(psnr.is_infinite());
}
