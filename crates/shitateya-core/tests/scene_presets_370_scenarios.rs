//! 利用者シナリオ: 汎用 N スロット・シーン構成プリセット／タイムライン逆変換キャプチャ／
//! 映画フィルム枠・シネマ黒帯オーバーレイ／字幕トラック既定プリセット（Issue #370）。
//!
//! 1. 縦3段・左右時間差フェードイン（`builtin_scene_staggered_3row_gallery`）:
//!    3 枚のカラー画像素材を差し替えて適用し、3 本の映像トラック上に左→右→左の時間差キーフレーム
//!    軌道が組まれること、確認用静止画と書き出し MP4 の両方で上中下 3 段が所定位置へ再現され、
//!    プレビューと書き出しが `PSNR >= 34 dB` かつ `SSIM >= 0.95` で一致すること。
//! 2. 映画フィルム枠・上下2分割（`builtin_scene_filmstrip_2up_vertical`）:
//!    2 素材を流し込み、上下の 35mm スプロケット穴付きフィルム枠・中央仕切り線・全体コントラスト
//!    調整クリップが生成され、確認用静止画と書き出し MP4 で一致再現されること。
//! 3. 4枚重ねコラージュ（`builtin_scene_collage_4up_overlap`）＋ 任意の独自 5 スロット構成:
//!    特定レイアウトに固定されず、利用者／AI が任意 N スロット（5 スロット＋複合オーバーレイ）を
//!    定義・保存・適用して描画できること。
//! 4. タイムライン区間からの逆変換キャプチャ → 別素材差し替え再適用（往復検証）:
//!    作品 A のタイムライン上に組んだ複数トラック演出を `capture_timeline_range_as_scene_preset`
//!    で JSON 保存し、作品 B に全く別の素材を流し込んで展開したとき、スロット数・時間差・重なり順・
//!    変形・ベジェキーフレーム・全体色調・字幕既定がそのまま再現されること。
//! 5. 字幕トラック既定プリセット（`apply_subtitle_default_preset`）＋ シネマスコープ劇的演出:
//!    既定字幕デザインと位置を一括設定・既存キュー更新でき、2.35:1 シネマ黒帯＋高コントラスト調整
//!    ＋細字シネマ字幕既定が静止画と書き出し MP4 の両方で一致再現されること。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::presets::domain::{
    CubicBezierCurve, FilmStripEdge, PresetColorTemplate, PresetEffectTemplate,
    PresetKeyframeTemplate, PresetMaskShape, PresetMaskTemplate, SceneCompositionPreset,
    SceneOverlaySpec, SceneSlotSpec, SplitDividerOrientation,
};
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::adapters::FfmpegVideoExporter;
use shitateya_core::features::timeline::domain::{
    AdjustmentClip, AudioMixPreset, ClipColorAdjustment, ClipFitMode, ClipPlacementMode,
    ClipTransform, EasingKind, EffectKind, EffectSpec, KeyframeProperty, KeyframeSpec,
    SubtitleAnimation, SubtitleCue, SubtitlePosition, SubtitleStyle, TimelineBlendMode,
    TimelineClip, TrackKind, VideoEncodingSettings, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_scene_presets_370_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create scratch dir");
        Self(root)
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    fn path_str(&self, name: &str) -> String {
        self.path(name).to_string_lossy().into_owned()
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn write_solid_card_png(path: &Path, width: u32, height: u32, rgb: [u8; 3]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create parent dir");
    }
    let img = RgbaImage::from_pixel(width, height, Rgba([rgb[0], rgb[1], rgb[2], 255]));
    img.save(path).expect("save solid card png");
}

fn extract_video_frame_at_ms(mp4_path: &Path, time_ms: u32) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg binary");
    let ts_sec = f64::from(time_ms) / 1_000.0;
    let out = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-ss",
            &format!("{ts_sec:.3}"),
            "-i",
            mp4_path.to_str().expect("utf-8 mp4 path"),
            "-frames:v",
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
        "ffmpeg frame extraction failed: {}",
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
        "frame dimensions must match"
    );
    let mut sq_err = 0.0_f64;
    let mut count = 0_u64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let diff = f64::from(pa[ch]) - f64::from(pb[ch]);
            sq_err += diff * diff;
            count += 1;
        }
    }
    let mse = sq_err / (count.max(1) as f64);
    if mse <= 1e-12 {
        return 99.0;
    }
    10.0 * ((255.0_f64 * 255.0) / mse).log10()
}

