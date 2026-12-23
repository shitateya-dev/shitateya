use shitateya_core::features::agent_bridge::domain::{
    run_preflight, PreflightClip, PreflightIssueCode, PreflightMediaAsset, PreflightProject,
    PreflightTrack, PreflightTrackKind,
};
use shitateya_core::features::timeline::domain::{
    AudioMixPlan, AudioMixPreset, ClipColorAdjustment, ClipTransform, TimelineClip,
    TimelineSequence, TimelineTrack, TrackKind,
};

fn build_preflight_project(tracks: Vec<PreflightTrack>) -> PreflightProject {
    PreflightProject {
        id: "proj_836".to_string(),
        name: "Solo Hidden Audio Check".to_string(),
        canvas_width: 1280,
        canvas_height: 720,
        media_pool: vec![
            PreflightMediaAsset {
                id: "asset_img".to_string(),
                name: "still.png".to_string(),
                path: "/assets/still.png".to_string(),
                duration_ms: None,
            },
            PreflightMediaAsset {
                id: "asset_vid".to_string(),
                name: "talk.mp4".to_string(),
                path: "/assets/talk.mp4".to_string(),
                duration_ms: Some(4_000),
            },
            PreflightMediaAsset {
                id: "asset_bgm".to_string(),
                name: "bgm.wav".to_string(),
                path: "/assets/bgm.wav".to_string(),
                duration_ms: Some(4_000),
            },
        ],
        layers: Vec::new(),
        tracks,
    }
}

