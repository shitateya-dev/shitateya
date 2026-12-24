//! Stateless MCP tool handler for pure-Rust CIELAB optimal transport color match
//! transfer and `.cube` 3D LUT distillation / tetrahedral interpolation.

use std::path::PathBuf;

use serde_json::{json, Map, Value};
use shitateya_core::app::{
    execute_color_transfer_lut_file, ColorTransferLutFileRequest, CoreError,
};
use shitateya_core::features::agent_bridge::domain::AgentBridgeError;
use shitateya_core::features::render::domain::RenderError;

use super::args::{
    opt_bool, opt_f64, opt_str, opt_u32, required_str, validate_f64_range, validate_object_keys,
};
use super::ShitateyaMcpExecutor;

pub(super) fn try_execute_stateless(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "shitateya_color_transfer_lut" => executor.tool_shitateya_color_transfer_lut(args),
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_shitateya_color_transfer_lut(
        &self,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        validate_object_keys(
            "shitateya_color_transfer_lut",
            args,
            &[
                "apply_cube_lut_path",
                "covariance_eps",
                "lut_grid_size",
                "lut_title",
                "max_gain",
                "method",
                "output_cube_lut_path",
                "output_format",
                "output_path",
                "overwrite",
                "preserve_luminance",
                "quality",
                "reference_path",
                "source_path",
                "speed",
                "strength",
            ],
        )?;
        let source_path = PathBuf::from(required_str(args, "source_path")?);
        let reference_path = opt_str(args, "reference_path")?.map(PathBuf::from);
        let apply_cube_lut_path = opt_str(args, "apply_cube_lut_path")?.map(PathBuf::from);
        let output_path = PathBuf::from(required_str(args, "output_path")?);
        let method = opt_str(args, "method")?.map(str::to_string);
        let strength = opt_f64(args, "strength")?;
        if let Some(v) = strength {
            validate_f64_range("strength", v, 0.0, 1.0, None)?;
        }
        let preserve_luminance = opt_bool(args, "preserve_luminance")?;
        let max_gain = opt_f64(args, "max_gain")?;
        if let Some(v) = max_gain {
            validate_f64_range("max_gain", v, 1.0, 16.0, None)?;
        }
        let covariance_eps = opt_f64(args, "covariance_eps")?;
        if let Some(v) = covariance_eps {
            validate_f64_range("covariance_eps", v, 1e-12, 100.0, None)?;
        }
        let lut_grid_size = opt_u32(args, "lut_grid_size")?.map(|v| v as usize);
        let output_cube_lut_path = opt_str(args, "output_cube_lut_path")?.map(PathBuf::from);
        let lut_title = opt_str(args, "lut_title")?.map(str::to_string);
        let output_format = opt_str(args, "output_format")?.map(str::to_string);
        let quality = opt_u32(args, "quality")?;
        let speed = opt_u32(args, "speed")?;
        let overwrite = opt_bool(args, "overwrite")?.unwrap_or(false);

        let req = ColorTransferLutFileRequest {
            source_path,
            reference_path,
            apply_cube_lut_path,
            output_path,
            method,
            strength,
            preserve_luminance,
            max_gain,
            covariance_eps,
            lut_grid_size,
            output_cube_lut_path,
            lut_title,
            output_format,
            quality,
            speed,
            overwrite,
        };
        let report = execute_color_transfer_lut_file(&req).map_err(|err| match err {
            CoreError::Render(RenderError::InvalidRequest(msg)) => {
                AgentBridgeError::InvalidRequest(msg)
            }
            other => AgentBridgeError::SyncFailure(other.to_string()),
        })?;
        Ok(json!({
            "operation": report.operation,
            "output_path": report.output_path,
            "width": report.width,
            "height": report.height,
            "source_format": report.source_format,
            "reference_format": report.reference_format,
            "output_format": report.output_format,
            "method": report.method,
            "strength": report.strength,
            "preserve_luminance": report.preserve_luminance,
            "max_gain": report.max_gain,
            "covariance_eps": report.covariance_eps,
            "valid_src_pixels": report.valid_src_pixels,
            "valid_ref_pixels": report.valid_ref_pixels,
            "transparent_pixels": report.transparent_pixels,
            "alpha_preserved": report.alpha_preserved,
            "delta_e_before": report.delta_e_before,
            "delta_e_after": report.delta_e_after,
            "delta_e_reduction_pct": report.delta_e_reduction_pct,
            "cov_frobenius_before": report.cov_frobenius_before,
            "cov_frobenius_after": report.cov_frobenius_after,
            "mean_abs_delta_rgb": report.mean_abs_delta_rgb,
            "lut_generated": report.lut_generated,
            "lut_applied": report.lut_applied,
            "lut_grid_size": report.lut_grid_size,
            "lut_bytes": report.lut_bytes,
            "output_cube_lut_path": report.output_cube_lut_path,
            "lut_title": report.lut_title,
            "output_bytes": report.output_bytes,
            "elapsed_ms": report.elapsed_ms,
        }))
    }
}
