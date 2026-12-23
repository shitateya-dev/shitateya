//! 利用者シナリオ: 調整クリップの非有限値・極端値保護と確認再生・書き出し計画の整合（Issue #1124）。
//!
//! 再読み込みや外部ツール経由で調整クリップに `NaN` / `±Infinity` / 許容範囲外の極端な数値が
//! 混入しても、確認再生描画（異常終了・黒画面化・変色）と動画書き出し計画（非有限トークン・
//! 不正解像度指示）の双方が安全な中立値・許容範囲へ収束し、通常設定では画素・書き出し計画が
//! ビット単位で完全一致することを検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::features::timeline::adapters::{
    FfmpegVideoExporter, InMemoryTimelineRepository, RealTimelineFrameRenderer,
};
use shitateya_core::features::timeline::application::flows::TimelineFlows;
use shitateya_core::features::timeline::application::ports::TimelineRepositoryPort;
use shitateya_core::features::timeline::domain::{
    AdjustmentClip, AudioMixPreset, ClipColorAdjustment, ClipTransform, TimelineClip,
    TimelineRenderPlan, TimelineSequence, VideoExportSpec,
};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDirGuard {
    root: PathBuf,
}

impl TempDirGuard {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_adj_nan_1124_{label}_{}_{}",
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

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn fnv1a_bytes(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

fn contains_non_finite_token(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    for needle in [b"nan".as_slice(), b"inf".as_slice()] {
        let mut start = 0;
        while let Some(pos) = lower[start..].find(std::str::from_utf8(needle).unwrap()) {
            let abs = start + pos;
            let before_ok = abs == 0 || !bytes[abs - 1].is_ascii_alphabetic();
            let after_idx = abs + needle.len();
            let after_ok = after_idx >= bytes.len() || !bytes[after_idx].is_ascii_alphabetic();
            if before_ok && after_ok {
                return true;
            }
            start = abs + 1;
        }
    }
    false
}

fn write_test_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let r = ((x * 255) / width.max(1)) as u8;
            let g = ((y * 255) / height.max(1)) as u8;
            let b = (((x + y) * 180) / (width + height).max(1)) as u8;
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("write test png");
}

fn base_sequence(photo_path: &Path) -> TimelineSequence {
    let mut seq = TimelineSequence::default_studio_layout("proj_1124".to_string(), 64, 36, 24);
    seq.tracks
        .iter_mut()
        .find(|t| t.id == "v1")
        .unwrap()
        .clips
        .push(TimelineClip {
            id: "vclip".to_string(),
            name: "Synthetic".to_string(),
            source_path: photo_path.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 2_000,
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
        });
    seq
}

fn export_spec() -> VideoExportSpec {
    VideoExportSpec {
        output_path: "out.mp4".to_string(),
        width: 64,
        height: 36,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    }
}

fn render_rgba(seq: TimelineSequence) -> Vec<u8> {
    let repo = InMemoryTimelineRepository::default();
    repo.save(seq).expect("save sequence");
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);
    let png = flows
        .render_timeline_frame("proj_1124", 500, None, "#000000".to_string())
        .expect("render preview frame")
        .bytes;
    image::load_from_memory_with_format(&png, ImageFormat::Png)
        .expect("decode png")
        .to_rgba8()
        .into_raw()
}

fn neutral_adj() -> AdjustmentClip {
    AdjustmentClip::new("adj_1124", "Guard Test", 0, 2_000)
}

