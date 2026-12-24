//! 利用者シナリオ: 外部アシスタント（MCP）および端末（CLI）から
//! クロマ／ルマキーヤー（#445）・被写体自動追尾／追尾モザイク／ピン追従／部分手動補正（#450, #487）・
//! 手ぶれ自動解析／補正を人間と同じ `.sht` 作品ファイルへ設定・解析・確認・解除し、
//! Preview PNG ↔ Export MP4 一致、冪等性、Undo/Redo、非破壊日本語検証まで実証する（Issue #658）。

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::media_binaries::{media_command, MediaBinary};
use shitateya_lib::headless::McpSession;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_mcp_keyer_tracking_658_{label}_{}_{seq}",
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

struct McpClient<'a> {
    session: McpSession<'a>,
    next_id: AtomicU32,
}

impl<'a> McpClient<'a> {
    fn new(app: &'a ShitateyaApp) -> Self {
        Self {
            session: McpSession::new(app),
            next_id: AtomicU32::new(1),
        }
    }

    fn raw(&self, method: &str, params: Value) -> Value {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        self.session
            .handle_line(&req.to_string())
            .expect("MCP responds")
    }

    fn call_ok(&self, name: &str, args: Value) -> Value {
        let resp = self.raw("tools/call", json!({ "name": name, "arguments": args }));
        assert_eq!(
            resp["result"]["isError"], false,
            "MCP tool '{name}' failed unexpectedly: {resp}"
        );
        resp["result"]["structuredContent"].clone()
    }

    fn call_err(&self, name: &str, args: Value) -> String {
        let resp = self.raw("tools/call", json!({ "name": name, "arguments": args }));
        assert_eq!(
            resp["result"]["isError"], true,
            "MCP tool '{name}' must fail on invalid arguments {args}, got: {resp}"
        );
        resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    }
}

fn run_cli(args: &[&str]) -> (i32, Value, String) {
    let bin = env!("CARGO_BIN_EXE_shitateya");
    let output = Command::new(bin)
        .args(args)
        .output()
        .expect("run shitateya cli binary");
    let code = output.status.code().unwrap_or(-1);
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let parsed =
        serde_json::from_str::<Value>(&stdout).unwrap_or_else(|_| json!({ "raw": stdout }));
    (code, parsed, stderr)
}

fn contains_japanese(text: &str) -> bool {
    text.chars().any(|ch| {
        ('\u{3040}'..='\u{30ff}').contains(&ch) || ('\u{4e00}'..='\u{9fff}').contains(&ch)
    })
}

fn assert_japanese_error_no_english_leak(err: &str, context: &str) {
    assert!(
        contains_japanese(err),
        "[{context}] expected Japanese error message, got: {err}"
    );
    let forbidden = [
        "SyncFailure",
        "Invalid timeline specification",
        "parameter '",
        "keyer.",
        "ClipKeyerSpec",
        "ClipMotionTrackingSpec",
        "ClipStabilizationSpec",
        "CameraMotionSampleSpec",
        "MotionTrack",
        "TrackingRegionSpec",
        "TrackPointSpec",
        "MotionTrackAttachmentSpec",
        "MotionTrackManualOverrideSpec",
        "MotionTrackOverrideKeyframeSpec",
        "MotionTrackPinSpec",
        "StabilizationAnalysisOptions",
        "MotionTrackAnalysisOptions",
        "TrackNotFound",
        "ClipNotFound",
        "must be finite",
        "must be within",
        "must be at least",
        "must not be empty",
        "Chroma/Luma keyer applies to",
        "Motion tracking & stabilization applies to",
        "Stabilization analysis applies to",
        "Motion track analysis applies to",
        "Video source",
        "Video source file does not exist",
    ];
    for needle in forbidden {
        assert!(
            !err.contains(needle),
            "[{context}] leaked raw English '{needle}' in error: {err}"
        );
    }
}

fn write_png(path: &Path, img: &RgbaImage) {
    img.save_with_format(path, ImageFormat::Png)
        .expect("save png");
}

fn write_solid_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    let img = RgbaImage::from_pixel(width, height, Rgba(rgba));
    write_png(path, &img);
}

fn write_green_screen_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 177, 64, 255]));
    // Red subject box in center
    for y in 30..90.min(height) {
        for x in 50..110.min(width) {
            img.put_pixel(x, y, Rgba([220, 40, 40, 255]));
        }
    }
    // Skin-tone region contaminated with green spill (clearly outside key chroma)
    for y in 46..66.min(height) {
        for x in 60..84.min(width) {
            img.put_pixel(x, y, Rgba([235, 225, 130, 255]));
        }
    }
    write_png(path, &img);
}

fn write_luma_subject_png(path: &Path, width: u32, height: u32, bg: [u8; 4], fg: [u8; 4]) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba(bg));
    for y in 35..85.min(height) {
        for x in 50..110.min(width) {
            img.put_pixel(x, y, Rgba(fg));
        }
    }
    write_png(path, &img);
}

fn write_overlay_marker_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    // Small vivid magenta marker centered horizontally at x=34 (left side, matching start box)
    for y in 8..24.min(height) {
        for x in 26..42.min(width) {
            img.put_pixel(x, y, Rgba([255, 0, 255, 255]));
        }
    }
    write_png(path, &img);
}

fn write_moving_object_mp4(path: &Path, width: u32, height: u32, fps: u32, frames: u32) {
    let mut cmd = media_command(MediaBinary::Ffmpeg).expect("resolve ffmpeg");
    cmd.args([
        "-hide_banner",
        "-v",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-s",
        &format!("{width}x{height}"),
        "-r",
        &fps.to_string(),
        "-i",
        "pipe:0",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "12",
        "-preset",
        "ultrafast",
        "-fps_mode",
        "passthrough",
    ])
    .arg(path)
    .stdin(Stdio::piped())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());

    let mut child = cmd.spawn().expect("spawn ffmpeg for moving object mp4");
    {
        let mut stdin = child.stdin.take().expect("ffmpeg stdin");
        let w = width as usize;
        let h = height as usize;
        for f in 0..frames {
            let mut buf = vec![0u8; w * h * 4];
            // Subtle dark slate background
            for y in 0..h {
                for x in 0..w {
                    let idx = (y * w + x) * 4;
                    let base = 28u8 + ((x + y) % 8 == 0) as u8 * 8;
                    buf[idx] = base;
                    buf[idx + 1] = base + 2;
                    buf[idx + 2] = base + 8;
                    buf[idx + 3] = 255;
                }
            }
            // High-contrast moving checkered target box (28x28) sliding left -> right
            let progress = f64::from(f) / f64::from((frames - 1).max(1));
            let bx = (18.0 + progress * 88.0).round() as usize;
            let by = 44usize;
            for dy in 0..28 {
                for dx in 0..28 {
                    let x = bx + dx;
                    let y = by + dy;
                    if x >= w || y >= h {
                        continue;
                    }
                    let idx = (y * w + x) * 4;
                    let quad = ((dx / 7) + (dy / 7)) % 2 == 0;
                    if quad {
                        buf[idx] = 250;
                        buf[idx + 1] = 230;
                        buf[idx + 2] = 60;
                    } else {
                        buf[idx] = 30;
                        buf[idx + 1] = 180;
                        buf[idx + 2] = 240;
                    }
                    buf[idx + 3] = 255;
                }
            }
            stdin.write_all(&buf).expect("write raw frame");
        }
    }
    let output = child.wait_with_output().expect("wait ffmpeg");
    assert!(
        output.status.success(),
        "ffmpeg moving object encode failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn write_jittering_scene_mp4(path: &Path, width: u32, height: u32, fps: u32, frames: u32) {
    let mut cmd = media_command(MediaBinary::Ffmpeg).expect("resolve ffmpeg");
    cmd.args([
        "-hide_banner",
        "-v",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-s",
        &format!("{width}x{height}"),
        "-r",
        &fps.to_string(),
        "-i",
        "pipe:0",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "12",
        "-preset",
        "ultrafast",
        "-fps_mode",
        "passthrough",
    ])
    .arg(path)
    .stdin(Stdio::piped())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());

    let mut child = cmd.spawn().expect("spawn ffmpeg for jittering mp4");
    {
        let mut stdin = child.stdin.take().expect("ffmpeg stdin");
        let w = width as i32;
        let h = height as i32;
        for f in 0..frames {
            // Alternating crisp camera jitter so gaussian smoothing produces clear compensation
            let jx = match f % 4 {
                0 => -10,
                1 => 11,
                2 => -9,
                _ => 10,
            };
            let jy = match f % 4 {
                0 => -6,
                1 => 7,
                2 => 6,
                _ => -7,
            };
            let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
            for y in 0..h {
                for x in 0..w {
                    let sx = x - jx;
                    let sy = y - jy;
                    let idx = ((y * w + x) as usize) * 4;
                    let gx = sx.div_euclid(16);
                    let gy = sy.div_euclid(16);
                    let is_light = (gx + gy).rem_euclid(2) == 0;
                    let is_cross = (sx - w / 2).abs() < 4 || (sy - h / 2).abs() < 4;
                    if is_cross {
                        buf[idx] = 240;
                        buf[idx + 1] = 80;
                        buf[idx + 2] = 60;
                    } else if is_light {
                        buf[idx] = 210;
                        buf[idx + 1] = 215;
                        buf[idx + 2] = 225;
                    } else {
                        buf[idx] = 40;
                        buf[idx + 1] = 52;
                        buf[idx + 2] = 74;
                    }
                    buf[idx + 3] = 255;
                }
            }
            stdin.write_all(&buf).expect("write raw jitter frame");
        }
    }
    let output = child.wait_with_output().expect("wait ffmpeg");
    assert!(
        output.status.success(),
        "ffmpeg jitter encode failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn write_silent_wav(path: &Path, duration_sec: f64) {
    let sample_rate = 16000u32;
    let total_samples = (duration_sec * f64::from(sample_rate)).round() as u32;
    let data_bytes = total_samples * 2;
    let mut bytes = Vec::with_capacity(44 + data_bytes as usize);
    bytes.extend_from_slice(b"RIFF");
    bytes.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    bytes.extend_from_slice(b"WAVEfmt ");
    bytes.extend_from_slice(&16u32.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.extend_from_slice(&sample_rate.to_le_bytes());
    bytes.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    bytes.extend_from_slice(&2u16.to_le_bytes());
    bytes.extend_from_slice(&16u16.to_le_bytes());
    bytes.extend_from_slice(b"data");
    bytes.extend_from_slice(&data_bytes.to_le_bytes());
    bytes.resize(44 + data_bytes as usize, 0);
    fs::write(path, bytes).expect("write silent wav");
}

fn decode_mp4_frame_at_ms(mp4_path: &Path, out_png: &Path, time_ms: u32) -> RgbaImage {
    let mut cmd = media_command(MediaBinary::Ffmpeg).expect("resolve ffmpeg");
    let ts = format!("{:.3}", f64::from(time_ms) / 1000.0);
    let output = cmd
        .args(["-hide_banner", "-v", "error", "-y", "-ss", &ts, "-i"])
        .arg(mp4_path)
        .args(["-frames:v", "1", "-fps_mode", "passthrough"])
        .arg(out_png)
        .output()
        .expect("decode mp4 frame");
    assert!(
        output.status.success(),
        "ffmpeg decode failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    image::open(out_png).expect("open decoded png").to_rgba8()
}

fn region_mean_rgb(img: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> [f64; 3] {
    let mut sum = [0.0f64; 3];
    let mut count = 0.0f64;
    for y in y0..y1.min(img.height()) {
        for x in x0..x1.min(img.width()) {
            let p = img.get_pixel(x, y).0;
            sum[0] += f64::from(p[0]);
            sum[1] += f64::from(p[1]);
            sum[2] += f64::from(p[2]);
            count += 1.0;
        }
    }
    [
        sum[0] / count.max(1.0),
        sum[1] / count.max(1.0),
        sum[2] / count.max(1.0),
    ]
}

fn image_mae(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions(), "dimension mismatch");
    let mut sum = 0.0f64;
    let mut count = 0.0f64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            sum += (f64::from(pa.0[c]) - f64::from(pb.0[c])).abs();
            count += 1.0;
        }
    }
    sum / count.max(1.0)
}

