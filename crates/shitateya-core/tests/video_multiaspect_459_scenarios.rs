//! 利用者シナリオ: 横長（16:9）タイムライン作品から元の編集を壊さずに
//! 縦長（9:16 ぼかし背景フィット）・正方形（1:1 自動クロップ）・横長（16:9）へ
//! 自動リフレーム＋字幕安全圏自動再配置して実 MP4 を一括書き出しする（Issue #459）。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use image::{Rgb, RgbImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    build_reframed_sequence_for_variant, estimate_line_width_px, subtitle_scale,
    tokenize_subtitle_for_karaoke, AudioMixPreset, ClipColorAdjustment, ClipPlacementMode,
    ClipTransform, EncoderSpeed, ExportQuality, KaraokeMode, KaraokeSubtitleSpec,
    SubtitleAnimation, SubtitleCue, SubtitlePosition, SubtitleStyle, TimelineClip,
    VideoAspectReframeMode, VideoEncodingSettings, VideoVariantTargetSpec, BLUR_FILL_TRACK_ID,
    SUBTITLE_SAFE_WIDTH_RATIO,
};

static DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_video_multiaspect_459_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("create scratch dir");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn ffmpeg_and_ffprobe_available() -> bool {
    let ffmpeg_ok = Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success());
    let ffprobe_ok = Command::new("ffprobe")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success());
    ffmpeg_ok && ffprobe_ok
}

fn run_ffmpeg(args: &[&str]) {
    let out = Command::new("ffmpeg")
        .args(["-y", "-hide_banner", "-loglevel", "error"])
        .args(args)
        .output()
        .expect("ffmpeg executes");
    assert!(
        out.status.success(),
        "ffmpeg {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// Generates a vivid 16:9 (960×540 -> scaled crisply) test video with strong color & edges.
fn generate_vivid_landscape_video(path: &Path, duration_sec: f64) {
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!("testsrc2=size=960x540:rate=30:duration={duration_sec:.3}"),
        "-f",
        "lavfi",
        "-i",
        &format!(
            "aevalsrc=exprs=0.18*sin(2*PI*440*t)|0.18*sin(2*PI*440*t):s=48000:d={duration_sec:.3}"
        ),
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-shortest",
        path.to_str().expect("utf8"),
    ]);
}

/// Generates a vivid 16:9 photo with bright warm gradient + crisp geometric checkerboard accents.
fn generate_vivid_landscape_photo(path: &Path) {
    let w = 1280u32;
    let h = 720u32;
    let mut img = RgbImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let fx = x as f32 / w as f32;
            let fy = y as f32 / h as f32;
            let stripe = if ((x / 64) + (y / 64)) % 2 == 0 {
                35i16
            } else {
                -20i16
            };
            let r = (180.0 + 60.0 * fx + stripe as f32).clamp(40.0, 255.0) as u8;
            let g = (110.0 + 95.0 * (1.0 - fy) + stripe as f32).clamp(40.0, 255.0) as u8;
            let b = (90.0 + 130.0 * fy).clamp(40.0, 255.0) as u8;
            img.put_pixel(x, y, Rgb([r, g, b]));
        }
    }
    img.save(path).expect("save vivid photo");
}

fn generate_sine_wav(path: &Path, freq_hz: u32, duration_sec: f64) {
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!(
            "aevalsrc=exprs=0.15*sin(2*PI*{freq_hz}*t)|0.15*sin(2*PI*{freq_hz}*t):s=48000:d={duration_sec:.3}"
        ),
        "-c:a",
        "pcm_s16le",
        path.to_str().expect("utf8"),
    ]);
}

#[derive(Debug)]
struct ProbedVideoSummary {
    width: u32,
    height: u32,
    video_codec: String,
    audio_codec: Option<String>,
    duration_sec: f64,
}

fn ffprobe_summary(media: &Path) -> ProbedVideoSummary {
    let out = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_name,width,height:format=duration",
            "-of",
            "json",
            media.to_str().expect("utf8"),
        ])
        .output()
        .expect("ffprobe executes");
    assert!(
        out.status.success(),
        "ffprobe failed for {}: {}",
        media.display(),
        String::from_utf8_lossy(&out.stderr)
    );
    let parsed: serde_json::Value =
        serde_json::from_slice(&out.stdout).expect("valid ffprobe json");
    let streams = parsed["streams"].as_array().expect("streams array");
    let v_stream = streams
        .iter()
        .find(|s| s["codec_type"].as_str() == Some("video"))
        .expect("video stream exists");
    let a_stream = streams
        .iter()
        .find(|s| s["codec_type"].as_str() == Some("audio"));

    ProbedVideoSummary {
        width: v_stream["width"].as_u64().expect("width") as u32,
        height: v_stream["height"].as_u64().expect("height") as u32,
        video_codec: v_stream["codec_name"]
            .as_str()
            .unwrap_or_default()
            .to_string(),
        audio_codec: a_stream
            .and_then(|s| s["codec_name"].as_str())
            .map(str::to_string),
        duration_sec: parsed["format"]["duration"]
            .as_str()
            .and_then(|d| d.parse::<f64>().ok())
            .unwrap_or(0.0),
    }
}

fn decode_video_frame_rgb(media: &Path, time_sec: f64, tmp_png: &Path) -> RgbImage {
    run_ffmpeg(&[
        "-ss",
        &format!("{time_sec:.3}"),
        "-i",
        media.to_str().expect("utf8"),
        "-frames:v",
        "1",
        tmp_png.to_str().expect("utf8"),
    ]);
    image::open(tmp_png)
        .expect("decode extracted png")
        .to_rgb8()
}

