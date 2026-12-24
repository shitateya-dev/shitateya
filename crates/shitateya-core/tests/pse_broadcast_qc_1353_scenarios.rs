use std::collections::BTreeSet;

use shitateya_core::features::timeline::domain::{
    analyze_sequence, mitigate_sequence, PseAnalysisReport, PseStandardProfile, PseViolationKind,
    StripeOrientation, MAX_PSE_FRAMES, MAX_PSE_TOTAL_PIXELS, MAX_PSE_WIDTH,
};

fn solid_frame(w: u32, h: u32, rgba: [u8; 4]) -> Vec<u8> {
    let count = (w as usize) * (h as usize);
    let mut buf = Vec::with_capacity(count * 4);
    for _ in 0..count {
        buf.extend_from_slice(&rgba);
    }
    buf
}

fn partial_flash_frame(w: u32, h: u32, bg: [u8; 4], fg: [u8; 4], fg_fraction: f64) -> Vec<u8> {
    let total = (w as usize) * (h as usize);
    let fg_pixels = ((total as f64) * fg_fraction).round() as usize;
    let mut buf = Vec::with_capacity(total * 4);
    for i in 0..total {
        let px = if i < fg_pixels { fg } else { bg };
        buf.extend_from_slice(&px);
    }
    buf
}

fn linear_to_srgb_u8(l: f64) -> u8 {
    let c = l.clamp(0.0, 1.0);
    let s = if c <= 0.003_130_8 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    };
    (s * 255.0).round().clamp(0.0, 255.0) as u8
}

fn srgb_u8_to_linear(v: u8) -> f64 {
    let s = f64::from(v) / 255.0;
    if s <= 0.04045 {
        s / 12.92
    } else {
        ((s + 0.055) / 1.055).powf(2.4)
    }
}

fn mean_frame_luma(frame: &[u8]) -> f64 {
    let mut sum = 0.0_f64;
    let mut count = 0usize;
    for chunk in frame.as_chunks::<4>().0 {
        let a = f64::from(chunk[3]) / 255.0;
        let r = srgb_u8_to_linear(chunk[0]) * a;
        let g = srgb_u8_to_linear(chunk[1]) * a;
        let b = srgb_u8_to_linear(chunk[2]) * a;
        sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        count += 1;
    }
    sum / count as f64
}

fn frame_mae(a: &[u8], b: &[u8]) -> f64 {
    let mut diff_sum = 0.0_f64;
    let mut count = 0usize;
    for (pa, pb) in a.as_chunks::<4>().0.iter().zip(b.as_chunks::<4>().0.iter()) {
        diff_sum += f64::from(pa[0].abs_diff(pb[0]));
        diff_sum += f64::from(pa[1].abs_diff(pb[1]));
        diff_sum += f64::from(pa[2].abs_diff(pb[2]));
        count += 3;
    }
    diff_sum / count as f64
}

fn assert_clean_f64(val: f64, label: &str) {
    assert!(
        val.is_finite() && val.to_bits() != (-0.0_f64).to_bits(),
        "{label} must be finite and never -0.0, got {val} (bits={:#x})",
        val.to_bits()
    );
}

fn assert_report_f64_clean(report: &PseAnalysisReport) {
    assert_clean_f64(report.fps, "fps");
    assert_clean_f64(
        report.peak_general_flash_rate_hz,
        "peak_general_flash_rate_hz",
    );
    assert_clean_f64(report.peak_red_flash_rate_hz, "peak_red_flash_rate_hz");
    assert_clean_f64(report.max_stripe_area_fraction, "max_stripe_area_fraction");
    for v in &report.violations {
        assert_clean_f64(v.start_time_sec, "start_time_sec");
        assert_clean_f64(v.end_time_sec, "end_time_sec");
        assert_clean_f64(v.peak_flash_rate_hz, "peak_flash_rate_hz");
        assert_clean_f64(v.affected_area_fraction, "affected_area_fraction");
        assert_clean_f64(v.peak_luminance_delta, "peak_luminance_delta");
        assert_clean_f64(v.peak_red_score_delta, "peak_red_score_delta");
        assert_clean_f64(v.peak_red_uv_delta, "peak_red_uv_delta");
        assert_clean_f64(v.stripe_contrast, "stripe_contrast");
    }
}

fn make_alternating_transitions_sequence(
    w: u32,
    h: u32,
    total_frames: usize,
    transition_frames: &[usize],
    low_px: [u8; 4],
    high_px: [u8; 4],
    area_fraction: f64,
) -> Vec<Vec<u8>> {
    let mut is_high = false;
    let mut frames = Vec::with_capacity(total_frames);
    let mut ptr = 0usize;
    for f in 0..total_frames {
        if ptr < transition_frames.len() && transition_frames[ptr] == f {
            is_high = !is_high;
            ptr += 1;
        }
        let fg = if is_high { high_px } else { low_px };
        frames.push(partial_flash_frame(w, h, [0, 0, 0, 255], fg, area_fraction));
    }
    frames
}

