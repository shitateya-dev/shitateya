//! 利用者シナリオ: 知覚 CIELAB 最適輸送カラーマッチ転写＆3D LUT（.cube）自動蒸留・四面体補間エンジン（#1303）。

use shitateya_core::features::render::domain::{
    apply_cube_lut_tetrahedral, cielab_to_srgb_u8, delta_e76, fit_color_transfer_model,
    generate_color_transfer_cube_lut, parse_cube_lut, serialize_cube_lut, srgb_u8_to_cielab,
    transfer_color_look, ColorTransferConfig, ColorTransferMode, ColorTransferModel, CubeLut3D,
    RenderError, MAX_COLOR_TRANSFER_PIXELS, MAX_CUBE_LUT_TEXT_BYTES,
};

const MAX_FINITE_PSNR_DB: f64 = 99.0;

struct XorShift64(u64);

impl XorShift64 {
    fn new(seed: u64) -> Self {
        Self(seed)
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn next_unit(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / ((1_u64 << 53) as f64)
    }

    /// Irwin-Hall approximate standard normal N(0, 1).
    fn next_normal(&mut self) -> f64 {
        let mut s = 0.0;
        for _ in 0..12 {
            s += self.next_unit();
        }
        s - 6.0
    }
}

fn build_lab_image(
    width: u32,
    height: u32,
    seed: u64,
    generator: impl Fn(&mut XorShift64, u32, u32) -> ([f64; 3], u8),
) -> Vec<u8> {
    let mut rng = XorShift64::new(seed);
    let mut rgba = Vec::with_capacity((width * height * 4) as usize);
    for y in 0..height {
        for x in 0..width {
            let (lab, alpha) = generator(&mut rng, x, y);
            let rgb = cielab_to_srgb_u8(lab);
            rgba.extend_from_slice(&[rgb[0], rgb[1], rgb[2], alpha]);
        }
    }
    rgba
}

fn independent_weighted_stats_lab(rgba: &[u8]) -> (usize, [f64; 3], [[f64; 3]; 3]) {
    let mut count = 0usize;
    let mut w_sum = 0.0f64;
    let mut mean = [0.0f64; 3];
    for px in rgba.as_chunks::<4>().0 {
        if px[3] == 0 {
            continue;
        }
        count += 1;
        let w = f64::from(px[3]) / 255.0;
        let lab = srgb_u8_to_cielab([px[0], px[1], px[2]]);
        w_sum += w;
        mean[0] += w * lab[0];
        mean[1] += w * lab[1];
        mean[2] += w * lab[2];
    }
    assert!(count > 0 && w_sum > 0.0);
    mean = [mean[0] / w_sum, mean[1] / w_sum, mean[2] / w_sum];

    let mut cov = [[0.0f64; 3]; 3];
    for px in rgba.as_chunks::<4>().0 {
        if px[3] == 0 {
            continue;
        }
        let w = f64::from(px[3]) / 255.0;
        let lab = srgb_u8_to_cielab([px[0], px[1], px[2]]);
        let d = [lab[0] - mean[0], lab[1] - mean[1], lab[2] - mean[2]];
        for (i, row) in cov.iter_mut().enumerate() {
            for (j, cell) in row.iter_mut().enumerate() {
                *cell += w * d[i] * d[j];
            }
        }
    }
    for row in &mut cov {
        for cell in row.iter_mut() {
            *cell /= w_sum;
        }
    }
    (count, mean, cov)
}

fn independent_unweighted_mean_lab(rgba: &[u8]) -> [f64; 3] {
    let mut count = 0usize;
    let mut sum = [0.0f64; 3];
    for px in rgba.as_chunks::<4>().0 {
        if px[3] == 0 {
            continue;
        }
        count += 1;
        let lab = srgb_u8_to_cielab([px[0], px[1], px[2]]);
        sum[0] += lab[0];
        sum[1] += lab[1];
        sum[2] += lab[2];
    }
    [
        sum[0] / count as f64,
        sum[1] / count as f64,
        sum[2] / count as f64,
    ]
}

fn frobenius_diff(a: &[[f64; 3]; 3], b: &[[f64; 3]; 3]) -> f64 {
    let mut s = 0.0f64;
    for (ra, rb) in a.iter().zip(b.iter()) {
        for (va, vb) in ra.iter().zip(rb.iter()) {
            let d = va - vb;
            s += d * d;
        }
    }
    s.sqrt()
}

fn visible_rgb8_mae_psnr(a: &[u8], b: &[u8]) -> (f64, f64) {
    assert_eq!(a.len(), b.len());
    let mut sum_abs = 0.0f64;
    let mut sum_sq = 0.0f64;
    let mut channels = 0usize;
    for (pa, pb) in a.as_chunks::<4>().0.iter().zip(b.as_chunks::<4>().0.iter()) {
        if pa[3] == 0 {
            continue;
        }
        for c in 0..3 {
            let d = f64::from(pa[c]) - f64::from(pb[c]);
            sum_abs += d.abs();
            sum_sq += d * d;
            channels += 1;
        }
    }
    assert!(channels > 0);
    let mae = sum_abs / channels as f64;
    let mse = sum_sq / channels as f64;
    let psnr = if mse <= 1e-12 {
        MAX_FINITE_PSNR_DB
    } else {
        (10.0 * ((255.0_f64 * 255.0_f64) / mse).log10()).min(MAX_FINITE_PSNR_DB)
    };
    (mae, psnr)
}

/// Computes eigenvalues of a symmetric 3x3 matrix via deterministic Jacobi iteration.
fn sym3_eigenvalues(mat: [[f64; 3]; 3]) -> [f64; 3] {
    let mut a = mat;
    for _ in 0..64 {
        let mut p = 0usize;
        let mut q = 1usize;
        let mut max_off = a[0][1].abs();
        if a[0][2].abs() > max_off {
            p = 0;
            q = 2;
            max_off = a[0][2].abs();
        }
        if a[1][2].abs() > max_off {
            p = 1;
            q = 2;
            max_off = a[1][2].abs();
        }
        if max_off < 1e-13 {
            break;
        }
        let app = a[p][p];
        let aqq = a[q][q];
        let apq = a[p][q];
        let phi = 0.5 * (2.0 * apq).atan2(aqq - app);
        let c = phi.cos();
        let s = phi.sin();
        let mut r = 0usize;
        while r < 3 {
            if r != p && r != q {
                let arp = a[r][p];
                let arq = a[r][q];
                a[r][p] = c * arp - s * arq;
                a[p][r] = a[r][p];
                a[r][q] = s * arp + c * arq;
                a[q][r] = a[r][q];
            }
            r += 1;
        }
        a[p][p] = c * c * app - 2.0 * s * c * apq + s * s * aqq;
        a[q][q] = s * s * app + 2.0 * s * c * apq + c * c * aqq;
        a[p][q] = 0.0;
        a[q][p] = 0.0;
    }
    let mut vals = [a[0][0], a[1][1], a[2][2]];
    vals.sort_by(|x, y| x.partial_cmp(y).unwrap());
    vals
}

fn cool_to_warm_pair() -> (u32, u32, Vec<u8>, u32, u32, Vec<u8>) {
    let (sw, sh) = (65u32, 47u32);
    let (rw, rh) = (48u32, 36u32);
    let src = build_lab_image(sw, sh, 0x1303_0001, |rng, x, y| {
        let l = 42.0 + 24.0 * (f64::from(x) / f64::from(sw - 1)) + 2.5 * rng.next_normal();
        let a = -6.0 + 6.0 * (f64::from(y) / f64::from(sh - 1)) + 2.0 * rng.next_normal();
        let b = -20.0 + 10.0 * (f64::from(x) / f64::from(sw - 1)) + 2.0 * rng.next_normal();
        (
            [
                l.clamp(30.0, 78.0),
                a.clamp(-18.0, 10.0),
                b.clamp(-30.0, 0.0),
            ],
            255,
        )
    });
    let rref = build_lab_image(rw, rh, 0x1303_0002, |rng, x, y| {
        let l = 48.0 + 20.0 * (f64::from(y) / f64::from(rh - 1)) + 2.5 * rng.next_normal();
        let a = 10.0 + 6.0 * (f64::from(x) / f64::from(rw - 1)) + 2.0 * rng.next_normal();
        let b = 22.0 + 8.0 * (f64::from(y) / f64::from(rh - 1)) + 2.0 * rng.next_normal();
        (
            [l.clamp(34.0, 80.0), a.clamp(-2.0, 24.0), b.clamp(8.0, 38.0)],
            255,
        )
    });
    (sw, sh, src, rw, rh, rref)
}

fn correlated_pair() -> (u32, u32, Vec<u8>, Vec<u8>) {
    let (w, h) = (80u32, 60u32);
    // Source: negative correlation between L* and b* (bright = cool, dark = warm),
    // kept inside sRGB gamut and within default max_gain (4.0) OT eigenvalue ratio (~3.2).
    let src = build_lab_image(w, h, 0x1303_0101, |rng, _x, _y| {
        let z1 = rng.next_normal();
        let z2 = rng.next_normal();
        let z3 = rng.next_normal();
        let l = 56.0 + 9.0 * z1;
        let a = -1.0 + 4.5 * z2 + 2.5 * z1;
        let b = -6.0 - 7.5 * z1 + 5.2 * z3;
        (
            [
                l.clamp(30.0, 82.0),
                a.clamp(-18.0, 18.0),
                b.clamp(-28.0, 20.0),
            ],
            255,
        )
    });
    // Reference: positive correlation between L* and b* (shadows = teal, highlights = orange).
    let rref = build_lab_image(w, h, 0x1303_0102, |rng, _x, _y| {
        let z1 = rng.next_normal();
        let z2 = rng.next_normal();
        let z3 = rng.next_normal();
        let l = 56.0 + 9.0 * z1;
        let a = 5.0 + 3.5 * z1 + 4.5 * z2;
        let b = 6.0 + 7.5 * z1 + 5.2 * z3;
        (
            [
                l.clamp(30.0, 82.0),
                a.clamp(-16.0, 24.0),
                b.clamp(-20.0, 30.0),
            ],
            255,
        )
    });
    (w, h, src, rref)
}

fn assert_vec3_close(actual: [f64; 3], expected: [f64; 3], tol: f64, label: &str) {
    for c in 0..3 {
        assert!(
            (actual[c] - expected[c]).abs() <= tol,
            "{label} ch={c}: actual={} expected={} tol={tol}",
            actual[c],
            expected[c]
        );
    }
}

fn assert_mat3_bits_eq(a: [[f64; 3]; 3], b: [[f64; 3]; 3], label: &str) {
    for i in 0..3 {
        for j in 0..3 {
            assert_eq!(
                a[i][j].to_bits(),
                b[i][j].to_bits(),
                "{label}[{i}][{j}] bit mismatch: {} vs {}",
                a[i][j],
                b[i][j]
            );
        }
    }
}

fn assert_vec3_bits_eq(a: [f64; 3], b: [f64; 3], label: &str) {
    for i in 0..3 {
        assert_eq!(
            a[i].to_bits(),
            b[i].to_bits(),
            "{label}[{i}] bit mismatch: {} vs {}",
            a[i],
            b[i]
        );
    }
}

fn assert_model_bits_eq(a: &ColorTransferModel, b: &ColorTransferModel, label: &str) {
    assert_eq!(a.mode, b.mode, "{label} mode mismatch");
    assert_eq!(a.valid_src_pixels, b.valid_src_pixels);
    assert_eq!(a.valid_ref_pixels, b.valid_ref_pixels);
    assert_eq!(a.max_gain.to_bits(), b.max_gain.to_bits());
    assert_eq!(a.covariance_eps.to_bits(), b.covariance_eps.to_bits());
    assert_vec3_bits_eq(a.src_mean_lab, b.src_mean_lab, label);
    assert_vec3_bits_eq(a.ref_mean_lab, b.ref_mean_lab, label);
    assert_mat3_bits_eq(a.src_cov_lab, b.src_cov_lab, label);
    assert_mat3_bits_eq(a.ref_cov_lab, b.ref_cov_lab, label);
    assert_mat3_bits_eq(a.transform_matrix, b.transform_matrix, label);
}

#[test]
fn scenario_1_cool_to_warm_transfer_weighted_stats_and_d65_lab_accuracy() {
    // 1. D65 known CIELAB coordinates & roundtrip.
    let d65_refs: [([u8; 3], [f64; 3], f64, &str); 6] = [
        ([0, 0, 0], [0.0, 0.0, 0.0], 0.05, "black"),
        ([255, 255, 255], [100.0, 0.0, 0.0], 0.05, "white"),
        ([128, 128, 128], [53.59, 0.0, 0.0], 0.5, "mid_gray"),
        ([255, 0, 0], [53.23, 80.11, 67.22], 0.5, "red"),
        ([0, 255, 0], [87.74, -86.18, 83.18], 0.5, "green"),
        ([0, 0, 255], [32.30, 79.20, -107.86], 0.5, "blue"),
    ];
    for (rgb, expected_lab, tol, name) in d65_refs {
        let lab = srgb_u8_to_cielab(rgb);
        assert_vec3_close(lab, expected_lab, tol, name);
        let rt = cielab_to_srgb_u8(lab);
        for c in 0..3 {
            assert!(
                (i32::from(rt[c]) - i32::from(rgb[c])).abs() <= 1,
                "roundtrip {name} ch={c}: {rgb:?} -> {rt:?}"
            );
        }
    }
    // delta_e76 properties.
    let de = delta_e76([50.0, 0.0, 0.0], [53.0, 4.0, 0.0]);
    assert!((de - 5.0).abs() <= 1e-12);
    assert_eq!(
        de.to_bits(),
        delta_e76([53.0, 4.0, 0.0], [50.0, 0.0, 0.0]).to_bits()
    );
    assert_eq!(
        delta_e76([42.0, -10.0, 15.0], [42.0, -10.0, 15.0]).to_bits(),
        0.0_f64.to_bits()
    );

    // 2. Cool (65x47) -> Warm (48x36) cinematic look transfer.
    let (sw, sh, src, rw, rh, rref) = cool_to_warm_pair();
    let cfg = ColorTransferConfig::default();
    let res = transfer_color_look(&src, sw, sh, &rref, rw, rh, cfg).expect("transfer ok");
    let rpt = &res.report;

    let (src_cnt, src_mean, _) = independent_weighted_stats_lab(&src);
    let (ref_cnt, ref_mean, _) = independent_weighted_stats_lab(&rref);
    let (_, out_mean, _) = independent_weighted_stats_lab(&res.rgba);
    let expected_de_before = delta_e76(src_mean, ref_mean);
    let expected_de_after = delta_e76(out_mean, ref_mean);

    assert_eq!(rpt.valid_src_pixels, src_cnt);
    assert_eq!(rpt.valid_ref_pixels, ref_cnt);
    assert_vec3_close(rpt.src_mean_lab, src_mean, 1e-6, "src_mean_lab");
    assert_vec3_close(rpt.ref_mean_lab, ref_mean, 1e-6, "ref_mean_lab");
    assert_vec3_close(rpt.out_mean_lab, out_mean, 1e-6, "out_mean_lab");
    assert!((rpt.delta_e_before - expected_de_before).abs() <= 1e-6);
    assert!((rpt.delta_e_after - expected_de_after).abs() <= 1e-6);

    println!(
        "BENCH_S1_COOL_TO_WARM src={}x{} ref={}x{} delta_e_before={:.3} delta_e_after={:.3} reduction={:.1}%",
        sw,
        sh,
        rw,
        rh,
        rpt.delta_e_before,
        rpt.delta_e_after,
        (1.0 - rpt.delta_e_after / rpt.delta_e_before) * 100.0
    );
    assert!(rpt.delta_e_before > 15.0);
    assert!(rpt.delta_e_after < rpt.delta_e_before * 0.25);
    assert!(rpt.delta_e_after < 5.0);

    // 3. Semi-transparent alpha-weighted statistics (alpha=255 vs alpha=1..=20).
    let (ww, wh) = (16u32, 16u32);
    let mut w_src = Vec::with_capacity((ww * wh * 4) as usize);
    let mut w_ref = Vec::with_capacity((ww * wh * 4) as usize);
    for i in 0..(ww * wh) {
        if i.is_multiple_of(4) {
            // Heavy opaque warm pixels.
            w_src.extend_from_slice(&[200, 140, 90, 255]);
            w_ref.extend_from_slice(&[90, 150, 210, 255]);
        } else {
            // Many low-alpha cool/warm outliers that would skew unweighted mean strongly.
            let a = (1 + (i % 10)) as u8;
            w_src.extend_from_slice(&[30, 80, 210, a]);
            w_ref.extend_from_slice(&[220, 90, 40, a]);
        }
    }
    let w_model =
        fit_color_transfer_model(&w_src, ww, wh, &w_ref, ww, wh, cfg).expect("weighted fit");
    let w_res =
        transfer_color_look(&w_src, ww, wh, &w_ref, ww, wh, cfg).expect("weighted transfer");
    let (ew_scnt, ew_smean, ew_scov) = independent_weighted_stats_lab(&w_src);
    let (ew_rcnt, ew_rmean, ew_rcov) = independent_weighted_stats_lab(&w_ref);
    let (_, ew_omean, _) = independent_weighted_stats_lab(&w_res.rgba);
    let unw_smean = independent_unweighted_mean_lab(&w_src);
    let unw_rmean = independent_unweighted_mean_lab(&w_ref);

    assert_eq!(w_model.valid_src_pixels, ew_scnt);
    assert_eq!(w_model.valid_ref_pixels, ew_rcnt);
    assert_vec3_close(w_model.src_mean_lab, ew_smean, 1e-6, "weighted_src_mean");
    assert_vec3_close(w_model.ref_mean_lab, ew_rmean, 1e-6, "weighted_ref_mean");
    assert_vec3_close(
        w_res.report.out_mean_lab,
        ew_omean,
        1e-6,
        "weighted_out_mean",
    );
    for i in 0..3 {
        assert_vec3_close(w_model.src_cov_lab[i], ew_scov[i], 1e-6, "weighted_src_cov");
        assert_vec3_close(w_model.ref_cov_lab[i], ew_rcov[i], 1e-6, "weighted_ref_cov");
    }
    assert!(delta_e76(w_model.src_mean_lab, unw_smean) > 5.0);
    assert!(delta_e76(w_model.ref_mean_lab, unw_rmean) > 5.0);
    println!(
        "BENCH_S1_ALPHA_WEIGHTED src_div_from_unweighted={:.2} ref_div_from_unweighted={:.2}",
        delta_e76(w_model.src_mean_lab, unw_smean),
        delta_e76(w_model.ref_mean_lab, unw_rmean)
    );
}

#[test]
fn scenario_2_optimal_transport_outperforms_reinhard_on_correlated_distribution_and_max_gain() {
    let (w, h, src, rref) = correlated_pair();
    let cfg_reinhard = ColorTransferConfig {
        mode: ColorTransferMode::ReinhardDiagonal,
        ..ColorTransferConfig::default()
    };
    let cfg_ot = ColorTransferConfig {
        mode: ColorTransferMode::OptimalTransportCovariance,
        ..ColorTransferConfig::default()
    };

    let res_r = transfer_color_look(&src, w, h, &rref, w, h, cfg_reinhard).expect("reinhard ok");
    let res_ot = transfer_color_look(&src, w, h, &rref, w, h, cfg_ot).expect("ot ok");
    let model_ot = fit_color_transfer_model(&src, w, h, &rref, w, h, cfg_ot).expect("ot model ok");

    let (_, _, cov_src) = independent_weighted_stats_lab(&src);
    let (_, _, cov_ref) = independent_weighted_stats_lab(&rref);
    let (_, _, cov_r) = independent_weighted_stats_lab(&res_r.rgba);
    let (_, _, cov_ot) = independent_weighted_stats_lab(&res_ot.rgba);

    // Check Reinhard diagonal actually matches per-channel std-dev (not a mean-shift stub).
    for c in 0..3 {
        let std_ref = cov_ref[c][c].sqrt();
        let std_r = cov_r[c][c].sqrt();
        let rel_err = (std_r - std_ref).abs() / std_ref.max(1e-6);
        assert!(
            rel_err < 0.15,
            "Reinhard ch={c} std mismatch: ref={std_ref:.3} out={std_r:.3} rel_err={rel_err:.3}"
        );
    }

    let err_in = frobenius_diff(&cov_src, &cov_ref);
    let err_r = frobenius_diff(&cov_r, &cov_ref);
    let err_ot = frobenius_diff(&cov_ot, &cov_ref);
    let lb_ref = cov_ref[0][2];
    let lb_r = cov_r[0][2];
    let lb_ot = cov_ot[0][2];
    let lb_rel_err_ot = (lb_ot - lb_ref).abs() / lb_ref.abs().max(1e-6);

    println!(
        "BENCH_S2_COV_MATCH frob_in={:.2} frob_reinhard={:.2} frob_ot={:.2} cov_Lb_ref={:.2} cov_Lb_reinhard={:.2} cov_Lb_ot={:.2}",
        err_in, err_r, err_ot, lb_ref, lb_r, lb_ot
    );
    assert!(err_ot < err_in * 0.25);
    assert!(err_ot < err_r * 0.35);
    assert!(lb_ref > 0.0 && lb_r < 0.0 && lb_ot > 0.0);
    assert!(
        lb_rel_err_ot < 0.20,
        "OT Cov(L*, b*) relative error too large: {lb_rel_err_ot:.3}"
    );

    // Transform matrix symmetry & PSD check.
    let t = model_ot.transform_matrix;
    for (i, j) in [(0usize, 1usize), (0, 2), (1, 2)] {
        assert!((t[i][j] - t[j][i]).abs() < 1e-9, "T not symmetric");
    }
    let eigs = sym3_eigenvalues(t);
    assert!(eigs[0] >= -1e-9, "T not PSD: min_eig={}", eigs[0]);

    // Real max_gain clamping verification on low-variance src -> high-variance ref.
    let low_src = build_lab_image(48, 32, 0x1303_0201, |rng, _x, _y| {
        (
            [
                50.0 + 2.5 * rng.next_normal(),
                1.5 * rng.next_normal(),
                1.5 * rng.next_normal(),
            ],
            255,
        )
    });
    let high_ref = build_lab_image(48, 32, 0x1303_0202, |rng, _x, _y| {
        let z1 = rng.next_normal();
        let z2 = rng.next_normal();
        let z3 = rng.next_normal();
        (
            [
                (52.0 + 12.0 * z1).clamp(18.0, 88.0),
                (10.0 * z2).clamp(-35.0, 35.0),
                (12.0 * z3).clamp(-35.0, 35.0),
            ],
            255,
        )
    });
    let ot_unclamped = fit_color_transfer_model(
        &low_src,
        48,
        32,
        &high_ref,
        48,
        32,
        ColorTransferConfig {
            mode: ColorTransferMode::OptimalTransportCovariance,
            max_gain: 16.0,
            ..ColorTransferConfig::default()
        },
    )
    .expect("ot unclamped");
    let ot_clamped = fit_color_transfer_model(
        &low_src,
        48,
        32,
        &high_ref,
        48,
        32,
        ColorTransferConfig {
            mode: ColorTransferMode::OptimalTransportCovariance,
            max_gain: 1.5,
            ..ColorTransferConfig::default()
        },
    )
    .expect("ot clamped");
    let max_eig_unclamped = sym3_eigenvalues(ot_unclamped.transform_matrix)[2];
    let eigs_clamped = sym3_eigenvalues(ot_clamped.transform_matrix);
    assert!(
        max_eig_unclamped > 2.0,
        "expected unclamped max_eig > 2.0, got {max_eig_unclamped}"
    );
    assert!(eigs_clamped[0] >= -1e-9);
    assert!(
        (1.49..=1.5 + 1e-9).contains(&eigs_clamped[2]),
        "expected clamped max_eig near 1.5, got {}",
        eigs_clamped[2]
    );

    let rh_unclamped = fit_color_transfer_model(
        &low_src,
        48,
        32,
        &high_ref,
        48,
        32,
        ColorTransferConfig {
            mode: ColorTransferMode::ReinhardDiagonal,
            max_gain: 16.0,
            ..ColorTransferConfig::default()
        },
    )
    .expect("rh unclamped");
    let rh_clamped = fit_color_transfer_model(
        &low_src,
        48,
        32,
        &high_ref,
        48,
        32,
        ColorTransferConfig {
            mode: ColorTransferMode::ReinhardDiagonal,
            max_gain: 1.5,
            ..ColorTransferConfig::default()
        },
    )
    .expect("rh clamped");
    let rh_max_unclamped = (0..3)
        .map(|i| rh_unclamped.transform_matrix[i][i])
        .fold(0.0_f64, f64::max);
    let rh_max_clamped = (0..3)
        .map(|i| rh_clamped.transform_matrix[i][i])
        .fold(0.0_f64, f64::max);
    assert!(rh_max_unclamped > 2.0);
    assert!((1.49..=1.5 + 1e-9).contains(&rh_max_clamped));
    println!(
        "BENCH_S2_MAX_GAIN ot_unclamped={:.3} ot_clamped={:.3} rh_unclamped={:.3} rh_clamped={:.3}",
        max_eig_unclamped, eigs_clamped[2], rh_max_unclamped, rh_max_clamped
    );
}

#[test]
fn scenario_3_preserve_luminance_strength_interpolation_and_self_identity() {
    let (sw, sh, src, rw, rh, rref) = cool_to_warm_pair();
    let cfg_full = ColorTransferConfig::default();
    let cfg_luma = ColorTransferConfig {
        preserve_luminance: true,
        ..cfg_full
    };
    let cfg_zero = ColorTransferConfig {
        strength: 0.0,
        ..cfg_full
    };
    let cfg_zero_luma = ColorTransferConfig {
        strength: 0.0,
        preserve_luminance: true,
        ..cfg_full
    };
    let cfg_half = ColorTransferConfig {
        strength: 0.5,
        ..cfg_full
    };

    let res_full = transfer_color_look(&src, sw, sh, &rref, rw, rh, cfg_full).expect("full ok");
    let res_luma = transfer_color_look(&src, sw, sh, &rref, rw, rh, cfg_luma).expect("luma ok");
    let res_zero = transfer_color_look(&src, sw, sh, &rref, rw, rh, cfg_zero).expect("zero ok");
    let res_zero_luma =
        transfer_color_look(&src, sw, sh, &rref, rw, rh, cfg_zero_luma).expect("zero luma ok");
    let res_half = transfer_color_look(&src, sw, sh, &rref, rw, rh, cfg_half).expect("half ok");

    // (a) preserve_luminance = true: minimal per-pixel L* drift, strong (a*, b*) convergence.
    let mut sum_dl = 0.0f64;
    let mut vis = 0usize;
    for (ps, po) in src
        .as_chunks::<4>()
        .0
        .iter()
        .zip(res_luma.rgba.as_chunks::<4>().0.iter())
    {
        if ps[3] == 0 {
            continue;
        }
        let ls = srgb_u8_to_cielab([ps[0], ps[1], ps[2]])[0];
        let lo = srgb_u8_to_cielab([po[0], po[1], po[2]])[0];
        sum_dl += (lo - ls).abs();
        vis += 1;
    }
    let mean_dl = sum_dl / vis as f64;
    let ab_dist_in = (res_luma.report.src_mean_lab[1] - res_luma.report.ref_mean_lab[1])
        .hypot(res_luma.report.src_mean_lab[2] - res_luma.report.ref_mean_lab[2]);
    let ab_dist_out = (res_luma.report.out_mean_lab[1] - res_luma.report.ref_mean_lab[1])
        .hypot(res_luma.report.out_mean_lab[2] - res_luma.report.ref_mean_lab[2]);
    assert!(mean_dl < 1.0, "preserve_luminance mean |dL*|={mean_dl:.3}");
    assert!(
        ab_dist_out < ab_dist_in * 0.25,
        "preserve_luminance ab_dist_out={ab_dist_out:.3} vs in={ab_dist_in:.3}"
    );

    // (b) strength = 0.0: bit-exact identity on visible pixels (alpha=0 normalized).
    assert_eq!(res_zero.rgba, src);
    assert_eq!(res_zero_luma.rgba, src);

    // (c) strength = 0.5: pixelwise midpoint in CIELAB.
    let mut max_mid_de = 0.0f64;
    let mut sum_mid_de = 0.0f64;
    for ((ps, pf), ph) in src
        .as_chunks::<4>()
        .0
        .iter()
        .zip(res_full.rgba.as_chunks::<4>().0.iter())
        .zip(res_half.rgba.as_chunks::<4>().0.iter())
    {
        if ps[3] == 0 {
            continue;
        }
        let ls = srgb_u8_to_cielab([ps[0], ps[1], ps[2]]);
        let lf = srgb_u8_to_cielab([pf[0], pf[1], pf[2]]);
        let lh = srgb_u8_to_cielab([ph[0], ph[1], ph[2]]);
        let mid = [
            0.5 * (ls[0] + lf[0]),
            0.5 * (ls[1] + lf[1]),
            0.5 * (ls[2] + lf[2]),
        ];
        let d = delta_e76(lh, mid);
        max_mid_de = max_mid_de.max(d);
        sum_mid_de += d;
    }
    let mean_mid_de = sum_mid_de / vis as f64;
    assert!(max_mid_de < 2.0, "half strength max_mid_de={max_mid_de:.3}");
    assert!(
        mean_mid_de < 1.0,
        "half strength mean_mid_de={mean_mid_de:.3}"
    );
    assert!(res_half.report.delta_e_after < res_zero.report.delta_e_after);
    assert!(res_half.report.delta_e_after > res_full.report.delta_e_after);

    // (d) self-transfer src == ref identity.
    let self_model =
        fit_color_transfer_model(&src, sw, sh, &src, sw, sh, cfg_full).expect("self fit");
    let self_res =
        transfer_color_look(&src, sw, sh, &src, sw, sh, cfg_full).expect("self transfer");
    for i in 0..3 {
        for j in 0..3 {
            let expected = if i == j { 1.0 } else { 0.0 };
            assert!(
                (self_model.transform_matrix[i][j] - expected).abs() < 1e-5,
                "self T[{i}][{j}]={}",
                self_model.transform_matrix[i][j]
            );
        }
    }
    let (self_mae, _) = visible_rgb8_mae_psnr(&src, &self_res.rgba);
    let max_ch_diff = src
        .as_chunks::<4>()
        .0
        .iter()
        .zip(self_res.rgba.as_chunks::<4>().0.iter())
        .flat_map(|(a, b)| (0..3).map(move |c| (i32::from(a[c]) - i32::from(b[c])).abs()))
        .max()
        .unwrap_or(0);
    assert!(max_ch_diff <= 1, "self max_ch_diff={max_ch_diff}");
    assert!(self_mae < 0.2, "self_mae={self_mae:.4}");
    assert!(self_res.report.delta_e_after <= 0.5);

    println!(
        "BENCH_S3_CONTROLS luma_mae={:.3} ab_in={:.2} ab_out={:.2} half_mean_de={:.3} self_mae={:.4}",
        mean_dl, ab_dist_in, ab_dist_out, mean_mid_de, self_mae
    );
}

#[test]
fn scenario_4_cube_lut_distillation_roundtrip_and_six_tetrahedra_interpolation() {
    let (sw, sh, src, rw, rh, rref) = cool_to_warm_pair();
    let cfg = ColorTransferConfig::default();
    let model = fit_color_transfer_model(&src, sw, sh, &rref, rw, rh, cfg).expect("fit ok");
    let direct = transfer_color_look(&src, sw, sh, &rref, rw, rh, cfg).expect("direct ok");

    // Title sanitization + valid grid boundary roundtrip (2, 17, 33, 65).
    let nasty_title = "映画調 \"Teal\\Orange\"\r\n注入行\0\u{2028}仕上げ";
    let mut mae_17 = 0.0;
    let mut psnr_17 = 0.0;
    let mut mae_33 = 0.0;
    let mut psnr_33 = 0.0;

    for grid in [2usize, 17, 33, 65] {
        let lut = generate_color_transfer_cube_lut(&model, grid, nasty_title, false, 1.0)
            .expect("generate lut");
        let text = serialize_cube_lut(&lut).expect("serialize lut");
        assert!(text.len() <= MAX_CUBE_LUT_TEXT_BYTES);

        let lines: Vec<&str> = text.lines().collect();
        let title_line = lines.first().copied().expect("title line");
        assert!(title_line.starts_with("TITLE \"") && title_line.ends_with('"'));
        let inner = &title_line[7..title_line.len() - 1];
        assert!(inner.contains("映画調"), "safe Japanese lost: {inner}");
        assert!(
            !inner
                .chars()
                .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}')),
            "control char leaked into TITLE: {inner:?}"
        );
        // No unescaped quotes inside quoted string.
        let mut chars = inner.chars();
        while let Some(ch) = chars.next() {
            if ch == '\\' {
                assert!(
                    matches!(chars.next(), Some('\\' | '"')),
                    "bad escape in TITLE"
                );
            } else {
                assert_ne!(ch, '"', "unescaped quote in TITLE");
            }
        }
        assert_eq!(lines[1], format!("LUT_3D_SIZE {grid}"));
        assert_eq!(lines[2], "DOMAIN_MIN 0.000000 0.000000 0.000000");
        assert_eq!(lines[3], "DOMAIN_MAX 1.000000 1.000000 1.000000");
        assert_eq!(lines.len(), 4 + grid * grid * grid);

        // Parse back (use CRLF for one pass to verify Windows line endings).
        let text_to_parse = if grid == 17 {
            text.replace('\n', "\r\n")
        } else {
            text
        };
        let parsed = parse_cube_lut(&text_to_parse).expect("parse roundtrip");
        assert_eq!(parsed.grid_size, grid);
        assert!(parsed.title.contains("映画調"));
        assert_eq!(parsed.entries.len(), grid * grid * grid);
        for (a, b) in lut.entries.iter().zip(parsed.entries.iter()) {
            for c in 0..3 {
                assert!((a[c] - b[c]).abs() <= 1e-6);
                assert!(b[c].is_finite() && (0.0..=1.0).contains(&b[c]));
                if b[c] == 0.0 {
                    assert_eq!(b[c].to_bits(), 0.0_f64.to_bits(), "no -0.0");
                }
            }
        }

        if grid == 17 || grid == 33 {
            let applied =
                apply_cube_lut_tetrahedral(&src, sw, sh, &parsed, 1.0).expect("apply lut");
            let (mae, psnr) = visible_rgb8_mae_psnr(&applied, &direct.rgba);
            if grid == 17 {
                mae_17 = mae;
                psnr_17 = psnr;
            } else {
                mae_33 = mae;
                psnr_33 = psnr;

                // strength = 0.0 & 0.5 checks on 33^3 LUT.
                let applied_0 =
                    apply_cube_lut_tetrahedral(&src, sw, sh, &parsed, 0.0).expect("apply 0.0");
                assert_eq!(applied_0, src);
                let applied_half =
                    apply_cube_lut_tetrahedral(&src, sw, sh, &parsed, 0.5).expect("apply 0.5");
                for ((ps, pf), ph) in src
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .zip(applied.as_chunks::<4>().0.iter())
                    .zip(applied_half.as_chunks::<4>().0.iter())
                {
                    if ps[3] == 0 {
                        continue;
                    }
                    for c in 0..3 {
                        let expected_mid = 0.5 * (f64::from(ps[c]) + f64::from(pf[c]));
                        assert!(
                            (f64::from(ph[c]) - expected_mid).abs() <= 1.0,
                            "lut half ch={c}: src={} full={} half={}",
                            ps[c],
                            pf[c],
                            ph[c]
                        );
                    }
                }
            }
        }
    }

