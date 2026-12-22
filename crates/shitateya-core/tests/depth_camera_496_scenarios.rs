//! 利用者シナリオテスト: Issue #496（R5・多層撮影と合成：前景・人物・背景の 2.5D カメラ・多層視差・ピント移動）
//!
//! docs/system/scenarios/depth-camera-496.md に定義された全クローズ条件を、
//! 透過 PNG 前景・透過 PNG 人物・高周波模様背景、.sht 保存→別インスタンス再読込、
//! 実確認再生 PNG、実 FFmpeg 書き出し MP4 抽出フレームの三者一致で外部観測検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipDepthPlaneSpec, ClipFitMode, ClipPlacementMode,
    ClipTransform, DepthCameraKeyframe, DepthCameraSpec, DepthFocusKeyframe, DepthFocusMode,
    EasingKind, EncoderSpeed, ExportQuality, SubtitleCue, SubtitleStyle, TimelineClip, TrackKind,
    VideoEncodingSettings, VideoExportSpec,
};

static TEST_DIR_COUNTER: AtomicU64 = AtomicU64::new(1);

fn temp_test_dir(tag: &str) -> PathBuf {
    let seq = TEST_DIR_COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "shitateya_depth_camera_496_{tag}_{}_{}",
        std::process::id(),
        seq
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

/// 背景（不透明・建物格子模様 + 右上の独立したオレンジ屋根マーカー）。
fn generate_background_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([28, 42, 68, 255]));
    for y in 0..height {
        for x in 0..width {
            // 全面に建築窓格子模様を配置（ぼかし強度の段階的変化を明確に観測できる 12px 周期）
            let stripe_x = (x / 12) % 2 == 0;
            let stripe_y = (y / 12) % 2 == 0;
            let col = if stripe_x ^ stripe_y {
                Rgba([196, 206, 218, 255])
            } else {
                Rgba([48, 58, 76, 255])
            };
            img.put_pixel(x, y, col);
        }
    }
    // 右上に独立した純オレンジ矩形マーカー（12px 格子境界へ揃えて対称配置・視差重心測定用）
    for y in 24..60 {
        for x in 240..276 {
            img.put_pixel(x, y, Rgba([245, 130, 20, 255]));
        }
    }
    img.save(path).expect("save background png");
}

/// 人物（透過 PNG・中央シルエットに高周波シアン/白の縦縞模様＋重心測定用の純緑バッジ）。
fn generate_subject_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    // 中央人物領域 (x: 112..208, y: 38..146)
    for y in 38..146 {
        for x in 112..208 {
            let stripe = (x / 10) % 2 == 0;
            let col = if stripe {
                Rgba([224, 232, 238, 255])
            } else {
                Rgba([54, 118, 146, 255])
            };
            img.put_pixel(x, y, col);
        }
    }
    // 人物の右肩側（前景と非重なり領域・10px 縞に対して左右対称位置）に鮮明な緑マーカーを配置（重心測定用）
    for y in 46..74 {
        for x in 170..200 {
            img.put_pixel(x, y, Rgba([58, 188, 92, 255]));
        }
    }
    img.save(path).expect("save subject png");
}

/// 前景の花（透過 PNG・人物の左端と重なる鮮やかな真紅の塊＋左端の花弁模様）。
fn generate_foreground_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    // x: 86..138, y: 78..134（x=112..138 が人物の左半分と重なる）
    for y in 78..134 {
        for x in 86..138 {
            let stripe = (x / 8) % 2 == 0;
            let col = if stripe {
                Rgba([208, 62, 74, 255])
            } else {
                Rgba([162, 42, 54, 255])
            };
            img.put_pixel(x, y, col);
        }
    }
    img.save(path).expect("save foreground png");
}

/// 平面オーバーレイ用の右上固定ロゴ（透過 PNG・純青四角）。
fn generate_flat_overlay_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    for y in 8..22 {
        for x in 10..42 {
            img.put_pixel(x, y, Rgba([40, 90, 250, 255]));
        }
    }
    img.save(path).expect("save flat overlay png");
}

