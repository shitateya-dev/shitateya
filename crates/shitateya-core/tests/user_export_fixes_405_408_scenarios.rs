//! 利用者シナリオ: 実制作で報告された書き出し・確認画面一致の 4 件の不具合修正検証
//! (`#405`, `#406`, `#407`, `#408`)
//!
//! 1. `#405`: 0.1 秒刻みに乗らない音楽の拍（117 BPM）で隙間なく並べた 36 場面（写真＋動画混在）を
//!    30fps で書き出し、全コマを検査して黒いコマが 1 コマも挟まらないこと。
//! 2. `#406`: 90 度起こして画面いっぱい（Cover）にした横向き動画へホイップズームイン／アウト・
//!    スピン・ブラーディゾルブを付けた書き出しで、演出の途中も終わった後も確認画面と同じ大きさで
//!    画面いっぱいに映り、黒い余白が出ないこと。
//! 3. `#407`: 四隅を暗くする効果（ビネット）を弱・中・強の 3 段階で付けた場面について、
//!    確認画面と書き出し動画の中央・中間・四隅の明るさ差が 256 段階で 5 以内に収まること。
//! 4. `#408`: 複数場面の映像トラック（V1）と上に載せた純白の題字トラック（V2）・字幕がある動画で、
//!    映像だけを対象にした調整クリップを重ね、確認画面・書き出し動画の両方で V1 には調整が効きつつ
//!    V2 の白い題字と字幕は純白のまま保たれること。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AdjustmentClip, AudioMixPreset, ClipColorAdjustment, ClipFitMode, ClipPlacementMode,
    ClipTransform, EffectKind, EffectSpec, EncoderSpeed, StyledTransitionSpec, SubtitleCue,
    SubtitlePosition, SubtitleStyle, TimelineClip, TransitionStyle, VideoEncodingSettings,
    VideoExportSpec,
};
use shitateya_core::media_binaries::{
    is_media_binary_available, resolve_media_binary, MediaBinary,
};

static SEQ: AtomicU32 = AtomicU32::new(1);

struct Workspace {
    root: PathBuf,
}

impl Workspace {
    fn new(label: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "shitateya_user_fixes_405_408_{label}_{}_{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create temp workspace");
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
    is_media_binary_available(MediaBinary::Ffmpeg)
        && is_media_binary_available(MediaBinary::Ffprobe)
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

fn decode_all_frames_rgba(mp4_path: &Path, width: u32, height: u32) -> Vec<RgbaImage> {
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
            "rgba",
            "-",
        ])
        .output()
        .expect("decode mp4 rgba");
    assert!(
        out.status.success(),
        "decode mp4 failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let frame_len = (width * height * 4) as usize;
    assert!(
        out.stdout.len() >= frame_len,
        "decoded video has no frames: {} bytes",
        out.stdout.len()
    );
    out.stdout
        .chunks_exact(frame_len)
        .map(|chunk| RgbaImage::from_raw(width, height, chunk.to_vec()).expect("rgba frame"))
        .collect()
}

fn render_preview_rgba(app: &ShitateyaApp, project_id: &str, time_ms: u32) -> RgbaImage {
    let frame = app
        .render_timeline_frame(project_id, time_ms, None)
        .expect("preview frame renders");
    image::load_from_memory(&frame.bytes)
        .expect("decode preview png")
        .to_rgba8()
}

fn pixel_luma(px: Rgba<u8>) -> f64 {
    0.2126 * f64::from(px[0]) + 0.7152 * f64::from(px[1]) + 0.0722 * f64::from(px[2])
}

fn mean_frame_luma(img: &RgbaImage) -> f64 {
    let sum: f64 = img.pixels().map(|px| pixel_luma(*px)).sum();
    sum / f64::from((img.width() * img.height()).max(1))
}

fn compute_psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut mse_sum = 0.0_f64;
    let count = f64::from(a.width() * a.height() * 3);
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let diff = f64::from(pa[ch]) - f64::from(pb[ch]);
            mse_sum += diff * diff;
        }
    }
    let mse = mse_sum / count.max(1.0);
    if mse <= 1e-12 {
        99.0
    } else {
        10.0 * (255.0_f64 * 255.0 / mse).log10()
    }
}

