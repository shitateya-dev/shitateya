//! 利用者シナリオ: 書体名の誤りや描画できない文字を MCP 応答と書き出し前プリフライトで事前通知する（Issue #110）
//!
//! 実 MCP サーバー入口（`shitateya_lib::headless::McpSession`）を通して、
//! Photo テキストレイヤー（`add_text_layer` / `add_layer(kind="text")`）と
//! Timeline 字幕（`upsert_subtitle_cue`）、および `preflight_project` の両方で
//! 書体代替と描画不能文字の警告が返り、正しい書体・文字へ直すと警告が解消されることを検証する。

use std::fs;
use std::path::PathBuf;

use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_lib::headless::McpSession;

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(label: &str) -> Self {
        let dir =
            std::env::temp_dir().join(format!("shitateya_issue110_{label}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp test dir");
        Self(dir)
    }

    fn path_str(&self, name: &str) -> String {
        self.0.join(name).to_string_lossy().to_string()
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn call_ok(session: &McpSession<'_>, id: u32, name: &str, args: Value) -> Value {
    let req = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "tools/call",
        "params": { "name": name, "arguments": args }
    });
    let resp = session
        .handle_line(&req.to_string())
        .expect("MCP tools/call responds");
    assert_eq!(
        resp["result"]["isError"], false,
        "MCP tool '{name}' failed unexpectedly: {resp}"
    );
    resp["result"]["structuredContent"].clone()
}

