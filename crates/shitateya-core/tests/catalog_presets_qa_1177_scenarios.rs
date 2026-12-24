//! 利用者シナリオ: 編集ツール探索および内蔵プリセットカタログの境界安全・決定性・後方互換 QA（Issue #1177）
//!
//! 正本は `docs/system/scenarios/catalog-presets-qa-1177.md`（S1〜S3）。

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Value};
use shitateya_core::features::agent_bridge::domain::{
    build_tools_list_response, categorize_mcp_tool, default_mcp_tools, describe_catalog_op,
    execute_describe_tool, execute_search_tools, exposed_tools_for_config, format_cli_ops_text,
    parse_toolset_csv, search_catalog_tools, validate_call_tool_arguments, AgentBridgeError,
    McpToolCategory, McpToolDescriptor, McpToolExposure, McpToolExposureConfig,
    COMPACT_TOOLS_LIST_MAX_BYTES, CORE_RESIDENT_TOOL_NAMES, DISCOVERY_META_TOOL_NAMES,
    MAX_SEARCH_SUMMARY_CHARS,
};
use shitateya_core::features::presets::adapters::InMemoryPresetStore;
use shitateya_core::features::presets::application::flows::{
    PresetLibraryFlows, PresetSearchQuery,
};
use shitateya_core::features::presets::domain::{
    builtin_presets, find_builtin_preset, is_builtin_preset_id, CreativePreset, CubicBezierCurve,
    PresetCategory, PresetError, PresetParamValue,
};

const MAX_ERROR_PREVIEW_LEN_BOUND: usize = 120;

fn has_raw_disallowed_char(text: &str) -> bool {
    text.chars()
        .any(|ch| ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}'))
}

fn assert_error_sanitized(err: &AgentBridgeError, context: &str) {
    let msg = err.to_string();
    assert!(
        matches!(err, AgentBridgeError::InvalidRequest(_)),
        "{context}: expected InvalidRequest, got {err:?}"
    );
    assert!(
        !has_raw_disallowed_char(&msg),
        "{context}: error message leaked raw control/format char: {msg:?}"
    );
    assert!(
        msg.chars().count() < 1_000,
        "{context}: error message unexpectedly long ({} chars)",
        msg.chars().count()
    );
}

fn assert_no_negative_zero(val: f64, label: &str) {
    assert!(val.is_finite(), "{label}: non-finite value {val}");
    assert!(
        !(val == 0.0 && val.is_sign_negative()),
        "{label}: negative zero (-0.0) detected"
    );
}

fn assert_curve_clean(curve: &CubicBezierCurve, label: &str) {
    for (name, v) in [
        ("x1", curve.x1),
        ("y1", curve.y1),
        ("x2", curve.x2),
        ("y2", curve.y2),
    ] {
        assert_no_negative_zero(v, &format!("{label}.{name}"));
    }
}

fn assert_clean_string(text: &str, label: &str, allow_empty: bool) {
    if !allow_empty {
        assert!(!text.is_empty(), "{label}: must not be empty");
    }
    assert_eq!(
        text.trim(),
        text,
        "{label}: must not have leading/trailing whitespace: {text:?}"
    );
    assert!(
        !has_raw_disallowed_char(text),
        "{label}: must not contain control/format chars: {text:?}"
    );
}

fn assert_param_clean(key: &str, param: &PresetParamValue, label: &str, check_strings: bool) {
    if check_strings {
        assert_clean_string(key, &format!("{label}.key"), false);
    }
    match param {
        PresetParamValue::Number { value } => {
            assert_no_negative_zero(*value, &format!("{label}.{key}.value"));
        }
        PresetParamValue::Range {
            value,
            min,
            max,
            step,
            unit,
        } => {
            assert_no_negative_zero(*value, &format!("{label}.{key}.value"));
            assert_no_negative_zero(*min, &format!("{label}.{key}.min"));
            assert_no_negative_zero(*max, &format!("{label}.{key}.max"));
            assert!(
                min <= value && value <= max,
                "{label}.{key}: value {value} out of [{min}, {max}]"
            );
            if let Some(s) = step {
                assert_no_negative_zero(*s, &format!("{label}.{key}.step"));
                assert!(*s > 0.0, "{label}.{key}: step must be > 0, got {s}");
            }
            if check_strings {
                if let Some(u) = unit {
                    assert_clean_string(u, &format!("{label}.{key}.unit"), false);
                }
            }
        }
        PresetParamValue::ColorHex { value } => {
            if check_strings {
                assert_clean_string(value, &format!("{label}.{key}.color_hex"), false);
            }
        }
        PresetParamValue::Text { value } => {
            if check_strings {
                assert_clean_string(value, &format!("{label}.{key}.text"), true);
            }
        }
        PresetParamValue::Bool { .. } => {}
    }
}