fn decode_png(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory(bytes)
        .expect("decode rendered png")
        .to_rgba8()
}

fn extract_mp4_frame_at_index(mp4_path: &Path, frame_index: u64, out_png: &Path) -> RgbaImage {
    let status = Command::new("ffmpeg")
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            mp4_path.to_str().unwrap(),
            "-vf",
            &format!("select='eq(n,{frame_index})'"),
            "-fps_mode",
            "passthrough",
            "-frames:v",
            "1",
            out_png.to_str().unwrap(),
        ])
        .status()
        .expect("run ffmpeg frame extraction");
    assert!(
        status.success(),
        "ffmpeg extract frame {frame_index} failed"
    );
    image::open(out_png)
        .expect("open extracted frame")
        .to_rgba8()
}

/// 条件を満たす画素の重心 `(cx, cy)` と画素数を返す。
fn color_centroid(img: &RgbaImage, pred: impl Fn([u8; 4]) -> bool) -> (f64, f64, usize) {
    let mut sx = 0.0;
    let mut sy = 0.0;
    let mut count = 0usize;
    for (x, y, px) in img.enumerate_pixels() {
        if pred(px.0) {
            sx += f64::from(x) + 0.5;
            sy += f64::from(y) + 0.5;
            count += 1;
        }
    }
    assert!(count > 0, "expected matching pixels for centroid");
    (sx / count as f64, sy / count as f64, count)
}

fn is_foreground_red(px: [u8; 4]) -> bool {
    let max_gb = px[1].max(px[2]);
    px[0] > max_gb.saturating_add(75) && px[1] < 100
}

fn is_subject_green(px: [u8; 4]) -> bool {
    px[1] > 155 && px[0] < 105 && px[2] < 125
}

fn is_background_orange(px: [u8; 4]) -> bool {
    px[0] > 195 && px[1] > 90 && px[1] < 175 && px[2] < 75
}

fn is_flat_blue(px: [u8; 4]) -> bool {
    px[2] > 190 && px[0] < 90 && px[1] < 130
}

/// 矩形領域内の平均輝度勾配（エッジ鮮明度指標）。
fn region_edge_sharpness(img: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> f64 {
    let luma = |x: u32, y: u32| -> f64 {
        let p = img.get_pixel(x, y).0;
        0.2126 * f64::from(p[0]) + 0.7152 * f64::from(p[1]) + 0.0722 * f64::from(p[2])
    };
    let mut sum = 0.0;
    let mut n = 0usize;
    for y in y0..y1.saturating_sub(1) {
        for x in x0..x1.saturating_sub(1) {
            let c = luma(x, y);
            let gx = (luma(x + 1, y) - c).abs();
            let gy = (luma(x, y + 1) - c).abs();
            sum += gx + gy;
            n += 1;
        }
    }
    if n == 0 {
        0.0
    } else {
        sum / n as f64
    }
}

/// 2 枚の画像間の RGB PSNR (dB) と輝度 SSIM を計算する。
fn compute_psnr_and_ssim(a: &RgbaImage, b: &RgbaImage) -> (f64, f64) {
    assert_eq!(a.dimensions(), b.dimensions());
    let (w, h) = a.dimensions();
    let total_px = (w as usize) * (h as usize);
    let mut mse_sum = 0.0;
    let mut mean_a = 0.0;
    let mut mean_b = 0.0;
    let mut la = Vec::with_capacity(total_px);
    let mut lb = Vec::with_capacity(total_px);

    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            let d = f64::from(pa[c]) - f64::from(pb[c]);
            mse_sum += d * d;
        }
        let ya = 0.2126 * f64::from(pa[0]) + 0.7152 * f64::from(pa[1]) + 0.0722 * f64::from(pa[2]);
        let yb = 0.2126 * f64::from(pb[0]) + 0.7152 * f64::from(pb[1]) + 0.0722 * f64::from(pb[2]);
        mean_a += ya;
        mean_b += yb;
        la.push(ya);
        lb.push(yb);
    }

    let mse = mse_sum / (total_px as f64 * 3.0);
    let psnr = if mse <= 1e-12 {
        99.0
    } else {
        10.0 * ((255.0_f64 * 255.0) / mse).log10()
    };

    mean_a /= total_px as f64;
    mean_b /= total_px as f64;
    let mut var_a = 0.0;
    let mut var_b = 0.0;
    let mut cov = 0.0;
    for (&ya, &yb) in la.iter().zip(lb.iter()) {
        let da = ya - mean_a;
        let db = yb - mean_b;
        var_a += da * da;
        var_b += db * db;
        cov += da * db;
    }
    var_a /= total_px as f64;
    var_b /= total_px as f64;
    cov /= total_px as f64;
    let c1 = (0.01_f64 * 255.0).powi(2);
    let c2 = (0.03_f64 * 255.0).powi(2);
    let ssim = ((2.0 * mean_a * mean_b + c1) * (2.0 * cov + c2))
        / ((mean_a * mean_a + mean_b * mean_b + c1) * (var_a + var_b + c2));

    (psnr, ssim)
}

