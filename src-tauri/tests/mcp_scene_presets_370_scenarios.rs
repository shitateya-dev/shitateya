//! 利用者シナリオ: AI エージェント（MCP）から汎用 N スロット・シーン構成プリセットの
//! 5 ツール（一覧・独自作成・既存タイムライン逆変換保存・別素材差し替え一発適用・
//! 字幕トラック既定プリセット適用）をエンドツーエンドで実行する（Issue #370）。

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{Rgba, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_lib::headless::McpSession;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_mcp_scene370_{label}_{}_{seq}",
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
            "MCP tool '{name}' expected error for args {args}, got: {resp}"
        );
        resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    }
}

fn write_color_png(path: &Path, width: u32, height: u32, rgb: [u8; 3]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create parent dir");
    }
    let img = RgbaImage::from_pixel(width, height, Rgba([rgb[0], rgb[1], rgb[2], 255]));
    img.save(path).expect("save png");
}

#[test]
fn scenario_mcp_five_scene_preset_tools_end_to_end() {
    let scratch = ScratchDir::new("session_e2e");
    let presets_dir = scratch.path("presets_root");
    let app = ShitateyaApp::with_preset_dir(&presets_dir);
    let mcp = McpClient::new(&app);

    // 1. Verify tools/list exposes exact 138 synced MCP tools (including #510 bible sync, #481 idempotent tx, #621 R5 compositing, #633 R2 mograph/image sequence, #647 studio parity, #658 keyer/tracking & #706 color/cel/karaoke/reframe) including the 5 new Issue #370 tools
    let listed = mcp.raw("tools/list", json!({}));
    let tools = listed["result"]["tools"].as_array().expect("tools array");
    assert_eq!(
        tools.len(),
        138,
        "expected exact 138 synced MCP tools (including #510 bible sync, #481 idempotent tx, #621 R5 compositing, #633 R2 mograph/image sequence, #647 studio parity, #658 keyer/tracking & #706 color/cel/karaoke/reframe)"
    );
    for expected in [
        "list_scene_composition_presets",
        "save_scene_composition_preset",
        "capture_timeline_range_as_scene_preset",
        "apply_scene_composition_preset",
        "apply_subtitle_default_preset",
    ] {
        assert!(
            tools.iter().any(|t| t["name"] == expected),
            "tools/list missing '{expected}'"
        );
    }

    // 2. list_scene_composition_presets returns the 4 built-in sample scene presets
    let initial = mcp.call_ok(
        "list_scene_composition_presets",
        json!({ "builtin_only": true }),
    );
    assert_eq!(initial["preset_count"], 4);

    // 3. save_scene_composition_preset authors a custom 3-slot + FilmStripFrame preset via JSON
    let saved = mcp.call_ok(
        "save_scene_composition_preset",
        json!({
            "id": "mcp_custom_triptych_film",
            "name": "MCP 独自3連フィルム枠",
            "description": "AIがJSONから自由に組み立てた3スロット＋上下フィルム枠構成",
            "tags": ["mcp", "triptych", "film"],
            "default_duration_ms": 3000,
            "slots": [
                {
                    "slot_key": "left_panel",
                    "label": "左パネル",
                    "accepted_kinds": ["image", "video"],
                    "z_order": 0,
                    "start_offset_ms": 0,
                    "fit_mode": "cover",
                    "pos_x": -0.32,
                    "pos_y": 0.0,
                    "scale": 0.34,
                    "rotation": 0.0,
                    "opacity": 1.0
                },
                {
                    "slot_key": "center_panel",
                    "label": "中央パネル",
                    "accepted_kinds": ["image", "video"],
                    "z_order": 1,
                    "start_offset_ms": 200,
                    "fit_mode": "cover",
                    "pos_x": 0.0,
                    "pos_y": 0.0,
                    "scale": 0.34,
                    "rotation": 0.0,
                    "opacity": 1.0
                },
                {
                    "slot_key": "right_panel",
                    "label": "右パネル",
                    "accepted_kinds": ["image", "video"],
                    "z_order": 2,
                    "start_offset_ms": 400,
                    "fit_mode": "cover",
                    "pos_x": 0.32,
                    "pos_y": 0.0,
                    "scale": 0.34,
                    "rotation": 0.0,
                    "opacity": 1.0
                }
            ],
            "overlays": [
                {
                    "kind": "film_strip_frame",
                    "edge": "top_bottom",
                    "bar_ratio": 0.11,
                    "frame_color_hex": "#101014",
                    "hole_color_hex": "#f5f2eb",
                    "hole_count": 8,
                    "border_px": 2
                }
            ],
            "scene_color_grade": {
                "contrast": 0.2
            }
        }),
    );
    assert_eq!(saved["preset_id"], "mcp_custom_triptych_film");
    assert!(presets_dir
        .join("scenes")
        .join("mcp_custom_triptych_film.json")
        .is_file());

    // 4. Create Project A, import 3 images, and instantiate our custom scene preset
    let img_a = scratch.path("img_a.png");
    let img_b = scratch.path("img_b.png");
    let img_c = scratch.path("img_c.png");
    write_color_png(&img_a, 320, 180, [220, 60, 60]);
    write_color_png(&img_b, 320, 180, [60, 200, 90]);
    write_color_png(&img_c, 320, 180, [60, 120, 230]);

    let proj_a_path = scratch.path_str("proj_a/scene_a.sht");
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": proj_a_path,
            "name": "MCP Scene A",
            "width": 320,
            "height": 180,
            "fps": 30
        }),
    );
    let added = mcp.call_ok(
        "add_media_assets",
        json!({
            "project_path": proj_a_path,
            "paths": [
                img_a.to_string_lossy(),
                img_b.to_string_lossy(),
                img_c.to_string_lossy()
            ]
        }),
    );
    let asset_ids: Vec<String> = added["added_assets"]
        .as_array()
        .expect("added_assets")
        .iter()
        .map(|a| a["id"].as_str().expect("asset id").to_string())
        .collect();
    assert_eq!(asset_ids.len(), 3);

    let applied = mcp.call_ok(
        "apply_scene_composition_preset",
        json!({
            "project_path": proj_a_path,
            "preset_id": "mcp_custom_triptych_film",
            "media_asset_ids": asset_ids,
            "insert_at_ms": 0,
            "duration_ms": 2000
        }),
    );
    // 3 slot clips + 1 procedural overlay clip
    assert_eq!(applied["created_clip_ids"].as_array().unwrap().len(), 4);
    let overlay_path = applied["overlay_asset_path"]
        .as_str()
        .expect("overlay path");
    assert!(Path::new(overlay_path).is_file());
    assert!(applied["adjustment_clip_id"].is_string());

    // 5. apply_subtitle_default_preset sets default style and propagates to new cues automatically!
    let sub_applied = mcp.call_ok(
        "apply_subtitle_default_preset",
        json!({
            "project_path": proj_a_path,
            "preset_id": "builtin_subtitle_emphasis_box",
            "track_id": "sub_1",
            "apply_to_existing_cues": true
        }),
    );
    assert_eq!(sub_applied["track_id"], "sub_1");
    assert_eq!(sub_applied["style"]["color_hex"], "#ffd447");

    // New cue added without explicit style inherits the track default subtitle preset!
    let cue_res = mcp.call_ok(
        "upsert_subtitle_cue",
        json!({
            "project_path": proj_a_path,
            "track_id": "sub_1",
            "id": "cue_auto_default",
            "start_ms": 200,
            "end_ms": 1500,
            "text": "既定スタイル継承テスト"
        }),
    );
    let sub_track = cue_res["timeline"]["tracks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == "sub_1")
        .expect("sub_1");
    assert_eq!(
        sub_track["subtitle_cues"][0]["style"]["color_hex"],
        "#ffd447"
    );

    // 6. capture_timeline_range_as_scene_preset reverse-captures the built timeline range!
    let captured = mcp.call_ok(
        "capture_timeline_range_as_scene_preset",
        json!({
            "project_path": proj_a_path,
            "start_ms": 0,
            "end_ms": 2000,
            "id": "mcp_captured_from_timeline",
            "name": "タイムライン逆変換シーン",
            "description": "MCP経由でタイムラインから逆変換保存",
            "tags": ["captured", "mcp"]
        }),
    );
    assert_eq!(captured["preset_id"], "mcp_captured_from_timeline");
    assert!(captured["slot_count"].as_u64().unwrap() >= 3);
    assert_eq!(
        captured["preset"]["subtitle_default"]["color_hex"],
        "#ffd447"
    );

    // 7. Validation errors return clean MCP tool errors
    let empty_err = mcp.call_err(
        "apply_scene_composition_preset",
        json!({
            "project_path": proj_a_path,
            "preset_id": "builtin_scene_staggered_3row_gallery",
            "media_asset_ids": []
        }),
    );
    assert!(empty_err.contains("media_asset_id"));

    let missing_err = mcp.call_err(
        "apply_scene_composition_preset",
        json!({
            "project_path": proj_a_path,
            "preset_id": "nonexistent_scene_preset_xyz",
            "media_asset_ids": asset_ids
        }),
    );
    assert!(missing_err.contains("nonexistent_scene_preset_xyz"));
}

