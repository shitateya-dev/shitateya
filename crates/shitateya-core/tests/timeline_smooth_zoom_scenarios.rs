//! 利用者シナリオ: 写真や動画へゆっくり寄る・引く動きを、揺れずに高精細なまま仕上げる（Issue #68）
//!
//! 正本: `docs/system/scenarios/timeline-smooth-zoom.md`
//!
//! 高精細な横長写真（4032×3024）と縦向き動画（24fps・途中から切り出し）にゆっくり寄る・引く動きを付け、
//! 実プレビュー PNG（原寸および確認画面相当の縮小幅）と実 FFmpeg MP4 書き出しの各コマについて、
//! 2 か所の白い円目印の輝度重心軌道・逆戻り回数・プレビューと書き出しの位置差・
//! 単一パス Lanczos 理想画に対するラプラシアン分散比（鮮明さ）・0.90→1.00 外枠一致・固定パン併用を検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, EasingKind,
    EncoderSpeed, KeyframeProperty, KeyframeSpec, TimelineClip, VideoEncodingSettings,
    VideoExportSpec,
};
use shitateya_core::media_binaries::{
    is_media_binary_available, resolve_media_binary, MediaBinary,
};

const CANVAS_W: u32 = 1080;
const CANVAS_H: u32 = 1920;
const FPS: u32 = 30;
const PHOTO_W: u32 = 4032;
const PHOTO_H: u32 = 3024;
const VIDEO_W: u32 = 1296;
const VIDEO_H: u32 = 2304;
const VIDEO_FPS: u32 = 24;

// 画面中心 (540, 960) から右上 (+270, -480) と左下 (-270, +480) に対応する元素材上の位置
// 4032x3024 -> 1080x1920 Cover では scale = 1920 / 3024 = 0.6349206...
// (+270 / scale, -480 / scale) = (+425.25, -756.0)
const PHOTO_TR_X: i32 = 2016 + 425;
const PHOTO_TR_Y: i32 = 1512 - 756;
const PHOTO_BL_X: i32 = 2016 - 425;
const PHOTO_BL_Y: i32 = 1512 + 756;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct Workspace {
    root: PathBuf,
}

