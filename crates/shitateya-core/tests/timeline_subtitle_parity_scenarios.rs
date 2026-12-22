//! 利用者シナリオ: 確認したとおりの字幕を、縦長でも横長でも書き出す（Issue #62）。
//!
//! 正本: `docs/system/scenarios/timeline-subtitle-preview-export-parity.md`
//!
//! 縦型動画にテロップを入れる人が、確認用の静止画（`render_timeline_frame`）で決めた字幕を
//! MP4 に書き出し、同じ時刻のコマを見比べる経過を一本でたどる。端末に `rsvg-convert`・
//! Python・pango などの道具が無い状態を作るため、このテストは `PATH` を `ffmpeg` / `ffprobe`
//! だけのフォルダへ差し替えて実行する（テストバイナリを分け、他のシナリオへ影響させない）。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use image::RgbaImage;
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, SubtitleAnimation,
    SubtitleCue, SubtitlePosition, SubtitleStyle, TimelineClip, VideoExportSpec,
};

const BG_RGB: [u8; 3] = [0x33, 0x66, 0x99];
const TWO_LINE_TEXT: &str = "今夜の主役は、\nあなた。";
const LONG_TEXT: &str = "みんなで笑った、そんな毎日が宝物。HAPPY BIRTHDAY TO YOU";