fn create_solid_png(path: &Path, width: u32, height: u32, rgb: [u8; 3]) {
    let img = RgbaImage::from_pixel(width, height, Rgba([rgb[0], rgb[1], rgb[2], 255]));
    img.save(path).expect("save solid png");
}

fn create_solid_video(path: &Path, width: u32, height: u32, fps: u32, dur_sec: f64, hex: &str) {
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!("color=c={hex}:s={width}x{height}:r={fps}:d={dur_sec:.2}"),
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "12",
        path.to_str().expect("utf8"),
    ]);
}

fn create_bright_textured_landscape_video(path: &Path, photo_path: &Path) {
    let mut img = RgbaImage::new(960, 540);
    for (x, y, px) in img.enumerate_pixels_mut() {
        let nx = f64::from(x) / 960.0;
        let ny = f64::from(y) / 540.0;
        let wave = ((f64::from(x) * 0.05 + f64::from(y) * 0.03).sin() * 22.0) as i32;
        let checker = if ((x / 36) ^ (y / 36)) & 1 == 1 {
            14
        } else {
            -14
        };
        let r = (155.0 + nx * 65.0 + f64::from(wave + checker)).clamp(115.0, 245.0) as u8;
        let g = (145.0 + ny * 65.0 - f64::from(wave / 2) + f64::from(checker)).clamp(115.0, 245.0)
            as u8;
        let b = (135.0 + (1.0 - nx) * 60.0 + f64::from(wave / 2)).clamp(115.0, 245.0) as u8;
        *px = Rgba([r, g, b, 255]);
    }
    img.save(photo_path).expect("save textured photo");
    run_ffmpeg(&[
        "-loop",
        "1",
        "-framerate",
        "30",
        "-t",
        "1.5",
        "-i",
        photo_path.to_str().expect("utf8"),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "12",
        "-pix_fmt",
        "yuv420p",
        path.to_str().expect("utf8"),
    ]);
}

