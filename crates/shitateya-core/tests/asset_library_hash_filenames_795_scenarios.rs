use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::asset_library::domain::{
    extract_mtl_texture_refs, extract_obj_companion_refs, AssetCreationRecipe, AssetLibraryKind,
    SaveAssetToLibraryRequest,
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

#[test]
fn asset_library_preserves_hash_and_consecutive_spaces_in_obj_and_mtl_companions() {
    let obj_text = "\
# leading comment
mtllib prop #2.mtl
mtllib hero#1.mtl
mtllib UPPER #3.MTL
mtllib std.mtl # trailing comment
v 0 0 0
v 1 0 0
v 0 1 0
f 1 2 3
";
    let mtl_text = "\
newmtl wood
map_Kd wood #1.png
map_Ka wood  #2.png
map_Ks -s 1 1 wood #1 #final.PNG
map_Bump v1.png_pack/glow #4.png # bump comment
map_d alpha.png # opacity
map_Ke -o 0.5 0.5 -bm 1.0 emit.png
";

    let extracted_mtls = extract_obj_companion_refs(obj_text);
    let extracted_texs = extract_mtl_texture_refs(mtl_text);
    println!("EXTRACTED_MTLS={extracted_mtls:?}");
    println!("EXTRACTED_TEXS={extracted_texs:?}");

    let expected_mtls = vec![
        "prop #2.mtl".to_string(),
        "hero#1.mtl".to_string(),
        "UPPER #3.MTL".to_string(),
        "std.mtl".to_string(),
    ];
    let expected_texs = vec![
        "wood #1.png".to_string(),
        "wood  #2.png".to_string(),
        "wood #1 #final.PNG".to_string(),
        "v1.png_pack/glow #4.png".to_string(),
        "alpha.png".to_string(),
        "emit.png".to_string(),
    ];

    // Full-stack E2E via ShitateyaApp shared asset library save
    let root = unique_temp_dir("shitateya-lib-hash-795");
    let src_dir = root.join("src");
    let lib_dir = root.join("lib");
    fs::create_dir_all(src_dir.join("v1.png_pack")).expect("create pack dir");

    let obj_path = src_dir.join("scene.obj");
    fs::write(&obj_path, obj_text).expect("write obj");
    for mtl in &expected_mtls {
        let body = if mtl == "prop #2.mtl" {
            mtl_text
        } else {
            "newmtl m\nKd 0.8 0.8 0.8\n"
        };
        fs::write(src_dir.join(mtl), body).expect("write mtl");
    }
    for tex in &expected_texs {
        fs::write(src_dir.join(tex), b"fake-png").expect("write texture");
    }

    let app = ShitateyaApp::with_in_memory_presets().with_asset_library_dir(&lib_dir);
    let saved = app
        .save_asset_to_library(SaveAssetToLibraryRequest {
            source_path: obj_path.to_string_lossy().into_owned(),
            title: "記号付き3D".to_string(),
            kind: Some(AssetLibraryKind::Model3d),
            recipe: AssetCreationRecipe::default(),
            source_project: None,
        })
        .expect("save asset library entry");
    println!("SAVED_COMPANIONS={:?}", saved.companion_rel_paths);

    let asset_dir = lib_dir.join("entries").join(&saved.id).join("asset");
    let missing: Vec<String> = expected_mtls
        .iter()
        .chain(expected_texs.iter())
        .filter(|rel| !asset_dir.join(rel).is_file())
        .cloned()
        .collect();
    println!("MISSING_FILES={missing:?}");

    let _ = fs::remove_dir_all(&root);

    assert_eq!(extracted_mtls, expected_mtls);
    assert_eq!(extracted_texs, expected_texs);
    assert!(missing.is_empty(), "missing copied companions: {missing:?}");
}
