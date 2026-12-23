use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::render::domain::{
    build_channel_lut, build_selection_mask, compute_rgb_histogram_from_rgba8, BrushPoint,
    BrushStrokeSpec, BrushTarget, CurvePoint, ImageExportFormat, LayerEffectSpec,
    LayerTransformSpec, ProLayerSpec, ProRenderRequest, RenderAdjustment, RenderError,
    RetouchLayerSpec, RetouchRenderRequest, RgbHistogram, SelectionShape, SelectionSpec,
    ToneCurveSpec,
};

static SCENARIO_DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_curves_brush_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp dir created");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn save_png(path: &Path, img: &RgbaImage) {
    img.save_with_format(path, ImageFormat::Png)
        .expect("fixture PNG should save");
}

fn decode_png(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .expect("output should decode as PNG")
        .to_rgba8()
}

fn assert_histogram_totals(hist: &RgbHistogram, expected_pixels: u64) {
    assert_eq!(hist.pixel_count, expected_pixels);
    assert_eq!(
        hist.r.iter().map(|&v| u64::from(v)).sum::<u64>(),
        expected_pixels
    );
    assert_eq!(
        hist.g.iter().map(|&v| u64::from(v)).sum::<u64>(),
        expected_pixels
    );
    assert_eq!(
        hist.b.iter().map(|&v| u64::from(v)).sum::<u64>(),
        expected_pixels
    );
    assert_eq!(
        hist.luma.iter().map(|&v| u64::from(v)).sum::<u64>(),
        expected_pixels
    );
}

fn base_pro_layer(id: &str, source_path: Option<String>) -> ProLayerSpec {
    ProLayerSpec {
        id: id.to_string(),
        visible: true,
        opacity: 1.0,
        blend_mode_key: "normal".to_string(),
        source_path,
        adjustment: RenderAdjustment::default(),
        color_preset: None,
        transform: LayerTransformSpec::default(),
        effects: Vec::new(),
    }
}

fn base_retouch_layer(id: &str, source_path: Option<String>) -> RetouchLayerSpec {
    RetouchLayerSpec::from(base_pro_layer(id, source_path))
}

