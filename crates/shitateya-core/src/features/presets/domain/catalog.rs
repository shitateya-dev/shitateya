use std::collections::BTreeMap;
use std::sync::OnceLock;

use super::{
    CreativePreset, CubicBezierCurve, PresetCategory, PresetColorTemplate, PresetEffectTemplate,
    PresetKeyframeTemplate, PresetMaskShape, PresetMaskTemplate, PresetParamValue,
    PresetSubtitleTemplate,
};

static BUILTIN_PRESET_CATALOG: OnceLock<Vec<CreativePreset>> = OnceLock::new();

fn build_builtin_presets() -> Vec<CreativePreset> {
    let mut catalog = Vec::with_capacity(35);
    catalog.extend(transition_presets());
    catalog.extend(animation_presets());
    catalog.extend(effect_and_look_presets());
    catalog.extend(crop_and_mask_presets());
    catalog.extend(subtitle_style_presets());
    catalog.extend(audio_mix_presets());
    catalog
}

fn builtin_catalog_ref() -> &'static [CreativePreset] {
    BUILTIN_PRESET_CATALOG
        .get_or_init(build_builtin_presets)
        .as_slice()
}

/// Returns the complete built-in Shitateya preset catalog (35 standard presets across
/// transitions, animations, effects, color grades, crop/masks, subtitles, and audio mix).
/// Every preset is decomposed into editable curves, parameters, keyframes, and effects.
pub fn builtin_presets() -> Vec<CreativePreset> {
    builtin_catalog_ref().to_vec()
}

pub fn find_builtin_preset(id: &str) -> Option<CreativePreset> {
    builtin_catalog_ref()
        .iter()
        .find(|preset| preset.id == id)
        .cloned()
}

pub fn is_builtin_preset_id(id: &str) -> bool {
    builtin_catalog_ref().iter().any(|preset| preset.id == id)
}

fn params(items: Vec<(&str, PresetParamValue)>) -> BTreeMap<String, PresetParamValue> {
    items.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}

fn tags(items: &[&str]) -> Vec<String> {
    items.iter().map(|t| (*t).to_string()).collect()
}

fn effect(
    kind: &str,
    intensity: f64,
    color_hex: Option<&str>,
    secondary: Option<f64>,
) -> PresetEffectTemplate {
    PresetEffectTemplate {
        kind: kind.to_string(),
        enabled: true,
        intensity,
        color_hex: color_hex.map(str::to_string),
        secondary,
        params: BTreeMap::new(),
    }
}

