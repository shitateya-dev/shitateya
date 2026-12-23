use shitateya_core::features::render::domain::{
    content_aware_fill_rgba8, ContentAwareFillConfig, RenderError,
    COARSE_TO_FINE_CANDIDATE_THRESHOLD, MAX_CONTENT_AWARE_FILL_PIXELS, MAX_FEATHER_PX,
    MAX_PATCH_RADIUS, MAX_SEARCH_RADIUS, MIN_PATCH_RADIUS, MIN_SEARCH_RADIUS,
};

const RED_OBJECT: [u8; 4] = [235, 30, 30, 255];
const MAGENTA_EXCLUDED: [u8; 4] = [255, 0, 255, 255];
const CYAN_ALT_EXCLUDED: [u8; 4] = [0, 255, 255, 10];
const GREEN_ALT_OBJECT: [u8; 4] = [10, 240, 20, 255];

#[allow(clippy::too_many_arguments)]
fn paint_rect(
    rgba: &mut [u8],
    mask: Option<&mut [u8]>,
    width: usize,
    x0: usize,
    y0: usize,
    rw: usize,
    rh: usize,
    color: [u8; 4],
    mask_val: u8,
) {
    let mut mask_opt = mask;
    for y in y0..(y0 + rh) {
        for x in x0..(x0 + rw) {
            let idx = y * width + x;
            let base = idx * 4;
            rgba[base..base + 4].copy_from_slice(&color);
            if let Some(m) = mask_opt.as_deref_mut() {
                m[idx] = mask_val;
            }
        }
    }
}

fn fill_mean_baseline(src: &[u8], mask: &[u8]) -> Vec<u8> {
    let mut sum = [0_f64; 4];
    let mut count = 0_u64;
    for (px, &m) in src.as_chunks::<4>().0.iter().zip(mask.iter()) {
        if m == 0 {
            for c in 0..4 {
                sum[c] += f64::from(px[c]);
            }
            count += 1;
        }
    }
    let avg = [
        (sum[0] / count as f64).round().clamp(0.0, 255.0) as u8,
        (sum[1] / count as f64).round().clamp(0.0, 255.0) as u8,
        (sum[2] / count as f64).round().clamp(0.0, 255.0) as u8,
        (sum[3] / count as f64).round().clamp(0.0, 255.0) as u8,
    ];
    let mut out = src.to_vec();
    for (i, &m) in mask.iter().enumerate() {
        if m > 0 {
            let base = i * 4;
            out[base..base + 4].copy_from_slice(&avg);
        }
    }
    out
}

/// Masked normalized Gaussian convolution (sigma = 6.0, radius = 18) strictly excluding `mask > 0`.
fn fill_masked_gaussian_baseline(src: &[u8], width: usize, height: usize, mask: &[u8]) -> Vec<u8> {
    const RADIUS: i32 = 18;
    const SIGMA: f64 = 6.0;
    let two_sigma2 = 2.0 * SIGMA * SIGMA;
    let mut weights = [0_f64; (RADIUS as usize * 2 + 1)];
    for (i, slot) in weights.iter_mut().enumerate() {
        let d = i as i32 - RADIUS;
        *slot = (-(f64::from(d * d)) / two_sigma2).exp();
    }

    // Separable horizontal pass over known pixels only.
    let count = width * height;
    let mut tmp = vec![[0_f64; 4]; count];
    let mut tmp_w = vec![0_f64; count];
    for y in 0..height {
        let row = y * width;
        for x in 0..width {
            let mut acc = [0_f64; 4];
            let mut ws = 0_f64;
            for dx in -RADIUS..=RADIUS {
                let nx = x as i32 + dx;
                if nx < 0 || nx >= width as i32 {
                    continue;
                }
                let nidx = row + nx as usize;
                if mask[nidx] > 0 {
                    continue;
                }
                let w = weights[(dx + RADIUS) as usize];
                let base = nidx * 4;
                for c in 0..4 {
                    acc[c] += w * f64::from(src[base + c]);
                }
                ws += w;
            }
            let idx = row + x;
            tmp[idx] = acc;
            tmp_w[idx] = ws;
        }
    }

    // Separable vertical pass; fallback to mean only if a deep pixel has zero weight.
    let mean = fill_mean_baseline(src, mask);
    let mut out = src.to_vec();
    for y in 0..height {
        for x in 0..width {
            let idx = y * width + x;
            if mask[idx] == 0 {
                continue;
            }
            let mut acc = [0_f64; 4];
            let mut ws = 0_f64;
            for dy in -RADIUS..=RADIUS {
                let ny = y as i32 + dy;
                if ny < 0 || ny >= height as i32 {
                    continue;
                }
                let nidx = ny as usize * width + x;
                let w = weights[(dy + RADIUS) as usize];
                for c in 0..4 {
                    acc[c] += w * tmp[nidx][c];
                }
                ws += w * tmp_w[nidx];
            }
            let base = idx * 4;
            if ws > 1e-12 {
                for c in 0..4 {
                    out[base + c] = (acc[c] / ws).round().clamp(0.0, 255.0) as u8;
                }
            } else {
                out[base..base + 4].copy_from_slice(&mean[base..base + 4]);
            }
        }
    }
    out
}

#[derive(Debug, Clone, Copy)]
struct MaskMetrics {
    mae: f64,
    rmse: f64,
    psnr_db: f64,
}

fn evaluate_mask_metrics(truth: &[u8], candidate: &[u8], mask: &[u8]) -> MaskMetrics {
    let mut abs_sum = 0_f64;
    let mut sq_sum = 0_f64;
    let mut samples = 0_u64;
    for (i, &m) in mask.iter().enumerate() {
        if m == 0 {
            continue;
        }
        let base = i * 4;
        for c in 0..4 {
            let d = (f64::from(truth[base + c]) - f64::from(candidate[base + c])).abs();
            abs_sum += d;
            sq_sum += d * d;
            samples += 1;
        }
    }
    let mae = abs_sum / samples as f64;
    let mse = sq_sum / samples as f64;
    let rmse = mse.sqrt();
    let psnr_db = if mse <= 0.0 {
        99.0
    } else {
        (10.0 * ((255.0 * 255.0) / mse).log10()).clamp(0.0, 99.0)
    };
    MaskMetrics { mae, rmse, psnr_db }
}