    println!(
        "BENCH_S4_LUT_PARITY mae_17={:.4} psnr_17={:.2}dB mae_33={:.4} psnr_33={:.2}dB",
        mae_17, psnr_17, mae_33, psnr_33
    );
    assert!(mae_33 < 2.0, "33^3 MAE={mae_33:.4}");
    assert!(psnr_33 > 40.0, "33^3 PSNR={psnr_33:.2}dB");
    assert!(
        mae_33 < mae_17,
        "expected mae_33 ({mae_33:.4}) < mae_17 ({mae_17:.4})"
    );
    assert!(
        psnr_33 > psnr_17,
        "expected psnr_33 ({psnr_33:.2}) > psnr_17 ({psnr_17:.2})"
    );

    // Non-affine 2^3 .cube covering all 6 tetrahedra + boundaries vs trilinear.
    // Order: R fastest, then G, then B.
    let cube_text = "\
# Omitted DOMAIN_MIN / DOMAIN_MAX should default to 0..1
LUT_3D_SIZE 2
0.0 0.0 0.0
1.0 0.0 0.0
0.0 1.0 0.0
0.5 0.5 0.0
0.0 0.0 1.0
0.5 0.0 0.5
0.0 0.5 0.5
1.0 1.0 1.0
";
    let lut2 = parse_cube_lut(cube_text).expect("parse non-affine 2^3");
    assert_eq!(lut2.domain_min, [0.0, 0.0, 0.0]);
    assert_eq!(lut2.domain_max, [1.0, 1.0, 1.0]);

