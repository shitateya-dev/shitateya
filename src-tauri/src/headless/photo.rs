//! Photo studio MCP tools: layers, text/shape editing, transform, effects,
//! color adjustments, tone curve, color wheels, selection, brush strokes, crop, and PSD import.

use std::path::PathBuf;

use serde_json::{json, Map, Value};
use shitateya_core::app::{
    execute_content_aware_fill_image, execute_photo_restoration_file, ContentAwareFillImageRequest,
    ContentAwareFillRect, CoreError, PhotoRestorationFileRequest,
};
use shitateya_core::features::agent_bridge::domain::{format_missing_id_hint, AgentBridgeError};
use shitateya_core::features::project::application::flows::LayerPatch;
use shitateya_core::features::project::domain::{
    BlendMode, BrushStrokeMode, CanvasSelection, ColorAdjustment, ColorWheelOffset,
    ColorWheelsSpec, CropRect, CurveControlPoint, HslAdjustment, HslBandAdjustment,
    LayerBrushStroke, LayerEffectEntry, LayerEffectKind, LayerKind, LayerTransform,
    LevelsAdjustment, LevelsChannel, ProjectError, ProjectToneCurve, SelectionShape, ShapeKind,
    ShapeLayerPatch, ShapeLayerSpec, TextAlign, TextLayerPatch, TextLayerSpec,
};
use shitateya_core::features::render::domain::ContentAwareFillConfig;

use super::args::{
    attach_font_diagnostics, json_type_name, opt_array, opt_bool, opt_f64, opt_object, opt_str,
    opt_u32, project_bundle_response, required_bool, required_f64, required_str, required_u32,
    strict_unsigned, validate_f64_range, validate_object_keys,
};
use super::ShitateyaMcpExecutor;

