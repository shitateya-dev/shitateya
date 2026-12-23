use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::PngSequenceExportSpec;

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
        let dir = std::env::temp_dir().join(format!("shitateya_test_969_{tag}_{pid}_{seq}"));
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
fn png_sequence_export_preserves_snapshots_and_avoids_tmp_collisions_969() {
    let app = ShitateyaApp::with_in_memory_presets();
    let ws = create_isolated_test_dir("ws");
    let pid = std::process::id();

    let project_1 = app
        .create_project(
            "PngSeqAtomic969_V1".to_string(),
            CanvasSpec {
                width: 64,
                height: 64,
                fps: 4,
                background_hex: "#204060".to_string(),
            },
            "gui",
        )
        .expect("create project 1")
        .document
        .id;

    let project_2 = app
        .create_project(
            "PngSeqAtomic969_V2".to_string(),
            CanvasSpec {
                width: 64,
                height: 64,
                fps: 4,
                background_hex: "#d04020".to_string(),
            },
            "gui",
        )
        .expect("create project 2")
        .document
        .id;

    // 1. 連番画像の書き出し直しで旧スナップショット（ハードリンク）が1バイトも変わらない
    let out_dir = ws.0.join("seq_out");
    fs::create_dir_all(&out_dir).expect("create seq_out");
    let spec = PngSequenceExportSpec {
        output_dir: out_dir.to_string_lossy().into_owned(),
        prefix: "frame_".to_string(),
        start_number: 1,
        pad_width: 4,
        width: Some(64),
        height: Some(64),
        start_frame: Some(0),
        end_frame: Some(2),
        transparent_background: false,
        background_hex: Some("#204060".to_string()),
    };

    let outcome_1 = app
        .export_timeline_png_sequence(&project_1, &spec)
        .expect("export png sequence v1");
    assert_eq!(outcome_1.frame_count, 2);

    let f1 = out_dir.join("frame_0001.png");
    let f2 = out_dir.join("frame_0002.png");
    let v1_f1 = fs::read(&f1).expect("read v1 f1");
    let v1_f2 = fs::read(&f2).expect("read v1 f2");

    let snap_dir = ws.0.join("snapshots");
    fs::create_dir_all(&snap_dir).expect("create snap_dir");
    let snap_1 = snap_dir.join("frame_0001.png");
    let snap_2 = snap_dir.join("frame_0002.png");
    fs::hard_link(&f1, &snap_1).expect("hard link frame 1");
    fs::hard_link(&f2, &snap_2).expect("hard link frame 2");

    let spec_v2 = PngSequenceExportSpec {
        background_hex: Some("#d04020".to_string()),
        ..spec.clone()
    };
    let outcome_2 = app
        .export_timeline_png_sequence(&project_2, &spec_v2)
        .expect("export png sequence v2");
    assert_eq!(outcome_2.frame_count, 2);

    let v2_f1 = fs::read(&f1).expect("read v2 f1");
    let v2_f2 = fs::read(&f2).expect("read v2 f2");
    assert_ne!(v1_f1, v2_f1, "updated sequence must produce distinct bytes");
    assert_eq!(
        fs::read(&snap_1).expect("read snapshot 1"),
        v1_f1,
        "atomic rename must preserve previous hard-linked snapshot for frame 1"
    );
    assert_eq!(
        fs::read(&snap_2).expect("read snapshot 2"),
        v1_f2,
        "atomic rename must preserve previous hard-linked snapshot for frame 2"
    );
    assert_ne!(v1_f2, v2_f2);
    assert!(
        list_tmp_files(&out_dir, ".shitateya-tmp-").is_empty(),
        "no temp files may remain after sequence export"
    );

    // 2. 候補と同名の一時ファイルが事前配置されていても上書き・削除せず別名で完了
    let col_dir = ws.0.join("seq_collision");
    fs::create_dir_all(&col_dir).expect("create seq_collision");
    let foreign_bytes = b"FOREIGN_PNG_SEQ_TEMP";
    let mut precreated_tmps = Vec::new();
    for seq in 0..=5u64 {
        let name = format!(".frame_0001.png.shitateya-tmp-{pid}-{seq}.png");
        fs::write(col_dir.join(&name), foreign_bytes).expect("write foreign tmp");
        precreated_tmps.push(name);
    }
    precreated_tmps.sort();

    let col_spec = PngSequenceExportSpec {
        output_dir: col_dir.to_string_lossy().into_owned(),
        ..spec_v2
    };
    let col_outcome = app
        .export_timeline_png_sequence(&project_2, &col_spec)
        .expect("collision sequence export");
    assert_eq!(col_outcome.frame_count, 2);
    assert!(fs::read(col_dir.join("frame_0001.png"))
        .expect("read col f1")
        .starts_with(b"\x89PNG\r\n\x1a\n"));
    assert_eq!(
        list_tmp_files(&col_dir, ".shitateya-tmp-"),
        precreated_tmps,
        "only pre-existing foreign temp files should remain"
    );
    for name in &precreated_tmps {
        assert_eq!(
            fs::read(col_dir.join(name)).expect("read foreign tmp"),
            foreign_bytes,
            "foreign temp file {name} must remain untouched"
        );
    }
}
