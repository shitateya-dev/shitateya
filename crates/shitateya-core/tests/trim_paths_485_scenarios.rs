//! 利用者シナリオ: 曲がり角を含む描き進む線と先端を追従する印を常に一致させ、
//! 編集・保存・書き出しまでズレなく保つ（Issue #485）。
//!
//! 正本: `docs/system/scenarios/trim-paths-485.md`
//!
//! 1. 曲がり角を含む L 字パス（320〜400px 級・10fps・2.6 秒）で、
//!    開始（線未描画・印始点）・途中（曲がり角前後・印重心＝線先端誤差 <= 3px・接線向き追従）・
//!    終了（終点到達・線完了フレーム == 印到着フレーム）を Rust Preview PNG と実 FFmpeg MP4 で実証する。
//! 2. パスの曲がり角座標・3 次ベジェ曲線制御点・所要時間・緩急を変更し、印を差し替え画像 PNG へ
//!    切り替えても、再キーフレーム不要で線先端と印重心が一致し、新完了フレームで線と印が同時到着し、
//!    スマートレンダーキャッシュのハッシュが確実に無効化されることを実証する。
//! 3. `.sht` 保存→別インスタンス再読込後の Preview PNG 完全一致、Preview PNG vs 実 FFmpeg MP4 の
//!    高 PSNR/SSIM 一致、および無効指定のドメイン検証拒否を実証する。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use image::{Rgb, RgbImage, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    evaluate_trim_path_at_frame, AudioMixPreset, ClipColorAdjustment, ClipPlacementMode,
    ClipTransform, EasingKind, PreviewCachePlanner, PreviewCacheSegmentState, TimelineClip,
    TrimPathAnchor, TrimPathLineCap, TrimPathLineJoin, TrimPathMarkerKind, TrimPathMarkerSpec,
    TrimPathOverlay, VideoExportSpec,
};

const BG_RGB: [u8; 3] = [0x12, 0x18, 0x26];
const WIDTH: u32 = 400;
const HEIGHT: u32 = 224;
const FPS: u32 = 10;
const VIDEO_DURATION_MS: u32 = 2_600;

