use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

use shitateya_core::features::presets::adapters::{InMemoryPresetStore, JsonFilePresetStore};
use shitateya_core::features::presets::application::flows::{
    PresetLibraryFlows, PresetSearchQuery,
};
use shitateya_core::features::presets::domain::{
    CubicBezierCurve, CustomMacroInput, PresetCategory, PresetEffectTemplate, PresetError,
    PresetParamValue, PresetTuningOverrides,
};

static SCENARIO_DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempPresetDir {
    root: PathBuf,
}

impl TempPresetDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_presets_scenario_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp preset directory should be created");
        Self { root }
    }

    fn path(&self) -> &PathBuf {
        &self.root
    }
}

impl Drop for TempPresetDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn builtin_catalog_discovery_category_search_and_cubic_bezier_evaluation_scenario() {
    let store = InMemoryPresetStore::default();
    let flows = PresetLibraryFlows::new(&store);

    // 1. Built-in standard catalog must provide 30+ validated, non-black-box presets
    let catalog = flows.list_all().expect("builtin catalog should load");
    assert!(
        catalog.len() >= 30,
        "expected at least 30 built-in presets, got {}",
        catalog.len()
    );

    let mut seen_ids = BTreeSet::new();
    for preset in &catalog {
        assert!(
            preset.is_builtin,
            "catalog entry '{}' must be built-in",
            preset.id
        );
        assert!(
            seen_ids.insert(preset.id.clone()),
            "duplicate preset id '{}'",
            preset.id
        );
        preset
            .validate()
            .unwrap_or_else(|err| panic!("built-in preset '{}' must be valid: {err}", preset.id));
    }

    // 2. Verify category counts and required presets across all creative families
    let transitions = flows
        .search(&PresetSearchQuery {
            category: Some(PresetCategory::Transition),
            ..PresetSearchQuery::default()
        })
        .expect("transition search should succeed");
    assert_eq!(transitions.len(), 11);
    for expected_name in [
        "クロスディゾルブ",
        "黒ディップ",
        "白フラッシュ",
        "ホイップズームイン",
        "ホイップズームアウト",
        "スピン回転",
        "ブラーディゾルブ",
        "ライトリーク光漏れ",
        "RGB グリッチ",
        "フィルムバーン",
        "角度ワイプ",
    ] {
        assert!(
            transitions.iter().any(|p| p.name == expected_name),
            "missing transition preset '{expected_name}'"
        );
    }

    let animations = flows
        .search(&PresetSearchQuery {
            category: Some(PresetCategory::Animation),
            ..PresetSearchQuery::default()
        })
        .expect("animation search should succeed");
    assert_eq!(animations.len(), 7);
    for expected_name in [
        "ケン・バーンズ寄り",
        "引きパン",
        "ポップイン",
        "下スライド",
        "横スナップ",
        "カメラシェイク",
        "パルス",
    ] {
        assert!(
            animations.iter().any(|p| p.name == expected_name),
            "missing animation preset '{expected_name}'"
        );
    }

    let effects = flows
        .search(&PresetSearchQuery {
            category: Some(PresetCategory::Effect),
            ..PresetSearchQuery::default()
        })
        .expect("effect search should succeed");
    let color_grades = flows
        .search(&PresetSearchQuery {
            category: Some(PresetCategory::ColorGrade),
            ..PresetSearchQuery::default()
        })
        .expect("color grade search should succeed");
    assert_eq!(effects.len() + color_grades.len(), 6);

    let crop_masks = flows
        .search(&PresetSearchQuery {
            category: Some(PresetCategory::CropMask),
            ..PresetSearchQuery::default()
        })
        .expect("crop mask search should succeed");
    assert_eq!(crop_masks.len(), 5);
    for expected_name in [
        "9:16 全面カバー",
        "シネスコ 2.35:1",
        "円形ポートレート",
        "角丸カード",
        "上部グラデーションフェード",
    ] {
        assert!(
            crop_masks.iter().any(|p| p.name == expected_name),
            "missing crop/mask preset '{expected_name}'"
        );
    }

