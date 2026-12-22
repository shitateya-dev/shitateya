use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use image::ImageFormat;
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::{CanvasSpec, MediaAssetKind};
use shitateya_core::features::timeline::adapters::{BeatDetectionAdapter, FfmpegVideoExporter};
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, BeatDetectionOptions, ClipColorAdjustment, ClipPlacementMode, ClipTransform,
    TimelineClip, VideoExportSpec,
};
use shitateya_core::media_binaries::{
    is_media_binary_available, resolve_media_binary, resolve_media_binary_with_context,
    MediaBinary, MediaBinaryError, MediaBinarySource,
};

static SCENARIO_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempScenarioDir {
    root: PathBuf,
}

impl TempScenarioDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_bundled_ffmpeg_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp scenario dir must be created");
        Self { root }
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }
}

impl Drop for TempScenarioDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn create_symlink_or_copy(src: &Path, dst: &Path) {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).expect("symlink parent dir must be created");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(src, dst).expect("symlink to media binary must be created");
    }
    #[cfg(not(unix))]
    {
        fs::copy(src, dst).expect("media binary copy must succeed");
    }
}

fn write_executable_stub(path: &Path) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("stub parent dir must be created");
    }
    fs::write(path, "#!/bin/sh\nexit 0\n").expect("stub binary must be written");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o755))
            .expect("stub permissions must be set");
    }
}

fn stage_test_runner(target_dir: &Path) -> PathBuf {
    fs::create_dir_all(target_dir).expect("runner dir must be created");
    let current_exe = std::env::current_exe().expect("current_exe must be available");
    let exe_name = current_exe
        .file_name()
        .expect("current_exe must have a filename");
    let staged = target_dir.join(exe_name);
    if fs::hard_link(&current_exe, &staged).is_err() {
        fs::copy(&current_exe, &staged).expect("staging test binary copy must succeed");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&staged, fs::Permissions::from_mode(0o755));
    }
    staged
}

fn write_click_track_wav(path: &Path, bpm: f64, duration_sec: f64, sample_rate: u32) {
    let total_samples = (duration_sec * f64::from(sample_rate)).round() as usize;
    let beat_interval_samples = ((60.0 / bpm) * f64::from(sample_rate)).round() as usize;
    let click_len = (0.030 * f64::from(sample_rate)).round() as usize;

    let mut pcm: Vec<i16> = vec![0; total_samples];
    let mut beat_pos = 0usize;
    while beat_pos < total_samples {
        for offset in 0..click_len {
            let idx = beat_pos + offset;
            if idx >= total_samples {
                break;
            }
            let t = offset as f64 / f64::from(sample_rate);
            let env = (-t * 90.0).exp();
            let wave = (2.0 * std::f64::consts::PI * 1_000.0 * t).sin();
            let sample = (wave * env * 0.90 * f64::from(i16::MAX)) as i16;
            pcm[idx] = pcm[idx].saturating_add(sample);
        }
        beat_pos += beat_interval_samples;
    }

    let data_bytes = (pcm.len() * 2) as u32;
    let riff_size = 36 + data_bytes;
    let byte_rate = sample_rate * 2;
    let mut wav = Vec::with_capacity((44 + data_bytes) as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&riff_size.to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&byte_rate.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());
    for s in pcm {
        wav.extend_from_slice(&s.to_le_bytes());
    }
    fs::write(path, wav).expect("click track WAV must be written");
}