fn region_mae(a: &RgbaImage, b: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions(), "dimension mismatch");
    let mut sum = 0.0f64;
    let mut count = 0.0f64;
    for y in y0..y1.min(a.height()) {
        for x in x0..x1.min(a.width()) {
            let pa = a.get_pixel(x, y).0;
            let pb = b.get_pixel(x, y).0;
            for c in 0..3 {
                sum += (f64::from(pa[c]) - f64::from(pb[c])).abs();
                count += 1.0;
            }
        }
    }
    sum / count.max(1.0)
}

fn image_psnr(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions(), "dimension mismatch");
    let mut mse = 0.0f64;
    let mut count = 0.0f64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            let d = f64::from(pa.0[c]) - f64::from(pb.0[c]);
            mse += d * d;
            count += 1.0;
        }
    }
    mse /= count.max(1.0);
    if mse <= 1e-9 {
        99.0
    } else {
        10.0 * (255.0_f64 * 255.0 / mse).log10()
    }
}

fn magenta_centroid_x(img: &RgbaImage) -> Option<(f64, usize)> {
    let mut sum_x = 0.0f64;
    let mut count = 0usize;
    for y in 0..img.height() {
        for x in 0..img.width() {
            let [r, g, b, _] = img.get_pixel(x, y).0;
            if r > 170 && g < 90 && b > 170 {
                sum_x += f64::from(x);
                count += 1;
            }
        }
    }
    (count >= 20).then_some((sum_x / count as f64, count))
}

fn render_preview(
    mcp: &McpClient<'_>,
    project_path: &str,
    time_ms: u32,
    out_png: &Path,
) -> RgbaImage {
    mcp.call_ok(
        "render_timeline_frame",
        json!({
            "project_path": project_path,
            "time_ms": time_ms,
            "output_path": out_png.to_string_lossy(),
        }),
    );
    image::open(out_png).expect("open preview png").to_rgba8()
}

fn export_mp4(mcp: &McpClient<'_>, project_path: &str, out_mp4: &Path) {
    mcp.call_ok(
        "export_video",
        json!({
            "project_path": project_path,
            "output_path": out_mp4.to_string_lossy(),
            "quality": "draft",
        }),
    );
    assert!(out_mp4.is_file(), "exported mp4 must exist");
}

fn create_base_project(mcp: &McpClient<'_>, project_path: &str, name: &str, fps: u32) {
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": name,
            "width": 160,
            "height": 120,
            "fps": fps,
            "background_hex": "#101418",
        }),
    );
}

#[test]
fn scenario_tools_list_exposes_138_tools_including_keyer_tracking() {
    let app = ShitateyaApp::with_in_memory_presets();
    let full_session = McpSession::with_exposure(
        &app,
        shitateya_core::features::agent_bridge::domain::McpToolExposureConfig::full(),
    );
    let listed = full_session
        .handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#)
        .expect("full tools/list responds");
    let tools = listed["result"]["tools"].as_array().expect("tools array");
    assert_eq!(
        tools.len(),
        150,
        "expected exact 150 MCP tools (147 catalog + 3 meta) in full mode"
    );
    let names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
    for expected in [
        "get_clip_keyer_tracking_state",
        "set_clip_keyer",
        "set_clip_motion_tracking",
        "analyze_clip_motion_track",
        "analyze_clip_stabilization",
    ] {
        assert!(
            names.contains(&expected),
            "tools/list must include '{expected}'"
        );
    }
}

