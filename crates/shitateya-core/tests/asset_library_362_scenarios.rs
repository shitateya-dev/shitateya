//! 利用者シナリオ: 作品横断の共有素材ライブラリー（3Dモデル・画像・音声の保存、
//! 自動サムネイル・造形スペック・制作レシピカード・横断検索・元ファイル削除後の別作品取り込み・
//! OBJ+MTL+テクスチャ同梱とパストラバーサル防御）（Issue #362）

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::asset_library::domain::{
    AssetCreationRecipe, AssetLibraryKind, AssetLibraryQuery, SaveAssetToLibraryRequest,
    UpdateAssetLibraryEntryRequest, THUMBNAIL_DIMENSION_PX,
};
use shitateya_core::features::project::domain::{CanvasSpec, Model3dLayerSpec};

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_asset_lib362_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create scratch dir");
        Self(dir)
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.0.join(rel)
    }

    fn path_str(&self, rel: &str) -> String {
        self.path(rel).to_string_lossy().into_owned()
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn build_product_speaker_glb() -> Vec<u8> {
    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut indices: Vec<u16> = Vec::new();

    let mut push_box = |min: [f32; 3], max: [f32; 3]| {
        let base = positions.len() as u16;
        let [x0, y0, z0] = min;
        let [x1, y1, z1] = max;
        positions.extend_from_slice(&[
            [x0, y0, z1],
            [x1, y0, z1],
            [x1, y1, z1],
            [x0, y1, z1],
            [x0, y0, z0],
            [x1, y0, z0],
            [x1, y1, z0],
            [x0, y1, z0],
        ]);
        let faces: [[u16; 6]; 6] = [
            [0, 1, 2, 0, 2, 3],
            [5, 4, 7, 5, 7, 6],
            [4, 0, 3, 4, 3, 7],
            [1, 5, 6, 1, 6, 2],
            [3, 2, 6, 3, 6, 7],
            [4, 5, 1, 4, 1, 0],
        ];
        for face in faces {
            for idx in face {
                indices.push(base + idx);
            }
        }
    };

    // Main speaker chassis + tweeter dome block
    push_box([-0.9, -1.2, -0.6], [0.9, 1.2, 0.6]);
    push_box([-0.4, 0.3, 0.6], [0.4, 0.9, 0.85]);

    let mut bin = Vec::new();
    let pos_offset = bin.len();
    for p in &positions {
        for c in p {
            bin.extend_from_slice(&c.to_le_bytes());
        }
    }
    let pos_len = bin.len() - pos_offset;

    let idx_offset = bin.len();
    for idx in &indices {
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
                "name": "PrecisionSpeaker",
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

fn write_test_png(path: &Path, width: u32, height: u32) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create png parent dir");
    }
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            img.put_pixel(
                x,
                y,
                Rgba([
                    ((x * 255) / width.max(1)) as u8,
                    ((y * 255) / height.max(1)) as u8,
                    180,
                    255,
                ]),
            );
        }
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("write png");
}

