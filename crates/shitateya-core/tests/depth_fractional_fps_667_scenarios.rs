//! 利用者シナリオ: 端数付きフレームレート作品での奥行きカメラ演出タイミング一致（Issue #667）
//!
//! 正本: `docs/system/scenarios/depth-fractional-fps-667.md`
//! 検証項目:
//! 1. 23.976fps / 29.97fps / 59.94fps で奥行きカメラ FIFO 入力の `-framerate` が
//!    整数丸めではなく有理数文字列（`24000/1001` 等）と一致し、整数 fps では後方互換を保つ。
//! 2. 長尺オフセット区間（1 時間地点 `3_600_000ms`）で `frame_to_time_ms` /
//!    `duration_ms_to_frame_count` / `effective_frame_range_rational` が `RationalFps` 基準で算出され、
//!    整数 `24.0` 基準による約 `3.6 秒`（約 `86 コマ`）の先行ずれが発生しない。
//! 3. `23.976fps` の実 FFmpeg 書き出し MP4 と確認 PNG を中間・末尾付近で比較し、
//!    奥行きカメラ（視差・ピント移動）と前後奥行き面のずれ・早期消失が起きない。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::adapters::FfmpegVideoExporter;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipDepthPlaneSpec, ClipFitMode, ClipPlacementMode,
    ClipTransform, DepthCameraKeyframe, DepthCameraSpec, DepthFocusKeyframe, DepthFocusMode,
    EasingKind, EncoderSpeed, ExportQuality, RationalFps, TimelineClip, TimelineRenderPlan,
    TimelineSequence, TrackKind, VideoEncodingSettings, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir(PathBuf);
impl TempDir {
    fn new(label: &str) -> Self {
        let id = SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_depth_fps_667_{label}_{}_{}",
            std::process::id(),
            id
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("mkdir tmp");
        Self(root)
    }
    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn generate_background_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([28, 42, 68, 255]));
    for y in 0..height {
        for x in 0..width {
            let sx = (x / 10) % 2 == 0;
            let sy = (y / 10) % 2 == 0;
            let px = if sx ^ sy {
                Rgba([196, 208, 222, 255])
            } else {
                Rgba([46, 58, 78, 255])
            };
            img.put_pixel(x, y, px);
        }
    }
    for y in 18..48 {
        for x in 176..206 {
            img.put_pixel(x, y, Rgba([245, 130, 20, 255]));
        }
    }
    img.save(path).expect("save bg");
}

fn generate_subject_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    for y in 28..112 {
        for x in 84..156 {
            let stripe = (x / 8) % 2 == 0;
            let px = if stripe {
                Rgba([226, 234, 240, 255])
            } else {
                Rgba([46, 128, 162, 255])
            };
            img.put_pixel(x, y, px);
        }
    }
    for y in 36..58 {
        for x in 126..150 {
            img.put_pixel(x, y, Rgba([52, 192, 96, 255]));
        }
    }
    img.save(path).expect("save subject");
}

fn generate_foreground_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    for y in 58..108 {
        for x in 56..102 {
            let stripe = (x / 6) % 2 == 0;
            let px = if stripe {
                Rgba([214, 62, 74, 255])
            } else {
                Rgba([164, 40, 52, 255])
            };
            img.put_pixel(x, y, px);
        }
    }
    img.save(path).expect("save foreground");
}

