use shitateya_core::features::timeline::domain::model3d::is_model3d_path;

#[test]
fn model3d_path_check_rejects_extensionless_and_dotfiles_and_trims_whitespace() {
    let cases: &[(&str, bool, &str)] = &[
        // 1. 通常の対応立体モデルファイル
        ("hero.glb", true, "normal_glb"),
        ("/assets/sub/hero.GLB", true, "upper_ext"),
        ("C:\\models\\prop.obj", true, "win_sep_obj"),
        ("/assets/a.b.stl", true, "multi_dot_stl"),
        ("/assets/scene.gltf", true, "normal_gltf"),
        // 2. 前後空白を含む対応立体モデルファイル
        ("/path/model.glb ", true, "trailing_space"),
        ("  hero.OBJ\t", true, "leading_and_tab"),
        // 3. 拡張子なし・形式名と同名のファイル名
        ("glb", false, "bare_glb"),
        ("gltf", false, "bare_gltf"),
        ("obj", false, "bare_obj"),
        ("stl", false, "bare_stl"),
        ("/dir/obj", false, "dir_no_ext_obj"),
        ("C:\\dir\\stl", false, "win_dir_no_ext_stl"),
        // 4. 本体を持たない隠しファイル名
        (".glb", false, "dotfile_glb"),
        (".gltf", false, "dotfile_gltf"),
        (".obj", false, "dotfile_obj"),
        (".stl", false, "dotfile_stl"),
        ("/dir/.gltf", false, "dir_dotfile_gltf"),
        ("C:\\dir\\.obj", false, "win_dir_dotfile_obj"),
        // 5. 別拡張子・空文字・フォルダ名
        ("model.glb.png", false, "double_ext_png"),
        ("dir.glb/texture", false, "dot_in_dir_only"),
        ("", false, "empty"),
        ("   ", false, "spaces_only"),
        (".", false, "single_dot"),
        ("..", false, "double_dot"),
        ("model.glb/", false, "trailing_slash"),
        ("model.glb/ ", false, "trailing_slash_space"),
    ];

    let mut failures = Vec::new();
    for &(path, expected, label) in cases {
        let actual = is_model3d_path(path);
        println!("CASE {label}: path={path:?} actual={actual} expected={expected}");
        if actual != expected {
            failures.push(format!(
                "{label} ({path:?}): actual={actual}, expected={expected}"
            ));
        }
    }

    assert!(
        failures.is_empty(),
        "is_model3d_path mismatches:\n{}",
        failures.join("\n")
    );
}
