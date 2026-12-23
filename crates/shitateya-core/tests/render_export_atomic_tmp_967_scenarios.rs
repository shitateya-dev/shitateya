use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::render::domain::ImageExportFormat;

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct DirGuard(PathBuf);

impl Drop for DirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct FileGuard(PathBuf);

impl Drop for FileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn create_isolated_test_dir(tag: &str) -> DirGuard {
    let pid = std::process::id();
    for _ in 0..100 {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("shitateya_test_967_{tag}_{pid}_{seq}"));
        match fs::create_dir(&dir) {
            Ok(()) => return DirGuard(dir),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => panic!("failed to create test dir {}: {err}", dir.display()),
        }
    }
    panic!("exhausted isolated test dir attempts");
}

fn list_tmp_files(dir: &Path, marker: &str) -> Vec<String> {
    let mut found = Vec::new();
    for entry in fs::read_dir(dir).expect("read dir").flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.contains(marker) {
            found.push(name);
        }
    }
    found.sort();
    found
}

#[test]
fn render_export_project_image_rejects_invalid_targets_and_replaces_atomically_967() {
    let app = ShitateyaApp::with_in_memory_presets();
    let project_id = app
        .create_project(
            "RenderExportAtomic967".to_string(),
            CanvasSpec {
                width: 64,
                height: 64,
                fps: 24,
                background_hex: "#204060".to_string(),
            },
            "gui",
        )
        .expect("create project")
        .document
        .id;

    let ws = create_isolated_test_dir("ws");
    let pid = std::process::id();

    // 1. 空白のみ・空文字・既存フォルダ指定は余計な一時ファイルを作らず即エラー拒否
    let _ws_file_guard = FileGuard(PathBuf::from("   "));
    assert!(
        app.export_project_image(&project_id, "", ImageExportFormat::Png)
            .is_err(),
        "empty output_path must be rejected"
    );
    assert!(
        app.export_project_image(&project_id, "   ", ImageExportFormat::Png)
            .is_err(),
        "whitespace-only output_path must be rejected"
    );

    let existing_dir = ws.0.join("existing_dir");
    fs::create_dir_all(&existing_dir).expect("create existing_dir");
    assert!(
        app.export_project_image(
            &project_id,
            &existing_dir.to_string_lossy(),
            ImageExportFormat::Png
        )
        .is_err(),
        "directory output_path must be rejected"
    );
    assert!(
        list_tmp_files(&ws.0, ".shitateya-tmp-").is_empty(),
        "rejected directory target must not leave temp files"
    );

    // 2. 候補と同名の一時ファイルが事前配置されていても上書き・削除せず別名で正常完了
    let out_dir = ws.0.join("out_collision");
    fs::create_dir_all(&out_dir).expect("create out_dir");
    let target_png = out_dir.join("export.png");
    let foreign_bytes = b"FOREIGN_RENDER_TEMP_FILE";
    let mut precreated_tmps = Vec::new();
    for seq in 0..=5u64 {
        let name = format!(".export.png.shitateya-tmp-{pid}-{seq}");
        fs::write(out_dir.join(&name), foreign_bytes).expect("write foreign tmp");
        precreated_tmps.push(name);
    }
    precreated_tmps.sort();

    app.export_project_image(
        &project_id,
        &target_png.to_string_lossy(),
        ImageExportFormat::Png,
    )
    .expect("export with pre-existing sibling temp files must succeed");
    let exported_bytes = fs::read(&target_png).expect("read target png");
    assert!(exported_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
    assert_eq!(
        list_tmp_files(&out_dir, ".shitateya-tmp-"),
        precreated_tmps,
        "only pre-existing foreign temp files should remain"
    );
    for name in &precreated_tmps {
        assert_eq!(
            fs::read(out_dir.join(name)).expect("read foreign tmp"),
            foreign_bytes,
            "pre-existing foreign temp file {name} must remain intact"
        );
    }

    // 3. 同じ出力先への上書き更新は原子的差し替えで旧スナップショットを破壊せず、新規一時ファイルが残らない
    let clean_dir = ws.0.join("out_clean");
    fs::create_dir_all(&clean_dir).expect("create clean_dir");
    let clean_target = clean_dir.join("frame.png");
    app.export_project_image(
        &project_id,
        &clean_target.to_string_lossy(),
        ImageExportFormat::Png,
    )
    .expect("initial clean export");
    let first_bytes = fs::read(&clean_target).expect("read initial png");
    let snapshot_link = clean_dir.join("snapshot_prev.png");
    fs::hard_link(&clean_target, &snapshot_link).expect("hard link previous snapshot");

    // Change background color via a second project so the overwritten PNG has distinct bytes
    let project_2 = app
        .create_project(
            "RenderExportAtomic967_V2".to_string(),
            CanvasSpec {
                width: 64,
                height: 64,
                fps: 24,
                background_hex: "#d04020".to_string(),
            },
            "gui",
        )
        .expect("create project 2")
        .document
        .id;

    app.export_project_image(
        &project_2,
        &clean_target.to_string_lossy(),
        ImageExportFormat::Png,
    )
    .expect("overwrite clean export");
    let second_bytes = fs::read(&clean_target).expect("read overwritten png");
    assert!(second_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
    assert_ne!(
        first_bytes, second_bytes,
        "updated export must produce distinct PNG bytes"
    );
    assert_eq!(
        fs::read(&snapshot_link).expect("read hard-linked snapshot"),
        first_bytes,
        "atomic rename must leave previous hard-linked snapshot intact instead of truncating in place"
    );
    assert!(
        list_tmp_files(&clean_dir, ".shitateya-tmp-").is_empty(),
        "clean exports must leave no temporary files"
    );
}
