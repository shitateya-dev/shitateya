//! 利用者シナリオ: 字幕ドメインおよびタイムライン 3D モデル演出ドメインの
//! 境界・数値/文字列安全・後方互換 QA（Issue #1183）。
//!
//! 正本: `docs/system/scenarios/subtitles-model3d-qa-1183.md`

use shitateya_core::features::timeline::domain::model3d::{
    is_model3d_path, Model3dCameraKeyframeSpec, Model3dClipMotionPatch, Model3dClipSpec,
    Model3dEnvironmentPreset, Model3dTransformKeyframeSpec,
};
use shitateya_core::features::timeline::domain::subtitles::{
    build_subtitle_overlay_svg, build_subtitle_overlay_svg_at_ms_with_font,
    build_subtitle_overlay_svg_with_font, evaluate_typewriter_cue_visible_count,
    export_cues_to_srt, import_cues_from_srt, resolve_typewriter_visible_count_for_total,
    resolve_typewriter_visible_graphemes, split_typewriter_graphemes, SubtitleAnimation,
    SubtitleCue, SubtitleMotionPlan, SubtitleShift, SubtitleStyle, DEFAULT_SUBTITLE_FONT_WEIGHT,
};
use shitateya_core::features::timeline::domain::{EasingKind, TimelineError};

fn fnv1a_update_prime(hash: &mut u64, bytes: &[u8], prime: u64) {
    for &b in bytes {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(prime);
    }
}

fn fnv1a_f64_update(hash: &mut u64, value: f64) {
    fnv1a_update_prime(hash, &value.to_bits().to_le_bytes(), 0x0100_0000_01b3);
}

fn make_cue(id: &str, start_ms: u32, end_ms: u32, text: &str) -> SubtitleCue {
    SubtitleCue {
        id: id.to_string(),
        start_ms,
        end_ms,
        text: text.to_string(),
        style: SubtitleStyle::default(),
        karaoke: None,
    }
}

fn assert_invalid_spec<T: std::fmt::Debug>(res: Result<T, TimelineError>, label: &str) {
    match res {
        Err(TimelineError::InvalidSpec(msg)) => {
            assert!(!msg.trim().is_empty(), "{label}: エラーメッセージが空です");
        }
        other => panic!("{label}: InvalidSpec を期待しましたが {other:?}"),
    }
}

fn assert_srt_overflow_error(srt: &str, label: &str) {
    match import_cues_from_srt(srt) {
        Err(TimelineError::InvalidSpec(msg)) => {
            assert!(
                !msg.contains("end_ms must be greater than start_ms"),
                "{label}: 副次エラー end_ms <= start_ms ではなく超過エラーであること (got: {msg})"
            );
        }
        other => panic!("{label}: InvalidSpec を期待しましたが {other:?}"),
    }
}

fn contains_word_token(haystack: &str, needle: &str) -> bool {
    let lower = haystack.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut start = 0;
    while let Some(pos) = lower[start..].find(needle) {
        let abs = start + pos;
        let before_ok = abs == 0 || !bytes[abs - 1].is_ascii_alphabetic();
        let after = abs + needle.len();
        let after_ok = after >= bytes.len() || !bytes[after].is_ascii_alphabetic();
        if before_ok && after_ok {
            return true;
        }
        start = abs + 1;
    }
    false
}

fn contains_negative_zero_number(haystack: &str) -> bool {
    let bytes = haystack.as_bytes();
    let mut i = 0;
    while let Some(rel) = haystack[i..].find("-0.0") {
        let pos = i + rel;
        // Skip binary subtraction such as `(t-0.000)`.
        let is_binary_sub =
            pos > 0 && matches!(bytes[pos - 1], b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b')');
        if !is_binary_sub {
            let mut end = pos + 4;
            let mut all_zero = true;
            while end < bytes.len() && bytes[end].is_ascii_digit() {
                if bytes[end] != b'0' {
                    all_zero = false;
                }
                end += 1;
            }
            if all_zero {
                return true;
            }
        }
        i = pos + 1;
    }
    false
}

