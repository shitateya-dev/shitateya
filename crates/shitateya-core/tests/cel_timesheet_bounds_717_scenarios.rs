//! 利用者シナリオ検証（Issue #717）:
//! セル・タイムシートの再生速度変更書き出しで、計算上ちょうど整数コマ目に到達する
//! 小数倍率（例: 25×1.16=29, 100×0.29=29, 100×0.58=58, 100×1.15=115）が
//! 浮動小数点誤差で 1 コマ早くずれないこと、非整数端数の切り捨て規則が維持されること、
//! `shift_exposure_start` の `u32` 上限オーバーフローが先頭付近へラップせず拒否されること、
//! および `layer.cells` の空・空白画像参照パスが `validate()` で拒否されることを検証する。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::features::timeline::adapters::{
    composite_cel_timesheet_frame_rgba, export_cel_timesheet_mp4_with_speed,
};
use shitateya_core::features::timeline::domain::cel_timesheet::{
    map_output_frame_to_source_frame, CelExposureRun, CelSheetLayer, CelTimesheetSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_issue717_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create scratch dir");
        Self { root }
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn write_cel_card(path: &Path, w: u32, h: u32, bg: [u8; 4], accent: [u8; 4], stripe_left: bool) {
    let mut img = RgbaImage::from_pixel(w, h, Rgba(bg));
    // Thick border frame + asymmetric stripe to make A28 vs A29 instantly distinguishable.
    for y in 0..h {
        for x in 0..w {
            let border = x < 8 || x >= w - 8 || y < 8 || y >= h - 8;
            let stripe = if stripe_left {
                (36..78).contains(&x) && (36..(h - 36)).contains(&y)
            } else {
                ((w - 78)..(w - 36)).contains(&x) && (36..(h - 36)).contains(&y)
            };
            let cross_bar = (76..104).contains(&y) && (40..(w - 40)).contains(&x);
            if border || stripe || (!stripe_left && cross_bar) {
                img.put_pixel(x, y, Rgba(accent));
            }
        }
    }
    img.save(path).expect("save cel png");
}

fn decode_mp4_frame(mp4: &Path, frame_index: u32, out_png: &Path) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg binary");
    let expr = format!("select=eq(n\\,{frame_index})");
    let status = Command::new(&ffmpeg.path)
        .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(mp4)
        .args(["-vf", &expr, "-fps_mode", "passthrough", "-frames:v", "1"])
        .arg(out_png)
        .status()
        .expect("spawn ffmpeg");
    assert!(status.success(), "ffmpeg frame extraction failed");
    image::open(out_png).expect("open decoded png").to_rgba8()
}

fn compute_psnr_rgb(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut mse = 0.0_f64;
    let total = (a.width() as usize) * (a.height() as usize) * 3;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            let d = f64::from(pa[c]) - f64::from(pb[c]);
            mse += d * d;
        }
    }
    mse /= total.max(1) as f64;
    if mse <= 1e-12 {
        99.9
    } else {
        10.0 * ((255.0_f64 * 255.0_f64) / mse).log10()
    }
}