impl Workspace {
    fn new(label: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "shitateya_smooth_zoom_{label}_{}_{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("workspace dir");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn ffmpeg_available() -> bool {
    let ok = is_media_binary_available(MediaBinary::Ffmpeg)
        && is_media_binary_available(MediaBinary::Ffprobe);
    if !ok {
        eprintln!("ffmpeg / ffprobe が無いため、実書き出しのシナリオを飛ばします");
    }
    ok
}

fn ffmpeg_cmd() -> Command {
    Command::new(
        resolve_media_binary(MediaBinary::Ffmpeg)
            .expect("ffmpeg binary")
            .path,
    )
}

fn run_ffmpeg(args: &[&str]) {
    let out = ffmpeg_cmd()
        .args(["-hide_banner", "-loglevel", "error", "-y"])
        .args(args)
        .output()
        .expect("ffmpeg runs");
    assert!(
        out.status.success(),
        "ffmpeg failed: {args:?}\n{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// 指定サイズの中立なテスト用写真を生成する。
/// 細かい模様（鮮明さ計測用）と、暗い枠の中にある右上・左下の白い円目印（重心計測用）を持つ。
fn create_test_photo_sized(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    for (x, y, px) in img.enumerate_pixels_mut() {
        // 多周波の細かい市松・斜め格子模様（縮小時の甘さ・過度な強調の両方に敏感）
        let g1 = ((x / 8) ^ (y / 8)) & 1;
        let g2 = (((x + y) / 5) ^ ((x.wrapping_sub(y)) / 5)) & 1;
        let stripe = if x % 11 < 2 || y % 11 < 2 { 1 } else { 0 };
        let base: u8 = match (g1, g2, stripe) {
            (_, _, 1) => 220,
            (1, 1, _) => 175,
            (1, 0, _) => 125,
            (0, 1, _) => 85,
            _ => 48,
        };
        let r = base;
        let g = base.saturating_sub(6).max(32);
        let b = base.saturating_add(8).min(240);
        *px = Rgba([r, g, b, 255]);
    }

    let sx = f64::from(width) / f64::from(PHOTO_W);
    let sy = f64::from(height) / f64::from(PHOTO_H);
    let box_half = (180.0 * sx).round() as i32;
    let radius = 36.0 * sx;
    draw_marker_circle(
        &mut img,
        (f64::from(PHOTO_TR_X) * sx).round() as i32,
        (f64::from(PHOTO_TR_Y) * sy).round() as i32,
        box_half,
        radius,
    );
    draw_marker_circle(
        &mut img,
        (f64::from(PHOTO_BL_X) * sx).round() as i32,
        (f64::from(PHOTO_BL_Y) * sy).round() as i32,
        box_half,
        radius,
    );

    img.save(path).expect("save test photo");
}

fn create_test_photo(path: &Path) {
    create_test_photo_sized(path, PHOTO_W, PHOTO_H);
}

fn draw_marker_circle(img: &mut RgbaImage, cx: i32, cy: i32, box_half: i32, radius: f64) {
    let (w, h) = img.dimensions();
    let x0 = (cx - box_half).max(0) as u32;
    let y0 = (cy - box_half).max(0) as u32;
    let x1 = (cx + box_half).min(w as i32) as u32;
    let y1 = (cy + box_half).min(h as i32) as u32;
    for y in y0..y1 {
        for x in x0..x1 {
            let dx = f64::from(x as i32) + 0.5 - f64::from(cx);
            let dy = f64::from(y as i32) + 0.5 - f64::from(cy);
            let dist = (dx * dx + dy * dy).sqrt();
            // 1px 幅の滑らかな縁でアンチエイリアスされた白い円
            let alpha = (radius + 0.5 - dist).clamp(0.0, 1.0);
            let v = (alpha * 255.0).round() as u8;
            img.put_pixel(x, y, Rgba([v, v, v, 255]));
        }
    }
}

/// 同じ絵柄（4032×3024 写真の中央 9:16 切り出し）から、24fps・5 秒の縦向き動画（1296×2304）を作る。
fn create_test_portrait_video(photo_path: &Path, video_path: &Path) {
    run_ffmpeg(&[
        "-loop",
        "1",
        "-framerate",
        &VIDEO_FPS.to_string(),
        "-t",
        "5.0",
        "-i",
        photo_path.to_str().expect("utf8"),
        "-vf",
        &format!(
            "scale={VIDEO_W}:{VIDEO_H}:force_original_aspect_ratio=increase:flags=lanczos,\
             crop={VIDEO_W}:{VIDEO_H},format=yuv420p"
        ),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "10",
        "-g",
        "12",
        "-pix_fmt",
        "yuv420p",
        video_path.to_str().expect("utf8"),
    ]);
}

/// 元素材から同じ構図を切り出し、Lanczos 法で一度だけ出力解像度へ縮めた理想の画（グレースケール）を作る。
fn render_ideal_lanczos_luma_sized(
    source_path: &Path,
    src_w: u32,
    src_h: u32,
    out_w: u32,
    out_h: u32,
    zoom: f64,
) -> Vec<u8> {
    let base_scale = (f64::from(out_w) / f64::from(src_w)).max(f64::from(out_h) / f64::from(src_h));
    let scale = base_scale * zoom;
    let crop_w = (f64::from(out_w) / scale).round() as u32;
    let crop_h = (f64::from(out_h) / scale).round() as u32;
    let crop_x = src_w.saturating_sub(crop_w) / 2;
    let crop_y = src_h.saturating_sub(crop_h) / 2;

    let out = ffmpeg_cmd()
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            source_path.to_str().expect("utf8"),
            "-frames:v",
            "1",
            "-vf",
            &format!(
                "crop={crop_w}:{crop_h}:{crop_x}:{crop_y},\
                 scale={out_w}:{out_h}:flags=lanczos"
            ),
            "-f",
            "rawvideo",
            "-pix_fmt",
            "gray",
            "-",
        ])
        .output()
        .expect("ideal lanczos ffmpeg");
    assert!(
        out.status.success(),
        "ideal lanczos failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(out.stdout.len(), (out_w * out_h) as usize);
    out.stdout
}

fn render_ideal_lanczos_luma(source_path: &Path, zoom: f64, is_video: bool) -> Vec<u8> {
    let (src_w, src_h) = if is_video {
        (VIDEO_W, VIDEO_H)
    } else {
        (PHOTO_W, PHOTO_H)
    };
    render_ideal_lanczos_luma_sized(source_path, src_w, src_h, CANVAS_W, CANVAS_H, zoom)
}

/// MP4 の全コマをグレースケールで一括デコードする。
fn decode_all_frames_gray_sized(mp4_path: &Path, width: u32, height: u32) -> Vec<Vec<u8>> {
    let out = ffmpeg_cmd()
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            mp4_path.to_str().expect("utf8"),
            "-f",
            "rawvideo",
            "-pix_fmt",
            "gray",
            "-",
        ])
        .output()
        .expect("decode mp4 gray");
    assert!(
        out.status.success(),
        "decode mp4 failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let frame_len = (width * height) as usize;
    assert!(
        out.stdout.len() >= frame_len,
        "decoded video has no frames: {} bytes",
        out.stdout.len()
    );
    out.stdout
        .chunks_exact(frame_len)
        .map(|chunk| chunk.to_vec())
        .collect()
}

fn decode_all_frames_gray(mp4_path: &Path) -> Vec<Vec<u8>> {
    decode_all_frames_gray_sized(mp4_path, CANVAS_W, CANVAS_H)
}

fn rgba_to_gray(img: &RgbaImage) -> Vec<u8> {
    img.pixels()
        .map(|px| {
            let y =
                0.2126 * f64::from(px[0]) + 0.7152 * f64::from(px[1]) + 0.0722 * f64::from(px[2]);
            y.clamp(0.0, 255.0).round() as u8
        })
        .collect()
}

fn render_preview_rgba(
    app: &ShitateyaApp,
    project_id: &str,
    time_ms: u32,
    max_width: Option<u32>,
) -> RgbaImage {
    let frame = app
        .render_timeline_frame(project_id, time_ms, max_width)
        .expect("preview frame renders");
    image::load_from_memory(&frame.bytes)
        .expect("decode preview png")
        .to_rgba8()
}

/// 目印の明るさで重み付けした重心（小数ピクセル・画素中心座標 `x + 0.5`）。
fn measure_centroid(
    gray: &[u8],
    width: u32,
    height: u32,
    roi_center: (f64, f64),
    roi_half: f64,
) -> (f64, f64) {
    let x0 = ((roi_center.0 - roi_half).floor() as i32).clamp(0, width as i32) as u32;
    let y0 = ((roi_center.1 - roi_half).floor() as i32).clamp(0, height as i32) as u32;
    let x1 = ((roi_center.0 + roi_half).ceil() as i32).clamp(0, width as i32) as u32;
    let y1 = ((roi_center.1 + roi_half).ceil() as i32).clamp(0, height as i32) as u32;

    let mut sum_x = 0.0;
    let mut sum_y = 0.0;
    let mut sum_w = 0.0;
    for y in y0..y1 {
        let row = (y * width) as usize;
        for x in x0..x1 {
            let v = f64::from(gray[row + x as usize]);
            if v > 40.0 {
                sum_x += (f64::from(x) + 0.5) * v;
                sum_y += (f64::from(y) + 0.5) * v;
                sum_w += v;
            }
        }
    }
    assert!(
        sum_w > 1000.0,
        "目印の白い円が見つからない: roi_center={roi_center:?}, sum_w={sum_w}"
    );
    (sum_x / sum_w, sum_y / sum_w)
}

/// 画面中央の細かい模様領域（目印の黒枠を避けた領域）のラプラシアン分散を測る。
fn laplacian_variance(gray: &[u8], width: u32, height: u32) -> f64 {
    let x0 = width * 30 / 100;
    let x1 = width * 70 / 100;
    let y0 = height * 36 / 100;
    let y1 = height * 64 / 100;
    let w = width as usize;

    let mut sum = 0.0_f64;
    let mut sum_sq = 0.0_f64;
    let mut count = 0u64;
    for y in (y0 + 1)..(y1 - 1) {
        let r0 = (y - 1) as usize * w;
        let r1 = y as usize * w;
        let r2 = (y + 1) as usize * w;
        for x in (x0 + 1)..(x1 - 1) {
            let xu = x as usize;
            let lap = -4.0 * f64::from(gray[r1 + xu])
                + f64::from(gray[r0 + xu])
                + f64::from(gray[r2 + xu])
                + f64::from(gray[r1 + xu - 1])
                + f64::from(gray[r1 + xu + 1]);
            sum += lap;
            sum_sq += lap * lap;
            count += 1;
        }
    }
    let n = count as f64;
    let mean = sum / n;
    (sum_sq / n) - mean * mean
}

/// 写真が背景より明るい（模様が入っている）外接矩形 `(left, top, right, bottom)` を測る。
fn measure_photo_bbox(
    gray: &[u8],
    width: u32,
    height: u32,
    bg_threshold: u8,
) -> (u32, u32, u32, u32) {
    let mut min_x = width;
    let mut max_x = 0u32;
    let mut min_y = height;
    let mut max_y = 0u32;
    for y in 0..height {
        let row = (y * width) as usize;
        for x in 0..width {
            if gray[row + x as usize] > bg_threshold {
                min_x = min_x.min(x);
                max_x = max_x.max(x);
                min_y = min_y.min(y);
                max_y = max_y.max(y);
            }
        }
    }
    assert!(min_x < max_x && min_y < max_y, "写真の外枠が検出できない");
    (min_x, min_y, max_x, max_y)
}

fn eval_zoom(z0: f64, z1: f64, easing: EasingKind, local_ms: f64, duration_ms: f64) -> f64 {
    let u = (local_ms / duration_ms).clamp(0.0, 1.0);
    z0 + (z1 - z0) * easing.apply(u)
}

struct TrajectoryCheck<'a> {
    label: &'a str,
    points: &'a [(f64, f64)],
    zoom_center: (f64, f64),
    z0: f64,
    z1: f64,
    easing: EasingKind,
    duration_ms: f64,
    frame_times_ms: &'a [f64],
    max_err_px: f64,
    /// `true` なら中心から外向き、`false` なら中心へ内向き。
    outward: bool,
    /// 圧縮ノイズ等で微小ステップを許容する最小真移動量（px）。0.0 なら全コマ厳密単調。
    min_expected_step_for_strict_check: f64,
}

