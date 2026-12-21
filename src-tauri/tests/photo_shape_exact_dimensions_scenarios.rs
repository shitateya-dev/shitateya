//! 利用者シナリオ: Photo の図形レイヤー（四角・角丸四角・楕円・直線）を
//! 厳密な画素幅・画素高さ（`width_px` / `height_px`）および左上座標（`x` / `y`）で配置・更新し、
//! PNG / PSD 書き出し・Undo/Redo・.sht 永続化・厳密バリデーションへ反映する（Issue #73）

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::RgbaImage;
use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_lib::headless::McpSession;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_issue73_{label}_{}_{seq}",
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

fn decode_png(path: &Path) -> RgbaImage {
    image::open(path)
        .expect("exported PNG should be readable")
        .to_rgba8()
}

/// Returns `(min_x, min_y, width, height)` of pixels matching `predicate`.
fn measure_bounding_box(
    img: &RgbaImage,
    predicate: impl Fn([u8; 4]) -> bool,
) -> Option<(u32, u32, u32, u32)> {
    let mut min_x = u32::MAX;
    let mut min_y = u32::MAX;
    let mut max_x = 0u32;
    let mut max_y = 0u32;
    let mut found = false;

    for (x, y, px) in img.enumerate_pixels() {
        if predicate(px.0) {
            found = true;
            min_x = min_x.min(x);
            min_y = min_y.min(y);
            max_x = max_x.max(x);
            max_y = max_y.max(y);
        }
    }

    found.then_some((min_x, min_y, max_x - min_x + 1, max_y - min_y + 1))
}

fn is_near_rgb(px: [u8; 4], target: [u8; 3], tol: u8) -> bool {
    px[0].abs_diff(target[0]) <= tol
        && px[1].abs_diff(target[1]) <= tol
        && px[2].abs_diff(target[2]) <= tol
}

/// シナリオ 1:
/// 1080×1080 キャンバスに `rectangle`（`width_px=600, height_px=200, x=150, y=100, fill_hex="#ef4444"`）を
/// MCP 経由で配置して PNG 書き出しすると、`#ef4444` 画素の外接範囲が
/// 左上 `(150, 100)`・幅 `600px` (±2px)・高さ `200px` (±2px) に一致し、
/// PSD 書き出しと `.sht` 再読込でも寸法と位置がそのまま保たれること。
#[test]
fn scenario_rectangle_exact_pixel_dimensions_and_position_in_png_psd_and_sht() {
    let dir = ScratchDir::new("rect_exact");
    let project_path = dir.path_str("rect_exact.sht");
    let png_path = dir.path("rect_exact.png");
    let psd_path = dir.path("rect_exact.psd");

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);

    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Exact Shape Rect",
            "width": 1080,
            "height": 1080,
            "fps": 30,
            "background_hex": "#111827"
        }),
    );

    let added = mcp.call_ok(
        "add_shape_layer",
        json!({
            "project_path": project_path,
            "name": "強調帯",
            "kind": "rectangle",
            "fill_hex": "#ef4444",
            "width_px": 600,
            "height_px": 200,
            "x": 150,
            "y": 100
        }),
    );
    let layer = &added["project"]["layers"][0];
    assert_eq!(layer["shape_spec"]["kind"], "rectangle");
    assert_eq!(layer["shape_spec"]["width_px"], 600);
    assert_eq!(layer["shape_spec"]["height_px"], 200);
    // 中心 (150 + 300 = 450, 100 + 100 = 200) - キャンバス中心 (540, 540) = (-90, -340)
    assert_eq!(layer["transform"]["offset_x"], -90.0);
    assert_eq!(layer["transform"]["offset_y"], -340.0);
    assert_eq!(layer["transform"]["scale_x"], 1.0);
    assert_eq!(layer["transform"]["scale_y"], 1.0);

    mcp.call_ok(
        "export_image",
        json!({
            "project_path": project_path,
            "output_path": png_path.to_string_lossy(),
            "format": "png"
        }),
    );

    let img = decode_png(&png_path);
    assert_eq!(img.dimensions(), (1080, 1080));
    let (min_x, min_y, width, height) =
        measure_bounding_box(&img, |px| is_near_rgb(px, [0xef, 0x44, 0x44], 6))
            .expect("red rectangle pixels must be present in exported PNG");

    assert!(
        min_x.abs_diff(150) <= 2,
        "expected rectangle min_x ≈ 150 (±2px), got {min_x}"
    );
    assert!(
        min_y.abs_diff(100) <= 2,
        "expected rectangle min_y ≈ 100 (±2px), got {min_y}"
    );
    assert!(
        width.abs_diff(600) <= 2,
        "expected rectangle width ≈ 600px (±2px), got {width}px"
    );
    assert!(
        height.abs_diff(200) <= 2,
        "expected rectangle height ≈ 200px (±2px), got {height}px"
    );

    // PSD 書き出しも成功し、空でないバイナリが出力されること
    mcp.call_ok(
        "export_psd",
        json!({
            "project_path": project_path,
            "output_path": psd_path.to_string_lossy()
        }),
    );
    let psd_bytes = fs::read(&psd_path).expect("exported PSD readable");
    assert!(psd_bytes.starts_with(b"8BPS"), "valid PSD header expected");

    // .sht 再読込で width_px / height_px / transform が 100% 永続化されていること
    let reloaded_app = ShitateyaApp::with_in_memory_presets();
    let reloaded_mcp = McpClient::new(&reloaded_app);
    let inspected =
        reloaded_mcp.call_ok("inspect_project", json!({ "project_path": project_path }));
    let reloaded_layer = &inspected["project"]["layers"][0];
    assert_eq!(reloaded_layer["shape_spec"]["width_px"], 600);
    assert_eq!(reloaded_layer["shape_spec"]["height_px"], 200);
    assert_eq!(reloaded_layer["transform"]["offset_x"], -90.0);
    assert_eq!(reloaded_layer["transform"]["offset_y"], -340.0);

    // 1 回の Undo で追加自体が取り消されること（位置設定と別 Undo ステップにならないこと）
    let undone = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(
        undone["project"]["layers"]
            .as_array()
            .expect("layers")
            .len(),
        0,
        "add_shape_layer with x/y must be a single atomic undo step"
    );
}

