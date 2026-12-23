use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{json, Value};
use shitateya_core::app::{
    AppendMediaClipRequest, AppendMediaClipsOptions, ClipTrimPatch, CoreError, ShitateyaApp,
};
use shitateya_core::features::agent_bridge::application::flows::McpDispatchFlow;
use shitateya_core::features::agent_bridge::application::ports::McpToolExecutorPort;
use shitateya_core::features::agent_bridge::domain::AgentBridgeError;
use shitateya_core::features::project::domain::{
    CanvasSpec, ColorAdjustment, LayerKind, MediaAssetKind, WorkspaceMode,
};
use shitateya_core::features::timeline::application::flows::TrackStatePatch;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, DuckingRule, EasingKind,
    EffectKind, EffectSpec, KeyframeProperty, KeyframeSpec, SubtitleAnimation, SubtitleCue,
    SubtitlePosition, SubtitleStyle, TimelineClip, TimelineError, TrackKind, TransitionKind,
    TransitionSpec, VideoExportSpec,
};

fn ffmpeg_available() -> bool {
    Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success())
}

fn generate_test_media(dir: &Path) -> (PathBuf, PathBuf, PathBuf, PathBuf, PathBuf) {
    fs::create_dir_all(dir).expect("create temp media dir");
    let base_video = dir.join("base_video.mp4");
    let collage_photo = dir.join("collage_photo.png");
    let bgm_wav = dir.join("bgm.wav");
    let voice_wav = dir.join("ambient_voice.wav");
    let sfx_wav = dir.join("sfx_chime.wav");

    let run = |args: &[&str]| {
        let out = Command::new("ffmpeg")
            .args(args)
            .output()
            .expect("invoke ffmpeg to create fixture");
        assert!(
            out.status.success(),
            "ffmpeg fixture creation failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    };

    run(&[
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=duration=3:size=320x180:rate=24",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        base_video.to_str().expect("utf8"),
    ]);
    run(&[
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=#e07a5f:s=160x160:d=0.1",
        "-frames:v",
        "1",
        collage_photo.to_str().expect("utf8"),
    ]);
    run(&[
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=3",
        bgm_wav.to_str().expect("utf8"),
    ]);
    run(&[
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=880:duration=1",
        voice_wav.to_str().expect("utf8"),
    ]);
    run(&[
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=1320:duration=0.5",
        sfx_wav.to_str().expect("utf8"),
    ]);

    (base_video, collage_photo, bgm_wav, voice_wav, sfx_wav)
}

#[test]
fn scenario_timeline_photo_video_collage_keyframes_effects_ducking_and_music_only_export() {
    let work_dir = std::env::temp_dir().join(format!(
        "shitateya_timeline_scenario_{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&work_dir);

    let has_ffmpeg = ffmpeg_available();
    let (base_video, collage_photo, bgm_wav, voice_wav, sfx_wav) = if has_ffmpeg {
        generate_test_media(&work_dir)
    } else {
        (
            work_dir.join("virtual_base.mp4"),
            work_dir.join("virtual_photo.png"),
            work_dir.join("virtual_bgm.wav"),
            work_dir.join("virtual_voice.wav"),
            work_dir.join("virtual_sfx.wav"),
        )
    };

    let app = ShitateyaApp::new();
    let created = app
        .create_project(
            "Family Trip Reel".to_string(),
            CanvasSpec {
                width: 320,
                height: 568,
                fps: 24,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("project created");
    let project_id = created.document.id;

    // Probe real media files into MediaPool when ffmpeg generated fixtures
    if has_ffmpeg {
        let (snap_after_probe, added) = app
            .add_media_assets(
                &project_id,
                &[
                    base_video.to_string_lossy().to_string(),
                    collage_photo.to_string_lossy().to_string(),
                    bgm_wav.to_string_lossy().to_string(),
                ],
                "gui",
            )
            .expect("real media files probe cleanly");
        assert_eq!(added.len(), 3);
        assert_eq!(snap_after_probe.document.media_pool.len(), 3);

        let video_asset = added
            .iter()
            .find(|a| a.kind == MediaAssetKind::Video)
            .expect("video");
        assert_eq!(video_asset.width, Some(320));
        assert_eq!(video_asset.height, Some(180));
        assert!(video_asset.duration_ms.unwrap_or(0) >= 2_500);

        let image_asset = added
            .iter()
            .find(|a| a.kind == MediaAssetKind::Image)
            .expect("image");
        assert_eq!(image_asset.width, Some(160));
        assert_eq!(image_asset.height, Some(160));

        let audio_asset = added
            .iter()
            .find(|a| a.kind == MediaAssetKind::Audio)
            .expect("audio");
        assert!(audio_asset.duration_ms.unwrap_or(0) >= 2_500);
        assert_eq!(audio_asset.waveform_peaks.len(), 64);
        assert!(audio_asset.waveform_peaks.iter().any(|&p| p > 0.05));
    }

    app.set_workspace(&project_id, WorkspaceMode::Timeline, "gui")
        .expect("switched to timeline");
    app.add_timeline_track(
        &project_id,
        "v3".to_string(),
        "Video 3 (Photo Collage)".to_string(),
        TrackKind::Video,
        "gui",
    )
    .expect("added v3 track");

    // Base video on V1 with anti-head-cut crop, slight zoom, brighten shadows, Fade in, and subtle vignette
    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "clip_base".to_string(),
            name: "Main Scene".to_string(),
            source_path: base_video.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 3_000,
            source_in_ms: 0,
            transform: ClipTransform {
                crop_x: 0.05,
                crop_y: 0.05,
                crop_width: 0.90,
                crop_height: 0.90,
                zoom: 1.1,
                pan_x: 0.0,
                pan_y: -0.04,
                rotation_deg: 0.0,
                opacity: 1.0,
            },
            adjustment: ClipColorAdjustment {
                exposure: 0.5,
                contrast: 0.12,
                shadows: 0.30,
                temperature: 0.15,
                ..ClipColorAdjustment::default()
            },
            transition_in: Some(TransitionSpec {
                kind: TransitionKind::Fade,
                duration_ms: 400,
            }),
            keyframes: Vec::new(),
            effects: vec![EffectSpec {
                id: "eff_vignette".to_string(),
                kind: EffectKind::Vignette,
                enabled: true,
                intensity: 0.35,
                color_hex: None,
                secondary: None,
            }],
            volume_db: 0.0,
            audio_gain_db: 0.0,
            fade_in_ms: 0,
            fade_out_ms: 0,
            muted: false,
            fit_mode: None,
            start_frame: None,
            duration_frames: None,
            source_in_frame: None,
        },
        ClipPlacementMode::Append,
        "gui",
    )
    .expect("v1 clip added");

    // Photo collage / PiP overlay on V2 with keyframed PanX/Zoom animation + Border effect + CrossDissolve
    app.add_timeline_clip(
        &project_id,
        "v2",
        TimelineClip {
            id: "clip_photo_pip".to_string(),
            name: "Memory Photo PiP".to_string(),
            source_path: collage_photo.to_string_lossy().to_string(),
            start_ms: 500,
            duration_ms: 2_000,
            source_in_ms: 0,
            transform: ClipTransform {
                zoom: 0.45,
                pan_x: 0.22,
                pan_y: -0.18,
                rotation_deg: 0.0,
                opacity: 0.90,
                ..ClipTransform::default()
            },
            adjustment: ClipColorAdjustment::default(),
            transition_in: Some(TransitionSpec {
                kind: TransitionKind::CrossDissolve,
                duration_ms: 350,
            }),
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
        },
        ClipPlacementMode::Append,
        "gui",
    )
    .expect("v2 photo PiP added");

    app.upsert_clip_keyframe(
        &project_id,
        "v2",
        "clip_photo_pip",
        KeyframeSpec {
            id: "kf_pan_0".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: 0,
            value: -0.15,
            easing: EasingKind::EaseInOut,
        },
        "gui",
    )
    .expect("pan keyframe 0");
    app.upsert_clip_keyframe(
        &project_id,
        "v2",
        "clip_photo_pip",
        KeyframeSpec {
            id: "kf_pan_1".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: 2_000,
            value: 0.22,
            easing: EasingKind::EaseInOut,
        },
        "gui",
    )
    .expect("pan keyframe 1");
    app.upsert_clip_keyframe(
        &project_id,
        "v2",
        "clip_photo_pip",
        KeyframeSpec {
            id: "kf_zoom_0".to_string(),
            property: KeyframeProperty::Zoom,
            time_ms: 0,
            value: 0.40,
            easing: EasingKind::EaseOut,
        },
        "gui",
    )
    .expect("zoom keyframe 0");
    app.upsert_clip_keyframe(
        &project_id,
        "v2",
        "clip_photo_pip",
        KeyframeSpec {
            id: "kf_zoom_1".to_string(),
            property: KeyframeProperty::Zoom,
            time_ms: 2_000,
            value: 0.55,
            easing: EasingKind::EaseOut,
        },
        "gui",
    )
    .expect("zoom keyframe 1");

    app.add_clip_effect(
        &project_id,
        "v2",
        "clip_photo_pip",
        EffectSpec {
            id: "eff_border".to_string(),
            kind: EffectKind::Border,
            enabled: true,
            intensity: 4.0,
            color_hex: Some("#ffffff".to_string()),
            secondary: None,
        },
        "gui",
    )
    .expect("border effect added");
    app.add_clip_effect(
        &project_id,
        "v2",
        "clip_photo_pip",
        EffectSpec {
            id: "eff_blur".to_string(),
            kind: EffectKind::GaussianBlur,
            enabled: true,
            intensity: 0.8,
            color_hex: None,
            secondary: None,
        },
        "gui",
    )
    .expect("blur effect added");

    // Multi-track audio: A1 BGM, A2 Ambient voice (1.0s-2.0s), A3 SFX (2.2s-2.7s)
    app.add_timeline_clip(
        &project_id,
        "a_bgm",
        TimelineClip {
            id: "clip_bgm".to_string(),
            name: "Acoustic Theme".to_string(),
            source_path: bgm_wav.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 3_000,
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
        },
        ClipPlacementMode::Append,
        "gui",
    )
    .expect("BGM clip added");

    app.add_timeline_clip(
        &project_id,
        "a_ambient",
        TimelineClip {
            id: "clip_voice".to_string(),
            name: "Cheers & Laughter".to_string(),
            source_path: voice_wav.to_string_lossy().to_string(),
            start_ms: 1_000,
            duration_ms: 1_000,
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
        },
        ClipPlacementMode::Append,
        "gui",
    )
    .expect("ambient voice clip added");

    app.add_timeline_clip(
        &project_id,
        "a_sfx",
        TimelineClip {
            id: "clip_sfx".to_string(),
            name: "Shutter Click".to_string(),
            source_path: sfx_wav.to_string_lossy().to_string(),
            start_ms: 2_200,
            duration_ms: 500,
            source_in_ms: 0,
            transform: ClipTransform::default(),
            adjustment: ClipColorAdjustment::default(),
            transition_in: None,
            keyframes: Vec::new(),
            effects: Vec::new(),
            volume_db: -3.0,
            audio_gain_db: 0.0,
            fade_in_ms: 0,
            fade_out_ms: 0,
            muted: false,
            fit_mode: None,
            start_frame: None,
            duration_frames: None,
            source_in_frame: None,
        },
        ClipPlacementMode::Append,
        "gui",
    )
    .expect("SFX clip added");

    // Duck A1 BGM by -12 dB whenever A2 Ambient voice plays
    app.upsert_ducking_rule(
        &project_id,
        DuckingRule {
            id: "duck_bgm_on_voice".to_string(),
            trigger_track_id: "a_ambient".to_string(),
            target_track_id: "a_bgm".to_string(),
            attenuation_db: -12.0,
            attack_ms: 80,
            release_ms: 300,
            enabled: true,
        },
        "gui",
    )
    .expect("ducking rule configured");

    // Universal styled subtitle cues + SRT round-trip check
    app.upsert_subtitle_cue(
        &project_id,
        "sub_1",
        SubtitleCue {
            id: "cue_1".to_string(),
            start_ms: 200,
            end_ms: 1_500,
            text: "Walking together at sunset".to_string(),
            style: SubtitleStyle {
                font_size: 46,
                position: SubtitlePosition::Bottom,
                animation: SubtitleAnimation::Fade,
                ..SubtitleStyle::default()
            },
            karaoke: None,
        },
        "gui",
    )
    .expect("subtitle cue 1 added");
    app.upsert_subtitle_cue(
        &project_id,
        "sub_1",
        SubtitleCue {
            id: "cue_2".to_string(),
            start_ms: 1_500,
            end_ms: 2_800,
            text: "Holding onto this moment".to_string(),
            style: SubtitleStyle {
                font_size: 46,
                position: SubtitlePosition::Center,
                animation: SubtitleAnimation::SlideUp,
                ..SubtitleStyle::default()
            },
            karaoke: None,
        },
        "gui",
    )
    .expect("subtitle cue 2 added");

    let exported_srt = app
        .export_subtitles_srt(&project_id, Some("sub_1"))
        .expect("SRT export succeeds");
    assert!(exported_srt.contains("00:00:00,200 --> 00:00:01,500"));
    assert!(exported_srt.contains("Walking together at sunset"));
    assert!(exported_srt.contains("Holding onto this moment"));

    // Verify real timeline frame preview renders valid composited PNG at t=1000ms
    let frame_1s = app
        .render_timeline_frame(&project_id, 1_000, Some(320))
        .expect("timeline frame preview renders");
    assert!(frame_1s.bytes.starts_with(b"\x89PNG"));
    assert_eq!(frame_1s.width, 320);
    if has_ffmpeg {
        assert_eq!(
            frame_1s.active_clip_ids,
            vec!["clip_base".to_string(), "clip_photo_pip".to_string()]
        );
    }

    // Verify pure domain gain rules across FullMix / MusicOnly / VoiceOnly
    let seq = app.get_timeline(&project_id).expect("timeline loaded");
    assert_eq!(
        seq.effective_audio_gain_db("a_bgm", 500, AudioMixPreset::FullMix),
        Some(0.0)
    );
    assert_eq!(
        seq.effective_audio_gain_db("a_bgm", 1_500, AudioMixPreset::FullMix),
        Some(-12.0)
    );
    assert_eq!(
        seq.effective_audio_gain_db("a_ambient", 1_500, AudioMixPreset::FullMix),
        Some(0.0)
    );
    assert_eq!(
        seq.effective_audio_gain_db("a_bgm", 1_500, AudioMixPreset::MusicOnly),
        Some(0.0)
    );
    assert_eq!(
        seq.effective_audio_gain_db("a_ambient", 1_500, AudioMixPreset::MusicOnly),
        None
    );
    assert_eq!(
        seq.effective_audio_gain_db("a_sfx", 2_300, AudioMixPreset::MusicOnly),
        None
    );
    assert_eq!(
        seq.effective_audio_gain_db("a_ambient", 1_500, AudioMixPreset::VoiceOnly),
        Some(0.0)
    );
    assert_eq!(
        seq.effective_audio_gain_db("a_bgm", 1_500, AudioMixPreset::VoiceOnly),
        None
    );

    // Export 1: FullMix with subtitles, keyframes, and effects enabled
    let full_mp4 = work_dir.join("out_full_mix.mp4");
    let full_outcome = app
        .export_video(
            &project_id,
            &VideoExportSpec {
                output_path: full_mp4.to_string_lossy().to_string(),
                width: 320,
                height: 568,
                fps: 24,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: true,
            },
        )
        .expect("FullMix export succeeds");

    assert_eq!(full_outcome.audible_track_ids.len(), 3);
    assert!(full_outcome
        .ffmpeg_filter_summary
        .contains("ducking_rules=1"));
    assert!(full_outcome
        .ffmpeg_filter_summary
        .contains("subtitles=true"));
    assert!(full_outcome.ffmpeg_filter_summary.contains("keyframes=4"));
    assert!(full_outcome.ffmpeg_filter_summary.contains("effects=3"));
    let full_args_joined = full_outcome.ffmpeg_args.join(" ");
    if full_outcome.executed_ffmpeg {
        assert!(full_args_joined.contains("f32le"));
        // 基本色調補正（7項目）は Issue #571 で FFmpeg 近似フィルタ（eq / colorbalance）から
        // 確認画面と単一の評価器（apply_clip_color_pipeline_rgba）を共有する rawvideo FIFO へ統一した。
        // 二重適用を防ぐため、実 FIFO 書き出し経路では基本色調の近似フィルタを含まないことを確認する。
        assert!(
            full_args_joined.contains("rawvideo"),
            "primary color graded clip must be rendered via exact rawvideo RGBA stream"
        );
        assert!(
            !full_args_joined.contains("colorbalance="),
            "approximate FFmpeg colorbalance must not be applied on top of baked primary color"
        );
        assert!(
            !full_args_joined.contains("eq=brightness="),
            "approximate FFmpeg eq=brightness must not be applied on top of baked primary color"
        );
    } else {
        assert!(full_args_joined.contains("eval=frame"));
        assert!(full_args_joined.contains("colorbalance="));
        assert!(full_args_joined.contains("eq=brightness="));
    }
    assert!(full_args_joined.contains("gblur=sigma="));
    assert!(full_args_joined.contains("vignette="));
    assert!(
        full_args_joined.contains("rawvideo") || full_args_joined.contains("zoompan="),
        "animated zoom clip must be rendered via subpixel smooth-zoom rawvideo stream or zoompan filter"
    );

    if has_ffmpeg {
        assert!(full_outcome.executed_ffmpeg);
        assert!(
            full_outcome.subtitles_burned_in,
            "字幕は確認用静止画と同じ絵として映像へ焼き込まれること"
        );
        assert!(
            !full_args_joined.contains("mov_text"),
            "焼き込んだ字幕と二重に表示される文字字幕トラックを入れないこと"
        );
        let bytes = fs::read(&full_mp4).expect("read FullMix MP4");
        assert!(bytes.len() > 1024, "FullMix MP4 should be non-trivial");
        assert_eq!(&bytes[4..8], b"ftyp", "FullMix output must be valid MP4");
    }

    // Export 2: Switch to MusicOnly (ambient & SFX excluded, BGM unducked) and subtitles OFF
    app.set_audio_mix_preset(&project_id, AudioMixPreset::MusicOnly, "gui")
        .expect("switched to MusicOnly");
    let music_mp4 = work_dir.join("out_music_only.mp4");
    let music_outcome = app
        .export_video(
            &project_id,
            &VideoExportSpec {
                output_path: music_mp4.to_string_lossy().to_string(),
                width: 320,
                height: 568,
                fps: 24,
                mix_preset: AudioMixPreset::MusicOnly,
                include_subtitles: false,
            },
        )
        .expect("MusicOnly export succeeds");

    assert_eq!(music_outcome.audible_track_ids, vec!["a_bgm".to_string()]);
    assert!(music_outcome
        .ffmpeg_filter_summary
        .contains("ducking_rules=0"));
    assert!(music_outcome
        .ffmpeg_filter_summary
        .contains("subtitles=false"));
    let music_args_joined = music_outcome.ffmpeg_args.join(" ");
    assert!(
        !music_args_joined.contains("ambient_voice.wav"),
        "MusicOnly must exclude ambient audio"
    );
    assert!(
        !music_args_joined.contains("eval=frame"),
        "MusicOnly must remove BGM ducking envelope"
    );
    assert!(
        !music_args_joined.contains("mov_text"),
        "include_subtitles=false must omit subtitle stream"
    );

    if has_ffmpeg {
        assert!(music_outcome.executed_ffmpeg);
        let bytes = fs::read(&music_mp4).expect("read MusicOnly MP4");
        assert!(bytes.len() > 1024, "MusicOnly MP4 should be non-trivial");
        assert_eq!(&bytes[4..8], b"ftyp", "MusicOnly output must be valid MP4");

        // Error path: mixing real existing media with a missing media file yields Export error
        app.add_timeline_clip(
            &project_id,
            "v3",
            TimelineClip {
                id: "clip_missing".to_string(),
                name: "Missing Photo".to_string(),
                source_path: work_dir
                    .join("does_not_exist.png")
                    .to_string_lossy()
                    .to_string(),
                start_ms: 0,
                duration_ms: 1_000,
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
            },
            ClipPlacementMode::Append,
            "gui",
        )
        .expect("missing clip added");
        let missing_err = app.export_video(
            &project_id,
            &VideoExportSpec {
                output_path: work_dir
                    .join("should_fail.mp4")
                    .to_string_lossy()
                    .to_string(),
                width: 320,
                height: 568,
                fps: 24,
                mix_preset: AudioMixPreset::MusicOnly,
                include_subtitles: false,
            },
        );
        assert!(matches!(
            missing_err,
            Err(CoreError::Timeline(TimelineError::Export(_)))
        ));
    }

    // Switching back to FullMix preserves all original ducking rules non-destructively
    let restored_full = app
        .set_audio_mix_preset(&project_id, AudioMixPreset::FullMix, "gui")
        .expect("restored FullMix");
    assert_eq!(restored_full.ducking_rules.len(), 1);
    assert_eq!(
        restored_full
            .active_ducking_rules(AudioMixPreset::FullMix)
            .len(),
        1
    );

    let _ = fs::remove_dir_all(&work_dir);
}

#[test]
fn scenario_collision_free_append_overlay_move_trim_split_and_srt_import() {
    let app = ShitateyaApp::new();
    let created = app
        .create_project(
            "Collision Prevention Studio".to_string(),
            CanvasSpec {
                width: 1920,
                height: 1080,
                fps: 30,
                background_hex: "#101216".to_string(),
            },
            "gui",
        )
        .expect("project created");
    let pid = created.document.id;

    // 1. Batch append 3 photos onto v1 in Append mode -> strictly sequential [0..3000], [3000..6000], [6000..9000]
    let after_append = app
        .append_media_clips(
            &pid,
            &[
                AppendMediaClipRequest {
                    asset_id: None,
                    source_path: Some("/tmp/photo_a.png".to_string()),
                    name: Some("Photo A".to_string()),
                    duration_ms: Some(3_000),
                },
                AppendMediaClipRequest {
                    asset_id: None,
                    source_path: Some("/tmp/photo_b.png".to_string()),
                    name: Some("Photo B".to_string()),
                    duration_ms: Some(3_000),
                },
                AppendMediaClipRequest {
                    asset_id: None,
                    source_path: Some("/tmp/photo_c.png".to_string()),
                    name: Some("Photo C".to_string()),
                    duration_ms: Some(3_000),
                },
            ],
            AppendMediaClipsOptions {
                track_id: Some("v1".to_string()),
                placement_mode: ClipPlacementMode::Append,
                ..AppendMediaClipsOptions::default()
            },
            "gui",
        )
        .expect("batch append succeeds");

    let v1 = after_append
        .tracks
        .iter()
        .find(|t| t.id == "v1")
        .expect("v1 exists");
    assert_eq!(v1.clips.len(), 3);
    assert_eq!(v1.clips[0].start_ms, 0);
    assert_eq!(v1.clips[1].start_ms, 3_000);
    assert_eq!(v1.clips[2].start_ms, 6_000);

    // 2. Batch overlay 2 photos at t=1000ms on v1 -> auto-routes to v2 and auto-creates v3 with zero overlap!
    let after_overlay = app
        .append_media_clips(
            &pid,
            &[
                AppendMediaClipRequest {
                    asset_id: None,
                    source_path: Some("/tmp/pip_1.png".to_string()),
                    name: Some("PiP 1".to_string()),
                    duration_ms: Some(2_000),
                },
                AppendMediaClipRequest {
                    asset_id: None,
                    source_path: Some("/tmp/pip_2.png".to_string()),
                    name: Some("PiP 2".to_string()),
                    duration_ms: Some(2_000),
                },
            ],
            AppendMediaClipsOptions {
                track_id: Some("v1".to_string()),
                placement_mode: ClipPlacementMode::Overlay,
                start_ms: Some(1_000),
                ..AppendMediaClipsOptions::default()
            },
            "gui",
        )
        .expect("batch overlay succeeds");

    let v2 = after_overlay
        .tracks
        .iter()
        .find(|t| t.id == "v2")
        .expect("v2 exists");
    let v3 = after_overlay
        .tracks
        .iter()
        .find(|t| t.id == "v3")
        .expect("v3 auto-allocated");
    assert_eq!(v2.clips.len(), 1);
    assert_eq!(v2.clips[0].start_ms, 1_000);
    assert_eq!(v3.clips.len(), 1);
    assert_eq!(v3.clips[0].start_ms, 1_000);

    // 3. Move clip on v1[2] onto colliding slot 500ms -> automatically snaps past existing clips without overlapping!
    let clip_c_id = v1.clips[2].id.clone();
    let moved = app
        .move_timeline_clip(&pid, "v1", &clip_c_id, "v1", 500, "gui")
        .expect("move snaps cleanly");
    let v1_after_move = moved.tracks.iter().find(|t| t.id == "v1").unwrap();
    for pair in v1_after_move.clips.windows(2) {
        assert!(
            pair[0].end_ms() <= pair[1].start_ms,
            "no two clips on v1 may overlap after move"
        );
    }

    // 4. Split v1[0] at 1500ms -> two consecutive halves [0..1500] and [1500..3000]
    let clip_a_id = v1.clips[0].id.clone();
    let (after_split, right_id) = app
        .split_timeline_clip(&pid, "v1", &clip_a_id, 1_500, None, "gui")
        .expect("split succeeds");
    let v1_split = after_split.tracks.iter().find(|t| t.id == "v1").unwrap();
    let left = v1_split.clips.iter().find(|c| c.id == clip_a_id).unwrap();
    let right = v1_split.clips.iter().find(|c| c.id == right_id).unwrap();
    assert_eq!((left.start_ms, left.duration_ms), (0, 1_500));
    assert_eq!(
        (right.start_ms, right.duration_ms, right.source_in_ms),
        (1_500, 1_500, 1_500)
    );

    // 5. Trim & toggle track visibility/mute/solo
    let trimmed = app
        .trim_timeline_clip(
            &pid,
            "v1",
            &right_id,
            ClipTrimPatch {
                start_ms: None,
                duration_ms: Some(1_200),
                source_in_ms: Some(1_800),
                ..Default::default()
            },
            "gui",
        )
        .expect("trim succeeds");
    let right_trimmed = trimmed
        .tracks
        .iter()
        .find(|t| t.id == "v1")
        .unwrap()
        .clips
        .iter()
        .find(|c| c.id == right_id)
        .unwrap();
    assert_eq!(right_trimmed.duration_ms, 1_200);
    assert_eq!(right_trimmed.source_in_ms, 1_800);

    let track_hidden = app
        .set_track_state(
            &pid,
            "v2",
            TrackStatePatch {
                muted: None,
                solo: None,
                visible: Some(false),
                volume_db: None,
            },
            "gui",
        )
        .expect("track visibility updated");
    assert!(
        !track_hidden
            .tracks
            .iter()
            .find(|t| t.id == "v2")
            .unwrap()
            .visible
    );

    // 6. SRT import -> cue removal -> SRT export
    let sample_srt = "1\n00:00:00,500 --> 00:00:02,000\nFirst subtitle line\n\n2\n00:00:02,500 --> 00:00:04,000\nSecond subtitle line\n";
    let imported = app
        .import_subtitles_srt(&pid, "sub_1", sample_srt, true, "gui")
        .expect("SRT import succeeds");
    let sub_track = imported.tracks.iter().find(|t| t.id == "sub_1").unwrap();
    assert_eq!(sub_track.subtitle_cues.len(), 2);
    let first_cue_id = sub_track.subtitle_cues[0].id.clone();

    let after_rm = app
        .remove_subtitle_cue(&pid, "sub_1", &first_cue_id, "gui")
        .expect("remove subtitle cue succeeds");
    assert_eq!(
        after_rm
            .tracks
            .iter()
            .find(|t| t.id == "sub_1")
            .unwrap()
            .subtitle_cues
            .len(),
        1
    );
}

struct CoreScenarioMcpExecutor<'a> {
    app: &'a ShitateyaApp,
}

impl CoreScenarioMcpExecutor<'_> {
    fn save_bundle(&self, project_id: &str, project_path: &str) -> Result<Value, AgentBridgeError> {
        let snap = self
            .app
            .save_project_to_path(project_id, project_path)
            .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
        let tl = self
            .app
            .get_timeline(project_id)
            .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
        Ok(json!({
            "project_path": snap.file_path.unwrap_or_else(|| project_path.to_string()),
            "project": snap.document,
            "timeline": tl,
        }))
    }

    fn load_bundle(&self, project_path: &str) -> Result<String, AgentBridgeError> {
        let snap = self
            .app
            .open_project_from_path(project_path, "agent:mcp")
            .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
        Ok(snap.document.id)
    }
}

impl McpToolExecutorPort for CoreScenarioMcpExecutor<'_> {
    fn execute_tool(&self, tool_name: &str, args: &Value) -> Result<Value, AgentBridgeError> {
        let path = args["project_path"]
            .as_str()
            .ok_or_else(|| AgentBridgeError::InvalidRequest("Missing project_path".to_string()))?;
        match tool_name {
            "create_project" => {
                let name = args["name"].as_str().unwrap_or("Untitled").to_string();
                let created = self
                    .app
                    .create_project(
                        name,
                        CanvasSpec {
                            width: args["width"].as_u64().unwrap_or(1920) as u32,
                            height: args["height"].as_u64().unwrap_or(1080) as u32,
                            fps: args["fps"].as_u64().unwrap_or(30) as u32,
                            background_hex: "#18191c".to_string(),
                        },
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.save_bundle(&created.document.id, path)
            }
            "add_layer" => {
                let pid = self.load_bundle(path)?;
                let name = args["name"].as_str().unwrap_or("Layer").to_string();
                self.app
                    .add_layer(
                        &pid,
                        name,
                        LayerKind::Image,
                        args["source_path"].as_str().map(str::to_string),
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.save_bundle(&pid, path)
            }
            "apply_adjustment" => {
                let pid = self.load_bundle(path)?;
                self.app
                    .apply_master_adjustment(
                        &pid,
                        ColorAdjustment {
                            exposure: args["exposure"].as_f64().unwrap_or(0.0),
                            contrast: args["contrast"].as_f64().unwrap_or(0.0),
                            ..ColorAdjustment::default()
                        },
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.save_bundle(&pid, path)
            }
            "add_timeline_clip" => {
                let pid = self.load_bundle(path)?;
                let track_id = args["track_id"].as_str().unwrap_or("v1");
                self.app
                    .add_timeline_clip(
                        &pid,
                        track_id,
                        TimelineClip {
                            id: args["id"].as_str().unwrap_or("clip_1").to_string(),
                            name: args["name"].as_str().unwrap_or("Clip").to_string(),
                            source_path: args["source_path"]
                                .as_str()
                                .unwrap_or("/tmp/clip.mp4")
                                .to_string(),
                            start_ms: args["start_ms"].as_u64().unwrap_or(0) as u32,
                            duration_ms: args["duration_ms"].as_u64().unwrap_or(2000) as u32,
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
                        },
                        ClipPlacementMode::Append,
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.save_bundle(&pid, path)
            }
            "set_audio_mix_preset" => {
                let pid = self.load_bundle(path)?;
                let preset = match args["preset"].as_str().unwrap_or("full_mix") {
                    "music_only" => AudioMixPreset::MusicOnly,
                    "voice_only" => AudioMixPreset::VoiceOnly,
                    _ => AudioMixPreset::FullMix,
                };
                self.app
                    .set_audio_mix_preset(&pid, preset, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.save_bundle(&pid, path)
            }
            "inspect_project" => {
                let pid = self.load_bundle(path)?;
                self.save_bundle(&pid, path)
            }
            other => Err(AgentBridgeError::InvalidRequest(format!(
                "Unhandled tool in test executor: {other}"
            ))),
        }
    }
}

#[test]
fn scenario_mcp_tools_call_edit_and_sht_reload_consistency() {
    let project_path = std::env::temp_dir().join(format!(
        "shitateya_mcp_reload_scenario_{}.sht",
        std::process::id()
    ));
    let path_str = project_path.to_string_lossy().to_string();

    // 1. Agent edits project exclusively via MCP JSON-RPC 2.0 protocol
    let agent_app = ShitateyaApp::new();
    let executor = CoreScenarioMcpExecutor { app: &agent_app };
    let flow = McpDispatchFlow::with_exposure(
        "shitateya",
        "0.0.1",
        &executor,
        shitateya_core::features::agent_bridge::domain::McpToolExposureConfig::full(),
    );

    let init = flow
        .handle_json_line(r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#)
        .expect("initialize returns payload");
    assert_eq!(init["result"]["protocolVersion"], "2024-11-05");
    assert_eq!(init["result"]["serverInfo"]["name"], "shitateya");

    assert!(flow
        .handle_json_line(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#)
        .is_none());

    let listed = flow
        .handle_json_line(r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#)
        .expect("tools/list responds");
    let tool_names: Vec<&str> = listed["result"]["tools"]
        .as_array()
        .expect("tools array")
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(tool_names.len() >= 34);
    for required in [
        "create_project",
        "inspect_project",
        "add_media_assets",
        "add_layer",
        "import_psd",
        "update_layer",
        "apply_adjustment",
        "apply_crop",
        "undo_project",
        "redo_project",
        "add_timeline_track",
        "set_track_state",
        "add_timeline_clip",
        "append_media_clips",
        "move_timeline_clip",
        "trim_timeline_clip",
        "split_timeline_clip",
        "remove_timeline_clip",
        "update_clip_transform",
        "update_clip_adjustment",
        "set_clip_transition",
        "upsert_clip_keyframe",
        "add_clip_effect",
        "upsert_ducking_rule",
        "set_audio_mix_preset",
        "upsert_subtitle_cue",
        "remove_subtitle_cue",
        "render_timeline_frame",
        "export_image",
        "export_video",
    ] {
        assert!(
            tool_names.contains(&required),
            "Missing required MCP tool '{required}'"
        );
    }

    let send_call = |id: u32, name: &str, arguments: Value| {
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": { "name": name, "arguments": arguments }
        });
        let resp = flow
            .handle_json_line(&req.to_string())
            .expect("tools/call responds");
        assert_eq!(resp["result"]["isError"], false, "unexpected error: {resp}");
        resp["result"]["structuredContent"].clone()
    };

    send_call(
        3,
        "create_project",
        json!({ "project_path": path_str, "name": "AI Basted Film", "width": 1080, "height": 1920, "fps": 30 }),
    );
    send_call(
        4,
        "add_layer",
        json!({ "project_path": path_str, "name": "Cover Still", "source_path": "/tmp/cover.png" }),
    );
    send_call(
        5,
        "apply_adjustment",
        json!({ "project_path": path_str, "exposure": 0.65, "contrast": 0.2 }),
    );
    send_call(
        6,
        "add_timeline_clip",
        json!({ "project_path": path_str, "track_id": "v1", "id": "c1", "name": "Opening", "source_path": "/tmp/open.mp4", "start_ms": 0, "duration_ms": 5000 }),
    );
    send_call(
        7,
        "set_audio_mix_preset",
        json!({ "project_path": path_str, "preset": "music_only" }),
    );

    // Unknown tool produces clean MCP tool error without panicking
    let unknown_resp = flow
        .handle_json_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 99,
                "method": "tools/call",
                "params": { "name": "nonexistent_tool", "arguments": {} }
            })
            .to_string(),
        )
        .expect("unknown tool responds");
    assert_eq!(unknown_resp["result"]["isError"], true);

    // 2. Reload the saved .sht in a brand-new ShitateyaApp instance (both Photo and Timeline hydrate automatically!)
    let gui_app = ShitateyaApp::new();
    let reloaded_project = gui_app
        .open_project_from_path(&path_str, "gui")
        .expect("GUI opens agent-saved .sht project");
    assert_eq!(reloaded_project.document.name, "AI Basted Film");
    assert_eq!(reloaded_project.document.layers.len(), 1);
    assert_eq!(reloaded_project.document.layers[0].name, "Cover Still");
    assert!((reloaded_project.document.master_adjustment.exposure - 0.65).abs() < 1e-6);

    let reloaded_timeline = gui_app
        .get_timeline(&reloaded_project.document.id)
        .expect("reloaded timeline readable automatically from .sht");
    assert_eq!(
        reloaded_timeline.active_mix_preset,
        AudioMixPreset::MusicOnly
    );
    assert_eq!(reloaded_timeline.total_duration_ms(), 5_000);
    let v1 = reloaded_timeline
        .tracks
        .iter()
        .find(|t| t.id == "v1")
        .expect("v1 track");
    assert_eq!(v1.clips.len(), 1);
    assert_eq!(v1.clips[0].name, "Opening");

    let _ = fs::remove_file(&project_path);
}

fn extract_mp4_frame_rgb24(mp4_path: &Path, time_sec: f64) -> Vec<u8> {
    let out = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{time_sec:.3}"),
            "-i",
            mp4_path.to_str().expect("utf8 mp4 path"),
            "-frames:v",
            "1",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "pipe:1",
        ])
        .output()
        .expect("invoke ffmpeg to extract verification frame");
    assert!(
        out.status.success(),
        "failed to extract frame at {time_sec}s: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(
        !out.stdout.is_empty(),
        "extracted RGB24 frame at {time_sec}s was empty"
    );
    out.stdout
}

fn mean_abs_diff(a: &[u8], b: &[u8]) -> f64 {
    assert_eq!(a.len(), b.len(), "frame byte lengths must match");
    let sum: u64 = a
        .iter()
        .zip(b.iter())
        .map(|(&x, &y)| u64::from(x.abs_diff(y)))
        .sum();
    sum as f64 / (a.len().max(1) as f64)
}

fn mean_rgb_luma(rgb: &[u8]) -> f64 {
    let sum: u64 = rgb.iter().map(|&v| u64::from(v)).sum();
    sum as f64 / (rgb.len().max(1) as f64)
}

#[test]
fn scenario_subtitle_burnin_dynamic_opacity_crop_keyframes_and_portrait_cover_fit() {
    let work_dir = std::env::temp_dir().join(format!(
        "shitateya_sub_kf_cover_scenario_{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&work_dir);
    fs::create_dir_all(&work_dir).expect("create temp dir");

    let has_ffmpeg = ffmpeg_available();
    let landscape_clip = work_dir.join("landscape_coral.png");
    let bright_panel = work_dir.join("bright_panel.png");
    let dark_bg = work_dir.join("dark_bg.png");

    if has_ffmpeg {
        let make_img = |color: &str, size: &str, out: &Path| {
            let status = Command::new("ffmpeg")
                .args([
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    &format!("color=c={color}:s={size}:d=0.1"),
                    "-frames:v",
                    "1",
                    out.to_str().expect("utf8"),
                ])
                .output()
                .expect("create fixture image");
            assert!(
                status.status.success(),
                "fixture image generation failed: {}",
                String::from_utf8_lossy(&status.stderr)
            );
        };
        make_img("#d94f3d", "321x181", &landscape_clip);
        make_img("#f0f0f0", "320x180", &bright_panel);
        make_img("#182030", "320x568", &dark_bg);
    }

    let app = ShitateyaApp::new();

    // 1. Japanese styled subtitle burn-in + 9:16 portrait Cover fit (no black bars on v1)
    let created_sub = app
        .create_project(
            "Japanese Subtitle & Portrait Cover Reel".to_string(),
            CanvasSpec {
                width: 320,
                height: 568,
                fps: 24,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("project created");
    let sub_pid = created_sub.document.id;

    app.add_timeline_clip(
        &sub_pid,
        "v1",
        TimelineClip {
            id: "clip_portrait_bg".to_string(),
            name: "Landscape Footage on Vertical Canvas".to_string(),
            source_path: landscape_clip.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 3_000,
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
        },
        ClipPlacementMode::Append,
        "gui",
    )
    .expect("v1 clip added");

    app.upsert_subtitle_cue(
        &sub_pid,
        "sub_1",
        SubtitleCue {
            id: "jp_bottom".to_string(),
            start_ms: 500,
            end_ms: 1_400,
            text: "夕暮れの海辺を歩く".to_string(),
            style: SubtitleStyle {
                font_size: 56,
                color_hex: "#ffffff".to_string(),
                outline_color_hex: "#000000".to_string(),
                outline_width: 3.0,
                background_hex: "#000000".to_string(),
                background_opacity: 0.65,
                position: SubtitlePosition::Bottom,
                animation: SubtitleAnimation::None,
                ..SubtitleStyle::default()
            },
            karaoke: None,
        },
        "gui",
    )
    .expect("jp bottom cue added");

    app.upsert_subtitle_cue(
        &sub_pid,
        "sub_1",
        SubtitleCue {
            id: "jp_top".to_string(),
            start_ms: 1_600,
            end_ms: 2_500,
            text: "今日のハイライト！".to_string(),
            style: SubtitleStyle {
                font_size: 58,
                color_hex: "#ffea54".to_string(),
                outline_color_hex: "#101010".to_string(),
                outline_width: 3.0,
                background_hex: "#141428".to_string(),
                background_opacity: 0.70,
                position: SubtitlePosition::Top,
                animation: SubtitleAnimation::SlideUp,
                ..SubtitleStyle::default()
            },
            karaoke: None,
        },
        "gui",
    )
    .expect("jp top cue added");

    let sub_mp4 = work_dir.join("japanese_sub_cover.mp4");
    let sub_outcome = app
        .export_video(
            &sub_pid,
            &VideoExportSpec {
                output_path: sub_mp4.to_string_lossy().to_string(),
                width: 320,
                height: 568,
                fps: 24,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: true,
            },
        )
        .expect("subtitle + cover export succeeds");

    let sub_args_joined = sub_outcome.ffmpeg_args.join(" ");
    assert!(
        sub_args_joined.contains("force_original_aspect_ratio=increase"),
        "9:16 portrait base clip must use cover fit (increase + crop): {sub_args_joined}"
    );

    if has_ffmpeg {
        assert!(sub_outcome.executed_ffmpeg);
        assert!(
            sub_outcome.subtitles_burned_in,
            "Japanese subtitles must be burned into video pixels even without FFmpeg drawtext"
        );

        let before_sub = extract_mp4_frame_rgb24(&sub_mp4, 0.15);
        let during_bottom = extract_mp4_frame_rgb24(&sub_mp4, 0.95);
        let during_top = extract_mp4_frame_rgb24(&sub_mp4, 2.05);
        let after_sub = extract_mp4_frame_rgb24(&sub_mp4, 2.85);

        // Cover fit verification: top-left corner pixel must be coral red (not black bar!)
        assert!(
            before_sub[0] > 160 && before_sub[1] < 120,
            "top-left pixel should be filled by cover-fit clip, got RGB=({},{},{})",
            before_sub[0],
            before_sub[1],
            before_sub[2]
        );
        // Bottom-right corner pixel must also be filled (no bottom letterbox bar)
        let last_px = before_sub.len() - 3;
        assert!(
            before_sub[last_px] > 160 && before_sub[last_px + 1] < 120,
            "bottom-right pixel should be filled by cover-fit clip, got RGB=({},{},{})",
            before_sub[last_px],
            before_sub[last_px + 1],
            before_sub[last_px + 2]
        );

        // Japanese subtitle burn-in verification: visible pixel delta while cues are active
        let mad_bottom = mean_abs_diff(&before_sub, &during_bottom);
        let mad_top = mean_abs_diff(&before_sub, &during_top);
        let mad_after = mean_abs_diff(&before_sub, &after_sub);
        assert!(
            mad_bottom > 1.0,
            "expected visible burned-in Japanese bottom subtitle (MAD={mad_bottom:.3})"
        );
        assert!(
            mad_top > 1.0,
            "expected visible burned-in Japanese top subtitle (MAD={mad_top:.3})"
        );
        assert!(
            mad_after < 0.5,
            "subtitle should disappear cleanly after end_ms (MAD={mad_after:.3})"
        );
    }

    // 2. Dynamic Opacity keyframe interpolation (0.2 -> 1.0)
    let created_op = app
        .create_project(
            "Opacity Keyframe Test".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 24,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("opacity project created");
    let op_pid = created_op.document.id;

    app.add_timeline_clip(
        &op_pid,
        "v1",
        TimelineClip {
            id: "clip_opacity_anim".to_string(),
            name: "Fade-In Panel".to_string(),
            source_path: bright_panel.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 2_000,
            source_in_ms: 0,
            transform: ClipTransform::default(),
            adjustment: ClipColorAdjustment::default(),
            transition_in: None,
            keyframes: vec![
                KeyframeSpec {
                    id: "kf_op_0".to_string(),
                    property: KeyframeProperty::Opacity,
                    time_ms: 0,
                    value: 0.2,
                    easing: EasingKind::EaseInOut,
                },
                KeyframeSpec {
                    id: "kf_op_1".to_string(),
                    property: KeyframeProperty::Opacity,
                    time_ms: 2_000,
                    value: 1.0,
                    easing: EasingKind::EaseInOut,
                },
            ],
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
        },
        ClipPlacementMode::Append,
        "gui",
    )
    .expect("opacity clip added");

    let op_mp4 = work_dir.join("opacity_keyframes.mp4");
    let op_outcome = app
        .export_video(
            &op_pid,
            &VideoExportSpec {
                output_path: op_mp4.to_string_lossy().to_string(),
                width: 320,
                height: 180,
                fps: 24,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
        )
        .expect("opacity keyframe export succeeds");

    let op_args_joined = op_outcome.ffmpeg_args.join(" ");
    assert!(
        op_args_joined.contains("alphaextract") && op_args_joined.contains("geq=lum="),
        "animated opacity must emit dynamic alpha expression: {op_args_joined}"
    );

    if has_ffmpeg {
        assert!(op_outcome.executed_ffmpeg);
        let early = extract_mp4_frame_rgb24(&op_mp4, 0.15);
        let late = extract_mp4_frame_rgb24(&op_mp4, 1.85);
        let early_mean = mean_rgb_luma(&early);
        let late_mean = mean_rgb_luma(&late);
        assert!(
            late_mean > early_mean * 2.0 && late_mean > 180.0 && early_mean < 90.0,
            "opacity keyframe 0.2->1.0 must noticeably brighten frame (early={early_mean:.2}, late={late_mean:.2})"
        );
    }

    // 3. Dynamic CropWidth keyframe interpolation (0.25 -> 1.0)
    let created_crop = app
        .create_project(
            "CropWidth Keyframe Test".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 24,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("crop project created");
    let crop_pid = created_crop.document.id;

    app.add_timeline_clip(
        &crop_pid,
        "v1",
        TimelineClip {
            id: "clip_crop_anim".to_string(),
            name: "Wipe Reveal Panel".to_string(),
            source_path: bright_panel.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 2_000,
            source_in_ms: 0,
            transform: ClipTransform::default(),
            adjustment: ClipColorAdjustment::default(),
            transition_in: None,
            keyframes: vec![
                KeyframeSpec {
                    id: "kf_cw_0".to_string(),
                    property: KeyframeProperty::CropWidth,
                    time_ms: 0,
                    value: 0.25,
                    easing: EasingKind::Linear,
                },
                KeyframeSpec {
                    id: "kf_cw_1".to_string(),
                    property: KeyframeProperty::CropWidth,
                    time_ms: 2_000,
                    value: 1.0,
                    easing: EasingKind::Linear,
                },
            ],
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
        },
        ClipPlacementMode::Append,
        "gui",
    )
    .expect("crop clip added");

    let crop_mp4 = work_dir.join("crop_width_keyframes.mp4");
    let crop_outcome = app
        .export_video(
            &crop_pid,
            &VideoExportSpec {
                output_path: crop_mp4.to_string_lossy().to_string(),
                width: 320,
                height: 180,
                fps: 24,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
        )
        .expect("crop_width keyframe export succeeds");

    let crop_args_joined = crop_outcome.ffmpeg_args.join(" ");
    assert!(
        crop_args_joined.contains("alphaextract") && crop_args_joined.contains("geq=lum="),
        "animated crop_width must emit dynamic crop alpha mask: {crop_args_joined}"
    );

    if has_ffmpeg {
        assert!(crop_outcome.executed_ffmpeg);
        let early = extract_mp4_frame_rgb24(&crop_mp4, 0.15);
        let late = extract_mp4_frame_rgb24(&crop_mp4, 1.85);
        let mad = mean_abs_diff(&early, &late);
        let early_mean = mean_rgb_luma(&early);
        let late_mean = mean_rgb_luma(&late);
        assert!(
            mad > 80.0 && late_mean > early_mean * 2.0,
            "crop_width keyframe 0.25->1.0 must visibly reveal clip (MAD={mad:.2}, early={early_mean:.2}, late={late_mean:.2})"
        );
    }

    let _ = fs::remove_dir_all(&work_dir);
}
