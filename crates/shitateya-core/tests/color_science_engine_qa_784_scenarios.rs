//! 利用者シナリオ検証（Issue #784）:
//! 色調補正・ノードグラフ・パワーウィンドウ・HSL クオリファイア・カラーカーブ・
//! `.cube` 1D/3D LUT・フィルムルック・並列合成における安全性・実画素品質・決定論性を検証する。

use std::collections::BTreeMap;

use shitateya_core::features::timeline::domain::{
    apply_base_color_adjustment_rgba, apply_clip_color_pipeline_rgba, apply_color_curves_rgba,
    apply_cube_lut_rgba, apply_film_look_rgba, apply_hsl_qualifier_rgba, apply_power_window_rgba,
    evaluate_effective_grade_with_node_graph, film_grain_frame_seed, parse_cube_lut,
    ClipAdvancedColorSpec, ClipColorAdjustment, ClipLutSpec, ColorCurvePoint, ColorCurvesSpec,
    ColorNodeGraphSpec, ColorNodeKind, ColorNodeTopology, ColorPipelineNode, CubeLutKind,
    CustomLutEntry, FilmGrainSize, FilmLookSpec, HslQualifierGrade, HslQualifierSpec,
    PowerWindowGrade, PowerWindowShape, PowerWindowSpec, SerialCustomGradeDelta,
};

fn build_parallel_test_spec(pw_exp: f64, hsl_hue_shift: f64) -> ClipAdvancedColorSpec {
    let graph = ColorNodeGraphSpec {
        topology: ColorNodeTopology::Parallel,
        ..ColorNodeGraphSpec::default()
    };
    ClipAdvancedColorSpec {
        node_graph: Some(graph),
        power_window: Some(PowerWindowSpec {
            enabled: true,
            shape: PowerWindowShape::Rectangle,
            center_x: 0.5,
            center_y: 0.5,
            radius_x: 0.25,
            radius_y: 0.25,
            feather: 0.01,
            grade: PowerWindowGrade {
                exposure: pw_exp,
                ..PowerWindowGrade::default()
            },
            ..PowerWindowSpec::default()
        }),
        hsl_qualifier: Some(HslQualifierSpec {
            enabled: true,
            hue_center_deg: 120.0,
            hue_width_deg: 40.0,
            hue_softness_deg: 5.0,
            sat_min: 0.2,
            sat_max: 1.0,
            lum_min: 0.1,
            lum_max: 0.9,
            grade: HslQualifierGrade {
                hue_shift_deg: hsl_hue_shift,
                ..HslQualifierGrade::default()
            },
            ..HslQualifierSpec::default()
        }),
        ..ClipAdvancedColorSpec::default()
    }
}

#[test]
fn scenario_1_1_parallel_odd_buffer_preserves_tail_and_alpha() {
    let spec = build_parallel_test_spec(1.0, 90.0);
    let custom = BTreeMap::new();
    let neutral = ClipColorAdjustment::default();

    for (w, h, tail) in [
        (4_u32, 2_u32, vec![0xAB_u8]),
        (4, 2, vec![0xAB, 0xCD]),
        (4, 2, vec![0xAB, 0xCD, 0xEF]),
        (1, 1, vec![0x11]),
        (1, 1, vec![0x11, 0x22]),
        (1, 1, vec![0x11, 0x22, 0x33]),
    ] {
        let px_count = (w * h) as usize;
        let mut rgba = Vec::with_capacity(px_count * 4 + tail.len());
        for i in 0..px_count {
            if i == px_count - 1 && px_count > 1 {
                // Transparent pixel must remain untouched
                rgba.extend_from_slice(&[50, 200, 60, 0]);
            } else {
                rgba.extend_from_slice(&[40, 180, 60, 213]);
            }
        }
        let original = rgba.clone();
        rgba.extend_from_slice(&tail);

        apply_clip_color_pipeline_rgba(&mut rgba, w, h, &neutral, Some(&spec), &custom, 0, false);

        assert_eq!(
            &rgba[px_count * 4..],
            tail.as_slice(),
            "tail bytes must be preserved for {w}x{h} tail={tail:?}"
        );
        for i in 0..px_count {
            let o = i * 4;
            assert_eq!(rgba[o + 3], original[o + 3], "alpha preserved");
            if original[o + 3] == 0 {
                assert_eq!(
                    &rgba[o..o + 4],
                    &original[o..o + 4],
                    "transparent untouched"
                );
            }
        }
    }
}

#[test]
fn scenario_1_2_parallel_extra_pixels_and_zero_or_overflow_dims() {
    let spec = build_parallel_test_spec(1.0, 90.0);
    let custom = BTreeMap::new();
    let neutral = ClipColorAdjustment::default();

    // Extra 5th pixel beyond 2x2 must remain untouched
    let mut extra = [40_u8, 180, 60, 255].repeat(5);
    extra[16..20].copy_from_slice(&[12, 34, 56, 200]);
    apply_clip_color_pipeline_rgba(&mut extra, 2, 2, &neutral, Some(&spec), &custom, 0, false);
    assert_eq!(&extra[16..20], &[12, 34, 56, 200]);

    // Zero / overflow dimensions must not panic or modify buffer
    let sentinel = vec![40_u8, 180, 60, 255, 90, 90, 90, 255];
    for (w, h) in [(0_u32, 4_u32), (4, 0), (u32::MAX, u32::MAX)] {
        let mut buf = sentinel.clone();
        apply_clip_color_pipeline_rgba(&mut buf, w, h, &neutral, Some(&spec), &custom, 0, false);
        assert_eq!(buf, sentinel, "buffer must be untouched for {w}x{h}");
    }
}