/// シナリオ 1:
/// Photo テキストレイヤーに存在しない書体名（"NonExistentShitateyaFont999"）と
/// 描画不能文字（'\u{E001}'）を指定して作成すると、`add_text_layer` / `add_layer(kind="text")` の
/// 応答と `preflight_project` の両方で `fell_back: true`、実際に使われる書体名、`missing_glyphs`、
/// および分かりやすい日本語警告が返ること。非表示にした場合はプリフライト対象外になること。
#[test]
fn scenario_photo_text_missing_font_and_unrenderable_glyph_warns_in_mcp_and_preflight() {
    let dir = TempDirGuard::new("photo_text");
    let project_path = dir.path_str("photo_font_warn.sht");

    let app = ShitateyaApp::with_in_memory_presets();
    let session = McpSession::new(&app);

    let missing_font = "NonExistentShitateyaFont999";
    let bad_char = '\u{E001}';
    let bad_text = format!("見出し{bad_char}テスト");

    let expected_resolution = app
        .resolve_photo_text_font(missing_font, Some(&bad_text))
        .expect("system fonts available for fallback resolution");
    assert!(expected_resolution.fell_back);
    assert!(expected_resolution.missing_glyphs.contains(&bad_char));

    call_ok(
        &session,
        1,
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Photo Font Warning Scenario",
            "width": 1280,
            "height": 720,
            "fps": 30
        }),
    );

    // 1. add_text_layer で存在しない書体＋描画不能文字を追加
    let add_text_resp = call_ok(
        &session,
        2,
        "add_text_layer",
        json!({
            "project_path": project_path,
            "name": "サムネイル見出し",
            "text": bad_text,
            "font_family": missing_font,
            "font_size": 72
        }),
    );
    let layer1_id = add_text_resp["added_layer_id"]
        .as_str()
        .expect("added_layer_id")
        .to_string();

    let fr = &add_text_resp["font_resolution"];
    assert_eq!(fr["requested_family"], missing_font);
    assert_eq!(fr["resolved_family"], expected_resolution.resolved_family);
    assert_eq!(fr["fell_back"], true);
    let missing_glyphs = fr["missing_glyphs"]
        .as_array()
        .expect("missing_glyphs array");
    assert!(
        missing_glyphs
            .iter()
            .any(|v| v.as_str() == Some(&bad_char.to_string())),
        "missing_glyphs must contain U+E001, got: {fr}"
    );

    let warnings = add_text_resp["warnings"]
        .as_array()
        .expect("warnings array");
    assert!(
        warnings.len() >= 2,
        "must include both fallback and missing-glyph warnings, got: {warnings:?}"
    );
    let joined = warnings
        .iter()
        .filter_map(Value::as_str)
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        joined.contains(missing_font) && joined.contains(&expected_resolution.resolved_family),
        "warning must name requested and resolved families: {joined}"
    );
    assert!(
        joined.contains("U+E001") && joined.contains(bad_char),
        "warning must identify unrenderable character: {joined}"
    );

    // 2. add_layer(kind="text") でも同じ診断と警告が返ること
    let add_layer_resp = call_ok(
        &session,
        3,
        "add_layer",
        json!({
            "project_path": project_path,
            "name": "サブ見出し",
            "kind": "text",
            "text": bad_text,
            "font_family": missing_font,
            "font_size": 48
        }),
    );
    let layer2_id = add_layer_resp["added_layer_id"]
        .as_str()
        .expect("added_layer_id")
        .to_string();
    assert_eq!(add_layer_resp["font_resolution"]["fell_back"], true);
    assert_eq!(
        add_layer_resp["font_resolution"]["resolved_family"],
        expected_resolution.resolved_family
    );
    assert!(!add_layer_resp["warnings"]
        .as_array()
        .expect("warnings")
        .is_empty());

    // 3. preflight_project が可視のテキストレイヤーから font_fallback と missing_glyphs を検出すること
    let preflight = call_ok(
        &session,
        4,
        "preflight_project",
        json!({ "project_path": project_path }),
    );
    assert_eq!(preflight["ok"], true, "warnings alone keep ok == true");
    assert!(
        preflight["warning_count"].as_u64().unwrap_or(0) >= 4,
        "both layers should emit fallback + missing_glyphs warnings: {preflight}"
    );
    let issues = preflight["issues"].as_array().expect("issues array");
    for target_id in [&layer1_id, &layer2_id] {
        let fallback_issue = issues
            .iter()
            .find(|i| i["code"] == "font_fallback" && i["target_id"] == target_id.as_str())
            .unwrap_or_else(|| panic!("expected font_fallback for {target_id}: {preflight}"));
        assert_eq!(fallback_issue["severity"], "warning");
        assert!(fallback_issue["message_ja"]
            .as_str()
            .unwrap_or("")
            .contains(&expected_resolution.resolved_family));
        assert_eq!(
            fallback_issue["font_resolution"]["resolved_family"],
            expected_resolution.resolved_family
        );

        let glyph_issue = issues
            .iter()
            .find(|i| i["code"] == "missing_glyphs" && i["target_id"] == target_id.as_str())
            .unwrap_or_else(|| panic!("expected missing_glyphs for {target_id}: {preflight}"));
        assert_eq!(glyph_issue["severity"], "warning");
        assert!(glyph_issue["message_ja"]
            .as_str()
            .unwrap_or("")
            .contains("U+E001"));
    }

    // 4. 非表示にしたレイヤーは preflight_project の警告対象から外れること
    call_ok(
        &session,
        5,
        "update_layer",
        json!({
            "project_path": project_path,
            "layer_id": layer2_id,
            "visible": false
        }),
    );
    let after_hide = call_ok(
        &session,
        6,
        "preflight_project",
        json!({ "project_path": project_path }),
    );
    let after_issues = after_hide["issues"].as_array().expect("issues");
    assert!(
        !after_issues
            .iter()
            .any(|i| i["target_id"] == layer2_id.as_str()),
        "hidden layer must not produce font preflight warnings: {after_hide}"
    );
    assert!(
        after_issues
            .iter()
            .any(|i| i["target_id"] == layer1_id.as_str() && i["code"] == "font_fallback"),
        "visible layer must still report font_fallback"
    );
}

