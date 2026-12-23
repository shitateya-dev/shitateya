use shitateya_core::features::render::domain::color_space::{
    linear_luminance, linear_to_srgb, srgb_to_linear, LinearRgba,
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

#[test]
fn scenario_1_srgb_linear_conversions_handle_non_finite_and_extreme() {
    let cases: &[(f32, f32)] = &[
        (f32::NAN, 0.0),
        (f32::INFINITY, 1.0),
        (f32::NEG_INFINITY, 0.0),
        (f32::MAX, 1.0),
        (f32::MIN, 0.0),
    ];

    let mut invalid = 0usize;
    let mut total = 0usize;

    for &(input, expected) in cases {
        for (name, actual) in [
            ("srgb_to_linear", srgb_to_linear(input)),
            ("linear_to_srgb", linear_to_srgb(input)),
        ] {
            total += 1;
            if !actual.is_finite() || (actual - expected).abs() > 1e-6 {
                invalid += 1;
                eprintln!("CONV_BAD {name}({input}) -> {actual} (expected {expected})");
            }
        }
    }

    eprintln!("SCENARIO_1_SUMMARY: total_cases={total} invalid_cases={invalid}");
    assert_eq!(
        invalid, 0,
        "色空間変換の異常値テスト {total} 件中 {invalid} 件で無効値が出力されました"
    );
}

#[test]
fn scenario_2_luminance_and_u8_conversion_handle_non_finite_and_extreme() {
    let bad_vals = [
        f32::NAN,
        f32::INFINITY,
        f32::NEG_INFINITY,
        f32::MAX,
        f32::MIN,
    ];
    let mut invalid = 0usize;
    let mut total = 0usize;

    for &v in &bad_vals {
        for ch in 0..3 {
            let mut rgb = [0.4_f32, 0.5, 0.6];
            rgb[ch] = v;
            total += 1;
            let lum = linear_luminance(LinearRgba::new(rgb[0], rgb[1], rgb[2], 1.0));
            if !lum.is_finite() {
                invalid += 1;
                eprintln!("LUM_BAD rgb={rgb:?} -> {lum}");
            }
        }
    }

    // 3 成分すべて f32::MAX による合算オーバーフロー
    total += 1;
    let lum_overflow = linear_luminance(LinearRgba::new(f32::MAX, f32::MAX, f32::MAX, 1.0));
    if !lum_overflow.is_finite() {
        invalid += 1;
        eprintln!("LUM_OVERFLOW_BAD -> {lum_overflow}");
    }

    // 合法な HDR 値（> 1.0）が維持されること
    let hdr_lum = linear_luminance(LinearRgba::new(2.0, 2.0, 2.0, 1.0));
    total += 1;
    if !hdr_lum.is_finite() || (hdr_lum - 2.0).abs() > 1e-5 {
        invalid += 1;
        eprintln!("LUM_HDR_BAD -> {hdr_lum} (expected 2.0)");
    }

    // 8 ビット RGBA 変換
    let u8_cases: &[(LinearRgba, [u8; 4])] = &[
        (
            LinearRgba::new(f32::NAN, f32::INFINITY, f32::NEG_INFINITY, f32::NAN),
            [0, 255, 0, 0],
        ),
        (
            LinearRgba::new(f32::MAX, f32::MIN, 0.0, f32::INFINITY),
            [255, 0, 0, 255],
        ),
        (
            LinearRgba::new(0.0, 0.0, 0.0, f32::NEG_INFINITY),
            [0, 0, 0, 0],
        ),
    ];
    for &(px, expected) in u8_cases {
        total += 1;
        let actual = px.to_srgb_u8();
        if actual != expected {
            invalid += 1;
            eprintln!("TO_U8_BAD px={px:?} -> {actual:?} (expected {expected:?})");
        }
    }

    eprintln!("SCENARIO_2_SUMMARY: total_cases={total} invalid_cases={invalid}");
    assert_eq!(
        invalid, 0,
        "輝度・8bit変換の異常値テスト {total} 件中 {invalid} 件で無効値が出力されました"
    );
}

#[test]
fn scenario_3_normal_finite_color_space_unchanged() {
    let samples = [0.0_f32, 0.002, 0.04045, 0.214, 0.5, 0.85, 1.0];
    let mut vals = Vec::new();
    for &c in &samples {
        vals.push(srgb_to_linear(c));
        vals.push(linear_to_srgb(c));
    }
    vals.push(linear_luminance(LinearRgba::new(0.25, 0.55, 0.85, 1.0)));
    vals.push(linear_luminance(LinearRgba::new(1.5, 2.5, 3.5, 1.0)));

    let h = hash_f32s(&vals);
    assert_eq!(h, 0xbaa3e7cde390cf03);
    eprintln!("SCENARIO_3_BASELINE: count={} hash={h:#018x}", vals.len());
}
