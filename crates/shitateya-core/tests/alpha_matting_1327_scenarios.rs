//! 利用者シナリオ検証テスト: 色ガイド付き高速エッジ保持アルファミッティング・
//! 前景境界色かぶり除去・別背景合成エンジン（Issue #1327）。

use shitateya_core::features::render::domain::{
    composite_matted_foreground_rgba8, extract_guided_alpha_matte, AlphaMattingConfig, RenderError,
    MAX_ALPHA_MATTING_PIXELS, TRIMAP_BACKGROUND, TRIMAP_FOREGROUND, TRIMAP_UNKNOWN,
};

#[derive(Clone)]
struct SyntheticMatteScene {
    width: u32,
    height: u32,
    image_rgba8: Vec<u8>,
    trimap: Vec<u8>,
    gt_alpha: Vec<u8>,
    gt_fg_rgb: Vec<[u8; 3]>,
}

fn clamp_u8(v: f64) -> u8 {
    v.round().clamp(0.0, 255.0) as u8
}

/// Deterministic hair-like strands + feathered curved edge over a solid background.
fn build_hair_strand_scene(width: u32, height: u32, bg_rgb: [u8; 3]) -> SyntheticMatteScene {
    let w = width as usize;
    let h = height as usize;
    let n = w * h;
    let mut image_rgba8 = Vec::with_capacity(n * 4);
    let mut trimap = Vec::with_capacity(n);
    let mut gt_alpha = Vec::with_capacity(n);
    let mut gt_fg_rgb = Vec::with_capacity(n);

    for y in 0..h {
        let yn = y as f64 / (h - 1).max(1) as f64;
        // Smooth curved body boundary between left foreground and right background.
        let base_edge = w as f64 * (0.40 + 0.08 * (yn * 2.0 - 1.0));
        for x in 0..w {
            let xf = x as f64;
            let body_dist = xf - base_edge;
            // Soft feathered transition over ~10 pixels.
            let body_alpha = (0.5 - body_dist / 10.0).clamp(0.0, 1.0);

            // Thin diagonal hair-like strands extending into the unknown band.
            let mut strand_alpha = 0.0_f64;
            for k in 0..5 {
                let phase = (k as f64 - 2.0) * 0.17;
                let center_y =
                    (0.2 + k as f64 * 0.15) * h as f64 + (xf - base_edge) * (0.35 + phase);
                let dy = (y as f64 - center_y).abs();
                let reach = if (-2.0..=22.0).contains(&body_dist) {
                    1.0 - (body_dist.max(0.0) / 24.0)
                } else {
                    0.0
                };
                let wisp = (1.0 - dy / 2.2).clamp(0.0, 1.0) * reach * 0.85;
                if wisp > strand_alpha {
                    strand_alpha = wisp;
                }
            }

            let alpha_f = body_alpha.max(strand_alpha).clamp(0.0, 1.0);

            // Warm auburn/chestnut hair-like foreground color with subtle shading.
            let fg_r = 165.0 + 35.0 * (1.0 - yn);
            let fg_g = 68.0 + 22.0 * (x as f64 / w as f64).min(1.0);
            let fg_b = 46.0 + 18.0 * yn;
            let fg = [clamp_u8(fg_r), clamp_u8(fg_g), clamp_u8(fg_b)];

            let out_r = clamp_u8(fg[0] as f64 * alpha_f + bg_rgb[0] as f64 * (1.0 - alpha_f));
            let out_g = clamp_u8(fg[1] as f64 * alpha_f + bg_rgb[1] as f64 * (1.0 - alpha_f));
            let out_b = clamp_u8(fg[2] as f64 * alpha_f + bg_rgb[2] as f64 * (1.0 - alpha_f));

            image_rgba8.extend_from_slice(&[out_r, out_g, out_b, 255]);
            gt_fg_rgb.push(fg);

            // Definite foreground well left of edge, definite background well right of strands.
            let tri = if xf < base_edge - 10.0 {
                TRIMAP_FOREGROUND
            } else if xf > base_edge + 26.0 {
                TRIMAP_BACKGROUND
            } else {
                TRIMAP_UNKNOWN
            };
            trimap.push(tri);

            // Snap ground truth inside definite zones so hard constraints match GT.
            let gt_a = match tri {
                TRIMAP_FOREGROUND => 255,
                TRIMAP_BACKGROUND => 0,
                _ => clamp_u8(alpha_f * 255.0),
            };
            gt_alpha.push(gt_a);
        }
    }

    SyntheticMatteScene {
        width,
        height,
        image_rgba8,
        trimap,
        gt_alpha,
        gt_fg_rgb,
    }
}

fn global_color_nn_binary_baseline(scene: &SyntheticMatteScene) -> Vec<u8> {
    let mut fg_sum = [0.0_f64; 3];
    let mut fg_cnt = 0.0_f64;
    let mut bg_sum = [0.0_f64; 3];
    let mut bg_cnt = 0.0_f64;

    for (i, &t) in scene.trimap.iter().enumerate() {
        let px = &scene.image_rgba8[i * 4..i * 4 + 4];
        if t == TRIMAP_FOREGROUND {
            fg_sum[0] += px[0] as f64;
            fg_sum[1] += px[1] as f64;
            fg_sum[2] += px[2] as f64;
            fg_cnt += 1.0;
        } else if t == TRIMAP_BACKGROUND {
            bg_sum[0] += px[0] as f64;
            bg_sum[1] += px[1] as f64;
            bg_sum[2] += px[2] as f64;
            bg_cnt += 1.0;
        }
    }

    let fg_mean = [fg_sum[0] / fg_cnt, fg_sum[1] / fg_cnt, fg_sum[2] / fg_cnt];
    let bg_mean = [bg_sum[0] / bg_cnt, bg_sum[1] / bg_cnt, bg_sum[2] / bg_cnt];

    scene
        .trimap
        .iter()
        .enumerate()
        .map(|(i, &t)| match t {
            TRIMAP_FOREGROUND => 255,
            TRIMAP_BACKGROUND => 0,
            _ => {
                let px = &scene.image_rgba8[i * 4..i * 4 + 4];
                let df = (px[0] as f64 - fg_mean[0]).powi(2)
                    + (px[1] as f64 - fg_mean[1]).powi(2)
                    + (px[2] as f64 - fg_mean[2]).powi(2);
                let db = (px[0] as f64 - bg_mean[0]).powi(2)
                    + (px[1] as f64 - bg_mean[1]).powi(2)
                    + (px[2] as f64 - bg_mean[2]).powi(2);
                if df <= db {
                    255
                } else {
                    0
                }
            }
        })
        .collect()
}

