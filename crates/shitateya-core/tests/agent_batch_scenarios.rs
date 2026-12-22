use std::collections::HashSet;
use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::agent_bridge::application::flows::McpDispatchFlow;
use shitateya_core::features::agent_bridge::application::ports::McpToolExecutorPort;
use shitateya_core::features::agent_bridge::domain::{
    build_editing_recipes, default_mcp_tools, validate_batch_plan, AgentBridgeError,
    BatchOperationPlan, BatchStepSpec, EditingRecipeCategory, MAX_BATCH_STEPS,
};
use shitateya_core::features::project::domain::{CanvasSpec, LayerKind};
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, TimelineClip,
};

#[test]
fn scenario_batch_plan_validation_success_and_error_cases() {
    let tools = default_mcp_tools();

    // 1. Valid multi-step plan with shared project_path inheritance and dry_run enabled
    let valid_plan = BatchOperationPlan {
        project_path: Some("/tmp/reel_batch.sht".to_string()),
        dry_run: true,
        stop_on_error: true,
        steps: vec![
            BatchStepSpec {
                label: Some("Init 9:16 project".to_string()),
                tool: "create_project".to_string(),
                arguments: json!({
                    "name": "Batch Short Reel",
                    "width": 1080,
                    "height": 1920,
                    "fps": 30
                }),
            },
            BatchStepSpec {
                label: Some("Probe media".to_string()),
                tool: "add_media_assets".to_string(),
                arguments: json!({
                    "paths": ["/tmp/scene_a.mp4", "/tmp/bgm.wav"]
                }),
            },
            BatchStepSpec {
                label: Some("Add explicit-path export".to_string()),
                tool: "export_video".to_string(),
                arguments: json!({
                    "project_path": "/tmp/custom_override.sht",
                    "output_path": "/tmp/out.mp4",
                    "mix_preset": "music_only"
                }),
            },
        ],
    };

    let validated = validate_batch_plan(&valid_plan, &tools).expect("valid batch plan passes");
    assert!(validated.dry_run);
    assert_eq!(validated.step_count, 3);
    assert_eq!(
        validated.steps[0].arguments["project_path"],
        "/tmp/reel_batch.sht"
    );
    assert_eq!(
        validated.steps[1].arguments["project_path"],
        "/tmp/reel_batch.sht"
    );
    assert_eq!(
        validated.steps[2].arguments["project_path"],
        "/tmp/custom_override.sht"
    );
    assert_eq!(
        validated.steps[0].label.as_deref(),
        Some("Init 9:16 project")
    );

    // 2. Error: empty plan
    let empty_plan = BatchOperationPlan {
        project_path: Some("/tmp/empty.sht".to_string()),
        dry_run: false,
        stop_on_error: true,
        steps: Vec::new(),
    };
    let empty_err = validate_batch_plan(&empty_plan, &tools).expect_err("empty plan must fail");
    assert!(matches!(empty_err, AgentBridgeError::InvalidRequest(_)));
    assert!(empty_err.to_string().contains("at least one step"));

    // 3. Error: exceeds MAX_BATCH_STEPS
    let oversized_steps = (0..=MAX_BATCH_STEPS)
        .map(|i| BatchStepSpec {
            label: Some(format!("step_{i}")),
            tool: "inspect_project".to_string(),
            arguments: json!({}),
        })
        .collect();
    let oversized_plan = BatchOperationPlan {
        project_path: Some("/tmp/huge.sht".to_string()),
        dry_run: true,
        stop_on_error: true,
        steps: oversized_steps,
    };
    let max_err =
        validate_batch_plan(&oversized_plan, &tools).expect_err("oversized plan must fail");
    assert!(matches!(max_err, AgentBridgeError::InvalidRequest(_)));
    assert!(max_err.to_string().contains("maximum allowed steps"));

    // 4. Error: unknown tool
    let unknown_tool_plan = BatchOperationPlan {
        project_path: Some("/tmp/unknown.sht".to_string()),
        dry_run: false,
        stop_on_error: true,
        steps: vec![BatchStepSpec {
            label: None,
            tool: "nonexistent_magic_filter".to_string(),
            arguments: json!({}),
        }],
    };
    let unknown_err =
        validate_batch_plan(&unknown_tool_plan, &tools).expect_err("unknown tool must fail");
    assert!(matches!(unknown_err, AgentBridgeError::InvalidRequest(_)));
    assert!(unknown_err.to_string().contains("nonexistent_magic_filter"));

    // 5. Error: nested batch_edit recursion is rejected
    let nested_plan = BatchOperationPlan {
        project_path: Some("/tmp/nested.sht".to_string()),
        dry_run: false,
        stop_on_error: true,
        steps: vec![BatchStepSpec {
            label: None,
            tool: "batch_edit".to_string(),
            arguments: json!({ "steps": [] }),
        }],
    };
    let nested_err =
        validate_batch_plan(&nested_plan, &tools).expect_err("nested batch_edit must fail");
    assert!(matches!(nested_err, AgentBridgeError::InvalidRequest(_)));
    assert!(nested_err.to_string().contains("nested 'batch_edit'"));

    // 6. Error: missing required arguments (name absent on create_project, project_path absent on inspect_project, duration_ms absent on add_timeline_clip)
    let missing_args_plan = BatchOperationPlan {
        project_path: None,
        dry_run: false,
        stop_on_error: true,
        steps: vec![
            BatchStepSpec {
                label: None,
                tool: "create_project".to_string(),
                arguments: json!({ "width": 1080 }),
            },
            BatchStepSpec {
                label: None,
                tool: "inspect_project".to_string(),
                arguments: json!({}),
            },
            BatchStepSpec {
                label: None,
                tool: "add_timeline_clip".to_string(),
                arguments: json!({
                    "project_path": "/tmp/ok.sht",
                    "track_id": "v1",
                    "id": "clip_1",
                    "name": "Missing Duration",
                    "source_path": "/tmp/a.mp4"
                }),
            },
        ],
    };
    let missing_err = validate_batch_plan(&missing_args_plan, &tools)
        .expect_err("missing required arguments must fail");
    let missing_msg = missing_err.to_string();
    assert!(missing_msg.contains("project_path"));
    assert!(missing_msg.contains("name"));
    assert!(missing_msg.contains("duration_ms"));

    // 7. Error: invalid enum value caught during dry-run validation
    let bad_enum_plan = BatchOperationPlan {
        project_path: Some("/tmp/enum.sht".to_string()),
        dry_run: true,
        stop_on_error: true,
        steps: vec![BatchStepSpec {
            label: None,
            tool: "set_audio_mix_preset".to_string(),
            arguments: json!({ "preset": "karaoke_mode" }),
        }],
    };
    let enum_err = validate_batch_plan(&bad_enum_plan, &tools).expect_err("invalid enum must fail");
    assert!(enum_err.to_string().contains("karaoke_mode"));
}

