use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::{
    CanvasSpec, LayerEffectEntry, LayerEffectKind, LayerKind, LayerTransform, ProjectError,
    ShapeKind, ShapeLayerSpec, TextAlign, TextLayerSpec,
};

static SCENARIO_DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempScenarioDir {
    root: PathBuf,
}

impl TempScenarioDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_photoshop_layers_{label}_{}_{seq}",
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
fn photoshop_layers_full_editing_lock_undo_and_sht_persistence_scenario() {
    let ws = TempScenarioDir::new("full_workflow");
    let app = ShitateyaApp::new();

    let created = app
        .create_project(
            "Poster Design".to_string(),
            CanvasSpec {
                width: 1920,
                height: 1080,
                fps: 30,
                background_hex: "#14161a".to_string(),
            },
            "gui",
        )
        .expect("project should be created");
    let project_id = created.document.id.clone();
    let flows = app.project_flows();

    // 1. Add a Text Layer and a Shape Layer (RoundedRect)
    let headline_spec = TextLayerSpec {
        text: "AUTUMN EDITION 2026".to_string(),
        font_family: "Noto Sans JP".to_string(),
        font_size: 72.0,
        color_hex: "#f8fafc".to_string(),
        align: TextAlign::Center,
        line_height: 1.25,
        outline_color_hex: Some("#0f172a".to_string()),
        outline_width: 3.5,
    };
    let after_text = flows
        .add_text_layer(&project_id, "Headline".to_string(), headline_spec.clone())
        .expect("text layer should be added");
    assert_eq!(after_text.document.layers.len(), 1);
    let text_layer = &after_text.document.layers[0];
    let text_layer_id = text_layer.id.clone();
    assert_eq!(text_layer.kind, LayerKind::Text);
    assert_eq!(text_layer.text_spec.as_ref(), Some(&headline_spec));
    assert!(text_layer.shape_spec.is_none());
    assert!(text_layer.transform.is_identity());
    assert!(text_layer.effects.is_empty());

    let badge_shape_spec = ShapeLayerSpec {
        kind: ShapeKind::RoundedRect,
        fill_hex: Some("#e11d48".to_string()),
        stroke_hex: Some("#ffffff".to_string()),
        stroke_width: 4.0,
        corner_radius: 24.0,
        width_px: None,
        height_px: None,
    };
    let after_shape = flows
        .add_shape_layer(
            &project_id,
            "Accent Badge".to_string(),
            badge_shape_spec.clone(),
        )
        .expect("shape layer should be added");
    assert_eq!(after_shape.document.layers.len(), 2);
    let shape_layer = &after_shape.document.layers[1];
    let shape_layer_id = shape_layer.id.clone();
    assert_eq!(shape_layer.kind, LayerKind::SolidFill);
    assert_eq!(shape_layer.shape_spec.as_ref(), Some(&badge_shape_spec));
    assert!(shape_layer.text_spec.is_none());

    // Also add an accent divider line shape to verify stroke-only Line shape support
    let divider_spec = ShapeLayerSpec {
        kind: ShapeKind::Line,
        fill_hex: None,
        stroke_hex: Some("#94a3b8".to_string()),
        stroke_width: 2.0,
        corner_radius: 0.0,
        width_px: None,
        height_px: None,
    };
    let after_divider = flows
        .add_shape_layer(
            &project_id,
            "Divider Line".to_string(),
            divider_spec.clone(),
        )
        .expect("line shape layer should be added");
    assert_eq!(after_divider.document.layers.len(), 3);

    // 2. Apply non-destructive Free Transform and DropShadow effect to the Text Layer
    let headline_transform = LayerTransform {
        offset_x: 120.5,
        offset_y: -48.0,
        scale_x: 1.35,
        scale_y: 1.2,
        rotation_deg: -6.5,
        flip_x: true,
        flip_y: false,
    };
    let after_transform = flows
        .set_layer_transform(&project_id, &text_layer_id, headline_transform.clone())
        .expect("free transform should succeed");
    assert_eq!(
        after_transform.document.layers[0].transform,
        headline_transform
    );
    assert!(!after_transform.document.layers[0].transform.is_identity());

    let drop_shadow = LayerEffectEntry {
        id: "fx_shadow".to_string(),
        enabled: true,
        effect: LayerEffectKind::DropShadow {
            offset_x: 8.0,
            offset_y: 12.0,
            blur_radius: 18.0,
            color_hex: "#000000cc".to_string(),
            opacity: 0.65,
        },
    };
    let after_shadow = flows
        .add_layer_effect(&project_id, &text_layer_id, drop_shadow.clone())
        .expect("drop shadow effect should be added");
    assert_eq!(
        after_shadow.document.layers[0].effects,
        vec![drop_shadow.clone()]
    );

    // Add Blur, Stroke, and RoundedMask effects to the badge shape layer, then remove Blur
    let blur_fx = LayerEffectEntry {
        id: "fx_blur".to_string(),
        enabled: true,
        effect: LayerEffectKind::Blur { radius: 6.0 },
    };
    let stroke_fx = LayerEffectEntry {
        id: "fx_stroke".to_string(),
        enabled: true,
        effect: LayerEffectKind::Stroke {
            width: 3.0,
            color_hex: "#facc15".to_string(),
            opacity: 0.9,
        },
    };
    let mask_fx = LayerEffectEntry {
        id: "fx_mask".to_string(),
        enabled: true,
        effect: LayerEffectKind::RoundedMask {
            corner_radius: 16.0,
        },
    };
    flows
        .add_layer_effect(&project_id, &shape_layer_id, blur_fx)
        .expect("blur effect should be added");
    flows
        .add_layer_effect(&project_id, &shape_layer_id, stroke_fx.clone())
        .expect("stroke effect should be added");
    flows
        .add_layer_effect(&project_id, &shape_layer_id, mask_fx.clone())
        .expect("rounded mask effect should be added");
    let after_remove_blur = flows
        .remove_layer_effect(&project_id, &shape_layer_id, "fx_blur")
        .expect("blur effect should be removed");
    let shape_after_fx = after_remove_blur
        .document
        .layers
        .iter()
        .find(|l| l.id == shape_layer_id)
        .expect("shape layer exists");
    assert_eq!(
        shape_after_fx.effects,
        vec![stroke_fx.clone(), mask_fx.clone()]
    );

    // 3. Duplicate the Text Layer -> inserted right above source with full transform & effects copied
    let after_dup = flows
        .duplicate_layer(&project_id, &text_layer_id)
        .expect("layer duplication should succeed");
    assert_eq!(after_dup.document.layers.len(), 4);
    assert_eq!(after_dup.document.layers[0].id, text_layer_id);
    let duplicated_layer = &after_dup.document.layers[1];
    let duplicated_layer_id = duplicated_layer.id.clone();
    assert_ne!(duplicated_layer_id, text_layer_id);
    assert_eq!(duplicated_layer.name, "Headline Copy");
    assert_eq!(duplicated_layer.kind, LayerKind::Text);
    assert_eq!(duplicated_layer.text_spec.as_ref(), Some(&headline_spec));
    assert_eq!(duplicated_layer.transform, headline_transform);
    assert_eq!(duplicated_layer.effects, vec![drop_shadow.clone()]);
    assert!(!duplicated_layer.locked);

    // Rename the duplicated layer
    let after_rename = flows
        .rename_layer(
            &project_id,
            &duplicated_layer_id,
            "Headline Shadow Echo".to_string(),
        )
        .expect("rename should succeed");
    assert_eq!(after_rename.document.layers[1].name, "Headline Shadow Echo");

    // 4. Lock the original Text Layer -> deletion & destructive edits must be rejected
    let locked_snap = flows
        .set_layer_locked(&project_id, &text_layer_id, true)
        .expect("locking layer should succeed");
    assert!(locked_snap.document.layers[0].locked);
    let locked_revision = locked_snap.document.revision;

    let remove_locked_err = flows.remove_layer(&project_id, &text_layer_id);
    assert!(
        matches!(remove_locked_err, Err(ProjectError::InvalidSpec(ref msg)) if msg.contains("locked")),
        "removing a locked layer must fail with lock protection error"
    );
    assert!(
        matches!(
            flows.rename_layer(&project_id, &text_layer_id, "Blocked".to_string()),
            Err(ProjectError::InvalidSpec(_))
        ),
        "renaming a locked layer must be rejected"
    );
    assert!(
        matches!(
            flows.set_layer_transform(&project_id, &text_layer_id, LayerTransform::default()),
            Err(ProjectError::InvalidSpec(_))
        ),
        "transforming a locked layer must be rejected"
    );
    assert!(
        matches!(
            flows.remove_layer_effect(&project_id, &text_layer_id, "fx_shadow"),
            Err(ProjectError::InvalidSpec(_))
        ),
        "removing an effect on a locked layer must be rejected"
    );
    let after_rejected_ops = flows.get_project(&project_id).expect("project loads");
    assert_eq!(
        after_rejected_ops.document.revision, locked_revision,
        "rejected locked-layer operations must not mutate revision or history"
    );
    assert_eq!(after_rejected_ops.document.layers.len(), 4);

    // 5. Unlock the original Text Layer -> Remove it -> Undo restores it completely
    let unlocked_snap = flows
        .set_layer_locked(&project_id, &text_layer_id, false)
        .expect("unlocking layer should succeed");
    assert!(!unlocked_snap.document.layers[0].locked);

    let after_remove = flows
        .remove_layer(&project_id, &text_layer_id)
        .expect("removing unlocked layer should succeed");
    assert_eq!(after_remove.document.layers.len(), 3);
    assert!(
        after_remove
            .document
            .layers
            .iter()
            .all(|layer| layer.id != text_layer_id),
        "removed layer should no longer be present"
    );

    let after_undo = flows
        .undo(&project_id)
        .expect("undo should restore removed layer");
    assert!(after_undo.can_redo);
    assert_eq!(after_undo.document.layers.len(), 4);
    let restored_text = &after_undo.document.layers[0];
    assert_eq!(restored_text.id, text_layer_id);
    assert_eq!(restored_text.name, "Headline");
    assert_eq!(restored_text.text_spec.as_ref(), Some(&headline_spec));
    assert_eq!(restored_text.transform, headline_transform);
    assert_eq!(restored_text.effects, vec![drop_shadow.clone()]);
    assert!(!restored_text.locked);

    // Verify redo removes it again and second undo brings it right back
    let after_redo = flows
        .redo(&project_id)
        .expect("redo should re-apply removal");
    assert_eq!(after_redo.document.layers.len(), 3);
    let restored_again = flows.undo(&project_id).expect("second undo restores layer");
    assert_eq!(restored_again.document.layers.len(), 4);
    assert_eq!(restored_again.document.layers[0], *restored_text);

    // 6. Save .sht bundle and reload in a fresh ShitateyaApp -> all properties must match identically
    let sht_path = ws.path("poster-design.sht");
    let saved = app
        .save_project_to_path(&project_id, sht_path.to_str().expect("utf8 path"))
        .expect(".sht project should save cleanly");

    let fresh_app = ShitateyaApp::new();
    let reopened = fresh_app
        .open_project_from_path(sht_path.to_str().expect("utf8 path"), "gui")
        .expect(".sht project should reopen cleanly");

    assert_eq!(reopened.document, saved.document);
    assert_eq!(reopened.document.layers.len(), 4);

    let reloaded_headline = &reopened.document.layers[0];
    assert_eq!(reloaded_headline.id, text_layer_id);
    assert_eq!(reloaded_headline.text_spec.as_ref(), Some(&headline_spec));
    assert_eq!(reloaded_headline.transform, headline_transform);
    assert_eq!(reloaded_headline.effects, vec![drop_shadow]);

    let reloaded_copy = &reopened.document.layers[1];
    assert_eq!(reloaded_copy.id, duplicated_layer_id);
    assert_eq!(reloaded_copy.name, "Headline Shadow Echo");
    assert_eq!(reloaded_copy.transform, headline_transform);

    let reloaded_badge = &reopened.document.layers[2];
    assert_eq!(reloaded_badge.id, shape_layer_id);
    assert_eq!(reloaded_badge.shape_spec.as_ref(), Some(&badge_shape_spec));
    assert_eq!(reloaded_badge.effects, vec![stroke_fx, mask_fx]);

    let reloaded_divider = &reopened.document.layers[3];
    assert_eq!(reloaded_divider.shape_spec.as_ref(), Some(&divider_spec));
}

