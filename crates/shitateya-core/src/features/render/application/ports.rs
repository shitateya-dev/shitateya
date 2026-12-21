use crate::features::render::domain::{
    ImageExportFormat, ImageExportResult, RenderError, RenderRequest, RenderedPreview,
};

pub trait ImageRendererPort: Send + Sync {
    fn render_preview(&self, request: &RenderRequest) -> Result<RenderedPreview, RenderError>;
    fn export_image(
        &self,
        request: &RenderRequest,
        output_path: &str,
        format: ImageExportFormat,
    ) -> Result<ImageExportResult, RenderError>;
}
