//! 利用者シナリオ: 人物の前後に雨や紙吹雪を重ねた場面で位置や量を再現可能に保ち、
//! 途中区間の量変更と取り消しも安全に行う（Issue #499）。
//!
//! 正本: `docs/system/scenarios/particles-499.md`

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use image::{Rgb, RgbImage, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    evaluate_particle_layer_at_frame, slice_sequence_for_preview_segment, AudioMixPreset,
    ClipColorAdjustment, ClipPlacementMode, ClipTransform, ParticleDensityOverride, ParticleKind,
    ParticleLayer, ParticleLayerDepth, PreviewCachePlanner, PreviewCacheSegmentState, TimelineClip,
    VideoExportSpec,
};

const BG_RGB: [u8; 3] = [0x12, 0x18, 0x26];
const CHAR_RGB: [u8; 3] = [0xe8, 0x5d, 0x4a];
const WIDTH: u32 = 240;
const HEIGHT: u32 = 136; // even for yuv420p
const FPS: u32 = 10;
const DURATION_MS: u32 = 3_000;

// Centered opaque character rectangle coordinates
const CHAR_X0: u32 = 84;
const CHAR_X1: u32 = 156;
const CHAR_Y0: u32 = 24;
const CHAR_Y1: u32 = 112;

#[test]
fn scenario_particles_depth_determinism_density_override_and_undo() {
    let work_dir =
        std::env::temp_dir().join(format!("shitateya_particles_499_{}", std::process::id()));
    let _ = fs::remove_dir_all(&work_dir);
    fs::create_dir_all(&work_dir).expect("create work dir");

    let bg_png = write_solid_png(&work_dir, "bg.png", WIDTH, HEIGHT, BG_RGB);
    let char_png = write_centered_character_png(&work_dir, "char.png", WIDTH, HEIGHT);

    // -------------------------------------------------------------------------
    // 0. ベースライン（パーティクルなし）
    // -------------------------------------------------------------------------
    let app = ShitateyaApp::new();
    let project_id = create_layered_project(&app, "雨と紙吹雪の再現検証", &bg_png, &char_png);

    let baseline_f05 = render_preview_frame(&app, &project_id, 5);
    let _baseline_f14 = render_preview_frame(&app, &project_id, 14);
    let baseline_f15 = render_preview_frame(&app, &project_id, 15);
    let baseline_f22 = render_preview_frame(&app, &project_id, 22);

    // 互換性: particle_layers なしの既存 .sht 読込がエラーなし＆従来描画差分 0
    let legacy_sht_path = work_dir.join("legacy_no_particles.sht");
    let legacy_sht_str = legacy_sht_path.to_string_lossy().to_string();
    app.save_project_to_path(&project_id, &legacy_sht_str)
        .expect("save legacy project");
    let raw_legacy = fs::read_to_string(&legacy_sht_path).expect("read legacy sht");
    assert!(
        !raw_legacy.contains("particle_layers"),
        "空の particle_layers は省略シリアライズされるべき"
    );
    let legacy_app = ShitateyaApp::new();
    let legacy_pid = legacy_app
        .open_project_from_path(&legacy_sht_str, "gui")
        .expect("open legacy project")
        .document
        .id;
    let legacy_f05 = render_preview_frame(&legacy_app, &legacy_pid, 5);
    assert_eq!(count_diff_pixels(&baseline_f05, &legacy_f05), 0);

    // -------------------------------------------------------------------------
    // 1. 雨・紙吹雪それぞれの 奥／手前 分離と、角度符号・量・大きさ変更
    // -------------------------------------------------------------------------
    for (kind, color_hex) in [
        (ParticleKind::Rain, "#7dd3fc"),
        (ParticleKind::Confetti, "#fbbf24"),
    ] {
        let mut layer = make_particle_layer(
            "depth_check",
            "前後分離検証",
            kind,
            ParticleLayerDepth::Behind,
            77,
            160,
            18.0,
            14.0,
            color_hex,
        );
        app.upsert_particle_layer(&project_id, layer.clone(), "gui")
            .expect("upsert behind layer");
        let behind_img = render_preview_frame(&app, &project_id, 15);
        let (bg_diff_behind, char_diff_behind) = region_diffs(&baseline_f15, &behind_img);
        assert!(
            bg_diff_behind > 20,
            "{kind:?} Behind は背景領域に粒が描画されるべき (got {bg_diff_behind})"
        );
        assert_eq!(
            char_diff_behind, 0,
            "{kind:?} Behind は人物領域の画素を上書きしないべき (got {char_diff_behind})"
        );

        layer.depth = ParticleLayerDepth::Front;
        app.upsert_particle_layer(&project_id, layer.clone(), "gui")
            .expect("upsert front layer");
        let front_img = render_preview_frame(&app, &project_id, 15);
        let (bg_diff_front, char_diff_front) = region_diffs(&baseline_f15, &front_img);
        assert!(
            bg_diff_front > 20 && char_diff_front > 10,
            "{kind:?} Front は背景 ({bg_diff_front}) と人物 ({char_diff_front}) の両方に重なるべき"
        );
    }

    // 向き（角度符号の反転）・量・大きさの明確な変化
    let rain_pos_angle = make_particle_layer(
        "depth_check",
        "角度+35",
        ParticleKind::Rain,
        ParticleLayerDepth::Front,
        77,
        120,
        35.0,
        14.0,
        "#7dd3fc",
    );
    let mut rain_neg_angle = rain_pos_angle.clone();
    rain_neg_angle.angle_deg = -35.0;
    let eval_pos = evaluate_particle_layer_at_frame(&rain_pos_angle, 15, FPS, WIDTH, HEIGHT, 1.0);
    let eval_neg = evaluate_particle_layer_at_frame(&rain_neg_angle, 15, FPS, WIDTH, HEIGHT, 1.0);
    assert!(
        eval_pos.iter().all(|p| p.rotation_rad < 0.0)
            && eval_neg.iter().all(|p| p.rotation_rad > 0.0),
        "雨の角度 +35° と -35° で筋の傾き符号が完全に反転するべき"
    );
    app.upsert_particle_layer(&project_id, rain_pos_angle.clone(), "gui")
        .unwrap();
    let img_pos_angle = render_preview_frame(&app, &project_id, 15);
    app.upsert_particle_layer(&project_id, rain_neg_angle, "gui")
        .unwrap();
    let img_neg_angle = render_preview_frame(&app, &project_id, 15);
    assert!(count_diff_pixels(&img_pos_angle, &img_neg_angle) > 100);

    // 量増加
    let mut rain_dense = rain_pos_angle.clone();
    rain_dense.density = 240;
    app.upsert_particle_layer(&project_id, rain_pos_angle.clone(), "gui")
        .unwrap();
    let img_normal_density = render_preview_frame(&app, &project_id, 15);
    app.upsert_particle_layer(&project_id, rain_dense, "gui")
        .unwrap();
    let img_high_density = render_preview_frame(&app, &project_id, 15);
    assert!(
        count_diff_pixels(&baseline_f15, &img_high_density)
            > count_diff_pixels(&baseline_f15, &img_normal_density) + 100,
        "量を増やすと粒画素が明確に増加するべき"
    );

    // 大きさ増加
    let mut rain_big = rain_pos_angle.clone();
    rain_big.size_px = 28.0;
    app.upsert_particle_layer(&project_id, rain_big, "gui")
        .unwrap();
    let img_big_size = render_preview_frame(&app, &project_id, 15);
    assert!(
        count_diff_pixels(&baseline_f15, &img_big_size)
            > count_diff_pixels(&baseline_f15, &img_normal_density) + 100,
        "大きさを増やすと粒画素が明確に増加するべき"
    );

    // 検証用レイヤーを削除してクリーンに戻す
    app.remove_particle_layer(&project_id, "depth_check", "gui")
        .expect("remove temp layer");

    // -------------------------------------------------------------------------
    // 2. 非既定値での複数レイヤー同時配置＆ 4 経路完全一致
    //    (奥の雨 + 手前の紙吹雪)
    // -------------------------------------------------------------------------
    let rain_behind = ParticleLayer {
        id: "rain_bg".to_string(),
        name: "奥の斜め雨".to_string(),
        enabled: true,
        kind: ParticleKind::Rain,
        depth: ParticleLayerDepth::Behind,
        start_ms: 0,
        duration_ms: DURATION_MS,
        seed: 2026,
        density: 90,
        angle_deg: 24.0,
        wind_speed: 0.35,
        size_px: 16.0,
        speed: 1.45,
        opacity: 0.9,
        color_hex: "#7dd3fc".to_string(),
        density_overrides: Vec::new(),
    };
    let confetti_front = ParticleLayer {
        id: "confetti_fg".to_string(),
        name: "手前の紙吹雪".to_string(),
        enabled: true,
        kind: ParticleKind::Confetti,
        depth: ParticleLayerDepth::Front,
        start_ms: 0,
        duration_ms: DURATION_MS,
        seed: 9001,
        density: 55,
        angle_deg: -16.0,
        wind_speed: -0.25,
        size_px: 13.0,
        speed: 0.55,
        opacity: 0.95,
        color_hex: "#f43f5e".to_string(),
        density_overrides: Vec::new(),
    };
    app.upsert_particle_layer(&project_id, rain_behind.clone(), "gui")
        .unwrap();
    app.upsert_particle_layer(&project_id, confetti_front.clone(), "gui")
        .unwrap();

    // 経路 A: 先頭からの順送り再生 (0..30)
    let mut seq_frames = Vec::new();
    for frame in 0..30u64 {
        seq_frames.push(render_preview_frame_bytes(&app, &project_id, frame));
    }
    let path_a_f05 = decode_png(&seq_frames[5]);
    let path_a_f15 = decode_png(&seq_frames[15]);
    let path_a_f22 = decode_png(&seq_frames[22]);

    // 粒なし基準と全時刻で十分異なること（偽陽性防止）
    assert!(count_diff_pixels(&baseline_f05, &path_a_f05) > 80);
    assert!(count_diff_pixels(&baseline_f15, &path_a_f15) > 80);
    assert!(count_diff_pixels(&baseline_f22, &path_a_f22) > 80);

    // .sht 保存 → 経路 B/C: 別インスタンス再読込＆逆順ランダムシーク (22 -> 5 -> 15)
    let sht_path = work_dir.join("particles_nondefault.sht");
    let sht_str = sht_path.to_string_lossy().to_string();
    app.save_project_to_path(&project_id, &sht_str)
        .expect("save project with particles");

    let reloaded_app = ShitateyaApp::new();
    let reloaded_pid = reloaded_app
        .open_project_from_path(&sht_str, "gui")
        .expect("reload project")
        .document
        .id;
    let reloaded_seq = reloaded_app.get_timeline(&reloaded_pid).unwrap();
    assert_eq!(reloaded_seq.particle_layers.len(), 2);
    assert!(reloaded_seq.particle_layers.contains(&rain_behind));
    assert!(reloaded_seq.particle_layers.contains(&confetti_front));

    let seek_f22_bytes = render_preview_frame_bytes(&reloaded_app, &reloaded_pid, 22);
    let seek_f05_bytes = render_preview_frame_bytes(&reloaded_app, &reloaded_pid, 5);
    let seek_f15_bytes = render_preview_frame_bytes(&reloaded_app, &reloaded_pid, 15);
    assert_eq!(
        seek_f05_bytes, seq_frames[5],
        "経路 A/B/C f05 バイト完全一致"
    );
    assert_eq!(
        seek_f15_bytes, seq_frames[15],
        "経路 A/B/C f15 バイト完全一致"
    );
    assert_eq!(
        seek_f22_bytes, seq_frames[22],
        "経路 A/B/C f22 バイト完全一致"
    );

    // 経路 D: 2 回の独立した実 FFmpeg 書き出し MP4
    let mp4_run1 = export_mp4(&app, &project_id, &work_dir, "particles_run1.mp4");
    let mp4_run2 = export_mp4(
        &reloaded_app,
        &reloaded_pid,
        &work_dir,
        "particles_run2.mp4",
    );
    for (frame, preview_img) in [(5u64, &path_a_f05), (15, &path_a_f15), (22, &path_a_f22)] {
        let m1 = extract_mp4_frame_by_index(&mp4_run1, frame);
        let m2 = extract_mp4_frame_by_index(&mp4_run2, frame);
        let (psnr_mp4, ssim_mp4) = compute_psnr_ssim(&m1, &m2);
        assert_eq!(
            count_diff_pixels(&m1, &m2),
            0,
            "2 度の書き出し MP4 frame {frame} が画素完全一致するべき (PSNR={psnr_mp4:.2})"
        );
        assert!(psnr_mp4 >= 90.0 && ssim_mp4 >= 0.9999);

        let (psnr_pv, ssim_pv) = compute_psnr_ssim(preview_img, &m1);
        eprintln!(
            "[particles-499] frame={frame:02} mp4_parity={psnr_mp4:.2}dB preview_vs_mp4={psnr_pv:.2}dB ssim={ssim_pv:.4}"
        );
        assert!(
            psnr_pv >= 28.0 && ssim_pv >= 0.98,
            "Preview PNG vs MP4 frame {frame} の一致度が低すぎます (PSNR={psnr_pv:.2}dB, SSIM={ssim_pv:.4})"
        );
    }

    // -------------------------------------------------------------------------
    // 3. 途中区間の量変更（増量・減量）でも変更前区間・既存粒・別レイヤーは不変＆Undo 復元
    // -------------------------------------------------------------------------
    let base_f05 = render_preview_frame(&app, &project_id, 5);
    let base_f14 = render_preview_frame(&app, &project_id, 14);
    let base_f22 = render_preview_frame(&app, &project_id, 22);
    let base_rain_eval_22 =
        evaluate_particle_layer_at_frame(&rain_behind, 22, FPS, WIDTH, HEIGHT, 1.0);
    let base_confetti_eval_22 =
        evaluate_particle_layer_at_frame(&confetti_front, 22, FPS, WIDTH, HEIGHT, 1.0);

    // 増量（手前の紙吹雪だけ 1500..3000ms を 55 -> 160）
    let mut confetti_boosted = confetti_front.clone();
    confetti_boosted.density_overrides = vec![ParticleDensityOverride {
        id: "boost_second_half".to_string(),
        start_ms: 1_500,
        end_ms: 3_000,
        density: 160,
    }];
    app.upsert_particle_layer(&project_id, confetti_boosted.clone(), "gui")
        .expect("boost confetti second half");

    let boost_f05 = render_preview_frame(&app, &project_id, 5);
    let boost_f14 = render_preview_frame(&app, &project_id, 14);
    let boost_f22 = render_preview_frame(&app, &project_id, 22);
    assert_eq!(
        count_diff_pixels(&base_f05, &boost_f05),
        0,
        "増量しても前半 0.5s は画素差分 0"
    );
    assert_eq!(
        count_diff_pixels(&base_f14, &boost_f14),
        0,
        "増量しても境界直前 1.4s は画素差分 0"
    );
    let boosted_eval_22 =
        evaluate_particle_layer_at_frame(&confetti_boosted, 22, FPS, WIDTH, HEIGHT, 1.0);
    assert_eq!(boosted_eval_22.len(), 160);
    assert_eq!(
        &boosted_eval_22[..55],
        &base_confetti_eval_22[..55],
        "増量時も既存 55 粒の ID・位置・回転・色は完全に不変"
    );
    assert_eq!(
        evaluate_particle_layer_at_frame(&rain_behind, 22, FPS, WIDTH, HEIGHT, 1.0),
        base_rain_eval_22,
        "別レイヤー（奥の雨）へは波及しない"
    );
    assert!(
        count_diff_pixels(&baseline_f22, &boost_f22)
            > count_diff_pixels(&baseline_f22, &base_f22) + 80,
        "後半 2.2s で粒画素が明確に増加するべき"
    );

    // 減量（1500..3000ms を 160 -> 15）
    let mut confetti_reduced = confetti_front.clone();
    confetti_reduced.density_overrides = vec![ParticleDensityOverride {
        id: "reduce_second_half".to_string(),
        start_ms: 1_500,
        end_ms: 3_000,
        density: 15,
    }];
    app.upsert_particle_layer(&project_id, confetti_reduced.clone(), "gui")
        .expect("reduce confetti second half");

    let red_f05 = render_preview_frame(&app, &project_id, 5);
    let red_f14 = render_preview_frame(&app, &project_id, 14);
    let red_f22 = render_preview_frame(&app, &project_id, 22);
    assert_eq!(count_diff_pixels(&base_f05, &red_f05), 0);
    assert_eq!(count_diff_pixels(&base_f14, &red_f14), 0);
    let reduced_eval_22 =
        evaluate_particle_layer_at_frame(&confetti_reduced, 22, FPS, WIDTH, HEIGHT, 1.0);
    assert_eq!(reduced_eval_22.len(), 15);
    assert_eq!(
        &reduced_eval_22[..15],
        &base_confetti_eval_22[..15],
        "減量時も残存 15 粒の ID・位置・回転・色は完全に不変"
    );
    assert!(
        count_diff_pixels(&baseline_f22, &red_f22) < count_diff_pixels(&baseline_f22, &base_f22)
    );

    // Undo 1 回目 -> 増量状態に完全復帰
    app.undo(&project_id, "gui").expect("undo reduce -> boost");
    assert_eq!(
        count_diff_pixels(&boost_f22, &render_preview_frame(&app, &project_id, 22)),
        0
    );

    // Undo 2 回目 -> 元の状態に完全復帰
    app.undo(&project_id, "gui").expect("undo boost -> base");
    assert_eq!(
        count_diff_pixels(&base_f05, &render_preview_frame(&app, &project_id, 5)),
        0
    );
    assert_eq!(
        count_diff_pixels(&base_f14, &render_preview_frame(&app, &project_id, 14)),
        0
    );
    assert_eq!(
        count_diff_pixels(&base_f22, &render_preview_frame(&app, &project_id, 22)),
        0
    );

    // -------------------------------------------------------------------------
    // 3b. スマートレンダーキャッシュのハッシュ無効化 & seg_start_ms > 0 位相・区間一致
    // -------------------------------------------------------------------------
    let seq_before_cache = app.get_timeline(&project_id).unwrap();
    let plan_base = PreviewCachePlanner::build_plan(
        &seq_before_cache,
        WIDTH,
        HEIGHT,
        Some("#121826"),
        2_000,
        &Default::default(),
        |_| PreviewCacheSegmentState::Pending,
    );
    let base_seg1_hash = plan_base.segments[1].hash.clone();

    let mut boosted_for_cache = confetti_front.clone();
    boosted_for_cache.density_overrides = vec![ParticleDensityOverride {
        id: "cache_boost".to_string(),
        start_ms: 2_000,
        end_ms: 3_000,
        density: 120,
    }];
    app.upsert_particle_layer(&project_id, boosted_for_cache.clone(), "gui")
        .unwrap();
    let seq_after_cache = app.get_timeline(&project_id).unwrap();
    let plan_boosted = PreviewCachePlanner::build_plan(
        &seq_after_cache,
        WIDTH,
        HEIGHT,
        Some("#121826"),
        2_000,
        &Default::default(),
        |_| PreviewCacheSegmentState::Pending,
    );
    assert_ne!(
        plan_boosted.segments[1].hash, base_seg1_hash,
        "パーティクル変更で後半セグメントのキャッシュハッシュが無効化されるべき"
    );
    assert_eq!(
        plan_boosted.segments[0].hash, plan_base.segments[0].hash,
        "変更のない前半セグメント [0..2000ms) 自体は区間外の変更でハッシュ変化しない"
    );

    // seg_start_ms = 2000ms のスライスでも t_sec 位相・density_overrides が元の 2200ms と完全一致する
    let sliced = slice_sequence_for_preview_segment(&seq_after_cache, 2_000, 3_000);
    let sliced_confetti = sliced
        .sequence
        .particle_layers
        .iter()
        .find(|p| p.id == "confetti_fg")
        .expect("sliced confetti exists");
    let expected_at_22 =
        evaluate_particle_layer_at_frame(&boosted_for_cache, 22, FPS, WIDTH, HEIGHT, 1.0);
    let sliced_frame_22 = 22u64
        - shitateya_core::features::timeline::domain::TimelineSequence::frame_index_for_time_ms(
            2_000 - sliced.local_range_start_ms,
            FPS,
        );
    let actual_sliced_22 =
        evaluate_particle_layer_at_frame(sliced_confetti, sliced_frame_22, FPS, WIDTH, HEIGHT, 1.0);
    assert_eq!(
        actual_sliced_22, expected_at_22,
        "seg_start_ms > 0 のキャッシュスライスでも粒の位置・回転・色・区間粒数が完全一致"
    );

    // 不正値拒否後に Undo スタックが壊れていないことも確認（直前の有効編集を取り消して base へ戻せる）
    let mut bad_after_cache = boosted_for_cache.clone();
    bad_after_cache.angle_deg = f64::NAN;
    assert!(app
        .upsert_particle_layer(&project_id, bad_after_cache, "gui")
        .is_err());
    app.undo(&project_id, "gui")
        .expect("undo after invalid edit should cleanly restore base");
    assert_eq!(
        count_diff_pixels(&base_f22, &render_preview_frame(&app, &project_id, 22)),
        0,
        "不正値拒否後も Undo で変更前状態へ完全復元"
    );
    // Undo 後の .sht 保存再読込 & 実 MP4 もベースラインと完全一致
    let undo_sht = work_dir.join("particles_after_undo.sht");
    let undo_sht_str = undo_sht.to_string_lossy().to_string();
    app.save_project_to_path(&project_id, &undo_sht_str)
        .expect("save undone project");
    let undo_reloaded_app = ShitateyaApp::new();
    let undo_reloaded_pid = undo_reloaded_app
        .open_project_from_path(&undo_sht_str, "gui")
        .expect("reload undone project")
        .document
        .id;
    assert_eq!(
        count_diff_pixels(
            &base_f22,
            &render_preview_frame(&undo_reloaded_app, &undo_reloaded_pid, 22)
        ),
        0
    );
    let mp4_after_undo = export_mp4(
        &undo_reloaded_app,
        &undo_reloaded_pid,
        &work_dir,
        "particles_undo.mp4",
    );
    let (undo_mp4_psnr, _) = compute_psnr_ssim(
        &extract_mp4_frame_by_index(&mp4_run1, 22),
        &extract_mp4_frame_by_index(&mp4_after_undo, 22),
    );
    assert!(
        undo_mp4_psnr >= 90.0,
        "Undo 後の実 MP4 は元の MP4 と完全一致するべき (PSNR={undo_mp4_psnr:.2}dB)"
    );

    // -------------------------------------------------------------------------
    // 4. 有効 OFF/ON、シード変更・復帰、不正値エラーと直前状態保全
    // -------------------------------------------------------------------------
    let mut off_rain = rain_behind.clone();
    off_rain.enabled = false;
    let mut off_confetti = confetti_front.clone();
    off_confetti.enabled = false;
    app.upsert_particle_layer(&project_id, off_rain, "gui")
        .unwrap();
    app.upsert_particle_layer(&project_id, off_confetti, "gui")
        .unwrap();
    assert_eq!(
        count_diff_pixels(&baseline_f15, &render_preview_frame(&app, &project_id, 15)),
        0,
        "両方 OFF で粒なし基準と差分 0"
    );
    let mp4_off = export_mp4(&app, &project_id, &work_dir, "particles_off.mp4");
    let mp4_base = {
        let b_app = ShitateyaApp::new();
        let b_pid = b_app
            .open_project_from_path(&legacy_sht_str, "gui")
            .unwrap()
            .document
            .id;
        export_mp4(&b_app, &b_pid, &work_dir, "particles_base.mp4")
    };
    let (off_psnr, _) = compute_psnr_ssim(
        &extract_mp4_frame_by_index(&mp4_off, 15),
        &extract_mp4_frame_by_index(&mp4_base, 15),
    );
    assert!(off_psnr >= 90.0, "OFF の MP4 は基準 MP4 と完全一致");

    // ON へ復帰
    app.upsert_particle_layer(&project_id, rain_behind.clone(), "gui")
        .unwrap();
    app.upsert_particle_layer(&project_id, confetti_front.clone(), "gui")
        .unwrap();
    assert_eq!(
        count_diff_pixels(&base_f22, &render_preview_frame(&app, &project_id, 22)),
        0
    );

    // シード変更→復帰
    let mut reseeded = confetti_front.clone();
    reseeded.seed = 123456;
    app.upsert_particle_layer(&project_id, reseeded, "gui")
        .unwrap();
    assert!(count_diff_pixels(&base_f22, &render_preview_frame(&app, &project_id, 22)) > 50);
    app.upsert_particle_layer(&project_id, confetti_front.clone(), "gui")
        .unwrap();
    assert_eq!(
        count_diff_pixels(&base_f22, &render_preview_frame(&app, &project_id, 22)),
        0
    );

    // 不正値拒否＋直前有効状態と Undo 履歴を壊さない
    let before_invalid = app.get_timeline(&project_id).unwrap();
    let mut bad_dur = confetti_front.clone();
    bad_dur.duration_ms = 0;
    assert!(app
        .upsert_particle_layer(&project_id, bad_dur, "gui")
        .is_err());

    let mut bad_density = confetti_front.clone();
    bad_density.density = 9999;
    assert!(app
        .upsert_particle_layer(&project_id, bad_density, "gui")
        .is_err());

    let mut bad_ov = confetti_front.clone();
    bad_ov.density_overrides = vec![ParticleDensityOverride {
        id: "bad_range".to_string(),
        start_ms: 2000,
        end_ms: 1000,
        density: 50,
    }];
    assert!(app
        .upsert_particle_layer(&project_id, bad_ov, "gui")
        .is_err());

    let mut bad_angle = confetti_front.clone();
    bad_angle.angle_deg = f64::NAN;
    assert!(app
        .upsert_particle_layer(&project_id, bad_angle, "gui")
        .is_err());

    assert_eq!(app.get_timeline(&project_id).unwrap(), before_invalid);

    let _ = fs::remove_dir_all(&work_dir);
}

