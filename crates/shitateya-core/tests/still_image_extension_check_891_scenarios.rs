use shitateya_core::features::timeline::domain::is_still_image_path;

#[test]
fn still_image_path_check_rejects_extensionless_and_dotfiles_and_trims_whitespace() {
    let cases: &[(&str, bool, &str)] = &[
        // 1. 通常の対応静止画ファイル（7形式）
        ("frame.png", true, "normal_png"),
        ("/assets/bg.JPG", true, "upper_jpg"),
        ("C:\\img\\cut.webp", true, "win_sep_webp"),
        ("/assets/a.b.tiff", true, "multi_dot_tiff"),
        ("/assets/pic.jpeg", true, "normal_jpeg"),
        ("/assets/map.bmp", true, "normal_bmp"),
        ("/assets/scan.tif", true, "normal_tif"),
        // 2. 前後空白を含む対応静止画ファイル
        ("/path/frame.png ", true, "trailing_space"),
        ("  bg.JPG\t", true, "leading_and_tab"),
        // 3. 拡張子なし・形式名と同名のファイル名
        ("png", false, "bare_png"),
        ("jpg", false, "bare_jpg"),
        ("jpeg", false, "bare_jpeg"),
        ("webp", false, "bare_webp"),
        ("bmp", false, "bare_bmp"),
        ("tif", false, "bare_tif"),
        ("tiff", false, "bare_tiff"),
        ("/dir/png", false, "dir_no_ext_png"),
        ("C:\\dir\\jpg", false, "win_dir_no_ext_jpg"),
        // 4. 本体を持たない隠しファイル名
        (".png", false, "dotfile_png"),
        (".jpg", false, "dotfile_jpg"),
        (".webp", false, "dotfile_webp"),
        ("/dir/.jpeg", false, "dir_dotfile_jpeg"),
        ("C:\\dir\\.tiff", false, "win_dir_dotfile_tiff"),
        // 5. 別拡張子・空文字・フォルダ名
        ("frame.png.mp4", false, "double_ext_mp4"),
        ("dir.png/clip", false, "dot_in_dir_only"),
        ("", false, "empty"),
        ("   ", false, "spaces_only"),
        (".", false, "single_dot"),
        ("..", false, "double_dot"),
        ("frame.png/", false, "trailing_slash"),
        ("frame.png/ ", false, "trailing_slash_space"),
    ];

    let mut failures = Vec::new();
    for &(path, expected, label) in cases {
        let actual = is_still_image_path(path);
        println!("CASE {label}: path={path:?} actual={actual} expected={expected}");
        if actual != expected {
            failures.push(format!(
                "{label} ({path:?}): actual={actual}, expected={expected}"
            ));
        }
    }

    assert!(
        failures.is_empty(),
        "is_still_image_path mismatches:\n{}",
        failures.join("\n")
    );
}
