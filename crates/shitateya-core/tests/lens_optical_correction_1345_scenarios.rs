use shitateya_core::features::render::domain::{
    apply_lens_optical_correction_rgba8, compute_auto_crop_zoom, distort_normalized_point,
    linear_to_srgb, srgb_to_linear, undistort_normalized_point, LensCorrectionReport,
    LensOpticalProfile, LensWarpFilter, RenderError, MAX_ANAMORPHIC_DESQUEEZE, MAX_CA_SCALE_OFFSET,
    MAX_LENS_CORRECTION_PIXELS, MAX_PRINCIPAL_OFFSET, MAX_RADIAL_K1, MAX_RADIAL_K2, MAX_RADIAL_K3,
    MAX_TANGENTIAL_P, MAX_VIGNETTE_AMOUNT, MAX_VIGNETTE_MIDPOINT, MAX_VIGNETTE_ROUNDNESS,
    MIN_ANAMORPHIC_DESQUEEZE, MIN_VIGNETTE_MIDPOINT,
};

fn norm_radius_half_diag(width: u32, height: u32) -> f64 {
    if width == 1 && height == 1 {
        1.0
    } else {
        let cx = (f64::from(width) - 1.0) * 0.5;
        let cy = (f64::from(height) - 1.0) * 0.5;
        (cx * cx + cy * cy).sqrt()
    }
}

fn sample_bilinear_rgb(src: &[u8], w: u32, h: u32, sx: f64, sy: f64) -> [u8; 4] {
    let sx = sx.clamp(0.0, f64::from(w - 1));
    let sy = sy.clamp(0.0, f64::from(h - 1));
    let x0 = sx.floor() as usize;
    let y0 = sy.floor() as usize;
    let x1 = (x0 + 1).min((w - 1) as usize);
    let y1 = (y0 + 1).min((h - 1) as usize);
    let fx = sx - x0 as f64;
    let fy = sy - y0 as f64;
    let wu = w as usize;
    let mut out = [0_u8; 4];
    for (c, slot) in out.iter_mut().enumerate() {
        let p00 = f64::from(src[(y0 * wu + x0) * 4 + c]);
        let p10 = f64::from(src[(y0 * wu + x1) * 4 + c]);
        let p01 = f64::from(src[(y1 * wu + x0) * 4 + c]);
        let p11 = f64::from(src[(y1 * wu + x1) * 4 + c]);
        let top = p00 * (1.0 - fx) + p10 * fx;
        let bot = p01 * (1.0 - fx) + p11 * fx;
        *slot = (top * (1.0 - fy) + bot * fy).round().clamp(0.0, 255.0) as u8;
    }
    out
}

/// Generates a smooth anti-aliased rectilinear white/black checkerboard-grid image
/// so that geometric distortion and chromatic shift are strongly observable in PSNR/MAE.
fn build_ideal_grid_rgba8(width: u32, height: u32) -> Vec<u8> {
    let mut buf = vec![0_u8; (width * height * 4) as usize];
    for y in 0..height {
        for x in 0..width {
            let fx = f64::from(x) / 16.0;
            let fy = f64::from(y) / 16.0;
            let dx = (fx - fx.round()).abs() * 16.0;
            let dy = (fy - fy.round()).abs() * 16.0;
            let line_dist = dx.min(dy);
            let t = ((line_dist - 1.0) / 1.5).clamp(0.0, 1.0);
            let v = (240.0 * t + 20.0 * (1.0 - t)).round() as u8;
            let idx = ((y * width + x) * 4) as usize;
            buf[idx] = v;
            buf[idx + 1] = v;
            buf[idx + 2] = v;
            buf[idx + 3] = 255;
        }
    }
    buf
}

fn eval_ideal_grid_gray(px: f64, py: f64) -> f64 {
    let fx = px / 16.0;
    let fy = py / 16.0;
    let dx = (fx - fx.round()).abs() * 16.0;
    let dy = (fy - fy.round()).abs() * 16.0;
    let line_dist = dx.min(dy);
    let t = ((line_dist - 1.0) / 1.5).clamp(0.0, 1.0);
    240.0 * t + 20.0 * (1.0 - t)
}

fn rgb_mae_psnr(a: &[u8], b: &[u8], mask: Option<&[bool]>) -> (f64, f64) {
    let mut abs_sum = 0.0;
    let mut sq_sum = 0.0;
    let mut count = 0_usize;
    let pixels = a.len() / 4;
    for i in 0..pixels {
        if let Some(m) = mask {
            if !m[i] {
                continue;
            }
        }
        for c in 0..3 {
            let d = f64::from(a[i * 4 + c]) - f64::from(b[i * 4 + c]);
            abs_sum += d.abs();
            sq_sum += d * d;
            count += 1;
        }
    }
    let mae = abs_sum / count as f64;
    let mse = sq_sum / count as f64;
    let psnr = if mse == 0.0 {
        f64::INFINITY
    } else {
        10.0 * (255.0_f64 * 255.0 / mse).log10()
    };
    (mae, psnr)
}

fn assert_no_neg_zero(val: f64, label: &str) {
    assert_ne!(
        val.to_bits(),
        (-0.0_f64).to_bits(),
        "{label} must not be -0.0"
    );
}

fn assert_report_bits_eq(a: &LensCorrectionReport, b: &LensCorrectionReport) {
    assert_eq!(a.input_width, b.input_width);
    assert_eq!(a.input_height, b.input_height);
    assert_eq!(a.output_width, b.output_width);
    assert_eq!(a.output_height, b.output_height);
    assert_eq!(a.auto_crop_zoom.to_bits(), b.auto_crop_zoom.to_bits());
    assert_eq!(a.out_of_bounds_pixels, b.out_of_bounds_pixels);
    assert_eq!(a.vignette_min_gain.to_bits(), b.vignette_min_gain.to_bits());
    assert_eq!(a.vignette_max_gain.to_bits(), b.vignette_max_gain.to_bits());
    assert_eq!(a.identity_bypassed, b.identity_bypassed);
}

