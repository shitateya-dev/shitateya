//! 利用者シナリオ: 被写体追尾・手ぶれ補正・動き推定・奥行きカメラの異常入力防御と計算正確性（Issue #802）
//!
//! 正本: `docs/system/scenarios/motion-depth-engine-qa-802.md`

use std::collections::BTreeMap;

use shitateya_core::features::timeline::domain::depth_camera::{
    compute_depth_coc_px, ClipDepthPlaneSpec, DepthCameraBasis, DepthCameraKeyframe,
    DepthCameraSpec, DepthFocusKeyframe, DepthFocusMode, DepthPlaneGeometry,
    EvaluatedDepthCameraPose, DEFAULT_DEPTH_CAMERA_FOV_Y_DEG, DEPTH_CAMERA_NEAR, MAX_BLUR_RADIUS,
    MAX_FOCUS_DISTANCE, MAX_FOCUS_RANGE, MAX_FOV_Y_DEG, MIN_FOCUS_DISTANCE, MIN_FOCUS_RANGE,
    MIN_FOV_Y_DEG,
};
use shitateya_core::features::timeline::domain::motion_tracking::{
    apply_tracked_mosaic_blur_rgba, compute_required_auto_crop_zoom, compute_stabilization_offsets,
    estimate_camera_motion_across_rgba_frames, evaluate_stabilization_transform,
    evaluate_track_pin_offset, evaluate_tracked_position_with_overrides,
    track_region_across_rgba_frames, AnalysisRgbaFrame, CameraMotionSampleSpec,
    ClipMotionTrackSpec, ClipStabilizationSpec, MotionTrackAttachmentSpec,
    MotionTrackManualOverrideSpec, MotionTrackOverrideKeyframeSpec, MotionTrackOverrideMode,
    MotionTrackPinSpec, StabilizationMode, StabilizationSmoothingKernel, TrackPointSpec,
    TrackingFollowTargetKind, TrackingRegionSpec,
};
use shitateya_core::features::timeline::domain::{ClipTransform, EasingKind};

fn pt(frame_index: u32, time_ms: f64, x: f64, y: f64, dx: f64, dy: f64) -> TrackPointSpec {
    TrackPointSpec {
        frame_index,
        time_ms,
        x,
        y,
        center_x: x + 10.0,
        center_y: y + 10.0,
        dx,
        dy,
        confidence: 0.95,
        lost: false,
    }
}

fn sample(
    frame_index: u32,
    time_ms: f64,
    x: f64,
    y: f64,
    rotation_deg: f64,
) -> CameraMotionSampleSpec {
    CameraMotionSampleSpec {
        frame_index,
        time_ms,
        x,
        y,
        rotation_deg,
    }
}

fn make_base_track(points: Vec<TrackPointSpec>) -> ClipMotionTrackSpec {
    ClipMotionTrackSpec {
        enabled: true,
        region: TrackingRegionSpec {
            x: 20.0,
            y: 20.0,
            width: 20.0,
            height: 20.0,
        },
        ref_width: 128,
        ref_height: 128,
        points,
        attachment: MotionTrackAttachmentSpec {
            target_kind: TrackingFollowTargetKind::MosaicBlur,
            target_clip_id: None,
            offset_x: 0.0,
            offset_y: 0.0,
            scale_multiplier: 1.0,
            blur_radius_px: 8.0,
            mosaic_block_px: 8,
            lock_x: false,
            lock_y: false,
        },
        bypassed: false,
        manual_overrides: Vec::new(),
    }
}