#[test]
fn legacy_sht_without_photoshop_layer_fields_loads_with_defaults_and_rejects_invalid_specs() {
    let ws = TempScenarioDir::new("legacy_compat");
    let legacy_sht_path = ws.path("legacy-v1.sht");

    // Legacy .sht file saved before transform / effects / text_spec / shape_spec existed
    let legacy_json = r##"{
  "format": "shitateya-project",
  "format_version": 2,
  "id": "proj_legacy_0001",
  "name": "Legacy Project",
  "revision": 3,
  "created_at": "2026-01-01T00:00:00Z",
  "updated_at": "2026-01-01T00:05:00Z",
  "canvas": {
    "width": 1280,
    "height": 720,
    "fps": 30,
    "background_hex": "#202226"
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
      "id": "layer_0001",
      "name": "Legacy Background",
      "kind": "solid_fill",
      "visible": true,
      "opacity": 1.0,
      "blend_mode": "normal",
      "source_path": null,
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
        .expect("legacy .sht without new layer fields must deserialize cleanly");

    assert_eq!(reopened.document.layers.len(), 1);
    let legacy_layer = &reopened.document.layers[0];
    assert_eq!(legacy_layer.transform, LayerTransform::default());
    assert!(legacy_layer.transform.is_identity());
    assert!(legacy_layer.effects.is_empty());
    assert!(legacy_layer.text_spec.is_none());
    assert!(legacy_layer.shape_spec.is_none());

    // Invalid specs must be rejected without mutating the document
    let flows = app.project_flows();
    let project_id = &reopened.document.id;
    let initial_rev = reopened.document.revision;

    assert!(flows
        .add_text_layer(
            project_id,
            "Empty Text".to_string(),
            TextLayerSpec {
                text: "   ".to_string(),
                ..TextLayerSpec::default()
            }
        )
        .is_err());
    assert!(flows
        .add_shape_layer(
            project_id,
            "Invisible Shape".to_string(),
            ShapeLayerSpec {
                kind: ShapeKind::Ellipse,
                fill_hex: None,
                stroke_hex: None,
                stroke_width: 0.0,
                corner_radius: 0.0,
                width_px: None,
                height_px: None,
            }
        )
        .is_err());
    assert!(flows
        .set_layer_transform(
            project_id,
            "layer_0001",
            LayerTransform {
                scale_x: 0.0,
                ..LayerTransform::default()
            }
        )
        .is_err());
    assert!(flows
        .add_layer_effect(
            project_id,
            "layer_0001",
            LayerEffectEntry {
                id: "fx_bad".to_string(),
                enabled: true,
                effect: LayerEffectKind::DropShadow {
                    offset_x: 4.0,
                    offset_y: 4.0,
                    blur_radius: 8.0,
                    color_hex: "not-a-hex".to_string(),
                    opacity: 0.5,
                },
            }
        )
        .is_err());

    let unchanged = flows.get_project(project_id).expect("project loads");
    assert_eq!(unchanged.document.revision, initial_rev);
    assert_eq!(unchanged.document.layers.len(), 1);
}