fn count_red_object_pixels(rgba: &[u8], mask: &[u8]) -> usize {
    mask.iter()
        .enumerate()
        .filter(|&(i, &m)| {
            if m == 0 {
                return false;
            }
            let b = i * 4;
            rgba[b] > 180 && rgba[b + 1] < 80 && rgba[b + 2] < 80
        })
        .count()
}

fn count_magenta_pixels(rgba: &[u8], mask: &[u8]) -> usize {
    mask.iter()
        .enumerate()
        .filter(|&(i, &m)| {
            if m == 0 {
                return false;
            }
            let b = i * 4;
            rgba[b] > 180 && rgba[b + 1] < 80 && rgba[b + 2] > 180
        })
        .count()
}

fn count_valid_source_patches_exact(
    width: usize,
    height: usize,
    patch_radius: usize,
    fill_mask: &[u8],
    exclusion_mask: Option<&[u8]>,
) -> usize {
    let mut total = 0_usize;
    for qy in patch_radius..(height - patch_radius) {
        for qx in patch_radius..(width - patch_radius) {
            let mut valid = true;
            'patch: for dy in (qy - patch_radius)..=(qy + patch_radius) {
                for dx in (qx - patch_radius)..=(qx + patch_radius) {
                    let idx = dy * width + dx;
                    let excluded = exclusion_mask.is_some_and(|ex| ex[idx] > 0);
                    if fill_mask[idx] > 0 || excluded {
                        valid = false;
                        break 'patch;
                    }
                }
            }
            if valid {
                total += 1;
            }
        }
    }
    total
}

fn assert_outside_bit_exact(input: &[u8], output: &[u8], mask: &[u8]) {
    for (i, &m) in mask.iter().enumerate() {
        if m == 0 {
            let b = i * 4;
            assert_eq!(
                &input[b..b + 4],
                &output[b..b + 4],
                "non-masked pixel {i} must be bit-exact invariant"
            );
        }
    }
}

fn luma(px: &[u8]) -> f64 {
    0.2126 * f64::from(px[0]) + 0.7152 * f64::from(px[1]) + 0.0722 * f64::from(px[2])
}

fn max_boundary_luma_step(rgba: &[u8], width: usize, height: usize, mask: &[u8]) -> f64 {
    let mut max_step = 0.0_f64;
    for y in 0..height {
        for x in 0..width {
            let idx = y * width + x;
            if mask[idx] == 0 {
                continue;
            }
            let l0 = luma(&rgba[idx * 4..idx * 4 + 4]);
            let neighbors = [
                (x.checked_sub(1), Some(y)),
                (Some(x + 1), Some(y)),
                (Some(x), y.checked_sub(1)),
                (Some(x), Some(y + 1)),
            ];
            for (nx_opt, ny_opt) in neighbors {
                let (Some(nx), Some(ny)) = (nx_opt, ny_opt) else {
                    continue;
                };
                if nx >= width || ny >= height {
                    continue;
                }
                let nidx = ny * width + nx;
                if mask[nidx] == 0 {
                    let l1 = luma(&rgba[nidx * 4..nidx * 4 + 4]);
                    max_step = max_step.max((l0 - l1).abs());
                }
            }
        }
    }
    max_step
}

fn assert_structure_beats_baselines(
    label: &str,
    truth: &[u8],
    input: &[u8],
    width: u32,
    height: u32,
    mask: &[u8],
    config: &ContentAwareFillConfig,
) -> Vec<u8> {
    let res = content_aware_fill_rgba8(input, width, height, mask, None, config)
        .unwrap_or_else(|e| panic!("{label}: unexpected error: {e}"));
    assert_eq!(res.width, width);
    assert_eq!(res.height, height);
    assert_eq!(res.excluded_pixels, 0);
    assert!(res.iterations >= 1 && u64::from(res.iterations) <= res.filled_pixels);
    assert!(res.candidate_patches > 0);
    assert_outside_bit_exact(input, &res.rgba8, mask);
    assert_eq!(
        count_red_object_pixels(&res.rgba8, mask),
        0,
        "{label}: red unwanted object must be 0%"
    );

    let mean_out = fill_mean_baseline(input, mask);
    let gauss_out = fill_masked_gaussian_baseline(input, width as usize, height as usize, mask);
    let m_cfill = evaluate_mask_metrics(truth, &res.rgba8, mask);
    let m_mean = evaluate_mask_metrics(truth, &mean_out, mask);
    let m_gauss = evaluate_mask_metrics(truth, &gauss_out, mask);

    println!(
        "[{label}] cfill(MAE={:.2}, RMSE={:.2}, PSNR={:.2}dB) vs gauss(MAE={:.2}, RMSE={:.2}, PSNR={:.2}dB) vs mean(MAE={:.2}, RMSE={:.2}, PSNR={:.2}dB) iters={}",
        m_cfill.mae, m_cfill.rmse, m_cfill.psnr_db,
        m_gauss.mae, m_gauss.rmse, m_gauss.psnr_db,
        m_mean.mae, m_mean.rmse, m_mean.psnr_db,
        res.iterations
    );

    assert!(
        m_cfill.mae < m_gauss.mae && m_cfill.mae < m_mean.mae,
        "{label}: expected cfill MAE ({:.2}) < gauss ({:.2}) and mean ({:.2})",
        m_cfill.mae,
        m_gauss.mae,
        m_mean.mae
    );
    assert!(
        m_cfill.rmse <= m_gauss.rmse * 0.5 && m_cfill.rmse <= m_mean.rmse * 0.5,
        "{label}: expected cfill RMSE ({:.2}) <= 50% of gauss ({:.2}) and mean ({:.2})",
        m_cfill.rmse,
        m_gauss.rmse,
        m_mean.rmse
    );
    if !(m_cfill.psnr_db >= 99.0 && m_gauss.psnr_db >= 99.0) {
        assert!(
            m_cfill.psnr_db >= m_gauss.psnr_db + 6.0 && m_cfill.psnr_db >= m_mean.psnr_db + 6.0,
            "{label}: expected PSNR +6dB over baselines (cfill={:.2}, gauss={:.2}, mean={:.2})",
            m_cfill.psnr_db,
            m_gauss.psnr_db,
            m_mean.psnr_db
        );
    }
    res.rgba8
}

