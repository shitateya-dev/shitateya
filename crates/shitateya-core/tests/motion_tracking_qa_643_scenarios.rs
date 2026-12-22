//! 利用者シナリオ: 動体追尾モザイク・手ぶれ補正・動き解析の異常入力防御（Issue #643）
//!
//! 正本: `docs/system/scenarios/r4-r6-engines-qa-643.md` (シナリオ 2)

use shitateya_core::features::timeline::domain::motion_tracking::{
    apply_tracked_mosaic_blur_rgba, estimate_camera_motion_across_rgba_frames,
    evaluate_stabilization_transform, evaluate_track_pin_offset,
    evaluate_tracked_position_with_overrides, track_region_across_rgba_frames, AnalysisRgbaFrame,
    CameraMotionSampleSpec, ClipMotionTrackSpec, ClipStabilizationSpec, MotionTrackAttachmentSpec,
    MotionTrackManualOverrideSpec, MotionTrackOverrideMode, MotionTrackPinSpec, TrackPointSpec,
    TrackingFollowTargetKind, TrackingRegionSpec,
};
use shitateya_core::features::timeline::domain::ClipTransform;

fn make_track_with_override() -> ClipMotionTrackSpec {
    ClipMotionTrackSpec {
        enabled: true,
        region: TrackingRegionSpec {
            x: 20.0,
            y: 20.0,
            width: 24.0,
            height: 24.0,
        },
        ref_width: 128,
        ref_height: 128,
        points: vec![
            TrackPointSpec {
                frame_index: 0,
                time_ms: 0.0,
                x: 20.0,
                y: 20.0,
                center_x: 32.0,
                center_y: 32.0,
                dx: 0.0,
                dy: 0.0,
                confidence: 1.0,
                lost: false,
            },
            TrackPointSpec {
                frame_index: 1,
                time_ms: 1000.0,
                x: 68.0,
                y: 52.0,
                center_x: 80.0,
                center_y: 64.0,
                dx: 48.0,
                dy: 32.0,
                confidence: 1.0,
                lost: false,
            },
        ],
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
        manual_overrides: vec![MotionTrackManualOverrideSpec {
            id: "ov_1".to_string(),
            start_ms: 200.0,
            end_ms: 800.0,
            offset_x: 10.0,
            offset_y: -5.0,
            mode: MotionTrackOverrideMode::RelativeOffset,
            keyframes: Vec::new(),
            feather_ms: 100.0,
            enabled: true,
            label: "手動補正".to_string(),
        }],
    }
}

fn make_textured_rgba(w: usize, h: usize, shift_x: usize) -> Vec<u8> {
    let mut buf = vec![0_u8; w * h * 4];
    for y in 0..h {
        for x in 0..w {
            let sx = (x + shift_x) % w;
            let idx = (y * w + x) * 4;
            buf[idx] = ((sx * 7 + y * 3) % 256) as u8;
            buf[idx + 1] = ((sx * 5 + y * 11) % 256) as u8;
            buf[idx + 2] = ((sx * 13 + y * 2) % 256) as u8;
            buf[idx + 3] = 255;
        }
    }
    buf
}

#[test]
fn issue_643_non_finite_time_and_params_never_poison_or_expose_mosaic() {
    let track = make_track_with_override();
    let ov = &track.manual_overrides[0];

    for bad_time in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert_eq!(
            ov.evaluate_at(bad_time),
            None,
            "evaluate_at({bad_time}) must return None"
        );
        assert_eq!(
            evaluate_tracked_position_with_overrides(&track, bad_time),
            None,
            "evaluate_tracked_position_with_overrides({bad_time}) must return None"
        );
        let pin = MotionTrackPinSpec {
            source_clip_id: "src_1".to_string(),
            offset_x: 4.0,
            offset_y: 2.0,
            lock_x: false,
            lock_y: false,
        };
        assert_eq!(
            evaluate_track_pin_offset(&track, &pin, bad_time, 0),
            (0.0, 0.0),
            "evaluate_track_pin_offset({bad_time}) must return (0, 0)"
        );
    }

    // Stabilization transform ignores non-finite time.
    let stab = ClipStabilizationSpec {
        enabled: true,
        ref_width: 128,
        ref_height: 128,
        samples: vec![
            CameraMotionSampleSpec {
                frame_index: 0,
                time_ms: 0.0,
                x: 0.0,
                y: 0.0,
                rotation_deg: 0.0,
            },
            CameraMotionSampleSpec {
                frame_index: 1,
                time_ms: 500.0,
                x: 12.0,
                y: -8.0,
                rotation_deg: 1.5,
            },
        ],
        ..Default::default()
    };
    let base = ClipTransform::default();
    for bad_time in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert_eq!(
            evaluate_stabilization_transform(&base, &stab, bad_time),
            base,
            "stabilization transform must stay untouched on {bad_time}"
        );
    }

    // Mosaic must NOT paint at (0, 0) or shrink to 2px on NaN time / NaN scale_multiplier / NaN region.
    let original = make_textured_rgba(128, 128, 0);
    let mut img_bad_time = original.clone();
    apply_tracked_mosaic_blur_rgba(&mut img_bad_time, 128, 128, &track, f64::NAN);
    assert_eq!(
        img_bad_time, original,
        "mosaic must not mutate image when local_time_ms is NaN"
    );

    let mut track_nan_scale = track.clone();
    track_nan_scale.attachment.scale_multiplier = f64::NAN;
    let mut img_nan_scale = original.clone();
    apply_tracked_mosaic_blur_rgba(&mut img_nan_scale, 128, 128, &track_nan_scale, 500.0);
    assert_eq!(
        img_nan_scale, original,
        "mosaic must not shrink/mutate when scale_multiplier is NaN"
    );

    let mut track_nan_region = track.clone();
    track_nan_region.region.width = f64::NAN;
    let mut img_nan_region = original.clone();
    apply_tracked_mosaic_blur_rgba(&mut img_nan_region, 128, 128, &track_nan_region, 500.0);
    assert_eq!(
        img_nan_region, original,
        "mosaic must not mutate when region contains NaN"
    );

    // Recovery: normal time still applies override inside [200, 800] and stays untouched outside.
    let inside = evaluate_tracked_position_with_overrides(&track, 500.0).expect("inside");
    assert!((inside.dx - 34.0).abs() < 1e-6); // 24 (linear interp) + 10 (override)
    assert!((inside.dy - 11.0).abs() < 1e-6); // 16 (linear interp) - 5 (override)
    let outside = evaluate_tracked_position_with_overrides(&track, 100.0).expect("outside");
    assert!((outside.dx - 4.8).abs() < 1e-6);
    assert!((outside.dy - 3.2).abs() < 1e-6);
}

