use super::{run_cli, McpSession};

#[cfg(test)]
mod photo_pro_mcp_tests {
    use serde_json::json;
    use shitateya_core::app::ShitateyaApp;

    use super::McpSession;

    #[test]
    fn mcp_photo_pro_layer_transform_effects_and_histogram_scenario() {
        let app = ShitateyaApp::new();
        let session = McpSession::new(&app);
        let project_path = std::env::temp_dir().join(format!(
            "shitateya_mcp_photo_pro_{}.sht",
            std::process::id()
        ));
        let path_str = project_path.to_string_lossy().to_string();

        let call = |id: u32, name: &str, args: serde_json::Value| {
            let req = json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": { "name": name, "arguments": args }
            });
            let resp = session
                .handle_line(&req.to_string())
                .expect("MCP tool responds");
            assert_eq!(
                resp["result"]["isError"], false,
                "tool {name} failed: {resp}"
            );
            resp["result"]["structuredContent"].clone()
        };

        call(
            1,
            "create_project",
            json!({
                "project_path": path_str,
                "name": "MCP Photo Pro",
                "width": 120,
                "height": 80,
                "fps": 30
            }),
        );

        let text_res = call(
            2,
            "add_text_layer",
            json!({
                "project_path": path_str,
                "name": "Headline",
                "text": "HELLO PRO",
                "font_size": 42.0,
                "align": "center"
            }),
        );
        let text_id = text_res["added_layer_id"]
            .as_str()
            .expect("text layer id")
            .to_string();

        let shape_res = call(
            3,
            "add_shape_layer",
            json!({
                "project_path": path_str,
                "name": "Card",
                "kind": "rounded_rect",
                "fill_hex": "#2563eb",
                "corner_radius": 12.0
            }),
        );
        let shape_id = shape_res["added_layer_id"]
            .as_str()
            .expect("shape layer id")
            .to_string();

        call(
            4,
            "set_layer_transform",
            json!({
                "project_path": path_str,
                "layer_id": shape_id,
                "offset_x": 10.0,
                "scale_x": 0.7,
                "scale_y": 0.7,
                "rotation_deg": 15.0
            }),
        );
        call(
            5,
            "add_layer_effect",
            json!({
                "project_path": path_str,
                "layer_id": shape_id,
                "id": "fx_ds",
                "type": "drop_shadow",
                "offset_x": 6.0,
                "offset_y": 8.0,
                "blur_radius": 5.0,
                "color_hex": "#000000",
                "opacity": 0.75
            }),
        );

        let hist_res = call(
            6,
            "get_photo_histogram",
            json!({ "project_path": path_str }),
        );
        assert_eq!(hist_res["histogram"]["pixel_count"], 120 * 80);
        assert_eq!(
            hist_res["histogram"]["r"].as_array().expect("r bins").len(),
            256
        );
        assert_eq!(
            hist_res["histogram"]["luma"]
                .as_array()
                .expect("luma bins")
                .len(),
            256
        );

        let dup_res = call(
            7,
            "duplicate_layer",
            json!({
                "project_path": path_str,
                "layer_id": shape_id
            }),
        );
        let dup_id = dup_res["duplicated_layer_id"]
            .as_str()
            .expect("duplicated layer id")
            .to_string();

        call(
            8,
            "rename_layer",
            json!({
                "project_path": path_str,
                "layer_id": dup_id,
                "new_name": "Card Secondary"
            }),
        );
        call(
            9,
            "remove_layer_effect",
            json!({
                "project_path": path_str,
                "layer_id": dup_id,
                "effect_id": "fx_ds"
            }),
        );
        call(
            10,
            "set_layer_locked",
            json!({
                "project_path": path_str,
                "layer_id": text_id,
                "locked": true
            }),
        );
        let after_remove = call(
            11,
            "remove_layer",
            json!({
                "project_path": path_str,
                "layer_id": dup_id
            }),
        );
        assert_eq!(
            after_remove["project"]["layers"]
                .as_array()
                .expect("layers")
                .len(),
            2
        );

        let _ = std::fs::remove_file(&project_path);
    }

    #[test]
    fn mcp_presets_retouch_audio_mix_recipes_and_batch_edit_full_scenario() {
        let app = ShitateyaApp::with_in_memory_presets();
        let session = McpSession::new(&app);
        let project_path = std::env::temp_dir().join(format!(
            "shitateya_mcp_presets_retouch_batch_{}.sht",
            std::process::id()
        ));
        let export_png = std::env::temp_dir().join(format!(
            "shitateya_mcp_presets_retouch_batch_{}.png",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&project_path);
        let _ = std::fs::remove_file(&export_png);
        let path_str = project_path.to_string_lossy().to_string();
        let png_str = export_png.to_string_lossy().to_string();

        // 1. Verify full-exposure tools/list exposes 60+ tools
        let full_session = McpSession::with_exposure(
            &app,
            shitateya_core::features::agent_bridge::domain::McpToolExposureConfig::full(),
        );
        let listed = full_session
            .handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#)
            .expect("tools/list responds");
        let tools = listed["result"]["tools"].as_array().expect("tools array");
        assert!(
            tools.len() >= 60,
            "expected at least 60 MCP tools, got {}",
            tools.len()
        );

        let call = |id: u32, name: &str, args: serde_json::Value| {
            let req = json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": { "name": name, "arguments": args }
            });
            let resp = session
                .handle_line(&req.to_string())
                .expect("MCP tool responds");
            assert_eq!(
                resp["result"]["isError"], false,
                "tool {name} failed: {resp}"
            );
            resp["result"]["structuredContent"].clone()
        };

        // 2. get_editing_recipes works directly over live MCP server
        let recipes = call(2, "get_editing_recipes", json!({ "category": "photo" }));
        assert_eq!(recipes["recipe_count"], 1);

        // 3. Preset catalog, tuning, macro save, export/import/delete via live MCP
        let listed_presets = call(3, "list_presets", json!({ "builtin_only": true }));
        assert!(listed_presets["preset_count"].as_u64().unwrap_or(0) >= 35);

        let tuned = call(
            4,
            "tune_preset",
            json!({
                "base_preset_id": "builtin_transition_whip_zoom_in",
                "new_id": "custom_mcp_whip",
                "duration_ms": 340,
                "parameter_overrides": { "zoom_peak": 1.6 }
            }),
        );
        assert_eq!(tuned["preset"]["id"], "custom_mcp_whip");
        assert_eq!(tuned["preset"]["duration_ms"], 340);

        let saved_macro = call(
            5,
            "save_custom_macro",
            json!({
                "id": "macro_mcp_signature",
                "name": "MCP シグネチャ演出",
                "base_preset_ids": ["builtin_transition_whip_zoom_in", "builtin_look_bright_vivid_rescue"],
                "tags": ["mcp", "signature"]
            }),
        );
        assert_eq!(saved_macro["preset"]["id"], "macro_mcp_signature");

        let exported_preset = call(
            6,
            "export_preset_json",
            json!({ "id": "macro_mcp_signature" }),
        );
        let imported_preset = call(
            7,
            "import_preset_json",
            json!({
                "raw_json": exported_preset["json"].as_str().expect("json string"),
                "override_id": "macro_mcp_imported"
            }),
        );
        assert_eq!(imported_preset["preset"]["id"], "macro_mcp_imported");
        call(8, "delete_preset", json!({ "id": "macro_mcp_imported" }));

        // 4. Create project + add layer, then execute batch_edit combining retouching, brush, eyedropper, audio mix, and PNG export
        call(
            9,
            "create_project",
            json!({
                "project_path": path_str,
                "name": "Live MCP Retouch & Mix",
                "width": 100,
                "height": 80,
                "fps": 30,
                "background_hex": "#202020"
            }),
        );
        let added_layer = call(
            10,
            "add_layer",
            json!({
                "project_path": path_str,
                "name": "Canvas",
                "kind": "solid_fill",
                "fill_hex": "#404854"
            }),
        );
        let layer_id = added_layer["added_layer_id"]
            .as_str()
            .expect("added layer id")
            .to_string();

        let batch_result = call(
            11,
            "batch_edit",
            json!({
                "project_path": path_str,
                "steps": [
                    {
                        "label": "Set S-curve",
                        "tool": "set_tone_curve",
                        "arguments": {
                            "rgb": [
                                { "x": 0.0, "y": 0.0 },
                                { "x": 0.5, "y": 0.72 },
                                { "x": 1.0, "y": 1.0 }
                            ]
                        }
                    },
                    {
                        "label": "Set color wheels",
                        "tool": "set_color_wheels",
                        "arguments": {
                            "gain": { "r": 0.15, "g": 0.05, "b": -0.1, "luma": 0.05 }
                        }
                    },
                    {
                        "label": "Set elliptical selection",
                        "tool": "set_selection",
                        "arguments": {
                            "shape": "ellipse",
                            "x": 10.0,
                            "y": 10.0,
                            "width": 60.0,
                            "height": 60.0,
                            "feather_px": 4.0
                        }
                    },
                    {
                        "label": "Paint brush stroke",
                        "tool": "append_layer_brush_stroke",
                        "arguments": {
                            "layer_id": layer_id,
                            "mode": "paint",
                            "color_hex": "#00ff00",
                            "radius_px": 10.0,
                            "hardness": 1.0,
                            "opacity": 1.0,
                            "points": [[30.0, 30.0], [40.0, 30.0]]
                        }
                    },
                    {
                        "label": "Sample painted pixel",
                        "tool": "sample_photo_pixel",
                        "arguments": { "x": 35, "y": 30 }
                    },
                    {
                        "label": "Add BGM clip",
                        "tool": "add_timeline_clip",
                        "arguments": {
                            "track_id": "a_bgm",
                            "id": "clip_live_bgm",
                            "name": "Live BGM",
                            "source_path": "/tmp/bgm.wav",
                            "start_ms": 0,
                            "duration_ms": 5000
                        }
                    },
                    {
                        "label": "Mix track gain & pan",
                        "tool": "set_track_audio_mix",
                        "arguments": { "track_id": "a_bgm", "gain_db": -5.0, "pan": -0.4 }
                    },
                    {
                        "label": "Mix clip gain & fades",
                        "tool": "set_clip_audio_mix",
                        "arguments": {
                            "clip_id": "clip_live_bgm",
                            "audio_gain_db": -2.5,
                            "fade_in_ms": 500,
                            "fade_out_ms": 750
                        }
                    },
                    {
                        "label": "Export final PNG",
                        "tool": "export_image",
                        "arguments": { "output_path": png_str, "format": "png" }
                    }
                ]
            }),
        );
        assert_eq!(batch_result["succeeded_count"], 9);
        assert_eq!(batch_result["failed_count"], 0);
        let sampled = &batch_result["results"][4]["result"];
        assert!(
            sampled["g"].as_u64().unwrap_or(0) > 180,
            "eyedropper at green paint stroke must observe high green channel: {sampled}"
        );
        assert!(export_png.is_file());

        let _ = std::fs::remove_file(&project_path);
        let _ = std::fs::remove_file(&export_png);
    }

    #[test]
    fn mcp_pro_video_ceiling_75_tools_and_beat_detection_scenario() {
        let app = ShitateyaApp::with_in_memory_presets();
        let session = McpSession::new(&app);
        let project_path =
            std::env::temp_dir().join(format!("shitateya_mcp_ceiling_{}.sht", std::process::id()));
        let click_wav = std::env::temp_dir().join(format!(
            "shitateya_mcp_ceiling_120bpm_{}.wav",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&project_path);
        let _ = std::fs::remove_file(&click_wav);
        let path_str = project_path.to_string_lossy().to_string();
        let wav_str = click_wav.to_string_lossy().to_string();

        // Write a 3-second 120 BPM click track WAV
        let sample_rate: u32 = 22_050;
        let num_samples = (sample_rate * 3) as usize;
        let mut pcm: Vec<i16> = vec![0; num_samples];
        for beat_idx in 0..6usize {
            let start = beat_idx * (sample_rate as usize / 2);
            let len = sample_rate as usize / 40;
            for offset in 0..len {
                if start + offset >= num_samples {
                    break;
                }
                let env = 1.0 - (offset as f64 / len as f64);
                let t = offset as f64 / f64::from(sample_rate);
                let s = (2.0 * std::f64::consts::PI * 880.0 * t).sin() * env * 0.92;
                pcm[start + offset] = (s * f64::from(i16::MAX)) as i16;
            }
        }
        let data_bytes = (pcm.len() * 2) as u32;
        let mut wav = Vec::with_capacity(44 + data_bytes as usize);
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&sample_rate.to_le_bytes());
        wav.extend_from_slice(&(sample_rate * 2).to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&data_bytes.to_le_bytes());
        for s in pcm {
            wav.extend_from_slice(&s.to_le_bytes());
        }
        std::fs::write(&click_wav, wav).expect("click wav written");

        // 1. full-exposure tools/list advertises 75+ tools
        let full_session = McpSession::with_exposure(
            &app,
            shitateya_core::features::agent_bridge::domain::McpToolExposureConfig::full(),
        );
        let listed = full_session
            .handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#)
            .expect("tools/list responds");
        let tools = listed["result"]["tools"].as_array().expect("tools array");
        assert!(
            tools.len() >= 75,
            "expected at least 75 MCP tools, got {}",
            tools.len()
        );

        let call = |id: u32, name: &str, args: serde_json::Value| {
            let req = json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": { "name": name, "arguments": args }
            });
            let resp = session
                .handle_line(&req.to_string())
                .expect("MCP tool responds");
            assert_eq!(
                resp["result"]["isError"], false,
                "tool {name} failed: {resp}"
            );
            resp["result"]["structuredContent"].clone()
        };

        call(
            2,
            "create_project",
            json!({
                "project_path": path_str,
                "name": "MCP Pro Video Ceiling",
                "width": 1080,
                "height": 1920,
                "fps": 30
            }),
        );
        call(
            3,
            "add_timeline_clip",
            json!({
                "project_path": path_str,
                "track_id": "v1",
                "id": "v_clip_a",
                "name": "Opener",
                "source_path": "/tmp/a.mp4",
                "duration_ms": 2000
            }),
        );
        call(
            4,
            "add_timeline_clip",
            json!({
                "project_path": path_str,
                "track_id": "v1",
                "id": "v_clip_b",
                "name": "Hero",
                "source_path": "/tmp/b.mp4",
                "duration_ms": 2000
            }),
        );

        // 2. Adjustment clip, J/L cut, speed ramp (keyframes), styled transition, manual marker, snap
        let adj_res = call(
            5,
            "upsert_adjustment_clip",
            json!({
                "project_path": path_str,
                "id": "adj_1",
                "name": "Boundary Flash",
                "start_ms": 1700,
                "duration_ms": 600,
                "zoom": 1.15,
                "flash_intensity": 0.5,
                "flash_color_hex": "#ffffff",
                "transition_style": "white_flash"
            }),
        );
        assert_eq!(
            adj_res["timeline"]["adjustment_clips"]
                .as_array()
                .expect("adj")
                .len(),
            1
        );

        let jl_res = call(
            6,
            "set_audio_split_edit",
            json!({
                "project_path": path_str,
                "clip_id": "v_clip_b",
                "audio_lead_in_ms": 400,
                "audio_trail_out_ms": 250,
                "audio_gain_db": -1.5
            }),
        );
        assert_eq!(
            jl_res["timeline"]["audio_split_edits"]
                .as_array()
                .expect("jl")
                .len(),
            1
        );

        let ramp_res = call(
            7,
            "set_clip_speed_ramp",
            json!({
                "project_path": path_str,
                "clip_id": "v_clip_a",
                "keyframes": [
                    { "time_ms": 0, "speed": 2.5 },
                    { "time_ms": 1000, "speed": 0.4 },
                    { "time_ms": 2000, "speed": 1.0 }
                ],
                "steps_per_span": 2
            }),
        );
        assert_eq!(
            ramp_res["timeline"]["speed_ramps"]
                .as_array()
                .expect("ramps")
                .len(),
            1
        );

        let tr_res = call(
            8,
            "set_styled_transition",
            json!({
                "project_path": path_str,
                "clip_id": "v_clip_b",
                "style": "film_burn",
                "duration_ms": 480,
                "intensity": 0.9,
                "color_hex": "#ff5c1a"
            }),
        );
        assert_eq!(
            tr_res["timeline"]["styled_transitions"][0]["style"],
            "film_burn"
        );

        call(
            9,
            "add_timeline_marker",
            json!({
                "project_path": path_str,
                "id": "m_hook",
                "time_ms": 1500,
                "label": "Hook",
                "color_hex": "#f59e0b",
                "kind": "section"
            }),
        );
        let snap_res = call(
            10,
            "snap_to_nearest_marker",
            json!({
                "project_path": path_str,
                "time_ms": 1520,
                "tolerance_ms": 50
            }),
        );
        assert_eq!(snap_res["snapped_time_ms"], 1500);

        if shitateya_core::features::timeline::adapters::BeatDetectionAdapter::is_ffmpeg_available()
        {
            let beats_res = call(
                11,
                "detect_audio_beats_to_markers",
                json!({
                    "project_path": path_str,
                    "source_path": wav_str,
                    "timeline_offset_ms": 200,
                    "replace_existing_beats": true
                }),
            );
            let bpm = beats_res["estimated_bpm"].as_f64().unwrap_or(0.0);
            assert!(
                (115.0..=125.0).contains(&bpm),
                "expected ~120 BPM, got {bpm}"
            );
            assert!(beats_res["beat_times_ms"].as_array().expect("beats").len() >= 4);
        }

        // 3. Remove operations via batch_edit
        let batch_rm = call(
            12,
            "batch_edit",
            json!({
                "project_path": path_str,
                "steps": [
                    { "tool": "remove_adjustment_clip", "arguments": { "adjustment_id": "adj_1" } },
                    { "tool": "remove_audio_split_edit", "arguments": { "clip_id": "v_clip_b" } },
                    { "tool": "remove_clip_speed_ramp", "arguments": { "clip_id": "v_clip_a" } },
                    { "tool": "remove_styled_transition", "arguments": { "clip_id": "v_clip_b" } },
                    { "tool": "remove_timeline_marker", "arguments": { "marker_id": "m_hook" } }
                ]
            }),
        );
        assert_eq!(batch_rm["succeeded_count"], 5);
        assert_eq!(batch_rm["failed_count"], 0);

        let _ = std::fs::remove_file(&project_path);
        let _ = std::fs::remove_file(&click_wav);
    }

    #[test]
    fn mcp_export_psd_roundtrip_and_cli_apply_preserve_layers() {
        let app = ShitateyaApp::with_in_memory_presets();
        let session = McpSession::new(&app);

        let pid = std::process::id();
        let src_project = std::env::temp_dir().join(format!("shitateya_mcp_psd_src_{pid}.sht"));
        let dst_project = std::env::temp_dir().join(format!("shitateya_mcp_psd_dst_{pid}.sht"));
        let sample_png = std::env::temp_dir().join(format!("shitateya_mcp_psd_layer_{pid}.png"));
        let mcp_psd = std::env::temp_dir().join(format!("shitateya_mcp_export_{pid}.psd"));
        let cli_apply_psd =
            std::env::temp_dir().join(format!("shitateya_cli_apply_export_{pid}.psd"));
        let cli_subcmd_psd =
            std::env::temp_dir().join(format!("shitateya_cli_subcmd_export_{pid}.psd"));

        let src_str = src_project.to_string_lossy().to_string();
        let dst_str = dst_project.to_string_lossy().to_string();
        let png_str = sample_png.to_string_lossy().to_string();
        let mcp_psd_str = mcp_psd.to_string_lossy().to_string();
        let cli_apply_str = cli_apply_psd.to_string_lossy().to_string();
        let cli_subcmd_str = cli_subcmd_psd.to_string_lossy().to_string();

        // 1. full-exposure tools/list advertises 76+ tools including export_psd
        let full_session = McpSession::with_exposure(
            &app,
            shitateya_core::features::agent_bridge::domain::McpToolExposureConfig::full(),
        );
        let listed = full_session
            .handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#)
            .expect("tools/list responds");
        let tools = listed["result"]["tools"].as_array().expect("tools array");
        assert!(
            tools.len() >= 76,
            "expected at least 76 MCP tools including export_psd, got {}",
            tools.len()
        );
        assert!(
            tools.iter().any(|t| t["name"] == "export_psd"),
            "export_psd tool must be present in MCP tools/list"
        );

        let call = |id: u32, name: &str, args: serde_json::Value| {
            let req = json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": { "name": name, "arguments": args }
            });
            let resp = session
                .handle_line(&req.to_string())
                .expect("MCP tool responds");
            assert_eq!(
                resp["result"]["isError"], false,
                "tool {name} failed: {resp}"
            );
            resp["result"]["structuredContent"].clone()
        };

        // 2. Build a multi-layer project with a real PNG layer + blend mode + hidden layer
        call(
            2,
            "create_project",
            json!({
                "project_path": src_str,
                "name": "PSD MCP Roundtrip",
                "width": 64,
                "height": 48,
                "fps": 30,
                "background_hex": "#224466"
            }),
        );
        call(
            3,
            "export_image",
            json!({
                "project_path": src_str,
                "output_path": png_str,
                "format": "png"
            }),
        );
        assert!(sample_png.is_file());

        call(
            4,
            "add_layer",
            json!({
                "project_path": src_str,
                "name": "背景写真",
                "kind": "image",
                "source_path": png_str
            }),
        );
        let accent = call(
            5,
            "add_layer",
            json!({
                "project_path": src_str,
                "name": "乗算レイヤー",
                "kind": "image",
                "source_path": png_str
            }),
        );
        let accent_id = accent["added_layer_id"].as_str().expect("accent layer id");
        call(
            6,
            "update_layer",
            json!({
                "project_path": src_str,
                "layer_id": accent_id,
                "opacity": 0.75,
                "blend_mode": "multiply"
            }),
        );

        let hidden = call(
            7,
            "add_layer",
            json!({
                "project_path": src_str,
                "name": "非表示下書き",
                "kind": "solid_fill",
                "fill_hex": "#334155"
            }),
        );
        let hidden_id = hidden["added_layer_id"].as_str().expect("hidden layer id");
        call(
            8,
            "update_layer",
            json!({
                "project_path": src_str,
                "layer_id": hidden_id,
                "visible": false,
                "opacity": 0.4,
                "blend_mode": "screen"
            }),
        );

        // 3. Export multi-layer PSD via MCP tool `export_psd`
        let exported = call(
            9,
            "export_psd",
            json!({
                "project_path": src_str,
                "output_path": mcp_psd_str
            }),
        );
        assert_eq!(exported["output_path"], mcp_psd_str);
        assert_eq!(exported["width"], 64);
        assert_eq!(exported["height"], 48);
        assert_eq!(exported["layer_count"], 3);
        assert!(exported["byte_size"].as_u64().unwrap_or(0) > 128);
        assert!(mcp_psd.is_file());

        // 4. Re-import exported .psd into a fresh project via MCP `import_psd` and verify layers
        call(
            10,
            "create_project",
            json!({
                "project_path": dst_str,
                "name": "PSD MCP Reimport",
                "width": 64,
                "height": 48,
                "fps": 30
            }),
        );
        let reimported = call(
            11,
            "import_psd",
            json!({
                "project_path": dst_str,
                "psd_path": mcp_psd_str
            }),
        );
        let layers = reimported["project"]["layers"]
            .as_array()
            .expect("reimported layers");
        assert_eq!(layers.len(), 3);
        assert_eq!(layers[0]["name"], "背景写真");
        assert_eq!(layers[0]["visible"], true);
        assert_eq!(layers[0]["blend_mode"], "normal");

        assert_eq!(layers[1]["name"], "乗算レイヤー");
        assert_eq!(layers[1]["visible"], true);
        assert_eq!(layers[1]["blend_mode"], "multiply");
        let opacity_1 = layers[1]["opacity"].as_f64().unwrap_or(0.0);
        assert!((opacity_1 - 0.75).abs() < 0.01);

        assert_eq!(layers[2]["name"], "非表示下書き");
        assert_eq!(layers[2]["visible"], false);
        assert_eq!(layers[2]["blend_mode"], "screen");
        let opacity_2 = layers[2]["opacity"].as_f64().unwrap_or(0.0);
        assert!((opacity_2 - 0.4).abs() < 0.01);

        // 5. CLI `apply` and `export-psd` subcommand both export valid .psd files
        assert_eq!(
            super::run_cli(&[
                "apply".to_string(),
                src_str.clone(),
                "export_psd".to_string(),
                json!({ "output_path": cli_apply_str }).to_string(),
            ]),
            0
        );
        assert!(cli_apply_psd.is_file());
        assert_eq!(
            super::run_cli(&[
                "export-psd".to_string(),
                src_str.clone(),
                cli_subcmd_str.clone(),
            ]),
            0
        );
        assert!(cli_subcmd_psd.is_file());

        let _ = std::fs::remove_file(&src_project);
        let _ = std::fs::remove_file(&dst_project);
        let _ = std::fs::remove_file(&sample_png);
        let _ = std::fs::remove_file(&mcp_psd);
        let _ = std::fs::remove_file(&cli_apply_psd);
        let _ = std::fs::remove_file(&cli_subcmd_psd);
    }
}

