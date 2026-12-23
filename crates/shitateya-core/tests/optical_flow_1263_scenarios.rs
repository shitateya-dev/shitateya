use shitateya_core::features::timeline::domain::{
    compute_occlusion_mask, detect_scene_cut_score, estimate_optical_flow, interpolate_frame,
    interpolate_frame_with_flow, plan_retime_frames, OpticalFlowConfig, OpticalFlowField,
    TimelineError, DEFAULT_SCENE_CUT_THRESHOLD, MAX_OPTICAL_FLOW_PIXELS, MAX_RETIME_OUTPUT_FRAMES,
};

#[derive(Debug, Clone, Copy)]
struct ImageMetrics {
    mae: f64,
    rmse: f64,
    psnr_db: f64,
}

fn compute_metrics(pred: &[u8], truth: &[u8]) -> ImageMetrics {
    assert_eq!(pred.len(), truth.len());
    let n = pred.len() as f64;
    let mut abs_sum = 0.0f64;
    let mut sq_sum = 0.0f64;
    for (p, t) in pred.iter().zip(truth.iter()) {
        let diff = *p as f64 - *t as f64;
        abs_sum += diff.abs();
        sq_sum += diff * diff;
    }
    let mae = abs_sum / n;
    let mse = sq_sum / n;
    let rmse = mse.sqrt();
    let psnr_db = if mse <= 1e-12 {
        99.99
    } else {
        10.0 * ((255.0f64 * 255.0) / mse).log10()
    };
    ImageMetrics { mae, rmse, psnr_db }
}

fn compute_roi_metrics(
    pred: &[u8],
    truth: &[u8],
    width: usize,
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
) -> ImageMetrics {
    let mut abs_sum = 0.0f64;
    let mut sq_sum = 0.0f64;
    let mut count = 0.0f64;
    for y in y0..y1 {
        for x in x0..x1 {
            let base = (y * width + x) * 4;
            for c in 0..4 {
                let diff = pred[base + c] as f64 - truth[base + c] as f64;
                abs_sum += diff.abs();
                sq_sum += diff * diff;
                count += 1.0;
            }
        }
    }
    let mae = abs_sum / count;
    let mse = sq_sum / count;
    let rmse = mse.sqrt();
    let psnr_db = if mse <= 1e-12 {
        99.99
    } else {
        10.0 * ((255.0f64 * 255.0) / mse).log10()
    };
    ImageMetrics { mae, rmse, psnr_db }
}

fn crossfade_rgba(a: &[u8], b: &[u8], t: f64) -> Vec<u8> {
    a.iter()
        .zip(b.iter())
        .map(|(va, vb)| ((*va as f64) * (1.0 - t) + (*vb as f64) * t).round() as u8)
        .collect()
}

fn hold_rgba(a: &[u8], b: &[u8], t: f64) -> Vec<u8> {
    if t < 0.5 {
        a.to_vec()
    } else {
        b.to_vec()
    }
}

fn median(values: &mut [f64]) -> f64 {
    values.sort_by(|a, b| a.total_cmp(b));
    let mid = values.len() / 2;
    if values.len().is_multiple_of(2) {
        0.5 * (values[mid - 1] + values[mid])
    } else {
        values[mid]
    }
}

fn roi_median_flow(
    flow: &OpticalFlowField,
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
) -> (f64, f64) {
    let w = flow.width as usize;
    let mut xs = Vec::new();
    let mut ys = Vec::new();
    for y in y0..y1 {
        for x in x0..x1 {
            let idx = y * w + x;
            xs.push(flow.dx[idx] as f64);
            ys.push(flow.dy[idx] as f64);
        }
    }
    (median(&mut xs), median(&mut ys))
}

fn print_bench_row(name: &str, opt: ImageMetrics, xfade: ImageMetrics, hold: ImageMetrics) {
    println!(
        "[BENCH] {name:<28} | OF MAE={:5.2} RMSE={:5.2} PSNR={:5.2}dB | XF MAE={:5.2} PSNR={:5.2}dB (+{:5.2}dB) | HD MAE={:5.2} PSNR={:5.2}dB (+{:5.2}dB)",
        opt.mae,
        opt.rmse,
        opt.psnr_db,
        xfade.mae,
        xfade.psnr_db,
        opt.psnr_db - xfade.psnr_db,
        hold.mae,
        hold.psnr_db,
        opt.psnr_db - hold.psnr_db,
    );
}

fn sample_rich_texture(x: f64, y: f64) -> [u8; 4] {
    let w1 = (x * 0.19).sin() * (y * 0.17).cos();
    let w2 = ((x * 0.11 + y * 0.13) * 1.4).sin();
    let w3 = ((x - 42.0) * 0.08).cos() * ((y - 31.0) * 0.09).sin();
    let checker = ((x * 0.12).sin() * (y * 0.12).sin()).tanh();
    let r = (128.0 + 70.0 * w1 + 35.0 * w2 + 20.0 * checker).clamp(0.0, 255.0);
    let g = (128.0 + 60.0 * w2 + 40.0 * w3 - 25.0 * checker).clamp(0.0, 255.0);
    let b = (128.0 + 65.0 * w3 - 35.0 * w1 + 25.0 * checker).clamp(0.0, 255.0);
    [r.round() as u8, g.round() as u8, b.round() as u8, 255]
}

fn sample_background_texture(x: f64, y: f64) -> [u8; 4] {
    let v1 = (x * 0.09).sin() * (y * 0.08).cos();
    let v2 = (x * 0.05 - y * 0.07).cos();
    let r = (72.0 + 28.0 * v1 + 14.0 * v2).clamp(0.0, 255.0);
    let g = (94.0 + 24.0 * v2 - 12.0 * v1).clamp(0.0, 255.0);
    let b = (118.0 + 30.0 * v1 - 10.0 * v2).clamp(0.0, 255.0);
    [r.round() as u8, g.round() as u8, b.round() as u8, 255]
}

