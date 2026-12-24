//! 利用者シナリオ: AI エージェント（MCP）から共有素材ライブラリーへ 3D モデルと
//! Python 生成レシピを保存し、別作品から検索・レシピ参照・1 ステップ取り込みして
//! 写真書き出しまで完結する（Issue #362）

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};

use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_lib::headless::McpSession;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_mcp_lib362_{label}_{}_{seq}",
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
        self.path(name).to_string_lossy().into_owned()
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
            "MCP tool '{name}' expected error for args {args}, got: {resp}"
        );
        resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    }
}

fn build_demo_product_glb() -> Vec<u8> {
    let positions: [[f32; 3]; 8] = [
        [-0.8, -0.8, 0.5],
        [0.8, -0.8, 0.5],
        [0.8, 0.8, 0.5],
        [-0.8, 0.8, 0.5],
        [-0.8, -0.8, -0.5],
        [0.8, -0.8, -0.5],
        [0.8, 0.8, -0.5],
        [-0.8, 0.8, -0.5],
    ];
    let indices: [u16; 36] = [
        0, 1, 2, 0, 2, 3, 5, 4, 7, 5, 7, 6, 4, 0, 3, 4, 3, 7, 1, 5, 6, 1, 6, 2, 3, 2, 6, 3, 6, 7,
        4, 5, 1, 4, 1, 0,
    ];

    let mut bin = Vec::new();
    let pos_offset = bin.len();
    for p in positions {
        for c in p {
            bin.extend_from_slice(&c.to_le_bytes());
        }
    }
    let pos_len = bin.len() - pos_offset;

    let idx_offset = bin.len();
    for idx in indices {
        bin.extend_from_slice(&idx.to_le_bytes());
    }
    let idx_len = bin.len() - idx_offset;
    while bin.len() % 4 != 0 {
        bin.push(0);
    }

    let json = format!(
        r#"{{
            "asset": {{"version": "2.0"}},
            "scene": 0,
            "scenes": [{{"nodes": [0]}}],
            "nodes": [{{"mesh": 0}}],
            "meshes": [{{
                "name": "McpStudioCube",
                "primitives": [{{
                    "attributes": {{"POSITION": 0}},
                    "indices": 1,
                    "mode": 4
                }}]
            }}],
            "buffers": [{{"byteLength": {}}}],
            "bufferViews": [
                {{"buffer": 0, "byteOffset": {pos_offset}, "byteLength": {pos_len}}},
                {{"buffer": 0, "byteOffset": {idx_offset}, "byteLength": {idx_len}}}
            ],
            "accessors": [
                {{"bufferView": 0, "componentType": 5126, "count": {}, "type": "VEC3"}},
                {{"bufferView": 1, "componentType": 5123, "count": {}, "type": "SCALAR"}}
            ]
        }}"#,
        bin.len(),
        positions.len(),
        indices.len()
    );

    let mut json_bytes = json.into_bytes();
    while json_bytes.len() % 4 != 0 {
        json_bytes.push(b' ');
    }

    let total_length = 12 + 8 + json_bytes.len() + 8 + bin.len();
    let mut glb = Vec::with_capacity(total_length);
    glb.extend_from_slice(b"glTF");
    glb.extend_from_slice(&2_u32.to_le_bytes());
    glb.extend_from_slice(&(total_length as u32).to_le_bytes());
    glb.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x4E4F_534A_u32.to_le_bytes());
    glb.extend_from_slice(&json_bytes);
    glb.extend_from_slice(&(bin.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x004E_4942_u32.to_le_bytes());
    glb.extend_from_slice(&bin);
    glb
}