#[test]
fn s1_brown_conrady_roundtrip_identity_and_real_image_rectification() {
    // 1. Mathematical forward/inverse roundtrip & analytical check.
    let points = [
        (0.0, 0.0),
        (0.3, 0.0),
        (0.0, -0.45),
        (0.4, 0.3),
        (-0.5, 0.4),
        (0.5, -0.5),
        (-0.5, 0.5),
        (0.6, -0.45),
    ];
    let profiles = [
        LensOpticalProfile {
            k1: -0.25,
            ..Default::default()
        },
        LensOpticalProfile {
            k1: 0.25,
            ..Default::default()
        },
        LensOpticalProfile {
            k1: -0.15,
            k2: 0.08,
            k3: -0.02,
            p1: 0.01,
            p2: -0.01,
            ..Default::default()
        },
        LensOpticalProfile {
            p1: MAX_TANGENTIAL_P,
            p2: -MAX_TANGENTIAL_P,
            ..Default::default()
        },
        LensOpticalProfile {
            p1: -MAX_TANGENTIAL_P,
            p2: MAX_TANGENTIAL_P,
            ..Default::default()
        },
    ];

    // Analytical check at r = 1.0, k1 = -0.25 -> (0.6, 0.45).
    let (ax, ay) = distort_normalized_point(0.8, 0.6, &profiles[0]).expect("analytical distort");
    assert!((ax - 0.6).abs() < 1e-12 && (ay - 0.45).abs() < 1e-12);
    assert_ne!((ax, ay), (0.8, 0.6));

    let mut max_rt_err = 0.0_f64;
    for p in &profiles {
        for &(x, y) in &points {
            let (xd, yd) = distort_normalized_point(x, y, p).expect("distort");
            if x != 0.0 || y != 0.0 {
                assert!((xd - x).abs() > 1e-6 || (yd - y).abs() > 1e-6);
            }
            let (xu, yu) = undistort_normalized_point(xd, yd, p).expect("undistort");
            let err = ((xu - x) * (xu - x) + (yu - y) * (yu - y)).sqrt();
            if err > max_rt_err {
                max_rt_err = err;
            }
            assert!(
                err < 1e-6,
                "roundtrip error {err} exceeded 1e-6 at ({x},{y})"
            );
        }
    }

    // Opposite-branch / fold-over rejection guard.
    let fold_profile = LensOpticalProfile {
        k1: -0.8,
        k2: -0.5,
        k3: -0.3,
        ..Default::default()
    };
    assert!(matches!(
        undistort_normalized_point(0.8, 0.0, &fold_profile),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        undistort_normalized_point(1.0, 0.0, &fold_profile),
        Err(RenderError::InvalidRequest(_))
    ));

    // 2. Identity bit-exact match.
    let w = 160_u32;
    let h = 120_u32;
    let mut grad = build_ideal_grid_rgba8(w, h);
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            grad[idx] = grad[idx].saturating_add((x % 15) as u8);
            grad[idx + 2] = grad[idx + 2].saturating_sub((y % 15) as u8);
        }
    }
    let id_res = apply_lens_optical_correction_rgba8(&grad, w, h, &LensOpticalProfile::default())
        .expect("identity");
    let (id_mae, id_psnr) = rgb_mae_psnr(&grad, &id_res.rgba8, None);
    assert_eq!(id_mae, 0.0);
    assert!(id_psnr.is_infinite());
    assert_eq!(id_res.report.auto_crop_zoom, 1.0);
    assert_eq!(id_res.report.out_of_bounds_pixels, 0);
    assert!(id_res.report.identity_bypassed);
    assert_eq!(id_res.rgba8, grad);

    // 3a. Physical barrel distortion (k1 = -0.25) rectification.
    let ideal = build_ideal_grid_rgba8(w, h);
    let cx = (f64::from(w) - 1.0) * 0.5;
    let cy = (f64::from(h) - 1.0) * 0.5;
    let norm_r = norm_radius_half_diag(w, h);
    let barrel_profile = LensOpticalProfile {
        k1: -0.25,
        filter: LensWarpFilter::BicubicCatmullRom,
        ..Default::default()
    };
    let mut barrel_img = vec![0_u8; ideal.len()];
    for y in 0..h {
        for x in 0..w {
            let xd = (f64::from(x) - cx) / norm_r;
            let yd = (f64::from(y) - cy) / norm_r;
            let idx = ((y * w + x) * 4) as usize;
            if let Ok((xu, yu)) = undistort_normalized_point(xd, yd, &barrel_profile) {
                let g = eval_ideal_grid_gray(xu * norm_r + cx, yu * norm_r + cy).round() as u8;
                barrel_img[idx] = g;
                barrel_img[idx + 1] = g;
                barrel_img[idx + 2] = g;
                barrel_img[idx + 3] = 255;
            } else {
                barrel_img[idx + 3] = 255;
            }
        }
    }
    let barrel_rec = apply_lens_optical_correction_rgba8(&barrel_img, w, h, &barrel_profile)
        .expect("barrel rectify");
    let (b_mae_before, b_psnr_before) = rgb_mae_psnr(&ideal, &barrel_img, None);
    let (b_mae_after, b_psnr_after) = rgb_mae_psnr(&ideal, &barrel_rec.rgba8, None);
    assert!(
        b_psnr_after - b_psnr_before >= 10.0,
        "barrel PSNR gain too small: {b_psnr_before:.2} -> {b_psnr_after:.2}"
    );
    assert!(b_mae_after < b_mae_before * 0.3);

    // 3b. Physical pincushion distortion (k1 = +0.25) rectification on valid mask + auto_crop.
    let pin_profile = LensOpticalProfile {
        k1: 0.25,
        filter: LensWarpFilter::BicubicCatmullRom,
        auto_crop: false,
        ..Default::default()
    };
    let mut pin_img = vec![0_u8; ideal.len()];
    for y in 0..h {
        for x in 0..w {
            let xd = (f64::from(x) - cx) / norm_r;
            let yd = (f64::from(y) - cy) / norm_r;
            let (xu, yu) = undistort_normalized_point(xd, yd, &pin_profile).expect("pin synth");
            let g = eval_ideal_grid_gray(xu * norm_r + cx, yu * norm_r + cy).round() as u8;
            let idx = ((y * w + x) * 4) as usize;
            pin_img[idx] = g;
            pin_img[idx + 1] = g;
            pin_img[idx + 2] = g;
            pin_img[idx + 3] = 255;
        }
    }
    let pin_rec = apply_lens_optical_correction_rgba8(&pin_img, w, h, &pin_profile)
        .expect("pincushion rectify");
    let valid_mask: Vec<bool> = (0..(w * h) as usize)
        .map(|i| pin_rec.rgba8[i * 4 + 3] == 255)
        .collect();
    assert!(pin_rec.report.out_of_bounds_pixels > 0);
    let (p_mae_before, p_psnr_before) = rgb_mae_psnr(&ideal, &pin_img, Some(&valid_mask));
    let (p_mae_after, p_psnr_after) = rgb_mae_psnr(&ideal, &pin_rec.rgba8, Some(&valid_mask));
    assert!(
        p_psnr_after - p_psnr_before >= 10.0,
        "pincushion PSNR gain too small: {p_psnr_before:.2} -> {p_psnr_after:.2}"
    );
    assert!(p_mae_after < p_mae_before * 0.3);

    let pin_crop = apply_lens_optical_correction_rgba8(
        &pin_img,
        w,
        h,
        &LensOpticalProfile {
            auto_crop: true,
            ..pin_profile
        },
    )
    .expect("pincushion auto_crop");
    assert!(pin_crop.report.auto_crop_zoom > 1.0);
    assert_eq!(pin_crop.report.out_of_bounds_pixels, 0);

    println!(
        "S1_BENCH roundtrip_max_err={max_rt_err:.3e} id_mae={id_mae:.1} barrel_psnr={b_psnr_before:.2}->{b_psnr_after:.2}dB (+{:.2}dB) barrel_mae={b_mae_before:.2}->{b_mae_after:.2} pin_psnr={p_psnr_before:.2}->{p_psnr_after:.2}dB (+{:.2}dB) pin_crop_zoom={:.4}",
        b_psnr_after - b_psnr_before,
        p_psnr_after - p_psnr_before,
        pin_crop.report.auto_crop_zoom
    );
}