/// 利用者シナリオ: SNS 投稿用の書き出しの仕上げ（docs/system/scenarios/sns-export-finish.md）の
/// MCP `export_video` と CLI `export-video` の入口。書き出したファイルの実測で確かめる。
#[cfg(test)]
mod sns_export_finish_entry_tests {
    use std::path::{Path, PathBuf};
    use std::process::Command;

    use serde_json::{json, Value};
    use shitateya_core::app::ShitateyaApp;
    use shitateya_core::media_binaries::{
        is_media_binary_available, resolve_media_binary, MediaBinary,
    };

    use super::McpSession;

    struct Dir(PathBuf);

    impl Dir {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "shitateya_sns_entry_{label}_{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).expect("temp dir");
            Self(dir)
        }

        fn path(&self, name: &str) -> String {
            self.0.join(name).to_string_lossy().to_string()
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn tools_available() -> bool {
        is_media_binary_available(MediaBinary::Ffmpeg)
            && is_media_binary_available(MediaBinary::Ffprobe)
    }

    fn ffmpeg(args: &[&str]) {
        let status = Command::new(resolve_media_binary(MediaBinary::Ffmpeg).unwrap().path)
            .args(["-y", "-hide_banner", "-loglevel", "error"])
            .args(args)
            .status()
            .expect("ffmpeg runs");
        assert!(status.success(), "ffmpeg {args:?}");
    }

    fn probe(path: &str, selector: &str, key: &str) -> String {
        let out = Command::new(resolve_media_binary(MediaBinary::Ffprobe).unwrap().path)
            .args(["-v", "error", "-select_streams", selector, "-show_entries"])
            .arg(format!("stream={key}"))
            .args(["-of", "default=nw=1:nk=1", path])
            .output()
            .expect("ffprobe runs");
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    /// 書き出したファイルの統合ラウドネス（LUFS）と真のピーク（dBTP）。
    fn loudness(path: &str) -> (f64, f64) {
        let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg");
        let out = Command::new(&ffmpeg.path)
            .args(["-hide_banner", "-nostats", "-i", path])
            .args(["-map", "0:a", "-af", "ebur128=peak=true", "-f", "null", "-"])
            .output()
            .expect("ebur128");
        let text = String::from_utf8_lossy(&out.stderr);
        let summary = &text[text.rfind("Summary:").expect("summary")..];
        let read = |label: &str| -> f64 {
            let rest = &summary[summary.find(label).expect(label) + label.len()..];
            rest.split_whitespace().next().unwrap().parse().unwrap()
        };
        (read("I:"), read("Peak:"))
    }

    fn call(session: &McpSession<'_>, name: &str, args: Value) -> Value {
        let req = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": { "name": name, "arguments": args }
        });
        session.handle_line(&req.to_string()).expect("MCP responds")["result"].clone()
    }