#[test]
fn scenario_subtitles_look_the_same_in_preview_and_export_on_portrait_and_landscape() {
    let work_dir =
        std::env::temp_dir().join(format!("shitateya_subtitle_parity_{}", std::process::id()));
    let _ = fs::remove_dir_all(&work_dir);
    fs::create_dir_all(&work_dir).expect("work dir");
    let ffmpeg = isolate_path_to_ffmpeg_only(&work_dir);

    // 1. 1080×1920 の作品に、背景の映像を置く
    let bg_portrait = make_solid_png(&ffmpeg, &work_dir, "bg_portrait.png", 1080, 1920);
    let app = ShitateyaApp::new();
    let portrait = create_project_with_background(&app, "縦長の字幕", 1080, 1920, &bg_portrait);

    // 2. 改行を含む明朝体の字幕と、3. 画面幅に収まらない長い字幕を入れる
    upsert_cue(
        &app,
        &portrait,
        two_line_serif_cue(SubtitleAnimation::None, -0.02),
    );
    upsert_cue(&app, &portrait, long_sans_cue());

    // 4. 確認して、1 つめを少し上へずらし、表示の動きをフェードに直す
    let first_look = render_preview(&app, &portrait, 2_000);
    assert!(
        text_mask(&first_look).count > 500,
        "確認用静止画に字幕が描かれていない（端末の道具に頼らず描けること）"
    );
    upsert_cue(
        &app,
        &portrait,
        two_line_serif_cue(SubtitleAnimation::Fade, -0.05),
    );
    let preview_two_line = render_preview(&app, &portrait, 2_000);
    let preview_long = render_preview(&app, &portrait, 6_000);
    let preview_fade_start = render_preview(&app, &portrait, 100);
    let preview_fade_end = render_preview(&app, &portrait, 3_900);
    let preview_switch = render_preview(&app, &portrait, 4_000);
    // 0.2 秒で現れきった後、0.3 秒の上昇がまだ続いている 30fps のコマ（4 秒 + 7 コマ）
    let preview_sliding = render_preview(&app, &portrait, 4_233);
    assert!(
        text_mask(&preview_two_line).bbox.1 < text_mask(&first_look).bbox.1,
        "上へずらした字幕が確認用静止画で上へ動いていない"
    );

    // 5. 書き出して、同じ時刻のコマを見比べる
    let portrait_mp4 = export(&app, &portrait, &work_dir, "portrait.mp4", 1080, 1920);
    let export_two_line = extract_frame(&ffmpeg, &portrait_mp4, 2.0, 1080, 1920);
    let export_long = extract_frame(&ffmpeg, &portrait_mp4, 6.0, 1080, 1920);
    let export_fade_start = extract_frame(&ffmpeg, &portrait_mp4, 0.1, 1080, 1920);
    let export_fade_end = extract_frame(&ffmpeg, &portrait_mp4, 3.9, 1080, 1920);
    let export_switch = extract_frame(&ffmpeg, &portrait_mp4, 4.0, 1080, 1920);
    let export_sliding = extract_frame(&ffmpeg, &portrait_mp4, 4.233, 1080, 1920);

    assert_same_subtitle(
        &preview_two_line,
        &export_two_line,
        "改行のある明朝体の字幕",
    );
    assert_same_subtitle(&preview_long, &export_long, "長い字幕");
    assert_same_subtitle(
        &preview_sliding,
        &export_sliding,
        "スライドの途中の長い字幕",
    );
    assert!(
        text_mask(&preview_sliding).bbox.1 > text_mask(&preview_long).bbox.1,
        "スライドの途中は、動き終わりより下にあること"
    );
    for (label, frame) in [
        ("確認用静止画", &preview_switch),
        ("書き出し", &export_switch),
    ] {
        assert_eq!(
            white_text_row_bands(frame),
            0,
            "{label}: 終了時刻ちょうど（4 秒）には前の字幕が出ないこと"
        );
    }
    assert_eq!(
        subtitle_track_default_flags(&portrait_mp4),
        Vec::<String>::new(),
        "焼き込み字幕と二重に表示されうる文字だけの字幕データを入れないこと"
    );

    let two_line_rows = white_text_row_bands(&export_two_line);
    assert_eq!(
        two_line_rows, 2,
        "改行した字幕は書き出しでも 2 行に分かれること（余計な文字で 1 行にならない）"
    );
    let long_mask = text_mask(&export_long);
    assert!(
        long_mask.bbox.0 > 1080 / 50 && long_mask.bbox.2 < 1080 - 1080 / 50,
        "長い字幕は画面の内側で折り返されること: bbox={:?}",
        long_mask.bbox
    );
    assert!(
        white_text_row_bands(&export_long) == 0 && yellow_text_row_bands(&export_long) >= 2,
        "長い字幕は複数行に折り返されること"
    );

    // 書体: 同じ文言をゴシック体にすると、確認用静止画の字形が変わる
    upsert_cue(&app, &portrait, {
        let mut cue = two_line_serif_cue(SubtitleAnimation::Fade, -0.05);
        cue.style.font_family = "Noto Sans CJK JP".to_string();
        cue
    });
    let preview_sans = render_preview(&app, &portrait, 2_000);
    let serif_vs_sans = mask_iou(&text_mask(&preview_two_line), &text_mask(&preview_sans));
    assert!(
        serif_vs_sans < 0.75,
        "明朝体とゴシック体が同じ字形で描かれている（書体の指定が効いていない）: IoU={serif_vs_sans:.3}"
    );
    // 端末に無い書体を指定しても、字幕は消えずに日本語のゴシック体で描かれる
    upsert_cue(&app, &portrait, {
        let mut cue = two_line_serif_cue(SubtitleAnimation::Fade, -0.05);
        cue.style.font_family = "この端末に無い書体".to_string();
        cue
    });
    let preview_missing_font = render_preview(&app, &portrait, 2_000);
    let missing_vs_sans = mask_iou(&text_mask(&preview_missing_font), &text_mask(&preview_sans));
    assert!(
        missing_vs_sans > 0.9,
        "端末に無い書体の字幕が日本語のゴシック体で描かれていない: IoU={missing_vs_sans:.3}"
    );
    upsert_cue(
        &app,
        &portrait,
        two_line_serif_cue(SubtitleAnimation::Fade, -0.05),
    );

    // 表示の動き: フェードの出始めは薄く、確認用静止画と書き出しで同じ薄さ
    let fade_preview = mean_white_text_luma(&preview_fade_start, &text_mask(&preview_two_line));
    let fade_export = mean_white_text_luma(&export_fade_start, &text_mask(&preview_two_line));
    let full_preview = mean_white_text_luma(&preview_two_line, &text_mask(&preview_two_line));
    assert!(
        fade_preview + 30.0 < full_preview,
        "フェードの出始めが途中より薄くなっていない: start={fade_preview:.1} mid={full_preview:.1}"
    );
    assert!(
        (fade_preview - fade_export).abs() < 25.0,
        "フェードの薄さが確認用静止画と書き出しで違う: preview={fade_preview:.1} export={fade_export:.1}"
    );
    let out_preview = mean_white_text_luma(&preview_fade_end, &text_mask(&preview_two_line));
    let out_export = mean_white_text_luma(&export_fade_end, &text_mask(&preview_two_line));
    assert!(
        out_preview + 30.0 < full_preview && (out_preview - out_export).abs() < 25.0,
        "フェードの消え際が薄くならない、または確認用静止画と書き出しで違う: preview={out_preview:.1} export={out_export:.1} mid={full_preview:.1}"
    );

    // 6. 同じ字幕を横長・4K縦長にも入れて、文字の高さを見比べる
    let bg_landscape = make_solid_png(&ffmpeg, &work_dir, "bg_landscape.png", 1920, 1080);
    let landscape = create_project_with_background(&app, "横長の字幕", 1920, 1080, &bg_landscape);
    upsert_cue(
        &app,
        &landscape,
        two_line_serif_cue(SubtitleAnimation::None, -0.05),
    );
    let landscape_preview = render_preview(&app, &landscape, 2_000);
    let landscape_mp4 = export(&app, &landscape, &work_dir, "landscape.mp4", 1920, 1080);
    let landscape_export = extract_frame(&ffmpeg, &landscape_mp4, 2.0, 1920, 1080);
    assert_same_subtitle(&landscape_preview, &landscape_export, "横長の字幕");

    let bg_4k = make_solid_png(&ffmpeg, &work_dir, "bg_4k.png", 2160, 3840);
    let portrait_4k = create_project_with_background(&app, "4K縦長の字幕", 2160, 3840, &bg_4k);
    upsert_cue(
        &app,
        &portrait_4k,
        two_line_serif_cue(SubtitleAnimation::None, -0.05),
    );
    let preview_4k = render_preview(&app, &portrait_4k, 2_000);

    let bg_small = make_solid_png(&ffmpeg, &work_dir, "bg_small.png", 720, 1280);
    let portrait_small =
        create_project_with_background(&app, "小さい縦長の字幕", 720, 1280, &bg_small);
    upsert_cue(
        &app,
        &portrait_small,
        two_line_serif_cue(SubtitleAnimation::None, -0.05),
    );
    let preview_small = render_preview(&app, &portrait_small, 2_000);

    let first_line = f64::from(first_white_band_height(&preview_two_line));
    assert!(
        (0.7 * 48.0..=1.05 * 48.0).contains(&first_line),
        "1080×1920 で大きさ 48 の 1 行の字の高さが 48px 前後でない: {first_line}px"
    );
    let h_portrait = f64::from(text_mask(&preview_two_line).height());
    let h_small = f64::from(text_mask(&preview_small).height());
    assert!(
        (h_small / h_portrait - 2.0 / 3.0).abs() < 0.05,
        "720×1280 では 1080×1920 の 2/3 の高さになること: 小={h_small} 縦={h_portrait}"
    );
    let h_landscape = f64::from(text_mask(&landscape_preview).height());
    let h_4k = f64::from(text_mask(&preview_4k).height());
    assert!(
        (h_portrait / h_landscape - 1.0).abs() < 0.04,
        "同じ大きさの指定が縦長と横長で同じ文字の高さにならない: 縦={h_portrait} 横={h_landscape}"
    );
    assert!(
        (h_4k / h_portrait - 2.0).abs() < 0.08,
        "2160×3840 では 1080×1920 の 2 倍の高さになること: 4K={h_4k} 縦={h_portrait}"
    );

    // 7. 保存して開き直し、もう一度書き出しても同じ字幕になる
    let sht = work_dir.join("subtitle_parity.sht");
    app.save_project_to_path(&portrait, sht.to_str().expect("utf8"))
        .expect("save .sht");
    let reopened_app = ShitateyaApp::new();
    let reopened = reopened_app
        .open_project_from_path(sht.to_str().expect("utf8"), "gui")
        .expect("reopen .sht")
        .document
        .id;
    let reopened_mp4 = export(
        &reopened_app,
        &reopened,
        &work_dir,
        "reopened.mp4",
        1080,
        1920,
    );
    let reopened_two_line = extract_frame(&ffmpeg, &reopened_mp4, 2.0, 1080, 1920);
    assert_same_subtitle(
        &preview_two_line,
        &reopened_two_line,
        "開き直した作品の字幕",
    );

    let _ = fs::remove_dir_all(&work_dir);
}

