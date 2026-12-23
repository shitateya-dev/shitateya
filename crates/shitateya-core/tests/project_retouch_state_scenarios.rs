use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::{
    BrushStrokeMode, CanvasSelection, CanvasSpec, ColorWheelOffset, ColorWheelsSpec,
    CurveControlPoint, LayerBrushStroke, LayerKind, ProjectError, ProjectToneCurve, SelectionShape,
};

static SCENARIO_DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempScenarioDir {
    root: PathBuf,
}

impl TempScenarioDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_retouch_state_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp scenario directory should be created");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempScenarioDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn retouch_curves_color_wheels_selection_mask_strokes_undo_and_sht_persistence_scenario() {
    let ws = TempScenarioDir::new("full_retouch");
    let app = ShitateyaApp::new();

    let created = app
        .create_project(
            "Portrait Grade & Retouch".to_string(),
            CanvasSpec {
                width: 1920,
                height: 1080,
                fps: 30,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("project should be created");
    let project_id = created.document.id.clone();
    assert!(created.document.tone_curve.is_identity());
    assert!(created.document.color_wheels.is_neutral());
    assert!(created.document.selection.is_none());

    let flows = app.project_flows();
    let after_layer = flows
        .add_layer(
            &project_id,
            "Portrait Base".to_string(),
            LayerKind::Image,
            Some("/photos/portrait_raw.png".to_string()),
        )
        .expect("base layer should be added");
    let base_layer_id = after_layer.document.layers[0].id.clone();
    assert!(after_layer.document.layers[0].brush_strokes.is_empty());

    // 1. Apply non-destructive multi-channel S-curve tone curve
    let filmic_curve = ProjectToneCurve {
        rgb: vec![
            CurveControlPoint::new(0.0, 0.04),
            CurveControlPoint::new(0.25, 0.20),
            CurveControlPoint::new(0.5, 0.52),
            CurveControlPoint::new(0.75, 0.84),
            CurveControlPoint::new(1.0, 0.98),
        ],
        red: vec![
            CurveControlPoint::new(0.0, 0.0),
            CurveControlPoint::new(0.55, 0.60),
            CurveControlPoint::new(1.0, 1.0),
        ],
        green: vec![
            CurveControlPoint::new(0.0, 0.0),
            CurveControlPoint::new(1.0, 1.0),
        ],
        blue: vec![
            CurveControlPoint::new(0.0, 0.03),
            CurveControlPoint::new(0.5, 0.47),
            CurveControlPoint::new(1.0, 0.95),
        ],
    };
    let after_curve = flows
        .set_tone_curve(&project_id, filmic_curve.clone())
        .expect("valid tone curve should be stored");
    assert_eq!(after_curve.document.tone_curve, filmic_curve);
    assert!(!after_curve.document.tone_curve.is_identity());
    assert!(after_curve.can_undo);

    // 2. Configure 3-way color wheels (Lift / Gamma / Gain)
    let cinematic_wheels = ColorWheelsSpec {
        lift: ColorWheelOffset {
            r: -0.04,
            g: 0.01,
            b: 0.08,
            luma: -0.05,
        },
        gamma: ColorWheelOffset {
            r: 0.06,
            g: 0.02,
            b: -0.03,
            luma: 0.04,
        },
        gain: ColorWheelOffset {
            r: 0.10,
            g: 0.05,
            b: -0.06,
            luma: 0.08,
        },
    };
    let after_wheels = flows
        .set_color_wheels(&project_id, cinematic_wheels)
        .expect("valid 3-way color wheels should be stored");
    assert_eq!(after_wheels.document.color_wheels, cinematic_wheels);
    assert!(!after_wheels.document.color_wheels.is_neutral());

    // 3. Create feathered elliptical selection, verify clear + undo recovery
    let subject_selection = CanvasSelection {
        shape: SelectionShape::Ellipse,
        x: 420.0,
        y: 140.0,
        width: 860.0,
        height: 780.0,
        feather_px: 24.5,
        inverted: false,
    };
    let after_selection = flows
        .set_selection(&project_id, subject_selection.clone())
        .expect("feathered ellipse selection should be set");
    assert_eq!(
        after_selection.document.selection.as_ref(),
        Some(&subject_selection)
    );

    let after_clear_selection = flows
        .clear_selection(&project_id)
        .expect("selection should clear cleanly");
    assert!(after_clear_selection.document.selection.is_none());

    let after_undo_clear_selection = flows
        .undo(&project_id)
        .expect("undo should restore cleared selection");
    assert_eq!(
        after_undo_clear_selection.document.selection.as_ref(),
        Some(&subject_selection)
    );

    // 4. Append paint + mask hide + mask reveal brush strokes onto unlocked layer
    let paint_stroke = LayerBrushStroke {
        id: "stroke_paint_01".to_string(),
        mode: BrushStrokeMode::Paint,
        color_hex: "#f59e0b".to_string(),
        radius_px: 18.0,
        hardness: 0.65,
        opacity: 0.85,
        points: vec![(520.0, 310.0), (560.5, 325.0), (610.0, 342.25)],
        selection: None,
    };
    let mask_hide_stroke = LayerBrushStroke {
        id: "stroke_mask_hide_01".to_string(),
        mode: BrushStrokeMode::MaskHide,
        color_hex: "#000000".to_string(),
        radius_px: 42.0,
        hardness: 0.25,
        opacity: 1.0,
        points: vec![(800.0, 420.0), (845.0, 460.0), (910.0, 515.0)],
        selection: None,
    };
    let mask_reveal_stroke = LayerBrushStroke {
        id: "stroke_mask_reveal_01".to_string(),
        mode: BrushStrokeMode::MaskReveal,
        color_hex: "#ffffff".to_string(),
        radius_px: 20.0,
        hardness: 0.9,
        opacity: 0.75,
        points: vec![(830.0, 450.0)],
        selection: None,
    };

    flows
        .append_layer_brush_stroke(&project_id, &base_layer_id, paint_stroke.clone())
        .expect("paint stroke should append");
    flows
        .append_layer_brush_stroke(&project_id, &base_layer_id, mask_hide_stroke.clone())
        .expect("mask_hide stroke should append");
    let after_strokes = flows
        .append_layer_brush_stroke(&project_id, &base_layer_id, mask_reveal_stroke.clone())
        .expect("mask_reveal stroke should append");
    let expected_paint = LayerBrushStroke {
        selection: Some(subject_selection.clone()),
        ..paint_stroke.clone()
    };
    let expected_hide = LayerBrushStroke {
        selection: Some(subject_selection.clone()),
        ..mask_hide_stroke.clone()
    };
    let expected_reveal = LayerBrushStroke {
        selection: Some(subject_selection.clone()),
        ..mask_reveal_stroke.clone()
    };
    assert_eq!(
        after_strokes.document.layers[0].brush_strokes,
        vec![
            expected_paint.clone(),
            expected_hide.clone(),
            expected_reveal.clone()
        ]
    );

    // 5. Lock layer -> painting / masking / clearing brush strokes must be rejected without mutating revision
    let locked_snap = flows
        .set_layer_locked(&project_id, &base_layer_id, true)
        .expect("locking layer should succeed");
    let locked_revision = locked_snap.document.revision;

    let blocked_stroke = LayerBrushStroke {
        id: "stroke_blocked".to_string(),
        mode: BrushStrokeMode::MaskHide,
        color_hex: "#000000".to_string(),
        radius_px: 24.0,
        hardness: 0.5,
        opacity: 1.0,
        points: vec![(100.0, 100.0)],
        selection: None,
    };
    let append_err = flows.append_layer_brush_stroke(&project_id, &base_layer_id, blocked_stroke);
    assert!(
        matches!(append_err, Err(ProjectError::InvalidSpec(ref msg)) if msg.contains("locked")),
        "appending a brush stroke on a locked layer must fail with lock protection error"
    );
    let clear_err = flows.clear_layer_brush_strokes(&project_id, &base_layer_id);
    assert!(
        matches!(clear_err, Err(ProjectError::InvalidSpec(ref msg)) if msg.contains("locked")),
        "clearing brush strokes on a locked layer must fail with lock protection error"
    );

    let after_rejected = flows.get_project(&project_id).expect("project loads");
    assert_eq!(
        after_rejected.document.revision, locked_revision,
        "rejected locked-layer brush edits must not advance revision or history"
    );
    assert_eq!(after_rejected.document.layers[0].brush_strokes.len(), 3);

    // 6. Unlock -> clear strokes -> Undo restores all 3 strokes -> Redo clears -> Undo restores
    flows
        .set_layer_locked(&project_id, &base_layer_id, false)
        .expect("unlocking layer should succeed");
    let after_clear_strokes = flows
        .clear_layer_brush_strokes(&project_id, &base_layer_id)
        .expect("clearing brush strokes on unlocked layer should succeed");
    assert!(after_clear_strokes.document.layers[0]
        .brush_strokes
        .is_empty());

    let after_undo_clear = flows
        .undo(&project_id)
        .expect("undo should restore cleared brush strokes");
    assert!(after_undo_clear.can_redo);
    assert_eq!(
        after_undo_clear.document.layers[0].brush_strokes,
        vec![
            expected_paint.clone(),
            expected_hide.clone(),
            expected_reveal.clone()
        ]
    );

    let after_redo_clear = flows
        .redo(&project_id)
        .expect("redo should clear brush strokes again");
    assert!(after_redo_clear.document.layers[0].brush_strokes.is_empty());

    let restored_before_save = flows
        .undo(&project_id)
        .expect("second undo should restore all brush strokes");
    assert_eq!(
        restored_before_save.document.layers[0].brush_strokes,
        vec![
            expected_paint.clone(),
            expected_hide.clone(),
            expected_reveal.clone()
        ]
    );

    // Verify Undo/Redo also walks back and forward cleanly across tone curve, color wheels, and selection
    let after_inverted_sel = flows
        .set_selection(
            &project_id,
            CanvasSelection {
                inverted: true,
                ..subject_selection.clone()
            },
        )
        .expect("updating selection to inverted should succeed");
    assert!(
        after_inverted_sel
            .document
            .selection
            .as_ref()
            .expect("selection exists")
            .inverted
    );
    let after_undo_invert = flows.undo(&project_id).expect("undo inverted selection");
    assert!(
        !after_undo_invert
            .document
            .selection
            .as_ref()
            .expect("selection exists")
            .inverted
    );
    let after_redo_invert = flows.redo(&project_id).expect("redo inverted selection");
    assert!(
        after_redo_invert
            .document
            .selection
            .as_ref()
            .expect("selection exists")
            .inverted
    );

    // 7. Save .sht project and reload into a completely fresh ShitateyaApp instance
    let sht_path = ws.path("portrait-retouch.sht");
    let saved = app
        .save_project_to_path(&project_id, sht_path.to_str().expect("utf8 path"))
        .expect(".sht save should succeed");

    let fresh_app = ShitateyaApp::new();
    let reopened = fresh_app
        .open_project_from_path(sht_path.to_str().expect("utf8 path"), "gui")
        .expect(".sht reload in fresh instance should succeed");

    assert_eq!(reopened.document, saved.document);
    assert_eq!(reopened.document.tone_curve, filmic_curve);
    assert_eq!(reopened.document.color_wheels, cinematic_wheels);
    assert_eq!(
        reopened.document.selection,
        Some(CanvasSelection {
            inverted: true,
            ..subject_selection
        })
    );
    assert_eq!(
        reopened.document.layers[0].brush_strokes,
        vec![expected_paint, expected_hide, expected_reveal]
    );
}

#[test]
fn legacy_sht_without_retouch_fields_loads_with_defaults_and_rejects_invalid_retouch_specs() {
    let ws = TempScenarioDir::new("legacy_compat");
    let legacy_sht_path = ws.path("legacy-pre-retouch.sht");

    // Legacy .sht file saved before tone_curve / color_wheels / selection / brush_strokes existed
    let legacy_json = r##"{
  "format": "shitateya-project",
  "format_version": 2,
  "id": "proj_legacy_retouch_0001",
  "name": "Legacy Pre-Retouch Project",
  "revision": 4,
  "created_at": "2026-02-01T00:00:00Z",
  "updated_at": "2026-02-01T00:10:00Z",
  "canvas": {
    "width": 1280,
    "height": 720,
    "fps": 30,
    "background_hex": "#181a1e"
  },
  "crop": null,
  "master_adjustment": {
    "exposure": 0.0,
    "contrast": 0.0,
    "highlights": 0.0,
    "shadows": 0.0,
    "saturation": 0.0,
    "temperature": 0.0,
    "tint": 0.0,
    "sharpness": 0.0,
    "vignette": 0.0
  },
  "layers": [
    {
      "id": "layer_legacy_01",
      "name": "Base Photo",
      "kind": "image",
      "visible": true,
      "opacity": 1.0,
      "blend_mode": "normal",
      "source_path": "/photos/legacy.png",
      "adjustment": {
        "exposure": 0.0,
        "contrast": 0.0,
        "highlights": 0.0,
        "shadows": 0.0,
        "saturation": 0.0,
        "temperature": 0.0,
        "tint": 0.0,
        "sharpness": 0.0,
        "vignette": 0.0
      },
      "locked": false
    }
  ],
  "media_pool": [],
  "active_workspace": "photo"
}"##;
    fs::write(&legacy_sht_path, legacy_json).expect("legacy .sht should be written");

    let app = ShitateyaApp::new();
    let reopened = app
        .open_project_from_path(legacy_sht_path.to_str().expect("utf8 path"), "gui")
        .expect("legacy .sht without retouch fields must load cleanly");

    assert_eq!(reopened.document.tone_curve, ProjectToneCurve::default());
    assert!(reopened.document.tone_curve.is_identity());
    assert_eq!(reopened.document.color_wheels, ColorWheelsSpec::default());
    assert!(reopened.document.color_wheels.is_neutral());
    assert!(reopened.document.selection.is_none());
    assert!(reopened.document.layers[0].brush_strokes.is_empty());

    let flows = app.project_flows();
    let project_id = &reopened.document.id;
    let initial_rev = reopened.document.revision;

    // Invalid tone curves: non-monotonic X, duplicate X, out-of-range Y, too few points
    assert!(flows
        .set_tone_curve(
            project_id,
            ProjectToneCurve {
                rgb: vec![
                    CurveControlPoint::new(0.0, 0.0),
                    CurveControlPoint::new(0.7, 0.7),
                    CurveControlPoint::new(0.4, 0.5),
                    CurveControlPoint::new(1.0, 1.0),
                ],
                ..ProjectToneCurve::default()
            },
        )
        .is_err());
    assert!(flows
        .set_tone_curve(
            project_id,
            ProjectToneCurve {
                red: vec![
                    CurveControlPoint::new(0.0, 0.0),
                    CurveControlPoint::new(0.5, 0.4),
                    CurveControlPoint::new(0.5, 0.6),
                    CurveControlPoint::new(1.0, 1.0),
                ],
                ..ProjectToneCurve::default()
            },
        )
        .is_err());
    assert!(flows
        .set_tone_curve(
            project_id,
            ProjectToneCurve {
                blue: vec![
                    CurveControlPoint::new(0.0, -0.1),
                    CurveControlPoint::new(1.0, 1.0),
                ],
                ..ProjectToneCurve::default()
            },
        )
        .is_err());
    assert!(flows
        .set_tone_curve(
            project_id,
            ProjectToneCurve {
                green: vec![CurveControlPoint::new(0.5, 0.5)],
                ..ProjectToneCurve::default()
            },
        )
        .is_err());

    // Invalid color wheels: out of [-1.0, 1.0] or non-finite
    assert!(flows
        .set_color_wheels(
            project_id,
            ColorWheelsSpec {
                gain: ColorWheelOffset {
                    r: 1.25,
                    g: 0.0,
                    b: 0.0,
                    luma: 0.0,
                },
                ..ColorWheelsSpec::default()
            },
        )
        .is_err());
    assert!(flows
        .set_color_wheels(
            project_id,
            ColorWheelsSpec {
                lift: ColorWheelOffset {
                    r: 0.0,
                    g: f64::NAN,
                    b: 0.0,
                    luma: 0.0,
                },
                ..ColorWheelsSpec::default()
            },
        )
        .is_err());

    // Invalid selections: zero size, out-of-canvas bounds, negative feather
    assert!(flows
        .set_selection(
            project_id,
            CanvasSelection {
                shape: SelectionShape::Rectangle,
                x: 10.0,
                y: 10.0,
                width: 0.0,
                height: 200.0,
                feather_px: 0.0,
                inverted: false,
            },
        )
        .is_err());
    assert!(flows
        .set_selection(
            project_id,
            CanvasSelection {
                shape: SelectionShape::Ellipse,
                x: 1000.0,
                y: 100.0,
                width: 400.0,
                height: 300.0,
                feather_px: 8.0,
                inverted: false,
            },
        )
        .is_err());
    assert!(flows
        .set_selection(
            project_id,
            CanvasSelection {
                shape: SelectionShape::Rectangle,
                x: 10.0,
                y: 10.0,
                width: 100.0,
                height: 100.0,
                feather_px: -2.0,
                inverted: false,
            },
        )
        .is_err());

    // Invalid brush strokes: empty id, invalid hex, non-positive radius, empty points, duplicate id
    assert!(flows
        .append_layer_brush_stroke(
            project_id,
            "layer_legacy_01",
            LayerBrushStroke {
                id: "   ".to_string(),
                mode: BrushStrokeMode::Paint,
                color_hex: "#ffffff".to_string(),
                radius_px: 12.0,
                hardness: 0.5,
                opacity: 1.0,
                points: vec![(10.0, 10.0)],
                selection: None,
            },
        )
        .is_err());
    assert!(flows
        .append_layer_brush_stroke(
            project_id,
            "layer_legacy_01",
            LayerBrushStroke {
                id: "stroke_bad_color".to_string(),
                mode: BrushStrokeMode::Paint,
                color_hex: "not-hex".to_string(),
                radius_px: 12.0,
                hardness: 0.5,
                opacity: 1.0,
                points: vec![(10.0, 10.0)],
                selection: None,
            },
        )
        .is_err());
    assert!(flows
        .append_layer_brush_stroke(
            project_id,
            "layer_legacy_01",
            LayerBrushStroke {
                id: "stroke_bad_radius".to_string(),
                mode: BrushStrokeMode::MaskHide,
                color_hex: "#000000".to_string(),
                radius_px: 0.0,
                hardness: 0.5,
                opacity: 1.0,
                points: vec![(10.0, 10.0)],
                selection: None,
            },
        )
        .is_err());
    assert!(flows
        .append_layer_brush_stroke(
            project_id,
            "layer_legacy_01",
            LayerBrushStroke {
                id: "stroke_empty_pts".to_string(),
                mode: BrushStrokeMode::MaskReveal,
                color_hex: "#ffffff".to_string(),
                radius_px: 10.0,
                hardness: 0.5,
                opacity: 1.0,
                points: Vec::new(),
                selection: None,
            },
        )
        .is_err());

    let unchanged = flows.get_project(project_id).expect("project loads");
    assert_eq!(unchanged.document.revision, initial_rev);
    assert!(unchanged.document.tone_curve.is_identity());
    assert!(unchanged.document.color_wheels.is_neutral());
    assert!(unchanged.document.selection.is_none());
    assert!(unchanged.document.layers[0].brush_strokes.is_empty());

    // Duplicate brush stroke ID on the same layer must also be rejected
    let first_stroke = LayerBrushStroke {
        id: "stroke_dup_id".to_string(),
        mode: BrushStrokeMode::Paint,
        color_hex: "#38bdf8".to_string(),
        radius_px: 8.0,
        hardness: 0.7,
        opacity: 0.9,
        points: vec![(50.0, 50.0), (80.0, 75.0)],
        selection: None,
    };
    flows
        .append_layer_brush_stroke(project_id, "layer_legacy_01", first_stroke.clone())
        .expect("first stroke should succeed");
    assert!(
        flows
            .append_layer_brush_stroke(project_id, "layer_legacy_01", first_stroke)
            .is_err(),
        "duplicate brush stroke id on the same layer must be rejected"
    );
}