/// シナリオ 2:
/// Timeline 字幕に存在しない書体名と描画不能文字を指定した場合、`upsert_subtitle_cue` と
/// `preflight_project` の両方で同じ代替書体・描画不能文字の警告が返り、
/// 実在する導入済み書体＋通常の日本語／ASCII テキストへ更新すると
/// `warnings: []`（`fell_back: false`, `missing_glyphs: []`）になること。
#[test]
fn scenario_subtitle_and_valid_font_diagnostics_clear_cleanly() {
    let dir = TempDirGuard::new("subtitle_and_valid");
    let project_path = dir.path_str("subtitle_font_warn.sht");

    let app = ShitateyaApp::with_in_memory_presets();
    let session = McpSession::new(&app);

    let missing_font = "NonExistentSubtitleFont999";
    let bad_char = '\u{E002}';
    let bad_text = format!("字幕テスト{bad_char}");

    let expected_fallback = app
        .resolve_subtitle_font(missing_font, Some(&bad_text))
        .expect("resolve fallback subtitle font");
    assert!(expected_fallback.fell_back);
    assert!(expected_fallback.missing_glyphs.contains(&bad_char));

    // この環境に導入されている実在書体を取得（OS 差異に依存せず決定的に検証）
    let installed_font = app
        .resolve_subtitle_font("sans-serif", Some("通常の見出し Hello 123"))
        .expect("resolve installed sans-serif font")
        .resolved_family;

    call_ok(
        &session,
        1,
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Subtitle Font Warning Scenario",
            "width": 1920,
            "height": 1080,
            "fps": 30
        }),
    );

    // 1. 存在しない書体＋描画不能文字で字幕を追加
    let bad_sub_resp = call_ok(
        &session,
        2,
        "upsert_subtitle_cue",
        json!({
            "project_path": project_path,
            "track_id": "sub_1",
            "id": "cue_warn_1",
            "start_ms": 0,
            "end_ms": 3000,
            "text": bad_text,
            "style": {
                "font_family": missing_font,
                "font_size": 44
            }
        }),
    );
    assert_eq!(
        bad_sub_resp["font_resolution"]["requested_family"],
        missing_font
    );
    assert_eq!(
        bad_sub_resp["font_resolution"]["resolved_family"],
        expected_fallback.resolved_family
    );
    assert_eq!(bad_sub_resp["font_resolution"]["fell_back"], true);
    assert!(
        bad_sub_resp["font_resolution"]["missing_glyphs"]
            .as_array()
            .expect("missing_glyphs")
            .iter()
            .any(|v| v.as_str() == Some(&bad_char.to_string())),
        "subtitle response must include missing_glyphs U+E002: {bad_sub_resp}"
    );
    let sub_warnings = bad_sub_resp["warnings"].as_array().expect("warnings");
    assert!(
        sub_warnings.len() >= 2,
        "subtitle warnings must describe both fallback and missing glyph: {sub_warnings:?}"
    );

    // 2. preflight_project でも同じ字幕の警告が検出されること
    let preflight_bad = call_ok(
        &session,
        3,
        "preflight_project",
        json!({ "project_path": project_path }),
    );
    let bad_issues = preflight_bad["issues"].as_array().expect("issues");
    assert!(
        bad_issues
            .iter()
            .any(|i| i["code"] == "font_fallback" && i["target_id"] == "cue_warn_1"),
        "preflight must report subtitle font_fallback: {preflight_bad}"
    );
    assert!(
        bad_issues
            .iter()
            .any(|i| i["code"] == "missing_glyphs" && i["target_id"] == "cue_warn_1"),
        "preflight must report subtitle missing_glyphs: {preflight_bad}"
    );

    // 3. 導入済み書体＋通常テキストへ更新すると warnings: [] / fell_back: false / missing_glyphs: []
    let clean_sub_resp = call_ok(
        &session,
        4,
        "upsert_subtitle_cue",
        json!({
            "project_path": project_path,
            "track_id": "sub_1",
            "id": "cue_warn_1",
            "start_ms": 0,
            "end_ms": 3000,
            "text": "通常の字幕テスト Hello 123",
            "style": {
                "font_family": installed_font,
                "font_size": 44
            }
        }),
    );
    assert_eq!(clean_sub_resp["font_resolution"]["fell_back"], false);
    assert_eq!(
        clean_sub_resp["font_resolution"]["missing_glyphs"],
        json!([])
    );
    assert_eq!(clean_sub_resp["warnings"], json!([]));

    // 4. Photo テキストレイヤーも導入済み書体＋通常テキストなら warnings: []
    let clean_photo_resp = call_ok(
        &session,
        5,
        "add_text_layer",
        json!({
            "project_path": project_path,
            "name": "正常見出し",
            "text": "通常の見出しテスト Hello 123",
            "font_family": installed_font,
            "font_size": 64
        }),
    );
    assert_eq!(clean_photo_resp["font_resolution"]["fell_back"], false);
    assert_eq!(
        clean_photo_resp["font_resolution"]["missing_glyphs"],
        json!([])
    );
    assert_eq!(clean_photo_resp["warnings"], json!([]));

    // 5. preflight_project から font_fallback / missing_glyphs が完全に消えること
    let preflight_clean = call_ok(
        &session,
        6,
        "preflight_project",
        json!({ "project_path": project_path }),
    );
    let clean_issues = preflight_clean["issues"].as_array().expect("issues");
    assert!(
        !clean_issues
            .iter()
            .any(|i| i["code"] == "font_fallback" || i["code"] == "missing_glyphs"),
        "valid font & renderable text must produce zero font warnings in preflight: {preflight_clean}"
    );
}
