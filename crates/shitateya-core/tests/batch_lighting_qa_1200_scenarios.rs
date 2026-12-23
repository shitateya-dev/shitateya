use serde_json::{json, Value};
use shitateya_core::features::agent_bridge::domain::{
    default_mcp_tools, execute_atomic_batch, format_batch_step_entry, summarize_step_result,
    validate_batch_edit_envelope, validate_batch_plan, AgentBridgeError, BatchOperationPlan,
    BatchResponseMode, BatchStepSpec, McpToolDescriptor,
};
use shitateya_core::features::scene3d::domain::{
    evaluate_studio_rim_and_fill, sample_studio_environment, sample_studio_environment_irradiance,
    AlphaMode, Camera3D, Mat4, ObjectShadowFootprint, PreparedGroundShadow, StudioEnvPreset, Vec3,
};

fn fnv1a_init() -> u64 {
    0xcbf2_9ce4_8422_2325
}

fn fnv1a_update(hash: &mut u64, bytes: &[u8]) {
    for &b in bytes {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
}

fn fnv1a_f32(hash: &mut u64, v: f32) {
    fnv1a_update(hash, &v.to_bits().to_le_bytes());
}

fn fnv1a_vec3(hash: &mut u64, v: Vec3) {
    fnv1a_f32(hash, v.x);
    fnv1a_f32(hash, v.y);
    fnv1a_f32(hash, v.z);
}

fn assert_no_disallowed_chars(label: &str, text: &str) {
    for ch in text.chars() {
        assert!(
            !ch.is_control() && !matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}'),
            "{label} に禁止文字 U+{:04X} が素通しされています: {text:?}",
            ch as u32
        );
    }
}

fn assert_positive_zero_finite_nonneg_vec3(label: &str, v: Vec3) {
    let neg_zero_bits = (-0.0_f32).to_bits();
    for (axis, c) in [("x", v.x), ("y", v.y), ("z", v.z)] {
        assert!(
            c.is_finite() && c >= 0.0,
            "{label}.{axis} が非有限または負です: {c}"
        );
        assert_ne!(
            c.to_bits(),
            neg_zero_bits,
            "{label}.{axis} に -0.0 が残っています"
        );
    }
}

fn assert_positive_zero_f32(label: &str, v: f32) {
    assert!(v.is_finite(), "{label} が非有限です: {v}");
    assert_ne!(
        v.to_bits(),
        (-0.0_f32).to_bits(),
        "{label} に -0.0 が残っています"
    );
}

fn compute_batch_baseline_hash(tools: &[McpToolDescriptor]) -> (u64, String) {
    let plan = BatchOperationPlan {
        project_path: Some("/tmp/baseline_1200.sht".to_string()),
        dry_run: true,
        stop_on_error: true,
        steps: vec![
            BatchStepSpec {
                label: Some("プロジェクト作成".to_string()),
                tool: "create_project".to_string(),
                arguments: json!({
                    "name": "Baseline 1200",
                    "width": 1920,
                    "height": 1080,
                    "fps": 30
                }),
            },
            BatchStepSpec {
                label: Some("素材登録".to_string()),
                tool: "add_media_assets".to_string(),
                arguments: json!({
                    "paths": ["/tmp/hero.png", "/tmp/bgm.wav"]
                }),
            },
            BatchStepSpec {
                label: Some("テロップ追加".to_string()),
                tool: "add_text_layer".to_string(),
                arguments: json!({
                    "name": "Title",
                    "text": "1行目\n2行目",
                    "font_size": 64.0
                }),
            },
            BatchStepSpec {
                label: Some("書き出し".to_string()),
                tool: "export_video".to_string(),
                arguments: json!({
                    "output_path": "/tmp/baseline_1200.mp4",
                    "crf": 20,
                    "loudness_target_lufs": -14.0
                }),
            },
        ],
    };

    let validated = validate_batch_plan(&plan, tools).expect("baseline batch plan must pass");
    let compact = format_batch_step_entry(
        BatchResponseMode::Compact,
        2,
        Some("テロップ追加"),
        "add_text_layer",
        &json!({
            "revision": 7,
            "layer_count": 3,
            "output_path": "/tmp/baseline_1200.mp4"
        }),
    );
    let mut state_ok = vec![1_u32, 2];
    let ok_outcome = execute_atomic_batch(&mut state_ok, &[3, 4], |s, _i, v| {
        s.push(*v);
        Ok::<u32, &str>(*v * 10)
    });
    let mut state_err = vec![1_u32, 2];
    let err_outcome = execute_atomic_batch(&mut state_err, &[3, 4], |s, i, v| {
        if i == 1 {
            Err("boom")
        } else {
            s.push(*v);
            Ok(*v)
        }
    });

    let serialized = serde_json::to_string(&json!({
        "validated": validated,
        "compact": compact,
        "ok_outcome": ok_outcome,
        "state_ok": state_ok,
        "err_outcome": err_outcome,
        "state_err": state_err,
    }))
    .expect("baseline JSON serialization");

    let mut hash = fnv1a_init();
    fnv1a_update(&mut hash, serialized.as_bytes());
    (hash, serialized)
}

