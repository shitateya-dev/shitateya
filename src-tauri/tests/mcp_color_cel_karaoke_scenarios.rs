//! 利用者シナリオ: 外部アシスタント（MCP）および端末（CLI）から
//! 高度な色調補正（`ClipAdvancedColorSpec`）・作画セルタイムシート（`CelTimesheetSpec` / XDTS 往復）・
//! 強調字幕／カラオケスイープ（`KaraokeSubtitleSpec`）・複数画角自動リフレーム（`aspect_reframe`）を
//! 同じ `.sht` 作品ファイルへ読み書きし、実画素差分・XDTS 往復・冪等性・Undo/Redo・非破壊日本語検証まで実証する（Issue #706）。

use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::timeline::adapters::composite_cel_timesheet_frame_rgba;
use shitateya_core::features::timeline::domain::cel_timesheet::CelTimesheetSpec;
use shitateya_core::features::timeline::domain::BLUR_FILL_TRACK_ID;
use shitateya_lib::headless::McpSession;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_mcp_color_cel_karaoke_706_{label}_{}_{seq}",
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
        "ClipAdvancedColorSpec",
        "CelTimesheetSpec",
        "KaraokeSubtitleSpec",
        "TrackNotFound",
        "ClipNotFound",
        "SubtitleCueNotFound",
        "must be finite",
        "must be within",
        "must be at least",
        "must not be empty",
        "Advanced color grading applies to",
        "Unsupported video reframe mode",
        "Video variant",
        "Timesheet fps and total_frames",
        "Timesheet layer id",
        "Unknown cell key",
        "Overlapping exposures",
    ];
    for needle in forbidden {
        assert!(
            !err.contains(needle),
            "[{context}] leaked raw English '{needle}' in error: {err}"
        );
    }
}

fn write_solid_png(path: &PathBuf, width: u32, height: u32, rgba: [u8; 4]) {
    let img = RgbaImage::from_pixel(width, height, Rgba(rgba));
    img.save_with_format(path, ImageFormat::Png)
        .expect("save solid png");
}

fn write_multicolor_scene_png(path: &PathBuf, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let fx = x as f64 / width as f64;
            let fy = y as f64 / height as f64;
            let pixel = if fx < 0.35 {
                // Vivid blue left stripe
                [25, 90, 235, 255]
            } else if fx > 0.65 {
                // Warm orange/red right stripe
                [235, 85, 35, 255]
            } else if fy < 0.45 {
                // Bright sunlit center top
                [235, 225, 195, 255]
            } else {
                // Rich mid-green center bottom
                [45, 185, 95, 255]
            };
            img.put_pixel(x, y, Rgba(pixel));
        }
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("save scene png");
}

fn render_png(
    mcp: &McpClient<'_>,
    project_path: &str,
    time_ms: u32,
    out_path: &PathBuf,
) -> RgbaImage {
    mcp.call_ok(
        "render_timeline_frame",
        json!({
            "project_path": project_path,
            "time_ms": time_ms,
            "output_path": out_path.to_string_lossy(),
        }),
    );
    image::open(out_path).expect("open rendered png").to_rgba8()
}

fn mean_abs_rgb_diff(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(
        a.dimensions(),
        b.dimensions(),
        "image dimensions must match for pixel diff"
    );
    let mut sum = 0u64;
    let count = (a.width() * a.height() * 3) as f64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            sum += (pa.0[c] as i32 - pb.0[c] as i32).unsigned_abs() as u64;
        }
    }
    sum as f64 / count.max(1.0)
}

fn count_diff_pixels(a: &RgbaImage, b: &RgbaImage, threshold: u8) -> usize {
    assert_eq!(
        a.dimensions(),
        b.dimensions(),
        "image dimensions must match"
    );
    a.pixels()
        .zip(b.pixels())
        .filter(|(pa, pb)| {
            (0..3).any(|c| (pa.0[c] as i32 - pb.0[c] as i32).unsigned_abs() as u8 > threshold)
        })
        .count()
}

#[test]
fn scenario_tools_list_exposes_138_tools_including_color_cel_karaoke_reframe() {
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
        147,
        "expected exact 147 MCP tools (144 catalog + 3 meta) in full mode"
    );

    let names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
    for expected in [
        "get_clip_advanced_color",
        "set_clip_advanced_color",
        "get_cel_timesheet",
        "set_cel_timesheet",
        "set_subtitle_karaoke",
        "apply_aspect_reframe",
    ] {
        assert!(
            names.contains(&expected),
            "missing expected tool '{expected}' in tools/list"
        );
    }
}

