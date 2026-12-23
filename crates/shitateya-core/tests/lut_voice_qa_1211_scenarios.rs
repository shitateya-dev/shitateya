//! 利用者シナリオ: 3D/1D LUT 色変換ファイル読み込み・適用と音声クリア化ドメインの
//! 深掘り品質・数値安全性検証（Issue #1211）。
//!
//! クロスプラットフォーム `libm` 1 ULP 差対策として、`sin`/`cos`/`powf` 等を含む浮動小数点
//! 出力の基準照合には raw `to_bits()` ハッシュを使わず `1e-5` 許容誤差比較を用いる。

use std::f64::consts::PI;

use shitateya_core::features::timeline::domain::{
    apply_cube_lut_rgba, build_voice_cleanup_ffmpeg_filters, build_voice_cleanup_filter_stages,
    builtin_studio_luts, encode_stereo_f32_pcm_to_wav_i16_bytes, parse_cube_lut, CubeLutKind,
    HumRemovalMode, ParsedCubeLut, VoiceCleanupProcessor, VoiceCleanupSpec, AUDIO_SAMPLE_RATE,
};

const NEG_ZERO_F32_BITS: u32 = (-0.0_f32).to_bits();
const NEG_ZERO_F64_BITS: u64 = (-0.0_f64).to_bits();

fn minimal_3d_rows() -> &'static str {
    "0.0 0.0 0.0\n\
     1.0 0.0 0.0\n\
     0.0 1.0 0.0\n\
     1.0 1.0 0.0\n\
     0.0 0.0 1.0\n\
     1.0 0.0 1.0\n\
     0.0 1.0 1.0\n\
     1.0 1.0 1.0\n"
}

fn minimal_3d_cube(header: &str) -> String {
    format!("{header}{}", minimal_3d_rows())
}

fn rms_f32(samples: &[f32]) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum_sq: f64 = samples.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
    (sum_sq / samples.len() as f64).sqrt()
}

fn peak_abs_f32(samples: &[f32]) -> f64 {
    samples
        .iter()
        .map(|&s| f64::from(s).abs())
        .fold(0.0_f64, f64::max)
}