fn make_image_clip(id: &str, name: &str, path: &Path, duration_ms: u32) -> TimelineClip {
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
        muted: false,
        fit_mode: Some(ClipFitMode::Contain),
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

#[test]
fn depth_camera_496_parallax_rack_focus_reopen_and_mp4_parity() {
    let dir = temp_test_dir("main");
    let width = 320;
    let height = 180;
    let fps = 8;
    let duration_ms = 3_250; // 26 frames at 8fps (125ms/frame)

    let bg_path = dir.join("bg_building.png");
    let subj_path = dir.join("subject_person.png");
    let fg_path = dir.join("fg_flower.png");
    let flat_path = dir.join("flat_logo.png");
    generate_background_png(&bg_path, width, height);
    generate_subject_png(&subj_path, width, height);
    generate_foreground_png(&fg_path, width, height);
    generate_flat_overlay_png(&flat_path, width, height);

    let app = ShitateyaApp::with_in_memory_presets();
    let project = app
        .create_project(
            "多層撮影496テスト".to_string(),
            CanvasSpec {
                width,
                height,
                fps,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = project.document.id.clone();

    app.add_timeline_track(
        &pid,
        "v3".to_string(),
        "Video 3 (Foreground)".to_string(),
        TrackKind::Video,
        "gui",
    )
    .expect("add v3");
    app.add_timeline_track(
        &pid,
        "v4".to_string(),
        "Video 4 (Flat Overlay)".to_string(),
        TrackKind::Video,
        "gui",
    )
    .expect("add v4");

    app.add_timeline_clip(
        &pid,
        "v1",
        make_image_clip("clip_bg", "背景建物", &bg_path, duration_ms),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add bg");
    app.add_timeline_clip(
        &pid,
        "v2",
        make_image_clip("clip_subject", "人物", &subj_path, duration_ms),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add subject");
    app.add_timeline_clip(
        &pid,
        "v3",
        make_image_clip("clip_fg", "前景の花", &fg_path, duration_ms),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add fg");
    app.add_timeline_clip(
        &pid,
        "v4",
        make_image_clip("clip_flat", "平面ロゴ", &flat_path, duration_ms),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add flat overlay");
    app.upsert_subtitle_cue(
        &pid,
        "sub_1",
        SubtitleCue {
            id: "sub_cue_1".to_string(),
            start_ms: 0,
            end_ms: duration_ms,
            text: "多層カメラ確認".to_string(),
            style: SubtitleStyle::default(),
            karaoke: None,
        },
        "gui",
    )
    .expect("add subtitle");

    // 3 層へ異なる奥行き距離を割り当て（v4 平面ロゴには割り当てず平面合成維持を確認）
    app.set_clip_depth_plane(
        &pid,
        "clip_bg",
        Some(ClipDepthPlaneSpec::background(-3.0)),
        "gui",
    )
    .expect("set bg depth");
    app.set_clip_depth_plane(
        &pid,
        "clip_subject",
        Some(ClipDepthPlaneSpec::subject()),
        "gui",
    )
    .expect("set subject depth");
    app.set_clip_depth_plane(
        &pid,
        "clip_fg",
        Some(ClipDepthPlaneSpec::foreground(1.6)),
        "gui",
    )
    .expect("set fg depth");

    // 共有カメラ＆ピント移動設定:
    // - 0ms -> 1000ms: カメラ横移動 X: -0.65 -> +0.65（ピントは人物）
    // - 1000ms -> 2000ms: X=0 へ戻りつつ人物へ寄り Z: 5.0 -> 3.6（人物にピント追従維持）
    // - 2000ms -> 3000ms: カメラ固定 [0, 0, 3.6] のまま、人物から背景へラックフォーカス
    let depth_camera = DepthCameraSpec {
        enabled: true,
        camera_position: [0.0, 0.0, 5.0],
        camera_target: [0.0, 0.0, 0.0],
        camera_fov_y_deg: 45.0,
        camera_roll_deg: 0.0,
        dof_enabled: true,
        dof_focus_distance: 5.0,
        dof_focus_range: 0.65,
        dof_blur_radius: 10.0,
        dof_focus_mode: DepthFocusMode::FollowClip,
        dof_focus_target_clip_id: Some("clip_subject".to_string()),
        camera_keyframes: vec![
            DepthCameraKeyframe {
                time_ms: 0,
                position: [-0.65, 0.0, 5.0],
                target: [-0.65, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
            DepthCameraKeyframe {
                time_ms: 1_000,
                position: [0.65, 0.0, 5.0],
                target: [0.65, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
            DepthCameraKeyframe {
                time_ms: 1_250,
                position: [0.0, 0.0, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
            DepthCameraKeyframe {
                time_ms: 2_000,
                position: [0.0, 0.0, 3.6],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
            DepthCameraKeyframe {
                time_ms: 3_000,
                position: [0.0, 0.0, 3.6],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
        ],
        focus_keyframes: vec![
            DepthFocusKeyframe {
                time_ms: 0,
                focus_distance: 5.0,
                focus_range: 0.65,
                blur_radius: 0.0, // 横移動区間はくっきり視差・遮蔽確認
                focus_target_clip_id: Some("clip_subject".to_string()),
                easing: EasingKind::Linear,
            },
            DepthFocusKeyframe {
                time_ms: 1_000,
                focus_distance: 5.0,
                focus_range: 0.65,
                blur_radius: 0.0,
                focus_target_clip_id: Some("clip_subject".to_string()),
                easing: EasingKind::Linear,
            },
            DepthFocusKeyframe {
                time_ms: 1_250,
                focus_distance: 5.0,
                focus_range: 0.65,
                blur_radius: 10.0,
                focus_target_clip_id: Some("clip_subject".to_string()),
                easing: EasingKind::Linear,
            },
            DepthFocusKeyframe {
                time_ms: 2_000,
                focus_distance: 3.6,
                focus_range: 0.65,
                blur_radius: 10.0,
                focus_target_clip_id: Some("clip_subject".to_string()),
                easing: EasingKind::Linear,
            },
            DepthFocusKeyframe {
                time_ms: 3_000,
                focus_distance: 6.6,
                focus_range: 0.65,
                blur_radius: 10.0,
                focus_target_clip_id: Some("clip_bg".to_string()),
                easing: EasingKind::Linear,
            },
        ],
        eval_time_offset_ms: 0,
    };

    app.set_depth_camera(&pid, Some(depth_camera.clone()), "gui")
        .expect("set depth camera");

    // ------------------------------------------------------------------
    // 1. 不正値防御の検証
    // ------------------------------------------------------------------
    let mut bad_cam = depth_camera.clone();
    bad_cam.camera_fov_y_deg = 200.0;
    assert!(app.set_depth_camera(&pid, Some(bad_cam), "gui").is_err());
    let mut bad_coincident = depth_camera.clone();
    bad_coincident.camera_target = bad_coincident.camera_position;
    assert!(app
        .set_depth_camera(&pid, Some(bad_coincident), "gui")
        .is_err());
    let bad_plane = ClipDepthPlaneSpec {
        depth_z: f64::NAN,
        ..Default::default()
    };
    assert!(app
        .set_clip_depth_plane(&pid, "clip_fg", Some(bad_plane), "gui")
        .is_err());

    // ------------------------------------------------------------------
    // 2. 横移動視差（符号＆大小関係）＋ 自然な遮蔽
    // ------------------------------------------------------------------
    let render_at = |target_app: &ShitateyaApp, time_ms: u32| -> RgbaImage {
        let rendered = target_app
            .render_timeline_frame(&pid, time_ms, Some(width))
            .expect("render timeline frame");
        decode_png(&rendered.bytes)
    };

    let png_t0 = render_at(&app, 0);
    let png_t500 = render_at(&app, 500);
    let png_t1000 = render_at(&app, 1_000);
    let png_t1500 = render_at(&app, 1_500);
    let png_t2000 = render_at(&app, 2_000);
    let png_t2500 = render_at(&app, 2_500);
    let png_t3000 = render_at(&app, 3_000);

    let (fg_x0, _, _) = color_centroid(&png_t0, is_foreground_red);
    let (fg_x1, _, _) = color_centroid(&png_t1000, is_foreground_red);
    let (subj_x0, _, _) = color_centroid(&png_t0, is_subject_green);
    let (subj_x1, _, _) = color_centroid(&png_t1000, is_subject_green);
    let (bg_x0, _, _) = color_centroid(&png_t0, is_background_orange);
    let (bg_x1, _, _) = color_centroid(&png_t1000, is_background_orange);

    let dx_fg = fg_x1 - fg_x0;
    let dx_subj = subj_x1 - subj_x0;
    let dx_bg = bg_x1 - bg_x0;
    // カメラが +X 方向へ動くので、全層が -X 方向へ動き、手前ほど大きく動く
    assert!(
        dx_fg < 0.0 && dx_subj < 0.0 && dx_bg < 0.0,
        "expected negative shift when camera moves +X: fg={dx_fg}, subj={dx_subj}, bg={dx_bg}"
    );
    assert!(
        dx_fg.abs() > dx_subj.abs() + 8.0 && dx_subj.abs() > dx_bg.abs() + 4.0 && dx_bg.abs() > 4.0,
        "expected |dx_fg| > |dx_subj| > |dx_bg| > 0, got fg={dx_fg:.2}, subj={dx_subj:.2}, bg={dx_bg:.2}"
    );

    // 平面ロゴ (v4) はカメラ横移動でも画面座標が一切動かない
    let (flat_x0, flat_y0, _) = color_centroid(&png_t0, is_flat_blue);
    let (flat_x1, flat_y1, _) = color_centroid(&png_t1000, is_flat_blue);
    assert!((flat_x1 - flat_x0).abs() < 0.01 && (flat_y1 - flat_y0).abs() < 0.01);

    // t=500ms（カメラ中央 X=0）で前景と人物の重なり画素 (x=124, y=106) を確認: 前景の真紅が人物を手前で隠す
    let overlap_px_front = png_t500.get_pixel(124, 106).0;
    assert!(
        is_foreground_red(overlap_px_front),
        "expected foreground red to occlude subject at (124,106), got {overlap_px_front:?}"
    );

    // ------------------------------------------------------------------
    // 3. 人物合焦でのカメラ寄り → 途中から遠景へピント移動（位置関係保持）
    // ------------------------------------------------------------------
    // 寄り区間: 1250ms (Z=5.0) -> 2000ms (Z=3.6) で人物が拡大していることを確認
    let (_, _, subj_area_far) = color_centroid(&png_t500, is_subject_green);
    let (_, _, subj_area_near) = color_centroid(&png_t2000, is_subject_green);
    assert!(
        subj_area_near > subj_area_far + 150,
        "expected subject to grow larger during dolly-in: near={subj_area_near}, far={subj_area_far}"
    );

    // 鮮明度測定領域:
    // - 人物の非遮蔽・高周波領域 (x=145..200, y=80..135)
    // - 背景の非遮蔽・高周波領域 (x=240..305, y=75..145)
    let subj_sharp_2000 = region_edge_sharpness(&png_t2000, 145, 80, 200, 135);
    let subj_sharp_2500 = region_edge_sharpness(&png_t2500, 145, 80, 200, 135);
    let subj_sharp_3000 = region_edge_sharpness(&png_t3000, 145, 80, 200, 135);

    let bg_sharp_2000 = region_edge_sharpness(&png_t2000, 240, 75, 305, 145);
    let bg_sharp_2500 = region_edge_sharpness(&png_t2500, 240, 75, 305, 145);
    let bg_sharp_3000 = region_edge_sharpness(&png_t3000, 240, 75, 305, 145);

    assert!(
        subj_sharp_2000 > subj_sharp_3000 * 1.45,
        "expected subject sharper at 2000ms than 3000ms: s2000={subj_sharp_2000:.2}, s3000={subj_sharp_3000:.2}"
    );
    assert!(
        bg_sharp_3000 > bg_sharp_2000 * 1.45,
        "expected background sharper at 3000ms than 2000ms: bg2000={bg_sharp_2000:.2}, bg3000={bg_sharp_3000:.2}"
    );
    // 途中コマ (2500ms) で人物鮮明度が低下し始め、背景鮮明度が回復途中の中間状態になる
    assert!(
        subj_sharp_2500 < subj_sharp_2000 && subj_sharp_2500 > subj_sharp_3000 * 0.85,
        "expected intermediate subject sharpness at 2500ms: s2000={subj_sharp_2000:.2}, s2500={subj_sharp_2500:.2}, s3000={subj_sharp_3000:.2}"
    );
    assert!(
        bg_sharp_2500 > bg_sharp_2000 * 0.9 && bg_sharp_2500 < bg_sharp_3000,
        "expected intermediate background sharpness at 2500ms: bg2000={bg_sharp_2000:.2}, bg2500={bg_sharp_2500:.2}, bg3000={bg_sharp_3000:.2}"
    );

    // 位置関係保持: 2000ms -> 2500ms -> 3000ms のピント移動で前景・人物・背景の画面重心が崩れない (<= 0.5px)
    let (fg_cx_2000, fg_cy_2000, _) = color_centroid(&png_t2000, is_foreground_red);
    let (fg_cx_3000, fg_cy_3000, _) = color_centroid(&png_t3000, is_foreground_red);
    let (s_cx_2000, s_cy_2000, _) = color_centroid(&png_t2000, is_subject_green);
    let (s_cx_2500, s_cy_2500, _) = color_centroid(&png_t2500, is_subject_green);
    let (s_cx_3000, s_cy_3000, _) = color_centroid(&png_t3000, is_subject_green);
    let (b_cx_2000, b_cy_2000, _) = color_centroid(&png_t2000, is_background_orange);
    let (b_cx_3000, b_cy_3000, _) = color_centroid(&png_t3000, is_background_orange);

    assert!(
        (fg_cx_3000 - fg_cx_2000).abs() <= 0.5 && (fg_cy_3000 - fg_cy_2000).abs() <= 0.5,
        "fg centroid drifted during rack focus: 2000=({fg_cx_2000:.2},{fg_cy_2000:.2}) 3000=({fg_cx_3000:.2},{fg_cy_3000:.2})"
    );
    assert!(
        (s_cx_2500 - s_cx_2000).abs() <= 0.5 && (s_cy_2500 - s_cy_2000).abs() <= 0.5,
        "subject centroid drifted at 2500ms: 2000=({s_cx_2000:.2},{s_cy_2000:.2}) 2500=({s_cx_2500:.2},{s_cy_2500:.2})"
    );
    assert!(
        (s_cx_3000 - s_cx_2000).abs() <= 0.5 && (s_cy_3000 - s_cy_2000).abs() <= 0.5,
        "subject centroid drifted at 3000ms: 2000=({s_cx_2000:.2},{s_cy_2000:.2}) 3000=({s_cx_3000:.2},{s_cy_3000:.2})"
    );
    assert!(
        (b_cx_3000 - b_cx_2000).abs() <= 0.5 && (b_cy_3000 - b_cy_2000).abs() <= 0.5,
        "bg centroid drifted during rack focus: 2000=({b_cx_2000:.2},{b_cy_2000:.2}) 3000=({b_cx_3000:.2},{b_cy_3000:.2})"
    );

    // ------------------------------------------------------------------
    // 4. .sht 保存 → 別インスタンス再読込 → 実 FFmpeg 書き出し MP4 三者一致
    // ------------------------------------------------------------------
    let sht_path = dir.join("depth_camera_496.sht");
    app.save_project_to_path(&pid, sht_path.to_str().unwrap())
        .expect("save .sht");

    let app2 = ShitateyaApp::with_in_memory_presets();
    let reopened = app2
        .open_project_from_path(sht_path.to_str().unwrap(), "gui")
        .expect("reopen .sht");
    assert_eq!(reopened.document.id, pid);

    let mp4_path = dir.join("depth_camera_496.mp4");
    let high_fidelity = VideoEncodingSettings {
        quality: ExportQuality::Master,
        crf: Some(12),
        encoder_preset: Some(EncoderSpeed::Ultrafast),
        ..Default::default()
    };
    let export_outcome = app2
        .export_video_with_encoding(
            &pid,
            &VideoExportSpec {
                output_path: mp4_path.to_string_lossy().to_string(),
                width,
                height,
                fps,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: true,
            },
            &high_fidelity,
        )
        .expect("export real mp4");
    assert!(export_outcome.executed_ffmpeg && mp4_path.is_file());

    // 5 つの途中コマ（500ms=f4, 1500ms=f12, 2000ms=f16, 2500ms=f20, 3000ms=f24）＋開始0ms(f0)・1000ms(f8) で三者一致検証
    let checkpoints: &[(u32, u64, &RgbaImage)] = &[
        (0, 0, &png_t0),
        (500, 4, &png_t500),
        (1_000, 8, &png_t1000),
        (1_500, 12, &png_t1500),
        (2_000, 16, &png_t2000),
        (2_500, 20, &png_t2500),
        (3_000, 24, &png_t3000),
    ];

    let mut mp4_frames = std::collections::HashMap::new();
    for &(time_ms, frame_idx, before_save_png) in checkpoints {
        let reopened_png = render_at(&app2, time_ms);
        assert_eq!(
            before_save_png.as_raw(),
            reopened_png.as_raw(),
            "reopened PNG must match pre-save PNG bit-for-bit at {time_ms}ms"
        );

        let extracted_path = dir.join(format!("mp4_f{frame_idx}.png"));
        let mp4_img = extract_mp4_frame_at_index(&mp4_path, frame_idx, &extracted_path);
        let (psnr, ssim) = compute_psnr_and_ssim(&reopened_png, &mp4_img);
        assert!(
            psnr >= 36.0 && ssim >= 0.98,
            "PNG vs MP4 parity failed at {time_ms}ms (frame {frame_idx}): PSNR={psnr:.2}dB, SSIM={ssim:.4}"
        );
        mp4_frames.insert(time_ms, mp4_img);
    }

    // 実 MP4 抽出フレーム単体でも視差方向・大小・ピント移動・位置保持が成立することを直接検証
    let mp4_0 = &mp4_frames[&0];
    let mp4_1000 = &mp4_frames[&1_000];
    let mp4_2000 = &mp4_frames[&2_000];
    let mp4_3000 = &mp4_frames[&3_000];
    let mp4_dx_fg =
        color_centroid(mp4_1000, is_foreground_red).0 - color_centroid(mp4_0, is_foreground_red).0;
    let mp4_dx_subj =
        color_centroid(mp4_1000, is_subject_green).0 - color_centroid(mp4_0, is_subject_green).0;
    let mp4_dx_bg = color_centroid(mp4_1000, is_background_orange).0
        - color_centroid(mp4_0, is_background_orange).0;
    assert!(mp4_dx_fg < 0.0 && mp4_dx_subj < 0.0 && mp4_dx_bg < 0.0);
    assert!(mp4_dx_fg.abs() > mp4_dx_subj.abs() + 8.0 && mp4_dx_subj.abs() > mp4_dx_bg.abs() + 4.0);
    assert!(
        region_edge_sharpness(mp4_2000, 145, 80, 200, 135)
            > region_edge_sharpness(mp4_3000, 145, 80, 200, 135) * 1.4
    );
    assert!(
        region_edge_sharpness(mp4_3000, 240, 75, 305, 145)
            > region_edge_sharpness(mp4_2000, 240, 75, 305, 145) * 1.4
    );
    assert!(
        (color_centroid(mp4_3000, is_subject_green).0
            - color_centroid(mp4_2000, is_subject_green).0)
            .abs()
            <= 0.5
    );

    // ------------------------------------------------------------------
    // 5. Z 入れ替えによる遮蔽順反転 + キャッシュハッシュ更新 + OFF 時の平面合成維持
    // ------------------------------------------------------------------
    let cache_plan_before = app2
        .inspect_preview_cache(&pid, Some("full"))
        .expect("inspect preview cache before");

    // 前景の Z を人物(0.0)より奥(-1.2)へ移動（トラック順は v3 のまま変えない）
    app2.set_clip_depth_plane(
        &pid,
        "clip_fg",
        Some(ClipDepthPlaneSpec::background(-1.2)),
        "gui",
    )
    .expect("move fg behind subject");
    let cache_plan_after_z = app2
        .inspect_preview_cache(&pid, Some("full"))
        .expect("inspect preview cache after Z change");
    assert_ne!(
        cache_plan_before.segments[0].hash, cache_plan_after_z.segments[0].hash,
        "preview cache hash must invalidate when clip depth_z changes"
    );

    let png_swapped = render_at(&app2, 500);
    let overlap_px_behind = png_swapped.get_pixel(124, 106).0;
    assert!(
        !is_foreground_red(overlap_px_behind),
        "when fg moves behind subject (z=-1.2), subject must occlude fg at (124,106), got {overlap_px_behind:?}"
    );
    // Z 入れ替え後の実 MP4 書き出しでも遮蔽反転が一致することを確認
    let mp4_swapped_path = dir.join("depth_camera_496_swapped.mp4");
    app2.export_video_with_encoding(
        &pid,
        &VideoExportSpec {
            output_path: mp4_swapped_path.to_string_lossy().to_string(),
            width,
            height,
            fps,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        },
        &high_fidelity,
    )
    .expect("export swapped mp4");
    let mp4_swapped_f4 =
        extract_mp4_frame_at_index(&mp4_swapped_path, 4, &dir.join("mp4_swapped_f4.png"));
    assert!(
        !is_foreground_red(mp4_swapped_f4.get_pixel(124, 106).0),
        "swapped MP4 must also show subject occluding fg"
    );

    // 多層カメラを一時 OFF にすると従来の 2D 平面合成へ戻り（視差ゼロ・v3 前景が再び手前）、再 ON で復活
    let mut disabled_cam = depth_camera.clone();
    disabled_cam.enabled = false;
    app2.set_depth_camera(&pid, Some(disabled_cam), "gui")
        .expect("disable depth camera");
    let flat_t0 = render_at(&app2, 0);
    let flat_t1000 = render_at(&app2, 1_000);
    assert_eq!(
        flat_t0.as_raw(),
        flat_t1000.as_raw(),
        "when depth camera is OFF, flat 2D composition must stay stationary across camera keyframes"
    );
    assert!(
        is_foreground_red(flat_t0.get_pixel(124, 106).0),
        "when depth camera is OFF, track order (v3 over v2) must be preserved"
    );

    // 再 ON で Z=-1.2 の状態がそのまま復活
    app2.set_depth_camera(&pid, Some(depth_camera), "gui")
        .expect("re-enable depth camera");
    let reenabled_t500 = render_at(&app2, 500);
    assert_eq!(
        png_swapped.as_raw(),
        reenabled_t500.as_raw(),
        "re-enabling depth camera must restore persisted multi-plane state"
    );

    let _ = fs::remove_dir_all(&dir);
}
