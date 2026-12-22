//! 利用者シナリオ: real-video-qa-v8 で検出された実素材不具合 4 件の修正検証（Issue #378 / #379 / #380 / #381）
//!
//! 1. Issue #378（スマートフォン撮影 VFR 動画 29.985fps / 29.964fps の確認静止画と書き出し MP4 の完全同一コマ一致）:
//!    - フレーム PTS が 30fps グリッドの直後 +22〜67 µs に配置される VFR 動画（29.985fps）および 29.964fps VFR 動画を
//!      30fps タイムラインへ配置し、先頭配置（`source_in_ms=0`）および途中切り出し（`source_in_ms=2000`）の双方で
//!      確認静止画と書き出し MP4 の同一フレーム一致（`PSNR >= 36 dB`, `SSIM >= 0.95`, `exact_frame > f±1`）を検証。
//! 2. Issue #379（同名付随ファイル `data.bin` / `textures/albedo.png` を持つ複数 `.gltf` / `.obj` モデルの素材まとめ隔離）:
//!    - 2 つの別フォルダにある `.gltf`（両方が `data.bin` と `textures/albedo.png` を参照、バイト長と形状・色が異なる）と
//!      2 つの `.obj`（両方が `material.mtl` と `textures/diffuse.png` を参照）を同一作品へ取り込んで `collect_project_assets` を実行し、
//!      元フォルダ削除・作品フォルダ移動後に開き直しても欠損 0 件かつまとめ前とビット完全一致（PSNR = ∞）で描画できることを検証。
//! 3. Issue #380（glTF 2.0 `emissiveTexture` による部分発光と周辺濃色保持）:
//!    - 濃紺 `baseColorTexture` + `emissiveFactor=[1,1,1]` + 中央赤発光／周囲黒の `emissiveTexture` を持つ `.gltf`（外部画像）と
//!      `.glb`（埋め込み `bufferView`）を描画し、発光模様領域のみが鮮やかに光り周辺外装が白飛びせず濃紺を保つことを検証。
//! 4. Issue #381（glTF 2.0 `alphaMode: "OPAQUE"` におけるテクスチャ／ファクタのアルファ無視と深度書き込み）:
//!    - `alphaMode: "OPAQUE"` かつ半透明 RGBA テクスチャ（`A=50`）・`baseColorFactor[3]=0.25` を持つ立方体を
//!      鮮やかな緑背景（`#00ff00`）へ合成し、背景緑の透けゼロ・斜めの継ぎ目ゼロで完全不透明立体として描画されること、
//!      あわせて `MASK`（切り抜き）と `BLEND`（半透明）の既存動作が維持されることを検証。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::json;

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::{CanvasSpec, Model3dLayerSpec};
use shitateya_core::features::scene3d::domain::{create_sphere_mesh, Mesh3D};
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, TimelineClip,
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
            "shitateya_qa_v8_378_381_{label}_{}_{seq}",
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

fn ffmpeg_available() -> bool {
    resolve_media_binary(MediaBinary::Ffmpeg).is_ok()
}

fn run_ffmpeg(args: &[&str]) {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg");
    let out = Command::new(&ffmpeg.path)
        .args(["-y", "-hide_banner", "-loglevel", "error"])
        .args(args)
        .output()
        .expect("run ffmpeg");
    assert!(
        out.status.success(),
        "ffmpeg {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn extract_mp4_frame_by_index(mp4_path: &Path, frame_idx: u32) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg");
    let output = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-i",
            mp4_path.to_str().expect("mp4 utf8"),
            "-vf",
            &format!("select=eq(n\\,{frame_idx})"),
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
        "failed to extract frame #{frame_idx} from {}: {}",
        mp4_path.display(),
        String::from_utf8_lossy(&output.stderr)
    );
    image::load_from_memory_with_format(&output.stdout, ImageFormat::Png)
        .expect("decode extracted png")
        .to_rgba8()
}

fn compute_psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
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

fn make_video_clip(
    id: &str,
    path: &Path,
    start_ms: u32,
    duration_ms: u32,
    source_in_ms: u32,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: id.to_string(),
        source_path: path.to_string_lossy().to_string(),
        start_ms,
        duration_ms,
        source_in_ms,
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
    }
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

fn push_bytes_aligned(bin: &mut Vec<u8>, data: &[u8]) -> (usize, usize) {
    while !bin.len().is_multiple_of(4) {
        bin.push(0);
    }
    let offset = bin.len();
    bin.extend_from_slice(data);
    (offset, data.len())
}

fn encode_png_bytes(img: &RgbaImage) -> Vec<u8> {
    let mut buf = Vec::new();
    let mut cursor = std::io::Cursor::new(&mut buf);
    image::DynamicImage::ImageRgba8(img.clone())
        .write_to(&mut cursor, ImageFormat::Png)
        .expect("encode png");
    buf
}

