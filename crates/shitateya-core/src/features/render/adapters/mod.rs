use std::fs;
use std::path::Path;

use crate::features::render::application::ports::ImageRendererPort;
use crate::features::render::domain::{
    ImageExportFormat, ImageExportResult, RenderError, RenderRequest, RenderedPreview,
};

/// Minimal valid 1x1 neutral-slate PNG used by the v0 walking skeleton until
/// the linear f32 compositor adapter replaces it in Issue #2.
const PLACEHOLDER_PNG_1X1: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
    0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x68, 0x6A, 0x6E, 0x00,
    0x00, 0x00, 0x63, 0x00, 0x22, 0x9C, 0x06, 0xB8, 0x8F, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E,
    0x44, 0xAE, 0x42, 0x60, 0x82,
];

#[derive(Default)]
pub struct WalkingSkeletonRenderer;

impl ImageRendererPort for WalkingSkeletonRenderer {
    fn render_preview(&self, request: &RenderRequest) -> Result<RenderedPreview, RenderError> {
        let (width, height) = request.effective_dimensions();
        Ok(RenderedPreview {
            project_id: request.project_id.clone(),
            revision: request.revision,
            width,
            height,
            mime_type: "image/png".to_string(),
            bytes: PLACEHOLDER_PNG_1X1.to_vec(),
        })
    }

    fn export_image(
        &self,
        request: &RenderRequest,
        output_path: &str,
        format: ImageExportFormat,
    ) -> Result<ImageExportResult, RenderError> {
        let preview = self.render_preview(request)?;
        let target = Path::new(output_path);
        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)
                    .map_err(|err| RenderError::Backend(format!("Create dir failed: {err}")))?;
            }
        }
        fs::write(target, &preview.bytes)
            .map_err(|err| RenderError::Backend(format!("Write image failed: {err}")))?;
        let byte_size = u32::try_from(preview.bytes.len()).unwrap_or(u32::MAX);
        Ok(ImageExportResult {
            output_path: output_path.to_string(),
            format,
            width: preview.width,
            height: preview.height,
            byte_size,
        })
    }
}
