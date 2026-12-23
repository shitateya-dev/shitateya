//! 利用者シナリオ: 写真書き出し・選択範囲ぼかし／色調カーブ・マスク切替・破損案内・共有素材保護（Issue #627）
//!
//! 正本: docs/system/scenarios/photo-render-parity-627.md

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use psd::Psd;
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::asset_library::domain::{
    AssetCreationRecipe, AssetLibraryQuery, SaveAssetToLibraryRequest,
    UpdateAssetLibraryEntryRequest,
};
use shitateya_core::features::project::domain::{
    BrushStrokeMode, CanvasSpec, LayerBrushStroke, LayerKind, ProductionDeliverableKind,
};
use shitateya_core::features::render::domain::{
    build_retouch_psd_document, composite_retouch_scene, export_psd_bytes, AlphaMaskSpec,
    BrushPoint, BrushStrokeSpec, BrushTarget, CurvePoint, DecodedLayerImage, ImageExportFormat,
    ImageExportOptions, LayerEffectSpec, LayerTransformSpec, ProLayerSpec, RenderAdjustment,
    RetouchLayerSpec, RetouchRenderRequest, SelectionSpec, ToneCurveSpec,
};

static DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_photo_parity_627_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create scratch dir");
        Self { root }
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn save_png(path: &Path, img: &RgbaImage) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create png parent");
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("save fixture png");
}

