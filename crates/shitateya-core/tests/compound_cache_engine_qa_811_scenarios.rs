use std::collections::{BTreeMap, BTreeSet};
use std::time::Instant;

use shitateya_core::features::timeline::domain::depth_camera::{
    ClipDepthPlaneSpec, DepthCameraSpec,
};
use shitateya_core::features::timeline::domain::model3d::{
    Model3dCameraKeyframeSpec, Model3dClipSpec,
};
use shitateya_core::features::timeline::domain::particle::{
    ParticleDensityOverride, ParticleKind, ParticleLayer, ParticleLayerDepth,
};
use shitateya_core::features::timeline::domain::pro_edits::{
    AdjustmentClip, AudioSplitEdit, SpeedRampSegment, SpeedRampSpec, StyledTransitionSpec,
    TransitionStyle,
};
use shitateya_core::features::timeline::domain::rational_time::RationalFps;
use shitateya_core::features::timeline::domain::{
    compose_clip_adjustment, compose_clip_transform, detect_compound_cycle,
    is_valid_mp4_header_bytes, slice_sequence_for_preview_segment, CacheBudgetThresholds,
    CacheMetricsSample, ClipColorAdjustment, ClipFitMode, ClipTransform, CompoundClipDefinition,
    CompoundClipSelectionRef, CreateCompoundClipSpec, DuplicateCompoundIndependentSpec, EasingKind,
    EffectKind, EffectSpec, KeyframeProperty, KeyframeSpec, NestedClipPatch,
    PlaceCompoundReferenceSpec, PreviewCachePlan, PreviewCachePlanner, PreviewCacheSegmentState,
    PreviewCacheSegmentStatus, SourceFileFingerprint, SubtitleCue, SubtitleStyle, TimelineClip,
    TimelineSequence, TimelineTrack, TrackKind, TransitionKind, TransitionSpec,
    COMPOUND_SOURCE_PREFIX, MAX_AUDIO_GAIN_DB, MIN_AUDIO_GAIN_DB,
};

