//! 利用者シナリオ: real-video-qa-v6 で検出された 2 件の実素材描画不具合の修正検証（Issue #337 / #338）
//!
//! 1. Issue #337:
//!    実 JPEG 写真 2 枚（1280×720 / 30fps、0〜2000ms と 2000〜4000ms）のつなぎ目に
//!    長さ 800ms・強度 1.0 の `FilmBurn` / `LightLeak` / `GlitchRgb` を設定し、
//!    確認用静止画と書き出し MP4 を同一フレーム番号（`select=eq(n,N)`）で比較したとき、
//!    - 切替終了境界ちょうど（frame 84 / 2800ms）で書き出し側だけ 1 コマ残留せず
//!      `PSNR >= 35.0 dB` かつ `SSIM >= 0.95` で一致すること
//!    - `FilmBurn` / `LightLeak` の前半・中間・後半（2400ms / 2600ms / 2767ms）の
//!      全時間帯で `PSNR >= 32.0 dB` かつ `SSIM >= 0.92` を満たすこと
//!
//! 2. Issue #338:
//!    3 種の異なる glTF 2.0 マテリアル（金色・青色・赤色、`pbrMetallicRoughness.baseColorFactor` +
//!    異なる metallic/roughness）を持つ `.glb` モデルを Photo レイヤーおよび Timeline 回転クリップへ
//!    既定設定（単色上書きなし）で配置したとき、
//!    - 灰色の単色に潰れず金色・青色・赤色の 3 領域が鮮明に塗り分けられること
//!    - 明示的に `base_color_hex` を指定したときは単色上書きが機能すること
//!    - Timeline の確認画面と書き出し MP4 の両方で多色塗り分けが保たれ `PSNR >= 30.0 dB` で一致すること
//!    - `COLOR_0` 頂点カラー、埋め込み PNG `baseColorTexture`、および `.obj` + `.mtl` の `Kd` 色も保たれること

use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::{CanvasSpec, Model3dLayerPatch, Model3dLayerSpec};
use shitateya_core::features::timeline::adapters::{
    FfmpegVideoExporter, InMemoryTimelineRepository, RealTimelineFrameRenderer,
};
use shitateya_core::features::timeline::application::flows::TimelineFlows;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, EasingKind,
    Model3dClipSpec, Model3dTransformKeyframeSpec, StyledTransitionSpec, TimelineClip,
    TransitionStyle, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_qa_v6_337_338_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create scenario temp dir");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

/// 実カメラ写真に近い暖色系風景 JPEG（FFmpeg が full-range `yuvj420p` としてデコード）。
fn save_real_like_jpeg_a(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    let wf = f64::from(width.max(1));
    let hf = f64::from(height.max(1));
    for y in 0..height {
        let ny = f64::from(y) / hf;
        for x in 0..width {
            let nx = f64::from(x) / wf;
            let wave = ((nx * 12.0).sin() * (ny * 8.0).cos()) * 14.0;
            let r = 135.0 + 70.0 * (1.0 - ny) + 25.0 * nx + wave;
            let g = 86.0 + 48.0 * (1.0 - (ny - 0.35).abs()) + 18.0 * (1.0 - nx);
            let b = 58.0 + 76.0 * ny + 24.0 * (1.0 - nx);
            img.put_pixel(
                x,
                y,
                Rgba([
                    r.clamp(16.0, 242.0).round() as u8,
                    g.clamp(16.0, 242.0).round() as u8,
                    b.clamp(16.0, 242.0).round() as u8,
                    255,
                ]),
            );
        }
    }
    image::DynamicImage::ImageRgba8(img)
        .to_rgb8()
        .save_with_format(path, ImageFormat::Jpeg)
        .expect("save JPEG photo A");
}

/// 実カメラ写真に近い街並み／自然系 JPEG（平均 RGB ≈ [114, 88, 69] の実写分布を再現）。
fn save_real_like_jpeg_b(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    let wf = f64::from(width.max(1));
    let hf = f64::from(height.max(1));
    for y in 0..height {
        let ny = f64::from(y) / hf;
        for x in 0..width {
            let nx = f64::from(x) / wf;
            let detail = ((nx * 16.0 - ny * 10.0).cos()) * 14.0;
            let r = 72.0 + 82.0 * nx + 24.0 * (1.0 - ny) + detail * 0.5;
            let g = 58.0 + 56.0 * (1.0 - ny) + 26.0 * nx + detail * 0.4;
            let b = 44.0 + 54.0 * ny + 28.0 * (1.0 - nx) + detail * 0.3;
            img.put_pixel(
                x,
                y,
                Rgba([
                    r.clamp(14.0, 240.0).round() as u8,
                    g.clamp(14.0, 240.0).round() as u8,
                    b.clamp(14.0, 240.0).round() as u8,
                    255,
                ]),
            );
        }
    }
    image::DynamicImage::ImageRgba8(img)
        .to_rgb8()
        .save_with_format(path, ImageFormat::Jpeg)
        .expect("save JPEG photo B");
}

