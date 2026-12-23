//! 利用者シナリオ: SRT 字幕ファイル読み込みの空白区切り行・1〜2桁小数秒補完（Issue #777）。
//!
//! 正本: `docs/system/scenarios/srt-import-whitespace-fractional-777.md`

use shitateya_core::features::timeline::domain::{export_cues_to_srt, import_cues_from_srt};

#[test]
fn scenario_srt_import_handles_whitespace_separators_and_fractional_ms() {
    // 1. 半角空白・タブ・全角空白のみを含む区切り行で 4 件に分離されること
    let srt_ws = "\u{feff}1\r\n00:00:01,000 --> 00:00:02,000\r\n一行目\r\n   \r\n2\r\n00:00:02,500 --> 00:00:03,500\r\n二行目\r\n\t\r\n3\r\n00:00:04,000 --> 00:00:05,000\r\n三行目\r\n\u{3000}\r\n4\r\n00:00:05,500 --> 00:00:06,500\r\n四行目\r\n";
    let cues_ws = import_cues_from_srt(srt_ws).expect("import ws-separated srt");
    println!(
        "WS_COUNT={} TEXTS={:?}",
        cues_ws.len(),
        cues_ws.iter().map(|c| c.text.as_str()).collect::<Vec<_>>()
    );
    assert_eq!(cues_ws.len(), 4, "4件に分離されること");
    assert_eq!(cues_ws[0].text, "一行目");
    assert_eq!(cues_ws[1].text, "二行目");
    assert_eq!(cues_ws[2].text, "三行目");
    assert_eq!(cues_ws[3].text, "四行目");
    for cue in &cues_ws {
        assert!(!cue.text.contains("-->"), "本文に時刻表記が混入しないこと");
    }

    // 2. 1〜3桁小数秒が本来のミリ秒値へ変換されること
    let srt_frac = "\
1
00:00:01,5 --> 00:00:02,50
小数一桁・二桁

2
00:00:03.05 --> 00:00:04,234
先頭ゼロ・三桁
";
    let cues_frac = import_cues_from_srt(srt_frac).expect("import fractional srt");
    println!(
        "FRAC_TIMES=({},{}),({},{})",
        cues_frac[0].start_ms, cues_frac[0].end_ms, cues_frac[1].start_ms, cues_frac[1].end_ms
    );
    assert_eq!(cues_frac[0].start_ms, 1_500);
    assert_eq!(cues_frac[0].end_ms, 2_500);
    assert_eq!(cues_frac[1].start_ms, 3_050);
    assert_eq!(cues_frac[1].end_ms, 4_234);

    // 3. 不正な小数秒（空・4桁・符号付き・数字以外）は安全に拒否されること
    for bad in [
        "1\n00:00:01, --> 00:00:02,000\n空小数\n",
        "1\n00:00:01,1234 --> 00:00:02,000\n四桁小数\n",
        "1\n00:00:01,+50 --> 00:00:02,000\n符号付き小数\n",
        "1\n00:00:01,-50 --> 00:00:02,000\n負符号小数\n",
        "1\n00:00:01,5a --> 00:00:02,000\n非数字小数\n",
        "1\n00:00:01,５ --> 00:00:02,000\n全角数字小数\n",
    ] {
        assert!(
            import_cues_from_srt(bad).is_err(),
            "不正な小数秒は拒否されること: {bad:?}"
        );
    }

    // 4. 通常の 3 桁 SRT 往復互換
    let exported = export_cues_to_srt(&cues_ws);
    let roundtrip = import_cues_from_srt(&exported).expect("roundtrip");
    assert_eq!(roundtrip.len(), cues_ws.len());
    for (a, b) in cues_ws.iter().zip(roundtrip.iter()) {
        assert_eq!(a.start_ms, b.start_ms);
        assert_eq!(a.end_ms, b.end_ms);
        assert_eq!(a.text, b.text);
    }
}
