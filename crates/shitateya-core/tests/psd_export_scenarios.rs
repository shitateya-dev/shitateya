use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use psd::{ColorMode, Psd, PsdDepth};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::application::flows::LayerPatch;
use shitateya_core::features::project::domain::{BlendMode, CanvasSpec, CropRect, LayerKind};
use shitateya_core::features::render::domain::{
    export_psd_bytes, BrushPoint, BrushStrokeSpec, BrushTarget, LayerEffectSpec,
    LayerTransformSpec, ProLayerSpec, PsdExportDocument, PsdExportLayer, RenderAdjustment,
    RenderBlendMode, RenderCropBounds, RenderError, RetouchLayerSpec, RetouchRenderRequest,
};

static SCENARIO_DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_psd_export_{label}_{}_{seq}",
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
        .expect("preview PNG should decode")
        .to_rgba8()
}

fn read_raw_psd_layer_flags(bytes: &[u8]) -> Vec<u8> {
    let mut pos = 0usize;
    let read_u16 = |buf: &[u8], cursor: &mut usize| -> u16 {
        let v = u16::from_be_bytes([buf[*cursor], buf[*cursor + 1]]);
        *cursor += 2;
        v
    };
    let read_i16 = |buf: &[u8], cursor: &mut usize| -> i16 {
        let v = i16::from_be_bytes([buf[*cursor], buf[*cursor + 1]]);
        *cursor += 2;
        v
    };
    let read_u32 = |buf: &[u8], cursor: &mut usize| -> u32 {
        let v = u32::from_be_bytes([
            buf[*cursor],
            buf[*cursor + 1],
            buf[*cursor + 2],
            buf[*cursor + 3],
        ]);
        *cursor += 4;
        v
    };

    assert_eq!(&bytes[0..4], b"8BPS", "valid PSD signature");
    pos += 26; // File Header Section

    let color_mode_len = read_u32(bytes, &mut pos) as usize;
    pos += color_mode_len;

    let image_resources_len = read_u32(bytes, &mut pos) as usize;
    pos += image_resources_len;

    let layer_and_mask_len = read_u32(bytes, &mut pos) as usize;
    if layer_and_mask_len == 0 {
        return Vec::new();
    }

    let layer_info_len = read_u32(bytes, &mut pos) as usize;
    if layer_info_len == 0 {
        return Vec::new();
    }

    let signed_count = read_i16(bytes, &mut pos);
    let layer_count = usize::from(signed_count.unsigned_abs());
    let mut flags = Vec::with_capacity(layer_count);

    for _ in 0..layer_count {
        pos += 16; // top, left, bottom, right
        let channel_count = usize::from(read_u16(bytes, &mut pos));
        pos += channel_count * 6; // channel id (2) + length (4)
        assert_eq!(&bytes[pos..pos + 4], b"8BIM", "blend mode signature");
        pos += 8; // signature + blend key
        pos += 2; // opacity + clipping
        let flag_byte = bytes[pos];
        pos += 1;
        pos += 1; // filler
        let extra_len = read_u32(bytes, &mut pos) as usize;
        pos += extra_len;
        flags.push(flag_byte);
    }

    flags
}

fn retouch_layer(
    id: &str,
    source_path: Option<String>,
    blend_mode_key: &str,
    opacity: f64,
    visible: bool,
) -> RetouchLayerSpec {
    RetouchLayerSpec::from(ProLayerSpec {
        id: id.to_string(),
        visible,
        opacity,
        blend_mode_key: blend_mode_key.to_string(),
        source_path,
        adjustment: RenderAdjustment::default(),
        color_preset: None,
        transform: LayerTransformSpec::default(),
        effects: Vec::new(),
    })
}

