//! 利用者シナリオ: 外部アシスタント（MCP）および端末（CLI）から
//! 親子関係・支点調整（#486）・パスのトリミング＋先端追従印（#485）・透過連番 PNG の読込／欠番処理／差替／書き出し（#489）を
//! 人間と同じ `.sht` 作品ファイルへ設定・確認・変更・解除・入出力し、三経路一致と非破壊拒否まで実証する（Issue #633）。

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
            "shitateya_mcp_mograph_r2_633_{label}_{}_{seq}",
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
        "Trim path ",
        "Invalid trim path",
        "TrimPathOverlay not found",
        "Invalid image sequence gap policy",
        "Clip id already exists",
        "Cannot place media clip on subtitle track",
        "Frame-based timing applies to video tracks only",
        "Unsupported tool",
        "Sync channel failure",
        "Invalid timeline specification",
        "parameter '",
        "must be within",
        "must be finite",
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

fn write_rect_png(path: &Path, width: u32, height: u32, rect: [u32; 4], rgba: [u8; 4]) {
    let [x0, y0, x1, y1] = rect;
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    for y in y0..y1.min(height) {
        for x in x0..x1.min(width) {
            img.put_pixel(x, y, Rgba(rgba));
        }
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("write rect png");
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
    let out_png = mp4.with_extension(format!("frame_{:.3}.png", sec));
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
    assert_eq!(a.dimensions(), b.dimensions(), "dimensions must match");
    let total_px = (a.width() * a.height()) as f64;
    let sum: f64 = a
        .pixels()
        .zip(b.pixels())
        .map(|(pa, pb)| {
            (f64::from(pa[0]) - f64::from(pb[0])).abs()
                + (f64::from(pa[1]) - f64::from(pb[1])).abs()
                + (f64::from(pa[2]) - f64::from(pb[2])).abs()
        })
        .sum();
    sum / (total_px * 3.0)
}

fn psnr_rgb(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions(), "dimensions must match");
    let total_px = (a.width() * a.height()) as f64;
    let mse: f64 = a
        .pixels()
        .zip(b.pixels())
        .map(|(pa, pb)| {
            let dr = f64::from(pa[0]) - f64::from(pb[0]);
            let dg = f64::from(pa[1]) - f64::from(pb[1]);
            let db = f64::from(pa[2]) - f64::from(pb[2]);
            dr * dr + dg * dg + db * db
        })
        .sum::<f64>()
        / (total_px * 3.0);
    if mse <= 1e-12 {
        f64::INFINITY
    } else {
        10.0 * ((255.0_f64 * 255.0_f64) / mse).log10()
    }
}

fn count_color_match(img: &RgbaImage, target: [u8; 3], tol: i32) -> usize {
    img.pixels()
        .filter(|p| {
            p[3] > 200
                && (i32::from(p[0]) - i32::from(target[0])).abs() <= tol
                && (i32::from(p[1]) - i32::from(target[1])).abs() <= tol
                && (i32::from(p[2]) - i32::from(target[2])).abs() <= tol
        })
        .count()
}

fn count_diff_pixels(a: &RgbaImage, b: &RgbaImage, threshold: i32) -> usize {
    assert_eq!(a.dimensions(), b.dimensions(), "dimensions must match");
    a.pixels()
        .zip(b.pixels())
        .filter(|(pa, pb)| {
            (i32::from(pa[0]) - i32::from(pb[0])).abs()
                + (i32::from(pa[1]) - i32::from(pb[1])).abs()
                + (i32::from(pa[2]) - i32::from(pb[2])).abs()
                > threshold
        })
        .count()
}

fn count_region_diff_pixels(
    a: &RgbaImage,
    b: &RgbaImage,
    x0: u32,
    y0: u32,
    x1: u32,
    y1: u32,
    threshold: i32,
) -> usize {
    let mut count = 0usize;
    for y in y0..y1.min(a.height()) {
        for x in x0..x1.min(a.width()) {
            let pa = a.get_pixel(x, y);
            let pb = b.get_pixel(x, y);
            if (i32::from(pa[0]) - i32::from(pb[0])).abs()
                + (i32::from(pa[1]) - i32::from(pb[1])).abs()
                + (i32::from(pa[2]) - i32::from(pb[2])).abs()
                > threshold
            {
                count += 1;
            }
        }
    }
    count
}

fn create_base_project(mcp: &McpClient<'_>, project_path: &str, name: &str) {
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": name,
            "width": 320,
            "height": 180,
            "fps": 10,
            "background_hex": "#101828",
        }),
    );
}