#[test]
fn scenario_1_cube_header_integrity_control_chars_and_whitespace() {
    let invalid_cases: Vec<(&str, String)> = vec![
        ("empty", String::new()),
        ("whitespace_only", "   \n\t\n".to_string()),
        ("bom_only", "\u{feff}   \n".to_string()),
        ("missing_size", "TITLE \"NoSize\"\n0.0 0.0 0.0\n".to_string()),
        (
            "duplicate_3d_size",
            minimal_3d_cube("LUT_3D_SIZE 2\nLUT_3D_SIZE 2\n"),
        ),
        (
            "mixed_3d_and_1d_size",
            minimal_3d_cube("LUT_3D_SIZE 2\nLUT_1D_SIZE 2\n"),
        ),
        ("plus_signed_size", minimal_3d_cube("LUT_3D_SIZE +2\n")),
        ("3d_size_1", minimal_3d_cube("LUT_3D_SIZE 1\n")),
        ("3d_size_130", minimal_3d_cube("LUT_3D_SIZE 130\n")),
        ("1d_size_1", "LUT_1D_SIZE 1\n0 0 0\n".to_string()),
        ("1d_size_65537", "LUT_1D_SIZE 65537\n0 0 0\n".to_string()),
        (
            "duplicate_domain_min",
            minimal_3d_cube("LUT_3D_SIZE 2\nDOMAIN_MIN 0 0 0\nDOMAIN_MIN 0.1 0.1 0.1\n"),
        ),
        (
            "duplicate_domain_max",
            minimal_3d_cube("LUT_3D_SIZE 2\nDOMAIN_MAX 1 1 1\nDOMAIN_MAX 0.9 0.9 0.9\n"),
        ),
        (
            "duplicate_input_range",
            minimal_3d_cube(
                "LUT_3D_SIZE 2\nLUT_3D_INPUT_RANGE 0.0 1.0\nLUT_3D_INPUT_RANGE 0.0 1.0\n",
            ),
        ),
        (
            "mix_domain_and_input_range",
            minimal_3d_cube("LUT_3D_SIZE 2\nDOMAIN_MIN 0 0 0\nLUT_3D_INPUT_RANGE 0 1\n"),
        ),
        (
            "kind_mismatch_3d_with_1d_range",
            minimal_3d_cube("LUT_3D_SIZE 2\nLUT_1D_INPUT_RANGE 0 1\n"),
        ),
        (
            "kind_mismatch_1d_with_3d_range",
            "LUT_1D_SIZE 2\nLUT_3D_INPUT_RANGE 0 1\n0 0 0\n1 1 1\n".to_string(),
        ),
        (
            "header_after_data_domain",
            format!("LUT_3D_SIZE 2\n{}DOMAIN_MIN 0 0 0\n", minimal_3d_rows()),
        ),
        (
            "header_after_data_title",
            format!("LUT_3D_SIZE 2\n{}TITLE \"Late\"\n", minimal_3d_rows()),
        ),
        (
            "duplicate_title",
            minimal_3d_cube("TITLE \"A\"\nTITLE \"B\"\nLUT_3D_SIZE 2\n"),
        ),
        (
            "duplicate_empty_then_real_title",
            minimal_3d_cube("TITLE \"\"\nTITLE \"Real\"\nLUT_3D_SIZE 2\n"),
        ),
        (
            "title_trailing_garbage",
            minimal_3d_cube("TITLE \"Good\" junk\nLUT_3D_SIZE 2\n"),
        ),
        (
            "ctrl_nul_in_title",
            minimal_3d_cube("TITLE \"Bad\0Name\"\nLUT_3D_SIZE 2\n"),
        ),
        (
            "ctrl_bell_in_comment",
            minimal_3d_cube("# bad\x07comment\nLUT_3D_SIZE 2\n"),
        ),
        (
            "ctrl_esc_in_title",
            minimal_3d_cube("TITLE \"Bad\x1b[31m\"\nLUT_3D_SIZE 2\n"),
        ),
        (
            "ctrl_del_in_data",
            "LUT_3D_SIZE 2\n0.0\x7f 0.0 0.0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n"
                .to_string(),
        ),
        (
            "ctrl_vt_in_header",
            minimal_3d_cube("LUT_3D_SIZE 2\x0b\n"),
        ),
        (
            "ctrl_ff_in_header",
            minimal_3d_cube("LUT_3D_SIZE 2\x0c\n"),
        ),
        (
            "u2028_in_comment",
            minimal_3d_cube("# a\u{2028}b\nLUT_3D_SIZE 2\n"),
        ),
        (
            "u2029_in_title",
            minimal_3d_cube("TITLE \"a\u{2029}b\"\nLUT_3D_SIZE 2\n"),
        ),
        (
            "mid_file_bom",
            minimal_3d_cube("TITLE \"Ok\"\n\u{feff}LUT_3D_SIZE 2\n"),
        ),
        (
            "bare_cr_injection",
            minimal_3d_cube("# comment\rLUT_3D_SIZE 2\n"),
        ),
        (
            "nbsp_in_keyword",
            minimal_3d_cube("LUT_3D_SIZE\u{00a0}2\n"),
        ),
        (
            "fullwidth_space_in_data",
            "LUT_3D_SIZE 2\n0.0\u{3000}0.0\u{3000}0.0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n"
                .to_string(),
        ),
        (
            "domain_inverted",
            minimal_3d_cube("LUT_3D_SIZE 2\nDOMAIN_MIN 1 0 0\nDOMAIN_MAX 0 1 1\n"),
        ),
        (
            "domain_equal",
            minimal_3d_cube("LUT_3D_SIZE 2\nDOMAIN_MIN 0.5 0 0\nDOMAIN_MAX 0.5 1 1\n"),
        ),
        (
            "domain_too_wide",
            minimal_3d_cube("LUT_3D_SIZE 2\nDOMAIN_MIN -2e38 0 0\nDOMAIN_MAX 2e38 1 1\n"),
        ),
        (
            "domain_too_narrow",
            minimal_3d_cube("LUT_3D_SIZE 2\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1e-42 1 1\n"),
        ),
        (
            "domain_nan",
            minimal_3d_cube("LUT_3D_SIZE 2\nDOMAIN_MIN NaN 0 0\nDOMAIN_MAX 1 1 1\n"),
        ),
        (
            "domain_inf",
            minimal_3d_cube("LUT_3D_SIZE 2\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX inf 1 1\n"),
        ),
        (
            "domain_overflow_1e300",
            minimal_3d_cube("LUT_3D_SIZE 2\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1e300 1 1\n"),
        ),
        (
            "input_range_inverted",
            minimal_3d_cube("LUT_3D_SIZE 2\nLUT_3D_INPUT_RANGE 1.0 0.0\n"),
        ),
        (
            "row_nan",
            "LUT_3D_SIZE 2\nNaN 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n".to_string(),
        ),
        (
            "row_inf",
            "LUT_3D_SIZE 2\ninf 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n".to_string(),
        ),
        (
            "row_neg_inf",
            "LUT_3D_SIZE 2\n-inf 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n".to_string(),
        ),
        (
            "too_few_rows",
            "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n".to_string(),
        ),
        (
            "too_many_rows",
            format!("LUT_3D_SIZE 2\n{}0.5 0.5 0.5\n", minimal_3d_rows()),
        ),
        (
            "massive_excess_rows_early_stop",
            format!(
                "LUT_3D_SIZE 2\n{}{}",
                minimal_3d_rows(),
                "0.5 0.5 0.5\n".repeat(5_000)
            ),
        ),
    ];

    let mut failed_names = Vec::new();
    for (name, text) in &invalid_cases {
        if parse_cube_lut(text, "bad", "Fallback").is_ok() {
            failed_names.push(*name);
        }
    }
    println!(
        "SCENARIO1 invalid_checked={} accepted_bugs={} bugs={failed_names:?}",
        invalid_cases.len(),
        failed_names.len()
    );

    // Valid compatibility cases: leading BOM, CRLF, tabs, full-width space in comment and quoted TITLE
    let valid_text = "\u{feff}TITLE \"映画風\u{3000}仕上げ #1\" # 日本語\u{3000}コメント\r\n\
        LUT_3D_SIZE\t2\r\n\
        DOMAIN_MIN\t0.0\t0.0\t0.0\r\n\
        DOMAIN_MAX\t1.0\t1.0\t1.0\r\n\
        0.0\t0.0\t0.0\r\n\
        1.0\t0.0\t0.0\r\n\
        0.0\t1.0\t0.0\r\n\
        1.0\t1.0\t0.0\r\n\
        0.0\t0.0\t1.0\r\n\
        1.0\t0.0\t1.0\r\n\
        0.0\t1.0\t1.0\r\n\
        1.0\t1.0\t1.0\r\n";
    let parsed_valid = parse_cube_lut(valid_text, "ok", "Fallback")
        .expect("valid BOM + CRLF + tab + fullwidth-title/comment cube must parse");
    assert_eq!(parsed_valid.title, "映画風\u{3000}仕上げ #1");

    assert!(
        failed_names.is_empty(),
        "不正 .cube 入力が読み込みを通過しました: {failed_names:?}"
    );
}

