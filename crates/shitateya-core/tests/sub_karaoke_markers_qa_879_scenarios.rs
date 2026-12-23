//! 利用者シナリオ: 字幕入出力・歌詞演出・拍検出と目印管理の境界品質検証（Issue #879）。
//!
//! 正本: `docs/system/scenarios/sub-karaoke-markers-qa-879.md`

use std::f64::consts::PI;

use shitateya_core::features::timeline::domain::karaoke::{
    build_karaoke_subtitle_svg_with_font, build_karaoke_sweep_render_plan,
    composite_karaoke_sweep_frame_rgba, evaluate_karaoke_cue_state, tokenize_subtitle_for_karaoke,
    KaraokeMode, KaraokeSubtitleSpec, KaraokeSweepLineGeometry,
};
use shitateya_core::features::timeline::domain::markers::{
    estimate_beats_from_mono_pcm, BeatDetectionOptions, TimelineMarker, TimelineMarkerKind,
};
use shitateya_core::features::timeline::domain::subtitles::{
    build_subtitle_overlay_svg, export_cues_to_srt, import_cues_from_srt,
    resolve_typewriter_visible_count_for_total, split_typewriter_graphemes, SubtitleCue,
    SubtitleStyle,
};
use shitateya_core::features::timeline::domain::TimelineError;

fn assert_no_nonfinite_svg_tokens(svg: &str, context: &str) {
    let lower = svg.to_ascii_lowercase();
    assert!(
        !lower.contains("nan"),
        "{context}: SVG に NaN が含まれています:\n{svg}"
    );
    assert!(
        !lower.contains("inf"),
        "{context}: SVG に Inf が含まれています:\n{svg}"
    );
}