fn unit_box_geometry_with_uv(half: f32) -> (Vec<f32>, Vec<f32>, Vec<f32>, Vec<u16>) {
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
    let quad_uvs: [[f32; 2]; 4] = [[0.0, 1.0], [1.0, 1.0], [1.0, 0.0], [0.0, 0.0]];
    let mut pos = Vec::new();
    let mut norm = Vec::new();
    let mut uv = Vec::new();
    let mut idx = Vec::new();
    for (f_i, (corners, n)) in faces.iter().enumerate() {
        let base = (f_i * 4) as u16;
        for (c, t) in corners.iter().zip(quad_uvs.iter()) {
            pos.extend_from_slice(c);
            norm.extend_from_slice(n);
            uv.extend_from_slice(t);
        }
        idx.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    (pos, norm, uv, idx)
}

fn front_quad_geometry(half: f32) -> (Vec<f32>, Vec<f32>, Vec<f32>, Vec<u16>) {
    let h = half;
    let pos = vec![
        -h, -h, 0.0, // BL
        h, -h, 0.0, // BR
        h, h, 0.0, // TR
        -h, h, 0.0, // TL
    ];
    let norm = vec![
        0.0, 0.0, 1.0, //
        0.0, 0.0, 1.0, //
        0.0, 0.0, 1.0, //
        0.0, 0.0, 1.0,
    ];
    let uv = vec![
        0.0, 1.0, // BL
        1.0, 1.0, // BR
        1.0, 0.0, // TR
        0.0, 0.0, // TL
    ];
    let idx = vec![0, 1, 2, 0, 2, 3];
    (pos, norm, uv, idx)
}

fn mesh_to_gltf_buffers(mesh: &Mesh3D) -> (Vec<f32>, Vec<f32>, Vec<f32>, Vec<u16>) {
    let mut pos = Vec::with_capacity(mesh.vertices.len() * 3);
    let mut norm = Vec::with_capacity(mesh.vertices.len() * 3);
    let mut uv = Vec::with_capacity(mesh.vertices.len() * 2);
    for v in &mesh.vertices {
        pos.extend_from_slice(&[v.position.x, v.position.y, v.position.z]);
        norm.extend_from_slice(&[v.normal.x, v.normal.y, v.normal.z]);
        uv.extend_from_slice(&[v.uv.x, v.uv.y]);
    }
    let idx: Vec<u16> = mesh.indices.iter().map(|&i| i as u16).collect();
    (pos, norm, uv, idx)
}

fn build_glb(json_value: &serde_json::Value, bin_payload: &[u8]) -> Vec<u8> {
    let mut json_bytes = serde_json::to_vec(json_value).expect("serialize gltf json");
    while !json_bytes.len().is_multiple_of(4) {
        json_bytes.push(b' ');
    }
    let mut bin_bytes = bin_payload.to_vec();
    while !bin_bytes.len().is_multiple_of(4) {
        bin_bytes.push(0);
    }
    let total_len = 12 + 8 + json_bytes.len() + 8 + bin_bytes.len();
    let mut out = Vec::with_capacity(total_len);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2_u32.to_le_bytes());
    out.extend_from_slice(&(total_len as u32).to_le_bytes());
    out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x4E4F_534A_u32.to_le_bytes());
    out.extend_from_slice(&json_bytes);
    out.extend_from_slice(&(bin_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x004E_4942_u32.to_le_bytes());
    out.extend_from_slice(&bin_bytes);
    out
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

/// Issue #378: Smartphone VFR videos (`29.985fps` with +22..67µs grid offset and `29.964fps`)
/// MUST achieve exact same-frame parity (`PSNR >= 36 dB`, `SSIM >= 0.95`, `same > f±1`)
/// between Preview Still (`render_timeline_frame`) and Exported MP4 (`export_video_with_encoding`)
/// for both untrimmed (`source_in_ms = 0`) and trimmed (`source_in_ms = 2000`) clips.
#[test]
fn scenario_1_issue_378_vfr_29985_and_29964_exact_preview_vs_export_parity() {
    if !ffmpeg_available() {
        return;
    }

    let dir = ScratchDir::new("378_vfr");
    let width = 320_u32;
    let height = 180_u32;
    let total_src_frames = 180_usize;

    // Moving high-contrast colored bar advances 16px every frame so ±1 frame drops PSNR by >10 dB.
    let raw_rgb = dir.path("moving_bar.rgb");
    let frame_bytes = (width as usize) * (height as usize) * 3;
    let mut raw_data = Vec::with_capacity(total_src_frames * frame_bytes);
    for n in 0..total_src_frames {
        let bar_x = ((n * 16) % (width as usize - 48)) + 8;
        let bar_rgb: [u8; 3] = match n % 3 {
            0 => [240, 50, 45],
            1 => [45, 225, 70],
            _ => [50, 115, 245],
        };
        for y in 0..height as usize {
            for x in 0..width as usize {
                let in_bar = x >= bar_x && x < bar_x + 40 && y >= 20 && y < (height as usize - 20);
                if in_bar {
                    raw_data.extend_from_slice(&bar_rgb);
                } else {
                    raw_data.extend_from_slice(&[24, 28, 38]);
                }
            }
        }
    }
    fs::write(&raw_rgb, &raw_data).expect("write raw rgb");

    // 1) Pixel-like 29.985fps VFR where frames fall +22..67 µs past exact 0.5s grid boundaries
    //    (at 90kHz timebase: +2..+6 ticks = +22..+67 µs past 45000, 90000, 135000, 180000, 225000).
    let vfr_29985 = dir.path("pixel_vfr_29985.mp4");
    run_ffmpeg(&[
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        &format!("{width}x{height}"),
        "-r",
        "30",
        "-i",
        raw_rgb.to_str().expect("utf8"),
        "-vf",
        "settb=1/90000,setpts='if(eq(N,0),0,N*3000+4)'",
        "-fps_mode",
        "vfr",
        "-enc_time_base",
        "1/90000",
        "-video_track_timescale",
        "90000",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "12",
        "-pix_fmt",
        "yuv420p",
        vfr_29985.to_str().expect("utf8"),
    ]);

    // 2) 29.964fps smartphone VFR (regression guard alongside qa_v7_parity_354_356_scenarios)
    let vfr_29964 = dir.path("phone_vfr_29964.mp4");
    run_ffmpeg(&[
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        &format!("{width}x{height}"),
        "-r",
        "30",
        "-i",
        raw_rgb.to_str().expect("utf8"),
        "-vf",
        "settb=1/90000,setpts='round(N*90000/29.964 + 120*sin(N*0.25))'",
        "-fps_mode",
        "vfr",
        "-enc_time_base",
        "1/90000",
        "-video_track_timescale",
        "90000",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "12",
        "-pix_fmt",
        "yuv420p",
        vfr_29964.to_str().expect("utf8"),
    ]);

    for (vid_label, vid_path) in [("vfr_29985", &vfr_29985), ("vfr_29964", &vfr_29964)] {
        for (case_label, source_in_ms, check_points) in [
            (
                "src0",
                0_u32,
                vec![
                    (67_u32, 2_u32),
                    (500, 15),
                    (1_000, 30),
                    (1_500, 45),
                    (2_000, 60),
                    (2_500, 75),
                ],
            ),
            (
                "src2000",
                2_000_u32,
                vec![(0_u32, 0_u32), (500, 15), (1_500, 45), (2_500, 75)],
            ),
        ] {
            let app = ShitateyaApp::with_in_memory_presets();
            let pid = app
                .create_project(
                    format!("Issue 378 {vid_label} {case_label}"),
                    CanvasSpec {
                        width,
                        height,
                        fps: 30,
                        background_hex: "#000000".to_string(),
                    },
                    "scenario",
                )
                .expect("create project")
                .document
                .id;
            app.add_timeline_clip(
                &pid,
                "v1",
                make_video_clip("vfr_clip", vid_path, 0, 3_000, source_in_ms),
                ClipPlacementMode::Exact,
                "scenario",
            )
            .expect("add vfr clip");

            let out_mp4 = dir.path(&format!("export_{vid_label}_{case_label}.mp4"));
            let outcome = app
                .export_video_with_encoding(
                    &pid,
                    &VideoExportSpec {
                        output_path: out_mp4.to_string_lossy().to_string(),
                        width,
                        height,
                        fps: 30,
                        mix_preset: AudioMixPreset::FullMix,
                        include_subtitles: false,
                    },
                    &VideoEncodingSettings::default(),
                )
                .expect("export mp4");
            assert!(outcome.executed_ffmpeg);

            for (time_ms, frame_idx) in check_points {
                let preview = app
                    .render_timeline_frame(&pid, time_ms, None)
                    .expect("render preview");
                let preview_img =
                    image::load_from_memory_with_format(&preview.bytes, ImageFormat::Png)
                        .expect("decode preview png")
                        .to_rgba8();
                let exp_same = extract_mp4_frame_by_index(&out_mp4, frame_idx);
                let psnr_same = compute_psnr_db(&preview_img, &exp_same);
                let ssim_same = compute_ssim_luma(&preview_img, &exp_same);

                assert!(
                    psnr_same >= 36.0 && ssim_same >= 0.95,
                    "{vid_label}/{case_label} t={time_ms}ms (f{frame_idx}): preview vs export same frame must have PSNR>=36dB & SSIM>=0.95 (got PSNR={psnr_same:.2}dB, SSIM={ssim_same:.4})"
                );
                let psnr_prev = if frame_idx > 0 {
                    let prev_img = extract_mp4_frame_by_index(&out_mp4, frame_idx - 1);
                    let p = compute_psnr_db(&preview_img, &prev_img);
                    if compute_psnr_db(&exp_same, &prev_img) < 30.0 {
                        assert!(
                            psnr_same > p + 5.0,
                            "{vid_label}/{case_label} t={time_ms}ms (f{frame_idx}): must match exact frame (PSNR={psnr_same:.2}dB) over f-1 (PSNR={p:.2}dB)"
                        );
                    }
                    Some(p)
                } else {
                    None
                };
                let exp_next = extract_mp4_frame_by_index(&out_mp4, frame_idx + 1);
                let psnr_next = compute_psnr_db(&preview_img, &exp_next);
                if compute_psnr_db(&exp_same, &exp_next) < 30.0 {
                    assert!(
                        psnr_same > psnr_next + 5.0,
                        "{vid_label}/{case_label} t={time_ms}ms (f{frame_idx}): must match exact frame (PSNR={psnr_same:.2}dB) over f+1 (PSNR={psnr_next:.2}dB)"
                    );
                }
                eprintln!(
                    "[METRICS:378:{vid_label}:{case_label}] t={time_ms}ms f{frame_idx}: same_psnr={psnr_same:.2}dB ssim={ssim_same:.4} prev={psnr_prev:?} next={psnr_next:.2}dB"
                );
            }
        }
    }
}

/// Issue #379: Collecting TWO distinct `.gltf` models (both referencing `data.bin` +
/// `textures/albedo.png` with different byte lengths, geometry, and colors) AND TWO `.obj`
/// models (both referencing `material.mtl` + `textures/diffuse.png`) isolates colliding
/// models into per-model subdirectories so deleting ALL original folders and moving the
/// project leaves `missing_count == 0` and renders every model bit-identically (`PSNR = ∞`).
#[test]
fn scenario_2_issue_379_multi_gltf_and_obj_companion_collision_isolation_on_collect() {
    let dir = ScratchDir::new("379_collect_collision");
    let part_a_dir = dir.path("external/part_a");
    let part_b_dir = dir.path("external/part_b");
    let obj_a_dir = dir.path("external/obj_a");
    let obj_b_dir = dir.path("external/obj_b");
    let proj_dir_a = dir.path("project_before_move");
    let proj_dir_b = dir.path("project_after_move");
    for d in [
        part_a_dir.join("textures"),
        part_b_dir.join("textures"),
        obj_a_dir.join("textures"),
        obj_b_dir.join("textures"),
        proj_dir_a.clone(),
    ] {
        fs::create_dir_all(&d).expect("mkdir");
    }

    // Model A: part_a/scene.gltf -> data.bin (small cube) + textures/albedo.png (red)
    let write_external_gltf = |folder: &Path,
                               pos: &[f32],
                               norm: &[f32],
                               uv: &[f32],
                               idx: &[u16],
                               tex_rgba: [u8; 4]| {
        let mut bin = Vec::new();
        let (p_off, p_len) = push_f32_slice(&mut bin, pos);
        let (n_off, n_len) = push_f32_slice(&mut bin, norm);
        let (u_off, u_len) = push_f32_slice(&mut bin, uv);
        let (i_off, i_len) = push_u16_slice(&mut bin, idx);
        fs::write(folder.join("data.bin"), &bin).expect("write data.bin");

        let tex_img = RgbaImage::from_pixel(16, 16, Rgba(tex_rgba));
        fs::write(
            folder.join("textures/albedo.png"),
            encode_png_bytes(&tex_img),
        )
        .expect("write albedo.png");

        let gltf_json = json!({
            "asset": { "version": "2.0" },
            "scene": 0,
            "scenes": [{ "nodes": [0] }],
            "nodes": [{ "mesh": 0 }],
            "buffers": [{ "uri": "data.bin", "byteLength": bin.len() }],
            "bufferViews": [
                { "buffer": 0, "byteOffset": p_off, "byteLength": p_len },
                { "buffer": 0, "byteOffset": n_off, "byteLength": n_len },
                { "buffer": 0, "byteOffset": u_off, "byteLength": u_len },
                { "buffer": 0, "byteOffset": i_off, "byteLength": i_len }
            ],
            "accessors": [
                { "bufferView": 0, "componentType": 5126, "count": pos.len() / 3, "type": "VEC3" },
                { "bufferView": 1, "componentType": 5126, "count": norm.len() / 3, "type": "VEC3" },
                { "bufferView": 2, "componentType": 5126, "count": uv.len() / 2, "type": "VEC2" },
                { "bufferView": 3, "componentType": 5123, "count": idx.len(), "type": "SCALAR" }
            ],
            "images": [{ "uri": "textures/albedo.png" }],
            "textures": [{ "source": 0 }],
            "materials": [{
                "pbrMetallicRoughness": {
                    "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                    "baseColorTexture": { "index": 0 },
                    "metallicFactor": 0.05,
                    "roughnessFactor": 0.6
                },
                "alphaMode": "OPAQUE"
            }],
            "meshes": [{
                "primitives": [{
                    "attributes": { "POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2 },
                    "indices": 3,
                    "material": 0
                }]
            }]
        });
        let gltf_path = folder.join("scene.gltf");
        fs::write(
            &gltf_path,
            serde_json::to_vec_pretty(&gltf_json).expect("serialize gltf"),
        )
        .expect("write scene.gltf");
        (gltf_path, bin.len())
    };

    let (box_p, box_n, box_u, box_i) = unit_box_geometry_with_uv(0.75);
    let (gltf_a, bin_a_len) = write_external_gltf(
        &part_a_dir,
        &box_p,
        &box_n,
        &box_u,
        &box_i,
        [235, 35, 35, 255],
    );

    let sphere_mesh = create_sphere_mesh(0.85, 20, 14);
    let (sph_p, sph_n, sph_u, sph_i) = mesh_to_gltf_buffers(&sphere_mesh);
    let (gltf_b, bin_b_len) = write_external_gltf(
        &part_b_dir,
        &sph_p,
        &sph_n,
        &sph_u,
        &sph_i,
        [35, 225, 55, 255],
    );
    assert!(
        bin_b_len > bin_a_len * 3,
        "Model B data.bin ({bin_b_len}) must be much larger than Model A data.bin ({bin_a_len}) to trigger exact #379 failure if collided"
    );

    // Also create TWO colliding .obj + material.mtl + textures/diffuse.png bundles
    let write_external_obj = |folder: &Path, tex_rgba: [u8; 4]| {
        let tex_img = RgbaImage::from_pixel(16, 16, Rgba(tex_rgba));
        fs::write(
            folder.join("textures/diffuse.png"),
            encode_png_bytes(&tex_img),
        )
        .expect("write obj diffuse.png");
        fs::write(
            folder.join("material.mtl"),
            "newmtl panel\nKd 1.0 1.0 1.0\nmap_Kd textures/diffuse.png\n",
        )
        .expect("write material.mtl");
        let obj_path = folder.join("prop.obj");
        fs::write(
            &obj_path,
            "mtllib material.mtl\n\
             v -0.8 -0.8 0.0\n\
             v  0.8 -0.8 0.0\n\
             v  0.8  0.8 0.0\n\
             v -0.8  0.8 0.0\n\
             vt 0.0 0.0\n\
             vt 1.0 0.0\n\
             vt 1.0 1.0\n\
             vt 0.0 1.0\n\
             vn 0.0 0.0 1.0\n\
             usemtl panel\n\
             f 1/1/1 2/2/1 3/3/1 4/4/1\n",
        )
        .expect("write prop.obj");
        obj_path
    };
    let obj_a = write_external_obj(&obj_a_dir, [40, 90, 240, 255]); // blue
    let obj_b = write_external_obj(&obj_b_dir, [240, 220, 35, 255]); // yellow

    let app_before = ShitateyaApp::with_in_memory_presets();
    let pid = app_before
        .create_project(
            "Issue 379 Multi Model Collect".to_string(),
            CanvasSpec {
                width: 320,
                height: 240,
                fps: 30,
                background_hex: "#101218".to_string(),
            },
            "scenario",
        )
        .expect("create project")
        .document
        .id;

    // Quadrant placement: TL = red glTF cube, TR = green glTF sphere, BL = blue OBJ, BR = yellow OBJ
    for (name, path, pos) in [
        ("Red Box glTF", &gltf_a, [-1.4_f64, 0.9, 0.0]),
        ("Green Sphere glTF", &gltf_b, [1.4, 0.9, 0.0]),
        ("Blue Quad OBJ", &obj_a, [-1.4, -0.9, 0.0]),
        ("Yellow Quad OBJ", &obj_b, [1.4, -0.9, 0.0]),
    ] {
        app_before
            .add_model3d_layer(
                &pid,
                name.to_string(),
                path.to_string_lossy().into_owned(),
                Model3dLayerSpec {
                    position: pos,
                    scale: [0.65, 0.65, 0.65],
                    camera_position: [0.0, 0.0, 5.2],
                    ..Model3dLayerSpec::default()
                },
                "scenario",
            )
            .expect("add 3d layer");
    }

    let sht_before = proj_dir_a.join("multi_models.sht");
    app_before
        .save_project_to_path(&pid, &sht_before.to_string_lossy())
        .expect("save before collect");

    let before_raw = app_before.render_project_rgba(&pid).expect("render before");
    let before_img =
        RgbaImage::from_raw(before_raw.width, before_raw.height, before_raw.rgba8).expect("rgba");

    let report = app_before
        .collect_project_assets(&pid, "scenario")
        .expect("collect project assets");
    assert!(
        report.missing.is_empty(),
        "collect_project_assets must find all companions: {:?}",
        report.missing
    );

    // Move entire project folder & delete ALL original external folders!
    fs::rename(&proj_dir_a, &proj_dir_b).expect("move project dir");
    fs::remove_dir_all(dir.path("external")).expect("delete original external dir");

    let app_after = ShitateyaApp::with_in_memory_presets();
    let reopened = app_after
        .open_project_from_path(
            &proj_dir_b.join("multi_models.sht").to_string_lossy(),
            "scenario",
        )
        .expect("reopen moved project");
    let missing = app_after
        .list_missing_assets(&reopened.document.id)
        .expect("list missing assets");
    assert_eq!(
        missing.len(),
        0,
        "reopened project must report 0 missing assets after deleting originals: {missing:?}"
    );

    let after_raw = app_after
        .render_project_rgba(&reopened.document.id)
        .expect("render reopened project without buffer length or texture collision error");
    let after_img =
        RgbaImage::from_raw(after_raw.width, after_raw.height, after_raw.rgba8).expect("rgba");
    let psnr = compute_psnr_db(&before_img, &after_img);
    assert!(
        psnr.is_infinite(),
        "reopened multi-model render must be bit-identical to pre-collect render (PSNR={psnr:.2}dB)"
    );

    // Verify all 4 quadrants kept their distinct colors (no texture or buffer mix-up!)
    let tl = mean_rgb_in_rect(&after_img, 65, 115, 45, 95);
    let tr = mean_rgb_in_rect(&after_img, 205, 255, 45, 95);
    let bl = mean_rgb_in_rect(&after_img, 65, 115, 145, 195);
    let br = mean_rgb_in_rect(&after_img, 205, 255, 145, 195);
    assert!(
        tl[0] > tl[1] + 80.0 && tl[0] > tl[2] + 80.0,
        "TL glTF A must stay vivid red: {tl:.1?}"
    );
    assert!(
        tr[1] > tr[0] + 80.0 && tr[1] > tr[2] + 60.0,
        "TR glTF B must stay vivid green: {tr:.1?}"
    );
    assert!(
        bl[2] > bl[0] + 80.0 && bl[2] > bl[1] + 60.0,
        "BL OBJ A must stay vivid blue: {bl:.1?}"
    );
    assert!(
        br[0] > br[2] + 80.0 && br[1] > br[2] + 70.0,
        "BR OBJ B must stay vivid yellow: {br:.1?}"
    );
    eprintln!(
        "[METRICS:379:multi_collect] missing=0 psnr={psnr:?}dB tl_red={tl:.1?} tr_green={tr:.1?} bl_blue={bl:.1?} br_yellow={br:.1?}"
    );
}

/// Issue #380: glTF 2.0 `emissiveTexture` multiplies `emissiveFactor` channel-by-channel
/// (sRGB -> linear) for both external `.gltf` and embedded `.glb` textures: lit texels glow
/// vividly in their emissive color while black emissive texels preserve dark shaded base color
/// with zero pure-white blowout.
#[test]
fn scenario_3_issue_380_gltf_emissive_texture_selective_glow_without_white_blowout() {
    let dir = ScratchDir::new("380_emissive_texture");
    let gltf_dir = dir.path("neon_panel");
    fs::create_dir_all(&gltf_dir).expect("mkdir");

    // Base color: dark navy (20, 30, 50)
    let base_img = RgbaImage::from_pixel(64, 64, Rgba([20, 30, 50, 255]));
    let base_png = encode_png_bytes(&base_img);

    // Emissive texture: bright red center (255, 20, 20) in 20..44 x 20..44, pure black (0, 0, 0) outside
    let mut emissive_img = RgbaImage::from_pixel(64, 64, Rgba([0, 0, 0, 255]));
    for y in 20..44 {
        for x in 20..44 {
            emissive_img.put_pixel(x, y, Rgba([255, 20, 20, 255]));
        }
    }
    let emissive_png = encode_png_bytes(&emissive_img);

    let (pos, norm, uv, idx) = front_quad_geometry(1.1);
    let mut geom_bin = Vec::new();
    let (p_off, p_len) = push_f32_slice(&mut geom_bin, &pos);
    let (n_off, n_len) = push_f32_slice(&mut geom_bin, &norm);
    let (u_off, u_len) = push_f32_slice(&mut geom_bin, &uv);
    let (i_off, i_len) = push_u16_slice(&mut geom_bin, &idx);

    // 1) External .gltf variant
    fs::write(gltf_dir.join("panel.bin"), &geom_bin).expect("write panel.bin");
    fs::write(gltf_dir.join("base.png"), &base_png).expect("write base.png");
    fs::write(gltf_dir.join("emissive.png"), &emissive_png).expect("write emissive.png");
    let gltf_doc = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": [{ "mesh": 0 }],
        "buffers": [{ "uri": "panel.bin", "byteLength": geom_bin.len() }],
        "bufferViews": [
            { "buffer": 0, "byteOffset": p_off, "byteLength": p_len },
            { "buffer": 0, "byteOffset": n_off, "byteLength": n_len },
            { "buffer": 0, "byteOffset": u_off, "byteLength": u_len },
            { "buffer": 0, "byteOffset": i_off, "byteLength": i_len }
        ],
        "accessors": [
            { "bufferView": 0, "componentType": 5126, "count": 4, "type": "VEC3" },
            { "bufferView": 1, "componentType": 5126, "count": 4, "type": "VEC3" },
            { "bufferView": 2, "componentType": 5126, "count": 4, "type": "VEC2" },
            { "bufferView": 3, "componentType": 5123, "count": 6, "type": "SCALAR" }
        ],
        "images": [
            { "uri": "base.png" },
            { "uri": "emissive.png" }
        ],
        "textures": [
            { "source": 0 },
            { "source": 1 }
        ],
        "materials": [{
            "pbrMetallicRoughness": {
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "baseColorTexture": { "index": 0 },
                "metallicFactor": 0.0,
                "roughnessFactor": 0.8
            },
            "emissiveFactor": [1.0, 1.0, 1.0],
            "emissiveTexture": { "index": 1 },
            "alphaMode": "OPAQUE"
        }],
        "meshes": [{
            "primitives": [{
                "attributes": { "POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2 },
                "indices": 3,
                "material": 0
            }]
        }]
    });
    let gltf_path = gltf_dir.join("neon_panel.gltf");
    fs::write(
        &gltf_path,
        serde_json::to_vec_pretty(&gltf_doc).expect("json"),
    )
    .expect("write gltf");

    // 2) Embedded .glb variant (images stored in bufferViews)
    let mut glb_bin = geom_bin.clone();
    let (base_off, base_len) = push_bytes_aligned(&mut glb_bin, &base_png);
    let (em_off, em_len) = push_bytes_aligned(&mut glb_bin, &emissive_png);
    let glb_doc = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": [{ "mesh": 0 }],
        "buffers": [{ "byteLength": glb_bin.len() }],
        "bufferViews": [
            { "buffer": 0, "byteOffset": p_off, "byteLength": p_len },
            { "buffer": 0, "byteOffset": n_off, "byteLength": n_len },
            { "buffer": 0, "byteOffset": u_off, "byteLength": u_len },
            { "buffer": 0, "byteOffset": i_off, "byteLength": i_len },
            { "buffer": 0, "byteOffset": base_off, "byteLength": base_len },
            { "buffer": 0, "byteOffset": em_off, "byteLength": em_len }
        ],
        "accessors": [
            { "bufferView": 0, "componentType": 5126, "count": 4, "type": "VEC3" },
            { "bufferView": 1, "componentType": 5126, "count": 4, "type": "VEC3" },
            { "bufferView": 2, "componentType": 5126, "count": 4, "type": "VEC2" },
            { "bufferView": 3, "componentType": 5123, "count": 6, "type": "SCALAR" }
        ],
        "images": [
            { "bufferView": 4, "mimeType": "image/png" },
            { "bufferView": 5, "mimeType": "image/png" }
        ],
        "textures": [
            { "source": 0 },
            { "source": 1 }
        ],
        "materials": [{
            "pbrMetallicRoughness": {
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "baseColorTexture": { "index": 0 },
                "metallicFactor": 0.0,
                "roughnessFactor": 0.8
            },
            "emissiveFactor": [1.0, 1.0, 1.0],
            "emissiveTexture": { "index": 1 },
            "alphaMode": "OPAQUE"
        }],
        "meshes": [{
            "primitives": [{
                "attributes": { "POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2 },
                "indices": 3,
                "material": 0
            }]
        }]
    });
    let glb_path = dir.path("neon_panel.glb");
    fs::write(&glb_path, build_glb(&glb_doc, &glb_bin)).expect("write glb");

    for (label, model_path) in [("external_gltf", &gltf_path), ("embedded_glb", &glb_path)] {
        let app = ShitateyaApp::with_in_memory_presets();
        let pid = app
            .create_project(
                format!("Issue 380 {label}"),
                CanvasSpec {
                    width: 256,
                    height: 256,
                    fps: 30,
                    background_hex: "#08080c".to_string(),
                },
                "scenario",
            )
            .expect("create project")
            .document
            .id;
        app.add_model3d_layer(
            &pid,
            "Neon Sign".to_string(),
            model_path.to_string_lossy().into_owned(),
            Model3dLayerSpec {
                camera_position: [0.0, 0.0, 3.6],
                ..Model3dLayerSpec::default()
            },
            "scenario",
        )
        .expect("add neon layer");

        let rendered = app.render_project_rgba(&pid).expect("render neon panel");
        let img =
            RgbaImage::from_raw(rendered.width, rendered.height, rendered.rgba8).expect("rgba");

        let center = mean_rgb_in_rect(&img, 114, 142, 114, 142);
        let border = mean_rgb_in_rect(&img, 76, 92, 114, 142);

        assert!(
            center[0] > 220.0 && center[1] < 80.0 && center[2] < 85.0,
            "{label}: lit emissiveTexture center must glow vivid red without white blowout, got {center:.1?}"
        );
        assert!(
            border[0] < 75.0 && border[1] < 85.0 && border[2] < 115.0,
            "{label}: black emissiveTexture border must preserve dark navy panel (NO white blowout), got {border:.1?}"
        );
        eprintln!(
            "[METRICS:380:{label}] center_lit_red={center:.1?} border_dark_navy={border:.1?}"
        );
    }
}