fn sample_foreground_texture(lx: f64, ly: f64) -> [u8; 4] {
    let stripe = ((lx * 0.35).sin() * 0.6 + (ly * 0.31).cos() * 0.4).clamp(-1.0, 1.0);
    let rim = (lx.abs() * 0.08 + ly.abs() * 0.08).sin();
    let r = (220.0 + 28.0 * stripe).clamp(0.0, 255.0);
    let g = (110.0 + 55.0 * rim + 25.0 * stripe).clamp(0.0, 255.0);
    let b = (60.0 + 40.0 * (-stripe)).clamp(0.0, 255.0);
    [r.round() as u8, g.round() as u8, b.round() as u8, 255]
}

fn render_shifted_rich(width: usize, height: usize, dx: f64, dy: f64) -> Vec<u8> {
    let mut out = vec![0u8; width * height * 4];
    for y in 0..height {
        for x in 0..width {
            let px = sample_rich_texture(x as f64 - dx, y as f64 - dy);
            let i = (y * width + x) * 4;
            out[i..i + 4].copy_from_slice(&px);
        }
    }
    out
}

/// Equal Rec.709 luminance red-vs-green texture pattern.
/// Both base colors share luminance ~78.3/255:
/// red  = [220, 40, 40] -> 0.2126*220 + 0.7152*40 + 0.0722*40 = 78.268
/// green= [ 25, 98, 40] -> 0.2126*25  + 0.7152*98 + 0.0722*40 = 78.293
fn render_shifted_isoluminant(width: usize, height: usize, dx: f64, dy: f64) -> Vec<u8> {
    let mut out = vec![0u8; width * height * 4];
    for y in 0..height {
        for x in 0..width {
            let sx = x as f64 - dx;
            let sy = y as f64 - dy;
            // Multi-frequency non-aliased pattern sharing constant Rec.709 luma (~78.3/255).
            let w1 = (sx * 0.13).sin() * (sy * 0.11).cos();
            let w2 = ((sx - 37.0) * 0.09 + (sy - 29.0) * 0.07).cos();
            let w3 = ((sx * 0.06 - sy * 0.08) + 0.7).sin();
            let m = (0.5 + 0.22 * w1 + 0.16 * w2 + 0.12 * w3).clamp(0.0, 1.0);
            let r = (25.0 + (220.0 - 25.0) * m).round() as u8;
            let g = (98.0 + (40.0 - 98.0) * m).round() as u8;
            let i = (y * width + x) * 4;
            out[i..i + 4].copy_from_slice(&[r, g, 40, 255]);
        }
    }
    out
}

fn render_fg_over_bg(
    width: usize,
    height: usize,
    fg_cx: f64,
    fg_cy: f64,
    half_w: f64,
    half_h: f64,
) -> Vec<u8> {
    let mut out = vec![0u8; width * height * 4];
    for y in 0..height {
        for x in 0..width {
            let lx = x as f64 - fg_cx;
            let ly = y as f64 - fg_cy;
            let px = if lx.abs() <= half_w && ly.abs() <= half_h {
                sample_foreground_texture(lx, ly)
            } else {
                sample_background_texture(x as f64, y as f64)
            };
            let i = (y * width + x) * 4;
            out[i..i + 4].copy_from_slice(&px);
        }
    }
    out
}

fn render_two_crossing_objects(width: usize, height: usize, shift1: f64, shift2: f64) -> Vec<u8> {
    let mut out = vec![0u8; width * height * 4];
    let obj1_cx = 74.0 + shift1;
    let obj1_cy = 34.0;
    let obj2_cx = 86.0 + shift2;
    let obj2_cy = 86.0;
    for y in 0..height {
        for x in 0..width {
            let xf = x as f64;
            let yf = y as f64;
            let l1x = xf - obj1_cx;
            let l1y = yf - obj1_cy;
            let l2x = xf - obj2_cx;
            let l2y = yf - obj2_cy;
            let px = if l1x.abs() <= 18.0 && l1y.abs() <= 14.0 {
                let s = (l1x * 0.4).sin() * (l1y * 0.35).cos();
                [
                    (230.0 + 20.0 * s).clamp(0.0, 255.0).round() as u8,
                    (175.0 + 50.0 * s).clamp(0.0, 255.0).round() as u8,
                    (40.0 + 30.0 * (-s)).clamp(0.0, 255.0).round() as u8,
                    255,
                ]
            } else if l2x.abs() <= 18.0 && l2y.abs() <= 14.0 {
                let s = (l2x * 0.38).cos() * (l2y * 0.36).sin();
                [
                    (55.0 + 35.0 * (-s)).clamp(0.0, 255.0).round() as u8,
                    (210.0 + 30.0 * s).clamp(0.0, 255.0).round() as u8,
                    (230.0 + 20.0 * s).clamp(0.0, 255.0).round() as u8,
                    255,
                ]
            } else {
                sample_background_texture(xf, yf)
            };
            let i = (y * width + x) * 4;
            out[i..i + 4].copy_from_slice(&px);
        }
    }
    out
}

