//! 利用者シナリオ: タイムライン クロマキー（グリーンバック／ブルーバック透過 + スピル抑制 +
//! マットフェザー・収縮）＆ ルマキー（黒背景抜き）の `.sht` 永続化および
//! プレビュー PNG vs 実書き出し MP4 映像パリティ検証（Issue #445）。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipKeyerSpec, ClipPlacementMode, ClipTransform,
    ExportQuality, KeyerMode, LumaKeyMode, TimelineClip, VideoEncodingSettings, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_chroma_luma_445_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        fs::create_dir_all(&root).expect("create temp scenario dir");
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

/// V1 background plate: vivid crimson-red left half + deep royal-blue right half
/// (strongly distinct from green `#00ff00` and black `#000000` so background show-through
/// is immediately unambiguous).
fn write_vivid_red_blue_background(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        let v = f64::from(y) / f64::from(height.max(1));
        for x in 0..width {
            let u = f64::from(x) / f64::from(width.max(1));
            let (r, g, b) = if u < 0.5 {
                // Vivid crimson-orange gradient
                (224.0 - 20.0 * v, 42.0 + 18.0 * v, 52.0 + 16.0 * v)
            } else {
                // Deep cobalt-blue gradient
                (38.0 + 14.0 * v, 64.0 + 26.0 * v, 218.0 - 18.0 * v)
            };
            img.put_pixel(
                x,
                y,
                Rgba([
                    r.clamp(0.0, 255.0).round() as u8,
                    g.clamp(0.0, 255.0).round() as u8,
                    b.clamp(0.0, 255.0).round() as u8,
                    255,
                ]),
            );
        }
    }
    img.save(path).expect("save V1 background plate");
}

/// V2 green-screen foreground plate (`#00ff00` background):
/// - Outer region: pure studio green `#00ff00`
/// - Middle halo ring around subject: warm skin tone contaminated with strong green spill (`G > avg(R,B)`)
/// - Inner subject core: clean warm skin / bright white shirt
fn write_green_screen_subject_plate(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    let cx = f64::from(width) * 0.5;
    let cy = f64::from(height) * 0.5;
    let rx = f64::from(width) * 0.28;
    let ry = f64::from(height) * 0.34;

    for y in 0..height {
        let dy = (f64::from(y) - cy) / ry;
        for x in 0..width {
            let dx = (f64::from(x) - cx) / rx;
            let dist = dx.hypot(dy);
            let px = if dist <= 0.62 {
                // Clean inner subject: upper warm skin, lower bright white shirt
                if f64::from(y) < cy {
                    Rgba([226, 178, 146, 255])
                } else {
                    Rgba([242, 240, 236, 255])
                }
            } else if dist <= 0.92 {
                // Green-spill halo on foreground subject edge (opaque warm skin with +42.5 green excess)
                Rgba([235, 225, 130, 255])
            } else {
                // Pure studio green screen background
                Rgba([0, 255, 0, 255])
            };
            img.put_pixel(x, y, px);
        }
    }
    img.save(path).expect("save V2 green-screen subject plate");
}

/// V2 black-background bright graphic plate for Luma Key testing.
fn write_black_luma_graphic_plate(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    let cx = f64::from(width) * 0.5;
    let cy = f64::from(height) * 0.5;
    let rx = f64::from(width) * 0.25;
    let ry = f64::from(height) * 0.30;

    for y in 0..height {
        let dy = (f64::from(y) - cy) / ry;
        for x in 0..width {
            let dx = (f64::from(x) - cx) / rx;
            let dist = dx.hypot(dy);
            let px = if dist <= 0.80 {
                // Bright golden-white graphic badge
                Rgba([248, 232, 168, 255])
            } else if dist <= 1.0 {
                let t = 1.0 - (dist - 0.80) / 0.20;
                Rgba([
                    (248.0 * t + 6.0 * (1.0 - t)).round() as u8,
                    (232.0 * t + 6.0 * (1.0 - t)).round() as u8,
                    (168.0 * t + 8.0 * (1.0 - t)).round() as u8,
                    255,
                ])
            } else {
                // Near-black background
                Rgba([6, 6, 8, 255])
            };
            img.put_pixel(x, y, px);
        }
    }
    img.save(path).expect("save V2 black luma graphic plate");
}