pub(super) fn try_execute_stateless(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "content_aware_fill_image" => executor.tool_content_aware_fill_image(args),
        "shitateya_restore_photo" => executor.tool_shitateya_restore_photo(args),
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
        "add_layer" => executor.tool_add_layer(project_path, args),
        "add_text_layer" => executor.tool_add_text_layer(project_path, args),
        "add_shape_layer" => executor.tool_add_shape_layer(project_path, args),
        "update_text_layer" => executor.tool_update_text_layer(project_path, args),
        "update_shape_layer" => executor.tool_update_shape_layer(project_path, args),
        "duplicate_layer" => executor.tool_duplicate_layer(project_path, args),
        "remove_layer" => executor.tool_remove_layer(project_path, args),
        "rename_layer" => executor.tool_rename_layer(project_path, args),
        "set_layer_locked" => executor.tool_set_layer_locked(project_path, args),
        "set_layer_transform" => executor.tool_set_layer_transform(project_path, args),
        "add_layer_effect" => executor.tool_add_layer_effect(project_path, args),
        "remove_layer_effect" => executor.tool_remove_layer_effect(project_path, args),
        "get_photo_histogram" => executor.tool_get_photo_histogram(project_path),
        "import_psd" => executor.tool_import_psd(project_path, args),
        "update_layer" => executor.tool_update_layer(project_path, args),
        "apply_adjustment" => executor.tool_apply_adjustment(project_path, args),
        "apply_crop" => executor.tool_apply_crop(project_path, args),
        "set_tone_curve" => executor.tool_set_tone_curve(project_path, args),
        "set_color_wheels" => executor.tool_set_color_wheels(project_path, args),
        "set_selection" => executor.tool_set_selection(project_path, args),
        "clear_selection" => executor.tool_clear_selection(project_path),
        "append_layer_brush_stroke" => executor.tool_append_layer_brush_stroke(project_path, args),
        "clear_layer_brush_strokes" => executor.tool_clear_layer_brush_strokes(project_path, args),
        "sample_photo_pixel" => executor.tool_sample_photo_pixel(project_path, args),
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_content_aware_fill_image(
        &self,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        validate_object_keys(
            "content_aware_fill_image",
            args,
            &[
                "color_adaptation",
                "exclusion_mask_path",
                "exclusion_rects",
                "feather_px",
                "fill_mask_path",
                "fill_rects",
                "input_path",
                "max_iterations",
                "output_path",
                "overwrite",
                "patch_radius",
                "search_radius",
                "seed",
            ],
        )?;
        let input_path = PathBuf::from(required_str(args, "input_path")?);
        let output_path = PathBuf::from(required_str(args, "output_path")?);
        let fill_mask_path = opt_str(args, "fill_mask_path")?.map(PathBuf::from);
        let exclusion_mask_path = opt_str(args, "exclusion_mask_path")?.map(PathBuf::from);
        let fill_rects = parse_cfill_rects(args, "fill_rects")?;
        let exclusion_rects = parse_cfill_rects(args, "exclusion_rects")?;

        let mut config = ContentAwareFillConfig::default();
        if let Some(patch_radius) = opt_u32(args, "patch_radius")? {
            config.patch_radius = patch_radius;
        }
        if let Some(search_radius) = opt_u32(args, "search_radius")? {
            config.search_radius = search_radius;
        }
        if let Some(color_adaptation) = opt_f64(args, "color_adaptation")? {
            validate_f64_range("color_adaptation", color_adaptation, 0.0, 1.0, None)?;
            config.color_adaptation = color_adaptation as f32;
        }
        if let Some(feather_px) = opt_u32(args, "feather_px")? {
            config.feather_px = feather_px;
        }
        if let Some(seed) = strict_unsigned(args, "seed")? {
            config.seed = seed;
        }
        config.max_iterations = opt_u32(args, "max_iterations")?;
        let overwrite = opt_bool(args, "overwrite")?.unwrap_or(false);

        let req = ContentAwareFillImageRequest {
            input_path,
            output_path,
            fill_mask_path,
            exclusion_mask_path,
            fill_rects,
            exclusion_rects,
            config,
            overwrite,
        };
        let report = execute_content_aware_fill_image(&req).map_err(|err| match err {
            CoreError::Render(
                shitateya_core::features::render::domain::RenderError::InvalidRequest(msg),
            ) => AgentBridgeError::InvalidRequest(msg),
            other => AgentBridgeError::SyncFailure(other.to_string()),
        })?;
        Ok(json!({
            "output_path": report.output_path,
            "width": report.width,
            "height": report.height,
            "filled_pixels": report.filled_pixels,
            "excluded_pixels": report.excluded_pixels,
            "iterations": report.iterations,
            "candidate_patches": report.candidate_patches,
        }))
    }

    fn tool_shitateya_restore_photo(
        &self,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        validate_object_keys(
            "shitateya_restore_photo",
            args,
            &[
                "chroma_denoise",
                "clarity",
                "dehaze",
                "input_path",
                "luma_denoise",
                "output_format",
                "output_path",
                "overwrite",
                "patch_radius",
                "preset",
                "quality",
                "search_radius",
                "sharpen_amount",
                "sharpen_radius",
                "sharpen_threshold",
                "speed",
                "strength",
            ],
        )?;
        let input_path = PathBuf::from(required_str(args, "input_path")?);
        let output_path = PathBuf::from(required_str(args, "output_path")?);
        let preset = opt_str(args, "preset")?.map(str::to_string);
        let luma_denoise = opt_f64(args, "luma_denoise")?;
        if let Some(v) = luma_denoise {
            validate_f64_range("luma_denoise", v, 0.0, 1.0, None)?;
        }
        let chroma_denoise = opt_f64(args, "chroma_denoise")?;
        if let Some(v) = chroma_denoise {
            validate_f64_range("chroma_denoise", v, 0.0, 1.0, None)?;
        }
        let patch_radius = opt_u32(args, "patch_radius")?;
        let search_radius = opt_u32(args, "search_radius")?;
        let dehaze = opt_f64(args, "dehaze")?;
        if let Some(v) = dehaze {
            validate_f64_range("dehaze", v, 0.0, 1.0, None)?;
        }
        let clarity = opt_f64(args, "clarity")?;
        if let Some(v) = clarity {
            validate_f64_range("clarity", v, -1.0, 1.0, None)?;
        }
        let sharpen_amount = opt_f64(args, "sharpen_amount")?;
        if let Some(v) = sharpen_amount {
            validate_f64_range("sharpen_amount", v, 0.0, 2.0, None)?;
        }
        let sharpen_radius = opt_f64(args, "sharpen_radius")?;
        if let Some(v) = sharpen_radius {
            validate_f64_range("sharpen_radius", v, 0.5, 5.0, None)?;
        }
        let sharpen_threshold = opt_f64(args, "sharpen_threshold")?;
        if let Some(v) = sharpen_threshold {
            validate_f64_range("sharpen_threshold", v, 0.0, 0.25, None)?;
        }
        let strength = opt_f64(args, "strength")?;
        if let Some(v) = strength {
            validate_f64_range("strength", v, 0.0, 1.0, None)?;
        }
        let output_format = opt_str(args, "output_format")?.map(str::to_string);
        let quality = opt_u32(args, "quality")?;
        let speed = opt_u32(args, "speed")?;
        let overwrite = opt_bool(args, "overwrite")?.unwrap_or(false);

        let req = PhotoRestorationFileRequest {
            input_path,
            output_path,
            preset,
            luma_denoise,
            chroma_denoise,
            patch_radius,
            search_radius,
            dehaze,
            clarity,
            sharpen_amount,
            sharpen_radius,
            sharpen_threshold,
            strength,
            output_format,
            quality,
            speed,
            overwrite,
        };
        let report = execute_photo_restoration_file(&req).map_err(|err| match err {
            CoreError::Render(
                shitateya_core::features::render::domain::RenderError::InvalidRequest(msg),
            ) => AgentBridgeError::InvalidRequest(msg),
            other => AgentBridgeError::SyncFailure(other.to_string()),
        })?;
        Ok(json!({
            "output_path": report.output_path,
            "width": report.width,
            "height": report.height,
            "input_format": report.input_format,
            "output_format": report.output_format,
            "applied_preset": report.applied_preset,
            "strength": report.strength,
            "active_pixels": report.active_pixels,
            "transparent_pixels": report.transparent_pixels,
            "alpha_preserved": report.alpha_preserved,
            "luma_noise_reduction_score": report.luma_noise_reduction_score,
            "chroma_noise_reduction_score": report.chroma_noise_reduction_score,
            "noise_reduction_db": report.noise_reduction_db,
            "sharpness_delta": report.sharpness_delta,
            "dehaze_contrast_gain": report.dehaze_contrast_gain,
            "estimated_atmospheric_light": report.estimated_atmospheric_light,
            "mean_transmission": report.mean_transmission,
            "mean_abs_delta_rgb": report.mean_abs_delta_rgb,
            "output_bytes": report.output_bytes,
            "elapsed_ms": report.elapsed_ms,
        }))
    }

    fn tool_add_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let name = required_str(args, "name")?.to_string();
        let kind = match opt_str(args, "kind")?.unwrap_or("image") {
            "image" => LayerKind::Image,
            "adjustment" => LayerKind::Adjustment,
            "text" => LayerKind::Text,
            "solid_fill" => LayerKind::SolidFill,
            "model3d" => LayerKind::Model3d,
            other => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "Invalid layer kind '{other}'"
                )));
            }
        };
        let prepared = match kind {
            LayerKind::SolidFill => {
                let raw_fill = opt_str(args, "fill_hex")?
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(
                            "Solid fill layer requires a fill color: specify 'fill_hex' as #RRGGBB or #RRGGBBAA (e.g. \"#1e293b\")"
                                .to_string(),
                        )
                    })?
                    .to_string();
                PreparedLayerAdd::SolidFill(raw_fill)
            }
            LayerKind::Text => PreparedLayerAdd::Text(parse_text_layer_spec_from_args(args)?),
            LayerKind::Image | LayerKind::Adjustment | LayerKind::Model3d => {
                let source_path = opt_str(args, "source_path")?.map(str::to_string);
                PreparedLayerAdd::Basic { kind, source_path }
            }
        };
        let project_id = self.ensure_loaded(project_path)?;
        let text_font_resolution = if let PreparedLayerAdd::Text(ref spec) = prepared {
            Some(
                self.app
                    .resolve_photo_text_font(&spec.font_family, Some(&spec.text)),
            )
        } else {
            None
        };
        let updated = match prepared {
            PreparedLayerAdd::SolidFill(fill_hex) => self
                .app
                .add_solid_fill_layer(&project_id, name, fill_hex, &self.source)
                .map_err(map_layer_spec_error)?,
            PreparedLayerAdd::Text(spec) => self
                .app
                .add_text_layer(&project_id, name, spec, &self.source)
                .map_err(map_layer_spec_error)?,
            PreparedLayerAdd::Basic { kind, source_path } => self
                .app
                .add_layer(&project_id, name, kind, source_path, &self.source)
                .map_err(map_layer_spec_error)?,
        };
        let added_layer_id = updated
            .document
            .layers
            .last()
            .map(|layer| layer.id.clone())
            .unwrap_or_default();
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("added_layer_id".to_string(), Value::String(added_layer_id));
            if let Some(resolution) = text_font_resolution {
                attach_font_diagnostics(map, resolution);
            }
        }
        Ok(resp)
    }

    fn tool_add_text_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let name = required_str(args, "name")?.to_string();
        let nested_spec = opt_object(args, "spec")?;
        if let Some(obj) = nested_spec {
            validate_object_keys(
                "parameter 'spec'",
                obj,
                &[
                    "align",
                    "color_hex",
                    "font_family",
                    "font_size",
                    "line_height",
                    "outline_color_hex",
                    "outline_width",
                    "text",
                ],
            )?;
        }
        let spec_map = nested_spec.unwrap_or(args);
        let spec = parse_text_layer_spec_from_args(spec_map)?;
        let project_id = self.ensure_loaded(project_path)?;
        let font_resolution = self
            .app
            .resolve_photo_text_font(&spec.font_family, Some(&spec.text));
        let updated = self
            .app
            .add_text_layer(&project_id, name, spec, &self.source)
            .map_err(map_layer_spec_error)?;
        let added_layer_id = updated
            .document
            .layers
            .last()
            .map(|layer| layer.id.clone())
            .unwrap_or_default();
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("added_layer_id".to_string(), Value::String(added_layer_id));
            attach_font_diagnostics(map, font_resolution);
        }
        Ok(resp)
    }

    fn tool_add_shape_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let name = required_str(args, "name")?.to_string();
        let nested_spec = opt_object(args, "spec")?;
        if let Some(obj) = nested_spec {
            validate_object_keys(
                "parameter 'spec'",
                obj,
                &[
                    "corner_radius",
                    "fill_hex",
                    "height_px",
                    "kind",
                    "stroke_hex",
                    "stroke_width",
                    "width_px",
                ],
            )?;
        }
        let spec_map = nested_spec.unwrap_or(args);
        let kind = match opt_str(spec_map, "kind")? {
            Some(key) => parse_shape_kind(key)?,
            None => ShapeKind::Rectangle,
        };
        let explicit_fill = spec_map.contains_key("fill_hex");
        let stroke_hex = opt_str(spec_map, "stroke_hex")?.map(str::to_string);
        let fill_hex = if explicit_fill {
            opt_str(spec_map, "fill_hex")?.map(str::to_string)
        } else if stroke_hex.is_some() {
            None
        } else {
            Some("#ffffff".to_string())
        };
        let width_px = opt_u32(spec_map, "width_px")?;
        let height_px = opt_u32(spec_map, "height_px")?;
        let x = opt_f64(args, "x")?;
        let y = opt_f64(args, "y")?;
        let spec = ShapeLayerSpec {
            kind,
            fill_hex,
            stroke_hex,
            stroke_width: opt_f64(spec_map, "stroke_width")?.unwrap_or(0.0),
            corner_radius: opt_f64(spec_map, "corner_radius")?.unwrap_or(0.0),
            width_px,
            height_px,
        };
        let project_id = self.ensure_loaded(project_path)?;
        let updated = self
            .app
            .add_shape_layer_at(&project_id, name, spec, x, y, &self.source)
            .map_err(|err| match err {
                CoreError::Project(ProjectError::InvalidSpec(msg)) => {
                    AgentBridgeError::InvalidRequest(msg)
                }
                other => self.map_core_error(&project_id, other),
            })?;
        let added_layer_id = updated
            .document
            .layers
            .last()
            .map(|layer| layer.id.clone())
            .unwrap_or_default();
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("added_layer_id".to_string(), Value::String(added_layer_id));
        }
        Ok(resp)
    }

    fn tool_update_text_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let layer_id = required_str(args, "layer_id")?;
        let text = match args.get("text") {
            None => None,
            Some(Value::Null) => {
                return Err(AgentBridgeError::InvalidRequest(
                    "Text layer parameter 'text' must not be null or empty".to_string(),
                ));
            }
            Some(Value::String(s)) if s.trim().is_empty() => {
                return Err(AgentBridgeError::InvalidRequest(
                    "Text layer parameter 'text' must not be empty or whitespace-only".to_string(),
                ));
            }
            Some(Value::String(s)) => Some(s.clone()),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'text' must be a string, got {} {other}",
                    json_type_name(other)
                )));
            }
        };
        let font_family = match args.get("font_family") {
            None => None,
            Some(Value::Null) => {
                return Err(AgentBridgeError::InvalidRequest(
                    "Text layer parameter 'font_family' must not be null or empty".to_string(),
                ));
            }
            Some(Value::String(s)) if s.trim().is_empty() => {
                return Err(AgentBridgeError::InvalidRequest(
                    "Text layer parameter 'font_family' must not be empty".to_string(),
                ));
            }
            Some(Value::String(s)) => Some(s.clone()),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'font_family' must be a string, got {} {other}",
                    json_type_name(other)
                )));
            }
        };
        let color_hex = match args.get("color_hex") {
            None => None,
            Some(Value::Null) => {
                return Err(AgentBridgeError::InvalidRequest(
                    "Text layer parameter 'color_hex' must not be null".to_string(),
                ));
            }
            Some(Value::String(s)) => Some(s.clone()),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'color_hex' must be a string, got {} {other}",
                    json_type_name(other)
                )));
            }
        };
        let align = match args.get("align") {
            None => None,
            Some(Value::Null) => {
                return Err(AgentBridgeError::InvalidRequest(
                    "Text layer parameter 'align' must not be null".to_string(),
                ));
            }
            Some(Value::String(key)) => Some(parse_text_align(key)?),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'align' must be a string, got {} {other}",
                    json_type_name(other)
                )));
            }
        };
        let outline_color_hex = match args.get("outline_color_hex") {
            None => None,
            Some(Value::Null) => Some(None),
            Some(Value::String(s)) => Some(Some(s.clone())),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'outline_color_hex' must be a string or null, got {} {other}",
                    json_type_name(other)
                )));
            }
        };
        let patch = TextLayerPatch {
            text,
            font_family,
            font_size: opt_f64(args, "font_size")?,
            color_hex,
            align,
            line_height: opt_f64(args, "line_height")?,
            outline_color_hex,
            outline_width: opt_f64(args, "outline_width")?,
        };
        let project_id = self.ensure_loaded(project_path)?;
        let updated = self
            .app
            .update_text_layer(&project_id, layer_id, patch, &self.source)
            .map_err(|err| match err {
                CoreError::Project(ProjectError::InvalidSpec(msg)) => {
                    AgentBridgeError::InvalidRequest(msg)
                }
                other => self.map_core_error(&project_id, other),
            })?;
        let font_resolution = updated
            .document
            .layers
            .iter()
            .find(|l| l.id == layer_id)
            .and_then(|l| l.text_spec.as_ref())
            .map(|spec| {
                self.app
                    .resolve_photo_text_font(&spec.font_family, Some(&spec.text))
            });
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert(
                "updated_layer_id".to_string(),
                Value::String(layer_id.to_string()),
            );
            if let Some(resolution) = font_resolution {
                attach_font_diagnostics(map, resolution);
            }
        }
        Ok(resp)
    }

    fn tool_update_shape_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let layer_id = required_str(args, "layer_id")?;
        let kind = match args.get("kind") {
            None => None,
            Some(Value::Null) => {
                return Err(AgentBridgeError::InvalidRequest(
                    "Shape layer parameter 'kind' must not be null".to_string(),
                ));
            }
            Some(Value::String(key)) => Some(parse_shape_kind(key)?),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'kind' must be a string, got {} {other}",
                    json_type_name(other)
                )));
            }
        };
        let fill_hex = match args.get("fill_hex") {
            None => None,
            Some(Value::Null) => Some(None),
            Some(Value::String(s)) => Some(Some(s.clone())),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'fill_hex' must be a string or null, got {} {other}",
                    json_type_name(other)
                )));
            }
        };
        let stroke_hex = match args.get("stroke_hex") {
            None => None,
            Some(Value::Null) => Some(None),
            Some(Value::String(s)) => Some(Some(s.clone())),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'stroke_hex' must be a string or null, got {} {other}",
                    json_type_name(other)
                )));
            }
        };
        let patch = ShapeLayerPatch {
            kind,
            fill_hex,
            stroke_hex,
            stroke_width: opt_f64(args, "stroke_width")?,
            corner_radius: opt_f64(args, "corner_radius")?,
            width_px: opt_u32(args, "width_px")?,
            height_px: opt_u32(args, "height_px")?,
            x: opt_f64(args, "x")?,
            y: opt_f64(args, "y")?,
        };
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .update_shape_layer(&project_id, layer_id, patch, &self.source)
            .map_err(|err| match err {
                CoreError::Project(ProjectError::InvalidSpec(msg)) => {
                    AgentBridgeError::InvalidRequest(msg)
                }
                other => self.map_core_error(&project_id, other),
            })?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert(
                "updated_layer_id".to_string(),
                Value::String(layer_id.to_string()),
            );
        }
        Ok(resp)
    }

    fn tool_duplicate_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let layer_id = required_str(args, "layer_id")?;
        let updated = self
            .app
            .duplicate_layer(&project_id, layer_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let duplicated_layer_id = updated
            .document
            .layers
            .iter()
            .position(|layer| layer.id == layer_id)
            .and_then(|idx| updated.document.layers.get(idx + 1))
            .map(|layer| layer.id.clone())
            .unwrap_or_default();
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert(
                "duplicated_layer_id".to_string(),
                Value::String(duplicated_layer_id),
            );
        }
        Ok(resp)
    }

    fn tool_remove_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let layer_id = required_str(args, "layer_id")?;
        self.app
            .remove_layer(&project_id, layer_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_rename_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let layer_id = required_str(args, "layer_id")?;
        let new_name = match opt_str(args, "new_name")? {
            Some(s) => s,
            None => opt_str(args, "name")?.ok_or_else(|| {
                AgentBridgeError::InvalidRequest(
                    "Missing required string argument 'new_name'".to_string(),
                )
            })?,
        };
        if new_name.trim().is_empty() {
            return Err(AgentBridgeError::InvalidRequest(
                "parameter 'new_name' must be a non-empty string".to_string(),
            ));
        }
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .rename_layer(&project_id, layer_id, new_name.to_string(), &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_layer_locked(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let layer_id = required_str(args, "layer_id")?;
        let locked = required_bool(args, "locked")?;
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .set_layer_locked(&project_id, layer_id, locked, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_layer_transform(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let layer_id = required_str(args, "layer_id")?;
        let nested_transform = opt_object(args, "transform")?;
        let source_map = nested_transform.unwrap_or(args);
        let project_id = self.ensure_loaded(project_path)?;
        let current = self
            .app
            .get_project(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let existing_layer = current
            .document
            .layers
            .iter()
            .find(|l| l.id == layer_id)
            .ok_or_else(|| {
                let layer_ids: Vec<&str> = current
                    .document
                    .layers
                    .iter()
                    .map(|l| l.id.as_str())
                    .collect();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "レイヤー",
                    layer_id,
                    &layer_ids,
                    3,
                ))
            })?;
        let merged = merge_layer_transform(
            &existing_layer.transform,
            source_map,
            nested_transform.is_some(),
        )?;

        self.app
            .set_layer_transform(&project_id, layer_id, merged, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_add_layer_effect(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let layer_id = required_str(args, "layer_id")?;
        let outer_effect = opt_object(args, "effect")?;
        let entry_is_nested =
            outer_effect.is_some_and(|obj| obj.contains_key("id") || obj.contains_key("effect"));
        let entry_map = if entry_is_nested {
            let obj = outer_effect.expect("checked above");
            validate_object_keys(
                "parameter 'effect'",
                obj,
                &[
                    "blur_radius",
                    "color_hex",
                    "corner_radius",
                    "effect",
                    "enabled",
                    "id",
                    "kind",
                    "offset_x",
                    "offset_y",
                    "opacity",
                    "radius",
                    "radius_px",
                    "type",
                    "width",
                    "width_px",
                ],
            )?;
            obj
        } else {
            args
        };
        let id = required_str(entry_map, "id")?.to_string();
        let enabled = opt_bool(entry_map, "enabled")?.unwrap_or(true);
        let inner_effect = opt_object(entry_map, "effect")?;
        if let Some(obj) = inner_effect {
            validate_object_keys(
                "parameter 'effect'",
                obj,
                &[
                    "blur_radius",
                    "color_hex",
                    "corner_radius",
                    "kind",
                    "offset_x",
                    "offset_y",
                    "opacity",
                    "radius",
                    "radius_px",
                    "type",
                    "width",
                    "width_px",
                ],
            )?;
        }
        let kind_map = inner_effect.unwrap_or(entry_map);
        let effect = parse_layer_effect_kind(kind_map)?;

        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .add_layer_effect(
                &project_id,
                layer_id,
                LayerEffectEntry {
                    id,
                    enabled,
                    effect,
                },
                &self.source,
            )
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_remove_layer_effect(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let layer_id = required_str(args, "layer_id")?;
        let effect_id = required_str(args, "effect_id")?;
        self.app
            .remove_layer_effect(&project_id, layer_id, effect_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_get_photo_histogram(&self, project_path: &str) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let histogram = self
            .app
            .get_photo_histogram(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "histogram": histogram,
        }))
    }

    fn tool_import_psd(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let psd_path = required_str(args, "psd_path")?;
        self.app
            .import_psd(&project_id, psd_path, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_update_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let layer_id = required_str(args, "layer_id")?;
        let current = self
            .app
            .get_project(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let existing_layer = current
            .document
            .layers
            .iter()
            .find(|l| l.id == layer_id)
            .ok_or_else(|| {
                let layer_ids: Vec<&str> = current
                    .document
                    .layers
                    .iter()
                    .map(|l| l.id.as_str())
                    .collect();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "レイヤー",
                    layer_id,
                    &layer_ids,
                    3,
                ))
            })?;

        let blend_mode = match opt_str(args, "blend_mode")? {
            Some(key) => Some(parse_blend_mode(key)?),
            None => None,
        };
        let opacity = opt_f64(args, "opacity")?;
        if let Some(op) = opacity {
            validate_f64_range("opacity", op, 0.0, 1.0, None)?;
        }
        let adj_obj = match opt_object(args, "adjustment")? {
            Some(obj) => Some(obj),
            None => opt_object(args, "color_adjust")?,
        };
        let adjustment = match adj_obj {
            Some(obj) => Some(merge_color_adjustment(
                &existing_layer.adjustment,
                obj,
                true,
            )?),
            None => None,
        };
        if let Some(ref adj) = adjustment {
            validate_color_adjustment_args(adj)?;
        }

        let patch = LayerPatch {
            name: opt_str(args, "name")?.map(str::to_string),
            visible: opt_bool(args, "visible")?,
            opacity,
            blend_mode,
            adjustment,
            locked: opt_bool(args, "locked")?,
        };

        self.app
            .update_layer(&project_id, layer_id, patch, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_apply_adjustment(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let nested_adj = opt_object(args, "adjustment")?;
        let source_map = nested_adj.unwrap_or(args);
        let project_id = self.ensure_loaded(project_path)?;
        let current = self
            .app
            .get_project(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let merged = merge_color_adjustment(
            &current.document.master_adjustment,
            source_map,
            nested_adj.is_some(),
        )?;
        validate_color_adjustment_args(&merged)?;

        self.app
            .apply_master_adjustment(&project_id, merged, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_apply_crop(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let clear = opt_bool(args, "clear")?.unwrap_or(false);
        let crop = if clear {
            None
        } else {
            let nested_crop = opt_object(args, "crop")?;
            if let Some(obj) = nested_crop {
                validate_object_keys(
                    "parameter 'crop'",
                    obj,
                    &["height", "rotation_deg", "width", "x", "y"],
                )?;
            }
            let source_map = nested_crop.unwrap_or(args);
            Some(CropRect {
                x: opt_u32(source_map, "x")?.unwrap_or(0),
                y: opt_u32(source_map, "y")?.unwrap_or(0),
                width: required_u32(source_map, "width")?,
                height: required_u32(source_map, "height")?,
                rotation_deg: opt_f64(source_map, "rotation_deg")?.unwrap_or(0.0),
            })
        };
        let project_id = self.ensure_loaded(project_path)?;

        self.app
            .apply_crop(&project_id, crop, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_tone_curve(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let reset = opt_bool(args, "reset")?.unwrap_or(false);
        let nested_curve = opt_object(args, "tone_curve")?;
        if let Some(obj) = nested_curve {
            validate_object_keys(
                "parameter 'tone_curve'",
                obj,
                &["blue", "green", "red", "rgb"],
            )?;
        }
        let source_map = nested_curve.unwrap_or(args);
        let rgb_pts = source_map
            .get("rgb")
            .map(|val| parse_curve_points(val, "rgb"))
            .transpose()?;
        let red_pts = source_map
            .get("red")
            .map(|val| parse_curve_points(val, "red"))
            .transpose()?;
        let green_pts = source_map
            .get("green")
            .map(|val| parse_curve_points(val, "green"))
            .transpose()?;
        let blue_pts = source_map
            .get("blue")
            .map(|val| parse_curve_points(val, "blue"))
            .transpose()?;

        let project_id = self.ensure_loaded(project_path)?;
        let tone_curve = if reset {
            ProjectToneCurve::default()
        } else {
            let current = self
                .app
                .get_project(&project_id)
                .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
            let mut merged = current.document.tone_curve;
            if let Some(pts) = rgb_pts {
                merged.rgb = pts;
            }
            if let Some(pts) = red_pts {
                merged.red = pts;
            }
            if let Some(pts) = green_pts {
                merged.green = pts;
            }
            if let Some(pts) = blue_pts {
                merged.blue = pts;
            }
            merged
        };

        self.app
            .set_tone_curve(&project_id, tone_curve, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_color_wheels(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let reset = opt_bool(args, "reset")?.unwrap_or(false);
        let nested_wheels = opt_object(args, "color_wheels")?;
        if let Some(obj) = nested_wheels {
            validate_object_keys("parameter 'color_wheels'", obj, &["gain", "gamma", "lift"])?;
        }
        let source_map = nested_wheels.unwrap_or(args);
        let lift_obj = opt_object(source_map, "lift")?;
        let gamma_obj = opt_object(source_map, "gamma")?;
        let gain_obj = opt_object(source_map, "gain")?;

        let project_id = self.ensure_loaded(project_path)?;
        let wheels = if reset {
            ColorWheelsSpec::default()
        } else {
            let current = self
                .app
                .get_project(&project_id)
                .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
            let base = current.document.color_wheels;
            ColorWheelsSpec {
                lift: match lift_obj {
                    Some(obj) => merge_color_wheel_offset(&base.lift, obj, "lift")?,
                    None => base.lift,
                },
                gamma: match gamma_obj {
                    Some(obj) => merge_color_wheel_offset(&base.gamma, obj, "gamma")?,
                    None => base.gamma,
                },
                gain: match gain_obj {
                    Some(obj) => merge_color_wheel_offset(&base.gain, obj, "gain")?,
                    None => base.gain,
                },
            }
        };

        self.app
            .set_color_wheels(&project_id, wheels, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_selection(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let clear = opt_bool(args, "clear")?.unwrap_or(false);
        let selection_opt = if clear {
            None
        } else {
            let nested_sel = opt_object(args, "selection")?;
            if let Some(obj) = nested_sel {
                validate_object_keys(
                    "parameter 'selection'",
                    obj,
                    &[
                        "feather_px",
                        "height",
                        "inverted",
                        "shape",
                        "width",
                        "x",
                        "y",
                    ],
                )?;
            }
            let source_map = nested_sel.unwrap_or(args);
            let shape = match opt_str(source_map, "shape")? {
                Some("ellipse") => SelectionShape::Ellipse,
                Some("rectangle") | None => SelectionShape::Rectangle,
                Some(other) => {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "Invalid selection shape '{other}'"
                    )));
                }
            };
            Some(CanvasSelection {
                shape,
                x: opt_f64(source_map, "x")?.unwrap_or(0.0),
                y: opt_f64(source_map, "y")?.unwrap_or(0.0),
                width: required_f64(source_map, "width")?,
                height: required_f64(source_map, "height")?,
                feather_px: opt_f64(source_map, "feather_px")?.unwrap_or(0.0),
                inverted: opt_bool(source_map, "inverted")?.unwrap_or(false),
            })
        };

        let project_id = self.ensure_loaded(project_path)?;
        match selection_opt {
            None => {
                self.app
                    .clear_selection(&project_id, &self.source)
                    .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
            }
            Some(selection) => {
                self.app
                    .set_selection(&project_id, selection, &self.source)
                    .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
            }
        }

        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_clear_selection(&self, project_path: &str) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .clear_selection(&project_id, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_append_layer_brush_stroke(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let layer_id = required_str(args, "layer_id")?;
        let nested_stroke = opt_object(args, "stroke")?;
        if let Some(obj) = nested_stroke {
            validate_object_keys(
                "parameter 'stroke'",
                obj,
                &[
                    "color_hex",
                    "hardness",
                    "id",
                    "mode",
                    "opacity",
                    "points",
                    "radius_px",
                ],
            )?;
        }
        let stroke_map = nested_stroke.unwrap_or(args);
        let explicit_id = opt_str(stroke_map, "id")?
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string);
        let mode = match opt_str(stroke_map, "mode")?.unwrap_or("paint") {
            "paint" => BrushStrokeMode::Paint,
            "mask_hide" => BrushStrokeMode::MaskHide,
            "mask_reveal" => BrushStrokeMode::MaskReveal,
            other => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "Invalid brush stroke mode '{other}'"
                )));
            }
        };
        let points_val = stroke_map.get("points").ok_or_else(|| {
            AgentBridgeError::InvalidRequest("Missing required array argument 'points'".to_string())
        })?;
        let points = parse_brush_points(points_val)?;
        let color_hex = opt_str(stroke_map, "color_hex")?
            .unwrap_or("#ffffff")
            .to_string();
        let radius_px = opt_f64(stroke_map, "radius_px")?.unwrap_or(16.0);
        let hardness = opt_f64(stroke_map, "hardness")?.unwrap_or(0.8);
        let opacity = opt_f64(stroke_map, "opacity")?.unwrap_or(1.0);

        let project_id = self.ensure_loaded(project_path)?;
        let id = match explicit_id {
            Some(explicit) => explicit,
            None => {
                let current = self
                    .app
                    .get_project(&project_id)
                    .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
                let existing_count = current
                    .document
                    .layers
                    .iter()
                    .find(|l| l.id == layer_id)
                    .map_or(0, |l| l.brush_strokes.len());
                let mut candidate_num = existing_count + 1;
                loop {
                    let candidate = format!("stroke_{candidate_num}");
                    let exists = current
                        .document
                        .layers
                        .iter()
                        .find(|l| l.id == layer_id)
                        .is_some_and(|l| l.brush_strokes.iter().any(|s| s.id == candidate));
                    if !exists {
                        break candidate;
                    }
                    candidate_num += 1;
                }
            }
        };

        let stroke = LayerBrushStroke {
            id: id.clone(),
            mode,
            color_hex,
            radius_px,
            hardness,
            opacity,
            points,
            selection: None,
        };

        self.app
            .append_layer_brush_stroke(&project_id, layer_id, stroke, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("added_stroke_id".to_string(), Value::String(id));
        }
        Ok(resp)
    }

    fn tool_clear_layer_brush_strokes(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let layer_id = required_str(args, "layer_id")?;
        self.app
            .clear_layer_brush_strokes(&project_id, layer_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_sample_photo_pixel(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let x = required_u32(args, "x")?;
        let y = required_u32(args, "y")?;
        let [r, g, b, a] = self
            .app
            .sample_photo_pixel(&project_id, x, y)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "x": x,
            "y": y,
            "r": r,
            "g": g,
            "b": b,
            "a": a,
            "hex": format!("#{r:02x}{g:02x}{b:02x}"),
        }))
    }
}

enum PreparedLayerAdd {
    SolidFill(String),
    Text(TextLayerSpec),
    Basic {
        kind: LayerKind,
        source_path: Option<String>,
    },
}

fn map_layer_spec_error(err: CoreError) -> AgentBridgeError {
    match err {
        CoreError::Project(ProjectError::InvalidSpec(msg)) => AgentBridgeError::InvalidRequest(msg),
        other => AgentBridgeError::SyncFailure(other.to_string()),
    }
}

fn parse_text_layer_spec_from_args(
    spec_map: &Map<String, Value>,
) -> Result<TextLayerSpec, AgentBridgeError> {
    let text = match spec_map.get("text") {
        None | Some(Value::Null) => {
            return Err(AgentBridgeError::InvalidRequest(
                "Text layer requires non-empty text content: specify 'text' (or use add_text_layer)"
                    .to_string(),
            ));
        }
        Some(Value::String(s)) if !s.trim().is_empty() => s.clone(),
        Some(Value::String(_)) => {
            return Err(AgentBridgeError::InvalidRequest(
                "Text layer parameter 'text' must not be empty or whitespace-only: specify non-empty 'text' (or use add_text_layer)"
                    .to_string(),
            ));
        }
        Some(other) => {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "parameter 'text' must be a string, got {} {other}",
                json_type_name(other)
            )));
        }
    };
    let defaults = TextLayerSpec::default();
    let align = match opt_str(spec_map, "align")? {
        Some(key) => parse_text_align(key)?,
        None => defaults.align,
    };
    let font_size = match (
        opt_f64(spec_map, "font_size")?,
        opt_f64(spec_map, "font_size_px")?,
    ) {
        (Some(v), _) | (None, Some(v)) => v,
        (None, None) => defaults.font_size,
    };
    Ok(TextLayerSpec {
        text,
        font_family: opt_str(spec_map, "font_family")?
            .map(str::to_string)
            .unwrap_or(defaults.font_family),
        font_size,
        color_hex: opt_str(spec_map, "color_hex")?
            .map(str::to_string)
            .unwrap_or(defaults.color_hex),
        align,
        line_height: opt_f64(spec_map, "line_height")?.unwrap_or(defaults.line_height),
        outline_color_hex: opt_str(spec_map, "outline_color_hex")?.map(str::to_string),
        outline_width: opt_f64(spec_map, "outline_width")?.unwrap_or(defaults.outline_width),
    })
}

fn parse_blend_mode(key: &str) -> Result<BlendMode, AgentBridgeError> {
    match key {
        "norm" => return Ok(BlendMode::Normal),
        "mul " => return Ok(BlendMode::Multiply),
        "scrn" => return Ok(BlendMode::Screen),
        "over" => return Ok(BlendMode::Overlay),
        "dark" => return Ok(BlendMode::Darken),
        "lite" => return Ok(BlendMode::Lighten),
        "sLit" => return Ok(BlendMode::SoftLight),
        "hLit" => return Ok(BlendMode::HardLight),
        "div " => return Ok(BlendMode::ColorDodge),
        "idiv" => return Ok(BlendMode::ColorBurn),
        "lddg" => return Ok(BlendMode::LinearDodge),
        "lbrn" => return Ok(BlendMode::LinearBurn),
        "diff" => return Ok(BlendMode::Difference),
        "smud" => return Ok(BlendMode::Exclusion),
        "hue " => return Ok(BlendMode::Hue),
        "sat " => return Ok(BlendMode::Saturation),
        "colr" => return Ok(BlendMode::Color),
        "lum " => return Ok(BlendMode::Luminosity),
        _ => {}
    }
    match key.trim().to_ascii_lowercase().as_str() {
        "normal" | "norm" => Ok(BlendMode::Normal),
        "multiply" | "mul" => Ok(BlendMode::Multiply),
        "screen" | "scrn" => Ok(BlendMode::Screen),
        "overlay" | "over" => Ok(BlendMode::Overlay),
        "darken" | "dark" => Ok(BlendMode::Darken),
        "lighten" | "lite" => Ok(BlendMode::Lighten),
        "soft_light" | "soft-light" | "softlight" | "slit" => Ok(BlendMode::SoftLight),
        "hard_light" | "hard-light" | "hardlight" | "hlit" => Ok(BlendMode::HardLight),
        "color_dodge" | "color-dodge" | "colordodge" | "div" => Ok(BlendMode::ColorDodge),
        "color_burn" | "color-burn" | "colorburn" | "idiv" => Ok(BlendMode::ColorBurn),
        "linear_dodge" | "linear-dodge" | "lineardodge" | "add" | "lighter" | "lddg" => {
            Ok(BlendMode::LinearDodge)
        }
        "linear_burn" | "linear-burn" | "linearburn" | "lbrn" => Ok(BlendMode::LinearBurn),
        "difference" | "diff" => Ok(BlendMode::Difference),
        "exclusion" | "smud" => Ok(BlendMode::Exclusion),
        "hue" => Ok(BlendMode::Hue),
        "saturation" | "sat" => Ok(BlendMode::Saturation),
        "color" | "colr" => Ok(BlendMode::Color),
        "luminosity" | "lum" => Ok(BlendMode::Luminosity),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid blend_mode '{other}'"
        ))),
    }
}

fn parse_text_align(key: &str) -> Result<TextAlign, AgentBridgeError> {
    match key {
        "left" => Ok(TextAlign::Left),
        "center" => Ok(TextAlign::Center),
        "right" => Ok(TextAlign::Right),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid text align '{other}'"
        ))),
    }
}

