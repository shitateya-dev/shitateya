use std::path::PathBuf;

use shitateya_core::app::{execute_alpha_matting_image_file, AlphaMattingImageRequest};

use crate::commands::run_blocking;
use crate::contracts::{AlphaMattingImageInput, AlphaMattingImageResultDto, AppError};

#[tauri::command]
#[specta::specta]
pub async fn photo_alpha_matting(
    input: AlphaMattingImageInput,
) -> Result<AlphaMattingImageResultDto, AppError> {
    run_blocking(move || {
        let req = AlphaMattingImageRequest {
            input_path: PathBuf::from(input.input_path),
            trimap_path: PathBuf::from(input.trimap_path),
            output_path: PathBuf::from(input.output_path),
            output_matte_path: input.output_matte_path.map(PathBuf::from),
            radius: input.radius,
            epsilon: input.epsilon,
            iterations: input.iterations,
            edge_shift: input.edge_shift,
            feather_radius: input.feather_radius,
            contrast_boost: input.contrast_boost,
            decontaminate_strength: input.decontaminate_strength,
            overwrite: input.overwrite.unwrap_or(false),
        };
        let report = execute_alpha_matting_image_file(&req)?;
        Ok(AlphaMattingImageResultDto {
            output_path: report.output_path,
            output_matte_path: report.output_matte_path,
            width: report.width,
            height: report.height,
            input_format: report.input_format,
            trimap_format: report.trimap_format,
            output_format: report.output_format,
            radius: report.radius,
            epsilon: report.epsilon,
            iterations: report.iterations,
            edge_shift: report.edge_shift,
            feather_radius: report.feather_radius,
            contrast_boost: report.contrast_boost,
            decontaminate_strength: report.decontaminate_strength,
            foreground_pixels: u32::try_from(report.foreground_pixels).unwrap_or(u32::MAX),
            background_pixels: u32::try_from(report.background_pixels).unwrap_or(u32::MAX),
            unknown_pixels: u32::try_from(report.unknown_pixels).unwrap_or(u32::MAX),
            semi_transparent_pixels: u32::try_from(report.semi_transparent_pixels)
                .unwrap_or(u32::MAX),
            decontaminated_pixels: u32::try_from(report.decontaminated_pixels).unwrap_or(u32::MAX),
            transparent_normalized_pixels: u32::try_from(report.transparent_normalized_pixels)
                .unwrap_or(u32::MAX),
            mean_unknown_alpha: report.mean_unknown_alpha,
            spill_green_mean_after: report.spill_green_mean_after,
            spill_blue_mean_after: report.spill_blue_mean_after,
            output_bytes: u32::try_from(report.output_bytes).unwrap_or(u32::MAX),
            matte_bytes: report
                .matte_bytes
                .map(|v| u32::try_from(v).unwrap_or(u32::MAX)),
            elapsed_ms: u32::try_from(report.elapsed_ms).unwrap_or(u32::MAX),
        })
    })
    .await
}