    let subtitles = flows
        .search(&PresetSearchQuery {
            category: Some(PresetCategory::SubtitleStyle),
            ..PresetSearchQuery::default()
        })
        .expect("subtitle search should succeed");
    assert_eq!(subtitles.len(), 4);
    for expected_name in [
        "標準下部",
        "シネマティック細字",
        "強調ボックス",
        "上部ハイライト",
    ] {
        assert!(
            subtitles.iter().any(|p| p.name == expected_name),
            "missing subtitle preset '{expected_name}'"
        );
    }

    // 3. Tag and bilingual text search
    let whip_results = flows
        .search(&PresetSearchQuery {
            tag: Some("whip".to_string()),
            ..PresetSearchQuery::default()
        })
        .expect("tag search should succeed");
    assert!(whip_results
        .iter()
        .any(|p| p.id == "builtin_transition_whip_zoom_in"));
    assert!(whip_results
        .iter()
        .any(|p| p.id == "builtin_transition_whip_zoom_out"));

    let jp_results = flows
        .search(&PresetSearchQuery {
            text: Some("暗所救済".to_string()),
            ..PresetSearchQuery::default()
        })
        .expect("Japanese text search should succeed");
    assert_eq!(jp_results.len(), 1);
    assert_eq!(jp_results[0].id, "builtin_look_bright_vivid_rescue");

    // 4. Cubic Bezier curve accuracy: boundary conditions, easing shapes, overshoot, and validation
    let named_curves = [
        CubicBezierCurve::LINEAR,
        CubicBezierCurve::EASE_IN,
        CubicBezierCurve::EASE_OUT,
        CubicBezierCurve::EASE_IN_OUT,
        CubicBezierCurve::OVERSHOOT_POP,
        CubicBezierCurve::WHIP_SNAP,
    ];
    for curve in named_curves {
        curve.validate().expect("named curve must be valid");
        assert_eq!(curve.evaluate(0.0), 0.0);
        assert_eq!(curve.evaluate(1.0), 1.0);
    }

    assert!((CubicBezierCurve::LINEAR.evaluate(0.37) - 0.37).abs() < 1e-12);
    assert!(CubicBezierCurve::EASE_IN.evaluate(0.25) < 0.15);
    assert!(CubicBezierCurve::EASE_OUT.evaluate(0.25) > 0.35);
    assert!((CubicBezierCurve::EASE_IN_OUT.evaluate(0.5) - 0.5).abs() < 1e-6);

    let overshoot_peak = CubicBezierCurve::OVERSHOOT_POP.evaluate(0.65);
    assert!(
        overshoot_peak > 1.04,
        "OVERSHOOT_POP must overshoot > 1.0, got {overshoot_peak}"
    );

    assert!(CubicBezierCurve::WHIP_SNAP.evaluate(0.2) < 0.08);
    assert!((CubicBezierCurve::WHIP_SNAP.evaluate(0.5) - 0.5).abs() < 1e-6);
    assert!(CubicBezierCurve::WHIP_SNAP.evaluate(0.8) > 0.92);

    let invalid_curve = CubicBezierCurve::new(1.25, 0.0, 0.5, 1.0);
    assert!(matches!(
        invalid_curve.validate(),
        Err(PresetError::InvalidSpec(_))
    ));
}