fn compute_ssim_luma(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let (w, h) = a.dimensions();
    let luma = |px: &Rgba<u8>| -> f64 {
        0.2126 * f64::from(px[0]) + 0.7152 * f64::from(px[1]) + 0.0722 * f64::from(px[2])
    };
    let c1 = (0.01_f64 * 255.0).powi(2);
    let c2 = (0.03_f64 * 255.0).powi(2);
    let block = 8u32;
    let mut ssim_sum = 0.0_f64;
    let mut blocks = 0u64;

    let mut y = 0;
    while y + block <= h {
        let mut x = 0;
        while x + block <= w {
            let mut sum_a = 0.0;
            let mut sum_b = 0.0;
            let n = f64::from(block * block);
            for dy in 0..block {
                for dx in 0..block {
                    sum_a += luma(a.get_pixel(x + dx, y + dy));
                    sum_b += luma(b.get_pixel(x + dx, y + dy));
                }
            }
            let mu_a = sum_a / n;
            let mu_b = sum_b / n;
            let mut var_a = 0.0;
            let mut var_b = 0.0;
            let mut cov = 0.0;
            for dy in 0..block {
                for dx in 0..block {
                    let da = luma(a.get_pixel(x + dx, y + dy)) - mu_a;
                    let db = luma(b.get_pixel(x + dx, y + dy)) - mu_b;
                    var_a += da * da;
                    var_b += db * db;
                    cov += da * db;
                }
            }
            var_a /= n;
            var_b /= n;
            cov /= n;
            let num = (2.0 * mu_a * mu_b + c1) * (2.0 * cov + c2);
            let den = (mu_a * mu_a + mu_b * mu_b + c1) * (var_a + var_b + c2);
            ssim_sum += num / den;
            blocks += 1;
            x += block;
        }
        y += block;
    }
    ssim_sum / (blocks.max(1) as f64)
}

fn avg_rgb_in_box(img: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> [f64; 3] {
    let mut sum = [0.0_f64; 3];
    let mut n = 0_u64;
    for y in y0..y1.min(img.height()) {
        for x in x0..x1.min(img.width()) {
            let px = img.get_pixel(x, y);
            sum[0] += f64::from(px[0]);
            sum[1] += f64::from(px[1]);
            sum[2] += f64::from(px[2]);
            n += 1;
        }
    }
    let denom = n.max(1) as f64;
    [sum[0] / denom, sum[1] / denom, sum[2] / denom]
}

fn create_test_project(app: &ShitateyaApp, name: &str, width: u32, height: u32) -> String {
    let canvas = CanvasSpec {
        width,
        height,
        fps: 30,
        background_hex: "#101216".to_string(),
    };
    let snap = app
        .create_project(name.to_string(), canvas, "test")
        .expect("create project");
    snap.document.id
}

#[test]
fn scenario_1_staggered_3row_gallery_renders_and_matches_preview_and_mp4() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("Skipping scenario_1: ffmpeg not available");
        return;
    }

    let dir = ScratchDir::new("staggered_3row");
    let width = 320;
    let height = 180;

    let red_path = dir.path("red.png");
    let green_path = dir.path("green.png");
    let blue_path = dir.path("blue.png");
    write_solid_card_png(&red_path, width, height, [220, 48, 48]);
    write_solid_card_png(&green_path, width, height, [44, 198, 92]);
    write_solid_card_png(&blue_path, width, height, [52, 118, 232]);

    let app = ShitateyaApp::with_preset_dir(dir.path("presets"));
    let project_id = create_test_project(&app, "3Row Gallery", width, height);
    let (_, added) = app
        .add_media_assets(
            &project_id,
            &[
                red_path.to_string_lossy().into_owned(),
                green_path.to_string_lossy().into_owned(),
                blue_path.to_string_lossy().into_owned(),
            ],
            "test",
        )
        .expect("add media assets");
    let asset_ids: Vec<String> = added.iter().map(|a| a.id.clone()).collect();

    let (seq, outcome) = app
        .apply_scene_composition_preset(
            &project_id,
            "builtin_scene_staggered_3row_gallery",
            &asset_ids,
            0,
            Some(2_000),
            true,
            "test",
        )
        .expect("apply staggered 3-row gallery preset");

    assert_eq!(outcome.created_clip_ids.len(), 3);
    let video_tracks: Vec<_> = seq
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Video && !t.clips.is_empty())
        .collect();
    assert_eq!(
        video_tracks.len(),
        3,
        "3 stacked rows must occupy 3 distinct video tracks"
    );
    assert_eq!(video_tracks[0].clips[0].start_ms, 0);
    assert_eq!(video_tracks[1].clips[0].start_ms, 350);
    assert_eq!(video_tracks[2].clips[0].start_ms, 700);
    // Verify staggered Left -> Right -> Left initial pan_x keyframes
    let start_pan = |track_idx: usize| -> f64 {
        video_tracks[track_idx].clips[0]
            .evaluate_property(KeyframeProperty::PanX, 0)
            .expect("pan_x keyframe at 0ms")
    };
    assert!(start_pan(0) < -0.3, "row 0 slides in from left");
    assert!(start_pan(1) > 0.3, "row 1 slides in from right");
    assert!(start_pan(2) < -0.3, "row 2 slides in from left");

    // Settled frame at 1500ms: all 3 rows settled at top/mid/bottom
    let preview = app
        .render_timeline_frame(&project_id, 1_500, None)
        .expect("render settled preview");
    let preview_img = image::load_from_memory(&preview.bytes)
        .expect("decode preview")
        .to_rgba8();

    let top_rgb = avg_rgb_in_box(&preview_img, 120, 18, 200, 42);
    let mid_rgb = avg_rgb_in_box(&preview_img, 120, 78, 200, 102);
    let bot_rgb = avg_rgb_in_box(&preview_img, 120, 138, 200, 162);
    assert!(
        top_rgb[0] > 180.0 && top_rgb[1] < 80.0,
        "top band should be red: {top_rgb:?}"
    );
    assert!(
        mid_rgb[1] > 160.0 && mid_rgb[0] < 80.0,
        "mid band should be green: {mid_rgb:?}"
    );
    assert!(
        bot_rgb[2] > 180.0 && bot_rgb[0] < 90.0,
        "bottom band should be blue: {bot_rgb:?}"
    );

    // Export MP4 and verify Preview vs Export parity (PSNR >= 34 dB, SSIM >= 0.95)
    let mp4_path = dir.path("staggered_3row.mp4");
    let spec = VideoExportSpec {
        output_path: mp4_path.to_string_lossy().into_owned(),
        width,
        height,
        fps: 30,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    app.export_video_with_encoding(&project_id, &spec, &VideoEncodingSettings::default())
        .expect("export staggered 3-row mp4");

    let exported_img = extract_video_frame_at_ms(&mp4_path, 1_500);
    let psnr = compute_psnr_db(&preview_img, &exported_img);
    let ssim = compute_ssim_luma(&preview_img, &exported_img);
    eprintln!("[Issue #370] staggered_3row_gallery parity: PSNR={psnr:.2} dB, SSIM={ssim:.4}");
    assert!(
        psnr >= 34.0,
        "Expected Preview vs Export PSNR >= 34 dB, got {psnr:.2} dB"
    );
    assert!(
        ssim >= 0.95,
        "Expected Preview vs Export SSIM >= 0.95, got {ssim:.4}"
    );
}

