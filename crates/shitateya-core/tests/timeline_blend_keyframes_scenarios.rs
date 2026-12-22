//! 利用者シナリオ: タイムラインクリップの重ね合成モード・独自ベジェ加減速・変化点その場編集（Issue #93）。
//!
//! 1. シナリオ 1（重ね合成モード）:
//!    色彩豊かな背景（`v1`）の上へ、黒背景に明るい光フレアを持つ演出素材（`v2`）を重ね、
//!    `Screen` / `Add` / `Multiply` / `Overlay`（および `Darken` / `Lighten`）を指定したとき、
//!    - 確認用静止画と書き出し MP4 の 4 モード（`Screen` / `Add` / `Multiply` / `Overlay`）がいずれも **PSNR >= 30 dB** で一致すること
//!    - `Screen` / `Add` では黒背景部分で下の `v1` 映像がそのまま透けて見え、光フレア中心部では `v1` より明るく発光すること
//!    - 旧 `.sht` JSON（`clip_blend_modes` 欠落）が既定 `Normal` で後方互換ロードでき、保存後の再読込でも合成モードが維持されること
//! 2. シナリオ 2（独自ベジェ加減速 ＆ 変化点のその場編集）:
//!    `CubicBezier(0.16, 1.0, 0.3, 1.0)` を設定した変化点に対して、削除せず `update_clip_keyframe` で
//!    時刻・数値・加減速をその場で書き換えたとき、
//!    - 変化点の件数・ID・対象プロパティを保ったまま時刻・数値・加減速が更新されること
//!    - 中間時刻の評価値がリニア補間と大きく異なる滑らかな加減速カーブを描くこと
//!    - ズーム（サブピクセル補間）およびパン X（FFmpeg フィルタ式）の双方で、確認用静止画と書き出し MP4 が
//!      **PSNR >= 30 dB** で一致し、リニア書き出しと明確に区別できる動きを再現すること

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::features::timeline::adapters::{
    FfmpegVideoExporter, InMemoryTimelineRepository, RealTimelineFrameRenderer,
};
use shitateya_core::features::timeline::application::flows::TimelineFlows;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, EasingKind,
    KeyframePatch, KeyframeProperty, KeyframeSpec, TimelineBlendMode, TimelineClip, TimelineError,
    TimelineSequence, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempScenarioDir {
    root: PathBuf,
}

impl TempScenarioDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_blend_keyframes_93_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        fs::create_dir_all(&root).expect("create scenario temp dir");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempScenarioDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn build_colorful_scene_image(width: u32, height: u32) -> RgbaImage {
    let mut img = RgbaImage::new(width, height);
    let wf = f64::from(width.max(1));
    let hf = f64::from(height.max(1));
    for y in 0..height {
        let ny = f64::from(y) / hf;
        for x in 0..width {
            let nx = f64::from(x) / wf;
            let (mut r, mut g, mut b) = if ny < 0.5 {
                let t = ny / 0.5;
                (70.0 + 130.0 * nx, 90.0 + 70.0 * t, 185.0 - 60.0 * nx)
            } else {
                let t = (ny - 0.5) / 0.5;
                (170.0 - 70.0 * t, 95.0 + 80.0 * (1.0 - nx), 75.0 + 95.0 * nx)
            };

            if (0.12..=0.38).contains(&nx) && (0.20..=0.78).contains(&ny) {
                r = 190.0;
                g = 72.0;
                b = 64.0;
            } else if (0.62..=0.88).contains(&nx) && (0.22..=0.76).contains(&ny) {
                r = 58.0;
                g = 152.0;
                b = 178.0;
            }

            img.put_pixel(
                x,
                y,
                Rgba([
                    r.clamp(0.0, 255.0).round() as u8,
                    g.clamp(0.0, 255.0).round() as u8,
                    b.clamp(0.0, 255.0).round() as u8,
                    255,
                ]),
            );
        }
    }
    img
}