fn base_clip(id: &str, source_path: &str, start_ms: u32, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: id.to_string(),
        source_path: source_path.to_string(),
        start_ms,
        duration_ms,
        source_in_ms: 0,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
        fit_mode: None,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn empty_track(id: &str, kind: TrackKind) -> TimelineTrack {
    TimelineTrack {
        id: id.to_string(),
        name: id.to_string(),
        kind,
        muted: false,
        solo: false,
        visible: true,
        volume_db: 0.0,
        gain_db: 0.0,
        pan: 0.0,
        clips: Vec::new(),
        subtitle_cues: Vec::new(),
        default_fit_mode: None,
        default_subtitle_style: None,
    }
}

fn empty_def(id: &str, duration_ms: u32, tracks: Vec<TimelineTrack>) -> CompoundClipDefinition {
    CompoundClipDefinition {
        id: id.to_string(),
        name: format!("場面 {id}"),
        duration_ms,
        tracks,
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
    }
}

fn seq_with_tracks(tracks: Vec<TimelineTrack>) -> TimelineSequence {
    let mut seq = TimelineSequence::default_studio_layout("qa811".to_string(), 1280, 720, 30);
    seq.tracks = tracks;
    seq
}

fn make_def_pointing_to(id: &str, targets: &[&str]) -> CompoundClipDefinition {
    let mut track = empty_track("v1", TrackKind::Video);
    for (idx, target) in targets.iter().enumerate() {
        track.clips.push(base_clip(
            &format!("{id}_ref_{idx}"),
            &format!("{COMPOUND_SOURCE_PREFIX}{target}"),
            (idx as u32) * 1000,
            1000,
        ));
    }
    empty_def(id, 1000.max((targets.len() as u32) * 1000), vec![track])
}

fn make_cue(id: &str, start_ms: u32, end_ms: u32, text: &str) -> SubtitleCue {
    SubtitleCue {
        id: id.to_string(),
        start_ms,
        end_ms,
        text: text.to_string(),
        style: SubtitleStyle::default(),
        karaoke: None,
    }
}

fn make_fp(
    path: &str,
    byte_len: u64,
    modified_unix_ms: u64,
    content_hash: &str,
) -> SourceFileFingerprint {
    SourceFileFingerprint {
        path: path.to_string(),
        byte_len,
        modified_unix_ms,
        content_hash: content_hash.to_string(),
    }
}

fn fp_map(entries: Vec<SourceFileFingerprint>) -> BTreeMap<String, SourceFileFingerprint> {
    entries
        .into_iter()
        .map(|fp| (fp.path.clone(), fp))
        .collect()
}

fn edge_exists(defs: &BTreeMap<String, CompoundClipDefinition>, from: &str, to: &str) -> bool {
    defs.get(from).is_some_and(|def| {
        def.tracks
            .iter()
            .flat_map(|t| t.clips.iter())
            .any(|c| c.compound_clip_id() == Some(to))
    })
}

fn assert_all_verdicts_finite(
    report: &shitateya_core::features::timeline::domain::CacheBenchmarkReport,
) {
    assert!(!report.verdicts.is_empty());
    for v in &report.verdicts {
        assert!(
            v.before_value.is_finite(),
            "{} before_value not finite: {}",
            v.metric_key,
            v.before_value
        );
        assert!(
            v.after_value.is_finite(),
            "{} after_value not finite: {}",
            v.metric_key,
            v.after_value
        );
        assert!(
            v.budget_limit.is_finite(),
            "{} budget_limit not finite: {}",
            v.metric_key,
            v.budget_limit
        );
        assert!(
            v.delta_value.is_finite(),
            "{} delta_value not finite: {}",
            v.metric_key,
            v.delta_value
        );
        assert!(
            v.improvement_ratio.is_finite(),
            "{} improvement_ratio not finite: {}",
            v.metric_key,
            v.improvement_ratio
        );
    }
}

#[test]
fn scenario_1_compound_cycles_diamonds_deep_chains_empty_uris_and_rollback() {
    // 1.1 Diamond DAG must NOT false-positive as a cycle.
    let mut diamond = BTreeMap::new();
    diamond.insert("A".to_string(), make_def_pointing_to("A", &["B", "C"]));
    diamond.insert("B".to_string(), make_def_pointing_to("B", &["D"]));
    diamond.insert("C".to_string(), make_def_pointing_to("C", &["D"]));
    diamond.insert("D".to_string(), make_def_pointing_to("D", &[]));
    assert_eq!(detect_compound_cycle(&diamond, "X", "A"), None);
    assert_eq!(detect_compound_cycle(&diamond, "A", "B"), None);

    // Self-reference & indirect cycle with leading/trailing whitespace.
    let mut ws_defs = BTreeMap::new();
    ws_defs.insert("comp_a".to_string(), make_def_pointing_to("comp_a", &[]));
    ws_defs.insert(
        "comp_b".to_string(),
        make_def_pointing_to("comp_b", &["comp_a"]),
    );
    assert_eq!(
        detect_compound_cycle(&ws_defs, "comp_a ", "comp_a"),
        Some(vec!["comp_a".to_string(), "comp_a".to_string()])
    );
    assert_eq!(
        detect_compound_cycle(&ws_defs, " comp_a ", "comp_b"),
        Some(vec![
            "comp_a".to_string(),
            "comp_b".to_string(),
            "comp_a".to_string()
        ])
    );

    // Non-target cycle (B -> C -> B when testing target = A, candidate = B) returns None cleanly.
    let mut non_target = BTreeMap::new();
    non_target.insert("A".to_string(), make_def_pointing_to("A", &[]));
    non_target.insert("B".to_string(), make_def_pointing_to("B", &["C"]));
    non_target.insert("C".to_string(), make_def_pointing_to("C", &["B"]));
    assert_eq!(detect_compound_cycle(&non_target, "A", "B"), None);

    // 3,000-node deep acyclic chain & cyclic chain (linear time, < 200ms each).
    let n = 3_000usize;
    let mut deep_defs = BTreeMap::new();
    let names: Vec<String> = (0..n).map(|i| format!("n{i}")).collect();
    for (idx, name) in names.iter().enumerate() {
        let def = if let Some(next) = names.get(idx + 1) {
            make_def_pointing_to(name, &[next.as_str()])
        } else {
            make_def_pointing_to(name, &[])
        };
        deep_defs.insert(name.clone(), def);
    }
    let t0 = Instant::now();
    assert_eq!(detect_compound_cycle(&deep_defs, "external", "n0"), None);
    let acyclic_ms = t0.elapsed().as_millis();
    assert!(acyclic_ms < 200, "deep acyclic check took {acyclic_ms}ms");

    let last_name = names.last().expect("last node");
    deep_defs.insert(last_name.clone(), make_def_pointing_to(last_name, &["n0"]));
    let t1 = Instant::now();
    let cycle = detect_compound_cycle(&deep_defs, "n0", "n1").expect("must detect 3000-node cycle");
    let cyclic_ms = t1.elapsed().as_millis();
    assert!(cyclic_ms < 200, "deep cyclic check took {cyclic_ms}ms");
    assert_eq!(cycle.len(), n + 1);
    assert_eq!(cycle.first().map(String::as_str), Some("n0"));
    assert_eq!(cycle.last().map(String::as_str), Some("n0"));
    for pair in cycle.windows(2) {
        if pair[0] != "n0" || pair[1] != "n1" {
            assert!(
                edge_exists(&deep_defs, &pair[0], &pair[1]),
                "missing edge {} -> {}",
                pair[0],
                pair[1]
            );
        }
    }

    // 1.2 Empty / whitespace-only compound:// URIs rejected everywhere.
    for bad_uri in ["compound://", "compound://   "] {
        let mut t_def = empty_track("v1", TrackKind::Video);
        t_def.clips.push(base_clip("bad_nested", bad_uri, 0, 1000));
        let bad_def = empty_def("c_bad", 1000, vec![t_def]);
        assert!(
            bad_def.validate("c_bad").is_err(),
            "def.validate must reject {bad_uri:?}"
        );

        let mut seq_def = seq_with_tracks(vec![empty_track("v1", TrackKind::Video)]);
        seq_def
            .compound_definitions
            .insert("c_bad".to_string(), bad_def);
        assert!(
            seq_def.validate_compound_clips().is_err(),
            "validate_compound_clips must reject def containing {bad_uri:?}"
        );

        let mut t_parent = empty_track("v1", TrackKind::Video);
        t_parent
            .clips
            .push(base_clip("bad_parent", bad_uri, 0, 1000));
        let seq_parent = seq_with_tracks(vec![t_parent]);
        assert!(
            seq_parent.validate_compound_clips().is_err(),
            "validate_compound_clips must reject parent clip {bad_uri:?}"
        );

        let mut t_ok = empty_track("v1", TrackKind::Video);
        t_ok.clips.push(base_clip("leaf_ok", "a.png", 0, 1000));
        let mut seq_ins = seq_with_tracks(vec![empty_track("v1", TrackKind::Video)]);
        seq_ins
            .compound_definitions
            .insert("c_ok".to_string(), empty_def("c_ok", 1000, vec![t_ok]));
        let before = seq_ins.clone();
        assert!(
            seq_ins
                .insert_clip_into_compound("c_ok", "v1", base_clip("bad_ins", bad_uri, 1000, 500))
                .is_err(),
            "insert_clip_into_compound must reject {bad_uri:?}"
        );
        assert_eq!(seq_ins, before);
    }

    // 1.3 Duplicate clip ID across OTHER compound definition rejected + non-mutation on failures.
    let mut seq = seq_with_tracks(vec![empty_track("v1", TrackKind::Video)]);
    let mut t1 = empty_track("v1", TrackKind::Video);
    t1.clips.push(base_clip("shared_leaf_id", "a.png", 0, 1000));
    seq.compound_definitions
        .insert("c1".to_string(), empty_def("c1", 1000, vec![t1]));
    let mut t2 = empty_track("v1", TrackKind::Video);
    t2.clips.push(base_clip("c2_leaf", "b.png", 0, 1000));
    seq.compound_definitions
        .insert("c2".to_string(), empty_def("c2", 1000, vec![t2]));
    let before = seq.clone();
    assert!(seq
        .insert_clip_into_compound("c2", "v1", base_clip("shared_leaf_id", "c.png", 1000, 500))
        .is_err());
    assert_eq!(seq, before);

    // 2nd-level nesting (A -> B, A != B) rejected by both validate methods.
    let mut seq_2nd = seq_with_tracks(vec![empty_track("v1", TrackKind::Video)]);
    let def_a = make_def_pointing_to("comp_a", &["comp_b"]);
    let def_b = make_def_pointing_to("comp_b", &[]);
    assert!(def_a.validate("comp_a").is_err());
    seq_2nd
        .compound_definitions
        .insert("comp_a".to_string(), def_a);
    seq_2nd
        .compound_definitions
        .insert("comp_b".to_string(), def_b);
    assert!(seq_2nd.validate_compound_clips().is_err());

    // Pre-corrupted unrelated definition must prevent mutation in place / duplicate / create.
    let mut v1 = empty_track("v1", TrackKind::Video);
    v1.clips.push(base_clip("p_clip", "p.mp4", 0, 1000));
    let mut seq_corrupt = seq_with_tracks(vec![v1]);
    let mut t_good = empty_track("v1", TrackKind::Video);
    t_good.clips.push(base_clip("good_leaf", "g.png", 0, 1000));
    seq_corrupt
        .compound_definitions
        .insert("good".to_string(), empty_def("good", 1000, vec![t_good]));
    seq_corrupt.compound_definitions.insert(
        "broken".to_string(),
        make_def_pointing_to("broken", &["broken"]),
    );
    seq_corrupt.audio_split_edits.push(AudioSplitEdit {
        clip_id: "p_clip".to_string(),
        audio_lead_in_ms: 100,
        audio_trail_out_ms: 0,
        detached: false,
        detached_start_ms: None,
        detached_duration_ms: None,
        audio_source_path: None,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
    });
    seq_corrupt.speed_ramps.push(SpeedRampSpec::new(
        "p_clip",
        vec![SpeedRampSegment::new(0, 1000, 1.5)],
    ));
    seq_corrupt.styled_transitions.push(StyledTransitionSpec {
        clip_id: "p_clip".to_string(),
        style: TransitionStyle::CrossDissolve,
        duration_ms: 200,
        intensity: 1.0,
        color_hex: None,
        angle_deg: None,
    });
    let snap = seq_corrupt.clone();
    assert!(seq_corrupt
        .place_compound_clip_reference(PlaceCompoundReferenceSpec {
            compound_id: "good".to_string(),
            target_track_id: "v1".to_string(),
            start_ms: 2000,
            ..Default::default()
        })
        .is_err());
    assert_eq!(seq_corrupt, snap);
    assert!(seq_corrupt
        .duplicate_compound_clip_independent(DuplicateCompoundIndependentSpec {
            source_compound_id: "good".to_string(),
            target_track_id: "v1".to_string(),
            start_ms: 2000,
            ..Default::default()
        })
        .is_err());
    assert_eq!(seq_corrupt, snap);
    assert!(seq_corrupt
        .create_compound_clip(CreateCompoundClipSpec {
            compound_id: Some("new_cmp".to_string()),
            name: Some("New".to_string()),
            selections: vec![CompoundClipSelectionRef {
                track_id: "v1".to_string(),
                clip_id: "p_clip".to_string(),
            }],
        })
        .is_err());
    assert_eq!(seq_corrupt, snap);

    // Rollback when def.validate fails inside create_compound_clip (invalid side-table entry).
    let mut v_crb = empty_track("v1", TrackKind::Video);
    v_crb.clips.push(base_clip("crb_clip", "p.mp4", 0, 1000));
    let mut seq_crb = seq_with_tracks(vec![v_crb]);
    seq_crb.clip_blend_modes.insert(
        "crb_clip".to_string(),
        shitateya_core::features::timeline::domain::TimelineBlendMode::Multiply,
    );
    seq_crb.audio_split_edits.push(AudioSplitEdit {
        clip_id: "crb_clip".to_string(),
        audio_lead_in_ms: 50,
        audio_trail_out_ms: 0,
        detached: false,
        detached_start_ms: None,
        detached_duration_ms: None,
        audio_source_path: None,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
    });
    seq_crb.speed_ramps.push(SpeedRampSpec::new(
        "crb_clip",
        vec![SpeedRampSegment::new(0, 1000, -1.0)],
    ));
    seq_crb.styled_transitions.push(StyledTransitionSpec {
        clip_id: "crb_clip".to_string(),
        style: TransitionStyle::CrossDissolve,
        duration_ms: 200,
        intensity: 1.0,
        color_hex: None,
        angle_deg: None,
    });
    let snap_crb = seq_crb.clone();
    assert!(seq_crb
        .create_compound_clip(CreateCompoundClipSpec {
            compound_id: Some("new_crb".to_string()),
            name: Some("New".to_string()),
            selections: vec![CompoundClipSelectionRef {
                track_id: "v1".to_string(),
                clip_id: "crb_clip".to_string(),
            }],
        })
        .is_err());
    assert_eq!(seq_crb, snap_crb);

    // Rollback on def.validate failure inside insert / upsert / update.
    let mut t_rb = empty_track("v1", TrackKind::Video);
    t_rb.clips.push(base_clip("rb_leaf", "a.png", 0, 1000));
    let mut def_rb = empty_def("rb", 1000, vec![t_rb]);
    def_rb
        .adjustment_clips
        .push(AdjustmentClip::new("bad_adj", "", 0, 500));
    let mut seq_rb = seq_with_tracks(vec![empty_track("v1", TrackKind::Video)]);
    seq_rb.compound_definitions.insert("rb".to_string(), def_rb);
    let snap_rb = seq_rb.clone();
    assert!(seq_rb
        .insert_clip_into_compound("rb", "v1", base_clip("rb_leaf2", "b.png", 1000, 500))
        .is_err());
    assert_eq!(seq_rb, snap_rb);
    assert!(seq_rb
        .upsert_compound_nested_subtitle_cue("rb", "s1", make_cue("c1", 0, 500, "hello"))
        .is_err());
    assert_eq!(seq_rb, snap_rb);
    assert!(seq_rb
        .update_compound_nested_clip(
            "rb",
            "v1",
            "rb_leaf",
            NestedClipPatch {
                name: Some("Changed".to_string()),
                ..Default::default()
            },
        )
        .is_err());
    assert_eq!(seq_rb, snap_rb);

    // Dangling compound_id: flatten safely skips; decompose returns Err without dropping proxy.
    let mut v_dang = empty_track("v1", TrackKind::Video);
    v_dang
        .clips
        .push(base_clip("dang_proxy", "compound://missing", 0, 1000));
    let mut seq_dang = seq_with_tracks(vec![v_dang]);
    let snap_dang = seq_dang.clone();
    let flat = seq_dang.expanded_for_evaluation();
    assert!(flat.tracks[0].clips.is_empty());
    assert!(seq_dang
        .decompose_compound_clip("v1", "dang_proxy")
        .is_err());
    assert_eq!(seq_dang, snap_dang);
}

#[test]
fn scenario_2_non_finite_and_overflow_sanitization_in_compound_and_slice() {
    // 2.1 compose_clip_transform exact fallbacks.
    let parent_crop = ClipTransform {
        crop_x: 0.25,
        crop_y: 0.15,
        crop_width: 0.6,
        crop_height: 0.7,
        zoom: 2.0,
        pan_x: 0.0,
        pan_y: 0.0,
        rotation_deg: 0.0,
        opacity: 0.5,
    };
    let child_nan_crop = ClipTransform {
        crop_x: f64::NAN,
        crop_y: f64::NAN,
        crop_width: 0.5,
        crop_height: f64::NAN,
        zoom: f64::NAN,
        pan_x: f64::NAN,
        pan_y: f64::INFINITY,
        rotation_deg: f64::NEG_INFINITY,
        opacity: f64::NAN,
    };
    let res = compose_clip_transform(&child_nan_crop, &parent_crop);
    assert!(res.validate().is_ok());
    assert!((res.crop_x - 0.25).abs() < 1e-9);
    assert!((res.crop_width - 0.6).abs() < 1e-9);
    assert!((res.crop_y - 0.15).abs() < 1e-9);
    assert!((res.crop_height - 0.7).abs() < 1e-9);
    assert!((res.zoom - 2.0).abs() < 1e-9);
    assert!((res.opacity - 0.5).abs() < 1e-9);

    let child_nan_cw = ClipTransform {
        crop_x: 0.1,
        crop_width: f64::NAN,
        ..ClipTransform::default()
    };
    let res_cw = compose_clip_transform(&child_nan_cw, &parent_crop);
    assert!(res_cw.validate().is_ok());
    assert!((res_cw.crop_x - 0.25).abs() < 1e-9);
    assert!((res_cw.crop_width - 0.6).abs() < 1e-9);

    let both_nan = ClipTransform {
        crop_x: f64::NAN,
        crop_y: f64::NAN,
        crop_width: f64::NAN,
        crop_height: f64::NAN,
        zoom: f64::NAN,
        pan_x: f64::NAN,
        pan_y: f64::NAN,
        rotation_deg: f64::NAN,
        opacity: f64::NAN,
    };
    let neutral = compose_clip_transform(&both_nan, &both_nan);
    assert!(neutral.validate().is_ok());
    assert!((neutral.zoom - 1.0).abs() < 1e-9);
    assert!((neutral.opacity - 1.0).abs() < 1e-9);
    assert!((neutral.pan_x - 0.0).abs() < 1e-9);
    assert!((neutral.pan_y - 0.0).abs() < 1e-9);
    assert!((neutral.rotation_deg - 0.0).abs() < 1e-9);

    // Overflow & 0.0 * +Inf.
    let overflow_t = ClipTransform {
        zoom: 1e308,
        opacity: 0.0,
        ..ClipTransform::default()
    };
    let other_t = ClipTransform {
        zoom: 1e308,
        opacity: f64::INFINITY,
        ..ClipTransform::default()
    };
    let res_ov = compose_clip_transform(&overflow_t, &other_t);
    assert!(res_ov.validate().is_ok());
    assert!((res_ov.zoom - 10.0).abs() < 1e-9);
    assert!((res_ov.opacity - 0.0).abs() < 1e-9);

    // 2.2 compose_clip_adjustment exact fallbacks.
    let adj_child = ClipColorAdjustment {
        exposure: f64::NAN,
        contrast: f64::INFINITY,
        highlights: 1e308,
        shadows: -1e308,
        saturation: f64::NAN,
        temperature: f64::NEG_INFINITY,
        tint: f64::NAN,
    };
    let adj_parent = ClipColorAdjustment {
        exposure: 0.5,
        contrast: f64::NEG_INFINITY,
        highlights: 1e308,
        shadows: -1e308,
        saturation: f64::NAN,
        temperature: 0.2,
        tint: -0.3,
    };
    let adj_res = compose_clip_adjustment(&adj_child, &adj_parent);
    assert!(adj_res.validate().is_ok());
    assert!((adj_res.exposure - 0.5).abs() < 1e-9);
    assert!((adj_res.contrast - 0.0).abs() < 1e-9);
    assert!((adj_res.highlights - 1.0).abs() < 1e-9);
    assert!((adj_res.shadows - (-1.0)).abs() < 1e-9);
    assert!((adj_res.saturation - 0.0).abs() < 1e-9);
    assert!((adj_res.temperature - 0.2).abs() < 1e-9);
    assert!((adj_res.tint - (-0.3)).abs() < 1e-9);
    let exp_ov = compose_clip_adjustment(
        &ClipColorAdjustment {
            exposure: 1e308,
            ..ClipColorAdjustment::default()
        },
        &ClipColorAdjustment {
            exposure: 1e308,
            ..ClipColorAdjustment::default()
        },
    );
    assert!(exp_ov.validate().is_ok());
    assert!((exp_ov.exposure - 5.0).abs() < 1e-9);

    // 2.3 Non-finite audio gain / volume / track gain (+Inf + -Inf cancellation) on flatten.
    let mut v1 = empty_track("v1", TrackKind::Video);
    v1.volume_db = f64::INFINITY;
    v1.gain_db = f64::NAN;
    let mut host = base_clip("h1", "compound://cmp_nf", 0, 2000);
    host.volume_db = f64::INFINITY;
    host.audio_gain_db = f64::NEG_INFINITY;
    v1.clips.push(host);

    let mut nested_a = empty_track("a1", TrackKind::AudioBgm);
    nested_a.volume_db = f64::NEG_INFINITY;
    nested_a.gain_db = f64::INFINITY;
    let mut child_a = base_clip("ca", "bgm.wav", 0, 2000);
    child_a.volume_db = f64::NAN;
    child_a.audio_gain_db = f64::NAN;
    nested_a.clips.push(child_a);

    let mut seq = seq_with_tracks(vec![v1]);
    seq.compound_definitions.insert(
        "cmp_nf".to_string(),
        empty_def("cmp_nf", 2000, vec![nested_a]),
    );
    let flat = seq.flatten_compound_clips();
    let audio_track = flat
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::AudioBgm)
        .expect("flattened audio track");
    assert!(audio_track.volume_db.is_finite());
    assert!((MIN_AUDIO_GAIN_DB..=MAX_AUDIO_GAIN_DB).contains(&audio_track.volume_db));
    assert!(audio_track.gain_db.is_finite());
    assert!((MIN_AUDIO_GAIN_DB..=MAX_AUDIO_GAIN_DB).contains(&audio_track.gain_db));
    let flat_clip = &audio_track.clips[0];
    assert!(flat_clip.volume_db.is_finite());
    assert!((MIN_AUDIO_GAIN_DB..=MAX_AUDIO_GAIN_DB).contains(&flat_clip.volume_db));
    assert!(flat_clip.audio_gain_db.is_finite());
    assert!((MIN_AUDIO_GAIN_DB..=MAX_AUDIO_GAIN_DB).contains(&flat_clip.audio_gain_db));

    // 2.4 NaN speed intensity -> exact fallback speed 1.0 (source_in_ms = 500 + 1000 = 1500).
    let mut child_spd = base_clip("spd", "video.mp4", 0, 4000);
    child_spd.source_in_ms = 500;
    child_spd.effects.push(EffectSpec {
        id: "ef_spd".to_string(),
        kind: EffectKind::Speed,
        enabled: true,
        intensity: f64::NAN,
        color_hex: None,
        secondary: None,
    });
    let mut nv = empty_track("v1", TrackKind::Video);
    nv.clips.push(child_spd.clone());
    let mut pv = empty_track("v1", TrackKind::Video);
    let mut phost = base_clip("hp", "compound://cmp_spd", 0, 2000);
    phost.source_in_ms = 1000;
    pv.clips.push(phost);
    let mut seq_spd = seq_with_tracks(vec![pv]);
    seq_spd
        .compound_definitions
        .insert("cmp_spd".to_string(), empty_def("cmp_spd", 4000, vec![nv]));
    let flat_spd = seq_spd.flatten_compound_clips();
    assert_eq!(flat_spd.tracks[0].clips[0].source_in_ms, 1500);

    let mut sv = empty_track("v1", TrackKind::Video);
    sv.clips.push(child_spd);
    let seq_slice = seq_with_tracks(vec![sv]);
    let sliced = slice_sequence_for_preview_segment(&seq_slice, 1000, 3000);
    assert_eq!(sliced.sequence.tracks[0].clips[0].source_in_ms, 1500);
}

