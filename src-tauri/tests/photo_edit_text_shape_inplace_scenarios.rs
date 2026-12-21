//! 利用者シナリオ: 既存の Photo テキスト・図形レイヤーを位置・変形・効果を保ったまま
//! その場で非破壊編集し、確認用表示・PNG 書き出し・Undo/Redo・.sht 保存へ反映する（Issue #74）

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
            "shitateya_issue74_{label}_{}_{seq}",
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

fn count_matching_pixels(img: &RgbaImage, predicate: impl Fn([u8; 4]) -> bool) -> usize {
    img.pixels().filter(|px| predicate(px.0)).count()
}

/// シナリオ 1:
/// 変形 (`x=120, y=80, scale=1.2, rotation=10`) と DropShadow・不透明度・ブレンドモードを付けた
/// テキストレイヤーに対し `update_text_layer` で文言・文字色・フォントサイズをそのまま更新すると、
/// 変形・DropShadow・不透明度・ブレンドモードが 100% 保たれ、PNG 書き出しに新色・新文言が反映され、
/// `undo_project` で直前の文言・色へ完全に復元でき、書体フォールバック警告も連動すること。
#[test]
fn scenario_update_text_layer_inplace_preserves_transform_effects_renders_and_undoes() {
    let dir = ScratchDir::new("text_inplace");
    let project_path = dir.path_str("text_inplace.sht");
    let before_png = dir.path("text_before.png");
    let after_png = dir.path("text_after.png");
    let undone_png = dir.path("text_undone.png");

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);

    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Text Inplace Edit",
            "width": 640,
            "height": 360,
            "fps": 30,
            "background_hex": "#111827"
        }),
    );

    let added = mcp.call_ok(
        "add_text_layer",
        json!({
            "project_path": project_path,
            "name": "見出し",
            "text": "BEFORE",
            "font_size": 56.0,
            "color_hex": "#ef4444",
            "align": "center",
            "line_height": 1.2,
            "outline_color_hex": "#000000",
            "outline_width": 2.0
        }),
    );
    let text_layer_id = added["added_layer_id"]
        .as_str()
        .expect("added_layer_id")
        .to_string();

    mcp.call_ok(
        "set_layer_transform",
        json!({
            "project_path": project_path,
            "layer_id": text_layer_id,
            "offset_x": 120.0,
            "offset_y": 80.0,
            "scale_x": 1.2,
            "scale_y": 1.2,
            "rotation_deg": 10.0
        }),
    );
    mcp.call_ok(
        "add_layer_effect",
        json!({
            "project_path": project_path,
            "layer_id": text_layer_id,
            "id": "fx_ds_text",
            "type": "drop_shadow",
            "offset_x": 6.0,
            "offset_y": 8.0,
            "blur_radius": 6.0,
            "color_hex": "#000000",
            "opacity": 0.75
        }),
    );
    mcp.call_ok(
        "update_layer",
        json!({
            "project_path": project_path,
            "layer_id": text_layer_id,
            "opacity": 0.9,
            "blend_mode": "screen"
        }),
    );

    mcp.call_ok(
        "export_image",
        json!({
            "project_path": project_path,
            "output_path": before_png.to_string_lossy(),
            "format": "png"
        }),
    );
    let img_before = decode_png(&before_png);
    let red_before =
        count_matching_pixels(&img_before, |[r, g, b, _]| r > 170 && g < 120 && b < 120);
    assert!(
        red_before > 40,
        "baseline PNG should contain red BEFORE text pixels, got {red_before}"
    );

    // 部分パッチで文言・色・サイズ・揃え・行間・縁取りを更新
    let updated = mcp.call_ok(
        "update_text_layer",
        json!({
            "project_path": project_path,
            "layer_id": text_layer_id,
            "text": "AFTER",
            "color_hex": "#22c55e",
            "font_size": 84.0,
            "align": "left",
            "line_height": 1.45,
            "outline_color_hex": "#0f172a",
            "outline_width": 3.0
        }),
    );
    assert_eq!(updated["updated_layer_id"], text_layer_id);
    assert_eq!(updated["can_undo"], true);

    let layers = updated["project"]["layers"].as_array().expect("layers");
    assert_eq!(layers.len(), 1, "in-place update must not duplicate layer");
    let layer = &layers[0];
    assert_eq!(layer["id"], text_layer_id);
    assert_eq!(layer["text_spec"]["text"], "AFTER");
    assert_eq!(layer["text_spec"]["color_hex"], "#22c55e");
    assert_eq!(layer["text_spec"]["font_size"], 84.0);
    assert_eq!(layer["text_spec"]["align"], "left");
    assert_eq!(layer["text_spec"]["line_height"], 1.45);
    assert_eq!(layer["text_spec"]["outline_color_hex"], "#0f172a");
    assert_eq!(layer["text_spec"]["outline_width"], 3.0);
    // Transform / opacity / blend_mode / DropShadow は 100% 維持される
    assert_eq!(layer["transform"]["offset_x"], 120.0);
    assert_eq!(layer["transform"]["offset_y"], 80.0);
    assert_eq!(layer["transform"]["scale_x"], 1.2);
    assert_eq!(layer["transform"]["scale_y"], 1.2);
    assert_eq!(layer["transform"]["rotation_deg"], 10.0);
    assert_eq!(layer["opacity"], 0.9);
    assert_eq!(layer["blend_mode"], "screen");
    let effects = layer["effects"].as_array().expect("effects");
    assert_eq!(effects.len(), 1);
    assert_eq!(effects[0]["id"], "fx_ds_text");
    assert_eq!(effects[0]["effect"]["type"], "drop_shadow");

    mcp.call_ok(
        "export_image",
        json!({
            "project_path": project_path,
            "output_path": after_png.to_string_lossy(),
            "format": "png"
        }),
    );
    let img_after = decode_png(&after_png);
    let green_after =
        count_matching_pixels(&img_after, |[r, g, b, _]| g > 150 && r < 110 && b < 130);
    let red_after = count_matching_pixels(&img_after, |[r, g, b, _]| r > 170 && g < 120 && b < 120);
    assert!(
        green_after > 40,
        "updated PNG should contain green AFTER text pixels, got {green_after}"
    );
    assert_eq!(
        red_after, 0,
        "updated PNG should no longer contain old red text pixels, got {red_after}"
    );

    // Undo で直前の文言・色・サイズへ完全復元され、変形・効果は維持される
    let undone = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let undone_layer = &undone["project"]["layers"][0];
    assert_eq!(undone_layer["text_spec"]["text"], "BEFORE");
    assert_eq!(undone_layer["text_spec"]["color_hex"], "#ef4444");
    assert_eq!(undone_layer["text_spec"]["font_size"], 56.0);
    assert_eq!(undone_layer["transform"]["offset_x"], 120.0);
    assert_eq!(undone_layer["transform"]["rotation_deg"], 10.0);
    assert_eq!(undone_layer["effects"][0]["id"], "fx_ds_text");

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
        img_before.as_raw(),
        "undone PNG must match baseline pixel-for-pixel"
    );

    // Redo で再び AFTER へ戻る
    let redone = mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    assert_eq!(redone["project"]["layers"][0]["text_spec"]["text"], "AFTER");
    assert_eq!(
        redone["project"]["layers"][0]["text_spec"]["color_hex"],
        "#22c55e"
    );

    // 存在しない書体へ更新すると PR #252 の書体フォールバック警告が返り、有効書体へ戻すと解消する
    let missing_font = "NonExistentShitateyaFont999";
    let warn_resp = mcp.call_ok(
        "update_text_layer",
        json!({
            "project_path": project_path,
            "layer_id": text_layer_id,
            "font_family": missing_font
        }),
    );
    assert_eq!(
        warn_resp["font_resolution"]["requested_family"],
        missing_font
    );
    assert_eq!(warn_resp["font_resolution"]["fell_back"], true);
    let warnings = warn_resp["warnings"].as_array().expect("warnings");
    assert!(
        !warnings.is_empty(),
        "update_text_layer with missing font must emit fallback warning"
    );
    let resolved_family = warn_resp["font_resolution"]["resolved_family"]
        .as_str()
        .expect("resolved_family")
        .to_string();

    let fixed_resp = mcp.call_ok(
        "update_text_layer",
        json!({
            "project_path": project_path,
            "layer_id": text_layer_id,
            "font_family": resolved_family
        }),
    );
    assert_eq!(fixed_resp["font_resolution"]["fell_back"], false);
    assert!(
        fixed_resp["warnings"]
            .as_array()
            .expect("warnings")
            .is_empty(),
        "switching to installed font must clear fallback warnings: {fixed_resp}"
    );
}