#[allow(clippy::too_many_arguments)]
fn make_particle_layer(
    id: &str,
    name: &str,
    kind: ParticleKind,
    depth: ParticleLayerDepth,
    seed: u32,
    density: u32,
    angle_deg: f64,
    size_px: f64,
    color_hex: &str,
) -> ParticleLayer {
    ParticleLayer {
        id: id.to_string(),
        name: name.to_string(),
        enabled: true,
        kind,
        depth,
        start_ms: 0,
        duration_ms: DURATION_MS,
        seed,
        density,
        angle_deg,
        wind_speed: 0.0,
        size_px,
        speed: 1.0,
        opacity: 0.95,
        color_hex: color_hex.to_string(),
        density_overrides: Vec::new(),
    }
}

fn create_layered_project(
    app: &ShitateyaApp,
    name: &str,
    bg_png: &Path,
    char_png: &Path,
) -> String {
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

    let bg_clip = TimelineClip {
        id: "clip_bg".to_string(),
        name: "背景".to_string(),
        source_path: bg_png.to_string_lossy().to_string(),
        start_ms: 0,
        duration_ms: DURATION_MS,
        source_in_ms: 0,
        start_frame: Some(0),
        duration_frames: Some(30),
        source_in_frame: Some(0),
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
    };
    app.add_timeline_clip(&pid, "v1", bg_clip, ClipPlacementMode::Exact, "gui")
        .expect("add bg clip");

    let char_clip = TimelineClip {
        id: "clip_char".to_string(),
        name: "人物".to_string(),
        source_path: char_png.to_string_lossy().to_string(),
        start_ms: 0,
        duration_ms: DURATION_MS,
        source_in_ms: 0,
        start_frame: Some(0),
        duration_frames: Some(30),
        source_in_frame: Some(0),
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
    };
    app.add_timeline_clip(&pid, "v2", char_clip, ClipPlacementMode::Exact, "gui")
        .expect("add char clip");
    pid
}

