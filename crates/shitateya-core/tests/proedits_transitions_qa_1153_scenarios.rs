//! 利用者シナリオ: 精密編集・場面転換トランジションの境界・数値安全・整合保証（Issue #1153）。
//!
//! 正本: `docs/system/scenarios/proedits-transitions-qa-1153.md`

use shitateya_core::features::timeline::domain::pro_edits::{
    map_clip_output_to_source_sec, required_source_duration_ms, AdjustmentClip, AudioSplitEdit,
    SpeedRampSegment, SpeedRampSpec, StyledTransitionSpec, TransitionStyle,
};
use shitateya_core::features::timeline::domain::transitions::{
    angled_wipe_mask_alpha, ffmpeg_slide_in_x_expr, hex_to_colorbalance_deltas,
    plan_same_track_transitions, resolve_incoming_transition, slide_in_x_px, spin_angle_rad_at,
    whip_zoom_amount, whip_zoom_in_factor, whip_zoom_out_factor, ActiveLayerTransition,
    IncomingTransition, PreviewTransitionMode, StyledPreviewTransitionEffect,
    TrackClipTransitionInput,
};
use shitateya_core::features::timeline::domain::{
    ClipColorAdjustment, ClipTransform, EffectKind, EffectSpec, TimelineClip, TimelineError,
    TransitionKind, TransitionSpec,
};

fn make_clip(
    id: &str,
    name: &str,
    start_ms: u32,
    duration_ms: u32,
    source_in_ms: u32,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: format!("/virtual/{id}.mp4"),
        start_ms,
        duration_ms,
        source_in_ms,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        muted: false,
        fade_in_ms: 0,
        fade_out_ms: 0,
        fit_mode: None,
    }
}