#[test]
fn s1_general_flash_boundaries_profiles_alpha_and_triangle_wave() {
    let (w, h, fps) = (32, 32, 24.0);
    let black = [0, 0, 0, 255];
    let white = [255, 255, 255, 255];

    // 1. Static sequence & gentle monotonic fade -> 0 violations
    let static_frames = vec![solid_frame(w, h, [120, 120, 120, 255]); 24];
    let report =
        analyze_sequence(&static_frames, w, h, fps, PseStandardProfile::ItuBt1702).unwrap();
    assert!(report.passed);
    assert!(report.violations.is_empty());
    assert_report_f64_clean(&report);

    let fade_frames: Vec<Vec<u8>> = (0..24)
        .map(|i| {
            let v = linear_to_srgb_u8(i as f64 / 23.0);
            solid_frame(w, h, [v, v, v, 255])
        })
        .collect();
    let fade_report =
        analyze_sequence(&fade_frames, w, h, fps, PseStandardProfile::ItuBt1702).unwrap();
    assert!(fade_report.passed, "monotonic fade must not trigger flash");

    // 2. Exact boundary: 3.0 Hz (6 transitions) PASS vs 3.5 Hz (7 transitions) FAIL for ITU/Ofcom/NAB
    let trans_6 = [2, 5, 8, 11, 14, 17];
    let seq_3hz = make_alternating_transitions_sequence(w, h, 24, &trans_6, black, white, 1.0);
    for profile in [
        PseStandardProfile::ItuBt1702,
        PseStandardProfile::OfcomUk,
        PseStandardProfile::NabJapan,
    ] {
        let rep = analyze_sequence(&seq_3hz, w, h, fps, profile).unwrap();
        assert!(
            rep.violations.is_empty(),
            "{profile:?} must pass at exactly 3.0 Hz (6 transitions)"
        );
        assert!((rep.peak_general_flash_rate_hz - 3.0).abs() < 1e-9);
    }

    let trans_7 = [2, 5, 8, 11, 14, 17, 20];
    let seq_3_5hz = make_alternating_transitions_sequence(w, h, 24, &trans_7, black, white, 1.0);
    for profile in [
        PseStandardProfile::ItuBt1702,
        PseStandardProfile::OfcomUk,
        PseStandardProfile::NabJapan,
    ] {
        let rep = analyze_sequence(&seq_3_5hz, w, h, fps, profile).unwrap();
        assert_eq!(
            rep.violations.len(),
            1,
            "{profile:?} must fail at 3.5 Hz (7 transitions)"
        );
        let v = &rep.violations[0];
        assert_eq!(v.kind, PseViolationKind::GeneralFlash);
        assert!((v.peak_flash_rate_hz - 3.5).abs() < 1e-9);
        assert!(v.affected_area_fraction >= 0.99);
        assert!(v.peak_luminance_delta >= 0.99);
        assert_report_f64_clean(&rep);
    }

    // AnimeStrict boundary: 2.0 Hz (4 transitions) PASS vs 2.5 Hz (5 transitions) FAIL
    let trans_4 = [2, 6, 10, 14];
    let seq_2hz = make_alternating_transitions_sequence(w, h, 24, &trans_4, black, white, 1.0);
    assert!(
        analyze_sequence(&seq_2hz, w, h, fps, PseStandardProfile::AnimeStrict)
            .unwrap()
            .passed
    );
    let trans_5 = [2, 6, 10, 14, 18];
    let seq_2_5hz = make_alternating_transitions_sequence(w, h, 24, &trans_5, black, white, 1.0);
    let anime_rep =
        analyze_sequence(&seq_2_5hz, w, h, fps, PseStandardProfile::AnimeStrict).unwrap();
    assert_eq!(anime_rep.violations.len(), 1);
    assert!((anime_rep.violations[0].peak_flash_rate_hz - 2.5).abs() < 1e-9);

    // 3. 4-profile area differentiation: 10% / 16% / 22% / 30%
    let trans_8 = [2, 4, 6, 8, 10, 12, 14, 16];
    let seq_10 = make_alternating_transitions_sequence(w, h, 24, &trans_8, black, white, 0.10);
    let seq_16 = make_alternating_transitions_sequence(w, h, 24, &trans_8, black, white, 0.16);
    let seq_22 = make_alternating_transitions_sequence(w, h, 24, &trans_8, black, white, 0.22);
    let seq_30 = make_alternating_transitions_sequence(w, h, 24, &trans_8, black, white, 0.30);

    for profile in [
        PseStandardProfile::ItuBt1702,
        PseStandardProfile::OfcomUk,
        PseStandardProfile::NabJapan,
        PseStandardProfile::AnimeStrict,
    ] {
        assert!(
            analyze_sequence(&seq_10, w, h, fps, profile)
                .unwrap()
                .passed
        );
        assert!(
            !analyze_sequence(&seq_30, w, h, fps, profile)
                .unwrap()
                .passed
        );
    }
    assert!(
        analyze_sequence(&seq_16, w, h, fps, PseStandardProfile::NabJapan)
            .unwrap()
            .passed
    );
    assert!(
        !analyze_sequence(&seq_16, w, h, fps, PseStandardProfile::AnimeStrict)
            .unwrap()
            .passed
    );
    assert!(
        analyze_sequence(&seq_22, w, h, fps, PseStandardProfile::ItuBt1702)
            .unwrap()
            .passed
    );
    assert!(
        analyze_sequence(&seq_22, w, h, fps, PseStandardProfile::OfcomUk)
            .unwrap()
            .passed
    );
    assert!(
        !analyze_sequence(&seq_22, w, h, fps, PseStandardProfile::NabJapan)
            .unwrap()
            .passed
    );

    // 4. High luminance only (Y_min >= 0.80) -> PASS for ITU/Ofcom/NAB
    let y82 = linear_to_srgb_u8(0.82);
    let y98 = linear_to_srgb_u8(0.98);
    let bright_seq = make_alternating_transitions_sequence(
        w,
        h,
        24,
        &trans_8,
        [y82, y82, y82, 255],
        [y98, y98, y98, 255],
        1.0,
    );
    assert!(
        analyze_sequence(&bright_seq, w, h, fps, PseStandardProfile::ItuBt1702)
            .unwrap()
            .passed
    );

    // 5. Straight Alpha protection: alpha == 0 hidden RGB & low semi-transparent alpha
    let trans_hidden: Vec<Vec<u8>> = (0..24)
        .map(|i| {
            let v = if i % 2 == 0 { 0 } else { 255 };
            solid_frame(w, h, [v, v, v, 0])
        })
        .collect();
    assert!(
        analyze_sequence(&trans_hidden, w, h, fps, PseStandardProfile::AnimeStrict)
            .unwrap()
            .passed
    );
    let semi_hidden: Vec<Vec<u8>> = (0..24)
        .map(|i| {
            let v = if i % 2 == 0 { 0 } else { 255 };
            solid_frame(w, h, [v, v, v, 10]) // composited Y = 10/255 ≈ 0.039 < 0.10
        })
        .collect();
    assert!(
        analyze_sequence(&semi_hidden, w, h, fps, PseStandardProfile::ItuBt1702)
            .unwrap()
            .passed
    );

    // 6. Fast triangle wave: step 0.06 (< 0.10 per frame) but peak swing 0.12 (>= 0.10) at 6 Hz
    let tri_levels = [0.0, 0.06, 0.12, 0.06];
    let tri_seq: Vec<Vec<u8>> = (0..24)
        .map(|i| {
            let v = linear_to_srgb_u8(tri_levels[i % 4]);
            solid_frame(w, h, [v, v, v, 255])
        })
        .collect();
    let tri_rep = analyze_sequence(&tri_seq, w, h, fps, PseStandardProfile::ItuBt1702).unwrap();
    assert!(
        tri_rep
            .violations
            .iter()
            .any(|v| v.kind == PseViolationKind::GeneralFlash),
        "fast triangle wave must be caught via reference tracking"
    );

    // 7. Low fps (4.0 fps) cannot exceed 3.0 Hz in a 1-second window
    let low_fps_seq: Vec<Vec<u8>> = (0..20)
        .map(|i| solid_frame(w, h, if i % 2 == 0 { black } else { white }))
        .collect();
    assert!(
        analyze_sequence(&low_fps_seq, w, h, 4.0, PseStandardProfile::ItuBt1702)
            .unwrap()
            .passed
    );

    println!(
        "[S1] 3.5Hz rate={:.1}Hz | tri_wave rate={:.1}Hz | 22% nab_pass=false itu_pass=true",
        analyze_sequence(&seq_3_5hz, w, h, fps, PseStandardProfile::ItuBt1702)
            .unwrap()
            .peak_general_flash_rate_hz,
        tri_rep.peak_general_flash_rate_hz
    );
}

