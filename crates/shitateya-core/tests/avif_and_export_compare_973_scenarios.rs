use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::{AppendMediaClipRequest, AppendMediaClipsOptions, ShitateyaApp};
use shitateya_core::features::asset_library::domain::{
    AssetCreationRecipe, AssetLibraryKind, SaveAssetToLibraryRequest,
};
use shitateya_core::features::project::domain::{CanvasSpec, LayerKind, MediaAssetKind};
use shitateya_core::features::render::domain::{
    evaluate_roundtrip_metrics, CompareCropRect, ExportCandidateSpec, ExportComparisonRequest,
    ImageExportFormat, ImageExportOptions, MAX_FINITE_PSNR_DB,
};
use shitateya_core::features::timeline::domain::TrackKind;
use shitateya_core::shared::image_io::{
    decode_avif_bytes, decode_image_file, encode_avif_rgba8, inspect_image_file_metadata,
    is_avif_bytes,
};

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

fn make_temp_dir(label: &str) -> PathBuf {
    let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let dir = std::env::temp_dir().join(format!("shitateya-avif-973-{label}-{pid}-{seq}"));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

/// Builds a synthetic ad-banner image with:
/// - Left band: completely transparent (alpha = 0)
/// - Middle-left band: semi-transparent (alpha = 128)
/// - Right half: opaque textured gradient with high-frequency bars (alpha = 255)
fn build_alpha_banner(width: u32, height: u32) -> RgbaImage {
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let px = if x < width / 4 {
                Rgba([0, 0, 0, 0])
            } else if x < width / 2 {
                Rgba([220, 90, 40, 128])
            } else {
                let r = ((x.wrapping_mul(17) + y.wrapping_mul(5)) % 256) as u8;
                let g = ((x.wrapping_mul(7) + y.wrapping_mul(19)) % 256) as u8;
                let b = if (x / 4 + y / 4) % 2 == 0 { 210 } else { 45 };
                Rgba([r, g, b, 255])
            };
            img.put_pixel(x, y, px);
        }
    }
    img
}

/// Builds an opaque textured gradient image (no alpha < 255 pixels).
fn build_opaque_banner(width: u32, height: u32) -> RgbaImage {
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let r = ((x.wrapping_mul(13) + y.wrapping_mul(11)) % 256) as u8;
            let g = ((x.wrapping_mul(5) + y.wrapping_mul(23)) % 256) as u8;
            let b = ((x.wrapping_mul(29) + y.wrapping_mul(3)) % 256) as u8;
            let stripe = if x % 8 < 2 && y % 8 < 6 { 40 } else { 0 };
            img.put_pixel(
                x,
                y,
                Rgba([r.saturating_add(stripe), g.saturating_sub(stripe), b, 255]),
            );
        }
    }
    img
}

fn write_png(path: &Path, img: &RgbaImage) {
    img.save_with_format(path, ImageFormat::Png)
        .expect("write png");
}