#[test]
fn scenario_trim_paths_tip_marker_parity_edit_reload_and_validation() {
    let work_dir =
        std::env::temp_dir().join(format!("shitateya_trim_paths_485_{}", std::process::id()));
    let _ = fs::remove_dir_all(&work_dir);
    fs::create_dir_all(&work_dir).expect("create work dir");

    let bg_png = write_solid_png(&work_dir, "bg.png", WIDTH, HEIGHT, BG_RGB);
    let custom_marker_png = write_green_circle_marker_png(&work_dir, "custom_marker_green.png", 32);

    let app = ShitateyaApp::new();
    let project_id = create_explainer_project(&app, "道順解説・パストリミング", &bg_png);

    // -------------------------------------------------------------------------
    // クローズ条件 1: 曲がり角を含む L 字パスで開始・途中（角前後）・終了を検証
    //   Anchor 0: (0.15, 0.25) -> (60.0, 56.0)
    //   Anchor 1: (0.65, 0.25) -> (260.0, 56.0)   [seg0 = 200px]
    //   Anchor 2: (0.65, 0.80) -> (260.0, 179.2)  [seg1 = 123.2px, total = 323.2px]
    //   start_ms = 200 (frame 2), draw_duration_ms = 1600 -> completion_frame = 18 (1800ms)
    //   duration_ms = 2200 -> end_frame = 24 (2400ms)
    // -------------------------------------------------------------------------
    let l_path = TrimPathOverlay {
        id: "route_1".to_string(),
        name: "道順ルート".to_string(),
        enabled: true,
        start_ms: 200,
        duration_ms: 2_200,
        draw_duration_ms: Some(1_600),
        trim_start_pct: 0.0,
        trim_end_pct: 1.0,
        easing: EasingKind::Linear,
        anchors: vec![
            TrimPathAnchor::corner(0.15, 0.25),
            TrimPathAnchor::corner(0.65, 0.25),
            TrimPathAnchor::corner(0.65, 0.80),
        ],
        closed: false,
        stroke_color_hex: "#00e5ff".to_string(),
        stroke_width_px: 6.0,
        line_cap: TrimPathLineCap::Round,
        line_join: TrimPathLineJoin::Round,
        opacity: 1.0,
        dashed: false,
        dash_length_px: 18.0,
        dash_gap_px: 12.0,
        marker: TrimPathMarkerSpec {
            kind: TrimPathMarkerKind::Arrow,
            size_px: 20.0,
            color_hex: "#ff3b00".to_string(),
            border_color_hex: None,
            image_path: None,
            orient_to_path: true,
            rotation_offset_deg: 0.0,
            visible_at_start: true,
        },
    };
    assert_eq!(l_path.completion_frame_index(FPS), 18);

    app.upsert_trim_path(&project_id, l_path.clone(), "gui")
        .expect("upsert initial L-path");

    let initial_seq = app.get_timeline(&project_id).expect("get timeline");
    let cache_plan_before = PreviewCachePlanner::build_plan(
        &initial_seq,
        WIDTH,
        HEIGHT,
        Some("#121826"),
        2_000,
        &BTreeMap::new(),
        |_| PreviewCacheSegmentState::Pending,
    );

    let mp4_v1 = export_mp4(&app, &project_id, &work_dir, "route_v1.mp4");
    let mut max_tip_err_px = 0.0_f64;
    let mut min_psnr_v1 = f64::INFINITY;
    let mut min_ssim_v1 = f64::INFINITY;

    for (source_label, is_mp4) in [("Preview PNG", false), ("Export MP4", true)] {
        let get_frame = |frame: u64| -> RgbaImage {
            if is_mp4 {
                extract_mp4_frame_by_index(&mp4_v1, frame)
            } else {
                render_preview_frame(&app, &project_id, frame)
            }
        };

        // 開始前フレーム (frame 0): 線 0px・印 0px
        let f_before = get_frame(0);
        assert_eq!(
            count_cyan_line_pixels(&f_before),
            0,
            "{source_label} frame 0 は線未表示"
        );
        assert_eq!(
            count_orange_marker_pixels(&f_before),
            0,
            "{source_label} frame 0 は印未表示"
        );

        // 開始フレーム (frame 2, progress = 0%): 線未描画(0px)、印は始点 (60, 56) に待機
        let f_start = get_frame(2);
        let start_eval =
            evaluate_trim_path_at_frame(&l_path, 2, FPS, WIDTH, HEIGHT).expect("eval frame 2");
        assert_eq!(
            count_cyan_line_pixels(&f_start),
            0,
            "{source_label} frame 2 (開始) は線未描画 0px であること"
        );
        let start_marker = orange_marker_centroid(&f_start)
            .unwrap_or_else(|| panic!("{source_label} frame 2 にオレンジ印が見つからない"));
        let err_start = dist(start_marker, (start_eval.tip.x, start_eval.tip.y));
        max_tip_err_px = max_tip_err_px.max(err_start);
        assert!(
            err_start <= 3.0,
            "{source_label} frame 2 始点印誤差 {err_start:.2}px > 3px (actual={start_marker:?}, expected=({:.1},{:.1}))",
            start_eval.tip.x,
            start_eval.tip.y
        );

        // 途中フレーム (frame 10: 水平区間 50% / frame 13: 曲がり角通過後の垂直区間 68.75%)
        let f_mid_horiz = get_frame(10);
        let eval_10 =
            evaluate_trim_path_at_frame(&l_path, 10, FPS, WIDTH, HEIGHT).expect("eval frame 10");
        let marker_10 = orange_marker_centroid(&f_mid_horiz).expect("marker at frame 10");
        let err_10 = dist(marker_10, (eval_10.tip.x, eval_10.tip.y));
        max_tip_err_px = max_tip_err_px.max(err_10);
        assert!(
            err_10 <= 3.0,
            "{source_label} frame 10 先端一致誤差 {err_10:.2}px > 3px (marker={marker_10:?}, tip=({:.1},{:.1}))",
            eval_10.tip.x,
            eval_10.tip.y
        );
        let line_10_count = count_cyan_line_pixels(&f_mid_horiz);
        assert!(
            line_10_count > 300,
            "{source_label} frame 10 の線が十分に描画されていること: {line_10_count}"
        );
        // 水平走行中の矢印は横幅 > 縦幅（接線追従 = 右向き 0°）
        let (w10, h10) = orange_marker_bbox_size(&f_mid_horiz);
        assert!(
            w10 >= h10,
            "{source_label} frame 10 (右向き) は矢印の横幅が縦幅以上: w={w10}, h={h10}"
        );

        let f_mid_vert = get_frame(13);
        let eval_13 =
            evaluate_trim_path_at_frame(&l_path, 13, FPS, WIDTH, HEIGHT).expect("eval frame 13");
        let marker_13 = orange_marker_centroid(&f_mid_vert).expect("marker at frame 13");
        let err_13 = dist(marker_13, (eval_13.tip.x, eval_13.tip.y));
        max_tip_err_px = max_tip_err_px.max(err_13);
        assert!(
            err_13 <= 3.0,
            "{source_label} frame 13 (曲がり角後) 先端一致誤差 {err_13:.2}px > 3px (marker={marker_13:?}, tip=({:.1},{:.1}))",
            eval_13.tip.x,
            eval_13.tip.y
        );
        // 垂直走行中の矢印は縦幅 > 横幅（接線追従 = 下向き 90° へ自動回転）
        let (w13, h13) = orange_marker_bbox_size(&f_mid_vert);
        assert!(
            h13 >= w13,
            "{source_label} frame 13 (下向き) は矢印が 90 度回転して縦幅が横幅以上: w={w13}, h={h13}"
        );

        // 終了フレーム一致検証: frame 15..=20 を走査し「線完了フレーム == 印到着フレーム == 18」を実証
        let end_eval =
            evaluate_trim_path_at_frame(&l_path, 18, FPS, WIDTH, HEIGHT).expect("eval frame 18");
        let f_hold = get_frame(20);
        let full_line_px = count_cyan_line_pixels(&f_hold);
        assert!(full_line_px > line_10_count);

        let mut line_complete_frame = None;
        let mut marker_arrival_frame = None;
        for f_idx in 15..=20 {
            let img = get_frame(f_idx);
            let line_px = count_cyan_line_pixels(&img);
            let max_y = cyan_line_max_y(&img).unwrap_or(0);
            if line_complete_frame.is_none()
                && line_px >= (full_line_px * 97) / 100
                && f64::from(max_y) >= end_eval.tip.y - 14.0
            {
                line_complete_frame = Some(f_idx);
            }
            if marker_arrival_frame.is_none() {
                if let Some(c) = orange_marker_centroid(&img) {
                    if dist(c, (end_eval.tip.x, end_eval.tip.y)) <= 3.0 {
                        marker_arrival_frame = Some(f_idx);
                    }
                }
            }
        }
        eprintln!(
            "[V1 {source_label}] line_complete_frame={line_complete_frame:?}, marker_arrival_frame={marker_arrival_frame:?}"
        );
        assert_eq!(
            line_complete_frame,
            Some(18),
            "{source_label}: 線完了フレームが 18 と一致すること"
        );
        assert_eq!(
            marker_arrival_frame,
            Some(18),
            "{source_label}: 印到着フレームが 18 と一致すること"
        );
        assert_eq!(
            line_complete_frame, marker_arrival_frame,
            "{source_label}: 線完了フレームと印到着フレームが完全一致すること"
        );

        // 終了後フレーム (frame 24): 線・印ともに消える
        let f_after = get_frame(24);
        assert_eq!(count_cyan_line_pixels(&f_after), 0);
        assert_eq!(count_orange_marker_pixels(&f_after), 0);
    }

    // V1 Preview PNG vs Export MP4 の画質一致（開始・途中2点・完了）
    for f_idx in [2_u64, 10, 13, 18] {
        let prev = render_preview_frame(&app, &project_id, f_idx);
        let exp = extract_mp4_frame_by_index(&mp4_v1, f_idx);
        let (psnr, ssim) = compute_psnr_ssim(&prev, &exp);
        min_psnr_v1 = min_psnr_v1.min(psnr);
        min_ssim_v1 = min_ssim_v1.min(ssim);
        eprintln!("[PARITY V1 frame={f_idx}] PSNR={psnr:.2}dB, SSIM={ssim:.4}");
        assert!(
            psnr >= 30.0 && ssim >= 0.98,
            "V1 frame {f_idx} Preview vs MP4 parity failed: PSNR={psnr:.2}dB SSIM={ssim:.4}"
        );
    }

    // -------------------------------------------------------------------------
    // クローズ条件 2: 曲がり角座標＋3次ベジェ曲線＋所要時間＋緩急＋差し替え画像変更
    //   再キーフレームなしで線先端と新画像印が一致し、新完了フレーム(14)で同時到着
    // -------------------------------------------------------------------------
    let curved_v2 = TrimPathOverlay {
        id: "route_1".to_string(),
        name: "道順ルート（曲線・差し替え印）".to_string(),
        enabled: true,
        start_ms: 200,
        duration_ms: 2_200,
        draw_duration_ms: Some(1_200), // completion_frame = 14 (1400ms)
        trim_start_pct: 0.0,
        trim_end_pct: 1.0,
        easing: EasingKind::EaseInOut,
        anchors: vec![
            TrimPathAnchor::curved(0.12, 0.25, None, Some((0.28, 0.25))),
            TrimPathAnchor::curved(0.45, 0.78, Some((0.26, 0.78)), Some((0.64, 0.78))),
            TrimPathAnchor::curved(0.86, 0.28, Some((0.70, 0.28)), None),
        ],
        closed: false,
        stroke_color_hex: "#00e5ff".to_string(),
        stroke_width_px: 6.0,
        line_cap: TrimPathLineCap::Round,
        line_join: TrimPathLineJoin::Round,
        opacity: 1.0,
        dashed: false,
        dash_length_px: 18.0,
        dash_gap_px: 12.0,
        marker: TrimPathMarkerSpec {
            kind: TrimPathMarkerKind::Image,
            size_px: 22.0,
            color_hex: "#ff3b00".to_string(),
            border_color_hex: None,
            image_path: Some(custom_marker_png.to_string_lossy().to_string()),
            orient_to_path: true,
            rotation_offset_deg: 0.0,
            visible_at_start: true,
        },
    };
    assert_eq!(curved_v2.completion_frame_index(FPS), 14);

    app.upsert_trim_path(&project_id, curved_v2.clone(), "gui")
        .expect("update to curved S-path with custom marker image");

    // Smart Render Cache ハッシュが変更で確実に切り替わることを検証
    let updated_seq = app.get_timeline(&project_id).expect("get updated timeline");
    let cache_plan_after = PreviewCachePlanner::build_plan(
        &updated_seq,
        WIDTH,
        HEIGHT,
        Some("#121826"),
        2_000,
        &BTreeMap::new(),
        |_| PreviewCacheSegmentState::Pending,
    );
    assert_ne!(
        cache_plan_before.segments[0].hash, cache_plan_after.segments[0].hash,
        "パス・所要時間・印変更で Smart Render Cache ハッシュが更新されること"
    );

    // -------------------------------------------------------------------------
    // クローズ条件 3: `.sht` 保存→別インスタンス再読込後の PNG 完全一致 & MP4 書き出し一致
    // -------------------------------------------------------------------------
    let pre_save_f2 = render_preview_frame(&app, &project_id, 2);
    let pre_save_f8 = render_preview_frame(&app, &project_id, 8);
    let pre_save_f14 = render_preview_frame(&app, &project_id, 14);

    let project_file = work_dir.join("route_project.sht");
    let project_file_str = project_file.to_string_lossy().to_string();
    app.save_project_to_path(&project_id, &project_file_str)
        .expect("save .sht project");

    let reloaded_app = ShitateyaApp::new();
    let reopened = reloaded_app
        .open_project_from_path(&project_file_str, "gui")
        .expect("reopen .sht project in fresh instance");
    let reloaded_pid = reopened.document.id;
    let reloaded_seq = reloaded_app
        .get_timeline(&reloaded_pid)
        .expect("get reloaded timeline");
    assert_eq!(reloaded_seq.trim_paths.len(), 1);
    let mut expected_reloaded = curved_v2.clone();
    expected_reloaded.marker.image_path = Some(
        fs::canonicalize(&custom_marker_png)
            .unwrap_or_else(|_| custom_marker_png.clone())
            .to_string_lossy()
            .to_string(),
    );
    assert_eq!(reloaded_seq.trim_paths[0], expected_reloaded);

    // 保存前後で Preview PNG が 100% 画素一致
    for (f_idx, pre_img) in [
        (2_u64, &pre_save_f2),
        (8, &pre_save_f8),
        (14, &pre_save_f14),
    ] {
        let post_img = render_preview_frame(&reloaded_app, &reloaded_pid, f_idx);
        let (psnr, ssim) = compute_psnr_ssim(pre_img, &post_img);
        assert!(
            psnr >= 99.0 && ssim >= 0.9999,
            ".sht 再読込後の frame {f_idx} が保存前と完全一致すること: PSNR={psnr:.2}dB SSIM={ssim:.4}"
        );
    }

    let mp4_v2 = export_mp4(
        &reloaded_app,
        &reloaded_pid,
        &work_dir,
        "route_v2_reloaded.mp4",
    );
    let mut min_psnr_v2 = f64::INFINITY;
    let mut min_ssim_v2 = f64::INFINITY;

    for (source_label, is_mp4) in [("Reloaded Preview PNG", false), ("Reloaded MP4", true)] {
        let get_frame = |frame: u64| -> RgbaImage {
            if is_mp4 {
                extract_mp4_frame_by_index(&mp4_v2, frame)
            } else {
                render_preview_frame(&reloaded_app, &reloaded_pid, frame)
            }
        };

        // 途中フレーム (frame 8, 50% EaseInOut): 旧オレンジ印は 0px、新緑画像印が S 字曲線先端に一致
        let f8 = get_frame(8);
        assert_eq!(
            count_orange_marker_pixels(&f8),
            0,
            "{source_label} 差し替え後は旧オレンジ印が出ないこと"
        );
        let green_px_8 = count_green_marker_pixels(&f8);
        assert!(
            green_px_8 > 100,
            "{source_label} frame 8 に差し替え緑印が描画されること: {green_px_8}"
        );
        let eval_8 =
            evaluate_trim_path_at_frame(&curved_v2, 8, FPS, WIDTH, HEIGHT).expect("eval v2 f8");
        let green_centroid_8 = green_marker_centroid(&f8).expect("green centroid at f8");
        let err_8 = dist(green_centroid_8, (eval_8.tip.x, eval_8.tip.y));
        max_tip_err_px = max_tip_err_px.max(err_8);
        assert!(
            err_8 <= 3.0,
            "{source_label} S字曲線 frame 8 先端一致誤差 {err_8:.2}px > 3px (centroid={green_centroid_8:?}, tip=({:.1},{:.1}))",
            eval_8.tip.x,
            eval_8.tip.y
        );

        // 新完了フレーム (frame 14) の線完了 == 印到着一致検証
        let eval_14 =
            evaluate_trim_path_at_frame(&curved_v2, 14, FPS, WIDTH, HEIGHT).expect("eval v2 f14");
        let f_hold = get_frame(18);
        let full_line_px = count_cyan_line_pixels(&f_hold);

        let mut line_complete_frame = None;
        let mut marker_arrival_frame = None;
        for f_idx in 11..=16 {
            let img = get_frame(f_idx);
            let line_px = count_cyan_line_pixels(&img);
            let max_x = cyan_line_max_x(&img).unwrap_or(0);
            if line_complete_frame.is_none()
                && line_px >= (full_line_px * 97) / 100
                && f64::from(max_x) >= eval_14.tip.x - 14.0
            {
                line_complete_frame = Some(f_idx);
            }
            if marker_arrival_frame.is_none() {
                if let Some(c) = green_marker_centroid(&img) {
                    if dist(c, (eval_14.tip.x, eval_14.tip.y)) <= 3.0 {
                        marker_arrival_frame = Some(f_idx);
                    }
                }
            }
        }
        eprintln!(
            "[V2 {source_label}] line_complete_frame={line_complete_frame:?}, marker_arrival_frame={marker_arrival_frame:?}"
        );
        assert_eq!(line_complete_frame, Some(14));
        assert_eq!(marker_arrival_frame, Some(14));
    }

    for f_idx in [2_u64, 8, 14] {
        let prev = render_preview_frame(&reloaded_app, &reloaded_pid, f_idx);
        let exp = extract_mp4_frame_by_index(&mp4_v2, f_idx);
        let (psnr, ssim) = compute_psnr_ssim(&prev, &exp);
        min_psnr_v2 = min_psnr_v2.min(psnr);
        min_ssim_v2 = min_ssim_v2.min(ssim);
        eprintln!("[PARITY V2 frame={f_idx}] PSNR={psnr:.2}dB, SSIM={ssim:.4}");
        assert!(
            psnr >= 30.0 && ssim >= 0.98,
            "V2 frame {f_idx} Preview vs MP4 parity failed: PSNR={psnr:.2}dB SSIM={ssim:.4}"
        );
    }

    // -------------------------------------------------------------------------
    // ドメイン検証: 無効指定の拒否（アンカー不足・尺0・描き切り超過・画像パス欠落）
    // -------------------------------------------------------------------------
    let mut bad_anchors = curved_v2.clone();
    bad_anchors.anchors.truncate(1);
    assert!(reloaded_app
        .upsert_trim_path(&reloaded_pid, bad_anchors, "gui")
        .is_err());

    let mut bad_draw = curved_v2.clone();
    bad_draw.draw_duration_ms = Some(bad_draw.duration_ms + 100);
    assert!(reloaded_app
        .upsert_trim_path(&reloaded_pid, bad_draw, "gui")
        .is_err());

    let mut bad_image = curved_v2.clone();
    bad_image.marker.kind = TrimPathMarkerKind::Image;
    bad_image.marker.image_path = Some("   ".to_string());
    assert!(reloaded_app
        .upsert_trim_path(&reloaded_pid, bad_image, "gui")
        .is_err());

    eprintln!(
        "[SUMMARY #485] max_tip_vs_marker_err={max_tip_err_px:.2}px (<=3.0px), V1 arrival=18/18, V2 arrival=14/14, V1 min PSNR={min_psnr_v1:.2}dB SSIM={min_ssim_v1:.4}, V2 min PSNR={min_psnr_v2:.2}dB SSIM={min_ssim_v2:.4}"
    );

    let _ = fs::remove_dir_all(&work_dir);
}