#[test]
fn scenario_1_3_parallel_overlap_matches_additive_delta_and_differs_from_serial() {
    let w = 8_u32;
    let h = 8_u32;
    let mut base = vec![0_u8; (w * h * 4) as usize];
    for y in 0..h {
        for x in 0..w {
            let o = ((y * w + x) * 4) as usize;
            let is_green = x >= 4;
            let rgb = if is_green {
                [40, 170, 50]
            } else {
                [100, 100, 100]
            };
            base[o] = rgb[0];
            base[o + 1] = rgb[1];
            base[o + 2] = rgb[2];
            base[o + 3] = 255;
        }
    }

    let custom = BTreeMap::new();
    let neutral = ClipColorAdjustment::default();
    let parallel_spec = build_parallel_test_spec(0.7, 90.0);

    let mut serial_spec = parallel_spec.clone();
    serial_spec.node_graph = Some(ColorNodeGraphSpec {
        topology: ColorNodeTopology::Serial,
        ..ColorNodeGraphSpec::default()
    });

    let mut pw_only = base.clone();
    apply_power_window_rgba(
        &mut pw_only,
        w,
        h,
        parallel_spec.power_window.as_ref().expect("pw"),
        false,
    );
    let mut hsl_only = base.clone();
    apply_hsl_qualifier_rgba(
        &mut hsl_only,
        w,
        h,
        parallel_spec.hsl_qualifier.as_ref().expect("hsl"),
        false,
    );
    let mut parallel_out = base.clone();
    apply_clip_color_pipeline_rgba(
        &mut parallel_out,
        w,
        h,
        &neutral,
        Some(&parallel_spec),
        &custom,
        0,
        false,
    );
    let mut serial_out = base.clone();
    apply_clip_color_pipeline_rgba(
        &mut serial_out,
        w,
        h,
        &neutral,
        Some(&serial_spec),
        &custom,
        0,
        false,
    );

    // Every pixel matches clamp(base + (a - base) + (b - base), 0, 255)
    for (i, ((base_px, a_px), (b_px, par_px))) in base
        .as_chunks::<4>()
        .0
        .iter()
        .zip(pw_only.as_chunks::<4>().0.iter())
        .zip(
            hsl_only
                .as_chunks::<4>()
                .0
                .iter()
                .zip(parallel_out.as_chunks::<4>().0.iter()),
        )
        .enumerate()
    {
        for ch in 0..3 {
            let expected = (i32::from(base_px[ch])
                + (i32::from(a_px[ch]) - i32::from(base_px[ch]))
                + (i32::from(b_px[ch]) - i32::from(base_px[ch])))
            .clamp(0, 255) as u8;
            assert_eq!(par_px[ch], expected, "pixel {i} ch {ch} mismatch");
        }
        assert_eq!(par_px[3], 255);
    }

    // Overlap pixel (4, 4): inside PW and green
    let overlap_o = ((4 * w + 4) * 4) as usize;
    let ov_par = &parallel_out[overlap_o..overlap_o + 4];
    assert_ne!(ov_par, &pw_only[overlap_o..overlap_o + 4]);
    assert_ne!(ov_par, &hsl_only[overlap_o..overlap_o + 4]);
    assert_ne!(ov_par, &serial_out[overlap_o..overlap_o + 4]);

    // Outside both (0, 0): unchanged
    assert_eq!(&parallel_out[0..4], &base[0..4]);
}

#[test]
fn scenario_2_1_base_color_adjustment_sanitizes_non_finite_and_extreme_values() {
    let original = vec![
        120_u8, 80, 200, 255, // opaque chromatic
        64, 64, 64, 180, // semi-transparent gray
        30, 150, 90, 0, // transparent
    ];

    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let cases = [
            ClipColorAdjustment {
                exposure: bad,
                ..ClipColorAdjustment::default()
            },
            ClipColorAdjustment {
                contrast: bad,
                ..ClipColorAdjustment::default()
            },
            ClipColorAdjustment {
                highlights: bad,
                ..ClipColorAdjustment::default()
            },
            ClipColorAdjustment {
                shadows: bad,
                ..ClipColorAdjustment::default()
            },
            ClipColorAdjustment {
                saturation: bad,
                ..ClipColorAdjustment::default()
            },
            ClipColorAdjustment {
                temperature: bad,
                ..ClipColorAdjustment::default()
            },
            ClipColorAdjustment {
                tint: bad,
                ..ClipColorAdjustment::default()
            },
        ];
        for adj in &cases {
            let mut buf = original.clone();
            apply_base_color_adjustment_rgba(&mut buf, adj);
            assert_eq!(buf, original, "non-finite field must act neutral: {adj:?}");
        }
    }

    // Coexistence: single NaN field must NOT skip other valid fields
    let mut mixed = original.clone();
    let mut expected_mixed = original.clone();
    apply_base_color_adjustment_rgba(
        &mut mixed,
        &ClipColorAdjustment {
            exposure: f64::NAN,
            contrast: 0.5,
            ..ClipColorAdjustment::default()
        },
    );
    apply_base_color_adjustment_rgba(
        &mut expected_mixed,
        &ClipColorAdjustment {
            exposure: 0.0,
            contrast: 0.5,
            ..ClipColorAdjustment::default()
        },
    );
    assert_eq!(mixed, expected_mixed);
    assert_ne!(mixed, original);

    // Extreme finite values match exact clamped boundaries
    let check_extreme = |adj_ext: ClipColorAdjustment, adj_bound: ClipColorAdjustment| {
        let mut a = original.clone();
        let mut b = original.clone();
        apply_base_color_adjustment_rgba(&mut a, &adj_ext);
        apply_base_color_adjustment_rgba(&mut b, &adj_bound);
        assert_eq!(a, b);
        assert_eq!(&a[8..12], &original[8..12], "transparent untouched");
    };
    check_extreme(
        ClipColorAdjustment {
            exposure: 1e6,
            ..ClipColorAdjustment::default()
        },
        ClipColorAdjustment {
            exposure: 5.0,
            ..ClipColorAdjustment::default()
        },
    );
    check_extreme(
        ClipColorAdjustment {
            exposure: -1e6,
            ..ClipColorAdjustment::default()
        },
        ClipColorAdjustment {
            exposure: -5.0,
            ..ClipColorAdjustment::default()
        },
    );
    check_extreme(
        ClipColorAdjustment {
            contrast: 1e6,
            saturation: 1e6,
            temperature: 1e6,
            tint: -1e6,
            highlights: 1e6,
            shadows: -1e6,
            ..ClipColorAdjustment::default()
        },
        ClipColorAdjustment {
            contrast: 1.0,
            saturation: 1.0,
            temperature: 1.0,
            tint: -1.0,
            highlights: 1.0,
            shadows: -1.0,
            ..ClipColorAdjustment::default()
        },
    );
}

