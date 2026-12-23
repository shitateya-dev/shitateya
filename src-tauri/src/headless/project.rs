//! Project lifecycle, media assets, asset relinking, export, preflight,
//! editing recipes, undo/redo, and atomic `batch_edit` MCP tools.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{json, Map, Value};
use shitateya_core::features::agent_bridge::application::ports::McpToolExecutorPort;
use shitateya_core::features::agent_bridge::domain::{
    build_editing_recipes, format_batch_step_entry, validate_batch_edit_envelope,
    validate_batch_plan, AgentBridgeError, BatchOperationPlan, EditingRecipeCategory,
    PreflightIssue, PreflightSeverity,
};
use shitateya_core::features::project::domain::asset_links::{
    AssetMove, AssetRelinkRequest, MultiProjectBundleRequest,
};
use shitateya_core::features::project::domain::{normalize_project_save_path, CanvasSpec};
use shitateya_core::features::render::domain::{
    CompareCropRect, ExportCandidateSpec, ExportComparisonRequest, ImageExportFormat,
    ImageExportOptions,
};
use shitateya_core::features::timeline::domain::export_encoding::MAX_CRF;
use shitateya_core::features::timeline::domain::{
    EncoderSpeed, ExportQuality, FrameRateMode, LoudnessPreset, VideoEncodingSettings,
    VideoExportSpec,
};

use super::args::{
    json_type_name, opt_array, opt_bool, opt_str, opt_u32, parse_mix_preset,
    project_bundle_response, req_string_vec, required_str, strict_choice, strict_number,
    strict_unsigned, validate_f64_range, validate_object_keys,
};
use super::{
    load_project_bundle, read_file_fingerprint, resolve_headless_project_path, LoadedSession,
    ShitateyaMcpExecutor,
};

pub(super) fn try_execute_stateless(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    args: &Map<String, Value>,
    arguments: &Value,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "create_project" => executor.tool_create_project(args),
        "get_editing_recipes" => executor.tool_get_editing_recipes(args),
        "batch_edit" => executor.tool_batch_edit(arguments),
        "bundle_projects" => executor.tool_bundle_projects(args),
        "extract_bundle_project" => executor.tool_extract_bundle_project(args),
        _ => return None,
    })
}

