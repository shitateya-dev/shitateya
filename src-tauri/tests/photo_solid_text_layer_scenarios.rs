//! 利用者シナリオ: 単色塗りつぶし・文字レイヤーの中身指定と空レイヤー混入防止（Issue #75）
//!
//! 正本は `docs/system/scenarios/photo-solid-text-layer-content.md`。
//! 実 MCP サーバー入口（`McpSession`）およびコア API を通し、
//! 1. `solid_fill` レイヤーに `fill_hex` を指定して PNG 書き出しすると指定色そのままが描かれ、
//!    色未指定／空白／不正色コードでは案内エラーが返ってプロジェクトが無変更であること。
//! 2. `text` レイヤーに文言を指定して `add_layer` / `add_text_layer` から追加し PNG 書き出しすると
//!    実際の文字ピクセルが描かれ、文言未指定／空白のみでは案内エラーが返って無変更であること。
//! 3. `image` / `adjustment` レイヤー追加と `.sht` 再読込に回帰がないこと。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::{CanvasSpec, LayerKind};
use shitateya_lib::headless::McpSession;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_issue75_{label}_{}_{seq}",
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

fn count_pixels_differing_from(img: &RgbaImage, bg: [u8; 4], min_delta: u8) -> usize {
    img.pixels()
        .filter(|px| {
            let [r, g, b, _] = px.0;
            r.abs_diff(bg[0]) >= min_delta
                || g.abs_diff(bg[1]) >= min_delta
                || b.abs_diff(bg[2]) >= min_delta
        })
        .count()
}

/// シナリオ 1:
/// `add_layer` で `kind: "solid_fill"` に `fill_hex: "#2563eb"` を指定すると、
/// 書き出した PNG の実ピクセルが全面 `#2563eb` (RGB 37, 99, 235) になり、
/// `fill_hex` 未指定・空白・不正色コードでは明確な案内エラーが返りレイヤー数と `.sht` が不変であること。
#[test]
fn scenario_solid_fill_layer_requires_valid_fill_hex_and_renders_exact_color() {
    let dir = ScratchDir::new("solid_fill");
    let project_path = dir.path_str("solid_scene.sht");
    let png_path = dir.path("solid_blue.png");
    let alpha_png_path = dir.path("solid_alpha.png");

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);

    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Solid Fill Check",
            "width": 120,
            "height": 80,
            "fps": 30,
            "background_hex": "#111827"
        }),
    );

    let before_bytes = fs::read(&project_path).expect("read baseline .sht");

    // 1. Missing, empty, whitespace-only, or malformed fill_hex must be rejected with zero mutation
    let invalid_cases = vec![
        json!({
            "project_path": project_path,
            "name": "Mystery Gray",
            "kind": "solid_fill"
        }),
        json!({
            "project_path": project_path,
            "name": "Empty Hex",
            "kind": "solid_fill",
            "fill_hex": ""
        }),
        json!({
            "project_path": project_path,
            "name": "Whitespace Hex",
            "kind": "solid_fill",
            "fill_hex": "   "
        }),
        json!({
            "project_path": project_path,
            "name": "Named Color",
            "kind": "solid_fill",
            "fill_hex": "blue"
        }),
        json!({
            "project_path": project_path,
            "name": "Invalid Hex Digits",
            "kind": "solid_fill",
            "fill_hex": "#zzzzzz"
        }),
    ];

    for bad_args in invalid_cases {
        let err = mcp.call_err("add_layer", bad_args);
        assert!(
            err.contains("fill_hex"),
            "solid_fill rejection must clearly explain fill_hex requirement, got: {err}"
        );
    }

    let inspected_after_reject =
        mcp.call_ok("inspect_project", json!({ "project_path": project_path }));
    assert_eq!(
        inspected_after_reject["project"]["layers"]
            .as_array()
            .expect("layers array")
            .len(),
        0,
        "layer count must remain unchanged after rejected solid_fill attempts"
    );
    assert_eq!(
        fs::read(&project_path).expect("read .sht after rejections"),
        before_bytes,
        "on-disk .sht must remain byte-for-byte identical after rejected solid_fill attempts"
    );

    // 2. Adding a solid_fill layer with explicit fill_hex "#2563eb" persists and exports exact RGB (37, 99, 235)
    let added = mcp.call_ok(
        "add_layer",
        json!({
            "project_path": project_path,
            "name": "Brand Blue Backdrop",
            "kind": "solid_fill",
            "fill_hex": "#2563eb"
        }),
    );
    let layers = added["project"]["layers"].as_array().expect("layers array");
    assert_eq!(layers.len(), 1);
    assert_eq!(layers[0]["kind"], "solid_fill");
    assert_eq!(layers[0]["fill_hex"], "#2563eb");

    mcp.call_ok(
        "export_image",
        json!({
            "project_path": project_path,
            "output_path": png_path.to_string_lossy(),
            "format": "png"
        }),
    );
    let img = decode_png(&png_path);
    assert_eq!(img.dimensions(), (120, 80));

    // Verify corners, edges, and center all match exact #2563eb (no 10% margin placeholder card)
    for (x, y) in [(0, 0), (119, 0), (0, 79), (119, 79), (60, 40)] {
        assert_eq!(
            img.get_pixel(x, y).0,
            [37, 99, 235, 255],
            "pixel ({x}, {y}) must match exact #2563eb solid fill color"
        );
    }

    // 3. Semi-transparent 8-digit RGBA solid fill blends cleanly over the blue layer below
    mcp.call_ok(
        "add_layer",
        json!({
            "project_path": project_path,
            "name": "Red Tint Overlay",
            "kind": "solid_fill",
            "fill_hex": "#ff000080"
        }),
    );
    mcp.call_ok(
        "export_image",
        json!({
            "project_path": project_path,
            "output_path": alpha_png_path.to_string_lossy(),
            "format": "png"
        }),
    );
    let blended = decode_png(&alpha_png_path);
    let center = blended.get_pixel(60, 40).0;
    assert!(
        center[0] > 150 && center[2] > 100 && center[2] < 220,
        "semi-transparent red over blue should blend both channels, got {center:?}"
    );
}