#[test]
fn scenario_1_adjustment_and_audio_split_u32_overflow_and_window_consistency() {
    // 1. AdjustmentClip::validate rejects start_ms + duration_ms > u32::MAX
    let adj_max = AdjustmentClip::new("adj_max", "Overflow", u32::MAX, 1_000);
    assert!(
        matches!(adj_max.validate(), Err(TimelineError::InvalidSpec(_))),
        "start_ms=u32::MAX, duration_ms=1000 must be rejected"
    );
    let adj_over = AdjustmentClip::new("adj_over", "Overflow", u32::MAX - 10, 11);
    assert!(
        matches!(adj_over.validate(), Err(TimelineError::InvalidSpec(_))),
        "start_ms=u32::MAX-10, duration_ms=11 must be rejected"
    );

    // Exact boundary [u32::MAX - 10, u32::MAX) is valid and active for 10ms
    let adj_edge = AdjustmentClip::new("adj_edge", "Boundary", u32::MAX - 10, 10);
    assert!(adj_edge.validate().is_ok(), "exact u32::MAX end must pass");
    assert!(adj_edge.overlaps_time(u32::MAX - 1));
    assert!(!adj_edge.overlaps_time(u32::MAX));

    // 2. AudioSplitEdit::validate rejects detached overflow unconditionally
    for detached in [false, true] {
        let mut both_max = AudioSplitEdit::new("c1", 0, 0, detached);
        both_max.detached_start_ms = Some(u32::MAX);
        both_max.detached_duration_ms = Some(500);
        assert!(
            matches!(both_max.validate(), Err(TimelineError::InvalidSpec(_))),
            "detached={detached}: Some(u32::MAX)+Some(500) must be rejected"
        );

        let mut both_over = AudioSplitEdit::new("c1", 0, 0, detached);
        both_over.detached_start_ms = Some(u32::MAX - 10);
        both_over.detached_duration_ms = Some(11);
        assert!(
            matches!(both_over.validate(), Err(TimelineError::InvalidSpec(_))),
            "detached={detached}: Some(u32::MAX-10)+Some(11) must be rejected"
        );

        let mut start_max_only = AudioSplitEdit::new("c1", 0, 0, detached);
        start_max_only.detached_start_ms = Some(u32::MAX);
        start_max_only.detached_duration_ms = None;
        assert!(
            matches!(
                start_max_only.validate(),
                Err(TimelineError::InvalidSpec(_))
            ),
            "detached={detached}: Some(u32::MAX)+None must be rejected"
        );

        let mut exact_pair = AudioSplitEdit::new("c1", 0, 0, detached);
        exact_pair.detached_start_ms = Some(u32::MAX - 10);
        exact_pair.detached_duration_ms = Some(10);
        assert!(exact_pair.validate().is_ok());

        let mut exact_start_only = AudioSplitEdit::new("c1", 0, 0, detached);
        exact_start_only.detached_start_ms = Some(u32::MAX - 1);
        exact_start_only.detached_duration_ms = None;
        assert!(exact_start_only.validate().is_ok());
    }

    // 3. AudioSplitEdit::resolve_audio_window maintains start_ms + duration_ms == end_ms
    let clip_near_end = make_clip("c_near", "NearEnd", u32::MAX - 500, 3_000, 1_000);
    let plain_edit = AudioSplitEdit::new("c_near", 0, 0, false);
    let w_clip_over = plain_edit.resolve_audio_window(&clip_near_end);
    assert_eq!(w_clip_over.start_ms, u32::MAX - 500);
    assert_eq!(w_clip_over.end_ms, u32::MAX);
    assert_eq!(w_clip_over.duration_ms, 500);
    assert_eq!(
        w_clip_over.start_ms.checked_add(w_clip_over.duration_ms),
        Some(w_clip_over.end_ms)
    );

    let trail_over = AudioSplitEdit::new("c_near", 0, u32::MAX, false);
    let w_trail_over = trail_over.resolve_audio_window(&clip_near_end);
    assert_eq!(w_trail_over.start_ms, u32::MAX - 500);
    assert_eq!(w_trail_over.end_ms, u32::MAX);
    assert_eq!(w_trail_over.duration_ms, 500);
    assert_eq!(
        w_trail_over.start_ms.checked_add(w_trail_over.duration_ms),
        Some(w_trail_over.end_ms)
    );

    let mut det_over = AudioSplitEdit::new("c_near", 0, 0, true);
    det_over.detached_start_ms = Some(u32::MAX - 100);
    det_over.detached_duration_ms = Some(500);
    let w_det_over = det_over.resolve_audio_window(&clip_near_end);
    assert_eq!(w_det_over.start_ms, u32::MAX - 100);
    assert_eq!(w_det_over.end_ms, u32::MAX);
    assert_eq!(w_det_over.duration_ms, 100);

    // Unvalidated degenerate start_ms == u32::MAX does not silently shift backward
    let mut det_max = AudioSplitEdit::new("c_near", 0, 0, true);
    det_max.detached_start_ms = Some(u32::MAX);
    det_max.detached_duration_ms = Some(500);
    let w_det_max = det_max.resolve_audio_window(&clip_near_end);
    assert_eq!(w_det_max.start_ms, u32::MAX);
    assert_eq!(w_det_max.end_ms, u32::MAX);
    assert_eq!(w_det_max.duration_ms, 0);

    // Source offset: non-saturated and saturated cases
    let mut clip_2x = make_clip("c_2x", "Fast", 2_000, 3_000, 2_000);
    clip_2x.effects.push(EffectSpec {
        id: "fx_spd".to_string(),
        kind: EffectKind::Speed,
        enabled: true,
        intensity: 2.0,
        color_hex: None,
        secondary: None,
    });
    let w_normal = AudioSplitEdit::new("c_2x", 500, 300, false).resolve_audio_window(&clip_2x);
    assert_eq!(w_normal.source_in_ms, 1_000);

    let mut clip_sat = make_clip("c_sat", "Sat", u32::MAX / 4, 1_000, 10_000);
    clip_sat.effects.push(EffectSpec {
        id: "fx_8x".to_string(),
        kind: EffectKind::Speed,
        enabled: true,
        intensity: 8.0,
        color_hex: None,
        secondary: None,
    });
    let w_sat =
        AudioSplitEdit::new("c_sat", u32::MAX / 4, 0, false).resolve_audio_window(&clip_sat);
    assert_eq!(w_sat.source_in_ms, 0);
}

