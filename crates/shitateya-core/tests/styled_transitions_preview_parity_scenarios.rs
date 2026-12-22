//! 利用者シナリオ: 動き・光のある切替演出 6 種（急拡大・急縮小・回転・光漏れ・色ずれ・フィルム焼け）の
//! 確認用静止画と書き出し動画の一致（Issue #265）。
//!
//! 1080×1920 @ 30fps の視覚情報豊かな 2 枚の画像クリップ間に `set_styled_transition`
//! （`duration_ms = 600`, `intensity = 1.0`）を設定し、切替中間時刻（`+300ms`）および
//! 縮小プレビュー（`max_width = 270`）において `render_timeline_frame` と
//! 実書き出し MP4（`export_video`）の該当フレームが一致することを実画像・実 FFmpeg で検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::imageops::{self, FilterType};
use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::features::timeline::adapters::{
    FfmpegVideoExporter, InMemoryTimelineRepository, RealTimelineFrameRenderer,
};
use shitateya_core::features::timeline::application::flows::TimelineFlows;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, StyledTransitionSpec,
    TimelineClip, TransitionStyle, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempScenarioDir {
    root: PathBuf,
}

impl TempScenarioDir {
    fn new(label: &str) -> Self {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_styled_transition_parity_{label}_{}_{}",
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

/// 暖色系の風景風グラデーション＋建築モチーフ（ズーム・回転・色ずれ・光漏れ・ビネットの差を鋭敏に検出）。
fn write_rich_scene_a_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    let wf = f64::from(width.max(1));
    let hf = f64::from(height.max(1));
    for y in 0..height {
        let yf = f64::from(y) / hf;
        for x in 0..width {
            let xf = f64::from(x) / wf;
            let wave = ((xf * 10.0).sin() * (yf * 12.0).cos()) * 28.0;
            let mut r = 210.0 - yf * 70.0 + wave;
            let mut g = 115.0 + xf * 60.0 - yf * 40.0 + wave * 0.6;
            let mut b = 55.0 + (1.0 - xf) * 55.0 + yf * 35.0;

            // 中央付近の太陽円と水平ライン
            let dx = xf - 0.52;
            let dy = (yf - 0.38) * (hf / wf);
            if dx * dx + dy * dy < 0.025 {
                r = 248.0;
                g = 216.0;
                b = 128.0;
            }
            // 下部の格子状モチーフ（高周波ディテール）
            if yf > 0.62 && ((x / 48) + (y / 48)).is_multiple_of(2) {
                r *= 0.72;
                g *= 0.78;
                b *= 0.85;
            }

            img.put_pixel(
                x,
                y,
                Rgba([
                    r.round().clamp(0.0, 255.0) as u8,
                    g.round().clamp(0.0, 255.0) as u8,
                    b.round().clamp(0.0, 255.0) as u8,
                    255,
                ]),
            );
        }
    }
    img.save(path).expect("save rich scene A png");
}

/// 寒色系の夜景風グラデーション＋斜め帯・幾何学モチーフ。
fn write_rich_scene_b_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    let wf = f64::from(width.max(1));
    let hf = f64::from(height.max(1));
    for y in 0..height {
        let yf = f64::from(y) / hf;
        for x in 0..width {
            let xf = f64::from(x) / wf;
            let ripple = ((xf * 14.0 + yf * 9.0).cos()) * 24.0;
            let mut r = 38.0 + xf * 65.0 + yf * 40.0 + ripple * 0.5;
            let mut g = 92.0 + (1.0 - yf) * 85.0 + ripple;
            let mut b = 155.0 + xf * 70.0 - yf * 35.0 + ripple * 0.4;

            // 斜めの明帯と中央の四角形（回転・ズーム・RGBずれで位置ズレが即座に出る）
            if ((xf * 1.4 - yf).abs()) < 0.08 {
                r += 70.0;
                g += 55.0;
                b += 35.0;
            }
            if (0.28..=0.72).contains(&xf) && (0.30..=0.58).contains(&yf) {
                if ((x / 36) + (y / 36)).is_multiple_of(2) {
                    r = 218.0;
                    g = 172.0;
                    b = 76.0;
                } else {
                    r = 46.0;
                    g = 128.0;
                    b = 204.0;
                }
            }

            img.put_pixel(
                x,
                y,
                Rgba([
                    r.round().clamp(0.0, 255.0) as u8,
                    g.round().clamp(0.0, 255.0) as u8,
                    b.round().clamp(0.0, 255.0) as u8,
                    255,
                ]),
            );
        }
    }
    img.save(path).expect("save rich scene B png");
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

fn decode_png(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .expect("decode rendered png")
        .to_rgba8()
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
            mp4_path.to_str().expect("mp4 path utf8"),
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
        output.status.success() && !output.stdout.is_empty(),
        "failed to extract frame at {time_ms}ms from {}: {}",
        mp4_path.display(),
        String::from_utf8_lossy(&output.stderr)
    );
    decode_png(&output.stdout)
}