#[test]
fn scenario_2_2_power_window_non_finite_rotation_and_extreme_geometry() {
    let w = 16_u32;
    let h = 16_u32;
    let base = [110_u8, 110, 110, 255].repeat((w * h) as usize);

    // Anisotropic shapes: NaN/±Inf rotation_deg must match 0.0 deg exactly
    for (shape, rx, ry) in [
        (PowerWindowShape::Rectangle, 0.35, 0.15),
        (PowerWindowShape::Linear, 0.3, 0.15),
        (PowerWindowShape::Oval, 0.38, 0.14),
    ] {
        let mut expected = base.clone();
        let ref_spec = PowerWindowSpec {
            enabled: true,
            shape,
            center_x: 0.5,
            center_y: 0.5,
            radius_x: rx,
            radius_y: ry,
            rotation_deg: 0.0,
            feather: 0.05,
            grade: PowerWindowGrade {
                exposure: 1.0,
                ..PowerWindowGrade::default()
            },
            ..PowerWindowSpec::default()
        };
        apply_power_window_rgba(&mut expected, w, h, &ref_spec, false);

        for bad_rot in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let mut got = base.clone();
            let mut spec = ref_spec.clone();
            spec.rotation_deg = bad_rot;
            apply_power_window_rgba(&mut got, w, h, &spec, false);
            assert_eq!(
                got, expected,
                "non-finite rotation_deg={bad_rot} must match 0.0 for {shape:?}"
            );
        }
    }

    // Zero / negative / non-finite radius, feather, center, grade must stay safe
    let bad_spec = PowerWindowSpec {
        enabled: true,
        center_x: f64::NAN,
        center_y: f64::INFINITY,
        radius_x: 0.0,
        radius_y: -1.0,
        feather: f64::NEG_INFINITY,
        rotation_deg: f64::NAN,
        grade: PowerWindowGrade {
            exposure: f64::INFINITY,
            contrast: f64::NAN,
            saturation: f64::NEG_INFINITY,
            temperature: f64::NAN,
        },
        ..PowerWindowSpec::default()
    };
    let mut safe_buf = base.clone();
    apply_power_window_rgba(&mut safe_buf, w, h, &bad_spec, false);
    assert_eq!(safe_buf, base, "all-non-finite grade leaves pixels intact");

    // Active finite grade WITH non-finite/zero/negative geometry must bypass early-return,
    // sanitize parameters cleanly, preserve alpha, and apply local grading (never wipe to black).
    let mut active_bad_geom = bad_spec;
    active_bad_geom.grade = PowerWindowGrade {
        exposure: 1.0,
        ..PowerWindowGrade::default()
    };
    let mut geom_buf = base.clone();
    apply_power_window_rgba(&mut geom_buf, w, h, &active_bad_geom, false);
    assert_ne!(geom_buf, base, "active grade must still execute");
    for px in geom_buf.as_chunks::<4>().0 {
        assert_eq!(px[3], 255);
        assert!(px[0] >= 110, "positive exposure must not darken or crush");
    }
    let center_o = (((h / 2) * w + (w / 2)) * 4) as usize;
    assert!(
        geom_buf[center_o] > 150,
        "center pixel must be brightened with clamped radius/feather"
    );

    // Zero and huge dimensions with short buffer finish immediately without panic/hang
    let short = [100_u8, 120, 140, 255].repeat(4);
    let active_pw = PowerWindowSpec {
        enabled: true,
        grade: PowerWindowGrade {
            exposure: 1.0,
            ..PowerWindowGrade::default()
        },
        ..PowerWindowSpec::default()
    };
    for (bw, bh) in [
        (0_u32, 16_u32),
        (16, 0),
        (1_000_000, 1_000_000),
        (u32::MAX, u32::MAX),
    ] {
        let mut buf = short.clone();
        apply_power_window_rgba(&mut buf, bw, bh, &active_pw, false);
        for px in buf.as_chunks::<4>().0 {
            assert_eq!(px[3], 255);
        }
    }
}

