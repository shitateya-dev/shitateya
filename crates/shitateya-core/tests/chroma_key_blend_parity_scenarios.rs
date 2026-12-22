//! 利用者シナリオ: 背景色透過（クロマキー）の許容幅となじませ幅が確認用静止画と書き出し動画で一致する（Issue #266）。
//!
//! 1080×1920 @ 30fps のタイムラインで、背景クリップ（`v1`）の上へ滑らかな緑グラデーション境界を持つ
//! 前景クリップ（`v2`）を重ね、`chroma_key`（`color_hex="#336633"`・`intensity=0.35`・`secondary=0.15` 等）を
//! 適用したとき、
//! - シナリオ 1（`real-video-qa-v4` 再現条件）: `1,000ms` 時点の確認用静止画と書き出し MP4 が
//!   PSNR >= 32 dB で一致し、境界帯に 0/255 の 2 値ではない半透明フェザリング画素が存在すること
//! - シナリオ 2（境界なじませ幅の比較と既定値）: `secondary=0.0`（硬い切り抜き）・`secondary=None`（既定 0.08）・
//!   `secondary=0.25`（柔らかいなじませ）のいずれも確認用静止画と書き出し MP4 が PSNR >= 32 dB で一致し、
//!   `secondary=0.25` が `secondary=0.0` より明確に滑らかな境界フェザリングを生むこと
//!
//! を実画像・実 FFmpeg で検証する。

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
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, EffectKind, EffectSpec,
    TimelineClip, VideoExportSpec,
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
            "shitateya_chroma_blend_parity_{label}_{}_{}",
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