fn assert_no_bad_svg_tokens(svg: &str, label: &str) {
    assert!(
        svg.starts_with("<svg ") && svg.ends_with("</svg>"),
        "{label}: SVG 枠が不正です"
    );
    assert!(
        !contains_word_token(svg, "nan"),
        "{label}: SVG に NaN トークンが含まれています: {svg}"
    );
    assert!(
        !contains_word_token(svg, "inf"),
        "{label}: SVG に Inf トークンが含まれています: {svg}"
    );
    assert!(
        !contains_negative_zero_number(svg),
        "{label}: SVG に -0.0 数値が含まれています: {svg}"
    );
    assert!(
        !svg.contains(r#"font-family=", "#),
        "{label}: font-family が先頭カンマになっています: {svg}"
    );
    for ch in svg.chars() {
        let code = ch as u32;
        let bad = matches!(code, 0x00..=0x08 | 0x0b | 0x0c | 0x0e..=0x1f | 0x7f | 0x80..=0x9f)
            || matches!(ch, '\u{feff}' | '\u{2028}' | '\u{2029}');
        assert!(!bad, "{label}: SVG に禁止文字 U+{code:04X} が残っています");
    }
}

fn assert_vec3_close(actual: [f64; 3], expected: [f64; 3], eps: f64, label: &str) {
    for i in 0..3 {
        assert!(
            (actual[i] - expected[i]).abs() <= eps,
            "{label}[{i}]: expected={}, actual={}",
            expected[i],
            actual[i]
        );
    }
}

#[test]
fn s1_subtitle_style_and_cue_hygiene_colors_bounds_and_serde() {
    // 1. 正常系・複数行互換・境界値・3/6 桁色・ASCII ' ' 前後空白
    let valid_multiline = SubtitleCue {
        id: "cue_valid_01".to_string(),
        start_ms: 0,
        end_ms: 2_000,
        text: "一行目 Hello🎬\r\n二行目\t全角\u{3000}空白\n三行目".to_string(),
        style: SubtitleStyle {
            font_family: "Noto Sans JP".to_string(),
            font_size: 8,
            font_weight: 100,
            color_hex: " #fff ".to_string(),
            outline_color_hex: "0x12ab34".to_string(),
            outline_width: -0.0,
            background_hex: "0XABCDEF".to_string(),
            background_opacity: -0.0,
            offset_x: -1.0,
            offset_y: 1.0,
            letter_spacing: -10.0,
            animation: SubtitleAnimation::Typewriter,
            typewriter_reveal_ms: Some(1),
            ..SubtitleStyle::default()
        },
        karaoke: None,
    };
    valid_multiline
        .validate()
        .expect("下限境界・-0.0・複数行互換は受理されること");

    for ok_color in ["#fff", "fff", "0xfff", "0Xfff", "abcdef", " #ABCDEF "] {
        let s = SubtitleStyle {
            color_hex: ok_color.to_string(),
            ..SubtitleStyle::default()
        };
        s.validate()
            .unwrap_or_else(|e| panic!("有効色 {ok_color:?} が拒否されました: {e:?}"));
    }

    let valid_upper = SubtitleCue {
        id: "cue_valid_02".to_string(),
        start_ms: 100,
        end_ms: 2_100,
        text: "上限境界".to_string(),
        style: SubtitleStyle {
            font_family: "Hiragino Kaku Gothic ProN".to_string(),
            font_size: 240,
            font_weight: 900,
            color_hex: "abcdef".to_string(),
            outline_color_hex: "#000000".to_string(),
            outline_width: 24.0,
            background_hex: "#123".to_string(),
            background_opacity: 1.0,
            offset_x: 1.0,
            offset_y: -1.0,
            letter_spacing: 50.0,
            animation: SubtitleAnimation::Typewriter,
            typewriter_reveal_ms: Some(2_000),
            ..SubtitleStyle::default()
        },
        karaoke: None,
    };
    valid_upper.validate().expect("上限境界は受理されること");

    // 2. font_family / id の前後・内部 禁止文字（trim() 先行罠を含む）
    let bad_single_line = [
        "",
        "   ",
        "a\0b",
        "\nSans",
        "Sans\n",
        "\rSans",
        "Sans\r",
        "\tSans",
        "Sans\t",
        "a\x07b",
        "\x0bSans",
        "Sans\x0c",
        "a\x1bb",
        "a\x7fb",
        "\u{85}Sans",
        "Sans\u{85}",
        "\u{2028}Sans",
        "Sans\u{2028}",
        "\u{2029}Sans",
        "Sans\u{2029}",
        "\u{feff}Sans",
        "Sans\u{feff}",
    ];
    for bad in bad_single_line {
        let s = SubtitleStyle {
            font_family: bad.to_string(),
            ..SubtitleStyle::default()
        };
        assert_invalid_spec(s.validate(), &format!("font_family={bad:?}"));

        let cue = make_cue(bad, 0, 1_000, "本文");
        assert_invalid_spec(cue.validate(), &format!("cue.id={bad:?}"));
    }

    // 3. text の非改行/非タブ制御文字・\u{2028}/\u{2029}/\u{feff} 拒否（前後・内部双方）
    let bad_texts = [
        "",
        "   \r\n\t\u{3000} ",
        "a\0b",
        "a\x07b",
        "\x0b字幕",
        "字幕\x0c",
        "a\x1bb",
        "a\x7fb",
        "\u{85}字幕",
        "字幕\u{85}",
        "\u{2028}字幕",
        "字幕\u{2028}",
        "\u{2029}字幕",
        "字幕\u{2029}",
        "\u{feff}字幕",
        "字幕\u{feff}",
    ];
    for bad in bad_texts {
        let cue = make_cue("t_bad", 0, 1_000, bad);
        assert_invalid_spec(cue.validate(), &format!("cue.text={bad:?}"));
    }

    // 不可視テキストのみでは typewriter アニメーション有効とみなさない（karaoke: None 前提）
    for invisible in [
        "\u{feff}",
        "\u{2028}\u{2029}",
        "\0\x07\u{85}",
        " \t\r\n\u{3000} ",
    ] {
        let mut cue = make_cue("tw_inv", 0, 1_000, invisible);
        cue.style.animation = SubtitleAnimation::Typewriter;
        assert!(
            !cue.has_animated_typewriter(),
            "不可視テキスト {invisible:?} で has_animated_typewriter が true にならないこと"
        );
    }

    // 4. 色コード検証（trim() 先行罠・空/単体/重複接頭辞・桁不正含む）
    let bad_colors = [
        "",
        "   ",
        "#",
        "0x",
        "0X",
        "red",
        "#12",
        "0x12345",
        "#12345",
        "#12345678",
        "###ff0000",
        "##ffffff",
        "0x0x00ff00",
        "#gggggg",
        "\0#ffffff",
        "\n#ffffff",
        "#ffffff\n",
        "\t#ffffff",
        "#ffffff\t",
        "\x0b#ffffff",
        "#ffffff\u{85}",
        "#ffffff\u{feff}",
        "\u{feff}#ffffff",
        "#ffffff\u{2028}",
        "\u{2029}#ffffff",
        "\u{3000}#ffffff",
        "#ffffff\u{3000}",
    ];
    for bad in bad_colors {
        let s1 = SubtitleStyle {
            color_hex: bad.to_string(),
            ..SubtitleStyle::default()
        };
        assert_invalid_spec(s1.validate(), &format!("color_hex={bad:?}"));

        let s2 = SubtitleStyle {
            outline_color_hex: bad.to_string(),
            ..SubtitleStyle::default()
        };
        assert_invalid_spec(s2.validate(), &format!("outline_color_hex={bad:?}"));

        let s3 = SubtitleStyle {
            background_hex: bad.to_string(),
            ..SubtitleStyle::default()
        };
        assert_invalid_spec(s3.validate(), &format!("background_hex={bad:?}"));
    }

    // 5. 数値境界・非有限値・ゼロ尺・時刻逆転・非 Typewriter 時 reveal_ms 契約
    for bad_size in [0, 7, 241] {
        let s = SubtitleStyle {
            font_size: bad_size,
            ..SubtitleStyle::default()
        };
        assert_invalid_spec(s.validate(), &format!("font_size={bad_size}"));
    }
    for bad_w in [0, 99, 901] {
        let s = SubtitleStyle {
            font_weight: bad_w,
            ..SubtitleStyle::default()
        };
        assert_invalid_spec(s.validate(), &format!("font_weight={bad_w}"));
    }
    for bad in [-0.1, 24.1, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let s = SubtitleStyle {
            outline_width: bad,
            ..SubtitleStyle::default()
        };
        assert_invalid_spec(s.validate(), &format!("outline_width={bad}"));
    }
    for bad in [-0.01, 1.01, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let s = SubtitleStyle {
            background_opacity: bad,
            ..SubtitleStyle::default()
        };
        assert_invalid_spec(s.validate(), &format!("background_opacity={bad}"));
    }
    for bad in [-1.01, 1.01, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let sx = SubtitleStyle {
            offset_x: bad,
            ..SubtitleStyle::default()
        };
        assert_invalid_spec(sx.validate(), &format!("offset_x={bad}"));

        let sy = SubtitleStyle {
            offset_y: bad,
            ..SubtitleStyle::default()
        };
        assert_invalid_spec(sy.validate(), &format!("offset_y={bad}"));
    }
    for bad in [-10.1, 50.1, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let s = SubtitleStyle {
            letter_spacing: bad,
            ..SubtitleStyle::default()
        };
        assert_invalid_spec(s.validate(), &format!("letter_spacing={bad}"));
    }
    for anim in [SubtitleAnimation::None, SubtitleAnimation::Typewriter] {
        let mut reveal_zero = make_cue("tw0", 0, 1_000, "テスト");
        reveal_zero.style.animation = anim;
        reveal_zero.style.typewriter_reveal_ms = Some(0);
        assert_invalid_spec(
            reveal_zero.validate(),
            &format!("reveal_ms=0 anim={anim:?}"),
        );
    }
    let mut reveal_over_tw = make_cue("tw_over", 0, 1_000, "テスト");
    reveal_over_tw.style.animation = SubtitleAnimation::Typewriter;
    reveal_over_tw.style.typewriter_reveal_ms = Some(1_001);
    assert_invalid_spec(reveal_over_tw.validate(), "Typewriter reveal_ms > duration");

    let mut reveal_over_non_tw = make_cue("fade_over", 0, 1_000, "テスト");
    reveal_over_non_tw.style.animation = SubtitleAnimation::Fade;
    reveal_over_non_tw.style.typewriter_reveal_ms = Some(5_000);
    reveal_over_non_tw
        .validate()
        .expect("非 Typewriter 時の reveal_ms >= 1 超過は既存契約どおり受理されること");

    assert_invalid_spec(
        make_cue("zero_dur", 500, 500, "テスト").validate(),
        "zero duration",
    );
    assert_invalid_spec(
        make_cue("rev_dur", 600, 500, "テスト").validate(),
        "reversed duration",
    );

    // 6. 旧形式 JSON 互換（style 欠落・font_weight 等欠落）& serde ラウンドトリップ
    let legacy_style_json = r##"{
        "font_family": "Sans",
        "font_size": 42,
        "color_hex": "#ffffff",
        "outline_color_hex": "#000000",
        "outline_width": 2.0,
        "background_hex": "#000000",
        "background_opacity": 0.45,
        "position": "bottom",
        "offset_x": 0.0,
        "offset_y": 0.0,
        "animation": "none"
    }"##;
    let legacy_style: SubtitleStyle =
        serde_json::from_str(legacy_style_json).expect("legacy style deserialize");
    assert_eq!(legacy_style.font_weight, DEFAULT_SUBTITLE_FONT_WEIGHT);
    assert_eq!(legacy_style.letter_spacing, 0.0);
    assert_eq!(legacy_style.typewriter_reveal_ms, None);
    legacy_style.validate().expect("legacy style valid");

    let legacy_cue_json = r#"{"id":"legacy_1","start_ms":0,"end_ms":1000,"text":"旧形式字幕"}"#;
    let legacy_cue: SubtitleCue =
        serde_json::from_str(legacy_cue_json).expect("legacy cue deserialize");
    assert_eq!(legacy_cue.style, SubtitleStyle::default());
    assert_eq!(legacy_cue.karaoke, None);
    legacy_cue.validate().expect("legacy cue valid");

    let encoded = serde_json::to_string(&valid_multiline).expect("serialize");
    let decoded: SubtitleCue = serde_json::from_str(&encoded).expect("deserialize");
    assert_eq!(decoded, valid_multiline);
}

