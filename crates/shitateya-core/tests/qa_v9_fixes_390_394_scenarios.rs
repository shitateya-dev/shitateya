//! 利用者シナリオ: QA v9 で検出された実素材バグ 5 件の一括修正検証
//! （Issues #390, #391, #392, #393, #394）。
//!
//! 1. **#390 回転クリップ + Border / DropShadow のプレビュー・書き出し一致**:
//!    1080×1920 キャンバスに -4° / +4° / +3° で傾けた実写真風カードへ白枠（Border）と影（DropShadow）
//!    を付けて静止画プレビューと MP4 書き出しを比較し、四隅の透過隙間が消滅して
//!    `PSNR >= 35 dB`・`SSIM >= 0.96` で一致すること。
//! 2. **#391 可搬プロジェクト収集（`collect_project_assets`）での生成オーバーレイ PNG 収集**:
//!    `builtin_scene_filmstrip_2up_vertical` を適用したプロジェクトで `collect_project_assets` を実行し、
//!    `.sht` と `<stem>_assets/` だけを新フォルダへ移して元フォルダを削除した状態で開き直したとき、
//!    `missing_count == 0` かつ移動前後の描画フレームが完全一致（`PSNR = inf`）すること。
//! 3. **#392 縦長 1080×1920 / 横長 1920×1080 × 縦横混在素材の 3段ギャラリー＆映画フィルム2分割**:
//!    - `builtin_scene_staggered_3row_gallery` へ 9:16 / 3:4 / 16:9 混在写真を流し込んでも全 3 段が
//!      等しい高さ（高さ比 `<= 1.05`）で横幅いっぱいに埋まり、Preview vs MP4 が `PSNR >= 35 dB` で一致すること。
//!    - `builtin_scene_filmstrip_2up_vertical` へ 16:9 横素材を 1080×1920 縦長＆1920×1080 横長キャンバスの
//!      双方へ適用したとき、上下 2 窓の充填率がともに `>= 0.95`（スリット潰れゼロ）かつ
//!      35mm スプロケット穴の縦横比が縦伸びせず適正範囲 `[0.75, 1.60]` に収まること。
//! 4. **#393 オーバーレイ付きシーン＆部分区間の逆変換キャプチャ往復**:
//!    - `builtin_scene_filmstrip_2up_vertical` を `.sht` 保存→再読込→`capture_timeline_range_as_scene_preset`
//!      で逆変換したとき、オーバーレイ PNG が通常の素材枠（`slot_3`）へ化けず `slots.len() == 2` かつ
//!      `overlays.len() == 2` として保たれ、別素材 2 枚へ再適用しても 35mm フィルム枠と上下 2 画面が再現されること。
//!    - `builtin_scene_staggered_3row_gallery` の定着済み後半区間 `[1500, 3500]` を部分キャプチャしたとき、
//!      済んだ登場アニメがやり直されず定着状態で取り込まれること。さらに登場途中の `[500, 2500]` を
//!      部分キャプチャしたとき、境界補間値と `[0.0, 1.0]` 正規化時刻が破綻なく再計算されること。
//! 5. **#394 短い尺指定での時間差プリセット比例スケーリング**:
//!    `builtin_scene_collage_4up_overlap`（既定 4000ms, offsets 0/250/500/750ms）へ `duration_ms = 500`,
//!    `100`, `1` を指定して適用したとき、指定尺外へはみ出す `1ms` クリップや同一プロパティ上の
//!    重複キーフレーム時刻が一切生まれず、全クリップが `[insert_at_ms, insert_at_ms + duration_ms]` 内に
//!    収まって正常描画・書き出しできること。

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::presets::adapters::render_scene_overlays_png;
use shitateya_core::features::presets::domain::{
    FilmStripEdge, SceneOverlaySpec, SplitDividerOrientation,
};
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::adapters::FfmpegVideoExporter;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipFitMode, ClipPlacementMode, ClipTransform, EffectKind,
    EffectSpec, KeyframeProperty, TimelineClip, TrackKind, VideoEncodingSettings, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_qa_v9_390_394_{label}_{}_{seq}",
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