#[test]
fn scenario_1_structure_priority_restores_edges_stripes_and_grid() {
    let w = 96_usize;
    let h = 96_usize;
    let mx = 36_usize;
    let my = 36_usize;
    let mw = 24_usize;
    let mh = 24_usize;
    let config = ContentAwareFillConfig {
        patch_radius: 4,
        search_radius: 48,
        color_adaptation: 0.35,
        feather_px: 1,
        seed: 42,
        max_iterations: None,
    };

    // (a) Vertical straight edge (dark blue | warm cream).
    let mut truth_v = vec![0_u8; w * h * 4];
    for y in 0..h {
        for x in 0..w {
            let color = if x < w / 2 {
                [28, 52, 92, 255]
            } else {
                [235, 226, 204, 255]
            };
            let b = (y * w + x) * 4;
            truth_v[b..b + 4].copy_from_slice(&color);
        }
    }
    let mut in_v = truth_v.clone();
    let mut mask_v = vec![0_u8; w * h];
    paint_rect(
        &mut in_v,
        Some(&mut mask_v),
        w,
        mx,
        my,
        mw,
        mh,
        RED_OBJECT,
        255,
    );
    let out_v = assert_structure_beats_baselines(
        "vertical_edge",
        &truth_v,
        &in_v,
        w as u32,
        h as u32,
        &mask_v,
        &config,
    );
    for y in my..(my + mh) {
        let edge_x = (mx..mx + mw)
            .find(|&x| luma(&out_v[(y * w + x) * 4..(y * w + x) * 4 + 4]) > 140.0)
            .expect("vertical edge transition must exist inside every repaired row");
        assert!(
            edge_x.abs_diff(w / 2) <= 1,
            "vertical edge drifted on row {y}: got x={edge_x}, expected {}",
            w / 2
        );
    }

    // (b) Horizontal straight edge.
    let mut truth_h = vec![0_u8; w * h * 4];
    for y in 0..h {
        for x in 0..w {
            let color = if y < h / 2 {
                [32, 86, 128, 255]
            } else {
                [232, 214, 186, 255]
            };
            let b = (y * w + x) * 4;
            truth_h[b..b + 4].copy_from_slice(&color);
        }
    }
    let mut in_h = truth_h.clone();
    let mut mask_h = vec![0_u8; w * h];
    paint_rect(
        &mut in_h,
        Some(&mut mask_h),
        w,
        mx,
        my,
        mw,
        mh,
        RED_OBJECT,
        255,
    );
    let out_h = assert_structure_beats_baselines(
        "horizontal_edge",
        &truth_h,
        &in_h,
        w as u32,
        h as u32,
        &mask_h,
        &config,
    );
    for x in mx..(mx + mw) {
        let edge_y = (my..my + mh)
            .find(|&y| luma(&out_h[(y * w + x) * 4..(y * w + x) * 4 + 4]) > 140.0)
            .expect("horizontal edge transition must exist inside every repaired col");
        assert!(
            edge_y.abs_diff(h / 2) <= 1,
            "horizontal edge drifted on col {x}: got y={edge_y}, expected {}",
            h / 2
        );
    }

    // (c) Diagonal 45-degree straight edge.
    let mut truth_d = vec![0_u8; w * h * 4];
    for y in 0..h {
        for x in 0..w {
            let color = if x >= y {
                [30, 56, 88, 255]
            } else {
                [236, 228, 210, 255]
            };
            let b = (y * w + x) * 4;
            truth_d[b..b + 4].copy_from_slice(&color);
        }
    }
    let mut in_d = truth_d.clone();
    let mut mask_d = vec![0_u8; w * h];
    paint_rect(
        &mut in_d,
        Some(&mut mask_d),
        w,
        mx,
        my,
        mw,
        mh,
        RED_OBJECT,
        255,
    );
    let out_d = assert_structure_beats_baselines(
        "diagonal_edge",
        &truth_d,
        &in_d,
        w as u32,
        h as u32,
        &mask_d,
        &config,
    );
    for y in my..(my + mh) {
        let edge_x = (mx..mx + mw)
            .find(|&x| luma(&out_d[(y * w + x) * 4..(y * w + x) * 4 + 4]) < 140.0)
            .expect("diagonal edge transition must exist inside every repaired row");
        assert!(
            edge_x.abs_diff(y) <= 1,
            "diagonal edge drifted on row {y}: got x={edge_x}, expected {y}"
        );
    }

    // (d) Repeating stripes (period 8px).
    let mut truth_s = vec![0_u8; w * h * 4];
    for y in 0..h {
        for x in 0..w {
            let color = if (x / 4) % 2 == 0 {
                [24, 34, 48, 255]
            } else {
                [226, 224, 212, 255]
            };
            let b = (y * w + x) * 4;
            truth_s[b..b + 4].copy_from_slice(&color);
        }
    }
    let mut in_s = truth_s.clone();
    let mut mask_s = vec![0_u8; w * h];
    paint_rect(
        &mut in_s,
        Some(&mut mask_s),
        w,
        mx,
        my,
        mw,
        mh,
        RED_OBJECT,
        255,
    );
    assert_structure_beats_baselines(
        "stripes", &truth_s, &in_s, w as u32, h as u32, &mask_s, &config,
    );

    // (e) Checkerboard / grid texture (cell 8px, patch_radius = 4 -> 9x9 covers full phase).
    let mut truth_g = vec![0_u8; w * h * 4];
    for y in 0..h {
        for x in 0..w {
            let color = if ((x / 8) + (y / 8)) % 2 == 0 {
                [38, 66, 98, 255]
            } else {
                [224, 218, 200, 255]
            };
            let b = (y * w + x) * 4;
            truth_g[b..b + 4].copy_from_slice(&color);
        }
    }
    let mut in_g = truth_g.clone();
    let mut mask_g = vec![0_u8; w * h];
    paint_rect(
        &mut in_g,
        Some(&mut mask_g),
        w,
        mx,
        my,
        mw,
        mh,
        RED_OBJECT,
        255,
    );
    assert_structure_beats_baselines(
        "grid_checkerboard",
        &truth_g,
        &in_g,
        w as u32,
        h as u32,
        &mask_g,
        &config,
    );
}