pub(super) fn try_execute(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    project_path: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "inspect_project" => executor.tool_inspect_project(project_path),
        "preflight_project" => executor.tool_preflight_project(project_path),
        "add_media_assets" => executor.tool_add_media_assets(project_path, args),
        "remove_media_asset" => executor.tool_remove_media_asset(project_path, args),
        "undo_project" => executor.tool_undo_or_redo(project_path, true),
        "redo_project" => executor.tool_undo_or_redo(project_path, false),
        "export_image" => executor.tool_export_image(project_path, args),
        "compare_image_export_candidates" => {
            executor.tool_compare_image_export_candidates(project_path, args)
        }
        "export_psd" => executor.tool_export_psd(project_path, args),
        "export_video" => executor.tool_export_video(project_path, args),
        "list_missing_assets" => executor.tool_list_missing_assets(project_path),
        "collect_project_assets" => executor.tool_collect_project_assets(project_path),
        "relink_missing_assets" => executor.tool_relink_missing_assets(project_path, args),
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_create_project(&self, args: &Map<String, Value>) -> Result<Value, AgentBridgeError> {
        let requested_path = opt_str(args, "project_path")?;
        let name = opt_str(args, "name")?
            .unwrap_or("Untitled Project")
            .to_string();
        let canvas = CanvasSpec {
            width: opt_u32(args, "width")?.unwrap_or(1920),
            height: opt_u32(args, "height")?.unwrap_or(1080),
            fps: opt_u32(args, "fps")?.unwrap_or(30),
            background_hex: opt_str(args, "background_hex")?
                .unwrap_or("#18191c")
                .to_string(),
        };
        validate_f64_range("width", f64::from(canvas.width), 1.0, 16_384.0, Some("px"))?;
        validate_f64_range(
            "height",
            f64::from(canvas.height),
            1.0,
            16_384.0,
            Some("px"),
        )?;
        validate_f64_range("fps", f64::from(canvas.fps), 1.0, 240.0, Some("fps"))?;
        let resolved_path = self
            .app
            .resolve_new_project_save_path(requested_path, &name)
            .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
        let created = self
            .app
            .create_project(name, canvas, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) =
            self.persist_session(&resolved_path, &created.document.id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_inspect_project(&self, project_path: &str) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let snapshot = self
            .app
            .get_project(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let missing_assets = self
            .app
            .list_missing_assets(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let mut response = project_bundle_response(project_path, &snapshot, &timeline);
        response["missing_assets"] = json!(missing_assets);
        Ok(response)
    }

    fn tool_preflight_project(&self, project_path: &str) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let report = self
            .app
            .preflight_project(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let warnings: Vec<&PreflightIssue> = report
            .issues
            .iter()
            .filter(|issue| issue.severity == PreflightSeverity::Warning)
            .collect();
        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "ok": report.ok,
            "error_count": report.error_count,
            "warning_count": report.warning_count,
            "issues": report.issues,
            "warnings": warnings,
        }))
    }

    fn tool_add_media_assets(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let paths = req_string_vec(args, "paths")?;
        let project_id = self.ensure_loaded(project_path)?;
        let (_, added) = self
            .app
            .add_media_assets(&project_id, &paths, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("added_assets".to_string(), json!(added));
        }
        Ok(resp)
    }

    fn tool_remove_media_asset(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let asset_id = required_str(args, "asset_id")?;
        self.app
            .remove_media_asset(&project_id, asset_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_undo_or_redo(
        &self,
        project_path: &str,
        is_undo: bool,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let res = if is_undo {
            self.app.undo(&project_id, &self.source)
        } else {
            self.app.redo(&project_id, &self.source)
        };
        res.map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_export_image(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let output_path = required_str(args, "output_path")?;
        let format = match opt_str(args, "format")? {
            Some(fmt) => parse_image_format(fmt)?,
            None => infer_image_format(output_path),
        };
        let quality = match strict_unsigned(args, "quality")? {
            Some(q) => {
                let q = u8::try_from(q).map_err(|_| {
                    AgentBridgeError::InvalidRequest(format!(
                        "quality must be an integer within 1..=100 (got {q})"
                    ))
                })?;
                if !(1..=100).contains(&q) {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "quality must be an integer within 1..=100 (got {q})"
                    )));
                }
                Some(q)
            }
            None => None,
        };
        let speed = match strict_unsigned(args, "speed")? {
            Some(s) => {
                let s = u8::try_from(s).map_err(|_| {
                    AgentBridgeError::InvalidRequest(format!(
                        "speed must be an integer within 1..=10 (got {s})"
                    ))
                })?;
                if !(1..=10).contains(&s) {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "speed must be an integer within 1..=10 (got {s})"
                    )));
                }
                Some(s)
            }
            None => None,
        };
        let options = ImageExportOptions {
            quality,
            speed,
            ..ImageExportOptions::default()
        };
        let project_id = self.ensure_loaded(project_path)?;
        let result = self
            .app
            .export_project_image_with_options(&project_id, output_path, format, &options)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        serde_json::to_value(result).map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))
    }

    fn tool_compare_image_export_candidates(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let target_max_bytes = strict_unsigned(args, "target_max_bytes")?;
        let require_alpha = opt_bool(args, "require_alpha")?;
        let include_preview_base64 = opt_bool(args, "include_preview_base64")?.unwrap_or(true);
        let out_dir = opt_str(args, "out_dir")?.map(str::to_string);

        let crop = match args.get("crop") {
            None | Some(Value::Null) => None,
            Some(Value::Object(obj)) => {
                let x = strict_unsigned(obj, "x")?.ok_or_else(|| {
                    AgentBridgeError::InvalidRequest("crop.x is required".to_string())
                })?;
                let y = strict_unsigned(obj, "y")?.ok_or_else(|| {
                    AgentBridgeError::InvalidRequest("crop.y is required".to_string())
                })?;
                let width = strict_unsigned(obj, "width")?.ok_or_else(|| {
                    AgentBridgeError::InvalidRequest("crop.width is required".to_string())
                })?;
                let height = strict_unsigned(obj, "height")?.ok_or_else(|| {
                    AgentBridgeError::InvalidRequest("crop.height is required".to_string())
                })?;
                Some(CompareCropRect {
                    x: u32::try_from(x).map_err(|_| {
                        AgentBridgeError::InvalidRequest("crop.x exceeds u32".to_string())
                    })?,
                    y: u32::try_from(y).map_err(|_| {
                        AgentBridgeError::InvalidRequest("crop.y exceeds u32".to_string())
                    })?,
                    width: u32::try_from(width).map_err(|_| {
                        AgentBridgeError::InvalidRequest("crop.width exceeds u32".to_string())
                    })?,
                    height: u32::try_from(height).map_err(|_| {
                        AgentBridgeError::InvalidRequest("crop.height exceeds u32".to_string())
                    })?,
                })
            }
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "crop must be an object (got {})",
                    json_type_name(other)
                )));
            }
        };

        let candidates = match opt_array(args, "candidates")? {
            None => None,
            Some(items) => {
                let mut parsed = Vec::with_capacity(items.len());
                for (i, item) in items.iter().enumerate() {
                    let obj = item.as_object().ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(format!(
                            "candidates[{i}] must be an object"
                        ))
                    })?;
                    let fmt_str = required_str(obj, "format")?;
                    let format = parse_image_format(fmt_str)?;
                    let label = opt_str(obj, "label")?.map(str::to_string);
                    let quality = match strict_unsigned(obj, "quality")? {
                        Some(q) => {
                            let q = u8::try_from(q).map_err(|_| {
                                AgentBridgeError::InvalidRequest(format!(
                                    "candidates[{i}].quality must be within 1..=100"
                                ))
                            })?;
                            if !(1..=100).contains(&q) {
                                return Err(AgentBridgeError::InvalidRequest(format!(
                                    "candidates[{i}].quality must be within 1..=100 (got {q})"
                                )));
                            }
                            Some(q)
                        }
                        None => None,
                    };
                    let speed = match strict_unsigned(obj, "speed")? {
                        Some(s) => {
                            let s = u8::try_from(s).map_err(|_| {
                                AgentBridgeError::InvalidRequest(format!(
                                    "candidates[{i}].speed must be within 1..=10"
                                ))
                            })?;
                            if !(1..=10).contains(&s) {
                                return Err(AgentBridgeError::InvalidRequest(format!(
                                    "candidates[{i}].speed must be within 1..=10 (got {s})"
                                )));
                            }
                            Some(s)
                        }
                        None => None,
                    };
                    parsed.push(ExportCandidateSpec {
                        label,
                        format,
                        quality,
                        speed,
                    });
                }
                Some(parsed)
            }
        };

        let request = ExportComparisonRequest {
            candidates,
            target_max_bytes,
            crop,
            require_alpha,
            include_preview_base64,
            out_dir,
        };
        let project_id = self.ensure_loaded(project_path)?;
        let result = self
            .app
            .compare_project_export_candidates(&project_id, &request)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        serde_json::to_value(result).map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))
    }

    fn tool_export_psd(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let output_path = required_str(args, "output_path")?;
        let project_id = self.ensure_loaded(project_path)?;
        let result = self
            .app
            .export_project_psd(&project_id, output_path)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        serde_json::to_value(result).map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))
    }

    fn tool_export_video(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let output_path = required_str(args, "output_path")?.to_string();
        let width_opt = opt_u32(args, "width")?;
        let height_opt = opt_u32(args, "height")?;
        let fps_opt = opt_u32(args, "fps")?;
        let mix_preset_opt = match opt_str(args, "mix_preset")? {
            Some(key) => Some(parse_mix_preset(key)?),
            None => None,
        };
        let include_subtitles = opt_bool(args, "include_subtitles")?.unwrap_or(true);
        let settings = parse_video_encoding_settings(args)?;

        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let spec = VideoExportSpec {
            output_path,
            width: width_opt.unwrap_or(timeline.width),
            height: height_opt.unwrap_or(timeline.height),
            fps: fps_opt.unwrap_or(timeline.fps),
            mix_preset: mix_preset_opt.unwrap_or(timeline.active_mix_preset),
            include_subtitles,
        };
        let outcome = self
            .app
            .export_video_with_encoding(&project_id, &spec, &settings)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        serde_json::to_value(outcome).map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))
    }

    fn tool_get_editing_recipes(
        &self,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let mut recipes = build_editing_recipes();

        if let Some(category_raw) = opt_str(args, "category")? {
            let trimmed = category_raw.trim();
            if !trimmed.is_empty() {
                let category = EditingRecipeCategory::parse_key(trimmed).ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "Invalid recipe category '{trimmed}'; expected photo, timeline, audio, or subtitle"
                    ))
                })?;
                recipes.retain(|recipe| recipe.category == category);
            }
        }

        if let Some(recipe_id_raw) = opt_str(args, "recipe_id")? {
            let trimmed = recipe_id_raw.trim();
            if !trimmed.is_empty() {
                recipes.retain(|recipe| recipe.id == trimmed);
                if recipes.is_empty() {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "Unknown editing recipe_id '{trimmed}'"
                    )));
                }
            }
        }

        Ok(json!({
            "recipe_count": recipes.len(),
            "recipes": recipes,
        }))
    }

    pub(super) fn tool_batch_edit(&self, arguments: &Value) -> Result<Value, AgentBridgeError> {
        let response_mode = validate_batch_edit_envelope(arguments)?;

        let plan: BatchOperationPlan =
            serde_json::from_value(arguments.clone()).map_err(|err| {
                AgentBridgeError::InvalidRequest(format!("Invalid batch_edit plan: {err}"))
            })?;
        let available_tools = self.app.list_mcp_tools();
        let validated = validate_batch_plan(&plan, &available_tools)?;

        if validated.dry_run {
            return Ok(json!({
                "dry_run": true,
                "valid": true,
                "response_mode": response_mode,
                "project_path": validated.project_path,
                "stop_on_error": validated.stop_on_error,
                "step_count": validated.step_count,
                "steps": validated.steps,
            }));
        }

        let snapshots = if validated.stop_on_error {
            capture_batch_project_snapshots(self.app, &validated)?
        } else {
            Vec::new()
        };

        let mut results = Vec::with_capacity(validated.steps.len());
        let mut succeeded_count = 0usize;
        let mut failed_count = 0usize;

        for step in &validated.steps {
            match self.execute_tool(&step.tool, &step.arguments) {
                Ok(payload) => {
                    succeeded_count += 1;
                    results.push(format_batch_step_entry(
                        response_mode,
                        step.index,
                        step.label.as_deref(),
                        &step.tool,
                        &payload,
                    ));
                }
                Err(err) => {
                    failed_count += 1;
                    if validated.stop_on_error {
                        self.rollback_batch_snapshots(&snapshots)?;
                        return Err(AgentBridgeError::BatchRolledBack {
                            failed_step_index: step.index,
                            failed_tool: step.tool.clone(),
                            rolled_back_steps: succeeded_count,
                            error: err.to_string(),
                        });
                    }
                    results.push(json!({
                        "index": step.index,
                        "label": step.label,
                        "tool": step.tool,
                        "status": "error",
                        "error": err.to_string(),
                    }));
                }
            }
        }

        Ok(json!({
            "committed": failed_count == 0,
            "rolled_back": false,
            "dry_run": false,
            "response_mode": response_mode,
            "project_path": validated.project_path,
            "step_count": validated.step_count,
            "executed_count": results.len(),
            "succeeded_count": succeeded_count,
            "failed_count": failed_count,
            "results": results,
        }))
    }

    fn rollback_batch_snapshots(
        &self,
        snapshots: &[BatchProjectSnapshot],
    ) -> Result<(), AgentBridgeError> {
        for snap in snapshots {
            match &snap.pre_bytes {
                Some(bytes) => {
                    atomic_write_bytes(&snap.canonical_path, bytes)?;
                    let (restored, _) =
                        load_project_bundle(self.app, &snap.canonical_path, &self.source)
                            .map_err(AgentBridgeError::SyncFailure)?;
                    let fp = read_file_fingerprint(&snap.canonical_path)
                        .map_err(AgentBridgeError::SyncFailure)?;
                    let mut guard = self.sessions.lock().map_err(|_| {
                        AgentBridgeError::SyncFailure("MCP session lock poisoned".to_string())
                    })?;
                    for alias in &snap.session_keys {
                        guard.insert(
                            alias.clone(),
                            LoadedSession {
                                project_id: restored.document.id.clone(),
                                fingerprint: fp.clone(),
                            },
                        );
                    }
                }
                None => {
                    if Path::new(&snap.canonical_path).exists() {
                        fs::remove_file(&snap.canonical_path).map_err(|err| {
                            AgentBridgeError::SyncFailure(format!(
                                "Failed to remove newly created project '{}' during rollback: {err}",
                                snap.canonical_path
                            ))
                        })?;
                    }
                    let mut guard = self.sessions.lock().map_err(|_| {
                        AgentBridgeError::SyncFailure("MCP session lock poisoned".to_string())
                    })?;
                    for alias in &snap.session_keys {
                        guard.remove(alias);
                    }
                }
            }
        }
        Ok(())
    }

    fn tool_list_missing_assets(&self, project_path: &str) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let missing = self
            .app
            .list_missing_assets(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        Ok(json!({
            "project_path": project_path,
            "missing_count": missing.len(),
            "missing": missing,
        }))
    }

    fn tool_collect_project_assets(&self, project_path: &str) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let report = self
            .app
            .collect_project_assets(&project_id, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (_, _, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut response = json!(report);
        response["project_path"] = json!(saved_path);
        Ok(response)
    }

    fn tool_bundle_projects(&self, args: &Map<String, Value>) -> Result<Value, AgentBridgeError> {
        let project_files = req_string_vec(args, "project_files")?;
        let output_dir = required_str(args, "output_dir")?.to_string();
        let excluded_non_redistributable_paths = match opt_array(
            args,
            "excluded_non_redistributable_paths",
        )? {
            Some(items) => {
                let mut out = Vec::with_capacity(items.len());
                for (idx, item) in items.iter().enumerate() {
                    let text = item.as_str().ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(format!(
                            "parameter 'excluded_non_redistributable_paths[{idx}]' must be a string, got {} {item}",
                            json_type_name(item)
                        ))
                    })?;
                    out.push(text.to_string());
                }
                out
            }
            None => Vec::new(),
        };
        let request = MultiProjectBundleRequest {
            project_files,
            output_dir,
            excluded_non_redistributable_paths,
        };
        let report = self
            .app
            .bundle_projects(&request)
            .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
        serde_json::to_value(report).map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))
    }

    fn tool_extract_bundle_project(
        &self,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let bundled_project_path = required_str(args, "bundled_project_path")?;
        let output_dir = required_str(args, "output_dir")?;
        let report = self
            .app
            .extract_bundle_project(bundled_project_path, output_dir)
            .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
        serde_json::to_value(report).map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))
    }

    fn tool_relink_missing_assets(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let search_dir = opt_str(args, "search_dir")?.map(str::to_string);
        let mut replacements = Vec::new();
        if let Some(arr) = opt_array(args, "replacements")? {
            for (idx, item) in arr.iter().enumerate() {
                let obj = item.as_object().ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "parameter 'replacements[{idx}]' must be a JSON object, got {} {item}",
                        json_type_name(item)
                    ))
                })?;
                validate_object_keys(
                    &format!("parameter 'replacements[{idx}]'"),
                    obj,
                    &["from", "to"],
                )?;
                replacements.push(AssetMove {
                    from: required_str(obj, "from")?.to_string(),
                    to: required_str(obj, "to")?.to_string(),
                });
            }
        }
        let request = AssetRelinkRequest {
            search_dir,
            replacements,
        };
        let project_id = self.ensure_loaded(project_path)?;
        let report = self
            .app
            .relink_missing_assets(&project_id, &request, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (_, _, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut response = json!(report);
        response["project_path"] = json!(saved_path);
        Ok(response)
    }
}