fn assert_smooth_trajectory(check: &TrajectoryCheck<'_>) {
    assert!(check.points.len() >= 2);
    let p0 = check.points[0];
    let (cx, cy) = check.zoom_center;

    let mut max_err = 0.0_f64;
    let mut reversals = 0usize;
    let mut stalls = 0usize;

    let radial = |p: (f64, f64)| (p.0 - cx).hypot(p.1 - cy);
    let r0 = radial(p0);

    for i in 0..check.points.len() {
        let z = eval_zoom(
            check.z0,
            check.z1,
            check.easing,
            check.frame_times_ms[i],
            check.duration_ms,
        );
        let ix = cx + (p0.0 - cx) * z / check.z0;
        let iy = cy + (p0.1 - cy) * z / check.z0;
        let err = (check.points[i].0 - ix).hypot(check.points[i].1 - iy);
        if err > max_err {
            max_err = err;
        }
        if i > 0 {
            let z_prev = eval_zoom(
                check.z0,
                check.z1,
                check.easing,
                check.frame_times_ms[i - 1],
                check.duration_ms,
            );
            let expected_dr = (r0 * (z - z_prev) / check.z0).abs();
            let actual_dr = radial(check.points[i]) - radial(check.points[i - 1]);
            let signed_dr = if check.outward { actual_dr } else { -actual_dr };
            if expected_dr >= check.min_expected_step_for_strict_check {
                if signed_dr < 0.0 {
                    reversals += 1;
                } else if signed_dr == 0.0 {
                    stalls += 1;
                }
            }
        }
    }

    assert_eq!(
        reversals, 0,
        "[{}] 逆向きの動きが {reversals} 回発生した (stalls={stalls}, max_err={max_err:.3}px)",
        check.label
    );
    assert_eq!(
        stalls, 0,
        "[{}] その場の足踏みが {stalls} 回発生した (max_err={max_err:.3}px)",
        check.label
    );
    assert!(
        max_err <= check.max_err_px,
        "[{}] 理想の軌道からの最大誤差 {max_err:.3}px が許容値 {:.3}px を超えた",
        check.label,
        check.max_err_px
    );
    eprintln!(
        "  [PASS] {}: rev=0 stalls=0 max_err={max_err:.3}px (limit {:.2}px)",
        check.label, check.max_err_px
    );
}

fn assert_sharpness_band(label: &str, measured: f64, ideal: f64) {
    let ratio = measured / ideal;
    assert!(
        (0.90..=1.10).contains(&ratio),
        "[{label}] 鮮明さ比 {ratio:.3} ({measured:.1} / ideal {ideal:.1}) が 0.90〜1.10 の範囲外"
    );
    eprintln!(
        "  [PASS] {label}: sharpness={measured:.1} / ideal={ideal:.1} ({:.1}%)",
        ratio * 100.0
    );
}