fn write_textured_photo_png(
    path: &Path,
    width: u32,
    height: u32,
    base_rgb: [u8; 3],
    accent_rgb: [u8; 3],
) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create parent dir");
    }
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        let ty = f64::from(y) / f64::from(height.max(1));
        for x in 0..width {
            let tx = f64::from(x) / f64::from(width.max(1));
            let mix = (0.25 + 0.50 * tx + 0.25 * ty).clamp(0.0, 1.0);
            let r = (f64::from(base_rgb[0]) * (1.0 - mix * 0.35)
                + f64::from(accent_rgb[0]) * (mix * 0.35))
                .round()
                .clamp(0.0, 255.0) as u8;
            let g = (f64::from(base_rgb[1]) * (1.0 - mix * 0.35)
                + f64::from(accent_rgb[1]) * (mix * 0.35))
                .round()
                .clamp(0.0, 255.0) as u8;
            let b = (f64::from(base_rgb[2]) * (1.0 - mix * 0.35)
                + f64::from(accent_rgb[2]) * (mix * 0.35))
                .round()
                .clamp(0.0, 255.0) as u8;
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    img.save(path).expect("save photo png");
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
        return f64::INFINITY;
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

fn create_test_project(
    app: &ShitateyaApp,
    name: &str,
    width: u32,
    height: u32,
    bg_hex: &str,
) -> String {
    let canvas = CanvasSpec {
        width,
        height,
        fps: 30,
        background_hex: bg_hex.to_string(),
    };
    let snap = app
        .create_project(name.to_string(), canvas, "test")
        .expect("create project");
    snap.document.id
}

#[test]
fn scenario_390_rotated_clips_with_border_and_shadow_match_preview_and_export() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("Skipping scenario_390: ffmpeg not available");
        return;
    }

    let dir = ScratchDir::new("issue390_rot_border");
    let width = 1080;
    let height = 1920;

    let card1 = dir.path("card1_coral.png");
    let card2 = dir.path("card2_teal.png");
    let card3 = dir.path("card3_amber.png");
    write_textured_photo_png(&card1, 640, 480, [225, 78, 66], [250, 145, 110]);
    write_textured_photo_png(&card2, 640, 480, [38, 165, 175], [90, 215, 220]);
    write_textured_photo_png(&card3, 640, 480, [230, 175, 45], [248, 210, 110]);

    let app = ShitateyaApp::with_preset_dir(dir.path("presets"));
    let pid = create_test_project(&app, "Rotated Border Parity", width, height, "#14161c");

    // 3 tilted cards (-4°, +4°, +3°) with crisp white Border (4px) and subtle DropShadow
    let placements: [(&str, &Path, f64, f64, f64, bool); 3] = [
        ("card_top", &card1, -0.14, -0.26, -4.0, false),
        ("card_mid", &card2, 0.14, 0.02, 4.0, true),
        ("card_bot", &card3, -0.08, 0.28, 3.0, false),
    ];

    for (idx, (cid, path, pan_x, pan_y, rot_deg, with_shadow)) in placements.iter().enumerate() {
        let track_id = if idx == 0 {
            "v1".to_string()
        } else if idx == 1 {
            "v2".to_string()
        } else {
            app.add_timeline_track(
                &pid,
                "v3".to_string(),
                "Video 3".to_string(),
                TrackKind::Video,
                "test",
            )
            .expect("add v3 track");
            "v3".to_string()
        };
        let mut effects = vec![EffectSpec {
            id: format!("fx_border_{cid}"),
            kind: EffectKind::Border,
            enabled: true,
            intensity: 4.0,
            color_hex: Some("#ffffff".to_string()),
            secondary: None,
        }];
        if *with_shadow {
            effects.push(EffectSpec {
                id: format!("fx_shadow_{cid}"),
                kind: EffectKind::DropShadow,
                enabled: true,
                intensity: 0.45,
                color_hex: Some("#000000".to_string()),
                secondary: Some(8.0),
            });
        }
        app.add_timeline_clip(
            &pid,
            &track_id,
            TimelineClip {
                id: (*cid).to_string(),
                name: (*cid).to_string(),
                source_path: path.to_string_lossy().into_owned(),
                start_ms: 0,
                duration_ms: 1_500,
                source_in_ms: 0,
                transform: ClipTransform {
                    zoom: 0.44,
                    pan_x: *pan_x,
                    pan_y: *pan_y,
                    rotation_deg: *rot_deg,
                    opacity: 1.0,
                    ..ClipTransform::default()
                },
                adjustment: ClipColorAdjustment::default(),
                transition_in: None,
                keyframes: Vec::new(),
                effects,
                volume_db: 0.0,
                audio_gain_db: 0.0,
                fade_in_ms: 0,
                fade_out_ms: 0,
                muted: false,
                fit_mode: Some(ClipFitMode::Contain),
                start_frame: None,
                duration_frames: None,
                source_in_frame: None,
            },
            ClipPlacementMode::Exact,
            "test",
        )
        .expect("add tilted bordered card");
    }

    let preview = app
        .render_timeline_frame(&pid, 1_000, None)
        .expect("render tilted bordered preview");
    let preview_img = image::load_from_memory(&preview.bytes)
        .expect("decode preview")
        .to_rgba8();

    let mp4_path = dir.path("tilted_bordered.mp4");
    let spec = VideoExportSpec {
        output_path: mp4_path.to_string_lossy().into_owned(),
        width,
        height,
        fps: 30,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    app.export_video_with_encoding(&pid, &spec, &VideoEncodingSettings::default())
        .expect("export tilted bordered mp4");

    let exported_img = extract_video_frame_at_ms(&mp4_path, 1_000);
    let psnr = compute_psnr_db(&preview_img, &exported_img);
    let ssim = compute_ssim_luma(&preview_img, &exported_img);
    eprintln!(
        "[Issue #390] 1080x1920 rotated(-4/+4/+3 deg) + Border + DropShadow parity: PSNR={psnr:.2} dB, SSIM={ssim:.4}"
    );
    assert!(
        psnr >= 35.0,
        "Issue #390 regression: expected rotated+bordered Preview vs MP4 PSNR >= 35.0 dB, got {psnr:.2} dB"
    );
    assert!(
        ssim >= 0.96,
        "Issue #390 regression: expected rotated+bordered Preview vs MP4 SSIM >= 0.96, got {ssim:.4}"
    );
}