    let at = |ri: usize, gi: usize, bi: usize| lut2.entries[bi * 4 + gi * 2 + ri];
    let tetra_ref = |r: f64, g: f64, b: f64| -> [f64; 3] {
        let c000 = at(0, 0, 0);
        let c100 = at(1, 0, 0);
        let c010 = at(0, 1, 0);
        let c110 = at(1, 1, 0);
        let c001 = at(0, 0, 1);
        let c101 = at(1, 0, 1);
        let c011 = at(0, 1, 1);
        let c111 = at(1, 1, 1);
        let mut out = [0.0; 3];
        for c in 0..3 {
            out[c] = if r >= g && g >= b {
                c000[c]
                    + r * (c100[c] - c000[c])
                    + g * (c110[c] - c100[c])
                    + b * (c111[c] - c110[c])
            } else if r >= b && b > g {
                c000[c]
                    + r * (c100[c] - c000[c])
                    + b * (c101[c] - c100[c])
                    + g * (c111[c] - c101[c])
            } else if b > r && r >= g {
                c000[c]
                    + b * (c001[c] - c000[c])
                    + r * (c101[c] - c001[c])
                    + g * (c111[c] - c101[c])
            } else if g > r && r >= b {
                c000[c]
                    + g * (c010[c] - c000[c])
                    + r * (c110[c] - c010[c])
                    + b * (c111[c] - c110[c])
            } else if g >= b && b > r {
                c000[c]
                    + g * (c010[c] - c000[c])
                    + b * (c011[c] - c010[c])
                    + r * (c111[c] - c011[c])
            } else {
                c000[c]
                    + b * (c001[c] - c000[c])
                    + g * (c011[c] - c001[c])
                    + r * (c111[c] - c011[c])
            };
        }
        out
    };
    let trilinear_ref = |r: f64, g: f64, b: f64| -> [f64; 3] {
        let mut out = [0.0; 3];
        for (c, out_ch) in out.iter_mut().enumerate() {
            let c00 = at(0, 0, 0)[c] * (1.0 - r) + at(1, 0, 0)[c] * r;
            let c10 = at(0, 1, 0)[c] * (1.0 - r) + at(1, 1, 0)[c] * r;
            let c01 = at(0, 0, 1)[c] * (1.0 - r) + at(1, 0, 1)[c] * r;
            let c11 = at(0, 1, 1)[c] * (1.0 - r) + at(1, 1, 1)[c] * r;
            let c0 = c00 * (1.0 - g) + c10 * g;
            let c1 = c01 * (1.0 - g) + c11 * g;
            *out_ch = c0 * (1.0 - b) + c1 * b;
        }
        out
    };