#[test]
fn scenario_shitateya_mcp_stdio_binary_persists_scene_presets_in_shitateya_presets_dir() {
    let bin = env!("CARGO_BIN_EXE_shitateya");
    let scratch = ScratchDir::new("stdio_scene370");
    let presets_dir = scratch.path("isolated_presets");

    let mut child = Command::new(bin)
        .arg("mcp")
        .env("SHITATEYA_PRESETS_DIR", &presets_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn shitateya mcp");

    let mut stdin = child.stdin.take().expect("stdin");
    let stdout = child.stdout.take().expect("stdout");
    let mut reader = BufReader::new(stdout);

    let mut send = |req: Value| -> Value {
        writeln!(stdin, "{req}").expect("write jsonrpc line");
        stdin.flush().expect("flush stdin");
        let mut line = String::new();
        reader.read_line(&mut line).expect("read jsonrpc response");
        serde_json::from_str(&line).expect("parse jsonrpc response")
    };

    let init = send(json!({"jsonrpc": "2.0", "id": 1, "method": "initialize"}));
    assert_eq!(init["result"]["serverInfo"]["name"], "shitateya");

    let list_resp = send(json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/call",
        "params": {
            "name": "list_scene_composition_presets",
            "arguments": {}
        }
    }));
    assert_eq!(list_resp["result"]["isError"], false);
    assert_eq!(list_resp["result"]["structuredContent"]["preset_count"], 4);

    let save_resp = send(json!({
        "jsonrpc": "2.0",
        "id": 3,
        "method": "tools/call",
        "params": {
            "name": "save_scene_composition_preset",
            "arguments": {
                "id": "stdio_scene_custom",
                "name": "Stdio Scene",
                "default_duration_ms": 2500,
                "slots": [
                    {
                        "slot_key": "hero",
                        "label": "Hero",
                        "accepted_kinds": ["any"],
                        "z_order": 0,
                        "start_offset_ms": 0,
                        "pos_x": 0.0,
                        "pos_y": 0.0,
                        "scale": 1.0,
                        "rotation": 0.0,
                        "opacity": 1.0
                    }
                ]
            }
        }
    }));
    assert_eq!(save_resp["result"]["isError"], false);
    assert!(presets_dir
        .join("scenes")
        .join("stdio_scene_custom.json")
        .is_file());

    drop(stdin);
    let status = child.wait().expect("wait shitateya mcp");
    assert!(status.success(), "shitateya mcp exited with {status}");
}
