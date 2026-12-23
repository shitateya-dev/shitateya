//! 利用者シナリオ: 記号（#）を含む 3D 材質・テクスチャ参照の収集欠落修正（Issue #739）。
//!
//! 正本: `docs/system/scenarios/asset-links-hash-filenames-739.md`

use std::fs;
use std::path::{Path, PathBuf};

use image::{Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::asset_links::{
    extract_mtl_texture_uris, extract_obj_mtllib_uris, safe_relative_companion_subpath,
};
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    ClipColorAdjustment, ClipPlacementMode, ClipTransform, TimelineClip,
};

fn write_png(path: &Path, rgba: [u8; 4]) {
    fs::create_dir_all(path.parent().unwrap()).expect("mkdir parent");
    RgbaImage::from_pixel(4, 4, Rgba(rgba))
        .save(path)
        .expect("save png");
}

fn find_file_recursive(root: &Path, target_name: &str) -> Option<PathBuf> {
    let entries = fs::read_dir(root).ok()?;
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
fn scenario_obj_mtl_hash_filenames_collected_end_to_end() {
    let root = std::env::temp_dir().join(format!("shitateya_asset_739_{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let src_dir = root.join("src_model");
    let tex_dir = src_dir.join("textures");
    let proj_dir = root.join("project");
    fs::create_dir_all(&tex_dir).expect("mkdir tex_dir");
    fs::create_dir_all(&proj_dir).expect("mkdir proj_dir");

    let obj_text = "\
# leading comment
  # mtllib indented_ignored.mtl
mtllib prop #2.mtl
mtllib hero#1.mtl # primary material
mtllib UPPER #3.MTL # upper ext
mtllib std.mtl
v 0 0 0
v 1 0 0
v 0 1 0
f 1 2 3
";
    let mtl_prop_text = "\
# material comment
  # map_Kd ignored.png
newmtl WoodMat
map_Kd textures/wood #1.png
map_Ka -s 1 1 1 textures/wood  #2.png # ambient
map_Bump textures/brick#3.png # bump map
map_d textures/wood #1 #final.PNG # multi hash upper ext
map_Ke v1.png_pack/glow #4.png # dir has ext substring
map_Ks textures/metal.png # specular note
";
    let mtl_hero_text = "newmtl HeroMat\nKd 0.8 0.2 0.2\n";
    let mtl_upper_text = "newmtl UpperMat\nKd 0.2 0.2 0.8\n";
    let mtl_std_text = "newmtl StdMat\nKd 0.2 0.8 0.2\n";

    let obj_path = src_dir.join("scene.obj");
    fs::write(&obj_path, obj_text).expect("write obj");
    fs::write(src_dir.join("prop #2.mtl"), mtl_prop_text).expect("write prop mtl");
    fs::write(src_dir.join("hero#1.mtl"), mtl_hero_text).expect("write hero mtl");
    fs::write(src_dir.join("UPPER #3.MTL"), mtl_upper_text).expect("write upper mtl");
    fs::write(src_dir.join("std.mtl"), mtl_std_text).expect("write std mtl");
    fs::write(src_dir.join("indented_ignored.mtl"), "newmtl Ignored\n").expect("write ignored mtl");

    write_png(&tex_dir.join("wood #1.png"), [160, 110, 60, 255]);
    write_png(&tex_dir.join("wood  #2.png"), [140, 95, 50, 255]);
    write_png(&tex_dir.join("brick#3.png"), [180, 70, 50, 255]);
    write_png(&tex_dir.join("wood #1 #final.PNG"), [120, 80, 40, 255]);
    write_png(
        &src_dir.join("v1.png_pack").join("glow #4.png"),
        [240, 220, 100, 255],
    );
    write_png(&tex_dir.join("metal.png"), [200, 200, 210, 255]);
    write_png(&tex_dir.join("ignored.png"), [0, 0, 0, 255]);

    // 1. 純粋ドメイン抽出
    let mtls = extract_obj_mtllib_uris(obj_text.as_bytes());
    let texs = extract_mtl_texture_uris(mtl_prop_text.as_bytes());
    println!("EXTRACTED_MTLS={mtls:?}");
    println!("EXTRACTED_TEXS={texs:?}");
    assert_eq!(
        mtls,
        vec!["prop #2.mtl", "hero#1.mtl", "UPPER #3.MTL", "std.mtl"]
    );
    assert_eq!(
        texs,
        vec![
            "textures/wood #1.png",
            "textures/wood  #2.png",
            "textures/brick#3.png",
            "textures/wood #1 #final.PNG",
            "v1.png_pack/glow #4.png",
            "textures/metal.png",
        ]
    );

    // 2. プロジェクト素材収集のエンドツーエンド確認
    let app = ShitateyaApp::new();
    let snap = app
        .create_project(
            "記号付き3D素材収集".to_string(),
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
            name: "3D背景".to_string(),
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
    assert!(report.missing.is_empty(), "missing={:?}", report.missing);

    for expected in [
        "scene.obj",
        "prop #2.mtl",
        "hero#1.mtl",
        "UPPER #3.MTL",
        "std.mtl",
        "wood #1.png",
        "wood  #2.png",
        "brick#3.png",
        "wood #1 #final.PNG",
        "glow #4.png",
        "metal.png",
    ] {
        let found = find_file_recursive(&proj_dir, expected);
        assert!(
            found.is_some(),
            "expected companion file '{expected}' in collected package"
        );
    }
    assert!(find_file_recursive(&proj_dir, "indented_ignored.mtl").is_none());
    assert!(find_file_recursive(&proj_dir, "ignored.png").is_none());

    // 3. 安全性検証の回帰確認
    assert!(safe_relative_companion_subpath("../secret.mtl").is_none());
    assert!(safe_relative_companion_subpath("/etc/passwd").is_none());
    assert!(safe_relative_companion_subpath("data:image/png;base64,AA==").is_none());

    let _ = fs::remove_dir_all(&root);
}
