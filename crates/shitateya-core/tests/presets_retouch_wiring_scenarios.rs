use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::app::{CoreError, ShitateyaApp};
use shitateya_core::features::agent_bridge::application::flows::McpDispatchFlow;
use shitateya_core::features::agent_bridge::application::ports::McpToolExecutorPort;
use shitateya_core::features::agent_bridge::domain::AgentBridgeError;
use shitateya_core::features::presets::application::flows::PresetSearchQuery;
use shitateya_core::features::presets::domain::{
    CubicBezierCurve, CustomMacroInput, PresetCategory, PresetError, PresetParamValue,
    PresetTuningOverrides,
};
use shitateya_core::features::project::domain::{
    BrushStrokeMode, CanvasSelection, CanvasSpec, ColorWheelOffset, ColorWheelsSpec,
    CurveControlPoint, LayerBrushStroke, LayerKind, ProjectToneCurve, SelectionShape,
};
use shitateya_core::features::render::domain::{
    compute_rgb_histogram_from_rgba8, ImageExportFormat,
};
use shitateya_core::features::timeline::domain::{
    ClipColorAdjustment, ClipPlacementMode, ClipTransform, TimelineClip,
};

static SCENARIO_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempWorkspace {
    root: PathBuf,
}

impl TempWorkspace {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_presets_retouch_wiring_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp workspace created");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn save_png(path: &Path, img: &RgbaImage) {
    img.save_with_format(path, ImageFormat::Png)
        .expect("fixture PNG saved");
}

fn decode_png(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .expect("PNG bytes decode")
        .to_rgba8()
}

struct CoreWiringMcpExecutor<'a> {
    app: &'a ShitateyaApp,
}

impl<'a> CoreWiringMcpExecutor<'a> {
    fn new(app: &'a ShitateyaApp) -> Self {
        Self { app }
    }
}