#[test]
fn scenario_2_filmstrip_2up_vertical_renders_sprocket_holes_and_contrast_parity() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("Skipping scenario_2: ffmpeg not available");
        return;
    }

    let dir = ScratchDir::new("filmstrip_2up");
    let width = 320;
    let height = 180;

    let upper_path = dir.path("upper_warm.png");
    let lower_path = dir.path("lower_cool.png");
    write_solid_card_png(&upper_path, width, height, [215, 130, 50]);
    write_solid_card_png(&lower_path, width, height, [48, 150, 210]);

    let app = ShitateyaApp::with_preset_dir(dir.path("presets"));
    let project_id = create_test_project(&app, "FilmStrip 2Up", width, height);
    let sht_path = dir.path_str("filmstrip_project/filmstrip.sht");
    app.save_project_to_path(&project_id, &sht_path)
        .expect("save initial project so overlay writes to assets/generated_overlays");

    let (_, added) = app
        .add_media_assets(
            &project_id,
            &[
                upper_path.to_string_lossy().into_owned(),
                lower_path.to_string_lossy().into_owned(),
            ],
            "test",
        )
        .expect("add media assets");
    let asset_ids: Vec<String> = added.iter().map(|a| a.id.clone()).collect();

    let (seq, outcome) = app
        .apply_scene_composition_preset(
            &project_id,
            "builtin_scene_filmstrip_2up_vertical",
            &asset_ids,
            0,
            Some(1_500),
            true,
            "test",
        )
        .expect("apply filmstrip 2up preset");

    let overlay_path = outcome
        .overlay_asset_path
        .as_deref()
        .expect("procedural filmstrip overlay PNG generated");
    assert!(
        overlay_path.contains("generated_overlays") && Path::new(overlay_path).is_file(),
        "Overlay PNG must exist under project assets/generated_overlays: {overlay_path}"
    );
    assert!(
        outcome.adjustment_clip_id.is_some(),
        "Cinematic contrast AdjustmentClip must be instantiated"
    );
    assert_eq!(seq.adjustment_clips.len(), 1);
    assert!(seq.adjustment_clips[0].color_adjustment.contrast > 0.15);

    let preview = app
        .render_timeline_frame(&project_id, 750, None)
        .expect("render filmstrip preview");
    let preview_img = image::load_from_memory(&preview.bytes)
        .expect("decode filmstrip preview")
        .to_rgba8();

    // Verify top film strip border contains BOTH dark film stock pixels AND bright sprocket hole pixels
    let mut dark_pixels = 0u32;
    let mut hole_pixels = 0u32;
    for y in 2..18 {
        for x in 0..width {
            let px = preview_img.get_pixel(x, y);
            let luma = (u32::from(px[0]) + u32::from(px[1]) + u32::from(px[2])) / 3;
            if luma < 40 {
                dark_pixels += 1;
            } else if luma > 200 {
                hole_pixels += 1;
            }
        }
    }
    assert!(
        dark_pixels > 500 && hole_pixels > 300,
        "Top film strip must show both dark border ({dark_pixels}) and bright 35mm sprocket holes ({hole_pixels})"
    );

    // Verify bottom film strip border also has sprocket holes
    let mut bot_holes = 0u32;
    for y in (height - 18)..(height - 2) {
        for x in 0..width {
            let px = preview_img.get_pixel(x, y);
            let luma = (u32::from(px[0]) + u32::from(px[1]) + u32::from(px[2])) / 3;
            if luma > 200 {
                bot_holes += 1;
            }
        }
    }
    assert!(
        bot_holes > 300,
        "Bottom film strip must show bright 35mm sprocket holes ({bot_holes})"
    );

    // Verify upper & lower video frames appear with distinct colors
    let upper_rgb = avg_rgb_in_box(&preview_img, 100, 42, 220, 72);
    let lower_rgb = avg_rgb_in_box(&preview_img, 100, 108, 220, 138);
    assert!(
        upper_rgb[0] > upper_rgb[2] + 80.0,
        "Upper frame must stay warm orange: {upper_rgb:?}"
    );
    assert!(
        lower_rgb[2] > lower_rgb[0] + 80.0,
        "Lower frame must stay cool blue: {lower_rgb:?}"
    );

    // Export MP4 and confirm parity
    let mp4_path = dir.path("filmstrip_2up.mp4");
    let spec = VideoExportSpec {
        output_path: mp4_path.to_string_lossy().into_owned(),
        width,
        height,
        fps: 30,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    app.export_video_with_encoding(&project_id, &spec, &VideoEncodingSettings::default())
        .expect("export filmstrip mp4");

    let exported_img = extract_video_frame_at_ms(&mp4_path, 750);
    let psnr = compute_psnr_db(&preview_img, &exported_img);
    let ssim = compute_ssim_luma(&preview_img, &exported_img);
    eprintln!("[Issue #370] filmstrip_2up_vertical parity: PSNR={psnr:.2} dB, SSIM={ssim:.4}");
    assert!(psnr >= 34.0, "Expected PSNR >= 34 dB, got {psnr:.2} dB");
    assert!(ssim >= 0.95, "Expected SSIM >= 0.95, got {ssim:.4}");
}

