//! 利用者シナリオ: プリセット・シーン構成・3次ベジェ緩急・クリップ分解の品質検証（Issue #817）
//!
//! `docs/system/scenarios/presets-scene-engine-qa-817.md` の S1〜S4 を検証する。

use std::collections::{BTreeMap, BTreeSet};

use shitateya_core::features::presets::adapters::InMemoryPresetStore;
use shitateya_core::features::presets::application::flows::{
    PresetLibraryFlows, PresetSearchQuery,
};
use shitateya_core::features::presets::domain::{
    builtin_presets, builtin_scene_composition_presets, create_custom_macro, tune_preset,
    CreativePreset, CubicBezierCurve, CustomMacroInput, FilmStripEdge, PresetCategory,
    PresetColorTemplate, PresetEffectTemplate, PresetError, PresetMaskShape, PresetMaskTemplate,
    PresetParamValue, PresetSubtitleTemplate, PresetTransitionStyleKey, PresetTuningOverrides,
    SceneCompositionPreset, SceneOverlaySpec, SceneSlotSpec, SplitDividerOrientation,
};

fn make_minimal_transition(id: &str) -> CreativePreset {
    CreativePreset {
        id: id.to_string(),
        name: "テスト遷移".to_string(),
        category: PresetCategory::Transition,
        is_builtin: false,
        tags: vec!["transition".to_string()],
        description: "検証用カスタム遷移".to_string(),
        duration_ms: Some(400),
        curve: CubicBezierCurve::EASE_IN_OUT,
        parameters: BTreeMap::new(),
        keyframes: Vec::new(),
        effects: Vec::new(),
        color_grade: None,
        crop_mask: None,
        subtitle_style: None,
        source_preset_ids: Vec::new(),
    }
}

fn make_minimal_crop_preset(mask: PresetMaskTemplate) -> CreativePreset {
    CreativePreset {
        id: "custom_crop_check".to_string(),
        name: "切り抜き検証".to_string(),
        category: PresetCategory::CropMask,
        is_builtin: false,
        tags: vec!["crop".to_string()],
        description: "検証用切り抜き".to_string(),
        duration_ms: None,
        curve: CubicBezierCurve::LINEAR,
        parameters: BTreeMap::new(),
        keyframes: Vec::new(),
        effects: Vec::new(),
        color_grade: None,
        crop_mask: Some(mask),
        subtitle_style: None,
        source_preset_ids: Vec::new(),
    }
}

fn make_minimal_slot(slot_key: &str) -> SceneSlotSpec {
    SceneSlotSpec {
        slot_key: slot_key.to_string(),
        label: "検証スロット".to_string(),
        accepted_kinds: vec!["any".to_string()],
        z_order: 0,
        start_offset_ms: 0,
        duration_ms: None,
        fit_mode: Some("cover".to_string()),
        crop: None,
        blend_mode: None,
        pos_x: 0.0,
        pos_y: 0.0,
        scale: 1.0,
        rotation: 0.0,
        opacity: 1.0,
        keyframes: Vec::new(),
        color_grade: None,
        effects: Vec::new(),
        transition_in: None,
        transition_duration_ms: None,
    }
}

fn make_minimal_scene(
    slots: Vec<SceneSlotSpec>,
    overlays: Vec<SceneOverlaySpec>,
) -> SceneCompositionPreset {
    SceneCompositionPreset {
        id: "custom_scene_qa".to_string(),
        name: "検証シーン".to_string(),
        description: "品質検証用シーン構成".to_string(),
        is_builtin: false,
        tags: vec!["qa".to_string()],
        default_duration_ms: 4_000,
        slots,
        overlays,
        scene_color_grade: None,
        subtitle_default: None,
    }
}

fn sample_y_analytic(y1: f64, y2: f64, u: f64) -> f64 {
    let omt = 1.0 - u;
    (3.0 * omt * omt * u) * y1 + (3.0 * omt * u * u) * y2 + u * u * u
}