fn rgb_psnr_and_mae(a: &RgbaImage, b: &RgbaImage) -> (f64, f64) {
    assert_eq!(
        a.dimensions(),
        b.dimensions(),
        "frame dimensions must match"
    );
    let mut sq_err = 0.0;
    let mut abs_err = 0.0;
    let mut samples = 0u64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let diff = f64::from(pa[ch]) - f64::from(pb[ch]);
            sq_err += diff * diff;
            abs_err += diff.abs();
            samples += 1;
        }
    }
    let n = samples.max(1) as f64;
    let mse = sq_err / n;
    let mae = abs_err / n;
    let psnr = if mse <= 1e-12 {
        99.0
    } else {
        10.0 * (255.0_f64 * 255.0 / mse).log10()
    };
    (psnr, mae)
}

#[test]
fn scenario_all_six_styled_transitions_match_preview_and_export_at_1080x1920() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let dir = TempScenarioDir::new("all_six_1080x1920");
    let clip_a_png = dir.path("scene_a_1080x1920.png");
    let clip_b_png = dir.path("scene_b_1080x1920.png");
    write_rich_scene_a_png(&clip_a_png, 1080, 1920);
    write_rich_scene_b_png(&clip_b_png, 1080, 1920);

    let styles = [
        TransitionStyle::WhipZoomIn,
        TransitionStyle::WhipZoomOut,
        TransitionStyle::Spin,
        TransitionStyle::LightLeak,
        TransitionStyle::GlitchRgb,
        TransitionStyle::FilmBurn,
    ];

    for style in styles {
        let repo = InMemoryTimelineRepository::default();
        let exporter = FfmpegVideoExporter;
        let renderer = RealTimelineFrameRenderer;
        let flows = TimelineFlows::new(&repo, &exporter, &renderer);

        let project_id = format!("proj_styled_{}", style.key());
        flows
            .initialize_timeline(project_id.clone(), 1080, 1920, 30)
            .expect("init timeline");
        flows
            .add_clip(
                &project_id,
                "v1",
                make_clip("clip_a", "Scene A", &clip_a_png, 0, 1_000),
                ClipPlacementMode::Append,
            )
            .expect("add clip A");
        flows
            .add_clip(
                &project_id,
                "v1",
                make_clip("clip_b", "Scene B", &clip_b_png, 1_000, 1_000),
                ClipPlacementMode::Append,
            )
            .expect("add clip B");

        let mut tr = StyledTransitionSpec::new("clip_b", style, 600);
        tr.intensity = 1.0;
        flows
            .set_styled_transition(&project_id, tr)
            .expect("set styled transition");

        // 切替中間時刻 (+300ms -> 1300ms)
        let mid_time_ms = 1_300u32;
        let rendered_mid = flows
            .render_timeline_frame(&project_id, mid_time_ms, None, "#000000".to_string())
            .expect("render full-res preview midpoint");
        assert_eq!(
            rendered_mid.active_clip_ids,
            vec!["clip_a".to_string(), "clip_b".to_string()],
            "{}: 切替途中は前後 2 クリップが有効であるべき",
            style.key()
        );
        let preview_mid = decode_png(&rendered_mid.bytes);

        let out_mp4 = dir.path(&format!("styled_{}.mp4", style.key()));
        let export_spec = VideoExportSpec {
            output_path: out_mp4.to_string_lossy().to_string(),
            width: 1080,
            height: 1920,
            fps: 30,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        };
        let outcome = flows
            .export_video(&project_id, &export_spec)
            .expect("export styled transition mp4");
        assert!(outcome.executed_ffmpeg);

        let export_mid = extract_mp4_frame(&out_mp4, mid_time_ms);
        let (psnr, mae) = rgb_psnr_and_mae(&preview_mid, &export_mid);
        eprintln!(
            "[styled_parity 1080x1920] {}: PSNR={psnr:.2} dB, MAE={mae:.2}",
            style.key()
        );
        assert!(
            psnr >= 28.0,
            "{} 中間フレーム (1300ms) で確認画面と書き出し動画が乖離: PSNR={psnr:.2} dB (目標 >= 28.0 dB), MAE={mae:.2}",
            style.key()
        );

        // 縮小プレビュー (max_width=270, preview_scale=0.25) の一致検証
        if matches!(
            style,
            TransitionStyle::GlitchRgb | TransitionStyle::WhipZoomIn
        ) {
            let rendered_thumb = flows
                .render_timeline_frame(&project_id, mid_time_ms, Some(270), "#000000".to_string())
                .expect("render bounded max_width=270 preview");
            assert_eq!((rendered_thumb.width, rendered_thumb.height), (270, 480));
            let preview_thumb = decode_png(&rendered_thumb.bytes);
            let export_thumb = imageops::resize(&export_mid, 270, 480, FilterType::Triangle);
            let (thumb_psnr, thumb_mae) = rgb_psnr_and_mae(&preview_thumb, &export_thumb);
            eprintln!(
                "[styled_parity max_width=270] {}: PSNR={thumb_psnr:.2} dB, MAE={thumb_mae:.2}",
                style.key()
            );
            assert!(
                thumb_psnr >= 26.0,
                "{} 縮小プレビュー (max_width=270) で確認画面と書き出し動画が乖離: PSNR={thumb_psnr:.2} dB (目標 >= 26.0 dB), MAE={thumb_mae:.2}",
                style.key()
            );
        }
    }
}