#[test]
fn scenario_2_3_hsl_qualifier_inverted_ranges_non_finite_and_huge_dims() {
    // Low sat (s≈0.05), mid sat (s≈0.50), full sat (s=1.0) all near green hue (120 deg)
    let base = vec![
        120_u8, 133, 120, 255, // low sat green-gray
        64, 192, 64, 255, // mid sat green (s = 0.50)
        0, 255, 0, 255, // full sat green (s = 1.00)
    ];

    let forward_spec = HslQualifierSpec {
        enabled: true,
        hue_center_deg: 120.0,
        hue_width_deg: 60.0,
        hue_softness_deg: 5.0,
        sat_min: 0.2,
        sat_max: 0.9,
        sat_softness: 0.02,
        lum_min: 0.2,
        lum_max: 0.8,
        lum_softness: 0.02,
        grade: HslQualifierGrade {
            hue_shift_deg: 120.0,
            ..HslQualifierGrade::default()
        },
        ..HslQualifierSpec::default()
    };
    let mut inverted_spec = forward_spec.clone();
    inverted_spec.sat_min = 0.9;
    inverted_spec.sat_max = 0.2;
    inverted_spec.lum_min = 0.8;
    inverted_spec.lum_max = 0.2;

    let mut fwd = base.clone();
    let mut inv = base.clone();
    apply_hsl_qualifier_rgba(&mut fwd, 3, 1, &forward_spec, false);
    apply_hsl_qualifier_rgba(&mut inv, 3, 1, &inverted_spec, false);
    assert_eq!(
        inv, fwd,
        "inverted sat/lum ranges must match forward ranges"
    );
    assert_eq!(&inv[0..4], &base[0..4], "low sat pixel outside range");
    assert_ne!(&inv[4..8], &base[4..8], "mid sat pixel inside range");
    assert_eq!(&inv[8..12], &base[8..12], "full sat pixel outside range");

    // Non-finite parameters and huge/zero dimensions
    let bad_spec = HslQualifierSpec {
        enabled: true,
        hue_center_deg: f64::NAN,
        hue_width_deg: f64::INFINITY,
        hue_softness_deg: f64::NEG_INFINITY,
        sat_min: f64::NAN,
        sat_max: f64::INFINITY,
        sat_softness: f64::NAN,
        lum_min: f64::NEG_INFINITY,
        lum_max: f64::NAN,
        lum_softness: f64::INFINITY,
        grade: HslQualifierGrade {
            hue_shift_deg: f64::NAN,
            saturation: f64::INFINITY,
            exposure: f64::NEG_INFINITY,
            temperature: f64::NAN,
        },
        ..HslQualifierSpec::default()
    };
    for (bw, bh) in [(0_u32, 3_u32), (3, 0), (u32::MAX, u32::MAX)] {
        let mut buf = base.clone();
        apply_hsl_qualifier_rgba(&mut buf, bw, bh, &bad_spec, false);
        assert_eq!(buf, base);
    }
    let mut buf = base.clone();
    apply_hsl_qualifier_rgba(&mut buf, 3, 1, &bad_spec, false);
    assert_eq!(buf, base);

    // Active finite grade WITH non-finite selector params and overflowing dims must bypass
    // early-return, exercise checked_mul + parameter sanitization, and preserve alpha.
    let mut active_bad_hsl = bad_spec;
    active_bad_hsl.grade = HslQualifierGrade {
        hue_shift_deg: 60.0,
        ..HslQualifierGrade::default()
    };
    for (bw, bh) in [(0_u32, 3_u32), (3, 0), (u32::MAX, u32::MAX)] {
        let mut oob_buf = base.clone();
        apply_hsl_qualifier_rgba(&mut oob_buf, bw, bh, &active_bad_hsl, false);
        assert_eq!(
            oob_buf, base,
            "active HSL must stay untouched for {bw}x{bh}"
        );
    }
    let mut san_buf = base.clone();
    apply_hsl_qualifier_rgba(&mut san_buf, 3, 1, &active_bad_hsl, false);
    for px in san_buf.as_chunks::<4>().0 {
        assert_eq!(px[3], 255);
        assert!(
            px[0] > 0 || px[1] > 0 || px[2] > 0,
            "must not crush to black"
        );
    }
}

#[test]
fn scenario_2_4_color_curves_non_finite_points_and_odd_buffer() {
    let tail = [0xDE_u8, 0xAD, 0xBE];
    let mut base = vec![
        180_u8, 60, 60, 255, // red
        60, 180, 60, 255, // green
        60, 60, 180, 255, // blue
        128, 128, 128, 190, // gray semi-transparent
    ];
    base.extend_from_slice(&tail);

    let bad_pts = vec![
        ColorCurvePoint {
            x: f64::NAN,
            y: 0.8,
        },
        ColorCurvePoint {
            x: f64::INFINITY,
            y: 0.8,
        },
        ColorCurvePoint {
            x: 0.5,
            y: f64::INFINITY,
        },
        ColorCurvePoint {
            x: 0.5,
            y: f64::NEG_INFINITY,
        },
        ColorCurvePoint {
            x: 0.5,
            y: f64::NAN,
        },
    ];
    let bad_curves = ColorCurvesSpec {
        enabled: true,
        preset_id: None,
        hue_vs_hue: bad_pts.clone(),
        hue_vs_sat: bad_pts.clone(),
        hue_vs_lum: bad_pts.clone(),
        lum_vs_sat: bad_pts,
    };
    let mut buf = base.clone();
    apply_color_curves_rgba(&mut buf, &bad_curves);
    assert_eq!(
        buf, base,
        "all non-finite curve points must leave buffer intact"
    );

    // Extreme finite y + single/duplicate points + odd tail preserved
    let extreme_curves = ColorCurvesSpec {
        enabled: true,
        preset_id: None,
        hue_vs_hue: vec![
            ColorCurvePoint { x: 0.0, y: 100.0 },
            ColorCurvePoint {
                x: 0.001,
                y: -100.0,
            },
        ],
        hue_vs_sat: vec![ColorCurvePoint { x: 0.33, y: -100.0 }],
        hue_vs_lum: vec![ColorCurvePoint { x: 0.66, y: 100.0 }],
        lum_vs_sat: vec![ColorCurvePoint { x: 0.5, y: 100.0 }],
    };
    let mut out = base.clone();
    apply_color_curves_rgba(&mut out, &extreme_curves);
    assert_eq!(&out[16..], &tail, "odd tail preserved");
    assert_eq!(out[15], 190, "alpha preserved");
    assert_ne!(
        &out[..16],
        &base[..16],
        "extreme finite curves must execute"
    );
    for px in out[..16].as_chunks::<4>().0 {
        assert!(
            px[0] > 0 || px[1] > 0 || px[2] > 0,
            "must not crush to black"
        );
    }
}

