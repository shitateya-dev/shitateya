//! 利用者シナリオ: 端数付きフレームレート作品での粒子演出タイミング一致（Issue #657）
//!
//! 正本: `docs/system/scenarios/particle-fractional-fps-657.md`
//! 検証項目:
//! 1. 23.976fps / 29.97fps / 59.94fps で背面・前面パーティクル FIFO 入力の `-framerate` が
//!    整数丸めではなく有理数文字列（`24000/1001` 等）と一致し、整数 fps では後方互換を保つ。
//! 2. 長尺オフセット区間（10 分・1 時間）で `setpts` / `enable` 窓が `RationalFps` 基準で算出され、
//!    整数 `24.0` 計算による数秒規模の先行・早期消失が発生しない。
//! 3. `23.976fps` の実 FFmpeg 書き出し MP4 と確認 PNG を中間・末尾付近で比較し、
//!    粒子位置のずれ・早期消失が起きない。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::adapters::FfmpegVideoExporter;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipTransform, EncoderSpeed, ExportQuality, ParticleKind,
    ParticleLayer, ParticleLayerDepth, RationalFps, TimelineClip, TimelineRenderPlan, TrackKind,
    VideoEncodingSettings, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir(PathBuf);
impl TempDir {
    fn new(label: &str) -> Self {
        let id = SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_particle_fps_657_{label}_{}_{}",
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

fn make_bg_clip(path: &Path, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: "bg_clip".to_string(),
        name: "背景".to_string(),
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
        fit_mode: None,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn make_particle_layer(
    id: &str,
    name: &str,
    kind: ParticleKind,
    depth: ParticleLayerDepth,
    start_ms: u32,
    duration_ms: u32,
    color_hex: &str,
) -> ParticleLayer {
    ParticleLayer {
        id: id.to_string(),
        name: name.to_string(),
        enabled: true,
        kind,
        depth,
        start_ms,
        duration_ms,
        seed: 2026,
        density: 90,
        angle_deg: 20.0,
        wind_speed: 0.25,
        size_px: 12.0,
        speed: 1.3,
        opacity: 0.95,
        color_hex: color_hex.to_string(),
        density_overrides: Vec::new(),
    }
}

fn parse_enable_bounds(graph: &str, tag: &str) -> (f64, f64, f64) {
    let setpts_key = format!("[{tag}_ov]");
    let setpts_pos = graph.find(&setpts_key).expect("setpts label present");
    let before = &graph[..setpts_pos];
    let pts_marker = "setpts=PTS+";
    let pts_start = before.rfind(pts_marker).expect("setpts marker") + pts_marker.len();
    let pts_end = before[pts_start..].find("/TB").expect("/TB") + pts_start;
    let start_sec: f64 = before[pts_start..pts_end].parse().expect("start_sec f64");

    let after = &graph[setpts_pos..];
    let gte_marker = "gte(t,";
    let gte_start = after.find(gte_marker).expect("gte marker") + gte_marker.len();
    let gte_end = after[gte_start..].find(')').expect("gte close") + gte_start;
    let en_start: f64 = after[gte_start..gte_end].parse().expect("enable_start");

    let lt_marker = "lt(t,";
    let lt_start = after.find(lt_marker).expect("lt marker") + lt_marker.len();
    let lt_end = after[lt_start..].find(')').expect("lt close") + lt_start;
    let en_end: f64 = after[lt_start..lt_end].parse().expect("enable_end");
    (start_sec, en_start, en_end)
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
        ])
        .arg(mp4)
        .output()
        .expect("run ffprobe");
    assert!(out.status.success());
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn extract_frame_png(mp4: &Path, frame_index: u32, out_png: &Path) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg");
    let vf = format!("select=eq(n\\,{frame_index})");
    let out = Command::new(&ffmpeg.path)
        .args(["-y", "-i"])
        .arg(mp4)
        .args(["-vf", &vf, "-vsync", "0", "-frames:v", "1"])
        .arg(out_png)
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
fn issue_657_particle_fifo_framerates_and_long_form_enable_windows() {
    let ws = TempDir::new("rates");
    let bg = ws.path("bg.png");
    RgbaImage::from_pixel(240, 136, Rgba([24, 32, 48, 255]))
        .save(&bg)
        .unwrap();

    let behind_fifo = Path::new("/tmp/dummy_behind.rgba");
    let front_fifo = Path::new("/tmp/dummy_front.rgba");

    let cases: &[(RationalFps, u32, &str)] = &[
        (RationalFps::FPS_23_976, 24, "24000/1001"),
        (RationalFps::FPS_29_97, 30, "30000/1001"),
        (RationalFps::FPS_59_94, 60, "60000/1001"),
        (RationalFps::from_integer(24), 24, "24"),
        (RationalFps::from_integer(30), 30, "30"),
    ];

    for (rate, int_fps, expected_str) in cases {
        let app = ShitateyaApp::with_in_memory_presets();
        let snap = app
            .create_project(
                "端数FPS粒子".to_string(),
                CanvasSpec {
                    width: 240,
                    height: 136,
                    fps: *int_fps,
                    background_hex: "#182030".to_string(),
                },
                "test",
            )
            .unwrap();
        let pid = snap.document.id;
        let mut tl = app.get_timeline(&pid).unwrap();
        let v1_id = tl
            .tracks
            .iter()
            .find(|t| t.kind == TrackKind::Video)
            .unwrap()
            .id
            .clone();
        tl.tracks
            .iter_mut()
            .find(|t| t.id == v1_id)
            .unwrap()
            .clips
            .push(make_bg_clip(&bg, 2_000));
        tl.particle_layers = vec![
            make_particle_layer(
                "p_bg",
                "奥の雨",
                ParticleKind::Rain,
                ParticleLayerDepth::Behind,
                0,
                2_000,
                "#7dd3fc",
            ),
            make_particle_layer(
                "p_fg",
                "手前の紙吹雪",
                ParticleKind::Confetti,
                ParticleLayerDepth::Front,
                0,
                2_000,
                "#fbbf24",
            ),
        ];
        app.timeline_flows().restore_timeline(tl.clone()).unwrap();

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
            Some("#182030"),
        )
        .unwrap();

        let (behind_rate, front_rate) =
            FfmpegVideoExporter::inspect_particle_fifo_framerates(&plan, behind_fifo, front_fifo);
        assert_eq!(
            behind_rate.as_deref(),
            Some(*expected_str),
            "behind particle framerate mismatch for {expected_str}"
        );
        assert_eq!(
            front_rate.as_deref(),
            Some(*expected_str),
            "front particle framerate mismatch for {expected_str}"
        );
    }

    // Long-form offset test: 1 hour (3_600_000 ms) at 23.976fps (24000/1001).
    let app = ShitateyaApp::with_in_memory_presets();
    let snap = app
        .create_project(
            "長尺23976".to_string(),
            CanvasSpec {
                width: 240,
                height: 136,
                fps: 24,
                background_hex: "#182030".to_string(),
            },
            "test",
        )
        .unwrap();
    let pid = snap.document.id;
    let mut tl = app.get_timeline(&pid).unwrap();
    tl.fps_num = Some(24_000);
    tl.fps_den = Some(1_001);
    let v1_id = tl
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::Video)
        .unwrap()
        .id
        .clone();
    tl.tracks
        .iter_mut()
        .find(|t| t.id == v1_id)
        .unwrap()
        .clips
        .push(make_bg_clip(&bg, 3_605_000));
    tl.particle_layers = vec![make_particle_layer(
        "p_fg_1h",
        "1時間後の紙吹雪",
        ParticleKind::Confetti,
        ParticleLayerDepth::Front,
        3_600_000,
        5_000,
        "#fbbf24",
    )];
    let spec = VideoExportSpec {
        output_path: ws.path("unused_1h.mp4").to_string_lossy().into_owned(),
        width: 240,
        height: 136,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let rate = RationalFps::FPS_23_976;
    let plan = TimelineRenderPlan::from_sequence_in_range_rational(
        &tl,
        &spec,
        Some(rate),
        None,
        None,
        Some("#182030"),
    )
    .unwrap();
    let graph = plan.build_video_filter_complex_with_overlays(&[], &[], None, None, Some(1), None);
    let (start_sec, _en_start, en_end) = parse_enable_bounds(&graph, "particles_front");
    let expected_start_frame = rate.time_ms_to_frame(3_600_000);
    let expected_rational_start = expected_start_frame as f64 / rate.as_f64();
    let legacy_int_start_frame = (3_600_000u64 * 24) / 1000;
    let wrong_legacy_start = legacy_int_start_frame as f64 / rate.as_f64();
    assert!(
        (start_sec - expected_rational_start).abs() < 1e-4,
        "expected rational start_sec={expected_rational_start:.6}, got {start_sec:.6}"
    );
    assert!(
        (start_sec - 3_600.0).abs() < 0.05,
        "1-hour particle overlay must start at ~3600.0s, got {start_sec:.6}"
    );
    assert!(
        (wrong_legacy_start - start_sec).abs() > 3.5,
        "must eliminate ~3.6s drift vs legacy integer-frame span ({wrong_legacy_start:.6} vs {start_sec:.6})"
    );
    let expected_end_frame = expected_start_frame + rate.duration_ms_to_frame_count(5_000);
    let expected_rational_end = (expected_end_frame as f64 - 0.5) / rate.as_f64();
    assert!(
        (en_end - expected_rational_end).abs() < 1e-4,
        "expected rational enable_end={expected_rational_end:.6}, got {en_end:.6}"
    );
}

#[test]
fn issue_657_real_mp4_export_23976_matches_preview_near_end() {
    let ws = TempDir::new("mp4_23976");
    let bg = ws.path("bg.png");
    RgbaImage::from_pixel(240, 136, Rgba([20, 28, 42, 255]))
        .save(&bg)
        .unwrap();

    let app = ShitateyaApp::with_in_memory_presets();
    let snap = app
        .create_project(
            "実MP4_23976".to_string(),
            CanvasSpec {
                width: 240,
                height: 136,
                fps: 24,
                background_hex: "#141c2a".to_string(),
            },
            "test",
        )
        .unwrap();
    let pid = snap.document.id;
    let mut tl = app.get_timeline(&pid).unwrap();
    tl.fps_num = Some(24_000);
    tl.fps_den = Some(1_001);
    let v1_id = tl
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::Video)
        .unwrap()
        .id
        .clone();
    tl.tracks
        .iter_mut()
        .find(|t| t.id == v1_id)
        .unwrap()
        .clips
        .push(make_bg_clip(&bg, 1_500));
    tl.particle_layers = vec![
        make_particle_layer(
            "p_bg",
            "奥の雨",
            ParticleKind::Rain,
            ParticleLayerDepth::Behind,
            0,
            1_500,
            "#7dd3fc",
        ),
        make_particle_layer(
            "p_fg",
            "手前の紙吹雪",
            ParticleKind::Confetti,
            ParticleLayerDepth::Front,
            0,
            1_500,
            "#fbbf24",
        ),
    ];
    app.timeline_flows().restore_timeline(tl).unwrap();

