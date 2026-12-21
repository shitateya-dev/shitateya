use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::{CoreError, ShitateyaApp};
use shitateya_core::features::project::domain::{
    CanvasSpec, LayerEffectEntry, LayerEffectKind, LayerKind, LayerTransform, ProjectError,
    ShapeKind, ShapeLayerSpec, TextAlign, TextLayerSpec,
};
use shitateya_core::features::render::domain::{
    compute_rgb_histogram_from_rgba8, ImageExportFormat, RgbHistogram,
};

static SCENARIO_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempWorkspace {
    root: PathBuf,
}

impl TempWorkspace {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_photo_pro_wiring_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp workspace created");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn save_png(path: &Path, img: &RgbaImage) {
    img.save_with_format(path, ImageFormat::Png)
        .expect("fixture PNG saved");
}

fn decode_png(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .expect("PNG bytes should decode")
        .to_rgba8()
}

fn assert_histogram_invariant(hist: &RgbHistogram, expected_pixels: u64) {
    assert_eq!(hist.pixel_count, expected_pixels);
    assert_eq!(
        hist.r.iter().map(|&n| u64::from(n)).sum::<u64>(),
        expected_pixels
    );
    assert_eq!(
        hist.g.iter().map(|&n| u64::from(n)).sum::<u64>(),
        expected_pixels
    );
    assert_eq!(
        hist.b.iter().map(|&n| u64::from(n)).sum::<u64>(),
        expected_pixels
    );
    assert_eq!(
        hist.luma.iter().map(|&n| u64::from(n)).sum::<u64>(),
        expected_pixels
    );
    assert!(
        (0.0..=1.0).contains(&hist.mean_luminance),
        "mean_luminance should stay in [0.0, 1.0]"
    );
}