fn create_explainer_project(app: &ShitateyaApp, name: &str, bg_png: &Path) -> String {
    let project = app
        .create_project(
            name.to_string(),
            CanvasSpec {
                width: WIDTH,
                height: HEIGHT,
                fps: FPS,
                background_hex: "#121826".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = project.document.id.clone();
    app.add_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "bg_clip".to_string(),
            name: "背景".to_string(),
            source_path: bg_png.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: VIDEO_DURATION_MS,
            source_in_ms: 0,
            start_frame: None,
            duration_frames: None,
            source_in_frame: None,
            transform: ClipTransform::default(),
            adjustment: ClipColorAdjustment::default(),
            transition_in: None,
            keyframes: Vec::new(),
            effects: Vec::new(),
            volume_db: 0.0,
            audio_gain_db: 0.0,
            muted: true,
            fade_in_ms: 0,
            fade_out_ms: 0,
            fit_mode: None,
        },
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add background clip");
    pid
}

fn render_preview_frame(app: &ShitateyaApp, project_id: &str, frame_index: u64) -> RgbaImage {
    let time_ms =
        shitateya_core::features::timeline::domain::TimelineSequence::time_ms_for_frame_index(
            frame_index,
            FPS,
        );
    let rendered = app
        .render_timeline_frame(project_id, time_ms, None)
        .expect("render preview frame");
    image::load_from_memory(&rendered.bytes)
        .expect("decode preview PNG")
        .to_rgba8()
}

fn export_mp4(app: &ShitateyaApp, project_id: &str, work_dir: &Path, filename: &str) -> PathBuf {
    let mp4_path = work_dir.join(filename);
    let outcome = app
        .export_video(
            project_id,
            &VideoExportSpec {
                output_path: mp4_path.to_string_lossy().to_string(),
                width: WIDTH,
                height: HEIGHT,
                fps: FPS,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: true,
            },
        )
        .expect("export video MP4");
    assert!(outcome.executed_ffmpeg);
    assert!(mp4_path.is_file());
    mp4_path
}

fn extract_mp4_frame_by_index(mp4_path: &Path, frame_index: u64) -> RgbaImage {
    let out_png = mp4_path.with_file_name(format!(
        "{}_f{:03}.png",
        mp4_path.file_stem().unwrap().to_string_lossy(),
        frame_index
    ));
    let output = Command::new("ffmpeg")
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            mp4_path.to_str().unwrap(),
            "-vf",
            &format!("select=eq(n\\,{frame_index})"),
            "-fps_mode",
            "vfr",
            "-frames:v",
            "1",
            out_png.to_str().unwrap(),
        ])
        .output()
        .expect("run ffmpeg frame extract");
    assert!(
        output.status.success(),
        "ffmpeg extract frame {frame_index} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    image::open(&out_png)
        .expect("open extracted frame PNG")
        .to_rgba8()
}

