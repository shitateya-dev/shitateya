//! 利用者シナリオ: 高度色補正 6 種（フィルムルック・ノード構成・HSL 特定色・選択的カラーカーブ・
//! パワーウィンドウ・3D `.cube` LUT）＋ カラオケ／番組風字幕の `.sht` 永続化および
//! プレビュー PNG vs 実書き出し MP4 映像パリティ検証（Issue #411）。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipAdvancedColorSpec, ClipColorAdjustment, ClipLutSpec, ClipPlacementMode,
    ClipTransform, ColorCurvePoint, ColorCurvesSpec, ColorNodeGraphSpec, ColorNodeKind,
    ColorNodeTopology, ColorPipelineNode, CustomLutEntry, ExportQuality, FilmGrainSize,
    FilmLookSpec, HslQualifierGrade, HslQualifierSpec, KaraokeMode, KaraokeSubtitleSpec,
    PowerWindowGrade, PowerWindowShape, PowerWindowSpec, SerialCustomGradeDelta, SubtitleAnimation,
    SubtitleCue, SubtitlePosition, SubtitleStyle, TimelineClip, VideoEncodingSettings,
    VideoExportSpec,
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
            "shitateya_parity_411_{label}_{}_{}",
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

/// Generates a rich 320x180 synthetic studio test plate containing:
/// - Smooth dark-to-bright sky gradient with a bright specular lamp (exercises Halation & Bloom)
/// - Vivid calibrated color blocks: Red, Skin-warm, Green foliage, Cyan-Blue sky, Purple
/// - Midtone neutral gradient band (exercises Film Grain, Power Windows, Lum-vs-Sat)
fn write_studio_test_plate(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    let swatches: [(f64, f64, f64); 5] = [
        (218.0, 42.0, 48.0),   // Crimson
        (212.0, 156.0, 122.0), // Warm Skin
        (54.0, 174.0, 72.0),   // Foliage Green
        (48.0, 128.0, 224.0),  // Deep Sky Blue
        (176.0, 68.0, 188.0),  // Magenta
    ];
    let smoothstep = |edge0: f64, edge1: f64, x: f64| -> f64 {
        let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
        t * t * (3.0 - 2.0 * t)
    };
    let lerp3 = |a: (f64, f64, f64), b: (f64, f64, f64), t: f64| -> (f64, f64, f64) {
        (
            a.0 + (b.0 - a.0) * t,
            a.1 + (b.1 - a.1) * t,
            a.2 + (b.2 - a.2) * t,
        )
    };
    for y in 0..height {
        let v = f64::from(y) / f64::from(height.max(1));
        for x in 0..width {
            let u = f64::from(x) / f64::from(width.max(1));
            // Region 1: Night/dusk sky with bright specular lamp (exercises Halation & Bloom)
            let lamp_dx = (u - 0.28) * 1.77;
            let lamp_dy = v - 0.22;
            let dist = lamp_dx.hypot(lamp_dy);
            let core = 1.0 - smoothstep(0.055, 0.085, dist);
            let glow = (-dist * dist * 42.0).exp();
            let sky_base = (
                28.0 + 40.0 * u + glow * 160.0,
                45.0 + 70.0 * (1.0 - v) + glow * 150.0,
                95.0 + 115.0 * (1.0 - v) + glow * 110.0,
            );
            let sky_rgb = lerp3(sky_base, (255.0, 250.0, 240.0), core);

            // Region 2: 5 optically anti-aliased calibrated color swatches
            let pos = (u * 5.0).clamp(0.0, 4.9999);
            let idx = pos.floor() as usize;
            let frac = pos - (idx as f64);
            let swatch_rgb = if frac > 0.90 && idx + 1 < swatches.len() {
                let blend = smoothstep(0.90, 1.0, frac);
                lerp3(swatches[idx], swatches[idx + 1], blend)
            } else {
                swatches[idx]
            };

            // Region 3: Smooth shadow-to-midtone ramp
            let ramp = u * 180.0 + 18.0;
            let ramp_rgb = (ramp * 0.92, ramp * 0.98, ramp * 1.08);

            let top_mid = lerp3(sky_rgb, swatch_rgb, smoothstep(0.42, 0.48, v));
            let (r, g, b) = lerp3(top_mid, ramp_rgb, smoothstep(0.75, 0.81, v));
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
    img.save(path).expect("save studio test plate png");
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

/// Global-windowed luminance SSIM (`8x8` non-overlapping blocks, Rec.709 Y) in `[0, 1]`.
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

fn mean_abs_channel_diff(a: &RgbaImage, b: &RgbaImage) -> f64 {
    let mut sum = 0.0_f64;
    let count = f64::from(a.width()) * f64::from(a.height()) * 3.0;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            sum += (f64::from(pa[ch]) - f64::from(pb[ch])).abs();
        }
    }
    sum / count.max(1.0)
}

fn setup_project_with_plate(
    app: &ShitateyaApp,
    plate_path: &Path,
    width: u32,
    height: u32,
    fps: u32,
    duration_ms: u32,
) -> String {
    let snapshot = app
        .create_project(
            "Export Parity #411".to_string(),
            CanvasSpec {
                width,
                height,
                fps,
                background_hex: "#141518".to_string(),
            },
            "test",
        )
        .expect("create project");
    let project_id = snapshot.document.id;

    let clip = TimelineClip {
        id: "clip_main".to_string(),
        name: "Studio Test Plate".to_string(),
        source_path: plate_path.to_string_lossy().to_string(),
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
    };
    app.add_timeline_clip(&project_id, "v1", clip, ClipPlacementMode::Exact, "test")
        .expect("add video clip");
    project_id
}

#[allow(clippy::too_many_arguments)]
fn roundtrip_sht_and_render_parity(
    app: &ShitateyaApp,
    project_id: &str,
    dir: &TempDir,
    label: &str,
    width: u32,
    height: u32,
    fps: u32,
    sample_frame_idx: u32,
    include_subtitles: bool,
) -> (RgbaImage, RgbaImage, ShitateyaApp, String) {
    let sht_path = dir.path(&format!("{label}.sht"));
    app.save_project_to_path(project_id, sht_path.to_str().unwrap())
        .expect("save .sht");

    let fresh_app = ShitateyaApp::with_in_memory_presets();
    let reopened = fresh_app
        .open_project_from_path(sht_path.to_str().unwrap(), "test")
        .expect("reopen .sht in fresh app");
    let reopened_id = reopened.document.id;

    let sample_time_ms = ((f64::from(sample_frame_idx) * 1_000.0) / f64::from(fps)).round() as u32;
    let preview_frame = fresh_app
        .render_timeline_frame(&reopened_id, sample_time_ms, None)
        .expect("render preview frame");
    let preview_img = image::load_from_memory_with_format(&preview_frame.bytes, ImageFormat::Png)
        .expect("decode preview png")
        .to_rgba8();

    let mp4_path = dir.path(&format!("{label}.mp4"));
    let export_spec = VideoExportSpec {
        output_path: mp4_path.to_string_lossy().to_string(),
        width,
        height,
        fps,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles,
    };
    let encoding = VideoEncodingSettings {
        quality: ExportQuality::Master,
        ..VideoEncodingSettings::default()
    };
    let outcome = fresh_app
        .export_video_with_encoding(&reopened_id, &export_spec, &encoding)
        .expect("export real mp4");
    assert!(
        outcome.executed_ffmpeg,
        "{label}: expected real ffmpeg export"
    );

    let export_img = extract_mp4_frame_rgba(&mp4_path, sample_frame_idx);

    // Optional visual evidence dump when SHITATEYA_PARITY_411_DUMP_DIR is set
    if let Ok(dump_dir) = std::env::var("SHITATEYA_PARITY_411_DUMP_DIR") {
        let dump_root = PathBuf::from(dump_dir);
        let _ = fs::create_dir_all(&dump_root);
        let _ = preview_img.save(dump_root.join(format!("{label}_preview.png")));
        let _ = export_img.save(dump_root.join(format!("{label}_export.png")));
    }

    (preview_img, export_img, fresh_app, reopened_id)
}

fn build_custom_warm_inversion_cube() -> String {
    // 2x2x2 3D `.cube` LUT that shifts shadows teal and highlights strong golden-amber
    [
        "# Custom Studio Test LUT",
        "TITLE \"Custom Warm Cyan Test\"",
        "LUT_3D_SIZE 2",
        "DOMAIN_MIN 0.0 0.0 0.0",
        "DOMAIN_MAX 1.0 1.0 1.0",
        "0.04 0.14 0.22",
        "0.95 0.28 0.12",
        "0.12 0.86 0.34",
        "0.98 0.90 0.24",
        "0.10 0.30 0.92",
        "0.92 0.36 0.80",
        "0.22 0.88 0.92",
        "1.00 0.94 0.78",
    ]
    .join("\n")
}

#[test]
fn issue_411_all_seven_effects_preview_export_parity_and_sht_persistence() {
    let dir = TempDir::new("all_7");
    let width = 480;
    let height = 270;
    let fps = 24;
    let duration_ms = 1_000;
    let sample_frame = 12; // 500ms

    let plate_path = dir.path("studio_plate.png");
    write_studio_test_plate(&plate_path, width, height);

    // 0. Plain baseline (no advanced color, no karaoke)
    let base_app = ShitateyaApp::with_in_memory_presets();
    let base_pid =
        setup_project_with_plate(&base_app, &plate_path, width, height, fps, duration_ms);
    let (_base_preview, base_export, _, _) = roundtrip_sht_and_render_parity(
        &base_app,
        &base_pid,
        &dir,
        "00_baseline",
        width,
        height,
        fps,
        sample_frame,
        false,
    );

    let mut report_rows: Vec<(String, f64, f64, f64, f64)> = Vec::new();

    // ---- 1. Film Look (Halation + Bloom + Cinema Print Finish + Vignette + Film Grain) ----
    {
        let app = ShitateyaApp::with_in_memory_presets();
        let pid = setup_project_with_plate(&app, &plate_path, width, height, fps, duration_ms);
        let film_spec = FilmLookSpec {
            enabled: true,
            preset_id: Some("neon_night_halation".to_string()),
            halation_strength: 0.82,
            halation_threshold: 0.65,
            halation_spread: 0.65,
            halation_hue_shift: -6.0,
            bloom_strength: 0.55,
            bloom_radius: 0.60,
            grain_amount: 0.22,
            grain_size: FilmGrainSize::Gauge35mm,
            warmth: 0.25,
            shadow_fade: 0.10,
            vignette: 0.42,
            split_tone: 0.45,
            monochrome: false,
        };
        app.set_clip_advanced_color(
            &pid,
            "clip_main",
            Some(ClipAdvancedColorSpec {
                film_look: Some(film_spec.clone()),
                ..Default::default()
            }),
            "test",
        )
        .expect("set film look");

        let (prev, exp, reopened_app, reopened_pid) = roundtrip_sht_and_render_parity(
            &app,
            &pid,
            &dir,
            "01_film_look",
            width,
            height,
            fps,
            sample_frame,
            false,
        );
        let reloaded_seq = reopened_app
            .get_timeline(&reopened_pid)
            .expect("reloaded timeline");
        assert_eq!(
            reloaded_seq
                .clip_advanced_color("clip_main")
                .and_then(|c| c.film_look.as_ref()),
            Some(&film_spec),
            "FilmLookSpec must survive .sht roundtrip"
        );

        let psnr_pe = compute_psnr_db(&prev, &exp);
        let ssim_pe = compute_ssim(&prev, &exp);
        let psnr_base = compute_psnr_db(&base_export, &exp);
        let diff_base = mean_abs_channel_diff(&base_export, &exp);
        report_rows.push((
            "1. Film Look (Halation+Bloom+Grain)".to_string(),
            psnr_pe,
            ssim_pe,
            psnr_base,
            diff_base,
        ));
        assert!(psnr_base < 28.0 && diff_base > 8.0, "Film Look must visibly change exported MP4 (psnr_base={psnr_base:.2}, diff={diff_base:.2})");
        assert!(
            psnr_pe >= 35.0,
            "Film Look Preview vs Export PSNR too low: {psnr_pe:.2} dB"
        );
        assert!(
            ssim_pe >= 0.96,
            "Film Look Preview vs Export SSIM too low: {ssim_pe:.4}"
        );
    }

    // ---- 2a. Color Node Graph (Serial custom node + Primary grade) ----
    {
        let app = ShitateyaApp::with_in_memory_presets();
        let pid = setup_project_with_plate(&app, &plate_path, width, height, fps, duration_ms);
        let node_graph = ColorNodeGraphSpec {
            version: 1,
            topology: ColorNodeTopology::Serial,
            nodes: vec![
                ColorPipelineNode {
                    id: "node_primary".to_string(),
                    kind: ColorNodeKind::Primary,
                    label: "プライマリ色調".to_string(),
                    bypassed: false,
                    removable: false,
                    grade_delta: None,
                    role_hint: None,
                },
                ColorPipelineNode {
                    id: "node_serial_cinema".to_string(),
                    kind: ColorNodeKind::SerialCustom,
                    label: "追加シリアル".to_string(),
                    bypassed: false,
                    removable: true,
                    grade_delta: Some(SerialCustomGradeDelta {
                        exposure: 0.45,
                        contrast: 0.35,
                        saturation: 0.30,
                        temperature: 0.40,
                        tint: -0.15,
                    }),
                    role_hint: Some("シネマ".to_string()),
                },
                ColorPipelineNode {
                    id: "node_lut".to_string(),
                    kind: ColorNodeKind::LutFilm,
                    label: "LUT・フィルム表現".to_string(),
                    bypassed: false,
                    removable: false,
                    grade_delta: None,
                    role_hint: None,
                },
            ],
            selected_node_id: Some("node_serial_cinema".to_string()),
            active_template_id: Some("cinema_teal_orange".to_string()),
        };
        app.set_clip_advanced_color(
            &pid,
            "clip_main",
            Some(ClipAdvancedColorSpec {
                node_graph: Some(node_graph.clone()),
                ..Default::default()
            }),
            "test",
        )
        .expect("set serial node graph");

        let (prev, exp, reopened_app, reopened_pid) = roundtrip_sht_and_render_parity(
            &app,
            &pid,
            &dir,
            "02a_node_graph_serial",
            width,
            height,
            fps,
            sample_frame,
            false,
        );
        let reloaded_seq = reopened_app
            .get_timeline(&reopened_pid)
            .expect("reloaded timeline");
        assert_eq!(
            reloaded_seq
                .clip_advanced_color("clip_main")
                .and_then(|c| c.node_graph.as_ref()),
            Some(&node_graph),
            "Serial ColorNodeGraphSpec must survive .sht roundtrip"
        );

        let psnr_pe = compute_psnr_db(&prev, &exp);
        let ssim_pe = compute_ssim(&prev, &exp);
        let psnr_base = compute_psnr_db(&base_export, &exp);
        let diff_base = mean_abs_channel_diff(&base_export, &exp);
        report_rows.push((
            "2a. Color Node Graph (Serial)".to_string(),
            psnr_pe,
            ssim_pe,
            psnr_base,
            diff_base,
        ));
        assert!(psnr_base < 25.0 && diff_base > 10.0, "Serial Node Graph must visibly change MP4 (psnr_base={psnr_base:.2}, diff={diff_base:.2})");
        assert!(
            psnr_pe >= 35.0,
            "Serial Node Graph PSNR too low: {psnr_pe:.2} dB"
        );
        assert!(
            ssim_pe >= 0.96,
            "Serial Node Graph SSIM too low: {ssim_pe:.4}"
        );
    }

    // ---- 2b. Color Node Graph (Parallel topology combining Power Window + HSL Qualifier) ----
    {
        let app = ShitateyaApp::with_in_memory_presets();
        let pid = setup_project_with_plate(&app, &plate_path, width, height, fps, duration_ms);
        let parallel_graph = ColorNodeGraphSpec {
            topology: ColorNodeTopology::Parallel,
            active_template_id: Some("portrait_skin_parallel".to_string()),
            ..ColorNodeGraphSpec::default()
        };
        let pw = PowerWindowSpec {
            enabled: true,
            shape: PowerWindowShape::Oval,
            center_x: 0.5,
            center_y: 0.5,
            radius_x: 0.30,
            radius_y: 0.35,
            rotation_deg: 0.0,
            feather: 0.20,
            invert: false,
            show_mask_overlay: false,
            grade: PowerWindowGrade {
                exposure: 0.55,
                contrast: 0.15,
                saturation: 0.20,
                temperature: 0.25,
            },
        };
        let hsl = HslQualifierSpec {
            enabled: true,
            hue_center_deg: 215.0,
            hue_width_deg: 60.0,
            hue_softness_deg: 16.0,
            sat_min: 0.15,
            sat_max: 1.0,
            sat_softness: 0.08,
            lum_min: 0.10,
            lum_max: 0.95,
            lum_softness: 0.10,
            invert: false,
            show_matte_overlay: false,
            grade: HslQualifierGrade {
                hue_shift_deg: -35.0,
                saturation: 0.35,
                exposure: -0.35,
                temperature: -0.20,
            },
        };
        app.set_clip_advanced_color(
            &pid,
            "clip_main",
            Some(ClipAdvancedColorSpec {
                node_graph: Some(parallel_graph.clone()),
                power_window: Some(pw),
                hsl_qualifier: Some(hsl),
                ..Default::default()
            }),
            "test",
        )
        .expect("set parallel node graph");

        let (prev, exp, reopened_app, reopened_pid) = roundtrip_sht_and_render_parity(
            &app,
            &pid,
            &dir,
            "02b_node_graph_parallel",
            width,
            height,
            fps,
            sample_frame,
            false,
        );
        let reloaded_seq = reopened_app
            .get_timeline(&reopened_pid)
            .expect("reloaded timeline");
        assert_eq!(
            reloaded_seq
                .clip_advanced_color("clip_main")
                .and_then(|c| c.node_graph.as_ref())
                .map(|g| g.topology),
            Some(ColorNodeTopology::Parallel),
            "Parallel topology must survive .sht roundtrip"
        );

        let psnr_pe = compute_psnr_db(&prev, &exp);
        let ssim_pe = compute_ssim(&prev, &exp);
        let psnr_base = compute_psnr_db(&base_export, &exp);
        let diff_base = mean_abs_channel_diff(&base_export, &exp);
        report_rows.push((
            "2b. Color Node Graph (Parallel)".to_string(),
            psnr_pe,
            ssim_pe,
            psnr_base,
            diff_base,
        ));
        assert!(psnr_base < 28.0 && diff_base > 6.0, "Parallel Node Graph must visibly change MP4 (psnr_base={psnr_base:.2}, diff={diff_base:.2})");
        assert!(
            psnr_pe >= 35.0,
            "Parallel Node Graph PSNR too low: {psnr_pe:.2} dB"
        );
        assert!(
            ssim_pe >= 0.96,
            "Parallel Node Graph SSIM too low: {ssim_pe:.4}"
        );
    }

    // ---- 3. Secondary HSL Qualifier ----
    {
        let app = ShitateyaApp::with_in_memory_presets();
        let pid = setup_project_with_plate(&app, &plate_path, width, height, fps, duration_ms);
        let hsl_spec = HslQualifierSpec {
            enabled: true,
            hue_center_deg: 215.0,
            hue_width_deg: 70.0,
            hue_softness_deg: 18.0,
            sat_min: 0.15,
            sat_max: 1.0,
            sat_softness: 0.08,
            lum_min: 0.10,
            lum_max: 0.95,
            lum_softness: 0.10,
            invert: false,
            show_matte_overlay: false,
            grade: HslQualifierGrade {
                hue_shift_deg: 65.0,
                saturation: 0.45,
                exposure: -0.45,
                temperature: -0.35,
            },
        };
        app.set_clip_advanced_color(
            &pid,
            "clip_main",
            Some(ClipAdvancedColorSpec {
                hsl_qualifier: Some(hsl_spec.clone()),
                ..Default::default()
            }),
            "test",
        )
        .expect("set hsl qualifier");

        let (prev, exp, reopened_app, reopened_pid) = roundtrip_sht_and_render_parity(
            &app,
            &pid,
            &dir,
            "03_hsl_qualifier",
            width,
            height,
            fps,
            sample_frame,
            false,
        );
        let reloaded_seq = reopened_app
            .get_timeline(&reopened_pid)
            .expect("reloaded timeline");
        assert_eq!(
            reloaded_seq
                .clip_advanced_color("clip_main")
                .and_then(|c| c.hsl_qualifier.as_ref()),
            Some(&hsl_spec),
            "HslQualifierSpec must survive .sht roundtrip"
        );

        let psnr_pe = compute_psnr_db(&prev, &exp);
        let ssim_pe = compute_ssim(&prev, &exp);
        let psnr_base = compute_psnr_db(&base_export, &exp);
        let diff_base = mean_abs_channel_diff(&base_export, &exp);
        report_rows.push((
            "3. Secondary HSL Qualifier".to_string(),
            psnr_pe,
            ssim_pe,
            psnr_base,
            diff_base,
        ));
        assert!(
            psnr_base < 28.0 && diff_base > 5.0,
            "HSL Qualifier must visibly change MP4 (psnr_base={psnr_base:.2}, diff={diff_base:.2})"
        );
        assert!(
            psnr_pe >= 35.0,
            "HSL Qualifier PSNR too low: {psnr_pe:.2} dB"
        );
        assert!(ssim_pe >= 0.96, "HSL Qualifier SSIM too low: {ssim_pe:.4}");
    }

    // ---- 4. Selective Color Curves (Hue vs Hue / Sat / Lum + Lum vs Sat) ----
    {
        let app = ShitateyaApp::with_in_memory_presets();
        let pid = setup_project_with_plate(&app, &plate_path, width, height, fps, duration_ms);
        let curves_spec = ColorCurvesSpec {
            enabled: true,
            preset_id: Some("teal_orange_cinema".to_string()),
            hue_vs_hue: vec![
                ColorCurvePoint { x: 0.0, y: 0.25 },
                ColorCurvePoint { x: 0.33, y: -0.55 },
                ColorCurvePoint { x: 0.62, y: -0.50 },
                ColorCurvePoint { x: 0.85, y: 0.0 },
            ],
            hue_vs_sat: vec![
                ColorCurvePoint { x: 0.08, y: 0.55 },
                ColorCurvePoint { x: 0.35, y: -0.45 },
                ColorCurvePoint { x: 0.60, y: 0.65 },
            ],
            hue_vs_lum: vec![
                ColorCurvePoint { x: 0.08, y: 0.35 },
                ColorCurvePoint { x: 0.60, y: -0.45 },
                ColorCurvePoint { x: 0.85, y: 0.0 },
            ],
            lum_vs_sat: vec![
                ColorCurvePoint { x: 0.0, y: -0.85 },
                ColorCurvePoint { x: 0.25, y: -0.55 },
                ColorCurvePoint { x: 0.5, y: 0.0 },
                ColorCurvePoint { x: 1.0, y: 0.0 },
            ],
        };
        app.set_clip_advanced_color(
            &pid,
            "clip_main",
            Some(ClipAdvancedColorSpec {
                color_curves: Some(curves_spec.clone()),
                ..Default::default()
            }),
            "test",
        )
        .expect("set color curves");

        let (prev, exp, reopened_app, reopened_pid) = roundtrip_sht_and_render_parity(
            &app,
            &pid,
            &dir,
            "04_color_curves",
            width,
            height,
            fps,
            sample_frame,
            false,
        );
        let reloaded_seq = reopened_app
            .get_timeline(&reopened_pid)
            .expect("reloaded timeline");
        assert_eq!(
            reloaded_seq
                .clip_advanced_color("clip_main")
                .and_then(|c| c.color_curves.as_ref()),
            Some(&curves_spec),
            "ColorCurvesSpec must survive .sht roundtrip"
        );

        let psnr_pe = compute_psnr_db(&prev, &exp);
        let ssim_pe = compute_ssim(&prev, &exp);
        let psnr_base = compute_psnr_db(&base_export, &exp);
        let diff_base = mean_abs_channel_diff(&base_export, &exp);
        report_rows.push((
            "4. Selective Color Curves".to_string(),
            psnr_pe,
            ssim_pe,
            psnr_base,
            diff_base,
        ));
        assert!(
            psnr_base < 28.0 && diff_base > 6.0,
            "Color Curves must visibly change MP4 (psnr_base={psnr_base:.2}, diff={diff_base:.2})"
        );
        assert!(
            psnr_pe >= 35.0,
            "Color Curves PSNR too low: {psnr_pe:.2} dB"
        );
        assert!(ssim_pe >= 0.96, "Color Curves SSIM too low: {ssim_pe:.4}");
    }

    // ---- 5. Power Windows (Oval + Rectangle + Linear) ----
    for (shape_label, shape, invert) in [
        ("05a_power_window_oval", PowerWindowShape::Oval, false),
        ("05b_power_window_rect", PowerWindowShape::Rectangle, true),
        ("05c_power_window_linear", PowerWindowShape::Linear, false),
    ] {
        let app = ShitateyaApp::with_in_memory_presets();
        let pid = setup_project_with_plate(&app, &plate_path, width, height, fps, duration_ms);
        let pw_spec = PowerWindowSpec {
            enabled: true,
            shape,
            center_x: 0.5,
            center_y: 0.45,
            radius_x: 0.30,
            radius_y: 0.30,
            rotation_deg: 15.0,
            feather: 0.22,
            invert,
            show_mask_overlay: false,
            grade: PowerWindowGrade {
                exposure: -0.75,
                contrast: 0.30,
                saturation: 0.35,
                temperature: 0.45,
            },
        };
        app.set_clip_advanced_color(
            &pid,
            "clip_main",
            Some(ClipAdvancedColorSpec {
                power_window: Some(pw_spec.clone()),
                ..Default::default()
            }),
            "test",
        )
        .expect("set power window");

        let (prev, exp, reopened_app, reopened_pid) = roundtrip_sht_and_render_parity(
            &app,
            &pid,
            &dir,
            shape_label,
            width,
            height,
            fps,
            sample_frame,
            false,
        );
        let reloaded_seq = reopened_app
            .get_timeline(&reopened_pid)
            .expect("reloaded timeline");
        assert_eq!(
            reloaded_seq
                .clip_advanced_color("clip_main")
                .and_then(|c| c.power_window.as_ref()),
            Some(&pw_spec),
            "PowerWindowSpec ({shape_label}) must survive .sht roundtrip"
        );

        let psnr_pe = compute_psnr_db(&prev, &exp);
        let ssim_pe = compute_ssim(&prev, &exp);
        let psnr_base = compute_psnr_db(&base_export, &exp);
        let diff_base = mean_abs_channel_diff(&base_export, &exp);
        report_rows.push((
            format!("5. Power Window ({shape_label})"),
            psnr_pe,
            ssim_pe,
            psnr_base,
            diff_base,
        ));
        assert!(psnr_base < 28.0 && diff_base > 6.0, "Power Window ({shape_label}) must visibly change MP4 (psnr_base={psnr_base:.2}, diff={diff_base:.2})");
        assert!(
            psnr_pe >= 35.0,
            "Power Window ({shape_label}) PSNR too low: {psnr_pe:.2} dB"
        );
        assert!(
            ssim_pe >= 0.96,
            "Power Window ({shape_label}) SSIM too low: {ssim_pe:.4}"
        );
    }

    // ---- 6a. 3D .cube LUT (Built-in studio LUT: kodak-2383 / monochrome-noir) ----
    {
        let app = ShitateyaApp::with_in_memory_presets();
        let pid = setup_project_with_plate(&app, &plate_path, width, height, fps, duration_ms);
        let lut_spec = ClipLutSpec {
            selected_lut_id: Some("teal-orange".to_string()),
            intensity: 0.95,
            bypassed: false,
        };
        app.set_clip_advanced_color(
            &pid,
            "clip_main",
            Some(ClipAdvancedColorSpec {
                lut: Some(lut_spec.clone()),
                ..Default::default()
            }),
            "test",
        )
        .expect("set builtin studio LUT");

        let (prev, exp, reopened_app, reopened_pid) = roundtrip_sht_and_render_parity(
            &app,
            &pid,
            &dir,
            "06a_lut_builtin",
            width,
            height,
            fps,
            sample_frame,
            false,
        );
        let reloaded_seq = reopened_app
            .get_timeline(&reopened_pid)
            .expect("reloaded timeline");
        assert_eq!(
            reloaded_seq
                .clip_advanced_color("clip_main")
                .and_then(|c| c.lut.as_ref()),
            Some(&lut_spec),
            "ClipLutSpec must survive .sht roundtrip"
        );

        let psnr_pe = compute_psnr_db(&prev, &exp);
        let ssim_pe = compute_ssim(&prev, &exp);
        let psnr_base = compute_psnr_db(&base_export, &exp);
        let diff_base = mean_abs_channel_diff(&base_export, &exp);
        report_rows.push((
            "6a. 3D .cube LUT (Built-in teal-orange)".to_string(),
            psnr_pe,
            ssim_pe,
            psnr_base,
            diff_base,
        ));
        assert!(
            psnr_base < 28.0 && diff_base > 8.0,
            "Built-in LUT must visibly change MP4 (psnr_base={psnr_base:.2}, diff={diff_base:.2})"
        );
        assert!(
            psnr_pe >= 35.0,
            "Built-in LUT PSNR too low: {psnr_pe:.2} dB"
        );
        assert!(ssim_pe >= 0.96, "Built-in LUT SSIM too low: {ssim_pe:.4}");
    }

    // ---- 6b. 3D .cube LUT (Custom user-imported .cube persisted in .sht) ----
    {
        let app = ShitateyaApp::with_in_memory_presets();
        let pid = setup_project_with_plate(&app, &plate_path, width, height, fps, duration_ms);
        let custom_entry = CustomLutEntry {
            id: "custom-warm-cyan".to_string(),
            title: "Custom Warm Cyan Test".to_string(),
            cube_text: build_custom_warm_inversion_cube(),
        };
        app.upsert_custom_lut(&pid, custom_entry.clone(), "test")
            .expect("upsert custom .cube LUT");
        app.set_clip_advanced_color(
            &pid,
            "clip_main",
            Some(ClipAdvancedColorSpec {
                lut: Some(ClipLutSpec {
                    selected_lut_id: Some("custom-warm-cyan".to_string()),
                    intensity: 1.0,
                    bypassed: false,
                }),
                ..Default::default()
            }),
            "test",
        )
        .expect("assign custom LUT");

        let (prev, exp, reopened_app, reopened_pid) = roundtrip_sht_and_render_parity(
            &app,
            &pid,
            &dir,
            "06b_lut_custom",
            width,
            height,
            fps,
            sample_frame,
            false,
        );
        let reloaded_seq = reopened_app
            .get_timeline(&reopened_pid)
            .expect("reloaded timeline");
        assert_eq!(
            reloaded_seq.custom_luts.get("custom-warm-cyan"),
            Some(&custom_entry),
            "CustomLutEntry must survive .sht roundtrip"
        );

        let psnr_pe = compute_psnr_db(&prev, &exp);
        let ssim_pe = compute_ssim(&prev, &exp);
        let psnr_base = compute_psnr_db(&base_export, &exp);
        let diff_base = mean_abs_channel_diff(&base_export, &exp);
        report_rows.push((
            "6b. 3D .cube LUT (Custom .cube)".to_string(),
            psnr_pe,
            ssim_pe,
            psnr_base,
            diff_base,
        ));
        assert!(
            psnr_base < 25.0 && diff_base > 10.0,
            "Custom LUT must visibly change MP4 (psnr_base={psnr_base:.2}, diff={diff_base:.2})"
        );
        assert!(psnr_pe >= 35.0, "Custom LUT PSNR too low: {psnr_pe:.2} dB");
        assert!(ssim_pe >= 0.96, "Custom LUT SSIM too low: {ssim_pe:.4}");
    }

    // ---- 7. Karaoke Subtitles (Word Highlight, Sweep, Broadcast Box) ----
    for (sub_label, karaoke_spec) in [
        (
            "07a_karaoke_word",
            KaraokeSubtitleSpec {
                preset_id: Some("variety".to_string()),
                karaoke_mode: KaraokeMode::Word,
                active_highlight_color: "#ffe436".to_string(),
                active_pill_color: "#e12d39".to_string(),
                active_pill_opacity: 0.92,
                active_scale: 1.08,
                active_glow_color: Some("#ff8c24".to_string()),
                passed_color: "#fff4b8".to_string(),
                unreached_opacity: 0.72,
                font_weight: 900,
                letter_spacing_em: 0.02,
                box_border_color: Some("#ff5c39".to_string()),
                box_border_radius_px: 6,
                custom_token_weights: None,
            },
        ),
        (
            "07b_karaoke_sweep",
            KaraokeSubtitleSpec {
                preset_id: Some("mv_karaoke".to_string()),
                karaoke_mode: KaraokeMode::Sweep,
                active_highlight_color: "#ff5ec4".to_string(),
                active_pill_color: "#311b69".to_string(),
                active_pill_opacity: 0.65,
                active_scale: 1.04,
                active_glow_color: Some("#38bdf8".to_string()),
                passed_color: "#7ce8ff".to_string(),
                unreached_opacity: 0.55,
                font_weight: 800,
                letter_spacing_em: 0.06,
                box_border_color: Some("#38bdf8".to_string()),
                box_border_radius_px: 6,
                custom_token_weights: None,
            },
        ),
        (
            "07c_karaoke_broadcast_box",
            KaraokeSubtitleSpec {
                preset_id: Some("news_ticker".to_string()),
                karaoke_mode: KaraokeMode::Off,
                active_highlight_color: "#ffd54f".to_string(),
                active_pill_color: "#1a3c78".to_string(),
                active_pill_opacity: 0.8,
                active_scale: 1.0,
                active_glow_color: None,
                passed_color: "#ffffff".to_string(),
                unreached_opacity: 0.72,
                font_weight: 700,
                letter_spacing_em: 0.05,
                box_border_color: Some("#e53935".to_string()),
                box_border_radius_px: 4,
                custom_token_weights: None,
            },
        ),
    ] {
        let app = ShitateyaApp::with_in_memory_presets();
        let pid = setup_project_with_plate(&app, &plate_path, width, height, fps, duration_ms);
        let cue = SubtitleCue {
            id: "cue_karaoke".to_string(),
            start_ms: 0,
            end_ms: duration_ms,
            text: "今夜|この街で|歌おう".to_string(),
            style: SubtitleStyle {
                font_family: "Noto Sans JP".to_string(),
                font_size: 72,
                font_weight: 800,
                color_hex: "#ffffff".to_string(),
                outline_color_hex: "#140f2d".to_string(),
                outline_width: 3.5,
                background_hex: "#0c1d3d".to_string(),
                background_opacity: 0.85,
                position: SubtitlePosition::Bottom,
                offset_x: 0.0,
                offset_y: 0.0,
                letter_spacing: 0.0,
                animation: SubtitleAnimation::None,
                typewriter_reveal_ms: None,
            },
            karaoke: None,
        };
        app.upsert_subtitle_cue(&pid, "sub_1", cue, "test")
            .expect("upsert subtitle cue");
        app.set_subtitle_karaoke(
            &pid,
            "sub_1",
            "cue_karaoke",
            Some(karaoke_spec.clone()),
            "test",
        )
        .expect("set subtitle karaoke");

        let (prev, exp, reopened_app, reopened_pid) = roundtrip_sht_and_render_parity(
            &app,
            &pid,
            &dir,
            sub_label,
            width,
            height,
            fps,
            sample_frame,
            true,
        );
        let reloaded_seq = reopened_app
            .get_timeline(&reopened_pid)
            .expect("reloaded timeline");
        let reloaded_cue = reloaded_seq
            .tracks
            .iter()
            .flat_map(|t| t.subtitle_cues.iter())
            .find(|c| c.id == "cue_karaoke")
            .expect("reloaded cue exists");
        assert_eq!(
            reloaded_cue.karaoke.as_ref(),
            Some(&karaoke_spec),
            "KaraokeSubtitleSpec ({sub_label}) must survive .sht roundtrip"
        );

        let psnr_pe = compute_psnr_db(&prev, &exp);
        let ssim_pe = compute_ssim(&prev, &exp);
        let psnr_base = compute_psnr_db(&base_export, &exp);
        let diff_base = mean_abs_channel_diff(&base_export, &exp);
        report_rows.push((
            format!("7. Karaoke ({sub_label})"),
            psnr_pe,
            ssim_pe,
            psnr_base,
            diff_base,
        ));
        assert!(psnr_base < 28.0 && diff_base > 3.0, "Karaoke ({sub_label}) must visibly render in MP4 (psnr_base={psnr_base:.2}, diff={diff_base:.2})");
        assert!(
            psnr_pe >= 35.0,
            "Karaoke ({sub_label}) Preview vs Export PSNR too low: {psnr_pe:.2} dB"
        );
        assert!(
            ssim_pe >= 0.96,
            "Karaoke ({sub_label}) Preview vs Export SSIM too low: {ssim_pe:.4}"
        );
    }

    // Print summary table for inspection & PR reporting
    println!("\n=== Issue #411 7-Effect Preview-vs-Export Parity Summary ===");
    for (name, psnr_pe, ssim_pe, psnr_base, diff_base) in &report_rows {
        println!(
            "{name:<42} | Preview vs MP4: PSNR={psnr_pe:5.2} dB, SSIM={ssim_pe:.4} | vs Baseline: PSNR={psnr_base:5.2} dB, diff={diff_base:5.2}"
        );
    }

    if let Ok(dump_dir) = std::env::var("SHITATEYA_PARITY_411_DUMP_DIR") {
        let mut lines = vec![
            "| Effect | Preview vs Export PSNR (dB) | Preview vs Export SSIM | Export vs Plain Baseline PSNR (dB) | Mean Pixel Diff vs Baseline |".to_string(),
            "| :--- | ---: | ---: | ---: | ---: |".to_string(),
        ];
        for (name, psnr_pe, ssim_pe, psnr_base, diff_base) in &report_rows {
            lines.push(format!(
                "| {name} | {psnr_pe:.2} dB | {ssim_pe:.4} | {psnr_base:.2} dB | {diff_base:.2} |"
            ));
        }
        let _ = fs::write(
            PathBuf::from(dump_dir).join("parity_metrics.md"),
            lines.join("\n"),
        );
    }
}

#[test]
fn issue_411_preview_only_debug_mask_and_matte_overlays_never_leak_into_mp4_export() {
    let dir = TempDir::new("no_overlay_leak");
    let width = 480;
    let height = 270;
    let fps = 24;
    let duration_ms = 500;
    let sample_frame = 6;

    let plate_path = dir.path("studio_plate.png");
    write_studio_test_plate(&plate_path, width, height);

    // Case A: show_mask_overlay = false, show_matte_overlay = false (reference clean grade)
    let clean_app = ShitateyaApp::with_in_memory_presets();
    let clean_pid =
        setup_project_with_plate(&clean_app, &plate_path, width, height, fps, duration_ms);
    let pw_clean = PowerWindowSpec {
        enabled: true,
        shape: PowerWindowShape::Oval,
        center_x: 0.5,
        center_y: 0.5,
        radius_x: 0.25,
        radius_y: 0.28,
        rotation_deg: 0.0,
        feather: 0.20,
        invert: false,
        show_mask_overlay: false,
        grade: PowerWindowGrade {
            exposure: 0.50,
            contrast: 0.20,
            saturation: 0.15,
            temperature: 0.20,
        },
    };
    let hsl_clean = HslQualifierSpec {
        enabled: true,
        hue_center_deg: 215.0,
        hue_width_deg: 60.0,
        hue_softness_deg: 15.0,
        sat_min: 0.15,
        sat_max: 1.0,
        sat_softness: 0.08,
        lum_min: 0.10,
        lum_max: 0.95,
        lum_softness: 0.10,
        invert: false,
        show_matte_overlay: false,
        grade: HslQualifierGrade {
            hue_shift_deg: 30.0,
            saturation: 0.30,
            exposure: -0.25,
            temperature: -0.15,
        },
    };
    clean_app
        .set_clip_advanced_color(
            &clean_pid,
            "clip_main",
            Some(ClipAdvancedColorSpec {
                power_window: Some(pw_clean.clone()),
                hsl_qualifier: Some(hsl_clean.clone()),
                ..Default::default()
            }),
            "test",
        )
        .expect("set clean grade");
    let (clean_preview, clean_export, _, _) = roundtrip_sht_and_render_parity(
        &clean_app,
        &clean_pid,
        &dir,
        "clean_no_overlay",
        width,
        height,
        fps,
        sample_frame,
        false,
    );

    // Case B: show_mask_overlay = true AND show_matte_overlay = true
    let debug_app = ShitateyaApp::with_in_memory_presets();
    let debug_pid =
        setup_project_with_plate(&debug_app, &plate_path, width, height, fps, duration_ms);
    let mut pw_debug = pw_clean;
    pw_debug.show_mask_overlay = true;
    let mut hsl_debug = hsl_clean;
    hsl_debug.show_matte_overlay = true;
    debug_app
        .set_clip_advanced_color(
            &debug_pid,
            "clip_main",
            Some(ClipAdvancedColorSpec {
                power_window: Some(pw_debug),
                hsl_qualifier: Some(hsl_debug),
                ..Default::default()
            }),
            "test",
        )
        .expect("set debug overlay grade");
    let (debug_preview, debug_export, _, _) = roundtrip_sht_and_render_parity(
        &debug_app,
        &debug_pid,
        &dir,
        "debug_with_overlay",
        width,
        height,
        fps,
        sample_frame,
        false,
    );

    // 1. Preview MUST display the debug overlays (differs visibly from clean preview)
    let preview_overlay_diff = mean_abs_channel_diff(&clean_preview, &debug_preview);
    assert!(
        preview_overlay_diff > 15.0,
        "Preview must show debug mask/matte overlays when enabled (diff={preview_overlay_diff:.2})"
    );

    // 2. Exported MP4 MUST NEVER leak the debug overlays (matches clean export identically!)
    let export_vs_clean_psnr = compute_psnr_db(&clean_export, &debug_export);
    let export_vs_clean_ssim = compute_ssim(&clean_export, &debug_export);
    assert!(
        export_vs_clean_psnr >= 50.0 && export_vs_clean_ssim >= 0.999,
        "Debug mask/matte overlay leaked into MP4 export! (PSNR={export_vs_clean_psnr:.2} dB, SSIM={export_vs_clean_ssim:.4})"
    );
}

#[test]
fn issue_442_karaoke_delimiter_only_cue_skips_cleanly_without_false_missing_font() {
    let dir = TempDir::new("karaoke_empty_delimiters_442");
    let width = 480;
    let height = 270;
    let fps = 24;
    let duration_ms = 1_000;
    let empty_cue_frame = 6; // 250ms: inside delimiter-only cue ("|||" / " | | ")
    let active_cue_frame = 18; // 750ms: inside real Japanese karaoke cue

    let plate_path = dir.path("studio_plate.png");
    write_studio_test_plate(&plate_path, width, height);

    // ベースライン（字幕なし）を取得し、区切り記号だけの字幕区間に余計なボックス等が描かれないことも検証する
    let base_app = ShitateyaApp::with_in_memory_presets();
    let base_pid =
        setup_project_with_plate(&base_app, &plate_path, width, height, fps, duration_ms);
    let (base_preview, base_export, _, _) = roundtrip_sht_and_render_parity(
        &base_app,
        &base_pid,
        &dir,
        "442_baseline",
        width,
        height,
        fps,
        empty_cue_frame,
        false,
    );

    let style = SubtitleStyle {
        font_family: "Noto Sans JP".to_string(),
        font_size: 72,
        font_weight: 800,
        color_hex: "#ffffff".to_string(),
        outline_color_hex: "#140f2d".to_string(),
        outline_width: 3.5,
        background_hex: "#0c1d3d".to_string(),
        background_opacity: 0.85,
        position: SubtitlePosition::Bottom,
        offset_x: 0.0,
        offset_y: 0.0,
        letter_spacing: 0.0,
        animation: SubtitleAnimation::None,
        typewriter_reveal_ms: None,
    };

    let cases = [
        (
            "442_word_pipes",
            "|||",
            KaraokeSubtitleSpec {
                preset_id: Some("variety".to_string()),
                karaoke_mode: KaraokeMode::Word,
                box_border_color: Some("#ff5c39".to_string()),
                ..KaraokeSubtitleSpec::default()
            },
        ),
        (
            "442_char_spaced_pipes",
            " | | ",
            KaraokeSubtitleSpec {
                preset_id: Some("variety".to_string()),
                karaoke_mode: KaraokeMode::Char,
                box_border_color: Some("#ff5c39".to_string()),
                ..KaraokeSubtitleSpec::default()
            },
        ),
        (
            "442_sweep_pipes",
            "|||",
            KaraokeSubtitleSpec {
                preset_id: Some("mv_karaoke".to_string()),
                karaoke_mode: KaraokeMode::Sweep,
                box_border_color: Some("#38bdf8".to_string()),
                ..KaraokeSubtitleSpec::default()
            },
        ),
        (
            "442_broadcast_off_pipes",
            "|||",
            KaraokeSubtitleSpec {
                preset_id: Some("news_ticker".to_string()),
                karaoke_mode: KaraokeMode::Off,
                box_border_color: Some("#e53935".to_string()),
                ..KaraokeSubtitleSpec::default()
            },
        ),
    ];

    for (label, empty_text, spec) in cases {
        let app = ShitateyaApp::with_in_memory_presets();
        let pid = setup_project_with_plate(&app, &plate_path, width, height, fps, duration_ms);

        // 0..500ms: 区切り記号のみのカラオケ字幕
        let empty_cue = SubtitleCue {
            id: "cue_delimiter_only".to_string(),
            start_ms: 0,
            end_ms: 500,
            text: empty_text.to_string(),
            style: style.clone(),
            karaoke: None,
        };
        app.upsert_subtitle_cue(&pid, "sub_1", empty_cue, "test")
            .expect("upsert delimiter-only cue");
        app.set_subtitle_karaoke(
            &pid,
            "sub_1",
            "cue_delimiter_only",
            Some(spec.clone()),
            "test",
        )
        .expect("enable karaoke on delimiter-only cue");

        // 500..1000ms: 通常の日本語カラオケ字幕
        let normal_cue = SubtitleCue {
            id: "cue_normal_jp".to_string(),
            start_ms: 500,
            end_ms: duration_ms,
            text: "今夜|この街で|歌おう".to_string(),
            style: style.clone(),
            karaoke: None,
        };
        app.upsert_subtitle_cue(&pid, "sub_1", normal_cue, "test")
            .expect("upsert normal japanese cue");
        app.set_subtitle_karaoke(&pid, "sub_1", "cue_normal_jp", Some(spec.clone()), "test")
            .expect("enable karaoke on normal japanese cue");

        // 1) 区切り記号のみの区間（250ms）でプレビュー・MP4書き出しともに偽のフォント不足エラーを出さず完了し、余計な描画物も残らない
        let (empty_preview, empty_export, reopened_app, reopened_pid) =
            roundtrip_sht_and_render_parity(
                &app,
                &pid,
                &dir,
                label,
                width,
                height,
                fps,
                empty_cue_frame,
                true,
            );
        let preview_vs_base_psnr = compute_psnr_db(&base_preview, &empty_preview);
        let export_vs_base_psnr = compute_psnr_db(&base_export, &empty_export);
        assert!(
            preview_vs_base_psnr >= 50.0,
            "{label}: delimiter-only cue must not draw artifacts in Preview (PSNR={preview_vs_base_psnr:.2} dB)"
        );
        assert!(
            export_vs_base_psnr >= 45.0,
            "{label}: delimiter-only cue must not draw artifacts in MP4 Export (PSNR={export_vs_base_psnr:.2} dB)"
        );

        // 2) 後続の通常日本語カラオケ区間（750ms）はプレビュー・MP4書き出しともに正常に描画され一致する
        let active_ms = ((f64::from(active_cue_frame) * 1_000.0) / f64::from(fps)).round() as u32;
        let active_preview_frame = reopened_app
            .render_timeline_frame(&reopened_pid, active_ms, None)
            .expect("render active karaoke frame");
        let active_preview =
            image::load_from_memory_with_format(&active_preview_frame.bytes, ImageFormat::Png)
                .expect("decode active preview png")
                .to_rgba8();
        let active_export =
            extract_mp4_frame_rgba(&dir.path(&format!("{label}.mp4")), active_cue_frame);
        let active_diff_vs_base = mean_abs_channel_diff(&base_export, &active_export);
        let active_parity_psnr = compute_psnr_db(&active_preview, &active_export);
        let active_parity_ssim = compute_ssim(&active_preview, &active_export);
        assert!(
            active_diff_vs_base > 3.0,
            "{label}: normal japanese karaoke cue must still render visibly (diff={active_diff_vs_base:.2})"
        );
        assert!(
            active_parity_psnr >= 32.0 && active_parity_ssim >= 0.96,
            "{label}: normal japanese karaoke cue Preview vs Export parity degraded (PSNR={active_parity_psnr:.2} dB, SSIM={active_parity_ssim:.4})"
        );
    }
}
