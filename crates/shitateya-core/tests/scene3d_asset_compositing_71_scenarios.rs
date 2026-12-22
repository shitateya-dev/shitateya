//! 利用者シナリオ: 3D モデル（`.glb`/`.obj`）の持ち運び管理・Photo レイヤー配置＆PSD 書き出し・
//! タイムラインのキーフレーム 3D 合成（確認再生と書き出し MP4 の一致）（Issue #71）

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use psd::Psd;
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::{
    CanvasSpec, LayerKind, MediaAssetKind, Model3dLayerPatch, Model3dLayerSpec,
};
use shitateya_core::features::render::domain::ImageExportFormat;
use shitateya_core::features::timeline::adapters::FfmpegVideoExporter;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, EasingKind,
    Model3dCameraKeyframeSpec, Model3dClipSpec, Model3dTransformKeyframeSpec, TimelineClip,
    VideoExportSpec,
};
use shitateya_core::media_binaries::{media_command, MediaBinary};

static SCENARIO_SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_issue71_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create scratch dir");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }

    fn path_str(&self, name: &str) -> String {
        self.path(name).to_string_lossy().into_owned()
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

/// Builds a spec-compliant glTF 2.0 binary (`.glb`) representing an asymmetric 3D product prism
/// (wide front face + offset side fin) so different yaw/pitch angles produce unmistakably distinct
/// silhouettes and shading.
fn build_asymmetric_product_glb() -> Vec<u8> {
    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut indices: Vec<u16> = Vec::new();

    let mut push_box = |min: [f32; 3], max: [f32; 3]| {
        let base = positions.len() as u16;
        let [x0, y0, z0] = min;
        let [x1, y1, z1] = max;
        positions.extend_from_slice(&[
            [x0, y0, z1], // 0 front bottom-left
            [x1, y0, z1], // 1 front bottom-right
            [x1, y1, z1], // 2 front top-right
            [x0, y1, z1], // 3 front top-left
            [x0, y0, z0], // 4 back bottom-left
            [x1, y0, z0], // 5 back bottom-right
            [x1, y1, z0], // 6 back top-right
            [x0, y1, z0], // 7 back top-left
        ]);
        let faces: [[u16; 6]; 6] = [
            [0, 1, 2, 0, 2, 3], // +Z front
            [5, 4, 7, 5, 7, 6], // -Z back
            [4, 0, 3, 4, 3, 7], // -X left
            [1, 5, 6, 1, 6, 2], // +X right
            [3, 2, 6, 3, 6, 7], // +Y top
            [4, 5, 1, 4, 1, 0], // -Y bottom
        ];
        for face in faces {
            for idx in face {
                indices.push(base + idx);
            }
        }
    };

    // Main wide body + asymmetric right-top fin
    push_box([-1.15, -0.65, -0.28], [1.15, 0.65, 0.28]);
    push_box([0.55, 0.65, -0.18], [1.15, 1.25, 0.28]);

    let mut bin = Vec::new();
    let pos_offset = bin.len();
    for p in &positions {
        for c in p {
            bin.extend_from_slice(&c.to_le_bytes());
        }
    }
    let pos_len = bin.len() - pos_offset;

    let idx_offset = bin.len();
    for idx in &indices {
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
                "name": "ProductLogo3D",
                "primitives": [{{
                    "attributes": {{"POSITION": 0}},
                    "indices": 1,
                    "mode": 4
                }}]
            }}],
            "buffers": [{{"byteLength": {}}}],
            "bufferViews": [
                {{"buffer": 0, "byteOffset": {pos_offset}, "byteLength": {pos_len}}},
                {{"buffer": 0, "byteOffset": {idx_offset}, "byteLength": {idx_len}}}
            ],
            "accessors": [
                {{"bufferView": 0, "componentType": 5126, "count": {}, "type": "VEC3"}},
                {{"bufferView": 1, "componentType": 5123, "count": {}, "type": "SCALAR"}}
            ]
        }}"#,
        bin.len(),
        positions.len(),
        indices.len()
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
    glb.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x4E4F_534A_u32.to_le_bytes());
    glb.extend_from_slice(&json_bytes);
    glb.extend_from_slice(&(bin.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x004E_4942_u32.to_le_bytes());
    glb.extend_from_slice(&bin);
    glb
}