#[test]
fn scenario_mcp_four_asset_library_tools_end_to_end() {
    let scratch = ScratchDir::new("session_e2e");
    let lib_dir = scratch.path("library_root");
    let source_glb = scratch.path("orig/camera_body.glb");
    fs::create_dir_all(source_glb.parent().unwrap()).expect("create orig dir");
    fs::write(&source_glb, build_demo_product_glb()).expect("write demo glb");

    let app = ShitateyaApp::with_in_memory_presets().with_asset_library_dir(&lib_dir);
    let mcp = McpClient::new(&app);

    // 1. tools/list in full exposure mode advertises 150 tools (147 catalog + 3 discovery meta-tools)
    let full_session = shitateya_lib::headless::McpSession::with_exposure(
        &app,
        shitateya_core::features::agent_bridge::domain::McpToolExposureConfig::full(),
    );
    let tools_resp = full_session
        .handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#)
        .expect("full tools/list responds");
    let tools = tools_resp["result"]["tools"]
        .as_array()
        .expect("tools array");
    assert_eq!(tools.len(), 150);
    for expected_name in [
        "save_to_asset_library",
        "search_asset_library",
        "get_asset_library_recipe",
        "import_from_asset_library",
    ] {
        assert!(
            tools.iter().any(|t| t["name"] == expected_name),
            "tools/list missing '{expected_name}'"
        );
    }

    let recipe_script = r#"import trimesh
mesh = trimesh.creation.box(extents=[1.6, 1.6, 1.0])
mesh.export("camera_body.glb")
"#;

    // 2. save_to_asset_library (stateless — no project_path needed!)
    let saved = mcp.call_ok(
        "save_to_asset_library",
        json!({
            "source_path": source_glb.to_string_lossy(),
            "title": "シネマカメラ本体",
            "language": "python",
            "script": recipe_script,
            "prompt": "マットブラック塗装の小型シネマカメラ筐体、面取り0.5mm",
            "quality_notes": "ベベル0.5mm、滑らかな法線、スタジオ3点照明向け",
            "style_summary": "精密プロダクト調・マットブラック",
            "tags": ["camera", "product", "precision"],
            "rating": 5,
            "source_project": "Promo Shoot A"
        }),
    );
    let entry_id = saved["entry_id"]
        .as_str()
        .expect("entry_id returned")
        .to_string();
    assert!(!entry_id.is_empty());
    assert_eq!(saved["entry"]["kind"], "model3d");
    assert_eq!(saved["entry"]["geometry"]["format"], "glb");
    assert!(
        saved["entry"]["geometry"]["triangle_count"]
            .as_u64()
            .unwrap()
            > 0
    );
    let thumb_path = saved["thumbnail_path"]
        .as_str()
        .expect("thumbnail_path present");
    assert!(Path::new(thumb_path).is_file());

    // 3. search_asset_library by Japanese keyword & tag
    let found = mcp.call_ok(
        "search_asset_library",
        json!({
            "text": "マットブラック",
            "kind": "model3d",
            "tags": ["precision"],
            "min_rating": 5
        }),
    );
    assert_eq!(found["count"], 1);
    assert_eq!(found["entries"][0]["id"], entry_id);

    // 4. get_asset_library_recipe returns complete verbatim script & quality card
    let recipe_resp = mcp.call_ok("get_asset_library_recipe", json!({ "entry_id": entry_id }));
    assert_eq!(recipe_resp["recipe"]["language"], "python");
    assert_eq!(recipe_resp["recipe"]["script"], recipe_script);
    assert_eq!(
        recipe_resp["recipe"]["quality_notes"],
        "ベベル0.5mm、滑らかな法線、スタジオ3点照明向け"
    );
    assert!(recipe_resp["geometry"]["vertex_count"].as_u64().unwrap() > 0);

    // 5. Delete original source GLB, then import_from_asset_library into a brand-new Project B
    fs::remove_file(&source_glb).expect("delete original glb");
    let project_b_path = scratch.path_str("project_b/hero_poster.sht");
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_b_path,
            "name": "Project B Poster",
            "width": 640,
            "height": 360,
            "fps": 30
        }),
    );

    let imported = mcp.call_ok(
        "import_from_asset_library",
        json!({
            "project_path": project_b_path,
            "entry_id": entry_id
        }),
    );
    let media_asset_id = imported["media_asset_id"]
        .as_str()
        .expect("media_asset_id returned")
        .to_string();
    assert!(!media_asset_id.is_empty());
    assert_eq!(imported["media_asset"]["id"], media_asset_id);
    assert_eq!(imported["media_asset"]["kind"], "model3d");
    let imported_path = imported["imported_path"]
        .as_str()
        .expect("imported_path returned");
    assert!(Path::new(imported_path).is_file());
    assert!(imported["entry"]["used_in_projects"]
        .as_array()
        .expect("used_in_projects")
        .iter()
        .any(|p| p == "Project B Poster"));

    // 6. Place the imported 3D asset onto Photo canvas via asset_id and export PNG
    mcp.call_ok(
        "add_3d_layer",
        json!({
            "project_path": project_b_path,
            "name": "Imported Camera",
            "asset_id": media_asset_id,
            "rotation_deg": [15.0, 35.0, 0.0]
        }),
    );
    let out_png = scratch.path_str("project_b/poster.png");
    mcp.call_ok(
        "export_image",
        json!({
            "project_path": project_b_path,
            "output_path": out_png,
            "format": "png"
        }),
    );
    assert!(Path::new(&out_png).is_file());
    let exported_img = image::open(&out_png).expect("decode exported png");
    assert_eq!(exported_img.width(), 640);
    assert_eq!(exported_img.height(), 360);

    // 7. Missing entry_id returns clean MCP tool error
    let err_msg = mcp.call_err(
        "get_asset_library_recipe",
        json!({ "entry_id": "nonexistent_entry_999" }),
    );
    assert!(err_msg.contains("nonexistent_entry_999"));
}