#[test]
fn scenario_1_advanced_color_all_stages_pixel_diff_idempotency_undo_and_validation() {
    let dir = ScratchDir::new("adv_color");
    let scene_png = dir.path("scene.png");
    write_multicolor_scene_png(&scene_png, 320, 180);
    let project_path = dir.path_str("color.sht");

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    mcp.call_ok(
        "create_project",
        json!({ "project_path": project_path, "name": "ColorTest", "width": 320, "height": 180, "fps": 30 }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "id": "clip_main",
            "name": "Scene",
            "source_path": scene_png.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 3000,
        }),
    );
    // Apply a base primary adjustment so Primary node bypass visibly alters pixels
    mcp.call_ok(
        "update_clip_adjustment",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "clip_id": "clip_main",
            "exposure": 0.6,
        }),
    );

    // Read-only initial inspection
    let before_bytes = fs::read(&project_path).unwrap();
    let init_all = mcp.call_ok(
        "get_clip_advanced_color",
        json!({ "project_path": project_path }),
    );
    assert_eq!(init_all["active_clip_ids"].as_array().unwrap().len(), 0);
    let init_one = mcp.call_ok(
        "get_clip_advanced_color",
        json!({ "project_path": project_path, "clip_id": "clip_main" }),
    );
    assert!(init_one["advanced_color"].is_null());
    assert_eq!(init_one["has_active_effect"], false);
    assert_eq!(fs::read(&project_path).unwrap(), before_bytes);

    let baseline = render_png(&mcp, &project_path, 500, &dir.path("base.png"));

    // 1a. film_look + power_window
    let set_film = mcp.call_ok(
        "set_clip_advanced_color",
        json!({
            "project_path": project_path,
            "clip_id": "clip_main",
            "film_look": { "enabled": true, "monochrome": true, "vignette": 0.6, "warmth": 0.35 },
            "power_window": { "enabled": true, "shape": "oval", "grade": { "exposure": 0.8 } },
        }),
    );
    assert_eq!(set_film["changed"], true);
    assert_eq!(set_film["has_active_effect"], true);
    let film_img = render_png(&mcp, &project_path, 500, &dir.path("film.png"));
    assert!(
        mean_abs_rgb_diff(&baseline, &film_img) > 10.0,
        "film_look + power_window must alter rendered pixels"
    );

    // Clear only power_window -> film_look stays; verify BOTH power_window and film_look independently alter pixels
    let after_clear_pw = mcp.call_ok(
        "set_clip_advanced_color",
        json!({
            "project_path": project_path,
            "clip_id": "clip_main",
            "clear_power_window": true,
        }),
    );
    assert_eq!(after_clear_pw["changed"], true);
    assert!(after_clear_pw["advanced_color"]["power_window"].is_null());
    assert_eq!(
        after_clear_pw["advanced_color"]["film_look"]["enabled"],
        true
    );
    let film_only_img = render_png(&mcp, &project_path, 500, &dir.path("film_only.png"));
    assert!(
        mean_abs_rgb_diff(&film_img, &film_only_img) > 3.0,
        "power_window must independently alter pixels beyond film_look"
    );
    assert!(
        mean_abs_rgb_diff(&baseline, &film_only_img) > 10.0,
        "film_look must independently alter pixels"
    );

    // Undo once -> can_redo: true -> idempotent re-apply keeps can_redo: true and .sht bytes intact
    let undone = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(undone["can_redo"], true);
    let snap_bytes = fs::read(&project_path).unwrap();
    let idem = mcp.call_ok(
        "set_clip_advanced_color",
        json!({
            "project_path": project_path,
            "clip_id": "clip_main",
            "film_look": { "enabled": true, "monochrome": true, "vignette": 0.6, "warmth": 0.35 },
            "power_window": { "enabled": true, "shape": "oval", "grade": { "exposure": 0.8 } },
        }),
    );
    assert_eq!(idem["changed"], false);
    assert_eq!(idem["can_redo"], true);
    assert_eq!(fs::read(&project_path).unwrap(), snap_bytes);
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));

    // Clear film_look so each individual stage diff is measured cleanly against baseline
    mcp.call_ok(
        "set_clip_advanced_color",
        json!({ "project_path": project_path, "clip_id": "clip_main", "clear": true }),
    );
    let cleared_img = render_png(&mcp, &project_path, 500, &dir.path("cleared.png"));
    assert!(mean_abs_rgb_diff(&baseline, &cleared_img) < 0.5);

    // 1b. hsl_qualifier pixel diff
    mcp.call_ok(
        "set_clip_advanced_color",
        json!({
            "project_path": project_path,
            "clip_id": "clip_main",
            "hsl_qualifier": {
                "enabled": true,
                "hue_center_deg": 220.0,
                "hue_width_deg": 60.0,
                "grade": { "hue_shift_deg": 120.0, "saturation": 0.3 }
            }
        }),
    );
    let hsl_img = render_png(&mcp, &project_path, 500, &dir.path("hsl.png"));
    assert!(
        mean_abs_rgb_diff(&baseline, &hsl_img) > 5.0,
        "hsl_qualifier must alter pixels"
    );

    // 1c. color_curves pixel diff
    mcp.call_ok(
        "set_clip_advanced_color",
        json!({
            "project_path": project_path,
            "clip_id": "clip_main",
            "clear_hsl_qualifier": true,
            "color_curves": {
                "enabled": true,
                "hue_vs_sat": [{ "x": 0.0, "y": -0.8 }, { "x": 0.5, "y": -0.8 }, { "x": 1.0, "y": -0.8 }]
            }
        }),
    );
    let curves_img = render_png(&mcp, &project_path, 500, &dir.path("curves.png"));
    assert!(
        mean_abs_rgb_diff(&baseline, &curves_img) > 5.0,
        "color_curves must alter pixels"
    );

    // 1d. node_graph (Primary bypass + SerialCustom delta) pixel diff via CLI
    let node_payload = json!({
        "clip_id": "clip_main",
        "clear_color_curves": true,
        "node_graph": {
            "version": 1,
            "topology": "serial",
            "selected_node_id": "node_primary",
            "nodes": [
                { "id": "node_primary", "kind": "primary", "label": "プライマリ", "bypassed": true, "removable": false },
                { "id": "node_hsl", "kind": "hsl_qualifier", "label": "HSL", "bypassed": false, "removable": false },
                { "id": "node_window", "kind": "power_window", "label": "ウィンドウ", "bypassed": false, "removable": false },
                { "id": "node_lut", "kind": "lut_film", "label": "LUT", "bypassed": false, "removable": false },
                { "id": "node_custom", "kind": "serial_custom", "label": "追加", "bypassed": false, "removable": true, "grade_delta": { "exposure": -0.7 } }
            ]
        }
    });
    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_clip_advanced_color",
        &node_payload.to_string(),
    ]);
    assert_eq!(code, 0, "CLI node_graph failed: {stderr}");
    let node_img = render_png(&mcp, &project_path, 500, &dir.path("node.png"));
    assert!(
        mean_abs_rgb_diff(&baseline, &node_img) > 10.0,
        "node_graph bypass + serial_custom must alter pixels"
    );

    // 1e. Builtin LUT (kodak-2383) & custom .cube LUT
    mcp.call_ok(
        "set_clip_advanced_color",
        json!({
            "project_path": project_path,
            "clip_id": "clip_main",
            "clear_node_graph": true,
            "lut": { "selected_lut_id": "kodak-2383", "intensity": 1.0, "bypassed": false }
        }),
    );
    let lut_state = mcp.call_ok(
        "get_clip_advanced_color",
        json!({ "project_path": project_path, "clip_id": "clip_main" }),
    );
    assert_eq!(lut_state["lut_exists"], true);
    let lut_img = render_png(&mcp, &project_path, 500, &dir.path("lut.png"));
    assert!(
        mean_abs_rgb_diff(&baseline, &lut_img) > 3.0,
        "builtin kodak-2383 LUT must alter pixels"
    );

    // Custom LUT registration + application + reload verification
    let cube_invert = "TITLE \"Test Invert\"\nLUT_3D_SIZE 2\n\
        1 1 1\n0 1 1\n1 0 1\n0 0 1\n1 1 0\n0 1 0\n1 0 0\n0 0 0\n";
    mcp.call_ok(
        "upsert_custom_lut",
        json!({ "project_path": project_path, "lut_id": "my_invert", "cube_text": cube_invert }),
    );
    mcp.call_ok(
        "set_clip_advanced_color",
        json!({
            "project_path": project_path,
            "clip_id": "clip_main",
            "lut": { "selected_lut_id": "my_invert", "intensity": 1.0, "bypassed": false }
        }),
    );
    let custom_lut_img = render_png(&mcp, &project_path, 500, &dir.path("custom_lut.png"));
    assert!(mean_abs_rgb_diff(&baseline, &custom_lut_img) > 30.0);

    // Fresh ShitateyaApp reload check
    let reloaded_app = ShitateyaApp::with_in_memory_presets();
    let reloaded_mcp = McpClient::new(&reloaded_app);
    let reloaded = reloaded_mcp.call_ok(
        "get_clip_advanced_color",
        json!({ "project_path": project_path, "clip_id": "clip_main" }),
    );
    assert_eq!(
        reloaded["advanced_color"]["lut"]["selected_lut_id"],
        "my_invert"
    );
    assert_eq!(reloaded["lut_exists"], true);

    // 1f. Custom-ID node_graph without selected_node_id auto-syncs to first node ID
    let custom_nodes = mcp.call_ok(
        "set_clip_advanced_color",
        json!({
            "project_path": project_path,
            "clip_id": "clip_main",
            "node_graph": {
                "nodes": [{ "id": "p1", "kind": "primary", "label": "P" }]
            }
        }),
    );
    assert_eq!(
        custom_nodes["advanced_color"]["node_graph"]["selected_node_id"],
        "p1"
    );

    // delete_custom_lut leaves dangling empty ClipLutSpec -> next update prunes it cleanly
    mcp.call_ok(
        "set_clip_advanced_color",
        json!({ "project_path": project_path, "clip_id": "clip_main", "clear_node_graph": true }),
    );
    mcp.call_ok(
        "delete_custom_lut",
        json!({ "project_path": project_path, "lut_id": "my_invert" }),
    );
    let pruned = mcp.call_ok(
        "set_clip_advanced_color",
        json!({
            "project_path": project_path,
            "clip_id": "clip_main",
            "clear_film_look": true,
        }),
    );
    assert!(
        pruned["advanced_color"].is_null(),
        "empty dangling ClipLutSpec must be pruned when clearing last active stage"
    );

    // Strict validation errors (zero state/file mutation)
    let saved_bytes = fs::read(&project_path).unwrap();
    let bad_cases = [
        (
            "missing clip",
            json!({ "project_path": project_path, "clip_id": "no_such", "clear": true }),
        ),
        (
            "selected node on empty",
            json!({ "project_path": project_path, "clip_id": "clip_main", "node_graph": { "nodes": [], "selected_node_id": "bogus" } }),
        ),
        (
            "clear conflict",
            json!({ "project_path": project_path, "clip_id": "clip_main", "clear": true, "film_look": { "enabled": true } }),
        ),
        (
            "no update",
            json!({ "project_path": project_path, "clip_id": "clip_main" }),
        ),
        (
            "cinema_2383 noop",
            json!({ "project_path": project_path, "clip_id": "clip_main", "film_look": { "enabled": true, "preset_id": "cinema_2383" } }),
        ),
        (
            "bad lut id",
            json!({ "project_path": project_path, "clip_id": "clip_main", "lut": { "selected_lut_id": "nonexistent_lut" } }),
        ),
        (
            "hsl sat invert",
            json!({ "project_path": project_path, "clip_id": "clip_main", "hsl_qualifier": { "enabled": true, "sat_min": 0.9, "sat_max": 0.2 } }),
        ),
        (
            "curve x out",
            json!({ "project_path": project_path, "clip_id": "clip_main", "color_curves": { "enabled": true, "hue_vs_sat": [{ "x": 1.5, "y": 0.2 }] } }),
        ),
        (
            "missing primary",
            json!({ "project_path": project_path, "clip_id": "clip_main", "node_graph": { "nodes": [{ "id": "n1", "kind": "hsl_qualifier", "label": "H" }] } }),
        ),
        (
            "dup node id",
            json!({ "project_path": project_path, "clip_id": "clip_main", "node_graph": { "nodes": [{ "id": "n1", "kind": "primary", "label": "P" }, { "id": "n1", "kind": "hsl_qualifier", "label": "H" }] } }),
        ),
        (
            "bad grain",
            json!({ "project_path": project_path, "clip_id": "clip_main", "film_look": { "enabled": true, "grain_size": "70mm", "grain_amount": 0.5 } }),
        ),
        (
            "unknown nested key",
            json!({ "project_path": project_path, "clip_id": "clip_main", "power_window": { "bogus": 1 } }),
        ),
    ];
    for (label, payload) in bad_cases {
        let err = mcp.call_err("set_clip_advanced_color", payload);
        assert_japanese_error_no_english_leak(&err, label);
        assert_eq!(
            fs::read(&project_path).unwrap(),
            saved_bytes,
            "[{label}] mutated .sht"
        );
    }

    // CLI error exit non-zero + unchanged .sht
    let (bad_code, _, _) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_clip_advanced_color",
        &json!({ "clip_id": "clip_main", "lut": { "selected_lut_id": "nope" } }).to_string(),
    ]);
    assert_ne!(bad_code, 0);
    assert_eq!(fs::read(&project_path).unwrap(), saved_bytes);

    // Clear removes entry & repeated clear on an already-unset clip keeps can_redo: true
    mcp.call_ok(
        "set_clip_advanced_color",
        json!({ "project_path": project_path, "clip_id": "clip_main", "clear": true }),
    );
    mcp.call_ok(
        "add_timeline_marker",
        json!({ "project_path": project_path, "id": "marker_tmp_color", "time_ms": 100, "label": "tmp" }),
    );
    let undone_clear_tmp = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(undone_clear_tmp["can_redo"], true);
    let unset_bytes = fs::read(&project_path).unwrap();
    let repeat_clear = mcp.call_ok(
        "set_clip_advanced_color",
        json!({ "project_path": project_path, "clip_id": "clip_main", "clear": true }),
    );
    assert_eq!(repeat_clear["changed"], false);
    assert_eq!(repeat_clear["can_redo"], true);
    assert_eq!(fs::read(&project_path).unwrap(), unset_bytes);
    let cleared_state = mcp.call_ok(
        "get_clip_advanced_color",
        json!({ "project_path": project_path, "clip_id": "clip_main" }),
    );
    assert!(cleared_state["advanced_color"].is_null());
}

