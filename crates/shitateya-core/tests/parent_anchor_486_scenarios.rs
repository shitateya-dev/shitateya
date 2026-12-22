//! 利用者シナリオ: レイヤーの親子関係・支点（Anchor Point）により、動く商品に回転する針を取り付け、
//! 連動解除（姿勢維持）・Undo 復元・循環参照拒否・15 秒映像の保存再読込＆実 MP4 一致を検証する（Issue #486）。
//!
//! クローズ条件 3 項目をすべて実データ（PNG 確認再生・`.sht` 保存再読込・実 FFmpeg MP4 書き出しとフレーム抽出）で検証する:
//! 1. 親（商品クリップ）を移動・拡大・回転しても、子（針クリップ）の根元（支点 / Anchor Point）が
//!    親の指定取り付け位置から外れず（誤差 <= 3px）、針だけを指定支点中心で独立回転できる。
//! 2. 途中時刻での連動解除（Unparent）前後でそのフレームの Preview PNG 差分が 0（見た目飛びなし、PSNR >= 90 dB）、
//!    Undo で親子連動が完全復元される。自己循環・相互循環・3 段循環は日本語理由付きで拒否され状態無破壊。
//! 3. 15 秒の紹介映像（320×180・4fps）を `.sht` 保存→別インスタンス再読込しても、
//!    確認再生 PNG と実 FFmpeg 書き出し MP4 で各部品の位置・根元接続・回転姿勢が高 PSNR/SSIM で一致する。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::adapters::FfmpegVideoExporter;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipFitMode, ClipPlacementMode, ClipTransform, EasingKind,
    EncoderSpeed, ExportQuality, KeyframeProperty, KeyframeSpec, PreviewCachePlanner,
    PreviewCacheSegmentState, TimelineClip, VideoEncodingSettings, VideoExportSpec,
    PREVIEW_CACHE_SEGMENT_DURATION_MS,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

const CANVAS_W: u32 = 320;
const CANVAS_H: u32 = 180;
const FPS: u32 = 4;
const DURATION_MS: u32 = 15_000;

/// 親商品上の取り付け位置（商品ローカル空間の正規化座標）。
/// 160×90 商品画像で中心 (80, 45) から右 +40px → zoom=1 キャンバス (320×180) で +80px = +0.25。
const PRODUCT_ATTACH_LOCAL_X: f64 = 0.25;
const PRODUCT_ATTACH_LOCAL_Y: f64 = 0.0;

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_parent_anchor_486_{label}_{}_{}",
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

fn write_bg_png(path: &Path) {
    let img = RgbaImage::from_pixel(CANVAS_W, CANVAS_H, Rgba([22, 24, 30, 255]));
    img.save(path).expect("save bg png");
}

/// 親商品 PNG（160×90・鮮やかな青矩形 + 右側取り付け位置に緑ハブ）。
fn write_product_png(path: &Path) {
    let w = 160_u32;
    let h = 90_u32;
    let mut img = RgbaImage::from_pixel(w, h, Rgba([32, 118, 240, 255]));
    // 縁を薄い水色にして姿勢を見やすくする
    for y in 0..h {
        for x in 0..w {
            if x < 4 || x + 4 >= w || y < 4 || y + 4 >= h {
                img.put_pixel(x, y, Rgba([96, 178, 250, 255]));
            }
        }
    }
    // 取り付け位置 (120, 45) 周囲を明るい緑ハブにする
    for y in 39..51 {
        for x in 114..126 {
            img.put_pixel(x, y, Rgba([40, 232, 80, 255]));
        }
    }
    img.save(path).expect("save product png");
}