fn write_solid_png(dir: &Path, name: &str, w: u32, h: u32, rgb: [u8; 3]) -> PathBuf {
    let path = dir.join(name);
    let img = RgbImage::from_pixel(w, h, Rgb(rgb));
    img.save(&path).expect("save solid png");
    path
}

fn write_green_circle_marker_png(dir: &Path, name: &str, size: u32) -> PathBuf {
    let path = dir.join(name);
    let mut img = RgbaImage::from_pixel(size, size, Rgba([0, 0, 0, 0]));
    let c = (size as f64 - 1.0) * 0.5;
    let r = (size as f64) * 0.44;
    for y in 0..size {
        for x in 0..size {
            if (f64::from(x) - c).hypot(f64::from(y) - c) <= r {
                img.put_pixel(x, y, Rgba([0, 255, 68, 255]));
            }
        }
    }
    img.save(&path).expect("save custom green marker png");
    path
}

fn is_cyan_line_pixel(p: [u8; 4]) -> bool {
    p[2] >= 150 && p[1] >= 130 && p[0] <= 90
}

fn is_orange_marker_pixel(p: [u8; 4]) -> bool {
    p[0] >= 150 && p[2] <= 90 && p[0] > p[1].saturating_add(60)
}

fn is_green_marker_pixel(p: [u8; 4]) -> bool {
    p[1] >= 150 && p[0] <= 90 && p[2] <= 120 && p[1] > p[2].saturating_add(60)
}