fn make_clip(
    id: &str,
    name: &str,
    source_path: &Path,
    start_ms: u32,
    duration_ms: u32,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: source_path.to_string_lossy().to_string(),
        start_ms,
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
        fit_mode: Some(ClipFitMode::Cover),
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn export_mp4(
    app: &ShitateyaApp,
    project_id: &str,
    out_path: &Path,
    width: u32,
    height: u32,
    fps: u32,
    include_subtitles: bool,
) -> Vec<RgbaImage> {
    let outcome = app
        .export_video_with_encoding(
            project_id,
            &VideoExportSpec {
                output_path: out_path.to_string_lossy().to_string(),
                width,
                height,
                fps,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles,
            },
            &VideoEncodingSettings {
                crf: Some(12),
                encoder_preset: Some(EncoderSpeed::Fast),
                ..VideoEncodingSettings::default()
            },
        )
        .expect("export mp4 succeeds");
    assert!(outcome.executed_ffmpeg, "ffmpeg must actually execute");
    decode_all_frames_rgba(out_path, width, height)
}

fn assert_all_edges_and_corners_covered(img: &RgbaImage, min_luma: f64, label: &str) {
    let (w, h) = img.dimensions();
    let sample_points = [
        ("top_left_outer", (0, 0)),
        ("top_right_outer", (w - 1, 0)),
        ("bottom_left_outer", (0, h - 1)),
        ("bottom_right_outer", (w - 1, h - 1)),
        ("top_left_inset", (4, 4)),
        ("top_right_inset", (w - 5, 4)),
        ("bottom_left_inset", (4, h - 5)),
        ("bottom_right_inset", (w - 5, h - 5)),
        ("top_mid", (w / 2, 2)),
        ("bottom_mid", (w / 2, h - 3)),
        ("left_mid", (2, h / 2)),
        ("right_mid", (w - 3, h / 2)),
    ];
    for (pt_name, (x, y)) in sample_points {
        let px = *img.get_pixel(x, y);
        let luma = pixel_luma(px);
        assert!(
            luma >= min_luma,
            "[{label}] {pt_name} ({x},{y}) に黒い余白が出た: rgb=({},{},{}), luma={luma:.1} < {min_luma:.1}",
            px[0],
            px[1],
            px[2]
        );
    }
}

/// Issue #405: 0.1 秒刻みに乗らない音楽の拍（117 BPM）で隙間なく並べた 36 場面（写真＋動画混在）を
/// 30fps で書き出し、全コマを調べて黒いコマが 1 コマも無いことを確認する。
#[test]
fn scenario_405_fractional_beat_cut_36_mixed_scenes_at_30fps_has_zero_black_frames() {
    if !ffmpeg_available() {
        return;
    }

    const W: u32 = 160;
    const H: u32 = 90;
    const FPS: u32 = 30;
    const SCENE_COUNT: usize = 36;
    const BEAT_MS: f64 = 60_000.0 / 117.0; // 512.8205...ms (非 0.1 秒刻み)

    let ws = Workspace::new("issue_405");
    let palette: [([u8; 3], &str); 6] = [
        ([220, 80, 70], "0xdc5046"),
        ([70, 190, 95], "0x46be5f"),
        ([75, 125, 225], "0x4b7de1"),
        ([225, 190, 65], "0xe1be41"),
        ([195, 85, 200], "0xc355c8"),
        ([70, 195, 205], "0x46c3cd"),
    ];

    let mut photo_paths = Vec::new();
    let mut video_paths = Vec::new();
    for (i, (rgb, hex)) in palette.iter().enumerate() {
        let p = ws.path(&format!("photo_{i}.png"));
        let v = ws.path(&format!("video_{i}.mp4"));
        create_solid_png(&p, W, H, *rgb);
        // 30fps と 24fps を混ぜて VFR/異フレームレート素材でも黒コマが出ないことを確かめる
        let src_fps = if i % 2 == 0 { 30 } else { 24 };
        create_solid_video(&v, W, H, src_fps, 1.0, hex);
        photo_paths.push(p);
        video_paths.push(v);
    }

    let app = ShitateyaApp::new();
    let pid = app
        .create_project(
            "Issue405 拍合わせ36場面".to_string(),
            CanvasSpec {
                width: W,
                height: H,
                fps: FPS,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("create project")
        .document
        .id;

    let mut fractional_cut_count = 0usize;
    for i in 0..SCENE_COUNT {
        let start_ms = (i as f64 * BEAT_MS).round() as u32;
        let end_ms = ((i + 1) as f64 * BEAT_MS).round() as u32;
        let duration_ms = end_ms - start_ms;
        if i > 0 && !start_ms.is_multiple_of(100) {
            fractional_cut_count += 1;
        }
        let is_video = i % 2 == 1;
        let src = if is_video {
            &video_paths[i % palette.len()]
        } else {
            &photo_paths[i % palette.len()]
        };
        let mut clip = make_clip(
            &format!("scene_{i:02}"),
            &format!("Scene {i:02}"),
            src,
            start_ms,
            duration_ms,
        );
        // 一部の場面には静的回転も混ぜて smooth_zoom FIFO 経路も同時に検証する
        if i % 9 == 4 {
            clip.transform.rotation_deg = 90.0;
        }
        app.add_timeline_clip(&pid, "v1", clip, ClipPlacementMode::Exact, "gui")
            .expect("add beat-cut clip");
    }
    assert!(
        fractional_cut_count >= 30,
        "ほとんどの切替時刻が 0.1 秒刻み外であること: {fractional_cut_count}"
    );

    let out_mp4 = ws.path("beat_cut_36_scenes.mp4");
    let frames = export_mp4(&app, &pid, &out_mp4, W, H, FPS, false);
    assert!(
        frames.len() >= 540,
        "書き出し総コマ数が想定より少ない: {}",
        frames.len()
    );

    let mut min_luma = f64::INFINITY;
    let mut black_frames = Vec::new();
    for (idx, frame) in frames.iter().enumerate() {
        let luma = mean_frame_luma(frame);
        if luma < min_luma {
            min_luma = luma;
        }
        if luma <= 25.0 {
            black_frames.push((idx, luma));
        }
    }
    eprintln!(
        "[#405] 36場面 (117 BPM, 30fps): decoded_frames={}, min_frame_luma={min_luma:.1}, black_frames={}",
        frames.len(),
        black_frames.len()
    );
    assert!(
        black_frames.is_empty(),
        "Issue #405: 拍合わせ切替で黒いコマが {} コマ発生した (先頭例: {:?})",
        black_frames.len(),
        &black_frames[..black_frames.len().min(10)]
    );
}

/// Issue #406: 90 度起こして画面いっぱい（Cover）にした横向き動画に、ホイップズームイン・
/// ホイップズームアウト・スピン・ブラーディゾルブを付けた書き出しが、途中も完了後も
/// 画面いっぱいで黒い余白が出ず確認画面と一致することを確認する。
#[test]
fn scenario_406_rotated_90_cover_video_with_styled_transitions_stays_full_bleed() {
    if !ffmpeg_available() {
        return;
    }

    const W: u32 = 540;
    const H: u32 = 960;
    const FPS: u32 = 30;

    let ws = Workspace::new("issue_406");
    let bg_photo = ws.path("scene_a.png");
    let landscape_photo = ws.path("landscape_src.png");
    let landscape_video = ws.path("landscape_960x540.mp4");
    create_solid_png(&bg_photo, W, H, [120, 175, 220]);
    create_bright_textured_landscape_video(&landscape_video, &landscape_photo);

    let styles = [
        TransitionStyle::WhipZoomIn,
        TransitionStyle::WhipZoomOut,
        TransitionStyle::Spin,
        TransitionStyle::BlurDissolve,
    ];

    for style in styles {
        let app = ShitateyaApp::new();
        let pid = app
            .create_project(
                format!("Issue406 90度回転_{}", style.key()),
                CanvasSpec {
                    width: W,
                    height: H,
                    fps: FPS,
                    background_hex: "#000000".to_string(),
                },
                "gui",
            )
            .expect("create project")
            .document
            .id;

        app.add_timeline_clip(
            &pid,
            "v1",
            make_clip("clip_a", "Scene A", &bg_photo, 0, 1_000),
            ClipPlacementMode::Append,
            "gui",
        )
        .expect("add clip A");

        let mut clip_b = make_clip("clip_b", "Rotated 90 Video", &landscape_video, 1_000, 1_200);
        clip_b.transform.rotation_deg = 90.0;
        clip_b.fit_mode = Some(ClipFitMode::Cover);
        app.add_timeline_clip(&pid, "v1", clip_b, ClipPlacementMode::Exact, "gui")
            .expect("add rotated clip B");

        let mut tr = StyledTransitionSpec::new("clip_b", style, 500);
        tr.intensity = 1.0;
        app.set_styled_transition(&pid, tr, "gui")
            .expect("set styled transition");

        let out_mp4 = ws.path(&format!("rot90_{}.mp4", style.key()));
        let frames = export_mp4(&app, &pid, &out_mp4, W, H, FPS, false);
        assert!(frames.len() >= 60, "{}: too few frames", style.key());

        // 1) 演出途中（1250ms ≈ frame 37 / 38）:
        //    WhipZoomIn / WhipZoomOut / BlurDissolve は四隅まで全面被覆していること
        //    （Spin は 180° 回転途中なので前クリップ A が背景を覆い黒余白にならないこと）
        let mid_time_ms = 1_250u32;
        let mid_frame_idx = ((f64::from(mid_time_ms) * f64::from(FPS)) / 1_000.0).round() as usize;
        let preview_mid = render_preview_rgba(&app, &pid, mid_time_ms);
        let export_mid = &frames[mid_frame_idx];
        assert_all_edges_and_corners_covered(
            &preview_mid,
            60.0,
            &format!("{}・確認画・演出途中", style.key()),
        );
        assert_all_edges_and_corners_covered(
            export_mid,
            60.0,
            &format!("{}・書き出し・演出途中", style.key()),
        );
        let mid_psnr = compute_psnr_db(&preview_mid, export_mid);

        // 2) 演出完了後（1800ms = frame 54）: 画面いっぱいで確認画面と高一致すること
        let post_time_ms = 1_800u32;
        let post_frame_idx = 54usize;
        let preview_post = render_preview_rgba(&app, &pid, post_time_ms);
        let export_post = &frames[post_frame_idx];
        assert_all_edges_and_corners_covered(
            &preview_post,
            80.0,
            &format!("{}・確認画・演出完了後", style.key()),
        );
        assert_all_edges_and_corners_covered(
            export_post,
            80.0,
            &format!("{}・書き出し・演出完了後", style.key()),
        );
        let post_psnr = compute_psnr_db(&preview_post, export_post);

        eprintln!(
            "[#406] 90° Cover + {}: mid_PSNR={mid_psnr:.2} dB, post_PSNR={post_psnr:.2} dB",
            style.key()
        );
        assert!(
            post_psnr >= 34.0,
            "Issue #406 ({}): 演出完了後の確認画面と書き出しが一致しない: post_PSNR={post_psnr:.2} dB < 34.0 dB",
            style.key()
        );
    }
}

/// Issue #407: 一色の画像 RGB(136,136,136) にビネットを弱 (0.22)・中 (0.50)・強 (0.85) で付けたとき、
/// 確認画面と書き出し動画の中央・中間・四隅の明るさ差が 256 段階で 5 以内に収まることを確認する。
#[test]
fn scenario_407_vignette_weak_medium_strong_preview_and_export_match_within_5_levels() {
    if !ffmpeg_available() {
        return;
    }

    const W: u32 = 320;
    const H: u32 = 180;
    const FPS: u32 = 30;

    let ws = Workspace::new("issue_407");
    let gray_png = ws.path("uniform_gray_136.png");
    create_solid_png(&gray_png, W, H, [136, 136, 136]);

    let levels = [
        ("弱(0.22)", 0.22_f64),
        ("中(0.50)", 0.50_f64),
        ("強(0.85)", 0.85_f64),
    ];
    let sample_points = [
        ("center", (W / 2, H / 2)),
        ("mid_tl", (W / 4, H / 4)),
        ("mid_br", (W * 3 / 4, H * 3 / 4)),
        ("corner_tl", (2, 2)),
        ("corner_tr", (W - 3, 2)),
        ("corner_bl", (2, H - 3)),
        ("corner_br", (W - 3, H - 3)),
    ];

    // 1) クリップ効果 `EffectKind::Vignette` と 2) 調整クリップ `vignette_intensity` の両方を検証
    for use_adjustment_clip in [false, true] {
        let mode_name = if use_adjustment_clip {
            "AdjustmentClip"
        } else {
            "ClipEffect"
        };
        let mut prev_corner_export = 255.0_f64;

        for (label, intensity) in levels {
            let app = ShitateyaApp::new();
            let pid = app
                .create_project(
                    format!("Issue407 {mode_name} {label}"),
                    CanvasSpec {
                        width: W,
                        height: H,
                        fps: FPS,
                        background_hex: "#000000".to_string(),
                    },
                    "gui",
                )
                .expect("create project")
                .document
                .id;

            let mut clip = make_clip("clip_gray", "Uniform Gray", &gray_png, 0, 500);
            if !use_adjustment_clip {
                clip.effects.push(EffectSpec {
                    id: "eff_vig".to_string(),
                    kind: EffectKind::Vignette,
                    enabled: true,
                    intensity,
                    color_hex: None,
                    secondary: None,
                });
            }
            app.add_timeline_clip(&pid, "v1", clip, ClipPlacementMode::Append, "gui")
                .expect("add gray clip");

            if use_adjustment_clip {
                let mut adj = AdjustmentClip::new("adj_vig", "Vignette", 0, 500);
                adj.vignette_intensity = intensity;
                app.upsert_adjustment_clip(&pid, adj, "gui")
                    .expect("upsert vignette adjustment clip");
            }

            let preview = render_preview_rgba(&app, &pid, 200);
            let out_mp4 = ws.path(&format!("vig_{mode_name}_{:.2}.mp4", intensity));
            let frames = export_mp4(&app, &pid, &out_mp4, W, H, FPS, false);
            let export = &frames[6];

            let mut max_diff = 0.0_f64;
            for (pt_name, (x, y)) in sample_points {
                let p_luma = pixel_luma(*preview.get_pixel(x, y));
                let e_luma = pixel_luma(*export.get_pixel(x, y));
                let diff = (p_luma - e_luma).abs();
                if diff > max_diff {
                    max_diff = diff;
                }
                if pt_name == "center" {
                    assert!(
                        (p_luma - 136.0).abs() <= 2.5 && (e_luma - 136.0).abs() <= 2.5,
                        "[{mode_name} {label}] 中央が 136±2 から逸脱: preview={p_luma:.1}, export={e_luma:.1}"
                    );
                }
                assert!(
                    diff <= 5.0,
                    "[{mode_name} {label}] {pt_name} で確認画と書き出しが 5 超乖離: preview={p_luma:.1}, export={e_luma:.1}, diff={diff:.2}"
                );
            }

            let corner_p = pixel_luma(*preview.get_pixel(2, 2));
            let corner_e = pixel_luma(*export.get_pixel(2, 2));
            eprintln!(
                "[#407] {mode_name} {label}: corner preview={corner_p:.1}, export={corner_e:.1}, max_diff={max_diff:.2}"
            );
            assert!(
                corner_e < prev_corner_export - 10.0,
                "[{mode_name} {label}] 強さに応じて四隅が単調に暗くなっていない: prev={prev_corner_export:.1}, cur={corner_e:.1}"
            );
            prev_corner_export = corner_e;
        }
    }
}

/// Issue #408: 複数場面の映像（V1）＋純白の題字（V2）＋白い字幕がある動画で、
/// 映像トラック V1 のみを対象にした調整クリップ（`target_track_ids=["v1"]` および
/// `apply_below_track_id="v2"`）を重ね、確認画面と書き出し動画の両方で V1 は暗くなり、
/// V2 の白い題字と字幕は純白（RGB >= 250）のまま変わらないことを確認する。
#[test]
fn scenario_408_scoped_adjustment_clip_grades_footage_without_darkening_upper_white_title() {
    if !ffmpeg_available() {
        return;
    }

    const W: u32 = 360;
    const H: u32 = 640;
    const FPS: u32 = 30;

    let ws = Workspace::new("issue_408");
    let scene1_png = ws.path("v1_scene1.png");
    let scene2_png = ws.path("v1_scene2.png");
    let title_png = ws.path("v2_white_title.png");

    create_solid_png(&scene1_png, W, H, [195, 185, 170]);
    create_solid_png(&scene2_png, W, H, [175, 195, 185]);

    // 透明背景の上に純白 RGB(255,255,255) の題字ブロックを上部 (y=40..130) へ描いた PNG
    let mut title_img = RgbaImage::from_pixel(W, H, Rgba([0, 0, 0, 0]));
    for y in 40..130 {
        for x in 30..(W - 30) {
            title_img.put_pixel(x, y, Rgba([255, 255, 255, 255]));
        }
    }
    title_img.save(&title_png).expect("save white title png");

    let build_base_project = |app: &ShitateyaApp, label: &str| -> String {
        let pid = app
            .create_project(
                label.to_string(),
                CanvasSpec {
                    width: W,
                    height: H,
                    fps: FPS,
                    background_hex: "#000000".to_string(),
                },
                "gui",
            )
            .expect("create project")
            .document
            .id;

        app.add_timeline_clip(
            &pid,
            "v1",
            make_clip("v1_c1", "Scene 1", &scene1_png, 0, 1_000),
            ClipPlacementMode::Append,
            "gui",
        )
        .expect("add scene 1");
        app.add_timeline_clip(
            &pid,
            "v1",
            make_clip("v1_c2", "Scene 2", &scene2_png, 1_000, 1_000),
            ClipPlacementMode::Append,
            "gui",
        )
        .expect("add scene 2");

        let mut title_clip = make_clip("v2_title", "White Title", &title_png, 0, 2_000);
        title_clip.fit_mode = Some(ClipFitMode::Cover);
        app.add_timeline_clip(&pid, "v2", title_clip, ClipPlacementMode::Exact, "gui")
            .expect("add v2 title");

        app.upsert_subtitle_cue(
            &pid,
            "sub_1",
            SubtitleCue {
                id: "cue_1".to_string(),
                start_ms: 0,
                end_ms: 2_000,
                text: "白い字幕テスト".to_string(),
                style: SubtitleStyle {
                    font_size: 28,
                    color_hex: "#ffffff".to_string(),
                    background_hex: "#000000".to_string(),
                    position: SubtitlePosition::Bottom,
                    ..SubtitleStyle::default()
                },
                karaoke: None,
            },
            "gui",
        )
        .expect("add white subtitle");

        pid
    };

    // 調整前の基準値を取得（V1 の隅と中央、V2 の白題字）
    let base_app = ShitateyaApp::new();
    let base_pid = build_base_project(&base_app, "Issue408 Baseline");
    let base_preview_s1 = render_preview_rgba(&base_app, &base_pid, 500);
    let base_v1_luma = pixel_luma(*base_preview_s1.get_pixel(20, 320));
    let base_title_px = *base_preview_s1.get_pixel(W / 2, 85);
    assert!(
        base_title_px[0] >= 254 && base_title_px[1] >= 254 && base_title_px[2] >= 254,
        "基準状態で V2 の題字は純白であること: got={base_title_px:?}"
    );

    // 1) `target_track_ids = ["v1"]` と 2) `apply_below_track_id = Some("v2")` の両方を検証
    for (scope_label, target_track_ids, apply_below_track_id) in [
        ("target_track_ids=[v1]", vec!["v1".to_string()], None),
        (
            "apply_below_track_id=v2",
            Vec::new(),
            Some("v2".to_string()),
        ),
    ] {
        let app = ShitateyaApp::new();
        let pid = build_base_project(&app, &format!("Issue408 {scope_label}"));

        let mut adj = AdjustmentClip::new("adj_grade", "V1 Dark + Vignette", 0, 2_000);
        adj.vignette_intensity = 0.65;
        adj.color_adjustment.exposure = -1.2;
        adj.target_track_ids = target_track_ids;
        adj.apply_below_track_id = apply_below_track_id;
        app.upsert_adjustment_clip(&pid, adj, "gui")
            .expect("upsert scoped adjustment clip");

        let out_mp4 = ws.path(&format!(
            "scoped_{}.mp4",
            scope_label.replace(['[', ']', '='], "_")
        ));
        let frames = export_mp4(&app, &pid, &out_mp4, W, H, FPS, true);
        assert!(frames.len() >= 55);

        for (scene_label, time_ms, frame_idx) in
            [("Scene 1", 500u32, 15usize), ("Scene 2", 1_500u32, 45usize)]
        {
            let prev = render_preview_rgba(&app, &pid, time_ms);
            let exp = &frames[frame_idx];

            // V1 映像領域（左端付近 y=320: 露出下げ＋ビネットの両方が効く場所）は明確に暗くなること
            let p_v1 = pixel_luma(*prev.get_pixel(20, 320));
            let e_v1 = pixel_luma(*exp.get_pixel(20, 320));
            assert!(
                p_v1 < base_v1_luma - 30.0 && e_v1 < base_v1_luma - 30.0,
                "[{scope_label} {scene_label}] V1 映像に調整が効いていない: base={base_v1_luma:.1}, preview={p_v1:.1}, export={e_v1:.1}"
            );

            // V2 の純白題字領域 (x=W/2, y=85 および左端寄り x=45, y=55) は純白のまま保たれること
            for (pt_label, (tx, ty)) in [("題字中央", (W / 2, 85)), ("題字左上端", (45, 55))]
            {
                let p_t = *prev.get_pixel(tx, ty);
                let e_t = *exp.get_pixel(tx, ty);
                assert!(
                    p_t[0] >= 250 && p_t[1] >= 250 && p_t[2] >= 250,
                    "[{scope_label} {scene_label} {pt_label}] 確認画面で V2 白題字が暗くなった: got={p_t:?}"
                );
                assert!(
                    e_t[0] >= 250 && e_t[1] >= 250 && e_t[2] >= 250,
                    "[{scope_label} {scene_label} {pt_label}] 書き出し動画で V2 白題字が暗くなった: got={e_t:?}"
                );
            }

            eprintln!(
                "[#408] {scope_label} {scene_label}: V1 luma {base_v1_luma:.1} -> prev={p_v1:.1}/exp={e_v1:.1}, V2 title prev={:?}/exp={:?}",
                *prev.get_pixel(45, 55),
                *exp.get_pixel(45, 55)
            );
        }
    }

    // 対照確認: スコープ未指定（従来の全体適用）では V2 白題字も暗くなること
    {
        let app = ShitateyaApp::new();
        let pid = build_base_project(&app, "Issue408 Legacy Global");
        let mut adj = AdjustmentClip::new("adj_global", "Global Dark + Vignette", 0, 2_000);
        adj.vignette_intensity = 0.65;
        adj.color_adjustment.exposure = -1.2;
        app.upsert_adjustment_clip(&pid, adj, "gui")
            .expect("upsert global adjustment clip");

        let prev = render_preview_rgba(&app, &pid, 500);
        let title_luma = pixel_luma(*prev.get_pixel(45, 55));
        assert!(
            title_luma < 210.0,
            "対照確認: 全体適用の調整クリップは従来どおり V2 にも効くこと (luma={title_luma:.1})"
        );
    }
}
