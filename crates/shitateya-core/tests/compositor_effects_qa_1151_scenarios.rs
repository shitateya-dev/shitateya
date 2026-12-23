//! Issue #1151: `render/domain/compositor.rs` + `render/domain/effects.rs` boundary,
//! numerical safety, overflow prevention, and spec alignment scenarios.

use shitateya_core::features::render::domain::{
    apply_alpha_mask, apply_drop_shadow, apply_gaussian_blur, apply_rounded_mask_in_transform,
    apply_stroke_border, composite_retouch_layers, composite_scene, AlphaMaskSpec, BrushPoint,
    BrushStrokeSpec, BrushTarget, DecodedLayerImage, LayerEffectSpec, LayerTransformSpec,
    LinearCanvas, LinearRgba, ProLayerSpec, RenderAdjustment, RenderBlendMode, RenderError,
    RenderLayerSpec, RenderRequest, RetouchLayerSource, RetouchLayerSpec, RetouchRenderRequest,
};

fn base_render_layer(id: &str, opacity: f64, visible: bool) -> RenderLayerSpec {
    RenderLayerSpec {
        id: id.to_string(),
        visible,
        opacity,
        blend_mode_key: "normal".to_string(),
        source_path: None,
        adjustment: RenderAdjustment::default(),
    }
}

fn base_retouch_layer(id: &str, opacity: f64, visible: bool) -> RetouchLayerSpec {
    ProLayerSpec {
        id: id.to_string(),
        visible,
        opacity,
        blend_mode_key: "normal".to_string(),
        source_path: None,
        adjustment: RenderAdjustment::default(),
        color_preset: None,
        transform: LayerTransformSpec::default(),
        effects: Vec::new(),
    }
    .into_retouch()
}

fn make_solid_decoded(w: u32, h: u32, rgba: [u8; 4]) -> DecodedLayerImage {
    let mut rgba8 = Vec::with_capacity((w as usize) * (h as usize) * 4);
    for _ in 0..(w as usize) * (h as usize) {
        rgba8.extend_from_slice(&rgba);
    }
    DecodedLayerImage {
        width: w,
        height: h,
        rgba8,
    }
}