fn render_preview_frame_bytes(app: &ShitateyaApp, project_id: &str, frame_index: u64) -> Vec<u8> {
    let time_ms =
        shitateya_core::features::timeline::domain::TimelineSequence::time_ms_for_frame_index(
            frame_index,
            FPS,
        );
    app.render_timeline_frame(project_id, time_ms, None)
        .expect("render preview frame")
        .bytes
}

fn render_preview_frame(app: &ShitateyaApp, project_id: &str, frame_index: u64) -> RgbaImage {
    decode_png(&render_preview_frame_bytes(app, project_id, frame_index))
}

fn decode_png(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory(bytes)
        .expect("decode PNG")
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
                include_subtitles: false,
            },
        )
        .expect("export video");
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

fn write_centered_character_png(dir: &Path, name: &str, w: u32, h: u32) -> PathBuf {
    let path = dir.join(name);
    let mut img = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
    for y in CHAR_Y0..CHAR_Y1 {
        for x in CHAR_X0..CHAR_X1 {
            img.put_pixel(x, y, Rgba([CHAR_RGB[0], CHAR_RGB[1], CHAR_RGB[2], 255]));
        }
    }
    img.save(&path).expect("save character png");
    path
}

fn count_diff_pixels(a: &RgbaImage, b: &RgbaImage) -> usize {
    assert_eq!(a.dimensions(), b.dimensions());
    a.pixels()
        .zip(b.pixels())
        .filter(|(pa, pb)| pa.0 != pb.0)
        .count()
}

fn region_diffs(base: &RgbaImage, candidate: &RgbaImage) -> (usize, usize) {
    assert_eq!(base.dimensions(), candidate.dimensions());
    let mut bg_diff = 0usize;
    let mut char_diff = 0usize;
    for (x, y, p_base) in base.enumerate_pixels() {
        let p_cand = candidate.get_pixel(x, y);
        if p_base.0 == p_cand.0 {
            continue;
        }
        let inside_char = (CHAR_X0..CHAR_X1).contains(&x) && (CHAR_Y0..CHAR_Y1).contains(&y);
        if inside_char {
            char_diff += 1;
        } else {
            bg_diff += 1;
        }
    }
    (bg_diff, char_diff)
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
