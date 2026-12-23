//! 利用者シナリオ: 実運用 AI エージェント向け 3 作品通し制作（138 MCP ツール）
//! - 作品 1: 16:9 広告・音楽映像スポット（一括冪等 TX + キーヤー + 追尾/手動上書き + 手ぶれ解析 + 自作 LUT/高度色調 + 音声整音/ダッキング + カラオケ字幕 + MP4/音声帯域/複数時刻一致 + 別プロセス再読込 + TX 取消契約）
//! - 作品 2: 16:9 → 9:16 縦長リール変換（2.5D + 親子連動 + トリムパス + 粒子 + 3D クリップ/モーション + 作画セルタイムシート XDTS v5 往復 + blur_fill 下見/適用/冪等再適用 + 長文字幕折り返し + 1080×1920 MP4/連番 PNG 一致 + preflight/collect_assets + 別プロセス再読込）
//! - 作品 3: 多層ポスター・レタッチ（通常/非表示/文字/図形レイヤー + 変形 + 部分マスク 3 状態 + レイヤー効果 + トーンカーブ + カラーホイール + 選択範囲ブラシ + PNG/JPEG/WebP + PSD 往復と仕様境界 + 段階 Undo/Redo 実画素復帰 + 別プロセス再読込）
//!
//! （Issue #753）

use std::f64::consts::PI;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::features::timeline::adapters::composite_cel_timesheet_frame_rgba;
use shitateya_core::features::timeline::domain::cel_timesheet::CelTimesheetSpec;
use shitateya_core::features::timeline::domain::BLUR_FILL_TRACK_ID;
use shitateya_core::media_binaries::{media_command, MediaBinary};

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_mcp_dogfood_753_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create scratch dir");
        Self(dir)
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    fn path_str(&self, name: &str) -> String {
        self.path(name).to_string_lossy().into_owned()
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Real `shitateya mcp` stdio JSON-RPC 2.0 subprocess client.
struct McpSubprocess {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u32,
}

impl McpSubprocess {
    fn spawn() -> Self {
        let bin = env!("CARGO_BIN_EXE_shitateya");
        let mut child = Command::new(bin)
            .arg("mcp")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn shitateya mcp subprocess");
        let stdin = child.stdin.take().expect("mcp stdin");
        let stdout = BufReader::new(child.stdout.take().expect("mcp stdout"));
        let mut client = Self {
            child,
            stdin,
            stdout,
            next_id: 1,
        };
        let init = client.raw(
            "initialize",
            json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": { "name": "dogfood-qa-753", "version": "1.0" }
            }),
        );
        assert!(
            init.get("result").is_some(),
            "MCP initialize failed: {init}"
        );
        client
    }

    fn raw(&mut self, method: &str, params: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        writeln!(self.stdin, "{req}").expect("write mcp json-rpc line");
        self.stdin.flush().expect("flush mcp stdin");
        let mut line = String::new();
        let bytes = self.stdout.read_line(&mut line).expect("read mcp stdout");
        assert!(
            bytes > 0,
            "shitateya mcp closed stdout unexpectedly for method '{method}'"
        );
        serde_json::from_str(&line).expect("parse mcp json-rpc response")
    }

    fn call_ok(&mut self, name: &str, args: Value) -> Value {
        let resp = self.raw("tools/call", json!({ "name": name, "arguments": args }));
        assert_eq!(
            resp["result"]["isError"], false,
            "MCP tool '{name}' failed unexpectedly: {resp}"
        );
        resp["result"]["structuredContent"].clone()
    }

    fn call_err(&mut self, name: &str, args: Value) -> String {
        let resp = self.raw("tools/call", json!({ "name": name, "arguments": args }));
        assert_eq!(
            resp["result"]["isError"], true,
            "MCP tool '{name}' must fail for {args}, got: {resp}"
        );
        resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    }
}

impl Drop for McpSubprocess {
    fn drop(&mut self) {
        let _ = self.stdin.flush();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn mean_rgb_diff(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(
        a.dimensions(),
        b.dimensions(),
        "image dimensions differ: {:?} vs {:?}",
        a.dimensions(),
        b.dimensions()
    );
    let mut sum = 0.0_f64;
    let count = (a.width() as usize) * (a.height() as usize) * 3;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            sum += (f64::from(pa[ch]) - f64::from(pb[ch])).abs();
        }
    }
    sum / count.max(1) as f64
}

fn changed_pixel_count(a: &RgbaImage, b: &RgbaImage, threshold: u8) -> usize {
    assert_eq!(a.dimensions(), b.dimensions());
    a.pixels()
        .zip(b.pixels())
        .filter(|(pa, pb)| (0..4).any(|ch| pa[ch].abs_diff(pb[ch]) > threshold))
        .count()
}

fn region_mean_rgb(img: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> [f64; 3] {
    let mut sums = [0.0_f64; 3];
    let mut count = 0usize;
    for y in y0..y1.min(img.height()) {
        for x in x0..x1.min(img.width()) {
            let p = img.get_pixel(x, y);
            sums[0] += f64::from(p[0]);
            sums[1] += f64::from(p[1]);
            sums[2] += f64::from(p[2]);
            count += 1;
        }
    }
    let denom = count.max(1) as f64;
    [sums[0] / denom, sums[1] / denom, sums[2] / denom]
}

fn color_centroid(
    img: &RgbaImage,
    y_min: u32,
    pred: impl Fn([u8; 4]) -> bool,
) -> Option<(f64, f64, usize)> {
    let mut sx = 0.0_f64;
    let mut sy = 0.0_f64;
    let mut n = 0usize;
    for y in y_min..img.height() {
        for x in 0..img.width() {
            let px = img.get_pixel(x, y).0;
            if pred(px) {
                sx += f64::from(x);
                sy += f64::from(y);
                n += 1;
            }
        }
    }
    (n > 0).then(|| (sx / n as f64, sy / n as f64, n))
}

fn render_frame(
    mcp: &mut McpSubprocess,
    project_path: &str,
    time_ms: u32,
    out: &Path,
) -> RgbaImage {
    mcp.call_ok(
        "render_timeline_frame",
        json!({
            "project_path": project_path,
            "time_ms": time_ms,
            "output_path": out.to_string_lossy(),
        }),
    );
    image::open(out).expect("open rendered frame").to_rgba8()
}

fn encode_pngs_to_mp4(pattern: &Path, fps: u32, out_mp4: &Path) {
    let mut cmd = media_command(MediaBinary::Ffmpeg).expect("ffmpeg command");
    let output = cmd
        .args([
            "-y",
            "-loglevel",
            "error",
            "-framerate",
            &fps.to_string(),
            "-i",
            &pattern.to_string_lossy(),
            "-fps_mode",
            "passthrough",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            &out_mp4.to_string_lossy(),
        ])
        .output()
        .expect("run ffmpeg to encode synthetic video");
    assert!(
        output.status.success(),
        "ffmpeg encode failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn probe_json(mp4: &Path) -> Value {
    let mut cmd = media_command(MediaBinary::Ffprobe).expect("ffprobe command");
    let output = cmd
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_streams",
            "-show_format",
            &mp4.to_string_lossy(),
        ])
        .output()
        .expect("run ffprobe");
    assert!(
        output.status.success(),
        "ffprobe failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).expect("parse ffprobe json")
}

fn extract_mp4_frame_png(mp4: &Path, time_ms: u32, out_png: &Path) -> RgbaImage {
    let sec = format!("{:.3}", f64::from(time_ms) / 1000.0);
    let mut cmd = media_command(MediaBinary::Ffmpeg).expect("ffmpeg command");
    let output = cmd
        .args([
            "-y",
            "-loglevel",
            "error",
            "-ss",
            &sec,
            "-i",
            &mp4.to_string_lossy(),
            "-frames:v",
            "1",
            "-fps_mode",
            "passthrough",
            &out_png.to_string_lossy(),
        ])
        .output()
        .expect("run ffmpeg to extract frame");
    assert!(
        output.status.success(),
        "ffmpeg extract frame failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    image::open(out_png)
        .expect("open extracted frame")
        .to_rgba8()
}

fn decode_pcm_mono_f32(media_path: &Path, sample_rate: u32) -> Vec<f32> {
    let mut cmd = media_command(MediaBinary::Ffmpeg).expect("ffmpeg command");
    let output = cmd
        .args([
            "-v",
            "error",
            "-i",
            &media_path.to_string_lossy(),
            "-vn",
            "-ac",
            "1",
            "-ar",
            &sample_rate.to_string(),
            "-f",
            "f32le",
            "-",
        ])
        .output()
        .expect("run ffmpeg pcm decode");
    assert!(
        output.status.success(),
        "ffmpeg pcm decode failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    output
        .stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect()
}

fn goertzel_magnitude(samples: &[f32], sample_rate: f64, target_hz: f64) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    let omega = 2.0 * PI * target_hz / sample_rate;
    let coeff = 2.0 * omega.cos();
    let mut s1 = 0.0_f64;
    let mut s2 = 0.0_f64;
    for &sample in samples {
        let s0 = f64::from(sample) + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
    }
    let power = (s1 * s1 + s2 * s2 - coeff * s1 * s2).max(0.0);
    (power.sqrt()) / (samples.len() as f64) * 2.0
}

fn write_wav_mono_i16(path: &Path, sample_rate: u32, samples: &[f32]) {
    let data_bytes = (samples.len() * 2) as u32;
    let mut buf = Vec::with_capacity(44 + data_bytes as usize);
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    buf.extend_from_slice(b"WAVE");
    buf.extend_from_slice(b"fmt ");
    buf.extend_from_slice(&16_u32.to_le_bytes());
    buf.extend_from_slice(&1_u16.to_le_bytes()); // PCM
    buf.extend_from_slice(&1_u16.to_le_bytes()); // mono
    buf.extend_from_slice(&sample_rate.to_le_bytes());
    buf.extend_from_slice(&(sample_rate * 2).to_le_bytes()); // byte rate
    buf.extend_from_slice(&2_u16.to_le_bytes()); // block align
    buf.extend_from_slice(&16_u16.to_le_bytes()); // bits per sample
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_bytes.to_le_bytes());
    for &s in samples {
        let pcm = (s.clamp(-1.0, 1.0) * 32_767.0) as i16;
        buf.extend_from_slice(&pcm.to_le_bytes());
    }
    fs::write(path, buf).expect("write wav");
}

fn write_shaky_background_mp4(
    scratch: &ScratchDir,
    width: u32,
    height: u32,
    frames: usize,
    fps: u32,
) -> PathBuf {
    let dir = scratch.path("bg_frames");
    fs::create_dir_all(&dir).expect("bg_frames dir");
    for idx in 0..frames {
        let mut img = RgbaImage::from_pixel(width, height, Rgba([22, 48, 128, 255]));
        // Pronounced alternating horizontal + vertical shake so stabilization visibly shifts pixels
        let phase = idx as f64 * 1.15;
        let dx = (phase.sin() * 24.0).round() as i32;
        let dy = ((phase * 0.7).cos() * 14.0).round() as i32;
        // High-contrast checkerboard + landmarks for reliable camera motion estimation
        for gy in 0..6_i32 {
            for gx in 0..10_i32 {
                if (gx + gy) % 2 == 0 {
                    let x0 = (gx * 64 + dx).clamp(0, width as i32) as u32;
                    let y0 = (gy * 60 + dy).clamp(0, height as i32) as u32;
                    let x1 = (gx * 64 + 42 + dx).clamp(0, width as i32) as u32;
                    let y1 = (gy * 60 + 38 + dy).clamp(0, height as i32) as u32;
                    for y in y0..y1 {
                        for x in x0..x1 {
                            let color = if gx < 5 {
                                Rgba([40, 110, 225, 255])
                            } else {
                                Rgba([210, 145, 45, 255])
                            };
                            img.put_pixel(x, y, color);
                        }
                    }
                }
            }
        }
        img.save_with_format(dir.join(format!("f_{idx:03}.png")), ImageFormat::Png)
            .expect("save bg frame");
    }
    let out = scratch.path("bg_shaky.mp4");
    encode_pngs_to_mp4(&dir.join("f_%03d.png"), fps, &out);
    out
}

fn write_moving_greenscreen_mp4(
    scratch: &ScratchDir,
    width: u32,
    height: u32,
    frames: usize,
    fps: u32,
) -> PathBuf {
    let dir = scratch.path("fg_frames");
    fs::create_dir_all(&dir).expect("fg_frames dir");
    for idx in 0..frames {
        let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 177, 64, 255]));
        // Moving vivid red square subject for chroma key + motion tracking
        let t = idx as f64 / (frames.saturating_sub(1)).max(1) as f64;
        let cx = 140.0 + t * 240.0;
        let cy = (height as f64) * 0.5;
        let x0 = (cx - 38.0).max(0.0) as u32;
        let x1 = (cx + 38.0).min(width as f64) as u32;
        let y0 = (cy - 38.0).max(0.0) as u32;
        let y1 = (cy + 38.0).min(height as f64) as u32;
        for y in y0..y1 {
            for x in x0..x1 {
                img.put_pixel(x, y, Rgba([230, 35, 35, 255]));
            }
        }
        // Small white interior badge so template matching has strong gradients
        let bx0 = (cx - 12.0).max(0.0) as u32;
        let bx1 = (cx + 12.0).min(width as f64) as u32;
        let by0 = (cy - 12.0).max(0.0) as u32;
        let by1 = (cy + 12.0).min(height as f64) as u32;
        for y in by0..by1 {
            for x in bx0..bx1 {
                img.put_pixel(x, y, Rgba([250, 250, 250, 255]));
            }
        }
        img.save_with_format(dir.join(format!("f_{idx:03}.png")), ImageFormat::Png)
            .expect("save fg frame");
    }
    let out = scratch.path("fg_green.mp4");
    encode_pngs_to_mp4(&dir.join("f_%03d.png"), fps, &out);
    out
}

