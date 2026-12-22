//! 利用者シナリオ: 黒以外のキャンバス背景色が確認用静止画と書き出し MP4 で一致する（Issue #263）。
//!
//! - シナリオ 1: 1080x1920 @ 30fps、`background_hex = "#e8edf2"` のプロジェクトに、
//!   `fit_mode: Contain`・`zoom: 0.72`・縁取り・ドロップシャドウ・ガウスぼかし付きの画像を配置し、
//!   500ms 時点の確認用静止画と実書き出し MP4 フレームを比較する。
//!   四隅の背景画素が `#e8edf2`（BT.709 YUV420p 量子化誤差 <= 4）で出力され、
//!   全体の PSNR >= 30 dB かつ SSIM >= 0.95 で一致することを検証する。
//! - シナリオ 2: `#000000`（黒・既存 `color=c=black` 互換）、`#1a2b3c`（濃い色背景）、
//!   および `#e8edf2` のスムーズズーム経路（エフェクトなし余白付きクリップ）でも
//!   確認用静止画と書き出し MP4 が PSNR >= 30 dB で一致することを検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::adapters::FfmpegVideoExporter;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipFitMode, ClipPlacementMode, ClipTransform, EffectKind,
    EffectSpec, TimelineClip, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempWorkspace {
    root: PathBuf,
}

impl TempWorkspace {
    fn new(label: &str) -> Self {
        let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_bg_hex_parity_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        fs::create_dir_all(&root).expect("create scenario workspace");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn decode_png(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .expect("decode PNG")
        .to_rgba8()
}

/// ポートレート写真風の滑らかなグラデーション＋幾何パターン画像を生成する。
fn write_portrait_photo_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    let w_f = f64::from(width.max(1));
    let h_f = f64::from(height.max(1));
    for (x, y, px) in img.enumerate_pixels_mut() {
        let nx = f64::from(x) / w_f;
        let ny = f64::from(y) / h_f;
        let dx = nx - 0.5;
        let dy = ny - 0.42;
        let in_subject = (dx * dx) / 0.08 + (dy * dy) / 0.14 < 1.0;
        let (r, g, b) = if in_subject {
            (
                (176.0 + 48.0 * (1.0 - ny)).round() as u8,
                (128.0 + 40.0 * nx).round() as u8,
                (96.0 + 36.0 * (1.0 - nx)).round() as u8,
            )
        } else {
            (
                (52.0 + 58.0 * nx).round() as u8,
                (88.0 + 64.0 * ny).round() as u8,
                (136.0 + 54.0 * (1.0 - ny)).round() as u8,
            )
        };
        *px = Rgba([r, g, b, 255]);
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("write portrait png");
}

fn extract_mp4_frame(mp4_path: &Path, time_ms: u32) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg binary");
    let sec = f64::from(time_ms) / 1_000.0;
    let output = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-ss",
            &format!("{sec:.3}"),
            "-i",
            mp4_path.to_str().expect("mp4 path utf-8"),
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .expect("run ffmpeg frame extract");
    assert!(
        output.status.success() && !output.stdout.is_empty(),
        "ffmpeg frame extract failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    decode_png(&output.stdout)
}

/// RGB チャネルの PSNR (dB) と輝度グローバル SSIM を算出する。
fn rgb_psnr_and_ssim(a: &RgbaImage, b: &RgbaImage) -> (f64, f64) {
    assert_eq!(a.dimensions(), b.dimensions(), "image size mismatch");
    let pixel_count = f64::from(a.width()) * f64::from(a.height());
    let mut mse_sum = 0.0_f64;
    let mut sum_x = 0.0_f64;
    let mut sum_y = 0.0_f64;
    let mut sum_x2 = 0.0_f64;
    let mut sum_y2 = 0.0_f64;
    let mut sum_xy = 0.0_f64;

    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let d = f64::from(pa[ch]) - f64::from(pb[ch]);
            mse_sum += d * d;
        }
        let lx = 0.2126 * f64::from(pa[0]) + 0.7152 * f64::from(pa[1]) + 0.0722 * f64::from(pa[2]);
        let ly = 0.2126 * f64::from(pb[0]) + 0.7152 * f64::from(pb[1]) + 0.0722 * f64::from(pb[2]);
        sum_x += lx;
        sum_y += ly;
        sum_x2 += lx * lx;
        sum_y2 += ly * ly;
        sum_xy += lx * ly;
    }

