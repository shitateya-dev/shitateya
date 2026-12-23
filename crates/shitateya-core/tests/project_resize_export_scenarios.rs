//! 利用者シナリオ: 制作途中の解像度・FPS 変更＆静止画画質/倍率・動画 I/O 範囲/進捗書き出し (Issue #94)。
//!
//! - シナリオ 1: 1920×1080 @ 30fps で作成した作品を編集途中で 1080×1920 @ 60fps へ変更し、
//!   `.sht` 保存・再読込・Undo/Redo を行いつつ、書き出した PNG の実寸法が 1080×1920、
//!   書き出した MP4 の ffprobe 実測が 1080×1920 @ 60fps であることを確認する。
//! - シナリオ 2: 静止画 JPEG を品質 40 vs 95 および出力倍率 0.5 で書き出し、
//!   実出力寸法が半分の 540×960 になり、品質 95 のファイル容量が品質 40 より大きいことを確認する。
//! - シナリオ 3: 4 秒のタイムラインを I/O 範囲 1000ms〜2500ms で書き出し、
//!   ffprobe の実測尺が約 1.5 秒であり、進捗コールバックが 0% から 100% へ単調増加することを確認する。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use image::ImageReader;
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::{CanvasSpec, LayerKind};
use shitateya_core::features::render::domain::{ImageExportFormat, ImageExportOptions};
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, ExportQuality,
    TimelineClip, VideoEncodingSettings, VideoExportProgress, VideoExportSpec,
};
use shitateya_core::media_binaries::{
    is_media_binary_available, resolve_media_binary, MediaBinary,
};

static TEST_SEQ: AtomicU32 = AtomicU32::new(1);

struct TestWorkspace {
    root: PathBuf,
}

impl TestWorkspace {
    fn new(label: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "shitateya_issue94_{label}_{}_{}",
            std::process::id(),
            TEST_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&root).expect("create test workspace");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TestWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn media_tools_available() -> bool {
    let ok = is_media_binary_available(MediaBinary::Ffmpeg)
        && is_media_binary_available(MediaBinary::Ffprobe);
    if !ok {
        eprintln!("ffmpeg / ffprobe が無いため、動画実書き出しのシナリオを飛ばします");
    }
    ok
}

fn run_ffmpeg(args: &[&str]) {
    let bin = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg binary");
    let out = Command::new(bin.path)
        .args(["-hide_banner", "-nostats", "-y", "-loglevel", "error"])
        .args(args)
        .output()
        .expect("ffmpeg executes");
    assert!(
        out.status.success(),
        "ffmpeg failed: {args:?}\n{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

#[derive(Debug)]
struct ProbedVideo {
    width: u32,
    height: u32,
    fps: f64,
    duration_sec: f64,
}

fn ffprobe_video(path: &Path) -> ProbedVideo {
    let bin = resolve_media_binary(MediaBinary::Ffprobe).expect("ffprobe binary");
    let out = Command::new(bin.path)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height,avg_frame_rate,r_frame_rate:format=duration",
            "-of",
            "json",
        ])
        .arg(path)
        .output()
        .expect("ffprobe executes");
    assert!(
        out.status.success(),
        "ffprobe failed on {}: {}",
        path.display(),
        String::from_utf8_lossy(&out.stderr)
    );
    let json: serde_json::Value = serde_json::from_slice(&out.stdout).expect("valid ffprobe json");
    let stream = &json["streams"][0];
    let width = stream["width"].as_u64().expect("video width") as u32;
    let height = stream["height"].as_u64().expect("video height") as u32;
    let rate_str = stream["avg_frame_rate"]
        .as_str()
        .or_else(|| stream["r_frame_rate"].as_str())
        .expect("frame rate string");
    let fps = parse_rational_fps(rate_str);
    let duration_sec = json["format"]["duration"]
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .expect("format duration");
    ProbedVideo {
        width,
        height,
        fps,
        duration_sec,
    }
}

fn parse_rational_fps(raw: &str) -> f64 {
    if let Some((num, den)) = raw.split_once('/') {
        let n: f64 = num.parse().expect("fps numerator");
        let d: f64 = den.parse().expect("fps denominator");
        if d > 0.0 {
            return n / d;
        }
    }
    raw.parse().expect("fps float")
}

/// 細部のある試験用静止画（JPEG 圧縮品質差が明確に出る高周波パターン＋グラデーション）を生成する。
fn make_detailed_test_png(path: &Path, width: u32, height: u32) {
    let mut img = image::RgbaImage::new(width, height);
    for (x, y, pixel) in img.enumerate_pixels_mut() {
        let fx = (x as f64) / (width.max(1) as f64);
        let fy = (y as f64) / (height.max(1) as f64);
        let wave = ((x as f64 * 0.23).sin() * (y as f64 * 0.19).cos() * 0.5 + 0.5) * 90.0;
        let checker = if ((x / 7) + (y / 7)) % 2 == 0 {
            32.0
        } else {
            -24.0
        };
        let r = (fx * 180.0 + wave + checker).clamp(0.0, 255.0) as u8;
        let g = (fy * 170.0 + (1.0 - fx) * 60.0 + checker * 0.5).clamp(0.0, 255.0) as u8;
        let b = ((1.0 - fy) * 190.0 + wave * 0.7).clamp(0.0, 255.0) as u8;
        *pixel = image::Rgba([r, g, b, 255]);
    }
    img.save(path).expect("save detailed png");
}

fn make_test_video(path: &Path, width: u32, height: u32, fps: u32, seconds: f64) {
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!("testsrc2=size={width}x{height}:rate={fps}:duration={seconds}"),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-pix_fmt",
        "yuv420p",
        path.to_str().expect("utf8 path"),
    ]);
}