#[test]
fn scenario_1_horizontal_diagonal_large_subpixel_and_isoluminant() {
    let config = OpticalFlowConfig::default();
    let cases: [(&str, usize, usize, f64, f64, bool); 5] = [
        ("subpixel (+0.5,+0.25)", 128, 96, 0.5, 0.25, false),
        ("horizontal (+16,0)", 160, 120, 16.0, 0.0, false),
        ("diagonal (+12,+8)", 160, 120, 12.0, 8.0, false),
        ("large_horiz (+20,0)", 160, 120, 20.0, 0.0, false),
        ("isoluminant (+12,0)", 160, 120, 12.0, 0.0, true),
    ];

    for (name, w, h, dx, dy, isolum) in cases {
        let frame_a = if isolum {
            render_shifted_isoluminant(w, h, 0.0, 0.0)
        } else {
            render_shifted_rich(w, h, 0.0, 0.0)
        };
        let frame_b = if isolum {
            render_shifted_isoluminant(w, h, dx, dy)
        } else {
            render_shifted_rich(w, h, dx, dy)
        };

        let flow_ab = estimate_optical_flow(&frame_a, &frame_b, w as u32, h as u32, &config)
            .expect("estimate_optical_flow A->B");
        let flow_ba = estimate_optical_flow(&frame_b, &frame_a, w as u32, h as u32, &config)
            .expect("estimate_optical_flow B->A");

        // Interior flow median accuracy
        let (mdx, mdy) = roi_median_flow(&flow_ab, 24, 24, w - 24, h - 24);
        assert!(
            (mdx - dx).abs() <= 2.0 && (mdy - dy).abs() <= 2.0,
            "{name}: expected median flow ~({dx},{dy}), got ({mdx:.3},{mdy:.3})"
        );
        if dx > 0.0 {
            assert!(mdx > 0.0, "{name}: expected dx > 0, got {mdx}");
        }
        if dy > 0.0 {
            assert!(mdy > 0.0, "{name}: expected dy > 0, got {mdy}");
        }

        // Exact endpoints (including parity with interpolate_frame_with_flow)
        let r0 = interpolate_frame(&frame_a, &frame_b, w as u32, h as u32, 0.0, &config).unwrap();
        let r1 = interpolate_frame(&frame_a, &frame_b, w as u32, h as u32, 1.0, &config).unwrap();
        let r0_wf =
            interpolate_frame_with_flow(&frame_a, &frame_b, &flow_ab, &flow_ba, 0.0, &config)
                .unwrap();
        let r1_wf =
            interpolate_frame_with_flow(&frame_a, &frame_b, &flow_ab, &flow_ba, 1.0, &config)
                .unwrap();
        assert_eq!(r0.rgba, frame_a, "{name}: t=0.0 must be bit-identical");
        assert_eq!(r1.rgba, frame_b, "{name}: t=1.0 must be bit-identical");
        assert_eq!(r0_wf.rgba, r0.rgba, "{name}: t=0.0 with_flow rgba mismatch");
        assert_eq!(
            r0_wf.stats, r0.stats,
            "{name}: t=0.0 with_flow stats mismatch"
        );
        assert_eq!(r1_wf.rgba, r1.rgba, "{name}: t=1.0 with_flow rgba mismatch");
        assert_eq!(
            r1_wf.stats, r1.stats,
            "{name}: t=1.0 with_flow stats mismatch"
        );

        // Intermediate timestamps: 0.25, 0.5, 0.75
        for &t in &[0.25, 0.5, 0.75] {
            let truth = if isolum {
                render_shifted_isoluminant(w, h, dx * t, dy * t)
            } else {
                render_shifted_rich(w, h, dx * t, dy * t)
            };
            let res =
                interpolate_frame(&frame_a, &frame_b, w as u32, h as u32, t, &config).unwrap();
            assert!(!res.stats.scene_cut_detected, "{name}: false scene cut");
            assert!(
                res.stats.pyramid_levels >= 2,
                "{name}: expected auto pyramid_levels >= 2, got {}",
                res.stats.pyramid_levels
            );

            // Parity check with interpolate_frame_with_flow for all intermediate t
            let res_wf =
                interpolate_frame_with_flow(&frame_a, &frame_b, &flow_ab, &flow_ba, t, &config)
                    .unwrap();
            assert_eq!(
                res_wf.rgba, res.rgba,
                "{name} t={t}: with_flow rgba mismatch"
            );
            assert_eq!(
                res_wf.stats, res.stats,
                "{name} t={t}: with_flow stats mismatch"
            );

            let opt = compute_metrics(&res.rgba, &truth);
            let xfade = compute_metrics(&crossfade_rgba(&frame_a, &frame_b, t), &truth);
            let hold = compute_metrics(&hold_rgba(&frame_a, &frame_b, t), &truth);

            if (t - 0.5).abs() < 1e-12 {
                print_bench_row(name, opt, xfade, hold);
            }

            if !name.starts_with("subpixel") {
                assert!(
                    opt.mae < xfade.mae && opt.mae < hold.mae,
                    "{name} t={t}: MAE not improved (OF={:.2}, XF={:.2}, HD={:.2})",
                    opt.mae,
                    xfade.mae,
                    hold.mae
                );
                assert!(
                    opt.rmse < xfade.rmse && opt.rmse < hold.rmse,
                    "{name} t={t}: RMSE not improved (OF={:.2}, XF={:.2}, HD={:.2})",
                    opt.rmse,
                    xfade.rmse,
                    hold.rmse
                );
                if (t - 0.5).abs() < 1e-12 {
                    assert!(
                        opt.psnr_db >= xfade.psnr_db + 3.0 && opt.psnr_db >= hold.psnr_db + 3.0,
                        "{name}: PSNR gain < +3 dB (OF={:.2}, XF={:.2}, HD={:.2})",
                        opt.psnr_db,
                        xfade.psnr_db,
                        hold.psnr_db
                    );
                } else {
                    assert!(
                        opt.psnr_db > xfade.psnr_db && opt.psnr_db > hold.psnr_db,
                        "{name} t={t}: PSNR not improved (OF={:.2}, XF={:.2}, HD={:.2})",
                        opt.psnr_db,
                        xfade.psnr_db,
                        hold.psnr_db
                    );
                }
            } else if (t - 0.5).abs() < 1e-12 {
                assert!(
                    opt.mae < xfade.mae
                        && opt.mae < hold.mae
                        && opt.rmse < xfade.rmse
                        && opt.rmse < hold.rmse
                        && opt.psnr_db > xfade.psnr_db
                        && opt.psnr_db > hold.psnr_db,
                    "{name} t={t}: OF must beat XF/HD (OF={:.3}/{:.3}/{:.2}dB, XF={:.3}/{:.3}/{:.2}dB)",
                    opt.mae, opt.rmse, opt.psnr_db, xfade.mae, xfade.rmse, xfade.psnr_db
                );
            } else {
                // At subpixel 0.125px shift both OF and linear XF sit at the 8-bit quantization floor (~56 dB).
                assert!(
                    opt.mae <= 0.25 && opt.psnr_db >= 54.0 && opt.psnr_db > hold.psnr_db + 6.0,
                    "{name} t={t}: unexpected subpixel residual (OF={:.3}/{:.2}dB, HD={:.2}dB)",
                    opt.mae,
                    opt.psnr_db,
                    hold.psnr_db
                );
            }
        }
    }
}