#[test]
fn s2_subtitle_srt_hygiene_overflow_determinism_and_roundtrip() {
    // 1. 先頭 BOM / CRLF / 小数秒 1-2 桁 / 空白区切り行（半角・タブ・全角）
    let srt = "\u{feff}1\r\n00:00:02.5 --> 00:00:04.25\r\n後発キュー\r\n\u{3000}\r\n2\r\n00:00:00,500 --> 00:00:02,000\r\n先発一行目\r\n先発二行目\r\n\t \r\n";
    let parsed = import_cues_from_srt(srt).expect("valid SRT parses");
    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].start_ms, 500);
    assert_eq!(parsed[0].end_ms, 2_000);
    assert_eq!(parsed[0].text, "先発一行目\n先発二行目");
    assert_eq!(parsed[1].start_ms, 2_500);
    assert_eq!(parsed[1].end_ms, 4_250);
    assert_ne!(parsed[0].id, parsed[1].id, "ID に重複が無いこと");

    // 2. export_cues_to_srt の除去→改行化→trim 順序、連番 1 から連続、全件空 ""
    let dirty_cues = [
        make_cue(
            "d1",
            1_000,
            2_000,
            "\u{feff}前\0中\x07\x0b\x0c\x7f\u{85}後\u{2028}二行\u{2029}三行",
        ),
        make_cue(
            "d_empty",
            2_000,
            3_000,
            "  \u{feff}\0\x0b\r\n\t\u{3000}\u{2028} ",
        ),
        make_cue("d2", 500, 1_000, "正常\r\n   \r\n二行目"),
    ];
    let exported = export_cues_to_srt(&dirty_cues);
    assert!(!exported.contains([
        '\0', '\x07', '\x0b', '\x0c', '\x7f', '\u{85}', '\u{feff}', '\u{2028}', '\u{2029}'
    ]));
    assert!(exported.starts_with("1\n00:00:00,500 --> 00:00:01,000\n"));
    assert!(exported.contains("\n\n2\n00:00:01,000 --> 00:00:02,000\n"));
    let reimported = import_cues_from_srt(&exported).expect("sanitized SRT reimports cleanly");
    assert_eq!(reimported.len(), 2, "空本文キューが出力されないこと");
    assert_eq!(reimported[0].text, "正常\n二行目");
    assert_eq!(reimported[1].text, "前中後\n二行\n三行");

    let all_empty_export = export_cues_to_srt(&[make_cue("e", 0, 1_000, "\u{feff}\0 \u{3000}")]);
    assert_eq!(all_empty_export, "", "全件空なら空文字を返すこと");

    // 逆転時刻は書き出し側で改変されず、再読込で拒否される
    let rev_export = export_cues_to_srt(&[make_cue("rev", 2_000, 1_000, "逆転")]);
    assert!(rev_export.contains("00:00:02,000 --> 00:00:01,000"));
    assert_invalid_spec(import_cues_from_srt(&rev_export), "reimport reversed");

    // 3. 同一時刻の決定論的安定順
    let tied = [
        make_cue("t1", 1_000, 2_000, "最初"),
        make_cue("t2", 1_000, 2_000, "次"),
    ];
    let exp_a = export_cues_to_srt(&tied);
    let exp_b = export_cues_to_srt(&tied);
    assert_eq!(exp_a, exp_b);
    assert!(exp_a.find("最初").expect("first") < exp_a.find("次").expect("second"));

    // 4. オーバーフロー（副次エラー防止）・符号付き・raw 行禁止文字拒否
    for (label, bad_srt) in [
        (
            "millis_carry_overflow",
            "1\n00:00:00,000 --> 1193:02:47,296\n字幕\n",
        ),
        (
            "hours_mul_overflow",
            "1\n00:00:00,000 --> 1194:00:00,000\n字幕\n",
        ),
        (
            "end_only_saturation",
            "1\n1193:02:47,294 --> 1193:02:47,296\n字幕\n",
        ),
    ] {
        assert_srt_overflow_error(bad_srt, label);
    }
    for (label, bad_srt) in [
        ("plus_sign", "1\n+00:00:01,000 --> 00:00:02,000\n字幕\n"),
        ("reversed", "1\n00:00:02,000 --> 00:00:01,000\n字幕\n"),
        ("zero_dur", "1\n00:00:01,000 --> 00:00:01,000\n字幕\n"),
        (
            "index_bom",
            "1\u{feff}\n00:00:00,000 --> 00:00:01,000\n字幕\n",
        ),
        ("index_ctrl", "1\x07\n00:00:00,000 --> 00:00:01,000\n字幕\n"),
        (
            "ts_trailing_ctrl",
            "1\n00:00:00,000 --> 00:00:01,000\x0b\n字幕\n",
        ),
        ("nul_text", "1\n00:00:00,000 --> 00:00:01,000\n字幕\0破壊\n"),
        (
            "esc_text",
            "1\n00:00:00,000 --> 00:00:01,000\n字幕\x1b破壊\n",
        ),
        (
            "nel_sep",
            "1\n00:00:00,000 --> 00:00:01,000\nA\n\u{85}\n2\n00:00:01,000 --> 00:00:02,000\nB\n",
        ),
        (
            "ls_sep",
            "1\n00:00:00,000 --> 00:00:01,000\nA\n\u{2028}\n2\n00:00:01,000 --> 00:00:02,000\nB\n",
        ),
        (
            "ps_text",
            "1\n00:00:00,000 --> 00:00:01,000\n字幕\u{2029}破壊\n",
        ),
        (
            "text_leading_bom",
            "1\n00:00:00,000 --> 00:00:01,000\n\u{feff}字幕\n",
        ),
        (
            "text_trailing_bom",
            "1\n00:00:00,000 --> 00:00:01,000\n字幕\u{feff}\n",
        ),
        (
            "bom_only_sep",
            "1\n00:00:00,000 --> 00:00:01,000\nA\n\u{feff}\n2\n00:00:01,000 --> 00:00:02,000\nB\n",
        ),
    ] {
        assert_invalid_spec(import_cues_from_srt(bad_srt), label);
    }

    // 5. u32::MAX 境界有効時刻
    let max_ok = import_cues_from_srt("1\n1193:02:47,294 --> 1193:02:47,295\n境界\n")
        .expect("u32::MAX 境界は受理されること");
    assert_eq!(max_ok[0].start_ms, u32::MAX - 1);
    assert_eq!(max_ok[0].end_ms, u32::MAX);
}