#[test]
fn scenario_2_bit_exact_outside_strict_exclusion_perturbation_and_global_fallback() {
    let w = 96_usize;
    let h = 96_usize;
    let make_striped_bg = || {
        let mut buf = vec![0_u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let color = if (x / 6) % 2 == 0 {
                    [44, 72, 110, 255]
                } else {
                    [220, 214, 198, 255]
                };
                let b = (y * w + x) * 4;
                buf[b..b + 4].copy_from_slice(&color);
            }
        }
        buf
    };

    // 2a: 1px-adjacent magenta exclusion zone + non-255 positive mask values + overlap pixel.
    let mut img_a = make_striped_bg();
    let mut img_b = make_striped_bg();
    let mut fill_mask = vec![0_u8; w * h];
    let mut excl_mask = vec![0_u8; w * h];
    paint_rect(
        &mut img_a,
        Some(&mut fill_mask),
        w,
        36,
        36,
        24,
        24,
        RED_OBJECT,
        1,
    );
    paint_rect(&mut img_b, None, w, 36, 36, 24, 24, GREEN_ALT_OBJECT, 0);
    // Magenta block directly adjacent (touching x=36 from x=24..36), plus 2px overlap into hole.
    paint_rect(
        &mut img_a,
        Some(&mut excl_mask),
        w,
        24,
        34,
        14,
        28,
        MAGENTA_EXCLUDED,
        128,
    );
    paint_rect(&mut img_b, None, w, 24, 34, 14, 28, CYAN_ALT_EXCLUDED, 0);

    let cfg = ContentAwareFillConfig {
        patch_radius: 4,
        search_radius: 40,
        color_adaptation: 0.5,
        feather_px: 2,
        seed: 7,
        max_iterations: None,
    };
    let res_a = content_aware_fill_rgba8(
        &img_a,
        w as u32,
        h as u32,
        &fill_mask,
        Some(&excl_mask),
        &cfg,
    )
    .expect("adjacent exclusion fill must succeed");
    let res_b = content_aware_fill_rgba8(
        &img_b,
        w as u32,
        h as u32,
        &fill_mask,
        Some(&excl_mask),
        &cfg,
    )
    .expect("perturbed adjacent exclusion fill must succeed");

    assert_outside_bit_exact(&img_a, &res_a.rgba8, &fill_mask);
    assert_outside_bit_exact(&img_b, &res_b.rgba8, &fill_mask);
    assert_eq!(count_magenta_pixels(&res_a.rgba8, &fill_mask), 0);
    assert_eq!(count_red_object_pixels(&res_a.rgba8, &fill_mask), 0);
    assert_eq!(res_a.width, w as u32);
    assert_eq!(res_a.height, h as u32);
    assert_eq!(res_a.filled_pixels, (24 * 24) as u64);
    assert_eq!(res_a.excluded_pixels, (14 * 28) as u64);
    assert_eq!(
        res_a.candidate_patches,
        count_valid_source_patches_exact(
            w,
            h,
            cfg.patch_radius as usize,
            &fill_mask,
            Some(&excl_mask)
        )
    );
    assert!(res_a.iterations >= 1 && u64::from(res_a.iterations) <= res_a.filled_pixels);
    // Perturbation invariance: EVERY filled pixel (RGBA) must match bit-exact between A and B.
    for (i, &m) in fill_mask.iter().enumerate() {
        if m > 0 {
            let b = i * 4;
            assert_eq!(
                &res_a.rgba8[b..b + 4],
                &res_b.rgba8[b..b + 4],
                "perturbation invariance failed at hole pixel {i}"
            );
        }
    }

    // 2b: Thick 16px exclusion ring on all 4 sides wider than search_radius = 12
    //     forces empty initial template + local_valid == 0 -> global valid pool fallback.
    let mut ring_a = make_striped_bg();
    let mut ring_b = make_striped_bg();
    let mut ring_fill = vec![0_u8; w * h];
    let mut ring_excl = vec![0_u8; w * h];
    // Exclusion ring covers [24..72, 24..72]; hole covers [40..56, 40..56] -> 16px wall on all 4 sides.
    paint_rect(
        &mut ring_a,
        Some(&mut ring_excl),
        w,
        24,
        24,
        48,
        48,
        MAGENTA_EXCLUDED,
        255,
    );
    paint_rect(&mut ring_b, None, w, 24, 24, 48, 48, CYAN_ALT_EXCLUDED, 0);
    paint_rect(
        &mut ring_a,
        Some(&mut ring_fill),
        w,
        40,
        40,
        16,
        16,
        RED_OBJECT,
        255,
    );
    paint_rect(&mut ring_b, None, w, 40, 40, 16, 16, GREEN_ALT_OBJECT, 0);
    // Clear exclusion inside the hole? No, even if ring_excl covers the ring only:
    for y in 40..56 {
        for x in 40..56 {
            ring_excl[y * w + x] = 0;
        }
    }

    let ring_cfg = ContentAwareFillConfig {
        patch_radius: 4,
        search_radius: 12,
        color_adaptation: 0.5,
        feather_px: 2,
        seed: 11,
        max_iterations: None,
    };
    let res_ra = content_aware_fill_rgba8(
        &ring_a,
        w as u32,
        h as u32,
        &ring_fill,
        Some(&ring_excl),
        &ring_cfg,
    )
    .expect("global fallback with thick exclusion ring must succeed");
    let res_rb = content_aware_fill_rgba8(
        &ring_b,
        w as u32,
        h as u32,
        &ring_fill,
        Some(&ring_excl),
        &ring_cfg,
    )
    .expect("perturbed global fallback must succeed");

    assert_outside_bit_exact(&ring_a, &res_ra.rgba8, &ring_fill);
    assert_eq!(count_magenta_pixels(&res_ra.rgba8, &ring_fill), 0);
    assert_eq!(count_red_object_pixels(&res_ra.rgba8, &ring_fill), 0);
    assert_eq!(res_ra.width, w as u32);
    assert_eq!(res_ra.height, h as u32);
    assert_eq!(res_ra.filled_pixels, (16 * 16) as u64);
    assert_eq!(res_ra.excluded_pixels, (48 * 48 - 16 * 16) as u64);
    assert_eq!(res_ra.candidate_patches, 4608);
    assert_eq!(
        res_ra.candidate_patches,
        count_valid_source_patches_exact(
            w,
            h,
            ring_cfg.patch_radius as usize,
            &ring_fill,
            Some(&ring_excl)
        )
    );
    assert!(res_ra.iterations >= 1 && u64::from(res_ra.iterations) <= res_ra.filled_pixels);
    for (i, &m) in ring_fill.iter().enumerate() {
        if m > 0 {
            let b = i * 4;
            assert_eq!(&res_ra.rgba8[b..b + 4], &res_rb.rgba8[b..b + 4]);
        }
    }

    // 2c: Hole touching canvas border (top-left corner).
    let mut corner = make_striped_bg();
    let mut corner_mask = vec![0_u8; w * h];
    paint_rect(
        &mut corner,
        Some(&mut corner_mask),
        w,
        0,
        0,
        14,
        14,
        RED_OBJECT,
        255,
    );
    let corner_res =
        content_aware_fill_rgba8(&corner, w as u32, h as u32, &corner_mask, None, &cfg)
            .expect("corner hole touching canvas border must succeed");
    assert_outside_bit_exact(&corner, &corner_res.rgba8, &corner_mask);
    assert_eq!(count_red_object_pixels(&corner_res.rgba8, &corner_mask), 0);
}