    /// 20fps の試験映像と小さな正弦波を置いた 30fps の縦長の作品を MCP で作る。
    fn build_project(session: &McpSession<'_>, dir: &Dir) -> String {
        let video = dir.path("motion20.mp4");
        ffmpeg(&[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=180x320:rate=20:duration=4",
            "-pix_fmt",
            "yuv420p",
            &video,
        ]);
        let tone = dir.path("tone.wav");
        ffmpeg(&[
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=4",
            "-af",
            "volume=0.05",
            "-ac",
            "2",
            &tone,
        ]);
        let project = dir.path("reel.sht");
        let created = call(
            session,
            "create_project",
            json!({ "project_path": project, "name": "SNS reel", "width": 180, "height": 320, "fps": 30 }),
        );
        assert_eq!(created["isError"], false, "{created}");
        for (track, id, source) in [("v1", "motion", &video), ("a_bgm", "tone", &tone)] {
            let added = call(
                session,
                "add_timeline_clip",
                json!({
                    "project_path": project,
                    "track_id": track,
                    "id": id,
                    "name": id,
                    "source_path": source,
                    "start_ms": 0,
                    "duration_ms": 4000
                }),
            );
            assert_eq!(added["isError"], false, "{added}");
        }
        project
    }

    #[test]
    fn mcp_export_video_rejects_unknown_or_wrongly_typed_settings_without_touching_files() {
        if !tools_available() {
            return;
        }
        let dir = Dir::new("mcp_invalid");
        let app = ShitateyaApp::new();
        let session = McpSession::new(&app);
        let project = build_project(&session, &dir);
        let existing = dir.path("existing.mp4");
        std::fs::write(&existing, b"previous export").unwrap();
        let fresh = dir.path("fresh.mp4");

        let cases = [
            json!({ "quality": "ultra" }),
            json!({ "encoder_preset": "turbo" }),
            json!({ "frame_rate_mode": "smooth" }),
            json!({ "loudness": "broadcast" }),
            json!({ "crf": "18" }),
            json!({ "crf": 3.5 }),
            json!({ "crf": -5 }),
            json!({ "crf": 52 }),
            json!({ "video_bitrate_kbps": 0 }),
            json!({ "loudness_target_lufs": "-14" }),
            json!({ "true_peak_dbtp": 1.0 }),
        ];
        for extra in cases {
            for output in [&existing, &fresh] {
                let mut args = json!({ "project_path": project, "output_path": output });
                args.as_object_mut()
                    .unwrap()
                    .extend(extra.as_object().unwrap().clone());
                let result = call(&session, "export_video", args);
                assert_eq!(
                    result["isError"], true,
                    "{extra} must be rejected: {result}"
                );
                let message = result["content"][0]["text"].as_str().unwrap_or_default();
                assert!(
                    message.contains("expected one of") || message.contains("must be"),
                    "{extra}: reason should list what is accepted: {message}"
                );
            }
        }
        assert_eq!(std::fs::read(&existing).unwrap(), b"previous export");
        assert!(
            !Path::new(&fresh).exists(),
            "rejected export must not create a file"
        );
    }