#[test]
fn scenario_1_parent_anchor_hierarchy_parity_and_idempotency() {
    assert!(
        FfmpegVideoExporter::is_ffmpeg_available(),
        "ffmpeg が利用可能であること"
    );
    let dir = ScratchDir::new("s1_parent_anchor");
    let project_path = dir.path_str("parent_anchor.sht");
    let bg_png = dir.path("bg.png");
    let parent_png = dir.path("parent.png");
    let child_png = dir.path("child.png");
    let grand_png = dir.path("grand.png");
    let wav = dir.path("silence.wav");

    write_solid_png(&bg_png, 320, 180, [16, 24, 40, 255]);
    write_rect_png(
        &parent_png,
        320,
        180,
        [100, 50, 180, 130],
        [220, 60, 60, 255],
    );
    write_rect_png(
        &child_png,
        320,
        180,
        [140, 75, 220, 105],
        [40, 210, 110, 255],
    );
    write_rect_png(
        &grand_png,
        320,
        180,
        [200, 80, 250, 100],
        [60, 140, 240, 255],
    );
    write_silent_wav(&wav, 1.0);

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);

    // 1. tools/list count check in full exposure mode (140 catalog + 3 discovery meta-tools = 143)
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
        143,
        "expected exact 143 MCP tools (140 catalog + 3 meta) in full mode"
    );

    create_base_project(&mcp, &project_path, "ParentAnchorR2");

    // Empty project get_mograph_state returns empty hierarchy / trim_paths / image_sequences
    let empty_state = mcp.call_ok("get_mograph_state", json!({ "project_path": project_path }));
    assert_eq!(empty_state["clip_transform_hierarchy"], json!({}));
    assert_eq!(empty_state["trim_paths"], json!([]));
    assert_eq!(empty_state["clip_image_sequences"], json!({}));

    mcp.call_ok(
        "add_timeline_track",
        json!({ "project_path": project_path, "id": "v3", "name": "Child", "kind": "video" }),
    );
    mcp.call_ok(
        "add_timeline_track",
        json!({ "project_path": project_path, "id": "v4", "name": "Grand", "kind": "video" }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v1", "id": "bg",
            "name": "BG", "source_path": bg_png.to_string_lossy(),
            "start_ms": 0, "duration_ms": 1200, "placement_mode": "exact",
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v2", "id": "parent_clip",
            "name": "Parent", "source_path": parent_png.to_string_lossy(),
            "start_ms": 0, "duration_ms": 1200, "placement_mode": "exact",
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v3", "id": "child_clip",
            "name": "Child", "source_path": child_png.to_string_lossy(),
            "start_ms": 0, "duration_ms": 1200, "placement_mode": "exact",
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v4", "id": "grandchild_clip",
            "name": "Grand", "source_path": grand_png.to_string_lossy(),
            "start_ms": 0, "duration_ms": 1200, "placement_mode": "exact",
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "a_bgm", "id": "audio_clip",
            "name": "Audio", "source_path": wav.to_string_lossy(),
            "start_ms": 0, "duration_ms": 1000, "placement_mode": "exact",
        }),
    );

    // Animate parent pan_x + rotation across 0..1000ms
    for (id, prop, t, val) in [
        ("pk1", "pan_x", 0, -0.25),
        ("pk2", "pan_x", 1000, 0.25),
        ("pk3", "rotation", 0, 0.0),
        ("pk4", "rotation", 1000, 40.0),
    ] {
        mcp.call_ok(
            "upsert_clip_keyframe",
            json!({
                "project_path": project_path,
                "track_id": "v2",
                "clip_id": "parent_clip",
                "id": id,
                "property": prop,
                "time_ms": t,
                "value": val,
                "easing": "linear",
            }),
        );
    }

    let baseline_mid = render_png(&mcp, &project_path, &dir.path("base_mid.png"), 500);
    let child_before_anchor = render_png(&mcp, &project_path, &dir.path("child_t0.png"), 0);

    // Anchor change with preserve_visual_position: true keeps visual position unchanged at t=0
    mcp.call_ok(
        "set_clip_parent_anchor",
        json!({
            "project_path": project_path,
            "clip_id": "child_clip",
            "anchor_x": -0.5,
            "anchor_y": 0.0,
            "preserve_visual_position": true,
        }),
    );
    let child_after_anchor = render_png(&mcp, &project_path, &dir.path("child_t0_anc.png"), 0);
    assert!(
        psnr_rgb(&child_before_anchor, &child_after_anchor) >= 40.0,
        "preserve_visual_position=true で支点変更しても見た目が飛ばないこと: PSNR={}",
        psnr_rgb(&child_before_anchor, &child_after_anchor)
    );

    // Idempotent repeat of exact same anchor: no new Undo, Redo preserved, .sht unchanged
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let after_undo_state =
        mcp.call_ok("get_mograph_state", json!({ "project_path": project_path }));
    assert_eq!(after_undo_state["clip_transform_hierarchy"], json!({}));
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    // Push one more edit then undo it so can_redo == true
    mcp.call_ok(
        "set_clip_parent_anchor",
        json!({
            "project_path": project_path,
            "clip_id": "grandchild_clip",
            "anchor_x": 0.2,
            "anchor_y": 0.0,
        }),
    );
    let undo_resp = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(undo_resp["can_redo"], true);
    let bytes_before_noop = fs::read(&project_path).unwrap();
    let noop_resp = mcp.call_ok(
        "set_clip_parent_anchor",
        json!({
            "project_path": project_path,
            "clip_id": "child_clip",
            "anchor_x": -0.5,
            "anchor_y": 0.0,
        }),
    );
    assert_eq!(
        noop_resp["can_redo"], true,
        "同一値 anchor の再実行で Redo 履歴が消えないこと"
    );
    assert_eq!(
        fs::read(&project_path).unwrap(),
        bytes_before_noop,
        "同一値 anchor の再実行で .sht バイト列が変わらないこと"
    );

    // Reject simultaneous valid anchor change + cycling parent without mutating anchor
    mcp.call_ok(
        "set_clip_parent_anchor",
        json!({
            "project_path": project_path,
            "clip_id": "child_clip",
            "parent_clip_id": "parent_clip",
        }),
    );
    mcp.call_ok(
        "set_clip_parent_anchor",
        json!({
            "project_path": project_path,
            "clip_id": "grandchild_clip",
            "parent_clip_id": "child_clip",
        }),
    );
    let bytes_before_cycle = fs::read(&project_path).unwrap();
    let state_before_cycle =
        mcp.call_ok("get_mograph_state", json!({ "project_path": project_path }));

    // Self-parenting
    let err_self = mcp.call_err(
        "set_clip_parent_anchor",
        json!({
            "project_path": project_path,
            "clip_id": "child_clip",
            "parent_clip_id": "child_clip",
        }),
    );
    assert_japanese_error_no_english_leak(&err_self, "self-parent");

    // 2-hop cycle
    let err_2hop = mcp.call_err(
        "set_clip_parent_anchor",
        json!({
            "project_path": project_path,
            "clip_id": "parent_clip",
            "parent_clip_id": "child_clip",
        }),
    );
    assert_japanese_error_no_english_leak(&err_2hop, "2-hop cycle");

    // 3-hop cycle + valid anchor simultaneously -> anchor must NOT mutate!
    let err_3hop = mcp.call_err(
        "set_clip_parent_anchor",
        json!({
            "project_path": project_path,
            "clip_id": "parent_clip",
            "anchor_x": 0.75,
            "parent_clip_id": "grandchild_clip",
        }),
    );
    assert_japanese_error_no_english_leak(&err_3hop, "3-hop cycle with anchor");

    // Whitespace / empty parent_clip_id must be rejected cleanly (NOT silently unparent!)
    for bad_parent in ["", "   "] {
        let err_empty = mcp.call_err(
            "set_clip_parent_anchor",
            json!({
                "project_path": project_path,
                "clip_id": "child_clip",
                "parent_clip_id": bad_parent,
            }),
        );
        assert_japanese_error_no_english_leak(&err_empty, "empty parent_clip_id");
    }

    assert_eq!(fs::read(&project_path).unwrap(), bytes_before_cycle);
    assert_eq!(
        mcp.call_ok("get_mograph_state", json!({ "project_path": project_path })),
        state_before_cycle
    );

    // Reload from fresh ShitateyaApp instance and verify persistence
    let app_reloaded = ShitateyaApp::with_in_memory_presets();
    let mcp_reloaded = McpClient::new(&app_reloaded);
    let reloaded_state =
        mcp_reloaded.call_ok("get_mograph_state", json!({ "project_path": project_path }));
    assert_eq!(
        reloaded_state["clip_transform_hierarchy"]["child_clip"]["parent_clip_id"],
        json!("parent_clip")
    );
    assert_eq!(
        reloaded_state["clip_transform_hierarchy"]["child_clip"]["anchor_x"],
        json!(-0.5)
    );

    // Render start/mid/end Preview PNG and Export MP4 parity
    let mp4_path = dir.path("parent_anchor.mp4");
    mcp_reloaded.call_ok(
        "export_video",
        json!({
            "project_path": project_path,
            "output_path": mp4_path.to_string_lossy(),
            "quality": "draft",
        }),
    );
    let p_start = render_png(&mcp_reloaded, &project_path, &dir.path("p_start.png"), 0);
    let p_mid = render_png(&mcp_reloaded, &project_path, &dir.path("p_mid.png"), 500);
    let p_end = render_png(&mcp_reloaded, &project_path, &dir.path("p_end.png"), 1000);

    assert!(
        mean_rgb_diff(&baseline_mid, &p_mid) > 1.0,
        "親子連動で基準から画素変化すること"
    );
    assert!(
        mean_rgb_diff(&p_start, &p_mid) > 1.0,
        "開始と途中で親追従による画素変化があること"
    );
    assert!(
        mean_rgb_diff(&p_mid, &p_end) > 1.0,
        "途中と終了で親追従による画素変化があること"
    );

    for (t_ms, p_img) in [(0u32, &p_start), (500u32, &p_mid), (1000u32, &p_end)] {
        let m_img = extract_mp4_frame_at_sec(&mp4_path, f64::from(t_ms) / 1000.0);
        let p = psnr_rgb(p_img, &m_img);
        assert!(
            p >= 26.0,
            "親子連動 t={t_ms}ms で Preview PNG と MP4 が一致すること: PSNR={p:.2}"
        );
    }

    // Unparent preserving pose at 500ms in stateful MCP session (tests exact PSNR & Undo/Redo)
    mcp.call_ok(
        "set_clip_parent_anchor",
        json!({
            "project_path": project_path,
            "clip_id": "child_clip",
            "unparent_preserving_pose": true,
            "at_time_ms": 500,
        }),
    );

    let after_unparent_mid = render_png(&mcp, &project_path, &dir.path("unparent_500.png"), 500);
    let unparent_psnr = psnr_rgb(&p_mid, &after_unparent_mid);
    assert!(
        unparent_psnr >= 45.0,
        "unparent_preserving_pose 前後の t=500ms が見た目そのまま一致すること: PSNR={unparent_psnr:.2}"
    );
    let after_unparent_end = render_png(&mcp, &project_path, &dir.path("unparent_1000.png"), 1000);
    assert!(
        mean_rgb_diff(&p_end, &after_unparent_end) > 1.0,
        "解除後は別時刻 t=1000ms で親に追従しないこと"
    );

    // Undo restores parent link; redo removes it again
    let state_after_unparent =
        mcp.call_ok("get_mograph_state", json!({ "project_path": project_path }));
    assert!(
        state_after_unparent["clip_transform_hierarchy"]["child_clip"]["parent_clip_id"].is_null()
    );
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let state_restored = mcp.call_ok("get_mograph_state", json!({ "project_path": project_path }));
    assert_eq!(
        state_restored["clip_transform_hierarchy"]["child_clip"]["parent_clip_id"],
        json!("parent_clip")
    );
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    let state_redone = mcp.call_ok("get_mograph_state", json!({ "project_path": project_path }));
    assert!(state_redone["clip_transform_hierarchy"]["child_clip"]["parent_clip_id"].is_null());

    // Idempotent unparent on already-unparented clip via CLI: .sht unchanged!
    let unparent_payload = json!({
        "clip_id": "child_clip",
        "unparent_preserving_pose": true,
        "at_time_ms": 500,
    })
    .to_string();
    let bytes_before_unparent_noop = fs::read(&project_path).unwrap();
    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_clip_parent_anchor",
        &unparent_payload,
    ]);
    assert_eq!(code, 0, "CLI idempotent unparent failed: {stderr}");
    assert_eq!(fs::read(&project_path).unwrap(), bytes_before_unparent_noop);

    // CLI attach + preserve_visual_pose=false unparent
    let attach_payload = json!({
        "clip_id": "child_clip",
        "parent_clip_id": "parent_clip",
    })
    .to_string();
    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_clip_parent_anchor",
        &attach_payload,
    ]);
    assert_eq!(code, 0, "CLI attach failed: {stderr}");
    let detach_no_pose = json!({
        "clip_id": "child_clip",
        "parent_clip_id": null,
        "preserve_visual_pose": false,
    })
    .to_string();
    let child_before_detach = mcp
        .call_ok("inspect_project", json!({ "project_path": project_path }))["timeline"]["tracks"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|t| t["clips"].as_array().unwrap().iter())
        .find(|c| c["id"] == "child_clip")
        .unwrap()["transform"]
        .clone();
    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_clip_parent_anchor",
        &detach_no_pose,
    ]);
    assert_eq!(
        code, 0,
        "CLI detach (preserve_visual_pose=false) failed: {stderr}"
    );
    let child_after_detach = mcp
        .call_ok("inspect_project", json!({ "project_path": project_path }))["timeline"]["tracks"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|t| t["clips"].as_array().unwrap().iter())
        .find(|c| c["id"] == "child_clip")
        .unwrap()["transform"]
        .clone();
    assert_eq!(
        child_after_detach, child_before_detach,
        "preserve_visual_pose=false での解除はローカル変形を焼き込まないこと"
    );

    // Simultaneous valid anchor + valid parent applies atomically validated (2 Undo steps max)
    mcp.call_ok(
        "set_clip_parent_anchor",
        json!({
            "project_path": project_path,
            "clip_id": "grandchild_clip",
            "anchor_x": 0.25,
            "parent_clip_id": "parent_clip",
        }),
    );
    let combo = mcp.call_ok("get_mograph_state", json!({ "project_path": project_path }));
    assert_eq!(
        combo["clip_transform_hierarchy"]["grandchild_clip"]["anchor_x"],
        json!(0.25)
    );
    assert_eq!(
        combo["clip_transform_hierarchy"]["grandchild_clip"]["parent_clip_id"],
        json!("parent_clip")
    );
}