#[test]
fn whip_zoom_tuning_custom_macro_persistence_builtin_protection_and_json_exchange_scenario() {
    let temp_dir = TempPresetDir::new("macro_lifecycle");
    let file_store = JsonFilePresetStore::new(temp_dir.path());
    let flows = PresetLibraryFlows::new(&file_store);

    // 1. Inspect built-in "ホイップズームイン" and reject out-of-range tuning overrides
    let whip_base = flows
        .get_preset("builtin_transition_whip_zoom_in")
        .expect("whip zoom in built-in should exist");
    assert_eq!(whip_base.name, "ホイップズームイン");
    assert_eq!(whip_base.curve, CubicBezierCurve::WHIP_SNAP);
    assert!(!whip_base.keyframes.is_empty());
    assert!(!whip_base.effects.is_empty());

    let mut invalid_params = BTreeMap::new();
    invalid_params.insert("peak_zoom".to_string(), PresetParamValue::number(12.5));
    let out_of_range = flows.tune_preset(
        "builtin_transition_whip_zoom_in",
        &PresetTuningOverrides {
            parameter_overrides: invalid_params,
            ..PresetTuningOverrides::default()
        },
    );
    assert!(matches!(out_of_range, Err(PresetError::InvalidSpec(_))));

    // 2. Tune "ホイップズームイン" (curve, duration, parameters, extra effect) and save as custom macro
    let custom_curve = CubicBezierCurve::new(0.90, 0.0, 0.12, 1.08);
    let mut tuned_params = BTreeMap::new();
    tuned_params.insert("peak_zoom".to_string(), PresetParamValue::number(3.8));
    tuned_params.insert("blur_strength".to_string(), PresetParamValue::number(28.0));

    let mut extra_glow = PresetEffectTemplate::new("glow", 0.45);
    extra_glow.color_hex = Some("#ffe6b3".to_string());

    let saved_macro = flows
        .tune_and_save_macro(
            "builtin_transition_whip_zoom_in",
            &PresetTuningOverrides {
                new_id: Some("macro_beat_whip_zoom".to_string()),
                new_name: Some("ビート合わせ超速ホイップズーム".to_string()),
                new_description: Some(
                    "サビ直前用に 260ms へ短縮し光彩を加えた独自ズームマクロ".to_string(),
                ),
                new_category: Some(PresetCategory::Macro),
                extra_tags: vec!["custom".to_string(), "mv_hook".to_string()],
                duration_ms: Some(260),
                curve: Some(custom_curve),
                parameter_overrides: tuned_params,
                append_effects: vec![extra_glow],
                ..PresetTuningOverrides::default()
            },
        )
        .expect("tuned whip zoom macro should persist to disk");

    assert!(!saved_macro.is_builtin);
    assert_eq!(saved_macro.id, "macro_beat_whip_zoom");
    assert_eq!(saved_macro.duration_ms, Some(260));
    assert_eq!(saved_macro.curve, custom_curve);
    assert_eq!(
        saved_macro
            .parameters
            .get("peak_zoom")
            .and_then(PresetParamValue::as_f64),
        Some(3.8)
    );
    assert_eq!(saved_macro.effects.len(), whip_base.effects.len() + 1);
    assert_eq!(
        saved_macro.source_preset_ids,
        vec!["builtin_transition_whip_zoom_in".to_string()]
    );

    let persisted_file = temp_dir.path().join("macro_beat_whip_zoom.preset.json");
    assert!(
        persisted_file.is_file(),
        "expected atomic preset file at {}",
        persisted_file.display()
    );

    // 3. Reopen the same directory from a brand-new JsonFilePresetStore instance and verify restoration
    let reopened_store = JsonFilePresetStore::new(temp_dir.path());
    let reopened_flows = PresetLibraryFlows::new(&reopened_store);

    let reloaded = reopened_flows
        .get_preset("macro_beat_whip_zoom")
        .expect("saved custom macro should reload from fresh file store");
    assert_eq!(reloaded, saved_macro);

    let custom_only = reopened_flows
        .search(&PresetSearchQuery {
            custom_only: true,
            ..PresetSearchQuery::default()
        })
        .expect("custom-only query should succeed");
    assert_eq!(custom_only.len(), 1);
    assert_eq!(custom_only[0].id, "macro_beat_whip_zoom");

    // 4. Built-in presets must be protected from deletion and mutation
    assert!(matches!(
        reopened_flows.delete_preset("builtin_transition_whip_zoom_in"),
        Err(PresetError::BuiltinProtected(_))
    ));
    assert!(matches!(
        reopened_flows.update_custom_preset(
            "builtin_transition_whip_zoom_in",
            &PresetTuningOverrides {
                duration_ms: Some(300),
                ..PresetTuningOverrides::default()
            }
        ),
        Err(PresetError::BuiltinProtected(_))
    ));
    let mut forged_builtin = saved_macro.clone();
    forged_builtin.id = "builtin_transition_whip_zoom_in".to_string();
    assert!(matches!(
        reopened_flows.save_custom_preset(forged_builtin),
        Err(PresetError::BuiltinProtected(_))
    ));

    // 5. Compose a multi-preset custom macro (look + film grain + cinemascope mask)
    let composed = reopened_flows
        .create_and_save_macro(
            CustomMacroInput {
                id: "macro_cinema_trailer_pack".to_string(),
                name: "シネマ予告編ワンタップパック".to_string(),
                description:
                    "暖色グレード＋フィルム粒子＋2.35:1 シネスコ枠を一括適用する独自マクロ"
                        .to_string(),
                tags: vec!["trailer".to_string()],
                ..CustomMacroInput::default()
            },
            &[
                "builtin_look_cinematic_warm".to_string(),
                "builtin_effect_film_grain_vignette".to_string(),
                "builtin_mask_cinemascope_235".to_string(),
            ],
        )
        .expect("multi-preset custom macro should be created and saved");
    assert_eq!(composed.category, PresetCategory::Macro);
    assert!(composed.color_grade.is_some());
    assert!(composed.crop_mask.is_some());
    assert!(composed.effects.len() >= 2);
    assert_eq!(composed.source_preset_ids.len(), 3);

    // 6. Update existing custom macro in place, duplicate it, and export/import via JSON
    let updated = reopened_flows
        .update_custom_preset(
            "macro_beat_whip_zoom",
            &PresetTuningOverrides {
                duration_ms: Some(220),
                ..PresetTuningOverrides::default()
            },
        )
        .expect("updating custom macro in place should succeed");
    assert_eq!(updated.duration_ms, Some(220));

    let duplicated = reopened_flows
        .duplicate_preset(
            "macro_beat_whip_zoom",
            "macro_beat_whip_zoom_v2".to_string(),
            Some("ビート合わせ超速ホイップズーム v2".to_string()),
        )
        .expect("duplicating custom macro should succeed");
    assert_eq!(duplicated.id, "macro_beat_whip_zoom_v2");
    assert_eq!(duplicated.duration_ms, Some(220));
    assert!(!duplicated.is_builtin);

    let exported_json = reopened_flows
        .export_preset_json("macro_beat_whip_zoom_v2")
        .expect("exporting custom macro JSON should succeed");

    let target_memory_store = InMemoryPresetStore::default();
    let target_flows = PresetLibraryFlows::new(&target_memory_store);
    let imported = target_flows
        .import_preset_json(&exported_json, None, false)
        .expect("importing exported preset JSON should succeed");
    assert_eq!(imported, duplicated);

    assert!(matches!(
        target_flows.import_preset_json(&exported_json, None, false),
        Err(PresetError::AlreadyExists(_))
    ));
    let overwritten = target_flows
        .import_preset_json(&exported_json, None, true)
        .expect("import with overwrite=true should succeed");
    assert_eq!(overwritten.id, duplicated.id);

    // 7. Delete custom macros and verify removal from disk and catalog
    reopened_flows
        .delete_preset("macro_beat_whip_zoom")
        .expect("deleting custom macro should succeed");
    reopened_flows
        .delete_preset("macro_beat_whip_zoom_v2")
        .expect("deleting duplicated macro should succeed");
    reopened_flows
        .delete_preset("macro_cinema_trailer_pack")
        .expect("deleting composed macro should succeed");

    assert!(!persisted_file.exists());
    assert!(matches!(
        reopened_flows.get_preset("macro_beat_whip_zoom"),
        Err(PresetError::NotFound(_))
    ));
    assert!(matches!(
        reopened_flows.delete_preset("macro_beat_whip_zoom"),
        Err(PresetError::NotFound(_))
    ));
}
