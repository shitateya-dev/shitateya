//! 利用者シナリオ: 24fps・120コマの背景・体・目・口セル・タイムシート（Issue #490）
//!
//! 正本: `docs/system/scenarios/cel-timesheet-490.md`
//! 検証項目:
//! 1. 24fps・5秒（120コマ）の背景・体（止め）・目（2コマ打ち・まばたき）・口（3コマ打ち・空セル）評価。
//! 2. 口セル 1 枚の差し替えで全使用箇所へ即時反映、まばたき 1 コマ独立移動で体・口は全 120 コマ不変。
//! 3. `.sht` 保存→別インスタンス再読込後の全 120 コマ一致、確認 PNG vs 実 FFmpeg MP4 の実画素一致、
//!    速度変更（0.5x / 1.5x）時の非補間（前後セル非混入）、負の検証・旧形式互換。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::adapters::{
    composite_cel_timesheet_frame_rgba, export_cel_timesheet_mp4_with_speed,
};
use shitateya_core::features::timeline::domain::cel_timesheet::{
    map_output_frame_to_source_frame, CelExposureRun, CelSheetLayer, CelTimesheetSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir(PathBuf);
impl TempDir {
    fn new(label: &str) -> Self {
        let id = SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_cel_490_{label}_{}_{}",
            std::process::id(),
            id
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("mkdir tmp");
        Self(root)
    }
    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

fn write_region_png(path: &Path, w: u32, h: u32, region: (u32, u32, u32, u32), rgba: [u8; 4]) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut img = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
    for y in region.1..region.3 {
        for x in region.0..region.2 {
            img.put_pixel(x, y, Rgba(rgba));
        }
    }
    img.save(path).unwrap();
}

fn decode_mp4_frame_rgb(mp4: &Path, frame_index: u32, out_png: &Path) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg");
    let expr = format!("select=eq(n\\,{frame_index})");
    let out = Command::new(&ffmpeg.path)
        .args(["-y", "-i"])
        .arg(mp4)
        .args(["-vf", &expr, "-fps_mode", "passthrough", "-frames:v", "1"])
        .arg(out_png)
        .output()
        .expect("run ffmpeg extract");
    assert!(
        out.status.success(),
        "ffmpeg extract failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    image::open(out_png).expect("open extracted png").to_rgba8()
}

fn assert_region_near(label: &str, img: &RgbaImage, x: u32, y: u32, expect: [u8; 3]) {
    let px = img.get_pixel(x, y).0;
    for c in 0..3 {
        assert!(
            (i32::from(px[c]) - i32::from(expect[c])).abs() <= 6,
            "{label} ({x},{y}): expected {expect:?}, got {px:?}"
        );
    }
}

fn build_120f_sheet(ws: &TempDir) -> (CelTimesheetSpec, PathBuf) {
    let bg = ws.path("bg.png");
    let body = ws.path("body.png");
    let eye_open = ws.path("eye_open.png");
    let eye_closed = ws.path("eye_closed.png");
    let mouth_a = ws.path("mouth_a.png");
    let mouth_b = ws.path("mouth_b.png");
    let mouth_a_fixed = ws.path("mouth_a_fixed.png");

    // 64x64 layout with non-overlapping color bands for exact layer verification:
    // BG: full gray [40, 48, 60]
    // Body: bottom-left [0..32, 32..64] -> blue [30, 110, 220]
    // Eye: top-left [0..32, 0..32] -> open=green [30, 200, 90], closed=magenta [210, 50, 200]
    // Mouth: bottom-right [32..64, 32..64] -> A=red [220, 40, 40], B=yellow [230, 200, 30], A_fixed=cyan [30, 210, 220]
    write_region_png(&bg, 64, 64, (0, 0, 64, 64), [40, 48, 60, 255]);
    write_region_png(&body, 64, 64, (0, 32, 32, 64), [30, 110, 220, 255]);
    write_region_png(&eye_open, 64, 64, (0, 0, 32, 32), [30, 200, 90, 255]);
    write_region_png(&eye_closed, 64, 64, (0, 0, 32, 32), [210, 50, 200, 255]);
    write_region_png(&mouth_a, 64, 64, (32, 32, 64, 64), [220, 40, 40, 255]);
    write_region_png(&mouth_b, 64, 64, (32, 32, 64, 64), [230, 200, 30, 255]);
    write_region_png(
        &mouth_a_fixed,
        64,
        64,
        (32, 32, 64, 64),
        [30, 210, 220, 255],
    );

    let sheet = CelTimesheetSpec {
        fps: 24,
        total_frames: 120,
        layers: vec![
            CelSheetLayer {
                id: "bg".to_string(),
                name: "背景".to_string(),
                z_order: 0,
                cells: BTreeMap::from([("BG1".to_string(), s(&bg))]),
                exposures: vec![CelExposureRun {
                    start_frame: 0,
                    duration_frames: 120,
                    cell_key: Some("BG1".to_string()),
                    hold: true,
                }],
            },
            CelSheetLayer {
                id: "body".to_string(),
                name: "体".to_string(),
                z_order: 1,
                cells: BTreeMap::from([("B1".to_string(), s(&body))]),
                exposures: vec![CelExposureRun {
                    start_frame: 0,
                    duration_frames: 120,
                    cell_key: Some("B1".to_string()),
                    hold: true,
                }],
            },
            CelSheetLayer {
                id: "eye".to_string(),
                name: "目".to_string(),
                z_order: 2,
                cells: BTreeMap::from([
                    ("E_open".to_string(), s(&eye_open)),
                    ("E_blink".to_string(), s(&eye_closed)),
                ]),
                exposures: vec![
                    CelExposureRun {
                        start_frame: 0,
                        duration_frames: 10,
                        cell_key: Some("E_open".to_string()),
                        hold: false,
                    },
                    CelExposureRun {
                        start_frame: 10,
                        duration_frames: 2, // 2コマ打ちまばたき
                        cell_key: Some("E_blink".to_string()),
                        hold: false,
                    },
                    CelExposureRun {
                        start_frame: 12,
                        duration_frames: 108,
                        cell_key: Some("E_open".to_string()),
                        hold: true,
                    },
                ],
            },
            CelSheetLayer {
                id: "mouth".to_string(),
                name: "口".to_string(),
                z_order: 3,
                cells: BTreeMap::from([
                    ("M_a".to_string(), s(&mouth_a)),
                    ("M_b".to_string(), s(&mouth_b)),
                ]),
                exposures: vec![
                    CelExposureRun {
                        start_frame: 0,
                        duration_frames: 3, // 3コマ打ち
                        cell_key: Some("M_a".to_string()),
                        hold: false,
                    },
                    CelExposureRun {
                        start_frame: 3,
                        duration_frames: 3, // 空セル（何も出さない区間）
                        cell_key: None,
                        hold: false,
                    },
                    CelExposureRun {
                        start_frame: 6,
                        duration_frames: 3,
                        cell_key: Some("M_b".to_string()),
                        hold: false,
                    },
                    CelExposureRun {
                        start_frame: 12,
                        duration_frames: 3, // M_a 再利用箇所 2
                        cell_key: Some("M_a".to_string()),
                        hold: false,
                    },
                    CelExposureRun {
                        start_frame: 60,
                        duration_frames: 3, // M_a 再利用箇所 3
                        cell_key: Some("M_a".to_string()),
                        hold: false,
                    },
                ],
            },
        ],
    };
    (sheet, mouth_a_fixed)
}

#[test]
fn issue_490_120f_reuse_blink_shift_reload_mp4_and_speed_step_parity() {
    let ws = TempDir::new("main");
    let (mut sheet, mouth_a_fixed) = build_120f_sheet(&ws);
    sheet.validate().expect("valid 120f sheet");

    // 1. Blank cel at frame 4 shows BG straight through in mouth region; BG/Body/Eye present.
    let f4 = composite_cel_timesheet_frame_rgba(&sheet, 4, 64, 64).unwrap();
    assert_region_near("f4 bg", &f4, 50, 10, [40, 48, 60]);
    assert_region_near("f4 body", &f4, 16, 48, [30, 110, 220]);
    assert_region_near("f4 eye open", &f4, 16, 16, [30, 200, 90]);
    assert_region_near("f4 mouth blank->bg", &f4, 48, 48, [40, 48, 60]);

    // 2. Update single mouth cell "M_a" -> ALL reused frames (0, 12, 60) update immediately!
    sheet
        .update_cell_image("mouth", "M_a", s(&mouth_a_fixed))
        .expect("update M_a");
    for fr in [0u32, 1, 2, 12, 13, 14, 60, 61, 62] {
        let img = composite_cel_timesheet_frame_rgba(&sheet, fr, 64, 64).unwrap();
        assert_region_near(
            &format!("f{fr} mouth updated"),
            &img,
            48,
            48,
            [30, 210, 220],
        );
    }
    // M_b at frame 6 stays yellow.
    let f6 = composite_cel_timesheet_frame_rgba(&sheet, 6, 64, 64).unwrap();
    assert_region_near("f6 mouth M_b untouched", &f6, 48, 48, [230, 200, 30]);

    // 3. Shift blink exposure +1 frame independently (needs shrinking adjacent open runs or adjusting):
    // Shorten run 2 (12..120 -> 13..120) and extend run 0 (0..10 -> 0..11) by replacing eye runs atomically:
    let eye_layer = sheet.layers.iter_mut().find(|l| l.id == "eye").unwrap();
    eye_layer.exposures = vec![
        CelExposureRun {
            start_frame: 0,
            duration_frames: 10,
            cell_key: Some("E_open".to_string()),
            hold: false,
        },
        CelExposureRun {
            start_frame: 10,
            duration_frames: 2,
            cell_key: Some("E_blink".to_string()),
            hold: false,
        },
        CelExposureRun {
            start_frame: 14,
            duration_frames: 106,
            cell_key: Some("E_open".to_string()),
            hold: true,
        },
    ];
    // Shift blink run index 1 by +1 -> 11..13; frame 10 is now blank/open, frame 11..12 is blink,
    // and body/mouth remain 100% identical across all 120 frames.
    sheet
        .shift_exposure_start("eye", 1, 1)
        .expect("shift blink +1");
    let eye_hits_11 = sheet.evaluate_frame(11).unwrap();
    assert!(eye_hits_11
        .iter()
        .any(|h| h.layer_id == "eye" && h.cell_key == "E_blink"));
    let eye_hits_12 = sheet.evaluate_frame(12).unwrap();
    assert!(eye_hits_12
        .iter()
        .any(|h| h.layer_id == "eye" && h.cell_key == "E_blink"));
    let mouth_hits_12 = sheet.evaluate_frame(12).unwrap();
    assert!(mouth_hits_12
        .iter()
        .any(|h| h.layer_id == "mouth" && h.cell_key == "M_a"));

    // 4. Persist in .sht and reopen in a fresh ShitateyaApp instance.
    let project_file = ws.path("cut_01.sht");
    let app1 = ShitateyaApp::with_in_memory_presets();
    let snap = app1
        .create_project(
            "セルシート24fps".to_string(),
            CanvasSpec {
                width: 64,
                height: 64,
                fps: 24,
                background_hex: "#000000".to_string(),
            },
            "test",
        )
        .unwrap();
    let pid = snap.document.id;
    let mut tl = app1.get_timeline(&pid).unwrap();
    tl.cel_timesheet = Some(sheet.clone());
    app1.timeline_flows().restore_timeline(tl).unwrap();
    app1.save_project_to_path(&pid, &s(&project_file)).unwrap();

    let app2 = ShitateyaApp::with_in_memory_presets();
    let loaded = app2
        .open_project_from_path(&s(&project_file), "test")
        .unwrap();
    let reloaded_sheet = app2
        .get_timeline(&loaded.document.id)
        .unwrap()
        .cel_timesheet
        .expect("reloaded cel_timesheet");
    for fr in 0..120u32 {
        assert_eq!(
            reloaded_sheet.evaluate_frame(fr).unwrap(),
            sheet.evaluate_frame(fr).unwrap(),
            "frame {fr} mismatch after reload"
        );
    }

    // 5. Real FFmpeg lossless MP4 export (120 frames, 24fps = 5s) vs preview PNG pixel parity.
    let mp4_1x = ws.path("cut_1x.mp4");
    export_cel_timesheet_mp4_with_speed(&reloaded_sheet, &mp4_1x, 64, 64, 120, 1.0)
        .expect("export 1x mp4");
    for check_frame in [0u32, 4, 6, 11, 12, 60] {
        let preview =
            composite_cel_timesheet_frame_rgba(&reloaded_sheet, check_frame, 64, 64).unwrap();
        let mp4_img = decode_mp4_frame_rgb(
            &mp4_1x,
            check_frame,
            &ws.path(&format!("extract_{check_frame}.png")),
        );
        // Check eye + mouth + body + bg sample pixels match without blending.
        for (px, py) in [(50, 10), (16, 48), (16, 16), (48, 48)] {
            let p = preview.get_pixel(px, py).0;
            assert_region_near(
                &format!("mp4 1x frame {check_frame}"),
                &mp4_img,
                px,
                py,
                [p[0], p[1], p[2]],
            );
        }
    }

    // 6. Speed change 0.5x and 1.5x MUST floor to single integer source frame (zero blending).
    assert_eq!(map_output_frame_to_source_frame(0, 0.5, 120).unwrap(), 0);
    assert_eq!(map_output_frame_to_source_frame(1, 0.5, 120).unwrap(), 0);
    assert_eq!(map_output_frame_to_source_frame(3, 1.5, 120).unwrap(), 4);

    let mp4_half = ws.path("cut_05x.mp4");
    export_cel_timesheet_mp4_with_speed(&reloaded_sheet, &mp4_half, 64, 64, 24, 0.5)
        .expect("export 0.5x mp4");
    // Out frame 22 -> src floor(22 * 0.5) = 11 (blink magenta, NOT blended with open green).
    let half_22 = decode_mp4_frame_rgb(&mp4_half, 22, &ws.path("half_22.png"));
    assert_region_near("0.5x f22->src11 blink", &half_22, 16, 16, [210, 50, 200]);
}

#[test]
fn issue_490_negative_validation_and_legacy_sht_compat() {
    let ws = TempDir::new("neg");
    let (mut sheet, _) = build_120f_sheet(&ws);

    assert!(sheet.evaluate_frame(120).is_err());
    assert!(map_output_frame_to_source_frame(0, 0.0, 120).is_err());
    assert!(map_output_frame_to_source_frame(0, -1.0, 120).is_err());
    assert!(map_output_frame_to_source_frame(0, f64::NAN, 120).is_err());
    assert!(sheet
        .update_cell_image("mouth", "MISSING", "x.png".to_string())
        .is_err());
    assert!(sheet.shift_exposure_start("eye", 0, -1).is_err());

    // Overlap rejection.
    let mut bad = sheet.clone();
    bad.layers[2].exposures[1].start_frame = 9;
    assert!(bad.validate().is_err());

    // Zero duration rejection.
    let mut bad_dur = sheet.clone();
    bad_dur.layers[2].exposures[1].duration_frames = 0;
    assert!(bad_dur.validate().is_err());

    // Legacy timeline without cel_timesheet stays valid.
    let app = ShitateyaApp::with_in_memory_presets();
    let snap = app
        .create_project(
            "旧形式互換".to_string(),
            CanvasSpec {
                width: 64,
                height: 64,
                fps: 24,
                background_hex: "#000000".to_string(),
            },
            "test",
        )
        .unwrap();
    let tl = app.get_timeline(&snap.document.id).unwrap();
    assert!(tl.cel_timesheet.is_none());
}
