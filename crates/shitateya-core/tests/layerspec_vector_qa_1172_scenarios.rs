//! 利用者シナリオ: レイヤー仕様およびベクター図形レイヤーの境界・数値/文字列安全・後方互換（Issue #1172）
//!
//! 正本: docs/system/scenarios/layerspec-vector-qa-1172.md

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::{
    validate_hex_color, CanvasSpec, LayerEffectEntry, LayerEffectKind, LayerTransform,
    Model3dLayerEnvironmentPreset, Model3dLayerPatch, Model3dLayerSpec, ProjectError, ShapeKind,
    ShapeLayerPatch, ShapeLayerSpec, TextAlign, TextLayerPatch, TextLayerSpec,
};
use shitateya_core::features::render::domain::vector_layer::{
    paint_text_layer, plan_text_lines, render_shape_layer, split_text_lines, ShapeKindSpec,
    ShapeRenderSpec, TextAlignSpec, TextCoverageMask, TextRenderSpec, VectorContentSpec,
    VectorLayerSpec, VectorPlacement,
};
use shitateya_core::features::render::domain::{LayerTransformSpec, LinearCanvas, RenderError};

static DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_qa1172_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp dir should be created");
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

fn assert_pos_zero_f64(value: f64, label: &str) {
    assert_eq!(
        value.to_bits(),
        0.0_f64.to_bits(),
        "{label} must be +0.0 (got {value:?}, bits={:#x})",
        value.to_bits()
    );
}

fn assert_pos_zero_f32(value: f32, label: &str) {
    assert_eq!(
        value.to_bits(),
        0.0_f32.to_bits(),
        "{label} must be +0.0 (got {value:?}, bits={:#x})",
        value.to_bits()
    );
}

fn assert_all_transparent(canvas: &LinearCanvas, label: &str) {
    assert!(canvas.all_pixels_finite(), "{label} must stay finite");
    for (idx, px) in canvas.to_rgba8().as_chunks::<4>().0.iter().enumerate() {
        assert_eq!(
            px[3], 0,
            "{label} pixel #{idx} must be transparent (got {px:?})"
        );
    }
}

fn valid_text_spec() -> TextLayerSpec {
    TextLayerSpec {
        text: "見出しテキスト".to_string(),
        font_family: "Sans".to_string(),
        font_size: 32.0,
        color_hex: "#ffffff".to_string(),
        align: TextAlign::Center,
        line_height: 1.25,
        outline_color_hex: Some("#000000".to_string()),
        outline_width: 2.0,
    }
}

fn valid_vector_text_spec() -> VectorLayerSpec {
    VectorLayerSpec {
        layout_width: 128,
        layout_height: 64,
        content: VectorContentSpec::Text(TextRenderSpec {
            text: "テスト見出し".to_string(),
            font_family: "Sans".to_string(),
            font_size: 24.0,
            color_hex: "#fff".to_string(),
            align: TextAlignSpec::Center,
            line_height: 1.2,
            outline_color_hex: Some("#112233ff".to_string()),
            outline_width: 2.0,
        }),
    }
}

fn valid_vector_shape_spec() -> VectorLayerSpec {
    VectorLayerSpec {
        layout_width: 128,
        layout_height: 128,
        content: VectorContentSpec::Shape(ShapeRenderSpec {
            kind: ShapeKindSpec::RoundedRect,
            fill_hex: Some("  #f0A  ".to_string()),
            stroke_hex: Some("#112233cc".to_string()),
            stroke_width: 4.0,
            corner_radius: 8.0,
            width_px: Some(64),
            height_px: Some(48),
        }),
    }
}

fn core_glyph_mask(w: u32, h: u32) -> TextCoverageMask {
    let mut coverage = vec![0.0_f32; (w * h) as usize];
    let x0 = w / 2 - 4;
    let x1 = w / 2 + 4;
    let y0 = h / 2 - 4;
    let y1 = h / 2 + 4;
    for y in y0..y1 {
        for x in x0..x1 {
            coverage[(y * w + x) as usize] = 1.0;
        }
    }
    TextCoverageMask {
        width: w,
        height: h,
        coverage,
    }
}

/// S1: 色指定・文字・フォント・効果識別子・環境プリセットの文字列衛生と重複防止
#[test]
fn s1_layer_specs_string_hygiene_and_duplicate_id_guards() {
    // 1. validate_hex_color: 制御文字・不可視書式文字・非ASCII空白の拒否
    let bad_hex_cases = [
        "",
        "   ",
        "fff",
        "#fff",
        "#12345",
        "#1234567",
        "#123456789",
        "#zzzzzz",
        "#ffffff\n",
        "\n#ffffff",
        "#ffffff\r",
        "\t#fff000",
        "#fff000\t",
        "#fff000\x0b",
        "#fff000\x0c",
        "#fff000\u{0085}",
        "\u{2028}#112233",
        "#112233\u{2029}",
        "\u{feff}#112233",
        "#112233\u{feff}",
        "#11\x002233",
        "#11\x072233",
        "#11\x7f2233",
        "\u{00a0}#112233",
        "#112233\u{3000}",
    ];
    for raw in bad_hex_cases {
        assert!(
            matches!(
                validate_hex_color("test.color", raw),
                Err(ProjectError::InvalidSpec(_))
            ),
            "validate_hex_color must reject {raw:?}"
        );
    }

    // 正常互換: #RRGGBB / #RRGGBBAA / 前後 ASCII 半角空白のみ
    for ok in ["#12abEF", "#12abEF80", " #12abEF ", "  #000000ff  "] {
        assert!(
            validate_hex_color("test.color", ok).is_ok(),
            "validate_hex_color must accept {ok:?}"
        );
    }

    // 2. TextLayerSpec::validate: text / font_family の衛生検査と複数行・タブ後方互換
    let multiline = TextLayerSpec {
        text: "1行目\n2行目\r\n3行目\tインデント".to_string(),
        ..valid_text_spec()
    };
    assert!(multiline.validate().is_ok());

    for bad_text in [
        "",
        "   ",
        "\u{feff}",
        " \u{feff} ",
        "abc\0def",
        "abc\x01def",
        "abc\x0bdef",
        "abc\x0cdef",
        "abc\x1fdef",
        "abc\x7fdef",
        "abc\u{0085}def",
        "abc\u{2028}def",
        "abc\u{2029}def",
        "\u{feff}abc",
    ] {
        let spec = TextLayerSpec {
            text: bad_text.to_string(),
            ..valid_text_spec()
        };
        assert!(
            matches!(spec.validate(), Err(ProjectError::InvalidSpec(_))),
            "TextLayerSpec.text must reject {bad_text:?}"
        );
    }

    for bad_font in [
        "",
        "   ",
        "\u{feff}",
        "Sans\n",
        "Sans\r",
        "Sans\t",
        "Sans\0",
        "Sans\x1f",
        "Sans\x7f",
        "Sans\u{0085}",
        "Sans\u{2028}",
        "Sans\u{2029}",
        "\u{feff}Sans",
    ] {
        let spec = TextLayerSpec {
            font_family: bad_font.to_string(),
            ..valid_text_spec()
        };
        assert!(
            matches!(spec.validate(), Err(ProjectError::InvalidSpec(_))),
            "TextLayerSpec.font_family must reject {bad_font:?}"
        );
    }

    // 3. LayerEffectEntry::validate: 空・BOM・制御文字・前後空白の拒否
    for bad_id in [
        "",
        "   ",
        "\u{feff}",
        " fx_1 ",
        " fx_1",
        "fx_1 ",
        "fx\n1",
        "fx\t1",
        "fx\x001",
        "fx\u{2028}1",
        "fx\u{2029}1",
        "\u{feff}fx_1",
        "\u{00a0}fx_1",
        "fx_1\u{3000}",
    ] {
        let entry = LayerEffectEntry {
            id: bad_id.to_string(),
            enabled: true,
            effect: LayerEffectKind::Blur { radius: 4.0 },
        };
        assert!(
            matches!(entry.validate(), Err(ProjectError::InvalidSpec(_))),
            "LayerEffectEntry.id must reject {bad_id:?}"
        );
    }

    // 4. Model3dLayerEnvironmentPreset::from_str_key: 制御文字・空・空白のみ拒否と前後 ASCII 空白互換
    for bad_key in [
        "",
        "   ",
        "\u{feff}",
        "softbox\n",
        "\tneon",
        "sunset\r",
        "\u{feff}softbox",
        "\u{2028}daylight",
        "\u{2029}off",
        "soft\0box",
    ] {
        assert_eq!(
            Model3dLayerEnvironmentPreset::from_str_key(bad_key),
            None,
            "from_str_key must reject {bad_key:?}"
        );
    }
    assert_eq!(
        Model3dLayerEnvironmentPreset::from_str_key(" Studio_Softbox "),
        Some(Model3dLayerEnvironmentPreset::StudioSoftbox)
    );
    assert_eq!(
        Model3dLayerEnvironmentPreset::from_str_key("off"),
        Some(Model3dLayerEnvironmentPreset::None)
    );
    assert_eq!(
        Model3dLayerEnvironmentPreset::from_str_key("SUNSET"),
        Some(Model3dLayerEnvironmentPreset::WarmSunset)
    );
    assert_eq!(
        Model3dLayerEnvironmentPreset::from_str_key("  neon  "),
        Some(Model3dLayerEnvironmentPreset::CyberNeon)
    );
    assert_eq!(
        Model3dLayerEnvironmentPreset::from_str_key("daylight"),
        Some(Model3dLayerEnvironmentPreset::NaturalDaylight)
    );
}