fn count_cyan_line_pixels(img: &RgbaImage) -> usize {
    img.pixels().filter(|p| is_cyan_line_pixel(p.0)).count()
}

fn count_orange_marker_pixels(img: &RgbaImage) -> usize {
    img.pixels().filter(|p| is_orange_marker_pixel(p.0)).count()
}

fn count_green_marker_pixels(img: &RgbaImage) -> usize {
    img.pixels().filter(|p| is_green_marker_pixel(p.0)).count()
}

fn cyan_line_max_x(img: &RgbaImage) -> Option<u32> {
    let mut max_x = None;
    for (x, _y, p) in img.enumerate_pixels() {
        if is_cyan_line_pixel(p.0) {
            max_x = Some(max_x.map_or(x, |cur: u32| cur.max(x)));
        }
    }
    max_x
}

fn cyan_line_max_y(img: &RgbaImage) -> Option<u32> {
    let mut max_y = None;
    for (_x, y, p) in img.enumerate_pixels() {
        if is_cyan_line_pixel(p.0) {
            max_y = Some(max_y.map_or(y, |cur: u32| cur.max(y)));
        }
    }
    max_y
}

fn orange_marker_centroid(img: &RgbaImage) -> Option<(f64, f64)> {
    pixel_centroid(img, is_orange_marker_pixel)
}

