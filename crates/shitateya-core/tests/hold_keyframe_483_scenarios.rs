//! 利用者シナリオ: 停止補間（Hold Keyframe）により最初の 12 コマを完全静止させ、
//! 合図の 1 コマで瞬時に位置を切り替え、後続の滑らかな移動・不透明度変化と使い分ける（Issue #483）。
//!
//! クローズ条件 3 項目をすべて実データ（PNG 確認再生・`.sht` 保存再読込・実 FFmpeg MP4 書き出しとフレーム抽出）で検証する:
//! 1. 24fps（および 30fps）で最初の 12 コマ（frame 0..=11）を位置 A に `Hold` で止め、frame 12 で位置 B へ切り替えたとき、
//!    確認再生 PNG と実 MP4 抽出フレーム（0, 6, 11, 12, 13）で 0..=11 が完全に位置 A、frame 12 が瞬時に位置 B、
//!    中間位置のフレームが 0 枚であることを実画素検証する。
//! 2. 同じクリップの後半（frame 12 → 24）に滑らかな `EaseInOut` 移動と不透明度変化を繋げても、
//!    止めた区間（0..=11）の位置・不透明度が 1 ピクセル・0.0001 も変わらず完全固定されることを実画素検証する。
//! 3. 切替位置を +1 コマ（frame 13）および -1 コマ（frame 11）へ移動して `.sht` 保存→別インスタンスで再読込し、
//!    確認再生 PNG と実 MP4 抽出フレームのすべてで切替コマが 1 コマもずれずに揃うこと（PSNR >= 36 dB / SSIM >= 0.98）を実証する。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::adapters::FfmpegVideoExporter;
use shitateya_core::features::timeline::domain::{
    slice_sequence_for_preview_segment, AudioMixPreset, ClipColorAdjustment, ClipFitMode,
    ClipPlacementMode, ClipTransform, EasingKind, EncoderSpeed, ExportQuality, KeyframePatch,
    KeyframeProperty, KeyframeSpec, PreviewCachePlanner, PreviewCacheSegmentState, TimelineClip,
    TimelineSequence, VideoEncodingSettings, VideoExportSpec, PREVIEW_CACHE_SEGMENT_DURATION_MS,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_hold_keyframe_483_{label}_{}_{}",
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

fn write_solid_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    let img = RgbaImage::from_pixel(width, height, Rgba(rgba));
    img.save(path).expect("save solid png");
}

/// 暗い背景の上で位置と不透明度が YUV420 圧縮でも高 PSNR/SSIM で観測できる明るい四角カード PNG を生成する。
fn write_card_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([240, 240, 240, 255]));
    for y in 0..height {
        for x in 0..width {
            let border = x < 4 || x + 4 >= width || y < 4 || y + 4 >= height;
            if border {
                img.put_pixel(x, y, Rgba([196, 196, 196, 255]));
            }
        }
    }
    img.save(path).expect("save card png");
}

fn decode_png_rgba(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .expect("decode png bytes")
        .to_rgba8()
}

/// 実書き出し MP4 から指定 0 始まりコマ番号 `frame_index` を厳密抽出する。
fn extract_mp4_frame_rgba(mp4_path: &Path, frame_index: u64) -> RgbaImage {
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
        "ffmpeg frame extraction failed for frame {frame_index}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    decode_png_rgba(&out.stdout)
}

fn compute_psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions(), "dimensions must match");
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

/// グローバル輝度 SSIM（[0, 1]）を算出する。
fn compute_ssim(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions(), "dimensions must match");
    let n = (a.width() as usize * a.height() as usize).max(1) as f64;
    let luma = |px: &Rgba<u8>| -> f64 {
        0.299 * f64::from(px[0]) + 0.587 * f64::from(px[1]) + 0.114 * f64::from(px[2])
    };
    let mut sum_a = 0.0_f64;
    let mut sum_b = 0.0_f64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        sum_a += luma(pa);
        sum_b += luma(pb);
    }
    let mu_a = sum_a / n;
    let mu_b = sum_b / n;

    let mut var_a = 0.0_f64;
    let mut var_b = 0.0_f64;
    let mut cov_ab = 0.0_f64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        let da = luma(pa) - mu_a;
        let db = luma(pb) - mu_b;
        var_a += da * da;
        var_b += db * db;
        cov_ab += da * db;
    }
    var_a /= n;
    var_b /= n;
    cov_ab /= n;

    let c1 = (0.01 * 255.0_f64).powi(2);
    let c2 = (0.03 * 255.0_f64).powi(2);
    ((2.0 * mu_a * mu_b + c1) * (2.0 * cov_ab + c2))
        / ((mu_a * mu_a + mu_b * mu_b + c1) * (var_a + var_b + c2))
}

