//! 利用者シナリオ: Photo の文字・図形レイヤーを実際の文字・図形として仕上げて書き出す（Issue #54）
//!
//! 正本: docs/system/scenarios/photo-text-shape-rendering.md
//! 文字の検証には Noto Sans CJK JP と DejaVu Sans が端末に導入されている必要がある
//! （CI は fonts-noto-cjk / fonts-dejavu-core を導入する）。見つからなければ飛ばさず失敗する。

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

use image::imageops::FilterType;
use image::{ImageFormat, Rgba, RgbaImage};
use psd::Psd;
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::application::flows::LayerPatch;
use shitateya_core::features::project::domain::{
    CanvasSpec, LayerEffectEntry, LayerEffectKind, LayerKind, LayerTransform, ShapeKind,
    ShapeLayerSpec, TextAlign, TextLayerSpec,
};
use shitateya_core::features::render::domain::{
    compute_rgb_histogram_from_rgba8, ImageExportFormat,
};

/// The scenario's 1080x1920 work is verified at half size (540x960, same 9:16 layout); every
/// position, size, and width below is the scenario value multiplied by this factor.
const S: f64 = 0.5;
const W: u32 = 540;
const H: u32 = 960;
const WHITE: [u8; 4] = [255, 255, 255, 255];
const BLACK: [u8; 4] = [0, 0, 0, 255];
const RED: [u8; 4] = [0xe5, 0x39, 0x35, 255];
const YELLOW: [u8; 4] = [0xff, 0xd5, 0x4f, 255];

static SEQ: AtomicU32 = AtomicU32::new(1);

struct Workspace {
    root: PathBuf,
}

impl Workspace {
    fn new(label: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "shitateya_text_shape_{label}_{}_{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&root).expect("workspace created");
        Self { root }
    }