fn two_line_serif_cue(animation: SubtitleAnimation, offset_y: f64) -> SubtitleCue {
    SubtitleCue {
        id: "s1".to_string(),
        start_ms: 0,
        end_ms: 4_000,
        text: TWO_LINE_TEXT.to_string(),
        style: SubtitleStyle {
            font_family: "Noto Serif CJK JP".to_string(),
            font_size: 48,
            color_hex: "#ffffff".to_string(),
            outline_color_hex: "#000000".to_string(),
            outline_width: 3.0,
            background_hex: "#000000".to_string(),
            background_opacity: 0.55,
            position: SubtitlePosition::Bottom,
            offset_y,
            animation,
            ..SubtitleStyle::default()
        },
        karaoke: None,
    }
}

fn long_sans_cue() -> SubtitleCue {
    SubtitleCue {
        id: "s2".to_string(),
        start_ms: 4_000,
        end_ms: 8_000,
        text: LONG_TEXT.to_string(),
        style: SubtitleStyle {
            font_family: "Noto Sans CJK JP".to_string(),
            font_size: 64,
            color_hex: "#ffd447".to_string(),
            outline_color_hex: "#101218".to_string(),
            outline_width: 3.0,
            background_hex: "#141824".to_string(),
            background_opacity: 0.85,
            position: SubtitlePosition::Center,
            animation: SubtitleAnimation::SlideUp,
            ..SubtitleStyle::default()
        },
        karaoke: None,
    }
}