fn compute_studio_lighting_baseline_hash() -> (u64, f32) {
    let presets = [
        StudioEnvPreset::None,
        StudioEnvPreset::StudioSoftbox,
        StudioEnvPreset::WarmSunset,
        StudioEnvPreset::CyberNeon,
        StudioEnvPreset::NaturalDaylight,
    ];
    let dirs = [
        Vec3::new(0.0, 1.0, 0.0),
        Vec3::new(0.6, 0.3, 0.74),
        Vec3::new(-0.7, -0.2, 0.68),
        Vec3::new(0.25, 0.55, -0.79),
    ];
    let roughnesses = [0.04_f32, 0.25, 0.65, 1.0];
    let mut hash = fnv1a_init();
    let mut active_energy = 0.0_f32;

    for preset in presets {
        for dir in dirs {
            for r in roughnesses {
                let env = sample_studio_environment(preset, dir, r);
                fnv1a_vec3(&mut hash, env);
                if preset != StudioEnvPreset::None {
                    active_energy += env.length();
                }
            }
            let irr = sample_studio_environment_irradiance(preset, dir);
            fnv1a_vec3(&mut hash, irr);
            let rim = evaluate_studio_rim_and_fill(preset, dir, 0.25, 0.85);
            fnv1a_vec3(&mut hash, rim);
        }
    }
    (hash, active_energy)
}

fn compute_ground_shadow_baseline_hash() -> (u64, f32) {
    let cam = Camera3D {
        position: Vec3::new(0.0, 3.0, 6.0),
        target: Vec3::ZERO,
        up: Vec3::UNIT_Y,
        fov_y_deg: 45.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    };
    let vp = cam.projection_matrix(1.0).mul_mat4(cam.view_matrix());
    let fps = [
        ObjectShadowFootprint {
            min: Vec3::new(-1.0, 0.0, -1.0),
            max: Vec3::new(1.0, 1.5, 1.0),
        },
        ObjectShadowFootprint {
            min: Vec3::new(1.2, 0.2, -0.5),
            max: Vec3::new(2.0, 1.0, 0.6),
        },
    ];
    let sh = PreparedGroundShadow::build(
        &fps,
        Vec3::new(-0.3, -1.0, -0.4),
        0.72,
        0.45,
        &cam,
        vp,
        64,
        64,
    )
    .expect("baseline ground shadow must build");

    let mut hash = fnv1a_init();
    let mut sum_alpha = 0.0_f32;
    for y in (4..64).step_by(8) {
        for x in (4..64).step_by(8) {
            let a = sh.sample_shadow_alpha(x as f32 + 0.5, y as f32 + 0.5);
            fnv1a_f32(&mut hash, a);
            sum_alpha += a;
        }
    }
    (hash, sum_alpha)
}