    // #1403: 結果表示だけでなく、保存された動画の x264 設定も照合する。
    fn check_saved_quality(path: &str, crf: u32, speed: &str) {
        assert_eq!(probe(path, "v:0", "codec_name"), "h264");
        let video = std::fs::read(path).unwrap();
        let text = String::from_utf8_lossy(&video);
        let (_, opts) = text.split_once("options: ").expect("x264 encoding options");
        // x264 はプリセット名を保存しない。各速度の先読みコマ数を実ファイルで区別する。
        let lookahead = match speed {
            "slow" => 50,
            "medium" => 40,
            "veryfast" => 10,
            _ => panic!("unknown speed: {speed}"),
        };
        assert!(opts.contains(&format!(" crf={crf}.0 ")));
        assert!(
            opts.contains(&format!(" rc_lookahead={lookahead} ")),
            "unexpected {speed} encoding"
        );
    }

    const QUALITIES: &[(&str, u32, &str)] = &[
        ("master", 14, "slow"),
        ("social_high", 17, "slow"),
        ("balanced", 21, "medium"),
        ("draft", 26, "veryfast"),
        ("", 17, "slow"),
    ];

    #[test]
    fn mcp_export_video_applies_settings_once_and_keeps_the_project_file() {
        if !tools_available() {
            return;
        }
        let dir = Dir::new("mcp_apply");
        let app = ShitateyaApp::new();
        let session = McpSession::new(&app);
        let project = build_project(&session, &dir);
        let project_bytes = std::fs::read(&project).unwrap();

        let out = dir.path("match_social.mp4");
        let result = call(
            &session,
            "export_video",
            json!({
                "project_path": project,
                "output_path": out,
                "quality": "draft",
                "frame_rate_mode": "match_source",
                "loudness": "social"
            }),
        );
        assert_eq!(result["isError"], false, "{result}");
        let encoding = &result["structuredContent"]["encoding"];
        assert_eq!(encoding["quality"], "draft");
        assert_eq!(encoding["encoder_preset"], "veryfast");
        assert_eq!(encoding["frame_rate"]["output_fps"], 20);
        assert_eq!(encoding["color"]["matrix"], "bt709");
        assert_eq!(encoding["loudness"]["status"], "normalized");
        assert_eq!(encoding["loudness"]["target"]["integrated_lufs"], -14.0);

        assert_eq!(probe(&out, "v:0", "avg_frame_rate"), "20/1");
        assert_eq!(probe(&out, "v:0", "color_space"), "bt709");
        assert_eq!(probe(&out, "v:0", "color_range"), "tv");
        assert_eq!(
            std::fs::read(&project).unwrap(),
            project_bytes,
            "export settings must not be written into the .sht"
        );

        for &(name, crf, speed) in QUALITIES {
            let mut args = json!({"project_path":project,"output_path":out});
            if !name.is_empty() {
                args["quality"] = json!(name);
            }
            let r = call(&session, "export_video", args);
            assert_eq!(r["isError"], false, "{r}");
            let applied = &r["structuredContent"]["encoding"];
            assert_eq!(
                applied["quality"],
                if name.is_empty() { "social_high" } else { name }
            );
            assert_eq!(applied["crf"], crf);
            assert_eq!(applied["encoder_preset"], speed);
            check_saved_quality(&out, crf, speed);
        }
        assert_eq!(std::fs::read(&project).unwrap(), project_bytes);
        // 数値の目標（loudness は指定しない）: 書き出したファイルで -16 LUFS ±1・-2 dBTP 以下。
        let custom = dir.path("custom_target.mp4");
        let result = call(
            &session,
            "export_video",
            json!({
                "project_path": project,
                "output_path": custom,
                "quality": "draft",
                "loudness_target_lufs": -16,
                "true_peak_dbtp": -2
            }),
        );
        assert_eq!(result["isError"], false, "{result}");
        let (integrated, peak) = loudness(&custom);
        assert!((integrated + 16.0).abs() <= 1.0, "{integrated} LUFS");
        assert!(peak <= -2.0, "{peak} dBTP");
    }