#[test]
fn scenario_export_multilayer_retouch_psd_and_roundtrip_with_psd_crate_and_shitateya_importer() {
    let ws = TempDir::new("multilayer_roundtrip");
    let app = ShitateyaApp::new();
    let flows = app.render_flows();

    let (width, height) = (64, 48);

    // Prepare 6 distinct real PNG layers covering all 6 blend modes, fractional opacities,
    // transforms, effects, brush strokes, Japanese Unicode names, and a hidden layer.
    let base_path = ws.path("base_sky.png");
    let mut base_img = RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            base_img.put_pixel(x, y, Rgba([40 + (x as u8), 80 + (y as u8), 180, 255]));
        }
    }
    save_png(&base_path, &base_img);

    let multiply_path = ws.path("multiply_shade.png");
    save_png(
        &multiply_path,
        &RgbaImage::from_pixel(width, height, Rgba([200, 150, 110, 255])),
    );

    let screen_path = ws.path("screen_glow.png");
    save_png(
        &screen_path,
        &RgbaImage::from_pixel(width, height, Rgba([90, 130, 210, 220])),
    );

    let overlay_path = ws.path("overlay_contrast.png");
    save_png(
        &overlay_path,
        &RgbaImage::from_pixel(width, height, Rgba([180, 120, 90, 200])),
    );

    let darken_path = ws.path("darken_vignette.png");
    save_png(
        &darken_path,
        &RgbaImage::from_pixel(width, height, Rgba([110, 110, 140, 190])),
    );

    let hidden_lighten_path = ws.path("hidden_draft.png");
    save_png(
        &hidden_lighten_path,
        &RgbaImage::from_pixel(width, height, Rgba([250, 40, 220, 255])),
    );

    let mut base_layer = retouch_layer(
        "layer_base",
        Some(base_path.to_string_lossy().into_owned()),
        "normal",
        1.0,
        true,
    );
    base_layer.base.adjustment.exposure = 0.25;

    let mut multiply_layer = retouch_layer(
        "layer_mul",
        Some(multiply_path.to_string_lossy().into_owned()),
        "multiply",
        0.75,
        true,
    );
    multiply_layer.base.transform.offset_x = 4.0;
    multiply_layer.base.transform.offset_y = -2.0;

    let mut screen_layer = retouch_layer(
        "layer_scrn",
        Some(screen_path.to_string_lossy().into_owned()),
        "screen",
        0.5,
        true,
    );
    screen_layer
        .base
        .effects
        .push(LayerEffectSpec::RoundedMask { radius_px: 8.0 });

    let overlay_layer = retouch_layer(
        "layer_over",
        Some(overlay_path.to_string_lossy().into_owned()),
        "overlay",
        0.6,
        true,
    );

    let darken_layer = retouch_layer(
        "layer_dark",
        Some(darken_path.to_string_lossy().into_owned()),
        "darken",
        0.4,
        true,
    );

    // Hidden layer with Lighten blend mode, distinct vivid magenta pixels + brush stroke.
    // Must stay hidden in PSD and excluded from flattened composite, yet preserve full pixels.
    let hidden_lighten_layer = retouch_layer(
        "layer_hidden",
        Some(hidden_lighten_path.to_string_lossy().into_owned()),
        "lighten",
        0.8,
        false,
    )
    .with_brush_strokes(vec![BrushStrokeSpec {
        target: BrushTarget::Paint,
        points: vec![BrushPoint::new(10.0, 24.0), BrushPoint::new(54.0, 24.0)],
        radius_px: 6.0,
        hardness: 0.9,
        opacity: 1.0,
        color_hex: "#22c55e".to_string(),
        spacing: 0.25,
        selection: None,
    }]);

    let request = RetouchRenderRequest {
        project_id: "proj_psd_roundtrip".to_string(),
        revision: 7,
        width,
        height,
        background_hex: "#141820".to_string(),
        layers: vec![
            base_layer,
            multiply_layer,
            screen_layer,
            overlay_layer,
            darken_layer,
            hidden_lighten_layer,
        ],
        master_adjustment: RenderAdjustment {
            contrast: 0.1,
            ..RenderAdjustment::default()
        },
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: None,
    };

    let layer_names: Vec<String> = vec![
        "背景スカイ".to_string(),
        "Multiply Shade".to_string(),
        "Screen Glow".to_string(),
        "Overlay Contrast".to_string(),
        "Darken Vignette".to_string(),
        "非表示ドラフト案".to_string(),
    ];

    let psd_path = ws.path("exports/poster_layers.psd");
    let export_result = flows
        .export_retouch_psd(
            &request,
            Some(&layer_names),
            psd_path.to_str().expect("utf8 psd path"),
        )
        .expect("multi-layer PSD should export cleanly");

    assert_eq!(export_result.width, width);
    assert_eq!(export_result.height, height);
    assert_eq!(export_result.layer_count, 6);
    assert!(export_result.byte_size > 26);

    let raw_bytes = fs::read(&psd_path).expect("exported PSD file should exist on disk");
    assert_eq!(raw_bytes.len() as u32, export_result.byte_size);
    assert_eq!(&raw_bytes[0..4], b"8BPS");
    assert_eq!(&raw_bytes[4..6], &1u16.to_be_bytes());

    // 1. Roundtrip parse with the external `psd` crate
    let parsed = Psd::from_bytes(&raw_bytes).expect("exported PSD must parse with psd::Psd");
    assert_eq!(parsed.width(), width);
    assert_eq!(parsed.height(), height);
    assert_eq!(parsed.depth(), PsdDepth::Eight);
    assert_eq!(parsed.color_mode(), ColorMode::Rgb);
    assert_eq!(parsed.layers().len(), 6);

    // `psd::Psd::layers()` stores layers top-to-bottom (reverse of Shitateya's bottom-to-top stack).
    let expected_bottom_to_top = [
        ("背景スカイ", "Normal", 255u8, true),
        ("Multiply Shade", "Multiply", 191u8, true),
        ("Screen Glow", "Screen", 128u8, true),
        ("Overlay Contrast", "Overlay", 153u8, true),
        ("Darken Vignette", "Darken", 102u8, true),
        ("非表示ドラフト案", "Lighten", 204u8, false),
    ];

    let raw_flags = read_raw_psd_layer_flags(&raw_bytes);
    assert_eq!(raw_flags.len(), 6);

    for ((psd_layer, (exp_name, exp_blend, exp_opacity, exp_visible)), raw_flag) in parsed
        .layers()
        .iter()
        .rev()
        .zip(expected_bottom_to_top.iter())
        .zip(raw_flags.iter())
    {
        assert_eq!(psd_layer.name(), *exp_name);
        assert_eq!(format!("{:?}", psd_layer.blend_mode()), *exp_blend);
        assert_eq!(psd_layer.opacity(), *exp_opacity);
        // Adobe PSD spec: Layer Record `flags` bit 1 (0x02) = 0 for visible, 1 for hidden.
        // (`psd` crate 0.3.5 inverts bit 1 in `PsdLayer::visible()`, so verify the spec byte directly.)
        let expected_hidden_bit = if *exp_visible { 0x00 } else { 0x02 };
        assert_eq!(
            raw_flag & 0x02,
            expected_hidden_bit,
            "layer '{exp_name}' raw PSD flags byte 0x{raw_flag:02x} must follow Adobe spec"
        );
        assert_eq!(psd_layer.width(), width as u16);
        assert_eq!(psd_layer.height(), height as u16);
        assert_eq!(psd_layer.rgba().len(), (width * height * 4) as usize);
    }

    // Verify hidden layer preserved its rendered pixels (magenta surround + emerald brush center)
    let hidden_psd_layer = &parsed.layers()[0];
    assert_eq!(hidden_psd_layer.name(), "非表示ドラフト案");
    assert_eq!(raw_flags[5] & 0x02, 0x02);
    let hidden_rgba = hidden_psd_layer.rgba();
    let corner_idx = (2 * width as usize + 2) * 4;
    assert_eq!(
        &hidden_rgba[corner_idx..corner_idx + 4],
        &[250, 40, 220, 255]
    );
    let brush_center_idx = (24 * width as usize + 32) * 4;
    assert!(
        hidden_rgba[brush_center_idx + 1] > 180 && hidden_rgba[brush_center_idx] < 60,
        "Hidden layer brush stroke pigment must survive inside PSD channel data: {:?}",
        &hidden_rgba[brush_center_idx..brush_center_idx + 4]
    );

    // Verify Screen Glow layer preserved its RoundedMask transparent corners
    let screen_psd_layer = parsed
        .layer_by_name("Screen Glow")
        .expect("Screen Glow layer should be retrievable by name");
    let screen_rgba = screen_psd_layer.rgba();
    assert_eq!(
        screen_rgba[3], 0,
        "RoundedMask corner alpha must be preserved as transparent in PSD layer channel"
    );
    let screen_center_idx = (24 * width as usize + 32) * 4;
    assert!(screen_rgba[screen_center_idx + 3] > 200);

    // Verify flattened composite image in PSD matches Shitateya's rendered preview pixel-for-pixel
    let preview = flows
        .render_retouch_preview(&request)
        .expect("retouch preview renders for pixel comparison");
    let preview_img = decode_png(&preview.preview.bytes);
    let psd_flattened = parsed.rgba();
    assert_eq!(
        psd_flattened,
        preview_img.as_raw().as_slice(),
        "PSD Image Data Section flattened composite must match Shitateya retouch render byte-for-byte"
    );

    // 2. Roundtrip re-import back into ShitateyaApp via `import_psd`
    let reopened_app = ShitateyaApp::new();
    let created = reopened_app
        .create_project(
            "PSD Reimport Check".to_string(),
            CanvasSpec {
                width,
                height,
                fps: 30,
                background_hex: "#141820".to_string(),
            },
            "gui",
        )
        .expect("project created");
    let imported = reopened_app
        .import_psd(
            &created.document.id,
            psd_path.to_str().expect("utf8 path"),
            "gui",
        )
        .expect("exported PSD must re-import cleanly via ShitateyaApp::import_psd");

    assert_eq!(imported.document.layers.len(), 6);
    let expected_modes = [
        BlendMode::Normal,
        BlendMode::Multiply,
        BlendMode::Screen,
        BlendMode::Overlay,
        BlendMode::Darken,
        BlendMode::Lighten,
    ];
    for ((layer, (exp_name, _, exp_opacity, exp_visible)), exp_mode) in imported
        .document
        .layers
        .iter()
        .zip(expected_bottom_to_top.iter())
        .zip(expected_modes.iter())
    {
        assert_eq!(layer.name, *exp_name);
        assert_eq!(layer.blend_mode, *exp_mode);
        assert_eq!(layer.visible, *exp_visible);
        assert!((layer.opacity - (f64::from(*exp_opacity) / 255.0)).abs() < 1e-6);
    }
}

