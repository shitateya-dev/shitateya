//! 利用者シナリオ: 段階的発見による操作道具一覧の軽量化とゼロトークン案内（Issue #762）
//!
//! 正本は `docs/system/scenarios/mcp-progressive-discovery-762.md`。
//! 実 `shitateya` バイナリ（stdio JSON-RPC 2.0 MCP サーバー & CLI）と `McpSession` を通して、
//! 既定 `compact` 10件・12,000B 以下・`full` 144件比 85% 以上削減、
//! `search_tools` -> `describe_tool` -> `call_tool` の厳密検証・再帰拒否・Undo/Redo 共有、
//! 既存 144 機能の直接呼び出し後方互換、CLI フラグ／環境変数優先順位、
//! ゼロトークン CLI 発見（`list-ops` / `describe-op`）を検証する。

use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::agent_bridge::domain::{
    accepted_tool_keys, default_mcp_tools, McpToolExposureConfig, COMPACT_TOOLS_LIST_MAX_BYTES,
    CORE_RESIDENT_TOOL_NAMES, DISCOVERY_META_TOOL_NAMES, MAX_SEARCH_SUMMARY_CHARS,
};
use shitateya_lib::headless::McpSession;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_issue762_{label}_{}_{seq}",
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

fn shitateya_bin() -> &'static str {
    env!("CARGO_BIN_EXE_shitateya")
}

fn run_mcp_stdio(
    args: &[&str],
    env_vars: &[(&str, &str)],
    lines: &[Value],
) -> (Output, Vec<String>) {
    let mut cmd = Command::new(shitateya_bin());
    cmd.arg("mcp")
        .args(args)
        .env_remove("SHITATEYA_MCP_TOOL_EXPOSURE")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for &(k, v) in env_vars {
        cmd.env(k, v);
    }
    let mut child = cmd.spawn().expect("spawn shitateya mcp");
    if let Some(mut stdin) = child.stdin.take() {
        for msg in lines {
            writeln!(stdin, "{msg}").expect("write json-rpc line");
        }
    }
    let output = child.wait_with_output().expect("wait shitateya mcp");
    let raw_stdout = String::from_utf8(output.stdout.clone()).expect("utf8 stdout");
    let response_lines: Vec<String> = raw_stdout
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(str::to_string)
        .collect();
    (output, response_lines)
}

fn run_cli(args: &[&str]) -> Output {
    Command::new(shitateya_bin())
        .arg("cli")
        .args(args)
        .output()
        .expect("run shitateya cli")
}

fn call_session(session: &McpSession<'_>, id: u32, name: &str, arguments: Value) -> Value {
    let req = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "tools/call",
        "params": { "name": name, "arguments": arguments }
    });
    session
        .handle_line(&req.to_string())
        .expect("session responds")
}

fn call_ok(session: &McpSession<'_>, id: u32, name: &str, arguments: Value) -> Value {
    let resp = call_session(session, id, name, arguments);
    assert_eq!(
        resp["result"]["isError"], false,
        "tool '{name}' must succeed, got: {resp}"
    );
    resp["result"]["structuredContent"].clone()
}