fn make_test_audio(path: &Path, seconds: f64) {
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!("sine=frequency=440:sample_rate=48000:duration={seconds}"),
        "-af",
        "volume=0.25,aformat=channel_layouts=stereo",
        "-c:a",
        "pcm_s16le",
        path.to_str().expect("utf8 path"),
    ]);
}

fn decoded_dimensions(path: &Path) -> (u32, u32) {
    let img = ImageReader::open(path)
        .expect("open exported image")
        .with_guessed_format()
        .expect("guess image format")
        .decode()
        .expect("decode exported image");
    (img.width(), img.height())
}

#[test]
fn scenario_1_mid_edit_project_canvas_and_timeline_resize_reflects_in_sht_png_and_mp4() {
    let ws = TestWorkspace::new("resize");
    let app = ShitateyaApp::with_in_memory_presets();

    let created = app
        .create_project(
            "横長から縦型60fpsへ展開する作品".to_string(),
            CanvasSpec {
                width: 1920,
                height: 1080,
                fps: 30,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create initial 1920x1080@30 project");
    let project_id = created.document.id.clone();
    let initial_rev = created.document.revision;

    let photo_src = ws.path("source_photo.png");
    make_detailed_test_png(&photo_src, 640, 360);
    app.add_layer(
        &project_id,
        "メイン写真".to_string(),
        LayerKind::Image,
        Some(photo_src.to_string_lossy().to_string()),
        "gui",
    )
    .expect("add image layer");

    // 編集途中で 1080×1920 @ 60fps へリサイズ
    let (resized_snap, resized_tl) = app
        .update_project_settings(&project_id, 1080, 1920, 60, None, "gui")
        .expect("resize project to 1080x1920@60fps");
    assert_eq!(resized_snap.document.canvas.width, 1080);
    assert_eq!(resized_snap.document.canvas.height, 1920);
    assert_eq!(resized_snap.document.canvas.fps, 60);
    assert!(resized_snap.document.revision > initial_rev);
    assert_eq!(resized_tl.width, 1080);
    assert_eq!(resized_tl.height, 1920);
    assert_eq!(resized_tl.fps, 60);

    // 不正な値（小さすぎる・大きすぎるサイズ / 0fps）は拒否される
    assert!(app
        .update_project_settings(&project_id, 0, 1920, 60, None, "gui")
        .is_err());
    assert!(app
        .update_project_settings(&project_id, 1080, 1920, 0, None, "gui")
        .is_err());

    // .sht 保存 → 新規 App で開いても 1080×1920 @ 60fps が永続化されている
    let sht_path = ws.path("resized_project.sht");
    app.save_project_to_path(&project_id, &sht_path.to_string_lossy())
        .expect("save resized project to .sht");
    let reloaded_app = ShitateyaApp::with_in_memory_presets();
    let reopened = reloaded_app
        .open_project_from_path(&sht_path.to_string_lossy(), "gui")
        .expect("reopen .sht");
    let reopened_tl = reloaded_app
        .get_timeline(&reopened.document.id)
        .expect("reopened timeline");
    assert_eq!(reopened.document.canvas.width, 1080);
    assert_eq!(reopened.document.canvas.height, 1920);
    assert_eq!(reopened.document.canvas.fps, 60);
    assert_eq!(reopened_tl.width, 1080);
    assert_eq!(reopened_tl.height, 1920);
    assert_eq!(reopened_tl.fps, 60);

    // Undo / Redo で Photo と Timeline の両方が元サイズへ戻り、やり直せる
    let undone = app.undo(&project_id, "gui").expect("undo resize");
    let undone_tl = app.get_timeline(&project_id).expect("timeline after undo");
    assert_eq!(undone.document.canvas.width, 1920);
    assert_eq!(undone.document.canvas.height, 1080);
    assert_eq!(undone.document.canvas.fps, 30);
    assert_eq!(undone_tl.width, 1920);
    assert_eq!(undone_tl.height, 1080);
    assert_eq!(undone_tl.fps, 30);

    let redone = app.redo(&project_id, "gui").expect("redo resize");
    let redone_tl = app.get_timeline(&project_id).expect("timeline after redo");
    assert_eq!(redone.document.canvas.width, 1080);
    assert_eq!(redone.document.canvas.height, 1920);
    assert_eq!(redone.document.canvas.fps, 60);
    assert_eq!(redone_tl.width, 1080);
    assert_eq!(redone_tl.height, 1920);
    assert_eq!(redone_tl.fps, 60);

    // 静止画 PNG を書き出し → 実際の PNG 寸法が 1080×1920
    let exported_png = ws.path("resized_photo.png");
    let png_res = app
        .export_project_image(
            &project_id,
            &exported_png.to_string_lossy(),
            ImageExportFormat::Png,
        )
        .expect("export resized PNG");
    assert_eq!(png_res.width, 1080);
    assert_eq!(png_res.height, 1920);
    assert_eq!(decoded_dimensions(&exported_png), (1080, 1920));

    // タイムライン MP4 を書き出し → ffprobe 実測が 1080×1920 @ 60fps
    if !media_tools_available() {
        return;
    }
    let clip_src = ws.path("clip_source.mp4");
    make_test_video(&clip_src, 320, 180, 30, 1.5);
    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "clip_1".to_string(),
            name: "Main Clip".to_string(),
            source_path: clip_src.to_string_lossy().to_string(),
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
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add video clip");

    let current_tl = app.get_timeline(&project_id).expect("timeline for export");
    let exported_mp4 = ws.path("resized_video.mp4");
    let spec = VideoExportSpec {
        output_path: exported_mp4.to_string_lossy().to_string(),
        width: current_tl.width,
        height: current_tl.height,
        fps: current_tl.fps,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let settings = VideoEncodingSettings {
        quality: ExportQuality::Draft,
        ..VideoEncodingSettings::default()
    };
    app.export_video_with_encoding(&project_id, &spec, &settings)
        .expect("export resized 1080x1920@60fps mp4");

    let probed = ffprobe_video(&exported_mp4);
    assert_eq!(probed.width, 1080);
    assert_eq!(probed.height, 1920);
    assert!(
        (probed.fps - 60.0).abs() <= 1.0,
        "expected ~60fps, got {:.2}fps",
        probed.fps
    );
}

#[test]
fn scenario_2_photo_jpeg_quality_and_half_scale_export() {
    let ws = TestWorkspace::new("photo_quality_scale");
    let app = ShitateyaApp::with_in_memory_presets();

    let created = app
        .create_project(
            "告知バナー書き出しテスト".to_string(),
            CanvasSpec {
                width: 1080,
                height: 1920,
                fps: 30,
                background_hex: "#181a20".to_string(),
            },
            "gui",
        )
        .expect("create 1080x1920 project");
    let project_id = created.document.id.clone();

    let detailed_src = ws.path("detailed_banner.png");
    make_detailed_test_png(&detailed_src, 1080, 1920);
    app.add_layer(
        &project_id,
        "バナー素材".to_string(),
        LayerKind::Image,
        Some(detailed_src.to_string_lossy().to_string()),
        "gui",
    )
    .expect("add detailed layer");

    let low_q_path = ws.path("banner_q40_half.jpg");
    let high_q_path = ws.path("banner_q95_half.jpg");

    let low_res = app
        .export_project_image_with_options(
            &project_id,
            &low_q_path.to_string_lossy(),
            ImageExportFormat::Jpeg,
            &ImageExportOptions {
                quality: Some(40),
                speed: None,
                scale: Some(0.5),
                output_width: None,
                output_height: None,
            },
        )
        .expect("export JPEG quality=40 scale=0.5");

    let high_res = app
        .export_project_image_with_options(
            &project_id,
            &high_q_path.to_string_lossy(),
            ImageExportFormat::Jpeg,
            &ImageExportOptions {
                quality: Some(95),
                speed: None,
                scale: Some(0.5),
                output_width: None,
                output_height: None,
            },
        )
        .expect("export JPEG quality=95 scale=0.5");

    assert_eq!(low_res.width, 540);
    assert_eq!(low_res.height, 960);
    assert_eq!(high_res.width, 540);
    assert_eq!(high_res.height, 960);
    assert_eq!(decoded_dimensions(&low_q_path), (540, 960));
    assert_eq!(decoded_dimensions(&high_q_path), (540, 960));

    let low_bytes = fs::metadata(&low_q_path).expect("low jpeg metadata").len();
    let high_bytes = fs::metadata(&high_q_path)
        .expect("high jpeg metadata")
        .len();
    assert!(
        high_bytes > low_bytes,
        "quality=95 ({high_bytes} B) must be strictly larger than quality=40 ({low_bytes} B)"
    );
    assert_eq!(u64::from(low_res.byte_size), low_bytes);
    assert_eq!(u64::from(high_res.byte_size), high_bytes);
}

#[test]
fn scenario_3_video_io_range_trim_and_monotonic_progress_callbacks() {
    if !media_tools_available() {
        return;
    }

    let ws = TestWorkspace::new("io_range_progress");
    let app = ShitateyaApp::with_in_memory_presets();

    let created = app
        .create_project(
            "I/O区間試し書き出し".to_string(),
            CanvasSpec {
                width: 640,
                height: 360,
                fps: 30,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create 640x360 project");
    let project_id = created.document.id.clone();

    let video_src = ws.path("four_sec_video.mp4");
    let audio_src = ws.path("four_sec_audio.wav");
    make_test_video(&video_src, 640, 360, 30, 4.0);
    make_test_audio(&audio_src, 4.0);

    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "clip_4s".to_string(),
            name: "4秒クリップ".to_string(),
            source_path: video_src.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 4_000,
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
    .expect("add 4s video clip");

    app.add_timeline_clip(
        &project_id,
        "a_bgm",
        TimelineClip {
            id: "bgm_4s".to_string(),
            name: "4秒BGM".to_string(),
            source_path: audio_src.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 4_000,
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
    .expect("add 4s audio clip");

    let out_mp4 = ws.path("trimmed_io_range.mp4");
    let spec = VideoExportSpec {
        output_path: out_mp4.to_string_lossy().to_string(),
        width: 640,
        height: 360,
        fps: 30,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let settings = VideoEncodingSettings {
        quality: ExportQuality::Draft,
        range_start_ms: Some(1_000),
        range_end_ms: Some(2_500),
        ..VideoEncodingSettings::default()
    };

    let mut events: Vec<VideoExportProgress> = Vec::new();
    let outcome = app
        .export_video_with_encoding_and_progress(&project_id, &spec, &settings, &mut |ev| {
            events.push(ev);
        })
        .expect("export 1000..2500ms I/O range with progress");

    assert_eq!(outcome.duration_ms, 1_500);
    assert!(
        outcome.ffmpeg_filter_summary.contains("range=1000..2500ms"),
        "summary should mention I/O range: {}",
        outcome.ffmpeg_filter_summary
    );

    let probed = ffprobe_video(&out_mp4);
    assert_eq!(probed.width, 640);
    assert_eq!(probed.height, 360);
    assert!(
        (probed.duration_sec - 1.5).abs() <= 0.15,
        "expected ~1.5s duration for 1000..2500ms I/O range, got {:.3}s",
        probed.duration_sec
    );

    // 進捗コールバックが 0% → 中間段階 → 100% へ単調増加すること
    assert!(
        events.len() >= 3,
        "expected at least 3 progress events (start, encode, done), got {}",
        events.len()
    );
    assert_eq!(events.first().expect("first progress").percent, 0);
    assert_eq!(events.last().expect("last progress").percent, 100);
    for pair in events.windows(2) {
        assert!(
            pair[1].percent >= pair[0].percent,
            "progress must be monotonic: {} -> {}",
            pair[0].percent,
            pair[1].percent
        );
    }
    assert!(
        events.iter().any(|e| e.percent > 0 && e.percent < 100),
        "expected intermediate progress event between 0% and 100%, got: {events:?}"
    );
}
