use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::application::flows::LayerPatch;
use shitateya_core::features::project::domain::{
    BlendMode, CanvasSpec, ColorAdjustment, CropRect, LayerKind, WorkspaceMode,
};
use shitateya_core::features::render::domain::ImageExportFormat;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, DuckingRule,
    SubtitleCue, SubtitleStyle, TimelineClip, TransitionKind, TransitionSpec, VideoExportSpec,
};

static TEST_DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempWorkspace {
    root: PathBuf,
}

impl TempWorkspace {
    fn new(label: &str) -> Self {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_scenario_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp workspace directory should be created");
        let root = fs::canonicalize(&root).unwrap_or(root);
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

struct PsdLayerFixture<'a> {
    name: &'a str,
    blend_key: &'a [u8; 4],
    opacity: u8,
    visible: bool,
    rgba: [u8; 4],
}

/// Builds a spec-compliant uncompressed 8-bit RGB PSD binary with zero or more layers.
fn build_minimal_psd_bytes(width: u32, height: u32, layers: &[PsdLayerFixture<'_>]) -> Vec<u8> {
    let pixel_count = (width * height) as usize;
    let mut out = Vec::new();

    // 1. File Header Section (26 bytes)
    out.extend_from_slice(b"8BPS");
    out.extend_from_slice(&1u16.to_be_bytes()); // version 1 (PSD)
    out.extend_from_slice(&[0u8; 6]); // reserved
    out.extend_from_slice(&4u16.to_be_bytes()); // 4 channels (RGBA)
    out.extend_from_slice(&height.to_be_bytes());
    out.extend_from_slice(&width.to_be_bytes());
    out.extend_from_slice(&8u16.to_be_bytes()); // 8-bit depth
    out.extend_from_slice(&3u16.to_be_bytes()); // ColorMode::Rgb

    // 2. Color Mode Data Section (empty)
    out.extend_from_slice(&0u32.to_be_bytes());

    // 3. Image Resources Section (empty)
    out.extend_from_slice(&0u32.to_be_bytes());

    // 4. Layer and Mask Information Section
    if layers.is_empty() {
        out.extend_from_slice(&0u32.to_be_bytes());
    } else {
        let mut layer_info = Vec::new();
        layer_info.extend_from_slice(&(layers.len() as i16).to_be_bytes());

        // Photoshop stores layer records bottom-to-top; `psd` reverses on read,
        // and our importer reverses back so bottom-to-top matches Shitateya's stack.
        let channel_len = (2 + pixel_count) as u32;
        for layer in layers {
            layer_info.extend_from_slice(&0i32.to_be_bytes()); // top
            layer_info.extend_from_slice(&0i32.to_be_bytes()); // left
            layer_info.extend_from_slice(&(height as i32).to_be_bytes()); // bottom
            layer_info.extend_from_slice(&(width as i32).to_be_bytes()); // right
            layer_info.extend_from_slice(&4u16.to_be_bytes()); // R, G, B, A

            for channel_id in [0i16, 1, 2, -1] {
                layer_info.extend_from_slice(&channel_id.to_be_bytes());
                layer_info.extend_from_slice(&channel_len.to_be_bytes());
            }

            layer_info.extend_from_slice(b"8BIM");
            layer_info.extend_from_slice(layer.blend_key);
            layer_info.push(layer.opacity);
            layer_info.push(0); // clipping base
            layer_info.push(if layer.visible { 0 } else { 1 << 1 }); // flags (Adobe PSD spec: bit 1 = 1 means hidden)
            layer_info.push(0); // filler

            let name_bytes = layer.name.as_bytes();
            assert!(name_bytes.len() <= 255);
            let padded_name_len = ((name_bytes.len() + 1) + 3) & !3;
            let extra_len = (4 + 4 + padded_name_len) as u32;
            layer_info.extend_from_slice(&extra_len.to_be_bytes());
            layer_info.extend_from_slice(&0u32.to_be_bytes()); // layer mask data len
            layer_info.extend_from_slice(&0u32.to_be_bytes()); // blending ranges len

            layer_info.push(name_bytes.len() as u8);
            layer_info.extend_from_slice(name_bytes);
            let pad = padded_name_len - (name_bytes.len() + 1);
            layer_info.extend(std::iter::repeat_n(0u8, pad));
        }

        // Channel image data (uncompressed RawData = 0) for each layer
        for layer in layers {
            for channel_val in layer.rgba {
                layer_info.extend_from_slice(&0u16.to_be_bytes()); // RawData
                layer_info.extend(std::iter::repeat_n(channel_val, pixel_count));
            }
        }

        if layer_info.len() % 2 != 0 {
            layer_info.push(0);
        }

        let mut layer_and_mask = Vec::new();
        layer_and_mask.extend_from_slice(&(layer_info.len() as u32).to_be_bytes());
        layer_and_mask.extend_from_slice(&layer_info);
        layer_and_mask.extend_from_slice(&0u32.to_be_bytes()); // global layer mask info

        out.extend_from_slice(&(layer_and_mask.len() as u32).to_be_bytes());
        out.extend_from_slice(&layer_and_mask);
    }

    // 5. Image Data Section (flattened composite, RawData = 0)
    out.extend_from_slice(&0u16.to_be_bytes());
    let flat_rgba = layers
        .last()
        .map(|layer| layer.rgba)
        .unwrap_or([64, 128, 192, 255]);
    for channel_val in flat_rgba {
        out.extend(std::iter::repeat_n(channel_val, pixel_count));
    }

    out
}

fn write_quadrant_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let pixel = match (x < width / 2, y < height / 2) {
                (true, true) => Rgba([120, 80, 60, 255]),
                (false, true) => Rgba([60, 120, 90, 255]),
                (true, false) => Rgba([70, 90, 140, 255]),
                (false, false) => Rgba([110, 110, 110, 255]),
            };
            img.put_pixel(x, y, pixel);
        }
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("fixture PNG should save");
}