fn make_clip(id: &str, name: &str, path: &Path, start_ms: u32, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: path.to_string_lossy().to_string(),
        start_ms,
        duration_ms,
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
    }
}

fn extract_mp4_frame_by_index(mp4_path: &Path, frame_idx: u32) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg binary");
    let output = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-i",
            mp4_path.to_str().expect("mp4 path utf8"),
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
        .expect("run ffmpeg exact frame extraction");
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
        99.0
    } else {
        10.0 * (255.0_f64 * 255.0 / mse).log10()
    }
}

fn compute_ssim_luma(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let (w, h) = a.dimensions();
    let luma = |img: &RgbaImage| -> Vec<f64> {
        img.pixels()
            .map(|p| 0.299 * f64::from(p[0]) + 0.587 * f64::from(p[1]) + 0.114 * f64::from(p[2]))
            .collect()
    };
    let la = luma(a);
    let lb = luma(b);
    let c1 = (0.01_f64 * 255.0).powi(2);
    let c2 = (0.03_f64 * 255.0).powi(2);

    let block = 8_usize;
    let wu = w as usize;
    let hu = h as usize;
    let mut ssim_sum = 0.0_f64;
    let mut blocks = 0_u64;
    for by in (0..hu).step_by(block) {
        let y_end = (by + block).min(hu);
        for bx in (0..wu).step_by(block) {
            let x_end = (bx + block).min(wu);
            let mut n = 0.0_f64;
            let mut sum_a = 0.0_f64;
            let mut sum_b = 0.0_f64;
            for y in by..y_end {
                let row = y * wu;
                for x in bx..x_end {
                    sum_a += la[row + x];
                    sum_b += lb[row + x];
                    n += 1.0;
                }
            }
            let mu_a = sum_a / n;
            let mu_b = sum_b / n;
            let mut var_a = 0.0_f64;
            let mut var_b = 0.0_f64;
            let mut cov = 0.0_f64;
            for y in by..y_end {
                let row = y * wu;
                for x in bx..x_end {
                    let da = la[row + x] - mu_a;
                    let db = lb[row + x] - mu_b;
                    var_a += da * da;
                    var_b += db * db;
                    cov += da * db;
                }
            }
            var_a /= n;
            var_b /= n;
            cov /= n;
            let num = (2.0 * mu_a * mu_b + c1) * (2.0 * cov + c2);
            let den = (mu_a * mu_a + mu_b * mu_b + c1) * (var_a + var_b + c2);
            ssim_sum += num / den;
            blocks += 1;
        }
    }
    ssim_sum / blocks.max(1) as f64
}

fn mean_rgb(img: &RgbaImage) -> [f64; 3] {
    let mut sum = [0.0_f64; 3];
    let n = (img.width() as usize * img.height() as usize).max(1) as f64;
    for px in img.pixels() {
        sum[0] += f64::from(px[0]);
        sum[1] += f64::from(px[1]);
        sum[2] += f64::from(px[2]);
    }
    [sum[0] / n, sum[1] / n, sum[2] / n]
}

fn mean_opaque_rgb_in_rect(
    img: &RgbaImage,
    x0: u32,
    x1: u32,
    y0: u32,
    y1: u32,
    bg_ref: [u8; 3],
) -> ([f64; 3], usize) {
    let mut sum = [0.0_f64; 3];
    let mut count = 0_usize;
    for y in y0..y1.min(img.height()) {
        for x in x0..x1.min(img.width()) {
            let px = img.get_pixel(x, y);
            let diff = (i32::from(px[0]) - i32::from(bg_ref[0])).abs()
                + (i32::from(px[1]) - i32::from(bg_ref[1])).abs()
                + (i32::from(px[2]) - i32::from(bg_ref[2])).abs();
            if px[3] > 200 && diff > 25 {
                sum[0] += f64::from(px[0]);
                sum[1] += f64::from(px[1]);
                sum[2] += f64::from(px[2]);
                count += 1;
            }
        }
    }
    if count == 0 {
        ([0.0; 3], 0)
    } else {
        let c = count as f64;
        ([sum[0] / c, sum[1] / c, sum[2] / c], count)
    }
}