fn parse_shape_kind(key: &str) -> Result<ShapeKind, AgentBridgeError> {
    match key {
        "rectangle" => Ok(ShapeKind::Rectangle),
        "ellipse" => Ok(ShapeKind::Ellipse),
        "rounded_rect" => Ok(ShapeKind::RoundedRect),
        "line" => Ok(ShapeKind::Line),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid shape kind '{other}'"
        ))),
    }
}

fn merge_layer_transform(
    base: &LayerTransform,
    patch: &Map<String, Value>,
    validate_keys: bool,
) -> Result<LayerTransform, AgentBridgeError> {
    if validate_keys {
        validate_object_keys(
            "parameter 'transform'",
            patch,
            &[
                "flip_x",
                "flip_y",
                "offset_x",
                "offset_y",
                "rotation_deg",
                "scale_x",
                "scale_y",
            ],
        )?;
    }
    Ok(LayerTransform {
        offset_x: opt_f64(patch, "offset_x")?.unwrap_or(base.offset_x),
        offset_y: opt_f64(patch, "offset_y")?.unwrap_or(base.offset_y),
        scale_x: opt_f64(patch, "scale_x")?.unwrap_or(base.scale_x),
        scale_y: opt_f64(patch, "scale_y")?.unwrap_or(base.scale_y),
        rotation_deg: opt_f64(patch, "rotation_deg")?.unwrap_or(base.rotation_deg),
        flip_x: opt_bool(patch, "flip_x")?.unwrap_or(base.flip_x),
        flip_y: opt_bool(patch, "flip_y")?.unwrap_or(base.flip_y),
    })
}