#[test]
fn scenario_2_foreground_occlusion_over_textured_background() {
    let (w, h) = (160usize, 120usize);
    let config = OpticalFlowConfig::default();
    let frame_a = render_fg_over_bg(w, h, 64.0, 60.0, 18.0, 18.0);
    let frame_b = render_fg_over_bg(w, h, 78.0, 60.0, 18.0, 18.0); // +14px
    let truth = render_fg_over_bg(w, h, 71.0, 60.0, 18.0, 18.0);

    let flow_ab = estimate_optical_flow(&frame_a, &frame_b, w as u32, h as u32, &config).unwrap();
    let flow_ba = estimate_optical_flow(&frame_b, &frame_a, w as u32, h as u32, &config).unwrap();
    let occ_mask =
        compute_occlusion_mask(&flow_ab, &flow_ba, config.occlusion_threshold_px).unwrap();
    let res =
        interpolate_frame_with_flow(&frame_a, &frame_b, &flow_ab, &flow_ba, 0.5, &config).unwrap();

    assert!(!res.stats.scene_cut_detected);
    assert!(res.stats.pyramid_levels >= 2);
    assert!(res.stats.mean_motion_px > 0.0);
    assert!(res.stats.max_motion_px > 0.0);

    let mask_true_count = occ_mask.iter().filter(|&&b| b).count();
    assert_eq!(res.stats.occluded_pixels, mask_true_count);
    assert!(res.stats.occluded_pixels > 0);
    assert!(res.stats.occluded_pixels < w * h);

    // Spatial validity: occlusion concentrated near swept FG belt, low FP on far static background
    let mut belt_occ = 0usize;
    let mut far_occ = 0usize;
    let mut far_total = 0usize;
    for y in 0..h {
        for x in 0..w {
            let is_occ = occ_mask[y * w + x];
            if (40..=104).contains(&x) && (36..=84).contains(&y) {
                if is_occ {
                    belt_occ += 1;
                }
            } else if !(30..=114).contains(&x) {
                far_total += 1;
                if is_occ {
                    far_occ += 1;
                }
            }
        }
    }
    assert!(
        belt_occ > 0,
        "expected occluded pixels in foreground swept belt"
    );
    let far_fp_rate = far_occ as f64 / far_total as f64;
    assert!(
        far_fp_rate <= 0.05,
        "far static background occlusion FP rate too high: {:.2}%",
        far_fp_rate * 100.0
    );

    let far_bg_mae = compute_roi_metrics(&res.rgba, &truth, w, 0, 0, 28, h).mae;
    assert!(
        far_bg_mae <= 2.0,
        "far static background MAE too high: {far_bg_mae:.2}"
    );

    let opt = compute_metrics(&res.rgba, &truth);
    let xfade = compute_metrics(&crossfade_rgba(&frame_a, &frame_b, 0.5), &truth);
    let hold = compute_metrics(&hold_rgba(&frame_a, &frame_b, 0.5), &truth);
    print_bench_row("fg_occlusion (+14,0)", opt, xfade, hold);

    assert!(opt.mae < xfade.mae && opt.mae < hold.mae);
    assert!(opt.rmse < xfade.rmse && opt.rmse < hold.rmse);
    assert!(
        opt.psnr_db >= xfade.psnr_db + 3.0 && opt.psnr_db >= hold.psnr_db + 3.0,
        "fg_occlusion PSNR gain < +3 dB (OF={:.2}, XF={:.2}, HD={:.2})",
        opt.psnr_db,
        xfade.psnr_db,
        hold.psnr_db
    );
}

#[test]
fn scenario_3_camera_pan_and_opposite_direction_crossing() {
    let (w, h) = (160usize, 120usize);
    let config = OpticalFlowConfig::default();

    // (a) Camera pan (+12, -4)
    let pan_a = render_shifted_rich(w, h, 0.0, 0.0);
    let pan_b = render_shifted_rich(w, h, 12.0, -4.0);
    let pan_truth = render_shifted_rich(w, h, 6.0, -2.0);
    let pan_flow = estimate_optical_flow(&pan_a, &pan_b, w as u32, h as u32, &config).unwrap();
    let (pdx, pdy) = roi_median_flow(&pan_flow, 24, 24, w - 24, h - 24);
    assert!(
        (pdx - 12.0).abs() <= 1.5 && (pdy - (-4.0)).abs() <= 1.5,
        "camera pan flow expected ~(12,-4), got ({pdx:.2},{pdy:.2})"
    );
    let pan_res = interpolate_frame(&pan_a, &pan_b, w as u32, h as u32, 0.5, &config).unwrap();
    assert!(!pan_res.stats.scene_cut_detected);
    let pan_opt = compute_metrics(&pan_res.rgba, &pan_truth);
    let pan_xf = compute_metrics(&crossfade_rgba(&pan_a, &pan_b, 0.5), &pan_truth);
    let pan_hd = compute_metrics(&hold_rgba(&pan_a, &pan_b, 0.5), &pan_truth);
    print_bench_row("camera_pan (+12,-4)", pan_opt, pan_xf, pan_hd);
    assert!(pan_opt.mae < pan_xf.mae && pan_opt.mae < pan_hd.mae);
    assert!(pan_opt.rmse < pan_xf.rmse && pan_opt.rmse < pan_hd.rmse);
    assert!(pan_opt.psnr_db >= pan_xf.psnr_db + 3.0 && pan_opt.psnr_db >= pan_hd.psnr_db + 3.0);

    // (b) Opposite-direction crossing objects (+12 and -12)
    let x_a = render_two_crossing_objects(w, h, 0.0, 0.0);
    let x_b = render_two_crossing_objects(w, h, 12.0, -12.0);
    let x_truth = render_two_crossing_objects(w, h, 6.0, -6.0);
    let x_flow = estimate_optical_flow(&x_a, &x_b, w as u32, h as u32, &config).unwrap();
    let (obj1_dx, _) = roi_median_flow(&x_flow, 60, 24, 88, 44);
    let (obj2_dx, _) = roi_median_flow(&x_flow, 72, 76, 100, 96);
    assert!(obj1_dx > 0.0, "obj1 expected dx > 0, got {obj1_dx:.2}");
    assert!(obj2_dx < 0.0, "obj2 expected dx < 0, got {obj2_dx:.2}");

    let x_res = interpolate_frame(&x_a, &x_b, w as u32, h as u32, 0.5, &config).unwrap();
    assert!(!x_res.stats.scene_cut_detected);
    let x_xf_img = crossfade_rgba(&x_a, &x_b, 0.5);
    let x_hd_img = hold_rgba(&x_a, &x_b, 0.5);

    // Per-object ROI verification (prevents hiding one failed object in global mean)
    for (label, (rx0, ry0, rx1, ry1)) in [
        ("crossing_obj1_roi", (52, 16, 110, 52)),
        ("crossing_obj2_roi", (52, 68, 110, 104)),
    ] {
        let ro = compute_roi_metrics(&x_res.rgba, &x_truth, w, rx0, ry0, rx1, ry1);
        let rx = compute_roi_metrics(&x_xf_img, &x_truth, w, rx0, ry0, rx1, ry1);
        let rh = compute_roi_metrics(&x_hd_img, &x_truth, w, rx0, ry0, rx1, ry1);
        assert!(
            ro.mae < rx.mae
                && ro.mae < rh.mae
                && ro.psnr_db > rx.psnr_db
                && ro.psnr_db > rh.psnr_db,
            "{label}: OF must beat XF/HD (OF={:.2}/{:.2}dB, XF={:.2}/{:.2}dB, HD={:.2}/{:.2}dB)",
            ro.mae,
            ro.psnr_db,
            rx.mae,
            rx.psnr_db,
            rh.mae,
            rh.psnr_db
        );
    }

    let x_opt = compute_metrics(&x_res.rgba, &x_truth);
    let x_xf = compute_metrics(&x_xf_img, &x_truth);
    let x_hd = compute_metrics(&x_hd_img, &x_truth);
    print_bench_row("opposite_crossing (+12/-12)", x_opt, x_xf, x_hd);
    assert!(x_opt.mae < x_xf.mae && x_opt.mae < x_hd.mae);
    assert!(x_opt.rmse < x_xf.rmse && x_opt.rmse < x_hd.rmse);
    assert!(x_opt.psnr_db >= x_xf.psnr_db + 3.0 && x_opt.psnr_db >= x_hd.psnr_db + 3.0);
}