#[test]
fn scenario_cropped_empty_and_subrectangle_psd_exports_with_validation_guards() {
    let ws = TempDir::new("crop_and_bounds");
    let app = ShitateyaApp::new();
    let flows = app.render_flows();

    // 1. Cropped retouch scene exports cropped dimensions for both layers and flattened composite
    let photo_path = ws.path("quadrant.png");
    let mut quad = RgbaImage::new(48, 32);
    for y in 0..32 {
        for x in 0..48 {
            let px = if x < 24 && y < 16 {
                Rgba([220, 60, 60, 255])
            } else if x >= 24 && y < 16 {
                Rgba([60, 200, 80, 255])
            } else {
                Rgba([50, 90, 220, 255])
            };
            quad.put_pixel(x, y, px);
        }
    }
    save_png(&photo_path, &quad);

    let crop_req = RetouchRenderRequest {
        project_id: "proj_psd_crop".to_string(),
        revision: 1,
        width: 48,
        height: 32,
        background_hex: "#101216".to_string(),
        layers: vec![retouch_layer(
            "quad_layer",
            Some(photo_path.to_string_lossy().into_owned()),
            "normal",
            1.0,
            true,
        )],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: Some(RenderCropBounds {
            x: 24,
            y: 0,
            width: 24,
            height: 16,
        }),
    };

    let cropped_psd_path = ws.path("cropped.psd");
    let cropped_res = flows
        .export_retouch_psd(
            &crop_req,
            None, // Falls back cleanly to layer.base.id
            cropped_psd_path.to_str().expect("utf8 path"),
        )
        .expect("cropped PSD exports");
    assert_eq!((cropped_res.width, cropped_res.height), (24, 16));
    assert_eq!(cropped_res.layer_count, 1);

    let parsed_crop = Psd::from_bytes(&fs::read(&cropped_psd_path).expect("read cropped psd"))
        .expect("cropped PSD parses");
    assert_eq!((parsed_crop.width(), parsed_crop.height()), (24, 16));
    assert_eq!(parsed_crop.layers().len(), 1);
    assert_eq!(parsed_crop.layers()[0].name(), "quad_layer");
    // Top-right green quadrant should fill the entire cropped 24x16 image
    let flat_crop = parsed_crop.rgba();
    assert_eq!(&flat_crop[0..4], &[60, 200, 80, 255]);

    // 2. Zero-layer project exports a valid flattened PSD with background color intact
    let empty_req = RetouchRenderRequest {
        project_id: "proj_psd_empty".to_string(),
        revision: 1,
        width: 16,
        height: 12,
        background_hex: "#336699".to_string(),
        layers: Vec::new(),
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: None,
    };
    let empty_psd_path = ws.path("empty_layers.psd");
    let empty_res = flows
        .export_retouch_psd(&empty_req, None, empty_psd_path.to_str().expect("utf8"))
        .expect("zero-layer PSD exports");
    assert_eq!(empty_res.layer_count, 0);
    let parsed_empty = Psd::from_bytes(&fs::read(&empty_psd_path).expect("read empty psd"))
        .expect("zero-layer PSD parses");
    assert_eq!(parsed_empty.layers().len(), 0);
    assert_eq!(&parsed_empty.rgba()[0..4], &[0x33, 0x66, 0x99, 0xff]);

    // 3. Sub-rectangle layer bounds & >255-byte Unicode layer name in pure `export_psd_bytes`
    let mut sub_rgba = vec![0u8; 10 * 8 * 4];
    for pixel in sub_rgba.as_chunks_mut::<4>().0 {
        *pixel = [240, 180, 40, 255];
    }
    let flattened = vec![20u8; 32 * 24 * 4];
    let long_unicode_name = format!("日本語の非常に長いレイヤー名_{}", "装飾".repeat(45));
    assert!(long_unicode_name.len() > 255);
    let sub_doc = PsdExportDocument {
        width: 32,
        height: 24,
        layers: vec![PsdExportLayer {
            name: long_unicode_name.clone(),
            top: 6,
            left: 10,
            width: 10,
            height: 8,
            opacity: 200,
            blend_mode: RenderBlendMode::Screen,
            visible: true,
            rgba8: sub_rgba,
        }],
        flattened_rgba8: flattened,
    };
    let sub_bytes = export_psd_bytes(&sub_doc).expect("sub-rect PSD encodes");
    let parsed_sub = Psd::from_bytes(&sub_bytes).expect("sub-rect PSD parses");
    assert_eq!(parsed_sub.layers().len(), 1);
    let badge = &parsed_sub.layers()[0];
    assert_eq!(badge.name(), long_unicode_name);
    assert_eq!(badge.layer_top(), 6);
    assert_eq!(badge.layer_left(), 10);
    assert_eq!(badge.width(), 10);
    assert_eq!(badge.height(), 8);
    let badge_canvas = badge.rgba();
    let inside_idx = (8 * 32 + 12) * 4;
    let outside_idx = (32 + 1) * 4;
    assert_eq!(
        &badge_canvas[inside_idx..inside_idx + 4],
        &[240, 180, 40, 255]
    );
    assert_eq!(&badge_canvas[outside_idx..outside_idx + 4], &[0, 0, 0, 0]);

    // 4. Validation guards reject invalid paths, mismatched layer names, and corrupted buffers
    assert!(matches!(
        flows.export_retouch_psd(&crop_req, None, "   "),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        flows.export_retouch_psd(
            &crop_req,
            Some(&["A".to_string(), "B".to_string()]),
            cropped_psd_path.to_str().expect("utf8")
        ),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        export_psd_bytes(&PsdExportDocument {
            width: 0,
            height: 16,
            layers: Vec::new(),
            flattened_rgba8: Vec::new(),
        }),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        export_psd_bytes(&PsdExportDocument {
            width: 8,
            height: 8,
            layers: Vec::new(),
            flattened_rgba8: vec![0; 12],
        }),
        Err(RenderError::InvalidRequest(_))
    ));
}