fn parse_layer_effect_kind(map: &Map<String, Value>) -> Result<LayerEffectKind, AgentBridgeError> {
    let kind_key = match opt_str(map, "type")? {
        Some(key) => key,
        None => opt_str(map, "kind")?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest("Missing required string argument 'type'".to_string())
        })?,
    };
    match kind_key {
        "blur" | "gaussian_blur" => {
            let radius = match (opt_f64(map, "radius")?, opt_f64(map, "blur_radius")?) {
                (Some(val), _) => val,
                (None, Some(val)) => val,
                (None, None) => {
                    return Err(AgentBridgeError::InvalidRequest(
                        "Missing required numeric argument 'radius' (or 'blur_radius') for blur effect"
                            .to_string(),
                    ));
                }
            };
            Ok(LayerEffectKind::Blur { radius })
        }
        "drop_shadow" => Ok(LayerEffectKind::DropShadow {
            offset_x: opt_f64(map, "offset_x")?.unwrap_or(0.0),
            offset_y: opt_f64(map, "offset_y")?.unwrap_or(8.0),
            blur_radius: opt_f64(map, "blur_radius")?.unwrap_or(12.0),
            color_hex: opt_str(map, "color_hex")?.unwrap_or("#000000").to_string(),
            opacity: opt_f64(map, "opacity")?.unwrap_or(0.5),
        }),
        "stroke" | "stroke_border" => {
            let width = match (opt_f64(map, "width")?, opt_f64(map, "width_px")?) {
                (Some(val), _) => val,
                (None, Some(val)) => val,
                (None, None) => {
                    return Err(AgentBridgeError::InvalidRequest(
                        "Missing required numeric argument 'width'".to_string(),
                    ));
                }
            };
            Ok(LayerEffectKind::Stroke {
                width,
                color_hex: opt_str(map, "color_hex")?.unwrap_or("#ffffff").to_string(),
                opacity: opt_f64(map, "opacity")?.unwrap_or(1.0),
            })
        }
        "rounded_mask" => {
            let corner_radius = match (opt_f64(map, "corner_radius")?, opt_f64(map, "radius_px")?) {
                (Some(val), _) => val,
                (None, Some(val)) => val,
                (None, None) => {
                    return Err(AgentBridgeError::InvalidRequest(
                        "Missing required numeric argument 'corner_radius'".to_string(),
                    ));
                }
            };
            Ok(LayerEffectKind::RoundedMask { corner_radius })
        }
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid layer effect type '{other}'"
        ))),
    }
}