impl McpToolExecutorPort for CoreWiringMcpExecutor<'_> {
    fn execute_tool(&self, tool_name: &str, args: &Value) -> Result<Value, AgentBridgeError> {
        match tool_name {
            "list_presets" => {
                let category = args["category"].as_str().and_then(|c| match c {
                    "transition" => Some(PresetCategory::Transition),
                    "animation" => Some(PresetCategory::Animation),
                    "effect" => Some(PresetCategory::Effect),
                    "color_grade" => Some(PresetCategory::ColorGrade),
                    "crop_mask" => Some(PresetCategory::CropMask),
                    "subtitle_style" => Some(PresetCategory::SubtitleStyle),
                    "audio_mix" => Some(PresetCategory::AudioMix),
                    "macro" => Some(PresetCategory::Macro),
                    _ => None,
                });
                let presets = self
                    .app
                    .search_presets(&PresetSearchQuery {
                        category,
                        tag: args["tag"].as_str().map(str::to_string),
                        text: args["text"].as_str().map(str::to_string),
                        builtin_only: args["builtin_only"].as_bool().unwrap_or(false),
                        custom_only: args["custom_only"].as_bool().unwrap_or(false),
                    })
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "preset_count": presets.len(), "presets": presets }))
            }
            "tune_preset" => {
                let base_id = args["base_preset_id"].as_str().unwrap_or_default();
                let mut overrides = PresetTuningOverrides {
                    new_id: args["new_id"].as_str().map(str::to_string),
                    new_name: args["new_name"].as_str().map(str::to_string),
                    duration_ms: args["duration_ms"].as_u64().map(|v| v as u32),
                    ..PresetTuningOverrides::default()
                };
                if let Some(params) = args["parameter_overrides"].as_object() {
                    for (k, v) in params {
                        if let Some(n) = v.as_f64() {
                            overrides
                                .parameter_overrides
                                .insert(k.clone(), PresetParamValue::number(n));
                        }
                    }
                }
                let tuned = self
                    .app
                    .tune_preset(base_id, &overrides)
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "preset": tuned }))
            }
            "save_custom_macro" => {
                let base_ids: Vec<String> = args["base_preset_ids"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let input = CustomMacroInput {
                    id: args["id"].as_str().unwrap_or_default().to_string(),
                    name: args["name"].as_str().unwrap_or_default().to_string(),
                    description: args["description"].as_str().unwrap_or_default().to_string(),
                    category: Some(PresetCategory::Macro),
                    tags: vec!["batch_macro".to_string()],
                    duration_ms: args["duration_ms"].as_u64().map(|v| v as u32),
                    ..CustomMacroInput::default()
                };
                let saved = self
                    .app
                    .save_custom_macro(input, &base_ids)
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "preset": saved }))
            }
            "create_project" => {
                let path = args["project_path"].as_str().unwrap_or_default();
                let created = self
                    .app
                    .create_project(
                        args["name"].as_str().unwrap_or("Batch").to_string(),
                        CanvasSpec {
                            width: args["width"].as_u64().unwrap_or(160) as u32,
                            height: args["height"].as_u64().unwrap_or(120) as u32,
                            fps: args["fps"].as_u64().unwrap_or(30) as u32,
                            background_hex: args["background_hex"]
                                .as_str()
                                .unwrap_or("#20242a")
                                .to_string(),
                        },
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .save_project_to_path(&created.document.id, path)
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "project_id": created.document.id, "project_path": path }))
            }
            "add_layer" => {
                let path = args["project_path"].as_str().unwrap_or_default();
                let snap = self
                    .app
                    .open_project_from_path(path, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                let updated = self
                    .app
                    .add_layer(
                        &snap.document.id,
                        args["name"].as_str().unwrap_or("Layer").to_string(),
                        LayerKind::Image,
                        args["source_path"].as_str().map(str::to_string),
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .save_project_to_path(&snap.document.id, path)
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "layer_id": updated.document.layers.last().map(|l| l.id.clone()) }))
            }
            "set_tone_curve" => {
                let path = args["project_path"].as_str().unwrap_or_default();
                let snap = self
                    .app
                    .open_project_from_path(path, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                let rgb = args["rgb"]
                    .as_array()
                    .expect("rgb points")
                    .iter()
                    .map(|p| {
                        CurveControlPoint::new(
                            p["x"].as_f64().unwrap_or(0.0),
                            p["y"].as_f64().unwrap_or(0.0),
                        )
                    })
                    .collect();
                let curve = ProjectToneCurve {
                    rgb,
                    ..ProjectToneCurve::default()
                };
                self.app
                    .set_tone_curve(&snap.document.id, curve, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .save_project_to_path(&snap.document.id, path)
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "updated": true }))
            }
            "add_timeline_clip" => {
                let path = args["project_path"].as_str().unwrap_or_default();
                let snap = self
                    .app
                    .open_project_from_path(path, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .add_timeline_clip(
                        &snap.document.id,
                        args["track_id"].as_str().unwrap_or("a_bgm"),
                        TimelineClip {
                            id: args["id"].as_str().unwrap_or("clip_bgm_1").to_string(),
                            name: args["name"].as_str().unwrap_or("BGM").to_string(),
                            source_path: args["source_path"]
                                .as_str()
                                .unwrap_or("/tmp/bgm.wav")
                                .to_string(),
                            start_ms: args["start_ms"].as_u64().unwrap_or(0) as u32,
                            duration_ms: args["duration_ms"].as_u64().unwrap_or(6000) as u32,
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
                self.app
                    .save_project_to_path(&snap.document.id, path)
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "added": true }))
            }
            "set_track_audio_mix" => {
                let path = args["project_path"].as_str().unwrap_or_default();
                let snap = self
                    .app
                    .open_project_from_path(path, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .set_track_audio_mix(
                        &snap.document.id,
                        args["track_id"].as_str().unwrap_or("a_bgm"),
                        args["gain_db"].as_f64().unwrap_or(0.0),
                        args["pan"].as_f64().unwrap_or(0.0),
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .save_project_to_path(&snap.document.id, path)
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "updated": true }))
            }
            "set_clip_audio_mix" => {
                let path = args["project_path"].as_str().unwrap_or_default();
                let snap = self
                    .app
                    .open_project_from_path(path, "agent:mcp")
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .set_clip_audio_mix(
                        &snap.document.id,
                        args["clip_id"].as_str().unwrap_or("clip_bgm_1"),
                        args["audio_gain_db"].as_f64().unwrap_or(0.0),
                        args["fade_in_ms"].as_u64().unwrap_or(0) as u32,
                        args["fade_out_ms"].as_u64().unwrap_or(0) as u32,
                        "agent:mcp",
                    )
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                self.app
                    .save_project_to_path(&snap.document.id, path)
                    .map_err(|e| AgentBridgeError::SyncFailure(e.to_string()))?;
                Ok(json!({ "updated": true }))
            }
            other => Err(AgentBridgeError::InvalidRequest(format!(
                "Unhandled core wiring test tool: {other}"
            ))),
        }
    }
}

