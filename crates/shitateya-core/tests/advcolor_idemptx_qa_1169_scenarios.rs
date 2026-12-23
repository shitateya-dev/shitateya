//! 利用者シナリオ: 高度な色調補正と一括編集トランザクション保護の
//! 境界・数値/文字列安全・後方互換 QA（Issue #1169）。
//!
//! 正本: `docs/system/scenarios/advcolor-idemptx-qa-1169.md`

use std::collections::BTreeMap;

use shitateya_core::features::timeline::domain::advanced_color::{
    evaluate_effective_grade_with_node_graph, ClipAdvancedColorSpec, ClipLutSpec, ColorCurvePoint,
    ColorCurvesSpec, ColorNodeGraphSpec, ColorNodeKind, ColorNodeTopology, ColorPipelineNode,
    CustomLutEntry, FilmGrainSize, FilmLookSpec, HslQualifierGrade, HslQualifierSpec,
    PowerWindowGrade, PowerWindowShape, PowerWindowSpec, SerialCustomGradeDelta, MAX_BLOOM_RADIUS,
    MAX_COLOR_PIPELINE_NODES, MAX_HALATION_HUE_SHIFT, MAX_HALATION_SPREAD, MAX_HALATION_THRESHOLD,
    MAX_HSL_GRADE_EXPOSURE, MAX_HSL_GRADE_HUE_SHIFT_DEG, MAX_HSL_HUE_SOFTNESS_DEG,
    MAX_HSL_HUE_WIDTH_DEG, MAX_POWER_WINDOW_FEATHER, MAX_POWER_WINDOW_RADIUS, MAX_SHADOW_FADE,
    MIN_BLOOM_RADIUS, MIN_HALATION_HUE_SHIFT, MIN_HALATION_SPREAD, MIN_HALATION_THRESHOLD,
    MIN_HSL_GRADE_EXPOSURE, MIN_HSL_GRADE_HUE_SHIFT_DEG, MIN_HSL_HUE_SOFTNESS_DEG,
    MIN_HSL_HUE_WIDTH_DEG, MIN_POWER_WINDOW_FEATHER, MIN_POWER_WINDOW_RADIUS,
};
use shitateya_core::features::timeline::domain::compound::{
    ClipSceneSettingRefs, CompoundClipDefinition,
};
use shitateya_core::features::timeline::domain::idempotent_tx::{
    compute_clip_state_hash, compute_compound_state_hash, execute_idempotent_transaction,
    undo_edit_transaction, EditTransactionStatus, EditTransactionStep,
    ExecuteIdempotentTransactionRequest, MAX_EDIT_TRANSACTION_RECORDS,
};
use shitateya_core::features::timeline::domain::{
    ClipColorAdjustment, ClipTransform, TimelineClip, TimelineError, TimelineSequence,
};

const VALID_CUBE_1D: &str = "LUT_1D_SIZE 2\n0 0 0\n1 1 1\n";
const VALID_CUBE_1D_WITH_BOM: &str =
    "\u{feff}TITLE \"Studio\"\r\nLUT_1D_SIZE 2\r\n0 0 0\r\n1 1 1\r\n";

fn assert_pos_zero(val: f64, label: &str) {
    assert_eq!(
        val.to_bits(),
        0.0_f64.to_bits(),
        "{label}: expected +0.0 (bits 0), got {val} (bits {:#x})",
        val.to_bits()
    );
}

fn make_clip(id: &str, name: &str) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: "/virtual/shot.mp4".to_string(),
        start_ms: 0,
        duration_ms: 2_000,
        source_in_ms: 0,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        muted: true,
        fade_in_ms: 0,
        fade_out_ms: 0,
        fit_mode: None,
    }
}

fn make_compound(id: &str, name: &str) -> CompoundClipDefinition {
    CompoundClipDefinition {
        id: id.to_string(),
        name: name.to_string(),
        duration_ms: 1_500,
        tracks: Vec::new(),
        adjustment_clips: Vec::new(),
        audio_split_edits: Vec::new(),
        speed_ramps: Vec::new(),
        styled_transitions: Vec::new(),
        clip_blend_modes: BTreeMap::new(),
        clip_audio_dsp: BTreeMap::new(),
        clip_model3d: BTreeMap::new(),
        clip_scene_overlays: BTreeMap::new(),
        clip_advanced_color: BTreeMap::new(),
        clip_keyers: BTreeMap::new(),
        clip_motion_tracking: BTreeMap::new(),
        clip_scene_settings: BTreeMap::new(),
        clip_image_sequences: BTreeMap::new(),
        revision: 1,
    }
}