fn validate_color_adjustment_args(adj: &ColorAdjustment) -> Result<(), AgentBridgeError> {
    for (name, value, min, max) in [
        ("exposure", adj.exposure, -5.0, 5.0),
        ("contrast", adj.contrast, -1.0, 1.0),
        ("highlights", adj.highlights, -1.0, 1.0),
        ("shadows", adj.shadows, -1.0, 1.0),
        ("saturation", adj.saturation, -1.0, 1.0),
        ("temperature", adj.temperature, -1.0, 1.0),
        ("tint", adj.tint, -1.0, 1.0),
        ("sharpness", adj.sharpness, 0.0, 1.0),
        ("vignette", adj.vignette, -1.0, 1.0),
    ] {
        validate_f64_range(name, value, min, max, None)?;
    }
    Ok(())
}

fn parse_levels_channel(
    val: &Value,
    channel_name: &str,
) -> Result<LevelsChannel, AgentBridgeError> {
    let context = format!("parameter 'levels.{channel_name}'");
    let obj = val.as_object().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "{context} must be a JSON object, got {} {val}",
            json_type_name(val)
        ))
    })?;
    validate_object_keys(
        &context,
        obj,
        &[
            "gamma",
            "in_black",
            "in_white",
            "inputBlack",
            "inputWhite",
            "input_black",
            "input_white",
            "out_black",
            "out_white",
            "outputBlack",
            "outputWhite",
            "output_black",
            "output_white",
        ],
    )?;
    let pick_f64 = |keys: &[&str], default: f64| -> Result<f64, AgentBridgeError> {
        for &key in keys {
            if let Some(v) = obj.get(key) {
                if v.is_null() {
                    continue;
                }
                return v.as_f64().filter(|n| n.is_finite()).ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "parameter 'levels.{channel_name}.{key}' must be a number, got {} {v}",
                        json_type_name(v)
                    ))
                });
            }
        }
        Ok(default)
    };
    let defaults = LevelsChannel::default();
    let ch = LevelsChannel {
        in_black: pick_f64(
            &["in_black", "input_black", "inputBlack"],
            defaults.in_black,
        )?,
        gamma: pick_f64(&["gamma"], defaults.gamma)?,
        in_white: pick_f64(
            &["in_white", "input_white", "inputWhite"],
            defaults.in_white,
        )?,
        out_black: pick_f64(
            &["out_black", "output_black", "outputBlack"],
            defaults.out_black,
        )?,
        out_white: pick_f64(
            &["out_white", "output_white", "outputWhite"],
            defaults.out_white,
        )?,
    };
    ch.validate(channel_name)
        .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
    Ok(ch)
}