#[test]
fn scenario_2_5_film_look_overflow_non_finite_and_negative_bloom_drift() {
    let w = 16_u32;
    let h = 16_u32;
    let mut base = [30_u8, 30, 30, 255].repeat((w * h) as usize);
    // Transparent pixel must remain untouched
    base[0..4].copy_from_slice(&[20, 40, 60, 0]);

    // Zero / short / 64-bit wrap (1<<31)*(1<<31)*4 == 0 / u32::MAX overflow
    let active_look = FilmLookSpec {
        enabled: true,
        bloom_strength: 0.8,
        halation_strength: 0.8,
        ..FilmLookSpec::default()
    };
    for (bw, bh) in [
        (0_u32, 16_u32),
        (16, 0),
        (1_u32 << 31, 1_u32 << 31),
        (u32::MAX, u32::MAX),
    ] {
        let mut buf = base.clone();
        apply_film_look_rgba(&mut buf, bw, bh, &active_look, 0);
        assert_eq!(
            buf, base,
            "invalid dims {bw}x{bh} must leave buffer untouched"
        );
    }

    // All non-finite fields stay safe and preserve transparent pixel + alpha
    let bad_look = FilmLookSpec {
        enabled: true,
        preset_id: None,
        halation_strength: f64::INFINITY,
        halation_threshold: f64::NAN,
        halation_spread: f64::INFINITY,
        halation_hue_shift: f64::NEG_INFINITY,
        bloom_strength: f64::NAN,
        bloom_radius: f64::INFINITY,
        grain_amount: f64::NEG_INFINITY,
        grain_size: FilmGrainSize::Gauge8mm,
        warmth: f64::NAN,
        shadow_fade: f64::INFINITY,
        vignette: f64::NEG_INFINITY,
        split_tone: f64::NAN,
        monochrome: false,
    };
    let mut bad_buf = base.clone();
    apply_film_look_rgba(&mut bad_buf, w, h, &bad_look, 7);
    assert_eq!(bad_buf, base);

    // Active finite strengths WITH non-finite secondary params must bypass early-return,
    // run Stage 1/2 blur + grain safely, preserve transparent pixel + alpha, and be deterministic.
    let mut active_bad_look = bad_look;
    active_bad_look.halation_strength = 0.8;
    active_bad_look.bloom_strength = 0.8;
    active_bad_look.grain_amount = 0.4;
    let mut active_a = base.clone();
    let mut active_b = base.clone();
    apply_film_look_rgba(&mut active_a, w, h, &active_bad_look, 7);
    apply_film_look_rgba(&mut active_b, w, h, &active_bad_look, 7);
    assert_eq!(active_a, active_b, "must be deterministic");
    assert_ne!(active_a, base, "active strengths must execute");
    assert_eq!(&active_a[0..4], &base[0..4], "transparent pixel untouched");
    for px in active_a.as_chunks::<4>().0 {
        assert_eq!(px[3], if px == &base[0..4] { 0 } else { 255 });
    }

    // Negative f32 box-blur drift regression (Red -> Green):
    // Construct a wide image (512x32) with a bright white stripe next to a dark base,
    // and shift the dark base right onto a .5 rounding boundary using shadow_fade.
    // Find a deterministic combination where unpatched sliding f32 blur drifts negative
    // enough to drop a dark pixel below its bloom-off value.
    let bw = 512_u32;
    let bh = 32_u32;
    let mut stripe = vec![0_u8; (bw * bh * 4) as usize];
    for y in 0..bh {
        for x in 0..bw {
            let o = ((y * bw + x) * 4) as usize;
            let v = if (200..220).contains(&x) {
                255_u8
            } else {
                20_u8
            };
            stripe[o] = v;
            stripe[o + 1] = v;
            stripe[o + 2] = v;
            stripe[o + 3] = 255;
        }
    }

    // Choose shadow_fade so dark pixel (20) sits just above 25.5 (rounds to 26 with bloom off).
    // Any negative f32 box-blur drift in bloom pushes it below 25.5 and flips u8 output down to 25.
    let sf = 5.5_f64 / (235.0_f64 * 0.48_f64) + 1e-9_f64;
    let floor = sf * 255.0 * 0.48;
    let val = floor + 20.0 * (1.0 - floor / 255.0);
    assert!(
        val > 25.5 && val < 25.50001,
        "expected .5 boundary setup just above 25.5, got {val}"
    );

    let bloom_off = FilmLookSpec {
        enabled: true,
        shadow_fade: sf,
        bloom_strength: 0.0,
        ..FilmLookSpec::default()
    };
    let bloom_on = FilmLookSpec {
        enabled: true,
        shadow_fade: sf,
        bloom_strength: 1.0,
        bloom_radius: 0.4,
        ..FilmLookSpec::default()
    };
    let mut off_buf = stripe.clone();
    let mut on_buf = stripe.clone();
    apply_film_look_rgba(&mut off_buf, bw, bh, &bloom_off, 0);
    apply_film_look_rgba(&mut on_buf, bw, bh, &bloom_on, 0);

    assert_eq!(off_buf[0], 26, "bloom-off dark pixel must round to 26");
    for (i, (off_px, on_px)) in off_buf
        .as_chunks::<4>()
        .0
        .iter()
        .zip(on_buf.as_chunks::<4>().0.iter())
        .enumerate()
    {
        for ch in 0..3 {
            assert!(
                on_px[ch] >= off_px[ch],
                "bloom darkened pixel {i} ch {ch} at sf={sf}: off={} on={}",
                off_px[ch],
                on_px[ch]
            );
        }
    }
}