struct BatchProjectSnapshot {
    canonical_path: String,
    session_keys: Vec<String>,
    pre_bytes: Option<Vec<u8>>,
}

fn capture_batch_project_snapshots(
    app: &shitateya_core::app::ShitateyaApp,
    validated: &shitateya_core::features::agent_bridge::domain::ValidatedBatchPlan,
) -> Result<Vec<BatchProjectSnapshot>, AgentBridgeError> {
    let mut alias_groups: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut record = |raw: &str| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return;
        }
        let resolved = resolve_headless_project_path(app, trimmed);
        let canonical = normalize_project_save_path(&resolved).unwrap_or_else(|_| resolved.clone());
        let entry = alias_groups.entry(canonical.clone()).or_default();
        entry.insert(canonical);
        entry.insert(resolved);
        entry.insert(trimmed.to_string());
    };

    if let Some(ref shared) = validated.project_path {
        record(shared);
    }
    for step in &validated.steps {
        if let Some(step_path) = step.arguments.get("project_path").and_then(Value::as_str) {
            if step.tool == "create_project" {
                let name = step
                    .arguments
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("Untitled Project");
                if let Ok(resolved) = app.resolve_new_project_save_path(Some(step_path), name) {
                    record(&resolved);
                }
            }
            record(step_path);
        } else if step.tool == "create_project" {
            let name = step
                .arguments
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("Untitled Project");
            if let Ok(resolved) = app.resolve_new_project_save_path(None, name) {
                record(&resolved);
            }
        }
    }

    let mut snapshots = Vec::with_capacity(alias_groups.len());
    for (canonical_path, aliases) in alias_groups {
        let pre_bytes = match fs::read(&canonical_path) {
            Ok(bytes) => Some(bytes),
            Err(err) if err.kind() == io::ErrorKind::NotFound => None,
            Err(err) => {
                return Err(AgentBridgeError::SyncFailure(format!(
                    "Failed to snapshot project '{}' before batch_edit: {err}",
                    canonical_path
                )));
            }
        };
        snapshots.push(BatchProjectSnapshot {
            canonical_path,
            session_keys: aliases.into_iter().collect(),
            pre_bytes,
        });
    }
    Ok(snapshots)
}