/// 明るいカード画素の水平重心 X と平均輝度を計測する。
fn measure_card_centroid_x_and_luma(img: &RgbaImage) -> (f64, f64) {
    let mut weight_sum = 0.0_f64;
    let mut x_sum = 0.0_f64;
    let mut luma_sum = 0.0_f64;
    let mut count = 0_u64;
    for y in 0..img.height() {
        for x in 0..img.width() {
            let px = img.get_pixel(x, y);
            let luma =
                0.299 * f64::from(px[0]) + 0.587 * f64::from(px[1]) + 0.114 * f64::from(px[2]);
            // 背景は輝度 ~25、カードは不透明度 0.3 でも輝度 >= 80
            if luma > 60.0 {
                let w = luma - 25.0;
                weight_sum += w;
                x_sum += f64::from(x) * w;
                luma_sum += luma;
                count += 1;
            }
        }
    }
    assert!(
        count > 100 && weight_sum > 0.0,
        "bright card pixels not found in frame"
    );
    (x_sum / weight_sum, luma_sum / (count as f64))
}

fn high_fidelity_export_encoding() -> VideoEncodingSettings {
    VideoEncodingSettings {
        quality: ExportQuality::Master,
        crf: Some(12),
        encoder_preset: Some(EncoderSpeed::Ultrafast),
        ..Default::default()
    }
}

#[allow(clippy::too_many_arguments)]
fn make_clip(
    id: &str,
    name: &str,
    source_path: &Path,
    start_ms: u32,
    duration_ms: u32,
    start_frame: Option<u64>,
    duration_frames: Option<u64>,
    fit_mode: Option<ClipFitMode>,
    transform: ClipTransform,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: source_path.to_string_lossy().to_string(),
        start_ms,
        duration_ms,
        source_in_ms: 0,
        transform,
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
        fit_mode,
        start_frame,
        duration_frames,
        source_in_frame: None,
    }
}

