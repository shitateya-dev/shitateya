use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    ClipColorAdjustment, ClipPlacementMode, ClipTransform, TimelineClip,
};

fn unique_temp_dir(prefix: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system time")
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("{prefix}-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn make_obj_clip(id: &str, name: &str, path: &std::path::Path, start_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: path.to_string_lossy().to_string(),
        start_ms,
        duration_ms: 1_000,
        source_in_ms: 0,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        muted: true,
        fade_in_ms: 0,
        fade_out_ms: 0,
        fit_mode: None,
    }
}

#[test]
fn list_missing_assets_detects_missing_obj_mtl_and_textures() {
    let root = unique_temp_dir("shitateya-obj-missing-829");
    let dir1 = root.join("case1");
    let dir2 = root.join("case2");
    let dir2_mtl = dir2.join("materials");
    fs::create_dir_all(&dir1).expect("create dir1");
    fs::create_dir_all(&dir2_mtl).expect("create dir2_mtl");

    // Case 1: OBJ exists, referenced MTL missing
    let obj1 = dir1.join("scene.obj");
    fs::write(
        &obj1,
        "mtllib missing.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n",
    )
    .expect("write obj1");

    // Case 2: OBJ + MTL exist; textures/albedo.png missing from both roots; obj_side.png exists at OBJ root
    let obj2 = dir2.join("scene2.obj");
    let mtl2 = dir2_mtl.join("mat.mtl");
    fs::write(
        &obj2,
        "mtllib materials/mat.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n",
    )
    .expect("write obj2");
    fs::write(
        &mtl2,
        "newmtl m\nmap_Kd textures/albedo.png\nmap_Ka obj_side.png\n",
    )
    .expect("write mtl2");
    fs::write(dir2.join("obj_side.png"), b"fake-png").expect("write obj_side.png");

    let app = ShitateyaApp::new();
    let snap = app
        .create_project(
            "OBJ欠落検知".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 24,
                background_hex: "#10141e".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = snap.document.id.clone();
    app.add_timeline_clip(
        &pid,
        "v1",
        make_obj_clip("c1", "欠落MTL", &obj1, 0),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add clip 1");
    app.add_timeline_clip(
        &pid,
        "v1",
        make_obj_clip("c2", "欠落TEX", &obj2, 1_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add clip 2");

    let missing_paths: Vec<String> = app
        .list_missing_assets(&pid)
        .expect("list missing assets")
        .into_iter()
        .map(|r| r.path)
        .collect();
    println!("MISSING_BEFORE_OR_AFTER={missing_paths:?}");

    // Case 3: Restore missing files -> 0 missing
    fs::write(dir1.join("missing.mtl"), "newmtl m\nKd 1 1 1\n").expect("restore mtl1");
    fs::create_dir_all(dir2_mtl.join("textures")).expect("create textures dir");
    fs::write(dir2_mtl.join("textures/albedo.png"), b"fake-png").expect("restore albedo");
    let missing_after_restore = app
        .list_missing_assets(&pid)
        .expect("list missing restored");
    println!("MISSING_AFTER_RESTORE={}", missing_after_restore.len());

    let _ = fs::remove_dir_all(&root);

    assert_eq!(
        missing_paths.len(),
        2,
        "expected 2 missing OBJ companions, got {missing_paths:?}"
    );
    assert!(missing_paths.iter().any(|p| p.ends_with("missing.mtl")));
    assert!(missing_paths
        .iter()
        .any(|p| p.ends_with("textures/albedo.png")));
    assert!(!missing_paths.iter().any(|p| p.ends_with("obj_side.png")));
    assert!(missing_after_restore.is_empty());
}