#[test]
fn scenario_s_curve_and_per_channel_tone_curves_transform_real_png_and_histogram() {
    let ws = TempDir::new("tone_curves");
    let app = ShitateyaApp::new();
    let flows = app.render_flows();

    // 1. Verify Fritsch-Carlson monotone cubic spline LUT guarantees monotonicity with no overshoot
    let s_curve = ToneCurveSpec {
        rgb: vec![
            CurvePoint::new(0.0, 0.0),
            CurvePoint::new(0.25, 0.12),
            CurvePoint::new(0.5, 0.5),
            CurvePoint::new(0.75, 0.88),
            CurvePoint::new(1.0, 1.0),
        ],
        ..ToneCurveSpec::default()
    };
    let lut = build_channel_lut(&s_curve.rgb).expect("S-curve LUT builds");
    for pair in lut.windows(2) {
        assert!(
            pair[1] >= pair[0] - 1e-6,
            "Fritsch-Carlson monotone spline must not overshoot or invert: {} -> {}",
            pair[0],
            pair[1]
        );
    }
    assert!((lut[0] - 0.0).abs() < 1e-4);
    assert!((lut[64] - 0.12).abs() < 0.02);
    assert!((lut[128] - 0.5).abs() < 0.02);
    assert!((lut[191] - 0.88).abs() < 0.02);
    assert!((lut[255] - 1.0).abs() < 1e-4);

    // 2. Render a full 0..=255 horizontal grayscale ramp as real PNG with and without S-curve
    let mut ramp = RgbaImage::new(256, 32);
    for y in 0..32 {
        for x in 0..256 {
            let v = x as u8;
            ramp.put_pixel(x, y, Rgba([v, v, v, 255]));
        }
    }
    let ramp_path = ws.path("grayscale_ramp.png");
    save_png(&ramp_path, &ramp);
    let ramp_path_str = ramp_path.to_string_lossy().into_owned();

    let baseline_req = RetouchRenderRequest {
        project_id: "proj_curves".to_string(),
        revision: 1,
        width: 256,
        height: 32,
        background_hex: "#000000".to_string(),
        layers: vec![base_retouch_layer("ramp", Some(ramp_path_str.clone()))],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: None,
    };

    let mut s_curve_req = baseline_req.clone();
    s_curve_req.revision = 2;
    s_curve_req.tone_curve = Some(s_curve.clone());

    let base_out = flows
        .render_retouch_preview(&baseline_req)
        .expect("baseline ramp renders");
    let curved_png_path = ws.path("ramp_s_curve.png");
    let curved_export = flows
        .export_retouch_image(
            &s_curve_req,
            curved_png_path.to_str().expect("utf8 path"),
            ImageExportFormat::Png,
        )
        .expect("S-curve ramp exports as PNG");

    assert_eq!(
        (curved_export.export.width, curved_export.export.height),
        (256, 32)
    );
    assert_histogram_totals(&base_out.histogram, 256 * 32);
    assert_histogram_totals(&curved_export.histogram, 256 * 32);

    let base_img = decode_png(&base_out.preview.bytes);
    let curved_img = image::open(&curved_png_path)
        .expect("exported S-curve PNG decodes")
        .to_rgba8();

    // Shadows (~64) darken, midtones (~128) remain anchored, highlights (~192) lift
    let base_shadow = base_img.get_pixel(64, 16).0[0];
    let curved_shadow = curved_img.get_pixel(64, 16).0[0];
    assert!(
        curved_shadow + 20 < base_shadow,
        "S-curve must deepen shadows: base={base_shadow}, curved={curved_shadow}"
    );

    let base_mid = base_img.get_pixel(128, 16).0[0];
    let curved_mid = curved_img.get_pixel(128, 16).0[0];
    assert!(
        curved_mid.abs_diff(base_mid) <= 2,
        "S-curve must preserve midpoint: base={base_mid}, curved={curved_mid}"
    );

    let base_highlight = base_img.get_pixel(192, 16).0[0];
    let curved_highlight = curved_img.get_pixel(192, 16).0[0];
    assert!(
        curved_highlight > base_highlight + 20,
        "S-curve must lift highlights: base={base_highlight}, curved={curved_highlight}"
    );

    // 256-bin histogram reflects increased contrast (more pixels pushed into shadow & highlight extremes)
    let base_deep_shadows: u32 = base_out.histogram.luma[0..48].iter().sum();
    let curved_deep_shadows: u32 = curved_export.histogram.luma[0..48].iter().sum();
    let base_bright_highlights: u32 = base_out.histogram.luma[208..256].iter().sum();
    let curved_bright_highlights: u32 = curved_export.histogram.luma[208..256].iter().sum();
    assert!(
        curved_deep_shadows > base_deep_shadows,
        "S-curve must increase deep-shadow histogram mass: base={base_deep_shadows}, curved={curved_deep_shadows}"
    );
    assert!(
        curved_bright_highlights > base_bright_highlights,
        "S-curve must increase bright-highlight histogram mass: base={base_bright_highlights}, curved={curved_bright_highlights}"
    );

    let recomputed = compute_rgb_histogram_from_rgba8(&curved_img.into_raw())
        .expect("recompute histogram from exported PNG");
    assert_eq!(recomputed, curved_export.histogram);

    // 3. Per-channel RGB split toning (lift Red midtones, suppress Blue midtones, leave Green untouched)
    let split_curve = ToneCurveSpec {
        rgb: Vec::new(),
        red: vec![
            CurvePoint::new(0.0, 0.0),
            CurvePoint::new(0.5, 0.72),
            CurvePoint::new(1.0, 1.0),
        ],
        green: Vec::new(),
        blue: vec![
            CurvePoint::new(0.0, 0.0),
            CurvePoint::new(0.5, 0.28),
            CurvePoint::new(1.0, 1.0),
        ],
    };
    let mut pro_layer_with_curve = base_pro_layer("ramp_pro", Some(ramp_path_str));
    pro_layer_with_curve
        .effects
        .push(LayerEffectSpec::ToneCurve(split_curve));
    let pro_split_out = flows
        .render_pro_preview(&ProRenderRequest {
            project_id: "proj_curves_split".to_string(),
            revision: 3,
            width: 256,
            height: 32,
            background_hex: "#000000".to_string(),
            layers: vec![pro_layer_with_curve],
            master_adjustment: RenderAdjustment::default(),
            master_preset: None,
            crop: None,
        })
        .expect("ProRenderRequest with LayerEffectSpec::ToneCurve renders");
    let split_img = decode_png(&pro_split_out.preview.bytes);
    let mid_px = split_img.get_pixel(128, 16).0;
    assert!(
        mid_px[0] > 170 && mid_px[1].abs_diff(128) <= 2 && mid_px[2] < 85,
        "Per-channel curve must lift R, keep G neutral, and drop B at mid-gray: {mid_px:?}"
    );
}