/// V2 blue-screen foreground plate (`#0047bb`) with bright warm subject.
fn write_blue_screen_subject_plate(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    let cx = f64::from(width) * 0.5;
    let cy = f64::from(height) * 0.5;
    let rx = f64::from(width) * 0.24;
    let ry = f64::from(height) * 0.32;

    for y in 0..height {
        let dy = (f64::from(y) - cy) / ry;
        for x in 0..width {
            let dx = (f64::from(x) - cx) / rx;
            let dist = dx.hypot(dy);
            let px = if dist <= 0.85 {
                Rgba([238, 198, 118, 255])
            } else {
                Rgba([0, 71, 187, 255])
            };
            img.put_pixel(x, y, px);
        }
    }
    img.save(path).expect("save V2 blue-screen subject plate");
}

fn make_clip(id: &str, name: &str, path: &Path, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: path.to_string_lossy().to_string(),
        start_ms: 0,
        duration_ms,
        source_in_ms: 0,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: true,
        fit_mode: None,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn extract_mp4_frame_rgba(mp4_path: &Path, frame_index: u32) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg available");
    let out = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-i",
            mp4_path.to_str().expect("utf8 mp4 path"),
            "-vf",
            &format!("select=eq(n\\,{frame_index})"),
            "-vframes",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .expect("run ffmpeg frame extraction");
    assert!(
        out.status.success() && !out.stdout.is_empty(),
        "ffmpeg frame extraction failed (frame {frame_index}): {}",
        String::from_utf8_lossy(&out.stderr)
    );
    image::load_from_memory_with_format(&out.stdout, ImageFormat::Png)
        .expect("decode extracted png")
        .to_rgba8()
}

fn compute_psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(
        a.dimensions(),
        b.dimensions(),
        "image dimensions must match"
    );
    let mut sum_sq = 0.0_f64;
    let count = f64::from(a.width()) * f64::from(a.height()) * 3.0;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let diff = f64::from(pa[ch]) - f64::from(pb[ch]);
            sum_sq += diff * diff;
        }
    }
    let mse = sum_sq / count.max(1.0);
    if mse <= 1e-12 {
        99.9
    } else {
        10.0 * (255.0 * 255.0 / mse).log10()
    }
}

fn compute_ssim(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(
        a.dimensions(),
        b.dimensions(),
        "image dimensions must match"
    );
    let w = a.width() as usize;
    let h = a.height() as usize;
    let luma = |img: &RgbaImage| -> Vec<f64> {
        img.pixels()
            .map(|p| 0.2126 * f64::from(p[0]) + 0.7152 * f64::from(p[1]) + 0.0722 * f64::from(p[2]))
            .collect()
    };
    let la = luma(a);
    let lb = luma(b);

    let c1 = (0.01 * 255.0_f64).powi(2);
    let c2 = (0.03 * 255.0_f64).powi(2);
    let block = 8usize;
    let mut ssim_sum = 0.0_f64;
    let mut blocks = 0usize;

    let mut by = 0;
    while by + block <= h {
        let mut bx = 0;
        while bx + block <= w {
            let n = (block * block) as f64;
            let mut mean_a = 0.0;
            let mut mean_b = 0.0;
            for dy in 0..block {
                let row = (by + dy) * w + bx;
                for dx in 0..block {
                    mean_a += la[row + dx];
                    mean_b += lb[row + dx];
                }
            }
            mean_a /= n;
            mean_b /= n;

            let mut var_a = 0.0;
            let mut var_b = 0.0;
            let mut cov = 0.0;
            for dy in 0..block {
                let row = (by + dy) * w + bx;
                for dx in 0..block {
                    let da = la[row + dx] - mean_a;
                    let db = lb[row + dx] - mean_b;
                    var_a += da * da;
                    var_b += db * db;
                    cov += da * db;
                }
            }
            var_a /= n;
            var_b /= n;
            cov /= n;

            let num = (2.0 * mean_a * mean_b + c1) * (2.0 * cov + c2);
            let den = (mean_a * mean_a + mean_b * mean_b + c1) * (var_a + var_b + c2);
            ssim_sum += num / den;
            blocks += 1;
            bx += block;
        }
        by += block;
    }

    if blocks == 0 {
        1.0
    } else {
        (ssim_sum / (blocks as f64)).clamp(0.0, 1.0)
    }
}