fn make_image_clip(id: &str, name: &str, path: &Path, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: path.to_string_lossy().into_owned(),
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
        fit_mode: Some(ClipFitMode::Contain),
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn make_depth_camera(duration_ms: u32) -> DepthCameraSpec {
    let mid_ms = duration_ms / 2;
    DepthCameraSpec {
        enabled: true,
        camera_position: [0.0, 0.0, 5.0],
        camera_target: [0.0, 0.0, 0.0],
        camera_fov_y_deg: 45.0,
        camera_roll_deg: 0.0,
        dof_enabled: true,
        dof_focus_distance: 5.0,
        dof_focus_range: 0.65,
        dof_blur_radius: 8.0,
        dof_focus_mode: DepthFocusMode::FollowClip,
        dof_focus_target_clip_id: Some("clip_subject".to_string()),
        camera_keyframes: vec![
            DepthCameraKeyframe {
                time_ms: 0,
                position: [-0.65, 0.0, 5.0],
                target: [-0.65, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
            DepthCameraKeyframe {
                time_ms: mid_ms,
                position: [0.45, 0.0, 4.3],
                target: [0.45, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
            DepthCameraKeyframe {
                time_ms: duration_ms,
                position: [0.0, 0.0, 3.6],
                target: [0.0, 0.0, 0.0],
                fov_y_deg: 45.0,
                roll_deg: 0.0,
                easing: EasingKind::Linear,
            },
        ],
        focus_keyframes: vec![
            DepthFocusKeyframe {
                time_ms: 0,
                focus_distance: 5.0,
                focus_range: 0.65,
                blur_radius: 0.0,
                focus_target_clip_id: Some("clip_subject".to_string()),
                easing: EasingKind::Linear,
            },
            DepthFocusKeyframe {
                time_ms: mid_ms,
                focus_distance: 4.3,
                focus_range: 0.65,
                blur_radius: 8.0,
                focus_target_clip_id: Some("clip_subject".to_string()),
                easing: EasingKind::Linear,
            },
            DepthFocusKeyframe {
                time_ms: duration_ms,
                focus_distance: 6.6,
                focus_range: 0.65,
                blur_radius: 9.0,
                focus_target_clip_id: Some("clip_bg".to_string()),
                easing: EasingKind::Linear,
            },
        ],
        eval_time_offset_ms: 0,
    }
}

fn setup_depth_scene(
    app: &ShitateyaApp,
    width: u32,
    height: u32,
    int_fps: u32,
    duration_ms: u32,
    ws: &TempDir,
) -> String {
    let bg = ws.path("bg.png");
    let subj = ws.path("subject.png");
    let fg = ws.path("fg.png");
    generate_background_png(&bg, width, height);
    generate_subject_png(&subj, width, height);
    generate_foreground_png(&fg, width, height);

    let snap = app
        .create_project(
            "端数FPS奥行きカメラ".to_string(),
            CanvasSpec {
                width,
                height,
                fps: int_fps,
                background_hex: "#141518".to_string(),
            },
            "test",
        )
        .expect("create project");
    let pid = snap.document.id;

    app.add_timeline_track(
        &pid,
        "v3".to_string(),
        "Video 3 (Foreground)".to_string(),
        TrackKind::Video,
        "test",
    )
    .expect("add v3");
    app.add_timeline_clip(
        &pid,
        "v1",
        make_image_clip("clip_bg", "背景建物", &bg, duration_ms),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add bg");
    app.add_timeline_clip(
        &pid,
        "v2",
        make_image_clip("clip_subject", "人物", &subj, duration_ms),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add subject");
    app.add_timeline_clip(
        &pid,
        "v3",
        make_image_clip("clip_fg", "前景の花", &fg, duration_ms),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add fg");
    app.set_clip_depth_plane(
        &pid,
        "clip_bg",
        Some(ClipDepthPlaneSpec::background(-3.0)),
        "test",
    )
    .expect("set bg plane");
    app.set_clip_depth_plane(
        &pid,
        "clip_subject",
        Some(ClipDepthPlaneSpec::subject()),
        "test",
    )
    .expect("set subject plane");
    app.set_clip_depth_plane(
        &pid,
        "clip_fg",
        Some(ClipDepthPlaneSpec::foreground(1.6)),
        "test",
    )
    .expect("set fg plane");
    app.set_depth_camera(&pid, Some(make_depth_camera(duration_ms)), "test")
        .expect("set depth camera");
    pid
}

fn psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut sum_sq = 0.0f64;
    let count = f64::from(a.width() * a.height() * 3);
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            let d = f64::from(pa.0[c]) - f64::from(pb.0[c]);
            sum_sq += d * d;
        }
    }
    if sum_sq == 0.0 {
        return 99.0;
    }
    let mse = sum_sq / count;
    20.0 * (255.0 / mse.sqrt()).log10()
}

fn probe_stream_r_frame_rate(mp4: &Path) -> String {
    let ffprobe = resolve_media_binary(MediaBinary::Ffprobe).expect("ffprobe");
    let out = Command::new(&ffprobe.path)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=r_frame_rate",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            mp4.to_str().unwrap(),
        ])
        .output()
        .expect("run ffprobe");
    assert!(
        out.status.success(),
        "ffprobe failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn extract_frame_png(mp4: &Path, frame_index: u32, out_png: &Path) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg");
    let out = Command::new(&ffmpeg.path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            mp4.to_str().unwrap(),
            "-vf",
            &format!("select='eq(n,{frame_index})'"),
            "-fps_mode",
            "passthrough",
            "-frames:v",
            "1",
            out_png.to_str().unwrap(),
        ])
        .output()
        .expect("run ffmpeg extract");
    assert!(
        out.status.success(),
        "ffmpeg extract failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    image::open(out_png).expect("open extracted png").to_rgba8()
}

#[test]
fn issue_667_depth_camera_fifo_framerate_and_long_form_rational_timing() {
    let ws = TempDir::new("rates");
    let depth_fifo = Path::new("/tmp/dummy_depth_camera.rgba");

    // Scenario 1: Exact rational `-framerate` for fractional fps + integer backward compatibility.
    let cases: &[(RationalFps, u32, &str)] = &[
        (RationalFps::FPS_23_976, 24, "24000/1001"),
        (RationalFps::FPS_29_97, 30, "30000/1001"),
        (RationalFps::FPS_59_94, 60, "60000/1001"),
        (RationalFps::from_integer(24), 24, "24"),
        (RationalFps::from_integer(30), 30, "30"),
    ];

    for (rate, int_fps, expected_str) in cases {
        let app = ShitateyaApp::with_in_memory_presets();
        let pid = setup_depth_scene(&app, 240, 136, *int_fps, 2_000, &ws);
        let tl = app.get_timeline(&pid).unwrap();
        let spec = VideoExportSpec {
            output_path: ws.path("unused.mp4").to_string_lossy().into_owned(),
            width: 240,
            height: 136,
            fps: *int_fps,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        };
        let plan = TimelineRenderPlan::from_sequence_in_range_rational(
            &tl,
            &spec,
            Some(*rate),
            None,
            None,
            Some("#141518"),
        )
        .expect("build rational plan");

        let depth_rate =
            FfmpegVideoExporter::inspect_depth_camera_fifo_framerate(&plan, depth_fifo);
        assert_eq!(
            depth_rate.as_deref(),
            Some(*expected_str),
            "depth_camera FIFO framerate mismatch for {expected_str}"
        );
    }

    // Scenario 2: Long-form offset at 1 hour (3_600_000 ms) on 23.976fps (24000/1001).
    let rate = RationalFps::FPS_23_976;
    let one_hour_ms = 3_600_000u32;
    let rational_frames_1h = rate.duration_ms_to_frame_count(one_hour_ms);
    let legacy_int_frames_1h = TimelineSequence::frame_count_for_duration_ms(one_hour_ms, 24);
    let frame_drift = legacy_int_frames_1h.saturating_sub(rational_frames_1h);
    let rational_time_at_frame = rate.frame_to_time_ms(rational_frames_1h);
    let legacy_time_at_frame = TimelineSequence::time_ms_for_frame_index(rational_frames_1h, 24);
    let drift_ms = rational_time_at_frame.saturating_sub(legacy_time_at_frame);
    println!(
        "LONG_FORM_1H_FRAMES_RATIONAL={rational_frames_1h} LEGACY={legacy_int_frames_1h} FRAME_DRIFT={frame_drift} TIME_DRIFT_MS={drift_ms}"
    );
    assert!(
        (80..=92).contains(&frame_drift),
        "expected ~86 frame drift at 1 hour, got {frame_drift}"
    );
    assert!(
        (3_500..=3_700).contains(&drift_ms),
        "expected ~3.6s drift at 1 hour, got {drift_ms}ms"
    );

    // Verify TimelineRenderPlan VideoLayerPlan uses rational frame range matching 23.976fps.
    let app = ShitateyaApp::with_in_memory_presets();
    let pid = setup_depth_scene(&app, 240, 136, 24, 2_000, &ws);
    let mut tl = app.get_timeline(&pid).unwrap();
    tl.fps_num = Some(24_000);
    tl.fps_den = Some(1_001);
    for track in &mut tl.tracks {
        for clip in &mut track.clips {
            clip.start_ms = one_hour_ms;
            clip.duration_ms = 2_000;
            // Set duration_frames only so effective_frame_range_rational computes sf from start_ms.
            clip.start_frame = None;
            clip.duration_frames = Some(48);
        }
    }
    let spec = VideoExportSpec {
        output_path: ws.path("unused_1h.mp4").to_string_lossy().into_owned(),
        width: 240,
        height: 136,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let plan = TimelineRenderPlan::from_sequence_in_range_rational(
        &tl,
        &spec,
        Some(rate),
        None,
        None,
        Some("#141518"),
    )
    .expect("build 1h rational plan");
    assert_eq!(plan.rational_fps(), RationalFps::FPS_23_976);
    let (sf, ef) = plan.video_layers[0]
        .effective_frame_range_rational(plan.rational_fps())
        .expect("rational frame range");
    let (legacy_sf, _legacy_ef) = plan.video_layers[0]
        .effective_frame_range(24)
        .expect("legacy int frame range");
    assert_eq!(
        legacy_sf.saturating_sub(sf),
        86,
        "legacy 24fps start frame shifts ~86 frames later at 1h: sf={sf}, legacy_sf={legacy_sf}"
    );
    let sf_time_ms = plan.rational_fps().frame_to_time_ms(sf);
    let ef_time_ms = plan.rational_fps().frame_to_time_ms(ef);
    assert!(
        sf_time_ms.abs_diff(one_hour_ms) <= 45,
        "start frame time should align with 1h offset: {sf_time_ms}"
    );
    assert!(
        ef_time_ms.abs_diff(one_hour_ms + 2_000) <= 45,
        "end frame time should align with 1h+2s: {ef_time_ms}"
    );
    // Confirm legacy integer evaluation would have shifted ~3.6s early.
    let legacy_sf_time_ms = TimelineSequence::time_ms_for_frame_index(sf, 24);
    assert!(
        sf_time_ms.saturating_sub(legacy_sf_time_ms) >= 3_500,
        "rational vs legacy int time difference must be ~3.6s at 1h: rational={sf_time_ms}, legacy={legacy_sf_time_ms}"
    );
}

#[test]
fn issue_667_depth_camera_23976_mp4_matches_preview_frames() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("skipping real FFmpeg export test: ffmpeg unavailable");
        return;
    }

    let ws = TempDir::new("export_23976");
    let app = ShitateyaApp::with_in_memory_presets();
    let pid = setup_depth_scene(&app, 240, 136, 24, 1_500, &ws);
    let mut tl = app.get_timeline(&pid).unwrap();
    tl.fps_num = Some(24_000);
    tl.fps_den = Some(1_001);
    app.timeline_flows().restore_timeline(tl).unwrap();

    let mp4 = ws.path("depth_23976.mp4");
    let spec = VideoExportSpec {
        output_path: mp4.to_string_lossy().into_owned(),
        width: 240,
        height: 136,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let enc = VideoEncodingSettings {
        quality: ExportQuality::Draft,
        crf: Some(16),
        encoder_preset: Some(EncoderSpeed::Ultrafast),
        ..Default::default()
    };
    let outcome = app
        .export_video_with_encoding(&pid, &spec, &enc)
        .expect("export 23.976 depth mp4");
    assert!(outcome.executed_ffmpeg);
    assert_eq!(probe_stream_r_frame_rate(&mp4), "24000/1001");

    // Compare mid (frame 12 = 500ms) and near-end (frame 33 = ~1376ms) frames against preview PNG.
    let rate = RationalFps::FPS_23_976;
    for fr in [12u32, 33u32] {
        let ms = rate.frame_to_time_ms(u64::from(fr));
        let preview = app
            .render_timeline_frame(&pid, ms, Some(240))
            .expect("render preview");
        let preview_img = image::load_from_memory(&preview.bytes).unwrap().to_rgba8();
        let mp4_png = ws.path(&format!("mp4_{fr}.png"));
        let mp4_img = extract_frame_png(&mp4, fr, &mp4_png);
        let psnr = psnr_db(&preview_img, &mp4_img);
        if let Ok(dump_dir) = std::env::var("SHITATEYA_DUMP_667_DIR") {
            let dir = PathBuf::from(dump_dir);
            let _ = fs::create_dir_all(&dir);
            let _ = fs::write(dir.join(format!("preview_{fr}.png")), &preview.bytes);
            let _ = fs::copy(&mp4_png, dir.join(format!("mp4_{fr}.png")));
        }
        println!("FRAME_{fr}_MS={ms}_PSNR={psnr:.2}dB");
        assert!(
            psnr >= 30.0,
            "23.976fps depth frame {fr} ({ms}ms) preview vs MP4 PSNR too low: {psnr:.2} dB"
        );
    }
}
