//! 利用者シナリオ: 端数付きフレームレート作品での型抜き（トラックマット）・滑らかな拡大縮小タイミング一致（Issue #672）
//!
//! 正本: `docs/system/scenarios/track-matte-fractional-fps-672.md`
//! 検証項目:
//! 1. `23.976fps` / `29.97fps` / `59.94fps` で動画デコーダの CFR リタイムフィルタが
//!    整数丸め（`24` / `30` / `60`）ではなく有理数レート（`24000/1001` 等）と一致し、
//!    整数 `24fps` / `30fps` では後方互換を保つ。
//! 2. 長尺オフセット区間（1 時間地点 `3_600_000ms`）で開始コマ・有効区間・経過時刻が
//!    `RationalFps`（`24000/1001`）基準で算出され、整数 `24.0` 基準による約 `3.6 秒`（約 `86 コマ`）のずれが起きない。
//! 3. `23.976fps` の実 FFmpeg 書き出し MP4（移動アルファマット＋滑らかな拡大縮小）と
//!    確認 PNG を中間・末尾付近で比較し、型抜きの形・位置・倍率のずれや早期消失がない。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::adapters::build_video_decoder_retime_filter;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTrackMatteSpec, ClipTransform,
    EasingKind, EncoderSpeed, ExportQuality, KeyframeProperty, KeyframeSpec, RationalFps,
    TimelineClip, TimelineRenderPlan, TimelineSequence, TrackKind, TrackMatteMode,
    VideoEncodingSettings, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir(PathBuf);
impl TempDir {
    fn new(label: &str) -> Self {
        let id = SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_matte_fps_672_{label}_{}_{}",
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

fn make_clip(id: &str, name: &str, path: &Path, start_ms: u32, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: path.to_string_lossy().into_owned(),
        start_ms,
        duration_ms,
        source_in_ms: 0,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        muted: true,
        fade_in_ms: 0,
        fade_out_ms: 0,
        fit_mode: None,
    }
}

fn write_bg_png(path: &Path, w: u32, h: u32) {
    RgbaImage::from_pixel(w, h, Rgba([18, 26, 52, 255]))
        .save(path)
        .expect("save bg");
}

fn write_fill_png(path: &Path, w: u32, h: u32) {
    let mut img = RgbaImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let sx = (x / 12) % 2 == 0;
            let sy = (y / 12) % 2 == 0;
            let px = if y < h / 2 {
                if sx ^ sy {
                    Rgba([244, 178, 56, 255])
                } else {
                    Rgba([208, 120, 38, 255])
                }
            } else if sx ^ sy {
                Rgba([62, 206, 128, 255])
            } else {
                Rgba([38, 146, 198, 255])
            };
            img.put_pixel(x, y, px);
        }
    }
    img.save(path).expect("save fill");
}