fn make_rich_rgba(w: usize, h: usize, shift_x: isize, shift_y: isize, channel: &str) -> Vec<u8> {
    let mut buf = vec![0_u8; w * h * 4];
    for y in 0..h {
        let sy = (y as isize - shift_y).rem_euclid(h as isize) as u64;
        for x in 0..w {
            let sx = (x as isize - shift_x).rem_euclid(w as isize) as u64;
            // Deterministic non-periodic 2D hash (no diagonal aliasing)
            let bx = sx / 4;
            let by = sy / 4;
            let h1 = bx
                .wrapping_mul(0x9E37_79B9_7F4A_7C15)
                .wrapping_add(by.wrapping_mul(0xBF58_476D_1CE4_E5B9));
            let h1 = (h1 ^ (h1 >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            let h2 = bx
                .wrapping_mul(0x94D0_49BB_1331_11EB)
                .wrapping_add(by.wrapping_mul(0x517C_C1B7_2722_0A95));
            let h2 = (h2 ^ (h2 >> 29)).wrapping_mul(0x94D0_49BB_1331_11EB);
            let v1 = (h1 >> 56) as u8;
            let v2 = (h2 >> 56) as u8;
            let idx = (y * w + x) * 4;
            match channel {
                "red_only" => {
                    buf[idx] = v1;
                    buf[idx + 1] = 40; // constant green!
                    buf[idx + 2] = 40;
                }
                "blue_only" => {
                    buf[idx] = 40;
                    buf[idx + 1] = 40; // constant green!
                    buf[idx + 2] = v2;
                }
                _ => {
                    buf[idx] = v1;
                    buf[idx + 1] = ((h1 ^ h2) >> 48) as u8;
                    buf[idx + 2] = v2;
                }
            }
            buf[idx + 3] = 255;
        }
    }
    buf
}

fn make_uniform_rgba(w: usize, h: usize, rgba: [u8; 4]) -> Vec<u8> {
    let mut buf = Vec::with_capacity(w * h * 4);
    for _ in 0..(w * h) {
        buf.extend_from_slice(&rgba);
    }
    buf
}

fn make_moving_target_frame(
    w: usize,
    h: usize,
    bx: usize,
    by: usize,
    bw: usize,
    bh: usize,
) -> Vec<u8> {
    let mut buf = make_uniform_rgba(w, h, [28, 34, 48, 255]);
    for ly in 0..bh {
        let py = by + ly;
        if py >= h {
            continue;
        }
        for lx in 0..bw {
            let px = bx + lx;
            if px >= w {
                continue;
            }
            let idx = (py * w + px) * 4;
            let border = lx < 2 || ly < 2 || lx >= bw - 2 || ly >= bh - 2;
            let cross = (lx as isize - (bw as isize / 2)).abs() <= 1
                || (ly as isize - (bh as isize / 2)).abs() <= 1;
            let (r, g, b) = if border {
                (250, 224, 60)
            } else if cross {
                (250, 250, 250)
            } else if lx < bw / 2 && ly < bh / 2 {
                (235, 55, 65)
            } else if lx >= bw / 2 && ly < bh / 2 {
                (55, 195, 245)
            } else if lx < bw / 2 {
                (60, 225, 125)
            } else {
                (245, 150, 45)
            };
            buf[idx] = r;
            buf[idx + 1] = g;
            buf[idx + 2] = b;
            buf[idx + 3] = 255;
        }
    }
    buf
}

fn assert_vec3_finite(v: [f64; 3], label: &str) {
    assert!(
        v.iter().all(|c| c.is_finite()),
        "{label} must be finite, got {v:?}"
    );
}

fn assert_orthonormal_basis(a: [f64; 3], b: [f64; 3], c: [f64; 3], label: &str) {
    for (name, v) in [("a", a), ("b", b), ("c", c)] {
        assert_vec3_finite(v, &format!("{label}.{name}"));
        let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
        assert!((len - 1.0).abs() < 1e-6, "{label}.{name} len={len}");
    }
    let dot = |x: [f64; 3], y: [f64; 3]| x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
    assert!(dot(a, b).abs() < 1e-6, "{label} dot(a,b)={}", dot(a, b));
    assert!(dot(b, c).abs() < 1e-6, "{label} dot(b,c)={}", dot(b, c));
    assert!(dot(a, c).abs() < 1e-6, "{label} dot(a,c)={}", dot(a, c));
}

fn assert_track_point_finite(p: &TrackPointSpec, label: &str) {
    assert!(
        p.time_ms.is_finite()
            && p.x.is_finite()
            && p.y.is_finite()
            && p.center_x.is_finite()
            && p.center_y.is_finite()
            && p.dx.is_finite()
            && p.dy.is_finite()
            && p.confidence.is_finite(),
        "{label} contains non-finite field: {p:?}"
    );
}

#[test]
fn scenario_1_manual_override_unsorted_points_and_pin_guards() {
    // 1.1: Manual override rejects NaN / Inf / negative / inverted bounds and feather_ms
    let invalid_overrides = [
        MotionTrackManualOverrideSpec {
            id: "nan_start".to_string(),
            start_ms: f64::NAN,
            end_ms: 1000.0,
            offset_x: 10.0,
            feather_ms: 0.0,
            ..Default::default()
        },
        MotionTrackManualOverrideSpec {
            id: "nan_end".to_string(),
            start_ms: 0.0,
            end_ms: f64::NAN,
            offset_x: 10.0,
            feather_ms: 0.0,
            ..Default::default()
        },
        MotionTrackManualOverrideSpec {
            id: "both_nan".to_string(),
            start_ms: f64::NAN,
            end_ms: f64::NAN,
            offset_x: 10.0,
            feather_ms: 0.0,
            ..Default::default()
        },
        MotionTrackManualOverrideSpec {
            id: "neg_start".to_string(),
            start_ms: -10.0,
            end_ms: 500.0,
            offset_x: 10.0,
            ..Default::default()
        },
        MotionTrackManualOverrideSpec {
            id: "inverted".to_string(),
            start_ms: 800.0,
            end_ms: 200.0,
            offset_x: 10.0,
            ..Default::default()
        },
        MotionTrackManualOverrideSpec {
            id: "inf_end".to_string(),
            start_ms: 0.0,
            end_ms: f64::INFINITY,
            offset_x: 10.0,
            ..Default::default()
        },
        MotionTrackManualOverrideSpec {
            id: "nan_feather".to_string(),
            start_ms: 0.0,
            end_ms: 1000.0,
            offset_x: 10.0,
            feather_ms: f64::NAN,
            ..Default::default()
        },
        MotionTrackManualOverrideSpec {
            id: "neg_feather".to_string(),
            start_ms: 0.0,
            end_ms: 1000.0,
            offset_x: 10.0,
            feather_ms: -5.0,
            ..Default::default()
        },
        MotionTrackManualOverrideSpec {
            id: "inf_feather".to_string(),
            start_ms: 0.0,
            end_ms: 1000.0,
            offset_x: 10.0,
            feather_ms: f64::INFINITY,
            ..Default::default()
        },
    ];
    for ov in &invalid_overrides {
        assert_eq!(
            ov.evaluate_at(500.0),
            None,
            "override {} must return None on invalid bounds/feather",
            ov.id
        );
    }

    // Keyframes with mixed non-finite entries skip bad keys; all bad -> None
    let mixed_kf_ov = MotionTrackManualOverrideSpec {
        id: "mixed_kf".to_string(),
        start_ms: 0.0,
        end_ms: 1000.0,
        keyframes: vec![
            MotionTrackOverrideKeyframeSpec {
                time_ms: f64::NAN,
                offset_x: 999.0,
                offset_y: 999.0,
            },
            MotionTrackOverrideKeyframeSpec {
                time_ms: 0.0,
                offset_x: 0.0,
                offset_y: 0.0,
            },
            MotionTrackOverrideKeyframeSpec {
                time_ms: 500.0,
                offset_x: f64::NAN,
                offset_y: 50.0,
            },
            MotionTrackOverrideKeyframeSpec {
                time_ms: 1000.0,
                offset_x: 20.0,
                offset_y: -10.0,
            },
        ],
        ..Default::default()
    };
    let (ox, oy, w) = mixed_kf_ov.evaluate_at(500.0).expect("valid keys remain");
    assert!((ox - 10.0).abs() < 1e-6 && (oy + 5.0).abs() < 1e-6 && (w - 1.0).abs() < 1e-6);

    let all_bad_kf_ov = MotionTrackManualOverrideSpec {
        id: "all_bad_kf".to_string(),
        start_ms: 0.0,
        end_ms: 1000.0,
        keyframes: vec![
            MotionTrackOverrideKeyframeSpec {
                time_ms: f64::NAN,
                offset_x: 1.0,
                offset_y: 2.0,
            },
            MotionTrackOverrideKeyframeSpec {
                time_ms: 500.0,
                offset_x: f64::INFINITY,
                offset_y: 2.0,
            },
        ],
        ..Default::default()
    };
    assert_eq!(all_bad_kf_ov.evaluate_at(500.0), None);

    // Overflow-safe keyframe interpolation: -f64::MAX to +f64::MAX
    let huge_kf_ov = MotionTrackManualOverrideSpec {
        id: "huge_kf".to_string(),
        start_ms: 0.0,
        end_ms: 1000.0,
        keyframes: vec![
            MotionTrackOverrideKeyframeSpec {
                time_ms: 0.0,
                offset_x: -f64::MAX,
                offset_y: f64::MAX,
            },
            MotionTrackOverrideKeyframeSpec {
                time_ms: 1000.0,
                offset_x: f64::MAX,
                offset_y: -f64::MAX,
            },
        ],
        ..Default::default()
    };
    let (hx, hy, hw) = huge_kf_ov.evaluate_at(500.0).expect("finite midpoint");
    assert!(hx.is_finite() && hy.is_finite() && hw.is_finite());
    assert!(hx.abs() < 1e295 && hy.abs() < 1e295);

    // 1.2: Unsorted, duplicate, and mixed non-finite track points
    let mut track = make_base_track(vec![
        pt(2, 1000.0, 60.0, 40.0, 40.0, 20.0),
        pt(99, f64::NAN, 999.0, 999.0, 999.0, 999.0),
        pt(0, 0.0, 20.0, 20.0, 0.0, 0.0),
        pt(1, 500.0, 40.0, 30.0, 20.0, 10.0),
        pt(100, 750.0, f64::INFINITY, 0.0, 0.0, 0.0),
    ]);
    let p250 = evaluate_tracked_position_with_overrides(&track, 250.0).expect("t=250");
    assert_track_point_finite(&p250, "p250");
    assert!((p250.dx - 10.0).abs() < 1e-6 && (p250.dy - 5.0).abs() < 1e-6);

    let p500 = evaluate_tracked_position_with_overrides(&track, 500.0).expect("t=500");
    assert_track_point_finite(&p500, "p500");
    assert!((p500.dx - 20.0).abs() < 1e-6 && (p500.dy - 10.0).abs() < 1e-6);

    let p750 = evaluate_tracked_position_with_overrides(&track, 750.0).expect("t=750");
    assert_track_point_finite(&p750, "p750");
    assert!((p750.dx - 30.0).abs() < 1e-6 && (p750.dy - 15.0).abs() < 1e-6);

    // Duplicate timestamps resolve deterministically by frame_index ascending
    let dup_track = make_base_track(vec![
        pt(5, 500.0, 100.0, 100.0, 80.0, 80.0),
        pt(2, 500.0, 40.0, 30.0, 20.0, 10.0),
    ]);
    let dup_pt = evaluate_tracked_position_with_overrides(&dup_track, 500.0).expect("dup");
    assert!((dup_pt.dx - 20.0).abs() < 1e-6);

    // All non-finite points -> None
    let all_bad_track = make_base_track(vec![
        pt(0, 0.0, f64::NAN, 0.0, 0.0, 0.0),
        pt(1, 100.0, 0.0, f64::INFINITY, 0.0, 0.0),
    ]);
    assert_eq!(
        evaluate_tracked_position_with_overrides(&all_bad_track, 50.0),
        None
    );

    // RelativeOffset & AbsoluteOffset behavior + outside-span immutability + overflow guard
    track.manual_overrides = vec![
        MotionTrackManualOverrideSpec {
            id: "rel".to_string(),
            start_ms: 200.0,
            end_ms: 400.0,
            offset_x: 10.0,
            offset_y: -5.0,
            mode: MotionTrackOverrideMode::RelativeOffset,
            ..Default::default()
        },
        MotionTrackManualOverrideSpec {
            id: "abs".to_string(),
            start_ms: 600.0,
            end_ms: 800.0,
            offset_x: 50.0,
            offset_y: 60.0,
            mode: MotionTrackOverrideMode::AbsoluteOffset,
            ..Default::default()
        },
        MotionTrackManualOverrideSpec {
            id: "ovf".to_string(),
            start_ms: 450.0,
            end_ms: 550.0,
            offset_x: f64::MAX,
            offset_y: f64::MAX,
            mode: MotionTrackOverrideMode::RelativeOffset,
            ..Default::default()
        },
    ];
    let p_rel = evaluate_tracked_position_with_overrides(&track, 250.0).expect("rel");
    assert!((p_rel.dx - 20.0).abs() < 1e-6 && (p_rel.dy - 0.0).abs() < 1e-6);
    let p_abs = evaluate_tracked_position_with_overrides(&track, 750.0).expect("abs");
    assert!((p_abs.dx - 50.0).abs() < 1e-6 && (p_abs.dy - 60.0).abs() < 1e-6);
    let p_out = evaluate_tracked_position_with_overrides(&track, 100.0).expect("outside");
    assert!((p_out.dx - 4.0).abs() < 1e-6 && (p_out.dy - 2.0).abs() < 1e-6);
    let p_ovf = evaluate_tracked_position_with_overrides(&track, 500.0).expect("overflow skipped");
    assert_track_point_finite(&p_ovf, "p_ovf");

    // Feathered override applies smooth partial weight near span edges and full weight inside
    let mut feather_track = make_base_track(vec![
        pt(0, 0.0, 20.0, 20.0, 0.0, 0.0),
        pt(1, 1000.0, 20.0, 20.0, 0.0, 0.0),
    ]);
    feather_track.manual_overrides = vec![MotionTrackManualOverrideSpec {
        id: "feather_ov".to_string(),
        start_ms: 200.0,
        end_ms: 800.0,
        offset_x: 20.0,
        offset_y: 0.0,
        feather_ms: 200.0,
        mode: MotionTrackOverrideMode::RelativeOffset,
        ..Default::default()
    }];
    let pf_edge = evaluate_tracked_position_with_overrides(&feather_track, 300.0).expect("f300");
    let pf_mid = evaluate_tracked_position_with_overrides(&feather_track, 500.0).expect("f500");
    assert!((pf_edge.dx - 10.0).abs() < 1e-6);
    assert!((pf_mid.dx - 20.0).abs() < 1e-6);

    // 1.3: Pin offset treats NaN and ±Inf strictly as 0.0
    let mut clean_track = make_base_track(vec![
        pt(0, 0.0, 20.0, 20.0, 0.0, 0.0),
        pt(1, 1000.0, 84.0, 52.0, 64.0, 32.0),
    ]);
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let pin = MotionTrackPinSpec {
            source_clip_id: "src".to_string(),
            offset_x: bad,
            offset_y: bad,
            lock_x: false,
            lock_y: false,
        };
        let (dx, dy) = evaluate_track_pin_offset(&clean_track, &pin, 500.0, 0);
        assert!(
            (dx - 32.0 / 128.0).abs() < 1e-6 && (dy - 16.0 / 128.0).abs() < 1e-6,
            "pin with bad offset {bad} must treat bad offset as 0.0, got ({dx}, {dy})"
        );
    }

    let pin_locked = MotionTrackPinSpec {
        source_clip_id: "src".to_string(),
        offset_x: 16.0,
        offset_y: -8.0,
        lock_x: true,
        lock_y: false,
    };
    let (ldx, ldy) = evaluate_track_pin_offset(&clean_track, &pin_locked, 500.0, 0);
    assert!((ldx - 16.0 / 128.0).abs() < 1e-6);
    assert!((ldy - (16.0 - 8.0) / 128.0).abs() < 1e-6);

    clean_track.ref_width = 0;
    clean_track.ref_height = 0;
    for t in [-500.0, 5000.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let (dx, dy) = evaluate_track_pin_offset(&clean_track, &pin_locked, t, 0);
        assert!(dx.is_finite() && dy.is_finite());
    }
    clean_track.points.clear();
    assert_eq!(
        evaluate_track_pin_offset(&clean_track, &pin_locked, 500.0, 0),
        (0.0, 0.0)
    );
}

#[test]
fn scenario_2_stabilization_autocrop_rotation_unsorted_and_reduction() {
    // 2.1: Negative shift gets identical 1px padding as positive shift
    let z_pos = compute_required_auto_crop_zoom(1920, 1080, 20.0, 15.0, 0.0);
    let z_neg = compute_required_auto_crop_zoom(1920, 1080, -20.0, -15.0, 0.0);
    assert!(
        (z_pos - z_neg).abs() < 1e-9,
        "negative shift zoom ({z_neg}) must match positive shift zoom ({z_pos})"
    );

    // Quadrant 2/3/4 rotation bounding zoom on square & non-square (ceil to 4 digits)
    for (w, h) in [(100_u32, 100_u32), (1920_u32, 1080_u32)] {
        let wf = f64::from(w);
        let hf = f64::from(h);
        for deg in [45.0_f64, 90.0, 135.0, 225.0, 315.0] {
            let rad = deg.to_radians();
            let exact_min = (rad.cos().abs() + (hf / wf) * rad.sin().abs())
                .max(rad.cos().abs() + (wf / hf) * rad.sin().abs());
            let z = compute_required_auto_crop_zoom(w, h, 0.0, 0.0, deg);
            assert!(
                z.is_finite() && z >= exact_min,
                "{w}x{h} rot={deg}deg: got zoom {z}, expected >= {exact_min:.6}"
            );
        }
    }

    // Non-finite shift/rotation components strictly treated as 0.0
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert_eq!(
            compute_required_auto_crop_zoom(1920, 1080, bad, bad, bad),
            1.0,
            "all non-finite inputs ({bad}) must return 1.0"
        );
        assert_eq!(
            compute_required_auto_crop_zoom(1920, 1080, 20.0, bad, bad),
            compute_required_auto_crop_zoom(1920, 1080, 20.0, 0.0, 0.0)
        );
    }

    // 2.2: Stabilization non-finite strength / max_zoom / samples / CameraLock / huge coords
    let shaky_samples: Vec<CameraMotionSampleSpec> = (0..40_u32)
        .map(|i| {
            let fi = f64::from(i);
            sample(
                i,
                fi * 33.333,
                fi * 0.8 + (fi * 1.9).sin() * 14.0 + (fi * 3.1).cos() * 6.0,
                fi * 0.3 + (fi * 2.2).cos() * 11.0,
                (fi * 1.7).sin() * 2.5,
            )
        })
        .collect();

    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let bad_strength = ClipStabilizationSpec {
            enabled: true,
            strength: bad,
            samples: shaky_samples.clone(),
            ..Default::default()
        };
        let plan_s = compute_stabilization_offsets(&bad_strength);
        assert_eq!(plan_s.applied_zoom, 1.0);
        assert!(plan_s.offsets.iter().all(|o| o.correction_x == 0.0
            && o.correction_y == 0.0
            && o.correction_rotation_deg == 0.0));

        let bad_zoom = ClipStabilizationSpec {
            enabled: true,
            strength: 80.0,
            max_zoom: bad,
            samples: shaky_samples.clone(),
            ..Default::default()
        };
        let plan_z = compute_stabilization_offsets(&bad_zoom);
        assert_eq!(
            plan_z.applied_zoom, 1.0,
            "non-finite max_zoom ({bad}) must fall back to 1.0"
        );
    }

    // NaN / Inf sample coordinates inside normal and CameraLock modes
    let mut dirty_samples = shaky_samples.clone();
    dirty_samples[5].x = f64::NAN;
    dirty_samples[12].y = f64::INFINITY;
    dirty_samples[18].rotation_deg = f64::NEG_INFINITY;
    dirty_samples[22].time_ms = f64::NAN;
    for mode in [
        StabilizationMode::Perspective,
        StabilizationMode::CameraLock,
    ] {
        let spec = ClipStabilizationSpec {
            enabled: true,
            mode,
            strength: 85.0,
            camera_lock: mode == StabilizationMode::CameraLock,
            samples: dirty_samples.clone(),
            ..Default::default()
        };
        let plan = compute_stabilization_offsets(&spec);
        assert!(
            plan.raw_variance.is_finite()
                && plan.stabilized_variance.is_finite()
                && plan.variance_reduction_percent.is_finite()
                && plan.required_zoom.is_finite()
                && plan.applied_zoom.is_finite()
                && plan.max_correction_x.is_finite()
                && plan.max_correction_y.is_finite()
                && plan.max_correction_rotation_deg.is_finite(),
            "dirty sample metrics must be finite for {mode:?}: {plan:?}"
        );
        for o in &plan.offsets {
            assert!(
                o.time_ms.is_finite()
                    && o.raw_x.is_finite()
                    && o.raw_y.is_finite()
                    && o.smooth_x.is_finite()
                    && o.smooth_y.is_finite()
                    && o.correction_x.is_finite()
                    && o.correction_y.is_finite()
                    && o.correction_rotation_deg.is_finite(),
                "dirty offset must be finite for {mode:?}: {o:?}"
            );
        }
    }

    // Extreme huge coordinates (1e308) must not produce Inf/NaN metrics
    let huge_spec = ClipStabilizationSpec {
        enabled: true,
        strength: 80.0,
        samples: vec![
            sample(0, 0.0, -1e308, 1e308, 0.0),
            sample(1, 33.0, 1e308, -1e308, 0.0),
            sample(2, 66.0, -1e308, 1e308, 0.0),
        ],
        ..Default::default()
    };
    let huge_plan = compute_stabilization_offsets(&huge_spec);
    assert!(
        huge_plan.raw_variance.is_finite()
            && huge_plan.stabilized_variance.is_finite()
            && huge_plan.variance_reduction_percent.is_finite()
            && huge_plan.max_correction_x.is_finite()
            && huge_plan.max_correction_y.is_finite()
            && huge_plan.required_zoom.is_finite()
            && huge_plan.applied_zoom.is_finite(),
        "huge coords plan must stay finite: {huge_plan:?}"
    );

    // Unsorted samples produce identical plan to sorted samples
    let mut unsorted = shaky_samples.clone();
    unsorted.reverse();
    let sorted_spec = ClipStabilizationSpec {
        enabled: true,
        strength: 85.0,
        max_zoom: 1.5,
        samples: shaky_samples.clone(),
        ..Default::default()
    };
    let unsorted_spec = ClipStabilizationSpec {
        samples: unsorted,
        ..sorted_spec.clone()
    };
    let sorted_plan = compute_stabilization_offsets(&sorted_spec);
    let unsorted_plan = compute_stabilization_offsets(&unsorted_spec);
    assert_eq!(unsorted_plan, sorted_plan);

    // Duplicate timestamps with reversed frame_index & leading negative time sort canonically
    let dup_ordered_spec = ClipStabilizationSpec {
        enabled: true,
        strength: 80.0,
        samples: vec![
            sample(0, 0.0, 0.0, 0.0, 0.0),
            sample(1, 100.0, 10.0, 0.0, 0.0),
            sample(2, 100.0, 30.0, 0.0, 0.0),
        ],
        ..Default::default()
    };
    let dup_reversed_spec = ClipStabilizationSpec {
        samples: vec![
            sample(0, 0.0, 0.0, 0.0, 0.0),
            sample(2, 100.0, 30.0, 0.0, 0.0),
            sample(1, 100.0, 10.0, 0.0, 0.0),
        ],
        ..dup_ordered_spec.clone()
    };
    assert_eq!(
        compute_stabilization_offsets(&dup_reversed_spec),
        compute_stabilization_offsets(&dup_ordered_spec)
    );
    let neg_time_plan = compute_stabilization_offsets(&ClipStabilizationSpec {
        enabled: true,
        strength: 80.0,
        samples: vec![
            sample(0, -10.0, 5.0, 0.0, 0.0),
            sample(1, 0.0, 10.0, 0.0, 0.0),
        ],
        ..Default::default()
    });
    assert!(neg_time_plan
        .offsets
        .iter()
        .all(|o| o.time_ms.is_finite() && o.time_ms >= 0.0));
    assert_eq!(neg_time_plan.offsets[0].frame_index, 1);

    // Quantitative jitter reduction (>= 50%) + exact correction sign + Translation separation
    for kernel in [
        StabilizationSmoothingKernel::Gaussian,
        StabilizationSmoothingKernel::MovingAverage,
    ] {
        let spec = ClipStabilizationSpec {
            enabled: true,
            mode: StabilizationMode::Perspective,
            smoothing_kernel: kernel,
            strength: 85.0,
            max_zoom: 1.5,
            samples: shaky_samples.clone(),
            ..Default::default()
        };
        let plan = compute_stabilization_offsets(&spec);
        assert!(
            plan.variance_reduction_percent >= 50.0,
            "{kernel:?} must reduce variance >= 50%, got {}",
            plan.variance_reduction_percent
        );
        assert!(plan.required_zoom >= plan.applied_zoom && plan.applied_zoom >= 1.0);
        for o in &plan.offsets {
            assert!((o.raw_x + o.correction_x - o.smooth_x).abs() < 1e-9);
            assert!((o.raw_y + o.correction_y - o.smooth_y).abs() < 1e-9);
            assert!(
                (o.raw_rotation_deg + o.correction_rotation_deg - o.smooth_rotation_deg).abs()
                    < 1e-9
            );
        }
    }

    let trans_spec = ClipStabilizationSpec {
        enabled: true,
        mode: StabilizationMode::Translation,
        strength: 85.0,
        max_zoom: 1.5,
        samples: shaky_samples.clone(),
        ..Default::default()
    };
    let trans_plan = compute_stabilization_offsets(&trans_spec);
    assert!(trans_plan
        .offsets
        .iter()
        .all(|o| o.correction_rotation_deg == 0.0));
    assert_eq!(trans_plan.max_correction_rotation_deg, 0.0);
    let trans_no_rot_zoom = compute_required_auto_crop_zoom(
        trans_spec.ref_width,
        trans_spec.ref_height,
        trans_plan.max_correction_x,
        trans_plan.max_correction_y,
        0.0,
    );
    assert!((trans_plan.required_zoom - trans_no_rot_zoom).abs() < 1e-4);

    // 2.3: Empty / single / zero-strength / bypassed + evaluate_stabilization_transform guards
    assert!(
        compute_stabilization_offsets(&ClipStabilizationSpec::default())
            .offsets
            .is_empty()
    );
    let single_plan = compute_stabilization_offsets(&ClipStabilizationSpec {
        enabled: true,
        samples: vec![sample(0, 0.0, 5.0, -3.0, 1.0)],
        ..Default::default()
    });
    assert_eq!(single_plan.offsets.len(), 1);
    assert_eq!(single_plan.applied_zoom, 1.0);

    let bad_base = ClipTransform {
        zoom: f64::NAN,
        pan_x: f64::INFINITY,
        pan_y: f64::NEG_INFINITY,
        rotation_deg: f64::NAN,
        ..Default::default()
    };
    let out_tf = evaluate_stabilization_transform(&bad_base, &unsorted_spec, 300.0);
    assert!(
        out_tf.zoom.is_finite()
            && out_tf.pan_x.is_finite()
            && out_tf.pan_y.is_finite()
            && out_tf.rotation_deg.is_finite(),
        "evaluate_stabilization_transform must sanitize non-finite base: {out_tf:?}"
    );
    let sorted_tf =
        evaluate_stabilization_transform(&ClipTransform::default(), &sorted_spec, 300.0);
    let unsorted_tf =
        evaluate_stabilization_transform(&ClipTransform::default(), &unsorted_spec, 300.0);
    assert_eq!(unsorted_tf, sorted_tf);

    // Shift clamping when max_zoom < required_zoom
    let capped_spec = ClipStabilizationSpec {
        enabled: true,
        strength: 100.0,
        auto_crop: true,
        max_zoom: 1.05,
        ref_width: 100,
        ref_height: 100,
        samples: vec![
            sample(0, 0.0, 0.0, 0.0, 0.0),
            sample(1, 33.0, 35.0, -30.0, 0.0),
            sample(2, 66.0, -35.0, 30.0, 0.0),
            sample(3, 99.0, 35.0, -30.0, 0.0),
        ],
        ..Default::default()
    };
    let capped_tf = evaluate_stabilization_transform(&ClipTransform::default(), &capped_spec, 33.0);
    let max_safe_norm =
        ((0.5 - 0.5 / capped_tf.zoom) * 100.0 - 0.5).max(0.0) / 100.0 * capped_tf.zoom;
    assert!(capped_tf.pan_x.abs() <= max_safe_norm + 1e-6);
    assert!(capped_tf.pan_y.abs() <= max_safe_norm + 1e-6);

    for bad_t in [-200.0, 50_000.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let tf = evaluate_stabilization_transform(&ClipTransform::default(), &sorted_spec, bad_t);
        assert!(
            tf.zoom.is_finite()
                && tf.pan_x.is_finite()
                && tf.pan_y.is_finite()
                && tf.rotation_deg.is_finite(),
            "evaluate_stabilization_transform({bad_t}) leaked non-finite value: {tf:?}"
        );
    }
}