#[test]
fn scenario_3_collage_4up_and_arbitrary_custom_5slot_preset() {
    let dir = ScratchDir::new("collage_and_5slot");
    let width = 320;
    let height = 180;

    let colors: [[u8; 3]; 5] = [
        [230, 50, 50],  // Red
        [50, 200, 80],  // Green
        [50, 110, 235], // Blue
        [235, 200, 45], // Yellow
        [210, 65, 215], // Magenta (5th slot center badge!)
    ];
    let mut paths = Vec::new();
    for (idx, rgb) in colors.iter().enumerate() {
        let p = dir.path(&format!("slot_{idx}.png"));
        write_solid_card_png(&p, width, height, *rgb);
        paths.push(p.to_string_lossy().into_owned());
    }

    let app = ShitateyaApp::with_preset_dir(dir.path("presets"));

    // Part A: Built-in 4-up overlapping collage
    let p4 = create_test_project(&app, "Collage 4Up", width, height);
    let (_, added4) = app
        .add_media_assets(&p4, &paths[..4], "test")
        .expect("add 4 assets");
    let ids4: Vec<String> = added4.iter().map(|a| a.id.clone()).collect();
    let (_, outcome4) = app
        .apply_scene_composition_preset(
            &p4,
            "builtin_scene_collage_4up_overlap",
            &ids4,
            0,
            Some(2_000),
            true,
            "test",
        )
        .expect("apply 4up collage");
    assert_eq!(outcome4.created_clip_ids.len(), 4);
    let frame4 = app
        .render_timeline_frame(&p4, 1_500, None)
        .expect("render 4up collage");
    let img4 = image::load_from_memory(&frame4.bytes)
        .expect("decode 4up")
        .to_rgba8();
    assert!(
        avg_rgb_in_box(&img4, 40, 25, 80, 55)[0] > 180.0,
        "TL card red"
    );
    assert!(
        avg_rgb_in_box(&img4, 240, 25, 280, 55)[1] > 160.0,
        "TR card green"
    );
    assert!(
        avg_rgb_in_box(&img4, 40, 125, 80, 155)[2] > 180.0,
        "BL card blue"
    );
    assert!(
        avg_rgb_in_box(&img4, 240, 125, 280, 155)[0] > 180.0,
        "BR card yellow"
    );

    // Part B: Custom arbitrary 5-slot user-authored preset (proving ZERO fixed-layout limits!)
    let make_slot = |key: &str, z: u32, px: f64, py: f64, scale: f64| SceneSlotSpec {
        slot_key: key.to_string(),
        label: format!("カスタム枠 {key}"),
        accepted_kinds: vec!["any".to_string()],
        z_order: z,
        start_offset_ms: z * 100,
        duration_ms: None,
        fit_mode: Some("cover".to_string()),
        crop: None,
        blend_mode: None,
        pos_x: px,
        pos_y: py,
        scale,
        rotation: 0.0,
        opacity: 1.0,
        keyframes: vec![
            PresetKeyframeTemplate::new("opacity", 0.0, 0.0, Some(CubicBezierCurve::EASE_OUT)),
            PresetKeyframeTemplate::new("opacity", 0.2, 1.0, Some(CubicBezierCurve::EASE_OUT)),
        ],
        color_grade: None,
        effects: Vec::new(),
        transition_in: None,
        transition_duration_ms: None,
    };

    let custom_5slot = SceneCompositionPreset {
        id: "custom_5slot_mosaic_hero".to_string(),
        name: "独自5スロット・四隅＋中央バッジ".to_string(),
        description:
            "任意の5スロット構成と垂直・水平仕切り線＋左右フィルム枠を組み合わせたカスタム構成"
                .to_string(),
        is_builtin: false,
        tags: vec!["custom".to_string(), "5slot".to_string()],
        default_duration_ms: 3_000,
        slots: vec![
            make_slot("tl", 0, -0.25, -0.25, 0.45),
            make_slot("tr", 1, 0.25, -0.25, 0.45),
            make_slot("bl", 2, -0.25, 0.25, 0.45),
            make_slot("br", 3, 0.25, 0.25, 0.45),
            make_slot("center_hero", 4, 0.0, 0.0, 0.36),
        ],
        overlays: vec![
            SceneOverlaySpec::SplitDivider {
                orientation: SplitDividerOrientation::Vertical,
                positions: vec![0.5],
                thickness_px: 2,
                color_hex: "#ffffff".to_string(),
            },
            SceneOverlaySpec::FilmStripFrame {
                edge: FilmStripEdge::LeftRight,
                bar_ratio: 0.06,
                frame_color_hex: "#111111".to_string(),
                hole_color_hex: "#eeeeee".to_string(),
                hole_count: 6,
                border_px: 1,
            },
        ],
        scene_color_grade: None,
        subtitle_default: None,
    };
    app.save_scene_composition_preset(custom_5slot)
        .expect("save custom 5-slot preset");

    let p5 = create_test_project(&app, "Custom 5-Slot", width, height);
    let (_, added5) = app
        .add_media_assets(&p5, &paths, "test")
        .expect("add 5 assets");
    let ids5: Vec<String> = added5.iter().map(|a| a.id.clone()).collect();
    let (_, outcome5) = app
        .apply_scene_composition_preset(
            &p5,
            "custom_5slot_mosaic_hero",
            &ids5,
            0,
            Some(2_000),
            false,
            "test",
        )
        .expect("apply custom 5-slot preset");

    // 5 media clips + 1 overlay clip = 6 clips
    assert_eq!(outcome5.created_clip_ids.len(), 6);
    let frame5 = app
        .render_timeline_frame(&p5, 1_500, None)
        .expect("render 5-slot frame");
    let img5 = image::load_from_memory(&frame5.bytes)
        .expect("decode 5-slot frame")
        .to_rgba8();

    // Center hero slot (z_order = 4, magenta) must sit on top of all 4 corner slots!
    let center_rgb = avg_rgb_in_box(&img5, 145, 78, 175, 102);
    assert!(
        center_rgb[0] > 180.0 && center_rgb[2] > 180.0 && center_rgb[1] < 100.0,
        "Center z=4 slot must be magenta on top of corners: {center_rgb:?}"
    );
}