#[test]
fn scenario_2_cel_timesheet_xdts_roundtrip_null_blank_and_compositor_parity() {
    let dir = ScratchDir::new("cel_xdts");
    let bg_png = dir.path("bg.png");
    let cel_a = dir.path("a1.png");
    let cel_b = dir.path("a2.png");
    write_solid_png(&bg_png, 32, 32, [20, 40, 220, 255]); // blue
    write_solid_png(&cel_a, 32, 32, [240, 30, 30, 255]); // red
    write_solid_png(&cel_b, 32, 32, [30, 220, 60, 255]); // green

    let project_path = dir.path_str("cel.sht");
    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    mcp.call_ok(
        "create_project",
        json!({ "project_path": project_path, "name": "CelTest", "width": 320, "height": 180, "fps": 24 }),
    );

    let init_bytes = fs::read(&project_path).unwrap();
    let init = mcp.call_ok("get_cel_timesheet", json!({ "project_path": project_path }));
    assert!(init["cel_timesheet"].is_null());
    assert_eq!(fs::read(&project_path).unwrap(), init_bytes);

    let sheet_json = json!({
        "fps": 24,
        "total_frames": 12,
        "layers": [
            {
                "id": "bg",
                "name": "背景",
                "z_order": 0,
                "cells": { "BG": bg_png.to_string_lossy() },
                "exposures": [{ "start_frame": 0, "duration_frames": 12, "cell_key": "BG", "hold": true }]
            },
            {
                "id": "body",
                "name": "体",
                "z_order": 1,
                "cells": { "1": cel_a.to_string_lossy(), "2": cel_b.to_string_lossy() },
                "exposures": [
                    { "start_frame": 0, "duration_frames": 4, "cell_key": "1", "hold": false },
                    { "start_frame": 4, "duration_frames": 4, "cell_key": null, "hold": false },
                    { "start_frame": 8, "duration_frames": 4, "cell_key": "2", "hold": true }
                ]
            }
        ]
    });
    let set_res = mcp.call_ok(
        "set_cel_timesheet",
        json!({ "project_path": project_path, "timesheet": sheet_json }),
    );
    assert_eq!(set_res["changed"], true);

    let fetched = mcp.call_ok(
        "get_cel_timesheet",
        json!({ "project_path": project_path, "include_xdts": true, "evaluate_frame": 0 }),
    );
    let xdts_text = fetched["xdts_text"]
        .as_str()
        .expect("xdts_text")
        .to_string();
    assert!(xdts_text.starts_with("exchangeDigitalTimeSheet Save Data\n"));
    assert!(xdts_text.contains("SYMBOL_NULL_CELL"));
    assert_eq!(fetched["evaluated_hits"].as_array().unwrap().len(), 2);

    // Compositor pixel parity check
    let spec: CelTimesheetSpec = serde_json::from_value(fetched["cel_timesheet"].clone()).unwrap();
    let f0 = composite_cel_timesheet_frame_rgba(&spec, 0, 32, 32).unwrap();
    let f5 = composite_cel_timesheet_frame_rgba(&spec, 5, 32, 32).unwrap();
    let f9 = composite_cel_timesheet_frame_rgba(&spec, 9, 32, 32).unwrap();
    assert_eq!(f0.get_pixel(16, 16).0, [240, 30, 30, 255]); // red
    assert_eq!(f5.get_pixel(16, 16).0, [20, 40, 220, 255]); // blank -> blue bg
    assert_eq!(f9.get_pixel(16, 16).0, [30, 220, 60, 255]); // green

    // Clear via CLI then re-import exported XDTS text
    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_cel_timesheet",
        &json!({ "clear": true }).to_string(),
    ]);
    assert_eq!(code, 0, "CLI clear cel_timesheet failed: {stderr}");
    let reimported = mcp.call_ok(
        "set_cel_timesheet",
        json!({ "project_path": project_path, "xdts_text": xdts_text }),
    );
    assert_eq!(reimported["changed"], true);
    let rt_spec: CelTimesheetSpec =
        serde_json::from_value(reimported["cel_timesheet"].clone()).unwrap();
    assert_eq!(
        rt_spec, spec,
        "XDTS roundtrip must preserve exact CelTimesheetSpec"
    );

    // Plain external XDTS using "NULL" blank marker + explicit cell_assets (fps defaults to 24)
    let plain_xdts = serde_json::to_string(&json!({
        "version": 5,
        "timeTables": [{
            "duration": 6,
            "name": "EXT",
            "timeTableHeaders": [{ "fieldId": 0, "names": ["背景", "体"] }],
            "fields": [{
                "fieldId": 0,
                "tracks": [
                    { "trackNo": 0, "frames": [{ "frame": 0, "data": [{ "id": 0, "values": ["BG"] }] }] },
                    { "trackNo": 1, "frames": [
                        { "frame": 0, "data": [{ "id": 0, "values": ["1"] }] },
                        { "frame": 2, "data": [{ "id": 0, "values": ["NULL"] }] },
                        { "frame": 4, "data": [{ "id": 0, "values": ["2"] }] }
                    ]}
                ]
            }]
        }]
    })).unwrap();
    let null_res = mcp.call_ok(
        "set_cel_timesheet",
        json!({
            "project_path": project_path,
            "xdts_text": plain_xdts,
            "cell_assets": {
                "bg": { "BG": bg_png.to_string_lossy() },
                "body": { "1": cel_a.to_string_lossy(), "2": cel_b.to_string_lossy() }
            }
        }),
    );
    assert_eq!(null_res["cel_timesheet"]["fps"], 24);
    let null_spec: CelTimesheetSpec =
        serde_json::from_value(null_res["cel_timesheet"].clone()).unwrap();
    assert!(
        null_spec.layers[1].exposures[1].cell_key.is_none(),
        "\"NULL\" must import as blank cell_key: None"
    );
    let null_xdts = mcp.call_ok(
        "get_cel_timesheet",
        json!({ "project_path": project_path, "include_xdts": true }),
    );
    assert!(null_xdts["xdts_text"]
        .as_str()
        .unwrap()
        .contains("SYMBOL_NULL_CELL"));

    // Idempotency with can_redo: true
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let bytes_before_idem = fs::read(&project_path).unwrap();
    let idem = mcp.call_ok(
        "set_cel_timesheet",
        json!({ "project_path": project_path, "xdts_text": xdts_text }),
    );
    assert_eq!(idem["changed"], false);
    assert_eq!(idem["can_redo"], true);
    assert_eq!(fs::read(&project_path).unwrap(), bytes_before_idem);

    // Duplicate display-name layers round-trip cleanly without losing distinct metadata
    let dup_name_sheet = json!({
        "fps": 24,
        "total_frames": 6,
        "layers": [
            {
                "id": "fx_1",
                "name": "効果",
                "z_order": 0,
                "cells": { "1": cel_a.to_string_lossy() },
                "exposures": [{ "start_frame": 0, "duration_frames": 6, "cell_key": "1", "hold": true }]
            },
            {
                "id": "fx_2",
                "name": "効果",
                "z_order": 1,
                "cells": { "2": cel_b.to_string_lossy() },
                "exposures": [{ "start_frame": 0, "duration_frames": 6, "cell_key": "2", "hold": false }]
            }
        ]
    });
    mcp.call_ok(
        "set_cel_timesheet",
        json!({ "project_path": project_path, "timesheet": dup_name_sheet }),
    );
    let dup_xdts = mcp.call_ok(
        "get_cel_timesheet",
        json!({ "project_path": project_path, "include_xdts": true }),
    )["xdts_text"]
        .as_str()
        .unwrap()
        .to_string();
    mcp.call_ok(
        "set_cel_timesheet",
        json!({ "project_path": project_path, "clear": true }),
    );
    let dup_rt = mcp.call_ok(
        "set_cel_timesheet",
        json!({ "project_path": project_path, "xdts_text": dup_xdts }),
    );
    let dup_layers = dup_rt["cel_timesheet"]["layers"].as_array().unwrap();
    assert_eq!(dup_layers[0]["id"], "fx_1");
    assert_eq!(dup_layers[1]["id"], "fx_2");
    assert_eq!(dup_layers[1]["z_order"], 1);
    assert_eq!(
        dup_layers[1]["cells"]["2"],
        cel_b.to_string_lossy().as_ref()
    );
    assert_eq!(dup_layers[1]["exposures"][0]["hold"], false);

    // Fresh ShitateyaApp reload check
    let reloaded_cel_app = ShitateyaApp::with_in_memory_presets();
    let reloaded_cel_mcp = McpClient::new(&reloaded_cel_app);
    let reloaded_cel =
        reloaded_cel_mcp.call_ok("get_cel_timesheet", json!({ "project_path": project_path }));
    assert_eq!(reloaded_cel["layer_count"], 2);
    assert_eq!(reloaded_cel["cel_timesheet"]["layers"][1]["id"], "fx_2");

    // Validation errors
    let bad_dup_frame_xdts = serde_json::to_string(&json!({
        "version": 5,
        "timeTables": [{
            "duration": 6,
            "name": "DUP",
            "timeTableHeaders": [{ "fieldId": 0, "names": ["背景"] }],
            "fields": [{ "fieldId": 0, "tracks": [{ "trackNo": 0, "frames": [
                { "frame": 0, "data": [{ "id": 0, "values": ["BG"] }] },
                { "frame": 0, "data": [{ "id": 0, "values": ["BG"] }] }
            ]}]}]
        }]
    }))
    .unwrap();
    let bytes_before_bad = fs::read(&project_path).unwrap();
    let bad_cases = [
        (
            "empty layers",
            json!({ "project_path": project_path, "timesheet": { "fps": 24, "total_frames": 10, "layers": [] } }),
        ),
        (
            "empty cell_key",
            json!({ "project_path": project_path, "timesheet": { "fps": 24, "total_frames": 10, "layers": [{ "id": "l1", "name": "L", "z_order": 0, "cells": { " ": bg_png.to_string_lossy() }, "exposures": [] }] } }),
        ),
        (
            "empty asset_path",
            json!({ "project_path": project_path, "timesheet": { "fps": 24, "total_frames": 10, "layers": [{ "id": "l1", "name": "L", "z_order": 0, "cells": { "A": "  " }, "exposures": [] }] } }),
        ),
        (
            "overlap",
            json!({ "project_path": project_path, "timesheet": { "fps": 24, "total_frames": 10, "layers": [{ "id": "l1", "name": "L", "z_order": 0, "cells": { "A": bg_png.to_string_lossy() }, "exposures": [{ "start_frame": 0, "duration_frames": 5, "cell_key": "A" }, { "start_frame": 3, "duration_frames": 4, "cell_key": "A" }] }] } }),
        ),
        (
            "bad xdts",
            json!({ "project_path": project_path, "xdts_text": "{not json" }),
        ),
        (
            "dup xdts frame",
            json!({ "project_path": project_path, "xdts_text": bad_dup_frame_xdts }),
        ),
        (
            "conflict args",
            json!({ "project_path": project_path, "clear": true, "xdts_text": "{}" }),
        ),
    ];
    for (label, payload) in bad_cases {
        let err = mcp.call_err("set_cel_timesheet", payload);
        assert_japanese_error_no_english_leak(&err, label);
        assert_eq!(
            fs::read(&project_path).unwrap(),
            bytes_before_bad,
            "[{label}] mutated .sht"
        );
    }
    let bad_eval = mcp.call_err(
        "get_cel_timesheet",
        json!({ "project_path": project_path, "evaluate_frame": 999 }),
    );
    assert_japanese_error_no_english_leak(&bad_eval, "evaluate_frame oob");
}