/// Issue #337:
/// 実 JPEG 写真 2 枚間の `FilmBurn` / `LightLeak` / `GlitchRgb`（800ms, intensity=1.0）で、
/// 終了境界フレーム（frame 84 / 2800ms）の 1 コマ残留ゼロと、
/// 切替後半（2400ms / 2600ms / 2767ms）の色味・輝度一致（PSNR >= 32 dB, SSIM >= 0.92）を検証する。
#[test]
fn scenario_issue_337_styled_transitions_half_open_boundary_and_late_half_color_parity_on_real_jpegs(
) {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let dir = TempDir::new("issue337_jpegs");
    let width = 1280_u32;
    let height = 720_u32;
    let fps = 30_u32;

    let photo_a = dir.path("photo_a.jpg");
    let photo_b = dir.path("photo_b.jpg");
    save_real_like_jpeg_a(&photo_a, width, height);
    save_real_like_jpeg_b(&photo_b, width, height);

    let styles = [
        TransitionStyle::FilmBurn,
        TransitionStyle::LightLeak,
        TransitionStyle::GlitchRgb,
    ];

    for style in styles {
        let repo = InMemoryTimelineRepository::default();
        let exporter = FfmpegVideoExporter;
        let renderer = RealTimelineFrameRenderer;
        let flows = TimelineFlows::new(&repo, &exporter, &renderer);

        let pid = format!("proj_337_{}", style.key());
        flows
            .initialize_timeline(pid.clone(), width, height, fps)
            .expect("init timeline");
        flows
            .add_clip(
                &pid,
                "v1",
                make_clip("clip_a", "Photo A", &photo_a, 0, 2_000),
                ClipPlacementMode::Append,
            )
            .expect("add clip A");
        flows
            .add_clip(
                &pid,
                "v1",
                make_clip("clip_b", "Photo B", &photo_b, 2_000, 2_000),
                ClipPlacementMode::Append,
            )
            .expect("add clip B");

        let mut tr = StyledTransitionSpec::new("clip_b", style, 800);
        tr.intensity = 1.0;
        flows
            .set_styled_transition(&pid, tr)
            .expect("set styled transition");

        let mp4_path = dir.path(&format!("out_{}.mp4", style.key()));
        let outcome = flows
            .export_video(
                &pid,
                &VideoExportSpec {
                    output_path: mp4_path.to_string_lossy().to_string(),
                    width,
                    height,
                    fps,
                    mix_preset: AudioMixPreset::FullMix,
                    include_subtitles: false,
                },
            )
            .expect("export styled transition mp4");
        assert!(outcome.executed_ffmpeg);

        // (frame_idx, time_ms, label)
        let checkpoints: [(u32, u32, &str); 6] = [
            (60, 2_000, "start"),
            (72, 2_400, "mid_50pct"),
            (78, 2_600, "late_75pct"),
            (83, 2_767, "late_95pct"),
            (84, 2_800, "exact_end_boundary"),
            (85, 2_833, "post_end"),
        ];

        for (frame_idx, time_ms, label) in checkpoints {
            let preview_raw = flows
                .render_timeline_frame(&pid, time_ms, None, "#000000".to_string())
                .expect("render preview frame");
            let preview_img = image::load_from_memory(&preview_raw.bytes)
                .expect("decode preview png")
                .to_rgba8();
            let export_img = extract_mp4_frame_by_index(&mp4_path, frame_idx);

            let psnr = compute_psnr_db(&preview_img, &export_img);
            let ssim = compute_ssim_luma(&preview_img, &export_img);
            let prev_rgb = mean_rgb(&preview_img);
            let exp_rgb = mean_rgb(&export_img);

            eprintln!(
                "[#337 {}] f={frame_idx} t={time_ms}ms ({label}): PSNR={psnr:.2} dB, SSIM={ssim:.4}, prev={prev_rgb:.1?}, exp={exp_rgb:.1?}",
                style.key()
            );

            if frame_idx == 84 || frame_idx == 85 {
                assert!(
                    psnr >= 35.0 && ssim >= 0.95,
                    "{} boundary frame {frame_idx} ({time_ms}ms / {label}) must NOT flash: PSNR={psnr:.2} dB (need >= 35), SSIM={ssim:.4} (need >= 0.95), prev={prev_rgb:.1?}, exp={exp_rgb:.1?}",
                    style.key()
                );
                for ch in 0..3 {
                    let drift = (prev_rgb[ch] - exp_rgb[ch]).abs();
                    assert!(
                        drift < 3.0,
                        "{} boundary frame {frame_idx} channel {ch} drift {drift:.2} too large (prev={prev_rgb:.1?}, exp={exp_rgb:.1?})",
                        style.key()
                    );
                }
            } else if matches!(
                style,
                TransitionStyle::FilmBurn | TransitionStyle::LightLeak
            ) {
                assert!(
                    psnr >= 32.0 && ssim >= 0.92,
                    "{} at {label} ({time_ms}ms) color parity below target: PSNR={psnr:.2} dB (need >= 32.0), SSIM={ssim:.4} (need >= 0.92), prev={prev_rgb:.1?}, exp={exp_rgb:.1?}",
                    style.key()
                );
            } else {
                assert!(
                    psnr >= 28.0 && ssim >= 0.88,
                    "{} at {label} ({time_ms}ms) parity below target: PSNR={psnr:.2} dB, SSIM={ssim:.4}",
                    style.key()
                );
            }
        }
    }
}

