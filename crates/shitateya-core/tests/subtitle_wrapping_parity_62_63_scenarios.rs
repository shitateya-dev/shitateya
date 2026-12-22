//! 利用者シナリオ: 縦長(1080×1920)と横長(1920×1080)の字幕一致、日英禁則折り返し、
//! および文字の太さ(font_weight)・字間(letter_spacing)の実描画検証（Issues #62 & #63）。

use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    build_subtitle_overlay_svg, estimate_line_width_px, is_line_end_prohibited,
    is_line_start_prohibited, wrap_subtitle_lines, AudioMixPreset, ClipColorAdjustment,
    ClipPlacementMode, ClipTransform, SubtitleAnimation, SubtitleCue, SubtitlePosition,
    SubtitleStyle, TimelineClip, VideoExportSpec, DEFAULT_SUBTITLE_FONT_WEIGHT,
};

const BG_RGBA: [u8; 4] = [0x24, 0x3b, 0x55, 0xff];

static SEQ: AtomicU32 = AtomicU32::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(tag: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "shitateya_sub_62_63_{tag}_{}_{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("temp dir created");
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

fn create_solid_project(
    app: &ShitateyaApp,
    dir: &TempDir,
    name: &str,
    width: u32,
    height: u32,
) -> String {
    let bg_path = dir.path(&format!("bg_{width}x{height}.png"));
    RgbaImage::from_pixel(width, height, Rgba(BG_RGBA))
        .save_with_format(&bg_path, ImageFormat::Png)
        .expect("bg png saved");

    let created = app
        .create_project(
            name.to_string(),
            CanvasSpec {
                width,
                height,
                fps: 30,
                background_hex: "#243b55".to_string(),
            },
            "gui",
        )
        .expect("project created");
    let pid = created.document.id;
    app.add_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "bg".to_string(),
            name: "背景".to_string(),
            source_path: bg_path.to_string_lossy().into_owned(),
            start_ms: 0,
            duration_ms: 4_000,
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
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("bg clip added");
    pid
}

fn render_preview(app: &ShitateyaApp, pid: &str, time_ms: u32) -> RgbaImage {
    let frame = app
        .render_timeline_frame(pid, time_ms, None)
        .expect("preview frame rendered");
    image::load_from_memory(&frame.bytes)
        .expect("preview PNG decodes")
        .to_rgba8()
}

fn export_and_extract_frame(
    app: &ShitateyaApp,
    pid: &str,
    dir: &TempDir,
    mp4_name: &str,
    width: u32,
    height: u32,
    sec: f64,
) -> RgbaImage {
    let mp4_path = dir.path(mp4_name);
    let outcome = app
        .export_video(
            pid,
            &VideoExportSpec {
                output_path: mp4_path.to_string_lossy().into_owned(),
                width,
                height,
                fps: 30,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: true,
            },
        )
        .expect("video exported");
    assert!(
        outcome.executed_ffmpeg && outcome.subtitles_burned_in,
        "書き出しが FFmpeg で字幕を焼き込んで完了すること"
    );

    let out = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{sec:.3}"),
            "-i",
        ])
        .arg(&mp4_path)
        .args(["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"])
        .output()
        .expect("ffmpeg extract frame");
    assert!(
        out.status.success(),
        "書き出し MP4 から指定時刻フレームを抽出できること"
    );
    RgbaImage::from_raw(width, height, out.stdout).expect("extracted frame size matches")
}

struct WhiteInkStats {
    width: u32,
    bits: Vec<bool>,
    count: usize,
    bbox: (u32, u32, u32, u32),
}

impl WhiteInkStats {
    fn bbox_width(&self) -> u32 {
        if self.count == 0 {
            0
        } else {
            self.bbox.2 - self.bbox.0 + 1
        }
    }

    fn bbox_height(&self) -> u32 {
        if self.count == 0 {
            0
        } else {
            self.bbox.3 - self.bbox.1 + 1
        }
    }
}

fn is_white_ink(px: &Rgba<u8>) -> bool {
    px.0[0] > 200 && px.0[1] > 200 && px.0[2] > 200
}

