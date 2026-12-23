//! 利用者シナリオ: 描画・変形・効果・文字と図形・PSD 書き出しコアの境界値・異常値耐性（Issue #922）
//!
//! 正本: docs/system/scenarios/render-core-engine-qa-922.md

use shitateya_core::features::render::domain::blend_modes::{
    blend_linear_rgb, blend_non_separable_srgb, blend_separable_channel,
};
use shitateya_core::features::render::domain::color_space::LinearRgba;
use shitateya_core::features::render::domain::effects::apply_rounded_mask_in_transform;
use shitateya_core::features::render::domain::vector_layer::{
    paint_text_layer, plan_text_lines, render_shape_layer, ShapeKindSpec, ShapeRenderSpec,
    TextAlignSpec, TextCoverageMask, TextRenderSpec, VectorPlacement,
};
use shitateya_core::features::render::domain::{
    apply_alpha_mask, apply_drop_shadow, apply_gaussian_blur, apply_stroke_border,
    build_retouch_psd_document, composite_retouch_layers, composite_scene, export_psd_bytes,
    transform_layer_to_canvas, AlphaMaskSpec, BrushPoint, BrushStrokeSpec, BrushTarget,
    DecodedLayerImage, LayerTransformSpec, LinearCanvas, ProLayerSpec, PsdExportDocument,
    PsdExportLayer, RenderAdjustment, RenderBlendMode, RenderCropBounds, RenderError,
    RenderLayerSpec, RenderRequest, RetouchLayerSource, RetouchLayerSpec, RetouchRenderRequest,
};

const ALL_18_MODES: [RenderBlendMode; 18] = [
    RenderBlendMode::Normal,
    RenderBlendMode::Multiply,
    RenderBlendMode::Screen,
    RenderBlendMode::Overlay,
    RenderBlendMode::Darken,
    RenderBlendMode::Lighten,
    RenderBlendMode::SoftLight,
    RenderBlendMode::HardLight,
    RenderBlendMode::ColorDodge,
    RenderBlendMode::ColorBurn,
    RenderBlendMode::LinearDodge,
    RenderBlendMode::LinearBurn,
    RenderBlendMode::Difference,
    RenderBlendMode::Exclusion,
    RenderBlendMode::Hue,
    RenderBlendMode::Saturation,
    RenderBlendMode::Color,
    RenderBlendMode::Luminosity,
];

const NON_SEPARABLE_MODES: [RenderBlendMode; 4] = [
    RenderBlendMode::Hue,
    RenderBlendMode::Saturation,
    RenderBlendMode::Color,
    RenderBlendMode::Luminosity,
];

fn retouch_layer(id: &str, blend_mode_key: &str, opacity: f64, visible: bool) -> RetouchLayerSpec {
    RetouchLayerSpec::from(ProLayerSpec {
        id: id.to_string(),
        visible,
        opacity,
        blend_mode_key: blend_mode_key.to_string(),
        source_path: None,
        adjustment: RenderAdjustment::default(),
        color_preset: None,
        transform: LayerTransformSpec::default(),
        effects: Vec::new(),
    })
}

fn default_text_spec() -> TextRenderSpec {
    TextRenderSpec {
        text: "あA".to_string(),
        font_family: "sans-serif".to_string(),
        font_size: 24.0,
        color_hex: "#ffffff".to_string(),
        align: TextAlignSpec::Center,
        line_height: 1.2,
        outline_color_hex: Some("#ff0000".to_string()),
        outline_width: 4.0,
    }
}

/// Builds a canvas whose transparent outer border carries `(NaN, +Inf, -Inf, 0.0)`
/// while the centered patch (`[1..w-1, 1..h-1]`) is opaque, using only public APIs.
fn mixed_nan_border_canvas(w: u32, h: u32, center_rgba: [u8; 4]) -> LinearCanvas {
    let mut canvas = LinearCanvas::solid(
        w,
        h,
        LinearRgba::new(f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 0.0),
    )
    .expect("nan border canvas");
    let mut patch_rgba = vec![0u8; (w as usize) * (h as usize) * 4];
    for y in 1..h.saturating_sub(1) {
        for x in 1..w.saturating_sub(1) {
            let i = ((y * w + x) * 4) as usize;
            patch_rgba[i..i + 4].copy_from_slice(&center_rgba);
        }
    }
    let patch = LinearCanvas::from_decoded(&DecodedLayerImage {
        width: w,
        height: h,
        rgba8: patch_rgba,
    })
    .expect("center patch");
    canvas.blend_over(&patch, 1.0, RenderBlendMode::Normal);
    canvas
}

