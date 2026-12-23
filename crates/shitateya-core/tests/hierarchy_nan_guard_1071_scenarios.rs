use shitateya_core::features::timeline::domain::transform_hierarchy::{
    detect_parent_cycle, evaluate_world_transform_at_ms, world_to_local, Affine2D,
    ResolvedClipHierarchy, ResolvedHierarchyAncestor,
};
use shitateya_core::features::timeline::domain::{ClipTransform, KeyframeProperty, KeyframeSpec};

fn hash_f64s(values: &[f64]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for v in values {
        for b in v.to_bits().to_le_bytes() {
            hash ^= u64::from(b);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3u64);
        }
    }
    hash
}

fn mat_finite(m: &Affine2D) -> bool {
    m.a.is_finite() && m.b.is_finite() && m.tx.is_finite() && m.ty.is_finite()
}

#[test]
fn scenario_1_non_finite_and_extreme_hierarchy_math_stays_finite() {
    let bad_vals = [
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::MAX,
        f64::MIN,
    ];
    let mut invalid = 0usize;
    let mut total = 0usize;

    // 1. Affine2D::from_local_transform
    for field in ["zoom", "rotation_deg", "pan_x", "pan_y", "anchor"] {
        for &val in &bad_vals {
            let mut tr = ClipTransform::default();
            let mut ax = 0.1;
            let mut ay = -0.1;
            match field {
                "zoom" => tr.zoom = val,
                "rotation_deg" => tr.rotation_deg = val,
                "pan_x" => tr.pan_x = val,
                "pan_y" => tr.pan_y = val,
                "anchor" => {
                    ax = val;
                    ay = val;
                }
                _ => unreachable!(),
            }
            total += 1;
            let m = Affine2D::from_local_transform(&tr, ax, ay, 1920, 1080);
            if !mat_finite(&m) {
                invalid += 1;
                eprintln!("LOCAL_MAT_BAD {field}={val} -> {m:?}");
            }
        }
    }

    // 2. Affine2D::inverse with overflowing translation
    total += 1;
    let overflow_mat = Affine2D {
        a: 1e-6,
        b: 1e-6,
        tx: f64::MAX,
        ty: f64::MAX,
    };
    if let Some(inv) = overflow_mat.inverse() {
        if !mat_finite(&inv) {
            invalid += 1;
            eprintln!("INVERSE_OVERFLOW_BAD -> Some({inv:?})");
        }
    }

    // 3. evaluate_world_transform_at_ms with bad timeline_time_ms / ancestor / local
    for &val in &bad_vals {
        let anc = ResolvedHierarchyAncestor {
            clip_id: "parent".to_string(),
            start_ms: 0,
            duration_ms: 2000,
            transform: ClipTransform {
                zoom: val,
                rotation_deg: val,
                pan_x: val,
                pan_y: val,
                ..ClipTransform::default()
            },
            keyframes: vec![KeyframeSpec {
                id: "kf-1".to_string(),
                time_ms: 0,
                property: KeyframeProperty::Zoom,
                value: val,
                easing: Default::default(),
            }],
            anchor_x: val,
            anchor_y: val,
        };
        let hierarchy = ResolvedClipHierarchy {
            anchor_x: val,
            anchor_y: val,
            ancestors: vec![anc],
        };
        let local = ClipTransform {
            zoom: val,
            rotation_deg: val,
            pan_x: val,
            pan_y: val,
            ..ClipTransform::default()
        };
        total += 1;
        let eval = evaluate_world_transform_at_ms(&local, &hierarchy, val, 1920, 1080, 30);
        let ok = mat_finite(&eval.world_matrix)
            && eval.world_transform.pan_x.is_finite()
            && eval.world_transform.pan_y.is_finite()
            && eval.world_transform.zoom.is_finite()
            && eval.world_transform.rotation_deg.is_finite()
            && eval.world_anchor_px.0.is_finite()
            && eval.world_anchor_px.1.is_finite()
            && eval.world_center_px.0.is_finite()
            && eval.world_center_px.1.is_finite()
            && eval.continuous_rotation_deg.is_finite();
        if !ok {
            invalid += 1;
            eprintln!("EVAL_WORLD_BAD val={val} -> {eval:?}");
        }
    }

    // 4. world_to_local with non-finite rotations / matrix
    let bad_target = Affine2D {
        a: f64::NAN,
        b: f64::INFINITY,
        tx: f64::NEG_INFINITY,
        ty: f64::MAX,
    };
    total += 1;
    let w2l = world_to_local(
        &Affine2D::identity(),
        f64::NAN,
        &bad_target,
        f64::INFINITY,
        &ClipTransform::default(),
        0.2,
        -0.2,
        1920,
        1080,
    );
    match w2l {
        Ok(tr) => {
            if !(tr.pan_x.is_finite()
                && tr.pan_y.is_finite()
                && tr.zoom.is_finite()
                && tr.rotation_deg.is_finite())
            {
                invalid += 1;
                eprintln!("WORLD_TO_LOCAL_BAD -> Ok({tr:?})");
            }
        }
        Err(e) => {
            eprintln!("WORLD_TO_LOCAL_ERR (safe fail) -> {e}");
        }
    }

    eprintln!("SCENARIO_1_SUMMARY: total_cases={total} invalid_cases={invalid}");
    assert_eq!(
        invalid, 0,
        "親子連動・支点異常値テスト {total} 件中 {invalid} 件で非有限値が出力されました"
    );
}