#[test]
fn scenario_2_6_node_graph_protects_all_5_serial_custom_fields_from_non_finite_base() {
    let mut graph = ColorNodeGraphSpec::default();
    graph.nodes.push(ColorPipelineNode {
        id: "node_custom_1".to_string(),
        kind: ColorNodeKind::SerialCustom,
        label: "Custom".to_string(),
        bypassed: false,
        removable: true,
        grade_delta: Some(SerialCustomGradeDelta {
            exposure: 1.0,
            contrast: 0.4,
            saturation: -0.3,
            temperature: 0.5,
            tint: -0.2,
        }),
        role_hint: None,
    });

    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let base = ClipColorAdjustment {
            exposure: bad,
            contrast: bad,
            highlights: bad,
            shadows: bad,
            saturation: bad,
            temperature: bad,
            tint: bad,
        };
        let eff = evaluate_effective_grade_with_node_graph(&base, Some(&graph));
        assert!(
            (eff.exposure - 1.0).abs() < 1e-9,
            "bad={bad} exp={}",
            eff.exposure
        );
        assert!(
            (eff.contrast - 0.4).abs() < 1e-9,
            "bad={bad} con={}",
            eff.contrast
        );
        assert!(
            (eff.saturation - -0.3).abs() < 1e-9,
            "bad={bad} sat={}",
            eff.saturation
        );
        assert!(
            (eff.temperature - 0.5).abs() < 1e-9,
            "bad={bad} tmp={}",
            eff.temperature
        );
        assert!((eff.tint - -0.2).abs() < 1e-9, "bad={bad} tnt={}", eff.tint);
    }

    // Existing contract: finite base.exposure=4.0 clamps to 3.0 with default 4-node graph
    let default_graph = ColorNodeGraphSpec::default();
    let eff = evaluate_effective_grade_with_node_graph(
        &ClipColorAdjustment {
            exposure: 4.0,
            ..ClipColorAdjustment::default()
        },
        Some(&default_graph),
    );
    assert_eq!(eff.exposure, 3.0);
}

#[test]
fn scenario_3_1_cube_lut_validation_title_hash_and_pixel_parity() {
    let malformed_cases = [
        "LUT_3D_SIZE 0\n",
        "LUT_3D_SIZE 1\n0 0 0\n",
        "LUT_3D_SIZE 10000\n",
        "LUT_1D_SIZE 0\n",
        "LUT_1D_SIZE 1\n0 0 0\n",
        "LUT_1D_SIZE 1000000\n",
        "LUT_3D_SIZE 2\nDOMAIN_MIN 1 0 0\nDOMAIN_MAX 0 1 1\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n",
        "LUT_3D_SIZE 2\nDOMAIN_MIN NaN 0 0\nDOMAIN_MAX 1 1 1\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n",
        "LUT_3D_SIZE 2\n0 0 0\n1 0 NaN\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n",
        "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n", // truncated
        "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n0.5 0.5 0.5\n", // extra
    ];
    for text in malformed_cases {
        assert!(
            parse_cube_lut(text, "bad", "fallback").is_err(),
            "expected error for malformed cube: {text:?}"
        );
    }

    // Identity 3D LUT with BOM, CRLF, comments, and `#` inside quoted TITLE
    let id_cube = "\u{feff}TITLE \"Identity #Rec709\" # comment\r\nLUT_3D_SIZE 2\r\n0 0 0\r\n1 0 0\r\n0 1 0\r\n1 1 0\r\n0 0 1\r\n1 0 1\r\n0 1 1\r\n1 1 1\r\n";
    let id_lut = parse_cube_lut(id_cube, "id", "fb").expect("valid identity cube");
    assert_eq!(id_lut.title, "Identity #Rec709");
    assert_eq!(id_lut.kind, CubeLutKind::Lut3d);

    let src = vec![0_u8, 64, 192, 222, 255, 128, 32, 255];
    let mut out = src.clone();
    apply_cube_lut_rgba(&mut out, &id_lut, 1.0);
    for (a, b) in src.iter().zip(out.iter()) {
        assert!(a.abs_diff(*b) <= 1, "identity mismatch: {a} vs {b}");
    }
    assert_eq!(out[3], 222);

    // Inversion 3D LUT
    let inv_cube = "LUT_3D_SIZE 2\n1 1 1\n0 1 1\n1 0 1\n0 0 1\n1 1 0\n0 1 0\n1 0 0\n0 0 0\n";
    let inv_lut = parse_cube_lut(inv_cube, "inv", "fb").expect("valid inversion cube");
    let mut inv_px = vec![255_u8, 0, 0, 200, 0, 0, 0, 255];
    apply_cube_lut_rgba(&mut inv_px, &inv_lut, 1.0);
    assert_eq!(inv_px, vec![0, 255, 255, 200, 255, 255, 255, 255]);

    // 1D LUT inversion
    let lut1d_text = "TITLE \"1D #Inv\"\nLUT_1D_SIZE 2\n1 1 1\n0 0 0\n";
    let lut1d = parse_cube_lut(lut1d_text, "inv1d", "fb").expect("valid 1D lut");
    assert_eq!(lut1d.title, "1D #Inv");
    assert_eq!(lut1d.kind, CubeLutKind::Lut1d);
    let mut px1d = vec![255_u8, 0, 128, 180];
    apply_cube_lut_rgba(&mut px1d, &lut1d, 1.0);
    assert_eq!(px1d[0], 0);
    assert_eq!(px1d[1], 255);
    assert!(px1d[2].abs_diff(127) <= 1);
    assert_eq!(px1d[3], 180);
}

