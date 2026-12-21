//! 利用者シナリオ: 書体の無い端末で文字レイヤーを描こうとした人が、理由と直し方を知り、
//! 書体を入れた後は再起動せずに続けられる（Issue #54）
//!
//! 正本: docs/system/scenarios/photo-text-shape-rendering.md
//! 書体を探す場所は `SHITATEYA_FONT_DIRS` で空のフォルダへ差し替える（この検査は独立した
//! プロセスで動くので、他の検査の書体探しには影響しない）。

use std::fs;
use std::path::{Path, PathBuf};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::{
    CanvasSpec, LayerKind, ShapeKind, ShapeLayerSpec, TextAlign, TextLayerSpec,
};
use shitateya_core::features::render::domain::ImageExportFormat;

const W: u32 = 320;
const H: u32 = 240;
const INSTALL_HINT: &str = "fonts-noto-cjk";
/// A font every CI runner and Ubuntu desktop has (fonts-dejavu-core).
const SPARE_FONT: &str = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";

struct Workspace {
    root: PathBuf,
}

impl Workspace {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("shitateya_font_missing_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("fonts")).expect("workspace created");
        Self { root }
    }

    fn path(&self, name: &str) -> String {
        self.root.join(name).to_string_lossy().into_owned()
    }

    fn font_dir(&self) -> PathBuf {
        self.root.join("fonts")
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn write_background(path: &str) {
    let img = RgbaImage::from_pixel(W, H, Rgba([60, 70, 90, 255]));
    img.save_with_format(path, ImageFormat::Png)
        .expect("background saved");
}

fn assert_explains_fonts<T>(result: Result<T, impl std::fmt::Display>, entry: &str) {
    match result {
        Ok(_) => panic!("{entry}: 書体が無いのに成功してしまった（文字が抜けた絵を返している）"),
        Err(error) => {
            let message = error.to_string();
            assert!(
                message.contains("書体") && message.contains(INSTALL_HINT),
                "{entry}: 理由と直し方（{INSTALL_HINT} の導入）が伝わる: {message}"
            );
        }
    }
}

#[test]
fn creator_without_fonts_learns_why_and_continues_after_installing_one() {
    let ws = Workspace::new();
    std::env::set_var("SHITATEYA_FONT_DIRS", ws.font_dir());

    let app = ShitateyaApp::new();
    let project_id = app
        .create_project(
            "書体なし".to_string(),
            CanvasSpec {
                width: W,
                height: H,
                fps: 30,
                background_hex: "#202226".to_string(),
            },
            "gui",
        )
        .expect("project created")
        .document
        .id;
    let bg_path = ws.path("background.png");
    write_background(&bg_path);
    app.add_layer(
        &project_id,
        "背景".to_string(),
        LayerKind::Image,
        Some(bg_path),
        "gui",
    )
    .expect("background added");

    // 図形だけの間は書体が無くても困らない
    app.add_shape_layer(
        &project_id,
        "丸".to_string(),
        ShapeLayerSpec {
            kind: ShapeKind::Ellipse,
            fill_hex: Some("#e53935".to_string()),
            stroke_hex: None,
            stroke_width: 0.0,
            corner_radius: 0.0,
            width_px: None,
            height_px: None,
        },
        "gui",
    )
    .expect("shape added");
    app.export_project_image(
        &project_id,
        &ws.path("shape_only.png"),
        ImageExportFormat::Png,
    )
    .expect("図形だけなら書体が無くても書き出せる");

    app.add_text_layer(
        &project_id,
        "見出し".to_string(),
        TextLayerSpec {
            text: "Hi".to_string(),
            font_family: "Noto Sans CJK JP".to_string(),
            font_size: 64.0,
            color_hex: "#ffffff".to_string(),
            align: TextAlign::Center,
            line_height: 1.2,
            outline_color_hex: None,
            outline_width: 0.0,
        },
        "agent:mcp",
    )
    .expect("text layer added");

    let png = ws.path("with_text.png");
    assert_explains_fonts(
        app.export_project_image(&project_id, &png, ImageExportFormat::Png),
        "画像の書き出し",
    );
    assert!(
        !Path::new(&png).exists(),
        "文字の抜けた画像を書き出していない"
    );
    assert_explains_fonts(
        app.render_project_preview_bounded(&project_id, 1600),
        "プレビュー",
    );
    assert_explains_fonts(app.get_photo_histogram(&project_id), "ヒストグラム");
    assert_explains_fonts(app.sample_photo_pixel(&project_id, 10, 10), "スポイト");
    let psd = ws.path("with_text.psd");
    assert_explains_fonts(app.export_project_psd(&project_id, &psd), "PSD 書き出し");
    assert!(
        !Path::new(&psd).exists(),
        "文字の抜けた PSD を書き出していない"
    );

    // 書体を入れたら、同じ画面のまま（再起動せずに）続けられる
    fs::copy(SPARE_FONT, ws.font_dir().join("DejaVuSans.ttf"))
        .expect("fonts-dejavu-core の書体を写せる");
    app.export_project_image(&project_id, &png, ImageExportFormat::Png)
        .expect("書体を入れた後は書き出せる");
    let image = image::open(&png).expect("exported").to_rgba8();
    let white = image
        .pixels()
        .filter(|p| p.0 == [255, 255, 255, 255])
        .count();
    assert!(white > 50, "書き出した画像に文字色の字がある: {white}");
    app.render_project_preview_bounded(&project_id, 1600)
        .expect("プレビューも戻る");
    app.get_photo_histogram(&project_id)
        .expect("ヒストグラムも戻る");
    app.sample_photo_pixel(&project_id, 10, 10)
        .expect("スポイトも戻る");
    app.export_project_psd(&project_id, &psd)
        .expect("PSD も書き出せる");
}
