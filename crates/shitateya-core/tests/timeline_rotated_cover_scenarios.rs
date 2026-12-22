//! 利用者シナリオ: 回転や拡大の動きを付けた「画面いっぱい」素材でも四隅に余白が出ず、
//! 確認用静止画と書き出し動画の見え方が一致する（Issue #105）
//!
//! 正本: `docs/system/scenarios/timeline-rotated-cover-margin.md`

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipFitMode, ClipPlacementMode, ClipTransform, EasingKind,
    EffectKind, EffectSpec, EncoderSpeed, KeyframeProperty, KeyframeSpec, TimelineClip,
    VideoEncodingSettings, VideoExportSpec,
};
use shitateya_core::media_binaries::{
    is_media_binary_available, resolve_media_binary, MediaBinary,
};

const W: u32 = 540;
const H: u32 = 960;
const FPS: u32 = 30;
const PHOTO_W: u32 = 1600;
const PHOTO_H: u32 = 1200;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct Workspace {
    root: PathBuf,
}

impl Workspace {
    fn new(label: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "shitateya_rotated_cover_{label}_{}_{}",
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
        eprintln!("ffmpeg / ffprobe が無いため、実書き出しシナリオをスキップします");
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

/// どの画素も十分明るい（輝度 >= 110）横長テクスチャ写真を作る。
/// 回転や拡大が正しく効いていることを PSNR で敏感に測れるよう、非対称なグラデーションと斜め縞を入れる。
fn create_bright_textured_photo(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    for (x, y, px) in img.enumerate_pixels_mut() {
        let nx = f64::from(x) / f64::from(width);
        let ny = f64::from(y) / f64::from(height);
        let wave = ((f64::from(x) * 0.045 + f64::from(y) * 0.025).sin() * 24.0) as i32;
        let checker = if ((x / 40) ^ (y / 40)) & 1 == 1 {
            16
        } else {
            -16
        };
        let r = (155.0 + nx * 70.0 + f64::from(wave + checker)).clamp(110.0, 245.0) as u8;
        let g = (145.0 + ny * 70.0 - f64::from(wave / 2) + f64::from(checker)).clamp(110.0, 245.0)
            as u8;
        let b = (135.0 + (1.0 - nx) * 65.0 + f64::from(wave / 2)).clamp(110.0, 245.0) as u8;
        *px = Rgba([r, g, b, 255]);
    }
    img.save(path).expect("save textured photo");
}

/// 横長（960×540）の明るい動画素材を作る。
fn create_textured_video_from_photo(photo_path: &Path, video_path: &Path) {
    run_ffmpeg(&[
        "-loop",
        "1",
        "-framerate",
        &FPS.to_string(),
        "-t",
        "1.2",
        "-i",
        photo_path.to_str().expect("utf8"),
        "-vf",
        "scale=960:540:force_original_aspect_ratio=increase,crop=960:540,format=yuv420p",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "12",
        "-pix_fmt",
        "yuv420p",
        video_path.to_str().expect("utf8"),
    ]);
}

/// 横長（960×540）の単色動画。`with_marker` なら左上の角に紫の目印を描く。
fn create_solid_landscape_video(path: &Path, color: &str, with_marker: bool) {
    let vf = if with_marker {
        "drawbox=x=0:y=0:w=160:h=160:color=0xFF00FF:t=fill"
    } else {
        "null"
    };
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!("color=c={color}:s=960x540:r={FPS}:d=1.2"),
        "-vf",
        vf,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "12",
        path.to_str().expect("utf8"),
    ]);
}

fn decode_all_frames_rgb(mp4_path: &Path, width: u32, height: u32) -> Vec<RgbaImage> {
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
    let mse = mse_sum / count;
    if mse <= 1e-12 {
        99.0
    } else {
        10.0 * (255.0_f64 * 255.0 / mse).log10()
    }
}