fn matte_metrics(pred: &[u8], gt: &[u8], trimap: &[u8], unknown_only: bool) -> (f64, f64, f64) {
    let mut sad = 0.0_f64;
    let mut sse = 0.0_f64;
    let mut count = 0usize;
    for ((&p, &g), &t) in pred.iter().zip(gt.iter()).zip(trimap.iter()) {
        if unknown_only && (t == TRIMAP_BACKGROUND || t == TRIMAP_FOREGROUND) {
            continue;
        }
        let d = p as f64 - g as f64;
        sad += d.abs();
        sse += d * d;
        count += 1;
    }
    assert!(count > 0);
    let mae = sad / count as f64;
    let mse = sse / count as f64;
    let psnr = if mse <= 1e-12 {
        99.0
    } else {
        10.0 * (255.0_f64 * 255.0 / mse).log10()
    };
    (mae, sad, psnr)
}

fn mean_abs_diff_unknown(a: &[u8], b: &[u8], trimap: &[u8]) -> f64 {
    let mut sum = 0.0_f64;
    let mut cnt = 0usize;
    for ((&pa, &pb), &t) in a.iter().zip(b.iter()).zip(trimap.iter()) {
        if t != TRIMAP_BACKGROUND && t != TRIMAP_FOREGROUND {
            sum += (pa as f64 - pb as f64).abs();
            cnt += 1;
        }
    }
    assert!(cnt > 0);
    sum / cnt as f64
}

fn unknown_mean_gradient(matte: &[u8], trimap: &[u8], width: usize, height: usize) -> f64 {
    let mut sum = 0.0_f64;
    let mut cnt = 0usize;
    for y in 0..height {
        for x in 0..width {
            let idx = y * width + x;
            let t = trimap[idx];
            if t == TRIMAP_BACKGROUND || t == TRIMAP_FOREGROUND {
                continue;
            }
            if x + 1 < width {
                sum += (matte[idx] as f64 - matte[idx + 1] as f64).abs();
                cnt += 1;
            }
            if y + 1 < height {
                sum += (matte[idx] as f64 - matte[idx + width] as f64).abs();
                cnt += 1;
            }
        }
    }
    assert!(cnt > 0);
    sum / cnt as f64
}

fn unknown_stddev(matte: &[u8], trimap: &[u8]) -> f64 {
    let vals: Vec<f64> = matte
        .iter()
        .zip(trimap.iter())
        .filter(|(_, &t)| t != TRIMAP_BACKGROUND && t != TRIMAP_FOREGROUND)
        .map(|(&m, _)| m as f64)
        .collect();
    let mean = vals.iter().sum::<f64>() / vals.len() as f64;
    let var = vals.iter().map(|v| (v - mean) * (v - mean)).sum::<f64>() / vals.len() as f64;
    var.sqrt()
}

fn green_excess(rgb: [u8; 3]) -> f64 {
    let max_rb = rgb[0].max(rgb[2]) as f64;
    (rgb[1] as f64 - max_rb).max(0.0)
}

fn magenta_excess(rgb: [u8; 3]) -> f64 {
    let min_rb = rgb[0].min(rgb[2]) as f64;
    (min_rb - rgb[1] as f64).max(0.0)
}

fn boundary_rgb_mae_and_spill(
    scene: &SyntheticMatteScene,
    fg_rgba8: &[u8],
    is_magenta: bool,
) -> (f64, f64) {
    let mut err_sum = 0.0_f64;
    let mut spill_sum = 0.0_f64;
    let mut cnt = 0usize;
    for (i, &gt_a) in scene.gt_alpha.iter().enumerate() {
        if !(38..=217).contains(&gt_a) {
            continue;
        }
        let p = &fg_rgba8[i * 4..i * 4 + 4];
        let gt = scene.gt_fg_rgb[i];
        err_sum += (p[0] as f64 - gt[0] as f64).abs()
            + (p[1] as f64 - gt[1] as f64).abs()
            + (p[2] as f64 - gt[2] as f64).abs();
        let rgb = [p[0], p[1], p[2]];
        spill_sum += if is_magenta {
            magenta_excess(rgb)
        } else {
            green_excess(rgb)
        };
        cnt += 1;
    }
    assert!(cnt > 0);
    (err_sum / (cnt as f64 * 3.0), spill_sum / cnt as f64)
}

fn assert_report_no_neg_zero(mean_unknown_alpha: f64) {
    assert!(mean_unknown_alpha.is_finite());
    assert_ne!(
        mean_unknown_alpha.to_bits(),
        (-0.0_f64).to_bits(),
        "mean_unknown_alpha must not be -0.0"
    );
}