fn parse_levels_adjustment(val: &Value) -> Result<LevelsAdjustment, AgentBridgeError> {
    let obj = val.as_object().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "parameter 'levels' must be a JSON object, got {} {val}",
            json_type_name(val)
        ))
    })?;
    validate_object_keys("parameter 'levels'", obj, &["b", "g", "r", "rgb"])?;
    let parse_opt = |key: &str| -> Result<LevelsChannel, AgentBridgeError> {
        match obj.get(key) {
            None | Some(Value::Null) => Ok(LevelsChannel::default()),
            Some(v) => parse_levels_channel(v, key),
        }
    };
    let levels = LevelsAdjustment {
        rgb: parse_opt("rgb")?,
        r: parse_opt("r")?,
        g: parse_opt("g")?,
        b: parse_opt("b")?,
    };
    levels
        .validate()
        .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
    Ok(levels)
}

fn parse_hsl_band(val: &Value, band_name: &str) -> Result<HslBandAdjustment, AgentBridgeError> {
    let context = format!("parameter 'hsl.{band_name}'");
    let obj = val.as_object().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "{context} must be a JSON object, got {} {val}",
            json_type_name(val)
        ))
    })?;
    validate_object_keys(
        &context,
        obj,
        &["hue", "hueDeg", "hue_deg", "lightness", "saturation"],
    )?;
    let pick_f64 = |keys: &[&str]| -> Result<f64, AgentBridgeError> {
        for &key in keys {
            if let Some(v) = obj.get(key) {
                if v.is_null() {
                    continue;
                }
                return v.as_f64().filter(|n| n.is_finite()).ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "parameter 'hsl.{band_name}.{key}' must be a number, got {} {v}",
                        json_type_name(v)
                    ))
                });
            }
        }
        Ok(0.0)
    };
    let band = HslBandAdjustment {
        hue: pick_f64(&["hue", "hue_deg", "hueDeg"])?,
        saturation: pick_f64(&["saturation"])?,
        lightness: pick_f64(&["lightness"])?,
    };
    band.validate(band_name)
        .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
    Ok(band)
}