fn assert_all_corners_and_edges_covered(img: &RgbaImage, min_luma: f64, label: &str) {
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

fn is_color(px: Rgba<u8>, expected: [u8; 3]) -> bool {
    (0..3).all(|ch| (i16::from(px[ch]) - i16::from(expected[ch])).abs() <= 45)
}

fn create_project(app: &ShitateyaApp, name: &str) -> String {
    app.create_project(
        name.to_string(),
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
    .id
}

fn export_mp4(app: &ShitateyaApp, project_id: &str, out_path: &Path) -> Vec<RgbaImage> {
    let outcome = app
        .export_video_with_encoding(
            project_id,
            &VideoExportSpec {
                output_path: out_path.to_string_lossy().to_string(),
                width: W,
                height: H,
                fps: FPS,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
            &VideoEncodingSettings {
                crf: Some(14),
                encoder_preset: Some(EncoderSpeed::Fast),
                ..VideoEncodingSettings::default()
            },
        )
        .expect("export mp4 succeeds");
    assert!(outcome.executed_ffmpeg, "ffmpeg must actually execute");
    decode_all_frames_rgb(out_path, W, H)
}

#[test]
fn scenario_rotated_cover_static_and_animated_with_zoom_has_zero_black_corners_and_matches_preview()
{
    if !ffmpeg_available() {
        return;
    }

    let ws = Workspace::new("main");
    let photo = ws.path("textured_photo.bmp");
    let video = ws.path("textured_video.mp4");
    create_bright_textured_photo(&photo, PHOTO_W, PHOTO_H);
    create_textured_video_from_photo(&photo, &video);

    // 1. 静的回転 15° + ズーム 1.0 -> 1.15（Cover・高精細写真）
    {
        let app = ShitateyaApp::new();
        let pid = create_project(&app, "静的15度カバーズーム");
        app.add_timeline_clip(
            &pid,
            "v1",
            TimelineClip {
                id: "clip_static_15".to_string(),
                name: "15度傾き写真".to_string(),
                source_path: photo.to_string_lossy().to_string(),
                start_ms: 0,
                duration_ms: 1_000,
                source_in_ms: 0,
                transform: ClipTransform {
                    rotation_deg: 15.0,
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
                fit_mode: Some(ClipFitMode::Cover),
                start_frame: None,
                duration_frames: None,
                source_in_frame: None,
            },
            ClipPlacementMode::Append,
            "gui",
        )
        .expect("add static rotated cover clip");

        for (id, time_ms, value) in [("kf_z0", 0, 1.00), ("kf_z1", 1_000, 1.15)] {
            app.upsert_clip_keyframe(
                &pid,
                "v1",
                "clip_static_15",
                KeyframeSpec {
                    id: id.to_string(),
                    property: KeyframeProperty::Zoom,
                    time_ms,
                    value,
                    easing: EasingKind::Linear,
                },
                "gui",
            )
            .expect("zoom kf");
        }

        let frames = export_mp4(&app, &pid, &ws.path("static_15_zoom.mp4"));
        assert!(frames.len() >= 30);

        for (label, frame_idx, time_ms) in [("始め", 0, 0), ("途中", 15, 500), ("終わり", 29, 967)]
        {
            let prev = render_preview_rgba(&app, &pid, time_ms);
            let exp = &frames[frame_idx];
            assert_all_corners_and_edges_covered(
                &prev,
                80.0,
                &format!("静的15度・確認画・{label}"),
            );
            assert_all_corners_and_edges_covered(
                exp,
                80.0,
                &format!("静的15度・書き出し・{label}"),
            );
            let psnr = compute_psnr_db(&prev, exp);
            assert!(
                psnr >= 28.0,
                "静的15度カバーズーム {label}: 確認画と書き出しの PSNR が低い ({psnr:.2} dB < 28 dB)"
            );
            eprintln!("  [PASS] 静的15度カバーズーム {label}: PSNR={psnr:.2} dB");
        }
    }

    // 2. 動的回転 0° -> 15° + ズーム 1.0 -> 1.15（Cover・動画素材）
    {
        let app = ShitateyaApp::new();
        let pid = create_project(&app, "動的回転カバーズーム動画");
        app.add_timeline_clip(
            &pid,
            "v1",
            TimelineClip {
                id: "clip_anim_rot".to_string(),
                name: "回転しながら寄る動画".to_string(),
                source_path: video.to_string_lossy().to_string(),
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
                fit_mode: Some(ClipFitMode::Cover),
                start_frame: None,
                duration_frames: None,
                source_in_frame: None,
            },
            ClipPlacementMode::Append,
            "gui",
        )
        .expect("add animated rotation cover clip");

        for (id, prop, time_ms, value) in [
            ("kf_r0", KeyframeProperty::Rotation, 0, 0.0),
            ("kf_r1", KeyframeProperty::Rotation, 1_000, 15.0),
            ("kf_z0", KeyframeProperty::Zoom, 0, 1.00),
            ("kf_z1", KeyframeProperty::Zoom, 1_000, 1.15),
        ] {
            app.upsert_clip_keyframe(
                &pid,
                "v1",
                "clip_anim_rot",
                KeyframeSpec {
                    id: id.to_string(),
                    property: prop,
                    time_ms,
                    value,
                    easing: EasingKind::Linear,
                },
                "gui",
            )
            .expect("keyframe");
        }

        let frames = export_mp4(&app, &pid, &ws.path("anim_0_to_15_zoom.mp4"));
        assert!(frames.len() >= 30);

        for (label, frame_idx, time_ms) in [("始め", 0, 0), ("途中", 15, 500), ("終わり", 29, 967)]
        {
            let prev = render_preview_rgba(&app, &pid, time_ms);
            let exp = &frames[frame_idx];
            assert_all_corners_and_edges_covered(
                &prev,
                80.0,
                &format!("動的0->15度・確認画・{label}"),
            );
            assert_all_corners_and_edges_covered(
                exp,
                80.0,
                &format!("動的0->15度・書き出し・{label}"),
            );
            let psnr = compute_psnr_db(&prev, exp);
            assert!(
                psnr >= 28.0,
                "動的0->15度カバーズーム {label}: 確認画と書き出しの PSNR が低い ({psnr:.2} dB < 28 dB)"
            );
            eprintln!("  [PASS] 動的0->15度カバーズーム {label}: PSNR={psnr:.2} dB");
        }

        // 回転キーフレームが書き出しで実際に効いてフレーム内容が変化していること
        let start_vs_end_psnr = compute_psnr_db(&frames[0], &frames[29]);
        assert!(
            start_vs_end_psnr < 26.0,
            "動的回転+ズームの始めと終わりが同一画になっている (PSNR={start_vs_end_psnr:.2} dB)"
        );
    }

    // 3. Issue #105 再現: 90度回転・画面いっぱい・ズーム 1.0 -> 1.3 の黄動画を赤動画の上へ重ねる
    {
        let red_vid = ws.path("bg_red.mp4");
        let yellow_vid = ws.path("fg_yellow_marker.mp4");
        create_solid_landscape_video(&red_vid, "red", false);
        create_solid_landscape_video(&yellow_vid, "yellow", true);

        let app = ShitateyaApp::new();
        let pid = create_project(&app, "90度回転カバーズーム重ね");
        app.add_timeline_clip(
            &pid,
            "v1",
            TimelineClip {
                id: "bg_red".to_string(),
                name: "背景赤".to_string(),
                source_path: red_vid.to_string_lossy().to_string(),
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
                fit_mode: Some(ClipFitMode::Cover),
                start_frame: None,
                duration_frames: None,
                source_in_frame: None,
            },
            ClipPlacementMode::Append,
            "gui",
        )
        .expect("add red bg");

        app.add_timeline_clip(
            &pid,
            "v2",
            TimelineClip {
                id: "fg_yellow".to_string(),
                name: "90度回転黄".to_string(),
                source_path: yellow_vid.to_string_lossy().to_string(),
                start_ms: 0,
                duration_ms: 1_000,
                source_in_ms: 0,
                transform: ClipTransform {
                    rotation_deg: 90.0,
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
                fit_mode: Some(ClipFitMode::Cover),
                start_frame: None,
                duration_frames: None,
                source_in_frame: None,
            },
            ClipPlacementMode::Exact,
            "gui",
        )
        .expect("add yellow fg");

        for (id, time_ms, value) in [("kf_yz0", 0, 1.0), ("kf_yz1", 1_000, 1.3)] {
            app.upsert_clip_keyframe(
                &pid,
                "v2",
                "fg_yellow",
                KeyframeSpec {
                    id: id.to_string(),
                    property: KeyframeProperty::Zoom,
                    time_ms,
                    value,
                    easing: EasingKind::Linear,
                },
                "gui",
            )
            .expect("yellow zoom kf");
        }

        let frames = export_mp4(&app, &pid, &ws.path("rot90_over_red.mp4"));
        assert!(frames.len() >= 30);

        let yellow = [255u8, 255, 0];
        let red = [255u8, 0, 0];
        let magenta = [255u8, 0, 255];

        for (label, frame_idx, time_ms) in [("始め", 0, 0), ("途中", 15, 500), ("終わり", 29, 967)]
        {
            let prev = render_preview_rgba(&app, &pid, time_ms);
            let exp = &frames[frame_idx];
            for (pt_name, (x, y)) in [
                ("上端中央", (W / 2, 4)),
                ("下端中央", (W / 2, H - 5)),
                ("左端中央", (4, H / 2)),
                ("右端中央", (W - 5, H / 2)),
                ("左上角", (4, 4)),
                ("左下角", (4, H - 5)),
                ("右下角", (W - 5, H - 5)),
            ] {
                let p_px = *prev.get_pixel(x, y);
                let e_px = *exp.get_pixel(x, y);
                assert!(
                    is_color(p_px, yellow) && !is_color(p_px, red),
                    "90度回転確認画 {label} {pt_name}: 黄色で覆われていない got={p_px:?}"
                );
                assert!(
                    is_color(e_px, yellow) && !is_color(e_px, red),
                    "90度回転書き出し {label} {pt_name}: 下の赤がのぞいた got={e_px:?}"
                );
            }
            // 時計回り 90° で左上の紫目印が右上付近にあること（t=0 のみズーム 1.0 で確実に枠内）
            if frame_idx == 0 {
                let marker_pt = (W - 60, 60);
                assert!(
                    is_color(*prev.get_pixel(marker_pt.0, marker_pt.1), magenta),
                    "90度回転確認画: 右上の紫目印が見つからない"
                );
                assert!(
                    is_color(*exp.get_pixel(marker_pt.0, marker_pt.1), magenta),
                    "90度回転書き出し: 右上の紫目印が見つからない"
                );
            }
            let psnr = compute_psnr_db(&prev, exp);
            assert!(
                psnr >= 28.0,
                "90度回転カバーズーム {label}: 確認画と書き出しの PSNR が低い ({psnr:.2} dB)"
            );
            eprintln!("  [PASS] 90度回転カバーズーム {label}: PSNR={psnr:.2} dB");
        }
    }
}

#[test]
fn scenario_unrotated_cover_and_contain_and_ffmpeg_fallback_keep_exact_parity() {
    if !ffmpeg_available() {
        return;
    }

    let ws = Workspace::new("regression");
    let photo_4_3 = ws.path("textured_photo_4_3.bmp");
    let photo_16_9 = ws.path("textured_photo_16_9.bmp");
    create_bright_textured_photo(&photo_4_3, PHOTO_W, PHOTO_H);
    create_bright_textured_photo(&photo_16_9, 1280, 720);

    // 1. 回転なしの Cover と Contain が回帰なく確認画と一致すること
    for (mode_label, src_path, fit_mode, expect_margins) in [
        ("回転なしCover", &photo_4_3, ClipFitMode::Cover, false),
        ("回転なしContain", &photo_16_9, ClipFitMode::Contain, true),
    ] {
        let app = ShitateyaApp::new();
        let pid = create_project(&app, mode_label);
        app.add_timeline_clip(
            &pid,
            "v1",
            TimelineClip {
                id: "clip_static".to_string(),
                name: mode_label.to_string(),
                source_path: src_path.to_string_lossy().to_string(),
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
                fit_mode: Some(fit_mode),
                start_frame: None,
                duration_frames: None,
                source_in_frame: None,
            },
            ClipPlacementMode::Append,
            "gui",
        )
        .expect("add static clip");

        let frames = export_mp4(&app, &pid, &ws.path(&format!("{mode_label}.mp4")));
        assert!(frames.len() >= 15);
        let prev = render_preview_rgba(&app, &pid, 250);
        let exp = &frames[7];

        if expect_margins {
            assert!(
                pixel_luma(*exp.get_pixel(W / 2, 10)) < 15.0
                    && pixel_luma(*exp.get_pixel(W / 2, H - 11)) < 15.0,
                "{mode_label}: 上下のレターボックス余白が失われた"
            );
            assert!(
                pixel_luma(*exp.get_pixel(W / 2, H / 2)) >= 80.0,
                "{mode_label}: 中央に素材が表示されていない"
            );
        } else {
            assert_all_corners_and_edges_covered(exp, 80.0, mode_label);
        }

        let psnr = compute_psnr_db(&prev, exp);
        assert!(
            psnr >= 28.0,
            "{mode_label}: 確認画と書き出しの PSNR が低い ({psnr:.2} dB < 28 dB)"
        );
        eprintln!("  [PASS] {mode_label}: PSNR={psnr:.2} dB");
    }

    // 2. FFmpeg フォールバック経路（Border 付き回転 Cover + ズーム/回転キーフレーム）でも四隅に余白が出ないこと
    {
        let app = ShitateyaApp::new();
        let pid = create_project(&app, "FFmpegフォールバック回転カバー");
        app.add_timeline_clip(
            &pid,
            "v1",
            TimelineClip {
                id: "clip_border_rot".to_string(),
                name: "枠付き回転カバー".to_string(),
                source_path: photo_4_3.to_string_lossy().to_string(),
                start_ms: 0,
                duration_ms: 500,
                source_in_ms: 0,
                transform: ClipTransform {
                    rotation_deg: 15.0,
                    ..ClipTransform::default()
                },
                adjustment: ClipColorAdjustment::default(),
                transition_in: None,
                keyframes: Vec::new(),
                effects: vec![EffectSpec {
                    id: "eff_border".to_string(),
                    kind: EffectKind::Border,
                    enabled: true,
                    intensity: 4.0,
                    color_hex: Some("#ffffff".to_string()),
                    secondary: None,
                }],
                volume_db: 0.0,
                audio_gain_db: 0.0,
                fade_in_ms: 0,
                fade_out_ms: 0,
                muted: false,
                fit_mode: Some(ClipFitMode::Cover),
                start_frame: None,
                duration_frames: None,
                source_in_frame: None,
            },
            ClipPlacementMode::Append,
            "gui",
        )
        .expect("add bordered rotated clip");

        for (id, prop, time_ms, value) in [
            ("kf_br0", KeyframeProperty::Rotation, 0, 0.0),
            ("kf_br1", KeyframeProperty::Rotation, 500, 15.0),
            ("kf_bz0", KeyframeProperty::Zoom, 0, 1.00),
            ("kf_bz1", KeyframeProperty::Zoom, 500, 1.15),
        ] {
            app.upsert_clip_keyframe(
                &pid,
                "v1",
                "clip_border_rot",
                KeyframeSpec {
                    id: id.to_string(),
                    property: prop,
                    time_ms,
                    value,
                    easing: EasingKind::Linear,
                },
                "gui",
            )
            .expect("fallback kf");
        }

        let frames = export_mp4(&app, &pid, &ws.path("fallback_border_rot.mp4"));
        assert!(frames.len() >= 15);
        for (label, idx) in [("始め", 0), ("途中", 7), ("終わり", 14)] {
            assert_all_corners_and_edges_covered(
                &frames[idx],
                80.0,
                &format!("FFmpegフォールバック・{label}"),
            );
        }
        eprintln!("  [PASS] FFmpegフォールバック（Border付き動的回転+ズームCover）: 四隅被覆 OK");
    }
}
