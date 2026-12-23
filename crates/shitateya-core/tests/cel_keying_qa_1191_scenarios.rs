//! 利用者シナリオ: デジタルタイムシートとクロマ・ルマキー抜きの境界安全・決定性・後方互換（Issue #1191）。
//!
//! 正本: `docs/system/scenarios/cel-keying-qa-1191.md`

use std::collections::BTreeMap;

use shitateya_core::features::timeline::domain::cel_timesheet::{
    cel_timesheet_to_xdts_text, map_output_frame_to_source_frame, xdts_text_to_cel_timesheet,
    CelExposureRun, CelSheetLayer, CelTimesheetSpec, MAX_XDTS_DURATION, XDTS_HEADER_LINE,
};
use shitateya_core::features::timeline::domain::keying::{
    apply_clip_keyer_rgba, apply_clip_keyer_rgba_scaled, ClipKeyerSpec, KeyerMode, LumaKeyMode,
};
use shitateya_core::features::timeline::domain::TimelineError;

const FORBIDDEN_SNIPPETS: &[(&str, &str)] = &[
    ("nul", "A\0B"),
    ("lf", "A\nB"),
    ("cr", "A\rB"),
    ("tab", "A\tB"),
    ("del", "A\x7fB"),
    ("c1_nel", "A\u{0085}B"),
    ("line_sep", "A\u{2028}B"),
    ("para_sep", "A\u{2029}B"),
    ("bom_prefix", "\u{feff}AB"),
    ("bom_mid", "A\u{feff}B"),
    ("nbsp", "A\u{00a0}B"),
    ("nbsp_only", "\u{00a0}"),
    ("ideographic_space", "A\u{3000}B"),
    ("ideographic_only", "\u{3000}"),
    ("en_space_prefix", "\u{2002}AB"),
];

fn fnv1a_update(hash: &mut u64, bytes: &[u8]) {
    for &b in bytes {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
}

fn valid_sheet() -> CelTimesheetSpec {
    CelTimesheetSpec {
        fps: 24,
        total_frames: 12,
        layers: vec![
            CelSheetLayer {
                id: "bg".to_string(),
                name: "背景".to_string(),
                z_order: 0,
                cells: BTreeMap::from([("BG1".to_string(), "My Drawings/bg 1.png".to_string())]),
                exposures: vec![CelExposureRun {
                    start_frame: 0,
                    duration_frames: 12,
                    cell_key: Some("BG1".to_string()),
                    hold: true,
                }],
            },
            CelSheetLayer {
                id: "eye".to_string(),
                name: "セル列 1".to_string(),
                z_order: 1,
                cells: BTreeMap::from([
                    ("E1".to_string(), "cells/e1.png".to_string()),
                    ("E2".to_string(), "cells/e2.png".to_string()),
                ]),
                exposures: vec![
                    CelExposureRun {
                        start_frame: 4,
                        duration_frames: 4,
                        cell_key: Some("E2".to_string()),
                        hold: true,
                    },
                    CelExposureRun {
                        start_frame: 0,
                        duration_frames: 2,
                        cell_key: Some("E1".to_string()),
                        hold: false,
                    },
                    CelExposureRun {
                        start_frame: 2,
                        duration_frames: 2,
                        cell_key: None,
                        hold: false,
                    },
                ],
            },
        ],
    }
}

fn xdts_with_body(body_json: &str) -> String {
    format!("{XDTS_HEADER_LINE}\n{body_json}")
}

fn build_keying_plate(w: u32, h: u32) -> Vec<u8> {
    let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) as usize) * 4;
            let px = if x < 2 || y < 2 || x >= w - 2 || y >= h - 2 {
                // Studio green background
                [0, 177, 64, 255]
            } else if x < 5 {
                // Blue background strip
                [0, 71, 187, 255]
            } else if x >= w - 5 {
                // Red background strip
                [210, 32, 48, 255]
            } else if y < 6 {
                // Dark band for luma black key
                [12, 14, 16, 255]
            } else if y >= h - 6 {
                // Bright band for luma white key
                [244, 242, 238, 255]
            } else if (x + y) % 3 == 0 {
                // Green-spill contaminated warm skin
                [235, 225, 130, 255]
            } else if (x + y) % 5 == 0 {
                // Semi-transparent foreground
                [180, 130, 110, 180]
            } else if x == w / 2 && y == h / 2 {
                // Fully transparent source pixel
                [50, 200, 90, 0]
            } else {
                // Midtone subject
                [160, 110, 92, 255]
            };
            buf[idx..idx + 4].copy_from_slice(&px);
        }
    }
    buf
}

fn assert_invalid_spec(res: Result<(), TimelineError>, label: &str) {
    assert!(
        matches!(res, Err(TimelineError::InvalidSpec(_))),
        "expected InvalidSpec for {label}, got {res:?}"
    );
}