#[test]
fn scenario_4_straight_alpha_perturbation_invariance_and_transparency() {
    let (w, h) = (96usize, 72usize);
    let config = OpticalFlowConfig::default();

    let build_alpha_frame = |cx: f64, cy: f64, hidden_rgb: [u8; 3]| -> Vec<u8> {
        let mut out = vec![0u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let d = ((x as f64 - cx).powi(2) + (y as f64 - cy).powi(2)).sqrt();
                let i = (y * w + x) * 4;
                if d <= 14.0 {
                    let s = ((x as f64 - cx) * 0.45).sin() * ((y as f64 - cy) * 0.45).cos();
                    out[i] = (140.0 + 70.0 * s).round() as u8;
                    out[i + 1] = (180.0 + 40.0 * (-s)).round() as u8;
                    out[i + 2] = 220;
                    out[i + 3] = 255;
                } else if d <= 18.0 {
                    // Semi-transparent halo (0 < alpha < 255)
                    let a = (((18.0 - d) / 4.0) * 255.0).round().clamp(1.0, 254.0) as u8;
                    out[i] = 180;
                    out[i + 1] = 190;
                    out[i + 2] = 240;
                    out[i + 3] = a;
                } else {
                    out[i] = hidden_rgb[0];
                    out[i + 1] = hidden_rgb[1];
                    out[i + 2] = hidden_rgb[2];
                    out[i + 3] = 0;
                }
            }
        }
        out
    };

    let a_red = build_alpha_frame(36.0, 32.0, [255, 0, 0]);
    let b_red = build_alpha_frame(46.0, 36.0, [255, 0, 0]);
    let a_grn = build_alpha_frame(36.0, 32.0, [0, 255, 0]);
    let b_grn = build_alpha_frame(46.0, 36.0, [0, 255, 0]);

    let flow_ab_red = estimate_optical_flow(&a_red, &b_red, w as u32, h as u32, &config).unwrap();
    let flow_ba_red = estimate_optical_flow(&b_red, &a_red, w as u32, h as u32, &config).unwrap();
    let flow_ab_grn = estimate_optical_flow(&a_grn, &b_grn, w as u32, h as u32, &config).unwrap();
    let flow_ba_grn = estimate_optical_flow(&b_grn, &a_grn, w as u32, h as u32, &config).unwrap();

    assert_eq!(flow_ab_red.dx, flow_ab_grn.dx);
    assert_eq!(flow_ab_red.dy, flow_ab_grn.dy);
    assert_eq!(flow_ba_red.dx, flow_ba_grn.dx);
    assert_eq!(flow_ba_red.dy, flow_ba_grn.dy);

    let occ_red =
        compute_occlusion_mask(&flow_ab_red, &flow_ba_red, config.occlusion_threshold_px).unwrap();
    let occ_grn =
        compute_occlusion_mask(&flow_ab_grn, &flow_ba_grn, config.occlusion_threshold_px).unwrap();
    assert_eq!(occ_red, occ_grn);

    let mid_red = interpolate_frame(&a_red, &b_red, w as u32, h as u32, 0.5, &config).unwrap();
    let mid_grn = interpolate_frame(&a_grn, &b_grn, w as u32, h as u32, 0.5, &config).unwrap();
    assert_eq!(mid_red.stats, mid_grn.stats);
    assert_eq!(mid_red.rgba, mid_grn.rgba);

    // Every alpha==0 pixel in synthesized intermediate frame must be strictly [0, 0, 0, 0]
    for px in mid_red.rgba.as_chunks::<4>().0 {
        if px[3] == 0 {
            assert_eq!(px, &[0, 0, 0, 0], "non-zero hidden RGB leaked at alpha==0");
        }
    }

    // Endpoints preserve untouched raw source bytes
    let ep0 = interpolate_frame(&a_red, &b_red, w as u32, h as u32, 0.0, &config).unwrap();
    let ep1 = interpolate_frame(&a_red, &b_red, w as u32, h as u32, 1.0, &config).unwrap();
    assert_eq!(ep0.rgba, a_red);
    assert_eq!(ep1.rgba, b_red);

    // All-transparent frames
    let mut empty_a = vec![0u8; w * h * 4];
    let mut empty_b = vec![0u8; w * h * 4];
    for px in empty_a.as_chunks_mut::<4>().0 {
        px.copy_from_slice(&[255, 128, 64, 0]);
    }
    for px in empty_b.as_chunks_mut::<4>().0 {
        px.copy_from_slice(&[0, 255, 128, 0]);
    }
    let empty_mid =
        interpolate_frame(&empty_a, &empty_b, w as u32, h as u32, 0.5, &config).unwrap();
    assert_eq!(empty_mid.stats.scene_cut_score, 0.0);
    assert!(!empty_mid.stats.scene_cut_detected);
    assert!(empty_mid.rgba.iter().all(|&b| b == 0));
}

