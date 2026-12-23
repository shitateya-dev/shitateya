//! 利用者シナリオ: 定型編集レシピ生成と音声信号処理ドメインの境界・文字列衛生・数値安全性強化（Issue #1197）。

use std::collections::HashSet;
use std::f64::consts::PI;

use serde_json::{json, Number, Value};
use shitateya_core::features::agent_bridge::domain::editing_recipes::{
    build_editing_recipes, validate_editing_recipes_catalog, EditingRecipe, EditingRecipeCategory,
    RecipeCanvasPreset, RecipeStep, MAX_RECIPE_CANVAS_DIMENSION, MAX_RECIPE_FPS,
    MAX_RECIPE_TIME_MS,
};
use shitateya_core::features::agent_bridge::domain::AgentBridgeError;
use shitateya_core::features::audio_dsp::domain::{
    analyze_pcm_signal, build_ffmpeg_audio_filter_chain, builtin_audio_dsp_presets,
    compute_eq_frequency_response, standard_log_frequency_grid, AudioDspChain, AudioDspError,
    AudioDspPresetId, AutomationCurve, AutomationPoint, CompressorConfig, DelayConfig,
    DynamicsConfig, EqBand, LimiterConfig, NoiseGateConfig, NoiseReductionConfig,
    ParametricEq6Band, PitchTimeConfig, ReverbConfig, SpatialConfig,
};

// 変更前（origin/main）で実測採取した 64-bit FNV-1a 期待ハッシュ値
const BASELINE_RECIPES_FNV1A: u64 = 0xd61d_ccee_f92e_d293;
const BASELINE_FILTER_PLANS_FNV1A: u64 = 0x2f5e_4b71_6f5c_89b4;
const BASELINE_EQ_RESP_FNV1A: u64 = 0xe093_8a1b_e6b3_8759;
const BASELINE_PCM_FNV1A: u64 = 0x564e_80f2_4aaa_4a64;
const BASELINE_AUTO_FNV1A: u64 = 0x77dc_e532_b23b_96f2;

fn fnv1a_update(hash: &mut u64, bytes: &[u8]) {
    for &b in bytes {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
}

fn fnv1a_bytes(bytes: &[u8]) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325_u64;
    fnv1a_update(&mut h, bytes);
    h
}

fn hash_quantized_f64(hash: &mut u64, value: f64) {
    assert!(value.is_finite(), "baseline value must be finite: {value}");
    let scaled = value * 100_000.0;
    let rounded = scaled.round();
    assert!(
        (scaled - rounded).abs() < 0.499,
        "baseline value {value} sits too close to a 1e-5 rounding midpoint"
    );
    fnv1a_update(hash, &(rounded as i64).to_le_bytes());
}

fn hash_opt_quantized_f64(hash: &mut u64, opt: Option<f64>) {
    match opt {
        Some(v) => {
            fnv1a_update(hash, &[1]);
            hash_quantized_f64(hash, v);
        }
        None => fnv1a_update(hash, &[0]),
    }
}

fn assert_invalid_request<T: std::fmt::Debug>(res: Result<T, AgentBridgeError>, ctx: &str) {
    assert!(
        matches!(res, Err(AgentBridgeError::InvalidRequest(_))),
        "{ctx}: expected InvalidRequest, got {res:?}"
    );
}

fn assert_invalid_dsp<T: std::fmt::Debug>(res: Result<T, AudioDspError>, ctx: &str) {
    assert!(
        matches!(res, Err(AudioDspError::InvalidConfig(_))),
        "{ctx}: expected InvalidConfig, got {res:?}"
    );
}

fn minimal_valid_recipe() -> EditingRecipe {
    EditingRecipe {
        id: "sample_recipe".to_string(),
        title: "サンプル定型レシピ".to_string(),
        category: EditingRecipeCategory::Photo,
        summary: "検証用の最小レシピ".to_string(),
        recommended_canvas: RecipeCanvasPreset {
            width: 1920,
            height: 1080,
            fps: 30,
        },
        tips: vec!["戻り値の ID を後続ステップへ渡す".to_string()],
        steps: vec![RecipeStep {
            order: 1,
            tool: "create_project".to_string(),
            purpose: "プロジェクト作成".to_string(),
            sample_arguments: json!({
                "name": "Sample",
                "width": 1920,
                "height": 1080,
                "fps": 30
            }),
        }],
    }
}