fn mean_rgb(img: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> [f64; 3] {
    let mut sum = [0.0_f64; 3];
    let mut count = 0.0_f64;
    for y in y0..y1 {
        for x in x0..x1 {
            let p = img.get_pixel(x, y).0;
            sum[0] += f64::from(p[0]);
            sum[1] += f64::from(p[1]);
            sum[2] += f64::from(p[2]);
            count += 1.0;
        }
    }
    [sum[0] / count, sum[1] / count, sum[2] / count]
}

fn mean_alpha(img: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> f64 {
    let mut sum = 0.0_f64;
    let mut count = 0.0_f64;
    for y in y0..y1 {
        for x in x0..x1 {
            sum += f64::from(img.get_pixel(x, y).0[3]);
            count += 1.0;
        }
    }
    sum / count
}

fn make_retouch_layer(id: &str) -> RetouchLayerSpec {
    RetouchLayerSpec::from(ProLayerSpec {
        id: id.to_string(),
        visible: true,
        opacity: 1.0,
        blend_mode_key: "normal".to_string(),
        source_path: None,
        adjustment: RenderAdjustment::default(),
        color_preset: None,
        transform: LayerTransformSpec::default(),
        effects: Vec::new(),
    })
}

fn bright_lift_curve() -> ToneCurveSpec {
    ToneCurveSpec {
        rgb: vec![
            CurvePoint::new(0.0, 0.25),
            CurvePoint::new(0.5, 0.85),
            CurvePoint::new(1.0, 1.0),
        ],
        ..ToneCurveSpec::default()
    }
}

fn max_channel_diff(a: &[u8], b: &[u8], w: u32, x0: u32, y0: u32, x1: u32, y1: u32) -> u8 {
    let mut max_d = 0_u8;
    for y in y0..y1 {
        for x in x0..x1 {
            let idx = ((y * w + x) * 4) as usize;
            for c in 0..4 {
                max_d = max_d.max(a[idx + c].abs_diff(b[idx + c]));
            }
        }
    }
    max_d
}

fn assert_corrupt_sht_ja_error(msg: &str, expected_filename: &str, context: &str) {
    assert!(
        msg.contains(expected_filename),
        "[{context}] エラーにファイル名 '{expected_filename}' が含まれていません: {msg}"
    );
    assert!(
        msg.contains("破損") || msg.contains("途中切れ"),
        "[{context}] エラーに破損・途中切れの案内がありません: {msg}"
    );
    assert!(
        msg.contains("バックアップ") || msg.contains("復元"),
        "[{context}] エラーにバックアップ復元案内がありません: {msg}"
    );
    assert!(
        !msg.contains("Deserialize '") && !msg.contains("stream did not contain valid UTF-8"),
        "[{context}] 生の英語エラー文言が露出しています: {msg}"
    );
}

/// シナリオ 1: 透過・半透明画像の JPEG 白背景合成と PNG/WebP 透過保持
#[test]
fn s1_jpeg_transparent_background_matting_and_png_webp_alpha() {
    let scratch = ScratchDir::new("s1_jpeg");
    let src_path = scratch.path("rgba_blocks.png");

    // 96x64 4 quadrant layout:
    //   top-left  (0..48,  0..32): 完全透過・黒隠し RGB (0, 0, 0, 0)
    //   top-right (48..96, 0..32): 完全透過・有色隠し RGB (0, 255, 0, 0)
    //   bot-left  (0..48, 32..64): 半透明の赤 (255, 0, 0, 128)
    //   bot-right (48..96,32..64): 不透明の青 (0, 0, 255, 255)
    let mut img = RgbaImage::new(96, 64);
    for y in 0..64 {
        for x in 0..96 {
            let px = match (x >= 48, y >= 32) {
                (false, false) => Rgba([0, 0, 0, 0]),
                (true, false) => Rgba([0, 255, 0, 0]),
                (false, true) => Rgba([255, 0, 0, 128]),
                (true, true) => Rgba([0, 0, 255, 255]),
            };
            img.put_pixel(x, y, px);
        }
    }
    save_png(&src_path, &img);

    let app = ShitateyaApp::default();
    let created = app
        .create_project(
            "透過書き出し検証".to_string(),
            CanvasSpec {
                width: 96,
                height: 64,
                fps: 30,
                background_hex: "#00000000".to_string(),
            },
            "test",
        )
        .expect("create project");
    let pid = created.document.id;
    app.add_layer(
        &pid,
        "透過素材".to_string(),
        LayerKind::Image,
        Some(src_path.to_string_lossy().into_owned()),
        "test",
    )
    .expect("add layer");

    let jpg_path = scratch.path("out.jpg");
    let jpg_resized_path = scratch.path("out_resized.jpg");
    let png_path = scratch.path("out.png");
    let webp_path = scratch.path("out.webp");

    app.export_project_image_with_options(
        &pid,
        &jpg_path.to_string_lossy(),
        ImageExportFormat::Jpeg,
        &ImageExportOptions {
            quality: Some(95),
            ..Default::default()
        },
    )
    .expect("export jpeg");

    app.export_project_image_with_options(
        &pid,
        &jpg_resized_path.to_string_lossy(),
        ImageExportFormat::Jpeg,
        &ImageExportOptions {
            quality: Some(95),
            output_width: Some(48),
            output_height: Some(32),
            ..Default::default()
        },
    )
    .expect("export resized jpeg");

    app.export_project_image_with_options(
        &pid,
        &png_path.to_string_lossy(),
        ImageExportFormat::Png,
        &ImageExportOptions::default(),
    )
    .expect("export png");

    app.export_project_image_with_options(
        &pid,
        &webp_path.to_string_lossy(),
        ImageExportFormat::Webp,
        &ImageExportOptions::default(),
    )
    .expect("export webp");

    let jpg = image::open(&jpg_path).expect("decode jpeg").to_rgba8();
    let tl = mean_rgb(&jpg, 10, 8, 36, 22);
    let tr = mean_rgb(&jpg, 58, 8, 84, 22);
    let bl = mean_rgb(&jpg, 10, 40, 36, 54);
    let br = mean_rgb(&jpg, 58, 40, 84, 54);

    assert!(
        tl[0] >= 250.0 && tl[1] >= 250.0 && tl[2] >= 250.0,
        "完全透過（黒隠しRGB）が白背景合成されていません: {tl:?}"
    );
    assert!(
        tr[0] >= 250.0 && tr[1] >= 250.0 && tr[2] >= 250.0,
        "完全透過（有色隠しRGB）が白背景合成されていません: {tr:?}"
    );
    assert!(
        bl[0] >= 245.0 && (115.0..=145.0).contains(&bl[1]) && (115.0..=145.0).contains(&bl[2]),
        "半透明赤が白背景へストレートアルファ合成されていません: {bl:?}"
    );
    assert!(
        br[0] <= 15.0 && br[1] <= 15.0 && br[2] >= 240.0,
        "不透明青が維持されていません: {br:?}"
    );

    // 縮小リサイズあり JPEG: 白背景合成後にリサイズするため、有色隠し緑 (0,255,0,0) と青の境界に緑滲み・黒フリンジが出ない
    let jpg_r = image::open(&jpg_resized_path)
        .expect("decode resized jpeg")
        .to_rgba8();
    let r_tr = mean_rgb(&jpg_r, 28, 3, 44, 11);
    assert!(
        r_tr[0] >= 250.0 && r_tr[1] >= 250.0 && r_tr[2] >= 250.0,
        "リサイズ JPEG の透過領域が白ではありません: {r_tr:?}"
    );
    // 有色隠し緑領域の真下の境界 (x in 28..44, y=15..16)
    for y in 14..18 {
        for x in 28..44 {
            let p = jpg_r.get_pixel(x, y).0;
            // 白と青の合成なら G ≈ R <= B の範囲に収まり、G が R を大きく上回って緑に滲むことはない
            assert!(
                f64::from(p[1]) <= f64::from(p[0]) + 18.0,
                "リサイズ JPEG 境界 ({x},{y}) に有色透明RGBの緑滲みがあります: {p:?}"
            );
            // また白と青の中間は黒 (0,0,0) に落ちない（R+G+B >= 200）
            assert!(
                u32::from(p[0]) + u32::from(p[1]) + u32::from(p[2]) >= 200,
                "リサイズ JPEG 境界 ({x},{y}) に黒フリンジがあります: {p:?}"
            );
        }
    }

    // PNG / WebP は透過値を保持
    for (label, path) in [("PNG", &png_path), ("WebP", &webp_path)] {
        let decoded = image::open(path).expect("decode lossless").to_rgba8();
        let a_tl = mean_alpha(&decoded, 10, 8, 36, 22);
        let a_bl = mean_alpha(&decoded, 10, 40, 36, 54);
        let a_br = mean_alpha(&decoded, 58, 40, 84, 54);
        assert!(
            a_tl <= 0.5,
            "{label} の完全透過アルファが失われています: {a_tl}"
        );
        assert!(
            (126.0..=130.0).contains(&a_bl),
            "{label} の半透明赤アルファが失われています: {a_bl}"
        );
        assert!(
            a_br >= 254.5,
            "{label} の不透明青アルファが失われています: {a_br}"
        );
    }
}

/// シナリオ 2: 通常レイヤーの GaussianBlur・ToneCurve の選択範囲クリッピング
#[test]
fn s2_individual_layer_blur_and_tone_curve_selection_clipping() {
    let w = 96_u32;
    let h = 48_u32;
    let mut raw = vec![0_u8; (w * h * 4) as usize];
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            // 左半分 (x=20) と右半分 (x=60) の双方にシャープな明暗境界を置く
            let rgb = if x < 20 {
                [220, 40, 40]
            } else if x < 60 {
                [30, 60, 220]
            } else {
                [245, 240, 230]
            };
            raw[idx] = rgb[0];
            raw[idx + 1] = rgb[1];
            raw[idx + 2] = rgb[2];
            raw[idx + 3] = 255;
        }
    }
    let decoded = DecodedLayerImage {
        width: w,
        height: h,
        rgba8: raw,
    };

    let render = |layer: RetouchLayerSpec| -> Vec<u8> {
        let req = RetouchRenderRequest {
            project_id: "s2".to_string(),
            revision: 1,
            width: w,
            height: h,
            background_hex: "#00000000".to_string(),
            layers: vec![layer],
            master_adjustment: RenderAdjustment::default(),
            master_preset: None,
            tone_curve: None,
            selection: None,
            crop: None,
        };
        composite_retouch_scene(&req, &[Some(decoded.clone())])
            .expect("composite")
            .to_rgba8()
    };

    let base_px = render(make_retouch_layer("base"));

    // --- ケース A: GaussianBlur + feather=0 矩形選択（内側 x in [44, 84) に x=60 の高コントラスト境界を含む） ---
    let sel_right = SelectionSpec::rectangle(44.0, 0.0, 40.0, h as f32, 0.0);
    let mut blur_sel_layer = make_retouch_layer("blur_sel");
    blur_sel_layer.selection = Some(sel_right.clone());
    blur_sel_layer
        .base
        .effects
        .push(LayerEffectSpec::GaussianBlur { radius: 6.0 });
    let blur_sel_px = render(blur_sel_layer);

    let blur_out_diff = max_channel_diff(&blur_sel_px, &base_px, w, 0, 0, 44, h);
    let blur_in_diff = max_channel_diff(&blur_sel_px, &base_px, w, 56, 8, 64, h - 8);
    assert_eq!(
        blur_out_diff, 0,
        "GaussianBlur が選択範囲外（非選択境界 x=20 含む）へ漏れています: max_diff={blur_out_diff}"
    );
    assert!(
        blur_in_diff > 40,
        "GaussianBlur が選択範囲内の境界 x=60 をぼかしていません: max_diff={blur_in_diff}"
    );

    // --- ケース B: ToneCurve + feather=0 矩形選択 ---
    let mut curve_sel_layer = make_retouch_layer("curve_sel");
    curve_sel_layer.selection = Some(sel_right.clone());
    curve_sel_layer
        .base
        .effects
        .push(LayerEffectSpec::ToneCurve(bright_lift_curve()));
    let curve_sel_px = render(curve_sel_layer);

    let mut curve_full_layer = make_retouch_layer("curve_full");
    curve_full_layer
        .base
        .effects
        .push(LayerEffectSpec::ToneCurve(bright_lift_curve()));
    let curve_full_px = render(curve_full_layer);

    assert_eq!(
        max_channel_diff(&curve_sel_px, &base_px, w, 0, 0, 44, h),
        0,
        "ToneCurve が選択範囲外へ漏れています"
    );
    assert_eq!(
        max_channel_diff(&curve_sel_px, &curve_full_px, w, 46, 0, 82, h),
        0,
        "ToneCurve の選択範囲内側が全面適用時と一致していません"
    );
    assert!(
        max_channel_diff(&curve_sel_px, &base_px, w, 46, 0, 56, h) > 30,
        "ToneCurve が選択範囲内を変化させていません"
    );

    // --- ケース C: feather_px > 0 の矩形選択（遠方外=0、境界=中間、遠方内=全面同等） ---
    let sel_feathered = SelectionSpec::rectangle(44.0, 0.0, 40.0, h as f32, 6.0);
    let mut curve_feather_layer = make_retouch_layer("curve_feather");
    curve_feather_layer.selection = Some(sel_feathered.clone());
    curve_feather_layer
        .base
        .effects
        .push(LayerEffectSpec::ToneCurve(bright_lift_curve()));
    let curve_feather_px = render(curve_feather_layer);

    assert_eq!(
        max_channel_diff(&curve_feather_px, &base_px, w, 0, 0, 32, h),
        0,
        "フェザー選択の遠方外側が変化しています"
    );
    assert_eq!(
        max_channel_diff(&curve_feather_px, &curve_full_px, w, 54, 10, 74, h - 10),
        0,
        "フェザー選択の遠方内側が全面適用と一致しません"
    );
    let edge_idx = ((24 * w + 44) * 4) as usize;
    let base_r = base_px[edge_idx];
    let full_r = curve_full_px[edge_idx];
    let feath_r = curve_feather_px[edge_idx];
    assert!(
        feath_r > base_r && feath_r < full_r,
        "フェザー境界画素が中間補間されていません: base={base_r}, feather={feath_r}, full={full_r}"
    );

    let mut blur_feather_layer = make_retouch_layer("blur_feather");
    blur_feather_layer.selection = Some(sel_feathered);
    blur_feather_layer
        .base
        .effects
        .push(LayerEffectSpec::GaussianBlur { radius: 6.0 });
    let blur_feather_px = render(blur_feather_layer);
    assert_eq!(
        max_channel_diff(&blur_feather_px, &base_px, w, 0, 0, 32, h),
        0,
        "フェザーぼかしの遠方外側が変化しています"
    );
    assert!(
        max_channel_diff(&blur_feather_px, &base_px, w, 56, 8, 64, h - 8) > 30,
        "フェザーぼかしの内側境界がぼけていません"
    );

    // --- ケース D: inverted: true ---
    let mut sel_inv = sel_right;
    sel_inv.inverted = true;
    let mut blur_inv_layer = make_retouch_layer("blur_inv");
    blur_inv_layer.selection = Some(sel_inv.clone());
    blur_inv_layer
        .base
        .effects
        .push(LayerEffectSpec::GaussianBlur { radius: 6.0 });
    let blur_inv_px = render(blur_inv_layer);
    assert_eq!(
        max_channel_diff(&blur_inv_px, &base_px, w, 46, 0, 82, h),
        0,
        "反転選択で GaussianBlur が矩形内側（非選択）に漏れています"
    );
    assert!(
        max_channel_diff(&blur_inv_px, &base_px, w, 16, 8, 24, h - 8) > 40,
        "反転選択で GaussianBlur が矩形外側境界 x=20 をぼかしていません"
    );

    let mut curve_inv_layer = make_retouch_layer("curve_inv");
    curve_inv_layer.selection = Some(sel_inv);
    curve_inv_layer
        .base
        .effects
        .push(LayerEffectSpec::ToneCurve(bright_lift_curve()));
    let curve_inv_px = render(curve_inv_layer);
    assert_eq!(
        max_channel_diff(&curve_inv_px, &base_px, w, 46, 0, 82, h),
        0,
        "反転選択で ToneCurve が矩形内側（非選択）に漏れています"
    );
    assert_eq!(
        max_channel_diff(&curve_inv_px, &curve_full_px, w, 0, 0, 42, h),
        0,
        "反転選択で ToneCurve が矩形外側へ全面適用されていません"
    );

    // --- ケース E: Paint / MaskHide / ToneCurve / GaussianBlur 併用 ---
    let mut combo_layer = make_retouch_layer("combo");
    combo_layer.selection = Some(SelectionSpec::rectangle(44.0, 0.0, 40.0, h as f32, 0.0));
    combo_layer.brush_strokes = vec![
        BrushStrokeSpec {
            target: BrushTarget::Paint,
            points: vec![BrushPoint::new(30.0, 24.0), BrushPoint::new(72.0, 24.0)],
            radius_px: 3.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#00ff00".to_string(),
            spacing: 0.25,
            selection: None,
        },
        BrushStrokeSpec {
            target: BrushTarget::MaskHide,
            points: vec![BrushPoint::new(60.0, 24.0)],
            radius_px: 10.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#000000".to_string(),
            spacing: 0.25,
            selection: None,
        },
    ];
    combo_layer
        .base
        .effects
        .push(LayerEffectSpec::ToneCurve(bright_lift_curve()));
    combo_layer
        .base
        .effects
        .push(LayerEffectSpec::BrushStroke(BrushStrokeSpec {
            target: BrushTarget::MaskReveal,
            points: vec![BrushPoint::new(60.0, 24.0)],
            radius_px: 10.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#ffffff".to_string(),
            spacing: 0.25,
            selection: None,
        }));
    combo_layer
        .base
        .effects
        .push(LayerEffectSpec::GaussianBlur { radius: 4.0 });
    let combo_px = render(combo_layer);
    assert_eq!(
        max_channel_diff(&combo_px, &base_px, w, 0, 0, 44, h),
        0,
        "併用ケース（Paint + MaskHide + ToneCurve + MaskReveal + GaussianBlur）で選択範囲外が変化しています"
    );
    let revealed_idx = ((24 * w + 60) * 4) as usize;
    assert!(
        combo_px[revealed_idx + 3] >= 250 && combo_px[revealed_idx + 1] > 180,
        "ToneCurve を挟んだ MaskReveal 後の緑 Paint が機能していません: {:?}",
        &combo_px[revealed_idx..revealed_idx + 4]
    );
    let blur_edge_diff = max_channel_diff(&combo_px, &base_px, w, 56, 4, 64, 10);
    assert!(
        blur_edge_diff > 30,
        "併用ケースの選択範囲内境界 x=60 で GaussianBlur が効いていません: diff={blur_edge_diff}"
    );
}