fn build_sample_obj() -> &'static str {
    "# Sample 3D pyramid prop\n\
     o SamplePyramid\n\
     v -1.0 -0.7 0.8\n\
     v  1.0 -0.7 0.8\n\
     v  1.0 -0.7 -0.8\n\
     v -1.0 -0.7 -0.8\n\
     v  0.3  1.1 0.0\n\
     f 1 2 5\n\
     f 2 3 5\n\
     f 3 4 5\n\
     f 4 1 5\n\
     f 1 4 3 2\n"
}

fn write_gradient_backdrop_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let r = (24 + (x * 40 / width.max(1))) as u8;
            let g = (48 + (y * 90 / height.max(1))) as u8;
            let b = (110 + (x * 80 / width.max(1))) as u8;
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("write backdrop png");
}

fn mean_rgb_diff(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut sum = 0.0_f64;
    let count = (a.width() as usize) * (a.height() as usize) * 3;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            sum += (f64::from(pa[c]) - f64::from(pb[c])).abs();
        }
    }
    sum / count.max(1) as f64
}

fn compute_psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut mse = 0.0_f64;
    let count = (a.width() as usize) * (a.height() as usize) * 3;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            let diff = f64::from(pa[c]) - f64::from(pb[c]);
            mse += diff * diff;
        }
    }
    mse /= count.max(1) as f64;
    if mse <= 1e-9 {
        return 99.0;
    }
    10.0 * ((255.0_f64 * 255.0_f64) / mse).log10()
}

