use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::app::{ClipTrimPatch, ShitateyaApp};
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTrackMatteSpec, ClipTransform,
    EasingKind, EncoderSpeed, ExportQuality, KeyframeProperty, KeyframeSpec, PreviewCachePlanner,
    PreviewCacheSegmentState, SubtitleCue, SubtitleStyle, TimelineClip, TimelineSequence,
    TrackKind, TrackMatteMode, VideoEncodingSettings, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static TEST_COUNTER: AtomicU64 = AtomicU64::new(1);

struct TempDirGuard {
    dir: PathBuf,
}

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let id = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("shitateya_{prefix}_{}_{}", std::process::id(), id));
        fs::create_dir_all(&dir).expect("create temp dir");
        Self { dir }
    }

    fn path(&self) -> &Path {
        &self.dir
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn make_clip(id: &str, name: &str, path: &Path, start_ms: u32, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: path.to_string_lossy().to_string(),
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
    let img = RgbaImage::from_pixel(w, h, Rgba([18, 26, 52, 255]));
    img.save(path).expect("save bg png");
}

fn write_fill_landscape_png(path: &Path, w: u32, h: u32) {
    let mut img = RgbaImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let fx = f64::from(x) / f64::from(w.max(1));
            let fy = f64::from(y) / f64::from(h.max(1));
            let wave = ((fx * 6.0).sin() * 14.0) as i32;
            let px = if fy < 0.5 {
                let r = (224 + wave).clamp(190, 248) as u8;
                let g = (158 + (fy * 40.0) as i32).clamp(130, 210) as u8;
                let b = (52 + (fx * 24.0) as i32).clamp(35, 90) as u8;
                Rgba([r, g, b, 255])
            } else {
                let r = (58 + (fx * 26.0) as i32).clamp(40, 100) as u8;
                let g = (182 + wave).clamp(150, 215) as u8;
                let b = (92 + ((1.0 - fy) * 30.0) as i32).clamp(70, 130) as u8;
                Rgba([r, g, b, 255])
            };
            img.put_pixel(x, y, px);
        }
    }
    img.save(path).expect("save fill landscape png");
}

fn write_fill_alt_cyan_png(path: &Path, w: u32, h: u32) {
    let mut img = RgbaImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let fx = f64::from(x) / f64::from(w.max(1));
            let r = (40.0 + fx * 28.0) as u8;
            let g = (176.0 + fx * 24.0) as u8;
            let b = (220.0 - fx * 18.0) as u8;
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    img.save(path).expect("save fill alt cyan png");
}

/// 透過背景に純マゼンタ `[255, 0, 220, a]` で太字「T」型マットを描画する。
/// 確認用マット源が誤って納品映像へ重なった場合、マゼンタ検出で即座に検知できる。
/// また輪郭外側 6px に滑らかな半透明アンチエイリアス帯を刻み、二値化されていないことを検証可能にする。
fn write_matte_letter_t_png(path: &Path, w: u32, h: u32) {
    let mut img = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
    let cx = f64::from(w) * 0.5;
    let cy = f64::from(h) * 0.5;

    let rect_sdf = |px: f64, py: f64, rx0: f64, ry0: f64, rx1: f64, ry1: f64| -> f64 {
        let dx = (rx0 - px).max(0.0).max(px - rx1);
        let dy = (ry0 - py).max(0.0).max(py - ry1);
        if dx > 0.0 || dy > 0.0 {
            (dx * dx + dy * dy).sqrt()
        } else {
            -((px - rx0).min(rx1 - px).min(py - ry0).min(ry1 - py))
        }
    };

    for y in 0..h {
        for x in 0..w {
            let fx = f64::from(x) + 0.5;
            let fy = f64::from(y) + 0.5;
            let d_top = rect_sdf(fx, fy, cx - 44.0, cy - 42.0, cx + 44.0, cy - 16.0);
            let d_stem = rect_sdf(fx, fy, cx - 16.0, cy - 22.0, cx + 16.0, cy + 44.0);
            let d = d_top.min(d_stem);
            let alpha_f = if d <= 0.0 {
                1.0
            } else if d < 6.0 {
                1.0 - (d / 6.0)
            } else {
                0.0
            };
            let a = (alpha_f * 255.0).round().clamp(0.0, 255.0) as u8;
            if a > 0 {
                img.put_pixel(x, y, Rgba([255, 0, 220, a]));
            }
        }
    }
    img.save(path).expect("save matte letter T png");
}