#[test]
fn scenario_3_subtitle_karaoke_sweep_word_default_hex_norm_and_validation() {
    let dir = ScratchDir::new("karaoke");
    let bg_png = dir.path("bg.png");
    write_solid_png(&bg_png, 320, 180, [20, 24, 32, 255]);
    let project_path = dir.path_str("karaoke.sht");

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    mcp.call_ok(
        "create_project",
        json!({ "project_path": project_path, "name": "KaraokeTest", "width": 320, "height": 180, "fps": 30 }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "id": "clip_bg",
            "name": "BG",
            "source_path": bg_png.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 4000,
        }),
    );
    mcp.call_ok(
        "upsert_subtitle_cue",
        json!({
            "project_path": project_path,
            "track_id": "sub_1",
            "id": "cue_1",
            "start_ms": 0,
            "end_ms": 2000,
            "text": "こんにちは|世界|テスト",
            "style": { "font_size": 36, "color_hex": "#ffffff", "outline_width": 2.0 }
        }),
    );
    mcp.call_ok(
        "upsert_subtitle_cue",
        json!({
            "project_path": project_path,
            "track_id": "sub_1",
            "id": "cue_2",
            "start_ms": 2000,
            "end_ms": 4000,
            "text": "二番目の字幕",
            "style": { "font_size": 36, "color_hex": "#ffffff", "outline_width": 2.0 }
        }),
    );

    let baseline_sub = render_png(&mcp, &project_path, 400, &dir.path("sub_base.png"));

    // 3a. Sweep mode pixel diff + temporal progression
    mcp.call_ok(
        "set_subtitle_karaoke",
        json!({
            "project_path": project_path,
            "scope": "cue",
            "cue_id": "cue_1",
            "karaoke": {
                "karaoke_mode": "sweep",
                "active_highlight_color": "#FFEA00",
                "unreached_opacity": 0.5
            }
        }),
    );
    let sweep_early = render_png(&mcp, &project_path, 400, &dir.path("sweep_early.png"));
    let sweep_late = render_png(&mcp, &project_path, 1600, &dir.path("sweep_late.png"));
    assert!(
        count_diff_pixels(&baseline_sub, &sweep_early, 10) > 20,
        "sweep must alter subtitle pixels"
    );
    assert!(
        count_diff_pixels(&sweep_early, &sweep_late, 10) > 10,
        "sweep must progress over time"
    );

    // Case-normalized hex idempotency (#ffea00 vs #FFEA00) while can_redo: true
    mcp.call_ok(
        "add_timeline_marker",
        json!({ "project_path": project_path, "id": "marker_tmp_karaoke", "time_ms": 200, "label": "tmp" }),
    );
    let undone_marker = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(undone_marker["can_redo"], true);
    let bytes_before = fs::read(&project_path).unwrap();
    let idem = mcp.call_ok(
        "set_subtitle_karaoke",
        json!({
            "project_path": project_path,
            "scope": "cue",
            "cue_id": "cue_1",
            "karaoke": {
                "karaoke_mode": "sweep",
                "active_highlight_color": "#ffea00",
                "unreached_opacity": 0.5
            }
        }),
    );
    assert_eq!(idem["changed"], false);
    assert_eq!(idem["can_redo"], true);
    assert_eq!(fs::read(&project_path).unwrap(), bytes_before);

    // 3b. Word mode pixel diff (pill, passed, scale)
    mcp.call_ok(
        "set_subtitle_karaoke",
        json!({
            "project_path": project_path,
            "scope": "cue",
            "cue_id": "cue_1",
            "karaoke": {
                "karaoke_mode": "word",
                "active_pill_color": "#2563eb",
                "active_pill_opacity": 0.9,
                "passed_color": "#00ff88",
                "active_scale": 1.2
            }
        }),
    );
    let word_scaled = render_png(&mcp, &project_path, 900, &dir.path("word_scaled.png"));
    assert!(
        count_diff_pixels(&baseline_sub, &word_scaled, 10) > 40,
        "word mode pill/scale must alter pixels"
    );
    // Partial update active_scale -> 1.0 alters pixels while keeping pill color
    let partial = mcp.call_ok(
        "set_subtitle_karaoke",
        json!({
            "project_path": project_path,
            "scope": "cue",
            "cue_id": "cue_1",
            "karaoke": { "active_scale": 1.0 }
        }),
    );
    assert_eq!(partial["karaoke"]["active_pill_color"], "#2563eb");
    let word_unscaled = render_png(&mcp, &project_path, 900, &dir.path("word_unscaled.png"));
    assert!(count_diff_pixels(&word_scaled, &word_unscaled, 10) > 5);

    // 3c. Clear cue while default is unset -> returns to baseline
    mcp.call_ok(
        "set_subtitle_karaoke",
        json!({ "project_path": project_path, "scope": "cue", "cue_id": "cue_1", "clear": true }),
    );
    let back_to_base = render_png(&mcp, &project_path, 400, &dir.path("back_to_base.png"));
    assert!(mean_abs_rgb_diff(&baseline_sub, &back_to_base) < 0.5);

    // 3d. Project-wide default via CLI
    let (code, _, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_subtitle_karaoke",
        &json!({
            "scope": "default",
            "apply_to_existing_cues": false,
            "karaoke": { "karaoke_mode": "char", "active_highlight_color": "#00e5ff" }
        })
        .to_string(),
    ]);
    assert_eq!(code, 0, "CLI default karaoke failed: {stderr}");
    let default_rendered = render_png(&mcp, &project_path, 400, &dir.path("default_char.png"));
    assert!(count_diff_pixels(&baseline_sub, &default_rendered, 10) > 10);

    // apply_to_existing_cues: true writes onto all cues & survives fresh reload
    mcp.call_ok(
        "set_subtitle_karaoke",
        json!({
            "project_path": project_path,
            "scope": "default",
            "apply_to_existing_cues": true,
            "karaoke": { "karaoke_mode": "word", "active_highlight_color": "#00FF88" }
        }),
    );
    let reloaded_k_app = ShitateyaApp::with_in_memory_presets();
    let reloaded_k_mcp = McpClient::new(&reloaded_k_app);
    let reloaded_k =
        reloaded_k_mcp.call_ok("inspect_project", json!({ "project_path": project_path }));
    let cues = reloaded_k["timeline"]["tracks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == "sub_1")
        .unwrap()["subtitle_cues"]
        .as_array()
        .unwrap();
    assert_eq!(cues[0]["karaoke"]["active_highlight_color"], "#00ff88");
    assert_eq!(cues[1]["karaoke"]["active_highlight_color"], "#00ff88");

    // Strict validation errors (exact renderer bounds)
    let saved_bytes = fs::read(&project_path).unwrap();
    let bad_cases = [
        (
            "missing cue_id",
            json!({ "project_path": project_path, "scope": "cue", "clear": true }),
        ),
        (
            "default with cue_id",
            json!({ "project_path": project_path, "scope": "default", "cue_id": "cue_1", "clear": true }),
        ),
        (
            "cue with apply_existing",
            json!({ "project_path": project_path, "scope": "cue", "cue_id": "cue_1", "apply_to_existing_cues": true, "clear": true }),
        ),
        (
            "bad hex",
            json!({ "project_path": project_path, "scope": "default", "karaoke": { "active_highlight_color": "#FFF" } }),
        ),
        (
            "unreached too low",
            json!({ "project_path": project_path, "scope": "default", "karaoke": { "unreached_opacity": 0.0 } }),
        ),
        (
            "scale too high",
            json!({ "project_path": project_path, "scope": "default", "karaoke": { "active_scale": 1.5 } }),
        ),
        (
            "letter spacing high",
            json!({ "project_path": project_path, "scope": "default", "karaoke": { "letter_spacing_em": 0.5 } }),
        ),
        (
            "radius high",
            json!({ "project_path": project_path, "scope": "default", "karaoke": { "box_border_radius_px": 25 } }),
        ),
        (
            "weight low",
            json!({ "project_path": project_path, "scope": "default", "karaoke": { "font_weight": 50 } }),
        ),
        (
            "bad token weight",
            json!({ "project_path": project_path, "scope": "default", "karaoke": { "custom_token_weights": [0.0] } }),
        ),
        (
            "unknown key",
            json!({ "project_path": project_path, "scope": "default", "karaoke": { "bogus": true } }),
        ),
    ];
    for (label, payload) in bad_cases {
        let err = mcp.call_err("set_subtitle_karaoke", payload);
        assert_japanese_error_no_english_leak(&err, label);
        assert_eq!(
            fs::read(&project_path).unwrap(),
            saved_bytes,
            "[{label}] mutated .sht"
        );
    }
}