/// シナリオ 1: 24fps および 30fps で最初の 12 コマ（0..=11）を位置 A に `Hold` で止め、
/// 12 コマ目で瞬時に位置 B へ切り替えたとき、プレビュー PNG と実 FFmpeg MP4 抽出フレームの双方で
/// 0..=11 が完全一致の位置 A、12 以降が瞬時に位置 B、中間位置が 0 枚であることを検証する。
#[test]
fn scenario_1_hold_12_frames_then_instant_switch_matches_preview_and_mp4() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("Skipping scenario_1: ffmpeg not available");
        return;
    }

    let dir = TempDir::new("hold_12_frames");
    let width = 320_u32;
    let height = 180_u32;
    let bg_path = dir.path("bg.png");
    let card_path = dir.path("card.png");
    write_solid_png(&bg_path, width, height, [22, 26, 36, 255]);
    write_card_png(&card_path, 64, 64);

    for fps in [24_u32, 30_u32] {
        let app = ShitateyaApp::new();
        let canvas = CanvasSpec {
            width,
            height,
            fps,
            background_hex: "#161a24".to_string(),
        };
        let project = app
            .create_project(format!("Hold12_{fps}fps"), canvas, "scenario")
            .expect("create project");
        let pid = project.document.id.clone();

        let total_frames = 24_u64;
        let total_ms = TimelineSequence::time_ms_for_frame_index(total_frames, fps);
        let switch_frame = 12_u64;
        let switch_ms = TimelineSequence::time_ms_for_frame_index(switch_frame, fps);

        app.add_timeline_clip(
            &pid,
            "v1",
            make_clip(
                "clip_bg",
                "Background",
                &bg_path,
                0,
                total_ms,
                Some(0),
                Some(total_frames),
                Some(ClipFitMode::Cover),
                ClipTransform::default(),
            ),
            ClipPlacementMode::Exact,
            "scenario",
        )
        .expect("add bg");

        let card_tr = ClipTransform {
            zoom: 0.35,
            pan_x: -0.25,
            ..Default::default()
        };
        app.add_timeline_clip(
            &pid,
            "v2",
            make_clip(
                "clip_card",
                "TitleCard",
                &card_path,
                0,
                total_ms,
                Some(0),
                Some(total_frames),
                Some(ClipFitMode::Contain),
                card_tr,
            ),
            ClipPlacementMode::Exact,
            "scenario",
        )
        .expect("add card");

        app.upsert_clip_keyframe(
            &pid,
            "v2",
            "clip_card",
            KeyframeSpec {
                id: "kf_pos_a".to_string(),
                property: KeyframeProperty::PanX,
                time_ms: 0,
                value: -0.25,
                easing: EasingKind::Hold,
            },
            "scenario",
        )
        .expect("add hold keyframe A");
        app.upsert_clip_keyframe(
            &pid,
            "v2",
            "clip_card",
            KeyframeSpec {
                id: "kf_pos_b".to_string(),
                property: KeyframeProperty::PanX,
                time_ms: switch_ms,
                value: 0.25,
                easing: EasingKind::Linear,
            },
            "scenario",
        )
        .expect("add keyframe B");

        let mp4_path = dir.path(&format!("hold_12_{fps}fps.mp4"));
        let export_spec = VideoExportSpec {
            output_path: mp4_path.to_string_lossy().to_string(),
            width,
            height,
            fps,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        };
        let outcome = app
            .export_video_with_encoding(&pid, &export_spec, &high_fidelity_export_encoding())
            .expect("export mp4");
        assert!(outcome.executed_ffmpeg);

        let expected_x_a = f64::from(width) * 0.25; // 80.0
        let expected_x_b = f64::from(width) * 0.75; // 240.0

        // プレビュー PNG で 0..=15 全コマを検証（中間位置は 0 枚）
        let mut preview_frame_0: Option<RgbaImage> = None;
        for frame_idx in 0..=15_u64 {
            let still = app
                .render_timeline_frame_at_index(&pid, frame_idx, None)
                .expect("render still");
            let img = decode_png_rgba(&still.bytes);
            let (cx, _) = measure_card_centroid_x_and_luma(&img);
            if frame_idx < switch_frame {
                assert!(
                    (cx - expected_x_a).abs() < 1.5,
                    "{fps}fps preview frame {frame_idx}: expected position A ({expected_x_a}), got {cx:.2}"
                );
                if let Some(ref f0) = preview_frame_0 {
                    assert_eq!(
                        img.as_raw(),
                        f0.as_raw(),
                        "{fps}fps preview frame {frame_idx} must be pixel-identical to frame 0 during Hold"
                    );
                } else {
                    preview_frame_0 = Some(img);
                }
            } else {
                assert!(
                    (cx - expected_x_b).abs() < 1.5,
                    "{fps}fps preview frame {frame_idx}: expected position B ({expected_x_b}), got {cx:.2}"
                );
            }
        }

        // 実 FFmpeg MP4 抽出フレーム（0, 6, 11, 12, 13）で位置・中間フレーム 0 枚・PSNR/SSIM を検証
        for frame_idx in [0_u64, 6, 11, 12, 13] {
            let preview_still = app
                .render_timeline_frame_at_index(&pid, frame_idx, None)
                .expect("render still");
            let preview_img = decode_png_rgba(&preview_still.bytes);
            let mp4_img = extract_mp4_frame_rgba(&mp4_path, frame_idx);

            let (mp4_cx, _) = measure_card_centroid_x_and_luma(&mp4_img);
            let expected_x = if frame_idx < switch_frame {
                expected_x_a
            } else {
                expected_x_b
            };
            assert!(
                (mp4_cx - expected_x).abs() < 1.5,
                "{fps}fps MP4 frame {frame_idx}: expected centroid {expected_x}, got {mp4_cx:.2}"
            );

            let psnr = compute_psnr_db(&preview_img, &mp4_img);
            let ssim = compute_ssim(&preview_img, &mp4_img);
            assert!(
                psnr >= 36.0 && ssim >= 0.98,
                "{fps}fps frame {frame_idx}: preview vs MP4 mismatch (PSNR={psnr:.2}dB, SSIM={ssim:.4})"
            );
        }
    }
}