#[test]
fn s1_bezier_inflection_precision_nonfinite_out_of_range_and_sampling_cap() {
    // 1. Steep S-curve inflection point (x1 = 1.0, x2 = 0.0 -> x(u) = 0.5 + 4*(u - 0.5)^3)
    let deltas = [-1e-8_f64, -0.9e-10, -1e-12, 0.0, 1e-12, 0.9e-10, 1e-8];
    for (y1, y2) in [(-4.0, 4.0), (0.0, 1.0)] {
        let curve = CubicBezierCurve::new(1.0, y1, 0.0, y2);
        curve.validate().expect("inflection curve valid");
        for delta in deltas {
            let t = 0.5 + delta;
            let u = 0.5 + (delta / 4.0).cbrt();
            let expected = sample_y_analytic(y1, y2, u);
            let actual = curve.evaluate(t);
            let err = (actual - expected).abs();
            if delta == 0.0 {
                assert_eq!(actual, expected, "exact midpoint must have zero error");
            }
            assert!(
                actual.is_finite() && err < 1e-5,
                "inflection (1.0,{y1},0.0,{y2}) at t={t:.16}: actual={actual:.12} expected={expected:.12} err={err:.3e}"
            );
        }
    }

    // 2. Non-finite control points: validate rejects, evaluate stays finite with boundary guarantees
    let non_finite_curves = [
        CubicBezierCurve::new(f64::NAN, 0.0, 0.5, 1.0),
        CubicBezierCurve::new(0.5, f64::NAN, 0.5, 1.0),
        CubicBezierCurve::new(0.5, 0.0, f64::INFINITY, 1.0),
        CubicBezierCurve::new(0.5, 0.0, 0.5, f64::NEG_INFINITY),
        CubicBezierCurve::new(f64::NEG_INFINITY, f64::NAN, f64::INFINITY, f64::NAN),
    ];
    for curve in non_finite_curves {
        assert!(matches!(curve.validate(), Err(PresetError::InvalidSpec(_))));
        assert_eq!(curve.evaluate(-0.5), 0.0);
        assert_eq!(curve.evaluate(0.0), 0.0);
        assert_eq!(curve.evaluate(1.0), 1.0);
        assert_eq!(curve.evaluate(1.5), 1.0);
        assert_eq!(curve.evaluate(f64::NAN), 0.0);
        assert_eq!(curve.evaluate(f64::INFINITY), 0.0);
        assert_eq!(curve.evaluate(f64::NEG_INFINITY), 0.0);
        for t in [0.1, 0.25, 0.5, 0.75, 0.9] {
            assert_eq!(
                curve.evaluate(t),
                t,
                "non-finite curve must fall back to linear t"
            );
        }
    }

    // 3. Extreme finite y overflowing 3.0 * y falls back to finite linear t
    let huge_y = CubicBezierCurve::new(0.5, 1e308, 0.5, 1.0);
    assert!(matches!(
        huge_y.validate(),
        Err(PresetError::InvalidSpec(_))
    ));
    for t in [0.25, 0.5, 0.75] {
        let val = huge_y.evaluate(t);
        assert!(val.is_finite(), "huge y produced non-finite value: {val}");
        assert_eq!(val, t, "overflowing y must fall back to linear t");
    }

    // 4. Out-of-range x1/x2: validate rejects, evaluate clamps x1/x2 BEFORE linear shortcut
    let oor_curves = [
        (1.5, 0.0, -0.5, 1.0),
        (-0.8, 0.2, 1.8, 0.9),
        (1.5, 1.5, -0.5, -0.5), // matches pre-clamp linear shortcut if clamping happens too late
    ];
    for (x1, y1, x2, y2) in oor_curves {
        let raw = CubicBezierCurve::new(x1, y1, x2, y2);
        let clamped = CubicBezierCurve::new(x1.clamp(0.0, 1.0), y1, x2.clamp(0.0, 1.0), y2);
        assert!(matches!(raw.validate(), Err(PresetError::InvalidSpec(_))));
        assert_eq!(raw.evaluate(-0.5), 0.0);
        assert_eq!(raw.evaluate(0.0), 0.0);
        assert_eq!(raw.evaluate(1.0), 1.0);
        assert_eq!(raw.evaluate(1.5), 1.0);
        assert_eq!(raw.evaluate(f64::NAN), 0.0);
        assert_eq!(raw.evaluate(f64::INFINITY), 0.0);
        assert_eq!(raw.evaluate(f64::NEG_INFINITY), 0.0);
        for t in [0.1, 0.25, 0.5, 0.75, 0.9] {
            let actual = raw.evaluate(t);
            let expected = clamped.evaluate(t);
            assert!(
                actual.is_finite() && (actual - expected).abs() < 1e-12,
                "out-of-range ({x1},{y1},{x2},{y2}) at t={t}: actual={actual} expected={expected}"
            );
        }
    }
    let shortcut_trap = CubicBezierCurve::new(1.5, 1.5, -0.5, -0.5);
    assert!(
        (shortcut_trap.evaluate(0.25) - 0.25).abs() > 0.1,
        "clamping must occur before linear shortcut check"
    );

    // 5. Valid overshoot/anticipation stays intact
    assert!(CubicBezierCurve::OVERSHOOT_POP.validate().is_ok());
    assert!(CubicBezierCurve::OVERSHOOT_POP.evaluate(0.65) > 1.04);
    let elastic = CubicBezierCurve::new(0.5, -4.0, 0.5, 4.0);
    assert!(elastic.validate().is_ok());
    assert!(elastic.evaluate(0.2) < 0.0);
    assert!(elastic.evaluate(0.8) > 1.0);

    // 6. sample_points boundary & cap guard
    assert_eq!(CubicBezierCurve::EASE_IN_OUT.sample_points(0).len(), 2);
    assert_eq!(CubicBezierCurve::EASE_IN_OUT.sample_points(16).len(), 17);
    let capped = CubicBezierCurve::OVERSHOOT_POP.sample_points(usize::MAX);
    assert_eq!(capped.len(), 10_001);
    assert_eq!(capped.first().copied(), Some((0.0, 0.0)));
    assert_eq!(capped.last().copied(), Some((1.0, 1.0)));
    assert!(capped.iter().all(|(t, y)| t.is_finite() && y.is_finite()));
}