fn assert_valid_srt_overflow_error(srt: &str, label: &str) {
    let err = import_cues_from_srt(srt).unwrap_err();
    match err {
        TimelineError::InvalidSpec(msg) => {
            assert!(
                !msg.contains("end_ms must be greater than start_ms"),
                "{label}: end_ms <= start_ms の副次エラーではなく時刻超過/不正エラーであること (got: {msg})"
            );
        }
        other => panic!("{label}: InvalidSpec を期待したが {other:?}"),
    }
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

fn synthesize_click_track(bpm: f64, duration_sec: f64, sample_rate: u32) -> Vec<f32> {
    let total_samples = (duration_sec * f64::from(sample_rate)).round() as usize;
    let mut samples = vec![0.0_f32; total_samples];
    let beat_sec = 60.0 / bpm;
    let mut beat_idx = 0usize;

    loop {
        let start_sec = 0.15 + beat_idx as f64 * beat_sec;
        if start_sec >= duration_sec - 0.10 {
            break;
        }
        let start_sample = (start_sec * f64::from(sample_rate)).round() as usize;
        let is_downbeat = beat_idx.is_multiple_of(4);
        let amp = if is_downbeat { 0.95_f64 } else { 0.65_f64 };
        let len = (0.12 * f64::from(sample_rate)) as usize;
        let mut phase = 0.0_f64;

        for offset in 0..len {
            let idx = start_sample + offset;
            if idx >= total_samples {
                break;
            }
            let t = offset as f64 / f64::from(sample_rate);
            let freq = if is_downbeat {
                55.0 + 110.0 * (-t * 32.0).exp()
            } else {
                95.0 + 180.0 * (-t * 36.0).exp()
            };
            phase += 2.0 * PI * freq / f64::from(sample_rate);
            let env = (-t * 22.0).exp();
            let click = (-t * 200.0).exp() * (2.0 * PI * 1_600.0 * t).sin() * 0.25;
            samples[idx] += (amp * (phase.sin() * env + click)) as f32;
        }
        beat_idx += 1;
    }

    samples
}

fn assert_detected_beats_empty(
    res: &shitateya_core::features::timeline::domain::DetectedBeats,
    label: &str,
) {
    assert_eq!(res.estimated_bpm, 0.0, "{label}: BPM は 0.0 であること");
    assert!(
        res.beat_times_ms.is_empty(),
        "{label}: beat_times_ms は空であること"
    );
    assert!(
        res.downbeat_times_ms.is_empty(),
        "{label}: downbeat_times_ms は空であること"
    );
    assert!(
        res.beat_positions_in_bar.is_empty(),
        "{label}: beat_positions_in_bar は空であること"
    );
    assert!(
        res.bar_numbers.is_empty(),
        "{label}: bar_numbers は空であること"
    );
}

#[test]
fn s1_subtitle_srt_roundtrip_timestamps_svg_and_graphemes() {
    // 1. SRT 時刻の上限超過（乗算・加算・片側飽和）
    for (label, srt) in [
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
        ("far_overflow", "1\n00:00:00,000 --> 9999:00:00,000\n字幕\n"),
    ] {
        assert_valid_srt_overflow_error(srt, label);
    }

    // 先頭 + 符号付き時刻の拒否
    for (label, srt) in [
        ("plus_hours", "1\n+00:00:01,000 --> 00:00:02,000\n字幕\n"),
        ("plus_minutes", "1\n00:+00:01,000 --> 00:00:02,000\n字幕\n"),
        ("plus_seconds", "1\n00:00:+01,000 --> 00:00:02,000\n字幕\n"),
    ] {
        assert!(
            import_cues_from_srt(srt).is_err(),
            "{label}: 先頭 + 符号付き時刻は拒否されること"
        );
    }

    // 境界有効時刻 (u32::MAX - 1 .. u32::MAX)
    let max_ok = import_cues_from_srt("1\n1193:02:47,294 --> 1193:02:47,295\n境界字幕\n")
        .expect("u32::MAX - 1 .. u32::MAX は受理されること");
    assert_eq!(max_ok.len(), 1);
    assert_eq!(max_ok[0].start_ms, u32::MAX - 1);
    assert_eq!(max_ok[0].end_ms, u32::MAX);

    // 2. 内部空行・空白行・CRLF 混在の SRT 往復整合
    let dirty_cue = make_cue(
        "srt_dirty",
        1_000,
        4_000,
        "一行目\r\n   \r\n\n二行目\t\r\n\u{3000}\r\n三行目",
    );
    let exported = export_cues_to_srt(&[dirty_cue]);
    assert!(
        !exported.contains('\r'),
        "書き出し SRT に CR が残らないこと"
    );
    let body_block = exported.trim().lines().skip(2).collect::<Vec<_>>();
    assert!(
        body_block.iter().all(|line| !line.trim().is_empty()),
        "本文ブロック内に空行・空白のみ行が無いこと: {body_block:?}"
    );
    let reimported = import_cues_from_srt(&exported).expect("書き出した SRT が再読込できること");
    assert_eq!(reimported.len(), 1);
    assert_eq!(reimported[0].start_ms, 1_000);
    assert_eq!(reimported[0].end_ms, 4_000);
    assert_eq!(reimported[0].text, "一行目\n二行目\n三行目");

    // 3. 非有限スタイル値を含む SVG 出力
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let mut cue = make_cue("svg_bad", 0, 2_000, "字幕確認");
        cue.style.offset_x = bad;
        cue.style.offset_y = bad;
        cue.style.outline_width = bad;
        cue.style.background_opacity = bad;
        cue.style.letter_spacing = bad;
        let svg = build_subtitle_overlay_svg(&cue, 1280, 720);
        assert_no_nonfinite_svg_tokens(&svg, "subtitles non-finite style");
        assert!(svg.contains("x="), "SVG に有限な x 属性が出力されること");
        assert!(svg.contains("y="), "SVG に有限な y 属性が出力されること");
    }

    // 3b. 色指定の重複プレフィックス拒否・フォールバック（有限な線幅と背景不透明度で描画させる）
    let mut bad_color_cue = make_cue("svg_bad_color", 0, 2_000, "色確認");
    bad_color_cue.style.outline_width = 2.0;
    bad_color_cue.style.background_opacity = 0.6;
    bad_color_cue.style.color_hex = "###ff0000".to_string();
    bad_color_cue.style.outline_color_hex = "0x0x00ff00".to_string();
    bad_color_cue.style.background_hex = "###00ff00".to_string();
    let bad_color_svg = build_subtitle_overlay_svg(&bad_color_cue, 1280, 720);
    assert!(
        !bad_color_svg.contains("#ff0000"),
        "重複 # 色がそのまま残らないこと"
    );
    assert!(
        !bad_color_svg.contains("#00ff00"),
        "重複 0x / # 色がそのまま残らないこと"
    );
    assert!(
        bad_color_svg.contains(r##"fill="#ffffff""##),
        "文字色が既定 #ffffff に戻ること"
    );
    assert!(
        bad_color_svg.contains(r##"stroke="#000000""##),
        "縁取り色が既定 #000000 に戻ること"
    );
    assert!(
        bad_color_svg.contains(r##"fill="#000000""##),
        "背景色が既定 #000000 に戻ること"
    );

    // 3c. 単一 0X プレフィックスと 3 桁短縮
    let mut short_color_cue = make_cue("svg_short_color", 0, 2_000, "色確認");
    short_color_cue.style.outline_width = 2.0;
    short_color_cue.style.background_opacity = 0.6;
    short_color_cue.style.color_hex = "#f0a".to_string();
    short_color_cue.style.outline_color_hex = "0X12ab34".to_string();
    short_color_cue.style.background_hex = "#FFF".to_string();
    let short_svg = build_subtitle_overlay_svg(&short_color_cue, 1280, 720);
    assert!(
        short_svg.contains(r##"fill="#ff00aa""##),
        "3桁 #f0a が #ff00aa に展開されること"
    );
    assert!(
        short_svg.contains(r##"stroke="#12ab34""##),
        "単一 0X12ab34 が #12ab34 に正規化されること"
    );
    assert!(
        short_svg.contains(r##"fill="#FFFFFF""##),
        "3桁 #FFF が #FFFFFF に展開されること"
    );

    // 4. 視覚文字クラスタ分割（結合濁点・肌色修飾子・ZWJ・国旗絵文字）
    assert_eq!(split_typewriter_graphemes("か\u{3099}"), vec!["か\u{3099}"]);
    assert_eq!(split_typewriter_graphemes("👍🏽"), vec!["👍🏽"]);
    assert_eq!(split_typewriter_graphemes("👨‍👩‍👧"), vec!["👨‍👩‍👧"]);
    assert_eq!(split_typewriter_graphemes("🇯🇵"), vec!["🇯🇵"]);
    assert_eq!(split_typewriter_graphemes("🇯🇵🇺🇸"), vec!["🇯🇵", "🇺🇸"]);

    // 5. resolve_typewriter_visible_count_for_total の u64 オーバーフロー回避
    let total_graphemes = (1usize << 40) + 1;
    let elapsed_ms = u32::MAX - 1;
    let reveal_ms = u32::MAX;
    let expected = 1
        + (((u128::from(elapsed_ms)) * ((total_graphemes - 1) as u128)) / u128::from(reveal_ms))
            as usize;
    let actual = resolve_typewriter_visible_count_for_total(
        total_graphemes,
        elapsed_ms,
        reveal_ms,
        Some(reveal_ms),
    );
    assert_eq!(
        actual, expected,
        "u128 厳密計算と一致しオーバーフロー折り返しが起きないこと"
    );
}

#[test]
fn s2_karaoke_timing_clusters_nonfinite_and_sweep_composite() {
    // 1. start_ms == u32::MAX でのゼロ除算 (NaN) 防止
    let max_cue = make_cue("k_max", u32::MAX, u32::MAX, "今日|も|晴れた");
    let spec_word = KaraokeSubtitleSpec {
        karaoke_mode: KaraokeMode::Word,
        ..KaraokeSubtitleSpec::default()
    };
    for playhead in [u32::MAX, u32::MAX - 10] {
        let eval = evaluate_karaoke_cue_state(&max_cue, playhead, &spec_word);
        assert!(
            eval.cue_progress.is_finite() && (0.0..=1.0).contains(&eval.cue_progress),
            "playhead={playhead}: cue_progress が有限 0..=1 であること (got {})",
            eval.cue_progress
        );
        for tok in &eval.tokens {
            assert!(
                tok.progress.is_finite() && (0.0..=1.0).contains(&tok.progress),
                "token.progress が有限 0..=1 であること"
            );
        }
        for line in &eval.lines {
            assert!(
                line.sweep_progress.is_finite() && (0.0..=1.0).contains(&line.sweep_progress),
                "line.sweep_progress が有限 0..=1 であること"
            );
        }
    }

    // 2. 極短表示時間に多トークンの単調性・範囲拘束
    for (start_ms, end_ms) in [(1_000, 1_002), (u32::MAX - 1, u32::MAX)] {
        for mode in [KaraokeMode::Word, KaraokeMode::Char, KaraokeMode::Sweep] {
            let text = "あ|い|う|え|お|か|き";
            let tokens = tokenize_subtitle_for_karaoke(text, mode, start_ms, end_ms, None);
            assert!(tokens.len() >= 6, "6トークン以上であること");
            assert_eq!(tokens[0].start_ms, start_ms);
            assert_eq!(tokens.last().expect("non-empty").end_ms, end_ms);
            for tok in &tokens {
                assert!(
                    tok.start_ms >= start_ms && tok.start_ms <= tok.end_ms && tok.end_ms <= end_ms,
                    "mode={mode:?}: トークン時刻が範囲内かつ非逆転であること: {tok:?}"
                );
            }
            for pair in tokens.windows(2) {
                assert!(
                    pair[0].start_ms <= pair[1].start_ms,
                    "mode={mode:?}: 隣接 start_ms が単調非減少であること: {pair:?}"
                );
                assert!(
                    pair[0].end_ms <= pair[1].end_ms,
                    "mode={mode:?}: 隣接 end_ms が単調非減少であること: {pair:?}"
                );
            }
        }
    }

    // 3. Char モードの視覚文字クラスタ分割
    let char_cases: [(&str, Vec<&str>); 6] = [
        ("🇯🇵", vec!["🇯🇵"]),
        ("🇯🇵🇺🇸", vec!["🇯🇵", "🇺🇸"]),
        ("👨‍👩‍👧", vec!["👨‍👩‍👧"]),
        ("👍🏽", vec!["👍🏽"]),
        ("❤\u{FE0F}", vec!["❤\u{FE0F}"]),
        (
            "か\u{3099}んばろう",
            vec!["か\u{3099}", "ん", "ば", "ろ", "う"],
        ),
    ];
    for (input, expected) in char_cases {
        let toks = tokenize_subtitle_for_karaoke(input, KaraokeMode::Char, 0, 5_000, None);
        let texts: Vec<&str> = toks.iter().map(|t| t.text.as_str()).collect();
        assert_eq!(
            texts, expected,
            "Char トークン分割が一致すること: {input:?}"
        );
    }

    // 4. 全 4 モードでの非有限スタイル・演出パラメータ防御
    for mode in [
        KaraokeMode::Off,
        KaraokeMode::Word,
        KaraokeMode::Char,
        KaraokeMode::Sweep,
    ] {
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let mut cue = make_cue("k_bad", 0, 3_000, "今日|も|晴れた");
            cue.style.offset_x = bad;
            cue.style.offset_y = bad;
            cue.style.outline_width = bad;
            cue.style.background_opacity = bad;
            cue.style.letter_spacing = bad;
            let spec = KaraokeSubtitleSpec {
                karaoke_mode: mode,
                active_scale: bad,
                unreached_opacity: bad,
                active_pill_opacity: bad,
                letter_spacing_em: bad,
                ..KaraokeSubtitleSpec::default()
            };
            // 1250ms で Word/Char/Sweep いずれも Passed / Active / Upcoming 全分岐を通過させる
            let svg =
                build_karaoke_subtitle_svg_with_font(&cue, &spec, 1_250, 1280, 720, "Sans", 700);
            assert_no_nonfinite_svg_tokens(&svg, &format!("karaoke {mode:?} bad={bad}"));
            if matches!(mode, KaraokeMode::Word | KaraokeMode::Char) {
                assert!(svg.contains("font-size="), "font-size が出力されること");
                assert!(svg.contains("x="), "x が出力されること");
                assert!(svg.contains("y="), "y が出力されること");
            }
            if mode == KaraokeMode::Sweep {
                let plan = build_karaoke_sweep_render_plan(&cue, &spec, 1280, 720, "Sans", 700);
                assert_no_nonfinite_svg_tokens(&plan.base_svg, "sweep plan base");
                assert_no_nonfinite_svg_tokens(&plan.highlight_svg, "sweep plan highlight");
            }
        }
    }

    // 4b. 重複 # 色指定のフォールバック（有限な線幅・背景・ピル不透明度で全要素を描画）
    let mut color_cue = make_cue("k_bad_color", 0, 3_000, "今日|も|晴れた");
    color_cue.style.outline_width = 2.0;
    color_cue.style.background_opacity = 0.6;
    color_cue.style.color_hex = "###00ff00".to_string();
    color_cue.style.outline_color_hex = "###ff0000".to_string();
    color_cue.style.background_hex = "###00ff00".to_string();
    let bad_color_spec = KaraokeSubtitleSpec {
        karaoke_mode: KaraokeMode::Word,
        active_highlight_color: "###00ff00".to_string(),
        active_pill_color: "###ff0000".to_string(),
        active_pill_opacity: 0.85,
        passed_color: "###00ff00".to_string(),
        ..KaraokeSubtitleSpec::default()
    };
    let word_color_svg = build_karaoke_subtitle_svg_with_font(
        &color_cue,
        &bad_color_spec,
        1_250,
        1280,
        720,
        "Sans",
        700,
    );
    assert!(
        !word_color_svg.contains("#00ff00"),
        "Word SVG に不正色 #00ff00 が残らないこと"
    );
    assert!(
        !word_color_svg.contains("#ff0000"),
        "Word SVG に不正色 #ff0000 が残らないこと"
    );
    assert!(
        word_color_svg.contains("#ffe436"),
        "ハイライト既定色 #ffe436 が出ること"
    );
    assert!(
        word_color_svg.contains("#2563eb"),
        "ピル既定色 #2563eb が出ること"
    );
    assert!(
        word_color_svg.contains("#ffffff"),
        "通過色既定色 #ffffff が出ること"
    );

    let off_color_spec = KaraokeSubtitleSpec {
        karaoke_mode: KaraokeMode::Off,
        ..KaraokeSubtitleSpec::default()
    };
    let off_color_svg = build_karaoke_subtitle_svg_with_font(
        &color_cue,
        &off_color_spec,
        1_500,
        1280,
        720,
        "Sans",
        700,
    );
    assert!(
        !off_color_svg.contains("#00ff00"),
        "Off SVG に不正色 #00ff00 が残らないこと"
    );
    assert!(
        !off_color_svg.contains("#ff0000"),
        "Off SVG に不正色 #ff0000 が残らないこと"
    );
    assert!(
        off_color_svg.contains(r##"fill="#ffffff""##),
        "Off 本文色が既定 #ffffff になること"
    );
    assert!(
        off_color_svg.contains(r##"stroke="#000000""##),
        "Off 縁取り色が既定 #000000 になること"
    );
    assert!(
        off_color_svg.contains(r##"fill="#000000""##),
        "Off 背景色が既定 #000000 になること"
    );

    let sweep_color_spec = KaraokeSubtitleSpec {
        karaoke_mode: KaraokeMode::Sweep,
        active_highlight_color: "###00ff00".to_string(),
        ..KaraokeSubtitleSpec::default()
    };
    let sweep_color_svg = build_karaoke_subtitle_svg_with_font(
        &color_cue,
        &sweep_color_spec,
        1_500,
        1280,
        720,
        "Sans",
        700,
    );
    assert!(
        !sweep_color_svg.contains("#00ff00"),
        "Sweep SVG に不正色 #00ff00 が残らないこと"
    );
    assert!(
        sweep_color_svg.contains("#ffe436"),
        "Sweep ハイライト既定色 #ffe436 が出ること"
    );
    assert!(
        sweep_color_svg.contains("#ffffff"),
        "Sweep 本文既定色 #ffffff が出ること"
    );

    // 5. composite_karaoke_sweep_frame_rgba 異常バッファ・オーバーフロー・非有限行防御
    let sentinel = 0xAA_u8;
    let base4 = vec![10u8; 4 * 4 * 4];
    let hi4 = vec![240u8; 4 * 4 * 4];
    let valid_line = KaraokeSweepLineGeometry {
        line_index: 0,
        start_ms: 0,
        end_ms: 1_000,
        left_x: 0.0,
        right_x: 4.0,
        top_y: 0.0,
        bottom_y: 4.0,
    };

    // 長さ不一致 (out が短い / highlight が短い / base が短い)
    let mut out_short = vec![sentinel; 8];
    composite_karaoke_sweep_frame_rgba(
        &base4,
        &hi4,
        4,
        4,
        std::slice::from_ref(&valid_line),
        500,
        &mut out_short,
    );
    assert!(
        out_short.iter().all(|&b| b == sentinel),
        "out 不一致時は部分書き込みしないこと"
    );

    let mut out_ok = vec![sentinel; base4.len()];
    composite_karaoke_sweep_frame_rgba(
        &base4,
        &hi4[..16],
        4,
        4,
        std::slice::from_ref(&valid_line),
        500,
        &mut out_ok,
    );
    assert!(
        out_ok.iter().all(|&b| b == sentinel),
        "highlight 不一致時は部分書き込みしないこと"
    );

    let mut out_ok2 = vec![sentinel; base4.len()];
    composite_karaoke_sweep_frame_rgba(
        &base4[..16],
        &hi4,
        4,
        4,
        std::slice::from_ref(&valid_line),
        500,
        &mut out_ok2,
    );
    assert!(
        out_ok2.iter().all(|&b| b == sentinel),
        "base 不一致時は部分書き込みしないこと"
    );

    // width * height * 4 > slice.len() および u32::MAX オーバーフロー
    let mut out_small = vec![sentinel; base4.len()];
    composite_karaoke_sweep_frame_rgba(
        &base4,
        &hi4,
        100,
        100,
        std::slice::from_ref(&valid_line),
        500,
        &mut out_small,
    );
    assert!(
        out_small.iter().all(|&b| b == sentinel),
        "寸法過大時は変更しないこと"
    );

    let mut out_ovf = vec![sentinel; base4.len()];
    composite_karaoke_sweep_frame_rgba(
        &base4,
        &hi4,
        u32::MAX,
        u32::MAX,
        std::slice::from_ref(&valid_line),
        500,
        &mut out_ovf,
    );
    assert!(
        out_ovf.iter().all(|&b| b == sentinel),
        "寸法オーバーフロー時は変更しないこと"
    );

    // 非有限座標の行はスキップされ out == base を保つ
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let mut out_nf = vec![sentinel; base4.len()];
        let bad_lines = [
            KaraokeSweepLineGeometry {
                line_index: 0,
                start_ms: 0,
                end_ms: 1_000,
                left_x: bad,
                right_x: 4.0,
                top_y: 0.0,
                bottom_y: 4.0,
            },
            KaraokeSweepLineGeometry {
                line_index: 1,
                start_ms: 0,
                end_ms: 1_000,
                left_x: 0.0,
                right_x: bad,
                top_y: 0.0,
                bottom_y: 4.0,
            },
            KaraokeSweepLineGeometry {
                line_index: 2,
                start_ms: 0,
                end_ms: 1_000,
                left_x: 0.0,
                right_x: 4.0,
                top_y: bad,
                bottom_y: 4.0,
            },
            KaraokeSweepLineGeometry {
                line_index: 3,
                start_ms: 0,
                end_ms: 1_000,
                left_x: 0.0,
                right_x: 4.0,
                top_y: 0.0,
                bottom_y: bad,
            },
        ];
        composite_karaoke_sweep_frame_rgba(&base4, &hi4, 4, 4, &bad_lines, 1_000, &mut out_nf);
        assert_eq!(
            out_nf, base4,
            "非有限座標行はスキップされ out == base であること"
        );
    }

    // 6. 通常の 2 行スイープで 1 行目・2 行目の両方の 0% -> 中間 -> 100% 進行
    let w = 10u32;
    let h = 4u32;
    let base_2l = vec![20u8; (w * h * 4) as usize];
    let hi_2l = vec![220u8; (w * h * 4) as usize];
    let lines_2l = [
        KaraokeSweepLineGeometry {
            line_index: 0,
            start_ms: 0,
            end_ms: 1_000,
            left_x: 0.0,
            right_x: 10.0,
            top_y: 0.0,
            bottom_y: 2.0,
        },
        KaraokeSweepLineGeometry {
            line_index: 1,
            start_ms: 1_000,
            end_ms: 2_000,
            left_x: 0.0,
            right_x: 10.0,
            top_y: 2.0,
            bottom_y: 4.0,
        },
    ];
    let px = |buf: &[u8], x: usize, y: usize| buf[(y * w as usize + x) * 4];
    let mut out_2l = vec![0u8; base_2l.len()];

    composite_karaoke_sweep_frame_rgba(&base_2l, &hi_2l, w, h, &lines_2l, 0, &mut out_2l);
    assert_eq!(px(&out_2l, 0, 0), 20);
    assert_eq!(px(&out_2l, 9, 3), 20);

    composite_karaoke_sweep_frame_rgba(&base_2l, &hi_2l, w, h, &lines_2l, 500, &mut out_2l);
    assert_eq!(px(&out_2l, 2, 0), 220, "1行目左半分がハイライト");
    assert_eq!(px(&out_2l, 8, 0), 20, "1行目右半分がベース");
    assert_eq!(px(&out_2l, 2, 2), 20, "2行目はまだベース");

    composite_karaoke_sweep_frame_rgba(&base_2l, &hi_2l, w, h, &lines_2l, 1_500, &mut out_2l);
    assert_eq!(px(&out_2l, 9, 0), 220, "1行目は完了してハイライト");
    assert_eq!(px(&out_2l, 2, 2), 220, "2行目左半分がハイライト");
    assert_eq!(px(&out_2l, 8, 2), 20, "2行目右半分がベース");

    composite_karaoke_sweep_frame_rgba(&base_2l, &hi_2l, w, h, &lines_2l, 2_000, &mut out_2l);
    assert_eq!(px(&out_2l, 9, 0), 220);
    assert_eq!(px(&out_2l, 9, 3), 220);

    // 7. 異常 custom_token_weights 6 種の検証
    let weights = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, -5.0, 1e308];
    let w_tokens = tokenize_subtitle_for_karaoke(
        "一|二|三|四|五|六",
        KaraokeMode::Word,
        0,
        6_000,
        Some(&weights),
    );
    assert_eq!(w_tokens.len(), 6);
    for (idx, tok) in w_tokens.iter().take(5).enumerate() {
        assert_eq!(
            tok.weight, 1.0,
            "異常重み[{idx}]は既定文字重み 1.0 にフォールバックすること"
        );
    }
    assert_eq!(
        w_tokens[5].weight, 20.0,
        "1e308 は上限 20.0 にクランプされること"
    );
}

#[test]
fn s3_markers_min_beat_interval_edge_cases_and_validation() {
    let sr = 22_050_u32;

    // 1. min_beat_interval_ms = 1000 の 60 BPM トラック
    let track_60 = synthesize_click_track(60.0, 12.0, sr);
    let opts_1000 = BeatDetectionOptions {
        min_beat_interval_ms: 1_000,
        ..BeatDetectionOptions::default()
    };
    let res_60 = estimate_beats_from_mono_pcm("click_60.wav", &track_60, sr, &opts_1000)
        .expect("60 BPM with min_beat_interval_ms=1000 succeeds");
    assert!(
        (res_60.estimated_bpm - 60.0).abs() <= 2.0,
        "~60 BPM を検出すること (got {})",
        res_60.estimated_bpm
    );
    assert!(
        res_60.beat_times_ms.len() >= 6,
        "複数の拍が検出されること (got {})",
        res_60.beat_times_ms.len()
    );
    for pair in res_60.beat_times_ms.windows(2) {
        let gap = pair[1].saturating_sub(pair[0]);
        assert!(
            (900..=1_100).contains(&gap),
            "60 BPM の隣接拍間隔が ~1000ms であること (got {gap}ms)"
        );
    }

    // 2. min_beat_interval_ms > 1000 (境界 1001 を含む) では制約違反せず空結果を返す
    let track_120 = synthesize_click_track(120.0, 8.0, sr);
    for interval in [1_001_u32, 1_200, 1_500, 2_000] {
        let opts = BeatDetectionOptions {
            min_beat_interval_ms: interval,
            ..BeatDetectionOptions::default()
        };
        let res = estimate_beats_from_mono_pcm("click_120.wav", &track_120, sr, &opts)
            .expect("long min_beat_interval_ms succeeds cleanly");
        assert_detected_beats_empty(&res, &format!("min_beat_interval_ms={interval}"));
    }

    // 3. sample_rate == 0 および不正 BeatDetectionOptions は Err
    let def_opts = BeatDetectionOptions::default();
    assert!(estimate_beats_from_mono_pcm("zero_sr.wav", &track_120, 0, &def_opts).is_err());
    for bad_sens in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, 10.1] {
        let opts = BeatDetectionOptions {
            sensitivity: bad_sens,
            ..BeatDetectionOptions::default()
        };
        assert!(
            opts.validate().is_err(),
            "sensitivity={bad_sens} は拒否されること"
        );
    }
    for bad_int in [79_u32, 2_001] {
        let opts = BeatDetectionOptions {
            min_beat_interval_ms: bad_int,
            ..BeatDetectionOptions::default()
        };
        assert!(
            opts.validate().is_err(),
            "min_beat_interval_ms={bad_int} は拒否されること"
        );
    }
    let zero_dur_opts = BeatDetectionOptions {
        max_duration_ms: Some(0),
        ..BeatDetectionOptions::default()
    };
    assert!(zero_dur_opts.validate().is_err());

    // 4. 極端サンプルレート・空・極短・無音・DC・単一インパルス
    for (label, samples, rate) in [
        ("sr_1", &track_120[..100], 1_u32),
        ("sr_max", &track_120[..100], u32::MAX),
        ("empty", &[][..], sr),
        ("short_3", &[0.5_f32, -0.5, 0.5][..], sr),
    ] {
        let res = estimate_beats_from_mono_pcm(label, samples, rate, &def_opts)
            .unwrap_or_else(|e| panic!("{label} succeeds cleanly: {e:?}"));
        assert_detected_beats_empty(&res, label);
    }
    let silence = vec![0.0_f32; sr as usize * 4];
    let dc = vec![0.5_f32; sr as usize * 4];
    let mut impulse = vec![0.0_f32; sr as usize * 4];
    impulse[sr as usize * 2] = 1.0;
    for (label, buf) in [("silence", &silence), ("dc", &dc), ("impulse", &impulse)] {
        let res = estimate_beats_from_mono_pcm(label, buf, sr, &def_opts)
            .unwrap_or_else(|e| panic!("{label} succeeds cleanly: {e:?}"));
        assert_detected_beats_empty(&res, label);
    }

    // 5. TimelineMarker::validate() 拍番号 0 拒否・正当値受理
    let mut m_zero_beat =
        TimelineMarker::new("m0", 1_000, "不正拍", "#38bdf8", TimelineMarkerKind::Beat);
    m_zero_beat.beat_in_bar = Some(0);
    assert!(
        m_zero_beat.validate().is_err(),
        "beat_in_bar == Some(0) は拒否されること"
    );

    let mut m_valid_1 =
        TimelineMarker::new("m1", 1_000, "1拍目", "#f59e0b", TimelineMarkerKind::Beat);
    m_valid_1.beat_in_bar = Some(1);
    assert!(m_valid_1.validate().is_ok());

    let mut m_valid_4 =
        TimelineMarker::new("m4", 2_500, "4拍目", "#38bdf8", TimelineMarkerKind::Beat);
    m_valid_4.beat_in_bar = Some(4);
    assert!(m_valid_4.validate().is_ok());

    let m_legacy = TimelineMarker::new("ml", 500, "手動", "#38bdf8", TimelineMarkerKind::Manual);
    assert!(m_legacy.validate().is_ok());

    let m_blank_id = TimelineMarker::new("   ", 500, "空ID", "#38bdf8", TimelineMarkerKind::Manual);
    assert!(m_blank_id.validate().is_err());

    let m_bad_color =
        TimelineMarker::new("mc", 500, "不正色", "not-a-hex", TimelineMarkerKind::Manual);
    assert!(m_bad_color.validate().is_err());
}
