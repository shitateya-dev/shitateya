//! 利用者シナリオ: CLI / MCP 経由でのタイムライン重ね合成モード・CubicBezier 加減速・
//! キーフレームその場編集（Issue #310 / #93 露出）
//!
//! 1. `tools/list` に全 86 ツールが登録され、`set_clip_blend_mode` / `update_clip_keyframe` と
//!    `upsert_clip_keyframe`（`cubic_bezier` + `bezier`）が厳格スキーマ付きで公開されていること。
//! 2. `set_clip_blend_mode` で `screen` / `add` / `multiply` / `overlay` / `darken` / `lighten` / `normal`
//!    を設定・保存・再読込でき、プレビュー描画へ実画素として反映されること。
//!    また誤記（`"scren"`）で `"did you mean: screen?"` ヒントが返り、非映像トラックや不一致 `track_id` は拒否されること。
//! 3. `upsert_clip_keyframe` で `easing: "cubic_bezier", bezier: [0.16, 1.0, 0.3, 1.0]` と
//!    構造化オブジェクト形式の双方が保存・再読込でき、範囲外の制御点や誤記イージングは明確に拒否されること。
//! 4. `update_clip_keyframe` で `(property, old_offset_ms)` 指定および `keyframe_id` 指定の双方から
//!    既存キーフレームを重複作成せずその場編集でき、`batch_edit`（`dry_run` 含む）でも一貫動作すること。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_lib::headless::McpSession;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_issue310_{label}_{}_{seq}",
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
        self.path(name).to_string_lossy().to_string()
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

fn write_solid_png(path: &Path, width: u32, height: u32, color: Rgba<u8>) {
    let img = RgbaImage::from_pixel(width, height, color);
    img.save_with_format(path, ImageFormat::Png)
        .expect("save png");
}

fn write_center_flare_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 255]));
    for y in (height / 4)..((height * 3) / 4) {
        for x in (width / 4)..((width * 3) / 4) {
            img.put_pixel(x, y, Rgba([220, 180, 90, 255]));
        }
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("save flare png");
}