fn mean_luma_region(img: &RgbImage, x0: u32, y0: u32, x1: u32, y1: u32) -> f64 {
    let mut sum = 0.0_f64;
    let mut count = 0u64;
    for y in y0.min(img.height())..y1.min(img.height()) {
        for x in x0.min(img.width())..x1.min(img.width()) {
            let Rgb([r, g, b]) = *img.get_pixel(x, y);
            sum += 0.2126 * f64::from(r) + 0.7152 * f64::from(g) + 0.0722 * f64::from(b);
            count += 1;
        }
    }
    if count == 0 {
        0.0
    } else {
        sum / count as f64
    }
}

fn mean_horizontal_gradient_region(img: &RgbImage, x0: u32, y0: u32, x1: u32, y1: u32) -> f64 {
    let mut sum = 0.0_f64;
    let mut count = 0u64;
    let max_x = x1.min(img.width().saturating_sub(1));
    let max_y = y1.min(img.height());
    for y in y0.min(max_y)..max_y {
        for x in x0.min(max_x)..max_x {
            let a = img.get_pixel(x, y);
            let b = img.get_pixel(x + 1, y);
            let da = (i32::from(a[0]) - i32::from(b[0])).abs()
                + (i32::from(a[1]) - i32::from(b[1])).abs()
                + (i32::from(a[2]) - i32::from(b[2])).abs();
            sum += f64::from(da) / 3.0;
            count += 1;
        }
    }
    if count == 0 {
        0.0
    } else {
        sum / count as f64
    }
}

