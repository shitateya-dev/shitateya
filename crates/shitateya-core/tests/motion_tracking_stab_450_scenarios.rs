//! 利用者シナリオ: タイムライン 手ブレ補正（実映像解析・自動拡大クロップ）＆
//! 被写体追従（追従モザイク・別トラックオーバーレイピン留め）の `.sht` 永続化および
//! プレビュー PNG vs 実書き出し MP4 映像パリティ検証（Issue #450）。

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipMotionTrackingSpec, ClipPlacementMode, ClipTransform,
    ExportQuality, MotionTrackAnalysisOptions, MotionTrackAttachmentSpec, MotionTrackPinSpec,
    StabilizationAnalysisOptions, StabilizationMode, StabilizationSmoothingKernel, TimelineClip,
    TrackingFollowTargetKind, TrackingRegionSpec, VideoEncodingSettings, VideoExportSpec,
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
            "shitateya_motion_stab_450_{label}_{}_{}",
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

/// Encodes raw RGBA frames into a real H.264 MP4 using bundled/system FFmpeg.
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
            "veryfast",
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
        "ffmpeg video synthesis failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// Synthesizes a 1.5s 30fps shaky handheld video (320x180, 45 frames) with rich scene texture
/// everywhere + a vivid bright-red landmark target near the center jittering by up to ±13px.
fn synthesize_shaky_handheld_mp4(
    mp4_path: &Path,
    width: u32,
    height: u32,
    fps: u32,
    frame_count: u32,
) {
    let w = width as usize;
    let h = height as usize;
    let pad = 40_usize;
    let big_w = w + pad * 2;
    let big_h = h + pad * 2;

    // Pre-render a larger textured world canvas so camera shake shifts real scene pixels
    // without introducing black borders in the source footage.
    let mut world = vec![0_u8; big_w * big_h * 4];
    let world_cx = (big_w / 2) as i32;
    let world_cy = (big_h / 2) as i32;

    for y in 0..big_h {
        let vf = (y as f64) / (big_h as f64);
        for x in 0..big_w {
            let uf = (x as f64) / (big_w as f64);
            let idx = (y * big_w + x) * 4;
            // Realistic smooth-textured scene (sky + sunlit buildings + textured ground,
            // bright enough everywhere that any black border pixel is immediately caught).
            let wave = (uf * 14.0).sin() * 18.0 + (vf * 11.0).cos() * 16.0;
            let (mut r, mut g, mut b) = if vf < 0.48 {
                (
                    (112.0 + 48.0 * uf + wave).clamp(60.0, 235.0) as u8,
                    (158.0 + 38.0 * vf + wave * 0.8).clamp(80.0, 240.0) as u8,
                    (206.0 - 22.0 * uf + wave * 0.5).clamp(110.0, 245.0) as u8,
                )
            } else {
                (
                    (96.0 + 52.0 * vf + wave).clamp(60.0, 225.0) as u8,
                    (138.0 + 44.0 * uf - wave * 0.7).clamp(70.0, 225.0) as u8,
                    (118.0 + 36.0 * (1.0 - uf) + wave * 0.6).clamp(65.0, 220.0) as u8,
                )
            };

            // Rich non-periodic landmarks across all 4 quadrants + vivid center red beacon
            let dx = x as i32 - world_cx;
            let dy = y as i32 - world_cy;
            let dist_red = ((dx as f64).hypot(dy as f64)) / 15.0;
            if dist_red <= 1.0 {
                // Vivid crimson-red landmark beacon (smoothly anti-aliased edge for clean 4:2:0)
                let t = ((1.0 - dist_red) * 5.0).clamp(0.0, 1.0);
                r = (f64::from(r) * (1.0 - t) + 236.0 * t).round() as u8;
                g = (f64::from(g) * (1.0 - t) + 46.0 * t).round() as u8;
                b = (f64::from(b) * (1.0 - t) + 52.0 * t).round() as u8;
            } else if ((dx - 68) as f64).hypot((dy - 34) as f64) <= 16.0 {
                r = 232;
                g = 198;
                b = 72;
            } else if ((dx + 72) as f64).hypot((dy + 30) as f64) <= 16.0 {
                r = 66;
                g = 204;
                b = 178;
            } else if ((dx - 62) as f64).hypot((dy + 38) as f64) <= 14.0 {
                r = 172;
                g = 114;
                b = 216;
            } else if ((dx + 64) as f64).hypot((dy - 36) as f64) <= 14.0 {
                r = 228;
                g = 136;
                b = 84;
            }

            world[idx] = r;
            world[idx + 1] = g;
            world[idx + 2] = b;
            world[idx + 3] = 255;
        }
    }

    let mut frames = Vec::with_capacity(frame_count as usize);
    for f in 0..frame_count {
        let fi = f64::from(f);
        // Strong high-frequency handheld shake (±13px X, ±10px Y)
        let shake_x = (fi * 1.95).sin() * 8.5 + (fi * 3.35).cos() * 4.5;
        let shake_y = (fi * 2.25).cos() * 6.5 + (fi * 3.85).sin() * 3.5;
        let shift_x = shake_x.round() as isize;
        let shift_y = shake_y.round() as isize;

        let mut frame = vec![0_u8; w * h * 4];
        for y in 0..h {
            // Scene shifts by (+shift_x, +shift_y) when sampling world at (x - shift_x, y - shift_y)
            let wy =
                ((y as isize + pad as isize - shift_y).clamp(0, (big_h - 1) as isize)) as usize;
            for x in 0..w {
                let wx =
                    ((x as isize + pad as isize - shift_x).clamp(0, (big_w - 1) as isize)) as usize;
                let src_idx = (wy * big_w + wx) * 4;
                let dst_idx = (y * w + x) * 4;
                frame[dst_idx..dst_idx + 4].copy_from_slice(&world[src_idx..src_idx + 4]);
            }
        }
        frames.push(frame);
    }

    encode_rgba_frames_to_mp4(mp4_path, width, height, fps, &frames);
}