fn px_at(img: &RgbaImage, x: u32, y: u32) -> [u8; 4] {
    img.get_pixel(x, y).0
}

fn is_red(px: [u8; 4]) -> bool {
    px[0] > 210 && px[1] < 40 && px[2] < 40
}

fn is_blue(px: [u8; 4]) -> bool {
    px[0] < 40 && px[1] < 40 && px[2] > 210
}

fn is_green(px: [u8; 4]) -> bool {
    px[0] < 40 && px[1] > 180 && px[2] < 40
}

/// シナリオ 3: レイヤーマスクの無効化・反転の .sht 永続化とプレビュー／PNG／JPEG／PSD 一致
#[test]
fn s3_layer_mask_disabled_and_inverted_persistence_and_parity() {
    let scratch = ScratchDir::new("s3_mask");
    let w = 80_u32;
    let h = 64_u32;
    let bg_path = scratch.path("bg_blue.png");
    let fg_path = scratch.path("fg_red.png");
    save_png(
        &bg_path,
        &RgbaImage::from_pixel(w, h, Rgba([0, 0, 255, 255])),
    );
    save_png(
        &fg_path,
        &RgbaImage::from_pixel(w, h, Rgba([255, 0, 0, 255])),
    );

    let app = ShitateyaApp::default();
    let pid = app
        .create_project(
            "マスク切替検証".to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "test",
        )
        .expect("create project")
        .document
        .id;

    app.add_layer(
        &pid,
        "背景青".to_string(),
        LayerKind::Image,
        Some(bg_path.to_string_lossy().into_owned()),
        "test",
    )
    .expect("add bg");
    let fg_id = app
        .add_layer(
            &pid,
            "前景赤".to_string(),
            LayerKind::Image,
            Some(fg_path.to_string_lossy().into_owned()),
            "test",
        )
        .expect("add fg")
        .document
        .layers
        .last()
        .unwrap()
        .id
        .clone();

    // 3 領域構成:
    //   (22, 32) / (22, 20): MaskHide 内かつ MaskReveal 内（復元領域）
    //   (9, 32)  / (9, 20):  MaskHide 内・未復元（隠し領域）
    //   (62, 32) / (62, 20): マスク外
    //   y=32 に跨る緑 Paint ストローク（x=4..76）を先に描き、その上からマスクをかける
    app.append_layer_brush_stroke(
        &pid,
        &fg_id,
        LayerBrushStroke {
            id: "s_paint".to_string(),
            mode: BrushStrokeMode::Paint,
            color_hex: "#00ff00".to_string(),
            radius_px: 3.0,
            hardness: 1.0,
            opacity: 1.0,
            points: vec![(4.0, 32.0), (76.0, 32.0)],
            selection: None,
        },
        "test",
    )
    .expect("paint stroke");
    app.append_layer_brush_stroke(
        &pid,
        &fg_id,
        LayerBrushStroke {
            id: "s_hide".to_string(),
            mode: BrushStrokeMode::MaskHide,
            color_hex: "#000000".to_string(),
            radius_px: 20.0,
            hardness: 1.0,
            opacity: 1.0,
            points: vec![(22.0, 26.0)],
            selection: None,
        },
        "test",
    )
    .expect("mask hide");
    app.append_layer_brush_stroke(
        &pid,
        &fg_id,
        LayerBrushStroke {
            id: "s_reveal".to_string(),
            mode: BrushStrokeMode::MaskReveal,
            color_hex: "#ffffff".to_string(),
            radius_px: 8.0,
            hardness: 1.0,
            opacity: 1.0,
            points: vec![(22.0, 26.0)],
            selection: None,
        },
        "test",
    )
    .expect("mask reveal");

    let sht_path = scratch.path("mask_state.sht");

    // 4 状態すべてを保存 → 再読込 → プレビュー / PNG / JPEG / PSD バイナリ一致確認
    for (idx, (disabled, inverted)) in [(false, false), (true, false), (false, true), (true, true)]
        .into_iter()
        .enumerate()
    {
        app.set_layer_mask_options(&pid, &fg_id, disabled, inverted, "test")
            .expect("set mask options");
        app.save_project_to_path(&pid, &sht_path.to_string_lossy())
            .expect("save sht");

        let reopened = app
            .open_project_from_path(&sht_path.to_string_lossy(), "test")
            .expect("reopen sht");
        let rpid = reopened.document.id.clone();
        let rfg = reopened
            .document
            .layers
            .iter()
            .find(|l| l.id == fg_id)
            .expect("fg exists");
        assert_eq!(rfg.mask_disabled, disabled, "case {idx}: mask_disabled");
        assert_eq!(rfg.mask_inverted, inverted, "case {idx}: mask_inverted");

        let preview = app.render_project_preview(&rpid).expect("preview");
        let prev_img = image::load_from_memory(&preview.bytes)
            .expect("decode preview")
            .to_rgba8();

        let png_path = scratch.path(&format!("case_{idx}.png"));
        let jpg_path = scratch.path(&format!("case_{idx}.jpg"));
        let psd_path = scratch.path(&format!("case_{idx}.psd"));
        app.export_project_image(&rpid, &png_path.to_string_lossy(), ImageExportFormat::Png)
            .expect("export png");
        app.export_project_image_with_options(
            &rpid,
            &jpg_path.to_string_lossy(),
            ImageExportFormat::Jpeg,
            &ImageExportOptions {
                quality: Some(95),
                ..Default::default()
            },
        )
        .expect("export jpg");
        app.export_project_psd(&rpid, &psd_path.to_string_lossy())
            .expect("export psd");

        let png_img = image::open(&png_path).expect("decode png").to_rgba8();
        let jpg_img = image::open(&jpg_path).expect("decode jpg").to_rgba8();
        let psd_bytes = fs::read(&psd_path).expect("read psd");
        let psd = Psd::from_bytes(&psd_bytes).expect("parse psd");
        let psd_flat = RgbaImage::from_raw(w, h, psd.rgba()).expect("psd flat");
        // psd crate は上→下順なので前景赤が index 0
        let psd_fg_layer = RgbaImage::from_raw(w, h, psd.layers()[0].rgba()).expect("psd fg layer");

        assert_eq!(
            prev_img.as_raw(),
            png_img.as_raw(),
            "case {idx}: preview vs png"
        );
        assert_eq!(
            prev_img.as_raw(),
            psd_flat.as_raw(),
            "case {idx}: preview vs psd flat"
        );

        let expect_hidden_visible = disabled || inverted;
        let expect_outside_visible = disabled || !inverted;

        for (label, img) in [
            ("preview", &prev_img),
            ("png", &png_img),
            ("jpeg", &jpg_img),
            ("psd_flat", &psd_flat),
        ] {
            let p_hide = px_at(img, 9, 20);
            let p_reveal = px_at(img, 22, 20);
            let p_out = px_at(img, 62, 20);
            let pg_hide = px_at(img, 9, 32);
            let pg_reveal = px_at(img, 22, 32);
            let pg_out = px_at(img, 62, 32);

            if expect_hidden_visible {
                assert!(
                    is_red(p_hide),
                    "case {idx} {label}: hide area red: {p_hide:?}"
                );
                assert!(
                    is_green(pg_hide),
                    "case {idx} {label}: hide paint green: {pg_hide:?}"
                );
            } else {
                assert!(
                    is_blue(p_hide),
                    "case {idx} {label}: hide area blue: {p_hide:?}"
                );
                assert!(
                    is_blue(pg_hide),
                    "case {idx} {label}: hide paint blue: {pg_hide:?}"
                );
            }
            if expect_outside_visible {
                assert!(
                    is_red(p_reveal),
                    "case {idx} {label}: reveal area red: {p_reveal:?}"
                );
                assert!(
                    is_red(p_out),
                    "case {idx} {label}: outside area red: {p_out:?}"
                );
                assert!(
                    is_green(pg_reveal),
                    "case {idx} {label}: reveal paint green: {pg_reveal:?}"
                );
                assert!(
                    is_green(pg_out),
                    "case {idx} {label}: outside paint green: {pg_out:?}"
                );
            } else {
                assert!(
                    is_blue(p_reveal),
                    "case {idx} {label}: reveal area blue: {p_reveal:?}"
                );
                assert!(
                    is_blue(p_out),
                    "case {idx} {label}: outside area blue: {p_out:?}"
                );
                assert!(
                    is_blue(pg_reveal),
                    "case {idx} {label}: reveal paint blue: {pg_reveal:?}"
                );
                assert!(
                    is_blue(pg_out),
                    "case {idx} {label}: outside paint blue: {pg_out:?}"
                );
            }
        }

        // PSD 個別レイヤーレコードのアルファも一致
        let a_hide = px_at(&psd_fg_layer, 9, 20)[3];
        let a_out = px_at(&psd_fg_layer, 62, 20)[3];
        assert_eq!(
            a_hide == 255,
            expect_hidden_visible,
            "case {idx}: psd layer hide alpha={a_hide}"
        );
        assert_eq!(
            a_out == 255,
            expect_outside_visible,
            "case {idx}: psd layer out alpha={a_out}"
        );
    }

    // --- ロック保護: ロック中レイヤーのマスク切替は拒否され revision と描画が不変 ---
    let rev_before = app.get_project(&pid).unwrap().document.revision;
    let prev_before = app.render_project_preview(&pid).unwrap().bytes;
    app.set_layer_locked(&pid, &fg_id, true, "test")
        .expect("lock fg");
    let rev_locked = app.get_project(&pid).unwrap().document.revision;
    assert_eq!(rev_locked, rev_before + 1);
    assert!(app
        .set_layer_mask_options(&pid, &fg_id, false, false, "test")
        .is_err());
    let after_locked = app.get_project(&pid).unwrap();
    assert_eq!(after_locked.document.revision, rev_locked);
    assert!(
        after_locked
            .document
            .layers
            .iter()
            .find(|l| l.id == fg_id)
            .unwrap()
            .mask_disabled
    );
    assert_eq!(app.render_project_preview(&pid).unwrap().bytes, prev_before);
    app.set_layer_locked(&pid, &fg_id, false, "test")
        .expect("unlock fg");

    // --- duplicate_layer で mask_disabled / mask_inverted が保持される ---
    let dup_snap = app
        .duplicate_layer(&pid, &fg_id, "test")
        .expect("duplicate fg");
    let dup_layer = dup_snap
        .document
        .layers
        .iter()
        .find(|l| l.id != fg_id && l.name.contains("前景赤"))
        .expect("duplicated fg exists");
    assert!(
        dup_layer.mask_disabled,
        "複製レイヤーで mask_disabled が保持されていません"
    );
    assert!(
        dup_layer.mask_inverted,
        "複製レイヤーで mask_inverted が保持されていません"
    );

    // --- 旧形式 .sht 後方互換: mask_disabled / mask_inverted が無くても false として読め再保存後も維持 ---
    let raw_sht = fs::read_to_string(&sht_path).expect("read sht");
    let mut json_val: serde_json::Value = serde_json::from_str(&raw_sht).expect("parse json");
    for layer_val in json_val["layers"].as_array_mut().unwrap() {
        let obj = layer_val.as_object_mut().unwrap();
        obj.remove("mask_disabled");
        obj.remove("mask_inverted");
    }
    let legacy_path = scratch.path("legacy_no_mask_flags.sht");
    fs::write(
        &legacy_path,
        serde_json::to_string_pretty(&json_val).unwrap(),
    )
    .expect("write legacy sht");
    let legacy_snap = app
        .open_project_from_path(&legacy_path.to_string_lossy(), "test")
        .expect("open legacy sht");
    assert!(legacy_snap
        .document
        .layers
        .iter()
        .all(|l| !l.mask_disabled && !l.mask_inverted));
    let resaved_path = scratch.path("legacy_resaved.sht");
    app.save_project_to_path(&legacy_snap.document.id, &resaved_path.to_string_lossy())
        .expect("resave legacy");
    let reloaded = app
        .open_project_from_path(&resaved_path.to_string_lossy(), "test")
        .expect("reload resaved");
    assert!(reloaded
        .document
        .layers
        .iter()
        .all(|l| !l.mask_disabled && !l.mask_inverted));

    // --- マスク 0 本（Paint のみ）+ mask_inverted: true は無操作 ---
    let mut paint_only = make_retouch_layer("paint_only");
    paint_only.mask_inverted = true;
    paint_only.brush_strokes = vec![BrushStrokeSpec {
        target: BrushTarget::Paint,
        points: vec![BrushPoint::new(20.0, 20.0)],
        radius_px: 6.0,
        hardness: 1.0,
        opacity: 1.0,
        color_hex: "#00ff00".to_string(),
        spacing: 0.25,
        selection: None,
    }];
    let red_decoded = DecodedLayerImage {
        width: 40,
        height: 40,
        rgba8: RgbaImage::from_pixel(40, 40, Rgba([255, 0, 0, 255])).into_raw(),
    };
    let po_req = RetouchRenderRequest {
        project_id: "po".to_string(),
        revision: 1,
        width: 40,
        height: 40,
        background_hex: "#0000ff".to_string(),
        layers: vec![paint_only],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: None,
    };
    let po_img = RgbaImage::from_raw(
        40,
        40,
        composite_retouch_scene(&po_req, &[Some(red_decoded.clone())])
            .unwrap()
            .to_rgba8(),
    )
    .unwrap();
    assert!(
        is_green(px_at(&po_img, 20, 20)),
        "Paint のみ反転で緑が消えています"
    );
    assert!(
        is_red(px_at(&po_img, 2, 2)),
        "Paint のみ反転で赤が消えています"
    );

    // --- 効果経路: LayerEffectSpec::BrushStroke(MaskHide) + GaussianBlur/DropShadow 跨ぎ ---
    let mut fx_mask = make_retouch_layer("fx_mask");
    fx_mask.mask_inverted = true;
    fx_mask
        .base
        .effects
        .push(LayerEffectSpec::BrushStroke(BrushStrokeSpec {
            target: BrushTarget::MaskHide,
            points: vec![BrushPoint::new(10.0, 20.0)],
            radius_px: 8.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#000000".to_string(),
            spacing: 0.25,
            selection: None,
        }));
    fx_mask
        .base
        .effects
        .push(LayerEffectSpec::GaussianBlur { radius: 2.0 });
    let fx_req = RetouchRenderRequest {
        project_id: "fx".to_string(),
        revision: 1,
        width: 40,
        height: 40,
        background_hex: "#0000ff".to_string(),
        layers: vec![fx_mask],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: None,
    };
    let fx_img = RgbaImage::from_raw(
        40,
        40,
        composite_retouch_scene(&fx_req, &[Some(red_decoded)])
            .unwrap()
            .to_rgba8(),
    )
    .unwrap();
    assert!(
        is_red(px_at(&fx_img, 10, 20)),
        "effect MaskHide+inverted が赤で残るべき"
    );
    assert!(
        is_blue(px_at(&fx_img, 35, 20)),
        "effect MaskHide+inverted の外は青になるべき"
    );

    // --- 回帰: mask_inverted: true で flush_mask_phase (DropShadow/GaussianBlur) 跨ぎ後に後続 MaskReveal / MaskHide が全消し・積集合にならない ---
    let mut ds_inv = make_retouch_layer("ds_inv");
    ds_inv.mask_inverted = true;
    ds_inv.brush_strokes = vec![BrushStrokeSpec {
        target: BrushTarget::MaskHide,
        points: vec![BrushPoint::new(12.0, 20.0)],
        radius_px: 8.0,
        hardness: 1.0,
        opacity: 1.0,
        color_hex: "#000000".to_string(),
        spacing: 0.25,
        selection: None,
    }];
    ds_inv.base.effects.push(LayerEffectSpec::DropShadow {
        offset_x: 4.0,
        offset_y: 0.0,
        blur_radius: 0.0,
        color_hex: "#000000".to_string(),
        opacity: 1.0,
    });
    ds_inv
        .base
        .effects
        .push(LayerEffectSpec::BrushStroke(BrushStrokeSpec {
            target: BrushTarget::MaskReveal,
            points: vec![BrushPoint::new(32.0, 20.0)],
            radius_px: 4.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#ffffff".to_string(),
            spacing: 0.25,
            selection: None,
        }));
    let ds_inv_req = RetouchRenderRequest {
        project_id: "ds_inv".to_string(),
        revision: 1,
        width: 40,
        height: 40,
        background_hex: "#0000ff".to_string(),
        layers: vec![ds_inv],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: None,
    };
    let ds_red = DecodedLayerImage {
        width: 40,
        height: 40,
        rgba8: RgbaImage::from_pixel(40, 40, Rgba([255, 0, 0, 255])).into_raw(),
    };
    let ds_inv_img = RgbaImage::from_raw(
        40,
        40,
        composite_retouch_scene(&ds_inv_req, &[Some(ds_red)])
            .unwrap()
            .to_rgba8(),
    )
    .unwrap();
    assert!(
        is_red(px_at(&ds_inv_img, 12, 20)),
        "DropShadow 跨ぎ後の MaskReveal で反転シルエットが消えてはいけません: {:?}",
        px_at(&ds_inv_img, 12, 20)
    );
    let shadow_px = px_at(&ds_inv_img, 22, 20);
    assert!(
        shadow_px[0] < 30 && shadow_px[2] < 30,
        "DropShadow の影が残るべきです: {shadow_px:?}"
    );

    // --- 調整レイヤー: selection + MaskHide + mask_inverted: true の 3 領域、AlphaMask、RoundedMask、PSD 統合/レイヤー ---
    let gray = DecodedLayerImage {
        width: 64,
        height: 40,
        rgba8: RgbaImage::from_pixel(64, 40, Rgba([100, 100, 100, 255])).into_raw(),
    };
    let mut adj_layer = make_retouch_layer("adj").as_adjustment();
    adj_layer.base.adjustment.exposure = 1.5;
    adj_layer.selection = Some(SelectionSpec::rectangle(20.0, 0.0, 44.0, 40.0, 0.0));
    adj_layer.brush_strokes = vec![BrushStrokeSpec {
        target: BrushTarget::MaskHide,
        points: vec![BrushPoint::new(32.0, 20.0)],
        radius_px: 8.0,
        hardness: 1.0,
        opacity: 1.0,
        color_hex: "#000000".to_string(),
        spacing: 0.25,
        selection: None,
    }];
    adj_layer.mask_inverted = true;

    let adj_req = RetouchRenderRequest {
        project_id: "adj".to_string(),
        revision: 1,
        width: 64,
        height: 40,
        background_hex: "#000000".to_string(),
        layers: vec![make_retouch_layer("base_gray"), adj_layer.clone()],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: None,
    };
    let adj_doc = build_retouch_psd_document(&adj_req, &[Some(gray.clone()), None], None)
        .expect("adj psd doc");
    let adj_psd_bytes = export_psd_bytes(&adj_doc).expect("adj psd bytes");
    let adj_psd = Psd::from_bytes(&adj_psd_bytes).expect("parse adj psd");
    let adj_flat = RgbaImage::from_raw(64, 40, adj_psd.rgba()).unwrap();
    let adj_rec = RgbaImage::from_raw(64, 40, adj_psd.layers()[0].rgba()).unwrap();

    // (1) 選択範囲外 (10,20): 調整なし
    assert_eq!(px_at(&adj_flat, 10, 20)[0], 100, "選択範囲外は未調整");
    // (2) 選択内・マスク外 (54,20): 反転で mask=0 → 調整なし
    assert_eq!(
        px_at(&adj_flat, 54, 20)[0],
        100,
        "選択内マスク外（反転0）は未調整"
    );
    assert_eq!(
        px_at(&adj_rec, 54, 20)[3],
        0,
        "PSD 調整レイヤーのマスク外 alpha=0"
    );
    // (3) 選択内・MaskHide (32,20): 反転で mask=1 → 調整あり
    assert!(
        px_at(&adj_flat, 32, 20)[0] > 160,
        "選択内 MaskHide（反転1）は調整あり"
    );
    assert_eq!(
        px_at(&adj_rec, 32, 20)[3],
        255,
        "PSD 調整レイヤーの MaskHide 内 alpha=255"
    );

    // 調整レイヤー AlphaMask + RoundedMask + mask_disabled: true → 全面適用
    let mut adj_disabled = adj_layer;
    adj_disabled.mask_disabled = true;
    adj_disabled.mask_inverted = false;
    adj_disabled.selection = None;
    adj_disabled
        .base
        .effects
        .push(LayerEffectSpec::AlphaMask(AlphaMaskSpec::Rect {
            x: 0.7,
            y: 0.0,
            width: 0.3,
            height: 1.0,
            feather: 0.0,
            invert: false,
        }));
    adj_disabled
        .base
        .effects
        .push(LayerEffectSpec::RoundedMask { radius_px: 12.0 });
    let adj_dis_req = RetouchRenderRequest {
        layers: vec![make_retouch_layer("base_gray"), adj_disabled],
        ..adj_req
    };
    let adj_dis_img = RgbaImage::from_raw(
        64,
        40,
        composite_retouch_scene(&adj_dis_req, &[Some(gray), None])
            .unwrap()
            .to_rgba8(),
    )
    .unwrap();
    assert!(
        px_at(&adj_dis_img, 4, 4)[0] > 160 && px_at(&adj_dis_img, 32, 20)[0] > 160,
        "調整レイヤー mask_disabled: true は AlphaMask / RoundedMask / MaskHide を全て無効化すべき"
    );

    // 調整レイヤーの空 / opacity=0.0 マスクストローク + mask_inverted: true は無操作（全領域調整適用）
    let mut adj_empty_stroke = make_retouch_layer("adj_empty").as_adjustment();
    adj_empty_stroke.base.adjustment.exposure = 1.5;
    adj_empty_stroke.mask_inverted = true;
    adj_empty_stroke.brush_strokes = vec![
        BrushStrokeSpec {
            target: BrushTarget::MaskHide,
            points: vec![],
            radius_px: 8.0,
            hardness: 1.0,
            opacity: 1.0,
            color_hex: "#000000".to_string(),
            spacing: 0.25,
            selection: None,
        },
        BrushStrokeSpec {
            target: BrushTarget::MaskHide,
            points: vec![BrushPoint::new(10.0, 10.0)],
            radius_px: 8.0,
            hardness: 1.0,
            opacity: 0.0,
            color_hex: "#000000".to_string(),
            spacing: 0.25,
            selection: None,
        },
    ];
    let adj_empty_req = RetouchRenderRequest {
        layers: vec![make_retouch_layer("base_gray"), adj_empty_stroke],
        ..adj_dis_req
    };
    let gray2 = DecodedLayerImage {
        width: 64,
        height: 40,
        rgba8: RgbaImage::from_pixel(64, 40, Rgba([100, 100, 100, 255])).into_raw(),
    };
    let adj_empty_img = RgbaImage::from_raw(
        64,
        40,
        composite_retouch_scene(&adj_empty_req, &[Some(gray2), None])
            .unwrap()
            .to_rgba8(),
    )
    .unwrap();
    assert!(
        px_at(&adj_empty_img, 10, 10)[0] > 160 && px_at(&adj_empty_img, 50, 30)[0] > 160,
        "調整レイヤーの空/opacity=0 マスクストローク+反転で全消しになってはいけません"
    );
}