fn make_timeline_clip(id: &str, name: &str, source_path: &str, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: source_path.to_string(),
        start_ms: 0,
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

fn make_timeline_track(
    id: &str,
    name: &str,
    kind: TrackKind,
    visible: bool,
    muted: bool,
    solo: bool,
    clips: Vec<TimelineClip>,
) -> TimelineTrack {
    TimelineTrack {
        id: id.to_string(),
        name: name.to_string(),
        kind,
        muted,
        solo,
        visible,
        volume_db: 0.0,
        gain_db: 0.0,
        pan: 0.0,
        clips,
        subtitle_cues: Vec::new(),
        default_fit_mode: None,
        default_subtitle_style: None,
    }
}

fn make_timeline_sequence(tracks: Vec<TimelineTrack>) -> TimelineSequence {
    let mut seq = TimelineSequence::default_studio_layout("proj_836".to_string(), 1280, 720, 30);
    seq.tracks = tracks;
    seq
}

fn video_track(
    id: &str,
    visible: bool,
    muted: bool,
    solo: bool,
    has_embedded_audio: bool,
    source_path: &str,
) -> PreflightTrack {
    let mut clip = PreflightClip::new("clip_v", "Video", source_path, 0, 2_000);
    clip.has_embedded_audio = has_embedded_audio;
    PreflightTrack {
        id: id.to_string(),
        name: "Video".to_string(),
        kind: PreflightTrackKind::Video,
        muted,
        solo,
        visible,
        volume_db: 0.0,
        clips: vec![clip],
        subtitle_cues: Vec::new(),
    }
}

fn audio_track(id: &str, muted: bool, solo: bool, clips: Vec<PreflightClip>) -> PreflightTrack {
    PreflightTrack {
        id: id.to_string(),
        name: "Audio".to_string(),
        kind: PreflightTrackKind::AudioBgm,
        muted,
        solo,
        visible: true,
        volume_db: 0.0,
        clips,
        subtitle_cues: Vec::new(),
    }
}

#[test]
fn scenario_836_video_solo_silences_bgm_and_hidden_video_matches_audio_mix_plan() {
    // 1. 映像トラック（付属音なし）のみ solo=true、BGM は solo=false / muted=false
    let seq_video_solo = make_timeline_sequence(vec![
        make_timeline_track(
            "v1",
            "Still Video",
            TrackKind::Video,
            true,
            false,
            true,
            vec![make_timeline_clip(
                "cv",
                "Still",
                "/assets/still.png",
                2_000,
            )],
        ),
        make_timeline_track(
            "a1",
            "BGM",
            TrackKind::AudioBgm,
            true,
            false,
            false,
            vec![make_timeline_clip("ca", "BGM", "/assets/bgm.wav", 2_000)],
        ),
    ]);
    let audible_1 = seq_video_solo.audible_track_ids(AudioMixPreset::FullMix);
    let mix_1 = AudioMixPlan::from_sequence(&seq_video_solo, AudioMixPreset::FullMix);

    let proj_1 = build_preflight_project(vec![
        video_track("v1", true, false, true, false, "/assets/still.png"),
        audio_track(
            "a1",
            false,
            false,
            vec![PreflightClip::new("ca", "BGM", "/assets/bgm.wav", 0, 2_000)],
        ),
    ]);
    let rep_1 = run_preflight(&proj_1, |_| true);
    let warn_1 = rep_1.has_code(PreflightIssueCode::NoAudibleAudio);
    println!(
        "CASE1_VIDEO_SOLO: audible_tracks={audible_1:?} mix_has_audio={} preflight_no_audio={warn_1}",
        mix_1.has_audio_output
    );

    // 1 解除後: 映像 solo=false
    let proj_1_fixed = build_preflight_project(vec![
        video_track("v1", true, false, false, false, "/assets/still.png"),
        audio_track(
            "a1",
            false,
            false,
            vec![PreflightClip::new("ca", "BGM", "/assets/bgm.wav", 0, 2_000)],
        ),
    ]);
    let rep_1_fixed = run_preflight(&proj_1_fixed, |_| true);
    let warn_1_fixed = rep_1_fixed.has_code(PreflightIssueCode::NoAudibleAudio);

    // 2. 空の音声トラックのみ solo=true、付属音付き映像トラックは solo=false
    let seq_audio_solo = make_timeline_sequence(vec![
        make_timeline_track(
            "v1",
            "Talk Video",
            TrackKind::Video,
            true,
            false,
            false,
            vec![make_timeline_clip("cv", "Talk", "/assets/talk.mp4", 2_000)],
        ),
        make_timeline_track(
            "a1",
            "Empty BGM",
            TrackKind::AudioBgm,
            true,
            false,
            true,
            vec![],
        ),
    ]);
    let mix_2 = AudioMixPlan::from_sequence(&seq_audio_solo, AudioMixPreset::FullMix);

    let proj_2 = build_preflight_project(vec![
        video_track("v1", true, false, false, true, "/assets/talk.mp4"),
        audio_track("a1", false, true, vec![]),
    ]);
    let rep_2 = run_preflight(&proj_2, |_| true);
    let issue_2 = rep_2
        .issues
        .iter()
        .find(|i| i.code == PreflightIssueCode::NoAudibleAudio);
    println!(
        "CASE2_AUDIO_SOLO_SILENCES_VIDEO: mix_has_audio={} preflight_no_audio={} msg={:?}",
        mix_2.has_audio_output,
        issue_2.is_some(),
        issue_2.map(|i| i.message_ja.as_str())
    );

    // 2 解除後: 音声 solo=false
    let proj_2_fixed = build_preflight_project(vec![
        video_track("v1", true, false, false, true, "/assets/talk.mp4"),
        audio_track("a1", false, false, vec![]),
    ]);
    let rep_2_fixed = run_preflight(&proj_2_fixed, |_| true);

    // 3. 付属音付き映像トラックが visible=false
    let seq_hidden_video = make_timeline_sequence(vec![make_timeline_track(
        "v1",
        "Hidden Talk",
        TrackKind::Video,
        false,
        false,
        false,
        vec![make_timeline_clip("cv", "Talk", "/assets/talk.mp4", 2_000)],
    )]);
    let mix_3 = AudioMixPlan::from_sequence(&seq_hidden_video, AudioMixPreset::FullMix);

    let proj_3 = build_preflight_project(vec![video_track(
        "v1",
        false,
        false,
        false,
        true,
        "/assets/talk.mp4",
    )]);
    let rep_3 = run_preflight(&proj_3, |_| true);
    let issue_3 = rep_3
        .issues
        .iter()
        .find(|i| i.code == PreflightIssueCode::NoAudibleAudio);
    println!(
        "CASE3_HIDDEN_VIDEO: mix_has_audio={} preflight_no_audio={} msg={:?}",
        mix_3.has_audio_output,
        issue_3.is_some(),
        issue_3.map(|i| i.message_ja.as_str())
    );

    // 3 解除後: visible=true
    let proj_3_fixed = build_preflight_project(vec![video_track(
        "v1",
        true,
        false,
        false,
        true,
        "/assets/talk.mp4",
    )]);
    let rep_3_fixed = run_preflight(&proj_3_fixed, |_| true);

    // 4. 付属音付き映像トラックが muted=true（配置済み音声 1 件が存在する）
    let proj_4 = build_preflight_project(vec![video_track(
        "v1",
        true,
        true,
        false,
        true,
        "/assets/talk.mp4",
    )]);
    let rep_4 = run_preflight(&proj_4, |_| true);
    let issue_4 = rep_4
        .issues
        .iter()
        .find(|i| i.code == PreflightIssueCode::NoAudibleAudio);
    println!(
        "CASE4_MUTED_VIDEO_MSG: preflight_no_audio={} msg={:?}",
        issue_4.is_some(),
        issue_4.map(|i| i.message_ja.as_str())
    );

    assert!(audible_1.is_empty());
    assert!(!mix_1.has_audio_output);
    assert!(warn_1, "video solo silencing BGM must warn NoAudibleAudio");
    assert!(
        !warn_1_fixed,
        "clearing video solo must clear NoAudibleAudio"
    );

    assert!(!mix_2.has_audio_output);
    let i2 = issue_2.expect("audio solo silencing video embedded audio must warn NoAudibleAudio");
    assert!(
        !i2.message_ja.contains("1 件も配置されていない"),
        "must not falsely say zero audio clips when video clip carries embedded audio: {}",
        i2.message_ja
    );
    assert!(!rep_2_fixed.has_code(PreflightIssueCode::NoAudibleAudio));

    assert!(!mix_3.has_audio_output);
    let i3 = issue_3.expect("hidden video track must warn NoAudibleAudio");
    assert!(
        !i3.message_ja.contains("1 件も配置されていない"),
        "must not falsely say zero audio clips when hidden video clip carries embedded audio: {}",
        i3.message_ja
    );
    assert!(!rep_3_fixed.has_code(PreflightIssueCode::NoAudibleAudio));

    let i4 = issue_4.expect("muted video track with embedded audio must warn NoAudibleAudio");
    assert!(
        !i4.message_ja.contains("1 件も配置されていない"),
        "must not falsely say zero audio clips when muted video clip carries embedded audio: {}",
        i4.message_ja
    );
}
