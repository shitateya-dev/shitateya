//! 利用者シナリオ: モーショントラッキングの部分区間手動補正（Issue #487）
//!
//! - 動く被写体に見出し（文字）＋矢印（個別ピン留め群・複合クリップ）をまとめて追従
//! - 選んだ部分区間（1.0s〜2.0s）だけ手動補正し、前後（0.3s・2.7s）は原軌跡と完全一致
//! - 無関係の固定テロップ／別トラック字幕は全フレームで移動ゼロ
//! - `.sht` 保存→別インスタンス再読込・Rust Preview PNG・実 FFmpeg 書き出し MP4 の三者一致
//! - 手動補正の無効化／解除だけで追跡再実行なしに原軌跡へ完全復帰（PSNR >= 90dB）＆キャッシュハッシュ更新

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    evaluate_tracked_position_with_overrides, AudioMixPreset, ClipColorAdjustment,
    ClipMotionTrackSpec, ClipMotionTrackingSpec, ClipPlacementMode, ClipTransform,
    CompoundClipSelectionRef, CreateCompoundClipSpec, ExportQuality, MotionTrackAnalysisOptions,
    MotionTrackAttachmentSpec, MotionTrackManualOverrideSpec, MotionTrackOverrideKeyframeSpec,
    MotionTrackOverrideMode, MotionTrackPinSpec, PreviewCachePlanner, PreviewCacheSegmentState,
    SubtitleCue, SubtitleStyle, TimelineClip, TrackKind, TrackingFollowTargetKind,
    TrackingRegionSpec, VideoEncodingSettings, VideoExportSpec, PREVIEW_CACHE_SEGMENT_DURATION_MS,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_track_override_487_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        fs::create_dir_all(&root).expect("create temp scenario dir");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn make_clip(id: &str, name: &str, path: &Path, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: path.to_string_lossy().to_string(),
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
        muted: true,
        fit_mode: None,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn encode_rgba_frames_to_mp4(
    mp4_path: &Path,
    width: u32,
    height: u32,
    fps: u32,
    frames: &[Vec<u8>],
) {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg available");
    let mut child = Command::new(&ffmpeg.path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "-s",
            &format!("{width}x{height}"),
            "-r",
            &fps.to_string(),
            "-i",
            "pipe:0",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "12",
            "-pix_fmt",
            "yuv420p",
            mp4_path.to_str().expect("utf8 mp4 path"),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn ffmpeg encoder");

    {
        let mut stdin = child.stdin.take().expect("ffmpeg stdin");
        for frame in frames {
            stdin.write_all(frame).expect("write raw rgba frame");
        }
    }
    let out = child.wait_with_output().expect("wait ffmpeg encoder");
    assert!(
        out.status.success(),
        "ffmpeg synthesis failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// Synthesizes a fast 3.0s 10fps (30 frames) 320x180 MP4 with a high-contrast textured
/// moving subject traveling left-to-right across the frame.
fn synthesize_moving_subject_mp4(
    mp4_path: &Path,
    width: u32,
    height: u32,
    fps: u32,
    frame_count: u32,
) -> (TrackingRegionSpec, Vec<(f64, f64)>) {
    let w = width as usize;
    let h = height as usize;
    let box_w = 32_usize;
    let box_h = 32_usize;
    let start_x = 32.0_f64;
    let end_x = 206.0_f64;
    let box_y = 92_usize;

    let mut expected_centers = Vec::with_capacity(frame_count as usize);
    let mut frames = Vec::with_capacity(frame_count as usize);

    for f in 0..frame_count {
        let t = f64::from(f) / f64::from(frame_count.saturating_sub(1).max(1));
        let bx = (start_x + (end_x - start_x) * t).round() as usize;
        let by = box_y;
        expected_centers.push((
            bx as f64 + box_w as f64 * 0.5,
            by as f64 + box_h as f64 * 0.5,
        ));

        let mut frame = vec![0_u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let idx = (y * w + x) * 4;
                let base_r = 28 + ((x * 16) / w);
                let base_g = 34 + ((y * 16) / h);
                let base_b = 46 + (((x + y) * 14) / (w + h));
                frame[idx] = base_r as u8;
                frame[idx + 1] = base_g as u8;
                frame[idx + 2] = base_b as u8;
                frame[idx + 3] = 255;
            }
        }

        // High-contrast 4-quadrant moving target (distinct warm amber/red tones, never collides
        // with cyan heading, magenta arrow, or lime unrelated fixed telop).
        for ly in 0..box_h {
            for lx in 0..box_w {
                let px = bx + lx;
                let py = by + ly;
                if px >= w || py >= h {
                    continue;
                }
                let idx = (py * w + px) * 4;
                let border = lx < 2 || ly < 2 || lx >= box_w - 2 || ly >= box_h - 2;
                let cross = (lx as isize - (box_w as isize / 2)).abs() <= 2
                    || (ly as isize - (box_h as isize / 2)).abs() <= 2;
                let (r, g, b) = if border {
                    (246, 210, 62)
                } else if cross {
                    (245, 245, 240)
                } else if lx < box_w / 2 && ly < box_h / 2 {
                    (230, 74, 48)
                } else if lx >= box_w / 2 && ly < box_h / 2 {
                    (238, 146, 44)
                } else if lx < box_w / 2 && ly >= box_h / 2 {
                    (190, 62, 42)
                } else {
                    (224, 184, 58)
                };
                frame[idx] = r;
                frame[idx + 1] = g;
                frame[idx + 2] = b;
                frame[idx + 3] = 255;
            }
        }

        frames.push(frame);
    }

    encode_rgba_frames_to_mp4(mp4_path, width, height, fps, &frames);
    let initial_region = TrackingRegionSpec {
        x: start_x,
        y: box_y as f64,
        width: box_w as f64,
        height: box_h as f64,
    };
    (initial_region, expected_centers)
}

/// Transparent PNG with a vivid cyan heading bar centered at `(cx, cy)`.
fn write_heading_overlay_png(path: &Path, width: u32, height: u32, cx: u32, cy: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    let half_w = 24_u32;
    let half_h = 8_u32;
    let x0 = cx.saturating_sub(half_w);
    let y0 = cy.saturating_sub(half_h);
    let x1 = (cx + half_w).min(width);
    let y1 = (cy + half_h).min(height);
    for y in y0..y1 {
        for x in x0..x1 {
            img.put_pixel(x, y, Rgba([24, 218, 244, 255]));
        }
    }
    img.save(path).expect("save heading png");
}

/// Transparent PNG with a vivid magenta arrow pointer centered at `(cx, cy)`.
fn write_arrow_overlay_png(path: &Path, width: u32, height: u32, cx: u32, cy: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    // Downward-pointing arrow shape (shaft + triangular tip)
    let half_w = 10_i32;
    let half_h = 10_i32;
    for dy in -half_h..=half_h {
        for dx in -half_w..=half_w {
            let in_shaft = dy <= 0 && dx.abs() <= 3;
            let in_head = dy > 0 && dx.abs() <= (half_h - dy).max(0);
            if in_shaft || in_head {
                let px = cx as i32 + dx;
                let py = cy as i32 + dy;
                if px >= 0 && py >= 0 && (px as u32) < width && (py as u32) < height {
                    img.put_pixel(px as u32, py as u32, Rgba([242, 34, 212, 255]));
                }
            }
        }
    }
    img.save(path).expect("save arrow png");
}

/// Transparent PNG with a vivid green unrelated static telop fixed in the top-left corner.
fn write_unrelated_telop_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    for y in 10..26 {
        for x in 10..58 {
            img.put_pixel(x, y, Rgba([44, 236, 74, 255]));
        }
    }
    img.save(path).expect("save unrelated telop png");
}

fn render_preview_rgba(app: &ShitateyaApp, project_id: &str, time_ms: u32) -> RgbaImage {
    let rendered = app
        .render_timeline_frame(project_id, time_ms, None)
        .expect("render timeline preview frame");
    image::load_from_memory_with_format(&rendered.bytes, ImageFormat::Png)
        .expect("decode preview png")
        .to_rgba8()
}

fn export_master_mp4(
    app: &ShitateyaApp,
    project_id: &str,
    output_path: &Path,
    width: u32,
    height: u32,
    fps: u32,
    include_subtitles: bool,
) {
    let export_spec = VideoExportSpec {
        output_path: output_path.to_string_lossy().to_string(),
        width,
        height,
        fps,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles,
    };
    let encoding = VideoEncodingSettings {
        quality: ExportQuality::Master,
        ..VideoEncodingSettings::default()
    };
    let outcome = app
        .export_video_with_encoding(project_id, &export_spec, &encoding)
        .expect("export real mp4");
    assert!(outcome.executed_ffmpeg, "expected real ffmpeg execution");
}

fn extract_mp4_frame_rgba(mp4_path: &Path, frame_index: u32) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg available");
    let out = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-i",
            mp4_path.to_str().expect("utf8 mp4 path"),
            "-vf",
            &format!("select=eq(n\\,{frame_index})"),
            "-vframes",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .expect("extract mp4 frame");
    assert!(
        out.status.success() && !out.stdout.is_empty(),
        "ffmpeg extract frame {frame_index} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    image::load_from_memory_with_format(&out.stdout, ImageFormat::Png)
        .expect("decode extracted png")
        .to_rgba8()
}

fn detect_color_centroid<F: Fn(&Rgba<u8>) -> bool>(
    img: &RgbaImage,
    predicate: F,
) -> Option<(f64, f64)> {
    let mut sum_x = 0.0_f64;
    let mut sum_y = 0.0_f64;
    let mut count = 0_u64;
    for (x, y, px) in img.enumerate_pixels() {
        if predicate(px) {
            sum_x += f64::from(x);
            sum_y += f64::from(y);
            count += 1;
        }
    }
    (count >= 12).then(|| (sum_x / (count as f64), sum_y / (count as f64)))
}

fn detect_cyan_heading_centroid(img: &RgbaImage) -> Option<(f64, f64)> {
    detect_color_centroid(img, |px| px[0] < 95 && px[1] > 165 && px[2] > 185)
}

fn detect_magenta_arrow_centroid(img: &RgbaImage) -> Option<(f64, f64)> {
    detect_color_centroid(img, |px| px[0] > 175 && px[1] < 105 && px[2] > 155)
}

fn detect_green_telop_centroid(img: &RgbaImage) -> Option<(f64, f64)> {
    detect_color_centroid(img, |px| px[0] < 105 && px[1] > 175 && px[2] < 120)
}

fn compute_psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut sum_sq = 0.0_f64;
    let count = f64::from(a.width()) * f64::from(a.height()) * 3.0;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let diff = f64::from(pa[ch]) - f64::from(pb[ch]);
            sum_sq += diff * diff;
        }
    }
    let mse = sum_sq / count.max(1.0);
    if mse <= 1e-12 {
        99.9
    } else {
        10.0 * (255.0 * 255.0 / mse).log10()
    }
}