#[test]
fn s2_saturated_red_flash_isoluminant_clamp_dark_noise_and_profile_diff() {
    let (w, h, fps) = (32, 32, 24.0);
    // Isoluminant pair: red (linear 0.80, 0, 0) -> Y = 0.17008; green (0, 0.2378, 0) -> Y = 0.17007
    let red_iso = [linear_to_srgb_u8(0.80), 0, 0, 255];
    let green_iso = [0, linear_to_srgb_u8(0.80 * 0.2126 / 0.7152), 0, 255];
    let iso_seq: Vec<Vec<u8>> = (0..24)
        .map(|i| solid_frame(w, h, if i % 2 == 0 { red_iso } else { green_iso }))
        .collect();
    let iso_rep = analyze_sequence(&iso_seq, w, h, fps, PseStandardProfile::ItuBt1702).unwrap();
    assert_eq!(
        iso_rep.violations.len(),
        1,
        "expected only SaturatedRedFlash for isoluminant red/green: {:?}",
        iso_rep.violations
    );
    let rv = &iso_rep.violations[0];
    assert_eq!(rv.kind, PseViolationKind::SaturatedRedFlash);
    assert!(rv.peak_red_score_delta >= 20.0);
    assert!(rv.peak_red_uv_delta >= 0.20);
    assert_report_f64_clean(&iso_rep);

    // Pure red <-> black triggers both SaturatedRedFlash (uv_delta == 0.0) and GeneralFlash
    let red_pure = [255, 0, 0, 255];
    let black = [0, 0, 0, 255];
    let rb_seq: Vec<Vec<u8>> = (0..24)
        .map(|i| solid_frame(w, h, if i % 2 == 0 { red_pure } else { black }))
        .collect();
    let rb_rep = analyze_sequence(&rb_seq, w, h, fps, PseStandardProfile::ItuBt1702).unwrap();
    let red_v = rb_rep
        .violations
        .iter()
        .find(|v| v.kind == PseViolationKind::SaturatedRedFlash)
        .expect("red <-> black must trigger SaturatedRedFlash");
    assert!(red_v.peak_red_score_delta >= 300.0);
    assert_eq!(red_v.peak_red_uv_delta.to_bits(), 0.0_f64.to_bits());
    assert!(rb_rep
        .violations
        .iter()
        .any(|v| v.kind == PseViolationKind::GeneralFlash));

    // Clamped red score defense: faint red (0.05,0,0) <-> dark green (0,0.03,0) -> delta = 16 < 20
    let faint_red = [linear_to_srgb_u8(0.05), 0, 0, 255];
    let dark_green = [0, linear_to_srgb_u8(0.03), 0, 255];
    let faint_seq: Vec<Vec<u8>> = (0..24)
        .map(|i| solid_frame(w, h, if i % 2 == 0 { faint_red } else { dark_green }))
        .collect();
    assert!(
        analyze_sequence(&faint_seq, w, h, fps, PseStandardProfile::ItuBt1702)
            .unwrap()
            .passed,
        "clamped score delta < 20 and Y < 0.02 must not false-positive"
    );

    // Very dark quantization noise: sRGB(1,0,0) <-> sRGB(0,1,0) -> Y < 0.02 -> PASS
    let dark_noise_seq: Vec<Vec<u8>> = (0..24)
        .map(|i| {
            solid_frame(
                w,
                h,
                if i % 2 == 0 {
                    [1, 0, 0, 255]
                } else {
                    [0, 1, 0, 255]
                },
            )
        })
        .collect();
    assert!(
        analyze_sequence(&dark_noise_seq, w, h, fps, PseStandardProfile::ItuBt1702)
            .unwrap()
            .passed
    );

    // Profile differentiation: red ratio ≈ 0.77 (linear R=0.77, G=0.115, B=0.115 -> sum=1.0)
    // Wait: make green/red pair isoluminant so GeneralFlash does not interfere!
    let ratio_red_y = 0.2126 * 0.77 + 0.7152 * 0.115 + 0.0722 * 0.115; // ≈ 0.2542
    let ratio_red_px = [
        linear_to_srgb_u8(0.77),
        linear_to_srgb_u8(0.115),
        linear_to_srgb_u8(0.115),
        255,
    ];
    let ratio_gray_px = [
        linear_to_srgb_u8(ratio_red_y),
        linear_to_srgb_u8(ratio_red_y),
        linear_to_srgb_u8(ratio_red_y),
        255,
    ];
    let ratio_seq: Vec<Vec<u8>> = (0..24)
        .map(|i| {
            solid_frame(
                w,
                h,
                if i % 2 == 0 {
                    ratio_red_px
                } else {
                    ratio_gray_px
                },
            )
        })
        .collect();
    assert!(
        analyze_sequence(&ratio_seq, w, h, fps, PseStandardProfile::ItuBt1702)
            .unwrap()
            .passed,
        "red ratio 0.77 must pass ItuBt1702 (0.80)"
    );
    assert!(
        !analyze_sequence(&ratio_seq, w, h, fps, PseStandardProfile::NabJapan)
            .unwrap()
            .passed,
        "red ratio 0.77 must fail NabJapan (0.75)"
    );
    assert!(
        !analyze_sequence(&ratio_seq, w, h, fps, PseStandardProfile::AnimeStrict)
            .unwrap()
            .passed,
        "red ratio 0.77 must fail AnimeStrict (0.72)"
    );

    // 3.0 Hz red PASS vs 3.5 Hz red FAIL + transparent hidden red PASS
    let trans_6 = [2, 5, 8, 11, 14, 17];
    let seq_red_3hz =
        make_alternating_transitions_sequence(w, h, 24, &trans_6, green_iso, red_iso, 1.0);
    assert!(
        analyze_sequence(&seq_red_3hz, w, h, fps, PseStandardProfile::ItuBt1702)
            .unwrap()
            .passed
    );
    let trans_7 = [2, 5, 8, 11, 14, 17, 20];
    let seq_red_35hz =
        make_alternating_transitions_sequence(w, h, 24, &trans_7, green_iso, red_iso, 1.0);
    let rep_red_35 =
        analyze_sequence(&seq_red_35hz, w, h, fps, PseStandardProfile::ItuBt1702).unwrap();
    assert!(rep_red_35
        .violations
        .iter()
        .any(|v| v.kind == PseViolationKind::SaturatedRedFlash));
    let hidden_red: Vec<Vec<u8>> = (0..24)
        .map(|i| {
            solid_frame(
                w,
                h,
                if i % 2 == 0 {
                    [255, 0, 0, 0]
                } else {
                    [0, 0, 0, 0]
                },
            )
        })
        .collect();
    assert!(
        analyze_sequence(&hidden_red, w, h, fps, PseStandardProfile::AnimeStrict)
            .unwrap()
            .passed
    );

    println!(
        "[S2] iso red_score_delta={:.1} uv_delta={:.3} | ratio_0.77 itu=pass nab=fail anime=fail",
        rv.peak_red_score_delta, rv.peak_red_uv_delta
    );
}