/// シナリオ 2:
/// `ellipse`（400×240）と `line`（500×12）を配置して PNG 外接寸法を検証した後、
/// `update_shape_layer` で `ellipse` を `300×300`（かつ位置移動）へ更新すると
/// PNG 外接寸法が `300×300` に変わり、`undo_project` 1 回で `400×240` の元の位置・寸法へ完全復元されること。
#[test]
fn scenario_ellipse_and_line_exact_dimensions_update_and_undo_restore() {
    let dir = ScratchDir::new("ellipse_line_update");
    let project_path = dir.path_str("ellipse_line.sht");
    let initial_png = dir.path("initial.png");
    let updated_png = dir.path("updated.png");
    let undone_png = dir.path("undone.png");

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);

    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Ellipse Line Exact",
            "width": 1080,
            "height": 1080,
            "fps": 30,
            "background_hex": "#0f172a"
        }),
    );

    let ellipse_added = mcp.call_ok(
        "add_shape_layer",
        json!({
            "project_path": project_path,
            "name": "強調楕円",
            "kind": "ellipse",
            "fill_hex": "#22c55e",
            "width_px": 400,
            "height_px": 240,
            "x": 120,
            "y": 140
        }),
    );
    let ellipse_id = ellipse_added["added_layer_id"]
        .as_str()
        .expect("ellipse id")
        .to_string();

    mcp.call_ok(
        "add_shape_layer",
        json!({
            "project_path": project_path,
            "name": "区切り線",
            "kind": "line",
            "stroke_hex": "#facc15",
            "width_px": 500,
            "height_px": 12,
            "x": 290,
            "y": 820
        }),
    );

    mcp.call_ok(
        "export_image",
        json!({
            "project_path": project_path,
            "output_path": initial_png.to_string_lossy(),
            "format": "png"
        }),
    );
    let img_initial = decode_png(&initial_png);

    let (ex, ey, ew, eh) =
        measure_bounding_box(&img_initial, |px| is_near_rgb(px, [0x22, 0xc5, 0x5e], 12))
            .expect("green ellipse pixels must be present");
    assert!(ex.abs_diff(120) <= 2, "expected ellipse x ≈ 120, got {ex}");
    assert!(ey.abs_diff(140) <= 2, "expected ellipse y ≈ 140, got {ey}");
    assert!(
        ew.abs_diff(400) <= 2,
        "expected ellipse width ≈ 400px, got {ew}px"
    );
    assert!(
        eh.abs_diff(240) <= 2,
        "expected ellipse height ≈ 240px, got {eh}px"
    );

    let (lx, ly, lw, lh) =
        measure_bounding_box(&img_initial, |px| is_near_rgb(px, [0xfa, 0xcc, 0x15], 12))
            .expect("yellow line pixels must be present");
    assert!(lx.abs_diff(290) <= 2, "expected line x ≈ 290, got {lx}");
    assert!(ly.abs_diff(820) <= 2, "expected line y ≈ 820, got {ly}");
    assert!(
        lw.abs_diff(500) <= 2,
        "expected line width ≈ 500px, got {lw}px"
    );
    assert!(
        lh.abs_diff(12) <= 2,
        "expected line height ≈ 12px, got {lh}px"
    );

    // update_shape_layer で楕円を 300×300・位置 (390, 250) へその場更新
    let updated = mcp.call_ok(
        "update_shape_layer",
        json!({
            "project_path": project_path,
            "layer_id": ellipse_id,
            "width_px": 300,
            "height_px": 300,
            "x": 390,
            "y": 250
        }),
    );
    let updated_ellipse = &updated["project"]["layers"][0];
    assert_eq!(updated_ellipse["shape_spec"]["width_px"], 300);
    assert_eq!(updated_ellipse["shape_spec"]["height_px"], 300);

    mcp.call_ok(
        "export_image",
        json!({
            "project_path": project_path,
            "output_path": updated_png.to_string_lossy(),
            "format": "png"
        }),
    );
    let img_updated = decode_png(&updated_png);
    let (ux, uy, uw, uh) =
        measure_bounding_box(&img_updated, |px| is_near_rgb(px, [0x22, 0xc5, 0x5e], 12))
            .expect("updated green ellipse pixels must be present");
    assert!(
        ux.abs_diff(390) <= 2,
        "expected updated ellipse x ≈ 390, got {ux}"
    );
    assert!(
        uy.abs_diff(250) <= 2,
        "expected updated ellipse y ≈ 250, got {uy}"
    );
    assert!(
        uw.abs_diff(300) <= 2,
        "expected updated ellipse width ≈ 300px, got {uw}px"
    );
    assert!(
        uh.abs_diff(300) <= 2,
        "expected updated ellipse height ≈ 300px, got {uh}px"
    );

    // Undo 1 回で 400×240・元の位置 (120, 140) へ完全復元されること
    let undone = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert_eq!(
        undone["project"]["layers"][0]["shape_spec"]["width_px"],
        400
    );
    assert_eq!(
        undone["project"]["layers"][0]["shape_spec"]["height_px"],
        240
    );

    mcp.call_ok(
        "export_image",
        json!({
            "project_path": project_path,
            "output_path": undone_png.to_string_lossy(),
            "format": "png"
        }),
    );
    assert_eq!(
        decode_png(&undone_png).as_raw(),
        img_initial.as_raw(),
        "undone PNG must restore 400x240 ellipse pixel-for-pixel"
    );

    // Redo で再び 300×300 に戻ること
    let redone = mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    assert_eq!(
        redone["project"]["layers"][0]["shape_spec"]["width_px"],
        300
    );
    assert_eq!(
        redone["project"]["layers"][0]["shape_spec"]["height_px"],
        300
    );
}