fn measure_white_ink(img: &RgbaImage) -> WhiteInkStats {
    let (w, h) = img.dimensions();
    let mut bits = vec![false; (w * h) as usize];
    let mut count = 0usize;
    let (mut l, mut t, mut r, mut b) = (w, h, 0u32, 0u32);
    for (x, y, px) in img.enumerate_pixels() {
        if is_white_ink(px) {
            bits[(y * w + x) as usize] = true;
            count += 1;
            l = l.min(x);
            t = t.min(y);
            r = r.max(x);
            b = b.max(y);
        }
    }
    WhiteInkStats {
        width: w,
        bits,
        count,
        bbox: (l, t, r, b),
    }
}

fn count_white_text_rows(img: &RgbaImage) -> usize {
    let (w, h) = img.dimensions();
    let mut bands = 0usize;
    let mut gap = usize::MAX;
    for y in 0..h {
        let hits = (0..w)
            .filter(|&x| is_white_ink(img.get_pixel(x, y)))
            .count();
        if hits >= 3 {
            if gap > 6 {
                bands += 1;
            }
            gap = 0;
        } else if gap != usize::MAX {
            gap += 1;
        }
    }
    bands
}

fn mask_iou(a: &WhiteInkStats, b: &WhiteInkStats) -> f64 {
    assert_eq!(a.width, b.width);
    let (mut inter, mut union) = (0usize, 0usize);
    for (&x, &y) in a.bits.iter().zip(b.bits.iter()) {
        if x && y {
            inter += 1;
        }
        if x || y {
            union += 1;
        }
    }
    if union == 0 {
        0.0
    } else {
        inter as f64 / union as f64
    }
}

fn tolerant_overlap(a: &WhiteInkStats, b: &WhiteInkStats) -> f64 {
    let w = a.width as i64;
    let h = (a.bits.len() as i64) / w;
    let near = |m: &WhiteInkStats, x: i64, y: i64| {
        for dy in -2..=2 {
            for dx in -2..=2 {
                let (nx, ny) = (x + dx, y + dy);
                if nx >= 0 && ny >= 0 && nx < w && ny < h && m.bits[(ny * w + nx) as usize] {
                    return true;
                }
            }
        }
        false
    };
    let mut hit = 0usize;
    let mut total = 0usize;
    for (src, dst) in [(a, b), (b, a)] {
        for (i, &on) in src.bits.iter().enumerate() {
            if on {
                total += 1;
                if near(dst, i as i64 % w, i as i64 / w) {
                    hit += 1;
                }
            }
        }
    }
    if total == 0 {
        0.0
    } else {
        hit as f64 / total as f64
    }
}

fn count_dark_box_pixels(img: &RgbaImage) -> usize {
    // Background is #243b55 (R=36, G=59, B=85); semi-transparent black box lowers RGB clearly below background.
    img.pixels()
        .filter(|px| px.0[0] < 24 && px.0[1] < 38 && px.0[2] < 55)
        .count()
}

fn compute_psnr(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut sse = 0.0_f64;
    let mut samples = 0.0_f64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let diff = f64::from(pa.0[ch]) - f64::from(pb.0[ch]);
            sse += diff * diff;
            samples += 1.0;
        }
    }
    let mse = sse / samples.max(1.0);
    if mse <= 1e-9 {
        99.0
    } else {
        10.0 * (255.0_f64 * 255.0 / mse).log10()
    }
}

fn has_ffmpeg() -> bool {
    Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|o| o.status.success())
}