/// S1: 全18種ブレンドモードの非有限値（NaN・±Inf・負値）耐性と Normal の有限 HDR 保持
#[test]
fn s1_blend_modes_sanitize_nonfinite_and_out_of_range_inputs() {
    let pairs: [(f32, f32); 6] = [
        (f32::NAN, 0.5),
        (0.5, f32::NAN),
        (f32::NAN, f32::NAN),
        (f32::INFINITY, f32::NEG_INFINITY),
        (f32::NEG_INFINITY, f32::INFINITY),
        (-2.0, 2.0),
    ];

    for mode in ALL_18_MODES {
        for (d, s) in pairs {
            let ch = blend_separable_channel(mode, d, s);
            assert!(
                ch.is_finite() && (0.0..=1.0).contains(&ch),
                "blend_separable_channel({mode:?}, {d}, {s}) = {ch} must be finite in [0, 1]"
            );

            let rgb = blend_linear_rgb(mode, [d, s, d], [s, d, s]);
            for c in rgb {
                assert!(
                    c.is_finite() && c >= 0.0,
                    "blend_linear_rgb({mode:?}, {d}, {s}) = {rgb:?} must be finite and >= 0"
                );
            }
        }
    }

    for mode in NON_SEPARABLE_MODES {
        for (d, s) in pairs {
            let rgb = blend_non_separable_srgb(mode, [d, 0.5, s], [s, d, 0.5]);
            for c in rgb {
                assert!(
                    c.is_finite() && (0.0..=1.0).contains(&c),
                    "blend_non_separable_srgb({mode:?}, {d}, {s}) = {rgb:?} must be finite in [0, 1]"
                );
            }
        }
    }

    // Normal in linear space keeps finite HDR >= 0 while normalizing NaN/-Inf -> 0 and +Inf -> 1
    let normal_hdr = blend_linear_rgb(
        RenderBlendMode::Normal,
        [0.5, 0.5, 0.5],
        [2.5, f32::NAN, f32::INFINITY],
    );
    assert_eq!(normal_hdr, [2.5, 0.0, 1.0]);
    let normal_neg = blend_linear_rgb(
        RenderBlendMode::Normal,
        [0.5, 0.5, 0.5],
        [-1.0, f32::NEG_INFINITY, 0.25],
    );
    assert_eq!(normal_neg, [0.0, 0.0, 0.25]);
}