#[test]
fn scenario_2_speed_ramp_invalid_segments_normalization_and_sign_safety() {
    // 1. Zero-length and inverted SpeedRampSegment consume 0ms of source media
    let zero_seg = SpeedRampSegment::new(1_000, 1_000, 2.0);
    assert_eq!(zero_seg.source_duration_ms(), 0);
    let inv_seg = SpeedRampSegment::new(2_000, 1_000, 4.0);
    assert_eq!(inv_seg.source_duration_ms(), 0);

    // Valid segments remain unchanged (including NaN -> 1.0x)
    assert_eq!(
        SpeedRampSegment::new(0, 1_000, 2.0).source_duration_ms(),
        2_000
    );
    assert_eq!(
        SpeedRampSegment::new(0, 1_000, f64::NAN).source_duration_ms(),
        1_000
    );
    assert_eq!(SpeedRampSegment::new(0, 1, 0.1).source_duration_ms(), 1);

    // 2. resolved_segments_for_output skips invalid segments before emitting gap fill
    let mixed = SpeedRampSpec {
        clip_id: "c_mix".to_string(),
        segments: vec![
            SpeedRampSegment::new(1_000, 500, 2.0),
            SpeedRampSegment::new(1_000, 1_000, 3.0),
            SpeedRampSegment::new(1_200, 2_000, 2.0),
        ],
    };
    let resolved_mixed = mixed.resolved_segments_for_output(2_000);
    assert_eq!(
        resolved_mixed.len(),
        2,
        "invalid segments must not split 1.0x gap: {resolved_mixed:?}"
    );
    assert_eq!(resolved_mixed[0].out_start_ms, 0);
    assert_eq!(resolved_mixed[0].out_end_ms, 1_200);
    assert_eq!(resolved_mixed[0].speed, 1.0);
    assert_eq!(resolved_mixed[1].out_start_ms, 1_200);
    assert_eq!(resolved_mixed[1].out_end_ms, 2_000);
    assert_eq!(resolved_mixed[1].speed, 2.0);

    // Only invalid segment collapses into a single [0..1000 @ 1.0x] segment
    let only_invalid = SpeedRampSpec {
        clip_id: "c_inv".to_string(),
        segments: vec![SpeedRampSegment::new(500, 400, 2.0)],
    };
    let resolved_inv = only_invalid.resolved_segments_for_output(1_000);
    assert_eq!(
        resolved_inv.len(),
        1,
        "only invalid segment must produce single 1.0x fill: {resolved_inv:?}"
    );
    assert_eq!(resolved_inv[0].out_start_ms, 0);
    assert_eq!(resolved_inv[0].out_end_ms, 1_000);
    assert_eq!(resolved_inv[0].speed, 1.0);

    // Non-regression: total_source_duration_for_output_ms saturates cleanly to u32::MAX
    let extreme_fast = SpeedRampSpec {
        clip_id: "c_fast".to_string(),
        segments: vec![SpeedRampSegment::new(0, u32::MAX, 8.0)],
    };
    assert_eq!(
        extreme_fast.total_source_duration_for_output_ms(u32::MAX),
        u32::MAX
    );

    // Non-regression: required_source_duration_ms keeps existing 100ms floor contract
    assert_eq!(required_source_duration_ms(0, 1.0, None), 100);

    // 3. Non-regression: map_clip_output_to_source_sec(-0.0) returns +0.0
    let zero_src_clip = make_clip("c_zero", "Zero", 0, 1_000, 0);
    let mapped = map_clip_output_to_source_sec(&zero_src_clip, None, -0.0);
    assert_eq!(mapped, 0.0);
    assert!(!mapped.is_sign_negative());
}