    let interior_pts: [[u8; 3]; 6] = [
        [192, 128, 32], // r > g > b
        [192, 32, 128], // r > b > g
        [128, 32, 192], // b > r > g
        [128, 192, 32], // g > r > b
        [32, 192, 128], // g > b > r
        [32, 128, 192], // b > g > r
    ];
    let boundary_pts: [[u8; 3]; 6] = [
        [128, 128, 0],   // r == g
        [128, 0, 128],   // r == b
        [0, 128, 128],   // g == b
        [128, 128, 128], // neutral diagonal
        [0, 0, 0],
        [255, 255, 255],
    ];
    let mut max_tri_diff = 0i32;
    for rgb in interior_pts.into_iter().chain(boundary_pts) {
        let px = [rgb[0], rgb[1], rgb[2], 255];
        let out = apply_cube_lut_tetrahedral(&px, 1, 1, &lut2, 1.0).expect("tetra 2^3");
        let (r, g, b) = (
            f64::from(rgb[0]) / 255.0,
            f64::from(rgb[1]) / 255.0,
            f64::from(rgb[2]) / 255.0,
        );
        let t_exp = tetra_ref(r, g, b);
        let tri_exp = trilinear_ref(r, g, b);
        let mut tri_diff_here = 0i32;
        for c in 0..3 {
            let exp_u8 = (t_exp[c] * 255.0).round() as i32;
            let tri_u8 = (tri_exp[c] * 255.0).round() as i32;
            assert!(
                (i32::from(out[c]) - exp_u8).abs() <= 1,
                "tetra mismatch for {rgb:?} ch={c}: got={} exp={exp_u8}",
                out[c]
            );
            tri_diff_here = tri_diff_here.max((i32::from(out[c]) - tri_u8).abs());
        }
        if interior_pts.contains(&rgb) {
            assert!(
                tri_diff_here >= 5,
                "expected divergence >= 5 LSB from trilinear for {rgb:?}, got {tri_diff_here}"
            );
            max_tri_diff = max_tri_diff.max(tri_diff_here);
        }
    }
    println!("BENCH_S4_TETRA_VS_TRILINEAR max_div_lsb={max_tri_diff}");