fn write_matte_circle_png(path: &Path, w: u32, h: u32) {
    let mut img = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
    let cx = f64::from(w) * 0.5;
    let cy = f64::from(h) * 0.5;
    let r_inner = 36.0_f64;
    let r_outer = 42.0_f64;
    for y in 0..h {
        for x in 0..w {
            let dx = f64::from(x) + 0.5 - cx;
            let dy = f64::from(y) + 0.5 - cy;
            let dist = (dx * dx + dy * dy).sqrt();
            let alpha_f = if dist <= r_inner {
                1.0
            } else if dist < r_outer {
                1.0 - (dist - r_inner) / (r_outer - r_inner)
            } else {
                0.0
            };
            let a = (alpha_f * 255.0).round().clamp(0.0, 255.0) as u8;
            if a > 0 {
                img.put_pixel(x, y, Rgba([255, 0, 220, a]));
            }
        }
    }
    img.save(path).expect("save matte circle png");
}

fn write_corner_badge_png(path: &Path, w: u32, h: u32) {
    let mut img = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
    for y in 12..36.min(h) {
        for x in (w.saturating_sub(54))..(w.saturating_sub(12)) {
            img.put_pixel(x, y, Rgba([240, 244, 250, 255]));
        }
    }
    img.save(path).expect("save corner badge png");
}

fn is_bg_navy(px: &Rgba<u8>) -> bool {
    px[0] < 45 && px[1] < 52 && px[2] > 28 && px[2] < 85
}

fn is_fill_warm_or_green(px: &Rgba<u8>) -> bool {
    let warm = px[0] > 165 && px[1] > 110 && px[2] < 105;
    let green = px[0] < 115 && px[1] > 140 && px[2] > 55 && px[2] < 145;
    warm || green
}

fn is_fill_cyan(px: &Rgba<u8>) -> bool {
    px[0] < 90 && px[1] > 150 && px[2] > 180
}

fn is_leaked_magenta(px: &Rgba<u8>) -> bool {
    px[0] > 190 && px[1] < 45 && px[2] > 160
}

fn is_semitransparent_edge_blend(px: &Rgba<u8>) -> bool {
    let warm_mid = px[0] >= 60 && px[0] <= 185 && px[1] >= 52 && px[1] <= 135 && px[2] <= 80;
    let green_mid =
        px[0] >= 25 && px[0] <= 95 && px[1] >= 62 && px[1] <= 145 && px[2] >= 55 && px[2] <= 115;
    (warm_mid || green_mid) && !is_bg_navy(px) && !is_fill_warm_or_green(px)
}

fn measure_fill_centroid_x(img: &RgbaImage, y_min: u32, y_max: u32) -> (f64, usize) {
    let mut sum_x = 0.0_f64;
    let mut count = 0_usize;
    for y in y_min..y_max.min(img.height()) {
        for x in 0..img.width() {
            if is_fill_warm_or_green(img.get_pixel(x, y)) {
                sum_x += f64::from(x);
                count += 1;
            }
        }
    }
    if count == 0 {
        (0.0, 0)
    } else {
        (sum_x / count as f64, count)
    }
}

fn count_leaked_magenta(img: &RgbaImage) -> usize {
    img.pixels().filter(|px| is_leaked_magenta(px)).count()
}

fn count_semitransparent_edge_pixels(img: &RgbaImage, y_min: u32, y_max: u32) -> usize {
    let mut count = 0usize;
    for y in y_min..y_max.min(img.height()) {
        for x in 0..img.width() {
            if is_semitransparent_edge_blend(img.get_pixel(x, y)) {
                count += 1;
            }
        }
    }
    count
}

fn compute_psnr_and_ssim(a: &RgbaImage, b: &RgbaImage) -> (f64, f64) {
    assert_eq!(a.dimensions(), b.dimensions());
    let n = (a.width() as usize) * (a.height() as usize);
    let mut mse_sum = 0.0_f64;
    let mut mean_a = 0.0_f64;
    let mut mean_b = 0.0_f64;
    let mut lum_a = Vec::with_capacity(n);
    let mut lum_b = Vec::with_capacity(n);

    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            let d = f64::from(pa[c]) - f64::from(pb[c]);
            mse_sum += d * d;
        }
        let la = 0.2126 * f64::from(pa[0]) + 0.7152 * f64::from(pa[1]) + 0.0722 * f64::from(pa[2]);
        let lb = 0.2126 * f64::from(pb[0]) + 0.7152 * f64::from(pb[1]) + 0.0722 * f64::from(pb[2]);
        mean_a += la;
        mean_b += lb;
        lum_a.push(la);
        lum_b.push(lb);
    }

    let mse = mse_sum / (n as f64 * 3.0);
    let psnr = if mse <= 1e-12 {
        99.9
    } else {
        10.0 * ((255.0 * 255.0) / mse).log10()
    };

    mean_a /= n as f64;
    mean_b /= n as f64;
    let mut var_a = 0.0_f64;
    let mut var_b = 0.0_f64;
    let mut cov = 0.0_f64;
    for (la, lb) in lum_a.iter().zip(lum_b.iter()) {
        let da = la - mean_a;
        let db = lb - mean_b;
        var_a += da * da;
        var_b += db * db;
        cov += da * db;
    }
    var_a /= n as f64;
    var_b /= n as f64;
    cov /= n as f64;
    let c1 = (0.01 * 255.0_f64).powi(2);
    let c2 = (0.03 * 255.0_f64).powi(2);
    let ssim = ((2.0 * mean_a * mean_b + c1) * (2.0 * cov + c2))
        / ((mean_a * mean_a + mean_b * mean_b + c1) * (var_a + var_b + c2));

    (psnr, ssim)
}