#[test]
fn scenario_3_mosaic_red_blue_camera_motion_and_region_tracking() {
    // 3.1: Mosaic guards (0x0, short buf, overflow dims, non-positive region, non-finite)
    let rich = make_rich_rgba(64, 64, 0, 0, "rgb");
    let mut buf = rich.clone();
    let base_track = make_base_track(vec![pt(0, 0.0, 20.0, 20.0, 0.0, 0.0)]);
    apply_tracked_mosaic_blur_rgba(&mut buf, 0, 64, &base_track, 0.0);
    apply_tracked_mosaic_blur_rgba(&mut buf, 64, 0, &base_track, 0.0);
    apply_tracked_mosaic_blur_rgba(&mut buf, u32::MAX, 16, &base_track, 0.0);
    let mut short = vec![99_u8; 16];
    apply_tracked_mosaic_blur_rgba(&mut short, 64, 64, &base_track, 0.0);
    assert_eq!(short, vec![99_u8; 16]);
    let mut bad_region_track = base_track.clone();
    bad_region_track.region.width = 0.0;
    apply_tracked_mosaic_blur_rgba(&mut buf, 64, 64, &bad_region_track, 0.0);
    bad_region_track.region.width = 20.0;
    bad_region_track.region.height = -5.0;
    apply_tracked_mosaic_blur_rgba(&mut buf, 64, 64, &bad_region_track, 0.0);
    assert_eq!(
        buf, rich,
        "invalid mosaic params must leave buffer untouched"
    );

    // Normal mosaic (block >= 3) & box blur (block <= 2) mutate inside ROI and keep outside bit-exact
    let target_w = 128_usize;
    let target_h = 128_usize;
    let src_frame = make_rich_rgba(target_w, target_h, 0, 0, "rgb");
    for block_px in [8_u32, 2_u32] {
        let mut mosaic_track = make_base_track(vec![
            pt(99, f64::NAN, 0.0, 0.0, 0.0, 0.0), // invalid point at index 0!
            pt(1, 500.0, 70.0, 70.0, 40.0, 40.0), // later point
            pt(0, 0.0, 30.0, 30.0, 0.0, 0.0),     // earliest valid point (center 40,40)
        ]);
        mosaic_track.attachment.mosaic_block_px = block_px;
        mosaic_track.attachment.lock_x = true;
        mosaic_track.attachment.lock_y = true;
        let mut out = src_frame.clone();
        apply_tracked_mosaic_blur_rgba(
            &mut out,
            target_w as u32,
            target_h as u32,
            &mosaic_track,
            500.0,
        );
        let mut inside_changed = false;
        let mut outside_changed = false;
        for y in 0..target_h {
            for x in 0..target_w {
                let idx = (y * target_w + x) * 4;
                let changed = out[idx..idx + 4] != src_frame[idx..idx + 4];
                if (30..50).contains(&x) && (30..50).contains(&y) {
                    inside_changed |= changed;
                } else if !(26..54).contains(&x) || !(26..54).contains(&y) {
                    outside_changed |= changed;
                }
            }
        }
        assert!(
            inside_changed,
            "block_px={block_px}: ROI around (40,40) must change"
        );
        assert!(
            !outside_changed,
            "block_px={block_px}: outside ROI must remain bit-exact"
        );
    }

    // 3.2: Camera motion estimation on uniform, red-only, blue-only (pyramid w>=120, h>=80, X+Y)
    let flat0 = make_uniform_rgba(128, 96, [80, 90, 100, 255]);
    let flat_samples = estimate_camera_motion_across_rgba_frames(&[
        AnalysisRgbaFrame {
            width: 128,
            height: 96,
            time_ms: 0.0,
            rgba: &flat0,
        },
        AnalysisRgbaFrame {
            width: 128,
            height: 96,
            time_ms: 33.0,
            rgba: &flat0,
        },
    ]);
    assert_eq!(flat_samples.len(), 2);
    assert_eq!((flat_samples[1].x, flat_samples[1].y), (0.0, 0.0));

    for channel in ["red_only", "blue_only"] {
        let f0 = make_rich_rgba(160, 120, 0, 0, channel);
        let f1 = make_rich_rgba(160, 120, 6, -4, channel);
        let f2 = make_rich_rgba(160, 120, 12, -8, channel);
        let est = estimate_camera_motion_across_rgba_frames(&[
            AnalysisRgbaFrame {
                width: 160,
                height: 120,
                time_ms: f64::NAN,
                rgba: &f0,
            },
            AnalysisRgbaFrame {
                width: 160,
                height: 120,
                time_ms: f64::INFINITY,
                rgba: &f1,
            },
            AnalysisRgbaFrame {
                width: 160,
                height: 120,
                time_ms: -50.0,
                rgba: &f2,
            },
        ]);
        assert_eq!(est.len(), 3);
        for s in &est {
            assert!(s.time_ms.is_finite() && s.time_ms >= 0.0);
            assert!(s.x.is_finite() && s.y.is_finite());
        }
        assert!(
            (est[1].x - 6.0).abs() <= 1.5 && (est[1].y + 4.0).abs() <= 1.5,
            "{channel} f1 expected (6,-4), got ({}, {})",
            est[1].x,
            est[1].y
        );
        assert!(
            (est[2].x - 12.0).abs() <= 1.5 && (est[2].y + 8.0).abs() <= 1.5,
            "{channel} f2 expected (12,-8), got ({}, {})",
            est[2].x,
            est[2].y
        );
    }

    // Degenerate dimensions & resolution mismatch
    let tiny = make_uniform_rgba(8, 8, [10, 20, 30, 255]);
    assert_eq!(
        estimate_camera_motion_across_rgba_frames(&[
            AnalysisRgbaFrame {
                width: 8,
                height: 8,
                time_ms: 0.0,
                rgba: &tiny,
            },
            AnalysisRgbaFrame {
                width: 8,
                height: 8,
                time_ms: f64::NAN,
                rgba: &tiny,
            },
        ])[1]
            .time_ms,
        0.0
    );
    let zero_out = estimate_camera_motion_across_rgba_frames(&[AnalysisRgbaFrame {
        width: 0,
        height: 0,
        time_ms: 0.0,
        rgba: &[],
    }]);
    assert!(zero_out.is_empty());

    // Mid-sequence resolution mismatch does not panic or overwrite previous motion reference
    let res_f0 = make_rich_rgba(128, 96, 0, 0, "rgb");
    let res_small = make_rich_rgba(64, 48, 4, 0, "rgb");
    let res_f2 = make_rich_rgba(128, 96, 8, 0, "rgb");
    let res_est = estimate_camera_motion_across_rgba_frames(&[
        AnalysisRgbaFrame {
            width: 128,
            height: 96,
            time_ms: 0.0,
            rgba: &res_f0,
        },
        AnalysisRgbaFrame {
            width: 64,
            height: 48,
            time_ms: 33.0,
            rgba: &res_small,
        },
        AnalysisRgbaFrame {
            width: 128,
            height: 96,
            time_ms: 66.0,
            rgba: &res_f2,
        },
    ]);
    assert_eq!(res_est.len(), 3);
    assert_eq!((res_est[1].x, res_est[1].y), (0.0, 0.0));
    assert!(res_est[2].x.is_finite() && res_est[2].y.is_finite());

    // 3.3: Region tracking with coarse_step=2 (search_radius > 12), exact len, accuracy, out-of-frame ROI
    let tw = 160_usize;
    let th = 120_usize;
    let frame_bufs: Vec<Vec<u8>> = (0..5_usize)
        .map(|i| make_moving_target_frame(tw, th, 24 + i * 10, 40 + i * 4, 24, 24))
        .collect();
    let track_frames: Vec<AnalysisRgbaFrame<'_>> = frame_bufs
        .iter()
        .enumerate()
        .map(|(i, buf)| AnalysisRgbaFrame {
            width: tw as u32,
            height: th as u32,
            time_ms: i as f64 * 100.0,
            rgba: buf,
        })
        .collect();
    let init_roi = TrackingRegionSpec {
        x: 24.0,
        y: 40.0,
        width: 24.0,
        height: 24.0,
    };
    let tracked = track_region_across_rgba_frames(&track_frames, init_roi, 20);
    assert_eq!(tracked.len(), track_frames.len());
    for (i, p) in tracked.iter().enumerate() {
        let exp_dx = i as f64 * 10.0;
        let exp_dy = i as f64 * 4.0;
        assert_track_point_finite(p, &format!("tracked[{i}]"));
        assert!(!p.lost && p.confidence >= 0.8, "frame {i}: {p:?}");
        assert!(
            (p.dx - exp_dx).abs() <= 1.5 && (p.dy - exp_dy).abs() <= 1.5,
            "frame {i}: expected ({exp_dx},{exp_dy}), got ({},{})",
            p.dx,
            p.dy
        );
    }

    // Completely out-of-frame ROI (including f64 huge coords) returns empty Vec
    for bad_roi in [
        TrackingRegionSpec {
            x: 160.0,
            y: 20.0,
            width: 20.0,
            height: 20.0,
        },
        TrackingRegionSpec {
            x: -30.0,
            y: 20.0,
            width: 20.0,
            height: 20.0,
        },
        TrackingRegionSpec {
            x: 20.0,
            y: 120.0,
            width: 20.0,
            height: 20.0,
        },
        TrackingRegionSpec {
            x: 20.0,
            y: -25.0,
            width: 20.0,
            height: 20.0,
        },
        TrackingRegionSpec {
            x: 1e20,
            y: 20.0,
            width: 20.0,
            height: 20.0,
        },
    ] {
        assert!(
            track_region_across_rgba_frames(&track_frames, bad_roi, 16).is_empty(),
            "out-of-frame ROI {bad_roi:?} must return empty Vec"
        );
    }

    // Partially overlapping ROI clamps cleanly and tracks
    let partial_roi = TrackingRegionSpec {
        x: -10.0,
        y: 16.0,
        width: 30.0,
        height: 24.0,
    };
    let partial_pts = track_region_across_rgba_frames(&track_frames, partial_roi, 16);
    assert_eq!(partial_pts.len(), track_frames.len());
    assert!(partial_pts
        .iter()
        .all(|p| p.x.is_finite() && p.y.is_finite()));

    // Non-finite / negative frame.time_ms sanitized cleanly
    let dirty_time_frames = [
        AnalysisRgbaFrame {
            width: tw as u32,
            height: th as u32,
            time_ms: f64::NAN,
            rgba: &frame_bufs[0],
        },
        AnalysisRgbaFrame {
            width: tw as u32,
            height: th as u32,
            time_ms: f64::INFINITY,
            rgba: &frame_bufs[1],
        },
        AnalysisRgbaFrame {
            width: tw as u32,
            height: th as u32,
            time_ms: f64::NEG_INFINITY,
            rgba: &frame_bufs[2],
        },
    ];
    let dirty_pts = track_region_across_rgba_frames(&dirty_time_frames, init_roi, 16);
    assert_eq!(dirty_pts.len(), 3);
    assert!(dirty_pts
        .iter()
        .all(|p| p.time_ms.is_finite() && p.time_ms >= 0.0));

    // Uniform flat frames & tiny (<4px) frames stay finite without panic
    let uniform_tracked = track_region_across_rgba_frames(
        &[
            AnalysisRgbaFrame {
                width: 128,
                height: 96,
                time_ms: 0.0,
                rgba: &flat0,
            },
            AnalysisRgbaFrame {
                width: 128,
                height: 96,
                time_ms: 33.0,
                rgba: &flat0,
            },
        ],
        init_roi,
        12,
    );
    assert_eq!(uniform_tracked.len(), 2);
    for p in &uniform_tracked {
        assert_track_point_finite(p, "uniform_tracked");
    }
    let tiny3 = make_uniform_rgba(3, 3, [50, 50, 50, 255]);
    assert!(track_region_across_rgba_frames(
        &[AnalysisRgbaFrame {
            width: 3,
            height: 3,
            time_ms: 0.0,
            rgba: &tiny3,
        }],
        TrackingRegionSpec {
            x: 0.0,
            y: 0.0,
            width: 2.0,
            height: 2.0,
        },
        8
    )
    .is_empty());
}