#[test]
fn scenario_app_export_project_psd_and_roundtrip_import_preserves_layers_and_mcp_catalog() {
    let ws = TempDir::new("app_wiring_roundtrip");
    let app = ShitateyaApp::with_in_memory_presets();

    let tools = app.list_mcp_tools();
    assert!(
        tools.len() >= 76,
        "expected at least 76 MCP tools including export_psd, got {}",
        tools.len()
    );
    assert!(
        tools.iter().any(|tool| tool.name == "export_psd"),
        "export_psd must be registered in default_mcp_tools()"
    );

    let sky_png = ws.path("sky.png");
    let shade_png = ws.path("shade.png");
    let hidden_png = ws.path("hidden.png");
    save_png(
        &sky_png,
        &RgbaImage::from_pixel(48, 36, Rgba([60, 120, 210, 255])),
    );
    save_png(
        &shade_png,
        &RgbaImage::from_pixel(48, 36, Rgba([180, 140, 110, 220])),
    );
    save_png(
        &hidden_png,
        &RgbaImage::from_pixel(48, 36, Rgba([240, 80, 160, 255])),
    );

    let created = app
        .create_project(
            "PSD Wiring Studio".to_string(),
            CanvasSpec {
                width: 48,
                height: 36,
                fps: 30,
                background_hex: "#18191c".to_string(),
            },
            "gui",
        )
        .expect("project created");
    let project_id = created.document.id;

    let snap = app
        .add_layer(
            &project_id,
            "背景空".to_string(),
            LayerKind::Image,
            Some(sky_png.to_string_lossy().to_string()),
            "gui",
        )
        .expect("base layer added");
    let _base_id = snap.document.layers[0].id.clone();

    let snap = app
        .add_layer(
            &project_id,
            "乗算シェード".to_string(),
            LayerKind::Image,
            Some(shade_png.to_string_lossy().to_string()),
            "gui",
        )
        .expect("multiply layer added");
    let multiply_id = snap.document.layers[1].id.clone();
    app.update_layer(
        &project_id,
        &multiply_id,
        LayerPatch {
            name: None,
            visible: None,
            opacity: Some(0.65),
            blend_mode: Some(BlendMode::Multiply),
            adjustment: None,
            locked: None,
        },
        "gui",
    )
    .expect("multiply layer updated");

    let snap = app
        .add_layer(
            &project_id,
            "非表示メモ".to_string(),
            LayerKind::Image,
            Some(hidden_png.to_string_lossy().to_string()),
            "gui",
        )
        .expect("hidden layer added");
    let hidden_id = snap.document.layers[2].id.clone();
    app.update_layer(
        &project_id,
        &hidden_id,
        LayerPatch {
            name: None,
            visible: Some(false),
            opacity: Some(0.5),
            blend_mode: Some(BlendMode::Screen),
            adjustment: None,
            locked: None,
        },
        "gui",
    )
    .expect("hidden layer updated");

    app.apply_crop(
        &project_id,
        Some(CropRect {
            x: 4,
            y: 4,
            width: 32,
            height: 24,
            rotation_deg: 0.0,
        }),
        "gui",
    )
    .expect("crop applied");

    let psd_path = ws.path("app_exported.psd");
    let exported = app
        .export_project_psd(&project_id, psd_path.to_str().expect("utf8"))
        .expect("ShitateyaApp::export_project_psd succeeds");
    assert_eq!(exported.width, 32);
    assert_eq!(exported.height, 24);
    assert_eq!(exported.layer_count, 3);
    assert!(exported.byte_size > 128);
    assert!(psd_path.is_file());

    // Roundtrip back via ShitateyaApp::import_psd into a clean project
    let target = app
        .create_project(
            "PSD Reimport Check".to_string(),
            CanvasSpec {
                width: 32,
                height: 24,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("target project created");
    let reimported = app
        .import_psd(&target.document.id, psd_path.to_str().expect("utf8"), "gui")
        .expect("exported PSD re-imports cleanly");

    assert_eq!(reimported.document.layers.len(), 3);
    assert_eq!(reimported.document.layers[0].name, "背景空");
    assert_eq!(reimported.document.layers[0].blend_mode, BlendMode::Normal);
    assert!(reimported.document.layers[0].visible);

    assert_eq!(reimported.document.layers[1].name, "乗算シェード");
    assert_eq!(
        reimported.document.layers[1].blend_mode,
        BlendMode::Multiply
    );
    assert!((reimported.document.layers[1].opacity - 0.65).abs() < 0.01);
    assert!(reimported.document.layers[1].visible);

    assert_eq!(reimported.document.layers[2].name, "非表示メモ");
    assert_eq!(reimported.document.layers[2].blend_mode, BlendMode::Screen);
    assert!((reimported.document.layers[2].opacity - 0.5).abs() < 0.01);
    assert!(!reimported.document.layers[2].visible);
}

#[test]
fn scenario_psd_adobe_spec_visibility_flags_export_binary_and_reimport_roundtrip() {
    let ws = TempDir::new("adobe_visibility_flags");
    let app = ShitateyaApp::with_in_memory_presets();

    // 1. Export 2 visible layers + 1 hidden layer and verify raw Adobe PSD Layer Record `flags`
    //    bytes directly: (flags & 0x02) == 0 for visible, (flags & 0x02) == 0x02 for hidden.
    let base_png = ws.path("visible_base.png");
    let accent_png = ws.path("visible_accent.png");
    let hidden_png = ws.path("hidden_guide.png");
    save_png(
        &base_png,
        &RgbaImage::from_pixel(32, 24, Rgba([40, 110, 200, 255])),
    );
    save_png(
        &accent_png,
        &RgbaImage::from_pixel(32, 24, Rgba([220, 160, 60, 220])),
    );
    save_png(
        &hidden_png,
        &RgbaImage::from_pixel(32, 24, Rgba([230, 50, 140, 255])),
    );

    let created = app
        .create_project(
            "PSD Flags Spec Check".to_string(),
            CanvasSpec {
                width: 32,
                height: 24,
                fps: 30,
                background_hex: "#121418".to_string(),
            },
            "gui",
        )
        .expect("project created");
    let project_id = created.document.id;

    app.add_layer(
        &project_id,
        "表示ベース".to_string(),
        LayerKind::Image,
        Some(base_png.to_string_lossy().to_string()),
        "gui",
    )
    .expect("visible layer 1 added");

    app.add_layer(
        &project_id,
        "表示アクセント".to_string(),
        LayerKind::Image,
        Some(accent_png.to_string_lossy().to_string()),
        "gui",
    )
    .expect("visible layer 2 added");

    let snap = app
        .add_layer(
            &project_id,
            "非表示ガイド".to_string(),
            LayerKind::Image,
            Some(hidden_png.to_string_lossy().to_string()),
            "gui",
        )
        .expect("hidden layer added");
    let hidden_id = snap.document.layers[2].id.clone();
    app.update_layer(
        &project_id,
        &hidden_id,
        LayerPatch {
            name: None,
            visible: Some(false),
            opacity: None,
            blend_mode: None,
            adjustment: None,
            locked: None,
        },
        "gui",
    )
    .expect("hidden layer toggled off");

    let exported_psd_path = ws.path("adobe_flags_export.psd");
    let export_result = app
        .export_project_psd(&project_id, exported_psd_path.to_str().expect("utf8"))
        .expect("PSD export should succeed");
    assert_eq!(export_result.layer_count, 3);

    let exported_bytes = fs::read(&exported_psd_path).expect("read exported PSD bytes");
    let raw_flags = read_raw_psd_layer_flags(&exported_bytes);
    assert_eq!(raw_flags.len(), 3);
    assert_eq!(
        raw_flags[0] & 0x02,
        0x00,
        "visible layer 1 must have bit 1 cleared (0x00)"
    );
    assert_eq!(
        raw_flags[1] & 0x02,
        0x00,
        "visible layer 2 must have bit 1 cleared (0x00)"
    );
    assert_eq!(
        raw_flags[2] & 0x02,
        0x02,
        "hidden layer 3 must have bit 1 set (0x02)"
    );

    // 2. Re-import the Adobe-spec PSD into Shitateya and verify 2 visible + 1 hidden restored
    let reimport_project = app
        .create_project(
            "PSD Flags Reimport".to_string(),
            CanvasSpec {
                width: 32,
                height: 24,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("reimport target project created");
    let reimported = app
        .import_psd(
            &reimport_project.document.id,
            exported_psd_path.to_str().expect("utf8"),
            "gui",
        )
        .expect("Adobe-spec PSD should re-import cleanly");
    assert_eq!(reimported.document.layers.len(), 3);
    assert_eq!(reimported.document.layers[0].name, "表示ベース");
    assert!(reimported.document.layers[0].visible);
    assert_eq!(reimported.document.layers[1].name, "表示アクセント");
    assert!(reimported.document.layers[1].visible);
    assert_eq!(reimported.document.layers[2].name, "非表示ガイド");
    assert!(!reimported.document.layers[2].visible);

    // 3. Import an external Photoshop-style PSD carrying extra flag bits (bit 0 / bit 3)
    //    and a folder group divider (`lsct`) to confirm non-divider alignment and bit-1 parsing.
    let external_psd_path = ws.path("photoshop_external_with_group.psd");
    let external_psd_bytes = build_external_photoshop_psd_with_group();
    fs::write(&external_psd_path, &external_psd_bytes).expect("write external PSD fixture");

    let ext_project = app
        .create_project(
            "External PSD Flags".to_string(),
            CanvasSpec {
                width: 8,
                height: 8,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("external target project created");
    let ext_imported = app
        .import_psd(
            &ext_project.document.id,
            external_psd_path.to_str().expect("utf8"),
            "gui",
        )
        .expect("external Photoshop PSD with group should import cleanly");
    assert_eq!(ext_imported.document.layers.len(), 3);
    assert_eq!(ext_imported.document.layers[0].name, "PS Visible Base");
    assert!(ext_imported.document.layers[0].visible);
    assert_eq!(ext_imported.document.layers[1].name, "PS Hidden In Group");
    assert!(!ext_imported.document.layers[1].visible);
    assert_eq!(ext_imported.document.layers[2].name, "PS Visible Top");
    assert!(ext_imported.document.layers[2].visible);
}

fn build_external_photoshop_psd_with_group() -> Vec<u8> {
    let (width, height) = (8u32, 8u32);
    let pixel_count = (width * height) as usize;
    let channel_len = (2 + pixel_count) as u32;

    // 5 raw records bottom-to-top:
    // 0: visible base (flags=0x08 -> bit 3 set, bit 1 clear => visible)
    // 1: group end divider (`lsct` = 3, BoundingSection)
    // 2: hidden layer inside group (flags=0x0A -> bit 3 set, bit 1 set => hidden)
    // 3: group start divider (`lsct` = 1, OpenFolder)
    // 4: visible top layer (flags=0x09 -> bit 0 + bit 3 set, bit 1 clear => visible)
    struct RawRecord<'a> {
        name: &'a str,
        flags: u8,
        divider: Option<i32>,
        rgba: [u8; 4],
    }

    let records = [
        RawRecord {
            name: "PS Visible Base",
            flags: 0x08,
            divider: None,
            rgba: [50, 90, 180, 255],
        },
        RawRecord {
            name: "</Layer group>",
            flags: 0x1A,
            divider: Some(3),
            rgba: [0, 0, 0, 0],
        },
        RawRecord {
            name: "PS Hidden In Group",
            flags: 0x0A,
            divider: None,
            rgba: [220, 40, 120, 255],
        },
        RawRecord {
            name: "Adjustments Group",
            flags: 0x18,
            divider: Some(1),
            rgba: [0, 0, 0, 0],
        },
        RawRecord {
            name: "PS Visible Top",
            flags: 0x09,
            divider: None,
            rgba: [200, 190, 60, 255],
        },
    ];

    let mut out = Vec::new();
    // 1. File Header
    out.extend_from_slice(b"8BPS");
    out.extend_from_slice(&1u16.to_be_bytes());
    out.extend_from_slice(&[0u8; 6]);
    out.extend_from_slice(&4u16.to_be_bytes());
    out.extend_from_slice(&height.to_be_bytes());
    out.extend_from_slice(&width.to_be_bytes());
    out.extend_from_slice(&8u16.to_be_bytes());
    out.extend_from_slice(&3u16.to_be_bytes());
    // 2. Color Mode Data (empty)
    out.extend_from_slice(&0u32.to_be_bytes());
    // 3. Image Resources (empty)
    out.extend_from_slice(&0u32.to_be_bytes());

    // 4. Layer and Mask Information
    let mut layer_info = Vec::new();
    layer_info.extend_from_slice(&(-(records.len() as i16)).to_be_bytes());

    for rec in &records {
        let is_divider = rec.divider.is_some();
        let (bottom, right, chan_len) = if is_divider {
            (0i32, 0i32, 2u32)
        } else {
            (height as i32, width as i32, channel_len)
        };
        layer_info.extend_from_slice(&0i32.to_be_bytes());
        layer_info.extend_from_slice(&0i32.to_be_bytes());
        layer_info.extend_from_slice(&bottom.to_be_bytes());
        layer_info.extend_from_slice(&right.to_be_bytes());
        layer_info.extend_from_slice(&4u16.to_be_bytes());
        for channel_id in [-1i16, 0, 1, 2] {
            layer_info.extend_from_slice(&channel_id.to_be_bytes());
            layer_info.extend_from_slice(&chan_len.to_be_bytes());
        }
        layer_info.extend_from_slice(b"8BIM");
        layer_info.extend_from_slice(b"norm");
        layer_info.push(255);
        layer_info.push(0);
        layer_info.push(rec.flags);
        layer_info.push(0);

        let name_bytes = rec.name.as_bytes();
        let padded_name_len = ((1 + name_bytes.len()) + 3) & !3;
        let name_pad = padded_name_len - (1 + name_bytes.len());
        let mut extra = Vec::new();
        extra.extend_from_slice(&0u32.to_be_bytes()); // layer mask
        extra.extend_from_slice(&0u32.to_be_bytes()); // blending ranges
        extra.push(name_bytes.len() as u8);
        extra.extend_from_slice(name_bytes);
        extra.extend(std::iter::repeat_n(0u8, name_pad));
        if let Some(divider_type) = rec.divider {
            extra.extend_from_slice(b"8BIM");
            extra.extend_from_slice(b"lsct");
            extra.extend_from_slice(&4u32.to_be_bytes());
            extra.extend_from_slice(&divider_type.to_be_bytes());
        }
        layer_info.extend_from_slice(&(extra.len() as u32).to_be_bytes());
        layer_info.extend_from_slice(&extra);
    }

    for rec in &records {
        let count = if rec.divider.is_some() {
            0
        } else {
            pixel_count
        };
        let channels = [rec.rgba[3], rec.rgba[0], rec.rgba[1], rec.rgba[2]];
        for ch_val in channels {
            layer_info.extend_from_slice(&0u16.to_be_bytes());
            layer_info.extend(std::iter::repeat_n(ch_val, count));
        }
    }

    if layer_info.len() % 2 != 0 {
        layer_info.push(0);
    }
    let mut layer_and_mask = Vec::new();
    layer_and_mask.extend_from_slice(&(layer_info.len() as u32).to_be_bytes());
    layer_and_mask.extend_from_slice(&layer_info);
    layer_and_mask.extend_from_slice(&0u32.to_be_bytes());
    out.extend_from_slice(&(layer_and_mask.len() as u32).to_be_bytes());
    out.extend_from_slice(&layer_and_mask);

    // 5. Image Data Section (flattened composite)
    out.extend_from_slice(&0u16.to_be_bytes());
    for ch_val in [200u8, 190, 60, 255] {
        out.extend(std::iter::repeat_n(ch_val, pixel_count));
    }

    out
}