#[test]
fn scenario_2_cube_neg_zero_direct_invalid_luts_extreme_values_and_baseline() {
    // 1. -0.0 normalization in parsed LUT
    let neg_zero_cube = "\
        TITLE \"NegZero\"\n\
        LUT_3D_SIZE 2\n\
        DOMAIN_MIN -0.0 -0.0 -0.0\n\
        DOMAIN_MAX 1.0 1.0 1.0\n\
        -0.0 -0.0 -0.0\n\
        1.0 -0.0 -0.0\n\
        -0.0 1.0 -0.0\n\
        1.0 1.0 -0.0\n\
        -0.0 -0.0 1.0\n\
        1.0 -0.0 1.0\n\
        -0.0 1.0 1.0\n\
        1.0 1.0 1.0\n";
    let parsed_nz = parse_cube_lut(neg_zero_cube, "nz", "NZ").expect("parse neg zero cube");
    let nz_domain_count = parsed_nz
        .domain_min
        .iter()
        .chain(parsed_nz.domain_max.iter())
        .filter(|v| v.to_bits() == NEG_ZERO_F32_BITS)
        .count();
    let nz_data_count = parsed_nz
        .data
        .iter()
        .filter(|v| v.to_bits() == NEG_ZERO_F32_BITS)
        .count();

    // 2. Direct invalid LUTs must never panic or corrupt pixels
    let base_rgba = vec![64_u8, 128, 192, 255, 10, 20, 30, 0, 99];
    let mut bad_direct_failures = Vec::new();

    let overflow_size_lut = ParsedCubeLut {
        id: "ov".into(),
        title: "Overflow".into(),
        kind: CubeLutKind::Lut3d,
        size: usize::MAX,
        domain_min: [0.0; 3],
        domain_max: [1.0; 3],
        data: vec![0.0; 24],
    };
    let mut px = base_rgba.clone();
    apply_cube_lut_rgba(&mut px, &overflow_size_lut, 1.0);
    if px != base_rgba {
        bad_direct_failures.push("usize_max_size");
    }

    let short_data_lut = ParsedCubeLut {
        id: "short".into(),
        title: "Short".into(),
        kind: CubeLutKind::Lut3d,
        size: 2,
        domain_min: [0.0; 3],
        domain_max: [1.0; 3],
        data: vec![0.5; 12],
    };
    let mut px = base_rgba.clone();
    apply_cube_lut_rgba(&mut px, &short_data_lut, 1.0);
    if px != base_rgba {
        bad_direct_failures.push("short_data");
    }

    // NaN / +Inf / -Inf in unused or used corner of 3D and 1D LUTs
    for (label, poison) in [
        ("nan", f32::NAN),
        ("inf", f32::INFINITY),
        ("neg_inf", f32::NEG_INFINITY),
    ] {
        let mut data_3d = vec![
            0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0, 1.0, 0.0,
            1.0, 0.0, 1.0, 1.0, 1.0, 1.0, 1.0,
        ];
        // Put poison at far corner (1,1,1)
        data_3d[21] = poison;
        let lut_3d = ParsedCubeLut {
            id: label.into(),
            title: label.into(),
            kind: CubeLutKind::Lut3d,
            size: 2,
            domain_min: [0.0; 3],
            domain_max: [1.0; 3],
            data: data_3d,
        };
        let mut px_3d = vec![0_u8, 0, 0, 255, 128, 128, 128, 255, 255, 255, 255, 255];
        let orig_3d = px_3d.clone();
        apply_cube_lut_rgba(&mut px_3d, &lut_3d, 1.0);
        if px_3d != orig_3d {
            bad_direct_failures.push(match label {
                "nan" => "3d_data_nan",
                "inf" => "3d_data_inf",
                _ => "3d_data_neg_inf",
            });
        }

        let lut_1d = ParsedCubeLut {
            id: label.into(),
            title: label.into(),
            kind: CubeLutKind::Lut1d,
            size: 2,
            domain_min: [0.0; 3],
            domain_max: [1.0; 3],
            data: vec![0.0, 0.0, 0.0, poison, 1.0, 1.0],
        };
        let mut px_1d = vec![128_u8, 128, 128, 255];
        let orig_1d = px_1d.clone();
        apply_cube_lut_rgba(&mut px_1d, &lut_1d, 1.0);
        if px_1d != orig_1d {
            bad_direct_failures.push(match label {
                "nan" => "1d_data_nan",
                "inf" => "1d_data_inf",
                _ => "1d_data_neg_inf",
            });
        }
    }

    // 3. Extreme finite ±f32::MAX table interpolation (no Inf * 0.0 = NaN blackout)
    let extreme_1d = ParsedCubeLut {
        id: "extreme1d".into(),
        title: "Extreme1D".into(),
        kind: CubeLutKind::Lut1d,
        size: 2,
        domain_min: [0.0; 3],
        domain_max: [1.0; 3],
        data: vec![
            -f32::MAX,
            f32::MAX,
            -f32::MAX,
            f32::MAX,
            -f32::MAX,
            f32::MAX,
        ],
    };
    let mut px_ext_1d = vec![0_u8, 0, 0, 255, 255, 255, 255, 255];
    apply_cube_lut_rgba(&mut px_ext_1d, &extreme_1d, 1.0);
    // At t=0: R=-MAX->0, G=+MAX->255, B=-MAX->0
    // At t=1: R=+MAX->255, G=-MAX->0, B=+MAX->255
    let ext_1d_ok = px_ext_1d == vec![0, 255, 0, 255, 255, 0, 255, 255];

    let mut ext_3d_data = vec![0.0_f32; 24];
    for b in 0..2 {
        for g in 0..2 {
            for r in 0..2 {
                let idx = (b * 4 + g * 2 + r) * 3;
                ext_3d_data[idx] = if r == 0 { -f32::MAX } else { f32::MAX };
                ext_3d_data[idx + 1] = if g == 0 { f32::MAX } else { -f32::MAX };
                ext_3d_data[idx + 2] = if b == 0 { -f32::MAX } else { f32::MAX };
            }
        }
    }
    let extreme_3d = ParsedCubeLut {
        id: "extreme3d".into(),
        title: "Extreme3D".into(),
        kind: CubeLutKind::Lut3d,
        size: 2,
        domain_min: [0.0; 3],
        domain_max: [1.0; 3],
        data: ext_3d_data,
    };
    // px = 0 -> (0, 255, 0); px = 255 -> (255, 0, 255); px = 128 -> sr=128/255 > 0.5 -> (255, 0, 255)
    let mut px_ext_3d = vec![0_u8, 0, 0, 255, 255, 255, 255, 255, 128, 128, 128, 255];
    apply_cube_lut_rgba(&mut px_ext_3d, &extreme_3d, 1.0);
    let ext_3d_ok = px_ext_3d == vec![0, 255, 0, 255, 255, 0, 255, 255, 255, 0, 255, 255];

    // Exact t = 0.5 test: domain_max = 2.0 * (128.0 / 255.0) => (128.0/255.0) / domain_max == 0.5 exact
    let half_domain = 2.0_f32 * (128.0_f32 * (1.0_f32 / 255.0_f32));
    let extreme_half_1d = ParsedCubeLut {
        id: "extreme1d_half".into(),
        title: "Extreme1DHalf".into(),
        kind: CubeLutKind::Lut1d,
        size: 2,
        domain_min: [0.0; 3],
        domain_max: [half_domain; 3],
        data: vec![
            -f32::MAX,
            f32::MAX,
            -f32::MAX,
            f32::MAX,
            -f32::MAX,
            f32::MAX,
        ],
    };
    let mut px_half_1d = vec![128_u8, 128, 128, 255];
    apply_cube_lut_rgba(&mut px_half_1d, &extreme_half_1d, 1.0);
    let ext_half_1d_ok = px_half_1d == vec![0, 0, 0, 255];

    // 4. Intensity edge cases
    let identity_lut = parse_cube_lut(&minimal_3d_cube("LUT_3D_SIZE 2\n"), "id", "ID").unwrap();
    let invert_lut = parse_cube_lut(
        "LUT_3D_SIZE 2\n\
         1 1 1\n0 1 1\n1 0 1\n0 0 1\n\
         1 1 0\n0 1 0\n1 0 0\n0 0 0\n",
        "inv",
        "Inv",
    )
    .unwrap();
    for bad_intensity in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.0, -2.0, 0.0] {
        let mut px_int = vec![32_u8, 96, 160, 255];
        apply_cube_lut_rgba(&mut px_int, &invert_lut, bad_intensity);
        assert_eq!(px_int, vec![32, 96, 160, 255], "intensity={bad_intensity}");
    }
    let mut px_over = vec![32_u8, 96, 160, 255];
    apply_cube_lut_rgba(&mut px_over, &invert_lut, 2.5);
    assert_eq!(px_over, vec![223, 159, 95, 255]);

    // Empty and odd-length RGBA buffers + alpha=0 preservation
    let mut empty_rgba: Vec<u8> = Vec::new();
    apply_cube_lut_rgba(&mut empty_rgba, &invert_lut, 1.0);
    let mut odd_rgba = vec![32_u8, 96, 160, 255, 10, 20, 30, 0, 77, 88, 99];
    apply_cube_lut_rgba(&mut odd_rgba, &invert_lut, 1.0);
    assert_eq!(odd_rgba, vec![223, 159, 95, 255, 10, 20, 30, 0, 77, 88, 99]);

    // 5. Builtin studio LUTs contain no non-finite or -0.0 values; baseline u8 check
    for studio in builtin_studio_luts() {
        assert!(studio
            .data
            .iter()
            .all(|v| v.is_finite() && v.to_bits() != NEG_ZERO_F32_BITS));
    }
    let mut px_id = vec![64_u8, 128, 192, 255];
    apply_cube_lut_rgba(&mut px_id, &identity_lut, 1.0);
    assert_eq!(px_id, vec![64, 128, 192, 255]);

    println!(
        "SCENARIO2 nz_domain={nz_domain_count} nz_data={nz_data_count} bad_direct={bad_direct_failures:?} ext_1d={px_ext_1d:?} ext_3d={px_ext_3d:?}"
    );

    assert_eq!(nz_domain_count, 0, "domain に -0.0 が残っています");
    assert_eq!(nz_data_count, 0, "data に -0.0 が残っています");
    assert!(
        bad_direct_failures.is_empty(),
        "不正な直接構築 LUT が画素を破損させました: {bad_direct_failures:?}"
    );
    assert!(ext_1d_ok, "extreme 1D LUT 補間結果異常: {px_ext_1d:?}");
    assert!(ext_3d_ok, "extreme 3D LUT 補間結果異常: {px_ext_3d:?}");
    assert!(
        ext_half_1d_ok,
        "extreme 1D t=0.5 補間結果異常: {px_half_1d:?}"
    );
}

