use shitateya_core::features::render::domain::{
    apply_hsl_srgb, apply_levels_srgb, evaluate_levels_channel, hsl_to_rgb, rgb_to_hsl,
    RenderHslAdjustment, RenderHslBandAdjustment, RenderLevelsAdjustment, RenderLevelsChannel,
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

fn is_valid_unit(v: f32) -> bool {
    v.is_finite() && (0.0..=1.0).contains(&v)
}

fn is_valid_hsl(hsl: [f32; 3]) -> bool {
    hsl[0].is_finite()
        && hsl[0] >= 0.0
        && hsl[0] < 360.0
        && is_valid_unit(hsl[1])
        && is_valid_unit(hsl[2])
}

#[test]
fn scenario_1_levels_non_finite_and_extreme_values_stay_in_unit_range() {
    let bad_f32 = [
        f32::NAN,
        f32::INFINITY,
        f32::NEG_INFINITY,
        f32::MAX,
        f32::MIN,
    ];
    let bad_f64 = [
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::MAX,
        f64::MIN,
    ];

    let mut invalid = 0usize;
    let mut total = 0usize;

    // 入力値側の異常値
    let normal_ch = RenderLevelsChannel {
        in_black: 16.0,
        gamma: 1.35,
        in_white: 235.0,
        out_black: 8.0,
        out_white: 248.0,
    };
    for &v in &bad_f32 {
        total += 1;
        let out = evaluate_levels_channel(v, &normal_ch);
        if !is_valid_unit(out) {
            invalid += 1;
            eprintln!("LEVELS_BAD input={v} -> {out}");
        }
    }

    // 設定項目側の異常値（単チャンネル）
    for field in ["in_black", "gamma", "in_white", "out_black", "out_white"] {
        for &val in &bad_f64 {
            let mut ch = normal_ch;
            match field {
                "in_black" => ch.in_black = val,
                "gamma" => ch.gamma = val,
                "in_white" => ch.in_white = val,
                "out_black" => ch.out_black = val,
                "out_white" => ch.out_white = val,
                _ => unreachable!(),
            }
            total += 1;
            let out = evaluate_levels_channel(0.5, &ch);
            if !is_valid_unit(out) {
                invalid += 1;
                eprintln!("LEVELS_BAD channel.{field}={val} -> {out}");
            }
        }
    }

    // RGB 合成側（master + r/g/b チャンネル）
    for &val in &bad_f64 {
        let mut levels = RenderLevelsAdjustment::default();
        levels.rgb.in_black = val;
        levels.r.gamma = val;
        levels.g.in_white = val;
        levels.b.out_white = val;
        total += 1;
        let out = apply_levels_srgb([0.2, 0.5, 0.8], &levels);
        if !out.iter().all(|&c| is_valid_unit(c)) {
            invalid += 1;
            eprintln!("LEVELS_RGB_BAD val={val} -> {out:?}");
        }
    }

    eprintln!("SCENARIO_1_SUMMARY: total_cases={total} invalid_cases={invalid}");
    assert_eq!(
        invalid, 0,
        "レベル補正の異常値テスト {total} 件中 {invalid} 件で無効値が出力されました"
    );
}

#[test]
fn scenario_2_hsl_conversions_and_all_bands_stay_finite_and_bounded() {
    let bad_f32 = [
        f32::NAN,
        f32::INFINITY,
        f32::NEG_INFINITY,
        f32::MAX,
        f32::MIN,
    ];
    let bad_f64 = [
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::MAX,
        f64::MIN,
    ];

    let mut invalid = 0usize;
    let mut total = 0usize;

    // rgb_to_hsl
    for &v in &bad_f32 {
        for ch in 0..3 {
            let mut rgb = [0.7_f32, 0.35, 0.2];
            rgb[ch] = v;
            total += 1;
            let hsl = rgb_to_hsl(rgb[0], rgb[1], rgb[2]);
            if !is_valid_hsl(hsl) {
                invalid += 1;
                eprintln!("RGB_TO_HSL_BAD rgb={rgb:?} -> {hsl:?}");
            }
        }
    }

    // hsl_to_rgb（色相 360° 境界丸め上がり含む）
    for &v in &bad_f32 {
        for &(h, s, l) in &[(v, 0.6, 0.5), (120.0, v, 0.5), (240.0, 0.6, v)] {
            total += 1;
            let rgb = hsl_to_rgb(h, s, l);
            if !rgb.iter().all(|&c| is_valid_unit(c)) {
                invalid += 1;
                eprintln!("HSL_TO_RGB_BAD hsl=({h},{s},{l}) -> {rgb:?}");
            }
        }
    }
    total += 1;
    let edge_rgb = hsl_to_rgb(-1e-6_f32, 0.8, 0.5);
    if !edge_rgb.iter().all(|&c| is_valid_unit(c)) {
        invalid += 1;
        eprintln!("HSL_TO_RGB_EDGE_BAD -> {edge_rgb:?}");
    }

    // apply_hsl_srgb: 入力 RGB 非有限
    let active_hsl = RenderHslAdjustment::master_only(25.0, 30.0, 10.0);
    for &v in &bad_f32 {
        for ch in 0..3 {
            let mut rgb = [0.8_f32, 0.25, 0.4];
            rgb[ch] = v;
            total += 1;
            let out = apply_hsl_srgb(rgb, &active_hsl);
            if !out.iter().all(|&c| is_valid_unit(c)) {
                invalid += 1;
                eprintln!("APPLY_HSL_INPUT_BAD rgb={rgb:?} -> {out:?}");
            }
        }
    }

    // apply_hsl_srgb: マスター＋全 8 色域 × 3 項目 × 5 異常値
    let band_names = [
        "master", "red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta",
    ];
    let sample_colors: [[f32; 3]; 8] = [
        [0.9, 0.15, 0.15],  // red
        [0.9, 0.5, 0.15],   // orange
        [0.9, 0.85, 0.15],  // yellow
        [0.15, 0.85, 0.2],  // green
        [0.15, 0.85, 0.85], // aqua
        [0.15, 0.25, 0.9],  // blue
        [0.6, 0.15, 0.9],   // purple
        [0.9, 0.15, 0.65],  // magenta
    ];

    for (band_idx, &band_name) in band_names.iter().enumerate() {
        let rgb = if band_idx == 0 {
            [0.85, 0.3, 0.2]
        } else {
            sample_colors[band_idx - 1]
        };
        for field in ["hue", "saturation", "lightness"] {
            for &val in &bad_f64 {
                let mut hsl = RenderHslAdjustment::default();
                let band_mut: &mut RenderHslBandAdjustment = match band_idx {
                    0 => &mut hsl.master,
                    1 => &mut hsl.red,
                    2 => &mut hsl.orange,
                    3 => &mut hsl.yellow,
                    4 => &mut hsl.green,
                    5 => &mut hsl.aqua,
                    6 => &mut hsl.blue,
                    7 => &mut hsl.purple,
                    8 => &mut hsl.magenta,
                    _ => unreachable!(),
                };
                match field {
                    "hue" => band_mut.hue = val,
                    "saturation" => band_mut.saturation = val,
                    "lightness" => band_mut.lightness = val,
                    _ => unreachable!(),
                }
                total += 1;
                let out = apply_hsl_srgb(rgb, &hsl);
                if !out.iter().all(|&c| is_valid_unit(c)) {
                    invalid += 1;
                    eprintln!("APPLY_HSL_BAND_BAD {band_name}.{field}={val} -> {out:?}");
                }
            }
        }
    }

    // 全 9 帯域同時極端値合算オーバーフロー検査
    let extreme_band = RenderHslBandAdjustment {
        hue: f64::MAX,
        saturation: f64::MAX,
        lightness: f64::MIN,
    };
    let extreme_all = RenderHslAdjustment {
        master: extreme_band,
        red: extreme_band,
        orange: extreme_band,
        yellow: extreme_band,
        green: extreme_band,
        aqua: extreme_band,
        blue: extreme_band,
        purple: extreme_band,
        magenta: extreme_band,
    };
    total += 1;
    let out_extreme = apply_hsl_srgb([0.85, 0.35, 0.25], &extreme_all);
    if !out_extreme.iter().all(|&c| is_valid_unit(c)) {
        invalid += 1;
        eprintln!("APPLY_HSL_ALL_EXTREME_BAD -> {out_extreme:?}");
    }

    eprintln!("SCENARIO_2_SUMMARY: total_cases={total} invalid_cases={invalid}");
    assert_eq!(
        invalid, 0,
        "色変換・HSL 調整の異常値テスト {total} 件中 {invalid} 件で無効値が出力されました"
    );
}

#[test]
fn scenario_3_normal_finite_levels_and_hsl_unchanged() {
    let levels = RenderLevelsAdjustment {
        rgb: RenderLevelsChannel {
            in_black: 12.0,
            gamma: 1.25,
            in_white: 240.0,
            out_black: 6.0,
            out_white: 250.0,
        },
        r: RenderLevelsChannel {
            in_black: 4.0,
            gamma: 1.05,
            in_white: 252.0,
            out_black: 0.0,
            out_white: 255.0,
        },
        g: RenderLevelsChannel::default(),
        b: RenderLevelsChannel::default(),
    };
    let leveled = apply_levels_srgb([0.22, 0.48, 0.76], &levels);

    let hsl_spec = RenderHslAdjustment {
        master: RenderHslBandAdjustment {
            hue: 12.0,
            saturation: 15.0,
            lightness: -5.0,
        },
        red: RenderHslBandAdjustment {
            hue: -18.0,
            saturation: 22.0,
            lightness: 4.0,
        },
        blue: RenderHslBandAdjustment {
            hue: 14.0,
            saturation: -12.0,
            lightness: 6.0,
        },
        ..RenderHslAdjustment::default()
    };
    let hsl_out = apply_hsl_srgb([0.82, 0.34, 0.28], &hsl_spec);
    let converted_hsl = rgb_to_hsl(0.82, 0.34, 0.28);
    let roundtrip_rgb = hsl_to_rgb(converted_hsl[0], converted_hsl[1], converted_hsl[2]);

    assert!(leveled.iter().all(|&c| is_valid_unit(c)));
    assert!(hsl_out.iter().all(|&c| is_valid_unit(c)));
    assert!(is_valid_hsl(converted_hsl));
    assert!(roundtrip_rgb.iter().all(|&c| is_valid_unit(c)));

    let all_vals: Vec<f32> = leveled
        .into_iter()
        .chain(hsl_out)
        .chain(converted_hsl)
        .chain(roundtrip_rgb)
        .collect();
    let h = hash_f32s(&all_vals);
    assert_eq!(h, 0xae2687496531f4c4);

    // 非有限色相・360° 境界丸め上がりが色相 0° と一致することを確認する。
    let hue_zero = hsl_to_rgb(0.0, 0.8, 0.5);
    for bad_h in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        assert_eq!(hsl_to_rgb(bad_h, 0.8, 0.5), hue_zero);
    }

    eprintln!(
        "SCENARIO_3_BASELINE: leveled={leveled:?} hsl_out={hsl_out:?} rgb2hsl={converted_hsl:?} roundtrip={roundtrip_rgb:?} hash={h:#018x}"
    );
}