    // Anisotropic non-standard DOMAIN_MIN / DOMAIN_MAX + out-of-domain clamp.
    let aniso_cube = "\
TITLE \"Aniso\"
LUT_3D_SIZE 2
DOMAIN_MIN 0.2 0.1 0.0
DOMAIN_MAX 0.8 0.9 1.0
0.0 0.0 0.0
1.0 0.0 0.0
0.0 1.0 0.0
1.0 1.0 0.0
0.0 0.0 1.0
1.0 0.0 1.0
0.0 1.0 1.0
1.0 1.0 1.0
";
    let aniso = parse_cube_lut(aniso_cube).expect("aniso parse");
    // Off-center in-domain point: r=89 (~0.349 -> 0.248 -> 63), g=77 (~0.302 -> 0.252 -> 64), b=128 -> 128.
    let off_px = [89u8, 77, 128, 255];
    let off_out = apply_cube_lut_tetrahedral(&off_px, 1, 1, &aniso, 1.0).expect("aniso off-center");
    assert!(
        (i32::from(off_out[0]) - 63).abs() <= 1,
        "aniso r got {}",
        off_out[0]
    );
    assert!(
        (i32::from(off_out[1]) - 64).abs() <= 1,
        "aniso g got {}",
        off_out[1]
    );
    assert!(
        (i32::from(off_out[2]) - 128).abs() <= 1,
        "aniso b got {}",
        off_out[2]
    );
    // Non-extreme out-of-domain low (r=26 < 0.2*255, g=13 < 0.1*255) and high (r=230 > 0.8*255, g=242 > 0.9*255).
    let low_ood = apply_cube_lut_tetrahedral(&[26u8, 13, 128, 255], 1, 1, &aniso, 1.0)
        .expect("aniso low ood");
    assert_eq!([low_ood[0], low_ood[1]], [0, 0]);
    assert!((i32::from(low_ood[2]) - 128).abs() <= 1);
    let high_ood = apply_cube_lut_tetrahedral(&[230u8, 242, 128, 255], 1, 1, &aniso, 1.0)
        .expect("aniso high ood");
    assert_eq!([high_ood[0], high_ood[1]], [255, 255]);
    assert!((i32::from(high_ood[2]) - 128).abs() <= 1);

