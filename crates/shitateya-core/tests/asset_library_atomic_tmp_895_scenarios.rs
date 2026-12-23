use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::asset_library::domain::{
    AssetCreationRecipe, SaveAssetToLibraryRequest, UpdateAssetLibraryEntryRequest,
};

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

#[test]
fn asset_library_atomic_write_avoids_instance_seq_collision_and_cleans_up_on_failure() {
    let ws = TempDir::new("asset_lib_tmp_895");
    let lib_root = ws.path("library");
    let src_file = ws.path("src/sample.png");
    fs::create_dir_all(src_file.parent().unwrap()).unwrap();
    let img = RgbaImage::from_pixel(8, 8, Rgba([20, 120, 220, 255]));
    img.save_with_format(&src_file, ImageFormat::Png).unwrap();

    // 1. 残骸ディレクトリ（.metadata.json.shitateya-tmp-<pid>-1）が存在しても別インスタンスの更新が成功すること
    let app_a = ShitateyaApp::with_in_memory_presets().with_asset_library_dir(&lib_root);
    let saved = app_a
        .save_asset_to_library(SaveAssetToLibraryRequest {
            source_path: src_file.to_string_lossy().into_owned(),
            title: "初期タイトル".to_string(),
            kind: None,
            recipe: AssetCreationRecipe::default(),
            source_project: None,
        })
        .expect("initial save");
    let entry_dir = lib_root.join("entries").join(&saved.id);
    let colliding_tmp_name = format!(".metadata.json.shitateya-tmp-{}-1", std::process::id());
    fs::create_dir_all(entry_dir.join(&colliding_tmp_name)).unwrap();

    let app_b = ShitateyaApp::with_in_memory_presets().with_asset_library_dir(&lib_root);
    let res1 = app_b.update_asset_library_entry(UpdateAssetLibraryEntryRequest {
        entry_id: saved.id.clone(),
        title: Some("更新後タイトル".to_string()),
        ..Default::default()
    });
    println!(
        "SCENARIO1_UPDATE ok={} err={:?}",
        res1.is_ok(),
        res1.as_ref().err()
    );
    let saved1 = res1.expect("update from fresh app instance must not collide with seq=1 dir");
    assert_eq!(saved1.title, "更新後タイトル");
    let leftovers1 = find_tmp_files(&entry_dir, Some(&colliding_tmp_name));
    println!("SCENARIO1_LEFTOVERS={leftovers1:?}");
    assert!(leftovers1.is_empty());

    // 2. さらに別インスタンスから更新しても最新タイトルが永続化され、一時ファイルが残らないこと
    let app_c = ShitateyaApp::with_in_memory_presets().with_asset_library_dir(&lib_root);
    let res2 = app_c.update_asset_library_entry(UpdateAssetLibraryEntryRequest {
        entry_id: saved.id.clone(),
        title: Some("再更新タイトル".to_string()),
        ..Default::default()
    });
    println!("SCENARIO2_REPEAT ok={}", res2.is_ok());
    assert!(res2.is_ok());
    assert_eq!(
        app_c.get_asset_library_entry(&saved.id).unwrap().title,
        "再更新タイトル"
    );
    assert!(find_tmp_files(&entry_dir, Some(&colliding_tmp_name)).is_empty());

    // 3. 確定（rename）が実際に失敗する状態（出力先 recipe_script.txt がディレクトリ）でも一時ファイルが 0 件残らないこと
    let saved_fail = app_c
        .save_asset_to_library(SaveAssetToLibraryRequest {
            source_path: src_file.to_string_lossy().into_owned(),
            title: "失敗検証".to_string(),
            kind: None,
            recipe: AssetCreationRecipe::default(),
            source_project: None,
        })
        .expect("save fail target");
    let fail_entry_dir = lib_root.join("entries").join(&saved_fail.id);
    fs::create_dir_all(fail_entry_dir.join("recipe_script.txt")).unwrap();

    let fail_res = app_c.update_asset_library_entry(UpdateAssetLibraryEntryRequest {
        entry_id: saved_fail.id.clone(),
        script: Some("console.log('test')".to_string()),
        ..Default::default()
    });
    let leftovers3 = find_tmp_files(&fail_entry_dir, None);
    println!(
        "SCENARIO3_RENAME_FAIL is_err={} err={:?} leftovers={leftovers3:?}",
        fail_res.is_err(),
        fail_res.as_ref().err()
    );
    assert!(fail_res.is_err(), "rename onto directory must fail");
    assert!(
        leftovers3.is_empty(),
        "temporary files must be removed on rename failure: {leftovers3:?}"
    );
}
