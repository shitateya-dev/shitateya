//! 利用者シナリオ: 連番画像ファイル名判定における隠しファイル除外と空白除去（Issue #1029）。

use shitateya_core::features::timeline::domain::{is_png_filename, parse_sequence_filename};

#[test]
fn scenario_1_extension_only_dotfiles_are_rejected_consistently() {
    let cases = [".png", ".PNG", "/tmp/.png", r"C:\shots\.png", " .png "];
    for raw in cases {
        let is_png = is_png_filename(raw);
        let parsed = parse_sequence_filename(raw);
        println!(
            "SCENARIO1 raw={raw:?} is_png={is_png} parsed_is_some={}",
            parsed.is_some()
        );
        assert!(
            !is_png,
            "本体名のない拡張子だけのファイルが PNG 判定を通過しました: {raw:?}"
        );
        assert!(
            parsed.is_none(),
            "本体名のない拡張子だけのファイルが連番解析を通過しました: {raw:?}"
        );
    }
}

#[test]
fn scenario_2_whitespace_padded_png_sequence_names_are_accepted() {
    let cases = [
        ("  cel_1.png  ", 1_u64),
        (r"  /shots/cell_0007.PNG  ", 7_u64),
    ];
    for (raw, expected_num) in cases {
        let is_png = is_png_filename(raw);
        let parsed = parse_sequence_filename(raw);
        let parsed_num = parsed.as_ref().map(|p| p.number);
        println!("SCENARIO2 raw={raw:?} is_png={is_png} parsed_num={parsed_num:?}");
        assert!(
            is_png,
            "前後空白付きの正規 PNG ファイル名が拒否されました: {raw:?}"
        );
        assert_eq!(
            parsed_num,
            Some(expected_num),
            "前後空白付きの正規 PNG 連番が解析できませんでした: {raw:?}"
        );
    }
}

#[test]
fn scenario_3_normal_sequence_and_non_png_names_are_unchanged() {
    assert!(is_png_filename("cel_1.png"));
    assert_eq!(
        parse_sequence_filename("cel_1.png").map(|p| p.number),
        Some(1)
    );
    assert!(is_png_filename("cell_0010.png"));
    assert_eq!(
        parse_sequence_filename("cell_0010.png").map(|p| (p.number, p.pad_width)),
        Some((10, 4))
    );
    assert!(!is_png_filename("notes.txt"));
    assert!(parse_sequence_filename("notes.txt").is_none());
}