#[test]
fn scenario_soft_brush_paint_mask_hide_partial_transparency_and_mask_reveal_recovery() {
    let ws = TempDir::new("brush_mask");
    let app = ShitateyaApp::new();
    let flows = app.render_flows();

    // Bottom layer: cool blue; Top layer: warm orange
    let bottom_path = ws.path("bottom_blue.png");
    let top_path = ws.path("top_orange.png");
    save_png(
        &bottom_path,
        &RgbaImage::from_pixel(96, 64, Rgba([30, 90, 220, 255])),
    );
    save_png(
        &top_path,
        &RgbaImage::from_pixel(96, 64, Rgba([235, 115, 35, 255])),
    );
    let bottom_str = bottom_path.to_string_lossy().into_owned();
    let top_str = top_path.to_string_lossy().into_owned();

    // 1. Soft MaskHide stroke across middle creates smooth partial transparency revealing blue below
    let soft_hide_stroke = BrushStrokeSpec {
        target: BrushTarget::MaskHide,
        points: vec![BrushPoint::new(16.0, 32.0), BrushPoint::new(80.0, 32.0)],
        radius_px: 14.0,
        hardness: 0.0,
        opacity: 0.7,
        color_hex: "#000000".to_string(),
        spacing: 0.2,
        selection: None,
    };

    let top_masked = base_retouch_layer("top_orange", Some(top_str.clone()))
        .with_brush_strokes(vec![soft_hide_stroke.clone()]);

    let masked_png_path = ws.path("soft_mask_hide.png");
    flows
        .export_retouch_image(
            &RetouchRenderRequest {
                project_id: "proj_brush".to_string(),
                revision: 1,
                width: 96,
                height: 64,
                background_hex: "#000000".to_string(),
                layers: vec![
                    base_retouch_layer("bottom_blue", Some(bottom_str.clone())),
                    top_masked,
                ],
                master_adjustment: RenderAdjustment::default(),
                master_preset: None,
                tone_curve: None,
                selection: None,
                crop: None,
            },
            masked_png_path.to_str().expect("utf8"),
            ImageExportFormat::Png,
        )
        .expect("MaskHide soft brush composite exports as PNG");

    let masked_img = image::open(&masked_png_path)
        .expect("MaskHide PNG decodes")
        .to_rgba8();

    let center_px = masked_img.get_pixel(48, 32).0;
    let mid_rim_px = masked_img.get_pixel(48, 25).0;
    let far_outside_px = masked_img.get_pixel(48, 4).0;

    // Outside stroke stays pure top orange
    assert_eq!(far_outside_px, [235, 115, 35, 255]);
    // Stroke center is partially transparent (blue shines through strongly, yet warm orange still contributes)
    assert!(
        center_px[2] > 160 && center_px[0] > 100 && center_px[0] < 200,
        "Soft MaskHide at opacity 0.7 must blend bottom blue and top orange smoothly: {center_px:?}"
    );
    // Soft radial falloff: center reveals more blue than rim, rim reveals more blue than outside
    assert!(
        center_px[2] > mid_rim_px[2] && mid_rim_px[2] > far_outside_px[2],
        "Soft brush falloff must fade monotonically from center -> rim -> outside: center={center_px:?}, rim={mid_rim_px:?}, outside={far_outside_px:?}"
    );
    assert!(
        center_px[0] < mid_rim_px[0] && mid_rim_px[0] < far_outside_px[0],
        "Red channel must recover monotonically moving away from MaskHide stroke center"
    );

    // 2. Non-destructive MaskReveal stroke over the right half restores original warm orange pigment
    let reveal_stroke = BrushStrokeSpec {
        target: BrushTarget::MaskReveal,
        points: vec![BrushPoint::new(64.0, 20.0), BrushPoint::new(64.0, 44.0)],
        radius_px: 10.0,
        hardness: 0.5,
        opacity: 1.0,
        color_hex: "#ffffff".to_string(),
        spacing: 0.2,
        selection: None,
    };
    let top_recovered = base_retouch_layer("top_orange", Some(top_str.clone()))
        .with_brush_strokes(vec![soft_hide_stroke, reveal_stroke]);

    let recovered_out = flows
        .render_retouch_preview(&RetouchRenderRequest {
            project_id: "proj_brush".to_string(),
            revision: 2,
            width: 96,
            height: 64,
            background_hex: "#000000".to_string(),
            layers: vec![
                base_retouch_layer("bottom_blue", Some(bottom_str.clone())),
                top_recovered,
            ],
            master_adjustment: RenderAdjustment::default(),
            master_preset: None,
            tone_curve: None,
            selection: None,
            crop: None,
        })
        .expect("MaskHide + MaskReveal renders");
    let recovered_img = decode_png(&recovered_out.preview.bytes);
    // Still hidden on the left side (x=30, y=32)
    assert!(recovered_img.get_pixel(30, 32).0[2] > 160);
    // Restored back to original warm orange at the MaskReveal intersection (x=64, y=32)
    let restored_px = recovered_img.get_pixel(64, 32).0;
    assert_eq!(
        restored_px,
        [235, 115, 35, 255],
        "MaskReveal must non-destructively restore original top layer RGB & alpha"
    );

    // 3. Paint brush draws vivid emerald pigment with smooth radial feathering
    let paint_stroke = BrushStrokeSpec {
        target: BrushTarget::Paint,
        points: vec![BrushPoint::new(20.0, 32.0), BrushPoint::new(76.0, 32.0)],
        radius_px: 8.0,
        hardness: 0.8,
        opacity: 1.0,
        color_hex: "#22c55e".to_string(),
        spacing: 0.2,
        selection: None,
    };
    let painted_layer =
        base_retouch_layer("base_paint", Some(bottom_str)).with_brush_strokes(vec![paint_stroke]);
    let paint_req = RetouchRenderRequest {
        project_id: "proj_brush_paint".to_string(),
        revision: 3,
        width: 96,
        height: 64,
        background_hex: "#000000".to_string(),
        layers: vec![painted_layer],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: None,
    };
    let paint_out = flows
        .render_retouch_preview(&paint_req)
        .expect("Paint brush renders");
    let paint_img = decode_png(&paint_out.preview.bytes);
    let stroke_px = paint_img.get_pixel(48, 32).0;
    assert!(
        stroke_px[1] > 190 && stroke_px[0] < 50 && stroke_px[2] < 110,
        "Paint stroke must deposit emerald pigment along the interpolated stroke: {stroke_px:?}"
    );
    assert_eq!(paint_img.get_pixel(48, 4).0, [30, 90, 220, 255]);

    // Eyedropper pixel sampling matches decoded PNG pixel identically
    let sampled = flows
        .sample_retouch_pixel(&paint_req, 48, 32)
        .expect("eyedropper samples painted pixel");
    assert_eq!(sampled, stroke_px);
}