#[test]
fn scenario_1_vertical_and_horizontal_parity_newlines_fonts_and_box() {
    assert!(has_ffmpeg(), "このシナリオは ffmpeg を必要とする");
    let dir = TempDir::new("parity");
    let app = ShitateyaApp::new();

    let portrait = create_solid_project(&app, &dir, "縦長1080x1920", 1080, 1920);
    let landscape = create_solid_project(&app, &dir, "横長1920x1080", 1920, 1080);

    let mincho_cue = SubtitleCue {
        id: "sub_mincho".to_string(),
        start_ms: 0,
        end_ms: 4_000,
        text: "今夜の主役は、\nあなた。".to_string(),
        style: SubtitleStyle {
            font_family: "Noto Serif CJK JP".to_string(),
            font_size: 48,
            font_weight: 700,
            color_hex: "#ffffff".to_string(),
            outline_color_hex: "#000000".to_string(),
            outline_width: 2.0,
            background_hex: "#000000".to_string(),
            background_opacity: 0.65,
            position: SubtitlePosition::Bottom,
            offset_x: 0.0,
            offset_y: -0.04,
            letter_spacing: 0.0,
            animation: SubtitleAnimation::None,
            typewriter_reveal_ms: None,
        },
        karaoke: None,
    };

    // SVG must contain two clean <text> lines and zero escaped newline literals
    let svg = build_subtitle_overlay_svg(&mincho_cue, 1080, 1920);
    assert!(
        !svg.contains("\\n") && !svg.contains("\\N") && !svg.contains('\r'),
        "SVG にエスケープされた改行文字が混入しないこと"
    );

    app.upsert_subtitle_cue(&portrait, "sub_1", mincho_cue.clone(), "gui")
        .expect("portrait mincho cue");
    app.upsert_subtitle_cue(&landscape, "sub_1", mincho_cue.clone(), "gui")
        .expect("landscape mincho cue");

    let portrait_preview = render_preview(&app, &portrait, 1_500);
    let landscape_preview = render_preview(&app, &landscape, 1_500);
    let portrait_export =
        export_and_extract_frame(&app, &portrait, &dir, "portrait.mp4", 1080, 1920, 1.5);
    let landscape_export =
        export_and_extract_frame(&app, &landscape, &dir, "landscape.mp4", 1920, 1080, 1.5);

    let p_prev_ink = measure_white_ink(&portrait_preview);
    let l_prev_ink = measure_white_ink(&landscape_preview);
    let p_exp_ink = measure_white_ink(&portrait_export);
    let l_exp_ink = measure_white_ink(&landscape_export);

    // a) Same font_size produces identical physical pixel height on portrait vs landscape (±10%, never 1.8x)
    let height_ratio_preview =
        f64::from(p_prev_ink.bbox_height()) / f64::from(l_prev_ink.bbox_height().max(1));
    let height_ratio_export =
        f64::from(p_exp_ink.bbox_height()) / f64::from(l_exp_ink.bbox_height().max(1));
    assert!(
        (0.90..=1.10).contains(&height_ratio_preview),
        "縦長と横長で確認用静止画の文字高さが一致すること（1.8倍拡大バグ禁止）: portrait={} landscape={} ratio={height_ratio_preview:.3}",
        p_prev_ink.bbox_height(),
        l_prev_ink.bbox_height()
    );
    assert!(
        (0.90..=1.10).contains(&height_ratio_export),
        "縦長と横長で書き出し動画の文字高さが一致すること: portrait={} landscape={} ratio={height_ratio_export:.3}",
        p_exp_ink.bbox_height(),
        l_exp_ink.bbox_height()
    );

    // b) Exact newline parity: 2 crisp rows in both preview & export
    assert_eq!(count_white_text_rows(&portrait_preview), 2);
    assert_eq!(count_white_text_rows(&portrait_export), 2);
    assert_eq!(count_white_text_rows(&landscape_preview), 2);
    assert_eq!(count_white_text_rows(&landscape_export), 2);

    // c) Background box is drawn around the subtitle in both preview and export
    assert!(count_dark_box_pixels(&portrait_preview) > 5_000);
    assert!(count_dark_box_pixels(&portrait_export) > 5_000);

    // d) High preview-still vs exported-MP4 parity
    let p_overlap = tolerant_overlap(&p_prev_ink, &p_exp_ink);
    let l_overlap = tolerant_overlap(&l_prev_ink, &l_exp_ink);
    let p_psnr = compute_psnr(&portrait_preview, &portrait_export);
    let l_psnr = compute_psnr(&landscape_preview, &landscape_export);
    assert!(
        p_overlap > 0.93 && p_psnr > 34.0,
        "縦長の静止画と書き出し動画の一致度が高いこと: overlap={p_overlap:.3} psnr={p_psnr:.2}dB"
    );
    assert!(
        l_overlap > 0.93 && l_psnr > 34.0,
        "横長の静止画と書き出し動画の一致度が高いこと: overlap={l_overlap:.3} psnr={l_psnr:.2}dB"
    );

    // e) Mincho vs Gothic font family produces measurably distinct glyphs in preview AND export
    let mut gothic_cue = mincho_cue;
    gothic_cue.style.font_family = "Noto Sans CJK JP".to_string();
    app.upsert_subtitle_cue(&portrait, "sub_1", gothic_cue, "gui")
        .expect("portrait gothic cue");
    let gothic_preview = render_preview(&app, &portrait, 1_500);
    let gothic_export = export_and_extract_frame(
        &app,
        &portrait,
        &dir,
        "portrait_gothic.mp4",
        1080,
        1920,
        1.5,
    );

    let iou_prev = mask_iou(&p_prev_ink, &measure_white_ink(&gothic_preview));
    let iou_exp = mask_iou(&p_exp_ink, &measure_white_ink(&gothic_export));
    assert!(
        iou_prev < 0.78 && iou_exp < 0.78,
        "明朝体とゴシック体が確認用静止画・書き出し動画の両方で別字形になること: preview_iou={iou_prev:.3} export_iou={iou_exp:.3}"
    );
    println!(
        "[METRICS-1] portrait_h={} landscape_h={} height_ratio_prev={:.3} height_ratio_exp={:.3} portrait_overlap={:.3} portrait_psnr={:.2}dB landscape_overlap={:.3} landscape_psnr={:.2}dB mincho_vs_gothic_iou_prev={:.3} mincho_vs_gothic_iou_exp={:.3}",
        p_prev_ink.bbox_height(),
        l_prev_ink.bbox_height(),
        height_ratio_preview,
        height_ratio_export,
        p_overlap,
        p_psnr,
        l_overlap,
        l_psnr,
        iou_prev,
        iou_exp
    );
}