    let mse = mse_sum / (pixel_count * 3.0).max(1.0);
    let psnr = if mse <= 1e-12 {
        f64::INFINITY
    } else {
        10.0 * (255.0_f64 * 255.0_f64 / mse).log10()
    };

    let n = pixel_count.max(1.0);
    let mu_x = sum_x / n;
    let mu_y = sum_y / n;
    let var_x = (sum_x2 / n - mu_x * mu_x).max(0.0);
    let var_y = (sum_y2 / n - mu_y * mu_y).max(0.0);
    let cov_xy = sum_xy / n - mu_x * mu_y;
    let c1 = (0.01 * 255.0_f64).powi(2);
    let c2 = (0.03 * 255.0_f64).powi(2);
    let ssim = ((2.0 * mu_x * mu_y + c1) * (2.0 * cov_xy + c2))
        / ((mu_x * mu_x + mu_y * mu_y + c1) * (var_x + var_y + c2));

    (psnr, ssim)
}

fn assert_corner_pixels_match(img: &RgbaImage, expected_rgb: [u8; 3], max_channel_diff: u8) {
    let (w, h) = img.dimensions();
    let margin_x = (w / 40).max(8);
    let margin_y = (h / 40).max(8);
    let corners = [
        ("top-left", margin_x, margin_y),
        ("top-right", w - 1 - margin_x, margin_y),
        ("bottom-left", margin_x, h - 1 - margin_y),
        ("bottom-right", w - 1 - margin_x, h - 1 - margin_y),
    ];
    for (label, x, y) in corners {
        let px = img.get_pixel(x, y).0;
        let dr = px[0].abs_diff(expected_rgb[0]);
        let dg = px[1].abs_diff(expected_rgb[1]);
        let db = px[2].abs_diff(expected_rgb[2]);
        assert!(
            dr <= max_channel_diff && dg <= max_channel_diff && db <= max_channel_diff,
            "{label} ({x},{y}) 背景色が期待値と乖離: got=({},{},{}), expected={expected_rgb:?}, diff=({dr},{dg},{db})",
            px[0], px[1], px[2]
        );
    }
}