/// S1: 極大有限 HDR 画素に対するシャープネス（アンシャープマスク）とブレンド合成の
/// オーバーフローによる真っ黒化・1.0 への崩落防止（通常画素の非退行対照を含む）。
#[test]
fn s1_hdr_unsharp_mask_and_blend_over_do_not_overflow_to_black_or_one() {
    // 1. 均一 r = 1e38 の不透明キャンバスへ sharpness > 0.0 を掛けても真っ黒化しない
    let mut uniform_hdr =
        LinearCanvas::solid(5, 5, LinearRgba::new(1e38, 1e38, 1e38, 1.0)).expect("hdr canvas");
    uniform_hdr.apply_adjustment(&RenderAdjustment {
        sharpness: 0.8,
        ..Default::default()
    });
    assert!(
        uniform_hdr.all_pixels_finite(),
        "uniform HDR canvas must stay finite after sharpness"
    );
    let center = uniform_hdr.sample_srgb_pixel(2, 2).expect("center srgb");
    assert_eq!(center[3], 255);

    // 2. 中心だけ極大 f32::MAX・周囲 0.0 でも真っ黒化や 1.0 崩落を起こさない
    let mut peak_canvas =
        LinearCanvas::solid(5, 5, LinearRgba::new(0.0, 0.0, 0.0, 1.0)).expect("peak bg");
    let center_rect = AlphaMaskSpec::Rect {
        x: 0.4,
        y: 0.4,
        width: 0.2,
        height: 0.2,
        feather: 0.0,
        invert: false,
    };
    let mut center_mask =
        LinearCanvas::solid(5, 5, LinearRgba::new(f32::MAX, f32::MAX, f32::MAX, 1.0))
            .expect("center mask");
    apply_alpha_mask(&mut center_mask, &center_rect).expect("center rect mask");
    peak_canvas.blend_over(&center_mask, 1.0, RenderBlendMode::Normal);
    peak_canvas.apply_adjustment(&RenderAdjustment {
        sharpness: 0.8,
        ..Default::default()
    });
    assert!(peak_canvas.all_pixels_finite());
    peak_canvas.apply_adjustment(&RenderAdjustment {
        exposure: -5.0,
        ..Default::default()
    });
    let peak_after = peak_canvas.sample_srgb_pixel(2, 2).expect("peak after");
    assert_eq!(
        peak_after,
        [255, 255, 255, 255],
        "center f32::MAX HDR collapsed during sharpness: after -5 EV sRGB={peak_after:?}"
    );

    // 3. composite_scene / blend_over で実際に f32 オーバーフローを起こすアルファ組
    //    (da, sa) = (0.01, 0.5), (0.02, 0.5), (0.01, 0.06) × dst = src = f32::MAX
    for (da, sa) in [
        (0.01_f32, 0.5_f32),
        (0.02_f32, 0.5_f32),
        (0.01_f32, 0.06_f32),
    ] {
        let mut dst = LinearCanvas::solid(2, 2, LinearRgba::new(f32::MAX, f32::MAX, f32::MAX, da))
            .expect("dst");
        let src = LinearCanvas::solid(2, 2, LinearRgba::new(f32::MAX, f32::MAX, f32::MAX, sa))
            .expect("src");
        dst.blend_over(&src, 1.0, RenderBlendMode::Normal);
        assert!(
            dst.all_pixels_finite(),
            "blend_over must stay finite for da={da}, sa={sa}"
        );
        // もし 1.0 へ潰れていたら、その上に exposure = -5.0（1/32 倍）を掛けると sRGB が ~51 に落ちる。
        // 正常に >= 1e37 が維持されていれば exposure = -5.0 後も sRGB == 255 のまま！
        dst.apply_adjustment(&RenderAdjustment {
            exposure: -5.0,
            ..Default::default()
        });
        let px = dst.sample_srgb_pixel(0, 0).expect("px");
        assert_eq!(
            px[0], 255,
            "blend_over overflow collapsed HDR channel for da={da}, sa={sa}: after -5 EV sRGB={px:?}"
        );
        assert_eq!(px[1], 255);
        assert_eq!(px[2], 255);
    }

    // sharpness の HDR 崩落も -5 EV 後の sRGB == 255 で公開 API のみから厳密に検出する
    // (0.0 -> 0, 1.0 -> 51, >= 1e37 -> 255)
    uniform_hdr.apply_adjustment(&RenderAdjustment {
        exposure: -5.0,
        ..Default::default()
    });
    let after_ev = uniform_hdr.sample_srgb_pixel(2, 2).expect("after ev");
    assert_eq!(
        after_ev[0], 255,
        "uniform 1e38 HDR collapsed during sharpness: after -5 EV sRGB={after_ev:?}"
    );
    assert_eq!(after_ev[1], 255);
    assert_eq!(after_ev[2], 255);
    assert_eq!(after_ev[3], 255);

    // 3. 対照群: 通常の sRGB 画像に対するシャープネスとブレンド合成が正常に動作する
    let mut normal_dst =
        LinearCanvas::solid(4, 4, LinearRgba::from_srgb_u8(120, 180, 220, 255)).expect("normal");
    let normal_src =
        LinearCanvas::solid(4, 4, LinearRgba::from_srgb_u8(240, 80, 40, 255)).expect("src");
    normal_dst.blend_over(&normal_src, 0.5, RenderBlendMode::Normal);
    let blended = normal_dst.sample_srgb_pixel(1, 1).expect("blended");
    assert!(
        blended[0] > 160 && blended[1] < 160 && blended[3] == 255,
        "normal blend regressed: {blended:?}"
    );

    let mut sharp_rgba = make_solid_decoded(5, 5, [100, 100, 100, 255]).rgba8;
    let c = (2 * 5 + 2) * 4;
    sharp_rgba[c..c + 4].copy_from_slice(&[200, 200, 200, 255]);
    let mut sharp_normal = LinearCanvas::from_decoded(&DecodedLayerImage {
        width: 5,
        height: 5,
        rgba8: sharp_rgba,
    })
    .expect("sharp normal");
    sharp_normal.apply_adjustment(&RenderAdjustment {
        sharpness: 0.8,
        ..Default::default()
    });
    assert!(
        sharp_normal.sample_srgb_pixel(2, 2).expect("c")[0] > 200,
        "normal sharpness must enhance center contrast"
    );
}

