use std::f64::consts::{FRAC_PI_2, FRAC_PI_4, PI};

use shitateya_core::features::render::domain::{
    deform_rgba8_with_skeleton, evaluate_fk, solve_fabrik_ik, solve_two_bone_ik, validate_skeleton,
    Affine2D, BendDirection, BoneDef, Point2D, RenderError, SkinningConfig, SkinningFilter,
    SkinningWeightSource, MAX_FABRIK_CHAIN_BONES, MAX_FABRIK_ITERATIONS, MAX_MESH_DIVISIONS,
    MAX_SKELETON_BONES, MAX_SKINNING_PIXELS, MAX_SKINNING_VERTICES,
};

fn assert_no_neg_zero(val: f64, label: &str) {
    assert!(val.is_finite(), "{label} must be finite, got {val}");
    assert_ne!(
        val.to_bits(),
        (-0.0_f64).to_bits(),
        "{label} must not be -0.0"
    );
}

fn cross2(u: Point2D, v: Point2D) -> f64 {
    u.x * v.y - u.y * v.x
}

fn dist2(a: Point2D, b: Point2D) -> f64 {
    (a.x - b.x).hypot(a.y - b.y)
}

fn make_bone(
    parent: Option<usize>,
    length: f64,
    bind: f64,
    min: f64,
    max: f64,
    origin: Point2D,
) -> BoneDef {
    BoneDef {
        parent,
        length,
        local_bind_angle: bind,
        min_local_angle: min,
        max_local_angle: max,
        root_origin: origin,
    }
}

fn build_arm_rgba8(
    width: u32,
    height: u32,
    bg_rgba: [u8; 4],
    include_semi_transparent: bool,
) -> Vec<u8> {
    let mut buf = vec![0_u8; (width * height * 4) as usize];
    for y in 0..height {
        for x in 0..width {
            let idx = ((y * width + x) * 4) as usize;
            let xf = f64::from(x);
            let yf = f64::from(y);
            // Horizontal arm capsule from (32, 80) to (132, 80) with radius 11 px.
            let cy = 80.0;
            let in_arm = (32.0..=132.0).contains(&xf) && (yf - cy).abs() <= 11.0;
            // Bright red hand marker disk centered at (132, 80), radius 8 px.
            let in_hand = (xf - 132.0).hypot(yf - cy) <= 8.0;
            // Soft outer rim for anti-aliased straight-alpha boundary testing.
            let in_rim =
                !in_arm && !in_hand && (29.0..=135.0).contains(&xf) && (yf - cy).abs() <= 13.0;

            if in_hand {
                buf[idx..idx + 4].copy_from_slice(&[240, 48, 48, 255]);
            } else if in_arm {
                if include_semi_transparent && (60.0..=92.0).contains(&xf) && (yf - cy).abs() <= 6.0
                {
                    buf[idx..idx + 4].copy_from_slice(&[80, 180, 220, 128]);
                } else {
                    buf[idx..idx + 4].copy_from_slice(&[56, 132, 232, 255]);
                }
            } else if in_rim {
                buf[idx..idx + 4].copy_from_slice(&[40, 110, 190, 96]);
            } else {
                buf[idx..idx + 4].copy_from_slice(&bg_rgba);
            }
        }
    }
    buf
}

fn hand_marker_centroid(rgba: &[u8], width: u32, height: u32) -> (Point2D, usize) {
    let mut sum_x = 0.0;
    let mut sum_y = 0.0;
    let mut count = 0_usize;
    for y in 0..height {
        for x in 0..width {
            let idx = ((y * width + x) * 4) as usize;
            let [r, g, b, a] = [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]];
            if a >= 180 && r >= 170 && g <= 110 && b <= 110 {
                sum_x += f64::from(x);
                sum_y += f64::from(y);
                count += 1;
            }
        }
    }
    assert!(count > 0, "hand marker pixels disappeared");
    (
        Point2D::new(sum_x / count as f64, sum_y / count as f64),
        count,
    )
}

fn alpha_sum(rgba: &[u8]) -> u64 {
    rgba.as_chunks::<4>()
        .0
        .iter()
        .map(|p| u64::from(p[3]))
        .sum()
}

fn count_interior_cracks(rgba: &[u8], width: u32, height: u32) -> usize {
    let w = width as usize;
    let h = height as usize;
    let mut cracks = 0_usize;
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let a = rgba[(y * w + x) * 4 + 3];
            if a == 0 {
                let up = rgba[((y - 1) * w + x) * 4 + 3];
                let dn = rgba[((y + 1) * w + x) * 4 + 3];
                let lf = rgba[(y * w + x - 1) * 4 + 3];
                let rt = rgba[(y * w + x + 1) * 4 + 3];
                if up >= 200 && dn >= 200 && lf >= 200 && rt >= 200 {
                    cracks += 1;
                }
            }
        }
    }
    cracks
}

fn mae_rgba(a: &[u8], b: &[u8]) -> f64 {
    let sum: f64 = a
        .iter()
        .zip(b.iter())
        .map(|(&x, &y)| (f64::from(x) - f64::from(y)).abs())
        .sum();
    sum / a.len() as f64
}

fn assert_all_transparent_normalized(rgba: &[u8]) {
    for (i, px) in rgba.as_chunks::<4>().0.iter().enumerate() {
        if px[3] == 0 {
            assert_eq!(
                px,
                &[0, 0, 0, 0],
                "pixel {i} alpha==0 has hidden RGB {px:?}"
            );
        }
    }
}

fn is_angle_in_range(angle: f64, min: f64, max: f64, eps: f64) -> bool {
    let span = max - min;
    if span >= 2.0 * PI {
        return true;
    }
    let mid = 0.5 * (min + max);
    let wrapped = mid + ((angle - mid + PI).rem_euclid(2.0 * PI) - PI);
    wrapped >= min - eps && wrapped <= max + eps
}