#[test]
fn scenario_5_hard_cut_protection_and_identical_frames() {
    let (w, h) = (96usize, 72usize);
    let config = OpticalFlowConfig::default();

    let mut scene_a = vec![0u8; w * h * 4];
    let mut scene_b = vec![0u8; w * h * 4];
    for (i, px) in scene_a.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        px.copy_from_slice(&[240, (200 + (i % 35)) as u8, 170, 255]);
    }
    for (i, px) in scene_b.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        px.copy_from_slice(&[12, (18 + (i % 20)) as u8, 42, 255]);
    }

    let score = detect_scene_cut_score(&scene_a, &scene_b, w as u32, h as u32).unwrap();
    assert!(
        score >= DEFAULT_SCENE_CUT_THRESHOLD,
        "expected hard cut score >= {DEFAULT_SCENE_CUT_THRESHOLD}, got {score:.4}"
    );

    let r_low = interpolate_frame(&scene_a, &scene_b, w as u32, h as u32, 0.25, &config).unwrap();
    let r_mid = interpolate_frame(&scene_a, &scene_b, w as u32, h as u32, 0.5, &config).unwrap();
    let r_high = interpolate_frame(&scene_a, &scene_b, w as u32, h as u32, 0.75, &config).unwrap();
    let zero_flow = OpticalFlowField {
        width: w as u32,
        height: h as u32,
        dx: vec![1.0; w * h],
        dy: vec![0.0; w * h],
    };
    let r_mid_wf =
        interpolate_frame_with_flow(&scene_a, &scene_b, &zero_flow, &zero_flow, 0.5, &config)
            .unwrap();
    assert_eq!(r_mid_wf.rgba, r_mid.rgba);
    assert_eq!(r_mid_wf.stats, r_mid.stats);

    // Isoluminant palette-flip hard cut (red -> green at matching Rec.709 luminance)
    let mut iso_red = vec![0u8; w * h * 4];
    let mut iso_green = vec![0u8; w * h * 4];
    for px in iso_red.as_chunks_mut::<4>().0 {
        px.copy_from_slice(&[220, 40, 40, 255]);
    }
    for px in iso_green.as_chunks_mut::<4>().0 {
        px.copy_from_slice(&[25, 98, 40, 255]);
    }
    let iso_score = detect_scene_cut_score(&iso_red, &iso_green, w as u32, h as u32).unwrap();
    assert!(
        iso_score >= DEFAULT_SCENE_CUT_THRESHOLD,
        "expected isoluminant color-flip hard cut >= {DEFAULT_SCENE_CUT_THRESHOLD}, got {iso_score:.4}"
    );
    let iso_mid =
        interpolate_frame(&iso_red, &iso_green, w as u32, h as u32, 0.5, &config).unwrap();
    assert!(iso_mid.stats.scene_cut_detected);
    assert_eq!(iso_mid.rgba, iso_green);

    assert!(r_low.stats.scene_cut_detected);
    assert!(r_mid.stats.scene_cut_detected);
    assert!(r_high.stats.scene_cut_detected);
    assert_eq!(r_low.rgba, scene_a);
    assert_eq!(r_mid.rgba, scene_b);
    assert_eq!(r_high.rgba, scene_b);

    // Exact threshold boundary: >= triggers, > does not
    let cfg_eq = OpticalFlowConfig {
        scene_cut_threshold: score,
        ..config
    };
    let r_eq = interpolate_frame(&scene_a, &scene_b, w as u32, h as u32, 0.5, &cfg_eq).unwrap();
    assert!(r_eq.stats.scene_cut_detected);

    let cfg_above = OpticalFlowConfig {
        scene_cut_threshold: (score + 1e-6).min(2.0),
        ..config
    };
    let r_above =
        interpolate_frame(&scene_a, &scene_b, w as u32, h as u32, 0.5, &cfg_above).unwrap();
    assert!(!r_above.stats.scene_cut_detected);

    // Identical frames
    let same = render_shifted_rich(w, h, 0.0, 0.0);
    let same_score = detect_scene_cut_score(&same, &same, w as u32, h as u32).unwrap();
    assert_eq!(same_score, 0.0);
    let same_mid = interpolate_frame(&same, &same, w as u32, h as u32, 0.5, &config).unwrap();
    assert!(!same_mid.stats.scene_cut_detected);
    assert_eq!(same_mid.stats.max_motion_px, 0.0);
    let same_err = compute_metrics(&same_mid.rgba, &same);
    assert!(
        same_err.mae <= 1.0,
        "identical frames MAE too high: {}",
        same_err.mae
    );
}