/// Builds a 3-material glTF 2.0 `.glb` with 3 side-by-side boxes facing +Z:
/// - Left  (`x: -1.65..-0.65`): Gold  `[0.95, 0.78, 0.20, 1.0]` (`metallicFactor: 0.85, roughnessFactor: 0.25`)
/// - Center(`x: -0.50..+0.50`): Blue  `[0.15, 0.45, 0.92, 1.0]` (`metallicFactor: 0.20, roughnessFactor: 0.35`)
/// - Right (`x: +0.65..+1.65`): Red   `[0.90, 0.20, 0.22, 1.0]` (`metallicFactor: 0.10, roughnessFactor: 0.40`)
fn build_three_material_glb() -> Vec<u8> {
    let mut bin = Vec::new();
    let mut buffer_views = Vec::new();
    let mut accessors = Vec::new();
    let mut primitives = Vec::new();

    let parts: [([f32; 3], [f32; 3], usize); 3] = [
        ([-1.65, -0.75, -0.35], [-0.65, 0.75, 0.35], 0), // Gold (left)
        ([-0.50, -0.75, -0.35], [0.50, 0.75, 0.35], 1),  // Blue (center)
        ([0.65, -0.75, -0.35], [1.65, 0.75, 0.35], 2),   // Red  (right)
    ];

    for (min, max, mat_idx) in parts {
        let [x0, y0, z0] = min;
        let [x1, y1, z1] = max;
        let positions: [[f32; 3]; 8] = [
            [x0, y0, z1],
            [x1, y0, z1],
            [x1, y1, z1],
            [x0, y1, z1],
            [x0, y0, z0],
            [x1, y0, z0],
            [x1, y1, z0],
            [x0, y1, z0],
        ];
        let indices: [u16; 36] = [
            0, 1, 2, 0, 2, 3, // +Z front
            5, 4, 7, 5, 7, 6, // -Z back
            4, 0, 3, 4, 3, 7, // -X left
            1, 5, 6, 1, 6, 2, // +X right
            3, 2, 6, 3, 6, 7, // +Y top
            4, 5, 1, 4, 1, 0, // -Y bottom
        ];

        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }
        let pos_off = bin.len();
        for p in positions {
            for c in p {
                bin.extend_from_slice(&c.to_le_bytes());
            }
        }
        let pos_len = bin.len() - pos_off;

        let idx_off = bin.len();
        for idx in indices {
            bin.extend_from_slice(&idx.to_le_bytes());
        }
        let idx_len = bin.len() - idx_off;
        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }

        let pos_bv = buffer_views.len();
        buffer_views.push(format!(
            r#"{{"buffer":0,"byteOffset":{pos_off},"byteLength":{pos_len}}}"#
        ));
        let idx_bv = buffer_views.len();
        buffer_views.push(format!(
            r#"{{"buffer":0,"byteOffset":{idx_off},"byteLength":{idx_len}}}"#
        ));

        let pos_acc = accessors.len();
        accessors.push(format!(
            r#"{{"bufferView":{pos_bv},"componentType":5126,"count":8,"type":"VEC3"}}"#
        ));
        let idx_acc = accessors.len();
        accessors.push(format!(
            r#"{{"bufferView":{idx_bv},"componentType":5123,"count":36,"type":"SCALAR"}}"#
        ));

        primitives.push(format!(
            r#"{{"attributes":{{"POSITION":{pos_acc}}},"indices":{idx_acc},"mode":4,"material":{mat_idx}}}"#
        ));
    }

    let json = format!(
        r#"{{
            "asset":{{"version":"2.0"}},
            "scene":0,
            "scenes":[{{"nodes":[0]}}],
            "nodes":[{{"mesh":0}}],
            "materials":[
                {{"name":"Gold","pbrMetallicRoughness":{{"baseColorFactor":[0.95,0.78,0.20,1.0],"metallicFactor":0.85,"roughnessFactor":0.25}}}},
                {{"name":"Blue","pbrMetallicRoughness":{{"baseColorFactor":[0.15,0.45,0.92,1.0],"metallicFactor":0.20,"roughnessFactor":0.35}}}},
                {{"name":"Red","pbrMetallicRoughness":{{"baseColorFactor":[0.90,0.20,0.22,1.0],"metallicFactor":0.10,"roughnessFactor":0.40}}}}
            ],
            "meshes":[{{"name":"TriColorTrophy","primitives":[{}]}}],
            "buffers":[{{"byteLength":{}}}],
            "bufferViews":[{}],
            "accessors":[{}]
        }}"#,
        primitives.join(","),
        bin.len(),
        buffer_views.join(","),
        accessors.join(","),
    );

    pack_glb(&json, &bin)
}