#[test]
fn scenario_3_gradient_color_adaptation_and_straight_alpha_preservation() {
    let w = 128_usize;
    let h = 96_usize;
    let cx = 64.0_f64;
    let cy = 48.0_f64;
    let mut truth = vec![0_u8; w * h * 4];
    // Radial dome gradient: brightest at center where the hole sits, so every valid
    // source patch outside the hole is strictly darker — clearly testing color adaptation.
    for y in 0..h {
        for x in 0..w {
            let dx = (x as f64 - cx) / 64.0;
            let dy = (y as f64 - cy) / 48.0;
            let t = (dx * dx + dy * dy).sqrt().clamp(0.0, 1.0);
            let lum = (224.0 - 150.0 * t).round().clamp(0.0, 255.0) as u8;
            let b = (y * w + x) * 4;
            truth[b..b + 4].copy_from_slice(&[lum, lum, lum, 255]);
        }
    }
    let mut input = truth.clone();
    let mut mask = vec![0_u8; w * h];
    paint_rect(
        &mut input,
        Some(&mut mask),
        w,
        52,
        36,
        24,
        24,
        RED_OBJECT,
        255,
    );

    let cfg_adapt = ContentAwareFillConfig {
        patch_radius: 4,
        search_radius: 48,
        color_adaptation: 0.6,
        feather_px: 2,
        seed: 5,
        max_iterations: None,
    };
    let cfg_no_adapt = ContentAwareFillConfig {
        color_adaptation: 0.0,
        ..cfg_adapt
    };
    let cfg_no_feather = ContentAwareFillConfig {
        feather_px: 0,
        ..cfg_adapt
    };

    let res_adapt = content_aware_fill_rgba8(&input, w as u32, h as u32, &mask, None, &cfg_adapt)
        .expect("gradient fill with adaptation must succeed");
    let res_no_adapt =
        content_aware_fill_rgba8(&input, w as u32, h as u32, &mask, None, &cfg_no_adapt)
            .expect("gradient fill without adaptation must succeed");
    let res_no_feather =
        content_aware_fill_rgba8(&input, w as u32, h as u32, &mask, None, &cfg_no_feather)
            .expect("gradient fill with feather_px=0 must succeed");

    assert_outside_bit_exact(&input, &res_adapt.rgba8, &mask);
    assert_outside_bit_exact(&input, &res_no_feather.rgba8, &mask);
    assert_eq!(count_red_object_pixels(&res_adapt.rgba8, &mask), 0);
    assert_eq!(count_red_object_pixels(&res_no_feather.rgba8, &mask), 0);

    let m_adapt = evaluate_mask_metrics(&truth, &res_adapt.rgba8, &mask);
    let m_no_adapt = evaluate_mask_metrics(&truth, &res_no_adapt.rgba8, &mask);
    let m_no_feather = evaluate_mask_metrics(&truth, &res_no_feather.rgba8, &mask);
    let gauss = fill_masked_gaussian_baseline(&input, w, h, &mask);
    let m_gauss = evaluate_mask_metrics(&truth, &gauss, &mask);
    let step_adapt = max_boundary_luma_step(&res_adapt.rgba8, w, h, &mask);
    let step_no_adapt = max_boundary_luma_step(&res_no_adapt.rgba8, w, h, &mask);

    println!(
        "[radial_gradient] adapt(RMSE={:.2}, step={:.2}) no_adapt(RMSE={:.2}, step={:.2}) no_feather(RMSE={:.2}) gauss(RMSE={:.2})",
        m_adapt.rmse, step_adapt, m_no_adapt.rmse, step_no_adapt, m_no_feather.rmse, m_gauss.rmse
    );

    assert!(
        step_adapt <= 18.0,
        "expected boundary max luma step <= 18.0, got {step_adapt:.2}"
    );
    assert!(
        m_adapt.rmse <= m_no_adapt.rmse && step_adapt <= step_no_adapt,
        "color_adaptation=0.6 must not worsen RMSE or boundary step"
    );
    assert!(
        m_adapt.rmse < m_no_adapt.rmse || step_adapt < step_no_adapt,
        "color_adaptation=0.6 must strictly improve RMSE or boundary step over 0.0"
    );
    assert!(
        m_no_feather.rmse <= m_gauss.rmse,
        "feather_px=0 RMSE ({:.2}) must not exceed Gaussian baseline ({:.2})",
        m_no_feather.rmse,
        m_gauss.rmse
    );

    // 3b: Outside semi-transparent (a=128) and transparent with hidden bright red RGB (255,0,0,0).
    let mut alpha_img = vec![[110_u8, 140, 175, 255]; w * h]
        .into_iter()
        .flatten()
        .collect::<Vec<u8>>();
    paint_rect(
        &mut alpha_img,
        None,
        w,
        4,
        4,
        24,
        24,
        [80, 180, 220, 128],
        0,
    );
    // Place hidden-red vs hidden-green transparent pixels right next to the hole
    // and assert perturbation invariance (0 indirect leakage from hidden RGB behind alpha=0).
    let mut alpha_img_alt = alpha_img.clone();
    paint_rect(&mut alpha_img, None, w, 46, 36, 6, 24, [255, 0, 0, 0], 0);
    paint_rect(
        &mut alpha_img_alt,
        None,
        w,
        46,
        36,
        6,
        24,
        [0, 255, 0, 0],
        0,
    );
    let mut alpha_mask = vec![0_u8; w * h];
    paint_rect(
        &mut alpha_img,
        Some(&mut alpha_mask),
        w,
        52,
        36,
        24,
        24,
        RED_OBJECT,
        255,
    );
    paint_rect(&mut alpha_img_alt, None, w, 52, 36, 24, 24, RED_OBJECT, 0);
    let alpha_res = content_aware_fill_rgba8(
        &alpha_img,
        w as u32,
        h as u32,
        &alpha_mask,
        None,
        &cfg_adapt,
    )
    .expect("alpha preservation fill must succeed");
    let alpha_res_alt = content_aware_fill_rgba8(
        &alpha_img_alt,
        w as u32,
        h as u32,
        &alpha_mask,
        None,
        &cfg_adapt,
    )
    .expect("perturbed hidden-RGB alpha preservation fill must succeed");
    assert_outside_bit_exact(&alpha_img, &alpha_res.rgba8, &alpha_mask);
    assert_eq!(count_red_object_pixels(&alpha_res.rgba8, &alpha_mask), 0);
    for (i, &m) in alpha_mask.iter().enumerate() {
        if m > 0 {
            let b = i * 4;
            assert_eq!(
                &alpha_res.rgba8[b..b + 4],
                &alpha_res_alt.rgba8[b..b + 4],
                "hidden RGB behind alpha=0 leaked into filled pixel {i}"
            );
        }
    }

    // 3b-2: Hole straddling opaque white / fully transparent boundary with feather_px > 0
    // must not produce a dark/black halo on feathered semi-transparent pixels.
    let mut split_alpha = vec![0_u8; 64 * 64 * 4];
    for y in 0..64 {
        for x in 0..64 {
            let c = if x < 32 {
                [255_u8, 255, 255, 255]
            } else {
                [0, 0, 0, 0]
            };
            let b = (y * 64 + x) * 4;
            split_alpha[b..b + 4].copy_from_slice(&c);
        }
    }
    let mut split_mask = vec![0_u8; 64 * 64];
    paint_rect(
        &mut split_alpha,
        Some(&mut split_mask),
        64,
        24,
        24,
        16,
        16,
        RED_OBJECT,
        255,
    );
    let split_res = content_aware_fill_rgba8(
        &split_alpha,
        64,
        64,
        &split_mask,
        None,
        &ContentAwareFillConfig {
            feather_px: 2,
            ..cfg_adapt
        },
    )
    .expect("opaque/transparent boundary hole fill must succeed");
    assert_outside_bit_exact(&split_alpha, &split_res.rgba8, &split_mask);
    for (i, &m) in split_mask.iter().enumerate() {
        if m > 0 {
            let b = i * 4;
            let [r, g, bl, a] = [
                split_res.rgba8[b],
                split_res.rgba8[b + 1],
                split_res.rgba8[b + 2],
                split_res.rgba8[b + 3],
            ];
            if a == 0 {
                assert_eq!(
                    [r, g, bl],
                    [0, 0, 0],
                    "transparent output must not hide RGB"
                );
            } else {
                assert!(
                    r >= 240 && g >= 240 && bl >= 240,
                    "dark halo detected at opaque/transparent seam pixel {i}: RGBA=({r},{g},{bl},{a})"
                );
            }
        }
    }

    // 3c: Hole inside semi-transparent (alpha = 128) background keeps every filled pixel in 128 ± 16.
    let mut semi = vec![[90_u8, 130, 180, 128]; 64 * 64]
        .into_iter()
        .flatten()
        .collect::<Vec<u8>>();
    let mut semi_mask = vec![0_u8; 64 * 64];
    paint_rect(
        &mut semi,
        Some(&mut semi_mask),
        64,
        22,
        22,
        20,
        20,
        RED_OBJECT,
        255,
    );
    let semi_res = content_aware_fill_rgba8(&semi, 64, 64, &semi_mask, None, &cfg_adapt)
        .expect("semi-transparent hole fill must succeed");
    assert_outside_bit_exact(&semi, &semi_res.rgba8, &semi_mask);
    for (i, &m) in semi_mask.iter().enumerate() {
        if m > 0 {
            let a = semi_res.rgba8[i * 4 + 3];
            assert!(
                a.abs_diff(128) <= 16,
                "expected filled semi-transparent alpha within 128±16, got {a}"
            );
        }
    }

    // 3d: Hole inside fully transparent (alpha = 0) background fills every pixel with alpha == 0.
    let mut zero = vec![[255_u8, 0, 0, 0]; 64 * 64]
        .into_iter()
        .flatten()
        .collect::<Vec<u8>>();
    let mut zero_mask = vec![0_u8; 64 * 64];
    paint_rect(
        &mut zero,
        Some(&mut zero_mask),
        64,
        22,
        22,
        20,
        20,
        RED_OBJECT,
        255,
    );
    let zero_res = content_aware_fill_rgba8(&zero, 64, 64, &zero_mask, None, &cfg_adapt)
        .expect("transparent hole fill must succeed");
    assert_outside_bit_exact(&zero, &zero_res.rgba8, &zero_mask);
    for (i, &m) in zero_mask.iter().enumerate() {
        if m > 0 {
            assert_eq!(zero_res.rgba8[i * 4 + 3], 0);
        }
    }
}