    fn path(&self, name: &str) -> String {
        self.root.join(name).to_string_lossy().into_owned()
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

/// Rendered RGBA8 picture with pixel helpers used by the observations below.
#[derive(Clone, PartialEq)]
struct Picture {
    image: RgbaImage,
}

impl Picture {
    fn from_png(bytes: &[u8]) -> Self {
        Self {
            image: image::load_from_memory_with_format(bytes, ImageFormat::Png)
                .expect("PNG decodes")
                .to_rgba8(),
        }
    }

    fn px(&self, x: u32, y: u32) -> [u8; 4] {
        self.image.get_pixel(x, y).0
    }

    fn width(&self) -> u32 {
        self.image.width()
    }

    fn height(&self) -> u32 {
        self.image.height()
    }

    /// Pixels in `[x0, x1) x [y0, y1)` exactly equal to `color`.
    fn count_exact(&self, (x0, y0, x1, y1): (u32, u32, u32, u32), color: [u8; 4]) -> u32 {
        let mut count = 0;
        for y in y0..y1.min(self.height()) {
            for x in x0..x1.min(self.width()) {
                if self.px(x, y) == color {
                    count += 1;
                }
            }
        }
        count
    }

    /// Bounding box `(x0, y0, x1, y1)` of pixels whose channels differ from `other` by more than
    /// `threshold`.
    fn diff_bounds(&self, other: &Picture, threshold: u8) -> Option<(u32, u32, u32, u32)> {
        let mut bounds: Option<(u32, u32, u32, u32)> = None;
        for (x, y, pixel) in self.image.enumerate_pixels() {
            let changed = pixel
                .0
                .iter()
                .zip(other.px(x, y).iter())
                .any(|(a, b)| a.abs_diff(*b) > threshold);
            if changed {
                bounds = Some(match bounds {
                    None => (x, y, x + 1, y + 1),
                    Some((x0, y0, x1, y1)) => (x0.min(x), y0.min(y), x1.max(x + 1), y1.max(y + 1)),
                });
            }
        }
        bounds
    }

    fn mean_abs_diff(&self, other: &Picture, (x0, y0, x1, y1): (u32, u32, u32, u32)) -> f64 {
        let mut total = 0u64;
        let mut samples = 0u64;
        for y in y0..y1 {
            for x in x0..x1 {
                let (a, b) = (self.px(x, y), other.px(x, y));
                for c in 0..3 {
                    total += u64::from(a[c].abs_diff(b[c]));
                    samples += 1;
                }
            }
        }
        total as f64 / samples.max(1) as f64
    }

    fn resized(&self, width: u32, height: u32) -> Picture {
        Picture {
            image: image::imageops::resize(&self.image, width, height, FilterType::Triangle),
        }
    }

    fn mirrored(&self) -> Picture {
        Picture {
            image: image::imageops::flip_horizontal(&self.image),
        }
    }
}

fn srgb_to_linear(c: u8) -> f64 {
    let v = f64::from(c) / 255.0;
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}

fn linear_to_srgb(v: f64) -> f64 {
    let v = v.clamp(0.0, 1.0);
    255.0
        * if v <= 0.0031308 {
            v * 12.92
        } else {
            1.055 * v.powf(1.0 / 2.4) - 0.055
        }
}

/// Expected sRGB color when `top` with straight `alpha` is composited over `bottom` in linear light.
fn linear_mix(top: [u8; 4], bottom: [u8; 4], alpha: f64) -> [f64; 3] {
    let mut out = [0.0; 3];
    for c in 0..3 {
        out[c] = linear_to_srgb(
            srgb_to_linear(top[c]) * alpha + srgb_to_linear(bottom[c]) * (1.0 - alpha),
        );
    }
    out
}

fn assert_close(actual: [u8; 4], expected: [f64; 3], tolerance: f64, what: &str) {
    for c in 0..3 {
        assert!(
            (f64::from(actual[c]) - expected[c]).abs() <= tolerance,
            "{what}: channel {c} is {} but expected {:.1} (±{tolerance})",
            actual[c],
            expected[c]
        );
    }
}

/// Neutral background pattern: soft diagonal gradient with a grid, channels kept within 40..=200
/// so pure white, pure black, and the shape colors never occur in the background itself.
fn write_background(path: &str) {
    let mut img = RgbaImage::new(W, H);
    for (x, y, pixel) in img.enumerate_pixels_mut() {
        let grid = if x % 120 < 2 || y % 120 < 2 { 30 } else { 0 };
        let r = 60 + (x * 100 / W) as u8 + grid;
        let g = 70 + (y * 90 / H) as u8;
        let b = 110 + ((x + y) * 60 / (W + H)) as u8;
        *pixel = Rgba([r, g, b, 255]);
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("background saved");
}

struct Studio<'a> {
    app: &'a ShitateyaApp,
    project_id: String,
    ws: &'a Workspace,
}

impl Studio<'_> {
    fn export(&self, name: &str) -> Picture {
        let path = self.ws.path(name);
        self.app
            .export_project_image(&self.project_id, &path, ImageExportFormat::Png)
            .expect("export succeeds");
        Picture::from_png(&fs::read(&path).expect("exported file readable"))
    }

    fn set_visible(&self, layer_id: &str, visible: bool) {
        self.app
            .update_layer(
                &self.project_id,
                layer_id,
                LayerPatch {
                    name: None,
                    visible: Some(visible),
                    opacity: None,
                    blend_mode: None,
                    adjustment: None,
                    locked: None,
                },
                "gui",
            )
            .expect("visibility toggled");
    }

    fn set_opacity(&self, layer_id: &str, opacity: f64) {
        self.app
            .update_layer(
                &self.project_id,
                layer_id,
                LayerPatch {
                    name: None,
                    visible: None,
                    opacity: Some(opacity),
                    blend_mode: None,
                    adjustment: None,
                    locked: None,
                },
                "gui",
            )
            .expect("opacity changed");
    }

    /// Export of the same work with only `layer_id` hidden.
    fn export_without(&self, layer_id: &str, name: &str) -> Picture {
        self.set_visible(layer_id, false);
        let picture = self.export(name);
        self.set_visible(layer_id, true);
        picture
    }

    fn transform(&self, layer_id: &str, transform: LayerTransform) {
        self.app
            .set_layer_transform(&self.project_id, layer_id, transform, "gui")
            .expect("transform applied");
    }

    fn add_effect(&self, layer_id: &str, id: &str, effect: LayerEffectKind) {
        self.app
            .add_layer_effect(
                &self.project_id,
                layer_id,
                LayerEffectEntry {
                    id: id.to_string(),
                    enabled: true,
                    effect,
                },
                "gui",
            )
            .expect("effect added");
    }

    fn add_text(&self, name: &str, spec: TextLayerSpec) -> String {
        let snapshot = self
            .app
            .add_text_layer(&self.project_id, name.to_string(), spec, "agent:mcp")
            .expect("text layer added");
        snapshot.document.layers.last().expect("layer").id.clone()
    }

    fn add_shape(&self, name: &str, spec: ShapeLayerSpec) -> String {
        let snapshot = self
            .app
            .add_shape_layer(&self.project_id, name.to_string(), spec, "gui")
            .expect("shape layer added");
        snapshot.document.layers.last().expect("layer").id.clone()
    }

    fn preview_bounded(&self, max_edge: u32) -> Picture {
        let preview = self
            .app
            .render_project_preview_bounded(&self.project_id, max_edge)
            .expect("bounded preview renders");
        Picture::from_png(&preview.bytes)
    }
}

fn moved(
    offset_x: f64,
    offset_y: f64,
    scale_x: f64,
    scale_y: f64,
    rotation_deg: f64,
) -> LayerTransform {
    LayerTransform {
        offset_x,
        offset_y,
        scale_x,
        scale_y,
        rotation_deg,
        flip_x: false,
        flip_y: false,
    }
}

fn headline_spec() -> TextLayerSpec {
    TextLayerSpec {
        text: "Hello 今夜\n主役はあなた".to_string(),
        font_family: "Noto Sans CJK JP".to_string(),
        font_size: 200.0 * S,
        color_hex: "#ffffff".to_string(),
        align: TextAlign::Center,
        line_height: 1.3,
        outline_color_hex: Some("#000000".to_string()),
        outline_width: 6.0 * S,
    }
}

fn within(inner: (u32, u32, u32, u32), outer: (i64, i64, i64, i64)) -> bool {
    i64::from(inner.0) >= outer.0
        && i64::from(inner.1) >= outer.1
        && i64::from(inner.2) <= outer.2
        && i64::from(inner.3) <= outer.3
}

/// Column ranges `[x0, x1)` within rows `y0..y1` where `picture` differs from `base`.
fn ink_columns(picture: &Picture, base: &Picture, y0: u32, y1: u32) -> Option<(u32, u32)> {
    let mut range: Option<(u32, u32)> = None;
    for y in y0..y1 {
        for x in 0..picture.width() {
            if picture.px(x, y) != base.px(x, y) {
                range = Some(match range {
                    None => (x, x + 1),
                    Some((a, b)) => (a.min(x), b.max(x + 1)),
                });
            }
        }
    }
    range
}

#[test]
fn creator_finishes_vertical_thumbnail_with_real_text_and_shapes() {
    let ws = Workspace::new("thumbnail");
    let app = ShitateyaApp::new();
    let created = app
        .create_project(
            "縦型サムネイル".to_string(),
            CanvasSpec {
                width: W,
                height: H,
                fps: 30,
                background_hex: "#202226".to_string(),
            },
            "gui",
        )
        .expect("project created");
    let studio = Studio {
        app: &app,
        project_id: created.document.id.clone(),
        ws: &ws,
    };

    // 1. 背景の写真（中立な模様画像）
    let bg_path = ws.path("background.png");
    write_background(&bg_path);
    app.add_layer(
        &studio.project_id,
        "背景".to_string(),
        LayerKind::Image,
        Some(bg_path),
        "gui",
    )
    .expect("background added");

    // 2. 見出しの帯（半透明の塗り・白い線・角丸）を画面下部へ
    let band = studio.add_shape(
        "帯",
        ShapeLayerSpec {
            kind: ShapeKind::RoundedRect,
            fill_hex: Some("#10141ccc".to_string()),
            stroke_hex: Some("#ffffff".to_string()),
            stroke_width: 6.0 * S,
            corner_radius: 40.0 * S,
            width_px: None,
            height_px: None,
        },
    );
    studio.transform(&band, moved(0.0, 560.0 * S, 2.6, 0.6, 0.0));

    // 3. 文字（2 行目は画面からはみ出す大きさ）
    let headline = studio.add_text("見出し", headline_spec());
    studio.transform(&headline, moved(0.0, -120.0 * S, 1.0, 1.0, 0.0));

    // 4. 赤い楕円と区切りの直線
    let ellipse = studio.add_shape(
        "赤丸",
        ShapeLayerSpec {
            kind: ShapeKind::Ellipse,
            fill_hex: Some("#e53935".to_string()),
            stroke_hex: Some("#ffffff".to_string()),
            stroke_width: 8.0 * S,
            corner_radius: 0.0,
            width_px: None,
            height_px: None,
        },
    );
    studio.transform(&ellipse, moved(0.0, -640.0 * S, 1.0, 1.0, 0.0));
    let divider = studio.add_shape(
        "区切り線",
        ShapeLayerSpec {
            kind: ShapeKind::Line,
            fill_hex: None,
            stroke_hex: Some("#ffd54f".to_string()),
            stroke_width: 12.0 * S,
            corner_radius: 0.0,
            width_px: None,
            height_px: None,
        },
    );
    studio.transform(&divider, moved(0.0, 300.0 * S, 2.4, 1.0, 0.0));

    let placed = studio.export("placed.png");

    // --- 図形: 楕円（縦長のまま） ---
    let no_ellipse = studio.export_without(&ellipse, "no_ellipse.png");
    let (ex, ey) = (W / 2, (320.0 * S) as u32);
    let (erx, ery) = (f64::from(W) * 0.18, f64::from(H) * 0.18);
    let reach = (250.0 * S) as u32;
    assert_eq!(placed.px(ex, ey), RED, "楕円の中心は塗りの赤");
    assert_eq!(
        placed.px(ex, ey - reach),
        RED,
        "中心の真上 250px は縦長の楕円の中"
    );
    assert_eq!(
        placed.px((f64::from(ex) - erx) as u32, ey),
        WHITE,
        "楕円の左端の輪郭は線の白"
    );
    for (cx, cy) in [
        (ex - ex / 3, ey * 2),
        (ex + ex / 3, ey * 2),
        (ex - ex / 3, 4),
        (ex + ex / 3, 4),
    ] {
        assert_eq!(
            placed.px(cx, cy),
            no_ellipse.px(cx, cy),
            "楕円の外接範囲の角 ({cx},{cy}) は楕円が無いときと同じ"
        );
    }
    let ellipse_diff = placed
        .diff_bounds(&no_ellipse, 0)
        .expect("楕円が描かれている");
    assert!(
        within(
            ellipse_diff,
            (
                (f64::from(ex) - erx - 6.0) as i64,
                0,
                (f64::from(ex) + erx + 6.0) as i64,
                (f64::from(ey) + ery + 6.0) as i64
            )
        ),
        "楕円の変化は楕円の外接範囲に収まる（色の四角ではない）: {ellipse_diff:?}"
    );

    // --- 図形: 角丸の帯 ---
    let no_band = studio.export_without(&band, "no_band.png");
    let band_half = (f64::from(W) * 0.18 * 2.6, f64::from(H) * 0.18 * 0.6);
    let band_cy = f64::from(H) / 2.0 + 560.0 * S;
    let band_top = band_cy - band_half.1;
    assert_eq!(
        placed.px(W / 2, band_top as u32),
        WHITE,
        "帯の上辺の中ほどは線の白"
    );
    let corner = (
        (f64::from(W) / 2.0 - band_half.0 + 3.0) as u32,
        (band_top + 3.0) as u32,
    );
    assert_eq!(
        placed.px(corner.0, corner.1),
        no_band.px(corner.0, corner.1),
        "帯の角は丸く、背景のまま"
    );
    let inner = ((300.0 * S) as u32, (1600.0 * S) as u32);
    assert_close(
        placed.px(inner.0, inner.1),
        linear_mix([0x10, 0x14, 0x1c, 255], no_band.px(inner.0, inner.1), 0.8),
        2.0,
        "帯の内側は 80% の塗りと背景の混色",
    );
    let band_diff = placed.diff_bounds(&no_band, 0).expect("帯が描かれている");
    assert!(
        within(
            band_diff,
            (
                (f64::from(W) / 2.0 - band_half.0 - 10.0) as i64,
                (band_cy - band_half.1 - 4.0) as i64,
                (f64::from(W) / 2.0 + band_half.0 + 10.0) as i64,
                (band_cy + band_half.1 + 4.0) as i64
            )
        ),
        "帯の変化は帯の外接範囲に収まる: {band_diff:?}"
    );

    // --- 図形: 直線 ---
    let no_divider = studio.export_without(&divider, "no_divider.png");
    let line_y = H / 2 + (300.0 * S) as u32;
    let line_half = (6.0 * S) as u32;
    assert_eq!(placed.px(W / 2, line_y), YELLOW, "直線の中心は線の黄色");
    assert_eq!(
        placed.px(W / 2, line_y - line_half + 1),
        YELLOW,
        "線の太さの帯の内側"
    );
    for y in [line_y - line_half - 2, line_y + line_half + 2] {
        assert_eq!(
            placed.px(W / 2, y),
            no_divider.px(W / 2, y),
            "直線の上下 ({y}) は背景のまま"
        );
    }

    // --- 文字: はみ出し ---
    let no_text = studio.export_without(&headline, "no_text.png");
    // 2 行目の中心は (840 + 130) * S、字の黒い部分は中心の ±0.44em
    let line2_rows = ((900.0 * S) as u32, (1040.0 * S) as u32);
    let wide = ink_columns(&placed, &no_text, line2_rows.0, line2_rows.1).expect("2 行目がある");
    assert!(
        wide.0 == 0 && wide.1 == W,
        "縮める前の 2 行目は画面の左右の端まで届く: {wide:?}"
    );

    // 5. 迷って直す: 見出しを 0.8 倍、楕円を 90° 回して不透明度 50%
    studio.transform(&headline, moved(0.0, -120.0 * S, 0.8, 0.8, 0.0));
    studio.transform(&ellipse, moved(0.0, -640.0 * S, 1.0, 1.0, 90.0));
    studio.set_opacity(&ellipse, 0.5);
    let fixed = studio.export("fixed.png");
    let no_text = studio.export_without(&headline, "no_text_fixed.png");
    let no_ellipse = studio.export_without(&ellipse, "no_ellipse_fixed.png");

    // 文字の行（0.8 倍後の行の中心: (736, 944) * S、1em は 160 * S）
    let em = (160.0 * S) as u32;
    let line1 = ((736.0 * S) as u32 - em / 2, (736.0 * S) as u32 + em / 2);
    let line2 = ((944.0 * S) as u32 - em / 2, (944.0 * S) as u32 + em / 2);
    let fitted = ink_columns(&fixed, &no_text, line2.0, line2.1).expect("2 行目がある");
    assert!(
        fitted.0 > 10 && fitted.1 < W - 10,
        "0.8 倍にすると 2 行目の左右に余白ができる: {fitted:?}"
    );
    for (label, x0) in [("主", fitted.0), ("た", fitted.1 - em)] {
        assert!(
            fixed.count_exact((x0, line2.0, x0 + em, line2.1), WHITE) > 120,
            "両端の字「{label}」が文字色で描かれている"
        );
    }
    let text_bounds = fixed.diff_bounds(&no_text, 0).expect("文字が描かれている");
    assert!(
        within(
            text_bounds,
            (0, (600.0 * S) as i64, i64::from(W), (1080.0 * S) as i64)
        ),
        "文字の変化は文字の範囲に収まる（色の四角ではない）: {text_bounds:?}"
    );
    let white = fixed.count_exact(text_bounds, WHITE);
    let area = (text_bounds.2 - text_bounds.0) * (text_bounds.3 - text_bounds.1);
    let ratio = f64::from(white) / f64::from(area);
    assert!(
        (0.05..0.5).contains(&ratio),
        "文字の範囲の文字色の割合は 5%〜50%（四角の塗りではない）: {ratio:.3}"
    );
    assert!(
        fixed.count_exact(text_bounds, BLACK) > 500,
        "縁取りの黒がある"
    );
    assert_outline_hugs_glyphs(&fixed, text_bounds, 0.8 * 6.0 * S + 2.0);

    // 行の間には文字色の無い帯
    let gap_rows = (line1.1..line2.0)
        .filter(|&y| fixed.count_exact((0, y, W, y + 1), WHITE) == 0)
        .count();
    assert!(gap_rows >= 5, "2 行の間に文字色の無い行がある: {gap_rows}");
    // 中央揃え
    for (label, rows) in [("1 行目", line1), ("2 行目", line2)] {
        let (x0, x1) = ink_columns(&fixed, &no_text, rows.0, rows.1).expect("行がある");
        let center = f64::from(x0 + x1) / 2.0;
        assert!(
            (center - f64::from(W) / 2.0).abs() <= f64::from(W) * 0.015,
            "{label} の左右の中心 {center} は中央にそろう"
        );
    }
    // 「今」と「夜」（1 行目の右端 2 字）
    let (_, line1_end) = ink_columns(&fixed, &no_text, line1.0, line1.1).expect("1 行目がある");
    let yoru = (line1_end - em, line1.0, line1_end, line1.1);
    let ima = (line1_end - 2 * em, line1.0, line1_end - em, line1.1);
    let ima_white = fixed.count_exact(ima, WHITE);
    let yoru_white = fixed.count_exact(yoru, WHITE);
    assert!(
        ima_white > 200 && yoru_white > 200,
        "今と夜の両方に文字色がある"
    );
    let mut mismatched = 0;
    for dy in 0..(line1.1 - line1.0) {
        for dx in 0..em {
            let a = fixed.px(ima.0 + dx, ima.1 + dy) == WHITE;
            let b = fixed.px(yoru.0 + dx, yoru.1 + dy) == WHITE;
            if a != b {
                mismatched += 1;
            }
        }
    }
    assert!(
        mismatched > (ima_white + yoru_white) / 5,
        "今と夜は違う形（豆腐の四角が並ぶのではない）: {mismatched}"
    );

    // 楕円: 90° 回転と不透明度 50%
    assert_eq!(
        fixed.px(ex, ey - reach),
        no_ellipse.px(ex, ey - reach),
        "回すと中心の真上 250px は楕円の外"
    );
    assert_close(
        fixed.px(ex + reach, ey),
        linear_mix(RED, no_ellipse.px(ex + reach, ey), 0.5),
        2.0,
        "回すと中心の真横 250px が楕円の中（不透明度 50%）",
    );
    assert_close(
        fixed.px(ex, ey),
        linear_mix(RED, no_ellipse.px(ex, ey), 0.5),
        2.0,
        "楕円の中心は赤と背景の半分ずつ",
    );

    // 確認用表示（影・ぼかしを付ける前に比べる）
    let full_preview = Picture::from_png(
        &app.render_project_preview(&studio.project_id)
            .expect("preview renders")
            .bytes,
    );
    assert!(
        full_preview == fixed,
        "縮小しない確認用表示は書き出しと画素まで一致"
    );
    for max_edge in [1600u32, 640] {
        let preview = studio.preview_bounded(max_edge);
        let (pw, ph) = (preview.width(), preview.height());
        let reference = fixed.resized(pw, ph);
        let diff = preview.mean_abs_diff(&reference, (0, 0, pw, ph));
        assert!(
            diff <= 3.0,
            "長辺 {max_edge} の確認用表示と縮小した書き出しの平均差 {diff:.2}"
        );

        studio.set_visible(&headline, false);
        let preview_no_text = studio.preview_bounded(max_edge);
        studio.set_visible(&headline, true);
        let pb = preview
            .diff_bounds(&preview_no_text, 0)
            .expect("確認用表示に文字がある");
        let ratio = f64::from(pw) / f64::from(W);
        let expected_w = f64::from(text_bounds.2 - text_bounds.0) * ratio;
        let expected_h = f64::from(text_bounds.3 - text_bounds.1) * ratio;
        let actual_w = f64::from(pb.2 - pb.0);
        let actual_h = f64::from(pb.3 - pb.1);
        assert!(
            (actual_w / expected_w - 1.0).abs() <= 0.02 && (actual_h / expected_h - 1.0).abs() <= 0.02,
            "長辺 {max_edge} の確認用表示の文字の大きさは同じ割合で縮む: {actual_w}x{actual_h} vs {expected_w:.1}x{expected_h:.1}"
        );
    }

    // 6. 文字に影、直線にぼかし
    let before_effects = fixed.clone();
    studio.add_effect(
        &headline,
        "shadow",
        LayerEffectKind::DropShadow {
            offset_x: 6.0 * S,
            offset_y: 8.0 * S,
            blur_radius: 10.0 * S,
            color_hex: "#000000".to_string(),
            opacity: 0.6,
        },
    );
    studio.add_effect(
        &divider,
        "soften",
        LayerEffectKind::Blur { radius: 6.0 * S },
    );
    let finished = studio.export("finished.png");

    let mut darker = 0u64;
    let (mut sum_x, mut sum_y) = (0u64, 0u64);
    for y in text_bounds.1..(text_bounds.3 + 15).min(H) {
        for x in text_bounds.0..(text_bounds.2 + 15).min(W) {
            let (a, b) = (finished.px(x, y), before_effects.px(x, y));
            let luma = |p: [u8; 4]| u32::from(p[0]) + u32::from(p[1]) + u32::from(p[2]);
            if luma(a) + 15 < luma(b) {
                darker += 1;
                sum_x += u64::from(x);
                sum_y += u64::from(y);
            }
        }
    }
    assert!(darker > 750, "影で暗くなった画素がある: {darker}");
    let text_cx = f64::from(text_bounds.0 + text_bounds.2) / 2.0;
    let text_cy = f64::from(text_bounds.1 + text_bounds.3) / 2.0;
    assert!(
        sum_x as f64 / darker as f64 > text_cx && sum_y as f64 / darker as f64 > text_cy,
        "影は文字の右下にずれて出る"
    );

    assert_ne!(
        finished.px(W / 2, line_y),
        YELLOW,
        "ぼかした直線の中心は指定色から外れる"
    );
    let no_divider = studio.export_without(&divider, "no_divider_blur.png");
    let transition_rows = (line_y - 30..line_y - line_half)
        .filter(|&y| {
            let (p, bg) = (finished.px(W / 2, y), no_divider.px(W / 2, y));
            p != bg && p != YELLOW
        })
        .count();
    assert!(
        transition_rows >= 2,
        "ぼかした直線の上側の中間色の幅: {transition_rows}"
    );
    let divider_diff = finished
        .diff_bounds(&no_divider, 0)
        .expect("直線が描かれている");
    assert!(
        within(
            divider_diff,
            (
                20,
                i64::from(line_y) - 20,
                i64::from(W) - 20,
                i64::from(line_y) + 20
            )
        ),
        "直線の変化は直線の範囲に収まる: {divider_diff:?}"
    );

    // 7. スポイト・ヒストグラム・PSD
    for (x, y) in [
        (W / 2, line1.0 + em / 2),
        (ex, ey),
        (W / 2, line_y),
        (inner.0, inner.1),
        (5, 5),
    ] {
        let picked = app
            .sample_photo_pixel(&studio.project_id, x, y)
            .expect("eyedropper samples");
        assert_eq!(
            picked,
            finished.px(x, y),
            "スポイト ({x},{y}) は書き出しと一致"
        );
    }
    let histogram = app
        .get_photo_histogram(&studio.project_id)
        .expect("histogram computes");
    let exported_hist =
        compute_rgb_histogram_from_rgba8(finished.image.as_raw()).expect("export histogram");
    let share = |bins: &[u32; 256], from: usize| {
        let total: u64 = bins.iter().map(|&n| u64::from(n)).sum();
        bins[from..].iter().map(|&n| u64::from(n)).sum::<u64>() as f64 / total as f64
    };
    let white_share = share(&exported_hist.luma, 250);
    let red_share = share(&exported_hist.r, 225);
    assert!(
        white_share > 0.01,
        "書き出しに文字・線の白がある: {white_share:.4}"
    );
    assert!(
        (share(&histogram.luma, 250) - white_share).abs() <= 0.01,
        "ヒストグラムの白の割合は書き出しと 1 ポイント以内"
    );
    assert!(
        (share(&histogram.r, 225) - red_share).abs() <= 0.01,
        "ヒストグラムの赤の割合は書き出しと 1 ポイント以内"
    );

    let psd_path = ws.path("finished.psd");
    app.export_project_psd(&studio.project_id, &psd_path)
        .expect("PSD exported");
    let psd = Psd::from_bytes(&fs::read(&psd_path).expect("psd readable")).expect("PSD parses");
    let layer_ids = [
        ("帯", band.as_str()),
        ("見出し", headline.as_str()),
        ("赤丸", ellipse.as_str()),
        ("区切り線", divider.as_str()),
    ];
    let all_ids: Vec<String> = app
        .get_project(&studio.project_id)
        .expect("project")
        .document
        .layers
        .iter()
        .map(|layer| layer.id.clone())
        .collect();
    for id in &all_ids {
        studio.set_visible(id, false);
    }
    let empty = studio.export("empty.png");
    for (name, id) in layer_ids {
        studio.set_visible(id, true);
        studio.set_opacity(id, 1.0);
        let solo = studio.export(&format!("solo_{id}.png"));
        studio.set_visible(id, false);
        let layer = psd.layer_by_name(name).expect("PSD にレイヤーがある");
        let rgba = layer.rgba();
        let (mut matched, mut relevant) = (0u64, 0u64);
        for y in 0..H {
            for x in 0..W {
                let i = ((y * W + x) * 4) as usize;
                let alpha = f64::from(rgba[i + 3]) / 255.0;
                let under = empty.px(x, y);
                let actual = solo.px(x, y);
                if alpha <= 0.0 && actual == under {
                    continue;
                }
                relevant += 1;
                let predicted = linear_mix([rgba[i], rgba[i + 1], rgba[i + 2], 255], under, alpha);
                if (0..3).all(|c| (f64::from(actual[c]) - predicted[c]).abs() <= 3.0) {
                    matched += 1;
                }
            }
        }
        let agreement = matched as f64 / relevant.max(1) as f64;
        assert!(
            relevant > 250 && agreement >= 0.98,
            "PSD のレイヤー「{name}」を重ねた色は、そのレイヤーだけの書き出しと 98% 以上の画素で一致: {agreement:.4} / {relevant}"
        );
    }
    for id in &all_ids {
        studio.set_visible(id, true);
    }
    studio.set_opacity(&ellipse, 0.5);
    assert!(
        studio.export("restored.png") == finished,
        "表示を戻すと元どおり"
    );

    // 8. 保存して開き直す
    let sht_path = ws.path("thumbnail.sht");
    app.save_project_to_path(&studio.project_id, &sht_path)
        .expect("project saved");
    let reopened_app = ShitateyaApp::new();
    let reopened = reopened_app
        .open_project_from_path(&sht_path, "gui")
        .expect("project reopened");
    let reopened_studio = Studio {
        app: &reopened_app,
        project_id: reopened.document.id.clone(),
        ws: &ws,
    };
    assert!(
        reopened_studio.export("reopened.png") == finished,
        "開き直した作品の書き出しは元の書き出しと画素まで一致"
    );
}

/// Every pure-black outline pixel lies within `reach` pixels of a pure-white glyph pixel.
fn assert_outline_hugs_glyphs(picture: &Picture, bounds: (u32, u32, u32, u32), reach: f64) {
    let r = reach.ceil() as i64;
    let mut checked = 0;
    for y in (bounds.1..bounds.3).step_by(3) {
        for x in (bounds.0..bounds.2).step_by(3) {
            if picture.px(x, y) != BLACK {
                continue;
            }
            checked += 1;
            let mut near_white = false;
            'search: for dy in -r..=r {
                for dx in -r..=r {
                    let (nx, ny) = (i64::from(x) + dx, i64::from(y) + dy);
                    if nx < 0
                        || ny < 0
                        || nx >= i64::from(picture.width())
                        || ny >= i64::from(picture.height())
                    {
                        continue;
                    }
                    if ((dx * dx + dy * dy) as f64).sqrt() <= reach
                        && picture.px(nx as u32, ny as u32) == WHITE
                    {
                        near_white = true;
                        break 'search;
                    }
                }
            }
            assert!(
                near_white,
                "縁取り ({x},{y}) は字の輪郭から外側へ指定の幅の内側にある"
            );
        }
    }
    assert!(checked > 50, "縁取りの画素を確かめた: {checked}");
}