#[test]
fn s1_skeleton_hierarchy_validation_and_fk_rigor() {
    // 5-bone branched skeleton with 2 roots.
    let bones = [
        make_bone(None, 40.0, 0.0, -PI, PI, Point2D::new(10.0, 20.0)),
        make_bone(Some(0), 30.0, FRAC_PI_2, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(Some(1), 25.0, -FRAC_PI_4, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(Some(0), 20.0, -FRAC_PI_2, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(None, 15.0, FRAC_PI_4, -PI, PI, Point2D::new(100.0, 50.0)),
    ];
    let angles: Vec<f64> = bones.iter().map(|b| b.local_bind_angle).collect();
    let fk = evaluate_fk(&bones, &angles).expect("valid 5-bone branched FK");

    assert!((fk[0].tail.x - 50.0).abs() < 1e-12);
    assert!((fk[0].tail.y - 20.0).abs() < 1e-12);
    assert!((fk[1].tail.x - 50.0).abs() < 1e-12);
    assert!((fk[1].tail.y - 50.0).abs() < 1e-12);
    assert!((fk[3].tail.x - 50.0).abs() < 1e-12);
    assert!((fk[3].tail.y - 0.0).abs() < 1e-12);
    assert!((fk[4].head.x - 100.0).abs() < 1e-12);

    let mut max_len_err = 0.0_f64;
    for (i, (bone, xf)) in bones.iter().zip(fk.iter()).enumerate() {
        let len_err = (dist2(xf.head, xf.tail) - bone.length).abs();
        max_len_err = max_len_err.max(len_err);
        assert!(len_err < 1e-9, "bone {i} length error {len_err}");
        let mapped_tail = xf.transform.transform_point(Point2D::new(bone.length, 0.0));
        assert!(dist2(mapped_tail, xf.tail) < 1e-9);
        assert_no_neg_zero(xf.head.x, "head.x");
        assert_no_neg_zero(xf.head.y, "head.y");
        assert_no_neg_zero(xf.tail.x, "tail.x");
        assert_no_neg_zero(xf.tail.y, "tail.y");
        assert_no_neg_zero(xf.world_angle, "world_angle");
        assert_no_neg_zero(xf.transform.a, "a");
        assert_no_neg_zero(xf.transform.b, "b");
        assert_no_neg_zero(xf.transform.c, "c");
        assert_no_neg_zero(xf.transform.d, "d");
        assert_no_neg_zero(xf.transform.tx, "tx");
        assert_no_neg_zero(xf.transform.ty, "ty");
    }

    // Child-before-parent topological sort order check.
    let child_first = [
        make_bone(Some(1), 20.0, FRAC_PI_2, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(None, 30.0, 0.0, -PI, PI, Point2D::new(5.0, 10.0)),
    ];
    let cf_fk = evaluate_fk(&child_first, &[FRAC_PI_2, 0.0]).expect("child-first FK");
    assert!((cf_fk[1].tail.x - 35.0).abs() < 1e-12);
    assert!((cf_fk[1].tail.y - 10.0).abs() < 1e-12);
    assert!((cf_fk[0].tail.x - 35.0).abs() < 1e-12);
    assert!((cf_fk[0].tail.y - 30.0).abs() < 1e-12);

    // Exact upper bound: 32 bones accepted.
    let bones32: Vec<BoneDef> = (0..MAX_SKELETON_BONES)
        .map(|i| {
            make_bone(
                if i == 0 { None } else { Some(i - 1) },
                5.0,
                0.0,
                -PI,
                PI,
                Point2D::new(0.0, 0.0),
            )
        })
        .collect();
    assert!(validate_skeleton(&bones32).is_ok());

    // Invalid hierarchy cases.
    let mut bones33 = bones32.clone();
    bones33.push(make_bone(
        Some(31),
        5.0,
        0.0,
        -PI,
        PI,
        Point2D::new(0.0, 0.0),
    ));
    assert!(matches!(
        validate_skeleton(&[]),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        validate_skeleton(&bones33),
        Err(RenderError::InvalidRequest(_))
    ));

    // Out-of-bounds parent, self parent, 2-cycle, 3-cycle.
    let oob = [make_bone(
        Some(1),
        10.0,
        0.0,
        -PI,
        PI,
        Point2D::new(0.0, 0.0),
    )];
    let self_p = [make_bone(
        Some(0),
        10.0,
        0.0,
        -PI,
        PI,
        Point2D::new(0.0, 0.0),
    )];
    let cyc2 = [
        make_bone(Some(1), 10.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(Some(0), 10.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
    ];
    let cyc3 = [
        make_bone(Some(2), 10.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(Some(0), 10.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(Some(1), 10.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
    ];
    for bad in [&oob[..], &self_p[..], &cyc2[..], &cyc3[..]] {
        assert!(matches!(
            validate_skeleton(bad),
            Err(RenderError::InvalidRequest(_))
        ));
    }

    // Bad lengths, angle order, non-finite child root_origin, signed -NaN / ±Inf.
    let neg_nan = f64::from_bits(f64::NAN.to_bits() | (1_u64 << 63));
    let invalid_bones = [
        make_bone(None, 0.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(None, -5.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(None, f64::NAN, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(None, neg_nan, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(None, f64::INFINITY, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(None, 10.0, 0.0, 1.0, -1.0, Point2D::new(0.0, 0.0)),
        make_bone(None, 10.0, neg_nan, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(None, 10.0, 0.0, -PI, f64::INFINITY, Point2D::new(0.0, 0.0)),
        make_bone(
            None,
            10.0,
            0.0,
            f64::NEG_INFINITY,
            PI,
            Point2D::new(0.0, 0.0),
        ),
    ];
    for bad in invalid_bones {
        assert!(matches!(
            validate_skeleton(&[bad]),
            Err(RenderError::InvalidRequest(_))
        ));
    }
    let child_bad_origin = [
        make_bone(None, 10.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(Some(0), 10.0, 0.0, -PI, PI, Point2D::new(f64::NAN, 0.0)),
    ];
    assert!(matches!(
        validate_skeleton(&child_bad_origin),
        Err(RenderError::InvalidRequest(_))
    ));

    println!("[S1] OK: branched 5-bone FK max_len_err={max_len_err:.3e} px, 32-bone boundary accepted, all invalid hierarchies rejected");
}

#[test]
fn s2_two_bone_analytic_ik_bend_limits_unreachable_and_singularity() {
    let bones = [
        make_bone(None, 60.0, 0.0, -PI, PI, Point2D::new(40.0, 100.0)),
        make_bone(Some(0), 50.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
    ];
    let base = [0.0, 0.0];

    let targets = [
        Point2D::new(110.0, 100.0),
        Point2D::new(100.0, 60.0),
        Point2D::new(148.0, 100.0),
        Point2D::new(70.0, 150.0),
    ];
    let mut worst_tip_err = 0.0_f64;
    let mut worst_len_err = 0.0_f64;
    for target in targets {
        let cw = solve_two_bone_ik(&bones, &base, 0, 1, target, BendDirection::Clockwise)
            .expect("CW solvable");
        let ccw = solve_two_bone_ik(&bones, &base, 0, 1, target, BendDirection::CounterClockwise)
            .expect("CCW solvable");
        assert!(cw.reachable && ccw.reachable);
        assert_eq!(cw.clamped_count, 0);
        assert_eq!(ccw.clamped_count, 0);
        assert!(cw.end_effector_error < 1e-6);
        assert!(ccw.end_effector_error < 1e-6);
        assert!(cw.max_bone_length_error < 1e-9);
        assert!(ccw.max_bone_length_error < 1e-9);
        worst_tip_err = worst_tip_err
            .max(cw.end_effector_error)
            .max(ccw.end_effector_error);
        worst_len_err = worst_len_err
            .max(cw.max_bone_length_error)
            .max(ccw.max_bone_length_error);

        let fk_cw = evaluate_fk(&bones, &cw.local_angles).unwrap();
        let fk_ccw = evaluate_fk(&bones, &ccw.local_angles).unwrap();
        let prox = fk_cw[0].head;
        let to_t = Point2D::new(target.x - prox.x, target.y - prox.y);
        let cw_u = Point2D::new(fk_cw[0].tail.x - prox.x, fk_cw[0].tail.y - prox.y);
        let ccw_u = Point2D::new(fk_ccw[0].tail.x - prox.x, fk_ccw[0].tail.y - prox.y);
        assert!(cw.local_angles[1] >= 0.0);
        assert!(ccw.local_angles[1] <= 0.0);
        assert!(cross2(cw_u, to_t) > 0.0, "CW cross must be > 0");
        assert!(cross2(ccw_u, to_t) < 0.0, "CCW cross must be < 0");
        assert_no_neg_zero(cw.end_effector_error, "cw tip err");
        assert_no_neg_zero(cw.max_bone_length_error, "cw len err");
    }

    // Angle-limit clamping (including ±PI crossing interval [2.5, 4.0]).
    let limited_bones = [
        make_bone(None, 50.0, 0.0, -0.3, 0.3, Point2D::new(0.0, 0.0)),
        make_bone(Some(0), 50.0, 0.0, 0.0, 0.5, Point2D::new(0.0, 0.0)),
    ];
    let lim_res = solve_two_bone_ik(
        &limited_bones,
        &[0.0, 0.0],
        0,
        1,
        Point2D::new(20.0, -60.0),
        BendDirection::Clockwise,
    )
    .expect("clamped 2-bone IK");
    assert_eq!(lim_res.clamped_count, 2);
    assert!(!lim_res.reachable);
    assert!(is_angle_in_range(lim_res.local_angles[0], -0.3, 0.3, 1e-12));
    assert!(is_angle_in_range(lim_res.local_angles[1], 0.0, 0.5, 1e-12));
    assert!(lim_res.max_bone_length_error < 1e-9);

    let wrap_bones = [
        make_bone(None, 50.0, PI, 2.5, 4.0, Point2D::new(0.0, 0.0)),
        make_bone(Some(0), 50.0, 0.0, -0.8, 0.8, Point2D::new(0.0, 0.0)),
    ];
    let wrap_res = solve_two_bone_ik(
        &wrap_bones,
        &[PI, 0.0],
        0,
        1,
        Point2D::new(-80.0, -20.0),
        BendDirection::Clockwise,
    )
    .expect("wrap-around limit 2-bone IK");
    assert!(is_angle_in_range(wrap_res.local_angles[0], 2.5, 4.0, 1e-12));
    assert!(is_angle_in_range(
        wrap_res.local_angles[1],
        -0.8,
        0.8,
        1e-12
    ));
    assert_eq!(wrap_res.clamped_count, 1);

    // Unreachable far, unreachable inner (L1 > L2 and L1 < L2), and singularity d == 0.
    let far_t = Point2D::new(240.0, 100.0);
    let far_res = solve_two_bone_ik(&bones, &base, 0, 1, far_t, BendDirection::Clockwise).unwrap();
    let far_fk = evaluate_fk(&bones, &far_res.local_angles).unwrap();
    assert!(!far_res.reachable);
    assert!(dist2(far_fk[1].tail, Point2D::new(150.0, 100.0)) < 1e-6);
    assert!(far_res.max_bone_length_error < 1e-9);

    let near_t = Point2D::new(45.0, 100.0); // d = 5 < |60 - 50| = 10
    let near_res =
        solve_two_bone_ik(&bones, &base, 0, 1, near_t, BendDirection::Clockwise).unwrap();
    let near_fk = evaluate_fk(&bones, &near_res.local_angles).unwrap();
    assert!(!near_res.reachable);
    assert!(dist2(near_fk[1].tail, Point2D::new(50.0, 100.0)) < 1e-6);
    assert!(near_res.max_bone_length_error < 1e-9);

    let short_first = [
        make_bone(None, 30.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(Some(0), 50.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
    ];
    let sf_res = solve_two_bone_ik(
        &short_first,
        &[0.0, 0.0],
        0,
        1,
        Point2D::new(5.0, 0.0),
        BendDirection::Clockwise,
    )
    .unwrap();
    let sf_fk = evaluate_fk(&short_first, &sf_res.local_angles).unwrap();
    assert!(dist2(sf_fk[1].tail, Point2D::new(20.0, 0.0)) < 1e-6);
    assert!((sf_res.local_angles[1] - PI).abs() < 1e-12);
    assert!(sf_res.max_bone_length_error < 1e-9);

    let eq_bones = [
        make_bone(None, 50.0, 0.0, -PI, PI, Point2D::new(10.0, 20.0)),
        make_bone(Some(0), 50.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
    ];
    let sing_eq = solve_two_bone_ik(
        &eq_bones,
        &[0.5, 0.0],
        0,
        1,
        Point2D::new(10.0, 20.0),
        BendDirection::Clockwise,
    )
    .unwrap();
    let sing_eq_ccw = solve_two_bone_ik(
        &eq_bones,
        &[0.5, 0.0],
        0,
        1,
        Point2D::new(10.0, 20.0),
        BendDirection::CounterClockwise,
    )
    .unwrap();
    assert!(sing_eq.end_effector_error < 1e-6);
    assert!(sing_eq_ccw.end_effector_error < 1e-6);
    assert!((sing_eq.local_angles[1] - PI).abs() < 1e-12);
    assert!((sing_eq_ccw.local_angles[1] + PI).abs() < 1e-12);
    assert!(sing_eq.max_bone_length_error < 1e-9);

    let sing_ne = solve_two_bone_ik(
        &bones,
        &[0.5, 0.0],
        0,
        1,
        Point2D::new(40.0, 100.0),
        BendDirection::Clockwise,
    )
    .unwrap();
    let sing_ne_fk = evaluate_fk(&bones, &sing_ne.local_angles).unwrap();
    let expected_sing = Point2D::new(40.0 + 10.0 * 0.5_f64.cos(), 100.0 + 10.0 * 0.5_f64.sin());
    assert!(dist2(sing_ne_fk[1].tail, expected_sing) < 1e-6);
    assert!(sing_ne.local_angles[1] >= 0.0);
    assert!((sing_ne.local_angles[1] - PI).abs() < 1e-12);
    assert!(sing_ne.max_bone_length_error < 1e-9);

    // Singularity d == 0.0 with L1 < L2 (30 < 50): must project along theta_dir=0.5 to distance 20.
    let sing_sf_cw = solve_two_bone_ik(
        &short_first,
        &[0.5, 0.0],
        0,
        1,
        Point2D::new(0.0, 0.0),
        BendDirection::Clockwise,
    )
    .unwrap();
    let sing_sf_ccw = solve_two_bone_ik(
        &short_first,
        &[0.5, 0.0],
        0,
        1,
        Point2D::new(0.0, 0.0),
        BendDirection::CounterClockwise,
    )
    .unwrap();
    let expected_sf = Point2D::new(20.0 * 0.5_f64.cos(), 20.0 * 0.5_f64.sin());
    let sing_sf_cw_fk = evaluate_fk(&short_first, &sing_sf_cw.local_angles).unwrap();
    let sing_sf_ccw_fk = evaluate_fk(&short_first, &sing_sf_ccw.local_angles).unwrap();
    assert!(dist2(sing_sf_cw_fk[1].tail, expected_sf) < 1e-6);
    assert!(dist2(sing_sf_ccw_fk[1].tail, expected_sf) < 1e-6);
    assert!((sing_sf_cw.local_angles[1] - PI).abs() < 1e-12);
    assert!((sing_sf_ccw.local_angles[1] + PI).abs() < 1e-12);
    assert!(sing_sf_cw.max_bone_length_error < 1e-9);
    assert!(sing_sf_ccw.max_bone_length_error < 1e-9);

    // Rotated parent torso bone.
    let torso_arm = [
        make_bone(None, 40.0, 0.7, -PI, PI, Point2D::new(10.0, 10.0)),
        make_bone(Some(0), 55.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(Some(1), 45.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
    ];
    let parent_res = solve_two_bone_ik(
        &torso_arm,
        &[0.7, 0.0, 0.0],
        1,
        2,
        Point2D::new(90.0, 95.0),
        BendDirection::CounterClockwise,
    )
    .unwrap();
    assert!(parent_res.end_effector_error < 1e-6);
    assert!((parent_res.local_angles[0] - 0.7).abs() < 1e-12);

    // Specific invalid inputs.
    assert!(matches!(
        solve_two_bone_ik(&bones, &base, 0, 2, targets[0], BendDirection::Clockwise),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        solve_two_bone_ik(&bones, &base, 0, 0, targets[0], BendDirection::Clockwise),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        solve_two_bone_ik(
            &torso_arm,
            &[0.0, 0.0, 0.0],
            0,
            2,
            targets[0],
            BendDirection::Clockwise
        ),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        solve_two_bone_ik(&bones, &[0.0], 0, 1, targets[0], BendDirection::Clockwise),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        solve_two_bone_ik(
            &bones,
            &base,
            0,
            1,
            Point2D::new(f64::NAN, 0.0),
            BendDirection::Clockwise
        ),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        solve_two_bone_ik(
            &bones,
            &[f64::INFINITY, 0.0],
            0,
            1,
            targets[0],
            BendDirection::Clockwise
        ),
        Err(RenderError::InvalidRequest(_))
    ));

    println!("[S2] OK: worst_tip_err={worst_tip_err:.3e} px, worst_len_err={worst_len_err:.3e} px, CW/CCW/limits/unreachable/singularity/parent verified");
}

#[test]
fn s3_fabrik_multi_joint_angle_limits_and_fk_recheck() {
    fn verify_fabrik_case(
        label: &str,
        bones: &[BoneDef],
        base: &[f64],
        chain: &[usize],
        target: Point2D,
        max_iters: u32,
        tol: f64,
    ) -> (f64, f64, f64) {
        let base_fk = evaluate_fk(bones, base).unwrap();
        let root_before = base_fk[chain[0]].head;
        let res = solve_fabrik_ik(bones, base, chain, target, max_iters, tol).expect(label);
        let fk = evaluate_fk(bones, &res.local_angles).unwrap();
        let root_err = dist2(fk[chain[0]].head, root_before);
        let tip_err = dist2(fk[*chain.last().unwrap()].tail, target);

        assert!(root_err < 1e-9, "{label}: root_err={root_err}");
        assert!(
            (res.end_effector_error - tip_err).abs() < 1e-12,
            "{label}: reported tip_err disagrees with FK"
        );
        assert_eq!(res.reached, tip_err <= tol, "{label}: reached mismatch");
        assert!(
            res.reached,
            "{label}: expected reached (tip_err={tip_err:.3e}, tol={tol:.3e}, iters={}, angles={:?})",
            res.iterations_used, res.local_angles
        );
        assert_eq!(res.angle_limit_violations, 0, "{label}: angle violations");

        let mut max_len_err = 0.0_f64;
        for &idx in chain {
            let le = (dist2(fk[idx].head, fk[idx].tail) - bones[idx].length).abs();
            max_len_err = max_len_err.max(le);
            assert!(
                is_angle_in_range(
                    res.local_angles[idx],
                    bones[idx].min_local_angle,
                    bones[idx].max_local_angle,
                    1e-9
                ),
                "{label}: bone {idx} angle {} outside [{}, {}]",
                res.local_angles[idx],
                bones[idx].min_local_angle,
                bones[idx].max_local_angle
            );
        }
        assert!(max_len_err < 1e-5, "{label}: max_len_err={max_len_err}");
        assert_no_neg_zero(res.end_effector_error, "fabrik tip_err");
        assert_no_neg_zero(res.max_bone_length_error, "fabrik len_err");
        (tip_err, max_len_err, root_err)
    }

    // 4-bone arm, 8-bone tail, 16-bone max chain.
    let make_chain = |count: usize, len: f64, min_a: f64, max_a: f64| -> Vec<BoneDef> {
        (0..count)
            .map(|i| {
                make_bone(
                    if i == 0 { None } else { Some(i - 1) },
                    len,
                    0.0,
                    min_a,
                    max_a,
                    Point2D::new(20.0, 100.0),
                )
            })
            .collect()
    };

    let arm4 = make_chain(4, 30.0, -1.2, 1.2);
    let (e4, l4, _) = verify_fabrik_case(
        "4-bone arm",
        &arm4,
        &[0.0; 4],
        &[0, 1, 2, 3],
        Point2D::new(95.0, 155.0),
        120,
        1e-4,
    );

    let tail8 = make_chain(8, 20.0, -0.9, 0.9);
    let chain8: Vec<usize> = (0..8).collect();
    let (e8, l8, _) = verify_fabrik_case(
        "8-bone tail",
        &tail8,
        &[0.0; 8],
        &chain8,
        Point2D::new(120.0, 45.0),
        180,
        1e-4,
    );

    let chain16_bones = make_chain(MAX_FABRIK_CHAIN_BONES, 12.0, -0.8, 0.8);
    let chain16: Vec<usize> = (0..MAX_FABRIK_CHAIN_BONES).collect();
    let (e16, l16, _) = verify_fabrik_case(
        "16-bone max",
        &chain16_bones,
        &[0.0; MAX_FABRIK_CHAIN_BONES],
        &chain16,
        Point2D::new(135.0, 170.0),
        240,
        1e-4,
    );

    // (a) Reachable target where joints hit limits.
    let tight_reach = [
        make_bone(None, 40.0, 0.0, -0.2, 0.2, Point2D::new(0.0, 0.0)),
        make_bone(Some(0), 40.0, 0.0, 0.0, 1.2, Point2D::new(0.0, 0.0)),
        make_bone(Some(1), 40.0, 0.0, 0.0, 1.2, Point2D::new(0.0, 0.0)),
    ];
    let target_a = Point2D::new(65.0, 75.0);
    verify_fabrik_case(
        "clamped-reachable",
        &tight_reach,
        &[0.0, 0.2, 0.2],
        &[0, 1, 2],
        target_a,
        240,
        1e-3,
    );

    // (b) Unreachable far target with wide limits -> converges onto exact max reach point.
    let wide4 = make_chain(4, 25.0, -PI, PI);
    let far_target = Point2D::new(220.0, 200.0);
    let far_res = solve_fabrik_ik(&wide4, &[0.0; 4], &[0, 1, 2, 3], far_target, 120, 1e-4).unwrap();
    assert!(!far_res.reached);
    assert_eq!(far_res.angle_limit_violations, 0);
    assert!(far_res.max_bone_length_error < 1e-5);
    let far_fk = evaluate_fk(&wide4, &far_res.local_angles).unwrap();
    let dir_x = far_target.x - 20.0;
    let dir_y = far_target.y - 100.0;
    let dir_l = dir_x.hypot(dir_y);
    let expected_far_tip =
        Point2D::new(20.0 + dir_x / dir_l * 100.0, 100.0 + dir_y / dir_l * 100.0);
    assert!(dist2(far_fk[3].tail, expected_far_tip) < 1e-3);

    // (c) Target unreachable strictly due to tight joint angle limits -> closer than base pose.
    let very_tight = make_chain(3, 30.0, -0.2, 0.2);
    let init_fk = evaluate_fk(&very_tight, &[0.0, 0.0, 0.0]).unwrap();
    let tight_target = Point2D::new(60.0, 180.0);
    let init_dist = dist2(init_fk[2].tail, tight_target);
    let tight_res = solve_fabrik_ik(
        &very_tight,
        &[0.0, 0.0, 0.0],
        &[0, 1, 2],
        tight_target,
        120,
        1e-3,
    )
    .unwrap();
    assert!(!tight_res.reached);
    assert_eq!(tight_res.angle_limit_violations, 0);
    assert!(tight_res.max_bone_length_error < 1e-5);
    assert!(tight_res.end_effector_error + 10.0 < init_dist);

    // Rotated parent + ±PI crossing limits.
    let parent_wrap = [
        make_bone(None, 25.0, 0.6, -PI, PI, Point2D::new(10.0, 10.0)),
        make_bone(Some(0), 30.0, PI, 2.3, 4.0, Point2D::new(0.0, 0.0)),
        make_bone(Some(1), 30.0, 0.0, -0.9, 0.9, Point2D::new(0.0, 0.0)),
        make_bone(Some(2), 30.0, 0.0, -0.9, 0.9, Point2D::new(0.0, 0.0)),
    ];
    verify_fabrik_case(
        "parent-rotated-wrap",
        &parent_wrap,
        &[0.6, PI, 0.0, 0.0],
        &[1, 2, 3],
        Point2D::new(-30.0, -22.0),
        200,
        1e-3,
    );

    // Invalid chain inputs.
    assert!(matches!(
        solve_fabrik_ik(&arm4, &[0.0; 4], &[0], Point2D::new(50.0, 100.0), 50, 1e-3),
        Err(RenderError::InvalidRequest(_))
    ));
    let b17 = make_chain(17, 10.0, -PI, PI);
    let c17: Vec<usize> = (0..17).collect();
    assert!(matches!(
        solve_fabrik_ik(&b17, &[0.0; 17], &c17, Point2D::new(50.0, 100.0), 50, 1e-3),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        solve_fabrik_ik(
            &arm4,
            &[0.0; 4],
            &[0, 9],
            Point2D::new(50.0, 100.0),
            50,
            1e-3
        ),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        solve_fabrik_ik(
            &arm4,
            &[0.0; 4],
            &[0, 0],
            Point2D::new(50.0, 100.0),
            50,
            1e-3
        ),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        solve_fabrik_ik(
            &arm4,
            &[0.0; 4],
            &[0, 2],
            Point2D::new(50.0, 100.0),
            50,
            1e-3
        ),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        solve_fabrik_ik(
            &arm4,
            &[0.0; 3],
            &[0, 1],
            Point2D::new(50.0, 100.0),
            50,
            1e-3
        ),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        solve_fabrik_ik(
            &arm4,
            &[0.0; 4],
            &[0, 1],
            Point2D::new(50.0, 100.0),
            0,
            1e-3
        ),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        solve_fabrik_ik(
            &arm4,
            &[0.0; 4],
            &[0, 1],
            Point2D::new(50.0, 100.0),
            MAX_FABRIK_ITERATIONS + 1,
            1e-3
        ),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        solve_fabrik_ik(
            &arm4,
            &[0.0; 4],
            &[0, 1],
            Point2D::new(50.0, 100.0),
            50,
            0.0
        ),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        solve_fabrik_ik(
            &arm4,
            &[0.0; 4],
            &[0, 1],
            Point2D::new(50.0, 100.0),
            50,
            f64::NAN
        ),
        Err(RenderError::InvalidRequest(_))
    ));

    println!("[S3] OK: 4b err={e4:.3e}(len={l4:.3e}), 8b err={e8:.3e}(len={l8:.3e}), 16b err={e16:.3e}(len={l16:.3e}), violations=0");
}

#[test]
fn s4_lbs_skinning_identity_bend_weights_fold_priority_and_straight_alpha() {
    let w = 192_u32;
    let h = 192_u32;
    let clean_src = build_arm_rgba8(w, h, [0, 0, 0, 0], true);
    let dirty_src = build_arm_rgba8(w, h, [255, 0, 255, 0], true);

    let bones = [
        make_bone(None, 50.0, 0.0, -PI, PI, Point2D::new(32.0, 80.0)),
        make_bone(Some(0), 50.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
    ];
    let base_cfg = |filter: SkinningFilter| SkinningConfig {
        mesh_cols: 32,
        mesh_rows: 32,
        filter,
        weights: SkinningWeightSource::AutoDistance {
            falloff_power: 2.0,
            influence_radius: Some(72.0),
        },
    };

    // 1. Identity pose (+0.0 and -0.0) byte-exact equality & zero hidden RGB leak.
    let id_clean = deform_rgba8_with_skeleton(
        &clean_src,
        w,
        h,
        &bones,
        &[0.0, 0.0],
        &base_cfg(SkinningFilter::Bilinear),
    )
    .unwrap();
    let id_neg0 = deform_rgba8_with_skeleton(
        &dirty_src,
        w,
        h,
        &bones,
        &[-0.0, -0.0],
        &base_cfg(SkinningFilter::Bilinear),
    )
    .unwrap();
    assert!(id_clean.report.identity_short_circuit);
    assert_eq!(mae_rgba(&clean_src, &id_clean.rgba8), 0.0);
    assert_eq!(id_clean.rgba8, clean_src);
    assert_eq!(id_clean.report, id_neg0.report);
    assert_eq!(id_clean.rgba8, id_neg0.rgba8);
    assert_all_transparent_normalized(&id_neg0.rgba8);

    // Non-short-circuit tiny rotation (0.1 deg) verifies real rasterizer has no 0.5px shift or flip.
    let tiny_pose = [0.1_f64.to_radians(), 0.0];
    let tiny_res = deform_rgba8_with_skeleton(
        &clean_src,
        w,
        h,
        &bones,
        &tiny_pose,
        &base_cfg(SkinningFilter::Bilinear),
    )
    .unwrap();
    assert!(!tiny_res.report.identity_short_circuit);
    let tiny_mae = mae_rgba(&clean_src, &tiny_res.rgba8);
    let (tiny_c, _) = hand_marker_centroid(&tiny_res.rgba8, w, h);
    let tiny_fk = evaluate_fk(&bones, &tiny_pose).unwrap();
    assert!(tiny_mae < 2.0, "0.1 deg tiny_mae too high: {tiny_mae}");
    assert!(
        dist2(tiny_c, tiny_fk[1].tail) < 0.5,
        "0.1 deg centroid drift: {} vs 0.5",
        dist2(tiny_c, tiny_fk[1].tail)
    );

    // 2. 45 deg and 90 deg bends under both Bilinear & BicubicCatmullRom + dirty vs clean byte-exact.
    let src_alpha = alpha_sum(&clean_src) as f64;
    for (label, pose) in [("45deg", [0.0, FRAC_PI_4]), ("90deg", [0.0, FRAC_PI_2])] {
        let fk_pose = evaluate_fk(&bones, &pose).unwrap();
        let expected_tip = fk_pose[1].tail;
        for filter in [SkinningFilter::Bilinear, SkinningFilter::BicubicCatmullRom] {
            let cfg = base_cfg(filter);
            let out_clean =
                deform_rgba8_with_skeleton(&clean_src, w, h, &bones, &pose, &cfg).unwrap();
            let out_dirty =
                deform_rgba8_with_skeleton(&dirty_src, w, h, &bones, &pose, &cfg).unwrap();
            assert!(!out_clean.report.identity_short_circuit);

            // Straight Alpha strict byte-exact match between clean [0,0,0,0] and dirty [255,0,255,0].
            assert_eq!(
                out_clean.rgba8, out_dirty.rgba8,
                "{label}/{filter:?}: hidden RGB leaked!"
            );
            assert_all_transparent_normalized(&out_dirty.rgba8);

            let (centroid, _) = hand_marker_centroid(&out_clean.rgba8, w, h);
            let c_err = dist2(centroid, expected_tip);
            assert!(c_err < 2.5, "{label}/{filter:?}: hand centroid err={c_err}");

            let ratio = alpha_sum(&out_clean.rgba8) as f64 / src_alpha;
            assert!(
                (0.85..=1.15).contains(&ratio),
                "{label}/{filter:?}: alpha ratio={ratio}"
            );

            let cracks = count_interior_cracks(&out_clean.rgba8, w, h);
            assert_eq!(cracks, 0, "{label}/{filter:?}: interior cracks={cracks}");

            // Check semi-transparent interior color is not double-premultiplied (G should stay near 180).
            let semi_px = Affine2D::from_rigid(Point2D::new(32.0, 80.0), 0.0)
                .transform_point(Point2D::new(42.0, 0.0)); // (74, 80) in bone 0 region
            let si = (semi_px.y.round() as usize * w as usize + semi_px.x.round() as usize) * 4;
            let [sr, sg, sb, sa] = [
                out_clean.rgba8[si],
                out_clean.rgba8[si + 1],
                out_clean.rgba8[si + 2],
                out_clean.rgba8[si + 3],
            ];
            assert!(
                sa >= 110 && sg >= 155 && sr <= 105 && sb >= 195,
                "{label}/{filter:?}: semi-transparent color darkened/shifted: [{sr},{sg},{sb},{sa}]"
            );
            println!(
                "[S4] {label}/{filter:?}: hand_err={c_err:.3} px, alpha_ratio={ratio:.4}, cracks={cracks}, hidden_leak=0"
            );
        }
    }

    // 3. AutoDistance edge cases (vertex on bone d==0.0, all outside radius -> nearest 1.0) & Explicit normalization.
    let eq_src = vec![255_u8; 4 * 4 * 4]; // 4x4 opaque white
    let on_seg_bones = [
        make_bone(None, 3.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(Some(0), 2.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
    ];
    let on_seg_res = deform_rgba8_with_skeleton(
        &eq_src,
        4,
        4,
        &on_seg_bones,
        &[0.1, -0.1],
        &SkinningConfig {
            mesh_cols: 3,
            mesh_rows: 3,
            filter: SkinningFilter::Bilinear,
            weights: SkinningWeightSource::AutoDistance {
                falloff_power: 2.0,
                influence_radius: Some(0.1), // distant vertices fall outside radius -> nearest bone
            },
        },
    )
    .unwrap();
    assert!(on_seg_res.report.covered_pixels > 0);

    // Explicit unnormalized [2.0, 6.0] must match normalized [0.25, 0.75] byte-for-byte.
    let verts = (4 + 1) * (4 + 1);
    let unnorm = SkinningWeightSource::Explicit(vec![vec![2.0, 6.0]; verts]);
    let norm = SkinningWeightSource::Explicit(vec![vec![0.25, 0.75]; verts]);
    let exp_a = deform_rgba8_with_skeleton(
        &clean_src,
        w,
        h,
        &bones,
        &[0.2, 0.4],
        &SkinningConfig {
            mesh_cols: 4,
            mesh_rows: 4,
            filter: SkinningFilter::Bilinear,
            weights: unnorm,
        },
    )
    .unwrap();
    let exp_b = deform_rgba8_with_skeleton(
        &clean_src,
        w,
        h,
        &bones,
        &[0.2, 0.4],
        &SkinningConfig {
            mesh_cols: 4,
            mesh_rows: 4,
            filter: SkinningFilter::Bilinear,
            weights: norm,
        },
    )
    .unwrap();
    assert_eq!(exp_a.rgba8, exp_b.rgba8);

    // Invalid AutoDistance & Explicit weights rejected.
    for bad_w in [
        SkinningWeightSource::AutoDistance {
            falloff_power: 0.0,
            influence_radius: None,
        },
        SkinningWeightSource::AutoDistance {
            falloff_power: 17.0,
            influence_radius: None,
        },
        SkinningWeightSource::AutoDistance {
            falloff_power: f64::NAN,
            influence_radius: None,
        },
        SkinningWeightSource::AutoDistance {
            falloff_power: 2.0,
            influence_radius: Some(0.0),
        },
        SkinningWeightSource::AutoDistance {
            falloff_power: 2.0,
            influence_radius: Some(f64::INFINITY),
        },
        SkinningWeightSource::Explicit(vec![vec![1.0, 0.0]; verts - 1]),
        SkinningWeightSource::Explicit(vec![vec![1.0]; verts]),
        SkinningWeightSource::Explicit(vec![vec![-0.1, 1.0]; verts]),
        SkinningWeightSource::Explicit(vec![vec![f64::NAN, 1.0]; verts]),
        SkinningWeightSource::Explicit(vec![vec![0.0, 0.0]; verts]),
    ] {
        assert!(matches!(
            deform_rgba8_with_skeleton(
                &clean_src,
                w,
                h,
                &bones,
                &[0.2, 0.0],
                &SkinningConfig {
                    mesh_cols: 4,
                    mesh_rows: 4,
                    filter: SkinningFilter::Bilinear,
                    weights: bad_w,
                },
            ),
            Err(RenderError::InvalidRequest(_))
        ));
    }

    // 4. Triangle fold-over priority: (1) non-inverted > inverted (even higher alpha),
    //    (2) higher alpha > lower alpha among non-inverted, (3) lower tri_idx on exact tie.
    // 3x1 grid (cols=3, rows=1 -> 8 vertices: top 0,1,2,3; bot 4,5,6,7).
    // Cell 0 (left, bone 0): v0,v1,v4,v5 (x in 0..10).
    // Cell 2 (right): v2,v3,v6,v7 (x in 20..30).
    let pw3 = 31_u32;
    let ph3 = 11_u32;
    let build_3cell = |left: [u8; 4], right: [u8; 4]| -> Vec<u8> {
        let mut buf = vec![0_u8; (pw3 * ph3 * 4) as usize];
        for y in 0..ph3 {
            for x in 0..pw3 {
                let idx = ((y * pw3 + x) * 4) as usize;
                if x <= 10 {
                    buf[idx..idx + 4].copy_from_slice(&left);
                } else if x >= 20 {
                    buf[idx..idx + 4].copy_from_slice(&right);
                }
            }
        }
        buf
    };
    let make_translator_chain = |idx_offset: usize, dx: f64, dy: f64| -> (Vec<BoneDef>, Vec<f64>) {
        // 3 bones: (0) len 40, (1) len 40, (2) len 10 (skin bone, world_angle == 0 in bind & pose).
        let root = Point2D::new(0.0, 0.0);
        let tmp = [
            make_bone(None, 40.0, 0.0, -PI, PI, root),
            make_bone(Some(0), 40.0, PI, -PI, PI, root),
            make_bone(Some(1), 10.0, -PI, -PI, PI, root),
        ];
        let ik = solve_two_bone_ik(
            &tmp,
            &[0.0, PI, -PI],
            0,
            1,
            Point2D::new(dx, dy),
            BendDirection::Clockwise,
        )
        .unwrap();
        let a0 = ik.local_angles[0];
        let a1 = ik.local_angles[1];
        let a2 = -(a0 + a1);
        let b0 = make_bone(None, 40.0, 0.0, -PI, PI, root);
        let b1 = make_bone(Some(idx_offset), 40.0, PI, -PI, PI, root);
        let b2 = make_bone(Some(idx_offset + 1), 10.0, -PI, -PI, PI, root);
        (vec![b0, b1, b2], vec![a0, a1, a2])
    };
    let (mut fold_bones, mut fold_pose) = (
        vec![make_bone(None, 10.0, 0.0, -PI, PI, Point2D::new(5.0, 5.0))],
        vec![0.0001],
    );
    let (top_b, top_p) = make_translator_chain(1, -20.0, 10.0);
    let (bot_b, bot_p) = make_translator_chain(4, -20.0, -10.0);
    fold_bones.extend(top_b);
    fold_pose.extend(top_p);
    fold_bones.extend(bot_b);
    fold_pose.extend(bot_p);
    // Assign weights: cell 0 -> bone 0; cell 2 top (v2,v3) -> bone 3 (top_tip); cell 2 bot (v6,v7) -> bone 6 (bot_tip).
    let fold_weights = SkinningWeightSource::Explicit(vec![
        vec![1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], // v0
        vec![1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], // v1
        vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0], // v2
        vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0], // v3
        vec![1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], // v4
        vec![1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], // v5
        vec![0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0], // v6
        vec![0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0], // v7
    ]);
    let fold_src = build_3cell([20, 220, 20, 120], [240, 20, 20, 255]); // left=green(a=120), right=red(a=255)
    let fold_res = deform_rgba8_with_skeleton(
        &fold_src,
        pw3,
        ph3,
        &fold_bones,
        &fold_pose,
        &SkinningConfig {
            mesh_cols: 3,
            mesh_rows: 1,
            filter: SkinningFilter::Bilinear,
            weights: fold_weights.clone(),
        },
    )
    .unwrap();
    assert!(fold_res.report.folded_triangle_count >= 2);
    let p55 = (5 * pw3 as usize + 5) * 4;
    let fold_res_2 = deform_rgba8_with_skeleton(
        &fold_src,
        pw3,
        ph3,
        &fold_bones,
        &fold_pose,
        &SkinningConfig {
            mesh_cols: 3,
            mesh_rows: 1,
            filter: SkinningFilter::Bilinear,
            weights: fold_weights,
        },
    )
    .unwrap();
    assert_eq!(fold_res.report, fold_res_2.report);
    assert_eq!(fold_res.rgba8, fold_res_2.rgba8);
    assert_eq!(
        &fold_res.rgba8[p55..p55 + 4],
        &[20, 220, 20, 120],
        "Rule (1): non-inverted low-alpha green must beat inverted high-alpha red"
    );

    // Rules (2) & (3): translate cell 2 rigidly by (-20, 0) so BOTH cell 0 and cell 2 are non-inverted!
    let (mut ov_bones, mut ov_pose) = (
        vec![make_bone(None, 10.0, 0.0, -PI, PI, Point2D::new(5.0, 5.0))],
        vec![0.0001],
    );
    let (mid_b, mid_p) = make_translator_chain(1, -20.0, 0.0);
    ov_bones.extend(mid_b);
    ov_pose.extend(mid_p);
    let ov_weights = SkinningWeightSource::Explicit(vec![
        vec![1.0, 0.0, 0.0, 0.0], // v0
        vec![1.0, 0.0, 0.0, 0.0], // v1
        vec![0.0, 0.0, 0.0, 1.0], // v2
        vec![0.0, 0.0, 0.0, 1.0], // v3
        vec![1.0, 0.0, 0.0, 0.0], // v4
        vec![1.0, 0.0, 0.0, 0.0], // v5
        vec![0.0, 0.0, 0.0, 1.0], // v6
        vec![0.0, 0.0, 0.0, 1.0], // v7
    ]);
    // Rule (2): non-inverted high-alpha red (cell 2) beats non-inverted low-alpha green (cell 0).
    let ov_alpha_res = deform_rgba8_with_skeleton(
        &fold_src,
        pw3,
        ph3,
        &ov_bones,
        &ov_pose,
        &SkinningConfig {
            mesh_cols: 3,
            mesh_rows: 1,
            filter: SkinningFilter::Bilinear,
            weights: ov_weights.clone(),
        },
    )
    .unwrap();
    assert_eq!(
        &ov_alpha_res.rgba8[p55..p55 + 4],
        &[240, 20, 20, 255],
        "Rule (2): non-inverted higher-alpha red must beat lower-alpha green"
    );

    // Rule (3): non-inverted equal-alpha -> smaller triangle index (cell 0, green) beats cell 2 (red).
    let tie_src = build_3cell([20, 220, 20, 200], [240, 20, 20, 200]);
    let ov_tie_res = deform_rgba8_with_skeleton(
        &tie_src,
        pw3,
        ph3,
        &ov_bones,
        &ov_pose,
        &SkinningConfig {
            mesh_cols: 3,
            mesh_rows: 1,
            filter: SkinningFilter::Bilinear,
            weights: ov_weights,
        },
    )
    .unwrap();
    assert_eq!(
        &ov_tie_res.rgba8[p55..p55 + 4],
        &[20, 220, 20, 200],
        "Rule (3): equal orient & equal alpha must pick smaller triangle index (green)"
    );

    println!("[S4] OK: identity mae=0.0, 0.1deg mae={tiny_mae:.3}, 45/90deg verified, fold-over 3 rules verified, hidden RGB leak=0");
}

#[test]
fn s5_oom_precheck_order_boundaries_neg_zero_nan_and_determinism() {
    let tiny = [0_u8; 4]; // intentionally tiny dummy buffer
    let bones = [
        make_bone(None, 20.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
        make_bone(Some(0), 20.0, 0.0, -PI, PI, Point2D::new(0.0, 0.0)),
    ];
    let mk_cfg = |c: u32, r: u32| SkinningConfig {
        mesh_cols: c,
        mesh_rows: r,
        filter: SkinningFilter::Bilinear,
        weights: SkinningWeightSource::AutoDistance {
            falloff_power: 2.0,
            influence_radius: None,
        },
    };
    let expect_err_contains = |res: Result<_, RenderError>, needle: &str| match res {
        Err(RenderError::InvalidRequest(msg)) => {
            assert!(
                msg.to_lowercase().contains(needle),
                "expected error containing '{needle}', got '{msg}'"
            );
        }
        other => panic!("expected InvalidRequest containing '{needle}', got {other:?}"),
    };

    // 1. Strict pre-check ordering BEFORE buffer length mismatch.
    expect_err_contains(
        deform_rgba8_with_skeleton(&tiny, 0, 16, &bones, &[0.0, 0.0], &mk_cfg(4, 4)),
        "dimensions",
    );
    expect_err_contains(
        deform_rgba8_with_skeleton(&tiny, 16, 0, &bones, &[0.0, 0.0], &mk_cfg(4, 4)),
        "dimensions",
    );
    expect_err_contains(
        deform_rgba8_with_skeleton(&tiny, u32::MAX, 2, &bones, &[0.0, 0.0], &mk_cfg(4, 4)),
        "pixel budget",
    );
    expect_err_contains(
        deform_rgba8_with_skeleton(&tiny, 4096, 4097, &bones, &[0.0, 0.0], &mk_cfg(4, 4)),
        "pixel budget",
    );
    const { assert!(MAX_SKINNING_PIXELS == 4096 * 4096) };
    expect_err_contains(
        deform_rgba8_with_skeleton(&tiny, 4, 4, &bones, &[0.0, 0.0], &mk_cfg(0, 4)),
        "mesh divisions",
    );
    expect_err_contains(
        deform_rgba8_with_skeleton(
            &tiny,
            4,
            4,
            &bones,
            &[0.0, 0.0],
            &mk_cfg(MAX_MESH_DIVISIONS + 1, 4),
        ),
        "mesh divisions",
    );
    expect_err_contains(
        deform_rgba8_with_skeleton(
            &tiny,
            4,
            4,
            &bones,
            &[0.0, 0.0],
            &mk_cfg(MAX_MESH_DIVISIONS, MAX_MESH_DIVISIONS),
        ),
        "vertex budget",
    );
    expect_err_contains(
        deform_rgba8_with_skeleton(&tiny, 4, 4, &bones, &[0.0, 0.0], &mk_cfg(4, 4)),
        "buffer length",
    );

    // Exact boundary: 255x255 divisions => 256x256 = 65,536 vertices accepted (on 2x2 image for speed).
    let img2x2 = vec![255_u8; 2 * 2 * 4];
    let boundary_res =
        deform_rgba8_with_skeleton(&img2x2, 2, 2, &bones, &[0.0, 0.0], &mk_cfg(255, 255))
            .expect("255x255 exact vertex boundary accepted");
    assert_eq!(boundary_res.report.vertex_count, MAX_SKINNING_VERTICES);

    // 2. -0.0 vs +0.0 bit-exact equality & signed -NaN / ±Inf rejection.
    let neg_bones = [
        make_bone(None, 20.0, -0.0, -PI, PI, Point2D::new(-0.0, -0.0)),
        make_bone(Some(0), 20.0, -0.0, -PI, PI, Point2D::new(-0.0, -0.0)),
    ];
    let pos_ik = solve_two_bone_ik(
        &bones,
        &[0.0, 0.0],
        0,
        1,
        Point2D::new(30.0, 10.0),
        BendDirection::Clockwise,
    )
    .unwrap();
    let neg_ik = solve_two_bone_ik(
        &neg_bones,
        &[-0.0, -0.0],
        0,
        1,
        Point2D::new(30.0, 10.0),
        BendDirection::Clockwise,
    )
    .unwrap();
    assert_eq!(
        pos_ik.end_effector_error.to_bits(),
        neg_ik.end_effector_error.to_bits()
    );
    assert_eq!(
        pos_ik.max_bone_length_error.to_bits(),
        neg_ik.max_bone_length_error.to_bits()
    );
    for (&pa, &na) in pos_ik.local_angles.iter().zip(neg_ik.local_angles.iter()) {
        assert_eq!(pa.to_bits(), na.to_bits());
        assert_no_neg_zero(na, "ik angle");
    }

    let neg_nan = f64::from_bits(f64::NAN.to_bits() | (1_u64 << 63));
    let fab_pos = solve_fabrik_ik(
        &bones,
        &[0.0, 0.0],
        &[0, 1],
        Point2D::new(25.0, 18.0),
        60,
        1e-4,
    )
    .unwrap();
    let fab_neg0 = solve_fabrik_ik(
        &neg_bones,
        &[-0.0, -0.0],
        &[0, 1],
        Point2D::new(25.0, 18.0),
        60,
        1e-4,
    )
    .unwrap();
    assert_eq!(fab_pos.iterations_used, fab_neg0.iterations_used);
    assert_eq!(
        fab_pos.end_effector_error.to_bits(),
        fab_neg0.end_effector_error.to_bits()
    );
    assert_eq!(
        fab_pos.max_bone_length_error.to_bits(),
        fab_neg0.max_bone_length_error.to_bits()
    );
    for (&pa, &na) in fab_pos
        .local_angles
        .iter()
        .zip(fab_neg0.local_angles.iter())
    {
        assert_eq!(pa.to_bits(), na.to_bits());
        assert_no_neg_zero(na, "fabrik angle");
    }

    assert!(matches!(
        solve_fabrik_ik(
            &bones,
            &[-0.0, 0.0],
            &[0, 1],
            Point2D::new(neg_nan, 0.0),
            10,
            1e-3
        ),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        solve_fabrik_ik(
            &bones,
            &[0.0, f64::NEG_INFINITY],
            &[0, 1],
            Point2D::new(20.0, 0.0),
            10,
            1e-3
        ),
        Err(RenderError::InvalidRequest(_))
    ));
    let verts2 = (2 + 1) * (2 + 1);
    for bad_w in [
        SkinningWeightSource::AutoDistance {
            falloff_power: neg_nan,
            influence_radius: None,
        },
        SkinningWeightSource::AutoDistance {
            falloff_power: 2.0,
            influence_radius: Some(neg_nan),
        },
        SkinningWeightSource::AutoDistance {
            falloff_power: f64::NEG_INFINITY,
            influence_radius: None,
        },
        SkinningWeightSource::Explicit(vec![vec![neg_nan, 1.0]; verts2]),
        SkinningWeightSource::Explicit(vec![vec![f64::INFINITY, 1.0]; verts2]),
    ] {
        assert!(matches!(
            deform_rgba8_with_skeleton(
                &img2x2,
                2,
                2,
                &bones,
                &[0.2, 0.0],
                &SkinningConfig {
                    mesh_cols: 2,
                    mesh_rows: 2,
                    filter: SkinningFilter::Bilinear,
                    weights: bad_w,
                },
            ),
            Err(RenderError::InvalidRequest(_))
        ));
    }

    // 3. Bit-exact determinism across 2 runs (2-bone IK, FABRIK, LBS including fold-over).
    let pos_ik_2 = solve_two_bone_ik(
        &bones,
        &[0.0, 0.0],
        0,
        1,
        Point2D::new(30.0, 10.0),
        BendDirection::Clockwise,
    )
    .unwrap();
    assert_eq!(
        pos_ik.end_effector_error.to_bits(),
        pos_ik_2.end_effector_error.to_bits()
    );
    assert_eq!(
        pos_ik
            .local_angles
            .iter()
            .map(|v| v.to_bits())
            .collect::<Vec<_>>(),
        pos_ik_2
            .local_angles
            .iter()
            .map(|v| v.to_bits())
            .collect::<Vec<_>>()
    );

    let f1 = solve_fabrik_ik(
        &bones,
        &[0.0, 0.0],
        &[0, 1],
        Point2D::new(25.0, 18.0),
        60,
        1e-4,
    )
    .unwrap();
    let f2 = solve_fabrik_ik(
        &bones,
        &[0.0, 0.0],
        &[0, 1],
        Point2D::new(25.0, 18.0),
        60,
        1e-4,
    )
    .unwrap();
    assert_eq!(f1.iterations_used, f2.iterations_used);
    assert_eq!(
        f1.end_effector_error.to_bits(),
        f2.end_effector_error.to_bits()
    );
    assert_eq!(
        f1.max_bone_length_error.to_bits(),
        f2.max_bone_length_error.to_bits()
    );
    assert_eq!(
        f1.local_angles
            .iter()
            .map(|v| v.to_bits())
            .collect::<Vec<_>>(),
        f2.local_angles
            .iter()
            .map(|v| v.to_bits())
            .collect::<Vec<_>>()
    );

    let arm = build_arm_rgba8(160, 160, [0, 0, 0, 0], false);
    let r1 = deform_rgba8_with_skeleton(
        &arm,
        160,
        160,
        &bones,
        &[0.1, 1.3],
        &SkinningConfig {
            mesh_cols: 20,
            mesh_rows: 20,
            filter: SkinningFilter::BicubicCatmullRom,
            weights: SkinningWeightSource::AutoDistance {
                falloff_power: 2.0,
                influence_radius: Some(60.0),
            },
        },
    )
    .unwrap();
    let r2 = deform_rgba8_with_skeleton(
        &arm,
        160,
        160,
        &bones,
        &[0.1, 1.3],
        &SkinningConfig {
            mesh_cols: 20,
            mesh_rows: 20,
            filter: SkinningFilter::BicubicCatmullRom,
            weights: SkinningWeightSource::AutoDistance {
                falloff_power: 2.0,
                influence_radius: Some(60.0),
            },
        },
    )
    .unwrap();
    assert_eq!(r1.report, r2.report);
    assert_eq!(r1.rgba8, r2.rgba8);

    println!("[S5] OK: pre-check order verified, 255x255=65536 accepted, -0.0/NaN guards & bit determinism verified");
}