fn generate_sample_video_with_audio(ffmpeg_bin: &Path, out_path: &Path) {
    let output = Command::new(ffmpeg_bin)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=#2a6fdb:s=160x90:r=24:d=2.0",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=44100:duration=2.0",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "ultrafast",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            out_path.to_str().expect("utf8 output path"),
        ])
        .output()
        .expect("host ffmpeg must generate sample video fixture");
    assert!(
        output.status.success(),
        "sample video fixture generation failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn run_isolated_child(
    staged_runner: &Path,
    child_mode: &str,
    work_dir: &Path,
    extra_envs: &[(&str, &str)],
) {
    let mut cmd = Command::new(staged_runner);
    cmd.args(["--exact", "scenario_isolated_child_entry", "--nocapture"])
        .env_clear()
        .env("PATH", "")
        .env("TMPDIR", work_dir)
        .env("SHITATEYA_TEST_CHILD_MODE", child_mode)
        .env("SHITATEYA_TEST_WORK_DIR", work_dir);

    for (key, val) in extra_envs {
        cmd.env(key, val);
    }

    let output = cmd.output().expect("isolated child process must execute");
    assert!(
        output.status.success(),
        "isolated child '{child_mode}' failed (status={}):\n--- stdout ---\n{}\n--- stderr ---\n{}",
        output.status,
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

fn assert_full_media_pipeline(work_dir: &Path, expected_source: MediaBinarySource) {
    let resolved_ffmpeg =
        resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg must resolve without system PATH");
    let resolved_ffprobe = resolve_media_binary(MediaBinary::Ffprobe)
        .expect("ffprobe must resolve without system PATH");
    assert_eq!(resolved_ffmpeg.source, expected_source);
    assert_eq!(resolved_ffprobe.source, expected_source);
    assert!(is_media_binary_available(MediaBinary::Ffmpeg));
    assert!(is_media_binary_available(MediaBinary::Ffprobe));
    assert!(FfmpegVideoExporter::is_ffmpeg_available());
    assert!(BeatDetectionAdapter::is_ffmpeg_available());

    let video_path = work_dir.join("sample.mp4");
    let wav_path = work_dir.join("click_120bpm.wav");
    let export_path = work_dir.join("exported.mp4");

    let app = ShitateyaApp::new();
    let created = app
        .create_project(
            "Bundled FFmpeg Verification".to_string(),
            CanvasSpec {
                width: 160,
                height: 90,
                fps: 24,
                background_hex: "#141518".to_string(),
            },
            "scenario",
        )
        .expect("project must be created");
    let project_id = created.document.id;

    // 1. Video + audio probe & waveform extraction via bundled ffprobe/ffmpeg
    let (_, added) = app
        .add_media_assets(
            &project_id,
            &[
                video_path.to_string_lossy().to_string(),
                wav_path.to_string_lossy().to_string(),
            ],
            "scenario",
        )
        .expect("media assets must probe cleanly with PATH=''");
    assert_eq!(added.len(), 2);

    let video_asset = added
        .iter()
        .find(|asset| asset.kind == MediaAssetKind::Video)
        .expect("video asset must be probed");
    assert_eq!(video_asset.width, Some(160));
    assert_eq!(video_asset.height, Some(90));
    assert!(
        video_asset.duration_ms.unwrap_or(0) >= 1_500,
        "probed video duration should be >= 1500ms, got {:?}",
        video_asset.duration_ms
    );
    assert!(
        video_asset.fps.is_some(),
        "probed video fps must be populated"
    );
    assert!(
        !video_asset.waveform_peaks.is_empty(),
        "probed video audio track must produce waveform peaks"
    );

    let audio_asset = added
        .iter()
        .find(|asset| asset.kind == MediaAssetKind::Audio)
        .expect("audio asset must be probed");
    assert!(audio_asset.duration_ms.unwrap_or(0) >= 3_500);
    assert!(
        audio_asset.waveform_peaks.iter().any(|&p| p > 0.05),
        "audio waveform must contain non-zero peaks"
    );

    // 2. Video thumbnail extraction via bundled ffmpeg
    let thumb_png = app
        .render_media_thumbnail(&project_id, &video_asset.id, 120, 90)
        .expect("video thumbnail must render cleanly with PATH=''");
    let decoded_thumb = image::load_from_memory_with_format(&thumb_png, ImageFormat::Png)
        .expect("thumbnail must be a valid PNG");
    assert!(decoded_thumb.width() > 0 && decoded_thumb.height() > 0);

    // 3. Timeline frame rendering from a video clip via bundled ffmpeg
    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "clip_video_1".to_string(),
            name: "Bundled Video Clip".to_string(),
            source_path: video_path.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 1_500,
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
        "scenario",
    )
    .expect("video clip must be added to timeline");

    let rendered_frame = app
        .render_timeline_frame(&project_id, 500, Some(160))
        .expect("timeline frame render must succeed with PATH=''");
    assert!(
        rendered_frame
            .active_clip_ids
            .iter()
            .any(|id| id == "clip_video_1"),
        "video clip must be composited into timeline preview frame"
    );
    let decoded_frame =
        image::load_from_memory_with_format(&rendered_frame.bytes, ImageFormat::Png)
            .expect("timeline frame must be a valid PNG");
    assert_eq!(decoded_frame.width(), 160);

    // 4. Real MP4 export via bundled ffmpeg
    let export_outcome = app
        .export_video(
            &project_id,
            &VideoExportSpec {
                output_path: export_path.to_string_lossy().to_string(),
                width: 160,
                height: 90,
                fps: 24,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
        )
        .expect("MP4 export must succeed with PATH=''");
    assert!(export_outcome.executed_ffmpeg);
    assert!(
        fs::metadata(&export_path)
            .expect("exported MP4 must exist")
            .len()
            > 0
    );

    // 5. Beat detection via bundled ffmpeg
    let detector = BeatDetectionAdapter;
    let (_, detected) = app
        .timeline_flows()
        .detect_audio_beats_to_markers(
            &project_id,
            wav_path.to_str().expect("utf8 wav path"),
            &BeatDetectionOptions::default(),
            &detector,
        )
        .expect("beat detection must succeed with PATH=''");
    assert!(
        (115.0..=125.0).contains(&detected.estimated_bpm),
        "expected BPM near 120, got {}",
        detected.estimated_bpm
    );
    assert!(
        detected.beat_times_ms.len() >= 6,
        "expected detected beats, got {:?}",
        detected.beat_times_ms
    );
}

fn assert_missing_binaries_graceful(work_dir: &Path) {
    assert!(!is_media_binary_available(MediaBinary::Ffmpeg));
    assert!(!is_media_binary_available(MediaBinary::Ffprobe));
    assert!(!FfmpegVideoExporter::is_ffmpeg_available());
    assert!(!BeatDetectionAdapter::is_ffmpeg_available());

    let ffmpeg_err = resolve_media_binary(MediaBinary::Ffmpeg)
        .expect_err("ffmpeg resolution must fail when PATH='' and no bundled binary exists");
    let ffmpeg_msg = ffmpeg_err.to_string();
    assert!(
        ffmpeg_msg.contains("ffmpeg") && ffmpeg_msg.contains("SHITATEYA_FFMPEG_BIN"),
        "expected actionable Japanese ffmpeg error, got: {ffmpeg_msg}"
    );
    assert!(
        ffmpeg_msg.contains("見つかりませんでした"),
        "expected Japanese guidance in ffmpeg error, got: {ffmpeg_msg}"
    );

    let ffprobe_err = resolve_media_binary(MediaBinary::Ffprobe)
        .expect_err("ffprobe resolution must fail when PATH='' and no bundled binary exists");
    let ffprobe_msg = ffprobe_err.to_string();
    assert!(
        ffprobe_msg.contains("ffprobe") && ffprobe_msg.contains("SHITATEYA_FFPROBE_BIN"),
        "expected actionable Japanese ffprobe error, got: {ffprobe_msg}"
    );

    // Exercise adapters directly to confirm no panics and Japanese error messages
    let dummy_video = work_dir.join("dummy.mp4");
    let dummy_wav = work_dir.join("dummy.wav");
    fs::write(&dummy_video, b"not-a-real-mp4").expect("dummy mp4 written");
    write_click_track_wav(&dummy_wav, 120.0, 1.0, 22_050);

    let app = ShitateyaApp::new();
    let created = app
        .create_project(
            "Missing FFmpeg Graceful Check".to_string(),
            CanvasSpec {
                width: 160,
                height: 90,
                fps: 24,
                background_hex: "#141518".to_string(),
            },
            "scenario",
        )
        .expect("project created");
    let project_id = created.document.id;

    let (_, added) = app
        .add_media_assets(
            &project_id,
            &[dummy_video.to_string_lossy().to_string()],
            "scenario",
        )
        .expect("probing video without ffprobe degrades safely without panicking");
    let video_asset_id = added[0].id.clone();

    let thumb_err = app
        .render_media_thumbnail(&project_id, &video_asset_id, 120, 90)
        .expect_err("thumbnail extraction without ffmpeg must return an error");
    assert!(
        thumb_err.to_string().contains("見つかりませんでした"),
        "thumbnail error should report Japanese missing-binary message, got: {thumb_err}"
    );

    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "c_missing".to_string(),
            name: "Dummy Video".to_string(),
            source_path: dummy_video.to_string_lossy().to_string(),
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
        "scenario",
    )
    .expect("clip added");

    let export_err = app
        .export_video(
            &project_id,
            &VideoExportSpec {
                output_path: work_dir.join("out.mp4").to_string_lossy().to_string(),
                width: 160,
                height: 90,
                fps: 24,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
        )
        .expect_err("export without ffmpeg must return an error");
    assert!(
        export_err.to_string().contains("見つかりませんでした"),
        "export error should report Japanese missing-binary message, got: {export_err}"
    );

    let detector = BeatDetectionAdapter;
    let beat_err = app
        .timeline_flows()
        .detect_audio_beats_to_markers(
            &project_id,
            dummy_wav.to_str().expect("utf8 wav"),
            &BeatDetectionOptions::default(),
            &detector,
        )
        .expect_err("beat detection without ffmpeg must return an error");
    assert!(
        beat_err.to_string().contains("見つかりませんでした"),
        "beat detection error should report Japanese missing-binary message, got: {beat_err}"
    );
}

#[test]
fn scenario_isolated_child_entry() {
    let Ok(mode) = std::env::var("SHITATEYA_TEST_CHILD_MODE") else {
        return;
    };
    let work_dir = PathBuf::from(
        std::env::var("SHITATEYA_TEST_WORK_DIR").expect("SHITATEYA_TEST_WORK_DIR must be set"),
    );

    match mode.as_str() {
        "bundled_full_pipeline" => {
            assert_full_media_pipeline(&work_dir, MediaBinarySource::Bundled);
        }
        "env_override_pipeline" => {
            assert_full_media_pipeline(&work_dir, MediaBinarySource::EnvOverride);
        }
        "missing_binaries" => {
            assert_missing_binaries_graceful(&work_dir);
        }
        other => panic!("unexpected child test mode: {other}"),
    }
}

#[test]
fn scenario_bundled_ffmpeg_runs_full_media_pipeline_without_system_path() {
    let (Ok(host_ffmpeg), Ok(host_ffprobe)) = (
        resolve_media_binary(MediaBinary::Ffmpeg),
        resolve_media_binary(MediaBinary::Ffprobe),
    ) else {
        return;
    };

    let dir = TempScenarioDir::new("bundled_app");
    let work_dir = dir.path("work");
    fs::create_dir_all(&work_dir).expect("work dir created");
    generate_sample_video_with_audio(&host_ffmpeg.path, &work_dir.join("sample.mp4"));
    write_click_track_wav(&work_dir.join("click_120bpm.wav"), 120.0, 4.0, 44_100);

    // Simulate macOS Shitateya.app/Contents/MacOS/ containing app binary + bundled ffmpeg/ffprobe
    let macos_dir = dir.path("Shitateya.app/Contents/MacOS");
    let staged_runner = stage_test_runner(&macos_dir);
    create_symlink_or_copy(&host_ffmpeg.path, &macos_dir.join("ffmpeg"));
    create_symlink_or_copy(&host_ffprobe.path, &macos_dir.join("ffprobe"));

    run_isolated_child(&staged_runner, "bundled_full_pipeline", &work_dir, &[]);
}

#[test]
fn scenario_env_override_takes_precedence_with_empty_path() {
    let (Ok(host_ffmpeg), Ok(host_ffprobe)) = (
        resolve_media_binary(MediaBinary::Ffmpeg),
        resolve_media_binary(MediaBinary::Ffprobe),
    ) else {
        return;
    };

    let dir = TempScenarioDir::new("env_override");
    let work_dir = dir.path("work");
    let custom_bin_dir = dir.path("custom_bins");
    fs::create_dir_all(&work_dir).expect("work dir created");
    generate_sample_video_with_audio(&host_ffmpeg.path, &work_dir.join("sample.mp4"));
    write_click_track_wav(&work_dir.join("click_120bpm.wav"), 120.0, 4.0, 44_100);

    let custom_ffmpeg = custom_bin_dir.join("ffmpeg");
    let custom_ffprobe = custom_bin_dir.join("ffprobe");
    create_symlink_or_copy(&host_ffmpeg.path, &custom_ffmpeg);
    create_symlink_or_copy(&host_ffprobe.path, &custom_ffprobe);

    // Runner sits in an isolated directory with NO sibling ffmpeg/ffprobe
    let staged_runner = stage_test_runner(&dir.path("isolated_runner"));

    run_isolated_child(
        &staged_runner,
        "env_override_pipeline",
        &work_dir,
        &[
            (
                "SHITATEYA_FFMPEG_BIN",
                custom_ffmpeg.to_str().expect("utf8 custom ffmpeg"),
            ),
            (
                "SHITATEYA_FFPROBE_BIN",
                custom_ffprobe.to_str().expect("utf8 custom ffprobe"),
            ),
        ],
    );
}

#[test]
fn scenario_resolution_priority_tauri_sidecar_resources_and_linux_bundle_layouts() {
    let dir = TempScenarioDir::new("priority_layouts");

    let exe_macos = dir.path("Shitateya.app/Contents/MacOS/shitateya");
    let sibling_ffmpeg = dir.path("Shitateya.app/Contents/MacOS/ffmpeg");
    let resources_ffmpeg = dir.path("Shitateya.app/Contents/Resources/bin/ffmpeg");
    let env_ffmpeg = dir.path("override/ffmpeg");
    let path_dir = dir.path("sys_bin");
    let path_ffmpeg = path_dir.join("ffmpeg");

    write_executable_stub(&exe_macos);
    write_executable_stub(&path_ffmpeg);
    write_executable_stub(&resources_ffmpeg);

    // 1. Resources/bin/ffmpeg beats system PATH
    let res = resolve_media_binary_with_context(
        MediaBinary::Ffmpeg,
        None,
        Some(&exe_macos),
        Some(path_dir.as_os_str()),
        false,
    )
    .expect("Resources/bin/ffmpeg should resolve");
    assert_eq!(res.source, MediaBinarySource::Bundled);
    assert_eq!(res.path, resources_ffmpeg);

    // 2. Tauri target-triple sidecar next to exe beats Resources/bin
    let target_triple = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some("aarch64-apple-darwin"),
        ("macos", "x86_64") => Some("x86_64-apple-darwin"),
        ("linux", "x86_64") => Some("x86_64-unknown-linux-gnu"),
        ("linux", "aarch64") => Some("aarch64-unknown-linux-gnu"),
        _ => None,
    };
    if let Some(triple) = target_triple {
        let sidecar_ffmpeg = dir.path(&format!("Shitateya.app/Contents/MacOS/ffmpeg-{triple}"));
        write_executable_stub(&sidecar_ffmpeg);
        let res = resolve_media_binary_with_context(
            MediaBinary::Ffmpeg,
            None,
            Some(&exe_macos),
            Some(path_dir.as_os_str()),
            false,
        )
        .expect("target-triple sidecar should resolve");
        assert_eq!(res.source, MediaBinarySource::Bundled);
        assert_eq!(res.path, sidecar_ffmpeg);
    }

    // 3. Plain sibling Contents/MacOS/ffmpeg beats target-triple sidecar
    write_executable_stub(&sibling_ffmpeg);
    let res = resolve_media_binary_with_context(
        MediaBinary::Ffmpeg,
        None,
        Some(&exe_macos),
        Some(path_dir.as_os_str()),
        false,
    )
    .expect("plain sibling ffmpeg should resolve");
    assert_eq!(res.source, MediaBinarySource::Bundled);
    assert_eq!(res.path, sibling_ffmpeg);

    // 4. Explicit SHITATEYA_FFMPEG_BIN overrides everything
    write_executable_stub(&env_ffmpeg);
    let res = resolve_media_binary_with_context(
        MediaBinary::Ffmpeg,
        Some(env_ffmpeg.as_os_str()),
        Some(&exe_macos),
        Some(path_dir.as_os_str()),
        false,
    )
    .expect("env override should win");
    assert_eq!(res.source, MediaBinarySource::EnvOverride);
    assert_eq!(res.path, env_ffmpeg);

    // 5. Linux /usr/bin/shitateya -> /usr/lib/shitateya/bin/ffprobe layout
    let linux_exe = dir.path("usr/bin/shitateya");
    let linux_bundled_ffprobe = dir.path("usr/lib/shitateya/bin/ffprobe");
    write_executable_stub(&linux_exe);
    write_executable_stub(&linux_bundled_ffprobe);
    let res = resolve_media_binary_with_context(
        MediaBinary::Ffprobe,
        None,
        Some(&linux_exe),
        Some(path_dir.as_os_str()),
        false,
    )
    .expect("linux /usr/lib/shitateya/bin/ffprobe layout should resolve");
    assert_eq!(res.source, MediaBinarySource::Bundled);
    assert_eq!(res.path, linux_bundled_ffprobe);

    // 6. System PATH fallback works cleanly when no bundled binary exists (e.g. Ubuntu APT Depends: ffmpeg)
    let standalone_exe = dir.path("apt_env/bin/shitateya");
    write_executable_stub(&standalone_exe);
    let res = resolve_media_binary_with_context(
        MediaBinary::Ffmpeg,
        None,
        Some(&standalone_exe),
        Some(path_dir.as_os_str()),
        false,
    )
    .expect("system PATH fallback should resolve");
    assert_eq!(res.source, MediaBinarySource::SystemPath);
    assert_eq!(res.path, path_ffmpeg);

    // 7. Invalid explicit env override returns clear Japanese error without panicking
    let invalid_err = resolve_media_binary_with_context(
        MediaBinary::Ffmpeg,
        Some(OsStr::new("/nonexistent/shitateya/ffmpeg")),
        Some(&exe_macos),
        Some(path_dir.as_os_str()),
        false,
    )
    .expect_err("invalid override must return an error");
    assert!(matches!(
        invalid_err,
        MediaBinaryError::InvalidOverride { .. }
    ));
    assert!(invalid_err.to_string().contains("SHITATEYA_FFMPEG_BIN"));
}

#[test]
fn scenario_missing_binaries_return_clear_japanese_errors_without_panic() {
    // Skip subprocess check only if host has global /usr/lib/shitateya/bin/ffmpeg installed
    if Path::new("/usr/lib/shitateya/bin/ffmpeg").is_file() {
        let dir = TempScenarioDir::new("missing_context_only");
        let exe = dir.path("empty_app/shitateya");
        write_executable_stub(&exe);
        let err = resolve_media_binary_with_context(
            MediaBinary::Ffmpeg,
            None,
            Some(&exe),
            Some(OsStr::new("")),
            false,
        )
        .expect_err("must fail with NotFound");
        assert!(matches!(err, MediaBinaryError::NotFound { .. }));
        return;
    }

    let dir = TempScenarioDir::new("missing_binaries");
    let work_dir = dir.path("work");
    fs::create_dir_all(&work_dir).expect("work dir created");
    let staged_runner = stage_test_runner(&dir.path("empty_bundle"));

    run_isolated_child(&staged_runner, "missing_binaries", &work_dir, &[]);
}