#[test]
fn scenario_save_glb_with_recipe_search_and_reuse_in_project_b_after_deleting_source() {
    let scratch = ScratchDir::new("glb_cross_project");
    let lib_root = scratch.path("shared_library");
    let source_glb = scratch.path("work_a/studio_speaker.glb");
    fs::create_dir_all(source_glb.parent().unwrap()).expect("create work_a dir");
    fs::write(&source_glb, build_product_speaker_glb()).expect("write speaker glb");

    let trimesh_script = r#"import trimesh

body = trimesh.creation.box(extents=[1.8, 2.4, 1.2])
tweeter = trimesh.creation.cylinder(radius=0.35, height=0.25, sections=48)
scene = trimesh.Scene([body, tweeter])
scene.export("studio_speaker.glb")
"#;

    let app_a = ShitateyaApp::with_in_memory_presets().with_asset_library_dir(&lib_root);
    let saved = app_a
        .save_asset_to_library(SaveAssetToLibraryRequest {
            source_path: source_glb.to_string_lossy().into_owned(),
            title: "精密スタジオスピーカー".to_string(),
            kind: None,
            recipe: AssetCreationRecipe {
                language: Some("python".to_string()),
                script: Some(trimesh_script.to_string()),
                prompt: Some(
                    "アルミ削り出し筐体と透明ガラスカバーを備えた高級スタジオモニタースピーカー"
                        .to_string(),
                ),
                quality_notes: "ベベル0.5mm、滑らかな法線、透明ガラスカバー".to_string(),
                style_summary: "精密プロダクト調・スタジオ照明".to_string(),
                tags: vec![
                    "product".to_string(),
                    "speaker".to_string(),
                    "precision".to_string(),
                ],
                rating: 5,
            },
            source_project: Some("Project A - Product Launch".to_string()),
        })
        .expect("save glb to shared asset library");

    assert_eq!(saved.kind, AssetLibraryKind::Model3d);
    assert_eq!(saved.original_filename, "studio_speaker.glb");
    assert_eq!(saved.recipe.language.as_deref(), Some("python"));
    assert_eq!(saved.recipe.script.as_deref(), Some(trimesh_script));
    assert_eq!(
        saved.recipe.quality_notes,
        "ベベル0.5mm、滑らかな法線、透明ガラスカバー"
    );
    assert_eq!(saved.recipe.style_summary, "精密プロダクト調・スタジオ照明");
    assert_eq!(saved.recipe.tags, vec!["product", "speaker", "precision"]);
    assert_eq!(saved.recipe.rating, 5);

    // Verify metadata.json, recipe_script.txt, and 256x256 thumbnail.png on disk
    let entry_dir = lib_root.join("entries").join(&saved.id);
    assert!(entry_dir.join("metadata.json").is_file());
    assert!(entry_dir.join("recipe_script.txt").is_file());
    assert_eq!(
        fs::read_to_string(entry_dir.join("recipe_script.txt")).expect("read recipe_script.txt"),
        trimesh_script
    );

    let thumb_path = app_a
        .resolve_asset_library_thumbnail_path(&saved)
        .expect("resolve thumbnail")
        .expect("thumbnail path present");
    let thumb_bytes = fs::read(&thumb_path).expect("read thumbnail png");
    assert!(!thumb_bytes.is_empty());
    let thumb_img = image::load_from_memory(&thumb_bytes)
        .expect("decode thumbnail png")
        .to_rgba8();
    assert_eq!(
        thumb_img.dimensions(),
        (THUMBNAIL_DIMENSION_PX, THUMBNAIL_DIMENSION_PX)
    );

    // Verify extracted 3D geometry specs
    let geom = saved.geometry.as_ref().expect("geometry specs extracted");
    assert_eq!(geom.format, "glb");
    assert!(geom.vertex_count > 0);
    assert!(geom.triangle_count > 0);
    assert!(geom.bounds_size[0] > 0.0 && geom.bounds_size[1] > 0.0 && geom.bounds_size[2] > 0.0);

    // Separate app instance (simulating another session / project) searches by Japanese keyword, tag, and kind
    let app_b = ShitateyaApp::with_in_memory_presets().with_asset_library_dir(&lib_root);
    let by_jp_keyword = app_b
        .search_asset_library(&AssetLibraryQuery {
            text: Some("ベベル".to_string()),
            kind: Some(AssetLibraryKind::Model3d),
            tags: vec!["speaker".to_string()],
            min_rating: Some(5),
            limit: Some(10),
        })
        .expect("search by Japanese keyword and tag");
    assert_eq!(by_jp_keyword.len(), 1);
    assert_eq!(by_jp_keyword[0].id, saved.id);

    let fetched = app_b
        .get_asset_library_entry(&saved.id)
        .expect("get entry from separate app instance");
    assert_eq!(fetched.recipe.script.as_deref(), Some(trimesh_script));
    assert_eq!(
        fetched.recipe.quality_notes,
        "ベベル0.5mm、滑らかな法線、透明ガラスカバー"
    );

    // Create a brand-new Project B on disk, import from library, then DELETE the original source file
    let proj_b_path = scratch.path_str("project_b/cm_project_b.sht");
    let proj_b = app_b
        .create_project(
            "Project B - Autumn CM".to_string(),
            CanvasSpec {
                width: 640,
                height: 360,
                fps: 30,
                background_hex: "#10141c".to_string(),
            },
            "test",
        )
        .expect("create project B");
    app_b
        .save_project_to_path(&proj_b.document.id, &proj_b_path)
        .expect("save initial project B");

    let (imported, after_import) = app_b
        .import_library_asset_to_project(&proj_b.document.id, &saved.id, "test")
        .expect("import library asset into project B");
    assert!(
        imported.imported_path.contains("library_imports"),
        "expected project-local library_imports copy, got {}",
        imported.imported_path
    );
    assert!(Path::new(&imported.imported_path).is_file());
    assert!(after_import
        .document
        .media_pool
        .iter()
        .any(|asset| asset.id == imported.media_asset_id));
    assert!(imported
        .entry
        .used_in_projects
        .iter()
        .any(|p| p == "Project B - Autumn CM"));

    // Delete original source file outside the library!
    fs::remove_file(&source_glb).expect("delete original source glb");
    assert!(!source_glb.exists());

    // Place imported 3D model onto Project B canvas, save, reopen in a fresh app instance, and render
    app_b
        .add_model3d_layer(
            &proj_b.document.id,
            "Imported Speaker".to_string(),
            imported.imported_path.clone(),
            Model3dLayerSpec::default(),
            "test",
        )
        .expect("add 3D layer from imported library asset");
    app_b
        .save_project_to_path(&proj_b.document.id, &proj_b_path)
        .expect("save project B with 3D layer");

    let app_reopen = ShitateyaApp::with_in_memory_presets().with_asset_library_dir(&lib_root);
    let reopened = app_reopen
        .open_project_from_path(&proj_b_path, "test")
        .expect("reopen project B after original source deletion");
    let preview = app_reopen
        .render_project_preview(&reopened.document.id)
        .expect("render reopened project B with imported 3D model");
    assert!(!preview.bytes.is_empty());

    // Update metadata & verify persistence
    let updated = app_reopen
        .update_asset_library_entry(UpdateAssetLibraryEntryRequest {
            entry_id: saved.id.clone(),
            title: Some("精密スタジオスピーカー v2".to_string()),
            rating: Some(4),
            ..Default::default()
        })
        .expect("update entry");
    assert_eq!(updated.title, "精密スタジオスピーカー v2");
    assert_eq!(updated.recipe.rating, 4);
}

