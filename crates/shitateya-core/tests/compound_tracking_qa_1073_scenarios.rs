//! 利用者シナリオ検証（Issue #1073）:
//! 複合クリップ（`compound.rs`）および被写体追従・手ブレ補正（`motion_tracking.rs`）の
//! 境界値・非有限値・`-0.0` 正規化・循環参照・重複識別子・オーバーフロー・往復一致保証。
//!
//! 正本: `docs/system/scenarios/compound-tracking-qa-1073.md`

use std::collections::BTreeMap;

use shitateya_core::features::timeline::domain::motion_tracking::{
    apply_tracked_mosaic_blur_rgba, compute_required_auto_crop_zoom, compute_stabilization_offsets,
    estimate_camera_motion_across_rgba_frames, evaluate_stabilization_transform,
    evaluate_track_pin_offset, evaluate_tracked_position_with_overrides,
    track_region_across_rgba_frames, AnalysisRgbaFrame, CameraMotionSampleSpec,
    ClipMotionTrackSpec, ClipMotionTrackingSpec, ClipStabilizationSpec, MotionTrackAttachmentSpec,
    MotionTrackManualOverrideSpec, MotionTrackOverrideKeyframeSpec, MotionTrackOverrideMode,
    MotionTrackPinSpec, StabilizationMode, StabilizationSmoothingKernel, TrackPointSpec,
    TrackingFollowTargetKind, TrackingRegionSpec,
};
use shitateya_core::features::timeline::domain::{
    compose_clip_adjustment, compose_clip_transform, detect_compound_cycle, ClipColorAdjustment,
    ClipSceneSettingRefs, ClipTransform, CompoundClipDefinition, CompoundClipSelectionRef,
    CreateCompoundClipSpec, DuplicateCompoundIndependentSpec, EffectKind, EffectSpec,
    NestedClipPatch, PlaceCompoundReferenceSpec, TimelineClip, TimelineSequence, TimelineTrack,
    TrackKind, COMPOUND_SOURCE_PREFIX, MAX_AUDIO_GAIN_DB, MIN_AUDIO_GAIN_DB,
};

fn is_neg_zero(v: f64) -> bool {
    v.to_bits() == (-0.0_f64).to_bits()
}

fn assert_clean_f64(v: f64, label: &str) {
    assert!(v.is_finite(), "{label} must be finite, got {v}");
    assert!(!is_neg_zero(v), "{label} must not be -0.0");
}

fn assert_clean_transform(t: &ClipTransform) {
    assert_clean_f64(t.crop_x, "crop_x");
    assert_clean_f64(t.crop_y, "crop_y");
    assert_clean_f64(t.crop_width, "crop_width");
    assert_clean_f64(t.crop_height, "crop_height");
    assert_clean_f64(t.zoom, "zoom");
    assert_clean_f64(t.pan_x, "pan_x");
    assert_clean_f64(t.pan_y, "pan_y");
    assert_clean_f64(t.rotation_deg, "rotation_deg");
    assert_clean_f64(t.opacity, "opacity");
    assert!(t.validate().is_ok(), "transform failed validate(): {t:?}");
}

fn assert_clean_adjustment(a: &ClipColorAdjustment) {
    assert_clean_f64(a.exposure, "exposure");
    assert_clean_f64(a.contrast, "contrast");
    assert_clean_f64(a.highlights, "highlights");
    assert_clean_f64(a.shadows, "shadows");
    assert_clean_f64(a.saturation, "saturation");
    assert_clean_f64(a.temperature, "temperature");
    assert_clean_f64(a.tint, "tint");
    assert!(a.validate().is_ok(), "adjustment failed validate(): {a:?}");
}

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
    let mut seq = TimelineSequence::default_studio_layout("qa1073".to_string(), 1280, 720, 30);
    seq.tracks = tracks;
    seq
}

fn make_track_point(frame_index: u32, time_ms: f64, x: f64, dx: f64) -> TrackPointSpec {
    TrackPointSpec {
        frame_index,
        time_ms,
        x,
        y: 20.0,
        center_x: x + 16.0,
        center_y: 36.0,
        dx,
        dy: 0.0,
        confidence: 1.0,
        lost: false,
    }
}