    let mp4 = ws.path("out_23976.mp4");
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
        .expect("export 23.976 mp4");
    assert!(outcome.executed_ffmpeg);
    assert_eq!(probe_stream_r_frame_rate(&mp4), "24000/1001");

    // Compare mid (frame 12 = 500ms) and near-end (frame 33 = ~1376ms) frames against preview PNG.
    for (fr, ms) in [(12u32, 500u32), (33u32, 1_376u32)] {
        let preview_png = ws.path(&format!("preview_{fr}.png"));
        let preview = app
            .render_timeline_frame(&pid, ms, Some(240))
            .expect("render preview");
        fs::write(&preview_png, &preview.bytes).unwrap();
        let preview_img = image::load_from_memory(&preview.bytes).unwrap().to_rgba8();
        let mp4_img = extract_frame_png(&mp4, fr, &ws.path(&format!("mp4_{fr}.png")));
        let psnr = psnr_db(&preview_img, &mp4_img);
        if let Ok(dump_dir) = std::env::var("SHITATEYA_DUMP_657_DIR") {
            let dir = PathBuf::from(dump_dir);
            let _ = fs::create_dir_all(&dir);
            let _ = fs::write(dir.join(format!("preview_{fr}.png")), &preview.bytes);
            let _ = fs::copy(
                ws.path(&format!("mp4_{fr}.png")),
                dir.join(format!("mp4_{fr}.png")),
            );
        }
        println!("FRAME_{fr}_PSNR={psnr:.2}dB");
        assert!(
            psnr >= 30.0,
            "23.976fps particle frame {fr} preview vs MP4 PSNR too low: {psnr:.2} dB"
        );
    }
}