#[test]
fn scenario_3_voice_cleanup_validation_neg_zero_and_freq_clamp() {
    let mut bad_presets_accepted = Vec::new();
    for (label, bad_id) in [
        ("empty", ""),
        ("spaces", "   "),
        ("nul", "bad\0id"),
        ("esc", "bad\x1bid"),
        ("nl", "bad\nid"),
        ("cr", "bad\rid"),
        ("del", "bad\x7fid"),
        ("u2028", "bad\u{2028}id"),
        ("u2029", "bad\u{2029}id"),
        ("bom", "\u{feff}bad"),
    ] {
        let spec = VoiceCleanupSpec {
            preset_id: bad_id.to_string(),
            ..VoiceCleanupSpec::default()
        };
        if spec.validate().is_ok() {
            bad_presets_accepted.push(label);
        }
    }
    let jp_64 = "音".repeat(64);
    assert!(VoiceCleanupSpec {
        preset_id: jp_64,
        ..VoiceCleanupSpec::default()
    }
    .validate()
    .is_ok());
    assert!(VoiceCleanupSpec {
        preset_id: "音".repeat(65),
        ..VoiceCleanupSpec::default()
    }
    .validate()
    .is_err());

    for preset in [
        "interview_indoor",
        "outdoor_wind",
        "narration_deess",
        "room_hum_50hz",
        "podcast_clarity",
    ] {
        VoiceCleanupSpec::from_preset(preset)
            .expect("preset exists")
            .validate()
            .expect("preset valid");
    }

    // -0.0 accepted by validate() as finite 0.0 equivalent
    let nz_spec = VoiceCleanupSpec {
        enabled: true,
        preset_id: "custom".to_string(),
        voice_isolation_pct: -0.0,
        rumble_cut_hz: 0,
        de_esser_reduction_db: -0.0,
        de_esser_freq_hz: 6_800,
        hum_removal_mode: HumRemovalMode::Off,
        clarity_boost_db: -0.0,
        bypassed: false,
    };
    assert!(nz_spec.validate().is_ok());

    for bad_f in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.1, 100.1] {
        assert!(VoiceCleanupSpec {
            voice_isolation_pct: bad_f,
            ..VoiceCleanupSpec::default()
        }
        .validate()
        .is_err());
    }
    for bad_f in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.1, 12.1] {
        assert!(VoiceCleanupSpec {
            de_esser_reduction_db: bad_f,
            ..VoiceCleanupSpec::default()
        }
        .validate()
        .is_err());
    }
    for bad_f in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.1, 6.1] {
        assert!(VoiceCleanupSpec {
            clarity_boost_db: bad_f,
            ..VoiceCleanupSpec::default()
        }
        .validate()
        .is_err());
    }

    // Out-of-range frequencies clamped consistently
    let oor_low = VoiceCleanupSpec {
        enabled: true,
        preset_id: "custom".to_string(),
        voice_isolation_pct: 0.0,
        rumble_cut_hz: 1,
        de_esser_reduction_db: 5.0,
        de_esser_freq_hz: 0,
        hum_removal_mode: HumRemovalMode::Off,
        clarity_boost_db: 0.0,
        bypassed: false,
    };
    let oor_low_stages = build_voice_cleanup_filter_stages(&oor_low, AUDIO_SAMPLE_RATE);
    let oor_low_ffmpeg = build_voice_cleanup_ffmpeg_filters(&oor_low);

    let oor_high = VoiceCleanupSpec {
        enabled: true,
        preset_id: "custom".to_string(),
        voice_isolation_pct: 0.0,
        rumble_cut_hz: 999_999,
        de_esser_reduction_db: 5.0,
        de_esser_freq_hz: 50_000,
        hum_removal_mode: HumRemovalMode::Off,
        clarity_boost_db: 0.0,
        bypassed: false,
    };
    let oor_high_stages = build_voice_cleanup_filter_stages(&oor_high, AUDIO_SAMPLE_RATE);
    let oor_high_ffmpeg = build_voice_cleanup_ffmpeg_filters(&oor_high);

    // At 8 kHz, Nyquist guard caps de_esser to 3840 Hz (and rumble 999_999 clamps to 220 Hz)
    let stages_8k = build_voice_cleanup_filter_stages(&oor_high, 8_000);
    let stages_8k_ok = stages_8k.len() == 2
        && stages_8k[0].frequency_hz == 220.0
        && stages_8k[1].frequency_hz == 3_840.0;

    // All sample rates from 0 to u32::MAX
    let max_spec = VoiceCleanupSpec {
        enabled: true,
        preset_id: "custom".to_string(),
        voice_isolation_pct: 100.0,
        rumble_cut_hz: 220,
        de_esser_reduction_db: 12.0,
        de_esser_freq_hz: 10_000,
        hum_removal_mode: HumRemovalMode::WestJp60Hz,
        clarity_boost_db: 6.0,
        bypassed: false,
    };
    for sr in [
        0_u32,
        1,
        7_999,
        8_000,
        44_100,
        48_000,
        96_000,
        192_000,
        10_000_000,
        u32::MAX,
    ] {
        let stages = build_voice_cleanup_filter_stages(&max_spec, sr);
        for st in &stages {
            assert!(st.frequency_hz.is_finite() && st.frequency_hz.to_bits() != NEG_ZERO_F64_BITS);
            assert!(st.q.is_finite() && st.q.to_bits() != NEG_ZERO_F64_BITS);
            assert!(st.gain_db.is_finite() && st.gain_db.to_bits() != NEG_ZERO_F64_BITS);
        }
        let _proc = VoiceCleanupProcessor::new(&max_spec, sr);
    }

    assert_eq!(
        HumRemovalMode::parse_key("off").unwrap(),
        HumRemovalMode::Off
    );
    assert_eq!(
        HumRemovalMode::parse_key("50hz_east_jp").unwrap(),
        HumRemovalMode::EastJp50Hz
    );
    assert_eq!(
        HumRemovalMode::parse_key("60hz_west_jp").unwrap(),
        HumRemovalMode::WestJp60Hz
    );
    assert!(HumRemovalMode::parse_key("120hz").is_err());

    println!(
        "SCENARIO3 bad_presets={bad_presets_accepted:?} stages_8k={stages_8k:?} low_stages={oor_low_stages:?} low_ff={oor_low_ffmpeg:?} high_stages={oor_high_stages:?} high_ff={oor_high_ffmpeg:?}"
    );

    assert!(
        bad_presets_accepted.is_empty(),
        "不正 preset_id が通過しました: {bad_presets_accepted:?}"
    );
    assert!(
        stages_8k_ok,
        "8kHz Nyquist/rumble クランプ異常: {stages_8k:?}"
    );
    assert_eq!(oor_low_stages[0].frequency_hz, 20.0);
    assert_eq!(oor_low_stages[1].frequency_hz, 4_000.0);
    assert_eq!(
        oor_low_ffmpeg,
        vec![
            "highpass=f=20:poles=2".to_string(),
            "equalizer=f=4000:t=q:w=3.6:g=-5.00".to_string(),
        ]
    );
    assert_eq!(oor_high_stages[0].frequency_hz, 220.0);
    assert_eq!(oor_high_stages[1].frequency_hz, 10_000.0);
    assert_eq!(
        oor_high_ffmpeg,
        vec![
            "highpass=f=220:poles=2".to_string(),
            "equalizer=f=10000:t=q:w=3.6:g=-5.00".to_string(),
        ]
    );
}