#[test]
fn scenario_4_determinism_seed_boundaries_and_invalid_input_guards() {
    let w = 48_usize;
    let h = 48_usize;
    let mut img = vec![0_u8; w * h * 4];
    for y in 0..h {
        for x in 0..w {
            let c = if (x + y) % 8 < 4 {
                [50, 90, 140, 255]
            } else {
                [210, 200, 180, 255]
            };
            let b = (y * w + x) * 4;
            img[b..b + 4].copy_from_slice(&c);
        }
    }
    let mut mask = vec![0_u8; w * h];
    paint_rect(
        &mut img,
        Some(&mut mask),
        w,
        16,
        16,
        16,
        16,
        RED_OBJECT,
        255,
    );
    let cfg = ContentAwareFillConfig {
        seed: 12345,
        ..ContentAwareFillConfig::default()
    };

    // Determinism across repeated runs.
    let run1 = content_aware_fill_rgba8(&img, w as u32, h as u32, &mask, None, &cfg).unwrap();
    let run2 = content_aware_fill_rgba8(&img, w as u32, h as u32, &mask, None, &cfg).unwrap();
    assert_eq!(run1, run2);

    // Seed participates in tie-breaking on an equidistant exclusion-ring geometry without hurting determinism.
    let mut sym_img = vec![0_u8; 48 * 48 * 4];
    for y in 0..48 {
        for x in 0..48 {
            let color = if x < 24 {
                [80_u8, 120, 160, 255]
            } else {
                [210, 190, 130, 255]
            };
            let b = (y * 48 + x) * 4;
            sym_img[b..b + 4].copy_from_slice(&color);
        }
    }
    let mut sym_excl = vec![0_u8; 48 * 48];
    let mut sym_mask = vec![0_u8; 48 * 48];
    paint_rect(
        &mut sym_img,
        Some(&mut sym_excl),
        48,
        12,
        12,
        24,
        24,
        MAGENTA_EXCLUDED,
        255,
    );
    paint_rect(
        &mut sym_img,
        Some(&mut sym_mask),
        48,
        20,
        20,
        8,
        8,
        RED_OBJECT,
        255,
    );
    for y in 20..28 {
        for x in 20..28 {
            sym_excl[y * 48 + x] = 0;
        }
    }
    let s_first = content_aware_fill_rgba8(
        &sym_img,
        48,
        48,
        &sym_mask,
        Some(&sym_excl),
        &ContentAwareFillConfig { seed: 1, ..cfg },
    )
    .unwrap();
    let s_repeat = content_aware_fill_rgba8(
        &sym_img,
        48,
        48,
        &sym_mask,
        Some(&sym_excl),
        &ContentAwareFillConfig { seed: 1, ..cfg },
    )
    .unwrap();
    assert_eq!(s_first, s_repeat);
    let saw_different_seed_output = (2_u64..=32).any(|seed| {
        let candidate = content_aware_fill_rgba8(
            &sym_img,
            48,
            48,
            &sym_mask,
            Some(&sym_excl),
            &ContentAwareFillConfig { seed, ..cfg },
        )
        .unwrap();
        assert_eq!(count_red_object_pixels(&candidate.rgba8, &sym_mask), 0);
        assert_eq!(count_magenta_pixels(&candidate.rgba8, &sym_mask), 0);
        candidate.rgba8 != s_first.rgba8
    });
    assert!(
        saw_different_seed_output,
        "seed must actively participate in deterministic tie-breaking on symmetric ties"
    );

    // Exact max_iterations boundary: `exact` succeeds identically, `exact - 1` fails.
    let exact = run1.iterations;
    let exact_ok = content_aware_fill_rgba8(
        &img,
        w as u32,
        h as u32,
        &mask,
        None,
        &ContentAwareFillConfig {
            max_iterations: Some(exact),
            ..cfg
        },
    )
    .expect("exact max_iterations must succeed");
    assert_eq!(exact_ok, run1);
    assert!(
        exact > 1,
        "expected multi-iteration fill to test exact-1 boundary"
    );
    let too_few = content_aware_fill_rgba8(
        &img,
        w as u32,
        h as u32,
        &mask,
        None,
        &ContentAwareFillConfig {
            max_iterations: Some(exact - 1),
            ..cfg
        },
    );
    assert!(matches!(too_few, Err(RenderError::InvalidRequest(_))));

    // All invalid / malformed / out-of-budget inputs must be rejected explicitly.
    let empty_mask = vec![0_u8; w * h];
    assert!(matches!(
        content_aware_fill_rgba8(&img, w as u32, h as u32, &empty_mask, None, &cfg),
        Err(RenderError::InvalidRequest(_))
    ));

    let full_mask = vec![255_u8; w * h];
    assert!(matches!(
        content_aware_fill_rgba8(&img, w as u32, h as u32, &full_mask, None, &cfg),
        Err(RenderError::InvalidRequest(_))
    ));

    // Valid fill_mask alone, depleted to 0 candidate patches once exclusion_mask is applied.
    let mut almost_all_excl = vec![255_u8; w * h];
    almost_all_excl[0] = 0; // only a single pixel left, far smaller than 9x9 patch
    assert!(matches!(
        content_aware_fill_rgba8(
            &img,
            w as u32,
            h as u32,
            &mask,
            Some(&almost_all_excl),
            &cfg
        ),
        Err(RenderError::InvalidRequest(_))
    ));

    // Buffer length mismatches & zero / overflow / >16M px budget.
    assert!(matches!(
        content_aware_fill_rgba8(&img[..img.len() - 4], w as u32, h as u32, &mask, None, &cfg),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        content_aware_fill_rgba8(
            &img,
            w as u32,
            h as u32,
            &mask[..mask.len() - 1],
            None,
            &cfg
        ),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        content_aware_fill_rgba8(
            &img,
            w as u32,
            h as u32,
            &mask,
            Some(&vec![0_u8; w * h - 1]),
            &cfg
        ),
        Err(RenderError::InvalidRequest(_))
    ));
    for (bw, bh) in [
        (0_u32, 0_u32),
        (0, 32),
        (32, 0),
        (4097, 4096),
        (u32::MAX, 2),
    ] {
        assert!(
            matches!(
                content_aware_fill_rgba8(&[], bw, bh, &[], None, &cfg),
                Err(RenderError::InvalidRequest(_))
            ),
            "expected budget/dim rejection for {bw}x{bh}"
        );
    }
    assert_eq!(MAX_CONTENT_AWARE_FILL_PIXELS, 16 * 1024 * 1024);
    // Exact budget boundary (4096x4096 = 16,777,216) must pass budget check and fail on buffer length.
    let at_budget_err = content_aware_fill_rgba8(&[], 4096, 4096, &[], None, &cfg)
        .expect_err("empty buffer for 4096x4096 must fail on length mismatch");
    match at_budget_err {
        RenderError::InvalidRequest(msg) => assert!(
            msg.contains("RGBA8 buffer length"),
            "expected length error at exact 16M budget, got: {msg}"
        ),
        other => panic!("unexpected error variant: {other:?}"),
    }

    // Invalid config ranges and non-finite color_adaptation.
    let bad_configs = [
        ContentAwareFillConfig {
            patch_radius: 0,
            ..cfg
        },
        ContentAwareFillConfig {
            patch_radius: MIN_PATCH_RADIUS - 1,
            ..cfg
        },
        ContentAwareFillConfig {
            patch_radius: MAX_PATCH_RADIUS + 1,
            ..cfg
        },
        ContentAwareFillConfig {
            search_radius: 0,
            ..cfg
        },
        ContentAwareFillConfig {
            search_radius: MIN_SEARCH_RADIUS - 1,
            ..cfg
        },
        ContentAwareFillConfig {
            search_radius: MAX_SEARCH_RADIUS + 1,
            ..cfg
        },
        ContentAwareFillConfig {
            feather_px: MAX_FEATHER_PX + 1,
            ..cfg
        },
        ContentAwareFillConfig {
            color_adaptation: f32::NAN,
            ..cfg
        },
        ContentAwareFillConfig {
            color_adaptation: f32::INFINITY,
            ..cfg
        },
        ContentAwareFillConfig {
            color_adaptation: f32::NEG_INFINITY,
            ..cfg
        },
        ContentAwareFillConfig {
            color_adaptation: -0.01,
            ..cfg
        },
        ContentAwareFillConfig {
            color_adaptation: 1.01,
            ..cfg
        },
        ContentAwareFillConfig {
            max_iterations: Some(0),
            ..cfg
        },
    ];
    for bad in &bad_configs {
        assert!(
            matches!(
                content_aware_fill_rgba8(&img, w as u32, h as u32, &mask, None, bad),
                Err(RenderError::InvalidRequest(_))
            ),
            "expected InvalidRequest for {bad:?}"
        );
    }

    // Valid min/max parameter bounds on a small image + 16x16 tiny normal case.
    let mut tiny = vec![[70_u8, 130, 170, 255]; 16 * 16]
        .into_iter()
        .flatten()
        .collect::<Vec<u8>>();
    let mut tiny_mask = vec![0_u8; 16 * 16];
    paint_rect(
        &mut tiny,
        Some(&mut tiny_mask),
        16,
        6,
        6,
        4,
        4,
        RED_OBJECT,
        255,
    );
    let tiny_min = content_aware_fill_rgba8(
        &tiny,
        16,
        16,
        &tiny_mask,
        None,
        &ContentAwareFillConfig {
            patch_radius: MIN_PATCH_RADIUS,
            search_radius: MIN_SEARCH_RADIUS,
            color_adaptation: 0.0,
            feather_px: 0,
            seed: 0,
            max_iterations: None,
        },
    )
    .expect("tiny min-bounds config must succeed");
    assert_outside_bit_exact(&tiny, &tiny_min.rgba8, &tiny_mask);
    assert_eq!(count_red_object_pixels(&tiny_min.rgba8, &tiny_mask), 0);

    let mut max_img = vec![[60_u8, 110, 160, 255]; 96 * 96]
        .into_iter()
        .flatten()
        .collect::<Vec<u8>>();
    let mut max_mask = vec![0_u8; 96 * 96];
    paint_rect(
        &mut max_img,
        Some(&mut max_mask),
        96,
        40,
        40,
        16,
        16,
        RED_OBJECT,
        255,
    );
    let max_bounds = content_aware_fill_rgba8(
        &max_img,
        96,
        96,
        &max_mask,
        None,
        &ContentAwareFillConfig {
            patch_radius: MAX_PATCH_RADIUS,
            search_radius: MAX_SEARCH_RADIUS,
            color_adaptation: 1.0,
            feather_px: MAX_FEATHER_PX,
            seed: 9,
            max_iterations: None,
        },
    )
    .expect("max-bounds config must succeed");
    assert_outside_bit_exact(&max_img, &max_bounds.rgba8, &max_mask);
    assert_eq!(count_red_object_pixels(&max_bounds.rgba8, &max_mask), 0);

    // Large search_radius=96 on 224x224 exceeds COARSE_TO_FINE_CANDIDATE_THRESHOLD (12_000).
    assert_eq!(COARSE_TO_FINE_CANDIDATE_THRESHOLD, 12_000);
    let lw = 224_usize;
    let lh = 224_usize;
    let mut big = vec![0_u8; lw * lh * 4];
    for y in 0..lh {
        for x in 0..lw {
            let c = if x < lw / 2 {
                [36, 60, 96, 255]
            } else {
                [230, 222, 202, 255]
            };
            let b = (y * lw + x) * 4;
            big[b..b + 4].copy_from_slice(&c);
        }
    }
    let mut big_mask = vec![0_u8; lw * lh];
    paint_rect(
        &mut big,
        Some(&mut big_mask),
        lw,
        100,
        100,
        24,
        24,
        RED_OBJECT,
        255,
    );
    let big_res = content_aware_fill_rgba8(
        &big,
        lw as u32,
        lh as u32,
        &big_mask,
        None,
        &ContentAwareFillConfig {
            patch_radius: 4,
            search_radius: 96,
            color_adaptation: 0.35,
            feather_px: 1,
            seed: 3,
            max_iterations: None,
        },
    )
    .expect("coarse-to-fine search_radius=96 must succeed");
    assert!(big_res.candidate_patches > COARSE_TO_FINE_CANDIDATE_THRESHOLD);
    assert_outside_bit_exact(&big, &big_res.rgba8, &big_mask);
    assert_eq!(count_red_object_pixels(&big_res.rgba8, &big_mask), 0);
}