#[test]
fn scenario_391_collect_project_assets_packages_generated_overlay_png_portably() {
    let dir = ScratchDir::new("issue391_portable_overlay");
    let width = 320;
    let height = 180;

    let photo1 = dir.path("external_photos/p1.png");
    let photo2 = dir.path("external_photos/p2.png");
    write_textured_photo_png(&photo1, 480, 320, [220, 120, 45], [250, 180, 90]);
    write_textured_photo_png(&photo2, 480, 320, [45, 130, 220], [95, 195, 250]);

    let shared_dir = dir.path("shared");
    let sht_path = shared_dir.join("my_film.sht");
    let sht_str = sht_path.to_string_lossy().into_owned();

    let app = ShitateyaApp::with_preset_dir(dir.path("presets"));
    let pid = create_test_project(&app, "My Film", width, height, "#101216");
    app.save_project_to_path(&pid, &sht_str)
        .expect("save initial project under shared/");

    let (_, added) = app
        .add_media_assets(
            &pid,
            &[
                photo1.to_string_lossy().into_owned(),
                photo2.to_string_lossy().into_owned(),
            ],
            "test",
        )
        .expect("add photos");
    let asset_ids: Vec<String> = added.iter().map(|a| a.id.clone()).collect();

    let (_, outcome) = app
        .apply_scene_composition_preset(
            &pid,
            "builtin_scene_filmstrip_2up_vertical",
            &asset_ids,
            0,
            Some(2_000),
            true,
            "test",
        )
        .expect("apply filmstrip preset");
    let original_overlay = outcome
        .overlay_asset_path
        .as_deref()
        .expect("overlay PNG generated");
    assert!(
        original_overlay.contains("generated_overlays") && Path::new(original_overlay).is_file(),
        "Overlay initially created under shared/assets/generated_overlays/: {original_overlay}"
    );

    let before_frame = app
        .render_timeline_frame(&pid, 1_000, None)
        .expect("render before collect");
    let before_img = image::load_from_memory(&before_frame.bytes)
        .expect("decode before")
        .to_rgba8();

    // Collect assets into shared/my_film_assets/
    let report = app
        .collect_project_assets(&pid, "test")
        .expect("collect project assets");
    assert_eq!(report.missing.len(), 0, "no missing assets during collect");
    assert_eq!(
        report.copied.len(),
        3,
        "2 photos + 1 generated overlay PNG must ALL be collected into my_film_assets/: {report:?}"
    );
    let assets_dir = shared_dir.join("my_film_assets");
    let canonical_assets_dir = fs::canonicalize(&assets_dir).unwrap_or_else(|_| assets_dir.clone());
    assert!(
        report.copied.iter().any(|m| {
            m.from == original_overlay
                && fs::canonicalize(&m.to)
                    .unwrap_or_else(|_| PathBuf::from(&m.to))
                    .starts_with(&canonical_assets_dir)
        }),
        "generated overlay PNG must be copied into my_film_assets/: {:?}",
        report.copied
    );

    // 2nd collect is idempotent (0 new copies, all 3 already inside my_film_assets/)
    let report2 = app
        .collect_project_assets(&pid, "test")
        .expect("second collect");
    assert_eq!(report2.copied.len(), 0, "2nd collect must copy 0 files");
    assert_eq!(
        report2.already_inside_count, 3,
        "all 3 assets must already be inside my_film_assets/"
    );

    // Move ONLY my_film.sht + my_film_assets/ to a brand-new packed/ directory and DELETE shared/ + external_photos/
    let packed_dir = dir.path("packed");
    let packed_assets = packed_dir.join("my_film_assets");
    fs::create_dir_all(&packed_assets).expect("create packed assets dir");
    fs::copy(&sht_path, packed_dir.join("my_film.sht")).expect("copy .sht");
    for entry in fs::read_dir(&assets_dir).expect("read my_film_assets") {
        let entry = entry.expect("dir entry");
        let dst = packed_assets.join(entry.file_name());
        fs::copy(entry.path(), dst).expect("copy collected asset");
    }
    fs::remove_dir_all(&shared_dir).expect("delete original shared/");
    fs::remove_dir_all(dir.path("external_photos")).expect("delete original external_photos/");

    // Reopen packed/my_film.sht in a fresh app instance and verify 0 missing assets + bit-identical render!
    let fresh_app = ShitateyaApp::with_preset_dir(dir.path("presets"));
    let packed_sht = packed_dir
        .join("my_film.sht")
        .to_string_lossy()
        .into_owned();
    let reopened = fresh_app
        .open_project_from_path(&packed_sht, "test")
        .expect("reopen packed project");
    let missing = fresh_app
        .list_missing_assets(&reopened.document.id)
        .expect("list missing assets");
    assert_eq!(
        missing.len(),
        0,
        "Issue #391 regression: expected missing_count == 0 after moving .sht + _assets/, got {missing:?}"
    );

    let after_frame = fresh_app
        .render_timeline_frame(&reopened.document.id, 1_000, None)
        .expect("render reopened packed project");
    let after_img = image::load_from_memory(&after_frame.bytes)
        .expect("decode after")
        .to_rgba8();
    let psnr = compute_psnr_db(&before_img, &after_img);
    eprintln!("[Issue #391] portable move parity: missing_count=0, PSNR={psnr}");
    assert!(
        psnr.is_infinite(),
        "Portable moved project with generated filmstrip overlay must render bit-identically (PSNR=inf), got {psnr}"
    );
}

