use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::asset_links::AssetRelinkRequest;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::cel_timesheet::{
    CelExposureRun, CelSheetLayer, CelTimesheetSpec,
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

fn build_timesheet(base_dir: &Path) -> CelTimesheetSpec {
    let mut body_cells = BTreeMap::new();
    body_cells.insert(
        "A1".to_string(),
        base_dir.join("body_a.png").to_string_lossy().into_owned(),
    );
    let mut mouth_cells = BTreeMap::new();
    mouth_cells.insert(
        "O".to_string(),
        base_dir
            .join("mouth_open.png")
            .to_string_lossy()
            .into_owned(),
    );
    mouth_cells.insert(
        "C".to_string(),
        base_dir
            .join("mouth_close.png")
            .to_string_lossy()
            .into_owned(),
    );
    CelTimesheetSpec {
        fps: 24,
        total_frames: 6,
        layers: vec![
            CelSheetLayer {
                id: "body".to_string(),
                name: "体".to_string(),
                z_order: 1,
                cells: body_cells,
                exposures: vec![CelExposureRun {
                    start_frame: 0,
                    duration_frames: 6,
                    cell_key: Some("A1".to_string()),
                    hold: true,
                }],
            },
            CelSheetLayer {
                id: "mouth".to_string(),
                name: "口".to_string(),
                z_order: 2,
                cells: mouth_cells,
                exposures: vec![
                    CelExposureRun {
                        start_frame: 0,
                        duration_frames: 3,
                        cell_key: Some("O".to_string()),
                        hold: false,
                    },
                    CelExposureRun {
                        start_frame: 3,
                        duration_frames: 3,
                        cell_key: Some("C".to_string()),
                        hold: false,
                    },
                ],
            },
        ],
    }
}

#[test]
fn cel_timesheet_drawings_support_collect_missing_detection_and_relink() {
    let root = unique_temp_dir("shitateya-cel-portable-823");
    let src_dir = root.join("src");
    let moved_dir = root.join("moved");
    let proj_dir = root.join("proj");
    fs::create_dir_all(&src_dir).expect("create src dir");
    fs::create_dir_all(&moved_dir).expect("create moved dir");
    fs::create_dir_all(&proj_dir).expect("create proj dir");

    let names = ["body_a.png", "mouth_open.png", "mouth_close.png"];
    for name in names {
        fs::write(src_dir.join(name), b"fake-cel-png").expect("write src cel");
    }

    let app = ShitateyaApp::new();
    let snap = app
        .create_project(
            "セル持ち運び検証".to_string(),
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
    app.set_cel_timesheet(&pid, Some(build_timesheet(&src_dir)), "gui")
        .expect("set cel timesheet");
    let sht_path = proj_dir.join("cel_work.sht");
    app.save_project_to_path(&pid, &sht_path.to_string_lossy())
        .expect("save project");

    // 1. Collect project assets
    let report = app
        .collect_project_assets(&pid, "gui")
        .expect("collect assets");
    let collected_dir = proj_dir.join("cel_work_assets");
    let missing_in_pkg: Vec<&str> = names
        .into_iter()
        .filter(|n| find_file_recursive(&collected_dir, n).is_none())
        .collect();
    let tl_after_collect = app.get_timeline(&pid).expect("get timeline");
    let paths_after_collect: Vec<String> = tl_after_collect
        .cel_timesheet
        .as_ref()
        .expect("cel_timesheet")
        .layers
        .iter()
        .flat_map(|l| l.cells.values().cloned())
        .collect();
    println!(
        "COLLECT report_missing={:?} missing_in_pkg={missing_in_pkg:?}",
        report.missing
    );
    println!("COLLECT paths_after={paths_after_collect:?}");

    // 2. Delete originals and detect missing, then relink from moved_dir
    let app2 = ShitateyaApp::new();
    let snap2 = app2
        .create_project(
            "セル再リンク検証".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 24,
                background_hex: "#10141e".to_string(),
            },
            "gui",
        )
        .expect("create project 2");
    let pid2 = snap2.document.id.clone();
    let relink_src = root.join("src2");
    fs::create_dir_all(&relink_src).expect("create src2");
    for name in names {
        fs::write(relink_src.join(name), b"fake-cel-png").expect("write src2 cel");
        fs::write(moved_dir.join(name), b"fake-cel-png").expect("write moved cel");
    }
    app2.set_cel_timesheet(&pid2, Some(build_timesheet(&relink_src)), "gui")
        .expect("set cel timesheet 2");
    let sht_path2 = proj_dir.join("cel_relink.sht");
    app2.save_project_to_path(&pid2, &sht_path2.to_string_lossy())
        .expect("save project 2");
    fs::remove_dir_all(&relink_src).expect("remove src2");

    let missing_detected = app2.list_missing_assets(&pid2).expect("list missing");
    println!("MISSING_DETECTED_COUNT={}", missing_detected.len());

    let _relink_report = app2
        .relink_missing_assets(
            &pid2,
            &AssetRelinkRequest {
                search_dir: Some(moved_dir.to_string_lossy().into_owned()),
                replacements: Vec::new(),
            },
            "gui",
        )
        .expect("relink missing");
    let missing_after_relink = app2.list_missing_assets(&pid2).expect("list missing after");
    let tl_after_relink = app2.get_timeline(&pid2).expect("get timeline 2");
    let paths_after_relink: Vec<String> = tl_after_relink
        .cel_timesheet
        .as_ref()
        .expect("cel_timesheet 2")
        .layers
        .iter()
        .flat_map(|l| l.cells.values().cloned())
        .collect();
    println!("MISSING_AFTER_RELINK={}", missing_after_relink.len());
    println!("RELINK paths_after={paths_after_relink:?}");

    let _ = fs::remove_dir_all(&root);

    assert!(report.missing.is_empty());
    assert!(
        missing_in_pkg.is_empty(),
        "cel drawings must be copied into collected package: {missing_in_pkg:?}"
    );
    assert!(paths_after_collect
        .iter()
        .all(|p| Path::new(p).starts_with(&collected_dir)));
    assert_eq!(missing_detected.len(), 3);
    assert!(missing_after_relink.is_empty());
    assert!(paths_after_relink
        .iter()
        .all(|p| Path::new(p).starts_with(&moved_dir)));
}