fn extract_video_frame_at_sec(mp4_path: &Path, time_sec: f64) -> RgbaImage {
    let output = media_command(MediaBinary::Ffmpeg)
        .expect("ffmpeg available")
        .args([
            "-v",
            "error",
            "-ss",
            &format!("{time_sec:.3}"),
            "-i",
            mp4_path.to_str().expect("mp4 path utf-8"),
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .expect("run ffmpeg frame extract");
    assert!(
        output.status.success() && !output.stdout.is_empty(),
        "ffmpeg frame extraction failed at {time_sec}s: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    image::load_from_memory_with_format(&output.stdout, ImageFormat::Png)
        .expect("decode extracted mp4 frame")
        .to_rgba8()
}

/// クローズ条件 1:
/// `.glb` / `.obj` をプロジェクト素材として取り込み、素材一覧に並び、
/// プロジェクトフォルダごと別の場所へ移しても開き直して同じ 3D モデルが描画できる。
#[test]
fn scenario_1_import_3d_assets_and_move_portable_project_folder() {
    let dir = ScratchDir::new("portable_3d");
    let external_dir = dir.path("external_ai_models");
    let project_dir_a = dir.path("project_a");
    let project_dir_b = dir.path("relocated_project_b");
    fs::create_dir_all(&external_dir).expect("create external dir");
    fs::create_dir_all(&project_dir_a).expect("create project_dir_a");

    let glb_path = external_dir.join("hero_product.glb");
    let obj_path = external_dir.join("prop_pyramid.obj");
    let bg_path = external_dir.join("backdrop.png");
    fs::write(&glb_path, build_asymmetric_product_glb()).expect("write glb");
    fs::write(&obj_path, build_sample_obj()).expect("write obj");
    write_gradient_backdrop_png(&bg_path, 320, 180);

    let sht_a = project_dir_a.join("showcase.sht");
    let sht_a_str = sht_a.to_string_lossy().into_owned();

    let app_before = ShitateyaApp::with_in_memory_presets();
    let created = app_before
        .create_project(
            "Portable 3D Showcase".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 15,
                background_hex: "#141820".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = created.document.id.clone();

    let (snap, imported) = app_before
        .add_media_assets(
            &pid,
            &[
                glb_path.to_string_lossy().into_owned(),
                obj_path.to_string_lossy().into_owned(),
                bg_path.to_string_lossy().into_owned(),
            ],
            "gui",
        )
        .expect("import .glb, .obj, and backdrop");

    assert_eq!(imported.len(), 3);
    let glb_asset = imported
        .iter()
        .find(|a| a.name == "hero_product.glb")
        .expect("glb asset");
    let obj_asset = imported
        .iter()
        .find(|a| a.name == "prop_pyramid.obj")
        .expect("obj asset");
    assert_eq!(glb_asset.kind, MediaAssetKind::Model3d);
    assert_eq!(obj_asset.kind, MediaAssetKind::Model3d);
    assert!(glb_asset.file_size_bytes > 0);
    assert!(obj_asset.file_size_bytes > 0);
    assert!(
        snap.document
            .media_pool
            .iter()
            .filter(|a| a.kind == MediaAssetKind::Model3d)
            .count()
            == 2
    );

    // Real 3D thumbnail renders cleanly as PNG
    let thumb_png = app_before
        .render_media_thumbnail(&pid, &glb_asset.id, 128, 128)
        .expect("render 3D thumbnail");
    let thumb_img = image::load_from_memory_with_format(&thumb_png, ImageFormat::Png)
        .expect("valid PNG thumbnail")
        .to_rgba8();
    assert!(
        thumb_img.pixels().any(|px| px[3] > 200),
        "3D thumbnail should contain rendered model pixels"
    );

    // Place background + GLB in Photo and OBJ on Timeline
    app_before
        .add_layer(
            &pid,
            "Backdrop".to_string(),
            LayerKind::Image,
            Some(bg_path.to_string_lossy().into_owned()),
            "gui",
        )
        .expect("add backdrop");
    app_before
        .add_model3d_layer(
            &pid,
            "Hero 3D Product".to_string(),
            glb_asset.path.clone(),
            Model3dLayerSpec {
                rotation_deg: [12.0, 28.0, 0.0],
                base_color_hex: "#f59e0b".to_string(),
                ..Model3dLayerSpec::default()
            },
            "gui",
        )
        .expect("add 3D photo layer");

    app_before
        .add_model3d_timeline_clip(
            &pid,
            "v2",
            TimelineClip {
                id: "clip_obj_3d".to_string(),
                name: "Pyramid 3D".to_string(),
                source_path: obj_asset.path.clone(),
                start_ms: 0,
                duration_ms: 2_000,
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
                rotation_deg: [10.0, 35.0, 0.0],
                base_color_hex: "#38bdf8".to_string(),
                ..Model3dClipSpec::default()
            },
            "gui",
        )
        .expect("add 3D timeline clip");

    app_before
        .save_project_to_path(&pid, &sht_a_str)
        .expect("save project before collect");
    let report = app_before
        .collect_project_assets(&pid, "gui")
        .expect("collect project assets");
    assert_eq!(report.missing.len(), 0);
    assert_eq!(report.copied.len(), 3);

    // Verify .sht stores portable relative paths
    let saved_sht_raw = fs::read_to_string(&sht_a).expect("read .sht");
    assert!(
        saved_sht_raw.contains("showcase_assets/hero_product.glb"),
        ".sht should reference portable relative GLB path"
    );
    assert!(
        saved_sht_raw.contains("showcase_assets/prop_pyramid.obj"),
        ".sht should reference portable relative OBJ path"
    );

    let photo_before = app_before
        .render_project_rgba(&pid)
        .expect("render photo rgba before move");
    let frame_before = app_before
        .render_timeline_frame(&pid, 500, None)
        .expect("render timeline frame before move");

    // Move entire project folder to brand-new location AND delete original external files
    fs::rename(&project_dir_a, &project_dir_b).expect("move project folder");
    fs::remove_dir_all(&external_dir).expect("delete original external models");

    let sht_b_str = project_dir_b
        .join("showcase.sht")
        .to_string_lossy()
        .into_owned();
    let app_after = ShitateyaApp::with_in_memory_presets();
    let reopened = app_after
        .open_project_from_path(&sht_b_str, "gui")
        .expect("reopen moved project");
    let reopened_id = reopened.document.id.clone();

    let missing = app_after
        .list_missing_assets(&reopened_id)
        .expect("list missing assets");
    assert!(
        missing.is_empty(),
        "moved portable project must have 0 missing assets, got: {missing:?}"
    );
    assert_eq!(
        reopened
            .document
            .media_pool
            .iter()
            .filter(|a| a.kind == MediaAssetKind::Model3d)
            .count(),
        2
    );

    let photo_after = app_after
        .render_project_rgba(&reopened_id)
        .expect("render photo rgba after move");
    let frame_after = app_after
        .render_timeline_frame(&reopened_id, 500, None)
        .expect("render timeline frame after move");

    assert_eq!(
        photo_before.rgba8, photo_after.rgba8,
        "Photo 3D composite must render identically after moving the project folder"
    );
    assert_eq!(
        frame_before.bytes, frame_after.bytes,
        "Timeline 3D preview must render identically after moving the project folder"
    );
}

/// クローズ条件 2:
/// Photo に 3D モデルレイヤーを配置し、回転角を変えると書き出し PNG が明確に変化し、
/// マルチレイヤー PSD も正しく書き出せる。
#[test]
fn scenario_2_photo_3d_model_layer_angles_png_and_psd_export() {
    let dir = ScratchDir::new("photo_3d_layer");
    let glb_path = dir.path("product.glb");
    let bg_path = dir.path("photo_bg.png");
    fs::write(&glb_path, build_asymmetric_product_glb()).expect("write glb");
    write_gradient_backdrop_png(&bg_path, 320, 180);

    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "Photo 3D Product Shot".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 30,
                background_hex: "#10141c".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = created.document.id.clone();

    app.add_layer(
        &pid,
        "Studio Backdrop".to_string(),
        LayerKind::Image,
        Some(bg_path.to_string_lossy().into_owned()),
        "gui",
    )
    .expect("add background photo");

    let snap = app
        .add_model3d_layer(
            &pid,
            "3D Product".to_string(),
            glb_path.to_string_lossy().into_owned(),
            Model3dLayerSpec {
                rotation_deg: [8.0, 0.0, 0.0],
                scale: [1.15, 1.15, 1.15],
                base_color_hex: "#e11d48".to_string(),
                key_light_intensity: 1.4,
                ..Model3dLayerSpec::default()
            },
            "gui",
        )
        .expect("add 3D photo layer");
    let model_layer_id = snap.document.layers.last().expect("model layer").id.clone();

    // Render RGBA + PNG + PSD at Angle A (front-facing)
    let rgba_a = app.render_project_rgba(&pid).expect("render rgba angle A");
    assert_eq!((rgba_a.width, rgba_a.height), (320, 180));
    let bg_img = image::open(&bg_path).expect("open bg").to_rgba8();
    let img_a_mem =
        RgbaImage::from_raw(rgba_a.width, rgba_a.height, rgba_a.rgba8).expect("rgba buffer");
    // Top-left corner stays pure background (alpha transparency preserved)
    assert_eq!(img_a_mem.get_pixel(4, 4), bg_img.get_pixel(4, 4));
    // Center contains the 3D model (differs clearly from background)
    assert!(
        mean_rgb_diff(&img_a_mem, &bg_img) > 8.0,
        "3D model layer must visibly composite over background photo"
    );

    let png_a_path = dir.path_str("angle_a.png");
    let psd_path = dir.path_str("photo_3d.psd");
    app.export_project_image(&pid, &png_a_path, ImageExportFormat::Png)
        .expect("export PNG angle A");
    let psd_res = app
        .export_project_psd(&pid, &psd_path)
        .expect("export PSD with 3D layer");
    assert_eq!(psd_res.layer_count, 2);

    // Validate PSD structure with independent `psd` crate parser
    let psd_bytes = fs::read(&psd_path).expect("read psd");
    assert_eq!(&psd_bytes[0..4], b"8BPS");
    let parsed_psd = Psd::from_bytes(&psd_bytes).expect("parse exported PSD");
    assert_eq!((parsed_psd.width(), parsed_psd.height()), (320, 180));
    assert_eq!(parsed_psd.layers().len(), 2);
    assert_eq!(parsed_psd.layers()[0].name(), "3D Product");
    assert_eq!(parsed_psd.layers()[1].name(), "Studio Backdrop");

    // Rotate 3D model to Angle B (side-angled + tilted) and export PNG B
    app.update_model3d_layer(
        &pid,
        &model_layer_id,
        Model3dLayerPatch {
            rotation_deg: Some([22.0, 92.0, 18.0]),
            ..Model3dLayerPatch::default()
        },
        "gui",
    )
    .expect("rotate 3D photo layer");

    let png_b_path = dir.path_str("angle_b.png");
    app.export_project_image(&pid, &png_b_path, ImageExportFormat::Png)
        .expect("export PNG angle B");

    let png_a = image::open(&png_a_path).expect("open png A").to_rgba8();
    let png_b = image::open(&png_b_path).expect("open png B").to_rgba8();
    let angle_diff = mean_rgb_diff(&png_a, &png_b);
    assert!(
        angle_diff > 4.0,
        "Changing 3D model rotation angle must visibly change exported PNG (mean RGB diff = {angle_diff:.2})"
    );
    // Background corner remains untouched across both angles
    assert_eq!(png_a.get_pixel(4, 4), png_b.get_pixel(4, 4));
}

/// クローズ条件 3:
/// タイムライン上で背景写真の上に 3D モデルを重ね、回転＋カメラ寄りのキーフレームを設定したとき、
/// 確認用静止画（`render_timeline_frame`）と書き出し MP4（`export_video`）の両方で
/// 透過合成・回転が一致して見える（PSNR >= 28 dB）。
#[test]
fn scenario_3_timeline_keyframed_3d_overlay_preview_and_mp4_parity() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("ffmpeg not available; skipping timeline 3D MP4 parity test");
        return;
    }

    let dir = ScratchDir::new("timeline_3d_parity");
    let glb_path = dir.path("spinning_logo.glb");
    let bg_path = dir.path("timeline_bg.png");
    fs::write(&glb_path, build_asymmetric_product_glb()).expect("write glb");
    write_gradient_backdrop_png(&bg_path, 320, 180);

    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "Timeline 3D Spin Parity".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 20,
                background_hex: "#0f172a".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = created.document.id.clone();

    // Background photo on v1 (0..3000ms)
    app.add_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "clip_bg".to_string(),
            name: "Backdrop".to_string(),
            source_path: bg_path.to_string_lossy().into_owned(),
            start_ms: 0,
            duration_ms: 3_000,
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
    .expect("add background clip");

    // Keyframed 3D model on v2: yaw rotates 0° -> 360° and camera zooms in (z: 5.5 -> 3.6)
    let model3d_spec = Model3dClipSpec {
        base_color_hex: "#f97316".to_string(),
        key_light_intensity: 1.4,
        transform_keyframes: vec![
            Model3dTransformKeyframeSpec {
                time_ms: 0,
                position: [0.0, 0.0, 0.0],
                rotation_deg: [8.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                easing: EasingKind::Linear,
            },
            Model3dTransformKeyframeSpec {
                time_ms: 3_000,
                position: [0.0, 0.0, 0.0],
                rotation_deg: [8.0, 360.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                easing: EasingKind::Linear,
            },
        ],
        camera_keyframes: vec![
            Model3dCameraKeyframeSpec {
                time_ms: 0,
                position: [0.0, 0.5, 5.5],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
                hold: false,
            },
            Model3dCameraKeyframeSpec {
                time_ms: 3_000,
                position: [0.0, 0.5, 3.6],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::EaseInOut,
                hold: false,
            },
        ],
        ..Model3dClipSpec::default()
    };

    app.add_model3d_timeline_clip(
        &pid,
        "v2",
        TimelineClip {
            id: "clip_3d_logo".to_string(),
            name: "Spinning 3D Logo".to_string(),
            source_path: glb_path.to_string_lossy().into_owned(),
            start_ms: 0,
            duration_ms: 3_000,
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
        model3d_spec,
        "gui",
    )
    .expect("add keyframed 3D clip");

    // Export MP4
    let mp4_path = dir.path("timeline_3d_spin.mp4");
    let export_outcome = app
        .export_video(
            &pid,
            &VideoExportSpec {
                output_path: mp4_path.to_string_lossy().into_owned(),
                width: 320,
                height: 180,
                fps: 20,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
        )
        .expect("export MP4 with 3D clip");
    assert!(export_outcome.executed_ffmpeg);
    assert!(mp4_path.is_file());

    let bg_img = image::open(&bg_path).expect("open bg").to_rgba8();
    let sample_times_ms = [500_u32, 1_500_u32, 2_500_u32];
    let mut preview_imgs = Vec::new();
    let mut export_imgs = Vec::new();

    for &t_ms in &sample_times_ms {
        let preview = app
            .render_timeline_frame(&pid, t_ms, None)
            .expect("render timeline preview frame");
        let preview_img = image::load_from_memory_with_format(&preview.bytes, ImageFormat::Png)
            .expect("decode preview png")
            .to_rgba8();
        let export_img = extract_video_frame_at_sec(&mp4_path, f64::from(t_ms) / 1_000.0);

        // Background corner remains transparent-preserved backdrop
        assert_eq!(preview_img.get_pixel(4, 4), bg_img.get_pixel(4, 4));
        // Preview vs Export MP4 parity
        let psnr = compute_psnr_db(&preview_img, &export_img);
        eprintln!("[Issue #71] Timeline 3D parity t={t_ms}ms: PSNR={psnr:.2} dB");
        assert!(
            psnr >= 28.0,
            "Preview vs Export MP4 parity at t={t_ms}ms too low: PSNR={psnr:.2} dB (expected >= 28.0 dB)"
        );

        preview_imgs.push(preview_img);
        export_imgs.push(export_img);
    }

    // Verify model visibly rotates & zooms across t=0.5s, t=1.5s, t=2.5s in BOTH preview and MP4
    let preview_diff_01 = mean_rgb_diff(&preview_imgs[0], &preview_imgs[1]);
    let preview_diff_12 = mean_rgb_diff(&preview_imgs[1], &preview_imgs[2]);
    let export_diff_01 = mean_rgb_diff(&export_imgs[0], &export_imgs[1]);
    let export_diff_12 = mean_rgb_diff(&export_imgs[1], &export_imgs[2]);

    assert!(
        preview_diff_01 > 2.5 && preview_diff_12 > 2.5,
        "Preview 3D model must visibly rotate across timestamps (diffs: {preview_diff_01:.2}, {preview_diff_12:.2})"
    );
    assert!(
        export_diff_01 > 2.5 && export_diff_12 > 2.5,
        "Exported MP4 3D model must visibly rotate across timestamps (diffs: {export_diff_01:.2}, {export_diff_12:.2})"
    );
}
