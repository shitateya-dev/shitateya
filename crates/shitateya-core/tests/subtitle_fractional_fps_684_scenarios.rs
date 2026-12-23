//! 利用者シナリオ: 端数付きフレームレート作品でのカラオケ・タイプライター字幕タイミング一致（Issue #684）
//!
//! 正本: `docs/system/scenarios/subtitle-fractional-fps-684.md`
//! 検証項目:
//! 1. `23.976fps` / `29.97fps` / `59.94fps` でアニメーション字幕の総コマ数・各コマ時刻が
//!    `RationalFps` 基準と厳密一致し、整数 `24/30/60fps` では従来式と完全一致する。
//! 2. 長尺字幕区間（600 秒）で、整数 `24.0` 基準による約 `600ms`（約 `14 コマ`）のずれが解消される。
//! 3. `23.976fps` の実 FFmpeg 書き出し MP4（カラオケ Sweep＋タイプライター）と確認 PNG を
//!    中間・末尾付近で比較し、色塗り位置・出現文字数にずれがないこと。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::adapters::FfmpegVideoExporter;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, EncoderSpeed,
    ExportQuality, KaraokeMode, KaraokeSubtitleSpec, RationalFps, SubtitleAnimation, SubtitleCue,
    SubtitlePosition, SubtitleStyle, TimelineClip, VideoEncodingSettings, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir(PathBuf);
impl TempDir {
    fn new(label: &str) -> Self {
        let id = SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_subtitle_fps_684_{label}_{}_{}",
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

fn make_karaoke_sweep_cue(id: &str, start_ms: u32, end_ms: u32) -> SubtitleCue {
    SubtitleCue {
        id: id.to_string(),
        start_ms,
        end_ms,
        text: "あいうえおか".to_string(),
        style: SubtitleStyle {
            font_family: "Sans".to_string(),
            font_size: 40,
            font_weight: 700,
            color_hex: "#ffffff".to_string(),
            outline_color_hex: "#000000".to_string(),
            outline_width: 2.0,
            background_hex: "#000000".to_string(),
            background_opacity: 0.0,
            position: SubtitlePosition::Center,
            offset_x: 0.0,
            offset_y: 0.0,
            letter_spacing: 2.0,
            animation: SubtitleAnimation::None,
            typewriter_reveal_ms: None,
        },
        karaoke: Some(KaraokeSubtitleSpec {
            karaoke_mode: KaraokeMode::Sweep,
            active_highlight_color: "#fbbf24".to_string(),
            passed_color: "#fbbf24".to_string(),
            ..Default::default()
        }),
    }
}

fn make_typewriter_cue(
    id: &str,
    start_ms: u32,
    end_ms: u32,
    text: &str,
    reveal_ms: u32,
) -> SubtitleCue {
    SubtitleCue {
        id: id.to_string(),
        start_ms,
        end_ms,
        text: text.to_string(),
        style: SubtitleStyle {
            font_family: "Sans".to_string(),
            font_size: 40,
            font_weight: 700,
            color_hex: "#ffffff".to_string(),
            outline_color_hex: "#000000".to_string(),
            outline_width: 2.0,
            background_hex: "#000000".to_string(),
            background_opacity: 0.0,
            position: SubtitlePosition::Center,
            offset_x: 0.0,
            offset_y: 0.0,
            letter_spacing: 2.0,
            animation: SubtitleAnimation::Typewriter,
            typewriter_reveal_ms: Some(reveal_ms),
        },
        karaoke: None,
    }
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
    assert!(out.status.success());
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

#[cfg(unix)]
#[test]
fn issue_684_animated_subtitle_rational_timing_and_long_form_zero_drift() {
    // Integer fps exact backward compatibility (dur_ms=0 guard included).
    for int_fps in [24u32, 30, 60] {
        let rate = RationalFps::from_integer(int_fps);
        assert!(FfmpegVideoExporter::inspect_animated_subtitle_frame_count(0, rate) >= 2);
        for dur_ms in [1u32, 500, 1_500, 12_345] {
            let actual = FfmpegVideoExporter::inspect_animated_subtitle_frame_count(dur_ms, rate);
            let legacy = ((f64::from(dur_ms) * f64::from(int_fps)) / 1_000.0)
                .ceil()
                .max(1.0) as u32
                + 1;
            assert_eq!(
                actual, legacy,
                "integer fps {int_fps} dur {dur_ms} frame_count mismatch"
            );
        }
        for fr in [0u32, 1, 12, 33, 240] {
            let actual =
                FfmpegVideoExporter::inspect_animated_subtitle_timeline_ms(1_000, fr, rate);
            let legacy = 1_000u32
                .saturating_add(((f64::from(fr) * 1_000.0) / f64::from(int_fps)).round() as u32);
            assert_eq!(
                actual, legacy,
                "integer fps {int_fps} frame {fr} timeline_ms mismatch"
            );
        }
    }

    // Fractional fps exact match with RationalFps::frame_to_time_ms.
    for rate in [
        RationalFps::FPS_23_976,
        RationalFps::FPS_29_97,
        RationalFps::FPS_59_94,
    ] {
        for fr in [0u32, 18, 62, 1_001, 10_000] {
            let actual = FfmpegVideoExporter::inspect_animated_subtitle_timeline_ms(500, fr, rate);
            let expected = 500u32.saturating_add(rate.frame_to_time_ms(u64::from(fr)));
            assert_eq!(actual, expected);
        }
    }

    // Long-form cue (600s = 10 min) on 23.976fps vs legacy 24.0fps.
    let dur_600s = 600_000u32;
    let rational_frames = FfmpegVideoExporter::inspect_animated_subtitle_frame_count(
        dur_600s,
        RationalFps::FPS_23_976,
    );
    let legacy_frames = ((f64::from(dur_600s) * 24.0) / 1_000.0).ceil() as u32 + 1;
    let frame_diff = legacy_frames.saturating_sub(rational_frames);
    let check_frame = 14_385u32;
    let rational_ms = FfmpegVideoExporter::inspect_animated_subtitle_timeline_ms(
        0,
        check_frame,
        RationalFps::FPS_23_976,
    );
    let legacy_ms = ((f64::from(check_frame) * 1_000.0) / 24.0).round() as u32;
    let ms_diff = rational_ms.saturating_sub(legacy_ms);
    println!(
        "LONG_600S_FRAMES_RATIONAL={rational_frames} LEGACY={legacy_frames} FRAME_DIFF={frame_diff} MS_DIFF={ms_diff}"
    );
    assert!(
        (12..=16).contains(&frame_diff),
        "expected ~14 frame diff at 600s, got {frame_diff}"
    );
    assert!(
        (580..=620).contains(&ms_diff),
        "expected ~600ms drift at 600s, got {ms_diff}ms"
    );
}

#[test]
fn issue_684_karaoke_sweep_and_typewriter_23976_mp4_matches_preview_frames() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("skipping real FFmpeg export test: ffmpeg unavailable");
        return;
    }

    let ws = TempDir::new("export_23976");
    let bg = ws.path("bg.png");
    RgbaImage::from_pixel(320, 180, Rgba([22, 32, 56, 255]))
        .save(&bg)
        .unwrap();

    let app = ShitateyaApp::with_in_memory_presets();
    let snap = app
        .create_project(
            "端数FPS字幕".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 24,
                background_hex: "#162038".to_string(),
            },
            "test",
        )
        .unwrap();
    let pid = snap.document.id;
    app.add_timeline_clip(
        &pid,
        "v1",
        make_bg_clip(&bg, 3_000),
        ClipPlacementMode::Exact,
        "test",
    )
    .unwrap();
    app.upsert_subtitle_cue(
        &pid,
        "sub_1",
        make_karaoke_sweep_cue("cue_sweep", 0, 1_500),
        "test",
    )
    .unwrap();
    app.upsert_subtitle_cue(
        &pid,
        "sub_1",
        make_typewriter_cue("cue_typewriter", 1_500, 3_000, "春の新作", 1_200),
        "test",
    )
    .unwrap();

