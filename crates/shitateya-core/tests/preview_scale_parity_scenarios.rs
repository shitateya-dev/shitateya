//! 利用者シナリオ: 縮小プレビュー表示でも影・ぼかし・縁取りの太さが書き出しと一致する（Issue #72）。
//!
//! Photo と Timeline の両方で、フル解像度（書き出し／原寸）で描画した結果を
//! プレビューサイズへ縮小した参照画像と、最初から縮小プレビュー解像度で直接描画した結果を比べ、
//! 影・ぼかし・縁取り・角丸が 4 倍に肥大化せず同じ割合（PSNR >= 28 dB、太さ比 1:1）で
//! 描かれることを検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::imageops::{self, FilterType};
use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::{
    CanvasSpec, LayerEffectEntry, LayerEffectKind, LayerKind, LayerTransform, ShapeKind,
    ShapeLayerSpec, TextAlign, TextLayerSpec,
};
use shitateya_core::features::render::domain::ImageExportFormat;
use shitateya_core::features::timeline::domain::{
    ClipColorAdjustment, ClipFitMode, ClipPlacementMode, ClipTransform, EffectKind, EffectSpec,
    TimelineClip,
};

static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempWorkspace {
    root: PathBuf,
}

impl TempWorkspace {
    fn new(label: &str) -> Self {
        let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_preview_scale_{label}_{}_{}",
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

/// RGB チャネルの PSNR (dB)。完全一致時は `f64::INFINITY`。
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

fn write_solid_card_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    let img = RgbaImage::from_pixel(width, height, Rgba(rgba));
    img.save_with_format(path, ImageFormat::Png)
        .expect("write card png");
}

fn write_checker_photo_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    for (x, y, px) in img.enumerate_pixels_mut() {
        let tile = ((x / 90) + (y / 90)) % 2 == 0;
        let r = if tile { 56 } else { 196 };
        let g = if tile { 118 } else { 92 };
        let b = if tile { 182 } else { 64 };
        *px = Rgba([r, g, b, 255]);
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("write checker photo png");
}

/// Photo: 1080x1080 キャンバスに DropShadow (offset 24px, blur 20px)、GaussianBlur (16px)、
/// StrokeBorder (16px)、RoundedMask (40px) を付けた作品を max_edge=270 (1/4 縮小) でプレビューしたとき、
/// フル書き出しを 270x270 に縮小した画像と PSNR >= 28 dB で一致し、縁取り・影の太さも 1:1 になる。
#[test]
fn photo_reduced_preview_matches_exported_effects_and_thickness() {
    let ws = TempWorkspace::new("photo_1080");
    let app = ShitateyaApp::new();

    let created = app
        .create_project(
            "Photo Preview Scale Parity".to_string(),
            CanvasSpec {
                width: 1080,
                height: 1080,
                fps: 30,
                background_hex: "#eef2f6".to_string(),
            },
            "gui",
        )
        .expect("create photo project");
    let project_id = created.document.id;

    let card_path = ws.path("card.png");
    write_solid_card_png(&card_path, 540, 540, [0xe0, 0x5a, 0x47, 255]);
    let snapshot = app
        .add_layer(
            &project_id,
            "Framed Card".to_string(),
            LayerKind::Image,
            Some(card_path.to_string_lossy().to_string()),
            "gui",
        )
        .expect("add card layer");
    let card_layer_id = snapshot
        .document
        .layers
        .last()
        .expect("card layer")
        .id
        .clone();

    app.add_layer_effect(
        &project_id,
        &card_layer_id,
        LayerEffectEntry {
            id: "card_round".to_string(),
            enabled: true,
            effect: LayerEffectKind::RoundedMask {
                corner_radius: 40.0,
            },
        },
        "gui",
    )
    .expect("add rounded mask");
    app.add_layer_effect(
        &project_id,
        &card_layer_id,
        LayerEffectEntry {
            id: "card_border".to_string(),
            enabled: true,
            effect: LayerEffectKind::Stroke {
                width: 16.0,
                color_hex: "#1d4ed8".to_string(),
                opacity: 1.0,
            },
        },
        "gui",
    )
    .expect("add stroke border");
    app.add_layer_effect(
        &project_id,
        &card_layer_id,
        LayerEffectEntry {
            id: "card_shadow".to_string(),
            enabled: true,
            effect: LayerEffectKind::DropShadow {
                offset_x: 24.0,
                offset_y: 24.0,
                blur_radius: 20.0,
                color_hex: "#000000".to_string(),
                opacity: 0.75,
            },
        },
        "gui",
    )
    .expect("add drop shadow");

    let blur_badge_path = ws.path("blur_badge.png");
    write_solid_card_png(&blur_badge_path, 240, 240, [0x0d, 0x94, 0x88, 255]);
    let snapshot = app
        .add_layer(
            &project_id,
            "Blurred Badge".to_string(),
            LayerKind::Image,
            Some(blur_badge_path.to_string_lossy().to_string()),
            "gui",
        )
        .expect("add blur badge layer");
    let blur_layer_id = snapshot
        .document
        .layers
        .last()
        .expect("blur layer")
        .id
        .clone();
    app.set_layer_transform(
        &project_id,
        &blur_layer_id,
        LayerTransform {
            offset_x: -260.0,
            offset_y: -260.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotation_deg: 0.0,
            flip_x: false,
            flip_y: false,
        },
        "gui",
    )
    .expect("position blur badge");
    app.add_layer_effect(
        &project_id,
        &blur_layer_id,
        LayerEffectEntry {
            id: "badge_blur".to_string(),
            enabled: true,
            effect: LayerEffectKind::Blur { radius: 16.0 },
        },
        "gui",
    )
    .expect("add gaussian blur");

    let export_path = ws.path("photo_export.png");
    app.export_project_image(
        &project_id,
        export_path.to_str().expect("export path"),
        ImageExportFormat::Png,
    )
    .expect("export full photo");
    let full_export = decode_png(&fs::read(&export_path).expect("read exported png"));
    assert_eq!(full_export.dimensions(), (1080, 1080));

    // 1/4 縮小プレビュー（270x270）とフル書き出しの縮小参照を比較
    let preview_270 = decode_png(
        &app.render_project_preview_bounded(&project_id, 270)
            .expect("render 270px preview")
            .bytes,
    );
    assert_eq!(preview_270.dimensions(), (270, 270));

    let ref_270 = imageops::resize(&full_export, 270, 270, FilterType::Triangle);
    let psnr = rgb_psnr(&preview_270, &ref_270);
    assert!(
        psnr >= 28.0,
        "Photo 1/4 縮小プレビューと書き出し縮小の PSNR が基準未満: {psnr:.2} dB (期待 >= 28.0 dB)"
    );

    // カード上辺中央（x = 135）の青い縁取りの太さを計測: 16px * 0.25 = 4px（4倍の 16px になっていない）
    let count_blue_border_rows = |img: &RgbaImage| -> usize {
        (60..110)
            .filter(|&y| {
                let p = img.get_pixel(135, y).0;
                p[2] > p[0].saturating_add(40) && p[2] > 140
            })
            .count()
    };
    let preview_border_px = count_blue_border_rows(&preview_270);
    let ref_border_px = count_blue_border_rows(&ref_270);
    assert!(
        (3..=6).contains(&preview_border_px)
            && preview_border_px.abs_diff(ref_border_px) <= 1,
        "縁取りの太さが縮小比どおりに揃っていること: preview={preview_border_px}px, ref={ref_border_px}px"
    );

    // カード下端より下の影領域（x = 135, y = 203..265）で暗くなった行数が 4 倍肥大していないこと
    let bg_luma = (0xee_u32 + 0xf2 + 0xf6) / 3;
    let count_shadow_rows = |img: &RgbaImage| -> usize {
        (203..265)
            .filter(|&y| {
                let p = img.get_pixel(135, y).0;
                let luma = (u32::from(p[0]) + u32::from(p[1]) + u32::from(p[2])) / 3;
                luma + 12 < bg_luma
            })
            .count()
    };
    let preview_shadow_rows = count_shadow_rows(&preview_270);
    let ref_shadow_rows = count_shadow_rows(&ref_270);
    assert!(
        preview_shadow_rows >= 4 && preview_shadow_rows.abs_diff(ref_shadow_rows) <= 3,
        "影の広がりが縮小比どおりに揃っていること: preview={preview_shadow_rows}px, ref={ref_shadow_rows}px"
    );
}

/// Photo 縦長作品（Issue #72 クローズ条件）: 影・ぼかし・縁取りを付けた文字と図形を
/// 縮小プレビュー表示しても、書き出し画像を同サイズに縮めたものと一致する。
#[test]
fn photo_portrait_text_and_shape_effects_match_export_at_reduced_preview() {
    let ws = TempWorkspace::new("photo_portrait");
    let app = ShitateyaApp::new();

    let created = app
        .create_project(
            "Portrait Text & Shape Effects".to_string(),
            CanvasSpec {
                width: 720,
                height: 1280,
                fps: 30,
                background_hex: "#d8dee9".to_string(),
            },
            "gui",
        )
        .expect("create portrait photo project");
    let project_id = created.document.id;

    let shape_snap = app
        .add_shape_layer(
            &project_id,
            "Card Shape".to_string(),
            ShapeLayerSpec {
                kind: ShapeKind::RoundedRect,
                fill_hex: Some("#f59e0b".to_string()),
                stroke_hex: Some("#1e293b".to_string()),
                stroke_width: 12.0,
                corner_radius: 28.0,
                width_px: None,
                height_px: None,
            },
            "gui",
        )
        .expect("add shape layer");
    let shape_id = shape_snap.document.layers.last().expect("shape").id.clone();
    app.set_layer_transform(
        &project_id,
        &shape_id,
        LayerTransform {
            offset_x: 0.0,
            offset_y: 220.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotation_deg: 0.0,
            flip_x: false,
            flip_y: false,
        },
        "gui",
    )
    .expect("move shape");
    app.add_layer_effect(
        &project_id,
        &shape_id,
        LayerEffectEntry {
            id: "shape_blur".to_string(),
            enabled: true,
            effect: LayerEffectKind::Blur { radius: 12.0 },
        },
        "gui",
    )
    .expect("add shape blur");

    let text_snap = app
        .add_text_layer(
            &project_id,
            "Title".to_string(),
            TextLayerSpec {
                text: "SALE".to_string(),
                font_family: "DejaVu Sans".to_string(),
                font_size: 140.0,
                color_hex: "#ffffff".to_string(),
                align: TextAlign::Center,
                line_height: 1.2,
                outline_color_hex: Some("#111827".to_string()),
                outline_width: 8.0,
            },
            "gui",
        )
        .expect("add text layer");
    let text_id = text_snap.document.layers.last().expect("text").id.clone();
    app.set_layer_transform(
        &project_id,
        &text_id,
        LayerTransform {
            offset_x: 0.0,
            offset_y: -220.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotation_deg: 0.0,
            flip_x: false,
            flip_y: false,
        },
        "gui",
    )
    .expect("move text");
    app.add_layer_effect(
        &project_id,
        &text_id,
        LayerEffectEntry {
            id: "text_shadow".to_string(),
            enabled: true,
            effect: LayerEffectKind::DropShadow {
                offset_x: 20.0,
                offset_y: 20.0,
                blur_radius: 16.0,
                color_hex: "#000000".to_string(),
                opacity: 0.7,
            },
        },
        "gui",
    )
    .expect("add text shadow");

    let export_path = ws.path("portrait_export.png");
    app.export_project_image(
        &project_id,
        export_path.to_str().expect("export path"),
        ImageExportFormat::Png,
    )
    .expect("export portrait");
    let full_export = decode_png(&fs::read(&export_path).expect("read portrait export"));

    // 原寸プレビュー（scale == 1.0）は書き出しと 100% ピクセル一致（回帰ゼロ）
    let full_preview = decode_png(
        &app.render_project_preview(&project_id)
            .expect("render full portrait preview")
            .bytes,
    );
    assert_eq!(
        full_preview, full_export,
        "原寸プレビューは書き出し結果と完全に同一でなければならない"
    );

    // 1/4 縮小プレビュー（180x320）
    let preview = decode_png(
        &app.render_project_preview_bounded(&project_id, 320)
            .expect("render portrait bounded preview")
            .bytes,
    );
    assert_eq!(preview.dimensions(), (180, 320));
    let reference = imageops::resize(&full_export, 180, 320, FilterType::Triangle);

    let psnr = rgb_psnr(&preview, &reference);
    assert!(
        psnr >= 28.0,
        "Photo 縦長（文字+影+縁取り・図形+ぼかし）1/4 縮小プレビュー PSNR 不足: {psnr:.2} dB (期待 >= 28.0 dB)"
    );
}

/// Timeline: 1080x1920 クリップに Border (20px) + GaussianBlur (12px) + DropShadow (offset 24px)
/// を適用し、`render_timeline_frame(..., Some(270))` とフル解像度 `render_timeline_frame(..., None)`
/// を 270x480 へ縮小した参照画像を比較。PSNR >= 28 dB、枠線太さ 1:1、原寸指定時は完全一致を確認。
#[test]
fn timeline_reduced_preview_matches_full_resolution_effects() {
    let ws = TempWorkspace::new("timeline_1080x1920");
    let app = ShitateyaApp::new();

    let created = app
        .create_project(
            "Timeline Preview Scale Parity".to_string(),
            CanvasSpec {
                width: 1080,
                height: 1920,
                fps: 30,
                background_hex: "#181c24".to_string(),
            },
            "gui",
        )
        .expect("create timeline project");
    let project_id = created.document.id;

    let clip_img = ws.path("photo_clip.png");
    write_checker_photo_png(&clip_img, 1080, 1920);

    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "clip_fx".to_string(),
            name: "Framed & Blurred Clip".to_string(),
            source_path: clip_img.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 2_000,
            source_in_ms: 0,
            transform: ClipTransform {
                zoom: 0.65,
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
                    intensity: 12.0,
                    color_hex: None,
                    secondary: None,
                },
                EffectSpec {
                    id: "fx_border".to_string(),
                    kind: EffectKind::Border,
                    enabled: true,
                    intensity: 20.0,
                    color_hex: Some("#ffffff".to_string()),
                    secondary: None,
                },
                EffectSpec {
                    id: "fx_shadow".to_string(),
                    kind: EffectKind::DropShadow,
                    enabled: true,
                    intensity: 0.8,
                    color_hex: None,
                    secondary: Some(24.0),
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
    .expect("add clip with border, blur, and drop shadow");

    let full_frame = app
        .render_timeline_frame(&project_id, 500, None)
        .expect("render full timeline frame");
    let full_img = decode_png(&full_frame.bytes);
    assert_eq!(full_img.dimensions(), (1080, 1920));

    // 原寸 max_width (1080) は None と完全に同一（scale == 1.0 回帰ゼロ）
    let explicit_full = decode_png(
        &app.render_timeline_frame(&project_id, 500, Some(1080))
            .expect("render explicit full timeline frame")
            .bytes,
    );
    assert_eq!(
        explicit_full, full_img,
        "原寸指定のタイムラインプレビューは None 指定と完全に同一でなければならない"
    );

    // 1/4 縮小プレビュー（270x480）
    let preview_frame = app
        .render_timeline_frame(&project_id, 500, Some(270))
        .expect("render 270px timeline preview");
    let preview_img = decode_png(&preview_frame.bytes);
    assert_eq!(preview_img.dimensions(), (270, 480));

    let ref_img = imageops::resize(&full_img, 270, 480, FilterType::Triangle);
    let psnr = rgb_psnr(&preview_img, &ref_img);
    assert!(
        psnr >= 28.0,
        "Timeline 1/4 縮小プレビューとフル解像度縮小の PSNR が基準未満: {psnr:.2} dB (期待 >= 28.0 dB)"
    );

    // クリップ上辺中央（x = 135）の白い枠線（#ffffff）の厚みを計測: 20px * 0.25 = 5px（20px に肥大していない）
    // Triangle 縮小フィルタの境界アンチエイリアスを含めて中点輝度 180 以上で幅を測る。
    let count_white_top_border = |img: &RgbaImage| -> usize {
        (60..120)
            .filter(|&y| {
                let p = img.get_pixel(135, y).0;
                p[0] > 180 && p[1] > 180 && p[2] > 180
            })
            .count()
    };
    let preview_border_px = count_white_top_border(&preview_img);
    let ref_border_px = count_white_top_border(&ref_img);
    assert!(
        (4..=6).contains(&preview_border_px)
            && preview_border_px.abs_diff(ref_border_px) <= 1,
        "Timeline 枠線の太さが縮小比どおりに揃っていること: preview={preview_border_px}px, ref={ref_border_px}px"
    );
}
