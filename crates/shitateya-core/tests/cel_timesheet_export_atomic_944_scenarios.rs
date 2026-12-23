use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::features::timeline::adapters::export_cel_timesheet_mp4_with_speed;
use shitateya_core::features::timeline::domain::cel_timesheet::{
    CelExposureRun, CelSheetLayer, CelTimesheetSpec,
};
use shitateya_core::media_binaries::{is_media_binary_available, MediaBinary};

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
        let dir = std::env::temp_dir().join(format!("shitateya_test_944_{tag}_{pid}_{seq}"));
        match fs::create_dir(&dir) {
            Ok(()) => return DirGuard(dir),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => panic!("failed to create test dir {}: {err}", dir.display()),
        }
    }
    panic!("exhausted isolated test dir attempts");
}

fn write_solid_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    let img = RgbaImage::from_pixel(width, height, Rgba(rgba));
    img.save(path).expect("save solid png");
}

fn build_two_frame_sheet(cell_a1: &Path, cell_a2: &Path) -> CelTimesheetSpec {
    let mut cells = BTreeMap::new();
    cells.insert("A1".to_string(), cell_a1.to_string_lossy().into_owned());
    cells.insert("A2".to_string(), cell_a2.to_string_lossy().into_owned());
    CelTimesheetSpec {
        fps: 24,
        total_frames: 2,
        layers: vec![CelSheetLayer {
            id: "hero".to_string(),
            name: "Hero".to_string(),
            z_order: 0,
            cells,
            exposures: vec![
                CelExposureRun {
                    start_frame: 0,
                    duration_frames: 1,
                    cell_key: Some("A1".to_string()),
                    hold: false,
                },
                CelExposureRun {
                    start_frame: 1,
                    duration_frames: 1,
                    cell_key: Some("A2".to_string()),
                    hold: false,
                },
            ],
        }],
    }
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
fn cel_timesheet_export_preserves_existing_video_and_replaces_atomically_944() {
    if !is_media_binary_available(MediaBinary::Ffmpeg) {
        eprintln!("SKIP: ffmpeg not available");
        return;
    }

    let ws = create_isolated_test_dir("ws");
    let pid = std::process::id();
    let valid_a1 = ws.0.join("A1.png");
    let valid_a2 = ws.0.join("A2.png");
    let corrupt_a2 = ws.0.join("corrupt_A2.png");
    write_solid_png(&valid_a1, 64, 64, [240, 80, 60, 255]);
    write_solid_png(&valid_a2, 64, 64, [60, 180, 220, 255]);
    fs::write(&corrupt_a2, b"CORRUPTED_CEL_PNG_BYTES").expect("write corrupt cel");

    let corrupt_sheet = build_two_frame_sheet(&valid_a1, &corrupt_a2);
    let valid_sheet = build_two_frame_sheet(&valid_a1, &valid_a2);

    // 1. 既存の正常な動画がある状態で2コマ目が破損している場合、削除せず1バイトも変更しない
    let out_existing_dir = ws.0.join("out_existing");
    fs::create_dir_all(&out_existing_dir).expect("create out_existing");
    let existing_mp4 = out_existing_dir.join("render.mp4");
    let original_bytes = b"VALID_PREVIOUS_CEL_VIDEO_CONTENT";
    fs::write(&existing_mp4, original_bytes).expect("write existing mp4");

    let fail_res =
        export_cel_timesheet_mp4_with_speed(&corrupt_sheet, &existing_mp4, 64, 64, 2, 1.0);
    assert!(
        fail_res.is_err(),
        "export with corrupt frame 1 must return an error"
    );
    assert!(
        existing_mp4.is_file(),
        "pre-existing valid MP4 must NOT be deleted when mid-export fails"
    );
    assert_eq!(
        fs::read(&existing_mp4).expect("read existing mp4 after failure"),
        original_bytes,
        "pre-existing valid MP4 must remain byte-for-byte intact"
    );
    assert!(
        list_tmp_files(&out_existing_dir, ".shitateya-tmp-").is_empty(),
        "no partial temporary output files may remain after failure"
    );

    // 2. 出力先フォルダ内に候補と同名の一時ファイルが既にあっても上書き・削除せず完了する
    let out_collision_dir = ws.0.join("out_collision");
    fs::create_dir_all(&out_collision_dir).expect("create out_collision");
    let collision_mp4 = out_collision_dir.join("safe.mp4");
    let foreign_bytes = b"FOREIGN_CEL_TEMP_CONTENT";
    let mut precreated_tmps = Vec::new();
    for seq in 0..=5u64 {
        let name = format!(".safe.mp4.shitateya-tmp-{pid}-{seq}.mp4");
        fs::write(out_collision_dir.join(&name), foreign_bytes).expect("write foreign tmp");
        precreated_tmps.push(name);
    }
    precreated_tmps.sort();

    export_cel_timesheet_mp4_with_speed(&valid_sheet, &collision_mp4, 64, 64, 2, 1.0)
        .expect("export with pre-existing sibling temp files must succeed");
    let collision_bytes = fs::read(&collision_mp4).expect("read collision mp4");
    assert!(collision_bytes.len() > 16);
    assert_eq!(&collision_bytes[4..8], b"ftyp");
    assert_eq!(
        list_tmp_files(&out_collision_dir, ".shitateya-tmp-"),
        precreated_tmps,
        "only pre-existing foreign temp files should remain"
    );
    for name in &precreated_tmps {
        assert_eq!(
            fs::read(out_collision_dir.join(name)).expect("read foreign tmp"),
            foreign_bytes,
            "pre-existing foreign temp file {name} must remain untouched"
        );
    }

    // 3. 出力先が未作成の状態で途中失敗した場合も不完全ファイル・残骸を残さない
    let out_new_fail_dir = ws.0.join("out_new_fail");
    fs::create_dir_all(&out_new_fail_dir).expect("create out_new_fail");
    let new_fail_mp4 = out_new_fail_dir.join("missing.mp4");
    let new_fail_res =
        export_cel_timesheet_mp4_with_speed(&corrupt_sheet, &new_fail_mp4, 64, 64, 2, 1.0);
    assert!(new_fail_res.is_err());
    assert!(
        !new_fail_mp4.exists(),
        "failed export to a new path must not leave an output file"
    );
    assert!(
        list_tmp_files(&out_new_fail_dir, ".shitateya-tmp-").is_empty(),
        "failed export to a new path must not leave temp files"
    );

    // 4. 正常なセル進行表からの動画書き出しが有効な MP4 を生成し残骸ゼロ
    let out_happy_dir = ws.0.join("out_happy");
    fs::create_dir_all(&out_happy_dir).expect("create out_happy");
    let happy_mp4 = out_happy_dir.join("happy.mp4");
    export_cel_timesheet_mp4_with_speed(&valid_sheet, &happy_mp4, 64, 64, 2, 1.0)
        .expect("happy cel export");
    let happy_bytes = fs::read(&happy_mp4).expect("read happy mp4");
    assert!(happy_bytes.len() > 16);
    assert_eq!(&happy_bytes[4..8], b"ftyp");
    assert!(
        list_tmp_files(&out_happy_dir, ".shitateya-tmp-").is_empty(),
        "happy export must leave no temporary output files"
    );
}