#[test]
fn scenario_editing_recipes_cover_all_five_workflows_and_match_mcp_tools() {
    let tools = default_mcp_tools();
    let tool_names: HashSet<&str> = tools.iter().map(|t| t.name.as_str()).collect();

    // Both new orchestration tools must be registered alongside the existing 45 tools
    assert!(
        tools.len() >= 47,
        "expected at least 47 MCP tools, got {}",
        tools.len()
    );
    assert!(tool_names.contains("batch_edit"));
    assert!(tool_names.contains("get_editing_recipes"));

    let recipes = build_editing_recipes();
    assert_eq!(recipes.len(), 5, "must expose exactly 5 canonical recipes");

    let expected_ids = [
        "photo_composite_and_psd",
        "vertical_short_video_and_pip",
        "photo_collage_ken_burns",
        "multitrack_audio_ducking_and_variants",
        "styled_japanese_subtitles",
    ];
    let actual_ids: Vec<&str> = recipes.iter().map(|r| r.id.as_str()).collect();
    assert_eq!(actual_ids, expected_ids);

    // Every category must be represented across the 5 recipes
    let categories: HashSet<EditingRecipeCategory> = recipes.iter().map(|r| r.category).collect();
    assert!(categories.contains(&EditingRecipeCategory::Photo));
    assert!(categories.contains(&EditingRecipeCategory::Timeline));
    assert!(categories.contains(&EditingRecipeCategory::Audio));
    assert!(categories.contains(&EditingRecipeCategory::Subtitle));

    // Every single tool referenced by every recipe must exist in default_mcp_tools(),
    // AND every recipe must pass validate_batch_plan end-to-end as a dry-run batch plan!
    for recipe in &recipes {
        assert!(
            !recipe.steps.is_empty(),
            "recipe '{}' must contain steps",
            recipe.id
        );
        assert!(
            !recipe.tips.is_empty(),
            "recipe '{}' should include agent tips",
            recipe.id
        );

        let batch_steps: Vec<BatchStepSpec> = recipe
            .steps
            .iter()
            .enumerate()
            .map(|(idx, step)| {
                assert_eq!(
                    step.order as usize,
                    idx + 1,
                    "recipe '{}' step order must be sequential",
                    recipe.id
                );
                assert!(
                    tool_names.contains(step.tool.as_str()),
                    "recipe '{}' references unknown MCP tool '{}'",
                    recipe.id,
                    step.tool
                );
                BatchStepSpec {
                    label: Some(step.purpose.clone()),
                    tool: step.tool.clone(),
                    arguments: step.sample_arguments.clone(),
                }
            })
            .collect();

        let recipe_plan = BatchOperationPlan {
            project_path: None,
            dry_run: true,
            stop_on_error: true,
            steps: batch_steps,
        };
        let validated = validate_batch_plan(&recipe_plan, &tools).unwrap_or_else(|err| {
            panic!(
                "recipe '{}' failed batch schema validation: {err}",
                recipe.id
            )
        });
        assert_eq!(validated.step_count, recipe.steps.len());
    }
}

