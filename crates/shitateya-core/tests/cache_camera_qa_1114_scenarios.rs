use std::collections::BTreeMap;

use shitateya_core::features::timeline::domain::depth_camera::{
    compute_depth_coc_px, ClipDepthPlaneSpec, DepthCameraBasis, DepthCameraKeyframe,
    DepthCameraSpec, DepthFocusKeyframe, DepthFocusMode, DepthPlaneGeometry,
    EvaluatedDepthCameraPose, DEFAULT_DEPTH_CAMERA_FOV_Y_DEG, DEPTH_CAMERA_NEAR, MAX_BLUR_RADIUS,
    MAX_DEPTH_Z, MAX_FOCUS_DISTANCE, MAX_FOCUS_RANGE, MAX_FOV_Y_DEG, MAX_PLANE_OFFSET,
    MAX_PLANE_ROLL_DEG, MAX_PLANE_SCALE, MAX_PLANE_TILT_DEG, MIN_BLUR_RADIUS, MIN_DEPTH_Z,
    MIN_FOCUS_DISTANCE, MIN_FOCUS_RANGE, MIN_FOV_Y_DEG, MIN_PLANE_OFFSET, MIN_PLANE_ROLL_DEG,
    MIN_PLANE_SCALE, MIN_PLANE_TILT_DEG,
};
use shitateya_core::features::timeline::domain::image_sequence::{
    GapPolicy, ImageSequenceClipSpec,
};
use shitateya_core::features::timeline::domain::preview_cache::{
    collect_visual_source_paths, is_safe_cache_identifier, is_valid_mp4_header_bytes,
    parse_mp4_box_header, partition_preview_segments, resolve_preview_cache_dimensions,
    slice_sequence_for_preview_segment, CacheBudgetThresholds, CacheMetricsSample,
    PreviewCachePlanner, PreviewCacheScale, PreviewCacheSegmentState,
};
use shitateya_core::features::timeline::domain::{
    ClipColorAdjustment, ClipTransform, EasingKind, EffectKind, EffectSpec, KeyframeProperty,
    KeyframeSpec, TimelineClip, TimelineSequence, TimelineTrack, TrackKind,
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

fn make_box_header(size32: u32, fourcc: &[u8; 4], ext_size64: Option<u64>) -> Vec<u8> {
    let mut out = Vec::with_capacity(16);
    out.extend_from_slice(&size32.to_be_bytes());
    out.extend_from_slice(fourcc);
    if let Some(ext) = ext_size64 {
        out.extend_from_slice(&ext.to_be_bytes());
    }
    out
}

fn assert_vec3_finite(v: [f64; 3], label: &str) {
    assert!(
        v.iter().all(|c| c.is_finite()),
        "{label} must be finite, got {v:?}"
    );
}

fn vec3_dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn assert_orthonormal_basis(u: [f64; 3], v: [f64; 3], n: [f64; 3], label: &str) {
    for (axis, name) in [(u, "u"), (v, "v"), (n, "n")] {
        assert_vec3_finite(axis, &format!("{label}.{name}"));
        let len = vec3_dot(axis, axis).sqrt();
        assert!(
            (len - 1.0).abs() < 1e-6,
            "{label}.{name} length must be 1.0, got {len}"
        );
    }
    assert!(vec3_dot(u, v).abs() < 1e-6, "{label} u·v != 0");
    assert!(vec3_dot(u, n).abs() < 1e-6, "{label} u·n != 0");
    assert!(vec3_dot(v, n).abs() < 1e-6, "{label} v·n != 0");
}

#[test]
fn scenario_1_cache_metrics_identifiers_mp4_headers_and_source_paths() {
    // 1-1: cached_segment_hits > total_segment_count
    let corrupted_sample = CacheMetricsSample {
        label: "corrupted".to_string(),
        display_wait_ms: 500.0,
        dropped_frames: 0,
        peak_memory_mb: 256.0,
        export_duration_ms: 1_000.0,
        cached_segment_hits: 10,
        rendered_segment_count: 1,
        total_segment_count: 5,
    };
    let ratio = corrupted_sample.cache_hit_ratio();
    assert!(
        ratio.is_finite() && (0.0..=1.0).contains(&ratio),
        "cache_hit_ratio must stay in [0.0, 1.0], got {ratio}"
    );
    assert_eq!(ratio, 1.0);

    let valid_before = CacheMetricsSample {
        label: "before".to_string(),
        display_wait_ms: 2_000.0,
        dropped_frames: 0,
        peak_memory_mb: 300.0,
        export_duration_ms: 2_000.0,
        cached_segment_hits: 0,
        rendered_segment_count: 5,
        total_segment_count: 5,
    };
    let valid_after = CacheMetricsSample {
        label: "after".to_string(),
        display_wait_ms: 800.0,
        dropped_frames: 0,
        peak_memory_mb: 300.0,
        export_duration_ms: 1_800.0,
        cached_segment_hits: 4,
        rendered_segment_count: 1,
        total_segment_count: 5,
    };
    assert!((valid_after.cache_hit_ratio() - 0.8).abs() < 1e-9);

    let ok_report = PreviewCachePlanner::evaluate_benchmark_report(
        "short",
        10_000,
        320,
        180,
        30,
        valid_before.clone(),
        valid_after.clone(),
        CacheBudgetThresholds::default_short_form(),
        0,
    );
    assert!(ok_report.passed, "valid benchmark report must pass");

    let bad_after_report = PreviewCachePlanner::evaluate_benchmark_report(
        "short",
        10_000,
        320,
        180,
        30,
        valid_before.clone(),
        corrupted_sample.clone(),
        CacheBudgetThresholds::default_short_form(),
        0,
    );
    assert!(
        !bad_after_report.passed,
        "after sample with hits > total must fail benchmark"
    );
    let after_hit_verdict = bad_after_report
        .verdicts
        .iter()
        .find(|v| v.metric_key == "cache_hit_ratio")
        .expect("cache_hit_ratio verdict");
    assert!(!after_hit_verdict.within_budget);
    for v in &bad_after_report.verdicts {
        assert!(
            v.before_value.is_finite()
                && v.after_value.is_finite()
                && v.budget_limit.is_finite()
                && v.delta_value.is_finite()
                && v.improvement_ratio.is_finite(),
            "verdict {} must be finite",
            v.metric_key
        );
    }

    let bad_before_report = PreviewCachePlanner::evaluate_benchmark_report(
        "short",
        10_000,
        320,
        180,
        30,
        corrupted_sample,
        valid_after,
        CacheBudgetThresholds::default_short_form(),
        0,
    );
    assert!(
        !bad_before_report.passed,
        "before sample with hits > total must fail benchmark"
    );
    let before_hit_verdict = bad_before_report
        .verdicts
        .iter()
        .find(|v| v.metric_key == "cache_hit_ratio")
        .expect("cache_hit_ratio verdict");
    assert!(!before_hit_verdict.within_budget);

    // 1-2: unsafe project_id suppresses media_url and ready_count; fps == 0 normalized to 1
    let mut track = empty_track("v1", TrackKind::Video);
    track.clips.push(base_clip("c1", "a.mp4", 0, 2_000));
    let long_id = "a".repeat(129);
    for unsafe_id in ["../evil", "a/b", "proj id", "", long_id.as_str()] {
        assert!(!is_safe_cache_identifier(unsafe_id));
        let mut seq = TimelineSequence::default_studio_layout(unsafe_id.to_string(), 320, 180, 0);
        seq.tracks = vec![track.clone()];
        let plan =
            PreviewCachePlanner::build_plan(&seq, 320, 180, None, 2_000, &BTreeMap::new(), |_| {
                PreviewCacheSegmentState::Ready
            });
        assert_eq!(plan.fps, 1, "fps == 0 must normalize to 1");
        assert_eq!(
            plan.ready_count, 0,
            "unsafe project_id {unsafe_id:?} must not count segments without deliverable URL"
        );
        for seg in &plan.segments {
            assert_eq!(seg.state, PreviewCacheSegmentState::Ready);
            assert!(
                seg.media_url.is_none(),
                "unsafe project_id {unsafe_id:?} must suppress media_url"
            );
        }
    }

    let safe_id = "proj_01-abc";
    assert!(is_safe_cache_identifier(safe_id));
    let mut safe_seq = TimelineSequence::default_studio_layout(safe_id.to_string(), 320, 180, 30);
    safe_seq.tracks = vec![track];
    let safe_plan =
        PreviewCachePlanner::build_plan(&safe_seq, 320, 180, None, 2_000, &BTreeMap::new(), |_| {
            PreviewCacheSegmentState::Ready
        });
    assert_eq!(safe_plan.ready_count, 1);
    let url = safe_plan.segments[0]
        .media_url
        .as_deref()
        .expect("safe project_id must emit media_url");
    assert_eq!(
        url,
        format!(
            "shitateya-media://localhost/preview-cache/{safe_id}/{}.mp4",
            safe_plan.segments[0].hash
        )
    );

    // 1-3: parse_mp4_box_header rejects all-space FourCC while preserving valid boxes
    let all_space = make_box_header(16, b"    ", None);
    assert_eq!(parse_mp4_box_header(&all_space, 64), None);

    let ftyp_ok = make_box_header(16, b"ftyp", Some(0));
    assert_eq!(parse_mp4_box_header(&ftyp_ok, 64), Some((*b"ftyp", 16)));
    assert!(is_valid_mp4_header_bytes(&ftyp_ok));

    let spaced_ok = make_box_header(16, b"a   ", None);
    assert_eq!(parse_mp4_box_header(&spaced_ok, 64), Some((*b"a   ", 16)));

    let ext_ok = make_box_header(1, b"mdat", Some(32));
    assert_eq!(parse_mp4_box_header(&ext_ok, 64), Some((*b"mdat", 32)));
    assert_eq!(parse_mp4_box_header(&ext_ok, 31), None);
    let ext_small = make_box_header(1, b"mdat", Some(15));
    assert_eq!(parse_mp4_box_header(&ext_small, 64), None);
    assert_eq!(parse_mp4_box_header(&ext_ok[..12], 64), None);
    let non_ascii = make_box_header(16, &[0x80, b'a', b'b', b'c'], None);
    assert_eq!(parse_mp4_box_header(&non_ascii, 64), None);

    // 1-4: Defense parity for blank paths inside image sequence spec
    let mut seq_paths =
        TimelineSequence::default_studio_layout("p_paths".to_string(), 320, 180, 24);
    let mut v_paths = empty_track("v1", TrackKind::Video);
    v_paths
        .clips
        .push(base_clip("imgseq", "frame_0001.png", 0, 1_000));
    seq_paths.tracks = vec![v_paths];
    let mut frames = BTreeMap::new();
    frames.insert(1, "frame_0001.png".to_string());
    frames.insert(2, "   ".to_string());
    frames.insert(3, "".to_string());
    seq_paths.clip_image_sequences.insert(
        "imgseq".to_string(),
        ImageSequenceClipSpec {
            prefix: "frame_".to_string(),
            pad_width: 4,
            start_number: 1,
            end_number: 3,
            frames,
            missing_indices: Vec::new(),
            gap_policy: GapPolicy::LeaveBlank,
            substitute_path: Some("   ".to_string()),
        },
    );
    let collected = collect_visual_source_paths(&seq_paths);
    assert_eq!(collected, vec!["frame_0001.png".to_string()]);
    let deps = PreviewCachePlanner::collect_segment_dependencies(&seq_paths, 2_000);
    assert_eq!(deps[0].source_paths, collected);
}

#[test]
fn scenario_2_segment_slice_source_in_frame_hold_tail_and_cache_boundaries() {
    // 2-1: Frame-timed video clip advances source_in_frame (speed 1.0 and 2.0)
    for (speed, expected_adv_ms, expected_adv_frames) in
        [(1.0_f64, 4_000_u32, 120_u64), (2.0_f64, 8_000_u32, 240_u64)]
    {
        let mut seq = TimelineSequence::default_studio_layout("p_vid".to_string(), 320, 180, 30);
        let mut v = empty_track("v1", TrackKind::Video);
        let mut clip = base_clip("vid", "movie.mp4", 0, 6_000);
        clip.start_frame = Some(0);
        clip.duration_frames = Some(180);
        clip.source_in_ms = 500;
        clip.source_in_frame = Some(15);
        if (speed - 1.0).abs() > 1e-6 {
            clip.effects.push(EffectSpec {
                id: "spd".to_string(),
                kind: EffectKind::Speed,
                intensity: speed,
                enabled: true,
                color_hex: None,
                secondary: None,
            });
        }
        v.clips.push(clip);
        seq.tracks = vec![v];

        let sliced = slice_sequence_for_preview_segment(&seq, 4_000, 6_000);
        let c = &sliced.sequence.tracks[0].clips[0];
        assert_eq!(c.source_in_ms, 500 + expected_adv_ms);
        assert_eq!(
            c.source_in_frame,
            Some(15 + expected_adv_frames),
            "source_in_frame must advance with head trim at speed={speed}"
        );
    }

    // 2-1b: Image sequence with still extension advances BOTH source_in_ms and source_in_frame
    let mut seq_is = TimelineSequence::default_studio_layout("p_is".to_string(), 320, 180, 30);
    let mut v_is = empty_track("v1", TrackKind::Video);
    let mut is_clip = base_clip("cel", "frame_0001.png", 0, 6_000);
    is_clip.start_frame = Some(0);
    is_clip.duration_frames = Some(180);
    is_clip.source_in_ms = 0;
    is_clip.source_in_frame = Some(5);
    v_is.clips.push(is_clip);
    seq_is.tracks = vec![v_is];
    let spec = ImageSequenceClipSpec::from_paths(
        &[
            "frame_0001.png".to_string(),
            "frame_0002.png".to_string(),
            "frame_0003.png".to_string(),
        ],
        GapPolicy::HoldPrevious,
        None,
    )
    .expect("valid image sequence");
    seq_is.clip_image_sequences.insert("cel".to_string(), spec);

    let sliced_is = slice_sequence_for_preview_segment(&seq_is, 4_000, 6_000);
    let c_is = &sliced_is.sequence.tracks[0].clips[0];
    assert_eq!(
        c_is.source_in_ms, 4_000,
        "image sequence with .png source_path must advance source_in_ms"
    );
    assert_eq!(
        c_is.source_in_frame,
        Some(125),
        "image sequence with .png source_path must advance source_in_frame"
    );

    // 2-1c: Plain still image leaves source_in_ms and source_in_frame untouched
    let mut seq_still =
        TimelineSequence::default_studio_layout("p_still".to_string(), 320, 180, 30);
    let mut v_still = empty_track("v1", TrackKind::Video);
    let mut still = base_clip("pic", "still.png", 0, 6_000);
    still.start_frame = Some(0);
    still.duration_frames = Some(180);
    still.source_in_ms = 100;
    still.source_in_frame = Some(3);
    v_still.clips.push(still);
    seq_still.tracks = vec![v_still];
    let sliced_still = slice_sequence_for_preview_segment(&seq_still, 4_000, 6_000);
    let c_still = &sliced_still.sequence.tracks[0].clips[0];
    assert_eq!(c_still.source_in_ms, 100);
    assert_eq!(c_still.source_in_frame, Some(3));

    // 2-1d: Extreme speed (NaN / Inf / negative / huge) and near-u64::MAX frame indices stay panic-free
    for bad_speed in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -5.0, 1e308] {
        let mut seq_bad =
            TimelineSequence::default_studio_layout("p_bad_spd".to_string(), 320, 180, 30);
        let mut v_bad = empty_track("v1", TrackKind::Video);
        let mut bad_clip = base_clip("bc", "movie.mp4", 0, 6_000);
        bad_clip.start_frame = Some(u64::MAX - 10);
        bad_clip.duration_frames = Some(20);
        bad_clip.source_in_frame = Some(u64::MAX - 5);
        bad_clip.effects.push(EffectSpec {
            id: "s".to_string(),
            kind: EffectKind::Speed,
            intensity: bad_speed,
            enabled: true,
            color_hex: None,
            secondary: None,
        });
        v_bad.clips.push(bad_clip);
        seq_bad.tracks = vec![v_bad];
        let sliced_bad = slice_sequence_for_preview_segment(&seq_bad, 4_000, 6_000);
        assert_eq!(sliced_bad.sequence.tracks[0].clips.len(), 1);
    }

    // Saturate source_in_frame when start_frame=0 triggers head_frames > 0
    let mut seq_sat = TimelineSequence::default_studio_layout("p_sat".to_string(), 320, 180, 30);
    let mut v_sat = empty_track("v1", TrackKind::Video);
    let mut sat_clip = base_clip("sc", "movie.mp4", 0, 6_000);
    sat_clip.start_frame = Some(0);
    sat_clip.duration_frames = Some(180);
    sat_clip.source_in_frame = Some(u64::MAX - 5);
    v_sat.clips.push(sat_clip);
    seq_sat.tracks = vec![v_sat];
    let sliced_sat = slice_sequence_for_preview_segment(&seq_sat, 4_000, 6_000);
    assert_eq!(
        sliced_sat.sequence.tracks[0].clips[0].source_in_frame,
        Some(u64::MAX),
        "source_in_frame advance must saturate at u64::MAX"
    );

    // 2-2: Hold-mixed keyframes crossing segment tail preserve exact curve shape (Cases A & B)
    let cases = [
        (
            "case_a",
            vec![
                KeyframeSpec {
                    id: "k0".to_string(),
                    property: KeyframeProperty::PanX,
                    time_ms: 0,
                    value: 0.0,
                    easing: EasingKind::Hold,
                },
                KeyframeSpec {
                    id: "k1".to_string(),
                    property: KeyframeProperty::PanX,
                    time_ms: 2_500,
                    value: 0.0,
                    easing: EasingKind::EaseInOut,
                },
                KeyframeSpec {
                    id: "k2".to_string(),
                    property: KeyframeProperty::PanX,
                    time_ms: 4_500,
                    value: 100.0,
                    easing: EasingKind::Hold,
                },
            ],
        ),
        (
            "case_b",
            vec![
                KeyframeSpec {
                    id: "k0".to_string(),
                    property: KeyframeProperty::PanX,
                    time_ms: 0,
                    value: 0.0,
                    easing: EasingKind::Hold,
                },
                KeyframeSpec {
                    id: "k1".to_string(),
                    property: KeyframeProperty::PanX,
                    time_ms: 2_500,
                    value: 0.0,
                    easing: EasingKind::Linear,
                },
                KeyframeSpec {
                    id: "k2".to_string(),
                    property: KeyframeProperty::PanX,
                    time_ms: 4_500,
                    value: 100.0,
                    easing: EasingKind::EaseInOut,
                },
            ],
        ),
        (
            "case_c_multi_in_window",
            vec![
                KeyframeSpec {
                    id: "k0".to_string(),
                    property: KeyframeProperty::PanX,
                    time_ms: 0,
                    value: 0.0,
                    easing: EasingKind::Hold,
                },
                KeyframeSpec {
                    id: "k1".to_string(),
                    property: KeyframeProperty::PanX,
                    time_ms: 2_500,
                    value: 0.0,
                    easing: EasingKind::Linear,
                },
                KeyframeSpec {
                    id: "k2".to_string(),
                    property: KeyframeProperty::PanX,
                    time_ms: 3_500,
                    value: 100.0,
                    easing: EasingKind::EaseIn,
                },
                KeyframeSpec {
                    id: "k3".to_string(),
                    property: KeyframeProperty::PanX,
                    time_ms: 5_500,
                    value: 200.0,
                    easing: EasingKind::Hold,
                },
            ],
        ),
    ];

    for (label, kfs) in cases {
        let mut seq_kf = TimelineSequence::default_studio_layout("p_kf".to_string(), 320, 180, 30);
        let mut v_kf = empty_track("v1", TrackKind::Video);
        let mut clip_kf = base_clip("kf_clip", "movie.mp4", 0, 6_000);
        clip_kf.keyframes = kfs;
        v_kf.clips.push(clip_kf.clone());
        seq_kf.tracks = vec![v_kf];

        let sliced = slice_sequence_for_preview_segment(&seq_kf, 2_500, 4_000);
        let sc = &sliced.sequence.tracks[0].clips[0];
        let clip_local_start = sliced.local_range_start_ms.saturating_sub(sc.start_ms);
        // Verify local tail_start keyframe easing is normalized to Linear when crossing segment tail
        let check_t = if label == "case_c_multi_in_window" {
            1_000
        } else {
            0
        };
        let tail_kf = sc
            .keyframes
            .iter()
            .find(|kf| kf.property == KeyframeProperty::PanX && kf.time_ms == check_t)
            .expect("tail_start keyframe");
        assert_eq!(
            tail_kf.easing,
            EasingKind::Linear,
            "{label}: tail_start keyframe easing must be normalized to Linear"
        );
        for local_ms in [0_u32, 50, 250, 500, 1_000, 1_250, 1_500] {
            let expected = clip_kf
                .evaluate_property(KeyframeProperty::PanX, 2_500 + local_ms)
                .expect("orig eval");
            let actual = sc
                .evaluate_property(KeyframeProperty::PanX, clip_local_start + local_ms)
                .expect("sliced eval");
            let tol = if local_ms == 0 || local_ms == 1_500 {
                1e-6
            } else {
                1.5
            };
            assert!(
                (actual - expected).abs() <= tol,
                "{label} mismatch at local={local_ms}ms: expected={expected}, actual={actual} (tol={tol})"
            );
        }
    }

    // 2-3: partition_preview_segments & resolve_preview_cache_dimensions boundaries
    assert!(partition_preview_segments(0, 2_000).is_empty());
    assert_eq!(
        partition_preview_segments(500, 0),
        vec![(0, 0, 250), (1, 250, 500)]
    );
    assert_eq!(
        partition_preview_segments(u32::MAX, u32::MAX),
        vec![(0, 0, u32::MAX)]
    );
    for (w, h, scale) in [
        (0, 0, PreviewCacheScale::Full),
        (u32::MAX, u32::MAX, PreviewCacheScale::Full),
        (959, 959, PreviewCacheScale::Full),
        (1920, 1080, PreviewCacheScale::Half),
        (1080, 1920, PreviewCacheScale::Quarter),
    ] {
        let (rw, rh) = resolve_preview_cache_dimensions(w, h, scale);
        assert!(rw >= 64 && rh >= 64 && rw.is_multiple_of(2) && rh.is_multiple_of(2));
    }

    // 2-4: Depth camera eval_time_offset_ms does not invalidate hash; fov & overlapping plane do
    let mut seq_dc = TimelineSequence::default_studio_layout("p_dc".to_string(), 320, 180, 30);
    let mut v_dc = empty_track("v1", TrackKind::Video);
    v_dc.clips.push(base_clip("c0", "a.mp4", 0, 2_000));
    v_dc.clips.push(base_clip("c1", "b.mp4", 2_000, 2_000));
    seq_dc.tracks = vec![v_dc];
    let cam = DepthCameraSpec {
        enabled: true,
        ..DepthCameraSpec::default()
    };
    seq_dc.depth_camera = Some(cam.clone());
    seq_dc
        .clip_depth_planes
        .insert("c1".to_string(), ClipDepthPlaneSpec::foreground(1.0));
    let p0 =
        PreviewCachePlanner::build_plan(&seq_dc, 320, 180, None, 2_000, &BTreeMap::new(), |_| {
            PreviewCacheSegmentState::Pending
        });

    seq_dc.depth_camera = Some(DepthCameraSpec {
        eval_time_offset_ms: 999,
        ..cam.clone()
    });
    let p_offset =
        PreviewCachePlanner::build_plan(&seq_dc, 320, 180, None, 2_000, &BTreeMap::new(), |_| {
            PreviewCacheSegmentState::Pending
        });
    assert_eq!(p0.segments[0].hash, p_offset.segments[0].hash);
    assert_eq!(p0.segments[1].hash, p_offset.segments[1].hash);

    seq_dc
        .clip_depth_planes
        .insert("c1".to_string(), ClipDepthPlaneSpec::foreground(2.5));
    let p_plane =
        PreviewCachePlanner::build_plan(&seq_dc, 320, 180, None, 2_000, &BTreeMap::new(), |_| {
            PreviewCacheSegmentState::Pending
        });
    assert_eq!(p0.segments[0].hash, p_plane.segments[0].hash);
    assert_ne!(p0.segments[1].hash, p_plane.segments[1].hash);

    seq_dc.depth_camera = Some(DepthCameraSpec {
        camera_fov_y_deg: 60.0,
        ..cam
    });
    let p_fov =
        PreviewCachePlanner::build_plan(&seq_dc, 320, 180, None, 2_000, &BTreeMap::new(), |_| {
            PreviewCacheSegmentState::Pending
        });
    assert_ne!(p0.segments[0].hash, p_fov.segments[0].hash);
    assert_ne!(p0.segments[1].hash, p_fov.segments[1].hash);
}

