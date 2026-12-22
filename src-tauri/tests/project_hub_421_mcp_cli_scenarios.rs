//! 利用者シナリオ: 自動化（MCP / CLI）で保存先を指定せずに作った 6 件の広告案が
//! 画面と同じ既定の保存先に並び、「プロジェクトを開く」から見分けて選べる（Issue #421）

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::hub::ProjectSourceKind;
use shitateya_lib::headless::McpSession;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_issue421_mcp_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create scratch dir");
        Self(dir)
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.0.join(rel)
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn scenario_mcp_six_ad_proposals_without_explicit_dir_appear_in_project_hub() {
    let root = ScratchDir::new("six_ads_mcp");
    let config_path = root.path("config/project_hub.json");
    let default_dir = root.path("default_projects");

    let app = ShitateyaApp::with_in_memory_presets()
        .with_project_hub_paths(Some(config_path.clone()), Some(default_dir.clone()));
    let session = McpSession::new(&app);

    let call_ok = |id: u32, name: &str, args: Value| -> Value {
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": { "name": name, "arguments": args }
        });
        let resp = session.handle_line(&req.to_string()).expect("MCP responds");
        assert_eq!(
            resp["result"]["isError"], false,
            "tool '{name}' failed: {resp}"
        );
        resp["result"]["structuredContent"].clone()
    };

    // 外部自動化が保存先フォルダを指定せずに 6 件の広告案を生成:
    // - 前半 3 件は project_path 自体を省略（作品名から自動命名）
    // - 後半 3 件はファイル名のみ指定（ディレクトリなし）
    let proposals = [
        (None, "広告案A_春キャンペーン", 1080, 1920),
        (None, "広告案B_夏セール", 1080, 1080),
        (None, "広告案C_秋フェア", 1920, 1080),
        (Some("ad-plan-4"), "広告案D_冬ギフト", 1080, 1920),
        (Some("ad-plan-5.sht"), "広告案E_新商品紹介", 1080, 1080),
        (Some("ad-plan-6.sht"), "広告案F_限定クーポン", 1200, 628),
    ];

    let mut created_paths = Vec::new();
    for (idx, (path_opt, title, width, height)) in proposals.iter().enumerate() {
        let mut args = json!({
            "name": title,
            "width": width,
            "height": height,
            "fps": 30
        });
        if let Some(bare) = path_opt {
            args["project_path"] = json!(bare);
        }
        let created = call_ok((idx + 1) as u32, "create_project", args);
        let saved_path = created["project_path"]
            .as_str()
            .expect("create_project returns resolved project_path")
            .to_string();
        assert!(
            Path::new(&saved_path).starts_with(&default_dir),
            "proposal '{title}' must land in default_projects_dir ({}), got: {saved_path}",
            default_dir.display()
        );
        assert!(Path::new(&saved_path).is_file());
        created_paths.push(saved_path);
    }

    // 一度も GUI で開いていない状態で「プロジェクトを開く」の一覧を取得すると 6 件すべてが見つかる
    let gui_app = ShitateyaApp::with_in_memory_presets()
        .with_project_hub_paths(Some(config_path), Some(default_dir));
    let hub = gui_app.get_project_hub().expect("get_project_hub");

    assert_eq!(hub.projects.len(), 6);
    assert!(hub.recent_projects.is_empty(), "never opened in GUI yet");
    for (_, title, width, height) in &proposals {
        let found = hub
            .projects
            .iter()
            .find(|p| p.title == *title)
            .unwrap_or_else(|| panic!("proposal '{title}' missing from hub"));
        assert_eq!(found.width, *width);
        assert_eq!(found.height, *height);
        assert_eq!(found.source_kind, ProjectSourceKind::DefaultFolder);
        assert!(!found.is_recent);
    }
}

