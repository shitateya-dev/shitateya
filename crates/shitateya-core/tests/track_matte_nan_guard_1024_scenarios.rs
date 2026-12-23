//! 利用者シナリオ: トラックマットの非数値強度保護と空白付き自己参照拒否（Issue #1024）。

use shitateya_core::features::timeline::domain::{
    matte_factor_from_channel, raw_matte_channel_value, ClipTrackMatteSpec, TrackMatteMode,
};

#[test]
fn scenario_1_non_finite_matte_intensity_returns_finite_complementary_factor() {
    let modes = [
        ("alpha", TrackMatteMode::Alpha, false),
        ("alpha_inv", TrackMatteMode::AlphaInverted, true),
        ("luma", TrackMatteMode::Luma, false),
        ("luma_inv", TrackMatteMode::LumaInverted, true),
    ];

    for (label, mode, inverted) in modes {
        let f_nan = matte_factor_from_channel(f32::NAN, mode);
        let f_pos_inf = matte_factor_from_channel(f32::INFINITY, mode);
        let f_neg_inf = matte_factor_from_channel(f32::NEG_INFINITY, mode);

        println!("SCENARIO1 mode={label} nan={f_nan} pos_inf={f_pos_inf} neg_inf={f_neg_inf}");

        let expected_nan = if inverted { 1.0 } else { 0.0 };
        let expected_pos_inf = if inverted { 0.0 } else { 1.0 };
        let expected_neg_inf = if inverted { 1.0 } else { 0.0 };

        assert!(
            f_nan.is_finite() && (f_nan - expected_nan).abs() < 1e-6,
            "非数値強度 ({label}) の戻り値が不正です: {f_nan} (期待 {expected_nan})"
        );
        assert!(
            f_pos_inf.is_finite() && (f_pos_inf - expected_pos_inf).abs() < 1e-6,
            "正無限大強度 ({label}) の戻り値が不正です: {f_pos_inf}"
        );
        assert!(
            f_neg_inf.is_finite() && (f_neg_inf - expected_neg_inf).abs() < 1e-6,
            "負無限大強度 ({label}) の戻り値が不正です: {f_neg_inf}"
        );
    }
}

#[test]
fn scenario_2_whitespace_padded_self_reference_is_rejected() {
    let spec_clean = ClipTrackMatteSpec {
        matte_clip_id: "clip_a".to_string(),
        mode: TrackMatteMode::Alpha,
        hide_matte_source: true,
        feather_px: 0.0,
        enabled: true,
    };
    let spec_padded = ClipTrackMatteSpec {
        matte_clip_id: " clip_a ".to_string(),
        mode: TrackMatteMode::Alpha,
        hide_matte_source: true,
        feather_px: 0.0,
        enabled: true,
    };

    let owner_padded_vs_clean = spec_clean.validate(" clip_a ");
    let owner_clean_vs_padded = spec_padded.validate("clip_a");
    let valid_other = spec_clean.validate("clip_b");

    println!(
        "SCENARIO2 owner_padded_err={} matte_padded_err={} valid_other_ok={}",
        owner_padded_vs_clean.is_err(),
        owner_clean_vs_padded.is_err(),
        valid_other.is_ok()
    );

    assert!(
        owner_padded_vs_clean.is_err(),
        "前後空白付き owner_clip_id の自己参照が通過してしまいました"
    );
    assert!(
        owner_clean_vs_padded.is_err(),
        "前後空白付き matte_clip_id の自己参照が通過してしまいました"
    );
    assert!(valid_other.is_ok());
}

#[test]
fn scenario_3_normal_alpha_luma_and_inverted_factors_are_unchanged() {
    let raw_alpha = raw_matte_channel_value([255, 255, 255, 128], TrackMatteMode::Alpha);
    let raw_luma = raw_matte_channel_value([200, 100, 50, 255], TrackMatteMode::Luma);
    let alpha_n = matte_factor_from_channel(raw_alpha, TrackMatteMode::Alpha);
    let alpha_i = matte_factor_from_channel(raw_alpha, TrackMatteMode::AlphaInverted);
    let luma_n = matte_factor_from_channel(raw_luma, TrackMatteMode::Luma);
    let luma_i = matte_factor_from_channel(raw_luma, TrackMatteMode::LumaInverted);

    println!("SCENARIO3 alpha=({alpha_n:.6},{alpha_i:.6}) luma=({luma_n:.6},{luma_i:.6})");

    assert!((alpha_n + alpha_i - 1.0).abs() < 1e-6);
    assert!((luma_n + luma_i - 1.0).abs() < 1e-6);
    assert!((alpha_n - (128.0 / 255.0)).abs() < 1e-6);
}
