use std::collections::HashSet;

use serde_json::{json, Value};
use shitateya_core::features::agent_bridge::domain::{
    build_editing_recipes, default_mcp_tools, execute_atomic_batch, format_missing_id_hint,
    format_out_of_range_hint, format_unknown_parameter_hint, levenshtein_distance,
    parse_mcp_message, run_preflight, suggest_candidates, summarize_step_result,
    validate_batch_edit_envelope, validate_batch_plan, AgentBridgeError, BatchOperationPlan,
    BatchStepSpec, EditingRecipeCategory, McpRequestKind, PreflightClip, PreflightFontCheck,
    PreflightIssue, PreflightIssueCode, PreflightLayer, PreflightMediaAsset, PreflightProject,
    PreflightReport, PreflightSeverity, PreflightSubtitleCue, PreflightTrack, PreflightTrackKind,
    MAX_BATCH_STEPS,
};
use shitateya_core::features::timeline::domain::TimelineSequence;

fn extract_suggested_max_duration_ms(suggestion_ja: &str) -> Option<u32> {
    let marker = "duration_ms を ";
    let start = suggestion_ja.find(marker)? + marker.len();
    let rest = &suggestion_ja[start..];
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    if digits.is_empty() {
        None
    } else {
        digits.parse::<u32>().ok()
    }
}

fn minimal_video_project(
    clip: PreflightClip,
    media_pool: Vec<PreflightMediaAsset>,
) -> PreflightProject {
    PreflightProject {
        id: "proj_qa_901".to_string(),
        name: "QA 901 Project".to_string(),
        canvas_width: 1920,
        canvas_height: 1080,
        media_pool,
        layers: Vec::new(),
        tracks: vec![PreflightTrack {
            id: "v1".to_string(),
            name: "Video 1".to_string(),
            kind: PreflightTrackKind::Video,
            muted: false,
            solo: false,
            visible: true,
            volume_db: 0.0,
            clips: vec![clip],
            subtitle_cues: Vec::new(),
        }],
    }
}