static ROLLBACK_TMP_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_ROLLBACK_TMP_ATTEMPTS: usize = 32;

struct RollbackTempGuard {
    path: PathBuf,
    published: bool,
}

impl Drop for RollbackTempGuard {
    fn drop(&mut self) {
        if !self.published {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn create_unique_rollback_temp(
    target: &Path,
    path: &str,
) -> Result<(fs::File, RollbackTempGuard), AgentBridgeError> {
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("project.sht");
    let pid = std::process::id();
    for _ in 0..MAX_ROLLBACK_TMP_ATTEMPTS {
        let seq = ROLLBACK_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp_path =
            target.with_file_name(format!(".{file_name}.shitateya-rollback-{pid}-{seq}"));
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
        {
            Ok(file) => {
                return Ok((
                    file,
                    RollbackTempGuard {
                        path: tmp_path,
                        published: false,
                    },
                ));
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(AgentBridgeError::SyncFailure(format!(
                    "Failed to create rollback temp file for '{path}': {err}"
                )));
            }
        }
    }
    Err(AgentBridgeError::SyncFailure(format!(
        "Failed to allocate a unique rollback temp file for '{path}'"
    )))
}

fn atomic_write_bytes(path: &str, bytes: &[u8]) -> Result<(), AgentBridgeError> {
    let target = Path::new(path);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|err| {
                AgentBridgeError::SyncFailure(format!(
                    "Failed to create directory for rollback '{path}': {err}"
                ))
            })?;
        }
    }
    let (mut file, mut guard) = create_unique_rollback_temp(target, path)?;
    file.write_all(bytes).map_err(|err| {
        AgentBridgeError::SyncFailure(format!(
            "Failed to write rollback temp file for '{path}': {err}"
        ))
    })?;
    file.flush().map_err(|err| {
        AgentBridgeError::SyncFailure(format!(
            "Failed to flush rollback temp file for '{path}': {err}"
        ))
    })?;
    drop(file);
    fs::rename(&guard.path, target).map_err(|err| {
        AgentBridgeError::SyncFailure(format!(
            "Failed to restore '{path}' during batch rollback: {err}"
        ))
    })?;
    guard.published = true;
    Ok(())
}

