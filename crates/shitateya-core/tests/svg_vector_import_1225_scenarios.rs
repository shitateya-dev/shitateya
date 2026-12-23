use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::imageops::FilterType;
use image::{ImageFormat, RgbaImage};
use psd::Psd;
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::asset_library::domain::{
    AssetCreationRecipe, AssetLibraryKind, AssetLibraryQuery, SaveAssetToLibraryRequest,
};
use shitateya_core::features::project::application::flows::LayerPatch;
use shitateya_core::features::project::domain::{
    BlendMode, CanvasSpec, ColorAdjustment, CropRect, LayerEffectEntry, LayerEffectKind, LayerKind,
    LayerTransform, MediaAssetKind,
};
use shitateya_core::features::render::domain::{
    compute_svg_content_hash, is_svg_path, probe_svg_bytes, rasterize_svg_placement_rgba,
    rasterize_svg_rgba, strict_svg_resolvers, validate_and_sanitize_svg, ImageExportFormat,
    ImageExportOptions, LayerTransformSpec, MAX_SVG_BYTES,
};
use shitateya_core::features::timeline::domain::is_still_image_path;
use shitateya_core::shared::image_io::{
    decode_image_file, inspect_image_file_metadata, read_svg_file_bounded,
};

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

fn make_temp_dir(label: &str) -> PathBuf {
    let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let dir = std::env::temp_dir().join(format!("shitateya-svg-1225-{label}-{pid}-{seq}"));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

/// 64x64 transparent logo with a crisp circle, diagonal bar, and internal gradient `#id` ref.
fn sample_logo_svg() -> &'static str {
    r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="brandGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1e88e5"/>
      <stop offset="100%" stop-color="#00acc1"/>
    </linearGradient>
  </defs>
  <circle cx="32" cy="32" r="24" fill="url(#brandGrad)"/>
  <line x1="8" y1="56" x2="56" y2="8" stroke="#ffffff" stroke-width="4" stroke-linecap="round"/>
</svg>"##
}

fn sample_opaque_svg() -> &'static str {
    r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
  <rect x="0" y="0" width="64" height="64" fill="#224466"/>
  <circle cx="32" cy="32" r="16" fill="#ff9900"/>
</svg>"##
}

fn sample_semi_transparent_svg() -> &'static str {
    r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
  <rect x="8" y="8" width="48" height="48" fill="#ff0000" fill-opacity="0.5"/>
</svg>"##
}

/// Measures the average horizontal transition width (number of pixels where alpha is strictly
/// between 25 and 230 — i.e., ~10%..90%) across the left circular edge of the 512x512 logo.
fn edge_transition_width_10_90(rgba: &RgbaImage, y_range: std::ops::Range<u32>, x_end: u32) -> f64 {
    let mut widths = Vec::new();
    for y in y_range {
        let mut count = 0u32;
        for x in 0..x_end {
            let a = rgba.get_pixel(x, y).0[3];
            if a > 25 && a < 230 {
                count += 1;
            }
        }
        widths.push(f64::from(count));
    }
    widths.iter().sum::<f64>() / widths.len().max(1) as f64
}

fn max_abs_pixel_diff(a: &[u8], b: &[u8]) -> u8 {
    assert_eq!(a.len(), b.len(), "pixel buffer length mismatch");
    a.iter()
        .zip(b.iter())
        .map(|(&x, &y)| x.abs_diff(y))
        .max()
        .unwrap_or(0)
}

fn mean_abs_pixel_diff(a: &[u8], b: &[u8]) -> f64 {
    assert_eq!(a.len(), b.len(), "pixel buffer length mismatch");
    let sum: u64 = a
        .iter()
        .zip(b.iter())
        .map(|(&x, &y)| u64::from(x.abs_diff(y)))
        .sum();
    sum as f64 / a.len().max(1) as f64
}

fn load_rgba_png(path: &Path) -> RgbaImage {
    image::open(path).expect("open png").to_rgba8()
}

fn make_raster_upscaled_from_64(svg_bytes: &[u8], target: u32) -> RgbaImage {
    let base = rasterize_svg_rgba(svg_bytes, 64, 64).expect("rasterize 64x64");
    let base_img = RgbaImage::from_raw(64, 64, base.rgba8).expect("64x64 rgba");
    image::imageops::resize(&base_img, target, target, FilterType::Triangle)
}