/// S2: ゼロ寸法・非有限不透明度・非有限調整値（黒画素・透明 NaN 隣接）・寸法不一致・crop 境界
#[test]
fn s2_compositor_zero_dims_nonfinite_opacity_adjustments_and_mismatched_blends() {
    // 1. ゼロ寸法拒否
    for (w, h) in [(0u32, 0u32), (0, 8), (8, 0)] {
        assert!(matches!(
            LinearCanvas::solid(w, h, LinearRgba::TRANSPARENT),
            Err(RenderError::InvalidRequest(_))
        ));
        assert!(matches!(
            LinearCanvas::from_decoded(&DecodedLayerImage {
                width: w,
                height: h,
                rgba8: Vec::new(),
            }),
            Err(RenderError::InvalidRequest(_))
        ));
        assert!(matches!(
            LinearCanvas::color_card(w, h, "card", 0),
            Err(RenderError::InvalidRequest(_))
        ));
    }

    let valid = LinearCanvas::solid(4, 4, LinearRgba::new(0.2, 0.4, 0.6, 1.0)).expect("valid");
    for (tw, th) in [(0u32, 0u32), (0, 4), (4, 0)] {
        assert!(matches!(
            valid.fit_to_canvas(tw, th),
            Err(RenderError::InvalidRequest(_))
        ));
    }

    // 2. composite_scene / composite_retouch_layers は visible: false でも非有限 opacity を拒否
    for bad_opacity in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        for visible in [true, false] {
            let req = RenderRequest {
                project_id: "s2_bad_op".to_string(),
                revision: 1,
                width: 4,
                height: 4,
                background_hex: "#000000".to_string(),
                layers: vec![RenderLayerSpec {
                    id: "l1".to_string(),
                    visible,
                    opacity: bad_opacity,
                    blend_mode_key: "normal".to_string(),
                    source_path: None,
                    adjustment: RenderAdjustment::default(),
                }],
                master_adjustment: RenderAdjustment::default(),
                crop: None,
            };
            assert!(
                matches!(
                    composite_scene(&req, &[None]),
                    Err(RenderError::InvalidRequest(_))
                ),
                "composite_scene must reject opacity={bad_opacity} visible={visible}"
            );

            let rreq = RetouchRenderRequest {
                project_id: "s2_bad_op_r".to_string(),
                revision: 1,
                width: 4,
                height: 4,
                background_hex: "#000000".to_string(),
                layers: vec![retouch_layer("l1", "normal", bad_opacity, visible)],
                master_adjustment: RenderAdjustment::default(),
                master_preset: None,
                tone_curve: None,
                selection: None,
                crop: None,
            };
            assert!(
                matches!(
                    composite_retouch_layers(&rreq, &[RetouchLayerSource::Empty]),
                    Err(RenderError::InvalidRequest(_))
                ),
                "composite_retouch_layers must reject opacity={bad_opacity} visible={visible}"
            );
        }
    }

    // 3. apply_adjustment: 黒画素 (0.0) への極大/非有限調整値でも 0.0 * Inf = NaN を起こさない
    let extreme_adjs = [
        RenderAdjustment {
            exposure: f64::INFINITY,
            contrast: f64::NAN,
            highlights: f64::NEG_INFINITY,
            shadows: f64::INFINITY,
            saturation: f64::NAN,
            temperature: f64::INFINITY,
            tint: f64::INFINITY,
            sharpness: f64::INFINITY,
            vignette: f64::INFINITY,
            ..Default::default()
        },
        RenderAdjustment {
            exposure: 200.0,
            vignette: 100.0,
            sharpness: 50.0,
            ..Default::default()
        },
        RenderAdjustment {
            exposure: f64::NAN,
            contrast: f64::NEG_INFINITY,
            vignette: f64::NEG_INFINITY,
            sharpness: f64::NAN,
            ..Default::default()
        },
    ];
    for adj in &extreme_adjs {
        let mut black = LinearCanvas::solid(6, 6, LinearRgba::new(0.0, 0.0, 0.0, 1.0)).expect("c");
        black.apply_adjustment(adj);
        assert!(
            black.all_pixels_finite(),
            "black canvas must stay finite under {adj:?}"
        );

        let mut mid = LinearCanvas::solid(6, 6, LinearRgba::new(0.18, 0.5, 0.8, 1.0)).expect("c");
        mid.apply_adjustment(adj);
        assert!(
            mid.all_pixels_finite(),
            "mid canvas must stay finite under {adj:?}"
        );
    }

    // 4. apply_adjustment (sharpness > 0): 透明 (NaN, +Inf, -Inf) RGB 隣接画素が不透明画素へ伝播しない
    let mut mixed_sharp = mixed_nan_border_canvas(5, 5, [180, 120, 80, 255]);
    let before_sharp = mixed_sharp.sample_srgb_pixel(2, 2).expect("px");
    mixed_sharp.apply_adjustment(&RenderAdjustment {
        exposure: 1.0,
        sharpness: 0.8,
        ..Default::default()
    });
    assert!(
        mixed_sharp.all_pixels_finite(),
        "sharpness > 0 with adjacent transparent NaN/Inf RGB must keep all pixels finite"
    );
    let after_sharp = mixed_sharp.sample_srgb_pixel(2, 2).expect("px");
    let edge_after_sharp = mixed_sharp.sample_srgb_pixel(1, 1).expect("edge px");
    assert!(
        after_sharp[0] > before_sharp[0] && after_sharp[3] == 255,
        "normal exposure adjustment should brighten center pixel: {before_sharp:?} -> {after_sharp:?}"
    );
    assert_eq!(
        edge_after_sharp[3], 255,
        "adjacent opaque edge pixel must remain opaque after unsharp mask"
    );

    // 5. blend_over / blend_adjustment_over: 寸法不一致は元キャンバス不変・パニックなし、NaN 不透明度でも不変
    let base_color = LinearRgba::new(0.1, 0.3, 0.7, 1.0);
    let mut dst = LinearCanvas::solid(4, 4, base_color).expect("dst");
    let expected = dst.to_rgba8();
    let other_size = LinearCanvas::solid(2, 3, LinearRgba::new(0.9, 0.1, 0.1, 1.0)).expect("other");
    dst.blend_over(&other_size, 1.0, RenderBlendMode::Normal);
    assert_eq!(
        dst.to_rgba8(),
        expected,
        "mismatched blend_over must be no-op"
    );
    dst.blend_adjustment_over(&other_size, None, 1.0, RenderBlendMode::Normal);
    assert_eq!(
        dst.to_rgba8(),
        expected,
        "mismatched blend_adjustment_over must be no-op"
    );
    let same_size = LinearCanvas::solid(4, 4, LinearRgba::new(0.9, 0.1, 0.1, 1.0)).expect("same");
    dst.blend_adjustment_over(&same_size, Some(&other_size), 1.0, RenderBlendMode::Normal);
    assert_eq!(
        dst.to_rgba8(),
        expected,
        "mismatched mask in blend_adjustment_over must be no-op"
    );
    dst.blend_over(&same_size, f32::NAN, RenderBlendMode::Normal);
    assert!(dst.all_pixels_finite());
    assert_eq!(
        dst.to_rgba8(),
        expected,
        "NaN opacity blend_over must be no-op"
    );
    dst.blend_adjustment_over(&same_size, None, f32::NAN, RenderBlendMode::Normal);
    assert!(dst.all_pixels_finite());
    assert_eq!(
        dst.to_rgba8(),
        expected,
        "NaN opacity blend_adjustment_over must be no-op"
    );
    let nan_mask =
        LinearCanvas::solid(4, 4, LinearRgba::new(1.0, 1.0, 1.0, f32::NAN)).expect("nan mask");
    dst.blend_adjustment_over(&same_size, Some(&nan_mask), 1.0, RenderBlendMode::Normal);
    assert!(dst.all_pixels_finite());
    assert_eq!(
        dst.to_rgba8(),
        expected,
        "NaN mask alpha in blend_adjustment_over must be no-op"
    );

    // 6. crop: u32::MAX 境界オーバーフロー拒否
    assert!(matches!(
        dst.crop(&RenderCropBounds {
            x: u32::MAX,
            y: 0,
            width: 2,
            height: 1,
        }),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        dst.crop(&RenderCropBounds {
            x: 0,
            y: u32::MAX,
            width: 1,
            height: 2,
        }),
        Err(RenderError::InvalidRequest(_))
    ));
}