/// シナリオ 1: 一括編集計画の文字列衛生・#901 互換・過剰拒否防止・エラーサニタイズ・1 行サマリー
#[test]
fn s1_batch_plan_string_hygiene_error_sanitization_and_multiline_allow() {
    let tools = default_mcp_tools();

    // 1.1 BatchResponseMode::parse_key
    for ok in ["full", "compact", " FULL ", " Compact "] {
        assert!(
            BatchResponseMode::parse_key(ok).is_some(),
            "正当な response_mode が拒否されました: {ok:?}"
        );
    }
    for bad in [
        "",
        "   ",
        "\u{feff}full",
        "full\u{feff}",
        "compact\n",
        "\tcompact",
        "compact\r",
        "full\0",
        "full\x1b",
        "full\x7f",
        "full\u{2028}",
        "\u{2029}compact",
        "\u{00a0}full",
        "\u{3000}compact",
    ] {
        assert_eq!(
            BatchResponseMode::parse_key(bad),
            None,
            "parse_key は不正キーを拒否すべき: {bad:?}"
        );
        let env_err = validate_batch_edit_envelope(&json!({
            "response_mode": bad,
            "steps": [{ "tool": "inspect_project", "arguments": { "project_path": "/tmp/a.sht" } }]
        }))
        .expect_err("envelope must reject bad response_mode");
        assert_no_disallowed_chars("response_mode error", &env_err.to_string());
    }

    // 1.2 envelope / plan / step 識別子の禁止文字拒否と #901 互換
    for bad_path in [
        "",
        "   ",
        "\u{feff}",
        "\u{00a0}",
        "\u{3000}",
        "\u{feff}/tmp/a.sht",
        "/tmp/a.sht\n",
        "/tmp/\0a.sht",
        "/tmp/a\u{2028}.sht",
        "/tmp/a\u{2029}.sht",
        "/tmp/a\x7f.sht",
        "\u{3000}/tmp/a.sht",
    ] {
        let env_err = validate_batch_edit_envelope(&json!({
            "project_path": bad_path,
            "steps": [{ "tool": "inspect_project", "arguments": {} }]
        }))
        .expect_err(&format!("envelope must reject project_path={bad_path:?}"));
        assert_no_disallowed_chars("envelope project_path error", &env_err.to_string());

        let plan_err = validate_batch_plan(
            &BatchOperationPlan {
                project_path: Some(bad_path.to_string()),
                dry_run: true,
                stop_on_error: true,
                steps: vec![BatchStepSpec {
                    label: None,
                    tool: "inspect_project".to_string(),
                    arguments: json!({}),
                }],
            },
            &tools,
        )
        .expect_err(&format!("plan must reject project_path={bad_path:?}"));
        assert_no_disallowed_chars("plan project_path error", &plan_err.to_string());
    }

    // トップレベル project_path の前後 ASCII スペースは trim 受理
    let trimmed_ok = validate_batch_plan(
        &BatchOperationPlan {
            project_path: Some("  /tmp/trimmed.sht  ".to_string()),
            dry_run: true,
            stop_on_error: true,
            steps: vec![BatchStepSpec {
                label: Some("   ".to_string()),
                tool: "inspect_project".to_string(),
                arguments: json!({}),
            }],
        },
        &tools,
    )
    .expect("ASCII-padded top-level project_path and ASCII-blank label must pass");
    assert_eq!(trimmed_ok.project_path.as_deref(), Some("/tmp/trimmed.sht"));
    assert_eq!(trimmed_ok.steps[0].label, None);

    // #901 互換: shared_project_path 時のステップ側 "" / "   " 継承維持、禁止文字・非ASCII空白は拒否
    for inherit_arg in [
        json!({}),
        json!({ "project_path": null }),
        json!({ "project_path": "" }),
        json!({ "project_path": "   " }),
    ] {
        let valid = validate_batch_plan(
            &BatchOperationPlan {
                project_path: Some("/tmp/shared.sht".to_string()),
                dry_run: true,
                stop_on_error: true,
                steps: vec![BatchStepSpec {
                    label: None,
                    tool: "inspect_project".to_string(),
                    arguments: inherit_arg,
                }],
            },
            &tools,
        )
        .expect("#901 inheritance must remain valid");
        assert_eq!(valid.steps[0].arguments["project_path"], "/tmp/shared.sht");
    }
    for bad_step_path in [
        "\u{feff}",
        "\u{00a0}",
        "\u{3000}",
        "/tmp/a\n.sht",
        "/tmp/a\0.sht",
        "/tmp/a\u{2028}.sht",
        "/tmp/a\u{2029}.sht",
        "/tmp/a\u{feff}.sht",
    ] {
        let err = validate_batch_plan(
            &BatchOperationPlan {
                project_path: Some("/tmp/shared.sht".to_string()),
                dry_run: true,
                stop_on_error: true,
                steps: vec![BatchStepSpec {
                    label: None,
                    tool: "inspect_project".to_string(),
                    arguments: json!({ "project_path": bad_step_path }),
                }],
            },
            &tools,
        )
        .expect_err(&format!(
            "step project_path={bad_step_path:?} must NOT silently inherit"
        ));
        assert_no_disallowed_chars("step project_path error", &err.to_string());
    }

    // step.tool と step.label の禁止文字・非 ASCII 空白拒否
    for bad_tool in [
        "inspect_project\n",
        "\u{feff}inspect_project",
        "\u{3000}inspect_project",
        "inspect\0_project",
        "inspect_project\u{2028}",
    ] {
        let env_err = validate_batch_edit_envelope(&json!({
            "steps": [{ "tool": bad_tool, "arguments": {} }]
        }))
        .expect_err(&format!("envelope must reject bad tool={bad_tool:?}"));
        assert_no_disallowed_chars("envelope tool error", &env_err.to_string());

        let plan_err = validate_batch_plan(
            &BatchOperationPlan {
                project_path: Some("/tmp/a.sht".to_string()),
                dry_run: true,
                stop_on_error: true,
                steps: vec![BatchStepSpec {
                    label: None,
                    tool: bad_tool.to_string(),
                    arguments: json!({}),
                }],
            },
            &tools,
        )
        .expect_err(&format!("plan must reject bad tool={bad_tool:?}"));
        assert_no_disallowed_chars("plan tool error", &plan_err.to_string());
    }
    for bad_label in [
        "\u{feff}",
        "step\n1",
        "step\t1",
        "a\0b",
        "a\u{2028}b",
        "a\u{2029}b",
        "a\x7fb",
    ] {
        let env_err = validate_batch_edit_envelope(&json!({
            "steps": [{ "tool": "inspect_project", "label": bad_label, "arguments": {} }]
        }))
        .expect_err(&format!("envelope must reject bad label={bad_label:?}"));
        assert_no_disallowed_chars("envelope label error", &env_err.to_string());

        let plan_err = validate_batch_plan(
            &BatchOperationPlan {
                project_path: Some("/tmp/a.sht".to_string()),
                dry_run: true,
                stop_on_error: true,
                steps: vec![BatchStepSpec {
                    label: Some(bad_label.to_string()),
                    tool: "inspect_project".to_string(),
                    arguments: json!({}),
                }],
            },
            &tools,
        )
        .expect_err(&format!("plan must reject bad label={bad_label:?}"));
        assert_no_disallowed_chars("plan label error", &plan_err.to_string());
    }

    // 長大・制御文字入りの不明キー / 不明ツール名のエラープレビュー衛生（80 文字上限）
    let long_bad_key = format!(
        "k_{}\n\u{2028}\u{feff}\x7f{}",
        "x".repeat(120),
        "y".repeat(120)
    );
    let unknown_key_err = validate_batch_edit_envelope(&json!({
        long_bad_key: true,
        "steps": [{ "tool": "inspect_project", "arguments": {} }]
    }))
    .expect_err("unknown key must fail");
    let uk_msg = unknown_key_err.to_string();
    assert_no_disallowed_chars("unknown key error", &uk_msg);
    assert!(
        uk_msg.contains('…'),
        "long unknown key preview must be truncated to 80 chars: {uk_msg}"
    );
    assert!(
        !uk_msg.contains(&"x".repeat(100)),
        "long unknown key must not echo raw 100+ chars: {uk_msg}"
    );

    let long_bad_tool = format!("t_{}\u{2028}\u{feff}{}", "a".repeat(120), "b".repeat(120));
    let unknown_tool_err = validate_batch_plan(
        &BatchOperationPlan {
            project_path: Some("/tmp/a.sht".to_string()),
            dry_run: true,
            stop_on_error: true,
            steps: vec![BatchStepSpec {
                label: None,
                tool: long_bad_tool,
                arguments: json!({}),
            }],
        },
        &tools,
    )
    .expect_err("unknown long tool must fail");
    let ut_msg = unknown_tool_err.to_string();
    assert_no_disallowed_chars("unknown tool error", &ut_msg);
    assert!(
        ut_msg.contains('…'),
        "long unknown tool preview must be truncated: {ut_msg}"
    );

    // 81〜128 文字（MAX_ERROR_PREVIEW_CHARS 超）の通常入力でも 80 文字上限で打ち切られること
    let mid_len_mode = "m".repeat(100);
    let mid_mode_err = validate_batch_edit_envelope(&json!({
        "response_mode": mid_len_mode,
        "steps": [{ "tool": "inspect_project", "arguments": {} }]
    }))
    .expect_err("100-char response_mode must fail");
    let mid_mode_msg = mid_mode_err.to_string();
    assert!(
        mid_mode_msg.contains('…'),
        "100-char mode must truncate: {mid_mode_msg}"
    );
    assert!(
        !mid_mode_msg.contains(&mid_len_mode),
        "100-char mode must not echo raw: {mid_mode_msg}"
    );

    let mid_len_key = "k".repeat(100);
    let mid_key_err = validate_batch_edit_envelope(&json!({
        mid_len_key.clone(): true,
        "steps": [{ "tool": "inspect_project", "arguments": {} }]
    }))
    .expect_err("100-char unknown key must fail");
    let mid_key_msg = mid_key_err.to_string();
    assert!(
        mid_key_msg.contains('…'),
        "100-char key must truncate: {mid_key_msg}"
    );
    assert!(
        !mid_key_msg.contains(&mid_len_key),
        "100-char key must not echo raw: {mid_key_msg}"
    );

    // ステップ側不明パラメータ: 通常タイポの候補/一覧保持 + 長大/制御文字キー衛生
    let typo_err = validate_batch_plan(
        &BatchOperationPlan {
            project_path: Some("/tmp/a.sht".to_string()),
            dry_run: true,
            stop_on_error: true,
            steps: vec![BatchStepSpec {
                label: None,
                tool: "add_timeline_clip".to_string(),
                arguments: json!({
                    "track_id": "v1",
                    "id": "c1",
                    "name": "Clip",
                    "source_path": "/tmp/a.mp4",
                    "duration_m": 1000
                }),
            }],
        },
        &tools,
    )
    .expect_err("step typo key must fail");
    let typo_msg = typo_err.to_string();
    assert!(
        typo_msg.contains("did you mean: duration_ms")
            && typo_msg.contains("accepted parameters: ["),
        "short step typo must preserve full suggestion and accepted parameters list: {typo_msg}"
    );
    let step_long_bad_key = format!("s_{}\u{2028}\u{feff}{}", "z".repeat(90), "w".repeat(30));
    let step_bad_key_err = validate_batch_plan(
        &BatchOperationPlan {
            project_path: Some("/tmp/a.sht".to_string()),
            dry_run: true,
            stop_on_error: true,
            steps: vec![BatchStepSpec {
                label: None,
                tool: "inspect_project".to_string(),
                arguments: json!({ step_long_bad_key: 1 }),
            }],
        },
        &tools,
    )
    .expect_err("step long bad key must fail");
    let sbk_msg = step_bad_key_err.to_string();
    assert_no_disallowed_chars("step bad key error", &sbk_msg);
    assert!(
        sbk_msg.contains('…'),
        "step long key must truncate: {sbk_msg}"
    );
    assert!(
        sbk_msg.contains("accepted parameters: [project_path]"),
        "accepted list preserved: {sbk_msg}"
    );

    // ステップ側 project_path の前後非 ASCII 空白拒否（トップレベルと一貫）
    let step_outer_ws_err = validate_batch_plan(
        &BatchOperationPlan {
            project_path: Some("/tmp/shared.sht".to_string()),
            dry_run: true,
            stop_on_error: true,
            steps: vec![BatchStepSpec {
                label: None,
                tool: "inspect_project".to_string(),
                arguments: json!({ "project_path": "\u{3000}/tmp/override.sht" }),
            }],
        },
        &tools,
    )
    .expect_err("step project_path with outer non-ASCII whitespace must fail");
    assert_no_disallowed_chars("step outer ws error", &step_outer_ws_err.to_string());

    // 同一ツールの連続・同名ラベルは過剰拒否しない
    validate_batch_plan(
        &BatchOperationPlan {
            project_path: Some("/tmp/a.sht".to_string()),
            dry_run: true,
            stop_on_error: true,
            steps: vec![
                BatchStepSpec {
                    label: Some("同じ名前".to_string()),
                    tool: "inspect_project".to_string(),
                    arguments: json!({}),
                },
                BatchStepSpec {
                    label: Some("同じ名前".to_string()),
                    tool: "inspect_project".to_string(),
                    arguments: json!({}),
                },
            ],
        },
        &tools,
    )
    .expect("repeated tool and duplicate label must stay valid");

    // 1.3 単一行文字列・配列要素・curve 特例・複数行 13 フィールド非過剰拒否
    let array_err = validate_batch_plan(
        &BatchOperationPlan {
            project_path: Some("/tmp/a.sht".to_string()),
            dry_run: true,
            stop_on_error: true,
            steps: vec![BatchStepSpec {
                label: None,
                tool: "add_media_assets".to_string(),
                arguments: json!({ "paths": ["/tmp/ok.png", "\u{feff}"] }),
            }],
        },
        &tools,
    )
    .expect_err("items.type=string must reject BOM-only element");
    assert!(
        array_err.to_string().contains("paths[1]"),
        "expected paths[1] in error: {array_err}"
    );
    assert_no_disallowed_chars("array item error", &array_err.to_string());

    // 複数行テキスト（text, script, prompt, srt 等）の正当な \n / \r / \t は過剰拒否しない
    validate_batch_plan(
        &BatchOperationPlan {
            project_path: Some("/tmp/a.sht".to_string()),
            dry_run: true,
            stop_on_error: true,
            steps: vec![BatchStepSpec {
                label: None,
                tool: "add_text_layer".to_string(),
                arguments: json!({
                    "name": "Subtitle",
                    "text": "1行目\r\n\t2行目\n3行目",
                    "outline_color_hex": null
                }),
            }],
        },
        &tools,
    )
    .expect("multiline text with \\r\\n\\t and null clear field must pass");

    // 同じ複数行フィールドでも \0 / \x1b / \x7f / U+2028 / U+2029 / U+FEFF は拒否
    for bad_text in [
        "a\0b",
        "a\x1bb",
        "a\x7fb",
        "a\u{2028}b",
        "a\u{2029}b",
        "a\u{feff}b",
        "\u{feff}",
    ] {
        let err = validate_batch_plan(
            &BatchOperationPlan {
                project_path: Some("/tmp/a.sht".to_string()),
                dry_run: true,
                stop_on_error: true,
                steps: vec![BatchStepSpec {
                    label: None,
                    tool: "add_text_layer".to_string(),
                    arguments: json!({
                        "name": "Subtitle",
                        "text": bad_text
                    }),
                }],
            },
            &tools,
        )
        .expect_err(&format!("multiline text must reject {bad_text:?}"));
        assert_no_disallowed_chars("multiline text error", &err.to_string());
    }

    // curve 文字列特例（type: object だが string 許容）の衛生チェック
    let synthetic_curve_tools = vec![McpToolDescriptor {
        name: "qa_curve_tool".to_string(),
        description: "curve hygiene check".to_string(),
        input_schema: json!({
            "type": "object",
            "properties": {
                "curve": { "type": "object" }
            }
        }),
    }];
    validate_batch_plan(
        &BatchOperationPlan {
            project_path: None,
            dry_run: true,
            stop_on_error: true,
            steps: vec![BatchStepSpec {
                label: None,
                tool: "qa_curve_tool".to_string(),
                arguments: json!({ "curve": "smooth" }),
            }],
        },
        &synthetic_curve_tools,
    )
    .expect("valid curve preset string must pass");
    for bad_curve in [
        "",
        "   ",
        "\u{feff}",
        "smooth\n",
        "sm\0ooth",
        "smooth\u{2028}",
    ] {
        let err = validate_batch_plan(
            &BatchOperationPlan {
                project_path: None,
                dry_run: true,
                stop_on_error: true,
                steps: vec![BatchStepSpec {
                    label: None,
                    tool: "qa_curve_tool".to_string(),
                    arguments: json!({ "curve": bad_curve }),
                }],
            },
            &synthetic_curve_tools,
        )
        .expect_err(&format!("curve string must reject {bad_curve:?}"));
        assert_no_disallowed_chars("curve error", &err.to_string());
    }

    // 1.4 summarize_step_result の 1 行コンパクト不変条件
    let compact = summarize_step_result(
        0,
        Some("ラベル\n改行\t\u{2028}\u{feff}\x7f"),
        "export\n_image\u{2029}",
        &json!({
            "output_path": "/tmp/out\nline2\u{2028}\u{feff}\0.mp4"
        }),
    );
    assert_no_disallowed_chars("compact.summary", &compact.summary);
    assert_no_disallowed_chars("compact.tool", &compact.tool);
    if let Some(lbl) = &compact.label {
        assert_no_disallowed_chars("compact.label", lbl);
    }
    assert!(compact.summary.chars().count() <= 160);

    let blank_bom_label =
        summarize_step_result(1, Some("\u{feff}   \n\t"), "inspect_project", &json!({}));
    assert_eq!(blank_bom_label.label, None);

    let compact_id = summarize_step_result(
        2,
        None,
        "inspect_project",
        &json!({ "project_id": format!("proj\n\u{2028}\u{feff}\x7f{}", "a".repeat(200)) }),
    );
    assert_no_disallowed_chars("compact id summary", &compact_id.summary);
    assert!(compact_id.summary.chars().count() <= 160);
    assert!(compact_id.summary.ends_with("..."));
}