#[test]
fn svg_import_upscale_sharpness_parity_formats_and_library() {
    let dir = make_temp_dir("scenario1");
    let lib_dir = dir.join("library");
    let svg_path = dir.join("logo.svg");
    let svg_upper_path = dir.join("LOGO_UPPER.SVG");
    let svg_bom_path = dir.join("logo_bom.svg");
    let opaque_path = dir.join("opaque.svg");
    let semi_path = dir.join("semi.svg");

    let logo_bytes = sample_logo_svg().as_bytes();
    let mut bom_bytes = vec![0xef, 0xbb, 0xbf];
    bom_bytes.extend_from_slice(logo_bytes);

    fs::write(&svg_path, logo_bytes).unwrap();
    fs::write(&svg_upper_path, logo_bytes).unwrap();
    fs::write(&svg_bom_path, &bom_bytes).unwrap();
    fs::write(&opaque_path, sample_opaque_svg()).unwrap();
    fs::write(&semi_path, sample_semi_transparent_svg()).unwrap();

    // Original file immutability baseline
    let orig_bytes_before = fs::read(&svg_path).unwrap();

    // 1. Path & probe detection
    assert!(is_svg_path(&svg_path));
    assert!(is_svg_path(&svg_upper_path));
    assert!(is_still_image_path(svg_path.to_str().unwrap()));
    assert!(is_still_image_path(svg_upper_path.to_str().unwrap()));

    let (w, h, has_alpha) = inspect_image_file_metadata(&svg_path).expect("probe svg");
    assert_eq!((w, h, has_alpha), (64, 64, true));
    let (wu, hu, hau) = inspect_image_file_metadata(&svg_upper_path).expect("probe SVG");
    assert_eq!((wu, hu, hau), (64, 64, true));
    let (wb, hb, hab) = inspect_image_file_metadata(&svg_bom_path).expect("probe BOM svg");
    assert_eq!((wb, hb, hab), (64, 64, true));
    let (wo, ho, hao) = inspect_image_file_metadata(&opaque_path).expect("probe opaque svg");
    assert_eq!((wo, ho, hao), (64, 64, false));

    // 2. Direct API rasterization at 4x (256x256) and 8x (512x512)
    let vec_256 = rasterize_svg_rgba(logo_bytes, 256, 256).expect("rasterize 256");
    let vec_512 = rasterize_svg_rgba(logo_bytes, 512, 512).expect("rasterize 512");
    assert_eq!((vec_256.width, vec_256.height), (256, 256));
    assert_eq!((vec_512.width, vec_512.height), (512, 512));

    let vec_512_img = RgbaImage::from_raw(512, 512, vec_512.rgba8.clone()).unwrap();
    let raster_512_img = make_raster_upscaled_from_64(logo_bytes, 512);
    let vec_edge = edge_transition_width_10_90(&vec_512_img, 180..330, 160);
    let ras_edge = edge_transition_width_10_90(&raster_512_img, 180..330, 160);
    println!("512x512 edge transition width (10%-90%): vector={vec_edge:.2}px vs raster64_upscaled={ras_edge:.2}px");
    assert!(
        vec_edge < 2.2 && vec_edge * 2.5 < ras_edge,
        "vector upscale must be dramatically sharper than 64x64 raster upscale (vec={vec_edge:.2}, ras={ras_edge:.2})"
    );
    // Corner stays fully transparent
    assert_eq!(vec_512_img.get_pixel(4, 4).0[3], 0);

    // 3. Semi-transparent demultiply check (no dark halo / double-premultiply)
    let semi_img = rasterize_svg_rgba(sample_semi_transparent_svg().as_bytes(), 256, 256)
        .expect("rasterize semi svg");
    let semi_rgba = RgbaImage::from_raw(256, 256, semi_img.rgba8).unwrap();
    let center_semi = semi_rgba.get_pixel(128, 128).0;
    println!("semi-transparent center RGBA = {:?}", center_semi);
    assert!(
        center_semi[0] >= 253,
        "red channel must remain ~255 after demultiply, got {:?}",
        center_semi
    );
    assert!(
        center_semi[1] <= 2 && center_semi[2] <= 2,
        "G/B must remain ~0, got {:?}",
        center_semi
    );
    assert!(
        (i32::from(center_semi[3]) - 128).abs() <= 2,
        "alpha must remain ~128, got {:?}",
        center_semi
    );

    // 4. Shared asset library registration + sharp 256x256 thumbnail
    let app = ShitateyaApp::new().with_asset_library_dir(&lib_dir);
    let entry = app
        .save_asset_to_library(SaveAssetToLibraryRequest {
            source_path: svg_path.to_str().unwrap().to_string(),
            title: "Brand Logo".to_string(),
            kind: None,
            recipe: AssetCreationRecipe {
                tags: vec!["logo".to_string(), "vector".to_string()],
                ..AssetCreationRecipe::default()
            },
            source_project: None,
        })
        .expect("save svg to asset library");
    assert_eq!(entry.kind, AssetLibraryKind::Image);
    let lib_thumb_bytes = app
        .read_asset_library_thumbnail(&entry.id)
        .expect("read svg library thumbnail")
        .expect("svg entry must have thumbnail bytes");
    let lib_thumb = image::load_from_memory(&lib_thumb_bytes)
        .expect("decode thumb png")
        .to_rgba8();
    assert_eq!(lib_thumb.dimensions(), (256, 256));
    // Measure actual color/sharpness directly on the generated library thumbnail (no synthetic proxy).
    let thumb_center = lib_thumb.get_pixel(128, 128).0;
    assert!(
        thumb_center[0] > 200 && thumb_center[1] > 200 && thumb_center[2] > 200,
        "library thumbnail center must show white diagonal stroke, got {thumb_center:?}"
    );
    let lib_thumb_edge = {
        let mut widths = Vec::new();
        for y in 95..160u32 {
            let mut count = 0u32;
            for x in 16..72u32 {
                let px = lib_thumb.get_pixel(x, y).0;
                if px[2] > px[0] + 20 && px[2] < 170 {
                    count += 1;
                }
            }
            widths.push(f64::from(count));
        }
        widths.iter().sum::<f64>() / widths.len().max(1) as f64
    };
    assert!(
        lib_thumb_edge < 3.0,
        "library thumbnail circle edge must stay crisp (got avg transition {lib_thumb_edge:.2}px)"
    );

    // 5. Project import + 8x scale + preview/PNG/JPEG/WebP/AVIF/PSD parity
    let project = app
        .create_project(
            "svg-logo-project".to_string(),
            CanvasSpec {
                width: 512,
                height: 512,
                fps: 30,
                background_hex: "#00000000".to_string(),
            },
            "test",
        )
        .expect("create project");
    let pid = project.document.id.clone();

    let (_snap, added) = app
        .add_media_assets(&pid, &[svg_path.to_str().unwrap().to_string()], "test")
        .expect("add_media_assets svg");
    assert_eq!(added.len(), 1);
    assert_eq!(added[0].kind, MediaAssetKind::Image);
    assert_eq!((added[0].width, added[0].height), (Some(64), Some(64)));

    // Project thumbnail PNG via media probe (verify actual pixels & sharp edge)
    let media_thumb = app
        .render_media_thumbnail(&pid, &added[0].id, 256, 256)
        .expect("render_media_thumbnail svg");
    let media_thumb_img = image::load_from_memory(&media_thumb).unwrap().to_rgba8();
    assert_eq!(media_thumb_img.dimensions(), (256, 256));
    assert_ne!(media_thumb_img.get_pixel(128, 128).0[3], 0);
    let media_thumb_edge = edge_transition_width_10_90(&media_thumb_img, 90..165, 80);
    let thumb_ras_edge =
        edge_transition_width_10_90(&make_raster_upscaled_from_64(logo_bytes, 256), 90..165, 80);
    assert!(
        media_thumb_edge < 2.2 && media_thumb_edge * 2.0 < thumb_ras_edge,
        "256x256 media thumbnail must be sharper than 64x64 raster upscale (vec={media_thumb_edge:.2}, ras={thumb_ras_edge:.2})"
    );

    let with_layer = app
        .add_layer(
            &pid,
            "Vector Logo".to_string(),
            LayerKind::Image,
            Some(svg_path.to_str().unwrap().to_string()),
            "test",
        )
        .expect("add svg layer");
    let lid = with_layer.document.layers[0].id.clone();

    app.set_layer_transform(
        &pid,
        &lid,
        LayerTransform {
            offset_x: 0.0,
            offset_y: 0.0,
            scale_x: 8.0,
            scale_y: 8.0,
            rotation_deg: 0.0,
            flip_x: false,
            flip_y: false,
        },
        "test",
    )
    .expect("set scale=8.0");

    let preview_8x_first = app.render_project_rgba(&pid).expect("render preview 8x #1");
    assert_eq!(
        (preview_8x_first.width, preview_8x_first.height),
        (512, 512)
    );

    let png_path = dir.join("out_8x.png");
    let jpeg_path = dir.join("out_8x.jpg");
    let webp_path = dir.join("out_8x.webp");
    let avif_path = dir.join("out_8x.avif");
    let psd_path = dir.join("out_8x.psd");

    app.export_project_image(&pid, png_path.to_str().unwrap(), ImageExportFormat::Png)
        .expect("export PNG");
    app.export_project_image(&pid, jpeg_path.to_str().unwrap(), ImageExportFormat::Jpeg)
        .expect("export JPEG");
    app.export_project_image(&pid, webp_path.to_str().unwrap(), ImageExportFormat::Webp)
        .expect("export WebP");
    app.export_project_image(&pid, avif_path.to_str().unwrap(), ImageExportFormat::Avif)
        .expect("export AVIF");
    app.export_project_psd(&pid, psd_path.to_str().unwrap())
        .expect("export PSD");

    let png_rgba = load_rgba_png(&png_path);
    assert_eq!(png_rgba.dimensions(), (512, 512));
    assert_eq!(
        max_abs_pixel_diff(&preview_8x_first.rgba8, png_rgba.as_raw()),
        0,
        "preview and PNG export must be bit-identical"
    );
    let png_edge = edge_transition_width_10_90(&png_rgba, 180..330, 160);
    assert!(
        png_edge < 2.2 && png_edge * 2.5 < ras_edge,
        "exported PNG edge must match sharp vector render (png={png_edge:.2}, ras={ras_edge:.2})"
    );
    assert_eq!(
        png_rgba.get_pixel(4, 4).0[3],
        0,
        "corner must stay transparent"
    );

    // PSD composite & individual layer pixels match preview/PNG
    let psd_bytes = fs::read(&psd_path).unwrap();
    let psd = Psd::from_bytes(&psd_bytes).expect("parse exported PSD");
    assert_eq!((psd.width(), psd.height()), (512, 512));
    assert_eq!(
        max_abs_pixel_diff(&preview_8x_first.rgba8, &psd.rgba()),
        0,
        "PSD flattened composite must match preview/PNG"
    );
    assert_eq!(psd.layers().len(), 1);
    assert_eq!(
        max_abs_pixel_diff(&preview_8x_first.rgba8, &psd.layers()[0].rgba()),
        0,
        "PSD individual SVG layer pixels must match preview/PNG"
    );

    // JPEG/WebP/AVIF are valid and match dimensions
    let webp_img = decode_image_file(&webp_path)
        .expect("decode webp")
        .to_rgba8();
    assert_eq!(
        max_abs_pixel_diff(&preview_8x_first.rgba8, webp_img.as_raw()),
        0
    );
    assert_eq!(
        decode_image_file(&jpeg_path)
            .unwrap()
            .to_rgba8()
            .dimensions(),
        (512, 512)
    );
    assert_eq!(
        decode_image_file(&avif_path)
            .unwrap()
            .to_rgba8()
            .dimensions(),
        (512, 512)
    );

    // Scale cycling 8.0 -> 1.0 -> 2.0 -> 8.0 produces identical result with zero cumulative loss
    for s in [1.0, 2.0, 8.0] {
        app.set_layer_transform(
            &pid,
            &lid,
            LayerTransform {
                scale_x: s,
                scale_y: s,
                ..LayerTransform::default()
            },
            "test",
        )
        .unwrap();
        let _ = app.render_project_rgba(&pid).unwrap();
    }
    let preview_8x_after = app.render_project_rgba(&pid).unwrap();
    assert_eq!(preview_8x_first.rgba8, preview_8x_after.rgba8);

    // 6. Rotation 33 deg + flip + RoundedMask + high scale (20.0) without OOM
    app.add_layer_effect(
        &pid,
        &lid,
        shitateya_core::features::project::domain::LayerEffectEntry {
            id: "round-1".to_string(),
            enabled: true,
            effect: LayerEffectKind::RoundedMask {
                corner_radius: 12.0,
            },
        },
        "test",
    )
    .expect("add rounded mask");
    app.set_layer_transform(
        &pid,
        &lid,
        LayerTransform {
            offset_x: 16.0,
            offset_y: -12.0,
            scale_x: 6.0,
            scale_y: 6.0,
            rotation_deg: 33.0,
            flip_x: true,
            flip_y: false,
        },
        "test",
    )
    .expect("set rotate/flip transform");
    let rotated = app
        .render_project_rgba(&pid)
        .expect("render rotated + mask");
    assert_eq!((rotated.width, rotated.height), (512, 512));
    assert!(rotated.rgba8.as_chunks::<4>().0.iter().any(|p| p[3] > 200));

    // Verify RoundedMask clips an opaque square SVG's corners while keeping the center opaque
    let sq_path = dir.join("square.svg");
    fs::write(
        &sq_path,
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" fill="#33aa55"/></svg>"##,
    )
    .unwrap();
    let mask_proj = app
        .create_project(
            "svg-mask-grade".to_string(),
            CanvasSpec {
                width: 256,
                height: 256,
                fps: 30,
                background_hex: "#00000000".to_string(),
            },
            "test",
        )
        .unwrap();
    let mpid = mask_proj.document.id.clone();
    let mask_added = app
        .add_layer(
            &mpid,
            "SquareSvg".to_string(),
            LayerKind::Image,
            Some(sq_path.to_str().unwrap().to_string()),
            "test",
        )
        .unwrap();
    let mlid = mask_added.document.layers[0].id.clone();
    app.set_layer_transform(
        &mpid,
        &mlid,
        LayerTransform {
            scale_x: 4.0,
            scale_y: 4.0,
            ..LayerTransform::default()
        },
        "test",
    )
    .unwrap();
    app.add_layer_effect(
        &mpid,
        &mlid,
        LayerEffectEntry {
            id: "rm".to_string(),
            enabled: true,
            effect: LayerEffectKind::RoundedMask {
                corner_radius: 16.0,
            },
        },
        "test",
    )
    .unwrap();
    let masked = app.render_project_rgba(&mpid).unwrap();
    let masked_img = RgbaImage::from_raw(256, 256, masked.rgba8).unwrap();
    assert_eq!(
        masked_img.get_pixel(2, 2).0[3],
        0,
        "RoundedMask must clip square SVG corner"
    );
    assert_eq!(
        masked_img.get_pixel(128, 128).0[3],
        255,
        "RoundedMask must keep center opaque"
    );

    // Color adjustment, opacity, blend mode, and DropShadow all apply cleanly to SVG layer
    app.update_layer(
        &mpid,
        &mlid,
        shitateya_core::features::project::application::flows::LayerPatch {
            name: None,
            visible: None,
            opacity: Some(0.5),
            blend_mode: Some(BlendMode::Multiply),
            adjustment: Some(ColorAdjustment {
                exposure: 1.0,
                ..ColorAdjustment::default()
            }),
            locked: None,
        },
        "test",
    )
    .unwrap();
    app.add_layer_effect(
        &mpid,
        &mlid,
        LayerEffectEntry {
            id: "ds".to_string(),
            enabled: true,
            effect: LayerEffectKind::DropShadow {
                offset_x: 6.0,
                offset_y: 6.0,
                blur_radius: 4.0,
                color_hex: "#000000".to_string(),
                opacity: 0.7,
            },
        },
        "test",
    )
    .unwrap();
    let graded = app.render_project_rgba(&mpid).unwrap();
    let graded_img = RgbaImage::from_raw(256, 256, graded.rgba8).unwrap();
    let g_center = graded_img.get_pixel(128, 128).0;
    assert!(
        g_center[3] > 100 && g_center[3] < 200,
        "opacity=0.5 expected semi-alpha, got {g_center:?}"
    );

    // Bounded preview (`max_edge = 128`) keeps placement aligned with full-res preview
    let bounded = app
        .render_project_preview_bounded(&pid, 128)
        .expect("render bounded preview");
    assert_eq!((bounded.width, bounded.height), (128, 128));
    let bounded_rgba = image::load_from_memory(&bounded.bytes).unwrap().to_rgba8();
    let full_rgba = RgbaImage::from_raw(512, 512, rotated.rgba8).unwrap();
    let full_down = image::imageops::resize(&full_rgba, 128, 128, FilterType::Triangle);
    let mean_diff = mean_abs_pixel_diff(bounded_rgba.as_raw(), full_down.as_raw());
    println!("bounded 128px vs downscaled 512px mean pixel diff = {mean_diff:.2}");
    assert!(
        mean_diff < 12.0,
        "bounded SVG preview must align with full-resolution render (diff={mean_diff:.2})"
    );

    // High zoom scale=20.0 renders cleanly into 512x512 without allocating 1280x1280 buffer
    let (zoomed, iw, ih) = rasterize_svg_placement_rgba(
        logo_bytes,
        512,
        512,
        &LayerTransformSpec {
            scale_x: 20.0,
            scale_y: 20.0,
            ..LayerTransformSpec::default()
        },
    )
    .expect("high-zoom placement");
    assert_eq!((zoomed.width, zoomed.height, iw, ih), (512, 512, 64, 64));

    // 7. export_retouch_image_with_options upscaling re-rasterizes SVG crisply at target output size
    let small_proj = app
        .create_project(
            "svg-64-upscale-export".to_string(),
            CanvasSpec {
                width: 64,
                height: 64,
                fps: 30,
                background_hex: "#00000000".to_string(),
            },
            "test",
        )
        .unwrap();
    let spid = small_proj.document.id.clone();
    app.add_layer(
        &spid,
        "Logo64".to_string(),
        LayerKind::Image,
        Some(svg_path.to_str().unwrap().to_string()),
        "test",
    )
    .unwrap();
    let opt_png = dir.join("export_opt_512.png");
    let opt_res = app
        .export_project_image_with_options(
            &spid,
            opt_png.to_str().unwrap(),
            ImageExportFormat::Png,
            &ImageExportOptions {
                scale: Some(8.0),
                ..ImageExportOptions::default()
            },
        )
        .expect("export with scale=8.0");
    assert_eq!((opt_res.width, opt_res.height), (512, 512));
    let opt_img = load_rgba_png(&opt_png);
    let opt_edge = edge_transition_width_10_90(&opt_img, 180..330, 160);
    println!(
        "export_with_options(scale=8.0) edge={opt_edge:.2}px vs raster64_upscaled={ras_edge:.2}px"
    );
    assert!(
        opt_edge < 2.2 && opt_edge * 2.5 < ras_edge,
        "export_with_options must re-rasterize SVG at output resolution (opt={opt_edge:.2}, ras={ras_edge:.2})"
    );

    // 8. Regression checks for audit findings #1 & #2:
    //    (a) Crop export WITHOUT SVG must preserve exact cropped dimensions (no stretch)
    let raster_png_path = dir.join("base_raster.png");
    let mut base_raster = RgbaImage::new(200, 100);
    for px in base_raster.pixels_mut() {
        *px = image::Rgba([20, 140, 220, 255]);
    }
    base_raster
        .save_with_format(&raster_png_path, ImageFormat::Png)
        .unwrap();
    let crop_proj = app
        .create_project(
            "raster-crop-check".to_string(),
            CanvasSpec {
                width: 200,
                height: 100,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "test",
        )
        .unwrap();
    let cpid = crop_proj.document.id.clone();
    app.add_layer(
        &cpid,
        "Raster".to_string(),
        LayerKind::Image,
        Some(raster_png_path.to_str().unwrap().to_string()),
        "test",
    )
    .unwrap();
    app.apply_crop(
        &cpid,
        Some(CropRect {
            x: 10,
            y: 10,
            width: 80,
            height: 40,
            rotation_deg: 0.0,
        }),
        "test",
    )
    .unwrap();
    let cropped_out = dir.join("cropped_raster.png");
    let cropped_res = app
        .export_project_image(&cpid, cropped_out.to_str().unwrap(), ImageExportFormat::Png)
        .expect("export cropped raster");
    assert_eq!((cropped_res.width, cropped_res.height), (80, 40));
    assert_eq!(load_rgba_png(&cropped_out).dimensions(), (80, 40));

    //    (b) Mixed SVG + file raster + solid fill export: both upscale (2x) and downscale (0.5x)
    let mix_proj = app
        .create_project(
            "svg-mixed-export".to_string(),
            CanvasSpec {
                width: 200,
                height: 100,
                fps: 30,
                background_hex: "#101010".to_string(),
            },
            "test",
        )
        .unwrap();
    let xpid = mix_proj.document.id.clone();
    app.add_solid_fill_layer(&xpid, "BG".to_string(), "#222222".to_string(), "test")
        .unwrap();
    app.add_layer(
        &xpid,
        "Photo".to_string(),
        LayerKind::Image,
        Some(raster_png_path.to_str().unwrap().to_string()),
        "test",
    )
    .unwrap();
    app.add_layer(
        &xpid,
        "Logo".to_string(),
        LayerKind::Image,
        Some(svg_path.to_str().unwrap().to_string()),
        "test",
    )
    .unwrap();
    let mix_up = dir.join("mix_2x.png");
    let mix_up_res = app
        .export_project_image_with_options(
            &xpid,
            mix_up.to_str().unwrap(),
            ImageExportFormat::Png,
            &ImageExportOptions {
                scale: Some(2.0),
                ..ImageExportOptions::default()
            },
        )
        .expect("mixed 2x upscale export");
    assert_eq!((mix_up_res.width, mix_up_res.height), (400, 200));
    let mix_up_img = load_rgba_png(&mix_up);
    assert_eq!(mix_up_img.dimensions(), (400, 200));
    assert!(
        mix_up_img.get_pixel(5, 5).0[2] > 180,
        "upscaled raster must cover corner, got {:?}",
        mix_up_img.get_pixel(5, 5).0
    );

    let mix_down = dir.join("mix_05x.png");
    let mix_down_res = app
        .export_project_image_with_options(
            &xpid,
            mix_down.to_str().unwrap(),
            ImageExportFormat::Png,
            &ImageExportOptions {
                scale: Some(0.5),
                ..ImageExportOptions::default()
            },
        )
        .expect("mixed 0.5x downscale export");
    assert_eq!((mix_down_res.width, mix_down_res.height), (100, 50));
    assert_eq!(load_rgba_png(&mix_down).dimensions(), (100, 50));

    //    (c) Cropped SVG upscale export respects crop dimensions & output_width
    app.apply_crop(
        &xpid,
        Some(CropRect {
            x: 50,
            y: 20,
            width: 100,
            height: 60,
            rotation_deg: 0.0,
        }),
        "test",
    )
    .unwrap();
    let mix_crop_up = dir.join("mix_crop_up.png");
    let mix_crop_res = app
        .export_project_image_with_options(
            &xpid,
            mix_crop_up.to_str().unwrap(),
            ImageExportFormat::Png,
            &ImageExportOptions {
                output_width: Some(300),
                ..ImageExportOptions::default()
            },
        )
        .expect("cropped SVG upscale export");
    assert_eq!((mix_crop_res.width, mix_crop_res.height), (300, 180));
    assert_eq!(load_rgba_png(&mix_crop_up).dimensions(), (300, 180));

    // Original file bytes remained strictly untouched
    assert_eq!(fs::read(&svg_path).unwrap(), orig_bytes_before);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn svg_sht_roundtrip_same_length_overwrite_cache_invalidation_and_missing_file_guard() {
    let dir = make_temp_dir("scenario2");
    let svg_path = dir.join("brand.svg");
    let red_svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" fill="#ff0000"/></svg>"##;
    let blue_svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" fill="#0000ff"/></svg>"##;
    assert_eq!(
        red_svg.len(),
        blue_svg.len(),
        "test requires identical byte length"
    );
    assert_ne!(
        compute_svg_content_hash(red_svg.as_bytes()),
        compute_svg_content_hash(blue_svg.as_bytes())
    );
    fs::write(&svg_path, red_svg).unwrap();

    let app = ShitateyaApp::new();
    let project = app
        .create_project(
            "svg-roundtrip".to_string(),
            CanvasSpec {
                width: 256,
                height: 256,
                fps: 30,
                background_hex: "#00000000".to_string(),
            },
            "test",
        )
        .unwrap();
    let pid = project.document.id.clone();
    let added = app
        .add_layer(
            &pid,
            "Brand".to_string(),
            LayerKind::Image,
            Some(svg_path.to_str().unwrap().to_string()),
            "test",
        )
        .unwrap();
    let lid = added.document.layers[0].id.clone();
    app.set_layer_transform(
        &pid,
        &lid,
        LayerTransform {
            scale_x: 4.0,
            scale_y: 4.0,
            ..LayerTransform::default()
        },
        "test",
    )
    .unwrap();

    // Populate caches and verify red
    let before_save = app.render_project_rgba(&pid).unwrap();
    let sample_red = app.sample_photo_pixel(&pid, 128, 128).unwrap();
    assert!(
        sample_red[0] > 240 && sample_red[2] < 15,
        "expected red pixel, got {sample_red:?}"
    );

    // Save `.sht` and reopen in a fresh app instance
    let sht_path = dir.join("project.sht");
    app.save_project_to_path(&pid, sht_path.to_str().unwrap())
        .expect("save .sht");

    let app2 = ShitateyaApp::new();
    let reopened = app2
        .open_project_from_path(sht_path.to_str().unwrap(), "test")
        .expect("reopen .sht");
    let pid2 = reopened.document.id.clone();
    let expected_canonical = fs::canonicalize(&svg_path).unwrap();
    assert_eq!(
        reopened.document.layers[0]
            .source_path
            .as_deref()
            .and_then(|p| fs::canonicalize(p).ok()),
        Some(expected_canonical)
    );
    let after_reopen = app2.render_project_rgba(&pid2).unwrap();
    assert_eq!(
        before_save.rgba8, after_reopen.rgba8,
        ".sht roundtrip must preserve sharp SVG"
    );

    // Overwrite `.svg` in-place with identical byte length -> caches must invalidate immediately
    fs::write(&svg_path, blue_svg).unwrap();
    let sample_blue = app2.sample_photo_pixel(&pid2, 128, 128).unwrap();
    assert!(
        sample_blue[2] > 240 && sample_blue[0] < 15,
        "cache failed to invalidate on same-length overwrite: {sample_blue:?}"
    );
    let out_blue = dir.join("out_blue.png");
    app2.export_project_image(&pid2, out_blue.to_str().unwrap(), ImageExportFormat::Png)
        .unwrap();
    let blue_px = load_rgba_png(&out_blue).get_pixel(128, 128).0;
    assert!(
        blue_px[2] > 240 && blue_px[0] < 15,
        "exported PNG stale after overwrite: {blue_px:?}"
    );

    // Missing visible SVG must fail loudly without overwriting existing output file
    let existing_bytes = fs::read(&out_blue).unwrap();
    fs::remove_file(&svg_path).unwrap();
    let err = app2
        .export_project_image(&pid2, out_blue.to_str().unwrap(), ImageExportFormat::Png)
        .expect_err("missing visible SVG must fail export");
    assert!(!err.to_string().is_empty());
    assert_eq!(
        fs::read(&out_blue).unwrap(),
        existing_bytes,
        "existing output file must remain intact"
    );

    // Hidden missing SVG is allowed in PSD export (existing PSD spec)
    app2.update_layer(
        &pid2,
        &lid,
        LayerPatch {
            name: None,
            visible: Some(false),
            opacity: None,
            blend_mode: None,
            adjustment: None,
            locked: None,
        },
        "test",
    )
    .unwrap();
    let psd_hidden = dir.join("hidden_missing.psd");
    app2.export_project_psd(&pid2, psd_hidden.to_str().unwrap())
        .expect("hidden missing SVG must be tolerated by PSD export");
    assert!(psd_hidden.is_file());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn svg_security_guards_reject_malicious_malformed_spoofed_and_oversized_inputs() {
    let dir = make_temp_dir("scenario3");
    let lib_dir = dir.join("library");
    let app = ShitateyaApp::new().with_asset_library_dir(&lib_dir);

    let rejected_svgs: &[(&str, &str)] = &[
        ("empty", ""),
        ("whitespace_only", "   \n\t  "),
        ("xml_stylesheet_pi", r##"<?xml-stylesheet type="text/xsl" href="evil.xsl"?><svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"/>"##),
        ("doctype_xxe", r##"<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><text>&xxe;</text></svg>"##),
        ("entity_billion_laughs", r##"<!DOCTYPE lolz [<!ENTITY a "lol"><!ENTITY b "&a;&a;">]><svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><text>&b;</text></svg>"##),
        ("custom_entity_ref", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><text>&xxe;</text></svg>"##),
        ("script_tag", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script></svg>"##),
        ("script_uppercase_ns", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><svg:ScRiPt>alert(1)</svg:ScRiPt></svg>"##),
        ("foreign_object", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject></svg>"##),
        ("image_file_href", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><image href="file:///etc/passwd" width="64" height="64"/></svg>"##),
        ("image_data_png", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><image href="data:image/png;base64,iVBORw0KGgo=" width="64" height="64"/></svg>"##),
        ("fe_image", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><filter id="f"><feImage href="https://evil.example/x.png"/></filter></svg>"##),
        ("event_onload", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" onload="alert(1)"/>"##),
        ("event_onclick", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="10" height="10" onclick="alert(1)"/></svg>"##),
        ("external_http_a", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><a href="https://evil.example"><rect width="10" height="10"/></a></svg>"##),
        ("ns_alias_href", r##"<svg xmlns="http://www.w3.org/2000/svg" xmlns:ns="http://www.w3.org/1999/xlink" width="64" height="64"><a ns:href="file:///etc/passwd"><rect width="10" height="10"/></a></svg>"##),
        ("obfuscated_file_entity", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><a href="&#x66;ile:///etc/passwd"><rect width="10" height="10"/></a></svg>"##),
        ("control_char_js_uri", "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"64\" height=\"64\"><a href=\"java\tscript:alert(1)\"><rect width=\"10\" height=\"10\"/></a></svg>"),
        ("data_svg_recursive", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><use href="data:image/svg+xml;base64,PHN2Zy8+"/></svg>"##),
        ("data_plain_empty_mime", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><use href="data:;base64,PHN2Zy8+"/></svg>"##),
        ("data_text_plain", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><use href="data:text/plain;charset=utf-8;base64,PHN2Zy8+"/></svg>"##),
        ("css_import", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><style>@import url("https://evil.example/a.css");</style></svg>"##),
        ("css_escaped_import", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><style>@\69mport "https://evil.example/a.css";</style></svg>"##),
        ("css_comment_url", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><style>rect{fill:u/*x*/rl(https://evil.example/a.svg#x);}</style></svg>"##),
        ("css_entity_url", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="10" height="10" style="fill:&#x75;rl(file:///etc/passwd)"/></svg>"##),
        ("style_entity_import", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><style>&#x40;import "https://evil.example/a.css";</style></svg>"##),
        ("style_entity_url", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><style>rect{fill:&#x75;rl(https://evil.example/a.svg#x);}</style></svg>"##),
        ("style_comment_split", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><style>@im<!--x-->port "https://evil.example/a.css";</style></svg>"##),
        ("style_cdata_split", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><style>rect{fill:ur<![CDATA[l(https://evil.example/a.svg#x);]]>}</style></svg>"##),
        ("style_crlf_hex_escape", "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"64\" height=\"64\"><style>rect{fill:\\75\r\nrl(https://evil.example/a.svg#x);}</style></svg>"),
        ("attr_comment_url", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="10" height="10" fill="u/*x*/rl(https://evil.example/a.svg#x)"/></svg>"##),
        ("attr_lt_char", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="10" height="10" aria-label="a<b"/></svg>"##),
        ("animate_href_target", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><set attributeName="href" to="javascript:alert(1)"/></svg>"##),
        ("xml_base_attr", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" xml:base="https://evil.example/"/>"##),
        ("broken_xml", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="10" height="10"></svg>"##),
        ("non_svg_root", r##"<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>"##),
        ("zero_width", r##"<svg xmlns="http://www.w3.org/2000/svg" width="0" height="64"/>"##),
        ("zero_viewbox", r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 0"/>"##),
        ("neg_viewbox", r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 -10 10"/>"##),
        ("huge_viewbox_fp", r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1e30 1e30"/>"##),
        ("huge_width", r##"<svg xmlns="http://www.w3.org/2000/svg" width="20000" height="64"/>"##),
        ("huge_physical_unit", r##"<svg xmlns="http://www.w3.org/2000/svg" width="500in" height="500in"/>"##),
        ("missing_all_dims", r##"<svg xmlns="http://www.w3.org/2000/svg"><circle cx="10" cy="10" r="5"/></svg>"##),
        ("pixel_budget_exceeded", r##"<svg xmlns="http://www.w3.org/2000/svg" width="10000" height="10000"/>"##),
        ("use_cycle", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g></defs><use href="#a"/></svg>"##),
        ("use_self_cycle", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><use id="self" href="#self"/></svg>"##),
        ("use_dual_href_bypass", r##"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="64" height="64"><defs><g id="h"/></defs><use href="#h" xlink:href="#h"/></svg>"##),
        ("use_nested_id_cycle", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><g id="a"><g id="wrap"><use href="#a"/></g></g></defs><use href="#a"/></svg>"##),
        ("use_nested_id_bomb", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><g id="u0"><rect width="1" height="1"/></g><g id="u1"><g id="w1"><use href="#u0"/><use href="#u0"/><use href="#u0"/><use href="#u0"/></g></g><g id="u2"><g id="w2"><use href="#u1"/><use href="#u1"/><use href="#u1"/><use href="#u1"/></g></g><g id="u3"><g id="w3"><use href="#u2"/><use href="#u2"/><use href="#u2"/><use href="#u2"/></g></g><g id="u4"><g id="w4"><use href="#u3"/><use href="#u3"/><use href="#u3"/><use href="#u3"/></g></g><g id="u5"><g id="w5"><use href="#u4"/><use href="#u4"/><use href="#u4"/><use href="#u4"/></g></g><g id="u6"><g id="w6"><use href="#u5"/><use href="#u5"/><use href="#u5"/><use href="#u5"/></g></g></defs><use href="#u6"/></svg>"##),
        ("use_memo_depth_bypass", r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><g id="leaf"><rect width="1" height="1"/></g><g id="d1"><use href="#leaf"/></g><g id="d2"><use href="#d1"/></g><g id="d3"><use href="#d2"/></g><g id="d4"><use href="#d3"/></g><g id="d5"><use href="#d4"/></g><g id="d6"><use href="#d5"/></g><g id="p1"><use href="#d6"/></g><g id="p2"><use href="#p1"/></g><g id="p3"><use href="#p2"/></g></defs><use href="#d6"/><use href="#p3"/></svg>"##),
    ];

    for &(label, payload) in rejected_svgs {
        let res = validate_and_sanitize_svg(payload.as_bytes());
        assert!(
            res.is_err(),
            "security case '{label}' must be rejected by validator"
        );
        let r_res = rasterize_svg_rgba(payload.as_bytes(), 64, 64);
        assert!(
            r_res.is_err(),
            "security case '{label}' must be rejected by rasterizer"
        );
    }

    // Use bomb (DTD-free exponential expansion)
    let use_bomb = r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">
      <defs>
        <g id="u0"><rect width="1" height="1"/></g>
        <g id="u1"><use href="#u0"/><use href="#u0"/><use href="#u0"/><use href="#u0"/></g>
        <g id="u2"><use href="#u1"/><use href="#u1"/><use href="#u1"/><use href="#u1"/></g>
        <g id="u3"><use href="#u2"/><use href="#u2"/><use href="#u2"/><use href="#u2"/></g>
        <g id="u4"><use href="#u3"/><use href="#u3"/><use href="#u3"/><use href="#u3"/></g>
        <g id="u5"><use href="#u4"/><use href="#u4"/><use href="#u4"/><use href="#u4"/></g>
        <g id="u6"><use href="#u5"/><use href="#u5"/><use href="#u5"/><use href="#u5"/></g>
      </defs>
      <use href="#u6"/>
    </svg>"##;
    assert!(
        validate_and_sanitize_svg(use_bomb.as_bytes()).is_err(),
        "use bomb must be rejected"
    );

    // Deep XML nesting (> 64)
    let deep = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">{}{}</svg>"##,
        "<g>".repeat(70),
        "</g>".repeat(70)
    );
    assert!(
        validate_and_sanitize_svg(deep.as_bytes()).is_err(),
        "deep XML nesting must be rejected"
    );

    // Binary/encoding guards: > 4 MiB, NUL byte, invalid UTF-8, gzip `.svgz`
    let mut oversized = Vec::with_capacity(MAX_SVG_BYTES + 128);
    oversized
        .extend_from_slice(br##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">"##);
    oversized.resize(MAX_SVG_BYTES + 64, b' ');
    oversized.extend_from_slice(b"</svg>");
    assert!(validate_and_sanitize_svg(&oversized).is_err());
    assert!(validate_and_sanitize_svg(b"<svg width=\"1\" height=\"1\">\0</svg>").is_err());
    assert!(validate_and_sanitize_svg(&[0xff, 0xfe, 0xfd]).is_err());
    assert!(validate_and_sanitize_svg(&[0x1f, 0x8b, 0x08, 0x00, 0x00]).is_err());

    // Target dimension guards
    let good = sample_logo_svg().as_bytes();
    assert!(rasterize_svg_rgba(good, 0, 64).is_err());
    assert!(rasterize_svg_rgba(good, 64, 0).is_err());
    assert!(rasterize_svg_rgba(good, 16_385, 64).is_err());
    assert!(rasterize_svg_rgba(good, 10_000, 10_000).is_err());
    assert!(probe_svg_bytes(good).is_ok());

    // Valid attributes starting with `o`, prose containing `data:`, and scientific-notation dims
    let valid_attrs = r##"<svg xmlns="http://www.w3.org/2000/svg" width="6.4e1px" height="6.4e1" viewBox="0 0 64 64" aria-label="Export data: 2026">
      <defs><linearGradient id="grad1"><stop offset="0%" stop-color="#112233"/></linearGradient></defs>
      <path id="metadata:1" d="M4 4 L60 4 L32 60 Z" fill="url(#grad1)" opacity="0.8" stroke="#000" stroke-linejoin="round"/>
    </svg>"##;
    assert!(rasterize_svg_rgba(valid_attrs.as_bytes(), 64, 64).is_ok());

    // Defense-in-depth: strict_svg_resolvers() unconditionally returns None for string & data URLs
    let resolvers = strict_svg_resolvers();
    let opts = resvg::usvg::Options::default();
    assert!(
        (resolvers.image_href.resolve_string)("file:///etc/passwd", &opts, &resolvers).is_none()
    );
    assert!(
        (resolvers.image_href.resolve_string)("https://evil.example/a.png", &opts, &resolvers)
            .is_none()
    );
    assert!((resolvers.image_href.resolve_data)(
        "image/png",
        std::sync::Arc::new(vec![1, 2, 3]),
        &opts,
        &resolvers
    )
    .is_none());
    assert!((resolvers.image_href.resolve_data)(
        "image/svg+xml",
        std::sync::Arc::new(good.to_vec()),
        &opts,
        &resolvers
    )
    .is_none());

    // Long (> 1 KiB) leading comment: valid `.svg` succeeds, spoofed `.png` is rejected
    let long_comment = format!("<!-- {} -->\n{}", "c".repeat(2048), sample_logo_svg());
    let long_svg_path = dir.join("long_comment.svg");
    fs::write(&long_svg_path, &long_comment).unwrap();
    assert_eq!(
        inspect_image_file_metadata(&long_svg_path).unwrap(),
        (64, 64, true)
    );
    assert_eq!(decode_image_file(&long_svg_path).unwrap().width(), 64);

    let long_spoof_png = dir.join("long_comment_spoof.png");
    fs::write(&long_spoof_png, &long_comment).unwrap();
    assert!(decode_image_file(&long_spoof_png).is_err());
    assert!(inspect_image_file_metadata(&long_spoof_png).is_err());

    // Bounded reader rejects oversized `.svg` files without reading the entire payload
    let oversized_path = dir.join("oversized.svg");
    fs::write(&oversized_path, &oversized).unwrap();
    assert!(read_svg_file_bounded(&oversized_path).is_err());

    // Extension spoofing: `.svg` with PNG bytes, and `.png` with SVG markup
    let fake_svg_path = dir.join("fake.svg");
    let png_buf = {
        let mut cur = std::io::Cursor::new(Vec::new());
        RgbaImage::new(8, 8)
            .write_to(&mut cur, ImageFormat::Png)
            .unwrap();
        cur.into_inner()
    };
    fs::write(&fake_svg_path, &png_buf).unwrap();
    assert!(decode_image_file(&fake_svg_path).is_err());
    assert!(inspect_image_file_metadata(&fake_svg_path).is_err());

    let fake_png_path = dir.join("fake.png");
    fs::write(&fake_png_path, good).unwrap();
    assert!(decode_image_file(&fake_png_path).is_err());
    assert!(inspect_image_file_metadata(&fake_png_path).is_err());

    // Malicious SVG rejected by asset library registration and nothing left behind in library dir
    let evil_path = dir.join("evil.svg");
    fs::write(
        &evil_path,
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script></svg>"##,
    )
    .unwrap();
    assert!(app
        .save_asset_to_library(SaveAssetToLibraryRequest {
            source_path: evil_path.to_str().unwrap().to_string(),
            title: "Evil".to_string(),
            kind: None,
            recipe: AssetCreationRecipe::default(),
            source_project: None,
        })
        .is_err());
    // Both `.svg` and `.png`-spoofed evil SVGs are rejected by asset library and never persisted
    let fake_png_evil_path = dir.join("evil_spoof.png");
    fs::write(
        &fake_png_evil_path,
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script></svg>"##,
    )
    .unwrap();
    assert!(app
        .save_asset_to_library(SaveAssetToLibraryRequest {
            source_path: fake_png_evil_path.to_str().unwrap().to_string(),
            title: "EvilSpoof".to_string(),
            kind: None,
            recipe: AssetCreationRecipe::default(),
            source_project: None,
        })
        .is_err());

    let stored = app
        .search_asset_library(&AssetLibraryQuery::default())
        .unwrap();
    assert!(
        stored.is_empty(),
        "rejected evil SVG must not remain in asset library"
    );

    // Bad SVG via project media import must fail without crashing
    let project = app
        .create_project(
            "svg-guard".to_string(),
            CanvasSpec {
                width: 128,
                height: 128,
                fps: 30,
                background_hex: "#111111".to_string(),
            },
            "test",
        )
        .unwrap();
    assert!(app
        .add_media_assets(
            &project.document.id,
            &[evil_path.to_str().unwrap().to_string()],
            "test"
        )
        .is_err());

    let _ = fs::remove_dir_all(&dir);
}