#[test]
fn scenario_issue_310_mcp_blend_mode_cubic_bezier_and_inplace_keyframe_edit_round_trip() {
    let dir = ScratchDir::new("round_trip");
    let bg_png = dir.path("bg.png");
    let flare_png = dir.path("flare.png");
    write_solid_png(&bg_png, 320, 180, Rgba([40, 100, 180, 255]));
    write_center_flare_png(&flare_png, 320, 180);

    let project_path = dir.path_str("mcp_310.sht");
    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);

    // 1. Verify full-exposure tools/list exposes 150 tools (147 catalog + 3 discovery meta-tools)
    let full_session = shitateya_lib::headless::McpSession::with_exposure(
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
        "expected 150 MCP tools (147 catalog + 3 meta) in full mode"
    );
    let blend_tool = tools
        .iter()
        .find(|t| t["name"] == "set_clip_blend_mode")
        .expect("set_clip_blend_mode must exist in tools/list");
    assert_eq!(
        blend_tool["inputSchema"]["properties"]["blend_mode"]["enum"],
        json!(["normal", "screen", "add", "multiply", "overlay", "darken", "lighten"])
    );
    let update_kf_tool = tools
        .iter()
        .find(|t| t["name"] == "update_clip_keyframe")
        .expect("update_clip_keyframe must exist in tools/list");
    assert!(update_kf_tool["inputSchema"]["properties"]["old_offset_ms"].is_object());
    assert!(update_kf_tool["inputSchema"]["properties"]["new_offset_ms"].is_object());
    assert!(update_kf_tool["inputSchema"]["properties"]["bezier"].is_object());
    let upsert_kf_tool = tools
        .iter()
        .find(|t| t["name"] == "upsert_clip_keyframe")
        .expect("upsert_clip_keyframe must exist in tools/list");
    assert!(
        upsert_kf_tool["inputSchema"]["properties"]["easing"]["enum"]
            .as_array()
            .expect("easing enum")
            .contains(&json!("cubic_bezier"))
    );
    assert!(upsert_kf_tool["inputSchema"]["properties"]["bezier"].is_object());

    // 2. Create project and place v1 background + v2 flare clip
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": "MCP 310 Test",
            "width": 320,
            "height": 180,
            "fps": 30
        }),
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
            "duration_ms": 2000
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v2",
            "id": "clip_flare",
            "name": "Flare",
            "source_path": flare_png.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 2000
        }),
    );

    // 3. Set clip blend mode to "screen" via MCP (with track_id) and verify preview pixels!
    let blend_res = mcp.call_ok(
        "set_clip_blend_mode",
        json!({
            "project_path": project_path,
            "track_id": "v2",
            "clip_id": "clip_flare",
            "blend_mode": "screen"
        }),
    );
    assert_eq!(
        blend_res["timeline"]["clip_blend_modes"]["clip_flare"],
        json!("screen")
    );

    let screen_png = dir.path("preview_screen.png");
    mcp.call_ok(
        "render_timeline_frame",
        json!({
            "project_path": project_path,
            "time_ms": 500,
            "output_path": screen_png.to_string_lossy()
        }),
    );
    let screen_img = image::open(&screen_png)
        .expect("open screen preview")
        .to_rgba8();
    // Corner pixel of flare is black (0,0,0), so Screen blend must let v1 BG (40,100,180) shine through!
    let corner = screen_img.get_pixel(8, 8);
    assert!(
        (i32::from(corner[0]) - 40).abs() <= 2
            && (i32::from(corner[1]) - 100).abs() <= 2
            && (i32::from(corner[2]) - 180).abs() <= 2,
        "Screen blend corner should reveal v1 BG [40,100,180], got {corner:?}"
    );
    // Center pixel has bright flare (220,180,90) screened over (40,100,180) -> much brighter than BG!
    let center = screen_img.get_pixel(160, 90);
    assert!(
        center[0] > 200 && center[1] > 200,
        "Screen blend center should glow brighter than BG, got {center:?}"
    );

    // 4. Upsert keyframes with cubic_bezier + bezier array AND structured object form
    mcp.call_ok(
        "upsert_clip_keyframe",
        json!({
            "project_path": project_path,
            "track_id": "v2",
            "clip_id": "clip_flare",
            "id": "kf_zoom_0",
            "property": "zoom",
            "time_ms": 0,
            "value": 0.8,
            "easing": "cubic_bezier",
            "bezier": [0.16, 1.0, 0.3, 1.0]
        }),
    );
    mcp.call_ok(
        "upsert_clip_keyframe",
        json!({
            "project_path": project_path,
            "track_id": "v2",
            "clip_id": "clip_flare",
            "id": "kf_zoom_1",
            "property": "zoom",
            "time_ms": 1500,
            "value": 1.6,
            "easing": {
                "cubic_bezier": { "x1": 0.25, "y1": 0.1, "x2": 0.25, "y2": 1.0 }
            }
        }),
    );

    // 5. Update keyframe IN PLACE using (property + old_offset_ms) -> new_offset_ms, value, easing + bezier
    let updated_by_offset = mcp.call_ok(
        "update_clip_keyframe",
        json!({
            "project_path": project_path,
            "track_id": "v2",
            "clip_id": "clip_flare",
            "property": "zoom",
            "old_offset_ms": 1500,
            "new_offset_ms": 1800,
            "value": 1.75,
            "easing": "cubic_bezier",
            "bezier": [0.22, 1.0, 0.36, 1.0]
        }),
    );
    let v2_clips = updated_by_offset["timeline"]["tracks"]
        .as_array()
        .expect("tracks")
        .iter()
        .find(|t| t["id"] == "v2")
        .expect("v2 track")["clips"]
        .as_array()
        .expect("v2 clips");
    let flare_kfs = v2_clips[0]["keyframes"].as_array().expect("keyframes");
    assert_eq!(
        flare_kfs.len(),
        2,
        "in-place update must never duplicate keyframes"
    );
    assert_eq!(flare_kfs[1]["id"], json!("kf_zoom_1"));
    assert_eq!(flare_kfs[1]["time_ms"], json!(1800));
    assert_eq!(flare_kfs[1]["value"], json!(1.75));
    assert_eq!(
        flare_kfs[1]["easing"],
        json!({ "cubic_bezier": { "x1": 0.22, "y1": 1.0, "x2": 0.36, "y2": 1.0 } })
    );

    // 6. Update keyframe IN PLACE by keyframe_id as well
    mcp.call_ok(
        "update_clip_keyframe",
        json!({
            "project_path": project_path,
            "track_id": "v2",
            "clip_id": "clip_flare",
            "keyframe_id": "kf_zoom_0",
            "value": 0.85,
            "easing": "ease_out"
        }),
    );

    // 7. Reload from disk into a brand-new ShitateyaApp to prove .sht persistence!
    let fresh_app = ShitateyaApp::with_in_memory_presets();
    let fresh_mcp = McpClient::new(&fresh_app);
    let reloaded = fresh_mcp.call_ok("inspect_project", json!({ "project_path": project_path }));
    assert_eq!(
        reloaded["timeline"]["clip_blend_modes"]["clip_flare"],
        json!("screen")
    );
    let reloaded_v2 = reloaded["timeline"]["tracks"]
        .as_array()
        .expect("tracks")
        .iter()
        .find(|t| t["id"] == "v2")
        .expect("v2")["clips"][0]["keyframes"]
        .as_array()
        .expect("kfs");
    assert_eq!(reloaded_v2.len(), 2);
    assert_eq!(reloaded_v2[0]["value"], json!(0.85));
    assert_eq!(reloaded_v2[0]["easing"], json!("ease_out"));
    assert_eq!(reloaded_v2[1]["time_ms"], json!(1800));
    assert_eq!(reloaded_v2[1]["value"], json!(1.75));
    assert_eq!(
        reloaded_v2[1]["easing"],
        json!({ "cubic_bezier": { "x1": 0.22, "y1": 1.0, "x2": 0.36, "y2": 1.0 } })
    );

    // 8. Verify batch_edit (dry_run + real) works cleanly with all 3 features!
    let batch_args = json!({
        "project_path": project_path,
        "dry_run": true,
        "steps": [
            {
                "label": "Switch blend mode to multiply",
                "tool": "set_clip_blend_mode",
                "arguments": { "clip_id": "clip_flare", "blend_mode": "multiply" }
            },
            {
                "label": "Update keyframe via CubicBezier in batch",
                "tool": "update_clip_keyframe",
                "arguments": {
                    "track_id": "v2",
                    "clip_id": "clip_flare",
                    "property": "zoom",
                    "old_offset_ms": 0,
                    "new_offset_ms": 100,
                    "easing": "cubic_bezier",
                    "bezier": [0.16, 1.0, 0.3, 1.0]
                }
            }
        ]
    });
    let dry = fresh_mcp.call_ok("batch_edit", batch_args.clone());
    assert_eq!(dry["dry_run"], json!(true));
    assert_eq!(dry["step_count"], json!(2));

    let mut exec_args = batch_args;
    exec_args["dry_run"] = json!(false);
    let exec = fresh_mcp.call_ok("batch_edit", exec_args);
    assert_eq!(exec["committed"], json!(true));

    let after_batch = fresh_mcp.call_ok("inspect_project", json!({ "project_path": project_path }));
    assert_eq!(
        after_batch["timeline"]["clip_blend_modes"]["clip_flare"],
        json!("multiply")
    );
}