#[test]
fn scenario_1_keyer_chroma_spill_choke_feather_invert_luma_and_idempotency() {
    let dir = ScratchDir::new("keyer");
    let project_path = dir.path_str("keyer.sht");
    let bg_png = dir.path("bg_blue.png");
    let gs_png = dir.path("green_screen.png");
    let luma_black_png = dir.path("luma_black.png");
    let luma_white_png = dir.path("luma_white.png");

    write_solid_png(&bg_png, 160, 120, [0, 68, 255, 255]);
    write_green_screen_png(&gs_png, 160, 120);
    write_luma_subject_png(
        &luma_black_png,
        160,
        120,
        [8, 8, 8, 255],
        [245, 240, 230, 255],
    );
    write_luma_subject_png(
        &luma_white_png,
        160,
        120,
        [248, 248, 248, 255],
        [20, 40, 200, 255],
    );

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    create_base_project(&mcp, &project_path, "Keyer658", 15);

    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v1", "id": "clip_bg",
            "name": "BlueBG", "source_path": bg_png.to_string_lossy(),
            "start_ms": 0, "duration_ms": 3600, "placement_mode": "exact",
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v2", "id": "clip_gs",
            "name": "GreenFG", "source_path": gs_png.to_string_lossy(),
            "start_ms": 0, "duration_ms": 1200, "placement_mode": "exact",
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v2", "id": "clip_luma_blk",
            "name": "LumaBlk", "source_path": luma_black_png.to_string_lossy(),
            "start_ms": 1200, "duration_ms": 1200, "placement_mode": "exact",
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v2", "id": "clip_luma_wht",
            "name": "LumaWht", "source_path": luma_white_png.to_string_lossy(),
            "start_ms": 2400, "duration_ms": 1200, "placement_mode": "exact",
        }),
    );

    // Baseline frame at t=300ms: green background hides blue layer
    let base_png = render_preview(&mcp, &project_path, 300, &dir.path("base.png"));
    let base_bg = region_mean_rgb(&base_png, 5, 5, 35, 25);
    assert!(
        base_bg[1] > base_bg[2] + 60.0,
        "baseline corner must be green, got {base_bg:?}"
    );

    // Apply Chroma Key via MCP
    let set_resp = mcp.call_ok(
        "set_clip_keyer",
        json!({
            "project_path": project_path,
            "clip_id": "clip_gs",
            "mode": "chroma",
            "key_color_hex": "#00b140",
            "similarity": 0.28,
            "smoothness": 0.07,
            "spill_suppression": 0.85,
        }),
    );
    assert_eq!(set_resp["changed"], true);

    // Read-only state check must not mutate .sht or Undo/Redo flags
    let sht_before_get = fs::read(&project_path).expect("read sht");
    let state_clip = mcp.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path, "clip_id": "clip_gs" }),
    );
    assert_eq!(state_clip["has_active_keyer"], true);
    assert_eq!(state_clip["keyer"]["mode"], "chroma");
    assert_eq!(state_clip["keyer"]["key_color"], json!([0, 177, 64]));
    let state_all = mcp.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path }),
    );
    assert_eq!(state_all["active_keyer_clip_ids"], json!(["clip_gs"]));
    assert_eq!(fs::read(&project_path).expect("read sht"), sht_before_get);

    // Preview PNG <-> Export MP4 parity after chroma key
    let chroma_png = render_preview(&mcp, &project_path, 300, &dir.path("chroma.png"));
    let chroma_mp4 = dir.path("chroma.mp4");
    export_mp4(&mcp, &project_path, &chroma_mp4);
    let chroma_dec = decode_mp4_frame_at_ms(&chroma_mp4, &dir.path("chroma_dec.png"), 300);

    for (label, img) in [("preview", &chroma_png), ("export", &chroma_dec)] {
        let corner = region_mean_rgb(img, 5, 5, 35, 25);
        let red_box = region_mean_rgb(img, 90, 40, 105, 80);
        assert!(
            corner[2] > corner[1] + 60.0,
            "{label}: chroma-keyed green corner must reveal blue bg, got {corner:?}"
        );
        assert!(
            red_box[0] > red_box[2] + 80.0,
            "{label}: red subject must remain opaque, got {red_box:?}"
        );
    }
    let chroma_psnr = image_psnr(&chroma_png, &chroma_dec);
    assert!(
        chroma_psnr >= 25.0,
        "chroma preview vs export PSNR too low: {chroma_psnr:.2}dB"
    );

    // Spill suppression check: 0.0 vs 0.9 reduces green excess on spill patch
    mcp.call_ok(
        "set_clip_keyer",
        json!({
            "project_path": project_path,
            "clip_id": "clip_gs",
            "spill_suppression": 0.0,
        }),
    );
    let nospill_png = render_preview(&mcp, &project_path, 300, &dir.path("nospill.png"));
    let nospill_rgb = region_mean_rgb(&nospill_png, 64, 50, 80, 62);
    let nospill_excess = nospill_rgb[1] - (nospill_rgb[0] + nospill_rgb[2]) * 0.5;

    mcp.call_ok(
        "set_clip_keyer",
        json!({
            "project_path": project_path,
            "clip_id": "clip_gs",
            "spill_suppression": 0.9,
        }),
    );
    let spill_png = render_preview(&mcp, &project_path, 300, &dir.path("spill.png"));
    let spill_rgb = region_mean_rgb(&spill_png, 64, 50, 80, 62);
    let spill_excess = spill_rgb[1] - (spill_rgb[0] + spill_rgb[2]) * 0.5;
    assert!(
        spill_excess < nospill_excess - 15.0,
        "spill suppression must reduce green excess: nospill={nospill_excess:.2}, spill={spill_excess:.2}"
    );

    // edge_choke (+0.5 erode / -0.5 dilate) and edge_feather (0.5) visibly change border pixels
    mcp.call_ok(
        "set_clip_keyer",
        json!({
            "project_path": project_path,
            "clip_id": "clip_gs",
            "edge_choke": 0.5,
            "edge_feather": 0.0,
        }),
    );
    let choke_pos_png = render_preview(&mcp, &project_path, 300, &dir.path("choke_pos.png"));
    mcp.call_ok(
        "set_clip_keyer",
        json!({
            "project_path": project_path,
            "clip_id": "clip_gs",
            "edge_choke": -0.5,
            "edge_feather": 0.0,
        }),
    );
    let choke_neg_png = render_preview(&mcp, &project_path, 300, &dir.path("choke_neg.png"));
    let choke_diff = region_mae(&choke_pos_png, &choke_neg_png, 44, 24, 58, 96);
    assert!(
        choke_diff > 10.0,
        "edge_choke +0.5 vs -0.5 must modify edge band, got MAE={choke_diff:.2}"
    );

    mcp.call_ok(
        "set_clip_keyer",
        json!({
            "project_path": project_path,
            "clip_id": "clip_gs",
            "edge_choke": 0.0,
            "edge_feather": 0.5,
        }),
    );
    let feather_png = render_preview(&mcp, &project_path, 300, &dir.path("feather.png"));
    let feather_diff = region_mae(&spill_png, &feather_png, 44, 24, 58, 96);
    assert!(
        feather_diff > 5.0,
        "edge_feather 0.5 must soften edge band vs 0.0, got MAE={feather_diff:.2}"
    );

    // Reset choke/feather for invert test via CLI partial update
    mcp.call_ok(
        "set_clip_keyer",
        json!({
            "project_path": project_path,
            "clip_id": "clip_gs",
            "edge_choke": 0.0,
            "edge_feather": 0.0,
            "spill_suppression": 0.85,
        }),
    );
    let cli_payload = json!({ "clip_id": "clip_gs", "invert": true }).to_string();
    let (code, cli_resp, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_clip_keyer",
        &cli_payload,
    ]);
    assert_eq!(code, 0, "CLI set_clip_keyer invert failed: {stderr}");
    assert_eq!(cli_resp["changed"], true);
    assert_eq!(cli_resp["keyer"]["similarity"], 0.28);
    assert_eq!(cli_resp["keyer"]["invert"], true);

    let inv_png = render_preview(&mcp, &project_path, 300, &dir.path("invert.png"));
    let inv_mp4 = dir.path("invert.mp4");
    export_mp4(&mcp, &project_path, &inv_mp4);
    let inv_dec = decode_mp4_frame_at_ms(&inv_mp4, &dir.path("invert_dec.png"), 300);
    for (label, img) in [("inv_preview", &inv_png), ("inv_export", &inv_dec)] {
        let inv_corner = region_mean_rgb(img, 5, 5, 35, 25);
        let inv_red = region_mean_rgb(img, 90, 40, 105, 80);
        // With spill_suppression=0.85 still preserved from the partial update, the opaque
        // green corner is despilled (luma-preserving ~[88, 142, 152]) rather than blue bg [0, 68, 255].
        assert!(
            inv_corner[0] > 50.0 && inv_corner[1] > 110.0 && inv_corner[2] < 200.0,
            "{label}: inverted chroma key keeps despilled foreground corner opaque, got {inv_corner:?}"
        );
        assert!(
            inv_red[2] > inv_red[0] + 60.0,
            "{label}: inverted chroma key cuts out red subject to show blue bg, got {inv_red:?}"
        );
    }

    // bypassed: true and enabled: false -> has_active_keyer: false and matches baseline
    mcp.call_ok(
        "set_clip_keyer",
        json!({ "project_path": project_path, "clip_id": "clip_gs", "bypassed": true }),
    );
    let bp_state = mcp.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path, "clip_id": "clip_gs" }),
    );
    assert_eq!(bp_state["has_active_keyer"], false);
    let bp_png = render_preview(&mcp, &project_path, 300, &dir.path("bypass.png"));
    assert!(
        image_mae(&base_png, &bp_png) < 1.0,
        "bypassed keyer must match baseline"
    );

    mcp.call_ok(
        "set_clip_keyer",
        json!({
            "project_path": project_path, "clip_id": "clip_gs",
            "bypassed": false, "enabled": false,
        }),
    );
    let dis_state = mcp.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path, "clip_id": "clip_gs" }),
    );
    assert_eq!(dis_state["has_active_keyer"], false);
    let dis_png = render_preview(&mcp, &project_path, 300, &dir.path("disabled.png"));
    assert!(
        image_mae(&base_png, &dis_png) < 1.0,
        "enabled: false keyer must match baseline"
    );

    // Restore active chroma key to test uppercase hex idempotency + undo/redo + reload
    mcp.call_ok(
        "set_clip_keyer",
        json!({
            "project_path": project_path,
            "clip_id": "clip_gs",
            "enabled": true,
            "invert": false,
            "mode": "chroma",
            "key_color_hex": "#00b140",
            "similarity": 0.28,
            "smoothness": 0.07,
            "spill_suppression": 0.85,
        }),
    );
    // Luma black & white keyers
    mcp.call_ok(
        "set_clip_keyer",
        json!({
            "project_path": project_path, "clip_id": "clip_luma_blk",
            "mode": "luma", "luma_mode": "black", "luma_min": 0.15, "luma_softness": 0.05,
        }),
    );
    mcp.call_ok(
        "set_clip_keyer",
        json!({
            "project_path": project_path, "clip_id": "clip_luma_wht",
            "mode": "luma", "luma_mode": "white", "luma_max": 0.85, "luma_softness": 0.05,
        }),
    );
    let luma_blk_png = render_preview(&mcp, &project_path, 1500, &dir.path("luma_blk.png"));
    let luma_wht_png = render_preview(&mcp, &project_path, 2700, &dir.path("luma_wht.png"));
    let luma_mp4 = dir.path("luma.mp4");
    export_mp4(&mcp, &project_path, &luma_mp4);
    let luma_blk_dec = decode_mp4_frame_at_ms(&luma_mp4, &dir.path("luma_blk_dec.png"), 1500);
    let luma_wht_dec = decode_mp4_frame_at_ms(&luma_mp4, &dir.path("luma_wht_dec.png"), 2700);
    for (label, img) in [
        ("luma_blk_preview", &luma_blk_png),
        ("luma_blk_export", &luma_blk_dec),
        ("luma_wht_preview", &luma_wht_png),
        ("luma_wht_export", &luma_wht_dec),
    ] {
        let corner = region_mean_rgb(img, 5, 5, 35, 25);
        assert!(
            corner[2] > corner[0] + 100.0 && corner[2] > corner[1] + 60.0,
            "{label}: luma key must reveal blue bg, got {corner:?}"
        );
    }

    // Luma band accepted & persisted
    mcp.call_ok(
        "set_clip_keyer",
        json!({
            "project_path": project_path, "clip_id": "clip_luma_wht",
            "mode": "luma", "luma_mode": "band", "luma_min": 0.2, "luma_max": 0.8,
        }),
    );

    // Idempotency with non-empty Redo stack (can_redo: true) + uppercase hex
    let undo_resp = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(undo_resp["can_redo"], true);
    let sht_before_noop = fs::read(&project_path).expect("read sht before noop");
    let noop_resp = mcp.call_ok(
        "set_clip_keyer",
        json!({
            "project_path": project_path,
            "clip_id": "clip_gs",
            "key_color_hex": "#00B140",
            "similarity": 0.28,
        }),
    );
    assert_eq!(noop_resp["changed"], false);
    assert_eq!(noop_resp["can_redo"], true);
    assert_eq!(
        fs::read(&project_path).expect("read sht after noop"),
        sht_before_noop
    );

    // Redo + reload in fresh ShitateyaApp instance
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    let fresh_app = ShitateyaApp::with_in_memory_presets();
    let fresh_mcp = McpClient::new(&fresh_app);
    let reloaded = fresh_mcp.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path }),
    );
    assert_eq!(
        reloaded["clip_keyers"]["clip_gs"]["key_color"],
        json!([0, 177, 64])
    );
    assert_eq!(
        reloaded["clip_keyers"]["clip_luma_wht"]["luma_mode"],
        "band"
    );

    // Clear + idempotent repeat clear with non-empty Redo stack
    let cleared = mcp.call_ok(
        "set_clip_keyer",
        json!({ "project_path": project_path, "clip_id": "clip_gs", "clear": true }),
    );
    assert_eq!(cleared["changed"], true);
    let after_clear = render_preview(&mcp, &project_path, 300, &dir.path("after_clear.png"));
    assert!(image_mae(&base_png, &after_clear) < 1.0);

    // Create non-empty redo stack while clip_gs remains cleared
    mcp.call_ok(
        "set_clip_keyer",
        json!({ "project_path": project_path, "clip_id": "clip_luma_blk", "clear": true }),
    );
    let u2 = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(u2["can_redo"], true);
    let sht_before_clear_noop = fs::read(&project_path).expect("read sht");
    let clear_noop = mcp.call_ok(
        "set_clip_keyer",
        json!({ "project_path": project_path, "clip_id": "clip_gs", "clear": true }),
    );
    assert_eq!(clear_noop["changed"], false);
    assert_eq!(clear_noop["can_redo"], true);
    assert_eq!(
        fs::read(&project_path).expect("read sht"),
        sht_before_clear_noop
    );

    // Default-value pruning removes keyer entry from clip_keyers
    let pruned = mcp.call_ok(
        "set_clip_keyer",
        json!({
            "project_path": project_path,
            "clip_id": "clip_luma_blk",
            "enabled": false,
            "mode": "chroma",
            "key_color_hex": "#00b140",
            "similarity": 0.28,
            "smoothness": 0.07,
            "spill_suppression": 0.65,
            "luma_mode": "black",
            "luma_min": 0.12,
            "luma_max": 0.88,
            "luma_softness": 0.08,
            "invert": false,
            "edge_choke": 0.0,
            "edge_feather": 0.0,
            "bypassed": false,
        }),
    );
    assert_eq!(pruned["changed"], true);
    assert!(pruned["keyer"].is_null());
}