#[test]
fn scenario_1_compound_cycles_validation_id_collisions_and_non_destructive_decompose() {
    // 1.1 Self, 2-hop, and 3-hop cycles with whitespace-padded IDs.
    let mut defs = BTreeMap::new();
    let mut t_a = empty_track("v1", TrackKind::Video);
    t_a.clips.push(base_clip(
        "a_ref",
        &format!("{COMPOUND_SOURCE_PREFIX}b"),
        0,
        1000,
    ));
    defs.insert("a".to_string(), empty_def("a", 1000, vec![t_a]));
    let mut t_b = empty_track("v1", TrackKind::Video);
    t_b.clips.push(base_clip(
        "b_ref",
        &format!("{COMPOUND_SOURCE_PREFIX}c"),
        0,
        1000,
    ));
    defs.insert("b".to_string(), empty_def("b", 1000, vec![t_b]));
    let mut t_c = empty_track("v1", TrackKind::Video);
    t_c.clips.push(base_clip(
        "c_ref",
        &format!("{COMPOUND_SOURCE_PREFIX}a"),
        0,
        1000,
    ));
    defs.insert("c".to_string(), empty_def("c", 1000, vec![t_c]));
    assert_eq!(
        detect_compound_cycle(&defs, " a ", " a "),
        Some(vec!["a".to_string(), "a".to_string()])
    );
    assert_eq!(
        detect_compound_cycle(&defs, "a", " b "),
        Some(vec![
            "a".to_string(),
            "b".to_string(),
            "c".to_string(),
            "a".to_string()
        ])
    );

    // 1.2 Whitespace-padded definition id, empty track id, duplicate trimmed track id rejected.
    let mut t_ok = empty_track("v1", TrackKind::Video);
    t_ok.clips.push(base_clip("leaf_ok", "a.png", 0, 1000));
    let mut ws_def = empty_def(" cmp1 ", 1000, vec![t_ok.clone()]);
    assert!(ws_def.validate("cmp1").is_err());
    assert!(ws_def.validate(" cmp1 ").is_err());
    ws_def.id = "cmp1".to_string();
    assert!(ws_def.validate("cmp1").is_ok());

    let empty_track_id_def = empty_def("cmp_et", 1000, vec![empty_track("   ", TrackKind::Video)]);
    assert!(empty_track_id_def.validate("cmp_et").is_err());

    let dup_track_def = empty_def(
        "cmp_dt",
        1000,
        vec![
            empty_track("v1", TrackKind::Video),
            empty_track("v1 ", TrackKind::AudioBgm),
        ],
    );
    assert!(dup_track_def.validate("cmp_dt").is_err());

    // 1.3 Nested clip ID collisions rejected across create / duplicate / place; auto-ID avoids them.
    let mut parent_v1 = empty_track("v1", TrackKind::Video);
    parent_v1
        .clips
        .push(base_clip("parent_a", "p.mp4", 0, 1000));
    let mut seq = seq_with_tracks(vec![parent_v1]);
    let mut nested_t = empty_track("v1", TrackKind::Video);
    nested_t
        .clips
        .push(base_clip("compound_1", "nested.png", 0, 1000));
    seq.compound_definitions.insert(
        "existing_cmp".to_string(),
        empty_def("existing_cmp", 1000, vec![nested_t]),
    );

    let snap = seq.clone();
    assert!(seq
        .create_compound_clip(CreateCompoundClipSpec {
            compound_id: Some("compound_1".to_string()),
            name: Some("Colliding".to_string()),
            selections: vec![CompoundClipSelectionRef {
                track_id: "v1".to_string(),
                clip_id: "parent_a".to_string(),
            }],
        })
        .is_err());
    assert_eq!(seq, snap);

    assert!(seq
        .place_compound_clip_reference(PlaceCompoundReferenceSpec {
            compound_id: "existing_cmp".to_string(),
            target_track_id: "v1".to_string(),
            start_ms: 2000,
            clip_id: Some("compound_1".to_string()),
            ..Default::default()
        })
        .is_err());
    assert_eq!(seq, snap);

    assert!(seq
        .duplicate_compound_clip_independent(DuplicateCompoundIndependentSpec {
            source_compound_id: "existing_cmp".to_string(),
            target_track_id: "v1".to_string(),
            start_ms: 2000,
            new_compound_id: Some("compound_1".to_string()),
            ..Default::default()
        })
        .is_err());
    assert_eq!(seq, snap);

    let created = seq
        .create_compound_clip(CreateCompoundClipSpec {
            compound_id: None,
            name: Some("Auto".to_string()),
            selections: vec![CompoundClipSelectionRef {
                track_id: "v1".to_string(),
                clip_id: "parent_a".to_string(),
            }],
        })
        .expect("auto compound id must skip nested clip id compound_1");
    assert_ne!(created.id, "compound_1");
    assert!(seq.validate_compound_clips().is_ok());

    // 1.4 Decomposing a corrupted definition (nested compound clip / duplicate track id) keeps proxy intact.
    for bad_def in [
        {
            let mut tv = empty_track("v1", TrackKind::Video);
            tv.clips
                .push(base_clip("bad_nest", "compound://other", 0, 1000));
            empty_def("bad_cmp", 1000, vec![tv])
        },
        empty_def(
            "bad_cmp",
            1000,
            vec![
                empty_track("v1", TrackKind::Video),
                empty_track("v1 ", TrackKind::Video),
            ],
        ),
    ] {
        let mut pv = empty_track("v1", TrackKind::Video);
        pv.clips
            .push(base_clip("bad_proxy", "compound://bad_cmp", 0, 1000));
        let mut bad_seq = seq_with_tracks(vec![pv]);
        bad_seq
            .compound_definitions
            .insert("bad_cmp".to_string(), bad_def);
        bad_seq.clip_scene_settings.insert(
            "bad_proxy".to_string(),
            ClipSceneSettingRefs {
                location_id: Some("loc_1".to_string()),
                ..Default::default()
            },
        );
        let before = bad_seq.clone();
        assert!(bad_seq.decompose_compound_clip("v1", "bad_proxy").is_err());
        assert_eq!(bad_seq, before);
    }

    // 1.5 Empty selections & zero-duration clip rejection.
    let mut seq_empty = seq_with_tracks(vec![empty_track("v1", TrackKind::Video)]);
    assert!(seq_empty
        .create_compound_clip(CreateCompoundClipSpec {
            selections: Vec::new(),
            ..Default::default()
        })
        .is_err());
    let mut zv = empty_track("v1", TrackKind::Video);
    zv.clips.push(base_clip("z_clip", "a.mp4", 0, 0));
    let mut seq_zero = seq_with_tracks(vec![zv]);
    assert!(seq_zero
        .create_compound_clip(CreateCompoundClipSpec {
            selections: vec![CompoundClipSelectionRef {
                track_id: "v1".to_string(),
                clip_id: "z_clip".to_string(),
            }],
            ..Default::default()
        })
        .is_err());
}