/// シナリオ 1: 一括編集計画（batch_plan.rs）の厳格検証・上書き防止・回帰ガード
#[test]
fn scenario_901_batch_plan_strict_validation_and_guards() {
    let tools = default_mcp_tools();

    // 1.1 非文字列 project_path が必須ツール・任意ツール双方で共通 project_path に上書きされないこと
    for tool_name in ["inspect_project", "create_project"] {
        for bad_path in [json!(123), json!(true), json!([]), json!({})] {
            let mut args = serde_json::Map::new();
            args.insert("project_path".to_string(), bad_path.clone());
            if tool_name == "create_project" {
                args.insert("name".to_string(), json!("Bad Override"));
            }
            let plan = BatchOperationPlan {
                project_path: Some("/tmp/shared.sht".to_string()),
                dry_run: true,
                stop_on_error: true,
                steps: vec![BatchStepSpec {
                    label: None,
                    tool: tool_name.to_string(),
                    arguments: Value::Object(args),
                }],
            };
            let err = validate_batch_plan(&plan, &tools).unwrap_err_or_else(|v| {
                panic!("{tool_name} with project_path={bad_path} must fail, got {v:?}")
            });
            let msg = err.to_string();
            assert!(
                msg.contains("project_path"),
                "{tool_name} ({bad_path}) error must mention project_path: {msg}"
            );
            assert!(
                msg.contains("string"),
                "{tool_name} ({bad_path}) error must mention string: {msg}"
            );
        }
    }

    // 省略 / null / 空・空白文字列の project_path は従来どおり共通パスを継承する
    for inherited_arg in [
        json!({}),
        json!({ "project_path": null }),
        json!({ "project_path": "" }),
        json!({ "project_path": "   " }),
    ] {
        let plan = BatchOperationPlan {
            project_path: Some("/tmp/shared.sht".to_string()),
            dry_run: true,
            stop_on_error: true,
            steps: vec![BatchStepSpec {
                label: None,
                tool: "inspect_project".to_string(),
                arguments: inherited_arg.clone(),
            }],
        };
        let validated = validate_batch_plan(&plan, &tools)
            .unwrap_or_else(|err| panic!("expected inheritance for {inherited_arg}: {err}"));
        assert_eq!(
            validated.steps[0].arguments["project_path"],
            "/tmp/shared.sht"
        );
    }

    // 1.2 配列要素の型検証（items.type == object / integer / boolean / array）と minItems / maxItems
    let obj_item_tool = tools
        .iter()
        .find(|t| {
            t.name != "batch_edit"
                && t.input_schema
                    .get("properties")
                    .and_then(Value::as_object)
                    .is_some_and(|props| {
                        props.values().any(|p| {
                            p.get("items")
                                .and_then(|i| i.get("type"))
                                .and_then(Value::as_str)
                                == Some("object")
                        })
                    })
        })
        .expect("catalog has at least one non-batch_edit tool with items.type == object");
    let obj_item_prop = obj_item_tool
        .input_schema
        .get("properties")
        .and_then(Value::as_object)
        .unwrap()
        .iter()
        .find(|(_, p)| {
            p.get("items")
                .and_then(|i| i.get("type"))
                .and_then(Value::as_str)
                == Some("object")
        })
        .map(|(k, _)| k.clone())
        .unwrap();

    // 合成デスクリプタで object / integer / boolean / array 要素型と minItems / maxItems を網羅検証
    let mut synthetic_tools = tools.clone();
    let mut obj_check_args = serde_json::Map::new();
    obj_check_args.insert("project_path".to_string(), json!("/tmp/shared.sht"));
    for req in obj_item_tool
        .input_schema
        .get("required")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        if req != "project_path" && req != obj_item_prop {
            let prop_type = obj_item_tool.input_schema["properties"][req]["type"]
                .as_str()
                .unwrap_or("string");
            let dummy = match prop_type {
                "integer" => json!(1),
                "number" => json!(1.0),
                "boolean" => json!(true),
                "array" => json!([]),
                "object" => json!({}),
                _ => json!("dummy"),
            };
            obj_check_args.insert(req.to_string(), dummy);
        }
    }
    obj_check_args.insert(obj_item_prop.clone(), json!(["not_an_object"]));
    let obj_item_err = validate_batch_plan(
        &BatchOperationPlan {
            project_path: None,
            dry_run: true,
            stop_on_error: true,
            steps: vec![BatchStepSpec {
                label: None,
                tool: obj_item_tool.name.clone(),
                arguments: Value::Object(obj_check_args),
            }],
        },
        &tools,
    )
    .expect_err("items.type == object must reject string element");
    assert!(
        obj_item_err
            .to_string()
            .contains(&format!("{obj_item_prop}[0]")),
        "expected element index error for {obj_item_prop}[0], got: {obj_item_err}"
    );

    synthetic_tools.push(
        shitateya_core::features::agent_bridge::domain::McpToolDescriptor {
            name: "qa_array_types".to_string(),
            description: "Synthetic array type test tool".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "ints": { "type": "array", "items": { "type": "integer" } },
                    "bools": { "type": "array", "items": { "type": "boolean" } },
                    "nested": { "type": "array", "items": { "type": "array" } }
                }
            }),
        },
    );
    for (field, bad_val, expected_fragment) in [
        ("ints", json!([-1]), "ints[0]"),
        ("ints", json!([1.5]), "ints[0]"),
        ("ints", json!(["2"]), "ints[0]"),
        ("bools", json!(["true"]), "bools[0]"),
        ("nested", json!([123]), "nested[0]"),
    ] {
        let mut args = serde_json::Map::new();
        args.insert(field.to_string(), bad_val.clone());
        let err = validate_batch_plan(
            &BatchOperationPlan {
                project_path: None,
                dry_run: true,
                stop_on_error: true,
                steps: vec![BatchStepSpec {
                    label: None,
                    tool: "qa_array_types".to_string(),
                    arguments: Value::Object(args),
                }],
            },
            &synthetic_tools,
        )
        .unwrap_err_or_else(|v| panic!("expected error for {field}={bad_val}, got {v:?}"));
        assert!(
            err.to_string().contains(expected_fragment),
            "expected '{expected_fragment}' in: {err}"
        );
    }

    // 実カタログの minItems / maxItems（upsert_clip_keyframe.bezier は 4 要素固定）
    for bad_bezier in [json!([0.1, 0.2, 0.3]), json!([0.1, 0.2, 0.3, 0.4, 0.5])] {
        let err = validate_batch_plan(
            &BatchOperationPlan {
                project_path: Some("/tmp/shared.sht".to_string()),
                dry_run: true,
                stop_on_error: true,
                steps: vec![BatchStepSpec {
                    label: None,
                    tool: "upsert_clip_keyframe".to_string(),
                    arguments: json!({
                        "track_id": "v1",
                        "clip_id": "c1",
                        "id": "kf_1",
                        "property": "zoom",
                        "time_ms": 0,
                        "value": 1.0,
                        "easing": "cubic_bezier",
                        "bezier": bad_bezier
                    }),
                }],
            },
            &tools,
        )
        .expect_err("bezier with != 4 items must fail minItems/maxItems validation");
        assert!(
            err.to_string().contains("bezier"),
            "expected bezier in error: {err}"
        );
    }
    validate_batch_plan(
        &BatchOperationPlan {
            project_path: Some("/tmp/shared.sht".to_string()),
            dry_run: true,
            stop_on_error: true,
            steps: vec![BatchStepSpec {
                label: None,
                tool: "upsert_clip_keyframe".to_string(),
                arguments: json!({
                    "track_id": "v1",
                    "clip_id": "c1",
                    "id": "kf_1",
                    "property": "zoom",
                    "time_ms": 0,
                    "value": 1.0,
                    "easing": "cubic_bezier",
                    "bezier": [0.25, 0.1, 0.25, 1.0]
                }),
            }],
        },
        &tools,
    )
    .expect("exact 4-item bezier must pass");

    // 1.3 数値上下限（minimum / maximum）検証
    for (tool, args, field) in [
        (
            "add_shape_layer",
            json!({ "name": "S", "width_px": 0 }),
            "width_px",
        ),
        (
            "add_shape_layer",
            json!({ "name": "S", "width_px": 16385 }),
            "width_px",
        ),
        (
            "export_video",
            json!({ "output_path": "/tmp/out.mp4", "crf": 52 }),
            "crf",
        ),
        (
            "export_video",
            json!({ "output_path": "/tmp/out.mp4", "loudness_target_lufs": -4.5 }),
            "loudness_target_lufs",
        ),
        (
            "export_video",
            json!({ "output_path": "/tmp/out.mp4", "loudness_target_lufs": -71.0 }),
            "loudness_target_lufs",
        ),
    ] {
        let err = validate_batch_plan(
            &BatchOperationPlan {
                project_path: Some("/tmp/shared.sht".to_string()),
                dry_run: true,
                stop_on_error: true,
                steps: vec![BatchStepSpec {
                    label: None,
                    tool: tool.to_string(),
                    arguments: args,
                }],
            },
            &tools,
        )
        .unwrap_err_or_else(|_| panic!("{tool}.{field} out-of-range must fail"));
        assert!(
            err.to_string().contains(field),
            "expected '{field}' in out-of-range error: {err}"
        );
    }
    // 境界値ちょうど（width_px: 1 / 16384, crf: 0 / 51, loudness_target_lufs: -70 / -5）は通過
    validate_batch_plan(
        &BatchOperationPlan {
            project_path: Some("/tmp/shared.sht".to_string()),
            dry_run: true,
            stop_on_error: true,
            steps: vec![
                BatchStepSpec {
                    label: None,
                    tool: "add_shape_layer".to_string(),
                    arguments: json!({ "name": "Min", "width_px": 1, "height_px": 16384 }),
                },
                BatchStepSpec {
                    label: None,
                    tool: "export_video".to_string(),
                    arguments: json!({ "output_path": "/tmp/a.mp4", "crf": 0, "loudness_target_lufs": -70.0 }),
                },
                BatchStepSpec {
                    label: None,
                    tool: "export_video".to_string(),
                    arguments: json!({ "output_path": "/tmp/b.mp4", "crf": 51, "loudness_target_lufs": -5.0 }),
                },
            ],
        },
        &tools,
    )
    .expect("exact minimum/maximum boundary values must pass");

    // 1.4 エンベロープ段階での MAX_BATCH_STEPS 即時拒否
    let steps_65: Vec<Value> = (0..=MAX_BATCH_STEPS)
        .map(|i| json!({ "tool": "inspect_project", "label": format!("s{i}"), "arguments": {} }))
        .collect();
    let env_err = validate_batch_edit_envelope(&json!({
        "project_path": "/tmp/shared.sht",
        "steps": steps_65
    }))
    .expect_err("65 steps must fail right at envelope validation");
    assert!(
        env_err.to_string().contains(&format!(
            "maximum allowed steps ({MAX_BATCH_STEPS}): got {}",
            MAX_BATCH_STEPS + 1
        )),
        "unexpected envelope max-steps message: {env_err}"
    );
    let steps_64: Vec<Value> = (0..MAX_BATCH_STEPS)
        .map(|i| json!({ "tool": "inspect_project", "label": format!("s{i}"), "arguments": {} }))
        .collect();
    validate_batch_edit_envelope(&json!({
        "project_path": "/tmp/shared.sht",
        "steps": steps_64
    }))
    .expect("exact MAX_BATCH_STEPS (64) must pass envelope validation");

    // 1.5 回帰ガード: 空白付きメタツール拒否・atomic rollback・日本語/絵文字切り詰め
    for meta in [
        " batch_edit ",
        " call_tool ",
        " search_tools ",
        " describe_tool ",
    ] {
        let err = validate_batch_plan(
            &BatchOperationPlan {
                project_path: Some("/tmp/shared.sht".to_string()),
                dry_run: true,
                stop_on_error: true,
                steps: vec![BatchStepSpec {
                    label: None,
                    tool: meta.to_string(),
                    arguments: json!({}),
                }],
            },
            &tools,
        )
        .expect_err("padded meta/batch tool must be rejected");
        assert!(matches!(err, AgentBridgeError::InvalidRequest(_)));
    }

    let mut state = vec![10, 20];
    let ops = [1, 2, 3];
    let outcome = execute_atomic_batch(&mut state, &ops, |s, idx, v| {
        if idx == 2 {
            Err("boom")
        } else {
            s.push(*v);
            Ok(*v)
        }
    });
    assert!(!outcome.committed);
    assert_eq!(state, vec![10, 20]);
    assert_eq!(outcome.failure.as_ref().unwrap().rolled_back_steps, 2);

    let long_jp = format!("/tmp/{}🎬.png", "あいうえお".repeat(45));
    let compact = summarize_step_result(
        0,
        Some("書き出し"),
        "export_image",
        &json!({ "output_path": long_jp }),
    );
    assert!(compact.summary.chars().count() <= 160);
    assert!(compact.summary.ends_with("..."));
}