/// シナリオ 1（Issue #263 再現条件そのまま）:
/// 1080x1920 @ 30fps、`background_hex: "#e8edf2"` に `fit_mode: Contain`・`zoom: 0.72`・
/// 縁取り・ドロップシャドウ・ガウスぼかし付きの画像を配置し、500ms 時点で確認用静止画と
/// 書き出し MP4 を比較する。
#[test]
fn scenario_light_background_hex_export_matches_preview_with_border_shadow_blur() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let ws = TempWorkspace::new("light_e8edf2_1080x1920");
    let app = ShitateyaApp::new();

    let created = app
        .create_project(
            "Bright Background Parity".to_string(),
            CanvasSpec {
                width: 1080,
                height: 1920,
                fps: 30,
                background_hex: "#e8edf2".to_string(),
            },
            "gui",
        )
        .expect("create project with #e8edf2 background");
    let project_id = created.document.id;

    let photo_path = ws.path("portrait.png");
    write_portrait_photo_png(&photo_path, 900, 1200);

    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "clip_portrait".to_string(),
            name: "Portrait Card".to_string(),
            source_path: photo_path.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 1_000,
            source_in_ms: 0,
            transform: ClipTransform {
                zoom: 0.72,
                ..ClipTransform::default()
            },
            adjustment: ClipColorAdjustment::default(),
            transition_in: None,
            keyframes: Vec::new(),
            effects: vec![
                EffectSpec {
                    id: "fx_blur".to_string(),
                    kind: EffectKind::GaussianBlur,
                    enabled: true,
                    intensity: 4.0,
                    color_hex: None,
                    secondary: None,
                },
                EffectSpec {
                    id: "fx_border".to_string(),
                    kind: EffectKind::Border,
                    enabled: true,
                    intensity: 14.0,
                    color_hex: Some("#ffffff".to_string()),
                    secondary: None,
                },
                EffectSpec {
                    id: "fx_shadow".to_string(),
                    kind: EffectKind::DropShadow,
                    enabled: true,
                    intensity: 0.75,
                    color_hex: Some("#000000".to_string()),
                    secondary: Some(16.0),
                },
            ],
            volume_db: 0.0,
            audio_gain_db: 0.0,
            fade_in_ms: 0,
            fade_out_ms: 0,
            muted: false,
            fit_mode: Some(ClipFitMode::Contain),
            start_frame: None,
            duration_frames: None,
            source_in_frame: None,
        },
        ClipPlacementMode::Append,
        "gui",
    )
    .expect("add framed portrait clip");

    let preview_frame = app
        .render_timeline_frame(&project_id, 500, None)
        .expect("render full preview frame at 500ms");
    let preview_img = decode_png(&preview_frame.bytes);
    assert_eq!(preview_img.dimensions(), (1080, 1920));
    assert_corner_pixels_match(&preview_img, [0xe8, 0xed, 0xf2], 0);

    let out_mp4 = ws.path("bright_bg.mp4");
    let spec = VideoExportSpec {
        output_path: out_mp4.to_string_lossy().to_string(),
        width: 1080,
        height: 1920,
        fps: 30,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let outcome = app
        .export_video(&project_id, &spec)
        .expect("export mp4 with #e8edf2 background");
    assert!(outcome.executed_ffmpeg);
    assert!(out_mp4.is_file());
    assert!(
        outcome
            .ffmpeg_args
            .iter()
            .any(|arg| arg.contains("color=c=0xe8edf2:")),
        "書き出しフィルタに 0xe8edf2 ベースキャンバスが含まれていない: {:?}",
        outcome.ffmpeg_args
    );

    let export_img = extract_mp4_frame(&out_mp4, 500);
    assert_eq!(export_img.dimensions(), (1080, 1920));

    // 四隅の余白が黒 (0,0,0) ではなく #e8edf2 (232,237,242)（BT.709 YUV420p 許容誤差 <= 4）であること
    assert_corner_pixels_match(&export_img, [0xe8, 0xed, 0xf2], 4);

    let (psnr, ssim) = rgb_psnr_and_ssim(&preview_img, &export_img);
    assert!(
        psnr >= 30.0 && ssim >= 0.95,
        "#e8edf2 背景で確認用静止画と書き出し MP4 が一致していない: PSNR={psnr:.2} dB (期待 >= 30.0), SSIM={ssim:.4} (期待 >= 0.95)"
    );
}