#[test]
fn photo_pro_wiring_composite_histogram_duplicate_lock_and_undo_scenario() {
    let ws = TempWorkspace::new("full_pipeline");
    let app = ShitateyaApp::new();

    // Verify all Photo Pro MCP tool definitions are registered on the core bridge
    let mcp_tool_names: Vec<String> = app
        .list_mcp_tools()
        .into_iter()
        .map(|tool| tool.name)
        .collect();
    for required_tool in [
        "add_text_layer",
        "add_shape_layer",
        "duplicate_layer",
        "remove_layer",
        "rename_layer",
        "set_layer_locked",
        "set_layer_transform",
        "add_layer_effect",
        "remove_layer_effect",
        "get_photo_histogram",
    ] {
        assert!(
            mcp_tool_names.iter().any(|name| name == required_tool),
            "MCP tool '{required_tool}' should be advertised"
        );
    }

    // 1. Create a 160x120 project and add a real bright sunlit photo as base layer
    let created = app
        .create_project(
            "Pro Photo Composite".to_string(),
            CanvasSpec {
                width: 160,
                height: 120,
                fps: 30,
                background_hex: "#14161a".to_string(),
            },
            "gui",
        )
        .expect("project should be created");
    let project_id = created.document.id.clone();

    let mut photo = RgbaImage::new(160, 120);
    for y in 0..120 {
        for x in 0..160 {
            let r = (200 + (x % 40)) as u8;
            let g = (190 + (y % 40)) as u8;
            let b = 170u8;
            photo.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    let photo_path = ws.path("sunlit_base.png");
    save_png(&photo_path, &photo);

    app.add_layer(
        &project_id,
        "Base Photo".to_string(),
        LayerKind::Image,
        Some(photo_path.to_string_lossy().into_owned()),
        "gui",
    )
    .expect("base photo layer added");

    let baseline_hist = app
        .get_photo_histogram(&project_id)
        .expect("baseline histogram computes");
    assert_histogram_invariant(&baseline_hist, 160 * 120);
    assert!(
        baseline_hist.mean_luminance > 0.70,
        "bright base photo should have high mean luminance (got {})",
        baseline_hist.mean_luminance
    );

    // 2. Add a Text layer and a Shape layer through ShitateyaApp
    let after_text = app
        .add_text_layer(
            &project_id,
            "Campaign Title".to_string(),
            TextLayerSpec {
                text: "SHITATEYA PRO".to_string(),
                font_family: "Noto Sans JP".to_string(),
                font_size: 56.0,
                color_hex: "#f8fafc".to_string(),
                align: TextAlign::Center,
                line_height: 1.2,
                outline_color_hex: Some("#0f172a".to_string()),
                outline_width: 2.0,
            },
            "agent:mcp",
        )
        .expect("text layer added via app");
    assert_eq!(after_text.document.layers.len(), 2);
    let text_layer_id = after_text.document.layers[1].id.clone();
    assert_eq!(after_text.document.layers[1].kind, LayerKind::Text);
    assert!(after_text.document.layers[1].text_spec.is_some());

    let after_shape = app
        .add_shape_layer(
            &project_id,
            "Hero Badge".to_string(),
            ShapeLayerSpec {
                kind: ShapeKind::RoundedRect,
                fill_hex: Some("#e11d48".to_string()),
                stroke_hex: Some("#ffffff".to_string()),
                stroke_width: 3.0,
                corner_radius: 16.0,
                width_px: None,
                height_px: None,
            },
            "gui",
        )
        .expect("shape layer added via app");
    assert_eq!(after_shape.document.layers.len(), 3);
    let shape_layer_id = after_shape.document.layers[2].id.clone();
    assert!(after_shape.document.layers[2].shape_spec.is_some());

    let pre_transform_preview = app
        .render_project_preview(&project_id)
        .expect("pre-transform preview renders");

    // 3. Apply Free Transform + DropShadow + Stroke + disabled Blur to the Shape layer
    let shape_transform = LayerTransform {
        offset_x: 16.0,
        offset_y: -8.0,
        scale_x: 0.65,
        scale_y: 0.65,
        rotation_deg: 12.0,
        flip_x: true,
        flip_y: false,
    };
    app.set_layer_transform(&project_id, &shape_layer_id, shape_transform.clone(), "gui")
        .expect("layer transform applied");

    let transformed_preview = app
        .render_project_preview(&project_id)
        .expect("transformed preview renders");
    assert_ne!(
        decode_png(&pre_transform_preview.bytes).into_raw(),
        decode_png(&transformed_preview.bytes).into_raw(),
        "free transform must measurably change the rendered composite"
    );

    // Disabled effect should not change rendered pixels
    app.add_layer_effect(
        &project_id,
        &shape_layer_id,
        LayerEffectEntry {
            id: "fx_disabled_blur".to_string(),
            enabled: false,
            effect: LayerEffectKind::Blur { radius: 8.0 },
        },
        "gui",
    )
    .expect("disabled blur effect added");
    let with_disabled_fx_preview = app
        .render_project_preview(&project_id)
        .expect("preview with disabled effect renders");
    assert_eq!(
        decode_png(&transformed_preview.bytes).into_raw(),
        decode_png(&with_disabled_fx_preview.bytes).into_raw(),
        "disabled layer effects must be ignored by the compositor"
    );

    // Enable DropShadow + Stroke -> rendered pixels must measurably change
    app.add_layer_effect(
        &project_id,
        &shape_layer_id,
        LayerEffectEntry {
            id: "fx_shadow".to_string(),
            enabled: true,
            effect: LayerEffectKind::DropShadow {
                offset_x: 8.0,
                offset_y: 10.0,
                blur_radius: 6.0,
                color_hex: "#000000".to_string(),
                opacity: 0.85,
            },
        },
        "gui",
    )
    .expect("drop shadow effect added");

    app.add_layer_effect(
        &project_id,
        &shape_layer_id,
        LayerEffectEntry {
            id: "fx_stroke".to_string(),
            enabled: true,
            effect: LayerEffectKind::Stroke {
                width: 2.0,
                color_hex: "#ffffff".to_string(),
                opacity: 0.9,
            },
        },
        "gui",
    )
    .expect("stroke effect added");

    let styled_preview = app
        .render_project_preview(&project_id)
        .expect("styled preview renders");
    let styled_img = decode_png(&styled_preview.bytes);
    assert_ne!(
        decode_png(&transformed_preview.bytes).into_raw(),
        styled_img.clone().into_raw(),
        "DropShadow + Stroke must measurably alter the rendered composite"
    );

    // 4. Export composite image to disk and verify pixel parity + exact 256-bin histogram parity
    let export_path = ws.path("composite_pro.png");
    let exported = app
        .export_project_image(
            &project_id,
            export_path.to_str().expect("utf8 path"),
            ImageExportFormat::Png,
        )
        .expect("pro composite exports cleanly");
    assert_eq!((exported.width, exported.height), (160, 120));
    assert!(exported.byte_size > 0);

    let exported_img = image::open(&export_path)
        .expect("exported PNG opens")
        .to_rgba8();
    assert_eq!(
        exported_img.as_raw(),
        styled_img.as_raw(),
        "export_project_image and render_project_preview must produce identical pixels"
    );

    let composite_hist = app
        .get_photo_histogram(&project_id)
        .expect("composite histogram computes");
    assert_histogram_invariant(&composite_hist, 160 * 120);

    let expected_hist = compute_rgb_histogram_from_rgba8(exported_img.as_raw())
        .expect("RGBA8 histogram reference computes");
    assert_eq!(
        composite_hist.r, expected_hist.r,
        "256-bin R histogram must match exported pixels exactly"
    );
    assert_eq!(
        composite_hist.g, expected_hist.g,
        "256-bin G histogram must match exported pixels exactly"
    );
    assert_eq!(
        composite_hist.b, expected_hist.b,
        "256-bin B histogram must match exported pixels exactly"
    );
    assert_eq!(
        composite_hist.luma, expected_hist.luma,
        "256-bin luminance histogram must match exported pixels exactly"
    );
    assert!(
        composite_hist.mean_luminance < baseline_hist.mean_luminance,
        "darker shape cards + drop shadow should reduce mean luminance below sunlit base photo"
    );

    // 5. Duplicate layer -> rename copy -> remove an effect on the copy
    let duplicated = app
        .duplicate_layer(&project_id, &shape_layer_id, "gui")
        .expect("shape layer duplicates");
    assert_eq!(duplicated.document.layers.len(), 4);
    let copy_layer = &duplicated.document.layers[3];
    let copy_layer_id = copy_layer.id.clone();
    assert_eq!(copy_layer.name, "Hero Badge Copy");
    assert_eq!(copy_layer.transform, shape_transform);
    assert_eq!(copy_layer.effects.len(), 3);
    assert!(!copy_layer.locked);

    let renamed = app
        .rename_layer(
            &project_id,
            &copy_layer_id,
            "Secondary Badge".to_string(),
            "gui",
        )
        .expect("duplicated layer renames");
    assert_eq!(renamed.document.layers[3].name, "Secondary Badge");

    let effect_removed = app
        .remove_layer_effect(&project_id, &copy_layer_id, "fx_disabled_blur", "gui")
        .expect("effect removed from duplicated layer");
    assert_eq!(effect_removed.document.layers[3].effects.len(), 2);

    // 6. Lock original shape layer and confirm lock protection blocks mutations & deletion
    let locked = app
        .set_layer_locked(&project_id, &shape_layer_id, true, "gui")
        .expect("original shape layer locked");
    assert!(locked.document.layers[2].locked);

    assert!(matches!(
        app.rename_layer(
            &project_id,
            &shape_layer_id,
            "Should Fail".to_string(),
            "gui"
        ),
        Err(CoreError::Project(ProjectError::InvalidSpec(_)))
    ));
    assert!(matches!(
        app.set_layer_transform(
            &project_id,
            &shape_layer_id,
            LayerTransform::default(),
            "gui"
        ),
        Err(CoreError::Project(ProjectError::InvalidSpec(_)))
    ));
    assert!(matches!(
        app.add_layer_effect(
            &project_id,
            &shape_layer_id,
            LayerEffectEntry {
                id: "fx_blocked".to_string(),
                enabled: true,
                effect: LayerEffectKind::RoundedMask {
                    corner_radius: 12.0,
                },
            },
            "gui",
        ),
        Err(CoreError::Project(ProjectError::InvalidSpec(_)))
    ));
    assert!(matches!(
        app.remove_layer_effect(&project_id, &shape_layer_id, "fx_shadow", "gui"),
        Err(CoreError::Project(ProjectError::InvalidSpec(_)))
    ));
    assert!(matches!(
        app.remove_layer(&project_id, &shape_layer_id, "gui"),
        Err(CoreError::Project(ProjectError::InvalidSpec(_)))
    ));

    // 7. Remove unlocked duplicate layer and verify Undo restores it and prior state
    let pre_remove_preview = app
        .render_project_preview(&project_id)
        .expect("pre-remove preview renders");
    let after_remove = app
        .remove_layer(&project_id, &copy_layer_id, "gui")
        .expect("unlocked duplicate layer removes");
    assert_eq!(after_remove.document.layers.len(), 3);
    assert!(after_remove
        .document
        .layers
        .iter()
        .all(|layer| layer.id != copy_layer_id));

    let after_undo_remove = app
        .undo(&project_id, "gui")
        .expect("undo restores removed duplicate layer");
    assert_eq!(after_undo_remove.document.layers.len(), 4);
    assert_eq!(after_undo_remove.document.layers[3].id, copy_layer_id);
    assert_eq!(after_undo_remove.document.layers[3].name, "Secondary Badge");

    let restored_preview = app
        .render_project_preview(&project_id)
        .expect("post-undo preview renders");
    assert_eq!(
        decode_png(&restored_preview.bytes).into_raw(),
        decode_png(&pre_remove_preview.bytes).into_raw(),
        "Undo must restore exact rendered pixels after layer removal"
    );

    // 8. Save as .sht and reopen in a fresh ShitateyaApp -> pixel-identical output & preserved specs
    let sht_path = ws.path("pro_wiring.sht");
    app.save_project_to_path(&project_id, sht_path.to_str().expect("utf8 path"))
        .expect(".sht bundle saves");
    let reopened_app = ShitateyaApp::new();
    let reopened = reopened_app
        .open_project_from_path(sht_path.to_str().expect("utf8 path"), "gui")
        .expect(".sht bundle reopens");
    assert_eq!(reopened.document.layers.len(), 4);
    assert_eq!(reopened.document.layers[1].id, text_layer_id);
    assert!(reopened.document.layers[2].locked);
    assert_eq!(reopened.document.layers[2].transform, shape_transform);
    let reopened_preview = reopened_app
        .render_project_preview(&reopened.document.id)
        .expect("reopened preview renders");
    assert_eq!(
        decode_png(&reopened_preview.bytes).into_raw(),
        decode_png(&restored_preview.bytes).into_raw(),
        "reopened .sht must composite pixel-identically"
    );
}