#[test]
fn scenario_2_motion_track_analysis_mosaic_overrides_pin_and_idempotency() {
    let dir = ScratchDir::new("motion_track");
    let project_path = dir.path_str("tracking.sht");
    let moving_mp4 = dir.path("moving.mp4");
    let overlay_png = dir.path("overlay.png");

    write_moving_object_mp4(&moving_mp4, 160, 120, 15, 18);
    write_overlay_marker_png(&overlay_png, 160, 120);

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    create_base_project(&mcp, &project_path, "Tracking658", 15);

    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v1", "id": "clip_move",
            "name": "Moving", "source_path": moving_mp4.to_string_lossy(),
            "start_ms": 0, "duration_ms": 1200, "placement_mode": "exact",
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v2", "id": "clip_pin_ov",
            "name": "Overlay", "source_path": overlay_png.to_string_lossy(),
            "start_ms": 0, "duration_ms": 1200, "placement_mode": "exact",
        }),
    );

    // Baseline frame before tracking/mosaic/pin
    let base_600 = render_preview(&mcp, &project_path, 600, &dir.path("base_600.png"));

    // Pre-populate stabilization AND pin so we prove analyze_clip_motion_track preserves both!
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({
            "project_path": project_path,
            "clip_id": "clip_move",
            "stabilization": {
                "enabled": true,
                "mode": "translation",
                "strength": 40.0,
                "ref_width": 160,
                "ref_height": 120,
                "samples": [
                    { "frame_index": 0, "time_ms": 0.0, "x": 0.0, "y": 0.0, "rotation_deg": 0.0 },
                    { "frame_index": 1, "time_ms": 100.0, "x": 2.0, "y": 1.0, "rotation_deg": 0.0 }
                ]
            },
            "pin": {
                "source_clip_id": "clip_pin_ov",
                "offset_x": 3.0,
                "offset_y": -1.0
            }
        }),
    );

    // Analyze real moving object MP4 via MCP
    let analyzed = mcp.call_ok(
        "analyze_clip_motion_track",
        json!({
            "project_path": project_path,
            "clip_id": "clip_move",
            "region": { "x": 16.0, "y": 42.0, "width": 32.0, "height": 32.0 },
            "ref_width": 160,
            "ref_height": 120,
            "search_radius": 24,
        }),
    );
    let points = analyzed["motion_track"]["points"]
        .as_array()
        .expect("points array");
    assert!(
        points.len() >= 10,
        "expected >=10 tracked points, got {}",
        points.len()
    );
    let any_found = points.iter().any(|p| p["lost"] == false);
    assert!(any_found, "expected tracked points not all lost");
    let first_cx = points.first().unwrap()["center_x"].as_f64().unwrap();
    let last_cx = points.last().unwrap()["center_x"].as_f64().unwrap();
    assert!(
        last_cx - first_cx > 25.0,
        "expected rightward tracked motion >25px, got first={first_cx:.2}, last={last_cx:.2}"
    );
    // Both stabilization AND pin must still be preserved!
    assert!(
        analyzed["motion_tracking"]["stabilization"].is_object(),
        "analyze_clip_motion_track must preserve existing stabilization"
    );
    assert!(
        analyzed["motion_tracking"]["pin"].is_object(),
        "analyze_clip_motion_track must preserve existing pin"
    );
    let points_snapshot = points.clone();

    // Remove temporary stabilization & pin so mosaic/override frame diffs isolate motion tracking cleanly
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({
            "project_path": project_path,
            "clip_id": "clip_move",
            "clear_stabilization": true,
            "clear_pin": true,
        }),
    );

    // Apply mosaic blur attachment via CLI
    let mosaic_payload = json!({
        "clip_id": "clip_move",
        "motion_track": {
            "attachment": {
                "target_kind": "mosaic_blur",
                "mosaic_block_px": 10,
                "blur_radius_px": 10.0,
                "scale_multiplier": 1.4
            }
        }
    })
    .to_string();
    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_clip_motion_tracking",
        &mosaic_payload,
    ]);
    assert_eq!(code, 0, "CLI mosaic update failed: {stderr}");

    let mosaic_100 = render_preview(&mcp, &project_path, 100, &dir.path("mosaic_100.png"));
    let mosaic_600 = render_preview(&mcp, &project_path, 600, &dir.path("mosaic_600.png"));
    let mosaic_mp4 = dir.path("mosaic.mp4");
    export_mp4(&mcp, &project_path, &mosaic_mp4);
    let mosaic_600_dec = decode_mp4_frame_at_ms(&mosaic_mp4, &dir.path("mosaic_600_dec.png"), 600);
    assert!(
        image_mae(&base_600, &mosaic_600) > 0.5,
        "tracked mosaic must visibly modify t=600ms frame"
    );
    assert!(
        image_psnr(&mosaic_600, &mosaic_600_dec) >= 24.0,
        "mosaic preview vs export PSNR too low"
    );

    // Partial-interval manual override (#487) — RelativeOffset, preserves points!
    let ov_rel = mcp.call_ok(
        "set_clip_motion_tracking",
        json!({
            "project_path": project_path,
            "clip_id": "clip_move",
            "manual_overrides": [{
                "id": "ov_rel",
                "start_ms": 400.0,
                "end_ms": 900.0,
                "offset_x": 42.0,
                "offset_y": -20.0,
                "mode": "relative_offset",
                "feather_ms": 0.0,
                "enabled": true,
                "label": "遮蔽補正"
            }]
        }),
    );
    assert_eq!(
        ov_rel["motion_tracking"]["motion_track"]["points"]
            .as_array()
            .unwrap(),
        &points_snapshot,
        "manual_overrides update must never modify automatic tracked points"
    );

    let ov_100 = render_preview(&mcp, &project_path, 100, &dir.path("ov_100.png"));
    let ov_600 = render_preview(&mcp, &project_path, 600, &dir.path("ov_600.png"));
    let ov_mp4 = dir.path("ov.mp4");
    export_mp4(&mcp, &project_path, &ov_mp4);
    let ov_600_dec = decode_mp4_frame_at_ms(&ov_mp4, &dir.path("ov_600_dec.png"), 600);

    assert!(
        image_mae(&mosaic_100, &ov_100) < 0.5,
        "outside override span [400,900], t=100ms must remain unchanged"
    );
    assert!(
        image_mae(&mosaic_600, &ov_600) > 0.5,
        "inside override span [400,900], t=600ms preview must shift mosaic"
    );
    assert!(
        image_mae(&mosaic_600_dec, &ov_600_dec) > 0.5,
        "inside override span [400,900], t=600ms export must shift mosaic"
    );

    // AbsoluteOffset + keyframes + feather_ms > 0
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({
            "project_path": project_path,
            "clip_id": "clip_move",
            "manual_overrides": [{
                "id": "ov_abs",
                "start_ms": 300.0,
                "end_ms": 1000.0,
                "offset_x": 0.0,
                "offset_y": 0.0,
                "mode": "absolute_offset",
                "feather_ms": 100.0,
                "enabled": true,
                "label": "キーフレーム補正",
                "keyframes": [
                    { "time_ms": 300.0, "offset_x": 0.0, "offset_y": 0.0 },
                    { "time_ms": 1000.0, "offset_x": 70.0, "offset_y": -10.0 }
                ]
            }]
        }),
    );
    let abs_600 = render_preview(&mcp, &project_path, 600, &dir.path("abs_600.png"));
    assert!(
        image_mae(&mosaic_600, &abs_600) > 0.2,
        "absolute_offset keyframe override must modify t=600ms frame"
    );

    // Fresh reload while points, attachment, and manual_overrides (ov_abs w/ keyframes & feather_ms) are active
    let fresh_ov_app = ShitateyaApp::with_in_memory_presets();
    let fresh_ov_mcp = McpClient::new(&fresh_ov_app);
    let reloaded_ov = fresh_ov_mcp.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path, "clip_id": "clip_move" }),
    );
    assert_eq!(
        reloaded_ov["motion_tracking"]["motion_track"]["points"]
            .as_array()
            .unwrap(),
        &points_snapshot
    );
    assert_eq!(
        reloaded_ov["motion_tracking"]["motion_track"]["attachment"]["mosaic_block_px"],
        10
    );
    assert_eq!(
        reloaded_ov["motion_tracking"]["motion_track"]["manual_overrides"][0]["id"],
        "ov_abs"
    );
    assert_eq!(
        reloaded_ov["motion_tracking"]["motion_track"]["manual_overrides"][0]["feather_ms"],
        100.0
    );
    assert_eq!(
        reloaded_ov["motion_tracking"]["motion_track"]["manual_overrides"][0]["keyframes"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    // Identical manual_overrides re-submit under can_redo: true must be a byte-identical no-op
    let u_ov = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(u_ov["can_redo"], true);
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({
            "project_path": project_path,
            "clip_id": "clip_move",
            "motion_track": { "attachment": { "blur_radius_px": 12.0 } }
        }),
    );
    let u_att = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(u_att["can_redo"], true);
    let sht_before_ov_noop = fs::read(&project_path).expect("read sht");
    let ov_noop = mcp.call_ok(
        "set_clip_motion_tracking",
        json!({
            "project_path": project_path,
            "clip_id": "clip_move",
            "manual_overrides": [{
                "id": "ov_abs",
                "start_ms": 300.0,
                "end_ms": 1000.0,
                "offset_x": 0.0,
                "offset_y": 0.0,
                "mode": "absolute_offset",
                "feather_ms": 100.0,
                "enabled": true,
                "label": "キーフレーム補正",
                "keyframes": [
                    { "time_ms": 300.0, "offset_x": 0.0, "offset_y": 0.0 },
                    { "time_ms": 1000.0, "offset_x": 70.0, "offset_y": -10.0 }
                ]
            }]
        }),
    );
    assert_eq!(ov_noop["changed"], false);
    assert_eq!(ov_noop["can_redo"], true);
    assert_eq!(
        fs::read(&project_path).expect("read sht"),
        sht_before_ov_noop
    );

    // Clear manual overrides with [] while preserving points!
    let cleared_ov = mcp.call_ok(
        "set_clip_motion_tracking",
        json!({
            "project_path": project_path,
            "clip_id": "clip_move",
            "manual_overrides": []
        }),
    );
    assert!(
        cleared_ov["motion_tracking"]["motion_track"]
            .get("manual_overrides")
            .and_then(Value::as_array)
            .is_none_or(Vec::is_empty),
        "manual_overrides must be omitted or empty after clearing with []"
    );
    assert_eq!(
        cleared_ov["motion_tracking"]["motion_track"]["points"]
            .as_array()
            .unwrap(),
        &points_snapshot
    );
    let restored_600 = render_preview(&mcp, &project_path, 600, &dir.path("restored_600.png"));
    assert!(image_mae(&mosaic_600, &restored_600) < 0.5);

    // Pin overlay clip v2 to moving clip v1 and verify magenta centroid moves independently of v1
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({
            "project_path": project_path,
            "clip_id": "clip_pin_ov",
            "pin": {
                "source_clip_id": "clip_move",
                "offset_x": 0.0,
                "offset_y": 0.0,
                "lock_x": false,
                "lock_y": false
            }
        }),
    );
    let pin_state = mcp.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path, "clip_id": "clip_pin_ov" }),
    );
    assert_eq!(pin_state["has_pin"], true);
    assert!(pin_state["resolved_pin"].is_object());

    let pin_100 = render_preview(&mcp, &project_path, 100, &dir.path("pin_100.png"));
    let pin_900 = render_preview(&mcp, &project_path, 900, &dir.path("pin_900.png"));
    let pin_mp4 = dir.path("pin.mp4");
    export_mp4(&mcp, &project_path, &pin_mp4);
    let pin_100_dec = decode_mp4_frame_at_ms(&pin_mp4, &dir.path("pin_100_dec.png"), 100);
    let pin_900_dec = decode_mp4_frame_at_ms(&pin_mp4, &dir.path("pin_900_dec.png"), 900);

    let (p100_cx, _) = magenta_centroid_x(&pin_100).expect("magenta at 100ms preview");
    let (p900_cx, _) = magenta_centroid_x(&pin_900).expect("magenta at 900ms preview");
    let (d100_cx, _) = magenta_centroid_x(&pin_100_dec).expect("magenta at 100ms export");
    let (d900_cx, _) = magenta_centroid_x(&pin_900_dec).expect("magenta at 900ms export");
    assert!(
        p900_cx - p100_cx > 20.0,
        "preview pinned v2 overlay centroid must move right: 100ms={p100_cx:.1}, 900ms={p900_cx:.1}"
    );
    assert!(
        d900_cx - d100_cx > 20.0,
        "export pinned v2 overlay centroid must move right: 100ms={d100_cx:.1}, 900ms={d900_cx:.1}"
    );

    // Reverse target_clip_id pin resolution via get_clip_keyer_tracking_state
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({ "project_path": project_path, "clip_id": "clip_pin_ov", "clear_pin": true }),
    );
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({
            "project_path": project_path,
            "clip_id": "clip_move",
            "motion_track": {
                "attachment": {
                    "target_kind": "sticker_image",
                    "target_clip_id": "clip_pin_ov"
                }
            }
        }),
    );
    let rev_state = mcp.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path, "clip_id": "clip_pin_ov" }),
    );
    assert!(
        rev_state["resolved_pin"].is_object(),
        "reverse target_clip_id pin must resolve in get_clip_keyer_tracking_state"
    );

    // Mutual preservation on clear_pin (keeps motion_track & stabilization) AND clear_motion_track (keeps stabilization & pin)
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({
            "project_path": project_path,
            "clip_id": "clip_move",
            "stabilization": {
                "enabled": true, "mode": "translation", "strength": 50.0,
                "ref_width": 160, "ref_height": 120,
                "samples": [
                    { "frame_index": 0, "time_ms": 0.0, "x": 0.0, "y": 0.0 },
                    { "frame_index": 1, "time_ms": 100.0, "x": 4.0, "y": -2.0 }
                ]
            },
            "pin": { "source_clip_id": "clip_pin_ov", "offset_x": 1.0, "offset_y": 2.0 }
        }),
    );
    // Identical pin re-submit + identical motion_track attachment under can_redo: true
    let u_pin = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(u_pin["can_redo"], true);
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({
            "project_path": project_path,
            "clip_id": "clip_move",
            "clear_pin": true
        }),
    );
    let after_clr_pin = mcp.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path, "clip_id": "clip_move" }),
    );
    assert!(after_clr_pin["motion_tracking"]["pin"].is_null());
    assert!(after_clr_pin["motion_tracking"]["motion_track"].is_object());
    assert!(after_clr_pin["motion_tracking"]["stabilization"].is_object());
    // Restore pin via undo (now we also have can_redo: true!) and verify identical pin/motion_track/repeat clear_pin
    let u_after_clr_pin = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(u_after_clr_pin["can_redo"], true);
    let sht_before_pin_noop = fs::read(&project_path).expect("read sht");
    let pin_noop = mcp.call_ok(
        "set_clip_motion_tracking",
        json!({
            "project_path": project_path,
            "clip_id": "clip_move",
            "pin": { "source_clip_id": "clip_pin_ov", "offset_x": 1.0, "offset_y": 2.0 },
            "motion_track": {
                "attachment": {
                    "target_kind": "sticker_image",
                    "target_clip_id": "clip_pin_ov"
                }
            }
        }),
    );
    assert_eq!(pin_noop["changed"], false);
    assert_eq!(pin_noop["can_redo"], true);
    assert_eq!(
        fs::read(&project_path).expect("read sht"),
        sht_before_pin_noop
    );

    // Clear motion_track while stabilization & pin exist -> preserves both
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({ "project_path": project_path, "clip_id": "clip_move", "clear_motion_track": true }),
    );
    let after_clr_mt = mcp.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path, "clip_id": "clip_move" }),
    );
    assert!(after_clr_mt["motion_tracking"]["motion_track"].is_null());
    assert!(after_clr_mt["motion_tracking"]["stabilization"].is_object());
    assert!(after_clr_mt["motion_tracking"]["pin"].is_object());

    // Idempotent clear_motion_track with can_redo: true
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({ "project_path": project_path, "clip_id": "clip_move", "clear_pin": true }),
    );
    let u = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(u["can_redo"], true);
    let sht_before = fs::read(&project_path).expect("read sht");
    let noop = mcp.call_ok(
        "set_clip_motion_tracking",
        json!({ "project_path": project_path, "clip_id": "clip_move", "clear_motion_track": true }),
    );
    assert_eq!(noop["changed"], false);
    assert_eq!(noop["can_redo"], true);
    assert_eq!(fs::read(&project_path).expect("read sht"), sht_before);

    // Unset repeat clear: true and clear_pin: true and manual_overrides: [] on clip_pin_ov (unanalyzed/empty)
    let noop_all = mcp.call_ok(
        "set_clip_motion_tracking",
        json!({ "project_path": project_path, "clip_id": "clip_pin_ov", "clear": true }),
    );
    assert_eq!(noop_all["changed"], false);
    assert_eq!(noop_all["can_redo"], true);
    let noop_cpin = mcp.call_ok(
        "set_clip_motion_tracking",
        json!({ "project_path": project_path, "clip_id": "clip_pin_ov", "clear_pin": true }),
    );
    assert_eq!(noop_cpin["changed"], false);
    assert_eq!(noop_cpin["can_redo"], true);
    let noop_empty_ov = mcp.call_ok(
        "set_clip_motion_tracking",
        json!({ "project_path": project_path, "clip_id": "clip_pin_ov", "manual_overrides": [] }),
    );
    assert_eq!(noop_empty_ov["changed"], false);
    assert_eq!(noop_empty_ov["can_redo"], true);
    assert_eq!(fs::read(&project_path).expect("read sht"), sht_before);

    // Fresh reload check (stabilization + pin intact; motion_track cleared)
    let fresh_app = ShitateyaApp::with_in_memory_presets();
    let fresh_mcp = McpClient::new(&fresh_app);
    let reloaded = fresh_mcp.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path, "clip_id": "clip_move" }),
    );
    assert!(reloaded["motion_tracking"]["motion_track"].is_null());
    assert!(reloaded["motion_tracking"]["stabilization"].is_object());
    assert!(reloaded["motion_tracking"]["pin"].is_object());
}