#[test]
fn scenario_feathered_ellipse_and_rectangle_selection_scopes_tone_curve_and_adjustments() {
    let ws = TempDir::new("feathered_selection");
    let app = ShitateyaApp::new();
    let flows = app.render_flows();

    // Neutral mid-gray 96x96 canvas photo
    let gray_path = ws.path("neutral_gray.png");
    save_png(
        &gray_path,
        &RgbaImage::from_pixel(96, 96, Rgba([128, 128, 128, 255])),
    );
    let gray_str = gray_path.to_string_lossy().into_owned();

    // Centered feathered ellipse selection: x=24..72, y=24..72 (radius 24px), feather 8px
    let ellipse_sel = SelectionSpec::ellipse(24.0, 24.0, 48.0, 48.0, 8.0);
    let mask = build_selection_mask(96, 96, &ellipse_sel).expect("ellipse selection mask builds");
    assert!((mask.at(48, 48) - 1.0).abs() < 1e-4);
    assert!(
        (mask.at(72, 48) - 0.5).abs() < 0.08,
        "Feather midpoint on ellipse boundary should sit near 0.5, got {}",
        mask.at(72, 48)
    );
    assert!(mask.at(4, 4) <= 1e-4);

    // Brightening + warming tone curve applied only through the feathered ellipse selection
    let lift_curve = ToneCurveSpec {
        rgb: vec![
            CurvePoint::new(0.0, 0.0),
            CurvePoint::new(0.5, 0.85),
            CurvePoint::new(1.0, 1.0),
        ],
        ..ToneCurveSpec::default()
    };
    let warm_adj = RenderAdjustment {
        temperature: 0.45,
        ..RenderAdjustment::default()
    };

    let ellipse_req = RetouchRenderRequest {
        project_id: "proj_selection".to_string(),
        revision: 1,
        width: 96,
        height: 96,
        background_hex: "#000000".to_string(),
        layers: vec![base_retouch_layer("gray", Some(gray_str.clone()))],
        master_adjustment: warm_adj.clone(),
        master_preset: None,
        tone_curve: Some(lift_curve.clone()),
        selection: Some(ellipse_sel.clone()),
        crop: None,
    };

    let ellipse_png = ws.path("ellipse_feathered.png");
    let export_res = flows
        .export_retouch_image(
            &ellipse_req,
            ellipse_png.to_str().expect("utf8"),
            ImageExportFormat::Png,
        )
        .expect("feathered ellipse selection exports as PNG");
    assert_histogram_totals(&export_res.histogram, 96 * 96);

    let img = image::open(&ellipse_png)
        .expect("exported feathered ellipse PNG decodes")
        .to_rgba8();

    let inside_px = img.get_pixel(48, 48).0;
    let feather_edge_px = img.get_pixel(72, 48).0;
    let outside_px = img.get_pixel(4, 4).0;

    // Outside the feathered ellipse remains untouched neutral gray
    assert_eq!(
        outside_px,
        [128, 128, 128, 255],
        "Pixels outside feathered ellipse must stay unchanged"
    );
    // Inside the ellipse is lifted and warmed (R > G > B and much brighter than 128)
    assert!(
        inside_px[0] > 210 && inside_px[1] > 200 && inside_px[0] > inside_px[2],
        "Pixels inside ellipse must receive tone curve + warm adjustment: {inside_px:?}"
    );
    // Feather boundary smoothly transitions between inside and outside
    assert!(
        outside_px[0] < feather_edge_px[0] && feather_edge_px[0] < inside_px[0],
        "Feathered edge must transition smoothly: outside={outside_px:?}, edge={feather_edge_px:?}, inside={inside_px:?}"
    );

    // Inverted feathered ellipse protects the center and grades the surround instead
    let mut inverted_sel = ellipse_sel;
    inverted_sel.inverted = true;
    let inverted_out = flows
        .render_retouch_preview(&RetouchRenderRequest {
            revision: 2,
            selection: Some(inverted_sel),
            ..ellipse_req.clone()
        })
        .expect("inverted ellipse selection renders");
    let inv_img = decode_png(&inverted_out.preview.bytes);
    assert_eq!(
        inv_img.get_pixel(48, 48).0,
        [128, 128, 128, 255],
        "Inverted selection must protect interior center pixel"
    );
    assert!(
        inv_img.get_pixel(4, 4).0[0] > 210,
        "Inverted selection must apply tone curve outside the ellipse"
    );

    // Rectangular feathered selection on a specific layer scopes layer-only tone curve
    let rect_sel = SelectionSpec {
        shape: SelectionShape::Rectangle,
        x: 16.0,
        y: 16.0,
        width: 32.0,
        height: 32.0,
        feather_px: 4.0,
        inverted: false,
    };
    let rect_layer = base_retouch_layer("gray_rect", Some(gray_str))
        .with_tone_curve(lift_curve)
        .with_selection(rect_sel);
    let rect_out = flows
        .render_retouch_preview(&RetouchRenderRequest {
            project_id: "proj_rect_selection".to_string(),
            revision: 3,
            width: 96,
            height: 96,
            background_hex: "#000000".to_string(),
            layers: vec![rect_layer],
            master_adjustment: RenderAdjustment::default(),
            master_preset: None,
            tone_curve: None,
            selection: None,
            crop: None,
        })
        .expect("rectangular feathered layer selection renders");
    let rect_img = decode_png(&rect_out.preview.bytes);
    assert!(rect_img.get_pixel(32, 32).0[0] > 205);
    assert_eq!(rect_img.get_pixel(80, 80).0, [128, 128, 128, 255]);
}

