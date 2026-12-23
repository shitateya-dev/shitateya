use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use psd::Psd;
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::application::flows::LayerPatch;
use shitateya_core::features::project::domain::{
    BlendMode, BrushStrokeMode, CanvasSpec, ColorAdjustment, HslAdjustment, HslBandAdjustment,
    LayerBrushStroke, LayerKind, LevelsAdjustment, LevelsChannel,
};
use shitateya_core::features::render::domain::{
    apply_hsl_srgb, apply_levels_srgb, psd_blend_mode_key, ImageExportFormat, RenderBlendMode,
    RenderHslAdjustment, RenderLevelsAdjustment,
};

static SCENARIO_DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_photo_adj_blend_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp dir should be created");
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
        .expect("PNG bytes should decode")
        .to_rgba8()
}

fn read_raw_psd_blend_keys(bytes: &[u8]) -> Vec<[u8; 4]> {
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
    pos += 26;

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
    let mut keys = Vec::with_capacity(layer_count);

    for _ in 0..layer_count {
        pos += 16; // top, left, bottom, right
        let channel_count = usize::from(read_u16(bytes, &mut pos));
        pos += channel_count * 6;
        assert_eq!(&bytes[pos..pos + 4], b"8BIM", "blend mode signature");
        pos += 4;
        let key: [u8; 4] = bytes[pos..pos + 4]
            .try_into()
            .expect("4-byte blend mode key");
        pos += 4;
        pos += 4; // opacity, clipping, flags, filler
        let extra_len = read_u32(bytes, &mut pos) as usize;
        pos += extra_len;
        keys.push(key);
    }

    keys
}

fn rec601_luma(px: Rgba<u8>) -> f32 {
    (0.3 * f32::from(px[0]) + 0.59 * f32::from(px[1]) + 0.11 * f32::from(px[2])) / 255.0
}