#[test]
fn scenario_1_cel_timesheet_string_hygiene_and_whitespace_duplicates() {
    // Valid baseline containing ASCII spaces in layer name and asset path remains accepted.
    let base = valid_sheet();
    base.validate()
        .expect("baseline with ASCII spaces must validate");

    // Raw string inspection before trim() across all string fields.
    for &(label, bad) in FORBIDDEN_SNIPPETS {
        // layer.id
        let mut s = base.clone();
        s.layers[0].id = bad.to_string();
        assert_invalid_spec(s.validate(), &format!("layer.id:{label}"));

        // layer.name
        let mut s = base.clone();
        s.layers[0].name = bad.to_string();
        assert_invalid_spec(s.validate(), &format!("layer.name:{label}"));

        // cells key + matching exposure reference
        let mut s = base.clone();
        s.layers[0].cells.clear();
        s.layers[0]
            .cells
            .insert(bad.to_string(), "cells/ok.png".to_string());
        s.layers[0].exposures[0].cell_key = Some(bad.to_string());
        assert_invalid_spec(s.validate(), &format!("cell_key:{label}"));

        // cells asset_path
        let mut s = base.clone();
        s.layers[0].cells.insert("BG1".to_string(), bad.to_string());
        assert_invalid_spec(s.validate(), &format!("asset_path:{label}"));

        // run.cell_key
        let mut s = base.clone();
        s.layers[0].exposures[0].cell_key = Some(bad.to_string());
        assert_invalid_spec(s.validate(), &format!("run.cell_key:{label}"));

        // update_cell_image rejects and leaves state unchanged
        let mut s = base.clone();
        let before = s.clone();
        assert_invalid_spec(
            s.update_cell_image("bg", "BG1", bad.to_string()),
            &format!("update_cell_image:{label}"),
        );
        assert_eq!(s, before, "failed update_cell_image must preserve state");
    }

    // Standalone leading/trailing ASCII whitespace on layer.id / cell_key / run.cell_key rejected.
    for untrimmed in [" bg", "bg ", " bg "] {
        let mut s = base.clone();
        s.layers[0].id = untrimmed.to_string();
        assert_invalid_spec(
            s.validate(),
            &format!("standalone untrimmed layer.id '{untrimmed}'"),
        );
    }
    for untrimmed in [" BG1", "BG1 ", " BG1 "] {
        let mut s = base.clone();
        s.layers[0].cells.clear();
        s.layers[0]
            .cells
            .insert(untrimmed.to_string(), "cells/bg.png".to_string());
        s.layers[0].exposures[0].cell_key = Some(untrimmed.to_string());
        assert_invalid_spec(
            s.validate(),
            &format!("standalone untrimmed cell_key '{untrimmed}'"),
        );
    }

    // Trimmed-duplicate layer.id ("bg" vs " bg ") rejected.
    let mut dup_id = base.clone();
    dup_id.layers[1].id = " bg ".to_string();
    assert_invalid_spec(dup_id.validate(), "trimmed duplicate layer.id");

    // Trimmed-duplicate cell_key ("BG1" vs " BG1 ") rejected.
    let mut dup_cell = base.clone();
    dup_cell.layers[0]
        .cells
        .insert(" BG1 ".to_string(), "cells/bg_dup.png".to_string());
    assert_invalid_spec(dup_cell.validate(), "trimmed duplicate cell_key");
}

#[test]
fn scenario_2_cel_timesheet_integer_safety_and_717_compat() {
    let base = valid_sheet();

    // fps == 0, total_frames == 0, duration_frames == 0
    let mut s = base.clone();
    s.fps = 0;
    assert_invalid_spec(s.validate(), "fps == 0");

    let mut s = base.clone();
    s.total_frames = 0;
    assert_invalid_spec(s.validate(), "total_frames == 0");

    let mut s = base.clone();
    s.layers[0].exposures[0].duration_frames = 0;
    assert_invalid_spec(s.validate(), "duration_frames == 0");

    // Overlap, out of bounds, unknown key
    let mut s = base.clone();
    s.layers[1].exposures[1].duration_frames = 5;
    assert_invalid_spec(s.validate(), "overlapping exposures");

    let mut s = base.clone();
    s.layers[0].exposures[0].duration_frames = 13;
    assert_invalid_spec(s.validate(), "exceeds total_frames");

    let mut s = base.clone();
    s.layers[0].exposures[0].cell_key = Some("UNKNOWN".to_string());
    assert_invalid_spec(s.validate(), "unknown cell_key");

    // evaluate_frame() called directly WITHOUT validate() must detect u32 overflow
    // even for a preceding frame_index (no short-circuit bypass).
    let overflow_sheet = CelTimesheetSpec {
        fps: 24,
        total_frames: u32::MAX,
        layers: vec![CelSheetLayer {
            id: "l1".to_string(),
            name: "体".to_string(),
            z_order: 0,
            cells: BTreeMap::from([("A".to_string(), "cells/a.png".to_string())]),
            exposures: vec![CelExposureRun {
                start_frame: u32::MAX - 2,
                duration_frames: 10,
                cell_key: Some("A".to_string()),
                hold: false,
            }],
        }],
    };
    assert_invalid_spec(
        overflow_sheet.validate(),
        "validate overflow exposure range",
    );
    assert_invalid_spec(
        overflow_sheet.evaluate_frame(0).map(|_| ()),
        "evaluate_frame(0) overflow exposure without short-circuit",
    );
    assert_invalid_spec(
        overflow_sheet.evaluate_frame(u32::MAX - 2).map(|_| ()),
        "evaluate_frame(start_frame) overflow exposure",
    );

    // map_output_frame_to_source_frame guards
    assert_invalid_spec(
        map_output_frame_to_source_frame(0, 1.0, 0).map(|_| ()),
        "total_frames == 0",
    );
    for bad_speed in [0.0, -0.0, -1.5, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert_invalid_spec(
            map_output_frame_to_source_frame(1, bad_speed, 100).map(|_| ()),
            &format!("bad speed {bad_speed}"),
        );
    }
    // Multiplication overflow (output_frame > 0 * f64::MAX -> +Inf) clamps cleanly without NaN.
    assert_eq!(
        map_output_frame_to_source_frame(10, f64::MAX, 120).expect("overflow speed clamps"),
        119
    );
    assert_eq!(
        map_output_frame_to_source_frame(0, f64::MAX, 120).expect("zero frame stays zero"),
        0
    );

    // shift_exposure_start underflow & overflow preserve original sheet
    let mut s = base.clone();
    let before = s.clone();
    assert_invalid_spec(s.shift_exposure_start("bg", 0, -1), "shift underflow");
    assert_eq!(s, before);

    // Issue #717 compat: total_frames = u32::MAX validates; exact decimal multiples hold.
    let mut huge = CelTimesheetSpec {
        fps: 24,
        total_frames: u32::MAX,
        layers: vec![CelSheetLayer {
            id: "l1".to_string(),
            name: "体".to_string(),
            z_order: 0,
            cells: BTreeMap::from([("A".to_string(), "cells/a.png".to_string())]),
            exposures: vec![CelExposureRun {
                start_frame: u32::MAX - 2,
                duration_frames: 1,
                cell_key: Some("A".to_string()),
                hold: false,
            }],
        }],
    };
    huge.validate()
        .expect("Issue #717 compat: u32::MAX total_frames validates");
    let huge_before = huge.clone();
    assert_invalid_spec(huge.shift_exposure_start("l1", 0, 10), "shift u32 overflow");
    assert_eq!(huge, huge_before);
    assert_eq!(map_output_frame_to_source_frame(25, 1.16, 120).unwrap(), 29);
    assert_eq!(
        map_output_frame_to_source_frame(100, 0.29, 120).unwrap(),
        29
    );
    assert_eq!(
        map_output_frame_to_source_frame(100, 0.58, 120).unwrap(),
        58
    );
    assert_eq!(
        map_output_frame_to_source_frame(100, 1.15, 120).unwrap(),
        115
    );
}