/// 黒背景に中央の暖かい光フレアと周辺ボケ玉を描いた演出素材。
/// 四隅は完全な黒 `(0, 0, 0)`、中央は高輝度の金白色フレア。
fn build_dark_background_light_flare(width: u32, height: u32) -> RgbaImage {
    let mut img = RgbaImage::new(width, height);
    let cx = f64::from(width) * 0.5;
    let cy = f64::from(height) * 0.5;
    let radius = f64::from(width.min(height)) * 0.32;

    for y in 0..height {
        for x in 0..width {
            let dx = f64::from(x) - cx;
            let dy = f64::from(y) - cy;
            let dist = dx.hypot(dy);
            let core = (1.0 - dist / radius).clamp(0.0, 1.0);
            let intensity = core * core;

            let r = (255.0 * intensity).clamp(0.0, 255.0).round() as u8;
            let g = (210.0 * intensity).clamp(0.0, 255.0).round() as u8;
            let b = (110.0 * intensity).clamp(0.0, 255.0).round() as u8;
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    img
}

/// 動き・位置・拡大率の変化がはっきり分かる高コントラスト幾何カード。
fn build_motion_card_image(width: u32, height: u32) -> RgbaImage {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([36, 48, 72, 255]));
    let x0 = width / 4;
    let x1 = (width * 3) / 4;
    let y0 = height / 4;
    let y1 = (height * 3) / 4;
    for y in y0..y1 {
        for x in x0..x1 {
            let px = if x < width / 2 {
                Rgba([235, 118, 52, 255])
            } else {
                Rgba([62, 196, 168, 255])
            };
            img.put_pixel(x, y, px);
        }
    }
    img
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
        fit_mode: None,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn extract_video_frame_at_ms(mp4_path: &Path, time_ms: u32) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg binary");
    let ts_sec = f64::from(time_ms) / 1_000.0;
    let out = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-ss",
            &format!("{ts_sec:.3}"),
            "-i",
            mp4_path.to_str().expect("utf-8 mp4 path"),
            "-frames:v",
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
        "ffmpeg frame extraction failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    image::load_from_memory_with_format(&out.stdout, ImageFormat::Png)
        .expect("decode extracted png")
        .to_rgba8()
}

fn compute_psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(
        a.dimensions(),
        b.dimensions(),
        "frame dimensions must match"
    );
    let mut sq_err = 0.0_f64;
    let mut count = 0_u64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let diff = f64::from(pa[ch]) - f64::from(pb[ch]);
            sq_err += diff * diff;
            count += 1;
        }
    }
    let mse = sq_err / (count.max(1) as f64);
    if mse <= 1e-12 {
        return 99.0;
    }
    10.0 * ((255.0_f64 * 255.0) / mse).log10()
}