#[test]
fn s2_chromatic_aberration_rb_channel_alignment() {
    let w = 160_u32;
    let h = 120_u32;
    let cx = (f64::from(w) - 1.0) * 0.5;
    let cy = (f64::from(h) - 1.0) * 0.5;
    let ideal = build_ideal_grid_rgba8(w, h);

    // Synthesize lateral CA: R shifted +2.0% outward, B shifted -2.0% inward relative to G.
    let mut ca_img = vec![0_u8; ideal.len()];
    for y in 0..h {
        for x in 0..w {
            let dx = f64::from(x) - cx;
            let dy = f64::from(y) - cy;
            let r = eval_ideal_grid_gray(cx + dx / 1.02, cy + dy / 1.02).round() as u8;
            let g = eval_ideal_grid_gray(f64::from(x), f64::from(y)).round() as u8;
            let b = eval_ideal_grid_gray(cx + dx / 0.98, cy + dy / 0.98).round() as u8;
            let idx = ((y * w + x) * 4) as usize;
            ca_img[idx] = r;
            ca_img[idx + 1] = g;
            ca_img[idx + 2] = b;
            ca_img[idx + 3] = 255;
        }
    }

    let profile = LensOpticalProfile {
        red_scale_offset: 0.02,
        blue_scale_offset: -0.02,
        filter: LensWarpFilter::BicubicCatmullRom,
        auto_crop: false,
        ..Default::default()
    };
    let corr = apply_lens_optical_correction_rgba8(&ca_img, w, h, &profile).expect("ca correct");
    let valid_mask: Vec<bool> = (0..(w * h) as usize)
        .map(|i| {
            let x = (i % w as usize) as f64;
            let y = (i / w as usize) as f64;
            let rx = cx + (x - cx) * 1.02;
            let ry = cy + (y - cy) * 1.02;
            let bx = cx + (x - cx) * 0.98;
            let by = cy + (y - cy) * 0.98;
            rx >= 0.0
                && rx <= f64::from(w - 1)
                && ry >= 0.0
                && ry <= f64::from(h - 1)
                && bx >= 0.0
                && bx <= f64::from(w - 1)
                && by >= 0.0
                && by <= f64::from(h - 1)
        })
        .collect();

    let channel_diff_mae = |buf: &[u8], ch: usize, mask: &[bool]| -> f64 {
        let mut sum = 0.0;
        let mut cnt = 0_usize;
        for (i, &keep) in mask.iter().enumerate() {
            if !keep {
                continue;
            }
            sum += (f64::from(buf[i * 4 + ch]) - f64::from(buf[i * 4 + 1])).abs();
            cnt += 1;
        }
        sum / cnt as f64
    };

    let rg_before = channel_diff_mae(&ca_img, 0, &valid_mask);
    let bg_before = channel_diff_mae(&ca_img, 2, &valid_mask);
    let rg_after = channel_diff_mae(&corr.rgba8, 0, &valid_mask);
    let bg_after = channel_diff_mae(&corr.rgba8, 2, &valid_mask);
    assert!(
        rg_after <= rg_before * 0.25,
        "R-G MAE reduction < 75%: {rg_before:.2} -> {rg_after:.2}"
    );
    assert!(
        bg_after <= bg_before * 0.25,
        "B-G MAE reduction < 75%: {bg_before:.2} -> {bg_after:.2}"
    );

    let (_, psnr_before) = rgb_mae_psnr(&ideal, &ca_img, Some(&valid_mask));
    let (_, psnr_after) = rgb_mae_psnr(&ideal, &corr.rgba8, Some(&valid_mask));
    assert!(
        psnr_after - psnr_before >= 12.0,
        "CA PSNR gain < 12 dB: {psnr_before:.2} -> {psnr_after:.2}"
    );

    // Auto-crop mode guarantees zoom > 1.0, OOB == 0, and >=75% CA reduction vs zoomed ideal.
    let corr_crop = apply_lens_optical_correction_rgba8(
        &ca_img,
        w,
        h,
        &LensOpticalProfile {
            auto_crop: true,
            ..profile
        },
    )
    .expect("ca auto_crop");
    assert!(corr_crop.report.auto_crop_zoom > 1.015);
    assert_eq!(corr_crop.report.out_of_bounds_pixels, 0);
    let all_mask = vec![true; (w * h) as usize];
    let rg_crop_after = channel_diff_mae(&corr_crop.rgba8, 0, &all_mask);
    let bg_crop_after = channel_diff_mae(&corr_crop.rgba8, 2, &all_mask);
    assert!(rg_crop_after <= rg_before * 0.25);
    assert!(bg_crop_after <= bg_before * 0.25);

    // Verify zoomed ideal alignment under auto_crop as well.
    let z = corr_crop.report.auto_crop_zoom;
    let mut zoomed_ideal = vec![0_u8; ideal.len()];
    for y in 0..h {
        for x in 0..w {
            let g = eval_ideal_grid_gray(cx + (f64::from(x) - cx) / z, cy + (f64::from(y) - cy) / z)
                .round() as u8;
            let idx = ((y * w + x) * 4) as usize;
            zoomed_ideal[idx] = g;
            zoomed_ideal[idx + 1] = g;
            zoomed_ideal[idx + 2] = g;
            zoomed_ideal[idx + 3] = 255;
        }
    }
    let (_, psnr_crop) = rgb_mae_psnr(&zoomed_ideal, &corr_crop.rgba8, None);
    assert!(psnr_crop - psnr_before >= 10.0);

    // Non-zero distortion with zero CA offset must introduce zero false color on monochrome input.
    let no_ca = apply_lens_optical_correction_rgba8(
        &ideal,
        w,
        h,
        &LensOpticalProfile {
            k1: -0.25,
            red_scale_offset: 0.0,
            blue_scale_offset: 0.0,
            ..Default::default()
        },
    )
    .expect("no ca under distortion");
    for px in no_ca.rgba8.as_chunks::<4>().0 {
        assert_eq!(px[0], px[1]);
        assert_eq!(px[1], px[2]);
    }

    println!(
        "S2_BENCH rg_mae={rg_before:.2}->{rg_after:.2} ({:.1}% down) bg_mae={bg_before:.2}->{bg_after:.2} ({:.1}% down) psnr={psnr_before:.2}->{psnr_after:.2}dB (+{:.2}dB) crop_zoom={:.4}",
        (1.0 - rg_after / rg_before) * 100.0,
        (1.0 - bg_after / bg_before) * 100.0,
        psnr_after - psnr_before,
        corr_crop.report.auto_crop_zoom
    );
}