/// Small solid-background work used for enlargement, flip, and font fallback observations.
fn glyph_studio<'a>(app: &'a ShitateyaApp, ws: &'a Workspace, name: &str) -> Studio<'a> {
    let created = app
        .create_project(
            name.to_string(),
            CanvasSpec {
                width: 600,
                height: 600,
                fps: 30,
                background_hex: "#3a4250".to_string(),
            },
            "gui",
        )
        .expect("project created");
    Studio {
        app,
        project_id: created.document.id.clone(),
        ws,
    }
}

fn glyph_spec(text: &str, font_family: &str, align: TextAlign) -> TextLayerSpec {
    TextLayerSpec {
        text: text.to_string(),
        font_family: font_family.to_string(),
        font_size: 120.0,
        color_hex: "#ffffff".to_string(),
        align,
        line_height: 1.2,
        outline_color_hex: None,
        outline_width: 0.0,
    }
}

#[test]
fn enlarged_and_flipped_text_stays_crisp_and_mirrored() {
    let ws = Workspace::new("glyph");
    let app = ShitateyaApp::new();
    let studio = glyph_studio(&app, &ws, "拡大と反転");
    let glyph = studio.add_text(
        "あ",
        glyph_spec("あ", "Noto Sans CJK JP", TextAlign::Center),
    );
    let bg = [0x3a, 0x42, 0x50, 255];

    studio.transform(&glyph, moved(0.0, 0.0, 3.0, 3.0, 0.0));
    let enlarged = studio.export("enlarged.png");
    let mut edges = 0;
    let mut intermediate = 0;
    for y in [250u32, 300, 350] {
        let mut previous_solid: Option<bool> = None;
        for x in 0..600 {
            let p = enlarged.px(x, y);
            if p == WHITE || p == bg {
                let solid = p == WHITE;
                if previous_solid.is_some_and(|prev| prev != solid) {
                    edges += 1;
                }
                previous_solid = Some(solid);
            } else {
                intermediate += 1;
            }
        }
    }
    assert!(edges >= 6, "3 倍の字を横切る輪郭がある: {edges}");
    assert!(
        f64::from(intermediate) / f64::from(edges) <= 2.0,
        "3 倍に拡大しても輪郭の中間色は 1 つの縁あたり 2 画素以下: {intermediate}/{edges}"
    );

    studio.transform(&glyph, moved(0.0, 0.0, 1.0, 1.0, 0.0));
    let upright = studio.export("upright.png");
    studio.transform(
        &glyph,
        LayerTransform {
            flip_x: true,
            ..moved(0.0, 0.0, 1.0, 1.0, 0.0)
        },
    );
    let flipped = studio.export("flipped.png");
    let mirror = upright.mirrored();
    let bounds = flipped
        .diff_bounds(&mirror, 255)
        .unwrap_or((0, 0, 600, 600));
    let glyph_bounds = upright
        .diff_bounds(
            &Picture {
                image: RgbaImage::from_pixel(600, 600, Rgba(bg)),
            },
            0,
        )
        .expect("字が描かれている");
    assert!(flipped != upright, "反転すると見た目が変わる");
    let diff = flipped.mean_abs_diff(&mirror, (0, glyph_bounds.1, 600, glyph_bounds.3));
    assert!(
        diff <= 1.0,
        "左右反転は折り返した画像と一致（平均差 {diff:.2}）{bounds:?}"
    );
}