#[test]
fn scenario_4_voice_dsp_spike_recovery_odd_len_neg_zero_wav_and_baseline() {
    let sr = AUDIO_SAMPLE_RATE;
    let active = VoiceCleanupSpec {
        enabled: true,
        preset_id: "custom".to_string(),
        voice_isolation_pct: 60.0,
        rumble_cut_hz: 80,
        de_esser_reduction_db: 5.0,
        de_esser_freq_hz: 6_800,
        hum_removal_mode: HumRemovalMode::EastJp50Hz,
        clarity_boost_db: 3.0,
        bypassed: false,
    };

    // 1. Empty & odd-length buffers
    let mut proc = VoiceCleanupProcessor::new(&active, sr);
    let mut empty: Vec<f32> = Vec::new();
    proc.process_interleaved_stereo_in_place(&mut empty);

    let mut odd_nan = vec![f32::NAN];
    proc.process_interleaved_stereo_in_place(&mut odd_nan);
    let mut odd_inf = vec![0.2_f32, -0.2, f32::INFINITY];
    proc.process_interleaved_stereo_in_place(&mut odd_inf);
    let mut odd_nz = vec![0.2_f32, -0.2, -0.0];
    proc.process_interleaved_stereo_in_place(&mut odd_nz);

    // 2. Direct frame spike + immediate recovery check
    let mut frame_nz_or_bad = Vec::new();
    for (label, spike) in [
        ("f64_max", f64::MAX),
        ("neg_f64_max", -f64::MAX),
        ("nan", f64::NAN),
        ("inf", f64::INFINITY),
        ("neg_inf", f64::NEG_INFINITY),
        ("neg_zero", -0.0_f64),
    ] {
        let mut p = VoiceCleanupProcessor::new(&active, sr);
        let (sl, sr_out) = p.process_stereo_frame(spike, spike);
        let (nl, nr) = p.process_stereo_frame(0.3, -0.3);
        if !sl.is_finite()
            || !sr_out.is_finite()
            || !nl.is_finite()
            || !nr.is_finite()
            || sl.to_bits() == NEG_ZERO_F64_BITS
            || sr_out.to_bits() == NEG_ZERO_F64_BITS
            || nl.to_bits() == NEG_ZERO_F64_BITS
            || nr.to_bits() == NEG_ZERO_F64_BITS
            || nl.abs() > 1.0
            || nr.abs() > 1.0
        {
            frame_nz_or_bad.push((label, sl, nl));
        }
    }

    // 3. Interleaved stereo spike recovery compared against clean no-spike baseline
    let total_frames = 8_000_usize;
    let make_sine = || {
        let mut buf = Vec::with_capacity(total_frames * 2);
        for i in 0..total_frames {
            let t = i as f64 / f64::from(sr);
            let s = (0.3 * (2.0 * PI * 440.0 * t).sin()) as f32;
            buf.push(s);
            buf.push(s);
        }
        buf
    };
    let mut clean_buf = make_sine();
    let mut clean_proc = VoiceCleanupProcessor::new(&active, sr);
    clean_proc.process_interleaved_stereo_in_place(&mut clean_buf);
    let clean_tail = &clean_buf[2_000 * 2..];
    let clean_tail_rms = rms_f32(clean_tail);

    let mut spike_failures = Vec::new();
    for (label, spike) in [
        ("f32_max", f32::MAX),
        ("neg_f32_max", -f32::MAX),
        ("nan", f32::NAN),
        ("inf", f32::INFINITY),
        ("neg_inf", f32::NEG_INFINITY),
        ("neg_zero", -0.0_f32),
    ] {
        let mut buf = make_sine();
        buf[500 * 2] = spike;
        buf[500 * 2 + 1] = spike;
        let mut p = VoiceCleanupProcessor::new(&active, sr);
        p.process_interleaved_stereo_in_place(&mut buf);
        let tail = &buf[2_000 * 2..];
        let tail_rms = rms_f32(tail);
        let tail_peak = peak_abs_f32(tail);
        let any_non_finite = buf.iter().any(|s| !s.is_finite());
        let any_neg_zero = buf.iter().any(|s| s.to_bits() == NEG_ZERO_F32_BITS);
        let wav = encode_stereo_f32_pcm_to_wav_i16_bytes(&buf, sr);
        let saturated_count = wav[44..]
            .as_chunks::<2>()
            .0
            .iter()
            .filter(|c| i16::from_le_bytes(**c).unsigned_abs() >= 32_767)
            .count();
        if any_non_finite
            || any_neg_zero
            || (tail_rms - clean_tail_rms).abs() > 0.01
            || tail_peak >= 1.0
            || saturated_count > 0
        {
            spike_failures.push((
                label,
                tail_rms,
                tail_peak,
                saturated_count,
                any_non_finite,
                any_neg_zero,
            ));
        }
    }

    // 4. Extreme sample rates (no panic, finite, no -0.0)
    for test_sr in [0_u32, 8_000, 48_000, 192_000, u32::MAX] {
        let mut p = VoiceCleanupProcessor::new(&active, test_sr);
        let mut buf = vec![0.2_f32, -0.2, 0.3, -0.3, -0.0, -0.0];
        p.process_interleaved_stereo_in_place(&mut buf);
        assert!(buf
            .iter()
            .all(|s| s.is_finite() && s.to_bits() != NEG_ZERO_F32_BITS));
    }

    // 5. WAV header integrity across sample_rate=0, 48_000, u32::MAX
    let wav_zero = encode_stereo_f32_pcm_to_wav_i16_bytes(&[0.5, f32::NAN, -0.0], 0);
    let wav_max = encode_stereo_f32_pcm_to_wav_i16_bytes(&[f32::MAX, -f32::MAX], u32::MAX);
    let sr_zero = u32::from_le_bytes(wav_zero[24..28].try_into().unwrap());
    let br_zero = u32::from_le_bytes(wav_zero[28..32].try_into().unwrap());
    let ba_zero = u16::from_le_bytes(wav_zero[32..34].try_into().unwrap());
    let db_zero = u32::from_le_bytes(wav_zero[40..44].try_into().unwrap());

    let sr_max = u32::from_le_bytes(wav_max[24..28].try_into().unwrap());
    let br_max = u32::from_le_bytes(wav_max[28..32].try_into().unwrap());
    let ba_max = u16::from_le_bytes(wav_max[32..34].try_into().unwrap());

    // 6. Normal baseline output check (cross-platform 1e-5 tolerance, no raw to_bits hash!)
    let mut base_pcm = Vec::with_capacity(32 * 2);
    for i in 0..32 {
        let t = f64::from(i) / f64::from(sr);
        let s = 0.25 * (2.0 * PI * 440.0 * t).sin()
            + 0.12 * (2.0 * PI * 7_000.0 * t).sin()
            + 0.12 * (2.0 * PI * 50.0 * t).sin();
        base_pcm.push(s as f32);
        base_pcm.push((-s * 0.6) as f32);
    }
    let mut base_proc = VoiceCleanupProcessor::new(&active, sr);
    base_proc.process_interleaved_stereo_in_place(&mut base_pcm);
    let base_rms = rms_f32(&base_pcm);
    let base_first = base_pcm[0];
    let base_last = *base_pcm.last().unwrap();

    println!(
        "SCENARIO4 odd_nan={odd_nan:?} odd_inf={odd_inf:?} odd_nz_bits=0x{:08x} frame_bad={frame_nz_or_bad:?} clean_tail_rms={clean_tail_rms:.6} spike_failures={spike_failures:?} wav_zero=(sr={sr_zero},br={br_zero},ba={ba_zero},db={db_zero}) wav_max=(sr={sr_max},br={br_max},ba={ba_max}) baseline=(rms={base_rms:.8},first={base_first:.8},last={base_last:.8})",
        odd_nz[2].to_bits()
    );

    assert!(odd_nan[0].is_finite(), "奇数長末尾 NaN が残っています");
    assert!(odd_inf[2].is_finite(), "奇数長末尾 Inf が残っています");
    assert_ne!(
        odd_nz[2].to_bits(),
        NEG_ZERO_F32_BITS,
        "奇数長末尾 -0.0 が残っています"
    );
    assert!(
        frame_nz_or_bad.is_empty(),
        "直接フレームスパイク回復異常: {frame_nz_or_bad:?}"
    );
    assert!(
        spike_failures.is_empty(),
        "スパイク回復失敗: {spike_failures:?}"
    );
    assert!(sr_zero >= 1 && br_zero == sr_zero * u32::from(ba_zero) && db_zero % 4 == 0);
    assert!(sr_max >= 1 && br_max == sr_max * u32::from(ba_max));

    // Cross-platform 1e-5 tolerance check against origin/main baseline (no raw to_bits hash!)
    assert!(
        (base_rms - 0.12016136).abs() < 1e-5,
        "baseline RMS mismatch: {base_rms:.8}"
    );
    assert!(
        (f64::from(base_first) - 0.0).abs() < 1e-5,
        "baseline first mismatch: {base_first:.8}"
    );
    assert!(
        (f64::from(base_last) - (-0.08597235)).abs() < 1e-5,
        "baseline last mismatch: {base_last:.8}"
    );
}
