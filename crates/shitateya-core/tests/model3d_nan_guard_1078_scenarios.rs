//! 利用者シナリオ検証（Issue #1078）:
//! 立体素材クリップの姿勢評価・カメラ評価・背景ぼかしピント距離算出に
//! 非有限値（NaN / +Infinity / -Infinity）や極端な有限値差のオーバーフローが混入しても、
//! 正常な有限値入力に対する出力を 1 ビットも変えずに、すべての出力を安全な有限値へ収めることを検証する。

use shitateya_core::features::timeline::domain::{
    EasingKind, EvaluatedModel3dCamera, Model3dCameraKeyframeSpec, Model3dClipSpec,
    Model3dTransformKeyframeSpec,
};

const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0100_0000_01b3;

fn hash_f64(hash: &mut u64, value: f64) {
    let bits = value.to_bits();
    for b in bits.to_le_bytes() {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(FNV_PRIME);
    }
}

fn hash_vec3(hash: &mut u64, v: [f64; 3]) {
    for c in v {
        hash_f64(hash, c);
    }
}

fn all_finite_vec3(v: [f64; 3]) -> bool {
    v.iter().all(|c| c.is_finite())
}

fn compute_baseline_hash() -> u64 {
    let mut hash = FNV_OFFSET;
    let spec = Model3dClipSpec {
        position: [1.25, -0.5, 2.0],
        rotation_deg: [12.0, 45.0, -7.5],
        scale: [1.5, 0.75, 2.25],
        camera_position: [0.5, 1.8, 6.2],
        camera_target: [-0.2, 0.4, 0.1],
        camera_fov_y_deg: 52.0,
        camera_roll_deg: -4.25,
        dof_enabled: true,
        dof_focus_distance: 8.5,
        dof_focus_range: 1.8,
        dof_blur_radius: 5.0,
        dof_auto_focus_subject: true,
        transform_keyframes: vec![
            Model3dTransformKeyframeSpec {
                time_ms: 0,
                position: [0.0, 0.0, 0.0],
                rotation_deg: [0.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                easing: EasingKind::Linear,
            },
            Model3dTransformKeyframeSpec {
                time_ms: 1000,
                position: [2.0, -1.5, 3.0],
                rotation_deg: [30.0, 180.0, -15.0],
                scale: [1.8, 1.2, 0.9],
                easing: EasingKind::EaseInOut,
            },
            Model3dTransformKeyframeSpec {
                time_ms: 2000,
                position: [-1.0, 0.75, 1.25],
                rotation_deg: [45.0, 360.0, 10.0],
                scale: [1.0, 1.0, 1.0],
                easing: EasingKind::EaseOut,
            },
        ],
        camera_keyframes: vec![
            Model3dCameraKeyframeSpec {
                time_ms: 0,
                position: [0.0, 0.6, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
                hold: false,
            },
            Model3dCameraKeyframeSpec {
                time_ms: 800,
                position: [3.0, 2.0, 4.0],
                target: [0.5, 0.2, -0.3],
                fov_y_deg: 35.0,
                roll_deg: 6.5,
                easing: EasingKind::EaseInOut,
                hold: true,
            },
            Model3dCameraKeyframeSpec {
                time_ms: 1600,
                position: [-2.5, 1.2, 7.5],
                target: [-0.4, 0.8, 0.2],
                fov_y_deg: 60.0,
                roll_deg: -8.0,
                easing: EasingKind::EaseIn,
                hold: false,
            },
        ],
        ..Model3dClipSpec::default()
    };

    for &t in &[
        -100.0, 0.0, 250.0, 500.0, 800.0, 1000.0, 1250.0, 1600.0, 2000.0, 2500.0,
    ] {
        let tr = spec.evaluate_transform_at_ms(t);
        hash_vec3(&mut hash, tr.position);
        hash_vec3(&mut hash, tr.rotation_deg);
        hash_vec3(&mut hash, tr.scale);

        let cam = spec.evaluate_camera_at_ms(t);
        hash_vec3(&mut hash, cam.position);
        hash_vec3(&mut hash, cam.target);
        hash_f64(&mut hash, cam.fov_y_deg);
        hash_f64(&mut hash, cam.roll_deg);

        hash_f64(&mut hash, spec.resolve_dof_focus_distance(&cam));
    }

    let mut manual_spec = spec.clone();
    manual_spec.dof_auto_focus_subject = false;
    let cam = manual_spec.evaluate_camera_at_ms(500.0);
    hash_f64(&mut hash, manual_spec.resolve_dof_focus_distance(&cam));

    hash
}

#[test]
fn model3d_nan_guard_1078_scenarios() {
    let baseline = compute_baseline_hash();
    println!("BASELINE_HASH=0x{baseline:016x}");
    assert_eq!(
        baseline, 0x67bb_0a80_6991_8aee,
        "normal finite baseline hash changed"
    );

    let non_finite_vals = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY];

    // 1. Transform evaluation (no keyframes, clamp before/after, equal timestamps, interpolation, overflow)
    let mut transform_cases = 0usize;
    let mut transform_failures = 0usize;

    for &v in &non_finite_vals {
        let spec = Model3dClipSpec {
            position: [v, 1.0, -2.0],
            rotation_deg: [15.0, v, 30.0],
            scale: [1.5, 2.0, v],
            ..Model3dClipSpec::default()
        };
        transform_cases += 1;
        let out = spec.evaluate_transform_at_ms(500.0);
        if !all_finite_vec3(out.position)
            || !all_finite_vec3(out.rotation_deg)
            || !all_finite_vec3(out.scale)
            || out.position[0] != 0.0
            || out.rotation_deg[1] != 0.0
            || out.scale[2] != 1.0
        {
            transform_failures += 1;
        }
    }

    for &v in &non_finite_vals {
        let spec = Model3dClipSpec {
            transform_keyframes: vec![
                Model3dTransformKeyframeSpec {
                    time_ms: 100,
                    position: [v, 2.0, 3.0],
                    rotation_deg: [10.0, v, 30.0],
                    scale: [v, 1.2, 1.4],
                    easing: EasingKind::Linear,
                },
                Model3dTransformKeyframeSpec {
                    time_ms: 1100,
                    position: [4.0, v, 6.0],
                    rotation_deg: [v, 90.0, 45.0],
                    scale: [2.0, v, 1.8],
                    easing: EasingKind::EaseInOut,
                },
            ],
            ..Model3dClipSpec::default()
        };
        for &t in &[0.0, 600.0, 1500.0, f64::NAN, f64::INFINITY] {
            transform_cases += 1;
            let out = spec.evaluate_transform_at_ms(t);
            if !all_finite_vec3(out.position)
                || !all_finite_vec3(out.rotation_deg)
                || !all_finite_vec3(out.scale)
            {
                transform_failures += 1;
            }
        }
    }

    // Same-timestamp span and extreme finite difference overflow
    {
        let same_span = Model3dClipSpec {
            transform_keyframes: vec![
                Model3dTransformKeyframeSpec {
                    time_ms: 500,
                    position: [f64::NAN, 0.0, 0.0],
                    rotation_deg: [0.0, 0.0, 0.0],
                    scale: [1.0, 1.0, 1.0],
                    easing: EasingKind::Linear,
                },
                Model3dTransformKeyframeSpec {
                    time_ms: 500,
                    position: [1.0, f64::INFINITY, 3.0],
                    rotation_deg: [0.0, f64::NEG_INFINITY, 0.0],
                    scale: [1.0, 1.0, f64::NAN],
                    easing: EasingKind::Linear,
                },
            ],
            ..Model3dClipSpec::default()
        };
        transform_cases += 1;
        let out = same_span.evaluate_transform_at_ms(500.0);
        if !all_finite_vec3(out.position)
            || !all_finite_vec3(out.rotation_deg)
            || !all_finite_vec3(out.scale)
        {
            transform_failures += 1;
        }

        let overflow = Model3dClipSpec {
            transform_keyframes: vec![
                Model3dTransformKeyframeSpec {
                    time_ms: 0,
                    position: [-f64::MAX, f64::MAX, 0.0],
                    rotation_deg: [-f64::MAX, 0.0, f64::MAX],
                    scale: [1.0, 1.0, 1.0],
                    easing: EasingKind::Linear,
                },
                Model3dTransformKeyframeSpec {
                    time_ms: 1000,
                    position: [f64::MAX, -f64::MAX, 0.0],
                    rotation_deg: [f64::MAX, 0.0, -f64::MAX],
                    scale: [f64::MAX, 1.0, 1.0],
                    easing: EasingKind::Linear,
                },
            ],
            ..Model3dClipSpec::default()
        };
        transform_cases += 1;
        let out = overflow.evaluate_transform_at_ms(500.0);
        if !all_finite_vec3(out.position)
            || !all_finite_vec3(out.rotation_deg)
            || !all_finite_vec3(out.scale)
        {
            transform_failures += 1;
        }
    }

    // 2. Camera evaluation (no keyframes, clamp before/after, hold, same span, interpolation, overflow)
    let mut camera_cases = 0usize;
    let mut camera_failures = 0usize;

    for &v in &non_finite_vals {
        let spec = Model3dClipSpec {
            camera_position: [v, 1.0, 5.0],
            camera_target: [0.0, v, 0.0],
            camera_fov_y_deg: v,
            camera_roll_deg: v,
            ..Model3dClipSpec::default()
        };
        camera_cases += 1;
        let out = spec.evaluate_camera_at_ms(500.0);
        if !all_finite_vec3(out.position)
            || !all_finite_vec3(out.target)
            || !out.fov_y_deg.is_finite()
            || !out.roll_deg.is_finite()
            || out.position[0] != 0.0
            || out.target[1] != 0.0
            || out.fov_y_deg != 45.0
            || out.roll_deg != 0.0
        {
            camera_failures += 1;
        }
    }

    for &v in &non_finite_vals {
        let spec = Model3dClipSpec {
            camera_keyframes: vec![
                Model3dCameraKeyframeSpec {
                    time_ms: 100,
                    position: [v, 1.0, 5.0],
                    target: [0.0, v, 0.0],
                    fov_y_deg: v,
                    roll_deg: 5.0,
                    easing: EasingKind::Linear,
                    hold: false,
                },
                Model3dCameraKeyframeSpec {
                    time_ms: 1100,
                    position: [2.0, v, 6.0],
                    target: [v, 0.5, 0.0],
                    fov_y_deg: 60.0,
                    roll_deg: v,
                    easing: EasingKind::EaseInOut,
                    hold: true,
                },
                Model3dCameraKeyframeSpec {
                    time_ms: 2100,
                    position: [3.0, 2.0, v],
                    target: [0.0, 0.0, v],
                    fov_y_deg: 35.0,
                    roll_deg: -10.0,
                    easing: EasingKind::Linear,
                    hold: false,
                },
            ],
            ..Model3dClipSpec::default()
        };
        for &t in &[0.0, 600.0, 1500.0, 2500.0, f64::NAN, f64::INFINITY] {
            camera_cases += 1;
            let out = spec.evaluate_camera_at_ms(t);
            if !all_finite_vec3(out.position)
                || !all_finite_vec3(out.target)
                || !out.fov_y_deg.is_finite()
                || !out.roll_deg.is_finite()
            {
                camera_failures += 1;
            }
        }
    }

    // Camera finite difference overflow & same-span
    {
        let overflow_cam = Model3dClipSpec {
            camera_keyframes: vec![
                Model3dCameraKeyframeSpec {
                    time_ms: 0,
                    position: [-f64::MAX, 0.0, f64::MAX],
                    target: [f64::MAX, -f64::MAX, 0.0],
                    fov_y_deg: -f64::MAX,
                    roll_deg: -f64::MAX,
                    easing: EasingKind::Linear,
                    hold: false,
                },
                Model3dCameraKeyframeSpec {
                    time_ms: 1000,
                    position: [f64::MAX, 0.0, -f64::MAX],
                    target: [-f64::MAX, f64::MAX, 0.0],
                    fov_y_deg: f64::MAX,
                    roll_deg: f64::MAX,
                    easing: EasingKind::Linear,
                    hold: false,
                },
            ],
            ..Model3dClipSpec::default()
        };
        camera_cases += 1;
        let out = overflow_cam.evaluate_camera_at_ms(500.0);
        if !all_finite_vec3(out.position)
            || !all_finite_vec3(out.target)
            || !out.fov_y_deg.is_finite()
            || !out.roll_deg.is_finite()
        {
            camera_failures += 1;
        }
    }

    // 3. DoF focus distance (manual + auto, non-finite, Inf-Inf, square-sum overflow, diff overflow)
    let mut dof_cases = 0usize;
    let mut dof_failures = 0usize;
    let default_cam = EvaluatedModel3dCamera {
        position: [0.0, 0.6, 5.0],
        target: [0.0, 0.0, 0.0],
        fov_y_deg: 45.0,
        roll_deg: 0.0,
    };

    for &d in &[f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -10.0, 9999.0] {
        let spec = Model3dClipSpec {
            dof_auto_focus_subject: false,
            dof_focus_distance: d,
            ..Model3dClipSpec::default()
        };
        dof_cases += 1;
        let out = spec.resolve_dof_focus_distance(&default_cam);
        let expected_ok = if !d.is_finite() {
            out == 5.0
        } else {
            out.is_finite() && (0.1..=500.0).contains(&out)
        };
        if !expected_ok {
            dof_failures += 1;
        }
    }

    let auto_cams = [
        EvaluatedModel3dCamera {
            position: [f64::NAN, 0.0, 5.0],
            target: [0.0, 0.0, 0.0],
            fov_y_deg: 45.0,
            roll_deg: 0.0,
        },
        EvaluatedModel3dCamera {
            position: [0.0, 0.0, 5.0],
            target: [f64::NAN, 0.0, 0.0],
            fov_y_deg: 45.0,
            roll_deg: 0.0,
        },
        EvaluatedModel3dCamera {
            position: [f64::INFINITY, 0.0, 0.0],
            target: [f64::INFINITY, 0.0, 0.0],
            fov_y_deg: 45.0,
            roll_deg: 0.0,
        },
        EvaluatedModel3dCamera {
            position: [f64::NEG_INFINITY, 0.0, 0.0],
            target: [f64::NEG_INFINITY, 0.0, 0.0],
            fov_y_deg: 45.0,
            roll_deg: 0.0,
        },
        EvaluatedModel3dCamera {
            position: [0.0, 0.0, 0.0],
            target: [1e200, 0.0, 0.0],
            fov_y_deg: 45.0,
            roll_deg: 0.0,
        },
        EvaluatedModel3dCamera {
            position: [-f64::MAX, 0.0, 0.0],
            target: [f64::MAX, 0.0, 0.0],
            fov_y_deg: 45.0,
            roll_deg: 0.0,
        },
    ];
    for cam in auto_cams {
        let spec = Model3dClipSpec {
            dof_auto_focus_subject: true,
            dof_focus_distance: f64::NAN,
            ..Model3dClipSpec::default()
        };
        dof_cases += 1;
        let out = spec.resolve_dof_focus_distance(&cam);
        if !out.is_finite() || !(0.1..=500.0).contains(&out) {
            dof_failures += 1;
        }
    }

    // Also test camera fallback vector specifically when all components are NaN
    {
        let all_nan_cam = Model3dClipSpec {
            camera_position: [f64::NAN, f64::NAN, f64::NAN],
            camera_target: [f64::NAN, f64::NAN, f64::NAN],
            camera_fov_y_deg: f64::NAN,
            camera_roll_deg: f64::NAN,
            ..Model3dClipSpec::default()
        };
        let evaluated = all_nan_cam.evaluate_camera_at_ms(0.0);
        camera_cases += 1;
        if evaluated.position != [0.0, 0.6, 5.0]
            || evaluated.target != [0.0, 0.0, 0.0]
            || evaluated.fov_y_deg != 45.0
            || evaluated.roll_deg != 0.0
        {
            camera_failures += 1;
        }
    }

    println!(
        "OBSERVED: transform={transform_failures}/{transform_cases} camera={camera_failures}/{camera_cases} dof={dof_failures}/{dof_cases}"
    );

    assert_eq!(transform_failures, 0, "transform failures detected");
    assert_eq!(camera_failures, 0, "camera failures detected");
    assert_eq!(dof_failures, 0, "dof failures detected");
}
