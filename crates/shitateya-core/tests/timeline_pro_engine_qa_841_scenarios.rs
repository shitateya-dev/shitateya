//! 利用者シナリオ: 高度編集・場面切替・描き進み線・自動編集取消の異常入力防御と整合保証（Issue #841）。
//!
//! 正本: `docs/system/scenarios/timeline-pro-engine-qa-841.md`

use std::collections::BTreeMap;

use shitateya_core::features::timeline::domain::compound::CompoundClipDefinition;
use shitateya_core::features::timeline::domain::idempotent_tx::{
    compute_clip_state_hash, execute_idempotent_transaction, undo_edit_transaction,
    EditTransactionStatus, EditTransactionStep, ExecuteIdempotentTransactionRequest,
    MAX_EDIT_TRANSACTION_RECORDS,
};
use shitateya_core::features::timeline::domain::pro_edits::{
    map_clip_output_to_source_ms, map_clip_output_to_source_sec, speed_ramp_segments_for_output,
    vignette_angle_for_intensity, AdjustmentClip, AdjustmentPlacement, AudioSplitEdit,
    SpeedKeyframe, SpeedRampSegment, SpeedRampSpec, StyledTransitionSpec, TransitionStyle,
    MAX_SPEED_MULTIPLIER,
};
use shitateya_core::features::timeline::domain::transitions::{
    angled_wipe_mask_alpha, dip_to_color_channel, ffmpeg_angled_wipe_alpha_expr,
    ffmpeg_slide_in_x_expr, film_burn_grain_strength, glitch_rgb_shifts,
    hex_to_colorbalance_deltas, plan_same_track_transitions, resolve_incoming_transition,
    slide_in_x_px, spin_angle_rad_at, styled_motion_blur_sigma,
    styled_transition_fade_duration_sec, whip_zoom_amount, whip_zoom_in_factor,
    whip_zoom_out_factor, IncomingTransition, StyledPreviewTransitionEffect,
    TrackClipTransitionInput,
};
use shitateya_core::features::timeline::domain::trim_path::{
    evaluate_trim_path_at_frame_rational, parse_trim_path_hex_rgba, TrimPathAnchor,
    TrimPathMarkerSpec, TrimPathOverlay,
};
use shitateya_core::features::timeline::domain::{
    ClipColorAdjustment, ClipTransform, EasingKind, EffectKind, EffectSpec, RationalFps,
    TimelineClip, TimelineError, TimelineSequence, TransitionKind, TransitionSpec,
};

