use shitateya_core::features::render::domain::{
    build_channel_lut, build_tone_curve_luts, CurvePoint, ToneCurveSpec,
};

fn hash_f32s(values: &[f32]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for v in values {
        for b in v.to_bits().to_le_bytes() {
            hash ^= u64::from(b);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3u64);
        }
    }
    hash
}

fn is_unit_finite(v: f32) -> bool {
    v.is_finite() && (0.0..=1.0).contains(&v)
}

#[test]
fn scenario_1_s_curve_non_finite_and_extreme_strengths_stay_valid() {
    let cases: &[(f32, f32)] = &[
        (f32::NAN, 0.0),
        (f32::INFINITY, 0.0),
        (f32::NEG_INFINITY, 0.0),
        (f32::MAX, 1.0),
        (f32::MIN, 0.0),
    ];

    let mut invalid = 0usize;
    let total = cases.len();

    for &(strength, expected_eff) in cases {
        let curve = ToneCurveSpec::s_curve(strength);
        let expected = ToneCurveSpec::s_curve(expected_eff);

        let valid = curve.validate().is_ok();
        let pts_ok = curve
            .rgb
            .iter()
            .all(|pt| is_unit_finite(pt.x) && is_unit_finite(pt.y));
        let luts_res = build_tone_curve_luts(&curve);
        let lut_ok = luts_res
            .as_ref()
            .is_ok_and(|luts| luts.rgb.iter().all(|&v| is_unit_finite(v)));
        let matches_expected = curve == expected;

        if !(valid && pts_ok && lut_ok && matches_expected) {
            invalid += 1;
            eprintln!(
                "S_CURVE_BAD strength={strength}: valid={valid} pts_ok={pts_ok} lut_ok={lut_ok} matches_expected={matches_expected} rgb={:?}",
                curve.rgb
            );
        }
    }

    eprintln!("SCENARIO_1_SUMMARY: total_cases={total} invalid_cases={invalid}");
    assert_eq!(
        invalid, 0,
        "S 字カーブ異常強度テスト {total} 件中 {invalid} 件で破損または期待不一致が発生しました"
    );
}

#[test]
fn scenario_2_narrow_steep_control_points_produce_finite_lut() {
    let points = vec![
        CurvePoint::new(0.0, 0.0),
        CurvePoint::new(0.5, 0.0),
        CurvePoint::new(0.5 + 2e-6, 1.0),
        CurvePoint::new(1.0, 1.0),
    ];
    let lut = build_channel_lut(&points).expect("narrow steep curve should build");
    let invalid_bins = lut.iter().filter(|&&v| !is_unit_finite(v)).count();
    eprintln!(
        "SCENARIO_2_SUMMARY: lut_len={} invalid_bins={invalid_bins}",
        lut.len()
    );
    assert_eq!(invalid_bins, 0, "狭間隔急勾配 LUT に無効値が含まれました");
}

#[test]
fn scenario_3_normal_s_curve_baseline_unchanged() {
    let mut vals = Vec::new();
    for &strength in &[0.0_f32, 0.35, 0.75, 1.0] {
        let curve = ToneCurveSpec::s_curve(strength);
        curve.validate().expect("normal s_curve valid");
        let luts = build_tone_curve_luts(&curve).expect("normal s_curve luts");
        vals.extend(curve.rgb.iter().flat_map(|pt| [pt.x, pt.y]));
        vals.extend_from_slice(&luts.rgb);
    }
    let h = hash_f32s(&vals);
    assert_eq!(h, 0x51b3aabf4c49e11d);
    eprintln!("SCENARIO_3_BASELINE: count={} hash={h:#018x}", vals.len());
}