#[test]
fn scenario_3_2_to_3_4_power_window_hsl_halation_and_grain_determinism() {
    let w = 24_u32;
    let h = 24_u32;

    // 3.2 Power Window inside vs outside and invert across all 3 shapes
    let gray = [100_u8, 100, 100, 255].repeat((w * h) as usize);
    for shape in [
        PowerWindowShape::Oval,
        PowerWindowShape::Rectangle,
        PowerWindowShape::Linear,
    ] {
        let mut normal = gray.clone();
        let mut inverted = gray.clone();
        let mut spec = PowerWindowSpec {
            enabled: true,
            shape,
            center_x: 0.5,
            center_y: 0.5,
            radius_x: 0.25,
            radius_y: 0.25,
            feather: 0.02,
            grade: PowerWindowGrade {
                exposure: 1.0,
                ..PowerWindowGrade::default()
            },
            ..PowerWindowSpec::default()
        };
        apply_power_window_rgba(&mut normal, w, h, &spec, false);
        spec.invert = true;
        apply_power_window_rgba(&mut inverted, w, h, &spec, false);

        let center = (((h / 2) * w + (w / 2)) * 4) as usize;
        let corner = 0_usize;
        let corner_top = match shape {
            PowerWindowShape::Linear => 0_usize,
            _ => center,
        };
        let outside_idx = match shape {
            PowerWindowShape::Linear => (((h - 1) * w + (w / 2)) * 4) as usize,
            _ => corner,
        };
        assert!(normal[corner_top] > 150, "inside brightened for {shape:?}");
        assert_eq!(normal[outside_idx], 100, "outside unchanged for {shape:?}");
        assert_eq!(
            inverted[corner_top], 100,
            "inverted inside unchanged for {shape:?}"
        );
        assert!(
            inverted[outside_idx] > 150,
            "inverted outside brightened for {shape:?}"
        );
    }

    // 3.3 HSL Qualifier isolates green only (and invert isolates red+blue)
    let rgb_strip = vec![
        255_u8, 0, 0, 255, // red
        0, 255, 0, 255, // green
        0, 0, 255, 255, // blue
    ];
    let mut hsl_norm = rgb_strip.clone();
    let mut hsl_inv = rgb_strip.clone();
    let mut hsl_spec = HslQualifierSpec {
        enabled: true,
        hue_center_deg: 120.0,
        hue_width_deg: 30.0,
        hue_softness_deg: 5.0,
        sat_min: 0.5,
        sat_max: 1.0,
        lum_min: 0.1,
        lum_max: 0.9,
        grade: HslQualifierGrade {
            hue_shift_deg: 60.0,
            ..HslQualifierGrade::default()
        },
        ..HslQualifierSpec::default()
    };
    apply_hsl_qualifier_rgba(&mut hsl_norm, 3, 1, &hsl_spec, false);
    hsl_spec.invert = true;
    apply_hsl_qualifier_rgba(&mut hsl_inv, 3, 1, &hsl_spec, false);
    assert_eq!(&hsl_norm[0..4], &rgb_strip[0..4], "red untouched");
    assert_ne!(&hsl_norm[4..8], &rgb_strip[4..8], "green shifted");
    assert_eq!(&hsl_norm[8..12], &rgb_strip[8..12], "blue untouched");
    assert_ne!(&hsl_inv[0..4], &rgb_strip[0..4], "inverted red shifted");
    assert_eq!(&hsl_inv[4..8], &rgb_strip[4..8], "inverted green untouched");
    assert_ne!(&hsl_inv[8..12], &rgb_strip[8..12], "inverted blue shifted");

    // 3.4 Halation red-orange glow around bright highlight + grain determinism
    let mut dark_with_spot = [20_u8, 20, 20, 255].repeat((w * h) as usize);
    for y in 10..14 {
        for x in 10..14 {
            let o = ((y * w + x) * 4) as usize;
            dark_with_spot[o] = 255;
            dark_with_spot[o + 1] = 255;
            dark_with_spot[o + 2] = 255;
        }
    }
    let hal_spec = FilmLookSpec {
        enabled: true,
        halation_strength: 0.9,
        halation_threshold: 0.7,
        halation_spread: 0.5,
        ..FilmLookSpec::default()
    };
    let mut hal_out = dark_with_spot.clone();
    apply_film_look_rgba(&mut hal_out, w, h, &hal_spec, 0);
    let adj_o = ((12 * w + 8) * 4) as usize; // 2 px left of white block
    let dr = i32::from(hal_out[adj_o]) - 20;
    let dg = i32::from(hal_out[adj_o + 1]) - 20;
    let db = i32::from(hal_out[adj_o + 2]) - 20;
    assert!(
        dr > dg && dg > db && dr > 20,
        "expected red-orange halation glow, got dr={dr} dg={dg} db={db}"
    );

    let grain_spec = FilmLookSpec {
        enabled: true,
        grain_amount: 0.6,
        grain_size: FilmGrainSize::Gauge16mm,
        ..FilmLookSpec::default()
    };
    let mid_gray = [128_u8, 128, 128, 255].repeat((w * h) as usize);
    let seed_a = film_grain_frame_seed(0, 24);
    let seed_b = film_grain_frame_seed(500, 24);
    assert_ne!(seed_a, seed_b);
    let mut g1 = mid_gray.clone();
    let mut g2 = mid_gray.clone();
    let mut g3 = mid_gray;
    apply_film_look_rgba(&mut g1, w, h, &grain_spec, seed_a);
    apply_film_look_rgba(&mut g2, w, h, &grain_spec, seed_a);
    apply_film_look_rgba(&mut g3, w, h, &grain_spec, seed_b);
    assert_eq!(g1, g2, "grain must be deterministic for same seed");
    assert_ne!(g1, g3, "grain must change for different frame seeds");
}

