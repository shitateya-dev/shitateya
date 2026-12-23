//! 利用者シナリオ: 字幕の幅見積もりと自動折り返しにおける
//! 非有限・負値・巨大値保護と正常入力時の禁則折り返し維持（Issue #1015）。

use shitateya_core::features::timeline::domain::{estimate_line_width_px, wrap_subtitle_lines};

#[test]
fn scenario_1_estimate_line_width_returns_non_negative_finite_for_invalid_sizes() {
    let cases = [
        ("nan", f64::NAN, 0.0),
        ("pos_inf", f64::INFINITY, 0.0),
        ("neg_inf", f64::NEG_INFINITY, 0.0),
        ("neg_font", -10.0, 0.0),
        ("zero_font", 0.0, 0.0),
        ("huge_font", f64::MAX, 0.0),
        ("neg_spacing_huge", 32.0, -1e308),
    ];

    for (label, font_size, letter_spacing) in cases {
        let w_jp = estimate_line_width_px("こんにちは世界", font_size, letter_spacing);
        let w_en = estimate_line_width_px("Hello world", font_size, letter_spacing);
        println!("SCENARIO1 case={label} w_jp={w_jp} w_en={w_en}");
        assert!(
            w_jp.is_finite() && w_jp >= 0.0,
            "日本語幅が非有限または負です ({label}): {w_jp}"
        );
        assert!(
            w_en.is_finite() && w_en >= 0.0,
            "英字幅が非有限または負です ({label}): {w_en}"
        );
    }
}

#[test]
fn scenario_2_wrap_subtitle_lines_avoids_one_char_shredding_on_invalid_bounds() {
    let invalid_cases = [
        ("nan_font", f64::NAN, 0.0, 400.0),
        ("pos_inf_font", f64::INFINITY, 0.0, 400.0),
        ("neg_inf_font", f64::NEG_INFINITY, 0.0, 400.0),
        ("neg_font", -12.0, 0.0, 400.0),
        ("zero_font", 0.0, 0.0, 400.0),
        ("nan_max_width", 32.0, 0.0, f64::NAN),
        ("pos_inf_max_width", 32.0, 0.0, f64::INFINITY),
        ("neg_inf_max_width", 32.0, 0.0, f64::NEG_INFINITY),
        ("neg_max_width", 32.0, 0.0, -100.0),
    ];

    for (label, font_size, letter_spacing, max_width) in invalid_cases {
        let single = wrap_subtitle_lines("こんにちは世界", font_size, letter_spacing, max_width);
        let multi = wrap_subtitle_lines(
            "一行目です\r\n  \r\n二行目です",
            font_size,
            letter_spacing,
            max_width,
        );
        let empty = wrap_subtitle_lines("   \r\n  ", font_size, letter_spacing, max_width);
        println!("SCENARIO2 case={label} single={single:?} multi={multi:?} empty={empty:?}");
        assert_eq!(
            single,
            vec!["こんにちは世界".to_string()],
            "異常値 ({label}) で単一行が崩れました: {single:?}"
        );
        assert_eq!(
            multi,
            vec!["一行目です".to_string(), "二行目です".to_string()],
            "異常値 ({label}) で明示改行が崩れました: {multi:?}"
        );
        assert_eq!(
            empty,
            vec![String::new()],
            "異常値 ({label}) で空入力の戻り値契約が崩れました: {empty:?}"
        );
    }
}

#[test]
fn scenario_3_valid_finite_wrapping_and_width_are_unchanged() {
    let sample = "日本語とHAPPYな英単語の混在テロップを字間ありで折り返す。";
    let w_tight = estimate_line_width_px(sample, 48.0, 0.0);
    let w_wide = estimate_line_width_px(sample, 48.0, 10.0);
    let lines_tight = wrap_subtitle_lines(sample, 48.0, 0.0, 900.0);
    let lines_wide = wrap_subtitle_lines(sample, 48.0, 10.0, 900.0);
    let lines_zero_max = wrap_subtitle_lines("あいうえ", 32.0, 0.0, 0.0);

    println!(
        "SCENARIO3 w_tight={w_tight:.6} w_wide={w_wide:.6} lines_tight={lines_tight:?} lines_wide={lines_wide:?} zero_max={lines_zero_max:?}"
    );

    assert!(w_wide > w_tight + 150.0);
    assert!((w_tight - 1431.36).abs() < 1e-6);
    assert!((w_wide - 1731.36).abs() < 1e-6);
    assert_eq!(
        lines_tight,
        vec![
            "日本語とHAPPYな英単語の混在テロップ".to_string(),
            "を字間ありで折り返す。".to_string()
        ]
    );
    assert_eq!(
        lines_wide,
        vec![
            "日本語とHAPPYな英単語の混在".to_string(),
            "テロップを字間ありで折り返す。".to_string()
        ]
    );
    assert!(lines_wide.len() >= lines_tight.len());
    assert_eq!(lines_zero_max, vec!["あ", "い", "う", "え"]);
}