/// S2: 合成入口での範囲外不透明度・過大キャンバス寸法拒否、`-0.0` 許容、
/// および `blend_adjustment_over` の非有限・範囲外 `dst.a` 正規化。
#[test]
fn s2_compositor_rejects_out_of_range_opacity_and_huge_dims_and_normalizes_adjustment_alpha() {
    // 1. 範囲外有限不透明度（visible: false 含む）は Err
    for bad_opacity in [-0.1, -1.0, 1.0001, 2.0] {
        for visible in [true, false] {
            let req = RenderRequest {
                project_id: "s2_bad_op".to_string(),
                revision: 1,
                width: 4,
                height: 4,
                background_hex: "#000000".to_string(),
                layers: vec![base_render_layer("l1", bad_opacity, visible)],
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
                layers: vec![base_retouch_layer("l1", bad_opacity, visible)],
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

    // 2. -0.0 不透明度は 0.0 相当として受け入れスキップされる
    let neg_zero_req = RenderRequest {
        project_id: "s2_neg_zero".to_string(),
        revision: 1,
        width: 4,
        height: 4,
        background_hex: "#112233".to_string(),
        layers: vec![base_render_layer("l1", -0.0, true)],
        master_adjustment: RenderAdjustment::default(),
        crop: None,
    };
    let neg_zero_out = composite_scene(&neg_zero_req, &[None]).expect("-0.0 opacity accepted");
    assert_eq!(
        neg_zero_out.sample_srgb_pixel(0, 0).expect("px"),
        [0x11, 0x22, 0x33, 255]
    );

    // 3. 16_384 を超える過大キャンバス寸法をメモリ確保なしで即座に拒否
    for (w, h) in [(16_385, 1), (1, 16_385), (100_000, 100_000)] {
        let req = RenderRequest {
            project_id: "s2_huge".to_string(),
            revision: 1,
            width: w,
            height: h,
            background_hex: "#000000".to_string(),
            layers: vec![],
            master_adjustment: RenderAdjustment::default(),
            crop: None,
        };
        assert!(
            matches!(
                composite_scene(&req, &[]),
                Err(RenderError::InvalidRequest(_))
            ),
            "composite_scene must reject {w}x{h}"
        );

        let rreq = RetouchRenderRequest {
            project_id: "s2_huge_r".to_string(),
            revision: 1,
            width: w,
            height: h,
            background_hex: "#000000".to_string(),
            layers: vec![],
            master_adjustment: RenderAdjustment::default(),
            master_preset: None,
            tone_curve: None,
            selection: None,
            crop: None,
        };
        assert!(
            matches!(
                composite_retouch_layers(&rreq, &[]),
                Err(RenderError::InvalidRequest(_))
            ),
            "composite_retouch_layers must reject {w}x{h}"
        );
    }

    // 4. blend_adjustment_over: 非有限 dst.a を TRANSPARENT へ正規化し、有限 > 1.0 を 1.0 へクランプ
    let adjusted = LinearCanvas::solid(4, 4, LinearRgba::new(0.8, 0.2, 0.2, 1.0)).expect("adj");
    for bad_a in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        let mut dst =
            LinearCanvas::solid(4, 4, LinearRgba::new(0.5, 0.5, 0.5, bad_a)).expect("dst");
        dst.blend_adjustment_over(&adjusted, None, 1.0, RenderBlendMode::Normal);
        assert!(
            dst.all_pixels_finite(),
            "blend_adjustment_over must normalize non-finite dst.a={bad_a}"
        );
        assert_eq!(
            dst.sample_srgb_pixel(1, 1).expect("px"),
            [0, 0, 0, 0],
            "non-finite dst.a={bad_a} must become TRANSPARENT"
        );
    }

    // 有限 > 1.0 の dst.a を 1.0 へクランプすることを半透明グラデーションマスクでプローブ
    // （dst.a == 5.0 が未クランプなら 5.0 * 0.5 = 2.5 -> sRGB 255 になる偽グリーンを防止）
    let mut over_alpha =
        LinearCanvas::solid(4, 4, LinearRgba::new(0.2, 0.4, 0.6, 5.0)).expect("ov");
    over_alpha.blend_adjustment_over(&adjusted, None, 0.5, RenderBlendMode::Normal);
    assert!(over_alpha.all_pixels_finite());
    apply_alpha_mask(
        &mut over_alpha,
        &AlphaMaskSpec::LinearGradient {
            start_x: 0.0,
            start_y: 0.0,
            end_x: 1.0,
            end_y: 0.0,
            invert: false,
        },
    )
    .expect("probe over_alpha");
    let probed_a = over_alpha.sample_srgb_pixel(2, 2).expect("px")[3];
    assert!(
        (60..=120).contains(&probed_a),
        "blend_adjustment_over must clamp dst.a=5.0 to 1.0 (probed={probed_a})"
    );

    // 有限負値 dst.a < 0.0 は 0.0 へ正規化され、色も維持される
    let mut neg_alpha =
        LinearCanvas::solid(4, 4, LinearRgba::new(0.2, 0.4, 0.6, -0.5)).expect("neg");
    let before_neg = neg_alpha.to_rgba8();
    neg_alpha.blend_adjustment_over(&adjusted, None, 0.5, RenderBlendMode::Normal);
    assert!(neg_alpha.all_pixels_finite());
    assert_eq!(neg_alpha.to_rgba8(), before_neg);

    // 5. 対照群: 有効範囲の不透明度・有効寸法で通常合成が正常動作する
    let fg = make_solid_decoded(16, 16, [255, 0, 0, 255]);
    let ok_req = RenderRequest {
        project_id: "s2_ok".to_string(),
        revision: 1,
        width: 16,
        height: 16,
        background_hex: "#0000ff".to_string(),
        layers: vec![base_render_layer("l1", 0.5, true)],
        master_adjustment: RenderAdjustment::default(),
        crop: None,
    };
    let ok_out = composite_scene(&ok_req, &[Some(fg)]).expect("ok composite");
    let px = ok_out.sample_srgb_pixel(8, 8).expect("px");
    assert!(px[0] > 150 && px[2] > 150 && px[3] == 255, "px={px:?}");
}

/// S3: 調整レイヤーの空・ゼロ不透明度マスク効果＋反転による全面消失防止と、
/// 不正なマスクストロークの拒否。
#[test]
fn s3_adjustment_layer_empty_mask_effect_and_invalid_stroke_guards() {
    let bg = make_solid_decoded(12, 12, [100, 100, 100, 255]);

    // 基準: マスク未設定で exposure = +2.0 を掛けた結果
    let mut baseline_adj = base_retouch_layer("adj", 1.0, true).as_adjustment();
    baseline_adj.base.adjustment.exposure = 2.0;
    let baseline_req = RetouchRenderRequest {
        project_id: "s3_base".to_string(),
        revision: 1,
        width: 12,
        height: 12,
        background_hex: "#000000".to_string(),
        layers: vec![base_retouch_layer("bg", 1.0, true), baseline_adj],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: None,
    };
    let baseline = composite_retouch_layers(
        &baseline_req,
        &[RetouchLayerSource::Raster(&bg), RetouchLayerSource::Empty],
    )
    .expect("baseline");
    let baseline_px = baseline.sample_srgb_pixel(6, 6).expect("base px");
    assert!(
        baseline_px[0] > 180,
        "baseline must brighten gray: {baseline_px:?}"
    );

    // 1. 空点列 / opacity == 0.0 / opacity <= 1e-6 の BrushStroke(MaskHide | MaskReveal) + mask_inverted: true
    let noop_strokes = [
        BrushStrokeSpec {
            target: BrushTarget::MaskHide,
            color_hex: "#000000".to_string(),
            spacing: 0.25,
            radius_px: 4.0,
            hardness: 0.8,
            opacity: 1.0,
            points: vec![],
            selection: None,
        },
        BrushStrokeSpec {
            target: BrushTarget::MaskReveal,
            color_hex: "#000000".to_string(),
            spacing: 0.25,
            radius_px: 4.0,
            hardness: 0.8,
            opacity: 1.0,
            points: vec![],
            selection: None,
        },
        BrushStrokeSpec {
            target: BrushTarget::MaskHide,
            color_hex: "#000000".to_string(),
            spacing: 0.25,
            radius_px: 4.0,
            hardness: 0.8,
            opacity: 0.0,
            points: vec![BrushPoint::new(6.0, 6.0)],
            selection: None,
        },
        BrushStrokeSpec {
            target: BrushTarget::MaskReveal,
            color_hex: "#000000".to_string(),
            spacing: 0.25,
            radius_px: 4.0,
            hardness: 0.8,
            opacity: 1e-7,
            points: vec![BrushPoint::new(6.0, 6.0)],
            selection: None,
        },
    ];
    for stroke in noop_strokes {
        let mut adj = base_retouch_layer("adj", 1.0, true).as_adjustment();
        adj.base.adjustment.exposure = 2.0;
        adj.mask_inverted = true;
        adj.base
            .effects
            .push(LayerEffectSpec::BrushStroke(stroke.clone()));
        let req = RetouchRenderRequest {
            project_id: "s3_noop".to_string(),
            revision: 1,
            width: 12,
            height: 12,
            background_hex: "#000000".to_string(),
            layers: vec![base_retouch_layer("bg", 1.0, true), adj],
            master_adjustment: RenderAdjustment::default(),
            master_preset: None,
            tone_curve: None,
            selection: None,
            crop: None,
        };
        let out = composite_retouch_layers(
            &req,
            &[RetouchLayerSource::Raster(&bg), RetouchLayerSource::Empty],
        )
        .expect("noop stroke composite");
        assert_eq!(
            out.sample_srgb_pixel(6, 6).expect("px"),
            baseline_px,
            "inverted no-op mask effect must not erase adjustment layer: {stroke:?}"
        );
    }

    // 2. 不正な MaskHide/MaskReveal ストローク（NaN 不透明度 / 負 radius_px、空点列・mask_disabled 含む）は Err
    let invalid_strokes = [
        BrushStrokeSpec {
            target: BrushTarget::MaskHide,
            color_hex: "#000000".to_string(),
            spacing: 0.25,
            radius_px: 4.0,
            hardness: 0.5,
            opacity: f32::NAN,
            points: vec![BrushPoint::new(6.0, 6.0)],
            selection: None,
        },
        BrushStrokeSpec {
            target: BrushTarget::MaskReveal,
            color_hex: "#000000".to_string(),
            spacing: 0.25,
            radius_px: -5.0,
            hardness: 0.5,
            opacity: 0.0,
            points: vec![],
            selection: None,
        },
    ];
    for bad in invalid_strokes {
        for mask_disabled in [false, true] {
            let mut adj = base_retouch_layer("adj", 1.0, true).as_adjustment();
            adj.base.adjustment.exposure = 2.0;
            adj.mask_disabled = mask_disabled;
            adj.brush_strokes.push(bad.clone());
            let req = RetouchRenderRequest {
                project_id: "s3_bad_bs".to_string(),
                revision: 1,
                width: 12,
                height: 12,
                background_hex: "#000000".to_string(),
                layers: vec![base_retouch_layer("bg", 1.0, true), adj],
                master_adjustment: RenderAdjustment::default(),
                master_preset: None,
                tone_curve: None,
                selection: None,
                crop: None,
            };
            assert!(
                matches!(
                    composite_retouch_layers(
                        &req,
                        &[RetouchLayerSource::Raster(&bg), RetouchLayerSource::Empty]
                    ),
                    Err(RenderError::InvalidRequest(_))
                ),
                "invalid brush_strokes must be rejected even when mask_disabled={mask_disabled}: {bad:?}"
            );

            let mut adj_fx = base_retouch_layer("adj", 1.0, true).as_adjustment();
            adj_fx.base.adjustment.exposure = 2.0;
            adj_fx.mask_disabled = mask_disabled;
            adj_fx
                .base
                .effects
                .push(LayerEffectSpec::BrushStroke(bad.clone()));
            let req_fx = RetouchRenderRequest {
                project_id: "s3_bad_fx".to_string(),
                revision: 1,
                width: 12,
                height: 12,
                background_hex: "#000000".to_string(),
                layers: vec![base_retouch_layer("bg", 1.0, true), adj_fx],
                master_adjustment: RenderAdjustment::default(),
                master_preset: None,
                tone_curve: None,
                selection: None,
                crop: None,
            };
            assert!(
                matches!(
                    composite_retouch_layers(
                        &req_fx,
                        &[RetouchLayerSource::Raster(&bg), RetouchLayerSource::Empty]
                    ),
                    Err(RenderError::InvalidRequest(_))
                ),
                "invalid effect BrushStroke must be rejected even when mask_disabled={mask_disabled}: {bad:?}"
            );
        }
    }

    // 3. 対照群: 有効な MaskHide ストローク + mask_inverted: true は塗った領域だけ調整を掛ける
    let mut active_adj = base_retouch_layer("adj", 1.0, true).as_adjustment();
    active_adj.base.adjustment.exposure = 2.0;
    active_adj.mask_inverted = true;
    active_adj
        .base
        .effects
        .push(LayerEffectSpec::BrushStroke(BrushStrokeSpec {
            target: BrushTarget::MaskHide,
            color_hex: "#000000".to_string(),
            spacing: 0.25,
            radius_px: 3.0,
            hardness: 1.0,
            opacity: 1.0,
            points: vec![BrushPoint::new(2.0, 2.0)],
            selection: None,
        }));
    let active_req = RetouchRenderRequest {
        project_id: "s3_active".to_string(),
        revision: 1,
        width: 12,
        height: 12,
        background_hex: "#000000".to_string(),
        layers: vec![base_retouch_layer("bg", 1.0, true), active_adj],
        master_adjustment: RenderAdjustment::default(),
        master_preset: None,
        tone_curve: None,
        selection: None,
        crop: None,
    };
    let active_out = composite_retouch_layers(
        &active_req,
        &[RetouchLayerSource::Raster(&bg), RetouchLayerSource::Empty],
    )
    .expect("active inverted mask");
    assert!(active_out.sample_srgb_pixel(2, 2).expect("painted")[0] > 180);
    assert_eq!(
        active_out.sample_srgb_pixel(10, 10).expect("unpainted")[0],
        100
    );
}

/// S4: アルファマスク（LinearGradient・Rect・LuminanceBuffer）の極大座標オーバーフロー防止と
/// 対照動作の非退行確認。
#[test]
fn s4_alpha_masks_reject_overflow_spans_and_handle_huge_finite_coords() {
    // 1. LinearGradient: dx/dy オーバーフロー、および dx.hypot(dy) オーバーフローを拒否
    let bad_gradients = [
        AlphaMaskSpec::LinearGradient {
            start_x: -1e308,
            start_y: 0.0,
            end_x: 1e308,
            end_y: 0.0,
            invert: false,
        },
        AlphaMaskSpec::LinearGradient {
            start_x: -8e307,
            start_y: -8e307,
            end_x: 8e307,
            end_y: 8e307,
            invert: false,
        },
    ];
    for mask in &bad_gradients {
        assert!(
            matches!(mask.validate(), Err(RenderError::InvalidRequest(_))),
            "LinearGradient must reject overflowing span: {mask:?}"
        );
        let mut c = LinearCanvas::solid(4, 4, LinearRgba::new(1.0, 1.0, 1.0, 1.0)).expect("c");
        assert!(matches!(
            apply_alpha_mask(&mut c, mask),
            Err(RenderError::InvalidRequest(_))
        ));
    }

    // 有効な極大スパン（dx*dx だけ溢れる 1e200 や -1e307..1e307）は有限かつ正常評価
    let wide_gradients = [
        (
            AlphaMaskSpec::LinearGradient {
                start_x: 0.0,
                start_y: 0.0,
                end_x: 1e200,
                end_y: 0.0,
                invert: false,
            },
            255_u8,
            255_u8,
        ),
        (
            AlphaMaskSpec::LinearGradient {
                start_x: -1e307,
                start_y: 0.0,
                end_x: 1e307,
                end_y: 0.0,
                invert: false,
            },
            100_u8,
            155_u8,
        ),
        // 極大座標 × 短スパン (len < 1.0) で (-Inf) * 0.0 = NaN による 1.0 反転が起きないことを検証
        (
            AlphaMaskSpec::LinearGradient {
                start_x: 1e308,
                start_y: 0.0,
                end_x: 1e308,
                end_y: 1e-5,
                invert: false,
            },
            0_u8,
            0_u8,
        ),
    ];
    for (mask, min_a, max_a) in &wide_gradients {
        let mut c = LinearCanvas::solid(4, 4, LinearRgba::new(1.0, 1.0, 1.0, 1.0)).expect("c");
        apply_alpha_mask(&mut c, mask).expect("wide finite gradient must succeed");
        assert!(c.all_pixels_finite());
        let got_a = c.sample_srgb_pixel(2, 2).expect("px")[3];
        assert!(
            (*min_a..=*max_a).contains(&got_a),
            "LinearGradient {mask:?}: expected alpha in [{min_a}, {max_a}], got {got_a}"
        );
    }

    // 2. Rect: 極大有限座標・フェザーの確定期待値
    let mut r_in = LinearCanvas::solid(4, 4, LinearRgba::new(1.0, 1.0, 1.0, 1.0)).expect("r_in");
    apply_alpha_mask(
        &mut r_in,
        &AlphaMaskSpec::Rect {
            x: 0.0,
            y: 0.0,
            width: f64::MAX,
            height: f64::MAX,
            feather: 0.0,
            invert: false,
        },
    )
    .expect("rect full inside");
    assert!(r_in.all_pixels_finite());
    assert_eq!(r_in.sample_srgb_pixel(2, 2).expect("in")[3], 255);

    let mut r_feather =
        LinearCanvas::solid(4, 4, LinearRgba::new(1.0, 1.0, 1.0, 1.0)).expect("r_feather");
    apply_alpha_mask(
        &mut r_feather,
        &AlphaMaskSpec::Rect {
            x: 0.0,
            y: 0.0,
            width: f64::MAX,
            height: f64::MAX,
            feather: f64::MAX,
            invert: false,
        },
    )
    .expect("rect max feather");
    assert!(r_feather.all_pixels_finite());
    let fa = r_feather.sample_srgb_pixel(2, 2).expect("fa")[3];
    assert!(
        (102..=153).contains(&fa),
        "expected mid feather alpha around 128 (0.5), got {fa}"
    );

    let mut r_out = LinearCanvas::solid(4, 4, LinearRgba::new(1.0, 1.0, 1.0, 1.0)).expect("r_out");
    apply_alpha_mask(
        &mut r_out,
        &AlphaMaskSpec::Rect {
            x: 1e308,
            y: 0.0,
            width: 1e308,
            height: 1.0,
            feather: 0.0,
            invert: false,
        },
    )
    .expect("rect far outside");
    assert!(r_out.all_pixels_finite());
    assert_eq!(r_out.sample_srgb_pixel(2, 2).expect("out")[3], 0);

    let mut r_out_inv =
        LinearCanvas::solid(4, 4, LinearRgba::new(1.0, 1.0, 1.0, 1.0)).expect("r_out_inv");
    apply_alpha_mask(
        &mut r_out_inv,
        &AlphaMaskSpec::Rect {
            x: 1e308,
            y: 0.0,
            width: 1e308,
            height: 1.0,
            feather: 0.0,
            invert: true,
        },
    )
    .expect("rect far outside inverted");
    assert!(r_out_inv.all_pixels_finite());
    assert_eq!(r_out_inv.sample_srgb_pixel(2, 2).expect("out_inv")[3], 255);

    // 3. 対照群: 通常の LinearGradient と LuminanceBuffer（invert 含む）
    let mut lg = LinearCanvas::solid(8, 2, LinearRgba::new(1.0, 1.0, 1.0, 1.0)).expect("lg");
    apply_alpha_mask(
        &mut lg,
        &AlphaMaskSpec::LinearGradient {
            start_x: 0.0,
            start_y: 0.5,
            end_x: 1.0,
            end_y: 0.5,
            invert: false,
        },
    )
    .expect("normal gradient");
    assert!(lg.sample_srgb_pixel(0, 0).expect("l")[3] > lg.sample_srgb_pixel(7, 0).expect("r")[3]);

    let mut luma = LinearCanvas::solid(8, 2, LinearRgba::new(1.0, 1.0, 1.0, 1.0)).expect("luma");
    apply_alpha_mask(
        &mut luma,
        &AlphaMaskSpec::LuminanceBuffer {
            width: 2,
            height: 1,
            luma8: vec![0, 255],
            invert: false,
        },
    )
    .expect("normal luma");
    assert_eq!(luma.sample_srgb_pixel(0, 0).expect("dark")[3], 0);
    assert_eq!(luma.sample_srgb_pixel(7, 0).expect("bright")[3], 255);
}

/// S5: StrokeBorder の有限 `px.a > 1.0` クランプ（必須修正）と、
/// RoundedMask 極大オフセット / DropShadow 極端設定 / GaussianBlur 対照の回帰ガード。
#[test]
fn s5_stroke_border_clamps_high_alpha_and_effects_keep_regression_guards() {
    // 1. StrokeBorder: 有限 px.a = 5.0 を縁取りあり・なし双方の生存画素で 1.0 へクランプ
    let mut high_alpha =
        LinearCanvas::solid(10, 10, LinearRgba::new(0.2, 0.4, 0.8, 5.0)).expect("high_alpha");
    apply_stroke_border(&mut high_alpha, 2.0, "#ff0000", 1.0).expect("stroke high alpha");
    assert!(high_alpha.all_pixels_finite());
    // その後 blend_over なしで apply_rounded_mask 等を通す前の生の alpha が 1.0 に収まることを、
    // apply_alpha_mask(factor = 0.5) 適用後の alpha が 0.5 (sRGB ~128) になることで公開 API 経由で確認
    // （もし px.a == 5.0 のまま残っていたら 5.0 * 0.5 = 2.5 -> clamp(0, 1) -> sRGB 255 になる！）
    let half_rect = AlphaMaskSpec::LinearGradient {
        start_x: 0.0,
        start_y: 0.0,
        end_x: 1.0,
        end_y: 0.0,
        invert: false,
    };
    apply_alpha_mask(&mut high_alpha, &half_rect).expect("probe alpha");
    let border_probe = high_alpha.sample_srgb_pixel(1, 5).expect("border");
    let interior_probe = high_alpha.sample_srgb_pixel(5, 5).expect("interior");
    assert!(
        border_probe[3] < 245,
        "stroked border pixel retained unclamped alpha > 1.0: {border_probe:?}"
    );
    assert!(
        (100..=155).contains(&interior_probe[3]),
        "unstroked interior pixel retained unclamped alpha > 1.0: {interior_probe:?}"
    );

    // 2. RoundedMask 回帰ガード: offset_x = 1e38 で全画素 TRANSPARENT かつ有限
    let mut rm = LinearCanvas::solid(10, 10, LinearRgba::new(1.0, 1.0, 1.0, 1.0)).expect("rm");
    let huge_offset = LayerTransformSpec {
        offset_x: 1e38,
        ..Default::default()
    };
    apply_rounded_mask_in_transform(&mut rm, 10, 10, &huge_offset, 3.0).expect("rm huge offset");
    assert!(rm.all_pixels_finite());
    assert!(rm.to_rgba8().iter().all(|&b| b == 0));

    // 3. DropShadow 回帰ガード: 極大オフセット ±4096.0 / blur_radius 256.0 / 透明色
    let base_fg = make_solid_decoded(10, 10, [40, 180, 90, 255]);
    let mut ds = LinearCanvas::from_decoded(&base_fg).expect("ds");
    let before_ds = ds.to_rgba8();
    apply_drop_shadow(&mut ds, 4096.0, -4096.0, 256.0, "#00000000", 1.0).expect("ds extreme");
    assert!(ds.all_pixels_finite());
    assert_eq!(ds.to_rgba8(), before_ds);

    // 4. 対照群: 通常の GaussianBlur と DropShadow
    let mut blur_rgba = make_solid_decoded(10, 10, [0, 0, 0, 255]).rgba8;
    let mid = (5 * 10 + 5) * 4;
    blur_rgba[mid..mid + 4].copy_from_slice(&[255, 255, 255, 255]);
    let mut blur = LinearCanvas::from_decoded(&DecodedLayerImage {
        width: 10,
        height: 10,
        rgba8: blur_rgba,
    })
    .expect("blur");
    apply_gaussian_blur(&mut blur, 1.5).expect("blur ok");
    assert!(blur.all_pixels_finite());
    assert!(blur.sample_srgb_pixel(5, 5).expect("c")[0] < 255);
    assert!(blur.sample_srgb_pixel(4, 5).expect("n")[0] > 0);
}