#[test]
fn s1_hair_strand_guided_alpha_matte_accuracy_and_hard_constraints() {
    let scene = build_hair_strand_scene(120, 88, [20, 200, 45]);
    let cfg = AlphaMattingConfig::default();
    let res = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &scene.trimap,
        &cfg,
    )
    .expect("guided alpha matting should succeed");

    let binary = global_color_nn_binary_baseline(&scene);
    let (mae_g_u, sad_g_u, psnr_g_u) =
        matte_metrics(&res.alpha_matte, &scene.gt_alpha, &scene.trimap, true);
    let (mae_b_u, sad_b_u, psnr_b_u) = matte_metrics(&binary, &scene.gt_alpha, &scene.trimap, true);
    let (_mae_g_all, _sad_g_all, psnr_g_all) =
        matte_metrics(&res.alpha_matte, &scene.gt_alpha, &scene.trimap, false);
    let (_mae_b_all, _sad_b_all, psnr_b_all) =
        matte_metrics(&binary, &scene.gt_alpha, &scene.trimap, false);

    eprintln!(
        "[S1] unknown MAE guided={mae_g_u:.3} binary={mae_b_u:.3} | SAD guided={sad_g_u:.1} binary={sad_b_u:.1} | PSNR(unk) guided={psnr_g_u:.2}dB binary={psnr_b_u:.2}dB (+{:.2}dB) | PSNR(all) guided={psnr_g_all:.2}dB binary={psnr_b_all:.2}dB",
        psnr_g_u - psnr_b_u
    );

    assert!(
        psnr_g_u >= 26.0,
        "unknown PSNR must be >= 26.0 dB, got {psnr_g_u:.2}"
    );
    assert!(
        psnr_g_u >= psnr_b_u + 8.0,
        "unknown PSNR must beat binary baseline by >= +8.0 dB (guided={psnr_g_u:.2}, binary={psnr_b_u:.2})"
    );
    assert!(
        psnr_g_all >= 26.0 && psnr_g_all > psnr_b_all,
        "full PSNR must be >= 26.0 dB and beat binary baseline"
    );
    assert!(
        mae_g_u <= mae_b_u * 0.45,
        "unknown MAE must drop >= 55% (guided={mae_g_u:.3}, binary={mae_b_u:.3})"
    );
    assert!(
        sad_g_u <= sad_b_u * 0.45,
        "unknown SAD must drop >= 55% (guided={sad_g_u:.1}, binary={sad_b_u:.1})"
    );

    // Hard trimap constraints & Straight Alpha contract.
    let mut fg_cnt = 0usize;
    let mut bg_cnt = 0usize;
    let mut unk_cnt = 0usize;
    for (i, &t) in scene.trimap.iter().enumerate() {
        let px = &res.foreground_rgba8[i * 4..i * 4 + 4];
        let orig = &scene.image_rgba8[i * 4..i * 4 + 4];
        assert_eq!(res.alpha_matte[i], px[3]);
        match t {
            TRIMAP_FOREGROUND => {
                fg_cnt += 1;
                assert_eq!(res.alpha_matte[i], 255);
                assert_eq!(px, orig);
            }
            TRIMAP_BACKGROUND => {
                bg_cnt += 1;
                assert_eq!(res.alpha_matte[i], 0);
                assert_eq!(px, &[0, 0, 0, 0]);
            }
            _ => {
                unk_cnt += 1;
                if px[3] == 0 {
                    assert_eq!(px, &[0, 0, 0, 0]);
                }
            }
        }
    }
    assert_eq!(res.report.foreground_pixels, fg_cnt);
    assert_eq!(res.report.background_pixels, bg_cnt);
    assert_eq!(res.report.unknown_pixels, unk_cnt);
    assert_eq!(
        res.report.foreground_pixels + res.report.background_pixels + res.report.unknown_pixels,
        (scene.width * scene.height) as usize
    );
    assert_report_no_neg_zero(res.report.mean_unknown_alpha);
}

#[test]
fn s2_foreground_color_decontamination_green_and_magenta() {
    for (label, bg_rgb, is_magenta) in [
        ("green", [10, 240, 30], false),
        ("magenta", [235, 15, 220], true),
    ] {
        let scene = build_hair_strand_scene(120, 88, bg_rgb);
        let cfg0 = AlphaMattingConfig {
            decontaminate_strength: 0.0,
            ..AlphaMattingConfig::default()
        };
        let cfg05 = AlphaMattingConfig {
            decontaminate_strength: 0.5,
            ..AlphaMattingConfig::default()
        };
        let cfg1 = AlphaMattingConfig {
            decontaminate_strength: 1.0,
            ..AlphaMattingConfig::default()
        };

        let r0 = extract_guided_alpha_matte(
            scene.width,
            scene.height,
            &scene.image_rgba8,
            &scene.trimap,
            &cfg0,
        )
        .expect("s=0.0");
        let r05 = extract_guided_alpha_matte(
            scene.width,
            scene.height,
            &scene.image_rgba8,
            &scene.trimap,
            &cfg05,
        )
        .expect("s=0.5");
        let r1 = extract_guided_alpha_matte(
            scene.width,
            scene.height,
            &scene.image_rgba8,
            &scene.trimap,
            &cfg1,
        )
        .expect("s=1.0");

        let (mae0, spill0) = boundary_rgb_mae_and_spill(&scene, &r0.foreground_rgba8, is_magenta);
        let (mae05, spill05) =
            boundary_rgb_mae_and_spill(&scene, &r05.foreground_rgba8, is_magenta);
        let (mae1, spill1) = boundary_rgb_mae_and_spill(&scene, &r1.foreground_rgba8, is_magenta);

        eprintln!(
            "[S2:{label}] boundary MAE 0.0={mae0:.2} 0.5={mae05:.2} 1.0={mae1:.2} (-{:.1}%) | spill 0.0={spill0:.2} 0.5={spill05:.2} 1.0={spill1:.2} (-{:.1}%) | decontam_px={} / semi_px={}",
            (1.0 - mae1 / mae0) * 100.0,
            (1.0 - spill1 / spill0) * 100.0,
            r1.report.decontaminated_pixels,
            r1.report.semi_transparent_pixels
        );

        assert!(mae1 <= mae0 * 0.5, "{label}: MAE reduction < 50%");
        assert!(spill1 <= spill0 * 0.5, "{label}: spill reduction < 50%");
        assert!(
            mae1 < mae05 && mae05 < mae0,
            "{label}: expected strict mae1 < mae05 < mae0"
        );
        assert!(
            spill1 < spill05 && spill05 < spill0,
            "{label}: expected strict spill1 < spill05 < spill0"
        );

        // strength = 0.0 preserves RGB for input alpha > 0 && output alpha > 0.
        for (i, &t) in scene.trimap.iter().enumerate() {
            let orig = &scene.image_rgba8[i * 4..i * 4 + 4];
            let p0 = &r0.foreground_rgba8[i * 4..i * 4 + 4];
            let p1 = &r1.foreground_rgba8[i * 4..i * 4 + 4];
            if orig[3] > 0 && p0[3] > 0 {
                assert_eq!(&p0[..3], &orig[..3]);
            }
            if t == TRIMAP_FOREGROUND {
                assert_eq!(p0, orig);
                assert_eq!(p1, orig);
            }
        }
        assert_eq!(r0.report.decontaminated_pixels, 0);
        assert!(
            r1.report.decontaminated_pixels >= r1.report.semi_transparent_pixels / 2,
            "{label}: expected broad decontamination coverage"
        );
    }
}

