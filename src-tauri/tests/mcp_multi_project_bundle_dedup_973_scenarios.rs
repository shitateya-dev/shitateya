//! 利用者シナリオ 7: CLI・MCP 経由の複数案一式バンドル・単体取り出し・段階的発見（#973 第 1 段階）

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{Rgba, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::{CanvasSpec, LayerKind};
use shitateya_lib::headless::McpSession;

static CLI_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = CLI_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_bundle_cli_973_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create temp dir");
        Self { root }
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn write_png(path: &Path, rgba: [u8; 4], seed: u8) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    let mut img = RgbaImage::new(24, 24);
    for (x, y, px) in img.enumerate_pixels_mut() {
        let d = ((x + y + u32::from(seed)) & 7) as u8;
        *px = Rgba([
            rgba[0].saturating_add(d),
            rgba[1].saturating_sub(d),
            rgba[2],
            rgba[3],
        ]);
    }
    img.save(path).unwrap();
}

fn run_cli(args: &[&str]) -> Output {
    let bin = env!("CARGO_BIN_EXE_shitateya");
    Command::new(bin).arg("cli").args(args).output().unwrap()
}

fn call_mcp_ok(session: &McpSession<'_>, id: u64, name: &str, arguments: Value) -> Value {
    let req = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "tools/call",
        "params": {
            "name": name,
            "arguments": arguments,
        }
    });
    let resp = session.handle_line(&req.to_string()).expect("mcp response");
    assert!(
        !resp["result"]["isError"].as_bool().unwrap_or(false),
        "tool {name} returned error: {resp}"
    );
    let text = resp["result"]["content"][0]["text"]
        .as_str()
        .expect("content text");
    serde_json::from_str(text).expect("tool JSON text")
}

