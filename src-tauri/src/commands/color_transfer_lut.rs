use std::path::PathBuf;

use shitateya_core::app::{execute_color_transfer_lut_file, ColorTransferLutFileRequest};

use crate::commands::run_blocking;
use crate::contracts::{AppError, ColorTransferLutInput, ColorTransferLutResultDto};

#[tauri::command]
#[specta::specta]
pub async fn shitateya_color_transfer_lut(
    input: ColorTransferLutInput,
) -> Result<ColorTransferLutResultDto, AppError> {
    run_blocking(move || {
        let req = ColorTransferLutFileRequest {
            source_path: PathBuf::from(input.source_path),
            reference_path: input.reference_path.map(PathBuf::from),
            apply_cube_lut_path: input.apply_cube_lut_path.map(PathBuf::from),
            output_path: PathBuf::from(input.output_path),
            method: input.method,
            strength: input.strength,
            preserve_luminance: input.preserve_luminance,
            max_gain: input.max_gain,
            covariance_eps: input.covariance_eps,
            lut_grid_size: input.lut_grid_size.map(|n| n as usize),
            output_cube_lut_path: input.output_cube_lut_path.map(PathBuf::from),
            lut_title: input.lut_title,
            output_format: input.output_format,
            quality: input.quality,
            speed: input.speed,
            overwrite: input.overwrite.unwrap_or(false),
        };
        let report = execute_color_transfer_lut_file(&req)?;
        Ok(ColorTransferLutResultDto {
            operation: report.operation,
            output_path: report.output_path,
            width: report.width,
            height: report.height,
            source_format: report.source_format,
            reference_format: report.reference_format,
            output_format: report.output_format,
            method: report.method,
            strength: report.strength,
            preserve_luminance: report.preserve_luminance,
            max_gain: report.max_gain,
            covariance_eps: report.covariance_eps,
            valid_src_pixels: u32::try_from(report.valid_src_pixels).unwrap_or(u32::MAX),
            valid_ref_pixels: report
                .valid_ref_pixels
                .map(|v| u32::try_from(v).unwrap_or(u32::MAX)),
            transparent_pixels: u32::try_from(report.transparent_pixels).unwrap_or(u32::MAX),
            alpha_preserved: report.alpha_preserved,
            delta_e_before: report.delta_e_before,
            delta_e_after: report.delta_e_after,
            delta_e_reduction_pct: report.delta_e_reduction_pct,
            cov_frobenius_before: report.cov_frobenius_before,
            cov_frobenius_after: report.cov_frobenius_after,
            mean_abs_delta_rgb: report.mean_abs_delta_rgb,
            lut_generated: report.lut_generated,
            lut_applied: report.lut_applied,
            lut_grid_size: report.lut_grid_size,
            lut_bytes: report
                .lut_bytes
                .map(|v| u32::try_from(v).unwrap_or(u32::MAX)),
            output_cube_lut_path: report.output_cube_lut_path,
            lut_title: report.lut_title,
            output_bytes: u32::try_from(report.output_bytes).unwrap_or(u32::MAX),
            elapsed_ms: u32::try_from(report.elapsed_ms).unwrap_or(u32::MAX),
        })
    })
    .await
}