/// シナリオ 2:
/// 変形とストローク・ドロップシャドウを付けた図形レイヤーに対し `update_shape_layer` で
/// `rectangle -> rounded_rect`・塗り `#22c55e`・`corner_radius: 24` へそのまま更新すると、
/// 既存の変形・線・効果が維持され、書き出した PNG 画素が `#22c55e` になり、
/// `.sht` 再読込と `undo_project` の両方で正確に復元されること。
#[test]
fn scenario_update_shape_layer_inplace_preserves_transform_effects_renders_and_undoes() {
    let dir = ScratchDir::new("shape_inplace");
    let project_path = dir.path_str("shape_inplace.sht");
    let before_png = dir.path("shape_before.png");
    let after_png = dir.path("shape_after.png");

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);

    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Shape Inplace Edit",
            "width": 400,
            "height": 400,
            "fps": 30,
            "background_hex": "#111827"
        }),
    );

    let added = mcp.call_ok(
        "add_shape_layer",
        json!({
            "project_path": project_path,
            "name": "強調バッジ",
            "kind": "rectangle",
            "fill_hex": "#ef4444",
            "stroke_hex": "#ffffff",
            "stroke_width": 4.0,
            "corner_radius": 0.0
        }),
    );
    let shape_layer_id = added["added_layer_id"]
        .as_str()
        .expect("added_layer_id")
        .to_string();

    mcp.call_ok(
        "set_layer_transform",
        json!({
            "project_path": project_path,
            "layer_id": shape_layer_id,
            "offset_x": 30.0,
            "offset_y": -20.0,
            "scale_x": 1.1,
            "scale_y": 0.9,
            "rotation_deg": 5.0
        }),
    );
    mcp.call_ok(
        "add_layer_effect",
        json!({
            "project_path": project_path,
            "layer_id": shape_layer_id,
            "id": "fx_ds_shape",
            "type": "drop_shadow",
            "offset_x": 6.0,
            "offset_y": 8.0,
            "blur_radius": 6.0,
            "color_hex": "#000000",
            "opacity": 0.65
        }),
    );

    mcp.call_ok(
        "export_image",
        json!({
            "project_path": project_path,
            "output_path": before_png.to_string_lossy(),
            "format": "png"
        }),
    );
    let img_before = decode_png(&before_png);
    // 図形中心 (200 + 30 = 230, 200 - 20 = 180) は初期色 #ef4444 (239, 68, 68)
    let center_before = img_before.get_pixel(230, 180).0;
    assert!(
        center_before[0].abs_diff(0xef) <= 3
            && center_before[1].abs_diff(0x44) <= 3
            && center_before[2].abs_diff(0x44) <= 3,
        "expected red shape center #ef4444 before edit, got {:?}",
        center_before
    );

    // rectangle -> rounded_rect, fill #22c55e, corner_radius 24 (stroke は未指定で既存を維持)
    let updated = mcp.call_ok(
        "update_shape_layer",
        json!({
            "project_path": project_path,
            "layer_id": shape_layer_id,
            "kind": "rounded_rect",
            "fill_hex": "#22c55e",
            "corner_radius": 24.0
        }),
    );
    assert_eq!(updated["updated_layer_id"], shape_layer_id);

    let layer = &updated["project"]["layers"][0];
    assert_eq!(layer["id"], shape_layer_id);
    assert_eq!(layer["shape_spec"]["kind"], "rounded_rect");
    assert_eq!(layer["shape_spec"]["fill_hex"], "#22c55e");
    assert_eq!(layer["shape_spec"]["corner_radius"], 24.0);
    // 既存の線色・線幅・変形・効果は 100% 維持される
    assert_eq!(layer["shape_spec"]["stroke_hex"], "#ffffff");
    assert_eq!(layer["shape_spec"]["stroke_width"], 4.0);
    assert_eq!(layer["transform"]["offset_x"], 30.0);
    assert_eq!(layer["transform"]["offset_y"], -20.0);
    assert_eq!(layer["transform"]["scale_x"], 1.1);
    assert_eq!(layer["transform"]["scale_y"], 0.9);
    assert_eq!(layer["transform"]["rotation_deg"], 5.0);
    assert_eq!(layer["effects"][0]["id"], "fx_ds_shape");

    mcp.call_ok(
        "export_image",
        json!({
            "project_path": project_path,
            "output_path": after_png.to_string_lossy(),
            "format": "png"
        }),
    );
    let img_after = decode_png(&after_png);
    // 図形中心は #22c55e (34, 197, 94)
    let center_after = img_after.get_pixel(230, 180).0;
    assert!(
        center_after[0].abs_diff(0x22) <= 3
            && center_after[1].abs_diff(0xc5) <= 3
            && center_after[2].abs_diff(0x5e) <= 3,
        "expected green shape center #22c55e after edit, got {:?}",
        center_after
    );

    // .sht 再読込で永続化を確認
    let reloaded_app = ShitateyaApp::with_in_memory_presets();
    let reloaded_mcp = McpClient::new(&reloaded_app);
    let inspected =
        reloaded_mcp.call_ok("inspect_project", json!({ "project_path": project_path }));
    assert_eq!(
        inspected["project"]["layers"][0]["shape_spec"]["kind"],
        "rounded_rect"
    );
    assert_eq!(
        inspected["project"]["layers"][0]["shape_spec"]["fill_hex"],
        "#22c55e"
    );
    assert_eq!(
        inspected["project"]["layers"][0]["shape_spec"]["corner_radius"],
        24.0
    );
    assert_eq!(
        inspected["project"]["layers"][0]["transform"]["offset_x"],
        30.0
    );
    assert_eq!(
        inspected["project"]["layers"][0]["effects"][0]["id"],
        "fx_ds_shape"
    );

    // Undo で rectangle / #ef4444 / corner_radius 0 へ復元（変形・効果は維持）
    let undone = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let undone_layer = &undone["project"]["layers"][0];
    assert_eq!(undone_layer["shape_spec"]["kind"], "rectangle");
    assert_eq!(undone_layer["shape_spec"]["fill_hex"], "#ef4444");
    assert_eq!(undone_layer["shape_spec"]["corner_radius"], 0.0);
    assert_eq!(undone_layer["transform"]["offset_x"], 30.0);
    assert_eq!(undone_layer["effects"][0]["id"], "fx_ds_shape");

    // stroke_hex: null で線のみ解除できること
    let cleared_stroke = mcp.call_ok(
        "update_shape_layer",
        json!({
            "project_path": project_path,
            "layer_id": shape_layer_id,
            "stroke_hex": null,
            "stroke_width": 0.0
        }),
    );
    assert!(cleared_stroke["project"]["layers"][0]["shape_spec"]["stroke_hex"].is_null());
    assert_eq!(
        cleared_stroke["project"]["layers"][0]["shape_spec"]["fill_hex"],
        "#ef4444"
    );
}