/// S3: レイヤー効果の透明画素 NaN/Inf RGB 汚染・NaN アルファ正規化・退化寸法拒否
#[test]
fn s3_effects_sanitize_nonfinite_pixels_and_reject_zero_local_dims() {
    // 1. GaussianBlur: 透明 (NaN, +Inf, -Inf) RGB 隣接画素が不透明画素へ伝播せず全画素有限かつ中心不透明維持
    let mut blur_mixed = mixed_nan_border_canvas(7, 7, [200, 150, 90, 255]);
    apply_gaussian_blur(&mut blur_mixed, 1.5).expect("blur mixed nan border");
    assert!(
        blur_mixed.all_pixels_finite(),
        "gaussian blur with adjacent transparent NaN/Inf RGB must stay finite"
    );
    assert!(
        blur_mixed.sample_srgb_pixel(3, 3).expect("px")[3] > 0,
        "opaque center pixel next to transparent NaN/Inf RGB must keep non-zero alpha"
    );

    // 2. DropShadow: NaN アルファ画素を含んでも全画素有限かつ完全透明扱い、通常不透明図形では影が落ちる
    let mut nan_alpha =
        LinearCanvas::solid(8, 8, LinearRgba::new(0.8, 0.2, 0.2, f32::NAN)).expect("nan alpha");
    apply_drop_shadow(&mut nan_alpha, 2.0, 2.0, 1.5, "#000000", 0.8).expect("shadow nan");
    assert!(nan_alpha.all_pixels_finite());
    assert!(
        nan_alpha.to_rgba8().iter().all(|&b| b == 0),
        "NaN-alpha canvas in apply_drop_shadow must normalize to transparent"
    );

    let mut box_rgba = vec![0u8; 16 * 16 * 4];
    for y in 4..10 {
        for x in 4..10 {
            let i = (y * 16 + x) * 4;
            box_rgba[i..i + 4].copy_from_slice(&[255, 255, 255, 255]);
        }
    }
    let mut box_canvas = LinearCanvas::from_decoded(&DecodedLayerImage {
        width: 16,
        height: 16,
        rgba8: box_rgba,
    })
    .expect("box");
    apply_drop_shadow(&mut box_canvas, 3.0, 3.0, 1.0, "#000000", 1.0).expect("shadow box");
    assert!(box_canvas.all_pixels_finite());
    assert!(
        box_canvas.sample_srgb_pixel(11, 11).expect("shadow")[3] > 0,
        "normal drop shadow must deposit non-zero alpha behind opaque shape"
    );

    // 3. StrokeBorder: NaN アルファ画素は TRANSPARENT へ正規化され、通常図形は内側縁取りを描く
    let mut stroke_nan =
        LinearCanvas::solid(6, 6, LinearRgba::new(0.8, 0.2, 0.2, f32::NAN)).expect("nan alpha");
    apply_stroke_border(&mut stroke_nan, 2.0, "#00ff00", 1.0).expect("stroke nan");
    assert!(stroke_nan.all_pixels_finite());
    assert_eq!(
        stroke_nan.sample_srgb_pixel(3, 3).expect("px"),
        [0, 0, 0, 0]
    );

    let mut stroke_ok =
        LinearCanvas::solid(12, 12, LinearRgba::new(1.0, 1.0, 1.0, 1.0)).expect("stroke ok");
    apply_stroke_border(&mut stroke_ok, 2.0, "#ff0000", 1.0).expect("stroke ok");
    let edge_px = stroke_ok.sample_srgb_pixel(0, 6).expect("edge");
    assert!(edge_px[0] > 200 && edge_px[1] < 50 && edge_px[3] == 255);

    // 4. RoundedMask: radius_px == 0.0 でも local_width/local_height == 0 を拒否、NaN アルファ正規化
    let mut rm_canvas =
        LinearCanvas::solid(16, 16, LinearRgba::new(1.0, 1.0, 1.0, 1.0)).expect("rm");
    for (lw, lh) in [(0u32, 0u32), (0, 16), (16, 0)] {
        assert!(matches!(
            apply_rounded_mask_in_transform(
                &mut rm_canvas,
                lw,
                lh,
                &LayerTransformSpec::default(),
                0.0,
            ),
            Err(RenderError::InvalidRequest(_))
        ));
    }
    let mut rm_nan =
        LinearCanvas::solid(16, 16, LinearRgba::new(1.0, 0.0, 0.0, f32::NAN)).expect("rm nan");
    apply_rounded_mask_in_transform(&mut rm_nan, 16, 16, &LayerTransformSpec::default(), 4.0)
        .expect("rm nan");
    assert!(rm_nan.all_pixels_finite());
    assert_eq!(rm_nan.sample_srgb_pixel(8, 8).expect("px"), [0, 0, 0, 0]);

    apply_rounded_mask_in_transform(&mut rm_canvas, 16, 16, &LayerTransformSpec::default(), 6.0)
        .expect("rm normal");
    assert_eq!(rm_canvas.sample_srgb_pixel(0, 0).expect("corner")[3], 0);
    assert_eq!(rm_canvas.sample_srgb_pixel(8, 8).expect("center")[3], 255);

    // 5. AlphaMask: NaN アルファ画素を TRANSPARENT へ正規化
    let mut am_nan =
        LinearCanvas::solid(8, 8, LinearRgba::new(0.2, 0.8, 0.4, f32::NAN)).expect("am nan");
    apply_alpha_mask(
        &mut am_nan,
        &AlphaMaskSpec::Rect {
            x: 0.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
            feather: 0.0,
            invert: false,
        },
    )
    .expect("am nan");
    assert!(am_nan.all_pixels_finite());
    assert_eq!(am_nan.sample_srgb_pixel(4, 4).expect("px"), [0, 0, 0, 0]);
}