#[test]
fn scenario_2_compound_neg_zero_u64_interval_speed_non_finite_merge_and_roundtrip() {
    // 2.1 compose_clip_transform & compose_clip_adjustment normalize -0.0 and handle extreme values.
    let neg_zero_t = ClipTransform {
        crop_x: -0.0,
        crop_y: -0.0,
        crop_width: 1.0,
        crop_height: 1.0,
        zoom: 1e308,
        pan_x: -0.0,
        pan_y: -0.0,
        rotation_deg: -0.0,
        opacity: -0.0,
    };
    let bad_t = ClipTransform {
        crop_x: f64::NAN,
        crop_y: f64::NEG_INFINITY,
        crop_width: f64::INFINITY,
        crop_height: f64::NAN,
        zoom: 1e308,
        pan_x: -1e308,
        pan_y: 1e308,
        rotation_deg: f64::INFINITY,
        opacity: 1.0,
    };
    let comp_t = compose_clip_transform(&neg_zero_t, &bad_t);
    assert_clean_transform(&comp_t);
    assert_eq!(comp_t.zoom, 10.0);
    assert_eq!(comp_t.opacity, 0.0);

    let comp_t_zero = compose_clip_transform(&neg_zero_t, &neg_zero_t);
    assert_clean_transform(&comp_t_zero);

    let neg_zero_a = ClipColorAdjustment {
        exposure: -0.0,
        contrast: -0.0,
        highlights: -0.0,
        shadows: -0.0,
        saturation: -0.0,
        temperature: -0.0,
        tint: -0.0,
    };
    let comp_a = compose_clip_adjustment(&neg_zero_a, &neg_zero_a);
    assert_clean_adjustment(&comp_a);

    // 2.2 u32::MAX overflow interval intersection uses exact u64 bounds (no false fade-out).
    let mut child_hi = base_clip("hi_child", "clip.mp4", u32::MAX - 100, 500);
    child_hi.fade_out_ms = 50;
    let mut nv_hi = empty_track("v1", TrackKind::Video);
    nv_hi.clips.push(child_hi);
    let mut pv_hi = empty_track("v1", TrackKind::Video);
    let mut ph_hi = base_clip("hi_host", "compound://cmp_hi", 0, 200);
    ph_hi.source_in_ms = u32::MAX - 100;
    pv_hi.clips.push(ph_hi);
    let mut seq_hi = seq_with_tracks(vec![pv_hi]);
    seq_hi
        .compound_definitions
        .insert("cmp_hi".to_string(), empty_def("cmp_hi", 500, vec![nv_hi]));
    let flat_hi = seq_hi.flatten_compound_clips();
    assert_eq!(flat_hi.tracks[0].clips.len(), 1);
    assert_eq!(flat_hi.tracks[0].clips[0].duration_ms, 200);
    assert_eq!(
        flat_hi.tracks[0].clips[0].fade_out_ms, 0,
        "true child end exceeds window end, so fade_out must be trimmed to 0"
    );

    // 2.3 Speed contract matching TimelineClip::effective_speed(): NaN -> 1.0, 0 / -Inf -> 0.1, +Inf -> 8.0.
    for (intensity, expected_source_in) in [
        (f64::NAN, 1000_u32),
        (0.0, 100_u32),
        (f64::NEG_INFINITY, 100_u32),
        (f64::INFINITY, 8000_u32),
    ] {
        let mut child_s = base_clip("spd_c", "video.mp4", 0, 4000);
        child_s.effects.push(EffectSpec {
            id: "spd".to_string(),
            kind: EffectKind::Speed,
            enabled: true,
            intensity,
            color_hex: None,
            secondary: None,
        });
        let mut nv = empty_track("v1", TrackKind::Video);
        nv.clips.push(child_s);
        let mut pv = empty_track("v1", TrackKind::Video);
        let mut ph = base_clip("h", "compound://cmp_s", 0, 2000);
        ph.source_in_ms = 1000;
        pv.clips.push(ph);
        let mut seq_s = seq_with_tracks(vec![pv]);
        seq_s
            .compound_definitions
            .insert("cmp_s".to_string(), empty_def("cmp_s", 4000, vec![nv]));
        let flat_s = seq_s.flatten_compound_clips();
        assert_eq!(
            flat_s.tracks[0].clips[0].source_in_ms, expected_source_in,
            "intensity={intensity}"
        );
    }

    // 2.4 Non-finite parent video & audio tracks must NOT absorb nested clips.
    let mut bad_parent_v = empty_track("v1", TrackKind::Video);
    bad_parent_v.volume_db = f64::NAN;
    bad_parent_v
        .clips
        .push(base_clip("hv", "compound://cmp_m", 0, 1000));
    let mut bad_parent_a = empty_track("a1", TrackKind::AudioBgm);
    bad_parent_a.gain_db = f64::INFINITY;
    let mut nv_m = empty_track("v1", TrackKind::Video);
    nv_m.clips.push(base_clip("cv", "a.png", 0, 1000));
    let mut na_m = empty_track("a1", TrackKind::AudioBgm);
    na_m.clips.push(base_clip("ca", "b.wav", 0, 1000));
    let mut seq_m = seq_with_tracks(vec![bad_parent_v, bad_parent_a]);
    seq_m.compound_definitions.insert(
        "cmp_m".to_string(),
        empty_def("cmp_m", 1000, vec![nv_m, na_m]),
    );
    let flat_m = seq_m.flatten_compound_clips();
    let orig_parent_v = flat_m
        .tracks
        .iter()
        .find(|t| t.id == "v1")
        .expect("original parent video track");
    assert_eq!(
        orig_parent_v.clips.len(),
        0,
        "corrupted parent video track must not absorb nested clips"
    );
    let synth_v = flat_m
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::Video && t.id.starts_with("__cmp_trk__"))
        .expect("sanitized synthetic video track");
    assert_clean_f64(synth_v.volume_db, "synth_v.volume_db");
    assert_clean_f64(synth_v.gain_db, "synth_v.gain_db");
    assert_clean_f64(synth_v.pan, "synth_v.pan");
    let orig_parent_a = flat_m
        .tracks
        .iter()
        .find(|t| t.id == "a1")
        .expect("original parent audio track");
    assert!(
        orig_parent_a.clips.is_empty(),
        "corrupted parent audio track must not absorb nested clips"
    );
    let synth_a = flat_m
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::AudioBgm && t.id.starts_with("__cmp_trk__"))
        .expect("sanitized synthetic audio track");
    assert_clean_f64(synth_a.volume_db, "synth_a.volume_db");
    assert!((MIN_AUDIO_GAIN_DB..=MAX_AUDIO_GAIN_DB).contains(&synth_a.volume_db));
    assert_clean_f64(synth_a.gain_db, "synth_a.gain_db");
    assert_clean_f64(synth_a.pan, "synth_a.pan");

    // 2.5 update_compound_nested_clip normalizes -0.0 and preserves duration_frames >= 1.
    let mut fc = base_clip("f_child", "a.mp4", 0, 1000);
    fc.start_frame = Some(0);
    fc.duration_frames = Some(30);
    let mut nf = empty_track("v1", TrackKind::Video);
    nf.clips.push(fc);
    let mut seq_u = seq_with_tracks(vec![empty_track("v1", TrackKind::Video)]);
    seq_u
        .compound_definitions
        .insert("cmp_u".to_string(), empty_def("cmp_u", 1000, vec![nf]));
    seq_u
        .update_compound_nested_clip(
            "cmp_u",
            "v1",
            "f_child",
            NestedClipPatch {
                duration_ms: Some(1),
                volume_db: Some(-0.0),
                audio_gain_db: Some(-0.0),
                transform: Some(ClipTransform {
                    pan_x: -0.0,
                    ..ClipTransform::default()
                }),
                ..Default::default()
            },
        )
        .expect("update nested clip");
    let (_, updated) = seq_u.compound_definitions["cmp_u"]
        .find_clip("f_child")
        .expect("updated clip");
    assert!(updated.duration_frames.expect("duration_frames") >= 1);
    assert_clean_f64(updated.volume_db, "updated.volume_db");
    assert_clean_f64(updated.audio_gain_db, "updated.audio_gain_db");
    assert_clean_transform(&updated.transform);

    // 2.6 decompose_compound_clip untrimmed default proxy path normalizes -0.0.
    let mut nz_child = base_clip("nz_c", "a.wav", 0, 1000);
    nz_child.volume_db = -0.0;
    nz_child.audio_gain_db = -0.0;
    nz_child.transform.pan_x = -0.0;
    nz_child.adjustment.exposure = -0.0;
    let mut nz_t = empty_track("v1", TrackKind::Video);
    nz_t.clips.push(nz_child);
    let mut pv_nz = empty_track("v1", TrackKind::Video);
    pv_nz
        .clips
        .push(base_clip("nz_proxy", "compound://cmp_nz", 0, 1000));
    let mut seq_nz = seq_with_tracks(vec![pv_nz]);
    seq_nz
        .compound_definitions
        .insert("cmp_nz".to_string(), empty_def("cmp_nz", 1000, vec![nz_t]));
    seq_nz
        .decompose_compound_clip("v1", "nz_proxy")
        .expect("decompose untrimmed proxy");
    let restored = &seq_nz.tracks[0].clips[0];
    assert_clean_f64(restored.volume_db, "restored.volume_db");
    assert_clean_f64(restored.audio_gain_db, "restored.audio_gain_db");
    assert_clean_transform(&restored.transform);
    assert_clean_adjustment(&restored.adjustment);

    // 2.7 Normal create -> JSON roundtrip -> expand -> decompose parity.
    let mut rt_v1 = empty_track("v1", TrackKind::Video);
    rt_v1
        .clips
        .push(base_clip("rt_c1", "scene1.png", 500, 1500));
    let mut rt_a1 = empty_track("a1", TrackKind::AudioBgm);
    rt_a1.clips.push(base_clip("rt_a1", "bgm.wav", 500, 1500));
    let mut seq_rt = seq_with_tracks(vec![rt_v1, rt_a1]);
    seq_rt.clip_scene_settings.insert(
        "rt_c1".to_string(),
        ClipSceneSettingRefs {
            character_ids: vec!["hero".to_string()],
            location_id: Some("station".to_string()),
            ..Default::default()
        },
    );
    let def_rt = seq_rt
        .create_compound_clip(CreateCompoundClipSpec {
            compound_id: Some("rt_cmp".to_string()),
            name: Some("往復確認".to_string()),
            selections: vec![
                CompoundClipSelectionRef {
                    track_id: "v1".to_string(),
                    clip_id: "rt_c1".to_string(),
                },
                CompoundClipSelectionRef {
                    track_id: "a1".to_string(),
                    clip_id: "rt_a1".to_string(),
                },
            ],
        })
        .expect("create compound");
    let json = serde_json::to_string(&seq_rt).expect("serialize");
    assert!(
        !json.contains("-0.0"),
        "serialized json must not contain -0.0"
    );
    let mut reopened: TimelineSequence = serde_json::from_str(&json).expect("deserialize");
    assert_eq!(reopened, seq_rt);
    let expanded = reopened.expanded_for_evaluation();
    assert_eq!(expanded.tracks[0].clips[0].start_ms, 500);
    assert_eq!(expanded.tracks[1].clips[0].start_ms, 500);
    drop(expanded);
    reopened
        .decompose_compound_clip("v1", &def_rt.id)
        .expect("decompose roundtripped");
    assert_eq!(reopened.tracks[0].clips[0].id, "rt_c1");
    assert_eq!(reopened.tracks[0].clips[0].start_ms, 500);
    assert_eq!(reopened.tracks[1].clips[0].id, "rt_a1");
    assert_eq!(
        reopened
            .clip_scene_settings
            .get("rt_c1")
            .and_then(|s| s.location_id.as_deref()),
        Some("station")
    );
}