fn decode_png_bytes(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .expect("rendered preview should decode as valid PNG")
        .to_rgba8()
}

#[test]
fn walking_skeleton_end_to_end_photo_timeline_and_agent_sync() {
    let ws = TempWorkspace::new("walking_skeleton");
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

    // Scenario 1 & 2: Create project, import real photo + real multi-layer PSD,
    // edit layers non-destructively, undo/redo, persist JSON, export PNG/JPEG/WebP
    let created = app
        .create_project(
            "Autumn Memories".to_string(),
            CanvasSpec {
                width: 192,
                height: 108,
                fps: 30,
                background_hex: "#18191c".to_string(),
            },
            "agent:mcp",
        )
        .expect("project should be created");
    let project_id = created.document.id.clone();

    // Empty canvas still renders a valid real PNG matching canvas dimensions
    let empty_preview = app
        .render_project_preview(&project_id)
        .expect("empty canvas should render valid PNG");
    let empty_img = decode_png_bytes(&empty_preview.bytes);
    assert_eq!(empty_img.dimensions(), (192, 108));
    assert_eq!(empty_img.get_pixel(0, 0).0, [0x18, 0x19, 0x1c, 255]);

    // Write and add real base PNG photo
    let base_png_path = ws.path("base_photo.png");
    write_quadrant_png(&base_png_path, 192, 108);

    let with_photo = app
        .add_layer(
            &project_id,
            "Base Photo".to_string(),
            LayerKind::Image,
            Some(base_png_path.to_string_lossy().into_owned()),
            "agent:mcp",
        )
        .expect("photo layer added");
    let photo_layer_id = with_photo.document.layers[0].id.clone();

    // Write and import a real multi-layer PSD binary
    let psd_path = ws.path("title-card.psd");
    let psd_bytes = build_minimal_psd_bytes(
        64,
        36,
        &[
            PsdLayerFixture {
                name: "Sky Backdrop",
                blend_key: b"norm",
                opacity: 255,
                visible: true,
                rgba: [40, 100, 180, 255],
            },
            PsdLayerFixture {
                name: "Warm Title Glow",
                blend_key: b"mul ",
                opacity: 128,
                visible: true,
                rgba: [220, 160, 100, 255],
            },
        ],
    );
    fs::write(&psd_path, &psd_bytes).expect("fixture PSD should be written");

    let with_psd = app
        .import_psd(&project_id, psd_path.to_str().expect("utf8 path"), "gui")
        .expect("real multi-layer PSD should import");
    assert_eq!(with_psd.document.layers.len(), 3);
    assert_eq!(with_psd.document.layers[1].name, "Sky Backdrop");
    assert_eq!(with_psd.document.layers[1].blend_mode, BlendMode::Normal);
    assert!(with_psd.document.layers[1].visible);
    assert_eq!(with_psd.document.layers[2].name, "Warm Title Glow");
    assert_eq!(with_psd.document.layers[2].blend_mode, BlendMode::Multiply);
    assert!(with_psd.document.layers[2].visible);
    assert!((with_psd.document.layers[2].opacity - (128.0 / 255.0)).abs() < 0.01);

    // Extracted PSD layer PNG assets must exist on disk and decode cleanly
    for psd_layer in &with_psd.document.layers[1..3] {
        let extracted_path = psd_layer
            .source_path
            .as_deref()
            .expect("PSD layer should point to extracted PNG");
        let extracted_img = image::open(extracted_path).expect("extracted PSD PNG should decode");
        assert_eq!(extracted_img.width(), 64);
        assert_eq!(extracted_img.height(), 36);
    }

    let sky_layer_id = with_psd.document.layers[1].id.clone();
    let glow_layer_id = with_psd.document.layers[2].id.clone();

    let reordered = app
        .reorder_layers(
            &project_id,
            &[
                sky_layer_id.clone(),
                photo_layer_id.clone(),
                glow_layer_id.clone(),
            ],
            "gui",
        )
        .expect("layers reordered");
    assert_eq!(reordered.document.layers[0].id, sky_layer_id);
    assert_eq!(reordered.document.layers[1].id, photo_layer_id);

    let adjusted = app
        .update_layer(
            &project_id,
            &glow_layer_id,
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
    assert!((adjusted.document.layers[2].opacity - 0.75).abs() < f64::EPSILON);

    let pre_grade_preview = app
        .render_project_preview(&project_id)
        .expect("pre-grade preview should render");
    let pre_grade_img = decode_png_bytes(&pre_grade_preview.bytes);

    let graded = app
        .apply_master_adjustment(
            &project_id,
            ColorAdjustment {
                exposure: 0.8,
                contrast: 0.2,
                highlights: 0.1,
                shadows: 0.15,
                saturation: 0.15,
                temperature: 0.1,
                tint: -0.05,
                sharpness: 0.25,
                vignette: -0.2,
                ..ColorAdjustment::default()
            },
            "gui",
        )
        .expect("master adjustment applied");
    assert!(graded.can_undo);

    let graded_preview = app
        .render_project_preview(&project_id)
        .expect("graded preview should render");
    let graded_img = decode_png_bytes(&graded_preview.bytes);
    assert_ne!(
        pre_grade_img.get_pixel(96, 54).0,
        graded_img.get_pixel(96, 54).0,
        "exposure/contrast adjustment should measurably change rendered pixels"
    );
    assert!(
        graded_img.get_pixel(96, 54).0[0] > pre_grade_img.get_pixel(96, 54).0[0],
        "positive exposure should brighten the center pixel"
    );

    // Mistaken extreme edit -> pixels blow out -> Undo restores exact prior rendered pixels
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
    let mistake_preview = app
        .render_project_preview(&project_id)
        .expect("mistaken extreme preview should render");
    assert_ne!(mistake_preview.bytes, graded_preview.bytes);

    let undone = app.undo(&project_id, "gui").expect("undo succeeds");
    assert!((undone.document.master_adjustment.exposure - 0.8).abs() < f64::EPSILON);
    assert!(undone.can_redo);

    let undone_preview = app
        .render_project_preview(&project_id)
        .expect("undone preview should render");
    assert_eq!(
        decode_png_bytes(&undone_preview.bytes).into_raw(),
        graded_img.into_raw(),
        "Undo must restore exact rendered pixels from before the mistaken edit"
    );

    // Apply non-destructive crop and export PNG, JPEG, and WebP
    let cropped = app
        .apply_crop(
            &project_id,
            Some(CropRect {
                x: 16,
                y: 9,
                width: 160,
                height: 90,
                rotation_deg: 0.0,
            }),
            "gui",
        )
        .expect("crop applied");
    assert_eq!(cropped.document.crop.as_ref().map(|c| c.width), Some(160));

    let preview = app
        .render_project_preview(&project_id)
        .expect("preview renders binary PNG");
    assert_eq!(preview.mime_type, "image/png");
    assert_eq!(preview.width, 160);
    assert_eq!(preview.height, 90);
    assert!(preview.bytes.starts_with(b"\x89PNG"));
    assert_eq!(decode_png_bytes(&preview.bytes).dimensions(), (160, 90));

    let out_png = ws.path("export.png");
    let exported_png = app
        .export_project_image(
            &project_id,
            out_png.to_str().expect("utf8 path"),
            ImageExportFormat::Png,
        )
        .expect("PNG export succeeds");
    assert_eq!((exported_png.width, exported_png.height), (160, 90));
    assert!(exported_png.byte_size > 0);
    assert_eq!(
        image::open(&out_png)
            .expect("PNG decodes")
            .to_rgba8()
            .dimensions(),
        (160, 90)
    );

    let out_jpg = ws.path("export.jpg");
    let exported_jpg = app
        .export_project_image(
            &project_id,
            out_jpg.to_str().expect("utf8 path"),
            ImageExportFormat::Jpeg,
        )
        .expect("JPEG export succeeds");
    assert_eq!((exported_jpg.width, exported_jpg.height), (160, 90));
    let jpg_bytes = fs::read(&out_jpg).expect("JPEG file exists");
    assert!(jpg_bytes.starts_with(&[0xFF, 0xD8, 0xFF]));
    assert_eq!(
        image::open(&out_jpg)
            .expect("JPEG decodes")
            .to_rgb8()
            .dimensions(),
        (160, 90)
    );

    let out_webp = ws.path("export.webp");
    let exported_webp = app
        .export_project_image(
            &project_id,
            out_webp.to_str().expect("utf8 path"),
            ImageExportFormat::Webp,
        )
        .expect("WebP export succeeds");
    assert_eq!((exported_webp.width, exported_webp.height), (160, 90));
    let webp_bytes = fs::read(&out_webp).expect("WebP file exists");
    assert!(webp_bytes.starts_with(b"RIFF") && &webp_bytes[8..12] == b"WEBP");
    assert_eq!(
        image::open(&out_webp)
            .expect("WebP decodes")
            .to_rgba8()
            .dimensions(),
        (160, 90)
    );

    // .sht full bundle persistence round-trip (Photo + MediaPool + Timeline) in a brand new ShitateyaApp instance
    let (_, probed_assets) = app
        .add_media_assets(
            &project_id,
            &[base_png_path.to_string_lossy().into_owned()],
            "gui",
        )
        .expect("real PNG should probe and enter media pool");
    assert_eq!(probed_assets.len(), 1);
    assert_eq!(probed_assets[0].width, Some(192));
    assert_eq!(probed_assets[0].height, Some(108));

    let project_sht_path = ws.path("autumn-memories.sht");
    let saved_snap = app
        .save_project_to_path(&project_id, project_sht_path.to_str().expect("utf8 path"))
        .expect("project .sht should save");
    assert_eq!(
        saved_snap.file_path.as_deref(),
        Some(project_sht_path.to_str().expect("utf8 path"))
    );
    let fresh_app = ShitateyaApp::new();
    let reopened = fresh_app
        .open_project_from_path(project_sht_path.to_str().expect("utf8 path"), "gui")
        .expect("project .sht should reopen cleanly");
    assert_eq!(reopened.document, saved_snap.document);
    assert_eq!(reopened.document.media_pool.len(), 1);
    let reopened_preview = fresh_app
        .render_project_preview(&reopened.document.id)
        .expect("reopened project should render identically");
    assert_eq!(
        decode_png_bytes(&reopened_preview.bytes).into_raw(),
        decode_png_bytes(&preview.bytes).into_raw(),
        "reopened project must render pixel-identically to the saved state"
    );

    // Scenario 3: Switch to Timeline, configure clips, crop/zoom, color grade, transition, subtitles, ducking, FullMix vs MusicOnly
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
    .expect("video clip added");

    app.upsert_subtitle_cue(
        &project_id,
        "sub_1",
        SubtitleCue {
            id: "cue_1".to_string(),
            start_ms: 1_000,
            end_ms: 5_000,
            text: "Walking through golden autumn leaves".to_string(),
            style: SubtitleStyle::default(),
            karaoke: None,
        },
        "agent:mcp",
    )
    .expect("subtitle cue added");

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

    let full_mix_spec = VideoExportSpec {
        output_path: ws.path("autumn_full.mp4").to_string_lossy().into_owned(),
        width: 1920,
        height: 1080,
        fps: 30,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: true,
    };
    let full_mix = app
        .timeline_flows()
        .plan_video_export(&project_id, &full_mix_spec)
        .expect("full mix export plan succeeds");
    assert_eq!(full_mix.audible_track_ids.len(), 3);
    assert!(full_mix.summary.contains("ducking_rules=1"));
    // Missing source file must fail real export rather than silently succeeding
    assert!(
        app.export_video(&project_id, &full_mix_spec).is_err(),
        "export_video must fail when source media file is missing"
    );
    assert!(!Path::new(&full_mix_spec.output_path).exists());

    let music_seq = app
        .set_audio_mix_preset(&project_id, AudioMixPreset::MusicOnly, "gui")
        .expect("mix preset switched to MusicOnly");
    assert_eq!(music_seq.active_mix_preset, AudioMixPreset::MusicOnly);
    assert_eq!(music_seq.ducking_rules.len(), 1);

    let music_only = app
        .timeline_flows()
        .plan_video_export(
            &project_id,
            &VideoExportSpec {
                output_path: ws
                    .path("autumn_music_only.mp4")
                    .to_string_lossy()
                    .into_owned(),
                width: 1920,
                height: 1080,
                fps: 30,
                mix_preset: AudioMixPreset::MusicOnly,
                include_subtitles: true,
            },
        )
        .expect("music only export plan succeeds");
    assert_eq!(music_only.audible_track_ids, vec!["a_bgm".to_string()]);
    assert!(music_only.summary.contains("ducking_rules=0"));

    // Save complete .sht including Timeline & verify full reload restores Timeline tracks/cues/rules
    let saved_with_timeline = ws.path("autumn-complete");
    let saved_auto_ext = app
        .save_project_to_path(
            &project_id,
            saved_with_timeline.to_str().expect("utf8 path"),
        )
        .expect("save auto-appends .sht");
    assert!(saved_auto_ext
        .file_path
        .as_deref()
        .is_some_and(|p| p.ends_with(".sht")));

    let reloaded_app = ShitateyaApp::new();
    let reloaded_snap = reloaded_app
        .open_project_from_path(saved_auto_ext.file_path.as_deref().unwrap(), "gui")
        .expect("reopen full .sht");
    let reloaded_tl = reloaded_app
        .get_timeline(&reloaded_snap.document.id)
        .expect("timeline restored from .sht");
    assert_eq!(reloaded_tl.active_mix_preset, AudioMixPreset::MusicOnly);
    assert_eq!(reloaded_tl.ducking_rules.len(), 1);
    assert_eq!(
        reloaded_tl
            .tracks
            .iter()
            .find(|t| t.id == "sub_1")
            .map(|t| t.subtitle_cues.len()),
        Some(1)
    );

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

#[test]
fn photo_blend_modes_visibility_and_psd_error_resilience_scenario() {
    let ws = TempWorkspace::new("photo_blend_and_psd_resilience");
    let app = ShitateyaApp::new();

    let created = app
        .create_project(
            "Studio Composite".to_string(),
            CanvasSpec {
                width: 32,
                height: 32,
                fps: 30,
                background_hex: "#406080".to_string(),
            },
            "gui",
        )
        .expect("project should be created");
    let project_id = created.document.id.clone();

    // Solid fill layer with explicit fill_hex composites its exact color over the background
    let card_snap = app
        .add_solid_fill_layer(
            &project_id,
            "Color Card".to_string(),
            "#c85a32".to_string(),
            "gui",
        )
        .expect("solid fill layer with fill_hex should add");
    let card_id = card_snap.document.layers[0].id.clone();
    let card_preview = decode_png_bytes(
        &app.render_project_preview(&project_id)
            .expect("solid fill layer should render")
            .bytes,
    );
    assert_eq!(
        card_preview.get_pixel(16, 16).0,
        [0xc8, 0x5a, 0x32, 255],
        "visible solid fill layer should draw its exact specified color over the background"
    );

    // Hiding the layer restores the pure background color
    app.update_layer(
        &project_id,
        &card_id,
        LayerPatch {
            name: None,
            visible: Some(false),
            opacity: None,
            blend_mode: None,
            adjustment: None,
            locked: None,
        },
        "gui",
    )
    .expect("hide layer");
    let hidden_preview = decode_png_bytes(
        &app.render_project_preview(&project_id)
            .expect("hidden layer render")
            .bytes,
    );
    assert_eq!(hidden_preview.get_pixel(16, 16).0, [0x40, 0x60, 0x80, 255]);

    // Real solid overlay PNG to verify all 6 blend modes produce valid, physically ordered output
    let overlay_path = ws.path("overlay.png");
    let overlay_img = RgbaImage::from_pixel(32, 32, Rgba([180, 140, 100, 255]));
    overlay_img
        .save_with_format(&overlay_path, ImageFormat::Png)
        .expect("overlay PNG saves");

    let with_overlay = app
        .add_layer(
            &project_id,
            "Tone Overlay".to_string(),
            LayerKind::Image,
            Some(overlay_path.to_string_lossy().into_owned()),
            "gui",
        )
        .expect("overlay layer added");
    let overlay_id = with_overlay.document.layers[1].id.clone();

    let mut samples = Vec::new();
    for mode in [
        BlendMode::Normal,
        BlendMode::Multiply,
        BlendMode::Screen,
        BlendMode::Overlay,
        BlendMode::Darken,
        BlendMode::Lighten,
    ] {
        app.update_layer(
            &project_id,
            &overlay_id,
            LayerPatch {
                name: None,
                visible: Some(true),
                opacity: Some(1.0),
                blend_mode: Some(mode),
                adjustment: None,
                locked: None,
            },
            "gui",
        )
        .expect("blend mode updates");
        let rendered = decode_png_bytes(
            &app.render_project_preview(&project_id)
                .expect("blend mode renders")
                .bytes,
        );
        samples.push((mode, rendered.get_pixel(16, 16).0));
    }

    let multiply_px = samples[1].1;
    let screen_px = samples[2].1;
    let darken_px = samples[4].1;
    let lighten_px = samples[5].1;
    assert!(
        multiply_px[0] < screen_px[0] && multiply_px[1] < screen_px[1],
        "Multiply must be darker than Screen"
    );
    assert!(
        darken_px[0] <= lighten_px[0] && darken_px[2] <= lighten_px[2],
        "Darken must never exceed Lighten per channel"
    );

    // Flattened PSD (no individual layer records) safely falls back to composite image
    let flat_psd_path = ws.path("flattened.psd");
    fs::write(&flat_psd_path, build_minimal_psd_bytes(16, 16, &[])).expect("flattened PSD writes");
    let with_flat = app
        .import_psd(
            &project_id,
            flat_psd_path.to_str().expect("utf8 path"),
            "gui",
        )
        .expect("flattened PSD should fall back cleanly");
    assert!(with_flat
        .document
        .layers
        .last()
        .expect("flattened layer added")
        .name
        .contains("Flattened PSD"));

    // Corrupted / truncated PSD returns a clear error without panicking
    let corrupt_psd_path = ws.path("corrupt.psd");
    fs::write(&corrupt_psd_path, b"8BPS\x00\x01\x00\x00truncated").expect("corrupt PSD writes");
    assert!(
        app.import_psd(
            &project_id,
            corrupt_psd_path.to_str().expect("utf8 path"),
            "gui"
        )
        .is_err(),
        "corrupted PSD must return an error without panicking"
    );

    // Unsupported CMYK PSD returns a clear error without panicking
    let cmyk_psd_path = ws.path("cmyk.psd");
    let mut cmyk_bytes = build_minimal_psd_bytes(4, 4, &[]);
    // ColorMode field is at bytes 24..26; 4 = CMYK
    cmyk_bytes[24..26].copy_from_slice(&4u16.to_be_bytes());
    fs::write(&cmyk_psd_path, &cmyk_bytes).expect("cmyk PSD writes");
    assert!(
        app.import_psd(
            &project_id,
            cmyk_psd_path.to_str().expect("utf8 path"),
            "gui"
        )
        .is_err(),
        "unsupported CMYK PSD must return a clear error without panicking"
    );

    // Non-PSD extension rejected
    assert!(app
        .import_psd(
            &project_id,
            overlay_path.to_str().expect("utf8 path"),
            "gui"
        )
        .is_err());

    // Corrupted JSON rejected safely on open
    let bad_json = ws.path("broken.shitateya.json");
    fs::write(&bad_json, "{not valid json").expect("broken json writes");
    assert!(app
        .open_project_from_path(bad_json.to_str().expect("utf8 path"), "gui")
        .is_err());
}
