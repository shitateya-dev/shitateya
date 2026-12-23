use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::features::timeline::adapters::export_cel_timesheet_mp4_with_speed;
use shitateya_core::features::timeline::domain::cel_timesheet::{
    CelExposureRun, CelSheetLayer, CelTimesheetSpec,
};

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "shitateya_cel_export_guard_863_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("create temp dir");
        Self { path }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.path.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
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

/// Lists direct zombie child PIDs belonging to the current test process on Linux.
fn list_zombie_children() -> BTreeSet<u32> {
    let mut zombies = BTreeSet::new();
    let self_pid = std::process::id();
    let Ok(entries) = fs::read_dir("/proc") else {
        return zombies;
    };
    for entry in entries.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let Ok(pid) = name.parse::<u32>() else {
            continue;
        };
        let Ok(stat) = fs::read_to_string(entry.path().join("stat")) else {
            continue;
        };
        // Format: "pid (comm) state ppid ..."
        let Some((_, rest)) = stat.rsplit_once(") ") else {
            continue;
        };
        let mut fields = rest.split_whitespace();
        let state = fields.next().unwrap_or("");
        let ppid = fields.next().and_then(|s| s.parse::<u32>().ok());
        if ppid == Some(self_pid) && state == "Z" {
            zombies.insert(pid);
        }
    }
    zombies
}

#[test]
fn cel_timesheet_export_guard_863_scenarios() {
    let dir = TempDir::new("main");
    let valid_a1 = dir.path("a1.png");
    let valid_a2 = dir.path("a2.png");
    write_solid_png(&valid_a1, 64, 64, [32, 160, 220, 255]);
    write_solid_png(&valid_a2, 64, 64, [240, 120, 40, 255]);
    let valid_sheet = build_two_frame_sheet(&valid_a1, &valid_a2);

    let mut failures = Vec::new();

    // 1. Zero width / height must fail before creating output dir or spawning ffmpeg.
    for (label, w, h) in [("zero_width", 0u32, 64u32), ("zero_height", 64u32, 0u32)] {
        let out_dir = dir.path(&format!("out_{label}"));
        let out_mp4 = out_dir.join("render.mp4");
        let before_zombies = list_zombie_children();
        let res = export_cel_timesheet_mp4_with_speed(&valid_sheet, &out_mp4, w, h, 2, 1.0);
        let new_zombies = list_zombie_children().difference(&before_zombies).count();
        let dir_created = out_dir.exists();
        let file_created = out_mp4.exists();
        eprintln!(
            "[#863] case={label} err={:?} dir_created={dir_created} file_created={file_created} new_zombies={new_zombies}",
            res.as_ref().err().map(ToString::to_string)
        );
        if res.is_ok() || dir_created || file_created || new_zombies > 0 {
            failures.push(format!(
                "{label}: err={res:?} dir_created={dir_created} file_created={file_created} new_zombies={new_zombies}"
            ));
        }
    }

    // 2. Invalid speed factors (0.0, -1.0, NaN) must fail before creating output dir or spawning ffmpeg.
    for (label, speed) in [
        ("speed_zero", 0.0),
        ("speed_neg", -1.0),
        ("speed_nan", f64::NAN),
    ] {
        let out_dir = dir.path(&format!("out_{label}"));
        let out_mp4 = out_dir.join("render.mp4");
        let before_zombies = list_zombie_children();
        let res = export_cel_timesheet_mp4_with_speed(&valid_sheet, &out_mp4, 64, 64, 2, speed);
        let new_zombies = list_zombie_children().difference(&before_zombies).count();
        let dir_created = out_dir.exists();
        let file_created = out_mp4.exists();
        eprintln!(
            "[#863] case={label} err={:?} dir_created={dir_created} file_created={file_created} new_zombies={new_zombies}",
            res.as_ref().err().map(ToString::to_string)
        );
        if res.is_ok() || dir_created || file_created || new_zombies > 0 {
            failures.push(format!(
                "{label}: err={res:?} dir_created={dir_created} file_created={file_created} new_zombies={new_zombies}"
            ));
        }
    }

    // 3. Missing cel PNG on frame 0 or later frame must fail before creating output dir or spawning ffmpeg.
    let missing_a2 = dir.path("missing_a2.png");
    let missing_later_sheet = build_two_frame_sheet(&valid_a1, &missing_a2);
    {
        let out_dir = dir.path("out_missing_later");
        let out_mp4 = out_dir.join("render.mp4");
        let before_zombies = list_zombie_children();
        let res =
            export_cel_timesheet_mp4_with_speed(&missing_later_sheet, &out_mp4, 64, 64, 2, 1.0);
        let new_zombies = list_zombie_children().difference(&before_zombies).count();
        let dir_created = out_dir.exists();
        let file_created = out_mp4.exists();
        eprintln!(
            "[#863] case=missing_later err={:?} dir_created={dir_created} file_created={file_created} new_zombies={new_zombies}",
            res.as_ref().err().map(ToString::to_string)
        );
        if res.is_ok() || dir_created || file_created || new_zombies > 0 {
            failures.push(format!(
                "missing_later: err={res:?} dir_created={dir_created} file_created={file_created} new_zombies={new_zombies}"
            ));
        }
    }

    // 4. Corrupt image on frame 1 (exists on disk, fails to decode mid-export) must reap ffmpeg and remove partial output.
    let corrupt_a2 = dir.path("corrupt_a2.png");
    fs::write(&corrupt_a2, b"not-a-valid-png").expect("write corrupt png");
    let corrupt_later_sheet = build_two_frame_sheet(&valid_a1, &corrupt_a2);
    {
        let out_dir = dir.path("out_corrupt_later");
        let out_mp4 = out_dir.join("render.mp4");
        let before_zombies = list_zombie_children();
        let res =
            export_cel_timesheet_mp4_with_speed(&corrupt_later_sheet, &out_mp4, 64, 64, 2, 1.0);
        let new_zombies = list_zombie_children().difference(&before_zombies).count();
        let file_created = out_mp4.exists();
        eprintln!(
            "[#863] case=corrupt_later err={:?} file_created={file_created} new_zombies={new_zombies}",
            res.as_ref().err().map(ToString::to_string)
        );
        if res.is_ok() || file_created || new_zombies > 0 {
            failures.push(format!(
                "corrupt_later: err={res:?} file_created={file_created} new_zombies={new_zombies}"
            ));
        }
    }

    // 5. Valid short export must succeed and produce a non-empty MP4.
    {
        let out_dir = dir.path("out_valid");
        let out_mp4 = out_dir.join("render.mp4");
        let res = export_cel_timesheet_mp4_with_speed(&valid_sheet, &out_mp4, 64, 64, 2, 1.0);
        let size = fs::metadata(&out_mp4).map(|m| m.len()).unwrap_or(0);
        eprintln!("[#863] case=valid_export ok={} size={size}", res.is_ok());
        if res.is_err() || size == 0 {
            failures.push(format!("valid_export: err={res:?} size={size}"));
        }
    }

    assert!(
        failures.is_empty(),
        "Issue #863 guard scenarios failed:\n{}",
        failures.join("\n")
    );
}