    let mut tl = app.get_timeline(&pid).unwrap();
    tl.fps_num = Some(24_000);
    tl.fps_den = Some(1_001);
    app.timeline_flows().restore_timeline(tl).unwrap();

    let mp4 = ws.path("subtitle_23976.mp4");
    let spec = VideoExportSpec {
        output_path: mp4.to_string_lossy().into_owned(),
        width: 320,
        height: 180,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: true,
    };
    let enc = VideoEncodingSettings {
        quality: ExportQuality::Draft,
        crf: Some(16),
        encoder_preset: Some(EncoderSpeed::Ultrafast),
        ..Default::default()
    };
    let outcome = app
        .export_video_with_encoding(&pid, &spec, &enc)
        .expect("export 23.976 subtitle mp4");
    assert!(outcome.executed_ffmpeg);
    assert_eq!(probe_stream_r_frame_rate(&mp4), "24000/1001");

    let rate = RationalFps::FPS_23_976;
    for (fr, label) in [(18u32, "karaoke"), (62u32, "typewriter")] {
        let ms = rate.frame_to_time_ms(u64::from(fr));
        let preview = app
            .render_timeline_frame(&pid, ms, Some(320))
            .expect("render preview");
        let preview_img = image::load_from_memory(&preview.bytes).unwrap().to_rgba8();
        let mp4_png = ws.path(&format!("mp4_{fr}.png"));
        let mp4_img = extract_frame_png(&mp4, fr, &mp4_png);
        let psnr = psnr_db(&preview_img, &mp4_img);
        if let Ok(dump_dir) = std::env::var("SHITATEYA_DUMP_684_DIR") {
            let dir = PathBuf::from(dump_dir);
            let _ = fs::create_dir_all(&dir);
            let _ = fs::write(dir.join(format!("preview_{fr}.png")), &preview.bytes);
            let _ = fs::copy(&mp4_png, dir.join(format!("mp4_{fr}.png")));
        }
        println!("SUBTITLE_{label}_FRAME_{fr}_MS={ms}_PSNR={psnr:.2}dB");
        assert!(
            psnr >= 30.0,
            "23.976fps {label} frame {fr} ({ms}ms) preview vs MP4 PSNR too low: {psnr:.2} dB"
        );
    }
}