fn make_clip(id: &str, name: &str, start_ms: u32, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: format!("/virtual/{id}.mp4"),
        start_ms,
        duration_ms,
        source_in_ms: 1_000,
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

fn make_overlay() -> TrimPathOverlay {
    TrimPathOverlay {
        id: "tp_841".to_string(),
        name: "QA 描き進み線".to_string(),
        enabled: true,
        start_ms: 0,
        duration_ms: 2_000,
        draw_duration_ms: None,
        trim_start_pct: 0.0,
        trim_end_pct: 1.0,
        easing: EasingKind::Linear,
        anchors: vec![
            TrimPathAnchor::corner(0.1, 0.5),
            TrimPathAnchor::corner(0.9, 0.5),
        ],
        closed: false,
        stroke_color_hex: "#38bdf8".to_string(),
        stroke_width_px: 8.0,
        line_cap: Default::default(),
        line_join: Default::default(),
        opacity: 1.0,
        dashed: false,
        dash_length_px: 18.0,
        dash_gap_px: 12.0,
        marker: TrimPathMarkerSpec::default(),
    }
}

fn assert_styled_effect_finite(effect: &StyledPreviewTransitionEffect) {
    assert!(effect.fade_alpha().is_finite());
    assert!((0.0..=1.0).contains(&effect.fade_alpha()));
    match effect {
        StyledPreviewTransitionEffect::WhipZoom {
            zoom,
            blur_sigma,
            fade_alpha,
        } => {
            assert!(zoom.is_finite() && blur_sigma.is_finite() && fade_alpha.is_finite());
        }
        StyledPreviewTransitionEffect::Spin {
            rotation_rad,
            blur_sigma,
            fade_alpha,
        } => {
            assert!(rotation_rad.is_finite() && blur_sigma.is_finite() && fade_alpha.is_finite());
        }
        StyledPreviewTransitionEffect::LightLeak {
            brightness,
            saturation,
            colorbalance_rs,
            colorbalance_gs,
            colorbalance_bs,
            colorbalance_rh,
            bloom_blur_sigma,
            fade_alpha,
        } => {
            for v in [
                *brightness,
                *saturation,
                *colorbalance_rs,
                *colorbalance_gs,
                *colorbalance_bs,
                *colorbalance_rh,
                *bloom_blur_sigma,
                *fade_alpha,
            ] {
                assert!(v.is_finite(), "LightLeak field was non-finite: {v}");
            }
        }
        StyledPreviewTransitionEffect::GlitchRgb { fade_alpha, .. } => {
            assert!(fade_alpha.is_finite());
        }
        StyledPreviewTransitionEffect::FilmBurn {
            brightness,
            contrast,
            saturation,
            colorbalance_rs,
            colorbalance_gs,
            colorbalance_bs,
            colorbalance_rh,
            vignette_angle,
            fade_alpha,
            ..
        } => {
            for v in [
                *brightness,
                *contrast,
                *saturation,
                *colorbalance_rs,
                *colorbalance_gs,
                *colorbalance_bs,
                *colorbalance_rh,
                *vignette_angle,
                *fade_alpha,
            ] {
                assert!(v.is_finite(), "FilmBurn field was non-finite: {v}");
            }
        }
    }
}

#[test]
fn scenario_1_pro_edits_nonfinite_guards_and_monotonic_segments() {
    // 1. vignette_angle_for_intensity
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert_eq!(vignette_angle_for_intensity(bad), 0.0);
    }
    let v0 = vignette_angle_for_intensity(0.0);
    let v5 = vignette_angle_for_intensity(0.5);
    let v1 = vignette_angle_for_intensity(1.0);
    assert!(v0.is_finite() && v5.is_finite() && v1.is_finite());
    assert!(v0 <= v5 && v5 <= v1);

    // 2. AudioSplitEdit::resolve_audio_window with NaN speed effect
    let mut clip = make_clip("c_jl", "JL", 2_000, 3_000);
    clip.source_in_ms = 1_500;
    clip.effects.push(EffectSpec {
        id: "fx_nan_spd".to_string(),
        kind: EffectKind::Speed,
        enabled: true,
        intensity: f64::NAN,
        color_hex: None,
        secondary: None,
    });
    let edit = AudioSplitEdit::new("c_jl", 500, 300, false);
    let win = edit.resolve_audio_window(&clip);
    assert_eq!(win.start_ms, 1_500);
    assert_eq!(win.duration_ms, 3_800);
    assert_eq!(
        win.source_in_ms, 1_000,
        "NaN speed must fall back to 1.0x, not 0.0x"
    );
    assert_eq!(win.end_ms, 5_300);

    // Normal J/L cut remains unchanged
    let mut normal_clip = make_clip("c_norm", "Norm", 2_000, 3_000);
    normal_clip.source_in_ms = 2_000;
    normal_clip.effects.push(EffectSpec {
        id: "fx_2x".to_string(),
        kind: EffectKind::Speed,
        enabled: true,
        intensity: 2.0,
        color_hex: None,
        secondary: None,
    });
    let normal_win = edit.resolve_audio_window(&normal_clip);
    assert_eq!(normal_win.source_in_ms, 1_000);

    // 3. SpeedRampSpec::from_keyframes rejects invalid speeds (including tiny span 0->1ms)
    for bad_speed in [
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        0.0,
        -2.0,
        MAX_SPEED_MULTIPLIER + 0.5,
    ] {
        let res = SpeedRampSpec::from_keyframes(
            "c_ramp",
            &[
                SpeedKeyframe {
                    time_ms: 0,
                    speed: bad_speed,
                },
                SpeedKeyframe {
                    time_ms: 1,
                    speed: 1.0,
                },
            ],
            4,
        );
        assert!(
            matches!(res, Err(TimelineError::InvalidSpec(_))),
            "expected InvalidSpec for bad speed {bad_speed:?}, got {res:?}"
        );
    }

    // 4. Unvalidated SpeedRampSegment / SpeedRampSpec NaN & overlap/inverted handling
    let nan_seg = SpeedRampSegment::new(0, 1_000, f64::NAN);
    assert_eq!(nan_seg.source_duration_ms(), 1_000);

    let unvalidated_nan = SpeedRampSpec {
        clip_id: "c_ramp".to_string(),
        segments: vec![
            SpeedRampSegment::new(0, 1_000, f64::NAN),
            SpeedRampSegment::new(1_000, 2_000, 2.0),
        ],
    };
    assert!(unvalidated_nan.speed_at_output_ms(500).is_finite());
    assert_eq!(unvalidated_nan.speed_at_output_ms(500), 1.0);
    for seg in unvalidated_nan.resolved_segments() {
        assert!(seg.speed.is_finite());
        assert!(seg.start_ms < seg.end_ms);
    }
    let resolved_out = unvalidated_nan.resolved_segments_for_output(2_000);
    for seg in &resolved_out {
        assert!(seg.speed.is_finite());
        assert!(seg.src_start_sec.is_finite() && seg.src_end_sec.is_finite());
        assert!(seg.src_end_sec > seg.src_start_sec);
    }
    assert_eq!(
        unvalidated_nan.total_source_duration_for_output_ms(2_000),
        3_000
    );
    assert_eq!(unvalidated_nan.map_output_to_source_ms(500), 500);
    assert_eq!(unvalidated_nan.map_output_to_source_ms(1_500), 2_000);

    let nan_const = speed_ramp_segments_for_output(1_000, f64::NAN, None);
    assert_eq!(nan_const.len(), 1);
    assert_eq!(nan_const[0].speed, 1.0);
    assert!((nan_const[0].src_end_sec - 1.0).abs() < 1e-9);

    // Overlapping, nested, inverted, zero-length segments stay strictly monotonic & gap-free
    let messy = SpeedRampSpec {
        clip_id: "c_messy".to_string(),
        segments: vec![
            SpeedRampSegment::new(1_000, 3_000, 2.0),
            SpeedRampSegment::new(1_200, 1_500, 0.5),
            SpeedRampSegment::new(2_000, 1_800, 3.0),
            SpeedRampSegment::new(2_200, 2_200, 4.0),
            SpeedRampSegment::new(2_500, 4_000, 1.5),
        ],
    };
    let clean = messy.resolved_segments();
    assert!(!clean.is_empty());
    let mut prev_end = 0u32;
    for seg in &clean {
        assert_eq!(
            seg.start_ms, prev_end,
            "expected gap-free monotonic segment"
        );
        assert!(seg.end_ms > seg.start_ms, "expected positive duration");
        assert!(seg.speed.is_finite());
        prev_end = seg.end_ms;
    }
    assert_eq!(prev_end, 4_000);

    // Extreme local_output_sec & map_clip_output_to_source_ms with NaN speed effect
    for bad_sec in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, f64::MAX] {
        let mapped = map_clip_output_to_source_sec(&clip, None, bad_sec);
        assert!(
            mapped.is_finite(),
            "mapped sec non-finite for {bad_sec:?}: {mapped}"
        );
    }
    let m1 = map_clip_output_to_source_ms(&clip, None, 500);
    let m2 = map_clip_output_to_source_ms(&clip, None, u32::MAX);
    assert_eq!(m1, 2_000);
    assert!(m2 >= m1);

    // 5. AdjustmentClip::resolve_placement trims target_track_ids and keeps non-empty semantics
    let all_tracks = vec!["v1".to_string(), "v2".to_string()];
    let mut adj = AdjustmentClip::new("adj_1", "Grade", 0, 1_000);
    adj.target_track_ids = vec![" v1 ".to_string()];
    assert_eq!(
        adj.resolve_placement(&all_tracks, &all_tracks),
        AdjustmentPlacement::AfterTrackOrder(0)
    );
    adj.target_track_ids = vec!["   ".to_string()];
    assert_eq!(
        adj.resolve_placement(&all_tracks, &all_tracks),
        AdjustmentPlacement::NoTargetTracks
    );
}