/// S2: レイヤー仕様の数値境界・-0.0 正規化・オーバーフロー防御・Patch 非破壊
#[test]
fn s2_layer_specs_numeric_bounds_negative_zero_overflow_and_patch_atomicity() {
    // 1. TextLayerSpec 境界と TextLayerPatch
    let base_text = valid_text_spec();
    for (font_size, line_height, outline_width, ok) in [
        (4.0, 0.5, 0.0, true),
        (1000.0, 5.0, 100.0, true),
        (3.999_999, 1.0, 0.0, false),
        (1_000.000_001, 1.0, 0.0, false),
        (16.0, 0.499_999, 0.0, false),
        (16.0, 5.000_001, 0.0, false),
        (16.0, 1.0, -0.000_001, false),
        (16.0, 1.0, 100.000_001, false),
        (f64::NAN, 1.0, 0.0, false),
        (f64::INFINITY, 1.0, 0.0, false),
        (16.0, f64::NEG_INFINITY, 0.0, false),
        (16.0, 1.0, f64::NAN, false),
    ] {
        let spec = TextLayerSpec {
            font_size,
            line_height,
            outline_width,
            ..base_text.clone()
        };
        assert_eq!(
            spec.validate().is_ok(),
            ok,
            "TextLayerSpec ({font_size}, {line_height}, {outline_width}) expected ok={ok}"
        );
    }

    let text_orig = base_text.clone();
    let bad_text_patch = TextLayerPatch {
        font_size: Some(2.0),
        ..Default::default()
    };
    assert!(bad_text_patch.apply_to(&text_orig).is_err());
    assert_eq!(text_orig, base_text);

    // outline_color_hex の不正置換を単独で拒否し、正常置換を反映する
    assert!(TextLayerPatch {
        outline_color_hex: Some(Some("bad".to_string())),
        ..Default::default()
    }
    .apply_to(&text_orig)
    .is_err());
    assert_eq!(text_orig, base_text);

    let replaced_outline = TextLayerPatch {
        outline_color_hex: Some(Some("#112233".to_string())),
        ..Default::default()
    }
    .apply_to(&text_orig)
    .expect("valid outline replace");
    assert_eq!(
        replaced_outline.outline_color_hex.as_deref(),
        Some("#112233")
    );

    let patched_text = TextLayerPatch {
        outline_width: Some(-0.0),
        outline_color_hex: Some(None),
        ..Default::default()
    }
    .apply_to(&text_orig)
    .expect("valid text patch");
    assert_pos_zero_f64(patched_text.outline_width, "patched_text.outline_width");
    assert!(patched_text.outline_color_hex.is_none());

    let kept_outline = TextLayerPatch {
        font_size: Some(40.0),
        outline_color_hex: None,
        ..Default::default()
    }
    .apply_to(&text_orig)
    .expect("keep outline");
    assert_eq!(kept_outline.outline_color_hex, text_orig.outline_color_hex);

    // 2. ShapeLayerSpec 境界・effective_height・ShapeLayerPatch
    let base_shape = ShapeLayerSpec {
        kind: ShapeKind::Line,
        fill_hex: None,
        stroke_hex: Some("#ff0000".to_string()),
        stroke_width: 4.0,
        corner_radius: 0.0,
        width_px: None,
        height_px: None,
    };
    assert!(base_shape.validate().is_ok());
    assert!(ShapeLayerSpec {
        fill_hex: None,
        stroke_hex: None,
        ..base_shape.clone()
    }
    .validate()
    .is_err());

    for (sw, expected_h) in [
        (1.0, 1.0),
        (0.25, 0.25),
        (500.0, 500.0),
        (0.0, 2.0),
        (-0.0, 2.0),
        (-5.0, 2.0),
        (f64::NAN, 2.0),
        (f64::INFINITY, 2.0),
        (f64::NEG_INFINITY, 2.0),
        (500.1, 500.0),
        (1e308, 500.0),
    ] {
        let s = ShapeLayerSpec {
            stroke_width: sw,
            ..base_shape.clone()
        };
        let eff = s.effective_height(720);
        assert!(eff.is_finite(), "effective_height must be finite for {sw}");
        assert_eq!(
            eff, expected_h,
            "Line effective_height for stroke_width={sw} must be {expected_h}"
        );
    }

    for (sw, cr, wpx, hpx, ok) in [
        (0.0, 0.0, Some(1), Some(1), true),
        (500.0, 4096.0, Some(16_384), Some(16_384), true),
        (-0.1, 0.0, None, None, false),
        (500.1, 0.0, None, None, false),
        (f64::NAN, 0.0, None, None, false),
        (0.0, -0.1, None, None, false),
        (0.0, 4096.1, None, None, false),
        (0.0, f64::INFINITY, None, None, false),
        (0.0, 0.0, Some(0), None, false),
        (0.0, 0.0, Some(16_385), None, false),
        (0.0, 0.0, None, Some(0), false),
        (0.0, 0.0, None, Some(16_385), false),
    ] {
        let spec = ShapeLayerSpec {
            stroke_width: sw,
            corner_radius: cr,
            width_px: wpx,
            height_px: hpx,
            ..base_shape.clone()
        };
        assert_eq!(spec.validate().is_ok(), ok, "shape case failed: {spec:?}");
    }

    for bad_xy in [
        (Some(f64::NAN), None),
        (None, Some(f64::INFINITY)),
        (Some(-32_768.1), None),
        (None, Some(32_768.1)),
    ] {
        assert!(ShapeLayerPatch {
            x: bad_xy.0,
            y: bad_xy.1,
            ..Default::default()
        }
        .apply_to(&base_shape)
        .is_err());
    }
    let patched_shape = ShapeLayerPatch {
        stroke_width: Some(-0.0),
        corner_radius: Some(-0.0),
        x: Some(-32_768.0),
        y: Some(32_768.0),
        ..Default::default()
    }
    .apply_to(&base_shape)
    .expect("valid shape patch");
    assert_pos_zero_f64(patched_shape.stroke_width, "patched_shape.stroke_width");
    assert_pos_zero_f64(patched_shape.corner_radius, "patched_shape.corner_radius");

    // 3. LayerTransform 境界と is_identity
    let neg_zero_tr = LayerTransform {
        offset_x: -0.0,
        offset_y: -0.0,
        rotation_deg: -0.0,
        ..Default::default()
    };
    assert!(neg_zero_tr.is_identity());
    assert!(neg_zero_tr.validate().is_ok());

    for tr in [
        LayerTransform {
            offset_x: f64::NAN,
            ..Default::default()
        },
        LayerTransform {
            offset_y: f64::INFINITY,
            ..Default::default()
        },
        LayerTransform {
            scale_x: 1.01,
            ..Default::default()
        },
        LayerTransform {
            rotation_deg: 0.5,
            ..Default::default()
        },
        LayerTransform {
            flip_x: true,
            ..Default::default()
        },
    ] {
        assert!(!tr.is_identity(), "must not be identity: {tr:?}");
    }

    assert!(LayerTransform {
        offset_x: -32_768.0,
        offset_y: 32_768.0,
        scale_x: 0.01,
        scale_y: 100.0,
        rotation_deg: -3600.0,
        flip_x: false,
        flip_y: true,
    }
    .validate()
    .is_ok());
    for bad_tr in [
        LayerTransform {
            offset_x: -32_768.1,
            ..Default::default()
        },
        LayerTransform {
            offset_y: 32_768.1,
            ..Default::default()
        },
        LayerTransform {
            scale_x: 0.0099,
            ..Default::default()
        },
        LayerTransform {
            scale_y: 100.1,
            ..Default::default()
        },
        LayerTransform {
            rotation_deg: 3600.1,
            ..Default::default()
        },
        LayerTransform {
            rotation_deg: f64::NAN,
            ..Default::default()
        },
    ] {
        assert!(bad_tr.validate().is_err(), "must reject {bad_tr:?}");
    }

    // 4. LayerEffectKind 全4変種の境界
    for ok_fx in [
        LayerEffectKind::Blur { radius: 0.0 },
        LayerEffectKind::Blur { radius: 256.0 },
        LayerEffectKind::DropShadow {
            offset_x: -2048.0,
            offset_y: 2048.0,
            blur_radius: 256.0,
            color_hex: "#000000".to_string(),
            opacity: 1.0,
        },
        LayerEffectKind::Stroke {
            width: 256.0,
            color_hex: "#ffffff80".to_string(),
            opacity: 0.0,
        },
        LayerEffectKind::RoundedMask {
            corner_radius: 4096.0,
        },
    ] {
        assert!(ok_fx.validate().is_ok(), "must accept {ok_fx:?}");
    }
    for bad_fx in [
        LayerEffectKind::Blur { radius: -0.1 },
        LayerEffectKind::Blur { radius: 256.1 },
        LayerEffectKind::Blur { radius: f64::NAN },
        LayerEffectKind::DropShadow {
            offset_x: 2048.1,
            offset_y: 0.0,
            blur_radius: 1.0,
            color_hex: "#000000".to_string(),
            opacity: 0.5,
        },
        LayerEffectKind::DropShadow {
            offset_x: 0.0,
            offset_y: 0.0,
            blur_radius: 1.0,
            color_hex: "#000000\n".to_string(),
            opacity: 0.5,
        },
        LayerEffectKind::DropShadow {
            offset_x: 0.0,
            offset_y: 0.0,
            blur_radius: 1.0,
            color_hex: "#000000".to_string(),
            opacity: 1.01,
        },
        LayerEffectKind::Stroke {
            width: 256.1,
            color_hex: "#ffffff".to_string(),
            opacity: 0.5,
        },
        LayerEffectKind::Stroke {
            width: 2.0,
            color_hex: "#ffffff".to_string(),
            opacity: f64::NEG_INFINITY,
        },
        LayerEffectKind::RoundedMask {
            corner_radius: 4096.1,
        },
        LayerEffectKind::RoundedMask {
            corner_radius: f64::INFINITY,
        },
    ] {
        assert!(bad_fx.validate().is_err(), "must reject {bad_fx:?}");
    }

    // 5. Model3dLayerSpec: f32安全上限・hypot距離・key_light_direction最小長・境界・Patch -0.0正規化
    let base_m3d = Model3dLayerSpec::default();
    assert!(base_m3d.validate().is_ok());

    // 遠距離ペア（上限 1e15 かつ hypot 安全）
    assert!(Model3dLayerSpec {
        position: [1e15, -1e15, 0.0],
        rotation_deg: [-1e15, 1e15, 0.0],
        camera_position: [1e15, 0.0, 0.0],
        camera_target: [-1e15, 0.0, 0.0],
        camera_roll_deg: 1e15,
        ..base_m3d.clone()
    }
    .validate()
    .is_ok());

    // 上限超過
    for bad_coord in [1e16, f64::MAX, f64::NEG_INFINITY, f64::NAN] {
        assert!(Model3dLayerSpec {
            position: [bad_coord, 0.0, 0.0],
            ..base_m3d.clone()
        }
        .validate()
        .is_err());
        assert!(Model3dLayerSpec {
            camera_position: [bad_coord, 0.0, 0.0],
            ..base_m3d.clone()
        }
        .validate()
        .is_err());
        assert!(Model3dLayerSpec {
            camera_roll_deg: bad_coord,
            ..base_m3d.clone()
        }
        .validate()
        .is_err());
    }

    // カメラ距離境界（<= 1e-5 拒否、2e-5 受理）
    assert!(Model3dLayerSpec {
        camera_position: [0.0, 0.0, 0.0],
        camera_target: [1e-5, 0.0, 0.0],
        ..base_m3d.clone()
    }
    .validate()
    .is_err());
    assert!(Model3dLayerSpec {
        camera_position: [0.0, 0.0, 0.0],
        camera_target: [2e-5, 0.0, 0.0],
        ..base_m3d.clone()
    }
    .validate()
    .is_ok());

    // key_light_direction 境界（1e-6 < len <= 1e15）
    for bad_dir in [
        [0.0, 0.0, 0.0],
        [1e-6, 0.0, 0.0],
        [1e-8, 0.0, 0.0],
        [1e16, 0.0, 0.0],
        [1e200, 0.0, 0.0],
        [f64::NAN, 0.0, 1.0],
    ] {
        assert!(
            Model3dLayerSpec {
                key_light_direction: bad_dir,
                ..base_m3d.clone()
            }
            .validate()
            .is_err(),
            "key_light_direction must reject {bad_dir:?}"
        );
    }
    assert!(Model3dLayerSpec {
        key_light_direction: [2e-6, 0.0, 0.0],
        ..base_m3d.clone()
    }
    .validate()
    .is_ok());

    // スカラー項目境界
    assert!(Model3dLayerSpec {
        scale: [1e-4, 1.0, 1000.0],
        camera_fov_y_deg: 1.0,
        ambient_intensity: 0.0,
        key_light_intensity: 10.0,
        metallic: 0.0,
        roughness: 1.0,
        supersample: 2,
        environment_intensity: 2.0,
        rim_light_intensity: 0.0,
        ground_shadow_opacity: 0.0,
        ground_shadow_softness: 1.0,
        ..base_m3d.clone()
    }
    .validate()
    .is_ok());
    assert!(Model3dLayerSpec {
        camera_fov_y_deg: 175.0,
        ..base_m3d.clone()
    }
    .validate()
    .is_ok());

    for bad_m3d in [
        Model3dLayerSpec {
            scale: [0.0, 1.0, 1.0],
            ..base_m3d.clone()
        },
        Model3dLayerSpec {
            scale: [1000.1, 1.0, 1.0],
            ..base_m3d.clone()
        },
        Model3dLayerSpec {
            camera_fov_y_deg: 0.9,
            ..base_m3d.clone()
        },
        Model3dLayerSpec {
            camera_fov_y_deg: 175.1,
            ..base_m3d.clone()
        },
        Model3dLayerSpec {
            ambient_intensity: 10.1,
            ..base_m3d.clone()
        },
        Model3dLayerSpec {
            key_light_intensity: -0.1,
            ..base_m3d.clone()
        },
        Model3dLayerSpec {
            metallic: 1.1,
            ..base_m3d.clone()
        },
        Model3dLayerSpec {
            roughness: -0.1,
            ..base_m3d.clone()
        },
        Model3dLayerSpec {
            supersample: 0,
            ..base_m3d.clone()
        },
        Model3dLayerSpec {
            supersample: 3,
            ..base_m3d.clone()
        },
        Model3dLayerSpec {
            environment_intensity: 2.1,
            ..base_m3d.clone()
        },
        Model3dLayerSpec {
            rim_light_intensity: -0.1,
            ..base_m3d.clone()
        },
        Model3dLayerSpec {
            ground_shadow_opacity: 1.1,
            ..base_m3d.clone()
        },
        Model3dLayerSpec {
            ground_shadow_softness: -0.1,
            ..base_m3d.clone()
        },
    ] {
        assert!(bad_m3d.validate().is_err(), "must reject {bad_m3d:?}");
    }

    // Model3dLayerPatch: 失敗非破壊 & 全数値 -0.0 -> +0.0 正規化
    let orig_m3d = base_m3d.clone();
    assert!(Model3dLayerPatch {
        supersample: Some(4),
        ..Default::default()
    }
    .apply_to(&orig_m3d)
    .is_err());
    assert_eq!(orig_m3d, base_m3d);

    let norm_m3d = Model3dLayerPatch {
        position: Some([-0.0, -0.0, -0.0]),
        rotation_deg: Some([-0.0, -0.0, -0.0]),
        camera_target: Some([-0.0, -0.0, -0.0]),
        camera_roll_deg: Some(-0.0),
        ambient_intensity: Some(-0.0),
        key_light_intensity: Some(-0.0),
        metallic: Some(-0.0),
        roughness: Some(-0.0),
        environment_intensity: Some(-0.0),
        rim_light_intensity: Some(-0.0),
        ground_shadow_opacity: Some(-0.0),
        ground_shadow_softness: Some(-0.0),
        ..Default::default()
    }
    .apply_to(&orig_m3d)
    .expect("valid m3d patch");
    for (v, name) in [
        (norm_m3d.position[0], "position[0]"),
        (norm_m3d.position[1], "position[1]"),
        (norm_m3d.position[2], "position[2]"),
        (norm_m3d.rotation_deg[0], "rotation_deg[0]"),
        (norm_m3d.camera_target[0], "camera_target[0]"),
        (norm_m3d.camera_roll_deg, "camera_roll_deg"),
        (norm_m3d.ambient_intensity, "ambient_intensity"),
        (norm_m3d.key_light_intensity, "key_light_intensity"),
        (norm_m3d.metallic, "metallic"),
        (norm_m3d.roughness, "roughness"),
        (norm_m3d.environment_intensity, "environment_intensity"),
        (norm_m3d.rim_light_intensity, "rim_light_intensity"),
        (norm_m3d.ground_shadow_opacity, "ground_shadow_opacity"),
        (norm_m3d.ground_shadow_softness, "ground_shadow_softness"),
    ] {
        assert_pos_zero_f64(v, name);
    }
}