fn write_solid_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    let img = RgbaImage::from_pixel(width, height, Rgba(rgba));
    img.save_with_format(path, ImageFormat::Png)
        .expect("save solid png");
}

fn write_vivid_landscape_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let fx = f64::from(x) / f64::from(width.max(1));
            let fy = f64::from(y) / f64::from(height.max(1));
            let px = if fx < 0.33 {
                [28, 120, 240, 255]
            } else if fx > 0.67 {
                [240, 95, 35, 255]
            } else if fy < 0.5 {
                [245, 210, 70, 255]
            } else {
                [45, 195, 125, 255]
            };
            img.put_pixel(x, y, Rgba(px));
        }
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("save vivid landscape png");
}

fn build_asymmetric_product_glb() -> Vec<u8> {
    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut indices: Vec<u16> = Vec::new();
    let mut push_box = |min: [f32; 3], max: [f32; 3]| {
        let base = positions.len() as u16;
        let [x0, y0, z0] = min;
        let [x1, y1, z1] = max;
        positions.extend_from_slice(&[
            [x0, y0, z1],
            [x1, y0, z1],
            [x1, y1, z1],
            [x0, y1, z1],
            [x0, y0, z0],
            [x1, y0, z0],
            [x1, y1, z0],
            [x0, y1, z0],
        ]);
        let faces: [[u16; 6]; 6] = [
            [0, 1, 2, 0, 2, 3],
            [5, 4, 7, 5, 7, 6],
            [4, 0, 3, 4, 3, 7],
            [1, 5, 6, 1, 6, 2],
            [3, 2, 6, 3, 6, 7],
            [4, 5, 1, 4, 1, 0],
        ];
        for face in faces {
            for idx in face {
                indices.push(base + idx);
            }
        }
    };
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
    while !bin.len().is_multiple_of(4) {
        bin.push(0);
    }

    let json = format!(
        r#"{{
            "asset": {{"version": "2.0"}},
            "scene": 0,
            "scenes": [{{"nodes": [0]}}],
            "nodes": [{{"mesh": 0}}],
            "meshes": [{{
                "name": "DogfoodProduct3D",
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

fn high_contrast_cube_lut() -> &'static str {
    "TITLE \"Dogfood Warm Swap\"\n\
LUT_3D_SIZE 2\n\
0.0 0.0 0.15\n\
1.0 0.15 0.0\n\
0.15 0.9 0.0\n\
1.0 0.95 0.2\n\
0.2 0.0 0.85\n\
1.0 0.25 0.75\n\
0.25 0.95 0.8\n\
1.0 1.0 0.9\n"
}

fn ensure_track(
    mcp: &mut McpSubprocess,
    project_path: &str,
    track_id: &str,
    name: &str,
    kind: &str,
) {
    let insp = mcp.call_ok("inspect_project", json!({ "project_path": project_path }));
    let exists = insp["timeline"]["tracks"]
        .as_array()
        .is_some_and(|tracks| tracks.iter().any(|t| t["id"].as_str() == Some(track_id)));
    if !exists {
        mcp.call_ok(
            "add_timeline_track",
            json!({ "project_path": project_path, "id": track_id, "name": name, "kind": kind }),
        );
    }
}

fn find_asset_id(bundle: &Value, path: &Path) -> String {
    let target = path.to_string_lossy();
    bundle["project"]["media_pool"]
        .as_array()
        .expect("project.media_pool array")
        .iter()
        .find(|a| a["path"].as_str() == Some(target.as_ref()))
        .and_then(|a| a["id"].as_str())
        .map(str::to_string)
        .unwrap_or_else(|| {
            panic!(
                "asset not found for {target} in {}",
                bundle["project"]["media_pool"]
            )
        })
}

// ============================================================================
// 作品 1: 16:9 広告・音楽映像スポット
// ============================================================================
#[test]
fn production_1_commercial_spot_end_to_end_via_real_mcp() {
    let scratch = ScratchDir::new("prod1");
    let project_path = scratch.path_str("commercial.sht");
    let fps = 12_u32;
    let frames = 24usize; // 2.0s @ 12fps -> fast CI & reliable motion/audio measurements
    let width = 640_u32;
    let height = 360_u32;

    let bg_mp4 = write_shaky_background_mp4(&scratch, width, height, frames, fps);
    let fg_mp4 = write_moving_greenscreen_mp4(&scratch, width, height, frames, fps);
    let sticker_png = scratch.path("sticker_magenta.png");
    write_solid_png(&sticker_png, 48, 48, [255, 0, 220, 255]);

    let sample_rate = 48_000_u32;
    let total_samples = (sample_rate * 2) as usize;
    let mut bgm_samples = Vec::with_capacity(total_samples);
    let mut trigger_samples = Vec::with_capacity(total_samples);
    for i in 0..total_samples {
        let t = i as f64 / f64::from(sample_rate);
        // Track A: 50Hz hum + steady 440Hz bed
        bgm_samples.push(
            (0.38 * (2.0 * PI * 50.0 * t).sin() + 0.32 * (2.0 * PI * 440.0 * t).sin()) as f32,
        );
        // Track B: trigger 1kHz tone ONLY in 0.6s..1.4s
        if (0.6..=1.4).contains(&t) {
            trigger_samples.push((0.45 * (2.0 * PI * 1000.0 * t).sin()) as f32);
        } else {
            trigger_samples.push(0.0);
        }
    }
    let bgm_wav = scratch.path("bgm_50hz_hum_440.wav");
    let trig_wav = scratch.path("trigger_1khz.wav");
    write_wav_mono_i16(&bgm_wav, sample_rate, &bgm_samples);
    write_wav_mono_i16(&trig_wav, sample_rate, &trigger_samples);

    let mut mcp = McpSubprocess::spawn();

    // Create 16:9 640x360 project and import synthetic media
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Production1 Commercial",
            "width": width,
            "height": height,
        }),
    );
    let imported = mcp.call_ok(
        "add_media_assets",
        json!({
            "project_path": project_path,
            "paths": [
                bg_mp4.to_string_lossy(),
                fg_mp4.to_string_lossy(),
                sticker_png.to_string_lossy(),
                bgm_wav.to_string_lossy(),
                trig_wav.to_string_lossy(),
            ]
        }),
    );
    let bg_asset_path = bg_mp4.to_string_lossy().into_owned();
    let fg_asset_path = fg_mp4.to_string_lossy().into_owned();
    let bgm_asset_path = bgm_wav.to_string_lossy().into_owned();
    let trig_asset_path = trig_wav.to_string_lossy().into_owned();
    let _ = find_asset_id(&imported, &bg_mp4);
    let _ = find_asset_id(&imported, &fg_mp4);
    let _ = find_asset_id(&imported, &bgm_wav);
    let _ = find_asset_id(&imported, &trig_wav);

    // Ensure v2 (foreground) and v3 (sticker overlay) exist; use default audio tracks a_bgm and a_sfx
    ensure_track(&mut mcp, &project_path, "v2", "Foreground", "video");
    ensure_track(&mut mcp, &project_path, "v3", "StickerOverlay", "video");

    // Step 2: Assemble video + 2 audio clips in ONE idempotent transaction (subtitles stay separate)
    let make_clip = |id: &str, source_path: &str, name: &str| {
        json!({
            "id": id,
            "name": name,
            "source_path": source_path,
            "start_ms": 0,
            "duration_ms": 2000,
            "source_in_ms": 0,
            "transform": {
                "crop_x": 0.0, "crop_y": 0.0, "crop_width": 1.0, "crop_height": 1.0,
                "zoom": 1.0, "pan_x": 0.0, "pan_y": 0.0, "rotation_deg": 0.0, "opacity": 1.0
            },
            "adjustment": {
                "exposure": 0.0, "contrast": 0.0, "highlights": 0.0, "shadows": 0.0,
                "saturation": 0.0, "temperature": 0.0, "tint": 0.0
            },
            "transition_in": null,
            "volume_db": 0.0,
            "muted": false
        })
    };
    let tx_steps = json!([
        {
            "op": "ensure_clip_on_track",
            "track_id": "v1",
            "clip": make_clip("clip_bg", &bg_asset_path, "ShakyBG")
        },
        {
            "op": "ensure_clip_on_track",
            "track_id": "v2",
            "clip": make_clip("clip_fg", &fg_asset_path, "GreenFG")
        },
        {
            "op": "ensure_clip_on_track",
            "track_id": "a_bgm",
            "clip": make_clip("clip_bgm", &bgm_asset_path, "BgmHum")
        },
        {
            "op": "ensure_clip_on_track",
            "track_id": "a_sfx",
            "clip": {
                "id": "clip_trig",
                "name": "Trigger",
                "source_path": trig_asset_path,
                "start_ms": 600,
                "duration_ms": 800,
                "source_in_ms": 600,
                "transform": {
                    "crop_x": 0.0, "crop_y": 0.0, "crop_width": 1.0, "crop_height": 1.0,
                    "zoom": 1.0, "pan_x": 0.0, "pan_y": 0.0, "rotation_deg": 0.0, "opacity": 1.0
                },
                "adjustment": {
                    "exposure": 0.0, "contrast": 0.0, "highlights": 0.0, "shadows": 0.0,
                    "saturation": 0.0, "temperature": 0.0, "tint": 0.0
                },
                "transition_in": null,
                "volume_db": 0.0,
                "muted": false
            }
        }
    ]);
    let tx1 = mcp.call_ok(
        "execute_idempotent_transaction",
        json!({
            "project_path": project_path,
            "idempotency_key": "prod1-assemble-v1",
            "label": "初期クリップ配置",
            "steps": tx_steps,
        }),
    );
    assert_eq!(tx1["deduplicated"], false);
    let tx1_id = tx1["record"]["tx_id"].as_str().expect("tx_id").to_string();

    // Idempotent replay with identical key MUST deduplicate
    let tx1_dup = mcp.call_ok(
        "execute_idempotent_transaction",
        json!({
            "project_path": project_path,
            "idempotency_key": "prod1-assemble-v1",
            "label": "初期クリップ配置",
            "steps": tx_steps,
        }),
    );
    assert_eq!(tx1_dup["deduplicated"], true, "replay must deduplicate");

    let tx_list = mcp.call_ok(
        "list_edit_transactions",
        json!({ "project_path": project_path }),
    );
    assert_eq!(
        tx_list["transactions"].as_array().map(Vec::len),
        Some(1),
        "must have exactly 1 edit transaction after replay"
    );

    // Baseline frame (green screen blocks background)
    let frame_base = render_frame(&mut mcp, &project_path, 500, &scratch.path("p1_base.png"));
    let corner_base = region_mean_rgb(&frame_base, 10, 10, 40, 40);
    assert!(
        corner_base[1] > corner_base[0] + 60.0 && corner_base[1] > corner_base[2] + 60.0,
        "baseline corner must be green screen, got {corner_base:?}"
    );

    // Step 3a: Chroma keyer removes green screen so shaky background shows through
    mcp.call_ok(
        "set_clip_keyer",
        json!({
            "project_path": project_path,
            "clip_id": "clip_fg",
            "enabled": true,
            "mode": "chroma",
            "key_color_hex": "#00b140",
            "similarity": 0.42,
            "smoothness": 0.08,
            "spill_suppression": 0.35
        }),
    );
    let frame_keyed = render_frame(&mut mcp, &project_path, 500, &scratch.path("p1_keyed.png"));
    let keyer_diff = mean_rgb_diff(&frame_base, &frame_keyed);
    assert!(
        keyer_diff > 30.0,
        "chroma keyer must visibly expose background (diff={keyer_diff:.2})"
    );

    // Step 3b: Motion tracking analysis + sticker attachment + manual override
    let track_res = mcp.call_ok(
        "analyze_clip_motion_track",
        json!({
            "project_path": project_path,
            "clip_id": "clip_fg",
            "region": { "x": 100.0, "y": 140.0, "width": 84.0, "height": 84.0 },
            "search_radius": 64
        }),
    );
    let pt_count = track_res["point_count"].as_u64().unwrap_or(0);
    assert!(
        pt_count >= 2,
        "motion track must yield >= 2 points, got {pt_count}"
    );
    let track_xs: Vec<f64> = track_res["motion_track"]["points"]
        .as_array()
        .expect("motion_track points")
        .iter()
        .filter_map(|p| p["x"].as_f64())
        .collect();
    let track_dx = track_xs.iter().copied().fold(f64::MIN, f64::max)
        - track_xs.iter().copied().fold(f64::MAX, f64::min);
    assert!(
        track_dx > 0.05,
        "motion track must detect real horizontal displacement across moving subject (dx={track_dx:.4}, xs={track_xs:?})"
    );

    let sticker_path = sticker_png.to_string_lossy().into_owned();
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v3",
            "id": "clip_sticker",
            "name": "TrackedSticker",
            "source_path": sticker_path,
            "start_ms": 0,
            "duration_ms": 2000
        }),
    );
    // Same-timestamp comparison BEFORE vs AFTER enabling tracking attachment
    let frame_sticker_untracked = render_frame(
        &mut mcp,
        &project_path,
        500,
        &scratch.path("p1_sticker_untracked_500.png"),
    );
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({
            "project_path": project_path,
            "clip_id": "clip_fg",
            "motion_track": {
                "attachment": {
                    "target_kind": "sticker_image",
                    "target_clip_id": "clip_sticker",
                    "scale_multiplier": 1.0,
                    "offset_x": 0.0,
                    "offset_y": -40.0
                }
            }
        }),
    );
    let frame_tracked_500 = render_frame(
        &mut mcp,
        &project_path,
        500,
        &scratch.path("p1_tracked_500.png"),
    );
    let attach_diff = mean_rgb_diff(&frame_sticker_untracked, &frame_tracked_500);
    assert!(
        attach_diff > 0.5,
        "enabling motion track attachment must visibly move sticker at t=500ms (diff={attach_diff:.3})"
    );
    let frame_tracked_t1 = render_frame(
        &mut mcp,
        &project_path,
        250,
        &scratch.path("p1_tracked_t1.png"),
    );
    let frame_tracked_t2 = render_frame(
        &mut mcp,
        &project_path,
        1500,
        &scratch.path("p1_tracked_t2.png"),
    );
    let is_magenta_sticker = |p: [u8; 4]| p[0] > 180 && p[1] < 90 && p[2] > 150;
    let (mx1, _, mn1) = color_centroid(&frame_tracked_t1, 0, is_magenta_sticker)
        .expect("tracked magenta sticker visible at 250ms");
    let (mx2, _, mn2) = color_centroid(&frame_tracked_t2, 0, is_magenta_sticker)
        .expect("tracked magenta sticker visible at 1500ms");
    assert!(
        mn1 > 100 && mn2 > 100 && (mx2 - mx1).abs() > 25.0,
        "tracked magenta sticker centroid must follow moving subject (t250={mx1:.1}px/{mn1}, t1500={mx2:.1}px/{mn2})"
    );

    // Manual override shifts rendered sticker position visibly
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({
            "project_path": project_path,
            "clip_id": "clip_fg",
            "manual_overrides": [{
                "id": "ov_shift",
                "start_ms": 0.0,
                "end_ms": 2000.0,
                "mode": "relative_offset",
                "offset_x": 95.0,
                "offset_y": -10.0,
                "feather_ms": 0.0
            }]
        }),
    );
    let frame_ov_t1 = render_frame(&mut mcp, &project_path, 250, &scratch.path("p1_ov_t1.png"));
    let ov_diff = mean_rgb_diff(&frame_tracked_t1, &frame_ov_t1);
    assert!(
        ov_diff > 0.5,
        "manual_override must visibly shift tracked attachment (diff={ov_diff:.3})"
    );

    // Step 3c: Stabilization analysis + OFF vs ON pixel comparison at shake peak
    let frame_pre_stab = render_frame(
        &mut mcp,
        &project_path,
        850,
        &scratch.path("p1_pre_stab.png"),
    );
    let stab_res = mcp.call_ok(
        "analyze_clip_stabilization",
        json!({
            "project_path": project_path,
            "clip_id": "clip_bg",
            "mode": "translation",
            "smoothing_kernel": "gaussian",
            "strength": 90.0,
            "auto_crop": true,
            "max_zoom": 1.6
        }),
    );
    let sample_count = stab_res["sample_count"].as_u64().unwrap_or(0);
    assert!(
        sample_count >= 2,
        "stabilization analysis must produce >= 2 samples, got {sample_count}"
    );
    let frame_post_stab = render_frame(
        &mut mcp,
        &project_path,
        850,
        &scratch.path("p1_post_stab.png"),
    );
    let stab_diff = mean_rgb_diff(&frame_pre_stab, &frame_post_stab);
    assert!(
        stab_diff > 1.0,
        "stabilization must visibly alter frame at shake peak (diff={stab_diff:.3})"
    );

    // Step 4: Custom LUT + advanced color (Film Look + Power Window + LUT)
    mcp.call_ok(
        "upsert_custom_lut",
        json!({
            "project_path": project_path,
            "lut_id": "dogfood-warm-swap",
            "cube_text": high_contrast_cube_lut(),
        }),
    );
    mcp.call_ok(
        "set_clip_advanced_color",
        json!({
            "project_path": project_path,
            "clip_id": "clip_bg",
            "film_look": {
                "enabled": true,
                "warmth": 0.45,
                "vignette": 0.55,
                "grain_amount": 0.0
            },
            "power_window": {
                "enabled": true,
                "shape": "oval",
                "center_x": 0.5,
                "center_y": 0.5,
                "radius_x": 0.28,
                "radius_y": 0.28,
                "feather": 0.15,
                "grade": { "exposure": 0.75 }
            },
            "lut": {
                "selected_lut_id": "dogfood-warm-swap",
                "intensity": 0.85,
                "bypassed": false
            }
        }),
    );
    let adv_state = mcp.call_ok(
        "get_clip_advanced_color",
        json!({ "project_path": project_path, "clip_id": "clip_bg" }),
    );
    assert_eq!(adv_state["lut_exists"], true);
    assert_eq!(adv_state["has_active_effect"], true);
    let frame_graded = render_frame(&mut mcp, &project_path, 850, &scratch.path("p1_graded.png"));
    let grade_diff = mean_rgb_diff(&frame_post_stab, &frame_graded);
    assert!(
        grade_diff > 5.0,
        "advanced color + LUT must visibly grade frame (diff={grade_diff:.2})"
    );

    // Step 5: Export baseline audio MP4 BEFORE voice cleanup & ducking
    let mp4_baseline = scratch.path("prod1_baseline_audio.mp4");
    mcp.call_ok(
        "export_video",
        json!({
            "project_path": project_path,
            "output_path": mp4_baseline.to_string_lossy(),
            "width": width,
            "height": height,
            "fps": fps,
            "encoder_preset": "ultrafast",
        }),
    );

    // Enable voice cleanup (50Hz hum removal) + ducking rule (a_sfx ducks a_bgm)
    mcp.call_ok(
        "set_track_voice_cleanup",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "enabled": true,
            "hum_removal_mode": "50hz_east_jp",
            "rumble_cut_hz": 90,
            "voice_isolation_pct": 0.0,
            "clarity_boost_db": 0.0
        }),
    );
    mcp.call_ok(
        "upsert_ducking_rule",
        json!({
            "project_path": project_path,
            "id": "duck_bgm_by_trig",
            "trigger_track_id": "a_sfx",
            "target_track_id": "a_bgm",
            "attenuation_db": -18.0,
            "attack_ms": 40,
            "release_ms": 120,
            "enabled": true
        }),
    );

    // Add subtitle cue + karaoke word highlight sweep (separate from TX)
    ensure_track(&mut mcp, &project_path, "sub_1", "Karaoke", "subtitle");
    let frame_pre_sub = render_frame(
        &mut mcp,
        &project_path,
        500,
        &scratch.path("p1_pre_sub_500.png"),
    );
    mcp.call_ok(
        "upsert_subtitle_cue",
        json!({
            "project_path": project_path,
            "track_id": "sub_1",
            "id": "cue_1",
            "text": "Shitateya Studio Spot 2026",
            "start_ms": 200,
            "end_ms": 1800
        }),
    );
    mcp.call_ok(
        "set_subtitle_karaoke",
        json!({
            "project_path": project_path,
            "scope": "cue",
            "track_id": "sub_1",
            "cue_id": "cue_1",
            "karaoke": {
                "karaoke_mode": "word",
                "active_pill_color": "#2563eb",
                "active_pill_opacity": 0.92,
                "passed_color": "#00ff88",
                "active_scale": 1.2
            }
        }),
    );
    let frame_sub_early = render_frame(
        &mut mcp,
        &project_path,
        500,
        &scratch.path("p1_sub_500.png"),
    );
    let frame_sub_mid = render_frame(
        &mut mcp,
        &project_path,
        1000,
        &scratch.path("p1_sub_1000.png"),
    );
    let frame_sub_late = render_frame(
        &mut mcp,
        &project_path,
        1500,
        &scratch.path("p1_sub_1500.png"),
    );
    let sub_band_y = 240_u32;
    let sub_band_diff = mean_rgb_diff(
        &RgbaImage::from_fn(
            frame_pre_sub.width(),
            frame_pre_sub.height() - sub_band_y,
            |x, y| *frame_pre_sub.get_pixel(x, y + sub_band_y),
        ),
        &RgbaImage::from_fn(
            frame_sub_early.width(),
            frame_sub_early.height() - sub_band_y,
            |x, y| *frame_sub_early.get_pixel(x, y + sub_band_y),
        ),
    );
    assert!(
        sub_band_diff > 1.0,
        "karaoke subtitle must visibly render in subtitle band at t=500ms (diff={sub_band_diff:.2})"
    );
    let is_karaoke_accent = |p: [u8; 4]| {
        // Active pill (#2563eb) or passed word (#00ff88) in subtitle band
        (p[2] > 180 && p[0] < 110 && p[1] > 60 && p[1] < 160)
            || (p[1] > 190 && p[0] < 90 && p[2] > 80 && p[2] < 190)
    };
    let (kx1, _, kn1) = color_centroid(&frame_sub_early, sub_band_y, is_karaoke_accent)
        .expect("karaoke accent visible in subtitle band at 500ms");
    let (kx2, _, kn2) = color_centroid(&frame_sub_late, sub_band_y, is_karaoke_accent)
        .expect("karaoke accent visible in subtitle band at 1500ms");
    assert!(
        kn1 > 30 && kn2 > 30 && (kx2 - kx1).abs() > 10.0,
        "karaoke word highlight centroid must advance across subtitle band (t500={kx1:.1}px/{kn1}, t1500={kx2:.1}px/{kn2})"
    );

    // Step 6: Export final MP4 & verify ffprobe + audio bands + multi-timestamp parity
    let mp4_final = scratch.path("prod1_final.mp4");
    mcp.call_ok(
        "export_video",
        json!({
            "project_path": project_path,
            "output_path": mp4_final.to_string_lossy(),
            "width": width,
            "height": height,
            "fps": fps,
            "encoder_preset": "ultrafast",
        }),
    );
    let probe = probe_json(&mp4_final);
    let streams = probe["streams"].as_array().expect("streams array");
    let v_stream = streams
        .iter()
        .find(|s| s["codec_type"] == "video")
        .expect("video stream present");
    let a_stream = streams
        .iter()
        .find(|s| s["codec_type"] == "audio")
        .expect("audio stream present");
    assert_eq!(v_stream["width"], width);
    assert_eq!(v_stream["height"], height);
    assert!(
        a_stream["sample_rate"].is_string(),
        "audio sample_rate missing"
    );
    let duration_s: f64 = probe["format"]["duration"]
        .as_str()
        .expect("duration")
        .parse()
        .expect("parse duration");
    assert!(
        (duration_s - 2.0).abs() <= 0.25,
        "expected ~2.0s duration within ±0.25s, got {duration_s}"
    );

    // Audio verification: 50Hz hum attenuation + 440Hz ducking attenuation
    let pcm_base = decode_pcm_mono_f32(&mp4_baseline, sample_rate);
    let pcm_final = decode_pcm_mono_f32(&mp4_final, sample_rate);
    assert!(!pcm_final.is_empty(), "decoded PCM must be non-empty");
    let rms_final = (pcm_final
        .iter()
        .map(|s| f64::from(*s) * f64::from(*s))
        .sum::<f64>()
        / pcm_final.len() as f64)
        .sqrt();
    assert!(
        rms_final > 0.01,
        "exported audio must be non-silent (rms={rms_final:.5})"
    );

    // 50Hz hum energy in early quiet window (0.1s..0.5s) BEFORE trigger starts
    let s0 = (sample_rate as usize) / 10;
    let s1 = (sample_rate as usize) / 2;
    let hum_base = goertzel_magnitude(
        &pcm_base[s0..s1.min(pcm_base.len())],
        f64::from(sample_rate),
        50.0,
    );
    let hum_final = goertzel_magnitude(
        &pcm_final[s0..s1.min(pcm_final.len())],
        f64::from(sample_rate),
        50.0,
    );
    assert!(
        hum_final < hum_base * 0.65,
        "50Hz hum cleanup must attenuate 50Hz energy: base={hum_base:.5}, final={hum_final:.5}"
    );

    // 440Hz BGM energy during trigger window (0.8s..1.2s) vs BOTH baseline AND quiet window in pcm_final
    let d0 = (sample_rate as usize * 8) / 10;
    let d1 = (sample_rate as usize * 12) / 10;
    let bgm_440_base = goertzel_magnitude(
        &pcm_base[d0..d1.min(pcm_base.len())],
        f64::from(sample_rate),
        440.0,
    );
    let bgm_440_final_quiet = goertzel_magnitude(
        &pcm_final[s0..s1.min(pcm_final.len())],
        f64::from(sample_rate),
        440.0,
    );
    let bgm_440_final = goertzel_magnitude(
        &pcm_final[d0..d1.min(pcm_final.len())],
        f64::from(sample_rate),
        440.0,
    );
    assert!(
        bgm_440_final < bgm_440_base * 0.5,
        "ducking rule must attenuate 440Hz BGM vs baseline: base={bgm_440_base:.5}, final={bgm_440_final:.5}"
    );
    assert!(
        bgm_440_final < bgm_440_final_quiet * 0.5,
        "ducking rule must attenuate 440Hz BGM vs non-trigger window in final MP4: quiet={bgm_440_final_quiet:.5}, ducked={bgm_440_final:.5}"
    );

    // Multi-timestamp preview vs export frame parity on exact 12fps boundaries
    for (time_ms, preview_img) in [
        (500_u32, &frame_sub_early),
        (1000_u32, &frame_sub_mid),
        (1500_u32, &frame_sub_late),
    ] {
        let extracted = extract_mp4_frame_png(
            &mp4_final,
            time_ms,
            &scratch.path(&format!("p1_ext_{time_ms}.png")),
        );
        let diff = mean_rgb_diff(preview_img, &extracted);
        assert!(
            diff < 18.0,
            "preview vs export mismatch at {time_ms}ms (mean_rgb_diff={diff:.2})"
        );
    }

    // Step 7: Fresh-process reload parity
    drop(mcp);
    let mut mcp_fresh = McpSubprocess::spawn();
    let inspected = mcp_fresh.call_ok("inspect_project", json!({ "project_path": project_path }));
    let kt = mcp_fresh.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path, "clip_id": "clip_fg" }),
    );
    assert_eq!(kt["keyer"]["mode"], "chroma");
    assert_eq!(
        kt["motion_tracking"]["motion_track"]["manual_overrides"][0]["id"],
        "ov_shift"
    );
    let kt_bg = mcp_fresh.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path, "clip_id": "clip_bg" }),
    );
    assert!(kt_bg["motion_tracking"]["stabilization"]["samples"]
        .as_array()
        .is_some_and(|a| a.len() >= 2));
    let adv_fresh = mcp_fresh.call_ok(
        "get_clip_advanced_color",
        json!({ "project_path": project_path, "clip_id": "clip_bg" }),
    );
    assert_eq!(adv_fresh["lut_exists"], true);
    assert_eq!(
        adv_fresh["advanced_color"]["lut"]["selected_lut_id"],
        "dogfood-warm-swap"
    );
    let tl_fresh = &inspected["timeline"];
    assert_eq!(
        tl_fresh["track_voice_cleanup"]["a_bgm"]["hum_removal_mode"].as_str(),
        Some("50hz_east_jp")
    );
    assert!(tl_fresh["ducking_rules"]
        .as_array()
        .is_some_and(|r| r.iter().any(|d| d["id"] == "duck_bgm_by_trig")));
    assert!(tl_fresh["tracks"]
        .as_array()
        .expect("tracks")
        .iter()
        .find(|t| t["id"] == "sub_1")
        .and_then(|t| t["subtitle_cues"].as_array())
        .is_some_and(|cues| cues[0]["karaoke"]["karaoke_mode"] == "word"));

    // Step 7a: undo_edit_transaction(force: false) MUST reject after subsequent clip edits
    let _reject_msg = mcp_fresh.call_err(
        "undo_edit_transaction",
        json!({ "project_path": project_path, "tx_id": tx1_id, "force": false }),
    );

    // Step 7b: Separate clean transaction rolls back cleanly with force: false
    let tx_clean = mcp_fresh.call_ok(
        "execute_idempotent_transaction",
        json!({
            "project_path": project_path,
            "idempotency_key": "prod1-clean-rename",
            "label": "一時リネーム",
            "steps": [{
                "op": "rename_clip",
                "target_clip_id": "clip_trig",
                "new_name": "TriggerRenamed"
            }]
        }),
    );
    let tx_clean_id = tx_clean["record"]["tx_id"].as_str().expect("clean tx id");
    mcp_fresh.call_ok(
        "undo_edit_transaction",
        json!({ "project_path": project_path, "tx_id": tx_clean_id, "force": false }),
    );
    let after_clean_undo =
        mcp_fresh.call_ok("inspect_project", json!({ "project_path": project_path }));
    let trig_name = after_clean_undo["timeline"]["tracks"]
        .as_array()
        .expect("tracks")
        .iter()
        .find(|t| t["id"] == "a_sfx")
        .and_then(|t| t["clips"].as_array())
        .and_then(|cs| cs.first())
        .and_then(|c| c["name"].as_str());
    assert_eq!(
        trig_name,
        Some("Trigger"),
        "clean tx undo must restore clip name"
    );

    // Step 7c: Force undo of tx1 removes target clips while out-of-scope settings stay intact
    mcp_fresh.call_ok(
        "undo_edit_transaction",
        json!({ "project_path": project_path, "tx_id": tx1_id, "force": true }),
    );
    let preflight = mcp_fresh.call_ok("preflight_project", json!({ "project_path": project_path }));
    assert_eq!(
        preflight["ok"], true,
        "preflight must remain ok after tx1 force undo: {preflight}"
    );
    // Re-open in a third fresh MCP process to verify force-undo persistence
    drop(mcp_fresh);
    let mut mcp_after_undo = McpSubprocess::spawn();
    let after_force =
        mcp_after_undo.call_ok("inspect_project", json!({ "project_path": project_path }));
    let remaining_clip_ids: Vec<&str> = after_force["timeline"]["tracks"]
        .as_array()
        .expect("tracks")
        .iter()
        .flat_map(|t| {
            t["clips"]
                .as_array()
                .map(|cs| {
                    cs.iter()
                        .filter_map(|c| c["id"].as_str())
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default()
        })
        .collect();
    for removed in ["clip_bg", "clip_fg", "clip_bgm", "clip_trig"] {
        assert!(
            !remaining_clip_ids.contains(&removed),
            "tx1 force undo must remove '{removed}', remaining: {remaining_clip_ids:?}"
        );
    }
    assert!(
        after_force["timeline"]["custom_luts"]
            .get("dogfood-warm-swap")
            .is_some(),
        "out-of-scope custom_luts must remain intact"
    );
    assert!(
        after_force["timeline"]["ducking_rules"]
            .as_array()
            .is_some_and(|r| r.iter().any(|d| d["id"] == "duck_bgm_by_trig")),
        "out-of-scope ducking_rules must remain intact"
    );
    assert_eq!(
        after_force["timeline"]["track_voice_cleanup"]["a_bgm"]["hum_removal_mode"].as_str(),
        Some("50hz_east_jp"),
        "out-of-scope track_voice_cleanup must remain intact"
    );
    assert!(
        after_force["timeline"]["tracks"]
            .as_array()
            .expect("tracks")
            .iter()
            .find(|t| t["id"] == "sub_1")
            .and_then(|t| t["subtitle_cues"].as_array())
            .is_some_and(|cues| cues.iter().any(|c| c["id"] == "cue_1")),
        "out-of-scope subtitle_cues must remain intact"
    );
}

// ============================================================================
// 作品 2: 16:9 → 9:16 縦長リール変換 + 2.5D + MoGraph + 3D + 作画タイムシート
// ============================================================================
#[test]
fn production_2_vertical_reel_mograph_3d_cel_end_to_end_via_real_mcp() {
    let scratch = ScratchDir::new("prod2");
    let project_path = scratch.path_str("reel.sht");

    let bg_png = scratch.path("scene_16x9.png");
    write_vivid_landscape_png(&bg_png, 640, 360);
    let fg_png = scratch.path("card_parent.png");
    write_solid_png(&fg_png, 110, 70, [255, 196, 40, 255]);
    let child_png = scratch.path("card_child.png");
    write_solid_png(&child_png, 48, 48, [235, 35, 140, 255]);
    let glb_path = scratch.path("product_3d.glb");
    fs::write(&glb_path, build_asymmetric_product_glb()).expect("write glb");

    // Cel images for XDTS v5 round-trip
    let cel_bg = scratch.path("cel_bg.png");
    let cel_a = scratch.path("cel_a.png");
    let cel_b = scratch.path("cel_b.png");
    write_solid_png(&cel_bg, 64, 64, [20, 40, 140, 255]);
    write_solid_png(&cel_a, 64, 64, [240, 50, 50, 255]);
    write_solid_png(&cel_b, 64, 64, [50, 220, 80, 255]);

    let mut mcp = McpSubprocess::spawn();
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Production2 Reel",
            "width": 640,
            "height": 360,
        }),
    );
    let imported = mcp.call_ok(
        "add_media_assets",
        json!({
            "project_path": project_path,
            "paths": [
                bg_png.to_string_lossy(),
                fg_png.to_string_lossy(),
                child_png.to_string_lossy(),
                glb_path.to_string_lossy(),
            ]
        }),
    );
    let _bg_id = find_asset_id(&imported, &bg_png);
    let _fg_id = find_asset_id(&imported, &fg_png);
    let _child_id = find_asset_id(&imported, &child_png);
    let glb_id = find_asset_id(&imported, &glb_path);

    ensure_track(&mut mcp, &project_path, "v2", "Parent", "video");
    ensure_track(&mut mcp, &project_path, "v3", "Child", "video");
    ensure_track(&mut mcp, &project_path, "v4", "Model3D", "video");
    ensure_track(&mut mcp, &project_path, "sub_1", "Captions", "subtitle");

    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v1", "id": "c_bg", "source_path": bg_png.to_string_lossy(),
            "name": "BG", "start_ms": 0, "duration_ms": 1000
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v2", "id": "c_parent", "source_path": fg_png.to_string_lossy(),
            "name": "ParentCard", "start_ms": 0, "duration_ms": 1000
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v3", "id": "c_child", "source_path": child_png.to_string_lossy(),
            "name": "ChildBadge", "start_ms": 0, "duration_ms": 1000
        }),
    );

    // Long Japanese subtitle exceeding 9:16 safe margin width
    let long_caption = "これは縦長リール動画の安全余白を超えて自動的に読みやすく折り返される必要があるとても長い日本語の字幕テスト文章です";
    mcp.call_ok(
        "upsert_subtitle_cue",
        json!({
            "project_path": project_path,
            "track_id": "sub_1",
            "id": "cue_long",
            "text": long_caption,
            "start_ms": 0,
            "end_ms": 1000
        }),
    );

    // 2.5D depth camera + depth plane (verify pixel diff)
    let f_pre_25d = render_frame(
        &mut mcp,
        &project_path,
        300,
        &scratch.path("p2_pre_25d.png"),
    );
    mcp.call_ok(
        "set_depth_camera",
        json!({
            "project_path": project_path,
            "enabled": true,
            "camera_position": [0.35, 0.15, 2.2],
            "camera_target": [0.0, 0.0, 0.0],
            "camera_fov_y_deg": 48.0,
            "dof_enabled": true,
            "dof_focus_distance": 1.2,
            "dof_focus_range": 0.4,
            "dof_blur_radius": 8.0
        }),
    );
    mcp.call_ok(
        "set_clip_depth_plane",
        json!({
            "project_path": project_path,
            "clip_id": "c_parent",
            "enabled": true,
            "depth_z": -0.8,
            "rotation_y_deg": 28.0
        }),
    );
    let f_post_25d = render_frame(
        &mut mcp,
        &project_path,
        300,
        &scratch.path("p2_post_25d.png"),
    );
    assert!(
        mean_rgb_diff(&f_pre_25d, &f_post_25d) > 1.0,
        "2.5D depth camera + depth plane must visibly change frame"
    );

    // Parent anchor (verify moving parent visibly moves child)
    mcp.call_ok(
        "set_clip_parent_anchor",
        json!({
            "project_path": project_path,
            "clip_id": "c_child",
            "parent_clip_id": "c_parent",
            "anchor_x": 0.5,
            "anchor_y": 0.5
        }),
    );
    let f_pre_move = render_frame(
        &mut mcp,
        &project_path,
        300,
        &scratch.path("p2_pre_move.png"),
    );
    mcp.call_ok(
        "update_clip_transform",
        json!({
            "project_path": project_path,
            "track_id": "v2",
            "clip_id": "c_parent",
            "transform": { "pan_x": 0.18, "pan_y": -0.10, "zoom": 1.0, "rotation_deg": 12.0 }
        }),
    );
    let f_post_move = render_frame(
        &mut mcp,
        &project_path,
        300,
        &scratch.path("p2_post_move.png"),
    );
    let is_child_magenta = |p: [u8; 4]| p[0] > 180 && p[1] < 95 && p[2] > 95;
    let (cx1, cy1, cn1) = color_centroid(&f_pre_move, 0, is_child_magenta)
        .expect("child magenta badge visible before parent move");
    let (cx2, cy2, cn2) = color_centroid(&f_post_move, 0, is_child_magenta)
        .expect("child magenta badge visible after parent move");
    let child_shift = ((cx2 - cx1).powi(2) + (cy2 - cy1).powi(2)).sqrt();
    assert!(
        cn1 > 20 && cn2 > 20 && child_shift > 20.0,
        "child badge must follow parent transform (before=({cx1:.1},{cy1:.1})/{cn1}, after=({cx2:.1},{cy2:.1})/{cn2}, shift={child_shift:.1}px)"
    );

    // Trim path (verify pixel diff between two progress times)
    mcp.call_ok(
        "upsert_trim_path",
        json!({
            "project_path": project_path,
            "id": "trim_arc",
            "name": "AccentLine",
            "enabled": true,
            "start_ms": 0,
            "duration_ms": 1000,
            "stroke_color_hex": "#00f5d4",
            "stroke_width_px": 14.0,
            "anchors": [
                { "x": 0.15, "y": 0.25 },
                { "x": 0.85, "y": 0.25 },
                { "x": 0.85, "y": 0.75 }
            ]
        }),
    );
    let f_trim_early = render_frame(
        &mut mcp,
        &project_path,
        150,
        &scratch.path("p2_trim_150.png"),
    );
    let f_trim_late = render_frame(
        &mut mcp,
        &project_path,
        850,
        &scratch.path("p2_trim_850.png"),
    );
    assert!(
        mean_rgb_diff(&f_trim_early, &f_trim_late) > 0.5,
        "trim path progress must visibly differ between 150ms and 850ms"
    );

    // Particle layer (verify pixel diff vs pre-particle frame)
    let f_pre_pt = render_frame(&mut mcp, &project_path, 500, &scratch.path("p2_pre_pt.png"));
    mcp.call_ok(
        "upsert_particle_layer",
        json!({
            "project_path": project_path,
            "id": "pt_confetti",
            "name": "Confetti",
            "kind": "confetti",
            "depth": "front",
            "start_ms": 0,
            "duration_ms": 1000,
            "density": 90,
            "size_px": 16.0,
            "opacity": 0.95
        }),
    );
    let f_post_pt = render_frame(
        &mut mcp,
        &project_path,
        500,
        &scratch.path("p2_post_pt.png"),
    );
    let pt_diff = mean_rgb_diff(&f_pre_pt, &f_post_pt);
    let pt_px = changed_pixel_count(&f_pre_pt, &f_post_pt, 5);
    assert!(
        pt_px > 50,
        "particle layer must visibly render on frame (diff={pt_diff:.3}, changed_px={pt_px})"
    );

    // 3D timeline clip + motion update (verify placement & motion pixel diffs)
    mcp.call_ok(
        "add_3d_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v4",
            "id": "c_3d",
            "name": "Hero3D",
            "asset_id": glb_id,
            "start_ms": 0,
            "duration_ms": 1000
        }),
    );
    let f_3d_initial = render_frame(
        &mut mcp,
        &project_path,
        500,
        &scratch.path("p2_3d_init.png"),
    );
    assert!(
        mean_rgb_diff(&f_post_pt, &f_3d_initial) > 0.8,
        "3D timeline clip must visibly render on frame"
    );
    mcp.call_ok(
        "update_3d_clip_motion",
        json!({
            "project_path": project_path,
            "clip_id": "c_3d",
            "rotation_start_deg": [0.0, 0.0, 0.0],
            "rotation_end_deg": [25.0, 210.0, 10.0]
        }),
    );
    // Same-timestamp 500ms comparison isolates 3D rotation motion from trim-path/particles
    let f_3d_after_motion = render_frame(
        &mut mcp,
        &project_path,
        500,
        &scratch.path("p2_3d_after_500.png"),
    );
    let motion3d_diff = mean_rgb_diff(&f_3d_initial, &f_3d_after_motion);
    assert!(
        motion3d_diff > 0.3,
        "3D clip motion must visibly alter 3D render at t=500ms (diff={motion3d_diff:.3})"
    );

    // Verify compositing & mograph inspection state
    let comp_state = mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert_eq!(comp_state["depth_camera"]["enabled"], true);
    assert_eq!(
        comp_state["particle_layers"].as_array().map(Vec::len),
        Some(1)
    );
    let mo_state = mcp.call_ok("get_mograph_state", json!({ "project_path": project_path }));
    assert_eq!(mo_state["trim_paths"].as_array().map(Vec::len), Some(1));
    assert!(mo_state["clip_transform_hierarchy"]
        .get("c_child")
        .is_some());

    // Cel timesheet + Toei XDTS v5 round-trip (documented scope: composite_cel_timesheet_frame_rgba)
    let sheet = json!({
        "fps": 24,
        "total_frames": 12,
        "layers": [
            {
                "id": "bg",
                "name": "BG",
                "cells": { "1": cel_bg.to_string_lossy() },
                "exposures": [{ "start_frame": 0, "duration_frames": 12, "cell_key": "1", "hold": true }]
            },
            {
                "id": "char",
                "name": "Char",
                "cells": {
                    "A": cel_a.to_string_lossy(),
                    "B": cel_b.to_string_lossy()
                },
                "exposures": [
                    { "start_frame": 0, "duration_frames": 4, "cell_key": "A", "hold": true },
                    { "start_frame": 4, "duration_frames": 4, "cell_key": null, "hold": false },
                    { "start_frame": 8, "duration_frames": 4, "cell_key": "B", "hold": true }
                ]
            }
        ]
    });
    mcp.call_ok(
        "set_cel_timesheet",
        json!({ "project_path": project_path, "timesheet": sheet }),
    );
    let cel_get = mcp.call_ok(
        "get_cel_timesheet",
        json!({ "project_path": project_path, "include_xdts": true, "evaluate_frame": 0 }),
    );
    let xdts_text = cel_get["xdts_text"]
        .as_str()
        .expect("xdts_text")
        .to_string();
    assert!(xdts_text.starts_with("exchangeDigitalTimeSheet Save Data"));
    assert!(xdts_text.contains("SYMBOL_NULL_CELL"));
    let orig_spec: CelTimesheetSpec =
        serde_json::from_value(cel_get["cel_timesheet"].clone()).expect("orig spec");
    let orig_f0 = composite_cel_timesheet_frame_rgba(&orig_spec, 0, 64, 64).expect("orig f0");
    let orig_f5 = composite_cel_timesheet_frame_rgba(&orig_spec, 5, 64, 64).expect("orig f5");
    assert_eq!(orig_f0.get_pixel(32, 32).0, [240, 50, 50, 255]);
    assert_eq!(orig_f5.get_pixel(32, 32).0, [20, 40, 140, 255]);

    mcp.call_ok(
        "set_cel_timesheet",
        json!({ "project_path": project_path, "clear": true }),
    );
    mcp.call_ok(
        "set_cel_timesheet",
        json!({ "project_path": project_path, "xdts_text": xdts_text }),
    );
    let cel_rt = mcp.call_ok("get_cel_timesheet", json!({ "project_path": project_path }));
    let rt_spec: CelTimesheetSpec =
        serde_json::from_value(cel_rt["cel_timesheet"].clone()).expect("rt spec");
    assert_eq!(
        orig_f0,
        composite_cel_timesheet_frame_rgba(&rt_spec, 0, 64, 64).expect("rt f0")
    );
    assert_eq!(
        orig_f5,
        composite_cel_timesheet_frame_rgba(&rt_spec, 5, 64, 64).expect("rt f5")
    );

    // 16:9 -> 9:16 blur_fill reframe: dry_run -> apply -> idempotent re-apply
    let sht_before = fs::read(&project_path).expect("read sht before dry_run");
    let dry = mcp.call_ok(
        "apply_aspect_reframe",
        json!({
            "project_path": project_path,
            "preset": "9:16",
            "reframe_mode": "blur_fill",
            "subtitle_safe_reflow": true,
            "dry_run": true
        }),
    );
    assert_eq!(dry["target_width"], 1080);
    assert_eq!(dry["target_height"], 1920);
    assert_eq!(dry["blur_fill_backdrop_added"], true);
    let dry_reflowed = dry["reflowed_subtitles"][0]["text"]
        .as_str()
        .expect("dry_run reflowed subtitle text");
    assert!(
        dry_reflowed.contains('\n') && dry_reflowed != long_caption,
        "dry_run must report wrapped long subtitle, got: {dry_reflowed:?}"
    );
    assert_eq!(
        fs::read(&project_path).expect("read sht after dry_run"),
        sht_before
    );

    let applied = mcp.call_ok(
        "apply_aspect_reframe",
        json!({
            "project_path": project_path,
            "preset": "9:16",
            "reframe_mode": "blur_fill",
            "subtitle_safe_reflow": true,
            "dry_run": false
        }),
    );
    assert_eq!(applied["changed"], true);
    assert_eq!(applied["timeline"]["width"], 1080);
    assert_eq!(applied["timeline"]["height"], 1920);
    let reflowed_text = applied["timeline"]["tracks"]
        .as_array()
        .expect("tracks")
        .iter()
        .find(|t| t["id"] == "sub_1")
        .and_then(|t| t["subtitle_cues"].as_array())
        .and_then(|c| c.first())
        .and_then(|c| c["text"].as_str())
        .expect("reflowed text");
    assert!(
        reflowed_text.contains('\n') && reflowed_text != long_caption,
        "long subtitle must be wrapped for 9:16 safe margin, got: {reflowed_text:?}"
    );
    let blur_tracks: Vec<&Value> = applied["timeline"]["tracks"]
        .as_array()
        .expect("tracks")
        .iter()
        .filter(|t| t["id"] == BLUR_FILL_TRACK_ID)
        .collect();
    assert_eq!(
        blur_tracks.len(),
        1,
        "blur fill bg track must exist exactly once"
    );
    let blur_clips = blur_tracks[0]["clips"].as_array().expect("blur fill clips");
    assert!(
        !blur_clips.is_empty(),
        "blur fill track must have >= 1 clip"
    );
    assert!(
        blur_clips.iter().all(|c| c["muted"] == true),
        "all blur fill bg clips must be muted to avoid doubling audio: {blur_clips:?}"
    );

    // Idempotent re-apply MUST keep __reframe_blur_bg and leave .sht unchanged
    let sht_after_apply = fs::read(&project_path).expect("read sht after apply");
    let reapplied = mcp.call_ok(
        "apply_aspect_reframe",
        json!({
            "project_path": project_path,
            "preset": "9:16",
            "reframe_mode": "blur_fill",
            "subtitle_safe_reflow": true,
            "dry_run": false
        }),
    );
    assert_eq!(reapplied["changed"], false);
    assert_eq!(
        fs::read(&project_path).expect("read sht after reapply"),
        sht_after_apply
    );
    assert_eq!(
        reapplied["timeline"]["tracks"]
            .as_array()
            .expect("tracks")
            .iter()
            .filter(|t| t["id"] == BLUR_FILL_TRACK_ID)
            .count(),
        1
    );

    // Render 1080x1920 frames at 0ms & 500ms (shared by MP4 parity & PNG sequence parity for CI speed)
    let f_reel_0 = render_frame(&mut mcp, &project_path, 0, &scratch.path("p2_reel_0.png"));
    let f_reel_500 = render_frame(
        &mut mcp,
        &project_path,
        500,
        &scratch.path("p2_reel_500.png"),
    );
    assert_eq!(f_reel_0.dimensions(), (1080, 1920));
    let top_bar = region_mean_rgb(&f_reel_0, 120, 80, 960, 260);
    let bot_bar = region_mean_rgb(&f_reel_0, 120, 1660, 960, 1840);
    let center = region_mean_rgb(&f_reel_0, 300, 760, 780, 1160);
    assert!(
        top_bar[0] + top_bar[1] + top_bar[2] > 60.0,
        "top blur_fill margin must be non-black, got {top_bar:?}"
    );
    assert!(
        bot_bar[0] + bot_bar[1] + bot_bar[2] > 60.0,
        "bottom blur_fill margin must be non-black, got {bot_bar:?}"
    );
    assert!(
        (top_bar[0] - center[0]).abs()
            + (top_bar[1] - center[1]).abs()
            + (top_bar[2] - center[2]).abs()
            > 20.0,
        "center foreground must be distinct from top blur fill: top={top_bar:?}, center={center:?}"
    );

    // Export 1080x1920 MP4 (2fps = exact frames at 0ms & 500ms, fast on CI debug builds)
    let mp4_reel = scratch.path("prod2_reel.mp4");
    mcp.call_ok(
        "export_video",
        json!({
            "project_path": project_path,
            "output_path": mp4_reel.to_string_lossy(),
            "width": 1080,
            "height": 1920,
            "fps": 2,
            "encoder_preset": "ultrafast",
        }),
    );
    let probe = probe_json(&mp4_reel);
    let v_stream = probe["streams"]
        .as_array()
        .expect("streams")
        .iter()
        .find(|s| s["codec_type"] == "video")
        .expect("video stream");
    assert_eq!(v_stream["width"], 1080);
    assert_eq!(v_stream["height"], 1920);
    for (time_ms, preview_img) in [(0_u32, &f_reel_0), (500_u32, &f_reel_500)] {
        let extracted = extract_mp4_frame_png(
            &mp4_reel,
            time_ms,
            &scratch.path(&format!("p2_ext_{time_ms}.png")),
        );
        let diff = mean_rgb_diff(preview_img, &extracted);
        assert!(
            diff < 20.0,
            "9:16 preview vs export mismatch at {time_ms}ms (diff={diff:.2})"
        );
    }

    // Export PNG sequence (2 frames: frame 0 reuses f_reel_0, frame 1 verifies exact parity)
    let seq_dir = scratch.path("png_seq");
    let seq_res = mcp.call_ok(
        "export_timeline_png_sequence",
        json!({
            "project_path": project_path,
            "output_dir": seq_dir.to_string_lossy(),
            "prefix": "reel_",
            "start_number": 1,
            "pad_width": 4,
            "width": 1080,
            "height": 1920,
            "start_frame": 0,
            "end_frame": 2,
            "transparent_background": false
        }),
    );
    let seq_files = seq_res["outcome"]["frame_count"].as_u64().unwrap_or(0);
    assert_eq!(
        seq_files, 2,
        "expected 2 exported png sequence frames: {seq_res}"
    );
    let seq_0 = image::open(seq_dir.join("reel_0001.png"))
        .expect("open seq frame 0")
        .to_rgba8();
    let seq_1 = image::open(seq_dir.join("reel_0002.png"))
        .expect("open seq frame 1")
        .to_rgba8();
    assert_eq!(seq_0.dimensions(), (1080, 1920));
    assert_eq!(seq_1.dimensions(), (1080, 1920));
    let seq_diff_0 = mean_rgb_diff(&f_reel_0, &seq_0);
    assert!(
        seq_diff_0 < 5.0,
        "PNG sequence frame 0 (0ms) must match render_timeline_frame (diff={seq_diff_0:.2})"
    );
    let fps_val = seq_res["outcome"]["fps"].as_f64().unwrap_or(30.0);
    let t1_ms = ((1.0 / fps_val) * 1000.0).round() as u32;
    let preview_1 = render_frame(
        &mut mcp,
        &project_path,
        t1_ms,
        &scratch.path("p2_seq_ref_1.png"),
    );
    let seq_diff_1 = mean_rgb_diff(&preview_1, &seq_1);
    assert!(
        seq_diff_1 < 5.0,
        "PNG sequence frame 1 ({t1_ms}ms) must match render_timeline_frame (diff={seq_diff_1:.2})"
    );

    // Preflight + collect_project_assets (assert real `missing` array and collected counts!)
    let pf = mcp.call_ok("preflight_project", json!({ "project_path": project_path }));
    assert_eq!(pf["ok"], true, "preflight failed: {pf}");
    let collected = mcp.call_ok(
        "collect_project_assets",
        json!({ "project_path": project_path }),
    );
    let missing_assets = collected["missing"]
        .as_array()
        .expect("collect_project_assets must return `missing` array");
    assert!(
        missing_assets.is_empty(),
        "collect_project_assets reported missing assets: {missing_assets:?}"
    );
    let copied_n = collected["copied"].as_array().map_or(0, Vec::len);
    let reused_n = collected["reused"].as_array().map_or(0, Vec::len);
    let inside_n = collected["already_inside_count"].as_u64().unwrap_or(0) as usize;
    assert!(
        copied_n + reused_n + inside_n > 0,
        "collect_project_assets must account for >= 1 asset: {collected}"
    );

    // Fresh subprocess reload parity
    drop(mcp);
    let mut mcp_fresh = McpSubprocess::spawn();
    let fresh_comp = mcp_fresh.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert_eq!(fresh_comp["depth_camera"]["enabled"], true);
    assert_eq!(
        fresh_comp["particle_layers"].as_array().map(Vec::len),
        Some(1)
    );
    let fresh_mo = mcp_fresh.call_ok("get_mograph_state", json!({ "project_path": project_path }));
    assert_eq!(fresh_mo["trim_paths"].as_array().map(Vec::len), Some(1));
    let fresh_cel = mcp_fresh.call_ok("get_cel_timesheet", json!({ "project_path": project_path }));
    assert_eq!(fresh_cel["cel_timesheet"]["total_frames"], 12);
    let fresh_insp = mcp_fresh.call_ok("inspect_project", json!({ "project_path": project_path }));
    assert_eq!(fresh_insp["timeline"]["width"], 1080);
    assert_eq!(fresh_insp["timeline"]["height"], 1920);
}