/// `PATH` を `ffmpeg` / `ffprobe` へのリンクだけを置いたフォルダに差し替え、
/// 以降の自前の呼び出しに使う `ffmpeg` の絶対パスを返す。
fn isolate_path_to_ffmpeg_only(work_dir: &Path) -> PathBuf {
    let which = |name: &str| -> PathBuf {
        let out = Command::new("sh")
            .args(["-c", &format!("command -v {name}")])
            .output()
            .expect("run sh");
        let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
        assert!(
            !path.is_empty(),
            "このシナリオは {name} を必要とする（CI では apt で導入する）"
        );
        PathBuf::from(path)
    };
    let ffmpeg = which("ffmpeg");
    let ffprobe = which("ffprobe");
    let bin_dir = work_dir.join("bin_only_ffmpeg");
    fs::create_dir_all(&bin_dir).expect("bin dir");
    std::os::unix::fs::symlink(&ffmpeg, bin_dir.join("ffmpeg")).expect("link ffmpeg");
    std::os::unix::fs::symlink(&ffprobe, bin_dir.join("ffprobe")).expect("link ffprobe");
    // このテストバイナリはこの 1 本のテストだけを持つため、PATH の差し替えは他へ漏れない。
    std::env::set_var("PATH", &bin_dir);
    ffmpeg
}