#[test]
fn scenario_2_japanese_english_kinsoku_wrapping_no_violations_or_word_splits() {
    let samples = [
        "みんなで笑った、そんな毎日が宝物。HAPPY BIRTHDAY TO YOU!",
        "動画編集の「新しい基準」を作るSHITATEYAは、DaVinciのような快適さを目指しています。",
        "（重要）「絶対にっ、ここで切らないでください！」HAPPYな体験をお届けします。",
        "今日は3.14倍の速度でSHITATEYAのタイムラインが動きます、本当にすごい！",
    ];

    for text in samples {
        for (font_size, letter_spacing, max_width) in [
            (64.0, 0.0, 928.8),
            (56.0, 0.0, 720.0),
            (48.0, 6.0, 780.0),
            (52.0, 0.0, 620.0),
        ] {
            let lines = wrap_subtitle_lines(text, font_size, letter_spacing, max_width);
            assert!(
                lines.len() >= 2,
                "長い字幕が複数行に折り返されること: text={text} lines={lines:?}"
            );

            for (idx, line) in lines.iter().enumerate() {
                let first = line.chars().next().expect("non-empty wrapped line");
                let last = line.chars().last().expect("non-empty wrapped line");
                if idx > 0 {
                    assert!(
                        !is_line_start_prohibited(first),
                        "行頭禁則違反: 行 {idx} の先頭が '{first}' になっている (lines={lines:?})"
                    );
                }
                if idx + 1 < lines.len() {
                    assert!(
                        !is_line_end_prohibited(last),
                        "行末禁則違反: 行 {idx} の末尾が '{last}' になっている (lines={lines:?})"
                    );
                }
            }

            // English words and numeric tokens present in the sample must remain intact on a single line.
            for intact_token in ["HAPPY", "BIRTHDAY", "SHITATEYA", "DaVinci", "3.14"] {
                if text.contains(intact_token) {
                    assert!(
                        lines.iter().any(|line| line.contains(intact_token)),
                        "英単語/数値 '{intact_token}' が行を跨いで途中分割されている: lines={lines:?}"
                    );
                }
            }
        }
    }

    // Positive letter_spacing increases measured width and causes equal-or-more wrapped lines.
    let tracking_sample = "日本語とHAPPYな英単語の混在テロップを字間ありで折り返す。";
    let tight_w = estimate_line_width_px(tracking_sample, 48.0, 0.0);
    let wide_w = estimate_line_width_px(tracking_sample, 48.0, 10.0);
    assert!(
        wide_w > tight_w + 150.0,
        "字間が幅見積もりに反映されること: tight={tight_w:.1} wide={wide_w:.1}"
    );
    let lines_tight = wrap_subtitle_lines(tracking_sample, 48.0, 0.0, 900.0);
    let lines_wide = wrap_subtitle_lines(tracking_sample, 48.0, 10.0, 900.0);
    assert!(
        lines_wide.len() >= lines_tight.len(),
        "字間を広げると折り返し行数が減らず適切に収まること: tight={lines_tight:?} wide={lines_wide:?}"
    );
}