#[test]
fn multiaspect_batch_export_preserves_master_and_produces_verified_mp4s() {
    if !ffmpeg_and_ffprobe_available() {
        eprintln!("Skipping multiaspect_batch_export test: ffmpeg/ffprobe unavailable");
        return;
    }

    let ws = ScratchDir::new("batch_deliver");
    let video_src = ws.path("master_clip.mp4");
    let photo_src = ws.path("master_photo.png");
    let bgm_src = ws.path("master_bgm.wav");
    generate_vivid_landscape_video(&video_src, 1.0);
    generate_vivid_landscape_photo(&photo_src);
    generate_sine_wav(&bgm_src, 330, 2.0);

    let app = ShitateyaApp::new();
    let project = app
        .create_project(
            "Issue459 Master".to_string(),
            CanvasSpec {
                width: 1920,
                height: 1080,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "scenario",
        )
        .expect("create 16:9 project");
    let pid = project.document.id.clone();

    let original_subtitle_text = "横長マスタから縦長ショート動画へ自動リフレーム書き出し";
    let original_font_size = 56u32;

    app.add_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "clip_video_1".to_string(),
            name: "Main 16:9 Video".to_string(),
            source_path: video_src.to_string_lossy().to_string(),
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
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add video clip");

    app.add_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "clip_photo_2".to_string(),
            name: "Main 16:9 Photo".to_string(),
            source_path: photo_src.to_string_lossy().to_string(),
            start_ms: 1_000,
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
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add photo clip");

    app.add_timeline_clip(
        &pid,
        "a_bgm",
        TimelineClip {
            id: "clip_bgm".to_string(),
            name: "BGM Track".to_string(),
            source_path: bgm_src.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 2_000,
            source_in_ms: 0,
            transform: ClipTransform::default(),
            adjustment: ClipColorAdjustment::default(),
            transition_in: None,
            keyframes: Vec::new(),
            effects: Vec::new(),
            volume_db: -6.0,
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
        "test",
    )
    .expect("add bgm clip");

    app.upsert_subtitle_cue(
        &pid,
        "sub_1",
        SubtitleCue {
            id: "sub_main".to_string(),
            start_ms: 0,
            end_ms: 2_000,
            text: original_subtitle_text.to_string(),
            style: SubtitleStyle {
                font_family: "Sans".to_string(),
                font_size: original_font_size,
                font_weight: 700,
                color_hex: "#ffffff".to_string(),
                outline_color_hex: "#000000".to_string(),
                outline_width: 3.0,
                background_hex: "#000000".to_string(),
                background_opacity: 0.72,
                position: SubtitlePosition::Bottom,
                offset_x: 0.0,
                offset_y: 0.0,
                letter_spacing: 0.0,
                animation: SubtitleAnimation::None,
                typewriter_reveal_ms: None,
            },
            karaoke: None,
        },
        "test",
    )
    .expect("add Japanese subtitle");

    let master_before = app.get_timeline(&pid).expect("timeline before batch");
    assert_eq!(master_before.width, 1920);
    assert_eq!(master_before.height, 1080);

    let variants = vec![
        VideoVariantTargetSpec {
            id: "youtube_16_9".to_string(),
            label: "YouTube 横長 (16:9)".to_string(),
            width: 1920,
            height: 1080,
            reframe_mode: VideoAspectReframeMode::CoverCrop,
            output_suffix: "16x9".to_string(),
            subtitle_safe_reflow: true,
        },
        VideoVariantTargetSpec {
            id: "shorts_9_16".to_string(),
            label: "ショート / リール / TikTok (9:16)".to_string(),
            width: 1080,
            height: 1920,
            reframe_mode: VideoAspectReframeMode::BlurFill,
            output_suffix: "9x16".to_string(),
            subtitle_safe_reflow: true,
        },
        VideoVariantTargetSpec {
            id: "sns_square_1_1".to_string(),
            label: "SNS 正方形 (1:1)".to_string(),
            width: 1080,
            height: 1080,
            reframe_mode: VideoAspectReframeMode::CoverCrop,
            output_suffix: "1x1".to_string(),
            subtitle_safe_reflow: true,
        },
    ];

    let out_dir = ws.path("deliver_out");
    let encoding = VideoEncodingSettings {
        quality: ExportQuality::Draft,
        encoder_preset: Some(EncoderSpeed::Ultrafast),
        ..VideoEncodingSettings::default()
    };

    let results = app
        .export_timeline_video_variants(
            &pid,
            &out_dir.to_string_lossy(),
            "my-video",
            30,
            AudioMixPreset::FullMix,
            true,
            &variants,
            &encoding,
        )
        .expect("multi-aspect batch export succeeds");

    assert_eq!(results.len(), 3);

    // 1. Original project timeline MUST remain 100% untouched.
    let master_after = app.get_timeline(&pid).expect("timeline after batch");
    assert_eq!(master_after.width, 1920);
    assert_eq!(master_after.height, 1080);
    assert_eq!(master_after.tracks.len(), master_before.tracks.len());
    assert!(
        master_after
            .tracks
            .iter()
            .all(|t| t.id != BLUR_FILL_TRACK_ID),
        "synthetic blur backdrop must never leak into stored timeline"
    );
    let master_sub = &master_after
        .tracks
        .iter()
        .find(|t| t.id == "sub_1")
        .expect("sub_1")
        .subtitle_cues[0];
    assert_eq!(master_sub.style.font_size, original_font_size);
    assert_eq!(master_sub.text, original_subtitle_text);

    // 2. Verify all 3 MP4s via ffprobe + decoded frames (0 black frames across all 3).
    let expected_dims = [(1920u32, 1080u32), (1080, 1920), (1080, 1080)];
    let expected_names = ["my-video_16x9.mp4", "my-video_9x16.mp4", "my-video_1x1.mp4"];

    for (idx, res) in results.iter().enumerate() {
        let out_path = PathBuf::from(&res.output_path);
        assert!(
            out_path.is_file(),
            "output MP4 must exist: {}",
            res.output_path
        );
        assert_eq!(
            out_path.file_name().and_then(|s| s.to_str()),
            Some(expected_names[idx])
        );
        let disk_size = fs::metadata(&out_path).expect("metadata").len();
        assert!(disk_size > 10_000, "exported MP4 too small: {disk_size}");
        assert_eq!(res.file_size_bytes, disk_size);

        let probed = ffprobe_summary(&out_path);
        assert_eq!(
            (probed.width, probed.height),
            expected_dims[idx],
            "ffprobe dimensions mismatch for {}",
            res.variant_id
        );
        assert_eq!(probed.video_codec, "h264");
        assert_eq!(
            probed.audio_codec.as_deref(),
            Some("aac"),
            "valid AAC audio stream required for {}",
            res.variant_id
        );
        assert!(
            (probed.duration_sec - 2.0).abs() <= 0.2,
            "duration mismatch for {}: {:.3}s",
            res.variant_id,
            probed.duration_sec
        );

        // Decode frames from both video segment (0.4s) and photo segment (1.4s): 0 black frames!
        for (sample_idx, &ts) in [0.4_f64, 1.4_f64].iter().enumerate() {
            let png_path = ws.path(&format!("frame_{}_{}.png", res.variant_id, sample_idx));
            let frame = decode_video_frame_rgb(&out_path, ts, &png_path);
            assert_eq!(frame.dimensions(), expected_dims[idx]);
            let luma = mean_luma_region(&frame, 0, 0, frame.width(), frame.height());
            assert!(
                luma > 25.0,
                "black/near-black frame detected in {} at {ts}s (mean luma {luma:.2})",
                res.variant_id
            );
        }
    }

    // 3. Detailed pixel inspection on 1080×1920 BlurFill MP4 (top/bottom blurred fill + safe subtitle).
    let portrait_mp4 = PathBuf::from(&results[1].output_path);
    let portrait_frame_photo =
        decode_video_frame_rgb(&portrait_mp4, 1.4, &ws.path("portrait_photo_frame.png"));
    assert_eq!(portrait_frame_photo.dimensions(), (1080, 1920));

    let top_band_luma = mean_luma_region(&portrait_frame_photo, 20, 20, 1060, 560);
    let bottom_band_luma = mean_luma_region(&portrait_frame_photo, 20, 1340, 1060, 1520);
    let center_grad = mean_horizontal_gradient_region(&portrait_frame_photo, 80, 720, 1000, 1200);
    let top_grad = mean_horizontal_gradient_region(&portrait_frame_photo, 80, 80, 1000, 520);
    assert!(
        top_band_luma > 15.0,
        "9:16 BlurFill top band must be non-black blurred fill, got luma {top_band_luma:.2}"
    );
    assert!(
        bottom_band_luma > 15.0,
        "9:16 BlurFill bottom band must be non-black blurred fill, got luma {bottom_band_luma:.2}"
    );
    assert!(
        center_grad > top_grad,
        "9:16 BlurFill sharp center foreground gradient ({center_grad:.2}) must exceed blurred top band ({top_grad:.2})"
    );

    // 4. Verify Japanese subtitle safe-margin reflow on 1080×1920 (both domain geometry and actual pixels).
    let reframed_9_16 = build_reframed_sequence_for_variant(&master_before, &variants[1]);
    let reflowed_cue = &reframed_9_16
        .tracks
        .iter()
        .find(|t| t.id == "sub_1")
        .expect("sub_1")
        .subtitle_cues[0];
    let scale_9_16 = subtitle_scale(1080, 1920);
    for line in reflowed_cue.text.lines() {
        let est_w = estimate_line_width_px(
            line,
            f64::from(reflowed_cue.style.font_size) * scale_9_16,
            reflowed_cue.style.letter_spacing * scale_9_16,
        );
        assert!(
            est_w <= 1080.0 * SUBTITLE_SAFE_WIDTH_RATIO,
            "reflowed 9:16 subtitle line '{line}' ({est_w:.1}px) exceeded safe width"
        );
    }

    // Export an unsubtitled 9:16 reference at 1.4s and compare pixels with the subtitled MP4
    // to prove rendered Japanese subtitle pixels stay strictly inside horizontal safe margins.
    let nosub_dir = ws.path("deliver_nosub");
    let nosub_results = app
        .export_timeline_video_variants(
            &pid,
            &nosub_dir.to_string_lossy(),
            "my-video-nosub",
            30,
            AudioMixPreset::FullMix,
            false,
            &[variants[1].clone()],
            &encoding,
        )
        .expect("export unsubtitled 9:16 reference");
    let portrait_nosub = decode_video_frame_rgb(
        Path::new(&nosub_results[0].output_path),
        1.4,
        &ws.path("portrait_nosub.png"),
    );

    let mut diff_min_x = u32::MAX;
    let mut diff_max_x = 0u32;
    let mut diff_pixel_count = 0u64;
    for y in 1400..1920 {
        for x in 0..1080 {
            let a = portrait_frame_photo.get_pixel(x, y);
            let b = portrait_nosub.get_pixel(x, y);
            let delta = (i32::from(a[0]) - i32::from(b[0])).abs()
                + (i32::from(a[1]) - i32::from(b[1])).abs()
                + (i32::from(a[2]) - i32::from(b[2])).abs();
            if delta > 45 {
                diff_min_x = diff_min_x.min(x);
                diff_max_x = diff_max_x.max(x);
                diff_pixel_count += 1;
            }
        }
    }
    assert!(
        diff_pixel_count > 500,
        "subtitle pixels must be visibly burned into 9:16 video (found {diff_pixel_count})"
    );
    assert!(
        diff_min_x >= 32 && diff_max_x <= 1080 - 32,
        "9:16 Japanese subtitle pixels [{diff_min_x}..{diff_max_x}] clipped outside horizontal safe margin!"
    );

    // 5. Verify Preview parity via `render_timeline_frame_variant` for 9:16 BlurFill.
    let preview_9_16 = app
        .render_timeline_frame_variant(&pid, 1_400, Some(360), &variants[1])
        .expect("render 9:16 preview variant");
    assert_eq!(preview_9_16.width, 360);
    assert_eq!(preview_9_16.height, 640);
    let preview_img = image::load_from_memory(&preview_9_16.bytes)
        .expect("decode preview png")
        .to_rgb8();
    let preview_top_luma = mean_luma_region(&preview_img, 10, 10, 350, 180);
    assert!(
        preview_top_luma > 15.0,
        "9:16 BlurFill preview top band must also have non-black blurred fill (luma {preview_top_luma:.2})"
    );

    println!(
        "VERIFIED 459: 16:9={}B, 9:16={}B (top_luma={:.1}, bot_luma={:.1}, sub_x={}..{}), 1:1={}B",
        results[0].file_size_bytes,
        results[1].file_size_bytes,
        top_band_luma,
        bottom_band_luma,
        diff_min_x,
        diff_max_x,
        results[2].file_size_bytes,
    );
}

fn generate_dark_slate_landscape_photo(path: &Path) {
    let w = 1280u32;
    let h = 720u32;
    let mut img = RgbImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let fx = x as f32 / w as f32;
            let fy = y as f32 / h as f32;
            let r = (24.0 + 18.0 * fx) as u8;
            let g = (36.0 + 20.0 * (1.0 - fy)) as u8;
            let b = (58.0 + 24.0 * fy) as u8;
            img.put_pixel(x, y, Rgb([r, g, b]));
        }
    }
    img.save(path).expect("save dark slate landscape photo");
}