trait UnwrapErrOrElse<T, E> {
    fn unwrap_err_or_else(self, f: impl FnOnce(T) -> E) -> E;
}

impl<T, E> UnwrapErrOrElse<T, E> for Result<T, E> {
    fn unwrap_err_or_else(self, f: impl FnOnce(T) -> E) -> E {
        match self {
            Ok(v) => f(v),
            Err(e) => e,
        }
    }
}

/// シナリオ 2: 編集レシピ（editing_recipes.rs）のカタログ整合性と分類キー境界（回帰ガード）
#[test]
fn scenario_901_editing_recipes_integrity_and_parse_key_edges() {
    let tools = default_mcp_tools();
    let tool_names: HashSet<&str> = tools.iter().map(|t| t.name.as_str()).collect();
    let layout = TimelineSequence::default_studio_layout("proj".to_string(), 1080, 1920, 30);
    let default_track_ids: HashSet<&str> = layout.tracks.iter().map(|t| t.id.as_str()).collect();

    let recipes = build_editing_recipes();
    assert_eq!(recipes.len(), 5);
    let mut seen_ids = HashSet::new();

    for recipe in &recipes {
        assert!(
            seen_ids.insert(recipe.id.as_str()),
            "duplicate recipe id: {}",
            recipe.id
        );
        assert!(!recipe.title.trim().is_empty());
        assert!(!recipe.summary.trim().is_empty());
        assert!(recipe.recommended_canvas.width > 0);
        assert!(recipe.recommended_canvas.height > 0);
        assert!(recipe.recommended_canvas.fps > 0);
        assert!(!recipe.tips.is_empty());

        let steps: Vec<BatchStepSpec> = recipe
            .steps
            .iter()
            .map(|s| {
                assert!(!s.purpose.trim().is_empty());
                assert!(
                    tool_names.contains(s.tool.as_str()),
                    "unknown tool: {}",
                    s.tool
                );
                if let Some(track_id) = s.sample_arguments.get("track_id").and_then(Value::as_str) {
                    assert!(
                        default_track_ids.contains(track_id),
                        "recipe '{}' uses non-default track_id '{track_id}'",
                        recipe.id
                    );
                }
                BatchStepSpec {
                    label: Some(s.purpose.clone()),
                    tool: s.tool.clone(),
                    arguments: s.sample_arguments.clone(),
                }
            })
            .collect();

        validate_batch_plan(
            &BatchOperationPlan {
                project_path: None,
                dry_run: true,
                stop_on_error: true,
                steps,
            },
            &tools,
        )
        .unwrap_or_else(|err| {
            panic!(
                "recipe '{}' failed strict batch validation: {err}",
                recipe.id
            )
        });
    }

    assert_eq!(
        EditingRecipeCategory::parse_key(" Photo "),
        Some(EditingRecipeCategory::Photo)
    );
    assert_eq!(
        EditingRecipeCategory::parse_key("TIMELINE"),
        Some(EditingRecipeCategory::Timeline)
    );
    assert_eq!(
        EditingRecipeCategory::parse_key("Audio"),
        Some(EditingRecipeCategory::Audio)
    );
    assert_eq!(
        EditingRecipeCategory::parse_key(" subtitle\n"),
        Some(EditingRecipeCategory::Subtitle)
    );
    for invalid in ["", "   ", "写真", "subtitles", "🎬"] {
        assert_eq!(
            EditingRecipeCategory::parse_key(invalid),
            None,
            "expected None for {invalid:?}"
        );
    }
}