#[test]
fn s3_parameter_responsiveness_and_convergence() {
    let scene = build_hair_strand_scene(120, 88, [20, 200, 45]);
    let base = AlphaMattingConfig {
        radius: 6,
        epsilon: 1e-4,
        iterations: 3,
        edge_shift: 0.0,
        feather_radius: 0,
        contrast_boost: 0.0,
        decontaminate_strength: 1.0,
    };

    // edge_shift strict monotonicity with step >= 0.05.
    let s_neg = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &scene.trimap,
        &AlphaMattingConfig {
            edge_shift: -0.6,
            ..base
        },
    )
    .expect("edge_shift -0.6");
    let s_zero = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &scene.trimap,
        &base,
    )
    .expect("edge_shift 0.0");
    let s_pos = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &scene.trimap,
        &AlphaMattingConfig {
            edge_shift: 0.6,
            ..base
        },
    )
    .expect("edge_shift +0.6");
    assert!(s_neg.report.mean_unknown_alpha + 0.05 <= s_zero.report.mean_unknown_alpha);
    assert!(s_zero.report.mean_unknown_alpha + 0.05 <= s_pos.report.mean_unknown_alpha);

    // feather_radius strictly reduces mean gradient while keeping stddev > 20.0.
    let f0 = s_zero.clone();
    let f2 = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &scene.trimap,
        &AlphaMattingConfig {
            feather_radius: 2,
            ..base
        },
    )
    .expect("feather 2");
    let f6 = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &scene.trimap,
        &AlphaMattingConfig {
            feather_radius: 6,
            ..base
        },
    )
    .expect("feather 6");
    let g0 = unknown_mean_gradient(&f0.alpha_matte, &scene.trimap, 120, 88);
    let g2 = unknown_mean_gradient(&f2.alpha_matte, &scene.trimap, 120, 88);
    let g6 = unknown_mean_gradient(&f6.alpha_matte, &scene.trimap, 120, 88);
    let std6 = unknown_stddev(&f6.alpha_matte, &scene.trimap);
    assert!(
        g0 > g2 && g2 > g6,
        "grad must decrease: {g0:.3} > {g2:.3} > {g6:.3}"
    );
    assert!(
        std6 > 20.0,
        "feather=6 must not collapse matte: std={std6:.2}"
    );
    for (i, &t) in scene.trimap.iter().enumerate() {
        if t == TRIMAP_FOREGROUND {
            assert_eq!(f6.alpha_matte[i], 255);
        } else if t == TRIMAP_BACKGROUND {
            assert_eq!(f6.alpha_matte[i], 0);
        }
    }

    // contrast_boost separates away from 127.5 while preserving semi-transparent band & PSNR.
    let c8 = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &scene.trimap,
        &AlphaMattingConfig {
            contrast_boost: 0.8,
            ..base
        },
    )
    .expect("contrast 0.8");
    let dist_from_mid = |m: &[u8]| -> f64 {
        let mut s = 0.0;
        let mut c = 0usize;
        for (&a, &t) in m.iter().zip(scene.trimap.iter()) {
            if t != TRIMAP_BACKGROUND && t != TRIMAP_FOREGROUND {
                s += (a as f64 - 127.5).abs();
                c += 1;
            }
        }
        s / c as f64
    };
    let d0 = dist_from_mid(&s_zero.alpha_matte);
    let d8 = dist_from_mid(&c8.alpha_matte);
    let semi_in_unk = c8
        .alpha_matte
        .iter()
        .zip(scene.trimap.iter())
        .filter(|(&a, &t)| {
            t != TRIMAP_BACKGROUND && t != TRIMAP_FOREGROUND && (1..=254).contains(&a)
        })
        .count();
    let (_, _, psnr_c8) = matte_metrics(&c8.alpha_matte, &scene.gt_alpha, &scene.trimap, true);
    assert!(
        d8 >= d0 + 5.0,
        "contrast boost distance: d0={d0:.2}, d8={d8:.2}"
    );
    assert!(
        semi_in_unk * 10 >= c8.report.unknown_pixels,
        "contrast boost must not binarize unknown band"
    );
    assert!(psnr_c8 >= 18.0, "contrast boost PSNR={psnr_c8:.2}");

    // Isolated radius responsiveness.
    let rad2 = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &scene.trimap,
        &AlphaMattingConfig { radius: 2, ..base },
    )
    .expect("radius 2");
    let rad12 = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &scene.trimap,
        &AlphaMattingConfig { radius: 12, ..base },
    )
    .expect("radius 12");
    let diff_rad = mean_abs_diff_unknown(&rad2.alpha_matte, &rad12.alpha_matte, &scene.trimap);
    assert!(
        diff_rad > 0.5,
        "radius diff must be > 0.5, got {diff_rad:.3}"
    );

    // Isolated epsilon responsiveness.
    let eps_lo = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &scene.trimap,
        &AlphaMattingConfig {
            epsilon: 1e-6,
            ..base
        },
    )
    .expect("eps 1e-6");
    let eps_hi = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &scene.trimap,
        &AlphaMattingConfig {
            epsilon: 0.2,
            ..base
        },
    )
    .expect("eps 0.2");
    let diff_eps = mean_abs_diff_unknown(&eps_lo.alpha_matte, &eps_hi.alpha_matte, &scene.trimap);
    assert!(
        diff_eps > 0.5,
        "epsilon diff must be > 0.5, got {diff_eps:.3}"
    );

    // Iterations responsiveness & convergence.
    let it1 = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &scene.trimap,
        &AlphaMattingConfig {
            iterations: 1,
            ..base
        },
    )
    .expect("iter 1");
    let it6 = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &scene.trimap,
        &AlphaMattingConfig {
            iterations: 6,
            ..base
        },
    )
    .expect("iter 6");
    let diff_13 = mean_abs_diff_unknown(&it1.alpha_matte, &s_zero.alpha_matte, &scene.trimap);
    let diff_36 = mean_abs_diff_unknown(&s_zero.alpha_matte, &it6.alpha_matte, &scene.trimap);
    let (_, _, psnr_it6) = matte_metrics(&it6.alpha_matte, &scene.gt_alpha, &scene.trimap, true);

    eprintln!(
        "[S3] shift={:.3}/{:.3}/{:.3} | grad={g0:.3}/{g2:.3}/{g6:.3} std6={std6:.2} | contrast_d={d0:.2}/{d8:.2} semi={semi_in_unk} psnr={psnr_c8:.2} | rad_diff={diff_rad:.3} eps_diff={diff_eps:.3} | iter1->3={diff_13:.3} iter3->6={diff_36:.3} psnr6={psnr_it6:.2}",
        s_neg.report.mean_unknown_alpha,
        s_zero.report.mean_unknown_alpha,
        s_pos.report.mean_unknown_alpha
    );

    assert!(
        diff_13 > 0.05,
        "iterations 1->3 must change matte: {diff_13:.4}"
    );
    assert!(
        diff_36 <= diff_13 || diff_36 <= 1.0,
        "iterations must converge: 1->3={diff_13:.3}, 3->6={diff_36:.3}"
    );
    assert!(psnr_it6 >= 26.0, "iter=6 PSNR={psnr_it6:.2}");
}