/// シナリオ 2:
/// `add_layer(kind: "text")` および `add_text_layer` で `text: "SALE 50% OFF"` を指定すると、
/// 書き出した PNG に背景と明確に区別できる実際の文字ピクセルが描かれ、
/// `text` 未指定・空白のみでは明確な案内エラーが返りレイヤー数と `.sht` が不変であること。
#[test]
fn scenario_text_layer_requires_non_empty_text_and_renders_visible_glyphs() {
    let dir = ScratchDir::new("text_layer");
    let project_via_add_layer = dir.path_str("text_via_add_layer.sht");
    let project_via_add_text_layer = dir.path_str("text_via_add_text_layer.sht");
    let png_via_add_layer = dir.path("text_via_add_layer.png");
    let png_via_add_text_layer = dir.path("text_via_add_text_layer.png");

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);

    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_via_add_layer,
            "name": "Text AddLayer Check",
            "width": 480,
            "height": 160,
            "fps": 30,
            "background_hex": "#111827"
        }),
    );
    let before_bytes = fs::read(&project_via_add_layer).expect("read baseline .sht");

    // 1. Reject missing, null, empty, and whitespace-only text on add_layer(kind="text") and add_text_layer
    let bad_calls: Vec<(&str, Value)> = vec![
        (
            "add_layer",
            json!({
                "project_path": project_via_add_layer,
                "name": "Blank Text",
                "kind": "text"
            }),
        ),
        (
            "add_layer",
            json!({
                "project_path": project_via_add_layer,
                "name": "Empty Text",
                "kind": "text",
                "text": ""
            }),
        ),
        (
            "add_layer",
            json!({
                "project_path": project_via_add_layer,
                "name": "Whitespace Text",
                "kind": "text",
                "text": "   \t\n  "
            }),
        ),
        (
            "add_text_layer",
            json!({
                "project_path": project_via_add_layer,
                "name": "Whitespace Direct",
                "text": "   "
            }),
        ),
    ];

    for (tool, args) in bad_calls {
        let err = mcp.call_err(tool, args);
        assert!(
            err.contains("text"),
            "tool '{tool}' must explain that non-empty 'text' is required, got: {err}"
        );
    }

    let inspected = mcp.call_ok(
        "inspect_project",
        json!({ "project_path": project_via_add_layer }),
    );
    assert_eq!(
        inspected["project"]["layers"]
            .as_array()
            .expect("layers array")
            .len(),
        0,
        "layer count must remain unchanged after rejected blank text attempts"
    );
    assert_eq!(
        fs::read(&project_via_add_layer).expect("read .sht after text rejections"),
        before_bytes,
        "on-disk .sht must remain byte-for-byte identical after rejected blank text attempts"
    );

    // 2. Adding a text layer via add_layer(kind="text", text="SALE 50% OFF") renders real visible glyphs
    let added = mcp.call_ok(
        "add_layer",
        json!({
            "project_path": project_via_add_layer,
            "name": "Promo Banner",
            "kind": "text",
            "text": "SALE 50% OFF",
            "font_size": 48.0,
            "color_hex": "#fde047",
            "align": "center"
        }),
    );
    let layers = added["project"]["layers"].as_array().expect("layers");
    assert_eq!(layers.len(), 1);
    assert_eq!(layers[0]["kind"], "text");
    assert_eq!(layers[0]["text_spec"]["text"], "SALE 50% OFF");
    assert_eq!(layers[0]["text_spec"]["color_hex"], "#fde047");

    mcp.call_ok(
        "export_image",
        json!({
            "project_path": project_via_add_layer,
            "output_path": png_via_add_layer.to_string_lossy(),
            "format": "png"
        }),
    );
    let img_add_layer = decode_png(&png_via_add_layer);
    let bg = [0x11, 0x18, 0x27, 255];
    let total_pixels = (img_add_layer.width() * img_add_layer.height()) as usize;
    let glyph_pixels = count_pixels_differing_from(&img_add_layer, bg, 40);
    assert!(
        glyph_pixels > 100 && glyph_pixels < total_pixels / 2,
        "expected crisp visible text glyphs (not blank or solid placeholder box), got {glyph_pixels} non-bg pixels out of {total_pixels}"
    );
    // Corner pixels stay pure background (proving it is text glyphs, not a filled placeholder card)
    assert_eq!(img_add_layer.get_pixel(0, 0).0, bg);
    assert_eq!(img_add_layer.get_pixel(479, 159).0, bg);

    // 3. Adding via dedicated add_text_layer also renders real visible glyphs
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_via_add_text_layer,
            "name": "Text Dedicated Check",
            "width": 480,
            "height": 160,
            "fps": 30,
            "background_hex": "#111827"
        }),
    );
    mcp.call_ok(
        "add_text_layer",
        json!({
            "project_path": project_via_add_text_layer,
            "name": "Promo Banner Direct",
            "text": "SALE 50% OFF",
            "font_size": 48.0,
            "color_hex": "#fde047",
            "align": "center"
        }),
    );
    mcp.call_ok(
        "export_image",
        json!({
            "project_path": project_via_add_text_layer,
            "output_path": png_via_add_text_layer.to_string_lossy(),
            "format": "png"
        }),
    );
    let img_direct = decode_png(&png_via_add_text_layer);
    assert_eq!(
        img_add_layer.as_raw(),
        img_direct.as_raw(),
        "add_layer(kind='text') and add_text_layer with identical parameters must render identical pixels"
    );
}