fn assert_preset_numbers_clean(preset: &CreativePreset, label: &str) {
    if let Some(dur) = preset.duration_ms {
        assert!(dur > 0, "{label}: duration_ms must not be Some(0)");
    }
    assert_curve_clean(&preset.curve, &format!("{label}.curve"));
    for (k, v) in &preset.parameters {
        assert_param_clean(k, v, &format!("{label}.parameters"), false);
    }
    for (idx, kf) in preset.keyframes.iter().enumerate() {
        assert_no_negative_zero(kf.normalized_time, &format!("{label}.kf[{idx}].time"));
        assert_no_negative_zero(kf.value, &format!("{label}.kf[{idx}].value"));
        if let Some(c) = &kf.curve {
            assert_curve_clean(c, &format!("{label}.kf[{idx}].curve"));
        }
    }
    for (idx, eff) in preset.effects.iter().enumerate() {
        assert_no_negative_zero(eff.intensity, &format!("{label}.effect[{idx}].intensity"));
        if let Some(sec) = eff.secondary {
            assert_no_negative_zero(sec, &format!("{label}.effect[{idx}].secondary"));
        }
        for (pk, pv) in &eff.params {
            assert_param_clean(pk, pv, &format!("{label}.effect[{idx}].params"), false);
        }
    }
    if let Some(cg) = &preset.color_grade {
        for (name, val) in [
            ("exposure", cg.exposure),
            ("contrast", cg.contrast),
            ("highlights", cg.highlights),
            ("shadows", cg.shadows),
            ("saturation", cg.saturation),
            ("temperature", cg.temperature),
            ("tint", cg.tint),
        ] {
            assert_no_negative_zero(val, &format!("{label}.color_grade.{name}"));
        }
    }
    if let Some(mask) = &preset.crop_mask {
        for (name, val) in [
            ("x", mask.x),
            ("y", mask.y),
            ("width", mask.width),
            ("height", mask.height),
            ("corner_radius", mask.corner_radius),
            ("feather", mask.feather),
            ("gradient_angle_deg", mask.gradient_angle_deg),
        ] {
            assert_no_negative_zero(val, &format!("{label}.crop_mask.{name}"));
        }
    }
    if let Some(sub) = &preset.subtitle_style {
        for (name, val) in [
            ("outline_width", sub.outline_width),
            ("background_opacity", sub.background_opacity),
            ("offset_x", sub.offset_x),
            ("offset_y", sub.offset_y),
            ("letter_spacing", sub.letter_spacing),
        ] {
            assert_no_negative_zero(val, &format!("{label}.subtitle.{name}"));
        }
    }
}