#[test]
fn scenario_adjustment_layer_grades_only_layers_below_and_restores_when_hidden() {
    let ws = TempDir::new("adjustment_layer");
    let app = ShitateyaApp::new();
    let (width, height) = (64, 48);

    // Bottom photo: left half cool steel-blue, right half warm terracotta.
    let photo_path = ws.path("base_photo.png");
    let mut photo_img = RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let px = if x < width / 2 {
                Rgba([80, 120, 160, 255])
            } else {
                Rgba([180, 70, 50, 255])
            };
            photo_img.put_pixel(x, y, px);
        }
    }
    save_png(&photo_path, &photo_img);

    // Top badge layer placed ABOVE the adjustment layer: opaque cyan in bottom-right corner only.
    let badge_path = ws.path("top_badge.png");
    let mut badge_img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    for y in (height - 16)..height {
        for x in (width - 16)..width {
            badge_img.put_pixel(x, y, Rgba([20, 220, 230, 255]));
        }
    }
    save_png(&badge_path, &badge_img);

    let created = app
        .create_project(
            "Adjustment Layer Scenario".to_string(),
            CanvasSpec {
                width,
                height,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("project created");
    let project_id = created.document.id.clone();

    let snap_photo = app
        .add_layer(
            &project_id,
            "Base Photo".to_string(),
            LayerKind::Image,
            Some(photo_path.to_string_lossy().into_owned()),
            "gui",
        )
        .expect("base photo added");
    let snap_badge = app
        .add_layer(
            &project_id,
            "Top Watermark".to_string(),
            LayerKind::Image,
            Some(badge_path.to_string_lossy().into_owned()),
            "gui",
        )
        .expect("top badge added");
    let photo_id = snap_photo.document.layers[0].id.clone();
    let badge_id = snap_badge.document.layers[1].id.clone();

    // Baseline render without any adjustment layer
    let baseline_png = decode_png(
        &app.render_project_preview(&project_id)
            .expect("baseline preview")
            .bytes,
    );
    assert_eq!(*baseline_png.get_pixel(10, 10), Rgba([80, 120, 160, 255]));
    assert_eq!(*baseline_png.get_pixel(50, 10), Rgba([180, 70, 50, 255]));
    assert_eq!(*baseline_png.get_pixel(56, 40), Rgba([20, 220, 230, 255]));

    // Insert a neutral Adjustment layer BETWEEN Base Photo and Top Watermark.
    let snap_adj = app
        .add_layer(
            &project_id,
            "Grade Adjustment".to_string(),
            LayerKind::Adjustment,
            None,
            "gui",
        )
        .expect("adjustment layer added");
    let adj_id = snap_adj.document.layers[2].id.clone();
    app.reorder_layers(
        &project_id,
        &[photo_id.clone(), adj_id.clone(), badge_id.clone()],
        "gui",
    )
    .expect("adjustment placed between base photo and top badge");

    // 1. Neutral Adjustment layer must NOT paint a color_card; pixels stay identical to baseline!
    let neutral_png = decode_png(
        &app.render_project_preview(&project_id)
            .expect("neutral adjustment preview")
            .bytes,
    );
    assert_eq!(
        neutral_png.as_raw(),
        baseline_png.as_raw(),
        "neutral adjustment layer must pass through underlying pixels without drawing a color card"
    );

    // 2. Apply exposure + levels + HSL on the adjustment layer -> grades ONLY layers below!
    let layer_grade = ColorAdjustment {
        exposure: 0.9,
        levels: Some(LevelsAdjustment::rgb_only(10.0, 1.25, 240.0, 0.0, 255.0)),
        hsl: Some(HslAdjustment::master_only(15.0, 20.0, 5.0)),
        ..ColorAdjustment::default()
    };
    app.update_layer(
        &project_id,
        &adj_id,
        LayerPatch {
            name: None,
            visible: None,
            opacity: Some(1.0),
            blend_mode: None,
            adjustment: Some(layer_grade.clone()),
            locked: None,
        },
        "gui",
    )
    .expect("adjustment layer grade updated");

    let graded_png = decode_png(
        &app.render_project_preview(&project_id)
            .expect("graded adjustment preview")
            .bytes,
    );
    let graded_left = *graded_png.get_pixel(10, 10);
    let graded_right = *graded_png.get_pixel(50, 10);
    let graded_badge = *graded_png.get_pixel(56, 40);

    assert!(
        graded_left[0] > 100 && graded_left[2] > 200,
        "left photo half below adjustment layer should brighten significantly, got {graded_left:?}"
    );
    assert!(
        graded_right[0] > 220,
        "right photo half below adjustment layer should brighten significantly, got {graded_right:?}"
    );
    assert_eq!(
        graded_badge,
        Rgba([20, 220, 230, 255]),
        "layer ABOVE the adjustment layer must remain 100% unaffected"
    );

    // 3. Adjustment layer opacity=0.5 blends halfway between ungraded and fully graded pixels.
    app.update_layer(
        &project_id,
        &adj_id,
        LayerPatch {
            name: None,
            visible: None,
            opacity: Some(0.5),
            blend_mode: None,
            adjustment: None,
            locked: None,
        },
        "gui",
    )
    .expect("adjustment opacity set to 0.5");

    let half_png = decode_png(
        &app.render_project_preview(&project_id)
            .expect("half opacity adjustment preview")
            .bytes,
    );
    let half_left = *half_png.get_pixel(10, 10);
    assert!(
        half_left[2] > baseline_png.get_pixel(10, 10)[2] && half_left[2] < graded_left[2],
        "50% opacity should sit strictly between baseline ({:?}) and 100% grade ({graded_left:?}), got {half_left:?}",
        baseline_png.get_pixel(10, 10)
    );

    // 4. MaskHide brush stroke on the adjustment layer restores the masked spot back to original!
    app.update_layer(
        &project_id,
        &adj_id,
        LayerPatch {
            name: None,
            visible: None,
            opacity: Some(1.0),
            blend_mode: None,
            adjustment: None,
            locked: None,
        },
        "gui",
    )
    .expect("opacity restored to 1.0");
    app.append_layer_brush_stroke(
        &project_id,
        &adj_id,
        LayerBrushStroke {
            id: "mask_hide_left".to_string(),
            mode: BrushStrokeMode::MaskHide,
            color_hex: "#000000".to_string(),
            radius_px: 10.0,
            hardness: 1.0,
            opacity: 1.0,
            points: vec![(10.0, 10.0)],
            selection: None,
        },
        "gui",
    )
    .expect("mask hide stroke applied to adjustment layer");

    let masked_png = decode_png(
        &app.render_project_preview(&project_id)
            .expect("masked adjustment preview")
            .bytes,
    );
    assert_eq!(
        *masked_png.get_pixel(10, 10),
        *baseline_png.get_pixel(10, 10),
        "masked-out pixel on adjustment layer must remain identical to original photo"
    );
    assert_eq!(
        *masked_png.get_pixel(50, 10),
        graded_right,
        "unmasked pixel on adjustment layer must remain graded"
    );

    // 5. PSD export must match PNG preview 1:1 with no color_card on the adjustment layer.
    let psd_path = ws.path("adjustment_scene.psd");
    let psd_res = app
        .export_project_psd(&project_id, &psd_path.to_string_lossy())
        .expect("PSD export should succeed");
    assert_eq!(psd_res.layer_count, 3);
    let psd_bytes = fs::read(&psd_path).expect("PSD file readable");
    let parsed_psd = Psd::from_bytes(&psd_bytes).expect("PSD parses cleanly");
    assert_eq!(
        parsed_psd.rgba(),
        *masked_png.as_raw(),
        "PSD flattened composite must match PNG preview 1:1"
    );

    // 6. Persist to .sht and reopen -> adjustment layer's levels/hsl survive intact.
    let sht_path = ws.path("adjustment_scene.sht");
    app.save_project_to_path(&project_id, &sht_path.to_string_lossy())
        .expect(".sht save should succeed");
    let reopened = app
        .open_project_from_path(&sht_path.to_string_lossy(), "gui")
        .expect(".sht open should succeed");
    let reopened_adj = reopened
        .document
        .layers
        .iter()
        .find(|l| l.kind == LayerKind::Adjustment)
        .expect("reopened project keeps adjustment layer");
    assert_eq!(reopened_adj.adjustment, layer_grade);

    // 7. Hiding the adjustment layer restores the original photo + top badge pixel-for-pixel!
    app.update_layer(
        &project_id,
        &adj_id,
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
    .expect("adjustment hidden");
    let hidden_png = decode_png(
        &app.render_project_preview(&project_id)
            .expect("hidden adjustment preview")
            .bytes,
    );
    assert_eq!(
        hidden_png.as_raw(),
        baseline_png.as_raw(),
        "hiding the adjustment layer must restore original photo pixel-for-pixel"
    );
}

#[test]
fn scenario_all_photoshop_blend_modes_composite_distinctly_and_export_exact_psd_keys() {
    let ws = TempDir::new("blend_modes");
    let app = ShitateyaApp::new();
    let (width, height) = (32, 32);

    // Rich contrasting base (bright cool sky blue) and top (warm sunlit coral) so all 18 blend modes
    // diverge cleanly without clipping both ColorBurn and LinearBurn to black.
    let base_rgba = Rgba([165, 205, 235, 255]);
    let top_rgba = Rgba([235, 150, 95, 255]);
    let base_path = ws.path("base.png");
    let top_path = ws.path("top.png");
    save_png(&base_path, &RgbaImage::from_pixel(width, height, base_rgba));
    save_png(&top_path, &RgbaImage::from_pixel(width, height, top_rgba));
    let base_str = base_path.to_string_lossy().into_owned();
    let top_str = top_path.to_string_lossy().into_owned();

    let all_modes: &[(BlendMode, RenderBlendMode, &[u8; 4])] = &[
        (BlendMode::Normal, RenderBlendMode::Normal, b"norm"),
        (BlendMode::Multiply, RenderBlendMode::Multiply, b"mul "),
        (BlendMode::Screen, RenderBlendMode::Screen, b"scrn"),
        (BlendMode::Overlay, RenderBlendMode::Overlay, b"over"),
        (BlendMode::Darken, RenderBlendMode::Darken, b"dark"),
        (BlendMode::Lighten, RenderBlendMode::Lighten, b"lite"),
        (BlendMode::SoftLight, RenderBlendMode::SoftLight, b"sLit"),
        (BlendMode::HardLight, RenderBlendMode::HardLight, b"hLit"),
        (BlendMode::ColorDodge, RenderBlendMode::ColorDodge, b"div "),
        (BlendMode::ColorBurn, RenderBlendMode::ColorBurn, b"idiv"),
        (
            BlendMode::LinearDodge,
            RenderBlendMode::LinearDodge,
            b"lddg",
        ),
        (BlendMode::LinearBurn, RenderBlendMode::LinearBurn, b"lbrn"),
        (BlendMode::Difference, RenderBlendMode::Difference, b"diff"),
        (BlendMode::Exclusion, RenderBlendMode::Exclusion, b"smud"),
        (BlendMode::Hue, RenderBlendMode::Hue, b"hue "),
        (BlendMode::Saturation, RenderBlendMode::Saturation, b"sat "),
        (BlendMode::Color, RenderBlendMode::Color, b"colr"),
        (BlendMode::Luminosity, RenderBlendMode::Luminosity, b"lum "),
    ];

    // 1. Evaluate each mode individually over the base photo and verify mathematical properties.
    let mut rendered_pixels = std::collections::HashMap::new();
    for &(mode, render_mode, expected_psd_key) in all_modes {
        assert_eq!(psd_blend_mode_key(render_mode), expected_psd_key);

        let proj = app
            .create_project(
                format!("Blend {mode:?}"),
                CanvasSpec {
                    width,
                    height,
                    fps: 30,
                    background_hex: "#000000".to_string(),
                },
                "gui",
            )
            .expect("project created");
        let pid = proj.document.id.clone();

        app.add_layer(
            &pid,
            "Base".to_string(),
            LayerKind::Image,
            Some(base_str.clone()),
            "gui",
        )
        .expect("base layer added");
        let with_top = app
            .add_layer(
                &pid,
                format!("Top {mode:?}"),
                LayerKind::Image,
                Some(top_str.clone()),
                "gui",
            )
            .expect("top layer added");
        let top_id = with_top.document.layers[1].id.clone();
        app.update_layer(
            &pid,
            &top_id,
            LayerPatch {
                name: None,
                visible: None,
                opacity: Some(1.0),
                blend_mode: Some(mode),
                adjustment: None,
                locked: None,
            },
            "gui",
        )
        .expect("blend mode updated");

        let img = decode_png(
            &app.render_project_preview(&pid)
                .expect("preview rendered")
                .bytes,
        );
        let px = *img.get_pixel(width / 2, height / 2);
        assert_eq!(px[3], 255, "opaque composited pixel for {mode:?}");
        rendered_pixels.insert(format!("{mode:?}"), px);
    }

    // Separable mathematical invariants
    let p_mul = rendered_pixels["Multiply"];
    let p_scrn = rendered_pixels["Screen"];
    let p_soft = rendered_pixels["SoftLight"];
    let p_hard = rendered_pixels["HardLight"];
    let p_dodge = rendered_pixels["ColorDodge"];
    let p_burn = rendered_pixels["ColorBurn"];
    let p_lddg = rendered_pixels["LinearDodge"];
    let p_lbrn = rendered_pixels["LinearBurn"];
    let p_diff = rendered_pixels["Difference"];
    let p_excl = rendered_pixels["Exclusion"];

    assert_ne!(p_soft, p_hard, "SoftLight and HardLight must differ");
    assert!(
        p_dodge[0] > base_rgba[0] && p_dodge[1] > base_rgba[1],
        "ColorDodge should brighten channels above base: {p_dodge:?}"
    );
    assert!(
        p_burn[2] < base_rgba[2],
        "ColorBurn should darken blue channel below base: {p_burn:?}"
    );
    assert!(
        p_lddg[0] >= p_scrn[0] && p_lddg[1] >= p_scrn[1],
        "LinearDodge (Add) must be at least as bright as Screen: lddg={p_lddg:?}, scrn={p_scrn:?}"
    );
    assert!(
        p_lbrn[0] <= p_mul[0] && p_lbrn[1] <= p_mul[1] && p_lbrn[2] <= p_mul[2],
        "LinearBurn must be at least as dark as Multiply: lbrn={p_lbrn:?}, mul={p_mul:?}"
    );
    assert_ne!(p_diff, p_excl, "Difference and Exclusion must differ");

    // Non-separable W3C Rec.601 luminance & hue invariants
    let base_luma = rec601_luma(base_rgba);
    let top_luma = rec601_luma(top_rgba);
    let p_hue = rendered_pixels["Hue"];
    let p_sat = rendered_pixels["Saturation"];
    let p_colr = rendered_pixels["Color"];
    let p_lum = rendered_pixels["Luminosity"];

    assert!(
        (rec601_luma(p_hue) - base_luma).abs() <= 0.02,
        "Hue mode must preserve base luminance: base={base_luma:.3}, hue={:.3}",
        rec601_luma(p_hue)
    );
    assert!(
        p_hue[0] > p_hue[2],
        "Hue mode should transfer warm red hue from top layer: {p_hue:?}"
    );
    assert!(
        (rec601_luma(p_sat) - base_luma).abs() <= 0.02,
        "Saturation mode must preserve base luminance"
    );
    assert!(
        p_sat[2] > p_sat[0],
        "Saturation mode must preserve cool blue hue of base layer: {p_sat:?}"
    );
    assert!(
        (rec601_luma(p_colr) - base_luma).abs() <= 0.02,
        "Color mode must preserve base luminance"
    );
    assert!(
        p_colr[0] > p_colr[2],
        "Color mode should transfer warm red hue & saturation from top layer: {p_colr:?}"
    );
    assert!(
        (rec601_luma(p_lum) - top_luma).abs() <= 0.02,
        "Luminosity mode must transfer top luminance: top={top_luma:.3}, lum={:.3}",
        rec601_luma(p_lum)
    );
    assert!(
        p_lum[2] > p_lum[0],
        "Luminosity mode must preserve cool blue hue of base layer: {p_lum:?}"
    );

    // Every single one of the 12 newly added blend modes must produce a distinct output pixel!
    let new_mode_names = [
        "SoftLight",
        "HardLight",
        "ColorDodge",
        "ColorBurn",
        "LinearDodge",
        "LinearBurn",
        "Difference",
        "Exclusion",
        "Hue",
        "Saturation",
        "Color",
        "Luminosity",
    ];
    let unique_new_outputs: std::collections::HashSet<Rgba<u8>> = new_mode_names
        .iter()
        .map(|name| rendered_pixels[*name])
        .collect();
    assert_eq!(
        unique_new_outputs.len(),
        new_mode_names.len(),
        "all 12 newly added blend modes must produce distinct composited pixels: {rendered_pixels:?}"
    );

    // 2. Export a single multi-layer PSD containing all 18 blend modes and verify exact 4-byte PSD keys
    //    AND full round-trip through `psd::Psd::from_bytes` + `ShitateyaApp::import_psd`.
    let multi = app
        .create_project(
            "All 18 Blend Modes PSD".to_string(),
            CanvasSpec {
                width,
                height,
                fps: 30,
                background_hex: "#101216".to_string(),
            },
            "gui",
        )
        .expect("multi-layer project created");
    let multi_id = multi.document.id.clone();

    for &(mode, _, _) in all_modes {
        let added = app
            .add_layer(
                &multi_id,
                format!("Mode_{mode:?}"),
                LayerKind::Image,
                Some(top_str.clone()),
                "gui",
            )
            .expect("mode layer added");
        let lid = added
            .document
            .layers
            .last()
            .expect("layer exists")
            .id
            .clone();
        app.update_layer(
            &multi_id,
            &lid,
            LayerPatch {
                name: None,
                visible: Some(true),
                opacity: Some(0.8),
                blend_mode: Some(mode),
                adjustment: None,
                locked: None,
            },
            "gui",
        )
        .expect("layer mode assigned");
    }

    let psd_path = ws.path("all_18_blend_modes.psd");
    let psd_res = app
        .export_project_psd(&multi_id, &psd_path.to_string_lossy())
        .expect("18-layer PSD export succeeded");
    assert_eq!(psd_res.layer_count, 18);

    let psd_bytes = fs::read(&psd_path).expect("PSD bytes read");
    let raw_keys = read_raw_psd_blend_keys(&psd_bytes);
    let expected_keys: Vec<[u8; 4]> = all_modes.iter().map(|&(_, _, key)| *key).collect();
    assert_eq!(
        raw_keys, expected_keys,
        "PSD Layer Records must contain exact Adobe 4-byte blend signatures for all 18 modes"
    );

    // Round-trip through Shitateya's PSD importer -> every single one of the 18 BlendModes must survive!
    let reimport_proj = app
        .create_project(
            "Reimport 18 Modes".to_string(),
            CanvasSpec {
                width,
                height,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("reimport project created");
    let imported = app
        .import_psd(
            &reimport_proj.document.id,
            &psd_path.to_string_lossy(),
            "gui",
        )
        .expect("PSD with all 18 blend modes imports cleanly");
    let imported_modes: Vec<BlendMode> = imported
        .document
        .layers
        .iter()
        .map(|l| l.blend_mode)
        .collect();
    let expected_modes: Vec<BlendMode> = all_modes.iter().map(|&(m, _, _)| m).collect();
    assert_eq!(
        imported_modes, expected_modes,
        "all 18 blend modes must round-trip faithfully through PSD export and import"
    );
}

#[test]
fn scenario_levels_and_hsl_adjustments_deterministically_grade_exported_png() {
    let ws = TempDir::new("levels_hsl");
    let app = ShitateyaApp::new();
    let (width, height) = (50, 20);

    // 5 vertical 10px bands:
    // Band 0 (x 0..10):  dark gray  [40, 40, 40]
    // Band 1 (x 10..20): mid gray   [128, 128, 128]
    // Band 2 (x 20..30): bright gray[215, 215, 215]
    // Band 3 (x 30..40): vivid red  [220, 40, 40]
    // Band 4 (x 40..50): vivid blue [40, 80, 220]
    let chart_path = ws.path("color_chart.png");
    let mut chart = RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let px = match x / 10 {
                0 => Rgba([40, 40, 40, 255]),
                1 => Rgba([128, 128, 128, 255]),
                2 => Rgba([215, 215, 215, 255]),
                3 => Rgba([220, 40, 40, 255]),
                _ => Rgba([40, 80, 220, 255]),
            };
            chart.put_pixel(x, y, px);
        }
    }
    save_png(&chart_path, &chart);

    let proj = app
        .create_project(
            "Levels and HSL Chart".to_string(),
            CanvasSpec {
                width,
                height,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("project created");
    let pid = proj.document.id.clone();
    app.add_layer(
        &pid,
        "Color Chart".to_string(),
        LayerKind::Image,
        Some(chart_path.to_string_lossy().into_owned()),
        "gui",
    )
    .expect("chart layer added");

    // 1. Levels input black/white clipping + gamma lift
    let levels_clip = LevelsAdjustment::rgb_only(50.0, 1.5, 200.0, 0.0, 255.0);
    app.apply_master_adjustment(
        &pid,
        ColorAdjustment {
            levels: Some(levels_clip),
            ..ColorAdjustment::default()
        },
        "gui",
    )
    .expect("levels applied");

    let levels_png_path = ws.path("levels_export.png");
    app.export_project_image(
        &pid,
        &levels_png_path.to_string_lossy(),
        ImageExportFormat::Png,
    )
    .expect("levels PNG exported");
    let levels_img = image::open(&levels_png_path)
        .expect("levels PNG opens")
        .to_rgba8();

    // Band 0 (40 <= in_black=50) clips to pure black [0, 0, 0]
    assert_eq!(*levels_img.get_pixel(5, 10), Rgba([0, 0, 0, 255]));
    // Band 2 (215 >= in_white=200) clips to pure white [255, 255, 255]
    assert_eq!(*levels_img.get_pixel(25, 10), Rgba([255, 255, 255, 255]));
    // Band 1 (128) matches pure Levels formula within ±1 u8 quantization
    let expected_mid = apply_levels_srgb(
        [128.0 / 255.0; 3],
        &RenderLevelsAdjustment::rgb_only(50.0, 1.5, 200.0, 0.0, 255.0),
    );
    let expected_mid_u8 = (expected_mid[0] * 255.0).round() as i16;
    let actual_mid = *levels_img.get_pixel(15, 10);
    assert!(
        (i16::from(actual_mid[0]) - expected_mid_u8).abs() <= 1
            && actual_mid[0] > 150,
        "mid gray with gamma=1.5 should lift deterministically: expected≈{expected_mid_u8}, actual={actual_mid:?}"
    );

    // 2. Output black/white compression + per-channel Red gamma
    let levels_out = LevelsAdjustment {
        rgb: LevelsChannel {
            in_black: 0.0,
            gamma: 1.0,
            in_white: 255.0,
            out_black: 30.0,
            out_white: 220.0,
        },
        r: LevelsChannel {
            in_black: 0.0,
            gamma: 2.0,
            in_white: 255.0,
            out_black: 0.0,
            out_white: 255.0,
        },
        ..LevelsAdjustment::default()
    };
    app.apply_master_adjustment(
        &pid,
        ColorAdjustment {
            levels: Some(levels_out),
            ..ColorAdjustment::default()
        },
        "gui",
    )
    .expect("per-channel levels applied");
    let out_img = decode_png(
        &app.render_project_preview(&pid)
            .expect("out levels preview")
            .bytes,
    );
    let mid_red_boosted = *out_img.get_pixel(15, 10);
    assert!(
        mid_red_boosted[0] > mid_red_boosted[1] + 25 && mid_red_boosted[1] == mid_red_boosted[2],
        "per-channel Red gamma must boost only Red while leaving Green==Blue: {mid_red_boosted:?}"
    );

    // 3. Master HSL hue rotation (+120 deg shifts vivid Red -> vivid Green)
    let hsl_rotate = HslAdjustment::master_only(120.0, 0.0, 0.0);
    app.apply_master_adjustment(
        &pid,
        ColorAdjustment {
            hsl: Some(hsl_rotate),
            ..ColorAdjustment::default()
        },
        "gui",
    )
    .expect("master HSL hue rotation applied");

    let hsl_png_path = ws.path("hsl_rotate.png");
    app.export_project_image(
        &pid,
        &hsl_png_path.to_string_lossy(),
        ImageExportFormat::Png,
    )
    .expect("HSL PNG exported");
    let hsl_img = image::open(&hsl_png_path)
        .expect("HSL PNG opens")
        .to_rgba8();
    let rotated_red = *hsl_img.get_pixel(35, 10);
    let expected_rot = apply_hsl_srgb(
        [220.0 / 255.0, 40.0 / 255.0, 40.0 / 255.0],
        &RenderHslAdjustment::master_only(120.0, 0.0, 0.0),
    );
    assert!(
        rotated_red[1] > 200 && rotated_red[0] < 60 && rotated_red[2] < 60,
        "master hue +120 deg must rotate vivid Red into vivid Green: {rotated_red:?}"
    );
    assert!(
        (i16::from(rotated_red[1]) - (expected_rot[1] * 255.0).round() as i16).abs() <= 1,
        "exported PNG must match apply_hsl_srgb 1:1"
    );

    // 4. Selective 8-band HSL: desaturate ONLY Red band -> Red band turns gray while Blue stays intact!
    let selective_red_desat = HslAdjustment {
        red: HslBandAdjustment {
            hue: 0.0,
            saturation: -100.0,
            lightness: 0.0,
        },
        ..HslAdjustment::default()
    };
    app.apply_master_adjustment(
        &pid,
        ColorAdjustment {
            hsl: Some(selective_red_desat),
            ..ColorAdjustment::default()
        },
        "gui",
    )
    .expect("selective red HSL applied");
    let selective_img = decode_png(
        &app.render_project_preview(&pid)
            .expect("selective HSL preview")
            .bytes,
    );
    let muted_red = *selective_img.get_pixel(35, 10);
    let untouched_blue = *selective_img.get_pixel(45, 10);
    assert!(
        (i16::from(muted_red[0]) - i16::from(muted_red[1])).abs() <= 1
            && (i16::from(muted_red[1]) - i16::from(muted_red[2])).abs() <= 1,
        "selective red saturation=-100 must turn vivid red patch neutral gray: {muted_red:?}"
    );
    assert_eq!(
        untouched_blue,
        Rgba([40, 80, 220, 255]),
        "selective red adjustment must leave vivid blue patch completely untouched"
    );
}
