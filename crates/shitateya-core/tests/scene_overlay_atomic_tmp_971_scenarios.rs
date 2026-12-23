use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct DirGuard(PathBuf);

impl Drop for DirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn create_isolated_test_dir(tag: &str) -> DirGuard {
    let pid = std::process::id();
    for _ in 0..100 {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("shitateya_test_971_{tag}_{pid}_{seq}"));
        match fs::create_dir(&dir) {
            Ok(()) => return DirGuard(dir),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => panic!("failed to create test dir {}: {err}", dir.display()),
        }
    }
    panic!("exhausted isolated test dir attempts");
}

fn sanitize_token(raw: &str) -> String {
    raw.chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
                ch
            } else {
                '_'
            }
        })
        .collect()
}

fn list_overlay_tmps(dir: &Path) -> Vec<String> {
    let mut found = Vec::new();
    for entry in fs::read_dir(dir).expect("read overlay dir").flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(".overlay_") && name.ends_with(".tmp") {
            found.push(name);
        }
    }
    found.sort();
    found
}

fn extract_hash_from_overlay_filename(filename: &str) -> String {
    let stem = filename
        .strip_suffix(".png")
        .expect("overlay filename ends with .png");
    stem.rsplit('_')
        .next()
        .expect("overlay filename contains hash")
        .to_string()
}

#[test]
fn scene_preset_overlay_write_preserves_colliding_tmp_and_leaves_no_residue_971() {
    let ws = create_isolated_test_dir("ws");
    let pid = std::process::id();
    let img_1 = ws.0.join("slot1.png");
    let img_2 = ws.0.join("slot2.png");
    RgbaImage::from_pixel(64, 64, Rgba([40, 120, 200, 255]))
        .save_with_format(&img_1, ImageFormat::Png)
        .expect("save slot1");
    RgbaImage::from_pixel(64, 64, Rgba([200, 100, 60, 255]))
        .save_with_format(&img_2, ImageFormat::Png)
        .expect("save slot2");

    let app = ShitateyaApp::with_in_memory_presets();
    let canvas = CanvasSpec {
        width: 320,
        height: 180,
        fps: 24,
        background_hex: "#141518".to_string(),
    };

    // 1. 基準プロジェクトへ演出テンプレートを適用して生成オーバーレイ PNG のハッシュを確認
    let proj_1 = app
        .create_project("OverlayBase971".to_string(), canvas.clone(), "gui")
        .expect("create project 1")
        .document
        .id;
    let overlay_dir_1 = std::env::temp_dir()
        .join("shitateya_generated_overlays")
        .join(sanitize_token(&proj_1));
    let _g1 = DirGuard(overlay_dir_1.clone());

    let (_, assets_1) = app
        .add_media_assets(
            &proj_1,
            &[
                img_1.to_string_lossy().into_owned(),
                img_2.to_string_lossy().into_owned(),
            ],
            "gui",
        )
        .expect("add assets 1");
    let ids_1: Vec<String> = assets_1.iter().map(|a| a.id.clone()).collect();
    let (_, outcome_1) = app
        .apply_scene_composition_preset(
            &proj_1,
            "builtin_scene_filmstrip_2up_vertical",
            &ids_1,
            0,
            Some(1_000),
            true,
            "test",
        )
        .expect("apply preset 1");
    let overlay_path_1 = outcome_1
        .overlay_asset_path
        .expect("overlay PNG generated for filmstrip preset");
    let overlay_name = Path::new(&overlay_path_1)
        .file_name()
        .expect("overlay filename")
        .to_string_lossy()
        .into_owned();
    let hash = extract_hash_from_overlay_filename(&overlay_name);
    assert!(
        list_overlay_tmps(&overlay_dir_1).is_empty(),
        "baseline apply must leave no temp files"
    );

    // 2. 別プロジェクトの保存先へ旧形式（連番なし）および連番付きの仮保存ファイルを事前配置して衝突回避を検証
    let proj_2 = app
        .create_project("OverlayCollision971".to_string(), canvas, "gui")
        .expect("create project 2")
        .document
        .id;
    let overlay_dir_2 = std::env::temp_dir()
        .join("shitateya_generated_overlays")
        .join(sanitize_token(&proj_2));
    let _g2 = DirGuard(overlay_dir_2.clone());
    fs::create_dir_all(&overlay_dir_2).expect("create overlay_dir_2");

    let legacy_tmp_name = format!(".overlay_{hash}_{pid}.tmp");
    let legacy_tmp_path = overlay_dir_2.join(&legacy_tmp_name);
    let foreign_bytes = b"FOREIGN_SCENE_OVERLAY_TEMP";
    fs::write(&legacy_tmp_path, foreign_bytes).expect("write legacy colliding tmp");

    let mut expected_tmps = vec![legacy_tmp_name];
    for seq in 1..=3u64 {
        let name = format!(".overlay_{hash}_{pid}_{seq}.tmp");
        fs::write(overlay_dir_2.join(&name), foreign_bytes).expect("write seq colliding tmp");
        expected_tmps.push(name);
    }
    expected_tmps.sort();

    let (_, assets_2) = app
        .add_media_assets(
            &proj_2,
            &[
                img_1.to_string_lossy().into_owned(),
                img_2.to_string_lossy().into_owned(),
            ],
            "gui",
        )
        .expect("add assets 2");
    let ids_2: Vec<String> = assets_2.iter().map(|a| a.id.clone()).collect();
    let (_, outcome_2) = app
        .apply_scene_composition_preset(
            &proj_2,
            "builtin_scene_filmstrip_2up_vertical",
            &ids_2,
            0,
            Some(1_000),
            true,
            "test",
        )
        .expect("apply preset 2 with colliding tmp files");
    let overlay_path_2 = outcome_2
        .overlay_asset_path
        .expect("overlay PNG generated for project 2");
    let overlay_bytes_2 = fs::read(&overlay_path_2).expect("read overlay PNG 2");
    assert!(overlay_bytes_2.starts_with(b"\x89PNG\r\n\x1a\n"));

    assert!(
        legacy_tmp_path.is_file(),
        "pre-existing legacy temp file must NOT be overwritten or deleted"
    );
    assert_eq!(
        list_overlay_tmps(&overlay_dir_2),
        expected_tmps,
        "only pre-existing foreign temp files should remain"
    );
    for name in &expected_tmps {
        assert_eq!(
            fs::read(overlay_dir_2.join(name)).expect("read foreign tmp"),
            foreign_bytes,
            "pre-existing foreign temp file {name} must remain byte-for-byte intact"
        );
    }
}