#[test]
fn scenario_3_transitions_overflow_negative_zero_blank_expr_and_hex_prefix() {
    // 1. slide_in_x_px handles extreme spans across 5 points without NaN/Inf
    for (p, expected) in [
        (0.0, 1e308),
        (0.25, 5e307),
        (0.5, 0.0),
        (0.75, -5e307),
        (1.0, -1e308),
    ] {
        let got = slide_in_x_px(1e308, -1e308, p);
        assert!(got.is_finite(), "p={p}: expected finite, got {got}");
        if expected == 0.0 {
            assert_eq!(got, 0.0);
            assert!(!got.is_sign_negative());
        } else {
            let rel_err = ((got - expected) / expected).abs();
            assert!(
                rel_err < 1e-12,
                "p={p}: expected {expected}, got {got} (rel_err={rel_err})"
            );
        }
    }
    // Normal interpolation parity
    assert!((slide_in_x_px(1920.0, 120.0, 0.5) - 1020.0).abs() < 1e-9);

    // 2. angled_wipe_mask_alpha does not invert far-revealed pixels on div/add overflow
    for (x, y, angle_deg) in [
        (-1e308, 0.0, 0.0),
        (-2e307, 0.0, 0.0),
        (-f64::MAX, -f64::MAX, 45.0),
    ] {
        let a = angled_wipe_mask_alpha(x, y, 1.0, 1.0, angle_deg, 0.5);
        assert_eq!(
            a, 1.0,
            "far-revealed ({x}, {y}, angle={angle_deg}) must be opaque 1.0, got {a}"
        );
    }
    for (x, y, angle_deg) in [(1e308, 0.0, 0.0), (f64::MAX, f64::MAX, 45.0)] {
        let a = angled_wipe_mask_alpha(x, y, 1.0, 1.0, angle_deg, 0.5);
        assert_eq!(
            a, 0.0,
            "far-unreached ({x}, {y}, angle={angle_deg}) must be transparent 0.0, got {a}"
        );
    }
    // Normal feather monotonicity
    let a_left = angled_wipe_mask_alpha(10.0, 50.0, 100.0, 100.0, 0.0, 0.5);
    let a_mid = angled_wipe_mask_alpha(50.0, 50.0, 100.0, 100.0, 0.0, 0.5);
    let a_right = angled_wipe_mask_alpha(90.0, 50.0, 100.0, 100.0, 0.0, 0.5);
    assert!(a_left >= a_mid && a_mid >= a_right);

    // 3. -0.0 / -0.0001 normalization and blank base_x_expr fallback
    let sx_zero = slide_in_x_px(-0.0, -0.0, -0.0);
    assert_eq!(sx_zero, 0.0);
    assert!(!sx_zero.is_sign_negative());

    let spin_zero = spin_angle_rad_at(0, 500, -0.0);
    assert_eq!(spin_zero, 0.0);
    assert!(!spin_zero.is_sign_negative());

    let (rs, gs, bs) = hex_to_colorbalance_deltas("#808080", -0.0);
    for ch in [rs, gs, bs] {
        assert_eq!(ch, 0.0);
        assert!(!ch.is_sign_negative(), "channel must be +0.0, got {ch:?}");
    }

    let fx_neg_zero = StyledPreviewTransitionEffect::GlitchRgb {
        shift_x: 4,
        shift_y: 1,
        fade_alpha: -0.0,
    };
    let fa = fx_neg_zero.fade_alpha();
    assert_eq!(fa, 0.0);
    assert!(!fa.is_sign_negative());

    for near_zero in [-0.0, -0.0001] {
        let expr = ffmpeg_slide_in_x_expr("0", near_zero, 500);
        assert!(
            !expr.contains("t--0.000") && expr.contains("t-0.000"),
            "start_sec={near_zero} produced bad expr: {expr}"
        );
    }

    let blank_expr = ffmpeg_slide_in_x_expr("   ", 1.0, 500);
    assert!(
        !blank_expr.contains("W-()"),
        "blank base_x_expr produced malformed expr: {blank_expr}"
    );
    assert!(blank_expr.contains("W-(0)"));

    // 4. Multiple '#' prefix rejected consistently with validate_hex_color
    for bad_hex in ["##ff0000", "# #ff0000", "###00ff00"] {
        let spec = StyledTransitionSpec {
            clip_id: "c_hex".to_string(),
            style: TransitionStyle::LightLeak,
            duration_ms: 400,
            intensity: 1.0,
            color_hex: Some(bad_hex.to_string()),
            angle_deg: None,
        };
        let resolved = resolve_incoming_transition(1_000, None, Some(&spec)).expect("resolved");
        match resolved {
            IncomingTransition::LightLeak { color_hex, .. } => {
                assert_eq!(
                    color_hex, "#ffb347",
                    "malformed hex {bad_hex:?} must fall back to default"
                );
            }
            other => panic!("unexpected variant: {other:?}"),
        }
    }

    // Valid hex colors (with or without single '#') stay accepted
    for ok_hex in ["#ff0000", " ff0000 "] {
        let spec = StyledTransitionSpec {
            clip_id: "c_hex_ok".to_string(),
            style: TransitionStyle::LightLeak,
            duration_ms: 400,
            intensity: 1.0,
            color_hex: Some(ok_hex.to_string()),
            angle_deg: None,
        };
        let resolved = resolve_incoming_transition(1_000, None, Some(&spec)).expect("resolved");
        match resolved {
            IncomingTransition::LightLeak { color_hex, .. } => {
                assert_eq!(color_hex, "#ff0000");
            }
            other => panic!("unexpected variant: {other:?}"),
        }
    }
}