/// シナリオ 2: 巨大整数の厳密比較・整数値エラー表示・-0.0 正規化・固定ベースライン一致
#[test]
fn s2_batch_plan_huge_integers_negative_zero_and_baseline_parity() {
    let tools = default_mcp_tools();

    // 2.1 巨大整数の minimum / maximum 厳密比較（整数 JSON / 小数 JSON 境界・i64 負整数）
    let synthetic_num_tools = vec![McpToolDescriptor {
        name: "qa_numeric_bounds".to_string(),
        description: "Numeric precision check".to_string(),
        input_schema: json!({
            "type": "object",
            "properties": {
                "max_int": { "type": "integer", "minimum": 0, "maximum": 9007199254740992_u64 },
                "max_flt": { "type": "integer", "minimum": 0.0, "maximum": 9007199254740992.0 },
                "min_int": { "type": "integer", "minimum": 9007199254740993_u64 },
                "neg_num": { "type": "number", "minimum": -9007199254740992_i64 },
                "neg_int": { "type": "integer", "minimum": 0 },
                "nan_min": { "type": "number", "minimum": f64::NAN },
                "inf_max": { "type": "number", "maximum": f64::INFINITY },
                "broken_range": { "type": "number", "minimum": 10.0, "maximum": 5.0 },
                "count": { "type": "integer", "minimum": 0 },
                "gain": { "type": "number" },
                "nested": { "type": "object" },
                "arr": { "type": "array" }
            }
        }),
    }];

    for (field, val, expected_str) in [
        ("max_int", json!(9007199254740993_u64), "9007199254740993"),
        ("max_int", json!(u64::MAX), "18446744073709551615"),
        ("max_flt", json!(9007199254740993_u64), "9007199254740993"),
        ("min_int", json!(9007199254740992_u64), "9007199254740992"),
        ("neg_num", json!(-9007199254740993_i64), "-9007199254740993"),
        ("neg_int", json!(-9007199254740993_i64), "-9007199254740993"),
        ("nan_min", json!(1.0), "minimum"),
        ("inf_max", json!(1.0), "maximum"),
        ("broken_range", json!(7.0), "broken_range"),
    ] {
        let mut args = serde_json::Map::new();
        args.insert(field.to_string(), val.clone());
        let err = validate_batch_plan(
            &BatchOperationPlan {
                project_path: None,
                dry_run: true,
                stop_on_error: true,
                steps: vec![BatchStepSpec {
                    label: None,
                    tool: "qa_numeric_bounds".to_string(),
                    arguments: Value::Object(args),
                }],
            },
            &synthetic_num_tools,
        )
        .expect_err(&format!("{field}={val} must be rejected"));
        let msg = err.to_string();
        assert!(
            msg.contains(expected_str),
            "{field}={val} error must show exact value '{expected_str}': {msg}"
        );
    }

    // 境界ちょうどは通過
    validate_batch_plan(
        &BatchOperationPlan {
            project_path: None,
            dry_run: true,
            stop_on_error: true,
            steps: vec![BatchStepSpec {
                label: None,
                tool: "qa_numeric_bounds".to_string(),
                arguments: json!({
                    "max_int": 9007199254740992_u64,
                    "max_flt": 9007199254740992_u64,
                    "min_int": 9007199254740993_u64,
                    "neg_num": -9007199254740992_i64
                }),
            }],
        },
        &synthetic_num_tools,
    )
    .expect("exact huge integer boundaries must pass");

    // 2.2 -0.0 の正零正規化（整数 0 は変質させない）
    let neg_zero_json: Value = serde_json::from_str(
        r#"{"count": 0, "gain": -0.0, "nested": {"x": -0.0, "k": 0}, "arr": [-0.0, 0]}"#,
    )
    .expect("valid JSON with -0.0");
    let normalized = validate_batch_plan(
        &BatchOperationPlan {
            project_path: None,
            dry_run: true,
            stop_on_error: true,
            steps: vec![BatchStepSpec {
                label: None,
                tool: "qa_numeric_bounds".to_string(),
                arguments: neg_zero_json,
            }],
        },
        &synthetic_num_tools,
    )
    .expect("valid args with -0.0 must normalize cleanly");
    let out_args = &normalized.steps[0].arguments;
    assert_eq!(out_args["count"].as_u64(), Some(0), "整数 0 を保持すること");
    assert_eq!(out_args["nested"]["k"].as_u64(), Some(0));
    assert_eq!(out_args["arr"][1].as_u64(), Some(0));
    assert_eq!(
        out_args["gain"].as_f64().unwrap().to_bits(),
        0.0_f64.to_bits(),
        "gain の -0.0 を +0.0 へ正規化すること"
    );
    assert_eq!(
        out_args["nested"]["x"].as_f64().unwrap().to_bits(),
        0.0_f64.to_bits()
    );
    assert_eq!(
        out_args["arr"][0].as_f64().unwrap().to_bits(),
        0.0_f64.to_bits()
    );

    // 必須引数への NaN 由来 null 混入拒否
    let nan_req_err = validate_batch_plan(
        &BatchOperationPlan {
            project_path: Some("/tmp/a.sht".to_string()),
            dry_run: true,
            stop_on_error: true,
            steps: vec![BatchStepSpec {
                label: None,
                tool: "upsert_clip_keyframe".to_string(),
                arguments: json!({
                    "track_id": "v1",
                    "clip_id": "c1",
                    "id": "kf1",
                    "property": "zoom",
                    "time_ms": 0,
                    "value": f64::NAN
                }),
            }],
        },
        &tools,
    )
    .expect_err("NaN-converted null in required field must fail");
    assert!(matches!(nan_req_err, AgentBridgeError::InvalidRequest(_)));

    // 2.3 順序決定性 & origin/main ベースラインハッシュ
    let (h1, s1) = compute_batch_baseline_hash(&tools);
    let (h2, s2) = compute_batch_baseline_hash(&tools);
    assert_eq!(h1, h2, "batch plan validation must be deterministic");
    assert_eq!(s1, s2);
    assert!(!s1.is_empty());
    // origin/main (4b3343e5 / macOS arm64) baseline hash parity
    assert_eq!(
        h1, 0x675f99af261d4938,
        "batch baseline hash drifted from origin/main: got 0x{h1:016x}"
    );
}