#[test]
fn s4_clean_background_composite_accuracy_and_hidden_rgb_invariance() {
    // 1. Exact analytical premultiplied-over formula check.
    let fg_cases: [[u8; 4]; 5] = [
        [200, 50, 10, 0],
        [200, 50, 10, 255],
        [200, 60, 40, 128],
        [220, 80, 20, 128],
        [255, 0, 255, 0],
    ];
    let bg_cases: [[u8; 4]; 5] = [
        [15, 25, 60, 255],
        [15, 25, 60, 0],
        [20, 40, 200, 255],
        [30, 180, 240, 128],
        [0, 255, 255, 0],
    ];
    let fg_flat: Vec<u8> = fg_cases.iter().flat_map(|p| *p).collect();
    let bg_flat: Vec<u8> = bg_cases.iter().flat_map(|p| *p).collect();
    let comp = composite_matted_foreground_rgba8(5, 1, &fg_flat, &bg_flat).expect("exact comp");
    for (i, (fg, bg)) in fg_cases.iter().zip(bg_cases.iter()).enumerate() {
        let out = &comp[i * 4..i * 4 + 4];
        let fa = fg[3] as f64 / 255.0;
        let ba = bg[3] as f64 / 255.0;
        let out_a = fa + ba * (1.0 - fa);
        if out_a <= 0.0 {
            assert_eq!(out, &[0, 0, 0, 0]);
        } else {
            let exp_a = clamp_u8(out_a * 255.0);
            assert!((out[3] as i32 - exp_a as i32).abs() <= 1);
            for c in 0..3 {
                let exp_c = clamp_u8(
                    ((fg[c] as f64 / 255.0) * fa + (bg[c] as f64 / 255.0) * ba * (1.0 - fa))
                        / out_a
                        * 255.0,
                );
                assert!(
                    (out[c] as i32 - exp_c as i32).abs() <= 1,
                    "case {i} ch {c}: got {} exp {exp_c}",
                    out[c]
                );
            }
        }
    }

    // 2. Clean re-compositing onto dark navy background.
    let scene = build_hair_strand_scene(120, 88, [10, 240, 30]);
    let new_bg_px = [15_u8, 25, 60, 255];
    let new_bg: Vec<u8> = (0..(scene.width * scene.height))
        .flat_map(|_| new_bg_px)
        .collect();
    let r_raw = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &scene.trimap,
        &AlphaMattingConfig {
            decontaminate_strength: 0.0,
            ..AlphaMattingConfig::default()
        },
    )
    .expect("raw");
    let r_clean = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &scene.trimap,
        &AlphaMattingConfig {
            decontaminate_strength: 1.0,
            ..AlphaMattingConfig::default()
        },
    )
    .expect("clean");
    let comp_raw = composite_matted_foreground_rgba8(
        scene.width,
        scene.height,
        &r_raw.foreground_rgba8,
        &new_bg,
    )
    .expect("comp raw");
    let comp_clean = composite_matted_foreground_rgba8(
        scene.width,
        scene.height,
        &r_clean.foreground_rgba8,
        &new_bg,
    )
    .expect("comp clean");

    let mut err_raw = 0.0_f64;
    let mut err_clean = 0.0_f64;
    let mut spill_raw = 0.0_f64;
    let mut spill_clean = 0.0_f64;
    let mut cnt = 0usize;
    for (i, &gt_a) in scene.gt_alpha.iter().enumerate() {
        if !(38..=217).contains(&gt_a) {
            continue;
        }
        let a = gt_a as f64 / 255.0;
        let gt_fg = scene.gt_fg_rgb[i];
        let gt_comp = [
            clamp_u8(gt_fg[0] as f64 * a + new_bg_px[0] as f64 * (1.0 - a)),
            clamp_u8(gt_fg[1] as f64 * a + new_bg_px[1] as f64 * (1.0 - a)),
            clamp_u8(gt_fg[2] as f64 * a + new_bg_px[2] as f64 * (1.0 - a)),
        ];
        let pr = &comp_raw[i * 4..i * 4 + 4];
        let pc = &comp_clean[i * 4..i * 4 + 4];
        for c in 0..3 {
            err_raw += (pr[c] as f64 - gt_comp[c] as f64).abs();
            err_clean += (pc[c] as f64 - gt_comp[c] as f64).abs();
        }
        spill_raw += green_excess([pr[0], pr[1], pr[2]]);
        spill_clean += green_excess([pc[0], pc[1], pc[2]]);
        cnt += 1;
    }
    let mae_raw = err_raw / (cnt as f64 * 3.0);
    let mae_clean = err_clean / (cnt as f64 * 3.0);
    let sp_raw = spill_raw / cnt as f64;
    let sp_clean = spill_clean / cnt as f64;
    eprintln!(
        "[S4] comp MAE raw={mae_raw:.2} clean={mae_clean:.2} (-{:.1}%) | spill raw={sp_raw:.2} clean={sp_clean:.2} (-{:.1}%)",
        (1.0 - mae_clean / mae_raw) * 100.0,
        (1.0 - sp_clean / sp_raw) * 100.0
    );
    assert!(mae_clean <= mae_raw * 0.5);
    assert!(sp_clean <= sp_raw * 0.5);

    // 3. Straight Alpha hidden RGB invariance for composite.
    let mut fg_a = r_clean.foreground_rgba8.clone();
    let mut fg_b = r_clean.foreground_rgba8.clone();
    let mut bg_a = new_bg.clone();
    let mut bg_b = new_bg.clone();
    for i in 0..(scene.width * scene.height) as usize {
        if fg_a[i * 4 + 3] == 0 {
            fg_a[i * 4] = 255;
            fg_a[i * 4 + 1] = 0;
            fg_a[i * 4 + 2] = 255;
            fg_b[i * 4] = 0;
            fg_b[i * 4 + 1] = 255;
            fg_b[i * 4 + 2] = 255;
            bg_a[i * 4] = 255;
            bg_a[i * 4 + 1] = 10;
            bg_a[i * 4 + 2] = 10;
            bg_a[i * 4 + 3] = 0;
            bg_b[i * 4] = 10;
            bg_b[i * 4 + 1] = 255;
            bg_b[i * 4 + 2] = 10;
            bg_b[i * 4 + 3] = 0;
        }
    }
    let out_a = composite_matted_foreground_rgba8(scene.width, scene.height, &fg_a, &bg_a)
        .expect("comp hidden a");
    let out_b = composite_matted_foreground_rgba8(scene.width, scene.height, &fg_b, &bg_b)
        .expect("comp hidden b");
    assert_eq!(out_a, out_b);

    // All transparent fg x bg -> strictly [0, 0, 0, 0].
    let trans_a = [255_u8, 0, 255, 0, 12, 34, 56, 0];
    let trans_b = [0_u8, 255, 255, 0, 99, 88, 77, 0];
    let trans_out = composite_matted_foreground_rgba8(2, 1, &trans_a, &trans_b).expect("trans");
    assert_eq!(trans_out, [0_u8; 8]);

    // Hidden bg RGB invariance when fg is semi-transparent (fg_a > 0 && bg_a == 0).
    let semi_fg = [200_u8, 80, 40, 128];
    let hidden_bg_1 = [255_u8, 0, 255, 0];
    let hidden_bg_2 = [0_u8, 255, 0, 0];
    assert_eq!(
        composite_matted_foreground_rgba8(1, 1, &semi_fg, &hidden_bg_1).expect("semi bg1"),
        composite_matted_foreground_rgba8(1, 1, &semi_fg, &hidden_bg_2).expect("semi bg2")
    );

    // 4. Hidden RGB invariance in extract_guided_alpha_matte across ALL 3 trimap zones.
    let mut img_p1 = scene.image_rgba8.clone();
    let mut img_p2 = scene.image_rgba8.clone();
    let mut saw_zones = [false; 3];
    for (i, &t) in scene.trimap.iter().enumerate() {
        let mark = (t == TRIMAP_BACKGROUND && !saw_zones[0])
            || (t == TRIMAP_UNKNOWN && !saw_zones[1])
            || (t == TRIMAP_FOREGROUND && !saw_zones[2]);
        if mark {
            match t {
                TRIMAP_BACKGROUND => saw_zones[0] = true,
                TRIMAP_FOREGROUND => saw_zones[2] = true,
                _ => saw_zones[1] = true,
            }
            img_p1[i * 4..i * 4 + 4].copy_from_slice(&[255, 0, 255, 0]);
            img_p2[i * 4..i * 4 + 4].copy_from_slice(&[0, 255, 128, 0]);
        }
    }
    assert!(saw_zones.iter().all(|&v| v));
    let rp1 = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &img_p1,
        &scene.trimap,
        &AlphaMattingConfig::default(),
    )
    .expect("p1");
    let rp2 = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &img_p2,
        &scene.trimap,
        &AlphaMattingConfig::default(),
    )
    .expect("p2");
    assert_eq!(rp1.alpha_matte, rp2.alpha_matte);
    assert_eq!(rp1.foreground_rgba8, rp2.foreground_rgba8);
    assert_eq!(rp1.report.width, rp2.report.width);
    assert_eq!(rp1.report.height, rp2.report.height);
    assert_eq!(rp1.report.foreground_pixels, rp2.report.foreground_pixels);
    assert_eq!(rp1.report.background_pixels, rp2.report.background_pixels);
    assert_eq!(rp1.report.unknown_pixels, rp2.report.unknown_pixels);
    assert_eq!(
        rp1.report.semi_transparent_pixels,
        rp2.report.semi_transparent_pixels
    );
    assert_eq!(
        rp1.report.decontaminated_pixels,
        rp2.report.decontaminated_pixels
    );
    assert_eq!(
        rp1.report.mean_unknown_alpha.to_bits(),
        rp2.report.mean_unknown_alpha.to_bits()
    );
}