fn decode_mp4_frame_at_index(mp4_path: &Path, frame_idx: u32, out_png: &Path) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg");
    let status = Command::new(&ffmpeg.path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            mp4_path.to_str().expect("utf8 mp4 path"),
            "-vf",
            &format!("select=eq(n\\,{frame_idx})"),
            "-vframes",
            "1",
            out_png.to_str().expect("utf8 out png"),
        ])
        .status()
        .expect("run ffmpeg frame extract");
    assert!(
        status.success(),
        "ffmpeg frame extract failed for frame {frame_idx}"
    );
    image::open(out_png)
        .expect("open decoded mp4 frame")
        .to_rgba8()
}

fn render_preview_rgba(app: &ShitateyaApp, project_id: &str, time_ms: u32) -> (Vec<u8>, RgbaImage) {
    let frame = app
        .render_timeline_frame(project_id, time_ms, None)
        .expect("render timeline frame");
    let img = image::load_from_memory(&frame.bytes)
        .expect("decode preview png")
        .to_rgba8();
    (frame.bytes, img)
}

fn first_segment_cache_hash(seq: &TimelineSequence, w: u32, h: u32) -> String {
    PreviewCachePlanner::build_plan(seq, w, h, Some("#121a34"), 2_000, &BTreeMap::new(), |_| {
        PreviewCacheSegmentState::Pending
    })
    .segments[0]
        .hash
        .clone()
}