    #[test]
    fn cli_export_video_accepts_finishing_flags_and_rejects_bad_values() {
        if !tools_available() {
            return;
        }
        let dir = Dir::new("cli");
        let app = ShitateyaApp::new();
        let session = McpSession::new(&app);
        let project = build_project(&session, &dir);
        let out = dir.path("cli_blend.mp4");
        let cli = |extra: &[&str]| -> i32 {
            let mut args = vec!["export-video".to_string(), project.clone(), out.clone()];
            args.extend(extra.iter().map(|s| s.to_string()));
            super::run_cli(&args)
        };

        assert_eq!(
            cli(&[
                "--quality",
                "draft",
                "--frame-rate-mode",
                "blend",
                "--loudness-target",
                "-16",
                "--true-peak",
                "-2",
                "--video-bitrate",
                "100",
                "--encoder-preset",
                "veryfast"
            ]),
            0
        );
        assert_eq!(probe(&out, "v:0", "avg_frame_rate"), "30/1");
        assert_eq!(probe(&out, "v:0", "color_primaries"), "bt709");
        // 指定が効いたことを書き出したファイルで測る（この素材は上限なしだと約 170kbps になる）。
        let kbps = probe(&out, "v:0", "bit_rate").parse::<f64>().unwrap() / 1000.0;
        assert!(
            (70.0..=105.0).contains(&kbps),
            "--video-bitrate 100 gave {kbps}kbps"
        );
        let (integrated, peak) = loudness(&out);
        assert!((integrated + 16.0).abs() <= 1.0, "{integrated} LUFS");
        assert!(peak <= -2.0, "{peak} dBTP");

        for &(name, crf, speed) in QUALITIES {
            let choice = ["--quality", name];
            assert_eq!(cli(if name.is_empty() { &[] } else { &choice }), 0);
            check_saved_quality(&out, crf, speed);
        }
        assert_eq!(cli(&["--quality", "master", "--crf", "18"]), 0);
        check_saved_quality(&out, 18, "slow");

        // 不正な値: 既存の同名ファイルは変わらない。
        std::fs::write(&out, b"previous export").unwrap();
        assert_eq!(cli(&["--crf", "abc"]), 2);
        assert_eq!(cli(&["--loudness-target", "loud"]), 2);
        assert_ne!(cli(&["--quality", "ultra"]), 0);
        assert_ne!(cli(&["--crf", "60"]), 0);
        assert_eq!(
            cli(&["--quality"]),
            2,
            "a flag without its value is refused"
        );
        assert_eq!(
            std::fs::read(&out).unwrap(),
            b"previous export",
            "rejected CLI export must not touch the existing file"
        );
    }

