use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, SubtitleAnimation,
    SubtitleCue, SubtitlePosition, SubtitleStyle, TimelineClip, VideoExportSpec,
};
use shitateya_core::media_binaries::{is_media_binary_available, MediaBinary};

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct DirGuard(PathBuf);

impl Drop for DirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct FileGuard(PathBuf);

impl Drop for FileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn create_isolated_test_dir(tag: &str) -> DirGuard {
    let pid = std::process::id();
    for _ in 0..100 {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("shitateya_test_953_{tag}_{pid}_{seq}"));
        match fs::create_dir(&dir) {
            Ok(()) => return DirGuard(dir),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => panic!("failed to create test dir {}: {err}", dir.display()),
        }
    }
    panic!("exhausted isolated test dir attempts");
}

fn make_sine_wav(sample_rate: u32, sample_count: usize, freq_hz: f64) -> Vec<u8> {
    let data_bytes = (sample_count * 2) as u32;
    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..sample_count {
        let t = i as f64 / f64::from(sample_rate);
        let sample = (12_000.0 * (2.0 * std::f64::consts::PI * freq_hz * t).sin()).round() as i16;
        out.extend_from_slice(&sample.to_le_bytes());
    }
    out
}

fn list_entries_containing(dir: &Path, marker: &str) -> Vec<String> {
    let mut found = Vec::new();
    for entry in fs::read_dir(dir).expect("read dir").flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.contains(marker) {
            found.push(name);
        }
    }
    found.sort();
    found
}

fn sanitize_project_id(project_id: &str) -> String {
    project_id
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '_' })
        .collect()
}