#[test]
fn scenario_3_tracking_validation_stabilization_overrides_pin_and_roundtrip() {
    // 3.1 TrackPointSpec::validate enforces confidence in [0.0, 1.0].
    let mut pt = make_track_point(0, 0.0, 10.0, 0.0);
    pt.confidence = 0.0;
    assert!(pt.validate().is_ok());
    pt.confidence = 1.0;
    assert!(pt.validate().is_ok());
    for bad_conf in [-0.01, 1.01, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        pt.confidence = bad_conf;
        assert!(pt.validate().is_err(), "confidence={bad_conf} must fail");
    }

    // 3.2 ClipStabilizationSpec::validate enforces applied_zoom/required_zoom >= 1.0.
    let mut stab = ClipStabilizationSpec {
        enabled: true,
        applied_zoom: 1.0,
        required_zoom: 12.5,
        ..Default::default()
    };
    assert!(stab.validate().is_ok());
    for bad_z in [0.0, 0.99, -1.0, f64::NAN, f64::INFINITY] {
        stab.applied_zoom = bad_z;
        stab.required_zoom = 1.0;
        assert!(stab.validate().is_err(), "applied_zoom={bad_z} must fail");
        stab.applied_zoom = 1.0;
        stab.required_zoom = bad_z;
        assert!(stab.validate().is_err(), "required_zoom={bad_z} must fail");
    }

    // 3.3 ClipMotionTrackSpec::validate rejects duplicate trimmed manual override ids & reversed spans.
    let base_ov = MotionTrackManualOverrideSpec {
        id: "ov1".to_string(),
        start_ms: 100.0,
        end_ms: 500.0,
        ..Default::default()
    };
    let mut dup_track = ClipMotionTrackSpec {
        enabled: true,
        manual_overrides: vec![
            base_ov.clone(),
            MotionTrackManualOverrideSpec {
                id: "ov1 ".to_string(),
                start_ms: 600.0,
                end_ms: 900.0,
                ..Default::default()
            },
        ],
        ..Default::default()
    };
    assert!(dup_track.validate().is_err());
    dup_track.manual_overrides = vec![MotionTrackManualOverrideSpec {
        id: "rev".to_string(),
        start_ms: 500.0,
        end_ms: 100.0,
        ..Default::default()
    }];
    assert!(dup_track.validate().is_err());

    // 3.4 Stabilization offsets & transform sanitize base (early + active) and clamp rotation.
    let dirty_base = ClipTransform {
        crop_x: -0.0,
        crop_y: f64::NAN,
        crop_width: f64::INFINITY,
        crop_height: -1.0,
        zoom: 1.5,
        pan_x: -0.0,
        pan_y: f64::NAN,
        rotation_deg: 3595.0,
        opacity: -0.0,
    };
    let inactive_stab = ClipStabilizationSpec::default();
    let early = evaluate_stabilization_transform(&dirty_base, &inactive_stab, 0.0);
    assert_clean_transform(&early);

    let active_stab = ClipStabilizationSpec {
        enabled: true,
        mode: StabilizationMode::Perspective,
        smoothing_kernel: StabilizationSmoothingKernel::Gaussian,
        strength: 80.0,
        auto_crop: true,
        max_zoom: 1.5,
        ref_width: 1280,
        ref_height: 720,
        samples: vec![
            CameraMotionSampleSpec {
                frame_index: 1,
                time_ms: 100.0,
                x: 1e308,
                y: -0.0,
                rotation_deg: 20.0,
            },
            CameraMotionSampleSpec {
                frame_index: 0,
                time_ms: 0.0,
                x: 1e308,
                y: -0.0,
                rotation_deg: -20.0,
            },
            CameraMotionSampleSpec {
                frame_index: 2,
                time_ms: 100.0,
                x: 1e308,
                y: -0.0,
                rotation_deg: 30.0,
            },
        ],
        ..Default::default()
    };
    let plan = compute_stabilization_offsets(&active_stab);
    assert_clean_f64(plan.required_zoom, "required_zoom");
    assert_clean_f64(plan.applied_zoom, "applied_zoom");
    assert_clean_f64(plan.max_correction_x, "max_correction_x");
    assert_clean_f64(plan.max_correction_y, "max_correction_y");
    assert_clean_f64(
        plan.max_correction_rotation_deg,
        "max_correction_rotation_deg",
    );
    assert_clean_f64(
        plan.variance_reduction_percent,
        "variance_reduction_percent",
    );
    let active_t = evaluate_stabilization_transform(&dirty_base, &active_stab, 0.0);
    assert_clean_transform(&active_t);
    assert!(active_t.rotation_deg <= 3600.0 && active_t.rotation_deg >= -3600.0);

    // 3.5 AbsoluteOffset opposite extreme values at weight=0.25 succeed without overflow skip;
    //     weight=0.9 skips safely; zero-span feathered override & duplicate/unsorted keyframes stay clean.
    let extreme_track = ClipMotionTrackSpec {
        enabled: true,
        ref_width: 1280,
        ref_height: 720,
        points: vec![make_track_point(0, 0.0, -1e308, -1e308)],
        manual_overrides: vec![MotionTrackManualOverrideSpec {
            id: "abs_ext".to_string(),
            start_ms: 0.0,
            end_ms: 1000.0,
            offset_x: 1e308,
            offset_y: 0.0,
            mode: MotionTrackOverrideMode::AbsoluteOffset,
            feather_ms: 200.0,
            enabled: true,
            ..Default::default()
        }],
        ..Default::default()
    };
    let at_50 = evaluate_tracked_position_with_overrides(&extreme_track, 50.0)
        .expect("weight=0.25 must not overflow-skip");
    assert_clean_f64(at_50.dx, "at_50.dx");
    assert_eq!(at_50.dx, -0.5e308);
    assert_clean_f64(at_50.x, "at_50.x");
    assert_eq!(at_50.x, -0.5e308);
    assert_clean_f64(at_50.center_x, "at_50.center_x");
    assert_eq!(at_50.center_x, -0.5e308);

    let at_180 = evaluate_tracked_position_with_overrides(&extreme_track, 180.0)
        .expect("weight=0.9 skips delta safely");
    assert_clean_f64(at_180.dx, "at_180.dx");
    assert_eq!(at_180.dx, -1e308);

    let point_ov_track = ClipMotionTrackSpec {
        enabled: true,
        ref_width: 0,
        ref_height: 0,
        points: vec![TrackPointSpec {
            frame_index: 0,
            time_ms: -0.0,
            x: -0.0,
            y: -0.0,
            center_x: -0.0,
            center_y: -0.0,
            dx: -0.0,
            dy: -0.0,
            confidence: 1.0,
            lost: false,
        }],
        manual_overrides: vec![MotionTrackManualOverrideSpec {
            id: "pt_ov".to_string(),
            start_ms: 100.0,
            end_ms: 100.0,
            feather_ms: 50.0,
            mode: MotionTrackOverrideMode::RelativeOffset,
            keyframes: vec![
                MotionTrackOverrideKeyframeSpec {
                    time_ms: 100.0,
                    offset_x: -0.0,
                    offset_y: 4.0,
                },
                MotionTrackOverrideKeyframeSpec {
                    time_ms: 100.0,
                    offset_x: -0.0,
                    offset_y: 8.0,
                },
            ],
            enabled: true,
            ..Default::default()
        }],
        ..Default::default()
    };
    let pt_eval = evaluate_tracked_position_with_overrides(&point_ov_track, 100.0).expect("eval");
    assert_clean_f64(pt_eval.time_ms, "pt_eval.time_ms");
    assert_clean_f64(pt_eval.dx, "pt_eval.dx");
    assert_clean_f64(pt_eval.dy, "pt_eval.dy");
    assert_eq!(pt_eval.dy, 8.0);

    // 3.6 evaluate_track_pin_offset with ref=0 and -0.0 offsets returns clean normalized values.
    let pin = MotionTrackPinSpec {
        source_clip_id: "src".to_string(),
        offset_x: -0.0,
        offset_y: -0.0,
        lock_x: false,
        lock_y: true,
    };
    let (nx, ny) = evaluate_track_pin_offset(&point_ov_track, &pin, 100.0, 0);
    assert_clean_f64(nx, "pin nx");
    assert_clean_f64(ny, "pin ny");
    assert!((-2.0..=2.0).contains(&nx) && (-2.0..=2.0).contains(&ny));

    // 3.7 JSON roundtrip stays equal with no -0.0.
    let pin_rt = MotionTrackPinSpec {
        source_clip_id: "src".to_string(),
        offset_x: 0.0,
        offset_y: 0.0,
        lock_x: false,
        lock_y: true,
    };
    let full_spec = ClipMotionTrackingSpec {
        stabilization: Some(ClipStabilizationSpec {
            enabled: true,
            samples: vec![CameraMotionSampleSpec {
                frame_index: 0,
                time_ms: 0.0,
                x: 0.0,
                y: 0.0,
                rotation_deg: 0.0,
            }],
            applied_zoom: 1.0,
            required_zoom: 1.0,
            ..Default::default()
        }),
        motion_track: Some(ClipMotionTrackSpec {
            enabled: true,
            points: vec![make_track_point(0, 0.0, 12.0, 0.0)],
            ..Default::default()
        }),
        pin: Some(pin_rt),
    };
    let json = serde_json::to_string(&full_spec).expect("serialize tracking");
    assert!(!json.contains("-0.0"));
    let back: ClipMotionTrackingSpec = serde_json::from_str(&json).expect("deserialize tracking");
    assert_eq!(back, full_spec);
    assert!(back.validate().is_ok());
}