#[test]
fn s3_vignette_autocrop_anamorphic_and_filter_comparison() {
    // 1. Vignette flattening on cos^4-vignetted uniform gray (sRGB 180) in linear light.
    let w = 160_u32;
    let h = 120_u32;
    let cx = (f64::from(w) - 1.0) * 0.5;
    let cy = (f64::from(h) - 1.0) * 0.5;
    let norm_r = norm_radius_half_diag(w, h);
    let base_lin = f64::from(srgb_to_linear(180.0 / 255.0));

    let mut vig_img = vec![0_u8; (w * h * 4) as usize];
    for y in 0..h {
        for x in 0..w {
            let xn = (f64::from(x) - cx) / norm_r;
            let yn = (f64::from(y) - cy) / norm_r;
            let r2 = xn * xn + yn * yn;
            let denom = 1.0 + 0.5 * r2;
            let cos4 = 1.0 / (denom * denom);
            let srgb = (f64::from(linear_to_srgb((base_lin * cos4) as f32)) * 255.0)
                .round()
                .clamp(0.0, 255.0) as u8;
            let idx = ((y * w + x) * 4) as usize;
            vig_img[idx] = srgb;
            vig_img[idx + 1] = srgb;
            vig_img[idx + 2] = srgb;
            vig_img[idx + 3] = 255;
        }
    }

    let flat_res = apply_lens_optical_correction_rgba8(
        &vig_img,
        w,
        h,
        &LensOpticalProfile {
            vignette_amount: 0.77,
            vignette_midpoint: 1.0,
            vignette_roundness: 1.0,
            ..Default::default()
        },
    )
    .expect("vignette flatten");

    let corner_center_mae = |buf: &[u8]| -> f64 {
        let c_idx = ((h as usize / 2) * w as usize + w as usize / 2) * 4;
        let center = f64::from(buf[c_idx]);
        let corners = [
            (0_usize, 0_usize),
            (w as usize - 1, 0),
            (0, h as usize - 1),
            (w as usize - 1, h as usize - 1),
        ];
        corners
            .iter()
            .map(|&(x, y)| (f64::from(buf[(y * w as usize + x) * 4]) - center).abs())
            .sum::<f64>()
            / 4.0
    };
    let c_idx = ((h as usize / 2) * w as usize + w as usize / 2) * 4;
    assert!(
        (f64::from(flat_res.rgba8[c_idx]) - f64::from(vig_img[c_idx])).abs() <= 1.0,
        "center luminance drifted beyond 1 LSB"
    );
    let vig_mae_before = corner_center_mae(&vig_img);
    let vig_mae_after = corner_center_mae(&flat_res.rgba8);
    assert!(
        vig_mae_after <= vig_mae_before * 0.2,
        "vignette MAE reduction < 80%: {vig_mae_before:.2} -> {vig_mae_after:.2}"
    );

    // Negative vignette darkens corners; midpoint and roundness produce measurable diffs on wide frames.
    let wide_w = 160_u32;
    let wide_h = 80_u32;
    let uniform_wide: Vec<u8> = [180_u8, 180, 180, 255].repeat((wide_w * wide_h) as usize);
    let dark_vig = apply_lens_optical_correction_rgba8(
        &uniform_wide,
        wide_w,
        wide_h,
        &LensOpticalProfile {
            vignette_amount: -0.6,
            vignette_midpoint: 0.5,
            vignette_roundness: 1.0,
            ..Default::default()
        },
    )
    .expect("negative vignette");
    let wc = ((wide_h as usize / 2) * wide_w as usize + wide_w as usize / 2) * 4;
    let mean_corner_dark = (f64::from(dark_vig.rgba8[0])
        + f64::from(dark_vig.rgba8[(wide_w as usize - 1) * 4])
        + f64::from(dark_vig.rgba8[(wide_h as usize - 1) * wide_w as usize * 4])
        + f64::from(dark_vig.rgba8[((wide_h * wide_w) as usize - 1) * 4]))
        * 0.25;
    assert!(mean_corner_dark < f64::from(dark_vig.rgba8[wc]) - 15.0);

    let mid_low = apply_lens_optical_correction_rgba8(
        &uniform_wide,
        wide_w,
        wide_h,
        &LensOpticalProfile {
            vignette_amount: -0.6,
            vignette_midpoint: 0.2,
            vignette_roundness: 0.0,
            ..Default::default()
        },
    )
    .expect("mid low");
    let mid_high = apply_lens_optical_correction_rgba8(
        &uniform_wide,
        wide_w,
        wide_h,
        &LensOpticalProfile {
            vignette_amount: -0.6,
            vignette_midpoint: 1.0,
            vignette_roundness: 0.0,
            ..Default::default()
        },
    )
    .expect("mid high");
    let (mid_diff, _) = rgb_mae_psnr(&mid_low.rgba8, &mid_high.rgba8, None);
    assert!(mid_diff > 5.0);

    let round_ell = apply_lens_optical_correction_rgba8(
        &uniform_wide,
        wide_w,
        wide_h,
        &LensOpticalProfile {
            vignette_amount: -0.6,
            vignette_midpoint: 0.5,
            vignette_roundness: -1.0,
            ..Default::default()
        },
    )
    .expect("round ell");
    let round_circ = apply_lens_optical_correction_rgba8(
        &uniform_wide,
        wide_w,
        wide_h,
        &LensOpticalProfile {
            vignette_amount: -0.6,
            vignette_midpoint: 0.5,
            vignette_roundness: 1.0,
            ..Default::default()
        },
    )
    .expect("round circ");
    let (round_diff, _) = rgb_mae_psnr(&round_ell.rgba8, &round_circ.rgba8, None);
    assert!(round_diff > 2.0);

    // 2. Auto-crop: strong pincushion, non-monotonic higher-order radial, strong barrel, and barrel + principal offset.
    let grid = build_ideal_grid_rgba8(w, h);
    let pin_strong = LensOpticalProfile {
        k1: 0.35,
        auto_crop: false,
        ..Default::default()
    };
    let pin_oob = apply_lens_optical_correction_rgba8(&grid, w, h, &pin_strong).expect("pin oob");
    assert!(pin_oob.report.out_of_bounds_pixels > 0);
    let pin_safe = apply_lens_optical_correction_rgba8(
        &grid,
        w,
        h,
        &LensOpticalProfile {
            auto_crop: true,
            ..pin_strong
        },
    )
    .expect("pin safe");
    assert!(pin_safe.report.auto_crop_zoom > 1.0);
    assert_eq!(pin_safe.report.out_of_bounds_pixels, 0);

    let non_mono = LensOpticalProfile {
        k1: 0.8,
        k2: -0.5,
        k3: -0.3,
        auto_crop: true,
        ..Default::default()
    };
    let non_mono_res =
        apply_lens_optical_correction_rgba8(&grid, w, h, &non_mono).expect("nonmono");
    assert!(non_mono_res.report.auto_crop_zoom > 1.0);
    assert_eq!(non_mono_res.report.out_of_bounds_pixels, 0);

    // Exhaustive perimeter verification across multiple dimensions for non-monotonic polynomial.
    for (nw, nh) in [(200_u32, 200_u32), (400, 100), (512, 512)] {
        let nb = vec![128_u8; (nw * nh * 4) as usize];
        let nr =
            apply_lens_optical_correction_rgba8(&nb, nw, nh, &non_mono).expect("nonmono extra dim");
        assert!(nr.report.auto_crop_zoom > 1.0);
        assert_eq!(
            nr.report.out_of_bounds_pixels, 0,
            "OOB leak on {nw}x{nh} non-monotonic auto_crop"
        );
    }

    // Sub-grid perimeter bulge right around zoom == 1.0 must never bypass early-return check.
    let zoom1_gap = LensOpticalProfile {
        k1: -0.114_355_94,
        k2: 0.370_458,
        k3: -0.3,
        auto_crop: true,
        ..Default::default()
    };
    let z1_buf = vec![128_u8; 512_usize * 512 * 4];
    let z1_res =
        apply_lens_optical_correction_rgba8(&z1_buf, 512, 512, &zoom1_gap).expect("zoom1 gap");
    assert_eq!(
        z1_res.report.out_of_bounds_pixels, 0,
        "OOB leak on zoom==1.0 early-return path"
    );
    assert!(z1_res.report.auto_crop_zoom > 1.0);

    let barrel_strong = apply_lens_optical_correction_rgba8(
        &grid,
        w,
        h,
        &LensOpticalProfile {
            k1: -0.35,
            auto_crop: true,
            ..Default::default()
        },
    )
    .expect("barrel strong");
    assert_eq!(barrel_strong.report.out_of_bounds_pixels, 0);
    assert!(barrel_strong.report.auto_crop_zoom >= 1.0);

    let barrel_shifted = apply_lens_optical_correction_rgba8(
        &grid,
        w,
        h,
        &LensOpticalProfile {
            k1: -0.25,
            principal_offset_x: 0.2,
            auto_crop: true,
            ..Default::default()
        },
    )
    .expect("barrel shifted");
    assert_eq!(barrel_shifted.report.out_of_bounds_pixels, 0);
    assert!(barrel_shifted.report.auto_crop_zoom > 1.0);

    // 3. Anamorphic 2.0x desqueeze restores a horizontally squeezed ellipse into a true circle.
    let sq_w = 128_u32;
    let sq_h = 128_u32;
    let mut squeezed = vec![0_u8; (sq_w * sq_h * 4) as usize];
    for y in 0..sq_h {
        for x in 0..sq_w {
            let ex = (f64::from(x) - 63.5) / 24.0;
            let ey = (f64::from(y) - 63.5) / 48.0;
            let v = if ex * ex + ey * ey <= 1.0 {
                255_u8
            } else {
                0_u8
            };
            let idx = ((y * sq_w + x) * 4) as usize;
            squeezed[idx] = v;
            squeezed[idx + 1] = v;
            squeezed[idx + 2] = v;
            squeezed[idx + 3] = 255;
        }
    }
    let desq = apply_lens_optical_correction_rgba8(
        &squeezed,
        sq_w,
        sq_h,
        &LensOpticalProfile {
            anamorphic_desqueeze: 2.0,
            auto_crop: true,
            ..Default::default()
        },
    )
    .expect("desqueeze");
    assert_eq!(desq.width, 256);
    assert_eq!(desq.height, 128);
    assert_eq!(desq.report.auto_crop_zoom, 1.0);
    assert_eq!(desq.report.out_of_bounds_pixels, 0);
    let (mut min_x, mut max_x, mut min_y, mut max_y) = (usize::MAX, 0_usize, usize::MAX, 0_usize);
    for y in 0..desq.height as usize {
        for x in 0..desq.width as usize {
            if desq.rgba8[(y * desq.width as usize + x) * 4] > 128 {
                min_x = min_x.min(x);
                max_x = max_x.max(x);
                min_y = min_y.min(y);
                max_y = max_y.max(y);
            }
        }
    }
    let aspect = (max_x - min_x + 1) as f64 / (max_y - min_y + 1) as f64;
    assert!(
        (aspect - 1.0).abs() <= 0.05,
        "desqueezed aspect {aspect:.4} outside 1.0 +/- 5%"
    );

    // 4. Filter comparison: Bilinear vs BicubicCatmullRom + mid-contrast ringing clamp check.
    let f_profile = LensOpticalProfile {
        k1: -0.18,
        p1: 0.02,
        ..Default::default()
    };
    let bi_res = apply_lens_optical_correction_rgba8(
        &grid,
        w,
        h,
        &LensOpticalProfile {
            filter: LensWarpFilter::Bilinear,
            ..f_profile
        },
    )
    .expect("bilinear");
    let bc_res = apply_lens_optical_correction_rgba8(
        &grid,
        w,
        h,
        &LensOpticalProfile {
            filter: LensWarpFilter::BicubicCatmullRom,
            ..f_profile
        },
    )
    .expect("bicubic");
    let (filter_diff, _) = rgb_mae_psnr(&bi_res.rgba8, &bc_res.rgba8, None);
    assert!(filter_diff > 0.0);

    // Mid-contrast step (64 vs 192) must never produce 0 or 255 ringing spikes.
    let mut step_img = vec![0_u8; (w * h * 4) as usize];
    for y in 0..h {
        for x in 0..w {
            let v = if x < w / 2 { 64_u8 } else { 192_u8 };
            let idx = ((y * w + x) * 4) as usize;
            step_img[idx] = v;
            step_img[idx + 1] = v;
            step_img[idx + 2] = v;
            step_img[idx + 3] = 255;
        }
    }
    let step_bc = apply_lens_optical_correction_rgba8(
        &step_img,
        w,
        h,
        &LensOpticalProfile {
            k1: -0.12,
            filter: LensWarpFilter::BicubicCatmullRom,
            auto_crop: true,
            ..Default::default()
        },
    )
    .expect("step bicubic");
    for px in step_bc.rgba8.as_chunks::<4>().0 {
        assert!(px[0] > 0 && px[0] < 255, "unexpected spike {}", px[0]);
    }

    // Verify bicubic sharpness advantage against bilinear on high-frequency distorted grid.
    let mut hi_distorted = vec![0_u8; grid.len()];
    for y in 0..h {
        for x in 0..w {
            let xd = (f64::from(x) - cx) / norm_r;
            let yd = (f64::from(y) - cy) / norm_r;
            let idx = ((y * w + x) * 4) as usize;
            if let Ok((xu, yu)) = undistort_normalized_point(xd, yd, &f_profile) {
                let s = sample_bilinear_rgb(&grid, w, h, xu * norm_r + cx, yu * norm_r + cy);
                hi_distorted[idx..idx + 4].copy_from_slice(&s);
            } else {
                hi_distorted[idx + 3] = 255;
            }
        }
    }
    let rec_bi = apply_lens_optical_correction_rgba8(
        &hi_distorted,
        w,
        h,
        &LensOpticalProfile {
            filter: LensWarpFilter::Bilinear,
            ..f_profile
        },
    )
    .expect("rec bi");
    let rec_bc = apply_lens_optical_correction_rgba8(
        &hi_distorted,
        w,
        h,
        &LensOpticalProfile {
            filter: LensWarpFilter::BicubicCatmullRom,
            ..f_profile
        },
    )
    .expect("rec bc");
    let (_, psnr_bi) = rgb_mae_psnr(&grid, &rec_bi.rgba8, None);
    let (_, psnr_bc) = rgb_mae_psnr(&grid, &rec_bc.rgba8, None);
    assert!(
        psnr_bc >= psnr_bi,
        "bicubic ({psnr_bc:.2}) should be >= bilinear ({psnr_bi:.2})"
    );

    println!(
        "S3_BENCH vig_mae={vig_mae_before:.2}->{vig_mae_after:.2} ({:.1}% down) pin_zoom={:.4} nonmono_zoom={:.4} barrel_shift_zoom={:.4} desq_aspect={aspect:.4} filter_diff={filter_diff:.3} psnr_bi={psnr_bi:.2} psnr_bc={psnr_bc:.2}",
        (1.0 - vig_mae_after / vig_mae_before) * 100.0,
        pin_safe.report.auto_crop_zoom,
        non_mono_res.report.auto_crop_zoom,
        barrel_shifted.report.auto_crop_zoom
    );
}