#[test]
fn scenario_4_aspect_reframe_dry_run_blur_fill_reapply_idempotency_and_compound_guard() {
    let dir = ScratchDir::new("reframe");
    let scene_png = dir.path("scene_wide.png");
    write_multicolor_scene_png(&scene_png, 320, 180);
    let project_path = dir.path_str("reframe.sht");

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    mcp.call_ok(
        "create_project",
        json!({ "project_path": project_path, "name": "ReframeTest", "width": 1920, "height": 1080, "fps": 30 }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "id": "clip_main",
            "name": "Wide",
            "source_path": scene_png.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 3000,
        }),
    );
    mcp.call_ok(
        "set_clip_speed_ramp",
        json!({
            "project_path": project_path,
            "clip_id": "clip_main",
            "segments": [
                { "start_ms": 0, "end_ms": 1500, "speed": 1.0 },
                { "start_ms": 1500, "end_ms": 3000, "speed": 1.5 }
            ]
        }),
    );
    mcp.call_ok(
        "upsert_subtitle_cue",
        json!({
            "project_path": project_path,
            "track_id": "sub_1",
            "id": "cue_long",
            "start_ms": 0,
            "end_ms": 3000,
            "text": "横長マスタから縦長ショート動画へ自動リフレーム書き出しするテスト字幕",
            "style": { "font_size": 56 }
        }),
    );

    // 4a-0. Same-aspect 16:9 blur_fill (no backdrop needed) must be idempotent & keep can_redo: true
    mcp.call_ok(
        "apply_aspect_reframe",
        json!({
            "project_path": project_path,
            "preset": "16:9",
            "reframe_mode": "blur_fill",
            "subtitle_safe_reflow": false,
            "dry_run": false
        }),
    );
    mcp.call_ok(
        "add_timeline_marker",
        json!({ "project_path": project_path, "id": "marker_same_ar", "time_ms": 100, "label": "tmp" }),
    );
    let undone_same_ar = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(undone_same_ar["can_redo"], true);
    let same_ar_bytes = fs::read(&project_path).unwrap();
    let same_ar_idem = mcp.call_ok(
        "apply_aspect_reframe",
        json!({
            "project_path": project_path,
            "preset": "16:9",
            "reframe_mode": "blur_fill",
            "subtitle_safe_reflow": false,
            "dry_run": false
        }),
    );
    assert_eq!(same_ar_idem["changed"], false);
    assert_eq!(same_ar_idem["can_redo"], true);
    assert_eq!(fs::read(&project_path).unwrap(), same_ar_bytes);

    // 4a. dry_run: true leaves .sht untouched
    let before_dry_bytes = fs::read(&project_path).unwrap();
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
    assert_eq!(dry["dry_run"], true);
    assert_eq!(dry["target_width"], 1080);
    assert_eq!(dry["target_height"], 1920);
    assert_eq!(dry["blur_fill_backdrop_added"], true);
    assert_eq!(fs::read(&project_path).unwrap(), before_dry_bytes);

    // 4b. Apply 9:16 blur_fill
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
    let has_blur_bg = applied["timeline"]["tracks"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["id"] == BLUR_FILL_TRACK_ID);
    assert!(has_blur_bg, "blur_fill must insert __reframe_blur_bg track");

    // Check rendered vertical PNG has non-black blur fill at top border
    let vertical_img = render_png(&mcp, &project_path, 500, &dir.path("v916.png"));
    assert!(vertical_img.height() > vertical_img.width());
    let top_px = vertical_img.get_pixel(vertical_img.width() / 2, 10).0;
    assert!(
        top_px[0] > 5 || top_px[1] > 5 || top_px[2] > 5,
        "blur_fill top area must not be crushed to pure black, got {top_px:?}"
    );

    // 4c. Idempotent re-apply keeps __reframe_blur_bg and can_redo: true
    mcp.call_ok(
        "add_timeline_marker",
        json!({ "project_path": project_path, "id": "marker_tmp_karaoke", "time_ms": 200, "label": "tmp" }),
    );
    let undone_marker = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(undone_marker["can_redo"], true);
    let bytes_before_idem = fs::read(&project_path).unwrap();
    let idem = mcp.call_ok(
        "apply_aspect_reframe",
        json!({
            "project_path": project_path,
            "preset": "9:16",
            "reframe_mode": "blur_fill",
            "subtitle_safe_reflow": true
        }),
    );
    assert_eq!(idem["changed"], false);
    assert_eq!(idem["can_redo"], true);
    assert_eq!(fs::read(&project_path).unwrap(), bytes_before_idem);

    // 4d. Switch to 1:1 cover_crop & custom odd 1081x1351 -> 1082x1352 contain_letterbox (no orphan blur tracks/ramps)
    let sq = mcp.call_ok(
        "apply_aspect_reframe",
        json!({
            "project_path": project_path,
            "preset": "1:1",
            "width": 1080,
            "height": 1080,
            "reframe_mode": "cover_crop"
        }),
    );
    assert_eq!(sq["timeline"]["width"], 1080);
    assert_eq!(sq["timeline"]["height"], 1080);
    assert!(
        !sq["timeline"]["tracks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["id"] == BLUR_FILL_TRACK_ID),
        "switching to cover_crop must strip __reframe_blur_bg"
    );
    assert!(
        !sq["timeline"]["speed_ramps"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| {
                r["clip_id"]
                    .as_str()
                    .unwrap_or("")
                    .starts_with(BLUR_FILL_TRACK_ID)
            }),
        "switching to cover_crop must strip mirrored blur speed_ramps"
    );

    let custom = mcp.call_ok(
        "apply_aspect_reframe",
        json!({
            "project_path": project_path,
            "preset": "custom",
            "width": 1081,
            "height": 1351,
            "reframe_mode": "contain_letterbox"
        }),
    );
    assert_eq!(custom["timeline"]["width"], 1082);
    assert_eq!(custom["timeline"]["height"], 1352);
    assert_eq!(custom["normalized_dimensions_adjusted"], true);

    // Undo back to original 1920x1080
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let back = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(back["timeline"]["width"], 1920);
    assert_eq!(back["timeline"]["height"], 1080);

    // Validation errors
    let bad_bytes = fs::read(&project_path).unwrap();
    let bad_cases = [
        (
            "bad preset",
            json!({ "project_path": project_path, "preset": "21:9" }),
        ),
        (
            "conflicting dims",
            json!({ "project_path": project_path, "preset": "9:16", "width": 1200 }),
        ),
        (
            "custom missing dims",
            json!({ "project_path": project_path, "preset": "custom" }),
        ),
        (
            "dims out of range",
            json!({ "project_path": project_path, "preset": "custom", "width": 10, "height": 100 }),
        ),
        (
            "bad mode",
            json!({ "project_path": project_path, "preset": "1:1", "reframe_mode": "stretch" }),
        ),
    ];
    for (label, payload) in bad_cases {
        let err = mcp.call_err("apply_aspect_reframe", payload);
        assert_japanese_error_no_english_leak(&err, label);
        assert_eq!(
            fs::read(&project_path).unwrap(),
            bad_bytes,
            "[{label}] mutated .sht"
        );
    }

    // Compound clip protection: dry_run: false rejected, dry_run: true allowed
    mcp.call_ok(
        "create_compound_clip",
        json!({
            "project_path": project_path,
            "name": "Cmp",
            "selections": [{ "track_id": "v1", "clip_id": "clip_main" }]
        }),
    );
    let cmp_bytes = fs::read(&project_path).unwrap();
    let cmp_err = mcp.call_err(
        "apply_aspect_reframe",
        json!({ "project_path": project_path, "preset": "9:16", "dry_run": false }),
    );
    assert_japanese_error_no_english_leak(&cmp_err, "compound clip guard");
    assert_eq!(fs::read(&project_path).unwrap(), cmp_bytes);
    let cmp_dry = mcp.call_ok(
        "apply_aspect_reframe",
        json!({ "project_path": project_path, "preset": "9:16", "dry_run": true }),
    );
    assert_eq!(cmp_dry["dry_run"], true);
}