#[test]
fn scenario_392_portrait_and_landscape_mixed_aspect_layouts_and_sprocket_proportions() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("Skipping scenario_392: ffmpeg not available");
        return;
    }

    let dir = ScratchDir::new("issue392_portrait_layout");
    let app = ShitateyaApp::with_preset_dir(dir.path("presets"));

    // Mixed aspect real-world photo dimensions: 9:16 portrait, 3:4 portrait, 16:9 landscape
    let p_9_16 = dir.path("photo_9_16.png");
    let p_3_4 = dir.path("photo_3_4.png");
    let p_16_9 = dir.path("photo_16_9.png");
    write_textured_photo_png(&p_9_16, 540, 960, [225, 55, 55], [245, 110, 80]);
    write_textured_photo_png(&p_3_4, 540, 720, [48, 200, 95], [100, 235, 140]);
    write_textured_photo_png(&p_16_9, 960, 540, [55, 118, 235], [115, 175, 250]);

    // Part A: staggered_3row_gallery on portrait 1080x1920 with mixed 9:16 / 3:4 / 16:9 photos
    let pid_3row = create_test_project(&app, "Portrait 3Row", 1080, 1920, "#08090c");
    let (_, added_3) = app
        .add_media_assets(
            &pid_3row,
            &[
                p_9_16.to_string_lossy().into_owned(),
                p_3_4.to_string_lossy().into_owned(),
                p_16_9.to_string_lossy().into_owned(),
            ],
            "test",
        )
        .expect("add 3 mixed photos");
    let ids_3: Vec<String> = added_3.iter().map(|a| a.id.clone()).collect();
    app.apply_scene_composition_preset(
        &pid_3row,
        "builtin_scene_staggered_3row_gallery",
        &ids_3,
        0,
        Some(2_000),
        false,
        "test",
    )
    .expect("apply staggered_3row on 1080x1920");

    let settled = app
        .render_timeline_frame(&pid_3row, 1_800, None)
        .expect("render settled portrait 3-row");
    let img_3row = image::load_from_memory(&settled.bytes)
        .expect("decode 3row")
        .to_rgba8();

    // Measure filled row pixel heights in top / mid / bottom thirds along center column
    let measure_band_height = |y_min: u32, y_max: u32| -> u32 {
        let mut count = 0u32;
        for y in y_min..y_max {
            let px = img_3row.get_pixel(540, y);
            let max_ch = px[0].max(px[1]).max(px[2]);
            if max_ch > 40 {
                count += 1;
            }
        }
        count
    };
    let top_h = measure_band_height(0, 640);
    let mid_h = measure_band_height(640, 1280);
    let bot_h = measure_band_height(1280, 1920);
    let min_h = top_h.min(mid_h).min(bot_h);
    let max_h = top_h.max(mid_h).max(bot_h);
    let height_ratio = f64::from(max_h) / f64::from(min_h.max(1));
    eprintln!(
        "[Issue #392] 1080x1920 staggered_3row mixed-aspect heights: top={top_h}px, mid={mid_h}px, bot={bot_h}px (ratio={height_ratio:.3})"
    );
    assert!(
        min_h >= 580 && height_ratio <= 1.05,
        "All 3 rows must have uniform ~598px height even with 9:16/3:4/16:9 photos: top={top_h}, mid={mid_h}, bot={bot_h}"
    );

    // Verify 3-row Preview vs MP4 parity on portrait 1080x1920
    let mp4_3row = dir.path("portrait_3row.mp4");
    app.export_video_with_encoding(
        &pid_3row,
        &VideoExportSpec {
            output_path: mp4_3row.to_string_lossy().into_owned(),
            width: 1080,
            height: 1920,
            fps: 30,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        },
        &VideoEncodingSettings::default(),
    )
    .expect("export portrait 3row mp4");
    let exp_3row = extract_video_frame_at_ms(&mp4_3row, 1_800);
    let psnr_3row = compute_psnr_db(&img_3row, &exp_3row);
    let ssim_3row = compute_ssim_luma(&img_3row, &exp_3row);
    eprintln!(
        "[Issue #392] 1080x1920 staggered_3row parity: PSNR={psnr_3row:.2} dB, SSIM={ssim_3row:.4}"
    );
    assert!(
        psnr_3row >= 35.0,
        "expected PSNR >= 35 dB, got {psnr_3row:.2}"
    );
    assert!(
        ssim_3row >= 0.96,
        "expected SSIM >= 0.96, got {ssim_3row:.4}"
    );

    // Part B: filmstrip_2up_vertical with 16:9 landscape assets on BOTH 1080x1920 portrait AND 1920x1080 landscape
    let land_a = dir.path("land_warm_16_9.png");
    let land_b = dir.path("land_cool_16_9.png");
    write_textured_photo_png(&land_a, 960, 540, [225, 130, 50], [248, 175, 90]);
    write_textured_photo_png(&land_b, 960, 540, [50, 145, 225], [95, 195, 250]);

    for (label, cw, ch) in [
        ("portrait_1080x1920", 1080u32, 1920u32),
        ("landscape_1920x1080", 1920u32, 1080u32),
    ] {
        let pid_fs = create_test_project(&app, label, cw, ch, "#050507");
        let (_, added_2) = app
            .add_media_assets(
                &pid_fs,
                &[
                    land_a.to_string_lossy().into_owned(),
                    land_b.to_string_lossy().into_owned(),
                ],
                "test",
            )
            .expect("add 2 landscape photos");
        let ids_2: Vec<String> = added_2.iter().map(|a| a.id.clone()).collect();
        app.apply_scene_composition_preset(
            &pid_fs,
            "builtin_scene_filmstrip_2up_vertical",
            &ids_2,
            0,
            Some(1_000),
            false,
            "test",
        )
        .expect("apply filmstrip_2up");

        let frame = app
            .render_timeline_frame(&pid_fs, 500, None)
            .expect("render filmstrip");
        let img = image::load_from_memory(&frame.bytes)
            .expect("decode filmstrip")
            .to_rgba8();

        let bar_h = (f64::from(ch) * 0.12).round() as u32;
        let mid_y = ch / 2;
        let upper_y0 = bar_h + 6;
        let upper_y1 = mid_y - 6;
        let lower_y0 = mid_y + 6;
        let lower_y1 = ch - bar_h - 6;

        let fill_ratio = |y0: u32, y1: u32| -> f64 {
            let mut filled = 0u64;
            let mut total = 0u64;
            for y in (y0..y1).step_by(4) {
                for x in (16..(cw - 16)).step_by(8) {
                    let px = img.get_pixel(x, y);
                    let max_ch = px[0].max(px[1]).max(px[2]);
                    if max_ch > 35 {
                        filled += 1;
                    }
                    total += 1;
                }
            }
            filled as f64 / total.max(1) as f64
        };
        let upper_fill = fill_ratio(upper_y0, upper_y1);
        let lower_fill = fill_ratio(lower_y0, lower_y1);
        eprintln!(
            "[Issue #392] filmstrip_2up {label}: upper_fill={upper_fill:.4}, lower_fill={lower_fill:.4}"
        );
        assert!(
            upper_fill >= 0.95 && lower_fill >= 0.95,
            "filmstrip_2up {label} windows must fill >= 95% without slit collapse: upper={upper_fill:.4}, lower={lower_fill:.4}"
        );
    }

    // Part C: Verify 35mm sprocket hole proportions on BOTH 1080x1920 portrait and 1920x1080 landscape
    let film_spec = vec![SceneOverlaySpec::FilmStripFrame {
        edge: FilmStripEdge::TopBottom,
        bar_ratio: 0.12,
        frame_color_hex: "#0d0d0f".to_string(),
        hole_color_hex: "#f2efe9".to_string(),
        hole_count: 10,
        border_px: 2,
    }];
    for (label, cw, ch) in [
        ("portrait_1080x1920", 1080u32, 1920u32),
        ("landscape_1920x1080", 1920u32, 1080u32),
    ] {
        let png = render_scene_overlays_png(cw, ch, &film_spec).expect("render filmstrip overlay");
        let ov_img = image::load_from_memory(&png)
            .expect("decode overlay")
            .to_rgba8();
        let bar_h = (f64::from(ch) * 0.12).round() as u32;
        // Inspect the first sprocket hole inside x in [0, cw / 10], y in [0, bar_h]
        let cell_w = cw / 10;
        let (mut min_x, mut max_x, mut min_y, mut max_y) = (cell_w, 0u32, bar_h, 0u32);
        for y in 0..bar_h {
            for x in 0..cell_w {
                let px = ov_img.get_pixel(x, y);
                if px[0] > 200 && px[1] > 200 && px[2] > 200 {
                    min_x = min_x.min(x);
                    max_x = max_x.max(x);
                    min_y = min_y.min(y);
                    max_y = max_y.max(y);
                }
            }
        }
        let hole_w = max_x.saturating_sub(min_x) + 1;
        let hole_h = max_y.saturating_sub(min_y) + 1;
        let aspect = f64::from(hole_w) / f64::from(hole_h.max(1));
        eprintln!(
            "[Issue #392] sprocket hole {label}: {hole_w}x{hole_h} px (w/h aspect={aspect:.3})"
        );
        assert!(
            (0.80..=1.60).contains(&aspect),
            "35mm sprocket hole on {label} must stay crisply proportioned [0.80, 1.60], got {hole_w}x{hole_h} (aspect={aspect:.3})"
        );
    }
}