#[test]
fn scenario_3_head_trim_keyframes_decompose_parity_track_merge_and_rational_sync() {
    // 3.1 Head-trim keyframe interpolation + mixed Hold property.
    let mut child_kf = base_clip("kf_child", "clip.mp4", 0, 3000);
    child_kf.keyframes = vec![
        KeyframeSpec {
            id: "k1".to_string(),
            property: KeyframeProperty::Opacity,
            time_ms: 0,
            value: 0.0,
            easing: EasingKind::Linear,
        },
        KeyframeSpec {
            id: "k2".to_string(),
            property: KeyframeProperty::Opacity,
            time_ms: 500,
            value: 0.25,
            easing: EasingKind::Linear,
        },
        KeyframeSpec {
            id: "k3".to_string(),
            property: KeyframeProperty::Opacity,
            time_ms: 2000,
            value: 1.0,
            easing: EasingKind::Linear,
        },
        KeyframeSpec {
            id: "h1".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: 0,
            value: 0.2,
            easing: EasingKind::Hold,
        },
        KeyframeSpec {
            id: "h2".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: 2000,
            value: 0.8,
            easing: EasingKind::Linear,
        },
    ];
    let mut nv = empty_track("v1", TrackKind::Video);
    nv.clips.push(child_kf);
    let mut pv = empty_track("v1", TrackKind::Video);
    let mut ph = base_clip("ph", "compound://cmp_kf", 0, 2000);
    ph.source_in_ms = 1000;
    pv.clips.push(ph);
    let mut seq_kf = seq_with_tracks(vec![pv]);
    seq_kf
        .compound_definitions
        .insert("cmp_kf".to_string(), empty_def("cmp_kf", 3000, vec![nv]));
    let flat_kf = seq_kf.flatten_compound_clips();
    let fc = &flat_kf.tracks[0].clips[0];
    let op_t0_count = fc
        .keyframes
        .iter()
        .filter(|k| k.property == KeyframeProperty::Opacity && k.time_ms == 0)
        .count();
    let px_t0: Vec<&KeyframeSpec> = fc
        .keyframes
        .iter()
        .filter(|k| k.property == KeyframeProperty::PanX && k.time_ms == 0)
        .collect();
    assert_eq!(op_t0_count, 1);
    assert_eq!(px_t0.len(), 1);
    assert_eq!(px_t0[0].easing, EasingKind::Hold);
    assert!(
        (fc.evaluate_property(KeyframeProperty::Opacity, 0)
            .expect("op 0")
            - 0.5)
            .abs()
            < 1e-6
    );
    assert!(
        (fc.evaluate_property(KeyframeProperty::Opacity, 500)
            .expect("op 500")
            - 0.75)
            .abs()
            < 1e-6
    );
    assert!(
        (fc.evaluate_property(KeyframeProperty::Opacity, 1000)
            .expect("op 1000")
            - 1.0)
            .abs()
            < 1e-6
    );
    assert!(
        (fc.evaluate_property(KeyframeProperty::PanX, 0)
            .expect("px 0")
            - 0.2)
            .abs()
            < 1e-6
    );
    assert!(
        (fc.evaluate_property(KeyframeProperty::PanX, 500)
            .expect("px 500")
            - 0.2)
            .abs()
            < 1e-6
    );
    assert!(
        (fc.evaluate_property(KeyframeProperty::PanX, 999)
            .expect("px 999")
            - 0.2)
            .abs()
            < 1e-6
    );
    assert!(
        (fc.evaluate_property(KeyframeProperty::PanX, 1000)
            .expect("px 1000")
            - 0.8)
            .abs()
            < 1e-6
    );

    // 3.2 Decompose parity vs flatten (trim, transform, adjustment, mute, gain, fit_mode, side-tables, nested subtitles & adjustments).
    let c_out = base_clip("c_out", "out.mp4", 0, 500);
    let mut c_in = base_clip("c_in", "in.mp4", 800, 3000);
    c_in.transform = ClipTransform {
        zoom: 1.5,
        pan_x: 0.2,
        opacity: 0.8,
        ..ClipTransform::default()
    };
    c_in.adjustment = ClipColorAdjustment {
        exposure: 0.3,
        ..ClipColorAdjustment::default()
    };
    c_in.audio_gain_db = -3.0;
    c_in.fit_mode = Some(ClipFitMode::Contain);
    let mut def_dec_v = empty_track("v1", TrackKind::Video);
    def_dec_v.clips = vec![c_out, c_in.clone()];
    let mut def_dec_s = empty_track("sub_nested", TrackKind::Subtitle);
    def_dec_s.subtitle_cues = vec![
        make_cue("cue_out", 0, 400, "trimmed out"),
        make_cue("cue_mid", 700, 1500, "clamped"),
    ];
    let mut def_dec = empty_def("cmp_dec", 4000, vec![def_dec_v, def_dec_s]);
    def_dec.adjustment_clips = vec![
        AdjustmentClip::new("adj_out", "out", 0, 400),
        AdjustmentClip::new("adj_mid", "mid", 600, 2000),
    ];
    def_dec.audio_split_edits.push(AudioSplitEdit {
        clip_id: "c_out".to_string(),
        audio_lead_in_ms: 50,
        audio_trail_out_ms: 0,
        detached: false,
        detached_start_ms: None,
        detached_duration_ms: None,
        audio_source_path: None,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
    });
    def_dec.audio_split_edits.push(AudioSplitEdit {
        clip_id: "c_in".to_string(),
        audio_lead_in_ms: 0,
        audio_trail_out_ms: 80,
        detached: false,
        detached_start_ms: None,
        detached_duration_ms: None,
        audio_source_path: None,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
    });
    def_dec.speed_ramps.push(SpeedRampSpec::new(
        "c_out",
        vec![SpeedRampSegment::new(0, 500, 2.0)],
    ));
    def_dec.styled_transitions.push(StyledTransitionSpec {
        clip_id: "c_out".to_string(),
        style: TransitionStyle::CrossDissolve,
        duration_ms: 100,
        intensity: 1.0,
        color_hex: None,
        angle_deg: None,
    });

    let mut pv_dec = empty_track("v1", TrackKind::Video);
    let mut proxy_dec = base_clip("proxy_dec", "compound://cmp_dec", 5000, 1200);
    proxy_dec.source_in_ms = 1000;
    proxy_dec.transform = ClipTransform {
        zoom: 1.2,
        pan_x: -0.1,
        opacity: 0.5,
        ..ClipTransform::default()
    };
    proxy_dec.adjustment = ClipColorAdjustment {
        exposure: 0.4,
        ..ClipColorAdjustment::default()
    };
    proxy_dec.muted = true;
    proxy_dec.volume_db = 2.0;
    proxy_dec.audio_gain_db = -1.5;
    proxy_dec.fit_mode = Some(ClipFitMode::Cover);
    pv_dec.clips.push(proxy_dec);

    // Pre-populate colliding cue & adjustment IDs on parent sequence.
    let mut ps_dec = empty_track("sub_nested", TrackKind::Subtitle);
    ps_dec
        .subtitle_cues
        .push(make_cue("cue_mid", 0, 500, "parent existing"));
    let mut seq_dec = seq_with_tracks(vec![pv_dec, ps_dec]);
    seq_dec
        .adjustment_clips
        .push(AdjustmentClip::new("adj_mid", "parent_adj", 0, 500));
    seq_dec
        .compound_definitions
        .insert("cmp_dec".to_string(), def_dec);

    let flat_ref = seq_dec.flatten_compound_clips();
    let flat_leaf = &flat_ref.tracks[0].clips[0];
    let restored_refs = seq_dec
        .decompose_compound_clip("v1", "proxy_dec")
        .expect("decompose trimmed proxy");
    assert_eq!(restored_refs.len(), 1);
    let (_, dec_leaf) = seq_dec.find_clip("c_in").expect("restored c_in");
    assert!(
        seq_dec.find_clip("c_out").is_none(),
        "trimmed-out clip must not resurrect"
    );
    assert_eq!(dec_leaf.start_ms, flat_leaf.start_ms);
    assert_eq!(dec_leaf.duration_ms, flat_leaf.duration_ms);
    assert_eq!(dec_leaf.source_in_ms, flat_leaf.source_in_ms);
    assert_eq!(dec_leaf.transform, flat_leaf.transform);
    assert_eq!(dec_leaf.adjustment, flat_leaf.adjustment);
    assert_eq!(dec_leaf.muted, flat_leaf.muted);
    assert_eq!(dec_leaf.fit_mode, flat_leaf.fit_mode);
    assert!((dec_leaf.audio_gain_db - flat_leaf.audio_gain_db).abs() < 1e-9);
    assert_eq!(seq_dec.audio_split_edits.len(), 1);
    assert_eq!(seq_dec.audio_split_edits[0].clip_id, "c_in");
    assert!(seq_dec.speed_ramps.is_empty());
    assert!(seq_dec.styled_transitions.is_empty());

    let sub_track = seq_dec
        .tracks
        .iter()
        .find(|t| t.id == "sub_nested")
        .expect("restored subtitle track");
    assert_eq!(
        sub_track.subtitle_cues.len(),
        2,
        "parent colliding cue + restored cue must both remain"
    );
    assert!(sub_track
        .subtitle_cues
        .iter()
        .any(|c| c.text == "parent existing"));
    let restored_cue = sub_track
        .subtitle_cues
        .iter()
        .find(|c| c.text == "clamped")
        .expect("clamped nested cue");
    assert_eq!((restored_cue.start_ms, restored_cue.end_ms), (5000, 5500));

    assert_eq!(
        seq_dec.adjustment_clips.len(),
        2,
        "parent colliding adj + restored adj must both remain"
    );
    let restored_adj = seq_dec
        .adjustment_clips
        .iter()
        .find(|a| a.name == "mid")
        .expect("restored adjustment");
    assert_eq!(
        (restored_adj.start_ms, restored_adj.duration_ms),
        (5000, 1200)
    );

    // Untrimmed default proxy preserves exact rational frame timing & fields.
    let rate = RationalFps::FPS_23_976;
    let mut ut_child = base_clip("ut_c", "u.mp4", 0, 1001);
    ut_child.start_frame = Some(10);
    ut_child.duration_frames = Some(24);
    ut_child.source_in_frame = Some(5);
    ut_child.fade_in_ms = 120;
    ut_child.fade_out_ms = 150;
    ut_child.transition_in = Some(TransitionSpec {
        kind: TransitionKind::Fade,
        duration_ms: 200,
    });
    ut_child.keyframes.push(KeyframeSpec {
        id: "ut_kf".to_string(),
        property: KeyframeProperty::Opacity,
        time_ms: 200,
        value: 0.7,
        easing: EasingKind::Linear,
    });
    ut_child.sync_ms_from_frames_rational(rate);
    let mut ut_nv = empty_track("v1", TrackKind::Video);
    ut_nv.clips.push(ut_child.clone());
    let mut ut_pv = empty_track("v1", TrackKind::Video);
    let mut ut_proxy = base_clip("ut_p", "compound://cmp_ut", 0, 2000);
    ut_proxy.start_frame = Some(100);
    ut_proxy.duration_frames = Some(48);
    ut_proxy.sync_ms_from_frames_rational(rate);
    ut_pv.clips.push(ut_proxy.clone());
    let mut seq_ut = TimelineSequence::default_studio_layout("ut".to_string(), 1280, 720, 24);
    seq_ut.fps_num = Some(rate.num);
    seq_ut.fps_den = Some(rate.den);
    seq_ut.tracks = vec![ut_pv];
    seq_ut
        .compound_definitions
        .insert("cmp_ut".to_string(), empty_def("cmp_ut", 2000, vec![ut_nv]));
    seq_ut
        .decompose_compound_clip("v1", "ut_p")
        .expect("untrimmed decompose");
    let (_, ut_restored) = seq_ut.find_clip("ut_c").expect("ut_c");
    assert_eq!(ut_restored.start_frame, Some(110));
    assert_eq!(ut_restored.duration_frames, Some(24));
    assert_eq!(ut_restored.source_in_frame, Some(5));
    assert_eq!(ut_restored.start_ms, rate.frame_to_time_ms(110));
    assert_eq!(
        ut_restored.duration_ms,
        rate.frame_to_time_ms(134) - rate.frame_to_time_ms(110)
    );
    assert_eq!(ut_restored.keyframes, ut_child.keyframes);
    assert_eq!(ut_restored.fade_in_ms, 120);
    assert_eq!(ut_restored.fade_out_ms, 150);
    assert_eq!(ut_restored.transition_in, ut_child.transition_in);

    // 3.3 Track merge boundaries: video per-field isolation + audio exact vs suffix match.
    for diff in ["volume_db", "gain_db", "pan", "solo"] {
        let mut nv_m = empty_track("v1", TrackKind::Video);
        match diff {
            "volume_db" => nv_m.volume_db = -6.0,
            "gain_db" => nv_m.gain_db = -3.0,
            "pan" => nv_m.pan = -0.5,
            "solo" => nv_m.solo = true,
            _ => unreachable!(),
        }
        nv_m.clips.push(base_clip("vc", "v.mp4", 0, 1000));
        let mut pv_m = empty_track("v1", TrackKind::Video);
        pv_m.clips.push(base_clip("vp", "compound://cm", 0, 1000));
        let mut seq_m = seq_with_tracks(vec![pv_m]);
        seq_m
            .compound_definitions
            .insert("cm".to_string(), empty_def("cm", 1000, vec![nv_m]));
        let flat_m = seq_m.flatten_compound_clips();
        assert_eq!(
            flat_m.tracks.len(),
            2,
            "video track with different {diff} must not merge"
        );
    }

    // Audio suffix collision vs exact ID merge.
    let mut pa = empty_track("bgm", TrackKind::AudioBgm);
    pa.clips.push(base_clip("parent_bgm", "p.wav", 0, 1000));
    let mut pv_a = empty_track("v1", TrackKind::Video);
    pv_a.clips
        .push(base_clip("ha", "compound://ca", 2000, 1000));
    let mut na_sub = empty_track("sub_bgm", TrackKind::AudioBgm);
    na_sub.clips.push(base_clip("sub_c", "s.wav", 0, 1000));
    let mut na_exact = empty_track("bgm", TrackKind::AudioBgm);
    na_exact.clips.push(base_clip("exact_c", "e.wav", 0, 1000));
    let mut seq_am = seq_with_tracks(vec![pv_a, pa]);
    seq_am.compound_definitions.insert(
        "ca".to_string(),
        empty_def("ca", 1000, vec![na_sub, na_exact]),
    );
    let flat_am = seq_am.flatten_compound_clips();
    let bgm_parent = flat_am
        .tracks
        .iter()
        .find(|t| t.id == "bgm")
        .expect("parent bgm");
    assert_eq!(
        bgm_parent.clips.len(),
        2,
        "exact 'bgm' track should merge into parent 'bgm'"
    );
    assert!(bgm_parent.clips.iter().any(|c| c.source_path == "e.wav"));
    assert!(
        flat_am
            .tracks
            .iter()
            .any(|t| t.id != "bgm" && t.clips.iter().any(|c| c.source_path == "s.wav")),
        "'sub_bgm' must stay separate and not merge into 'bgm'"
    );

    // 3.4 Untrimmed proxy duration_frames sync (grow & shrink) + create_compound_clip rational overlap.
    let mut sy_nv = empty_track("v1", TrackKind::Video);
    sy_nv.clips.push(base_clip("sy_leaf", "s.mp4", 0, 2000));
    let mut sy_pv = empty_track("v1", TrackKind::Video);
    let mut sy_framed = base_clip("sy_p_framed", "compound://cmp_sy", 0, 2000);
    sy_framed.start_frame = Some(0);
    sy_framed.duration_frames = Some(rate.duration_ms_to_frame_count(2000).max(1));
    let sy_unframed = base_clip("sy_p_unframed", "compound://cmp_sy", 10_000, 2000);
    sy_pv.clips = vec![sy_framed, sy_unframed];
    let mut seq_sy = TimelineSequence::default_studio_layout("sy".to_string(), 1280, 720, 24);
    seq_sy.fps_num = Some(rate.num);
    seq_sy.fps_den = Some(rate.den);
    seq_sy.tracks = vec![sy_pv];
    seq_sy
        .compound_definitions
        .insert("cmp_sy".to_string(), empty_def("cmp_sy", 2000, vec![sy_nv]));

    // Grow to 3000ms.
    seq_sy
        .update_compound_nested_clip(
            "cmp_sy",
            "v1",
            "sy_leaf",
            NestedClipPatch {
                duration_ms: Some(3000),
                ..Default::default()
            },
        )
        .expect("grow nested");
    let (_, p_framed) = seq_sy.find_clip("sy_p_framed").expect("framed proxy");
    let (_, p_unframed) = seq_sy.find_clip("sy_p_unframed").expect("unframed proxy");
    assert_eq!(p_framed.duration_ms, 3000);
    assert_eq!(
        p_framed.duration_frames,
        Some(rate.duration_ms_to_frame_count(3000).max(1))
    );
    assert_eq!(p_unframed.duration_frames, None);

    // Shrink to 1000ms.
    seq_sy
        .update_compound_nested_clip(
            "cmp_sy",
            "v1",
            "sy_leaf",
            NestedClipPatch {
                duration_ms: Some(1000),
                ..Default::default()
            },
        )
        .expect("shrink nested");
    let (_, p_framed2) = seq_sy.find_clip("sy_p_framed").expect("framed proxy");
    assert_eq!(p_framed2.duration_ms, 1000);
    assert_eq!(
        p_framed2.duration_frames,
        Some(rate.duration_ms_to_frame_count(1000).max(1))
    );

    // create_compound_clip rational overlap boundary:
    // existing has end_ms() == 1000, but effective_end_ms_rational(rate) > 1000 (e.g. frame range 0..30 -> 1251ms).
    let mut ov_v = empty_track("v1", TrackKind::Video);
    let mut existing = base_clip("existing_rat", "e.mp4", 0, 1000);
    existing.start_frame = Some(0);
    existing.duration_frames = Some(30);
    assert!(existing.end_ms() <= 1100 && 1100 < existing.effective_end_ms_rational(rate));
    let target = base_clip("target_sel", "t.mp4", 1100, 500);
    ov_v.clips = vec![existing, target];
    let mut seq_ov = TimelineSequence::default_studio_layout("ov".to_string(), 1280, 720, 24);
    seq_ov.fps_num = Some(rate.num);
    seq_ov.fps_den = Some(rate.den);
    seq_ov.tracks = vec![ov_v];
    let ov_snap = seq_ov.clone();
    assert!(seq_ov
        .create_compound_clip(CreateCompoundClipSpec {
            compound_id: Some("cmp_ov".to_string()),
            name: Some("ov".to_string()),
            selections: vec![CompoundClipSelectionRef {
                track_id: "v1".to_string(),
                clip_id: "target_sel".to_string(),
            }],
        })
        .is_err());
    assert_eq!(seq_ov, ov_snap);
}