#[test]
fn s3_subtitle_motion_svg_and_typewriter_safety_and_baseline() {
    // 1. negative start_sec / shift.duration_sec < 0.0005 / -0.0 / -1e-6
    let neg_plan = SubtitleMotionPlan {
        start_sec: -5.0,
        duration_sec: 1.0,
        fade_in_sec: 0.0,
        fade_out_sec: 0.0,
        shift: SubtitleShift::SlideUp {
            distance_px: -1e-6,
            duration_sec: 0.5,
        },
    };
    let expr = neg_plan.ffmpeg_offset_y_expr();
    assert!(
        !expr.contains("t--"),
        "負の開始時刻が t-- にならないこと: {expr}"
    );
    assert!(
        expr.contains("t-0.000"),
        "負の開始時刻は 0.000 にクランプされること: {expr}"
    );
    assert!(
        !contains_negative_zero_number(&expr),
        "微小負 distance が -0.0000 にならないこと: {expr}"
    );

    let div_zero_slide = SubtitleMotionPlan {
        start_sec: 0.0,
        duration_sec: 1.0,
        fade_in_sec: 0.0,
        fade_out_sec: 0.0,
        shift: SubtitleShift::SlideUp {
            distance_px: 20.0,
            duration_sec: 0.0004,
        },
    };
    assert_eq!(
        div_zero_slide.ffmpeg_offset_y_expr(),
        "0",
        "duration_sec < 0.0005 で /0.000 を出さないこと"
    );

    let div_zero_pop = SubtitleMotionPlan {
        start_sec: -0.0,
        duration_sec: 1.0,
        fade_in_sec: 0.0,
        fade_out_sec: 0.0,
        shift: SubtitleShift::Pop {
            height_px: -0.0,
            duration_sec: 0.0004,
        },
    };
    assert_eq!(
        div_zero_pop.ffmpeg_offset_y_expr(),
        "0",
        "Pop でも duration_sec < 0.0005 で /0.000 を出さないこと"
    );

    let neg_zero_pop = SubtitleMotionPlan {
        start_sec: -0.0,
        duration_sec: 1.0,
        fade_in_sec: 0.0,
        fade_out_sec: 0.0,
        shift: SubtitleShift::Pop {
            height_px: -1e-6,
            duration_sec: 0.5,
        },
    };
    let pop_expr = neg_zero_pop.ffmpeg_offset_y_expr();
    assert!(
        !contains_negative_zero_number(&pop_expr),
        "Pop の -0.000/-0.0000 が正規化されること: {pop_expr}"
    );

    // 2. 極小フェードで d=0.000 を出さない
    let tiny_fade = SubtitleMotionPlan {
        start_sec: 0.0,
        duration_sec: 1.0,
        fade_in_sec: 0.0001,
        fade_out_sec: 0.0004,
        shift: SubtitleShift::Still,
    };
    assert!(tiny_fade.ffmpeg_alpha_filters().is_empty());

    // 3. 通常有限ベースライン完全一致（Issue #1102 ハッシュ不変・同一 prime 0x1000_0000_01b3）
    const ISSUE_1102_FNV_PRIME: u64 = 0x1000_0000_01b3;
    let baseline_plans = [
        SubtitleMotionPlan {
            start_sec: 1.0,
            duration_sec: 2.0,
            fade_in_sec: 0.25,
            fade_out_sec: 0.3,
            shift: SubtitleShift::Still,
        },
        SubtitleMotionPlan {
            start_sec: 0.5,
            duration_sec: 1.5,
            fade_in_sec: 0.2,
            fade_out_sec: 0.0,
            shift: SubtitleShift::SlideUp {
                distance_px: 28.0,
                duration_sec: 0.4,
            },
        },
        SubtitleMotionPlan {
            start_sec: 2.0,
            duration_sec: 1.8,
            fade_in_sec: 0.15,
            fade_out_sec: 0.0,
            shift: SubtitleShift::Pop {
                height_px: 20.0,
                duration_sec: 0.35,
            },
        },
    ];
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for plan in &baseline_plans {
        fnv1a_update_prime(
            &mut hash,
            plan.ffmpeg_offset_y_expr().as_bytes(),
            ISSUE_1102_FNV_PRIME,
        );
        for f in plan.ffmpeg_alpha_filters() {
            fnv1a_update_prime(&mut hash, f.as_bytes(), ISSUE_1102_FNV_PRIME);
        }
        for t_ms in [0, 500, 750, 1_200, 2_200, 3_500] {
            let m = plan.at(t_ms);
            fnv1a_update_prime(
                &mut hash,
                &m.offset_y_px.to_bits().to_le_bytes(),
                ISSUE_1102_FNV_PRIME,
            );
            fnv1a_update_prime(
                &mut hash,
                &m.opacity.to_bits().to_le_bytes(),
                ISSUE_1102_FNV_PRIME,
            );
            fnv1a_update_prime(
                &mut hash,
                &m.overlay_offset_y().to_le_bytes(),
                ISSUE_1102_FNV_PRIME,
            );
        }
    }
    assert_eq!(
        hash, 0x07d7_114b_b004_05ac,
        "SubtitleMotionPlan ベースラインが一致すること"
    );

    // 4. SVG 全 3 入口（Typewriter <tspan> 分割経路・禁止文字のみ font_family・単語/数値境界検査）
    let mut dirty_svg_cue = make_cue(
        "svg_dirty",
        0,
        1_000,
        "info banana 前\0\x07\x0b\x0c\x1b\x7f\u{85}\u{2028}\u{2029}\u{feff}後",
    );
    dirty_svg_cue.style.font_family = "\0\x1b\u{feff}".to_string();
    dirty_svg_cue.style.font_size = 0;
    dirty_svg_cue.style.offset_x = -0.0;
    dirty_svg_cue.style.offset_y = -0.0;
    dirty_svg_cue.style.outline_width = -0.0;
    dirty_svg_cue.style.background_opacity = -0.0;
    dirty_svg_cue.style.letter_spacing = -0.0;
    dirty_svg_cue.style.animation = SubtitleAnimation::Typewriter;

    assert_no_bad_svg_tokens(
        &build_subtitle_overlay_svg(&dirty_svg_cue, 0, 0),
        "svg 0x0 dirty",
    );
    assert_no_bad_svg_tokens(
        &build_subtitle_overlay_svg_with_font(
            &dirty_svg_cue,
            640,
            360,
            "\0Bad\u{85}\u{2028}\u{feff}",
            700,
        ),
        "svg_with_font dirty",
    );
    let tw_svg = build_subtitle_overlay_svg_at_ms_with_font(
        &dirty_svg_cue,
        200,
        640,
        360,
        "\0Bad\u{2029}\u{feff}",
        700,
    );
    assert_no_bad_svg_tokens(&tw_svg, "svg_at_ms dirty typewriter");
    assert!(
        tw_svg.contains(r#"fill-opacity="0""#),
        "Typewriter 分割 <tspan> 経路を通ること"
    );

    // 非有限数値（NaN / ±Infinity）を SVG 全 3 入口へ直接渡しても不正トークンが出ないこと
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let mut nf_cue = make_cue("svg_nf", 0, 1_000, "非有限テスト");
        nf_cue.style.offset_x = bad;
        nf_cue.style.offset_y = bad;
        nf_cue.style.outline_width = bad;
        nf_cue.style.background_opacity = bad;
        nf_cue.style.letter_spacing = bad;
        nf_cue.style.animation = SubtitleAnimation::Typewriter;

        assert_no_bad_svg_tokens(
            &build_subtitle_overlay_svg(&nf_cue, 1280, 720),
            &format!("svg non-finite {bad}"),
        );
        assert_no_bad_svg_tokens(
            &build_subtitle_overlay_svg_with_font(&nf_cue, 1280, 720, "Sans", 700),
            &format!("svg_with_font non-finite {bad}"),
        );
        let nf_tw_svg =
            build_subtitle_overlay_svg_at_ms_with_font(&nf_cue, 200, 1280, 720, "Sans", 700);
        assert_no_bad_svg_tokens(&nf_tw_svg, &format!("svg_at_ms_with_font non-finite {bad}"));
        assert!(
            nf_tw_svg.contains(r#"fill-opacity="0""#),
            "非有限値でも Typewriter 分割 <tspan> 経路を通ること"
        );
    }

    // 通常の負の字間 (-0.02 等) は誤検知されないこと
    let mut neg_ls_cue = make_cue("neg_ls", 0, 1_000, "info");
    neg_ls_cue.style.letter_spacing = -0.02;
    let neg_ls_svg = build_subtitle_overlay_svg(&neg_ls_cue, 1280, 720);
    assert_no_bad_svg_tokens(&neg_ls_svg, "neg_ls valid");

    // 5. 未検証不正色のフォールバックと有効色保持（#FFF 大文字維持含む）
    let mut bad_color = make_cue("bad_col", 0, 1_000, "色確認");
    bad_color.style.outline_width = 2.0;
    bad_color.style.background_opacity = 0.6;
    bad_color.style.color_hex = "\u{3000}#ff0000".to_string();
    bad_color.style.outline_color_hex = "0x0x00ff00".to_string();
    bad_color.style.background_hex = "#123456\u{2028}".to_string();
    let bad_svg = build_subtitle_overlay_svg(&bad_color, 1280, 720);
    assert_no_bad_svg_tokens(&bad_svg, "bad_color svg");
    assert!(bad_svg.contains(r##"fill="#ffffff""##));
    assert!(bad_svg.contains(r##"stroke="#000000""##));
    assert!(bad_svg.contains(r##"fill="#000000""##));

    let mut short_color = make_cue("short_col", 0, 1_000, "色確認");
    short_color.style.outline_width = 2.0;
    short_color.style.background_opacity = 0.6;
    short_color.style.color_hex = "#f0a".to_string();
    short_color.style.outline_color_hex = "0X12ab34".to_string();
    short_color.style.background_hex = "#FFF".to_string();
    let short_svg = build_subtitle_overlay_svg(&short_color, 1280, 720);
    assert!(short_svg.contains(r##"fill="#ff00aa""##));
    assert!(short_svg.contains(r##"stroke="#12ab34""##));
    assert!(short_svg.contains(r##"fill="#FFFFFF""##));

    // 6. グラフェム・resolve_typewriter_visible_graphemes・ゼロ尺・逆転・font_size=0・u128
    assert!(split_typewriter_graphemes("").is_empty());
    assert_eq!(split_typewriter_graphemes("\u{200D}"), vec!["\u{200D}"]);
    assert_eq!(split_typewriter_graphemes("a\u{200D}"), vec!["a\u{200D}"]);
    assert_eq!(split_typewriter_graphemes("🇯🇵🇺"), vec!["🇯🇵", "🇺"]);
    assert_eq!(
        split_typewriter_graphemes("か\u{3099}👍🏽👨‍👩‍👧🇯🇵🇺🇸"),
        vec!["か\u{3099}", "👍🏽", "👨‍👩‍👧", "🇯🇵", "🇺🇸"]
    );
    assert_eq!(
        resolve_typewriter_visible_graphemes("  \r\n  ", 0, 1_000, None),
        0
    );
    assert_eq!(
        resolve_typewriter_visible_graphemes("あいうえお", 1_000, 0, Some(0)),
        5
    );

    let mut tw_cue = make_cue("tw_nf", 200, 100, "テスト字幕");
    tw_cue.style.font_size = 0;
    tw_cue.style.letter_spacing = f64::NAN;
    let vis = evaluate_typewriter_cue_visible_count(&tw_cue, 100, 0, 0);
    assert!((1..=5).contains(&vis));

    let total = (1usize << 40) + 1;
    let expected =
        1 + (((u128::from(u32::MAX - 1)) * ((total - 1) as u128)) / u128::from(u32::MAX)) as usize;
    assert_eq!(
        resolve_typewriter_visible_count_for_total(total, u32::MAX - 1, u32::MAX, Some(u32::MAX)),
        expected
    );
}

#[test]
fn s4_model3d_string_hygiene_paths_presets_and_colors() {
    // 1. is_model3d_path（' ' / '\t' 前後のみ許容、その他制御・区切り・BOM・\u{3000} 拒否）
    for ok in [
        "hero.glb",
        "/dir/a.GLTF",
        "C:\\models\\x.obj",
        "  hero.OBJ\t",
        "m.stl",
    ] {
        assert!(is_model3d_path(ok), "有効パスが受理されること: {ok:?}");
    }
    for bad in [
        "",
        "   ",
        "glb",
        ".glb",
        "model.glb.png",
        "model.glb/",
        "hero\0.glb",
        "hero.glb\n",
        "\nhero.glb",
        "hero\r.glb",
        "he\tro.glb",
        "hero\x0b.glb",
        "hero\x0c.glb",
        "hero\u{85}.glb",
        "hero\x1b.glb",
        "hero.glb\u{2028}",
        "\u{2029}hero.glb",
        "\u{feff}hero.glb",
        "hero.glb\u{feff}",
        "\u{3000}hero.glb",
        "hero.glb\u{3000}",
    ] {
        assert!(!is_model3d_path(bad), "不正パスが拒否されること: {bad:?}");
    }

    // 2. Model3dEnvironmentPreset::from_str_key（' ' / '\t' 前後のみ許容）
    for (key, expected) in [
        ("none", Model3dEnvironmentPreset::None),
        ("off", Model3dEnvironmentPreset::None),
        ("studio_softbox", Model3dEnvironmentPreset::StudioSoftbox),
        ("\t SOFTBOX \t", Model3dEnvironmentPreset::StudioSoftbox),
        ("warm_sunset", Model3dEnvironmentPreset::WarmSunset),
        ("sunset", Model3dEnvironmentPreset::WarmSunset),
        ("cyber_neon", Model3dEnvironmentPreset::CyberNeon),
        ("neon", Model3dEnvironmentPreset::CyberNeon),
        (
            "natural_daylight",
            Model3dEnvironmentPreset::NaturalDaylight,
        ),
        ("daylight", Model3dEnvironmentPreset::NaturalDaylight),
    ] {
        assert_eq!(
            Model3dEnvironmentPreset::from_str_key(key),
            Some(expected),
            "key={key:?}"
        );
    }
    for bad in [
        "",
        "unknown",
        "softbox\0",
        "softbox\n",
        "\nsoftbox",
        "softbox\r",
        "soft\tbox",
        "softbox\x0b",
        "softbox\x0c",
        "softbox\u{85}",
        "softbox\u{2028}",
        "\u{2029}softbox",
        "\u{feff}softbox",
        "\u{3000}softbox",
        "softbox\u{3000}",
    ] {
        assert_eq!(
            Model3dEnvironmentPreset::from_str_key(bad),
            None,
            "bad key={bad:?}"
        );
    }

    // 3. key_light_color_hex / base_color_hex（ASCII ' ' 前後のみ、#RRGGBB/#RRGGBBAA のみ）
    for ok in ["#ffffff", "#12ab34", "#12ab34ff", " #ABCDEF "] {
        let spec = Model3dClipSpec {
            key_light_color_hex: ok.to_string(),
            base_color_hex: ok.to_string(),
            ..Model3dClipSpec::default()
        };
        spec.validate()
            .unwrap_or_else(|e| panic!("色 {ok:?} が拒否されました: {e:?}"));
    }
    for bad in [
        "",
        "ffffff",
        "#fff",
        "0x112233",
        "#12345",
        "#1234567",
        "#gggggg",
        "##ffffff",
        "#ffffff\0",
        "#ffffff\n",
        "\n#ffffff",
        "#ffffff\t",
        "\t#ffffff",
        "#ffffff\u{85}",
        "#ffffff\u{2028}",
        "\u{2029}#ffffff",
        "\u{feff}#ffffff",
        "\u{3000}#ffffff",
        "#ffffff\u{3000}",
    ] {
        let s1 = Model3dClipSpec {
            key_light_color_hex: bad.to_string(),
            ..Model3dClipSpec::default()
        };
        assert_invalid_spec(s1.validate(), &format!("key_light_color_hex={bad:?}"));

        let s2 = Model3dClipSpec {
            base_color_hex: bad.to_string(),
            ..Model3dClipSpec::default()
        };
        assert_invalid_spec(s2.validate(), &format!("base_color_hex={bad:?}"));
    }
}

#[test]
fn s5_model3d_numeric_safety_bounds_patch_split_and_serde() {
    // 1. 境界 ±1e15 受理 & > 1e15 / 非有限 / 全既存スカラー境界
    let bound_ok = Model3dClipSpec {
        position: [1e15, -1e15, 0.0],
        rotation_deg: [-1e15, 1e15, 0.0],
        camera_position: [1e15, 0.0, 0.0],
        camera_target: [0.0, 0.0, 0.0],
        camera_roll_deg: -1e15,
        key_light_direction: [1e15, 0.0, 0.0],
        ..Model3dClipSpec::default()
    };
    bound_ok.validate().expect("±1e15 境界は受理されること");

    for bad in [
        1e15 + 1e3,
        -1e15 - 1e3,
        1e200,
        f64::MAX,
        -f64::MAX,
        f64::NAN,
        f64::INFINITY,
    ] {
        let mut s = Model3dClipSpec::default();
        s.position[0] = bad;
        assert_invalid_spec(s.validate(), &format!("position={bad}"));

        let mut s = Model3dClipSpec::default();
        s.rotation_deg[1] = bad;
        assert_invalid_spec(s.validate(), &format!("rotation_deg={bad}"));

        let s = Model3dClipSpec {
            camera_roll_deg: bad,
            ..Model3dClipSpec::default()
        };
        assert_invalid_spec(s.validate(), &format!("camera_roll_deg={bad}"));

        let kf = Model3dCameraKeyframeSpec {
            time_ms: 0,
            position: [0.0, 0.0, 5.0],
            target: [0.0, 0.0, 0.0],
            fov_y_deg: 45.0,
            roll_deg: bad,
            easing: EasingKind::Linear,
            hold: false,
        };
        assert_invalid_spec(kf.validate(), &format!("camera_kf.roll_deg={bad}"));
    }

    // 既存スカラー境界（代表下限外・上限外・非有限）
    let mut bad_scalars = vec![
        (
            "fov_low",
            Model3dClipSpec {
                camera_fov_y_deg: 0.9,
                ..Model3dClipSpec::default()
            },
        ),
        (
            "fov_high",
            Model3dClipSpec {
                camera_fov_y_deg: 175.1,
                ..Model3dClipSpec::default()
            },
        ),
        (
            "ambient_low",
            Model3dClipSpec {
                ambient_intensity: -0.1,
                ..Model3dClipSpec::default()
            },
        ),
        (
            "ambient_high",
            Model3dClipSpec {
                ambient_intensity: 10.1,
                ..Model3dClipSpec::default()
            },
        ),
        (
            "key_low",
            Model3dClipSpec {
                key_light_intensity: -0.1,
                ..Model3dClipSpec::default()
            },
        ),
        (
            "key_high",
            Model3dClipSpec {
                key_light_intensity: 10.1,
                ..Model3dClipSpec::default()
            },
        ),
        (
            "metallic_high",
            Model3dClipSpec {
                metallic: 1.1,
                ..Model3dClipSpec::default()
            },
        ),
        (
            "roughness_low",
            Model3dClipSpec {
                roughness: -0.1,
                ..Model3dClipSpec::default()
            },
        ),
        (
            "supersample_3",
            Model3dClipSpec {
                supersample: 3,
                ..Model3dClipSpec::default()
            },
        ),
        (
            "env_high",
            Model3dClipSpec {
                environment_intensity: 2.1,
                ..Model3dClipSpec::default()
            },
        ),
        (
            "rim_low",
            Model3dClipSpec {
                rim_light_intensity: -0.1,
                ..Model3dClipSpec::default()
            },
        ),
        (
            "sh_op_high",
            Model3dClipSpec {
                ground_shadow_opacity: 1.1,
                ..Model3dClipSpec::default()
            },
        ),
        (
            "sh_soft_low",
            Model3dClipSpec {
                ground_shadow_softness: -0.1,
                ..Model3dClipSpec::default()
            },
        ),
        (
            "dof_dist_low",
            Model3dClipSpec {
                dof_focus_distance: 0.09,
                ..Model3dClipSpec::default()
            },
        ),
        (
            "dof_range_high",
            Model3dClipSpec {
                dof_focus_range: 200.1,
                ..Model3dClipSpec::default()
            },
        ),
        (
            "dof_blur_high",
            Model3dClipSpec {
                dof_blur_radius: 24.1,
                ..Model3dClipSpec::default()
            },
        ),
    ];
    let mut s = Model3dClipSpec::default();
    s.transform_keyframes.push(Model3dTransformKeyframeSpec {
        time_ms: 0,
        position: [0.0, 0.0, 0.0],
        rotation_deg: [0.0, 0.0, 0.0],
        scale: [1.0, 1.0, 1.0],
        easing: EasingKind::CubicBezier {
            x1: 2.0,
            y1: 0.0,
            x2: 1.0,
            y2: 1.0,
        },
    });
    bad_scalars.push(("bad_easing", s));
    for (label, spec) in bad_scalars {
        assert_invalid_spec(spec.validate(), label);
    }

    // 2. カメラ距離（一致・<= 1e-5・極大座標は validate_vec3 で先行拒否）
    for (pos, tgt, label) in [
        ([1.0, 2.0, 3.0], [1.0, 2.0, 3.0], "coincident"),
        ([0.0, 0.0, 0.0], [1e-5, 0.0, 0.0], "too_close"),
        ([f64::MAX, 0.0, 0.0], [-f64::MAX, 0.0, 0.0], "max_rejected"),
    ] {
        let spec = Model3dClipSpec {
            camera_position: pos,
            camera_target: tgt,
            ..Model3dClipSpec::default()
        };
        assert_invalid_spec(spec.validate(), label);
    }

    // 3. key_light_direction 境界（1e-6 と 1e15 受理、0・1e-7・ノルム超過拒否）
    for ok_dir in [[1e-6, 0.0, 0.0], [0.0, 1e15, 0.0]] {
        let spec = Model3dClipSpec {
            key_light_direction: ok_dir,
            ..Model3dClipSpec::default()
        };
        spec.validate()
            .unwrap_or_else(|e| panic!("light_dir={ok_dir:?} が拒否されました: {e:?}"));
    }
    for (dir, label) in [
        ([0.0, 0.0, 0.0], "zero_light"),
        ([1e-7, 0.0, 0.0], "tiny_light"),
        ([1e15, 1e15, 1e15], "light_hypot_over_1e15"),
        ([1e200, 0.0, 0.0], "huge_light"),
    ] {
        let spec = Model3dClipSpec {
            key_light_direction: dir,
            ..Model3dClipSpec::default()
        };
        assert_invalid_spec(spec.validate(), label);
    }

    // 4. scale 境界 (1e-6..=1000.0)
    let scale_ok = Model3dClipSpec {
        scale: [1e-6, 1.0, 1_000.0],
        transform_keyframes: vec![Model3dTransformKeyframeSpec {
            time_ms: 0,
            position: [0.0, 0.0, 0.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1e-6, 500.0, 1_000.0],
            easing: EasingKind::Linear,
        }],
        ..Model3dClipSpec::default()
    };
    scale_ok
        .validate()
        .expect("scale 境界 1e-6..=1000.0 は受理されること");

    for bad_s in [
        0.0,
        -0.0,
        -1.0,
        1e-7,
        1e-320,
        1_000.01,
        f64::NAN,
        f64::INFINITY,
    ] {
        let spec = Model3dClipSpec {
            scale: [bad_s, 1.0, 1.0],
            ..Model3dClipSpec::default()
        };
        assert_invalid_spec(spec.validate(), &format!("scale={bad_s}"));

        let kf = Model3dTransformKeyframeSpec {
            time_ms: 0,
            position: [0.0, 0.0, 0.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1.0, bad_s, 1.0],
            easing: EasingKind::Linear,
        };
        assert_invalid_spec(kf.validate(), &format!("transform_kf.scale={bad_s}"));
    }

    // 5. Model3dClipMotionPatch 安全性・len()<2 事前検査・+0.0 正規化・カメラ/明示KF/極端尺
    let base = Model3dClipSpec::default();
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 1e16, -1e16] {
        assert_invalid_spec(
            Model3dClipMotionPatch {
                yaw_start_deg: Some(bad),
                ..Default::default()
            }
            .apply_to(&base, 1_000),
            &format!("yaw_start_deg={bad}"),
        );
        assert_invalid_spec(
            Model3dClipMotionPatch {
                yaw_end_deg: Some(bad),
                ..Default::default()
            }
            .apply_to(&base, 1_000),
            &format!("yaw_end_deg={bad}"),
        );
        assert_invalid_spec(
            Model3dClipMotionPatch {
                add_yaw_deg: Some(bad),
                ..Default::default()
            }
            .apply_to(&base, 1_000),
            &format!("add_yaw_deg={bad}"),
        );
    }
    assert_invalid_spec(
        Model3dClipMotionPatch {
            scale_start: Some([1e-7, 1.0, 1.0]),
            ..Default::default()
        }
        .apply_to(&base, 1_000),
        "patch scale_start < 1e-6",
    );
    assert_invalid_spec(
        Model3dClipMotionPatch {
            scale_end: Some([1.0, 1e-7, 1.0]),
            ..Default::default()
        }
        .apply_to(&base, 1_000),
        "patch scale_end < 1e-6",
    );

    let overflow_base = Model3dClipSpec {
        rotation_deg: [0.0, 1e15, 0.0],
        ..Model3dClipSpec::default()
    };
    assert_invalid_spec(
        Model3dClipMotionPatch {
            add_yaw_deg: Some(1e15),
            ..Default::default()
        }
        .apply_to(&overflow_base, 1_000),
        "add_yaw_deg sum over 1e15",
    );

    // len() < 2 の既存 rotation_deg[1] / 単一 KF rotation_deg[1] の NaN/±Inf 事前拒否（偽グリーン防止）
    for bad_yaw in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 1e16] {
        let bad_base = Model3dClipSpec {
            rotation_deg: [0.0, bad_yaw, 0.0],
            ..Model3dClipSpec::default()
        };
        assert_invalid_spec(
            Model3dClipMotionPatch {
                stop_facing_front: Some(true),
                ..Default::default()
            }
            .apply_to(&bad_base, 1_000),
            &format!("stop_facing_front base yaw={bad_yaw}"),
        );
        let bad_single_kf = Model3dClipSpec {
            transform_keyframes: vec![Model3dTransformKeyframeSpec {
                time_ms: 0,
                position: [0.0, 0.0, 0.0],
                rotation_deg: [0.0, bad_yaw, 0.0],
                scale: [1.0, 1.0, 1.0],
                easing: EasingKind::Linear,
            }],
            ..Model3dClipSpec::default()
        };
        assert_invalid_spec(
            Model3dClipMotionPatch {
                add_yaw_deg: Some(90.0),
                ..Default::default()
            }
            .apply_to(&bad_single_kf, 1_000),
            &format!("add_yaw_deg single kf yaw={bad_yaw}"),
        );
    }

    let neg_yaw_base = Model3dClipSpec {
        rotation_deg: [0.0, -10.0, 0.0],
        ..Model3dClipSpec::default()
    };
    let snapped = Model3dClipMotionPatch {
        stop_facing_front: Some(true),
        ..Default::default()
    }
    .apply_to(&neg_yaw_base, 0)
    .expect("stop_facing_front with clip_duration_ms=0 succeeds");
    let final_yaw = snapped
        .transform_keyframes
        .last()
        .expect("has kf")
        .rotation_deg[1];
    assert!(final_yaw.is_sign_positive() && final_yaw.to_bits() == 0.0_f64.to_bits());
    assert_eq!(
        snapped.transform_keyframes.last().expect("has kf").time_ms,
        1
    );

    let cam_patched = Model3dClipMotionPatch {
        camera_end_position: Some([2.0, 1.0, 4.0]),
        camera_end_target: Some([0.0, 0.5, 0.0]),
        camera_end_fov_y_deg: Some(35.0),
        ..Default::default()
    }
    .apply_to(&base, u32::MAX)
    .expect("camera patch with u32::MAX succeeds");
    assert_eq!(cam_patched.camera_keyframes.len(), 2);
    assert_eq!(cam_patched.camera_keyframes[1].time_ms, u32::MAX);

    let replaced = Model3dClipMotionPatch {
        transform_keyframes: Some(vec![Model3dTransformKeyframeSpec {
            time_ms: 0,
            position: [1.0, 2.0, 3.0],
            rotation_deg: [0.0, 45.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            easing: EasingKind::Linear,
        }]),
        ..Default::default()
    }
    .apply_to(&base, 1_000)
    .expect("explicit KF replacement succeeds");
    assert_eq!(replaced.transform_keyframes.len(), 1);

    // 6. 既存 #1078 ベースライン完全一致確認
    let baseline_spec = Model3dClipSpec {
        position: [1.25, -0.5, 2.0],
        rotation_deg: [12.0, 45.0, -7.5],
        scale: [1.5, 0.75, 2.25],
        camera_position: [0.5, 1.8, 6.2],
        camera_target: [-0.2, 0.4, 0.1],
        camera_fov_y_deg: 52.0,
        camera_roll_deg: -4.25,
        dof_enabled: true,
        dof_focus_distance: 8.5,
        dof_focus_range: 1.8,
        dof_blur_radius: 5.0,
        dof_auto_focus_subject: true,
        transform_keyframes: vec![
            Model3dTransformKeyframeSpec {
                time_ms: 0,
                position: [0.0, 0.0, 0.0],
                rotation_deg: [0.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                easing: EasingKind::Linear,
            },
            Model3dTransformKeyframeSpec {
                time_ms: 1_000,
                position: [2.0, -1.5, 3.0],
                rotation_deg: [30.0, 180.0, -15.0],
                scale: [1.8, 1.2, 0.9],
                easing: EasingKind::EaseInOut,
            },
            Model3dTransformKeyframeSpec {
                time_ms: 2_000,
                position: [-1.0, 0.75, 1.25],
                rotation_deg: [45.0, 360.0, 10.0],
                scale: [1.0, 1.0, 1.0],
                easing: EasingKind::EaseOut,
            },
        ],
        camera_keyframes: vec![
            Model3dCameraKeyframeSpec {
                time_ms: 0,
                position: [0.0, 0.6, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
                hold: false,
            },
            Model3dCameraKeyframeSpec {
                time_ms: 800,
                position: [3.0, 2.0, 4.0],
                target: [0.5, 0.2, -0.3],
                fov_y_deg: 35.0,
                roll_deg: 6.5,
                easing: EasingKind::EaseInOut,
                hold: true,
            },
            Model3dCameraKeyframeSpec {
                time_ms: 1_600,
                position: [-2.5, 1.2, 7.5],
                target: [-0.4, 0.8, 0.2],
                fov_y_deg: 60.0,
                roll_deg: -8.0,
                easing: EasingKind::EaseIn,
                hold: false,
            },
        ],
        ..Model3dClipSpec::default()
    };
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &t in &[
        -100.0, 0.0, 250.0, 500.0, 800.0, 1_000.0, 1_250.0, 1_600.0, 2_000.0, 2_500.0,
    ] {
        let tr = baseline_spec.evaluate_transform_at_ms(t);
        for c in tr
            .position
            .into_iter()
            .chain(tr.rotation_deg)
            .chain(tr.scale)
        {
            fnv1a_f64_update(&mut hash, c);
        }
        let cam = baseline_spec.evaluate_camera_at_ms(t);
        for c in cam.position.into_iter().chain(cam.target) {
            fnv1a_f64_update(&mut hash, c);
        }
        fnv1a_f64_update(&mut hash, cam.fov_y_deg);
        fnv1a_f64_update(&mut hash, cam.roll_deg);
        let d = baseline_spec.resolve_dof_focus_distance(&cam);
        assert!(d.is_finite() && (0.1..=500.0).contains(&d));
        fnv1a_f64_update(&mut hash, d);
    }
    let mut manual_spec = baseline_spec.clone();
    manual_spec.dof_auto_focus_subject = false;
    let cam = manual_spec.evaluate_camera_at_ms(500.0);
    fnv1a_f64_update(&mut hash, manual_spec.resolve_dof_focus_distance(&cam));
    assert_eq!(
        hash, 0x67bb_0a80_6991_8aee,
        "Model3dClipSpec ベースラインが一致すること"
    );

    // 7. split_at 境界連続性 & serde 後方互換（最小 JSON・{}・ラウンドトリップ）
    for split_ms in [0_u32, 400, 800, 1_200, 2_000, u32::MAX] {
        let (l, r) = baseline_spec.split_at(split_ms);
        l.validate()
            .unwrap_or_else(|e| panic!("split_at({split_ms}) left invalid: {e:?}"));
        r.validate()
            .unwrap_or_else(|e| panic!("split_at({split_ms}) right invalid: {e:?}"));
        let orig_t = baseline_spec.evaluate_transform_at_ms(f64::from(split_ms));
        let left_t = l.evaluate_transform_at_ms(f64::from(split_ms));
        let right_t = r.evaluate_transform_at_ms(0.0);
        assert_vec3_close(left_t.position, orig_t.position, 1e-6, "split left pos");
        assert_vec3_close(right_t.position, orig_t.position, 1e-6, "split right pos");
        assert_vec3_close(
            left_t.rotation_deg,
            orig_t.rotation_deg,
            1e-6,
            "split left rot",
        );
        assert_vec3_close(
            right_t.rotation_deg,
            orig_t.rotation_deg,
            1e-6,
            "split right rot",
        );
        let orig_c = baseline_spec.evaluate_camera_at_ms(f64::from(split_ms));
        let left_c = l.evaluate_camera_at_ms(f64::from(split_ms));
        let right_c = r.evaluate_camera_at_ms(0.0);
        assert_vec3_close(left_c.position, orig_c.position, 1e-6, "split left cam pos");
        assert_vec3_close(
            right_c.position,
            orig_c.position,
            1e-6,
            "split right cam pos",
        );
        assert!((left_c.fov_y_deg - orig_c.fov_y_deg).abs() <= 1e-6);
        assert!((right_c.fov_y_deg - orig_c.fov_y_deg).abs() <= 1e-6);
    }

    // 先頭キーフレーム（500ms）より前（200ms）の分割（left.is_empty() 分岐）
    let late_start_spec = Model3dClipSpec {
        position: [9.0, -9.0, 9.0],
        camera_position: [0.0, 9.0, 15.0],
        transform_keyframes: vec![
            Model3dTransformKeyframeSpec {
                time_ms: 500,
                position: [-1.0, 0.0, 0.0],
                rotation_deg: [0.0, 15.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                easing: EasingKind::Linear,
            },
            Model3dTransformKeyframeSpec {
                time_ms: 1_500,
                position: [1.0, 0.0, 0.0],
                rotation_deg: [0.0, 90.0, 0.0],
                scale: [2.0, 2.0, 2.0],
                easing: EasingKind::EaseInOut,
            },
        ],
        camera_keyframes: vec![
            Model3dCameraKeyframeSpec {
                time_ms: 500,
                position: [0.0, 1.0, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 40.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
                hold: false,
            },
            Model3dCameraKeyframeSpec {
                time_ms: 1_500,
                position: [2.0, 1.0, 6.0],
                target: [0.5, 0.0, 0.0],
                fov_y_deg: 55.0,
                roll_deg: 5.0,
                easing: EasingKind::EaseOut,
                hold: false,
            },
        ],
        ..Model3dClipSpec::default()
    };
    let (pre_l, pre_r) = late_start_spec.split_at(200);
    pre_l.validate().expect("before-first left valid");
    pre_r.validate().expect("before-first right valid");
    let pre_orig_t = late_start_spec.evaluate_transform_at_ms(200.0);
    assert_vec3_close(
        pre_l.evaluate_transform_at_ms(200.0).position,
        pre_orig_t.position,
        1e-6,
        "before-first left transform pos",
    );
    assert_vec3_close(
        pre_r.evaluate_transform_at_ms(0.0).position,
        pre_orig_t.position,
        1e-6,
        "before-first right transform pos",
    );
    let pre_orig_c = late_start_spec.evaluate_camera_at_ms(200.0);
    assert_vec3_close(
        pre_l.evaluate_camera_at_ms(200.0).position,
        pre_orig_c.position,
        1e-6,
        "before-first left cam pos",
    );
    assert_vec3_close(
        pre_r.evaluate_camera_at_ms(0.0).position,
        pre_orig_c.position,
        1e-6,
        "before-first right cam pos",
    );

    // 重複時刻（instant cut）を含むトラックの分割（重複点ちょうど・重複点以外）
    let cut_spec = Model3dClipSpec {
        transform_keyframes: vec![
            Model3dTransformKeyframeSpec {
                time_ms: 0,
                position: [-2.0, 0.0, 0.0],
                rotation_deg: [0.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                easing: EasingKind::Linear,
            },
            Model3dTransformKeyframeSpec {
                time_ms: 1_000,
                position: [-1.0, 0.0, 0.0],
                rotation_deg: [0.0, 30.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                easing: EasingKind::Hold,
            },
            Model3dTransformKeyframeSpec {
                time_ms: 1_000,
                position: [2.0, 1.0, 0.0],
                rotation_deg: [0.0, 180.0, 0.0],
                scale: [1.5, 1.5, 1.5],
                easing: EasingKind::Linear,
            },
            Model3dTransformKeyframeSpec {
                time_ms: 2_000,
                position: [3.0, 1.0, 0.0],
                rotation_deg: [0.0, 270.0, 0.0],
                scale: [1.5, 1.5, 1.5],
                easing: EasingKind::Linear,
            },
        ],
        camera_keyframes: vec![
            Model3dCameraKeyframeSpec {
                time_ms: 0,
                position: [-2.0, 1.0, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 50.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
                hold: true,
            },
            Model3dCameraKeyframeSpec {
                time_ms: 1_000,
                position: [-1.0, 1.0, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
                hold: true,
            },
            Model3dCameraKeyframeSpec {
                time_ms: 1_000,
                position: [2.5, 1.5, 4.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 30.0,
                roll_deg: 8.0,
                easing: EasingKind::Linear,
                hold: false,
            },
            Model3dCameraKeyframeSpec {
                time_ms: 2_000,
                position: [3.0, 2.0, 3.5],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 28.0,
                roll_deg: 10.0,
                easing: EasingKind::Linear,
                hold: false,
            },
        ],
        ..Model3dClipSpec::default()
    };
    let (cut_mid_l, cut_mid_r) = cut_spec.split_at(1_500);
    cut_mid_l
        .validate()
        .expect("instant-cut mid split left valid");
    cut_mid_r
        .validate()
        .expect("instant-cut mid split right valid");
    assert_vec3_close(
        cut_mid_l.evaluate_transform_at_ms(1_500.0).position,
        cut_spec.evaluate_transform_at_ms(1_500.0).position,
        1e-6,
        "instant-cut mid left transform pos",
    );
    assert_vec3_close(
        cut_mid_r.evaluate_transform_at_ms(0.0).position,
        cut_spec.evaluate_transform_at_ms(1_500.0).position,
        1e-6,
        "instant-cut mid right transform pos",
    );
    assert_vec3_close(
        cut_mid_l.evaluate_camera_at_ms(1_500.0).position,
        cut_spec.evaluate_camera_at_ms(1_500.0).position,
        1e-6,
        "instant-cut mid left cam pos",
    );
    assert_vec3_close(
        cut_mid_r.evaluate_camera_at_ms(0.0).position,
        cut_spec.evaluate_camera_at_ms(1_500.0).position,
        1e-6,
        "instant-cut mid right cam pos",
    );

    let (cut_at_l, cut_at_r) = cut_spec.split_at(1_000);
    cut_at_l
        .validate()
        .expect("instant-cut exact split left valid");
    cut_at_r
        .validate()
        .expect("instant-cut exact split right valid");
    assert!(cut_at_l
        .evaluate_transform_at_ms(1_000.0)
        .position
        .iter()
        .all(|v| v.is_finite()));
    assert!(cut_at_r
        .evaluate_transform_at_ms(0.0)
        .position
        .iter()
        .all(|v| v.is_finite()));
    assert!(cut_at_l
        .evaluate_camera_at_ms(1_000.0)
        .position
        .iter()
        .all(|v| v.is_finite()));
    assert!(cut_at_r
        .evaluate_camera_at_ms(0.0)
        .position
        .iter()
        .all(|v| v.is_finite()));

    let empty_spec: Model3dClipSpec = serde_json::from_str("{}").expect("empty spec JSON");
    assert_eq!(empty_spec, Model3dClipSpec::default());
    let empty_patch: Model3dClipMotionPatch = serde_json::from_str("{}").expect("empty patch JSON");
    assert_eq!(empty_patch, Model3dClipMotionPatch::default());
    let min_t_kf: Model3dTransformKeyframeSpec =
        serde_json::from_str(r#"{"time_ms":500}"#).expect("minimal transform KF JSON");
    assert_eq!(min_t_kf.scale, [1.0, 1.0, 1.0]);
    let min_c_kf: Model3dCameraKeyframeSpec =
        serde_json::from_str(r#"{"time_ms":500}"#).expect("minimal camera KF JSON");
    assert_eq!(min_c_kf.fov_y_deg, 45.0);
    let roundtrip: Model3dClipSpec =
        serde_json::from_str(&serde_json::to_string(&baseline_spec).expect("serialize"))
            .expect("deserialize");
    assert_eq!(roundtrip, baseline_spec);
}