#[test]
fn scenario_393_roundtrip_capture_preserves_overlays_and_renormalizes_partial_keyframes() {
    let dir = ScratchDir::new("issue393_roundtrip_capture");
    let presets_dir = dir.path("presets");
    let width = 320;
    let height = 180;

    let src_a1 = dir.path("a1_warm.png");
    let src_a2 = dir.path("a2_cool.png");
    let src_b1 = dir.path("b1_magenta.png");
    let src_b2 = dir.path("b2_lime.png");
    write_textured_photo_png(&src_a1, width, height, [220, 110, 40], [240, 150, 75]);
    write_textured_photo_png(&src_a2, width, height, [40, 120, 225], [85, 165, 245]);
    write_textured_photo_png(&src_b1, width, height, [215, 45, 195], [240, 95, 220]);
    write_textured_photo_png(&src_b2, width, height, [75, 210, 65], [125, 235, 110]);

    // Part A: Apply filmstrip_2up_vertical -> save & reopen .sht -> capture -> re-apply with 2 new photos!
    let proj_a_sht = dir.path_str("proj_a/filmstrip_a.sht");
    {
        let app = ShitateyaApp::with_preset_dir(&presets_dir);
        let pid_a = create_test_project(&app, "Film A", width, height, "#101216");
        app.save_project_to_path(&pid_a, &proj_a_sht)
            .expect("save proj_a");
        let (_, added_a) = app
            .add_media_assets(
                &pid_a,
                &[
                    src_a1.to_string_lossy().into_owned(),
                    src_a2.to_string_lossy().into_owned(),
                ],
                "test",
            )
            .expect("add a assets");
        let ids_a: Vec<String> = added_a.iter().map(|a| a.id.clone()).collect();
        app.apply_scene_composition_preset(
            &pid_a,
            "builtin_scene_filmstrip_2up_vertical",
            &ids_a,
            0,
            Some(4_000),
            false,
            "test",
        )
        .expect("apply filmstrip to proj_a");
        app.save_project_to_path(&pid_a, &proj_a_sht)
            .expect("resave proj_a with overlay metadata");
    }

    // Reopen proj_a in fresh app (verifies clip_scene_overlays survives .sht persistence!)
    let app = ShitateyaApp::with_preset_dir(&presets_dir);
    let reopened_a = app
        .open_project_from_path(&proj_a_sht, "test")
        .expect("reopen proj_a");
    let captured_film = app
        .capture_timeline_range_as_scene_preset(
            &reopened_a.document.id,
            0,
            4_000,
            "captured_filmstrip_roundtrip".to_string(),
            "往復キャプチャ映画フィルム".to_string(),
            "オーバーレイ保持確認".to_string(),
            vec!["roundtrip".to_string()],
        )
        .expect("capture filmstrip range");

    assert_eq!(
        captured_film.slots.len(),
        2,
        "Issue #393 regression: overlay PNG must NOT become slot_3! slots={:?}",
        captured_film
            .slots
            .iter()
            .map(|s| &s.label)
            .collect::<Vec<_>>()
    );
    assert_eq!(
        captured_film.overlays.len(),
        2,
        "FilmStripFrame + SplitDivider must be preserved in preset.overlays: {:?}",
        captured_film.overlays
    );
    assert!(matches!(
        captured_film.overlays[0],
        SceneOverlaySpec::FilmStripFrame {
            edge: FilmStripEdge::TopBottom,
            ..
        }
    ));
    assert!(matches!(
        captured_film.overlays[1],
        SceneOverlaySpec::SplitDivider {
            orientation: SplitDividerOrientation::Horizontal,
            ..
        }
    ));

    // Re-apply captured preset to Project B with 2 swapped photos (magenta + lime)
    let pid_b = create_test_project(&app, "Film B", width, height, "#101216");
    let (_, added_b) = app
        .add_media_assets(
            &pid_b,
            &[
                src_b1.to_string_lossy().into_owned(),
                src_b2.to_string_lossy().into_owned(),
            ],
            "test",
        )
        .expect("add b assets");
    let ids_b: Vec<String> = added_b.iter().map(|a| a.id.clone()).collect();
    let (_, outcome_b) = app
        .apply_scene_composition_preset(
            &pid_b,
            "captured_filmstrip_roundtrip",
            &ids_b,
            0,
            None,
            false,
            "test",
        )
        .expect("reapply captured filmstrip preset");
    assert!(
        outcome_b.overlay_asset_path.is_some(),
        "Re-applied captured preset must regenerate its procedural overlay PNG"
    );

    let frame_b = app
        .render_timeline_frame(&pid_b, 2_000, None)
        .expect("render proj_b");
    let img_b = image::load_from_memory(&frame_b.bytes)
        .expect("decode proj_b")
        .to_rgba8();

    // Top-left corner (5, 5) MUST be dark film bar, NOT overwritten by magenta photo #1!
    let tl = img_b.get_pixel(5, 5);
    assert!(
        tl[0] < 30 && tl[1] < 30 && tl[2] < 30,
        "Top-left corner must be dark 35mm film bar, not overwritten photo pixel: {tl:?}"
    );
    let upper_rgb = avg_rgb_in_box(&img_b, 100, 42, 220, 72);
    let lower_rgb = avg_rgb_in_box(&img_b, 100, 108, 220, 138);
    assert!(
        upper_rgb[0] > 160.0 && upper_rgb[2] > 140.0 && upper_rgb[1] < 100.0,
        "Upper window must show swapped magenta: {upper_rgb:?}"
    );
    assert!(
        lower_rgb[1] > 160.0 && lower_rgb[0] < 130.0,
        "Lower window must show swapped lime: {lower_rgb:?}"
    );

    // Part B: Partial-range capture of settled tail [1500, 3500] AND mid-animation [500, 2500]
    let pid_c = create_test_project(&app, "Partial Capture 3Row", width, height, "#101216");
    let (_, added_c) = app
        .add_media_assets(
            &pid_c,
            &[
                src_a1.to_string_lossy().into_owned(),
                src_a2.to_string_lossy().into_owned(),
                src_b1.to_string_lossy().into_owned(),
            ],
            "test",
        )
        .expect("add 3 assets");
    let ids_c: Vec<String> = added_c.iter().map(|a| a.id.clone()).collect();
    app.apply_scene_composition_preset(
        &pid_c,
        "builtin_scene_staggered_3row_gallery",
        &ids_c,
        0,
        Some(4_000),
        false,
        "test",
    )
    .expect("apply staggered_3row 4000ms");

    // 1) Settled tail [1500, 3500]: row_top (0..4000) finished its entrance at 1000ms!
    let settled_preset = app
        .capture_timeline_range_as_scene_preset(
            &pid_c,
            1_500,
            3_500,
            "captured_settled_tail".to_string(),
            "後半定着区間".to_string(),
            "登場完了後の後半区間のみ取り込み".to_string(),
            vec!["partial".to_string()],
        )
        .expect("capture settled tail");
    let slot1 = &settled_preset.slots[0];
    assert!(
        slot1.keyframes.is_empty(),
        "Issue #393 regression: settled tail [1500, 3500] must NOT retain finished entrance keyframes: {:?}",
        slot1.keyframes
    );
    assert!(
        slot1.pos_x.abs() < 1e-4 && (slot1.opacity - 1.0).abs() < 1e-4,
        "Settled slot1 must carry settled state pos_x=0.0, opacity=1.0, got pos_x={}, opacity={}",
        slot1.pos_x,
        slot1.opacity
    );

    // 2) Mid-animation [500, 2500]: row_top pan_x is mid-slide at t=500ms and settles at t=1000ms -> normalized_time = 0.25!
    let mid_preset = app
        .capture_timeline_range_as_scene_preset(
            &pid_c,
            500,
            2_500,
            "captured_mid_slide".to_string(),
            "登場途中区間".to_string(),
            "登場途中の境界補間確認".to_string(),
            vec!["partial".to_string()],
        )
        .expect("capture mid-slide");
    let mid_slot1 = &mid_preset.slots[0];
    let pan_kfs: Vec<_> = mid_slot1
        .keyframes
        .iter()
        .filter(|kf| kf.property == "pan_x")
        .collect();
    assert_eq!(
        pan_kfs.len(),
        2,
        "Mid-slide pan_x should have interpolated start (0.0) and settle (0.25): {pan_kfs:?}"
    );
    assert!(
        (pan_kfs[0].normalized_time - 0.0).abs() < 1e-6,
        "first re-normalized kf must start at 0.0: {:?}",
        pan_kfs[0]
    );
    assert!(
        pan_kfs[0].value > -0.50 && pan_kfs[0].value < -0.02,
        "boundary pan_x at 500ms must be interpolated (strictly between -0.55 and 0.0), got {}",
        pan_kfs[0].value
    );
    assert!(
        (pan_kfs[1].normalized_time - 0.25).abs() < 1e-4 && pan_kfs[1].value.abs() < 1e-6,
        "second re-normalized kf must land at (1000-500)/2000 = 0.25 with value 0.0: {:?}",
        pan_kfs[1]
    );
    for kf in &mid_slot1.keyframes {
        assert!(
            (0.0..=1.0).contains(&kf.normalized_time),
            "all re-normalized keyframe times must stay in [0.0, 1.0]: {kf:?}"
        );
    }
}