/// S4: 自由変形の f32 オーバーフロー回転・極大移動・ゼロ倍率逆写像・非有限画素防御
#[test]
fn s4_transform_handles_extreme_rotation_offset_and_degenerate_inverse_map() {
    let src = LinearCanvas::solid(16, 16, LinearRgba::new(0.9, 0.4, 0.1, 1.0)).expect("src");

    // 1. rotation_deg = 1e40 でも NaN ゼロかつ中心画素は不透明を維持
    let extreme_rot = LayerTransformSpec {
        rotation_deg: 1e40,
        ..Default::default()
    };
    let out_rot = transform_layer_to_canvas(&src, 16, 16, &extreme_rot).expect("rot 1e40");
    assert!(out_rot.all_pixels_finite());
    assert_eq!(
        out_rot.sample_srgb_pixel(8, 8).expect("center")[3],
        255,
        "center pixel must remain opaque under huge finite rotation"
    );

    // 2. offset_x/y = 1e40 × rotation_deg = 0.0 および 90.0 の双方で NaN ゼロ・完全透明
    for rot in [0.0_f64, 90.0_f64] {
        for (ox, oy) in [(1e40, 0.0), (0.0, 1e40), (-1e40, -1e40)] {
            let tr = LayerTransformSpec {
                offset_x: ox,
                offset_y: oy,
                rotation_deg: rot,
                ..Default::default()
            };
            let out = transform_layer_to_canvas(&src, 16, 16, &tr).expect("extreme offset");
            assert!(
                out.all_pixels_finite(),
                "offset=({ox},{oy}) rot={rot} must not produce NaN/Inf"
            );
            assert!(
                out.to_rgba8().iter().all(|&b| b == 0),
                "offset=({ox},{oy}) rot={rot} must yield fully transparent canvas"
            );
        }
    }

    // 3. inverse_map_point の退化・非有限防御
    let bad_inverse_transforms = [
        LayerTransformSpec {
            scale_x: 0.0,
            ..Default::default()
        },
        LayerTransformSpec {
            scale_y: 0.0,
            ..Default::default()
        },
        LayerTransformSpec {
            scale_x: 1e-50,
            ..Default::default()
        },
        LayerTransformSpec {
            scale_y: 1e-50,
            ..Default::default()
        },
        LayerTransformSpec {
            scale_x: f64::NAN,
            ..Default::default()
        },
        LayerTransformSpec {
            scale_y: f64::NAN,
            ..Default::default()
        },
        LayerTransformSpec {
            rotation_deg: f64::NAN,
            ..Default::default()
        },
        LayerTransformSpec {
            offset_x: 1e40,
            ..Default::default()
        },
    ];
    for tr in &bad_inverse_transforms {
        let (sx, sy) = tr.inverse_map_point(8.5, 8.5, 16, 16, 16, 16);
        assert!(
            sx.is_infinite() && sy.is_infinite(),
            "degenerate transform {tr:?} must return (Inf, Inf), got ({sx}, {sy})"
        );
    }

    // 有効倍率・有効移動 + rotation_deg = 1e40 は有限座標を返す
    let (rx, ry) = extreme_rot.inverse_map_point(8.5, 8.5, 16, 16, 16, 16);
    assert!(
        rx.is_finite() && ry.is_finite(),
        "valid transform with rotation_deg=1e40 must return finite inverse coords: ({rx}, {ry})"
    );

    // 4. 透明 (NaN, +Inf, -Inf) RGB 隣接画素を持つ画像を拡大・回転しても不透明隣接画素へ漏れず有限・非ゼロアルファ維持
    let mixed_nan_src = mixed_nan_border_canvas(6, 6, [230, 120, 40, 255]);
    let mixed_nan_out = transform_layer_to_canvas(
        &mixed_nan_src,
        12,
        12,
        &LayerTransformSpec {
            scale_x: 2.0,
            scale_y: 2.0,
            rotation_deg: 25.0,
            ..Default::default()
        },
    )
    .expect("transform mixed nan src");
    assert!(
        mixed_nan_out.all_pixels_finite(),
        "transform of mixed transparent NaN/Inf RGB border canvas must stay finite"
    );
    assert!(
        mixed_nan_out.sample_srgb_pixel(6, 6).expect("center")[3] > 0,
        "opaque center pixel next to transparent NaN/Inf border must keep non-zero alpha after transform"
    );
}