fn make_solid_png(ffmpeg: &Path, dir: &Path, name: &str, w: u32, h: u32) -> PathBuf {
    let path = dir.join(name);
    let status = Command::new(ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            &format!(
                "color=c=0x{:02x}{:02x}{:02x}:s={w}x{h}",
                BG_RGB[0], BG_RGB[1], BG_RGB[2]
            ),
            "-frames:v",
            "1",
        ])
        .arg(&path)
        .status()
        .expect("ffmpeg solid png");
    assert!(status.success(), "背景画像を作れなかった");
    path
}

fn create_project_with_background(
    app: &ShitateyaApp,
    name: &str,
    width: u32,
    height: u32,
    background: &Path,
) -> String {
    let created = app
        .create_project(
            name.to_string(),
            CanvasSpec {
                width,
                height,
                fps: 30,
                background_hex: "#000000".to_string(),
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
            source_path: background.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 8_000,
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
    .expect("background clip added");
    pid
}

fn upsert_cue(app: &ShitateyaApp, project_id: &str, cue: SubtitleCue) {
    app.upsert_subtitle_cue(project_id, "sub_1", cue, "gui")
        .expect("subtitle cue upserted");
}

fn render_preview(app: &ShitateyaApp, project_id: &str, time_ms: u32) -> RgbaImage {
    let frame = app
        .render_timeline_frame(project_id, time_ms, None)
        .expect("preview frame rendered");
    image::load_from_memory(&frame.bytes)
        .expect("preview frame decodes")
        .to_rgba8()
}

fn export(
    app: &ShitateyaApp,
    project_id: &str,
    dir: &Path,
    name: &str,
    width: u32,
    height: u32,
) -> PathBuf {
    let path = dir.join(name);
    let outcome = app
        .export_video(
            project_id,
            &VideoExportSpec {
                output_path: path.to_string_lossy().to_string(),
                width,
                height,
                fps: 30,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: true,
            },
        )
        .expect("video exported");
    assert!(outcome.executed_ffmpeg && outcome.subtitles_burned_in);
    path
}

fn extract_frame(ffmpeg: &Path, mp4: &Path, sec: f64, w: u32, h: u32) -> RgbaImage {
    let out = Command::new(ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{sec:.3}"),
            "-i",
        ])
        .arg(mp4)
        .args(["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"])
        .output()
        .expect("ffmpeg extract frame");
    assert!(out.status.success(), "書き出した動画からコマを取り出せない");
    RgbaImage::from_raw(w, h, out.stdout).expect("frame size matches")
}

/// 背景色から大きく離れた画素（文字・縁取り・背景帯）の集合と、その外接矩形。
struct TextMask {
    width: u32,
    bits: Vec<bool>,
    count: usize,
    /// (left, top, right, bottom)
    bbox: (u32, u32, u32, u32),
}

impl TextMask {
    fn height(&self) -> u32 {
        self.bbox.3.saturating_sub(self.bbox.1)
    }
}

fn is_text_fill(px: &image::Rgba<u8>) -> bool {
    // 白文字（#ffffff）か黄色文字（#ffd447）の塗り。背景帯・縁取り・背景色は含まない。
    let [r, g, b, _] = px.0;
    (r > 200 && g > 200 && b > 200) || (r > 200 && g > 170 && b < 140)
}

fn text_mask(img: &RgbaImage) -> TextMask {
    let (w, h) = img.dimensions();
    let mut bits = vec![false; (w * h) as usize];
    let mut count = 0;
    let (mut l, mut t, mut r, mut b) = (w, h, 0, 0);
    for (x, y, px) in img.enumerate_pixels() {
        if is_text_fill(px) {
            bits[(y * w + x) as usize] = true;
            count += 1;
            l = l.min(x);
            t = t.min(y);
            r = r.max(x);
            b = b.max(y);
        }
    }
    TextMask {
        width: w,
        bits,
        count,
        bbox: (l, t, r, b),
    }
}

fn mask_iou(a: &TextMask, b: &TextMask) -> f64 {
    assert_eq!(a.width, b.width);
    let (mut inter, mut union) = (0usize, 0usize);
    for (x, y) in a.bits.iter().zip(b.bits.iter()) {
        if *x && *y {
            inter += 1;
        }
        if *x || *y {
            union += 1;
        }
    }
    if union == 0 {
        return 0.0;
    }
    inter as f64 / union as f64
}

/// 1 画素の圧縮誤差を許すため、片方の文字画素の周囲 2px に相手の文字画素があれば一致とみなす。
fn tolerant_overlap(a: &TextMask, b: &TextMask) -> f64 {
    let w = a.width as i64;
    let h = (a.bits.len() as i64) / w;
    let near = |m: &TextMask, x: i64, y: i64| {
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
        for (i, on) in src.bits.iter().enumerate() {
            if *on {
                total += 1;
                if near(dst, i as i64 % w, i as i64 / w) {
                    hit += 1;
                }
            }
        }
    }
    if total == 0 {
        return 0.0;
    }
    hit as f64 / total as f64
}

fn assert_same_subtitle(preview: &RgbaImage, exported: &RgbaImage, label: &str) {
    let p = text_mask(preview);
    let e = text_mask(exported);
    assert!(p.count > 500, "{label}: 確認用静止画に字幕が無い");
    assert!(e.count > 500, "{label}: 書き出しに字幕が無い");
    let overlap = tolerant_overlap(&p, &e);
    assert!(
        overlap > 0.93,
        "{label}: 確認用静止画と書き出しで字幕の文字が一致しない（一致率 {overlap:.3}、確認 bbox={:?}、書き出し bbox={:?}）",
        p.bbox,
        e.bbox
    );
}

fn count_row_bands(img: &RgbaImage, pred: impl Fn(&image::Rgba<u8>) -> bool) -> usize {
    let (w, h) = img.dimensions();
    let mut bands = 0;
    let mut gap = usize::MAX;
    for y in 0..h {
        let hits = (0..w).filter(|x| pred(img.get_pixel(*x, y))).count();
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

fn first_white_band_height(img: &RgbaImage) -> u32 {
    let (w, h) = img.dimensions();
    let is_white = |px: &image::Rgba<u8>| px.0[0] > 200 && px.0[1] > 200 && px.0[2] > 200;
    let rows: Vec<bool> = (0..h)
        .map(|y| (0..w).filter(|x| is_white(img.get_pixel(*x, y))).count() >= 3)
        .collect();
    let start = rows.iter().position(|on| *on).unwrap_or(0);
    let len = rows[start..].iter().take_while(|on| **on).count();
    len as u32
}

fn subtitle_track_default_flags(mp4: &Path) -> Vec<String> {
    let out = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "s",
            "-show_entries",
            "stream_disposition=default",
            "-of",
            "csv=p=0",
        ])
        .arg(mp4)
        .output()
        .expect("ffprobe subtitle disposition");
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect()
}

fn white_text_row_bands(img: &RgbaImage) -> usize {
    count_row_bands(img, |px| px.0[0] > 200 && px.0[1] > 200 && px.0[2] > 200)
}

fn yellow_text_row_bands(img: &RgbaImage) -> usize {
    count_row_bands(img, |px| px.0[0] > 200 && px.0[1] > 170 && px.0[2] < 140)
}

/// 完全に表示された字幕の白文字の位置で、画素の明るさの平均をとる。
fn mean_white_text_luma(img: &RgbaImage, full_text: &TextMask) -> f64 {
    let mut sum = 0.0;
    let mut n = 0.0_f64;
    for (i, on) in full_text.bits.iter().enumerate() {
        if *on {
            let x = (i as u32) % full_text.width;
            let y = (i as u32) / full_text.width;
            let px = img.get_pixel(x, y).0;
            sum += 0.299 * f64::from(px[0]) + 0.587 * f64::from(px[1]) + 0.114 * f64::from(px[2]);
            n += 1.0;
        }
    }
    sum / n.max(1.0)
}