#[test]
fn scenario_2_trim_path_curved_bezier_marker_image_and_parity() {
    assert!(
        FfmpegVideoExporter::is_ffmpeg_available(),
        "ffmpeg が利用可能であること"
    );
    let dir = ScratchDir::new("s2_trim_path");
    let project_path = dir.path_str("trim_path.sht");
    let bg_png = dir.path("bg.png");
    let custom_marker_png = dir.path("marker.png");
    write_solid_png(&bg_png, 320, 180, [18, 24, 38, 255]);
    write_solid_png(&custom_marker_png, 24, 24, [255, 220, 0, 255]);

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    create_base_project(&mcp, &project_path, "TrimPathR2");
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v1", "id": "bg",
            "name": "BG", "source_path": bg_png.to_string_lossy(),
            "start_ms": 0, "duration_ms": 1600, "placement_mode": "exact",
        }),
    );

    let base_img = render_png(&mcp, &project_path, &dir.path("base.png"), 500);

    // Create curved cubic bezier trim path with draw_duration_ms < duration_ms
    let curved_anchors = json!([
        {
            "x": 0.1,
            "y": 0.7,
            "handle_out_x": 0.3,
            "handle_out_y": 0.05
        },
        {
            "x": 0.9,
            "y": 0.7,
            "handle_in_x": 0.7,
            "handle_in_y": 0.05
        }
    ]);
    mcp.call_ok(
        "upsert_trim_path",
        json!({
            "project_path": project_path,
            "id": "tp_route",
            "name": "経路ライン",
            "start_ms": 0,
            "duration_ms": 1500,
            "draw_duration_ms": 1000,
            "trim_start_pct": 0.0,
            "trim_end_pct": 1.0,
            "easing": "cubic_bezier",
            "bezier": [0.85, 0.0, 0.15, 1.0],
            "anchors": curved_anchors,
            "stroke_color_hex": "#38bdf8",
            "stroke_width_px": 10.0,
            "line_cap": "round",
            "line_join": "round",
            "opacity": 1.0,
            "marker": {
                "kind": "arrow",
                "size_px": 24.0,
                "color_hex": "#f97316",
                "orient_to_path": true,
                "visible_at_start": true,
            }
        }),
    );

    // Verify reload persistence
    let app_reloaded = ShitateyaApp::with_in_memory_presets();
    let mcp_reloaded = McpClient::new(&app_reloaded);
    let state = mcp_reloaded.call_ok("get_mograph_state", json!({ "project_path": project_path }));
    assert_eq!(state["trim_paths"].as_array().unwrap().len(), 1);
    assert_eq!(state["trim_paths"][0]["id"], json!("tp_route"));
    assert_eq!(state["trim_paths"][0]["draw_duration_ms"], json!(1000));

    // Render start / mid / complete / hold
    let t_start = render_png(&mcp_reloaded, &project_path, &dir.path("tp_0.png"), 0);
    let t_mid = render_png(&mcp_reloaded, &project_path, &dir.path("tp_500.png"), 500);
    let t_done = render_png(&mcp_reloaded, &project_path, &dir.path("tp_1000.png"), 1000);
    let t_hold = render_png(&mcp_reloaded, &project_path, &dir.path("tp_1300.png"), 1300);

    let d_start = count_diff_pixels(&base_img, &t_start, 20);
    let d_mid = count_diff_pixels(&base_img, &t_mid, 20);
    let d_done = count_diff_pixels(&base_img, &t_done, 20);
    assert!(
        d_mid > d_start && d_done > d_mid,
        "開始 < 途中 < 完了の順で描画画素数が増えること: start={d_start}, mid={d_mid}, done={d_done}"
    );
    // Curve bends upward well above straight chord y=0.7*180=126 into y=20..70
    let curve_apex_pixels = count_region_diff_pixels(&base_img, &t_done, 110, 20, 210, 75, 25);
    assert!(
        curve_apex_pixels > 50,
        "ベジェ制御点による曲線が直線中点より上方に描画されていること: apex={curve_apex_pixels}"
    );
    // Hold interval maintains completed frame
    assert!(
        psnr_rgb(&t_done, &t_hold) >= 50.0,
        "draw_duration_ms 以降の保持区間で完成状態が維持されること"
    );

    // Export MP4 and check PNG <-> MP4 parity at start/mid/end
    let mp4_path = dir.path("trim_path.mp4");
    mcp_reloaded.call_ok(
        "export_video",
        json!({
            "project_path": project_path,
            "output_path": mp4_path.to_string_lossy(),
            "quality": "draft",
        }),
    );
    for (t_ms, p_img) in [(0u32, &t_start), (500u32, &t_mid), (1000u32, &t_done)] {
        let m_img = extract_mp4_frame_at_sec(&mp4_path, f64::from(t_ms) / 1000.0);
        let p = psnr_rgb(p_img, &m_img);
        assert!(
            p >= 26.0,
            "TrimPath t={t_ms}ms で Preview PNG と MP4 が一致すること: PSNR={p:.2}"
        );
    }

    // Compare cubic_bezier vs linear at t=250ms
    let cb_250 = render_png(
        &mcp_reloaded,
        &project_path,
        &dir.path("tp_cb_250.png"),
        250,
    );
    mcp_reloaded.call_ok(
        "upsert_trim_path",
        json!({
            "project_path": project_path,
            "id": "tp_route",
            "easing": "linear",
        }),
    );
    let lin_250 = render_png(
        &mcp_reloaded,
        &project_path,
        &dir.path("tp_lin_250.png"),
        250,
    );
    assert!(
        count_diff_pixels(&cb_250, &lin_250, 20) > 20,
        "cubic_bezier と linear で途中時刻 t=250ms の描画画素が異なること"
    );

    // Partial update via CLI: color only preserves anchors/marker/duration
    let patch_color = json!({
        "id": "tp_route",
        "stroke_color_hex": "#22c55e",
        "dashed": true,
        "dash_length_px": 14.0,
        "dash_gap_px": 10.0,
        "trim_start_pct": 0.1,
    })
    .to_string();
    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "upsert_trim_path",
        &patch_color,
    ]);
    assert_eq!(code, 0, "CLI patch trim path failed: {stderr}");

    let after_cli = mcp.call_ok("get_mograph_state", json!({ "project_path": project_path }));
    assert_eq!(after_cli["trim_paths"][0]["name"], json!("経路ライン"));
    assert_eq!(
        after_cli["trim_paths"][0]["stroke_color_hex"],
        json!("#22c55e")
    );
    assert_eq!(after_cli["trim_paths"][0]["dashed"], json!(true));
    assert_eq!(after_cli["trim_paths"][0]["marker"]["size_px"], json!(24.0));

    // Partial update draw_duration_ms: null resets to None (draws over full duration_ms)
    mcp.call_ok(
        "upsert_trim_path",
        json!({
            "project_path": project_path,
            "id": "tp_route",
            "draw_duration_ms": null,
        }),
    );
    let after_null = mcp.call_ok("get_mograph_state", json!({ "project_path": project_path }));
    assert!(after_null["trim_paths"][0]["draw_duration_ms"].is_null());

    // Partial marker update with custom image renders yellow marker pixels
    mcp.call_ok(
        "upsert_trim_path",
        json!({
            "project_path": project_path,
            "id": "tp_route",
            "marker": {
                "kind": "image",
                "image_path": custom_marker_png.to_string_lossy(),
                "size_px": 30.0,
            },
        }),
    );
    let marker_img_frame = render_png(&mcp, &project_path, &dir.path("tp_marker_img.png"), 1000);
    let yellow_px = count_color_match(&marker_img_frame, [255, 220, 0], 25);
    assert!(
        yellow_px > 50,
        "カスタム画像マーカーが実描画されること: yellow_px={yellow_px}"
    );
    let mp4_marker = dir.path("trim_path_marker.mp4");
    mcp.call_ok(
        "export_video",
        json!({
            "project_path": project_path,
            "output_path": mp4_marker.to_string_lossy(),
            "quality": "draft",
        }),
    );
    let mp4_marker_frame = extract_mp4_frame_at_sec(&mp4_marker, 1.0);
    assert!(
        count_color_match(&mp4_marker_frame, [255, 220, 0], 45) > 30,
        "MP4 書き出しでもカスタム画像マーカーが実描画されること"
    );

    // Remove trim path + Undo/Redo + missing ID candidate hint
    mcp.call_ok(
        "remove_trim_path",
        json!({ "project_path": project_path, "trim_path_id": "tp_route" }),
    );
    let after_rm = render_png(&mcp, &project_path, &dir.path("tp_after_rm.png"), 500);
    assert!(
        psnr_rgb(&base_img, &after_rm) >= 55.0,
        "削除後は基準フレームに戻ること"
    );
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(
        mcp.call_ok("get_mograph_state", json!({ "project_path": project_path }))["trim_paths"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    assert_eq!(
        mcp.call_ok("get_mograph_state", json!({ "project_path": project_path }))["trim_paths"]
            .as_array()
            .unwrap()
            .len(),
        0,
        "redo_project で削除状態が再適用されること"
    );
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let err_missing = mcp.call_err(
        "remove_trim_path",
        json!({ "project_path": project_path, "trim_path_id": "tp_rout" }),
    );
    assert_japanese_error_no_english_leak(&err_missing, "remove missing trim path");
    assert!(
        err_missing.contains("tp_route"),
        "近い候補 ID 'tp_route' を案内すること: {err_missing}"
    );
}

#[test]
fn scenario_3_image_sequence_natural_sort_gap_replace_and_export() {
    let dir = ScratchDir::new("s3_image_seq");
    let project_path = dir.path_str("image_seq.sht");
    let seq_dir = dir.path("cels");
    fs::create_dir_all(&seq_dir).unwrap();

    // Digit-crossing sequence with gap at #9 (1, 2, ..., 8, [missing 9], 10)
    // Distinct colors for frame #1, #2, #8, #10 to prove numeric order (not lex 1, 10, 2)
    let f1 = seq_dir.join("cel_1.png");
    let f2 = seq_dir.join("cel_2.png");
    let f10 = seq_dir.join("cel_10.png");
    let sub_png = dir.path("sub.png");
    let fix_9 = dir.path("fix_9.png");
    let replace_2 = dir.path("replace_2.png");

    write_rect_png(&f1, 160, 120, [20, 20, 140, 100], [255, 40, 40, 255]); // Red
    write_rect_png(&f2, 160, 120, [20, 20, 140, 100], [40, 240, 60, 255]); // Green
    write_rect_png(&f10, 160, 120, [20, 20, 140, 100], [40, 120, 255, 255]); // Blue
    write_rect_png(&sub_png, 160, 120, [20, 20, 140, 100], [250, 210, 30, 255]); // Yellow
    write_rect_png(&fix_9, 160, 120, [20, 20, 140, 100], [220, 60, 240, 255]); // Magenta
    write_rect_png(
        &replace_2,
        160,
        120,
        [20, 20, 140, 100],
        [40, 230, 230, 255],
    ); // Cyan

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    create_base_project(&mcp, &project_path, "ImageSeqR3");

    // 1. Import from dir_path via MCP (natural numeric sort: 1..=10, missing 3..=9)
    mcp.call_ok(
        "import_image_sequence",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "clip_id": "seq_dir_clip",
            "name": "DirSeq",
            "dir_path": seq_dir.to_string_lossy(),
            "gap_policy": "leave_blank",
            "start_frame": 0,
            "placement_mode": "exact",
        }),
    );
    let state = mcp.call_ok("get_mograph_state", json!({ "project_path": project_path }));
    let spec = &state["clip_image_sequences"]["seq_dir_clip"];
    assert_eq!(spec["start_number"], json!(1));
    assert_eq!(spec["end_number"], json!(10));
    assert_eq!(
        spec["missing_indices"],
        json!([3, 4, 5, 6, 7, 8, 9]),
        "欠番を詰めず 3..=9 を検出すること"
    );

    // 2. Also test unsorted paths import + start_frame > 0 + placement_mode + transform via CLI
    let paths_payload = json!({
        "track_id": "v1",
        "clip_id": "seq_paths_clip",
        "name": "PathsSeq",
        "paths": [
            f10.to_string_lossy(),
            f1.to_string_lossy(),
            f2.to_string_lossy(),
        ],
        "start_frame": 10,
        "placement_mode": "append",
        "transform": { "opacity": 0.9 },
    })
    .to_string();
    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "import_image_sequence",
        &paths_payload,
    ]);
    assert_eq!(code, 0, "CLI import_image_sequence failed: {stderr}");

    // 3. Export PNG sequence WITH missing frames (leave_blank) preserving alpha=0 and 10 frames!
    let gap_export_dir = dir.path("export_gap");
    let gap_exp = mcp.call_ok(
        "export_timeline_png_sequence",
        json!({
            "project_path": project_path,
            "output_dir": gap_export_dir.to_string_lossy(),
            "prefix": "shot_",
            "start_number": 101,
            "pad_width": 4,
            "start_frame": 0,
            "end_frame": 10,
            "transparent_background": true,
        }),
    );
    assert_eq!(gap_exp["outcome"]["frame_count"], json!(10));
    let paths_arr = gap_exp["outcome"]["exported_paths"].as_array().unwrap();
    assert_eq!(paths_arr.len(), 10);
    assert!(
        paths_arr[0].as_str().unwrap().ends_with("shot_0101.png"),
        "prefix/start_number/pad_width 通りに命名されること: {}",
        paths_arr[0]
    );
    // Natural sort check: slot 0 = cel_1 (red), slot 1 = cel_2 (green), slot 2 = blank (alpha 0), slot 9 = cel_10 (blue)
    let exp_0 = image::open(paths_arr[0].as_str().unwrap())
        .unwrap()
        .to_rgba8();
    let exp_1 = image::open(paths_arr[1].as_str().unwrap())
        .unwrap()
        .to_rgba8();
    let exp_2 = image::open(paths_arr[2].as_str().unwrap())
        .unwrap()
        .to_rgba8();
    let exp_9 = image::open(paths_arr[9].as_str().unwrap())
        .unwrap()
        .to_rgba8();
    assert!(
        count_color_match(&exp_0, [255, 40, 40], 20) > 100,
        "コマ0が赤(cel_1)"
    );
    assert!(
        count_color_match(&exp_1, [40, 240, 60], 20) > 100,
        "コマ1が緑(cel_2) — 辞書順10ではない"
    );
    assert_eq!(exp_2.get_pixel(160, 90)[3], 0, "欠番コマ2が透過(alpha=0)");
    assert!(
        count_color_match(&exp_9, [40, 120, 255], 20) > 100,
        "コマ9が青(cel_10)"
    );

    // 4. Switch gap_policy to hold_previous and substitute_path
    mcp.call_ok(
        "update_image_sequence",
        json!({
            "project_path": project_path,
            "clip_id": "seq_dir_clip",
            "gap_policy": "hold_previous",
        }),
    );
    let hold_f2 = render_png(&mcp, &project_path, &dir.path("hold_f2.png"), 200);
    assert!(
        count_color_match(&hold_f2, [40, 240, 60], 20) > 100,
        "hold_previous で前コマ(緑)を保持"
    );

    mcp.call_ok(
        "update_image_sequence",
        json!({
            "project_path": project_path,
            "clip_id": "seq_dir_clip",
            "gap_policy": "substitute_path",
            "substitute_path": sub_png.to_string_lossy(),
        }),
    );
    let sub_f2 = render_png(&mcp, &project_path, &dir.path("sub_f2.png"), 200);
    assert!(
        count_color_match(&sub_f2, [250, 210, 30], 20) > 100,
        "substitute_path で黄色差替画像を描画"
    );

    // Idempotent update_image_sequence (same gap_policy + same substitute_path): Redo preserved & .sht unchanged (MCP & CLI)
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    mcp.call_ok(
        "update_image_sequence",
        json!({
            "project_path": project_path,
            "clip_id": "seq_dir_clip",
            "gap_policy": "hold_previous",
        }),
    );
    let u = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(u["can_redo"], true);
    let bytes_before_noop = fs::read(&project_path).unwrap();
    let noop = mcp.call_ok(
        "update_image_sequence",
        json!({
            "project_path": project_path,
            "clip_id": "seq_dir_clip",
            "gap_policy": "substitute_path",
            "substitute_path": sub_png.to_string_lossy(),
        }),
    );
    assert_eq!(noop["can_redo"], true, "Redo 履歴維持");
    assert_eq!(fs::read(&project_path).unwrap(), bytes_before_noop);

    let cli_noop_payload = json!({
        "clip_id": "seq_dir_clip",
        "gap_policy": "substitute_path",
        "substitute_path": sub_png.to_string_lossy(),
    })
    .to_string();
    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "update_image_sequence",
        &cli_noop_payload,
    ]);
    assert_eq!(
        code, 0,
        "CLI idempotent update_image_sequence failed: {stderr}"
    );
    assert_eq!(fs::read(&project_path).unwrap(), bytes_before_noop);

    // 5. Fill gap #9 and replace existing frame #2 without shifting siblings
    mcp.call_ok(
        "update_image_sequence",
        json!({
            "project_path": project_path,
            "clip_id": "seq_dir_clip",
            "replace_frame_number": 9,
            "replace_frame_path": fix_9.to_string_lossy(),
        }),
    );
    mcp.call_ok(
        "update_image_sequence",
        json!({
            "project_path": project_path,
            "clip_id": "seq_dir_clip",
            "replace_frame_number": 2,
            "replace_frame_path": replace_2.to_string_lossy(),
        }),
    );

    let updated_state = mcp.call_ok("get_mograph_state", json!({ "project_path": project_path }));
    assert_eq!(
        updated_state["clip_image_sequences"]["seq_dir_clip"]["missing_indices"],
        json!([3, 4, 5, 6, 7, 8])
    );

    // 6. Export opaque background via CLI and verify background_hex + distinct frames + reload persistence
    let opaque_dir = dir.path("export_opaque");
    let exp_payload = json!({
        "output_dir": opaque_dir.to_string_lossy(),
        "prefix": "bg_",
        "start_number": 1,
        "pad_width": 3,
        "start_frame": 0,
        "end_frame": 10,
        "transparent_background": false,
        "background_hex": "#112233",
    })
    .to_string();
    let (code, exp_json, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "export_timeline_png_sequence",
        &exp_payload,
    ]);
    assert_eq!(code, 0, "CLI export_timeline_png_sequence failed: {stderr}");
    let out_paths = exp_json["outcome"]["exported_paths"].as_array().unwrap();
    assert_eq!(out_paths.len(), 10);
    let o_1 = image::open(out_paths[1].as_str().unwrap())
        .unwrap()
        .to_rgba8();
    let o_8 = image::open(out_paths[8].as_str().unwrap())
        .unwrap()
        .to_rgba8();
    assert_eq!(
        o_1.get_pixel(0, 0).0,
        [0x11, 0x22, 0x33, 255],
        "不透明背景色 #112233 一致"
    );
    assert!(
        count_color_match(&o_1, [40, 230, 230], 20) > 100,
        "既存差替コマ#2がシアン"
    );
    assert!(
        count_color_match(&o_8, [220, 60, 240], 20) > 100,
        "補完コマ#9がマゼンタ"
    );

    // Verify reload persistence in fresh ShitateyaApp
    let app_reloaded = ShitateyaApp::with_in_memory_presets();
    let mcp_reloaded = McpClient::new(&app_reloaded);
    let reloaded =
        mcp_reloaded.call_ok("get_mograph_state", json!({ "project_path": project_path }));
    assert_eq!(
        reloaded["clip_image_sequences"]["seq_dir_clip"]["missing_indices"],
        json!([3, 4, 5, 6, 7, 8])
    );
    let paths_spec = &reloaded["clip_image_sequences"]["seq_paths_clip"];
    assert_eq!(paths_spec["start_number"], json!(1));
    assert_eq!(paths_spec["end_number"], json!(10));
    assert_eq!(
        paths_spec["missing_indices"],
        json!([3, 4, 5, 6, 7, 8, 9]),
        "CLI paths 読込でも桁跨ぎ自然順ソートと欠番検出が維持されること"
    );
}