/// Builds a glTF 2.0 `.glb` quad with `COLOR_0` vertex colors (left vivid magenta, right vivid cyan)
/// OR an embedded 2x2 PNG `baseColorTexture` (top vivid yellow, bottom vivid purple).
fn build_vertex_color_and_textured_glb(use_embedded_texture: bool) -> Vec<u8> {
    let positions: [[f32; 3]; 4] = [
        [-1.2, -1.0, 0.0],
        [1.2, -1.0, 0.0],
        [1.2, 1.0, 0.0],
        [-1.2, 1.0, 0.0],
    ];
    let normals: [[f32; 3]; 4] = [[0.0, 0.0, 1.0]; 4];
    let uvs: [[f32; 2]; 4] = [[0.0, 1.0], [1.0, 1.0], [1.0, 0.0], [0.0, 0.0]];
    let colors: [[f32; 4]; 4] = [
        [0.95, 0.10, 0.85, 1.0], // bottom-left magenta
        [0.05, 0.90, 0.90, 1.0], // bottom-right cyan
        [0.05, 0.90, 0.90, 1.0], // top-right cyan
        [0.95, 0.10, 0.85, 1.0], // top-left magenta
    ];
    let indices: [u16; 6] = [0, 1, 2, 0, 2, 3];

    let mut bin = Vec::new();
    let pos_off = bin.len();
    for p in positions {
        for c in p {
            bin.extend_from_slice(&c.to_le_bytes());
        }
    }
    let pos_len = bin.len() - pos_off;

    let norm_off = bin.len();
    for n in normals {
        for c in n {
            bin.extend_from_slice(&c.to_le_bytes());
        }
    }
    let norm_len = bin.len() - norm_off;

    let uv_off = bin.len();
    for uv in uvs {
        for c in uv {
            bin.extend_from_slice(&c.to_le_bytes());
        }
    }
    let uv_len = bin.len() - uv_off;

    let col_off = bin.len();
    for c in colors {
        for ch in c {
            bin.extend_from_slice(&ch.to_le_bytes());
        }
    }
    let col_len = bin.len() - col_off;

    let idx_off = bin.len();
    for i in indices {
        bin.extend_from_slice(&i.to_le_bytes());
    }
    let idx_len = bin.len() - idx_off;
    while !bin.len().is_multiple_of(4) {
        bin.push(0);
    }

    let json = if use_embedded_texture {
        // 4x4 PNG: top half bright yellow (245, 225, 25), bottom half bright purple (180, 40, 240)
        let mut tex = RgbaImage::new(4, 4);
        for y in 0..4 {
            for x in 0..4 {
                let px = if y < 2 {
                    Rgba([245, 225, 25, 255])
                } else {
                    Rgba([180, 40, 240, 255])
                };
                tex.put_pixel(x, y, px);
            }
        }
        let mut png_bytes = Cursor::new(Vec::new());
        tex.write_to(&mut png_bytes, ImageFormat::Png)
            .expect("encode embedded png texture");
        let png_raw = png_bytes.into_inner();
        let img_off = bin.len();
        bin.extend_from_slice(&png_raw);
        let img_len = bin.len() - img_off;
        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }

        format!(
            r#"{{
                "asset":{{"version":"2.0"}},
                "scene":0,
                "scenes":[{{"nodes":[0]}}],
                "nodes":[{{"mesh":0}}],
                "images":[{{"bufferView":4,"mimeType":"image/png"}}],
                "textures":[{{"source":0}}],
                "materials":[{{"pbrMetallicRoughness":{{"baseColorFactor":[1,1,1,1],"metallicFactor":0.1,"roughnessFactor":0.5,"baseColorTexture":{{"index":0}}}}}}],
                "meshes":[{{"name":"TexturedQuad","primitives":[{{"attributes":{{"POSITION":0,"NORMAL":1,"TEXCOORD_0":2}},"indices":3,"mode":4,"material":0}}]}}],
                "buffers":[{{"byteLength":{}}}],
                "bufferViews":[
                    {{"buffer":0,"byteOffset":{pos_off},"byteLength":{pos_len}}},
                    {{"buffer":0,"byteOffset":{norm_off},"byteLength":{norm_len}}},
                    {{"buffer":0,"byteOffset":{uv_off},"byteLength":{uv_len}}},
                    {{"buffer":0,"byteOffset":{idx_off},"byteLength":{idx_len}}},
                    {{"buffer":0,"byteOffset":{img_off},"byteLength":{img_len}}}
                ],
                "accessors":[
                    {{"bufferView":0,"componentType":5126,"count":4,"type":"VEC3"}},
                    {{"bufferView":1,"componentType":5126,"count":4,"type":"VEC3"}},
                    {{"bufferView":2,"componentType":5126,"count":4,"type":"VEC2"}},
                    {{"bufferView":3,"componentType":5123,"count":6,"type":"SCALAR"}}
                ]
            }}"#,
            bin.len()
        )
    } else {
        format!(
            r#"{{
                "asset":{{"version":"2.0"}},
                "scene":0,
                "scenes":[{{"nodes":[0]}}],
                "nodes":[{{"mesh":0}}],
                "meshes":[{{"name":"VertexColoredQuad","primitives":[{{"attributes":{{"POSITION":0,"NORMAL":1,"COLOR_0":2}},"indices":3,"mode":4}}]}}],
                "buffers":[{{"byteLength":{}}}],
                "bufferViews":[
                    {{"buffer":0,"byteOffset":{pos_off},"byteLength":{pos_len}}},
                    {{"buffer":0,"byteOffset":{norm_off},"byteLength":{norm_len}}},
                    {{"buffer":0,"byteOffset":{col_off},"byteLength":{col_len}}},
                    {{"buffer":0,"byteOffset":{idx_off},"byteLength":{idx_len}}}
                ],
                "accessors":[
                    {{"bufferView":0,"componentType":5126,"count":4,"type":"VEC3"}},
                    {{"bufferView":1,"componentType":5126,"count":4,"type":"VEC3"}},
                    {{"bufferView":2,"componentType":5126,"count":4,"type":"VEC4"}},
                    {{"bufferView":3,"componentType":5123,"count":6,"type":"SCALAR"}}
                ]
            }}"#,
            bin.len()
        )
    };

    pack_glb(&json, &bin)
}