#[test]
fn scenario_2_whitespace_padded_parent_cycles_are_rejected() {
    let mut bypassed = 0usize;
    let mut total = 0usize;

    // 1. 自己参照（子・親片側空白）
    for (child, parent) in [
        ("clip_a", " clip_a "),
        (" clip_a ", "clip_a"),
        ("  clip_a", "clip_a\t"),
    ] {
        total += 1;
        if detect_parent_cycle(child, parent, |_| None).is_ok() {
            bypassed += 1;
            eprintln!("SELF_CYCLE_BYPASS child={child:?} parent={parent:?}");
        }
    }

    // 2. 多段循環（途中に空白付き ID）
    total += 1;
    let multi_res = detect_parent_cycle("clip_a", " clip_b ", |id| match id {
        "clip_b" => Some(" clip_a "),
        _ => None,
    });
    if multi_res.is_ok() {
        bypassed += 1;
        eprintln!("MULTI_CYCLE_BYPASS clip_a -> ' clip_b ' -> ' clip_a '");
    }

    // 3. 祖先側ループ（空白差）
    total += 1;
    let ancestor_loop_res = detect_parent_cycle("clip_a", "clip_b", |id| match id {
        "clip_b" => Some(" clip_c "),
        "clip_c" => Some("clip_b "),
        _ => None,
    });
    if ancestor_loop_res.is_ok() {
        bypassed += 1;
        eprintln!("ANCESTOR_LOOP_BYPASS clip_a -> clip_b -> ' clip_c ' -> 'clip_b '");
    }

    eprintln!("SCENARIO_2_SUMMARY: total_cases={total} bypassed_cases={bypassed}");
    assert_eq!(
        bypassed, 0,
        "空白付き循環検査 {total} 件中 {bypassed} 件ですり抜けが発生しました"
    );
}

#[test]
fn scenario_3_normal_hierarchy_baseline_unchanged() {
    let parent = ResolvedHierarchyAncestor {
        clip_id: "parent".to_string(),
        start_ms: 0,
        duration_ms: 2000,
        transform: ClipTransform {
            pan_x: 0.12,
            pan_y: -0.05,
            zoom: 1.4,
            rotation_deg: 25.0,
            ..ClipTransform::default()
        },
        keyframes: Vec::new(),
        anchor_x: 0.08,
        anchor_y: -0.04,
    };
    let hierarchy = ResolvedClipHierarchy {
        anchor_x: -0.1,
        anchor_y: 0.15,
        ancestors: vec![parent],
    };
    let child_local = ClipTransform {
        pan_x: 0.2,
        pan_y: 0.1,
        zoom: 0.85,
        rotation_deg: -12.0,
        ..ClipTransform::default()
    };
    let eval = evaluate_world_transform_at_ms(&child_local, &hierarchy, 500.0, 1920, 1080, 30);
    let vals = [
        eval.world_matrix.a,
        eval.world_matrix.b,
        eval.world_matrix.tx,
        eval.world_matrix.ty,
        eval.world_transform.pan_x,
        eval.world_transform.pan_y,
        eval.world_transform.zoom,
        eval.world_transform.rotation_deg,
        eval.world_anchor_px.0,
        eval.world_anchor_px.1,
        eval.world_center_px.0,
        eval.world_center_px.1,
        eval.continuous_rotation_deg,
    ];
    let h = hash_f64s(&vals);
    assert_eq!(h, 0x47c8a39ed5cfd7b2);
    eprintln!("SCENARIO_3_BASELINE: count={} hash={h:#018x}", vals.len());
}
