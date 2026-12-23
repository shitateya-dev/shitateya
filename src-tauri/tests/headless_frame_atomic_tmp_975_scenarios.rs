use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_lib::headless::McpSession;

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct DirGuard(PathBuf);

impl Drop for DirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct FileGuard(PathBuf);

impl Drop for FileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn create_isolated_test_dir(tag: &str) -> DirGuard {
    let pid = std::process::id();
    for _ in 0..100 {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("shitateya_test_975_{tag}_{pid}_{seq}"));
        match fs::create_dir(&dir) {
            Ok(()) => return DirGuard(dir),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => panic!("failed to create test dir {}: {err}", dir.display()),
        }
    }
    panic!("exhausted isolated test dir attempts");
}

fn list_tmp_files(dir: &Path, marker: &str) -> Vec<String> {
    let mut found = Vec::new();
    for entry in fs::read_dir(dir).expect("read dir").flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.contains(marker) {
            found.push(name);
        }
    }
    found.sort();
    found
}

fn mcp_call(session: &mut McpSession<'_>, id: u32, name: &str, args: Value) -> Value {
    let req = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "tools/call",
        "params": {
            "name": name,
            "arguments": args,
        }
    });
    session
        .handle_line(&serde_json::to_string(&req).expect("serialize"))
        .expect("mcp response")
}

fn is_error_response(resp: &Value) -> bool {
    resp.get("error").is_some()
        || resp
            .pointer("/result/isError")
            .and_then(Value::as_bool)
            .unwrap_or(false)
}

#[test]
fn headless_render_timeline_frame_rejects_invalid_and_replaces_atomically_975() {
    let ws = create_isolated_test_dir("ws");
    let pid = std::process::id();
    let proj_1 = ws.0.join("proj1.sht");
    let proj_2 = ws.0.join("proj2.sht");

    let app = ShitateyaApp::with_in_memory_presets();
    let mut session = McpSession::new(&app);

    let r1 = mcp_call(
        &mut session,
        1,
        "create_project",
        json!({
            "project_path": proj_1.to_string_lossy(),
            "name": "FrameAtomicV1",
            "width": 64,
            "height": 64,
            "fps": 4,
            "background_hex": "#204060"
        }),
    );
    assert!(!is_error_response(&r1), "create proj1 failed: {r1}");

    let r2 = mcp_call(
        &mut session,
        2,
        "create_project",
        json!({
            "project_path": proj_2.to_string_lossy(),
            "name": "FrameAtomicV2",
            "width": 64,
            "height": 64,
            "fps": 4,
            "background_hex": "#d04020"
        }),
    );
    assert!(!is_error_response(&r2), "create proj2 failed: {r2}");

    // 1. 空白のみ・既存フォルダ指定は余計な一時ファイルを作らずエラー拒否
    let _ws_file_guard = FileGuard(PathBuf::from("   "));
    let blank_resp = mcp_call(
        &mut session,
        3,
        "render_timeline_frame",
        json!({
            "project_path": proj_1.to_string_lossy(),
            "frame_index": 0,
            "output_path": "   "
        }),
    );
    assert!(
        is_error_response(&blank_resp),
        "whitespace-only output_path must be rejected: {blank_resp}"
    );

    let existing_dir = ws.0.join("existing_dir");
    fs::create_dir_all(&existing_dir).expect("create existing_dir");
    let dir_resp = mcp_call(
        &mut session,
        4,
        "render_timeline_frame",
        json!({
            "project_path": proj_1.to_string_lossy(),
            "frame_index": 0,
            "output_path": existing_dir.to_string_lossy()
        }),
    );
    assert!(
        is_error_response(&dir_resp),
        "directory output_path must be rejected: {dir_resp}"
    );
    assert!(list_tmp_files(&ws.0, ".shitateya-tmp-").is_empty());

    // 2. 既存1コマ画像の書き出し直しで旧スナップショット（ハードリンク）が1バイトも変わらない
    let out_dir = ws.0.join("out_snap");
    fs::create_dir_all(&out_dir).expect("create out_snap");
    let target_png = out_dir.join("frame.png");
    let out_1 = mcp_call(
        &mut session,
        5,
        "render_timeline_frame",
        json!({
            "project_path": proj_1.to_string_lossy(),
            "frame_index": 0,
            "output_path": target_png.to_string_lossy()
        }),
    );
    assert!(!is_error_response(&out_1), "render v1 failed: {out_1}");
    let v1_bytes = fs::read(&target_png).expect("read v1 png");
    let snap_png = out_dir.join("snapshot_prev.png");
    fs::hard_link(&target_png, &snap_png).expect("hard link snapshot");

    let out_2 = mcp_call(
        &mut session,
        6,
        "render_timeline_frame",
        json!({
            "project_path": proj_2.to_string_lossy(),
            "frame_index": 0,
            "output_path": target_png.to_string_lossy()
        }),
    );
    assert!(!is_error_response(&out_2), "render v2 failed: {out_2}");
    let v2_bytes = fs::read(&target_png).expect("read v2 png");
    assert_ne!(v1_bytes, v2_bytes, "v2 must produce distinct PNG bytes");
    assert_eq!(
        fs::read(&snap_png).expect("read snapshot after overwrite"),
        v1_bytes,
        "atomic rename must preserve previous hard-linked snapshot intact"
    );
    assert!(list_tmp_files(&out_dir, ".shitateya-tmp-").is_empty());

    // 3. 候補と同名の一時ファイルが事前配置されていても上書き・削除せず完了
    let col_dir = ws.0.join("out_collision");
    fs::create_dir_all(&col_dir).expect("create out_collision");
    let col_png = col_dir.join("safe.png");
    let foreign_bytes = b"FOREIGN_HEADLESS_FRAME_TEMP";
    let mut precreated_tmps = Vec::new();
    for seq in 0..=5u64 {
        let name = format!(".safe.png.shitateya-tmp-{pid}-{seq}.png");
        fs::write(col_dir.join(&name), foreign_bytes).expect("write foreign tmp");
        precreated_tmps.push(name);
    }
    precreated_tmps.sort();

    let out_3 = mcp_call(
        &mut session,
        7,
        "render_timeline_frame",
        json!({
            "project_path": proj_2.to_string_lossy(),
            "frame_index": 0,
            "output_path": col_png.to_string_lossy()
        }),
    );
    assert!(
        !is_error_response(&out_3),
        "collision render failed: {out_3}"
    );
    assert!(fs::read(&col_png)
        .expect("read col png")
        .starts_with(b"\x89PNG\r\n\x1a\n"));
    assert_eq!(list_tmp_files(&col_dir, ".shitateya-tmp-"), precreated_tmps);
    for name in &precreated_tmps {
        assert_eq!(
            fs::read(col_dir.join(name)).expect("read foreign tmp"),
            foreign_bytes
        );
    }
}