/// シナリオ 4: 破損・空・スキーマ不正・不正 UTF-8 の .sht をアプリ本体から開いた際の日本語案内
#[test]
fn s4_corrupt_sht_friendly_japanese_error_in_app() {
    let scratch = ScratchDir::new("s4_corrupt");
    let app = ShitateyaApp::default();

    let cases: [(&str, &[u8]); 4] = [
        (
            "truncated",
            br#"{"format":"shitateya","document":{"id":"p1""#,
        ),
        ("empty", b""),
        ("bad_schema", b"{}"),
        ("invalid_utf8", &[0xFF, 0xFE, 0x80, 0x00, 0xC3, 0x28]),
    ];

    for (label, payload) in cases {
        let path = scratch.path(&format!("corrupt_photo_{label}.sht"));
        fs::write(&path, payload).expect("write corrupt sht");
        let path_str = path.to_string_lossy();
        let file_name = path.file_name().unwrap().to_string_lossy();

        let err_open = app
            .open_project_from_path(&path_str, "test")
            .expect_err("open_project_from_path must fail on corrupt .sht");
        assert_corrupt_sht_ja_error(
            &err_open.to_string(),
            &file_name,
            &format!("open_project_from_path/{label}"),
        );

        let err_assign = app
            .assign_project_file_production(
                &path_str,
                None,
                None,
                ProductionDeliverableKind::Main,
                false,
            )
            .expect_err("assign_project_file_production must fail on corrupt .sht");
        assert_corrupt_sht_ja_error(
            &err_assign.to_string(),
            &file_name,
            &format!("assign_project_file_production/{label}"),
        );

        let err_flow = app
            .project_flows()
            .open_project_from_path(&path_str)
            .expect_err("ProjectFlows::open_project_from_path must fail on corrupt .sht");
        let open_prefix = err_open
            .to_string()
            .split(':')
            .take(2)
            .collect::<Vec<_>>()
            .join(":");
        let flow_prefix = err_flow
            .to_string()
            .split(':')
            .take(2)
            .collect::<Vec<_>>()
            .join(":");
        assert_eq!(
            open_prefix, flow_prefix,
            "[{label}] open_project_from_path と ProjectFlows でメッセージ形式が一致すべき"
        );
    }
}