#[test]
fn s3_spatial_stripes_orientations_sine_span_defense_and_gradients() {
    let (w, h, fps) = (64u32, 64u32, 24.0);

    let make_vertical = |lo: u8, hi: u8, band_w: usize| -> Vec<u8> {
        let mut buf = Vec::with_capacity((w * h * 4) as usize);
        for _y in 0..h as usize {
            for x in 0..w as usize {
                let v = if (x / band_w).is_multiple_of(2) {
                    lo
                } else {
                    hi
                };
                buf.extend_from_slice(&[v, v, v, 255]);
            }
        }
        buf
    };
    let make_horizontal = |lo: u8, hi: u8, band_h: usize| -> Vec<u8> {
        let mut buf = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h as usize {
            let v = if (y / band_h).is_multiple_of(2) {
                lo
            } else {
                hi
            };
            for _x in 0..w as usize {
                buf.extend_from_slice(&[v, v, v, 255]);
            }
        }
        buf
    };
    let make_diagonal = |lo: u8, hi: u8, band_d: usize, both: bool| -> Vec<u8> {
        let mut buf = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h as usize {
            for x in 0..w as usize {
                let a = ((x + y) / band_d).is_multiple_of(2);
                let flag = if both {
                    let b = ((x + h as usize - y) / band_d).is_multiple_of(2);
                    a ^ b
                } else {
                    a
                };
                let v = if flag { hi } else { lo };
                buf.extend_from_slice(&[v, v, v, 255]);
            }
        }
        buf
    };

    // 1. Vertical, Horizontal, Diagonal square stripes + Sine wave stripes
    let v_rep = analyze_sequence(
        &[make_vertical(0, 255, 4)],
        w,
        h,
        fps,
        PseStandardProfile::ItuBt1702,
    )
    .unwrap();
    assert_eq!(v_rep.violations.len(), 1);
    assert_eq!(
        v_rep.violations[0].stripe_orientation,
        Some(StripeOrientation::Vertical)
    );
    assert!(v_rep.violations[0].stripe_pairs >= 5);
    assert!(v_rep.violations[0].stripe_contrast >= 0.10);
    assert!(v_rep.violations[0].affected_area_fraction >= 0.25);

    let h_rep = analyze_sequence(
        &[make_horizontal(0, 255, 4)],
        w,
        h,
        fps,
        PseStandardProfile::ItuBt1702,
    )
    .unwrap();
    assert_eq!(h_rep.violations.len(), 1);
    assert_eq!(
        h_rep.violations[0].stripe_orientation,
        Some(StripeOrientation::Horizontal)
    );

    let d_rep = analyze_sequence(
        &[make_diagonal(0, 255, 4, false)],
        w,
        h,
        fps,
        PseStandardProfile::ItuBt1702,
    )
    .unwrap();
    assert_eq!(d_rep.violations.len(), 1);
    assert_eq!(
        d_rep.violations[0].stripe_orientation,
        Some(StripeOrientation::Diagonal)
    );
    assert!(d_rep.violations[0].affected_area_fraction <= 1.0);

    // Both +45 and -45 diagonal overlap never exceeds 1.0
    let db_rep = analyze_sequence(
        &[make_diagonal(0, 255, 4, true)],
        w,
        h,
        fps,
        PseStandardProfile::ItuBt1702,
    )
    .unwrap();
    assert_eq!(db_rep.violations.len(), 1);
    assert!(db_rep.violations[0].affected_area_fraction <= 1.0);
    assert!(db_rep.max_stripe_area_fraction <= 1.0);

    // Smooth sine-wave stripes (anti-aliased, 6 full cycles across 64px)
    let mut sine_frame = Vec::with_capacity((w * h * 4) as usize);
    for _y in 0..h as usize {
        for x in 0..w as usize {
            let phase = (x as f64 / w as f64) * 6.0 * std::f64::consts::TAU;
            let lum = 0.5 + 0.45 * phase.sin();
            let v = linear_to_srgb_u8(lum);
            sine_frame.extend_from_slice(&[v, v, v, 255]);
        }
    }
    let sine_rep =
        analyze_sequence(&[sine_frame], w, h, fps, PseStandardProfile::ItuBt1702).unwrap();
    assert_eq!(
        sine_rep.violations.len(),
        1,
        "smooth sine-wave stripes must be detected"
    );

    // 3. Consecutive frames changing orientation merge into one violation interval
    let merged_rep = analyze_sequence(
        &[make_vertical(0, 255, 4), make_horizontal(0, 255, 4)],
        w,
        h,
        fps,
        PseStandardProfile::ItuBt1702,
    )
    .unwrap();
    assert_eq!(merged_rep.violations.len(), 1);
    assert_eq!(merged_rep.violations[0].start_frame, 0);
    assert_eq!(merged_rep.violations[0].end_frame, 1);

    // 4. False-positive defenses: solid, smooth gradients, ±1 LSB noise, 3 pairs, 10% small area,
    // high-luminance stripes (>=0.80), left-edge small stripe + far-right isolated edge, alpha==0
    assert!(
        analyze_sequence(
            &[solid_frame(w, h, [128, 128, 128, 255])],
            w,
            h,
            fps,
            PseStandardProfile::AnimeStrict
        )
        .unwrap()
        .passed
    );

    let mut grad_h = Vec::with_capacity((w * h * 4) as usize);
    let mut grad_v = Vec::with_capacity((w * h * 4) as usize);
    let mut grad_d = Vec::with_capacity((w * h * 4) as usize);
    let mut noise_lsb = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h as usize {
        for x in 0..w as usize {
            let vx = (x * 255 / (w as usize - 1)) as u8;
            let vy = (y * 255 / (h as usize - 1)) as u8;
            let vd = (((x + y) * 255) / (w as usize + h as usize - 2)) as u8;
            let vn = if (x + y) % 2 == 0 { 128 } else { 129 };
            grad_h.extend_from_slice(&[vx, vx, vx, 255]);
            grad_v.extend_from_slice(&[vy, vy, vy, 255]);
            grad_d.extend_from_slice(&[vd, vd, vd, 255]);
            noise_lsb.extend_from_slice(&[vn, vn, vn, 255]);
        }
    }
    for f in [grad_h, grad_v, grad_d, noise_lsb] {
        assert!(
            analyze_sequence(&[f], w, h, fps, PseStandardProfile::AnimeStrict)
                .unwrap()
                .passed
        );
    }

    // Only 3 pairs across width
    assert!(
        analyze_sequence(
            &[make_vertical(0, 255, 12)],
            w,
            h,
            fps,
            PseStandardProfile::ItuBt1702
        )
        .unwrap()
        .passed
    );

    // 10% small area vertical stripe
    let mut small_area = vec![128u8; (w * h * 4) as usize];
    for y in 0..h as usize {
        for x in 0..w as usize {
            let idx = (y * w as usize + x) * 4;
            let v = if y < 6 {
                if (x / 2) % 2 == 0 {
                    0
                } else {
                    255
                }
            } else {
                128
            };
            small_area[idx] = v;
            small_area[idx + 1] = v;
            small_area[idx + 2] = v;
            small_area[idx + 3] = 255;
        }
    }
    assert!(
        analyze_sequence(&[small_area], w, h, fps, PseStandardProfile::ItuBt1702)
            .unwrap()
            .passed
    );

    // High-luminance stripe (min Y >= 0.80) -> PASS for ItuBt1702
    let y82 = linear_to_srgb_u8(0.82);
    let y98 = linear_to_srgb_u8(0.98);
    assert!(
        analyze_sequence(
            &[make_vertical(y82, y98, 4)],
            w,
            h,
            fps,
            PseStandardProfile::ItuBt1702
        )
        .unwrap()
        .passed
    );

    // Left-edge small stripe + far-right isolated edge must NOT inflate area
    let mut span_trap = Vec::with_capacity((w * h * 4) as usize);
    for _y in 0..h as usize {
        for x in 0..w as usize {
            let v = if x < 12 {
                if x % 2 == 0 {
                    0
                } else {
                    255
                }
            } else if x >= 60 {
                255
            } else {
                0
            };
            span_trap.extend_from_slice(&[v, v, v, 255]);
        }
    }
    let trap_rep =
        analyze_sequence(&[span_trap], w, h, fps, PseStandardProfile::ItuBt1702).unwrap();
    assert!(
        trap_rep.passed,
        "left small stripe + isolated right edge must not inflate area (got {:.3})",
        trap_rep.max_stripe_area_fraction
    );

    // Hidden stripes at alpha == 0
    let mut hidden_stripe = make_vertical(0, 255, 4);
    for chunk in hidden_stripe.as_chunks_mut::<4>().0 {
        chunk[3] = 0;
    }
    assert!(
        analyze_sequence(&[hidden_stripe], w, h, fps, PseStandardProfile::AnimeStrict)
            .unwrap()
            .passed
    );

    println!(
        "[S3] v_area={:.3} h_area={:.3} d_area={:.3} db_area={:.3} trap_area={:.3}",
        v_rep.violations[0].affected_area_fraction,
        h_rep.violations[0].affected_area_fraction,
        d_rep.violations[0].affected_area_fraction,
        db_rep.violations[0].affected_area_fraction,
        trap_rep.max_stripe_area_fraction
    );
}