#[test]
fn scenario_4_roundtrip_timeline_capture_swap_media_reapply() {
    let dir = ScratchDir::new("capture_roundtrip");
    let presets_dir = dir.path("presets");
    let width = 320;
    let height = 180;

    let src_a1 = dir.path("a1_red.png");
    let src_a2 = dir.path("a2_blue.png");
    let src_b1 = dir.path("b1_cyan.png");
    let src_b2 = dir.path("b2_orange.png");
    write_solid_card_png(&src_a1, width, height, [220, 40, 40]);
    write_solid_card_png(&src_a2, width, height, [40, 80, 230]);
    write_solid_card_png(&src_b1, width, height, [40, 215, 220]);
    write_solid_card_png(&src_b2, width, height, [240, 145, 35]);

    let app = ShitateyaApp::with_preset_dir(&presets_dir);
    let proj_a = create_test_project(&app, "Source Scene A", width, height);

    // Build custom 2-track scene on Project A in range [1000ms, 4000ms]
    let clip_bg = TimelineClip {
        id: "clip_a_bg".to_string(),
        name: "背景スロット".to_string(),
        source_path: src_a1.to_string_lossy().into_owned(),
        start_ms: 1_000,
        duration_ms: 3_000,
        source_in_ms: 0,
        transform: ClipTransform {
            crop_x: 0.0,
            crop_y: 0.0,
            crop_width: 1.0,
            crop_height: 1.0,
            zoom: 1.0,
            pan_x: 0.0,
            pan_y: 0.0,
            rotation_deg: 0.0,
            opacity: 1.0,
        },
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
        fit_mode: Some(ClipFitMode::Cover),
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    };
    let clip_pip = TimelineClip {
        id: "clip_a_pip".to_string(),
        name: "PiPスロット".to_string(),
        source_path: src_a2.to_string_lossy().into_owned(),
        start_ms: 1_400,
        duration_ms: 2_600,
        source_in_ms: 0,
        transform: ClipTransform {
            crop_x: 0.1,
            crop_y: 0.1,
            crop_width: 0.8,
            crop_height: 0.8,
            zoom: 0.45,
            pan_x: 0.22,
            pan_y: -0.18,
            rotation_deg: 0.0,
            opacity: 0.95,
        },
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: vec![
            KeyframeSpec {
                id: "kf_pip_x0".to_string(),
                property: KeyframeProperty::PanX,
                time_ms: 0,
                value: 0.65,
                easing: EasingKind::CubicBezier {
                    x1: 0.16,
                    y1: 1.0,
                    x2: 0.3,
                    y2: 1.0,
                },
            },
            KeyframeSpec {
                id: "kf_pip_x1".to_string(),
                property: KeyframeProperty::PanX,
                time_ms: 650,
                value: 0.22,
                easing: EasingKind::EaseOut,
            },
        ],
        effects: vec![EffectSpec {
            id: "fx_border".to_string(),
            kind: EffectKind::Border,
            enabled: true,
            intensity: 4.0,
            color_hex: Some("#ffffff".to_string()),
            secondary: None,
        }],
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
        fit_mode: Some(ClipFitMode::Cover),
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    };
    app.add_timeline_clip(&proj_a, "v1", clip_bg, ClipPlacementMode::Exact, "test")
        .expect("add bg clip");
    app.add_timeline_clip(&proj_a, "v2", clip_pip, ClipPlacementMode::Exact, "test")
        .expect("add pip clip");
    app.set_clip_blend_mode(&proj_a, "clip_a_pip", TimelineBlendMode::Normal, "test")
        .expect("set blend mode");

    let mut adj = AdjustmentClip::new("adj_scene_a", "Cinema Grade", 1_000, 3_000);
    adj.color_adjustment.contrast = 0.18;
    app.upsert_adjustment_clip(&proj_a, adj, "test")
        .expect("upsert adj clip");

    app.apply_subtitle_default_preset(
        &proj_a,
        "builtin_subtitle_cinematic_thin",
        Some("sub_1"),
        false,
        "test",
    )
    .expect("set subtitle default on project A");

    // Reverse-capture [1000ms, 4000ms] into a reusable custom scene preset!
    let captured = app
        .capture_timeline_range_as_scene_preset(
            &proj_a,
            1_000,
            4_000,
            "captured_pip_scene".to_string(),
            "自作PiPシーン".to_string(),
            "作品Aから逆変換保存したPiP演出".to_string(),
            vec!["captured".to_string(), "pip".to_string()],
        )
        .expect("capture timeline range as scene preset");

    assert_eq!(captured.default_duration_ms, 3_000);
    assert_eq!(captured.slots.len(), 2);
    assert_eq!(captured.slots[0].z_order, 0);
    assert_eq!(captured.slots[0].start_offset_ms, 0);
    assert_eq!(captured.slots[1].z_order, 1);
    assert_eq!(captured.slots[1].start_offset_ms, 400);
    assert_eq!(captured.slots[1].keyframes.len(), 2);
    assert_eq!(captured.slots[1].effects.len(), 1);
    assert!(captured.scene_color_grade.is_some());
    assert!(captured.subtitle_default.is_some());
    assert!(
        presets_dir
            .join("scenes")
            .join("captured_pip_scene.json")
            .is_file(),
        "Captured scene preset must persist as <presets_dir>/scenes/<id>.json"
    );

    // Apply captured preset to brand-new Project B with swapped Cyan & Orange assets!
    let proj_b = create_test_project(&app, "Target Scene B", width, height);
    let (_, added_b) = app
        .add_media_assets(
            &proj_b,
            &[
                src_b1.to_string_lossy().into_owned(),
                src_b2.to_string_lossy().into_owned(),
            ],
            "test",
        )
        .expect("add media to project B");
    let ids_b: Vec<String> = added_b.iter().map(|a| a.id.clone()).collect();

    let (seq_b, outcome_b) = app
        .apply_scene_composition_preset(
            &proj_b,
            "captured_pip_scene",
            &ids_b,
            500,
            None,
            true,
            "test",
        )
        .expect("apply captured preset to project B");

    assert_eq!(outcome_b.created_clip_ids.len(), 2);
    assert!(outcome_b.adjustment_clip_id.is_some());
    assert!(outcome_b.subtitle_default_applied);
    let v1_b = seq_b.tracks.iter().find(|t| t.id == "v1").expect("v1");
    let v2_b = seq_b.tracks.iter().find(|t| t.id == "v2").expect("v2");
    assert_eq!(v1_b.clips[0].start_ms, 500);
    assert_eq!(v2_b.clips[0].start_ms, 900);
    assert_eq!(v2_b.clips[0].keyframes.len(), 2);
    assert_eq!(v2_b.clips[0].effects.len(), 1);

    // Render Project B at 2200ms (after PiP slide settles): background is cyan, top-right PiP is orange!
    let frame_b = app
        .render_timeline_frame(&proj_b, 2_200, None)
        .expect("render project B");
    let img_b = image::load_from_memory(&frame_b.bytes)
        .expect("decode project B")
        .to_rgba8();
    let bg_left = avg_rgb_in_box(&img_b, 20, 120, 70, 160);
    let pip_tr = avg_rgb_in_box(&img_b, 200, 38, 250, 72);
    assert!(
        bg_left[1] > 160.0 && bg_left[2] > 160.0 && bg_left[0] < 90.0,
        "Project B background must be swapped cyan: {bg_left:?}"
    );
    assert!(
        pip_tr[0] > 180.0 && pip_tr[2] < 80.0,
        "Project B PiP must be swapped orange: {pip_tr:?}"
    );
}