/// 子針 PNG（160×24・左端根元に黄色マーカー、本体赤、右端先端にマゼンタマーカー）。
/// `anchor = (-0.5, 0.0)` で左端（x=0 側、黄色マーカー端）が回転支点になる。
fn write_needle_png(path: &Path) {
    let w = 160_u32;
    let h = 24_u32;
    let mut img = RgbaImage::from_pixel(w, h, Rgba([238, 42, 46, 255]));
    for y in 0..h {
        for x in 0..22 {
            img.put_pixel(x, y, Rgba([248, 232, 36, 255]));
        }
        for x in 134..w {
            img.put_pixel(x, y, Rgba([242, 42, 232, 255]));
        }
    }
    img.save(path).expect("save needle png");
}

fn decode_png_rgba(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .expect("decode png bytes")
        .to_rgba8()
}

fn extract_mp4_frame_rgba(mp4_path: &Path, frame_index: u64) -> RgbaImage {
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
        "ffmpeg frame extraction failed for frame {frame_index}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    decode_png_rgba(&out.stdout)
}

fn compute_psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions(), "dimensions must match");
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

fn compute_ssim(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions(), "dimensions must match");
    let n = (a.width() as usize * a.height() as usize).max(1) as f64;
    let luma = |px: &Rgba<u8>| -> f64 {
        0.299 * f64::from(px[0]) + 0.587 * f64::from(px[1]) + 0.114 * f64::from(px[2])
    };
    let mut sum_a = 0.0_f64;
    let mut sum_b = 0.0_f64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        sum_a += luma(pa);
        sum_b += luma(pb);
    }
    let mu_a = sum_a / n;
    let mu_b = sum_b / n;

    let mut var_a = 0.0_f64;
    let mut var_b = 0.0_f64;
    let mut cov_ab = 0.0_f64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        let da = luma(pa) - mu_a;
        let db = luma(pb) - mu_b;
        var_a += da * da;
        var_b += db * db;
        cov_ab += da * db;
    }
    var_a /= n;
    var_b /= n;
    cov_ab /= n;

    let c1 = (0.01 * 255.0_f64).powi(2);
    let c2 = (0.03 * 255.0_f64).powi(2);
    ((2.0 * mu_a * mu_b + c1) * (2.0 * cov_ab + c2))
        / ((mu_a * mu_a + mu_b * mu_b + c1) * (var_a + var_b + c2))
}

/// 指定色条件を満たす画素群の重心 `(cx, cy)` と画素数を返す。
fn measure_color_centroid(img: &RgbaImage, pred: impl Fn(&Rgba<u8>) -> bool) -> (f64, f64, usize) {
    let mut sx = 0.0_f64;
    let mut sy = 0.0_f64;
    let mut count = 0_usize;
    for (x, y, px) in img.enumerate_pixels() {
        if pred(px) {
            sx += f64::from(x) + 0.5;
            sy += f64::from(y) + 0.5;
            count += 1;
        }
    }
    assert!(count >= 4, "expected target marker pixels, found {count}");
    (sx / count as f64, sy / count as f64, count)
}

/// 針の黄色根元帯（先端から最も遠い端）とマゼンタ先端重心から、
/// 針の根元エッジ座標 `(root_x, root_y)` と針の向き角（度）を実画素から計測する。
fn measure_needle_root_and_angle(img: &RgbaImage) -> ((f64, f64), f64) {
    let (yellow_x, yellow_y, _) = measure_color_centroid(img, |px| {
        px[0] >= 175 && px[1] >= 165 && px[2] <= 115 && (i16::from(px[0]) - i16::from(px[2])) >= 80
    });
    let (tip_x, tip_y, _) =
        measure_color_centroid(img, |px| px[0] >= 165 && px[1] <= 115 && px[2] >= 155);
    let dx = tip_x - yellow_x;
    let dy = tip_y - yellow_y;
    let dist = dx.hypot(dy).max(1e-6);
    let ux = dx / dist;
    let uy = dy / dist;
    let angle_deg = dy.atan2(dx).to_degrees();

    // 黄色マーカー（長さ 22px）の重心は左端から 11px 内側。
    // 黄色画素の中で先端方向 (ux, uy) への射影が最小の画素端＝根元実座標を計測する。
    let mut min_proj = f64::INFINITY;
    for (x, y, px) in img.enumerate_pixels() {
        if px[0] >= 175
            && px[1] >= 165
            && px[2] <= 115
            && (i16::from(px[0]) - i16::from(px[2])) >= 80
        {
            let rx = (f64::from(x) + 0.5) - yellow_x;
            let ry = (f64::from(y) + 0.5) - yellow_y;
            let proj = rx * ux + ry * uy;
            if proj < min_proj {
                min_proj = proj;
            }
        }
    }
    let root_x = yellow_x + ux * (min_proj - 0.5);
    let root_y = yellow_y + uy * (min_proj - 0.5);
    ((root_x, root_y), angle_deg)
}