/// シナリオ 3:
/// `image` / `adjustment` レイヤー追加の無回帰、コア API の直接ガード、
/// および `.sht` 再読込後の色・文言保持を確認する。
#[test]
fn scenario_image_and_adjustment_layers_stay_intact_and_core_guards_unspecified_solid_or_text() {
    let dir = ScratchDir::new("regression_and_core");
    let sample_png = dir.path("sample.png");
    RgbaImage::from_pixel(32, 32, Rgba([16, 185, 129, 255]))
        .save_with_format(&sample_png, ImageFormat::Png)
        .expect("write sample png");

    // 1. Core API rejects add_layer for SolidFill / Text without content
    let core_app = ShitateyaApp::with_in_memory_presets();
    let created = core_app
        .create_project(
            "Core Guard".to_string(),
            CanvasSpec {
                width: 64,
                height: 64,
                fps: 30,
                background_hex: "#0f172a".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = created.document.id.clone();

    let solid_err = core_app
        .add_layer(
            &pid,
            "Bad Solid".to_string(),
            LayerKind::SolidFill,
            None,
            "gui",
        )
        .expect_err("core add_layer must reject SolidFill without fill_hex")
        .to_string();
    assert!(
        solid_err.contains("fill_hex"),
        "core SolidFill error must mention fill_hex, got: {solid_err}"
    );

    let text_err = core_app
        .add_layer(&pid, "Bad Text".to_string(), LayerKind::Text, None, "gui")
        .expect_err("core add_layer must reject Text without text content")
        .to_string();
    assert!(
        text_err.contains("text"),
        "core Text error must mention text, got: {text_err}"
    );

    // 2. Image & Adjustment layers still add cleanly via MCP alongside SolidFill & Text, and survive reload
    let project_path = dir.path_str("mixed_layers.sht");
    let exported_reloaded = dir.path("reloaded_solid.png");
    let mcp_app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&mcp_app);

    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Mixed Layers",
            "width": 64,
            "height": 64,
            "fps": 30,
            "background_hex": "#000000"
        }),
    );
    mcp.call_ok(
        "add_layer",
        json!({
            "project_path": project_path,
            "name": "Photo Base",
            "kind": "image",
            "source_path": sample_png.to_string_lossy()
        }),
    );
    mcp.call_ok(
        "add_layer",
        json!({
            "project_path": project_path,
            "name": "Color Grade",
            "kind": "adjustment"
        }),
    );
    mcp.call_ok(
        "add_layer",
        json!({
            "project_path": project_path,
            "name": "Exact Solid",
            "kind": "solid_fill",
            "fill_hex": "#e11d48"
        }),
    );

    // Fresh app instance reloads `.sht` from disk and still renders exact #e11d48
    let fresh_app = ShitateyaApp::with_in_memory_presets();
    let fresh_mcp = McpClient::new(&fresh_app);
    fresh_mcp.call_ok(
        "export_image",
        json!({
            "project_path": project_path,
            "output_path": exported_reloaded.to_string_lossy(),
            "format": "png"
        }),
    );
    let reloaded_img = decode_png(&exported_reloaded);
    assert_eq!(reloaded_img.get_pixel(32, 32).0, [0xe1, 0x1d, 0x48, 255]);
}