#[test]
fn scenario_1_speed_mapping_floor_precision_overflow_and_empty_path_validation() {
    // Exact decimal multiples that previously suffered IEEE-754 floor underflow by 1 frame.
    let exact_cases = [
        (25, 1.16, 120, 29),
        (100, 0.29, 120, 29),
        (100, 0.58, 120, 58),
        (50, 0.58, 120, 29),
        (100, 1.15, 120, 115),
    ];
    for (out_f, speed, total, expected) in exact_cases {
        let got = map_output_frame_to_source_frame(out_f, speed, total).expect("valid map");
        assert_eq!(
            got, expected,
            "out_frame={out_f} speed={speed} expected {expected}, got {got}"
        );
    }

    // Genuine fractional values must continue to floor without rounding up.
    assert_eq!(
        map_output_frame_to_source_frame(1, 0.999_999, 120).unwrap(),
        0
    );
    assert_eq!(
        map_output_frame_to_source_frame(100, 0.999_999, 120).unwrap(),
        99
    );
    assert_eq!(map_output_frame_to_source_frame(3, 0.5, 120).unwrap(), 1);
    assert_eq!(
        map_output_frame_to_source_frame(10, 1e12, 120).unwrap(),
        119
    );
    assert_eq!(
        map_output_frame_to_source_frame(10, f64::MAX, 120).unwrap(),
        119
    );

    // u32 overflow guard in shift_exposure_start (must NOT wrap u32::MAX - 2 + 10 -> 7).
    let mut cells = BTreeMap::new();
    cells.insert("A".to_string(), "/tmp/dummy_a.png".to_string());
    let mut huge_sheet = CelTimesheetSpec {
        fps: 24,
        total_frames: u32::MAX,
        layers: vec![CelSheetLayer {
            id: "l1".to_string(),
            name: "Body".to_string(),
            z_order: 0,
            cells,
            exposures: vec![CelExposureRun {
                start_frame: u32::MAX - 2,
                duration_frames: 1,
                cell_key: Some("A".to_string()),
                hold: false,
            }],
        }],
    };
    huge_sheet.validate().expect("initial huge sheet valid");
    let before = huge_sheet.clone();
    let res = huge_sheet.shift_exposure_start("l1", 0, 10);
    assert!(res.is_err(), "u32 overflow shift must return Err");
    assert_eq!(
        huge_sheet, before,
        "failed shift_exposure_start must leave sheet unchanged"
    );
    // Negative shift underflow at frame 0 must also fail cleanly without mutating state.
    let mut zero_cells = BTreeMap::new();
    zero_cells.insert("A".to_string(), "/tmp/dummy_a.png".to_string());
    let mut zero_sheet = CelTimesheetSpec {
        fps: 24,
        total_frames: 12,
        layers: vec![CelSheetLayer {
            id: "l1".to_string(),
            name: "Body".to_string(),
            z_order: 0,
            cells: zero_cells,
            exposures: vec![CelExposureRun {
                start_frame: 0,
                duration_frames: 2,
                cell_key: Some("A".to_string()),
                hold: false,
            }],
        }],
    };
    let zero_before = zero_sheet.clone();
    assert!(zero_sheet.shift_exposure_start("l1", 0, -1).is_err());
    assert_eq!(zero_sheet, zero_before);

    // Empty / whitespace cell asset paths must fail validate().
    for bad_path in ["", "   \t  "] {
        let mut bad_cells = BTreeMap::new();
        bad_cells.insert("A".to_string(), bad_path.to_string());
        let bad_sheet = CelTimesheetSpec {
            fps: 24,
            total_frames: 12,
            layers: vec![CelSheetLayer {
                id: "l1".to_string(),
                name: "Body".to_string(),
                z_order: 0,
                cells: bad_cells,
                exposures: vec![CelExposureRun {
                    start_frame: 0,
                    duration_frames: 4,
                    cell_key: Some("A".to_string()),
                    hold: false,
                }],
            }],
        };
        assert!(
            bad_sheet.validate().is_err(),
            "empty/whitespace cell path '{bad_path}' must fail validate()"
        );
    }
}

#[test]
fn scenario_2_real_mp4_export_at_116x_selects_frame_29_matching_preview() {
    let dir = ScratchDir::new("mp4_116x");
    let a28 = dir.path("A28.png");
    let a29 = dir.path("A29.png");
    // A28 (blue with white left stripe) vs A29 (crimson with amber right stripe + crossbar).
    write_cel_card(
        &a28,
        320,
        180,
        [30, 88, 198, 255],
        [245, 248, 255, 255],
        true,
    );
    write_cel_card(
        &a29,
        320,
        180,
        [204, 38, 56, 255],
        [250, 204, 21, 255],
        false,
    );

    let mut cells = BTreeMap::new();
    cells.insert("A28".to_string(), a28.to_string_lossy().into_owned());
    cells.insert("A29".to_string(), a29.to_string_lossy().into_owned());

    let sheet = CelTimesheetSpec {
        fps: 24,
        total_frames: 30,
        layers: vec![CelSheetLayer {
            id: "hero".to_string(),
            name: "Hero".to_string(),
            z_order: 0,
            cells,
            exposures: vec![
                CelExposureRun {
                    start_frame: 0,
                    duration_frames: 29,
                    cell_key: Some("A28".to_string()),
                    hold: false,
                },
                CelExposureRun {
                    start_frame: 29,
                    duration_frames: 1,
                    cell_key: Some("A29".to_string()),
                    hold: false,
                },
            ],
        }],
    };
    sheet.validate().expect("sheet valid");

    let expected_preview =
        composite_cel_timesheet_frame_rgba(&sheet, 29, 320, 180).expect("render expected frame 29");
    let mp4_path = dir.path("cel_116x.mp4");
    export_cel_timesheet_mp4_with_speed(&sheet, &mp4_path, 320, 180, 26, 1.16)
        .expect("export mp4 at 1.16x");
    let decoded_f25 = decode_mp4_frame(&mp4_path, 25, &dir.path("decoded_f25.png"));

    if let Ok(dump_dir) = std::env::var("SHITATEYA_DUMP_CEL_717_DIR") {
        let out_dir = PathBuf::from(dump_dir);
        let _ = fs::create_dir_all(&out_dir);
        let _ = expected_preview.save(out_dir.join("expected_frame29.png"));
        let _ = decoded_f25.save(out_dir.join("mp4_frame25_116x.png"));
    }

    let center_px = decoded_f25.get_pixel(160, 90).0;
    let psnr = compute_psnr_rgb(&expected_preview, &decoded_f25);
    eprintln!("[Issue #717] MP4_OUT25_CENTER={center_px:?} PSNR_VS_FRAME29={psnr:.2}dB");

    assert!(
        psnr >= 40.0,
        "output frame 25 at 1.16x must match cel frame 29 (got PSNR={psnr:.2}dB, center={center_px:?})"
    );
}