#[test]
fn s4_straight_alpha_preservation_and_hidden_rgb_non_leakage() {
    let w = 96_u32;
    let h = 96_u32;
    let make_ring = |hidden_rgb: [u8; 3]| -> Vec<u8> {
        let mut buf = vec![0_u8; (w * h * 4) as usize];
        for y in 0..h {
            for x in 0..w {
                let dx = f64::from(x) - 47.5;
                let dy = f64::from(y) - 47.5;
                let r = (dx * dx + dy * dy).sqrt();
                let idx = ((y * w + x) * 4) as usize;
                let a = if (16.0..=30.0).contains(&r) {
                    255_u8
                } else if (12.0..16.0).contains(&r) {
                    ((r - 12.0) / 4.0 * 255.0).round() as u8
                } else if (30.0..34.0).contains(&r) {
                    ((34.0 - r) / 4.0 * 255.0).round() as u8
                } else {
                    0_u8
                };
                if a == 0 {
                    buf[idx] = hidden_rgb[0];
                    buf[idx + 1] = hidden_rgb[1];
                    buf[idx + 2] = hidden_rgb[2];
                    buf[idx + 3] = 0;
                } else {
                    buf[idx] = 210;
                    buf[idx + 1] = 120;
                    buf[idx + 2] = 60;
                    buf[idx + 3] = a;
                }
            }
        }
        buf
    };

    let img_a = make_ring([255, 0, 255]);
    let img_b = make_ring([0, 255, 255]);

    let profiles = [
        LensOpticalProfile {
            k1: -0.2,
            k2: 0.05,
            p1: 0.01,
            anamorphic_desqueeze: 1.5,
            red_scale_offset: 0.02,
            blue_scale_offset: -0.02,
            vignette_amount: 0.4,
            vignette_midpoint: 0.6,
            vignette_roundness: 0.2,
            auto_crop: true,
            filter: LensWarpFilter::Bilinear,
            ..Default::default()
        },
        LensOpticalProfile {
            k1: -0.2,
            k2: 0.05,
            p1: 0.01,
            anamorphic_desqueeze: 1.5,
            red_scale_offset: 0.02,
            blue_scale_offset: -0.02,
            vignette_amount: 0.4,
            vignette_midpoint: 0.6,
            vignette_roundness: 0.2,
            auto_crop: true,
            filter: LensWarpFilter::BicubicCatmullRom,
            ..Default::default()
        },
        LensOpticalProfile::default(),
    ];

    for (idx, p) in profiles.iter().enumerate() {
        let ra = apply_lens_optical_correction_rgba8(&img_a, w, h, p).expect("run a");
        let rb = apply_lens_optical_correction_rgba8(&img_b, w, h, p).expect("run b");
        assert_eq!(ra.rgba8, rb.rgba8, "hidden RGB leaked on profile #{idx}");
        assert_report_bits_eq(&ra.report, &rb.report);

        let mut opaque_cnt = 0_usize;
        let mut semi_cnt = 0_usize;
        let mut trans_cnt = 0_usize;
        for px in ra.rgba8.as_chunks::<4>().0 {
            if px[3] == 0 {
                assert_eq!(*px, [0, 0, 0, 0], "non-zero RGB on alpha==0 pixel");
                trans_cnt += 1;
            } else if px[3] == 255 {
                opaque_cnt += 1;
            } else {
                semi_cnt += 1;
            }
        }
        assert!(opaque_cnt > 0 && semi_cnt > 0 && trans_cnt > 0);
    }

    println!("S4_BENCH hidden_rgb_leak_bytes=0 profiles_verified=3 alpha_zero_norm=strict");
}

