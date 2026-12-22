//! 利用者シナリオ: 外部アシスタント（MCP）および端末（CLI）から
//! 2.5D 奥行きカメラ（#496）・トラックマット合成（#497）・決定論的パーティクル（#499）を
//! 人間と同じ `.sht` 作品ファイルへ設定・確認・解除し、確認画像・動画書き出し・非破壊拒否まで一致させる（Issue #621）。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::timeline::adapters::FfmpegVideoExporter;
use shitateya_core::media_binaries::{media_command, MediaBinary};
use shitateya_lib::headless::McpSession;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_mcp_r5_621_{label}_{}_{seq}",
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
        "{context}: エラーが日本語であること: {err}"
    );
    for forbidden in [
        "must be within",
        "must be finite",
        "must not coincide",
        "ParticleLayer not found",
        "Depth plane applies to video track clips only",
        "Unsupported tool",
        "Sync channel failure",
        "Invalid timeline specification",
        "parameter '",
        "CubicBezier",
    ] {
        assert!(
            !err.contains(forbidden),
            "{context}: 英語原文 '{forbidden}' が漏れないこと: {err}"
        );
    }
}

fn write_solid_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    let img = RgbaImage::from_pixel(width, height, Rgba(rgba));
    img.save_with_format(path, ImageFormat::Png)
        .expect("write solid png");
}

fn write_center_rect_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    for y in (height / 4)..(height * 3 / 4) {
        for x in (width / 3)..(width * 2 / 3) {
            img.put_pixel(x, y, Rgba(rgba));
        }
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("write center rect png");
}

fn write_left_half_alpha_matte_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    for y in 0..height {
        for x in 0..(width / 2) {
            img.put_pixel(x, y, Rgba([0, 220, 60, 255]));
        }
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("write alpha matte png");
}

fn write_luma_split_matte_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let v = if x < width / 2 { 255 } else { 0 };
            img.put_pixel(x, y, Rgba([v, v, v, 255]));
        }
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("write luma matte png");
}

fn write_silent_wav(path: &Path, duration_sec: f32) {
    let sr = 16_000u32;
    let num_samples = (sr as f32 * duration_sec) as u32;
    let data_bytes = num_samples * 2;
    let mut buf = Vec::with_capacity(44 + data_bytes as usize);
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    buf.extend_from_slice(b"WAVEfmt ");
    buf.extend_from_slice(&16u32.to_le_bytes());
    buf.extend_from_slice(&1u16.to_le_bytes());
    buf.extend_from_slice(&1u16.to_le_bytes());
    buf.extend_from_slice(&sr.to_le_bytes());
    buf.extend_from_slice(&(sr * 2).to_le_bytes());
    buf.extend_from_slice(&2u16.to_le_bytes());
    buf.extend_from_slice(&16u16.to_le_bytes());
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_bytes.to_le_bytes());
    buf.resize(44 + data_bytes as usize, 0);
    fs::write(path, buf).expect("write silent wav");
}

fn render_png(mcp: &McpClient<'_>, project_path: &str, out: &Path, time_ms: u32) -> RgbaImage {
    mcp.call_ok(
        "render_timeline_frame",
        json!({
            "project_path": project_path,
            "time_ms": time_ms,
            "output_path": out.to_string_lossy(),
        }),
    );
    image::open(out).expect("open rendered png").to_rgba8()
}

fn extract_mp4_frame_at_sec(mp4: &Path, sec: f64) -> RgbaImage {
    let out_png = mp4.with_extension(format!("frame_{:.2}.png", sec));
    let status = media_command(MediaBinary::Ffmpeg)
        .expect("resolve ffmpeg")
        .args([
            "-y",
            "-ss",
            &format!("{sec:.3}"),
            "-i",
            mp4.to_str().unwrap(),
            "-frames:v",
            "1",
            out_png.to_str().unwrap(),
        ])
        .output()
        .expect("ffmpeg extract frame");
    assert!(
        status.status.success(),
        "ffmpeg extract frame failed: {}",
        String::from_utf8_lossy(&status.stderr)
    );
    let img = image::open(&out_png)
        .expect("open extracted frame")
        .to_rgba8();
    let _ = fs::remove_file(&out_png);
    img
}

fn mean_rgb_diff(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(
        a.dimensions(),
        b.dimensions(),
        "image dimensions must match"
    );
    let total_px = (a.width() * a.height()) as f64;
    let sum: f64 = a
        .pixels()
        .zip(b.pixels())
        .map(|(pa, pb)| {
            ((pa[0] as f64 - pb[0] as f64).abs()
                + (pa[1] as f64 - pb[1] as f64).abs()
                + (pa[2] as f64 - pb[2] as f64).abs())
                / 3.0
        })
        .sum();
    sum / total_px
}

fn region_changed_pixels(
    a: &RgbaImage,
    b: &RgbaImage,
    x0: u32,
    y0: u32,
    x1: u32,
    y1: u32,
    thresh: u8,
) -> usize {
    let mut changed = 0usize;
    for y in y0..y1 {
        for x in x0..x1 {
            let pa = a.get_pixel(x, y);
            let pb = b.get_pixel(x, y);
            let max_d = pa[0]
                .abs_diff(pb[0])
                .max(pa[1].abs_diff(pb[1]))
                .max(pa[2].abs_diff(pb[2]));
            if max_d >= thresh {
                changed += 1;
            }
        }
    }
    changed
}

fn mean_rgb_in_rect(img: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> [f64; 3] {
    let mut r = 0.0;
    let mut g = 0.0;
    let mut b = 0.0;
    let mut n = 0.0;
    for y in y0..y1 {
        for x in x0..x1 {
            let p = img.get_pixel(x, y);
            r += p[0] as f64;
            g += p[1] as f64;
            b += p[2] as f64;
            n += 1.0;
        }
    }
    [r / n, g / n, b / n]
}

fn setup_two_video_and_audio_project(
    dir: &ScratchDir,
    mcp: &McpClient<'_>,
    name: &str,
    bg_path: &Path,
    fg_path: &Path,
    audio_path: &Path,
) -> String {
    let project_path = dir.path_str(&format!("{name}.sht"));
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": name,
            "width": 160,
            "height": 90,
            "fps": 10,
            "background_hex": "#101828"
        }),
    );
    mcp.call_ok(
        "add_media_assets",
        json!({
            "project_path": project_path,
            "paths": [
                bg_path.to_string_lossy(),
                fg_path.to_string_lossy(),
                audio_path.to_string_lossy(),
            ]
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "id": "clip_bg",
            "name": "背景",
            "source_path": bg_path.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 2000
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v2",
            "id": "clip_fg",
            "name": "前景",
            "source_path": fg_path.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 2000
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "a_ambient",
            "id": "clip_aud",
            "name": "音声",
            "source_path": audio_path.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 2000
        }),
    );
    project_path
}