/// シナリオ 3: 書き出し前点検（preflight.rs）の速度換算丸め・空白一致・不正音声・整列順・重複文字
#[test]
fn scenario_901_preflight_speed_rounding_trim_audio_sorting_and_glyph_dedup() {
    // 3.1a: speed = 2.0 -> 利用可能ソース尺 8000ms ではなく最大クリップ尺 4000ms を案内する
    let mut fast_clip = PreflightClip::new("clip_fast", "Fast", "/tmp/src.mp4", 0, 5_000);
    fast_clip.source_in_ms = 2_000;
    fast_clip.speed = 2.0;
    let fast_proj = minimal_video_project(
        fast_clip.clone(),
        vec![PreflightMediaAsset {
            id: "a_src".to_string(),
            name: "src.mp4".to_string(),
            path: "/tmp/src.mp4".to_string(),
            duration_ms: Some(10_000),
        }],
    );
    let fast_rep = run_preflight(&fast_proj, |_| true);
    let fast_issue = fast_rep
        .issues
        .iter()
        .find(|i| i.code == PreflightIssueCode::TrimExceedsSource)
        .expect("must report TrimExceedsSource");
    let suggested_fast = extract_suggested_max_duration_ms(&fast_issue.suggestion_ja)
        .expect("suggestion must specify max duration_ms");
    assert_eq!(
        suggested_fast, 4_000,
        "at speed=2.0 with 8000ms available, max duration_ms must be 4000ms, got: {}",
        fast_issue.suggestion_ja
    );
    // 案内値を再投入して TrimExceedsSource が消えること
    fast_clip.duration_ms = suggested_fast;
    let fast_fixed = run_preflight(
        &minimal_video_project(fast_clip, fast_proj.media_pool.clone()),
        |_| true,
    );
    assert!(!fast_fixed.has_code(PreflightIssueCode::TrimExceedsSource));

    // 3.1b: IEEE-754 丸め誤差ケース（77ms / 0.14 = 550.0 だが ceil(550 * 0.14) = 78 > 77 -> 上限 549ms）
    let mut ieee_clip = PreflightClip::new("clip_ieee", "IEEE", "/tmp/short.mp4", 0, 600);
    ieee_clip.speed = 0.14;
    let ieee_pool = vec![PreflightMediaAsset {
        id: "a_short".to_string(),
        name: "short.mp4".to_string(),
        path: "/tmp/short.mp4".to_string(),
        duration_ms: Some(77),
    }];
    let ieee_rep = run_preflight(
        &minimal_video_project(ieee_clip.clone(), ieee_pool.clone()),
        |_| true,
    );
    let ieee_issue = ieee_rep
        .issues
        .iter()
        .find(|i| i.code == PreflightIssueCode::TrimExceedsSource)
        .expect("must report TrimExceedsSource for 600 * 0.14 > 77");
    let suggested_ieee = extract_suggested_max_duration_ms(&ieee_issue.suggestion_ja)
        .expect("suggestion must specify max duration_ms");
    assert!(
        suggested_ieee <= 549,
        "IEEE-754 safe max duration_ms must be <= 549, got {suggested_ieee}: {}",
        ieee_issue.suggestion_ja
    );
    ieee_clip.duration_ms = suggested_ieee;
    let ieee_fixed = run_preflight(&minimal_video_project(ieee_clip, ieee_pool), |_| true);
    assert!(
        !ieee_fixed.has_code(PreflightIssueCode::TrimExceedsSource),
        "re-running preflight with suggested {suggested_ieee}ms must clear TrimExceedsSource: {:?}",
        ieee_fixed.issues
    );

    // 3.1c: source_in_ms >= source_duration_ms（残尺 0ms）で「0ms 以下」を案内しないこと
    let mut past_end_clip = PreflightClip::new("clip_past", "PastEnd", "/tmp/s.mp4", 0, 1_000);
    past_end_clip.source_in_ms = 5_000;
    let past_end_rep = run_preflight(
        &minimal_video_project(
            past_end_clip,
            vec![PreflightMediaAsset {
                id: "a_s".to_string(),
                name: "s.mp4".to_string(),
                path: "/tmp/s.mp4".to_string(),
                duration_ms: Some(5_000),
            }],
        ),
        |_| true,
    );
    let past_issue = past_end_rep
        .issues
        .iter()
        .find(|i| i.code == PreflightIssueCode::TrimExceedsSource)
        .expect("must report TrimExceedsSource");
    assert!(
        !past_issue.suggestion_ja.contains("0ms 以下"),
        "must not suggest impossible 0ms duration: {}",
        past_issue.suggestion_ja
    );
    assert!(past_issue.suggestion_ja.contains("source_in_ms"));

    // 3.1d: u32::MAX / 極大有限 speed でもパニックせずエラー報告
    let mut max_clip = PreflightClip::new("clip_max", "Max", "/tmp/m.mp4", u32::MAX, 10);
    max_clip.source_in_ms = u32::MAX;
    max_clip.speed = f64::MAX;
    let max_rep = run_preflight(
        &minimal_video_project(
            max_clip,
            vec![PreflightMediaAsset {
                id: "a_m".to_string(),
                name: "m.mp4".to_string(),
                path: "/tmp/m.mp4".to_string(),
                duration_ms: Some(u32::MAX),
            }],
        ),
        |_| true,
    );
    assert!(max_rep.has_code(PreflightIssueCode::InvalidTimeRange));

    // 3.2: パス前後空白不一致でも TrimExceedsSource 検出＋重複時は短い尺を採用
    let trim_ws_clip = PreflightClip::new("clip_ws", "Whitespace", "  /tmp/ws.mp4  ", 0, 8_000);
    let ws_rep = run_preflight(
        &minimal_video_project(
            trim_ws_clip,
            vec![
                PreflightMediaAsset {
                    id: "a_ws_long".to_string(),
                    name: "ws.mp4".to_string(),
                    path: "/tmp/ws.mp4".to_string(),
                    duration_ms: Some(12_000),
                },
                PreflightMediaAsset {
                    id: "a_ws_short".to_string(),
                    name: "ws.mp4".to_string(),
                    path: " /tmp/ws.mp4".to_string(),
                    duration_ms: Some(5_000),
                },
            ],
        ),
        |p| p == "/tmp/ws.mp4",
    );
    assert!(!ws_rep.has_code(PreflightIssueCode::MissingAsset));
    assert!(
        ws_rep.has_code(PreflightIssueCode::TrimExceedsSource),
        "trimmed path lookup and min duplicate duration must catch TrimExceedsSource"
    );

    // 3.3: 不正音声（NaN / 0 / -1 / ±Inf / overflow）は「音声あり」と誤判定せず、誤説明も出さない
    for bad_speed in [f64::NAN, 0.0, -1.0, f64::INFINITY, f64::NEG_INFINITY] {
        let mut bad_audio = PreflightClip::new("a_bad", "BadAudio", "/tmp/a.wav", 0, 3_000);
        bad_audio.speed = bad_speed;
        let proj = PreflightProject {
            id: "proj_audio".to_string(),
            name: "Audio".to_string(),
            canvas_width: 1920,
            canvas_height: 1080,
            media_pool: Vec::new(),
            layers: Vec::new(),
            tracks: vec![PreflightTrack {
                id: "a1".to_string(),
                name: "BGM".to_string(),
                kind: PreflightTrackKind::AudioBgm,
                muted: false,
                solo: false,
                visible: true,
                volume_db: 0.0,
                clips: vec![bad_audio],
                subtitle_cues: Vec::new(),
            }],
        };
        let rep = run_preflight(&proj, |_| true);
        let no_audio = rep
            .issues
            .iter()
            .find(|i| i.code == PreflightIssueCode::NoAudibleAudio)
            .unwrap_or_else(|| panic!("bad audio speed={bad_speed} must trigger NoAudibleAudio"));
        assert!(
            no_audio.message_ja.contains("時間範囲") || no_audio.message_ja.contains("再生速度"),
            "invalid-only audio message must mention invalid time range/speed, got: {}",
            no_audio.message_ja
        );
    }

    let overflow_audio =
        PreflightClip::new("a_ovf", "OverflowAudio", "/tmp/a.wav", u32::MAX - 1, 10);
    let ovf_proj = PreflightProject {
        id: "proj_ovf".to_string(),
        name: "Overflow".to_string(),
        canvas_width: 1920,
        canvas_height: 1080,
        media_pool: Vec::new(),
        layers: Vec::new(),
        tracks: vec![PreflightTrack {
            id: "a1".to_string(),
            name: "BGM".to_string(),
            kind: PreflightTrackKind::AudioBgm,
            muted: false,
            solo: false,
            visible: true,
            volume_db: 0.0,
            clips: vec![overflow_audio],
            subtitle_cues: Vec::new(),
        }],
    };
    assert!(run_preflight(&ovf_proj, |_| true).has_code(PreflightIssueCode::NoAudibleAudio));

    // 3.4: 重大度順（Error が常に Warning より先・相対順序保持）を from_issues と run_preflight 双方で確認
    let direct = PreflightReport::from_issues(vec![
        PreflightIssue {
            severity: PreflightSeverity::Warning,
            code: PreflightIssueCode::InvisibleClip,
            target_id: "w1".to_string(),
            message_ja: "warn 1".to_string(),
            suggestion_ja: "s".to_string(),
            font_resolution: None,
        },
        PreflightIssue {
            severity: PreflightSeverity::Error,
            code: PreflightIssueCode::InvalidTimeRange,
            target_id: "e1".to_string(),
            message_ja: "err 1".to_string(),
            suggestion_ja: "s".to_string(),
            font_resolution: None,
        },
        PreflightIssue {
            severity: PreflightSeverity::Warning,
            code: PreflightIssueCode::NoAudibleAudio,
            target_id: "w2".to_string(),
            message_ja: "warn 2".to_string(),
            suggestion_ja: "s".to_string(),
            font_resolution: None,
        },
        PreflightIssue {
            severity: PreflightSeverity::Error,
            code: PreflightIssueCode::MissingAsset,
            target_id: "e2".to_string(),
            message_ja: "err 2".to_string(),
            suggestion_ja: "s".to_string(),
            font_resolution: None,
        },
    ]);
    let ids: Vec<&str> = direct.issues.iter().map(|i| i.target_id.as_str()).collect();
    assert_eq!(ids, vec!["e1", "e2", "w1", "w2"]);

    let mut warn_first_clip = PreflightClip::new("c_warn", "WarnFirst", "/tmp/ok.mp4", 0, 1_000);
    warn_first_clip.opacity = 0.0;
    let err_second_clip = PreflightClip::new("c_err", "ErrSecond", "/tmp/ok.mp4", 1_000, 0);
    let mix_proj = PreflightProject {
        id: "proj_order".to_string(),
        name: "Order".to_string(),
        canvas_width: 1920,
        canvas_height: 1080,
        media_pool: Vec::new(),
        layers: Vec::new(),
        tracks: vec![PreflightTrack {
            id: "v1".to_string(),
            name: "V1".to_string(),
            kind: PreflightTrackKind::Video,
            muted: false,
            solo: false,
            visible: true,
            volume_db: 0.0,
            clips: vec![warn_first_clip, err_second_clip],
            subtitle_cues: Vec::new(),
        }],
    };
    let mix_rep = run_preflight(&mix_proj, |_| true);
    assert_eq!(
        mix_rep.issues.first().unwrap().severity,
        PreflightSeverity::Error
    );
    let seen_warning = mix_rep
        .issues
        .iter()
        .position(|i| i.severity == PreflightSeverity::Warning)
        .unwrap();
    assert!(mix_rep.issues[seen_warning..]
        .iter()
        .all(|i| i.severity == PreflightSeverity::Warning));

    // 3.5: 非連続重複＋ユニーク 18 種（合計 25 要素）の重複排除（レイヤー・字幕双方）
    let mut glyphs: Vec<char> = ('A'..='R').collect(); // 18 unique chars
    glyphs.insert(2, 'A');
    glyphs.insert(5, 'B');
    glyphs.insert(10, 'C');
    glyphs.push('A');
    glyphs.push('D');
    glyphs.push('E');
    glyphs.push('R');
    assert_eq!(glyphs.len(), 25);

    let font_check = PreflightFontCheck {
        requested_family: "TestFont".to_string(),
        resolved_family: "Sans".to_string(),
        fell_back: false,
        missing_glyphs: glyphs,
    };
    let glyph_proj = PreflightProject {
        id: "proj_glyph".to_string(),
        name: "Glyph".to_string(),
        canvas_width: 1920,
        canvas_height: 1080,
        media_pool: Vec::new(),
        layers: vec![PreflightLayer {
            id: "layer_txt".to_string(),
            name: "Text".to_string(),
            visible: true,
            opacity: 1.0,
            source_path: None,
            font_check: Some(font_check.clone()),
        }],
        tracks: vec![PreflightTrack {
            id: "sub_1".to_string(),
            name: "Sub".to_string(),
            kind: PreflightTrackKind::Subtitle,
            muted: false,
            solo: false,
            visible: true,
            volume_db: 0.0,
            clips: Vec::new(),
            subtitle_cues: vec![PreflightSubtitleCue {
                id: "cue_txt".to_string(),
                start_ms: 0,
                end_ms: 1_000,
                text: "test".to_string(),
                font_check: Some(font_check),
            }],
        }],
    };
    let glyph_rep = run_preflight(&glyph_proj, |_| true);
    for target in ["layer_txt", "cue_txt"] {
        let issue = glyph_rep
            .issues
            .iter()
            .find(|i| i.code == PreflightIssueCode::MissingGlyphs && i.target_id == target)
            .expect("missing glyphs issue must exist");
        assert_eq!(
            issue.message_ja.matches("A (U+0041)").count(),
            1,
            "{target} must deduplicate 'A': {}",
            issue.message_ja
        );
        assert!(
            issue.message_ja.contains("ほか 2 文字"),
            "{target} with 18 unique glyphs must report 'ほか 2 文字': {}",
            issue.message_ja
        );
    }
}