fn call_err(session: &McpSession<'_>, id: u32, name: &str, arguments: Value) -> (String, Value) {
    let resp = call_session(session, id, name, arguments);
    assert_eq!(
        resp["result"]["isError"], true,
        "tool '{name}' must fail, got: {resp}"
    );
    let text = resp["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let structured = resp["result"]["structuredContent"].clone();
    (text, structured)
}

fn write_green_png(path: &PathBuf) {
    RgbaImage::from_pixel(64, 64, Rgba([0, 220, 0, 255]))
        .save_with_format(path, ImageFormat::Png)
        .expect("write png");
}

#[test]
fn scenario_1_compact_wire_budget_full_parity_and_138_reachability() {
    let requests = vec![
        json!({"jsonrpc":"2.0","id":1,"method":"initialize"}),
        json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
    ];

    let (compact_out, compact_lines) = run_mcp_stdio(&[], &[], &requests);
    assert_eq!(compact_out.status.code(), Some(0));
    assert_eq!(compact_lines.len(), 2);

    let init_resp: Value = serde_json::from_str(&compact_lines[0]).expect("parse init");
    assert_eq!(
        init_resp["result"]["capabilities"]["tools"]["listChanged"],
        false
    );

    let compact_wire = &compact_lines[1];
    let compact_bytes = compact_wire.len();
    let compact_resp: Value = serde_json::from_str(compact_wire).expect("parse compact tools/list");
    let compact_tools = compact_resp["result"]["tools"]
        .as_array()
        .expect("compact tools array");

    let (full_out, full_lines) = run_mcp_stdio(&["--tool-exposure", "full"], &[], &requests);
    assert_eq!(full_out.status.code(), Some(0));
    let full_wire = &full_lines[1];
    let full_bytes = full_wire.len();
    let full_resp: Value = serde_json::from_str(full_wire).expect("parse full tools/list");
    let full_tools = full_resp["result"]["tools"]
        .as_array()
        .expect("full tools array");

    let reduction_pct = (1.0 - (compact_bytes as f64 / full_bytes as f64)) * 100.0;
    println!(
        "MCP tools/list wire size: compact={compact_bytes} B ({} tools) vs full={full_bytes} B ({} tools), reduction={reduction_pct:.2}%",
        compact_tools.len(),
        full_tools.len()
    );

    assert_eq!(
        compact_tools.len(),
        10,
        "default compact mode must expose exactly 10 tools"
    );
    assert_eq!(
        full_tools.len(),
        147,
        "full mode must expose 144 catalog + 3 meta = 147 tools"
    );
    assert!(
        compact_bytes <= COMPACT_TOOLS_LIST_MAX_BYTES,
        "compact tools/list wire payload must be <= {COMPACT_TOOLS_LIST_MAX_BYTES} bytes, got {compact_bytes}"
    );
    assert!(
        reduction_pct >= 85.0,
        "compact tools/list must reduce wire payload by >= 85%, got {reduction_pct:.2}%"
    );

    // Verify exact 10 resident tool names
    let compact_names: Vec<&str> = compact_tools
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    for expected in DISCOVERY_META_TOOL_NAMES
        .iter()
        .chain(CORE_RESIDENT_TOOL_NAMES.iter())
    {
        assert!(
            compact_names.contains(expected),
            "compact tools/list missing resident tool '{expected}'"
        );
    }

    // Core 7 tools preserve exact description & inputSchema vs full mode
    for &core_name in CORE_RESIDENT_TOOL_NAMES {
        let compact_entry = compact_tools
            .iter()
            .find(|t| t["name"] == core_name)
            .expect("core in compact");
        let full_entry = full_tools
            .iter()
            .find(|t| t["name"] == core_name)
            .expect("core in full");
        assert_eq!(
            compact_entry, full_entry,
            "core tool '{core_name}' must match full schema & description verbatim"
        );
    }

    // All 144 catalog tools are uniquely categorized, searchable, describable, and reachable
    let app = ShitateyaApp::with_in_memory_presets();
    let session = McpSession::new(&app);
    let catalog = default_mcp_tools();
    assert_eq!(catalog.len(), 144);

    let overview = call_ok(&session, 10, "search_tools", json!({}));
    assert_eq!(overview["total_catalog_count"], 144);
    let cats = overview["categories"].as_array().expect("categories array");
    assert_eq!(cats.len(), 14);
    let cat_sum: u64 = cats.iter().filter_map(|c| c["count"].as_u64()).sum();
    assert_eq!(
        cat_sum, 144,
        "14 categories must partition all 144 catalog tools"
    );

    let all_found = call_ok(&session, 11, "search_tools", json!({ "limit": 144 }));
    let found_names: HashSet<&str> = all_found["tools"]
        .as_array()
        .expect("found tools")
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert_eq!(found_names.len(), 144);

    for (idx, desc) in catalog.iter().enumerate() {
        assert!(found_names.contains(desc.name.as_str()));
        let described = call_ok(
            &session,
            100 + idx as u32,
            "describe_tool",
            json!({ "name": desc.name }),
        );
        assert_eq!(described["inputSchema"], desc.input_schema);
        assert_eq!(described["description"], desc.description);
        assert_eq!(described["accepted_keys"], json!(accepted_tool_keys(desc)));
        let mut expected_req: Vec<String> = desc
            .input_schema
            .get("required")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        expected_req.sort();
        expected_req.dedup();
        assert_eq!(
            described["required_keys"],
            json!(expected_req),
            "required_keys mismatch for '{}'",
            desc.name
        );
        // Probe call_tool reachability with invalid unknown key — must NOT fail as "unknown tool"
        let (err_text, _) = call_err(
            &session,
            500 + idx as u32,
            "call_tool",
            json!({ "name": desc.name, "arguments": { "__probe_unknown_key__": 1 } }),
        );
        assert!(
            err_text.contains("__probe_unknown_key__"),
            "call_tool must reach '{}' and reject unknown key strictly, got: {err_text}",
            desc.name
        );
    }
}

#[test]
fn scenario_2_search_describe_call_validation_recursion_and_session_parity() {
    let dir = ScratchDir::new("flow");
    let project_path = dir.path_str("prog_disc.sht");
    let png = dir.path("green.png");
    let frame_png = dir.path("frame.png");
    write_green_png(&png);

    let app = ShitateyaApp::with_in_memory_presets();
    let session = McpSession::new(&app);

    // --- search_tools ---
    let overview = call_ok(&session, 1, "search_tools", json!({}));
    assert_eq!(overview["total_catalog_count"], 144);
    assert_eq!(overview["returned_count"], 20);
    assert_eq!(overview["truncated"], true);
    for entry in overview["tools"].as_array().expect("tools") {
        let summary = entry["summary"].as_str().expect("summary");
        assert!(
            summary.chars().count() <= MAX_SEARCH_SUMMARY_CHARS,
            "summary exceeded {MAX_SEARCH_SUMMARY_CHARS} chars: {summary}"
        );
        assert!(entry.get("inputSchema").is_none());
    }

    let ja_keyer = call_ok(&session, 2, "search_tools", json!({ "query": "背景透過" }));
    assert!(ja_keyer["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["name"] == "set_clip_keyer"));

    let syn_chroma = call_ok(
        &session,
        3,
        "search_tools",
        json!({ "query": "クロマキー" }),
    );
    assert!(syn_chroma["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["name"] == "set_clip_keyer"));

    let ja_color = call_ok(
        &session,
        4,
        "search_tools",
        json!({ "query": "グレーディング" }),
    );
    assert!(ja_color["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["name"] == "set_clip_advanced_color"));

    let ja_sub = call_ok(&session, 5, "search_tools", json!({ "query": "テロップ" }));
    assert!(ja_sub["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["name"] == "upsert_subtitle_cue"));

    let ja_sheet = call_ok(&session, 6, "search_tools", json!({ "query": "作画" }));
    assert!(ja_sheet["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["name"] == "set_cel_timesheet"));

    let en_and = call_ok(
        &session,
        7,
        "search_tools",
        json!({ "query": "CLIP KEYER", "category": "keying_tracking" }),
    );
    assert!(en_and["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["name"] == "set_clip_keyer"));

    let limited = call_ok(&session, 8, "search_tools", json!({ "limit": 3 }));
    assert_eq!(limited["returned_count"], 3);
    assert_eq!(limited["truncated"], true);

    let empty_hit = call_ok(
        &session,
        9,
        "search_tools",
        json!({ "query": "zzzz_no_such_operation_999" }),
    );
    assert_eq!(empty_hit["total_matches"], 0);
    assert_eq!(empty_hit["returned_count"], 0);
    assert_eq!(empty_hit["truncated"], false);
    assert_eq!(empty_hit["tools"], json!([]));
    assert!(empty_hit["hint_ja"].is_string());

    for bad_search in [
        json!({ "keyword": "keyer" }),
        json!({ "category": "" }),
        json!({ "category": "   " }),
        json!({ "category": "core" }),
        json!({ "category": "video" }),
        json!({ "category": "unknown_cat" }),
        json!({ "limit": 0 }),
        json!({ "limit": -1 }),
        json!({ "limit": 1.5 }),
        json!({ "limit": 145 }),
        json!({ "limit": "5" }),
        json!({ "query": 123 }),
    ] {
        call_err(&session, 10, "search_tools", bad_search);
    }
    // Huge integer overflowing u64 must also be rejected
    let huge_limit: Value = serde_json::from_str(r#"{"limit": 99999999999999999999}"#).unwrap();
    call_err(&session, 10, "search_tools", huge_limit);

    // Negative synonym-explosion checks (Neon High B3)
    // Before fix, "object" contained "obj" -> expanded to 3d/glb/scene3d and returned add_3d_layer.
    let object_hits = call_ok(
        &session,
        10,
        "search_tools",
        json!({ "query": "object", "limit": 144 }),
    );
    assert!(
        !object_hits["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["name"] == "add_3d_layer"),
        "'object' must not trigger 'obj' -> 3D synonym expansion"
    );
    // Before fix, "duck" was a substring of "ducking" -> expanded to audio/整音 and returned set_track_voice_cleanup.
    let duck_hits = call_ok(
        &session,
        10,
        "search_tools",
        json!({ "query": "duck", "limit": 144 }),
    );
    assert!(
        !duck_hits["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["name"] == "set_track_voice_cleanup"),
        "'duck' must not trigger 'ducking' -> audio/整音 synonym expansion"
    );
    // Before fix, "chrom" was a substring of "chroma" -> expanded to keying_tracking and returned set_clip_motion_tracking.
    let chrom_hits = call_ok(
        &session,
        10,
        "search_tools",
        json!({ "query": "chrom", "limit": 144 }),
    );
    assert!(
        !chrom_hits["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["name"] == "set_clip_motion_tracking"),
        "'chrom' must not trigger 'chroma' -> keying_tracking synonym expansion"
    );

    // Direct tools/call typo suggests meta-tools too
    let (meta_typo_err, _) = call_err(&session, 10, "search_tool", json!({}));
    assert!(
        meta_typo_err.contains("search_tools"),
        "typo 'search_tool' should suggest 'search_tools', got: {meta_typo_err}"
    );

    // --- describe_tool ---
    let batch_desc = call_ok(
        &session,
        11,
        "describe_tool",
        json!({ "names": ["set_clip_keyer", "search_tools", "set_clip_keyer"] }),
    );
    assert_eq!(
        batch_desc["count"], 2,
        "duplicate names must be deduplicated"
    );
    assert_eq!(batch_desc["tools"][0]["name"], "set_clip_keyer");
    assert_eq!(batch_desc["tools"][1]["name"], "search_tools");
    assert_eq!(batch_desc["tools"][1]["is_resident"], true);

    let (partial_err, _) = call_err(
        &session,
        12,
        "describe_tool",
        json!({ "names": ["set_clip_keyer", "set_clip_keyr_typo"] }),
    );
    assert!(
        partial_err.contains("set_clip_keyr_typo") && partial_err.contains("set_clip_keyer"),
        "partial unknown must reject whole batch with closest suggestion: {partial_err}"
    );

    let eleven: Vec<String> = (0..11).map(|_| "set_clip_keyer".to_string()).collect();
    for bad_desc in [
        json!({}),
        json!({ "name": "set_clip_keyer", "names": ["set_clip_keyer"] }),
        json!({ "name": "" }),
        json!({ "name": "   " }),
        json!({ "names": [] }),
        json!({ "names": eleven }),
        json!({ "names": ["set_clip_keyer", 123] }),
        json!({ "tool_name": "set_clip_keyer" }),
    ] {
        call_err(&session, 13, "describe_tool", bad_desc);
    }

    // --- call_tool strict guards & recursion ---
    let stray_sht = dir.path("should_not_exist.sht");
    call_err(
        &session,
        14,
        "call_tool",
        json!({ "name": "create_project", "arguments": { "project_path": stray_sht.to_string_lossy(), "name": "Bad", "unknown_x": 1 } }),
    );
    assert!(
        !stray_sht.exists(),
        "failed create_project must not leave stray .sht"
    );

    for meta_name in ["call_tool", "search_tools", "describe_tool"] {
        let (err, _) = call_err(
            &session,
            15,
            "call_tool",
            json!({ "name": meta_name, "arguments": {} }),
        );
        assert!(
            err.contains("再帰"),
            "recursion guard must reject '{meta_name}': {err}"
        );
    }

    for bad_call in [
        json!({ "name": "inspect_project", "args": {} }),
        json!({ "name": "   " }),
        json!({ "name": "set_clip_keyr_typo", "arguments": {} }),
        json!({ "name": "inspect_project", "arguments": Value::Null }),
        json!({ "name": "inspect_project", "arguments": [] }),
        json!({ "name": "inspect_project", "arguments": "bad" }),
    ] {
        call_err(&session, 16, "call_tool", bad_call);
    }

    // --- Real call_tool workflow + Undo/Redo session sharing + batch_edit guard ---
    call_ok(
        &session,
        20,
        "call_tool",
        json!({
            "name": "create_project",
            "arguments": { "project_path": project_path, "name": "PD Flow", "width": 160, "height": 90, "fps": 24 }
        }),
    );
    call_ok(
        &session,
        21,
        "call_tool",
        json!({
            "name": "add_media_assets",
            "arguments": { "project_path": project_path, "paths": [png.to_string_lossy()] }
        }),
    );
    call_ok(
        &session,
        22,
        "call_tool",
        json!({
            "name": "add_timeline_clip",
            "arguments": {
                "project_path": project_path,
                "track_id": "v1",
                "id": "c1",
                "name": "Green Clip",
                "source_path": png.to_string_lossy(),
                "start_ms": 0,
                "duration_ms": 1000
            }
        }),
    );
    call_ok(
        &session,
        23,
        "call_tool",
        json!({
            "name": "set_clip_keyer",
            "arguments": {
                "project_path": project_path,
                "clip_id": "c1",
                "mode": "chroma",
                "key_color_hex": "#00dc00",
                "similarity": 0.45
            }
        }),
    );
    call_ok(
        &session,
        24,
        "call_tool",
        json!({
            "name": "render_timeline_frame",
            "arguments": {
                "project_path": project_path,
                "time_ms": 500,
                "output_path": frame_png.to_string_lossy()
            }
        }),
    );
    assert!(frame_png.is_file());

    let before_bytes = fs::read(&project_path).expect("read .sht");
    for meta_step in ["batch_edit", "call_tool", "search_tools", "describe_tool"] {
        for dry_run in [true, false] {
            call_err(
                &session,
                25,
                "batch_edit",
                json!({
                    "project_path": project_path,
                    "dry_run": dry_run,
                    "steps": [{ "tool": meta_step, "arguments": {} }]
                }),
            );
            call_err(
                &session,
                26,
                "call_tool",
                json!({
                    "name": "batch_edit",
                    "arguments": {
                        "project_path": project_path,
                        "dry_run": dry_run,
                        "steps": [{ "tool": meta_step, "arguments": {} }]
                    }
                }),
            );
        }
    }
    assert_eq!(
        fs::read(&project_path).expect("read .sht after guard"),
        before_bytes
    );

    // call_tool("batch_edit") rollback parity with structuredContent
    let (_rb_err, rb_structured) = call_err(
        &session,
        27,
        "call_tool",
        json!({
            "name": "batch_edit",
            "arguments": {
                "project_path": project_path,
                "stop_on_error": true,
                "steps": [
                    { "tool": "add_layer", "arguments": { "name": "Temp Layer", "kind": "solid_fill", "fill_hex": "#ff0000" } },
                    { "tool": "set_clip_keyer", "arguments": { "clip_id": "missing_clip_xyz", "mode": "chroma", "key_color_hex": "#00ff00" } }
                ]
            }
        }),
    );
    assert_eq!(rb_structured["committed"], false);
    assert_eq!(rb_structured["rolled_back"], true);
    assert_eq!(rb_structured["failed_step_index"], 1);
    assert_eq!(rb_structured["failed_tool"], "set_clip_keyer");
    assert_eq!(
        fs::read(&project_path).expect("read .sht after rollback"),
        before_bytes
    );

    // Direct tools/call edit -> call_tool undo_project shares the same session
    let after_direct_add = call_ok(
        &session,
        28,
        "add_layer",
        json!({ "project_path": project_path, "name": "Direct Layer", "kind": "solid_fill", "fill_hex": "#112233" }),
    );
    let count_with_layer = after_direct_add["project"]["layers"]
        .as_array()
        .unwrap()
        .len();
    let after_call_undo = call_ok(
        &session,
        29,
        "call_tool",
        json!({ "name": "undo_project", "arguments": { "project_path": project_path } }),
    );
    assert_eq!(
        after_call_undo["project"]["layers"]
            .as_array()
            .unwrap()
            .len(),
        count_with_layer - 1
    );
}

#[test]
fn scenario_3_backward_compatibility_direct_non_resident_calls_in_compact_mode() {
    let dir = ScratchDir::new("compat");
    let project_path = dir.path_str("compat.sht");
    let png = dir.path("clip.png");
    write_green_png(&png);

    let app = ShitateyaApp::with_in_memory_presets();
    let session = McpSession::new(&app);

    call_ok(
        &session,
        1,
        "create_project",
        json!({ "project_path": project_path, "name": "Compat", "width": 160, "height": 90, "fps": 24 }),
    );
    call_ok(
        &session,
        2,
        "add_media_assets",
        json!({ "project_path": project_path, "paths": [png.to_string_lossy()] }),
    );
    call_ok(
        &session,
        3,
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "id": "c_compat",
            "name": "Compat Clip",
            "source_path": png.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 1000
        }),
    );

    // Non-resident tools work directly via tools/call in compact mode
    call_ok(
        &session,
        4,
        "set_clip_keyer",
        json!({ "project_path": project_path, "clip_id": "c_compat", "mode": "chroma", "key_color_hex": "#00dc00" }),
    );
    call_ok(
        &session,
        5,
        "set_clip_advanced_color",
        json!({ "project_path": project_path, "clip_id": "c_compat", "film_look": { "enabled": true, "warmth": 0.25 } }),
    );
    call_ok(
        &session,
        6,
        "set_cel_timesheet",
        json!({
            "project_path": project_path,
            "timesheet": {
                "fps": 24,
                "total_frames": 24,
                "layers": [{
                    "id": "A",
                    "name": "A",
                    "z_order": 0,
                    "cells": { "1": png.to_string_lossy() },
                    "exposures": [{ "start_frame": 0, "duration_frames": 24, "cell_key": "1", "hold": true }]
                }]
            }
        }),
    );

    // batch_edit dry_run in compact mode validates against all 144 tools
    let dry = call_ok(
        &session,
        7,
        "batch_edit",
        json!({
            "project_path": project_path,
            "dry_run": true,
            "steps": [
                { "tool": "set_clip_keyer", "arguments": { "clip_id": "c_compat", "mode": "luma" } }
            ]
        }),
    );
    assert_eq!(dry["valid"], true);

    // Meta-tools work directly in full & toolset modes too
    let toolset_session = McpSession::with_exposure(
        &app,
        McpToolExposureConfig::with_toolsets("color").expect("valid toolset"),
    );
    let ts_search = call_ok(
        &toolset_session,
        8,
        "search_tools",
        json!({ "category": "color" }),
    );
    assert_eq!(ts_search["total_matches"], 8);
}

#[test]
fn scenario_4_cli_exposure_flags_toolsets_and_env_precedence() {
    let list_req = vec![json!({"jsonrpc":"2.0","id":1,"method":"tools/list"})];

    // full (both forms)
    for args in [
        &["--tool-exposure", "full"][..],
        &["--tool-exposure=full"][..],
    ] {
        let (out, lines) = run_mcp_stdio(args, &[], &list_req);
        assert_eq!(out.status.code(), Some(0));
        let resp: Value = serde_json::from_str(&lines[0]).unwrap();
        assert_eq!(resp["result"]["tools"].as_array().unwrap().len(), 147);
    }

    // --toolset core,color = 3 meta + 7 core + 8 color = 18
    for args in [
        &["--toolset", "core,color"][..],
        &["--toolset=core,color"][..],
    ] {
        let (out, lines) = run_mcp_stdio(args, &[], &list_req);
        assert_eq!(out.status.code(), Some(0));
        let resp: Value = serde_json::from_str(&lines[0]).unwrap();
        assert_eq!(resp["result"]["tools"].as_array().unwrap().len(), 18);
    }

    // --toolset core,video = 3 meta + 7 core + 33 timeline = 43
    let (out, lines) = run_mcp_stdio(&["--toolset", "core,video"], &[], &list_req);
    assert_eq!(out.status.code(), Some(0));
    let resp: Value = serde_json::from_str(&lines[0]).unwrap();
    assert_eq!(resp["result"]["tools"].as_array().unwrap().len(), 43);

    // Env fallback + CLI precedence (including invalid env overridden by valid CLI)
    let (env_full_out, env_full_lines) =
        run_mcp_stdio(&[], &[("SHITATEYA_MCP_TOOL_EXPOSURE", "FULL")], &list_req);
    assert_eq!(env_full_out.status.code(), Some(0));
    let resp: Value = serde_json::from_str(&env_full_lines[0]).unwrap();
    assert_eq!(resp["result"]["tools"].as_array().unwrap().len(), 147);

    let (env_blank_out, env_blank_lines) =
        run_mcp_stdio(&[], &[("SHITATEYA_MCP_TOOL_EXPOSURE", "   ")], &list_req);
    assert_eq!(env_blank_out.status.code(), Some(0));
    let resp: Value = serde_json::from_str(&env_blank_lines[0]).unwrap();
    assert_eq!(resp["result"]["tools"].as_array().unwrap().len(), 10);

    let (override_out, override_lines) = run_mcp_stdio(
        &["--tool-exposure", "compact"],
        &[("SHITATEYA_MCP_TOOL_EXPOSURE", "full")],
        &list_req,
    );
    assert_eq!(override_out.status.code(), Some(0));
    let resp: Value = serde_json::from_str(&override_lines[0]).unwrap();
    assert_eq!(resp["result"]["tools"].as_array().unwrap().len(), 10);

    let (override_bad_out, override_bad_lines) = run_mcp_stdio(
        &["--tool-exposure", "compact"],
        &[("SHITATEYA_MCP_TOOL_EXPOSURE", "invalid_env")],
        &list_req,
    );
    assert_eq!(override_bad_out.status.code(), Some(0));
    let resp: Value = serde_json::from_str(&override_bad_lines[0]).unwrap();
    assert_eq!(resp["result"]["tools"].as_array().unwrap().len(), 10);

    let (env_vs_ts_out, env_vs_ts_lines) = run_mcp_stdio(
        &["--toolset", "color"],
        &[("SHITATEYA_MCP_TOOL_EXPOSURE", "full")],
        &list_req,
    );
    assert_eq!(env_vs_ts_out.status.code(), Some(0));
    let resp: Value = serde_json::from_str(&env_vs_ts_lines[0]).unwrap();
    assert_eq!(resp["result"]["tools"].as_array().unwrap().len(), 11);

    // Invalid invocations exit 2
    for (args, env_vars) in [
        (&[][..], &[("SHITATEYA_MCP_TOOL_EXPOSURE", "invalid")][..]),
        (
            &["--tool-exposure", "full", "--toolset", "color"][..],
            &[][..],
        ),
        (&["--toolset", ""][..], &[][..]),
        (&["--toolset", "color,"][..], &[][..]),
        (&["--toolset", "color,unknown"][..], &[][..]),
        (&["--tool-exposure", "bogus"][..], &[][..]),
        (&["--tool-exposure"][..], &[][..]),
        (&["--tool-exposure", "--toolset", "color"][..], &[][..]),
        (&["--tool-exposure", "--help"][..], &[][..]),
        (&["--toolset"][..], &[][..]),
        (&["--toolset", "--tool-exposure", "full"][..], &[][..]),
        (&["--unknown-flag"][..], &[][..]),
        (&["demo.sht"][..], &[][..]),
    ] {
        let (bad_out, _) = run_mcp_stdio(args, env_vars, &[]);
        assert_eq!(
            bad_out.status.code(),
            Some(2),
            "expected exit 2 for args={args:?} env={env_vars:?}, got {:?} stderr={}",
            bad_out.status.code(),
            String::from_utf8_lossy(&bad_out.stderr)
        );
    }

    for help_flag in ["--help", "-h"] {
        let (help_out, _) = run_mcp_stdio(&[help_flag], &[], &[]);
        assert_eq!(help_out.status.code(), Some(0));
        assert!(String::from_utf8_lossy(&help_out.stdout).contains("--tool-exposure"));
    }
}

#[test]
fn scenario_5_zero_token_cli_discovery_list_ops_and_describe_op() {
    let info_out = run_cli(&["info"]);
    assert_eq!(info_out.status.code(), Some(0));
    let info: Value = serde_json::from_slice(&info_out.stdout).expect("parse cli info");
    let cmds = info["commands"].as_array().expect("commands");
    assert!(cmds.iter().any(|c| c == "list-ops"));
    assert!(cmds.iter().any(|c| c == "describe-op"));

    // Legacy cli tools retains 144 items with snake_case input_schema
    let tools_out = run_cli(&["tools"]);
    assert_eq!(tools_out.status.code(), Some(0));
    let legacy_tools: Vec<Value> = serde_json::from_slice(&tools_out.stdout).expect("cli tools");
    assert_eq!(legacy_tools.len(), 144);
    assert!(legacy_tools[0].get("input_schema").is_some());

    // list-ops full catalog (no truncation, no meta-tools)
    let list_json_out = run_cli(&["list-ops", "--json"]);
    assert_eq!(list_json_out.status.code(), Some(0));
    let list_json: Value = serde_json::from_slice(&list_json_out.stdout).expect("list-ops json");
    assert_eq!(list_json["total_catalog_count"], 144);
    assert_eq!(list_json["returned_count"], 144);
    assert_eq!(list_json["truncated"], false);
    assert!(list_json["tools"]
        .as_array()
        .unwrap()
        .iter()
        .all(|t| !DISCOVERY_META_TOOL_NAMES.contains(&t["name"].as_str().unwrap_or(""))));

    let list_text_out = run_cli(&[
        "list-ops",
        "--category",
        "color",
        "--query",
        "グレーディング",
    ]);
    assert_eq!(list_text_out.status.code(), Some(0));
    let list_text = String::from_utf8_lossy(&list_text_out.stdout);
    assert!(list_text.contains("set_clip_advanced_color"));

    let zero_out = run_cli(&["list-ops", "--query", "zzz_no_match_xyz", "--json"]);
    assert_eq!(zero_out.status.code(), Some(0));
    let zero_json: Value = serde_json::from_slice(&zero_out.stdout).unwrap();
    assert_eq!(zero_json["total_matches"], 0);
    assert_eq!(zero_json["tools"], json!([]));

    // describe-op text & --json (camelCase inputSchema)
    let desc_json_out = run_cli(&["describe-op", "set_clip_keyer", "--json"]);
    assert_eq!(desc_json_out.status.code(), Some(0));
    let desc_json: Value = serde_json::from_slice(&desc_json_out.stdout).unwrap();
    assert_eq!(desc_json["name"], "set_clip_keyer");
    assert_eq!(desc_json["category"], "keying_tracking");
    assert!(desc_json.get("inputSchema").is_some());
    assert!(desc_json.get("accepted_keys").is_some());

    let desc_text_out = run_cli(&["describe-op", "set_clip_keyer"]);
    assert_eq!(desc_text_out.status.code(), Some(0));
    let desc_text = String::from_utf8_lossy(&desc_text_out.stdout);
    assert!(desc_text.contains("操作名: set_clip_keyer") && desc_text.contains("inputSchema:"));

    // Errors with --json write strictly to stderr with empty stdout and exit 2
    for bad_args in [
        &["list-ops", "--category", "", "--json"][..],
        &["list-ops", "--category=", "--json"][..],
        &["list-ops", "--category", "nope", "--json"][..],
        &["list-ops", "--category", "--json"][..],
        &["list-ops", "--category", "--query", "keyer"][..],
        &["list-ops", "--query", "--json"][..],
        &["list-ops", "--query", "--category", "color"][..],
        &["list-ops", "--bogus"][..],
        &["list-ops", "--category"][..],
        &["list-ops", "extra"][..],
        &["describe-op", "unknown_op_xyz", "--json"][..],
        &["describe-op", "search_tools", "--json"][..],
        &["describe-op"][..],
        &["describe-op", "set_clip_keyer", "extra"][..],
        &["describe-op", "set_clip_keyer", "--bogus"][..],
    ] {
        let out = run_cli(bad_args);
        assert_eq!(
            out.status.code(),
            Some(2),
            "expected exit 2 for cli {bad_args:?}, got {:?}",
            out.status.code()
        );
        assert!(
            out.stdout.is_empty(),
            "stdout must be empty on error for {bad_args:?}"
        );
        assert!(
            !out.stderr.is_empty(),
            "stderr must describe error for {bad_args:?}"
        );
    }

    for help_args in [&["list-ops", "--help"][..], &["describe-op", "-h"][..]] {
        let out = run_cli(help_args);
        assert_eq!(out.status.code(), Some(0));
    }
}
