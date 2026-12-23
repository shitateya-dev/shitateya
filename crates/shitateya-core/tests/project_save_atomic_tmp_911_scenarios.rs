use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use shitateya_core::app::ShitateyaApp;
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

fn find_tmp_files(dir: &Path, ignore_name: Option<&str>) -> Vec<String> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if ignore_name == Some(name.as_str()) {
            continue;
        }
        if name.contains(".shitateya-tmp-") {
            found.push(name);
        }
    }
    found.sort();
    found
}

fn test_canvas() -> CanvasSpec {
    CanvasSpec {
        width: 320,
        height: 180,
        fps: 24,
        background_hex: "#141518".to_string(),
    }
}

#[test]
fn project_save_avoids_instance_seq_collision_and_cleans_up_on_rename_failure() {
    let ws = TempDir::new("project_save_tmp_911");
    let demo_path = ws.path("demo.sht");
    let colliding_tmp_name = format!(".demo.sht.shitateya-tmp-{}-1", std::process::id());
    fs::create_dir_all(ws.path(&colliding_tmp_name)).unwrap();

    // 1. 連番 1 の同名残骸フォルダが存在しても新規窓口からの保存が成功すること
    let app_a = ShitateyaApp::with_in_memory_presets();
    let snap_a = app_a
        .create_project("初回保存".to_string(), test_canvas(), "test")
        .unwrap();
    let save1 = app_a.save_project_to_path(&snap_a.document.id, &demo_path.to_string_lossy());
    println!(
        "SCENARIO1_SAVE ok={} err={:?}",
        save1.is_ok(),
        save1.as_ref().err()
    );
    save1.expect("save from fresh app instance must not collide with seq=1 dir");
    let leftovers1 = find_tmp_files(&ws.0, Some(&colliding_tmp_name));
    println!("SCENARIO1_LEFTOVERS={leftovers1:?}");
    assert!(leftovers1.is_empty());

    let loaded1 = app_a
        .open_project_from_path(&demo_path.to_string_lossy(), "test")
        .expect("reload saved project");
    assert_eq!(loaded1.document.name, "初回保存");

    // 2. 別窓口から繰り返し上書き保存しても最新タイトルが永続化され残骸 0 件であること
    let app_b = ShitateyaApp::with_in_memory_presets();
    let snap_b = app_b
        .create_project("再保存タイトル".to_string(), test_canvas(), "test")
        .unwrap();
    let save2 = app_b.save_project_to_path(&snap_b.document.id, &demo_path.to_string_lossy());
    println!("SCENARIO2_REPEAT ok={}", save2.is_ok());
    assert!(save2.is_ok());
    let loaded2 = app_b
        .open_project_from_path(&demo_path.to_string_lossy(), "test")
        .expect("reload overwritten project");
    assert_eq!(loaded2.document.name, "再保存タイトル");
    assert!(find_tmp_files(&ws.0, Some(&colliding_tmp_name)).is_empty());

    // 3. 保存先がディレクトリで確定（rename）が失敗しても一時ファイルが 0 件残らないこと
    let blocked_dir = ws.path("blocked.sht");
    fs::create_dir_all(&blocked_dir).unwrap();
    let save3 = app_b.save_project_to_path(&snap_b.document.id, &blocked_dir.to_string_lossy());
    let leftovers3 = find_tmp_files(&ws.0, Some(&colliding_tmp_name));
    println!(
        "SCENARIO3_RENAME_FAIL is_err={} leftovers={leftovers3:?}",
        save3.is_err()
    );
    assert!(save3.is_err(), "rename onto directory must fail");
    assert!(
        leftovers3.is_empty(),
        "temporary files must be removed on rename failure: {leftovers3:?}"
    );
}