#[test]
fn s4_mitigation_convergence_locality_fidelity_alpha_and_idempotence() {
    let (w, h, fps) = (64u32, 64u32, 24.0);

    // 1. Safe sequence -> bit-exact no-op
    let safe = vec![solid_frame(w, h, [100, 120, 140, 255]); 24];
    let safe_res = mitigate_sequence(&safe, w, h, fps, PseStandardProfile::ItuBt1702).unwrap();
    assert!(safe_res.converged);
    assert_eq!(safe_res.passes_executed, 0);
    assert_eq!(safe_res.changed_pixel_count, 0);
    assert!(safe_res.modified_frame_indices.is_empty());
    assert_eq!(safe_res.frames, safe);

    // Helper verifying locality, alpha preservation, zero residual, and idempotence
    let verify_mitigation = |name: &str,
                             input: &[Vec<u8>],
                             profile: PseStandardProfile,
                             lum_tol: f64| {
        let res = mitigate_sequence(input, w, h, fps, profile).unwrap();
        assert!(
            !res.report_before.violations.is_empty(),
            "{name}: expected initial violation"
        );
        assert!(
            res.converged,
            "{name}: failed to converge: {:?}",
            res.report_after.violations
        );
        assert!(
            res.report_after.violations.is_empty(),
            "{name}: residual violations"
        );
        assert!(
            !res.modified_frame_indices.is_empty(),
            "{name}: must modify violating frames"
        );
        assert!(res.changed_pixel_count > 0);
        assert_report_f64_clean(&res.report_before);
        assert_report_f64_clean(&res.report_after);

        let allowed: BTreeSet<usize> = res
            .report_before
            .violations
            .iter()
            .flat_map(|v| v.start_frame..=v.end_frame)
            .collect();
        for &idx in &res.modified_frame_indices {
            assert!(
                allowed.contains(&idx),
                "{name}: modified frame {idx} outside violation spans"
            );
        }
        for (i, orig_frame) in input.iter().enumerate() {
            if !allowed.contains(&i) {
                assert_eq!(
                    &res.frames[i], orig_frame,
                    "{name}: unaffected frame {i} changed"
                );
                assert_eq!(frame_mae(&res.frames[i], orig_frame), 0.0);
            }
            // All alpha bytes preserved identically; alpha==0 untouched across all 4 bytes
            for (op, mp) in orig_frame
                .as_chunks::<4>()
                .0
                .iter()
                .zip(res.frames[i].as_chunks::<4>().0.iter())
            {
                assert_eq!(op[3], mp[3], "{name}: alpha byte changed at frame {i}");
                if op[3] == 0 {
                    assert_eq!(op, mp, "{name}: transparent pixel modified at frame {i}");
                }
            }
        }

        // Mean luminance preservation across modified span (anti-gray-crush)
        let before_mean: f64 = res
            .modified_frame_indices
            .iter()
            .map(|&i| mean_frame_luma(&input[i]))
            .sum::<f64>()
            / res.modified_frame_indices.len() as f64;
        let after_mean: f64 = res
            .modified_frame_indices
            .iter()
            .map(|&i| mean_frame_luma(&res.frames[i]))
            .sum::<f64>()
            / res.modified_frame_indices.len() as f64;
        assert!(
            (before_mean - after_mean).abs() <= lum_tol,
            "{name}: mean luminance drifted too far: {before_mean:.4} -> {after_mean:.4} (tol {lum_tol})"
        );

        // Idempotence: second run is a bit-exact no-op
        let res2 = mitigate_sequence(&res.frames, w, h, fps, profile).unwrap();
        assert!(res2.converged);
        assert_eq!(res2.passes_executed, 0);
        assert_eq!(res2.changed_pixel_count, 0);
        assert!(res2.modified_frame_indices.is_empty());
        assert_eq!(res2.frames, res.frames);

        println!(
            "[S4:{name}] passes={} modified_frames={} changed_px={} luma={:.3}->{:.3}",
            res.passes_executed,
            res.modified_frame_indices.len(),
            res.changed_pixel_count,
            before_mean,
            after_mean
        );
    };

    // 2a. General flash with safe head & tail (with mixed alpha bytes 0 / 128 / 255)
    let mut gen_seq = vec![solid_frame(w, h, [80, 80, 80, 255]); 36];
    for (i, frame) in gen_seq.iter_mut().enumerate().take(24).skip(10) {
        let v = if i % 2 == 0 { 0 } else { 255 };
        *frame = solid_frame(w, h, [v, v, v, 255]);
        frame[3] = 0; // transparent pixel
        frame[0] = 255;
        frame[7] = 128; // semi-transparent pixel
    }
    verify_mitigation("general_mid", &gen_seq, PseStandardProfile::ItuBt1702, 0.08);

    // 2b. General flash touching frame 0 boundary
    let mut gen_head = Vec::with_capacity(24);
    for i in 0..24 {
        let v = if i < 12 {
            if i % 2 == 0 {
                0
            } else {
                255
            }
        } else {
            128
        };
        gen_head.push(solid_frame(w, h, [v, v, v, 255]));
    }
    verify_mitigation(
        "general_head",
        &gen_head,
        PseStandardProfile::ItuBt1702,
        0.08,
    );

    // 2c. Isoluminant Saturated Red flash
    let red_iso = [linear_to_srgb_u8(0.80), 0, 0, 255];
    let green_iso = [0, linear_to_srgb_u8(0.80 * 0.2126 / 0.7152), 0, 255];
    let mut red_seq = vec![solid_frame(w, h, [60, 80, 60, 255]); 30];
    for (i, frame) in red_seq.iter_mut().enumerate().take(22).skip(8) {
        *frame = solid_frame(w, h, if i % 2 == 0 { red_iso } else { green_iso });
    }
    verify_mitigation("red_iso", &red_seq, PseStandardProfile::ItuBt1702, 0.05);

    // 2d. Spatial stripes
    let mut stripe_seq = vec![solid_frame(w, h, [128, 128, 128, 255]); 10];
    let mut stripe_frame = Vec::with_capacity((w * h * 4) as usize);
    for _y in 0..h as usize {
        for x in 0..w as usize {
            let v = if (x / 4) % 2 == 0 { 0 } else { 255 };
            stripe_frame.extend_from_slice(&[v, v, v, 255]);
        }
    }
    stripe_seq[4] = stripe_frame;
    verify_mitigation(
        "spatial_stripe",
        &stripe_seq,
        PseStandardProfile::ItuBt1702,
        0.08,
    );

    // 2e. Combined violation (red + general + stripe)
    let mut combo = vec![solid_frame(w, h, [80, 80, 80, 255]); 28];
    for (i, frame) in combo.iter_mut().enumerate().take(20).skip(6) {
        if i % 2 == 0 {
            let mut f = Vec::with_capacity((w * h * 4) as usize);
            for _y in 0..h as usize {
                for x in 0..w as usize {
                    let r = if (x / 4) % 2 == 0 { 255 } else { 40 };
                    f.extend_from_slice(&[r, 0, 0, 255]);
                }
            }
            *frame = f;
        } else {
            *frame = solid_frame(w, h, [0, 0, 0, 255]);
        }
    }
    verify_mitigation("combined", &combo, PseStandardProfile::AnimeStrict, 0.08);
}