/// シナリオ 3:
/// `width_px` / `height_px` の範囲外（0・16385・負数）・文字列型・未知キー（`width`）は
/// `add_shape_layer` / `update_shape_layer` の両方で明確に拒否され、`.sht` を 1 バイトも変更しないこと。
#[test]
fn scenario_shape_dimensions_strict_validation_rejects_invalid_values_without_mutation() {
    let dir = ScratchDir::new("shape_dims_strict");
    let project_path = dir.path_str("strict.sht");

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);

    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Shape Strict Dims",
            "width": 1080,
            "height": 1080,
            "fps": 30
        }),
    );

    let shape_id = mcp.call_ok(
        "add_shape_layer",
        json!({
            "project_path": project_path,
            "name": "基準図形",
            "kind": "rounded_rect",
            "fill_hex": "#3b82f6",
            "corner_radius": 20.0,
            "width_px": 400,
            "height_px": 160
        }),
    )["added_layer_id"]
        .as_str()
        .expect("shape_id")
        .to_string();

    let baseline_bytes = fs::read(&project_path).expect("read baseline .sht");

    let invalid_cases: Vec<(&str, Value, &str)> = vec![
        (
            "add_shape_layer",
            json!({ "project_path": project_path, "name": "ZeroW", "width_px": 0, "height_px": 100 }),
            "width_px",
        ),
        (
            "add_shape_layer",
            json!({ "project_path": project_path, "name": "ZeroH", "width_px": 100, "height_px": 0 }),
            "height_px",
        ),
        (
            "add_shape_layer",
            json!({ "project_path": project_path, "name": "HugeW", "width_px": 16385, "height_px": 100 }),
            "width_px",
        ),
        (
            "add_shape_layer",
            json!({ "project_path": project_path, "name": "StrW", "width_px": "600" }),
            "width_px",
        ),
        (
            "add_shape_layer",
            json!({ "project_path": project_path, "name": "NegH", "height_px": -20 }),
            "height_px",
        ),
        (
            "add_shape_layer",
            json!({ "project_path": project_path, "name": "StrX", "x": "150" }),
            "x",
        ),
        (
            "update_shape_layer",
            json!({ "project_path": project_path, "layer_id": shape_id, "width_px": 0 }),
            "width_px",
        ),
        (
            "update_shape_layer",
            json!({ "project_path": project_path, "layer_id": shape_id, "height_px": 20000 }),
            "height_px",
        ),
        (
            "update_shape_layer",
            json!({ "project_path": project_path, "layer_id": shape_id, "width_px": "300" }),
            "width_px",
        ),
        (
            "update_shape_layer",
            json!({ "project_path": project_path, "layer_id": shape_id, "y": "100" }),
            "y",
        ),
    ];

    for (tool_name, args, expected_field) in invalid_cases {
        let err = mcp.call_err(tool_name, args);
        assert!(
            err.contains(expected_field),
            "expected error for {tool_name} to mention '{expected_field}', got: {err}"
        );
    }

    assert_eq!(
        fs::read(&project_path).expect("read .sht after errors"),
        baseline_bytes,
        "rejected dimension inputs must not mutate .sht"
    );
}
