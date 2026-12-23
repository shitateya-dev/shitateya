use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::asset_links::extract_mtl_texture_uris;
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

fn find_file_recursive(dir: &Path, target_name: &str) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_file_recursive(&path, target_name) {
                return Some(found);
            }
        } else if path.file_name().and_then(|n| n.to_str()) == Some(target_name) {
            return Some(path);
        }
    }
    None
}

#[test]
fn collect_project_assets_includes_pbr_and_extended_mtl_texture_directives() {
    let mtl_text = "\
newmtl pbr_mat
map_Kd albedo.png
map_Ns -boost 1.5 spec #1.png
map_Pr -cc on rough  #2.png
map_Pm metal.png # metallic
map_Ps sheen.png
norm normal #3.PNG
disp height.png
decal sticker.png
refl env.hdr
";
    let expected_texs = vec![
        "albedo.png".to_string(),
        "spec #1.png".to_string(),
        "rough  #2.png".to_string(),
        "metal.png".to_string(),
        "sheen.png".to_string(),
        "normal #3.PNG".to_string(),
        "height.png".to_string(),
        "sticker.png".to_string(),
        "env.hdr".to_string(),
    ];

    let extracted = extract_mtl_texture_uris(mtl_text.as_bytes());
    println!("EXTRACTED={extracted:?}");

    // E2E collect_project_assets
    let root = unique_temp_dir("shitateya-pbr-mtl-819");
    let src_dir = root.join("src");
    let proj_dir = root.join("proj");
    fs::create_dir_all(&src_dir).expect("create src dir");
    fs::create_dir_all(&proj_dir).expect("create proj dir");

    let obj_path = src_dir.join("pbr_prop.obj");
    fs::write(
        &obj_path,
        "mtllib pbr_prop.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n",
    )
    .expect("write obj");
    fs::write(src_dir.join("pbr_prop.mtl"), mtl_text).expect("write mtl");
    for tex in &expected_texs {
        fs::write(src_dir.join(tex), b"fake-tex").expect("write tex");
    }

    let app = ShitateyaApp::new();
    let snap = app
        .create_project(
            "PBR素材収集".to_string(),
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
        TimelineClip {
            id: "obj_clip".to_string(),
            name: "PBRモデル".to_string(),
            source_path: obj_path.to_string_lossy().to_string(),
            start_ms: 0,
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
        },
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add obj clip");

    let sht_path = proj_dir.join("work.sht");
    app.save_project_to_path(&pid, &sht_path.to_string_lossy())
        .expect("save project");
    let report = app
        .collect_project_assets(&pid, "gui")
        .expect("collect assets");
    let collected_dir = proj_dir.join("work_assets");
    let missing: Vec<String> = expected_texs
        .iter()
        .filter(|name| find_file_recursive(&collected_dir, name).is_none())
        .cloned()
        .collect();
    println!("REPORT_MISSING={:?}", report.missing);
    println!("MISSING_IN_PACKAGE={missing:?}");

    let _ = fs::remove_dir_all(&root);

    assert_eq!(extracted, expected_texs);

    // Non-finite values following -o/-s/-t must not be consumed as numeric option arguments.
    let nonfinite_opt = "map_Kd -o NaN.png\nmap_Pr -s inf.png\n";
    assert_eq!(
        extract_mtl_texture_uris(nonfinite_opt.as_bytes()),
        vec!["NaN.png".to_string(), "inf.png".to_string()]
    );
    let nonfinite_bare = "map_Kd -o NaN bare.png\n";
    assert_eq!(
        extract_mtl_texture_uris(nonfinite_bare.as_bytes()),
        vec!["NaN bare.png".to_string()]
    );

    assert!(report.missing.is_empty(), "missing={:?}", report.missing);
    assert!(
        missing.is_empty(),
        "expected PBR textures in collected package, missing={missing:?}"
    );
}
