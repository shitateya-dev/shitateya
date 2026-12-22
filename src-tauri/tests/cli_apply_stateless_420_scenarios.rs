//! 利用者シナリオ: 端末（CLI）から作品を編集する流れの中で共有素材をタグ検索し、
//! 指定していない `project_path` によるエラーなく候補確認・該当なし確認・別作品への取り込みができる（Issue #420）

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use image::{Rgba, RgbaImage};
use serde_json::{json, Value};

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_cli_stateless_420_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create scratch dir");
        Self(dir)
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn write_sample_photo(path: &Path) {
    let mut img = RgbaImage::new(32, 24);
    for (x, y, px) in img.enumerate_pixels_mut() {
        *px = Rgba([(x * 7) as u8, (y * 9) as u8, 200, 255]);
    }
    img.save(path).expect("save sample photo png");
}

fn run_shitateya_cli(library_dir: &Path, args: &[&str]) -> (i32, Value, String) {
    let bin = env!("CARGO_BIN_EXE_shitateya");
    let output = Command::new(bin)
        .env("SHITATEYA_LIBRARY_DIR", library_dir)
        .args(args)
        .output()
        .expect("run shitateya cli binary");
    let code = output.status.code().unwrap_or(-1);
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let parsed =
        serde_json::from_str::<Value>(&stdout).unwrap_or_else(|_| json!({ "raw": stdout }));
    (code, parsed, stderr)
}

#[test]
fn scenario_cli_apply_search_asset_library_by_tag_and_reuse_across_projects() {
    let scratch = ScratchDir::new("tag_search_reuse");
    let library_dir = scratch.path("shared_library");
    let project_a = scratch.path("ad_headline_a.sht");
    let project_b = scratch.path("ad_headline_b.sht");
    let photo_path = scratch.path("product_hero.png");
    write_sample_photo(&photo_path);

    let project_a_str = project_a.to_string_lossy().into_owned();
    let project_b_str = project_b.to_string_lossy().into_owned();
    let photo_str = photo_path.to_string_lossy().into_owned();

    // 1. Create empty project A and search by tag before registering anything -> succeeds cleanly with 0 hits
    let (code, _, stderr) = run_shitateya_cli(
        &library_dir,
        &["cli", "init", &project_a_str, "--name", "Ad A"],
    );
    assert_eq!(code, 0, "init project A failed: {stderr}");
    let project_a_before = fs::read(&project_a).expect("read project A bytes");

    let (code, empty_res, stderr) = run_shitateya_cli(
        &library_dir,
        &[
            "cli",
            "apply",
            &project_a_str,
            "search_asset_library",
            r#"{"tags":["campaign"]}"#,
        ],
    );
    assert_eq!(
        code, 0,
        "empty search_asset_library via cli apply must succeed, stderr={stderr}, out={empty_res}"
    );
    assert_eq!(empty_res["entry_count"].as_u64(), Some(0));
    assert_eq!(
        fs::read(&project_a).expect("read project A after search"),
        project_a_before,
        "read-only search must not modify the project file"
    );

    // 2. Register a photo into the shared library via cli apply (also stateless)
    let save_args = json!({
        "source_path": photo_str,
        "title": "春キャンペーン主役写真",
        "kind": "image",
        "tags": ["campaign", "hero"],
        "quality_notes": "自然光スタジオ撮影・高コントラスト",
    })
    .to_string();
    let (code, save_res, stderr) = run_shitateya_cli(
        &library_dir,
        &[
            "cli",
            "apply",
            &project_a_str,
            "save_to_asset_library",
            &save_args,
        ],
    );
    assert_eq!(
        code, 0,
        "save_to_asset_library via cli apply failed: stderr={stderr}, out={save_res}"
    );
    let saved_id = save_res["entry"]["id"]
        .as_str()
        .expect("saved entry id")
        .to_string();

    // 3. Search by tag via cli apply -> finds exact registered photo without modifying project A
    let (code, found_res, stderr) = run_shitateya_cli(
        &library_dir,
        &[
            "cli",
            "apply",
            &project_a_str,
            "search_asset_library",
            r#"{"tags":["campaign"]}"#,
        ],
    );
    assert_eq!(
        code, 0,
        "tag search failed: stderr={stderr}, out={found_res}"
    );
    assert_eq!(found_res["entry_count"].as_u64(), Some(1));
    assert_eq!(
        found_res["entries"][0]["id"].as_str(),
        Some(saved_id.as_str())
    );
    assert_eq!(
        found_res["entries"][0]["title"].as_str(),
        Some("春キャンペーン主役写真")
    );
    assert_eq!(
        fs::read(&project_a).expect("project A unchanged after found search"),
        project_a_before
    );

    // 4. Search with non-matching tag -> exits 0 and reports 0 hits cleanly
    let (code, miss_res, stderr) = run_shitateya_cli(
        &library_dir,
        &[
            "cli",
            "apply",
            &project_a_str,
            "search_asset_library",
            r#"{"tags":["unmatched_tag"]}"#,
        ],
    );
    assert_eq!(code, 0, "non-matching tag search failed: stderr={stderr}");
    assert_eq!(miss_res["entry_count"].as_u64(), Some(0));

    // 5. Create second project B and import the found shared photo into project B via cli apply
    let (code, _, stderr) = run_shitateya_cli(
        &library_dir,
        &["cli", "init", &project_b_str, "--name", "Ad B"],
    );
    assert_eq!(code, 0, "init project B failed: {stderr}");

    let import_args = json!({ "entry_id": saved_id }).to_string();
    let (code, import_res, stderr) = run_shitateya_cli(
        &library_dir,
        &[
            "cli",
            "apply",
            &project_b_str,
            "import_from_asset_library",
            &import_args,
        ],
    );
    assert_eq!(
        code, 0,
        "import_from_asset_library into project B failed: stderr={stderr}, out={import_res}"
    );
    assert!(
        import_res["imported_asset"]["id"]
            .as_str()
            .is_some_and(|id| !id.is_empty()),
        "project B should receive an imported media asset id: {import_res}"
    );

    // 6. Verify other stateless tools (e.g. list_presets) also work via cli apply without project_path error
    let (code, presets_res, stderr) = run_shitateya_cli(
        &library_dir,
        &["cli", "apply", &project_b_str, "list_presets", "{}"],
    );
    assert_eq!(
        code, 0,
        "list_presets via cli apply failed: stderr={stderr}, out={presets_res}"
    );
    assert!(
        presets_res["preset_count"].as_u64().unwrap_or(0) > 0,
        "list_presets should return built-in presets"
    );
}