#[test]
fn scenario_5_subtitle_default_preset_and_cinemascope_dramatic_parity() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("Skipping scenario_5: ffmpeg not available");
        return;
    }

    let dir = ScratchDir::new("cinemascope_subtitle");
    let width = 320;
    let height = 180;

    let hero_path = dir.path("hero_teal.png");
    write_solid_card_png(&hero_path, width, height, [46, 152, 168]);

    let app = ShitateyaApp::with_preset_dir(dir.path("presets"));
    let project_id = create_test_project(&app, "CinemaScope Scene", width, height);
    let (_, added) = app
        .add_media_assets(
            &project_id,
            &[hero_path.to_string_lossy().into_owned()],
            "test",
        )
        .expect("add hero");
    let asset_ids = vec![added[0].id.clone()];

    // Apply builtin_scene_cinemascope_dramatic (2.35:1 black bars + high contrast + thin cinematic subtitle default)
    let (seq_after_scene, outcome) = app
        .apply_scene_composition_preset(
            &project_id,
            "builtin_scene_cinemascope_dramatic",
            &asset_ids,
            0,
            Some(1_500),
            true,
            "test",
        )
        .expect("apply cinemascope preset");

    assert!(outcome.overlay_asset_path.is_some());
    assert!(outcome.adjustment_clip_id.is_some());
    assert!(outcome.subtitle_default_applied);
    let sub_track = seq_after_scene
        .tracks
        .iter()
        .find(|t| t.id == "sub_1")
        .expect("sub_1 track");
    let default_style = sub_track
        .default_subtitle_style
        .as_ref()
        .expect("subtitle default style set by scene preset");
    assert_eq!(default_style.font_family, "Noto Serif JP");
    assert_eq!(default_style.font_size, 34);
    assert_eq!(default_style.font_weight, 300);

    // Add 2 existing cues with default style, then batch-update via apply_subtitle_default_preset!
    for (idx, text) in ["最初のセリフ", "次のセリフ"].iter().enumerate() {
        let cue = SubtitleCue {
            id: format!("cue_{idx}"),
            start_ms: (idx as u32) * 700,
            end_ms: (idx as u32) * 700 + 600,
            text: (*text).to_string(),
            style: SubtitleStyle::default(),
            karaoke: None,
        };
        app.upsert_subtitle_cue(&project_id, "sub_1", cue, "test")
            .expect("upsert cue");
    }

    let (seq_sub, sub_outcome) = app
        .apply_subtitle_default_preset(
            &project_id,
            "builtin_subtitle_emphasis_box",
            Some("sub_1"),
            true,
            "test",
        )
        .expect("apply subtitle default preset with batch update");

    assert_eq!(sub_outcome.track_id, "sub_1");
    assert_eq!(sub_outcome.updated_cue_count, 2);
    assert_eq!(sub_outcome.style.color_hex, "#ffd447");
    let updated_sub_track = seq_sub.tracks.iter().find(|t| t.id == "sub_1").unwrap();
    assert_eq!(
        updated_sub_track
            .default_subtitle_style
            .as_ref()
            .unwrap()
            .font_weight,
        800
    );
    assert!(updated_sub_track
        .subtitle_cues
        .iter()
        .all(|c| c.style.color_hex == "#ffd447" && c.style.animation == SubtitleAnimation::Pop));

    // Per-cue override still works independently without changing track default!
    let custom_cue = SubtitleCue {
        id: "cue_1".to_string(),
        start_ms: 700,
        end_ms: 1_300,
        text: "個別上書き字幕".to_string(),
        style: SubtitleStyle {
            position: SubtitlePosition::Top,
            color_hex: "#ffffff".to_string(),
            ..sub_outcome.style.clone()
        },
        karaoke: None,
    };
    let seq_override = app
        .upsert_subtitle_cue(&project_id, "sub_1", custom_cue, "test")
        .expect("per-cue override");
    let ov_track = seq_override
        .tracks
        .iter()
        .find(|t| t.id == "sub_1")
        .unwrap();
    assert_eq!(
        ov_track.subtitle_cues[0].style.position,
        SubtitlePosition::Bottom
    );
    assert_eq!(
        ov_track.subtitle_cues[1].style.position,
        SubtitlePosition::Top
    );

    // Verify 2.35:1 CinemaScope letterbox bars in Preview & MP4 Export
    let preview = app
        .render_timeline_frame(&project_id, 500, None)
        .expect("render cinemascope preview");
    let preview_img = image::load_from_memory(&preview.bytes)
        .expect("decode cinemascope preview")
        .to_rgba8();

    let top_bar = avg_rgb_in_box(&preview_img, 40, 2, 280, 16);
    let bot_bar = avg_rgb_in_box(&preview_img, 40, height - 16, 280, height - 2);
    let mid_frame = avg_rgb_in_box(&preview_img, 40, 60, 120, 110);
    assert!(
        top_bar[0] < 12.0 && top_bar[1] < 12.0 && top_bar[2] < 12.0,
        "top 2.35:1 bar dark cinema black: {top_bar:?}"
    );
    assert!(
        bot_bar[0] < 12.0 && bot_bar[1] < 12.0 && bot_bar[2] < 12.0,
        "bottom 2.35:1 bar dark cinema black: {bot_bar:?}"
    );
    assert!(
        mid_frame[1] > 100.0 && mid_frame[2] > 100.0,
        "center content visible: {mid_frame:?}"
    );

    let mp4_path = dir.path("cinemascope.mp4");
    let spec = VideoExportSpec {
        output_path: mp4_path.to_string_lossy().into_owned(),
        width,
        height,
        fps: 30,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: true,
    };
    app.export_video_with_encoding(&project_id, &spec, &VideoEncodingSettings::default())
        .expect("export cinemascope mp4");

    let exported_img = extract_video_frame_at_ms(&mp4_path, 500);
    let psnr = compute_psnr_db(&preview_img, &exported_img);
    let ssim = compute_ssim_luma(&preview_img, &exported_img);
    eprintln!("[Issue #370] cinemascope_dramatic parity: PSNR={psnr:.2} dB, SSIM={ssim:.4}");
    assert!(psnr >= 34.0, "Expected PSNR >= 34 dB, got {psnr:.2} dB");
    assert!(ssim >= 0.95, "Expected SSIM >= 0.95, got {ssim:.4}");

    // Ensure unused PresetMaskShape/PresetMaskTemplate/PresetColorTemplate/PresetEffectTemplate imports
    // stay exercised via an explicit validation smoke check
    let sample_mask = PresetMaskTemplate {
        shape: PresetMaskShape::Rectangle,
        aspect_ratio: None,
        x: 0.0,
        y: 0.0,
        width: 1.0,
        height: 1.0,
        corner_radius: 0.0,
        feather: 0.0,
        gradient_angle_deg: 0.0,
        invert: false,
        fit_cover: true,
    };
    sample_mask.validate().expect("mask valid");
    PresetColorTemplate::default()
        .validate()
        .expect("color valid");
    PresetEffectTemplate::new("border", 4.0)
        .validate()
        .expect("effect valid");
}
