//! Stateless MCP tool handler for pure-Rust color-guided alpha matting and
//! foreground boundary color decontamination.

use std::path::PathBuf;

use serde_json::{json, Map, Value};
use shitateya_core::app::{execute_alpha_matting_image_file, AlphaMattingImageRequest, CoreError};
use shitateya_core::features::agent_bridge::domain::AgentBridgeError;
use shitateya_core::features::render::domain::RenderError;

use super::args::{
    opt_bool, opt_f64, opt_u32, required_str, validate_f64_range, validate_object_keys,
};
use super::ShitateyaMcpExecutor;

pub(super) fn try_execute_stateless(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "photo_alpha_matting" => executor.tool_photo_alpha_matting(args),
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_photo_alpha_matting(
        &self,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        validate_object_keys(
            "photo_alpha_matting",
            args,
            &[
                "contrast_boost",
                "decontaminate_strength",
                "edge_shift",
                "epsilon",
                "feather_radius",
                "input_path",
                "iterations",
                "output_matte_path",
                "output_path",
                "overwrite",
                "radius",
                "trimap_path",
            ],
        )?;
        let input_path = PathBuf::from(required_str(args, "input_path")?);
        let trimap_path = PathBuf::from(required_str(args, "trimap_path")?);
        let output_path = PathBuf::from(required_str(args, "output_path")?);
        // Reject empty or whitespace-only output_matte_path explicitly instead of coercing to None.
        let output_matte_path = match args.get("output_matte_path") {
            None => None,
            Some(Value::String(s)) => {
                if s.trim().is_empty() {
                    return Err(AgentBridgeError::InvalidRequest(
                        "output_matte_path が空です。".to_string(),
                    ));
                }
                Some(PathBuf::from(s))
            }
            Some(_) => {
                return Err(AgentBridgeError::InvalidRequest(
                    "output_matte_path must be a string".to_string(),
                ));
            }
        };
        let radius = opt_u32(args, "radius")?;
        let epsilon = opt_f64(args, "epsilon")?;
        if let Some(v) = epsilon {
            validate_f64_range("epsilon", v, 1e-8, 1.0, None)?;
        }
        let iterations = opt_u32(args, "iterations")?;
        let edge_shift = opt_f64(args, "edge_shift")?;
        if let Some(v) = edge_shift {
            validate_f64_range("edge_shift", v, -1.0, 1.0, None)?;
        }
        let feather_radius = opt_u32(args, "feather_radius")?;
        let contrast_boost = opt_f64(args, "contrast_boost")?;
        if let Some(v) = contrast_boost {
            validate_f64_range("contrast_boost", v, 0.0, 1.0, None)?;
        }
        let decontaminate_strength = opt_f64(args, "decontaminate_strength")?;
        if let Some(v) = decontaminate_strength {
            validate_f64_range("decontaminate_strength", v, 0.0, 1.0, None)?;
        }
        let overwrite = opt_bool(args, "overwrite")?.unwrap_or(false);

        let req = AlphaMattingImageRequest {
            input_path,
            trimap_path,
            output_path,
            output_matte_path,
            radius,
            epsilon,
            iterations,
            edge_shift,
            feather_radius,
            contrast_boost,
            decontaminate_strength,
            overwrite,
        };
        let report = execute_alpha_matting_image_file(&req).map_err(|err| match err {
            CoreError::Render(RenderError::InvalidRequest(msg)) => {
                AgentBridgeError::InvalidRequest(msg)
            }
            other => AgentBridgeError::SyncFailure(other.to_string()),
        })?;
        Ok(json!({
            "output_path": report.output_path,
            "output_matte_path": report.output_matte_path,
            "width": report.width,
            "height": report.height,
            "input_format": report.input_format,
            "trimap_format": report.trimap_format,
            "output_format": report.output_format,
            "radius": report.radius,
            "epsilon": report.epsilon,
            "iterations": report.iterations,
            "edge_shift": report.edge_shift,
            "feather_radius": report.feather_radius,
            "contrast_boost": report.contrast_boost,
            "decontaminate_strength": report.decontaminate_strength,
            "foreground_pixels": report.foreground_pixels,
            "background_pixels": report.background_pixels,
            "unknown_pixels": report.unknown_pixels,
            "semi_transparent_pixels": report.semi_transparent_pixels,
            "decontaminated_pixels": report.decontaminated_pixels,
            "transparent_normalized_pixels": report.transparent_normalized_pixels,
            "mean_unknown_alpha": report.mean_unknown_alpha,
            "spill_green_mean_after": report.spill_green_mean_after,
            "spill_blue_mean_after": report.spill_blue_mean_after,
            "output_bytes": report.output_bytes,
            "matte_bytes": report.matte_bytes,
            "elapsed_ms": report.elapsed_ms,
        }))
    }
}