#[test]
fn missing_family_and_missing_glyphs_fall_back_to_japanese_fonts() {
    let ws = Workspace::new("fallback");
    let app = ShitateyaApp::new();

    // 書体名が無い → 標準の書体（Noto Sans CJK JP）と同じ画素
    let unknown = glyph_studio(&app, &ws, "書体名なし");
    unknown.add_text(
        "今夜",
        glyph_spec("今夜", "存在しない書体 XYZ", TextAlign::Center),
    );
    let standard = glyph_studio(&app, &ws, "標準の書体");
    standard.add_text(
        "今夜",
        glyph_spec("今夜", "Noto Sans CJK JP", TextAlign::Center),
    );
    let unknown_picture = unknown.export("unknown.png");
    assert!(
        unknown_picture.count_exact((0, 0, 600, 600), WHITE) > 1500,
        "書体名が無くても文字が描かれる"
    );
    assert!(
        unknown_picture == standard.export("standard.png"),
        "書体名が無いときは Noto Sans CJK JP を指定したときと同じ画素"
    );

    // 欧文書体に日本語 → 欧文は DejaVu Sans、日本語の字だけ標準の書体
    let mixed = glyph_studio(&app, &ws, "欧文と日本語");
    mixed.add_text(
        "Hi今夜",
        glyph_spec("Hi今夜", "DejaVu Sans", TextAlign::Left),
    );
    let latin = glyph_studio(&app, &ws, "欧文だけ");
    latin.add_text("Hi", glyph_spec("Hi", "DejaVu Sans", TextAlign::Left));
    let mixed_picture = mixed.export("mixed.png");
    let latin_picture = latin.export("latin.png");
    let blank = Picture {
        image: RgbaImage::from_pixel(600, 600, Rgba([0x3a, 0x42, 0x50, 255])),
    };
    let latin_bounds = latin_picture
        .diff_bounds(&blank, 0)
        .expect("Hi が描かれている");
    assert!(
        mixed_picture.mean_abs_diff(&latin_picture, (0, 0, latin_bounds.2, 600)) == 0.0,
        "欧文部分は DejaVu Sans を指定したときと同じ"
    );
    let jp_bounds = mixed_picture
        .diff_bounds(&blank, 0)
        .map(|(_, y0, x1, y1)| (latin_bounds.2 + 2, y0, x1, y1))
        .expect("日本語が描かれている");
    let em = 120;
    let ima = (jp_bounds.0, jp_bounds.1, jp_bounds.0 + em, jp_bounds.3);
    let yoru = (jp_bounds.2 - em, jp_bounds.1, jp_bounds.2, jp_bounds.3);
    let (a, b) = (
        mixed_picture.count_exact(ima, WHITE),
        mixed_picture.count_exact(yoru, WHITE),
    );
    assert!(
        a > 400 && b > 400,
        "今と夜が日本語の書体で描かれている: {a}, {b}"
    );
    let area = f64::from((jp_bounds.2 - jp_bounds.0) * (jp_bounds.3 - jp_bounds.1));
    let ratio = f64::from(a + b) / area;
    assert!(
        (0.05..0.5).contains(&ratio),
        "日本語部分は四角の塗りではない: {ratio:.3}"
    );
    let mut mismatched = 0;
    for dy in 0..(ima.3 - ima.1) {
        for dx in 0..em.min(yoru.2 - yoru.0) {
            if (mixed_picture.px(ima.0 + dx, ima.1 + dy) == WHITE)
                != (mixed_picture.px(yoru.0 + dx, yoru.1 + dy) == WHITE)
            {
                mismatched += 1;
            }
        }
    }
    assert!(
        mismatched > (a + b) / 5,
        "今と夜は違う形（豆腐ではない）: {mismatched}"
    );
}