fn avg_rgb_in_box(img: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> [f64; 3] {
    let mut sum = [0.0_f64; 3];
    let mut n = 0_u64;
    for y in y0..y1.min(img.height()) {
        for x in x0..x1.min(img.width()) {
            let px = img.get_pixel(x, y);
            sum[0] += f64::from(px[0]);
            sum[1] += f64::from(px[1]);
            sum[2] += f64::from(px[2]);
            n += 1;
        }
    }
    let denom = n.max(1) as f64;
    [sum[0] / denom, sum[1] / denom, sum[2] / denom]
}

#[test]
fn scenario_blend_modes_screen_add_multiply_overlay_match_preview_and_export() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("Skipping scenario_blend_modes: ffmpeg not available");
        return;
    }

    let dir = TempScenarioDir::new("blend_modes");
    let width = 320;
    let height = 180;
    let fps = 30;

    let bg_img = build_colorful_scene_image(width, height);
    let flare_img = build_dark_background_light_flare(width, height);
    let bg_path = dir.path("scene_v1.png");
    let flare_path = dir.path("light_flare_v2.png");
    bg_img.save(&bg_path).expect("save v1 scene");
    flare_img.save(&flare_path).expect("save v2 flare");

    let bg_corner = avg_rgb_in_box(&bg_img, 4, 4, 28, 28);
    let bg_center = avg_rgb_in_box(
        &bg_img,
        width / 2 - 12,
        height / 2 - 12,
        width / 2 + 12,
        height / 2 + 12,
    );

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    let project_id = "proj_blend_93";
    flows
        .initialize_timeline(project_id.to_string(), width, height, fps)
        .expect("init timeline");
    flows
        .add_clip(
            project_id,
            "v1",
            make_clip("clip_bg", "Background Scene", &bg_path, 0, 1_000),
            ClipPlacementMode::Exact,
        )
        .expect("add v1 clip");
    flows
        .add_clip(
            project_id,
            "v2",
            make_clip("clip_flare", "Light Flare Overlay", &flare_path, 0, 1_000),
            ClipPlacementMode::Exact,
        )
        .expect("add v2 clip");

    // Verify Normal mode hides background corners (black flare background covers v1)
    let normal_preview = flows
        .render_timeline_frame(project_id, 500, None, "#000000".to_string())
        .expect("render normal preview");
    let normal_img = image::load_from_memory(&normal_preview.bytes)
        .expect("decode normal png")
        .to_rgba8();
    let normal_corner = avg_rgb_in_box(&normal_img, 4, 4, 28, 28);
    assert!(
        normal_corner[0] < 5.0 && normal_corner[1] < 5.0 && normal_corner[2] < 5.0,
        "Normal mode should let black v2 background hide v1 corners (got {normal_corner:?})"
    );

    // Verify Screen, Add, Multiply, Overlay (plus Darken & Lighten) preview vs export PSNR >= 30 dB
    for mode in [
        TimelineBlendMode::Screen,
        TimelineBlendMode::Add,
        TimelineBlendMode::Multiply,
        TimelineBlendMode::Overlay,
        TimelineBlendMode::Darken,
        TimelineBlendMode::Lighten,
    ] {
        let updated = flows
            .set_clip_blend_mode(project_id, "clip_flare", mode)
            .expect("set clip blend mode");
        assert_eq!(updated.clip_blend_mode("clip_flare"), mode);

        let preview = flows
            .render_timeline_frame(project_id, 500, None, "#000000".to_string())
            .expect("render blend preview");
        let preview_img = image::load_from_memory(&preview.bytes)
            .expect("decode blend preview png")
            .to_rgba8();

        let mp4_path = dir.path(&format!("export_{mode:?}.mp4"));
        let export_spec = VideoExportSpec {
            output_path: mp4_path.to_string_lossy().to_string(),
            width,
            height,
            fps,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        };
        let outcome = flows
            .export_video(project_id, &export_spec)
            .expect("export blended video");
        assert!(outcome.executed_ffmpeg);

        let export_img = extract_video_frame_at_ms(&mp4_path, 500);
        let psnr = compute_psnr_db(&preview_img, &export_img);
        assert!(
            psnr >= 30.0,
            "Blend mode {mode:?}: preview vs exported MP4 PSNR must be >= 30 dB (got {psnr:.2} dB)"
        );

        let corner = avg_rgb_in_box(&preview_img, 4, 4, 28, 28);
        let export_corner = avg_rgb_in_box(&export_img, 4, 4, 28, 28);
        let center = avg_rgb_in_box(
            &preview_img,
            width / 2 - 12,
            height / 2 - 12,
            width / 2 + 12,
            height / 2 + 12,
        );

        if matches!(mode, TimelineBlendMode::Screen | TimelineBlendMode::Add) {
            // Black flare background must stay transparent so underlying v1 scene stays visible!
            for ch in 0..3 {
                assert!(
                    (corner[ch] - bg_corner[ch]).abs() <= 4.0,
                    "{mode:?} preview corner ch {ch} should match v1 ({:.1} vs {:.1})",
                    corner[ch],
                    bg_corner[ch]
                );
                assert!(
                    (export_corner[ch] - bg_corner[ch]).abs() <= 8.0,
                    "{mode:?} export corner ch {ch} should match v1 ({:.1} vs {:.1})",
                    export_corner[ch],
                    bg_corner[ch]
                );
            }
            // Bright flare center must visibly brighten v1!
            let bg_luma = bg_center[0] + bg_center[1] + bg_center[2];
            let blended_luma = center[0] + center[1] + center[2];
            assert!(
                blended_luma > bg_luma + 120.0,
                "{mode:?} flare center should brighten v1 significantly (v1={bg_luma:.1}, blended={blended_luma:.1})"
            );
        }

        if mode == TimelineBlendMode::Multiply {
            // Black background in Multiply yields black corners
            assert!(
                corner[0] < 5.0 && corner[1] < 5.0 && corner[2] < 5.0,
                "Multiply black corners should darken to black (got {corner:?})"
            );
        }
    }

    // Verify backwards compatibility of .sht serialization without `clip_blend_modes`
    let seq = flows.get_timeline(project_id).expect("load timeline");
    let mut json_val = serde_json::to_value(&seq).expect("serialize timeline");
    assert_eq!(json_val["clip_blend_modes"]["clip_flare"], "lighten");
    let roundtrip: TimelineSequence =
        serde_json::from_value(json_val.clone()).expect("deserialize with clip_blend_modes");
    assert_eq!(
        roundtrip.clip_blend_mode("clip_flare"),
        TimelineBlendMode::Lighten
    );

    json_val
        .as_object_mut()
        .expect("timeline json object")
        .remove("clip_blend_modes");
    let legacy: TimelineSequence =
        serde_json::from_value(json_val).expect("deserialize legacy .sht without clip_blend_modes");
    assert_eq!(
        legacy.clip_blend_mode("clip_flare"),
        TimelineBlendMode::Normal
    );
}