#[test]
fn scenario_1_depth_camera_mcp_cli_preview_mp4_reload_undo_and_clear() {
    let dir = ScratchDir::new("depth_camera");
    let bg_png = dir.path("bg.png");
    let fg_png = dir.path("fg.png");
    let wav = dir.path("sil.wav");
    write_solid_png(&bg_png, 160, 90, [24, 52, 128, 255]);
    write_center_rect_png(&fg_png, 160, 90, [235, 90, 45, 255]);
    write_silent_wav(&wav, 2.0);

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    let project_path =
        setup_two_video_and_audio_project(&dir, &mcp, "DepthCam", &bg_png, &fg_png, &wav);

    let baseline = render_png(&mcp, &project_path, &dir.path("dc_base.png"), 1000);

    // 1. 奥行き面を背景(奥)・前景(手前)に配置し、部分更新で他項目が保持されることを確認
    mcp.call_ok(
        "set_clip_depth_plane",
        json!({
            "project_path": project_path,
            "clip_id": "clip_bg",
            "depth_z": -2.0,
            "scale": 1.2,
            "auto_scale_for_depth": true
        }),
    );
    mcp.call_ok(
        "set_clip_depth_plane",
        json!({
            "project_path": project_path,
            "clip_id": "clip_fg",
            "depth_z": 1.8,
            "scale": 1.0,
            "auto_scale_for_depth": false
        }),
    );
    mcp.call_ok(
        "set_clip_depth_plane",
        json!({
            "project_path": project_path,
            "clip_id": "clip_bg",
            "offset_x": 0.12
        }),
    );
    // CLI 経路での set_clip_depth_plane 部分更新確認
    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_clip_depth_plane",
        r#"{"clip_id":"clip_bg","offset_y":0.04}"#,
    ]);
    assert_eq!(code, 0, "cli set_clip_depth_plane failed: {stderr}");
    let state_planes = mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert_eq!(
        state_planes["clip_depth_planes"]["clip_bg"]["depth_z"],
        -2.0
    );
    assert_eq!(state_planes["clip_depth_planes"]["clip_bg"]["scale"], 1.2);
    assert_eq!(
        state_planes["clip_depth_planes"]["clip_bg"]["offset_x"],
        0.12
    );
    assert_eq!(
        state_planes["clip_depth_planes"]["clip_bg"]["offset_y"],
        0.04
    );
    assert_eq!(state_planes["has_active_depth_camera"], false);

    // 2. enabled: false で保存 → has_active_depth_camera は false のまま
    mcp.call_ok(
        "set_depth_camera",
        json!({
            "project_path": project_path,
            "enabled": false,
            "camera_position": [0.8, 0.2, 5.0],
            "camera_target": [0.0, 0.0, 0.0],
            "camera_fov_y_deg": 45.0,
            "dof_enabled": true,
            "dof_focus_mode": "follow_clip",
            "dof_focus_target_clip_id": "clip_fg",
            "dof_focus_range": 0.8,
            "dof_blur_radius": 8.0
        }),
    );
    let state_off = mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert_eq!(state_off["depth_camera"]["enabled"], false);
    assert_eq!(state_off["depth_camera"]["dof_focus_mode"], "follow_clip");
    assert_eq!(
        state_off["depth_camera"]["dof_focus_target_clip_id"],
        "clip_fg"
    );
    assert_eq!(state_off["has_active_depth_camera"], false);

    // 3. CLI で enabled: true へ部分更新（他項目保持を確認）
    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_depth_camera",
        r#"{"enabled":true}"#,
    ]);
    assert_eq!(code, 0, "cli set_depth_camera failed: {stderr}");
    let (code, cli_state, stderr) =
        run_cli(&["cli", "apply", &project_path, "get_compositing_state", "{}"]);
    assert_eq!(code, 0, "cli get_compositing_state failed: {stderr}");
    assert_eq!(cli_state["has_active_depth_camera"], true);
    assert_eq!(
        cli_state["depth_camera"]["dof_focus_target_clip_id"],
        "clip_fg"
    );

    // follow_clip（focus_keyframes なし）が実際に描画に反映されること & auto_scale_for_depth 切替で投影が変わること
    let follow_png = render_png(&mcp, &project_path, &dir.path("dc_follow.png"), 1000);
    assert!(
        mean_rgb_diff(&baseline, &follow_png) > 2.0,
        "follow_clip 有効時に基準フレームと異なる描画になること"
    );
    mcp.call_ok(
        "set_clip_depth_plane",
        json!({
            "project_path": project_path,
            "clip_id": "clip_fg",
            "auto_scale_for_depth": true
        }),
    );
    let autoscale_true_png = render_png(
        &mcp,
        &project_path,
        &dir.path("dc_autoscale_true.png"),
        1000,
    );
    assert!(
        mean_rgb_diff(&follow_png, &autoscale_true_png) > 1.0,
        "auto_scale_for_depth の false/true 切替で前景投影サイズが変わること"
    );
    mcp.call_ok(
        "set_clip_depth_plane",
        json!({
            "project_path": project_path,
            "clip_id": "clip_fg",
            "auto_scale_for_depth": false
        }),
    );

    // 4. 明示 null で dof_focus_target_clip_id を消去 & キーフレーム設定（開始/中間/終了でオフアクシス移動）
    mcp.call_ok(
        "set_depth_camera",
        json!({
            "project_path": project_path,
            "dof_focus_mode": "manual",
            "dof_focus_target_clip_id": null,
            "camera_keyframes": [
                { "time_ms": 0, "position": [-1.8, 0.0, 5.0], "target": [0.0, 0.0, 0.0], "fov_y_deg": 45.0, "roll_deg": 0.0, "easing": "linear" },
                { "time_ms": 2000, "position": [1.8, 0.3, 4.2], "target": [0.0, 0.0, 0.0], "fov_y_deg": 50.0, "roll_deg": 4.0, "easing": "ease_in_out" }
            ],
            "focus_keyframes": [
                { "time_ms": 0, "focus_distance": 3.2, "focus_range": 0.7, "blur_radius": 6.0, "easing": "linear" },
                { "time_ms": 2000, "focus_distance": 7.0, "focus_range": 0.7, "blur_radius": 6.0, "easing": "linear" }
            ]
        }),
    );
    // roll のみ部分更新 → キーフレームが消えないこと
    mcp.call_ok(
        "set_depth_camera",
        json!({
            "project_path": project_path,
            "camera_roll_deg": 2.5
        }),
    );
    let after_partial = mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert!(after_partial["depth_camera"]["dof_focus_target_clip_id"].is_null());
    assert_eq!(after_partial["depth_camera"]["camera_roll_deg"], 2.5);
    assert_eq!(
        after_partial["depth_camera"]["camera_keyframes"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        after_partial["depth_camera"]["focus_keyframes"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    // 5. 新規 ShitateyaApp で .sht 再読込 → 欠落なし
    let reloaded_app = ShitateyaApp::with_in_memory_presets();
    let reloaded_mcp = McpClient::new(&reloaded_app);
    let reloaded = reloaded_mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert_eq!(reloaded["depth_camera"], after_partial["depth_camera"]);
    assert_eq!(
        reloaded["clip_depth_planes"],
        after_partial["clip_depth_planes"]
    );
    assert_eq!(reloaded["has_active_depth_camera"], true);

    // 6. 複数時刻（0ms / 1000ms / 1800ms）で視差変化と PNG↔MP4 一致を検証
    let f0 = render_png(&mcp, &project_path, &dir.path("dc_0.png"), 0);
    let f1000 = render_png(&mcp, &project_path, &dir.path("dc_1000.png"), 1000);
    let f1800 = render_png(&mcp, &project_path, &dir.path("dc_1800.png"), 1800);
    assert!(
        mean_rgb_diff(&baseline, &f1000) > 2.0,
        "2.5D カメラ適用前後で変化すること"
    );
    assert!(
        mean_rgb_diff(&f0, &f1000) > 2.0,
        "カメラキーフレーム移動で 0ms/1000ms が変化すること"
    );
    assert!(
        mean_rgb_diff(&f1000, &f1800) > 2.0,
        "カメラキーフレーム移動で 1000ms/1800ms が変化すること"
    );
    assert!(
        mean_rgb_diff(&f0, &f1800) > 5.0,
        "カメラキーフレーム移動で開始/終了フレームが変化すること"
    );
    // 前後遮蔽確認: 中央前景（橙）が手前で背景（青）に隠れないこと
    let fg_center = mean_rgb_in_rect(&f1000, 70, 35, 90, 55);
    assert!(
        fg_center[0] > 170.0 && fg_center[0] > fg_center[2],
        "2.5D 中央前景クリップが背景の手前に描画されること: {fg_center:?}"
    );

    if FfmpegVideoExporter::is_ffmpeg_available() {
        let mp4 = dir.path("dc.mp4");
        mcp.call_ok(
            "export_video",
            json!({
                "project_path": project_path,
                "output_path": mp4.to_string_lossy(),
                "width": 160,
                "height": 90,
                "fps": 10
            }),
        );
        for (sec, png_img, label) in [
            (0.0, &f0, "0ms"),
            (1.0, &f1000, "1000ms"),
            (1.8, &f1800, "1800ms"),
        ] {
            let mp4_img = extract_mp4_frame_at_sec(&mp4, sec);
            let diff = mean_rgb_diff(png_img, &mp4_img);
            assert!(
                diff < 8.0,
                "2.5D {label}: PNG と MP4 フレームが一致すること (diff={diff:.2})"
            );
        }
    }

    // 7. 明示 [] でキーフレーム消去 & 単体 clear（他方が残る） & Undo/Redo
    mcp.call_ok(
        "set_depth_camera",
        json!({
            "project_path": project_path,
            "camera_keyframes": [],
            "focus_keyframes": []
        }),
    );
    let cleared_kfs = mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert!(
        cleared_kfs["depth_camera"]
            .get("camera_keyframes")
            .is_none()
            || cleared_kfs["depth_camera"]["camera_keyframes"]
                .as_array()
                .unwrap()
                .is_empty()
    );

    mcp.call_ok(
        "set_clip_depth_plane",
        json!({ "project_path": project_path, "clip_id": "clip_bg", "clear": true }),
    );
    let one_cleared = mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert!(one_cleared["clip_depth_planes"].get("clip_bg").is_none());
    assert!(one_cleared["clip_depth_planes"].get("clip_fg").is_some());

    mcp.call_ok(
        "set_depth_camera",
        json!({ "project_path": project_path, "clear": true }),
    );
    let cam_cleared = mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert!(cam_cleared["depth_camera"].is_null());
    assert_eq!(cam_cleared["has_active_depth_camera"], false);

    // Undo で depth_camera 復活、Redo で再び解除
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let after_undo = mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert!(!after_undo["depth_camera"].is_null());
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    let after_redo = mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert!(after_redo["depth_camera"].is_null());

    // 残り奥行き面も解除 → 基準フレームへ戻る
    mcp.call_ok(
        "set_clip_depth_plane",
        json!({ "project_path": project_path, "clip_id": "clip_fg", "clear": true }),
    );
    let restored = render_png(&mcp, &project_path, &dir.path("dc_restored.png"), 1000);
    assert!(mean_rgb_diff(&baseline, &restored) < 0.01);
}

#[test]
fn scenario_2_track_matte_alpha_luma_feather_hide_source_guards_and_clear() {
    let dir = ScratchDir::new("track_matte");
    let subject_png = dir.path("subject_red.png");
    let alpha_matte_png = dir.path("matte_left_green.png");
    let luma_matte_png = dir.path("matte_luma_split.png");
    let wav = dir.path("sil.wav");
    write_solid_png(&subject_png, 160, 90, [220, 40, 40, 255]);
    write_left_half_alpha_matte_png(&alpha_matte_png, 160, 90);
    write_luma_split_matte_png(&luma_matte_png, 160, 90);
    write_silent_wav(&wav, 2.0);

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    let project_path = setup_two_video_and_audio_project(
        &dir,
        &mcp,
        "TrackMatte",
        &subject_png,
        &alpha_matte_png,
        &wav,
    );

    // 3 段循環テスト用に v3 へ第 3 映像クリップを追加
    mcp.call_ok(
        "add_timeline_track",
        json!({ "project_path": project_path, "id": "v3", "name": "Video 3", "kind": "video" }),
    );
    mcp.call_ok(
        "add_media_assets",
        json!({ "project_path": project_path, "paths": [luma_matte_png.to_string_lossy()] }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v3",
            "id": "clip_luma",
            "name": "輝度型",
            "source_path": luma_matte_png.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 2000
        }),
    );

    // alpha マット適用前に clip_luma を非表示にするため、まずは opacity 0 相当でなく別プロジェクトで luma を検証
    mcp.call_ok(
        "update_clip_transform",
        json!({ "project_path": project_path, "track_id": "v3", "clip_id": "clip_luma", "opacity": 0.0 }),
    );
    let unmatted_png = render_png(&mcp, &project_path, &dir.path("tm_base.png"), 500);

    // 1. alpha + hide_matte_source: true
    mcp.call_ok(
        "set_clip_track_matte",
        json!({
            "project_path": project_path,
            "clip_id": "clip_bg",
            "matte_clip_id": "clip_fg",
            "mode": "alpha",
            "hide_matte_source": true,
            "feather_px": 0.0,
            "enabled": true
        }),
    );
    let alpha_png = render_png(&mcp, &project_path, &dir.path("tm_alpha.png"), 500);
    let left = mean_rgb_in_rect(&alpha_png, 10, 20, 60, 70);
    let right = mean_rgb_in_rect(&alpha_png, 100, 20, 150, 70);
    assert!(
        left[0] > 180.0 && left[1] < 80.0,
        "alpha 左側は赤映像が見えること: {left:?}"
    );
    assert!(
        right[0] < 50.0 && right[1] < 60.0,
        "alpha 右側は抜けて暗い背景であること: {right:?}"
    );
    if FfmpegVideoExporter::is_ffmpeg_available() {
        let mp4_alpha = dir.path("tm_alpha.mp4");
        mcp.call_ok(
            "export_video",
            json!({
                "project_path": project_path,
                "output_path": mp4_alpha.to_string_lossy(),
                "width": 160,
                "height": 90,
                "fps": 10
            }),
        );
        let mp4_frame = extract_mp4_frame_at_sec(&mp4_alpha, 0.5);
        assert!(
            mean_rgb_diff(&alpha_png, &mp4_frame) < 6.0,
            "alpha PNG↔MP4 が一致すること"
        );
    }

    // 2. hide_matte_source: false → マット源の緑が見えること
    mcp.call_ok(
        "set_clip_track_matte",
        json!({
            "project_path": project_path,
            "clip_id": "clip_bg",
            "hide_matte_source": false
        }),
    );
    let shown_matte = render_png(&mcp, &project_path, &dir.path("tm_show_src.png"), 500);
    let left_shown = mean_rgb_in_rect(&shown_matte, 10, 20, 60, 70);
    assert!(
        left_shown[1] > 160.0,
        "hide_matte_source=false で緑のマット源が表示されること: {left_shown:?}"
    );

    // 3. enabled: false → 設定保持したまま型抜き一時解除
    mcp.call_ok(
        "set_clip_track_matte",
        json!({
            "project_path": project_path,
            "clip_id": "clip_bg",
            "enabled": false
        }),
    );
    let disabled_state = mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert_eq!(
        disabled_state["clip_track_mattes"]["clip_bg"]["matte_clip_id"],
        "clip_fg"
    );
    assert_eq!(
        disabled_state["clip_track_mattes"]["clip_bg"]["hide_matte_source"],
        false
    );
    assert_eq!(
        disabled_state["clip_track_mattes"]["clip_bg"]["enabled"],
        false
    );
    let disabled_png = render_png(&mcp, &project_path, &dir.path("tm_disabled.png"), 500);
    assert!(
        mean_rgb_diff(&disabled_png, &unmatted_png) < 0.01,
        "enabled=false で型抜きが一時解除され基準フレームに戻ること"
    );

    // 4. alpha_inverted へ部分更新（feather_px と matte_clip_id が保持されること）
    mcp.call_ok(
        "set_clip_track_matte",
        json!({
            "project_path": project_path,
            "clip_id": "clip_bg",
            "enabled": true,
            "hide_matte_source": true,
            "mode": "alpha_inverted"
        }),
    );
    let inv_state = mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert_eq!(
        inv_state["clip_track_mattes"]["clip_bg"]["matte_clip_id"],
        "clip_fg"
    );
    assert_eq!(inv_state["clip_track_mattes"]["clip_bg"]["feather_px"], 0.0);
    let inv_png = render_png(&mcp, &project_path, &dir.path("tm_alpha_inv.png"), 500);
    let left_inv = mean_rgb_in_rect(&inv_png, 10, 20, 60, 70);
    let right_inv = mean_rgb_in_rect(&inv_png, 100, 20, 150, 70);
    assert!(
        left_inv[0] < 50.0,
        "alpha_inverted 左側は抜けること: {left_inv:?}"
    );
    assert!(
        right_inv[0] > 180.0,
        "alpha_inverted 右側は赤映像が見えること: {right_inv:?}"
    );

    if FfmpegVideoExporter::is_ffmpeg_available() {
        let mp4_inv = dir.path("tm_inv.mp4");
        mcp.call_ok(
            "export_video",
            json!({
                "project_path": project_path,
                "output_path": mp4_inv.to_string_lossy(),
                "width": 160,
                "height": 90,
                "fps": 10
            }),
        );
        let mp4_frame = extract_mp4_frame_at_sec(&mp4_inv, 0.5);
        assert!(mean_rgb_diff(&inv_png, &mp4_frame) < 6.0);
    }

    // 5. luma / luma_inverted と feather_px: 6.0 境界ぼかし
    //    alpha フェーズ用に非表示にしていた clip_luma を表示し、clip_fg を隠して輝度マットだけを観測する
    mcp.call_ok(
        "update_clip_transform",
        json!({ "project_path": project_path, "track_id": "v3", "clip_id": "clip_luma", "opacity": 1.0 }),
    );
    mcp.call_ok(
        "update_clip_transform",
        json!({ "project_path": project_path, "track_id": "v2", "clip_id": "clip_fg", "opacity": 0.0 }),
    );
    mcp.call_ok(
        "set_clip_track_matte",
        json!({
            "project_path": project_path,
            "clip_id": "clip_bg",
            "matte_clip_id": "clip_luma",
            "mode": "luma",
            "hide_matte_source": true,
            "feather_px": 0.0
        }),
    );
    let luma_sharp = render_png(&mcp, &project_path, &dir.path("tm_luma_sharp.png"), 500);
    let luma_left = mean_rgb_in_rect(&luma_sharp, 10, 20, 60, 70);
    let luma_right = mean_rgb_in_rect(&luma_sharp, 100, 20, 150, 70);
    assert!(
        luma_left[0] > 180.0 && luma_right[0] < 60.0,
        "luma（非反転）は明るい左側が赤・暗い右側が抜けになること: left={luma_left:?}, right={luma_right:?}"
    );
    if FfmpegVideoExporter::is_ffmpeg_available() {
        let mp4_luma_sharp = dir.path("tm_luma_sharp.mp4");
        mcp.call_ok(
            "export_video",
            json!({
                "project_path": project_path,
                "output_path": mp4_luma_sharp.to_string_lossy(),
                "width": 160,
                "height": 90,
                "fps": 10
            }),
        );
        let mp4_frame = extract_mp4_frame_at_sec(&mp4_luma_sharp, 0.5);
        assert!(
            mean_rgb_diff(&luma_sharp, &mp4_frame) < 6.0,
            "luma PNG↔MP4 が一致すること"
        );
    }
    mcp.call_ok(
        "set_clip_track_matte",
        json!({
            "project_path": project_path,
            "clip_id": "clip_bg",
            "feather_px": 6.0
        }),
    );
    let luma_feather = render_png(&mcp, &project_path, &dir.path("tm_luma_feather.png"), 500);
    let boundary_changed = region_changed_pixels(&luma_sharp, &luma_feather, 74, 10, 86, 80, 12);
    assert!(
        boundary_changed > 20,
        "feather_px=6.0 が境界にぼかし中間画素を生むこと (changed={boundary_changed})"
    );

    mcp.call_ok(
        "set_clip_track_matte",
        json!({
            "project_path": project_path,
            "clip_id": "clip_bg",
            "mode": "luma_inverted"
        }),
    );
    let luma_inv = render_png(&mcp, &project_path, &dir.path("tm_luma_inv.png"), 500);
    assert!(mean_rgb_in_rect(&luma_inv, 100, 20, 150, 70)[0] > 170.0);
    assert!(mean_rgb_in_rect(&luma_inv, 10, 20, 60, 70)[0] < 60.0);

    if FfmpegVideoExporter::is_ffmpeg_available() {
        let mp4_luma = dir.path("tm_luma_inv.mp4");
        mcp.call_ok(
            "export_video",
            json!({
                "project_path": project_path,
                "output_path": mp4_luma.to_string_lossy(),
                "width": 160,
                "height": 90,
                "fps": 10
            }),
        );
        let mp4_frame = extract_mp4_frame_at_sec(&mp4_luma, 0.5);
        assert!(mean_rgb_diff(&luma_inv, &mp4_frame) < 6.0);
    }

    // 6. 自己参照・2/3 段循環・音声・存在しない対象・空白・範囲外が日本語で非破壊拒否される
    // clip_bg -> clip_luma 済みの状態で clip_fg -> clip_bg を張り、3 段循環 C->A (clip_luma -> clip_fg) を拒否
    mcp.call_ok(
        "set_clip_track_matte",
        json!({ "project_path": project_path, "clip_id": "clip_fg", "matte_clip_id": "clip_bg" }),
    );
    let before_errs = fs::read(&project_path).expect("read sht");
    for (label, args) in [
        (
            "self",
            json!({ "project_path": project_path, "clip_id": "clip_bg", "matte_clip_id": "clip_bg" }),
        ),
        (
            "cycle_2",
            json!({ "project_path": project_path, "clip_id": "clip_luma", "matte_clip_id": "clip_bg" }),
        ),
        (
            "cycle_3",
            json!({ "project_path": project_path, "clip_id": "clip_luma", "matte_clip_id": "clip_fg" }),
        ),
        (
            "missing_owner",
            json!({ "project_path": project_path, "clip_id": "no_such", "matte_clip_id": "clip_fg" }),
        ),
        (
            "missing_matte",
            json!({ "project_path": project_path, "clip_id": "clip_bg", "matte_clip_id": "no_such" }),
        ),
        (
            "blank_matte",
            json!({ "project_path": project_path, "clip_id": "clip_bg", "matte_clip_id": "   " }),
        ),
        (
            "audio_owner",
            json!({ "project_path": project_path, "clip_id": "clip_aud", "matte_clip_id": "clip_fg" }),
        ),
        (
            "audio_matte",
            json!({ "project_path": project_path, "clip_id": "clip_bg", "matte_clip_id": "clip_aud" }),
        ),
        (
            "feather_neg",
            json!({ "project_path": project_path, "clip_id": "clip_bg", "feather_px": -1.0 }),
        ),
        (
            "feather_over",
            json!({ "project_path": project_path, "clip_id": "clip_bg", "feather_px": 40.1 }),
        ),
        (
            "missing_matte_on_create",
            json!({ "project_path": project_path, "clip_id": "clip_luma", "mode": "alpha" }),
        ),
    ] {
        let err = mcp.call_err("set_clip_track_matte", args);
        assert_japanese_error_no_english_leak(&err, label);
        if label == "missing_matte" {
            assert!(
                err.contains("clip_fg"),
                "missing_matte に候補 ID を含むこと: {err}"
            );
        }
    }
    // CLI 経路でのトラックマット異常拒否（非ゼロ終了・日本語エラー・英語原文なし）
    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_clip_track_matte",
        r#"{"clip_id":"clip_bg","matte_clip_id":"clip_bg"}"#,
    ]);
    assert_ne!(code, 0, "CLI self-ref track matte must fail");
    assert_japanese_error_no_english_leak(&stderr, "cli self-ref track matte");
    assert_eq!(fs::read(&project_path).expect("sht unchanged"), before_errs);

    // 7. 解除前の基準復帰比較用に v2 / v3 の一時表示設定を alpha フェーズ状態へ戻す
    mcp.call_ok(
        "update_clip_transform",
        json!({ "project_path": project_path, "track_id": "v2", "clip_id": "clip_fg", "opacity": 1.0 }),
    );
    mcp.call_ok(
        "update_clip_transform",
        json!({ "project_path": project_path, "track_id": "v3", "clip_id": "clip_luma", "opacity": 0.0 }),
    );

    // 7. 2 本中 1 本だけ解除 → 他方が残る / CLI 全解除 & Undo/Redo
    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_clip_track_matte",
        r#"{"clip_id":"clip_fg","clear":true}"#,
    ]);
    assert_eq!(code, 0, "cli clear track matte failed: {stderr}");
    let one_left = mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert!(one_left["clip_track_mattes"].get("clip_fg").is_none());
    assert!(one_left["clip_track_mattes"].get("clip_bg").is_some());

    mcp.call_ok(
        "set_clip_track_matte",
        json!({ "project_path": project_path, "clip_id": "clip_bg", "clear": true }),
    );
    let cleared = mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert_eq!(cleared["clip_track_mattes"], json!({}));

    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert!(mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path })
    )["clip_track_mattes"]
        .get("clip_bg")
        .is_some());
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    let after_redo = mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert_eq!(after_redo["clip_track_mattes"], json!({}));

    // clip_fg を透明にしてunmattedと比較する代わりに、全解除でマット源非表示が解けたことを確認
    let cleared_png = render_png(&mcp, &project_path, &dir.path("tm_cleared.png"), 500);
    assert!(mean_rgb_diff(&unmatted_png, &cleared_png) < 0.01);
}

