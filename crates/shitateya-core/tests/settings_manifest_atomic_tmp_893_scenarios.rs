use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::asset_links::PORTABLE_SETTINGS_MANIFEST_FILENAME;
use shitateya_core::features::project::domain::production::{
    add_episode_to_series, build_series_membership_context, create_series_record,
    ProductionDeliverableKind,
};
use shitateya_core::features::project::domain::CanvasSpec;

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Self {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("shitateya_{prefix}_{}_{}", std::process::id(), seq));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir)
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.0.join(rel)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn count_shitateya_tmp_files(dir: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.contains(".shitateya-tmp-") {
            found.push(name);
        }
    }
    found.sort();
    found
}

fn setup_series_project(ws: &TempDir) -> (ShitateyaApp, String, PathBuf, PathBuf) {
    let project_file = ws.path("proj/ep1.sht");
    let assets_dir = ws.path("proj/ep1_assets");
    fs::create_dir_all(project_file.parent().unwrap()).unwrap();

    let app = ShitateyaApp::with_in_memory_presets();
    let snap = app
        .create_project(
            "一時ファイル検証".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 24,
                background_hex: "#141518".to_string(),
            },
            "test",
        )
        .unwrap();
    let pid = snap.document.id;

    let mut series = create_series_record(
        "series_tmp_test".to_string(),
        "検証シリーズ",
        "scope_tmp_test".to_string(),
        "2026-12-23T00:00:00Z".to_string(),
    )
    .unwrap();
    let ep = add_episode_to_series(
        &mut series,
        "ep_1".to_string(),
        "第1話",
        Some(1),
        "2026-12-23T00:00:00Z".to_string(),
    )
    .unwrap();
    let prod_ctx = build_series_membership_context(
        None,
        "uid_tmp_test",
        &series,
        Some(&ep.id),
        ProductionDeliverableKind::Main,
        true,
    )
    .unwrap();
    app.project_flows()
        .set_production_context(&pid, Some(prod_ctx))
        .unwrap();
    app.save_project_to_path(&pid, &project_file.to_string_lossy())
        .unwrap();
    (app, pid, assets_dir, project_file)
}

#[test]
fn settings_manifest_write_avoids_fixed_tmp_collision_and_cleans_up_on_rename_failure() {
    // 1. 従来の固定名一時ファイルの位置にディレクトリが存在しても収集が成功し、残骸がないこと
    let ws1 = TempDir::new("manifest_tmp_collide_893");
    let (app1, pid1, assets_dir1, _proj1) = setup_series_project(&ws1);
    let legacy_tmp_dir = assets_dir1.join("settings_manifest.json.tmp");
    fs::create_dir_all(&legacy_tmp_dir).unwrap();

    let first_res = app1.collect_project_assets(&pid1, "test");
    println!(
        "SCENARIO1_FIRST ok={} err={:?}",
        first_res.is_ok(),
        first_res.as_ref().err()
    );
    let report1 =
        first_res.expect("collect must not collide with legacy settings_manifest.json.tmp");
    let manifest_path = PathBuf::from(report1.settings_manifest_path.expect("manifest path"));
    assert!(manifest_path.is_file());
    let parsed1: serde_json::Value =
        serde_json::from_slice(&fs::read(&manifest_path).unwrap()).expect("valid manifest json");
    assert_eq!(parsed1["schema_version"], 1);
    assert!(count_shitateya_tmp_files(&assets_dir1).is_empty());

    // 2. 繰り返し収集しても有効な JSON のまま更新され、一時ファイルが残らないこと
    let second_res = app1.collect_project_assets(&pid1, "test");
    println!("SCENARIO2_REPEAT ok={}", second_res.is_ok());
    assert!(second_res.is_ok());
    let parsed2: serde_json::Value =
        serde_json::from_slice(&fs::read(&manifest_path).unwrap()).expect("valid manifest json");
    assert_eq!(parsed2["schema_version"], 1);
    let leftovers2 = count_shitateya_tmp_files(&assets_dir1);
    println!("SCENARIO2_LEFTOVERS={leftovers2:?}");
    assert!(leftovers2.is_empty());

    // 3. 確定（rename）が失敗する場合（出力先がディレクトリ）でも一時ファイルが 0 件残らないこと
    let ws3 = TempDir::new("manifest_rename_fail_893");
    let (app3, pid3, assets_dir3, _proj3) = setup_series_project(&ws3);
    let blocking_dir = assets_dir3.join(PORTABLE_SETTINGS_MANIFEST_FILENAME);
    fs::create_dir_all(&blocking_dir).unwrap();

    let fail_res = app3.collect_project_assets(&pid3, "test");
    let leftovers3 = count_shitateya_tmp_files(&assets_dir3);
    println!(
        "SCENARIO3_RENAME_FAIL is_err={} leftovers={leftovers3:?}",
        fail_res.is_err()
    );
    assert!(fail_res.is_err(), "rename onto directory must fail");
    assert!(
        leftovers3.is_empty(),
        "temporary files must be removed on rename failure: {leftovers3:?}"
    );
}