#[test]
fn scenario_1_adjustment_clip_zoom_guards_non_finite_and_extreme_values() {
    let dir = TempDirGuard::new("zoom");
    let photo = dir.path("frame.png");
    write_test_png(&photo, 64, 36);
    let spec = export_spec();
    let ref_rgba = render_rgba(base_sequence(&photo));
    let skip_oom_preview = std::env::var_os("SHITATEYA_BEFORE_SAFE_ZOOM").is_some();

    let mut max_zoom_seq = base_sequence(&photo);
    let mut max_adj = neutral_adj();
    max_adj.zoom = 4.0;
    max_zoom_seq.adjustment_clips.push(max_adj);
    let max_zoom_rgba = render_rgba(max_zoom_seq);

    let mut min_zoom_seq = base_sequence(&photo);
    let mut min_adj = neutral_adj();
    min_adj.zoom = 0.5;
    min_zoom_seq.adjustment_clips.push(min_adj);
    let min_zoom_rgba = render_rgba(min_zoom_seq);

    let cases = [
        ("nan", f64::NAN, "neutral"),
        ("pos_inf", f64::INFINITY, "neutral"),
        ("neg_inf", f64::NEG_INFINITY, "neutral"),
        ("huge_1e6", 1e6, "max"),
        ("zero", 0.0, "min"),
    ];

    let mut failed = 0usize;
    for (label, zoom, mode) in cases {
        let mut seq = base_sequence(&photo);
        let mut adj = neutral_adj();
        adj.zoom = zoom;
        seq.adjustment_clips.push(adj);

        let plan = TimelineRenderPlan::from_sequence(&seq, &spec).expect("export plan builds");
        let export_ok = match mode {
            "neutral" => {
                !contains_non_finite_token(&plan.filter_complex)
                    && !plan.filter_complex.contains("adj_0_fx]format=rgba,scale=")
            }
            "max" => {
                !contains_non_finite_token(&plan.filter_complex)
                    && plan.filter_complex.contains("scale=256:144:flags=bilinear")
            }
            "min" => {
                !contains_non_finite_token(&plan.filter_complex)
                    && plan.filter_complex.contains("scale=32:18:flags=bilinear")
            }
            _ => unreachable!(),
        };

        let preview_ok = if skip_oom_preview && zoom > 100.0 {
            false
        } else {
            let rgba = render_rgba(seq);
            match mode {
                "neutral" => rgba == ref_rgba,
                "max" => rgba == max_zoom_rgba,
                "min" => rgba == min_zoom_rgba,
                _ => unreachable!(),
            }
        };

        if !export_ok || !preview_ok {
            failed += 1;
            eprintln!("ZOOM_MISMATCH case={label} export_ok={export_ok} preview_ok={preview_ok}");
        }
    }

    eprintln!("ISSUE_1124_METRICS zoom_guard: {failed}/{}", cases.len());
    assert_eq!(failed, 0, "adjustment zoom guard failures detected");
}