#[test]
fn scenario_2_transitions_nonfinite_and_divzero_guards() {
    // 1. Basic interpolation, wipe, and colorbalance helpers
    assert!(slide_in_x_px(1920.0, 0.0, f64::NAN).is_finite());
    assert_eq!(slide_in_x_px(1920.0, 100.0, f64::NAN), 1920.0);
    assert!(slide_in_x_px(f64::NAN, f64::INFINITY, 0.5).is_finite());

    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let expr = ffmpeg_slide_in_x_expr("0", bad, 500);
        assert!(
            !expr.contains("NaN") && !expr.to_lowercase().contains("inf"),
            "bad expr: {expr}"
        );
    }

    assert_eq!(dip_to_color_channel(255, 200, f64::NAN), 255);
    assert_eq!(dip_to_color_channel(12, 240, f64::NEG_INFINITY), 12);
    assert_eq!(dip_to_color_channel(12, 240, f64::INFINITY), 12);

    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let a = angled_wipe_mask_alpha(bad, 50.0, bad, 100.0, bad, bad);
        assert!(
            a.is_finite() && (0.0..=1.0).contains(&a),
            "bad wipe alpha: {a}"
        );
    }
    for bad_tr in [
        0.0,
        -1.0,
        0.0004,
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
    ] {
        let expr = ffmpeg_angled_wipe_alpha_expr(bad_tr, f64::INFINITY);
        assert!(
            !expr.contains("T/0.000")
                && !expr.contains("NaN")
                && !expr.to_lowercase().contains("inf"),
            "bad wipe expr for {bad_tr:?}: {expr}"
        );
    }

    for bad_str in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert_eq!(
            hex_to_colorbalance_deltas("#ffb347", bad_str),
            (0.0, 0.0, 0.0)
        );
    }

    // 2. Styled curve parameters & exact integer fallbacks
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let fade_d = styled_transition_fade_duration_sec(bad);
        assert!(fade_d.is_finite() && fade_d >= 0.04);
        assert!(styled_motion_blur_sigma(bad).is_finite());
        assert!(whip_zoom_amount(bad).is_finite());
        assert!(whip_zoom_in_factor(100, 500, 30, bad).is_finite());
        assert!(whip_zoom_out_factor(100, 500, 30, bad).is_finite());
        assert!(spin_angle_rad_at(100, 500, bad).is_finite());
        assert_eq!(glitch_rgb_shifts(bad), (4, 1));
        assert_eq!(film_burn_grain_strength(bad), 2);
    }
    let nan_fx = StyledPreviewTransitionEffect::GlitchRgb {
        shift_x: 4,
        shift_y: 1,
        fade_alpha: f64::NAN,
    };
    assert_eq!(nan_fx.fade_alpha(), 0.0);

    // 3. DipToColor hold_ratio >= 1.0 / NaN & unvalidated non-finite StyledTransitionSpec
    for bad_hold in [1.0, 1.5, f64::NAN, f64::INFINITY] {
        let tr = IncomingTransition::DipToColor {
            duration_ms: 500,
            color_hex: "#ffffff".to_string(),
            hold_ratio: bad_hold,
        };
        let mid = tr.to_preview_transition_at(0.5, 250, 30, false);
        assert!(mid.progress.is_finite() && (0.0..=1.0).contains(&mid.progress));
        if bad_hold.is_finite() && bad_hold >= 1.0 {
            assert_eq!(mid.progress, 0.0);
            let end = tr.to_preview_transition_at(1.0, 500, 30, false);
            assert_eq!(end.progress, 1.0);
        }
    }

    for style in TransitionStyle::ALL {
        let spec = StyledTransitionSpec {
            clip_id: "c_tr".to_string(),
            style,
            duration_ms: 500,
            intensity: f64::NAN,
            color_hex: Some("#zz".to_string()),
            angle_deg: Some(f64::INFINITY),
        };
        let resolved = resolve_incoming_transition(1_000, None, Some(&spec)).expect("resolved");
        let active = resolved.to_preview_transition(f64::NAN, true);
        assert!(active.progress.is_finite() && (0.0..=1.0).contains(&active.progress));
        assert!(active.blur_sigma.is_finite());
        assert!(active.wipe_angle_deg.is_finite());
        if let Some(ref fx) = active.styled_effect {
            assert_styled_effect_finite(fx);
        }
    }

    // Normal BlurDissolve, DipBlack, CrossDissolve regression sanity
    let blur = StyledTransitionSpec::new("c1", TransitionStyle::BlurDissolve, 400);
    let dip = StyledTransitionSpec::new("c2", TransitionStyle::DipBlack, 400);
    let tr_cross = TransitionSpec {
        kind: TransitionKind::CrossDissolve,
        duration_ms: 300,
    };
    assert!(matches!(
        resolve_incoming_transition(1_000, None, Some(&blur)),
        Some(IncomingTransition::BlurDissolve { .. })
    ));
    assert!(matches!(
        resolve_incoming_transition(1_000, None, Some(&dip)),
        Some(IncomingTransition::DipToColor { .. })
    ));
    let pairs = plan_same_track_transitions(&[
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
            start_ms: 1_000,
            duration_ms: 1_000,
            transition_in: Some(&tr_cross),
            styled_transition_in: None,
        },
    ]);
    assert_eq!(pairs.len(), 1);
    assert_eq!(pairs[0].outgoing_clip_id, "c1");
    assert_eq!(pairs[0].incoming_clip_id, "c2");
}