#[test]
fn scenario_6_plan_retime_frames() {
    // 2x slow-motion
    let s2 = plan_retime_frames(10, 24.0, 24.0, 0.5).unwrap();
    assert_eq!(s2.len(), 20);
    assert_eq!((s2[0].frame_a_idx, s2[0].frame_b_idx, s2[0].t), (0, 0, 0.0));
    assert_eq!(s2[1].frame_a_idx, 0);
    assert_eq!(s2[1].frame_b_idx, 1);
    assert!((s2[1].t - 0.5).abs() <= 1e-9);
    assert_eq!((s2[2].frame_a_idx, s2[2].frame_b_idx, s2[2].t), (1, 1, 0.0));
    assert_eq!(s2[3].frame_a_idx, 1);
    assert_eq!(s2[3].frame_b_idx, 2);
    assert!((s2[3].t - 0.5).abs() <= 1e-9);

    // 4x slow-motion
    let s4 = plan_retime_frames(5, 24.0, 24.0, 0.25).unwrap();
    assert_eq!(s4.len(), 20);
    for (i, sample) in s4.iter().enumerate() {
        assert_eq!(sample.output_frame_index, i);
        let expected = (i as f64 * 0.25).min(4.0);
        let actual = sample.frame_a_idx as f64 + sample.t;
        assert!((actual - expected).abs() <= 1e-9);
    }

    // 24fps -> 60fps conversion
    let c24_60 = plan_retime_frames(24, 24.0, 60.0, 1.0).unwrap();
    assert_eq!(c24_60.len(), 60);
    let expected_pos = [0.0, 0.4, 0.8, 1.2, 1.6, 2.0];
    for (i, &ep) in expected_pos.iter().enumerate() {
        let actual = c24_60[i].frame_a_idx as f64 + c24_60[i].t;
        assert!((actual - ep).abs() <= 1e-9, "24->60[{i}]: {actual} vs {ep}");
    }
    assert_eq!(
        (c24_60[5].frame_a_idx, c24_60[5].frame_b_idx, c24_60[5].t),
        (2, 2, 0.0)
    );

    // 2x fast-motion
    let fast = plan_retime_frames(20, 24.0, 24.0, 2.0).unwrap();
    assert_eq!(fast.len(), 10);
    for (i, sample) in fast.iter().enumerate() {
        assert_eq!(sample.frame_a_idx, i * 2);
        assert_eq!(sample.frame_b_idx, i * 2);
        assert_eq!(sample.t, 0.0);
    }

    // Single frame input
    let single = plan_retime_frames(1, 24.0, 60.0, 1.0).unwrap();
    assert_eq!(single.len(), 3);
    for (i, sample) in single.iter().enumerate() {
        assert_eq!(sample.output_frame_index, i);
        assert_eq!(
            (sample.frame_a_idx, sample.frame_b_idx, sample.t),
            (0, 0, 0.0)
        );
    }

    // Monotonicity & invariants across 24->60
    let mut prev_a = 0usize;
    for (i, s) in c24_60.iter().enumerate() {
        assert_eq!(s.output_frame_index, i);
        assert!(s.frame_a_idx >= prev_a);
        assert!(s.frame_a_idx <= s.frame_b_idx);
        assert!(s.frame_b_idx < 24);
        assert!((0.0..=1.0).contains(&s.t));
        prev_a = s.frame_a_idx;
    }
}

