use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_lib::headless::McpSession;

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(label: &str) -> Self {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_mcp_rollback_909_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp test dir");
        Self(dir)
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    fn path_str(&self, name: &str) -> String {
        self.path(name).to_string_lossy().to_string()
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn call_raw(session: &McpSession<'_>, id: u32, name: &str, args: Value) -> Value {
    let req = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "tools/call",
        "params": { "name": name, "arguments": args }
    });
    session
        .handle_line(&req.to_string())
        .expect("MCP tools/call responds")
}

fn call_ok(session: &McpSession<'_>, id: u32, name: &str, args: Value) -> Value {
    let resp = call_raw(session, id, name, args);
    assert_eq!(
        resp["result"]["isError"], false,
        "MCP tool '{name}' failed unexpectedly: {resp}"
    );
    resp["result"]["structuredContent"].clone()
}

fn find_rollback_tmp_files(dir: &Path, ignore_name: Option<&str>) -> Vec<String> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if ignore_name == Some(name.as_str()) {
            continue;
        }
        if name.contains(".shitateya-rollback-") {
            found.push(name);
        }
    }
    found.sort();
    found
}

#[test]
fn headless_batch_rollback_avoids_legacy_tmp_collision_and_leaves_no_temp_files() {
    let ws = TempDirGuard::new("collision");
    let app = ShitateyaApp::with_in_memory_presets();
    let session = McpSession::new(&app);

    let proj_path = ws.path("demo.sht");
    let proj_str = ws.path_str("demo.sht");
    let _created = call_ok(
        &session,
        1,
        "create_project",
        json!({
            "project_path": proj_str,
            "name": "巻き戻し検証",
            "width": 320,
            "height": 180,
            "fps": 24,
        }),
    );

    let before_bytes = fs::read(&proj_path).expect("read baseline project bytes");
    let legacy_tmp_name = format!(".demo.sht.shitateya-rollback-{}", std::process::id());
    fs::create_dir_all(ws.path(&legacy_tmp_name)).expect("create blocking legacy tmp dir");

    // 1. 1手目で変更して保存し、2手目で失敗させてロールバックを起こす
    let fail_batch = json!({
        "project_path": proj_str,
        "stop_on_error": true,
        "steps": [
            {
                "tool": "add_shape_layer",
                "arguments": {
                    "name": "一時図形",
                    "kind": "rectangle",
                    "fill_hex": "#ff0000"
                }
            },
            {
                "tool": "remove_layer",
                "arguments": {
                    "layer_id": "non_existent_layer_for_rollback_test"
                }
            }
        ]
    });

    let resp1 = call_raw(&session, 2, "batch_edit", fail_batch.clone());
    let after1_bytes = fs::read(&proj_path).expect("read project after rollback 1");
    let bytes_match_1 = after1_bytes == before_bytes;
    let leftovers_1 = find_rollback_tmp_files(&ws.0, Some(&legacy_tmp_name));
    println!(
        "SCENARIO1_ROLLBACK is_error={} bytes_match={bytes_match_1} leftovers={leftovers_1:?} resp_err={}",
        resp1["result"]["isError"],
        resp1["result"]["content"][0]["text"]
    );
    assert_eq!(
        resp1["result"]["isError"], true,
        "batch_edit must fail at step 2"
    );
    assert!(
        resp1["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or("")
            .contains("non_existent_layer_for_rollback_test"),
        "step 1 must succeed and failure must occur at step 2 so rollback actually runs: {resp1}"
    );
    assert!(
        bytes_match_1,
        "project file must be restored byte-for-byte even when legacy rollback dir exists"
    );
    assert!(
        leftovers_1.is_empty(),
        "no new rollback temp files must remain: {leftovers_1:?}"
    );

    // 2. 繰り返し巻き戻しを実行しても変更前バイト列を保ち一時ファイルが残らないこと
    let resp2 = call_raw(&session, 3, "batch_edit", fail_batch);
    let after2_bytes = fs::read(&proj_path).expect("read project after rollback 2");
    let bytes_match_2 = after2_bytes == before_bytes;
    let leftovers_2 = find_rollback_tmp_files(&ws.0, Some(&legacy_tmp_name));
    println!(
        "SCENARIO2_REPEAT is_error={} bytes_match={bytes_match_2} leftovers={leftovers_2:?}",
        resp2["result"]["isError"]
    );
    assert_eq!(resp2["result"]["isError"], true);
    assert!(
        bytes_match_2,
        "repeated rollback must preserve original bytes"
    );
    assert!(leftovers_2.is_empty());
}