fn create_vertical_project_sized(
    app: &ShitateyaApp,
    name: &str,
    width: u32,
    height: u32,
) -> String {
    let created = app
        .create_project(
            name.to_string(),
            CanvasSpec {
                width,
                height,
                fps: FPS,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("create project");
    created.document.id
}

fn create_vertical_project(app: &ShitateyaApp, name: &str) -> String {
    create_vertical_project_sized(app, name, CANVAS_W, CANVAS_H)
}

fn add_zoom_keyframes(
    app: &ShitateyaApp,
    project_id: &str,
    clip_id: &str,
    duration_ms: u32,
    z0: f64,
    z1: f64,
    easing: EasingKind,
) {
    app.upsert_clip_keyframe(
        project_id,
        "v1",
        clip_id,
        KeyframeSpec {
            id: format!("{clip_id}_z0"),
            property: KeyframeProperty::Zoom,
            time_ms: 0,
            value: z0,
            easing,
        },
        "gui",
    )
    .expect("zoom kf 0");
    app.upsert_clip_keyframe(
        project_id,
        "v1",
        clip_id,
        KeyframeSpec {
            id: format!("{clip_id}_z1"),
            property: KeyframeProperty::Zoom,
            time_ms: duration_ms,
            value: z1,
            easing,
        },
        "gui",
    )
    .expect("zoom kf 1");
}

fn export_mp4_hq_sized(
    app: &ShitateyaApp,
    project_id: &str,
    out_path: &Path,
    width: u32,
    height: u32,
) {
    let outcome = app
        .export_video_with_encoding(
            project_id,
            &VideoExportSpec {
                output_path: out_path.to_string_lossy().to_string(),
                width,
                height,
                fps: FPS,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
            &VideoEncodingSettings {
                crf: Some(16),
                encoder_preset: Some(EncoderSpeed::Fast),
                ..VideoEncodingSettings::default()
            },
        )
        .expect("export video (hq) succeeds");
    assert!(outcome.executed_ffmpeg, "ffmpeg must actually execute");
}

fn export_mp4_hq(app: &ShitateyaApp, project_id: &str, out_path: &Path) {
    export_mp4_hq_sized(app, project_id, out_path, CANVAS_W, CANVAS_H);
}

#[test]
fn scenario_smooth_zoom_photo_and_video_preview_and_export() {
    if !ffmpeg_available() {
        return;
    }

    let ws = Workspace::new("main_flow");
    // 4032×3024 の無圧縮ロスレス BMP（デバッグビルドでの PNG 復号負荷を避けつつ同一画素・同一静止画経路を通す）
    let photo = ws.path("photo_4032x3024.bmp");
    let video = ws.path("portrait_24fps.mp4");
    create_test_photo(&photo);
    create_test_portrait_video(&photo, &video);

    let app = ShitateyaApp::new();
    let project_id = create_vertical_project(&app, "ゆっくり寄る思い出ムービー");

    // 1. 横長の高精細な写真を置く（5 秒で 1.00 -> 1.07 と同じ超低速レート 0.014/秒 で 1 秒・30 コマ寄る）
    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "clip_photo".to_string(),
            name: "高精細写真".to_string(),
            source_path: photo.to_string_lossy().to_string(),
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
        "gui",
    )
    .expect("add photo clip");
    // 5 秒で 1.00 -> 1.07 に寄るキーフレームと同じ 1 コマあたり倍率変化 (+0.000467/frame)
    add_zoom_keyframes(
        &app,
        &project_id,
        "clip_photo",
        5_000,
        1.00,
        1.07,
        EasingKind::Linear,
    );

    // 2. 24fps の縦向き動画を途中 (2 秒目) から切り出して 1 秒目から 1 秒置き、1.00 -> 1.07 (EaseInOut) で寄る
    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "clip_video".to_string(),
            name: "縦向き動画24fps".to_string(),
            source_path: video.to_string_lossy().to_string(),
            start_ms: 1_000,
            duration_ms: 1_000,
            source_in_ms: 2_000,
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
        "gui",
    )
    .expect("add video clip");
    add_zoom_keyframes(
        &app,
        &project_id,
        "clip_video",
        1_000,
        1.00,
        1.07,
        EasingKind::EaseInOut,
    );

    // 2.5 写真の寄りきり時点（1.07 倍）と途中時点（1.035 倍）の原寸 4032×3024 -> 1080×1920 鮮明さ検証クリップ
    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "clip_photo_zoomed".to_string(),
            name: "寄りきり写真".to_string(),
            source_path: photo.to_string_lossy().to_string(),
            start_ms: 2_000,
            duration_ms: 200,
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
        "gui",
    )
    .expect("add zoomed photo clip");
    add_zoom_keyframes(
        &app,
        &project_id,
        "clip_photo_zoomed",
        200,
        1.035,
        1.07,
        EasingKind::Linear,
    );

    // 3. 動画を書き出し、全 66 コマ (写真 30 コマ + 動画 30 コマ + 寄りきり写真 6 コマ) を復号して計測する
    let mp4_path = ws.path("smooth_zoom.mp4");
    export_mp4_hq(&app, &project_id, &mp4_path);
    let export_frames = decode_all_frames_gray(&mp4_path);
    assert!(
        export_frames.len() >= 66,
        "2.2 秒・30fps なので 66 コマ以上必要: got {}",
        export_frames.len()
    );

    let center = (f64::from(CANVAS_W) * 0.5, f64::from(CANVAS_H) * 0.5);
    let tr_roi = (820.0, 465.0);
    let bl_roi = (260.0, 1455.0);
    let roi_half = 60.0;

    let photo_times_ms: Vec<f64> = (0..30)
        .map(|k| f64::from(k) * 1_000.0 / f64::from(FPS))
        .collect();

    // 書き出し・写真クリップ（30 コマ・5 秒 1.00->1.07 相当の超低速ズーム）の右上・左下目印
    let exp_photo_tr: Vec<(f64, f64)> = (0..30)
        .map(|k| measure_centroid(&export_frames[k], CANVAS_W, CANVAS_H, tr_roi, roi_half))
        .collect();
    let exp_photo_bl: Vec<(f64, f64)> = (0..30)
        .map(|k| measure_centroid(&export_frames[k], CANVAS_W, CANVAS_H, bl_roi, roi_half))
        .collect();

    assert_smooth_trajectory(&TrajectoryCheck {
        label: "書き出し・写真・右上目印（30コマ・5秒1.00->1.07速度）",
        points: &exp_photo_tr,
        zoom_center: center,
        z0: 1.00,
        z1: 1.07,
        easing: EasingKind::Linear,
        duration_ms: 5_000.0,
        frame_times_ms: &photo_times_ms,
        max_err_px: 0.75,
        outward: true,
        min_expected_step_for_strict_check: 0.0,
    });
    assert_smooth_trajectory(&TrajectoryCheck {
        label: "書き出し・写真・左下目印（30コマ・5秒1.00->1.07速度）",
        points: &exp_photo_bl,
        zoom_center: center,
        z0: 1.00,
        z1: 1.07,
        easing: EasingKind::Linear,
        duration_ms: 5_000.0,
        frame_times_ms: &photo_times_ms,
        max_err_px: 0.75,
        outward: true,
        min_expected_step_for_strict_check: 0.0,
    });

    // 書き出し・動画クリップ（1s〜2s、全 30 コマ、EaseInOut）の右上・左下目印
    let video_times_ms: Vec<f64> = (0..30)
        .map(|k| f64::from(k) * 1_000.0 / f64::from(FPS))
        .collect();
    let exp_video_tr: Vec<(f64, f64)> = (0..30)
        .map(|k| measure_centroid(&export_frames[30 + k], CANVAS_W, CANVAS_H, tr_roi, roi_half))
        .collect();
    let exp_video_bl: Vec<(f64, f64)> = (0..30)
        .map(|k| measure_centroid(&export_frames[30 + k], CANVAS_W, CANVAS_H, bl_roi, roi_half))
        .collect();

    assert_smooth_trajectory(&TrajectoryCheck {
        label: "書き出し・24fps動画・右上目印（全30コマ・EaseInOut）",
        points: &exp_video_tr,
        zoom_center: center,
        z0: 1.00,
        z1: 1.07,
        easing: EasingKind::EaseInOut,
        duration_ms: 1_000.0,
        frame_times_ms: &video_times_ms,
        max_err_px: 0.75,
        outward: true,
        min_expected_step_for_strict_check: 0.05,
    });
    assert_smooth_trajectory(&TrajectoryCheck {
        label: "書き出し・24fps動画・左下目印（全30コマ・EaseInOut）",
        points: &exp_video_bl,
        zoom_center: center,
        z0: 1.00,
        z1: 1.07,
        easing: EasingKind::EaseInOut,
        duration_ms: 1_000.0,
        frame_times_ms: &video_times_ms,
        max_err_px: 0.75,
        outward: true,
        min_expected_step_for_strict_check: 0.05,
    });

    // 4. プレビュー（原寸 1080×1920）で写真クリップ 30 コマの時刻を確かめ、書き出しとの一致も検証
    let mut prev_photo_tr_30 = Vec::new();
    let mut prev_photo_bl_30 = Vec::new();
    let mut prev_photo_times_30 = Vec::new();

    for k in 0..30usize {
        let t_ms = (f64::from(k as u32) * 1_000.0 / f64::from(FPS)).round() as u32;
        let img = render_preview_rgba(&app, &project_id, t_ms, None);
        let gray = rgba_to_gray(&img);
        let tr = measure_centroid(&gray, CANVAS_W, CANVAS_H, tr_roi, roi_half);
        let bl = measure_centroid(&gray, CANVAS_W, CANVAS_H, bl_roi, roi_half);

        // プレビューと書き出しの同じ時刻の位置差が幅の 0.1%（1.08px）以内
        let parity_tr = (tr.0 - exp_photo_tr[k].0).hypot(tr.1 - exp_photo_tr[k].1);
        let parity_bl = (bl.0 - exp_photo_bl[k].0).hypot(bl.1 - exp_photo_bl[k].1);
        let max_parity_px = f64::from(CANVAS_W) * 0.001;
        assert!(
            parity_tr <= max_parity_px && parity_bl <= max_parity_px,
            "写真コマ {k}: プレビューと書き出しの差が大きい tr={parity_tr:.3}px bl={parity_bl:.3}px (上限 {max_parity_px:.3}px)"
        );

        prev_photo_tr_30.push(tr);
        prev_photo_bl_30.push(bl);
        prev_photo_times_30.push(f64::from(t_ms));
    }

    assert_smooth_trajectory(&TrajectoryCheck {
        label: "プレビュー・写真・右上目印（30コマ）",
        points: &prev_photo_tr_30,
        zoom_center: center,
        z0: 1.00,
        z1: 1.07,
        easing: EasingKind::Linear,
        duration_ms: 5_000.0,
        frame_times_ms: &prev_photo_times_30,
        max_err_px: 0.5,
        outward: true,
        min_expected_step_for_strict_check: 0.0,
    });
    assert_smooth_trajectory(&TrajectoryCheck {
        label: "プレビュー・写真・左下目印（30コマ）",
        points: &prev_photo_bl_30,
        zoom_center: center,
        z0: 1.00,
        z1: 1.07,
        easing: EasingKind::Linear,
        duration_ms: 5_000.0,
        frame_times_ms: &prev_photo_times_30,
        max_err_px: 0.5,
        outward: true,
        min_expected_step_for_strict_check: 0.0,
    });

    // プレビュー（確認画面相当の縮小幅 540×960）でも書き出しと幅比 0.1% 以内で一致すること
    for &k in &[0usize, 15, 29] {
        let t_ms = (f64::from(k as u32) * 1_000.0 / f64::from(FPS)).round() as u32;
        let small = render_preview_rgba(&app, &project_id, t_ms, Some(540));
        assert_eq!(small.width(), 540);
        assert_eq!(small.height(), 960);
        let gray = rgba_to_gray(&small);
        let tr = measure_centroid(&gray, 540, 960, (tr_roi.0 * 0.5, tr_roi.1 * 0.5), 28.0);
        let bl = measure_centroid(&gray, 540, 960, (bl_roi.0 * 0.5, bl_roi.1 * 0.5), 28.0);
        let dx_tr = (tr.0 / 540.0 - exp_photo_tr[k].0 / f64::from(CANVAS_W)).abs();
        let dy_tr = (tr.1 / 960.0 - exp_photo_tr[k].1 / f64::from(CANVAS_H)).abs();
        let dx_bl = (bl.0 / 540.0 - exp_photo_bl[k].0 / f64::from(CANVAS_W)).abs();
        let dy_bl = (bl.1 / 960.0 - exp_photo_bl[k].1 / f64::from(CANVAS_H)).abs();
        assert!(
            dx_tr <= 0.001 && dy_tr <= 0.001 && dx_bl <= 0.001 && dy_bl <= 0.001,
            "縮小プレビュー(540幅) コマ {k} の書き出し差が幅比 0.1% 超: tr=({dx_tr:.5},{dy_tr:.5}) bl=({dx_bl:.5},{dy_bl:.5})"
        );
    }

    // プレビュー・動画クリップ（1s〜2s、加速区間 10 コマ＋寄りきり末尾）
    let mut prev_video_tr = Vec::new();
    let mut prev_video_times = Vec::new();
    let mut prev_video_end_gray = Vec::new();
    for k in (10usize..20).chain([29usize]) {
        let local_ms = (f64::from(k as u32) * 1_000.0 / f64::from(FPS)).round() as u32;
        let img = render_preview_rgba(&app, &project_id, 1_000 + local_ms, None);
        let gray = rgba_to_gray(&img);
        let tr = measure_centroid(&gray, CANVAS_W, CANVAS_H, tr_roi, roi_half);
        let parity = (tr.0 - exp_video_tr[k].0).hypot(tr.1 - exp_video_tr[k].1);
        assert!(
            parity <= f64::from(CANVAS_W) * 0.001,
            "動画コマ {k}: プレビューと書き出しの差が大きい {parity:.3}px"
        );
        if k < 20 {
            prev_video_tr.push(tr);
            prev_video_times.push(f64::from(local_ms));
        } else {
            prev_video_end_gray = gray;
        }
    }
    let z_video_start = eval_zoom(
        1.00,
        1.07,
        EasingKind::EaseInOut,
        prev_video_times[0],
        1_000.0,
    );
    let mut vid_reversals = 0usize;
    let mut vid_max_err = 0.0_f64;
    let vp0 = prev_video_tr[0];
    for i in 0..prev_video_tr.len() {
        let z = eval_zoom(
            1.00,
            1.07,
            EasingKind::EaseInOut,
            prev_video_times[i],
            1_000.0,
        );
        let ix = center.0 + (vp0.0 - center.0) * z / z_video_start;
        let iy = center.1 + (vp0.1 - center.1) * z / z_video_start;
        vid_max_err = vid_max_err.max((prev_video_tr[i].0 - ix).hypot(prev_video_tr[i].1 - iy));
        if i > 0 {
            let r_prev =
                (prev_video_tr[i - 1].0 - center.0).hypot(prev_video_tr[i - 1].1 - center.1);
            let r_curr = (prev_video_tr[i].0 - center.0).hypot(prev_video_tr[i].1 - center.1);
            if r_curr <= r_prev {
                vid_reversals += 1;
            }
        }
    }
    assert_eq!(
        vid_reversals, 0,
        "プレビュー・動画で逆戻り・足踏みが {vid_reversals} 回"
    );
    assert!(
        vid_max_err <= 0.5,
        "プレビュー・動画の軌道誤差 {vid_max_err:.3}px > 0.5px"
    );

    // 5. 鮮明さ検証（原寸 4032×3024 写真の途中 1.035 倍・寄りきり 1.07 倍、および動画寄りきり 1.07 倍）
    let ideal_photo_mid = laplacian_variance(
        &render_ideal_lanczos_luma(&photo, 1.035, false),
        CANVAS_W,
        CANVAS_H,
    );
    let ideal_photo_end = laplacian_variance(
        &render_ideal_lanczos_luma(&photo, 1.07, false),
        CANVAS_W,
        CANVAS_H,
    );
    let ideal_video_end = laplacian_variance(
        &render_ideal_lanczos_luma(&video, 1.07, true),
        CANVAS_W,
        CANVAS_H,
    );

    let prev_photo_mid_gray = rgba_to_gray(&render_preview_rgba(&app, &project_id, 2_000, None));
    let prev_photo_end_gray = rgba_to_gray(&render_preview_rgba(&app, &project_id, 2_167, None));

    assert_sharpness_band(
        "プレビュー・写真・途中(1.035倍・4032x3024->1080x1920)",
        laplacian_variance(&prev_photo_mid_gray, CANVAS_W, CANVAS_H),
        ideal_photo_mid,
    );
    assert_sharpness_band(
        "書き出し・写真・途中(1.035倍・4032x3024->1080x1920)",
        laplacian_variance(&export_frames[60], CANVAS_W, CANVAS_H),
        ideal_photo_mid,
    );
    assert_sharpness_band(
        "プレビュー・写真・寄りきり(1.07倍・4032x3024->1080x1920)",
        laplacian_variance(&prev_photo_end_gray, CANVAS_W, CANVAS_H),
        ideal_photo_end,
    );
    assert_sharpness_band(
        "書き出し・写真・寄りきり(1.07倍・4032x3024->1080x1920)",
        laplacian_variance(&export_frames[65], CANVAS_W, CANVAS_H),
        ideal_photo_end,
    );
    assert_sharpness_band(
        "プレビュー・動画・寄りきり(1.07倍)",
        laplacian_variance(&prev_video_end_gray, CANVAS_W, CANVAS_H),
        ideal_video_end,
    );
    assert_sharpness_band(
        "書き出し・動画・寄りきり(1.07倍)",
        laplacian_variance(&export_frames[59], CANVAS_W, CANVAS_H),
        ideal_video_end,
    );
}