fn green_marker_centroid(img: &RgbaImage) -> Option<(f64, f64)> {
    pixel_centroid(img, is_green_marker_pixel)
}

fn pixel_centroid(img: &RgbaImage, pred: fn([u8; 4]) -> bool) -> Option<(f64, f64)> {
    let mut sx = 0.0_f64;
    let mut sy = 0.0_f64;
    let mut n = 0_usize;
    for (x, y, p) in img.enumerate_pixels() {
        if pred(p.0) {
            sx += f64::from(x);
            sy += f64::from(y);
            n += 1;
        }
    }
    (n > 0).then(|| (sx / n as f64, sy / n as f64))
}

fn orange_marker_bbox_size(img: &RgbaImage) -> (u32, u32) {
    let mut min_x = u32::MAX;
    let mut max_x = 0_u32;
    let mut min_y = u32::MAX;
    let mut max_y = 0_u32;
    for (x, y, p) in img.enumerate_pixels() {
        if is_orange_marker_pixel(p.0) {
            min_x = min_x.min(x);
            max_x = max_x.max(x);
            min_y = min_y.min(y);
            max_y = max_y.max(y);
        }
    }
    if min_x > max_x || min_y > max_y {
        (0, 0)
    } else {
        (max_x - min_x + 1, max_y - min_y + 1)
    }
}

