//! 利用者シナリオ: 文字・図形を 20 枚重ねた 1080×1920 作品でスポイトが 50ms 以内に応答し、
//! 書き出し画像と 1 ピクセルのズレもなく一致し、レイヤー編集直後も古い色を返さない（Issue #111）

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::application::flows::LayerPatch;
use shitateya_core::features::project::domain::{
    CanvasSpec, LayerKind, LayerTransform, ShapeKind, ShapeLayerSpec, TextAlign, TextLayerSpec,
};
use shitateya_core::features::render::domain::{
    ImageExportFormat, ProLayerSpec, RenderAdjustment, RetouchRenderRequest, ShapeKindSpec,
    ShapeRenderSpec, VectorContentSpec, VectorLayerSpec,
};

const W: u32 = 1080;
const H: u32 = 1920;
const MAX_PICK_LATENCY: Duration = Duration::from_millis(50);

static SEQ: AtomicU32 = AtomicU32::new(1);

struct Workspace {
    root: PathBuf,
}

impl Workspace {
    fn new(label: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "shitateya_eyedropper_perf_{label}_{}_{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&root).expect("workspace dir created");
        Self { root }
    }

    fn path(&self, name: &str) -> String {
        self.root.join(name).to_string_lossy().into_owned()
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn export_png(app: &ShitateyaApp, project_id: &str, ws: &Workspace, filename: &str) -> RgbaImage {
    let out_path = ws.path(filename);
    app.export_project_image(project_id, &out_path, ImageExportFormat::Png)
        .expect("full-resolution PNG export succeeds");
    image::load_from_memory_with_format(
        &fs::read(&out_path).expect("exported PNG readable"),
        ImageFormat::Png,
    )
    .expect("exported PNG decodes")
    .to_rgba8()
}

struct ShapeConfig {
    name: &'static str,
    kind: ShapeKind,
    fill: &'static str,
    stroke: Option<&'static str>,
    opacity: f64,
    offset_x: f64,
    offset_y: f64,
    scale: f64,
}

/// Builds a 1080x1920 project with 20 text & shape layers (10 shapes + 10 text layers),
/// returning `(project_id, top_shape_layer_id)`.
fn build_20_layer_1080x1920_project(app: &ShitateyaApp) -> (String, String) {
    let project = app
        .create_project(
            "20-layer Eyedropper Performance Poster".to_string(),
            CanvasSpec {
                width: W,
                height: H,
                fps: 30,
                background_hex: "#182230".to_string(),
            },
            "gui",
        )
        .expect("1080x1920 project created");
    let project_id = project.document.id;

    // 10 shape layers (rectangles, rounded rectangles, ellipses) including overlapping
    // semi-transparent shapes across the canvas.
    let shape_configs = [
        ShapeConfig {
            name: "Base Panel",
            kind: ShapeKind::RoundedRect,
            fill: "#243b55",
            stroke: Some("#90caf9"),
            opacity: 0.90,
            offset_x: -180.0,
            offset_y: -460.0,
            scale: 1.15,
        },
        ShapeConfig {
            name: "Warm Accent",
            kind: ShapeKind::Ellipse,
            fill: "#ff7043",
            stroke: None,
            opacity: 0.55,
            offset_x: -120.0,
            offset_y: -380.0,
            scale: 0.95,
        },
        ShapeConfig {
            name: "Cyan Overlay",
            kind: ShapeKind::Rectangle,
            fill: "#26c6da",
            stroke: Some("#e0f7fa"),
            opacity: 0.50,
            offset_x: 150.0,
            offset_y: -320.0,
            scale: 0.90,
        },
        ShapeConfig {
            name: "Gold Ribbon",
            kind: ShapeKind::RoundedRect,
            fill: "#ffca28",
            stroke: None,
            opacity: 0.65,
            offset_x: -160.0,
            offset_y: -80.0,
            scale: 1.10,
        },
        ShapeConfig {
            name: "Violet Glass",
            kind: ShapeKind::Ellipse,
            fill: "#ab47bc",
            stroke: Some("#f3e5f5"),
            opacity: 0.48,
            offset_x: 140.0,
            offset_y: -40.0,
            scale: 0.95,
        },
        ShapeConfig {
            name: "Emerald Card",
            kind: ShapeKind::RoundedRect,
            fill: "#26a69a",
            stroke: None,
            opacity: 0.60,
            offset_x: -110.0,
            offset_y: 240.0,
            scale: 1.05,
        },
        ShapeConfig {
            name: "Rose Wash",
            kind: ShapeKind::Ellipse,
            fill: "#ec407a",
            stroke: None,
            opacity: 0.45,
            offset_x: 130.0,
            offset_y: 290.0,
            scale: 0.90,
        },
        ShapeConfig {
            name: "Indigo Base",
            kind: ShapeKind::Rectangle,
            fill: "#3949ab",
            stroke: Some("#c5cae9"),
            opacity: 0.70,
            offset_x: 0.0,
            offset_y: 540.0,
            scale: 1.20,
        },
        ShapeConfig {
            name: "Amber Glow",
            kind: ShapeKind::Ellipse,
            fill: "#ffa726",
            stroke: None,
            opacity: 0.42,
            offset_x: 0.0,
            offset_y: 0.0,
            scale: 1.10,
        },
        ShapeConfig {
            name: "Top Center Badge",
            kind: ShapeKind::RoundedRect,
            fill: "#e53935",
            stroke: Some("#ffffff"),
            opacity: 0.78,
            offset_x: 0.0,
            offset_y: 0.0,
            scale: 0.85,
        },
    ];

    let mut top_shape_layer_id = String::new();
    let shape_count = shape_configs.len();
    for (idx, cfg) in shape_configs.into_iter().enumerate() {
        let snap = app
            .add_shape_layer(
                &project_id,
                cfg.name.to_string(),
                ShapeLayerSpec {
                    kind: cfg.kind,
                    fill_hex: Some(cfg.fill.to_string()),
                    stroke_hex: cfg.stroke.map(str::to_string),
                    stroke_width: if cfg.stroke.is_some() { 6.0 } else { 0.0 },
                    corner_radius: if matches!(cfg.kind, ShapeKind::RoundedRect) {
                        28.0
                    } else {
                        0.0
                    },
                    width_px: None,
                    height_px: None,
                },
                "gui",
            )
            .expect("shape layer added");
        let layer_id = snap
            .document
            .layers
            .last()
            .expect("added shape layer")
            .id
            .clone();
        app.update_layer(
            &project_id,
            &layer_id,
            LayerPatch {
                name: None,
                visible: None,
                opacity: Some(cfg.opacity),
                blend_mode: None,
                adjustment: None,
                locked: None,
            },
            "gui",
        )
        .expect("shape opacity updated");
        app.set_layer_transform(
            &project_id,
            &layer_id,
            LayerTransform {
                offset_x: cfg.offset_x,
                offset_y: cfg.offset_y,
                scale_x: cfg.scale,
                scale_y: cfg.scale,
                rotation_deg: 0.0,
                flip_x: false,
                flip_y: false,
            },
            "gui",
        )
        .expect("shape transform updated");
        if idx + 1 == shape_count {
            top_shape_layer_id = layer_id;
        }
    }

    // 10 text layers distributed across the 1080x1920 canvas (Japanese + ASCII).
    let text_configs: [(&str, &str, f64, &str, f64); 10] = [
        ("Title 1", "SHITATEYA", 96.0, "#ffffff", -760.0),
        ("Title 2", "色合わせ", 88.0, "#fff59d", -610.0),
        ("Title 3", "EYEDROPPER", 72.0, "#b2ebf2", -450.0),
        ("Title 4", "スポイト高速化", 72.0, "#ffe082", -290.0),
        ("Title 5", "LAYER 15", 64.0, "#f8bbd0", -160.0),
        ("Title 6", "LAYER 16", 64.0, "#c8e6c9", 190.0),
        ("Title 7", "高精度サンプリング", 64.0, "#ffffff", 350.0),
        ("Title 8", "ZERO DELTA", 68.0, "#ffd54f", 500.0),
        ("Title 9", "1080x1920", 72.0, "#e1bee7", 650.0),
        ("Title 10", "FINISH", 80.0, "#ffffff", 790.0),
    ];

    for (name, content, font_size, color_hex, offset_y) in text_configs {
        let snap = app
            .add_text_layer(
                &project_id,
                name.to_string(),
                TextLayerSpec {
                    text: content.to_string(),
                    font_family: "sans-serif".to_string(),
                    font_size,
                    color_hex: color_hex.to_string(),
                    align: TextAlign::Center,
                    line_height: 1.2,
                    outline_color_hex: Some("#111111".to_string()),
                    outline_width: 3.0,
                },
                "gui",
            )
            .expect("text layer added");
        let layer_id = snap
            .document
            .layers
            .last()
            .expect("added text layer")
            .id
            .clone();
        app.set_layer_transform(
            &project_id,
            &layer_id,
            LayerTransform {
                offset_x: 0.0,
                offset_y,
                scale_x: 1.0,
                scale_y: 1.0,
                rotation_deg: 0.0,
                flip_x: false,
                flip_y: false,
            },
            "gui",
        )
        .expect("text transform updated");
    }

    let doc = app
        .get_project(&project_id)
        .expect("project readable")
        .document;
    assert_eq!(
        doc.layers.len(),
        20,
        "project must contain 20 text & shape layers"
    );
    (project_id, top_shape_layer_id)
}

/// Finds a pixel inside `[x0, x1) x [y0, y1)` close to `target_rgb` so text glyph picks are
/// guaranteed to land on real rendered glyph pixels regardless of platform font metrics.
fn find_pixel_near_color(
    img: &RgbaImage,
    (x0, y0, x1, y1): (u32, u32, u32, u32),
    target_rgb: [u8; 3],
    max_channel_delta: u8,
) -> Option<(u32, u32)> {
    for y in y0..y1.min(img.height()) {
        for x in x0..x1.min(img.width()) {
            let p = img.get_pixel(x, y).0;
            if p[0].abs_diff(target_rgb[0]) <= max_channel_delta
                && p[1].abs_diff(target_rgb[1]) <= max_channel_delta
                && p[2].abs_diff(target_rgb[2]) <= max_channel_delta
            {
                return Some((x, y));
            }
        }
    }
    None
}

#[test]
fn scenario_1080x1920_20_text_and_shape_layers_eyedropper_matches_export_within_50ms() {
    let ws = Workspace::new("20_layers_fast_pick");
    let app = ShitateyaApp::with_in_memory_presets();
    let (project_id, _) = build_20_layer_1080x1920_project(&app);

    // Export full-resolution PNG first (which also warms the composite frame cache).
    let exported = export_png(&app, &project_id, &ws, "exported_20_layers.png");
    assert_eq!(exported.dimensions(), (W, H));

    // Locate real rendered glyph pixels in the top and bottom text bands.
    let top_glyph = find_pixel_near_color(&exported, (120, 120, 960, 290), [255, 255, 255], 8)
        .expect("top white text glyph pixel must exist in exported PNG");
    let jp_glyph = find_pixel_near_color(&exported, (120, 270, 960, 440), [0xff, 0xf5, 0x9d], 12)
        .expect("Japanese yellow text glyph pixel must exist in exported PNG");
    let bottom_glyph = find_pixel_near_color(&exported, (120, 1680, 960, 1840), [255, 255, 255], 8)
        .expect("bottom white text glyph pixel must exist in exported PNG");

    // 20 distinct coordinates covering background, text glyphs, and overlapping semi-transparent shapes.
    let pick_coords: [(u32, u32); 20] = [
        (8, 8),       // pure background top-left
        (1070, 8),    // pure background top-right
        (8, 1910),    // pure background bottom-left
        (1070, 1910), // pure background bottom-right
        top_glyph,    // ASCII white text glyph
        jp_glyph,     // Japanese text glyph
        bottom_glyph, // bottom text glyph
        (360, 500),   // Base Panel + Warm Accent overlap
        (420, 580),   // Warm Accent interior
        (690, 640),   // Cyan Overlay interior
        (380, 880),   // Gold Ribbon interior
        (680, 920),   // Violet Glass interior
        (540, 960),   // Center: Amber Glow + Top Center Badge overlap
        (500, 930),   // Top Center Badge interior
        (580, 990),   // Top Center Badge interior #2
        (430, 1200),  // Emerald Card interior
        (670, 1250),  // Rose Wash interior
        (540, 1500),  // Indigo Base interior
        (540, 1310),  // Mid-lower text / shape overlap band
        (260, 1500),  // Lower background / shape edge
    ];

    // Even the VERY FIRST pick after export_project_image hits the warm cache (< 50ms)
    // and every pick matches the exported PNG with 0 channel delta.
    for (idx, &(x, y)) in pick_coords.iter().enumerate() {
        let start = Instant::now();
        let sampled = app
            .sample_photo_pixel(&project_id, x, y)
            .expect("eyedropper pick succeeds");
        let elapsed = start.elapsed();

        let expected = exported.get_pixel(x, y).0;
        assert_eq!(
            sampled, expected,
            "pick #{idx} at ({x}, {y}) must match exported PNG pixel-for-pixel (0 delta)"
        );
        assert!(
            elapsed < MAX_PICK_LATENCY,
            "export-warmed pick #{idx} at ({x}, {y}) took {:?}, exceeding 50ms budget",
            elapsed
        );
    }

    // Also verify the cold-cache eyedropper path (no prior export on a fresh ShitateyaApp):
    // pick #1 composites & caches, and every repeated pick #2..#20 finishes well within 50ms
    // and matches the exported PNG pixel-for-pixel.
    let cold_app = ShitateyaApp::with_in_memory_presets();
    let (cold_project_id, _) = build_20_layer_1080x1920_project(&cold_app);

    let first_sampled = cold_app
        .sample_photo_pixel(&cold_project_id, pick_coords[0].0, pick_coords[0].1)
        .expect("initial cold eyedropper pick succeeds");
    assert_eq!(
        first_sampled,
        exported.get_pixel(pick_coords[0].0, pick_coords[0].1).0,
        "initial cold eyedropper pick must match exported PNG pixel-for-pixel"
    );

    for (idx, &(x, y)) in pick_coords.iter().enumerate().skip(1) {
        let start = Instant::now();
        let sampled = cold_app
            .sample_photo_pixel(&cold_project_id, x, y)
            .expect("cached eyedropper pick succeeds");
        let elapsed = start.elapsed();

        let expected = exported.get_pixel(x, y).0;
        assert_eq!(
            sampled, expected,
            "cached pick #{idx} at ({x}, {y}) must match exported PNG pixel-for-pixel"
        );
        assert!(
            elapsed < MAX_PICK_LATENCY,
            "repeated pick #{idx} at ({x}, {y}) took {:?}, exceeding 50ms budget",
            elapsed
        );
    }
}

#[test]
fn scenario_layer_mutation_invalidates_eyedropper_cache_immediately_without_stale_reads() {
    let ws = Workspace::new("cache_invalidation");
    let app = ShitateyaApp::with_in_memory_presets();
    let (project_id, top_shape_layer_id) = build_20_layer_1080x1920_project(&app);

    let center = (W / 2, H / 2);

    // 1. Prime the eyedropper cache and verify exact match with initial export.
    let before_export = export_png(&app, &project_id, &ws, "before_mutation.png");
    let before_pick = app
        .sample_photo_pixel(&project_id, center.0, center.1)
        .expect("initial center pick succeeds");
    assert_eq!(before_pick, before_export.get_pixel(center.0, center.1).0);
    assert!(
        before_pick[0] > before_pick[1] + 40,
        "initial top red badge at center should be strongly red-dominant: {before_pick:?}"
    );

    // 2. Mutate the top shape layer's opacity first -> immediate invalidation with zero stale read.
    app.update_layer(
        &project_id,
        &top_shape_layer_id,
        LayerPatch {
            name: None,
            visible: None,
            opacity: Some(0.25),
            blend_mode: None,
            adjustment: None,
            locked: None,
        },
        "gui",
    )
    .expect("top shape opacity mutated");
    let after_opacity_pick = app
        .sample_photo_pixel(&project_id, center.0, center.1)
        .expect("post-opacity pick succeeds");
    assert_ne!(
        after_opacity_pick, before_pick,
        "opacity change must invalidate cache immediately"
    );
    let after_opacity_export = export_png(&app, &project_id, &ws, "after_opacity.png");
    assert_eq!(
        after_opacity_pick,
        after_opacity_export.get_pixel(center.0, center.1).0,
        "post-opacity pick must match newly exported PNG pixel-for-pixel"
    );

    // 3. Replace the top shape layer with a vivid green fill (#22c55e) & new opacity (0.90),
    //    then immediately sample BEFORE exporting -> must reflect new green color with 0 stale reads.
    app.remove_layer(&project_id, &top_shape_layer_id, "gui")
        .expect("old top shape removed");
    let green_snap = app
        .add_shape_layer(
            &project_id,
            "Top Center Badge Green".to_string(),
            ShapeLayerSpec {
                kind: ShapeKind::RoundedRect,
                fill_hex: Some("#22c55e".to_string()),
                stroke_hex: Some("#ffffff".to_string()),
                stroke_width: 6.0,
                corner_radius: 28.0,
                width_px: None,
                height_px: None,
            },
            "gui",
        )
        .expect("green top shape added");
    let green_layer_id = green_snap
        .document
        .layers
        .last()
        .expect("green layer exists")
        .id
        .clone();
    app.update_layer(
        &project_id,
        &green_layer_id,
        LayerPatch {
            name: None,
            visible: None,
            opacity: Some(0.90),
            blend_mode: None,
            adjustment: None,
            locked: None,
        },
        "gui",
    )
    .expect("green shape opacity set");
    app.set_layer_transform(
        &project_id,
        &green_layer_id,
        LayerTransform {
            offset_x: 0.0,
            offset_y: 0.0,
            scale_x: 0.85,
            scale_y: 0.85,
            rotation_deg: 0.0,
            flip_x: false,
            flip_y: false,
        },
        "gui",
    )
    .expect("green shape transform set");

    let green_pick = app
        .sample_photo_pixel(&project_id, center.0, center.1)
        .expect("immediate pick after fill & opacity change succeeds");
    assert!(
        green_pick[1] > green_pick[0] + 50,
        "mutated green top shape must immediately sample green-dominant at center: {green_pick:?}"
    );
    let green_export = export_png(&app, &project_id, &ws, "after_green_fill.png");
    assert_eq!(
        green_pick,
        green_export.get_pixel(center.0, center.1).0,
        "immediate pick after fill & opacity mutation must match newly exported PNG exactly"
    );

    // Subsequent picks on the mutated revision are again cached (< 50ms).
    let start = Instant::now();
    let cached_green_pick = app
        .sample_photo_pixel(&project_id, center.0, center.1)
        .expect("cached green pick succeeds");
    let elapsed = start.elapsed();
    assert_eq!(cached_green_pick, green_pick);
    assert!(
        elapsed < MAX_PICK_LATENCY,
        "cached pick after mutation took {:?}, exceeding 50ms budget",
        elapsed
    );

    // 4. Direct RenderFlows mutation of shape fill_hex & opacity WITHOUT bumping revision
    //    must STILL miss the cache and never return stale pixels.
    let flows = app.render_flows();
    let mut direct_req = RetouchRenderRequest {
        project_id: "direct_same_rev".to_string(),
        revision: 7,
        width: 240,
        height: 240,
        background_hex: "#000000".to_string(),
        layers: vec![ProLayerSpec {
            id: "shape_top".to_string(),
            visible: true,
            opacity: 0.80,
            blend_mode_key: "normal".to_string(),
            source_path: None,
            adjustment: RenderAdjustment::default(),
            color_preset: None,
            transform: Default::default(),
            effects: Vec::new(),
        }
        .into_retouch()
        .with_vector(VectorLayerSpec {
            layout_width: 240,
            layout_height: 240,
            content: VectorContentSpec::Shape(ShapeRenderSpec {
                kind: ShapeKindSpec::Rectangle,
                fill_hex: Some("#ef4444".to_string()),
                stroke_hex: None,
                stroke_width: 0.0,
                corner_radius: 0.0,
                width_px: None,
                height_px: None,
            }),
        })],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: None,
    };
    let direct_red = flows
        .sample_retouch_pixel(&direct_req, 120, 120)
        .expect("direct red sample succeeds");
    assert!(direct_red[0] > direct_red[2] + 80);

    // Mutate fill_hex and opacity while keeping revision == 7 unchanged.
    direct_req.layers[0].base.opacity = 0.60;
    direct_req.layers[0].vector = Some(VectorLayerSpec {
        layout_width: 240,
        layout_height: 240,
        content: VectorContentSpec::Shape(ShapeRenderSpec {
            kind: ShapeKindSpec::Rectangle,
            fill_hex: Some("#3b82f6".to_string()),
            stroke_hex: None,
            stroke_width: 0.0,
            corner_radius: 0.0,
            width_px: None,
            height_px: None,
        }),
    });
    let direct_blue = flows
        .sample_retouch_pixel(&direct_req, 120, 120)
        .expect("direct blue sample succeeds");
    assert!(
        direct_blue[2] > direct_blue[0] + 80,
        "mutating shape fill_hex & opacity with same revision must invalidate cache: {direct_blue:?}"
    );

    // 5. External raster source file edit on disk must invalidate cache immediately.
    let raster_path = ws.path("external_swatch.png");
    RgbaImage::from_pixel(64, 64, Rgba([220, 40, 40, 255]))
        .save_with_format(&raster_path, ImageFormat::Png)
        .expect("initial raster saved");
    let raster_proj = app
        .create_project(
            "External Raster Cache Check".to_string(),
            CanvasSpec {
                width: 64,
                height: 64,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("raster project created");
    let raster_proj_id = raster_proj.document.id;
    app.add_layer(
        &raster_proj_id,
        "Swatch".to_string(),
        LayerKind::Image,
        Some(raster_path.clone()),
        "gui",
    )
    .expect("raster layer added");
    let raster_red = app
        .sample_photo_pixel(&raster_proj_id, 32, 32)
        .expect("initial raster pick succeeds");
    assert_eq!(raster_red, [220, 40, 40, 255]);

    // Overwrite external PNG on disk with a different color (and different file size via varied pixels).
    let mut updated_raster = RgbaImage::from_pixel(64, 64, Rgba([30, 190, 240, 255]));
    updated_raster.put_pixel(0, 0, Rgba([10, 20, 30, 255]));
    updated_raster
        .save_with_format(&raster_path, ImageFormat::Png)
        .expect("updated raster saved");

    let raster_cyan = app
        .sample_photo_pixel(&raster_proj_id, 32, 32)
        .expect("post-disk-edit raster pick succeeds");
    assert_eq!(
        raster_cyan,
        [30, 190, 240, 255],
        "external file edit must invalidate composite frame cache immediately"
    );
}