#[test]
fn scenario_3_stabilization_analysis_zoom_metrics_and_idempotency() {
    let dir = ScratchDir::new("stabilization");
    let project_path = dir.path_str("stab.sht");
    let jitter_mp4 = dir.path("jitter.mp4");

    write_jittering_scene_mp4(&jitter_mp4, 160, 120, 15, 18);

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    create_base_project(&mcp, &project_path, "Stab658", 15);

    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v1", "id": "clip_jitter",
            "name": "Jitter", "source_path": jitter_mp4.to_string_lossy(),
            "start_ms": 0, "duration_ms": 1200, "placement_mode": "exact",
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v2", "id": "clip_ref",
            "name": "Ref", "source_path": jitter_mp4.to_string_lossy(),
            "start_ms": 0, "duration_ms": 400, "placement_mode": "exact",
        }),
    );

    let base_400 = render_preview(&mcp, &project_path, 400, &dir.path("base_400.png"));

    // Seed motion_track and pin on clip_jitter to verify analyze_clip_stabilization preserves both
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({
            "project_path": project_path,
            "clip_id": "clip_jitter",
            "motion_track": {
                "enabled": false,
                "ref_width": 160,
                "ref_height": 120,
                "points": [{
                    "frame_index": 0, "time_ms": 0.0,
                    "x": 10.0, "y": 10.0, "center_x": 20.0, "center_y": 20.0,
                    "dx": 0.0, "dy": 0.0, "confidence": 1.0, "lost": false
                }]
            },
            "pin": { "source_clip_id": "clip_ref", "offset_x": 5.0, "offset_y": -3.0 }
        }),
    );

    let analyzed = mcp.call_ok(
        "analyze_clip_stabilization",
        json!({
            "project_path": project_path,
            "clip_id": "clip_jitter",
            "mode": "perspective",
            "smoothing_kernel": "gaussian",
            "strength": 85.0,
            "auto_crop": true,
            "max_zoom": 1.35,
        }),
    );
    let samples = analyzed["stabilization"]["samples"]
        .as_array()
        .expect("samples array");
    assert!(samples.len() >= 10, "expected >=10 stabilization samples");
    let max_disp = samples
        .iter()
        .map(|s| {
            s["x"]
                .as_f64()
                .unwrap()
                .abs()
                .max(s["y"].as_f64().unwrap().abs())
        })
        .fold(0.0f64, f64::max);
    assert!(
        max_disp > 1.0,
        "expected non-trivial shake displacement, got {max_disp:.2}"
    );

    let req_zoom = analyzed["required_zoom"].as_f64().unwrap();
    let app_zoom = analyzed["applied_zoom"].as_f64().unwrap();
    assert!(
        req_zoom > 1.0,
        "expected required_zoom > 1.0, got {req_zoom}"
    );
    assert!(
        app_zoom > 1.0 && app_zoom <= 1.35 + 1e-6,
        "expected 1.0 < applied_zoom <= max_zoom(1.35), got {app_zoom}"
    );
    assert!(analyzed["motion_tracking"]["motion_track"].is_object());
    assert!(analyzed["motion_tracking"]["pin"].is_object());

    let state = mcp.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path, "clip_id": "clip_jitter" }),
    );
    assert_eq!(state["has_active_stabilization"], true);

    let stab_400 = render_preview(&mcp, &project_path, 400, &dir.path("stab_400.png"));
    let stab_mp4 = dir.path("stab.mp4");
    export_mp4(&mcp, &project_path, &stab_mp4);
    let stab_400_dec = decode_mp4_frame_at_ms(&stab_mp4, &dir.path("stab_400_dec.png"), 400);
    assert!(
        image_mae(&base_400, &stab_400) > 5.0,
        "stabilized preview frame must visibly differ from unstabilized baseline"
    );
    assert!(
        image_psnr(&stab_400, &stab_400_dec) >= 22.0,
        "stabilized preview vs export PSNR too low"
    );

    // Partial update strength via CLI (20 -> 100) updates zoom metrics while keeping samples
    let p_low =
        json!({ "clip_id": "clip_jitter", "stabilization": { "strength": 20.0 } }).to_string();
    let (c1, r_low, s1) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_clip_motion_tracking",
        &p_low,
    ]);
    assert_eq!(c1, 0, "CLI strength 20 failed: {s1}");
    let z_low = r_low["motion_tracking"]["stabilization"]["required_zoom"]
        .as_f64()
        .unwrap();

    let p_high =
        json!({ "clip_id": "clip_jitter", "stabilization": { "strength": 100.0 } }).to_string();
    let (c2, r_high, s2) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_clip_motion_tracking",
        &p_high,
    ]);
    assert_eq!(c2, 0, "CLI strength 100 failed: {s2}");
    let z_high = r_high["motion_tracking"]["stabilization"]["required_zoom"]
        .as_f64()
        .unwrap();
    assert!(
        (z_high - z_low).abs() > 1e-4,
        "changing strength 20 -> 100 must change required_zoom: low={z_low}, high={z_high}"
    );
    assert_eq!(
        r_high["motion_tracking"]["stabilization"]["samples"]
            .as_array()
            .unwrap()
            .len(),
        samples.len()
    );

    // bypassed: true matches baseline, bypassed: false restores stabilized
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({ "project_path": project_path, "clip_id": "clip_jitter", "stabilization": { "bypassed": true } }),
    );
    let bp_400 = render_preview(&mcp, &project_path, 400, &dir.path("bp_400.png"));
    assert!(image_mae(&base_400, &bp_400) < 1.0);
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({ "project_path": project_path, "clip_id": "clip_jitter", "stabilization": { "bypassed": false } }),
    );
    let unbp_400 = render_preview(&mcp, &project_path, 400, &dir.path("unbp_400.png"));
    assert!(image_mae(&base_400, &unbp_400) > 5.0);

    // Idempotency with can_redo: true
    let u = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(u["can_redo"], true);
    let sht_before = fs::read(&project_path).expect("read sht");
    let noop = mcp.call_ok(
        "set_clip_motion_tracking",
        json!({ "project_path": project_path, "clip_id": "clip_jitter", "stabilization": { "bypassed": true } }),
    );
    assert_eq!(noop["changed"], false);
    assert_eq!(noop["can_redo"], true);
    assert_eq!(fs::read(&project_path).expect("read sht"), sht_before);

    // Redo back to bypassed: false so stabilization is active before clear/undo/reload verification
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));

    // clear_stabilization preserves motion_track & pin
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({ "project_path": project_path, "clip_id": "clip_jitter", "clear_stabilization": true }),
    );
    let after_clr = mcp.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path, "clip_id": "clip_jitter" }),
    );
    assert!(after_clr["motion_tracking"]["stabilization"].is_null());
    assert!(after_clr["motion_tracking"]["motion_track"].is_object());
    assert!(after_clr["motion_tracking"]["pin"].is_object());

    // Undo restores stabilization (with can_redo: true), test repeat clear_stabilization idempotency
    let u_stab = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(u_stab["can_redo"], true);
    let restored_stab = mcp.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path, "clip_id": "clip_jitter" }),
    );
    assert_eq!(
        restored_stab["motion_tracking"]["stabilization"]["samples"]
            .as_array()
            .unwrap()
            .len(),
        samples.len()
    );
    assert!(
        restored_stab["motion_tracking"]["stabilization"]["required_zoom"]
            .as_f64()
            .unwrap()
            > 1.0
    );
    assert!(
        restored_stab["motion_tracking"]["stabilization"]["applied_zoom"]
            .as_f64()
            .unwrap()
            > 1.0
    );

    // Clearing stabilization.samples to [] recomputes required_zoom / applied_zoom back to 1.0
    let cleared_samples = mcp.call_ok(
        "set_clip_motion_tracking",
        json!({
            "project_path": project_path,
            "clip_id": "clip_jitter",
            "stabilization": { "samples": [] }
        }),
    );
    assert_eq!(
        cleared_samples["motion_tracking"]["stabilization"]["required_zoom"],
        1.0
    );
    assert_eq!(
        cleared_samples["motion_tracking"]["stabilization"]["applied_zoom"],
        1.0
    );
    // Restore analyzed stabilization via undo (can_redo: true) before fresh reload
    let u_restore = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(u_restore["can_redo"], true);

    // Reload in fresh ShitateyaApp verifies stabilization samples + zoom metrics + motion_track + pin
    let fresh_app = ShitateyaApp::with_in_memory_presets();
    let fresh_mcp = McpClient::new(&fresh_app);
    let reloaded = fresh_mcp.call_ok(
        "get_clip_keyer_tracking_state",
        json!({ "project_path": project_path, "clip_id": "clip_jitter" }),
    );
    assert_eq!(
        reloaded["motion_tracking"]["stabilization"]["samples"]
            .as_array()
            .unwrap()
            .len(),
        samples.len()
    );
    assert!(
        reloaded["motion_tracking"]["stabilization"]["required_zoom"]
            .as_f64()
            .unwrap()
            > 1.0
    );
    assert!(
        reloaded["motion_tracking"]["stabilization"]["applied_zoom"]
            .as_f64()
            .unwrap()
            > 1.0
    );
    assert!(reloaded["motion_tracking"]["motion_track"].is_object());
    assert!(reloaded["motion_tracking"]["pin"].is_object());

    // Repeat clear_stabilization when already unset under can_redo: true is byte-identical no-op
    mcp.call_ok(
        "set_clip_motion_tracking",
        json!({ "project_path": project_path, "clip_id": "clip_ref", "clear_stabilization": true }),
    );
    let sht_before_clr_noop = fs::read(&project_path).expect("read sht");
    let clr_noop = mcp.call_ok(
        "set_clip_motion_tracking",
        json!({ "project_path": project_path, "clip_id": "clip_ref", "clear_stabilization": true }),
    );
    assert_eq!(clr_noop["changed"], false);
    assert_eq!(clr_noop["can_redo"], true);
    assert_eq!(
        fs::read(&project_path).expect("read sht"),
        sht_before_clr_noop
    );
}