#[test]
fn scenario_3_particles_determinism_overrides_depth_occlusion_cli_undo_and_remove() {
    let dir = ScratchDir::new("particles");
    let bg_png = dir.path("bg.png");
    let fg_png = dir.path("fg.png");
    let wav = dir.path("sil.wav");
    write_solid_png(&bg_png, 160, 90, [18, 24, 38, 255]);
    write_center_rect_png(&fg_png, 160, 90, [215, 70, 50, 255]);
    write_silent_wav(&wav, 2.0);

    let app_a = ShitateyaApp::with_in_memory_presets();
    let mcp_a = McpClient::new(&app_a);
    let proj_a = setup_two_video_and_audio_project(&dir, &mcp_a, "PartA", &bg_png, &fg_png, &wav);
    let baseline = render_png(&mcp_a, &proj_a, &dir.path("pt_base.png"), 800);

    let rain_args = json!({
        "project_path": proj_a,
        "id": "p_rain_1",
        "name": "春の雨",
        "enabled": true,
        "kind": "rain",
        "depth": "front",
        "start_ms": 0,
        "duration_ms": 2000,
        "seed": 1234,
        "density": 90,
        "angle_deg": 18.0,
        "wind_speed": 0.6,
        "size_px": 14.0,
        "speed": 1.5,
        "opacity": 0.9,
        "color_hex": "#bfe8ff",
        "density_overrides": [
            { "id": "burst", "start_ms": 500, "end_ms": 1500, "density": 400 }
        ]
    });
    mcp_a.call_ok("upsert_particle_layer", rain_args.clone());

    // 1. 同一 id・同一 seed で別作品に再作成しても同一時刻 PNG が完全一致すること
    let app_b = ShitateyaApp::with_in_memory_presets();
    let mcp_b = McpClient::new(&app_b);
    let proj_b = setup_two_video_and_audio_project(&dir, &mcp_b, "PartB", &bg_png, &fg_png, &wav);
    let mut rain_args_b = rain_args;
    rain_args_b["project_path"] = json!(proj_b);
    mcp_b.call_ok("upsert_particle_layer", rain_args_b);

    let front_a_800 = render_png(&mcp_a, &proj_a, &dir.path("pt_a_800.png"), 800);
    let front_b_800 = render_png(&mcp_b, &proj_b, &dir.path("pt_b_800.png"), 800);
    assert_eq!(
        front_a_800.as_raw(),
        front_b_800.as_raw(),
        "同一 id + seed で画素完全一致すること"
    );

    // 別 ShitateyaApp インスタンスで .sht 再読込後も同一時刻 PNG が完全一致すること
    let reload_app = ShitateyaApp::with_in_memory_presets();
    let reload_mcp = McpClient::new(&reload_app);
    let reload_800 = render_png(&reload_mcp, &proj_a, &dir.path("pt_reload_800.png"), 800);
    assert_eq!(
        front_a_800.as_raw(),
        reload_800.as_raw(),
        ".sht 再読込後も粒子画素が完全一致すること"
    );

    // 2. density_overrides の区間外 (200ms / 1600ms) vs 区間内 (800ms)
    let base_200 = render_png(&mcp_a, &proj_a, &dir.path("pt_rain_200.png"), 200);
    let base_1600 = render_png(&mcp_a, &proj_a, &dir.path("pt_rain_1600.png"), 1600);
    let changed_200 = region_changed_pixels(&baseline, &base_200, 0, 0, 160, 90, 10);
    let changed_800 = region_changed_pixels(&baseline, &front_a_800, 0, 0, 160, 90, 10);
    let changed_1600 = region_changed_pixels(&baseline, &base_1600, 0, 0, 160, 90, 10);
    assert!(changed_800 > changed_200 * 2, "上書き区間内(800ms)は区間外(200ms)より大幅に粒子が増えること ({changed_800} vs {changed_200})");
    assert!(changed_800 > changed_1600 * 2, "上書き区間内(800ms)は区間外(1600ms)より大幅に粒子が増えること ({changed_800} vs {changed_1600})");

    // 3. front: 前景領域にも雨粒が乗る / behind: 背景領域には残り、前景領域は上書きされない
    let fg_diff_front = region_changed_pixels(&baseline, &front_a_800, 56, 25, 104, 65, 10);
    assert!(
        fg_diff_front > 0,
        "depth=front では前景領域にも粒が描画されること"
    );

    mcp_a.call_ok(
        "upsert_particle_layer",
        json!({ "project_path": proj_a, "id": "p_rain_1", "depth": "behind" }),
    );
    let behind_800 = render_png(&mcp_a, &proj_a, &dir.path("pt_behind_800.png"), 800);
    let bg_diff_behind = region_changed_pixels(&baseline, &behind_800, 0, 0, 48, 90, 10);
    let fg_diff_behind = region_changed_pixels(&baseline, &behind_800, 56, 25, 104, 65, 10);
    assert!(
        bg_diff_behind > 20,
        "depth=behind でも背景領域に粒が描画されること"
    );
    assert_eq!(
        fg_diff_behind, 0,
        "depth=behind では前景クリップ領域が粒で上書きされないこと"
    );

    if FfmpegVideoExporter::is_ffmpeg_available() {
        let mp4_rain = dir.path("pt_rain_behind.mp4");
        mcp_a.call_ok(
            "export_video",
            json!({
                "project_path": proj_a,
                "output_path": mp4_rain.to_string_lossy(),
                "width": 160,
                "height": 90,
                "fps": 10
            }),
        );
        let mp4_frame = extract_mp4_frame_at_sec(&mp4_rain, 0.8);
        assert!(mean_rgb_diff(&behind_800, &mp4_frame) < 8.0);
        // MP4 上でも背景領域には粒が残り、前景中央は粒で大きく上書きされないこと
        let mp4_bg_diff = region_changed_pixels(&baseline, &mp4_frame, 0, 0, 48, 90, 20);
        let mp4_fg_diff = region_changed_pixels(&baseline, &mp4_frame, 56, 25, 104, 65, 25);
        assert!(
            mp4_bg_diff > 10,
            "MP4 behind で背景領域に粒が描画されること (got {mp4_bg_diff})"
        );
        assert!(mp4_fg_diff < mp4_bg_diff, "MP4 behind で前景中央より背景領域に多く粒が見えること (fg={mp4_fg_diff}, bg={mp4_bg_diff})");
    }

    // 4. CLI 部分更新で kind: confetti へ切替 → 省略した全 14 項目が保持されること
    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &proj_a,
        "upsert_particle_layer",
        r#"{"id":"p_rain_1","kind":"confetti"}"#,
    ]);
    assert_eq!(code, 0, "cli upsert confetti failed: {stderr}");
    let state_confetti = mcp_a.call_ok("get_compositing_state", json!({ "project_path": proj_a }));
    let layer = &state_confetti["particle_layers"][0];
    assert_eq!(layer["id"], "p_rain_1");
    assert_eq!(layer["name"], "春の雨");
    assert_eq!(layer["enabled"], true);
    assert_eq!(layer["kind"], "confetti");
    assert_eq!(layer["depth"], "behind");
    assert_eq!(layer["start_ms"], 0);
    assert_eq!(layer["duration_ms"], 2000);
    assert_eq!(layer["seed"], 1234);
    assert_eq!(layer["density"], 90);
    assert_eq!(layer["angle_deg"], 18.0);
    assert_eq!(layer["wind_speed"], 0.6);
    assert_eq!(layer["size_px"], 14.0);
    assert_eq!(layer["speed"], 1.5);
    assert_eq!(layer["opacity"], 0.9);
    assert_eq!(layer["color_hex"], "#bfe8ff");
    assert_eq!(layer["density_overrides"].as_array().unwrap().len(), 1);

    let confetti_800 = render_png(&mcp_a, &proj_a, &dir.path("pt_confetti_800.png"), 800);
    assert!(
        mean_rgb_diff(&behind_800, &confetti_800) > 0.5,
        "rain と confetti で画素が異なること"
    );

    if FfmpegVideoExporter::is_ffmpeg_available() {
        let mp4_confetti = dir.path("pt_confetti.mp4");
        mcp_a.call_ok(
            "export_video",
            json!({
                "project_path": proj_a,
                "output_path": mp4_confetti.to_string_lossy(),
                "width": 160,
                "height": 90,
                "fps": 10
            }),
        );
        let mp4_frame = extract_mp4_frame_at_sec(&mp4_confetti, 0.8);
        let diff_07 = mean_rgb_diff(&confetti_800, &extract_mp4_frame_at_sec(&mp4_confetti, 0.7));
        let diff_08 = mean_rgb_diff(&confetti_800, &mp4_frame);
        let diff_09 = mean_rgb_diff(&confetti_800, &extract_mp4_frame_at_sec(&mp4_confetti, 0.9));
        let mp4_vs_base = mean_rgb_diff(&baseline, &mp4_frame);
        assert!(
            mp4_vs_base > 2.0,
            "confetti MP4 フレームに実際に粒子が描画されていること (diff={mp4_vs_base:.2})"
        );
        assert!(
            diff_08 < 12.0 && diff_08 < diff_07 && diff_08 < diff_09,
            "confetti PNG↔MP4 が同一時刻 0.8s で最良一致すること: 0.7s={diff_07:.2}, 0.8s={diff_08:.2}, 0.9s={diff_09:.2}"
        );
    }

    // density_overrides: [] 明示消去
    mcp_a.call_ok(
        "upsert_particle_layer",
        json!({ "project_path": proj_a, "id": "p_rain_1", "density_overrides": [] }),
    );
    let cleared_ov = mcp_a.call_ok("get_compositing_state", json!({ "project_path": proj_a }));
    assert!(
        cleared_ov["particle_layers"][0]
            .get("density_overrides")
            .is_none()
            || cleared_ov["particle_layers"][0]["density_overrides"]
                .as_array()
                .unwrap()
                .is_empty()
    );

    // 5. CLI remove_particle_layer + 再削除エラー（候補なし/あり） + Undo/Redo
    mcp_a.call_ok(
        "upsert_particle_layer",
        json!({ "project_path": proj_a, "id": "p_other", "name": "予備", "start_ms": 0, "duration_ms": 1000 }),
    );
    let miss_err = mcp_a.call_err(
        "remove_particle_layer",
        json!({ "project_path": proj_a, "particle_layer_id": "p_rain_typ" }),
    );
    assert_japanese_error_no_english_leak(&miss_err, "remove_particle_layer missing");
    assert!(
        miss_err.contains("p_rain_1"),
        "候補 ID を含むこと: {miss_err}"
    );

    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &proj_a,
        "remove_particle_layer",
        r#"{"particle_layer_id":"p_other"}"#,
    ]);
    assert_eq!(code, 0, "cli remove p_other failed: {stderr}");
    mcp_a.call_ok(
        "remove_particle_layer",
        json!({ "project_path": proj_a, "particle_layer_id": "p_rain_1" }),
    );
    assert_eq!(
        mcp_a.call_ok("get_compositing_state", json!({ "project_path": proj_a }))
            ["particle_layers"],
        json!([])
    );

    // Undo で復元、Redo で再削除
    mcp_a.call_ok("undo_project", json!({ "project_path": proj_a }));
    assert_eq!(
        mcp_a.call_ok("get_compositing_state", json!({ "project_path": proj_a }))
            ["particle_layers"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    mcp_a.call_ok("redo_project", json!({ "project_path": proj_a }));
    assert_eq!(
        mcp_a.call_ok("get_compositing_state", json!({ "project_path": proj_a }))
            ["particle_layers"],
        json!([])
    );
    let restored = render_png(&mcp_a, &proj_a, &dir.path("pt_restored.png"), 800);
    assert!(mean_rgb_diff(&baseline, &restored) < 0.01);

    // 全削除後の再削除は日本語エラー（候補なし）で拒否されること
    let empty_rm_err = mcp_a.call_err(
        "remove_particle_layer",
        json!({ "project_path": proj_a, "particle_layer_id": "p_rain_1" }),
    );
    assert_japanese_error_no_english_leak(&empty_rm_err, "remove_particle_layer after empty");
}

#[test]
fn scenario_4_semantic_validation_rejects_bad_inputs_in_japanese_without_mutation() {
    let dir = ScratchDir::new("validation");
    let bg_png = dir.path("bg.png");
    let fg_png = dir.path("fg.png");
    let wav = dir.path("sil.wav");
    write_solid_png(&bg_png, 160, 90, [20, 30, 50, 255]);
    write_center_rect_png(&fg_png, 160, 90, [200, 100, 80, 255]);
    write_silent_wav(&wav, 2.0);

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    let project_path =
        setup_two_video_and_audio_project(&dir, &mcp, "Validate", &bg_png, &fg_png, &wav);

    let before_bytes = fs::read(&project_path).expect("read baseline sht");
    let before_state = mcp.call_ok("inspect_project", json!({ "project_path": project_path }));

    let invalid_cases: Vec<(&str, &str, Value)> = vec![
        // set_depth_camera
        (
            "dc_pos_len",
            "set_depth_camera",
            json!({ "project_path": project_path, "camera_position": [0.0, 0.0] }),
        ),
        (
            "dc_coincide",
            "set_depth_camera",
            json!({ "project_path": project_path, "camera_position": [0.0, 0.0, 0.0], "camera_target": [0.0, 0.0, 0.0] }),
        ),
        (
            "dc_fov_low",
            "set_depth_camera",
            json!({ "project_path": project_path, "camera_fov_y_deg": 0.5 }),
        ),
        (
            "dc_fov_high",
            "set_depth_camera",
            json!({ "project_path": project_path, "camera_fov_y_deg": 180.0 }),
        ),
        (
            "dc_blur_low",
            "set_depth_camera",
            json!({ "project_path": project_path, "dof_blur_radius": -1.0 }),
        ),
        (
            "dc_blur_high",
            "set_depth_camera",
            json!({ "project_path": project_path, "dof_blur_radius": 25.0 }),
        ),
        (
            "dc_dist_low",
            "set_depth_camera",
            json!({ "project_path": project_path, "dof_focus_distance": 0.0 }),
        ),
        (
            "dc_range_low",
            "set_depth_camera",
            json!({ "project_path": project_path, "dof_focus_range": 0.01 }),
        ),
        (
            "dc_mode_bad",
            "set_depth_camera",
            json!({ "project_path": project_path, "dof_focus_mode": "auto_magic" }),
        ),
        (
            "dc_follow_no_clip",
            "set_depth_camera",
            json!({ "project_path": project_path, "dof_focus_mode": "follow_clip" }),
        ),
        (
            "dc_follow_blank",
            "set_depth_camera",
            json!({ "project_path": project_path, "dof_focus_mode": "follow_clip", "dof_focus_target_clip_id": "  " }),
        ),
        (
            "dc_follow_missing",
            "set_depth_camera",
            json!({ "project_path": project_path, "dof_focus_mode": "follow_clip", "dof_focus_target_clip_id": "nope" }),
        ),
        (
            "dc_follow_audio",
            "set_depth_camera",
            json!({ "project_path": project_path, "dof_focus_mode": "follow_clip", "dof_focus_target_clip_id": "clip_aud" }),
        ),
        (
            "dc_kf_unknown_key",
            "set_depth_camera",
            json!({ "project_path": project_path, "camera_keyframes": [{ "time_ms": 0, "bogus": 1 }] }),
        ),
        (
            "dc_kf_dup_time",
            "set_depth_camera",
            json!({ "project_path": project_path, "camera_keyframes": [{ "time_ms": 500 }, { "time_ms": 500 }] }),
        ),
        (
            "dc_kf_bad_easing",
            "set_depth_camera",
            json!({ "project_path": project_path, "camera_keyframes": [{ "time_ms": 0, "easing": "bounce" }] }),
        ),
        (
            "dc_fkf_audio",
            "set_depth_camera",
            json!({ "project_path": project_path, "focus_keyframes": [{ "time_ms": 0, "focus_target_clip_id": "clip_aud" }] }),
        ),
        (
            "dc_clear_conflict",
            "set_depth_camera",
            json!({ "project_path": project_path, "clear": true, "camera_fov_y_deg": 60.0 }),
        ),
        // set_clip_depth_plane
        (
            "dp_z_over",
            "set_clip_depth_plane",
            json!({ "project_path": project_path, "clip_id": "clip_bg", "depth_z": 51.0 }),
        ),
        (
            "dp_ox_over",
            "set_clip_depth_plane",
            json!({ "project_path": project_path, "clip_id": "clip_bg", "offset_x": 21.0 }),
        ),
        (
            "dp_scale_low",
            "set_clip_depth_plane",
            json!({ "project_path": project_path, "clip_id": "clip_bg", "scale": 0.01 }),
        ),
        (
            "dp_rx_over",
            "set_clip_depth_plane",
            json!({ "project_path": project_path, "clip_id": "clip_bg", "rotation_x_deg": 90.0 }),
        ),
        (
            "dp_ry_low",
            "set_clip_depth_plane",
            json!({ "project_path": project_path, "clip_id": "clip_bg", "rotation_y_deg": -90.0 }),
        ),
        (
            "dp_rz_over",
            "set_clip_depth_plane",
            json!({ "project_path": project_path, "clip_id": "clip_bg", "rotation_z_deg": 361.0 }),
        ),
        (
            "dp_missing",
            "set_clip_depth_plane",
            json!({ "project_path": project_path, "clip_id": "no_clip", "depth_z": 1.0 }),
        ),
        (
            "dp_audio",
            "set_clip_depth_plane",
            json!({ "project_path": project_path, "clip_id": "clip_aud", "depth_z": 1.0 }),
        ),
        (
            "dp_audio_clear",
            "set_clip_depth_plane",
            json!({ "project_path": project_path, "clip_id": "clip_aud", "clear": true }),
        ),
        (
            "dp_clear_conflict",
            "set_clip_depth_plane",
            json!({ "project_path": project_path, "clip_id": "clip_bg", "clear": true, "depth_z": 1.0 }),
        ),
        // set_clip_track_matte
        (
            "tm_bad_mode",
            "set_clip_track_matte",
            json!({ "project_path": project_path, "clip_id": "clip_bg", "matte_clip_id": "clip_fg", "mode": "chroma" }),
        ),
        (
            "tm_clear_conflict",
            "set_clip_track_matte",
            json!({ "project_path": project_path, "clip_id": "clip_bg", "clear": true, "mode": "luma" }),
        ),
        (
            "tm_audio_clear",
            "set_clip_track_matte",
            json!({ "project_path": project_path, "clip_id": "clip_aud", "clear": true }),
        ),
        // upsert_particle_layer
        (
            "pt_missing_name",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "start_ms": 0, "duration_ms": 1000 }),
        ),
        (
            "pt_missing_start",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "duration_ms": 1000 }),
        ),
        (
            "pt_missing_dur",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0 }),
        ),
        (
            "pt_zero_dur",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0, "duration_ms": 0 }),
        ),
        (
            "pt_bad_kind",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雪", "start_ms": 0, "duration_ms": 1000, "kind": "snow" }),
        ),
        (
            "pt_bad_depth",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0, "duration_ms": 1000, "depth": "middle" }),
        ),
        (
            "pt_density_over",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0, "duration_ms": 1000, "density": 2001 }),
        ),
        (
            "pt_angle_over",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0, "duration_ms": 1000, "angle_deg": 80.0 }),
        ),
        (
            "pt_wind_over",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0, "duration_ms": 1000, "wind_speed": 3.0 }),
        ),
        (
            "pt_size_low",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0, "duration_ms": 1000, "size_px": 0.5 }),
        ),
        (
            "pt_speed_over",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0, "duration_ms": 1000, "speed": 7.0 }),
        ),
        (
            "pt_opacity_over",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0, "duration_ms": 1000, "opacity": 1.2 }),
        ),
        (
            "pt_color_no_hash",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0, "duration_ms": 1000, "color_hex": "bfe8ff" }),
        ),
        (
            "pt_color_len",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0, "duration_ms": 1000, "color_hex": "#12345" }),
        ),
        (
            "pt_color_bad",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0, "duration_ms": 1000, "color_hex": "#zzzzzz" }),
        ),
        (
            "pt_ov_unknown_key",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0, "duration_ms": 1000, "density_overrides": [{ "id": "o1", "start_ms": 0, "end_ms": 500, "density": 100, "extra": 1 }] }),
        ),
        (
            "pt_ov_range",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0, "duration_ms": 1000, "density_overrides": [{ "id": "o1", "start_ms": 500, "end_ms": 500, "density": 100 }] }),
        ),
        (
            "pt_ov_density",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0, "duration_ms": 1000, "density_overrides": [{ "id": "o1", "start_ms": 0, "end_ms": 500, "density": 2500 }] }),
        ),
        // remove_particle_layer
        (
            "rm_blank",
            "remove_particle_layer",
            json!({ "project_path": project_path, "particle_layer_id": "  " }),
        ),
        (
            "rm_missing",
            "remove_particle_layer",
            json!({ "project_path": project_path, "particle_layer_id": "no_layer" }),
        ),
        // ネスト項目の型違い・bezier y 範囲外・存在しない focus_target_clip_id・空 override id・未存在 clear
        (
            "dc_bezier_y_over",
            "set_depth_camera",
            json!({ "project_path": project_path, "camera_keyframes": [{ "time_ms": 0, "easing": "cubic_bezier", "bezier": [0.2, 5.0, 0.8, 1.0] }] }),
        ),
        (
            "dc_bezier_y_under",
            "set_depth_camera",
            json!({ "project_path": project_path, "camera_keyframes": [{ "time_ms": 0, "easing": "cubic_bezier", "bezier": [0.2, -3.0, 0.8, 1.0] }] }),
        ),
        (
            "dc_nested_time_neg",
            "set_depth_camera",
            json!({ "project_path": project_path, "camera_keyframes": [{ "time_ms": -1 }] }),
        ),
        (
            "dc_nested_fov_str",
            "set_depth_camera",
            json!({ "project_path": project_path, "camera_keyframes": [{ "time_ms": 0, "fov_y_deg": "wide" }] }),
        ),
        (
            "dc_nested_pos_num",
            "set_depth_camera",
            json!({ "project_path": project_path, "camera_keyframes": [{ "time_ms": 0, "position": 1 }] }),
        ),
        (
            "dc_nested_bezier_str",
            "set_depth_camera",
            json!({ "project_path": project_path, "camera_keyframes": [{ "time_ms": 0, "easing": "cubic_bezier", "bezier": "ease" }] }),
        ),
        (
            "dc_fkf_missing_clip",
            "set_depth_camera",
            json!({ "project_path": project_path, "focus_keyframes": [{ "time_ms": 0, "focus_target_clip_id": "no_such_clip" }] }),
        ),
        (
            "pt_ov_density_neg",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0, "duration_ms": 1000, "density_overrides": [{ "id": "o1", "start_ms": 0, "end_ms": 500, "density": -1 }] }),
        ),
        (
            "pt_ov_empty_id",
            "upsert_particle_layer",
            json!({ "project_path": project_path, "id": "p1", "name": "雨", "start_ms": 0, "duration_ms": 1000, "density_overrides": [{ "id": "  ", "start_ms": 0, "end_ms": 500, "density": 100 }] }),
        ),
        (
            "dp_missing_clear",
            "set_clip_depth_plane",
            json!({ "project_path": project_path, "clip_id": "no_clip", "clear": true }),
        ),
        (
            "tm_missing_clear",
            "set_clip_track_matte",
            json!({ "project_path": project_path, "clip_id": "no_clip", "clear": true }),
        ),
    ];

    for (label, tool, args) in invalid_cases {
        let err = mcp.call_err(tool, args);
        assert_japanese_error_no_english_leak(&err, label);
    }

    // 未設定の既存シーケンス・クリップに対する clear: true は完全な無変更（idempotent）であること
    mcp.call_ok(
        "set_depth_camera",
        json!({ "project_path": project_path, "clear": true }),
    );
    mcp.call_ok(
        "set_clip_depth_plane",
        json!({ "project_path": project_path, "clip_id": "clip_bg", "clear": true }),
    );
    mcp.call_ok(
        "set_clip_track_matte",
        json!({ "project_path": project_path, "clip_id": "clip_bg", "clear": true }),
    );

    // CLI 経由の異常拒否（非ゼロ終了・日本語エラー・.sht 不変）
    let (code, _out, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "upsert_particle_layer",
        r#"{"id":"p1","name":"雪","start_ms":0,"duration_ms":1000,"kind":"snow"}"#,
    ]);
    assert_ne!(code, 0, "CLI invalid kind must exit non-zero");
    assert_japanese_error_no_english_leak(&stderr, "cli invalid particle kind");

    assert_eq!(
        fs::read(&project_path).expect("sht bytes unchanged"),
        before_bytes
    );
    let after_state = mcp.call_ok("inspect_project", json!({ "project_path": project_path }));
    assert_eq!(after_state, before_state);
    assert_eq!(after_state["can_undo"], before_state["can_undo"]);

    // {"easing": null, "bezier": [...]} が黙って捨てられず cubic_bezier として解釈されること
    mcp.call_ok(
        "set_depth_camera",
        json!({
            "project_path": project_path,
            "camera_keyframes": [
                { "time_ms": 0, "easing": null, "bezier": [0.2, 0.0, 0.8, 1.0] }
            ]
        }),
    );
    let bez_state = mcp.call_ok(
        "get_compositing_state",
        json!({ "project_path": project_path }),
    );
    assert!(
        bez_state["depth_camera"]["camera_keyframes"][0]["easing"]
            .get("cubic_bezier")
            .is_some(),
        "easing: null + bezier が cubic_bezier として保存されること"
    );
}