fn dist(a: (f64, f64), b: (f64, f64)) -> f64 {
    (a.0 - b.0).hypot(a.1 - b.1)
}

fn compute_psnr_ssim(a: &RgbaImage, b: &RgbaImage) -> (f64, f64) {
    assert_eq!(a.dimensions(), b.dimensions());
    let (w, h) = a.dimensions();
    let n = f64::from(w * h);
    let mut mse_sum = 0.0_f64;
    let mut sum_a = 0.0_f64;
    let mut sum_b = 0.0_f64;
    let mut sum_a2 = 0.0_f64;
    let mut sum_b2 = 0.0_f64;
    let mut sum_ab = 0.0_f64;

    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            let diff = f64::from(pa.0[c]) - f64::from(pb.0[c]);
            mse_sum += diff * diff;
        }
        let la =
            0.2126 * f64::from(pa.0[0]) + 0.7152 * f64::from(pa.0[1]) + 0.0722 * f64::from(pa.0[2]);
        let lb =
            0.2126 * f64::from(pb.0[0]) + 0.7152 * f64::from(pb.0[1]) + 0.0722 * f64::from(pb.0[2]);
        sum_a += la;
        sum_b += lb;
        sum_a2 += la * la;
        sum_b2 += lb * lb;
        sum_ab += la * lb;
    }

    let mse = mse_sum / (n * 3.0);
    let psnr = if mse <= 1e-9 {
        99.0
    } else {
        10.0 * (255.0_f64 * 255.0 / mse).log10()
    };

    let mean_a = sum_a / n;
    let mean_b = sum_b / n;
    let var_a = (sum_a2 / n - mean_a * mean_a).max(0.0);
    let var_b = (sum_b2 / n - mean_b * mean_b).max(0.0);
    let cov_ab = sum_ab / n - mean_a * mean_b;
    let c1 = (0.01 * 255.0_f64).powi(2);
    let c2 = (0.03 * 255.0_f64).powi(2);
    let ssim = ((2.0 * mean_a * mean_b + c1) * (2.0 * cov_ab + c2))
        / ((mean_a * mean_a + mean_b * mean_b + c1) * (var_a + var_b + c2));
    (psnr, ssim)
}