/// `export_video` の仕上げの指定を読む。指定された項目は型と値を厳密に検査し、
/// 黙って既定値に戻さない（文字列の数値・小数・負の数・未知の名前はすべて理由付きで断る）。
fn parse_video_encoding_settings(
    args: &Map<String, Value>,
) -> Result<VideoEncodingSettings, AgentBridgeError> {
    let mut settings = VideoEncodingSettings::default();
    if let Some(key) = strict_choice(args, "quality", ExportQuality::KEYS)? {
        settings.quality = ExportQuality::parse_key(key).expect("checked against KEYS");
    }
    if let Some(crf) = strict_unsigned(args, "crf")? {
        settings.crf = Some(u8::try_from(crf).map_err(|_| {
            AgentBridgeError::InvalidRequest(format!(
                "crf must be an integer within 0..={MAX_CRF} (got {crf})"
            ))
        })?);
    }
    if let Some(key) = strict_choice(args, "encoder_preset", EncoderSpeed::KEYS)? {
        settings.encoder_preset = EncoderSpeed::parse_key(key);
    }
    if let Some(kbps) = strict_unsigned(args, "video_bitrate_kbps")? {
        settings.video_bitrate_kbps = Some(u32::try_from(kbps).unwrap_or(u32::MAX));
    }
    if let Some(key) = strict_choice(args, "frame_rate_mode", FrameRateMode::KEYS)? {
        settings.frame_rate_mode = FrameRateMode::parse_key(key).expect("checked against KEYS");
    }
    if let Some(key) = strict_choice(args, "loudness", LoudnessPreset::KEYS)? {
        settings.loudness = LoudnessPreset::parse_key(key).expect("checked against KEYS");
    }
    settings.loudness_target_lufs = strict_number(args, "loudness_target_lufs")?;
    settings.true_peak_dbtp = strict_number(args, "true_peak_dbtp")?;
    settings
        .validate()
        .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
    Ok(settings)
}