#[test]
fn s1_search_hygiene_limits_dedup_determinism_and_cli_formatting() {
    let catalog = default_mcp_tools();
    assert_eq!(catalog.len(), 150);

    // 1. Whitespace, full-width space, line/para separators, BOM, and control-only queries
    //    must behave identically to an empty overview query.
    for blank_query in [
        "",
        "   \t\r\n  ",
        "\u{3000}\u{3000}",
        "\u{2028}\u{2029}",
        "\u{feff}",
        "\x00\x07\x1b\u{009b}",
        " \u{feff}\u{2028}\x00\u{3000}\u{2029} ",
    ] {
        let res = search_catalog_tools(&catalog, Some(blank_query), None, Some(20))
            .unwrap_or_else(|e| panic!("blank query {blank_query:?} must succeed: {e}"));
        assert_eq!(res["total_catalog_count"], 150);
        assert_eq!(res["total_matches"], 150);
        assert_eq!(res["returned_count"], 20);
        assert_eq!(res["truncated"], true);
        let cats = res["categories"].as_array().expect("categories overview");
        assert_eq!(cats.len(), 14);
        let cat_sum: u64 = cats.iter().filter_map(|c| c["count"].as_u64()).sum();
        assert_eq!(cat_sum, 150);
    }

    // 2. Mixed query with mid-word NUL separator, BOM, U+2028/U+2029, full-width space, and case mix.
    let mixed = search_catalog_tools(
        &catalog,
        Some("\u{feff}SUBTITLE\x00SRT\u{2028}\u{2029}\u{3000}キュー"),
        None,
        None,
    )
    .expect("mixed separator query must succeed");
    let mixed_names: Vec<&str> = mixed["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(
        mixed_names.contains(&"import_subtitles_srt")
            && mixed_names.contains(&"export_subtitles_srt"),
        "expected SRT subtitle tools from split tokens, got: {mixed_names:?}"
    );

    // ANSI escape sequence: \x1b becomes separator -> "[31msubtitle" does NOT false-match or leak.
    let ansi = search_catalog_tools(&catalog, Some("\x1b[31msubtitle"), None, None)
        .expect("ANSI query must succeed safely");
    assert_eq!(ansi["total_matches"], 0);
    assert_eq!(ansi["returned_count"], 0);
    assert!(ansi["hint_ja"].is_string());

    // 3. Extreme long queries
    let long_single = "z".repeat(50_000);
    let long_res = search_catalog_tools(&catalog, Some(&long_single), None, None)
        .expect("50k char query must succeed");
    assert_eq!(long_res["total_matches"], 0);
    assert!(long_res["hint_ja"].is_string());

    let repeated = "subtitle ".repeat(10_000);
    let rep_res = search_catalog_tools(&catalog, Some(&repeated), None, None)
        .expect("repeated token query must succeed");
    let single_res = search_catalog_tools(&catalog, Some("subtitle"), None, None).unwrap();
    assert_eq!(rep_res["total_matches"], single_res["total_matches"]);
    assert_eq!(rep_res["tools"], single_res["tools"]);

    // 4. Limit boundaries in search_catalog_tools
    let zero_cap = search_catalog_tools(&catalog, None, None, Some(0)).unwrap();
    assert_eq!(zero_cap["total_matches"], 150);
    assert_eq!(zero_cap["returned_count"], 0);
    assert_eq!(zero_cap["truncated"], true);
    assert_eq!(zero_cap["tools"], json!([]));

    let max_cap = search_catalog_tools(&catalog, None, None, Some(usize::MAX)).unwrap();
    assert_eq!(max_cap["total_matches"], 150);
    assert_eq!(max_cap["returned_count"], 150);
    assert_eq!(max_cap["truncated"], false);

    // 5. execute_search_tools limit & bad-type boundaries (including u64 overflow and empty catalog)
    for bad_arg in [
        json!({ "limit": 0 }),
        json!({ "limit": 151 }),
        json!({ "limit": u64::MAX }),
        json!({ "limit": -1 }),
        json!({ "limit": 1.5 }),
        json!({ "limit": format!("bad\x00{}", "x".repeat(50_000)) }),
        json!({ "query": ["arr\x00", "x".repeat(50_000)] }),
        json!({ "category": { "k": format!("val\u{feff}{}", "y".repeat(50_000)) } }),
        json!({ format!("bad_key\x00{}", "z".repeat(200)): 1 }),
    ] {
        let err = execute_search_tools(&catalog, &bad_arg)
            .expect_err("invalid search_tools argument must fail");
        assert_error_sanitized(&err, "execute_search_tools bad arg");
    }
    let overflow_limit: Value = serde_json::from_str(r#"{"limit": 99999999999999999999}"#).unwrap();
    let err = execute_search_tools(&catalog, &overflow_limit).unwrap_err();
    assert_error_sanitized(&err, "execute_search_tools u64 overflow");

    let empty_ok = execute_search_tools(&[], &json!({})).expect("empty catalog search ok");
    assert_eq!(empty_ok["total_catalog_count"], 0);
    assert_eq!(empty_ok["total_matches"], 0);
    assert_eq!(empty_ok["returned_count"], 0);
    assert_eq!(empty_ok["truncated"], false);
    assert_eq!(empty_ok["categories"].as_array().unwrap().len(), 14);
    assert!(empty_ok["categories"]
        .as_array()
        .unwrap()
        .iter()
        .all(|c| c["count"] == 0));
    let empty_limit_err = execute_search_tools(&[], &json!({ "limit": 2 })).unwrap_err();
    assert_error_sanitized(&empty_limit_err, "empty catalog limit=2");

    // 6. Summary sanitization: control/BOM/line-sep chars stripped BEFORE counting 120 chars.
    let raw_desc_exact = format!(
        "{}{}{}",
        "\x00\u{feff}\u{2028}\u{009b}".repeat(20),
        "あ".repeat(120),
        "\x07\u{2029}\r\n"
    );
    let raw_desc_over = format!("{}{}", "\x00\u{feff}".repeat(10), "い".repeat(130));
    let synth = vec![
        McpToolDescriptor {
            name: "inspect_project".to_string(),
            description: raw_desc_exact,
            input_schema: json!({"type": "object", "properties": {}}),
        },
        McpToolDescriptor {
            name: "create_project".to_string(),
            description: raw_desc_over,
            input_schema: json!({"type": "object", "properties": {}}),
        },
    ];
    let synth_res = search_catalog_tools(&synth, None, None, None).unwrap();
    let tools = synth_res["tools"].as_array().unwrap();
    assert_eq!(tools[0]["name"], "create_project");
    assert_eq!(tools[1]["name"], "inspect_project");
    let exact_sum = tools[1]["summary"].as_str().unwrap();
    let over_sum = tools[0]["summary"].as_str().unwrap();
    assert!(!has_raw_disallowed_char(exact_sum));
    assert!(!has_raw_disallowed_char(over_sum));
    assert_eq!(exact_sum, "あ".repeat(120));
    assert_eq!(over_sum.chars().count(), MAX_SEARCH_SUMMARY_CHARS);
    assert!(over_sum.ends_with('…'));

    // 7. Duplicate + uncategorized + meta-tool + reversed catalog determinism (first-seen wins).
    let mut dup_cat = catalog.clone();
    dup_cat.reverse();
    let first_create_desc = "FIRST_CREATE_DESC_MARKER".to_string();
    let mut dup_entries = vec![
        McpToolDescriptor {
            name: "search_tools".to_string(),
            description: "Meta collision".to_string(),
            input_schema: json!({"type": "object"}),
        },
        McpToolDescriptor {
            name: "uncategorized_ghost_tool".to_string(),
            description: "Should never appear".to_string(),
            input_schema: json!({"type": "object"}),
        },
        McpToolDescriptor {
            name: "create_project".to_string(),
            description: first_create_desc.clone(),
            input_schema: json!({"type": "object", "properties": {}}),
        },
    ];
    dup_entries.extend(dup_cat);
    let normal_empty = search_catalog_tools(&catalog, None, None, None).unwrap();
    let dup_empty = search_catalog_tools(&dup_entries, None, None, None).unwrap();
    assert_eq!(dup_empty["total_catalog_count"], 150);
    assert_eq!(dup_empty["total_matches"], 150);
    assert_eq!(
        dup_empty["categories"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|c| c["count"].as_u64())
            .sum::<u64>(),
        150
    );
    let normal_names: Vec<&str> = normal_empty["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    let dup_names: Vec<&str> = dup_empty["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert_eq!(
        normal_names, dup_names,
        "empty query order must be identical"
    );
    assert!(
        normal_names.windows(2).all(|w| w[0] < w[1]),
        "empty query must be deterministically sorted by name ASC"
    );
    let picked_create = dup_empty["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == "create_project")
        .unwrap();
    assert_eq!(picked_create["summary"], first_create_desc);

    // Tied query order must match regardless of input permutation (using unmodified reversed catalog)
    let mut rev_cat = catalog.clone();
    rev_cat.reverse();
    let q_norm = search_catalog_tools(&catalog, Some("project"), None, None).unwrap();
    let q_rev = search_catalog_tools(&rev_cat, Some("project"), None, None).unwrap();
    let q_norm_names: Vec<&str> = q_norm["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    let q_rev_names: Vec<&str> = q_rev["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert_eq!(q_norm_names, q_rev_names);

    // 8. format_cli_ops_text across non-truncated, partial truncated, and limit=0 truncated.
    let full_text = format_cli_ops_text(&search_catalog_tools(&catalog, None, None, None).unwrap());
    assert!(full_text.contains("Shitateya 操作一覧（150 / 150 件）:"));
    assert!(!full_text.contains("先頭"));

    let partial_text =
        format_cli_ops_text(&search_catalog_tools(&catalog, None, None, Some(3)).unwrap());
    assert!(
        partial_text.contains("150 / 150 件中・先頭 3 件を表示"),
        "unexpected partial header: {partial_text}"
    );

    let zero_text = format_cli_ops_text(&zero_cap);
    assert!(
        zero_text.contains("150 件") && zero_text.contains("表示は 0 件"),
        "limit=0 must not falsely say 0 matches: {zero_text}"
    );
    assert!(!zero_text.contains("該当する操作は 0 件です"));
}

#[test]
fn s2_exposure_toolset_describe_call_guards_and_141_contract_parity() {
    let catalog = default_mcp_tools();

    // 1. Canonical 141 tool contract & compact 12KB budget
    let mut cat_seen = BTreeSet::new();
    for desc in &catalog {
        assert!(cat_seen.insert(desc.name.as_str()));
        assert!(
            categorize_mcp_tool(&desc.name).is_some(),
            "uncategorized tool: {}",
            desc.name
        );
        assert!(!DISCOVERY_META_TOOL_NAMES.contains(&desc.name.as_str()));
    }
    assert_eq!(cat_seen.len(), 150);
    assert_eq!(CORE_RESIDENT_TOOL_NAMES.len(), 7);
    for core in CORE_RESIDENT_TOOL_NAMES {
        assert!(cat_seen.contains(core), "missing core tool {core}");
    }

    let compact_tools = exposed_tools_for_config(&catalog, &McpToolExposureConfig::compact());
    assert_eq!(compact_tools.len(), 10);
    let compact_wire = build_tools_list_response(json!(1), &compact_tools).to_string();
    assert!(
        compact_wire.len() <= COMPACT_TOOLS_LIST_MAX_BYTES,
        "compact wire bytes {} > {}",
        compact_wire.len(),
        COMPACT_TOOLS_LIST_MAX_BYTES
    );

    // 2. McpToolExposure::parse and from_cli_and_env
    assert_eq!(
        McpToolExposure::parse("  CoMpAcT\u{3000}").unwrap(),
        McpToolExposure::Compact
    );
    assert_eq!(
        McpToolExposure::parse("FULL").unwrap(),
        McpToolExposure::Full
    );
    assert_eq!(
        McpToolExposureConfig::from_cli_and_env(None, None, Some("full"))
            .unwrap()
            .exposure,
        McpToolExposure::Full
    );
    assert_eq!(
        McpToolExposureConfig::from_cli_and_env(Some("compact"), None, Some("invalid\x00"))
            .unwrap()
            .exposure,
        McpToolExposure::Compact
    );
    assert_eq!(
        McpToolExposureConfig::from_cli_and_env(Some("compact"), None, Some("\u{feff}"))
            .unwrap()
            .exposure,
        McpToolExposure::Compact
    );
    assert_eq!(
        McpToolExposureConfig::from_cli_and_env(
            None,
            None,
            Some("   \u{3000}\u{2028}\u{2029}\t\r\n")
        )
        .unwrap()
        .exposure,
        McpToolExposure::Compact
    );
    let env_full_toolset =
        McpToolExposureConfig::from_cli_and_env(None, Some("color"), Some("full")).unwrap();
    assert_eq!(env_full_toolset.exposure, McpToolExposure::Compact);
    assert_eq!(env_full_toolset.toolsets, Some(vec!["color".to_string()]));
    assert!(McpToolExposureConfig::from_cli_and_env(Some("full"), Some("color"), None).is_err());

    let long_bad = "x".repeat(50_000);
    for bad_mode in [
        "compact\n",
        "compact\r",
        "compact\t",
        "compact\x00",
        "\u{feff}compact",
        "\u{009b}full",
        "full\u{2028}",
        "full\u{2029}",
        "\x7fcompact",
        long_bad.as_str(),
    ] {
        let err = McpToolExposure::parse(bad_mode).unwrap_err();
        assert_error_sanitized(&err, "McpToolExposure::parse");
    }
    for bad_env in ["\u{feff}", "compact\n", "full\x00"] {
        let err = McpToolExposureConfig::from_cli_and_env(None, None, Some(bad_env)).unwrap_err();
        assert_error_sanitized(&err, "from_cli_and_env bad env");
    }

    // 3. parse_toolset_csv (normal dedup + empty-segment raw path + control/long)
    assert_eq!(
        parse_toolset_csv(" Core, COLOR , color , video ").unwrap(),
        vec!["core", "color", "video"]
    );
    let empty_long = format!("core,,{long_bad}");
    for bad_csv in [
        "",
        "   ",
        "core,",
        "core,,color",
        "core,\u{2028},",
        "core,\u{feff}",
        "core\x00",
        "\u{009b}core",
        "core\n,color",
        long_bad.as_str(),
        empty_long.as_str(),
    ] {
        let err = parse_toolset_csv(bad_csv).unwrap_err();
        assert_error_sanitized(&err, "parse_toolset_csv");
    }

    // 4. category_filter boundaries
    let cat_ok = search_catalog_tools(&catalog, None, Some("  Subtitles\u{3000}"), None).unwrap();
    assert_eq!(cat_ok["total_matches"], 6);
    for bad_cat in [
        "",
        "  \u{3000}  ",
        "meta",
        "subtitles\x00",
        "subtitles\n",
        "\u{feff}subtitles",
        "\u{009b}subtitles",
        "subtitles\u{2028}",
        "subtitles\u{2029}",
        long_bad.as_str(),
    ] {
        let err = search_catalog_tools(&catalog, None, Some(bad_cat), None).unwrap_err();
        assert_error_sanitized(&err, "search_catalog_tools bad category");
    }

    // 5. exposed_tools_for_config deduplication across compact / full / toolsets
    let mut polluted = vec![
        McpToolDescriptor {
            name: "search_tools".to_string(),
            description: "collide meta".to_string(),
            input_schema: json!({"type": "object"}),
        },
        catalog[0].clone(),
    ];
    polluted.extend(catalog.clone());
    let full_exposed = exposed_tools_for_config(&polluted, &McpToolExposureConfig::full());
    let full_names: BTreeSet<&str> = full_exposed.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(full_exposed.len(), 153);
    assert_eq!(full_names.len(), 153);

    for ts in ["video,timeline", "core,project"] {
        let cfg = McpToolExposureConfig::with_toolsets(ts).unwrap();
        let list = exposed_tools_for_config(&polluted, &cfg);
        let uniq: BTreeSet<&str> = list.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(list.len(), uniq.len(), "toolset {ts} emitted duplicate");
        let expected_count = match ts {
            "video,timeline" => {
                3 + catalog
                    .iter()
                    .filter(|t| categorize_mcp_tool(&t.name) == Some(McpToolCategory::Timeline))
                    .count()
            }
            "core,project" => {
                let mut expected: BTreeSet<&str> =
                    DISCOVERY_META_TOOL_NAMES.iter().copied().collect();
                expected.extend(CORE_RESIDENT_TOOL_NAMES.iter().copied());
                for t in &catalog {
                    if categorize_mcp_tool(&t.name) == Some(McpToolCategory::Project) {
                        expected.insert(&t.name);
                    }
                }
                expected.len()
            }
            _ => unreachable!(),
        };
        assert_eq!(list.len(), expected_count);
    }

    // 6. describe_catalog_op & execute_describe_tool
    let orig_desc = &catalog
        .iter()
        .find(|t| t.name == "set_clip_keyer")
        .unwrap()
        .description;
    let desc_single =
        execute_describe_tool(&catalog, &json!({ "name": "set_clip_keyer" })).unwrap();
    assert_eq!(desc_single["description"], *orig_desc);

    let desc_batch = execute_describe_tool(
        &catalog,
        &json!({ "names": ["inspect_project", "search_tools", "inspect_project"] }),
    )
    .unwrap();
    assert_eq!(desc_batch["count"], 2);
    assert_eq!(desc_batch["tools"][0]["name"], "inspect_project");
    assert_eq!(desc_batch["tools"][1]["name"], "search_tools");

    let eleven_dups: Vec<&str> = vec!["inspect_project"; 11];
    assert_error_sanitized(
        &execute_describe_tool(&catalog, &json!({ "names": eleven_dups })).unwrap_err(),
        "describe_tool 11 dups",
    );
    assert_error_sanitized(
        &execute_describe_tool(
            &catalog,
            &json!({ "name": "inspect_project", "names": ["inspect_project"] }),
        )
        .unwrap_err(),
        "describe_tool both",
    );
    assert_error_sanitized(
        &execute_describe_tool(
            &catalog,
            &json!({ "names": ["inspect_project", long_bad.as_str()] }),
        )
        .unwrap_err(),
        "describe_tool partial long unknown",
    );
    assert_error_sanitized(
        &execute_describe_tool(&catalog, &json!({ "name": long_bad.as_str() })).unwrap_err(),
        "describe_tool single long unknown",
    );
    assert_error_sanitized(
        &execute_describe_tool(&catalog, &json!({ "names": [long_bad.as_str()] })).unwrap_err(),
        "describe_tool batch non-str/long",
    );
    assert_error_sanitized(
        &execute_describe_tool(&catalog, &json!({ "name": [long_bad.as_str()] })).unwrap_err(),
        "describe_tool name non-string long",
    );
    assert_error_sanitized(
        &execute_describe_tool(&catalog, &json!({ "names": [format!("x\x00{long_bad}")] }))
            .unwrap_err(),
        "describe_tool names element ctrl+long",
    );
    assert_error_sanitized(
        &describe_catalog_op(&catalog, "search_tools").unwrap_err(),
        "describe_catalog_op meta rejected",
    );
    for bad_name in [
        "",
        "   ",
        "create_project\n",
        "create_project\r",
        "create_project\t",
        "create_project\x00",
        "\u{feff}create_project",
        "\u{009b}create_project",
        "create_project\u{2028}",
        "create_project\u{2029}",
        long_bad.as_str(),
    ] {
        assert_error_sanitized(
            &describe_catalog_op(&catalog, bad_name).unwrap_err(),
            "describe_catalog_op bad name",
        );
        assert_error_sanitized(
            &execute_describe_tool(&catalog, &json!({ "name": bad_name })).unwrap_err(),
            "execute_describe_tool bad name",
        );
    }

    // 7. validate_call_tool_arguments
    let (ok_name, ok_args) =
        validate_call_tool_arguments(&catalog, &json!({ "name": "inspect_project" })).unwrap();
    assert_eq!(ok_name, "inspect_project");
    assert_eq!(ok_args, json!({}));

    assert_error_sanitized(
        &validate_call_tool_arguments(&catalog, &json!({ "name": "inspect_project", "args": {} }))
            .unwrap_err(),
        "call_tool extra key args",
    );
    for bad_call in [
        json!({ "name": "call_tool", "arguments": {} }),
        json!({ "name": "  search_tools  ", "arguments": {} }),
        json!({ "name": "describe_tool", "arguments": {} }),
        json!({ "name": "call_tool\n", "arguments": {} }),
        json!({ "name": "inspect_project\n", "arguments": {} }),
        json!({ "name": "\u{feff}inspect_project", "arguments": {} }),
        json!({ "name": "\u{009b}inspect_project", "arguments": {} }),
        json!({ "name": "inspect_project\u{2028}", "arguments": {} }),
        json!({ "name": long_bad.as_str(), "arguments": {} }),
        json!({ "name": "inspect_project", "arguments": Value::Null }),
        json!({ "name": "inspect_project", "arguments": [] }),
        json!({ "name": "inspect_project", "arguments": 123 }),
        json!({ "name": "inspect_project", "arguments": format!("bad\x00{long_bad}") }),
        json!({ "name": "inspect_project", "arguments": [format!("arr\u{feff}{long_bad}")] }),
    ] {
        let err = validate_call_tool_arguments(&catalog, &bad_call).unwrap_err();
        assert_error_sanitized(&err, "validate_call_tool_arguments");
        if let Some(raw_name) = bad_call["name"].as_str() {
            if !has_raw_disallowed_char(raw_name)
                && matches!(
                    raw_name.trim(),
                    "call_tool" | "search_tools" | "describe_tool"
                )
            {
                assert!(
                    err.to_string().contains("再帰"),
                    "expected recursion guard: {err}"
                );
            }
        }
    }
    let long_err = validate_call_tool_arguments(
        &catalog,
        &json!({ "name": "inspect_project", "arguments": long_bad }),
    )
    .unwrap_err()
    .to_string();
    assert!(
        long_err.chars().count() < MAX_ERROR_PREVIEW_LEN_BOUND * 2,
        "call_tool long argument error was not truncated: {} chars",
        long_err.chars().count()
    );
}

#[test]
fn s3_builtin_preset_catalog_integrity_hygiene_serde_and_lookup_boundaries() {
    let first = builtin_presets();
    let second = builtin_presets();
    assert_eq!(first.len(), 35);
    assert_eq!(first, second, "builtin_presets() must be deterministic");

    let mut seen_ids = BTreeSet::new();
    let mut category_counts: BTreeMap<PresetCategory, usize> = BTreeMap::new();

    for preset in &first {
        let label = preset.id.as_str();
        assert!(preset.is_builtin, "{label}: must be builtin");
        assert!(
            preset.source_preset_ids.is_empty(),
            "{label}: source_preset_ids must be empty"
        );
        assert!(
            seen_ids.insert(preset.id.clone()),
            "duplicate preset id: {label}"
        );
        preset
            .validate()
            .unwrap_or_else(|err| panic!("{label}: validate() failed: {err}"));
        *category_counts.entry(preset.category).or_insert(0) += 1;

        // String hygiene
        assert_clean_string(&preset.id, &format!("{label}.id"), false);
        assert_clean_string(&preset.name, &format!("{label}.name"), false);
        assert_clean_string(&preset.description, &format!("{label}.description"), false);
        assert!(!preset.tags.is_empty(), "{label}: tags must not be empty");
        let mut tag_seen_lower = BTreeSet::new();
        for (idx, tag) in preset.tags.iter().enumerate() {
            assert_clean_string(tag, &format!("{label}.tags[{idx}]"), false);
            assert!(
                tag_seen_lower.insert(tag.to_lowercase()),
                "{label}: duplicate tag {tag:?}"
            );
        }
        for (k, v) in &preset.parameters {
            assert_param_clean(k, v, &format!("{label}.parameters"), true);
        }
        for (idx, kf) in preset.keyframes.iter().enumerate() {
            assert_clean_string(&kf.property, &format!("{label}.kf[{idx}].property"), false);
        }
        for (idx, eff) in preset.effects.iter().enumerate() {
            assert_clean_string(&eff.kind, &format!("{label}.effect[{idx}].kind"), false);
            if let Some(hex) = &eff.color_hex {
                assert_clean_string(hex, &format!("{label}.effect[{idx}].color_hex"), false);
            }
            for (pk, pv) in &eff.params {
                assert_param_clean(pk, pv, &format!("{label}.effect[{idx}].params"), true);
            }
        }
        if let Some(mask) = &preset.crop_mask {
            if let Some(ar) = &mask.aspect_ratio {
                assert_clean_string(ar, &format!("{label}.crop_mask.aspect_ratio"), false);
            }
        }
        if let Some(sub) = &preset.subtitle_style {
            assert_clean_string(
                &sub.font_family,
                &format!("{label}.subtitle.font_family"),
                false,
            );
            assert_clean_string(
                &sub.color_hex,
                &format!("{label}.subtitle.color_hex"),
                false,
            );
            assert_clean_string(
                &sub.outline_color_hex,
                &format!("{label}.subtitle.outline_color_hex"),
                false,
            );
            assert_clean_string(
                &sub.background_hex,
                &format!("{label}.subtitle.background_hex"),
                false,
            );
            assert_clean_string(&sub.position, &format!("{label}.subtitle.position"), false);
            assert_clean_string(&sub.animation, &format!("{label}.subtitle.animation"), true);
        }

        // Numeric hygiene (before and after serde_json round-trip)
        assert_preset_numbers_clean(preset, label);
        let serialized = serde_json::to_string(preset)
            .unwrap_or_else(|e| panic!("{label}: serialize failed: {e}"));
        let roundtripped: CreativePreset = serde_json::from_str(&serialized)
            .unwrap_or_else(|e| panic!("{label}: deserialize failed: {e}"));
        assert_eq!(&roundtripped, preset, "{label}: serde round-trip mismatch");
        assert_preset_numbers_clean(&roundtripped, &format!("{label}.roundtripped"));

        // Exact lookup consistency
        assert!(is_builtin_preset_id(&preset.id));
        assert_eq!(find_builtin_preset(&preset.id).as_ref(), Some(preset));
    }

    assert_eq!(
        category_counts
            .get(&PresetCategory::Transition)
            .copied()
            .unwrap_or(0),
        11
    );
    assert_eq!(
        category_counts
            .get(&PresetCategory::Animation)
            .copied()
            .unwrap_or(0),
        7
    );
    assert_eq!(
        category_counts
            .get(&PresetCategory::Effect)
            .copied()
            .unwrap_or(0),
        3
    );
    assert_eq!(
        category_counts
            .get(&PresetCategory::ColorGrade)
            .copied()
            .unwrap_or(0),
        3
    );
    assert_eq!(
        category_counts
            .get(&PresetCategory::CropMask)
            .copied()
            .unwrap_or(0),
        5
    );
    assert_eq!(
        category_counts
            .get(&PresetCategory::SubtitleStyle)
            .copied()
            .unwrap_or(0),
        4
    );
    assert_eq!(
        category_counts
            .get(&PresetCategory::AudioMix)
            .copied()
            .unwrap_or(0),
        2
    );
    assert_eq!(
        category_counts
            .get(&PresetCategory::Macro)
            .copied()
            .unwrap_or(0),
        0
    );

    // Invalid / dirty lookup boundaries
    let huge_id = "builtin_".to_string() + &"a".repeat(100_000);
    for bad_id in [
        "",
        " ",
        "  builtin_transition_cross_dissolve  ",
        "builtin_transition_cross_dissolve\n",
        "builtin_transition_cross_dissolve\x00",
        "\u{feff}builtin_transition_cross_dissolve",
        "\u{009b}builtin_transition_cross_dissolve",
        "builtin_transition_cross_dissolve\u{2028}",
        "builtin_transition_cross_dissolve\u{2029}",
        huge_id.as_str(),
    ] {
        assert!(!is_builtin_preset_id(bad_id), "bad id matched: {bad_id:?}");
        assert!(find_builtin_preset(bad_id).is_none());
    }

    // PresetLibraryFlows integration & protection
    let store = InMemoryPresetStore::default();
    let flows = PresetLibraryFlows::new(&store);
    assert_eq!(flows.list_all().unwrap().len(), 35);

    for blank in ["", "   ", "\u{3000}", "\u{2028}\u{2029}"] {
        let hits = flows
            .search(&PresetSearchQuery {
                text: Some(blank.to_string()),
                ..PresetSearchQuery::default()
            })
            .unwrap();
        assert_eq!(hits.len(), 35, "blank search {blank:?} must return all 35");
    }
    for dirty in ["\x00", "\u{feff}", "nonexistent_tag_1177"] {
        let hits = flows
            .search(&PresetSearchQuery {
                text: Some(dirty.to_string()),
                ..PresetSearchQuery::default()
            })
            .unwrap();
        assert_eq!(hits.len(), 0, "dirty search {dirty:?} must return 0");
    }
    let tag_miss = flows
        .search(&PresetSearchQuery {
            tag: Some("nonexistent_tag_1177".to_string()),
            ..PresetSearchQuery::default()
        })
        .unwrap();
    assert_eq!(tag_miss.len(), 0);

    let first_id = &first[0].id;
    assert!(matches!(
        flows.delete_preset(first_id),
        Err(PresetError::BuiltinProtected(_))
    ));
    let mut overwrite_attempt = first[0].clone();
    overwrite_attempt.name = "Tampered".to_string();
    assert!(matches!(
        flows.save_custom_preset(overwrite_attempt),
        Err(PresetError::BuiltinProtected(_))
    ));
}
