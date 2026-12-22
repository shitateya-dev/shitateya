//! 利用者シナリオ: Photo の文字レイヤーと Timeline の字幕で、同じ書体名（および未導入の書体名）が
//! まったく同じ実体フォント・同じ代替書体に解決され、一致した字形で描かれる（Issue #112）。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::{CanvasSpec, TextAlign, TextLayerSpec};
use shitateya_core::features::render::domain::ImageExportFormat;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, SubtitleAnimation,
    SubtitleCue, SubtitlePosition, SubtitleStyle, TimelineClip, VideoExportSpec,
};
use shitateya_core::shared::font_catalog::FontCatalog;

const CANVAS_SIZE: u32 = 1080;
const FONT_SIZE: u32 = 96;
const BG_HEX: &str = "#202838";
const BG_RGBA: [u8; 4] = [0x20, 0x28, 0x38, 0xff];
const SAMPLE_TEXT: &str = "今夜ABC";

static SEQ: AtomicU32 = AtomicU32::new(1);

struct Workspace {
    root: PathBuf,
}

impl Workspace {
    fn new(label: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "shitateya_unified_font_{label}_{}_{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("workspace created");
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

fn render_photo_png(app: &ShitateyaApp, ws: &Workspace, tag: &str, font_family: &str) -> RgbaImage {
    let pid = app
        .create_project(
            format!("Photo_{tag}"),
            CanvasSpec {
                width: CANVAS_SIZE,
                height: CANVAS_SIZE,
                fps: 30,
                background_hex: BG_HEX.to_string(),
            },
            "gui",
        )
        .expect("photo project created")
        .document
        .id;
    app.add_text_layer(
        &pid,
        "見出し".to_string(),
        TextLayerSpec {
            text: SAMPLE_TEXT.to_string(),
            font_family: font_family.to_string(),
            font_size: f64::from(FONT_SIZE),
            color_hex: "#ffffff".to_string(),
            align: TextAlign::Center,
            line_height: 1.2,
            outline_color_hex: None,
            outline_width: 0.0,
        },
        "gui",
    )
    .expect("text layer added");
    let png_path = ws.path(&format!("photo_{tag}.png"));
    app.export_project_image(
        &pid,
        png_path.to_str().expect("utf8 path"),
        ImageExportFormat::Png,
    )
    .expect("photo png exported");
    image::open(&png_path)
        .expect("photo png decodes")
        .to_rgba8()
}

fn render_timeline_preview(
    app: &ShitateyaApp,
    ws: &Workspace,
    tag: &str,
    font_family: &str,
) -> (String, RgbaImage) {
    let bg_path = ws.path(&format!("tl_bg_{tag}.png"));
    RgbaImage::from_pixel(CANVAS_SIZE, CANVAS_SIZE, Rgba(BG_RGBA))
        .save_with_format(&bg_path, ImageFormat::Png)
        .expect("timeline bg saved");

    let pid = app
        .create_project(
            format!("Timeline_{tag}"),
            CanvasSpec {
                width: CANVAS_SIZE,
                height: CANVAS_SIZE,
                fps: 30,
                background_hex: BG_HEX.to_string(),
            },
            "gui",
        )
        .expect("timeline project created")
        .document
        .id;
    app.add_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "bg".to_string(),
            name: "背景".to_string(),
            source_path: bg_path.to_string_lossy().into_owned(),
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
        },
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("bg clip added");
    app.upsert_subtitle_cue(
        &pid,
        "sub_1",
        SubtitleCue {
            id: "s1".to_string(),
            start_ms: 0,
            end_ms: 2_000,
            text: SAMPLE_TEXT.to_string(),
            style: SubtitleStyle {
                font_family: font_family.to_string(),
                font_size: FONT_SIZE,
                font_weight: 400,
                color_hex: "#ffffff".to_string(),
                outline_color_hex: "#000000".to_string(),
                outline_width: 0.0,
                background_hex: "#000000".to_string(),
                background_opacity: 0.0,
                position: SubtitlePosition::Center,
                offset_x: 0.0,
                offset_y: 0.0,
                letter_spacing: 0.0,
                animation: SubtitleAnimation::None,
                typewriter_reveal_ms: None,
            },
            karaoke: None,
        },
        "gui",
    )
    .expect("subtitle cue upserted");

    let frame = app
        .render_timeline_frame(&pid, 1_000, None)
        .expect("timeline preview rendered");
    let image = image::load_from_memory(&frame.bytes)
        .expect("timeline preview decodes")
        .to_rgba8();
    (pid, image)
}

fn export_timeline_video_frame(
    app: &ShitateyaApp,
    pid: &str,
    ws: &Workspace,
    tag: &str,
) -> Option<RgbaImage> {
    let ffmpeg_check = Command::new("ffmpeg").arg("-version").output().ok()?;
    if !ffmpeg_check.status.success() {
        return None;
    }
    let mp4_path = ws.path(&format!("timeline_{tag}.mp4"));
    let outcome = app
        .export_video(
            pid,
            &VideoExportSpec {
                output_path: mp4_path.to_string_lossy().into_owned(),
                width: CANVAS_SIZE,
                height: CANVAS_SIZE,
                fps: 30,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: true,
            },
        )
        .expect("timeline video exported");
    assert!(outcome.executed_ffmpeg && outcome.subtitles_burned_in);

    let out = Command::new("ffmpeg")
        .args(["-hide_banner", "-loglevel", "error", "-ss", "1.000", "-i"])
        .arg(&mp4_path)
        .args(["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"])
        .output()
        .expect("ffmpeg extract frame");
    assert!(
        out.status.success(),
        "書き出した動画からフレームを取り出せない"
    );
    Some(RgbaImage::from_raw(CANVAS_SIZE, CANVAS_SIZE, out.stdout).expect("raw frame dimensions"))
}

struct CroppedGlyphMask {
    width: u32,
    height: u32,
    bits: Vec<bool>,
    count: usize,
}

fn extract_glyph_mask(img: &RgbaImage) -> CroppedGlyphMask {
    let (w, h) = img.dimensions();
    let is_ink = |px: &Rgba<u8>| {
        // Brightness well above dark background #202838
        u16::from(px.0[0]) + u16::from(px.0[1]) + u16::from(px.0[2]) > 380
    };
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (w, h, 0u32, 0u32);
    let mut found = false;
    for (x, y, px) in img.enumerate_pixels() {
        if is_ink(px) {
            found = true;
            min_x = min_x.min(x);
            min_y = min_y.min(y);
            max_x = max_x.max(x);
            max_y = max_y.max(y);
        }
    }
    assert!(found, "描画された文字の画素が見つからない");
    let cw = max_x - min_x + 1;
    let ch = max_y - min_y + 1;
    let mut bits = vec![false; (cw * ch) as usize];
    let mut count = 0usize;
    for y in 0..ch {
        for x in 0..cw {
            if is_ink(img.get_pixel(min_x + x, min_y + y)) {
                bits[(y * cw + x) as usize] = true;
                count += 1;
            }
        }
    }
    CroppedGlyphMask {
        width: cw,
        height: ch,
        bits,
        count,
    }
}

/// Computes the best 2px-tolerant bidirectional overlap between two cropped glyph masks over small
/// integer alignment shifts, accounting for minor subpixel hinting/kerning differences between
/// `ab_glyph` (Photo) and `harfrust`/`resvg` (Timeline).
fn best_aligned_glyph_overlap(a: &CroppedGlyphMask, b: &CroppedGlyphMask) -> f64 {
    let mut best = 0.0_f64;
    for dy in -4i32..=4 {
        for dx in -4i32..=4 {
            let score = tolerant_shifted_overlap(a, b, dx, dy, 2);
            if score > best {
                best = score;
            }
        }
    }
    best
}

fn tolerant_shifted_overlap(
    a: &CroppedGlyphMask,
    b: &CroppedGlyphMask,
    dx: i32,
    dy: i32,
    radius: i32,
) -> f64 {
    let has_near = |m: &CroppedGlyphMask, x: i32, y: i32| {
        for oy in -radius..=radius {
            let ny = y + oy;
            if ny < 0 || ny >= m.height as i32 {
                continue;
            }
            for ox in -radius..=radius {
                let nx = x + ox;
                if nx < 0 || nx >= m.width as i32 {
                    continue;
                }
                if m.bits[(ny as u32 * m.width + nx as u32) as usize] {
                    return true;
                }
            }
        }
        false
    };

    let mut hit = 0usize;
    let mut total = 0usize;

    for y in 0..a.height {
        for x in 0..a.width {
            if a.bits[(y * a.width + x) as usize] {
                total += 1;
                if has_near(b, x as i32 + dx, y as i32 + dy) {
                    hit += 1;
                }
            }
        }
    }
    for y in 0..b.height {
        for x in 0..b.width {
            if b.bits[(y * b.width + x) as usize] {
                total += 1;
                if has_near(a, x as i32 - dx, y as i32 - dy) {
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

fn assert_photo_and_timeline_match_glyphs(photo: &RgbaImage, timeline: &RgbaImage, label: &str) {
    let pm = extract_glyph_mask(photo);
    let tm = extract_glyph_mask(timeline);
    assert!(
        pm.count > 1_000,
        "{label}: Photo に十分な文字画素が無い ({})",
        pm.count
    );
    assert!(
        tm.count > 1_000,
        "{label}: Timeline に十分な文字画素が無い ({})",
        tm.count
    );

    let w_ratio = f64::from(pm.width) / f64::from(tm.width.max(1));
    let h_ratio = f64::from(pm.height) / f64::from(tm.height.max(1));
    assert!(
        (0.92..=1.08).contains(&w_ratio) && (0.92..=1.08).contains(&h_ratio),
        "{label}: Photo と Timeline で文字の外接寸法が大きく異なる \
         (Photo={}x{}, Timeline={}x{}, ratio={w_ratio:.3}x{h_ratio:.3})",
        pm.width,
        pm.height,
        tm.width,
        tm.height
    );

    let overlap = best_aligned_glyph_overlap(&pm, &tm);
    assert!(
        overlap >= 0.90,
        "{label}: Photo と Timeline で同じ書体の字形が一致していない \
         (overlap={overlap:.3}, Photo={}x{}, Timeline={}x{})",
        pm.width,
        pm.height,
        tm.width,
        tm.height
    );
}

#[test]
fn scenario_1_installed_family_resolves_identically_and_matches_glyphs_across_photo_and_timeline() {
    let ws = Workspace::new("installed");
    let app = ShitateyaApp::new();

    // Discover the concrete system sans-serif family, then verify both generic ("sans-serif"),
    // preset alias ("Noto Sans JP"), concrete installed family, and bold weight matching.
    let sans_photo = app
        .resolve_photo_text_font("sans-serif", Some(SAMPLE_TEXT))
        .expect("Photo resolves sans-serif");
    let sans_timeline = app
        .resolve_subtitle_font("sans-serif", Some(SAMPLE_TEXT))
        .expect("Timeline resolves sans-serif");
    assert_eq!(
        sans_photo, sans_timeline,
        "sans-serif の解決結果が Photo と Timeline で完全に一致すること"
    );
    assert!(
        !sans_photo.fell_back,
        "sans-serif は標準群として解決されること"
    );
    assert!(
        sans_photo
            .resolved_path
            .as_deref()
            .is_some_and(Path::is_file),
        "実在するフォントファイルパスへ解決されること: {:?}",
        sans_photo.resolved_path
    );
    assert!(
        sans_photo.missing_glyphs.is_empty(),
        "日本語＋ASCII 文字の欠落グリフが無いこと: {:?}",
        sans_photo.missing_glyphs
    );

    // Explicit concrete installed family name + "Noto Sans JP" alias + Bold weight suffix
    let concrete_family = sans_photo.resolved_family.clone();
    let bold_request = format!("{concrete_family} Bold");
    for requested in [
        concrete_family.as_str(),
        "Noto Sans JP",
        bold_request.as_str(),
    ] {
        let p = app
            .resolve_photo_text_font(requested, Some(SAMPLE_TEXT))
            .unwrap_or_else(|e| panic!("Photo failed for '{requested}': {e}"));
        let t = app
            .resolve_subtitle_font(requested, Some(SAMPLE_TEXT))
            .unwrap_or_else(|e| panic!("Timeline failed for '{requested}': {e}"));
        assert_eq!(
            p, t,
            "書体 '{requested}' の解決結果（family/path/index/weight/fell_back/missing_glyphs）が Photo と Timeline で一致すること"
        );
    }

    // Concrete family rendered through full Photo PNG export + PSD export + Timeline preview & MP4
    let photo_png = render_photo_png(&app, &ws, "concrete", &concrete_family);
    let (tl_pid, tl_preview) = render_timeline_preview(&app, &ws, "concrete", &concrete_family);
    assert_photo_and_timeline_match_glyphs(&photo_png, &tl_preview, &concrete_family);

    // Bold weight suffix must resolve to the same weight & render matching bold glyphs in both
    let bold_res = app
        .resolve_photo_text_font(&bold_request, Some(SAMPLE_TEXT))
        .expect("bold font resolves");
    if bold_res.resolved_weight > sans_photo.resolved_weight {
        let photo_bold = render_photo_png(&app, &ws, "concrete_bold", &bold_request);
        let (_, tl_bold) = render_timeline_preview(&app, &ws, "concrete_bold", &bold_request);
        assert_photo_and_timeline_match_glyphs(&photo_bold, &tl_bold, &bold_request);
    }

    if let Some(tl_video_frame) = export_timeline_video_frame(&app, &tl_pid, &ws, "concrete") {
        assert_photo_and_timeline_match_glyphs(
            &photo_png,
            &tl_video_frame,
            "Photo PNG vs Timeline MP4",
        );
    }

    // Verify Photo PSD export also succeeds cleanly with the unified resolver
    let psd_pid = app
        .create_project(
            "Photo_PSD".to_string(),
            CanvasSpec {
                width: CANVAS_SIZE,
                height: CANVAS_SIZE,
                fps: 30,
                background_hex: BG_HEX.to_string(),
            },
            "gui",
        )
        .expect("psd project")
        .document
        .id;
    app.add_text_layer(
        &psd_pid,
        "見出し".to_string(),
        TextLayerSpec {
            text: SAMPLE_TEXT.to_string(),
            font_family: concrete_family.clone(),
            font_size: f64::from(FONT_SIZE),
            color_hex: "#ffffff".to_string(),
            align: TextAlign::Center,
            line_height: 1.2,
            outline_color_hex: None,
            outline_width: 0.0,
        },
        "gui",
    )
    .expect("psd text layer");
    let psd_path = ws.path("photo_concrete.psd");
    app.export_project_psd(&psd_pid, psd_path.to_str().expect("utf8"))
        .expect("PSD export succeeds");
    assert!(psd_path.is_file(), "PSD ファイルが書き出されていること");
}

#[test]
fn scenario_2_nonexistent_font_falls_back_to_identical_face_and_glyphs_in_photo_and_timeline() {
    let ws = Workspace::new("missing");
    let app = ShitateyaApp::new();
    let missing_name = "NonExistentShitateyaFont999";

    let photo_res = app
        .resolve_photo_text_font(missing_name, Some(SAMPLE_TEXT))
        .expect("Photo fallback resolves");
    let tl_res = app
        .resolve_subtitle_font(missing_name, Some(SAMPLE_TEXT))
        .expect("Timeline fallback resolves");
    let sans_res = app
        .resolve_photo_text_font("sans-serif", Some(SAMPLE_TEXT))
        .expect("sans-serif resolves");

    assert!(
        photo_res.fell_back,
        "未導入書体では Photo が fell_back=true を返すこと"
    );
    assert!(
        tl_res.fell_back,
        "未導入書体では Timeline が fell_back=true を返すこと"
    );
    assert_eq!(
        photo_res, tl_res,
        "未導入書体 '{missing_name}' のフォールバック結果が Photo と Timeline で完全に一致すること"
    );
    assert_eq!(
        photo_res.resolved_family, sans_res.resolved_family,
        "未導入書体は sans-serif と同じ代替書体へフォールバックすること"
    );
    assert_eq!(
        photo_res.resolved_path, sans_res.resolved_path,
        "未導入書体は sans-serif と同じフォントファイルへフォールバックすること"
    );

    // Nonexistent serif-hinted name must also fall back to the exact same serif face in both
    let missing_serif = "NonExistentShitateyaMincho999";
    let p_serif_fb = app
        .resolve_photo_text_font(missing_serif, Some(SAMPLE_TEXT))
        .expect("Photo serif fallback");
    let t_serif_fb = app
        .resolve_subtitle_font(missing_serif, Some(SAMPLE_TEXT))
        .expect("Timeline serif fallback");
    let serif_res = app
        .resolve_photo_text_font("serif", Some(SAMPLE_TEXT))
        .expect("serif resolves");
    assert!(p_serif_fb.fell_back && t_serif_fb.fell_back);
    assert_eq!(p_serif_fb, t_serif_fb);
    assert_eq!(p_serif_fb.resolved_family, serif_res.resolved_family);
    assert_eq!(p_serif_fb.resolved_path, serif_res.resolved_path);

    // Pixel-level parity: missing font matches sans-serif in each renderer, and Photo matches Timeline
    let photo_missing = render_photo_png(&app, &ws, "missing", missing_name);
    let photo_sans = render_photo_png(&app, &ws, "sans", "sans-serif");
    assert_eq!(
        photo_missing.as_raw(),
        photo_sans.as_raw(),
        "Photo で未導入書体を指定した画像は sans-serif と画素単位で一致すること"
    );

    let (_, tl_missing) = render_timeline_preview(&app, &ws, "missing", missing_name);
    let (_, tl_sans) = render_timeline_preview(&app, &ws, "sans", "sans-serif");
    assert_eq!(
        tl_missing.as_raw(),
        tl_sans.as_raw(),
        "Timeline で未導入書体を指定した字幕は sans-serif と画素単位で一致すること"
    );

    assert_photo_and_timeline_match_glyphs(
        &photo_missing,
        &tl_missing,
        "未導入書体フォールバック（Photo vs Timeline）",
    );
}

#[test]
fn scenario_3_serif_vs_sans_serif_and_monospace_resolve_consistently_across_photo_and_timeline() {
    let ws = Workspace::new("generic_styles");
    let app = ShitateyaApp::new();

    for generic in ["serif", "sans-serif", "monospace", "明朝", "ゴシック"] {
        let p = app
            .resolve_photo_text_font(generic, Some(SAMPLE_TEXT))
            .unwrap_or_else(|e| panic!("Photo failed for '{generic}': {e}"));
        let t = app
            .resolve_subtitle_font(generic, Some(SAMPLE_TEXT))
            .unwrap_or_else(|e| panic!("Timeline failed for '{generic}': {e}"));
        assert_eq!(
            p, t,
            "総称 '{generic}' が Photo と Timeline で完全に同じ書体・ファイルへ解決されること"
        );
        assert!(
            !p.fell_back,
            "総称 '{generic}' は対応する標準書体群から解決されること（resolved={}）",
            p.resolved_family
        );
    }

    let serif_res = app
        .resolve_photo_text_font("serif", Some(SAMPLE_TEXT))
        .expect("serif");
    let sans_res = app
        .resolve_photo_text_font("sans-serif", Some(SAMPLE_TEXT))
        .expect("sans-serif");
    assert_ne!(
        serif_res.resolved_family, sans_res.resolved_family,
        "serif と sans-serif が別々の書体ファミリーへ解決されること"
    );
    assert_ne!(
        (&serif_res.resolved_path, serif_res.resolved_face_index),
        (&sans_res.resolved_path, sans_res.resolved_face_index),
        "serif と sans-serif が別々のフォント実体へ解決されること"
    );

    let photo_serif = render_photo_png(&app, &ws, "serif", "serif");
    let photo_sans = render_photo_png(&app, &ws, "sans", "sans-serif");
    let (_, tl_serif) = render_timeline_preview(&app, &ws, "serif", "serif");
    let (_, tl_sans) = render_timeline_preview(&app, &ws, "sans", "sans-serif");

    assert_photo_and_timeline_match_glyphs(&photo_serif, &tl_serif, "serif (Photo vs Timeline)");
    assert_photo_and_timeline_match_glyphs(&photo_sans, &tl_sans, "sans-serif (Photo vs Timeline)");

    // Cross-family shapes (serif vs sans-serif) must be visually distinct in both renderers
    let photo_serif_mask = extract_glyph_mask(&photo_serif);
    let photo_sans_mask = extract_glyph_mask(&photo_sans);
    let tl_serif_mask = extract_glyph_mask(&tl_serif);
    let tl_sans_mask = extract_glyph_mask(&tl_sans);

    let photo_cross = best_aligned_glyph_overlap(&photo_serif_mask, &photo_sans_mask);
    let tl_cross = best_aligned_glyph_overlap(&tl_serif_mask, &tl_sans_mask);
    let serif_parity = best_aligned_glyph_overlap(&photo_serif_mask, &tl_serif_mask);
    let sans_parity = best_aligned_glyph_overlap(&photo_sans_mask, &tl_sans_mask);

    assert!(
        serif_parity > photo_cross && sans_parity > photo_cross,
        "同一書体（Photo↔Timeline）の一致率（serif={serif_parity:.3}, sans={sans_parity:.3}）が \
         異書体（serif↔sans={photo_cross:.3}）より高いこと"
    );
    assert!(
        serif_parity > tl_cross && sans_parity > tl_cross,
        "Timeline 内の異書体（serif↔sans={tl_cross:.3}）より同一書体の Photo↔Timeline 一致率が高いこと"
    );

    // Issue #110 groundwork: missing_glyphs reports unmapped Plane-16 PUA characters consistently
    let catalog = FontCatalog::shared().expect("shared catalog");
    let unmapped_char = '\u{100000}';
    let probe_text = format!("{SAMPLE_TEXT}{unmapped_char}");
    let p_missing = app
        .resolve_photo_text_font("sans-serif", Some(&probe_text))
        .expect("p probe");
    let t_missing = app
        .resolve_subtitle_font("sans-serif", Some(&probe_text))
        .expect("t probe");
    let c_missing = catalog
        .resolve("sans-serif", Some(&probe_text))
        .expect("catalog probe");
    assert_eq!(p_missing, t_missing);
    assert_eq!(p_missing, c_missing);
    assert_eq!(
        p_missing.missing_glyphs,
        vec![unmapped_char],
        "どの書体にも含まれない文字が missing_glyphs に正確に報告されること"
    );
}