// ============================================================================
// 作品 3: 多層ポスター・レタッチ & PSD 往復
// ============================================================================
#[test]
fn production_3_multilayer_poster_retouch_psd_roundtrip_via_real_mcp() {
    let scratch = ScratchDir::new("prod3");
    let project_path = scratch.path_str("poster.sht");
    let w = 320_u32;
    let h = 240_u32;

    let mut mcp = McpSubprocess::spawn();
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Production3 Poster",
            "width": w,
            "height": h,
        }),
    );

    let export_png = |c: &mut McpSubprocess, name: &str| -> RgbaImage {
        let p = scratch.path(name);
        c.call_ok(
            "export_image",
            json!({
                "project_path": project_path,
                "output_path": p.to_string_lossy(),
                "format": "png"
            }),
        );
        image::open(&p).expect("open exported png").to_rgba8()
    };

    // Base solid background layer + hidden layer for PSD polarity check
    let base_res = mcp.call_ok(
        "add_layer",
        json!({
            "project_path": project_path,
            "name": "Background",
            "kind": "solid_fill",
            "fill_hex": "#284664"
        }),
    );
    let bg_layer_id = base_res["project"]["layers"]
        .as_array()
        .expect("layers")
        .iter()
        .find(|l| l["name"] == "Background")
        .and_then(|l| l["id"].as_str())
        .expect("bg layer id")
        .to_string();
    let img_after_bg = export_png(&mut mcp, "p3_01_bg.png");

    let hidden_res = mcp.call_ok(
        "add_layer",
        json!({
            "project_path": project_path,
            "name": "HiddenGuide",
            "kind": "solid_fill",
            "fill_hex": "#ff00ff"
        }),
    );
    let hidden_id = hidden_res["project"]["layers"]
        .as_array()
        .expect("layers")
        .iter()
        .find(|l| l["name"] == "HiddenGuide")
        .and_then(|l| l["id"].as_str())
        .expect("hidden id")
        .to_string();
    mcp.call_ok(
        "update_layer",
        json!({
            "project_path": project_path,
            "layer_id": hidden_id,
            "visible": false
        }),
    );

    // Shape layer + transform
    let shape_res = mcp.call_ok(
        "add_shape_layer",
        json!({
            "project_path": project_path,
            "name": "AccentBox",
            "kind": "rectangle",
            "width_px": 140,
            "height_px": 100,
            "fill_hex": "#e65032"
        }),
    );
    let shape_id = shape_res["project"]["layers"]
        .as_array()
        .expect("layers")
        .iter()
        .find(|l| l["name"] == "AccentBox")
        .and_then(|l| l["id"].as_str())
        .expect("shape id")
        .to_string();
    let img_after_shape = export_png(&mut mcp, "p3_02_shape.png");
    assert!(
        mean_rgb_diff(&img_after_bg, &img_after_shape) > 5.0,
        "shape layer must visibly render"
    );

    mcp.call_ok(
        "set_layer_transform",
        json!({
            "project_path": project_path,
            "layer_id": shape_id,
            "offset_x": 30.0,
            "offset_y": -20.0,
            "scale_x": 1.15,
            "scale_y": 1.15,
            "rotation_deg": 12.0
        }),
    );
    let img_after_xform = export_png(&mut mcp, "p3_03_xform.png");
    assert!(
        mean_rgb_diff(&img_after_shape, &img_after_xform) > 2.0,
        "layer transform must visibly move/rotate shape"
    );

    // Text layer
    mcp.call_ok(
        "add_text_layer",
        json!({
            "project_path": project_path,
            "name": "PosterTitle",
            "text": "POSTER",
            "font_size": 42.0,
            "color_hex": "#fff8d6"
        }),
    );
    let img_after_text = export_png(&mut mcp, "p3_04_text.png");
    assert!(
        mean_rgb_diff(&img_after_xform, &img_after_text) > 1.0,
        "text layer must visibly render"
    );

    // Layer effect (drop shadow)
    mcp.call_ok(
        "add_layer_effect",
        json!({
            "project_path": project_path,
            "layer_id": shape_id,
            "id": "fx_shadow",
            "kind": "drop_shadow",
            "color_hex": "#000000",
            "opacity": 0.85,
            "offset_x": 10.0,
            "offset_y": 10.0,
            "blur_radius": 8.0
        }),
    );
    let img_after_fx = export_png(&mut mcp, "p3_05_fx.png");
    assert!(
        mean_rgb_diff(&img_after_text, &img_after_fx) > 0.3,
        "layer effect must visibly render"
    );

    // Partial mask created via mask_hide brush stroke -> verify ALL 3 mask states!
    mcp.call_ok(
        "append_layer_brush_stroke",
        json!({
            "project_path": project_path,
            "layer_id": shape_id,
            "mode": "mask_hide",
            "radius_px": 32.0,
            "hardness": 1.0,
            "opacity": 1.0,
            "points": [{ "x": 190.0, "y": 100.0 }, { "x": 190.0, "y": 100.0 }]
        }),
    );
    let img_mask_normal = export_png(&mut mcp, "p3_06_mask_normal.png");
    assert!(
        changed_pixel_count(&img_after_fx, &img_mask_normal, 2) > 100,
        "partial mask_hide stroke must hide pixels"
    );

    mcp.call_ok(
        "set_layer_mask_options",
        json!({
            "project_path": project_path,
            "layer_id": shape_id,
            "mask_disabled": true
        }),
    );
    let img_mask_disabled = export_png(&mut mcp, "p3_07_mask_disabled.png");
    assert!(
        mean_rgb_diff(&img_mask_normal, &img_mask_disabled) > 1.0,
        "disabling mask must restore hidden pixels"
    );
    assert!(
        mean_rgb_diff(&img_after_fx, &img_mask_disabled) < 0.5,
        "disabling mask must match unmasked layer output"
    );

    mcp.call_ok(
        "set_layer_mask_options",
        json!({
            "project_path": project_path,
            "layer_id": shape_id,
            "mask_disabled": false,
            "mask_inverted": true
        }),
    );
    let img_mask_inverted = export_png(&mut mcp, "p3_08_mask_inverted.png");
    assert!(
        mean_rgb_diff(&img_mask_normal, &img_mask_inverted) > 2.0,
        "inverting partial mask must swap visible/hidden regions"
    );
    assert!(
        mean_rgb_diff(&img_mask_disabled, &img_mask_inverted) > 2.0,
        "inverted mask must differ from disabled mask"
    );

    // Paint layer + selection clipping: brush crossing boundary MUST only paint inside selection!
    mcp.call_ok(
        "set_selection",
        json!({
            "project_path": project_path,
            "shape": "rectangle",
            "x": 20.0,
            "y": 20.0,
            "width": 70.0,
            "height": 70.0,
            "feather_px": 0.0,
            "inverted": false
        }),
    );
    let px_out_before = mcp.call_ok(
        "sample_photo_pixel",
        json!({ "project_path": project_path, "x": 115, "y": 55 }),
    );
    mcp.call_ok(
        "append_layer_brush_stroke",
        json!({
            "project_path": project_path,
            "layer_id": bg_layer_id,
            "mode": "paint",
            "color_hex": "#00ffaa",
            "radius_px": 18.0,
            "hardness": 1.0,
            "opacity": 1.0,
            "points": [{ "x": 55.0, "y": 55.0 }, { "x": 125.0, "y": 55.0 }]
        }),
    );
    let px_in_after = mcp.call_ok(
        "sample_photo_pixel",
        json!({ "project_path": project_path, "x": 55, "y": 55 }),
    );
    let px_out_after = mcp.call_ok(
        "sample_photo_pixel",
        json!({ "project_path": project_path, "x": 115, "y": 55 }),
    );
    assert!(
        px_in_after["g"].as_u64().unwrap_or(0) > 200,
        "pixel inside selection must be painted cyan-green, got {px_in_after}"
    );
    assert_eq!(
        px_out_before["hex"], px_out_after["hex"],
        "pixel outside selection must remain protected"
    );

    // Clear selection: per-stroke selection snapshot MUST keep earlier brush stroke clipped!
    mcp.call_ok("clear_selection", json!({ "project_path": project_path }));
    let px_out_after_clear = mcp.call_ok(
        "sample_photo_pixel",
        json!({ "project_path": project_path, "x": 115, "y": 55 }),
    );
    assert_eq!(
        px_out_before["hex"], px_out_after_clear["hex"],
        "pixel outside stroke's captured selection must stay protected even after clear_selection"
    );

    // Export PSD BEFORE master tone_curve / color_wheels (documented PSD v1 boundary!)
    let psd_ref_png = export_png(&mut mcp, "p3_09_psd_ref.png");
    let psd_path = scratch.path("poster.psd");
    mcp.call_ok(
        "export_psd",
        json!({
            "project_path": project_path,
            "output_path": psd_path.to_string_lossy()
        }),
    );

    // Apply master tone curve + color wheels (verify histogram & pixel diffs)
    let hist_before = mcp.call_ok(
        "get_photo_histogram",
        json!({ "project_path": project_path }),
    );
    mcp.call_ok(
        "set_tone_curve",
        json!({
            "project_path": project_path,
            "rgb": [
                { "x": 0.0, "y": 0.0 },
                { "x": 0.4, "y": 0.72 },
                { "x": 1.0, "y": 1.0 }
            ]
        }),
    );
    let img_after_curve = export_png(&mut mcp, "p3_10_curve.png");
    let hist_after = mcp.call_ok(
        "get_photo_histogram",
        json!({ "project_path": project_path }),
    );
    assert!(
        mean_rgb_diff(&psd_ref_png, &img_after_curve) > 5.0,
        "tone curve must visibly shift image pixels"
    );
    assert_ne!(
        hist_before["histogram"]["luma"], hist_after["histogram"]["luma"],
        "histogram luma distribution must change after tone curve"
    );
    let mean_before = hist_before["histogram"]["mean_luminance"]
        .as_f64()
        .expect("mean_luminance before");
    let mean_after = hist_after["histogram"]["mean_luminance"]
        .as_f64()
        .expect("mean_luminance after");
    assert!(
        mean_after > mean_before,
        "midtone lift tone curve must increase mean luminance ({mean_before:.4} -> {mean_after:.4})"
    );

    mcp.call_ok(
        "set_color_wheels",
        json!({
            "project_path": project_path,
            "gamma": { "r": 0.35, "g": -0.05, "b": -0.25 }
        }),
    );
    let img_after_wheels = export_png(&mut mcp, "p3_11_wheels.png");
    assert!(
        mean_rgb_diff(&img_after_curve, &img_after_wheels) > 5.0,
        "color wheels must visibly shift image pixels"
    );

    // Multi-format export: PNG / JPEG / WebP
    for (fmt, ext) in [("png", "png"), ("jpeg", "jpg"), ("webp", "webp")] {
        let out = scratch.path(&format!("poster_out.{ext}"));
        mcp.call_ok(
            "export_image",
            json!({
                "project_path": project_path,
                "output_path": out.to_string_lossy(),
                "format": fmt
            }),
        );
        let decoded = image::open(&out).expect("decode exported image").to_rgba8();
        assert_eq!(decoded.dimensions(), (w, h), "{fmt} dimensions mismatch");
    }

    // PSD round-trip in a separate project matching canvas dimensions:
    // verify dimensions, layer count/names/order, hidden polarity & raster pixels
    // (Note: import_psd appends layers into an existing project canvas without resizing it.)
    let rt_project_path = scratch.path_str("poster_rt.sht");
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": rt_project_path,
            "name": "PosterRT",
            "width": w,
            "height": h
        }),
    );
    let rt_insp = mcp.call_ok(
        "import_psd",
        json!({
            "project_path": rt_project_path,
            "psd_path": psd_path.to_string_lossy()
        }),
    );
    assert_eq!(rt_insp["project"]["canvas"]["width"], w);
    assert_eq!(rt_insp["project"]["canvas"]["height"], h);
    let rt_layers = rt_insp["project"]["layers"].as_array().expect("rt layers");
    assert_eq!(rt_layers.len(), 4, "PSD must preserve all 4 layers");
    let rt_names: Vec<&str> = rt_layers
        .iter()
        .filter_map(|l| l["name"].as_str())
        .collect();
    assert_eq!(
        rt_names,
        vec!["Background", "HiddenGuide", "AccentBox", "PosterTitle"],
        "PSD must preserve layer names and order"
    );
    assert_eq!(
        rt_layers[1]["visible"], false,
        "PSD must preserve hidden layer polarity (visible: false)"
    );
    for layer in rt_layers {
        assert_eq!(
            layer["blend_mode"], "normal",
            "PSD must preserve blend_mode"
        );
        let opacity = layer["opacity"].as_f64().unwrap_or(0.0);
        assert!(
            (opacity - 1.0).abs() < 0.02,
            "PSD must preserve layer opacity, got {opacity}"
        );
    }
    let rt_png_path = scratch.path("p3_rt.png");
    mcp.call_ok(
        "export_image",
        json!({
            "project_path": rt_project_path,
            "output_path": rt_png_path.to_string_lossy(),
            "format": "png"
        }),
    );
    let rt_png = image::open(&rt_png_path).expect("open rt png").to_rgba8();
    let rt_diff = mean_rgb_diff(&psd_ref_png, &rt_png);
    assert!(
        rt_diff < 8.0,
        "PSD round-trip raster image must match pre-master-grade composite (diff={rt_diff:.2})"
    );

    // Step 5: Stepwise Undo/Redo pixel restoration + fresh-process reload after Undo
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let img_after_undo_wheels = export_png(&mut mcp, "p3_undo_wheels.png");
    assert!(
        mean_rgb_diff(&img_after_curve, &img_after_undo_wheels) < 0.5,
        "undo color wheels must restore exact curve image"
    );
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let img_after_undo_curve = export_png(&mut mcp, "p3_undo_curve.png");
    assert!(
        mean_rgb_diff(&psd_ref_png, &img_after_undo_curve) < 0.5,
        "undo tone curve must restore exact pre-curve image"
    );

    // Fresh subprocess reload preserves undone state
    drop(mcp);
    let mut mcp_fresh = McpSubprocess::spawn();
    let fresh_undone = export_png(&mut mcp_fresh, "p3_fresh_undone.png");
    assert!(
        mean_rgb_diff(&psd_ref_png, &fresh_undone) < 0.5,
        "fresh reload after undo must keep undone state"
    );
    let fresh_insp = mcp_fresh.call_ok("inspect_project", json!({ "project_path": project_path }));
    assert_eq!(
        fresh_insp["project"]["layers"].as_array().map(Vec::len),
        Some(4)
    );
    assert_eq!(fresh_insp["project"]["layers"][2]["mask_inverted"], true);

    // Verify Redo restores tone curve (within same session after new edit? No, undo stack is in-memory per session)
    // So test Undo -> Redo round-trip cleanly in this fresh session too:
    mcp_fresh.call_ok(
        "set_tone_curve",
        json!({
            "project_path": project_path,
            "rgb": [
                { "x": 0.0, "y": 0.0 },
                { "x": 0.4, "y": 0.72 },
                { "x": 1.0, "y": 1.0 }
            ]
        }),
    );
    let img_reapplied = export_png(&mut mcp_fresh, "p3_fresh_recurve.png");
    assert!(mean_rgb_diff(&psd_ref_png, &img_reapplied) > 5.0);
    mcp_fresh.call_ok("undo_project", json!({ "project_path": project_path }));
    assert!(mean_rgb_diff(&psd_ref_png, &export_png(&mut mcp_fresh, "p3_fresh_u2.png")) < 0.5);
    mcp_fresh.call_ok("redo_project", json!({ "project_path": project_path }));
    assert!(
        mean_rgb_diff(
            &img_reapplied,
            &export_png(&mut mcp_fresh, "p3_fresh_r2.png")
        ) < 0.5
    );
}
