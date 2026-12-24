//! 利用者シナリオ・定量的ベンチマーク検証 (Issue #1321)
//!
//! 平面射影ホモグラフィ推定（Hartley Normalized DLT）・決定論的 RANSAC 外れ値除去・
//! Levenberg-Marquardt 非線形精密化・RGBA8 射影コーナーピンワープ＆背景合成・
//! 時間軸キーフレーム補間の 5 シナリオを実測検証する。

use shitateya_core::features::timeline::domain::{
    composite_corner_pin_rgba8, compute_reprojection_rmse, estimate_homography_dlt,
    estimate_homography_from_quad, estimate_homography_ransac, interpolate_planar_quad_keyframes,
    validate_planar_quad, warp_corner_pin_rgba8, CornerPinWarpConfig, Homography3x3,
    PlanarQuadEasing, PlanarQuadKeyframe, RansacHomographyConfig, SupersampleMode, TimelineError,
    WarpFilterMode, MAX_EDGE_FEATHER_PX, MAX_PLANAR_KEYFRAMES, MAX_PLANAR_WARP_PIXELS,
    MAX_RANSAC_CORRESPONDENCES, MAX_RANSAC_ITERATIONS, MAX_REFINE_ITERATIONS,
};

fn is_pos_zero(v: f64) -> bool {
    v.to_bits() != (-0.0f64).to_bits()
}

fn assert_matrix_no_neg_zero(h: &Homography3x3) {
    for row in &h.m {
        for &v in row {
            assert!(
                is_pos_zero(v),
                "unexpected -0.0 in homography matrix: {v:?}"
            );
        }
    }
}

fn assert_quad_no_neg_zero(q: &[[f64; 2]; 4]) {
    for pt in q {
        assert!(is_pos_zero(pt[0]), "unexpected -0.0 in quad x");
        assert!(is_pos_zero(pt[1]), "unexpected -0.0 in quad y");
    }
}

fn compute_psnr(a: &[u8], b: &[u8]) -> (f64, f64) {
    assert_eq!(a.len(), b.len());
    let mse: f64 = a
        .iter()
        .zip(b.iter())
        .map(|(&x, &y)| {
            let d = x as f64 - y as f64;
            d * d
        })
        .sum::<f64>()
        / a.len() as f64;
    if mse == 0.0 {
        (0.0, f64::INFINITY)
    } else {
        (mse, 10.0 * ((255.0f64 * 255.0) / mse).log10())
    }
}

fn make_high_freq_pattern(w: u32, h: u32) -> Vec<u8> {
    let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            let checker = ((x / 3) + (y / 3)).is_multiple_of(2);
            let r = if checker {
                (x * 255 / w.max(1)) as u8
            } else {
                255 - (y * 255 / h.max(1)) as u8
            };
            let g = if (x + y).is_multiple_of(5) {
                240
            } else {
                ((y * 210 / h.max(1)) + 20) as u8
            };
            let b = if checker { 220 } else { 35 };
            buf[idx] = r;
            buf[idx + 1] = g;
            buf[idx + 2] = b;
            buf[idx + 3] = 255;
        }
    }
    buf
}

fn make_bg_gradient(w: u32, h: u32) -> Vec<u8> {
    let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            buf[idx] = (20 + (x * 60 / w.max(1))) as u8;
            buf[idx + 1] = (30 + (y * 70 / h.max(1))) as u8;
            buf[idx + 2] = 90;
            buf[idx + 3] = 255;
        }
    }
    buf
}

fn point_in_convex_quad(px: f64, py: f64, quad: &[[f64; 2]; 4]) -> bool {
    let mut sign = 0.0f64;
    for i in 0..4 {
        let a = quad[i];
        let b = quad[(i + 1) % 4];
        let cross = (b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0]);
        if cross == 0.0 {
            continue;
        }
        if sign == 0.0 {
            sign = cross.signum();
        } else if cross.signum() != sign {
            return false;
        }
    }
    true
}