#[test]
fn scenario_shitateya_mcp_stdio_binary_respects_shitateya_library_dir() {
    let bin = env!("CARGO_BIN_EXE_shitateya");
    let scratch = ScratchDir::new("stdio_bin");
    let lib_dir = scratch.path("isolated_lib");
    let source_glb = scratch.path("source.glb");
    fs::write(&source_glb, build_demo_product_glb()).expect("write source glb");
    let project_path = scratch.path_str("work/demo.sht");

    let mut child = Command::new(bin)
        .arg("mcp")
        .env("SHITATEYA_LIBRARY_DIR", &lib_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn shitateya mcp");

    let mut stdin = child.stdin.take().expect("stdin");
    let stdout = child.stdout.take().expect("stdout");
    let mut reader = BufReader::new(stdout);

    let mut send = |req: Value| -> Value {
        writeln!(stdin, "{req}").expect("write jsonrpc line");
        stdin.flush().expect("flush stdin");
        let mut line = String::new();
        reader.read_line(&mut line).expect("read jsonrpc response");
        serde_json::from_str(&line).expect("parse jsonrpc response")
    };

    let init = send(json!({"jsonrpc": "2.0", "id": 1, "method": "initialize"}));
    assert_eq!(init["result"]["serverInfo"]["name"], "shitateya");

    let save_resp = send(json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/call",
        "params": {
            "name": "save_to_asset_library",
            "arguments": {
                "source_path": source_glb.to_string_lossy(),
                "title": "Stdio Test Model",
                "language": "python",
                "script": "print('precision 3d')",
                "tags": ["stdio", "speaker"]
            }
        }
    }));
    assert_eq!(
        save_resp["result"]["isError"], false,
        "save failed: {save_resp}"
    );
    let entry_id = save_resp["result"]["structuredContent"]["entry_id"]
        .as_str()
        .expect("entry_id")
        .to_string();
    assert!(lib_dir
        .join("entries")
        .join(&entry_id)
        .join("metadata.json")
        .is_file());

    let create_resp = send(json!({
        "jsonrpc": "2.0",
        "id": 3,
        "method": "tools/call",
        "params": {
            "name": "create_project",
            "arguments": {
                "project_path": project_path,
                "name": "Stdio Project"
            }
        }
    }));
    assert_eq!(create_resp["result"]["isError"], false);

    let import_resp = send(json!({
        "jsonrpc": "2.0",
        "id": 4,
        "method": "tools/call",
        "params": {
            "name": "import_from_asset_library",
            "arguments": {
                "project_path": project_path,
                "entry_id": entry_id
            }
        }
    }));
    assert_eq!(
        import_resp["result"]["isError"], false,
        "import failed: {import_resp}"
    );
    assert!(import_resp["result"]["structuredContent"]["media_asset_id"]
        .as_str()
        .is_some_and(|id| !id.is_empty()));

    drop(stdin);
    let status = child.wait().expect("wait shitateya mcp");
    assert!(status.success(), "shitateya mcp exited with {status}");
}