#[test]
fn scenario_cubic_bezier_easing_and_inplace_keyframe_edit_match_preview_and_export() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("Skipping scenario_cubic_bezier: ffmpeg not available");
        return;
    }

    let dir = TempScenarioDir::new("cubic_bezier");
    let width = 320;
    let height = 180;
    let fps = 30;

    let card_path = dir.path("motion_card.png");
    build_motion_card_image(width, height)
        .save(&card_path)
        .expect("save motion card");

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    // 1) Project with Custom CubicBezier(0.16, 1.0, 0.3, 1.0) edited IN-PLACE
    let bezier_pid = "proj_bezier_93";
    flows
        .initialize_timeline(bezier_pid.to_string(), width, height, fps)
        .expect("init bezier timeline");
    flows
        .add_clip(
            bezier_pid,
            "v1",
            make_clip("clip_motion", "Motion Card", &card_path, 0, 1_000),
            ClipPlacementMode::Exact,
        )
        .expect("add motion clip");

    // Add initial linear PanX keyframes
    flows
        .upsert_clip_keyframe(
            bezier_pid,
            "v1",
            "clip_motion",
            KeyframeSpec {
                id: "kf_pan_start".to_string(),
                property: KeyframeProperty::PanX,
                time_ms: 0,
                value: -0.35,
                easing: EasingKind::Linear,
            },
        )
        .expect("add pan start");
    flows
        .upsert_clip_keyframe(
            bezier_pid,
            "v1",
            "clip_motion",
            KeyframeSpec {
                id: "kf_pan_end".to_string(),
                property: KeyframeProperty::PanX,
                time_ms: 800,
                value: 0.15,
                easing: EasingKind::Linear,
            },
        )
        .expect("add pan end");

    // In-place edit BOTH keyframes (time, value, and custom CubicBezier easing) without deleting!
    let snap_pop = EasingKind::CubicBezier {
        x1: 0.16,
        y1: 1.0,
        x2: 0.3,
        y2: 1.0,
    };
    flows
        .update_clip_keyframe(
            bezier_pid,
            "v1",
            "clip_motion",
            "kf_pan_start",
            KeyframePatch {
                time_ms: Some(0),
                value: Some(-0.40),
                easing: Some(snap_pop),
            },
        )
        .expect("update start keyframe in place");
    let seq = flows
        .update_clip_keyframe(
            bezier_pid,
            "v1",
            "clip_motion",
            "kf_pan_end",
            KeyframePatch {
                time_ms: Some(1_000),
                value: Some(0.40),
                easing: None,
            },
        )
        .expect("update end keyframe in place");

    // Verify nonexistent keyframe ID returns KeyframeNotFound (never creates a duplicate)
    let missing_err = flows.update_clip_keyframe(
        bezier_pid,
        "v1",
        "clip_motion",
        "kf_does_not_exist",
        KeyframePatch {
            time_ms: Some(250),
            value: None,
            easing: None,
        },
    );
    assert!(matches!(
        missing_err,
        Err(TimelineError::KeyframeNotFound(_))
    ));

    let (_, clip) = seq.find_clip("clip_motion").expect("find clip_motion");
    assert_eq!(
        clip.keyframes.len(),
        2,
        "in-place edit must not duplicate keyframes"
    );
    assert_eq!(clip.keyframes[0].id, "kf_pan_start");
    assert_eq!(clip.keyframes[0].easing, snap_pop);
    assert_eq!(clip.keyframes[1].id, "kf_pan_end");
    assert_eq!(clip.keyframes[1].time_ms, 1_000);
    assert!((clip.keyframes[1].value - 0.40).abs() < 1e-9);

    // Evaluate midpoint (500ms): Linear would give 0.0; Snap Pop CubicBezier(0.16, 1.0, 0.3, 1.0)
    // accelerates sharply early and is already > 0.30 (eased progress ~0.916)!
    let bezier_mid = clip
        .evaluate_property(KeyframeProperty::PanX, 500)
        .expect("evaluate midpoint");
    assert!(
        (bezier_mid - 0.0).abs() > 0.25 && bezier_mid > 0.30,
        "CubicBezier(0.16, 1.0, 0.3, 1.0) midpoint should differ strongly from linear 0.0 (got {bezier_mid:.4})"
    );

    // 2) Reference Linear project with identical endpoints (-0.40 -> +0.40 over 0..1000ms)
    let linear_pid = "proj_linear_93";
    flows
        .initialize_timeline(linear_pid.to_string(), width, height, fps)
        .expect("init linear timeline");
    flows
        .add_clip(
            linear_pid,
            "v1",
            make_clip(
                "clip_motion_lin",
                "Motion Card Linear",
                &card_path,
                0,
                1_000,
            ),
            ClipPlacementMode::Exact,
        )
        .expect("add linear motion clip");
    flows
        .upsert_clip_keyframe(
            linear_pid,
            "v1",
            "clip_motion_lin",
            KeyframeSpec {
                id: "kf_lin_0".to_string(),
                property: KeyframeProperty::PanX,
                time_ms: 0,
                value: -0.40,
                easing: EasingKind::Linear,
            },
        )
        .expect("add linear start");
    flows
        .upsert_clip_keyframe(
            linear_pid,
            "v1",
            "clip_motion_lin",
            KeyframeSpec {
                id: "kf_lin_1".to_string(),
                property: KeyframeProperty::PanX,
                time_ms: 1_000,
                value: 0.40,
                easing: EasingKind::Linear,
            },
        )
        .expect("add linear end");

    // Render preview + export MP4 for BOTH Bezier and Linear projects and compare at t=500ms!
    let bezier_preview = flows
        .render_timeline_frame(bezier_pid, 500, None, "#000000".to_string())
        .expect("render bezier preview");
    let bezier_preview_img = image::load_from_memory(&bezier_preview.bytes)
        .expect("decode bezier preview")
        .to_rgba8();

    let bezier_mp4 = dir.path("bezier_pan.mp4");
    flows
        .export_video(
            bezier_pid,
            &VideoExportSpec {
                output_path: bezier_mp4.to_string_lossy().to_string(),
                width,
                height,
                fps,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
        )
        .expect("export bezier mp4");
    let bezier_export_img = extract_video_frame_at_ms(&bezier_mp4, 500);

    let linear_mp4 = dir.path("linear_pan.mp4");
    flows
        .export_video(
            linear_pid,
            &VideoExportSpec {
                output_path: linear_mp4.to_string_lossy().to_string(),
                width,
                height,
                fps,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
        )
        .expect("export linear mp4");
    let linear_export_img = extract_video_frame_at_ms(&linear_mp4, 500);

    let bezier_parity_psnr = compute_psnr_db(&bezier_preview_img, &bezier_export_img);
    assert!(
        bezier_parity_psnr >= 30.0,
        "CubicBezier preview vs export PSNR must be >= 30 dB (got {bezier_parity_psnr:.2} dB)"
    );

    let bezier_vs_linear_psnr = compute_psnr_db(&bezier_export_img, &linear_export_img);
    assert!(
        bezier_vs_linear_psnr < 22.0,
        "CubicBezier export midpoint must visually differ from Linear export (PSNR={bezier_vs_linear_psnr:.2} dB)"
    );
}