type ColorFieldSetter = (&'static str, fn(&mut ClipColorAdjustment, f64));
type AdjustmentFieldSetter = (&'static str, fn(&mut AdjustmentClip, f64));

#[test]
fn scenario_2_adjustment_color_non_finite_matches_export_neutral() {
    let dir = TempDirGuard::new("color");
    let photo = dir.path("frame.png");
    write_test_png(&photo, 64, 36);
    let spec = export_spec();
    let ref_rgba = render_rgba(base_sequence(&photo));

    let fields: [ColorFieldSetter; 7] = [
        ("exposure", |c, v| c.exposure = v),
        ("contrast", |c, v| c.contrast = v),
        ("highlights", |c, v| c.highlights = v),
        ("shadows", |c, v| c.shadows = v),
        ("saturation", |c, v| c.saturation = v),
        ("temperature", |c, v| c.temperature = v),
        ("tint", |c, v| c.tint = v),
    ];
    let bad_values = [
        ("nan", f64::NAN),
        ("pos_inf", f64::INFINITY),
        ("neg_inf", f64::NEG_INFINITY),
    ];

    let mut checked = 0usize;
    let mut failed = 0usize;

    for (field_name, setter) in fields {
        for (val_name, bad_val) in bad_values {
            checked += 1;
            let mut seq = base_sequence(&photo);
            let mut adj = neutral_adj();
            setter(&mut adj.color_adjustment, bad_val);
            seq.adjustment_clips.push(adj);

            let plan = TimelineRenderPlan::from_sequence(&seq, &spec).expect("export plan builds");
            let export_ok = !contains_non_finite_token(&plan.filter_complex)
                && !plan.filter_complex.contains(",eq=")
                && !plan.filter_complex.contains(",colorbalance=");

            let rgba = render_rgba(seq);
            let preview_ok = rgba == ref_rgba;

            if !export_ok || !preview_ok {
                failed += 1;
                eprintln!(
                    "COLOR_MISMATCH field={field_name} val={val_name} export_ok={export_ok} preview_ok={preview_ok}"
                );
            }
        }
    }

    eprintln!("ISSUE_1124_METRICS color_guard: {failed}/{checked}");
    assert_eq!(failed, 0, "adjustment color non-finite mismatches detected");
}

#[test]
fn scenario_3_adjustment_effects_non_finite_disable_safely() {
    let dir = TempDirGuard::new("effects");
    let photo = dir.path("frame.png");
    write_test_png(&photo, 64, 36);
    let spec = export_spec();
    let ref_rgba = render_rgba(base_sequence(&photo));

    let effects: [AdjustmentFieldSetter; 5] = [
        ("gaussian_blur_sigma", |a, v| a.gaussian_blur_sigma = v),
        ("light_leak_intensity", |a, v| a.light_leak_intensity = v),
        ("rgb_glitch_px", |a, v| a.rgb_glitch_px = v),
        ("vignette_intensity", |a, v| a.vignette_intensity = v),
        ("flash_intensity", |a, v| {
            a.flash_intensity = v;
            a.flash_color_hex = Some("#ff8844".to_string());
        }),
    ];
    let bad_values = [
        ("nan", f64::NAN),
        ("pos_inf", f64::INFINITY),
        ("neg_inf", f64::NEG_INFINITY),
    ];

    let mut checked = 0usize;
    let mut failed = 0usize;

    for (name, setter) in effects {
        for (val_name, bad_val) in bad_values {
            checked += 1;
            let mut seq = base_sequence(&photo);
            let mut adj = neutral_adj();
            setter(&mut adj, bad_val);
            seq.adjustment_clips.push(adj);

            let plan = TimelineRenderPlan::from_sequence(&seq, &spec).expect("export plan builds");
            let export_ok = !contains_non_finite_token(&plan.filter_complex)
                && !plan.filter_complex.contains(",gblur=")
                && !plan.filter_complex.contains(",eq=")
                && !plan.filter_complex.contains(",colorbalance=")
                && !plan.filter_complex.contains(",rgbashift=")
                && !plan.filter_complex.contains(",vignette=");

            let rgba = render_rgba(seq);
            let preview_ok = rgba == ref_rgba;

            if !export_ok || !preview_ok {
                failed += 1;
                eprintln!(
                    "EFFECT_MISMATCH effect={name} val={val_name} export_ok={export_ok} preview_ok={preview_ok}"
                );
            }
        }
    }

    eprintln!("ISSUE_1124_METRICS effect_guard: {failed}/{checked}");
    assert_eq!(
        failed, 0,
        "adjustment effect non-finite mismatches detected"
    );
}

#[test]
fn scenario_4_normal_finite_adjustment_clip_baseline_is_bit_identical() {
    let dir = TempDirGuard::new("baseline");
    let photo = dir.path("frame.png");
    write_test_png(&photo, 64, 36);
    let spec = export_spec();

    let mut seq = base_sequence(&photo);
    let mut adj = neutral_adj();
    adj.zoom = 1.25;
    adj.color_adjustment = ClipColorAdjustment {
        exposure: 0.35,
        contrast: 0.2,
        highlights: -0.1,
        shadows: 0.15,
        saturation: 0.12,
        temperature: 0.25,
        tint: -0.1,
    };
    adj.gaussian_blur_sigma = 1.5;
    adj.light_leak_intensity = 0.25;
    adj.light_leak_color_hex = Some("#ffb347".to_string());
    adj.rgb_glitch_px = 4.0;
    adj.vignette_intensity = 0.35;
    adj.flash_intensity = 0.2;
    adj.flash_color_hex = Some("#ffeecc".to_string());
    seq.adjustment_clips.push(adj);

    let plan = TimelineRenderPlan::from_sequence(&seq, &spec).expect("baseline export plan");
    let plan_hash = fnv1a_bytes(plan.filter_complex.as_bytes());
    let rgba = render_rgba(seq);
    let rgba_hash = fnv1a_bytes(&rgba);

    eprintln!("ISSUE_1124_BASELINE plan_hash=0x{plan_hash:016x} rgba_hash=0x{rgba_hash:016x}");
    assert!(!contains_non_finite_token(&plan.filter_complex));
    assert_eq!(rgba.len(), 64 * 36 * 4);
    // 変更前（origin/main）の同一入力に対する書き出し計画・確認再生画素のハッシュと完全一致を確認
    assert_eq!(
        plan_hash, 0x7044_e264_1f85_4001,
        "通常の有限な調整クリップの書き出し計画が変更前と一致していません"
    );
    assert_eq!(
        rgba_hash, 0x1d70_afad_a709_142a,
        "通常の有限な調整クリップの確認再生画素が変更前と一致していません"
    );
}