struct CountingBatchTestExecutor<'a> {
    app: &'a ShitateyaApp,
    calls: AtomicUsize,
}

impl<'a> CountingBatchTestExecutor<'a> {
    fn new(app: &'a ShitateyaApp) -> Self {
        Self {
            app,
            calls: AtomicUsize::new(0),
        }
    }

    fn call_count(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }

    fn save_bundle(&self, project_id: &str, project_path: &str) -> Result<Value, AgentBridgeError> {
        let snap = self
            .app
            .save_project_to_path(project_id, project_path)
            .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
        let tl = self
            .app
            .get_timeline(project_id)
            .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
        Ok(json!({
            "project_path": snap.file_path.unwrap_or_else(|| project_path.to_string()),
            "project_id": snap.document.id,
            "revision": snap.document.revision,
            "layer_count": snap.document.layers.len(),
            "total_duration_ms": tl.total_duration_ms(),
        }))
    }
}

impl McpToolExecutorPort for CountingBatchTestExecutor<'_> {
    fn execute_tool(&self, tool_name: &str, args: &Value) -> Result<Value, AgentBridgeError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let path = args["project_path"]
            .as_str()
            .ok_or_else(|| AgentBridgeError::InvalidRequest("Missing project_path".to_string()))?;

        match tool_name {
            "create_project" => {
                let name = args["name"].as_str().unwrap_or("Untitled").to_string();
                let created = self
                    .app
                    .create_project(
                        name,
                        CanvasSpec {
                            width: args["width"].as_u64().unwrap_or(1080) as u32,
                            height: args["height"].as_u64().unwrap_or(1920) as u32,
                            fps: args["fps"].as_u64().unwrap_or(30) as u32,
                            background_hex: "#18191c".to_string(),
                        },
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.save_bundle(&created.document.id, path)
            }
            "add_layer" => {
                let snap = self
                    .app
                    .open_project_from_path(path, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                let name = args["name"].as_str().unwrap_or("Layer").to_string();
                self.app
                    .add_layer(
                        &snap.document.id,
                        name,
                        LayerKind::Image,
                        args["source_path"].as_str().map(str::to_string),
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.save_bundle(&snap.document.id, path)
            }
            "add_timeline_clip" => {
                let snap = self
                    .app
                    .open_project_from_path(path, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                let track_id = args["track_id"].as_str().unwrap_or("v1");
                self.app
                    .add_timeline_clip(
                        &snap.document.id,
                        track_id,
                        TimelineClip {
                            id: args["id"].as_str().unwrap_or("clip_1").to_string(),
                            name: args["name"].as_str().unwrap_or("Clip").to_string(),
                            source_path: args["source_path"]
                                .as_str()
                                .unwrap_or("/tmp/clip.mp4")
                                .to_string(),
                            start_ms: args["start_ms"].as_u64().unwrap_or(0) as u32,
                            duration_ms: args["duration_ms"].as_u64().unwrap_or(3000) as u32,
                            source_in_ms: 0,
                            transform: ClipTransform::default(),
                            adjustment: ClipColorAdjustment::default(),
                            transition_in: None,
                            keyframes: Vec::new(),
                            effects: Vec::new(),
                            volume_db: 0.0,
                            audio_gain_db: 0.0,
                            fade_in_ms: 0,
                            fade_out_ms: 0,
                            muted: false,
                            fit_mode: None,
                            start_frame: None,
                            duration_frames: None,
                            source_in_frame: None,
                        },
                        ClipPlacementMode::Append,
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.save_bundle(&snap.document.id, path)
            }
            "set_audio_mix_preset" => {
                let snap = self
                    .app
                    .open_project_from_path(path, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                let preset = match args["preset"].as_str().unwrap_or("full_mix") {
                    "music_only" => AudioMixPreset::MusicOnly,
                    "voice_only" => AudioMixPreset::VoiceOnly,
                    _ => AudioMixPreset::FullMix,
                };
                self.app
                    .set_audio_mix_preset(&snap.document.id, preset, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.save_bundle(&snap.document.id, path)
            }
            other => Err(AgentBridgeError::InvalidRequest(format!(
                "Unhandled test tool: {other}"
            ))),
        }
    }
}

#[test]
fn scenario_mcp_dispatch_get_editing_recipes_and_batch_edit_end_to_end() {
    let project_path = std::env::temp_dir().join(format!(
        "shitateya_agent_batch_e2e_{}.sht",
        std::process::id()
    ));
    let _ = fs::remove_file(&project_path);
    let path_str = project_path.to_string_lossy().to_string();

    let app = ShitateyaApp::new();
    let executor = CountingBatchTestExecutor::new(&app);
    let flow = McpDispatchFlow::new("shitateya", "0.0.2", &executor);

    // 1. Agent connects and discovers both get_editing_recipes and batch_edit via tools/list
    let listed = flow
        .handle_json_line(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#)
        .expect("tools/list responds");
    let listed_names: Vec<&str> = listed["result"]["tools"]
        .as_array()
        .expect("tools array")
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(listed_names.contains(&"batch_edit"));
    assert!(listed_names.contains(&"get_editing_recipes"));

    // 2. Agent fetches all 5 recipes, then filters by category and recipe_id
    let all_recipes_resp = flow
        .handle_json_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "get_editing_recipes", "arguments": {} }
            })
            .to_string(),
        )
        .expect("get_editing_recipes responds");
    assert_eq!(all_recipes_resp["result"]["isError"], false);
    assert_eq!(
        all_recipes_resp["result"]["structuredContent"]["recipe_count"],
        5
    );

    let subtitle_recipe_resp = flow
        .handle_json_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "get_editing_recipes",
                    "arguments": { "category": "subtitle" }
                }
            })
            .to_string(),
        )
        .expect("filtered recipe responds");
    assert_eq!(subtitle_recipe_resp["result"]["isError"], false);
    assert_eq!(
        subtitle_recipe_resp["result"]["structuredContent"]["recipe_count"],
        1
    );
    assert_eq!(
        subtitle_recipe_resp["result"]["structuredContent"]["recipes"][0]["id"],
        "styled_japanese_subtitles"
    );

    // 3. Dry-run batch_edit validates without invoking the underlying executor
    let dry_run_resp = flow
        .handle_json_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "batch_edit",
                    "arguments": {
                        "project_path": path_str,
                        "dry_run": true,
                        "steps": [
                            { "label": "create", "tool": "create_project", "arguments": { "name": "Dry Run Check" } },
                            { "label": "clip", "tool": "add_timeline_clip", "arguments": { "track_id": "v1", "id": "c1", "name": "Intro", "source_path": "/tmp/intro.mp4", "duration_ms": 4000 } }
                        ]
                    }
                }
            })
            .to_string(),
        )
        .expect("dry_run batch_edit responds");
    assert_eq!(dry_run_resp["result"]["isError"], false);
    assert_eq!(dry_run_resp["result"]["structuredContent"]["dry_run"], true);
    assert_eq!(dry_run_resp["result"]["structuredContent"]["step_count"], 2);
    assert_eq!(
        executor.call_count(),
        0,
        "dry_run must not execute any tool"
    );

    // 4. Invalid batch_edit (2nd step missing required arg) fails pre-validation with 0 side effects
    let invalid_batch_resp = flow
        .handle_json_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": "batch_edit",
                    "arguments": {
                        "project_path": path_str,
                        "steps": [
                            { "tool": "create_project", "arguments": { "name": "Should Not Run" } },
                            { "tool": "add_timeline_clip", "arguments": { "track_id": "v1", "id": "broken" } }
                        ]
                    }
                }
            })
            .to_string(),
        )
        .expect("invalid batch_edit responds");
    assert_eq!(invalid_batch_resp["result"]["isError"], true);
    assert_eq!(
        executor.call_count(),
        0,
        "pre-validation failure must execute zero steps"
    );

    // 5. Real multi-step batch_edit executes all 4 steps in a single MCP call and persists .sht
    let exec_resp = flow
        .handle_json_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": {
                    "name": "batch_edit",
                    "arguments": {
                        "project_path": path_str,
                        "steps": [
                            {
                                "label": "Create 9:16 project",
                                "tool": "create_project",
                                "arguments": { "name": "One-Shot Batch Reel", "width": 1080, "height": 1920, "fps": 30 }
                            },
                            {
                                "label": "Add cover photo layer",
                                "tool": "add_layer",
                                "arguments": { "name": "Cover Still", "source_path": "/tmp/cover.png" }
                            },
                            {
                                "label": "Append intro video clip",
                                "tool": "add_timeline_clip",
                                "arguments": {
                                    "track_id": "v1",
                                    "id": "c_intro",
                                    "name": "Intro Scene",
                                    "source_path": "/tmp/intro.mp4",
                                    "start_ms": 0,
                                    "duration_ms": 4500
                                }
                            },
                            {
                                "label": "Switch to music_only preset",
                                "tool": "set_audio_mix_preset",
                                "arguments": { "preset": "music_only" }
                            }
                        ]
                    }
                }
            })
            .to_string(),
        )
        .expect("batch_edit executes");
    assert_eq!(
        exec_resp["result"]["isError"], false,
        "unexpected batch error: {exec_resp}"
    );
    let content = &exec_resp["result"]["structuredContent"];
    assert_eq!(content["executed_count"], 4);
    assert_eq!(content["succeeded_count"], 4);
    assert_eq!(content["failed_count"], 0);
    assert_eq!(executor.call_count(), 4);

    // 6. Reload persisted .sht in a fresh ShitateyaApp to verify GUI live handoff consistency
    let gui_app = ShitateyaApp::new();
    let reloaded = gui_app
        .open_project_from_path(&path_str, "gui")
        .expect("fresh app opens batch-created .sht");
    assert_eq!(reloaded.document.name, "One-Shot Batch Reel");
    assert_eq!(reloaded.document.layers.len(), 1);
    assert_eq!(reloaded.document.layers[0].name, "Cover Still");

    let timeline = gui_app
        .get_timeline(&reloaded.document.id)
        .expect("timeline hydrated from .sht");
    assert_eq!(timeline.active_mix_preset, AudioMixPreset::MusicOnly);
    assert_eq!(timeline.total_duration_ms(), 4_500);

    let _ = fs::remove_file(&project_path);
}
