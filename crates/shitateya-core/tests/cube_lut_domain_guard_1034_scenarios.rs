//! 利用者シナリオ: 色変換ファイル（LUT）の極端な入力範囲検出と適用時保護（Issue #1034）。

use shitateya_core::features::timeline::domain::{
    apply_cube_lut_rgba, parse_cube_lut, CubeLutKind, ParsedCubeLut,
};

fn build_3d_cube_text(domain_min: &str, domain_max: &str) -> String {
    format!(
        "TITLE \"Test3D\"\n\
         LUT_3D_SIZE 2\n\
         DOMAIN_MIN {domain_min}\n\
         DOMAIN_MAX {domain_max}\n\
         0.0 0.0 0.0\n\
         1.0 0.0 0.0\n\
         0.0 1.0 0.0\n\
         1.0 1.0 0.0\n\
         0.0 0.0 1.0\n\
         1.0 0.0 1.0\n\
         0.0 1.0 1.0\n\
         1.0 1.0 1.0\n"
    )
}

#[test]
fn scenario_1_extreme_domain_ranges_are_rejected_at_parse_time() {
    let wide_cube = build_3d_cube_text("-2e38 0.0 0.0", "2e38 1.0 1.0");
    let narrow_cube = build_3d_cube_text("0.0 0.0 0.0", "1e-42 1.0 1.0");

    let res_wide = parse_cube_lut(&wide_cube, "wide", "Wide");
    let res_narrow = parse_cube_lut(&narrow_cube, "narrow", "Narrow");

    println!(
        "SCENARIO1 wide_is_err={} narrow_is_err={}",
        res_wide.is_err(),
        res_narrow.is_err()
    );

    assert!(
        res_wide.is_err(),
        "範囲幅が単精度上限を超える LUT が読み込みを通過しました"
    );
    assert!(
        res_narrow.is_err(),
        "変換倍率が非有限になる極小範囲の LUT が読み込みを通過しました"
    );
}

#[test]
fn scenario_2_invalid_direct_lut_never_corrupts_pixels_to_black() {
    let narrow_lut = ParsedCubeLut {
        id: "bad_narrow".to_string(),
        title: "BadNarrow".to_string(),
        kind: CubeLutKind::Lut3d,
        size: 2,
        domain_min: [0.0, 0.0, 0.0],
        domain_max: [1e-42, 1.0, 1.0],
        data: vec![
            0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0, 1.0, 0.0,
            1.0, 0.0, 1.0, 1.0, 1.0, 1.0, 1.0,
        ],
    };

    let mut rgba_3d = vec![128_u8, 128, 128, 255];
    apply_cube_lut_rgba(&mut rgba_3d, &narrow_lut, 1.0);

    let bad_size_lut = ParsedCubeLut {
        id: "bad_size".to_string(),
        title: "BadSize".to_string(),
        kind: CubeLutKind::Lut3d,
        size: 1,
        domain_min: [0.0; 3],
        domain_max: [1.0; 3],
        data: vec![0.0, 0.0, 0.0],
    };
    let mut rgba_bad_size = vec![128_u8, 128, 128, 255];
    apply_cube_lut_rgba(&mut rgba_bad_size, &bad_size_lut, 1.0);

    println!("SCENARIO2 rgba_3d={rgba_3d:?} rgba_bad_size={rgba_bad_size:?}");

    assert_eq!(
        rgba_3d,
        vec![128, 128, 128, 255],
        "不正範囲 LUT の直接適用で画素が黒つぶれ・破損しました: {rgba_3d:?}"
    );
    assert_eq!(
        rgba_bad_size,
        vec![128, 128, 128, 255],
        "サイズ不足 LUT の直接適用で画素が破損しました: {rgba_bad_size:?}"
    );
}

#[test]
fn scenario_3_normal_3d_and_1d_luts_remain_unchanged() {
    let cube_3d = build_3d_cube_text("0.0 0.0 0.0", "1.0 1.0 1.0");
    let lut_3d = parse_cube_lut(&cube_3d, "id3d", "Identity3D").expect("parse 3d identity");
    let mut px_3d = vec![64_u8, 128, 192, 255];
    apply_cube_lut_rgba(&mut px_3d, &lut_3d, 1.0);

    let cube_1d = "TITLE \"Identity1D\"\nLUT_1D_SIZE 2\n0.0 0.0 0.0\n1.0 1.0 1.0\n";
    let lut_1d = parse_cube_lut(cube_1d, "id1d", "Identity1D").expect("parse 1d identity");
    let mut px_1d = vec![64_u8, 128, 192, 255];
    apply_cube_lut_rgba(&mut px_1d, &lut_1d, 1.0);

    println!("SCENARIO3 px_3d={px_3d:?} px_1d={px_1d:?}");
    assert_eq!(px_3d, vec![64, 128, 192, 255]);
    assert_eq!(px_1d, vec![64, 128, 192, 255]);
}