/// Synthesizes a 1.5s 30fps video (320x180, 45 frames) with a high-contrast multi-quadrant
/// moving subject box (36x36) traveling smoothly left-to-right from x=40 to x=244.
fn synthesize_moving_subject_mp4(
    mp4_path: &Path,
    width: u32,
    height: u32,
    fps: u32,
    frame_count: u32,
) -> (TrackingRegionSpec, Vec<(f64, f64)>) {
    let w = width as usize;
    let h = height as usize;
    let box_w = 36_usize;
    let box_h = 36_usize;
    let start_x = 40.0_f64;
    let end_x = 240.0_f64;
    let box_y = 72_usize;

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
        // Clean calm textured static background (navy/slate gradient with fine diagonal lines)
        for y in 0..h {
            for x in 0..w {
                let idx = (y * w + x) * 4;
                let diag = ((x + y) % 16) < 2;
                let base_r = 36 + ((x * 24) / w);
                let base_g = 52 + ((y * 28) / h);
                let base_b = 76 + (((x + y) * 20) / (w + h));
                if diag {
                    frame[idx] = (base_r + 18) as u8;
                    frame[idx + 1] = (base_g + 18) as u8;
                    frame[idx + 2] = (base_b + 20) as u8;
                } else {
                    frame[idx] = base_r as u8;
                    frame[idx + 1] = base_g as u8;
                    frame[idx + 2] = base_b as u8;
                }
                frame[idx + 3] = 255;
            }
        }

        // High-contrast detailed target box (4 colored quadrants + bright cross + fine inner stripes
        // so block mosaic visibly crushes intra-box fine detail).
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
                let fine_stripe = ((lx + ly) % 4) < 2;
                let (r, g, b) = if border {
                    (250, 224, 64)
                } else if cross {
                    (252, 252, 252)
                } else if lx < box_w / 2 && ly < box_h / 2 {
                    if fine_stripe {
                        (245, 58, 66)
                    } else {
                        (60, 20, 24)
                    }
                } else if lx >= box_w / 2 && ly < box_h / 2 {
                    if fine_stripe {
                        (54, 188, 250)
                    } else {
                        (16, 48, 86)
                    }
                } else if lx < box_w / 2 && ly >= box_h / 2 {
                    if fine_stripe {
                        (58, 228, 126)
                    } else {
                        (16, 68, 36)
                    }
                } else if fine_stripe {
                    (250, 152, 46)
                } else {
                    (80, 42, 12)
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

/// Creates a transparent-background V2 overlay badge PNG with a vivid magenta square
/// positioned near `(cx, cy)` so pinning it to V1's moving subject visibly carries the badge
/// across the frame.
fn write_pinned_overlay_badge_png(path: &Path, width: u32, height: u32, cx: u32, cy: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    let half = 16_u32;
    let x0 = cx.saturating_sub(half);
    let y0 = cy.saturating_sub(half);
    let x1 = (cx + half).min(width);
    let y1 = (cy + half).min(height);
    for y in y0..y1 {
        for x in x0..x1 {
            let border = x < x0 + 2 || y < y0 + 2 || x >= x1 - 2 || y >= y1 - 2;
            let px = if border {
                Rgba([255, 250, 120, 255])
            } else {
                Rgba([244, 34, 214, 255])
            };
            img.put_pixel(x, y, px);
        }
    }
    img.save(path).expect("save pinned overlay badge png");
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
        .expect("run ffmpeg frame extraction");
    assert!(
        out.status.success() && !out.stdout.is_empty(),
        "ffmpeg frame extraction failed (frame {frame_index}): {}",
        String::from_utf8_lossy(&out.stderr)
    );
    image::load_from_memory_with_format(&out.stdout, ImageFormat::Png)
        .expect("decode extracted png")
        .to_rgba8()
}

fn extract_all_mp4_frames_rgba(mp4_path: &Path, width: u32, height: u32) -> Vec<RgbaImage> {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg available");
    let out = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-i",
            mp4_path.to_str().expect("utf8 mp4 path"),
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "pipe:1",
        ])
        .output()
        .expect("decode all mp4 frames");
    assert!(
        out.status.success(),
        "ffmpeg decode all frames failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let frame_bytes = (width as usize) * (height as usize) * 4;
    out.stdout
        .chunks_exact(frame_bytes)
        .map(|chunk| RgbaImage::from_raw(width, height, chunk.to_vec()).expect("frame size"))
        .collect()
}

fn detect_red_beacon_centroid(img: &RgbaImage) -> Option<(f64, f64)> {
    let mut sum_x = 0.0_f64;
    let mut sum_y = 0.0_f64;
    let mut count = 0_u64;
    for (x, y, px) in img.enumerate_pixels() {
        if px[0] > 180 && px[1] < 95 && px[2] < 95 {
            sum_x += f64::from(x);
            sum_y += f64::from(y);
            count += 1;
        }
    }
    (count >= 16).then(|| (sum_x / (count as f64), sum_y / (count as f64)))
}

fn detect_magenta_badge_centroid(img: &RgbaImage) -> Option<(f64, f64)> {
    let mut sum_x = 0.0_f64;
    let mut sum_y = 0.0_f64;
    let mut count = 0_u64;
    for (x, y, px) in img.enumerate_pixels() {
        if px[0] > 175 && px[1] < 105 && px[2] > 155 {
            sum_x += f64::from(x);
            sum_y += f64::from(y);
            count += 1;
        }
    }
    (count >= 16).then(|| (sum_x / (count as f64), sum_y / (count as f64)))
}

fn compute_frame_to_frame_jitter_variance(centroids: &[(f64, f64)]) -> f64 {
    if centroids.len() < 3 {
        return 0.0;
    }
    let mut dxs = Vec::with_capacity(centroids.len() - 1);
    let mut dys = Vec::with_capacity(centroids.len() - 1);
    for pair in centroids.windows(2) {
        dxs.push(pair[1].0 - pair[0].0);
        dys.push(pair[1].1 - pair[0].1);
    }
    let var = |vals: &[f64]| -> f64 {
        let n = vals.len() as f64;
        let mean = vals.iter().sum::<f64>() / n;
        vals.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / n
    };
    var(&dxs) + var(&dys)
}

fn compute_psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(
        a.dimensions(),
        b.dimensions(),
        "image dimensions must match"
    );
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
    assert_eq!(
        a.dimensions(),
        b.dimensions(),
        "image dimensions must match"
    );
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

/// Measures average adjacent-pixel gradient inside a rectangular region (drops dramatically
/// when block mosaic averages pixels into uniform tiles).
fn region_mean_edge_gradient(img: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> f64 {
    let x1 = x1.min(img.width().saturating_sub(1));
    let y1 = y1.min(img.height().saturating_sub(1));
    if x1 <= x0 || y1 <= y0 {
        return 0.0;
    }
    let mut sum = 0.0_f64;
    let mut count = 0_u64;
    for y in y0..y1 {
        for x in x0..x1 {
            let p = img.get_pixel(x, y);
            let pr = img.get_pixel(x + 1, y);
            let pd = img.get_pixel(x, y + 1);
            let gx = (i32::from(p[0]) - i32::from(pr[0])).abs()
                + (i32::from(p[1]) - i32::from(pr[1])).abs()
                + (i32::from(p[2]) - i32::from(pr[2])).abs();
            let gy = (i32::from(p[0]) - i32::from(pd[0])).abs()
                + (i32::from(p[1]) - i32::from(pd[1])).abs()
                + (i32::from(p[2]) - i32::from(pd[2])).abs();
            sum += f64::from(gx + gy) / 6.0;
            count += 1;
        }
    }
    if count == 0 {
        0.0
    } else {
        sum / (count as f64)
    }
}

fn export_master_mp4(
    app: &ShitateyaApp,
    project_id: &str,
    output_path: &Path,
    width: u32,
    height: u32,
    fps: u32,
) {
    let export_spec = VideoExportSpec {
        output_path: output_path.to_string_lossy().to_string(),
        width,
        height,
        fps,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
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

fn maybe_dump_evidence(label: &str, preview_img: &RgbaImage, mp4_img: &RgbaImage) {
    if let Ok(dump_dir) = std::env::var("SHITATEYA_PARITY_450_DUMP_DIR") {
        let dump_root = PathBuf::from(dump_dir);
        let _ = fs::create_dir_all(&dump_root);
        let _ = preview_img.save(dump_root.join(format!("{label}_preview.png")));
        let _ = mp4_img.save(dump_root.join(format!("{label}_mp4.png")));
    }
}

#[test]
fn scenario_1_real_shaky_handheld_video_stabilization_persistence_and_parity() {
    let dir = TempDir::new("shaky_stab");
    let (w, h, fps, frame_count) = (320, 180, 30, 45);
    let shaky_mp4 = dir.path("shaky_handheld.mp4");
    let sht_path = dir.path("stabilized_project.sht");
    let stabilized_mp4 = dir.path("stabilized_export.mp4");

    synthesize_shaky_handheld_mp4(&shaky_mp4, w, h, fps, frame_count);

    // Measure raw shaky beacon centroid jitter across original MP4 frames
    let raw_frames = extract_all_mp4_frames_rgba(&shaky_mp4, w, h);
    assert!(raw_frames.len() >= 40, "expected >= 40 decoded raw frames");
    let raw_centroids: Vec<(f64, f64)> = raw_frames
        .iter()
        .filter_map(detect_red_beacon_centroid)
        .collect();
    assert_eq!(
        raw_centroids.len(),
        raw_frames.len(),
        "red beacon must be detected in every raw shaky frame"
    );
    let raw_jitter_var = compute_frame_to_frame_jitter_variance(&raw_centroids);
    assert!(
        raw_jitter_var > 20.0,
        "synthetic shaky video should have strong raw jitter variance (got {raw_jitter_var:.2})"
    );

    let app = ShitateyaApp::with_in_memory_presets();
    let project = app
        .create_project(
            "Handheld Stabilization 450".to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps,
                background_hex: "#000000".to_string(),
            },
            "test",
        )
        .expect("create project");
    let project_id = project.document.id;

    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("clip_shaky", "Shaky Handheld Clip", &shaky_mp4, 1_500),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add shaky clip");

    // Analyze real decoded frames from the shaky MP4
    let options = StabilizationAnalysisOptions {
        mode: StabilizationMode::Perspective,
        smoothing_kernel: StabilizationSmoothingKernel::Gaussian,
        strength: 85.0,
        camera_lock: false,
        auto_crop: true,
        max_zoom: 1.5,
    };
    let (_tl, analyzed_stab) = app
        .analyze_clip_stabilization(&project_id, "clip_shaky", &options, "test")
        .expect("analyze real shaky video stabilization");
    assert!(analyzed_stab.enabled);
    assert!(
        analyzed_stab.samples.len() >= 40,
        "expected >= 40 analyzed camera motion samples, got {}",
        analyzed_stab.samples.len()
    );
    assert!(
        analyzed_stab.applied_zoom > 1.05,
        "auto-crop zoom should scale up to hide stabilization borders (got {:.3})",
        analyzed_stab.applied_zoom
    );

    // Save `.sht` and reopen in a completely fresh ShitateyaApp instance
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
    let persisted_mt = reopened_tl
        .clip_motion_tracking("clip_shaky")
        .expect("persisted ClipMotionTrackingSpec must exist after .sht reload");
    assert_eq!(
        persisted_mt.stabilization.as_ref(),
        Some(&analyzed_stab),
        "ClipStabilizationSpec must survive .sht save/reload identically"
    );

    // Export stabilized MP4 and render Preview PNGs from reopened `.sht`
    export_master_mp4(&reopened, &reopened_id, &stabilized_mp4, w, h, fps);
    let stab_frames = extract_all_mp4_frames_rgba(&stabilized_mp4, w, h);
    assert!(stab_frames.len() >= 40, "expected >= 40 exported frames");

    // 1. Assert jitter variance drops by >= 50%
    let stab_centroids: Vec<(f64, f64)> = stab_frames
        .iter()
        .filter_map(detect_red_beacon_centroid)
        .collect();
    assert_eq!(
        stab_centroids.len(),
        stab_frames.len(),
        "red beacon must stay visible in every stabilized frame"
    );
    let stab_jitter_var = compute_frame_to_frame_jitter_variance(&stab_centroids);
    let reduction_pct = (1.0 - stab_jitter_var / raw_jitter_var) * 100.0;
    println!(
        "[Issue #450 Scenario 1] raw_jitter_var={raw_jitter_var:.2}, stab_jitter_var={stab_jitter_var:.2}, reduction={reduction_pct:.1}%, applied_zoom={:.3}x",
        analyzed_stab.applied_zoom
    );
    assert!(
        reduction_pct >= 50.0,
        "stabilization must reduce frame-to-frame jitter variance by >= 50% (got {reduction_pct:.1}%: raw={raw_jitter_var:.2}, stab={stab_jitter_var:.2})"
    );

    // 2. Assert ZERO black border pixels at all 4 corners and all 4 edges across sampled frames
    for &idx in &[0_usize, 5, 12, 22, 33, 42] {
        if idx >= stab_frames.len() {
            continue;
        }
        let img = &stab_frames[idx];
        let edge_points = [
            (0, 0),
            (w - 1, 0),
            (0, h - 1),
            (w - 1, h - 1),
            (w / 2, 0),
            (w / 2, h - 1),
            (0, h / 2),
            (w - 1, h / 2),
        ];
        for (ex, ey) in edge_points {
            let px = img.get_pixel(ex, ey);
            let luma_sum = u32::from(px[0]) + u32::from(px[1]) + u32::from(px[2]);
            assert!(
                luma_sum > 60,
                "frame {idx} edge/corner ({ex},{ey}) has black border pixel {px:?} (auto-crop failed!)"
            );
        }
    }

    // 3. Assert Preview PNG vs Exported MP4 parity (PSNR >= 35 dB & SSIM >= 0.96)
    for &(frame_idx, time_ms, label) in &[
        (9_u32, 300_u32, "stab_300ms"),
        (21_u32, 700_u32, "stab_700ms"),
        (33_u32, 1100_u32, "stab_1100ms"),
    ] {
        let preview_png = reopened
            .render_timeline_frame(&reopened_id, time_ms, None)
            .expect("render stabilized preview png");
        let preview_img = image::load_from_memory_with_format(&preview_png.bytes, ImageFormat::Png)
            .expect("decode preview png")
            .to_rgba8();
        let mp4_img = extract_mp4_frame_rgba(&stabilized_mp4, frame_idx);
        maybe_dump_evidence(label, &preview_img, &mp4_img);

        let psnr = compute_psnr_db(&preview_img, &mp4_img);
        let ssim = compute_ssim(&preview_img, &mp4_img);
        println!(
            "[Issue #450 Scenario 1 {label}] Preview vs MP4 PSNR={psnr:.2} dB, SSIM={ssim:.4}"
        );
        assert!(
            psnr >= 35.0,
            "{label}: Preview PNG vs Exported MP4 PSNR must be >= 35.0 dB (got {psnr:.2} dB)"
        );
        assert!(
            ssim >= 0.96,
            "{label}: Preview PNG vs Exported MP4 SSIM must be >= 0.96 (got {ssim:.4})"
        );
    }
}

#[test]
fn scenario_2_moving_subject_tracked_mosaic_and_pinned_overlay_parity() {
    let dir = TempDir::new("moving_track");
    let (w, h, fps, frame_count) = (320, 180, 30, 45);
    let moving_mp4 = dir.path("moving_subject.mp4");
    let badge_png = dir.path("v2_badge.png");
    let sht_mosaic = dir.path("tracked_mosaic.sht");
    let mp4_mosaic = dir.path("tracked_mosaic.mp4");
    let sht_pin = dir.path("pinned_overlay.sht");
    let mp4_pin = dir.path("pinned_overlay.mp4");

    let (initial_region, expected_centers) =
        synthesize_moving_subject_mp4(&moving_mp4, w, h, fps, frame_count);
    write_pinned_overlay_badge_png(
        &badge_png,
        w,
        h,
        (initial_region.x + initial_region.width * 0.5).round() as u32,
        (initial_region.y + initial_region.height * 0.5).round() as u32,
    );

    let app = ShitateyaApp::with_in_memory_presets();
    let project = app
        .create_project(
            "Motion Tracking 450".to_string(),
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

    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("clip_moving", "Moving Subject V1", &moving_mp4, 1_500),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add moving video clip");

    // Analyze real decoded video frames for the moving box
    let track_opts = MotionTrackAnalysisOptions {
        region: initial_region,
        ref_width: w,
        ref_height: h,
        search_radius: 24,
        attachment: Some(MotionTrackAttachmentSpec {
            target_kind: TrackingFollowTargetKind::MosaicBlur,
            target_clip_id: None,
            offset_x: 0.0,
            offset_y: 0.0,
            scale_multiplier: 1.15,
            blur_radius_px: 14.0,
            mosaic_block_px: 12,
            lock_x: false,
            lock_y: false,
        }),
    };
    let (_tl, analyzed_track) = app
        .analyze_clip_motion_track(&project_id, "clip_moving", &track_opts, "test")
        .expect("analyze real moving subject track");

    assert!(analyzed_track.enabled);
    assert!(
        analyzed_track.points.len() >= 40,
        "expected >= 40 tracked points, got {}",
        analyzed_track.points.len()
    );
    let last_pt = analyzed_track.points.last().expect("last track point");
    assert!(
        last_pt.dx > 160.0,
        "tracker must follow moving box across frame (expected dx > 160px, got {:.1}px)",
        last_pt.dx
    );
    let avg_conf = analyzed_track
        .points
        .iter()
        .map(|p| p.confidence)
        .sum::<f64>()
        / (analyzed_track.points.len() as f64);
    assert!(
        avg_conf > 0.70,
        "average tracking confidence should be > 0.70 (got {avg_conf:.3})"
    );

    // =========================================================================
    // Sub-scenario 2a: Tracked Mosaic/Blur (mosaic_blur)
    // =========================================================================
    app.save_project_to_path(&project_id, sht_mosaic.to_str().unwrap())
        .expect("save mosaic .sht");
    let reopened_mosaic = ShitateyaApp::with_in_memory_presets();
    let proj_mosaic = reopened_mosaic
        .open_project_from_path(sht_mosaic.to_str().unwrap(), "test")
        .expect("reopen mosaic .sht");
    let mosaic_id = proj_mosaic.document.id;

    export_master_mp4(&reopened_mosaic, &mosaic_id, &mp4_mosaic, w, h, fps);

    for &(frame_idx, time_ms, label) in &[
        (6_u32, 200_u32, "mosaic_200ms"),
        (36_u32, 1200_u32, "mosaic_1200ms"),
    ] {
        let orig_img = extract_mp4_frame_rgba(&moving_mp4, frame_idx);
        let preview_png = reopened_mosaic
            .render_timeline_frame(&mosaic_id, time_ms, None)
            .expect("render mosaic preview");
        let preview_img = image::load_from_memory_with_format(&preview_png.bytes, ImageFormat::Png)
            .expect("decode mosaic preview")
            .to_rgba8();
        let mp4_img = extract_mp4_frame_rgba(&mp4_mosaic, frame_idx);
        maybe_dump_evidence(label, &preview_img, &mp4_img);

        let psnr = compute_psnr_db(&preview_img, &mp4_img);
        let ssim = compute_ssim(&preview_img, &mp4_img);
        println!(
            "[Issue #450 Scenario 2a {label}] Preview vs MP4 PSNR={psnr:.2} dB, SSIM={ssim:.4}"
        );
        assert!(
            psnr >= 35.0,
            "{label}: Tracked Mosaic Preview vs MP4 PSNR must be >= 35.0 dB (got {psnr:.2} dB)"
        );
        assert!(
            ssim >= 0.96,
            "{label}: Tracked Mosaic Preview vs MP4 SSIM must be >= 0.96 (got {ssim:.4})"
        );

        // Verify mosaic visibly crushed fine detail inside the moving box at BOTH t=200ms and t=1200ms
        let (exp_cx, exp_cy) = expected_centers[frame_idx as usize];
        let bx0 = (exp_cx - 16.0).max(0.0) as u32;
        let by0 = (exp_cy - 16.0).max(0.0) as u32;
        let bx1 = (exp_cx + 16.0).min(f64::from(w)) as u32;
        let by1 = (exp_cy + 16.0).min(f64::from(h)) as u32;
        let orig_grad = region_mean_edge_gradient(&orig_img, bx0, by0, bx1, by1);
        let prev_grad = region_mean_edge_gradient(&preview_img, bx0, by0, bx1, by1);
        let mp4_grad = region_mean_edge_gradient(&mp4_img, bx0, by0, bx1, by1);
        println!(
            "[Issue #450 Scenario 2a {label}] box gradient: orig={orig_grad:.2}, preview={prev_grad:.2}, mp4={mp4_grad:.2}"
        );
        assert!(
            prev_grad < orig_grad * 0.55 && mp4_grad < orig_grad * 0.55,
            "{label}: tracked mosaic must significantly reduce fine detail gradient inside moving box (orig={orig_grad:.2}, prev={prev_grad:.2}, mp4={mp4_grad:.2})"
        );

        // Verify static upper-left background region stays sharp/untouched
        let bg_psnr = compute_psnr_db(
            &image::imageops::crop_imm(&orig_img, 4, 4, 48, 36).to_image(),
            &image::imageops::crop_imm(&mp4_img, 4, 4, 48, 36).to_image(),
        );
        assert!(
            bg_psnr >= 35.0,
            "{label}: static background outside mosaic box must stay sharp (got PSNR={bg_psnr:.2} dB)"
        );
    }

    // =========================================================================
    // Sub-scenario 2b: Pinned Overlay Clip (`sticker_image` pinned to V1 track)
    // =========================================================================
    let mut v1_track_for_pin = analyzed_track.clone();
    v1_track_for_pin.attachment.target_kind = TrackingFollowTargetKind::StickerImage;
    v1_track_for_pin.attachment.target_clip_id = Some("clip_badge".to_string());
    app.set_clip_motion_tracking(
        &project_id,
        "clip_moving",
        Some(ClipMotionTrackingSpec {
            stabilization: None,
            motion_track: Some(v1_track_for_pin),
            pin: None,
        }),
        "test",
    )
    .expect("update V1 track to sticker_image");

    app.add_timeline_clip(
        &project_id,
        "v2",
        make_clip("clip_badge", "Pinned Badge V2", &badge_png, 1_500),
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add V2 badge clip");

    app.set_clip_motion_tracking(
        &project_id,
        "clip_badge",
        Some(ClipMotionTrackingSpec {
            stabilization: None,
            motion_track: None,
            pin: Some(MotionTrackPinSpec {
                source_clip_id: "clip_moving".to_string(),
                offset_x: 0.0,
                offset_y: 0.0,
                lock_x: false,
                lock_y: false,
            }),
        }),
        "test",
    )
    .expect("pin V2 badge to V1 track");

    app.save_project_to_path(&project_id, sht_pin.to_str().unwrap())
        .expect("save pinned overlay .sht");
    let reopened_pin = ShitateyaApp::with_in_memory_presets();
    let proj_pin = reopened_pin
        .open_project_from_path(sht_pin.to_str().unwrap(), "test")
        .expect("reopen pinned overlay .sht");
    let pin_id = proj_pin.document.id;

    export_master_mp4(&reopened_pin, &pin_id, &mp4_pin, w, h, fps);

    let prev_early = image::load_from_memory_with_format(
        &reopened_pin
            .render_timeline_frame(&pin_id, 200, None)
            .expect("render early pinned preview")
            .bytes,
        ImageFormat::Png,
    )
    .expect("decode early pinned preview")
    .to_rgba8();
    let mp4_early = extract_mp4_frame_rgba(&mp4_pin, 6);
    maybe_dump_evidence("pin_200ms", &prev_early, &mp4_early);

    let prev_late = image::load_from_memory_with_format(
        &reopened_pin
            .render_timeline_frame(&pin_id, 1200, None)
            .expect("render late pinned preview")
            .bytes,
        ImageFormat::Png,
    )
    .expect("decode late pinned preview")
    .to_rgba8();
    let mp4_late = extract_mp4_frame_rgba(&mp4_pin, 36);
    maybe_dump_evidence("pin_1200ms", &prev_late, &mp4_late);

    let early_psnr = compute_psnr_db(&prev_early, &mp4_early);
    let early_ssim = compute_ssim(&prev_early, &mp4_early);
    let late_psnr = compute_psnr_db(&prev_late, &mp4_late);
    let late_ssim = compute_ssim(&prev_late, &mp4_late);
    println!(
        "[Issue #450 Scenario 2b] early PSNR={early_psnr:.2} dB (SSIM={early_ssim:.4}), late PSNR={late_psnr:.2} dB (SSIM={late_ssim:.4})"
    );
    assert!(early_psnr >= 35.0 && early_ssim >= 0.96);
    assert!(late_psnr >= 35.0 && late_ssim >= 0.96);

    let prev_c0 = detect_magenta_badge_centroid(&prev_early).expect("early badge in preview");
    let prev_c1 = detect_magenta_badge_centroid(&prev_late).expect("late badge in preview");
    let mp4_c0 = detect_magenta_badge_centroid(&mp4_early).expect("early badge in mp4");
    let mp4_c1 = detect_magenta_badge_centroid(&mp4_late).expect("late badge in mp4");

    let prev_move_x = prev_c1.0 - prev_c0.0;
    let mp4_move_x = mp4_c1.0 - mp4_c0.0;
    let expected_move_x = expected_centers[36].0 - expected_centers[6].0;
    println!(
        "[Issue #450 Scenario 2b] V2 badge move_x: preview={prev_move_x:.1}px, mp4={mp4_move_x:.1}px, expected_subject={expected_move_x:.1}px"
    );
    assert!(
        prev_move_x >= 50.0 && mp4_move_x >= 50.0,
        "V2 pinned badge must track V1 subject rightward by >= 50px (preview={prev_move_x:.1}px, mp4={mp4_move_x:.1}px)"
    );
    assert!(
        (prev_move_x - expected_move_x).abs() <= 12.0 && (mp4_move_x - expected_move_x).abs() <= 12.0,
        "V2 pinned badge motion must closely match V1 subject motion (expected={expected_move_x:.1}px, preview={prev_move_x:.1}px, mp4={mp4_move_x:.1}px)"
    );
}