#[test]
fn track_matte_497_moving_alpha_invert_independent_reopen_and_mp4_parity() {
    let temp = TempDirGuard::new("track_matte_497");
    let w = 320_u32;
    let h = 180_u32;
    let fps = 8_u32;

    let bg_path = temp.path().join("bg.png");
    let fill_path = temp.path().join("fill_landscape.png");
    let fill_alt_path = temp.path().join("fill_alt_cyan.png");
    let matte_t_path = temp.path().join("matte_letter_t.png");
    let matte_circle_path = temp.path().join("matte_circle.png");
    let badge_path = temp.path().join("corner_badge.png");
    let sht_path = temp.path().join("track_matte_497.sht");
    let mp4_alpha_path = temp.path().join("out_alpha.mp4");
    let mp4_inv_path = temp.path().join("out_inverted.mp4");

    write_bg_png(&bg_path, w, h);
    write_fill_landscape_png(&fill_path, w, h);
    write_fill_alt_cyan_png(&fill_alt_path, w, h);
    write_matte_letter_t_png(&matte_t_path, w, h);
    write_matte_circle_png(&matte_circle_path, w, h);
    write_corner_badge_png(&badge_path, w, h);

    let app = ShitateyaApp::new();
    let project = app
        .create_project(
            "トラックマット497検証".to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps,
                background_hex: "#121a34".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = project.document.id.clone();

    app.add_timeline_track(
        &pid,
        "v3".to_string(),
        "Video 3 (Matte Source)".to_string(),
        TrackKind::Video,
        "gui",
    )
    .expect("add v3");
    app.add_timeline_track(
        &pid,
        "v4".to_string(),
        "Video 4 (Top Overlay)".to_string(),
        TrackKind::Video,
        "gui",
    )
    .expect("add v4");

    // v1: 背景（0..2500ms）
    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip("clip_bg", "背景紺", &bg_path, 0, 2_500),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add bg clip");

    // v2: 塗り側映像（0..2500ms・静止位置）
    app.add_timeline_clip(
        &pid,
        "v2",
        make_clip("clip_fill", "風景映像", &fill_path, 0, 2_500),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add fill clip");

    // v3: マット源の動く太字「T」（250..2250ms・PanX で左→右へ横移動）
    app.add_timeline_clip(
        &pid,
        "v3",
        make_clip("clip_matte", "動く題字T", &matte_t_path, 250, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add matte clip");

    app.upsert_clip_keyframe(
        &pid,
        "v3",
        "clip_matte",
        KeyframeSpec {
            id: "kf_m0".to_string(),
            time_ms: 0,
            property: KeyframeProperty::PanX,
            value: -0.22,
            easing: EasingKind::Linear,
        },
        "gui",
    )
    .expect("matte panx start");
    app.upsert_clip_keyframe(
        &pid,
        "v3",
        "clip_matte",
        KeyframeSpec {
            id: "kf_m1".to_string(),
            time_ms: 2_000,
            property: KeyframeProperty::PanX,
            value: 0.22,
            easing: EasingKind::Linear,
        },
        "gui",
    )
    .expect("matte panx end");

    // --- 負の検証 1: 不正なトラックマット指定を拒否 ---
    assert!(
        app.set_clip_track_matte(
            &pid,
            "clip_fill",
            Some(ClipTrackMatteSpec {
                matte_clip_id: "clip_fill".to_string(),
                ..ClipTrackMatteSpec::default()
            }),
            "gui",
        )
        .is_err(),
        "自己参照は拒否されること"
    );
    assert!(
        app.set_clip_track_matte(
            &pid,
            "clip_fill",
            Some(ClipTrackMatteSpec {
                matte_clip_id: "clip_nonexistent".to_string(),
                ..ClipTrackMatteSpec::default()
            }),
            "gui",
        )
        .is_err(),
        "存在しないマット源 ID は拒否されること"
    );
    assert!(
        app.set_clip_track_matte(
            &pid,
            "clip_fill",
            Some(ClipTrackMatteSpec {
                matte_clip_id: "clip_matte".to_string(),
                feather_px: -2.0,
                ..ClipTrackMatteSpec::default()
            }),
            "gui",
        )
        .is_err(),
        "負のフェザー幅は拒否されること"
    );
    assert!(
        app.set_clip_track_matte(
            &pid,
            "clip_fill",
            Some(ClipTrackMatteSpec {
                matte_clip_id: "clip_matte".to_string(),
                feather_px: 80.0,
                ..ClipTrackMatteSpec::default()
            }),
            "gui",
        )
        .is_err(),
        "上限超過のフェザー幅は拒否されること"
    );
    assert!(
        app.set_clip_track_matte(
            &pid,
            "clip_fill",
            Some(ClipTrackMatteSpec {
                matte_clip_id: "clip_matte".to_string(),
                feather_px: f64::NAN,
                ..ClipTrackMatteSpec::default()
            }),
            "gui",
        )
        .is_err(),
        "NaN フェザー幅は拒否されること"
    );
    app.add_timeline_clip(
        &pid,
        "a_bgm",
        make_clip("clip_audio", "BGM", &bg_path, 0, 2_500),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add dummy audio clip for validation");
    assert!(
        app.set_clip_track_matte(
            &pid,
            "clip_fill",
            Some(ClipTrackMatteSpec {
                matte_clip_id: "clip_audio".to_string(),
                ..ClipTrackMatteSpec::default()
            }),
            "gui",
        )
        .is_err(),
        "音声トラックのクリップはマット源として拒否されること"
    );
    app.remove_timeline_clip(&pid, "a_bgm", "clip_audio", "gui")
        .expect("remove dummy audio clip");

    // --- 1. アルファマット（内側表示）＋半透明エッジ保持＋確認用マット源の非露出 ---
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
        "gui",
    )
    .expect("apply alpha track matte");

    assert!(
        app.set_clip_track_matte(
            &pid,
            "clip_matte",
            Some(ClipTrackMatteSpec {
                matte_clip_id: "clip_fill".to_string(),
                ..ClipTrackMatteSpec::default()
            }),
            "gui",
        )
        .is_err(),
        "循環参照 A->B->A は拒否されること"
    );

    // 0ms（マット開始前）: 通常アルファマット時は塗り非表示で背景のみ
    let (_, alpha_0) = render_preview_rgba(&app, &pid, 0);
    let (_, fill_count_0) = measure_fill_centroid_x(&alpha_0, 0, h);
    assert_eq!(
        fill_count_0, 0,
        "マット時間外 0ms は通常アルファで映像非表示"
    );
    assert_eq!(count_leaked_magenta(&alpha_0), 0);

    // 500ms, 1250ms, 2000ms: 動く文字「T」の内側だけに風景映像が見え、左→中央→右へ移動する
    let (_, alpha_500) = render_preview_rgba(&app, &pid, 500);
    let (_, alpha_1250) = render_preview_rgba(&app, &pid, 1_250);
    let (_, alpha_2000) = render_preview_rgba(&app, &pid, 2_000);

    let (cx_500, cnt_500) = measure_fill_centroid_x(&alpha_500, 35, 145);
    let (cx_1250, cnt_1250) = measure_fill_centroid_x(&alpha_1250, 35, 145);
    let (cx_2000, cnt_2000) = measure_fill_centroid_x(&alpha_2000, 35, 145);
    assert!(cnt_500 > 2_000 && cnt_1250 > 2_000 && cnt_2000 > 2_000);
    assert!(
        cx_500 + 35.0 < cx_1250 && cx_1250 + 35.0 < cx_2000,
        "動く文字に合わせて表示範囲が左→中央→右へ移動すること: {cx_500:.1}, {cx_1250:.1}, {cx_2000:.1}"
    );

    assert!(is_bg_navy(alpha_1250.get_pixel(10, 10)), "文字外側は背景紺");
    assert!(
        is_fill_warm_or_green(alpha_1250.get_pixel(160, 90)),
        "文字内側は風景映像"
    );
    assert_eq!(count_leaked_magenta(&alpha_500), 0);
    assert_eq!(count_leaked_magenta(&alpha_1250), 0);
    assert_eq!(count_leaked_magenta(&alpha_2000), 0);
    let edge_mid_alpha = count_semitransparent_edge_pixels(&alpha_1250, 30, 150);
    assert!(
        edge_mid_alpha >= 120,
        "通常アルファマットで半透明の縁が滑らかに残ること (got {edge_mid_alpha})"
    );

    // --- 2. アルファ反転マット（外側表示）＋半透明エッジ反転保持＋キャッシュ更新 ---
    let seq_alpha = app.get_timeline(&pid).expect("get timeline alpha");
    let cache_hash_alpha = first_segment_cache_hash(&seq_alpha, w, h);

    app.set_clip_track_matte(
        &pid,
        "clip_fill",
        Some(ClipTrackMatteSpec {
            matte_clip_id: "clip_matte".to_string(),
            mode: TrackMatteMode::AlphaInverted,
            hide_matte_source: true,
            feather_px: 0.0,
            enabled: true,
        }),
        "gui",
    )
    .expect("switch to alpha inverted");

    let seq_inv = app.get_timeline(&pid).expect("get timeline inv");
    let cache_hash_inv = first_segment_cache_hash(&seq_inv, w, h);
    assert_ne!(
        cache_hash_alpha, cache_hash_inv,
        "通常⇔反転切替でスマートレンダーキャッシュハッシュが自動更新されること"
    );

    let (_, inv_0) = render_preview_rgba(&app, &pid, 0);
    assert!(
        is_fill_warm_or_green(inv_0.get_pixel(160, 90))
            && is_fill_warm_or_green(inv_0.get_pixel(10, 10)),
        "マット時間外 0ms は反転アルファで映像全面表示"
    );

    let (_, inv_1250) = render_preview_rgba(&app, &pid, 1_250);
    assert!(
        is_bg_navy(inv_1250.get_pixel(160, 90)),
        "反転時は文字内側が背景紺に抜けること"
    );
    assert!(
        is_fill_warm_or_green(inv_1250.get_pixel(10, 10)),
        "反転時は文字外側に風景映像が見えること"
    );
    assert_eq!(count_leaked_magenta(&inv_1250), 0);
    let edge_mid_inv = count_semitransparent_edge_pixels(&inv_1250, 30, 150);
    assert!(
        edge_mid_inv >= 120,
        "反転アルファマットでも半透明の縁が滑らかに残ること (got {edge_mid_inv})"
    );

    // フェザー幅変更でもキャッシュハッシュ更新
    app.set_clip_track_matte(
        &pid,
        "clip_fill",
        Some(ClipTrackMatteSpec {
            matte_clip_id: "clip_matte".to_string(),
            mode: TrackMatteMode::AlphaInverted,
            hide_matte_source: true,
            feather_px: 6.0,
            enabled: true,
        }),
        "gui",
    )
    .expect("apply feather 6px");
    let seq_feather = app.get_timeline(&pid).expect("get timeline feather");
    let cache_hash_feather = first_segment_cache_hash(&seq_feather, w, h);
    assert_ne!(cache_hash_inv, cache_hash_feather);

    // --- 3. 形側・映像側の完全独立編集・差し替え不変性 ---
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
        "gui",
    )
    .expect("restore alpha matte");

    let seq_before_shape_edit = app.get_timeline(&pid).expect("get timeline");
    let fill_before = seq_before_shape_edit
        .find_clip("clip_fill")
        .expect("find fill")
        .1
        .clone();

    // 形側（マット源）の位置・尺変更と別形（円形）への差し替え
    app.trim_timeline_clip(
        &pid,
        "v3",
        "clip_matte",
        ClipTrimPatch {
            start_ms: Some(375),
            duration_ms: Some(1_750),
            source_in_ms: None,
            start_frame: None,
            duration_frames: None,
            source_in_frame: None,
        },
        "gui",
    )
    .expect("trim matte clip");
    // 旧マットクリップを外して新形状（円形）へ差し替える
    app.remove_timeline_clip(&pid, "v3", "clip_matte", "gui")
        .expect("remove old T matte before swapping shape");
    app.add_timeline_clip(
        &pid,
        "v3",
        make_clip(
            "clip_matte_circle",
            "円形マット",
            &matte_circle_path,
            250,
            2_000,
        ),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add circle matte clip");
    app.set_clip_track_matte(
        &pid,
        "clip_fill",
        Some(ClipTrackMatteSpec {
            matte_clip_id: "clip_matte_circle".to_string(),
            mode: TrackMatteMode::Alpha,
            hide_matte_source: true,
            feather_px: 0.0,
            enabled: true,
        }),
        "gui",
    )
    .expect("retarget matte to circle");

    let seq_after_shape_edit = app.get_timeline(&pid).expect("get timeline");
    let fill_after_shape_edit = seq_after_shape_edit
        .find_clip("clip_fill")
        .expect("find fill")
        .1
        .clone();
    assert_eq!(
        (
            fill_before.start_ms,
            fill_before.duration_ms,
            fill_before.source_in_ms,
            fill_before.transform.clone(),
            fill_before.keyframes.clone(),
        ),
        (
            fill_after_shape_edit.start_ms,
            fill_after_shape_edit.duration_ms,
            fill_after_shape_edit.source_in_ms,
            fill_after_shape_edit.transform,
            fill_after_shape_edit.keyframes,
        ),
        "形側を差し替え・移動しても映像側の位置・尺・変換は一切変わらないこと"
    );

    // 映像側（塗り側）をシアン映像へ差し替え・尺と開始位置を変更しても形側は一切変わらないこと
    let matte_before_fill_edit = seq_after_shape_edit
        .find_clip("clip_matte_circle")
        .expect("find circle matte")
        .1
        .clone();
    app.remove_timeline_clip(&pid, "v2", "clip_fill", "gui")
        .expect("remove old fill");
    app.add_timeline_clip(
        &pid,
        "v2",
        make_clip("clip_fill_cyan", "シアン映像", &fill_alt_path, 125, 2_250),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add cyan fill");
    app.set_clip_track_matte(
        &pid,
        "clip_fill_cyan",
        Some(ClipTrackMatteSpec {
            matte_clip_id: "clip_matte_circle".to_string(),
            mode: TrackMatteMode::Alpha,
            hide_matte_source: true,
            feather_px: 0.0,
            enabled: true,
        }),
        "gui",
    )
    .expect("apply circle matte to cyan fill");
    let seq_after_fill_edit = app.get_timeline(&pid).expect("get timeline");
    let matte_after_fill_edit = seq_after_fill_edit
        .find_clip("clip_matte_circle")
        .expect("find circle matte")
        .1
        .clone();
    assert_eq!(
        (
            matte_before_fill_edit.start_ms,
            matte_before_fill_edit.duration_ms,
            matte_before_fill_edit.transform.clone(),
            matte_before_fill_edit.keyframes.clone(),
        ),
        (
            matte_after_fill_edit.start_ms,
            matte_after_fill_edit.duration_ms,
            matte_after_fill_edit.transform,
            matte_after_fill_edit.keyframes,
        ),
        "映像側を差し替えても形側の位置・尺・変換は一切変わらないこと"
    );
    let (_, swapped_frame) = render_preview_rgba(&app, &pid, 1_250);
    assert!(
        is_fill_cyan(swapped_frame.get_pixel(160, 90)),
        "映像差し替え後は新しいシアン映像が円マットの内側に見えること"
    );
    assert_eq!(count_leaked_magenta(&swapped_frame), 0);

    // --- 4. 本番構成へ戻し、上層オーバーレイ＋字幕共存、.sht 保存→別インスタンス再読込→実 MP4 画素一致 ---
    app.remove_timeline_clip(&pid, "v2", "clip_fill_cyan", "gui")
        .expect("remove cyan fill");
    app.remove_timeline_clip(&pid, "v3", "clip_matte_circle", "gui")
        .expect("remove circle matte");
    app.add_timeline_clip(
        &pid,
        "v2",
        make_clip("clip_fill", "風景映像", &fill_path, 0, 2_500),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("restore fill");
    app.add_timeline_clip(
        &pid,
        "v3",
        make_clip("clip_matte", "動く題字T", &matte_t_path, 250, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("restore moving T matte");
    app.upsert_clip_keyframe(
        &pid,
        "v3",
        "clip_matte",
        KeyframeSpec {
            id: "kf_m0_r".to_string(),
            time_ms: 0,
            property: KeyframeProperty::PanX,
            value: -0.22,
            easing: EasingKind::Linear,
        },
        "gui",
    )
    .expect("restore matte panx start");
    app.upsert_clip_keyframe(
        &pid,
        "v3",
        "clip_matte",
        KeyframeSpec {
            id: "kf_m1_r".to_string(),
            time_ms: 2_000,
            property: KeyframeProperty::PanX,
            value: 0.22,
            easing: EasingKind::Linear,
        },
        "gui",
    )
    .expect("restore matte panx end");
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
        "gui",
    )
    .expect("restore alpha matte");
    app.add_timeline_clip(
        &pid,
        "v4",
        make_clip("clip_badge", "右上バッジ", &badge_path, 0, 2_500),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add top overlay badge");
    app.upsert_subtitle_cue(
        &pid,
        "sub_1",
        SubtitleCue {
            id: "cue_1".to_string(),
            start_ms: 500,
            end_ms: 2_250,
            text: "Track Matte".to_string(),
            style: SubtitleStyle::default(),
            karaoke: None,
        },
        "gui",
    )
    .expect("add subtitle cue");

    let checkpoints_ms: &[(u32, u32)] = &[(0, 0), (4, 500), (10, 1_250), (16, 2_000), (19, 2_375)];
    let pre_save_pngs: Vec<(u32, Vec<u8>, RgbaImage)> = checkpoints_ms
        .iter()
        .map(|&(_, ms)| {
            let (bytes, img) = render_preview_rgba(&app, &pid, ms);
            (ms, bytes, img)
        })
        .collect();

    app.save_project_to_path(&pid, sht_path.to_str().unwrap())
        .expect("save .sht project");
    drop(app);

    let reopened = ShitateyaApp::new();
    let loaded = reopened
        .open_project_from_path(sht_path.to_str().unwrap(), "gui")
        .expect("reopen .sht project");
    let rpid = loaded.document.id.clone();

    for (ms, expected_bytes, _) in &pre_save_pngs {
        let (reopened_bytes, _) = render_preview_rgba(&reopened, &rpid, *ms);
        assert_eq!(
            &reopened_bytes, expected_bytes,
            ".sht 再読込後の {ms}ms プレビュー PNG が保存前とビット完全一致すること"
        );
    }

    let encoding = VideoEncodingSettings {
        quality: ExportQuality::Master,
        crf: Some(12),
        encoder_preset: Some(EncoderSpeed::Ultrafast),
        ..Default::default()
    };
    let alpha_spec = VideoExportSpec {
        output_path: mp4_alpha_path.to_str().unwrap().to_string(),
        width: w,
        height: h,
        fps,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: true,
    };
    let outcome = reopened
        .export_video_with_encoding(&rpid, &alpha_spec, &encoding)
        .expect("export alpha track matte mp4");
    assert!(outcome.executed_ffmpeg && outcome.file_size_bytes > 0);

    for ((frame_idx, ms), (_, _, preview_img)) in checkpoints_ms.iter().zip(pre_save_pngs.iter()) {
        let decoded_png = temp.path().join(format!("mp4_alpha_f{frame_idx}.png"));
        let mp4_img = decode_mp4_frame_at_index(&mp4_alpha_path, *frame_idx, &decoded_png);
        let (psnr, ssim) = compute_psnr_and_ssim(preview_img, &mp4_img);
        assert!(
            psnr >= 36.0 && ssim >= 0.98,
            "通常アルファ {ms}ms(f{frame_idx}): Preview PNG vs 実 MP4 一致不足 PSNR={psnr:.2}dB SSIM={ssim:.4}"
        );
        assert_eq!(
            count_leaked_magenta(&mp4_img),
            0,
            "実 MP4 {ms}ms に確認用マット源色が露出しないこと"
        );
        let badge_px = mp4_img.get_pixel(w - 28, 22);
        assert!(
            badge_px[0] > 215 && badge_px[1] > 215 && badge_px[2] > 215,
            "上層平面オーバーレイが実 MP4 に共存すること"
        );
    }

    // 実 FFmpeg MP4 書き出し（アルファ反転マット）
    reopened
        .set_clip_track_matte(
            &rpid,
            "clip_fill",
            Some(ClipTrackMatteSpec {
                matte_clip_id: "clip_matte".to_string(),
                mode: TrackMatteMode::AlphaInverted,
                hide_matte_source: true,
                feather_px: 0.0,
                enabled: true,
            }),
            "gui",
        )
        .expect("switch reopened to alpha inverted");
    let (_, inv_preview_1250) = render_preview_rgba(&reopened, &rpid, 1_250);
    let inv_spec = VideoExportSpec {
        output_path: mp4_inv_path.to_str().unwrap().to_string(),
        width: w,
        height: h,
        fps,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: true,
    };
    let outcome_inv = reopened
        .export_video_with_encoding(&rpid, &inv_spec, &encoding)
        .expect("export inverted track matte mp4");
    assert!(outcome_inv.executed_ffmpeg && outcome_inv.file_size_bytes > 0);
    let mp4_inv_1250 =
        decode_mp4_frame_at_index(&mp4_inv_path, 10, &temp.path().join("mp4_inv_f10.png"));
    let (psnr_inv, ssim_inv) = compute_psnr_and_ssim(&inv_preview_1250, &mp4_inv_1250);
    assert!(
        psnr_inv >= 36.0 && ssim_inv >= 0.98,
        "反転アルファ 1250ms: Preview PNG vs 実 MP4 一致不足 PSNR={psnr_inv:.2}dB SSIM={ssim_inv:.4}"
    );
    assert!(is_bg_navy(mp4_inv_1250.get_pixel(160, 90)));
    assert!(is_fill_warm_or_green(mp4_inv_1250.get_pixel(10, 10)));
    assert_eq!(count_leaked_magenta(&mp4_inv_1250), 0);

    // --- 5. 分割継承・マット解除復帰・マット源削除の安全な後片付け・後方互換 ---
    let (_, right_clip_id) = reopened
        .split_timeline_clip(&rpid, "v2", "clip_fill", 1_000, None, "gui")
        .expect("split matted fill clip");
    let seq_after_split = reopened
        .get_timeline(&rpid)
        .expect("get timeline after split");
    assert!(
        seq_after_split.clip_track_matte(&right_clip_id).is_some(),
        "映像クリップ分割時に右半分のクリップへトラックマットが継承されること"
    );

    reopened
        .set_clip_track_matte(&rpid, "clip_fill", None, "gui")
        .expect("clear left clip matte");
    reopened
        .set_clip_track_matte(&rpid, &right_clip_id, None, "gui")
        .expect("clear right clip matte");
    let (_, cleared_1250) = render_preview_rgba(&reopened, &rpid, 1_250);
    assert!(
        count_leaked_magenta(&cleared_1250) > 1_000,
        "マット解除時はマット源クリップが通常の可視レイヤーとして復帰すること"
    );

    reopened
        .set_clip_track_matte(
            &rpid,
            "clip_fill",
            Some(ClipTrackMatteSpec {
                matte_clip_id: "clip_matte".to_string(),
                mode: TrackMatteMode::Alpha,
                hide_matte_source: true,
                feather_px: 0.0,
                enabled: true,
            }),
            "gui",
        )
        .expect("reapply matte before delete");
    reopened
        .remove_timeline_clip(&rpid, "v3", "clip_matte", "gui")
        .expect("remove matte clip");
    let seq_after_del = reopened
        .get_timeline(&rpid)
        .expect("get timeline after delete");
    assert!(
        seq_after_del.clip_track_matte("clip_fill").is_none(),
        "マット源削除で参照側の孤立マット設定が自動解除されること"
    );
    let _ = render_preview_rgba(&reopened, &rpid, 500);

    // 旧バージョン JSON（clip_track_mattes 欠落）の後方互換デシリアライズ確認
    let mut seq_json = serde_json::to_value(&seq_after_del).expect("serialize seq");
    if let Some(obj) = seq_json.as_object_mut() {
        obj.remove("clip_track_mattes");
    }
    let legacy: TimelineSequence = serde_json::from_value(seq_json)
        .expect("deserialize legacy sequence without clip_track_mattes");
    assert!(legacy.clip_track_mattes.is_empty());
}