/// シナリオ 1: 定型編集レシピ分類キーの文字列衛生（EditingRecipeCategory::parse_key）
#[test]
fn scenario_1_editing_recipe_category_parse_key_hygiene() {
    // 既存正常入力の維持
    for (raw, expected) in [
        (" Photo ", EditingRecipeCategory::Photo),
        ("TIMELINE", EditingRecipeCategory::Timeline),
        ("Audio", EditingRecipeCategory::Audio),
        (" subtitle\n", EditingRecipeCategory::Subtitle),
        ("photo", EditingRecipeCategory::Photo),
        ("  timeline\r\n", EditingRecipeCategory::Timeline),
    ] {
        assert_eq!(
            EditingRecipeCategory::parse_key(raw),
            Some(expected),
            "valid category key {raw:?} should parse"
        );
    }

    // 既存無効入力 + 不可視文字・非 ASCII 空白・制御文字・途中空白の拒否
    for invalid in [
        "",
        "   ",
        "写真",
        "subtitles",
        "🎬",
        "photo\u{2028}",
        "\u{2029}timeline",
        "\u{2028}",
        "\u{feff}photo",
        "photo\u{feff}",
        "\u{feff}",
        "\u{00a0}audio\u{00a0}",
        "\u{3000}subtitle\u{3000}",
        "\0photo",
        "ph\x07oto",
        "\x0bphoto",
        "\x0cphoto",
        "ph oto",
        "sub\ttitle",
        "au\ndio",
    ] {
        assert_eq!(
            EditingRecipeCategory::parse_key(invalid),
            None,
            "invalid category key {invalid:?} must be rejected"
        );
    }
}