fn angular_diff_deg(a: f64, b: f64) -> f64 {
    (((a - b + 180.0).rem_euclid(360.0)) - 180.0).abs()
}

fn make_clip(
    id: &str,
    name: &str,
    source_path: &Path,
    transform: ClipTransform,
    keyframes: Vec<KeyframeSpec>,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: source_path.to_string_lossy().to_string(),
        start_ms: 0,
        duration_ms: DURATION_MS,
        source_in_ms: 0,
        transform,
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes,
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: true,
        fit_mode: Some(ClipFitMode::Contain),
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn kf(id: &str, property: KeyframeProperty, time_ms: u32, value: f64) -> KeyframeSpec {
    KeyframeSpec {
        id: id.to_string(),
        property,
        time_ms,
        value,
        easing: EasingKind::Linear,
    }
}

fn build_product_and_needle_project(dir: &TempDir) -> (ShitateyaApp, String, PathBuf, PathBuf) {
    let bg_path = dir.path("bg.png");
    let product_path = dir.path("product.png");
    let needle_path = dir.path("needle.png");
    write_bg_png(&bg_path);
    write_product_png(&product_path);
    write_needle_png(&needle_path);

    let app = ShitateyaApp::default();
    let created = app
        .create_project(
            "商品と回転する針 15秒紹介映像".to_string(),
            CanvasSpec {
                width: CANVAS_W,
                height: CANVAS_H,
                fps: FPS,
                background_hex: "#16181E".to_string(),
            },
            "test",
        )
        .expect("create project");
    let project_id = created.document.id;
    app.add_timeline_track(
        &project_id,
        "v3".to_string(),
        "Video 3 (Needle)".to_string(),
        shitateya_core::features::timeline::domain::TrackKind::Video,
        "test",
    )
    .expect("add v3 track");

    // v1: 背景
    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("bg", "背景", &bg_path, ClipTransform::default(), Vec::new()),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add bg");

    // v2: 親クリップ（商品）— 15 秒間で移動 + 拡大 + 回転を同時アニメーション
    let product_kfs = vec![
        kf("p_x0", KeyframeProperty::PanX, 0, -0.18),
        kf("p_x1", KeyframeProperty::PanX, DURATION_MS, 0.14),
        kf("p_y0", KeyframeProperty::PanY, 0, -0.10),
        kf("p_y1", KeyframeProperty::PanY, DURATION_MS, 0.12),
        kf("p_z0", KeyframeProperty::Zoom, 0, 0.42),
        kf("p_z1", KeyframeProperty::Zoom, DURATION_MS, 0.62),
        kf("p_r0", KeyframeProperty::Rotation, 0, -20.0),
        kf("p_r1", KeyframeProperty::Rotation, DURATION_MS, 40.0),
    ];
    app.add_timeline_clip(
        &project_id,
        "v2",
        make_clip(
            "product",
            "商品",
            &product_path,
            ClipTransform {
                zoom: 0.42,
                pan_x: -0.18,
                pan_y: -0.10,
                rotation_deg: -20.0,
                ..ClipTransform::default()
            },
            product_kfs,
        ),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add product");

    // v3: 子クリップ（針）— 左端支点 (-0.5, 0.0)、親の指定取り付け位置 (0.25, 0.0)、独立回転 0° → 300°
    let needle_kfs = vec![
        kf("n_r0", KeyframeProperty::Rotation, 0, 0.0),
        kf("n_r1", KeyframeProperty::Rotation, DURATION_MS, 300.0),
    ];
    app.add_timeline_clip(
        &project_id,
        "v3",
        make_clip(
            "needle",
            "針",
            &needle_path,
            ClipTransform {
                zoom: 0.55,
                pan_x: PRODUCT_ATTACH_LOCAL_X,
                pan_y: PRODUCT_ATTACH_LOCAL_Y,
                rotation_deg: 0.0,
                ..ClipTransform::default()
            },
            needle_kfs,
        ),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add needle");

    // 針の支点を左端 (-0.5, 0.0) に設定し、親を「商品」へ接続（ローカル取付座標をそのまま使用）
    app.set_clip_anchor(&project_id, "needle", -0.5, 0.0, false, None, "gui")
        .expect("set needle anchor to left edge");
    app.set_clip_parent(
        &project_id,
        "needle",
        Some("product".to_string()),
        false,
        0,
        "gui",
    )
    .expect("parent needle to product");

    (app, project_id, product_path, needle_path)
}

#[test]
fn scenario_parent_child_anchor_unparent_undo_cycle_and_15s_mp4_parity() {
    let dir = TempDir::new("full_15s");
    let (app, project_id, _product_path, needle_path) = build_product_and_needle_project(&dir);

    // ------------------------------------------------------------------
    // 1. クローズ条件 1: 親（商品）を移動・拡大・回転しても子（針）の根元が
    //    親の指定取り付け位置から外れず、針だけが支点中心で独立回転する。
    // ------------------------------------------------------------------
    let sample_frames: &[(u64, u32)] = &[
        (0, 0),       // 0.0s 開始
        (16, 4_000),  // 4.0s 中盤（移動＋拡大＋回転中）
        (32, 8_000),  // 8.0s 中盤
        (48, 12_000), // 12.0s 終盤前
        (58, 14_500), // 14.5s 終盤
    ];

    let seq = app.get_timeline(&project_id).expect("get timeline");
    let mut pre_save_pngs: BTreeMap<u64, RgbaImage> = BTreeMap::new();
    let mut max_preview_root_err_px = 0.0_f64;
    let mut max_preview_angle_err_deg = 0.0_f64;

    for &(frame_idx, time_ms) in sample_frames {
        let rendered = app
            .render_timeline_frame(&project_id, time_ms, None)
            .expect("render preview png");
        let img = decode_png_rgba(&rendered.bytes);

        let parent_eval = seq
            .evaluate_clip_world_transform_at_ms("product", f64::from(time_ms), CANVAS_W, CANVAS_H)
            .expect("eval parent");
        let needle_eval = seq
            .evaluate_clip_world_transform_at_ms("needle", f64::from(time_ms), CANVAS_W, CANVAS_H)
            .expect("eval needle");

        // 理論上の親取り付け位置 (PRODUCT_ATTACH_LOCAL_X * W, PRODUCT_ATTACH_LOCAL_Y * H)
        let (attach_rel_x, attach_rel_y) = parent_eval.world_matrix.transform_point(
            PRODUCT_ATTACH_LOCAL_X * f64::from(CANVAS_W),
            PRODUCT_ATTACH_LOCAL_Y * f64::from(CANVAS_H),
        );
        let expected_attach_px = (
            f64::from(CANVAS_W) * 0.5 + attach_rel_x,
            f64::from(CANVAS_H) * 0.5 + attach_rel_y,
        );

        // ドメイン評価で子のワールド支点が親の取り付け位置と数学的に一致（誤差 < 1e-6 px）
        let math_anchor_err = (needle_eval.world_anchor_px.0 - expected_attach_px.0)
            .hypot(needle_eval.world_anchor_px.1 - expected_attach_px.1);
        assert!(
            math_anchor_err < 1e-6,
            "frame {frame_idx}: world anchor mismatch {math_anchor_err}px"
        );

        // 実描画 PNG から針の根元画素座標と先端方向角を実測検証
        let ((measured_root_x, measured_root_y), measured_angle_deg) =
            measure_needle_root_and_angle(&img);
        let root_err_px =
            (measured_root_x - expected_attach_px.0).hypot(measured_root_y - expected_attach_px.1);
        let angle_err_deg =
            angular_diff_deg(measured_angle_deg, needle_eval.continuous_rotation_deg);

        max_preview_root_err_px = max_preview_root_err_px.max(root_err_px);
        max_preview_angle_err_deg = max_preview_angle_err_deg.max(angle_err_deg);

        assert!(
            root_err_px <= 3.0,
            "Preview frame {frame_idx} ({time_ms}ms): needle root drifted {root_err_px:.2}px from parent attach ({expected_attach_px:?} vs ({measured_root_x:.2}, {measured_root_y:.2}))"
        );
        assert!(
            angle_err_deg <= 5.0,
            "Preview frame {frame_idx} ({time_ms}ms): needle angle error {angle_err_deg:.2}° (expected {:.2}°, measured {measured_angle_deg:.2}°)",
            needle_eval.continuous_rotation_deg
        );

        pre_save_pngs.insert(frame_idx, img);
    }

    // ------------------------------------------------------------------
    // 2. クローズ条件 2: 途中時刻での連動解除（Unparent）前後で PNG 差分 0（PSNR >= 90dB）、
    //    Undo で親子連動が完全復元される。自己/相互/3 段循環は日本語理由付きで拒否。
    // ------------------------------------------------------------------
    let unparent_time_ms = 6_000_u32;
    let before_unparent_at_6s = decode_png_rgba(
        &app.render_timeline_frame(&project_id, unparent_time_ms, None)
            .expect("render before unparent 6s")
            .bytes,
    );
    let before_unparent_at_12s = decode_png_rgba(
        &app.render_timeline_frame(&project_id, 12_000, None)
            .expect("render before unparent 12s")
            .bytes,
    );

    let seq_unparented = app
        .unparent_clip_preserving_pose(&project_id, "needle", unparent_time_ms, "gui")
        .expect("unparent needle preserving pose");
    assert_eq!(
        seq_unparented.clip_parent_id("needle"),
        None,
        "needle parent must be cleared after unparent"
    );

    let after_unparent_at_6s = decode_png_rgba(
        &app.render_timeline_frame(&project_id, unparent_time_ms, None)
            .expect("render after unparent 6s")
            .bytes,
    );
    let unparent_psnr_db = compute_psnr_db(&before_unparent_at_6s, &after_unparent_at_6s);
    assert!(
        unparent_psnr_db >= 90.0,
        "Unparent visual pose jumped at 6000ms: PSNR = {unparent_psnr_db:.2} dB (expected >= 90.0 dB)"
    );

    // 連動解除後は 12 秒地点で親の動きに追従しなくなっていることを確認
    let after_unparent_at_12s = decode_png_rgba(
        &app.render_timeline_frame(&project_id, 12_000, None)
            .expect("render after unparent 12s")
            .bytes,
    );
    let detached_12s_psnr = compute_psnr_db(&before_unparent_at_12s, &after_unparent_at_12s);
    assert!(
        detached_12s_psnr < 45.0,
        "Unparented needle should no longer follow parent at 12000ms (PSNR={detached_12s_psnr:.2}dB)"
    );

    // Undo で親子連動が完全復元されること
    app.undo(&project_id, "gui").expect("undo unparent");
    let seq_after_undo = app.get_timeline(&project_id).expect("timeline after undo");
    assert_eq!(
        seq_after_undo.clip_parent_id("needle"),
        Some("product"),
        "Undo must restore parent_clip_id = product"
    );
    let after_undo_at_6s = decode_png_rgba(
        &app.render_timeline_frame(&project_id, unparent_time_ms, None)
            .expect("render after undo 6s")
            .bytes,
    );
    let after_undo_at_12s = decode_png_rgba(
        &app.render_timeline_frame(&project_id, 12_000, None)
            .expect("render after undo 12s")
            .bytes,
    );
    assert!(
        compute_psnr_db(&before_unparent_at_6s, &after_undo_at_6s) >= 90.0,
        "Undo must identically restore 6s frame"
    );
    assert!(
        compute_psnr_db(&before_unparent_at_12s, &after_undo_at_12s) >= 90.0,
        "Undo must identically restore 12s parented frame"
    );

    // 循環参照拒否（自己参照 A->A、相互循環 A->B->A、3 段循環 A->B->C->A）
    let snapshot_before_cycles = app
        .get_timeline(&project_id)
        .expect("snapshot before cycles");

    // 自己循環: product -> product
    let self_err = app
        .set_clip_parent(
            &project_id,
            "product",
            Some("product".to_string()),
            true,
            0,
            "gui",
        )
        .expect_err("self-parent must be rejected");
    let self_msg = self_err.to_string();
    assert!(
        self_msg.contains("自己循環") || self_msg.contains("自身"),
        "Self-cycle error must explain in Japanese: {self_msg}"
    );
    assert_eq!(
        app.get_timeline(&project_id).expect("after self cycle"),
        snapshot_before_cycles,
        "Self-cycle rejection must not mutate state"
    );

    // 相互循環: product -> needle（needle -> product が既に存在）
    let mutual_err = app
        .set_clip_parent(
            &project_id,
            "product",
            Some("needle".to_string()),
            true,
            0,
            "gui",
        )
        .expect_err("mutual cycle must be rejected");
    let mutual_msg = mutual_err.to_string();
    assert!(
        mutual_msg.contains("循環"),
        "Mutual cycle error must explain in Japanese: {mutual_msg}"
    );
    assert_eq!(
        app.get_timeline(&project_id).expect("after mutual cycle"),
        snapshot_before_cycles,
        "Mutual cycle rejection must not mutate state"
    );

    // 3 段循環: sub_arrow -> needle -> product に対して product -> sub_arrow を試みる
    app.add_timeline_track(
        &project_id,
        "v4".to_string(),
        "Video 4 (Sub Arrow)".to_string(),
        shitateya_core::features::timeline::domain::TrackKind::Video,
        "test",
    )
    .expect("add v4");
    app.add_timeline_clip(
        &project_id,
        "v4",
        make_clip(
            "sub_arrow",
            "子矢印",
            &needle_path,
            ClipTransform::default(),
            Vec::new(),
        ),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add sub_arrow");
    app.set_clip_parent(
        &project_id,
        "sub_arrow",
        Some("needle".to_string()),
        false,
        0,
        "gui",
    )
    .expect("parent sub_arrow to needle");
    let snapshot_before_3hop = app.get_timeline(&project_id).expect("snapshot before 3hop");
    let three_hop_err = app
        .set_clip_parent(
            &project_id,
            "product",
            Some("sub_arrow".to_string()),
            true,
            0,
            "gui",
        )
        .expect_err("3-hop cycle must be rejected");
    let three_hop_msg = three_hop_err.to_string();
    assert!(
        three_hop_msg.contains("循環"),
        "3-hop cycle error must explain in Japanese: {three_hop_msg}"
    );
    assert_eq!(
        app.get_timeline(&project_id).expect("after 3-hop cycle"),
        snapshot_before_3hop,
        "3-hop cycle rejection must not mutate state"
    );
    // テスト用 sub_arrow を外して元の商品＋針プロジェクトへ戻す
    app.remove_timeline_clip(&project_id, "v4", "sub_arrow", "test")
        .expect("cleanup sub_arrow");

    // Smart Render Cache ハッシュ無効化: 親クリップを動かすと子区間キャッシュハッシュが自動変化
    let seq_cache_a = app.get_timeline(&project_id).expect("seq cache a");
    let plan_a = PreviewCachePlanner::build_plan(
        &seq_cache_a,
        CANVAS_W,
        CANVAS_H,
        Some("#16181E"),
        PREVIEW_CACHE_SEGMENT_DURATION_MS,
        &BTreeMap::new(),
        |_| PreviewCacheSegmentState::Pending,
    );
    let mut seq_cache_b = seq_cache_a.clone();
    if let Some(p) = seq_cache_b
        .tracks
        .iter_mut()
        .flat_map(|t| t.clips.iter_mut())
        .find(|c| c.id == "product")
    {
        p.transform.rotation_deg += 15.0;
    }
    let plan_b = PreviewCachePlanner::build_plan(
        &seq_cache_b,
        CANVAS_W,
        CANVAS_H,
        Some("#16181E"),
        PREVIEW_CACHE_SEGMENT_DURATION_MS,
        &BTreeMap::new(),
        |_| PreviewCacheSegmentState::Pending,
    );
    assert_ne!(
        plan_a.segments[0].hash, plan_b.segments[0].hash,
        "Moving/rotating parent clip must invalidate Smart Render Cache segment hash"
    );

    // ------------------------------------------------------------------
    // 3. クローズ条件 3: 15 秒映像を `.sht` 保存→別インスタンス再読込しても、
    //    確認再生 PNG と実 FFmpeg 書き出し MP4 で位置・根元接続・回転姿勢が一致する。
    // ------------------------------------------------------------------
    let sht_path = dir.path("product_needle_15s.sht");
    let sht_str = sht_path.to_str().expect("utf8 sht path");
    app.save_project_to_path(&project_id, sht_str)
        .expect("save .sht project");

    let reloaded_app = ShitateyaApp::default();
    let reloaded_snapshot = reloaded_app
        .open_project_from_path(sht_str, "scenario")
        .expect("open .sht in separate app instance");
    let reloaded_id = reloaded_snapshot.document.id;
    let reloaded_seq = reloaded_app
        .get_timeline(&reloaded_id)
        .expect("get reloaded timeline");
    assert_eq!(reloaded_seq.clip_parent_id("needle"), Some("product"));
    assert_eq!(reloaded_seq.clip_anchor("needle"), (-0.5, 0.0));

    // 再読込後の確認再生 PNG が保存前と完全一致
    for &(frame_idx, time_ms) in sample_frames {
        let reloaded_png = decode_png_rgba(
            &reloaded_app
                .render_timeline_frame(&reloaded_id, time_ms, None)
                .expect("render reloaded preview png")
                .bytes,
        );
        let save_reload_psnr = compute_psnr_db(&pre_save_pngs[&frame_idx], &reloaded_png);
        assert!(
            save_reload_psnr >= 90.0,
            "Reloaded PNG frame {frame_idx} diverged from pre-save PNG (PSNR={save_reload_psnr:.2}dB)"
        );
    }

    // 実 FFmpeg 書き出し MP4（15 秒・320×180・4fps）
    assert!(
        FfmpegVideoExporter::is_ffmpeg_available(),
        "ffmpeg must be available to verify real MP4 export parity"
    );
    let mp4_path = dir.path("product_needle_15s.mp4");
    let export_spec = VideoExportSpec {
        output_path: mp4_path.to_string_lossy().to_string(),
        width: CANVAS_W,
        height: CANVAS_H,
        fps: FPS,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let encoding = VideoEncodingSettings {
        quality: ExportQuality::Master,
        crf: Some(12),
        encoder_preset: Some(EncoderSpeed::Ultrafast),
        ..Default::default()
    };
    let outcome = reloaded_app
        .export_video_with_encoding(&reloaded_id, &export_spec, &encoding)
        .expect("export 15s MP4");
    assert!(outcome.executed_ffmpeg, "real ffmpeg export must run");
    assert!(
        outcome.file_size_bytes > 0,
        "exported MP4 must be non-empty"
    );

    let mut min_png_mp4_psnr = f64::INFINITY;
    let mut min_png_mp4_ssim = f64::INFINITY;
    let mut max_mp4_root_err_px = 0.0_f64;
    let mut max_mp4_angle_err_deg = 0.0_f64;

    for &(frame_idx, time_ms) in sample_frames {
        let preview_png = &pre_save_pngs[&frame_idx];
        let mp4_frame = extract_mp4_frame_rgba(&mp4_path, frame_idx);

        let psnr = compute_psnr_db(preview_png, &mp4_frame);
        let ssim = compute_ssim(preview_png, &mp4_frame);
        min_png_mp4_psnr = min_png_mp4_psnr.min(psnr);
        min_png_mp4_ssim = min_png_mp4_ssim.min(ssim);

        assert!(
            psnr >= 32.0 && ssim >= 0.99,
            "Frame {frame_idx} ({time_ms}ms) PNG vs MP4 parity too low: PSNR={psnr:.2}dB, SSIM={ssim:.4}"
        );

        let parent_eval = reloaded_seq
            .evaluate_clip_world_transform_at_ms("product", f64::from(time_ms), CANVAS_W, CANVAS_H)
            .expect("eval parent");
        let needle_eval = reloaded_seq
            .evaluate_clip_world_transform_at_ms("needle", f64::from(time_ms), CANVAS_W, CANVAS_H)
            .expect("eval needle");
        let (attach_rel_x, attach_rel_y) = parent_eval.world_matrix.transform_point(
            PRODUCT_ATTACH_LOCAL_X * f64::from(CANVAS_W),
            PRODUCT_ATTACH_LOCAL_Y * f64::from(CANVAS_H),
        );
        let expected_attach_px = (
            f64::from(CANVAS_W) * 0.5 + attach_rel_x,
            f64::from(CANVAS_H) * 0.5 + attach_rel_y,
        );

        let ((mp4_root_x, mp4_root_y), mp4_angle_deg) = measure_needle_root_and_angle(&mp4_frame);
        let mp4_root_err =
            (mp4_root_x - expected_attach_px.0).hypot(mp4_root_y - expected_attach_px.1);
        let mp4_angle_err = angular_diff_deg(mp4_angle_deg, needle_eval.continuous_rotation_deg);

        max_mp4_root_err_px = max_mp4_root_err_px.max(mp4_root_err);
        max_mp4_angle_err_deg = max_mp4_angle_err_deg.max(mp4_angle_err);

        assert!(
            mp4_root_err <= 3.0,
            "MP4 frame {frame_idx} ({time_ms}ms): needle root drifted {mp4_root_err:.2}px from parent attach"
        );
        assert!(
            mp4_angle_err <= 5.0,
            "MP4 frame {frame_idx} ({time_ms}ms): needle angle error {mp4_angle_err:.2}°"
        );
    }

    println!(
        "PARENT_ANCHOR_486_METRICS: preview_max_root_err_px={max_preview_root_err_px:.2}, preview_max_angle_err_deg={max_preview_angle_err_deg:.2}, mp4_max_root_err_px={max_mp4_root_err_px:.2}, mp4_max_angle_err_deg={max_mp4_angle_err_deg:.2}, unparent_psnr_db={unparent_psnr_db:.2}, png_vs_mp4_min_psnr_db={min_png_mp4_psnr:.2}, png_vs_mp4_min_ssim={min_png_mp4_ssim:.4}"
    );
}