#[test]
fn s1_normalized_dlt_inverse_and_perspective_precision() {
    let src_quad = [[0.0, 0.0], [320.0, 0.0], [320.0, 180.0], [0.0, 180.0]];
    // 強い遠近台形・回転・非等方スケールを伴う目標 4 隅
    let dst_quad = [[82.5, 44.2], [436.8, 19.6], [518.4, 294.7], [24.1, 238.9]];

    let h = estimate_homography_from_quad(&src_quad, &dst_quad).expect("4pt DLT must succeed");
    assert_eq!(h.m[2][2], 1.0);
    assert!(
        h.m[2][0].abs() > 1e-6 && h.m[2][1].abs() > 1e-6,
        "perspective components must be non-zero: h20={}, h21={}",
        h.m[2][0],
        h.m[2][1]
    );
    assert_matrix_no_neg_zero(&h);

    let rmse4 = compute_reprojection_rmse(&h, &src_quad, &dst_quad).expect("rmse");
    assert!(rmse4 < 1e-6, "4pt reprojection RMSE too high: {rmse4}");

    let h_inv = h.inverse().expect("inverse must succeed");
    assert_matrix_no_neg_zero(&h_inv);
    let prod = h.mul(&h_inv).expect("mul").normalize().expect("normalize");
    let mut max_id_err = 0.0f64;
    let id = Homography3x3::identity();
    for (r_p, r_i) in prod.m.iter().zip(id.m.iter()) {
        for (&vp, &vi) in r_p.iter().zip(r_i.iter()) {
            max_id_err = max_id_err.max((vp - vi).abs());
        }
    }
    assert!(
        max_id_err < 1e-9,
        "H * H^-1 normalized max error vs I too high: {max_id_err}"
    );

    // 過剰決定ケース (N = 12)
    let mut src_12 = Vec::new();
    let mut dst_12 = Vec::new();
    for iy in 0..3 {
        for ix in 0..4 {
            let sx = 20.0 + ix as f64 * 85.0;
            let sy = 15.0 + iy as f64 * 70.0;
            src_12.push([sx, sy]);
            dst_12.push(h.transform_point(sx, sy).expect("forward transform"));
        }
    }
    let h_12 = estimate_homography_dlt(&src_12, &dst_12).expect("12pt DLT must succeed");
    let rmse12 = compute_reprojection_rmse(&h_12, &src_12, &dst_12).expect("rmse12");
    assert!(rmse12 < 1e-6, "12pt reprojection RMSE too high: {rmse12}");

    println!(
        "[S1] rmse4={rmse4:.3e}px rmse12={rmse12:.3e}px h_inv_max_err={max_id_err:.3e} h20={:.6e} h21={:.6e}",
        h.m[2][0], h.m[2][1]
    );
}