#[test]
fn scenario_serde_backwards_compatibility_and_validation_guards() {
    let app = ShitateyaApp::new();
    let flows = app.render_flows();

    // Legacy ProRenderRequest JSON (without tone_curve / brush_strokes / selection) deserializes into RetouchRenderRequest
    let legacy_pro = ProRenderRequest {
        project_id: "legacy_proj".to_string(),
        revision: 1,
        width: 32,
        height: 32,
        background_hex: "#18191c".to_string(),
        layers: vec![base_pro_layer("layer_1", None)],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        crop: None,
    };
    let legacy_json = serde_json::to_string(&legacy_pro).expect("ProRenderRequest serializes");
    let upgraded: RetouchRenderRequest = serde_json::from_str(&legacy_json)
        .expect("Legacy ProRenderRequest JSON must deserialize into RetouchRenderRequest");
    assert!(upgraded.tone_curve.is_none());
    assert!(upgraded.selection.is_none());
    assert!(upgraded.layers[0].brush_strokes.is_empty());

    // Invalid tone curve (non-monotonic X) is rejected before rendering
    let mut bad_curve_req = upgraded.clone();
    bad_curve_req.tone_curve = Some(ToneCurveSpec {
        rgb: vec![
            CurvePoint::new(0.0, 0.0),
            CurvePoint::new(0.6, 0.6),
            CurvePoint::new(0.4, 0.7),
            CurvePoint::new(1.0, 1.0),
        ],
        ..ToneCurveSpec::default()
    });
    assert!(matches!(
        flows.render_retouch_preview(&bad_curve_req),
        Err(RenderError::InvalidRequest(_))
    ));

    // Invalid brush stroke (non-positive radius) is rejected
    let mut bad_brush_req = upgraded.clone();
    bad_brush_req.layers[0].brush_strokes.push(BrushStrokeSpec {
        target: BrushTarget::Paint,
        points: vec![BrushPoint::new(8.0, 8.0)],
        radius_px: 0.0,
        hardness: 0.5,
        opacity: 1.0,
        color_hex: "#ffffff".to_string(),
        spacing: 0.25,
        selection: None,
    });
    assert!(matches!(
        flows.render_retouch_preview(&bad_brush_req),
        Err(RenderError::InvalidRequest(_))
    ));

    // Invalid selection (negative feather) is rejected
    let mut bad_sel_req = upgraded;
    bad_sel_req.selection = Some(SelectionSpec::rectangle(4.0, 4.0, 16.0, 16.0, -2.0));
    assert!(matches!(
        flows.render_retouch_preview(&bad_sel_req),
        Err(RenderError::InvalidRequest(_))
    ));
}