#[test]
fn scenario_3_depth_camera_validation_extreme_basis_and_keyframe_interpolation() {
    // 3-1: Validation rejects overflowed separation, excessive roll_deg, blank focus_target_clip_id
    for (pos, tgt) in [
        ([f64::MAX, 0.0, 0.0], [-f64::MAX, 0.0, 0.0]),
        ([1e200, 0.0, 0.0], [0.0, 0.0, 0.0]),
        ([0.0, 0.0, 0.0], [0.0, 0.0, 0.0]),
    ] {
        let spec = DepthCameraSpec {
            camera_position: pos,
            camera_target: tgt,
            ..DepthCameraSpec::default()
        };
        assert!(
            spec.validate().is_err(),
            "spec must reject pos={pos:?} tgt={tgt:?}"
        );
        let kf = DepthCameraKeyframe {
            time_ms: 0,
            position: pos,
            target: tgt,
            fov_y_deg: DEFAULT_DEPTH_CAMERA_FOV_Y_DEG,
            roll_deg: 0.0,
            easing: EasingKind::Linear,
        };
        assert!(
            kf.validate().is_err(),
            "kf must reject pos={pos:?} tgt={tgt:?}"
        );
    }

    for bad_roll in [36_001.0, -36_001.0, 1e308, -1e308, f64::NAN, f64::INFINITY] {
        let spec = DepthCameraSpec {
            camera_roll_deg: bad_roll,
            ..DepthCameraSpec::default()
        };
        assert!(spec.validate().is_err(), "spec must reject roll={bad_roll}");
        let kf = DepthCameraKeyframe {
            time_ms: 0,
            position: [0.0, 0.0, 5.0],
            target: [0.0, 0.0, 0.0],
            fov_y_deg: DEFAULT_DEPTH_CAMERA_FOV_Y_DEG,
            roll_deg: bad_roll,
            easing: EasingKind::Linear,
        };
        assert!(kf.validate().is_err(), "kf must reject roll={bad_roll}");
    }
    for ok_roll in [720.0, -1_080.0, 10_000.0, -10_000.0, 36_000.0, -36_000.0] {
        let spec = DepthCameraSpec {
            camera_roll_deg: ok_roll,
            ..DepthCameraSpec::default()
        };
        assert!(spec.validate().is_ok(), "spec must accept roll={ok_roll}");
    }

    for blank in ["", "   "] {
        let spec = DepthCameraSpec {
            dof_focus_target_clip_id: Some(blank.to_string()),
            ..DepthCameraSpec::default()
        };
        assert!(
            spec.validate().is_err(),
            "spec must reject blank focus target"
        );
        let fkf = DepthFocusKeyframe {
            time_ms: 0,
            focus_distance: 5.0,
            focus_range: 1.0,
            blur_radius: 6.0,
            focus_target_clip_id: Some(blank.to_string()),
            easing: EasingKind::Linear,
        };
        assert!(fkf.validate().is_err(), "focus kf must reject blank target");
    }
    let ok_spec = DepthCameraSpec {
        camera_fov_y_deg: MIN_FOV_Y_DEG,
        dof_focus_distance: MIN_FOCUS_DISTANCE,
        dof_focus_range: MIN_FOCUS_RANGE,
        dof_blur_radius: MIN_BLUR_RADIUS,
        dof_focus_target_clip_id: Some("clip_main".to_string()),
        ..DepthCameraSpec::default()
    };
    assert!(ok_spec.validate().is_ok());
    let ok_max_spec = DepthCameraSpec {
        camera_fov_y_deg: MAX_FOV_Y_DEG,
        dof_focus_distance: MAX_FOCUS_DISTANCE,
        dof_focus_range: MAX_FOCUS_RANGE,
        dof_blur_radius: MAX_BLUR_RADIUS,
        dof_focus_target_clip_id: None,
        ..DepthCameraSpec::default()
    };
    assert!(ok_max_spec.validate().is_ok());

    // 3-2: Extreme symmetric / large coordinates preserve exact forward direction [-1, 0, 0]
    for (pos, tgt) in [
        ([f64::MAX, 0.0, 0.0], [-f64::MAX, 0.0, 0.0]),
        ([1e200, 0.0, 0.0], [0.0, 0.0, 0.0]),
    ] {
        let basis = DepthCameraBasis::from_pose(
            EvaluatedDepthCameraPose {
                position: pos,
                target: tgt,
                fov_y_deg: 45.0,
                roll_deg: 0.0,
            },
            1280,
            720,
        );
        assert_orthonormal_basis(basis.right, basis.up, basis.forward, "extreme_dir_basis");
        assert!(
            (basis.forward[0] - (-1.0)).abs() < 1e-6
                && basis.forward[1].abs() < 1e-6
                && basis.forward[2].abs() < 1e-6,
            "forward must be [-1, 0, 0], got {:?}",
            basis.forward
        );
    }

    // Multi-axis f64::MAX must preserve exact diagonal directions without overflowing m * s_len
    let diag2 = DepthCameraBasis::from_pose(
        EvaluatedDepthCameraPose {
            position: [f64::MAX, f64::MAX, 0.0],
            target: [0.0, 0.0, 0.0],
            fov_y_deg: 45.0,
            roll_deg: 0.0,
        },
        1280,
        720,
    );
    assert_orthonormal_basis(diag2.right, diag2.up, diag2.forward, "diag2_basis");
    let inv_sqrt2 = -std::f64::consts::FRAC_1_SQRT_2;
    assert!(
        (diag2.forward[0] - inv_sqrt2).abs() < 1e-6
            && (diag2.forward[1] - inv_sqrt2).abs() < 1e-6
            && diag2.forward[2].abs() < 1e-6,
        "diag2 forward mismatch: {:?}",
        diag2.forward
    );
    let diag3 = DepthCameraBasis::from_pose(
        EvaluatedDepthCameraPose {
            position: [f64::MAX, f64::MAX, f64::MAX],
            target: [-f64::MAX, -f64::MAX, -f64::MAX],
            fov_y_deg: 45.0,
            roll_deg: 0.0,
        },
        1280,
        720,
    );
    assert_orthonormal_basis(diag3.right, diag3.up, diag3.forward, "diag3_basis");
    let inv_sqrt3 = -(1.0_f64 / 3.0_f64).sqrt();
    assert!(
        (diag3.forward[0] - inv_sqrt3).abs() < 1e-6
            && (diag3.forward[1] - inv_sqrt3).abs() < 1e-6
            && (diag3.forward[2] - inv_sqrt3).abs() < 1e-6,
        "diag3 forward mismatch: {:?}",
        diag3.forward
    );

    // 3-3: Sanitize endpoints BEFORE lerp (no NaN poisoning or out-of-range pull)
    let spec_oob = DepthCameraSpec {
        enabled: true,
        camera_keyframes: vec![
            DepthCameraKeyframe {
                time_ms: 0,
                position: [0.0, 0.0, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 999.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
            DepthCameraKeyframe {
                time_ms: 1_000,
                position: [0.0, 0.0, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 65.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
        ],
        ..DepthCameraSpec::default()
    };
    let mid_oob = spec_oob.evaluate_camera_pose_at_ms(500.0);
    assert!(
        (mid_oob.fov_y_deg - 120.0).abs() < 1e-6,
        "clamped 999->175 lerped with 65 must be 120.0, got {}",
        mid_oob.fov_y_deg
    );

    let spec_nan = DepthCameraSpec {
        enabled: true,
        camera_keyframes: vec![
            DepthCameraKeyframe {
                time_ms: 0,
                position: [0.0, 0.0, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: f64::NAN,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
            DepthCameraKeyframe {
                time_ms: 1_000,
                position: [0.0, 0.0, 5.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 65.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
        ],
        ..DepthCameraSpec::default()
    };
    let mid_nan = spec_nan.evaluate_camera_pose_at_ms(500.0);
    assert!(
        (mid_nan.fov_y_deg - 55.0).abs() < 1e-6,
        "NaN->45 lerped with 65 must be 55.0, got {}",
        mid_nan.fov_y_deg
    );

    // 3-3b: CubicBezier overshoot with ±1e308 falls back to finite endpoint (not default [0,0,5])
    let spec_over = DepthCameraSpec {
        enabled: true,
        camera_keyframes: vec![
            DepthCameraKeyframe {
                time_ms: 0,
                position: [1e308, 0.0, 0.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 1e308,
                easing: EasingKind::CubicBezier {
                    x1: 0.1,
                    y1: 3.0,
                    x2: 0.9,
                    y2: 3.0,
                },
            },
            DepthCameraKeyframe {
                time_ms: 1_000,
                position: [-1e308, 0.0, 0.0],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: -1e308,
                easing: EasingKind::Linear,
            },
        ],
        ..DepthCameraSpec::default()
    };
    let mid_over = spec_over.evaluate_camera_pose_at_ms(500.0);
    assert_vec3_finite(mid_over.position, "mid_over.position");
    assert!(mid_over.roll_deg.is_finite());
    assert!(
        mid_over.position[0].abs() > 1e100,
        "overshoot overflow must fall back to finite endpoint, not default [0,0,5], got {:?}",
        mid_over.position
    );

    // 3-3c: Trimmed focus_target_clip_id matches plane_depths_by_clip
    let mut depths = BTreeMap::new();
    depths.insert("clip_subj".to_string(), 7.5);
    let follow_spec = DepthCameraSpec {
        enabled: true,
        dof_focus_mode: DepthFocusMode::FollowClip,
        dof_focus_target_clip_id: Some(" clip_subj ".to_string()),
        dof_focus_distance: 2.0,
        ..DepthCameraSpec::default()
    };
    let ev_follow = follow_spec.evaluate_at_ms(0.0, &depths);
    assert!(
        (ev_follow.focus_distance - 7.5).abs() < 1e-6,
        "trimmed dof_focus_target_clip_id must match, got {}",
        ev_follow.focus_distance
    );
    let fkf_spec = DepthCameraSpec {
        enabled: true,
        focus_keyframes: vec![DepthFocusKeyframe {
            time_ms: 0,
            focus_distance: 2.0,
            focus_range: 1.0,
            blur_radius: 6.0,
            focus_target_clip_id: Some(" clip_subj ".to_string()),
            easing: EasingKind::Linear,
        }],
        ..DepthCameraSpec::default()
    };
    let ev_fkf = fkf_spec.evaluate_at_ms(0.0, &depths);
    assert!(
        (ev_fkf.focus_distance - 7.5).abs() < 1e-6,
        "trimmed focus_keyframe.focus_target_clip_id must match, got {}",
        ev_fkf.focus_distance
    );

    // 3-3d: Non-finite time_ms & slice_for_window saturation
    for (t, expect_z) in [
        (f64::NAN, 5.0),
        (f64::NEG_INFINITY, 5.0),
        (-0.0, 5.0),
        (f64::INFINITY, 9.0),
    ] {
        let s = DepthCameraSpec {
            enabled: true,
            camera_keyframes: vec![
                DepthCameraKeyframe {
                    time_ms: 0,
                    position: [0.0, 0.0, 5.0],
                    target: [0.0, 0.0, 0.0],
                    fov_y_deg: 45.0,
                    roll_deg: 0.0,
                    easing: EasingKind::Linear,
                },
                DepthCameraKeyframe {
                    time_ms: 1_000,
                    position: [0.0, 0.0, 9.0],
                    target: [0.0, 0.0, 0.0],
                    fov_y_deg: 45.0,
                    roll_deg: 0.0,
                    easing: EasingKind::Linear,
                },
            ],
            ..DepthCameraSpec::default()
        };
        let ev = s.evaluate_camera_pose_at_ms(t);
        assert_vec3_finite(ev.position, "nonfinite_time_pos");
        assert!((ev.position[2] - expect_z).abs() < 1e-6);
    }
    let sat = spec_oob
        .slice_for_window(u32::MAX, u32::MAX)
        .slice_for_window(u32::MAX, u32::MAX);
    assert_eq!(sat.eval_time_offset_ms, u32::MAX);
}

#[test]
fn scenario_4_plane_rotation_clamp_projected_bounds_and_coc_overflow() {
    // 4-1: DepthPlaneGeometry clamps unvalidated rotation_*_deg to valid limits
    let oob_plane = ClipDepthPlaneSpec {
        enabled: true,
        depth_z: 0.0,
        offset_x: 0.0,
        offset_y: 0.0,
        scale: 1.0,
        rotation_x_deg: 120.0,
        rotation_y_deg: -120.0,
        rotation_z_deg: 720.0,
        auto_scale_for_depth: true,
    };
    let clamped_plane = ClipDepthPlaneSpec {
        rotation_x_deg: MAX_PLANE_TILT_DEG,
        rotation_y_deg: MIN_PLANE_TILT_DEG,
        rotation_z_deg: MAX_PLANE_ROLL_DEG,
        ..oob_plane.clone()
    };
    let g_oob = DepthPlaneGeometry::from_spec(&oob_plane, 1280, 720);
    let g_clamped = DepthPlaneGeometry::from_spec(&clamped_plane, 1280, 720);
    assert_orthonormal_basis(g_oob.axis_u, g_oob.axis_v, g_oob.normal, "g_oob");
    for i in 0..3 {
        assert!((g_oob.axis_u[i] - g_clamped.axis_u[i]).abs() < 1e-9);
        assert!((g_oob.axis_v[i] - g_clamped.axis_v[i]).abs() < 1e-9);
        assert!((g_oob.normal[i] - g_clamped.normal[i]).abs() < 1e-9);
    }

    // 4-1b: Defense parity — one NaN rotation axis does not wipe valid Y rotation
    let mixed_plane = ClipDepthPlaneSpec {
        rotation_x_deg: f64::NAN,
        rotation_y_deg: 30.0,
        rotation_z_deg: 0.0,
        ..ClipDepthPlaneSpec::default()
    };
    let expected_y = DepthPlaneGeometry::from_spec(
        &ClipDepthPlaneSpec {
            rotation_y_deg: 30.0,
            ..ClipDepthPlaneSpec::default()
        },
        1280,
        720,
    );
    let g_mixed = DepthPlaneGeometry::from_spec(&mixed_plane, 1280, 720);
    assert_orthonormal_basis(g_mixed.axis_u, g_mixed.axis_v, g_mixed.normal, "g_mixed");
    for i in 0..3 {
        assert!((g_mixed.normal[i] - expected_y.normal[i]).abs() < 1e-9);
    }
    assert!(g_mixed.normal[0].abs() > 0.4);

    // 4-1c: Bounds validate check
    assert!(ClipDepthPlaneSpec {
        depth_z: MIN_DEPTH_Z,
        offset_x: MIN_PLANE_OFFSET,
        offset_y: MIN_PLANE_OFFSET,
        scale: MIN_PLANE_SCALE,
        rotation_x_deg: MIN_PLANE_TILT_DEG,
        rotation_y_deg: MIN_PLANE_TILT_DEG,
        rotation_z_deg: MIN_PLANE_ROLL_DEG,
        ..ClipDepthPlaneSpec::default()
    }
    .validate()
    .is_ok());
    assert!(ClipDepthPlaneSpec {
        depth_z: MAX_DEPTH_Z,
        offset_x: MAX_PLANE_OFFSET,
        offset_y: MAX_PLANE_OFFSET,
        scale: MAX_PLANE_SCALE,
        rotation_x_deg: MAX_PLANE_TILT_DEG,
        rotation_y_deg: MAX_PLANE_TILT_DEG,
        rotation_z_deg: MAX_PLANE_ROLL_DEG,
        ..ClipDepthPlaneSpec::default()
    }
    .validate()
    .is_ok());
    assert!(oob_plane.validate().is_err());

    // 4-2: projected_screen_bounds returns full screen if >=1 front corner overflows projection
    let basis = DepthCameraBasis::from_pose(
        EvaluatedDepthCameraPose {
            position: [0.0, 0.0, 5.0],
            target: [0.0, 0.0, 0.0],
            fov_y_deg: 45.0,
            roll_deg: 0.0,
        },
        1280,
        720,
    );
    // Construct a plane whose 4 corners are all strictly finite and in front (z_cam = 5.0 > DEPTH_CAMERA_NEAR)
    // while right-side corners overflow ndc_x -> Inf under narrow fov_y_deg (project_world_point returns None).
    let narrow_basis = DepthCameraBasis::from_pose(
        EvaluatedDepthCameraPose {
            position: [0.0, 0.0, 5.0],
            target: [0.0, 0.0, 0.0],
            fov_y_deg: MIN_FOV_Y_DEG,
            roll_deg: 0.0,
        },
        1280,
        720,
    );
    let shifted_partial = DepthPlaneGeometry {
        center: [0.8e308, 0.0, 0.0],
        axis_u: [1.0, 0.0, 0.0],
        axis_v: [0.0, 1.0, 0.0],
        normal: [0.0, 0.0, 1.0],
        half_width: 0.8e308,
        half_height: 1.0,
    };
    let corners = shifted_partial.corners_world();
    assert!(corners.iter().all(|c| c.iter().all(|v| v.is_finite())
        && narrow_basis.linear_depth_of_point(*c) > DEPTH_CAMERA_NEAR));
    let proj_flags: Vec<bool> = corners
        .iter()
        .map(|c| narrow_basis.project_world_point(*c, 1280, 720).is_some())
        .collect();
    assert!(
        proj_flags.contains(&true) && proj_flags.contains(&false),
        "setup must have mixed projectable and overflowed front corners, got {proj_flags:?}"
    );
    assert_eq!(
        shifted_partial.projected_screen_bounds(&narrow_basis, 1280, 720, 4),
        Some((0, 0, 1280, 720)),
        "partial front-corner projection overflow must fall back to full screen"
    );

    // All corners unprojectable due to corrupted tan_half_fov_y == 0.0 -> None
    let broken_basis = DepthCameraBasis {
        tan_half_fov_y: 0.0,
        ..basis
    };
    let normal_plane = DepthPlaneGeometry::from_spec(&ClipDepthPlaneSpec::subject(), 1280, 720);
    assert_eq!(
        normal_plane.projected_screen_bounds(&broken_basis, 1280, 720, 4),
        None
    );
    assert_eq!(
        normal_plane.projected_screen_bounds(&basis, 0, 720, 4),
        None
    );

    // Off-screen normal plane returns None
    let offscreen = DepthPlaneGeometry::from_spec(
        &ClipDepthPlaneSpec {
            offset_x: 20.0,
            ..ClipDepthPlaneSpec::default()
        },
        1280,
        720,
    );
    assert_eq!(
        offscreen.projected_screen_bounds(&basis, 1280, 720, 0),
        None
    );

    // 4-3: compute_depth_coc_px denominator +Inf overflow guard
    let focus_range = 1.7e308_f64;
    let linear_depth = 1.79e308_f64;
    let focus_distance = 0.0_f64;
    let blur_radius = 12.0_f64;
    let excess = (linear_depth - focus_distance).abs() - focus_range * 0.5;
    let expected_t = 1.0 / (focus_range / excess + 0.35);
    let expected_coc = expected_t * blur_radius;
    let actual_coc = compute_depth_coc_px(linear_depth, focus_distance, focus_range, blur_radius);
    assert!(
        actual_coc.is_finite() && actual_coc > 0.0 && actual_coc <= blur_radius,
        "overflowed denominator must yield finite positive coc, got {actual_coc}"
    );
    assert!(
        (actual_coc - expected_coc).abs() < 1e-6,
        "expected coc={expected_coc}, got {actual_coc}"
    );

    // Extreme blur_radius stays finite and clamped within [0.0, blur_radius]
    let max_coc = compute_depth_coc_px(1e308, -1e308, 1.0, f64::MAX);
    assert!(max_coc.is_finite() && (0.0..=f64::MAX).contains(&max_coc));

    // Existing contracts preserved
    assert_eq!(compute_depth_coc_px(5.0, 5.0, 1.0, 12.0), 0.0);
    assert_eq!(compute_depth_coc_px(-1.0, 5.0, 1.0, 12.0), 0.0);
    assert_eq!(compute_depth_coc_px(f64::NAN, 5.0, 1.0, 12.0), 0.0);
    assert_eq!(compute_depth_coc_px(5.0, f64::INFINITY, 1.0, 12.0), 0.0);
    let preview_scaled = compute_depth_coc_px(100.0, 5.0, 1.0, 48.0);
    assert!(preview_scaled > 24.0 && preview_scaled <= 48.0);
}