/// シナリオ 2:
/// `#000000`（黒背景・`color=c=black` 互換）と `#1a2b3c`（濃い色背景）、および
/// `#e8edf2` のスムーズズーム経路（余白付き・エフェクトなし）でも
/// 確認用静止画と書き出し MP4 が PSNR >= 30 dB で一致する。
#[test]
fn scenario_black_dark_color_and_smooth_zoom_backgrounds_match_preview() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let ws = TempWorkspace::new("bg_matrix");
    let photo_path = ws.path("card.png");
    write_portrait_photo_png(&photo_path, 480, 640);

    let cases: &[(&str, &str, [u8; 3], &str, bool)] = &[
        (
            "black",
            "#000000",
            [0x00, 0x00, 0x00],
            "color=c=black:",
            true,
        ),
        (
            "dark_navy",
            "#1a2b3c",
            [0x1a, 0x2b, 0x3c],
            "color=c=0x1a2b3c:",
            true,
        ),
        (
            "smooth_zoom_light",
            "#e8edf2",
            [0xe8, 0xed, 0xf2],
            "color=c=0xe8edf2:",
            false,
        ),
    ];

    for &(label, bg_hex, expected_rgb, expected_filter_token, with_effects) in cases {
        let app = ShitateyaApp::new();
        let created = app
            .create_project(
                format!("BG Parity {label}"),
                CanvasSpec {
                    width: 720,
                    height: 1280,
                    fps: 30,
                    background_hex: bg_hex.to_string(),
                },
                "gui",
            )
            .expect("create project");
        let project_id = created.document.id;

        let effects = if with_effects {
            vec![
                EffectSpec {
                    id: format!("fx_border_{label}"),
                    kind: EffectKind::Border,
                    enabled: true,
                    intensity: 8.0,
                    color_hex: Some("#ffffff".to_string()),
                    secondary: None,
                },
                EffectSpec {
                    id: format!("fx_shadow_{label}"),
                    kind: EffectKind::DropShadow,
                    enabled: true,
                    intensity: 0.7,
                    color_hex: Some("#000000".to_string()),
                    secondary: Some(10.0),
                },
            ]
        } else {
            Vec::new()
        };

        app.add_timeline_clip(
            &project_id,
            "v1",
            TimelineClip {
                id: format!("clip_{label}"),
                name: format!("Card {label}"),
                source_path: photo_path.to_string_lossy().to_string(),
                start_ms: 0,
                duration_ms: 1_000,
                source_in_ms: 0,
                transform: ClipTransform {
                    zoom: 0.72,
                    ..ClipTransform::default()
                },
                adjustment: ClipColorAdjustment::default(),
                transition_in: None,
                keyframes: Vec::new(),
                effects,
                volume_db: 0.0,
                audio_gain_db: 0.0,
                fade_in_ms: 0,
                fade_out_ms: 0,
                muted: false,
                fit_mode: Some(ClipFitMode::Contain),
                start_frame: None,
                duration_frames: None,
                source_in_frame: None,
            },
            ClipPlacementMode::Append,
            "gui",
        )
        .expect("add clip");

        let preview_img = decode_png(
            &app.render_timeline_frame(&project_id, 500, None)
                .expect("render preview")
                .bytes,
        );
        assert_corner_pixels_match(&preview_img, expected_rgb, 0);

        let out_mp4 = ws.path(&format!("{label}.mp4"));
        let spec = VideoExportSpec {
            output_path: out_mp4.to_string_lossy().to_string(),
            width: 720,
            height: 1280,
            fps: 30,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        };
        let outcome = app.export_video(&project_id, &spec).expect("export video");
        assert!(outcome.executed_ffmpeg);
        assert!(
            outcome
                .ffmpeg_args
                .iter()
                .any(|arg| arg.contains(expected_filter_token)),
            "{label}: フィルタに `{expected_filter_token}` が含まれていない: {:?}",
            outcome.ffmpeg_args
        );

        let export_img = extract_mp4_frame(&out_mp4, 500);
        assert_corner_pixels_match(&export_img, expected_rgb, 4);

        let (psnr, ssim) = rgb_psnr_and_ssim(&preview_img, &export_img);
        assert!(
            psnr >= 30.0 && ssim >= 0.95,
            "{label} ({bg_hex}): 確認用静止画と書き出し MP4 が一致していない: PSNR={psnr:.2} dB (期待 >= 30.0), SSIM={ssim:.4} (期待 >= 0.95)"
        );

        // 制作途中の設定変更で背景色を #RRGGBBAA 形式へ変更しても確認画・書き出しが一致する
        if label == "black" {
            app.update_project_settings(
                &project_id,
                720,
                1280,
                30,
                Some("#e8edf2ff".to_string()),
                "gui",
            )
            .expect("update project background_hex mid-edit");
            let updated_preview = decode_png(
                &app.render_timeline_frame(&project_id, 500, None)
                    .expect("render preview after background change")
                    .bytes,
            );
            assert_corner_pixels_match(&updated_preview, [0xe8, 0xed, 0xf2], 0);
            let updated_mp4 = ws.path("updated_bg.mp4");
            let updated_spec = VideoExportSpec {
                output_path: updated_mp4.to_string_lossy().to_string(),
                width: 720,
                height: 1280,
                fps: 30,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            };
            let updated_outcome = app
                .export_video(&project_id, &updated_spec)
                .expect("export mp4 after background change");
            assert!(updated_outcome
                .ffmpeg_args
                .iter()
                .any(|arg| arg.contains("color=c=0xe8edf2:")));
            let updated_export = extract_mp4_frame(&updated_mp4, 500);
            assert_corner_pixels_match(&updated_export, [0xe8, 0xed, 0xf2], 4);
            let (u_psnr, u_ssim) = rgb_psnr_and_ssim(&updated_preview, &updated_export);
            assert!(
                u_psnr >= 30.0 && u_ssim >= 0.95,
                "背景色変更後の確認画と書き出し MP4 が一致していない: PSNR={u_psnr:.2} dB, SSIM={u_ssim:.4}"
            );
        }
    }
}