/// シナリオ 4: エラー案内（error_hints.rs）の非有限境界防御・数値整形精度・UTF-8安全性
#[test]
fn scenario_901_error_hints_non_finite_bounds_precision_and_utf8() {
    // 4.1 非有限境界でパニックせず、実行不能な推奨補正値（NaN / inf / -inf）を出さないこと
    for (min, max) in [
        (f64::NAN, 10.0),
        (0.0, f64::NAN),
        (f64::NEG_INFINITY, f64::INFINITY),
        (0.0, f64::INFINITY),
        (f64::NEG_INFINITY, 0.0),
    ] {
        let hint = format_out_of_range_hint("speed", 5.0, min, max, None);
        assert!(
            hint.contains("speed"),
            "hint must contain field name: {hint}"
        );
        assert!(
            !hint.contains("推奨補正値: NaN")
                && !hint.contains("推奨補正値: inf")
                && !hint.contains("推奨補正値: -inf"),
            "non-finite bound must not emit invalid clamp recommendation: {hint}"
        );
    }

    // 逆順境界は引き続き昇順整列してクランプ推奨値を返す
    let rev = format_out_of_range_hint("opacity", 2.0, 1.0, 0.0, None);
    assert!(
        rev.contains("[0, 1]") && rev.contains("推奨補正値: 1"),
        "rev={rev}"
    );

    // 4.2 マイナスゼロ・正負極小非ゼロ値・極大値・通常小数
    let neg_zero_hint = format_out_of_range_hint("pan_x", -0.0, -0.0, 1.0, None);
    assert!(
        !neg_zero_hint.contains("-0"),
        "must normalize -0.0 to 0: {neg_zero_hint}"
    );

    let tiny_pos = format_out_of_range_hint("eps", 1e-6, 1e-5, 1.0, None);
    assert!(
        tiny_pos.contains('e') && !tiny_pos.contains("値 0 "),
        "tiny positive value must preserve non-zero scientific representation: {tiny_pos}"
    );
    let tiny_neg = format_out_of_range_hint("eps", -1e-6, 0.0, 1.0, None);
    assert!(
        tiny_neg.contains("-1e-6") || tiny_neg.contains("-1.0"),
        "tiny negative value must not collapse to -0/0: {tiny_neg}"
    );
    assert!(!tiny_neg.contains("-0 "), "must not emit '-0': {tiny_neg}");

    let huge = format_out_of_range_hint("big", 1e16, 0.0, 100.0, None);
    assert!(
        huge.contains('e'),
        "huge value 1e16 must use readable scientific format: {huge}"
    );

    let normal = format_out_of_range_hint("gain", -0.25, 0.0, 1.0, None);
    assert!(normal.contains("-0.25") && normal.contains("[0, 1]") && normal.contains("0"));

    // 4.3 回帰ガード: 多バイト・絵文字・空・長文
    assert_eq!(levenshtein_distance("🎬編集", "🎬編"), 1);
    let long_jp = "テスト入力".repeat(60);
    let _ = suggest_candidates(&long_jp, &["v1", "クリップA", "🎬"], 3);
    let _ = format_missing_id_hint("トラック", "", &["v1", "a1"], 3);
    let _ = format_unknown_parameter_hint("tool 'x'", "🎬未知", &["alpha", "beta"]);
}