/// シナリオ 3:
/// 空白テキスト・誤ったレイヤー種別への更新・塗り線同時解除・ロック中レイヤーは
/// 明確なエラーで拒否され、プロジェクトファイルが 1 バイトも変わらないこと。
#[test]
fn scenario_update_text_and_shape_layer_reject_invalid_targets_and_empty_text() {
    let dir = ScratchDir::new("guards");
    let project_path = dir.path_str("guards.sht");

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);

    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Edit Guards",
            "width": 320,
            "height": 240,
            "fps": 30
        }),
    );

    let text_id = mcp.call_ok(
        "add_text_layer",
        json!({
            "project_path": project_path,
            "name": "見出し",
            "text": "Keep Me"
        }),
    )["added_layer_id"]
        .as_str()
        .expect("text id")
        .to_string();

    let shape_id = mcp.call_ok(
        "add_shape_layer",
        json!({
            "project_path": project_path,
            "name": "枠",
            "kind": "rectangle",
            "fill_hex": "#3b82f6"
        }),
    )["added_layer_id"]
        .as_str()
        .expect("shape id")
        .to_string();

    let solid_id = mcp.call_ok(
        "add_layer",
        json!({
            "project_path": project_path,
            "name": "背景単色",
            "kind": "solid_fill",
            "fill_hex": "#1e293b"
        }),
    )["added_layer_id"]
        .as_str()
        .expect("solid id")
        .to_string();

    let before_bytes = fs::read(&project_path).expect("read .sht baseline");

    // 1. 空白・空文字・null の text は拒否（Issue #75 の保証を維持）
    for bad_text in [json!(""), json!("   \n\t  "), json!(null)] {
        let err = mcp.call_err(
            "update_text_layer",
            json!({
                "project_path": project_path,
                "layer_id": text_id,
                "text": bad_text
            }),
        );
        assert!(
            err.contains("text"),
            "empty text error must mention 'text', got: {err}"
        );
    }

    // 2. 非テキストレイヤー（図形・単色）への update_text_layer は拒否
    for non_text_id in [&shape_id, &solid_id] {
        let err = mcp.call_err(
            "update_text_layer",
            json!({
                "project_path": project_path,
                "layer_id": non_text_id,
                "text": "Should Fail"
            }),
        );
        assert!(
            err.contains("not a text layer"),
            "non-text target error must be explicit, got: {err}"
        );
    }

    // 3. 非図形レイヤー（テキスト・単色塗りつぶし）への update_shape_layer は拒否
    for non_shape_id in [&text_id, &solid_id] {
        let err = mcp.call_err(
            "update_shape_layer",
            json!({
                "project_path": project_path,
                "layer_id": non_shape_id,
                "fill_hex": "#22c55e"
            }),
        );
        assert!(
            err.contains("not a shape layer"),
            "non-shape target error must be explicit, got: {err}"
        );
    }

    // 4. 塗りと線の両方を消す更新は拒否
    let empty_shape_err = mcp.call_err(
        "update_shape_layer",
        json!({
            "project_path": project_path,
            "layer_id": shape_id,
            "fill_hex": null,
            "stroke_hex": null
        }),
    );
    assert!(
        empty_shape_err.contains("fill_hex") && empty_shape_err.contains("stroke_hex"),
        "clearing both fill and stroke must explain requirement, got: {empty_shape_err}"
    );

    // エラー群の後もディスク上の .sht が 1 バイトも変わっていない
    assert_eq!(
        fs::read(&project_path).expect("read .sht after errors"),
        before_bytes,
        "rejected updates must not mutate .sht"
    );

    // 5. ロック中のレイヤーは拒否
    mcp.call_ok(
        "set_layer_locked",
        json!({
            "project_path": project_path,
            "layer_id": text_id,
            "locked": true
        }),
    );
    let locked_err = mcp.call_err(
        "update_text_layer",
        json!({
            "project_path": project_path,
            "layer_id": text_id,
            "text": "Blocked"
        }),
    );
    assert!(
        locked_err.to_ascii_lowercase().contains("locked"),
        "locked layer edit must fail with lock error, got: {locked_err}"
    );
}