    /// エージェントが読む道具一覧の選択肢・範囲が、実際に受け付ける値と食い違わないこと。
    #[test]
    fn export_video_schema_matches_the_accepted_settings() {
        use shitateya_core::features::agent_bridge::domain::default_mcp_tools;
        use shitateya_core::features::timeline::domain::export_encoding::{
            MAX_CRF, MAX_LOUDNESS_TARGET_LUFS, MAX_TRUE_PEAK_DBTP, MAX_VIDEO_BITRATE_KBPS,
            MIN_LOUDNESS_TARGET_LUFS, MIN_TRUE_PEAK_DBTP, MIN_VIDEO_BITRATE_KBPS,
        };
        use shitateya_core::features::timeline::domain::{
            EncoderSpeed, ExportQuality, FrameRateMode, LoudnessPreset,
        };

        let tool = default_mcp_tools()
            .into_iter()
            .find(|tool| tool.name == "export_video")
            .expect("export_video tool");
        let props = &tool.input_schema["properties"];
        let choices = |key: &str| -> Vec<String> {
            props[key]["enum"]
                .as_array()
                .unwrap_or_else(|| panic!("{key} has enum"))
                .iter()
                .map(|v| v.as_str().unwrap().to_string())
                .collect()
        };
        let keys = |list: &[&str]| -> Vec<String> { list.iter().map(|k| k.to_string()).collect() };
        assert!(choices("quality").contains(&"master".to_owned()));
        assert_eq!(choices("quality"), keys(ExportQuality::KEYS));
        assert_eq!(choices("encoder_preset"), keys(EncoderSpeed::KEYS));
        assert_eq!(choices("frame_rate_mode"), keys(FrameRateMode::KEYS));
        assert_eq!(choices("loudness"), keys(LoudnessPreset::KEYS));
        for key in EncoderSpeed::KEYS {
            assert_eq!(EncoderSpeed::parse_key(key).unwrap().as_key(), *key);
        }

        let range = |key: &str| -> (f64, f64) {
            (
                props[key]["minimum"].as_f64().unwrap(),
                props[key]["maximum"].as_f64().unwrap(),
            )
        };
        assert_eq!(range("crf"), (0.0, f64::from(MAX_CRF)));
        assert_eq!(
            range("video_bitrate_kbps"),
            (
                f64::from(MIN_VIDEO_BITRATE_KBPS),
                f64::from(MAX_VIDEO_BITRATE_KBPS)
            )
        );
        assert_eq!(
            range("loudness_target_lufs"),
            (MIN_LOUDNESS_TARGET_LUFS, MAX_LOUDNESS_TARGET_LUFS)
        );
        assert_eq!(
            range("true_peak_dbtp"),
            (MIN_TRUE_PEAK_DBTP, MAX_TRUE_PEAK_DBTP)
        );
    }