#[derive(Debug)]
struct SubtitlePixelBounds {
    min_x: u32,
    max_x: u32,
    diff_pixels: u64,
    edge_contact_pixels: u64,
    yellow_highlight_pixels: u64,
    passed_cyan_pixels: u64,
    active_red_pill_pixels: u64,
}

fn inspect_subtitle_pixels_against_ref(
    subtitled: &RgbImage,
    unsubtitled: &RgbImage,
    y_start: u32,
) -> SubtitlePixelBounds {
    assert_eq!(subtitled.dimensions(), unsubtitled.dimensions());
    let (w, h) = subtitled.dimensions();
    let mut min_x = u32::MAX;
    let mut max_x = 0u32;
    let mut diff_pixels = 0u64;
    let mut edge_contact_pixels = 0u64;
    let mut yellow_highlight_pixels = 0u64;
    let mut passed_cyan_pixels = 0u64;
    let mut active_red_pill_pixels = 0u64;

    for y in y_start.min(h)..h {
        for x in 0..w {
            let a = subtitled.get_pixel(x, y);
            let b = unsubtitled.get_pixel(x, y);
            let delta = (i32::from(a[0]) - i32::from(b[0])).abs()
                + (i32::from(a[1]) - i32::from(b[1])).abs()
                + (i32::from(a[2]) - i32::from(b[2])).abs();
            if delta > 35 {
                min_x = min_x.min(x);
                max_x = max_x.max(x);
                diff_pixels += 1;
                if x <= 1 || x + 2 >= w {
                    edge_contact_pixels += 1;
                }
                let [r, g, bl] = a.0;
                // Vivid karaoke yellow highlight (#ffe436)
                if r > 185 && g > 155 && bl < 115 && (i32::from(r) - i32::from(bl)) > 90 {
                    yellow_highlight_pixels += 1;
                }
                // Vivid passed-token cyan (#7ce8ff)
                if bl > 185 && g > 165 && r < 170 && (i32::from(bl) - i32::from(r)) > 45 {
                    passed_cyan_pixels += 1;
                }
                // Vivid active pill crimson (#e12d39)
                if r > 165 && g < 105 && bl < 115 && (i32::from(r) - i32::from(g)) > 75 {
                    active_red_pill_pixels += 1;
                }
            }
        }
    }

    SubtitlePixelBounds {
        min_x,
        max_x,
        diff_pixels,
        edge_contact_pixels,
        yellow_highlight_pixels,
        passed_cyan_pixels,
        active_red_pill_pixels,
    }
}

