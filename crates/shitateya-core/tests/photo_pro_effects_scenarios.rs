use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::render::domain::{
    compute_rgb_histogram_from_rgba8, AlphaMaskSpec, ColorGradePreset, DecodedLayerImage,
    ImageExportFormat, LayerEffectSpec, LayerTransformSpec, ProLayerSpec, ProRenderRequest,
    RenderAdjustment, RenderError, RgbHistogram,
};

static SCENARIO_DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_photo_pro_{label}_{}_{seq}",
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

fn build_quadrant_image(width: u32, height: u32) -> RgbaImage {
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let px = match (x < width / 2, y < height / 2) {
                (true, true) => Rgba([220, 40, 40, 255]),  // Top-Left: Red
                (false, true) => Rgba([40, 200, 60, 255]), // Top-Right: Green
                (true, false) => Rgba([40, 80, 220, 255]), // Bottom-Left: Blue
                (false, false) => Rgba([230, 200, 40, 255]), // Bottom-Right: Yellow
            };
            img.put_pixel(x, y, px);
        }
    }
    img
}

fn base_layer(id: &str, source_path: Option<String>) -> ProLayerSpec {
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

#[test]
fn scenario_free_transform_rotation_scale_offset_and_flips() {
    let ws = TempDir::new("free_transform");
    let app = ShitateyaApp::new();
    let flows = app.render_flows();

    let quad_path = ws.path("quadrants.png");
    save_png(&quad_path, &build_quadrant_image(64, 64));
    let quad_path_str = quad_path.to_string_lossy().into_owned();

    // 1. 90-degree clockwise rotation: TL(Red) -> TR, TR(Green) -> BR, BR(Yellow) -> BL, BL(Blue) -> TL
    let mut rotated_layer = base_layer("quad_rot", Some(quad_path_str.clone()));
    rotated_layer.transform.rotation_deg = 90.0;
    let rotated_req = ProRenderRequest {
        project_id: "proj_transform".to_string(),
        revision: 1,
        width: 64,
        height: 64,
        background_hex: "#101214".to_string(),
        layers: vec![rotated_layer],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        crop: None,
    };

    let rotated_out = flows
        .render_pro_preview(&rotated_req)
        .expect("90-degree rotated preview should render");
    let rotated_img = decode_png(&rotated_out.preview.bytes);
    assert_histogram_totals(&rotated_out.histogram, 64 * 64);

    // Top-Right should now be Red
    let tr = rotated_img.get_pixel(48, 16).0;
    assert!(tr[0] > 200 && tr[1] < 60 && tr[2] < 60, "TR={tr:?}");
    // Bottom-Right should now be Green
    let br = rotated_img.get_pixel(48, 48).0;
    assert!(br[1] > 180 && br[0] < 60 && br[2] < 80, "BR={br:?}");
    // Bottom-Left should now be Yellow
    let bl = rotated_img.get_pixel(16, 48).0;
    assert!(bl[0] > 200 && bl[1] > 180 && bl[2] < 60, "BL={bl:?}");
    // Top-Left should now be Blue
    let tl = rotated_img.get_pixel(16, 16).0;
    assert!(tl[2] > 200 && tl[0] < 60 && tl[1] < 100, "TL={tl:?}");

    // 2. Scale 0.5x + translate (+16, -12) exposes studio background on far edges
    let mut scaled_layer = base_layer("quad_scale", Some(quad_path_str.clone()));
    scaled_layer.transform = LayerTransformSpec {
        offset_x: 16.0,
        offset_y: -12.0,
        scale_x: 0.5,
        scale_y: 0.5,
        rotation_deg: 0.0,
        flip_x: false,
        flip_y: false,
    };
    let scaled_req = ProRenderRequest {
        layers: vec![scaled_layer],
        ..rotated_req.clone()
    };
    let scaled_img = decode_png(
        &flows
            .render_pro_preview(&scaled_req)
            .expect("scaled+offset preview renders")
            .preview
            .bytes,
    );
    // Transformed layer occupies x in [32..64), y in [4..36)
    assert_eq!(
        scaled_img.get_pixel(8, 56).0,
        [0x10, 0x12, 0x14, 255],
        "far bottom-left should expose background after shrinking and translating"
    );
    let shifted_tl = scaled_img.get_pixel(40, 12).0;
    assert!(
        shifted_tl[0] > 200 && shifted_tl[1] < 60,
        "shifted layer top-left quadrant should be Red, got {shifted_tl:?}"
    );

    // 3. Horizontal + vertical flip mirrors TL(Red) into BR
    let mut flipped_layer = base_layer("quad_flip", Some(quad_path_str));
    flipped_layer.transform.flip_x = true;
    flipped_layer.transform.flip_y = true;
    let flipped_img = decode_png(
        &flows
            .render_pro_preview(&ProRenderRequest {
                layers: vec![flipped_layer],
                ..rotated_req
            })
            .expect("flipped preview renders")
            .preview
            .bytes,
    );
    let flipped_br = flipped_img.get_pixel(48, 48).0;
    assert!(
        flipped_br[0] > 200 && flipped_br[1] < 60 && flipped_br[2] < 60,
        "flip_x + flip_y should move Red from TL to BR, got {flipped_br:?}"
    );
}

#[test]
fn scenario_gaussian_blur_drop_shadow_stroke_border_and_rounded_mask() {
    let ws = TempDir::new("layer_effects");
    let app = ShitateyaApp::new();
    let flows = app.render_flows();

    // Part A: Separable Gaussian blur softens a crisp vertical step edge
    let mut step_img = RgbaImage::new(64, 32);
    for y in 0..32 {
        for x in 0..64 {
            let v = if x < 32 { 20 } else { 235 };
            step_img.put_pixel(x, y, Rgba([v, v, v, 255]));
        }
    }
    let step_path = ws.path("step_edge.png");
    save_png(&step_path, &step_img);

    let mut blur_layer = base_layer("blur_step", Some(step_path.to_string_lossy().into_owned()));
    blur_layer
        .effects
        .push(LayerEffectSpec::GaussianBlur { radius: 3.0 });

    let blurred_out = flows
        .render_pro_preview(&ProRenderRequest {
            project_id: "proj_blur".to_string(),
            revision: 1,
            width: 64,
            height: 32,
            background_hex: "#000000".to_string(),
            layers: vec![blur_layer],
            master_adjustment: RenderAdjustment::default(),
            master_preset: None,
            crop: None,
        })
        .expect("Gaussian blur renders");
    let blurred_img = decode_png(&blurred_out.preview.bytes);
    let far_left = blurred_img.get_pixel(2, 16).0[0];
    let left_of_edge = blurred_img.get_pixel(31, 16).0[0];
    let right_of_edge = blurred_img.get_pixel(32, 16).0[0];
    let far_right = blurred_img.get_pixel(61, 16).0[0];
    assert!(
        far_left < left_of_edge && left_of_edge < right_of_edge && right_of_edge < far_right,
        "Gaussian blur must create a monotonic smooth transition across the edge: {far_left}, {left_of_edge}, {right_of_edge}, {far_right}"
    );
    assert!(
        left_of_edge > 60 && right_of_edge < 210,
        "Edge pixels should be significantly blended by Gaussian kernel"
    );

    // Part B: RoundedMask + StrokeBorder + DropShadow on a centered 48x48 card over a 96x96 canvas
    let card_path = ws.path("card.png");
    let card_img = RgbaImage::from_pixel(48, 48, Rgba([245, 240, 225, 255]));
    save_png(&card_path, &card_img);

    let mut card_layer = base_layer("card", Some(card_path.to_string_lossy().into_owned()));
    card_layer.effects = vec![
        LayerEffectSpec::RoundedMask { radius_px: 12.0 },
        LayerEffectSpec::StrokeBorder {
            width_px: 3.0,
            color_hex: "#2563eb".to_string(),
            opacity: 1.0,
        },
        LayerEffectSpec::DropShadow {
            offset_x: 8.0,
            offset_y: 8.0,
            blur_radius: 4.0,
            color_hex: "#000000".to_string(),
            opacity: 0.85,
        },
    ];

    let card_out_path = ws.path("card_composite.png");
    let exported = flows
        .export_pro_image(
            &ProRenderRequest {
                project_id: "proj_card".to_string(),
                revision: 2,
                width: 96,
                height: 96,
                background_hex: "#e6e8ec".to_string(),
                layers: vec![card_layer],
                master_adjustment: RenderAdjustment::default(),
                master_preset: None,
                crop: None,
            },
            card_out_path.to_str().expect("utf8 path"),
            ImageExportFormat::Png,
        )
        .expect("Card with RoundedMask+StrokeBorder+DropShadow should export");

    assert_eq!((exported.export.width, exported.export.height), (96, 96));
    assert_histogram_totals(&exported.histogram, 96 * 96);

    let result_img = image::open(&card_out_path)
        .expect("exported PNG decodes")
        .to_rgba8();

    // Card sits at [24..72, 24..72].
    // 1. Far top-left background stays clean (#e6e8ec)
    assert_eq!(result_img.get_pixel(4, 4).0, [0xe6, 0xe8, 0xec, 255]);
    // 2. Top-left corner of card bounding box (24, 24) is clipped by RoundedMask (not card cream fill)
    let clipped_corner = result_img.get_pixel(24, 24).0;
    assert_eq!(
        clipped_corner,
        [0xe6, 0xe8, 0xec, 255],
        "RoundedMask must clip corner pixel (24,24) back to background"
    );
    // 3. Top center edge of card (48, 25) receives blue StrokeBorder (#2563eb)
    let stroke_px = result_img.get_pixel(48, 25).0;
    assert!(
        stroke_px[2] > 200 && stroke_px[0] < 80,
        "StrokeBorder should paint blue border at (48,25), got {stroke_px:?}"
    );
    // 4. Card interior center (48, 48) stays original warm cream fill
    let center_px = result_img.get_pixel(48, 48).0;
    assert_eq!(center_px, [245, 240, 225, 255]);
    // 5. Shadow region below-right of card (75, 50) and (50, 75) is measurably darkened by DropShadow
    let shadow_right = result_img.get_pixel(75, 50).0;
    let shadow_bottom = result_img.get_pixel(50, 75).0;
    assert!(
        shadow_right[0] < 160 && shadow_bottom[0] < 160,
        "DropShadow must darken background to the bottom-right: right={shadow_right:?}, bottom={shadow_bottom:?}"
    );
}

#[test]
fn scenario_alpha_and_luminance_masks_fade_two_photos_naturally() {
    let ws = TempDir::new("alpha_masks");
    let app = ShitateyaApp::new();
    let flows = app.render_flows();

    let bottom_path = ws.path("cool_sky.png");
    let top_path = ws.path("warm_sunset.png");
    save_png(
        &bottom_path,
        &RgbaImage::from_pixel(80, 40, Rgba([30, 90, 210, 255])),
    );
    save_png(
        &top_path,
        &RgbaImage::from_pixel(80, 40, Rgba([235, 110, 40, 255])),
    );

    let bottom_str = bottom_path.to_string_lossy().into_owned();
    let top_str = top_path.to_string_lossy().into_owned();

    // 1. LinearGradient mask fading left (opaque warm) -> right (transparent revealing cool blue)
    let mut grad_top = base_layer("top_grad", Some(top_str.clone()));
    grad_top
        .effects
        .push(LayerEffectSpec::AlphaMask(AlphaMaskSpec::LinearGradient {
            start_x: 0.0,
            start_y: 0.5,
            end_x: 1.0,
            end_y: 0.5,
            invert: false,
        }));

    let grad_img = decode_png(
        &flows
            .render_pro_preview(&ProRenderRequest {
                project_id: "proj_mask".to_string(),
                revision: 1,
                width: 80,
                height: 40,
                background_hex: "#000000".to_string(),
                layers: vec![base_layer("bottom", Some(bottom_str.clone())), grad_top],
                master_adjustment: RenderAdjustment::default(),
                master_preset: None,
                crop: None,
            })
            .expect("linear gradient mask renders")
            .preview
            .bytes,
    );
    let left_px = grad_img.get_pixel(2, 20).0;
    let mid_px = grad_img.get_pixel(40, 20).0;
    let right_px = grad_img.get_pixel(77, 20).0;
    assert!(
        left_px[0] > mid_px[0] && mid_px[0] > right_px[0],
        "Red channel should fade monotonically left->right: {left_px:?} -> {mid_px:?} -> {right_px:?}"
    );
    assert!(
        left_px[2] < mid_px[2] && mid_px[2] < right_px[2],
        "Blue channel should emerge monotonically left->right: {left_px:?} -> {mid_px:?} -> {right_px:?}"
    );

    // 2. RadialVignette mask keeps center warm and fades corners smoothly to cool blue
    let mut radial_top = base_layer("top_radial", Some(top_str.clone()));
    radial_top
        .effects
        .push(LayerEffectSpec::AlphaMask(AlphaMaskSpec::RadialVignette {
            center_x: 0.5,
            center_y: 0.5,
            inner_radius: 0.15,
            outer_radius: 0.48,
            invert: false,
        }));
    let radial_img = decode_png(
        &flows
            .render_pro_preview(&ProRenderRequest {
                project_id: "proj_mask".to_string(),
                revision: 2,
                width: 80,
                height: 40,
                background_hex: "#000000".to_string(),
                layers: vec![base_layer("bottom", Some(bottom_str.clone())), radial_top],
                master_adjustment: RenderAdjustment::default(),
                master_preset: None,
                crop: None,
            })
            .expect("radial vignette mask renders")
            .preview
            .bytes,
    );
    let radial_center = radial_img.get_pixel(40, 20).0;
    let radial_corner = radial_img.get_pixel(2, 2).0;
    assert!(radial_center[0] > 220 && radial_corner[2] > 190);

    // 3. Inverted feathered Rect mask punches a window showing bottom photo inside the rect
    let mut rect_top = base_layer("top_rect", Some(top_str.clone()));
    rect_top
        .effects
        .push(LayerEffectSpec::AlphaMask(AlphaMaskSpec::Rect {
            x: 0.25,
            y: 0.25,
            width: 0.50,
            height: 0.50,
            feather: 0.08,
            invert: true,
        }));
    let rect_img = decode_png(
        &flows
            .render_pro_preview(&ProRenderRequest {
                project_id: "proj_mask".to_string(),
                revision: 3,
                width: 80,
                height: 40,
                background_hex: "#000000".to_string(),
                layers: vec![base_layer("bottom", Some(bottom_str.clone())), rect_top],
                master_adjustment: RenderAdjustment::default(),
                master_preset: None,
                crop: None,
            })
            .expect("inverted rect mask renders")
            .preview
            .bytes,
    );
    assert!(rect_img.get_pixel(40, 20).0[2] > 190);
    assert!(rect_img.get_pixel(4, 4).0[0] > 220);

    // 4. Explicit LuminanceBuffer mask derived from a decoded grayscale ramp image
    let mut mask_rgba = Vec::with_capacity(80 * 40 * 4);
    for y in 0..40 {
        let luma = if y < 20 { 255u8 } else { 0u8 };
        for _x in 0..80 {
            mask_rgba.extend_from_slice(&[luma, luma, luma, 255]);
        }
    }
    let luma_mask = AlphaMaskSpec::from_decoded_luminance(
        &DecodedLayerImage {
            width: 80,
            height: 40,
            rgba8: mask_rgba,
        },
        false,
    )
    .expect("luminance mask builds");

    let mut luma_top = base_layer("top_luma", Some(top_str));
    luma_top.effects.push(LayerEffectSpec::AlphaMask(luma_mask));
    let luma_img = decode_png(
        &flows
            .render_pro_preview(&ProRenderRequest {
                project_id: "proj_mask".to_string(),
                revision: 4,
                width: 80,
                height: 40,
                background_hex: "#000000".to_string(),
                layers: vec![base_layer("bottom", Some(bottom_str)), luma_top],
                master_adjustment: RenderAdjustment::default(),
                master_preset: None,
                crop: None,
            })
            .expect("luminance buffer mask renders")
            .preview
            .bytes,
    );
    assert!(
        luma_img.get_pixel(40, 5).0[0] > 220,
        "bright mask half should keep warm top layer"
    );
    assert!(
        luma_img.get_pixel(40, 35).0[2] > 190,
        "dark mask half should reveal cool bottom layer"
    );
}

#[test]
fn scenario_color_grade_presets_real_256_bin_histogram_and_multi_format_export() {
    let ws = TempDir::new("presets_histogram");
    let app = ShitateyaApp::new();
    let flows = app.render_flows();

    // Create a dark, night-like real photo with color variation across the frame
    let mut night_img = RgbaImage::new(64, 48);
    for y in 0..48 {
        for x in 0..64 {
            let r = 24 + ((x * 40) / 64) as u8;
            let g = 28 + ((y * 36) / 48) as u8;
            let b = 46 + (((x + y) * 32) / 112) as u8;
            night_img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    let night_path = ws.path("night_photo.png");
    save_png(&night_path, &night_img);
    let night_path_str = night_path.to_string_lossy().into_owned();

    let build_req = |preset: Option<ColorGradePreset>| ProRenderRequest {
        project_id: "proj_presets".to_string(),
        revision: 1,
        width: 64,
        height: 48,
        background_hex: "#18191c".to_string(),
        layers: vec![base_layer("night_photo", Some(night_path_str.clone()))],
        master_adjustment: RenderAdjustment::default(),
        master_preset: preset,
        crop: None,
    };

    let base_out = flows
        .render_pro_preview(&build_req(None))
        .expect("baseline renders");
    let bright_out = flows
        .render_pro_preview(&build_req(Some(ColorGradePreset::BrightVibrant)))
        .expect("BrightVibrant renders");
    let warm_out = flows
        .render_pro_preview(&build_req(Some(ColorGradePreset::CinematicWarm)))
        .expect("CinematicWarm renders");
    let soft_out = flows
        .render_pro_preview(&build_req(Some(ColorGradePreset::FilmSoft)))
        .expect("FilmSoft renders");
    let mono_out = flows
        .render_pro_preview(&build_req(Some(ColorGradePreset::Monochrome)))
        .expect("Monochrome renders");

    for out in [&base_out, &bright_out, &warm_out, &soft_out, &mono_out] {
        assert_histogram_totals(&out.histogram, 64 * 48);
    }

    // 1. BrightVibrant lifts the dark night photo markedly and shifts luminance bins rightward
    assert!(
        bright_out.histogram.mean_luminance > base_out.histogram.mean_luminance + 0.10,
        "BrightVibrant must measurably brighten dark photos: base={:.3}, bright={:.3}",
        base_out.histogram.mean_luminance,
        bright_out.histogram.mean_luminance
    );
    let base_dark_bins: u32 = base_out.histogram.luma[0..64].iter().sum();
    let bright_dark_bins: u32 = bright_out.histogram.luma[0..64].iter().sum();
    assert!(
        bright_dark_bins < base_dark_bins,
        "BrightVibrant should move pixels out of dark bins (<64): base={base_dark_bins}, bright={bright_dark_bins}"
    );

    // 2. CinematicWarm shifts mean Red higher relative to Blue compared to baseline
    let weighted_mean = |bins: &[u32; 256], count: u64| -> f64 {
        bins.iter()
            .enumerate()
            .map(|(i, &c)| i as f64 * f64::from(c))
            .sum::<f64>()
            / count as f64
    };
    let base_rb_diff = weighted_mean(&base_out.histogram.r, base_out.histogram.pixel_count)
        - weighted_mean(&base_out.histogram.b, base_out.histogram.pixel_count);
    let warm_rb_diff = weighted_mean(&warm_out.histogram.r, warm_out.histogram.pixel_count)
        - weighted_mean(&warm_out.histogram.b, warm_out.histogram.pixel_count);
    assert!(
        warm_rb_diff > base_rb_diff + 5.0,
        "CinematicWarm must shift R-B balance warmer: base={base_rb_diff:.2}, warm={warm_rb_diff:.2}"
    );

    // 3. FilmSoft lifts shadows above baseline while staying softer than BrightVibrant
    assert!(
        soft_out.histogram.mean_luminance > base_out.histogram.mean_luminance
            && soft_out.histogram.mean_luminance < bright_out.histogram.mean_luminance,
        "FilmSoft mean luminance should sit gently above baseline and below BrightVibrant"
    );

    // 4. Monochrome produces pure neutral grayscale (R == G == B across all bins & decoded PNG)
    assert_eq!(mono_out.histogram.r, mono_out.histogram.g);
    assert_eq!(mono_out.histogram.g, mono_out.histogram.b);
    let mono_decoded = decode_png(&mono_out.preview.bytes);
    for px in mono_decoded.pixels() {
        assert_eq!(px.0[0], px.0[1]);
        assert_eq!(px.0[1], px.0[2]);
    }

    // 5. Histogram computed from decoded PNG bytes matches the in-pipeline histogram identically
    let recomputed =
        compute_rgb_histogram_from_rgba8(&decode_png(&bright_out.preview.bytes).into_raw())
            .expect("recomputed histogram from PNG bytes");
    assert_eq!(recomputed, bright_out.histogram);

    // 6. analyze_pro_histogram and render_pro_encoded_layers match rendered histogram identically
    let analyzed = flows
        .analyze_pro_histogram(&build_req(Some(ColorGradePreset::BrightVibrant)))
        .expect("analyze histogram succeeds");
    assert_eq!(analyzed, bright_out.histogram);

    let raw_png_bytes = fs::read(&night_path).expect("read fixture PNG");
    let from_encoded = flows
        .render_pro_encoded_layers(
            &build_req(Some(ColorGradePreset::BrightVibrant)),
            &[Some(raw_png_bytes.as_slice())],
            ImageExportFormat::Png,
        )
        .expect("encoded layers pro render succeeds");
    assert_eq!(from_encoded.histogram, bright_out.histogram);

    // 7. Export PNG, JPEG, and WebP through export_pro_image & export_pro_buffers
    let out_png = ws.path("bright.png");
    let out_jpg = ws.path("bright.jpg");
    let out_webp = ws.path("bright.webp");
    let req_bright = build_req(Some(ColorGradePreset::BrightVibrant));

    let png_res = flows
        .export_pro_image(
            &req_bright,
            out_png.to_str().expect("utf8"),
            ImageExportFormat::Png,
        )
        .expect("PNG export succeeds");
    let jpg_res = flows
        .export_pro_image(
            &req_bright,
            out_jpg.to_str().expect("utf8"),
            ImageExportFormat::Jpeg,
        )
        .expect("JPEG export succeeds");
    let decoded_night = DecodedLayerImage {
        width: 64,
        height: 48,
        rgba8: night_img.into_raw(),
    };
    let webp_res = flows
        .export_pro_buffers(
            &req_bright,
            &[Some(decoded_night)],
            out_webp.to_str().expect("utf8"),
            ImageExportFormat::Webp,
        )
        .expect("WebP buffer export succeeds");

    assert_eq!(png_res.histogram, bright_out.histogram);
    assert_eq!(jpg_res.histogram, bright_out.histogram);
    assert_eq!(webp_res.histogram, bright_out.histogram);
    assert!(fs::read(&out_png).expect("png").starts_with(b"\x89PNG"));
    assert!(fs::read(&out_jpg)
        .expect("jpg")
        .starts_with(&[0xFF, 0xD8, 0xFF]));
    let webp_bytes = fs::read(&out_webp).expect("webp");
    assert!(webp_bytes.starts_with(b"RIFF") && &webp_bytes[8..12] == b"WEBP");

    // 8. Invalid transform / effect parameters are rejected safely before rendering
    let mut bad_scale_layer = base_layer("bad_scale", None);
    bad_scale_layer.transform.scale_x = 0.0;
    assert!(matches!(
        flows.render_pro_preview(&ProRenderRequest {
            layers: vec![bad_scale_layer],
            ..req_bright.clone()
        }),
        Err(RenderError::InvalidRequest(_))
    ));

    let mut bad_blur_layer = base_layer("bad_blur", None);
    bad_blur_layer
        .effects
        .push(LayerEffectSpec::GaussianBlur { radius: -2.0 });
    assert!(matches!(
        flows.render_pro_preview(&ProRenderRequest {
            layers: vec![bad_blur_layer],
            ..req_bright.clone()
        }),
        Err(RenderError::InvalidRequest(_))
    ));

    let mut bad_grad_layer = base_layer("bad_grad", None);
    bad_grad_layer
        .effects
        .push(LayerEffectSpec::AlphaMask(AlphaMaskSpec::LinearGradient {
            start_x: 0.5,
            start_y: 0.5,
            end_x: 0.5,
            end_y: 0.5,
            invert: false,
        }));
    assert!(matches!(
        flows.render_pro_preview(&ProRenderRequest {
            layers: vec![bad_grad_layer],
            ..req_bright
        }),
        Err(RenderError::InvalidRequest(_))
    ));

    assert!(ColorGradePreset::from_key("bright_vibrant").is_ok());
    assert!(ColorGradePreset::from_key("unknown_look").is_err());
}