#[test]
fn scenario_cli_create_uses_configured_default_projects_dir() {
    let root = ScratchDir::new("cli_create_default");
    let config_path = root.path("config/project_hub.json");
    let custom_default_dir = root.path("custom_default_projects");

    // まず GUI 側で既定の保存先をカスタムフォルダに変更しておく
    let gui_app = ShitateyaApp::with_in_memory_presets().with_project_hub_paths(
        Some(config_path.clone()),
        Some(root.path("unused_system_default")),
    );
    gui_app
        .set_default_projects_dir(&custom_default_dir.to_string_lossy())
        .expect("set custom default dir");

    // CLI `shitateya cli create` で保存先ディレクトリを指定せずに作品を作成
    let bin = env!("CARGO_BIN_EXE_shitateya");
    let out = Command::new(bin)
        .current_dir(&root.0)
        .env("SHITATEYA_PROJECT_HUB_PATH", &config_path)
        .args([
            "cli",
            "create",
            "--name",
            "CLI自動生成バナー",
            "--width",
            "1080",
            "--height",
            "1350",
        ])
        .output()
        .expect("run shitateya cli create");
    assert_eq!(
        out.status.code(),
        Some(0),
        "cli create failed: stdout={}, stderr={}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );

    let payload: Value = serde_json::from_slice(&out.stdout).expect("cli create JSON output");
    let saved_path = payload["project_path"]
        .as_str()
        .expect("project_path in CLI output");
    let canonical_custom = fs::canonicalize(&custom_default_dir).expect("canonical custom dir");
    assert!(
        fs::canonicalize(saved_path)
            .expect("canonical saved")
            .starts_with(&canonical_custom),
        "cli create must save into GUI-configured custom default_projects_dir ({}), got: {saved_path}",
        canonical_custom.display()
    );

    // GUI 側で一覧を開くと CLI 生成作品がそのまま見つかる
    let hub = gui_app
        .get_project_hub()
        .expect("hub discovers CLI project");
    assert_eq!(hub.projects.len(), 1);
    assert_eq!(hub.projects[0].title, "CLI自動生成バナー");
    assert_eq!(hub.projects[0].width, 1080);
    assert_eq!(hub.projects[0].height, 1350);
}

#[test]
fn scenario_issue_441_bare_filename_resolves_across_all_cli_and_mcp_operations() {
    let root = ScratchDir::new("bare_filename_441");
    let config_path = root.path("config/project_hub.json");
    let custom_default_dir = root.path("default_projects");
    let work_dir = root.path("separate_cwd");
    let out_dir = root.path("outputs");
    fs::create_dir_all(&work_dir).expect("create work_dir");
    fs::create_dir_all(&out_dir).expect("create out_dir");

    // 1. 既定の保存先を独立フォルダへ設定する
    let gui_app = ShitateyaApp::with_in_memory_presets().with_project_hub_paths(
        Some(config_path.clone()),
        Some(root.path("unused_system_default")),
    );
    gui_app
        .set_default_projects_dir(&custom_default_dir.to_string_lossy())
        .expect("set custom default dir");

    let bin = env!("CARGO_BIN_EXE_shitateya");
    let run_cli = |args: &[&str]| -> Value {
        let out = Command::new(bin)
            .current_dir(&work_dir)
            .env("SHITATEYA_PROJECT_HUB_PATH", &config_path)
            .args(args)
            .output()
            .expect("run shitateya cli");
        assert_eq!(
            out.status.code(),
            Some(0),
            "cli {:?} failed: stdout={}, stderr={}",
            args,
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        serde_json::from_slice(&out.stdout).expect("cli JSON output")
    };

    // 2. 別ディレクトリからファイル名だけで作品を作成 -> default_projects_dir へ保存される
    let created = run_cli(&[
        "cli",
        "create",
        "ad-bare.sht",
        "--width",
        "320",
        "--height",
        "180",
        "--fps",
        "24",
    ]);
    let saved_path = created["project_path"]
        .as_str()
        .expect("project_path")
        .to_string();
    let canonical_default = fs::canonicalize(&custom_default_dir).expect("canonical default dir");
    assert!(
        fs::canonicalize(&saved_path)
            .expect("canonical saved")
            .starts_with(&canonical_default),
        "created project must reside in default_projects_dir, got: {saved_path}"
    );
    assert!(
        !work_dir.join("ad-bare.sht").exists(),
        "bare create must not write into CWD"
    );

    // 3. 同じファイル名だけで inspect / apply / export-image / export-psd / render-frame / export-video がすべて成功する
    let inspected = run_cli(&["cli", "inspect", "ad-bare.sht"]);
    assert_eq!(
        fs::canonicalize(inspected["project_path"].as_str().expect("inspect path")).unwrap(),
        fs::canonicalize(&saved_path).unwrap()
    );

    run_cli(&[
        "cli",
        "apply",
        "ad-bare.sht",
        "add_shape_layer",
        r##"{"name":"HeroCard","kind":"rounded_rect","fill_hex":"#2563eb"}"##,
    ]);
    assert!(
        !work_dir.join("ad-bare.sht").exists(),
        "cli apply with bare filename must persist back to default_projects_dir, not CWD"
    );

    let still_path = out_dir.join("cli_still.png");
    let still_str = still_path.to_string_lossy().to_string();
    run_cli(&["cli", "export-image", "ad-bare.sht", &still_str]);
    assert!(still_path.is_file() && fs::metadata(&still_path).unwrap().len() > 0);

    let psd_path = out_dir.join("cli_layers.psd");
    let psd_str = psd_path.to_string_lossy().to_string();
    run_cli(&["cli", "export-psd", "ad-bare.sht", &psd_str]);
    let psd_bytes = fs::read(&psd_path).expect("read exported psd");
    assert!(psd_bytes.starts_with(b"8BPS"), "valid PSD header expected");

    // タイムラインへクリップを追加してから render-frame と export-video をファイル名のみで実行
    let add_clip_json = json!({
        "track_id": "v1",
        "placement_mode": "exact",
        "clip": {
            "id": "clip_still",
            "name": "Still Plate",
            "source_path": still_str,
            "start_ms": 0,
            "duration_ms": 500
        }
    })
    .to_string();
    run_cli(&[
        "cli",
        "apply",
        "ad-bare.sht",
        "add_timeline_clip",
        &add_clip_json,
    ]);

    let frame_path = out_dir.join("cli_frame.png");
    let frame_str = frame_path.to_string_lossy().to_string();
    run_cli(&["cli", "render-frame", "ad-bare.sht", "100", &frame_str]);
    assert!(frame_path.is_file() && fs::metadata(&frame_path).unwrap().len() > 0);

    let video_path = out_dir.join("cli_export.mp4");
    let video_str = video_path.to_string_lossy().to_string();
    run_cli(&["cli", "export-video", "ad-bare.sht", &video_str]);
    assert!(video_path.is_file() && fs::metadata(&video_path).unwrap().len() > 0);

    // 拡張子 `.sht` を省略したステム指定（"ad-bare"）でも同様に成功する
    let stem_frame_path = out_dir.join("cli_frame_stem.png");
    let stem_frame_str = stem_frame_path.to_string_lossy().to_string();
    run_cli(&["cli", "render-frame", "ad-bare", "100", &stem_frame_str]);
    assert!(stem_frame_path.is_file() && fs::metadata(&stem_frame_path).unwrap().len() > 0);
    assert!(
        !work_dir.join("ad-bare.sht").exists(),
        "no stray .sht file may be created in CWD"
    );

    // 4. MCP 経由でも同じファイル名・ステム指定で参照・編集・プレビュー・各種書き出しが一貫して成功する
    let mcp_app = ShitateyaApp::with_in_memory_presets()
        .with_project_hub_paths(Some(config_path), Some(root.path("unused_system_default")));
    let session = McpSession::new(&mcp_app);
    let call_ok = |id: u32, name: &str, args: Value| -> Value {
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": { "name": name, "arguments": args }
        });
        let resp = session.handle_line(&req.to_string()).expect("MCP responds");
        assert_eq!(
            resp["result"]["isError"], false,
            "MCP tool '{name}' failed for bare filename: {resp}"
        );
        resp["result"]["structuredContent"].clone()
    };

    let mcp_created = call_ok(
        1,
        "create_project",
        json!({
            "project_path": "ad-mcp-bare",
            "name": "MCP Bare Project",
            "width": 320,
            "height": 180,
            "fps": 24
        }),
    );
    let mcp_saved = mcp_created["project_path"]
        .as_str()
        .expect("mcp saved path")
        .to_string();
    assert!(fs::canonicalize(&mcp_saved)
        .unwrap()
        .starts_with(&canonical_default));

    let mcp_inspected = call_ok(
        2,
        "inspect_project",
        json!({ "project_path": "ad-mcp-bare.sht" }),
    );
    assert_eq!(
        fs::canonicalize(mcp_inspected["project_path"].as_str().unwrap()).unwrap(),
        fs::canonicalize(&mcp_saved).unwrap()
    );

    let mcp_edited = call_ok(
        3,
        "add_shape_layer",
        json!({
            "project_path": "ad-mcp-bare",
            "name": "MCP Banner",
            "kind": "rounded_rect",
            "fill_hex": "#10b981"
        }),
    );
    assert_eq!(
        fs::canonicalize(mcp_edited["project_path"].as_str().unwrap()).unwrap(),
        fs::canonicalize(&mcp_saved).unwrap()
    );

    let mcp_still = out_dir.join("mcp_still.png");
    call_ok(
        4,
        "export_image",
        json!({
            "project_path": "ad-mcp-bare.sht",
            "output_path": mcp_still.to_string_lossy()
        }),
    );
    assert!(mcp_still.is_file() && fs::metadata(&mcp_still).unwrap().len() > 0);

    let mcp_psd = out_dir.join("mcp_layers.psd");
    call_ok(
        5,
        "export_psd",
        json!({
            "project_path": "ad-mcp-bare",
            "output_path": mcp_psd.to_string_lossy()
        }),
    );
    assert!(fs::read(&mcp_psd).unwrap().starts_with(b"8BPS"));

    call_ok(
        6,
        "add_timeline_clip",
        json!({
            "project_path": "ad-mcp-bare.sht",
            "track_id": "v1",
            "placement_mode": "exact",
            "clip": {
                "id": "clip_mcp_still",
                "name": "MCP Still",
                "source_path": mcp_still.to_string_lossy(),
                "start_ms": 0,
                "duration_ms": 500
            }
        }),
    );

    let mcp_frame = out_dir.join("mcp_frame.png");
    call_ok(
        7,
        "render_timeline_frame",
        json!({
            "project_path": "ad-mcp-bare.sht",
            "time_ms": 100,
            "output_path": mcp_frame.to_string_lossy()
        }),
    );
    assert!(mcp_frame.is_file() && fs::metadata(&mcp_frame).unwrap().len() > 0);

    let mcp_video = out_dir.join("mcp_export.mp4");
    call_ok(
        8,
        "export_video",
        json!({
            "project_path": "ad-mcp-bare",
            "output_path": mcp_video.to_string_lossy()
        }),
    );
    assert!(mcp_video.is_file() && fs::metadata(&mcp_video).unwrap().len() > 0);
}