/// シナリオ 5: MCP JSON-RPC 2.0 通信（mcp_protocol.rs）の厳密準拠
#[test]
fn scenario_901_mcp_protocol_strict_jsonrpc_conformance() {
    // 5.1 jsonrpc: "2.0" 必須検証
    for bad in [
        r#"{"id":1,"method":"ping"}"#,
        r#"{"jsonrpc":"1.0","id":1,"method":"ping"}"#,
        r#"{"jsonrpc":2.0,"id":1,"method":"ping"}"#,
        r#"{"jsonrpc":null,"id":1,"method":"ping"}"#,
    ] {
        let err = parse_mcp_message(bad).unwrap_err();
        assert_eq!(err["error"]["code"], -32600, "bad={bad}, err={err}");
        assert_eq!(err["id"], 1, "valid id must be echoed for {bad}");
    }

    // 5.2 id 型制限と複合違反時の id: null 優先
    for bad_id in [
        r#"{"jsonrpc":"2.0","id":true,"method":"ping"}"#,
        r#"{"jsonrpc":"2.0","id":false,"method":"ping"}"#,
        r#"{"jsonrpc":"2.0","id":[1],"method":"ping"}"#,
        r#"{"jsonrpc":"2.0","id":{"a":1},"method":"ping"}"#,
        r#"{"jsonrpc":"1.0","id":[1],"method":"ping"}"#,
        r#"{"id":true}"#,
    ] {
        let err = parse_mcp_message(bad_id).unwrap_err();
        assert_eq!(err["error"]["code"], -32600, "bad_id={bad_id}, err={err}");
        assert_eq!(
            err["id"],
            Value::Null,
            "invalid id must never be echoed (even with other violations): {bad_id}, err={err}"
        );
    }

    // 5.3 空・空白のみ method の拒否
    for bad_method in [
        r#"{"jsonrpc":"2.0","id":3,"method":""}"#,
        r#"{"jsonrpc":"2.0","id":3,"method":"   "}"#,
    ] {
        let err = parse_mcp_message(bad_method).unwrap_err();
        assert_eq!(err["error"]["code"], -32600, "bad_method={bad_method}");
        assert_eq!(err["id"], 3);
    }

    // 5.4 非構造化 params の拒否
    for bad_params in [
        r#"{"jsonrpc":"2.0","id":4,"method":"ping","params":"oops"}"#,
        r#"{"jsonrpc":"2.0","id":4,"method":"ping","params":42}"#,
        r#"{"jsonrpc":"2.0","id":4,"method":"ping","params":true}"#,
        r#"{"jsonrpc":"2.0","id":4,"method":"ping","params":null}"#,
    ] {
        let err = parse_mcp_message(bad_params).unwrap_err();
        assert_eq!(
            err["error"]["code"], -32600,
            "bad_params={bad_params}, err={err}"
        );
        assert_eq!(err["id"], 4);
    }

    // 5.5 壊れた入力・BOM・200 段ネスト・未エスケープ制御文字は -32700、配列は -32600
    let deep = format!("{}{}", "{".repeat(200), "}".repeat(200));
    let bom = "\u{feff}{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}";
    let raw_ctrl = "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"pi\x07ng\"}";
    for parse_err_input in ["", "{broken", bom, deep.as_str(), raw_ctrl] {
        let err = parse_mcp_message(parse_err_input).unwrap_err();
        assert_eq!(
            err["error"]["code"], -32700,
            "input={parse_err_input:?}, err={err}"
        );
    }
    let arr_err = parse_mcp_message("[]").unwrap_err();
    assert_eq!(arr_err["error"]["code"], -32600);

    // エスケープ制御文字・日本語・絵文字入り tools/call は正常解析
    let escaped = r#"{"jsonrpc":"2.0","id":"req-🎬","method":"tools/call","params":{"name":"inspect_project","arguments":{"project_path":"/tmp/作品\u0007.sht"}}}"#;
    let parsed = parse_mcp_message(escaped).expect("valid escaped unicode/ctrl tools/call");
    assert_eq!(parsed.id, Some(json!("req-🎬")));
    assert!(
        matches!(parsed.kind, McpRequestKind::ToolsCall { name, .. } if name == "inspect_project")
    );

    // 5.6 正常なプロトコル往復（null id と 欠落 id の区別維持）
    let null_id = parse_mcp_message(r#"{"jsonrpc":"2.0","id":null,"method":"ping"}"#).unwrap();
    assert_eq!(null_id.id, Some(Value::Null));
    let notif =
        parse_mcp_message(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#).unwrap();
    assert_eq!(notif.id, None);
    assert_eq!(notif.kind, McpRequestKind::InitializedNotification);
    let init =
        parse_mcp_message(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#).unwrap();
    assert_eq!(init.kind, McpRequestKind::Initialize);
    let list = parse_mcp_message(r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#).unwrap();
    assert_eq!(list.kind, McpRequestKind::ToolsList);
}