/// 透過背景に純マゼンタで太字「T」形のアルファマットを描く（非露出確認兼用）。
fn write_matte_t_png(path: &Path, w: u32, h: u32) {
    let mut img = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
    let bar_y0 = h / 4;
    let bar_y1 = bar_y0 + h / 6;
    let bar_x0 = w / 4;
    let bar_x1 = w * 3 / 4;
    let stem_x0 = w * 5 / 12;
    let stem_x1 = w * 7 / 12;
    let stem_y1 = h * 4 / 5;
    for y in 0..h {
        for x in 0..w {
            let in_bar = x >= bar_x0 && x < bar_x1 && y >= bar_y0 && y < bar_y1;
            let in_stem = x >= stem_x0 && x < stem_x1 && y >= bar_y0 && y < stem_y1;
            if in_bar || in_stem {
                img.put_pixel(x, y, Rgba([255, 0, 220, 255]));
            }
        }
    }
    img.save(path).expect("save matte");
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

fn count_magenta_pixels(img: &RgbaImage) -> usize {
    img.pixels()
        .filter(|px| px.0[0] > 200 && px.0[1] < 45 && px.0[2] > 160)
        .count()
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
fn issue_672_decoder_retime_filter_and_long_form_rational_timing() {
    let ws = TempDir::new("rates");
    let bg = ws.path("bg.png");
    let fill = ws.path("fill.png");
    let matte = ws.path("matte.png");
    write_bg_png(&bg, 240, 136);
    write_fill_png(&fill, 240, 136);
    write_matte_t_png(&matte, 240, 136);

    // Scenario 1: Exact rational fps in decoder retime filter (frames & ms variants) + int compat.
    let cases: &[(RationalFps, u32, &str)] = &[
        (RationalFps::FPS_23_976, 24, "fps=24000/1001:"),
        (RationalFps::FPS_29_97, 30, "fps=30000/1001:"),
        (RationalFps::FPS_59_94, 60, "fps=60000/1001:"),
        (RationalFps::from_integer(24), 24, "fps=24:"),
        (RationalFps::from_integer(30), 30, "fps=30:"),
    ];
    for (rate, int_fps, expected_token) in cases {
        let app = ShitateyaApp::with_in_memory_presets();
        let snap = app
            .create_project(
                "端数FPS型抜き".to_string(),
                CanvasSpec {
                    width: 240,
                    height: 136,
                    fps: *int_fps,
                    background_hex: "#121a34".to_string(),
                },
                "test",
            )
            .unwrap();
        let pid = snap.document.id;
        app.add_timeline_clip(
            &pid,
            "v1",
            make_clip("clip_bg", "背景", &bg, 0, 2_000),
            ClipPlacementMode::Exact,
            "test",
        )
        .unwrap();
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
            Some("#121a34"),
        )
        .unwrap();

        let ms_layer = plan.video_layers[0].clone();
        let ms_vf = build_video_decoder_retime_filter(&ms_layer, *rate, 48);
        assert!(
            ms_vf.contains(expected_token),
            "ms-based decoder retime filter missing {expected_token}: {ms_vf}"
        );

        let mut frame_layer = plan.video_layers[0].clone();
        frame_layer.duration_frames = Some(48);
        let frame_vf = build_video_decoder_retime_filter(&frame_layer, *rate, 48);
        assert!(
            frame_vf.contains(expected_token),
            "frame-based decoder retime filter missing {expected_token}: {frame_vf}"
        );
    }

    // Scenario 2: Long-form offset at 1 hour (3_600_000 ms) on 23.976fps (24000/1001).
    let rate = RationalFps::FPS_23_976;
    let one_hour_ms = 3_600_000u32;
    let rational_start_frame = rate.time_ms_to_frame(one_hour_ms);
    let legacy_int_start_frame = TimelineSequence::frame_index_for_time_ms(one_hour_ms, 24);
    let frame_drift = legacy_int_start_frame.saturating_sub(rational_start_frame);
    let rational_elapsed_ms = (rational_start_frame as f64) * 1_000.0 / rate.as_f64();
    let legacy_elapsed_ms = (rational_start_frame as f64) * 1_000.0 / 24.0;
    let drift_ms = rational_elapsed_ms - legacy_elapsed_ms;
    println!(
        "LONG_FORM_1H_START_FRAME_RATIONAL={rational_start_frame} LEGACY={legacy_int_start_frame} FRAME_DRIFT={frame_drift} ELAPSED_DRIFT_MS={drift_ms:.1}"
    );
    assert!(
        (80..=92).contains(&frame_drift),
        "expected ~86 frame drift at 1 hour, got {frame_drift}"
    );
    assert!(
        (3_500.0..=3_700.0).contains(&drift_ms),
        "expected ~3.6s elapsed drift at 1 hour, got {drift_ms:.1}ms"
    );

    let app = ShitateyaApp::with_in_memory_presets();
    let snap = app
        .create_project(
            "長尺型抜き23976".to_string(),
            CanvasSpec {
                width: 240,
                height: 136,
                fps: 24,
                background_hex: "#121a34".to_string(),
            },
            "test",
        )
        .unwrap();
    let pid = snap.document.id;
    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip("clip_bg", "背景", &bg, one_hour_ms, 2_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .unwrap();
    let mut tl = app.get_timeline(&pid).unwrap();
    tl.fps_num = Some(24_000);
    tl.fps_den = Some(1_001);
    tl.tracks[0].clips[0].duration_frames = Some(48);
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
        Some("#121a34"),
    )
    .unwrap();
    let (sf, ef) = plan.video_layers[0]
        .effective_frame_range_rational(rate)
        .expect("rational range");
    let (legacy_sf, _legacy_ef) = plan.video_layers[0]
        .effective_frame_range(24)
        .expect("legacy range");
    assert_eq!(legacy_sf.saturating_sub(sf), 86);
    assert!(rate.frame_to_time_ms(sf).abs_diff(one_hour_ms) <= 45);
    assert!(rate.frame_to_time_ms(ef).abs_diff(one_hour_ms + 2_000) <= 45);
}

#[test]
fn issue_672_track_matte_smooth_zoom_23976_mp4_matches_preview_frames() {
    let ws = TempDir::new("export_23976");
    let bg = ws.path("bg.png");
    let fill = ws.path("fill.png");
    let matte = ws.path("matte.png");
    write_bg_png(&bg, 240, 136);
    write_fill_png(&fill, 240, 136);
    write_matte_t_png(&matte, 240, 136);

    let app = ShitateyaApp::with_in_memory_presets();
    let snap = app
        .create_project(
            "型抜き端数FPS書き出し".to_string(),
            CanvasSpec {
                width: 240,
                height: 136,
                fps: 24,
                background_hex: "#121a34".to_string(),
            },
            "test",
        )
        .unwrap();
    let pid = snap.document.id;
    app.add_timeline_track(
        &pid,
        "v3".to_string(),
        "Video 3 (Matte)".to_string(),
        TrackKind::Video,
        "test",
    )
    .unwrap();

    let duration_ms = 1_500u32;
    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip("clip_bg", "背景", &bg, 0, duration_ms),
        ClipPlacementMode::Exact,
        "test",
    )
    .unwrap();

    let mut fill_clip = make_clip("clip_fill", "中身映像", &fill, 0, duration_ms);
    fill_clip.keyframes = vec![
        KeyframeSpec {
            id: "kf_zoom_0".to_string(),
            time_ms: 0,
            property: KeyframeProperty::Zoom,
            value: 1.0,
            easing: EasingKind::Linear,
        },
        KeyframeSpec {
            id: "kf_zoom_1".to_string(),
            time_ms: duration_ms,
            property: KeyframeProperty::Zoom,
            value: 1.35,
            easing: EasingKind::Linear,
        },
    ];
    app.add_timeline_clip(&pid, "v2", fill_clip, ClipPlacementMode::Exact, "test")
        .unwrap();

    let mut matte_clip = make_clip("clip_matte", "動く型抜き", &matte, 0, duration_ms);
    matte_clip.keyframes = vec![
        KeyframeSpec {
            id: "kf_pan_0".to_string(),
            time_ms: 0,
            property: KeyframeProperty::PanX,
            value: -0.25,
            easing: EasingKind::Linear,
        },
        KeyframeSpec {
            id: "kf_pan_1".to_string(),
            time_ms: duration_ms,
            property: KeyframeProperty::PanX,
            value: 0.25,
            easing: EasingKind::Linear,
        },
    ];
    app.add_timeline_clip(&pid, "v3", matte_clip, ClipPlacementMode::Exact, "test")
        .unwrap();

    app.set_clip_track_matte(
        &pid,
        "clip_fill",
        Some(ClipTrackMatteSpec {
            matte_clip_id: "clip_matte".to_string(),
            mode: TrackMatteMode::Alpha,
            hide_matte_source: true,
            feather_px: 0.0,
            enabled: true,
        }),
        "test",
    )
    .unwrap();

    let mut tl = app.get_timeline(&pid).unwrap();
    tl.fps_num = Some(24_000);
    tl.fps_den = Some(1_001);
    app.timeline_flows().restore_timeline(tl).unwrap();

    let mp4 = ws.path("matte_23976.mp4");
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
        .expect("export 23.976 matte mp4");
    assert!(outcome.executed_ffmpeg);
    assert_eq!(probe_stream_r_frame_rate(&mp4), "24000/1001");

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
        let magenta_leaks = count_magenta_pixels(&mp4_img);
        if let Ok(dump_dir) = std::env::var("SHITATEYA_DUMP_672_DIR") {
            let dir = PathBuf::from(dump_dir);
            let _ = fs::create_dir_all(&dir);
            let _ = fs::write(dir.join(format!("preview_{fr}.png")), &preview.bytes);
            let _ = fs::copy(&mp4_png, dir.join(format!("mp4_{fr}.png")));
        }
        println!("FRAME_{fr}_MS={ms}_PSNR={psnr:.2}dB_MAGENTA_LEAKS={magenta_leaks}");
        assert_eq!(
            magenta_leaks, 0,
            "matte source magenta must not leak on frame {fr}"
        );
        assert!(
            psnr >= 30.0,
            "23.976fps track matte frame {fr} ({ms}ms) preview vs MP4 PSNR too low: {psnr:.2} dB"
        );
    }
}