#[test]
fn scenario_3_trim_path_multibyte_hex_dash_bounds_and_nonfinite_eval() {
    // 1. Multi-byte UTF-8 hex strings must return None without panicking
    for bad_hex in ["#ああ", "#aあいa", "#１２", "#ａｂ", "#あいうえ", "ああ"] {
        assert_eq!(
            parse_trim_path_hex_rgba(bad_hex),
            None,
            "expected None without panic for {bad_hex:?}"
        );
    }
    assert_eq!(
        parse_trim_path_hex_rgba(" #38BDF8 "),
        Some([0x38, 0xbd, 0xf8, 0xff])
    );
    assert_eq!(
        parse_trim_path_hex_rgba("#38bdf880"),
        Some([0x38, 0xbd, 0xf8, 0x80])
    );

    // 2. Dash length/gap bounds: [0.5, 10_000.0]
    let mut ov = make_overlay();
    ov.dashed = true;
    for bad_dash in [
        0.0,
        -1.0,
        1e-12,
        0.1,
        10_000.5,
        1e308,
        f64::NAN,
        f64::INFINITY,
    ] {
        ov.dash_length_px = bad_dash;
        ov.dash_gap_px = 12.0;
        assert!(
            ov.validate().is_err(),
            "expected err for dash_length_px={bad_dash:?}"
        );
        ov.dash_length_px = 18.0;
        ov.dash_gap_px = bad_dash;
        assert!(
            ov.validate().is_err(),
            "expected err for dash_gap_px={bad_dash:?}"
        );
    }
    ov.dash_length_px = 0.5;
    ov.dash_gap_px = 10_000.0;
    assert!(ov.validate().is_ok());

    // 3. Unvalidated evaluation guards
    let fps = RationalFps::FPS_29_97;
    let mut mixed_nan = make_overlay();
    mixed_nan.trim_start_pct = 0.2;
    mixed_nan.trim_end_pct = f64::NAN;
    let eval_mixed = evaluate_trim_path_at_frame_rational(&mixed_nan, 15, fps, 1920, 1080)
        .expect("finite fallback for mixed NaN trim range");
    assert!(eval_mixed.tip.x.is_finite() && eval_mixed.tip.y.is_finite());
    assert!(eval_mixed.tip_angle_rad.is_finite() && eval_mixed.marker_angle_rad.is_finite());

    let mut both_nan = make_overlay();
    both_nan.trim_start_pct = f64::NAN;
    both_nan.trim_end_pct = f64::INFINITY;
    both_nan.marker.rotation_offset_deg = f64::NAN;
    let eval_both = evaluate_trim_path_at_frame_rational(&both_nan, 15, fps, 1920, 1080)
        .expect("finite fallback for NaN trim range");
    assert!(eval_both.tip.x.is_finite() && eval_both.tip.y.is_finite());
    assert!(eval_both.marker_angle_rad.is_finite());

    let mut bad_easing = make_overlay();
    bad_easing.easing = EasingKind::CubicBezier {
        x1: f64::NAN,
        y1: 0.0,
        x2: 1.0,
        y2: f64::NAN,
    };
    let eval_ease = evaluate_trim_path_at_frame_rational(&bad_easing, 15, fps, 1920, 1080)
        .expect("finite fallback for NaN CubicBezier easing");
    assert!(eval_ease.eased_progress.is_finite());
    assert!(eval_ease.trim_end_frac.is_finite());
    assert!(eval_ease.tip.x.is_finite() && eval_ease.tip.y.is_finite());

    let mut nan_anchor = make_overlay();
    nan_anchor.anchors[0].x = f64::NAN;
    assert!(evaluate_trim_path_at_frame_rational(&nan_anchor, 15, fps, 1920, 1080).is_none());

    let mut overflow_anchor = make_overlay();
    overflow_anchor.anchors[1].x = 1e308;
    assert!(evaluate_trim_path_at_frame_rational(&overflow_anchor, 15, fps, 1920, 1080).is_none());

    // Zero-length path (all anchors identical) stays safe
    let mut zero_len = make_overlay();
    zero_len.anchors = vec![
        TrimPathAnchor::corner(0.5, 0.5),
        TrimPathAnchor::corner(0.5, 0.5),
    ];
    let eval_zero = evaluate_trim_path_at_frame_rational(&zero_len, 10, fps, 1000, 1000)
        .expect("zero-length path evaluates cleanly");
    assert_eq!(eval_zero.total_arc_length_px, 0.0);
    assert!(eval_zero.polyline.is_empty());
    assert!((eval_zero.tip.x - 500.0).abs() < 1e-9);
    assert!((eval_zero.tip.y - 500.0).abs() < 1e-9);
    assert_eq!(eval_zero.tip_angle_rad, 0.0);
}