#[test]
fn timeline_export_preserves_colliding_partial_overlay_and_audio_scratch_953() {
    if !is_media_binary_available(MediaBinary::Ffmpeg) {
        eprintln!("SKIP: ffmpeg not available");
        return;
    }

    let ws = create_isolated_test_dir("ws");
    let bg_path = ws.0.join("bg.png");
    RgbaImage::from_pixel(320, 180, Rgba([28, 36, 52, 255]))
        .save_with_format(&bg_path, ImageFormat::Png)
        .expect("save bg png");

    let wav_path = ws.0.join("tone.wav");
    fs::write(&wav_path, make_sine_wav(16_000, 8_000, 440.0)).expect("write wav");

    let app = ShitateyaApp::with_in_memory_presets();
    let project_id = app
        .create_project(
            "TimelineExportExclusive953".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 4,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create project")
        .document
        .id;

    app.add_timeline_clip(
        &project_id,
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
    .expect("add video clip");

    app.add_timeline_clip(
        &project_id,
        "a_bgm",
        TimelineClip {
            id: "bgm".to_string(),
            name: "音声".to_string(),
            source_path: wav_path.to_string_lossy().into_owned(),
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
    .expect("add audio clip");

    app.upsert_subtitle_cue(
        &project_id,
        "sub_1",
        SubtitleCue {
            id: "s1".to_string(),
            start_ms: 0,
            end_ms: 500,
            text: "テスト字幕".to_string(),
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
                animation: SubtitleAnimation::None,
                typewriter_reveal_ms: None,
            },
            karaoke: None,
        },
        "gui",
    )
    .expect("upsert subtitle");

    let self_pid = std::process::id();
    let safe_id = sanitize_project_id(&project_id);

    // 1. 書き出し途中ファイル・字幕置き場・音声一時ファイルの候補名をすべて事前配置して衝突させる
    let out_dir = ws.0.join("out_collision");
    fs::create_dir_all(&out_dir).expect("create out_dir");
    let output_mp4 = out_dir.join("video.mp4");

    let foreign_partial_name = format!(".video.shitateya-partial-{self_pid}-1.mp4");
    let foreign_partial_path = out_dir.join(&foreign_partial_name);
    let foreign_partial_bytes = b"FOREIGN_PARTIAL_CONTENT";
    fs::write(&foreign_partial_path, foreign_partial_bytes).expect("write foreign partial");

    let foreign_overlay_dir =
        std::env::temp_dir().join(format!("shitateya_sub_overlays_{safe_id}_{self_pid}_1"));
    let _overlay_guard = DirGuard(foreign_overlay_dir.clone());
    fs::create_dir_all(&foreign_overlay_dir).expect("create foreign overlay dir");
    let foreign_overlay_sentinel = foreign_overlay_dir.join("sentinel.txt");
    let foreign_overlay_bytes = b"FOREIGN_OVERLAY_SENTINEL";
    fs::write(&foreign_overlay_sentinel, foreign_overlay_bytes).expect("write overlay sentinel");

    let foreign_audio_tmp =
        std::env::temp_dir().join(format!("shitateya_audio_mix_{safe_id}_{self_pid}_1.f32"));
    let _audio_guard = FileGuard(foreign_audio_tmp.clone());
    let foreign_audio_bytes = b"FOREIGN_AUDIO_MIX_CONTENT";
    fs::write(&foreign_audio_tmp, foreign_audio_bytes).expect("write foreign audio tmp");

    let outcome = app
        .export_video(
            &project_id,
            &VideoExportSpec {
                output_path: output_mp4.to_string_lossy().into_owned(),
                width: 320,
                height: 180,
                fps: 4,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: true,
            },
        )
        .expect("export video with colliding temp artifacts");
    assert!(outcome.executed_ffmpeg && outcome.subtitles_burned_in);

    let mp4_bytes = fs::read(&output_mp4).expect("read exported mp4");
    assert!(mp4_bytes.len() > 16);
    assert_eq!(&mp4_bytes[4..8], b"ftyp");

    assert!(
        foreign_partial_path.is_file(),
        "pre-existing foreign partial output file must NOT be deleted or renamed"
    );
    assert_eq!(
        fs::read(&foreign_partial_path).expect("read foreign partial after export"),
        foreign_partial_bytes,
        "pre-existing foreign partial output file must remain byte-for-byte intact"
    );
    assert_eq!(
        list_entries_containing(&out_dir, ".shitateya-partial-"),
        vec![foreign_partial_name],
        "no new partial output files may remain after export"
    );

    assert!(
        foreign_overlay_sentinel.is_file(),
        "pre-existing foreign subtitle overlay dir sentinel must NOT be deleted"
    );
    assert_eq!(
        fs::read(&foreign_overlay_sentinel).expect("read overlay sentinel after export"),
        foreign_overlay_bytes,
        "pre-existing foreign subtitle overlay sentinel must remain intact"
    );

    assert!(
        foreign_audio_tmp.is_file(),
        "pre-existing foreign mixed audio temp file must NOT be deleted"
    );
    assert_eq!(
        fs::read(&foreign_audio_tmp).expect("read foreign audio tmp after export"),
        foreign_audio_bytes,
        "pre-existing foreign mixed audio temp file must remain byte-for-byte intact"
    );

    // 2. 衝突物のない通常書き出しが成功し余計な一時ファイルが残らない
    let clean_dir = ws.0.join("out_clean");
    fs::create_dir_all(&clean_dir).expect("create clean_dir");
    let clean_mp4 = clean_dir.join("clean.mp4");
    let clean_outcome = app
        .export_video(
            &project_id,
            &VideoExportSpec {
                output_path: clean_mp4.to_string_lossy().into_owned(),
                width: 320,
                height: 180,
                fps: 4,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: true,
            },
        )
        .expect("clean export");
    assert!(clean_outcome.executed_ffmpeg && clean_outcome.subtitles_burned_in);
    let clean_bytes = fs::read(&clean_mp4).expect("read clean mp4");
    assert!(clean_bytes.len() > 16);
    assert_eq!(&clean_bytes[4..8], b"ftyp");
    assert!(
        list_entries_containing(&clean_dir, ".shitateya-partial-").is_empty(),
        "clean export must leave no partial output files"
    );
}
