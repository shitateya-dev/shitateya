use crate::features::render::application::ports::ImageRendererPort;
use crate::features::render::domain::{
    composite_scene, DecodedLayerImage, ImageExportFormat, ImageExportResult, LinearCanvas,
    RenderError, RenderRequest, RenderedPreview,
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
        let canvas = self.evaluate_scene(request)?;
        let rgba8 = canvas.to_rgba8();
        let bytes = self.renderer.encode_image(
            canvas.width(),
            canvas.height(),
            &rgba8,
            ImageExportFormat::Png,
        )?;

        Ok(RenderedPreview {
            project_id: request.project_id.clone(),
            revision: request.revision,
            width: canvas.width(),
            height: canvas.height(),
            mime_type: "image/png".to_string(),
            bytes,
        })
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

        let canvas = self.evaluate_scene(request)?;
        let rgba8 = canvas.to_rgba8();
        let bytes = self
            .renderer
            .encode_image(canvas.width(), canvas.height(), &rgba8, format)?;
        self.renderer.write_exported_bytes(output_path, &bytes)?;

        let byte_size = u32::try_from(bytes.len()).unwrap_or(u32::MAX);
        Ok(ImageExportResult {
            output_path: output_path.to_string(),
            format,
            width: canvas.width(),
            height: canvas.height(),
            byte_size,
        })
    }

    fn evaluate_scene(&self, request: &RenderRequest) -> Result<LinearCanvas, RenderError> {
        let mut decoded_layers: Vec<Option<DecodedLayerImage>> =
            Vec::with_capacity(request.layers.len());
        for layer in &request.layers {
            let decoded = if layer.visible && layer.opacity > 0.0 {
                match layer.source_path.as_deref() {
                    Some(path) if !path.trim().is_empty() => {
                        self.renderer.load_layer_image(path)?
                    }
                    _ => None,
                }
            } else {
                None
            };
            decoded_layers.push(decoded);
        }

        composite_scene(request, &decoded_layers)
    }
}