fn pack_glb(json: &str, bin: &[u8]) -> Vec<u8> {
    let mut json_bytes = json.as_bytes().to_vec();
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
    glb.extend_from_slice(bin);
    glb
}

fn assert_tricolor_gold_blue_red(img: &RgbaImage, bg_ref: [u8; 3], label: &str) {
    let w = img.width();
    let h = img.height();
    let (gold_rgb, gold_n) =
        mean_opaque_rgb_in_rect(img, w / 8, (w * 3) / 8, h / 4, (h * 3) / 4, bg_ref);
    let (blue_rgb, blue_n) =
        mean_opaque_rgb_in_rect(img, (w * 4) / 10, (w * 6) / 10, h / 4, (h * 3) / 4, bg_ref);
    let (red_rgb, red_n) =
        mean_opaque_rgb_in_rect(img, (w * 5) / 8, (w * 7) / 8, h / 4, (h * 3) / 4, bg_ref);

    eprintln!(
        "[#338 {label}] gold(n={gold_n})={gold_rgb:.1?}, blue(n={blue_n})={blue_rgb:.1?}, red(n={red_n})={red_rgb:.1?}"
    );

    assert!(
        gold_n > 100 && blue_n > 100 && red_n > 100,
        "{label}: expected all 3 colored parts visible (gold={gold_n}, blue={blue_n}, red={red_n})"
    );
    // Gold: high R and G, much lower B
    assert!(
        gold_rgb[0] > 140.0
            && gold_rgb[1] > 115.0
            && gold_rgb[0] > gold_rgb[2] + 55.0
            && gold_rgb[1] > gold_rgb[2] + 35.0,
        "{label}: left part must render vivid gold (not gray), got {gold_rgb:.1?}"
    );
    // Blue: high B, much lower R
    assert!(
        blue_rgb[2] > 140.0 && blue_rgb[2] > blue_rgb[0] + 60.0,
        "{label}: center part must render vivid blue (not gray), got {blue_rgb:.1?}"
    );
    // Red: high R, much lower G and B
    assert!(
        red_rgb[0] > 140.0 && red_rgb[0] > red_rgb[1] + 55.0 && red_rgb[0] > red_rgb[2] + 55.0,
        "{label}: right part must render vivid red (not gray), got {red_rgb:.1?}"
    );
}