    // Narrow valid domain and tiny negative domain roundtrip without -0.000000 collapse.
    let narrow_valid = CubeLut3D {
        title: "NarrowValid".to_string(),
        grid_size: 2,
        domain_min: [-1e-9, 0.0, 0.0],
        domain_max: [1e-7, 1.0, 1.0],
        entries: lut2.entries.clone(),
    };
    let narrow_text = serialize_cube_lut(&narrow_valid).expect("serialize narrow valid");
    assert!(
        !narrow_text
            .split_ascii_whitespace()
            .any(|tok| tok == "-0.000000" || tok == "-0"),
        "unexpected negative zero token: {narrow_text}"
    );
    let narrow_rt = parse_cube_lut(&narrow_text).expect("parse narrow valid roundtrip");
    assert!((narrow_rt.domain_max[0] - 1e-7).abs() <= 1e-15);
    assert!((narrow_rt.domain_min[0] + 1e-9).abs() <= 1e-17);
}

#[test]
fn scenario_5_straight_alpha_invariance_degenerate_determinism_and_strict_rejections() {
    let cfg = ColorTransferConfig::default();

    // 1. Hidden RGB perturbation invariance across all APIs (including strength=0.0).
    let (w, h) = (12u32, 10u32);
    let make_alpha_pair = |hidden_rgb: [u8; 3]| -> (Vec<u8>, Vec<u8>) {
        let mut s = Vec::with_capacity((w * h * 4) as usize);
        let mut r = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                if (x + y).is_multiple_of(3) {
                    s.extend_from_slice(&[hidden_rgb[0], hidden_rgb[1], hidden_rgb[2], 0]);
                    r.extend_from_slice(&[hidden_rgb[0], hidden_rgb[1], hidden_rgb[2], 0]);
                } else {
                    let a = if (x + y).is_multiple_of(5) { 128 } else { 255 };
                    s.extend_from_slice(&[(40 + x * 10) as u8, (90 + y * 8) as u8, 180, a]);
                    r.extend_from_slice(&[(180 + x * 4) as u8, (120 + y * 6) as u8, 60, a]);
                }
            }
        }
        (s, r)
    };
    let (s_red, r_red) = make_alpha_pair([255, 0, 0]);
    let (s_grn, r_grn) = make_alpha_pair([0, 255, 0]);

    let m_red = fit_color_transfer_model(&s_red, w, h, &r_red, w, h, cfg).expect("m_red");
    let m_grn = fit_color_transfer_model(&s_grn, w, h, &r_grn, w, h, cfg).expect("m_grn");
    assert_model_bits_eq(&m_red, &m_grn, "alpha_hidden_model");

    let t_red = transfer_color_look(&s_red, w, h, &r_red, w, h, cfg).expect("t_red");
    let t_grn = transfer_color_look(&s_grn, w, h, &r_grn, w, h, cfg).expect("t_grn");
    assert_eq!(t_red.rgba, t_grn.rgba);
    assert_eq!(
        t_red.report.delta_e_before.to_bits(),
        t_grn.report.delta_e_before.to_bits()
    );
    assert_eq!(
        t_red.report.delta_e_after.to_bits(),
        t_grn.report.delta_e_after.to_bits()
    );
    assert_vec3_bits_eq(
        t_red.report.out_mean_lab,
        t_grn.report.out_mean_lab,
        "alpha_out_mean",
    );
    for (p_in, p_out) in s_red
        .as_chunks::<4>()
        .0
        .iter()
        .zip(t_red.rgba.as_chunks::<4>().0.iter())
    {
        assert_eq!(p_in[3], p_out[3], "alpha must be preserved");
        if p_in[3] == 0 {
            assert_eq!(*p_out, [0, 0, 0, 0], "alpha==0 must normalize to [0,0,0,0]");
        }
    }

    let z_red = transfer_color_look(
        &s_red,
        w,
        h,
        &r_red,
        w,
        h,
        ColorTransferConfig {
            strength: 0.0,
            ..cfg
        },
    )
    .expect("z_red");
    let z_grn = transfer_color_look(
        &s_grn,
        w,
        h,
        &r_grn,
        w,
        h,
        ColorTransferConfig {
            strength: 0.0,
            ..cfg
        },
    )
    .expect("z_grn");
    assert_eq!(z_red.rgba, z_grn.rgba);
    for (p_in, p_out) in s_red
        .as_chunks::<4>()
        .0
        .iter()
        .zip(z_red.rgba.as_chunks::<4>().0.iter())
    {
        if p_in[3] == 0 {
            assert_eq!(*p_out, [0, 0, 0, 0], "strength=0 alpha==0 must normalize");
        }
    }

    let lut = generate_color_transfer_cube_lut(&m_red, 17, "AlphaTest", false, 1.0).expect("lut");
    let l_red = apply_cube_lut_tetrahedral(&s_red, w, h, &lut, 1.0).expect("l_red");
    let l_grn = apply_cube_lut_tetrahedral(&s_grn, w, h, &lut, 1.0).expect("l_grn");
    assert_eq!(l_red, l_grn);
    let lz_red = apply_cube_lut_tetrahedral(&s_red, w, h, &lut, 0.0).expect("lz_red");
    let lz_grn = apply_cube_lut_tetrahedral(&s_grn, w, h, &lut, 0.0).expect("lz_grn");
    assert_eq!(lz_red, lz_grn);
    for (p_in, p_out) in s_red
        .as_chunks::<4>()
        .0
        .iter()
        .zip(lz_red.as_chunks::<4>().0.iter())
    {
        if p_in[3] == 0 {
            assert_eq!(
                *p_out,
                [0, 0, 0, 0],
                "lut strength=0 alpha==0 must normalize"
            );
        }
    }

    // 2. Solid / degenerate inputs, odd/tiny dimensions, all-transparent LUT apply, determinism.
    let solid_a = [60u8, 120, 190, 255];
    let solid_b = [210u8, 140, 70, 255];
    let res_1x1 = transfer_color_look(&solid_a, 1, 1, &solid_b, 1, 1, cfg).expect("1x1 solid");
    assert_eq!(res_1x1.rgba.len(), 4);
    assert!(
        res_1x1.report.delta_e_after < 1.5,
        "1x1 A->B delta_e_after={}",
        res_1x1.report.delta_e_after
    );
    // Repeat for bit-exact determinism.
    let res_1x1_b = transfer_color_look(&solid_a, 1, 1, &solid_b, 1, 1, cfg).expect("1x1 repeat");
    assert_eq!(res_1x1.rgba, res_1x1_b.rgba);
    assert_eq!(
        res_1x1.report.delta_e_after.to_bits(),
        res_1x1_b.report.delta_e_after.to_bits()
    );

    // Solid src -> varied ref & varied src -> solid ref & tiny/odd dimensions.
    for (dw, dh) in [(1u32, 1u32), (3, 3), (65, 47)] {
        let s = build_lab_image(dw, dh, 0x777, |_rng, x, y| {
            (
                [
                    45.0 + f64::from(x % 5) * 4.0,
                    -10.0,
                    -18.0 + f64::from(y % 5) * 3.0,
                ],
                255,
            )
        });
        let r_solid = [200u8, 130, 80, 255].repeat((dw * dh) as usize);
        let m1 =
            fit_color_transfer_model(&s, dw, dh, &r_solid, dw, dh, cfg).expect("varied->solid");
        let m2 = fit_color_transfer_model(&s, dw, dh, &r_solid, dw, dh, cfg).expect("determinism");
        assert_model_bits_eq(&m1, &m2, "determinism_model");
        let r1 = transfer_color_look(&s, dw, dh, &r_solid, dw, dh, cfg).expect("transfer ok");
        assert_eq!(r1.rgba.len(), (dw * dh * 4) as usize);
        let l1 = generate_color_transfer_cube_lut(&m1, 17, "Det", false, 1.0).expect("lut");
        let l2 = generate_color_transfer_cube_lut(&m2, 17, "Det", false, 1.0).expect("lut2");
        for (ea, eb) in l1.entries.iter().zip(l2.entries.iter()) {
            assert_vec3_bits_eq(*ea, *eb, "lut_determinism");
        }
        let l_text = serialize_cube_lut(&l1).expect("deg serialize");
        let l_parsed = parse_cube_lut(&l_text).expect("deg parse");
        let l_applied = apply_cube_lut_tetrahedral(&s, dw, dh, &l_parsed, 1.0).expect("deg apply");
        assert_eq!(l_applied.len(), (dw * dh * 4) as usize);
        let s_solid = [70u8, 100, 170, 255].repeat((dw * dh) as usize);
        let ms =
            fit_color_transfer_model(&s_solid, dw, dh, &s, dw, dh, cfg).expect("solid->varied");
        assert_eq!(
            ms.transform_matrix,
            [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
        );
    }

    // All-transparent apply_cube_lut_tetrahedral normalizes to all zeros safely.
    let all_trans = [255u8, 128, 64, 0].repeat(4);
    let all_trans_out = apply_cube_lut_tetrahedral(&all_trans, 2, 2, &lut, 1.0).expect("all trans");
    assert_eq!(all_trans_out, vec![0u8; 16]);

    // 3. Strict rejections (including strength = 0.0 non-skip).
    let valid_px = [128u8, 128, 128, 255];
    let zero_cfg = ColorTransferConfig {
        strength: 0.0,
        ..cfg
    };
    let assert_invalid = |res: Result<(), RenderError>, label: &str| {
        assert!(
            matches!(res, Err(RenderError::InvalidRequest(_))),
            "expected InvalidRequest for {label}, got {res:?}"
        );
    };

    // Dimensions / buffer / overflow / pixel budget / all-transparent.
    assert_invalid(
        transfer_color_look(&[], 0, 1, &valid_px, 1, 1, zero_cfg).map(|_| ()),
        "src w=0",
    );
    assert_invalid(
        transfer_color_look(&valid_px, 1, 1, &[], 1, 0, zero_cfg).map(|_| ()),
        "ref h=0",
    );
    assert_invalid(
        transfer_color_look(&[1, 2, 3], 1, 1, &valid_px, 1, 1, zero_cfg).map(|_| ()),
        "src len",
    );
    assert_invalid(
        transfer_color_look(&valid_px, 65536, 65536, &valid_px, 1, 1, zero_cfg).map(|_| ()),
        "src overflow",
    );
    assert_invalid(
        transfer_color_look(&valid_px, u32::MAX, 2, &valid_px, 1, 1, zero_cfg).map(|_| ()),
        "src u32 overflow",
    );
    assert_invalid(
        transfer_color_look(&valid_px, 4097, 4096, &valid_px, 1, 1, zero_cfg).map(|_| ()),
        "src budget",
    );
    assert_invalid(
        transfer_color_look(&[0, 0, 0, 0], 1, 1, &valid_px, 1, 1, zero_cfg).map(|_| ()),
        "all trans src",
    );
    assert_invalid(
        transfer_color_look(&valid_px, 1, 1, &[0, 0, 0, 0], 1, 1, zero_cfg).map(|_| ()),
        "all trans ref",
    );
    assert_invalid(
        apply_cube_lut_tetrahedral(&[], 0, 1, &lut, 0.0).map(|_| ()),
        "lut w=0 strength=0",
    );
    assert_invalid(
        apply_cube_lut_tetrahedral(&valid_px, 65536, 65536, &lut, 0.0).map(|_| ()),
        "lut overflow",
    );
    assert_invalid(
        apply_cube_lut_tetrahedral(&valid_px, 4097, 4096, &lut, 0.0).map(|_| ()),
        "lut budget",
    );
    assert_invalid(
        apply_cube_lut_tetrahedral(&[1, 2], 1, 1, &lut, 0.0).map(|_| ()),
        "lut buf len",
    );
    assert_eq!(MAX_COLOR_TRANSFER_PIXELS, 16_777_216);

    // Config params.
    for bad in [-0.1, 1.1, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert_invalid(
            transfer_color_look(
                &valid_px,
                1,
                1,
                &valid_px,
                1,
                1,
                ColorTransferConfig {
                    strength: bad,
                    ..cfg
                },
            )
            .map(|_| ()),
            "bad strength",
        );
        assert_invalid(
            apply_cube_lut_tetrahedral(&valid_px, 1, 1, &lut, bad).map(|_| ()),
            "bad lut strength",
        );
    }
    for bad in [0.0, 0.5, -1.0, 16.1, f64::NAN, f64::INFINITY] {
        assert_invalid(
            fit_color_transfer_model(
                &valid_px,
                1,
                1,
                &valid_px,
                1,
                1,
                ColorTransferConfig {
                    max_gain: bad,
                    ..cfg
                },
            )
            .map(|_| ()),
            "bad max_gain",
        );
    }
    for bad in [0.0, -1e-4, 101.0, f64::NAN, f64::INFINITY] {
        assert_invalid(
            fit_color_transfer_model(
                &valid_px,
                1,
                1,
                &valid_px,
                1,
                1,
                ColorTransferConfig {
                    covariance_eps: bad,
                    ..cfg
                },
            )
            .map(|_| ()),
            "bad covariance_eps",
        );
    }
    for bad in [0usize, 1, 66, usize::MAX] {
        assert_invalid(
            generate_color_transfer_cube_lut(&m_red, bad, "X", false, 1.0).map(|_| ()),
            "bad grid",
        );
    }

    // Strict .cube parser rejections.
    let bad_cubes: [(&str, &str); 18] = [
        ("0.0 0.0 0.0\n", "missing size"),
        ("LUT_3D_SIZE 2\nLUT_3D_SIZE 2\n", "dup size"),
        ("LUT_3D_SIZE 0\n", "size 0"),
        ("LUT_3D_SIZE 1\n", "size 1"),
        ("LUT_3D_SIZE 66\n", "size 66"),
        ("LUT_1D_SIZE 2\n0.0 0.0 0.0\n1.0 1.0 1.0\n", "1d lut"),
        (
            "LUT_3D_SIZE 2\nDOMAIN_MIN 0 0 0\nDOMAIN_MIN 0 0 0\n",
            "dup dmin",
        ),
        (
            "LUT_3D_SIZE 2\nDOMAIN_MAX 1 1 1\nDOMAIN_MAX 1 1 1\n",
            "dup dmax",
        ),
        ("TITLE \"A\"\nTITLE \"B\"\nLUT_3D_SIZE 2\n", "dup title"),
        ("LUT_3D_SIZE 2\n0 0 0\nTITLE \"Late\"\n", "late header"),
        ("LUT_3D_SIZE 2\nFOO BAR\n", "unknown keyword"),
        ("LUT_3D_SIZE 2\n0 0 0\n1 0 0\n", "too few rows"),
        (
            "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n0 0 0\n",
            "too many rows",
        ),
        (
            "LUT_3D_SIZE 2\n0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n",
            "2 cols",
        ),
        (
            "LUT_3D_SIZE 2\n0 0 0 1\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n",
            "4 cols",
        ),
        (
            "LUT_3D_SIZE 2\nNaN 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n",
            "nan entry",
        ),
        (
            "LUT_3D_SIZE 2\n-0.01 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n",
            "neg entry",
        ),
        (
            "LUT_3D_SIZE 2\n1.01 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n",
            "gt1 entry",
        ),
    ];
    for (text, label) in bad_cubes {
        assert_invalid(parse_cube_lut(text).map(|_| ()), label);
    }
    assert_invalid(
        parse_cube_lut("LUT_3D_SIZE 2\nDOMAIN_MIN 1 0 0\nDOMAIN_MAX 0 1 1\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n").map(|_| ()),
        "inverted domain",
    );
    assert_invalid(
        parse_cube_lut("LUT_3D_SIZE 2\nDOMAIN_MIN -2e38 0 0\nDOMAIN_MAX 2e38 1 1\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n").map(|_| ()),
        "wide domain",
    );
    assert_invalid(
        parse_cube_lut("LUT_3D_SIZE 2\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1e-42 1 1\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n").map(|_| ()),
        "narrow domain",
    );
    assert_invalid(
        parse_cube_lut("LUT_3D_SIZE 2\nDOMAIN_MIN 0.5 0 0\nDOMAIN_MAX 0.5 1 1\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n").map(|_| ()),
        "equal domain",
    );
    assert_invalid(
        parse_cube_lut("LUT_3D_SIZE 2\ninf 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n")
            .map(|_| ()),
        "inf entry",
    );
    assert_invalid(
        parse_cube_lut(
            "LUT_3D_SIZE 2\n-inf 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n",
        )
        .map(|_| ()),
        "neg inf entry",
    );
    assert_invalid(
        parse_cube_lut("LUT_3D_SIZE 2\r0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n")
            .map(|_| ()),
        "bare CR",
    );
    assert_invalid(
        parse_cube_lut("LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\r")
            .map(|_| ()),
        "EOF bare CR",
    );
    assert_invalid(
        parse_cube_lut("TITLE \"Bad\0Title\"\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n")
            .map(|_| ()),
        "NUL char",
    );
    assert_invalid(
        parse_cube_lut("TITLE \"Bad\u{2028}Title\"\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n")
            .map(|_| ()),
        "U+2028 line sep",
    );
    let oversized = " ".repeat(MAX_CUBE_LUT_TEXT_BYTES + 1);
    assert_invalid(parse_cube_lut(&oversized).map(|_| ()), "oversized text");

    // Directly constructed invalid structs.
    let bad_lut = CubeLut3D {
        title: "Bad".to_string(),
        grid_size: 2,
        domain_min: [0.0; 3],
        domain_max: [1.0; 3],
        entries: vec![[0.0; 3]; 7],
    };
    assert_invalid(
        apply_cube_lut_tetrahedral(&valid_px, 1, 1, &bad_lut, 0.0).map(|_| ()),
        "bad lut len",
    );
    assert_invalid(
        serialize_cube_lut(&bad_lut).map(|_| ()),
        "serialize bad lut",
    );

    let bad_lut_grid = CubeLut3D {
        title: "BadGrid".to_string(),
        grid_size: 1,
        domain_min: [0.0; 3],
        domain_max: [1.0; 3],
        entries: vec![[0.0; 3]; 1],
    };
    assert_invalid(
        apply_cube_lut_tetrahedral(&valid_px, 1, 1, &bad_lut_grid, 1.0).map(|_| ()),
        "bad lut grid",
    );

    let bad_lut_entry = CubeLut3D {
        title: "BadEntry".to_string(),
        grid_size: 2,
        domain_min: [0.0; 3],
        domain_max: [1.0; 3],
        entries: vec![[f64::NAN, 0.0, 0.0]; 8],
    };
    assert_invalid(
        apply_cube_lut_tetrahedral(&valid_px, 1, 1, &bad_lut_entry, 1.0).map(|_| ()),
        "bad lut nan",
    );

    let bad_lut_dom = CubeLut3D {
        title: "BadDom".to_string(),
        grid_size: 2,
        domain_min: [0.0, 0.0, 0.0],
        domain_max: [1e-42, 1.0, 1.0],
        entries: vec![[0.0; 3]; 8],
    };
    assert_invalid(
        apply_cube_lut_tetrahedral(&valid_px, 1, 1, &bad_lut_dom, 1.0).map(|_| ()),
        "bad lut narrow dom",
    );

    let mut bad_model = m_red;
    bad_model.max_gain = 0.5;
    assert_invalid(
        generate_color_transfer_cube_lut(&bad_model, 17, "X", false, 1.0).map(|_| ()),
        "bad model gain",
    );
    bad_model.max_gain = 4.0;
    bad_model.transform_matrix[0][0] = f64::NAN;
    assert_invalid(
        generate_color_transfer_cube_lut(&bad_model, 17, "X", false, 1.0).map(|_| ()),
        "bad model nan",
    );
    bad_model = m_red;
    bad_model.covariance_eps = 0.0;
    assert_invalid(
        generate_color_transfer_cube_lut(&bad_model, 17, "X", false, 1.0).map(|_| ()),
        "bad model eps",
    );
    bad_model = m_red;
    bad_model.ref_mean_lab = [1e105, 0.0, 0.0];
    assert_invalid(
        generate_color_transfer_cube_lut(&bad_model, 17, "X", false, 1.0).map(|_| ()),
        "bad model huge lab mean",
    );
    bad_model = m_red;
    bad_model.transform_matrix[0][1] = 0.9;
    bad_model.transform_matrix[1][0] = 0.0;
    assert_invalid(
        generate_color_transfer_cube_lut(&bad_model, 17, "X", false, 1.0).map(|_| ()),
        "bad model asymmetric T",
    );
    bad_model = m_red;
    bad_model.transform_matrix = [[5.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    assert_invalid(
        generate_color_transfer_cube_lut(&bad_model, 17, "X", false, 1.0).map(|_| ()),
        "bad model T exceeds max_gain",
    );
    bad_model = m_red;
    bad_model.mode = ColorTransferMode::ReinhardDiagonal;
    bad_model.transform_matrix = [[1.0, 0.5, 0.0], [0.5, 1.0, 0.0], [0.0, 0.0, 1.0]];
    assert_invalid(
        generate_color_transfer_cube_lut(&bad_model, 17, "X", false, 1.0).map(|_| ()),
        "bad model reinhard non-diagonal",
    );
    bad_model = m_red;
    bad_model.src_cov_lab[0][0] = -1.0;
    assert_invalid(
        generate_color_transfer_cube_lut(&bad_model, 17, "X", false, 1.0).map(|_| ()),
        "bad model negative cov diag",
    );

    // Extreme finite CIELAB values must clamp safely to white rather than NaN -> black.
    assert_eq!(cielab_to_srgb_u8([1e105, 0.0, 0.0]), [255, 255, 255]);
    assert_eq!(cielab_to_srgb_u8([-1e105, 0.0, 0.0]), [0, 0, 0]);

    println!("BENCH_S5_GUARDS alpha_invariance=OK determinism=OK invalid_rejections=ALL_OK");
}