#[test]
fn presets_retouch_audio_mix_and_mcp_batch_end_to_end_scenario() {
    let ws = TempWorkspace::new("full_wiring");
    let preset_dir = ws.path("presets");
    let app = ShitateyaApp::with_preset_dir(&preset_dir);

    // 1. Verify MCP catalog advertises 60+ tools including presets, retouch, audio mix, and batch orchestration
    let mcp_tools = app.list_mcp_tools();
    assert!(
        mcp_tools.len() >= 60,
        "expected at least 60 MCP tools, got {}",
        mcp_tools.len()
    );
    let tool_names: HashSet<&str> = mcp_tools.iter().map(|t| t.name.as_str()).collect();
    for expected in [
        "batch_edit",
        "get_editing_recipes",
        "list_presets",
        "tune_preset",
        "save_custom_macro",
        "duplicate_preset",
        "delete_preset",
        "export_preset_json",
        "import_preset_json",
        "set_tone_curve",
        "set_color_wheels",
        "set_selection",
        "clear_selection",
        "append_layer_brush_stroke",
        "clear_layer_brush_strokes",
        "sample_photo_pixel",
        "set_track_audio_mix",
        "set_clip_audio_mix",
    ] {
        assert!(
            tool_names.contains(expected),
            "MCP tool '{expected}' must be registered"
        );
    }

    // 2. Browse 35 built-in presets -> search -> tune -> save custom macro -> JSON round-trip -> persistence
    let all_presets = app.list_presets().expect("35 built-in presets should list");
    assert!(
        all_presets.len() >= 35,
        "expected >= 35 built-in presets, got {}",
        all_presets.len()
    );

    let whip_matches = app
        .search_presets(&PresetSearchQuery {
            category: Some(PresetCategory::Transition),
            tag: Some("whip".to_string()),
            ..PresetSearchQuery::default()
        })
        .expect("preset search succeeds");
    assert!(whip_matches
        .iter()
        .any(|p| p.id == "builtin_transition_whip_zoom_in"));

    let mut param_overrides = BTreeMap::new();
    param_overrides.insert("zoom_peak".to_string(), PresetParamValue::number(1.55));
    let tuned = app
        .tune_preset(
            "builtin_transition_whip_zoom_in",
            &PresetTuningOverrides {
                new_id: Some("custom_fast_whip".to_string()),
                new_name: Some("高速ホイップズーム".to_string()),
                duration_ms: Some(320),
                curve: Some(CubicBezierCurve::WHIP_SNAP),
                parameter_overrides: param_overrides,
                ..PresetTuningOverrides::default()
            },
        )
        .expect("preset tuning succeeds");
    assert_eq!(tuned.id, "custom_fast_whip");
    assert_eq!(tuned.duration_ms, Some(320));
    assert!(!tuned.is_builtin);

    let saved_macro = app
        .save_custom_macro(
            CustomMacroInput {
                id: "macro_reels_opener".to_string(),
                name: "縦動画オープニング一括演出".to_string(),
                description: "ホイップズームと暗所救済ルックを組み合わせた独自マクロ".to_string(),
                category: Some(PresetCategory::Macro),
                tags: vec!["reels".to_string(), "opener".to_string()],
                duration_ms: Some(450),
                curve: Some(CubicBezierCurve::OVERSHOOT_POP),
                ..CustomMacroInput::default()
            },
            &[
                "builtin_transition_whip_zoom_in".to_string(),
                "builtin_look_bright_vivid_rescue".to_string(),
            ],
        )
        .expect("custom macro persists");
    assert_eq!(saved_macro.id, "macro_reels_opener");
    assert!(saved_macro.color_grade.is_some());

    let duplicated = app
        .duplicate_preset(
            "macro_reels_opener",
            "macro_reels_opener_v2".to_string(),
            Some("縦動画オープニング v2".to_string()),
        )
        .expect("preset duplicates");
    assert_eq!(duplicated.id, "macro_reels_opener_v2");

    let exported_json = app
        .export_preset_json("macro_reels_opener")
        .expect("preset exports to JSON");
    let imported = app
        .import_preset_json(
            &exported_json,
            Some("macro_reels_imported".to_string()),
            false,
        )
        .expect("preset imports from JSON");
    assert_eq!(imported.id, "macro_reels_imported");

    // Built-in presets remain protected from deletion while custom macros can be deleted
    assert!(matches!(
        app.delete_preset("builtin_transition_cross_dissolve"),
        Err(CoreError::Preset(PresetError::BuiltinProtected(_)))
    ));
    app.delete_preset("macro_reels_opener_v2")
        .expect("custom macro deletes");

    // Reopen preset directory from a fresh ShitateyaApp to verify JSON file persistence
    let reopened_presets_app = ShitateyaApp::with_preset_dir(&preset_dir);
    let custom_only = reopened_presets_app
        .search_presets(&PresetSearchQuery {
            custom_only: true,
            ..PresetSearchQuery::default()
        })
        .expect("persisted custom macros reload");
    let custom_ids: HashSet<&str> = custom_only.iter().map(|p| p.id.as_str()).collect();
    assert!(custom_ids.contains("macro_reels_opener"));
    assert!(custom_ids.contains("macro_reels_imported"));
    assert!(!custom_ids.contains("macro_reels_opener_v2"));

    // 3. Create Photo project with real mid-gray PNG -> tone curve + selection + paint & mask brush -> real pixel verification
    let created = app
        .create_project(
            "Retouch Wiring Studio".to_string(),
            CanvasSpec {
                width: 120,
                height: 80,
                fps: 30,
                background_hex: "#102040".to_string(),
            },
            "gui",
        )
        .expect("project created");
    let project_id = created.document.id.clone();

    let mut gray_img = RgbaImage::new(120, 80);
    for px in gray_img.pixels_mut() {
        *px = Rgba([128, 128, 128, 255]);
    }
    let photo_path = ws.path("mid_gray.png");
    save_png(&photo_path, &gray_img);

    let after_layer = app
        .add_layer(
            &project_id,
            "Mid Gray Base".to_string(),
            LayerKind::Image,
            Some(photo_path.to_string_lossy().into_owned()),
            "gui",
        )
        .expect("base image layer added");
    let layer_id = after_layer.document.layers[0].id.clone();

    let baseline_pixel = app
        .sample_photo_pixel(&project_id, 20, 40)
        .expect("baseline eyedropper samples pixel");
    assert_eq!(baseline_pixel, [128, 128, 128, 255]);

    // Set a left-half rectangular selection and apply a bright midtone lift tone curve
    app.set_selection(
        &project_id,
        CanvasSelection {
            shape: SelectionShape::Rectangle,
            x: 0.0,
            y: 0.0,
            width: 60.0,
            height: 80.0,
            feather_px: 0.0,
            inverted: false,
        },
        "gui",
    )
    .expect("selection applied");

    app.set_tone_curve(
        &project_id,
        ProjectToneCurve {
            rgb: vec![
                CurveControlPoint::new(0.0, 0.0),
                CurveControlPoint::new(0.5, 0.80),
                CurveControlPoint::new(1.0, 1.0),
            ],
            ..ProjectToneCurve::default()
        },
        "gui",
    )
    .expect("tone curve applied");

    // Inside selection (x=20) should be strongly lifted (~204), while outside selection (x=100) stays ~128!
    let inside_curved = app
        .sample_photo_pixel(&project_id, 20, 40)
        .expect("inside selection pixel sampled");
    let outside_curved = app
        .sample_photo_pixel(&project_id, 100, 40)
        .expect("outside selection pixel sampled");
    assert!(
        inside_curved[0] > 185,
        "inside selection should be brightened by tone curve, got {inside_curved:?}"
    );
    assert!(
        (i16::from(outside_curved[0]) - 128).abs() <= 2,
        "outside selection must remain untouched, got {outside_curved:?}"
    );

    // Clear selection and apply warm Gain color wheel -> R > B across the whole frame
    app.clear_selection(&project_id, "gui")
        .expect("selection cleared");
    app.set_color_wheels(
        &project_id,
        ColorWheelsSpec {
            lift: ColorWheelOffset::default(),
            gamma: ColorWheelOffset {
                r: 0.25,
                g: 0.0,
                b: -0.25,
                luma: 0.0,
            },
            gain: ColorWheelOffset::default(),
        },
        "gui",
    )
    .expect("color wheels applied");
    let warmed_pixel = app
        .sample_photo_pixel(&project_id, 100, 40)
        .expect("warmed pixel sampled");
    assert!(
        warmed_pixel[0] > warmed_pixel[1]
            && warmed_pixel[1] > warmed_pixel[2]
            && warmed_pixel[0] >= warmed_pixel[2] + 10,
        "warm color wheel gamma should raise R > G > B, got {warmed_pixel:?}"
    );

    // Paint bright red stroke at (30, 40) and MaskHide stroke at (90, 40) exposing dark blue canvas background #102040
    app.append_layer_brush_stroke(
        &project_id,
        &layer_id,
        LayerBrushStroke {
            id: "stroke_red_paint".to_string(),
            mode: BrushStrokeMode::Paint,
            color_hex: "#ff1010".to_string(),
            radius_px: 12.0,
            hardness: 1.0,
            opacity: 1.0,
            points: vec![(30.0, 40.0)],
            selection: None,
        },
        "gui",
    )
    .expect("paint brush stroke appended");

    app.append_layer_brush_stroke(
        &project_id,
        &layer_id,
        LayerBrushStroke {
            id: "stroke_mask_hide".to_string(),
            mode: BrushStrokeMode::MaskHide,
            color_hex: "#000000".to_string(),
            radius_px: 12.0,
            hardness: 1.0,
            opacity: 1.0,
            points: vec![(90.0, 40.0)],
            selection: None,
        },
        "gui",
    )
    .expect("mask hide stroke appended");

    // Verify rendered preview PNG, exported PNG, eyedropper, and histogram all agree pixel-for-pixel
    let preview = app
        .render_project_preview(&project_id)
        .expect("retouch preview renders");
    let preview_img = decode_png(&preview.bytes);
    let export_png_path = ws.path("retouch_final.png");
    let exported = app
        .export_project_image(
            &project_id,
            export_png_path.to_str().expect("utf8 path"),
            ImageExportFormat::Png,
        )
        .expect("retouch PNG exports");
    assert_eq!((exported.width, exported.height), (120, 80));

    let disk_img = image::open(&export_png_path)
        .expect("exported PNG opens")
        .to_rgba8();
    assert_eq!(preview_img.as_raw(), disk_img.as_raw());

    let paint_px = disk_img.get_pixel(30, 40).0;
    assert!(
        paint_px[0] > 210 && paint_px[1] < 90,
        "red paint stroke must render into final PNG at (30,40), got {paint_px:?}"
    );
    let masked_px = disk_img.get_pixel(90, 40).0;
    assert!(
        masked_px[2] > masked_px[0],
        "mask hide stroke at (90,40) must reveal blue-tinted background, got {masked_px:?}"
    );
    assert_eq!(
        app.sample_photo_pixel(&project_id, 30, 40)
            .expect("eyedropper matches paint stroke"),
        paint_px
    );

    let hist = app
        .get_photo_histogram(&project_id)
        .expect("retouch histogram computes");
    let ref_hist =
        compute_rgb_histogram_from_rgba8(disk_img.as_raw()).expect("reference histogram computes");
    assert_eq!(hist.r, ref_hist.r);
    assert_eq!(hist.g, ref_hist.g);
    assert_eq!(hist.b, ref_hist.b);

    // Clear brush strokes restores unmasked gray/warmed surface
    app.clear_layer_brush_strokes(&project_id, &layer_id, "gui")
        .expect("brush strokes cleared");
    let restored_px = app
        .sample_photo_pixel(&project_id, 30, 40)
        .expect("restored pixel sampled");
    assert_ne!(restored_px, paint_px);

    // 4. Timeline track & clip audio mix (gain_db, pan, audio_gain_db, fade_in_ms, fade_out_ms)
    app.add_timeline_clip(
        &project_id,
        "a_bgm",
        TimelineClip {
            id: "clip_bgm_theme".to_string(),
            name: "BGM Theme".to_string(),
            source_path: "/tmp/bgm.wav".to_string(),
            start_ms: 0,
            duration_ms: 8_000,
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
        "gui",
    )
    .expect("BGM clip added");

    let after_track_mix = app
        .set_track_audio_mix(&project_id, "a_bgm", -4.5, -0.35, "gui")
        .expect("track audio mix updated");
    let bgm_track = after_track_mix
        .tracks
        .iter()
        .find(|t| t.id == "a_bgm")
        .expect("a_bgm track");
    assert!((bgm_track.gain_db - (-4.5)).abs() < 1e-6);
    assert!((bgm_track.pan - (-0.35)).abs() < 1e-6);

    let after_clip_mix = app
        .set_clip_audio_mix(&project_id, "clip_bgm_theme", -2.0, 600, 1_200, "gui")
        .expect("clip audio mix updated");
    let bgm_clip = &after_clip_mix
        .tracks
        .iter()
        .find(|t| t.id == "a_bgm")
        .expect("a_bgm track")
        .clips[0];
    assert!((bgm_clip.audio_gain_db - (-2.0)).abs() < 1e-6);
    assert_eq!(bgm_clip.fade_in_ms, 600);
    assert_eq!(bgm_clip.fade_out_ms, 1_200);

    // 5. MCP batch_edit sequential execution combining presets, retouch, and audio mix
    let batch_sht_path = ws.path("batch_flow.sht");
    let batch_path_str = batch_sht_path.to_string_lossy().to_string();
    let batch_app = ShitateyaApp::with_in_memory_presets();
    let executor = CoreWiringMcpExecutor::new(&batch_app);
    let flow = McpDispatchFlow::new("shitateya", "0.0.3", &executor);

    let recipes_resp = flow
        .handle_json_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": { "name": "get_editing_recipes", "arguments": {} }
            })
            .to_string(),
        )
        .expect("get_editing_recipes responds");
    assert_eq!(recipes_resp["result"]["isError"], false);
    assert_eq!(
        recipes_resp["result"]["structuredContent"]["recipe_count"],
        5
    );

    let batch_resp = flow
        .handle_json_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "batch_edit",
                    "arguments": {
                        "project_path": batch_path_str,
                        "steps": [
                            {
                                "label": "Search transition presets",
                                "tool": "list_presets",
                                "arguments": { "category": "transition", "tag": "whip" }
                            },
                            {
                                "label": "Tune whip zoom",
                                "tool": "tune_preset",
                                "arguments": {
                                    "base_preset_id": "builtin_transition_whip_zoom_in",
                                    "new_id": "custom_batch_whip",
                                    "duration_ms": 350
                                }
                            },
                            {
                                "label": "Save macro",
                                "tool": "save_custom_macro",
                                "arguments": {
                                    "id": "macro_batch_combo",
                                    "name": "Batch Combo Macro",
                                    "base_preset_ids": ["builtin_transition_whip_zoom_in"]
                                }
                            },
                            {
                                "label": "Create project",
                                "tool": "create_project",
                                "arguments": { "name": "Batch Wired Studio", "width": 120, "height": 80, "fps": 30 }
                            },
                            {
                                "label": "Add gray photo layer",
                                "tool": "add_layer",
                                "arguments": { "name": "Base", "source_path": photo_path.to_string_lossy() }
                            },
                            {
                                "label": "Set tone curve",
                                "tool": "set_tone_curve",
                                "arguments": {
                                    "rgb": [
                                        { "x": 0.0, "y": 0.0 },
                                        { "x": 0.5, "y": 0.75 },
                                        { "x": 1.0, "y": 1.0 }
                                    ]
                                }
                            },
                            {
                                "label": "Add BGM clip",
                                "tool": "add_timeline_clip",
                                "arguments": {
                                    "track_id": "a_bgm",
                                    "id": "clip_batch_bgm",
                                    "name": "Batch BGM",
                                    "source_path": "/tmp/bgm.wav",
                                    "start_ms": 0,
                                    "duration_ms": 5000
                                }
                            },
                            {
                                "label": "Set track audio mix",
                                "tool": "set_track_audio_mix",
                                "arguments": { "track_id": "a_bgm", "gain_db": -3.0, "pan": 0.25 }
                            },
                            {
                                "label": "Set clip audio fade",
                                "tool": "set_clip_audio_mix",
                                "arguments": {
                                    "clip_id": "clip_batch_bgm",
                                    "audio_gain_db": -1.5,
                                    "fade_in_ms": 400,
                                    "fade_out_ms": 800
                                }
                            }
                        ]
                    }
                }
            })
            .to_string(),
        )
        .expect("batch_edit executes");
    assert_eq!(
        batch_resp["result"]["isError"], false,
        "batch_edit failed: {batch_resp}"
    );
    assert_eq!(
        batch_resp["result"]["structuredContent"]["succeeded_count"],
        9
    );
    assert_eq!(batch_resp["result"]["structuredContent"]["failed_count"], 0);

    // Reload the batch-produced .sht and confirm all retouch & audio mix settings persisted
    let verify_app = ShitateyaApp::with_in_memory_presets();
    let reloaded = verify_app
        .open_project_from_path(&batch_path_str, "gui")
        .expect("batch .sht reopens");
    assert!(!reloaded.document.tone_curve.is_identity());
    let brightened = verify_app
        .sample_photo_pixel(&reloaded.document.id, 60, 40)
        .expect("reloaded batch pixel sampled");
    assert!(
        brightened[0] > 175,
        "tone curve saved by batch_edit must affect rendered pixels, got {brightened:?}"
    );
    let reloaded_tl = verify_app
        .get_timeline(&reloaded.document.id)
        .expect("reloaded timeline");
    let reloaded_bgm = reloaded_tl
        .tracks
        .iter()
        .find(|t| t.id == "a_bgm")
        .expect("a_bgm track");
    assert!((reloaded_bgm.gain_db - (-3.0)).abs() < 1e-6);
    assert!((reloaded_bgm.pan - 0.25).abs() < 1e-6);
    assert_eq!(reloaded_bgm.clips[0].fade_in_ms, 400);
    assert_eq!(reloaded_bgm.clips[0].fade_out_ms, 800);
}