/// Issue #338:
/// 3 マテリアル（金・青・赤）を持つ glTF 2.0 `.glb` モデルを
/// Photo（`add_model3d_layer`）と Timeline（`add_model3d_timeline_clip` + 回転 + MP4 書き出し）へ
/// 既定設定で配置したとき、全パーツが単色灰色に潰れず本来の色で塗り分けられ、
/// かつ Timeline の確認画面と書き出し MP4 が `PSNR >= 30 dB` で一致することを検証する。
#[test]
fn scenario_issue_338_multi_material_glb_preserves_distinct_colors_in_photo_and_timeline_mp4() {
    let dir = TempDir::new("issue338_multimat");
    let glb_path = dir.path("tricolor_trophy.glb");
    fs::write(&glb_path, build_three_material_glb()).expect("write 3-material glb");

    let bg_color = [18_u8, 22_u8, 30_u8];
    let bg_hex = "#12161e";
    let width = 480_u32;
    let height = 270_u32;

    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "Multi-Material 3D Showcase".to_string(),
            CanvasSpec {
                width,
                height,
                fps: 20,
                background_hex: bg_hex.to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = created.document.id.clone();

    // 1) Photo add_model3d_layer with DEFAULT spec (NO manual base_color_hex override)
    let snap = app
        .add_model3d_layer(
            &pid,
            "Tri-Color Trophy".to_string(),
            glb_path.to_string_lossy().into_owned(),
            Model3dLayerSpec {
                camera_position: [0.0, 0.2, 5.2],
                ..Model3dLayerSpec::default()
            },
            "gui",
        )
        .expect("add 3D photo layer");
    let layer_id = snap.document.layers.last().expect("3d layer").id.clone();

    let photo_rgba = app.render_project_rgba(&pid).expect("render photo 3D RGBA");
    let photo_img =
        RgbaImage::from_raw(photo_rgba.width, photo_rgba.height, photo_rgba.rgba8).expect("rgba");
    assert_tricolor_gold_blue_red(&photo_img, bg_color, "Photo default");

    // Explicit manual override (`base_color_hex: "#22c55e"`) still overrides cleanly when requested
    app.update_model3d_layer(
        &pid,
        &layer_id,
        Model3dLayerPatch {
            base_color_hex: Some("#22c55e".to_string()),
            ..Model3dLayerPatch::default()
        },
        "gui",
    )
    .expect("override 3D layer to green");
    let green_rgba = app
        .render_project_rgba(&pid)
        .expect("render overridden green 3D RGBA");
    let green_img =
        RgbaImage::from_raw(green_rgba.width, green_rgba.height, green_rgba.rgba8).expect("rgba");
    let (center_green, n_green) = mean_opaque_rgb_in_rect(
        &green_img,
        (width * 4) / 10,
        (width * 6) / 10,
        height / 4,
        (height * 3) / 4,
        bg_color,
    );
    assert!(
        n_green > 100
            && center_green[1] > center_green[0] + 40.0
            && center_green[1] > center_green[2] + 30.0,
        "explicit green override must render vivid green, got {center_green:.1?}"
    );

    // 2) Timeline add_model3d_timeline_clip with DEFAULT spec + rotation keyframes -> Preview & MP4
    let tl_spec = Model3dClipSpec {
        camera_position: [0.0, 0.2, 5.2],
        transform_keyframes: vec![
            Model3dTransformKeyframeSpec {
                time_ms: 0,
                position: [0.0, 0.0, 0.0],
                rotation_deg: [0.0, -8.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                easing: EasingKind::Linear,
            },
            Model3dTransformKeyframeSpec {
                time_ms: 1_500,
                position: [0.0, 0.0, 0.0],
                rotation_deg: [0.0, 8.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                easing: EasingKind::Linear,
            },
        ],
        ..Model3dClipSpec::default()
    };

    app.add_model3d_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "clip_tricolor_3d".to_string(),
            name: "Tri-Color 3D Clip".to_string(),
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
        ClipPlacementMode::Exact,
        tl_spec,
        "gui",
    )
    .expect("add 3D timeline clip");

    // Preview still at t=750ms (frame 15 @ 20fps, yaw=0°)
    let preview_750 = app
        .render_timeline_frame(&pid, 750, None)
        .expect("render timeline 3D preview");
    let preview_img = image::load_from_memory_with_format(&preview_750.bytes, ImageFormat::Png)
        .expect("decode timeline preview")
        .to_rgba8();
    assert_tricolor_gold_blue_red(&preview_img, bg_color, "Timeline preview t=750ms");

    if FfmpegVideoExporter::is_ffmpeg_available() {
        let mp4_path = dir.path("tricolor_3d_timeline.mp4");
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
            .expect("export 3D timeline mp4");
        assert!(outcome.executed_ffmpeg);

        let export_img = extract_mp4_frame_by_index(&mp4_path, 15);
        assert_tricolor_gold_blue_red(&export_img, bg_color, "Timeline MP4 f=15");

        let psnr = compute_psnr_db(&preview_img, &export_img);
        let ssim = compute_ssim_luma(&preview_img, &export_img);
        eprintln!("[#338 Timeline 3D parity] t=750ms (f=15): PSNR={psnr:.2} dB, SSIM={ssim:.4}");
        assert!(
            psnr >= 30.0 && ssim >= 0.92,
            "Multi-material 3D Timeline Preview vs Export MP4 parity too low: PSNR={psnr:.2} dB (need >= 30.0), SSIM={ssim:.4}"
        );
    }
}

/// Issue #338 追加検証:
/// glTF 2.0 `COLOR_0` 頂点カラー、埋め込み PNG `baseColorTexture`、および `.obj` + `.mtl` (`Kd`) が
/// すべて既定設定で本来の色を保って描画されることを検証する。
#[test]
fn scenario_issue_338_glb_vertex_colors_embedded_texture_and_obj_mtl_preserve_colors() {
    let dir = TempDir::new("issue338_extras");
    let vcol_glb = dir.path("vcol_quad.glb");
    let tex_glb = dir.path("textured_quad.glb");
    let obj_path = dir.path("twotone.obj");
    let mtl_path = dir.path("twotone.mtl");

    fs::write(&vcol_glb, build_vertex_color_and_textured_glb(false)).expect("write vcol glb");
    fs::write(&tex_glb, build_vertex_color_and_textured_glb(true)).expect("write textured glb");
    fs::write(
        &mtl_path,
        "newmtl WarmRed\nKd 0.92 0.14 0.14\nPm 0.1\nPr 0.4\n\nnewmtl VividGreen\nKd 0.12 0.88 0.22\nPm 0.1\nPr 0.4\n",
    )
    .expect("write mtl");
    fs::write(
        &obj_path,
        "mtllib twotone.mtl\n\
         v -1.3 -0.8 0.0\n\
         v -0.1 -0.8 0.0\n\
         v -0.1  0.8 0.0\n\
         v -1.3  0.8 0.0\n\
         v  0.1 -0.8 0.0\n\
         v  1.3 -0.8 0.0\n\
         v  1.3  0.8 0.0\n\
         v  0.1  0.8 0.0\n\
         usemtl WarmRed\n\
         f 1 2 3 4\n\
         usemtl VividGreen\n\
         f 5 6 7 8\n",
    )
    .expect("write obj");

    let bg = [16_u8, 16_u8, 16_u8];
    let width = 320_u32;
    let height = 180_u32;

    let render_single = |model_path: &Path| -> RgbaImage {
        let app = ShitateyaApp::with_in_memory_presets();
        let pid = app
            .create_project(
                "Extra 3D".to_string(),
                CanvasSpec {
                    width,
                    height,
                    fps: 30,
                    background_hex: "#101010".to_string(),
                },
                "gui",
            )
            .expect("create")
            .document
            .id;
        app.add_model3d_layer(
            &pid,
            "Model".to_string(),
            model_path.to_string_lossy().into_owned(),
            Model3dLayerSpec {
                camera_position: [0.0, 0.0, 4.2],
                ..Model3dLayerSpec::default()
            },
            "gui",
        )
        .expect("add 3d layer");
        let rgba = app.render_project_rgba(&pid).expect("render");
        RgbaImage::from_raw(rgba.width, rgba.height, rgba.rgba8).expect("rgba")
    };

    // 1) COLOR_0 vertex colors: left magenta (R & B high, G low), right cyan (G & B high, R low)
    let vcol_img = render_single(&vcol_glb);
    let (left_mag, n_mag) = mean_opaque_rgb_in_rect(
        &vcol_img,
        width / 5,
        (width * 2) / 5,
        height / 4,
        (height * 3) / 4,
        bg,
    );
    let (right_cyn, n_cyn) = mean_opaque_rgb_in_rect(
        &vcol_img,
        (width * 3) / 5,
        (width * 4) / 5,
        height / 4,
        (height * 3) / 4,
        bg,
    );
    assert!(
        n_mag > 100 && left_mag[0] > left_mag[1] + 50.0 && left_mag[2] > left_mag[1] + 40.0,
        "COLOR_0 left side must be magenta, got {left_mag:.1?}"
    );
    assert!(
        n_cyn > 100 && right_cyn[1] > right_cyn[0] + 50.0 && right_cyn[2] > right_cyn[0] + 50.0,
        "COLOR_0 right side must be cyan, got {right_cyn:.1?}"
    );

    // 2) Embedded PNG baseColorTexture: top yellow (R & G high, B low), bottom purple (R & B high, G low)
    let tex_img = render_single(&tex_glb);
    let (top_yel, n_yel) = mean_opaque_rgb_in_rect(
        &tex_img,
        width / 3,
        (width * 2) / 3,
        height / 5,
        (height * 2) / 5,
        bg,
    );
    let (bot_purp, n_purp) = mean_opaque_rgb_in_rect(
        &tex_img,
        width / 3,
        (width * 2) / 3,
        (height * 3) / 5,
        (height * 4) / 5,
        bg,
    );
    assert!(
        n_yel > 100 && top_yel[0] > top_yel[2] + 80.0 && top_yel[1] > top_yel[2] + 70.0,
        "embedded texture top half must be yellow, got {top_yel:.1?}"
    );
    assert!(
        n_purp > 100 && bot_purp[0] > bot_purp[1] + 50.0 && bot_purp[2] > bot_purp[1] + 80.0,
        "embedded texture bottom half must be purple, got {bot_purp:.1?}"
    );

    // 3) OBJ + sibling MTL: left red, right green
    let obj_img = render_single(&obj_path);
    let (left_red, n_red) = mean_opaque_rgb_in_rect(
        &obj_img,
        width / 5,
        (width * 2) / 5,
        height / 4,
        (height * 3) / 4,
        bg,
    );
    let (right_grn, n_grn) = mean_opaque_rgb_in_rect(
        &obj_img,
        (width * 3) / 5,
        (width * 4) / 5,
        height / 4,
        (height * 3) / 4,
        bg,
    );
    assert!(
        n_red > 100 && left_red[0] > left_red[1] + 70.0 && left_red[0] > left_red[2] + 70.0,
        "OBJ+MTL left panel must be red, got {left_red:.1?}"
    );
    assert!(
        n_grn > 100 && right_grn[1] > right_grn[0] + 70.0 && right_grn[1] > right_grn[2] + 60.0,
        "OBJ+MTL right panel must be green, got {right_grn:.1?}"
    );
}