#[test]
fn issue_643_truncated_frames_and_invalid_region_never_panic_or_clamp_to_origin() {
    let valid_f0 = make_textured_rgba(64, 64, 0);
    let valid_f1 = make_textured_rgba(64, 64, 2);
    let valid_f2 = make_textured_rgba(64, 64, 4);
    let short_buf = vec![128_u8; 32]; // far smaller than 64*64*4

    let region = TrackingRegionSpec {
        x: 16.0,
        y: 16.0,
        width: 16.0,
        height: 16.0,
    };

    // 1. track_region_across_rgba_frames: non-finite / non-positive initial_region -> empty Vec.
    for bad_region in [
        TrackingRegionSpec {
            x: f64::NAN,
            ..region
        },
        TrackingRegionSpec {
            y: f64::INFINITY,
            ..region
        },
        TrackingRegionSpec {
            width: 0.0,
            ..region
        },
        TrackingRegionSpec {
            height: -5.0,
            ..region
        },
    ] {
        let frames = [AnalysisRgbaFrame {
            width: 64,
            height: 64,
            time_ms: 0.0,
            rgba: &valid_f0,
        }];
        let pts = track_region_across_rgba_frames(&frames, bad_region, 12);
        assert!(
            pts.is_empty(),
            "bad region {bad_region:?} must return empty points, got {pts:?}"
        );
    }

    // 2. track_region_across_rgba_frames: truncated first frame -> empty Vec (no panic).
    let truncated_first = [AnalysisRgbaFrame {
        width: 64,
        height: 64,
        time_ms: 0.0,
        rgba: &short_buf,
    }];
    assert!(track_region_across_rgba_frames(&truncated_first, region, 12).is_empty());

    // 3. track_region_across_rgba_frames: truncated middle frame skipped without panic; valid later frame tracked.
    let mixed_track_frames = [
        AnalysisRgbaFrame {
            width: 64,
            height: 64,
            time_ms: 0.0,
            rgba: &valid_f0,
        },
        AnalysisRgbaFrame {
            width: 64,
            height: 64,
            time_ms: 33.0,
            rgba: &short_buf,
        },
        AnalysisRgbaFrame {
            width: 64,
            height: 64,
            time_ms: 66.0,
            rgba: &valid_f2,
        },
    ];
    let pts = track_region_across_rgba_frames(&mixed_track_frames, region, 12);
    assert_eq!(pts.len(), 2, "truncated frame 1 should be skipped");
    assert_eq!(pts[0].frame_index, 0);
    assert_eq!(pts[1].frame_index, 2);

    // 4. estimate_camera_motion_across_rgba_frames: truncated first frame -> empty Vec (no panic).
    assert!(estimate_camera_motion_across_rgba_frames(&truncated_first).is_empty());

    // 5. estimate_camera_motion_across_rgba_frames: truncated middle frame keeps previous cum_x/cum_y
    //    AND does NOT overwrite prev_l0/prev_l1/prev_l2 so frame 3 still runs cleanly.
    let mixed_cam_frames = [
        AnalysisRgbaFrame {
            width: 128,
            height: 96,
            time_ms: 0.0,
            rgba: &make_textured_rgba(128, 96, 0),
        },
        AnalysisRgbaFrame {
            width: 128,
            height: 96,
            time_ms: 33.0,
            rgba: &make_textured_rgba(128, 96, 2),
        },
        AnalysisRgbaFrame {
            width: 128,
            height: 96,
            time_ms: 66.0,
            rgba: &short_buf,
        },
        AnalysisRgbaFrame {
            width: 128,
            height: 96,
            time_ms: 99.0,
            rgba: &make_textured_rgba(128, 96, 4),
        },
    ];
    let samples = estimate_camera_motion_across_rgba_frames(&mixed_cam_frames);
    assert_eq!(samples.len(), 4);
    assert_eq!(samples[2].x, samples[1].x);
    assert_eq!(samples[2].y, samples[1].y);
    assert!(samples[3].x.is_finite() && samples[3].y.is_finite());

    // Unused helper sanity (ensures valid_f1 keeps compiler quiet if used in follow-up).
    let _ = valid_f1.len();
}