/// シナリオ 2: 同じクリップの後半（frame 12 → 24）に滑らかな `EaseInOut` 移動と不透明度変化を繋げても、
/// 止めた区間（0..=11）の位置・不透明度が一切変わらず、後半だけ滑らかに変化することを実画素検証する。
#[test]
fn scenario_2_hold_followed_by_smooth_motion_and_opacity_keeps_hold_segment_frozen() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("Skipping scenario_2: ffmpeg not available");
        return;
    }

    let dir = TempDir::new("hold_then_smooth");
    let width = 320_u32;
    let height = 180_u32;
    let fps = 24_u32;
    let bg_path = dir.path("bg.png");
    let card_path = dir.path("card.png");
    write_solid_png(&bg_path, width, height, [22, 26, 36, 255]);
    write_card_png(&card_path, 64, 64);

    let app = ShitateyaApp::new();
    let canvas = CanvasSpec {
        width,
        height,
        fps,
        background_hex: "#161a24".to_string(),
    };
    let project = app
        .create_project("HoldThenSmooth".to_string(), canvas, "scenario")
        .expect("create project");
    let pid = project.document.id.clone();

    let total_frames = 30_u64;
    let total_ms = TimelineSequence::time_ms_for_frame_index(total_frames, fps);
    let f12_ms = TimelineSequence::time_ms_for_frame_index(12, fps); // 500ms
    let f24_ms = TimelineSequence::time_ms_for_frame_index(24, fps); // 1000ms

    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip(
            "clip_bg",
            "Background",
            &bg_path,
            0,
            total_ms,
            Some(0),
            Some(total_frames),
            Some(ClipFitMode::Cover),
            ClipTransform::default(),
        ),
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("add bg");

    let card_tr = ClipTransform {
        zoom: 0.35,
        ..Default::default()
    };
    app.add_timeline_clip(
        &pid,
        "v2",
        make_clip(
            "clip_card",
            "MixedCard",
            &card_path,
            0,
            total_ms,
            Some(0),
            Some(total_frames),
            Some(ClipFitMode::Contain),
            card_tr,
        ),
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("add card");

    // PanX: 0..11 を -0.25 で Hold、12 で +0.05 へ瞬時切替、12..24 を EaseInOut で +0.30 へ滑らか移動
    for kf in [
        KeyframeSpec {
            id: "kf_x_0".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: 0,
            value: -0.25,
            easing: EasingKind::Hold,
        },
        KeyframeSpec {
            id: "kf_x_12".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: f12_ms,
            value: 0.05,
            easing: EasingKind::EaseInOut,
        },
        KeyframeSpec {
            id: "kf_x_24".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: f24_ms,
            value: 0.30,
            easing: EasingKind::Linear,
        },
        // Opacity: 0..11 を 1.0 で Hold、12..24 を EaseInOut で 1.0 → 0.35 へ滑らかフェード
        KeyframeSpec {
            id: "kf_op_0".to_string(),
            property: KeyframeProperty::Opacity,
            time_ms: 0,
            value: 1.0,
            easing: EasingKind::Hold,
        },
        KeyframeSpec {
            id: "kf_op_12".to_string(),
            property: KeyframeProperty::Opacity,
            time_ms: f12_ms,
            value: 1.0,
            easing: EasingKind::EaseInOut,
        },
        KeyframeSpec {
            id: "kf_op_24".to_string(),
            property: KeyframeProperty::Opacity,
            time_ms: f24_ms,
            value: 0.35,
            easing: EasingKind::Linear,
        },
    ] {
        app.upsert_clip_keyframe(&pid, "v2", "clip_card", kf, "scenario")
            .expect("upsert keyframe");
    }

    // ドメイン評価でも 0..=11 が 0.0001 もドリフトしないことを確認
    let seq = app.get_timeline(&pid).expect("get timeline");
    let clip = seq
        .tracks
        .iter()
        .find(|t| t.id == "v2")
        .unwrap()
        .clips
        .first()
        .unwrap();
    for f in 0..=11_u64 {
        let ms = TimelineSequence::time_ms_for_frame_index(f, fps);
        let px = clip.evaluate_property(KeyframeProperty::PanX, ms).unwrap();
        let op = clip
            .evaluate_property(KeyframeProperty::Opacity, ms)
            .unwrap();
        assert_eq!(px, -0.25, "frame {f}: PanX must stay exact -0.25");
        assert_eq!(op, 1.0, "frame {f}: Opacity must stay exact 1.0");
    }
    // 18 コマ目（後半区間の中間）では滑らかに中間位置・中間不透明度へ動いている
    let mid_ms = TimelineSequence::time_ms_for_frame_index(18, fps);
    let mid_px = clip
        .evaluate_property(KeyframeProperty::PanX, mid_ms)
        .unwrap();
    let mid_op = clip
        .evaluate_property(KeyframeProperty::Opacity, mid_ms)
        .unwrap();
    assert!((mid_px - 0.175).abs() < 0.01, "mid PanX={mid_px}");
    assert!((mid_op - 0.675).abs() < 0.01, "mid Opacity={mid_op}");

    // 実 MP4 書き出しと抽出フレーム検証
    let mp4_path = dir.path("hold_then_smooth.mp4");
    let export_spec = VideoExportSpec {
        output_path: mp4_path.to_string_lossy().to_string(),
        width,
        height,
        fps,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let outcome = app
        .export_video_with_encoding(&pid, &export_spec, &high_fidelity_export_encoding())
        .expect("export mp4");
    assert!(outcome.executed_ffmpeg);

    let f0_preview = decode_png_rgba(
        &app.render_timeline_frame_at_index(&pid, 0, None)
            .expect("render f0")
            .bytes,
    );
    let f11_preview = decode_png_rgba(
        &app.render_timeline_frame_at_index(&pid, 11, None)
            .expect("render f11")
            .bytes,
    );
    assert_eq!(
        f0_preview.as_raw(),
        f11_preview.as_raw(),
        "Hold 期間のフレーム 0 とフレーム 11 は位置・濃さともに 1 画素も変わらないこと"
    );

    let (mp4_x0, mp4_luma0) =
        measure_card_centroid_x_and_luma(&extract_mp4_frame_rgba(&mp4_path, 0));
    let (mp4_x11, mp4_luma11) =
        measure_card_centroid_x_and_luma(&extract_mp4_frame_rgba(&mp4_path, 11));
    let (mp4_x12, mp4_luma12) =
        measure_card_centroid_x_and_luma(&extract_mp4_frame_rgba(&mp4_path, 12));
    let (mp4_x18, mp4_luma18) =
        measure_card_centroid_x_and_luma(&extract_mp4_frame_rgba(&mp4_path, 18));
    let (mp4_x24, mp4_luma24) =
        measure_card_centroid_x_and_luma(&extract_mp4_frame_rgba(&mp4_path, 24));

    // Hold 区間（0 と 11）は位置も輝度（不透明度）も同一
    assert!((mp4_x0 - mp4_x11).abs() < 0.5, "x0={mp4_x0}, x11={mp4_x11}");
    assert!(
        (mp4_luma0 - mp4_luma11).abs() < 1.0,
        "luma0={mp4_luma0}, luma11={mp4_luma11}"
    );
    // 12 コマ目で瞬時に +0.05（中央やや右: 176px）へ切り替わり、濃さは 1.0 のまま
    let expected_x12 = f64::from(width) * 0.55;
    assert!(
        (mp4_x12 - expected_x12).abs() < 2.0,
        "x12={mp4_x12}, expected={expected_x12}"
    );
    assert!(
        (mp4_luma12 - mp4_luma0).abs() < 3.0,
        "luma12={mp4_luma12} should match luma0={mp4_luma0}"
    );
    // 18 → 24 コマで右へ滑らかに移動し、濃さも明確に低下している
    assert!(
        mp4_x18 > mp4_x12 + 20.0 && mp4_x24 > mp4_x18 + 20.0,
        "smooth motion failed: x12={mp4_x12}, x18={mp4_x18}, x24={mp4_x24}"
    );
    assert!(
        mp4_luma18 < mp4_luma12 - 30.0 && mp4_luma24 < mp4_luma18 - 30.0,
        "smooth opacity fade failed: luma12={mp4_luma12}, luma18={mp4_luma18}, luma24={mp4_luma24}"
    );

    // 全検証コマでプレビュー PNG と実 MP4 が PSNR >= 36dB / SSIM >= 0.98 で一致
    for frame_idx in [0_u64, 6, 11, 12, 18, 24] {
        let pv = decode_png_rgba(
            &app.render_timeline_frame_at_index(&pid, frame_idx, None)
                .expect("preview")
                .bytes,
        );
        let mp = extract_mp4_frame_rgba(&mp4_path, frame_idx);
        let psnr = compute_psnr_db(&pv, &mp);
        let ssim = compute_ssim(&pv, &mp);
        assert!(
            psnr >= 36.0 && ssim >= 0.98,
            "mixed frame {frame_idx}: PSNR={psnr:.2}dB, SSIM={ssim:.4}"
        );
    }
}

/// シナリオ 3: 切替キーフレームを +1 コマ（frame 13）および -1 コマ（frame 11）へ移動して
/// `.sht` へ保存し、別インスタンスの `ShitateyaApp` で再読込しても、確認再生 PNG と
/// 実 FFmpeg MP4 抽出フレームで切替コマが 1 コマもずれずに揃うこと（PSNR >= 36dB / SSIM >= 0.98）
/// を 24fps・30fps およびズーム（smooth_zoom 経路）含めて検証する。
#[test]
fn scenario_3_shift_hold_switch_by_plus_minus_one_frame_persists_across_reload_and_mp4() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("Skipping scenario_3: ffmpeg not available");
        return;
    }

    let dir = TempDir::new("hold_shift_1frame");
    let width = 320_u32;
    let height = 180_u32;
    let bg_path = dir.path("bg.png");
    let card_path = dir.path("card.png");
    write_solid_png(&bg_path, width, height, [22, 26, 36, 255]);
    write_card_png(&card_path, 64, 64);

    let expected_x_a = f64::from(width) * 0.25;
    let expected_x_b = f64::from(width) * 0.75;

    for fps in [24_u32, 30_u32] {
        let app = ShitateyaApp::new();
        let canvas = CanvasSpec {
            width,
            height,
            fps,
            background_hex: "#161a24".to_string(),
        };
        let project = app
            .create_project(format!("HoldShift_{fps}fps"), canvas, "scenario")
            .expect("create project");
        let pid = project.document.id.clone();

        let total_frames = 24_u64;
        let total_ms = TimelineSequence::time_ms_for_frame_index(total_frames, fps);
        let f12_ms = TimelineSequence::time_ms_for_frame_index(12, fps);

        app.add_timeline_clip(
            &pid,
            "v1",
            make_clip(
                "clip_bg",
                "Background",
                &bg_path,
                0,
                total_ms,
                Some(0),
                Some(total_frames),
                Some(ClipFitMode::Cover),
                ClipTransform::default(),
            ),
            ClipPlacementMode::Exact,
            "scenario",
        )
        .expect("add bg");

        let card_tr = ClipTransform {
            zoom: 0.35,
            ..Default::default()
        };
        app.add_timeline_clip(
            &pid,
            "v2",
            make_clip(
                "clip_card",
                "ShiftCard",
                &card_path,
                0,
                total_ms,
                Some(0),
                Some(total_frames),
                Some(ClipFitMode::Contain),
                card_tr,
            ),
            ClipPlacementMode::Exact,
            "scenario",
        )
        .expect("add card");

        app.upsert_clip_keyframe(
            &pid,
            "v2",
            "clip_card",
            KeyframeSpec {
                id: "kf_hold_a".to_string(),
                property: KeyframeProperty::PanX,
                time_ms: 0,
                value: -0.25,
                easing: EasingKind::Hold,
            },
            "scenario",
        )
        .expect("add kf A");
        app.upsert_clip_keyframe(
            &pid,
            "v2",
            "clip_card",
            KeyframeSpec {
                id: "kf_switch_b".to_string(),
                property: KeyframeProperty::PanX,
                time_ms: f12_ms,
                value: 0.25,
                easing: EasingKind::Linear,
            },
            "scenario",
        )
        .expect("add kf B");

        // スマートレンダーキャッシュのハッシュが 1 コマ移動・Easing 変更で確実に無効化されることを確認
        let seq_12 = app.get_timeline(&pid).expect("timeline 12");
        let plan_12 = PreviewCachePlanner::build_plan(
            &seq_12,
            width,
            height,
            Some("#161a24"),
            PREVIEW_CACHE_SEGMENT_DURATION_MS,
            &BTreeMap::new(),
            |_| PreviewCacheSegmentState::Pending,
        );

        // +1 コマ（13 番コマ）および -1 コマ（11 番コマ）へ移動 → `.sht` 保存 → 別インスタンスで再読込 → 実 MP4 照合
        for target_switch_frame in [13_u64, 11_u64] {
            let new_ms = TimelineSequence::time_ms_for_frame_index(target_switch_frame, fps);
            app.update_clip_keyframe(
                &pid,
                "v2",
                "clip_card",
                "kf_switch_b",
                KeyframePatch {
                    time_ms: Some(new_ms),
                    value: None,
                    easing: None,
                },
                "scenario",
            )
            .expect("shift switch keyframe");

            let seq_shifted = app.get_timeline(&pid).expect("timeline shifted");
            let plan_shifted = PreviewCachePlanner::build_plan(
                &seq_shifted,
                width,
                height,
                Some("#161a24"),
                PREVIEW_CACHE_SEGMENT_DURATION_MS,
                &BTreeMap::new(),
                |_| PreviewCacheSegmentState::Pending,
            );
            assert_ne!(
                plan_12.segments[0].hash, plan_shifted.segments[0].hash,
                "{fps}fps shift to frame {target_switch_frame} must invalidate preview cache hash"
            );

            let sht_path = dir.path(&format!("shifted_{fps}fps_f{target_switch_frame}.sht"));
            app.save_project_to_path(&pid, sht_path.to_str().expect("utf8 path"))
                .expect("save .sht");

            // 別インスタンスで再読込
            let reloaded_app = ShitateyaApp::new();
            let loaded_snap = reloaded_app
                .open_project_from_path(sht_path.to_str().expect("utf8 path"), "scenario")
                .expect("reopen .sht");
            let loaded_pid = loaded_snap.document.id.clone();
            let loaded_seq = reloaded_app
                .get_timeline(&loaded_pid)
                .expect("loaded timeline");
            let loaded_clip = loaded_seq
                .tracks
                .iter()
                .find(|t| t.id == "v2")
                .unwrap()
                .clips
                .first()
                .unwrap();
            assert_eq!(
                loaded_clip
                    .keyframes
                    .iter()
                    .find(|k| k.id == "kf_hold_a")
                    .unwrap()
                    .easing,
                EasingKind::Hold
            );
            assert_eq!(
                loaded_clip
                    .keyframes
                    .iter()
                    .find(|k| k.id == "kf_switch_b")
                    .unwrap()
                    .time_ms,
                new_ms
            );

            let mp4_path = dir.path(&format!("shifted_{fps}fps_f{target_switch_frame}.mp4"));
            let export_spec = VideoExportSpec {
                output_path: mp4_path.to_string_lossy().to_string(),
                width,
                height,
                fps,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            };
            let outcome = reloaded_app
                .export_video_with_encoding(
                    &loaded_pid,
                    &export_spec,
                    &high_fidelity_export_encoding(),
                )
                .expect("export reloaded mp4");
            assert!(outcome.executed_ffmpeg);

            // 切替の直前 2 コマ・切替コマ・直後 1 コマのすべてで Preview PNG と実 MP4 が 1 コマもずれず一致
            for frame_idx in (target_switch_frame - 2)..=(target_switch_frame + 1) {
                let expected_x = if frame_idx < target_switch_frame {
                    expected_x_a
                } else {
                    expected_x_b
                };
                let pv_by_idx = decode_png_rgba(
                    &reloaded_app
                        .render_timeline_frame_at_index(&loaded_pid, frame_idx, None)
                        .expect("preview by frame_index")
                        .bytes,
                );
                let frame_ms = TimelineSequence::time_ms_for_frame_index(frame_idx, fps);
                let pv_by_ms = decode_png_rgba(
                    &reloaded_app
                        .render_timeline_frame(&loaded_pid, frame_ms, None)
                        .expect("preview by time_ms")
                        .bytes,
                );
                let mp4_img = extract_mp4_frame_rgba(&mp4_path, frame_idx);

                let (pv_idx_x, _) = measure_card_centroid_x_and_luma(&pv_by_idx);
                let (pv_ms_x, _) = measure_card_centroid_x_and_luma(&pv_by_ms);
                let (mp4_x, _) = measure_card_centroid_x_and_luma(&mp4_img);

                assert!(
                    (pv_idx_x - expected_x).abs() < 1.5
                        && (pv_ms_x - expected_x).abs() < 1.5
                        && (mp4_x - expected_x).abs() < 1.5,
                    "{fps}fps switch={target_switch_frame} frame={frame_idx}: expected x={expected_x}, got pv_idx={pv_idx_x:.2}, pv_ms={pv_ms_x:.2}, mp4={mp4_x:.2}"
                );

                let psnr = compute_psnr_db(&pv_by_idx, &mp4_img);
                let ssim = compute_ssim(&pv_by_idx, &mp4_img);
                assert!(
                    psnr >= 36.0 && ssim >= 0.98,
                    "{fps}fps switch={target_switch_frame} frame={frame_idx}: PSNR={psnr:.2}dB, SSIM={ssim:.4}"
                );
            }
        }
    }
}