#[test]
fn scenario_3_xdts_roundtrip_determinism_hygiene_and_range_guards() {
    // 1. Export bounds: over-limit rejected, exact boundary accepted.
    let make_bound_sheet = |fps: u32, total_frames: u32| CelTimesheetSpec {
        fps,
        total_frames,
        layers: vec![CelSheetLayer {
            id: "bg".to_string(),
            name: "背景".to_string(),
            z_order: 0,
            cells: BTreeMap::from([("A1".to_string(), "cells/a1.png".to_string())]),
            exposures: vec![CelExposureRun {
                start_frame: 0,
                duration_frames: 1,
                cell_key: Some("A1".to_string()),
                hold: false,
            }],
        }],
    };
    assert_invalid_spec(
        cel_timesheet_to_xdts_text(&make_bound_sheet(24, MAX_XDTS_DURATION + 1)).map(|_| ()),
        "duration > MAX_XDTS_DURATION",
    );
    assert_invalid_spec(
        cel_timesheet_to_xdts_text(&make_bound_sheet(241, 12)).map(|_| ()),
        "fps > 240",
    );
    for (fps, dur) in [(1, 12), (240, 12), (24, MAX_XDTS_DURATION)] {
        let sheet = make_bound_sheet(fps, dur);
        let text = cel_timesheet_to_xdts_text(&sheet).expect("boundary export must succeed");
        let back = xdts_text_to_cel_timesheet(&text, None).expect("boundary reimport must succeed");
        assert_eq!(back.fps, fps);
        assert_eq!(back.total_frames, dur);
    }

    // 2. Single leading BOM + CRLF/CR + Issue #855 ASCII whitespace trimming remain accepted.
    let bom_crlf = format!(
        "\u{feff}{XDTS_HEADER_LINE}\r\n{{\"header\":{{\"cut\":\"C1\",\"scene\":\"S1\",\"shitateyaCelMeta\":{{\"fps\":24,\"layers\":[{{\"id\":\" body \",\"name\":\"体\",\"zOrder\":0,\"cellAssets\":{{\" A1 \":\"cells/a1.png\"}}}}]}}}},\"timeTables\":[{{\"duration\":4,\"name\":\"C1\",\"timeTableHeaders\":[{{\"fieldId\":0,\"names\":[\"体\"]}}],\"fields\":[{{\"fieldId\":0,\"tracks\":[{{\"trackNo\":0,\"frames\":[{{\"frame\":0,\"data\":[{{\"id\":0,\"values\":[\" A1 \"]}}]}}]}}]}}]}}],\"version\":5}}\r\n"
    );
    let parsed_855 =
        xdts_text_to_cel_timesheet(&bom_crlf, None).expect("BOM+CRLF+ASCII trim compat");
    assert_eq!(parsed_855.layers[0].id, "body");
    assert_eq!(
        parsed_855.layers[0].cells.get("A1").map(String::as_str),
        Some("cells/a1.png")
    );
    assert_eq!(
        parsed_855.evaluate_frame(0).unwrap()[0].cell_key,
        "A1".to_string()
    );

    // 3. Header line double BOM and non-ASCII whitespace rejected.
    let double_bom = format!("\u{feff}\u{feff}{XDTS_HEADER_LINE}\n{{}}");
    assert_invalid_spec(
        xdts_text_to_cel_timesheet(&double_bom, None).map(|_| ()),
        "double BOM header",
    );
    let header_ideographic = format!("\u{3000}{XDTS_HEADER_LINE}\n{{\"timeTables\":[]}}");
    assert_invalid_spec(
        xdts_text_to_cel_timesheet(&header_ideographic, None).map(|_| ()),
        "ideographic space on header line",
    );

    // 4. Raw string hygiene across ALL XDTS entry points (before trim/filter/fallback).
    for &(label, bad) in FORBIDDEN_SNIPPETS {
        let bad_json = serde_json::to_string(bad).unwrap();

        // Used header name
        let xdts_used_name = xdts_with_body(&format!(
            r#"{{"timeTables":[{{"duration":4,"timeTableHeaders":[{{"fieldId":0,"names":[{bad_json}]}}],"fields":[{{"fieldId":0,"tracks":[{{"trackNo":0,"frames":[]}}]}}]}}]}}"#
        ));
        assert_invalid_spec(
            xdts_text_to_cel_timesheet(&xdts_used_name, None).map(|_| ()),
            &format!("used header_name:{label}"),
        );

        // UNUSED header name
        let xdts_unused_name = xdts_with_body(&format!(
            r#"{{"timeTables":[{{"duration":4,"timeTableHeaders":[{{"fieldId":0,"names":["体",{bad_json}]}}],"fields":[{{"fieldId":0,"tracks":[{{"trackNo":0,"frames":[]}}]}}]}}]}}"#
        ));
        assert_invalid_spec(
            xdts_text_to_cel_timesheet(&xdts_unused_name, None).map(|_| ()),
            &format!("unused header_name:{label}"),
        );

        // meta_layer.id (must NOT silently fall back to slug_xdts_layer_id)
        let xdts_meta_id = xdts_with_body(&format!(
            r#"{{"header":{{"shitateyaCelMeta":{{"fps":24,"layers":[{{"id":{bad_json},"name":"体","zOrder":0,"cellAssets":{{}}}}]}}}},"timeTables":[{{"duration":4,"timeTableHeaders":[{{"fieldId":0,"names":["体"]}}],"fields":[{{"fieldId":0,"tracks":[{{"trackNo":0,"frames":[]}}]}}]}}]}}"#
        ));
        assert_invalid_spec(
            xdts_text_to_cel_timesheet(&xdts_meta_id, None).map(|_| ()),
            &format!("meta_layer.id:{label}"),
        );

        // meta_layer.name
        let xdts_meta_name = xdts_with_body(&format!(
            r#"{{"header":{{"shitateyaCelMeta":{{"fps":24,"layers":[{{"id":"body","name":{bad_json},"zOrder":0,"cellAssets":{{}}}}]}}}},"timeTables":[{{"duration":4,"timeTableHeaders":[{{"fieldId":0,"names":["体"]}}],"fields":[{{"fieldId":0,"tracks":[{{"trackNo":0,"frames":[]}}]}}]}}]}}"#
        ));
        assert_invalid_spec(
            xdts_text_to_cel_timesheet(&xdts_meta_name, None).map(|_| ()),
            &format!("meta_layer.name:{label}"),
        );

        // meta cellAssets key (must NOT silently drop whitespace-only / forbidden keys)
        let xdts_meta_cell_key = xdts_with_body(&format!(
            r#"{{"header":{{"shitateyaCelMeta":{{"fps":24,"layers":[{{"id":"body","name":"体","zOrder":0,"cellAssets":{{{bad_json}:"cells/a1.png"}}}}]}}}},"timeTables":[{{"duration":4,"timeTableHeaders":[{{"fieldId":0,"names":["体"]}}],"fields":[{{"fieldId":0,"tracks":[{{"trackNo":0,"frames":[]}}]}}]}}]}}"#
        ));
        assert_invalid_spec(
            xdts_text_to_cel_timesheet(&xdts_meta_cell_key, None).map(|_| ()),
            &format!("meta cellAssets key:{label}"),
        );

        // meta cellAssets path
        let xdts_meta_cell_path = xdts_with_body(&format!(
            r#"{{"header":{{"shitateyaCelMeta":{{"fps":24,"layers":[{{"id":"body","name":"体","zOrder":0,"cellAssets":{{"A1":{bad_json}}}}}]}}}},"timeTables":[{{"duration":4,"timeTableHeaders":[{{"fieldId":0,"names":["体"]}}],"fields":[{{"fieldId":0,"tracks":[{{"trackNo":0,"frames":[]}}]}}]}}]}}"#
        ));
        assert_invalid_spec(
            xdts_text_to_cel_timesheet(&xdts_meta_cell_path, None).map(|_| ()),
            &format!("meta cellAssets path:{label}"),
        );

        // frame values[0]
        let xdts_frame_val = xdts_with_body(&format!(
            r#"{{"header":{{"shitateyaCelMeta":{{"fps":24,"layers":[{{"id":"body","name":"体","zOrder":0,"cellAssets":{{"A1":"cells/a1.png"}}}}]}}}},"timeTables":[{{"duration":4,"timeTableHeaders":[{{"fieldId":0,"names":["体"]}}],"fields":[{{"fieldId":0,"tracks":[{{"trackNo":0,"frames":[{{"frame":0,"data":[{{"id":0,"values":[{bad_json}]}}]}}]}}]}}]}}"#
        ));
        assert_invalid_spec(
            xdts_text_to_cel_timesheet(&xdts_frame_val, None).map(|_| ()),
            &format!("frame values[0]:{label}"),
        );

        // External cell_assets outer key, inner key, inner value
        let clean_xdts = xdts_with_body(
            r#"{"header":{"shitateyaCelMeta":{"fps":24,"layers":[{"id":"body","name":"体","zOrder":0,"cellAssets":{}}]}},"timeTables":[{"duration":4,"timeTableHeaders":[{"fieldId":0,"names":["体"]}],"fields":[{"fieldId":0,"tracks":[{"trackNo":0,"frames":[]}]}]}]}"#,
        );
        let mut outer_bad = BTreeMap::new();
        outer_bad.insert(bad.to_string(), BTreeMap::new());
        assert_invalid_spec(
            xdts_text_to_cel_timesheet(&clean_xdts, Some(&outer_bad)).map(|_| ()),
            &format!("cell_assets outer layer_id:{label}"),
        );

        let mut inner_key_bad = BTreeMap::new();
        inner_key_bad.insert(
            "body".to_string(),
            BTreeMap::from([(bad.to_string(), "cells/a1.png".to_string())]),
        );
        assert_invalid_spec(
            xdts_text_to_cel_timesheet(&clean_xdts, Some(&inner_key_bad)).map(|_| ()),
            &format!("cell_assets inner key:{label}"),
        );

        let mut inner_val_bad = BTreeMap::new();
        inner_val_bad.insert(
            "body".to_string(),
            BTreeMap::from([("A1".to_string(), bad.to_string())]),
        );
        assert_invalid_spec(
            xdts_text_to_cel_timesheet(&clean_xdts, Some(&inner_val_bad)).map(|_| ()),
            &format!("cell_assets inner path:{label}"),
        );
    }

    // cellAssets non-string value and empty/whitespace-only key/path must NOT be silently dropped.
    for (label, cell_assets_json) in [
        ("non_string", r#"{"A1":123}"#),
        ("null_value", r#"{"A1":null}"#),
        ("empty_key", r#"{"":"cells/a1.png"}"#),
        ("spaces_key", r#"{"   ":"cells/a1.png"}"#),
        ("empty_path", r#"{"A1":""}"#),
        ("spaces_path", r#"{"A1":"   "}"#),
        ("dup_trimmed_in_meta", r#"{"A1":"a.png"," A1 ":"b.png"}"#),
    ] {
        let xdts = xdts_with_body(&format!(
            r#"{{"header":{{"shitateyaCelMeta":{{"fps":24,"layers":[{{"id":"body","name":"体","zOrder":0,"cellAssets":{cell_assets_json}}}]}}}},"timeTables":[{{"duration":4,"timeTableHeaders":[{{"fieldId":0,"names":["体"]}}],"fields":[{{"fieldId":0,"tracks":[{{"trackNo":0,"frames":[]}}]}}]}}]}}"#
        ));
        assert_invalid_spec(
            xdts_text_to_cel_timesheet(&xdts, None).map(|_| ()),
            &format!("meta cellAssets {label}"),
        );
    }

    // Duplicate trimmed key within external cell_assets map rejected; cross-map override succeeds.
    let meta_base = xdts_with_body(
        r#"{"header":{"shitateyaCelMeta":{"fps":24,"layers":[{"id":"body","name":"体","zOrder":0,"cellAssets":{"A1":"cells/old.png"}}]}},"timeTables":[{"duration":4,"timeTableHeaders":[{"fieldId":0,"names":["体"]}],"fields":[{"fieldId":0,"tracks":[{"trackNo":0,"frames":[{"frame":0,"data":[{"id":0,"values":["A1"]}]}]}]}]}]}"#,
    );
    let dup_override = BTreeMap::from([(
        "body".to_string(),
        BTreeMap::from([
            ("A1".to_string(), "cells/1.png".to_string()),
            (" A1 ".to_string(), "cells/2.png".to_string()),
        ]),
    )]);
    assert_invalid_spec(
        xdts_text_to_cel_timesheet(&meta_base, Some(&dup_override)).map(|_| ()),
        "duplicate trimmed key inside override map",
    );
    let cross_override = BTreeMap::from([(
        "body".to_string(),
        BTreeMap::from([(" A1 ".to_string(), "cells/new.png".to_string())]),
    )]);
    let overridden = xdts_text_to_cel_timesheet(&meta_base, Some(&cross_override))
        .expect("cross-map override must succeed");
    assert_eq!(
        overridden.layers[0].cells.get("A1").map(String::as_str),
        Some("cells/new.png")
    );

    // 5. Non-object shitateyaCelMeta, invalid explicit fps / zOrder / trackNo rejected.
    for (label, meta_json) in [
        ("array", r#"[]"#),
        ("string", r#""bad""#),
        ("number", r#"42"#),
        ("bool", r#"true"#),
    ] {
        let xdts = xdts_with_body(&format!(
            r#"{{"header":{{"shitateyaCelMeta":{meta_json}}},"timeTables":[{{"duration":4,"timeTableHeaders":[{{"fieldId":0,"names":["体"]}}],"fields":[{{"fieldId":0,"tracks":[{{"trackNo":0,"frames":[]}}]}}]}}]}}"#
        ));
        assert_invalid_spec(
            xdts_text_to_cel_timesheet(&xdts, None).map(|_| ()),
            &format!("non-object shitateyaCelMeta:{label}"),
        );
    }
    for (label, fps_json) in [
        ("zero", "0"),
        ("neg", "-1"),
        ("over", "241"),
        ("float", "12.5"),
        ("string", r#""24""#),
    ] {
        let xdts = xdts_with_body(&format!(
            r#"{{"header":{{"shitateyaCelMeta":{{"fps":{fps_json},"layers":[]}}}},"timeTables":[{{"duration":4,"timeTableHeaders":[{{"fieldId":0,"names":["体"]}}],"fields":[{{"fieldId":0,"tracks":[{{"trackNo":0,"frames":[]}}]}}]}}]}}"#
        ));
        assert_invalid_spec(
            xdts_text_to_cel_timesheet(&xdts, None).map(|_| ()),
            &format!("invalid explicit fps:{label}"),
        );
    }
    for (label, z_json) in [
        ("float", "1.5"),
        ("string", r#""1""#),
        ("i64_max", "9223372036854775807"),
        ("i64_min", "-9223372036854775808"),
    ] {
        let xdts = xdts_with_body(&format!(
            r#"{{"header":{{"shitateyaCelMeta":{{"fps":24,"layers":[{{"id":"body","name":"体","zOrder":{z_json},"cellAssets":{{}}}}]}}}},"timeTables":[{{"duration":4,"timeTableHeaders":[{{"fieldId":0,"names":["体"]}}],"fields":[{{"fieldId":0,"tracks":[{{"trackNo":0,"frames":[]}}]}}]}}]}}"#
        ));
        assert_invalid_spec(
            xdts_text_to_cel_timesheet(&xdts, None).map(|_| ()),
            &format!("invalid explicit zOrder:{label}"),
        );
    }
    for (label, track_no_json) in [
        ("neg", "-1"),
        ("float", "0.5"),
        ("string", r#""0""#),
        ("u64_max_plus_1", "18446744073709551616"),
    ] {
        let xdts = xdts_with_body(&format!(
            r#"{{"timeTables":[{{"duration":4,"timeTableHeaders":[{{"fieldId":0,"names":["体"]}}],"fields":[{{"fieldId":0,"tracks":[{{"trackNo":{track_no_json},"frames":[]}}]}}]}}]}}"#
        ));
        assert_invalid_spec(
            xdts_text_to_cel_timesheet(&xdts, None).map(|_| ()),
            &format!("invalid explicit trackNo:{label}"),
        );
    }

    // Defaults when shitateyaCelMeta / fps / zOrder / trackNo are absent or null.
    let defaults_absent = xdts_with_body(
        r#"{"header":{"shitateyaCelMeta":null},"timeTables":[{"duration":4,"timeTableHeaders":[{"fieldId":0,"names":["体"]}],"fields":[{"fieldId":0,"tracks":[{"frames":[]}]}]}]}"#,
    );
    let parsed_absent =
        xdts_text_to_cel_timesheet(&defaults_absent, None).expect("absent/null defaults");
    assert_eq!(parsed_absent.fps, 24);
    assert_eq!(parsed_absent.layers[0].z_order, 0);

    let defaults_null_fields = xdts_with_body(
        r#"{"header":{"shitateyaCelMeta":{"fps":null,"layers":[{"id":"body","name":"体","zOrder":null,"cellAssets":{}}]}},"timeTables":[{"duration":4,"timeTableHeaders":[{"fieldId":0,"names":["体"]}],"fields":[{"fieldId":0,"tracks":[{"trackNo":null,"frames":[]}]}]}]}"#,
    );
    let parsed_nulls =
        xdts_text_to_cel_timesheet(&defaults_null_fields, None).expect("null field defaults");
    assert_eq!(parsed_nulls.fps, 24);
    assert_eq!(parsed_nulls.layers[0].z_order, 0);

    // 6. Deterministic round-trip with unsorted input exposures.
    let sheet = valid_sheet();
    let xdts_1 = cel_timesheet_to_xdts_text(&sheet).expect("export 1");
    let re_1 = xdts_text_to_cel_timesheet(&xdts_1, None).expect("reimport 1");
    let xdts_2 = cel_timesheet_to_xdts_text(&re_1).expect("export 2");
    let re_2 = xdts_text_to_cel_timesheet(&xdts_2, None).expect("reimport 2");
    assert_eq!(xdts_1, xdts_2, "XDTS export must be byte-identical");
    assert_eq!(re_1, re_2, "reimported specs must be identical");
    for fr in 0..sheet.total_frames {
        assert_eq!(
            re_1.evaluate_frame(fr).unwrap(),
            sheet.evaluate_frame(fr).unwrap(),
            "frame {fr} mismatch after XDTS roundtrip"
        );
    }
    assert!(re_1.layers[0].exposures[0].hold);
    assert!(re_1.layers[1]
        .exposures
        .iter()
        .any(|r| r.start_frame == 2 && r.duration_frames == 2 && r.cell_key.is_none()));
    assert!(re_1.layers[1]
        .exposures
        .iter()
        .any(|r| r.start_frame == 4 && r.duration_frames == 4 && r.hold));
}

#[test]
fn scenario_4_keying_validation_nonfinite_zero_div_and_extreme_bounds() {
    let base = ClipKeyerSpec {
        enabled: true,
        ..ClipKeyerSpec::default()
    };
    base.validate().expect("default active keyer valid");

    // Boundary values including -0.0 pass validate(); non-finite and out-of-range fail.
    for v in [0.0, -0.0, 0.5, 1.0] {
        let s = ClipKeyerSpec {
            similarity: v,
            smoothness: v,
            spill_suppression: v,
            luma_min: v,
            luma_max: v,
            luma_softness: v,
            edge_feather: v,
            edge_choke: v,
            ..base.clone()
        };
        s.validate().expect("valid boundary value must pass");
    }
    assert!(ClipKeyerSpec {
        edge_choke: -1.0,
        ..base.clone()
    }
    .validate()
    .is_ok());

    for bad_unit in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.001, 1.001] {
        assert_invalid_spec(
            ClipKeyerSpec {
                similarity: bad_unit,
                ..base.clone()
            }
            .validate(),
            &format!("similarity={bad_unit}"),
        );
        assert_invalid_spec(
            ClipKeyerSpec {
                smoothness: bad_unit,
                ..base.clone()
            }
            .validate(),
            &format!("smoothness={bad_unit}"),
        );
        assert_invalid_spec(
            ClipKeyerSpec {
                spill_suppression: bad_unit,
                ..base.clone()
            }
            .validate(),
            &format!("spill_suppression={bad_unit}"),
        );
        assert_invalid_spec(
            ClipKeyerSpec {
                luma_min: bad_unit,
                ..base.clone()
            }
            .validate(),
            &format!("luma_min={bad_unit}"),
        );
        assert_invalid_spec(
            ClipKeyerSpec {
                luma_max: bad_unit,
                ..base.clone()
            }
            .validate(),
            &format!("luma_max={bad_unit}"),
        );
        assert_invalid_spec(
            ClipKeyerSpec {
                luma_softness: bad_unit,
                ..base.clone()
            }
            .validate(),
            &format!("luma_softness={bad_unit}"),
        );
        assert_invalid_spec(
            ClipKeyerSpec {
                edge_feather: bad_unit,
                ..base.clone()
            }
            .validate(),
            &format!("edge_feather={bad_unit}"),
        );
    }
    for bad_choke in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -1.001, 1.001] {
        assert_invalid_spec(
            ClipKeyerSpec {
                edge_choke: bad_choke,
                ..base.clone()
            }
            .validate(),
            &format!("edge_choke={bad_choke}"),
        );
    }

    // Direct evaluation with invalid specs MUST match clamped/defaulted reference byte-for-byte.
    let (w, h) = (16, 16);
    let plate = build_keying_plate(w, h);

    let nonfinite_chroma = ClipKeyerSpec {
        enabled: true,
        mode: KeyerMode::Chroma,
        key_color: [0, 177, 64],
        similarity: f64::NAN,
        smoothness: f64::INFINITY,
        spill_suppression: f64::NEG_INFINITY,
        edge_choke: f64::NAN,
        edge_feather: f64::INFINITY,
        ..ClipKeyerSpec::default()
    };
    let ref_zero_chroma = ClipKeyerSpec {
        enabled: true,
        mode: KeyerMode::Chroma,
        key_color: [0, 177, 64],
        similarity: 0.0,
        smoothness: 0.0,
        spill_suppression: 0.0,
        edge_choke: 0.0,
        edge_feather: 0.0,
        ..ClipKeyerSpec::default()
    };
    let mut out_bad = plate.clone();
    let mut out_ref = plate.clone();
    apply_clip_keyer_rgba(&mut out_bad, w, h, &nonfinite_chroma);
    apply_clip_keyer_rgba(&mut out_ref, w, h, &ref_zero_chroma);
    assert_eq!(out_bad, out_ref, "non-finite chroma must match 0.0 ref");

    let oor_chroma = ClipKeyerSpec {
        enabled: true,
        mode: KeyerMode::Chroma,
        key_color: [0, 71, 187],
        similarity: 99.0,
        smoothness: -5.0,
        spill_suppression: 10.0,
        edge_choke: -5.0,
        edge_feather: 5.0,
        ..ClipKeyerSpec::default()
    };
    let ref_oor_chroma = ClipKeyerSpec {
        enabled: true,
        mode: KeyerMode::Chroma,
        key_color: [0, 71, 187],
        similarity: 1.0,
        smoothness: 0.0,
        spill_suppression: 1.0,
        edge_choke: -1.0,
        edge_feather: 1.0,
        ..ClipKeyerSpec::default()
    };
    let mut out_bad = plate.clone();
    let mut out_ref = plate.clone();
    apply_clip_keyer_rgba(&mut out_bad, w, h, &oor_chroma);
    apply_clip_keyer_rgba(&mut out_ref, w, h, &ref_oor_chroma);
    assert_eq!(
        out_bad, out_ref,
        "out-of-range chroma must match clamped ref"
    );

    // Luma Band with reversed min/max matches sorted min/max byte-for-byte.
    let luma_rev = ClipKeyerSpec {
        enabled: true,
        mode: KeyerMode::Luma,
        luma_mode: LumaKeyMode::Band,
        luma_min: 0.85,
        luma_max: 0.15,
        luma_softness: 0.0,
        invert: true,
        ..ClipKeyerSpec::default()
    };
    let luma_ord = ClipKeyerSpec {
        luma_min: 0.15,
        luma_max: 0.85,
        ..luma_rev.clone()
    };
    let mut out_rev = plate.clone();
    let mut out_ord = plate.clone();
    apply_clip_keyer_rgba(&mut out_rev, w, h, &luma_rev);
    apply_clip_keyer_rgba(&mut out_ord, w, h, &luma_ord);
    assert_eq!(out_rev, out_ord, "reversed luma band must match ordered");

    // Non-finite luma params match 0.0 reference.
    let luma_nf = ClipKeyerSpec {
        enabled: true,
        mode: KeyerMode::Luma,
        luma_mode: LumaKeyMode::Band,
        luma_min: f64::NAN,
        luma_max: f64::INFINITY,
        luma_softness: f64::NEG_INFINITY,
        ..ClipKeyerSpec::default()
    };
    let luma_ref = ClipKeyerSpec {
        enabled: true,
        mode: KeyerMode::Luma,
        luma_mode: LumaKeyMode::Band,
        luma_min: 0.0,
        luma_max: 0.0,
        luma_softness: 0.0,
        ..ClipKeyerSpec::default()
    };
    let mut out_nf = plate.clone();
    let mut out_lr = plate.clone();
    apply_clip_keyer_rgba(&mut out_nf, w, h, &luma_nf);
    apply_clip_keyer_rgba(&mut out_lr, w, h, &luma_ref);
    assert_eq!(out_nf, out_lr, "non-finite luma must match 0.0 ref");

    // Extreme preview_scale matches exact fallback/clamp reference.
    let scale_spec = ClipKeyerSpec {
        enabled: true,
        mode: KeyerMode::Chroma,
        key_color: [0, 177, 64],
        similarity: 0.25,
        smoothness: 0.05,
        edge_choke: 0.45,
        edge_feather: 0.4,
        ..ClipKeyerSpec::default()
    };
    let mut ref_1 = plate.clone();
    apply_clip_keyer_rgba_scaled(&mut ref_1, w, h, &scale_spec, 1.0);
    let mut ref_01 = plate.clone();
    apply_clip_keyer_rgba_scaled(&mut ref_01, w, h, &scale_spec, 0.1);
    for bad_scale in [
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        0.0,
        -0.0,
        -2.0,
        100.0,
    ] {
        let mut out = plate.clone();
        apply_clip_keyer_rgba_scaled(&mut out, w, h, &scale_spec, bad_scale);
        assert_eq!(out, ref_1, "preview_scale={bad_scale} must match 1.0");
    }
    let mut out_tiny = plate.clone();
    apply_clip_keyer_rgba_scaled(&mut out_tiny, w, h, &scale_spec, 1e-9);
    assert_eq!(out_tiny, ref_01, "preview_scale=1e-9 must match 0.1");

    // 1x1 extreme choke/feather preserves opacity cleanly matching no-choke/no-feather ref.
    let px_1x1 = vec![220, 40, 40, 255];
    let mut one_extreme = px_1x1.clone();
    let mut one_ref = px_1x1;
    let spec_1x1_ext = ClipKeyerSpec {
        enabled: true,
        mode: KeyerMode::Chroma,
        key_color: [0, 177, 64],
        similarity: 0.2,
        smoothness: 0.0,
        edge_choke: 1.0,
        edge_feather: 1.0,
        ..ClipKeyerSpec::default()
    };
    let spec_1x1_ref = ClipKeyerSpec {
        edge_choke: 0.0,
        edge_feather: 0.0,
        ..spec_1x1_ext.clone()
    };
    apply_clip_keyer_rgba(&mut one_extreme, 1, 1, &spec_1x1_ext);
    apply_clip_keyer_rgba(&mut one_ref, 1, 1, &spec_1x1_ref);
    assert_eq!(
        one_extreme, one_ref,
        "1x1 extreme choke/feather matches ref"
    );
    assert_eq!(one_extreme[3], 255);

    // Zero width/height, huge dimensions, short buffer, disabled, bypassed leave buffer byte-identical.
    let sentinel = vec![11u8, 22, 33, 44, 55, 66, 77, 88];
    let mut b = sentinel.clone();
    apply_clip_keyer_rgba(&mut b, 0, 2, &scale_spec);
    assert_eq!(b, sentinel);
    apply_clip_keyer_rgba(&mut b, 2, 0, &scale_spec);
    assert_eq!(b, sentinel);
    apply_clip_keyer_rgba(&mut b, u32::MAX, 2, &scale_spec);
    assert_eq!(b, sentinel);
    apply_clip_keyer_rgba(&mut b, 4, 4, &scale_spec); // needs 64 bytes > 8
    assert_eq!(b, sentinel);

    let disabled = ClipKeyerSpec {
        enabled: false,
        ..scale_spec.clone()
    };
    apply_clip_keyer_rgba(&mut b, 2, 1, &disabled);
    assert_eq!(b, sentinel);
    let bypassed = ClipKeyerSpec {
        bypassed: true,
        ..scale_spec
    };
    apply_clip_keyer_rgba(&mut b, 2, 1, &bypassed);
    assert_eq!(b, sentinel);
}

#[test]
fn scenario_5_keying_serde_roundtrip_and_baseline_hash_compat() {
    // 1. Empty JSON -> default, inactive, valid.
    let def: ClipKeyerSpec = serde_json::from_str("{}").expect("empty JSON deserializes");
    assert_eq!(def, ClipKeyerSpec::default());
    assert!(def.is_default());
    assert!(!def.is_active());
    def.validate().expect("default validates");

    // 2. -0.0 JSON accepted, is_default() == true, output byte-identical to +0.0.
    let neg_zero: ClipKeyerSpec =
        serde_json::from_str(r#"{"edge_choke":-0.0,"edge_feather":-0.0}"#)
            .expect("-0.0 deserializes");
    assert!(neg_zero.is_default());
    neg_zero.validate().expect("-0.0 validates");

    let (w, h) = (16, 16);
    let plate = build_keying_plate(w, h);
    let neg_active = ClipKeyerSpec {
        enabled: true,
        edge_choke: -0.0,
        edge_feather: -0.0,
        similarity: -0.0,
        smoothness: -0.0,
        spill_suppression: -0.0,
        ..ClipKeyerSpec::default()
    };
    let pos_active = ClipKeyerSpec {
        enabled: true,
        edge_choke: 0.0,
        edge_feather: 0.0,
        similarity: 0.0,
        smoothness: 0.0,
        spill_suppression: 0.0,
        ..ClipKeyerSpec::default()
    };
    let mut out_neg = plate.clone();
    let mut out_pos = plate.clone();
    apply_clip_keyer_rgba(&mut out_neg, w, h, &neg_active);
    apply_clip_keyer_rgba(&mut out_pos, w, h, &pos_active);
    assert_eq!(
        out_neg, out_pos,
        "-0.0 must produce identical output to +0.0"
    );

    // 3. Full JSON round-trip across modes and flags.
    let cases = vec![
        (
            ClipKeyerSpec {
                enabled: true,
                mode: KeyerMode::Chroma,
                key_color: [0, 177, 64],
                similarity: 0.28,
                smoothness: 0.07,
                spill_suppression: 0.75,
                edge_choke: 0.37,   // fractional radius interpolation path
                edge_feather: 0.31, // fractional radius interpolation path
                ..ClipKeyerSpec::default()
            },
            1.0,
        ),
        (
            ClipKeyerSpec {
                enabled: true,
                mode: KeyerMode::Chroma,
                key_color: [0, 71, 187],
                similarity: 0.24,
                smoothness: 0.08,
                spill_suppression: 0.65,
                edge_choke: -0.33,
                edge_feather: 0.19,
                ..ClipKeyerSpec::default()
            },
            0.5, // non-1.0 preview_scale path
        ),
        (
            ClipKeyerSpec {
                enabled: true,
                mode: KeyerMode::Chroma,
                key_color: [210, 32, 48],
                similarity: 0.22,
                smoothness: 0.09,
                spill_suppression: 0.80,
                invert: true,
                ..ClipKeyerSpec::default()
            },
            1.0,
        ),
        (
            ClipKeyerSpec {
                enabled: true,
                mode: KeyerMode::Luma,
                luma_mode: LumaKeyMode::Black,
                luma_min: 0.14,
                luma_softness: 0.09,
                edge_choke: 0.22,
                edge_feather: 0.17,
                ..ClipKeyerSpec::default()
            },
            0.75,
        ),
        (
            ClipKeyerSpec {
                enabled: true,
                mode: KeyerMode::Luma,
                luma_mode: LumaKeyMode::White,
                luma_max: 0.86,
                luma_softness: 0.08,
                invert: true,
                ..ClipKeyerSpec::default()
            },
            1.0,
        ),
        (
            ClipKeyerSpec {
                enabled: true,
                mode: KeyerMode::Luma,
                luma_mode: LumaKeyMode::Band,
                luma_min: 0.15,
                luma_max: 0.85,
                luma_softness: 0.1,
                bypassed: false,
                ..ClipKeyerSpec::default()
            },
            1.0,
        ),
    ];

    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for (spec, scale) in cases {
        spec.validate().expect("case spec valid");
        let json = serde_json::to_string(&spec).expect("serialize");
        let back: ClipKeyerSpec = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back, spec, "serde round-trip mismatch");

        let mut buf = plate.clone();
        apply_clip_keyer_rgba_scaled(&mut buf, w, h, &back, scale);
        fnv1a_update(&mut hash, &buf);
    }

    eprintln!("ISSUE_1191_KEYING_BASELINE_HASH=0x{hash:016x}");
    assert_eq!(
        hash, 0x015b_e16b_4347_cc58,
        "通常入力のキー抜き出力ハッシュが変更前（origin/main）と一致していません"
    );
}