#[test]
fn scenario_4_whip_zoom_extreme_fps_and_transition_pair_id_guards() {
    // 1. Whip zoom uses u64 frame math under extreme fps
    let amt = whip_zoom_amount(1.0);
    let zin_10 = whip_zoom_in_factor(1_000, 10_000, u32::MAX, 1.0);
    let expected_zin_10 = 1.0 + amt * 0.2_f64 * 0.2_f64;
    assert!(
        (zin_10 - expected_zin_10).abs() < 1e-6,
        "whip_zoom_in_factor(10%) expected ~{expected_zin_10}, got {zin_10}"
    );

    let zin_peak = whip_zoom_in_factor(5_000, 10_000, u32::MAX, 1.0);
    let expected_peak = 1.0 + amt;
    assert!(
        (zin_peak - expected_peak).abs() < 1e-6,
        "whip_zoom_in_factor(peak) expected ~{expected_peak}, got {zin_peak}"
    );

    let zout_10 = whip_zoom_out_factor(1_000, 10_000, u32::MAX, 1.0);
    let expected_zout_10 = 1.0 + amt * 0.9_f64 * 0.9_f64;
    assert!(
        (zout_10 - expected_zout_10).abs() < 1e-6,
        "whip_zoom_out_factor(10%) expected ~{expected_zout_10}, got {zout_10}"
    );

    assert_eq!(whip_zoom_in_factor(u32::MAX, u32::MAX, u32::MAX, 1.0), 1.0);
    assert_eq!(whip_zoom_out_factor(u32::MAX, u32::MAX, u32::MAX, 1.0), 1.0);

    // 2. plan_same_track_transitions skips blank IDs and duplicate/self transitions
    let cross = TransitionSpec {
        kind: TransitionKind::CrossDissolve,
        duration_ms: 400,
    };

    let blank_and_self = plan_same_track_transitions(&[
        TrackClipTransitionInput {
            track_id: "   ",
            clip_id: "c_blank_tr",
            start_ms: 0,
            duration_ms: 1_000,
            transition_in: None,
            styled_transition_in: None,
        },
        TrackClipTransitionInput {
            track_id: "   ",
            clip_id: "c_blank_tr2",
            start_ms: 1_000,
            duration_ms: 1_000,
            transition_in: Some(&cross),
            styled_transition_in: None,
        },
        TrackClipTransitionInput {
            track_id: "v1",
            clip_id: "   ",
            start_ms: 0,
            duration_ms: 1_000,
            transition_in: None,
            styled_transition_in: None,
        },
        TrackClipTransitionInput {
            track_id: "v1",
            clip_id: "c1",
            start_ms: 0,
            duration_ms: 1_000,
            transition_in: None,
            styled_transition_in: None,
        },
        TrackClipTransitionInput {
            track_id: "v1",
            clip_id: "c1",
            start_ms: 1_000,
            duration_ms: 1_000,
            transition_in: Some(&cross),
            styled_transition_in: None,
        },
        TrackClipTransitionInput {
            track_id: "v1",
            clip_id: " c1 ",
            start_ms: 2_000,
            duration_ms: 1_000,
            transition_in: Some(&cross),
            styled_transition_in: None,
        },
    ]);
    assert!(
        blank_and_self.is_empty(),
        "blank and self-transition pairs must be skipped: {blank_and_self:?}"
    );

    // When another clip sits between duplicate IDs, incoming picks the distinct clip
    let dup_with_middle = plan_same_track_transitions(&[
        TrackClipTransitionInput {
            track_id: "v1",
            clip_id: "c1",
            start_ms: 0,
            duration_ms: 1_000,
            transition_in: None,
            styled_transition_in: None,
        },
        TrackClipTransitionInput {
            track_id: "v1",
            clip_id: "c2",
            start_ms: 200,
            duration_ms: 1_000,
            transition_in: None,
            styled_transition_in: None,
        },
        TrackClipTransitionInput {
            track_id: "v1",
            clip_id: "c1",
            start_ms: 1_000,
            duration_ms: 1_000,
            transition_in: Some(&cross),
            styled_transition_in: None,
        },
    ]);
    assert_eq!(dup_with_middle.len(), 1);
    assert_eq!(dup_with_middle[0].outgoing_clip_id, "c2");
    assert_eq!(dup_with_middle[0].incoming_clip_id, "c1");

    // Non-regression: incoming.start_ms == u32::MAX is skipped cleanly
    let max_start = plan_same_track_transitions(&[
        TrackClipTransitionInput {
            track_id: "v1",
            clip_id: "c_prev",
            start_ms: u32::MAX - 1_000,
            duration_ms: 1_000,
            transition_in: None,
            styled_transition_in: None,
        },
        TrackClipTransitionInput {
            track_id: "v1",
            clip_id: "c_max",
            start_ms: u32::MAX,
            duration_ms: 1_000,
            transition_in: Some(&cross),
            styled_transition_in: None,
        },
    ]);
    assert!(max_start.is_empty());
}

