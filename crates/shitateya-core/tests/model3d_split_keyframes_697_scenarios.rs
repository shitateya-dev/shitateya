//! 利用者シナリオ検証（Issue #697）:
//! 動き（位置・回転・拡大率）およびカメラ変化（位置・注視点・視野角・傾き）を付けた
//! 3D クリップを途中で分割した際、分割境界で立体物やカメラ構図が急変したり、
//! 変化の開始前・終了後で分割すると既定姿勢へ巻き戻ったりせず、
//! `.sht` 保存→再読込後の確認画像（Preview PNG）および実 FFmpeg 書き出し動画（MP4）が
//! 分割前と高い一致度で連続することを検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::scene3d::domain::{create_cube_mesh, Mesh3D};
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, EasingKind,
    ExportQuality, Model3dCameraKeyframeSpec, Model3dClipSpec, Model3dTransformKeyframeSpec,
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
            "shitateya_issue697_{label}_{}_{seq}",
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

fn pack_glb(json_str: &str, bin_bytes: &[u8]) -> Vec<u8> {
    let mut json_padded = json_str.as_bytes().to_vec();
    while !json_padded.len().is_multiple_of(4) {
        json_padded.push(b' ');
    }
    let mut bin_padded = bin_bytes.to_vec();
    while !bin_padded.len().is_multiple_of(4) {
        bin_padded.push(0);
    }
    let total_len = 12 + 8 + json_padded.len() + 8 + bin_padded.len();
    let mut out = Vec::with_capacity(total_len);
    out.extend_from_slice(&0x4654_6C67_u32.to_le_bytes()); // "glTF"
    out.extend_from_slice(&2_u32.to_le_bytes()); // version 2
    out.extend_from_slice(&(total_len as u32).to_le_bytes());
    out.extend_from_slice(&(json_padded.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x4E4F_534A_u32.to_le_bytes()); // "JSON"
    out.extend_from_slice(&json_padded);
    out.extend_from_slice(&(bin_padded.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x004E_4942_u32.to_le_bytes()); // "BIN\0"
    out.extend_from_slice(&bin_padded);
    out
}

fn build_asymmetric_sculpture_glb() -> Vec<u8> {
    let body = create_cube_mesh(1.3);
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

    let b = append_scaled(&body, [1.4, 0.75, 0.85], [0.0, 0.0, 0.0]);
    let s = append_scaled(&side_fin, [0.4, 1.8, 0.55], [1.2, 0.5, 0.25]);
    let t = append_scaled(&top_spire, [0.5, 0.45, 1.85], [-0.8, 0.85, -0.45]);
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
                        "baseColorFactor": [0.18, 0.48, 0.94, 1.0],
                        "metallicFactor": 0.25,
                        "roughnessFactor": 0.32
                    }},
                    "doubleSided": true
                }},
                {{
                    "name": "FinCrimson",
                    "pbrMetallicRoughness": {{
                        "baseColorFactor": [0.96, 0.20, 0.24, 1.0],
                        "metallicFactor": 0.20,
                        "roughnessFactor": 0.28
                    }},
                    "doubleSided": true
                }},
                {{
                    "name": "SpireEmerald",
                    "pbrMetallicRoughness": {{
                        "baseColorFactor": [0.14, 0.88, 0.48, 1.0],
                        "metallicFactor": 0.20,
                        "roughnessFactor": 0.28
                    }},
                    "doubleSided": true
                }}
            ],
            "meshes": [{{
                "name": "AsymmetricHero697",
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
                {{"bufferView": 0, "componentType": 5126, "count": {}, "type": "VEC3", "min": [-2, -2, -2], "max": [2, 2, 2]}},
                {{"bufferView": 1, "componentType": 5126, "count": {}, "type": "VEC3"}},
                {{"bufferView": 2, "componentType": 5125, "count": {}, "type": "SCALAR"}},
                {{"bufferView": 3, "componentType": 5126, "count": {}, "type": "VEC3", "min": [-2, -2, -2], "max": [2, 2, 2]}},
                {{"bufferView": 4, "componentType": 5126, "count": {}, "type": "VEC3"}},
                {{"bufferView": 5, "componentType": 5125, "count": {}, "type": "SCALAR"}},
                {{"bufferView": 6, "componentType": 5126, "count": {}, "type": "VEC3", "min": [-2, -2, -2], "max": [2, 2, 2]}},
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

fn write_backdrop_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        let t = y as f32 / (height.saturating_sub(1).max(1) as f32);
        let r = (22.0 + t * 18.0).round() as u8;
        let g = (26.0 + t * 22.0).round() as u8;
        let b = (36.0 + t * 26.0).round() as u8;
        for x in 0..width {
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    img.save(path).expect("save backdrop png");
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
        .expect("spawn ffmpeg");
    assert!(status.success(), "ffmpeg frame extraction failed");
    image::open(&out_png)
        .expect("decode extracted mp4 frame")
        .to_rgba8()
}

fn compute_psnr_rgb(a: &RgbaImage, b: &RgbaImage) -> f64 {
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

fn assert_vec3_close(actual: [f64; 3], expected: [f64; 3], eps: f64, label: &str) {
    for i in 0..3 {
        assert!(
            (actual[i] - expected[i]).abs() <= eps,
            "{label}[{i}]: expected {:.4}, got {:.4}",
            expected[i],
            actual[i]
        );
    }
}

fn build_animated_spec() -> Model3dClipSpec {
    Model3dClipSpec {
        // Intentionally distinct from keyframe endpoints to detect fallback snaps.
        position: [0.0, -3.5, 0.0],
        rotation_deg: [0.0, 0.0, 45.0],
        scale: [0.35, 0.35, 0.35],
        camera_position: [0.0, -2.0, 12.0],
        camera_target: [0.0, -1.0, 0.0],
        camera_fov_y_deg: 75.0,
        camera_roll_deg: -25.0,
        ambient_intensity: 0.34,
        key_light_direction: [-0.35, -0.55, -0.75],
        key_light_intensity: 1.25,
        supersample: 1,
        transform_keyframes: vec![
            Model3dTransformKeyframeSpec {
                time_ms: 0,
                position: [-2.0, 0.0, 0.0],
                rotation_deg: [0.0, 0.0, 0.0],
                scale: [0.8, 0.8, 0.8],
                easing: EasingKind::Linear,
            },
            Model3dTransformKeyframeSpec {
                time_ms: 2_000,
                position: [2.0, 0.0, 0.0],
                rotation_deg: [0.0, 180.0, 0.0],
                scale: [1.4, 1.4, 1.4],
                easing: EasingKind::Linear,
            },
        ],
        camera_keyframes: vec![
            Model3dCameraKeyframeSpec {
                time_ms: 0,
                position: [-2.5, 1.0, 6.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 50.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
                hold: false,
            },
            Model3dCameraKeyframeSpec {
                time_ms: 2_000,
                position: [2.5, 1.8, 3.8],
                target: [0.2, 0.1, 0.0],
                fov_y_deg: 30.0,
                roll_deg: 12.0,
                easing: EasingKind::Linear,
                hold: false,
            },
        ],
        ..Model3dClipSpec::default()
    }
}

#[test]
fn scenario_1_split_preserves_transform_camera_easing_hold_and_out_of_range_clamps() {
    // 1. Linear midpoint split preserves exact continuity across all timestamps.
    let spec = build_animated_spec();
    let (left, right) = spec.split_at(1_000);
    left.validate().expect("left linear split valid");
    right.validate().expect("right linear split valid");

    let lt_end = left.evaluate_transform_at_ms(1_000.0);
    let rt_start = right.evaluate_transform_at_ms(0.0);
    assert_vec3_close(lt_end.position, [0.0, 0.0, 0.0], 1e-6, "left_end.pos");
    assert_vec3_close(lt_end.rotation_deg, [0.0, 90.0, 0.0], 1e-6, "left_end.rot");
    assert_vec3_close(lt_end.scale, [1.1, 1.1, 1.1], 1e-6, "left_end.scale");
    assert_vec3_close(rt_start.position, lt_end.position, 1e-6, "right_start.pos");
    assert_vec3_close(
        rt_start.rotation_deg,
        lt_end.rotation_deg,
        1e-6,
        "right_start.rot",
    );
    assert_vec3_close(rt_start.scale, lt_end.scale, 1e-6, "right_start.scale");

    let lc_end = left.evaluate_camera_at_ms(1_000.0);
    let rc_start = right.evaluate_camera_at_ms(0.0);
    assert_vec3_close(lc_end.position, [0.0, 1.4, 4.9], 1e-6, "left_end.cam.pos");
    assert_vec3_close(lc_end.target, [0.1, 0.05, 0.0], 1e-6, "left_end.cam.target");
    assert!((lc_end.fov_y_deg - 40.0).abs() < 1e-6);
    assert!((lc_end.roll_deg - 6.0).abs() < 1e-6);
    assert_vec3_close(
        rc_start.position,
        lc_end.position,
        1e-6,
        "right_start.cam.pos",
    );
    assert_vec3_close(
        rc_start.target,
        lc_end.target,
        1e-6,
        "right_start.cam.target",
    );
    assert!((rc_start.fov_y_deg - lc_end.fov_y_deg).abs() < 1e-6);
    assert!((rc_start.roll_deg - lc_end.roll_deg).abs() < 1e-6);

    for t in (0..=2_000).step_by(200) {
        let orig_t = spec.evaluate_transform_at_ms(f64::from(t));
        let split_t = if t <= 1_000 {
            left.evaluate_transform_at_ms(f64::from(t))
        } else {
            right.evaluate_transform_at_ms(f64::from(t - 1_000))
        };
        assert_vec3_close(
            split_t.position,
            orig_t.position,
            1e-6,
            &format!("t={t}.pos"),
        );
        assert_vec3_close(
            split_t.rotation_deg,
            orig_t.rotation_deg,
            1e-6,
            &format!("t={t}.rot"),
        );
        assert_vec3_close(split_t.scale, orig_t.scale, 1e-6, &format!("t={t}.scale"));

        let orig_c = spec.evaluate_camera_at_ms(f64::from(t));
        let split_c = if t <= 1_000 {
            left.evaluate_camera_at_ms(f64::from(t))
        } else {
            right.evaluate_camera_at_ms(f64::from(t - 1_000))
        };
        assert_vec3_close(
            split_c.position,
            orig_c.position,
            1e-6,
            &format!("t={t}.cam.pos"),
        );
        assert!((split_c.fov_y_deg - orig_c.fov_y_deg).abs() < 1e-6);
        assert!((split_c.roll_deg - orig_c.roll_deg).abs() < 1e-6);
    }

    // 2. EaseInOut midpoint split preserves exact boundary pose (no discontinuity cliff).
    let mut eased = spec.clone();
    eased.transform_keyframes[1].easing = EasingKind::EaseInOut;
    eased.camera_keyframes[1].easing = EasingKind::EaseInOut;
    let (el, er) = eased.split_at(700);
    el.validate().expect("left eased split valid");
    er.validate().expect("right eased split valid");
    let expected_et = eased.evaluate_transform_at_ms(700.0);
    let expected_ec = eased.evaluate_camera_at_ms(700.0);
    assert_vec3_close(
        el.evaluate_transform_at_ms(700.0).rotation_deg,
        expected_et.rotation_deg,
        1e-6,
        "eased.left_end.rot",
    );
    assert_vec3_close(
        er.evaluate_transform_at_ms(0.0).rotation_deg,
        expected_et.rotation_deg,
        1e-6,
        "eased.right_start.rot",
    );
    assert!((el.evaluate_camera_at_ms(700.0).fov_y_deg - expected_ec.fov_y_deg).abs() < 1e-6);
    assert!((er.evaluate_camera_at_ms(0.0).fov_y_deg - expected_ec.fov_y_deg).abs() < 1e-6);

    // 3. Hold / instant cut preservation when split inside a held interval.
    let mut held = spec.clone();
    held.transform_keyframes[0].easing = EasingKind::Hold;
    held.camera_keyframes[0].hold = true;
    let (hl, hr) = held.split_at(1_000);
    hl.validate().expect("left hold split valid");
    hr.validate().expect("right hold split valid");
    assert_vec3_close(
        hl.evaluate_transform_at_ms(950.0).rotation_deg,
        [0.0, 0.0, 0.0],
        1e-6,
        "hold.left.rot",
    );
    assert_vec3_close(
        hr.evaluate_transform_at_ms(500.0).rotation_deg,
        [0.0, 0.0, 0.0],
        1e-6,
        "hold.right_mid.rot",
    );
    assert_vec3_close(
        hr.evaluate_transform_at_ms(1_000.0).rotation_deg,
        [0.0, 180.0, 0.0],
        1e-6,
        "hold.right_end.rot",
    );
    assert_vec3_close(
        hl.evaluate_camera_at_ms(950.0).position,
        [-2.5, 1.0, 6.0],
        1e-6,
        "hold.left.cam.pos",
    );
    assert_vec3_close(
        hr.evaluate_camera_at_ms(500.0).position,
        [-2.5, 1.0, 6.0],
        1e-6,
        "hold.right_mid.cam.pos",
    );
    assert_vec3_close(
        hr.evaluate_camera_at_ms(1_000.0).position,
        [2.5, 1.8, 3.8],
        1e-6,
        "hold.right_end.cam.pos",
    );

    // 4. Exact-timestamp split keeps instant cut without duplication/drop.
    let mut exact = spec.clone();
    exact.camera_keyframes = vec![
        Model3dCameraKeyframeSpec {
            time_ms: 0,
            position: [-2.5, 1.0, 6.0],
            target: [0.0, 0.0, 0.0],
            fov_y_deg: 50.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: true,
        },
        Model3dCameraKeyframeSpec {
            time_ms: 1_000,
            position: [2.5, 1.8, 3.8],
            target: [0.0, 0.0, 0.0],
            fov_y_deg: 30.0,
            roll_deg: 10.0,
            easing: EasingKind::Linear,
            hold: false,
        },
    ];
    let (xl, xr) = exact.split_at(1_000);
    xl.validate().expect("left exact split valid");
    xr.validate().expect("right exact split valid");
    assert_eq!(xl.camera_keyframes.len(), 2);
    assert_eq!(xr.camera_keyframes.len(), 1);
    assert_vec3_close(
        xl.evaluate_camera_at_ms(999.0).position,
        [-2.5, 1.0, 6.0],
        1e-6,
        "exact.left_before_cut",
    );
    assert_vec3_close(
        xr.evaluate_camera_at_ms(0.0).position,
        [2.5, 1.8, 3.8],
        1e-6,
        "exact.right_at_cut",
    );

    // 4b. Multi-keyframe instant cut at the exact split timestamp (two keyframes at 1,000ms).
    let mut multi_exact = spec.clone();
    multi_exact.camera_keyframes = vec![
        Model3dCameraKeyframeSpec {
            time_ms: 0,
            position: [-2.5, 1.0, 6.0],
            target: [0.0, 0.0, 0.0],
            fov_y_deg: 50.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: true,
        },
        Model3dCameraKeyframeSpec {
            time_ms: 1_000,
            position: [-1.0, 1.0, 5.0],
            target: [0.0, 0.0, 0.0],
            fov_y_deg: 45.0,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
            hold: true,
        },
        Model3dCameraKeyframeSpec {
            time_ms: 1_000,
            position: [2.5, 1.8, 3.8],
            target: [0.0, 0.0, 0.0],
            fov_y_deg: 30.0,
            roll_deg: 10.0,
            easing: EasingKind::Linear,
            hold: false,
        },
        Model3dCameraKeyframeSpec {
            time_ms: 2_000,
            position: [3.0, 2.0, 3.2],
            target: [0.0, 0.0, 0.0],
            fov_y_deg: 26.0,
            roll_deg: 12.0,
            easing: EasingKind::Linear,
            hold: false,
        },
    ];
    let (mxl, mxr) = multi_exact.split_at(1_000);
    mxl.validate().expect("left multi-exact split valid");
    mxr.validate().expect("right multi-exact split valid");
    assert_eq!(mxl.camera_keyframes.len(), 3);
    assert_eq!(mxr.camera_keyframes.len(), 3);

    // 5. Out-of-range splits before first keyframe and after last keyframe must clamp (never snap to base spec).
    let mut ranged = spec.clone();
    ranged.transform_keyframes[0].time_ms = 600;
    ranged.transform_keyframes[1].time_ms = 1_400;
    ranged.camera_keyframes[0].time_ms = 600;
    ranged.camera_keyframes[1].time_ms = 1_400;

    let (before_l, before_r) = ranged.split_at(300);
    before_l.validate().expect("before_first left valid");
    before_r.validate().expect("before_first right valid");
    assert_vec3_close(
        before_l.evaluate_transform_at_ms(150.0).position,
        [-2.0, 0.0, 0.0],
        1e-6,
        "before_first.left.pos",
    );
    assert_vec3_close(
        before_l.evaluate_camera_at_ms(150.0).position,
        [-2.5, 1.0, 6.0],
        1e-6,
        "before_first.left.cam.pos",
    );

    let (after_l, after_r) = ranged.split_at(1_700);
    after_l.validate().expect("after_last left valid");
    after_r.validate().expect("after_last right valid");
    assert_vec3_close(
        after_r.evaluate_transform_at_ms(100.0).position,
        [2.0, 0.0, 0.0],
        1e-6,
        "after_last.right.pos",
    );
    assert_vec3_close(
        after_r.evaluate_camera_at_ms(100.0).position,
        [2.5, 1.8, 3.8],
        1e-6,
        "after_last.right.cam.pos",
    );
}

#[test]
fn scenario_2_sht_roundtrip_preview_and_mp4_export_continuity_across_split() {
    let dir = ScratchDir::new("split_render");
    let glb_path = dir.path("sculpture.glb");
    fs::write(&glb_path, build_asymmetric_sculpture_glb()).expect("write glb");

    let bg_path = dir.path("backdrop.png");
    write_backdrop_png(&bg_path, 320, 180);

    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "Issue 697 3D Split".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 24,
                background_hex: "#161a24".to_string(),
            },
            "test",
        )
        .expect("create project");
    let project_id = created.document.id.clone();

    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "bg".to_string(),
            name: "Backdrop".to_string(),
            source_path: bg_path.to_string_lossy().into_owned(),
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
        "test",
    )
    .expect("add bg");

    let spec = build_animated_spec();
    app.add_model3d_timeline_clip(
        &project_id,
        "v2",
        TimelineClip {
            id: "hero3d".to_string(),
            name: "Hero 3D".to_string(),
            source_path: glb_path.to_string_lossy().into_owned(),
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
        ClipPlacementMode::Overlay,
        spec,
        "test",
    )
    .expect("add 3d clip");

    // Capture unsplit reference frames right before and after the planned cut (1,000ms).
    let ref_pre = image::load_from_memory_with_format(
        &app.render_timeline_frame(&project_id, 958, None)
            .expect("ref pre")
            .bytes,
        ImageFormat::Png,
    )
    .expect("decode ref pre")
    .to_rgba8();
    let ref_post = image::load_from_memory_with_format(
        &app.render_timeline_frame(&project_id, 1_000, None)
            .expect("ref post")
            .bytes,
        ImageFormat::Png,
    )
    .expect("decode ref post")
    .to_rgba8();

    // Split at 1,000ms via the real application flow.
    app.timeline_flows()
        .split_clip(
            &project_id,
            "v2",
            "hero3d",
            1_000,
            Some("hero3d_r".to_string()),
        )
        .expect("split 3d clip");

    let sht_path = dir.path("issue697_split.sht");
    app.save_project_to_path(&project_id, sht_path.to_str().expect("utf8"))
        .expect("save .sht");

    let reloaded_app = ShitateyaApp::with_in_memory_presets();
    let loaded = reloaded_app
        .open_project_from_path(sht_path.to_str().expect("utf8"), "test")
        .expect("reopen .sht");
    let reloaded_id = loaded.document.id.clone();

    let split_pre = image::load_from_memory_with_format(
        &reloaded_app
            .render_timeline_frame(&reloaded_id, 958, None)
            .expect("split pre")
            .bytes,
        ImageFormat::Png,
    )
    .expect("decode split pre")
    .to_rgba8();
    let split_post = image::load_from_memory_with_format(
        &reloaded_app
            .render_timeline_frame(&reloaded_id, 1_000, None)
            .expect("split post")
            .bytes,
        ImageFormat::Png,
    )
    .expect("decode split post")
    .to_rgba8();

    let mp4_path = dir.path("issue697_split.mp4");
    let export_spec = VideoExportSpec {
        output_path: mp4_path.to_string_lossy().into_owned(),
        width: 320,
        height: 180,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let encoding = VideoEncodingSettings {
        quality: ExportQuality::Master,
        ..VideoEncodingSettings::default()
    };
    reloaded_app
        .export_video_with_encoding(&reloaded_id, &export_spec, &encoding)
        .expect("export split mp4");
    let mp4_pre = extract_mp4_frame_at_sec(&mp4_path, 0.958);
    let mp4_post = extract_mp4_frame_at_sec(&mp4_path, 1.000);

    if let Ok(dump_dir) = std::env::var("SHITATEYA_DUMP_MODEL3D_SPLIT_DIR") {
        let out_dir = PathBuf::from(dump_dir);
        let _ = fs::create_dir_all(&out_dir);
        let _ = ref_pre.save(out_dir.join("ref_pre_958ms.png"));
        let _ = ref_post.save(out_dir.join("ref_post_1000ms.png"));
        let _ = split_pre.save(out_dir.join("split_pre_958ms.png"));
        let _ = split_post.save(out_dir.join("split_post_1000ms.png"));
        let _ = mp4_pre.save(out_dir.join("mp4_pre_958ms.png"));
        let _ = mp4_post.save(out_dir.join("mp4_post_1000ms.png"));
    }

    let psnr_pre = compute_psnr_rgb(&ref_pre, &split_pre);
    let psnr_post = compute_psnr_rgb(&ref_post, &split_post);
    let psnr_mp4_pre = compute_psnr_rgb(&ref_pre, &mp4_pre);
    let psnr_mp4_post = compute_psnr_rgb(&ref_post, &mp4_post);
    let psnr_cut_ref = compute_psnr_rgb(&ref_pre, &ref_post);
    let psnr_cut_split = compute_psnr_rgb(&split_pre, &split_post);
    eprintln!(
        "[Issue #697] PRE_VS_REF={psnr_pre:.2}dB POST_VS_REF={psnr_post:.2}dB MP4_PRE_VS_REF={psnr_mp4_pre:.2}dB MP4_POST_VS_REF={psnr_mp4_post:.2}dB CUT_REF={psnr_cut_ref:.2}dB CUT_SPLIT={psnr_cut_split:.2}dB"
    );

    assert!(
        psnr_pre >= 40.0,
        "split pre-cut frame must match unsplit reference (got {psnr_pre:.2}dB)"
    );
    assert!(
        psnr_post >= 40.0,
        "split post-cut frame must match unsplit reference (got {psnr_post:.2}dB)"
    );
    assert!(
        psnr_mp4_pre >= 35.0,
        "MP4 pre-cut frame must match unsplit reference (got {psnr_mp4_pre:.2}dB)"
    );
    assert!(
        psnr_mp4_post >= 35.0,
        "MP4 post-cut frame must match unsplit reference (got {psnr_mp4_post:.2}dB)"
    );
}