#[test]
fn s2_builtin_catalogs_integrity_search_and_full_clip_decomposition() {
    let presets = builtin_presets();
    assert_eq!(presets.len(), 35);
    let mut seen_preset_ids = BTreeSet::new();
    let mut category_counts: BTreeMap<PresetCategory, usize> = BTreeMap::new();
    let mut transition_styles = BTreeSet::new();

    for preset in &presets {
        assert!(preset.is_builtin, "{} must be builtin", preset.id);
        assert!(!preset.name.trim().is_empty(), "{} empty name", preset.id);
        assert!(
            !preset.description.trim().is_empty(),
            "{} empty description",
            preset.id
        );
        assert!(!preset.tags.is_empty(), "{} empty tags", preset.id);
        assert!(
            seen_preset_ids.insert(preset.id.clone()),
            "duplicate preset id {}",
            preset.id
        );
        preset
            .validate()
            .unwrap_or_else(|e| panic!("builtin '{}' failed validate: {e}", preset.id));
        *category_counts.entry(preset.category).or_insert(0) += 1;

        match preset.category {
            PresetCategory::Transition => {
                let plan = preset
                    .decompose_for_clip()
                    .unwrap_or_else(|e| panic!("transition '{}' failed decompose: {e}", preset.id));
                let tr = plan
                    .transition
                    .expect("transition plan must carry transition");
                assert!((1..=10_000).contains(&tr.duration_ms));
                assert!(tr.intensity.is_finite() && (0.0..=1.0).contains(&tr.intensity));
                transition_styles.insert(format!("{:?}", tr.style));
            }
            PresetCategory::SubtitleStyle | PresetCategory::AudioMix => {
                assert!(
                    matches!(
                        preset.decompose_for_clip(),
                        Err(PresetError::InvalidSpec(_))
                    ),
                    "{} must reject direct clip decomposition",
                    preset.id
                );
            }
            PresetCategory::Animation
            | PresetCategory::Effect
            | PresetCategory::ColorGrade
            | PresetCategory::CropMask
            | PresetCategory::Macro => {
                let plan = preset
                    .decompose_for_clip()
                    .unwrap_or_else(|e| panic!("preset '{}' failed decompose: {e}", preset.id));
                let is_non_rect_mask = matches!(
                    preset.id.as_str(),
                    "builtin_mask_circle_portrait"
                        | "builtin_mask_rounded_card"
                        | "builtin_mask_top_gradient_fade"
                );
                if is_non_rect_mask {
                    assert!(
                        plan.crop.is_none() && !plan.skipped.is_empty(),
                        "non-rectangular mask '{}' must skip crop_mask",
                        preset.id
                    );
                } else if let Some(crop) = plan.crop {
                    assert!(crop.x.is_finite() && crop.y.is_finite());
                    assert!(crop.width.is_finite() && crop.height.is_finite());
                    assert!(crop.width > 0.0 && crop.height > 0.0);
                    assert!(crop.x + crop.width <= 1.0 && crop.y + crop.height <= 1.0);
                }
                assert!(plan.keyframes.iter().all(|kf| {
                    kf.normalized_time.is_finite()
                        && (0.0..=1.0).contains(&kf.normalized_time)
                        && kf.value.is_finite()
                }));
                assert!(plan.effects.iter().all(|fx| fx.intensity.is_finite()));
            }
        }
    }

    assert_eq!(
        category_counts.get(&PresetCategory::Transition).copied(),
        Some(11)
    );
    assert_eq!(
        category_counts.get(&PresetCategory::Animation).copied(),
        Some(7)
    );
    assert_eq!(
        category_counts.get(&PresetCategory::ColorGrade).copied(),
        Some(3)
    );
    assert_eq!(
        category_counts.get(&PresetCategory::Effect).copied(),
        Some(3)
    );
    assert_eq!(
        category_counts.get(&PresetCategory::CropMask).copied(),
        Some(5)
    );
    assert_eq!(
        category_counts.get(&PresetCategory::SubtitleStyle).copied(),
        Some(4)
    );
    assert_eq!(
        category_counts.get(&PresetCategory::AudioMix).copied(),
        Some(2)
    );
    assert_eq!(transition_styles.len(), 11);

    let scenes = builtin_scene_composition_presets();
    assert_eq!(scenes.len(), 4);
    let mut seen_scene_ids = BTreeSet::new();
    for scene in &scenes {
        assert!(scene.is_builtin, "{} must be builtin", scene.id);
        assert!(!scene.name.trim().is_empty(), "{} empty name", scene.id);
        assert!(
            !scene.description.trim().is_empty(),
            "{} empty description",
            scene.id
        );
        assert!(!scene.tags.is_empty(), "{} empty tags", scene.id);
        assert!(seen_scene_ids.insert(scene.id.clone()));
        scene
            .validate()
            .unwrap_or_else(|e| panic!("builtin scene '{}' failed validate: {e}", scene.id));
    }

    // Search edge cases (empty, padded, mixed case, Japanese, unknown ID)
    let store = InMemoryPresetStore::default();
    let flows = PresetLibraryFlows::new(&store);
    assert_eq!(
        flows.search(&PresetSearchQuery::default()).unwrap().len(),
        35
    );
    assert_eq!(
        flows
            .search(&PresetSearchQuery {
                text: Some("   ".to_string()),
                tag: Some("  ".to_string()),
                ..Default::default()
            })
            .unwrap()
            .len(),
        35
    );
    let rgb = flows
        .search(&PresetSearchQuery {
            text: Some("  rGb  ".to_string()),
            ..Default::default()
        })
        .unwrap();
    assert!(rgb.iter().any(|p| p.id == "builtin_transition_rgb_glitch"));
    let jp = flows
        .search(&PresetSearchQuery {
            text: Some("  シネスコ ".to_string()),
            ..Default::default()
        })
        .unwrap();
    assert!(jp.iter().any(|p| p.id == "builtin_mask_cinemascope_235"));
    assert!(matches!(
        flows.get_preset("unknown_preset_id_xyz"),
        Err(PresetError::NotFound(_))
    ));
}

