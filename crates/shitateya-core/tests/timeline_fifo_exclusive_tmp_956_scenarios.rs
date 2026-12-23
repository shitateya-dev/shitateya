use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipDepthPlaneSpec, ClipPlacementMode, ClipTransform,
    DepthCameraSpec, EasingKind, KeyframeProperty, KeyframeSpec, ParticleKind, ParticleLayer,
    ParticleLayerDepth, SubtitleAnimation, SubtitleCue, SubtitlePosition, SubtitleStyle,
    TimelineClip, TrimPathAnchor, TrimPathLineCap, TrimPathLineJoin, TrimPathMarkerKind,
    TrimPathMarkerSpec, TrimPathOverlay, VideoExportSpec,
};
use shitateya_core::media_binaries::{is_media_binary_available, MediaBinary};

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct DirGuard(PathBuf);

impl Drop for DirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn create_isolated_test_dir(tag: &str) -> DirGuard {
    let pid = std::process::id();
    for _ in 0..100 {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("shitateya_test_956_{tag}_{pid}_{seq}"));
        match fs::create_dir(&dir) {
            Ok(()) => return DirGuard(dir),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => panic!("failed to create test dir {}: {err}", dir.display()),
        }
    }
    panic!("exhausted isolated test dir attempts");
}

fn precreate_sentinel_dir(name: &str, bytes: &[u8]) -> (DirGuard, PathBuf) {
    let dir = std::env::temp_dir().join(name);
    fs::create_dir_all(&dir).expect("precreate sentinel dir");
    let sentinel = dir.join("sentinel.txt");
    fs::write(&sentinel, bytes).expect("write sentinel");
    (DirGuard(dir), sentinel)
}