fn compute_ssim(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let w = a.width() as usize;
    let h = a.height() as usize;
    let luma = |img: &RgbaImage| -> Vec<f64> {
        img.pixels()
            .map(|p| 0.2126 * f64::from(p[0]) + 0.7152 * f64::from(p[1]) + 0.0722 * f64::from(p[2]))
            .collect()
    };
    let la = luma(a);
    let lb = luma(b);
    let c1 = (0.01 * 255.0_f64).powi(2);
    let c2 = (0.03 * 255.0_f64).powi(2);
    let block = 8usize;
    let mut ssim_sum = 0.0_f64;
    let mut blocks = 0usize;
    let mut by = 0;
    while by + block <= h {
        let mut bx = 0;
        while bx + block <= w {
            let n = (block * block) as f64;
            let mut mean_a = 0.0;
            let mut mean_b = 0.0;
            for dy in 0..block {
                let row = (by + dy) * w + bx;
                for dx in 0..block {
                    mean_a += la[row + dx];
                    mean_b += lb[row + dx];
                }
            }
            mean_a /= n;
            mean_b /= n;
            let mut var_a = 0.0;
            let mut var_b = 0.0;
            let mut cov = 0.0;
            for dy in 0..block {
                let row = (by + dy) * w + bx;
                for dx in 0..block {
                    let da = la[row + dx] - mean_a;
                    let db = lb[row + dx] - mean_b;
                    var_a += da * da;
                    var_b += db * db;
                    cov += da * db;
                }
            }
            var_a /= n;
            var_b /= n;
            cov /= n;
            let num = (2.0 * mean_a * mean_b + c1) * (2.0 * cov + c2);
            let den = (mean_a * mean_a + mean_b * mean_b + c1) * (var_a + var_b + c2);
            ssim_sum += num / den;
            blocks += 1;
            bx += block;
        }
        by += block;
    }
    if blocks == 0 {
        1.0
    } else {
        (ssim_sum / (blocks as f64)).clamp(0.0, 1.0)
    }
}