fn parse_hsl_adjustment(val: &Value) -> Result<HslAdjustment, AgentBridgeError> {
    let obj = val.as_object().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "parameter 'hsl' must be a JSON object, got {} {val}",
            json_type_name(val)
        ))
    })?;
    validate_object_keys(
        "parameter 'hsl'",
        obj,
        &[
            "aqua", "blue", "green", "magenta", "master", "orange", "purple", "red", "yellow",
        ],
    )?;
    let parse_opt = |key: &str| -> Result<HslBandAdjustment, AgentBridgeError> {
        match obj.get(key) {
            None | Some(Value::Null) => Ok(HslBandAdjustment::default()),
            Some(v) => parse_hsl_band(v, key),
        }
    };
    let hsl = HslAdjustment {
        master: parse_opt("master")?,
        red: parse_opt("red")?,
        orange: parse_opt("orange")?,
        yellow: parse_opt("yellow")?,
        green: parse_opt("green")?,
        aqua: parse_opt("aqua")?,
        blue: parse_opt("blue")?,
        purple: parse_opt("purple")?,
        magenta: parse_opt("magenta")?,
    };
    hsl.validate()
        .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
    Ok(hsl)
}

fn merge_color_adjustment(
    base: &ColorAdjustment,
    patch: &Map<String, Value>,
    validate_keys: bool,
) -> Result<ColorAdjustment, AgentBridgeError> {
    if validate_keys {
        validate_object_keys(
            "parameter 'adjustment'",
            patch,
            &[
                "contrast",
                "exposure",
                "highlights",
                "hsl",
                "levels",
                "saturation",
                "shadows",
                "sharpness",
                "temperature",
                "tint",
                "vignette",
            ],
        )?;
    }
    let levels = match patch.get("levels") {
        Some(Value::Null) => None,
        Some(val) => Some(parse_levels_adjustment(val)?),
        None => base.levels,
    };
    let hsl = match patch.get("hsl") {
        Some(Value::Null) => None,
        Some(val) => Some(parse_hsl_adjustment(val)?),
        None => base.hsl,
    };
    Ok(ColorAdjustment {
        exposure: opt_f64(patch, "exposure")?.unwrap_or(base.exposure),
        contrast: opt_f64(patch, "contrast")?.unwrap_or(base.contrast),
        highlights: opt_f64(patch, "highlights")?.unwrap_or(base.highlights),
        shadows: opt_f64(patch, "shadows")?.unwrap_or(base.shadows),
        saturation: opt_f64(patch, "saturation")?.unwrap_or(base.saturation),
        temperature: opt_f64(patch, "temperature")?.unwrap_or(base.temperature),
        tint: opt_f64(patch, "tint")?.unwrap_or(base.tint),
        sharpness: opt_f64(patch, "sharpness")?.unwrap_or(base.sharpness),
        vignette: opt_f64(patch, "vignette")?.unwrap_or(base.vignette),
        levels,
        hsl,
    })
}