#[test]
fn scenario_issue_310_strict_validation_and_did_you_mean_hints() {
    let dir = ScratchDir::new("validation");
    let png = dir.path("frame.png");
    write_solid_png(&png, 160, 90, Rgba([120, 120, 120, 255]));

    let project_path = dir.path_str("validate_310.sht");
    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);

    mcp.call_ok(
        "create_project",
        json!({ "project_path": project_path, "name": "Validation 310", "width": 160, "height": 90, "fps": 30 }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "id": "clip_1",
            "name": "Clip 1",
            "source_path": png.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 1000
        }),
    );

    // 1. Misspelled blend_mode returns "did you mean: screen?"
    let err_typo = mcp.call_err(
        "set_clip_blend_mode",
        json!({
            "project_path": project_path,
            "clip_id": "clip_1",
            "blend_mode": "scren"
        }),
    );
    assert!(
        err_typo.contains("did you mean") && err_typo.contains("screen"),
        "expected 'did you mean: screen?' hint, got: {err_typo}"
    );

    // 2. Wrong track_id for existing clip is rejected
    let err_track = mcp.call_err(
        "set_clip_blend_mode",
        json!({
            "project_path": project_path,
            "track_id": "v2",
            "clip_id": "clip_1",
            "blend_mode": "screen"
        }),
    );
    assert!(
        err_track.contains("v2"),
        "expected mismatched track error, got: {err_track}"
    );

    // 3. Unknown parameter name returns "did you mean: blend_mode?"
    let err_key = mcp.call_err(
        "set_clip_blend_mode",
        json!({
            "project_path": project_path,
            "clip_id": "clip_1",
            "blend_mod": "screen"
        }),
    );
    assert!(
        err_key.contains("did you mean") && err_key.contains("blend_mode"),
        "expected unknown key hint for blend_mode, got: {err_key}"
    );

    // 4. cubic_bezier without bezier array is rejected
    let err_missing_bezier = mcp.call_err(
        "upsert_clip_keyframe",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "clip_id": "clip_1",
            "id": "kf_bad",
            "property": "zoom",
            "time_ms": 0,
            "value": 1.0,
            "easing": "cubic_bezier"
        }),
    );
    assert!(
        err_missing_bezier.contains("bezier"),
        "expected missing bezier error, got: {err_missing_bezier}"
    );

    // 5. Out-of-range bezier x1 > 1.0 is rejected
    let err_range = mcp.call_err(
        "upsert_clip_keyframe",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "clip_id": "clip_1",
            "id": "kf_bad_range",
            "property": "zoom",
            "time_ms": 0,
            "value": 1.0,
            "easing": "cubic_bezier",
            "bezier": [1.5, 0.0, 0.5, 1.0]
        }),
    );
    assert!(
        err_range.contains("x1") || err_range.contains("[0, 1]"),
        "expected bezier.x1 range error, got: {err_range}"
    );

    // 6. Misspelled easing returns "did you mean: cubic_bezier?"
    let err_easing = mcp.call_err(
        "upsert_clip_keyframe",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "clip_id": "clip_1",
            "id": "kf_bad_easing",
            "property": "zoom",
            "time_ms": 0,
            "value": 1.0,
            "easing": "cubic_bezir"
        }),
    );
    assert!(
        err_easing.contains("did you mean") && err_easing.contains("cubic_bezier"),
        "expected 'did you mean: cubic_bezier?' hint, got: {err_easing}"
    );

    // 7. update_clip_keyframe on nonexistent offset fails cleanly without creating a keyframe
    let err_missing_kf = mcp.call_err(
        "update_clip_keyframe",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "clip_id": "clip_1",
            "property": "zoom",
            "old_offset_ms": 500,
            "value": 1.4
        }),
    );
    assert!(
        err_missing_kf.contains("500"),
        "expected missing keyframe offset error, got: {err_missing_kf}"
    );
}