/// シナリオ 3: 3D スタジオ照明プリセット衛生・非負/有限/-0.0 ゼロ保証・ベースライン一致
#[test]
fn s3_studio_lighting_preset_hygiene_and_numeric_safety() {
    for (key, expected) in [
        ("none", StudioEnvPreset::None),
        ("off", StudioEnvPreset::None),
        ("studio_softbox", StudioEnvPreset::StudioSoftbox),
        (" SoftBox ", StudioEnvPreset::StudioSoftbox),
        ("warm_sunset", StudioEnvPreset::WarmSunset),
        ("SUNSET", StudioEnvPreset::WarmSunset),
        ("cyber_neon", StudioEnvPreset::CyberNeon),
        ("neon", StudioEnvPreset::CyberNeon),
        ("natural_daylight", StudioEnvPreset::NaturalDaylight),
        ("daylight", StudioEnvPreset::NaturalDaylight),
    ] {
        assert_eq!(StudioEnvPreset::from_str_key(key), Some(expected));
    }
    for bad in [
        "",
        "   ",
        "unknown",
        "\tsoftbox",
        "softbox\n",
        "softbox\r",
        "soft\0box",
        "softbox\x1b",
        "softbox\x7f",
        "softbox\u{2028}",
        "\u{2029}neon",
        "\u{feff}sunset",
        "\u{00a0}daylight",
        "\u{3000}softbox",
    ] {
        assert_eq!(
            StudioEnvPreset::from_str_key(bad),
            None,
            "from_str_key must reject {bad:?}"
        );
    }

    let presets = [
        StudioEnvPreset::None,
        StudioEnvPreset::StudioSoftbox,
        StudioEnvPreset::WarmSunset,
        StudioEnvPreset::CyberNeon,
        StudioEnvPreset::NaturalDaylight,
    ];
    let extreme_vecs = [
        Vec3::ZERO,
        Vec3::new(-0.0, -0.0, -0.0),
        Vec3::new(1e-42, -1e-42, 0.0),
        Vec3::new(f32::MAX, -f32::MAX, 1.0),
        Vec3::new(f32::NAN, 1.0, 0.0),
        Vec3::new(f32::INFINITY, f32::NEG_INFINITY, 0.0),
    ];
    let extreme_scalars = [
        -0.0_f32,
        -5.0,
        0.0,
        0.5,
        2.0,
        f32::MAX,
        f32::NAN,
        f32::INFINITY,
        f32::NEG_INFINITY,
    ];

    for preset in presets {
        for v in extreme_vecs {
            let irr = sample_studio_environment_irradiance(preset, v);
            assert_positive_zero_finite_nonneg_vec3("irradiance", irr);
            for s in extreme_scalars {
                let env = sample_studio_environment(preset, v, s);
                assert_positive_zero_finite_nonneg_vec3("environment", env);
                let rim = evaluate_studio_rim_and_fill(preset, v, s, s);
                assert_positive_zero_finite_nonneg_vec3("rim_and_fill", rim);
            }
        }
        assert_positive_zero_finite_nonneg_vec3(
            "none rim with -0.0",
            evaluate_studio_rim_and_fill(preset, Vec3::UNIT_Y, 0.2, -0.0),
        );
        assert_eq!(
            evaluate_studio_rim_and_fill(preset, Vec3::UNIT_Y, 0.2, -0.0),
            Vec3::ZERO
        );
        assert_eq!(
            evaluate_studio_rim_and_fill(preset, Vec3::UNIT_Y, 0.2, f32::NAN),
            Vec3::ZERO
        );
        assert_eq!(
            evaluate_studio_rim_and_fill(preset, Vec3::UNIT_Y, 0.2, f32::INFINITY),
            Vec3::ZERO
        );
        assert_eq!(
            evaluate_studio_rim_and_fill(preset, Vec3::new(f32::NAN, 1.0, 0.0), 0.2, 0.8),
            Vec3::ZERO
        );
    }
    assert_eq!(
        sample_studio_environment(StudioEnvPreset::None, Vec3::new(-0.0, -0.0, -0.0), -0.0),
        Vec3::ZERO
    );
    assert_eq!(
        sample_studio_environment_irradiance(StudioEnvPreset::None, Vec3::new(-0.0, -0.0, -0.0)),
        Vec3::ZERO
    );

    let (h, energy) = compute_studio_lighting_baseline_hash();
    assert!(
        energy > 1.0,
        "active studio presets must emit non-zero energy"
    );
    // origin/main (4b3343e5 / macOS arm64) baseline hash parity
    assert_eq!(
        h, 0x22ea70ac23a2f030,
        "studio lighting baseline hash drifted from origin/main: got 0x{h:016x}"
    );
}