fn parse_curve_points(
    value: &Value,
    channel: &str,
) -> Result<Vec<CurveControlPoint>, AgentBridgeError> {
    let arr = value.as_array().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "Tone curve channel '{channel}' must be an array of points"
        ))
    })?;
    let mut points = Vec::with_capacity(arr.len());
    for (idx, entry) in arr.iter().enumerate() {
        if let Some(obj) = entry.as_object() {
            validate_object_keys(&format!("tone curve '{channel}[{idx}]'"), obj, &["x", "y"])?;
            points.push(CurveControlPoint {
                x: required_f64(obj, "x")?,
                y: required_f64(obj, "y")?,
            });
        } else if let Some(pair) = entry.as_array() {
            if pair.len() != 2 {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "Tone curve '{channel}' tuple point must have 2 elements"
                )));
            }
            let x = pair[0].as_f64().filter(|n| n.is_finite()).ok_or_else(|| {
                AgentBridgeError::InvalidRequest(format!(
                    "Tone curve '{channel}' point x must be a number"
                ))
            })?;
            let y = pair[1].as_f64().filter(|n| n.is_finite()).ok_or_else(|| {
                AgentBridgeError::InvalidRequest(format!(
                    "Tone curve '{channel}' point y must be a number"
                ))
            })?;
            points.push(CurveControlPoint { x, y });
        } else {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "Tone curve '{channel}' point must be {{x, y}} or [x, y]"
            )));
        }
    }
    Ok(points)
}

fn merge_color_wheel_offset(
    base: &ColorWheelOffset,
    patch: &Map<String, Value>,
    wheel_name: &str,
) -> Result<ColorWheelOffset, AgentBridgeError> {
    validate_object_keys(
        &format!("parameter '{wheel_name}'"),
        patch,
        &["b", "g", "luma", "r"],
    )?;
    Ok(ColorWheelOffset {
        r: opt_f64(patch, "r")?.unwrap_or(base.r),
        g: opt_f64(patch, "g")?.unwrap_or(base.g),
        b: opt_f64(patch, "b")?.unwrap_or(base.b),
        luma: opt_f64(patch, "luma")?.unwrap_or(base.luma),
    })
}

fn parse_cfill_rects(
    args: &Map<String, Value>,
    key: &str,
) -> Result<Vec<ContentAwareFillRect>, AgentBridgeError> {
    let Some(arr) = opt_array(args, key)? else {
        return Ok(Vec::new());
    };
    let mut out = Vec::with_capacity(arr.len());
    for (idx, item) in arr.iter().enumerate() {
        let obj = item.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!(
                "parameter '{key}[{idx}]' must be an object with x, y, width, height"
            ))
        })?;
        validate_object_keys(
            &format!("parameter '{key}[{idx}]'"),
            obj,
            &["height", "width", "x", "y"],
        )?;
        out.push(ContentAwareFillRect {
            x: required_u32(obj, "x")?,
            y: required_u32(obj, "y")?,
            width: required_u32(obj, "width")?,
            height: required_u32(obj, "height")?,
        });
    }
    Ok(out)
}

fn parse_brush_points(value: &Value) -> Result<Vec<(f64, f64)>, AgentBridgeError> {
    let arr = value.as_array().ok_or_else(|| {
        AgentBridgeError::InvalidRequest("Brush stroke 'points' must be an array".to_string())
    })?;
    let mut out = Vec::with_capacity(arr.len());
    for (idx, entry) in arr.iter().enumerate() {
        if let Some(obj) = entry.as_object() {
            validate_object_keys(&format!("parameter 'points[{idx}]'"), obj, &["x", "y"])?;
            out.push((required_f64(obj, "x")?, required_f64(obj, "y")?));
        } else if let Some(pair) = entry.as_array() {
            if pair.len() != 2 {
                return Err(AgentBridgeError::InvalidRequest(
                    "Brush point tuple must have 2 numbers [x, y]".to_string(),
                ));
            }
            let x = pair[0].as_f64().filter(|n| n.is_finite()).ok_or_else(|| {
                AgentBridgeError::InvalidRequest("Brush point x must be a number".to_string())
            })?;
            let y = pair[1].as_f64().filter(|n| n.is_finite()).ok_or_else(|| {
                AgentBridgeError::InvalidRequest("Brush point y must be a number".to_string())
            })?;
            out.push((x, y));
        } else {
            return Err(AgentBridgeError::InvalidRequest(
                "Brush point must be {x, y} or [x, y]".to_string(),
            ));
        }
    }
    Ok(out)
}