#[test]
fn scenario_4_mosaic_overflow_and_analyzer_boundaries() {
    let w = 32_u32;
    let h = 32_u32;
    let orig: Vec<u8> = (0..(w * h * 4) as usize)
        .map(|i| ((i * 37) % 256) as u8)
        .collect();

    // 4.1 box_w_ref overflow (region.width = 1e308 * 4.0) and edge-sum overflow (cx = -1.5e308, bw = 1e308)
    //     must skip cleanly without painting the whole frame.
    let overflow_cases = [
        (
            TrackingRegionSpec {
                x: 0.0,
                y: 0.0,
                width: 1e308,
                height: 16.0,
            },
            make_track_point(0, 0.0, 16.0, 0.0),
            4.0,
        ),
        (
            TrackingRegionSpec {
                x: 0.0,
                y: 0.0,
                width: 1e308,
                height: 16.0,
            },
            TrackPointSpec {
                frame_index: 0,
                time_ms: 0.0,
                x: -1.5e308,
                y: 16.0,
                center_x: -1.5e308,
                center_y: 16.0,
                dx: 0.0,
                dy: 0.0,
                confidence: 1.0,
                lost: false,
            },
            1.0,
        ),
    ];
    for (region, pt, scale_mult) in overflow_cases {
        let track = ClipMotionTrackSpec {
            enabled: true,
            region,
            ref_width: 32,
            ref_height: 32,
            points: vec![pt],
            attachment: MotionTrackAttachmentSpec {
                target_kind: TrackingFollowTargetKind::MosaicBlur,
                scale_multiplier: scale_mult,
                mosaic_block_px: 8,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut buf = orig.clone();
        apply_tracked_mosaic_blur_rgba(&mut buf, w, h, &track, 0.0);
        assert_eq!(
            buf, orig,
            "overflowed mosaic region must skip instead of blurring whole frame"
        );
    }

    // 4.2 Zero-size, short buffer, and mosaic_block_px boundaries (0, 2, 3) never panic.
    let valid_track = ClipMotionTrackSpec {
        enabled: true,
        region: TrackingRegionSpec {
            x: 8.0,
            y: 8.0,
            width: 12.0,
            height: 12.0,
        },
        ref_width: 32,
        ref_height: 32,
        points: vec![make_track_point(0, 0.0, 8.0, 0.0)],
        attachment: MotionTrackAttachmentSpec {
            target_kind: TrackingFollowTargetKind::MosaicBlur,
            blur_radius_px: 4.0,
            mosaic_block_px: 0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut empty_buf = Vec::new();
    apply_tracked_mosaic_blur_rgba(&mut empty_buf, 0, 0, &valid_track, 0.0);
    let mut short_buf = vec![10_u8; 8];
    apply_tracked_mosaic_blur_rgba(&mut short_buf, 32, 32, &valid_track, 0.0);
    for blk in [0_u32, 2, 3] {
        let mut tr = valid_track.clone();
        tr.attachment.mosaic_block_px = blk;
        let mut buf = orig.clone();
        apply_tracked_mosaic_blur_rgba(&mut buf, w, h, &tr, 0.0);
    }

    // 4.3 Analyzers handle empty, 1-frame, tiny, and -0.0 time frames cleanly.
    assert!(estimate_camera_motion_across_rgba_frames(&[]).is_empty());
    let tiny = vec![128_u8; 8 * 8 * 4];
    let tiny_frames = [AnalysisRgbaFrame {
        width: 8,
        height: 8,
        time_ms: -0.0,
        rgba: &tiny,
    }];
    let cam = estimate_camera_motion_across_rgba_frames(&tiny_frames);
    assert_eq!(cam.len(), 1);
    assert_clean_f64(cam[0].time_ms, "cam[0].time_ms");
    assert_clean_f64(cam[0].x, "cam[0].x");
    assert_clean_f64(cam[0].y, "cam[0].y");

    let one_frame = [AnalysisRgbaFrame {
        width: 32,
        height: 32,
        time_ms: -0.0,
        rgba: &orig,
    }];
    assert!(track_region_across_rgba_frames(
        &one_frame,
        TrackingRegionSpec {
            x: 100.0,
            y: 100.0,
            width: 10.0,
            height: 10.0,
        },
        8,
    )
    .is_empty());
    let tracked = track_region_across_rgba_frames(
        &one_frame,
        TrackingRegionSpec {
            x: 4.0,
            y: 4.0,
            width: 12.0,
            height: 12.0,
        },
        8,
    );
    assert_eq!(tracked.len(), 1);
    assert_clean_f64(tracked[0].time_ms, "tracked[0].time_ms");

    // Required auto-crop zoom stays finite & >= 1.0 even under extreme angles / shifts.
    let z = compute_required_auto_crop_zoom(16, 16, f64::INFINITY, f64::NAN, 1e20);
    assert_clean_f64(z, "auto_crop_zoom");
    assert!(z >= 1.0);
}