#[test]
fn scenario_obj_mtl_texture_companion_bundling_blocks_traversal_and_imports_cleanly() {
    let scratch = ScratchDir::new("obj_companions");
    let lib_root = scratch.path("shared_library");
    let work_dir = scratch.path("work_obj");
    fs::create_dir_all(work_dir.join("textures")).expect("create work_obj/textures");

    // A secret sibling file outside work_obj that must NEVER be bundled via `../`
    let secret_outside = scratch.path("escape_secret.mtl");
    fs::write(&secret_outside, "newmtl Secret\nKd 1 0 0\n").expect("write outside mtl");

    let tex_path = work_dir.join("textures/brass.png");
    write_test_png(&tex_path, 32, 32);

    let mtl_path = work_dir.join("desk_lamp.mtl");
    fs::write(
        &mtl_path,
        "newmtl WarmBrass\nKd 0.85 0.68 0.35\nmap_Kd textures/brass.png\n",
    )
    .expect("write desk_lamp.mtl");

    let obj_path = work_dir.join("desk_lamp.obj");
    fs::write(
        &obj_path,
        "\
mtllib desk_lamp.mtl
mtllib ../escape_secret.mtl
v -0.6 -0.6 0.0
v 0.6 -0.6 0.0
v 0.0 0.8 0.0
v 0.0 0.0 0.7
usemtl WarmBrass
f 1 2 3
f 1 2 4
f 2 3 4
f 3 1 4
",
    )
    .expect("write desk_lamp.obj");

    let app = ShitateyaApp::with_in_memory_presets().with_asset_library_dir(&lib_root);
    let saved = app
        .save_asset_to_library(SaveAssetToLibraryRequest {
            source_path: obj_path.to_string_lossy().into_owned(),
            title: "真鍮デスクランプ".to_string(),
            kind: None,
            recipe: AssetCreationRecipe {
                language: Some("python".to_string()),
                script: Some("# generated via cadquery".to_string()),
                quality_notes: "真鍮ヘアライン質感・面取り仕上げ".to_string(),
                style_summary: "北欧インダストリアル照明".to_string(),
                tags: vec!["lamp".to_string(), "brass".to_string()],
                rating: 5,
                ..Default::default()
            },
            source_project: None,
        })
        .expect("save obj with mtl and texture companions");

    assert_eq!(saved.kind, AssetLibraryKind::Model3d);
    assert!(saved
        .companion_rel_paths
        .contains(&"asset/desk_lamp.mtl".to_string()));
    assert!(saved
        .companion_rel_paths
        .contains(&"asset/textures/brass.png".to_string()));
    assert!(
        !saved
            .companion_rel_paths
            .iter()
            .any(|p| p.contains("escape_secret")),
        "path traversal companion must be blocked: {:?}",
        saved.companion_rel_paths
    );

    let geom = saved.geometry.as_ref().expect("obj geometry specs");
    assert_eq!(geom.format, "obj");
    assert!(geom.vertex_count >= 4);
    assert_eq!(geom.triangle_count, 4);
    assert!(geom.material_count >= 1);

    // Delete the entire original source directory!
    fs::remove_dir_all(&work_dir).expect("delete original work_obj directory");
    assert!(!obj_path.exists());

    // Import into Project B and verify companions were copied alongside desk_lamp.obj
    let proj_b_path = scratch.path_str("proj_b_obj/interior.sht");
    let proj_b = app
        .create_project(
            "Interior Showcase".to_string(),
            CanvasSpec {
                width: 480,
                height: 360,
                fps: 30,
                background_hex: "#12151c".to_string(),
            },
            "test",
        )
        .expect("create project B");
    app.save_project_to_path(&proj_b.document.id, &proj_b_path)
        .expect("save project B");

    let (imported, _) = app
        .import_library_asset_to_project(&proj_b.document.id, &saved.id, "test")
        .expect("import obj into project B");
    let import_dir = Path::new(&imported.imported_path)
        .parent()
        .expect("import dir");
    assert!(import_dir.join("desk_lamp.obj").is_file());
    assert!(import_dir.join("desk_lamp.mtl").is_file());
    assert!(import_dir.join("textures/brass.png").is_file());

    // Render imported OBJ with its bundled MTL in Project B
    app.add_model3d_layer(
        &proj_b.document.id,
        "Desk Lamp".to_string(),
        imported.imported_path,
        Model3dLayerSpec::default(),
        "test",
    )
    .expect("add obj 3D layer");
    let preview = app
        .render_project_preview(&proj_b.document.id)
        .expect("render obj 3D layer");
    assert!(!preview.bytes.is_empty());
}