/// Issue #381: glTF 2.0 `alphaMode: "OPAQUE"` MUST force `alpha = 1.0` and write to the
/// Z-buffer regardless of `baseColorTexture` alpha (`A=50`) or `baseColorFactor[3]` (`0.25`),
/// showing zero bright-green background bleed and zero diagonal face-sorting seam, while
/// `MASK` and `BLEND` modes remain fully functional.
#[test]
fn scenario_4_issue_381_gltf_opaque_alpha_mode_ignores_texture_alpha_and_writes_depth() {
    let dir = ScratchDir::new("381_opaque_alpha");

    // Semi-transparent red texture RGBA=(240, 40, 40, 50)
    let semi_red_tex = RgbaImage::from_pixel(16, 16, Rgba([240, 40, 40, 50]));
    let semi_red_png = encode_png_bytes(&semi_red_tex);

    let (pos, norm, uv, idx) = unit_box_geometry_with_uv(0.95);
    let mut bin = Vec::new();
    let (p_off, p_len) = push_f32_slice(&mut bin, &pos);
    let (n_off, n_len) = push_f32_slice(&mut bin, &norm);
    let (u_off, u_len) = push_f32_slice(&mut bin, &uv);
    let (i_off, i_len) = push_u16_slice(&mut bin, &idx);
    let (t_off, t_len) = push_bytes_aligned(&mut bin, &semi_red_png);

    let make_cube_glb = |alpha_mode: &str, alpha_cutoff: Option<f32>, factor_a: f32| -> Vec<u8> {
        let mut mat = json!({
            "pbrMetallicRoughness": {
                "baseColorFactor": [1.0, 1.0, 1.0, factor_a],
                "baseColorTexture": { "index": 0 },
                "metallicFactor": 0.05,
                "roughnessFactor": 0.65
            },
            "alphaMode": alpha_mode,
            "doubleSided": true
        });
        if let Some(c) = alpha_cutoff {
            mat["alphaCutoff"] = json!(c);
        }
        let doc = json!({
            "asset": { "version": "2.0" },
            "scene": 0,
            "scenes": [{ "nodes": [0] }],
            "nodes": [{ "mesh": 0 }],
            "buffers": [{ "byteLength": bin.len() }],
            "bufferViews": [
                { "buffer": 0, "byteOffset": p_off, "byteLength": p_len },
                { "buffer": 0, "byteOffset": n_off, "byteLength": n_len },
                { "buffer": 0, "byteOffset": u_off, "byteLength": u_len },
                { "buffer": 0, "byteOffset": i_off, "byteLength": i_len },
                { "buffer": 0, "byteOffset": t_off, "byteLength": t_len }
            ],
            "accessors": [
                { "bufferView": 0, "componentType": 5126, "count": pos.len() / 3, "type": "VEC3" },
                { "bufferView": 1, "componentType": 5126, "count": norm.len() / 3, "type": "VEC3" },
                { "bufferView": 2, "componentType": 5126, "count": uv.len() / 2, "type": "VEC2" },
                { "bufferView": 3, "componentType": 5123, "count": idx.len(), "type": "SCALAR" }
            ],
            "images": [{ "bufferView": 4, "mimeType": "image/png" }],
            "textures": [{ "source": 0 }],
            "materials": [mat],
            "meshes": [{
                "primitives": [{
                    "attributes": { "POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2 },
                    "indices": 3,
                    "material": 0
                }]
            }]
        });
        build_glb(&doc, &bin)
    };

    let opaque_glb = dir.path("opaque_cube.glb");
    fs::write(&opaque_glb, make_cube_glb("OPAQUE", None, 0.25)).expect("write opaque glb");
    let blend_glb = dir.path("blend_cube.glb");
    fs::write(&blend_glb, make_cube_glb("BLEND", None, 1.0)).expect("write blend glb");

    // 1) OPAQUE cube over bright green #00ff00 background -> ZERO green leak & clean front face!
    let app = ShitateyaApp::with_in_memory_presets();
    let pid_opaque = app
        .create_project(
            "Issue 381 OPAQUE Cube".to_string(),
            CanvasSpec {
                width: 256,
                height: 256,
                fps: 30,
                background_hex: "#00ff00".to_string(),
            },
            "scenario",
        )
        .expect("create opaque project")
        .document
        .id;
    app.add_model3d_layer(
        &pid_opaque,
        "Opaque Red Cube".to_string(),
        opaque_glb.to_string_lossy().into_owned(),
        Model3dLayerSpec {
            rotation_deg: [12.0, 22.0, 0.0],
            camera_position: [0.0, 0.0, 4.0],
            ..Model3dLayerSpec::default()
        },
        "scenario",
    )
    .expect("add opaque cube");
    let opaque_raw = app
        .render_project_rgba(&pid_opaque)
        .expect("render opaque cube");
    let opaque_img =
        RgbaImage::from_raw(opaque_raw.width, opaque_raw.height, opaque_raw.rgba8).expect("rgba");

    let center_px = opaque_img.get_pixel(128, 128);
    assert!(
        center_px[0] > 150 && center_px[1] < 60 && center_px[2] < 60 && center_px[3] == 255,
        "OPAQUE cube center over #00ff00 must have zero green bleed (expected R>150, G<60, B<60, A=255), got {:?}",
        center_px.0
    );
    // Check both halves of the front face across the diagonal to confirm no back-face Z-seam!
    let upper_left_face = mean_rgb_in_rect(&opaque_img, 108, 120, 108, 120);
    let lower_right_face = mean_rgb_in_rect(&opaque_img, 136, 148, 136, 148);
    assert!(
        upper_left_face[1] < 60.0 && lower_right_face[1] < 60.0,
        "Neither triangle on the OPAQUE front face may bleed green or show a back-face seam: ul={upper_left_face:.1?}, lr={lower_right_face:.1?}"
    );
    // Corner background itself must still be bright green
    let corner_px = opaque_img.get_pixel(8, 8);
    assert_eq!(corner_px.0, [0, 255, 0, 255]);

    // 2) BLEND cube with the same A=50 texture MUST still let green background bleed through!
    let pid_blend = app
        .create_project(
            "Issue 381 BLEND Cube".to_string(),
            CanvasSpec {
                width: 256,
                height: 256,
                fps: 30,
                background_hex: "#00ff00".to_string(),
            },
            "scenario",
        )
        .expect("create blend project")
        .document
        .id;
    app.add_model3d_layer(
        &pid_blend,
        "Translucent Red Cube".to_string(),
        blend_glb.to_string_lossy().into_owned(),
        Model3dLayerSpec {
            rotation_deg: [12.0, 22.0, 0.0],
            camera_position: [0.0, 0.0, 4.0],
            ..Model3dLayerSpec::default()
        },
        "scenario",
    )
    .expect("add blend cube");
    let blend_raw = app
        .render_project_rgba(&pid_blend)
        .expect("render blend cube");
    let blend_img =
        RgbaImage::from_raw(blend_raw.width, blend_raw.height, blend_raw.rgba8).expect("rgba");
    let blend_center = blend_img.get_pixel(128, 128);
    assert!(
        blend_center[1] > 120,
        "BLEND cube with A=50 texture must remain translucent over green background, got {:?}",
        blend_center.0
    );

    // 3) MASK (alphaCutoff=0.5) with A=50 (~0.196 < 0.5) must discard fragments (reveal green)!
    let mask_glb = dir.path("mask_cube.glb");
    fs::write(&mask_glb, make_cube_glb("MASK", Some(0.5), 1.0)).expect("write mask glb");
    let pid_mask = app
        .create_project(
            "Issue 381 MASK Cube".to_string(),
            CanvasSpec {
                width: 256,
                height: 256,
                fps: 30,
                background_hex: "#00ff00".to_string(),
            },
            "scenario",
        )
        .expect("create mask project")
        .document
        .id;
    app.add_model3d_layer(
        &pid_mask,
        "Masked Cube".to_string(),
        mask_glb.to_string_lossy().into_owned(),
        Model3dLayerSpec {
            camera_position: [0.0, 0.0, 4.0],
            ..Model3dLayerSpec::default()
        },
        "scenario",
    )
    .expect("add mask cube");
    let mask_raw = app
        .render_project_rgba(&pid_mask)
        .expect("render mask cube");
    let mask_img =
        RgbaImage::from_raw(mask_raw.width, mask_raw.height, mask_raw.rgba8).expect("rgba");
    assert_eq!(
        mask_img.get_pixel(128, 128).0,
        [0, 255, 0, 255],
        "MASK cutoff 0.5 must discard A=50 texels cleanly"
    );

    eprintln!(
        "[METRICS:381:alpha_mode] opaque_center={:?} ul={upper_left_face:.1?} lr={lower_right_face:.1?} blend_center={:?} mask_center={:?}",
        center_px.0,
        blend_center.0,
        mask_img.get_pixel(128, 128).0
    );
}