/// S5: ベクター文字・図形の退化輪郭・負角丸・過大線幅・極大配置防御
#[test]
fn s5_vector_layer_guards_faint_outline_negative_radius_huge_stroke_and_extreme_placement() {
    let (w, h) = (32u32, 32u32);
    let vp = VectorPlacement::new(w, h, w, h, &LayerTransformSpec::default());

    // 1. 芯画素 (>= 0.5) を持たない薄い文字マスクに過大 outline_width を与えても全面塗りつぶししない
    let mut faint_cov = vec![0.0_f32; (w * h) as usize];
    faint_cov[(16 * w + 16) as usize] = 0.25;
    let faint_mask = TextCoverageMask {
        width: w,
        height: h,
        coverage: faint_cov,
    };
    for outline_width in [1e7_f64, f64::MAX] {
        let mut spec = default_text_spec();
        spec.outline_width = outline_width;
        let out = paint_text_layer(&faint_mask, &spec, &vp).expect("faint outline");
        assert!(out.all_pixels_finite());
        assert_eq!(
            out.sample_srgb_pixel(0, 0).expect("corner")[3],
            0,
            "faint mask (<0.5) with outline_width={outline_width} must not flood corner"
        );
    }

    // 対照群: 芯画素 (>= 0.5) がある通常文字では縁取りが描かれる
    let mut core_cov = vec![0.0_f32; (w * h) as usize];
    for y in 12..20 {
        for x in 12..20 {
            core_cov[(y * w + x) as usize] = 1.0;
        }
    }
    let core_mask = TextCoverageMask {
        width: w,
        height: h,
        coverage: core_cov,
    };
    let core_out = paint_text_layer(&core_mask, &default_text_spec(), &vp).expect("core outline");
    let edge_px = core_out.sample_srgb_pixel(9, 16).expect("outline px");
    assert!(
        edge_px[0] > 200 && edge_px[1] < 50 && edge_px[3] > 200,
        "core glyph must still render red outline: {edge_px:?}"
    );

    // 2. coverage に NaN/±Inf が混在、および alpha=0 × +Inf でも全画素有限
    let mut bad_cov = vec![0.0_f32; (w * h) as usize];
    bad_cov[0] = f32::NAN;
    bad_cov[1] = f32::INFINITY;
    bad_cov[2] = f32::NEG_INFINITY;
    let bad_mask = TextCoverageMask {
        width: w,
        height: h,
        coverage: bad_cov,
    };
    let mut alpha_zero_spec = default_text_spec();
    alpha_zero_spec.color_hex = "#ff000000".to_string();
    alpha_zero_spec.outline_width = 0.0;
    let bad_out = paint_text_layer(&bad_mask, &alpha_zero_spec, &vp).expect("bad cov");
    assert!(bad_out.all_pixels_finite());

    // 3. plan_text_lines の非有限 / f32 オーバーフロー耐性
    let bad_text_spec = TextRenderSpec {
        text: "あ\nい".to_string(),
        font_family: "sans-serif".to_string(),
        font_size: 1e200,
        color_hex: "#ffffff".to_string(),
        align: TextAlignSpec::Center,
        line_height: f64::NAN,
        outline_color_hex: None,
        outline_width: 0.0,
    };
    let lines = plan_text_lines(
        &bad_text_spec,
        128,
        128,
        &[f32::NAN, f32::INFINITY],
        f32::NAN,
        f32::NEG_INFINITY,
    );
    assert_eq!(lines.len(), 2);
    for line in lines {
        assert!(
            line.origin_x.is_finite() && line.baseline_y.is_finite(),
            "plan_text_lines must stay finite: {line:?}"
        );
    }

    // 4. RoundedRect: corner_radius = -10.0 と NaN が 0.0 と完全一致
    let rect_at_radius = |r: f64| {
        render_shape_layer(
            &ShapeRenderSpec {
                kind: ShapeKindSpec::RoundedRect,
                fill_hex: Some("#ffffff".to_string()),
                stroke_hex: None,
                stroke_width: 0.0,
                corner_radius: r,
                width_px: Some(20),
                height_px: Some(20),
            },
            &vp,
        )
        .expect("rounded rect")
        .to_rgba8()
    };
    let r0 = rect_at_radius(0.0);
    assert_eq!(
        rect_at_radius(-10.0),
        r0,
        "negative corner_radius must clamp to 0"
    );
    assert_eq!(
        rect_at_radius(f64::NAN),
        r0,
        "NaN corner_radius must normalize to 0"
    );

    // 5. stroke_width = Inf / 1e308 で全面塗りつぶしされない（Line は width_px/height_px: None）
    for kind in [
        ShapeKindSpec::Rectangle,
        ShapeKindSpec::RoundedRect,
        ShapeKindSpec::Ellipse,
        ShapeKindSpec::Line,
    ] {
        for sw in [f64::INFINITY, 1e308] {
            let out = render_shape_layer(
                &ShapeRenderSpec {
                    kind,
                    fill_hex: None,
                    stroke_hex: Some("#ff0000".to_string()),
                    stroke_width: sw,
                    corner_radius: 4.0,
                    width_px: None,
                    height_px: None,
                },
                &vp,
            )
            .expect("huge stroke");
            assert!(out.all_pixels_finite());
            assert_eq!(
                out.sample_srgb_pixel(0, 0).expect("corner")[3],
                0,
                "{kind:?} stroke_width={sw} must not flood entire canvas"
            );
        }
    }

    // 6. VectorPlacement: rotation_deg = 1e40 / offset_x = 1e40 / NaN
    for tr in [
        LayerTransformSpec {
            rotation_deg: 1e40,
            ..Default::default()
        },
        LayerTransformSpec {
            offset_x: 1e40,
            ..Default::default()
        },
        LayerTransformSpec {
            offset_x: f64::NAN,
            ..Default::default()
        },
    ] {
        let ext_vp = VectorPlacement::new(w, h, w, h, &tr);
        assert!(
            ext_vp.mean_scale().is_finite(),
            "mean_scale must be finite for {tr:?}"
        );
        let shape_out = render_shape_layer(
            &ShapeRenderSpec {
                kind: ShapeKindSpec::Ellipse,
                fill_hex: Some("#00ff00".to_string()),
                stroke_hex: Some("#ff0000".to_string()),
                stroke_width: 2.0,
                corner_radius: 0.0,
                width_px: Some(12),
                height_px: Some(12),
            },
            &ext_vp,
        )
        .expect("extreme placement shape");
        assert!(shape_out.all_pixels_finite());
        let text_out = paint_text_layer(&core_mask, &default_text_spec(), &ext_vp)
            .expect("extreme placement text");
        assert!(text_out.all_pixels_finite());
    }
}