#[test]
fn s2_deterministic_ransac_outliers_lm_and_min_inliers_boundary() {
    let src_quad = [[0.0, 0.0], [400.0, 0.0], [400.0, 300.0], [0.0, 300.0]];
    let dst_quad = [[110.0, 60.0], [490.0, 35.0], [560.0, 345.0], [45.0, 290.0]];
    let h_true = estimate_homography_from_quad(&src_quad, &dst_quad).expect("true H");

    let mut src_pts = Vec::with_capacity(24);
    let mut dst_pts = Vec::with_capacity(24);
    let mut expected_inlier = Vec::with_capacity(24);
    let outlier_offsets: [(f64, f64); 8] = [
        (45.0, -52.0),
        (-95.0, 74.0),
        (130.0, 88.0),
        (-160.0, -45.0),
        (78.0, 140.0),
        (-42.0, -190.0),
        (195.0, -64.0),
        (-118.0, 155.0),
    ];

    let mut outlier_idx = 0usize;
    for i in 0..24 {
        let gx = (i % 6) as f64;
        let gy = (i / 6) as f64;
        let sx = 20.0 + gx * 72.0;
        let sy = 25.0 + gy * 80.0;
        let [mut dx, mut dy] = h_true.transform_point(sx, sy).expect("true map");
        let is_inlier = i % 3 != 2; // 16 inliers, 8 outliers (33.3%)
        if !is_inlier {
            let (ox, oy) = outlier_offsets[outlier_idx];
            dx += ox;
            dy += oy;
            outlier_idx += 1;
        }
        src_pts.push([sx, sy]);
        dst_pts.push([dx, dy]);
        expected_inlier.push(is_inlier);
    }

    let inlier_src: Vec<[f64; 2]> = src_pts
        .iter()
        .zip(expected_inlier.iter())
        .filter_map(|(&p, &ok)| ok.then_some(p))
        .collect();
    let inlier_dst: Vec<[f64; 2]> = dst_pts
        .iter()
        .zip(expected_inlier.iter())
        .filter_map(|(&p, &ok)| ok.then_some(p))
        .collect();

    let cfg = RansacHomographyConfig {
        max_iterations: 400,
        inlier_threshold_px: 2.0,
        min_inliers: 16,
        refine_iterations: 5,
        ..RansacHomographyConfig::default()
    };
    let report = estimate_homography_ransac(&src_pts, &dst_pts, &cfg).expect("RANSAC must succeed");
    assert_eq!(report.inlier_count, 16);
    assert!((report.inlier_ratio - (16.0 / 24.0)).abs() < 1e-12);
    assert_eq!(report.inlier_mask, expected_inlier);
    assert!(report.iterations_run >= 1 && report.iterations_run <= cfg.max_iterations);
    assert!(
        report.inlier_rmse_px < 1e-3,
        "RANSAC inlier RMSE too high: {}",
        report.inlier_rmse_px
    );
    assert_matrix_no_neg_zero(&report.homography);
    assert!(is_pos_zero(report.inlier_ratio));
    assert!(is_pos_zero(report.inlier_rmse_px));

    // 素の DLT との定量比較
    let plain_dlt = estimate_homography_dlt(&src_pts, &dst_pts).expect("plain DLT");
    let plain_dlt_inlier_rmse =
        compute_reprojection_rmse(&plain_dlt, &inlier_src, &inlier_dst).expect("plain RMSE");
    assert!(
        report.inlier_rmse_px < plain_dlt_inlier_rmse * 0.01,
        "RANSAC ({:.3e}) must be < 1% of plain DLT ({:.3e})",
        report.inlier_rmse_px,
        plain_dlt_inlier_rmse
    );

    // min_inliers 境界検証 (16 OK / 17 Err)
    let cfg_too_high = RansacHomographyConfig {
        min_inliers: 17,
        ..cfg
    };
    assert!(matches!(
        estimate_homography_ransac(&src_pts, &dst_pts, &cfg_too_high),
        Err(TimelineError::InvalidSpec(_))
    ));

    // 微小ノイズ (±0.35 px) 下で LM 精密化 (refine=0 vs refine=5) の単調非増加を確認
    let mut noisy_dst = dst_pts.clone();
    for (i, (pt, &is_in)) in noisy_dst.iter_mut().zip(expected_inlier.iter()).enumerate() {
        if is_in {
            let phase = i as f64 * 1.73205;
            pt[0] += 0.35 * phase.sin();
            pt[1] += 0.35 * (phase * 1.31).cos();
        }
    }
    let cfg_no_lm = RansacHomographyConfig {
        max_iterations: 400,
        inlier_threshold_px: 2.0,
        min_inliers: 16,
        refine_iterations: 0,
        ..RansacHomographyConfig::default()
    };
    let cfg_lm = RansacHomographyConfig {
        refine_iterations: 5,
        ..cfg_no_lm
    };
    let rep_no_lm = estimate_homography_ransac(&src_pts, &noisy_dst, &cfg_no_lm).expect("no LM");
    let rep_lm = estimate_homography_ransac(&src_pts, &noisy_dst, &cfg_lm).expect("with LM");
    assert_eq!(rep_no_lm.inlier_count, 16);
    assert_eq!(rep_lm.inlier_count, 16);
    assert!(
        rep_lm.inlier_rmse_px < rep_no_lm.inlier_rmse_px,
        "LM refinement must strictly improve noisy RMSE: lm={} vs no_lm={}",
        rep_lm.inlier_rmse_px,
        rep_no_lm.inlier_rmse_px
    );

    // 消失線が原点 (0,0) と四角形の間を通る 1080p 右側看板の回帰（順方向 RANSAC + 逆方向 DLT/RMSE/RANSAC）
    let h_billboard =
        Homography3x3::from_rows([[-0.2, 0.0, 1200.0], [-0.2, 1.0, 200.0], [-0.001, 0.0, 1.0]])
            .expect("billboard H");
    let mut bb_src = Vec::with_capacity(16);
    let mut bb_dst = Vec::with_capacity(16);
    for iy in 0..4 {
        for ix in 0..4 {
            let sx = ix as f64 * (400.0 / 3.0);
            let sy = iy as f64 * 100.0;
            bb_src.push([sx, sy]);
            bb_dst.push(h_billboard.transform_point(sx, sy).expect("bb fwd"));
        }
    }
    let bb_cfg = RansacHomographyConfig {
        max_iterations: 200,
        inlier_threshold_px: 1.0,
        min_inliers: 16,
        refine_iterations: 5,
        ..RansacHomographyConfig::default()
    };
    let bb_fwd_rep =
        estimate_homography_ransac(&bb_src, &bb_dst, &bb_cfg).expect("billboard fwd RANSAC");
    assert_eq!(bb_fwd_rep.inlier_count, 16);
    assert!(bb_fwd_rep.inlier_rmse_px < 1e-6);

    // 逆方向（1080p 右側看板 -> 正面矩形）：m[2][2] が負でも全 src 点で w > 0 を維持
    let bb_rect_h = estimate_homography_dlt(&bb_dst, &bb_src).expect("billboard rectify DLT");
    let bb_rect_rmse = compute_reprojection_rmse(&bb_rect_h, &bb_dst, &bb_src).expect("rect rmse");
    assert!(
        bb_rect_rmse < 1e-6,
        "billboard rectify RMSE too high: {bb_rect_rmse}"
    );
    let bb_rev_rep =
        estimate_homography_ransac(&bb_dst, &bb_src, &bb_cfg).expect("billboard rev RANSAC");
    assert_eq!(bb_rev_rep.inlier_count, 16);
    assert!(bb_rev_rep.inlier_rmse_px < 1e-6);

    // 過剰決定 N=64 Jacobi 収束回帰
    let mut big_src = Vec::with_capacity(64);
    let mut big_dst = Vec::with_capacity(64);
    for iy in 0..8 {
        for ix in 0..8 {
            let sx = 10.0 + ix as f64 * 52.0;
            let sy = 12.0 + iy as f64 * 38.0;
            big_src.push([sx, sy]);
            big_dst.push(h_billboard.transform_point(sx, sy).expect("big fwd"));
        }
    }
    let h_big = estimate_homography_dlt(&big_src, &big_dst).expect("64pt DLT");
    let rmse_big = compute_reprojection_rmse(&h_big, &big_src, &big_dst).expect("64pt rmse");
    assert!(rmse_big < 1e-6, "64pt Jacobi RMSE too high: {rmse_big}");

    println!(
        "[S2] inliers={}/24 iters={} ransac_rmse={:.3e}px plain_dlt_rmse={:.3}px noisy_no_lm={:.6}px noisy_lm={:.6}px bb_rmse={:.3e}px",
        report.inlier_count,
        report.iterations_run,
        report.inlier_rmse_px,
        plain_dlt_inlier_rmse,
        rep_no_lm.inlier_rmse_px,
        rep_lm.inlier_rmse_px,
        bb_rect_rmse
    );
}