#[test]
fn scenario_5_serde_roundtrip_backward_compatibility() {
    let styled = StyledTransitionSpec::new("c1", TransitionStyle::AngledWipe, 500);
    let styled_json = serde_json::to_string(&styled).expect("serialize StyledTransitionSpec");
    let styled_back: StyledTransitionSpec =
        serde_json::from_str(&styled_json).expect("deserialize StyledTransitionSpec");
    assert_eq!(styled, styled_back);

    let adj = AdjustmentClip::new("adj1", "Grade", 100, 1_000);
    let adj_json = serde_json::to_string(&adj).expect("serialize AdjustmentClip");
    let adj_back: AdjustmentClip =
        serde_json::from_str(&adj_json).expect("deserialize AdjustmentClip");
    assert_eq!(adj, adj_back);

    let split = AudioSplitEdit::new("c1", 200, 300, false);
    let split_json = serde_json::to_string(&split).expect("serialize AudioSplitEdit");
    let split_back: AudioSplitEdit =
        serde_json::from_str(&split_json).expect("deserialize AudioSplitEdit");
    assert_eq!(split, split_back);

    let ramp = SpeedRampSpec::new("c1", vec![SpeedRampSegment::new(0, 1_000, 1.5)]);
    let ramp_json = serde_json::to_string(&ramp).expect("serialize SpeedRampSpec");
    let ramp_back: SpeedRampSpec =
        serde_json::from_str(&ramp_json).expect("deserialize SpeedRampSpec");
    assert_eq!(ramp, ramp_back);

    let active = ActiveLayerTransition {
        blend_with_previous: true,
        mode: PreviewTransitionMode::CrossDissolve,
        progress: 0.5,
        dip_color_hex: None,
        blur_sigma: 0.0,
        wipe_angle_deg: 0.0,
        styled_effect: None,
    };
    let active_json = serde_json::to_string(&active).expect("serialize ActiveLayerTransition");
    let active_back: ActiveLayerTransition =
        serde_json::from_str(&active_json).expect("deserialize ActiveLayerTransition");
    assert_eq!(active, active_back);
}