#[test]
fn scenario_styled_transition_fade_in_phase_matches_export_before_fade_completion() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let dir = TempScenarioDir::new("fade_in_phase");
    let clip_a_png = dir.path("scene_a.png");
    let clip_b_png = dir.path("scene_b.png");
    write_rich_scene_a_png(&clip_a_png, 360, 640);
    write_rich_scene_b_png(&clip_b_png, 360, 640);

    for style in [TransitionStyle::Spin, TransitionStyle::GlitchRgb] {
        let repo = InMemoryTimelineRepository::default();
        let exporter = FfmpegVideoExporter;
        let renderer = RealTimelineFrameRenderer;
        let flows = TimelineFlows::new(&repo, &exporter, &renderer);

        let project_id = format!("proj_early_{}", style.key());
        flows
            .initialize_timeline(project_id.clone(), 360, 640, 30)
            .expect("init timeline");
        flows
            .add_clip(
                &project_id,
                "v1",
                make_clip("clip_a", "Scene A", &clip_a_png, 0, 1_000),
                ClipPlacementMode::Append,
            )
            .expect("add clip A");
        flows
            .add_clip(
                &project_id,
                "v1",
                make_clip("clip_b", "Scene B", &clip_b_png, 1_000, 1_000),
                ClipPlacementMode::Append,
            )
            .expect("add clip B");
        let mut tr = StyledTransitionSpec::new("clip_b", style, 600);
        tr.intensity = 1.0;
        flows
            .set_styled_transition(&project_id, tr)
            .expect("set styled transition");

        // フェードイン途中 (+133ms -> fade_d=270ms の約半分)
        let early_time_ms = 1_133u32;
        let preview = decode_png(
            &flows
                .render_timeline_frame(&project_id, early_time_ms, None, "#000000".to_string())
                .expect("render early preview")
                .bytes,
        );

        let out_mp4 = dir.path(&format!("early_{}.mp4", style.key()));
        let export_spec = VideoExportSpec {
            output_path: out_mp4.to_string_lossy().to_string(),
            width: 360,
            height: 640,
            fps: 30,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        };
        let outcome = flows
            .export_video(&project_id, &export_spec)
            .expect("export early mp4");
        assert!(outcome.executed_ffmpeg);

        let export = extract_mp4_frame(&out_mp4, early_time_ms);
        let (psnr, mae) = rgb_psnr_and_mae(&preview, &export);
        eprintln!(
            "[styled_parity early +133ms] {}: PSNR={psnr:.2} dB, MAE={mae:.2}",
            style.key()
        );
        assert!(
            psnr >= 28.0,
            "{} フェードイン途中 (1133ms) で確認画面と書き出し動画が乖離: PSNR={psnr:.2} dB, MAE={mae:.2}",
            style.key()
        );
    }
}