#[test]
fn scenario_4_strict_japanese_validation_non_destructive_mcp_and_cli() {
    let dir = ScratchDir::new("s4_validation");
    let project_path = dir.path_str("validation.sht");
    let bg_png = dir.path("bg.png");
    let bad_txt = dir.path("notes.txt");
    let unnumbered_png = dir.path("abc.png");
    let empty_dir = dir.path("empty_dir");
    let dup_dir = dir.path("dup_dir");
    let valid_seq_dir = dir.path("valid_seq_dir");
    let wav = dir.path("a.wav");
    fs::create_dir_all(&empty_dir).unwrap();
    fs::create_dir_all(&dup_dir).unwrap();
    fs::create_dir_all(&valid_seq_dir).unwrap();
    fs::write(&bad_txt, "not a png").unwrap();
    write_solid_png(&bg_png, 160, 90, [20, 20, 30, 255]);
    write_solid_png(&unnumbered_png, 160, 90, [20, 20, 30, 255]);
    write_solid_png(&dup_dir.join("cel_1.png"), 64, 64, [255, 0, 0, 255]);
    write_solid_png(&dup_dir.join("cel_01.png"), 64, 64, [0, 255, 0, 255]);
    write_solid_png(&valid_seq_dir.join("f_1.png"), 64, 64, [255, 0, 0, 255]);
    write_solid_png(&valid_seq_dir.join("f_3.png"), 64, 64, [0, 0, 255, 255]);
    write_silent_wav(&wav, 0.5);

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    create_base_project(&mcp, &project_path, "ValidationR2");
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "v1", "id": "vid1",
            "name": "Vid1", "source_path": bg_png.to_string_lossy(),
            "start_ms": 0, "duration_ms": 1000, "placement_mode": "exact",
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path, "track_id": "a_bgm", "id": "aud1",
            "name": "Aud1", "source_path": wav.to_string_lossy(),
            "start_ms": 0, "duration_ms": 500, "placement_mode": "exact",
        }),
    );
    mcp.call_ok(
        "upsert_trim_path",
        json!({
            "project_path": project_path,
            "id": "tp_existing",
            "name": "Existing",
            "start_ms": 0,
            "duration_ms": 1000,
            "draw_duration_ms": 600,
            "trim_start_pct": 0.2,
            "trim_end_pct": 0.8,
            "anchors": [{"x": 0.1, "y": 0.5}, {"x": 0.9, "y": 0.5}],
        }),
    );
    mcp.call_ok(
        "import_image_sequence",
        json!({
            "project_path": project_path,
            "track_id": "v2",
            "clip_id": "seq_val",
            "name": "SeqVal",
            "dir_path": valid_seq_dir.to_string_lossy(),
            "gap_policy": "leave_blank",
            "start_frame": 0,
            "placement_mode": "exact",
        }),
    );

    let bytes_before = fs::read(&project_path).unwrap();
    let state_before = mcp.call_ok("inspect_project", json!({ "project_path": project_path }));

    let cases: Vec<(&str, Value, &str)> = vec![
        // set_clip_parent_anchor
        (
            "set_clip_parent_anchor",
            json!({ "project_path": project_path, "clip_id": "missing_clip", "anchor_x": 0.1 }),
            "missing clip",
        ),
        (
            "set_clip_parent_anchor",
            json!({ "project_path": project_path, "clip_id": "aud1", "anchor_x": 0.1 }),
            "audio clip",
        ),
        (
            "set_clip_parent_anchor",
            json!({ "project_path": project_path, "clip_id": "vid1" }),
            "no fields",
        ),
        (
            "set_clip_parent_anchor",
            json!({ "project_path": project_path, "clip_id": "vid1", "anchor_x": 3.0 }),
            "anchor_x range",
        ),
        (
            "set_clip_parent_anchor",
            json!({ "project_path": project_path, "clip_id": "vid1", "parent_clip_id": "aud1" }),
            "audio parent",
        ),
        (
            "set_clip_parent_anchor",
            json!({ "project_path": project_path, "clip_id": "vid1", "parent_clip_id": "   " }),
            "blank parent",
        ),
        (
            "set_clip_parent_anchor",
            json!({ "project_path": project_path, "clip_id": "vid1", "unparent_preserving_pose": true, "parent_clip_id": "vid1" }),
            "conflict unparent+parent",
        ),
        // upsert_trim_path
        (
            "upsert_trim_path",
            json!({ "project_path": project_path, "id": "tp_new" }),
            "missing required on create",
        ),
        (
            "upsert_trim_path",
            json!({ "project_path": project_path, "id": "tp_existing", "duration_ms": 400 }),
            "cross-field draw_duration_ms > duration_ms",
        ),
        (
            "upsert_trim_path",
            json!({ "project_path": project_path, "id": "tp_existing", "trim_start_pct": 0.9 }),
            "cross-field trim_start_pct > trim_end_pct",
        ),
        (
            "upsert_trim_path",
            json!({ "project_path": project_path, "id": "tp_existing", "stroke_color_hex": "#fff" }),
            "3-digit hex rejected",
        ),
        (
            "upsert_trim_path",
            json!({ "project_path": project_path, "id": "tp_existing", "stroke_width_px": 0.5 }),
            "stroke_width range",
        ),
        (
            "upsert_trim_path",
            json!({ "project_path": project_path, "id": "tp_existing", "anchors": [{"x": 0.1, "y": 0.5}] }),
            "too few anchors",
        ),
        (
            "upsert_trim_path",
            json!({ "project_path": project_path, "id": "tp_existing", "anchors": [{"x": 0.1, "y": 0.5, "typo": 1}, {"x": 0.9, "y": 0.5}] }),
            "unknown anchor key",
        ),
        (
            "upsert_trim_path",
            json!({ "project_path": project_path, "id": "tp_existing", "dashed": true, "dash_length_px": 0.0 }),
            "dash length 0",
        ),
        (
            "upsert_trim_path",
            json!({ "project_path": project_path, "id": "tp_existing", "marker": { "kind": "image", "image_path": "/nonexistent/pin.png" } }),
            "missing marker image",
        ),
        (
            "upsert_trim_path",
            json!({ "project_path": project_path, "id": "tp_existing", "marker": { "kind": "star" } }),
            "invalid marker kind",
        ),
        (
            "upsert_trim_path",
            json!({ "project_path": project_path, "id": "tp_existing", "marker": { "color_hex": "#abc" } }),
            "marker 3-digit hex",
        ),
        // remove_trim_path
        (
            "remove_trim_path",
            json!({ "project_path": project_path, "trim_path_id": "tp_miss" }),
            "missing trim path",
        ),
        // import_image_sequence
        (
            "import_image_sequence",
            json!({ "project_path": project_path, "track_id": "v_nope", "clip_id": "c1", "name": "C", "paths": [bg_png.to_string_lossy()] }),
            "missing track",
        ),
        (
            "import_image_sequence",
            json!({ "project_path": project_path, "track_id": "a_bgm", "clip_id": "c1", "name": "C", "paths": [bg_png.to_string_lossy()] }),
            "audio track",
        ),
        (
            "import_image_sequence",
            json!({ "project_path": project_path, "track_id": "v1", "clip_id": "vid1", "name": "Dup", "paths": [bg_png.to_string_lossy()] }),
            "duplicate clip_id",
        ),
        (
            "import_image_sequence",
            json!({ "project_path": project_path, "track_id": "v1", "clip_id": "c2", "name": "C" }),
            "neither paths nor dir",
        ),
        (
            "import_image_sequence",
            json!({ "project_path": project_path, "track_id": "v1", "clip_id": "c2", "name": "C", "paths": [bg_png.to_string_lossy()], "dir_path": empty_dir.to_string_lossy() }),
            "both paths and dir",
        ),
        (
            "import_image_sequence",
            json!({ "project_path": project_path, "track_id": "v1", "clip_id": "c2", "name": "C", "paths": [] }),
            "empty paths",
        ),
        (
            "import_image_sequence",
            json!({ "project_path": project_path, "track_id": "v1", "clip_id": "c2", "name": "C", "paths": [bad_txt.to_string_lossy()] }),
            "non-png",
        ),
        (
            "import_image_sequence",
            json!({ "project_path": project_path, "track_id": "v1", "clip_id": "c2", "name": "C", "paths": [unnumbered_png.to_string_lossy()] }),
            "unnumbered png",
        ),
        (
            "import_image_sequence",
            json!({ "project_path": project_path, "track_id": "v1", "clip_id": "c2", "name": "C", "dir_path": dup_dir.to_string_lossy() }),
            "duplicate seq number",
        ),
        (
            "import_image_sequence",
            json!({ "project_path": project_path, "track_id": "v1", "clip_id": "c2", "name": "C", "dir_path": empty_dir.to_string_lossy() }),
            "empty dir",
        ),
        (
            "import_image_sequence",
            json!({ "project_path": project_path, "track_id": "v1", "clip_id": "c2", "name": "C", "paths": [bg_png.to_string_lossy()], "gap_policy": "warp" }),
            "invalid gap policy",
        ),
        // update_image_sequence (hit real branches on real sequence clip `seq_val`!)
        (
            "update_image_sequence",
            json!({ "project_path": project_path, "clip_id": "vid1", "gap_policy": "leave_blank" }),
            "non-sequence clip",
        ),
        (
            "update_image_sequence",
            json!({ "project_path": project_path, "clip_id": "seq_val" }),
            "no update fields",
        ),
        (
            "update_image_sequence",
            json!({ "project_path": project_path, "clip_id": "seq_val", "replace_frame_number": 2 }),
            "partial replace args",
        ),
        (
            "update_image_sequence",
            json!({ "project_path": project_path, "clip_id": "seq_val", "replace_frame_number": 99, "replace_frame_path": bg_png.to_string_lossy() }),
            "replace frame out of range",
        ),
        (
            "update_image_sequence",
            json!({ "project_path": project_path, "clip_id": "seq_val", "replace_frame_number": 2, "replace_frame_path": "/nonexistent/fix.png" }),
            "replace frame missing file",
        ),
        (
            "update_image_sequence",
            json!({ "project_path": project_path, "clip_id": "seq_val", "gap_policy": "warp" }),
            "update invalid gap policy",
        ),
        (
            "update_image_sequence",
            json!({ "project_path": project_path, "clip_id": "seq_val", "gap_policy": "substitute_path", "substitute_path": "/nonexistent/sub.png" }),
            "update missing substitute_path",
        ),
        (
            "update_image_sequence",
            json!({ "project_path": project_path, "clip_id": "seq_val", "gap_policy": "substitute_path", "substitute_path": null }),
            "update substitute_path null with gap",
        ),
        // u32 overflow (> u32::MAX) must return Japanese error (no English parameter leak!)
        (
            "upsert_trim_path",
            json!({ "project_path": project_path, "id": "tp_existing", "start_ms": 5_000_000_000u64 }),
            "u32 overflow start_ms",
        ),
        // export_timeline_png_sequence
        (
            "export_timeline_png_sequence",
            json!({ "project_path": project_path, "output_dir": "   " }),
            "blank output_dir",
        ),
        (
            "export_timeline_png_sequence",
            json!({ "project_path": project_path, "output_dir": dir.path_str("o"), "prefix": "../escape_" }),
            "prefix traversal",
        ),
        (
            "export_timeline_png_sequence",
            json!({ "project_path": project_path, "output_dir": dir.path_str("o"), "prefix": "a\\b_" }),
            "prefix backslash",
        ),
        (
            "export_timeline_png_sequence",
            json!({ "project_path": project_path, "output_dir": dir.path_str("o"), "prefix": "" }),
            "empty prefix",
        ),
        (
            "export_timeline_png_sequence",
            json!({ "project_path": project_path, "output_dir": dir.path_str("o"), "pad_width": 13 }),
            "pad_width range",
        ),
        (
            "export_timeline_png_sequence",
            json!({ "project_path": project_path, "output_dir": dir.path_str("o"), "width": 320 }),
            "width without height",
        ),
        (
            "export_timeline_png_sequence",
            json!({ "project_path": project_path, "output_dir": dir.path_str("o"), "start_frame": 5, "end_frame": 5 }),
            "empty frame range",
        ),
        (
            "export_timeline_png_sequence",
            json!({ "project_path": project_path, "output_dir": dir.path_str("o"), "start_frame": 999 }),
            "start_frame past end",
        ),
        (
            "export_timeline_png_sequence",
            json!({ "project_path": project_path, "output_dir": dir.path_str("o"), "transparent_background": false, "background_hex": "nothex" }),
            "bad background_hex",
        ),
        (
            "export_timeline_png_sequence",
            json!({ "project_path": project_path, "output_dir": dir.path_str("o"), "transparent_background": false, "background_hex": "#fff" }),
            "3-digit background_hex rejected",
        ),
    ];

    for (tool, args, label) in cases {
        let err = mcp.call_err(tool, args);
        assert_japanese_error_no_english_leak(&err, label);
        match label {
            "non-sequence clip" => assert!(err.contains("連番PNG素材ではありません"), "{err}"),
            "no update fields" => assert!(err.contains("少なくとも 1 つ指定"), "{err}"),
            "partial replace args" => assert!(err.contains("両方"), "{err}"),
            "replace frame out of range" => assert!(err.contains("連番範囲"), "{err}"),
            "replace frame missing file" => assert!(err.contains("見つかりません"), "{err}"),
            "update invalid gap policy" => assert!(err.contains("gap_policy"), "{err}"),
            "update missing substitute_path" => assert!(err.contains("見つかりません"), "{err}"),
            "update substitute_path null with gap" => {
                assert!(err.contains("substitute_path"), "{err}")
            }
            "3-digit background_hex rejected" => {
                assert!(err.contains("3 桁 #RGB は不可"), "{err}")
            }
            _ => {}
        }
    }

    // Also verify missing .sht on get_mograph_state returns error
    let _ = mcp.call_err(
        "get_mograph_state",
        json!({ "project_path": dir.path_str("does_not_exist.sht") }),
    );

    // Also verify CLI returns non-zero + Japanese error without mutating .sht
    let bad_cli = json!({
        "clip_id": "vid1",
        "parent_clip_id": "aud1",
    })
    .to_string();
    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_clip_parent_anchor",
        &bad_cli,
    ]);
    assert_ne!(code, 0, "CLI invalid request must return non-zero");
    assert_japanese_error_no_english_leak(&stderr, "CLI invalid parent");

    assert_eq!(
        fs::read(&project_path).unwrap(),
        bytes_before,
        "全異常入力の後に .sht バイト列が不変であること"
    );
    assert_eq!(
        mcp.call_ok("inspect_project", json!({ "project_path": project_path })),
        state_before,
        "全異常入力の後にメモリ状態が不変であること"
    );
}