#[test]
fn scenario_3_font_weight_and_letter_spacing_rendered_in_preview_and_export() {
    assert!(has_ffmpeg(), "このシナリオは ffmpeg を必要とする");
    let dir = TempDir::new("weight_tracking");
    let app = ShitateyaApp::new();
    let pid = create_solid_project(&app, &dir, "太さと字間の検証", 1080, 1920);

    let make_cue = |font_weight: u16, letter_spacing: f64| SubtitleCue {
        id: "style_probe".to_string(),
        start_ms: 0,
        end_ms: 4_000,
        text: "今夜HAPPY字幕".to_string(),
        style: SubtitleStyle {
            font_family: "Sans".to_string(),
            font_size: 64,
            font_weight,
            color_hex: "#ffffff".to_string(),
            outline_color_hex: "#000000".to_string(),
            outline_width: 0.0,
            background_hex: "#000000".to_string(),
            background_opacity: 0.0,
            position: SubtitlePosition::Center,
            offset_x: 0.0,
            offset_y: 0.0,
            letter_spacing,
            animation: SubtitleAnimation::None,
            typewriter_reveal_ms: None,
        },
        karaoke: None,
    };

    // 1. font_weight 400 vs 800
    app.upsert_subtitle_cue(&pid, "sub_1", make_cue(400, 0.0), "gui")
        .expect("weight 400");
    let prev_w400 = render_preview(&app, &pid, 1_500);
    let exp_w400 = export_and_extract_frame(&app, &pid, &dir, "w400.mp4", 1080, 1920, 1.5);

    app.upsert_subtitle_cue(&pid, "sub_1", make_cue(800, 0.0), "gui")
        .expect("weight 800");
    let prev_w800 = render_preview(&app, &pid, 1_500);
    let exp_w800 = export_and_extract_frame(&app, &pid, &dir, "w800.mp4", 1080, 1920, 1.5);

    let ink_prev_400 = measure_white_ink(&prev_w400);
    let ink_prev_800 = measure_white_ink(&prev_w800);
    let ink_exp_400 = measure_white_ink(&exp_w400);
    let ink_exp_800 = measure_white_ink(&exp_w800);

    assert!(
        ink_prev_800.count > (ink_prev_400.count * 108) / 100,
        "確認用静止画で font_weight=800 が 400 より太く描かれること: w400={}px w800={}px",
        ink_prev_400.count,
        ink_prev_800.count
    );
    assert!(
        ink_exp_800.count > (ink_exp_400.count * 108) / 100,
        "書き出し動画で font_weight=800 が 400 より太く描かれること: w400={}px w800={}px",
        ink_exp_400.count,
        ink_exp_800.count
    );

    // 2. letter_spacing 0 vs 8
    app.upsert_subtitle_cue(&pid, "sub_1", make_cue(700, 0.0), "gui")
        .expect("spacing 0");
    let prev_ls0 = render_preview(&app, &pid, 1_500);
    let exp_ls0 = export_and_extract_frame(&app, &pid, &dir, "ls0.mp4", 1080, 1920, 1.5);

    app.upsert_subtitle_cue(&pid, "sub_1", make_cue(700, 8.0), "gui")
        .expect("spacing 8");
    let prev_ls8 = render_preview(&app, &pid, 1_500);
    let exp_ls8 = export_and_extract_frame(&app, &pid, &dir, "ls8.mp4", 1080, 1920, 1.5);

    let ink_prev_ls0 = measure_white_ink(&prev_ls0);
    let ink_prev_ls8 = measure_white_ink(&prev_ls8);
    let ink_exp_ls0 = measure_white_ink(&exp_ls0);
    let ink_exp_ls8 = measure_white_ink(&exp_ls8);

    // "今夜HAPPY字幕" has 9 chars => 8 gaps * 8px = ~64px wider!
    assert!(
        ink_prev_ls8.bbox_width() >= ink_prev_ls0.bbox_width() + 40,
        "確認用静止画で letter_spacing=8 が横幅を広げること: ls0={}px ls8={}px",
        ink_prev_ls0.bbox_width(),
        ink_prev_ls8.bbox_width()
    );
    assert!(
        ink_exp_ls8.bbox_width() >= ink_exp_ls0.bbox_width() + 40,
        "書き出し動画で letter_spacing=8 が横幅を広げること: ls0={}px ls8={}px",
        ink_exp_ls0.bbox_width(),
        ink_exp_ls8.bbox_width()
    );
    assert!(
        tolerant_overlap(&ink_prev_ls8, &ink_exp_ls8) > 0.93,
        "字間変更後も確認用静止画と書き出し動画が一致すること"
    );
    println!(
        "[METRICS-3] weight400_prev_ink={} weight800_prev_ink={} weight400_exp_ink={} weight800_exp_ink={} ls0_prev_w={} ls8_prev_w={} ls0_exp_w={} ls8_exp_w={} ls8_overlap={:.3}",
        ink_prev_400.count,
        ink_prev_800.count,
        ink_exp_400.count,
        ink_exp_800.count,
        ink_prev_ls0.bbox_width(),
        ink_prev_ls8.bbox_width(),
        ink_exp_ls0.bbox_width(),
        ink_exp_ls8.bbox_width(),
        tolerant_overlap(&ink_prev_ls8, &ink_exp_ls8)
    );

    // 3. Save/reload persistence + legacy JSON backward compatibility
    let sht_path = dir.path("weight_tracking.sht");
    app.save_project_to_path(&pid, sht_path.to_str().expect("utf8"))
        .expect("save .sht");
    let reopened = ShitateyaApp::new();
    let reopened_id = reopened
        .open_project_from_path(sht_path.to_str().expect("utf8"), "gui")
        .expect("reopen .sht")
        .document
        .id;
    let tl = reopened.get_timeline(&reopened_id).expect("timeline");
    let saved_cue = tl
        .tracks
        .iter()
        .flat_map(|t| t.subtitle_cues.iter())
        .find(|c| c.id == "style_probe")
        .expect("saved cue present");
    assert_eq!(saved_cue.style.font_weight, 700);
    assert!((saved_cue.style.letter_spacing - 8.0).abs() < 1e-6);

    // Legacy SubtitleStyle JSON without font_weight or letter_spacing loads with defaults
    let legacy_json = r##"{
        "font_family": "Sans",
        "font_size": 42,
        "color_hex": "#ffffff",
        "outline_color_hex": "#000000",
        "outline_width": 2.0,
        "background_hex": "#000000",
        "background_opacity": 0.45,
        "position": "bottom",
        "offset_x": 0.0,
        "offset_y": 0.0,
        "animation": "none"
    }"##;
    let legacy_style: SubtitleStyle =
        serde_json::from_str(legacy_json).expect("legacy SubtitleStyle deserializes");
    assert_eq!(legacy_style.font_weight, DEFAULT_SUBTITLE_FONT_WEIGHT);
    assert!((legacy_style.letter_spacing - 0.0).abs() < 1e-9);
    assert!(legacy_style.validate().is_ok());
}