/// 背景クリップ（`v1`）用の豊かな色彩を持つ合成写真（暖色の空・濃紺の海・鮮やかな建築ブロック）。
/// キー色 `#336633` と大きく異なる色域に配置し、透過境界のわずかな食い違いも PSNR に表れるようにする。
fn build_rich_background_image(width: u32, height: u32) -> RgbaImage {
    let mut img = RgbaImage::new(width, height);
    let wf = f64::from(width.max(1));
    let hf = f64::from(height.max(1));
    for y in 0..height {
        let ny = f64::from(y) / hf;
        for x in 0..width {
            let nx = f64::from(x) / wf;
            let (mut r, mut g, mut b) = if ny < 0.52 {
                let t = ny / 0.52;
                (215.0 + 35.0 * t, 64.0 + 72.0 * t, 48.0 + 82.0 * (1.0 - t))
            } else {
                let t = (ny - 0.52) / 0.48;
                let wave = ((nx * 16.0 + ny * 24.0).sin() * 0.5 + 0.5) * 26.0;
                (
                    32.0 + 54.0 * (1.0 - t),
                    42.0 + 36.0 * (1.0 - t) + wave * 0.4,
                    128.0 + 84.0 * t + wave,
                )
            };

            if (0.14..=0.42).contains(&nx) && (0.28..=0.72).contains(&ny) {
                r = 228.0 - 40.0 * ny;
                g = 78.0 + 30.0 * nx;
                b = 44.0;
            }
            if (0.58..=0.86).contains(&nx) && (0.30..=0.76).contains(&ny) {
                r = 46.0;
                g = 62.0 + 30.0 * ny;
                b = 204.0 - 24.0 * nx;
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

/// 前景クリップ（`v2`）用の合成画像。
/// 外周は純粋なキー緑 `#336633`、中央の被写体は鮮やかな非緑色（ローズ〜明るい白系、キー色との正規化距離 > 0.70）、
/// その間を幅広の滑らかなグラデーション境界でつなぎ、`similarity`〜`similarity + blend` の
/// 連続アルファ減衰帯を全面的に検証できるようにする。
fn build_smooth_green_gradient_foreground(width: u32, height: u32) -> RgbaImage {
    let mut img = RgbaImage::new(width, height);
    let cx = f64::from(width) * 0.5;
    let cy = f64::from(height) * 0.5;
    let rx = f64::from(width) * 0.48;
    let ry = f64::from(height) * 0.42;

    let key_rgb = [51.0_f64, 102.0, 51.0]; // #336633
    let subject_rgb = [255.0_f64, 218.0, 250.0]; // diff from #336633 ~= 0.70

    for y in 0..height {
        let dy = (f64::from(y) - cy) / ry;
        for x in 0..width {
            let dx = (f64::from(x) - cx) / rx;
            let dist = dx.hypot(dy);
            // dist <= 0.30: 完全な被写体 (t = 1.0)
            // 0.30 < dist < 0.96: キー緑 #336633 から被写体への滑らかな連続グラデーション
            // dist >= 0.96: 純粋なキー緑 #336633 (t = 0.0)
            let t = if dist <= 0.30 {
                1.0
            } else if dist >= 0.96 {
                0.0
            } else {
                1.0 - (dist - 0.30) / (0.96 - 0.30)
            };

            let r = key_rgb[0] + (subject_rgb[0] - key_rgb[0]) * t;
            let g = key_rgb[1] + (subject_rgb[1] - key_rgb[1]) * t;
            let b = key_rgb[2] + (subject_rgb[2] - key_rgb[2]) * t;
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
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{sec:.3}"),
            "-i",
            mp4_path.to_str().expect("utf8 mp4 path"),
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
        "ffmpeg frame extraction failed at {time_ms}ms: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    decode_png(&output.stdout)
}

fn rgb_psnr(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions(), "PSNR image size mismatch");
    let mut mse_sum = 0.0_f64;
    let count = f64::from(a.width()) * f64::from(a.height()) * 3.0;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let diff = f64::from(pa[ch]) - f64::from(pb[ch]);
            mse_sum += diff * diff;
        }
    }
    let mse = mse_sum / count.max(1.0);
    if mse <= 1e-12 {
        return f64::INFINITY;
    }
    10.0 * (255.0_f64 * 255.0_f64 / mse).log10()
}

/// 合成後の画素が背景色と前景色のちょうど中間にブレンドされている（0/255 の 2 値ではない）画素数を数える。
fn count_feathered_blend_pixels(composite: &RgbaImage, bg: &RgbaImage, fg: &RgbaImage) -> usize {
    let mut count = 0usize;
    for ((out_px, bg_px), fg_px) in composite.pixels().zip(bg.pixels()).zip(fg.pixels()) {
        let vr = f64::from(fg_px[0]) - f64::from(bg_px[0]);
        let vg = f64::from(fg_px[1]) - f64::from(bg_px[1]);
        let vb = f64::from(fg_px[2]) - f64::from(bg_px[2]);
        let norm_sq = vr * vr + vg * vg + vb * vb;
        // 背景色と前景色が十分離れている領域だけを対象にする
        if norm_sq < 60.0 * 60.0 {
            continue;
        }
        let dr = f64::from(out_px[0]) - f64::from(bg_px[0]);
        let dg = f64::from(out_px[1]) - f64::from(bg_px[1]);
        let db = f64::from(out_px[2]) - f64::from(bg_px[2]);
        let alpha_est = (dr * vr + dg * vg + db * vb) / norm_sq;
        if !(0.15..=0.85).contains(&alpha_est) {
            continue;
        }
        let pr = dr - alpha_est * vr;
        let pg = dg - alpha_est * vg;
        let pb = db - alpha_est * vb;
        let perp_err = (pr * pr + pg * pg + pb * pb).sqrt();
        if perp_err <= 10.0 {
            count += 1;
        }
    }
    count
}

/// 中央垂直走査線（`x = width / 2`, 上半分 `y = 1..height/2`）は背景側が滑らかな空グラデーションのみのため、
/// 透過境界を跨ぐ隣接画素間の最大 RGB 段差を純粋に計測できる。
/// 2 値切り抜きは急峻な段差を作り、フェザリング（`blend > 0`）は段差を滑らかに抑える。
fn max_vertical_chroma_boundary_step(img: &RgbaImage) -> f64 {
    let x = img.width() / 2;
    let y_end = img.height() / 2;
    let mut max_step = 0.0_f64;
    for y in 1..y_end {
        let a = img.get_pixel(x, y - 1).0;
        let b = img.get_pixel(x, y).0;
        let dr = f64::from(b[0]) - f64::from(a[0]);
        let dg = f64::from(b[1]) - f64::from(a[1]);
        let db = f64::from(b[2]) - f64::from(a[2]);
        let step = (dr * dr + dg * dg + db * db).sqrt();
        if step > max_step {
            max_step = step;
        }
    }
    max_step
}

/// シナリオ 1: `real-video-qa-v4` 再現条件（1080×1920 @ 30fps、`v1` 背景＋`v2` 緑グラデーション前景、
/// `chroma_key` `color_hex="#336633"`・`intensity=0.35`・`secondary=0.15`）。
/// 1,000ms の確認用静止画と書き出し MP4 が PSNR >= 32 dB で一致し、
/// 境界帯に半透明の連続フェザリング画素が存在することを確認する。
#[test]
fn scenario_chroma_key_qa_v4_repro_preview_matches_export_with_smooth_feathering() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let dir = TempScenarioDir::new("qa_v4_repro");
    let bg_img = build_rich_background_image(1080, 1920);
    let fg_img = build_smooth_green_gradient_foreground(1080, 1920);
    let bg_path = dir.path("bg_v1.png");
    let fg_path = dir.path("fg_v2_green_grad.png");
    let out_mp4 = dir.path("chroma_qa_v4.mp4");
    bg_img
        .save_with_format(&bg_path, ImageFormat::Png)
        .expect("save bg png");
    fg_img
        .save_with_format(&fg_path, ImageFormat::Png)
        .expect("save fg png");

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    let project_id = "proj_chroma_qa_v4";
    flows
        .initialize_timeline(project_id.to_string(), 1080, 1920, 30)
        .expect("init timeline");
    flows
        .add_clip(
            project_id,
            "v1",
            make_clip("clip_bg", "Background", &bg_path, 0, 2_000),
            ClipPlacementMode::Append,
        )
        .expect("add background clip");
    flows
        .add_clip(
            project_id,
            "v2",
            make_clip("clip_fg", "Green Gradient Foreground", &fg_path, 0, 2_000),
            ClipPlacementMode::Exact,
        )
        .expect("add foreground clip");
    flows
        .add_clip_effect(
            project_id,
            "v2",
            "clip_fg",
            EffectSpec {
                id: "fx_chroma".to_string(),
                kind: EffectKind::ChromaKey,
                enabled: true,
                intensity: 0.35,
                color_hex: Some("#336633".to_string()),
                secondary: Some(0.15),
            },
        )
        .expect("add chroma_key effect");

    let preview = decode_png(
        &flows
            .render_timeline_frame(project_id, 1_000, None, "#000000".to_string())
            .expect("render preview at 1000ms")
            .bytes,
    );
    assert_eq!(preview.dimensions(), (1080, 1920));

    let export_spec = VideoExportSpec {
        output_path: out_mp4.to_string_lossy().to_string(),
        width: 1080,
        height: 1920,
        fps: 30,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let outcome = flows
        .export_video(project_id, &export_spec)
        .expect("export video with chroma_key");
    assert!(outcome.executed_ffmpeg);
    assert!(out_mp4.is_file());

    let exported = extract_mp4_frame(&out_mp4, 1_000);
    assert_eq!(exported.dimensions(), (1080, 1920));

    let psnr = rgb_psnr(&preview, &exported);
    let preview_feathered = count_feathered_blend_pixels(&preview, &bg_img, &fg_img);
    let export_feathered = count_feathered_blend_pixels(&exported, &bg_img, &fg_img);
    assert!(
        psnr >= 32.0,
        "chroma_key (intensity=0.35, secondary=0.15) 確認用静止画 vs 書き出し MP4 の PSNR が基準未満: {psnr:.2} dB (期待 >= 32.0 dB)"
    );

    assert!(
        preview_feathered >= 50_000,
        "確認用静止画の透過境界に十分な半透明フェザリング画素が存在すること (2 値切り抜き禁止): preview_feathered={preview_feathered}, export_feathered={export_feathered}"
    );
}

/// シナリオ 2: `secondary=0.0`（硬い切り抜き）・`secondary=None`（既定 0.08）・`secondary=0.25`（柔らかいなじませ）
/// のそれぞれで確認用静止画と書き出し MP4 が PSNR >= 32 dB で一致し、`secondary=0.25` のほうが
/// `secondary=0.0` より明確に滑らかなフェザリング境界を生むことを確認する。
#[test]
fn scenario_chroma_key_blend_zero_default_and_soft_match_export_and_differ_visibly() {
    if !FfmpegVideoExporter::is_ffmpeg_available() {
        return;
    }

    let dir = TempScenarioDir::new("blend_levels");
    let bg_img = build_rich_background_image(1080, 1920);
    let fg_img = build_smooth_green_gradient_foreground(1080, 1920);
    let bg_path = dir.path("bg_v1.png");
    let fg_path = dir.path("fg_v2.png");
    bg_img
        .save_with_format(&bg_path, ImageFormat::Png)
        .expect("save bg png");
    fg_img
        .save_with_format(&fg_path, ImageFormat::Png)
        .expect("save fg png");

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);

    let project_id = "proj_chroma_blend_levels";
    flows
        .initialize_timeline(project_id.to_string(), 1080, 1920, 30)
        .expect("init timeline");
    flows
        .add_clip(
            project_id,
            "v1",
            make_clip("clip_bg", "Background", &bg_path, 0, 1_500),
            ClipPlacementMode::Append,
        )
        .expect("add background clip");
    flows
        .add_clip(
            project_id,
            "v2",
            make_clip("clip_fg", "Foreground", &fg_path, 0, 1_500),
            ClipPlacementMode::Exact,
        )
        .expect("add foreground clip");

    let run_case = |label: &str, secondary: Option<f64>| -> (RgbaImage, f64, usize, f64) {
        flows
            .add_clip_effect(
                project_id,
                "v2",
                "clip_fg",
                EffectSpec {
                    id: "fx_chroma".to_string(),
                    kind: EffectKind::ChromaKey,
                    enabled: true,
                    intensity: 0.35,
                    color_hex: Some("#336633".to_string()),
                    secondary,
                },
            )
            .expect("upsert chroma_key effect");

        let preview = decode_png(
            &flows
                .render_timeline_frame(project_id, 1_000, None, "#000000".to_string())
                .expect("render preview")
                .bytes,
        );
        let mp4_path = dir.path(&format!("chroma_{label}.mp4"));
        let export_spec = VideoExportSpec {
            output_path: mp4_path.to_string_lossy().to_string(),
            width: 1080,
            height: 1920,
            fps: 30,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        };
        let outcome = flows
            .export_video(project_id, &export_spec)
            .expect("export video");
        assert!(outcome.executed_ffmpeg);
        let exported = extract_mp4_frame(&mp4_path, 1_000);
        let psnr = rgb_psnr(&preview, &exported);
        let feathered = count_feathered_blend_pixels(&preview, &bg_img, &fg_img);
        let max_step = max_vertical_chroma_boundary_step(&preview);
        (preview, psnr, feathered, max_step)
    };

    let (preview_sharp, psnr_sharp, feathered_sharp, step_sharp) = run_case("sharp_000", Some(0.0));
    assert!(
        psnr_sharp >= 32.0,
        "secondary=0.0 硬い切り抜きの確認用静止画 vs 書き出し MP4 PSNR 不足: {psnr_sharp:.2} dB (期待 >= 32.0 dB)"
    );

    let (_preview_default, psnr_default, feathered_default, _step_default) =
        run_case("default_none", None);
    assert!(
        psnr_default >= 32.0,
        "secondary=None (既定 0.08) の確認用静止画 vs 書き出し MP4 PSNR 不足: {psnr_default:.2} dB (期待 >= 32.0 dB)"
    );

    let (preview_soft, psnr_soft, feathered_soft, step_soft) = run_case("soft_025", Some(0.25));
    assert!(
        psnr_soft >= 32.0,
        "secondary=0.25 柔らかいなじませの確認用静止画 vs 書き出し MP4 PSNR 不足: {psnr_soft:.2} dB (期待 >= 32.0 dB)"
    );

    // secondary=0.25 は secondary=0.0 より明らかに半透明フェザリング画素が多く、境界段差も滑らか
    assert!(
        feathered_soft > feathered_sharp + 50_000 && feathered_default > feathered_sharp + 20_000,
        "secondary を上げるほど境界の半透明フェザリング画素が増えること: sharp={feathered_sharp}, default={feathered_default}, soft={feathered_soft}"
    );
    assert!(
        step_soft < step_sharp * 0.5,
        "secondary=0.25 では境界の急峻な RGB 段差が secondary=0.0 の半分未満へ滑らかになること: sharp_step={step_sharp:.2}, soft_step={step_soft:.2}"
    );
    let sharp_vs_soft_psnr = rgb_psnr(&preview_sharp, &preview_soft);
    assert!(
        sharp_vs_soft_psnr < 28.0,
        "secondary=0.0 と secondary=0.25 の確認用静止画に明確な視覚差が出ること: PSNR={sharp_vs_soft_psnr:.2} dB"
    );
}