#[test]
fn scenario_3_5_cinema_2383_non_finite_split_tone_matches_ts_default() {
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let cinema = FilmLookSpec {
            enabled: true,
            preset_id: Some("cinema_2383".to_string()),
            split_tone: bad,
            ..FilmLookSpec::default()
        };
        assert_eq!(
            cinema.normalized().split_tone,
            0.68,
            "cinema_2383 non-finite split_tone={bad} must default to 0.68"
        );

        let other = FilmLookSpec {
            enabled: true,
            preset_id: Some("warm_35mm".to_string()),
            split_tone: bad,
            ..FilmLookSpec::default()
        };
        assert_eq!(other.normalized().split_tone, 0.0);
    }

    // Explicit finite 0.0 is preserved
    let explicit_zero = FilmLookSpec {
        enabled: true,
        preset_id: Some("cinema_2383".to_string()),
        split_tone: 0.0,
        ..FilmLookSpec::default()
    };
    assert_eq!(explicit_zero.normalized().split_tone, 0.0);

    // Pixel-level check: shadow shifts teal (B > R), highlight shifts warm (R > B)
    let mut pixels = vec![
        30_u8, 30, 30, 255, // shadow
        220, 220, 220, 255, // highlight
    ];
    let cinema_nan = FilmLookSpec {
        enabled: true,
        preset_id: Some("cinema_2383".to_string()),
        split_tone: f64::NAN,
        ..FilmLookSpec::default()
    };
    apply_film_look_rgba(&mut pixels, 2, 1, &cinema_nan, 0);
    assert!(
        pixels[2] > pixels[0],
        "shadow must shift teal (B>R): {:?}",
        &pixels[0..4]
    );
    assert!(
        pixels[4] > pixels[6],
        "highlight must shift warm (R>B): {:?}",
        &pixels[4..8]
    );
}

#[test]
fn scenario_4_non_finite_only_specs_are_not_reported_active() {
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let delta = SerialCustomGradeDelta {
            exposure: bad,
            contrast: bad,
            saturation: bad,
            temperature: bad,
            tint: bad,
        };
        assert!(!delta.is_modified(), "SerialCustomGradeDelta bad={bad}");

        let hsl_grade = HslQualifierGrade {
            hue_shift_deg: bad,
            saturation: bad,
            exposure: bad,
            temperature: bad,
        };
        assert!(!hsl_grade.is_active(), "HslQualifierGrade bad={bad}");

        let pw_grade = PowerWindowGrade {
            exposure: bad,
            contrast: bad,
            saturation: bad,
            temperature: bad,
        };
        assert!(!pw_grade.is_active(), "PowerWindowGrade bad={bad}");

        let bad_pts = vec![
            ColorCurvePoint { x: bad, y: 0.8 },
            ColorCurvePoint { x: 0.5, y: bad },
        ];
        let curves = ColorCurvesSpec {
            enabled: true,
            preset_id: None,
            hue_vs_hue: bad_pts.clone(),
            hue_vs_sat: bad_pts.clone(),
            hue_vs_lum: bad_pts.clone(),
            lum_vs_sat: bad_pts,
        };
        assert!(!curves.has_active_effect(), "ColorCurvesSpec bad={bad}");

        let mut graph = ColorNodeGraphSpec::default();
        graph.nodes.push(ColorPipelineNode {
            id: "bad_serial".to_string(),
            kind: ColorNodeKind::SerialCustom,
            label: "bad".to_string(),
            bypassed: false,
            removable: true,
            grade_delta: Some(delta),
            role_hint: None,
        });
        let adv = ClipAdvancedColorSpec {
            node_graph: Some(graph),
            power_window: Some(PowerWindowSpec {
                enabled: true,
                grade: pw_grade,
                ..PowerWindowSpec::default()
            }),
            hsl_qualifier: Some(HslQualifierSpec {
                enabled: true,
                grade: hsl_grade,
                ..HslQualifierSpec::default()
            }),
            color_curves: Some(curves),
            lut: Some(ClipLutSpec {
                selected_lut_id: Some("custom".to_string()),
                intensity: bad,
                bypassed: false,
            }),
            ..ClipAdvancedColorSpec::default()
        };
        assert!(!adv.is_active(), "ClipAdvancedColorSpec bad={bad}");
    }

    // Positive controls remain active
    assert!(SerialCustomGradeDelta {
        exposure: 0.2,
        ..SerialCustomGradeDelta::default()
    }
    .is_modified());
    assert!(HslQualifierGrade {
        hue_shift_deg: 10.0,
        ..HslQualifierGrade::default()
    }
    .is_active());
    assert!(PowerWindowGrade {
        exposure: 0.3,
        ..PowerWindowGrade::default()
    }
    .is_active());
    assert!(ColorCurvesSpec {
        enabled: true,
        hue_vs_sat: vec![ColorCurvePoint { x: 0.5, y: 0.4 }],
        ..ColorCurvesSpec::default()
    }
    .has_active_effect());

    // CustomLutEntry validation sanity
    assert!(CustomLutEntry {
        id: "ok".to_string(),
        title: "t".to_string(),
        cube_text: "LUT_1D_SIZE 2\n0 0 0\n1 1 1\n".to_string(),
    }
    .validate()
    .is_ok());
}