#[test]
fn scenario_4_preview_cache_header_dependencies_invalidation_resampling_and_budget_guards() {
    // 4.1 Extended ftyp header validation.
    let mut hdr_ext_zero = [0_u8; 16];
    hdr_ext_zero[0..4].copy_from_slice(&1_u32.to_be_bytes());
    hdr_ext_zero[4..8].copy_from_slice(b"ftyp");
    assert!(!is_valid_mp4_header_bytes(&hdr_ext_zero));

    let mut hdr_ext_15 = hdr_ext_zero;
    hdr_ext_15[8..16].copy_from_slice(&15_u64.to_be_bytes());
    assert!(!is_valid_mp4_header_bytes(&hdr_ext_15));

    let mut hdr_ext_16 = hdr_ext_zero;
    hdr_ext_16[8..16].copy_from_slice(&16_u64.to_be_bytes());
    assert!(is_valid_mp4_header_bytes(&hdr_ext_16));

    let mut hdr_15 = [0_u8; 16];
    hdr_15[0..4].copy_from_slice(&15_u32.to_be_bytes());
    hdr_15[4..8].copy_from_slice(b"ftyp");
    assert!(!is_valid_mp4_header_bytes(&hdr_15));

    // 4.2 Transition-extended outgoing clip dependency & invalidation.
    let mut tv = empty_track("v1", TrackKind::Video);
    let out_clip = base_clip("out_tr", "out.mp4", 0, 1800);
    let mut in_clip = base_clip("in_tr", "in.mp4", 1800, 1000);
    in_clip.transition_in = Some(TransitionSpec {
        kind: TransitionKind::Fade,
        duration_ms: 800,
    });
    let far_clip = base_clip("far", "far.mp4", 4000, 2000);
    tv.clips = vec![out_clip, in_clip, far_clip];
    let seq_tr = seq_with_tracks(vec![tv]);

    let deps = PreviewCachePlanner::collect_segment_dependencies(&seq_tr, 2000);
    assert!(deps[0].source_paths.contains(&"out.mp4".to_string()));
    assert!(deps[1].source_paths.contains(&"out.mp4".to_string()));

    let fps_before = fp_map(vec![
        make_fp("out.mp4", 100, 1, "hash_v1"),
        make_fp("in.mp4", 100, 1, "hash_in"),
        make_fp("far.mp4", 100, 1, "hash_far"),
    ]);
    let fps_after = fp_map(vec![
        make_fp("out.mp4", 100, 1, "hash_v2"),
        make_fp("in.mp4", 100, 1, "hash_in"),
        make_fp("far.mp4", 100, 1, "hash_far"),
    ]);
    let plan_before =
        PreviewCachePlanner::build_plan(&seq_tr, 320, 180, None, 2000, &fps_before, |_| {
            PreviewCacheSegmentState::Ready
        });
    let plan_after =
        PreviewCachePlanner::build_plan(&seq_tr, 320, 180, None, 2000, &fps_after, |_| {
            PreviewCacheSegmentState::Pending
        });
    let report = PreviewCachePlanner::analyze_invalidation(
        &plan_before,
        &plan_after,
        &seq_tr,
        &["out.mp4".to_string()],
    );
    assert_eq!(report.impacted_by_source.get("out.mp4"), Some(&vec![0, 1]));
    assert!(report.invalidated_indices.contains(&0));
    assert!(report.invalidated_indices.contains(&1));
    assert!(report.reused_indices.contains(&2));
    assert_eq!(report.stale_hash_count, 0);

    // Worst-case analyze_invalidation perf with 1,200 reused segments touching changed paths.
    let seg_count = 1_200u32;
    let mut big_v = empty_track("v1", TrackKind::Video);
    big_v
        .clips
        .push(base_clip("big_c", "big.mp4", 0, seg_count * 2000));
    let big_seq = seq_with_tracks(vec![big_v]);
    let big_segments: Vec<PreviewCacheSegmentStatus> = (0..seg_count)
        .map(|i| PreviewCacheSegmentStatus {
            index: i,
            start_ms: i * 2000,
            end_ms: (i + 1) * 2000,
            hash: format!("h_{i}"),
            state: PreviewCacheSegmentState::Ready,
            media_url: None,
        })
        .collect();
    let big_plan = PreviewCachePlan {
        project_id: "big".to_string(),
        width: 320,
        height: 180,
        fps: 30,
        segment_duration_ms: 2000,
        total_duration_ms: seg_count * 2000,
        ready_count: seg_count,
        total_count: seg_count,
        segments: big_segments,
    };
    let t_perf = Instant::now();
    let big_rep = PreviewCachePlanner::analyze_invalidation(
        &big_plan,
        &big_plan,
        &big_seq,
        &["big.mp4".to_string()],
    );
    assert!(t_perf.elapsed().as_millis() < 500);
    assert_eq!(big_rep.stale_hash_count, seg_count);

    // 4.3 Selective invalidation: subtitle z-order, particle override history, depth plane scope, extremes, empty content_hash.
    let mut sv_bg = empty_track("v1", TrackKind::Video);
    sv_bg.clips.push(base_clip("bg", "bg.mp4", 0, 6000));
    let mut sub_a = empty_track("sub_a", TrackKind::Subtitle);
    sub_a.subtitle_cues.push(make_cue("cue_a", 0, 1500, "A"));
    let mut sub_b = empty_track("sub_b", TrackKind::Subtitle);
    sub_b.subtitle_cues.push(make_cue("cue_b", 0, 1500, "B"));
    let seq_sub_1 = seq_with_tracks(vec![sv_bg.clone(), sub_a.clone(), sub_b.clone()]);
    let seq_sub_2 = seq_with_tracks(vec![sv_bg.clone(), sub_b, sub_a]);
    let p_sub_1 =
        PreviewCachePlanner::build_plan(&seq_sub_1, 320, 180, None, 2000, &BTreeMap::new(), |_| {
            PreviewCacheSegmentState::Pending
        });
    let p_sub_2 =
        PreviewCachePlanner::build_plan(&seq_sub_2, 320, 180, None, 2000, &BTreeMap::new(), |_| {
            PreviewCacheSegmentState::Pending
        });
    assert_ne!(p_sub_1.segments[0].hash, p_sub_2.segments[0].hash);
    assert_eq!(p_sub_1.segments[1].hash, p_sub_2.segments[1].hash);
    assert_eq!(p_sub_1.segments[2].hash, p_sub_2.segments[2].hash);

    // Particle density override history.
    let mut seq_pt_base = seq_with_tracks(vec![sv_bg.clone()]);
    seq_pt_base.particle_layers.push(ParticleLayer {
        id: "pl1".to_string(),
        name: "snow".to_string(),
        enabled: true,
        kind: ParticleKind::default(),
        depth: ParticleLayerDepth::default(),
        start_ms: 0,
        duration_ms: 6000,
        seed: 1,
        density: 20,
        angle_deg: 0.0,
        wind_speed: 0.0,
        size_px: 4.0,
        speed: 1.0,
        opacity: 1.0,
        color_hex: "#ffffff".to_string(),
        density_overrides: vec![
            ParticleDensityOverride {
                id: "ov_early".to_string(),
                start_ms: 0,
                end_ms: 2000,
                density: 10,
            },
            ParticleDensityOverride {
                id: "ov_late".to_string(),
                start_ms: 4000,
                end_ms: 6000,
                density: 20,
            },
        ],
    });
    let mut seq_pt_early = seq_pt_base.clone();
    seq_pt_early.particle_layers[0].density_overrides[0].density = 80;
    let mut seq_pt_late = seq_pt_base.clone();
    seq_pt_late.particle_layers[0].density_overrides[1].density = 90;
    let p_pt_base = PreviewCachePlanner::build_plan(
        &seq_pt_base,
        320,
        180,
        None,
        2000,
        &BTreeMap::new(),
        |_| PreviewCacheSegmentState::Pending,
    );
    let p_pt_early = PreviewCachePlanner::build_plan(
        &seq_pt_early,
        320,
        180,
        None,
        2000,
        &BTreeMap::new(),
        |_| PreviewCacheSegmentState::Pending,
    );
    let p_pt_late = PreviewCachePlanner::build_plan(
        &seq_pt_late,
        320,
        180,
        None,
        2000,
        &BTreeMap::new(),
        |_| PreviewCacheSegmentState::Pending,
    );
    assert_ne!(p_pt_base.segments[0].hash, p_pt_early.segments[0].hash);
    assert_ne!(p_pt_base.segments[1].hash, p_pt_early.segments[1].hash);
    assert_ne!(p_pt_base.segments[2].hash, p_pt_early.segments[2].hash);
    assert_eq!(p_pt_base.segments[0].hash, p_pt_late.segments[0].hash);
    assert_eq!(p_pt_base.segments[1].hash, p_pt_late.segments[1].hash);
    assert_ne!(p_pt_base.segments[2].hash, p_pt_late.segments[2].hash);

    // Depth plane scoping.
    let mut dv = empty_track("v1", TrackKind::Video);
    dv.clips = vec![
        base_clip("d0", "d0.mp4", 0, 2000),
        base_clip("d1", "d1.mp4", 2000, 2000),
        base_clip("d2", "d2.mp4", 4000, 2000),
    ];
    let mut seq_dp = seq_with_tracks(vec![dv]);
    seq_dp.depth_camera = Some(DepthCameraSpec {
        enabled: true,
        ..DepthCameraSpec::default()
    });
    seq_dp.clip_depth_planes.insert(
        "d2".to_string(),
        ClipDepthPlaneSpec {
            enabled: true,
            depth_z: 0.5,
            ..ClipDepthPlaneSpec::default()
        },
    );
    let mut seq_dp_mod = seq_dp.clone();
    seq_dp_mod
        .clip_depth_planes
        .get_mut("d2")
        .expect("d2 plane")
        .depth_z = 2.0;
    let p_dp1 =
        PreviewCachePlanner::build_plan(&seq_dp, 320, 180, None, 2000, &BTreeMap::new(), |_| {
            PreviewCacheSegmentState::Pending
        });
    let p_dp2 = PreviewCachePlanner::build_plan(
        &seq_dp_mod,
        320,
        180,
        None,
        2000,
        &BTreeMap::new(),
        |_| PreviewCacheSegmentState::Pending,
    );
    assert_eq!(p_dp1.segments[0].hash, p_dp2.segments[0].hash);
    assert_eq!(p_dp1.segments[1].hash, p_dp2.segments[1].hash);
    assert_ne!(p_dp1.segments[2].hash, p_dp2.segments[2].hash);

    // Extreme u32::MAX range & empty content_hash fallback.
    let mut ext_v = empty_track("v1", TrackKind::Video);
    ext_v
        .clips
        .push(base_clip("ext", "ext.mp4", u32::MAX - 10, 100));
    let seq_ext = seq_with_tracks(vec![ext_v]);
    let p_ext = PreviewCachePlanner::build_plan(
        &seq_ext,
        320,
        180,
        None,
        u32::MAX,
        &BTreeMap::new(),
        |_| PreviewCacheSegmentState::Pending,
    );
    assert_eq!(p_ext.segments.len(), 1);
    assert_eq!(p_ext.segments[0].end_ms, u32::MAX);

    let empty_fp1 = fp_map(vec![make_fp("bg.mp4", 100, 1000, "")]);
    let empty_fp2 = fp_map(vec![make_fp("bg.mp4", 101, 1000, "")]);
    let empty_fp3 = fp_map(vec![make_fp("bg.mp4", 100, 2000, "")]);
    let seq_fp = seq_with_tracks(vec![sv_bg]);
    let h1 = PreviewCachePlanner::build_plan(&seq_fp, 320, 180, None, 2000, &empty_fp1, |_| {
        PreviewCacheSegmentState::Pending
    })
    .segments[0]
        .hash
        .clone();
    let h2 = PreviewCachePlanner::build_plan(&seq_fp, 320, 180, None, 2000, &empty_fp2, |_| {
        PreviewCacheSegmentState::Pending
    })
    .segments[0]
        .hash
        .clone();
    let h3 = PreviewCachePlanner::build_plan(&seq_fp, 320, 180, None, 2000, &empty_fp3, |_| {
        PreviewCacheSegmentState::Pending
    })
    .segments[0]
        .hash
        .clone();
    assert_ne!(h1, h2);
    assert_ne!(h1, h3);

    // 4.4 Hold keyframes trailing endpoint & 3D camera hold + smooth span resampling.
    let mut c_hold = base_clip("c_hold", "h.mp4", 0, 10_000);
    c_hold.keyframes = vec![
        KeyframeSpec {
            id: "l1".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: 0,
            value: 0.0,
            easing: EasingKind::Linear,
        },
        KeyframeSpec {
            id: "l2".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: 6000,
            value: 0.6,
            easing: EasingKind::Linear,
        },
        KeyframeSpec {
            id: "hd".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: 8000,
            value: 0.9,
            easing: EasingKind::Hold,
        },
    ];
    let mut hv = empty_track("v1", TrackKind::Video);
    hv.clips.push(c_hold.clone());
    let seq_hold = seq_with_tracks(vec![hv]);
    let sliced_hold = slice_sequence_for_preview_segment(&seq_hold, 2500, 3500);
    let sc = &sliced_hold.sequence.tracks[0].clips[0];
    let end_val = sc
        .evaluate_property(KeyframeProperty::PanX, 1000)
        .expect("end val");
    let expected_end = c_hold
        .evaluate_property(KeyframeProperty::PanX, 3500)
        .expect("orig end");
    assert!((end_val - expected_end).abs() < 1e-6);

    // True Hold span with no in-window keyframe stays flat (not smeared).
    let mut c_true_hold = base_clip("c_th", "h.mp4", 0, 10_000);
    c_true_hold.keyframes = vec![
        KeyframeSpec {
            id: "th1".to_string(),
            property: KeyframeProperty::Opacity,
            time_ms: 0,
            value: 0.25,
            easing: EasingKind::Hold,
        },
        KeyframeSpec {
            id: "th2".to_string(),
            property: KeyframeProperty::Opacity,
            time_ms: 8000,
            value: 0.9,
            easing: EasingKind::Linear,
        },
    ];
    let mut thv = empty_track("v1", TrackKind::Video);
    thv.clips.push(c_true_hold);
    let sliced_th = slice_sequence_for_preview_segment(&seq_with_tracks(vec![thv]), 2500, 4000);
    let thc = &sliced_th.sequence.tracks[0].clips[0];
    assert!(
        (thc.evaluate_property(KeyframeProperty::Opacity, 0)
            .expect("0")
            - 0.25)
            .abs()
            < 1e-6
    );
    assert!(
        (thc.evaluate_property(KeyframeProperty::Opacity, 750)
            .expect("mid")
            - 0.25)
            .abs()
            < 1e-6
    );
    assert!(
        (thc.evaluate_property(KeyframeProperty::Opacity, 1500)
            .expect("end")
            - 0.25)
            .abs()
            < 1e-6
    );

    // 3D camera with both smooth EaseInOut span and a hold cut.
    let mut m3d_clip = base_clip("m3d", "model.glb", 0, 10_000);
    m3d_clip.start_ms = 0;
    let m3d_spec = Model3dClipSpec {
        camera_keyframes: vec![
            Model3dCameraKeyframeSpec {
                time_ms: 0,
                position: [0.0, 0.0, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::EaseInOut,
                hold: false,
            },
            Model3dCameraKeyframeSpec {
                time_ms: 5000,
                position: [5.0, 0.0, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
                hold: true,
            },
            Model3dCameraKeyframeSpec {
                time_ms: 7000,
                position: [10.0, 0.0, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
                hold: false,
            },
        ],
        ..Model3dClipSpec::default()
    };
    let mut mv = empty_track("v1", TrackKind::Video);
    mv.clips.push(m3d_clip);
    let mut seq_m3d = seq_with_tracks(vec![mv]);
    seq_m3d
        .clip_model3d
        .insert("m3d".to_string(), m3d_spec.clone());
    // Smooth truncated EaseInOut span [2500, 4000).
    let sl_cam = slice_sequence_for_preview_segment(&seq_m3d, 2500, 4000);
    let cam_out = sl_cam.sequence.clip_model3d.get("m3d").expect("m3d spec");
    assert!(
        cam_out.camera_keyframes.len() >= 10,
        "curved span must be resampled"
    );
    let orig_mid = m3d_spec.evaluate_camera_at_ms(3250.0);
    let out_mid = cam_out.evaluate_camera_at_ms(750.0);
    assert!((out_mid.position[0] - orig_mid.position[0]).abs() < 1e-2);
    let orig_end = m3d_spec.evaluate_camera_at_ms(4000.0);
    let out_end = cam_out.evaluate_camera_at_ms(1500.0);
    assert!((out_end.position[0] - orig_end.position[0]).abs() < 1e-2);

    // Hold cut boundary around 7000ms inside [5500, 7500).
    let sl_cam_hold = slice_sequence_for_preview_segment(&seq_m3d, 5500, 7500);
    let cam_hold_out = sl_cam_hold
        .sequence
        .clip_model3d
        .get("m3d")
        .expect("m3d hold spec");
    assert!((cam_hold_out.evaluate_camera_at_ms(1499.0).position[0] - 5.0).abs() < 1e-6);
    assert!((cam_hold_out.evaluate_camera_at_ms(1500.0).position[0] - 10.0).abs() < 1e-6);

    // 4.5 Benchmark report guards for negative / NaN / Inf / invalid budgets.
    let valid_before = CacheMetricsSample {
        label: "before".to_string(),
        display_wait_ms: 2000.0,
        dropped_frames: 0,
        peak_memory_mb: 256.0,
        export_duration_ms: 3000.0,
        cached_segment_hits: 0,
        rendered_segment_count: 5,
        total_segment_count: 5,
    };
    let valid_after = CacheMetricsSample {
        label: "after".to_string(),
        display_wait_ms: 500.0,
        dropped_frames: 0,
        peak_memory_mb: 256.0,
        export_duration_ms: 2000.0,
        cached_segment_hits: 4,
        rendered_segment_count: 1,
        total_segment_count: 5,
    };
    let mut no_imp_budget = CacheBudgetThresholds::default_short_form();
    no_imp_budget.require_wait_improvement = false;

    let bad_cases: Vec<(
        CacheMetricsSample,
        CacheMetricsSample,
        CacheBudgetThresholds,
    )> = vec![
        (
            valid_before.clone(),
            CacheMetricsSample {
                display_wait_ms: -10.0,
                ..valid_after.clone()
            },
            no_imp_budget.clone(),
        ),
        (
            CacheMetricsSample {
                display_wait_ms: -5.0,
                ..valid_before.clone()
            },
            valid_after.clone(),
            no_imp_budget.clone(),
        ),
        (
            CacheMetricsSample {
                peak_memory_mb: -1.0,
                ..valid_before.clone()
            },
            valid_after.clone(),
            no_imp_budget.clone(),
        ),
        (
            CacheMetricsSample {
                export_duration_ms: -1.0,
                ..valid_before.clone()
            },
            valid_after.clone(),
            no_imp_budget.clone(),
        ),
        (
            CacheMetricsSample {
                display_wait_ms: f64::NAN,
                ..valid_before.clone()
            },
            CacheMetricsSample {
                peak_memory_mb: f64::INFINITY,
                ..valid_after.clone()
            },
            no_imp_budget.clone(),
        ),
        (
            valid_before.clone(),
            valid_after.clone(),
            CacheBudgetThresholds {
                max_display_wait_ms: f64::INFINITY,
                ..no_imp_budget.clone()
            },
        ),
        (
            valid_before.clone(),
            valid_after.clone(),
            CacheBudgetThresholds {
                max_peak_memory_mb: -1.0,
                ..no_imp_budget.clone()
            },
        ),
        (
            valid_before.clone(),
            valid_after.clone(),
            CacheBudgetThresholds {
                min_cache_hit_ratio_after_edit: f64::NAN,
                ..no_imp_budget.clone()
            },
        ),
        (
            valid_before.clone(),
            valid_after.clone(),
            CacheBudgetThresholds {
                min_cache_hit_ratio_after_edit: 1.5,
                ..no_imp_budget.clone()
            },
        ),
        (
            valid_before,
            valid_after,
            CacheBudgetThresholds {
                min_cache_hit_ratio_after_edit: 1e308,
                ..no_imp_budget
            },
        ),
    ];
    let mut seen_fails = BTreeSet::new();
    for (idx, (b, a, bud)) in bad_cases.into_iter().enumerate() {
        let rep = PreviewCachePlanner::evaluate_benchmark_report(
            "qa", 10_000, 320, 180, 30, b, a, bud, 0,
        );
        assert!(!rep.passed, "bad benchmark case #{idx} must fail");
        assert_all_verdicts_finite(&rep);
        seen_fails.insert(idx);
    }
    assert_eq!(seen_fails.len(), 10);

    // Rational compound_ranges (`includes_compound_clip`), slice rational-end parity,
    // depth plane on transition-extended outgoing clip, and rational FPS hash invalidation.
    let rate = RationalFps::FPS_23_976;
    let mut cr_v = empty_track("v1", TrackKind::Video);
    let mut cr_proxy = base_clip("cr_p", "compound://cmp_cr", 0, 1900);
    cr_proxy.start_frame = Some(0);
    cr_proxy.duration_frames = Some(50); // ~2085ms > 2000ms segment boundary
    let mut cr_leaf_v = empty_track("v1", TrackKind::Video);
    cr_leaf_v.clips.push(base_clip("cr_l", "leaf.mp4", 0, 1900));
    cr_v.clips.push(cr_proxy);
    cr_v.clips.push(base_clip("cr_tail", "tail.mp4", 2100, 500));
    let mut seq_cr = TimelineSequence::default_studio_layout("cr".to_string(), 320, 180, 24);
    seq_cr.fps_num = Some(rate.num);
    seq_cr.fps_den = Some(rate.den);
    seq_cr.tracks = vec![cr_v];
    seq_cr.compound_definitions.insert(
        "cmp_cr".to_string(),
        empty_def("cmp_cr", 2100, vec![cr_leaf_v]),
    );
    let cr_deps = PreviewCachePlanner::collect_segment_dependencies(&seq_cr, 2000);
    assert!(cr_deps.len() >= 2 && cr_deps[1].includes_compound_clip);

    // Slice parity for fractional-FPS clip extending past end_ms() into [2000, 4000).
    let mut sr_v = empty_track("v1", TrackKind::Video);
    let mut sr_clip = base_clip("sr_c", "sr.mp4", 0, 1900);
    sr_clip.start_frame = Some(0);
    sr_clip.duration_frames = Some(50); // ~2085ms > 2000ms
    sr_v.clips.push(sr_clip);
    let mut seq_sr = TimelineSequence::default_studio_layout("sr".to_string(), 320, 180, 24);
    seq_sr.fps_num = Some(rate.num);
    seq_sr.fps_den = Some(rate.den);
    seq_sr.tracks = vec![sr_v];
    let sliced_sr = slice_sequence_for_preview_segment(&seq_sr, 2000, 4000);
    assert!(
        sliced_sr.sequence.tracks[0]
            .clips
            .iter()
            .any(|c| c.id == "sr_c"),
        "slice must include clip whose rational end crosses into segment 1"
    );

    // Depth plane on transition-extended outgoing clip invalidates segment 1.
    let mut dtr_v = empty_track("v1", TrackKind::Video);
    dtr_v.clips.push(base_clip("d_out", "dout.mp4", 0, 1800));
    let mut d_in = base_clip("d_in", "din.mp4", 1800, 1000);
    d_in.transition_in = Some(TransitionSpec {
        kind: TransitionKind::Fade,
        duration_ms: 800,
    });
    dtr_v.clips.push(d_in);
    let mut seq_dtr = seq_with_tracks(vec![dtr_v]);
    seq_dtr.depth_camera = Some(DepthCameraSpec {
        enabled: true,
        ..DepthCameraSpec::default()
    });
    seq_dtr.clip_depth_planes.insert(
        "d_out".to_string(),
        ClipDepthPlaneSpec {
            enabled: true,
            depth_z: 0.5,
            ..ClipDepthPlaneSpec::default()
        },
    );
    let mut seq_dtr2 = seq_dtr.clone();
    seq_dtr2
        .clip_depth_planes
        .get_mut("d_out")
        .expect("d_out plane")
        .depth_z = 2.0;
    let p_dtr1 =
        PreviewCachePlanner::build_plan(&seq_dtr, 320, 180, None, 2000, &BTreeMap::new(), |_| {
            PreviewCacheSegmentState::Pending
        });
    let p_dtr2 =
        PreviewCachePlanner::build_plan(&seq_dtr2, 320, 180, None, 2000, &BTreeMap::new(), |_| {
            PreviewCacheSegmentState::Pending
        });
    assert_ne!(p_dtr1.segments[0].hash, p_dtr2.segments[0].hash);
    assert_ne!(p_dtr1.segments[1].hash, p_dtr2.segments[1].hash);

    // Rational fps_num / fps_den change invalidates segment hash.
    let mut seq_fps_a = TimelineSequence::default_studio_layout("fps".to_string(), 320, 180, 24);
    let mut fps_v = empty_track("v1", TrackKind::Video);
    fps_v.clips.push(base_clip("fc", "fc.mp4", 0, 2000));
    seq_fps_a.tracks = vec![fps_v];
    seq_fps_a.fps_num = Some(24);
    seq_fps_a.fps_den = Some(1);
    let mut seq_fps_b = seq_fps_a.clone();
    seq_fps_b.fps_num = Some(24_000);
    seq_fps_b.fps_den = Some(1_001);
    let pf_a =
        PreviewCachePlanner::build_plan(&seq_fps_a, 320, 180, None, 2000, &BTreeMap::new(), |_| {
            PreviewCacheSegmentState::Pending
        });
    let pf_b =
        PreviewCachePlanner::build_plan(&seq_fps_b, 320, 180, None, 2000, &BTreeMap::new(), |_| {
            PreviewCacheSegmentState::Pending
        });
    assert_ne!(pf_a.segments[0].hash, pf_b.segments[0].hash);
}