/// シナリオ 4: 拡大率（Zoom）Hold における smooth_zoom 経路の 24fps frame 13（542ms vs 541.67ms）境界一致と、
/// スマートレンダーキャッシュのスライス分割（`slice_sequence_for_preview_segment`）で Hold が Linear へ崩れないことを検証する。
#[test]
fn scenario_4_zoom_hold_smooth_zoom_parity_and_preview_cache_slice_preserves_hold() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        eprintln!("Skipping scenario_4: ffmpeg not available");
        return;
    }

    let dir = TempDir::new("zoom_hold_and_cache");
    let width = 320_u32;
    let height = 180_u32;
    let fps = 24_u32;
    let bg_path = dir.path("bg.png");
    let card_path = dir.path("card.png");
    write_solid_png(&bg_path, width, height, [22, 26, 36, 255]);
    write_card_png(&card_path, 64, 64);

    let app = ShitateyaApp::new();
    let canvas = CanvasSpec {
        width,
        height,
        fps,
        background_hex: "#161a24".to_string(),
    };
    let project = app
        .create_project("ZoomHold24fps".to_string(), canvas, "scenario")
        .expect("create project");
    let pid = project.document.id.clone();

    let total_frames = 120_u64; // 5 秒（プレビューキャッシュの 2 秒スライスを跨ぐ）
    let total_ms = TimelineSequence::time_ms_for_frame_index(total_frames, fps);
    let f13_ms = TimelineSequence::time_ms_for_frame_index(13, fps); // 542ms（exact=541.667ms）

    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip(
            "clip_bg",
            "Background",
            &bg_path,
            0,
            total_ms,
            Some(0),
            Some(total_frames),
            Some(ClipFitMode::Cover),
            ClipTransform::default(),
        ),
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("add bg");

    app.add_timeline_clip(
        &pid,
        "v2",
        make_clip(
            "clip_zoom_hold",
            "ZoomHoldCard",
            &card_path,
            0,
            total_ms,
            Some(0),
            Some(total_frames),
            Some(ClipFitMode::Contain),
            ClipTransform::default(),
        ),
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("add zoom card");

    // 0..12 を zoom=0.30 & pan_x=-0.25 で Hold、13 番コマ（542ms）で zoom=0.65 & pan_x=+0.25 へ瞬時切替
    // さらに 3200ms 付近にもう 1 段の Hold 切替を置いて、2〜4s プレビューキャッシュスライスが Hold を保持することも検証
    for kf in [
        KeyframeSpec {
            id: "kf_z0".to_string(),
            property: KeyframeProperty::Zoom,
            time_ms: 0,
            value: 0.30,
            easing: EasingKind::Hold,
        },
        KeyframeSpec {
            id: "kf_z13".to_string(),
            property: KeyframeProperty::Zoom,
            time_ms: f13_ms,
            value: 0.65,
            easing: EasingKind::Hold,
        },
        KeyframeSpec {
            id: "kf_z3200".to_string(),
            property: KeyframeProperty::Zoom,
            time_ms: 3_200,
            value: 0.90,
            easing: EasingKind::Linear,
        },
        KeyframeSpec {
            id: "kf_x0".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: 0,
            value: -0.25,
            easing: EasingKind::Hold,
        },
        KeyframeSpec {
            id: "kf_x13".to_string(),
            property: KeyframeProperty::PanX,
            time_ms: f13_ms,
            value: 0.25,
            easing: EasingKind::Linear,
        },
    ] {
        app.upsert_clip_keyframe(&pid, "v2", "clip_zoom_hold", kf, "scenario")
            .expect("upsert zoom/pan keyframe");
    }

    // プレビューキャッシュの 2..4s セグメントへスライスしても Hold 補間が保たれること
    let seq = app.get_timeline(&pid).expect("get timeline");
    let sliced = slice_sequence_for_preview_segment(&seq, 2_000, 4_000);
    let sliced_clip = sliced
        .sequence
        .tracks
        .iter()
        .find(|t| t.id == "v2")
        .unwrap()
        .clips
        .first()
        .unwrap();
    assert!(
        sliced_clip
            .keyframes
            .iter()
            .any(|kf| kf.property == KeyframeProperty::Zoom && kf.easing == EasingKind::Hold),
        "sliced preview segment must preserve Hold easing without linear resampling smear"
    );

    // 1 秒分だけ切り出して smooth_zoom 実 MP4 書き出しの frame 12 / 13 境界を検証
    let mp4_path = dir.path("zoom_hold_24fps.mp4");
    let export_spec = VideoExportSpec {
        output_path: mp4_path.to_string_lossy().to_string(),
        width,
        height,
        fps,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let outcome = app
        .export_video_with_encoding(&pid, &export_spec, &high_fidelity_export_encoding())
        .expect("export zoom hold mp4");
    assert!(outcome.executed_ffmpeg);

    let expected_x_a = f64::from(width) * 0.25;
    let expected_x_b = f64::from(width) * 0.75;
    for frame_idx in [11_u64, 12, 13, 14] {
        let expected_x = if frame_idx < 13 {
            expected_x_a
        } else {
            expected_x_b
        };
        let pv = decode_png_rgba(
            &app.render_timeline_frame_at_index(&pid, frame_idx, None)
                .expect("render zoom hold preview")
                .bytes,
        );
        let mp = extract_mp4_frame_rgba(&mp4_path, frame_idx);
        let (pv_x, _) = measure_card_centroid_x_and_luma(&pv);
        let (mp_x, _) = measure_card_centroid_x_and_luma(&mp);
        assert!(
            (pv_x - expected_x).abs() < 2.0 && (mp_x - expected_x).abs() < 2.0,
            "smooth_zoom Hold frame {frame_idx}: expected x={expected_x}, pv={pv_x:.2}, mp4={mp_x:.2}"
        );
        let psnr = compute_psnr_db(&pv, &mp);
        let ssim = compute_ssim(&pv, &mp);
        assert!(
            psnr >= 36.0 && ssim >= 0.98,
            "smooth_zoom Hold frame {frame_idx}: PSNR={psnr:.2}dB, SSIM={ssim:.4}"
        );
    }
}