#[test]
fn s3_corner_pin_warp_composite_filters_feather_opacity_and_straight_alpha() {
    let w = 64u32;
    let h = 48u32;
    let src = make_high_freq_pattern(w, h);
    let identity_quad = [
        [0.0, 0.0],
        [w as f64, 0.0],
        [w as f64, h as f64],
        [0.0, h as f64],
    ];

    // (a) 等倍ワープのビット完全一致 (PSNR = ∞)
    let cfg_id_bilin = CornerPinWarpConfig {
        filter: WarpFilterMode::Bilinear,
        supersample: SupersampleMode::None,
        edge_feather_px: 0.0,
        opacity: 1.0,
    };
    let warped_id_bilin =
        warp_corner_pin_rgba8(&src, w, h, w, h, identity_quad, &cfg_id_bilin).expect("id bilin");
    let (mse_id, psnr_id) = compute_psnr(&src, &warped_id_bilin);
    assert_eq!(
        warped_id_bilin, src,
        "identity bilinear warp must be bit-exact"
    );
    assert_eq!(mse_id, 0.0);
    assert!(psnr_id.is_infinite());

    let cfg_id_bicubic = CornerPinWarpConfig {
        filter: WarpFilterMode::BicubicCatmullRom,
        ..cfg_id_bilin
    };
    let warped_id_bicubic = warp_corner_pin_rgba8(&src, w, h, w, h, identity_quad, &cfg_id_bicubic)
        .expect("id bicubic");
    assert_eq!(
        warped_id_bicubic, src,
        "identity bicubic warp must be bit-exact"
    );

    // (b) 斜め遠近看板への合成（フェザーあり/なし双方で四角形外が背景と完全一致）
    let bg_w = 160u32;
    let bg_h = 120u32;
    let bg = make_bg_gradient(bg_w, bg_h);
    let persp_quad = [[32.0, 22.0], [126.0, 14.0], [142.0, 96.0], [18.0, 88.0]];

    for feather in [0.0, 6.0] {
        let cfg = CornerPinWarpConfig {
            filter: WarpFilterMode::Bilinear,
            supersample: SupersampleMode::None,
            edge_feather_px: feather,
            opacity: 1.0,
        };
        let comp = composite_corner_pin_rgba8(&bg, bg_w, bg_h, &src, w, h, persp_quad, &cfg)
            .expect("comp");
        let mut outside_checked = 0usize;
        for y in 0..bg_h {
            for x in 0..bg_w {
                let px = x as f64 + 0.5;
                let py = y as f64 + 0.5;
                if !point_in_convex_quad(px, py, &persp_quad) {
                    let idx = ((y * bg_w + x) * 4) as usize;
                    assert_eq!(
                        &comp[idx..idx + 4],
                        &bg[idx..idx + 4],
                        "pixel ({x},{y}) outside quad leaked with feather={feather}"
                    );
                    outside_checked += 1;
                }
            }
        }
        assert!(outside_checked > 5000);
        // 内側中心付近の画素が背景とは異なり前景になっていること
        let cidx = ((55 * bg_w + 80) * 4) as usize;
        assert_ne!(&comp[cidx..cidx + 4], &bg[cidx..cidx + 4]);
    }

    // (c) Bilinear vs BicubicCatmullRom / None vs Ssaa2x2 実差分
    let cfg_bi = CornerPinWarpConfig {
        filter: WarpFilterMode::Bilinear,
        supersample: SupersampleMode::None,
        edge_feather_px: 0.0,
        opacity: 1.0,
    };
    let cfg_bc = CornerPinWarpConfig {
        filter: WarpFilterMode::BicubicCatmullRom,
        ..cfg_bi
    };
    let cfg_ssaa = CornerPinWarpConfig {
        supersample: SupersampleMode::Ssaa2x2,
        ..cfg_bi
    };
    let out_bi = warp_corner_pin_rgba8(&src, w, h, bg_w, bg_h, persp_quad, &cfg_bi).expect("bi");
    let out_bc = warp_corner_pin_rgba8(&src, w, h, bg_w, bg_h, persp_quad, &cfg_bc).expect("bc");
    let out_ss =
        warp_corner_pin_rgba8(&src, w, h, bg_w, bg_h, persp_quad, &cfg_ssaa).expect("ssaa");
    let diff_bi_bc = out_bi
        .iter()
        .zip(out_bc.iter())
        .filter(|(&a, &b)| a != b)
        .count();
    let diff_bi_ss = out_bi
        .iter()
        .zip(out_ss.iter())
        .filter(|(&a, &b)| a != b)
        .count();
    assert!(
        diff_bi_bc > 100,
        "bilinear vs bicubic must differ on high-freq perspective"
    );
    assert!(
        diff_bi_ss > 100,
        "none vs Ssaa2x2 must differ on high-freq perspective"
    );

    // (d) opacity = 0.0 / 0.5 / edge_feather_px 単調減衰
    let solid_fg = [240u8, 40, 20, 255].repeat((w * h) as usize);
    let solid_bg = [20u8, 40, 220, 255].repeat((bg_w * bg_h) as usize);
    let rect_quad = [[20.0, 20.0], [100.0, 20.0], [100.0, 80.0], [20.0, 80.0]];

    let comp_op0 = composite_corner_pin_rgba8(
        &solid_bg,
        bg_w,
        bg_h,
        &solid_fg,
        w,
        h,
        rect_quad,
        &CornerPinWarpConfig {
            opacity: 0.0,
            ..cfg_bi
        },
    )
    .expect("opacity 0");
    assert_eq!(
        comp_op0, solid_bg,
        "opacity 0 must match background bit-for-bit"
    );

    let comp_op50 = composite_corner_pin_rgba8(
        &solid_bg,
        bg_w,
        bg_h,
        &solid_fg,
        w,
        h,
        rect_quad,
        &CornerPinWarpConfig {
            opacity: 0.5,
            ..cfg_bi
        },
    )
    .expect("opacity 0.5");
    let mid_idx = ((50 * bg_w + 60) * 4) as usize;
    assert!((comp_op50[mid_idx] as i32 - 130).abs() <= 2);
    assert!((comp_op50[mid_idx + 2] as i32 - 120).abs() <= 2);

    let comp_feather = composite_corner_pin_rgba8(
        &solid_bg,
        bg_w,
        bg_h,
        &solid_fg,
        w,
        h,
        rect_quad,
        &CornerPinWarpConfig {
            edge_feather_px: 10.0,
            ..cfg_bi
        },
    )
    .expect("feather 10");
    let mut prev_r = 0u8;
    for dx in 0..12u32 {
        let idx = ((50 * bg_w + (20 + dx)) * 4) as usize;
        let r = comp_feather[idx];
        assert!(
            r >= prev_r,
            "feather must increase monotonically inward: dx={dx} r={r} prev={prev_r}"
        );
        prev_r = r;
    }

    // (e) Straight Alpha 隠し RGB 完全非漏洩 (全フィルタ/SSAA/フェザー/背景側) + Catmull-Rom 境界安全
    let make_hidden_rgb_src = |hr: u8, hg: u8, hb: u8| -> Vec<u8> {
        let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
        for y in 0..h {
            for x in 0..w {
                let idx = ((y * w + x) * 4) as usize;
                if (12..52).contains(&x) && (10..38).contains(&y) {
                    buf[idx] = 200;
                    buf[idx + 1] = 180;
                    buf[idx + 2] = 60;
                    buf[idx + 3] = 255;
                } else {
                    buf[idx] = hr;
                    buf[idx + 1] = hg;
                    buf[idx + 2] = hb;
                    buf[idx + 3] = 0;
                }
            }
        }
        buf
    };
    let fg_r = make_hidden_rgb_src(255, 0, 0);
    let fg_g = make_hidden_rgb_src(0, 255, 0);
    let bg_hidden_r = [255u8, 0, 0, 0].repeat((bg_w * bg_h) as usize);
    let bg_hidden_g = [0u8, 255, 0, 0].repeat((bg_w * bg_h) as usize);

    for cfg in [
        CornerPinWarpConfig {
            filter: WarpFilterMode::Bilinear,
            supersample: SupersampleMode::None,
            edge_feather_px: 0.0,
            opacity: 1.0,
        },
        CornerPinWarpConfig {
            filter: WarpFilterMode::BicubicCatmullRom,
            supersample: SupersampleMode::None,
            edge_feather_px: 0.0,
            opacity: 1.0,
        },
        CornerPinWarpConfig {
            filter: WarpFilterMode::BicubicCatmullRom,
            supersample: SupersampleMode::Ssaa2x2,
            edge_feather_px: 4.0,
            opacity: 0.85,
        },
    ] {
        let wr = warp_corner_pin_rgba8(&fg_r, w, h, bg_w, bg_h, persp_quad, &cfg).expect("wr");
        let wg = warp_corner_pin_rgba8(&fg_g, w, h, bg_w, bg_h, persp_quad, &cfg).expect("wg");
        assert_eq!(wr, wg, "hidden source RGB leaked in warp for {cfg:?}");
        for px in wr.as_chunks::<4>().0 {
            if px[3] == 0 {
                assert_eq!(px, &[0, 0, 0, 0], "non-zero RGB on alpha==0 warp output");
            }
        }

        let cr =
            composite_corner_pin_rgba8(&bg_hidden_r, bg_w, bg_h, &fg_r, w, h, persp_quad, &cfg)
                .expect("cr");
        let cg =
            composite_corner_pin_rgba8(&bg_hidden_g, bg_w, bg_h, &fg_g, w, h, persp_quad, &cfg)
                .expect("cg");
        for y in 0..bg_h {
            for x in 0..bg_w {
                if point_in_convex_quad(x as f64 + 0.5, y as f64 + 0.5, &persp_quad) {
                    let idx = ((y * bg_w + x) * 4) as usize;
                    assert_eq!(
                        &cr[idx..idx + 4],
                        &cg[idx..idx + 4],
                        "hidden RGB leaked in composite at ({x},{y}) for {cfg:?}"
                    );
                    if cr[idx + 3] == 0 {
                        assert_eq!(&cr[idx..idx + 4], &[0, 0, 0, 0]);
                    }
                }
            }
        }
    }

    println!(
        "[S3] id_mse={mse_id} id_psnr={psnr_id} diff_bi_bc={diff_bi_bc} diff_bi_ss={diff_bi_ss} feather_inward_max_r={prev_r}"
    );
}

