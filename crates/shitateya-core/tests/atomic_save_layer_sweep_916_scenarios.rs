use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::presets::adapters::{JsonFilePresetStore, JsonFileScenePresetStore};
use shitateya_core::features::presets::application::ports::{
    PresetStorePort, ScenePresetStorePort,
};
use shitateya_core::features::presets::domain::{
    builtin_presets, builtin_scene_composition_presets,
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

fn find_marker_files(dir: &Path, marker: &str, ignore_name: &str) -> Vec<String> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ignore_name {
            continue;
        }
        if name.contains(marker) {
            found.push(name);
        }
    }
    found.sort();
    found
}

#[test]
fn all_four_atomic_save_paths_avoid_seq1_collision_and_clean_up_on_rename_failure() {
    let pid = std::process::id();
    let ws = TempDir::new("atomic_sweep_916");
    let mut failures = Vec::new();

    // 1. 作品一覧設定 (FsProjectHubStore via ShitateyaApp)
    let hub_dir = ws.path("hub");
    let hub_file = hub_dir.join("project_hub.json");
    let default_proj_dir = ws.path("projects");
    fs::create_dir_all(&default_proj_dir).unwrap();
    let hub_tmp = format!(".project_hub.json.shitateya-tmp-{pid}-1");
    fs::create_dir_all(hub_dir.join(&hub_tmp)).unwrap();
    let hub_app = ShitateyaApp::with_in_memory_presets()
        .with_project_hub_paths(Some(hub_file.clone()), Some(default_proj_dir.clone()));
    let hub_res = hub_app
        .project_hub_flows()
        .set_default_projects_dir(&default_proj_dir.to_string_lossy());
    println!(
        "HUB_SAVE ok={} err={:?}",
        hub_res.is_ok(),
        hub_res.as_ref().err()
    );
    if hub_res.is_err() {
        failures.push(format!("hub_save: {:?}", hub_res.err()));
    } else {
        assert!(hub_file.is_file());
        assert!(find_marker_files(&hub_dir, ".shitateya-tmp-", &hub_tmp).is_empty());
    }
    let hub_block = ws.path("hub_blocked/project_hub.json");
    fs::create_dir_all(&hub_block).unwrap();
    let hub_block_app = ShitateyaApp::with_in_memory_presets()
        .with_project_hub_paths(Some(hub_block.clone()), Some(default_proj_dir.clone()));
    let hub_fail = hub_block_app
        .project_hub_flows()
        .set_default_projects_dir(&default_proj_dir.to_string_lossy());
    let hub_leftovers = find_marker_files(hub_block.parent().unwrap(), ".shitateya-tmp-", "");
    println!(
        "HUB_RENAME_FAIL is_err={} leftovers={hub_leftovers:?}",
        hub_fail.is_err()
    );
    assert!(hub_fail.is_err());
    assert!(hub_leftovers.is_empty());

    // 2. 自作プリセット (JsonFilePresetStore)
    let preset_dir = ws.path("presets");
    let preset_id = "custom_preset_916";
    let preset_tmp = format!(".{preset_id}.preset.json.shitateya-tmp-{pid}-1");
    fs::create_dir_all(preset_dir.join(&preset_tmp)).unwrap();
    let preset_store = JsonFilePresetStore::new(&preset_dir);
    let mut preset = builtin_presets().into_iter().next().unwrap();
    preset.id = preset_id.to_string();
    preset.is_builtin = false;
    let preset_res = preset_store.save_preset(&preset);
    println!(
        "PRESET_SAVE ok={} err={:?}",
        preset_res.is_ok(),
        preset_res.as_ref().err()
    );
    if preset_res.is_err() {
        failures.push(format!("preset_save: {:?}", preset_res.err()));
    } else {
        assert!(preset_store.load_preset(preset_id).unwrap().is_some());
        assert!(find_marker_files(&preset_dir, ".shitateya-tmp-", &preset_tmp).is_empty());
    }
    let preset_block_id = "blocked_preset_916";
    fs::create_dir_all(preset_dir.join(format!("{preset_block_id}.preset.json"))).unwrap();
    preset.id = preset_block_id.to_string();
    let preset_fail = preset_store.save_preset(&preset);
    let preset_leftovers = find_marker_files(&preset_dir, ".shitateya-tmp-", &preset_tmp);
    println!(
        "PRESET_RENAME_FAIL is_err={} leftovers={preset_leftovers:?}",
        preset_fail.is_err()
    );
    assert!(preset_fail.is_err());
    assert!(preset_leftovers.is_empty());

    // 3. 場面構成プリセット (JsonFileScenePresetStore)
    let scene_dir = ws.path("scenes");
    let scene_id = "custom_scene_916";
    let scene_tmp = format!(".{scene_id}.json.shitateya-tmp-{pid}-1");
    fs::create_dir_all(scene_dir.join(&scene_tmp)).unwrap();
    let scene_store = JsonFileScenePresetStore::new(&scene_dir);
    let mut scene = builtin_scene_composition_presets()
        .into_iter()
        .next()
        .unwrap();
    scene.id = scene_id.to_string();
    scene.is_builtin = false;
    let scene_res = scene_store.save_scene_preset(&scene);
    println!(
        "SCENE_SAVE ok={} err={:?}",
        scene_res.is_ok(),
        scene_res.as_ref().err()
    );
    if scene_res.is_err() {
        failures.push(format!("scene_save: {:?}", scene_res.err()));
    } else {
        assert!(scene_store.load_scene_preset(scene_id).unwrap().is_some());
        assert!(find_marker_files(&scene_dir, ".shitateya-tmp-", &scene_tmp).is_empty());
    }
    let scene_block_id = "blocked_scene_916";
    fs::create_dir_all(scene_dir.join(format!("{scene_block_id}.json"))).unwrap();
    scene.id = scene_block_id.to_string();
    let scene_fail = scene_store.save_scene_preset(&scene);
    let scene_leftovers = find_marker_files(&scene_dir, ".shitateya-tmp-", &scene_tmp);
    println!(
        "SCENE_RENAME_FAIL is_err={} leftovers={scene_leftovers:?}",
        scene_fail.is_err()
    );
    assert!(scene_fail.is_err());
    assert!(scene_leftovers.is_empty());

    // 4. 素材コピー (LocalAssetFileStore via ShitateyaApp::collect_project_assets)
    let src_file = ws.path("src/sample.png");
    fs::create_dir_all(src_file.parent().unwrap()).unwrap();
    RgbaImage::from_pixel(8, 8, Rgba([10, 120, 220, 255]))
        .save_with_format(&src_file, ImageFormat::Png)
        .unwrap();
    let expected_bytes = fs::read(&src_file).unwrap();
    let proj_file = ws.path("proj/demo.sht");
    let assets_dir = ws.path("proj/demo_assets");
    let copy_tmp = format!(".sample.png.shitateya-copy-{pid}-0");
    fs::create_dir_all(assets_dir.join(&copy_tmp)).unwrap();

    let copy_app = ShitateyaApp::with_in_memory_presets();
    let snap = copy_app
        .create_project(
            "素材コピー検証".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 24,
                background_hex: "#141518".to_string(),
            },
            "test",
        )
        .unwrap();
    copy_app
        .project_flows()
        .add_media_assets(
            &snap.document.id,
            &[src_file.to_string_lossy().into_owned()],
        )
        .unwrap();
    copy_app
        .save_project_to_path(&snap.document.id, &proj_file.to_string_lossy())
        .unwrap();
    let copy_res = copy_app.collect_project_assets(&snap.document.id, "test");
    println!(
        "ASSET_COPY ok={} err={:?}",
        copy_res.is_ok(),
        copy_res.as_ref().err()
    );
    if copy_res.is_err() {
        failures.push(format!("asset_copy: {:?}", copy_res.err()));
    } else {
        let copied_path = assets_dir.join("sample.png");
        assert_eq!(fs::read(&copied_path).unwrap(), expected_bytes);
        assert!(find_marker_files(&assets_dir, ".shitateya-copy-", &copy_tmp).is_empty());
    }

    assert!(
        failures.is_empty(),
        "atomic save failures:\n{}",
        failures.join("\n")
    );
}