#[test]
fn s5_boundaries_degenerates_pre_rejection_and_determinism() {
    // 1. All-foreground with mixed alpha==0 input pixels.
    let mut fg_img = [
        180_u8, 90, 60, 255, 255, 0, 255, 0, 30, 120, 200, 128, 10, 20, 30, 255,
    ];
    let all_fg = [TRIMAP_FOREGROUND; 4];
    let res_fg = extract_guided_alpha_matte(2, 2, &fg_img, &all_fg, &AlphaMattingConfig::default())
        .expect("all fg");
    assert_eq!(res_fg.foreground_rgba8[0..4], [180, 90, 60, 255]);
    assert_eq!(res_fg.foreground_rgba8[4..8], [0, 0, 0, 255]);
    assert_eq!(res_fg.foreground_rgba8[8..12], [30, 120, 200, 255]);
    assert_eq!(res_fg.foreground_rgba8[12..16], [10, 20, 30, 255]);
    assert_eq!(res_fg.report.foreground_pixels, 4);
    assert_eq!(res_fg.report.background_pixels, 0);
    assert_eq!(res_fg.report.unknown_pixels, 0);
    assert_eq!(res_fg.report.semi_transparent_pixels, 0);
    assert_eq!(res_fg.report.decontaminated_pixels, 0);
    assert_eq!(
        res_fg.report.mean_unknown_alpha.to_bits(),
        0.0_f64.to_bits()
    );

    // 2. All-background.
    fg_img[7] = 255;
    let all_bg = [TRIMAP_BACKGROUND; 4];
    let res_bg = extract_guided_alpha_matte(2, 2, &fg_img, &all_bg, &AlphaMattingConfig::default())
        .expect("all bg");
    assert_eq!(res_bg.foreground_rgba8, [0_u8; 16]);
    assert_eq!(res_bg.alpha_matte, [0_u8; 4]);
    assert_eq!(res_bg.report.foreground_pixels, 0);
    assert_eq!(res_bg.report.background_pixels, 4);
    assert_eq!(res_bg.report.unknown_pixels, 0);
    assert_eq!(res_bg.report.semi_transparent_pixels, 0);
    assert_eq!(res_bg.report.decontaminated_pixels, 0);
    assert_eq!(
        res_bg.report.mean_unknown_alpha.to_bits(),
        0.0_f64.to_bits()
    );

    // 3. Degenerate trimaps: fg=0+unk, bg=0+unk, all-unk.
    for tri in [
        [0_u8, 128, 128, 0],
        [255_u8, 128, 128, 255],
        [128_u8, 128, 128, 128],
    ] {
        let r = extract_guided_alpha_matte(2, 2, &fg_img, &tri, &AlphaMattingConfig::default())
            .expect("degenerate trimap");
        assert_eq!(
            r.report.foreground_pixels + r.report.background_pixels + r.report.unknown_pixels,
            4
        );
        assert_report_no_neg_zero(r.report.mean_unknown_alpha);
        for i in 0..4 {
            assert_eq!(r.alpha_matte[i], r.foreground_rgba8[i * 4 + 3]);
            if r.alpha_matte[i] == 0 {
                assert_eq!(&r.foreground_rgba8[i * 4..i * 4 + 4], &[0, 0, 0, 0]);
            }
        }
    }

    // 4. Trimap unknown values 1 and 254 match 128 bit-exact.
    let scene = build_hair_strand_scene(33, 25, [10, 220, 40]);
    let tri_1: Vec<u8> = scene
        .trimap
        .iter()
        .map(|&t| if t == TRIMAP_UNKNOWN { 1 } else { t })
        .collect();
    let tri_254: Vec<u8> = scene
        .trimap
        .iter()
        .map(|&t| if t == TRIMAP_UNKNOWN { 254 } else { t })
        .collect();
    let r_128 = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &scene.trimap,
        &AlphaMattingConfig::default(),
    )
    .expect("128");
    let r_1 = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &tri_1,
        &AlphaMattingConfig::default(),
    )
    .expect("1");
    let r_254 = extract_guided_alpha_matte(
        scene.width,
        scene.height,
        &scene.image_rgba8,
        &tri_254,
        &AlphaMattingConfig::default(),
    )
    .expect("254");
    assert_eq!(r_128.alpha_matte, r_1.alpha_matte);
    assert_eq!(r_128.alpha_matte, r_254.alpha_matte);
    assert_eq!(r_128.foreground_rgba8, r_1.foreground_rgba8);
    assert_eq!(r_128.foreground_rgba8, r_254.foreground_rgba8);

    // 5. 1x1 and odd dimensions (3x5, 65x47).
    assert!(extract_guided_alpha_matte(
        1,
        1,
        &[10, 20, 30, 255],
        &[128],
        &AlphaMattingConfig::default()
    )
    .is_ok());
    let img_3x5 = [120_u8; 3 * 5 * 4];
    let tri_3x5 = [128_u8; 3 * 5];
    assert!(
        extract_guided_alpha_matte(3, 5, &img_3x5, &tri_3x5, &AlphaMattingConfig::default())
            .is_ok()
    );
    let odd_scene = build_hair_strand_scene(65, 47, [20, 200, 45]);
    let odd_res = extract_guided_alpha_matte(
        odd_scene.width,
        odd_scene.height,
        &odd_scene.image_rgba8,
        &odd_scene.trimap,
        &AlphaMattingConfig::default(),
    )
    .expect("65x47");

    // 6. Parameter boundary accepted values and -0.0 normalization.
    for cfg in [
        AlphaMattingConfig {
            radius: 1,
            epsilon: 1e-8,
            iterations: 1,
            edge_shift: -1.0,
            feather_radius: 0,
            contrast_boost: 0.0,
            decontaminate_strength: 0.0,
        },
        AlphaMattingConfig {
            radius: 32,
            epsilon: 1.0,
            iterations: 8,
            edge_shift: 1.0,
            feather_radius: 16,
            contrast_boost: 1.0,
            decontaminate_strength: 1.0,
        },
        AlphaMattingConfig {
            edge_shift: -0.0,
            contrast_boost: -0.0,
            decontaminate_strength: -0.0,
            ..AlphaMattingConfig::default()
        },
    ] {
        let r = extract_guided_alpha_matte(3, 5, &img_3x5, &tri_3x5, &cfg)
            .expect("boundary config should be accepted");
        assert_report_no_neg_zero(r.report.mean_unknown_alpha);
    }

    // 7. Pre-rejection of invalid dimensions, overflows, budgets, lengths, and params.
    let valid_cfg = AlphaMattingConfig::default();
    fn assert_invalid<T>(res: Result<T, RenderError>, msg: &str) {
        assert!(
            matches!(res, Err(RenderError::InvalidRequest(_))),
            "{msg}: expected InvalidRequest"
        );
    }
    assert_invalid(
        extract_guided_alpha_matte(0, 4, &[], &[], &valid_cfg),
        "width=0",
    );
    assert_invalid(
        extract_guided_alpha_matte(4, 0, &[], &[], &valid_cfg),
        "height=0",
    );
    assert_invalid(
        extract_guided_alpha_matte(u32::MAX, 2, &[], &[], &valid_cfg),
        "u32 overflow",
    );
    assert_invalid(
        extract_guided_alpha_matte(65_536, 65_536, &[], &[], &valid_cfg),
        "65536x65536",
    );
    assert_invalid(
        extract_guided_alpha_matte(4_097, 4_096, &[], &[], &valid_cfg),
        "budget exceeded",
    );
    assert_eq!(MAX_ALPHA_MATTING_PIXELS, 4096 * 4096);
    assert_invalid(
        extract_guided_alpha_matte(2, 2, &[0; 12], &[0; 4], &valid_cfg),
        "image len mismatch",
    );
    assert_invalid(
        extract_guided_alpha_matte(2, 2, &[0; 16], &[0; 3], &valid_cfg),
        "trimap len mismatch",
    );

    let invalid_cfgs = [
        AlphaMattingConfig {
            radius: 0,
            ..valid_cfg
        },
        AlphaMattingConfig {
            radius: 33,
            ..valid_cfg
        },
        AlphaMattingConfig {
            epsilon: 0.0,
            ..valid_cfg
        },
        AlphaMattingConfig {
            epsilon: -1e-4,
            ..valid_cfg
        },
        AlphaMattingConfig {
            epsilon: 1.5,
            ..valid_cfg
        },
        AlphaMattingConfig {
            epsilon: f64::NAN,
            ..valid_cfg
        },
        AlphaMattingConfig {
            epsilon: -f64::NAN,
            ..valid_cfg
        },
        AlphaMattingConfig {
            epsilon: f64::INFINITY,
            ..valid_cfg
        },
        AlphaMattingConfig {
            epsilon: f64::NEG_INFINITY,
            ..valid_cfg
        },
        AlphaMattingConfig {
            iterations: 0,
            ..valid_cfg
        },
        AlphaMattingConfig {
            iterations: 9,
            ..valid_cfg
        },
        AlphaMattingConfig {
            edge_shift: -1.1,
            ..valid_cfg
        },
        AlphaMattingConfig {
            edge_shift: 1.1,
            ..valid_cfg
        },
        AlphaMattingConfig {
            edge_shift: f64::NAN,
            ..valid_cfg
        },
        AlphaMattingConfig {
            edge_shift: -f64::NAN,
            ..valid_cfg
        },
        AlphaMattingConfig {
            edge_shift: f64::INFINITY,
            ..valid_cfg
        },
        AlphaMattingConfig {
            edge_shift: f64::NEG_INFINITY,
            ..valid_cfg
        },
        AlphaMattingConfig {
            feather_radius: 17,
            ..valid_cfg
        },
        AlphaMattingConfig {
            contrast_boost: -0.01,
            ..valid_cfg
        },
        AlphaMattingConfig {
            contrast_boost: 1.01,
            ..valid_cfg
        },
        AlphaMattingConfig {
            contrast_boost: f64::NAN,
            ..valid_cfg
        },
        AlphaMattingConfig {
            contrast_boost: -f64::NAN,
            ..valid_cfg
        },
        AlphaMattingConfig {
            contrast_boost: f64::INFINITY,
            ..valid_cfg
        },
        AlphaMattingConfig {
            contrast_boost: f64::NEG_INFINITY,
            ..valid_cfg
        },
        AlphaMattingConfig {
            decontaminate_strength: -0.01,
            ..valid_cfg
        },
        AlphaMattingConfig {
            decontaminate_strength: 1.01,
            ..valid_cfg
        },
        AlphaMattingConfig {
            decontaminate_strength: f64::NAN,
            ..valid_cfg
        },
        AlphaMattingConfig {
            decontaminate_strength: -f64::NAN,
            ..valid_cfg
        },
        AlphaMattingConfig {
            decontaminate_strength: f64::INFINITY,
            ..valid_cfg
        },
        AlphaMattingConfig {
            decontaminate_strength: f64::NEG_INFINITY,
            ..valid_cfg
        },
    ];
    for (i, cfg) in invalid_cfgs.iter().enumerate() {
        assert_invalid(
            extract_guided_alpha_matte(2, 2, &fg_img, &all_fg, cfg),
            &format!("invalid_cfg[{i}]"),
        );
    }

    assert_invalid(
        composite_matted_foreground_rgba8(0, 2, &[], &[]),
        "comp w=0",
    );
    assert_invalid(
        composite_matted_foreground_rgba8(2, 0, &[], &[]),
        "comp h=0",
    );
    assert_invalid(
        composite_matted_foreground_rgba8(u32::MAX, 2, &[], &[]),
        "comp u32 overflow",
    );
    assert_invalid(
        composite_matted_foreground_rgba8(65_536, 65_536, &[], &[]),
        "comp 65536x65536",
    );
    assert_invalid(
        composite_matted_foreground_rgba8(4_097, 4_096, &[], &[]),
        "comp budget exceeded",
    );
    assert_invalid(
        composite_matted_foreground_rgba8(2, 2, &[0; 12], &[0; 16]),
        "comp fg len mismatch",
    );
    assert_invalid(
        composite_matted_foreground_rgba8(2, 2, &[0; 16], &[0; 12]),
        "comp bg len mismatch",
    );

    // 8. Bit-exact determinism.
    let odd_res_2 = extract_guided_alpha_matte(
        odd_scene.width,
        odd_scene.height,
        &odd_scene.image_rgba8,
        &odd_scene.trimap,
        &AlphaMattingConfig::default(),
    )
    .expect("determinism run 2");
    assert_eq!(odd_res.alpha_matte, odd_res_2.alpha_matte);
    assert_eq!(odd_res.foreground_rgba8, odd_res_2.foreground_rgba8);
    assert_eq!(
        odd_res.report.mean_unknown_alpha.to_bits(),
        odd_res_2.report.mean_unknown_alpha.to_bits()
    );
    assert_eq!(
        odd_res.report.foreground_pixels,
        odd_res_2.report.foreground_pixels
    );
    assert_eq!(
        odd_res.report.background_pixels,
        odd_res_2.report.background_pixels
    );
    assert_eq!(
        odd_res.report.unknown_pixels,
        odd_res_2.report.unknown_pixels
    );
    assert_eq!(
        odd_res.report.semi_transparent_pixels,
        odd_res_2.report.semi_transparent_pixels
    );
    assert_eq!(
        odd_res.report.decontaminated_pixels,
        odd_res_2.report.decontaminated_pixels
    );

    let bg_odd = vec![20_u8; (odd_scene.width * odd_scene.height * 4) as usize];
    let c1 = composite_matted_foreground_rgba8(
        odd_scene.width,
        odd_scene.height,
        &odd_res.foreground_rgba8,
        &bg_odd,
    )
    .expect("comp det 1");
    let c2 = composite_matted_foreground_rgba8(
        odd_scene.width,
        odd_scene.height,
        &odd_res_2.foreground_rgba8,
        &bg_odd,
    )
    .expect("comp det 2");
    assert_eq!(c1, c2);
}