#[test]
fn s4_temporal_quad_keyframe_interpolation() {
    let q0 = [[0.0, 0.0], [100.0, 0.0], [100.0, 80.0], [0.0, 80.0]];
    let q1 = [[100.0, 20.0], [220.0, 20.0], [210.0, 120.0], [90.0, 100.0]];
    let q2 = [[200.0, 0.0], [340.0, 10.0], [330.0, 110.0], [190.0, 90.0]];

    // クランプと単一キーフレーム
    let single = [PlanarQuadKeyframe {
        time_ms: 500.0,
        corners: q0,
        easing: PlanarQuadEasing::Linear,
    }];
    assert_eq!(
        interpolate_planar_quad_keyframes(&single, -100.0).expect("single before"),
        q0
    );
    assert_eq!(
        interpolate_planar_quad_keyframes(&single, 9999.0).expect("single after"),
        q0
    );

    // Linear / EaseInOut / CubicHermite
    let kfs_linear = [
        PlanarQuadKeyframe {
            time_ms: 0.0,
            corners: q0,
            easing: PlanarQuadEasing::Linear,
        },
        PlanarQuadKeyframe {
            time_ms: 1000.0,
            corners: q1,
            easing: PlanarQuadEasing::EaseInOut,
        },
        PlanarQuadKeyframe {
            time_ms: 2000.0,
            corners: q2,
            easing: PlanarQuadEasing::Linear,
        },
    ];
    assert_eq!(
        interpolate_planar_quad_keyframes(&kfs_linear, -50.0).expect("clamp start"),
        q0
    );
    assert_eq!(
        interpolate_planar_quad_keyframes(&kfs_linear, 2500.0).expect("clamp end"),
        q2
    );

    let lin_25 = interpolate_planar_quad_keyframes(&kfs_linear, 250.0).expect("lin 0.25");
    assert!((lin_25[0][0] - 25.0).abs() < 1e-9);
    validate_planar_quad(&lin_25).expect("convex");

    let ease_25 = interpolate_planar_quad_keyframes(&kfs_linear, 1250.0).expect("ease 0.25");
    let ease_75 = interpolate_planar_quad_keyframes(&kfs_linear, 1750.0).expect("ease 0.75");
    let expected_s25 = 3.0 * 0.25f64 * 0.25 - 2.0 * 0.25f64 * 0.25 * 0.25;
    let expected_s75 = 3.0 * 0.75f64 * 0.75 - 2.0 * 0.75f64 * 0.75 * 0.75;
    assert!((ease_25[0][0] - (100.0 + 100.0 * expected_s25)).abs() < 1e-9);
    assert!((ease_75[0][0] - (100.0 + 100.0 * expected_s75)).abs() < 1e-9);
    validate_planar_quad(&ease_25).expect("convex");
    validate_planar_quad(&ease_75).expect("convex");

    let kfs_hermite = [
        PlanarQuadKeyframe {
            time_ms: 0.0,
            corners: q0,
            easing: PlanarQuadEasing::CubicHermite,
        },
        PlanarQuadKeyframe {
            time_ms: 1000.0,
            corners: q1,
            easing: PlanarQuadEasing::CubicHermite,
        },
        PlanarQuadKeyframe {
            time_ms: 2000.0,
            corners: q2,
            easing: PlanarQuadEasing::CubicHermite,
        },
    ];
    for t in [250.0, 500.0, 750.0, 1250.0, 1500.0, 1750.0] {
        let q = interpolate_planar_quad_keyframes(&kfs_hermite, t).expect("hermite");
        assert_quad_no_neg_zero(&q);
        validate_planar_quad(&q).expect("hermite convex");
    }

    // 180度反転で途中凸性・面積が崩壊する遷移の拒否
    let q_rot0 = [[0.0, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0]];
    let q_rot180 = [[100.0, 100.0], [0.0, 100.0], [0.0, 0.0], [100.0, 0.0]];
    let kfs_collapse = [
        PlanarQuadKeyframe {
            time_ms: 0.0,
            corners: q_rot0,
            easing: PlanarQuadEasing::Linear,
        },
        PlanarQuadKeyframe {
            time_ms: 1000.0,
            corners: q_rot180,
            easing: PlanarQuadEasing::Linear,
        },
    ];
    assert!(matches!(
        interpolate_planar_quad_keyframes(&kfs_collapse, 500.0),
        Err(TimelineError::InvalidSpec(_))
    ));

    // 異常キーフレーム拒否（空・重複時刻・逆順・非有限・上限超過）
    assert!(matches!(
        interpolate_planar_quad_keyframes(&[], 0.0),
        Err(TimelineError::InvalidSpec(_))
    ));
    let kfs_dup = [
        PlanarQuadKeyframe {
            time_ms: 100.0,
            corners: q0,
            easing: PlanarQuadEasing::Linear,
        },
        PlanarQuadKeyframe {
            time_ms: 100.0,
            corners: q1,
            easing: PlanarQuadEasing::Linear,
        },
    ];
    assert!(matches!(
        interpolate_planar_quad_keyframes(&kfs_dup, 100.0),
        Err(TimelineError::InvalidSpec(_))
    ));
    let kfs_nonmono = [
        PlanarQuadKeyframe {
            time_ms: 200.0,
            corners: q0,
            easing: PlanarQuadEasing::Linear,
        },
        PlanarQuadKeyframe {
            time_ms: 100.0,
            corners: q1,
            easing: PlanarQuadEasing::Linear,
        },
    ];
    assert!(matches!(
        interpolate_planar_quad_keyframes(&kfs_nonmono, 150.0),
        Err(TimelineError::InvalidSpec(_))
    ));
    assert!(matches!(
        interpolate_planar_quad_keyframes(&kfs_linear, f64::NAN),
        Err(TimelineError::InvalidSpec(_))
    ));
    let too_many: Vec<PlanarQuadKeyframe> = (0..=MAX_PLANAR_KEYFRAMES)
        .map(|i| PlanarQuadKeyframe {
            time_ms: i as f64,
            corners: q0,
            easing: PlanarQuadEasing::Linear,
        })
        .collect();
    assert!(matches!(
        interpolate_planar_quad_keyframes(&too_many, 0.0),
        Err(TimelineError::InvalidSpec(_))
    ));

    println!(
        "[S4] lin25_x={:.3} ease25_x={:.3} ease75_x={:.3} collapse_rejected=true",
        lin_25[0][0], ease_25[0][0], ease_75[0][0]
    );
}