#[cfg(unix)]
#[test]
fn timeline_export_avoids_all_five_fifo_temp_dir_collisions_956() {
    if !is_media_binary_available(MediaBinary::Ffmpeg) {
        eprintln!("SKIP: ffmpeg not available");
        return;
    }

    let ws = create_isolated_test_dir("ws");
    let pid = std::process::id();
    let bg_path = ws.0.join("bg.png");
    RgbaImage::from_pixel(320, 180, Rgba([28, 42, 68, 255]))
        .save_with_format(&bg_path, ImageFormat::Png)
        .expect("save bg png");

    // Pre-create colliding FIFO temp dirs for all 5 effect renderers (seq=1)
    let sentinel_bytes = b"UNRELATED_EXISTING_FIFO_SENTINEL";
    let (_g_zoom, s_zoom) = precreate_sentinel_dir(
        &format!("shitateya_smooth_zoom_fifo_{pid}_1"),
        sentinel_bytes,
    );
    let (_g_sub, s_sub) =
        precreate_sentinel_dir(&format!("shitateya_karaoke_fifo_{pid}_1"), sentinel_bytes);
    let (_g_trim, s_trim) =
        precreate_sentinel_dir(&format!("shitateya_trim_path_fifo_{pid}_1"), sentinel_bytes);
    let (_g_part, s_part) = precreate_sentinel_dir(
        &format!("shitateya_particles_fifo_front_{pid}_1"),
        sentinel_bytes,
    );
    let (_g_depth, s_depth) = precreate_sentinel_dir(
        &format!("shitateya_depth_camera_fifo_{pid}_1"),
        sentinel_bytes,
    );

    let app = ShitateyaApp::with_in_memory_presets();

    // Export 1: smooth zoom + typewriter subtitle + trim path + front particles
    let project_1 = app
        .create_project(
            "FifoCollisionCombo956".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 4,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create project 1")
        .document
        .id;

    app.add_timeline_clip(
        &project_1,
        "v1",
        TimelineClip {
            id: "bg".to_string(),
            name: "背景".to_string(),
            source_path: bg_path.to_string_lossy().into_owned(),
            start_ms: 0,
            duration_ms: 500,
            source_in_ms: 0,
            transform: ClipTransform::default(),
            adjustment: ClipColorAdjustment::default(),
            transition_in: None,
            keyframes: vec![
                KeyframeSpec {
                    id: "kf1".to_string(),
                    time_ms: 0,
                    property: KeyframeProperty::Zoom,
                    value: 1.0,
                    easing: EasingKind::Linear,
                },
                KeyframeSpec {
                    id: "kf2".to_string(),
                    time_ms: 500,
                    property: KeyframeProperty::Zoom,
                    value: 1.2,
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
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add clip with zoom keyframes");

    app.upsert_subtitle_cue(
        &project_1,
        "sub_1",
        SubtitleCue {
            id: "s1".to_string(),
            start_ms: 0,
            end_ms: 500,
            text: "動く字幕".to_string(),
            style: SubtitleStyle {
                font_family: "sans-serif".to_string(),
                font_size: 24,
                font_weight: 400,
                color_hex: "#ffffff".to_string(),
                outline_color_hex: "#000000".to_string(),
                outline_width: 0.0,
                background_hex: "#000000".to_string(),
                background_opacity: 0.0,
                position: SubtitlePosition::Center,
                offset_x: 0.0,
                offset_y: 0.0,
                letter_spacing: 0.0,
                animation: SubtitleAnimation::Typewriter,
                typewriter_reveal_ms: Some(250),
            },
            karaoke: None,
        },
        "gui",
    )
    .expect("upsert typewriter subtitle");

    app.upsert_trim_path(
        &project_1,
        TrimPathOverlay {
            id: "tp1".to_string(),
            name: "強調線".to_string(),
            enabled: true,
            start_ms: 0,
            duration_ms: 500,
            draw_duration_ms: Some(500),
            trim_start_pct: 0.0,
            trim_end_pct: 1.0,
            easing: EasingKind::Linear,
            anchors: vec![
                TrimPathAnchor::corner(0.1, 0.5),
                TrimPathAnchor::corner(0.9, 0.5),
            ],
            closed: false,
            stroke_color_hex: "#facc15".to_string(),
            stroke_width_px: 6.0,
            line_cap: TrimPathLineCap::Round,
            line_join: TrimPathLineJoin::Round,
            opacity: 1.0,
            dashed: false,
            dash_length_px: 12.0,
            dash_gap_px: 8.0,
            marker: TrimPathMarkerSpec {
                kind: TrimPathMarkerKind::Arrow,
                size_px: 18.0,
                color_hex: "#ef4444".to_string(),
                border_color_hex: None,
                image_path: None,
                orient_to_path: true,
                rotation_offset_deg: 0.0,
                visible_at_start: true,
            },
        },
        "gui",
    )
    .expect("upsert trim path");

    app.upsert_particle_layer(
        &project_1,
        ParticleLayer {
            id: "pt1".to_string(),
            name: "粒子".to_string(),
            enabled: true,
            kind: ParticleKind::Rain,
            depth: ParticleLayerDepth::Front,
            start_ms: 0,
            duration_ms: 500,
            seed: 42,
            density: 20,
            angle_deg: 10.0,
            wind_speed: 0.1,
            size_px: 6.0,
            speed: 1.0,
            opacity: 0.8,
            color_hex: "#ffffff".to_string(),
            density_overrides: Vec::new(),
        },
        "gui",
    )
    .expect("upsert particle layer");

    let out_1 = ws.0.join("combo.mp4");
    app.export_video(
        &project_1,
        &VideoExportSpec {
            output_path: out_1.to_string_lossy().into_owned(),
            width: 320,
            height: 180,
            fps: 4,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: true,
        },
    )
    .expect("export combo video");
    let out_1_bytes = fs::read(&out_1).expect("read combo mp4");
    assert!(out_1_bytes.len() > 16);
    assert_eq!(&out_1_bytes[4..8], b"ftyp");

    // Export 2: depth camera
    let project_2 = app
        .create_project(
            "FifoCollisionDepth956".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 4,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create project 2")
        .document
        .id;

    app.add_timeline_clip(
        &project_2,
        "v1",
        TimelineClip {
            id: "plane".to_string(),
            name: "背景面".to_string(),
            source_path: bg_path.to_string_lossy().into_owned(),
            start_ms: 0,
            duration_ms: 500,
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
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add depth plane clip");

    app.set_clip_depth_plane(
        &project_2,
        "plane",
        Some(ClipDepthPlaneSpec {
            depth_z: 1.5,
            ..Default::default()
        }),
        "gui",
    )
    .expect("set clip depth plane");

    app.set_depth_camera(
        &project_2,
        Some(DepthCameraSpec {
            enabled: true,
            ..Default::default()
        }),
        "gui",
    )
    .expect("enable depth camera");

    let out_2 = ws.0.join("depth.mp4");
    app.export_video(
        &project_2,
        &VideoExportSpec {
            output_path: out_2.to_string_lossy().into_owned(),
            width: 320,
            height: 180,
            fps: 4,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        },
    )
    .expect("export depth camera video");
    let out_2_bytes = fs::read(&out_2).expect("read depth mp4");
    assert!(out_2_bytes.len() > 16);
    assert_eq!(&out_2_bytes[4..8], b"ftyp");

    // Verify all 5 pre-existing FIFO temp dir sentinels survived untouched
    for (label, path) in [
        ("smooth_zoom", &s_zoom),
        ("karaoke_subtitle", &s_sub),
        ("trim_path", &s_trim),
        ("particles_front", &s_part),
        ("depth_camera", &s_depth),
    ] {
        assert!(
            Path::new(path).is_file(),
            "{label} pre-existing sentinel file must NOT be deleted"
        );
        assert_eq!(
            fs::read(path).expect("read sentinel"),
            sentinel_bytes,
            "{label} pre-existing sentinel file must remain byte-for-byte intact"
        );
    }
}