/// S6: PSD 書き出しの異常入力拒否と調整レイヤーマスクの実値整合
#[test]
fn s6_psd_export_rejects_invalid_inputs_and_preserves_adjustment_mask_values() {
    let (w, h) = (16u32, 16u32);

    // 1. 調整レイヤーのマスク内/外・非表示・不透明度0の実値整合
    let mut masked_adj = retouch_layer("adj_masked", "normal", 1.0, true).as_adjustment();
    masked_adj.base.adjustment.exposure = 1.5;
    masked_adj.brush_strokes.push(BrushStrokeSpec {
        target: BrushTarget::MaskHide,
        points: vec![BrushPoint::new(2.0, 2.0), BrushPoint::new(2.0, 14.0)],
        radius_px: 3.0,
        hardness: 1.0,
        opacity: 1.0,
        color_hex: "#000000".to_string(),
        spacing: 0.25,
        selection: None,
    });
    let mut hidden_adj = retouch_layer("adj_hidden", "normal", 1.0, false).as_adjustment();
    hidden_adj.base.adjustment.exposure = -3.0;
    let mut zero_op_adj = retouch_layer("adj_zero", "normal", 0.0, true).as_adjustment();
    zero_op_adj.base.adjustment.exposure = 3.0;

    let req = RetouchRenderRequest {
        project_id: "s6_adj".to_string(),
        revision: 1,
        width: w,
        height: h,
        background_hex: "#306090".to_string(),
        layers: vec![masked_adj.clone()],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: None,
    };
    let expected_canvas =
        composite_retouch_layers(&req, &[RetouchLayerSource::Empty]).expect("composite");
    let psd_doc = build_retouch_psd_document(&req, &[None], None).expect("psd doc");
    assert_eq!(psd_doc.flattened_rgba8, expected_canvas.to_rgba8());

    let adj_rgba = &psd_doc.layers[0].rgba8;
    // マスク内（x=13, y=8）は調整後色＋a == 255、composite と一致
    let inside_idx = (8 * w + 13) as usize * 4;
    let inside_px = &adj_rgba[inside_idx..inside_idx + 4];
    assert_eq!(inside_px[3], 255);
    assert_eq!(
        inside_px,
        &expected_canvas.sample_srgb_pixel(13, 8).expect("px")
    );
    // マスク外（x=2, y=8）は a == 0
    let outside_idx = (8 * w + 2) as usize * 4;
    assert_eq!(adj_rgba[outside_idx + 3], 0);

    // 非表示・不透明度0のみなら背景色と完全一致し、フラグ・不透明度を保持
    let hidden_req = RetouchRenderRequest {
        project_id: "s6_hidden".to_string(),
        revision: 1,
        width: w,
        height: h,
        background_hex: "#306090".to_string(),
        layers: vec![hidden_adj, zero_op_adj],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: None,
    };
    let hidden_doc = build_retouch_psd_document(&hidden_req, &[None, None], None).expect("doc");
    assert!(!hidden_doc.layers[0].visible);
    assert_eq!(hidden_doc.layers[1].opacity, 0);
    for px in hidden_doc.flattened_rgba8.as_chunks::<4>().0 {
        assert_eq!(px, &[0x30, 0x60, 0x90, 255]);
    }

    // 2. export_psd_bytes 異常入力拒否（0寸法 / 30_001 / バッファ長不一致 / i32 オーバーフロー / レイヤー数上限超過）
    let valid_layer = PsdExportLayer {
        name: "ok".to_string(),
        top: 0,
        left: 0,
        width: 1,
        height: 1,
        opacity: 255,
        blend_mode: RenderBlendMode::Normal,
        visible: true,
        rgba8: vec![255, 255, 255, 255],
    };

    for (dw, dh) in [(0u32, 1u32), (1, 0), (30_001, 1), (1, 30_001)] {
        let doc = PsdExportDocument {
            width: dw,
            height: dh,
            layers: Vec::new(),
            flattened_rgba8: Vec::new(),
        };
        assert!(matches!(
            export_psd_bytes(&doc),
            Err(RenderError::InvalidRequest(_))
        ));
    }

    // キャンバスバッファ長不一致
    assert!(matches!(
        export_psd_bytes(&PsdExportDocument {
            width: 2,
            height: 2,
            layers: Vec::new(),
            flattened_rgba8: vec![0u8; 12],
        }),
        Err(RenderError::InvalidRequest(_))
    ));

    // レイヤーバッファ長不一致
    let mut bad_buf_layer = valid_layer.clone();
    bad_buf_layer.rgba8 = vec![0u8; 3];
    assert!(matches!(
        export_psd_bytes(&PsdExportDocument {
            width: 1,
            height: 1,
            layers: vec![bad_buf_layer],
            flattened_rgba8: vec![0u8; 4],
        }),
        Err(RenderError::InvalidRequest(_))
    ));

    // top + height / left + width の i32 オーバーフロー
    let mut ovf_top = valid_layer.clone();
    ovf_top.top = i32::MAX;
    assert!(matches!(
        export_psd_bytes(&PsdExportDocument {
            width: 1,
            height: 1,
            layers: vec![ovf_top],
            flattened_rgba8: vec![0u8; 4],
        }),
        Err(RenderError::InvalidRequest(_))
    ));
    let mut ovf_left = valid_layer.clone();
    ovf_left.left = i32::MAX;
    assert!(matches!(
        export_psd_bytes(&PsdExportDocument {
            width: 1,
            height: 1,
            layers: vec![ovf_left],
            flattened_rgba8: vec![0u8; 4],
        }),
        Err(RenderError::InvalidRequest(_))
    ));

    // レイヤー数上限（32_767）超過
    let too_many_layers = vec![valid_layer; (i16::MAX as usize) + 1];
    assert!(matches!(
        export_psd_bytes(&PsdExportDocument {
            width: 1,
            height: 1,
            layers: too_many_layers,
            flattened_rgba8: vec![0u8; 4],
        }),
        Err(RenderError::InvalidRequest(_))
    ));
}