/// シナリオ 5: 共有素材保管庫内の内部シンボリックリンク拒否・除外・正規素材保護
#[cfg(unix)]
#[test]
fn s5_asset_library_internal_symlink_rejection() {
    use std::os::unix::fs::symlink;

    let scratch = ScratchDir::new("s5_symlink");
    let lib_root = scratch.path("library");
    let src_asset = scratch.path("sample.png");
    let img = RgbaImage::from_pixel(16, 16, Rgba([20, 140, 220, 255]));
    save_png(&src_asset, &img);

    let app = ShitateyaApp::default().with_asset_library_dir(&lib_root);
    let entry_a = app
        .save_asset_to_library(SaveAssetToLibraryRequest {
            source_path: src_asset.to_string_lossy().into_owned(),
            title: "正規素材A".to_string(),
            kind: None,
            recipe: AssetCreationRecipe::default(),
            source_project: None,
        })
        .expect("save real entry_a");

    let entries_dir = lib_root.join("entries");
    let real_dir = entries_dir.join(&entry_a.id);
    let orig_meta = fs::read_to_string(real_dir.join("metadata.json")).expect("read orig meta");
    let orig_asset_bytes =
        fs::read(real_dir.join(&entry_a.stored_rel_path)).expect("read orig asset");

    // 1. 保管庫内の別正規エントリを指す内部シンボリックリンク
    symlink(&real_dir, entries_dir.join("alias_internal")).expect("create alias_internal");

    // 2. list() の entry.id == dir_name フィルタをすり抜ける、ID一致の内部シンボリックリンク
    let matching_target = lib_root.join("_internal_hidden_target");
    fs::create_dir_all(matching_target.join("asset")).expect("create matching target");
    let forged_meta = orig_meta.replace(&entry_a.id, "alias_matching_id");
    fs::write(matching_target.join("metadata.json"), forged_meta).expect("write forged meta");
    fs::copy(&src_asset, matching_target.join(&entry_a.stored_rel_path)).expect("copy forged");
    symlink(&matching_target, entries_dir.join("alias_matching_id"))
        .expect("create alias_matching_id");

    // 3. 壊れたシンボリックリンク (dangling symlink)
    symlink(
        lib_root.join("does_not_exist_target"),
        entries_dir.join("alias_dangling"),
    )
    .expect("create alias_dangling");

    for alias_id in ["alias_internal", "alias_matching_id", "alias_dangling"] {
        assert!(
            app.get_asset_library_entry(alias_id).is_err(),
            "get('{alias_id}') はシンボリックリンクとして拒否されるべき"
        );
        let del_err = app
            .delete_asset_library_entry(alias_id)
            .expect_err(&format!(
                "delete('{alias_id}') は Ok(()) ではなく Err で拒否されるべき"
            ));
        assert!(
            del_err.to_string().contains("symlink"),
            "delete('{alias_id}') は symlink 拒否エラーであるべき: {del_err}"
        );
        assert!(
            app.update_asset_library_entry(UpdateAssetLibraryEntryRequest {
                entry_id: alias_id.to_string(),
                title: Some("書き換え".to_string()),
                ..Default::default()
            })
            .is_err(),
            "update('{alias_id}') はシンボリックリンクとして拒否されるべき"
        );
        let mut forged_entry = entry_a.clone();
        forged_entry.id = alias_id.to_string();
        assert!(
            app.resolve_asset_library_asset_path(&forged_entry).is_err(),
            "resolve_asset_library_asset_path('{alias_id}') はシンボリックリンクとして拒否されるべき"
        );
        assert!(
            app.resolve_asset_library_thumbnail_path(&forged_entry)
                .map_or(true, |opt| opt.is_none()),
            "resolve_asset_library_thumbnail_path('{alias_id}') はシンボリックリンクを解決すべきでない"
        );
        let proj_file = scratch.path(&format!("proj_{alias_id}/test.sht"));
        let pid = app
            .create_project(
                "リンク取込確認".to_string(),
                CanvasSpec {
                    width: 32,
                    height: 32,
                    fps: 30,
                    background_hex: "#000000".to_string(),
                },
                "test",
            )
            .expect("create proj")
            .document
            .id;
        app.save_project_to_path(&pid, &proj_file.to_string_lossy())
            .expect("save proj");
        assert!(
            app.import_library_asset_to_project(&pid, alias_id, "test")
                .is_err(),
            "import_library_asset_to_project('{alias_id}') はシンボリックリンクとして拒否されるべき"
        );
    }

    let listed = app
        .search_asset_library(&AssetLibraryQuery::default())
        .expect("list entries");
    let listed_ids: Vec<&str> = listed.iter().map(|e| e.id.as_str()).collect();
    assert_eq!(
        listed_ids,
        vec![entry_a.id.as_str()],
        "list() は内部シンボリックリンク（ID一致・dangling 含む）を除外して正規素材のみ返すべき: {listed_ids:?}"
    );

    // 正規素材 entry_a が一切変更・削除されておらず、一時ファイルも残っていないこと
    assert!(real_dir.is_dir(), "正規エントリ entry_a が削除されています");
    assert_eq!(
        fs::read_to_string(real_dir.join("metadata.json")).expect("read meta after"),
        orig_meta,
        "entry_a の metadata.json が書き換えられています"
    );
    assert_eq!(
        fs::read(real_dir.join(&entry_a.stored_rel_path)).expect("read asset after"),
        orig_asset_bytes,
        "entry_a の素材ファイルが書き換えられています"
    );
    for dir_entry in fs::read_dir(&real_dir).expect("read real_dir") {
        let name = dir_entry
            .expect("entry")
            .file_name()
            .to_string_lossy()
            .into_owned();
        assert!(
            !name.contains(".shitateya-tmp-"),
            "一時ファイル残骸が残っています: {name}"
        );
    }
}
