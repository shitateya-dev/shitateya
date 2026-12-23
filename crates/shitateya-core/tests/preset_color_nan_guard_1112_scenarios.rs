//! 利用者シナリオ: 色調プリセット合成の非有限値・オーバーフロー保護（Issue #1112）。
//!
//! 非 GUI のプリセットドメイン層に対し、全 7 項目（露出・コントラスト・明部・暗部・彩度・
//! 色温度・色かぶり）の片側／双方へ `NaN`・`±Infinity` および加算オーバーフローする
//! 極端な有限値を与えても、正常側の値を保持しつつ規定範囲内へ収まり、双方非有限および
//! オーバーフロー時は中立値 `0.0` へ退避され、通常の有限合成では修正前と完全一致することを検証する。

use shitateya_core::features::presets::domain::PresetColorTemplate;

fn fnv1a_update(hash: &mut u64, bytes: &[u8]) {
    for &b in bytes {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(0x1000_0000_01b3);
    }
}

fn fields(t: &PresetColorTemplate) -> [f64; 7] {
    [
        t.exposure,
        t.contrast,
        t.highlights,
        t.shadows,
        t.saturation,
        t.temperature,
        t.tint,
    ]
}

fn in_bounds(t: &PresetColorTemplate) -> bool {
    t.exposure.is_finite()
        && (-5.0..=5.0).contains(&t.exposure)
        && t.contrast.is_finite()
        && (-1.0..=1.0).contains(&t.contrast)
        && t.highlights.is_finite()
        && (-1.0..=1.0).contains(&t.highlights)
        && t.shadows.is_finite()
        && (-1.0..=1.0).contains(&t.shadows)
        && t.saturation.is_finite()
        && (-1.0..=1.0).contains(&t.saturation)
        && t.temperature.is_finite()
        && (-1.0..=1.0).contains(&t.temperature)
        && t.tint.is_finite()
        && (-1.0..=1.0).contains(&t.tint)
}

#[test]
fn preset_color_combine_guards_non_finite_and_overflow_values() {
    let mut bad_cases: Vec<(&str, usize, usize)> = Vec::new();
    let bad_vals = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY];

    let valid = PresetColorTemplate {
        exposure: 1.75,
        contrast: 0.4,
        highlights: -0.35,
        shadows: 0.25,
        saturation: -0.2,
        temperature: 0.55,
        tint: -0.15,
    };

    // 1. One-sided non-finite (left or right) must keep the valid operand intact across all 7 fields
    let mut one_sided_checked = 0usize;
    let mut one_sided_failed = 0usize;
    for v in bad_vals {
        let bad = PresetColorTemplate {
            exposure: v,
            contrast: v,
            highlights: v,
            shadows: v,
            saturation: v,
            temperature: v,
            tint: v,
        };
        for combined in [bad.combine_clamped(&valid), valid.combine_clamped(&bad)] {
            one_sided_checked += 1;
            let got = fields(&combined);
            let want = fields(&valid);
            if !in_bounds(&combined)
                || got
                    .iter()
                    .zip(want.iter())
                    .any(|(g, w)| (*g - *w).abs() > 1e-12)
            {
                one_sided_failed += 1;
            }
        }
    }
    bad_cases.push(("one_sided_non_finite", one_sided_checked, one_sided_failed));

    // 2. Both-sided non-finite & finite addition overflow must fall back to 0.0
    let both_pairs = [
        (f64::NAN, f64::NAN),
        (f64::INFINITY, f64::INFINITY),
        (f64::NEG_INFINITY, f64::NEG_INFINITY),
        (f64::INFINITY, f64::NEG_INFINITY),
        (f64::MAX, f64::MAX),
        (f64::MIN, f64::MIN),
    ];
    let mut overflow_checked = 0usize;
    let mut overflow_failed = 0usize;
    for (a, b) in both_pairs {
        overflow_checked += 1;
        let left = PresetColorTemplate {
            exposure: a,
            contrast: a,
            highlights: a,
            shadows: a,
            saturation: a,
            temperature: a,
            tint: a,
        };
        let right = PresetColorTemplate {
            exposure: b,
            contrast: b,
            highlights: b,
            shadows: b,
            saturation: b,
            temperature: b,
            tint: b,
        };
        let got = left.combine_clamped(&right);
        if !in_bounds(&got) || fields(&got).iter().any(|&v| v != 0.0) {
            overflow_failed += 1;
        }
    }
    bad_cases.push(("both_and_overflow", overflow_checked, overflow_failed));

    for (label, checked, failed) in &bad_cases {
        eprintln!("ISSUE_1112_METRICS {label}: {failed}/{checked}");
    }

    // 3. Normal finite baseline hash check (covers both in-range sum and clamped finite sum)
    let base_a = PresetColorTemplate {
        exposure: 3.5,
        contrast: 0.6,
        highlights: -0.4,
        shadows: 0.25,
        saturation: 0.8,
        temperature: -0.7,
        tint: 0.3,
    };
    let base_b = PresetColorTemplate {
        exposure: 2.2,
        contrast: 0.7,
        highlights: 0.15,
        shadows: -0.8,
        saturation: -0.25,
        temperature: -0.5,
        tint: -0.1,
    };
    let base_out = base_a.combine_clamped(&base_b);
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for v in fields(&base_out) {
        fnv1a_update(&mut hash, &v.to_bits().to_le_bytes());
    }
    eprintln!("ISSUE_1112_BASELINE_HASH=0x{hash:016x}");
    assert_eq!(
        hash, 0xd923_b8a6_a995_ba52,
        "normal finite baseline changed unexpectedly"
    );

    let total_failed: usize = bad_cases.iter().map(|(_, _, f)| *f).sum();
    assert_eq!(
        total_failed, 0,
        "preset color combine failures detected: {bad_cases:?}"
    );
}