/// シナリオ 2: 定型編集レシピ構造・キャンバス・引数検証と通常 5 レシピ出力一致
#[test]
fn scenario_2_recipe_validation_bounds_arguments_and_baseline_parity() {
    // 2.1 キャンバス境界・画素予算超過・u32 乗算オーバーフロー
    for bad in [
        RecipeCanvasPreset {
            width: 0,
            height: 1080,
            fps: 30,
        },
        RecipeCanvasPreset {
            width: 1920,
            height: 0,
            fps: 30,
        },
        RecipeCanvasPreset {
            width: 1920,
            height: 1080,
            fps: 0,
        },
        RecipeCanvasPreset {
            width: MAX_RECIPE_CANVAS_DIMENSION + 1,
            height: 1080,
            fps: 30,
        },
        RecipeCanvasPreset {
            width: 1920,
            height: MAX_RECIPE_CANVAS_DIMENSION + 1,
            fps: 30,
        },
        RecipeCanvasPreset {
            width: 1920,
            height: 1080,
            fps: MAX_RECIPE_FPS + 1,
        },
        // 軸上限以内かつ画素予算（16_384 * 8_640）上限 +1
        RecipeCanvasPreset {
            width: 16_384,
            height: 8_641,
            fps: 30,
        },
        // u32::checked_mul オーバーフロー
        RecipeCanvasPreset {
            width: u32::MAX,
            height: 2,
            fps: 30,
        },
    ] {
        assert_invalid_request(bad.validate(), &format!("bad canvas {bad:?}"));
    }

    for ok in [
        RecipeCanvasPreset {
            width: 1,
            height: 1,
            fps: 1,
        },
        RecipeCanvasPreset {
            width: 1920,
            height: 1080,
            fps: 30,
        },
        RecipeCanvasPreset {
            width: 1080,
            height: 1920,
            fps: 60,
        },
        RecipeCanvasPreset {
            width: 16_384,
            height: 8_640,
            fps: 240,
        },
    ] {
        assert!(ok.validate().is_ok(), "valid canvas {ok:?} should pass");
    }

    // 2.2 文字列衛生・識別子内空白・ステップ順序・JSON 引数型/範囲/-0.0/srt 改行規則
    let mut r = minimal_valid_recipe();
    assert!(r.validate().is_ok());

    for bad_id in [
        "",
        "   ",
        " sample",
        "sample ",
        "sample recipe",
        "sample\u{3000}id",
        "sample\0id",
        "sample\u{2028}",
        "\u{feff}sample",
    ] {
        r.id = bad_id.to_string();
        assert_invalid_request(r.validate(), &format!("bad id {bad_id:?}"));
    }
    r.id = "sample_recipe".to_string();

    for bad_text in [
        "",
        "   ",
        "ok\0bad",
        "ok\u{2028}",
        "ok\u{2029}",
        "\u{feff}ok",
    ] {
        r.title = bad_text.to_string();
        assert_invalid_request(r.validate(), &format!("bad title {bad_text:?}"));
        r.title = "タイトル".to_string();

        r.summary = bad_text.to_string();
        assert_invalid_request(r.validate(), &format!("bad summary {bad_text:?}"));
        r.summary = "概要".to_string();

        r.tips = vec![bad_text.to_string()];
        assert_invalid_request(r.validate(), &format!("bad tip {bad_text:?}"));
        r.tips = vec!["ヒント".to_string()];

        r.steps[0].purpose = bad_text.to_string();
        assert_invalid_request(r.validate(), &format!("bad purpose {bad_text:?}"));
        r.steps[0].purpose = "目的".to_string();
    }

    r.steps[0].tool = "create project".to_string();
    assert_invalid_request(r.validate(), "embedded space in tool");
    r.steps[0].tool = "create_project".to_string();

    // ステップ順序検証（空 / 0 / 重複 / 非増加 は拒否、飛び番 [1, 3] は許容）
    let mut empty_steps = minimal_valid_recipe();
    empty_steps.steps.clear();
    assert_invalid_request(empty_steps.validate(), "empty steps");

    let mut zero_order = minimal_valid_recipe();
    zero_order.steps[0].order = 0;
    assert_invalid_request(zero_order.validate(), "order 0");

    let mut dup_order = minimal_valid_recipe();
    let mut s2 = dup_order.steps[0].clone();
    dup_order.steps.push(s2.clone());
    assert_invalid_request(dup_order.validate(), "duplicate order");

    let mut desc_order = minimal_valid_recipe();
    desc_order.steps[0].order = 3;
    s2.order = 2;
    desc_order.steps.push(s2.clone());
    assert_invalid_request(desc_order.validate(), "descending order");

    let mut sparse_order = minimal_valid_recipe();
    s2.order = 3;
    sparse_order.steps.push(s2);
    assert!(
        sparse_order.validate().is_ok(),
        "sparse order [1, 3] allowed"
    );

    // 非オブジェクト引数
    for bad_root in [json!([]), json!("str"), json!(123), Value::Null] {
        let mut bad = minimal_valid_recipe();
        bad.steps[0].sample_arguments = bad_root.clone();
        assert_invalid_request(bad.validate(), &format!("non-object args {bad_root}"));
    }

    // キー衛生・文字列衛生・トップレベル srt 限定改行許可
    for bad_args in [
        json!({ "": 1 }),
        json!({ "bad key": 1 }),
        json!({ "key\u{2028}": 1 }),
        json!({ "\u{feff}key": 1 }),
        json!({ "name": "bad\nline" }),
        json!({ "name": "bad\0nul" }),
        json!({ "name": "bad\u{2029}sep" }),
        json!({ "name": "\u{feff}bom" }),
        // トップレベル srt でも NUL / BEL / U+2028 / U+2029 / U+FEFF は拒否
        json!({ "srt": "1\n00:00:00,000 --> 00:00:01,000\nhello\0" }),
        json!({ "srt": "1\n00:00:00,000 --> 00:00:01,000\nhello\u{2028}" }),
        json!({ "srt": "\u{feff}1\n00:00:00,000 --> 00:00:01,000\nhello" }),
        // ネスト内 srt は改行不可
        json!({ "nested": { "srt": "line1\nline2" } }),
    ] {
        let mut bad = minimal_valid_recipe();
        bad.steps[0].sample_arguments = bad_args.clone();
        assert_invalid_request(bad.validate(), &format!("bad string/key args {bad_args}"));
    }
    let mut ok_srt = minimal_valid_recipe();
    ok_srt.steps[0].sample_arguments =
        json!({ "srt": "1\r\n00:00:00,000 --> 00:00:02,000\r\n日本語字幕\r\n" });
    assert!(ok_srt.validate().is_ok(), "top-level srt CRLF must pass");

    // -0.0 拒否 & NaN -> Value::Null 型違反拒否 & 既知数値範囲
    let neg_zero = Value::Number(Number::from_f64(-0.0).expect("-0.0 representable"));
    let mut bad_nz = minimal_valid_recipe();
    bad_nz.steps[0].sample_arguments = json!({ "offset_x": neg_zero.clone() });
    assert_invalid_request(bad_nz.validate(), "negative zero arg");

    let mut bad_nan_null = minimal_valid_recipe();
    bad_nan_null.steps[0].sample_arguments = json!({ "font_size": f64::NAN });
    assert_invalid_request(bad_nan_null.validate(), "json!(NaN) coerced to null");

    for bad_num_args in [
        json!({ "width": 0, "height": 100 }),
        json!({ "width": 16_384, "height": 8_641 }),
        json!({ "width": 1920.5 }),
        json!({ "width": -1 }),
        json!({ "width": "1920" }),
        json!({ "fps": 0 }),
        json!({ "fps": 241 }),
        json!({ "duration_ms": 0 }),
        json!({ "duration_ms": MAX_RECIPE_TIME_MS + 1 }),
        json!({ "default_image_duration_ms": 0 }),
        json!({ "start_ms": 5_000, "end_ms": 5_000 }),
        json!({ "start_ms": 6_000, "end_ms": 5_000 }),
        json!({ "time_ms": MAX_RECIPE_TIME_MS + 1 }),
        json!({ "source_in_ms": -1 }),
        json!({ "style": { "font_size": 0.0 } }),
        json!({ "style": { "font_size": 2_000.5 } }),
        json!({ "opacity": -0.01 }),
        json!({ "style": { "background_opacity": 1.01 } }),
        json!({ "intensity": true }),
        json!({ "offset_x": 16_385.0 }),
        json!({ "pan_y": -16_385.0 }),
        json!({ "scale_x": 0.0 }),
        json!({ "zoom": 100.1 }),
    ] {
        let mut bad = minimal_valid_recipe();
        bad.steps[0].sample_arguments = bad_num_args.clone();
        assert_invalid_request(bad.validate(), &format!("bad numeric args {bad_num_args}"));
    }

    // 実在ツールの種別別正当範囲（add_clip_effect / add_layer_effect stroke / set_selection）
    for (tool, ok_args) in [
        (
            "add_clip_effect",
            json!({ "kind": "border", "intensity": 8.0 }),
        ),
        (
            "add_clip_effect",
            json!({ "kind": "border", "intensity": 128.0 }),
        ),
        (
            "add_clip_effect",
            json!({ "kind": "gaussian_blur", "intensity": 50.0 }),
        ),
        (
            "add_clip_effect",
            json!({ "kind": "speed", "intensity": 8.0 }),
        ),
        (
            "add_clip_effect",
            json!({ "kind": "speed", "intensity": 0.1 }),
        ),
        (
            "add_clip_effect",
            json!({ "kind": "chroma_key", "intensity": 0.01 }),
        ),
        (
            "add_layer_effect",
            json!({ "type": "stroke", "width": 2.5, "color_hex": "#ffffff", "opacity": 1.0 }),
        ),
        (
            "add_layer_effect",
            json!({ "type": "stroke", "width": 0.0, "color_hex": "#000000", "opacity": 0.5 }),
        ),
        ("set_selection", json!({ "width": 480.5, "height": 320.0 })),
        (
            "set_selection",
            json!({ "selection": { "width": 128.25, "height": 64.5 } }),
        ),
    ] {
        let mut ok_recipe = minimal_valid_recipe();
        ok_recipe.steps[0].tool = tool.to_string();
        ok_recipe.steps[0].sample_arguments = ok_args.clone();
        assert!(
            ok_recipe.validate().is_ok(),
            "valid tool args for {tool} rejected: {ok_args}"
        );
    }

    for (tool, bad_args) in [
        (
            "add_clip_effect",
            json!({ "kind": "border", "intensity": 128.1 }),
        ),
        (
            "add_clip_effect",
            json!({ "kind": "gaussian_blur", "intensity": 50.1 }),
        ),
        (
            "add_clip_effect",
            json!({ "kind": "speed", "intensity": 0.09 }),
        ),
        (
            "add_clip_effect",
            json!({ "kind": "speed", "intensity": 8.1 }),
        ),
        (
            "add_clip_effect",
            json!({ "kind": "chroma_key", "intensity": 0.005 }),
        ),
        (
            "add_clip_effect",
            json!({ "kind": "vignette", "intensity": 1.1 }),
        ),
        (
            "add_layer_effect",
            json!({ "type": "stroke", "width": 256.1 }),
        ),
        (
            "add_layer_effect",
            json!({ "type": "stroke", "width": -0.5 }),
        ),
        (
            "add_layer_effect",
            json!({ "type": "stroke", "width": neg_zero.clone() }),
        ),
        ("set_selection", json!({ "width": 0.0, "height": 100.0 })),
        (
            "set_selection",
            json!({ "width": 16_384.5, "height": 100.0 }),
        ),
        (
            "set_selection",
            json!({ "selection": { "width": 100.0, "height": -1.0 } }),
        ),
        (
            "set_selection",
            json!({ "width": f64::NAN, "height": 100.0 }),
        ),
    ] {
        let mut bad_recipe = minimal_valid_recipe();
        bad_recipe.steps[0].tool = tool.to_string();
        bad_recipe.steps[0].sample_arguments = bad_args.clone();
        assert_invalid_request(
            bad_recipe.validate(),
            &format!("out-of-range tool args for {tool}: {bad_args}"),
        );
    }

    // 2.3 カタログ重複 ID 拒否 & 標準 5 レシピ完全一致検証
    let dup_catalog = vec![minimal_valid_recipe(), minimal_valid_recipe()];
    assert_invalid_request(
        validate_editing_recipes_catalog(&dup_catalog),
        "duplicate recipe ids in catalog",
    );

    let recipes = build_editing_recipes();
    assert_eq!(recipes.len(), 5);
    validate_editing_recipes_catalog(&recipes).expect("canonical 5 recipes must validate");

    let mut seen_ids = HashSet::new();
    for recipe in &recipes {
        assert!(seen_ids.insert(recipe.id.as_str()));
        for (idx, step) in recipe.steps.iter().enumerate() {
            assert_eq!(
                step.order,
                (idx + 1) as u32,
                "recipe '{}' step order must be contiguous from 1",
                recipe.id
            );
            if step.tool == "create_project" {
                assert_eq!(
                    step.sample_arguments["width"].as_u64(),
                    Some(u64::from(recipe.recommended_canvas.width))
                );
                assert_eq!(
                    step.sample_arguments["height"].as_u64(),
                    Some(u64::from(recipe.recommended_canvas.height))
                );
                assert_eq!(
                    step.sample_arguments["fps"].as_u64(),
                    Some(u64::from(recipe.recommended_canvas.fps))
                );
            }
        }
    }

    let recipes_json = serde_json::to_string(&recipes).expect("serialize recipes");
    let recipes_hash = fnv1a_bytes(recipes_json.as_bytes());
    assert_eq!(
        recipes_hash, BASELINE_RECIPES_FNV1A,
        "canonical editing recipes output drifted from origin/main baseline"
    );
}