#[test]
fn multiaspect_batch_export_reflows_karaoke_subtitles_inside_safe_margins_for_all_modes() {
    if !ffmpeg_and_ffprobe_available() {
        eprintln!("Skipping karaoke multiaspect test: ffmpeg/ffprobe unavailable");
        return;
    }

    let ws = ScratchDir::new("karaoke_471");
    let bg_photo = ws.path("dark_slate_16x9.png");
    generate_dark_slate_landscape_photo(&bg_photo);

    let app = ShitateyaApp::new();
    let project = app
        .create_project(
            "Issue471 Karaoke Master".to_string(),
            CanvasSpec {
                width: 1920,
                height: 1080,
                fps: 30,
                background_hex: "#18243a".to_string(),
            },
            "scenario",
        )
        .expect("create 16:9 karaoke project");
    let pid = project.document.id.clone();

    app.add_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "clip_bg".to_string(),
            name: "Background 16:9".to_string(),
            source_path: bg_photo.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 4_800,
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
        "test",
    )
    .expect("add background clip");

    let base_style = SubtitleStyle {
        font_family: "Sans".to_string(),
        font_size: 64,
        font_weight: 800,
        color_hex: "#ffffff".to_string(),
        outline_color_hex: "#0d1321".to_string(),
        outline_width: 3.0,
        background_hex: "#090f1d".to_string(),
        background_opacity: 0.86,
        position: SubtitlePosition::Bottom,
        offset_x: 0.0,
        offset_y: 0.0,
        letter_spacing: 0.0,
        animation: SubtitleAnimation::None,
        typewriter_reveal_ms: None,
    };

    let word_text = "横長マスタから|||縦長ショート動画へ|自動リフレーム|一括書き出しテスト";
    let word_spec = KaraokeSubtitleSpec {
        preset_id: Some("variety".to_string()),
        karaoke_mode: KaraokeMode::Word,
        active_highlight_color: "#ffe436".to_string(),
        active_pill_color: "#e12d39".to_string(),
        active_pill_opacity: 0.92,
        active_scale: 1.08,
        active_glow_color: Some("#ff8c24".to_string()),
        passed_color: "#7ce8ff".to_string(),
        unreached_opacity: 0.62,
        font_weight: 800,
        letter_spacing_em: 0.02,
        box_border_color: Some("#38bdf8".to_string()),
        box_border_radius_px: 6,
        custom_token_weights: Some(vec![1.0, 1.5, 1.0, 1.5]),
    };

    let char_text = "文字単位のカラオケ字幕でも、縦長ショートや正方形の左右端に見切れず表示！";
    let char_spec = KaraokeSubtitleSpec {
        preset_id: Some("pop_char".to_string()),
        karaoke_mode: KaraokeMode::Char,
        active_highlight_color: "#ffe436".to_string(),
        active_pill_color: "#2563eb".to_string(),
        active_pill_opacity: 0.88,
        active_scale: 1.06,
        active_glow_color: None,
        passed_color: "#7ce8ff".to_string(),
        unreached_opacity: 0.58,
        font_weight: 800,
        letter_spacing_em: 0.0,
        box_border_color: Some("#38bdf8".to_string()),
        box_border_radius_px: 5,
        custom_token_weights: None,
    };

    let sweep_text = "スイープ演出のカラオケ字幕も複数行へ自然に折り返して左から右へ滑らかに進む";
    let sweep_spec = KaraokeSubtitleSpec {
        preset_id: Some("mv_karaoke".to_string()),
        karaoke_mode: KaraokeMode::Sweep,
        active_highlight_color: "#ffe436".to_string(),
        active_pill_color: "#311b69".to_string(),
        active_pill_opacity: 0.0,
        active_scale: 1.04,
        active_glow_color: Some("#ff8c24".to_string()),
        passed_color: "#7ce8ff".to_string(),
        unreached_opacity: 0.55,
        font_weight: 800,
        letter_spacing_em: 0.04,
        box_border_color: Some("#38bdf8".to_string()),
        box_border_radius_px: 6,
        custom_token_weights: None,
    };

    // Cue 4: Single oversized pipe-delimited token to verify auto-fit font sizing without breaking tokens
    let oversized_token_text = "超ロング一塊カラオケトークンでも左右に見切れない検証|完了";
    let oversized_word_spec = KaraokeSubtitleSpec {
        preset_id: Some("variety".to_string()),
        karaoke_mode: KaraokeMode::Word,
        active_highlight_color: "#ffe436".to_string(),
        active_pill_color: "#e12d39".to_string(),
        active_pill_opacity: 0.90,
        active_scale: 1.08,
        active_glow_color: None,
        passed_color: "#7ce8ff".to_string(),
        unreached_opacity: 0.62,
        font_weight: 800,
        letter_spacing_em: 0.02,
        box_border_color: Some("#38bdf8".to_string()),
        box_border_radius_px: 6,
        custom_token_weights: Some(vec![3.0, 1.0]),
    };

    for (id, start_ms, end_ms, text, font_size, karaoke) in [
        (
            "cue_word",
            0u32,
            1_200u32,
            word_text,
            64u32,
            word_spec.clone(),
        ),
        ("cue_char", 1_200, 2_400, char_text, 62, char_spec.clone()),
        (
            "cue_sweep",
            2_400,
            3_600,
            sweep_text,
            64,
            sweep_spec.clone(),
        ),
        (
            "cue_oversized",
            3_600,
            4_800,
            oversized_token_text,
            72,
            oversized_word_spec.clone(),
        ),
    ] {
        let mut style = base_style.clone();
        style.font_size = font_size;
        app.upsert_subtitle_cue(
            &pid,
            "sub_1",
            SubtitleCue {
                id: id.to_string(),
                start_ms,
                end_ms,
                text: text.to_string(),
                style,
                karaoke: Some(karaoke),
            },
            "test",
        )
        .expect("upsert karaoke cue");
    }

    let master_before = app.get_timeline(&pid).expect("timeline before batch");

    let variants = vec![
        VideoVariantTargetSpec {
            id: "shorts_540".to_string(),
            label: "ショート 9:16 (540x960)".to_string(),
            width: 540,
            height: 960,
            reframe_mode: VideoAspectReframeMode::BlurFill,
            output_suffix: "9x16_540".to_string(),
            subtitle_safe_reflow: true,
        },
        VideoVariantTargetSpec {
            id: "shorts_1080".to_string(),
            label: "ショート 9:16 (1080x1920)".to_string(),
            width: 1080,
            height: 1920,
            reframe_mode: VideoAspectReframeMode::BlurFill,
            output_suffix: "9x16_1080".to_string(),
            subtitle_safe_reflow: true,
        },
        VideoVariantTargetSpec {
            id: "square_720".to_string(),
            label: "正方形 1:1 (720x720)".to_string(),
            width: 720,
            height: 720,
            reframe_mode: VideoAspectReframeMode::CoverCrop,
            output_suffix: "1x1_720".to_string(),
            subtitle_safe_reflow: true,
        },
    ];

    // 1. Domain invariant verification across all variants before MP4 export:
    //    - Long karaoke cues wrap onto multiple lines.
    //    - Token texts, counts, and timestamps stay intact (preserving `|||`/`|` boundaries & custom weights).
    let orig_sub_cues = &master_before
        .tracks
        .iter()
        .find(|t| t.id == "sub_1")
        .expect("sub_1")
        .subtitle_cues;
    for variant in &variants {
        let reframed = build_reframed_sequence_for_variant(&master_before, variant);
        let reframed_cues = &reframed
            .tracks
            .iter()
            .find(|t| t.id == "sub_1")
            .expect("reframed sub_1")
            .subtitle_cues;
        assert_eq!(reframed_cues.len(), orig_sub_cues.len());
        for (orig, wrapped) in orig_sub_cues.iter().zip(reframed_cues.iter()) {
            let orig_spec = orig.karaoke.as_ref().expect("orig karaoke");
            let wrap_spec = wrapped.karaoke.as_ref().expect("wrapped karaoke");
            assert!(
                wrapped.text.contains('\n'),
                "variant {} cue {} must wrap onto multiple lines, got: '{}'",
                variant.id,
                orig.id,
                wrapped.text
            );
            let orig_tokens = tokenize_subtitle_for_karaoke(
                &orig.text,
                orig_spec.karaoke_mode,
                orig.start_ms,
                orig.end_ms,
                orig_spec.custom_token_weights.as_deref(),
            );
            let wrap_tokens = tokenize_subtitle_for_karaoke(
                &wrapped.text,
                wrap_spec.karaoke_mode,
                wrapped.start_ms,
                wrapped.end_ms,
                wrap_spec.custom_token_weights.as_deref(),
            );
            let orig_pairs: Vec<(&str, u32, u32)> = orig_tokens
                .iter()
                .map(|t| (t.text.as_str(), t.start_ms, t.end_ms))
                .collect();
            let wrap_pairs: Vec<(&str, u32, u32)> = wrap_tokens
                .iter()
                .map(|t| (t.text.as_str(), t.start_ms, t.end_ms))
                .collect();
            assert_eq!(
                wrap_pairs, orig_pairs,
                "variant {} cue {} must preserve exact karaoke token boundaries & timings",
                variant.id, orig.id
            );
            assert_eq!(
                wrap_spec.custom_token_weights, orig_spec.custom_token_weights,
                "variant {} cue {} must preserve custom_token_weights",
                variant.id, orig.id
            );
        }
    }

    // 2. Real MP4 batch export (both subtitled and unsubtitled references).
    let out_dir = ws.path("karaoke_out");
    let nosub_dir = ws.path("karaoke_nosub");
    let encoding = VideoEncodingSettings {
        quality: ExportQuality::Draft,
        encoder_preset: Some(EncoderSpeed::Ultrafast),
        ..VideoEncodingSettings::default()
    };

    let sub_results = app
        .export_timeline_video_variants(
            &pid,
            &out_dir.to_string_lossy(),
            "karaoke-471",
            10,
            AudioMixPreset::FullMix,
            true,
            &variants,
            &encoding,
        )
        .expect("karaoke multi-aspect batch export succeeds");
    let nosub_results = app
        .export_timeline_video_variants(
            &pid,
            &nosub_dir.to_string_lossy(),
            "karaoke-471-nosub",
            1,
            AudioMixPreset::FullMix,
            false,
            &variants,
            &encoding,
        )
        .expect("unsubtitled reference export succeeds");

    // 3. Original 16:9 project MUST remain 100% untouched.
    let master_after = app.get_timeline(&pid).expect("timeline after batch");
    assert_eq!(master_after.width, 1920);
    assert_eq!(master_after.height, 1080);
    assert_eq!(master_after.tracks.len(), master_before.tracks.len());
    assert!(master_after
        .tracks
        .iter()
        .all(|t| t.id != BLUR_FILL_TRACK_ID));
    let after_cues = &master_after
        .tracks
        .iter()
        .find(|t| t.id == "sub_1")
        .expect("sub_1 after")
        .subtitle_cues;
    assert_eq!(after_cues, orig_sub_cues);

    // 4. Decode actual exported MP4 frames across all 3 variants and verify:
    //    - 0 px edge contact (strictly inside horizontal safe margins)
    //    - Karaoke highlight progression across early -> mid -> late timestamps
    for (v_idx, variant) in variants.iter().enumerate() {
        let sub_mp4 = PathBuf::from(&sub_results[v_idx].output_path);
        let nosub_mp4 = PathBuf::from(&nosub_results[v_idx].output_path);
        let probed = ffprobe_summary(&sub_mp4);
        assert_eq!(
            (probed.width, probed.height),
            (variant.width, variant.height)
        );

        // Decode one clean reference frame (static background)
        let ref_frame = decode_video_frame_rgb(
            &nosub_mp4,
            0.5,
            &ws.path(&format!("ref_{}.png", variant.id)),
        );
        let y_start = variant.height / 3;
        let min_safe_x = (variant.width as f64 * 0.04).floor() as u32;
        let max_safe_x = variant.width - min_safe_x;

        // 4a. Word mode (0..1.2s): early=0.10s, mid=0.60s, late=1.10s
        let word_samples: Vec<SubtitlePixelBounds> = [0.10_f64, 0.60, 1.10]
            .iter()
            .enumerate()
            .map(|(i, &ts)| {
                let frame = decode_video_frame_rgb(
                    &sub_mp4,
                    ts,
                    &ws.path(&format!("{}_word_{i}.png", variant.id)),
                );
                let bounds = inspect_subtitle_pixels_against_ref(&frame, &ref_frame, y_start);
                assert!(
                    bounds.diff_pixels > 400,
                    "{} Word@{ts}s must render visible karaoke subtitle (got {}px)",
                    variant.id,
                    bounds.diff_pixels
                );
                assert_eq!(
                    bounds.edge_contact_pixels, 0,
                    "{} Word@{ts}s touched left/right frame edge! x=[{}..{}], edge_px={}",
                    variant.id, bounds.min_x, bounds.max_x, bounds.edge_contact_pixels
                );
                assert!(
                    bounds.min_x >= min_safe_x && bounds.max_x <= max_safe_x,
                    "{} Word@{ts}s pixels x=[{}..{}] outside safe margin [{min_safe_x}..{max_safe_x}]",
                    variant.id,
                    bounds.min_x,
                    bounds.max_x
                );
                assert!(
                    bounds.active_red_pill_pixels > 20 || bounds.yellow_highlight_pixels > 20,
                    "{} Word@{ts}s must render active highlight/pill",
                    variant.id
                );
                bounds
            })
            .collect();
        assert!(
            word_samples[1].passed_cyan_pixels > word_samples[0].passed_cyan_pixels
                && word_samples[2].passed_cyan_pixels > word_samples[1].passed_cyan_pixels,
            "{} Word passed-token highlight must progress over time: early={} mid={} late={}",
            variant.id,
            word_samples[0].passed_cyan_pixels,
            word_samples[1].passed_cyan_pixels,
            word_samples[2].passed_cyan_pixels
        );

        // 4b. Char mode (1.2..2.4s): early=1.30s, mid=1.80s, late=2.30s
        let char_samples: Vec<SubtitlePixelBounds> = [1.30_f64, 1.80, 2.30]
            .iter()
            .enumerate()
            .map(|(i, &ts)| {
                let frame = decode_video_frame_rgb(
                    &sub_mp4,
                    ts,
                    &ws.path(&format!("{}_char_{i}.png", variant.id)),
                );
                let bounds = inspect_subtitle_pixels_against_ref(&frame, &ref_frame, y_start);
                assert!(
                    bounds.diff_pixels > 400,
                    "{} Char@{ts}s must render visible karaoke subtitle (got {}px)",
                    variant.id,
                    bounds.diff_pixels
                );
                assert_eq!(
                    bounds.edge_contact_pixels, 0,
                    "{} Char@{ts}s touched left/right frame edge! x=[{}..{}], edge_px={}",
                    variant.id, bounds.min_x, bounds.max_x, bounds.edge_contact_pixels
                );
                assert!(
                    bounds.min_x >= min_safe_x && bounds.max_x <= max_safe_x,
                    "{} Char@{ts}s pixels x=[{}..{}] outside safe margin [{min_safe_x}..{max_safe_x}]",
                    variant.id,
                    bounds.min_x,
                    bounds.max_x
                );
                bounds
            })
            .collect();
        assert!(
            char_samples[1].passed_cyan_pixels > char_samples[0].passed_cyan_pixels
                && char_samples[2].passed_cyan_pixels > char_samples[1].passed_cyan_pixels,
            "{} Char passed-token highlight must progress over time: early={} mid={} late={}",
            variant.id,
            char_samples[0].passed_cyan_pixels,
            char_samples[1].passed_cyan_pixels,
            char_samples[2].passed_cyan_pixels
        );

        // 4c. Sweep mode (2.4..3.6s): early=2.50s, mid=3.00s, late=3.50s
        let sweep_samples: Vec<SubtitlePixelBounds> = [2.50_f64, 3.00, 3.50]
            .iter()
            .enumerate()
            .map(|(i, &ts)| {
                let frame = decode_video_frame_rgb(
                    &sub_mp4,
                    ts,
                    &ws.path(&format!("{}_sweep_{i}.png", variant.id)),
                );
                let bounds = inspect_subtitle_pixels_against_ref(&frame, &ref_frame, y_start);
                assert!(
                    bounds.diff_pixels > 400,
                    "{} Sweep@{ts}s must render visible karaoke subtitle (got {}px)",
                    variant.id,
                    bounds.diff_pixels
                );
                assert_eq!(
                    bounds.edge_contact_pixels, 0,
                    "{} Sweep@{ts}s touched left/right frame edge! x=[{}..{}], edge_px={}",
                    variant.id, bounds.min_x, bounds.max_x, bounds.edge_contact_pixels
                );
                assert!(
                    bounds.min_x >= min_safe_x && bounds.max_x <= max_safe_x,
                    "{} Sweep@{ts}s pixels x=[{}..{}] outside safe margin [{min_safe_x}..{max_safe_x}]",
                    variant.id,
                    bounds.min_x,
                    bounds.max_x
                );
                bounds
            })
            .collect();
        assert!(
            sweep_samples[0].yellow_highlight_pixels > 30
                && sweep_samples[1].yellow_highlight_pixels
                    > sweep_samples[0].yellow_highlight_pixels
                && sweep_samples[2].yellow_highlight_pixels
                    > sweep_samples[1].yellow_highlight_pixels,
            "{} Sweep yellow highlight must progress across wrapped lines: early={} mid={} late={}",
            variant.id,
            sweep_samples[0].yellow_highlight_pixels,
            sweep_samples[1].yellow_highlight_pixels,
            sweep_samples[2].yellow_highlight_pixels
        );

        // 4d. Oversized single-token Word cue (3.6..4.8s): auto-fit keeps 0px edge contact
        let oversized_frame = decode_video_frame_rgb(
            &sub_mp4,
            4.0,
            &ws.path(&format!("{}_oversized.png", variant.id)),
        );
        let oversized_bounds =
            inspect_subtitle_pixels_against_ref(&oversized_frame, &ref_frame, y_start);
        assert!(oversized_bounds.diff_pixels > 400);
        assert_eq!(
            oversized_bounds.edge_contact_pixels, 0,
            "{} Oversized-token Word cue touched frame edge! x=[{}..{}]",
            variant.id, oversized_bounds.min_x, oversized_bounds.max_x
        );
        assert!(
            oversized_bounds.min_x >= min_safe_x && oversized_bounds.max_x <= max_safe_x,
            "{} Oversized-token Word cue x=[{}..{}] outside safe margin [{min_safe_x}..{max_safe_x}]",
            variant.id,
            oversized_bounds.min_x,
            oversized_bounds.max_x
        );

        println!(
            "VERIFIED 471 [{} {}x{}]: Word x={}..{} (passed: {}->{}->{}), Char x={}..{} (passed: {}->{}->{}), Sweep x={}..{} (yellow: {}->{}->{}), Oversized x={}..{}, edge_contact=0px",
            variant.id,
            variant.width,
            variant.height,
            word_samples[1].min_x,
            word_samples[1].max_x,
            word_samples[0].passed_cyan_pixels,
            word_samples[1].passed_cyan_pixels,
            word_samples[2].passed_cyan_pixels,
            char_samples[1].min_x,
            char_samples[1].max_x,
            char_samples[0].passed_cyan_pixels,
            char_samples[1].passed_cyan_pixels,
            char_samples[2].passed_cyan_pixels,
            sweep_samples[1].min_x,
            sweep_samples[1].max_x,
            sweep_samples[0].yellow_highlight_pixels,
            sweep_samples[1].yellow_highlight_pixels,
            sweep_samples[2].yellow_highlight_pixels,
            oversized_bounds.min_x,
            oversized_bounds.max_x,
        );
    }
}