#[test]
fn scenario_4_idempotent_tx_audio_split_hash_digest_compound_and_force_undo() {
    let mut seq = TimelineSequence::default_studio_layout("proj_x".to_string(), 1280, 720, 30);
    seq.tracks[0]
        .clips
        .push(make_clip("clip_a", "Scene A", 0, 2_000));
    seq.tracks[0]
        .clips
        .push(make_clip("clip_b", "Scene B", 2_000, 2_000));

    // 1. AudioSplitEdit participates in clip state hash & protects human J/L edits
    let initial_hash = compute_clip_state_hash(&seq, "clip_a").expect("hash exists");
    let tx_out = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_rename_a".to_string()),
            expected_project_id: Some("proj_x".to_string()),
            label: "A 改名".to_string(),
            source_label: "QA".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: Some("clip_a".to_string()),
                target_name_hint: None,
                new_name: "Scene A (Auto)".to_string(),
            }],
            expected_target_hashes: BTreeMap::from([("clip_a".to_string(), initial_hash)]),
        },
    )
    .expect("apply rename");
    assert!(tx_out.applied && !tx_out.deduplicated && !tx_out.conflicted);
    let post_tx_hash = compute_clip_state_hash(&seq, "clip_a").expect("post hash");

    // Human adds J/L cut on clip_a
    let mut split = AudioSplitEdit::new("clip_a", 250, 400, false);
    split.audio_gain_db = -3.0;
    seq.audio_split_edits.push(split.clone());
    let post_human_hash = compute_clip_state_hash(&seq, "clip_a").expect("post human hash");
    assert_ne!(
        post_tx_hash, post_human_hash,
        "AudioSplitEdit must change clip state hash"
    );

    // Pre-apply conflict detection with stale hash stops without overwriting
    let conflict = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_stale_after_jl".to_string()),
            expected_project_id: Some("proj_x".to_string()),
            label: "A 再改名".to_string(),
            source_label: "QA".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: Some("clip_a".to_string()),
                target_name_hint: None,
                new_name: "Overwrite".to_string(),
            }],
            expected_target_hashes: BTreeMap::from([("clip_a".to_string(), post_tx_hash)]),
        },
    )
    .expect("conflict outcome");
    assert!(conflict.conflicted && !conflict.applied);
    assert_eq!(seq.tracks[0].clips[0].name, "Scene A (Auto)");

    // force=false undo must refuse because human modified J/L cut
    let undo_err = undo_edit_transaction(&mut seq, &tx_out.record.tx_id, false);
    assert!(
        undo_err.is_err(),
        "expected undo refusal after human AudioSplitEdit"
    );
    assert_eq!(seq.tracks[0].clips[0].name, "Scene A (Auto)");
    assert_eq!(seq.audio_split_edits, vec![split]);

    // 2. Request digest normalizes expected_project_id whitespace & empty forms
    let retry_ws = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_rename_a".to_string()),
            expected_project_id: Some(" proj_x ".to_string()),
            label: "A 改名".to_string(),
            source_label: "QA".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: Some("clip_a".to_string()),
                target_name_hint: None,
                new_name: "Scene A (Auto)".to_string(),
            }],
            expected_target_hashes: BTreeMap::new(),
        },
    )
    .expect("whitespace retry deduplicates");
    assert!(retry_ws.deduplicated && !retry_ws.applied && !retry_ws.conflicted);

    let none_first = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_none_proj".to_string()),
            expected_project_id: None,
            label: "B 改名".to_string(),
            source_label: "QA".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: Some("clip_b".to_string()),
                target_name_hint: None,
                new_name: "Scene B (Auto)".to_string(),
            }],
            expected_target_hashes: BTreeMap::new(),
        },
    )
    .expect("none proj applies");
    assert!(none_first.applied);
    for empty_proj in [Some("".to_string()), Some("   ".to_string())] {
        let retry_empty = execute_idempotent_transaction(
            &mut seq,
            ExecuteIdempotentTransactionRequest {
                idempotency_key: Some("k_none_proj".to_string()),
                expected_project_id: empty_proj,
                label: "B 改名".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::RenameClip {
                    target_clip_id: Some("clip_b".to_string()),
                    target_name_hint: None,
                    new_name: "Scene B (Auto)".to_string(),
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        )
        .expect("empty proj retry deduplicates");
        assert!(retry_empty.deduplicated && !retry_empty.applied);
    }

    // 3. RenameCompoundClip rejects empty/whitespace IDs even when corrupt entries exist
    let make_corrupt_cmp = |id: &str, name: &str| CompoundClipDefinition {
        id: id.to_string(),
        name: name.to_string(),
        duration_ms: 1_000,
        tracks: Vec::new(),
        adjustment_clips: Vec::new(),
        audio_split_edits: Vec::new(),
        speed_ramps: Vec::new(),
        styled_transitions: Vec::new(),
        clip_blend_modes: BTreeMap::new(),
        clip_audio_dsp: BTreeMap::new(),
        clip_model3d: BTreeMap::new(),
        clip_scene_overlays: BTreeMap::new(),
        clip_advanced_color: BTreeMap::new(),
        clip_keyers: BTreeMap::new(),
        clip_motion_tracking: BTreeMap::new(),
        clip_scene_settings: BTreeMap::new(),
        clip_image_sequences: BTreeMap::new(),
        revision: 1,
    };
    seq.compound_definitions
        .insert("".to_string(), make_corrupt_cmp("", "Corrupt Empty"));
    seq.compound_definitions
        .insert("   ".to_string(), make_corrupt_cmp("   ", "Corrupt WS"));
    for bad_cid in ["", "   "] {
        let err = execute_idempotent_transaction(
            &mut seq,
            ExecuteIdempotentTransactionRequest {
                idempotency_key: Some(format!("k_bad_cmp_{}", bad_cid.len())),
                expected_project_id: Some("proj_x".to_string()),
                label: "不正複合".to_string(),
                source_label: "QA".to_string(),
                steps: vec![
                    EditTransactionStep::RenameClip {
                        target_clip_id: Some("clip_b".to_string()),
                        target_name_hint: None,
                        new_name: "Should Rollback".to_string(),
                    },
                    EditTransactionStep::RenameCompoundClip {
                        compound_id: bad_cid.to_string(),
                        new_name: "Renamed".to_string(),
                    },
                ],
                expected_target_hashes: BTreeMap::new(),
            },
        )
        .expect_err("empty/whitespace compound_id must fail");
        assert!(
            err.to_string().contains("空にはできません"),
            "expected explicit empty-ID error, got: {err}"
        );
        assert_eq!(seq.tracks[0].clips[1].name, "Scene B (Auto)");
        assert_eq!(seq.compound_definitions[""].name, "Corrupt Empty");
        assert_eq!(seq.compound_definitions["   "].name, "Corrupt WS");
    }

    // 4. Force undo restores moved clip back to original track v1 without touching unrelated clips
    let moved = seq.tracks[0].clips.remove(0);
    seq.tracks[1].clips.push(moved);
    seq.tracks[0]
        .clips
        .push(make_clip("clip_c", "Human Added", 4_000, 1_000));
    seq.tracks[0].clips[0].name = "Scene B (Human Edit)".to_string();

    let undone = undo_edit_transaction(&mut seq, &tx_out.record.tx_id, true).expect("force undo");
    assert_eq!(undone.status, EditTransactionStatus::Undone);
    assert!(seq.tracks[0]
        .clips
        .iter()
        .any(|c| c.id == "clip_a" && c.name == "Scene A"));
    assert!(!seq.tracks[1].clips.iter().any(|c| c.id == "clip_a"));
    assert!(seq.tracks[0]
        .clips
        .iter()
        .any(|c| c.id == "clip_b" && c.name == "Scene B (Human Edit)"));
    assert!(seq.tracks[0]
        .clips
        .iter()
        .any(|c| c.id == "clip_c" && c.name == "Human Added"));

    // Deleted original track fallback: restore in place on live track v2 instead of dropping clip_a
    let mut seq2 = TimelineSequence::default_studio_layout("proj_del".to_string(), 1280, 720, 30);
    seq2.tracks[0]
        .clips
        .push(make_clip("clip_a", "Orig", 0, 2_000));
    let tx2 = execute_idempotent_transaction(
        &mut seq2,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_del_track".to_string()),
            expected_project_id: Some("proj_del".to_string()),
            label: "A 改名".to_string(),
            source_label: "QA".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: Some("clip_a".to_string()),
                target_name_hint: None,
                new_name: "Auto".to_string(),
            }],
            expected_target_hashes: BTreeMap::new(),
        },
    )
    .expect("tx2 apply");
    let moved2 = seq2.tracks[0].clips.remove(0);
    seq2.tracks.remove(0); // delete original v1
    seq2.tracks[0].clips.push(moved2); // now on v2
    undo_edit_transaction(&mut seq2, &tx2.record.tx_id, true).expect("force undo after v1 delete");
    assert!(
        seq2.tracks[0]
            .clips
            .iter()
            .any(|c| c.id == "clip_a" && c.name == "Orig"),
        "clip_a must be restored in place on live track v2 when original v1 was deleted"
    );

    // 5. History eviction preserves monotonic tx_id & allows undoing latest tx
    let mut seq3 = TimelineSequence::default_studio_layout("proj_ev".to_string(), 1280, 720, 30);
    seq3.tracks[0]
        .clips
        .push(make_clip("c0", "Initial", 0, 1_000));
    let mut last_tx_id = String::new();
    let mut seen_ids = std::collections::HashSet::new();
    for step_idx in 0..(MAX_EDIT_TRANSACTION_RECORDS + 5) {
        let out = execute_idempotent_transaction(
            &mut seq3,
            ExecuteIdempotentTransactionRequest {
                idempotency_key: Some(format!("k_ev_{step_idx}")),
                expected_project_id: Some("proj_ev".to_string()),
                label: format!("step {step_idx}"),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::RenameClip {
                    target_clip_id: Some("c0".to_string()),
                    target_name_hint: None,
                    new_name: format!("Name {step_idx}"),
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        )
        .expect("eviction apply");
        assert!(
            seen_ids.insert(out.record.tx_id.clone()),
            "tx_id collided after eviction"
        );
        last_tx_id = out.record.tx_id;
    }
    assert_eq!(seq3.edit_transactions.len(), MAX_EDIT_TRANSACTION_RECORDS);
    undo_edit_transaction(&mut seq3, &last_tx_id, false).expect("undo latest tx after eviction");
    assert_eq!(
        seq3.tracks[0].clips[0].name,
        format!("Name {}", MAX_EDIT_TRANSACTION_RECORDS + 3)
    );
}