fn parse_image_format(key: &str) -> Result<ImageExportFormat, AgentBridgeError> {
    match key.to_ascii_lowercase().as_str() {
        "png" => Ok(ImageExportFormat::Png),
        "jpg" | "jpeg" => Ok(ImageExportFormat::Jpeg),
        "webp" => Ok(ImageExportFormat::Webp),
        "avif" => Ok(ImageExportFormat::Avif),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid image format '{other}'"
        ))),
    }
}

fn infer_image_format(output_path: &str) -> ImageExportFormat {
    match output_path
        .rsplit('.')
        .next()
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("jpg" | "jpeg") => ImageExportFormat::Jpeg,
        Some("webp") => ImageExportFormat::Webp,
        Some("avif") => ImageExportFormat::Avif,
        _ => ImageExportFormat::Png,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rollback_atomic_write_cleans_up_temp_file_on_rename_failure() {
        let dir = std::env::temp_dir().join(format!(
            "shitateya_headless_rollback_rename_fail_909_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        let blocking_target = dir.join("demo.sht");
        fs::create_dir_all(&blocking_target).expect("create blocking target dir");

        let res = atomic_write_bytes(&blocking_target.to_string_lossy(), b"restored");
        let leftovers: Vec<String> = fs::read_dir(&dir)
            .expect("read test dir")
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains(".shitateya-rollback-"))
            .collect();
        let _ = fs::remove_dir_all(&dir);

        assert!(res.is_err(), "rename onto directory must fail");
        assert!(
            leftovers.is_empty(),
            "rollback temp files must be deleted on rename failure: {leftovers:?}"
        );
    }
}