#[test]
fn scenario_image_stl_and_audio_assets_generate_thumbnails_gracefully_and_support_deletion() {
    let scratch = ScratchDir::new("multi_kind");
    let lib_root = scratch.path("shared_library");
    let app = ShitateyaApp::with_in_memory_presets().with_asset_library_dir(&lib_root);

    let png_path = scratch.path("backdrop.png");
    write_test_png(&png_path, 400, 200);

    let stl_path = scratch.path("bracket.stl");
    fs::write(&stl_path, "solid bracket\nendsolid bracket\n").expect("write dummy stl");

    let wav_path = scratch.path("chime.wav");
    fs::write(&wav_path, b"RIFF\x24\x00\x00\x00WAVEfmt ").expect("write dummy wav");

    let saved_img = app
        .save_asset_to_library(SaveAssetToLibraryRequest {
            source_path: png_path.to_string_lossy().into_owned(),
            title: "スタジオグラデーション背景".to_string(),
            kind: None,
            recipe: AssetCreationRecipe::default(),
            source_project: None,
        })
        .expect("save image");
    assert_eq!(saved_img.kind, AssetLibraryKind::Image);
    let img_thumb = app
        .read_asset_library_thumbnail(&saved_img.id)
        .expect("read image thumb")
        .expect("image thumb bytes");
    assert_eq!(
        image::load_from_memory(&img_thumb)
            .expect("decode image thumb")
            .to_rgba8()
            .dimensions(),
        (THUMBNAIL_DIMENSION_PX, THUMBNAIL_DIMENSION_PX)
    );

    // Unsupported-for-3d-render `.stl` and `.wav` must NEVER fail saving; they get styled placeholder thumbnails
    let saved_stl = app
        .save_asset_to_library(SaveAssetToLibraryRequest {
            source_path: stl_path.to_string_lossy().into_owned(),
            title: "試作ブラケット STL".to_string(),
            kind: None,
            recipe: AssetCreationRecipe::default(),
            source_project: None,
        })
        .expect("save stl gracefully");
    assert_eq!(saved_stl.kind, AssetLibraryKind::Model3d);
    assert!(app
        .read_asset_library_thumbnail(&saved_stl.id)
        .expect("read stl thumb")
        .is_some());

    let saved_wav = app
        .save_asset_to_library(SaveAssetToLibraryRequest {
            source_path: wav_path.to_string_lossy().into_owned(),
            title: "通知チャイム音".to_string(),
            kind: None,
            recipe: AssetCreationRecipe::default(),
            source_project: None,
        })
        .expect("save wav gracefully");
    assert_eq!(saved_wav.kind, AssetLibraryKind::Audio);
    assert!(app
        .read_asset_library_thumbnail(&saved_wav.id)
        .expect("read wav thumb")
        .is_some());

    // Delete entry and confirm removal
    app.delete_asset_library_entry(&saved_wav.id)
        .expect("delete wav entry");
    assert!(app.get_asset_library_entry(&saved_wav.id).is_err());
    let remaining = app
        .search_asset_library(&AssetLibraryQuery::default())
        .expect("list remaining");
    assert_eq!(remaining.len(), 2);
}