/// シナリオ 3: EQ 有効判定・極小ナイキスト／逆転境界拒否と DSP 設定境界検証
#[test]
fn scenario_3_audio_dsp_eq_effectiveness_and_validation_bounds() {
    // 3.1 EqBand::is_effective
    for bad_hpf in [
        EqBand::high_pass(f64::NAN, 0.707, true),
        EqBand::high_pass(f64::INFINITY, 0.707, true),
        EqBand::high_pass(f64::NEG_INFINITY, 0.707, true),
        EqBand::high_pass(0.0, 0.707, true),
        EqBand::high_pass(-0.0, 0.707, true),
        EqBand::high_pass(-80.0, 0.707, true),
        EqBand::high_pass(80.0, f64::NAN, true),
        EqBand::high_pass(80.0, f64::INFINITY, true),
        EqBand::high_pass(80.0, 0.0, true),
        EqBand::high_pass(80.0, -0.0, true),
        EqBand::high_pass(80.0, -1.0, true),
    ] {
        assert!(
            !bad_hpf.is_effective(),
            "bad HPF must not be effective: {bad_hpf:?}"
        );
    }
    let mut hpf_nan_gain = EqBand::high_pass(80.0, 0.707, true);
    hpf_nan_gain.gain_db = f64::NAN;
    assert!(!hpf_nan_gain.is_effective());
    hpf_nan_gain.gain_db = f64::INFINITY;
    assert!(!hpf_nan_gain.is_effective());

    for bad_band in [
        EqBand::low_shelf(120.0, f64::INFINITY, 0.707, true),
        EqBand::peak(1_000.0, f64::NEG_INFINITY, 1.0, true),
        EqBand::peak(1_000.0, f64::NAN, 1.0, true),
        EqBand::peak(1_000.0, -0.0, 1.0, true),
        EqBand::peak(f64::NAN, 3.0, 1.0, true),
        EqBand::high_shelf(8_000.0, 3.0, 0.0, true),
        EqBand::high_shelf(8_000.0, 3.0, f64::INFINITY, true),
    ] {
        assert!(
            !bad_band.is_effective(),
            "bad band must not be effective: {bad_band:?}"
        );
    }

    assert!(EqBand::high_pass(80.0, 0.707, true).is_effective());
    assert!(!EqBand::high_pass(80.0, 0.707, false).is_effective());
    assert!(EqBand::peak(1_000.0, 0.5, 1.0, true).is_effective());
    assert!(!EqBand::peak(1_000.0, 1e-5, 1.0, true).is_effective());
    assert!(!EqBand::peak(1_000.0, 3.0, 1.0, false).is_effective());

    // 3.2 極小ナイキスト周波数・範囲逆転の明示的拒否
    let band = EqBand::peak(1_000.0, 0.0, 1.0, true);
    for low_nyq in [10.0, 20.0] {
        let err = band
            .validate(0, low_nyq)
            .expect_err("too-low nyquist must fail");
        let msg = err.to_string();
        assert!(
            msg.contains("too low") && !msg.contains("20..="),
            "expected explicit low-nyquist error instead of inverted range, got: {msg}"
        );
    }

    let eq = ParametricEq6Band::default();
    for bad_sr in [0_u32, 7_999, 192_001, u32::MAX] {
        assert_invalid_dsp(eq.validate(bad_sr), &format!("eq sr={bad_sr}"));
        let chain = AudioDspChain {
            sample_rate_hz: bad_sr,
            ..AudioDspChain::default()
        };
        assert_invalid_dsp(chain.validate(), &format!("chain sr={bad_sr}"));
    }

    // 空・無効カーブに対する非有限・逆転境界拒否
    let empty_curve = AutomationCurve::default();
    for (min_v, max_v) in [
        (10.0, -10.0),
        (f64::NAN, 1.0),
        (0.0, f64::NAN),
        (f64::NEG_INFINITY, 1.0),
        (0.0, f64::INFINITY),
    ] {
        assert_invalid_dsp(
            empty_curve.validate("vol", min_v, max_v),
            &format!("empty curve bounds {min_v}..={max_v}"),
        );
    }

    // サブ構成の境界値許容・非有限拒否の維持
    let mut boundary_eq = ParametricEq6Band::default();
    *boundary_eq.peak_high_mid_mut() = EqBand::peak(2_500.0, 0.0, 1.0, true);
    *boundary_eq.high_shelf_mut() = EqBand::high_shelf(3_800.0, 0.0, 0.707, true);
    let boundary_chain = AudioDspChain {
        sample_rate_hz: 8_000,
        eq: boundary_eq,
        noise_reduction: NoiseReductionConfig {
            enabled: true,
            reduction_db: 48.0,
            noise_floor_db: -80.0,
            track_noise: true,
        },
        dynamics: DynamicsConfig {
            noise_gate: NoiseGateConfig {
                enabled: true,
                threshold_db: -80.0,
                ratio: 20.0,
                attack_ms: 0.1,
                release_ms: 5_000.0,
                range_db: -90.0,
            },
            compressor: CompressorConfig {
                enabled: true,
                threshold_db: -60.0,
                ratio: 20.0,
                attack_ms: 0.1,
                release_ms: 5_000.0,
                knee_db: 18.0,
                makeup_gain_db: 24.0,
                mix: 1.0,
            },
            limiter: LimiterConfig {
                enabled: true,
                ceiling_db: 0.0,
                attack_ms: 80.0,
                release_ms: 2_000.0,
            },
        },
        spatial: SpatialConfig {
            reverb: ReverbConfig {
                enabled: true,
                room_size: 1.0,
                decay_sec: 4.0,
                pre_delay_ms: 150.0,
                damping: 1.0,
                wet_mix: 1.0,
            },
            delay: DelayConfig {
                enabled: true,
                delay_ms: 2_000.0,
                feedback: 0.9,
                wet_mix: 1.0,
            },
        },
        pitch_time: PitchTimeConfig {
            enabled: true,
            pitch_semitones: 12.0,
            time_stretch: 2.0,
        },
        output_gain_db: 24.0,
        ..AudioDspChain::default()
    };
    assert!(boundary_chain.validate().is_ok());

    let mut bad_chain = boundary_chain;
    bad_chain.dynamics.compressor.ratio = f64::NAN;
    assert_invalid_dsp(bad_chain.validate(), "compressor NaN ratio");
    bad_chain.dynamics.compressor.ratio = 3.0;
    bad_chain.spatial.reverb.decay_sec = f64::INFINITY;
    assert_invalid_dsp(bad_chain.validate(), "reverb Inf decay");
    bad_chain.spatial.reverb.decay_sec = 1.0;
    bad_chain.pitch_time.time_stretch = f64::NEG_INFINITY;
    assert_invalid_dsp(bad_chain.validate(), "pitch_time -Inf stretch");
    bad_chain.pitch_time.time_stretch = 1.0;
    bad_chain.output_gain_db = 24.1;
    assert_invalid_dsp(bad_chain.validate(), "output_gain out of range");
}

