use std::collections::BTreeMap;

use shitateya_core::features::timeline::domain::cel_timesheet::{
    cel_timesheet_to_xdts_text, xdts_text_to_cel_timesheet, CelExposureRun, CelSheetLayer,
    CelTimesheetSpec,
};

#[test]
fn scenario_xdts_import_trims_cell_keys_in_meta_and_overrides() {
    // 1. Embedded cellAssets key has surrounding whitespace (" A1 "), frame references "A1" and " A1 "
    let xdts_meta_ws = r#"exchangeDigitalTimeSheet Save Data
{
  "header": {
    "cut": "C01",
    "scene": "S01",
    "shitateyaCelMeta": {
      "fps": 24,
      "layers": [{
        "id": "body",
        "name": "体",
        "zOrder": 1,
        "cellAssets": { " A1 ": "cells/a1.png" }
      }]
    }
  },
  "timeTables": [{
    "duration": 6,
    "name": "C01",
    "timeTableHeaders": [{ "fieldId": 0, "names": ["体"] }],
    "fields": [{
      "fieldId": 0,
      "tracks": [{
        "trackNo": 0,
        "frames": [
          { "frame": 0, "data": [{ "id": 0, "values": ["A1"] }] },
          { "frame": 3, "data": [{ "id": 0, "values": [" A1 "] }] }
        ]
      }]
    }]
  }],
  "version": 5
}"#;
    let res_meta = xdts_text_to_cel_timesheet(xdts_meta_ws, None);
    let meta_ok = res_meta
        .as_ref()
        .ok()
        .and_then(|s| s.evaluate_frame(0).ok())
        .and_then(|hits| {
            hits.first()
                .map(|h| (h.cell_key.clone(), h.asset_path.clone()))
        });
    let meta_has_trimmed = res_meta.as_ref().ok().is_some_and(|s| {
        s.layers[0].cells.contains_key("A1") && !s.layers[0].cells.contains_key(" A1 ")
    });
    println!(
        "CASE meta_whitespace_key: ok={} trimmed_key={meta_has_trimmed} hit={meta_ok:?} err={:?}",
        res_meta.is_ok(),
        res_meta.as_ref().err().map(ToString::to_string)
    );

    // 2. External override map key has surrounding whitespace (" A2 "), frame references "A2"
    let xdts_override_ws = r#"exchangeDigitalTimeSheet Save Data
{
  "header": {
    "cut": "C02",
    "scene": "S01",
    "shitateyaCelMeta": {
      "fps": 24,
      "layers": [{
        "id": "eye",
        "name": "目",
        "zOrder": 2,
        "cellAssets": { "A2": "cells/old_a2.png" }
      }]
    }
  },
  "timeTables": [{
    "duration": 4,
    "name": "C02",
    "timeTableHeaders": [{ "fieldId": 0, "names": ["目"] }],
    "fields": [{
      "fieldId": 0,
      "tracks": [{
        "trackNo": 0,
        "frames": [
          { "frame": 0, "data": [{ "id": 0, "values": ["A2"] }] }
        ]
      }]
    }]
  }],
  "version": 5
}"#;
    let mut override_cells = BTreeMap::new();
    override_cells.insert(" A2 ".to_string(), "cells/new_a2.png".to_string());
    let mut override_map = BTreeMap::new();
    override_map.insert("eye".to_string(), override_cells);
    let res_override = xdts_text_to_cel_timesheet(xdts_override_ws, Some(&override_map));
    let override_hit = res_override
        .as_ref()
        .ok()
        .and_then(|s| s.evaluate_frame(0).ok())
        .and_then(|hits| {
            hits.first()
                .map(|h| (h.cell_key.clone(), h.asset_path.clone()))
        });
    let override_clean = res_override.as_ref().ok().is_some_and(|s| {
        s.layers[0].cells.len() == 1
            && s.layers[0].cells.get("A2").map(String::as_str) == Some("cells/new_a2.png")
    });
    println!(
        "CASE override_whitespace_key: ok={} single_overridden={override_clean} hit={override_hit:?} err={:?}",
        res_override.is_ok(),
        res_override.as_ref().err().map(ToString::to_string)
    );

    // 3. External override map supplies a brand-new cell with surrounding whitespace (" B1 ")
    let xdts_override_new = r#"exchangeDigitalTimeSheet Save Data
{
  "header": {
    "cut": "C03",
    "scene": "S01",
    "shitateyaCelMeta": {
      "fps": 24,
      "layers": [{
        "id": "mouth",
        "name": "口",
        "zOrder": 3,
        "cellAssets": {}
      }]
    }
  },
  "timeTables": [{
    "duration": 4,
    "name": "C03",
    "timeTableHeaders": [{ "fieldId": 0, "names": ["口"] }],
    "fields": [{
      "fieldId": 0,
      "tracks": [{
        "trackNo": 0,
        "frames": [
          { "frame": 0, "data": [{ "id": 0, "values": ["B1"] }] }
        ]
      }]
    }]
  }],
  "version": 5
}"#;
    let mut new_cells = BTreeMap::new();
    new_cells.insert(" B1 ".to_string(), "cells/b1.png".to_string());
    let mut new_map = BTreeMap::new();
    new_map.insert("mouth".to_string(), new_cells);
    let res_new = xdts_text_to_cel_timesheet(xdts_override_new, Some(&new_map));
    let new_hit = res_new
        .as_ref()
        .ok()
        .and_then(|s| s.evaluate_frame(0).ok())
        .and_then(|hits| {
            hits.first()
                .map(|h| (h.cell_key.clone(), h.asset_path.clone()))
        });
    println!(
        "CASE override_new_whitespace_key: ok={} hit={new_hit:?} err={:?}",
        res_new.is_ok(),
        res_new.as_ref().err().map(ToString::to_string)
    );

    // 4. Normal round-trip remains identical
    let mut normal_cells = BTreeMap::new();
    normal_cells.insert("A1".to_string(), "cells/a1.png".to_string());
    let normal_spec = CelTimesheetSpec {
        fps: 24,
        total_frames: 6,
        layers: vec![CelSheetLayer {
            id: "bg".to_string(),
            name: "背景".to_string(),
            z_order: 0,
            cells: normal_cells,
            exposures: vec![CelExposureRun {
                start_frame: 0,
                duration_frames: 6,
                cell_key: Some("A1".to_string()),
                hold: false,
            }],
        }],
    };
    let exported = cel_timesheet_to_xdts_text(&normal_spec).expect("export xdts");
    let reimported = xdts_text_to_cel_timesheet(&exported, None).expect("reimport xdts");
    assert_eq!(reimported, normal_spec);
    println!("CASE normal_roundtrip: ok=true");

    assert!(
        res_meta.is_ok(),
        "embedded whitespace cell key must succeed"
    );
    assert!(meta_has_trimmed);
    assert_eq!(
        meta_ok,
        Some(("A1".to_string(), "cells/a1.png".to_string()))
    );
    assert!(
        res_override.is_ok(),
        "override whitespace cell key must succeed"
    );
    assert!(override_clean);
    assert_eq!(
        override_hit,
        Some(("A2".to_string(), "cells/new_a2.png".to_string()))
    );
    assert!(
        res_new.is_ok(),
        "new override whitespace cell key must succeed"
    );
    assert_eq!(
        new_hit,
        Some(("B1".to_string(), "cells/b1.png".to_string()))
    );
}
