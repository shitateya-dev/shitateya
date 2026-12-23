use shitateya_core::features::render::domain::color_space::LinearRgba;
use shitateya_core::features::render::domain::{
    apply_brush_stroke, BrushPoint, BrushStrokeSpec, BrushTarget, LayerEffectSpec,
    LayerTransformSpec, LinearCanvas, ProLayerSpec, RenderAdjustment, RetouchLayerSpec,
    RetouchRenderRequest, SelectionSpec,
};

fn base_stroke(
    selection: Option<SelectionSpec>,
    points: Vec<BrushPoint>,
    opacity: f32,
) -> BrushStrokeSpec {
    BrushStrokeSpec {
        target: BrushTarget::Paint,
        points,
        radius_px: 6.0,
        hardness: 0.8,
        opacity,
        color_hex: "#ff4422".to_string(),
        spacing: 0.25,
        selection,
    }
}

fn wrap_in_retouch_request(stroke: BrushStrokeSpec) -> RetouchRenderRequest {
    let base = ProLayerSpec {
        id: "l1".to_string(),
        visible: true,
        opacity: 1.0,
        blend_mode_key: "normal".to_string(),
        source_path: None,
        adjustment: RenderAdjustment::default(),
        color_preset: None,
        transform: LayerTransformSpec::default(),
        effects: vec![LayerEffectSpec::BrushStroke(stroke.clone())],
    };
    let layer = RetouchLayerSpec::from(base)
        .with_solid_fill_hex("#112233")
        .with_brush_strokes(vec![stroke]);
    RetouchRenderRequest {
        project_id: "proj_869".to_string(),
        revision: 1,
        width: 32,
        height: 32,
        background_hex: "#000000".to_string(),
        layers: vec![layer],
        crop: None,
        master_preset: None,
        master_adjustment: RenderAdjustment::default(),
        tone_curve: None,
        selection: None,
    }
}

#[test]
fn brush_selection_validate_869_scenarios() {
    let invalid_selections: Vec<(&str, SelectionSpec)> = vec![
        (
            "zero_width",
            SelectionSpec::rectangle(0.0, 0.0, 0.0, 10.0, 0.0),
        ),
        (
            "neg_width",
            SelectionSpec::rectangle(0.0, 0.0, -5.0, 10.0, 0.0),
        ),
        (
            "nan_height",
            SelectionSpec::ellipse(0.0, 0.0, 10.0, f32::NAN, 0.0),
        ),
        (
            "neg_feather",
            SelectionSpec::rectangle(0.0, 0.0, 10.0, 10.0, -1.0),
        ),
        (
            "huge_feather",
            SelectionSpec::ellipse(0.0, 0.0, 10.0, 10.0, 2000.0),
        ),
    ];

    let mut failures = Vec::new();
    let mut canvas =
        LinearCanvas::solid(32, 32, LinearRgba::new(0.1, 0.2, 0.3, 1.0)).expect("create canvas");

    // 1. Direct, LayerEffectSpec, and RetouchRenderRequest validation must reject invalid selections.
    for (label, sel) in &invalid_selections {
        let stroke = base_stroke(Some(sel.clone()), vec![BrushPoint::new(8.0, 8.0)], 1.0);
        let direct_ok = stroke.validate().is_ok();
        let effect_ok = LayerEffectSpec::BrushStroke(stroke.clone())
            .validate()
            .is_ok();
        let req_ok = wrap_in_retouch_request(stroke).validate().is_ok();
        eprintln!(
            "[#869] invalid={label} direct_ok={direct_ok} effect_ok={effect_ok} req_ok={req_ok}"
        );
        if direct_ok || effect_ok || req_ok {
            failures.push(format!(
                "{label}: direct_ok={direct_ok} effect_ok={effect_ok} req_ok={req_ok}"
            ));
        }
    }

    // 2. Empty points and zero opacity apply paths must also reject invalid selections.
    let bad_sel = SelectionSpec::rectangle(0.0, 0.0, -10.0, 10.0, 0.0);
    let empty_pts_stroke = base_stroke(Some(bad_sel.clone()), Vec::new(), 1.0);
    let zero_opacity_stroke = base_stroke(Some(bad_sel), vec![BrushPoint::new(8.0, 8.0)], 0.0);
    let empty_ok = apply_brush_stroke(&mut canvas, &empty_pts_stroke).is_ok();
    let zero_op_ok = apply_brush_stroke(&mut canvas, &zero_opacity_stroke).is_ok();
    eprintln!("[#869] early_return empty_pts_ok={empty_ok} zero_opacity_ok={zero_op_ok}");
    if empty_ok || zero_op_ok {
        failures.push(format!(
            "early_return: empty_pts_ok={empty_ok} zero_opacity_ok={zero_op_ok}"
        ));
    }

    // 3. Valid cases (None, valid rect, valid ellipse) must continue to pass.
    let valid_cases = vec![
        ("none", None),
        (
            "rect",
            Some(SelectionSpec::rectangle(2.0, 2.0, 16.0, 16.0, 2.0)),
        ),
        (
            "ellipse",
            Some(SelectionSpec::ellipse(4.0, 4.0, 12.0, 12.0, 1.5)),
        ),
    ];
    for (label, sel) in valid_cases {
        let stroke = base_stroke(sel, vec![BrushPoint::new(8.0, 8.0)], 0.7);
        let v_ok = stroke.validate().is_ok();
        let e_ok = LayerEffectSpec::BrushStroke(stroke.clone())
            .validate()
            .is_ok();
        let r_ok = wrap_in_retouch_request(stroke.clone()).validate().is_ok();
        let a_ok = apply_brush_stroke(&mut canvas, &stroke).is_ok();
        eprintln!("[#869] valid={label} v_ok={v_ok} e_ok={e_ok} r_ok={r_ok} a_ok={a_ok}");
        if !v_ok || !e_ok || !r_ok || !a_ok {
            failures.push(format!(
                "valid_{label}: v_ok={v_ok} e_ok={e_ok} r_ok={r_ok} a_ok={a_ok}"
            ));
        }
    }

    assert!(
        failures.is_empty(),
        "Issue #869 brush selection validation failed:\n{}",
        failures.join("\n")
    );
}
