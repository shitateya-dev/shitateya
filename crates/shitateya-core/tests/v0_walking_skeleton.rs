use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::application::flows::LayerPatch;
use shitateya_core::features::project::domain::{
    BlendMode, CanvasSpec, ColorAdjustment, CropRect, LayerKind, WorkspaceMode,
};
use shitateya_core::features::render::domain::ImageExportFormat;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipTransform, DuckingRule, LyricsCue, TimelineClip,
    TransitionKind, TransitionSpec, VideoExportSpec,
};

#[test]
fn walking_skeleton_end_to_end_photo_timeline_and_agent_sync() {
    let app = ShitateyaApp::new();

    // Scenario 1 (invalid canvas rejected before mutating state)
    let invalid = app.create_project(
        "Invalid".to_string(),
        CanvasSpec {
            width: 0,
            height: 1080,
            fps: 30,
            background_hex: "#18191c".to_string(),
        },
        "gui",
    );
    assert!(invalid.is_err());

    // Scenario 1 & 2: Create project, import photo + PSD, edit layers non-destructively, undo/redo, export
    let created = app
        .create_project(
            "Autumn Memories".to_string(),
            CanvasSpec {
                width: 1920,
                height: 1080,
                fps: 30,
                background_hex: "#18191c".to_string(),
            },
            "agent:mcp",
        )
        .expect("project should be created");
    let project_id = created.document.id.clone();

    let with_photo = app
        .add_layer(
            &project_id,
            "Base Photo".to_string(),
            LayerKind::Image,
            Some("/tmp/base.jpg".to_string()),
            "agent:mcp",
        )
        .expect("photo layer added");
    let photo_layer_id = with_photo.document.layers[0].id.clone();

    let with_psd = app
        .import_psd(&project_id, "/tmp/title-card.psd", "gui")
        .expect("psd imported");
    assert_eq!(with_psd.document.layers.len(), 2);
    let psd_layer_id = with_psd.document.layers[1].id.clone();

    let reordered = app
        .reorder_layers(
            &project_id,
            &[psd_layer_id.clone(), photo_layer_id.clone()],
            "gui",
        )
        .expect("layers reordered");
    assert_eq!(reordered.document.layers[0].id, psd_layer_id);

    let adjusted = app
        .update_layer(
            &project_id,
            &psd_layer_id,
            LayerPatch {
                name: None,
                visible: Some(true),
                opacity: Some(0.75),
                blend_mode: Some(BlendMode::Multiply),
                adjustment: None,
                locked: None,
            },
            "gui",
        )
        .expect("layer updated");
    assert!((adjusted.document.layers[0].opacity - 0.75).abs() < f64::EPSILON);

    let graded = app
        .apply_master_adjustment(
            &project_id,
            ColorAdjustment {
                exposure: 0.4,
                contrast: 0.15,
                saturation: 0.1,
                ..ColorAdjustment::default()
            },
            "gui",
        )
        .expect("master adjustment applied");
    assert!(graded.can_undo);

    // Mistaken extreme edit -> Undo restores prior grade -> Redo reapplies
    let _mistake = app
        .apply_master_adjustment(
            &project_id,
            ColorAdjustment {
                exposure: 4.5,
                ..ColorAdjustment::default()
            },
            "gui",
        )
        .expect("mistaken adjustment applied");
    let undone = app.undo(&project_id, "gui").expect("undo succeeds");
    assert!((undone.document.master_adjustment.exposure - 0.4).abs() < f64::EPSILON);
    assert!(undone.can_redo);

    let cropped = app
        .apply_crop(
            &project_id,
            Some(CropRect {
                x: 160,
                y: 90,
                width: 1600,
                height: 900,
                rotation_deg: 0.0,
            }),
            "gui",
        )
        .expect("crop applied");
    assert_eq!(cropped.document.crop.as_ref().map(|c| c.width), Some(1600));

    let preview = app
        .render_project_preview(&project_id)
        .expect("preview renders binary PNG");
    assert_eq!(preview.mime_type, "image/png");
    assert_eq!(preview.width, 1600);
    assert_eq!(preview.height, 900);
    assert!(preview.bytes.starts_with(b"\x89PNG"));

    let out_png = std::env::temp_dir().join(format!("shitateya_test_{project_id}.png"));
    let exported = app
        .export_project_image(
            &project_id,
            out_png.to_str().expect("utf8 path"),
            ImageExportFormat::Png,
        )
        .expect("image export succeeds");
    assert!(exported.byte_size > 0);
    let _ = std::fs::remove_file(&out_png);

    // Scenario 3: Switch to Timeline, configure clips, crop/zoom, color grade, transition, lyrics, ducking, FullMix vs MusicOnly
    let switched = app
        .set_workspace(&project_id, WorkspaceMode::Timeline, "gui")
        .expect("workspace switched");
    assert_eq!(switched.document.active_workspace, WorkspaceMode::Timeline);

    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "clip_vid_1".to_string(),
            name: "Park Walk".to_string(),
            source_path: "/tmp/park.mp4".to_string(),
            start_ms: 0,
            duration_ms: 10_000,
            source_in_ms: 0,
            transform: ClipTransform {
                crop_y: 0.05,
                crop_height: 0.9,
                zoom: 1.15,
                ..ClipTransform::default()
            },
            adjustment: ClipColorAdjustment {
                exposure: 0.6,
                shadows: 0.35,
                ..ClipColorAdjustment::default()
            },
            transition_in: Some(TransitionSpec {
                kind: TransitionKind::CrossDissolve,
                duration_ms: 500,
            }),
            volume_db: 0.0,
            muted: false,
        },
        "agent:mcp",
    )
    .expect("video clip added");

    app.upsert_lyrics_cue(
        &project_id,
        "lyrics_1",
        LyricsCue {
            id: "cue_1".to_string(),
            start_ms: 1_000,
            end_ms: 5_000,
            text: "Walking through golden autumn leaves".to_string(),
        },
        "agent:mcp",
    )
    .expect("lyrics cue added");

    app.upsert_ducking_rule(
        &project_id,
        DuckingRule {
            id: "duck_bgm_on_voice".to_string(),
            trigger_track_id: "a_ambient".to_string(),
            target_track_id: "a_bgm".to_string(),
            attenuation_db: -12.0,
            attack_ms: 80,
            release_ms: 350,
            enabled: true,
        },
        "gui",
    )
    .expect("ducking rule configured");

    let full_mix = app
        .export_video(
            &project_id,
            &VideoExportSpec {
                output_path: "/tmp/autumn_full.mp4".to_string(),
                width: 1920,
                height: 1080,
                fps: 30,
                mix_preset: AudioMixPreset::FullMix,
                include_lyrics: true,
            },
        )
        .expect("full mix export plan succeeds");
    assert_eq!(full_mix.audible_track_ids.len(), 3);
    assert!(full_mix.ffmpeg_filter_summary.contains("ducking_rules=1"));

    let music_seq = app
        .set_audio_mix_preset(&project_id, AudioMixPreset::MusicOnly, "gui")
        .expect("mix preset switched to MusicOnly");
    assert_eq!(music_seq.active_mix_preset, AudioMixPreset::MusicOnly);
    assert_eq!(music_seq.ducking_rules.len(), 1);

    let music_only = app
        .export_video(
            &project_id,
            &VideoExportSpec {
                output_path: "/tmp/autumn_music_only.mp4".to_string(),
                width: 1920,
                height: 1080,
                fps: 30,
                mix_preset: AudioMixPreset::MusicOnly,
                include_lyrics: true,
            },
        )
        .expect("music only export plan succeeds");
    assert_eq!(music_only.audible_track_ids, vec!["a_bgm".to_string()]);
    assert!(music_only.ffmpeg_filter_summary.contains("ducking_rules=0"));

    // Scenario 4: Live sync events and MCP tool descriptors recorded
    let status = app.agent_bridge_status().expect("status loads");
    assert!(status.mcp_ready && status.cli_ready && status.live_sync_enabled);
    assert_eq!(
        status.connected_project_id.as_deref(),
        Some(project_id.as_str())
    );
    assert!(status.recent_event_count >= 5);
    assert!(!app.list_mcp_tools().is_empty());
}
