use crate::features::render::application::ports::ImageRendererPort;
use crate::features::render::domain::{
    ImageExportFormat, ImageExportResult, RenderError, RenderRequest, RenderedPreview,
};

pub struct RenderFlows<'a> {
    renderer: &'a dyn ImageRendererPort,
}

impl<'a> RenderFlows<'a> {
    pub fn new(renderer: &'a dyn ImageRendererPort) -> Self {
        Self { renderer }
    }

    pub fn render_preview(&self, request: &RenderRequest) -> Result<RenderedPreview, RenderError> {
        request.validate()?;
        self.renderer.render_preview(request)
    }

    pub fn export_image(
        &self,
        request: &RenderRequest,
        output_path: &str,
        format: ImageExportFormat,
    ) -> Result<ImageExportResult, RenderError> {
        request.validate()?;
        if output_path.trim().is_empty() {
            return Err(RenderError::InvalidRequest(
                "Export output path must not be empty".to_string(),
            ));
        }
        self.renderer.export_image(request, output_path, format)
    }
}