#[test]
fn s3_overrides_macro_validation_crop_subtitle_and_transition_decomposition_guards() {
    // 1. Parameter key validation (padded whitespace / null char)
    for bad_key in ["", "   ", " peak_zoom ", "peak_zoom ", "a\0b"] {
        assert!(
            matches!(
                PresetParamValue::number(1.0).validate(bad_key),
                Err(PresetError::InvalidSpec(_))
            ),
            "key '{bad_key:?}' must be rejected"
        );
    }

    // 2. apply_override rejects invalid base (including Range-on-Range NaN min)
    let nan_range_base = PresetParamValue::Range {
        value: 1.0,
        min: f64::NAN,
        max: 10.0,
        step: Some(0.5),
        unit: Some("EV".to_string()),
    };
    let valid_range_in = PresetParamValue::range(2.0, 0.0, 10.0, None, None);
    assert!(matches!(
        nan_range_base.apply_override("exposure", valid_range_in.clone()),
        Err(PresetError::InvalidSpec(_))
    ));
    assert!(matches!(
        PresetParamValue::color_hex("bad")
            .apply_override("tint", PresetParamValue::color_hex("#ffffff")),
        Err(PresetError::InvalidSpec(_))
    ));

    // 3. apply_override preserves base Range step & unit when incoming omits them
    let valid_range_base = PresetParamValue::range(1.0, 0.0, 10.0, Some(0.5), Some("EV"));
    let merged = valid_range_base
        .apply_override("exposure", valid_range_in)
        .expect("range override valid");
    assert_eq!(
        merged,
        PresetParamValue::Range {
            value: 2.0,
            min: 0.0,
            max: 10.0,
            step: Some(0.5),
            unit: Some("EV".to_string()),
        }
    );

    // 4. tune_preset & create_custom_macro reject corrupt base even when overridden
    let mut bad_dur_base = make_minimal_transition("bad_dur");
    bad_dur_base.duration_ms = Some(0);
    assert!(matches!(
        tune_preset(
            &bad_dur_base,
            &PresetTuningOverrides {
                duration_ms: Some(400),
                ..Default::default()
            }
        ),
        Err(PresetError::InvalidSpec(_))
    ));
    assert!(matches!(
        create_custom_macro(
            CustomMacroInput {
                id: "macro_from_bad_dur".to_string(),
                name: "不正継承".to_string(),
                duration_ms: Some(400),
                ..Default::default()
            },
            &[bad_dur_base]
        ),
        Err(PresetError::InvalidSpec(_))
    ));

    let mut bad_color_base = make_minimal_transition("bad_color");
    bad_color_base.color_grade = Some(PresetColorTemplate {
        exposure: f64::NAN,
        ..Default::default()
    });
    assert!(matches!(
        tune_preset(
            &bad_color_base,
            &PresetTuningOverrides {
                color_grade_override: Some(PresetColorTemplate::default()),
                ..Default::default()
            }
        ),
        Err(PresetError::InvalidSpec(_))
    ));
    assert!(matches!(
        create_custom_macro(
            CustomMacroInput {
                id: "macro_from_bad_color".to_string(),
                name: "不正色継承".to_string(),
                color_grade: Some(PresetColorTemplate::default()),
                ..Default::default()
            },
            &[bad_color_base]
        ),
        Err(PresetError::InvalidSpec(_))
    ));

    let mut bad_param_base = make_minimal_transition("bad_param");
    bad_param_base
        .parameters
        .insert("x".to_string(), PresetParamValue::number(f64::NAN));
    let mut fix_params = BTreeMap::new();
    fix_params.insert("x".to_string(), PresetParamValue::number(1.0));
    assert!(matches!(
        tune_preset(
            &bad_param_base,
            &PresetTuningOverrides {
                parameter_overrides: fix_params.clone(),
                ..Default::default()
            }
        ),
        Err(PresetError::InvalidSpec(_))
    ));
    assert!(matches!(
        create_custom_macro(
            CustomMacroInput {
                id: "macro_from_bad_param".to_string(),
                name: "不正引数継承".to_string(),
                parameters: fix_params,
                ..Default::default()
            },
            &[bad_param_base]
        ),
        Err(PresetError::InvalidSpec(_))
    ));

    // 5. Valid macro combining two built-in presets with differing Range bounds still succeeds
    let warm = builtin_presets()
        .into_iter()
        .find(|p| p.id == "builtin_look_cinematic_warm")
        .unwrap();
    let mono = builtin_presets()
        .into_iter()
        .find(|p| p.id == "builtin_look_monochrome_high_contrast")
        .unwrap();
    assert!(create_custom_macro(
        CustomMacroInput {
            id: "macro_warm_mono".to_string(),
            name: "暖色モノクロ合成".to_string(),
            ..Default::default()
        },
        &[warm, mono]
    )
    .is_ok());

    // 6. PresetMaskTemplate zero-area edge, aspect_ratio validation, and clamped crop output
    for (x, y, w, h) in [(1.0, 0.0, 0.000_05, 0.5), (0.0, 1.0, 0.5, 0.000_05)] {
        let mask = PresetMaskTemplate {
            shape: PresetMaskShape::Rectangle,
            aspect_ratio: None,
            x,
            y,
            width: w,
            height: h,
            corner_radius: 0.0,
            feather: 0.0,
            gradient_angle_deg: 0.0,
            invert: false,
            fit_cover: false,
        };
        assert!(matches!(mask.validate(), Err(PresetError::InvalidSpec(_))));
    }
    for bad_ar in [
        "   ", "abc", "0:1", "16:0", "-1:1", "-0:1", "16:9:1", "16:NaN", "16:Inf",
    ] {
        let mask = PresetMaskTemplate {
            shape: PresetMaskShape::Rectangle,
            aspect_ratio: Some(bad_ar.to_string()),
            x: 0.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
            corner_radius: 0.0,
            feather: 0.0,
            gradient_angle_deg: 0.0,
            invert: false,
            fit_cover: false,
        };
        assert!(
            matches!(mask.validate(), Err(PresetError::InvalidSpec(_))),
            "aspect_ratio '{bad_ar}' must be rejected"
        );
    }
    for good_ar in ["9:16", "2.35:1", "1:1"] {
        let mask = PresetMaskTemplate {
            shape: PresetMaskShape::Rectangle,
            aspect_ratio: Some(good_ar.to_string()),
            x: 0.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
            corner_radius: 0.0,
            feather: 0.0,
            gradient_angle_deg: 0.0,
            invert: false,
            fit_cover: false,
        };
        assert!(
            mask.validate().is_ok(),
            "aspect_ratio '{good_ar}' must pass"
        );
    }

    let edge_crop_preset = make_minimal_crop_preset(PresetMaskTemplate {
        shape: PresetMaskShape::Rectangle,
        aspect_ratio: Some("16:9".to_string()),
        x: 0.5,
        y: 0.2,
        width: 0.500_05,
        height: 0.800_05,
        corner_radius: 0.0,
        feather: 0.0,
        gradient_angle_deg: 0.0,
        invert: false,
        fit_cover: true,
    });
    let crop = edge_crop_preset
        .decompose_for_clip()
        .expect("rounding-tolerance crop decomposes")
        .crop
        .expect("crop present");
    assert!(crop.width > 0.0 && crop.height > 0.0);
    assert!(
        crop.x + crop.width <= 1.0,
        "x+width={}",
        crop.x + crop.width
    );
    assert!(
        crop.y + crop.height <= 1.0,
        "y+height={}",
        crop.y + crop.height
    );

    // 7. PresetSubtitleTemplate font_family null char & animation enum contract
    let base_sub = PresetSubtitleTemplate {
        font_family: "Noto Sans JP".to_string(),
        font_size: 40,
        font_weight: 600,
        color_hex: "#ffffff".to_string(),
        outline_color_hex: "#000000".to_string(),
        outline_width: 2.0,
        background_hex: "#000000".to_string(),
        background_opacity: 0.5,
        position: "bottom".to_string(),
        offset_x: 0.0,
        offset_y: 0.0,
        letter_spacing: 0.5,
        animation: "fade".to_string(),
    };
    let mut null_font = base_sub.clone();
    null_font.font_family = "Noto\0Sans".to_string();
    assert!(matches!(
        null_font.validate(),
        Err(PresetError::InvalidSpec(_))
    ));
    let mut bad_anim = base_sub.clone();
    bad_anim.animation = "bounce".to_string();
    assert!(matches!(
        bad_anim.validate(),
        Err(PresetError::InvalidSpec(_))
    ));
    for good_anim in [
        "",
        "none",
        "fade",
        "slide_up",
        "pop",
        "typewriter",
        " Fade ",
    ] {
        let mut s = base_sub.clone();
        s.animation = good_anim.to_string();
        assert!(
            s.validate().is_ok(),
            "animation '{good_anim}' must be valid"
        );
    }

    // 8. Transition decompose_for_clip validation & disabled effect exclusion
    let mut bad_color_tr = make_minimal_transition("builtin_transition_white_flash");
    bad_color_tr.parameters.insert(
        "flash_color".to_string(),
        PresetParamValue::text("not-a-color"),
    );
    assert!(matches!(
        bad_color_tr.decompose_for_clip(),
        Err(PresetError::InvalidSpec(_))
    ));

    for key in ["angle_deg", "spin_angle_deg"] {
        for bad_angle in [-721.0, 721.0, 1e100] {
            let mut tr = make_minimal_transition("builtin_transition_angled_wipe");
            tr.parameters
                .insert(key.to_string(), PresetParamValue::number(bad_angle));
            assert!(
                matches!(tr.decompose_for_clip(), Err(PresetError::InvalidSpec(_))),
                "{key}={bad_angle} must be rejected"
            );
        }
        for good_angle in [-720.0, 720.0] {
            let mut tr = make_minimal_transition("builtin_transition_angled_wipe");
            tr.parameters
                .insert(key.to_string(), PresetParamValue::number(good_angle));
            let out = tr
                .decompose_for_clip()
                .expect("boundary angle must succeed")
                .transition
                .unwrap();
            assert_eq!(out.angle_deg, Some(good_angle));
        }
    }

    // Only disabled effect -> style unresolved (rejected)
    let mut only_disabled = make_minimal_transition("custom_disabled_only");
    only_disabled.effects.push(PresetEffectTemplate {
        kind: "flash".to_string(),
        enabled: false,
        intensity: 1.0,
        color_hex: Some("#ff0000".to_string()),
        secondary: None,
        params: BTreeMap::new(),
    });
    assert!(matches!(
        only_disabled.decompose_for_clip(),
        Err(PresetError::InvalidSpec(_))
    ));

    // Coexisting resolvable style + disabled red effect -> disabled color must NOT be borrowed
    let mut coexist_disabled = make_minimal_transition("custom_coexist_disabled");
    coexist_disabled.parameters.insert(
        "transition_style".to_string(),
        PresetParamValue::text("cross_dissolve"),
    );
    coexist_disabled.effects.push(PresetEffectTemplate {
        kind: "flash".to_string(),
        enabled: false,
        intensity: 1.0,
        color_hex: Some("#ff0000".to_string()),
        secondary: None,
        params: BTreeMap::new(),
    });
    let plan = coexist_disabled
        .decompose_for_clip()
        .expect("resolvable style with disabled effect succeeds");
    let tr = plan.transition.unwrap();
    assert_eq!(tr.style, PresetTransitionStyleKey::CrossDissolve);
    assert_eq!(tr.color_hex, None, "disabled effect color must not leak");

    // Case/whitespace-insensitive enabled effect kind resolves cleanly
    let mut case_fx = make_minimal_transition("custom_case_fx");
    case_fx.effects.push(PresetEffectTemplate {
        kind: " FLASH ".to_string(),
        enabled: true,
        intensity: 0.8,
        color_hex: None,
        secondary: None,
        params: BTreeMap::new(),
    });
    case_fx.effects.push(PresetEffectTemplate {
        kind: "glow".to_string(),
        enabled: false,
        intensity: 0.5,
        color_hex: Some("#00ff00".to_string()),
        secondary: None,
        params: BTreeMap::new(),
    });
    let tr_case = case_fx
        .decompose_for_clip()
        .expect("trimmed uppercase flash effect resolves")
        .transition
        .unwrap();
    assert_eq!(tr_case.style, PresetTransitionStyleKey::WhiteFlash);
    assert_eq!(tr_case.color_hex, None);
}