fn legacy_fnv1a_hex(parts: &[&str]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for part in parts {
        for b in part.as_bytes() {
            hash ^= u64::from(*b);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
        hash ^= 0xff;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn make_full_valid_advanced_color() -> ClipAdvancedColorSpec {
    ClipAdvancedColorSpec {
        film_look: Some(FilmLookSpec {
            enabled: true,
            preset_id: Some("cinema_2383".to_string()),
            halation_strength: 0.4,
            halation_threshold: 0.78,
            halation_spread: 0.45,
            halation_hue_shift: 5.0,
            bloom_strength: 0.3,
            bloom_radius: 0.4,
            grain_amount: 0.25,
            grain_size: FilmGrainSize::Gauge16mm,
            warmth: 0.2,
            shadow_fade: 0.1,
            vignette: 0.3,
            split_tone: 0.5,
            monochrome: false,
        }),
        node_graph: Some(ColorNodeGraphSpec::default()),
        hsl_qualifier: Some(HslQualifierSpec {
            enabled: true,
            hue_center_deg: 180.0,
            hue_width_deg: 40.0,
            hue_softness_deg: 15.0,
            sat_min: 0.1,
            sat_max: 0.9,
            sat_softness: 0.05,
            lum_min: 0.1,
            lum_max: 0.9,
            lum_softness: 0.05,
            invert: false,
            show_matte_overlay: false,
            grade: HslQualifierGrade {
                hue_shift_deg: 15.0,
                saturation: 0.2,
                exposure: 0.3,
                temperature: -0.1,
            },
        }),
        color_curves: Some(ColorCurvesSpec {
            enabled: true,
            preset_id: Some("warm_skin".to_string()),
            hue_vs_hue: vec![ColorCurvePoint { x: 0.0, y: 0.1 }],
            hue_vs_sat: vec![ColorCurvePoint { x: 0.5, y: -0.2 }],
            hue_vs_lum: vec![ColorCurvePoint { x: 1.0, y: 0.05 }],
            lum_vs_sat: vec![ColorCurvePoint { x: 0.25, y: -0.3 }],
        }),
        power_window: Some(PowerWindowSpec {
            enabled: true,
            shape: PowerWindowShape::Rectangle,
            center_x: 0.5,
            center_y: 0.5,
            radius_x: 0.3,
            radius_y: 0.25,
            rotation_deg: 12.5,
            feather: 0.2,
            invert: false,
            show_mask_overlay: false,
            grade: PowerWindowGrade {
                exposure: 0.4,
                contrast: 0.2,
                saturation: -0.1,
                temperature: 0.15,
            },
        }),
        lut: Some(ClipLutSpec {
            selected_lut_id: Some("kodak-2383".to_string()),
            intensity: 0.85,
            bypassed: false,
        }),
    }
}

#[test]
fn scenario_1_neg_zero_control_char_hygiene_and_custom_lut_validation() {
    // 1.1: -0.0 canonicalization across FilmLookSpec, SerialCustomGradeDelta, and node-graph eval
    let fl_neg = FilmLookSpec {
        enabled: true,
        preset_id: None,
        halation_strength: -0.0,
        halation_threshold: 0.78,
        halation_spread: 0.45,
        halation_hue_shift: -0.0,
        bloom_strength: -0.0,
        bloom_radius: 0.4,
        grain_amount: -0.0,
        grain_size: FilmGrainSize::Gauge35mm,
        warmth: -0.0,
        shadow_fade: -0.0,
        vignette: -0.0,
        split_tone: -0.0,
        monochrome: false,
    };
    let fl_norm = fl_neg.normalized();
    assert_pos_zero(fl_norm.halation_strength, "halation_strength");
    assert_pos_zero(fl_norm.halation_hue_shift, "halation_hue_shift");
    assert_pos_zero(fl_norm.bloom_strength, "bloom_strength");
    assert_pos_zero(fl_norm.grain_amount, "grain_amount");
    assert_pos_zero(fl_norm.warmth, "warmth");
    assert_pos_zero(fl_norm.shadow_fade, "shadow_fade");
    assert_pos_zero(fl_norm.vignette, "vignette");
    assert_pos_zero(fl_norm.split_tone, "split_tone");

    let delta_neg = SerialCustomGradeDelta {
        exposure: -0.0,
        contrast: -0.0,
        saturation: -0.0,
        temperature: -0.0,
        tint: -0.0,
    };
    let delta_norm = delta_neg.normalized();
    assert_pos_zero(delta_norm.exposure, "delta.exposure");
    assert_pos_zero(delta_norm.contrast, "delta.contrast");
    assert_pos_zero(delta_norm.saturation, "delta.saturation");
    assert_pos_zero(delta_norm.temperature, "delta.temperature");
    assert_pos_zero(delta_norm.tint, "delta.tint");

    // base = -0.0 summed with SerialCustom = -0.0 must still yield +0.0
    let base_neg = ClipColorAdjustment {
        exposure: -0.0,
        contrast: -0.0,
        highlights: -0.0,
        shadows: -0.0,
        saturation: -0.0,
        temperature: -0.0,
        tint: -0.0,
    };
    let mut graph_neg = ColorNodeGraphSpec::default();
    graph_neg.nodes.push(ColorPipelineNode {
        id: "sc_neg".to_string(),
        kind: ColorNodeKind::SerialCustom,
        label: "neg".to_string(),
        bypassed: false,
        removable: true,
        grade_delta: Some(delta_neg),
        role_hint: None,
    });
    let eff_neg = evaluate_effective_grade_with_node_graph(&base_neg, Some(&graph_neg));
    assert_pos_zero(eff_neg.exposure, "eff.exposure");
    assert_pos_zero(eff_neg.contrast, "eff.contrast");
    assert_pos_zero(eff_neg.highlights, "eff.highlights");
    assert_pos_zero(eff_neg.shadows, "eff.shadows");
    assert_pos_zero(eff_neg.saturation, "eff.saturation");
    assert_pos_zero(eff_neg.temperature, "eff.temperature");
    assert_pos_zero(eff_neg.tint, "eff.tint");

    // cinema_2383 contract: finite 0.0 stays 0.0; non-finite falls back to 0.68
    let c_finite = FilmLookSpec {
        enabled: true,
        preset_id: Some("cinema_2383".to_string()),
        split_tone: 0.0,
        ..FilmLookSpec::default()
    }
    .normalized();
    assert_pos_zero(c_finite.split_tone, "cinema_2383 finite split_tone");
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let c_bad = FilmLookSpec {
            enabled: true,
            preset_id: Some("cinema_2383".to_string()),
            split_tone: bad,
            ..FilmLookSpec::default()
        }
        .normalized();
        assert_eq!(c_bad.split_tone, 0.68, "cinema_2383 bad={bad}");
    }

    // 1.2: preset_id / LUT id control & invisible character sanitization and rejection
    for dirty in [
        "\u{feff} silver_bw \u{2028}",
        "sil\0ver_bw",
        "silver\u{2029}_bw\t\r\n",
    ] {
        let norm = FilmLookSpec {
            enabled: true,
            preset_id: Some(dirty.to_string()),
            ..FilmLookSpec::default()
        }
        .normalized();
        assert_eq!(
            norm.preset_id.as_deref(),
            Some("silver_bw"),
            "dirty={dirty:?}"
        );
        assert!(norm.monochrome, "monochrome must trigger for {dirty:?}");
    }
    for empty_like in ["", "   ", "\0\n\u{feff}", "\u{2028}\u{2029}\t"] {
        let norm = FilmLookSpec {
            enabled: true,
            preset_id: Some(empty_like.to_string()),
            ..FilmLookSpec::default()
        }
        .normalized();
        assert_eq!(norm.preset_id, None, "empty_like={empty_like:?}");

        let lut = ClipLutSpec {
            selected_lut_id: Some(empty_like.to_string()),
            intensity: 1.0,
            bypassed: false,
        };
        assert!(
            !lut.is_active(),
            "ClipLutSpec must be inactive for {empty_like:?}"
        );
    }

    // CustomLutEntry::validate rejects bad ids and bad titles while allowing normal + BOM .cube
    for bad_id in [
        "",
        "   ",
        " lead",
        "trail ",
        "a\0b",
        "a\nb",
        "a\tb",
        "a\u{2028}b",
        "a\u{2029}b",
        "\u{feff}lut",
    ] {
        let err = CustomLutEntry {
            id: bad_id.to_string(),
            title: "Normal".to_string(),
            cube_text: VALID_CUBE_1D.to_string(),
        }
        .validate();
        assert!(
            matches!(err, Err(TimelineError::InvalidSpec(_))),
            "bad_id={bad_id:?} must fail"
        );
    }
    for bad_title in ["t\0x", "t\nx", "t\u{2028}x", "t\u{2029}x", "\u{feff}t"] {
        let err = CustomLutEntry {
            id: "ok_id".to_string(),
            title: bad_title.to_string(),
            cube_text: VALID_CUBE_1D.to_string(),
        }
        .validate();
        assert!(
            matches!(err, Err(TimelineError::InvalidSpec(_))),
            "bad_title={bad_title:?} must fail"
        );
    }
    assert!(CustomLutEntry {
        id: "ok_bom".to_string(),
        title: "スタジオ標準".to_string(),
        cube_text: VALID_CUBE_1D_WITH_BOM.to_string(),
    }
    .validate()
    .is_ok());
}

#[test]
fn scenario_2_node_graph_default_duplicate_primary_and_exhaustive_validate() {
    // 2.1: is_default_graph requires all 4 distinct standard node kinds
    let default_graph = ColorNodeGraphSpec::default();
    assert!(default_graph.is_default_graph());
    assert!(!default_graph.has_active_effect());

    let fake_default = ColorNodeGraphSpec {
        version: 1,
        topology: ColorNodeTopology::Serial,
        active_template_id: Some("standard_4node".to_string()),
        selected_node_id: Some("p0".to_string()),
        nodes: (0..4)
            .map(|i| ColorPipelineNode {
                id: format!("p{i}"),
                kind: ColorNodeKind::Primary,
                label: "dup".to_string(),
                bypassed: false,
                removable: false,
                grade_delta: None,
                role_hint: None,
            })
            .collect(),
    };
    assert!(
        !fake_default.is_default_graph(),
        "4 duplicate Primary nodes must not count as default graph"
    );

    // 2.2: Unvalidated duplicate Primary (first active, second bypassed) agrees with summarize()
    let dup_primary = ColorNodeGraphSpec {
        version: 1,
        topology: ColorNodeTopology::Serial,
        selected_node_id: Some("p1".to_string()),
        active_template_id: None,
        nodes: vec![
            ColorPipelineNode {
                id: "p1".to_string(),
                kind: ColorNodeKind::Primary,
                label: "P1".to_string(),
                bypassed: false,
                removable: false,
                grade_delta: None,
                role_hint: None,
            },
            ColorPipelineNode {
                id: "p2".to_string(),
                kind: ColorNodeKind::Primary,
                label: "P2".to_string(),
                bypassed: true,
                removable: false,
                grade_delta: None,
                role_hint: None,
            },
            ColorPipelineNode {
                id: "sc".to_string(),
                kind: ColorNodeKind::SerialCustom,
                label: "SC".to_string(),
                bypassed: false,
                removable: true,
                grade_delta: Some(SerialCustomGradeDelta {
                    exposure: 0.5,
                    contrast: 0.0,
                    saturation: 0.0,
                    temperature: 0.0,
                    tint: 0.0,
                }),
                role_hint: None,
            },
        ],
    };
    assert!(dup_primary.summarize().primary_bypassed);
    let base = ClipColorAdjustment {
        exposure: 1.2,
        contrast: 0.4,
        highlights: 0.3,
        shadows: 0.2,
        saturation: 0.5,
        temperature: 0.3,
        tint: -0.2,
    };
    let eff_dup = evaluate_effective_grade_with_node_graph(&base, Some(&dup_primary));
    assert_eq!(eff_dup.exposure, 0.5, "only SerialCustom delta applies");
    assert_pos_zero(eff_dup.contrast, "primary bypassed contrast");
    assert_pos_zero(eff_dup.highlights, "primary bypassed highlights");
    assert_pos_zero(eff_dup.shadows, "primary bypassed shadows");
    assert_pos_zero(eff_dup.saturation, "primary bypassed saturation");
    assert_pos_zero(eff_dup.temperature, "primary bypassed temperature");
    assert_pos_zero(eff_dup.tint, "primary bypassed tint");

    // graph == None and empty graph sanitize NaN/Inf/-0.0 and preserve exposure=4.0
    let empty_graph = ColorNodeGraphSpec {
        nodes: Vec::new(),
        selected_node_id: None,
        ..ColorNodeGraphSpec::default()
    };
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.0] {
        let bad_base = ClipColorAdjustment {
            exposure: bad,
            contrast: bad,
            highlights: bad,
            shadows: bad,
            saturation: bad,
            temperature: bad,
            tint: bad,
        };
        for g in [None, Some(&empty_graph)] {
            let eff = evaluate_effective_grade_with_node_graph(&bad_base, g);
            assert_pos_zero(eff.exposure, "bad base exposure");
            assert_pos_zero(eff.contrast, "bad base contrast");
            assert_pos_zero(eff.highlights, "bad base highlights");
            assert_pos_zero(eff.shadows, "bad base shadows");
            assert_pos_zero(eff.saturation, "bad base saturation");
            assert_pos_zero(eff.temperature, "bad base temperature");
            assert_pos_zero(eff.tint, "bad base tint");
        }
    }
    let exp4 = ClipColorAdjustment {
        exposure: 4.0,
        ..ClipColorAdjustment::default()
    };
    assert_eq!(
        evaluate_effective_grade_with_node_graph(&exp4, None).exposure,
        4.0
    );
    assert_eq!(
        evaluate_effective_grade_with_node_graph(&exp4, Some(&empty_graph)).exposure,
        4.0
    );
    assert_eq!(
        evaluate_effective_grade_with_node_graph(&exp4, Some(&default_graph)).exposure,
        3.0
    );

    // 2.3: Exhaustive ClipAdvancedColorSpec::validate() checks across all 6 stages
    let valid_full = make_full_valid_advanced_color();
    assert!(valid_full.validate().is_ok(), "{:?}", valid_full.validate());
    assert!(ClipAdvancedColorSpec::default().validate().is_ok());

    // Exact min/max boundaries accepted
    let min_bounds = ClipAdvancedColorSpec {
        film_look: Some(FilmLookSpec {
            enabled: true,
            preset_id: None,
            halation_strength: 0.0,
            halation_threshold: MIN_HALATION_THRESHOLD,
            halation_spread: MIN_HALATION_SPREAD,
            halation_hue_shift: MIN_HALATION_HUE_SHIFT,
            bloom_strength: 0.0,
            bloom_radius: MIN_BLOOM_RADIUS,
            grain_amount: 0.0,
            grain_size: FilmGrainSize::Gauge35mm,
            warmth: -1.0,
            shadow_fade: 0.0,
            vignette: 0.0,
            split_tone: -1.0,
            monochrome: false,
        }),
        hsl_qualifier: Some(HslQualifierSpec {
            enabled: true,
            hue_center_deg: 0.0,
            hue_width_deg: MIN_HSL_HUE_WIDTH_DEG,
            hue_softness_deg: MIN_HSL_HUE_SOFTNESS_DEG,
            sat_min: 0.0,
            sat_max: 0.0,
            sat_softness: 0.0,
            lum_min: 0.0,
            lum_max: 0.0,
            lum_softness: 0.0,
            invert: false,
            show_matte_overlay: false,
            grade: HslQualifierGrade {
                hue_shift_deg: MIN_HSL_GRADE_HUE_SHIFT_DEG,
                saturation: -1.0,
                exposure: MIN_HSL_GRADE_EXPOSURE,
                temperature: -1.0,
            },
        }),
        color_curves: Some(ColorCurvesSpec {
            enabled: true,
            preset_id: None,
            hue_vs_hue: vec![ColorCurvePoint { x: 0.0, y: -1.0 }],
            hue_vs_sat: vec![ColorCurvePoint { x: 1.0, y: 1.0 }],
            hue_vs_lum: vec![],
            lum_vs_sat: vec![],
        }),
        power_window: Some(PowerWindowSpec {
            enabled: true,
            shape: PowerWindowShape::Oval,
            center_x: 0.0,
            center_y: 0.0,
            radius_x: MIN_POWER_WINDOW_RADIUS,
            radius_y: MIN_POWER_WINDOW_RADIUS,
            rotation_deg: -180.0,
            feather: MIN_POWER_WINDOW_FEATHER,
            invert: false,
            show_mask_overlay: false,
            grade: PowerWindowGrade {
                exposure: -2.0,
                contrast: -1.0,
                saturation: -1.0,
                temperature: -1.0,
            },
        }),
        lut: Some(ClipLutSpec {
            selected_lut_id: Some("lut_min".to_string()),
            intensity: 0.0,
            bypassed: false,
        }),
        node_graph: Some(ColorNodeGraphSpec {
            version: 1,
            topology: ColorNodeTopology::Serial,
            nodes: vec![
                ColorPipelineNode {
                    id: "p".to_string(),
                    kind: ColorNodeKind::Primary,
                    label: String::new(),
                    bypassed: false,
                    removable: false,
                    grade_delta: None,
                    role_hint: None,
                },
                ColorPipelineNode {
                    id: "s".to_string(),
                    kind: ColorNodeKind::SerialCustom,
                    label: "min".to_string(),
                    bypassed: false,
                    removable: true,
                    grade_delta: Some(SerialCustomGradeDelta {
                        exposure: -2.0,
                        contrast: -1.0,
                        saturation: -1.0,
                        temperature: -1.0,
                        tint: -1.0,
                    }),
                    role_hint: Some("r".to_string()),
                },
            ],
            selected_node_id: Some("p".to_string()),
            active_template_id: None,
        }),
    };
    assert!(min_bounds.validate().is_ok(), "{:?}", min_bounds.validate());

    let max_bounds = ClipAdvancedColorSpec {
        film_look: Some(FilmLookSpec {
            enabled: true,
            preset_id: Some("p".to_string()),
            halation_strength: 1.0,
            halation_threshold: MAX_HALATION_THRESHOLD,
            halation_spread: MAX_HALATION_SPREAD,
            halation_hue_shift: MAX_HALATION_HUE_SHIFT,
            bloom_strength: 1.0,
            bloom_radius: MAX_BLOOM_RADIUS,
            grain_amount: 1.0,
            grain_size: FilmGrainSize::Gauge8mm,
            warmth: 1.0,
            shadow_fade: MAX_SHADOW_FADE,
            vignette: 1.0,
            split_tone: 1.0,
            monochrome: true,
        }),
        hsl_qualifier: Some(HslQualifierSpec {
            enabled: true,
            hue_center_deg: 360.0,
            hue_width_deg: MAX_HSL_HUE_WIDTH_DEG,
            hue_softness_deg: MAX_HSL_HUE_SOFTNESS_DEG,
            sat_min: 1.0,
            sat_max: 1.0,
            sat_softness: 1.0,
            lum_min: 1.0,
            lum_max: 1.0,
            lum_softness: 1.0,
            invert: true,
            show_matte_overlay: true,
            grade: HslQualifierGrade {
                hue_shift_deg: MAX_HSL_GRADE_HUE_SHIFT_DEG,
                saturation: 1.0,
                exposure: MAX_HSL_GRADE_EXPOSURE,
                temperature: 1.0,
            },
        }),
        color_curves: Some(ColorCurvesSpec {
            enabled: true,
            preset_id: Some("c".to_string()),
            hue_vs_hue: vec![ColorCurvePoint { x: 1.0, y: 1.0 }],
            hue_vs_sat: vec![],
            hue_vs_lum: vec![],
            lum_vs_sat: vec![],
        }),
        power_window: Some(PowerWindowSpec {
            enabled: true,
            shape: PowerWindowShape::Linear,
            center_x: 1.0,
            center_y: 1.0,
            radius_x: MAX_POWER_WINDOW_RADIUS,
            radius_y: MAX_POWER_WINDOW_RADIUS,
            rotation_deg: 180.0,
            feather: MAX_POWER_WINDOW_FEATHER,
            invert: true,
            show_mask_overlay: true,
            grade: PowerWindowGrade {
                exposure: 2.0,
                contrast: 1.0,
                saturation: 1.0,
                temperature: 1.0,
            },
        }),
        lut: Some(ClipLutSpec {
            selected_lut_id: Some("lut_max".to_string()),
            intensity: 1.0,
            bypassed: false,
        }),
        node_graph: Some(ColorNodeGraphSpec {
            version: 1,
            topology: ColorNodeTopology::Parallel,
            nodes: (0..MAX_COLOR_PIPELINE_NODES)
                .map(|i| ColorPipelineNode {
                    id: format!("n{i}"),
                    kind: if i == 0 {
                        ColorNodeKind::Primary
                    } else {
                        ColorNodeKind::SerialCustom
                    },
                    label: format!("N{i}"),
                    bypassed: false,
                    removable: i != 0,
                    grade_delta: if i == 0 {
                        None
                    } else {
                        Some(SerialCustomGradeDelta {
                            exposure: 2.0,
                            contrast: 1.0,
                            saturation: 1.0,
                            temperature: 1.0,
                            tint: 1.0,
                        })
                    },
                    role_hint: None,
                })
                .collect(),
            selected_node_id: Some("n0".to_string()),
            active_template_id: Some("tpl".to_string()),
        }),
    };
    assert!(max_bounds.validate().is_ok(), "{:?}", max_bounds.validate());

    // Serde roundtrip preserves full valid spec verbatim
    let json = serde_json::to_string(&valid_full).expect("serialize adv");
    let decoded: ClipAdvancedColorSpec = serde_json::from_str(&json).expect("deserialize adv");
    assert_eq!(decoded, valid_full);

    // Invalid cases across all 6 stages must return Err(InvalidSpec)
    let mut invalid_cases: Vec<(&str, ClipAdvancedColorSpec)> = Vec::new();
    let push_mod = |list: &mut Vec<(&'static str, ClipAdvancedColorSpec)>,
                    name: &'static str,
                    f: fn(&mut ClipAdvancedColorSpec)| {
        let mut s = make_full_valid_advanced_color();
        f(&mut s);
        list.push((name, s));
    };

    // node_graph
    push_mod(&mut invalid_cases, "ng_version_0", |s| {
        s.node_graph.as_mut().unwrap().version = 0;
    });
    push_mod(&mut invalid_cases, "ng_too_many", |s| {
        s.node_graph
            .as_mut()
            .unwrap()
            .nodes
            .extend((0..5).map(|i| ColorPipelineNode {
                id: format!("extra_{i}"),
                kind: ColorNodeKind::SerialCustom,
                label: String::new(),
                bypassed: false,
                removable: true,
                grade_delta: None,
                role_hint: None,
            }));
    });
    push_mod(&mut invalid_cases, "ng_id_edge_ws", |s| {
        s.node_graph.as_mut().unwrap().nodes[0].id = " node_primary ".to_string();
    });
    push_mod(&mut invalid_cases, "ng_id_ctrl", |s| {
        s.node_graph.as_mut().unwrap().nodes[0].id = "node\u{2028}p".to_string();
    });
    push_mod(&mut invalid_cases, "ng_dup_id", |s| {
        s.node_graph.as_mut().unwrap().nodes[1].id = "node_primary".to_string();
    });
    push_mod(&mut invalid_cases, "ng_missing_primary", |s| {
        s.node_graph.as_mut().unwrap().nodes[0].kind = ColorNodeKind::SerialCustom;
    });
    push_mod(&mut invalid_cases, "ng_dup_primary", |s| {
        s.node_graph.as_mut().unwrap().nodes[1].kind = ColorNodeKind::Primary;
    });
    push_mod(&mut invalid_cases, "ng_label_ctrl", |s| {
        s.node_graph.as_mut().unwrap().nodes[0].label = "a\0b".to_string();
    });
    push_mod(&mut invalid_cases, "ng_role_empty", |s| {
        s.node_graph.as_mut().unwrap().nodes[0].role_hint = Some("   ".to_string());
    });
    push_mod(&mut invalid_cases, "ng_tpl_bom", |s| {
        s.node_graph.as_mut().unwrap().active_template_id = Some("\u{feff}".to_string());
    });
    push_mod(&mut invalid_cases, "ng_sel_missing", |s| {
        s.node_graph.as_mut().unwrap().selected_node_id = Some("missing".to_string());
    });
    push_mod(&mut invalid_cases, "ng_sel_on_empty", |s| {
        let g = s.node_graph.as_mut().unwrap();
        g.nodes.clear();
        g.selected_node_id = Some("ghost".to_string());
    });
    push_mod(&mut invalid_cases, "ng_delta_nan", |s| {
        s.node_graph
            .as_mut()
            .unwrap()
            .nodes
            .push(ColorPipelineNode {
                id: "sc".to_string(),
                kind: ColorNodeKind::SerialCustom,
                label: String::new(),
                bypassed: false,
                removable: true,
                grade_delta: Some(SerialCustomGradeDelta {
                    exposure: f64::NAN,
                    ..SerialCustomGradeDelta::default()
                }),
                role_hint: None,
            });
    });
    push_mod(&mut invalid_cases, "ng_delta_out", |s| {
        s.node_graph
            .as_mut()
            .unwrap()
            .nodes
            .push(ColorPipelineNode {
                id: "sc".to_string(),
                kind: ColorNodeKind::SerialCustom,
                label: String::new(),
                bypassed: false,
                removable: true,
                grade_delta: Some(SerialCustomGradeDelta {
                    exposure: 2.01,
                    ..SerialCustomGradeDelta::default()
                }),
                role_hint: None,
            });
    });

    // film_look
    push_mod(&mut invalid_cases, "fl_preset_empty", |s| {
        s.film_look.as_mut().unwrap().preset_id = Some("  ".to_string());
    });
    push_mod(&mut invalid_cases, "fl_preset_ctrl", |s| {
        s.film_look.as_mut().unwrap().preset_id = Some("cinema\u{2029}2383".to_string());
    });
    push_mod(&mut invalid_cases, "fl_halation_nan", |s| {
        s.film_look.as_mut().unwrap().halation_strength = f64::NAN;
    });
    push_mod(&mut invalid_cases, "fl_thresh_low", |s| {
        s.film_look.as_mut().unwrap().halation_threshold = MIN_HALATION_THRESHOLD - 0.01;
    });
    push_mod(&mut invalid_cases, "fl_shadow_fade_high", |s| {
        s.film_look.as_mut().unwrap().shadow_fade = MAX_SHADOW_FADE + 0.01;
    });

    // hsl_qualifier
    push_mod(&mut invalid_cases, "hsl_hue_center_high", |s| {
        s.hsl_qualifier.as_mut().unwrap().hue_center_deg = 360.1;
    });
    push_mod(&mut invalid_cases, "hsl_sat_invert", |s| {
        let h = s.hsl_qualifier.as_mut().unwrap();
        h.sat_min = 0.8;
        h.sat_max = 0.2;
    });
    push_mod(&mut invalid_cases, "hsl_lum_invert", |s| {
        let h = s.hsl_qualifier.as_mut().unwrap();
        h.lum_min = 0.9;
        h.lum_max = 0.1;
    });
    push_mod(&mut invalid_cases, "hsl_grade_exp_inf", |s| {
        s.hsl_qualifier.as_mut().unwrap().grade.exposure = f64::INFINITY;
    });

    // color_curves
    push_mod(&mut invalid_cases, "cc_preset_ctrl", |s| {
        s.color_curves.as_mut().unwrap().preset_id = Some("p\0q".to_string());
    });
    push_mod(&mut invalid_cases, "cc_x_out", |s| {
        s.color_curves.as_mut().unwrap().hue_vs_hue = vec![ColorCurvePoint { x: 1.01, y: 0.0 }];
    });
    push_mod(&mut invalid_cases, "cc_y_out", |s| {
        s.color_curves.as_mut().unwrap().lum_vs_sat = vec![ColorCurvePoint { x: 0.5, y: -1.01 }];
    });
    push_mod(&mut invalid_cases, "cc_nan", |s| {
        s.color_curves.as_mut().unwrap().hue_vs_sat = vec![ColorCurvePoint {
            x: f64::NAN,
            y: 0.0,
        }];
    });

    // power_window
    push_mod(&mut invalid_cases, "pw_center_high", |s| {
        s.power_window.as_mut().unwrap().center_x = 1.01;
    });
    push_mod(&mut invalid_cases, "pw_radius_low", |s| {
        s.power_window.as_mut().unwrap().radius_x = MIN_POWER_WINDOW_RADIUS - 0.01;
    });
    push_mod(&mut invalid_cases, "pw_rot_high", |s| {
        s.power_window.as_mut().unwrap().rotation_deg = 180.1;
    });
    push_mod(&mut invalid_cases, "pw_feather_high", |s| {
        s.power_window.as_mut().unwrap().feather = MAX_POWER_WINDOW_FEATHER + 0.01;
    });
    push_mod(&mut invalid_cases, "pw_grade_nan", |s| {
        s.power_window.as_mut().unwrap().grade.contrast = f64::NAN;
    });

    // lut
    push_mod(&mut invalid_cases, "lut_empty", |s| {
        s.lut.as_mut().unwrap().selected_lut_id = Some("   ".to_string());
    });
    push_mod(&mut invalid_cases, "lut_ctrl", |s| {
        s.lut.as_mut().unwrap().selected_lut_id = Some("kodak\u{feff}2383".to_string());
    });
    push_mod(&mut invalid_cases, "lut_intensity_out", |s| {
        s.lut.as_mut().unwrap().intensity = 1.1;
    });
    push_mod(&mut invalid_cases, "lut_intensity_nan", |s| {
        s.lut.as_mut().unwrap().intensity = f64::NAN;
    });

    for (name, spec) in invalid_cases {
        assert!(
            matches!(spec.validate(), Err(TimelineError::InvalidSpec(_))),
            "expected InvalidSpec for case {name}"
        );
    }

    // Non-validating APIs still tolerate NaN/Inf without panicking
    let nan_spec = ClipAdvancedColorSpec {
        film_look: Some(FilmLookSpec {
            enabled: true,
            halation_strength: f64::NAN,
            bloom_strength: f64::INFINITY,
            grain_amount: f64::NEG_INFINITY,
            ..FilmLookSpec::default()
        }),
        ..ClipAdvancedColorSpec::default()
    };
    assert!(!nan_spec.is_active());
}

#[test]
fn scenario_3_non_finite_hash_digest_collision_guard_and_control_char_hygiene() {
    // 3.1a: Legacy hash bit-identity for normal finite clip & compound
    let mut seq = TimelineSequence::default_studio_layout("proj_1169".to_string(), 640, 360, 24);
    seq.tracks[0].clips.push(make_clip("c1", "Scene 1"));
    seq.compound_definitions
        .insert("cmp1".to_string(), make_compound("cmp1", "Group 1"));

    let expected_clip_hash = legacy_fnv1a_hex(&[
        "c1",
        &serde_json::to_string(&seq.tracks[0].clips[0]).unwrap(),
        "",
    ]);
    assert_eq!(
        compute_clip_state_hash(&seq, "c1").as_deref(),
        Some(expected_clip_hash.as_str()),
        "normal finite clip hash must stay bit-identical to legacy format"
    );

    let expected_cmp_hash = legacy_fnv1a_hex(&[
        "compound",
        "cmp1",
        &serde_json::to_string(&seq.compound_definitions["cmp1"]).unwrap(),
    ]);
    assert_eq!(
        compute_compound_state_hash(&seq, "cmp1").as_deref(),
        Some(expected_cmp_hash.as_str()),
        "normal finite compound hash must stay bit-identical to legacy format"
    );

    // 3.1b: Distinct non-finite values (NaN / +Inf / -Inf) must NEVER collapse to JSON `null`
    let mut body_hashes = std::collections::BTreeSet::new();
    for v in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0] {
        seq.tracks[0].clips[0].adjustment.exposure = v;
        let h = compute_clip_state_hash(&seq, "c1").expect("body hash");
        assert!(
            body_hashes.insert(h.clone()),
            "clip body hash collided for exposure={v}: {h}"
        );
    }
    seq.tracks[0].clips[0].adjustment.exposure = f64::NAN;
    let h_nan_a = compute_clip_state_hash(&seq, "c1").expect("h_nan_a");
    seq.tracks[0].clips[0].name = "Scene 1 Edited".to_string();
    let h_nan_b = compute_clip_state_hash(&seq, "c1").expect("h_nan_b");
    assert_ne!(h_nan_a, h_nan_b, "NaN clip rename must change state hash");
    seq.tracks[0].clips[0].adjustment.exposure = 0.0;
    seq.tracks[0].clips[0].name = "Scene 1".to_string();

    let mut side_hashes = std::collections::BTreeSet::new();
    for v in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0] {
        seq.clip_advanced_color.insert(
            "c1".to_string(),
            ClipAdvancedColorSpec {
                film_look: Some(FilmLookSpec {
                    enabled: true,
                    halation_strength: 0.2,
                    warmth: v,
                    ..FilmLookSpec::default()
                }),
                ..ClipAdvancedColorSpec::default()
            },
        );
        let h = compute_clip_state_hash(&seq, "c1").expect("side hash");
        assert!(
            side_hashes.insert(h.clone()),
            "advanced_color side table hash collided for warmth={v}: {h}"
        );
    }
    seq.clip_advanced_color.clear();

    let mut cmp_hashes = std::collections::BTreeSet::new();
    for v in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0] {
        seq.compound_definitions
            .get_mut("cmp1")
            .unwrap()
            .clip_advanced_color
            .insert(
                "inner".to_string(),
                ClipAdvancedColorSpec {
                    film_look: Some(FilmLookSpec {
                        enabled: true,
                        warmth: v,
                        ..FilmLookSpec::default()
                    }),
                    ..ClipAdvancedColorSpec::default()
                },
            );
        let h = compute_compound_state_hash(&seq, "cmp1").expect("cmp hash");
        assert!(
            cmp_hashes.insert(h.clone()),
            "compound state hash collided for warmth={v}: {h}"
        );
    }
    seq.compound_definitions
        .get_mut("cmp1")
        .unwrap()
        .clip_advanced_color
        .clear();
    seq.compound_definitions.get_mut("cmp1").unwrap().name = "Group 1".to_string();

    // 3.1c: Anti-false-green request_digest distinction across NaN / +Inf / -Inf
    let conflicted = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_nan_digest".to_string()),
            expected_project_id: Some("proj_1169".to_string()),
            label: "nan req".to_string(),
            source_label: "QA".to_string(),
            steps: vec![EditTransactionStep::UpdateClipAdjustment {
                target_clip_id: Some("c1".to_string()),
                target_name_hint: None,
                adjustment: ClipColorAdjustment {
                    exposure: f64::NAN,
                    ..ClipColorAdjustment::default()
                },
            }],
            expected_target_hashes: BTreeMap::from([("c1".to_string(), "stale_hash".to_string())]),
        },
    )
    .expect("conflicted record stores non-finite digest");
    assert!(conflicted.conflicted);

    for other_non_finite in [f64::INFINITY, f64::NEG_INFINITY] {
        let mismatch_err = execute_idempotent_transaction(
            &mut seq,
            ExecuteIdempotentTransactionRequest {
                idempotency_key: Some("k_nan_digest".to_string()),
                expected_project_id: Some("proj_1169".to_string()),
                label: "nan req".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::UpdateClipAdjustment {
                    target_clip_id: Some("c1".to_string()),
                    target_name_hint: None,
                    adjustment: ClipColorAdjustment {
                        exposure: other_non_finite,
                        ..ClipColorAdjustment::default()
                    },
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        )
        .expect_err("NaN vs ±Inf with same key must fail on digest mismatch");
        assert!(
            mismatch_err
                .to_string()
                .contains("同じ依頼識別子で異なる操作内容"),
            "exposure={other_non_finite}: must fail with digest mismatch, got: {mismatch_err}"
        );
    }

    // Even if recorded status is Applied, retry with +Inf / -Inf must NOT deduplicate
    seq.edit_transactions[0].status = EditTransactionStatus::Applied;
    for other_non_finite in [f64::INFINITY, f64::NEG_INFINITY] {
        let applied_mismatch = execute_idempotent_transaction(
            &mut seq,
            ExecuteIdempotentTransactionRequest {
                idempotency_key: Some("k_nan_digest".to_string()),
                expected_project_id: Some("proj_1169".to_string()),
                label: "nan req".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::UpdateClipAdjustment {
                    target_clip_id: Some("c1".to_string()),
                    target_name_hint: None,
                    adjustment: ClipColorAdjustment {
                        exposure: other_non_finite,
                        ..ClipColorAdjustment::default()
                    },
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        )
        .expect_err("Applied record must not deduplicate NaN vs ±Inf");
        assert!(
            applied_mismatch
                .to_string()
                .contains("同じ依頼識別子で異なる操作内容"),
            "exposure={other_non_finite}: unexpected error: {applied_mismatch}"
        );
    }
    seq.edit_transactions.clear();

    // 3.2: Control/invisible char hygiene runs BEFORE conflict recording / mutation
    let bad_str = "bad\u{2028}val";
    let bad_requests: Vec<(&str, ExecuteIdempotentTransactionRequest)> = vec![
        (
            "idempotency_key",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: Some("k\0bad".to_string()),
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::RenameClip {
                    target_clip_id: Some("c1".to_string()),
                    target_name_hint: None,
                    new_name: "X".to_string(),
                }],
                expected_target_hashes: BTreeMap::from([("c1".to_string(), "stale".to_string())]),
            },
        ),
        (
            "expected_project_id",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: Some("\u{feff}proj_1169".to_string()),
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::RenameClip {
                    target_clip_id: Some("c1".to_string()),
                    target_name_hint: None,
                    new_name: "X".to_string(),
                }],
                expected_target_hashes: BTreeMap::from([("c1".to_string(), "stale".to_string())]),
            },
        ),
        (
            "expected_target_hashes_key",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::RenameClip {
                    target_clip_id: Some("c1".to_string()),
                    target_name_hint: None,
                    new_name: "X".to_string(),
                }],
                expected_target_hashes: BTreeMap::from([(
                    "c1\u{2029}".to_string(),
                    "h".to_string(),
                )]),
            },
        ),
        (
            "target_clip_id",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::RenameClip {
                    target_clip_id: Some(bad_str.to_string()),
                    target_name_hint: None,
                    new_name: "X".to_string(),
                }],
                expected_target_hashes: BTreeMap::from([("c1".to_string(), "stale".to_string())]),
            },
        ),
        (
            "target_name_hint",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::UpdateClipAdjustment {
                    target_clip_id: None,
                    target_name_hint: Some("Scene\n1".to_string()),
                    adjustment: ClipColorAdjustment::default(),
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        ),
        (
            "rename_new_name_ctrl",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::RenameClip {
                    target_clip_id: Some("c1".to_string()),
                    target_name_hint: None,
                    new_name: "New\0Name".to_string(),
                }],
                expected_target_hashes: BTreeMap::from([("c1".to_string(), "stale".to_string())]),
            },
        ),
        (
            "rename_new_name_bom_only",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::RenameClip {
                    target_clip_id: Some("c1".to_string()),
                    target_name_hint: None,
                    new_name: "\u{feff}".to_string(),
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        ),
        (
            "scene_settings_char_ctrl",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::UpdateClipSceneSettings {
                    target_clip_id: Some("c1".to_string()),
                    target_name_hint: None,
                    expected_project_id: None,
                    scene_settings: ClipSceneSettingRefs {
                        character_ids: vec!["aoi\t1".to_string()],
                        location_id: None,
                        costume_id: None,
                        setting_version: None,
                        costume_override: None,
                    },
                }],
                expected_target_hashes: BTreeMap::from([("c1".to_string(), "stale".to_string())]),
            },
        ),
        (
            "scene_settings_proj_ctrl",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::UpdateClipSceneSettings {
                    target_clip_id: Some("c1".to_string()),
                    target_name_hint: None,
                    expected_project_id: Some("proj\r1".to_string()),
                    scene_settings: ClipSceneSettingRefs::default(),
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        ),
        (
            "compound_id_ctrl",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::RenameCompoundClip {
                    compound_id: "cmp\u{2028}1".to_string(),
                    new_name: "G".to_string(),
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        ),
        (
            "compound_new_name_ctrl",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::RenameCompoundClip {
                    compound_id: "cmp1".to_string(),
                    new_name: "G\u{feff}1".to_string(),
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        ),
        (
            "ensure_track_id_ctrl",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::EnsureClipOnTrack {
                    track_id: "v\x001".to_string(),
                    clip: make_clip("c_new", "New"),
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        ),
        (
            "ensure_clip_source_path_ctrl",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::EnsureClipOnTrack {
                    track_id: "v1".to_string(),
                    clip: {
                        let mut c = make_clip("c_new", "New");
                        c.source_path = "/tmp/bad\nfile.mp4".to_string();
                        c
                    },
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        ),
        (
            "ensure_clip_id_ctrl",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::EnsureClipOnTrack {
                    track_id: "v1".to_string(),
                    clip: make_clip("c\u{2028}new", "New"),
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        ),
        (
            "ensure_clip_name_ctrl",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::EnsureClipOnTrack {
                    track_id: "v1".to_string(),
                    clip: make_clip("c_new", "New\u{feff}Clip"),
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        ),
        (
            "scene_settings_loc_ctrl",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::UpdateClipSceneSettings {
                    target_clip_id: Some("c1".to_string()),
                    target_name_hint: None,
                    expected_project_id: None,
                    scene_settings: ClipSceneSettingRefs {
                        character_ids: Vec::new(),
                        location_id: Some("loc\n1".to_string()),
                        costume_id: None,
                        setting_version: None,
                        costume_override: None,
                    },
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        ),
        (
            "scene_settings_costume_ctrl",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::UpdateClipSceneSettings {
                    target_clip_id: Some("c1".to_string()),
                    target_name_hint: None,
                    expected_project_id: None,
                    scene_settings: ClipSceneSettingRefs {
                        character_ids: Vec::new(),
                        location_id: None,
                        costume_id: Some("cos\t1".to_string()),
                        setting_version: None,
                        costume_override: None,
                    },
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        ),
        (
            "scene_settings_ver_ctrl",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::UpdateClipSceneSettings {
                    target_clip_id: Some("c1".to_string()),
                    target_name_hint: None,
                    expected_project_id: None,
                    scene_settings: ClipSceneSettingRefs {
                        character_ids: Vec::new(),
                        location_id: None,
                        costume_id: None,
                        setting_version: Some("v\u{2029}1".to_string()),
                        costume_override: None,
                    },
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        ),
        (
            "scene_settings_override_ctrl",
            ExecuteIdempotentTransactionRequest {
                idempotency_key: None,
                expected_project_id: None,
                label: "t".to_string(),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::UpdateClipSceneSettings {
                    target_clip_id: Some("c1".to_string()),
                    target_name_hint: None,
                    expected_project_id: None,
                    scene_settings: ClipSceneSettingRefs {
                        character_ids: Vec::new(),
                        location_id: None,
                        costume_id: None,
                        setting_version: None,
                        costume_override: Some("ov\x001".to_string()),
                    },
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        ),
    ];

    for (name, req) in bad_requests {
        let err = execute_idempotent_transaction(&mut seq, req);
        assert!(
            matches!(err, Err(TimelineError::InvalidSpec(_))),
            "expected InvalidSpec for {name}, got {err:?}"
        );
        assert!(
            seq.edit_transactions.is_empty(),
            "{name} must not pollute edit_transactions (including Conflicted)"
        );
        assert_eq!(seq.tracks[0].clips[0].name, "Scene 1");
    }

    // Empty/whitespace idempotency_key falls back to idem_<digest>; dirty label/source sanitized
    let ok_empty_key = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("   ".to_string()),
            expected_project_id: Some("proj_1169".to_string()),
            label: "\u{feff}\n\t".to_string(),
            source_label: "\u{2028}   ".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: Some("c1".to_string()),
                target_name_hint: None,
                new_name: "Scene 1 Clean".to_string(),
            }],
            expected_target_hashes: BTreeMap::new(),
        },
    )
    .expect("empty key and dirty label should succeed");
    assert!(ok_empty_key.applied);
    assert!(ok_empty_key.record.idempotency_key.starts_with("idem_"));
    assert_eq!(ok_empty_key.record.label, "自動編集");
    assert_eq!(ok_empty_key.record.source_label, "CLI / MCP");

    // Verify request_digest kept empty label as "" (NOT replaced with "自動編集")
    let steps_json = serde_json::to_string(&[EditTransactionStep::RenameClip {
        target_clip_id: Some("c1".to_string()),
        target_name_hint: None,
        new_name: "Scene 1 Clean".to_string(),
    }])
    .unwrap();
    let expected_digest = legacy_fnv1a_hex(&["proj_1169", "", &steps_json]);
    assert_eq!(
        ok_empty_key.record.request_digest, expected_digest,
        "empty sanitized label must hash as '' for legacy digest parity"
    );

    // Retry with clean empty label deduplicates
    let retry_clean = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("".to_string()),
            expected_project_id: Some("proj_1169".to_string()),
            label: "".to_string(),
            source_label: "CLI".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: Some("c1".to_string()),
                target_name_hint: None,
                new_name: "Scene 1 Clean".to_string(),
            }],
            expected_target_hashes: BTreeMap::new(),
        },
    )
    .expect("retry deduplicates");
    assert!(retry_clean.deduplicated);
}

#[test]
fn scenario_4_tx_id_overflow_atomicity_corrupt_undo_guard_and_non_regression() {
    // 4.1: tx_id == tx_u64::MAX stops atomically on both Apply and Conflict paths
    let mut seq = TimelineSequence::default_studio_layout("proj_ovf".to_string(), 640, 360, 24);
    seq.tracks[0].clips.push(make_clip("c1", "Orig"));
    let seed_apply = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_seed".to_string()),
            expected_project_id: Some("proj_ovf".to_string()),
            label: "seed".to_string(),
            source_label: "QA".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: Some("c1".to_string()),
                target_name_hint: None,
                new_name: "Seeded".to_string(),
            }],
            expected_target_hashes: BTreeMap::new(),
        },
    )
    .expect("seed");
    assert!(seed_apply.applied);
    seq.edit_transactions[0].tx_id = format!("tx_{}", u64::MAX);

    let ovf_apply = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_ovf_apply".to_string()),
            expected_project_id: Some("proj_ovf".to_string()),
            label: "ovf".to_string(),
            source_label: "QA".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: Some("c1".to_string()),
                target_name_hint: None,
                new_name: "Must Not Commit".to_string(),
            }],
            expected_target_hashes: BTreeMap::new(),
        },
    );
    assert!(matches!(ovf_apply, Err(TimelineError::InvalidSpec(_))));
    assert_eq!(seq.tracks[0].clips[0].name, "Seeded");
    assert_eq!(seq.edit_transactions.len(), 1);

    let ovf_conflict = execute_idempotent_transaction(
        &mut seq,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_ovf_conflict".to_string()),
            expected_project_id: Some("proj_ovf".to_string()),
            label: "ovf conflict".to_string(),
            source_label: "QA".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: Some("c1".to_string()),
                target_name_hint: None,
                new_name: "Must Not Record".to_string(),
            }],
            expected_target_hashes: BTreeMap::from([("c1".to_string(), "stale".to_string())]),
        },
    );
    assert!(matches!(ovf_conflict, Err(TimelineError::InvalidSpec(_))));
    assert_eq!(seq.tracks[0].clips[0].name, "Seeded");
    assert_eq!(seq.edit_transactions.len(), 1);

    // 4.2: Corrupt Applied record missing after_target_hashes rejects force=false, allows force=true
    let mut seq2 =
        TimelineSequence::default_studio_layout("proj_corrupt".to_string(), 640, 360, 24);
    seq2.tracks[0].clips.push(make_clip("c1", "Before"));
    let ok = execute_idempotent_transaction(
        &mut seq2,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_ok".to_string()),
            expected_project_id: Some("proj_corrupt".to_string()),
            label: "rename".to_string(),
            source_label: "QA".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: Some("c1".to_string()),
                target_name_hint: None,
                new_name: "After".to_string(),
            }],
            expected_target_hashes: BTreeMap::new(),
        },
    )
    .expect("apply");
    // Simulate corrupt persisted journal losing after_target_hashes entry + post-tx human edit
    seq2.edit_transactions[0].after_target_hashes.clear();
    seq2.tracks[0].clips[0].name = "Human Tweak".to_string();

    let refuse_missing_hash = undo_edit_transaction(&mut seq2, &ok.record.tx_id, false);
    assert!(
        matches!(refuse_missing_hash, Err(TimelineError::InvalidSpec(_))),
        "force=false must refuse when after_target_hashes is missing target_ids entry"
    );
    assert_eq!(
        seq2.edit_transactions[0].status,
        EditTransactionStatus::Applied
    );
    assert_eq!(seq2.tracks[0].clips[0].name, "Human Tweak");

    let forced = undo_edit_transaction(&mut seq2, &ok.record.tx_id, true).expect("force undo");
    assert_eq!(forced.status, EditTransactionStatus::Undone);
    assert_eq!(seq2.tracks[0].clips[0].name, "Before");

    // Corrupt Applied record missing before_snapshot fails even with force=true
    let ok2 = execute_idempotent_transaction(
        &mut seq2,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_no_snap".to_string()),
            expected_project_id: Some("proj_corrupt".to_string()),
            label: "rename2".to_string(),
            source_label: "QA".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: Some("c1".to_string()),
                target_name_hint: None,
                new_name: "After2".to_string(),
            }],
            expected_target_hashes: BTreeMap::new(),
        },
    )
    .expect("apply2");
    seq2.edit_transactions.last_mut().unwrap().before_snapshot = None;
    let no_snap_err = undo_edit_transaction(&mut seq2, &ok2.record.tx_id, true);
    assert!(matches!(no_snap_err, Err(TimelineError::InvalidSpec(_))));
    assert_eq!(
        seq2.edit_transactions.last().unwrap().status,
        EditTransactionStatus::Applied
    );

    // 4.3: Multi-step apply -> dedup -> mismatch -> serde roundtrip -> undo -> double-undo -> eviction
    let mut seq3 = TimelineSequence::default_studio_layout("proj_full".to_string(), 640, 360, 24);
    seq3.tracks[0].clips.push(make_clip("c1", "Cut 1"));
    seq3.compound_definitions
        .insert("cmp1".to_string(), make_compound("cmp1", "Opening"));
    let adv = make_full_valid_advanced_color();
    seq3.clip_advanced_color
        .insert("c1".to_string(), adv.clone());

    let req_multi = ExecuteIdempotentTransactionRequest {
        idempotency_key: Some("k_multi".to_string()),
        expected_project_id: Some("proj_full".to_string()),
        label: "一括整備".to_string(),
        source_label: "MCP".to_string(),
        steps: vec![
            EditTransactionStep::RenameClip {
                target_clip_id: Some("c1".to_string()),
                target_name_hint: None,
                new_name: "Cut 1 Final".to_string(),
            },
            EditTransactionStep::UpdateClipAdjustment {
                target_clip_id: Some("c1".to_string()),
                target_name_hint: None,
                adjustment: ClipColorAdjustment {
                    exposure: 0.25,
                    ..ClipColorAdjustment::default()
                },
            },
            EditTransactionStep::UpdateClipTransform {
                target_clip_id: Some("c1".to_string()),
                target_name_hint: None,
                transform: ClipTransform {
                    zoom: 1.05,
                    ..ClipTransform::default()
                },
            },
            EditTransactionStep::UpdateClipSceneSettings {
                target_clip_id: Some("c1".to_string()),
                target_name_hint: None,
                expected_project_id: Some("proj_full".to_string()),
                scene_settings: ClipSceneSettingRefs {
                    character_ids: vec!["aoi".to_string()],
                    location_id: Some("port".to_string()),
                    costume_id: None,
                    setting_version: Some("v1".to_string()),
                    costume_override: None,
                },
            },
            EditTransactionStep::RenameCompoundClip {
                compound_id: "cmp1".to_string(),
                new_name: "Opening Final".to_string(),
            },
            EditTransactionStep::EnsureClipOnTrack {
                track_id: "v2".to_string(),
                clip: make_clip("c_ov", "Overlay"),
            },
        ],
        expected_target_hashes: BTreeMap::new(),
    };

    let m1 = execute_idempotent_transaction(&mut seq3, req_multi.clone()).expect("multi apply");
    assert!(m1.applied && !m1.deduplicated);
    assert_eq!(m1.record.step_count, 6);

    let m_dup = execute_idempotent_transaction(&mut seq3, req_multi).expect("multi dedup");
    assert!(m_dup.deduplicated && !m_dup.applied);

    let roundtrip_json = serde_json::to_string(&seq3).expect("serialize seq3");
    let mut seq3_rt: TimelineSequence =
        serde_json::from_str(&roundtrip_json).expect("deserialize seq3");
    assert_eq!(seq3_rt, seq3);
    assert_eq!(seq3_rt.clip_advanced_color.get("c1"), Some(&adv));

    let undone = undo_edit_transaction(&mut seq3_rt, &m1.record.tx_id, false).expect("undo");
    assert_eq!(undone.status, EditTransactionStatus::Undone);
    assert_eq!(seq3_rt.tracks[0].clips[0].name, "Cut 1");
    assert_eq!(seq3_rt.compound_definitions["cmp1"].name, "Opening");
    assert!(seq3_rt.tracks[1].clips.is_empty());
    assert!(seq3_rt.clip_scene_settings.is_empty());
    assert!(undo_edit_transaction(&mut seq3_rt, &m1.record.tx_id, true).is_err());

    // History eviction FIFO + monotonic tx_id
    let mut last_id = String::new();
    for i in 0..(MAX_EDIT_TRANSACTION_RECORDS + 3) {
        let out = execute_idempotent_transaction(
            &mut seq3_rt,
            ExecuteIdempotentTransactionRequest {
                idempotency_key: Some(format!("k_fifo_{i}")),
                expected_project_id: Some("proj_full".to_string()),
                label: format!("op {i}"),
                source_label: "QA".to_string(),
                steps: vec![EditTransactionStep::RenameClip {
                    target_clip_id: Some("c1".to_string()),
                    target_name_hint: None,
                    new_name: format!("Step {i}"),
                }],
                expected_target_hashes: BTreeMap::new(),
            },
        )
        .expect("fifo apply");
        last_id = out.record.tx_id;
    }
    assert_eq!(
        seq3_rt.edit_transactions.len(),
        MAX_EDIT_TRANSACTION_RECORDS
    );
    assert_eq!(seq3_rt.edit_transactions[0].idempotency_key, "k_fifo_3");
    undo_edit_transaction(&mut seq3_rt, &last_id, false).expect("undo latest after eviction");
    assert_eq!(
        seq3_rt.tracks[0].clips[0].name,
        format!("Step {}", MAX_EDIT_TRANSACTION_RECORDS + 1)
    );
}