fn transition_presets() -> Vec<CreativePreset> {
    vec![
        CreativePreset {
            id: "builtin_transition_cross_dissolve".to_string(),
            name: "クロスディゾルブ".to_string(),
            category: PresetCategory::Transition,
            is_builtin: true,
            tags: tags(&["transition", "dissolve", "smooth", "クロスディゾルブ"]),
            description: "前後のクリップを滑らかな不透明度ブレンドで自然につなぐ定番トランジション".to_string(),
            duration_ms: Some(500),
            curve: CubicBezierCurve::EASE_IN_OUT,
            parameters: params(vec![
                ("blend_strength", PresetParamValue::range(1.0, 0.0, 1.0, Some(0.05), None)),
                ("overlap_ratio", PresetParamValue::range(0.5, 0.1, 1.0, Some(0.05), None)),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("opacity", 0.0, 0.0, Some(CubicBezierCurve::EASE_IN_OUT)),
                PresetKeyframeTemplate::new("opacity", 1.0, 1.0, Some(CubicBezierCurve::EASE_IN_OUT)),
            ],
            effects: vec![],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_transition_dip_to_black".to_string(),
            name: "黒ディップ".to_string(),
            category: PresetCategory::Transition,
            is_builtin: true,
            tags: tags(&["transition", "dip", "black", "黒ディップ", "場面転換"]),
            description: "一度黒画面へ沈めてから次のシーンを立ち上げる、時間経過や章の切り替え向け演出".to_string(),
            duration_ms: Some(700),
            curve: CubicBezierCurve::EASE_IN_OUT,
            parameters: params(vec![
                ("dip_color", PresetParamValue::color_hex("#000000")),
                ("hold_black_ratio", PresetParamValue::range(0.15, 0.0, 0.6, Some(0.05), None)),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("opacity", 0.0, 1.0, Some(CubicBezierCurve::EASE_IN)),
                PresetKeyframeTemplate::new("opacity", 0.5, 0.0, Some(CubicBezierCurve::EASE_OUT)),
                PresetKeyframeTemplate::new("opacity", 1.0, 1.0, Some(CubicBezierCurve::EASE_OUT)),
            ],
            effects: vec![effect("color_dip", 1.0, Some("#000000"), Some(0.15))],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_transition_white_flash".to_string(),
            name: "白フラッシュ".to_string(),
            category: PresetCategory::Transition,
            is_builtin: true,
            tags: tags(&["transition", "flash", "white", "白フラッシュ", "ビート"]),
            description: "ストロボのような白飛びフラッシュで勢いよくカットをつなぐビート合わせ向け演出".to_string(),
            duration_ms: Some(320),
            curve: CubicBezierCurve::WHIP_SNAP,
            parameters: params(vec![
                ("flash_color", PresetParamValue::color_hex("#ffffff")),
                ("exposure_boost", PresetParamValue::range(2.4, 0.5, 4.5, Some(0.1), Some("EV"))),
                ("glow_amount", PresetParamValue::range(0.65, 0.0, 1.0, Some(0.05), None)),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("exposure", 0.0, 0.0, Some(CubicBezierCurve::EASE_IN)),
                PresetKeyframeTemplate::new("exposure", 0.45, 2.4, Some(CubicBezierCurve::WHIP_SNAP)),
                PresetKeyframeTemplate::new("exposure", 1.0, 0.0, Some(CubicBezierCurve::EASE_OUT)),
            ],
            effects: vec![
                effect("flash", 0.9, Some("#ffffff"), None),
                effect("glow", 0.65, Some("#ffffff"), None),
            ],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_transition_whip_zoom_in".to_string(),
            name: "ホイップズームイン".to_string(),
            category: PresetCategory::Transition,
            is_builtin: true,
            tags: tags(&["transition", "zoom", "whip", "ホイップズームイン", "ダイナミック"]),
            description: "急加速カーブで被写体中心へ吸い込まれるようにズームインし、モーションブラーで切り替える演出".to_string(),
            duration_ms: Some(400),
            curve: CubicBezierCurve::WHIP_SNAP,
            parameters: params(vec![
                ("peak_zoom", PresetParamValue::range(2.6, 1.1, 6.0, Some(0.1), Some("x"))),
                ("blur_strength", PresetParamValue::range(18.0, 0.0, 50.0, Some(1.0), Some("px"))),
                ("chromatic_aberration", PresetParamValue::range(0.25, 0.0, 1.0, Some(0.05), None)),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("zoom", 0.0, 1.0, Some(CubicBezierCurve::WHIP_SNAP)),
                PresetKeyframeTemplate::new("zoom", 0.5, 2.6, Some(CubicBezierCurve::WHIP_SNAP)),
                PresetKeyframeTemplate::new("zoom", 1.0, 1.0, Some(CubicBezierCurve::EASE_OUT)),
            ],
            effects: vec![
                effect("gaussian_blur", 18.0, None, Some(0.5)),
                effect("rgb_split", 0.25, None, None),
            ],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_transition_whip_zoom_out".to_string(),
            name: "ホイップズームアウト".to_string(),
            category: PresetCategory::Transition,
            is_builtin: true,
            tags: tags(&["transition", "zoom", "whip", "ホイップズームアウト", "ダイナミック"]),
            description: "急激にカメラを引くスピード感とブラーで次カットへ引き継ぐトランジション".to_string(),
            duration_ms: Some(400),
            curve: CubicBezierCurve::WHIP_SNAP,
            parameters: params(vec![
                ("start_zoom", PresetParamValue::range(2.4, 1.1, 6.0, Some(0.1), Some("x"))),
                ("blur_strength", PresetParamValue::range(16.0, 0.0, 50.0, Some(1.0), Some("px"))),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("zoom", 0.0, 2.4, Some(CubicBezierCurve::WHIP_SNAP)),
                PresetKeyframeTemplate::new("zoom", 1.0, 1.0, Some(CubicBezierCurve::EASE_OUT)),
            ],
            effects: vec![effect("gaussian_blur", 16.0, None, Some(0.5))],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_transition_spin_rotate".to_string(),
            name: "スピン回転".to_string(),
            category: PresetCategory::Transition,
            is_builtin: true,
            tags: tags(&["transition", "spin", "rotate", "スピン回転", "ショート動画"]),
            description: "画面を勢いよく回転させてブラー越しに次カットへつなぐスピントランジション".to_string(),
            duration_ms: Some(450),
            curve: CubicBezierCurve::WHIP_SNAP,
            parameters: params(vec![
                ("spin_angle_deg", PresetParamValue::range(180.0, -720.0, 720.0, Some(15.0), Some("deg"))),
                ("blur_strength", PresetParamValue::range(14.0, 0.0, 50.0, Some(1.0), Some("px"))),
                ("zoom_punch", PresetParamValue::range(1.25, 1.0, 3.0, Some(0.05), Some("x"))),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("rotation", 0.0, 0.0, Some(CubicBezierCurve::WHIP_SNAP)),
                PresetKeyframeTemplate::new("rotation", 1.0, 180.0, Some(CubicBezierCurve::WHIP_SNAP)),
                PresetKeyframeTemplate::new("zoom", 0.0, 1.0, Some(CubicBezierCurve::EASE_IN)),
                PresetKeyframeTemplate::new("zoom", 0.5, 1.25, Some(CubicBezierCurve::EASE_OUT)),
                PresetKeyframeTemplate::new("zoom", 1.0, 1.0, Some(CubicBezierCurve::EASE_OUT)),
            ],
            effects: vec![effect("gaussian_blur", 14.0, None, Some(0.5))],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_transition_blur_dissolve".to_string(),
            name: "ブラーディゾルブ".to_string(),
            category: PresetCategory::Transition,
            is_builtin: true,
            tags: tags(&["transition", "blur", "dissolve", "ブラーディゾルブ", "ソフト"]),
            description: "ピントが柔らかく溶けるようなガウスブラーを挟みながら切り替える上品なトランジション".to_string(),
            duration_ms: Some(600),
            curve: CubicBezierCurve::EASE_IN_OUT,
            parameters: params(vec![
                ("blur_radius", PresetParamValue::range(22.0, 1.0, 50.0, Some(1.0), Some("px"))),
                ("soft_opacity", PresetParamValue::range(0.5, 0.0, 1.0, Some(0.05), None)),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("opacity", 0.0, 0.0, Some(CubicBezierCurve::EASE_IN_OUT)),
                PresetKeyframeTemplate::new("opacity", 1.0, 1.0, Some(CubicBezierCurve::EASE_IN_OUT)),
                PresetKeyframeTemplate::new("blur", 0.0, 0.0, Some(CubicBezierCurve::EASE_IN)),
                PresetKeyframeTemplate::new("blur", 0.5, 22.0, Some(CubicBezierCurve::EASE_OUT)),
                PresetKeyframeTemplate::new("blur", 1.0, 0.0, Some(CubicBezierCurve::EASE_OUT)),
            ],
            effects: vec![effect("gaussian_blur", 22.0, None, None)],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_transition_light_leak".to_string(),
            name: "ライトリーク光漏れ".to_string(),
            category: PresetCategory::Transition,
            is_builtin: true,
            tags: tags(&["transition", "light_leak", "film", "ライトリーク", "光漏れ", "シネマティック"]),
            description: "フィルムカメラの光漏れのように暖かなフレアが画面を横切って切り替わる演出".to_string(),
            duration_ms: Some(650),
            curve: CubicBezierCurve::EASE_IN_OUT,
            parameters: params(vec![
                ("leak_color", PresetParamValue::color_hex("#ffb347")),
                ("leak_intensity", PresetParamValue::range(0.85, 0.1, 1.0, Some(0.05), None)),
                ("glow_spread", PresetParamValue::range(0.55, 0.0, 1.0, Some(0.05), None)),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("opacity", 0.0, 0.0, Some(CubicBezierCurve::EASE_IN)),
                PresetKeyframeTemplate::new("opacity", 0.5, 1.0, Some(CubicBezierCurve::EASE_OUT)),
                PresetKeyframeTemplate::new("opacity", 1.0, 1.0, Some(CubicBezierCurve::EASE_OUT)),
            ],
            effects: vec![
                effect("light_leak", 0.85, Some("#ffb347"), Some(30.0)),
                effect("glow", 0.55, Some("#ffd180"), None),
            ],
            color_grade: Some(PresetColorTemplate {
                exposure: 0.25,
                temperature: 0.22,
                highlights: 0.20,
                ..PresetColorTemplate::default()
            }),
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_transition_rgb_glitch".to_string(),
            name: "RGB グリッチ".to_string(),
            category: PresetCategory::Transition,
            is_builtin: true,
            tags: tags(&["transition", "glitch", "rgb", "グリッチ", "サイバー"]),
            description: "RGB 色ずれと一瞬の水平ジッターでデジタルノイズ風に切り替えるトランジション".to_string(),
            duration_ms: Some(280),
            curve: CubicBezierCurve::WHIP_SNAP,
            parameters: params(vec![
                ("rgb_offset_px", PresetParamValue::range(14.0, 1.0, 60.0, Some(1.0), Some("px"))),
                ("jitter_amount", PresetParamValue::range(0.06, 0.0, 0.3, Some(0.01), None)),
                ("scanline_opacity", PresetParamValue::range(0.35, 0.0, 1.0, Some(0.05), None)),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("pan_x", 0.0, 0.0, Some(CubicBezierCurve::LINEAR)),
                PresetKeyframeTemplate::new("pan_x", 0.35, 0.05, Some(CubicBezierCurve::WHIP_SNAP)),
                PresetKeyframeTemplate::new("pan_x", 0.65, -0.04, Some(CubicBezierCurve::WHIP_SNAP)),
                PresetKeyframeTemplate::new("pan_x", 1.0, 0.0, Some(CubicBezierCurve::LINEAR)),
            ],
            effects: vec![
                effect("rgb_split", 0.75, None, Some(14.0)),
                effect("scanline", 0.35, Some("#00f5ff"), None),
            ],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_transition_film_burn".to_string(),
            name: "フィルムバーン".to_string(),
            category: PresetCategory::Transition,
            is_builtin: true,
            tags: tags(&["transition", "film_burn", "vintage", "フィルムバーン", "アナログ"]),
            description: "映写機でフィルムが焼け込むようなオレンジの閃光と粒状感で切り替えるアナログ風演出".to_string(),
            duration_ms: Some(580),
            curve: CubicBezierCurve::EASE_IN_OUT,
            parameters: params(vec![
                ("burn_color", PresetParamValue::color_hex("#ff5e1a")),
                ("burn_intensity", PresetParamValue::range(0.9, 0.1, 1.0, Some(0.05), None)),
                ("grain_amount", PresetParamValue::range(0.45, 0.0, 1.0, Some(0.05), None)),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("opacity", 0.0, 0.0, Some(CubicBezierCurve::EASE_IN)),
                PresetKeyframeTemplate::new("opacity", 0.55, 1.0, Some(CubicBezierCurve::EASE_OUT)),
                PresetKeyframeTemplate::new("opacity", 1.0, 1.0, Some(CubicBezierCurve::LINEAR)),
            ],
            effects: vec![
                effect("film_burn", 0.9, Some("#ff5e1a"), Some(0.45)),
                effect("film_grain", 0.45, None, None),
                effect("vignette", 0.35, Some("#1a0800"), None),
            ],
            color_grade: Some(PresetColorTemplate {
                exposure: 0.35,
                contrast: 0.18,
                temperature: 0.35,
                ..PresetColorTemplate::default()
            }),
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_transition_angled_wipe".to_string(),
            name: "角度ワイプ".to_string(),
            category: PresetCategory::Transition,
            is_builtin: true,
            tags: tags(&["transition", "wipe", "angle", "角度ワイプ", "スライド"]),
            description: "指定角度とぼかし幅で斜めに画面を掃き出すシャープなワイプトランジション".to_string(),
            duration_ms: Some(480),
            curve: CubicBezierCurve::EASE_IN_OUT,
            parameters: params(vec![
                ("angle_deg", PresetParamValue::range(45.0, -180.0, 180.0, Some(5.0), Some("deg"))),
                ("feather", PresetParamValue::range(0.08, 0.0, 0.5, Some(0.01), None)),
                ("edge_color", PresetParamValue::color_hex("#ffffff")),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("crop_width", 0.0, 0.01, Some(CubicBezierCurve::EASE_IN_OUT)),
                PresetKeyframeTemplate::new("crop_width", 1.0, 1.0, Some(CubicBezierCurve::EASE_IN_OUT)),
            ],
            effects: vec![effect("wipe", 1.0, Some("#ffffff"), Some(45.0))],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
    ]
}

fn animation_presets() -> Vec<CreativePreset> {
    vec![
        CreativePreset {
            id: "builtin_anim_ken_burns_in".to_string(),
            name: "ケン・バーンズ寄り".to_string(),
            category: PresetCategory::Animation,
            is_builtin: true,
            tags: tags(&[
                "animation",
                "ken_burns",
                "zoom",
                "ケン・バーンズ寄り",
                "写真スライド",
            ]),
            description:
                "静止画や風景カットへゆっくり寄りながら微かにパンして生命感を与える定番モーション"
                    .to_string(),
            duration_ms: Some(3000),
            curve: CubicBezierCurve::LINEAR,
            parameters: params(vec![
                (
                    "start_zoom",
                    PresetParamValue::range(1.0, 0.5, 3.0, Some(0.02), Some("x")),
                ),
                (
                    "end_zoom",
                    PresetParamValue::range(1.18, 0.5, 4.0, Some(0.02), Some("x")),
                ),
                (
                    "pan_x_end",
                    PresetParamValue::range(0.03, -0.5, 0.5, Some(0.01), None),
                ),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("zoom", 0.0, 1.0, Some(CubicBezierCurve::LINEAR)),
                PresetKeyframeTemplate::new("zoom", 1.0, 1.18, Some(CubicBezierCurve::LINEAR)),
                PresetKeyframeTemplate::new("pan_x", 0.0, 0.0, Some(CubicBezierCurve::LINEAR)),
                PresetKeyframeTemplate::new("pan_x", 1.0, 0.03, Some(CubicBezierCurve::LINEAR)),
            ],
            effects: vec![],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_anim_ken_burns_pan_out".to_string(),
            name: "引きパン".to_string(),
            category: PresetCategory::Animation,
            is_builtin: true,
            tags: tags(&["animation", "pan", "zoom_out", "引きパン", "エンディング"]),
            description: "寄りの構図から全体像へ引きながら横に流して余韻を作るカメラワーク"
                .to_string(),
            duration_ms: Some(3000),
            curve: CubicBezierCurve::EASE_IN_OUT,
            parameters: params(vec![
                (
                    "start_zoom",
                    PresetParamValue::range(1.22, 1.0, 4.0, Some(0.02), Some("x")),
                ),
                (
                    "end_zoom",
                    PresetParamValue::range(1.0, 0.5, 3.0, Some(0.02), Some("x")),
                ),
                (
                    "pan_x_start",
                    PresetParamValue::range(-0.06, -0.5, 0.5, Some(0.01), None),
                ),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("zoom", 0.0, 1.22, Some(CubicBezierCurve::EASE_IN_OUT)),
                PresetKeyframeTemplate::new("zoom", 1.0, 1.0, Some(CubicBezierCurve::EASE_IN_OUT)),
                PresetKeyframeTemplate::new(
                    "pan_x",
                    0.0,
                    -0.06,
                    Some(CubicBezierCurve::EASE_IN_OUT),
                ),
                PresetKeyframeTemplate::new(
                    "pan_x",
                    1.0,
                    0.02,
                    Some(CubicBezierCurve::EASE_IN_OUT),
                ),
            ],
            effects: vec![],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_anim_pop_in".to_string(),
            name: "ポップイン".to_string(),
            category: PresetCategory::Animation,
            is_builtin: true,
            tags: tags(&["animation", "pop", "overshoot", "ポップイン", "テロップ"]),
            description:
                "オーバーシュート付きの弾むベジェ曲線でカードやタイトルが飛び出す登場アニメーション"
                    .to_string(),
            duration_ms: Some(420),
            curve: CubicBezierCurve::OVERSHOOT_POP,
            parameters: params(vec![
                (
                    "start_scale",
                    PresetParamValue::range(0.25, 0.05, 1.0, Some(0.05), Some("x")),
                ),
                (
                    "target_scale",
                    PresetParamValue::range(1.0, 0.2, 3.0, Some(0.05), Some("x")),
                ),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new(
                    "zoom",
                    0.0,
                    0.25,
                    Some(CubicBezierCurve::OVERSHOOT_POP),
                ),
                PresetKeyframeTemplate::new(
                    "zoom",
                    1.0,
                    1.0,
                    Some(CubicBezierCurve::OVERSHOOT_POP),
                ),
                PresetKeyframeTemplate::new("opacity", 0.0, 0.0, Some(CubicBezierCurve::EASE_OUT)),
                PresetKeyframeTemplate::new("opacity", 0.4, 1.0, Some(CubicBezierCurve::EASE_OUT)),
            ],
            effects: vec![],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_anim_slide_up".to_string(),
            name: "下スライド".to_string(),
            category: PresetCategory::Animation,
            is_builtin: true,
            tags: tags(&["animation", "slide", "slide_up", "下スライド", "登場"]),
            description: "画面下側から滑らかに浮き上がりフェードインする定番のインモーション"
                .to_string(),
            duration_ms: Some(480),
            curve: CubicBezierCurve::EASE_OUT,
            parameters: params(vec![
                (
                    "travel_y",
                    PresetParamValue::range(0.32, 0.05, 1.5, Some(0.02), None),
                ),
                ("fade_in", PresetParamValue::bool(true)),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("pan_y", 0.0, 0.32, Some(CubicBezierCurve::EASE_OUT)),
                PresetKeyframeTemplate::new("pan_y", 1.0, 0.0, Some(CubicBezierCurve::EASE_OUT)),
                PresetKeyframeTemplate::new("opacity", 0.0, 0.0, Some(CubicBezierCurve::EASE_OUT)),
                PresetKeyframeTemplate::new("opacity", 0.7, 1.0, Some(CubicBezierCurve::EASE_OUT)),
            ],
            effects: vec![],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_anim_horizontal_snap".to_string(),
            name: "横スナップ".to_string(),
            category: PresetCategory::Animation,
            is_builtin: true,
            tags: tags(&["animation", "snap", "horizontal", "横スナップ", "リズム"]),
            description: "キレのあるホイップ曲線で横から一瞬で定位置へ吸い付くスライドイン"
                .to_string(),
            duration_ms: Some(360),
            curve: CubicBezierCurve::WHIP_SNAP,
            parameters: params(vec![
                (
                    "offset_x",
                    PresetParamValue::range(-0.65, -2.0, 2.0, Some(0.05), None),
                ),
                (
                    "motion_blur",
                    PresetParamValue::range(8.0, 0.0, 30.0, Some(1.0), Some("px")),
                ),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("pan_x", 0.0, -0.65, Some(CubicBezierCurve::WHIP_SNAP)),
                PresetKeyframeTemplate::new("pan_x", 1.0, 0.0, Some(CubicBezierCurve::WHIP_SNAP)),
            ],
            effects: vec![effect("gaussian_blur", 8.0, None, None)],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_anim_camera_shake".to_string(),
            name: "カメラシェイク".to_string(),
            category: PresetCategory::Animation,
            is_builtin: true,
            tags: tags(&["animation", "shake", "handheld", "カメラシェイク", "衝撃"]),
            description: "手持ちカメラの臨場感や打撃の衝撃を再現する微小な揺れキーフレーム構成"
                .to_string(),
            duration_ms: Some(600),
            curve: CubicBezierCurve::LINEAR,
            parameters: params(vec![
                (
                    "amplitude",
                    PresetParamValue::range(0.035, 0.005, 0.25, Some(0.005), None),
                ),
                (
                    "rotation_jitter_deg",
                    PresetParamValue::range(1.8, 0.0, 15.0, Some(0.2), Some("deg")),
                ),
                (
                    "overscan_zoom",
                    PresetParamValue::range(1.08, 1.0, 1.5, Some(0.02), Some("x")),
                ),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("zoom", 0.0, 1.08, Some(CubicBezierCurve::LINEAR)),
                PresetKeyframeTemplate::new("pan_x", 0.0, 0.0, Some(CubicBezierCurve::LINEAR)),
                PresetKeyframeTemplate::new("pan_x", 0.2, 0.035, Some(CubicBezierCurve::LINEAR)),
                PresetKeyframeTemplate::new("pan_x", 0.45, -0.028, Some(CubicBezierCurve::LINEAR)),
                PresetKeyframeTemplate::new("pan_x", 0.75, 0.018, Some(CubicBezierCurve::LINEAR)),
                PresetKeyframeTemplate::new("pan_x", 1.0, 0.0, Some(CubicBezierCurve::LINEAR)),
                PresetKeyframeTemplate::new("rotation", 0.0, 0.0, Some(CubicBezierCurve::LINEAR)),
                PresetKeyframeTemplate::new("rotation", 0.3, 1.8, Some(CubicBezierCurve::LINEAR)),
                PresetKeyframeTemplate::new("rotation", 0.65, -1.4, Some(CubicBezierCurve::LINEAR)),
                PresetKeyframeTemplate::new("rotation", 1.0, 0.0, Some(CubicBezierCurve::LINEAR)),
            ],
            effects: vec![],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_anim_pulse".to_string(),
            name: "パルス".to_string(),
            category: PresetCategory::Animation,
            is_builtin: true,
            tags: tags(&["animation", "pulse", "beat", "パルス", "強調"]),
            description: "BGM の拍や注目ポイントに合わせて軽く膨らんで戻る鼓動ズームアニメーション"
                .to_string(),
            duration_ms: Some(500),
            curve: CubicBezierCurve::EASE_IN_OUT,
            parameters: params(vec![
                (
                    "peak_scale",
                    PresetParamValue::range(1.09, 1.01, 1.6, Some(0.01), Some("x")),
                ),
                (
                    "base_scale",
                    PresetParamValue::range(1.0, 0.5, 2.0, Some(0.05), Some("x")),
                ),
            ]),
            keyframes: vec![
                PresetKeyframeTemplate::new("zoom", 0.0, 1.0, Some(CubicBezierCurve::EASE_OUT)),
                PresetKeyframeTemplate::new("zoom", 0.4, 1.09, Some(CubicBezierCurve::EASE_IN_OUT)),
                PresetKeyframeTemplate::new("zoom", 1.0, 1.0, Some(CubicBezierCurve::EASE_IN_OUT)),
            ],
            effects: vec![],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
    ]
}

fn effect_and_look_presets() -> Vec<CreativePreset> {
    vec![
        CreativePreset {
            id: "builtin_look_bright_vivid_rescue".to_string(),
            name: "明るく華やか暗所救済".to_string(),
            category: PresetCategory::ColorGrade,
            is_builtin: true,
            tags: tags(&[
                "look",
                "color_grade",
                "bright",
                "rescue",
                "明るく華やか",
                "暗所救済",
            ]),
            description:
                "暗く沈んだ室内・逆光カットのシャドウを持ち上げ、肌色と彩度を華やかに整えるルック"
                    .to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::LINEAR,
            parameters: params(vec![
                (
                    "exposure",
                    PresetParamValue::range(0.65, -2.0, 3.0, Some(0.05), Some("EV")),
                ),
                (
                    "shadows_lift",
                    PresetParamValue::range(0.45, -1.0, 1.0, Some(0.05), None),
                ),
                (
                    "saturation",
                    PresetParamValue::range(0.22, -1.0, 1.0, Some(0.05), None),
                ),
            ]),
            keyframes: vec![],
            effects: vec![],
            color_grade: Some(PresetColorTemplate {
                exposure: 0.65,
                contrast: 0.12,
                highlights: -0.10,
                shadows: 0.45,
                saturation: 0.22,
                temperature: 0.08,
                tint: 0.03,
            }),
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_look_cinematic_warm".to_string(),
            name: "シネマティック暖色".to_string(),
            category: PresetCategory::ColorGrade,
            is_builtin: true,
            tags: tags(&[
                "look",
                "color_grade",
                "cinematic",
                "warm",
                "シネマティック暖色",
                "映画調",
            ]),
            description: "ハイライトに黄金色の暖かみを残しつつ暗部を引き締める映画調カラーグレード"
                .to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::LINEAR,
            parameters: params(vec![
                (
                    "temperature",
                    PresetParamValue::range(0.26, -1.0, 1.0, Some(0.02), None),
                ),
                (
                    "contrast",
                    PresetParamValue::range(0.24, -1.0, 1.0, Some(0.02), None),
                ),
                (
                    "vignette_amount",
                    PresetParamValue::range(0.22, 0.0, 1.0, Some(0.02), None),
                ),
            ]),
            keyframes: vec![],
            effects: vec![effect("vignette", 0.22, Some("#0d0b0a"), None)],
            color_grade: Some(PresetColorTemplate {
                exposure: 0.05,
                contrast: 0.24,
                highlights: -0.08,
                shadows: -0.14,
                saturation: 0.08,
                temperature: 0.26,
                tint: -0.04,
            }),
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_effect_film_grain_vignette".to_string(),
            name: "フィルムグレイン＆ビネット".to_string(),
            category: PresetCategory::Effect,
            is_builtin: true,
            tags: tags(&[
                "effect",
                "look",
                "film",
                "grain",
                "vignette",
                "フィルムグレイン",
            ]),
            description:
                "35mm フィルムの粒子感と周辺減光でデジタル映像に有機的な質感を足すエフェクト"
                    .to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::LINEAR,
            parameters: params(vec![
                (
                    "grain_strength",
                    PresetParamValue::range(0.32, 0.0, 1.0, Some(0.02), None),
                ),
                (
                    "vignette_strength",
                    PresetParamValue::range(0.42, 0.0, 1.0, Some(0.02), None),
                ),
                ("vignette_color", PresetParamValue::color_hex("#0a0908")),
            ]),
            keyframes: vec![],
            effects: vec![
                effect("film_grain", 0.32, None, Some(1.4)),
                effect("vignette", 0.42, Some("#0a0908"), None),
            ],
            color_grade: Some(PresetColorTemplate {
                contrast: 0.10,
                saturation: -0.08,
                ..PresetColorTemplate::default()
            }),
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_effect_dream_glow".to_string(),
            name: "ドリームグロー".to_string(),
            category: PresetCategory::Effect,
            is_builtin: true,
            tags: tags(&[
                "effect",
                "look",
                "glow",
                "dream",
                "ドリームグロー",
                "幻想的",
            ]),
            description: "ハイライトを柔らかく滲ませるブラックミスト風の幻想的なグロー演出"
                .to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::EASE_IN_OUT,
            parameters: params(vec![
                (
                    "glow_intensity",
                    PresetParamValue::range(0.58, 0.0, 1.0, Some(0.02), None),
                ),
                ("glow_tint", PresetParamValue::color_hex("#fff2df")),
                (
                    "soft_blur",
                    PresetParamValue::range(4.0, 0.0, 20.0, Some(0.5), Some("px")),
                ),
            ]),
            keyframes: vec![],
            effects: vec![
                effect("glow", 0.58, Some("#fff2df"), Some(0.7)),
                effect("gaussian_blur", 4.0, None, None),
            ],
            color_grade: Some(PresetColorTemplate {
                exposure: 0.12,
                contrast: -0.10,
                highlights: 0.22,
                shadows: 0.12,
                saturation: 0.06,
                temperature: 0.10,
                tint: 0.05,
            }),
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_effect_polaroid_frame".to_string(),
            name: "ポラロイド枠＆影".to_string(),
            category: PresetCategory::Effect,
            is_builtin: true,
            tags: tags(&[
                "effect",
                "look",
                "polaroid",
                "border",
                "shadow",
                "ポラロイド枠",
            ]),
            description:
                "白い印画紙フレームと立体的なドロップシャドウで写真カード風に飾るコラージュ演出"
                    .to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::EASE_OUT,
            parameters: params(vec![
                (
                    "border_px",
                    PresetParamValue::range(26.0, 4.0, 96.0, Some(2.0), Some("px")),
                ),
                ("border_color", PresetParamValue::color_hex("#fafafa")),
                (
                    "shadow_opacity",
                    PresetParamValue::range(0.55, 0.0, 1.0, Some(0.05), None),
                ),
                (
                    "tilt_deg",
                    PresetParamValue::range(-3.0, -25.0, 25.0, Some(0.5), Some("deg")),
                ),
            ]),
            keyframes: vec![PresetKeyframeTemplate::new("rotation", 0.0, -3.0, None)],
            effects: vec![
                effect("border", 26.0, Some("#fafafa"), None),
                effect("drop_shadow", 0.55, Some("#000000"), Some(16.0)),
            ],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_look_monochrome_high_contrast".to_string(),
            name: "モノクロ高コントラスト".to_string(),
            category: PresetCategory::ColorGrade,
            is_builtin: true,
            tags: tags(&[
                "look",
                "color_grade",
                "monochrome",
                "bw",
                "モノクロ高コントラスト",
            ]),
            description:
                "彩度を完全に抜き、深い黒と際立つ白の階調でドラマチックに見せるモノクロルック"
                    .to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::LINEAR,
            parameters: params(vec![
                (
                    "contrast",
                    PresetParamValue::range(0.48, 0.0, 1.0, Some(0.02), None),
                ),
                (
                    "grain_strength",
                    PresetParamValue::range(0.18, 0.0, 1.0, Some(0.02), None),
                ),
            ]),
            keyframes: vec![],
            effects: vec![effect("film_grain", 0.18, None, None)],
            color_grade: Some(PresetColorTemplate {
                exposure: 0.05,
                contrast: 0.48,
                highlights: 0.15,
                shadows: -0.25,
                saturation: -1.0,
                temperature: 0.0,
                tint: 0.0,
            }),
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
    ]
}

fn crop_and_mask_presets() -> Vec<CreativePreset> {
    vec![
        CreativePreset {
            id: "builtin_mask_vertical_9_16_cover".to_string(),
            name: "9:16 全面カバー".to_string(),
            category: PresetCategory::CropMask,
            is_builtin: true,
            tags: tags(&["crop", "mask", "9:16", "shorts", "reels", "全面カバー"]),
            description: "縦型ショート動画向けに黒帯を残さず 9:16 画面全体へフルカバー切り抜きする設定".to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::LINEAR,
            parameters: params(vec![
                ("fit_cover", PresetParamValue::bool(true)),
                ("focal_x", PresetParamValue::range(0.5, 0.0, 1.0, Some(0.05), None)),
                ("focal_y", PresetParamValue::range(0.5, 0.0, 1.0, Some(0.05), None)),
            ]),
            keyframes: vec![],
            effects: vec![],
            color_grade: None,
            crop_mask: Some(PresetMaskTemplate {
                shape: PresetMaskShape::Rectangle,
                aspect_ratio: Some("9:16".to_string()),
                x: 0.0,
                y: 0.0,
                width: 1.0,
                height: 1.0,
                corner_radius: 0.0,
                feather: 0.0,
                gradient_angle_deg: 0.0,
                invert: false,
                fit_cover: true,
            }),
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_mask_cinemascope_235".to_string(),
            name: "シネスコ 2.35:1".to_string(),
            category: PresetCategory::CropMask,
            is_builtin: true,
            tags: tags(&["crop", "mask", "cinemascope", "2.35:1", "シネスコ", "映画"]),
            description: "上下にシネマスコープ比率の黒帯を設けて映画的な横長フレームに仕立てるクロップ".to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::LINEAR,
            parameters: params(vec![
                ("bar_height_ratio", PresetParamValue::range(0.12, 0.0, 0.3, Some(0.01), None)),
            ]),
            keyframes: vec![],
            effects: vec![],
            color_grade: None,
            crop_mask: Some(PresetMaskTemplate {
                shape: PresetMaskShape::Rectangle,
                aspect_ratio: Some("2.35:1".to_string()),
                x: 0.0,
                y: 0.12,
                width: 1.0,
                height: 0.76,
                corner_radius: 0.0,
                feather: 0.0,
                gradient_angle_deg: 0.0,
                invert: false,
                fit_cover: false,
            }),
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_mask_circle_portrait".to_string(),
            name: "円形ポートレート".to_string(),
            category: PresetCategory::CropMask,
            is_builtin: true,
            tags: tags(&["crop", "mask", "circle", "pip", "円形ポートレート", "ワイプ"]),
            description: "人物ワイプやアイコン合成に使える柔らかな境界付き円形マスク".to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::LINEAR,
            parameters: params(vec![
                ("feather", PresetParamValue::range(0.02, 0.0, 0.3, Some(0.01), None)),
                ("diameter", PresetParamValue::range(0.8, 0.1, 1.0, Some(0.02), None)),
            ]),
            keyframes: vec![],
            effects: vec![],
            color_grade: None,
            crop_mask: Some(PresetMaskTemplate {
                shape: PresetMaskShape::Circle,
                aspect_ratio: Some("1:1".to_string()),
                x: 0.1,
                y: 0.1,
                width: 0.8,
                height: 0.8,
                corner_radius: 0.5,
                feather: 0.02,
                gradient_angle_deg: 0.0,
                invert: false,
                fit_cover: true,
            }),
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_mask_rounded_card".to_string(),
            name: "角丸カード".to_string(),
            category: PresetCategory::CropMask,
            is_builtin: true,
            tags: tags(&["crop", "mask", "rounded", "card", "角丸カード", "UI"]),
            description: "スクリーンショットや解説画像をモダンな角丸カードへ切り抜くマスク＋影セット".to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::LINEAR,
            parameters: params(vec![
                ("corner_radius", PresetParamValue::range(0.08, 0.0, 0.5, Some(0.01), None)),
                ("shadow_opacity", PresetParamValue::range(0.38, 0.0, 1.0, Some(0.05), None)),
            ]),
            keyframes: vec![],
            effects: vec![effect("drop_shadow", 0.38, Some("#000000"), Some(12.0))],
            color_grade: None,
            crop_mask: Some(PresetMaskTemplate {
                shape: PresetMaskShape::RoundedRect,
                aspect_ratio: None,
                x: 0.05,
                y: 0.05,
                width: 0.9,
                height: 0.9,
                corner_radius: 0.08,
                feather: 0.005,
                gradient_angle_deg: 0.0,
                invert: false,
                fit_cover: true,
            }),
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_mask_top_gradient_fade".to_string(),
            name: "上部グラデーションフェード".to_string(),
            category: PresetCategory::CropMask,
            is_builtin: true,
            tags: tags(&["crop", "mask", "gradient", "fade", "上部グラデーションフェード"]),
            description: "映像の上端を背景へ滑らかに溶かし込み、タイトル合成の視認性を高めるグラデーションマスク".to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::EASE_OUT,
            parameters: params(vec![
                ("fade_feather", PresetParamValue::range(0.35, 0.05, 1.0, Some(0.05), None)),
                ("angle_deg", PresetParamValue::range(180.0, -360.0, 360.0, Some(15.0), Some("deg"))),
            ]),
            keyframes: vec![],
            effects: vec![],
            color_grade: None,
            crop_mask: Some(PresetMaskTemplate {
                shape: PresetMaskShape::LinearGradientFade,
                aspect_ratio: None,
                x: 0.0,
                y: 0.0,
                width: 1.0,
                height: 1.0,
                corner_radius: 0.0,
                feather: 0.35,
                gradient_angle_deg: 180.0,
                invert: false,
                fit_cover: false,
            }),
            subtitle_style: None,
            source_preset_ids: vec![],
        },
    ]
}

fn subtitle_style_presets() -> Vec<CreativePreset> {
    vec![
        CreativePreset {
            id: "builtin_subtitle_standard_bottom".to_string(),
            name: "標準下部".to_string(),
            category: PresetCategory::SubtitleStyle,
            is_builtin: true,
            tags: tags(&["subtitle", "bottom", "standard", "標準下部", "字幕"]),
            description: "白文字＋黒縁＋控えめな半透明座布団でどんな背景でも読みやすい定番下部字幕"
                .to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::EASE_OUT,
            parameters: params(vec![
                (
                    "font_size",
                    PresetParamValue::range(44.0, 16.0, 140.0, Some(2.0), Some("px")),
                ),
                (
                    "background_opacity",
                    PresetParamValue::range(0.45, 0.0, 1.0, Some(0.05), None),
                ),
            ]),
            keyframes: vec![],
            effects: vec![],
            color_grade: None,
            crop_mask: None,
            subtitle_style: Some(PresetSubtitleTemplate {
                font_family: "Noto Sans JP".to_string(),
                font_size: 44,
                font_weight: 600,
                color_hex: "#ffffff".to_string(),
                outline_color_hex: "#000000".to_string(),
                outline_width: 2.5,
                background_hex: "#000000".to_string(),
                background_opacity: 0.45,
                position: "bottom".to_string(),
                offset_x: 0.0,
                offset_y: -0.04,
                letter_spacing: 0.5,
                animation: "fade".to_string(),
            }),
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_subtitle_cinematic_thin".to_string(),
            name: "シネマティック細字".to_string(),
            category: PresetCategory::SubtitleStyle,
            is_builtin: true,
            tags: tags(&[
                "subtitle",
                "cinematic",
                "thin",
                "シネマティック細字",
                "映画",
            ]),
            description:
                "座布団を排し、字間を少し広げた上品な細字明朝・サンセリフの映画字幕スタイル"
                    .to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::EASE_IN_OUT,
            parameters: params(vec![
                (
                    "font_size",
                    PresetParamValue::range(34.0, 14.0, 100.0, Some(2.0), Some("px")),
                ),
                (
                    "letter_spacing",
                    PresetParamValue::range(2.5, 0.0, 20.0, Some(0.5), Some("px")),
                ),
            ]),
            keyframes: vec![],
            effects: vec![],
            color_grade: None,
            crop_mask: None,
            subtitle_style: Some(PresetSubtitleTemplate {
                font_family: "Noto Serif JP".to_string(),
                font_size: 34,
                font_weight: 300,
                color_hex: "#f5f2eb".to_string(),
                outline_color_hex: "#0d0d0d".to_string(),
                outline_width: 1.0,
                background_hex: "#000000".to_string(),
                background_opacity: 0.0,
                position: "bottom".to_string(),
                offset_x: 0.0,
                offset_y: -0.06,
                letter_spacing: 2.5,
                animation: "fade".to_string(),
            }),
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_subtitle_emphasis_box".to_string(),
            name: "強調ボックス".to_string(),
            category: PresetCategory::SubtitleStyle,
            is_builtin: true,
            tags: tags(&["subtitle", "box", "emphasis", "強調ボックス", "解説"]),
            description:
                "高コントラストなアクセント帯と太字＋ポップ登場で重要ポイントを際立たせる字幕"
                    .to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::OVERSHOOT_POP,
            parameters: params(vec![
                (
                    "font_size",
                    PresetParamValue::range(52.0, 20.0, 160.0, Some(2.0), Some("px")),
                ),
                ("box_color", PresetParamValue::color_hex("#141824")),
                ("accent_text_color", PresetParamValue::color_hex("#ffd447")),
            ]),
            keyframes: vec![],
            effects: vec![],
            color_grade: None,
            crop_mask: None,
            subtitle_style: Some(PresetSubtitleTemplate {
                font_family: "Noto Sans JP".to_string(),
                font_size: 52,
                font_weight: 800,
                color_hex: "#ffd447".to_string(),
                outline_color_hex: "#101218".to_string(),
                outline_width: 3.0,
                background_hex: "#141824".to_string(),
                background_opacity: 0.88,
                position: "bottom".to_string(),
                offset_x: 0.0,
                offset_y: -0.08,
                letter_spacing: 1.0,
                animation: "pop".to_string(),
            }),
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_subtitle_top_highlight".to_string(),
            name: "上部ハイライト".to_string(),
            category: PresetCategory::SubtitleStyle,
            is_builtin: true,
            tags: tags(&["subtitle", "top", "highlight", "上部ハイライト", "見出し"]),
            description: "画面上部に見出し・チャプター名・歌詞フックを浮かせるスライド登場スタイル"
                .to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::EASE_OUT,
            parameters: params(vec![
                (
                    "font_size",
                    PresetParamValue::range(48.0, 18.0, 150.0, Some(2.0), Some("px")),
                ),
                ("highlight_bg", PresetParamValue::color_hex("#1b2a4a")),
            ]),
            keyframes: vec![],
            effects: vec![],
            color_grade: None,
            crop_mask: None,
            subtitle_style: Some(PresetSubtitleTemplate {
                font_family: "Noto Sans JP".to_string(),
                font_size: 48,
                font_weight: 700,
                color_hex: "#ffffff".to_string(),
                outline_color_hex: "#0a1020".to_string(),
                outline_width: 2.0,
                background_hex: "#1b2a4a".to_string(),
                background_opacity: 0.78,
                position: "top".to_string(),
                offset_x: 0.0,
                offset_y: 0.06,
                letter_spacing: 1.2,
                animation: "slide_up".to_string(),
            }),
            source_preset_ids: vec![],
        },
    ]
}

fn audio_mix_presets() -> Vec<CreativePreset> {
    vec![
        CreativePreset {
            id: "builtin_audio_voice_ducking".to_string(),
            name: "会話優先ダッキング".to_string(),
            category: PresetCategory::AudioMix,
            is_builtin: true,
            tags: tags(&["audio", "ducking", "voice", "会話優先ダッキング", "ナレーション"]),
            description: "ナレーションや会話が鳴っている間だけ BGM を自動で下げて聞き取りやすく保つミックス設定".to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::EASE_IN_OUT,
            parameters: params(vec![
                ("bgm_duck_db", PresetParamValue::range(-12.0, -30.0, 0.0, Some(1.0), Some("dB"))),
                ("attack_ms", PresetParamValue::range(120.0, 10.0, 1000.0, Some(10.0), Some("ms"))),
                ("release_ms", PresetParamValue::range(380.0, 50.0, 2000.0, Some(10.0), Some("ms"))),
            ]),
            keyframes: vec![],
            effects: vec![],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
        CreativePreset {
            id: "builtin_audio_cinematic_balance".to_string(),
            name: "シネマティックBGMバランス".to_string(),
            category: PresetCategory::AudioMix,
            is_builtin: true,
            tags: tags(&["audio", "bgm", "cinematic", "シネマティックBGMバランス"]),
            description: "音楽・環境音・効果音の奥行きを保ちつつフェードイン／アウトを整えるバランス設定".to_string(),
            duration_ms: None,
            curve: CubicBezierCurve::EASE_IN_OUT,
            parameters: params(vec![
                ("bgm_gain_db", PresetParamValue::range(-6.0, -24.0, 6.0, Some(0.5), Some("dB"))),
                ("ambient_gain_db", PresetParamValue::range(-16.0, -36.0, 0.0, Some(1.0), Some("dB"))),
                ("fade_in_ms", PresetParamValue::range(600.0, 0.0, 5000.0, Some(50.0), Some("ms"))),
            ]),
            keyframes: vec![],
            effects: vec![],
            color_grade: None,
            crop_mask: None,
            subtitle_style: None,
            source_preset_ids: vec![],
        },
    ]
}