#[test]
fn scenario_smooth_zoom_variations_zoom_out_subcanvas_and_fixed_pan() {
    if !ffmpeg_available() {
        return;
    }

    let ws = Workspace::new("variations");
    // 同じ縦横比・同じ縮小倍率 (2016×1512 -> 540×960) でやり直し 3 系統を高速検証する
    let var_w: u32 = 540;
    let var_h: u32 = 960;
    let src_w: u32 = 2016;
    let src_h: u32 = 1512;
    let photo = ws.path("photo_2016x1512.bmp");
    create_test_photo_sized(&photo, src_w, src_h);
    let ideal_107 = laplacian_variance(
        &render_ideal_lanczos_luma_sized(&photo, src_w, src_h, var_w, var_h, 1.07),
        var_w,
        var_h,
    );

    let center = (f64::from(var_w) * 0.5, f64::from(var_h) * 0.5);
    let tr_roi = (410.0, 232.5);
    let bl_roi = (130.0, 727.5);
    let roi_half = 32.0;

    // --- やり直し 1: 引く動き (1.07 -> 1.00) ---
    {
        let app = ShitateyaApp::new();
        let pid = create_vertical_project_sized(&app, "引く動き", var_w, var_h);
        app.add_timeline_clip(
            &pid,
            "v1",
            TimelineClip {
                id: "clip_out".to_string(),
                name: "引く写真".to_string(),
                source_path: photo.to_string_lossy().to_string(),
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
            "gui",
        )
        .expect("add clip");
        add_zoom_keyframes(
            &app,
            &pid,
            "clip_out",
            1_000,
            1.07,
            1.00,
            EasingKind::Linear,
        );

        let mp4 = ws.path("zoom_out.mp4");
        export_mp4_hq_sized(&app, &pid, &mp4, var_w, var_h);
        let frames = decode_all_frames_gray_sized(&mp4, var_w, var_h);
        assert!(frames.len() >= 30);

        let times: Vec<f64> = (0..30)
            .map(|k| f64::from(k) * 1_000.0 / f64::from(FPS))
            .collect();
        let exp_tr: Vec<(f64, f64)> = (0..30)
            .map(|k| measure_centroid(&frames[k], var_w, var_h, tr_roi, roi_half))
            .collect();
        let exp_bl: Vec<(f64, f64)> = (0..30)
            .map(|k| measure_centroid(&frames[k], var_w, var_h, bl_roi, roi_half))
            .collect();

        assert_smooth_trajectory(&TrajectoryCheck {
            label: "書き出し・引く動き・右上目印",
            points: &exp_tr,
            zoom_center: center,
            z0: 1.07,
            z1: 1.00,
            easing: EasingKind::Linear,
            duration_ms: 1_000.0,
            frame_times_ms: &times,
            max_err_px: 0.75,
            outward: false,
            min_expected_step_for_strict_check: 0.0,
        });
        assert_smooth_trajectory(&TrajectoryCheck {
            label: "書き出し・引く動き・左下目印",
            points: &exp_bl,
            zoom_center: center,
            z0: 1.07,
            z1: 1.00,
            easing: EasingKind::Linear,
            duration_ms: 1_000.0,
            frame_times_ms: &times,
            max_err_px: 0.75,
            outward: false,
            min_expected_step_for_strict_check: 0.0,
        });

        let mut prev_tr = Vec::new();
        let mut prev_times = Vec::new();
        let mut prev_start_gray = Vec::new();
        for (k, exp_pt) in exp_tr.iter().enumerate().take(10) {
            let t_ms = (f64::from(k as u32) * 1_000.0 / f64::from(FPS)).round() as u32;
            let gray = rgba_to_gray(&render_preview_rgba(&app, &pid, t_ms, None));
            let tr = measure_centroid(&gray, var_w, var_h, tr_roi, roi_half);
            let parity = (tr.0 - exp_pt.0).hypot(tr.1 - exp_pt.1);
            assert!(
                parity <= f64::from(var_w) * 0.001,
                "引く動き コマ {k}: プレビュー・書き出し差 {parity:.3}px"
            );
            prev_tr.push(tr);
            prev_times.push(f64::from(t_ms));
            if k == 0 {
                prev_start_gray = gray;
            }
        }
        assert_smooth_trajectory(&TrajectoryCheck {
            label: "プレビュー・引く動き・右上目印",
            points: &prev_tr,
            zoom_center: center,
            z0: 1.07,
            z1: 1.00,
            easing: EasingKind::Linear,
            duration_ms: 1_000.0,
            frame_times_ms: &prev_times,
            max_err_px: 0.5,
            outward: false,
            min_expected_step_for_strict_check: 0.0,
        });
        assert_sharpness_band(
            "プレビュー・引く動き・始まり(1.07倍)",
            laplacian_variance(&prev_start_gray, var_w, var_h),
            ideal_107,
        );
        assert_sharpness_band(
            "書き出し・引く動き・始まり(1.07倍)",
            laplacian_variance(&frames[0], var_w, var_h),
            ideal_107,
        );
    }

    // --- やり直し 2: 画面より小さく始めて全面まで寄る (0.90 -> 1.00) ---
    {
        let app = ShitateyaApp::new();
        let pid = create_vertical_project_sized(&app, "0.90から全面へ", var_w, var_h);
        app.add_timeline_clip(
            &pid,
            "v1",
            TimelineClip {
                id: "clip_sub".to_string(),
                name: "縮小開始".to_string(),
                source_path: photo.to_string_lossy().to_string(),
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
            ClipPlacementMode::Append,
            "gui",
        )
        .expect("add clip");
        add_zoom_keyframes(&app, &pid, "clip_sub", 500, 0.90, 1.00, EasingKind::Linear);

        let mp4 = ws.path("subcanvas.mp4");
        export_mp4_hq_sized(&app, &pid, &mp4, var_w, var_h);
        let frames = decode_all_frames_gray_sized(&mp4, var_w, var_h);
        assert!(frames.len() >= 15);

        let prev_start = rgba_to_gray(&render_preview_rgba(&app, &pid, 0, None));
        let prev_mid = rgba_to_gray(&render_preview_rgba(&app, &pid, 233, None));
        let prev_end = rgba_to_gray(&render_preview_rgba(&app, &pid, 467, None));

        // 始まり (0.90): 四隅に背景色（黒）が見え、外枠がプレビューと書き出しで幅比 0.2% 以内
        let max_box_diff = (f64::from(var_w) * 0.002).ceil() as u32;
        for (label, prev, exp) in [
            ("0.90始まり", &prev_start, &frames[0]),
            ("0.95途中", &prev_mid, &frames[7]),
            ("1.00終わり", &prev_end, &frames[14]),
        ] {
            let pb = measure_photo_bbox(prev, var_w, var_h, 20);
            let eb = measure_photo_bbox(exp, var_w, var_h, 20);
            assert!(
                pb.0.abs_diff(eb.0) <= max_box_diff
                    && pb.1.abs_diff(eb.1) <= max_box_diff
                    && pb.2.abs_diff(eb.2) <= max_box_diff
                    && pb.3.abs_diff(eb.3) <= max_box_diff,
                "[{label}] 写真の外枠がプレビュー {pb:?} と書き出し {eb:?} で一致しない (許容 {max_box_diff}px)"
            );
        }

        let start_box = measure_photo_bbox(&frames[0], var_w, var_h, 20);
        assert!(
            start_box.0 >= 22
                && start_box.1 >= 40
                && start_box.2 <= var_w - 22
                && start_box.3 <= var_h - 40,
            "0.90倍の始まりで写真の周りに背景が見えていない: bbox={start_box:?}"
        );
        let end_box = measure_photo_bbox(&frames[14], var_w, var_h, 20);
        assert!(
            end_box.0 <= 3 && end_box.1 <= 5 && end_box.2 >= var_w - 4 && end_box.3 >= var_h - 6,
            "1.00倍の終わりで画面いっぱいになっていない: bbox={end_box:?}"
        );
    }

    // --- やり直し 3: 少し横へずらした構図（固定パン）で寄る ---
    {
        let pan_x = 0.04;
        let panned_center = (f64::from(var_w) * (0.5 + pan_x), f64::from(var_h) * 0.5);
        let panned_tr_roi = (tr_roi.0 + f64::from(var_w) * pan_x, tr_roi.1);
        let panned_bl_roi = (bl_roi.0 + f64::from(var_w) * pan_x, bl_roi.1);

        let app = ShitateyaApp::new();
        let pid = create_vertical_project_sized(&app, "固定パン併用ズーム", var_w, var_h);
        app.add_timeline_clip(
            &pid,
            "v1",
            TimelineClip {
                id: "clip_pan".to_string(),
                name: "少し横ずらし".to_string(),
                source_path: photo.to_string_lossy().to_string(),
                start_ms: 0,
                duration_ms: 600,
                source_in_ms: 0,
                transform: ClipTransform {
                    pan_x,
                    ..ClipTransform::default()
                },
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
            "gui",
        )
        .expect("add clip");
        add_zoom_keyframes(&app, &pid, "clip_pan", 600, 1.00, 1.07, EasingKind::Linear);

        let mp4 = ws.path("fixed_pan.mp4");
        export_mp4_hq_sized(&app, &pid, &mp4, var_w, var_h);
        let frames = decode_all_frames_gray_sized(&mp4, var_w, var_h);
        assert!(frames.len() >= 18);

        let times: Vec<f64> = (0..18)
            .map(|k| f64::from(k) * 1_000.0 / f64::from(FPS))
            .collect();
        let exp_tr: Vec<(f64, f64)> = (0..18)
            .map(|k| measure_centroid(&frames[k], var_w, var_h, panned_tr_roi, roi_half))
            .collect();
        let exp_bl: Vec<(f64, f64)> = (0..18)
            .map(|k| measure_centroid(&frames[k], var_w, var_h, panned_bl_roi, roi_half))
            .collect();

        assert_smooth_trajectory(&TrajectoryCheck {
            label: "書き出し・固定パン・右上目印",
            points: &exp_tr,
            zoom_center: panned_center,
            z0: 1.00,
            z1: 1.07,
            easing: EasingKind::Linear,
            duration_ms: 600.0,
            frame_times_ms: &times,
            max_err_px: 0.75,
            outward: true,
            min_expected_step_for_strict_check: 0.0,
        });
        assert_smooth_trajectory(&TrajectoryCheck {
            label: "書き出し・固定パン・左下目印",
            points: &exp_bl,
            zoom_center: panned_center,
            z0: 1.00,
            z1: 1.07,
            easing: EasingKind::Linear,
            duration_ms: 600.0,
            frame_times_ms: &times,
            max_err_px: 0.75,
            outward: true,
            min_expected_step_for_strict_check: 0.0,
        });

        let mut prev_tr = Vec::new();
        let mut prev_times = Vec::new();
        for (k, exp_pt) in exp_tr.iter().enumerate().take(10) {
            let t_ms = (f64::from(k as u32) * 1_000.0 / f64::from(FPS)).round() as u32;
            let gray = rgba_to_gray(&render_preview_rgba(&app, &pid, t_ms, None));
            let tr = measure_centroid(&gray, var_w, var_h, panned_tr_roi, roi_half);
            let parity = (tr.0 - exp_pt.0).hypot(tr.1 - exp_pt.1);
            assert!(
                parity <= f64::from(var_w) * 0.001,
                "固定パン コマ {k}: プレビュー・書き出し差 {parity:.3}px"
            );
            prev_tr.push(tr);
            prev_times.push(f64::from(t_ms));
        }
        assert_smooth_trajectory(&TrajectoryCheck {
            label: "プレビュー・固定パン・右上目印",
            points: &prev_tr,
            zoom_center: panned_center,
            z0: 1.00,
            z1: 1.07,
            easing: EasingKind::Linear,
            duration_ms: 600.0,
            frame_times_ms: &prev_times,
            max_err_px: 0.5,
            outward: true,
            min_expected_step_for_strict_check: 0.0,
        });
    }
}