#[test]
fn s5_validation_oom_single_frame_and_bit_determinism() {
    let valid_1 = vec![solid_frame(16, 16, [64, 64, 64, 255])];

    // Zero / oversized dimensions
    assert!(analyze_sequence(&valid_1, 0, 16, 24.0, PseStandardProfile::ItuBt1702).is_err());
    assert!(analyze_sequence(&valid_1, 16, 0, 24.0, PseStandardProfile::ItuBt1702).is_err());
    assert!(analyze_sequence(
        &valid_1,
        MAX_PSE_WIDTH + 1,
        16,
        24.0,
        PseStandardProfile::ItuBt1702
    )
    .is_err());

    // Empty / oversized frame count (3601)
    assert!(analyze_sequence(&[], 16, 16, 24.0, PseStandardProfile::ItuBt1702).is_err());
    let too_many: Vec<Vec<u8>> = (0..=MAX_PSE_FRAMES).map(|_| Vec::new()).collect();
    assert!(analyze_sequence(&too_many, 1, 1, 24.0, PseStandardProfile::ItuBt1702).is_err());

    // Invalid fps
    for bad_fps in [
        0.0,
        -24.0,
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        500.0,
    ] {
        assert!(
            analyze_sequence(&valid_1, 16, 16, bad_fps, PseStandardProfile::ItuBt1702).is_err(),
            "bad fps {bad_fps} must be rejected"
        );
    }

    // Total pixel budget / checked_mul rejected BEFORE byte-length check (empty frame vecs!)
    let oom_frames: Vec<Vec<u8>> = (0..2).map(|_| Vec::new()).collect();
    let err = analyze_sequence(&oom_frames, 8192, 8192, 24.0, PseStandardProfile::ItuBt1702)
        .expect_err("8192*8192*2 exceeds MAX_PSE_TOTAL_PIXELS");
    let msg = format!("{err}");
    assert!(
        msg.contains("total pixel") && !msg.contains("byte length"),
        "must reject pixel budget before byte-length check, got: {msg}"
    );
    let _ = MAX_PSE_TOTAL_PIXELS;

    // Frame byte length mismatch
    assert!(analyze_sequence(
        &[vec![0u8; 10]],
        16,
        16,
        24.0,
        PseStandardProfile::ItuBt1702
    )
    .is_err());

    // Single frame executes cleanly with no underflow
    let single_rep =
        analyze_sequence(&valid_1, 16, 16, 24.0, PseStandardProfile::ItuBt1702).unwrap();
    assert!(single_rep.passed);
    assert_eq!(single_rep.frame_count, 1);
    assert_report_f64_clean(&single_rep);

    // Full bit-for-bit determinism across repeated runs
    let seq: Vec<Vec<u8>> = (0..24)
        .map(|i| {
            solid_frame(
                32,
                32,
                if i % 2 == 0 {
                    [255, 0, 0, 255]
                } else {
                    [0, 0, 0, 255]
                },
            )
        })
        .collect();
    let r1 = mitigate_sequence(&seq, 32, 32, 24.0, PseStandardProfile::ItuBt1702).unwrap();
    let r2 = mitigate_sequence(&seq, 32, 32, 24.0, PseStandardProfile::ItuBt1702).unwrap();
    assert_eq!(r1, r2);
    assert_eq!(
        serde_json::to_string(&r1.report_before).unwrap(),
        serde_json::to_string(&r2.report_before).unwrap()
    );
    assert_eq!(
        serde_json::to_string(&r1.report_after).unwrap(),
        serde_json::to_string(&r2.report_after).unwrap()
    );
    assert_report_f64_clean(&r1.report_before);
    assert_report_f64_clean(&r1.report_after);
    println!("[S5] validation/OOM/single-frame/determinism PASSED");
}