#[test]
fn scenario_7_cli_and_mcp_bundle_extract_and_discovery() {
    let td = TempDir::new("s7");
    let app = ShitateyaApp::new();

    let shared_bg = td.root.join("src/bg.png");
    let unique_a = td.root.join("src/hand_a.png");
    let secret = td.root.join("src/secret.png");
    write_png(&shared_bg, [30, 50, 90, 255], 1);
    write_png(&unique_a, [200, 60, 60, 255], 2);
    write_png(&secret, [160, 140, 40, 255], 3);

    let sht_a = td.root.join("src/plan_a.sht");
    let sht_b = td.root.join("src/plan_b.sht");
    for (name, sht, imgs) in [
        ("Plan A", &sht_a, vec![&shared_bg, &unique_a, &secret]),
        ("Plan B", &sht_b, vec![&shared_bg]),
    ] {
        let created = app
            .create_project(
                name.to_string(),
                CanvasSpec {
                    width: 64,
                    height: 64,
                    fps: 30,
                    background_hex: "#141518".to_string(),
                },
                "test",
            )
            .unwrap();
        let pid = created.document.id;
        let paths: Vec<String> = imgs
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        app.add_media_assets(&pid, &paths, "test").unwrap();
        for (i, p) in imgs.iter().enumerate() {
            app.add_layer(
                &pid,
                format!("layer_{i}"),
                LayerKind::Image,
                Some(p.to_string_lossy().into_owned()),
                "test",
            )
            .unwrap();
        }
        app.save_project_to_path(&pid, &sht.to_string_lossy())
            .unwrap();
    }

    // 1. cli info に新サブコマンドが含まれる
    let info_out = run_cli(&["info"]);
    assert_eq!(info_out.status.code(), Some(0));
    let info_json: Value = serde_json::from_slice(&info_out.stdout).unwrap();
    let cmds = info_json["commands"].as_array().unwrap();
    assert!(cmds.iter().any(|c| c == "bundle-projects"));
    assert!(cmds.iter().any(|c| c == "extract-bundle-project"));

    // 2. CLI 引数不足・重複フラグは終了コード 2
    let bad_cli = run_cli(&["bundle-projects"]);
    assert_eq!(bad_cli.status.code(), Some(2));
    let bad_extract = run_cli(&["extract-bundle-project", "--output", "x"]);
    assert_eq!(bad_extract.status.code(), Some(2));
    let dup_flag = run_cli(&[
        "bundle-projects",
        "--output",
        "a",
        "--output",
        "b",
        "--projects",
        sht_a.to_str().unwrap(),
    ]);
    assert_eq!(dup_flag.status.code(), Some(2));
    let dup_proj_flag = run_cli(&[
        "extract-bundle-project",
        "--project",
        "a.sht",
        "--project",
        "b.sht",
        "--output",
        "out",
    ]);
    assert_eq!(dup_proj_flag.status.code(), Some(2));

    // 3. CLI bundle-projects 実行（再配布不可除外付き）
    let cli_bundle_dir = td.root.join("cli_bundle");
    let bundle_out = run_cli(&[
        "bundle-projects",
        "--output",
        cli_bundle_dir.to_str().unwrap(),
        "--projects",
        sht_a.to_str().unwrap(),
        sht_b.to_str().unwrap(),
        "--exclude-non-redistributable",
        secret.to_str().unwrap(),
    ]);
    assert_eq!(
        bundle_out.status.code(),
        Some(0),
        "stderr: {}",
        String::from_utf8_lossy(&bundle_out.stderr)
    );
    let report: Value = serde_json::from_slice(&bundle_out.stdout).unwrap();
    assert_eq!(report["unique_shared_assets"], 2);
    assert_eq!(report["total_asset_references"], 3);
    assert_eq!(report["deduplicated_reference_count"], 1);
    assert_eq!(report["savings_kind"], "lossless_deduplication");
    assert_eq!(
        report["excluded_non_redistributable"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    // 4. 既存非空出力先への CLI 実行は非 0 終了
    let dup_out = run_cli(&[
        "bundle-projects",
        "--output",
        cli_bundle_dir.to_str().unwrap(),
        "--projects",
        sht_a.to_str().unwrap(),
    ]);
    assert_ne!(dup_out.status.code(), Some(0));

    // 5. CLI extract-bundle-project 実行
    let bundled_a = report["bundled_projects"][0]["bundled_project_path"]
        .as_str()
        .unwrap();
    let cli_extract_dir = td.root.join("cli_extract");
    let extract_out = run_cli(&[
        "extract-bundle-project",
        "--project",
        bundled_a,
        "--output",
        cli_extract_dir.to_str().unwrap(),
    ]);
    assert_eq!(
        extract_out.status.code(),
        Some(0),
        "stderr: {}",
        String::from_utf8_lossy(&extract_out.stderr)
    );
    let ext_report: Value = serde_json::from_slice(&extract_out.stdout).unwrap();
    assert!(Path::new(ext_report["extracted_project_path"].as_str().unwrap()).is_file());
    assert_eq!(
        ext_report["excluded_non_redistributable"]
            .as_array()
            .unwrap()
            .len(),
        1,
        "CLI --exclude-non-redistributable must persist onto bundled MediaAsset so extract-bundle-project also refuses to copy it"
    );
    let ext_assets_dir = Path::new(ext_report["assets_dir"].as_str().unwrap());
    assert!(!ext_assets_dir.join("secret.png").exists());

    // 6. MCP 段階的発見（search_tools / describe_tool / call_tool）と直接呼び出し
    let mcp_app = ShitateyaApp::with_in_memory_presets();
    let session = McpSession::new(&mcp_app);

    let search = call_mcp_ok(&session, 1, "search_tools", json!({ "query": "bundle" }));
    let names: Vec<&str> = search["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(names.contains(&"bundle_projects"), "got {names:?}");
    assert!(names.contains(&"extract_bundle_project"), "got {names:?}");

    let desc = call_mcp_ok(
        &session,
        2,
        "describe_tool",
        json!({ "names": ["bundle_projects", "extract_bundle_project"] }),
    );
    assert_eq!(desc["tools"].as_array().unwrap().len(), 2);

    let mcp_bundle_dir = td.root.join("mcp_bundle");
    let mcp_bundle = call_mcp_ok(
        &session,
        3,
        "call_tool",
        json!({
            "name": "bundle_projects",
            "arguments": {
                "project_files": [sht_a, sht_b],
                "output_dir": mcp_bundle_dir,
                "excluded_non_redistributable_paths": [secret]
            }
        }),
    );
    assert_eq!(mcp_bundle["unique_shared_assets"], 2);
    assert_eq!(mcp_bundle["savings_kind"], "lossless_deduplication");

    let mcp_bundled_b = mcp_bundle["bundled_projects"][1]["bundled_project_path"]
        .as_str()
        .unwrap();
    let mcp_extract_dir = td.root.join("mcp_extract");
    let mcp_ext = call_mcp_ok(
        &session,
        4,
        "extract_bundle_project",
        json!({
            "bundled_project_path": mcp_bundled_b,
            "output_dir": mcp_extract_dir
        }),
    );
    assert!(Path::new(mcp_ext["extracted_project_path"].as_str().unwrap()).is_file());

    // 7. 元フォルダ削除＋別 CWD から実 CLI で欠損 0 件を確認
    let other_cwd = td.root.join("other_cwd");
    fs::create_dir_all(&other_cwd).unwrap();
    fs::remove_dir_all(td.root.join("src")).unwrap();
    let bin = env!("CARGO_BIN_EXE_shitateya");
    let iso_out = Command::new(bin)
        .current_dir(&other_cwd)
        .args(["cli", "apply", mcp_bundled_b, "list_missing_assets"])
        .output()
        .unwrap();
    assert_eq!(
        iso_out.status.code(),
        Some(0),
        "stderr: {}",
        String::from_utf8_lossy(&iso_out.stderr)
    );
    let iso_json: Value = serde_json::from_slice(&iso_out.stdout).unwrap();
    assert_eq!(iso_json["missing_count"], 0);
}