#[test]
fn s5_boundaries_invalid_inputs_oom_precheck_and_determinism() {
    // 1. Minimal 1x1 and odd dimensions.
    let one_px = vec![120_u8, 130, 140, 255];
    let r1 = apply_lens_optical_correction_rgba8(&one_px, 1, 1, &LensOpticalProfile::default())
        .expect("1x1 identity");
    assert_eq!(r1.rgba8, one_px);

    // 1x1 + principal_offset_x = 0.2: auto_crop=false accepts with OOB=1, true rejects.
    let shift_1x1 = LensOpticalProfile {
        principal_offset_x: 0.2,
        auto_crop: false,
        ..Default::default()
    };
    let r1s = apply_lens_optical_correction_rgba8(&one_px, 1, 1, &shift_1x1)
        .expect("1x1 shifted no crop");
    assert_eq!(r1s.report.out_of_bounds_pixels, 1);
    assert!(matches!(
        apply_lens_optical_correction_rgba8(
            &one_px,
            1,
            1,
            &LensOpticalProfile {
                auto_crop: true,
                ..shift_1x1
            }
        ),
        Err(RenderError::InvalidRequest(_))
    ));

    for (ow, oh) in [(3_u32, 5_u32), (65, 47)] {
        let buf = build_ideal_grid_rgba8(ow, oh);
        let res = apply_lens_optical_correction_rgba8(
            &buf,
            ow,
            oh,
            &LensOpticalProfile {
                k1: -0.1,
                anamorphic_desqueeze: 1.33,
                red_scale_offset: 0.01,
                vignette_amount: 0.2,
                auto_crop: true,
                ..Default::default()
            },
        )
        .expect("odd dim");
        assert_eq!(res.report.out_of_bounds_pixels, 0);
    }

    // 2. Endpoint values accepted.
    let endpoints = [
        LensOpticalProfile {
            principal_offset_x: -MAX_PRINCIPAL_OFFSET,
            principal_offset_y: MAX_PRINCIPAL_OFFSET,
            k1: -MAX_RADIAL_K1,
            k2: -MAX_RADIAL_K2,
            k3: -MAX_RADIAL_K3,
            p1: -MAX_TANGENTIAL_P,
            p2: MAX_TANGENTIAL_P,
            anamorphic_desqueeze: MIN_ANAMORPHIC_DESQUEEZE,
            red_scale_offset: -MAX_CA_SCALE_OFFSET,
            blue_scale_offset: MAX_CA_SCALE_OFFSET,
            vignette_amount: -MAX_VIGNETTE_AMOUNT,
            vignette_midpoint: MIN_VIGNETTE_MIDPOINT,
            vignette_roundness: -MAX_VIGNETTE_ROUNDNESS,
            ..Default::default()
        },
        LensOpticalProfile {
            principal_offset_x: MAX_PRINCIPAL_OFFSET,
            principal_offset_y: -MAX_PRINCIPAL_OFFSET,
            k1: MAX_RADIAL_K1,
            k2: MAX_RADIAL_K2,
            k3: MAX_RADIAL_K3,
            p1: MAX_TANGENTIAL_P,
            p2: -MAX_TANGENTIAL_P,
            anamorphic_desqueeze: MAX_ANAMORPHIC_DESQUEEZE,
            red_scale_offset: MAX_CA_SCALE_OFFSET,
            blue_scale_offset: -MAX_CA_SCALE_OFFSET,
            vignette_amount: MAX_VIGNETTE_AMOUNT,
            vignette_midpoint: MAX_VIGNETTE_MIDPOINT,
            vignette_roundness: MAX_VIGNETTE_ROUNDNESS,
            ..Default::default()
        },
    ];
    for ep in &endpoints {
        ep.validate().expect("endpoint validate");
    }

    // 3. Negative-zero inputs accepted and normalized out of reports.
    let neg_zero = LensOpticalProfile {
        principal_offset_x: -0.0,
        principal_offset_y: -0.0,
        k1: -0.0,
        k2: -0.0,
        k3: -0.0,
        p1: -0.0,
        p2: -0.0,
        red_scale_offset: -0.0,
        blue_scale_offset: -0.0,
        vignette_amount: -0.0,
        vignette_midpoint: -0.0,
        vignette_roundness: -0.0,
        ..Default::default()
    };
    let nz_res = apply_lens_optical_correction_rgba8(&one_px, 1, 1, &neg_zero).expect("neg zero");
    assert_no_neg_zero(nz_res.report.auto_crop_zoom, "auto_crop_zoom");
    assert_no_neg_zero(nz_res.report.vignette_min_gain, "vignette_min_gain");
    assert_no_neg_zero(nz_res.report.vignette_max_gain, "vignette_max_gain");

    // 4. OOM pre-checks (zero dim, overflow, input budget, post-desqueeze output budget, len mismatch).
    assert!(matches!(
        apply_lens_optical_correction_rgba8(&[], 0, 1, &LensOpticalProfile::default()),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        apply_lens_optical_correction_rgba8(&[], 1, 0, &LensOpticalProfile::default()),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        compute_auto_crop_zoom(u32::MAX, 2, &LensOpticalProfile::default()),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        apply_lens_optical_correction_rgba8(&[], 4097, 4096, &LensOpticalProfile::default()),
        Err(RenderError::InvalidRequest(_))
    ));
    let _ = MAX_LENS_CORRECTION_PIXELS;
    assert!(matches!(
        apply_lens_optical_correction_rgba8(
            &[],
            3000,
            3000,
            &LensOpticalProfile {
                anamorphic_desqueeze: 2.0,
                ..Default::default()
            }
        ),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        apply_lens_optical_correction_rgba8(&[0; 8], 2, 2, &LensOpticalProfile::default()),
        Err(RenderError::InvalidRequest(_))
    ));

    // 5. Out-of-range and non-finite (including -NaN / +/-Inf) rejection.
    let bad_vals = [f64::NAN, -f64::NAN, f64::INFINITY, f64::NEG_INFINITY];
    for &bv in &bad_vals {
        assert!(matches!(
            distort_normalized_point(bv, 0.0, &LensOpticalProfile::default()),
            Err(RenderError::InvalidRequest(_))
        ));
        assert!(matches!(
            undistort_normalized_point(0.0, bv, &LensOpticalProfile::default()),
            Err(RenderError::InvalidRequest(_))
        ));
        assert!(matches!(
            (LensOpticalProfile {
                k1: bv,
                ..Default::default()
            })
            .validate(),
            Err(RenderError::InvalidRequest(_))
        ));
        assert!(matches!(
            (LensOpticalProfile {
                anamorphic_desqueeze: bv,
                ..Default::default()
            })
            .validate(),
            Err(RenderError::InvalidRequest(_))
        ));
        assert!(matches!(
            (LensOpticalProfile {
                vignette_amount: bv,
                ..Default::default()
            })
            .validate(),
            Err(RenderError::InvalidRequest(_))
        ));
    }
    let bad_profiles = [
        LensOpticalProfile {
            principal_offset_x: 0.21,
            ..Default::default()
        },
        LensOpticalProfile {
            k1: 0.81,
            ..Default::default()
        },
        LensOpticalProfile {
            k2: -0.51,
            ..Default::default()
        },
        LensOpticalProfile {
            k3: 0.31,
            ..Default::default()
        },
        LensOpticalProfile {
            p1: -0.16,
            ..Default::default()
        },
        LensOpticalProfile {
            p2: 0.16,
            ..Default::default()
        },
        LensOpticalProfile {
            anamorphic_desqueeze: 0.99,
            ..Default::default()
        },
        LensOpticalProfile {
            anamorphic_desqueeze: 2.01,
            ..Default::default()
        },
        LensOpticalProfile {
            red_scale_offset: 0.06,
            ..Default::default()
        },
        LensOpticalProfile {
            blue_scale_offset: -0.06,
            ..Default::default()
        },
        LensOpticalProfile {
            vignette_amount: 1.01,
            ..Default::default()
        },
        LensOpticalProfile {
            vignette_midpoint: -0.01,
            ..Default::default()
        },
        LensOpticalProfile {
            vignette_roundness: 1.01,
            ..Default::default()
        },
    ];
    for bp in &bad_profiles {
        assert!(matches!(bp.validate(), Err(RenderError::InvalidRequest(_))));
    }

    // 6. Strict determinism across repeated runs.
    let grid = build_ideal_grid_rgba8(96, 72);
    let det_profile = LensOpticalProfile {
        principal_offset_x: 0.03,
        principal_offset_y: -0.02,
        k1: -0.18,
        k2: 0.04,
        k3: -0.01,
        p1: 0.01,
        p2: -0.005,
        anamorphic_desqueeze: 1.33,
        red_scale_offset: 0.015,
        blue_scale_offset: -0.015,
        vignette_amount: 0.45,
        vignette_midpoint: 0.55,
        vignette_roundness: -0.2,
        auto_crop: true,
        filter: LensWarpFilter::BicubicCatmullRom,
    };
    let d1 = apply_lens_optical_correction_rgba8(&grid, 96, 72, &det_profile).expect("det 1");
    let d2 = apply_lens_optical_correction_rgba8(&grid, 96, 72, &det_profile).expect("det 2");
    assert_eq!(d1.rgba8, d2.rgba8);
    assert_report_bits_eq(&d1.report, &d2.report);

    println!(
        "S5_BENCH boundaries=ok oom_precheck=ok nan_neg_zero=ok determinism_bits=exact det_zoom={:.6}",
        d1.report.auto_crop_zoom
    );
}