/// S3: レイヤー仕様の serde ラウンドトリップ・レガシー互換・実操作での重複識別子防御
#[test]
fn s3_layer_specs_serde_roundtrip_legacy_defaults_and_app_duplicate_effect_guard() {
    // 1. serde ラウンドトリップ
    let text = valid_text_spec();
    let text_rt: TextLayerSpec =
        serde_json::from_str(&serde_json::to_string(&text).unwrap()).unwrap();
    assert_eq!(text_rt, text);

    let shape = ShapeLayerSpec {
        kind: ShapeKind::RoundedRect,
        fill_hex: Some("#112233".to_string()),
        stroke_hex: Some("#445566ff".to_string()),
        stroke_width: 3.5,
        corner_radius: 12.0,
        width_px: Some(320),
        height_px: Some(180),
    };
    let shape_rt: ShapeLayerSpec =
        serde_json::from_str(&serde_json::to_string(&shape).unwrap()).unwrap();
    assert_eq!(shape_rt, shape);

    let tr = LayerTransform {
        offset_x: 12.5,
        offset_y: -8.25,
        scale_x: 1.5,
        scale_y: 0.75,
        rotation_deg: 33.0,
        flip_x: true,
        flip_y: false,
    };
    let tr_rt: LayerTransform = serde_json::from_str(&serde_json::to_string(&tr).unwrap()).unwrap();
    assert_eq!(tr_rt, tr);

    for fx in [
        LayerEffectEntry {
            id: "fx_blur".to_string(),
            enabled: true,
            effect: LayerEffectKind::Blur { radius: 8.0 },
        },
        LayerEffectEntry {
            id: "fx_shadow".to_string(),
            enabled: false,
            effect: LayerEffectKind::DropShadow {
                offset_x: 4.0,
                offset_y: 6.0,
                blur_radius: 10.0,
                color_hex: "#00000080".to_string(),
                opacity: 0.6,
            },
        },
        LayerEffectEntry {
            id: "fx_stroke".to_string(),
            enabled: true,
            effect: LayerEffectKind::Stroke {
                width: 2.0,
                color_hex: "#ff00ff".to_string(),
                opacity: 0.9,
            },
        },
        LayerEffectEntry {
            id: "fx_mask".to_string(),
            enabled: true,
            effect: LayerEffectKind::RoundedMask {
                corner_radius: 24.0,
            },
        },
    ] {
        let rt: LayerEffectEntry =
            serde_json::from_str(&serde_json::to_string(&fx).unwrap()).unwrap();
        assert_eq!(rt, fx);
    }

    let m3d = Model3dLayerSpec {
        environment_preset: Model3dLayerEnvironmentPreset::WarmSunset,
        ground_shadow_enabled: true,
        ..Model3dLayerSpec::default()
    };
    let m3d_rt: Model3dLayerSpec =
        serde_json::from_str(&serde_json::to_string(&m3d).unwrap()).unwrap();
    assert_eq!(m3d_rt, m3d);

    // 省略項目のある旧 JSON から既定値で復元
    let legacy_text: TextLayerSpec = serde_json::from_str(r#"{"text":"旧データ"}"#).unwrap();
    assert_eq!(legacy_text.font_family, "Sans");
    assert_eq!(legacy_text.font_size, 48.0);
    assert_eq!(legacy_text.color_hex, "#ffffff");
    let legacy_shape: ShapeLayerSpec = serde_json::from_str("{}").unwrap();
    assert_eq!(legacy_shape.kind, ShapeKind::Rectangle);
    let legacy_tr: LayerTransform = serde_json::from_str("{}").unwrap();
    assert_eq!(legacy_tr, LayerTransform::default());
    let legacy_m3d: Model3dLayerSpec = serde_json::from_str("{}").unwrap();
    assert_eq!(legacy_m3d, Model3dLayerSpec::default());

    // 2. ShitateyaApp 経由の重複効果識別子防止・複数行文字保存往復・不正更新非破壊
    let ws = TempDir::new("s3_app");
    let sht_path = ws.path("qa1172.sht");
    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "QA1172".to_string(),
            CanvasSpec {
                width: 640,
                height: 360,
                fps: 30,
                background_hex: "#18191c".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = created.document.id.clone();
    let flows = app.project_flows();

    let multiline = TextLayerSpec {
        text: "上段\n中段\r\n下段\t注記".to_string(),
        ..valid_text_spec()
    };
    let text_snap = flows
        .add_text_layer(&pid, "複数行見出し".to_string(), multiline.clone())
        .expect("multiline text layer");
    let text_id = text_snap
        .document
        .layers
        .last()
        .expect("text layer")
        .id
        .clone();

    let fx_a = LayerEffectEntry {
        id: "fx_a".to_string(),
        enabled: true,
        effect: LayerEffectKind::Blur { radius: 4.0 },
    };
    let after_fx = flows
        .add_layer_effect(&pid, &text_id, fx_a)
        .expect("add fx_a");
    let rev_after_fx = after_fx.document.revision;

    // 見た目が衝突する前後空白付き・制御文字/BOM入り識別子は拒否されリビジョン不変
    for bad_id in [" fx_a ", "fx_a ", "\u{feff}fx_a", "fx_a\n"] {
        assert!(flows
            .add_layer_effect(
                &pid,
                &text_id,
                LayerEffectEntry {
                    id: bad_id.to_string(),
                    enabled: true,
                    effect: LayerEffectKind::Blur { radius: 9.0 },
                }
            )
            .is_err());
    }
    let after_bad = flows.get_project(&pid).expect("reload");
    assert_eq!(after_bad.document.revision, rev_after_fx);
    assert_eq!(
        after_bad
            .document
            .layers
            .iter()
            .find(|l| l.id == text_id)
            .unwrap()
            .effects
            .len(),
        1
    );

    // 同一識別子 fx_a の再登録は重複を増やさず上書き更新（既存契約互換）
    let after_upsert = flows
        .add_layer_effect(
            &pid,
            &text_id,
            LayerEffectEntry {
                id: "fx_a".to_string(),
                enabled: false,
                effect: LayerEffectKind::Blur { radius: 12.0 },
            },
        )
        .expect("upsert fx_a");
    let layer_effects = &after_upsert
        .document
        .layers
        .iter()
        .find(|l| l.id == text_id)
        .unwrap()
        .effects;
    assert_eq!(layer_effects.len(), 1);
    assert!(!layer_effects[0].enabled);

    // 保存・再読み込み往復で複数行テキスト維持
    app.save_project_to_path(&pid, sht_path.to_str().expect("utf8"))
        .expect("save project");
    let reopened = ShitateyaApp::with_in_memory_presets()
        .open_project_from_path(sht_path.to_str().expect("utf8"), "gui")
        .expect("reopen project");
    let reopened_text = reopened
        .document
        .layers
        .iter()
        .find(|l| l.id == text_id)
        .unwrap()
        .text_spec
        .as_ref()
        .expect("text_spec");
    assert_eq!(reopened_text, &multiline);

    // 不正 Patch 拒否時にドキュメントのリビジョンと既存仕様が変化しないこと
    let shape_snap = flows
        .add_shape_layer(
            &pid,
            "矩形".to_string(),
            ShapeLayerSpec {
                kind: ShapeKind::Rectangle,
                fill_hex: Some("#224466".to_string()),
                stroke_hex: None,
                stroke_width: 0.0,
                corner_radius: 0.0,
                width_px: Some(64),
                height_px: Some(64),
            },
        )
        .expect("add shape");
    let shape_id = shape_snap.document.layers.last().unwrap().id.clone();

    let obj_path = ws.path("tri.obj");
    fs::write(&obj_path, "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n").expect("write obj");
    let m3d_snap = flows
        .add_model3d_layer(
            &pid,
            "3D三角形".to_string(),
            obj_path.to_str().expect("utf8").to_string(),
            Model3dLayerSpec::default(),
        )
        .expect("add model3d");
    let m3d_id = m3d_snap.document.layers.last().unwrap().id.clone();
    let rev_before_bad_patches = m3d_snap.document.revision;

    assert!(flows
        .update_text_layer(
            &pid,
            &text_id,
            TextLayerPatch {
                font_family: Some("Sans\nBad".to_string()),
                ..Default::default()
            }
        )
        .is_err());
    assert!(flows
        .update_shape_layer(
            &pid,
            &shape_id,
            ShapeLayerPatch {
                x: Some(f64::NAN),
                ..Default::default()
            }
        )
        .is_err());
    assert!(flows
        .update_model3d_layer(
            &pid,
            &m3d_id,
            Model3dLayerPatch {
                key_light_direction: Some([0.0, 0.0, 0.0]),
                ..Default::default()
            }
        )
        .is_err());

    let after_bad_patches = flows.get_project(&pid).expect("reload");
    assert_eq!(after_bad_patches.document.revision, rev_before_bad_patches);
    assert_eq!(
        after_bad_patches
            .document
            .layers
            .iter()
            .find(|l| l.id == text_id)
            .unwrap()
            .text_spec
            .as_ref(),
        Some(&multiline)
    );
    assert_eq!(
        after_bad_patches
            .document
            .layers
            .iter()
            .find(|l| l.id == shape_id)
            .unwrap()
            .shape_spec
            .as_ref()
            .and_then(|s| s.fill_hex.as_deref()),
        Some("#224466")
    );
    assert_eq!(
        after_bad_patches
            .document
            .layers
            .iter()
            .find(|l| l.id == m3d_id)
            .unwrap()
            .model3d_spec
            .as_ref(),
        Some(&Model3dLayerSpec::default())
    );
}

/// S4: ベクター仕様検証の文字列衛生・色・数値・寸法・serde ラウンドトリップ
#[test]
fn s4_vector_layer_spec_validation_hygiene_and_serde_roundtrip() {
    let ok_text = valid_vector_text_spec();
    let ok_shape = valid_vector_shape_spec();
    assert!(ok_text.validate().is_ok());
    assert!(ok_shape.validate().is_ok());

    // レイアウト寸法境界
    for (lw, lh, ok) in [
        (0, 64, false),
        (64, 0, false),
        (16_385, 64, false),
        (64, 16_385, false),
        (1, 1, true),
        (16_384, 16_384, true),
    ] {
        let spec = VectorLayerSpec {
            layout_width: lw,
            layout_height: lh,
            ..ok_text.clone()
        };
        assert_eq!(spec.validate().is_ok(), ok, "layout {lw}x{lh}");
    }

    // 文字仕様: 複数行・タブ許容、危険制御文字・BOM・非ASCII空白色・f32溢れ拒否
    let mut multiline = ok_text.clone();
    if let VectorContentSpec::Text(ref mut t) = multiline.content {
        t.text = "上\n中\r\n下\t末尾".to_string();
    }
    assert!(multiline.validate().is_ok());

    for bad_text in [
        "",
        "  ",
        "\u{feff}",
        "a\0b",
        "a\u{2028}b",
        "a\u{2029}b",
        "a\u{feff}b",
    ] {
        let mut s = ok_text.clone();
        if let VectorContentSpec::Text(ref mut t) = s.content {
            t.text = bad_text.to_string();
        }
        assert!(matches!(s.validate(), Err(RenderError::InvalidRequest(_))));
    }

    for bad_font in ["", "  ", "\u{feff}", "Sans\n", "Sans\t", "Sans\u{2028}"] {
        let mut s = ok_text.clone();
        if let VectorContentSpec::Text(ref mut t) = s.content {
            t.font_family = bad_font.to_string();
        }
        assert!(matches!(s.validate(), Err(RenderError::InvalidRequest(_))));
    }

    for bad_hex in [
        "bad",
        "#12",
        "#1234",
        "#12345",
        "#fff\n",
        "\t#fff",
        "\u{feff}#fff",
        "\u{2028}#ffffff",
        "\u{00a0}#ffffff",
        "#ffffff\u{3000}",
    ] {
        let mut s = ok_text.clone();
        if let VectorContentSpec::Text(ref mut t) = s.content {
            t.color_hex = bad_hex.to_string();
        }
        assert!(s.validate().is_err(), "color_hex must reject {bad_hex:?}");

        let mut so = ok_text.clone();
        if let VectorContentSpec::Text(ref mut t) = so.content {
            t.outline_color_hex = Some(bad_hex.to_string());
        }
        assert!(
            so.validate().is_err(),
            "outline_color_hex must reject {bad_hex:?}"
        );
    }

    for bad_num in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 1e308, -1.0] {
        let mut s1 = ok_text.clone();
        if let VectorContentSpec::Text(ref mut t) = s1.content {
            t.font_size = bad_num;
        }
        assert!(s1.validate().is_err());
        let mut s2 = ok_text.clone();
        if let VectorContentSpec::Text(ref mut t) = s2.content {
            t.line_height = bad_num;
        }
        assert!(s2.validate().is_err());
        let mut s3 = ok_text.clone();
        if let VectorContentSpec::Text(ref mut t) = s3.content {
            t.outline_width = bad_num;
        }
        assert!(s3.validate().is_err());
    }
    for zero_field in [0.0, -0.0] {
        let mut sf = ok_text.clone();
        if let VectorContentSpec::Text(ref mut t) = sf.content {
            t.font_size = zero_field;
        }
        assert!(sf.validate().is_err());
        let mut sl = ok_text.clone();
        if let VectorContentSpec::Text(ref mut t) = sl.content {
            t.line_height = zero_field;
        }
        assert!(sl.validate().is_err());
    }

    // 図形仕様: 塗り/線双方未指定・不正色・f32溢れ・寸法範囲
    let mut empty_paint = ok_shape.clone();
    if let VectorContentSpec::Shape(ref mut sh) = empty_paint.content {
        sh.fill_hex = None;
        sh.stroke_hex = None;
    }
    assert!(empty_paint.validate().is_err());

    for bad_hex in [
        "bad",
        "#12",
        "#1234",
        "#12345",
        "#fff\n",
        "\t#fff",
        "\u{feff}#fff",
        "\u{2028}#ffffff",
        "\u{00a0}#ffffff",
        "#ffffff\u{3000}",
    ] {
        let mut sf = ok_shape.clone();
        if let VectorContentSpec::Shape(ref mut sh) = sf.content {
            sh.fill_hex = Some(bad_hex.to_string());
        }
        assert!(
            sf.validate().is_err(),
            "shape fill_hex must reject {bad_hex:?}"
        );
        let mut ss = ok_shape.clone();
        if let VectorContentSpec::Shape(ref mut sh) = ss.content {
            sh.stroke_hex = Some(bad_hex.to_string());
        }
        assert!(
            ss.validate().is_err(),
            "shape stroke_hex must reject {bad_hex:?}"
        );
    }

    for bad_num in [f64::NAN, f64::INFINITY, -0.1, 1e308] {
        let mut s1 = ok_shape.clone();
        if let VectorContentSpec::Shape(ref mut sh) = s1.content {
            sh.stroke_width = bad_num;
        }
        assert!(s1.validate().is_err());
        let mut s2 = ok_shape.clone();
        if let VectorContentSpec::Shape(ref mut sh) = s2.content {
            sh.corner_radius = bad_num;
        }
        assert!(s2.validate().is_err());
    }

    for (w, h, ok) in [
        (Some(0), Some(10), false),
        (Some(10), Some(0), false),
        (Some(16_385), Some(10), false),
        (Some(10), Some(16_385), false),
        (Some(1), Some(16_384), true),
    ] {
        let mut s = ok_shape.clone();
        if let VectorContentSpec::Shape(ref mut sh) = s.content {
            sh.width_px = w;
            sh.height_px = h;
        }
        assert_eq!(s.validate().is_ok(), ok);
    }

    // serde ラウンドトリップ（省略可能項目欠落 JSON を含む）
    let text_rt: VectorLayerSpec =
        serde_json::from_str(&serde_json::to_string(&ok_text).unwrap()).unwrap();
    assert_eq!(text_rt, ok_text);
    let shape_rt: VectorLayerSpec =
        serde_json::from_str(&serde_json::to_string(&ok_shape).unwrap()).unwrap();
    assert_eq!(shape_rt, ok_shape);

    let legacy_shape: VectorLayerSpec = serde_json::from_str(
        r##"{"layout_width":100,"layout_height":100,"content":{"type":"shape","fill_hex":"#fff"}}"##,
    )
    .unwrap();
    assert!(legacy_shape.validate().is_ok());
}

/// S5: ベクター配置・行配置・文字塗りの数値安全・-0.0・決定性・後方互換
#[test]
fn s5_vector_placement_line_plan_and_text_paint_safety() {
    // 1. VectorPlacement: 相殺倍率・大倍率・退化/極大移動・-0.0
    let cancel_vp = VectorPlacement::new(
        64,
        64,
        64,
        64,
        &LayerTransformSpec {
            scale_x: 1e20,
            scale_y: 1e-20,
            ..Default::default()
        },
    );
    assert!(cancel_vp.mean_scale().is_finite());
    assert!(
        (cancel_vp.mean_scale() - 1.0).abs() < 1e-4,
        "1e20 * 1e-20 geometric mean must stay ~1.0 (got {})",
        cancel_vp.mean_scale()
    );

    let huge_vp = VectorPlacement::new(
        64,
        64,
        64,
        64,
        &LayerTransformSpec {
            scale_x: 1e20,
            scale_y: 1e20,
            ..Default::default()
        },
    );
    assert!(huge_vp.mean_scale().is_finite());
    assert!(huge_vp.mean_scale() > 1e19);
    let (hcx, hcy) = huge_vp.map(32.0, 32.0);
    assert!(hcx.is_finite() && hcy.is_finite());

    let mask = core_glyph_mask(32, 32);
    let mask64 = core_glyph_mask(64, 64);
    let text_spec = TextRenderSpec {
        text: "あ".to_string(),
        font_family: "Sans".to_string(),
        font_size: 20.0,
        color_hex: "#ffffff".to_string(),
        align: TextAlignSpec::Center,
        line_height: 1.2,
        outline_color_hex: Some("#ff0000".to_string()),
        outline_width: 4.0,
    };
    let shape_spec = ShapeRenderSpec {
        kind: ShapeKindSpec::Rectangle,
        fill_hex: Some("#00ff00".to_string()),
        stroke_hex: Some("#ff0000".to_string()),
        stroke_width: 2.0,
        corner_radius: 0.0,
        width_px: Some(12),
        height_px: Some(12),
    };
    let huge_shape = render_shape_layer(&shape_spec, &huge_vp).expect("huge scale shape");
    assert!(huge_shape.all_pixels_finite());
    let huge_text = paint_text_layer(&mask64, &text_spec, &huge_vp).expect("huge scale text");
    assert!(huge_text.all_pixels_finite());

    for tr in [
        LayerTransformSpec {
            scale_x: 0.0,
            scale_y: 1.0,
            ..Default::default()
        },
        LayerTransformSpec {
            scale_x: -1.0,
            scale_y: 1.0,
            ..Default::default()
        },
        LayerTransformSpec {
            scale_x: f64::NAN,
            scale_y: 1.0,
            ..Default::default()
        },
        LayerTransformSpec {
            scale_x: 1e-40,
            scale_y: 1e-40,
            ..Default::default()
        },
        LayerTransformSpec {
            offset_x: 1e40,
            ..Default::default()
        },
        LayerTransformSpec {
            rotation_deg: f64::NAN,
            ..Default::default()
        },
    ] {
        let vp = VectorPlacement::new(32, 32, 32, 32, &tr);
        let ms = vp.mean_scale();
        assert!(ms.is_finite() && ms >= 0.0 && !ms.is_sign_negative());
        if tr.offset_x == 1e40 {
            let (mx, _) = vp.map(16.0, 16.0);
            assert!(
                !mx.is_finite(),
                "offset_x=1e40 must stay non-finite in map instead of faking center"
            );
            assert_all_transparent(
                &render_shape_layer(&shape_spec, &vp).expect("ext shape"),
                "ext offset shape",
            );
            assert_all_transparent(
                &paint_text_layer(&mask, &text_spec, &vp).expect("ext text"),
                "ext offset text",
            );
        } else if tr.scale_x == -1.0 {
            let flip_vp = VectorPlacement::new(
                32,
                32,
                32,
                32,
                &LayerTransformSpec {
                    scale_x: 1.0,
                    scale_y: 1.0,
                    flip_x: true,
                    ..Default::default()
                },
            );
            let neg_shape = render_shape_layer(&shape_spec, &vp).expect("neg scale shape");
            assert!(neg_shape.all_pixels_finite());
            assert_eq!(
                neg_shape.to_rgba8(),
                render_shape_layer(&shape_spec, &flip_vp)
                    .expect("flip shape")
                    .to_rgba8()
            );
            assert!(paint_text_layer(&mask, &text_spec, &vp)
                .expect("neg scale text")
                .all_pixels_finite());
        } else {
            assert_all_transparent(
                &render_shape_layer(&shape_spec, &vp).expect("deg shape"),
                "deg shape",
            );
            assert_all_transparent(
                &paint_text_layer(&mask, &text_spec, &vp).expect("deg text"),
                "deg text",
            );
        }
    }

    // -0.0 入力で map / mean_scale が +0.0 を返す
    let neg0_vp = VectorPlacement::new(
        0,
        0,
        0,
        0,
        &LayerTransformSpec {
            offset_x: -0.0,
            offset_y: -0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotation_deg: -0.0,
            flip_x: false,
            flip_y: false,
        },
    );
    let (zmx, zmy) = neg0_vp.map(-0.0, -0.0);
    assert_pos_zero_f32(zmx, "neg0_vp.map.x");
    assert_pos_zero_f32(zmy, "neg0_vp.map.y");
    assert!(!neg0_vp.mean_scale().is_sign_negative());

    // 2. split_text_lines
    assert_eq!(split_text_lines(""), vec![""]);
    assert_eq!(split_text_lines("a\nb\r\nc\n"), vec!["a", "b", "c", ""]);

    // 3. plan_text_lines: 空・整列順序・-0.0・極端非有限
    assert!(plan_text_lines(&text_spec, 100, 100, &[], 10.0, -2.0).is_empty());
    let left_x = plan_text_lines(
        &TextRenderSpec {
            align: TextAlignSpec::Left,
            ..text_spec.clone()
        },
        100,
        100,
        &[20.0],
        10.0,
        -2.0,
    )[0]
    .origin_x;
    let center_x = plan_text_lines(&text_spec, 100, 100, &[20.0], 10.0, -2.0)[0].origin_x;
    let right_x = plan_text_lines(
        &TextRenderSpec {
            align: TextAlignSpec::Right,
            ..text_spec.clone()
        },
        100,
        100,
        &[20.0],
        10.0,
        -2.0,
    )[0]
    .origin_x;
    assert!(left_x < center_x && center_x < right_x);

    let neg0_plan = plan_text_lines(
        &TextRenderSpec {
            align: TextAlignSpec::Left,
            font_size: -0.0,
            line_height: -0.0,
            ..text_spec.clone()
        },
        0,
        0,
        &[-0.0],
        -0.0,
        -0.0,
    );
    assert_pos_zero_f32(neg0_plan[0].origin_x, "neg0_plan.origin_x");
    assert_pos_zero_f32(neg0_plan[0].baseline_y, "neg0_plan.baseline_y");

    let extreme_plan = plan_text_lines(
        &TextRenderSpec {
            font_size: 1e200,
            line_height: f64::NAN,
            ..text_spec.clone()
        },
        128,
        128,
        &[f32::INFINITY, f32::NAN],
        f32::NEG_INFINITY,
        f32::INFINITY,
    );
    assert!(extreme_plan
        .iter()
        .all(|p| p.origin_x.is_finite() && p.baseline_y.is_finite()));

    // 4. paint_text_layer: 寸法ゼロ / 不一致拒否、-0.0 互換、決定性、後方互換
    let vp_zero_w = VectorPlacement::new(0, 16, 0, 16, &LayerTransformSpec::default());
    let vp_zero_h = VectorPlacement::new(16, 0, 16, 0, &LayerTransformSpec::default());
    assert!(matches!(
        paint_text_layer(
            &TextCoverageMask {
                width: 0,
                height: 16,
                coverage: Vec::new(),
            },
            &text_spec,
            &vp_zero_w
        ),
        Err(RenderError::InvalidRequest(_))
    ));
    assert!(matches!(
        paint_text_layer(
            &TextCoverageMask {
                width: 16,
                height: 0,
                coverage: Vec::new(),
            },
            &text_spec,
            &vp_zero_h
        ),
        Err(RenderError::InvalidRequest(_))
    ));

    let vp32 = VectorPlacement::new(32, 32, 32, 32, &LayerTransformSpec::default());
    assert!(matches!(
        paint_text_layer(
            &TextCoverageMask {
                width: 32,
                height: 32,
                coverage: vec![0.0; 10],
            },
            &text_spec,
            &vp32
        ),
        Err(RenderError::InvalidRequest(_))
    ));

    // -0.0 coverage は +0.0 と完全一致（縁取りあり・なし双方）
    let neg0_mask = TextCoverageMask {
        width: 32,
        height: 32,
        coverage: vec![-0.0_f32; 32 * 32],
    };
    let pos0_mask = TextCoverageMask {
        width: 32,
        height: 32,
        coverage: vec![0.0_f32; 32 * 32],
    };
    for outline_w in [0.0, 4.0] {
        let spec = TextRenderSpec {
            outline_width: outline_w,
            ..text_spec.clone()
        };
        let a = paint_text_layer(&neg0_mask, &spec, &vp32).expect("neg0 mask");
        let b = paint_text_layer(&pos0_mask, &spec, &vp32).expect("pos0 mask");
        assert!(a.all_pixels_finite());
        assert_eq!(a.to_rgba8(), b.to_rgba8());
    }

    // 決定性
    let r1 = paint_text_layer(&mask, &text_spec, &vp32)
        .expect("run1")
        .to_rgba8();
    let r2 = paint_text_layer(&mask, &text_spec, &vp32)
        .expect("run2")
        .to_rgba8();
    assert_eq!(r1, r2);

    // 後方互換: 芯画素あり + 過大 outline_width で四隅を縁取り色で塗る（681契約）
    for huge_outline in [1e20_f64, f64::MAX] {
        let out = paint_text_layer(
            &mask,
            &TextRenderSpec {
                outline_width: huge_outline,
                ..text_spec.clone()
            },
            &vp32,
        )
        .expect("huge outline compat");
        let corner = out.sample_srgb_pixel(0, 0).expect("corner");
        assert!(
            corner[0] >= 240 && corner[1] <= 10 && corner[3] == 255,
            "681 compat outline={huge_outline} corner must be red: {corner:?}"
        );
    }

    // 不正色フォールバックで有限描画
    let bad_hex_out = paint_text_layer(
        &mask,
        &TextRenderSpec {
            color_hex: "invalid".to_string(),
            outline_color_hex: Some("invalid".to_string()),
            ..text_spec
        },
        &vp32,
    )
    .expect("bad hex fallback");
    assert!(bad_hex_out.all_pixels_finite());
}

/// S6: ベクター図形ラスタライズの有限過大線幅・ゼロ寸法・退化形状・決定性
#[test]
fn s6_render_shape_layer_finite_huge_stroke_zero_dims_and_determinism() {
    let vp32 = VectorPlacement::new(32, 32, 32, 32, &LayerTransformSpec::default());

    // 1. Rectangle / RoundedRect / Ellipse: 500.0 は描画、501.0 / 1e10 / 1e38 は無効扱い（全透明）
    for kind in [
        ShapeKindSpec::Rectangle,
        ShapeKindSpec::RoundedRect,
        ShapeKindSpec::Ellipse,
    ] {
        let at_max = render_shape_layer(
            &ShapeRenderSpec {
                kind,
                fill_hex: None,
                stroke_hex: Some("#ff0000".to_string()),
                stroke_width: 500.0,
                corner_radius: 4.0,
                width_px: None,
                height_px: None,
            },
            &vp32,
        )
        .expect("max stroke");
        assert_eq!(
            at_max.sample_srgb_pixel(0, 0).expect("corner")[3],
            255,
            "{kind:?} stroke_width=500.0 must cover corner on 32x32"
        );

        let control = render_shape_layer(
            &ShapeRenderSpec {
                kind,
                fill_hex: None,
                stroke_hex: Some("#ff0000".to_string()),
                stroke_width: 4.0,
                corner_radius: 4.0,
                width_px: None,
                height_px: None,
            },
            &vp32,
        )
        .expect("control stroke");
        assert_eq!(control.sample_srgb_pixel(0, 0).expect("corner")[3], 0);
        assert!(control
            .to_rgba8()
            .as_chunks::<4>()
            .0
            .iter()
            .any(|p| p[3] > 200));

        for over_sw in [501.0_f64, 1e10, 1e38] {
            let out = render_shape_layer(
                &ShapeRenderSpec {
                    kind,
                    fill_hex: None,
                    stroke_hex: Some("#ff0000".to_string()),
                    stroke_width: over_sw,
                    corner_radius: 4.0,
                    width_px: None,
                    height_px: None,
                },
                &vp32,
            )
            .expect("over max stroke");
            assert_all_transparent(&out, &format!("{kind:?} stroke_width={over_sw}"));
        }
    }

    // Line: 500.0 は四隅まで描画、501.0 / 1e10 / 1e38 は DEFAULT_LINE_WIDTH=2.0 と完全一致
    let line_at_max = render_shape_layer(
        &ShapeRenderSpec {
            kind: ShapeKindSpec::Line,
            fill_hex: None,
            stroke_hex: Some("#ff0000".to_string()),
            stroke_width: 500.0,
            corner_radius: 0.0,
            width_px: None,
            height_px: None,
        },
        &vp32,
    )
    .expect("line 500");
    assert_eq!(line_at_max.sample_srgb_pixel(0, 0).expect("corner")[3], 255);

    let line_default = render_shape_layer(
        &ShapeRenderSpec {
            kind: ShapeKindSpec::Line,
            fill_hex: None,
            stroke_hex: Some("#ff0000".to_string()),
            stroke_width: 2.0,
            corner_radius: 0.0,
            width_px: None,
            height_px: None,
        },
        &vp32,
    )
    .expect("line 2.0")
    .to_rgba8();
    assert_eq!(line_default[3], 0);
    assert_eq!(line_default[((16 * 32 + 16) * 4) + 3], 255);

    for over_sw in [501.0_f64, 1e10, 1e38] {
        let out = render_shape_layer(
            &ShapeRenderSpec {
                kind: ShapeKindSpec::Line,
                fill_hex: None,
                stroke_hex: Some("#ff0000".to_string()),
                stroke_width: over_sw,
                corner_radius: 0.0,
                width_px: None,
                height_px: None,
            },
            &vp32,
        )
        .expect("line over max")
        .to_rgba8();
        assert_eq!(
            out, line_default,
            "Line stroke_width={over_sw} must fall back to DEFAULT_LINE_WIDTH=2.0"
        );
    }

    // 2. 明示ゼロ寸法: 奇数 15x15 キャンバス上でも中央ドットが残らない
    let vp15 = VectorPlacement::new(15, 15, 15, 15, &LayerTransformSpec::default());
    for kind in [
        ShapeKindSpec::Rectangle,
        ShapeKindSpec::RoundedRect,
        ShapeKindSpec::Ellipse,
        ShapeKindSpec::Line,
    ] {
        for (wpx, hpx) in [(Some(0), Some(10)), (Some(10), Some(0)), (Some(0), Some(0))] {
            let fill_out = render_shape_layer(
                &ShapeRenderSpec {
                    kind,
                    fill_hex: Some("#ffffff".to_string()),
                    stroke_hex: None,
                    stroke_width: 0.0,
                    corner_radius: 2.0,
                    width_px: wpx,
                    height_px: hpx,
                },
                &vp15,
            )
            .expect("zero dim fill");
            assert_all_transparent(&fill_out, &format!("{kind:?} fill {wpx:?}x{hpx:?}"));

            let stroke_out = render_shape_layer(
                &ShapeRenderSpec {
                    kind,
                    fill_hex: None,
                    stroke_hex: Some("#ff0000".to_string()),
                    stroke_width: 4.0,
                    corner_radius: 2.0,
                    width_px: wpx,
                    height_px: hpx,
                },
                &vp15,
            )
            .expect("zero dim stroke");
            assert_all_transparent(&stroke_out, &format!("{kind:?} stroke {wpx:?}x{hpx:?}"));
        }
    }

    // 3. corner_radius = -0.0 と 0.0 の一致
    let rr_pos0 = render_shape_layer(
        &ShapeRenderSpec {
            kind: ShapeKindSpec::RoundedRect,
            fill_hex: Some("#ffffff".to_string()),
            stroke_hex: None,
            stroke_width: 0.0,
            corner_radius: 0.0,
            width_px: Some(20),
            height_px: Some(20),
        },
        &vp32,
    )
    .expect("rr +0.0")
    .to_rgba8();
    let rr_neg0 = render_shape_layer(
        &ShapeRenderSpec {
            kind: ShapeKindSpec::RoundedRect,
            fill_hex: Some("#ffffff".to_string()),
            stroke_hex: None,
            stroke_width: 0.0,
            corner_radius: -0.0,
            width_px: Some(20),
            height_px: Some(20),
        },
        &vp32,
    )
    .expect("rr -0.0");
    assert!(rr_neg0.all_pixels_finite());
    assert_eq!(rr_neg0.to_rgba8(), rr_pos0);

    // 4. 縦長・横長 Line、塗り/線双方未指定、不正色フォールバック、極端変形、決定性
    let v_line = render_shape_layer(
        &ShapeRenderSpec {
            kind: ShapeKindSpec::Line,
            fill_hex: None,
            stroke_hex: Some("#00ff00".to_string()),
            stroke_width: 2.0,
            corner_radius: 0.0,
            width_px: Some(4),
            height_px: Some(20),
        },
        &vp32,
    )
    .expect("vertical line");
    assert!(v_line.sample_srgb_pixel(16, 8).expect("top")[3] > 200);
    assert_eq!(v_line.sample_srgb_pixel(8, 16).expect("side")[3], 0);

    let h_line = render_shape_layer(
        &ShapeRenderSpec {
            kind: ShapeKindSpec::Line,
            fill_hex: None,
            stroke_hex: Some("#00ff00".to_string()),
            stroke_width: 2.0,
            corner_radius: 0.0,
            width_px: Some(20),
            height_px: Some(4),
        },
        &vp32,
    )
    .expect("horizontal line");
    assert!(h_line.sample_srgb_pixel(8, 16).expect("left")[3] > 200);
    assert_eq!(h_line.sample_srgb_pixel(16, 8).expect("top")[3], 0);

    let empty_shape = render_shape_layer(
        &ShapeRenderSpec {
            kind: ShapeKindSpec::Rectangle,
            fill_hex: None,
            stroke_hex: None,
            stroke_width: 4.0,
            corner_radius: 0.0,
            width_px: Some(12),
            height_px: Some(12),
        },
        &vp32,
    )
    .expect("empty shape");
    assert_all_transparent(&empty_shape, "empty shape");

    let bad_hex_shape = render_shape_layer(
        &ShapeRenderSpec {
            kind: ShapeKindSpec::Ellipse,
            fill_hex: Some("not-hex".to_string()),
            stroke_hex: Some("bad".to_string()),
            stroke_width: 2.0,
            corner_radius: 0.0,
            width_px: Some(16),
            height_px: Some(16),
        },
        &vp32,
    )
    .expect("bad hex shape");
    assert!(bad_hex_shape.all_pixels_finite());

    let ext_tr_vp = VectorPlacement::new(
        32,
        32,
        32,
        32,
        &LayerTransformSpec {
            scale_x: 1e10,
            scale_y: 1.0,
            rotation_deg: 45.0,
            flip_x: true,
            ..Default::default()
        },
    );
    let ext_spec = ShapeRenderSpec {
        kind: ShapeKindSpec::RoundedRect,
        fill_hex: Some("#3366ff".to_string()),
        stroke_hex: Some("#ffffff".to_string()),
        stroke_width: 2.0,
        corner_radius: 4.0,
        width_px: Some(16),
        height_px: Some(16),
    };
    let e1_canvas = render_shape_layer(&ext_spec, &ext_tr_vp).expect("ext1");
    assert!(e1_canvas.all_pixels_finite());
    let e1 = e1_canvas.to_rgba8();
    let e2_canvas = render_shape_layer(&ext_spec, &ext_tr_vp).expect("ext2");
    assert!(e2_canvas.all_pixels_finite());
    let e2 = e2_canvas.to_rgba8();
    assert_eq!(e1, e2);
}