/// シナリオ 4: オートメーション補間安全性、PCM 解析 dB 単調上限、破損バッファ防御、通常出力一致
#[test]
fn scenario_4_automation_safety_pcm_limits_and_baseline_parity() {
    let pos_zero_bits = 0.0_f64.to_bits();

    // 4.1 enabled: false
    let disabled = AutomationCurve {
        enabled: false,
        points: vec![AutomationPoint {
            time_ms: 0,
            value: 1.0,
        }],
    };
    assert_eq!(disabled.evaluate_at_ms(0), None);

    // 大振幅有限端点の中点オーバーフロー回避
    let wide = AutomationCurve::new(vec![
        AutomationPoint {
            time_ms: 0,
            value: -1e308,
        },
        AutomationPoint {
            time_ms: 1_000,
            value: 1e308,
        },
    ]);
    let mid = wide
        .evaluate_at_ms(500)
        .expect("wide finite curve midpoint must not overflow to None");
    assert_eq!(mid.to_bits(), pos_zero_bits, "expected +0.0 at midpoint");

    // -0.0 正規化（高速経路・フォールバック経路双方）
    let single_neg_zero = AutomationCurve::new(vec![AutomationPoint {
        time_ms: 100,
        value: -0.0,
    }]);
    for ts in [0, 100, 200] {
        assert_eq!(
            single_neg_zero.evaluate_at_ms(ts).unwrap().to_bits(),
            pos_zero_bits
        );
    }
    let both_neg_zero = AutomationCurve::new(vec![
        AutomationPoint {
            time_ms: 0,
            value: -0.0,
        },
        AutomationPoint {
            time_ms: 1_000,
            value: -0.0,
        },
    ]);
    assert_eq!(
        both_neg_zero.evaluate_at_ms(500).unwrap().to_bits(),
        pos_zero_bits
    );
    let mixed_zero = AutomationCurve::new(vec![
        AutomationPoint {
            time_ms: 0,
            value: -0.0,
        },
        AutomationPoint {
            time_ms: 1_000,
            value: 0.0,
        },
    ]);
    assert_eq!(
        mixed_zero.evaluate_at_ms(0).unwrap().to_bits(),
        pos_zero_bits
    );
    assert_eq!(
        mixed_zero.evaluate_at_ms(500).unwrap().to_bits(),
        pos_zero_bits
    );
    let fallback_single_neg_zero = AutomationCurve::new(vec![
        AutomationPoint {
            time_ms: 0,
            value: f64::NAN,
        },
        AutomationPoint {
            time_ms: 1_000,
            value: -0.0,
        },
    ]);
    assert_eq!(
        fallback_single_neg_zero
            .evaluate_at_ms(500)
            .unwrap()
            .to_bits(),
        pos_zero_bits
    );

    // 極端 u64 時刻 & 同値端点の無ドリフト
    let extreme_ts = AutomationCurve::new(vec![
        AutomationPoint {
            time_ms: 0,
            value: 0.3,
        },
        AutomationPoint {
            time_ms: u64::MAX,
            value: 0.3,
        },
    ]);
    for ts in [0_u64, u64::MAX / 2, u64::MAX] {
        assert_eq!(
            extreme_ts.evaluate_at_ms(ts).unwrap().to_bits(),
            0.3_f64.to_bits()
        );
    }

    // 4.2 PCM 解析の dB 上限クランプ（rms_db / peak_db / left_rms_db / right_rms_db）と破損バッファ
    for huge_val in [1e20_f32, f32::MAX] {
        let huge_buf = vec![huge_val; 4_096];
        let a = analyze_pcm_signal(&huge_buf, 48_000, 2);
        assert!(a.rms_db.is_finite() && (-120.0..=120.0).contains(&a.rms_db));
        assert!(a.peak_db.is_finite() && (-120.0..=120.0).contains(&a.peak_db));
        let l = a.left_rms_db.expect("stereo L");
        let r = a.right_rms_db.expect("stereo R");
        assert!(l.is_finite() && (-120.0..=120.0).contains(&l));
        assert!(r.is_finite() && (-120.0..=120.0).contains(&r));
    }

    let neg_zero_buf = vec![-0.0_f32; 4_096];
    let mixed_buf: Vec<f32> = (0..4_097)
        .map(|i| match i % 5 {
            0 => f32::NAN,
            1 => f32::INFINITY,
            2 => f32::NEG_INFINITY,
            3 => -0.0,
            _ => 0.25,
        })
        .collect();
    for (samples, sr, ch) in [
        (&[][..], 0_u32, 0_usize),
        (&[][..], 48_000, usize::MAX),
        (&neg_zero_buf[..], 48_000, 2),
        (&mixed_buf[..], 0, 2),
        (&mixed_buf[..], 48_000, usize::MAX),
    ] {
        let a = analyze_pcm_signal(samples, sr, ch);
        assert!(a.duration_sec.is_finite() && a.duration_sec >= 0.0);
        assert!(a.rms_db.is_finite() && (-120.0..=120.0).contains(&a.rms_db));
        assert!(a.peak_db.is_finite() && (-120.0..=120.0).contains(&a.peak_db));
        if let Some(l) = a.left_rms_db {
            assert!(l.is_finite() && (-120.0..=120.0).contains(&l));
        }
        if let Some(r) = a.right_rms_db {
            assert!(r.is_finite() && (-120.0..=120.0).contains(&r));
        }
    }

    // 4.3 変更前（origin/main）ベースラインハッシュ完全一致確認
    let presets = builtin_audio_dsp_presets();
    let plans: Vec<_> = presets
        .iter()
        .map(|p| build_ffmpeg_audio_filter_chain(&p.chain).expect("preset filter chain"))
        .collect();
    let plans_hash = fnv1a_bytes(serde_json::to_string(&plans).expect("serialize").as_bytes());
    assert_eq!(
        plans_hash, BASELINE_FILTER_PLANS_FNV1A,
        "filter plans drifted"
    );

    let grid = standard_log_frequency_grid(64);
    let mut eq_hash = 0xcbf2_9ce4_8422_2325_u64;
    for target in [AudioDspPresetId::VoiceClarity, AudioDspPresetId::Podcast] {
        let preset = presets.iter().find(|p| p.id == target).expect("preset");
        let resp = compute_eq_frequency_response(&preset.chain.eq, 48_000, &grid);
        for pt in resp {
            hash_quantized_f64(&mut eq_hash, pt.magnitude_db);
        }
    }
    assert_eq!(
        eq_hash, BASELINE_EQ_RESP_FNV1A,
        "EQ response drifted (got {eq_hash:#018x})"
    );

    let frames = 4_800usize;
    let mut pcm = Vec::with_capacity(frames * 2);
    for i in 0..frames {
        let v = (0.4 * (2.0 * PI * 440.0 * i as f64 / 48_000.0).sin()) as f32;
        pcm.push(v);
        pcm.push(v);
    }
    let analysis = analyze_pcm_signal(&pcm, 48_000, 2);
    let mut pcm_hash = 0xcbf2_9ce4_8422_2325_u64;
    hash_quantized_f64(&mut pcm_hash, analysis.duration_sec);
    hash_quantized_f64(&mut pcm_hash, analysis.rms_db);
    hash_quantized_f64(&mut pcm_hash, analysis.peak_db);
    hash_opt_quantized_f64(&mut pcm_hash, analysis.left_rms_db);
    hash_opt_quantized_f64(&mut pcm_hash, analysis.right_rms_db);
    hash_opt_quantized_f64(&mut pcm_hash, analysis.dominant_frequency_hz);
    for band in &analysis.spectrum_bands {
        hash_quantized_f64(&mut pcm_hash, band.energy_db);
    }
    assert_eq!(
        pcm_hash, BASELINE_PCM_FNV1A,
        "PCM analysis drifted (got {pcm_hash:#018x})"
    );

    let curve = AutomationCurve::new(vec![
        AutomationPoint {
            time_ms: 0,
            value: -12.0,
        },
        AutomationPoint {
            time_ms: 500,
            value: -3.0,
        },
        AutomationPoint {
            time_ms: 1_500,
            value: 0.0,
        },
        AutomationPoint {
            time_ms: 3_000,
            value: -6.0,
        },
    ]);
    let mut auto_hash = 0xcbf2_9ce4_8422_2325_u64;
    for ts in [0_u64, 250, 500, 1_000, 1_500, 2_250, 3_000, 4_000] {
        let v = curve.evaluate_at_ms(ts).expect("eval");
        fnv1a_update(&mut auto_hash, &v.to_bits().to_le_bytes());
    }
    assert_eq!(auto_hash, BASELINE_AUTO_FNV1A, "automation curve drifted");
}