#[test]
fn scenario_4_strict_japanese_validation_and_non_destructive_rejection() {
    let dir = ScratchDir::new("validation");
    let project_path = dir.path_str("val.sht");
    let vid_png = dir.path("vid.png");
    let wav = dir.path("aud.wav");
    write_solid_png(&vid_png, 160, 120, [100, 100, 100, 255]);
    write_silent_wav(&wav, 1.0);

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    create_base_project(&mcp, &project_path, "Val658", 15);
    mcp.call_ok(
        "add_timeline_track",
        json!({ "project_path": project_path, "id": "a1", "name": "Audio", "kind": "audio_bgm" }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v1", "id": "clip_v1",
            "name": "V1", "source_path": vid_png.to_string_lossy(),
            "start_ms": 0, "duration_ms": 1000, "placement_mode": "exact",
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v2", "id": "clip_nested_src",
            "name": "NestedSrc", "source_path": vid_png.to_string_lossy(),
            "start_ms": 0, "duration_ms": 1000, "placement_mode": "exact",
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "a1", "id": "clip_aud",
            "name": "Aud", "source_path": wav.to_string_lossy(),
            "start_ms": 0, "duration_ms": 1000, "placement_mode": "exact",
        }),
    );
    mcp.call_ok(
        "create_compound_clip",
        json!({
            "project_path": project_path,
            "compound_id": "cmp_box",
            "selections": [{ "track_id": "v2", "clip_id": "clip_nested_src" }]
        }),
    );
    // Non-existent video file clip & model3d:// clip for analyze_* guards
    let missing_mp4 = dir.path_str("does_not_exist.mp4");
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v1", "id": "clip_missing_file",
            "name": "MissingFile", "source_path": missing_mp4,
            "start_ms": 1000, "duration_ms": 500, "placement_mode": "exact",
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v1", "id": "clip_model3d",
            "name": "Model3D", "source_path": "model3d://demo/mesh.glb",
            "start_ms": 1500, "duration_ms": 500, "placement_mode": "exact",
        }),
    );
    // Ensure non-empty redo stack exists so we assert can_undo/can_redo stay untouched
    let undo_pre = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(undo_pre["can_redo"], true);
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    // Re-add clip_model3d? Better: toggle a harmless keyer, undo it -> can_undo=true & can_redo=true while all 3 clips exist!
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    mcp.call_ok(
        "set_clip_keyer",
        json!({ "project_path": project_path, "clip_id": "clip_v1", "mode": "chroma" }),
    );
    let pre_snap = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let expected_can_undo = pre_snap["can_undo"].as_bool().unwrap();
    let expected_can_redo = pre_snap["can_redo"].as_bool().unwrap();
    assert!(expected_can_undo && expected_can_redo);

    let before_bytes = fs::read(&project_path).expect("read baseline sht");

    let cases: Vec<(&str, Value, &str)> = vec![
        // Missing / non-video / compound-nested / blank clip_id
        (
            "get_clip_keyer_tracking_state",
            json!({ "project_path": project_path, "clip_id": "clip_missing" }),
            "get_missing",
        ),
        (
            "get_clip_keyer_tracking_state",
            json!({ "project_path": project_path, "clip_id": "clip_aud" }),
            "get_audio",
        ),
        (
            "get_clip_keyer_tracking_state",
            json!({ "project_path": project_path, "clip_id": "clip_nested_src" }),
            "get_nested",
        ),
        (
            "get_clip_keyer_tracking_state",
            json!({ "project_path": project_path, "clip_id": "   " }),
            "get_blank",
        ),
        // set_clip_keyer
        (
            "set_clip_keyer",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "clear": true, "mode": "chroma" }),
            "keyer_clear_conflict",
        ),
        (
            "set_clip_keyer",
            json!({ "project_path": project_path, "clip_id": "clip_v1" }),
            "keyer_empty",
        ),
        (
            "set_clip_keyer",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "mode": null }),
            "keyer_null_only",
        ),
        (
            "set_clip_keyer",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "mode": "rgb" }),
            "keyer_bad_mode",
        ),
        (
            "set_clip_keyer",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "luma_mode": "gray" }),
            "keyer_bad_luma_mode",
        ),
        (
            "set_clip_keyer",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "key_color_hex": "#0f0" }),
            "keyer_hex_short",
        ),
        (
            "set_clip_keyer",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "key_color_hex": "#00ff00ff" }),
            "keyer_hex_alpha",
        ),
        (
            "set_clip_keyer",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "key_color_hex": "00ff00" }),
            "keyer_hex_nohash",
        ),
        (
            "set_clip_keyer",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "key_color_hex": "#00gg00" }),
            "keyer_hex_invalid",
        ),
        (
            "set_clip_keyer",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "key_color_hex": "   " }),
            "keyer_hex_blank",
        ),
        (
            "set_clip_keyer",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "key_color_hex": " #00b140 " }),
            "keyer_hex_padded",
        ),
        (
            "set_clip_keyer",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "similarity": 1.2 }),
            "keyer_sim_range",
        ),
        (
            "set_clip_keyer",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "edge_choke": -1.5 }),
            "keyer_choke_range",
        ),
        (
            "set_clip_keyer",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "mode": "luma", "luma_mode": "band", "luma_min": 0.9, "luma_max": 0.2 }),
            "keyer_band_inverted",
        ),
        (
            "set_clip_keyer",
            json!({ "project_path": project_path, "clip_id": "clip_aud", "mode": "chroma" }),
            "keyer_non_video",
        ),
        (
            "set_clip_keyer",
            json!({ "project_path": project_path, "clip_id": "clip_nested_src", "mode": "chroma" }),
            "keyer_nested",
        ),
        // set_clip_motion_tracking
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "clear": true, "clear_pin": true }),
            "mt_clear_conflict",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1" }),
            "mt_empty",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "motion_track": null }),
            "mt_null_only",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "clear_motion_track": true, "manual_overrides": [] }),
            "mt_clear_mt_conflict",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "clear_stabilization": true, "stabilization": {} }),
            "mt_clear_stab_conflict",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "clear_pin": true, "pin": { "source_clip_id": "clip_v1" } }),
            "mt_clear_pin_conflict",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "manual_overrides": [{ "id": "ov1", "start_ms": 0.0, "end_ms": 100.0 }] }),
            "mt_override_without_track",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "motion_track": { "manual_overrides": [] }, "manual_overrides": [] }),
            "mt_override_dual",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "motion_track": { "unknown_nested": 1 } }),
            "mt_unknown_nested",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "motion_track": { "region": { "x": "NaN", "y": 0.0, "width": 10.0, "height": 10.0 } } }),
            "mt_nested_nan",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "motion_track": { "manual_overrides": [{ "id": "  ", "start_ms": 0.0, "end_ms": 10.0 }] } }),
            "mt_ov_blank_id",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "motion_track": { "manual_overrides": [{ "id": "d", "start_ms": 0.0, "end_ms": 10.0 }, { "id": "d", "start_ms": 20.0, "end_ms": 30.0 }] } }),
            "mt_ov_dup_id",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "motion_track": { "manual_overrides": [{ "id": "badm", "start_ms": 0.0, "end_ms": 10.0, "mode": "warp" }] } }),
            "mt_ov_bad_mode",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "motion_track": { "manual_overrides": [{ "id": "badr", "start_ms": 100.0, "end_ms": 50.0 }] } }),
            "mt_ov_bad_span",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "motion_track": { "manual_overrides": [{ "id": "negf", "start_ms": 0.0, "end_ms": 50.0, "feather_ms": -1.0 }] } }),
            "mt_ov_neg_feather",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "motion_track": { "manual_overrides": [{ "id": "ookf", "start_ms": 100.0, "end_ms": 200.0, "keyframes": [{ "time_ms": 50.0, "offset_x": 0.0, "offset_y": 0.0 }] }] } }),
            "mt_ov_kf_oor",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "motion_track": { "attachment": { "mosaic_block_px": 1 } } }),
            "mt_mosaic_range",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "motion_track": { "attachment": { "target_clip_id": "clip_v1" } } }),
            "mt_self_target",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "motion_track": { "attachment": { "target_clip_id": "clip_nested_src" } } }),
            "mt_nested_target",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "stabilization": { "strength": 150.0 } }),
            "mt_stab_strength",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "stabilization": { "max_zoom": 3.0 } }),
            "mt_stab_zoom",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "pin": { "source_clip_id": "clip_v1" } }),
            "mt_self_pin",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "pin": { "source_clip_id": "clip_aud" } }),
            "mt_audio_pin",
        ),
        (
            "set_clip_motion_tracking",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "pin": { "source_clip_id": "clip_nested_src" } }),
            "mt_nested_pin",
        ),
        // analyze_clip_motion_track
        (
            "analyze_clip_motion_track",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "search_radius": 7 }),
            "an_mt_radius_low",
        ),
        (
            "analyze_clip_motion_track",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "search_radius": 129 }),
            "an_mt_radius_high",
        ),
        (
            "analyze_clip_motion_track",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "ref_width": 8 }),
            "an_mt_ref_w",
        ),
        (
            "analyze_clip_motion_track",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "region": { "width": 1.0 } }),
            "an_mt_region_w",
        ),
        (
            "analyze_clip_motion_track",
            json!({ "project_path": project_path, "clip_id": "cmp_box" }),
            "an_mt_compound",
        ),
        (
            "analyze_clip_motion_track",
            json!({ "project_path": project_path, "clip_id": "clip_aud" }),
            "an_mt_audio",
        ),
        (
            "analyze_clip_motion_track",
            json!({ "project_path": project_path, "clip_id": "clip_missing_file" }),
            "an_mt_missing_file",
        ),
        (
            "analyze_clip_motion_track",
            json!({ "project_path": project_path, "clip_id": "clip_model3d" }),
            "an_mt_model3d",
        ),
        (
            "analyze_clip_motion_track",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "attachment": { "mosaic_block_px": 99 } }),
            "an_mt_att_range",
        ),
        (
            "analyze_clip_motion_track",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "attachment": { "bogus_key": 1 } }),
            "an_mt_att_unknown",
        ),
        (
            "analyze_clip_motion_track",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "attachment": { "target_clip_id": "clip_v1" } }),
            "an_mt_att_self_target",
        ),
        (
            "analyze_clip_motion_track",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "attachment": { "target_clip_id": "clip_aud" } }),
            "an_mt_att_audio_target",
        ),
        (
            "analyze_clip_motion_track",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "attachment": { "target_clip_id": "clip_nested_src" } }),
            "an_mt_att_nested_target",
        ),
        (
            "analyze_clip_motion_track",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "attachment": { "target_clip_id": "no_such_clip" } }),
            "an_mt_att_missing_target",
        ),
        // analyze_clip_stabilization
        (
            "analyze_clip_stabilization",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "mode": "affine" }),
            "an_stab_mode",
        ),
        (
            "analyze_clip_stabilization",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "smoothing_kernel": "cubic" }),
            "an_stab_kernel",
        ),
        (
            "analyze_clip_stabilization",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "strength": 101.0 }),
            "an_stab_strength",
        ),
        (
            "analyze_clip_stabilization",
            json!({ "project_path": project_path, "clip_id": "clip_v1", "max_zoom": 0.9 }),
            "an_stab_zoom",
        ),
        (
            "analyze_clip_stabilization",
            json!({ "project_path": project_path, "clip_id": "cmp_box" }),
            "an_stab_compound",
        ),
        (
            "analyze_clip_stabilization",
            json!({ "project_path": project_path, "clip_id": "clip_missing_file" }),
            "an_stab_missing_file",
        ),
        (
            "analyze_clip_stabilization",
            json!({ "project_path": project_path, "clip_id": "clip_model3d" }),
            "an_stab_model3d",
        ),
    ];

    let candidate_labels = [
        "get_missing",
        "get_audio",
        "get_nested",
        "keyer_non_video",
        "keyer_nested",
        "mt_nested_target",
        "mt_audio_pin",
        "mt_nested_pin",
        "an_mt_audio",
        "an_mt_att_audio_target",
        "an_mt_att_nested_target",
        "an_mt_att_missing_target",
    ];
    for (tool, args, label) in cases {
        let err = mcp.call_err(tool, args);
        assert_japanese_error_no_english_leak(&err, label);
        if candidate_labels.contains(&label) {
            assert!(
                err.contains("clip_v1"),
                "[{label}] expected video clip candidate 'clip_v1' in error: {err}"
            );
        }
    }

    // CLI error path returns non-zero + Japanese error + untouched .sht
    let bad_cli = json!({ "clip_id": "clip_aud", "key_color_hex": "#zzz" }).to_string();
    let (code, _, stderr) = run_cli(&["cli", "apply", &project_path, "set_clip_keyer", &bad_cli]);
    assert_ne!(code, 0, "CLI invalid call must exit non-zero");
    assert_japanese_error_no_english_leak(&stderr, "cli_invalid_keyer");
    assert!(
        stderr.contains("clip_v1"),
        "CLI non-video error must include candidate 'clip_v1': {stderr}"
    );

    let after_insp = mcp.call_ok("inspect_project", json!({ "project_path": project_path }));
    assert_eq!(after_insp["can_undo"].as_bool().unwrap(), expected_can_undo);
    assert_eq!(after_insp["can_redo"].as_bool().unwrap(), expected_can_redo);
    assert_eq!(
        fs::read(&project_path).expect("read sht after validation sweep"),
        before_bytes,
        "invalid inputs must never modify .sht"
    );
}