#[test]
fn avif_import_probe_composite_timeline_library_and_corrupt_guards() {
    let dir = make_temp_dir("import");
    let lib_dir = dir.join("library");
    let app = ShitateyaApp::new().with_asset_library_dir(&lib_dir);

    let banner = build_alpha_banner(96, 64);
    let avif_bytes =
        encode_avif_rgba8(banner.width(), banner.height(), banner.as_raw(), 85, 8).unwrap();
    assert!(
        is_avif_bytes(&avif_bytes),
        "encoded AVIF must have ftyp avif/avis"
    );

    let avif_path = dir.join("subject.avif");
    let avif_upper_path = dir.join("subject_upper.AVIF");
    fs::write(&avif_path, &avif_bytes).unwrap();
    fs::write(&avif_upper_path, &avif_bytes).unwrap();

    // Opaque AVIF for has_alpha: Some(false) verification
    let opaque = build_opaque_banner(64, 48);
    let opaque_avif_bytes =
        encode_avif_rgba8(opaque.width(), opaque.height(), opaque.as_raw(), 80, 8).unwrap();
    let opaque_avif_path = dir.join("opaque.avif");
    fs::write(&opaque_avif_path, &opaque_avif_bytes).unwrap();

    // 1. Probe reports exact dimensions and has_alpha for .avif, .AVIF, and opaque AVIF
    let (w, h, has_alpha) = inspect_image_file_metadata(&avif_path).unwrap();
    assert_eq!((w, h, has_alpha), (96, 64, true));
    let (wu, hu, hau) = inspect_image_file_metadata(&avif_upper_path).unwrap();
    assert_eq!((wu, hu, hau), (96, 64, true));
    let (wo, ho, hao) = inspect_image_file_metadata(&opaque_avif_path).unwrap();
    assert_eq!((wo, ho, hao), (64, 48, false));

    // 2. Round-trip alpha threshold check (alpha=0, alpha=128, alpha=255)
    let decoded = decode_avif_bytes(&avif_bytes).unwrap();
    assert_eq!(decoded.dimensions(), (96, 64));
    let px_transparent = decoded.get_pixel(8, 32).0;
    let px_semi = decoded.get_pixel(36, 32).0;
    let px_opaque = decoded.get_pixel(72, 32).0;
    assert!(
        px_transparent[3] <= 2,
        "expected transparent alpha<=2, got {}",
        px_transparent[3]
    );
    assert!(
        (i32::from(px_semi[3]) - 128).abs() <= 8,
        "expected semi-transparent alpha near 128, got {}",
        px_semi[3]
    );
    assert!(
        px_opaque[3] >= 253,
        "expected opaque alpha>=253, got {}",
        px_opaque[3]
    );

    // 3. Import into project & layer composite over bright green background preserves alpha
    let project = app
        .create_project(
            "avif-composite".to_string(),
            CanvasSpec {
                width: 96,
                height: 64,
                fps: 30,
                background_hex: "#10c840".to_string(),
            },
            "test",
        )
        .unwrap();
    let (_snap, added) = app
        .add_media_assets(
            &project.document.id,
            &[
                avif_path.to_string_lossy().to_string(),
                avif_upper_path.to_string_lossy().to_string(),
            ],
            "test",
        )
        .unwrap();
    assert_eq!(added.len(), 2);
    assert_eq!(added[0].kind, MediaAssetKind::Image);
    assert_eq!((added[0].width, added[0].height), (Some(96), Some(64)));
    assert_eq!(added[1].kind, MediaAssetKind::Image);

    app.add_layer(
        &project.document.id,
        "AVIF Overlay".to_string(),
        LayerKind::Image,
        Some(avif_path.to_string_lossy().to_string()),
        "test",
    )
    .unwrap();
    let out_png = dir.join("composited.png");
    app.export_project_image(
        &project.document.id,
        out_png.to_str().unwrap(),
        ImageExportFormat::Png,
    )
    .unwrap();
    let comp = image::open(&out_png).unwrap().to_rgba8();
    let bg_seen = comp.get_pixel(8, 32).0;
    assert!(
        bg_seen[1] > 180 && bg_seen[0] < 40 && bg_seen[2] < 85,
        "transparent AVIF region must reveal #10c840 background, got {:?}",
        bg_seen
    );
    let semi_seen = comp.get_pixel(36, 32).0;
    assert!(
        semi_seen[0] > 70 && semi_seen[1] > 110,
        "semi-transparent AVIF region must alpha-blend red/orange over green, got {:?}",
        semi_seen
    );

    // 4. Timeline frame rendering draws actual AVIF still image (not dropped/black)
    app.add_timeline_track(
        &project.document.id,
        "v1-avif".to_string(),
        "V1".to_string(),
        TrackKind::Video,
        "test",
    )
    .unwrap();
    app.append_media_clips(
        &project.document.id,
        &[AppendMediaClipRequest {
            asset_id: Some(added[0].id.clone()),
            source_path: None,
            name: Some("AVIF Still".to_string()),
            duration_ms: Some(2_000),
        }],
        AppendMediaClipsOptions {
            track_id: Some("v1-avif".to_string()),
            ..AppendMediaClipsOptions::default()
        },
        "test",
    )
    .unwrap();
    let tl_frame = app
        .render_timeline_frame(&project.document.id, 500, Some(96))
        .unwrap();
    let frame_img = image::load_from_memory(&tl_frame.bytes).unwrap().to_rgba8();
    let tl_opaque = frame_img.get_pixel(72, 32).0;
    let orig_opaque = banner.get_pixel(72, 32).0;
    assert!(
        tl_opaque[0].abs_diff(orig_opaque[0]) <= 20
            && tl_opaque[1].abs_diff(orig_opaque[1]) <= 20
            && tl_opaque[2].abs_diff(orig_opaque[2]) <= 20,
        "timeline frame must render AVIF content, got {:?} vs {:?}",
        tl_opaque,
        orig_opaque
    );

    // 5. Shared asset library imports AVIF as image and generates real (non-placeholder) thumbnail
    let solid_red = RgbaImage::from_pixel(64, 64, Rgba([230, 30, 30, 255]));
    let red_avif = dir.join("solid_red.avif");
    let red_bytes = encode_avif_rgba8(64, 64, solid_red.as_raw(), 90, 8).unwrap();
    fs::write(&red_avif, &red_bytes).unwrap();
    let entry = app
        .save_asset_to_library(SaveAssetToLibraryRequest {
            source_path: red_avif.to_string_lossy().to_string(),
            title: "Red AVIF Swatch".to_string(),
            kind: None, // Auto-detect from .avif extension
            recipe: AssetCreationRecipe {
                tags: vec!["avif".to_string()],
                ..AssetCreationRecipe::default()
            },
            source_project: Some(project.document.id.clone()),
        })
        .unwrap();
    assert_eq!(entry.kind, AssetLibraryKind::Image);
    let thumb_bytes = app
        .read_asset_library_thumbnail(&entry.id)
        .expect("read real AVIF thumbnail")
        .expect("AVIF entry must have thumbnail bytes");
    let thumb = image::load_from_memory(&thumb_bytes).unwrap().to_rgba8();
    let center = thumb.get_pixel(thumb.width() / 2, thumb.height() / 2).0;
    assert!(
        center[0] > 180 && center[1] < 70 && center[2] < 70,
        "asset library thumbnail must show real red AVIF pixels (not neutral placeholder), got {:?}",
        center
    );

    // 6. Corrupt & spoofed .avif files fail cleanly without panicking or falling back to video
    let spoofed_png_as_avif = dir.join("spoofed.avif");
    write_png(&spoofed_png_as_avif, &opaque);
    assert!(
        app.add_media_assets(
            &project.document.id,
            &[spoofed_png_as_avif.to_string_lossy().to_string()],
            "test",
        )
        .is_err(),
        "PNG renamed to .avif must fail probe instead of silently succeeding or turning into video"
    );
    assert!(decode_image_file(&spoofed_png_as_avif).is_err());

    let truncated_avif = dir.join("truncated.avif");
    fs::write(&truncated_avif, &avif_bytes[..avif_bytes.len().min(48)]).unwrap();
    assert!(inspect_image_file_metadata(&truncated_avif).is_err());
    assert!(decode_image_file(&truncated_avif).is_err());

    // Shared asset library must reject spoofed/truncated .avif explicitly instead of placeholder fallback
    assert!(
        app.save_asset_to_library(SaveAssetToLibraryRequest {
            source_path: spoofed_png_as_avif.to_string_lossy().to_string(),
            title: "Spoofed AVIF".to_string(),
            kind: None,
            recipe: AssetCreationRecipe::default(),
            source_project: None,
        })
        .is_err(),
        "asset library must reject PNG renamed to .avif"
    );
    assert!(
        app.save_asset_to_library(SaveAssetToLibraryRequest {
            source_path: truncated_avif.to_string_lossy().to_string(),
            title: "Truncated AVIF".to_string(),
            kind: None,
            recipe: AssetCreationRecipe::default(),
            source_project: None,
        })
        .is_err(),
        "asset library must reject truncated .avif"
    );

    // Compare engine must fail cleanly when a layer points to a corrupt .avif
    let bad_proj = app
        .create_project(
            "bad-avif-compare".to_string(),
            CanvasSpec {
                width: 64,
                height: 48,
                fps: 30,
                background_hex: "#00000000".to_string(),
            },
            "test",
        )
        .unwrap();
    app.add_layer(
        &bad_proj.document.id,
        "Corrupt AVIF".to_string(),
        LayerKind::Image,
        Some(truncated_avif.to_string_lossy().to_string()),
        "test",
    )
    .unwrap();
    assert!(app
        .compare_project_export_candidates(
            &bad_proj.document.id,
            &ExportComparisonRequest::default()
        )
        .is_err());

    // 7. Original AVIF source bytes remain bit-for-bit untouched after all operations
    assert_eq!(fs::read(&avif_path).unwrap(), avif_bytes);
    assert_eq!(fs::read(&opaque_avif_path).unwrap(), opaque_avif_bytes);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn avif_export_quality_speed_odd_dims_resize_and_atomic_protection() {
    let dir = make_temp_dir("export");
    let src_banner = build_alpha_banner(63, 47); // Odd dimensions for 4:2:0 boundary
    let src_png = dir.join("odd_banner.png");
    write_png(&src_png, &src_banner);

    let app = ShitateyaApp::default();
    let project = app
        .create_project(
            "avif-export".to_string(),
            CanvasSpec {
                width: 63,
                height: 47,
                fps: 30,
                background_hex: "#00000000".to_string(),
            },
            "test",
        )
        .unwrap();
    app.add_media_assets(
        &project.document.id,
        &[src_png.to_string_lossy().to_string()],
        "test",
    )
    .unwrap();
    app.add_layer(
        &project.document.id,
        "Banner".to_string(),
        LayerKind::Image,
        Some(src_png.to_string_lossy().to_string()),
        "test",
    )
    .unwrap();

    // Direct odd-dim alpha roundtrip
    let odd_avif = encode_avif_rgba8(63, 47, src_banner.as_raw(), 85, 8).unwrap();
    let odd_decoded = decode_avif_bytes(&odd_avif).unwrap();
    assert_eq!(odd_decoded.dimensions(), (63, 47));
    assert!(odd_decoded.get_pixel(4, 20).0[3] <= 2);
    assert!((i32::from(odd_decoded.get_pixel(22, 20).0[3]) - 128).abs() <= 8);
    assert!(odd_decoded.get_pixel(50, 20).0[3] >= 253);

    // Extreme qualities (1, 60, 80, 100) and speeds (1, 10)
    for (q, s) in [(1, 10), (60, 8), (80, 6), (100, 10)] {
        let out = dir.join(format!("q{q}_s{s}.avif"));
        let res = app
            .export_project_image_with_options(
                &project.document.id,
                out.to_str().unwrap(),
                ImageExportFormat::Avif,
                &ImageExportOptions {
                    quality: Some(q),
                    speed: Some(s),
                    ..ImageExportOptions::default()
                },
            )
            .unwrap();
        assert_eq!(res.format, ImageExportFormat::Avif);
        assert_eq!((res.width, res.height), (63, 47));
        let bytes = fs::read(&out).unwrap();
        assert!(is_avif_bytes(&bytes));
        assert_eq!(decode_avif_bytes(&bytes).unwrap().dimensions(), (63, 47));
    }

    // Quality monotonicity: q=95 > q=20 in both size and PSNR/SSIM on textured image
    let tex = build_opaque_banner(128, 96);
    let avif_q20 = encode_avif_rgba8(128, 96, tex.as_raw(), 20, 8).unwrap();
    let avif_q95 = encode_avif_rgba8(128, 96, tex.as_raw(), 95, 8).unwrap();
    assert!(
        avif_q95.len() > avif_q20.len(),
        "expected q=95 ({}) > q=20 ({})",
        avif_q95.len(),
        avif_q20.len()
    );
    let m20 = evaluate_roundtrip_metrics(
        tex.as_raw(),
        decode_avif_bytes(&avif_q20).unwrap().as_raw(),
        128,
        96,
    )
    .unwrap();
    let m95 = evaluate_roundtrip_metrics(
        tex.as_raw(),
        decode_avif_bytes(&avif_q95).unwrap().as_raw(),
        128,
        96,
    )
    .unwrap();
    assert!(
        m95.psnr_db > m20.psnr_db && m95.ssim > m20.ssim,
        "expected q=95 metrics (psnr={:.2}, ssim={:.4}) > q=20 (psnr={:.2}, ssim={:.4})",
        m95.psnr_db,
        m95.ssim,
        m20.psnr_db,
        m20.ssim
    );

    // Resize support on AVIF export
    let resized_out = dir.join("resized.avif");
    let resized = app
        .export_project_image_with_options(
            &project.document.id,
            resized_out.to_str().unwrap(),
            ImageExportFormat::Avif,
            &ImageExportOptions {
                quality: Some(80),
                speed: Some(8),
                output_width: Some(40),
                ..ImageExportOptions::default()
            },
        )
        .unwrap();
    assert_eq!(resized.width, 40);
    assert_eq!(
        decode_avif_bytes(&fs::read(&resized_out).unwrap())
            .unwrap()
            .width(),
        40
    );

    // Atomic protection: invalid options, empty path, and directory target preserve existing file & tmp
    let existing = dir.join("keep.avif");
    fs::write(&existing, b"ORIGINAL-AVIF-BYTES").unwrap();
    let pre_tmp = dir.join(".keep.avif.shitateya-tmp-99999-1");
    {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&pre_tmp)
            .unwrap();
        f.write_all(b"OTHER-PROCESS-TMP").unwrap();
    }
    for bad in [
        ImageExportOptions {
            quality: Some(0),
            ..ImageExportOptions::default()
        },
        ImageExportOptions {
            quality: Some(101),
            ..ImageExportOptions::default()
        },
        ImageExportOptions {
            speed: Some(0),
            ..ImageExportOptions::default()
        },
        ImageExportOptions {
            speed: Some(11),
            ..ImageExportOptions::default()
        },
    ] {
        assert!(app
            .export_project_image_with_options(
                &project.document.id,
                existing.to_str().unwrap(),
                ImageExportFormat::Avif,
                &bad
            )
            .is_err());
    }
    assert!(app
        .export_project_image(&project.document.id, "", ImageExportFormat::Avif)
        .is_err());
    assert!(app
        .export_project_image(
            &project.document.id,
            dir.to_str().unwrap(),
            ImageExportFormat::Avif
        )
        .is_err());
    assert_eq!(fs::read(&existing).unwrap(), b"ORIGINAL-AVIF-BYTES");
    assert_eq!(fs::read(&pre_tmp).unwrap(), b"OTHER-PROCESS-TMP");

    // Existing formats (PNG, JPEG, WebP) still export cleanly
    for (name, fmt) in [
        ("ok.png", ImageExportFormat::Png),
        ("ok.jpg", ImageExportFormat::Jpeg),
        ("ok.webp", ImageExportFormat::Webp),
    ] {
        let out = dir.join(name);
        let res = app
            .export_project_image(&project.document.id, out.to_str().unwrap(), fmt)
            .unwrap();
        assert_eq!(res.format, fmt);
        assert!(res.byte_size > 0);
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn compare_engine_metrics_alpha_warnings_budget_crop_and_out_dir() {
    let dir = make_temp_dir("compare");
    let banner = build_alpha_banner(64, 48);
    let src_png = dir.join("banner.png");
    write_png(&src_png, &banner);

    // Pure round-trip metric edge cases
    // 1. Hidden RGB garbage inside alpha=0 pixels must not distort PSNR/SSIM/max_err
    let garbage_a = RgbaImage::from_pixel(16, 16, Rgba([10, 20, 30, 0]));
    let garbage_b = RgbaImage::from_pixel(16, 16, Rgba([250, 100, 10, 0]));
    let m_hidden =
        evaluate_roundtrip_metrics(garbage_a.as_raw(), garbage_b.as_raw(), 16, 16).unwrap();
    assert_eq!(m_hidden.psnr_db, MAX_FINITE_PSNR_DB);
    assert_eq!(m_hidden.ssim, 1.0);
    assert_eq!(m_hidden.max_pixel_error, 0);
    assert!(!m_hidden.alpha_lost);

    // 2. Semi-transparent-only image flattened to opaque must trigger alpha_lost=true
    let semi_src = RgbaImage::from_pixel(8, 8, Rgba([200, 100, 50, 128]));
    let semi_opaque = RgbaImage::from_pixel(8, 8, Rgba([200, 100, 50, 255]));
    let m_semi_lost =
        evaluate_roundtrip_metrics(semi_src.as_raw(), semi_opaque.as_raw(), 8, 8).unwrap();
    assert!(m_semi_lost.source_has_alpha);
    assert!(m_semi_lost.alpha_lost);

    // 3. Tiny < 8px image produces finite metrics
    let tiny_a = RgbaImage::from_pixel(4, 3, Rgba([120, 150, 180, 255]));
    let m_tiny = evaluate_roundtrip_metrics(tiny_a.as_raw(), tiny_a.as_raw(), 4, 3).unwrap();
    assert_eq!(m_tiny.psnr_db, MAX_FINITE_PSNR_DB);
    assert_eq!(m_tiny.ssim, 1.0);

    // App-level comparison on a transparent-capable project canvas
    let app = ShitateyaApp::default();
    let project = app
        .create_project(
            "compare-alpha".to_string(),
            CanvasSpec {
                width: 64,
                height: 48,
                fps: 30,
                background_hex: "#00000000".to_string(),
            },
            "test",
        )
        .unwrap();
    app.add_media_assets(
        &project.document.id,
        &[src_png.to_string_lossy().to_string()],
        "test",
    )
    .unwrap();
    app.add_layer(
        &project.document.id,
        "Alpha Banner".to_string(),
        LayerKind::Image,
        Some(src_png.to_string_lossy().to_string()),
        "test",
    )
    .unwrap();

    let out_dir = dir.join("compare_out");
    let res = app
        .compare_project_export_candidates(
            &project.document.id,
            &ExportComparisonRequest {
                candidates: None, // Default 6 honest candidates
                target_max_bytes: None,
                crop: Some(CompareCropRect {
                    x: 8,
                    y: 8,
                    width: 48,
                    height: 32,
                }),
                require_alpha: None, // Auto-detect from source_has_alpha
                include_preview_base64: true,
                out_dir: Some(out_dir.to_string_lossy().to_string()),
            },
        )
        .unwrap();

    assert_eq!(res.candidates.len(), 6);
    assert_eq!(res.candidates[0].label, "PNG (lossless)");
    assert_eq!(res.candidates[1].label, "WebP (lossless)");
    assert_eq!(res.candidates[2].label, "JPEG q=85");
    assert_eq!(res.candidates[3].label, "AVIF q=60");
    assert_eq!(res.candidates[4].label, "AVIF q=75");
    assert_eq!(res.candidates[5].label, "AVIF q=85");
    assert!(res.baseline_png_bytes > 0);
    assert_eq!(res.candidates[0].psnr_db, MAX_FINITE_PSNR_DB);
    assert!(res.candidates[0].ssim >= 0.999999);
    assert_eq!(res.candidates[0].max_pixel_error, 0);
    assert!(!res.candidates[0].quality_applied);
    assert!(!res.candidates[1].quality_applied);
    assert!(res.candidates[2].quality_applied && !res.candidates[2].speed_applied);
    assert!(res.candidates[3].quality_applied && res.candidates[3].speed_applied);

    // Every metric is finite, preview PNG matches crop dims, and files are written to out_dir
    for c in &res.candidates {
        assert!(c.psnr_db.is_finite());
        assert!(c.ssim.is_finite() && (0.0..=1.0).contains(&c.ssim));
        assert!(c.savings_vs_png_percent.is_finite());
        assert!(c.preview_png_base64.is_some());
        let p_out = c.output_path.as_ref().expect("candidate file path");
        let p_prev = c.preview_output_path.as_ref().expect("preview file path");
        assert!(Path::new(p_out).is_file());
        let prev_img = image::open(p_prev).unwrap().to_rgba8();
        assert_eq!(prev_img.dimensions(), (48, 32));
    }

    assert!(
        res.source_has_alpha,
        "transparent banner must detect source alpha"
    );
    assert!(
        res.require_alpha_effective,
        "require_alpha=None must auto-protect transparency"
    );
    assert!(!res.candidates[0].alpha_lost);
    assert!(!res.candidates[1].alpha_lost);
    assert!(
        res.candidates[2].alpha_lost,
        "JPEG candidate must report alpha_lost=true on transparent banner"
    );
    assert!(res.candidates[2].alpha_match_rate < 1.0);
    assert!(
        !res.candidates[3].alpha_lost
            && !res.candidates[4].alpha_lost
            && !res.candidates[5].alpha_lost,
        "AVIF candidates must preserve transparency (alpha_lost=false)"
    );
    assert_ne!(
        res.recommended_index,
        Some(2),
        "JPEG must be excluded from recommendation when alpha is required"
    );

    // Explicit require_alpha=false allows JPEG into contention
    let allow_loss = app
        .compare_project_export_candidates(
            &project.document.id,
            &ExportComparisonRequest {
                candidates: Some(vec![ExportCandidateSpec {
                    label: Some("Only JPEG".to_string()),
                    format: ImageExportFormat::Jpeg,
                    quality: Some(85),
                    speed: None,
                }]),
                target_max_bytes: None,
                crop: Some(CompareCropRect {
                    x: 8,
                    y: 8,
                    width: 48,
                    height: 32,
                }),
                require_alpha: Some(false),
                include_preview_base64: false,
                out_dir: None,
            },
        )
        .unwrap();
    assert!(!allow_loss.require_alpha_effective);
    assert!(allow_loss.candidates[0].alpha_lost);
    assert_eq!(allow_loss.recommended_index, Some(0));

    // Solid color PNG is tiny while JPEG q=95 is larger -> savings_vs_png_percent must be negative
    let solid_proj = app
        .create_project(
            "compare-solid-negative-savings".to_string(),
            CanvasSpec {
                width: 64,
                height: 64,
                fps: 30,
                background_hex: "#2060c0".to_string(),
            },
            "test",
        )
        .unwrap();
    let neg_res = app
        .compare_project_export_candidates(
            &solid_proj.document.id,
            &ExportComparisonRequest {
                candidates: Some(vec![ExportCandidateSpec {
                    label: Some("JPEG q=95".to_string()),
                    format: ImageExportFormat::Jpeg,
                    quality: Some(95),
                    speed: None,
                }]),
                include_preview_base64: false,
                ..ExportComparisonRequest::default()
            },
        )
        .unwrap();
    assert!(
        neg_res.candidates[0].byte_size > neg_res.baseline_png_bytes
            && neg_res.candidates[0].savings_vs_png_percent < 0.0,
        "expected negative savings when JPEG ({}) > PNG ({}), got {}",
        neg_res.candidates[0].byte_size,
        neg_res.baseline_png_bytes,
        neg_res.candidates[0].savings_vs_png_percent
    );

    // Budget = 0 forces recommended_index = None (never fakes a recommendation)
    let zero_budget = app
        .compare_project_export_candidates(
            &project.document.id,
            &ExportComparisonRequest {
                candidates: Some(vec![ExportCandidateSpec {
                    label: Some("Only AVIF".to_string()),
                    format: ImageExportFormat::Avif,
                    quality: Some(70),
                    speed: Some(8),
                }]),
                target_max_bytes: Some(0),
                crop: None,
                require_alpha: None,
                include_preview_base64: false,
                out_dir: None,
            },
        )
        .unwrap();
    assert!(zero_budget.baseline_png_bytes > 0);
    assert!(zero_budget.recommended_index.is_none());
    assert!(!zero_budget.candidates[0].within_target_budget);
    assert!(zero_budget.candidates[0].preview_png_base64.is_none());

    // Existing file passed as out_dir must fail without overwriting
    let clash_file = dir.join("not_a_dir");
    fs::write(&clash_file, b"KEEP-ME").unwrap();
    assert!(app
        .compare_project_export_candidates(
            &project.document.id,
            &ExportComparisonRequest {
                candidates: Some(vec![ExportCandidateSpec {
                    label: None,
                    format: ImageExportFormat::Png,
                    quality: None,
                    speed: None,
                }]),
                out_dir: Some(clash_file.to_string_lossy().to_string()),
                ..ExportComparisonRequest::default()
            }
        )
        .is_err());
    assert_eq!(fs::read(&clash_file).unwrap(), b"KEEP-ME");

    // Invalid inputs fail cleanly
    for bad_req in [
        ExportComparisonRequest {
            candidates: Some(vec![]),
            ..ExportComparisonRequest::default()
        },
        ExportComparisonRequest {
            crop: Some(CompareCropRect {
                x: 0,
                y: 0,
                width: 0,
                height: 10,
            }),
            ..ExportComparisonRequest::default()
        },
        ExportComparisonRequest {
            crop: Some(CompareCropRect {
                x: 60,
                y: 0,
                width: 10,
                height: 10,
            }),
            ..ExportComparisonRequest::default()
        },
        ExportComparisonRequest {
            candidates: Some(vec![
                ExportCandidateSpec {
                    label: None,
                    format: ImageExportFormat::Png,
                    quality: None,
                    speed: None,
                },
                ExportCandidateSpec {
                    label: None,
                    format: ImageExportFormat::Avif,
                    quality: Some(101),
                    speed: Some(6),
                },
            ]),
            ..ExportComparisonRequest::default()
        },
    ] {
        assert!(app
            .compare_project_export_candidates(&project.document.id, &bad_req)
            .is_err());
    }

    // Opaque JPEG must report alpha_lost = false
    let opaque_img = build_opaque_banner(64, 48);
    let opaque_png = dir.join("opaque.png");
    write_png(&opaque_png, &opaque_img);
    let opaque_proj = app
        .create_project(
            "compare-opaque".to_string(),
            CanvasSpec {
                width: 64,
                height: 48,
                fps: 30,
                background_hex: "#202020".to_string(),
            },
            "test",
        )
        .unwrap();
    app.add_media_assets(
        &opaque_proj.document.id,
        &[opaque_png.to_string_lossy().to_string()],
        "test",
    )
    .unwrap();
    app.add_layer(
        &opaque_proj.document.id,
        "Opaque".to_string(),
        LayerKind::Image,
        Some(opaque_png.to_string_lossy().to_string()),
        "test",
    )
    .unwrap();
    let op_res = app
        .compare_project_export_candidates(
            &opaque_proj.document.id,
            &ExportComparisonRequest {
                candidates: Some(vec![
                    ExportCandidateSpec {
                        label: None,
                        format: ImageExportFormat::Jpeg,
                        quality: Some(85),
                        speed: None,
                    },
                    ExportCandidateSpec {
                        label: None,
                        format: ImageExportFormat::Avif,
                        quality: Some(75),
                        speed: Some(8),
                    },
                ]),
                include_preview_base64: false,
                ..ExportComparisonRequest::default()
            },
        )
        .unwrap();
    assert!(!op_res.source_has_alpha);
    assert!(!op_res.candidates[0].alpha_lost);
    assert!(op_res.recommended_index.is_some());

    let _ = fs::remove_dir_all(&dir);
}