#[test]
fn scenario_7_odd_dimensions_determinism_and_error_guards() {
    let config = OpticalFlowConfig::default();

    // Odd & tiny dimensions: 1x1, 3x3, 65x47
    for (w, h) in [(1u32, 1u32), (3, 3), (65, 47)] {
        let len = (w as usize) * (h as usize) * 4;
        let a: Vec<u8> = (0..len).map(|i| ((i * 37) % 256) as u8).collect();
        let b: Vec<u8> = (0..len).map(|i| ((i * 53 + 11) % 256) as u8).collect();
        let flow = estimate_optical_flow(&a, &b, w, h, &config).unwrap();
        assert_eq!(flow.dx.len(), (w as usize) * (h as usize));
        assert_eq!(flow.dy.len(), (w as usize) * (h as usize));
        let r0 = interpolate_frame(&a, &b, w, h, 0.0, &config).unwrap();
        let r1 = interpolate_frame(&a, &b, w, h, 1.0, &config).unwrap();
        let rm = interpolate_frame(&a, &b, w, h, 0.5, &config).unwrap();
        assert_eq!(r0.rgba, a);
        assert_eq!(r1.rgba, b);
        assert_eq!(rm.rgba.len(), len);
        assert!(rm.stats.scene_cut_score.is_finite());
        assert!(rm.stats.mean_motion_px.is_finite());
        assert!(rm.stats.max_motion_px.is_finite());
        assert!(rm.stats.pyramid_levels >= 1);
    }

    // Determinism check
    let (w, h) = (96u32, 72u32);
    let a = render_shifted_rich(w as usize, h as usize, 0.0, 0.0);
    let b = render_shifted_rich(w as usize, h as usize, 8.0, -4.0);
    let f1 = estimate_optical_flow(&a, &b, w, h, &config).unwrap();
    let f2 = estimate_optical_flow(&a, &b, w, h, &config).unwrap();
    assert_eq!(f1.dx, f2.dx);
    assert_eq!(f1.dy, f2.dy);
    let m1 = interpolate_frame(&a, &b, w, h, 0.5, &config).unwrap();
    let m2 = interpolate_frame(&a, &b, w, h, 0.5, &config).unwrap();
    assert_eq!(m1.rgba, m2.rgba);
    assert_eq!(m1.stats, m2.stats);

    // Empty dimensions
    assert!(matches!(
        estimate_optical_flow(&[], &[], 0, 0, &config),
        Err(TimelineError::InvalidSpec(_))
    ));
    assert!(matches!(
        estimate_optical_flow(&[], &[], 0, 16, &config),
        Err(TimelineError::InvalidSpec(_))
    ));
    assert!(matches!(
        estimate_optical_flow(&[], &[], 16, 0, &config),
        Err(TimelineError::InvalidSpec(_))
    ));

    // Buffer length mismatch
    assert!(matches!(
        interpolate_frame(&a[..16], &b, w, h, 0.5, &config),
        Err(TimelineError::InvalidSpec(_))
    ));

    // Invalid t
    for bad_t in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.01, 1.01] {
        assert!(
            matches!(
                interpolate_frame(&a, &b, w, h, bad_t, &config),
                Err(TimelineError::InvalidSpec(_))
            ),
            "bad t={bad_t} must be rejected"
        );
    }

    // Pixel budget overflow (must be distinguished from buffer length mismatch!)
    assert_eq!(MAX_OPTICAL_FLOW_PIXELS, 16_777_216);
    let budget_err = estimate_optical_flow(&[], &[], 4096, 4097, &config).unwrap_err();
    match budget_err {
        TimelineError::InvalidSpec(msg) => {
            let lower = msg.to_lowercase();
            assert!(
                lower.contains("budget") || lower.contains("max_optical_flow_pixels"),
                "expected pixel budget message, got: {msg}"
            );
        }
        other => panic!("expected InvalidSpec, got {other:?}"),
    }

    // u32 wraparound (65536 * 65536 == 0 in u32) and u32::MAX * 2 overflow
    for (ow, oh) in [(65_536u32, 65_536u32), (u32::MAX, 2)] {
        let err = estimate_optical_flow(&[], &[], ow, oh, &config).unwrap_err();
        match err {
            TimelineError::InvalidSpec(msg) => {
                let lower = msg.to_lowercase();
                assert!(
                    lower.contains("overflow")
                        || lower.contains("budget")
                        || lower.contains("max_optical_flow_pixels"),
                    "expected overflow/budget error for {ow}x{oh}, got: {msg}"
                );
            }
            other => panic!("expected InvalidSpec for {ow}x{oh}, got {other:?}"),
        }
    }

    // OpticalFlowConfig validation bounds
    let bad_configs = [
        OpticalFlowConfig {
            pyramid_levels: 9,
            ..config
        },
        OpticalFlowConfig {
            window_radius: 0,
            ..config
        },
        OpticalFlowConfig {
            window_radius: 8,
            ..config
        },
        OpticalFlowConfig {
            iterations_per_level: 0,
            ..config
        },
        OpticalFlowConfig {
            iterations_per_level: 21,
            ..config
        },
        OpticalFlowConfig {
            regularization: 0.0,
            ..config
        },
        OpticalFlowConfig {
            regularization: -1.0,
            ..config
        },
        OpticalFlowConfig {
            regularization: f64::NAN,
            ..config
        },
        OpticalFlowConfig {
            regularization: 1e4,
            ..config
        },
        OpticalFlowConfig {
            occlusion_threshold_px: 0.0,
            ..config
        },
        OpticalFlowConfig {
            occlusion_threshold_px: -1.0,
            ..config
        },
        OpticalFlowConfig {
            occlusion_threshold_px: f64::NAN,
            ..config
        },
        OpticalFlowConfig {
            occlusion_threshold_px: 65.0,
            ..config
        },
        OpticalFlowConfig {
            scene_cut_threshold: 0.0,
            ..config
        },
        OpticalFlowConfig {
            scene_cut_threshold: -0.1,
            ..config
        },
        OpticalFlowConfig {
            scene_cut_threshold: f64::NAN,
            ..config
        },
        OpticalFlowConfig {
            scene_cut_threshold: 2.5,
            ..config
        },
        OpticalFlowConfig {
            smoothing_iterations: 6,
            ..config
        },
        OpticalFlowConfig {
            max_displacement_px: 0.0,
            ..config
        },
        OpticalFlowConfig {
            max_displacement_px: -1.0,
            ..config
        },
        OpticalFlowConfig {
            max_displacement_px: f64::NAN,
            ..config
        },
        OpticalFlowConfig {
            max_displacement_px: 513.0,
            ..config
        },
    ];
    for bad in bad_configs {
        assert!(
            matches!(
                estimate_optical_flow(&a, &b, w, h, &bad),
                Err(TimelineError::InvalidSpec(_))
            ),
            "bad config must be rejected: {bad:?}"
        );
    }

    // Mismatched / non-finite flow fields for interpolate_frame_with_flow
    let wrong_flow = OpticalFlowField {
        width: w + 1,
        height: h,
        dx: vec![0.0; ((w + 1) * h) as usize],
        dy: vec![0.0; ((w + 1) * h) as usize],
    };
    assert!(matches!(
        interpolate_frame_with_flow(&a, &b, &wrong_flow, &f1, 0.5, &config),
        Err(TimelineError::InvalidSpec(_))
    ));
    let mut nan_flow = f1.clone();
    nan_flow.dx[0] = f32::NAN;
    assert!(matches!(
        interpolate_frame_with_flow(&a, &b, &nan_flow, &f1, 0.5, &config),
        Err(TimelineError::InvalidSpec(_))
    ));
    let mut inf_flow = f1.clone();
    inf_flow.dy[0] = f32::INFINITY;
    assert!(matches!(
        interpolate_frame_with_flow(&a, &b, &f1, &inf_flow, 0.5, &config),
        Err(TimelineError::InvalidSpec(_))
    ));

    // Invalid compute_occlusion_mask threshold & flow field checks
    for bad_thresh in [0.0, -1.0, f64::NAN, 65.0] {
        assert!(
            matches!(
                compute_occlusion_mask(&f1, &f1, bad_thresh),
                Err(TimelineError::InvalidSpec(_))
            ),
            "bad occlusion threshold {bad_thresh} must fail"
        );
    }
    assert!(matches!(
        compute_occlusion_mask(&wrong_flow, &f1, 1.5),
        Err(TimelineError::InvalidSpec(_))
    ));
    assert!(matches!(
        compute_occlusion_mask(&nan_flow, &f1, 1.5),
        Err(TimelineError::InvalidSpec(_))
    ));

    // Invalid plan_retime_frames arguments (including extreme positive float ratio causing step=inf)
    let bad_retimes = [
        (0usize, 24.0, 24.0, 1.0),
        (10, 0.0, 24.0, 1.0),
        (10, -24.0, 24.0, 1.0),
        (10, f64::NAN, 24.0, 1.0),
        (10, 24.0, 0.0, 1.0),
        (10, 24.0, f64::INFINITY, 1.0),
        (10, 24.0, 24.0, 0.0),
        (10, 24.0, 24.0, -0.5),
        (10, 24.0, 24.0, f64::NAN),
        (MAX_RETIME_OUTPUT_FRAMES + 1, 24.0, 24.0, 1.0),
        (100, 1.0, 1000.0, 0.05), // 2,000,000 > MAX_RETIME_OUTPUT_FRAMES
        (1000, 1e160, 1e-150, 1.0),
        (2, 1e200, 1e-110, 1.0),
    ];
    for (n, infps, outfps, speed) in bad_retimes {
        assert!(
            matches!(
                plan_retime_frames(n, infps, outfps, speed),
                Err(TimelineError::InvalidSpec(_))
            ),
            "bad retime args ({n}, {infps}, {outfps}, {speed}) must fail"
        );
    }
}