#[test]
fn scenario_394_short_duration_scales_offsets_and_deduplicates_keyframes_cleanly() {
    let dir = ScratchDir::new("issue394_short_duration");
    let width = 320;
    let height = 180;

    let mut paths = Vec::new();
    for (idx, rgb) in [[220, 60, 60], [60, 200, 90], [60, 110, 230], [235, 195, 50]]
        .iter()
        .enumerate()
    {
        let p = dir.path(&format!("c_{idx}.png"));
        write_textured_photo_png(&p, width, height, *rgb, *rgb);
        paths.push(p.to_string_lossy().into_owned());
    }

    let app = ShitateyaApp::with_preset_dir(dir.path("presets"));

    // Test 3 short durations: 500ms (exact Issue #394 repro), 100ms, and extreme 1ms!
    for &(insert_at_ms, req_dur_ms) in &[(0u32, 500u32), (200u32, 100u32), (0u32, 1u32)] {
        let pid = create_test_project(
            &app,
            &format!("Short Collage {req_dur_ms}ms"),
            width,
            height,
            "#101216",
        );
        let (_, added) = app
            .add_media_assets(&pid, &paths, "test")
            .expect("add 4 photos");
        let ids: Vec<String> = added.iter().map(|a| a.id.clone()).collect();

        let (seq, outcome) = app
            .apply_scene_composition_preset(
                &pid,
                "builtin_scene_collage_4up_overlap",
                &ids,
                insert_at_ms,
                Some(req_dur_ms),
                false,
                "test",
            )
            .expect("apply collage with short duration");

        assert_eq!(outcome.created_clip_ids.len(), 4);
        assert_eq!(outcome.duration_ms, req_dur_ms);

        let clips: Vec<&TimelineClip> = seq
            .tracks
            .iter()
            .filter(|t| t.kind == TrackKind::Video)
            .flat_map(|t| t.clips.iter())
            .collect();
        assert_eq!(clips.len(), 4);

        let window_end = insert_at_ms + req_dur_ms;
        for clip in &clips {
            assert!(
                clip.start_ms >= insert_at_ms && clip.start_ms < window_end,
                "Clip '{}' start_ms={} must stay strictly inside [{}, {}): dur={}",
                clip.id,
                clip.start_ms,
                insert_at_ms,
                window_end,
                clip.duration_ms
            );
            assert!(
                clip.end_ms() <= window_end,
                "Issue #394 regression: clip '{}' overflows [{}, {}]: start={}, dur={}, end={}",
                clip.id,
                insert_at_ms,
                window_end,
                clip.start_ms,
                clip.duration_ms,
                clip.end_ms()
            );
            if req_dur_ms >= 500 {
                assert!(
                    clip.duration_ms >= 300,
                    "500ms scaled clip '{}' must have sensible duration (not 1ms!), got {}ms",
                    clip.id,
                    clip.duration_ms
                );
            }

            // Verify ZERO duplicate (property, time_ms) keyframes and all time_ms <= clip.duration_ms
            let mut seen_prop_times: BTreeSet<(u8, u32)> = BTreeSet::new();
            for kf in &clip.keyframes {
                assert!(
                    kf.time_ms <= clip.duration_ms,
                    "Keyframe time_ms={} exceeds clip duration_ms={}",
                    kf.time_ms,
                    clip.duration_ms
                );
                let prop_tag = match kf.property {
                    KeyframeProperty::PanX => 0,
                    KeyframeProperty::PanY => 1,
                    KeyframeProperty::Zoom => 2,
                    KeyframeProperty::Rotation => 3,
                    KeyframeProperty::Opacity => 4,
                    KeyframeProperty::CropX => 5,
                    KeyframeProperty::CropY => 6,
                    KeyframeProperty::CropWidth => 7,
                    KeyframeProperty::CropHeight => 8,
                    KeyframeProperty::BlurRadius => 9,
                };
                assert!(
                    seen_prop_times.insert((prop_tag, kf.time_ms)),
                    "Issue #394 regression: duplicate keyframe timestamp ({:?}, {}ms) on clip '{}' (req_dur={}ms)",
                    kf.property,
                    kf.time_ms,
                    clip.id,
                    req_dur_ms
                );
            }
        }

        if req_dur_ms == 500 {
            let starts: Vec<u32> = clips.iter().map(|c| c.start_ms).collect();
            let durs: Vec<u32> = clips.iter().map(|c| c.duration_ms).collect();
            eprintln!(
                "[Issue #394] 500ms scaled collage_4up: starts={starts:?}, durations={durs:?}"
            );
            assert_eq!(starts, vec![0, 31, 63, 94]);
            assert_eq!(durs, vec![500, 469, 437, 406]);
        }

        // Verify frame renders cleanly at midpoint of short duration
        let mid_t = insert_at_ms + req_dur_ms / 2;
        app.render_timeline_frame(&pid, mid_t, None)
            .expect("render short duration frame");
    }
}