/// シナリオ 4: 接地影の退化カメラ・極端座標・投影オーバーフロー・-0.0 防御・ベースライン一致
#[test]
fn s4_ground_shadow_degenerate_camera_overflow_and_baseline_parity() {
    let base_cam = Camera3D {
        position: Vec3::new(0.0, 3.0, 6.0),
        target: Vec3::ZERO,
        up: Vec3::UNIT_Y,
        fov_y_deg: 45.0,
        roll_deg: 0.0,
        near: 0.1,
        far: 100.0,
    };
    let vp_ok = base_cam
        .projection_matrix(1.0)
        .mul_mat4(base_cam.view_matrix());
    let fp_ok = [ObjectShadowFootprint {
        min: Vec3::new(-1.0, 0.0, -1.0),
        max: Vec3::new(1.0, 1.0, 1.0),
    }];

    // 4.1 position == target（視線未定義の退化カメラ）は明示的に None
    assert!(
        PreparedGroundShadow::build(
            &fp_ok,
            Vec3::new(0.0, -1.0, -0.2),
            0.7,
            0.4,
            &Camera3D {
                position: Vec3::new(1.0, 3.0, 2.0),
                target: Vec3::new(1.0, 3.0, 2.0),
                ..base_cam
            },
            vp_ok,
            64,
            64,
        )
        .is_none(),
        "position == target camera must return None"
    );

    // up が視線と平行（真上見下ろし＋デフォルト UNIT_Y）は look_at_rh_with_roll フォールバック契約で安全
    let top_down_cam = Camera3D {
        position: Vec3::new(0.0, 5.0, 0.0),
        target: Vec3::ZERO,
        up: Vec3::UNIT_Y,
        ..base_cam
    };
    let top_down_vp = top_down_cam
        .projection_matrix(1.0)
        .mul_mat4(top_down_cam.view_matrix());
    if let Some(sh) = PreparedGroundShadow::build(
        &fp_ok,
        Vec3::new(0.0, -1.0, -0.2),
        0.7,
        0.4,
        &top_down_cam,
        top_down_vp,
        64,
        64,
    ) {
        let a = sh.sample_shadow_alpha(32.5, 32.5);
        assert_positive_zero_f32("top_down alpha", a);
        assert!((0.0..=0.92).contains(&a));
    }

    // 極端縦横比 × FOV 境界（パニック・ゼロ除算・非有限ゼロ）
    for (w, h, fov) in [
        (u32::MAX, 1, 1.0),
        (u32::MAX, 1, 175.0),
        (1, u32::MAX, 1.0),
        (1, u32::MAX, 175.0),
    ] {
        let cam = Camera3D {
            fov_y_deg: fov,
            ..base_cam
        };
        if let Some(sh) = PreparedGroundShadow::build(
            &fp_ok,
            Vec3::new(0.0, -1.0, -0.2),
            0.7,
            0.4,
            &cam,
            vp_ok,
            w,
            h,
        ) {
            let a = sh.sample_shadow_alpha(0.5, 0.5);
            assert_positive_zero_f32("extreme aspect alpha", a);
            assert!((0.0..=0.92).contains(&a));
        }
    }

    // camera.position.y = f32::MAX & ground_y = -f32::MAX オーバーフロー時は None
    let huge_fp = [ObjectShadowFootprint {
        min: Vec3::new(-1.0, -f32::MAX, -1.0),
        max: Vec3::new(1.0, 1.0, 1.0),
    }];
    assert!(
        PreparedGroundShadow::build(
            &huge_fp,
            Vec3::new(0.0, -1.0, -0.2),
            0.7,
            0.4,
            &Camera3D {
                position: Vec3::new(0.0, f32::MAX, 6.0),
                ..base_cam
            },
            vp_ok,
            64,
            64,
        )
        .is_none(),
        "infinite camera-to-ground distance must return None"
    );

    // clip.x = 3e38, clip.w = 0.1 相当で sx/sy が Inf になる投影オーバーフロー
    let overflow_vp = Mat4::from_cols([
        [0.0, 0.0, 0.0, 0.0],
        [0.0, 0.0, 0.0, 0.0],
        [0.0, 0.0, 0.0, 0.0],
        [3.0e38, 3.0e38, 0.0, 0.1],
    ]);
    let overflow_sh = PreparedGroundShadow::build(
        &fp_ok,
        Vec3::new(0.0, -1.0, -0.2),
        0.7,
        0.4,
        &base_cam,
        overflow_vp,
        64,
        64,
    )
    .expect("finite clip overflowing sx/sy should fall back to behind_near bounds");
    assert_eq!(overflow_sh.screen_min_x, 0);
    assert_eq!(overflow_sh.screen_max_x, 64);
    assert_eq!(overflow_sh.screen_min_y, 0);
    assert_eq!(overflow_sh.screen_max_y, 64);

    // -0.0 成分のフットプリント・極端座標・5,000 件スモーク
    let extreme_xz_fp = [ObjectShadowFootprint {
        min: Vec3::new(-f32::MAX, 0.0, -f32::MAX),
        max: Vec3::new(f32::MAX, 1.0, f32::MAX),
    }];
    assert!(
        PreparedGroundShadow::build(
            &extreme_xz_fp,
            Vec3::new(0.0, -1.0, -0.2),
            0.7,
            0.4,
            &base_cam,
            vp_ok,
            64,
            64,
        )
        .is_none(),
        "extreme ±f32::MAX X/Z footprint must not panic or produce invalid casters"
    );
    let neg_zero_fp = [ObjectShadowFootprint {
        min: Vec3::new(-0.0, -0.0, -0.0),
        max: Vec3::new(1.0, 1.0, 1.0),
    }];
    if let Some(sh) = PreparedGroundShadow::build(
        &neg_zero_fp,
        Vec3::new(-0.0, -1.0, -0.0),
        0.7,
        -0.0,
        &base_cam,
        vp_ok,
        64,
        64,
    ) {
        for (px, py) in [
            (-0.0, -0.0),
            (f32::NAN, 32.0),
            (f32::INFINITY, 32.0),
            (f32::NEG_INFINITY, 32.0),
            (f32::MAX, f32::MAX),
            (32.5, 32.5),
        ] {
            let a = sh.sample_shadow_alpha(px, py);
            assert_positive_zero_f32("sample_shadow_alpha", a);
            assert!((0.0..=0.92).contains(&a));
        }

        // width = u32::MAX（checked_mul(4) オーバーフロー）・極短・奇数長バッファ
        let mut short = vec![0_u8; 16];
        sh.composite_under_transparent_rgba(&mut short, u32::MAX, AlphaMode::Premultiplied);
        sh.composite_under_transparent_rgba(&mut short, 64, AlphaMode::Premultiplied);
        let mut odd = vec![0_u8; 64 * 8 * 4 + 3];
        sh.composite_under_transparent_rgba(&mut odd, 64, AlphaMode::Straight);
    }

    let many_fps: Vec<ObjectShadowFootprint> = (0..5000)
        .map(|i| {
            let x = (i % 100) as f32 * 0.5 - 25.0;
            let z = (i / 100) as f32 * 0.5 - 12.5;
            ObjectShadowFootprint {
                min: Vec3::new(x, 0.0, z),
                max: Vec3::new(x + 0.4, 1.0, z + 0.4),
            }
        })
        .collect();
    if let Some(sh) = PreparedGroundShadow::build(
        &many_fps,
        Vec3::new(0.0, -1.0, -0.2),
        0.5,
        0.4,
        &base_cam,
        vp_ok,
        64,
        64,
    ) {
        let a = sh.sample_shadow_alpha(32.5, 32.5);
        assert_positive_zero_f32("many_fps alpha", a);
        assert!((0.0..=0.92).contains(&a));
    }

    let (h, sum_alpha) = compute_ground_shadow_baseline_hash();
    assert!(sum_alpha > 0.1, "baseline ground shadow must be non-zero");
    // origin/main (4b3343e5 / macOS arm64) baseline hash parity
    assert_eq!(
        h, 0xcde52c9937ba164e,
        "ground shadow baseline hash drifted from origin/main: got 0x{h:016x}"
    );
}