#[test]
fn s4_scene_composition_duplicate_keys_caps_timing_and_invalid_specs() {
    let scenes = builtin_scene_composition_presets();

    // 1. Concrete needs_proportional_time_scaling assertions
    let staggered = scenes
        .iter()
        .find(|s| s.id == "builtin_scene_staggered_3row_gallery")
        .unwrap();
    assert!(staggered.needs_proportional_time_scaling(1));
    assert!(staggered.needs_proportional_time_scaling(750));
    assert!(!staggered.needs_proportional_time_scaling(1_000));
    assert!(!staggered.needs_proportional_time_scaling(4_000));
    assert!(!staggered.needs_proportional_time_scaling(600_000));

    let cinema = scenes
        .iter()
        .find(|s| s.id == "builtin_scene_cinemascope_dramatic")
        .unwrap();
    assert!(!cinema.needs_proportional_time_scaling(1));
    assert!(!cinema.needs_proportional_time_scaling(5_000));

    // 2. Overflow-free timing across extreme durations for all 4 built-in scenes
    for scene in &scenes {
        for scene_ms in [0u32, 1, 750, 1_000, 4_000, 600_000, u32::MAX] {
            let bound = scene_ms.max(1);
            let _ = scene.needs_proportional_time_scaling(scene_ms);
            for scale_timing in [true, false] {
                for slot in &scene.slots {
                    let (start, dur) =
                        slot.resolve_timing(scene.default_duration_ms, scene_ms, scale_timing);
                    assert!(
                        start < bound,
                        "{} scene_ms={scene_ms} start={start}",
                        scene.id
                    );
                    assert!(dur >= 1);
                    assert!(
                        start.saturating_add(dur) <= bound,
                        "{} scene_ms={scene_ms} start={start} dur={dur}",
                        scene.id
                    );
                    if scene_ms >= 1 {
                        assert!(start.checked_add(dur).is_some_and(|end| end <= scene_ms));
                    }
                }
            }
        }
    }

    // 3. Whitespace-differing duplicate slot_key, padded slot_key, null chars
    let dup_ws = make_minimal_scene(
        vec![make_minimal_slot("row_top"), make_minimal_slot(" row_top ")],
        Vec::new(),
    );
    assert!(matches!(
        dup_ws.validate(),
        Err(PresetError::InvalidSpec(_))
    ));
    let padded_key = make_minimal_scene(vec![make_minimal_slot(" slot_1 ")], Vec::new());
    assert!(matches!(
        padded_key.validate(),
        Err(PresetError::InvalidSpec(_))
    ));
    let null_key = make_minimal_scene(vec![make_minimal_slot("slot\0bad")], Vec::new());
    assert!(matches!(
        null_key.validate(),
        Err(PresetError::InvalidSpec(_))
    ));
    let mut null_label = make_minimal_slot("slot_1");
    null_label.label = "ラベル\0不正".to_string();
    assert!(matches!(
        make_minimal_scene(vec![null_label], Vec::new()).validate(),
        Err(PresetError::InvalidSpec(_))
    ));
    let mut null_name = make_minimal_scene(vec![make_minimal_slot("slot_1")], Vec::new());
    null_name.name = "名前\0不正".to_string();
    assert!(matches!(
        null_name.validate(),
        Err(PresetError::InvalidSpec(_))
    ));

    // 4. Collection upper bounds (exact boundary passes, +1 rejected)
    let slots_256: Vec<_> = (0..256)
        .map(|i| make_minimal_slot(&format!("s_{i}")))
        .collect();
    assert!(make_minimal_scene(slots_256.clone(), Vec::new())
        .validate()
        .is_ok());
    let mut slots_257 = slots_256;
    slots_257.push(make_minimal_slot("s_256"));
    assert!(matches!(
        make_minimal_scene(slots_257, Vec::new()).validate(),
        Err(PresetError::InvalidSpec(_))
    ));

    let lb_overlay = SceneOverlaySpec::CinemaLetterbox {
        aspect_ratio: 2.35,
        color_hex: "#000000".to_string(),
        opacity: 1.0,
    };
    let overlays_64 = vec![lb_overlay.clone(); 64];
    assert!(
        make_minimal_scene(vec![make_minimal_slot("s0")], overlays_64.clone())
            .validate()
            .is_ok()
    );
    let mut overlays_65 = overlays_64;
    overlays_65.push(lb_overlay);
    assert!(matches!(
        make_minimal_scene(vec![make_minimal_slot("s0")], overlays_65).validate(),
        Err(PresetError::InvalidSpec(_))
    ));

    let pos_64: Vec<f64> = (1..=64).map(|i| i as f64 / 65.0).collect();
    let div_64 = SceneOverlaySpec::SplitDivider {
        orientation: SplitDividerOrientation::Horizontal,
        positions: pos_64.clone(),
        thickness_px: 2,
        color_hex: "#000000".to_string(),
    };
    assert!(div_64.validate().is_ok());
    let mut pos_65 = pos_64;
    pos_65.push(0.5);
    let div_65 = SceneOverlaySpec::SplitDivider {
        orientation: SplitDividerOrientation::Horizontal,
        positions: pos_65,
        thickness_px: 2,
        color_hex: "#000000".to_string(),
    };
    assert!(matches!(
        div_65.validate(),
        Err(PresetError::InvalidSpec(_))
    ));

    // 5. Invalid overlays & slot specs
    let bad_overlays = [
        SceneOverlaySpec::FilmStripFrame {
            edge: FilmStripEdge::TopBottom,
            bar_ratio: 0.50,
            frame_color_hex: "#000000".to_string(),
            hole_color_hex: "#ffffff".to_string(),
            hole_count: 10,
            border_px: 2,
        },
        SceneOverlaySpec::FilmStripFrame {
            edge: FilmStripEdge::TopBottom,
            bar_ratio: f64::NAN,
            frame_color_hex: "#000000".to_string(),
            hole_color_hex: "#ffffff".to_string(),
            hole_count: 10,
            border_px: 2,
        },
        SceneOverlaySpec::FilmStripFrame {
            edge: FilmStripEdge::TopBottom,
            bar_ratio: 0.12,
            frame_color_hex: "#000000".to_string(),
            hole_color_hex: "#ffffff".to_string(),
            hole_count: 0,
            border_px: 2,
        },
        SceneOverlaySpec::FilmStripFrame {
            edge: FilmStripEdge::TopBottom,
            bar_ratio: 0.12,
            frame_color_hex: "#000000".to_string(),
            hole_color_hex: "#ffffff".to_string(),
            hole_count: 65,
            border_px: 2,
        },
        SceneOverlaySpec::FilmStripFrame {
            edge: FilmStripEdge::TopBottom,
            bar_ratio: 0.12,
            frame_color_hex: "#000000".to_string(),
            hole_color_hex: "#ffffff".to_string(),
            hole_count: 10,
            border_px: 65,
        },
        SceneOverlaySpec::CinemaLetterbox {
            aspect_ratio: 0.1,
            color_hex: "#000000".to_string(),
            opacity: 1.0,
        },
        SceneOverlaySpec::CinemaLetterbox {
            aspect_ratio: 11.0,
            color_hex: "#000000".to_string(),
            opacity: 1.0,
        },
        SceneOverlaySpec::CinemaLetterbox {
            aspect_ratio: f64::NAN,
            color_hex: "#000000".to_string(),
            opacity: 1.0,
        },
        SceneOverlaySpec::CinemaLetterbox {
            aspect_ratio: f64::INFINITY,
            color_hex: "#000000".to_string(),
            opacity: 1.0,
        },
        SceneOverlaySpec::CinemaLetterbox {
            aspect_ratio: 2.35,
            color_hex: "#000000".to_string(),
            opacity: -0.1,
        },
        SceneOverlaySpec::CinemaLetterbox {
            aspect_ratio: 2.35,
            color_hex: "#000000".to_string(),
            opacity: 1.2,
        },
        SceneOverlaySpec::SplitDivider {
            orientation: SplitDividerOrientation::Vertical,
            positions: Vec::new(),
            thickness_px: 2,
            color_hex: "#000000".to_string(),
        },
        SceneOverlaySpec::SplitDivider {
            orientation: SplitDividerOrientation::Vertical,
            positions: vec![0.0],
            thickness_px: 2,
            color_hex: "#000000".to_string(),
        },
        SceneOverlaySpec::SplitDivider {
            orientation: SplitDividerOrientation::Vertical,
            positions: vec![1.0],
            thickness_px: 2,
            color_hex: "#000000".to_string(),
        },
        SceneOverlaySpec::SplitDivider {
            orientation: SplitDividerOrientation::Vertical,
            positions: vec![f64::NAN],
            thickness_px: 2,
            color_hex: "#000000".to_string(),
        },
        SceneOverlaySpec::SplitDivider {
            orientation: SplitDividerOrientation::Vertical,
            positions: vec![0.5],
            thickness_px: 0,
            color_hex: "#000000".to_string(),
        },
        SceneOverlaySpec::SplitDivider {
            orientation: SplitDividerOrientation::Vertical,
            positions: vec![0.5],
            thickness_px: 129,
            color_hex: "#000000".to_string(),
        },
    ];
    for bad in bad_overlays {
        assert!(matches!(bad.validate(), Err(PresetError::InvalidSpec(_))));
    }

    let mut bad_slots: Vec<SceneSlotSpec> = Vec::new();
    for val in [-1.0, f64::NAN, f64::INFINITY] {
        let mut s = make_minimal_slot("s");
        s.scale = val;
        bad_slots.push(s);
        let mut s = make_minimal_slot("s");
        s.opacity = val;
        bad_slots.push(s);
    }
    for val in [f64::NAN, 5.0] {
        let mut s = make_minimal_slot("s");
        s.pos_x = val;
        bad_slots.push(s);
        let mut s = make_minimal_slot("s");
        s.pos_y = val;
        bad_slots.push(s);
    }
    for val in [f64::NAN, 4000.0] {
        let mut s = make_minimal_slot("s");
        s.rotation = val;
        bad_slots.push(s);
    }
    let mut s_kind = make_minimal_slot("s");
    s_kind.accepted_kinds = vec!["audio".to_string()];
    bad_slots.push(s_kind);
    let mut s_fit = make_minimal_slot("s");
    s_fit.fit_mode = Some("stretch".to_string());
    bad_slots.push(s_fit);
    let mut s_blend = make_minimal_slot("s");
    s_blend.blend_mode = Some("difference".to_string());
    bad_slots.push(s_blend);
    let mut s_tr = make_minimal_slot("s");
    s_tr.transition_in = Some("unknown_wipe".to_string());
    bad_slots.push(s_tr);
    let mut s_off = make_minimal_slot("s");
    s_off.start_offset_ms = 4_000;
    bad_slots.push(s_off);

    for bad_slot in bad_slots {
        assert!(matches!(
            bad_slot.validate(4_000),
            Err(PresetError::InvalidSpec(_))
        ));
    }
}