#[test]
fn scenario_4_depth_camera_projection_parallax_and_dof_coc() {
    // 4.1: Empty / single / out-of-range pose sanitization + CubicBezier overshoot/NaN
    let bad_empty_cam = DepthCameraSpec {
        enabled: true,
        camera_position: [f64::NAN, f64::INFINITY, f64::NEG_INFINITY],
        camera_target: [f64::NAN, 0.0, 0.0],
        camera_fov_y_deg: 250.0,
        camera_roll_deg: f64::NAN,
        dof_focus_distance: f64::NAN,
        dof_focus_range: f64::NAN,
        dof_blur_radius: f64::NAN,
        ..Default::default()
    };
    let ev_empty = bad_empty_cam.evaluate_at_ms(0.0, &BTreeMap::new());
    assert_vec3_finite(ev_empty.position, "empty.pos");
    assert_vec3_finite(ev_empty.target, "empty.target");
    assert!(ev_empty.fov_y_deg >= MIN_FOV_Y_DEG && ev_empty.fov_y_deg <= MAX_FOV_Y_DEG);
    assert!(ev_empty.roll_deg.is_finite());
    assert!(
        ev_empty.focus_distance.is_finite()
            && (MIN_FOCUS_DISTANCE..=MAX_FOCUS_DISTANCE).contains(&ev_empty.focus_distance)
    );
    assert!(
        ev_empty.focus_range.is_finite()
            && (MIN_FOCUS_RANGE..=MAX_FOCUS_RANGE).contains(&ev_empty.focus_range)
    );
    assert!(
        ev_empty.blur_radius.is_finite() && (0.0..=MAX_BLUR_RADIUS).contains(&ev_empty.blur_radius)
    );

    let single_bad_kf = DepthCameraSpec {
        enabled: true,
        camera_keyframes: vec![DepthCameraKeyframe {
            time_ms: 500,
            position: [f64::NAN, 0.0, 5.0],
            target: [0.0, f64::INFINITY, 0.0],
            fov_y_deg: -10.0,
            roll_deg: f64::INFINITY,
            easing: EasingKind::Linear,
        }],
        ..Default::default()
    };
    for t in [0.0, 500.0, 1000.0] {
        let p = single_bad_kf.evaluate_camera_pose_at_ms(t);
        assert_vec3_finite(p.position, "single.pos");
        assert_vec3_finite(p.target, "single.target");
        assert!(p.fov_y_deg >= MIN_FOV_Y_DEG && p.fov_y_deg <= MAX_FOV_Y_DEG);
        assert!(p.roll_deg.is_finite());
    }

    // CubicBezier overshoot stays within [MIN_FOV_Y_DEG, MAX_FOV_Y_DEG]
    let overshoot_cam = DepthCameraSpec {
        enabled: true,
        camera_keyframes: vec![
            DepthCameraKeyframe {
                time_ms: 0,
                position: [0.0, 0.0, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 10.0,
                roll_deg: 0.0,
                easing: EasingKind::CubicBezier {
                    x1: 0.25,
                    y1: -2.0,
                    x2: 0.75,
                    y2: 3.0,
                },
            },
            DepthCameraKeyframe {
                time_ms: 1000,
                position: [0.0, 0.0, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 170.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
        ],
        focus_keyframes: vec![
            DepthFocusKeyframe {
                time_ms: 0,
                focus_distance: 4.0,
                focus_range: 1.0,
                blur_radius: 6.0,
                focus_target_clip_id: None,
                easing: EasingKind::CubicBezier {
                    x1: f64::NAN,
                    y1: 0.0,
                    x2: 1.0,
                    y2: f64::NAN,
                },
            },
            DepthFocusKeyframe {
                time_ms: 1000,
                focus_distance: 8.0,
                focus_range: 2.0,
                blur_radius: 10.0,
                focus_target_clip_id: None,
                easing: EasingKind::Linear,
            },
        ],
        ..Default::default()
    };
    for step in 0..=20 {
        let t = step as f64 * 50.0;
        let ev = overshoot_cam.evaluate_at_ms(t, &BTreeMap::new());
        assert!(
            ev.fov_y_deg.is_finite()
                && ev.fov_y_deg >= MIN_FOV_Y_DEG
                && ev.fov_y_deg <= MAX_FOV_Y_DEG,
            "overshoot FOV leaked at t={t}: {}",
            ev.fov_y_deg
        );
        assert!(
            ev.focus_distance.is_finite()
                && ev.focus_range.is_finite()
                && ev.blur_radius.is_finite(),
            "NaN CubicBezier focus leaked at t={t}: {ev:?}"
        );
    }

    // FollowClip & focus_target_clip_id reject behind-camera (<= DEPTH_CAMERA_NEAR) & NaN depths
    let mut bad_depths = BTreeMap::new();
    bad_depths.insert("clip_behind".to_string(), -2.0);
    bad_depths.insert("clip_near".to_string(), DEPTH_CAMERA_NEAR * 0.5);
    bad_depths.insert("clip_nan".to_string(), f64::NAN);
    for clip_id in ["clip_behind", "clip_near", "clip_nan"] {
        let cam = DepthCameraSpec {
            enabled: true,
            dof_focus_distance: 7.5,
            dof_focus_mode: DepthFocusMode::FollowClip,
            dof_focus_target_clip_id: Some(clip_id.to_string()),
            ..Default::default()
        };
        let ev = cam.evaluate_at_ms(0.0, &bad_depths);
        assert!(
            (ev.focus_distance - 7.5).abs() < 1e-9,
            "invalid depth for {clip_id} must fall back to 7.5, got {}",
            ev.focus_distance
        );
    }

    // Camera CubicBezier NaN control points + unsorted/duplicate/Hold keyframes + focus_target_clip_id
    let cam_nan_bezier = DepthCameraSpec {
        enabled: true,
        camera_keyframes: vec![
            DepthCameraKeyframe {
                time_ms: 1000,
                position: [10.0, 0.0, 5.0],
                target: [10.0, 0.0, 0.0],
                fov_y_deg: 60.0,
                roll_deg: 10.0,
                easing: EasingKind::Linear,
            },
            DepthCameraKeyframe {
                time_ms: 0,
                position: [0.0, 0.0, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 40.0,
                roll_deg: 0.0,
                easing: EasingKind::CubicBezier {
                    x1: f64::NAN,
                    y1: f64::INFINITY,
                    x2: 0.5,
                    y2: f64::NAN,
                },
            },
        ],
        focus_keyframes: vec![
            DepthFocusKeyframe {
                time_ms: 1000,
                focus_distance: 9.0,
                focus_range: 2.0,
                blur_radius: 12.0,
                focus_target_clip_id: Some("clip_behind".to_string()),
                easing: EasingKind::Linear,
            },
            DepthFocusKeyframe {
                time_ms: 0,
                focus_distance: 3.0,
                focus_range: 1.0,
                blur_radius: 4.0,
                focus_target_clip_id: Some("clip_nan".to_string()),
                easing: EasingKind::Hold,
            },
        ],
        ..Default::default()
    };
    let mid_ev = cam_nan_bezier.evaluate_at_ms(500.0, &bad_depths);
    assert_vec3_finite(mid_ev.position, "cam_nan_bezier.pos");
    assert_vec3_finite(mid_ev.target, "cam_nan_bezier.target");
    assert!(
        mid_ev.fov_y_deg.is_finite() && (MIN_FOV_Y_DEG..=MAX_FOV_Y_DEG).contains(&mid_ev.fov_y_deg)
    );
    assert!(mid_ev.roll_deg.is_finite());
    assert!(
        (mid_ev.focus_distance - 3.0).abs() < 1e-9,
        "Hold + bad clip depth must hold 3.0"
    );
    let end_ev = cam_nan_bezier.evaluate_at_ms(1000.0, &bad_depths);
    assert!(
        (end_ev.focus_distance - 9.0).abs() < 1e-9,
        "bad clip depth at end must fall back to 9.0"
    );

    // 4.2: DepthCameraBasis guards, orthonormal axes, default FOV on NaN, project_world_point & pixel_ray_world
    let bad_basis = DepthCameraBasis::from_pose(
        EvaluatedDepthCameraPose {
            position: [f64::NAN, 0.0, 5.0],
            target: [0.0, f64::INFINITY, 0.0],
            fov_y_deg: f64::NAN,
            roll_deg: f64::INFINITY,
        },
        0,
        0,
    );
    assert_orthonormal_basis(
        bad_basis.right,
        bad_basis.up,
        bad_basis.forward,
        "bad_basis",
    );
    let expected_tan = (DEFAULT_DEPTH_CAMERA_FOV_Y_DEG.to_radians() * 0.5).tan();
    assert!(
        (bad_basis.tan_half_fov_y - expected_tan).abs() < 1e-6,
        "NaN FOV must fall back to default 45deg tan ({expected_tan}), got {}",
        bad_basis.tan_half_fov_y
    );

    let std_basis = DepthCameraBasis::from_pose(
        EvaluatedDepthCameraPose {
            position: [0.0, 0.0, 5.0],
            target: [0.0, 0.0, 0.0],
            fov_y_deg: 45.0,
            roll_deg: 0.0,
        },
        1280,
        720,
    );
    for bad_pt in [
        [0.0, 0.0, 5.0],           // on camera
        [0.0, 0.0, 8.0],           // behind camera
        [f64::NAN, 0.0, 0.0],      // NaN
        [0.0, f64::INFINITY, 0.0], // Inf
    ] {
        assert_eq!(
            std_basis.project_world_point(bad_pt, 1280, 720),
            None,
            "project_world_point({bad_pt:?}) must return None"
        );
    }
    let far_cam_basis = DepthCameraBasis::from_pose(
        EvaluatedDepthCameraPose {
            position: [0.0, 0.0, f64::MAX],
            target: [0.0, 0.0, 0.0],
            fov_y_deg: 45.0,
            roll_deg: 0.0,
        },
        1280,
        720,
    );
    assert_eq!(
        far_cam_basis.project_world_point([0.0, 0.0, -f64::MAX], 1280, 720),
        None,
        "rel subtraction overflow to Inf must return None"
    );
    let wide_basis = DepthCameraBasis::from_pose(
        EvaluatedDepthCameraPose {
            position: [0.0, 0.0, 5.0],
            target: [0.0, 0.0, 0.0],
            fov_y_deg: 170.0,
            roll_deg: 0.0,
        },
        1280,
        720,
    );
    assert_eq!(
        wide_basis.project_world_point([1.0e308, 1.0e308, -1.0e308], 1280, 720),
        None,
        "z_cam * tan_half_fov_y overflow must return None"
    );
    for (px, py) in [
        (f64::NAN, 0.0),
        (0.0, f64::INFINITY),
        (f64::NEG_INFINITY, f64::NAN),
    ] {
        assert_vec3_finite(std_basis.pixel_ray_world(px, py, 1280, 720), "pixel_ray");
    }

    // 4.3: DepthPlaneGeometry guards + parallax & scale monotonicity
    let bad_geom = DepthPlaneGeometry::from_spec(
        &ClipDepthPlaneSpec {
            enabled: true,
            depth_z: f64::NAN,
            offset_x: 1e308,
            offset_y: f64::INFINITY,
            scale: f64::NAN,
            rotation_x_deg: f64::NAN,
            rotation_y_deg: f64::INFINITY,
            rotation_z_deg: f64::NEG_INFINITY,
            auto_scale_for_depth: true,
        },
        1280,
        720,
    );
    assert_vec3_finite(bad_geom.center, "bad_geom.center");
    assert_orthonormal_basis(
        bad_geom.axis_u,
        bad_geom.axis_v,
        bad_geom.normal,
        "bad_geom",
    );
    assert!(bad_geom.half_width.is_finite() && bad_geom.half_width > 0.0);
    assert!(bad_geom.half_height.is_finite() && bad_geom.half_height > 0.0);

    let ok_geom = DepthPlaneGeometry::from_spec(&ClipDepthPlaneSpec::subject(), 1280, 720);
    assert_eq!(
        ok_geom.intersect_ray([f64::NAN, 0.0, 5.0], [0.0, 0.0, -1.0]),
        None
    );
    assert_eq!(
        ok_geom.intersect_ray([0.0, 0.0, 5.0], [f64::NAN, 0.0, -1.0]),
        None
    );
    assert_eq!(
        ok_geom.intersect_ray([0.0, 0.0, 5.0], [1.0, 0.0, 0.0]), // parallel
        None
    );
    assert_eq!(ok_geom.projected_screen_bounds(&std_basis, 0, 0, 4), None);

    // Zero-size plane intersect_ray & partial NaN corner projected_screen_bounds
    let zero_geom = DepthPlaneGeometry {
        half_width: 0.0,
        half_height: 0.0,
        ..ok_geom
    };
    assert_eq!(
        zero_geom.intersect_ray([0.0, 0.0, 5.0], [0.0, 0.0, -1.0]),
        None
    );
    let nan_corner_geom = DepthPlaneGeometry {
        center: [f64::NAN, 0.0, 0.0],
        ..ok_geom
    };
    assert_eq!(
        nan_corner_geom.projected_screen_bounds(&std_basis, 1280, 720, 4),
        None
    );

    // Coincident camera position == target and extreme ±10_000° roll stay orthonormal
    for roll_deg in [-10_000.0_f64, 10_000.0_f64] {
        let extreme_basis = DepthCameraBasis::from_pose(
            EvaluatedDepthCameraPose {
                position: [1.0, 2.0, 3.0],
                target: [1.0, 2.0, 3.0],
                fov_y_deg: 45.0,
                roll_deg,
            },
            1280,
            720,
        );
        assert_orthonormal_basis(
            extreme_basis.right,
            extreme_basis.up,
            extreme_basis.forward,
            "extreme_basis",
        );
    }

    // Zero-size canvas with behind-camera corner must still return None
    let behind_geom =
        DepthPlaneGeometry::from_spec(&ClipDepthPlaneSpec::foreground(6.0), 1280, 720);
    assert_eq!(
        behind_geom.projected_screen_bounds(&std_basis, 0, 0, 4),
        None
    );

    // Parallax & perspective scale monotonicity across z = +2.0 (near), 0.0 (mid), -3.0 (far)
    let make_plane = |z: f64| {
        DepthPlaneGeometry::from_spec(
            &ClipDepthPlaneSpec {
                depth_z: z,
                auto_scale_for_depth: false,
                ..Default::default()
            },
            1280,
            720,
        )
    };
    let basis_left = DepthCameraBasis::from_pose(
        EvaluatedDepthCameraPose {
            position: [-0.8, 0.0, 5.0],
            target: [-0.8, 0.0, 0.0],
            fov_y_deg: 45.0,
            roll_deg: 0.0,
        },
        1280,
        720,
    );
    let basis_right = DepthCameraBasis::from_pose(
        EvaluatedDepthCameraPose {
            position: [0.8, 0.0, 5.0],
            target: [0.8, 0.0, 0.0],
            fov_y_deg: 45.0,
            roll_deg: 0.0,
        },
        1280,
        720,
    );
    let metrics = |z: f64| {
        let g = make_plane(z);
        let c = g.corners_world();
        let tl = std_basis.project_world_point(c[0], 1280, 720).unwrap();
        let tr = std_basis.project_world_point(c[1], 1280, 720).unwrap();
        let width_px = tr.0 - tl.0;
        let x_left = basis_left
            .project_world_point(g.center, 1280, 720)
            .unwrap()
            .0;
        let x_right = basis_right
            .project_world_point(g.center, 1280, 720)
            .unwrap()
            .0;
        (width_px, x_right - x_left)
    };
    let (w_near, dx_near) = metrics(2.0);
    let (w_mid, dx_mid) = metrics(0.0);
    let (w_far, dx_far) = metrics(-3.0);
    assert!(
        w_near > w_mid && w_mid > w_far,
        "size monotonicity: {w_near} > {w_mid} > {w_far}"
    );
    assert!(dx_near < 0.0 && dx_mid < 0.0 && dx_far < 0.0);
    assert!(
        dx_near.abs() > dx_mid.abs() && dx_mid.abs() > dx_far.abs(),
        "parallax monotonicity: |{dx_near}| > |{dx_mid}| > |{dx_far}|"
    );

    // 4.4: DOF CoC bounds, monotonicity, non-finite & extreme-diff guards, preview scale (>24) preserved
    assert_eq!(compute_depth_coc_px(5.0, 5.0, 1.0, 10.0), 0.0);
    assert_eq!(compute_depth_coc_px(5.49, 5.0, 1.0, 10.0), 0.0);
    let mut prev_coc = 0.0_f64;
    for d in [5.5, 6.0, 8.0, 15.0, 50.0, 500.0] {
        let coc = compute_depth_coc_px(d, 5.0, 1.0, 12.0);
        assert!(coc.is_finite() && (0.0..=12.0).contains(&coc));
        assert!(
            coc >= prev_coc,
            "CoC must be monotonic: d={d} coc={coc} < {prev_coc}"
        );
        prev_coc = coc;
    }
    assert!(compute_depth_coc_px(100.0, 5.0, 1.0, 48.0) > MAX_BLUR_RADIUS);

    for (d, fd, fr, br) in [
        (f64::NAN, 5.0, 1.0, 10.0),
        (10.0, f64::NAN, 1.0, 10.0),
        (10.0, f64::INFINITY, 1.0, 10.0),
        (10.0, f64::NEG_INFINITY, 1.0, 10.0),
        (10.0, 5.0, f64::NAN, 10.0),
        (10.0, 5.0, 1.0, f64::NAN),
        (10.0, 5.0, 1.0, f64::INFINITY),
        (-3.0, 5.0, 1.0, 10.0),
        (1.7e308, -1.7e308, 1.0, 10.0),
    ] {
        let coc = compute_depth_coc_px(d, fd, fr, br);
        assert!(
            coc.is_finite() && coc >= 0.0,
            "CoC({d}, {fd}, {fr}, {br}) returned non-finite/negative {coc}"
        );
        if br.is_finite() && br >= 0.0 {
            assert!(
                coc <= br,
                "CoC({d}, {fd}, {fr}, {br}) exceeded blur_radius: {coc}"
            );
        }
    }
    assert_eq!(compute_depth_coc_px(-3.0, 5.0, 1.0, 10.0), 0.0);
}