fn green_excess(px: &Rgba<u8>) -> f64 {
    f64::from(px[1]) - (f64::from(px[0]) + f64::from(px[2])) * 0.5
}

fn export_master_mp4(
    app: &ShitateyaApp,
    project_id: &str,
    output_path: &Path,
    width: u32,
    height: u32,
    fps: u32,
) {
    let export_spec = VideoExportSpec {
        output_path: output_path.to_string_lossy().to_string(),
        width,
        height,
        fps,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let encoding = VideoEncodingSettings {
        quality: ExportQuality::Master,
        ..VideoEncodingSettings::default()
    };
    let outcome = app
        .export_video_with_encoding(project_id, &export_spec, &encoding)
        .expect("export real mp4");
    assert!(outcome.executed_ffmpeg, "expected real ffmpeg execution");
}

fn maybe_dump_evidence(label: &str, preview_img: &RgbaImage, mp4_img: &RgbaImage) {
    if let Ok(dump_dir) = std::env::var("SHITATEYA_PARITY_445_DUMP_DIR") {
        let dump_root = PathBuf::from(dump_dir);
        let _ = fs::create_dir_all(&dump_root);
        let _ = preview_img.save(dump_root.join(format!("{label}_preview.png")));
        let _ = mp4_img.save(dump_root.join(format!("{label}_mp4.png")));
    }
}

#[test]
fn scenario_1_chroma_key_green_screen_spill_persistence_and_preview_mp4_parity() {
    let dir = TempDir::new("chroma_green");
    let (w, h, fps) = (320, 180, 30);
    let bg_path = dir.path("v1_bg.png");
    let fg_path = dir.path("v2_green_fg.png");
    let sht_path = dir.path("chroma_key_project.sht");
    let mp4_path = dir.path("chroma_key_export.mp4");
    let mp4_no_spill_path = dir.path("chroma_key_no_spill.mp4");

    write_vivid_red_blue_background(&bg_path, w, h);
    write_green_screen_subject_plate(&fg_path, w, h);

    let app = ShitateyaApp::with_in_memory_presets();
    let project = app
        .create_project(
            "Chroma Key Parity 445".to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps,
                background_hex: "#101114".to_string(),
            },
            "test",
        )
        .expect("create project");
    let project_id = project.document.id;

    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("clip_bg", "V1 Background", &bg_path, 1_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add V1 background");
    app.add_timeline_clip(
        &project_id,
        "v2",
        make_clip("clip_fg", "V2 Green Subject", &fg_path, 1_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add V2 foreground");

    // Baseline without spill suppression (for quantitative spill measurement)
    let no_spill_spec = ClipKeyerSpec {
        enabled: true,
        mode: KeyerMode::Chroma,
        key_color: [0, 255, 0],
        similarity: 0.28,
        smoothness: 0.08,
        spill_suppression: 0.0,
        edge_feather: 0.12,
        ..ClipKeyerSpec::default()
    };
    app.set_clip_keyer(&project_id, "clip_fg", Some(no_spill_spec), "test")
        .expect("set baseline keyer without spill suppression");
    let no_spill_preview = image::load_from_memory_with_format(
        &app.render_timeline_frame(&project_id, 500, None)
            .expect("render baseline preview")
            .bytes,
        ImageFormat::Png,
    )
    .expect("decode baseline preview")
    .to_rgba8();
    export_master_mp4(&app, &project_id, &mp4_no_spill_path, w, h, fps);
    let no_spill_mp4 = extract_mp4_frame_rgba(&mp4_no_spill_path, 15);

    // Full Chroma Key with strong Spill Suppression + Matte Feather
    let keyer_spec = ClipKeyerSpec {
        enabled: true,
        mode: KeyerMode::Chroma,
        key_color: [0, 255, 0],
        similarity: 0.28,
        smoothness: 0.08,
        spill_suppression: 0.85,
        edge_choke: 0.0,
        edge_feather: 0.12,
        invert: false,
        bypassed: false,
        ..ClipKeyerSpec::default()
    };
    app.set_clip_keyer(&project_id, "clip_fg", Some(keyer_spec.clone()), "test")
        .expect("set chroma keyer with spill suppression");

    // 1. Save `.sht` and reopen in a brand-new ShitateyaApp to verify full persistence
    app.save_project_to_path(&project_id, sht_path.to_str().unwrap())
        .expect("save .sht project");
    let reopened_app = ShitateyaApp::with_in_memory_presets();
    let reopened_project = reopened_app
        .open_project_from_path(sht_path.to_str().unwrap(), "test")
        .expect("reopen .sht project");
    let reopened_id = reopened_project.document.id;
    let reopened_tl = reopened_app
        .get_timeline(&reopened_id)
        .expect("get reopened timeline");
    assert_eq!(
        reopened_tl.clip_keyer("clip_fg"),
        Some(&keyer_spec),
        "ClipKeyerSpec must survive .sht save/open roundtrip identically"
    );

    // 2. Render Preview PNG & Export real MP4 from reopened `.sht` project
    let preview_frame = reopened_app
        .render_timeline_frame(&reopened_id, 500, None)
        .expect("render keyed preview png");
    let preview_img = image::load_from_memory_with_format(&preview_frame.bytes, ImageFormat::Png)
        .expect("decode preview png")
        .to_rgba8();

    export_master_mp4(&reopened_app, &reopened_id, &mp4_path, w, h, fps);
    let mp4_img = extract_mp4_frame_rgba(&mp4_path, 15);
    maybe_dump_evidence("chroma_green", &preview_img, &mp4_img);

    // 3. Assert V1 red (left) & blue (right) background clearly shows through keyed green areas
    for (label, img) in [("Preview PNG", &preview_img), ("Exported MP4", &mp4_img)] {
        let left_bg = img.get_pixel(24, 24);
        assert!(
            left_bg[0] > 180 && left_bg[1] < 90,
            "{label}: left green-screen area must reveal V1 crimson background, got {left_bg:?}"
        );
        let right_bg = img.get_pixel(w - 24, 24);
        assert!(
            right_bg[2] > 175 && right_bg[1] < 110,
            "{label}: right green-screen area must reveal V1 cobalt-blue background, got {right_bg:?}"
        );

        // Foreground skin subject in center must remain intact (not replaced by V1 background)
        let skin_px = img.get_pixel(w / 2, h / 2 - 12);
        assert!(
            skin_px[0] > 200 && skin_px[1] > 155 && skin_px[2] > 125,
            "{label}: foreground warm skin subject must stay intact, got {skin_px:?}"
        );
    }

    // 4. Assert green spill on the halo ring around the subject is measurably reduced
    let halo_x = (w / 2) + ((f64::from(w) * 0.28 * 0.76).round() as u32);
    let halo_y = h / 2;
    let preview_spill_before = green_excess(no_spill_preview.get_pixel(halo_x, halo_y));
    let preview_spill_after = green_excess(preview_img.get_pixel(halo_x, halo_y));
    let mp4_spill_before = green_excess(no_spill_mp4.get_pixel(halo_x, halo_y));
    let mp4_spill_after = green_excess(mp4_img.get_pixel(halo_x, halo_y));
    assert!(
        preview_spill_before > 30.0 && preview_spill_after < preview_spill_before * 0.35,
        "Preview green spill must be strongly suppressed: before={preview_spill_before:.2}, after={preview_spill_after:.2}"
    );
    assert!(
        mp4_spill_before > 25.0 && mp4_spill_after < mp4_spill_before * 0.40,
        "MP4 green spill must be strongly suppressed: before={mp4_spill_before:.2}, after={mp4_spill_after:.2}"
    );

    // 5. Assert Preview PNG vs Exported MP4 parity (PSNR >= 35 dB, SSIM >= 0.96)
    let psnr = compute_psnr_db(&preview_img, &mp4_img);
    let ssim = compute_ssim(&preview_img, &mp4_img);
    eprintln!(
        "[Issue #445 Scenario 1 - Green Screen Chroma Key] PSNR={psnr:.2} dB, SSIM={ssim:.4}, spill(preview)={preview_spill_before:.1}->{preview_spill_after:.1}, spill(mp4)={mp4_spill_before:.1}->{mp4_spill_after:.1}"
    );
    assert!(
        psnr >= 35.0,
        "Chroma Key Preview vs MP4 PSNR must be >= 35.0 dB, got {psnr:.2} dB"
    );
    assert!(
        ssim >= 0.96,
        "Chroma Key Preview vs MP4 SSIM must be >= 0.96, got {ssim:.4}"
    );
}

#[test]
fn scenario_2_luma_key_black_cutout_persistence_and_preview_mp4_parity() {
    let dir = TempDir::new("luma_black");
    let (w, h, fps) = (320, 180, 30);
    let bg_path = dir.path("v1_bg.png");
    let fg_path = dir.path("v2_black_luma_fg.png");
    let sht_path = dir.path("luma_key_project.sht");
    let mp4_path = dir.path("luma_key_export.mp4");

    write_vivid_red_blue_background(&bg_path, w, h);
    write_black_luma_graphic_plate(&fg_path, w, h);

    let app = ShitateyaApp::with_in_memory_presets();
    let project = app
        .create_project(
            "Luma Key Parity 445".to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps,
                background_hex: "#101114".to_string(),
            },
            "test",
        )
        .expect("create project");
    let project_id = project.document.id;

    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("clip_bg", "V1 Background", &bg_path, 1_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add V1 background");
    app.add_timeline_clip(
        &project_id,
        "v2",
        make_clip("clip_logo", "V2 Black Luma Logo", &fg_path, 1_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add V2 black luma clip");

    let luma_spec = ClipKeyerSpec {
        enabled: true,
        mode: KeyerMode::Luma,
        luma_mode: LumaKeyMode::Black,
        luma_min: 0.14,
        luma_max: 1.0,
        luma_softness: 0.10,
        edge_choke: 0.15,
        edge_feather: 0.08,
        invert: false,
        bypassed: false,
        ..ClipKeyerSpec::default()
    };
    app.set_clip_keyer(&project_id, "clip_logo", Some(luma_spec.clone()), "test")
        .expect("set luma keyer");

    // Persist to `.sht` and reload in fresh app
    app.save_project_to_path(&project_id, sht_path.to_str().unwrap())
        .expect("save luma .sht");
    let reopened_app = ShitateyaApp::with_in_memory_presets();
    let reopened_project = reopened_app
        .open_project_from_path(sht_path.to_str().unwrap(), "test")
        .expect("reopen luma .sht");
    let reopened_id = reopened_project.document.id;
    let reopened_tl = reopened_app
        .get_timeline(&reopened_id)
        .expect("get reopened timeline");
    assert_eq!(reopened_tl.clip_keyer("clip_logo"), Some(&luma_spec));

    let preview_frame = reopened_app
        .render_timeline_frame(&reopened_id, 500, None)
        .expect("render luma preview");
    let preview_img = image::load_from_memory_with_format(&preview_frame.bytes, ImageFormat::Png)
        .expect("decode luma preview")
        .to_rgba8();

    export_master_mp4(&reopened_app, &reopened_id, &mp4_path, w, h, fps);
    let mp4_img = extract_mp4_frame_rgba(&mp4_path, 15);
    maybe_dump_evidence("luma_black", &preview_img, &mp4_img);

    for (label, img) in [("Preview PNG", &preview_img), ("Exported MP4", &mp4_img)] {
        // Outer black area on V2 must be transparent -> V1 crimson/cobalt shows through
        let left_bg = img.get_pixel(24, 24);
        assert!(
            left_bg[0] > 180 && left_bg[1] < 90,
            "{label}: black luma background left must reveal V1 red, got {left_bg:?}"
        );
        let right_bg = img.get_pixel(w - 24, 24);
        assert!(
            right_bg[2] > 175 && right_bg[1] < 110,
            "{label}: black luma background right must reveal V1 blue, got {right_bg:?}"
        );
        // Center bright logo remains golden-white
        let logo_px = img.get_pixel(w / 2, h / 2);
        assert!(
            logo_px[0] > 220 && logo_px[1] > 205 && logo_px[2] > 140,
            "{label}: center bright logo must remain intact, got {logo_px:?}"
        );
    }

    let psnr = compute_psnr_db(&preview_img, &mp4_img);
    let ssim = compute_ssim(&preview_img, &mp4_img);
    eprintln!("[Issue #445 Scenario 2 - Black Luma Key] PSNR={psnr:.2} dB, SSIM={ssim:.4}");
    assert!(
        psnr >= 35.0,
        "Luma Key Preview vs MP4 PSNR must be >= 35.0 dB, got {psnr:.2} dB"
    );
    assert!(
        ssim >= 0.96,
        "Luma Key Preview vs MP4 SSIM must be >= 0.96, got {ssim:.4}"
    );
}

#[test]
fn scenario_3_blue_screen_split_inheritance_and_bypass_roundtrip() {
    let dir = TempDir::new("blue_screen_split");
    let (w, h, fps) = (320, 180, 30);
    let bg_path = dir.path("v1_bg.png");
    let fg_path = dir.path("v2_blue_fg.png");
    let mp4_path = dir.path("blue_key_export.mp4");

    write_vivid_red_blue_background(&bg_path, w, h);
    write_blue_screen_subject_plate(&fg_path, w, h);

    let app = ShitateyaApp::with_in_memory_presets();
    let project = app
        .create_project(
            "Blue Screen & Split 445".to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps,
                background_hex: "#101114".to_string(),
            },
            "test",
        )
        .expect("create project");
    let project_id = project.document.id;

    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("clip_bg", "V1 Background", &bg_path, 1_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add V1");
    app.add_timeline_clip(
        &project_id,
        "v2",
        make_clip("clip_blue", "V2 Blue Subject", &fg_path, 1_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add V2");

    let blue_spec = ClipKeyerSpec {
        enabled: true,
        mode: KeyerMode::Chroma,
        key_color: [0, 71, 187],
        similarity: 0.25,
        smoothness: 0.08,
        spill_suppression: 0.70,
        ..ClipKeyerSpec::default()
    };
    app.set_clip_keyer(&project_id, "clip_blue", Some(blue_spec.clone()), "test")
        .expect("set blue screen keyer");

    // Split clip at 500ms -> right-half clip must inherit ClipKeyerSpec
    let (split_seq, right_clip_id) = app
        .split_timeline_clip(&project_id, "v2", "clip_blue", 500, None, "test")
        .expect("split keyed clip");
    assert_eq!(split_seq.clip_keyer("clip_blue"), Some(&blue_spec));
    assert_eq!(split_seq.clip_keyer(&right_clip_id), Some(&blue_spec));

    // Verify right half renders blue-screen keyed identically between Preview & Export
    let preview_frame = app
        .render_timeline_frame(&project_id, 700, None)
        .expect("render split right-half preview");
    let preview_img = image::load_from_memory_with_format(&preview_frame.bytes, ImageFormat::Png)
        .expect("decode blue preview")
        .to_rgba8();
    export_master_mp4(&app, &project_id, &mp4_path, w, h, fps);
    let mp4_img = extract_mp4_frame_rgba(&mp4_path, 21);

    let left_bg = mp4_img.get_pixel(24, 24);
    assert!(
        left_bg[0] > 180 && left_bg[2] < 100,
        "Blue-screen area on split right half must reveal V1 crimson, got {left_bg:?}"
    );
    let psnr = compute_psnr_db(&preview_img, &mp4_img);
    let ssim = compute_ssim(&preview_img, &mp4_img);
    eprintln!("[Issue #445 Scenario 3 - Blue Screen + Split] PSNR={psnr:.2} dB, SSIM={ssim:.4}");
    assert!(psnr >= 34.0, "Blue screen PSNR={psnr:.2} dB < 34.0");
    assert!(ssim >= 0.96, "Blue screen SSIM={ssim:.4} < 0.96");

    // Bypass toggle preserves config in sequence while turning off keying
    let bypassed_spec = ClipKeyerSpec {
        bypassed: true,
        ..blue_spec
    };
    app.set_clip_keyer(&project_id, &right_clip_id, Some(bypassed_spec), "test")
        .expect("bypass keyer");
    let bypassed_preview = image::load_from_memory_with_format(
        &app.render_timeline_frame(&project_id, 700, None)
            .expect("render bypassed preview")
            .bytes,
        ImageFormat::Png,
    )
    .expect("decode bypassed preview")
    .to_rgba8();
    let bypassed_corner = bypassed_preview.get_pixel(24, 24);
    assert!(
        bypassed_corner[2] > 160 && bypassed_corner[0] < 40,
        "Bypassed blue screen must show original blue corner, got {bypassed_corner:?}"
    );
}