    #[test]
    fn mcp_and_cli_avif_export_inference_and_compare_candidates() {
        use std::fs;

        use shitateya_core::features::agent_bridge::application::ports::McpToolExecutorPort;

        use crate::headless::{cli, ShitateyaMcpExecutor};

        let dir = std::env::temp_dir().join(format!(
            "shitateya-headless-avif-973-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let project_path = dir.join("ad.sht");
        let app = ShitateyaApp::default();
        let executor = ShitateyaMcpExecutor::new(&app, "test-headless-avif");

        // Create transparent-capable project and export a small RGBA PNG layer into it
        let src_png = dir.join("banner.png");
        let mut img = image::RgbaImage::new(64, 48);
        for y in 0..48 {
            for x in 0..64 {
                let px = if x < 16 {
                    image::Rgba([0, 0, 0, 0])
                } else {
                    image::Rgba([(x * 4) as u8, (y * 5) as u8, 180, 255])
                };
                img.put_pixel(x, y, px);
            }
        }
        img.save(&src_png).unwrap();

        executor
            .execute_tool(
                "create_project",
                &json!({
                    "project_path": project_path.to_string_lossy(),
                    "name": "AVIF Ad",
                    "width": 64,
                    "height": 48,
                    "background_hex": "#00000000"
                }),
            )
            .unwrap();
        let added = executor
            .execute_tool(
                "add_media_assets",
                &json!({
                    "project_path": project_path.to_string_lossy(),
                    "paths": [src_png.to_string_lossy()]
                }),
            )
            .unwrap();
        assert_eq!(added["added_assets"].as_array().unwrap().len(), 1);
        executor
            .execute_tool(
                "add_layer",
                &json!({
                    "project_path": project_path.to_string_lossy(),
                    "name": "Banner",
                    "kind": "image",
                    "source_path": src_png.to_string_lossy()
                }),
            )
            .unwrap();

        // 1. format omitted infers AVIF from .avif / .AVIF extension (never PNG!)
        let out_avif = dir.join("out.AVIF");
        let exported = executor
            .execute_tool(
                "export_image",
                &json!({
                    "project_path": project_path.to_string_lossy(),
                    "output_path": out_avif.to_string_lossy(),
                    "quality": 75,
                    "speed": 8
                }),
            )
            .unwrap();
        assert_eq!(exported["format"], "avif");
        let bytes = fs::read(&out_avif).unwrap();
        assert!(shitateya_core::shared::image_io::is_avif_bytes(&bytes));

        // 2. Out-of-range quality/speed rejected
        assert!(executor
            .execute_tool(
                "export_image",
                &json!({
                    "project_path": project_path.to_string_lossy(),
                    "output_path": dir.join("bad.avif").to_string_lossy(),
                    "quality": 101
                }),
            )
            .is_err());
        assert!(executor
            .execute_tool(
                "export_image",
                &json!({
                    "project_path": project_path.to_string_lossy(),
                    "output_path": dir.join("bad2.avif").to_string_lossy(),
                    "speed": 0
                }),
            )
            .is_err());

        // 3. compare_image_export_candidates via MCP
        let compared = executor
            .execute_tool(
                "compare_image_export_candidates",
                &json!({
                    "project_path": project_path.to_string_lossy(),
                    "crop": { "x": 0, "y": 0, "width": 64, "height": 48 },
                    "include_preview_base64": false
                }),
            )
            .unwrap();
        let candidates = compared["candidates"].as_array().unwrap();
        assert_eq!(candidates.len(), 6);
        assert_eq!(candidates[1]["label"], "WebP (lossless)");
        assert!(compared["baseline_png_bytes"].as_u64().unwrap() > 0);
        // CLI invalid option rejection
        assert_eq!(
            cli::run_cli(&[
                "export-image".to_string(),
                project_path.to_string_lossy().to_string(),
                dir.join("cli_bad.avif").to_string_lossy().to_string(),
                "--quality".to_string(),
                "0".to_string(),
            ]),
            2
        );
        assert_eq!(
            cli::run_cli(&[
                "compare-export-candidates".to_string(),
                project_path.to_string_lossy().to_string(),
                "--crop".to_string(),
                "bad".to_string(),
            ]),
            2
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn mcp_and_cli_timeline_interchange_roundtrip_and_guards() {
        use std::fs;

        use shitateya_core::features::agent_bridge::application::ports::McpToolExecutorPort;
        use shitateya_core::features::timeline::domain::MAX_INTERCHANGE_BYTES;

        use crate::headless::{cli, ShitateyaMcpExecutor};

        let dir = std::env::temp_dir().join(format!(
            "shitateya-headless-interchange-1222-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let src_project = dir.join("src.sht");
        let dst_project = dir.join("dst.sht");
        let edl_path = dir.join("out.edl");
        let xml_path = dir.join("out.fcpxml");
        let media_path = dir.join("clip_a.mp4");
        fs::write(&media_path, b"fake").unwrap();

        let app = ShitateyaApp::default();
        let executor = ShitateyaMcpExecutor::new(&app, "test-headless-interchange");

        for p in [&src_project, &dst_project] {
            executor
                .execute_tool(
                    "create_project",
                    &json!({
                        "project_path": p.to_string_lossy(),
                        "name": "Interchange Test",
                        "width": 1920,
                        "height": 1080,
                        "fps": 24
                    }),
                )
                .unwrap();
        }

        executor
            .execute_tool(
                "add_timeline_clip",
                &json!({
                    "project_path": src_project.to_string_lossy(),
                    "track_id": "v1",
                    "id": "c1",
                    "name": "Cut 1",
                    "source_path": media_path.to_string_lossy(),
                    "start_ms": 0,
                    "duration_ms": 2000,
                    "source_in_ms": 500
                }),
            )
            .unwrap();
        executor
            .execute_tool(
                "add_timeline_marker",
                &json!({
                    "project_path": src_project.to_string_lossy(),
                    "id": "m1",
                    "time_ms": 1000,
                    "label": "Cue A",
                    "color_hex": "#38bdf8",
                    "kind": "manual"
                }),
            )
            .unwrap();

        // Export both EDL and FCPXML to disk atomically via MCP
        let exp_edl = executor
            .execute_tool(
                "export_timeline_interchange",
                &json!({
                    "project_path": src_project.to_string_lossy(),
                    "format": "edl",
                    "output_path": edl_path.to_string_lossy()
                }),
            )
            .unwrap();
        assert_eq!(exp_edl["summary"]["clip_count"], 1);
        assert_eq!(exp_edl["summary"]["marker_count"], 1);
        assert!(edl_path.is_file());

        let exp_xml = executor
            .execute_tool(
                "export_timeline_interchange",
                &json!({
                    "project_path": src_project.to_string_lossy(),
                    "format": "fcpxml",
                    "output_path": xml_path.to_string_lossy()
                }),
            )
            .unwrap();
        assert_eq!(exp_xml["summary"]["clip_count"], 1);
        assert!(xml_path.is_file());

        // Import into dst_project via input_path (replace_existing defaults to false)
        let imp = executor
            .execute_tool(
                "import_timeline_interchange",
                &json!({
                    "project_path": dst_project.to_string_lossy(),
                    "format": "fcpxml",
                    "input_path": xml_path.to_string_lossy()
                }),
            )
            .unwrap();
        assert_eq!(imp["changed"], true);
        assert_eq!(imp["summary"]["clip_count"], 1);
        assert_eq!(imp["summary"]["marker_count"], 1);

        // Undo / Redo roundtrip on dst_project
        let undone = executor
            .execute_tool(
                "undo_project",
                &json!({ "project_path": dst_project.to_string_lossy() }),
            )
            .unwrap();
        assert_eq!(
            undone["timeline"]["tracks"][0]["clips"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        let redone = executor
            .execute_tool(
                "redo_project",
                &json!({ "project_path": dst_project.to_string_lossy() }),
            )
            .unwrap();
        assert_eq!(
            redone["timeline"]["tracks"][0]["clips"]
                .as_array()
                .unwrap()
                .len(),
            1
        );

        // Reject bad format, mutual exclusion, missing input, oversize file
        let dst_bytes_before = fs::read(&dst_project).unwrap();
        assert!(executor
            .execute_tool(
                "export_timeline_interchange",
                &json!({
                    "project_path": src_project.to_string_lossy(),
                    "format": "EDL"
                }),
            )
            .is_err());
        assert!(executor
            .execute_tool(
                "import_timeline_interchange",
                &json!({
                    "project_path": dst_project.to_string_lossy(),
                    "format": "edl",
                    "content": "TITLE: A\n",
                    "input_path": edl_path.to_string_lossy()
                }),
            )
            .is_err());
        assert!(executor
            .execute_tool(
                "import_timeline_interchange",
                &json!({
                    "project_path": dst_project.to_string_lossy(),
                    "format": "edl"
                }),
            )
            .is_err());
        let huge_path = dir.join("huge.edl");
        fs::write(&huge_path, vec![b'A'; MAX_INTERCHANGE_BYTES + 1]).unwrap();
        assert!(executor
            .execute_tool(
                "import_timeline_interchange",
                &json!({
                    "project_path": dst_project.to_string_lossy(),
                    "format": "edl",
                    "input_path": huge_path.to_string_lossy()
                }),
            )
            .is_err());
        assert_eq!(fs::read(&dst_project).unwrap(), dst_bytes_before);

        // CLI export + invalid format non-zero exit without leaving partial file
        let cli_out = dir.join("cli.edl");
        let cli_bad = dir.join("cli_bad.edl");
        assert_eq!(
            cli::run_cli(&[
                "apply".to_string(),
                src_project.to_string_lossy().to_string(),
                "export_timeline_interchange".to_string(),
                json!({
                    "format": "edl",
                    "output_path": cli_out.to_string_lossy()
                })
                .to_string(),
            ]),
            0
        );
        assert!(cli_out.is_file());
        assert_ne!(
            cli::run_cli(&[
                "apply".to_string(),
                src_project.to_string_lossy().to_string(),
                "export_timeline_interchange".to_string(),
                json!({
                    "format": "INVALID",
                    "output_path": cli_bad.to_string_lossy()
                })
                .to_string(),
            ]),
            0
        );
        assert!(!cli_bad.exists());

        // Export write failure into missing directory leaves no temp residue
        let bad_dir_out = dir.join("no_such_dir").join("fail.edl");
        assert!(executor
            .execute_tool(
                "export_timeline_interchange",
                &json!({
                    "project_path": src_project.to_string_lossy(),
                    "format": "edl",
                    "output_path": bad_dir_out.to_string_lossy()
                }),
            )
            .is_err());

        // Symlink input_path is rejected
        #[cfg(unix)]
        {
            let link_path = dir.join("link.edl");
            std::os::unix::fs::symlink(&edl_path, &link_path).unwrap();
            assert!(executor
                .execute_tool(
                    "import_timeline_interchange",
                    &json!({
                        "project_path": dst_project.to_string_lossy(),
                        "format": "edl",
                        "input_path": link_path.to_string_lossy()
                    }),
                )
                .is_err());
        }

        // B6: Tauri IPC ExportTimelineInterchangeInput defaults include_audio/include_markers to true
        let ipc_in: crate::contracts::ExportTimelineInterchangeInput =
            serde_json::from_value(json!({
                "projectId": "p1",
                "format": "edl"
            }))
            .unwrap();
        assert!(ipc_in.include_audio);
        assert!(ipc_in.include_markers);

        // DF mismatch append (29.97 DF into 24 NDF) is rejected without mutating dst_project
        let df_edl = "TITLE: DF\nFCM: DROP FRAME\n* SHITATEYA_FPS: 30000/1001\n";
        assert!(executor
            .execute_tool(
                "import_timeline_interchange",
                &json!({
                    "project_path": dst_project.to_string_lossy(),
                    "format": "edl",
                    "content": df_edl
                }),
            )
            .is_err());

        let _ = fs::remove_dir_all(&dir);
    }
}