fn region_max_pixel_diff(a: &RgbaImage, b: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> u8 {
    let mut max_diff = 0_u8;
    for y in y0..y1.min(a.height()) {
        for x in x0..x1.min(a.width()) {
            let pa = a.get_pixel(x, y);
            let pb = b.get_pixel(x, y);
            for ch in 0..4 {
                max_diff = max_diff.max(pa[ch].abs_diff(pb[ch]));
            }
        }
    }
    max_diff
}

fn cache_segment_hashes(app: &ShitateyaApp, project_id: &str, w: u32, h: u32) -> Vec<String> {
    let seq = app.get_timeline(project_id).expect("get timeline");
    let plan = PreviewCachePlanner::build_plan(
        &seq,
        w,
        h,
        Some("#101114"),
        PREVIEW_CACHE_SEGMENT_DURATION_MS,
        &BTreeMap::new(),
        |_| PreviewCacheSegmentState::Pending,
    );
    plan.segments.into_iter().map(|s| s.hash).collect()
}

#[test]
fn scenario_1_partial_manual_override_heading_arrow_parity_unrelated_static_and_revert() {
    let dir = TempDir::new("partial_override");
    let (w, h, fps, frame_count, duration_ms) = (320_u32, 180_u32, 10_u32, 30_u32, 3_000_u32);
    let moving_mp4 = dir.path("moving_subject.mp4");
    let heading_png = dir.path("heading_v2.png");
    let arrow_png = dir.path("arrow_v3.png");
    let unrelated_telop_png = dir.path("unrelated_telop_v4.png");
    let sht_path = dir.path("track_override_487.sht");
    let mp4_override_path = dir.path("track_override_487.mp4");

    let (initial_region, _expected_centers) =
        synthesize_moving_subject_mp4(&moving_mp4, w, h, fps, frame_count);
    let init_cx = (initial_region.x + initial_region.width * 0.5).round() as u32;
    // Place heading above subject and arrow just below heading pointing down at subject
    write_heading_overlay_png(&heading_png, w, h, init_cx, 48);
    write_arrow_overlay_png(&arrow_png, w, h, init_cx, 72);
    write_unrelated_telop_png(&unrelated_telop_png, w, h);

    let app = ShitateyaApp::with_in_memory_presets();
    let project = app
        .create_project(
            "Track Override 487".to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps,
                background_hex: "#101114".to_string(),
            },
            "test",
        )
        .expect("create project");
    let project_id = project.document.id;

    // Ensure v3, v4, and subtitle track s1 exist
    app.add_timeline_track(
        &project_id,
        "v3".to_string(),
        "V3 Arrow".to_string(),
        TrackKind::Video,
        "test",
    )
    .expect("add v3");
    app.add_timeline_track(
        &project_id,
        "v4".to_string(),
        "V4 Fixed Telop".to_string(),
        TrackKind::Video,
        "test",
    )
    .expect("add v4");
    app.add_timeline_track(
        &project_id,
        "s1".to_string(),
        "S1 Static Subtitle".to_string(),
        TrackKind::Subtitle,
        "test",
    )
    .expect("add s1");

    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("clip_subject", "Moving Subject", &moving_mp4, duration_ms),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add v1 subject");
    app.add_timeline_clip(
        &project_id,
        "v2",
        make_clip("clip_heading", "Heading Label", &heading_png, duration_ms),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add v2 heading");
    app.add_timeline_clip(
        &project_id,
        "v3",
        make_clip("clip_arrow", "Arrow Pointer", &arrow_png, duration_ms),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add v3 arrow");
    app.add_timeline_clip(
        &project_id,
        "v4",
        make_clip(
            "clip_unrelated",
            "Fixed Corner Telop",
            &unrelated_telop_png,
            duration_ms,
        ),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add v4 unrelated telop");

    // Add unrelated subtitle cue at the bottom
    app.upsert_subtitle_cue(
        &project_id,
        "s1",
        SubtitleCue {
            id: "cue_unrelated".to_string(),
            start_ms: 0,
            end_ms: duration_ms,
            text: "STATIC SUBTITLE".to_string(),
            style: SubtitleStyle::default(),
            karaoke: None,
        },
        "test",
    )
    .expect("add unrelated subtitle cue");

    // 1. Run real automatic motion tracking on V1
    let track_opts = MotionTrackAnalysisOptions {
        region: initial_region,
        ref_width: w,
        ref_height: h,
        search_radius: 28,
        attachment: Some(MotionTrackAttachmentSpec {
            target_kind: TrackingFollowTargetKind::Caption,
            target_clip_id: Some("clip_heading".to_string()),
            offset_x: 0.0,
            offset_y: 0.0,
            scale_multiplier: 1.0,
            blur_radius_px: 0.0,
            mosaic_block_px: 12,
            lock_x: false,
            lock_y: false,
        }),
    };
    let (_tl, analyzed_track) = app
        .analyze_clip_motion_track(&project_id, "clip_subject", &track_opts, "test")
        .expect("analyze moving subject");
    assert!(
        analyzed_track.points.len() >= 28,
        "expected >= 28 analyzed track points at 10fps*3s, got {}",
        analyzed_track.points.len()
    );
    let original_base_points = analyzed_track.points.clone();

    // Pin BOTH Heading (V2) AND Arrow (V3) to V1's motion track
    let shared_pin = MotionTrackPinSpec {
        source_clip_id: "clip_subject".to_string(),
        offset_x: 0.0,
        offset_y: 0.0,
        lock_x: false,
        lock_y: false,
    };
    for clip_id in ["clip_heading", "clip_arrow"] {
        app.set_clip_motion_tracking(
            &project_id,
            clip_id,
            Some(ClipMotionTrackingSpec {
                stabilization: None,
                motion_track: None,
                pin: Some(shared_pin.clone()),
            }),
            "test",
        )
        .expect("pin annotation clip to subject");
    }

    // 2. Capture baseline (pure automatic track, NO manual overrides yet)
    let base_prev_300 = render_preview_rgba(&app, &project_id, 300);
    let base_prev_1500 = render_preview_rgba(&app, &project_id, 1500);
    let base_prev_2700 = render_preview_rgba(&app, &project_id, 2700);
    let baseline_cache_hashes = cache_segment_hashes(&app, &project_id, w, h);

    let base_heading_300 =
        detect_cyan_heading_centroid(&base_prev_300).expect("base heading at 300ms");
    let base_heading_1500 =
        detect_cyan_heading_centroid(&base_prev_1500).expect("base heading at 1500ms");
    let base_heading_2700 =
        detect_cyan_heading_centroid(&base_prev_2700).expect("base heading at 2700ms");
    let base_arrow_300 =
        detect_magenta_arrow_centroid(&base_prev_300).expect("base arrow at 300ms");
    let base_arrow_1500 =
        detect_magenta_arrow_centroid(&base_prev_1500).expect("base arrow at 1500ms");
    let base_arrow_2700 =
        detect_magenta_arrow_centroid(&base_prev_2700).expect("base arrow at 2700ms");
    let base_telop_300 = detect_green_telop_centroid(&base_prev_300).expect("base telop at 300ms");

    // Verify auto-tracking actually carried heading + arrow rightward across the 3s clip
    assert!(
        base_heading_2700.0 - base_heading_300.0 > 100.0,
        "base heading should track rightward (300ms={:.1}, 2700ms={:.1})",
        base_heading_300.0,
        base_heading_2700.0
    );
    assert!(
        base_arrow_2700.0 - base_arrow_300.0 > 100.0,
        "base arrow should track rightward (300ms={:.1}, 2700ms={:.1})",
        base_arrow_300.0,
        base_arrow_2700.0
    );

    // 3. Apply a manual override ONLY to the occluded middle interval [1000ms, 2000ms]
    let override_dx = 34.0_f64;
    let override_dy = -26.0_f64;
    let mut track_with_override = analyzed_track.clone();
    track_with_override
        .upsert_manual_override(MotionTrackManualOverrideSpec {
            id: "ov_mid_occluded".to_string(),
            start_ms: 1000.0,
            end_ms: 2000.0,
            offset_x: override_dx,
            offset_y: override_dy,
            mode: MotionTrackOverrideMode::RelativeOffset,
            keyframes: Vec::new(),
            feather_ms: 0.0,
            enabled: true,
            label: "隠れ区間補正".to_string(),
        })
        .expect("upsert valid manual override");
    assert_eq!(
        track_with_override.points, original_base_points,
        "base automatic tracking points must remain 100% immutable"
    );

    app.set_clip_motion_tracking(
        &project_id,
        "clip_subject",
        Some(ClipMotionTrackingSpec {
            stabilization: None,
            motion_track: Some(track_with_override.clone()),
            pin: None,
        }),
        "test",
    )
    .expect("apply partial manual override");

    // Verify Smart Render Cache hash updated when manual override was added
    let override_cache_hashes = cache_segment_hashes(&app, &project_id, w, h);
    assert_ne!(
        override_cache_hashes, baseline_cache_hashes,
        "Smart Render Cache hashes must update when manual_overrides changes"
    );

    let presave_prev_1500 = render_preview_rgba(&app, &project_id, 1500);

    // 4. Save `.sht` and reopen in a completely fresh ShitateyaApp instance
    app.save_project_to_path(&project_id, sht_path.to_str().unwrap())
        .expect("save .sht");
    let reopened = ShitateyaApp::with_in_memory_presets();
    let reopened_proj = reopened
        .open_project_from_path(sht_path.to_str().unwrap(), "test")
        .expect("reopen .sht");
    let reopened_id = reopened_proj.document.id;

    let reopened_tl = reopened
        .get_timeline(&reopened_id)
        .expect("get reopened tl");
    let persisted_track = reopened_tl
        .clip_motion_tracking("clip_subject")
        .and_then(|mt| mt.motion_track.as_ref())
        .expect("persisted motion_track after reload");
    assert_eq!(
        persisted_track.points, original_base_points,
        "base samples must persist identically"
    );
    assert_eq!(
        persisted_track.manual_overrides.len(),
        1,
        "manual_overrides must persist across .sht save/reload"
    );
    assert_eq!(persisted_track.manual_overrides[0].id, "ov_mid_occluded");

    // 5. Export real FFmpeg MP4 from reopened `.sht`
    export_master_mp4(&reopened, &reopened_id, &mp4_override_path, w, h, fps, true);

    // 6. Verify 0.3s (before), 1.5s (inside override), and 2.7s (after) across Preview PNG & Real MP4
    let prev_300 = render_preview_rgba(&reopened, &reopened_id, 300);
    let prev_1500 = render_preview_rgba(&reopened, &reopened_id, 1500);
    let prev_2700 = render_preview_rgba(&reopened, &reopened_id, 2700);

    let mp4_300 = extract_mp4_frame_rgba(&mp4_override_path, 3);
    let mp4_1500 = extract_mp4_frame_rgba(&mp4_override_path, 15);
    let mp4_2700 = extract_mp4_frame_rgba(&mp4_override_path, 27);

    // Reloaded Preview PNG matches pre-save Preview PNG identically
    let reload_psnr_1500 = compute_psnr_db(&presave_prev_1500, &prev_1500);
    assert!(
        reload_psnr_1500 >= 99.0,
        "reloaded Preview PNG at 1500ms must match pre-save identically (got {reload_psnr_1500:.2} dB)"
    );

    // Before (300ms) and After (2700ms) must be 100% identical to original baseline (0 pixel diff!)
    let before_psnr = compute_psnr_db(&base_prev_300, &prev_300);
    let after_psnr = compute_psnr_db(&base_prev_2700, &prev_2700);
    assert!(
        before_psnr >= 99.0,
        "0.3s (before override) must be 100% unchanged vs baseline (PSNR={before_psnr:.2} dB)"
    );
    assert!(
        after_psnr >= 99.0,
        "2.7s (after override) must be 100% unchanged vs baseline (PSNR={after_psnr:.2} dB)"
    );

    // Preview PNG vs Real FFmpeg MP4 parity at all 3 timestamps
    for (label, prev_img, mp4_img) in [
        ("300ms_before", &prev_300, &mp4_300),
        ("1500ms_override", &prev_1500, &mp4_1500),
        ("2700ms_after", &prev_2700, &mp4_2700),
    ] {
        let psnr = compute_psnr_db(prev_img, mp4_img);
        let ssim = compute_ssim(prev_img, mp4_img);
        println!(
            "[Issue #487 Scenario 1 {label}] Preview vs MP4 PSNR={psnr:.2} dB, SSIM={ssim:.4}"
        );
        assert!(
            psnr >= 34.0,
            "{label}: Preview vs MP4 PSNR must be >= 34.0 dB (got {psnr:.2} dB)"
        );
        assert!(
            ssim >= 0.96,
            "{label}: Preview vs MP4 SSIM must be >= 0.96 (got {ssim:.4})"
        );
    }

    // Measure actual centroids for Heading + Arrow at 300ms, 1500ms, 2700ms
    let prev_h_300 = detect_cyan_heading_centroid(&prev_300).expect("prev heading 300ms");
    let prev_h_1500 = detect_cyan_heading_centroid(&prev_1500).expect("prev heading 1500ms");
    let prev_h_2700 = detect_cyan_heading_centroid(&prev_2700).expect("prev heading 2700ms");
    let prev_a_300 = detect_magenta_arrow_centroid(&prev_300).expect("prev arrow 300ms");
    let prev_a_1500 = detect_magenta_arrow_centroid(&prev_1500).expect("prev arrow 1500ms");
    let prev_a_2700 = detect_magenta_arrow_centroid(&prev_2700).expect("prev arrow 2700ms");

    let mp4_h_300 = detect_cyan_heading_centroid(&mp4_300).expect("mp4 heading 300ms");
    let mp4_h_1500 = detect_cyan_heading_centroid(&mp4_1500).expect("mp4 heading 1500ms");
    let mp4_h_2700 = detect_cyan_heading_centroid(&mp4_2700).expect("mp4 heading 2700ms");
    let mp4_a_300 = detect_magenta_arrow_centroid(&mp4_300).expect("mp4 arrow 300ms");
    let mp4_a_1500 = detect_magenta_arrow_centroid(&mp4_1500).expect("mp4 arrow 1500ms");
    let mp4_a_2700 = detect_magenta_arrow_centroid(&mp4_2700).expect("mp4 arrow 2700ms");

    // 300ms & 2700ms: exact 0.0 diff in Preview PNG, <= 1.5px in H.264 MP4
    assert!((prev_h_300.0 - base_heading_300.0).abs() <= 1e-6);
    assert!((prev_h_300.1 - base_heading_300.1).abs() <= 1e-6);
    assert!((prev_a_300.0 - base_arrow_300.0).abs() <= 1e-6);
    assert!((prev_a_300.1 - base_arrow_300.1).abs() <= 1e-6);
    assert!((prev_h_2700.0 - base_heading_2700.0).abs() <= 1e-6);
    assert!((prev_h_2700.1 - base_heading_2700.1).abs() <= 1e-6);
    assert!((prev_a_2700.0 - base_arrow_2700.0).abs() <= 1e-6);
    assert!((prev_a_2700.1 - base_arrow_2700.1).abs() <= 1e-6);
    assert!(
        (mp4_h_300.0 - base_heading_300.0).hypot(mp4_h_300.1 - base_heading_300.1) <= 1.5
            && (mp4_a_300.0 - base_arrow_300.0).hypot(mp4_a_300.1 - base_arrow_300.1) <= 1.5
            && (mp4_h_2700.0 - base_heading_2700.0).hypot(mp4_h_2700.1 - base_heading_2700.1)
                <= 1.5
            && (mp4_a_2700.0 - base_arrow_2700.0).hypot(mp4_a_2700.1 - base_arrow_2700.1) <= 1.5,
        "MP4 0.3s and 2.7s centroids must match baseline trajectory"
    );

    // 1500ms (inside override): BOTH heading and arrow shifted by (+34, -26) with error <= 3px
    let expected_h_1500 = (
        base_heading_1500.0 + override_dx,
        base_heading_1500.1 + override_dy,
    );
    let expected_a_1500 = (
        base_arrow_1500.0 + override_dx,
        base_arrow_1500.1 + override_dy,
    );
    let prev_h_err = (prev_h_1500.0 - expected_h_1500.0).hypot(prev_h_1500.1 - expected_h_1500.1);
    let prev_a_err = (prev_a_1500.0 - expected_a_1500.0).hypot(prev_a_1500.1 - expected_a_1500.1);
    let mp4_h_err = (mp4_h_1500.0 - expected_h_1500.0).hypot(mp4_h_1500.1 - expected_h_1500.1);
    let mp4_a_err = (mp4_a_1500.0 - expected_a_1500.0).hypot(mp4_a_1500.1 - expected_a_1500.1);
    println!(
        "[Issue #487 Scenario 1 1500ms] err_px: prev_heading={prev_h_err:.2}, prev_arrow={prev_a_err:.2}, mp4_heading={mp4_h_err:.2}, mp4_arrow={mp4_a_err:.2}"
    );
    assert!(
        prev_h_err <= 3.0 && prev_a_err <= 3.0 && mp4_h_err <= 3.0 && mp4_a_err <= 3.0,
        "1.5s heading & arrow must land at overridden position within 3px (prev_h={prev_h_err:.2}, prev_a={prev_a_err:.2}, mp4_h={mp4_h_err:.2}, mp4_a={mp4_a_err:.2})"
    );

    // 7. Unrelated fixed telop (V4 green box) & unrelated subtitle (S1 bottom) MUST have ZERO movement
    for (label, img) in [
        ("prev_300", &prev_300),
        ("prev_1500", &prev_1500),
        ("prev_2700", &prev_2700),
    ] {
        let telop_c = detect_green_telop_centroid(img).expect("green telop visible");
        assert!(
            (telop_c.0 - base_telop_300.0).abs() <= 1e-6
                && (telop_c.1 - base_telop_300.1).abs() <= 1e-6,
            "{label}: unrelated fixed telop moved! ({telop_c:?} vs {base_telop_300:?})"
        );
    }
    assert_eq!(
        region_max_pixel_diff(&base_prev_1500, &prev_1500, 8, 8, 60, 28),
        0,
        "unrelated fixed telop pixels must have 0 diff at 1.5s"
    );
    assert_eq!(
        region_max_pixel_diff(&base_prev_1500, &prev_1500, 0, 145, w, h),
        0,
        "unrelated bottom subtitle region pixels must have 0 diff at 1.5s"
    );
    for (label, mp4_img) in [
        ("mp4_300", &mp4_300),
        ("mp4_1500", &mp4_1500),
        ("mp4_2700", &mp4_2700),
    ] {
        let telop_c = detect_green_telop_centroid(mp4_img).expect("mp4 green telop visible");
        assert!(
            (telop_c.0 - base_telop_300.0).hypot(telop_c.1 - base_telop_300.1) <= 1.0,
            "{label}: MP4 unrelated fixed telop must not move ({telop_c:?} vs {base_telop_300:?})"
        );
    }

    // 8. Clear ONLY manual_overrides (NO re-tracking!) -> 1.5s reverts to exact original trajectory
    let reopened_override_hashes = cache_segment_hashes(&reopened, &reopened_id, w, h);
    let mut cleared_track = persisted_track.clone();
    cleared_track.clear_manual_overrides();
    assert_eq!(cleared_track.points, original_base_points);
    assert!(cleared_track.manual_overrides.is_empty());

    reopened
        .set_clip_motion_tracking(
            &reopened_id,
            "clip_subject",
            Some(ClipMotionTrackingSpec {
                stabilization: None,
                motion_track: Some(cleared_track.clone()),
                pin: None,
            }),
            "test",
        )
        .expect("clear manual overrides without re-tracking");

    let reverted_prev_1500 = render_preview_rgba(&reopened, &reopened_id, 1500);
    let revert_psnr_1500 = compute_psnr_db(&base_prev_1500, &reverted_prev_1500);
    println!(
        "[Issue #487 Scenario 1 revert] 1500ms baseline vs reverted PSNR={revert_psnr_1500:.2} dB"
    );
    assert!(
        revert_psnr_1500 >= 90.0,
        "clearing manual overrides must revert 1.5s identically to original trajectory (PSNR={revert_psnr_1500:.2} dB)"
    );

    let reverted_reopened_hashes = cache_segment_hashes(&reopened, &reopened_id, w, h);
    assert_ne!(
        reverted_reopened_hashes, reopened_override_hashes,
        "clearing manual overrides must invalidate override cache hash on reopened instance"
    );

    // Also clear on original instance and verify exact restoration of baseline cache hash
    app.set_clip_motion_tracking(
        &project_id,
        "clip_subject",
        Some(ClipMotionTrackingSpec {
            stabilization: None,
            motion_track: Some(cleared_track),
            pin: None,
        }),
        "test",
    )
    .expect("clear manual overrides on original instance");
    let reverted_orig_hashes = cache_segment_hashes(&app, &project_id, w, h);
    assert_eq!(
        reverted_orig_hashes, baseline_cache_hashes,
        "clearing manual overrides must restore exact baseline cache hash"
    );
}

#[test]
fn scenario_2_compound_clip_grouped_annotations_keyframed_override_and_toggle() {
    let dir = TempDir::new("compound_override");
    let (w, h, fps, frame_count, duration_ms) = (320_u32, 180_u32, 10_u32, 30_u32, 3_000_u32);
    let moving_mp4 = dir.path("moving_subject_compound.mp4");
    let heading_png = dir.path("heading_cmp.png");
    let arrow_png = dir.path("arrow_cmp.png");
    let sht_path = dir.path("compound_override_487.sht");
    let mp4_path = dir.path("compound_override_487.mp4");

    let (initial_region, _centers) =
        synthesize_moving_subject_mp4(&moving_mp4, w, h, fps, frame_count);
    let init_cx = (initial_region.x + initial_region.width * 0.5).round() as u32;
    write_heading_overlay_png(&heading_png, w, h, init_cx, 48);
    write_arrow_overlay_png(&arrow_png, w, h, init_cx, 72);

    let app = ShitateyaApp::with_in_memory_presets();
    let project = app
        .create_project(
            "Compound Track Override 487".to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps,
                background_hex: "#101114".to_string(),
            },
            "test",
        )
        .expect("create project");
    let project_id = project.document.id;

    app.add_timeline_track(
        &project_id,
        "v3".to_string(),
        "V3 Arrow".to_string(),
        TrackKind::Video,
        "test",
    )
    .expect("add v3");
    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("clip_subject", "Moving Subject", &moving_mp4, duration_ms),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add v1");
    app.add_timeline_clip(
        &project_id,
        "v2",
        make_clip("clip_heading", "Heading", &heading_png, duration_ms),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add v2");
    app.add_timeline_clip(
        &project_id,
        "v3",
        make_clip("clip_arrow", "Arrow", &arrow_png, duration_ms),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add v3");

    // Group Heading + Arrow into a single Compound Clip
    let (tl_after_compound, compound_def) = app
        .create_compound_clip(
            &project_id,
            CreateCompoundClipSpec {
                compound_id: Some("cmp_callout".to_string()),
                name: Some("見出し＋矢印グループ".to_string()),
                selections: vec![
                    CompoundClipSelectionRef {
                        track_id: "v2".to_string(),
                        clip_id: "clip_heading".to_string(),
                    },
                    CompoundClipSelectionRef {
                        track_id: "v3".to_string(),
                        clip_id: "clip_arrow".to_string(),
                    },
                ],
            },
            "test",
        )
        .expect("create compound clip grouping heading and arrow");
    let proxy_id = tl_after_compound
        .tracks
        .iter()
        .flat_map(|t| t.clips.iter())
        .find(|c| c.compound_clip_id() == Some(compound_def.id.as_str()))
        .expect("compound proxy clip must exist on timeline")
        .id
        .clone();

    // Track V1 subject and pin the single Compound Clip to V1
    let track_opts = MotionTrackAnalysisOptions {
        region: initial_region,
        ref_width: w,
        ref_height: h,
        search_radius: 28,
        attachment: Some(MotionTrackAttachmentSpec {
            target_kind: TrackingFollowTargetKind::StickerImage,
            target_clip_id: Some(proxy_id.clone()),
            offset_x: 0.0,
            offset_y: 0.0,
            scale_multiplier: 1.0,
            blur_radius_px: 0.0,
            mosaic_block_px: 12,
            lock_x: false,
            lock_y: false,
        }),
    };
    let (_tl, analyzed_track) = app
        .analyze_clip_motion_track(&project_id, "clip_subject", &track_opts, "test")
        .expect("analyze subject");

    let base_prev_1500 = render_preview_rgba(&app, &project_id, 1500);
    let base_prev_300 = render_preview_rgba(&app, &project_id, 300);
    let base_h_1500 = detect_cyan_heading_centroid(&base_prev_1500).expect("base compound heading");
    let base_a_1500 = detect_magenta_arrow_centroid(&base_prev_1500).expect("base compound arrow");

    // Apply keyframed relative override inside [1000ms, 2000ms]: ramps to (+28, -24) at 1500ms
    let mut track_with_kf_override = analyzed_track.clone();
    track_with_kf_override
        .upsert_manual_override(MotionTrackManualOverrideSpec {
            id: "ov_kf_arc".to_string(),
            start_ms: 1000.0,
            end_ms: 2000.0,
            offset_x: 0.0,
            offset_y: 0.0,
            mode: MotionTrackOverrideMode::RelativeOffset,
            keyframes: vec![
                MotionTrackOverrideKeyframeSpec {
                    time_ms: 1000.0,
                    offset_x: 0.0,
                    offset_y: 0.0,
                },
                MotionTrackOverrideKeyframeSpec {
                    time_ms: 1500.0,
                    offset_x: 28.0,
                    offset_y: -24.0,
                },
                MotionTrackOverrideKeyframeSpec {
                    time_ms: 2000.0,
                    offset_x: 0.0,
                    offset_y: 0.0,
                },
            ],
            feather_ms: 0.0,
            enabled: true,
            label: "キーフレーム補正".to_string(),
        })
        .expect("upsert keyframed override");

    app.set_clip_motion_tracking(
        &project_id,
        "clip_subject",
        Some(ClipMotionTrackingSpec {
            stabilization: None,
            motion_track: Some(track_with_kf_override.clone()),
            pin: None,
        }),
        "test",
    )
    .expect("set keyframed override");

    app.save_project_to_path(&project_id, sht_path.to_str().unwrap())
        .expect("save compound .sht");
    let reopened = ShitateyaApp::with_in_memory_presets();
    let reopened_id = reopened
        .open_project_from_path(sht_path.to_str().unwrap(), "test")
        .expect("reopen compound .sht")
        .document
        .id;

    export_master_mp4(&reopened, &reopened_id, &mp4_path, w, h, fps, false);

    let prev_300 = render_preview_rgba(&reopened, &reopened_id, 300);
    let prev_1500 = render_preview_rgba(&reopened, &reopened_id, 1500);
    let mp4_1500 = extract_mp4_frame_rgba(&mp4_path, 15);

    assert!(compute_psnr_db(&base_prev_300, &prev_300) >= 99.0);
    let psnr_1500 = compute_psnr_db(&prev_1500, &mp4_1500);
    let ssim_1500 = compute_ssim(&prev_1500, &mp4_1500);
    assert!(psnr_1500 >= 34.0 && ssim_1500 >= 0.96);

    let prev_h = detect_cyan_heading_centroid(&prev_1500).expect("overridden compound heading");
    let prev_a = detect_magenta_arrow_centroid(&prev_1500).expect("overridden compound arrow");
    let mp4_h = detect_cyan_heading_centroid(&mp4_1500).expect("mp4 compound heading");
    let mp4_a = detect_magenta_arrow_centroid(&mp4_1500).expect("mp4 compound arrow");

    assert!(
        (prev_h.0 - (base_h_1500.0 + 28.0)).hypot(prev_h.1 - (base_h_1500.1 - 24.0)) <= 3.0
            && (prev_a.0 - (base_a_1500.0 + 28.0)).hypot(prev_a.1 - (base_a_1500.1 - 24.0)) <= 3.0
            && (mp4_h.0 - (base_h_1500.0 + 28.0)).hypot(mp4_h.1 - (base_h_1500.1 - 24.0)) <= 3.0
            && (mp4_a.0 - (base_a_1500.0 + 28.0)).hypot(mp4_a.1 - (base_a_1500.1 - 24.0)) <= 3.0,
        "Compound clip heading + arrow must both move by (+28, -24) at 1.5s"
    );

    // Disable the override (enabled = false) without deleting it -> instant revert to baseline
    let mut disabled_track = track_with_kf_override;
    disabled_track.manual_overrides[0].enabled = false;
    reopened
        .set_clip_motion_tracking(
            &reopened_id,
            "clip_subject",
            Some(ClipMotionTrackingSpec {
                stabilization: None,
                motion_track: Some(disabled_track),
                pin: None,
            }),
            "test",
        )
        .expect("disable override");

    let disabled_prev_1500 = render_preview_rgba(&reopened, &reopened_id, 1500);
    assert!(
        compute_psnr_db(&base_prev_1500, &disabled_prev_1500) >= 99.0,
        "disabling manual override must revert 1.5s identically to original trajectory"
    );
}

#[test]
fn scenario_3_legacy_sht_backward_compat_and_override_validation() {
    // 1. Legacy JSON without `manual_overrides` deserializes cleanly
    let legacy_json = r#"{
        "enabled": true,
        "region": { "x": 10.0, "y": 20.0, "width": 32.0, "height": 32.0 },
        "ref_width": 320,
        "ref_height": 180,
        "points": [
            { "frame_index": 0, "time_ms": 0.0, "x": 10.0, "y": 20.0, "center_x": 26.0, "center_y": 36.0, "dx": 0.0, "dy": 0.0, "confidence": 1.0, "lost": false },
            { "frame_index": 10, "time_ms": 1000.0, "x": 60.0, "y": 20.0, "center_x": 76.0, "center_y": 36.0, "dx": 50.0, "dy": 0.0, "confidence": 0.95, "lost": false },
            { "frame_index": 20, "time_ms": 2000.0, "x": 110.0, "y": 20.0, "center_x": 126.0, "center_y": 36.0, "dx": 100.0, "dy": 0.0, "confidence": 0.95, "lost": false }
        ],
        "attachment": {
            "target_kind": "caption",
            "offset_x": 0.0,
            "offset_y": 0.0,
            "scale_multiplier": 1.0,
            "blur_radius_px": 0.0,
            "mosaic_block_px": 12,
            "lock_x": false,
            "lock_y": false
        },
        "bypassed": false
    }"#;
    let mut track: ClipMotionTrackSpec =
        serde_json::from_str(legacy_json).expect("deserialize legacy ClipMotionTrackSpec");
    assert!(track.manual_overrides.is_empty());
    track.validate().expect("legacy track validates cleanly");

    // 2. AbsoluteOffset override with feather_ms stays strictly 0 outside [500, 1500]
    track
        .upsert_manual_override(MotionTrackManualOverrideSpec {
            id: "ov_abs".to_string(),
            start_ms: 500.0,
            end_ms: 1500.0,
            offset_x: 120.0,
            offset_y: -40.0,
            mode: MotionTrackOverrideMode::AbsoluteOffset,
            keyframes: Vec::new(),
            feather_ms: 200.0,
            enabled: true,
            label: "絶対位置補正".to_string(),
        })
        .expect("upsert absolute override");

    let before = evaluate_tracked_position_with_overrides(&track, 499.0).unwrap();
    let mid = evaluate_tracked_position_with_overrides(&track, 1000.0).unwrap();
    let after = evaluate_tracked_position_with_overrides(&track, 1501.0).unwrap();

    assert!((before.dx - 24.95).abs() < 1e-3 && before.dy.abs() < 1e-6);
    assert!((mid.dx - 120.0).abs() < 1e-6 && (mid.dy - (-40.0)).abs() < 1e-6);
    assert!((after.dx - 75.05).abs() < 1e-3 && after.dy.abs() < 1e-6);

    // 3. Invalid overrides are rejected cleanly
    assert!(
        track
            .upsert_manual_override(MotionTrackManualOverrideSpec {
                id: "bad_range".to_string(),
                start_ms: 1500.0,
                end_ms: 1000.0,
                ..MotionTrackManualOverrideSpec::default()
            })
            .is_err(),
        "end_ms < start_ms must fail validation"
    );
    assert!(
        track
            .upsert_manual_override(MotionTrackManualOverrideSpec {
                id: "bad_kf".to_string(),
                start_ms: 1000.0,
                end_ms: 2000.0,
                keyframes: vec![MotionTrackOverrideKeyframeSpec {
                    time_ms: 2500.0,
                    offset_x: 10.0,
                    offset_y: 0.0,
                }],
                ..MotionTrackManualOverrideSpec::default()
            })
            .is_err(),
        "keyframe outside [start_ms, end_ms] must fail validation"
    );
}