#[test]
fn s5_invalid_inputs_oom_guards_negative_zero_and_determinism() {
    // 凹四角形・自己交差(蝶ネクタイ)・3点共線・極小面積
    let concave = [[0.0, 0.0], [100.0, 0.0], [40.0, 40.0], [0.0, 100.0]];
    let bowtie = [[0.0, 0.0], [100.0, 100.0], [100.0, 0.0], [0.0, 100.0]];
    let collinear = [[0.0, 0.0], [50.0, 0.0], [100.0, 0.0], [50.0, 80.0]];
    let tiny = [[0.0, 0.0], [1e-3, 0.0], [1e-3, 1e-3], [0.0, 1e-3]];
    for bad in [concave, bowtie, collinear, tiny] {
        assert!(matches!(
            validate_planar_quad(&bad),
            Err(TimelineError::InvalidSpec(_))
        ));
    }

    // 非有限座標 (NaN / -NaN / ±Inf)
    for bad_val in [f64::NAN, -f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let q_bad = [[bad_val, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
        assert!(validate_planar_quad(&q_bad).is_err());
        assert!(
            Homography3x3::from_rows([[bad_val, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]])
                .is_err()
        );
    }

    // 特異行列 inverse / normalize と transform_point w==0, 0<w<=1e-12, w<0 ガード
    let singular =
        Homography3x3::from_rows([[1.0, 2.0, 0.0], [2.0, 4.0, 0.0], [0.0, 0.0, 1.0]]).unwrap();
    assert!(singular.inverse().is_err());

    let tiny_h22 =
        Homography3x3::from_rows([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1e-13]]).unwrap();
    assert!(tiny_h22.normalize().is_err());

    let h_proj =
        Homography3x3::from_rows([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [1.0, 0.0, 1.0]]).unwrap();
    assert!(h_proj.transform_point(-1.0, 0.0).is_err()); // w == 0.0
    assert!(h_proj.transform_point(-1.0 + 1e-13, 0.0).is_err()); // 0 < w <= 1e-12
    assert!(h_proj.transform_point(-2.0, 0.0).is_err()); // w < 0.0

    // -0.0 正規化確認
    let h_neg0 =
        Homography3x3::from_rows([[1.0, -0.0, -0.0], [-0.0, 1.0, -0.0], [-0.0, -0.0, 1.0]])
            .unwrap();
    assert_matrix_no_neg_zero(&h_neg0);
    let tp = h_neg0.transform_point(-0.0, -0.0).unwrap();
    assert!(is_pos_zero(tp[0]) && is_pos_zero(tp[1]));

    // |inv[2][2]| <= 1e-12 保持の回帰 + determinant -0.0 正規化
    let zero_cof =
        Homography3x3::from_rows([[0.0, 1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]]).unwrap();
    let zero_cof_inv = zero_cof.inverse().expect("valid inverse");
    assert_matrix_no_neg_zero(&zero_cof_inv);
    let neg_zero_det =
        Homography3x3::from_rows([[-0.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]).unwrap();
    assert!(is_pos_zero(neg_zero_det.determinant()));
    let h_inv_zero22 =
        Homography3x3::from_rows([[1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.0, 1.0, 0.0]]).unwrap();
    let inv_zero22 = h_inv_zero22
        .inverse()
        .expect("|inv[2][2]| == 0 must be preserved");
    assert_eq!(inv_zero22.m[2][2], 0.0);
    assert_matrix_no_neg_zero(&inv_zero22);

    // 画素予算超過・乗算オーバーフロー (バッファ長不一致より先に拒否)
    let cfg = CornerPinWarpConfig::default();
    let valid_quad = [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
    let dummy = [0u8; 4];
    for (sw, sh) in [(4096u32, 4097u32), (65536u32, 65536u32), (u32::MAX, 2u32)] {
        let err = warp_corner_pin_rgba8(&dummy, sw, sh, 8, 8, valid_quad, &cfg)
            .expect_err("must reject src budget/overflow");
        let msg = err.to_string().to_lowercase();
        assert!(
            msg.contains("budget") || msg.contains("overflow") || msg.contains("pixel"),
            "expected budget/overflow error, got: {msg}"
        );
        let err_dst = warp_corner_pin_rgba8(&[0u8; 16], 2, 2, sw, sh, valid_quad, &cfg)
            .expect_err("must reject dst budget/overflow");
        let msg_d = err_dst.to_string().to_lowercase();
        assert!(
            msg_d.contains("budget") || msg_d.contains("overflow") || msg_d.contains("pixel"),
            "expected dst budget/overflow error, got: {msg_d}"
        );
        let err_bg = composite_corner_pin_rgba8(&dummy, sw, sh, &[0u8; 16], 2, 2, valid_quad, &cfg)
            .expect_err("must reject bg budget/overflow");
        let msg_b = err_bg.to_string().to_lowercase();
        assert!(
            msg_b.contains("budget") || msg_b.contains("overflow") || msg_b.contains("pixel"),
            "expected bg budget/overflow error, got: {msg_b}"
        );
    }
    assert_eq!(MAX_PLANAR_WARP_PIXELS, 16_777_216);

    // バッファ長不一致・空寸法・設定値境界
    assert!(warp_corner_pin_rgba8(&dummy, 0, 4, 4, 4, valid_quad, &cfg).is_err());
    assert!(warp_corner_pin_rgba8(&dummy, 4, 4, 4, 4, valid_quad, &cfg).is_err());
    for bad_feather in [
        -0.1,
        MAX_EDGE_FEATHER_PX + 0.1,
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
    ] {
        let bad_cfg = CornerPinWarpConfig {
            edge_feather_px: bad_feather,
            ..cfg
        };
        assert!(bad_cfg.validate().is_err());
    }
    for bad_opacity in [-0.01, 1.01, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let bad_cfg = CornerPinWarpConfig {
            opacity: bad_opacity,
            ..cfg
        };
        assert!(bad_cfg.validate().is_err());
    }

    // RANSAC 定数上限超過
    let q_src = [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
    let q_dst = [[1.0, 1.0], [12.0, 0.5], [13.0, 12.0], [0.5, 11.0]];
    assert!(estimate_homography_ransac(
        &q_src,
        &q_dst,
        &RansacHomographyConfig {
            max_iterations: MAX_RANSAC_ITERATIONS + 1,
            ..RansacHomographyConfig::default()
        }
    )
    .is_err());
    assert!(estimate_homography_ransac(
        &q_src,
        &q_dst,
        &RansacHomographyConfig {
            refine_iterations: MAX_REFINE_ITERATIONS + 1,
            ..RansacHomographyConfig::default()
        }
    )
    .is_err());
    let huge_pts = vec![[0.0, 0.0]; MAX_RANSAC_CORRESPONDENCES + 1];
    assert!(
        estimate_homography_ransac(&huge_pts, &huge_pts, &RansacHomographyConfig::default())
            .is_err()
    );

    // 同一入力 2 回実行の to_bits() 完全決定論性
    let r_cfg = RansacHomographyConfig {
        max_iterations: 200,
        inlier_threshold_px: 1.5,
        min_inliers: 4,
        refine_iterations: 5,
        ..RansacHomographyConfig::default()
    };
    let h1 = estimate_homography_from_quad(&q_src, &q_dst).unwrap();
    let h2 = estimate_homography_from_quad(&q_src, &q_dst).unwrap();
    for (r1, r2) in h1.m.iter().zip(h2.m.iter()) {
        for (&a, &b) in r1.iter().zip(r2.iter()) {
            assert_eq!(a.to_bits(), b.to_bits());
        }
    }
    let rr1 = estimate_homography_ransac(&q_src, &q_dst, &r_cfg).unwrap();
    let rr2 = estimate_homography_ransac(&q_src, &q_dst, &r_cfg).unwrap();
    assert_eq!(rr1.inlier_mask, rr2.inlier_mask);
    assert_eq!(rr1.inlier_rmse_px.to_bits(), rr2.inlier_rmse_px.to_bits());
    assert_eq!(rr1.inlier_ratio.to_bits(), rr2.inlier_ratio.to_bits());
    for (r1, r2) in rr1.homography.m.iter().zip(rr2.homography.m.iter()) {
        for (&a, &b) in r1.iter().zip(r2.iter()) {
            assert_eq!(a.to_bits(), b.to_bits());
        }
    }

    let img = make_high_freq_pattern(16, 16);
    let w1 = warp_corner_pin_rgba8(&img, 16, 16, 24, 24, q_dst, &cfg).unwrap();
    let w2 = warp_corner_pin_rgba8(&img, 16, 16, 24, 24, q_dst, &cfg).unwrap();
    assert_eq!(w1, w2);

    println!("[S5] all guards, budget checks, -0.0 checks, and to_bits() determinism PASSED");
}
