use crate::features::render::application::ports::{ImageRendererPort, TextRasterizerPort};
use crate::features::render::domain::{
    build_retouch_psd_document_from_sources, composite_pro_scene, composite_retouch_layers,
    composite_scene, compute_rgb_histogram, export_psd_bytes, DecodedLayerImage, ImageExportFormat,
    ImageExportResult, LinearCanvas, ProImageExportResult, ProRenderRequest, ProRenderedBuffer,
    ProRenderedPreview, PsdExportResult, RenderError, RenderRequest, RenderedPreview,
    RetouchLayerSource, RetouchRenderRequest, RgbHistogram, TextCoverageMask, VectorContentSpec,
    VectorPlacement,
};

pub struct RenderFlows<'a> {
    renderer: &'a dyn ImageRendererPort,
    text_rasterizer: &'a dyn TextRasterizerPort,
}

impl<'a> RenderFlows<'a> {
    pub fn new(
        renderer: &'a dyn ImageRendererPort,
        text_rasterizer: &'a dyn TextRasterizerPort,
    ) -> Self {
        Self {
            renderer,
            text_rasterizer,
        }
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

    /// Evaluates a pro scene (free transforms, ordered effects, alpha/luminance masks, color presets),
    /// encodes a PNG preview, and computes its exact 256-bin RGB + luminance histogram.
    pub fn render_pro_preview(
        &self,
        request: &ProRenderRequest,
    ) -> Result<ProRenderedPreview, RenderError> {
        request.validate()?;
        let canvas = self.evaluate_pro_scene(request)?;
        let histogram = compute_rgb_histogram(&canvas);
        let rgba8 = canvas.to_rgba8();
        let bytes = self.renderer.encode_image(
            canvas.width(),
            canvas.height(),
            &rgba8,
            ImageExportFormat::Png,
        )?;

        Ok(ProRenderedPreview {
            preview: RenderedPreview {
                project_id: request.project_id.clone(),
                revision: request.revision,
                width: canvas.width(),
                height: canvas.height(),
                mime_type: "image/png".to_string(),
                bytes,
            },
            histogram,
        })
    }

    /// Evaluates a pro scene from file-backed layers, encodes PNG/JPEG/WebP, persists to disk,
    /// and returns export metadata alongside the 256-bin RGB + luminance histogram.
    pub fn export_pro_image(
        &self,
        request: &ProRenderRequest,
        output_path: &str,
        format: ImageExportFormat,
    ) -> Result<ProImageExportResult, RenderError> {
        request.validate()?;
        if output_path.trim().is_empty() {
            return Err(RenderError::InvalidRequest(
                "Export output path must not be empty".to_string(),
            ));
        }

        let canvas = self.evaluate_pro_scene(request)?;
        let histogram = compute_rgb_histogram(&canvas);
        let rgba8 = canvas.to_rgba8();
        let bytes = self
            .renderer
            .encode_image(canvas.width(), canvas.height(), &rgba8, format)?;
        self.renderer.write_exported_bytes(output_path, &bytes)?;

        let byte_size = u32::try_from(bytes.len()).unwrap_or(u32::MAX);
        Ok(ProImageExportResult {
            export: ImageExportResult {
                output_path: output_path.to_string(),
                format,
                width: canvas.width(),
                height: canvas.height(),
                byte_size,
            },
            histogram,
        })
    }

    /// Evaluates a pro scene and computes its 256-bin RGB + luminance histogram without image encoding.
    pub fn analyze_pro_histogram(
        &self,
        request: &ProRenderRequest,
    ) -> Result<RgbHistogram, RenderError> {
        request.validate()?;
        let canvas = self.evaluate_pro_scene(request)?;
        Ok(compute_rgb_histogram(&canvas))
    }

    /// Composites in-memory decoded RGBA8 layer buffers through the full pro pipeline,
    /// returning encoded PNG/JPEG/WebP bytes and the 256-bin RGB + luminance histogram.
    pub fn render_pro_buffers(
        &self,
        request: &ProRenderRequest,
        decoded_layers: &[Option<DecodedLayerImage>],
        format: ImageExportFormat,
    ) -> Result<ProRenderedBuffer, RenderError> {
        request.validate()?;
        let canvas = composite_pro_scene(request, decoded_layers)?;
        let histogram = compute_rgb_histogram(&canvas);
        let rgba8 = canvas.to_rgba8();
        let bytes = self
            .renderer
            .encode_image(canvas.width(), canvas.height(), &rgba8, format)?;

        Ok(ProRenderedBuffer {
            width: canvas.width(),
            height: canvas.height(),
            format,
            mime_type: mime_type_for(format).to_string(),
            bytes,
            histogram,
        })
    }

    /// Composites in-memory decoded RGBA8 layer buffers through the full pro pipeline,
    /// exports PNG/JPEG/WebP to disk, and returns export metadata with the 256-bin histogram.
    pub fn export_pro_buffers(
        &self,
        request: &ProRenderRequest,
        decoded_layers: &[Option<DecodedLayerImage>],
        output_path: &str,
        format: ImageExportFormat,
    ) -> Result<ProImageExportResult, RenderError> {
        request.validate()?;
        if output_path.trim().is_empty() {
            return Err(RenderError::InvalidRequest(
                "Export output path must not be empty".to_string(),
            ));
        }

        let canvas = composite_pro_scene(request, decoded_layers)?;
        let histogram = compute_rgb_histogram(&canvas);
        let rgba8 = canvas.to_rgba8();
        let bytes = self
            .renderer
            .encode_image(canvas.width(), canvas.height(), &rgba8, format)?;
        self.renderer.write_exported_bytes(output_path, &bytes)?;

        let byte_size = u32::try_from(bytes.len()).unwrap_or(u32::MAX);
        Ok(ProImageExportResult {
            export: ImageExportResult {
                output_path: output_path.to_string(),
                format,
                width: canvas.width(),
                height: canvas.height(),
                byte_size,
            },
            histogram,
        })
    }

    /// Decodes visible in-memory encoded image buffers (PNG/JPEG/WebP), runs the full pro
    /// compositing pipeline, and returns the encoded output plus 256-bin histogram.
    pub fn render_pro_encoded_layers(
        &self,
        request: &ProRenderRequest,
        encoded_layers: &[Option<&[u8]>],
        format: ImageExportFormat,
    ) -> Result<ProRenderedBuffer, RenderError> {
        request.validate()?;
        if encoded_layers.len() != request.layers.len() {
            return Err(RenderError::InvalidRequest(
                "Encoded layer count does not match pro render request layer count".to_string(),
            ));
        }

        let mut decoded_layers = Vec::with_capacity(request.layers.len());
        for (layer, encoded) in request.layers.iter().zip(encoded_layers.iter()) {
            let decoded = if layer.visible && layer.opacity > 0.0 {
                match encoded {
                    Some(bytes) => Some(self.renderer.decode_image_bytes(bytes)?),
                    None => None,
                }
            } else {
                None
            };
            decoded_layers.push(decoded);
        }

        self.render_pro_buffers(request, &decoded_layers, format)
    }

    /// Evaluates a full retouch scene (tone curves, brush/mask strokes, feathered selections,
    /// transforms, effects, presets), encodes a PNG preview, and computes its 256-bin histogram.
    pub fn render_retouch_preview(
        &self,
        request: &RetouchRenderRequest,
    ) -> Result<ProRenderedPreview, RenderError> {
        self.render_retouch_preview_bounded(request, None)
    }

    /// Evaluates a full retouch scene scaled to fit within `max_edge` (when specified) so GUI
    /// previews of high-resolution photos stay responsive and memory-bounded without affecting
    /// full-resolution exports.
    pub fn render_retouch_preview_bounded(
        &self,
        request: &RetouchRenderRequest,
        max_edge: Option<u32>,
    ) -> Result<ProRenderedPreview, RenderError> {
        request.validate()?;
        let scaled = scale_retouch_request_to_max_edge(request, max_edge);
        let effective = scaled.as_ref().unwrap_or(request);
        let layer_cap = max_edge.map(|limit| limit.max(effective.width.max(effective.height)));
        let canvas = self.evaluate_retouch_scene_with_cap(effective, layer_cap)?;
        let histogram = compute_rgb_histogram(&canvas);
        let rgba8 = canvas.to_rgba8();
        let bytes = self.renderer.encode_image(
            canvas.width(),
            canvas.height(),
            &rgba8,
            ImageExportFormat::Png,
        )?;

        Ok(ProRenderedPreview {
            preview: RenderedPreview {
                project_id: request.project_id.clone(),
                revision: request.revision,
                width: canvas.width(),
                height: canvas.height(),
                mime_type: "image/png".to_string(),
                bytes,
            },
            histogram,
        })
    }

    /// Evaluates a full retouch scene from file-backed layers, encodes PNG/JPEG/WebP, persists
    /// to disk, and returns export metadata paired with the 256-bin RGB + luminance histogram.
    pub fn export_retouch_image(
        &self,
        request: &RetouchRenderRequest,
        output_path: &str,
        format: ImageExportFormat,
    ) -> Result<ProImageExportResult, RenderError> {
        request.validate()?;
        if output_path.trim().is_empty() {
            return Err(RenderError::InvalidRequest(
                "Export output path must not be empty".to_string(),
            ));
        }

        let canvas = self.evaluate_retouch_scene(request)?;
        let histogram = compute_rgb_histogram(&canvas);
        let rgba8 = canvas.to_rgba8();
        let bytes = self
            .renderer
            .encode_image(canvas.width(), canvas.height(), &rgba8, format)?;
        self.renderer.write_exported_bytes(output_path, &bytes)?;

        let byte_size = u32::try_from(bytes.len()).unwrap_or(u32::MAX);
        Ok(ProImageExportResult {
            export: ImageExportResult {
                output_path: output_path.to_string(),
                format,
                width: canvas.width(),
                height: canvas.height(),
                byte_size,
            },
            histogram,
        })
    }

    /// Evaluates every layer of a non-destructive retouch scene individually (including hidden
    /// layers so visibility toggles stay intact in Photoshop), encodes a Photoshop Version 1
    /// multi-layer `.psd` binary with its flattened composite, and persists it via the port.
    pub fn export_retouch_psd(
        &self,
        request: &RetouchRenderRequest,
        layer_names: Option<&[String]>,
        output_path: &str,
    ) -> Result<PsdExportResult, RenderError> {
        request.validate()?;
        if output_path.trim().is_empty() {
            return Err(RenderError::InvalidRequest(
                "Export output path must not be empty".to_string(),
            ));
        }
        if let Some(names) = layer_names {
            if names.len() != request.layers.len() {
                return Err(RenderError::InvalidRequest(format!(
                    "Layer name count {} does not match retouch render request layer count {}",
                    names.len(),
                    request.layers.len()
                )));
            }
        }

        // Hidden layers keep their pixels so visibility toggles stay intact in Photoshop.
        let rasters = self.load_raster_layers(request, None, true)?;
        let texts = self.lay_out_text_layers(request, true)?;
        let document = build_retouch_psd_document_from_sources(
            request,
            &layer_sources(&rasters, &texts)?,
            layer_names,
        )?;
        let bytes = export_psd_bytes(&document)?;
        self.renderer.write_exported_bytes(output_path, &bytes)?;

        let byte_size = u32::try_from(bytes.len()).unwrap_or(u32::MAX);
        Ok(PsdExportResult {
            output_path: output_path.to_string(),
            width: document.width,
            height: document.height,
            layer_count: document.layers.len() as u32,
            byte_size,
        })
    }

    /// Evaluates a full retouch scene and returns its 256-bin RGB + luminance histogram.
    pub fn analyze_retouch_histogram(
        &self,
        request: &RetouchRenderRequest,
    ) -> Result<RgbHistogram, RenderError> {
        self.analyze_retouch_histogram_bounded(request, None)
    }

    /// Evaluates a full retouch scene bounded to `max_edge` for interactive histogram updates.
    pub fn analyze_retouch_histogram_bounded(
        &self,
        request: &RetouchRenderRequest,
        max_edge: Option<u32>,
    ) -> Result<RgbHistogram, RenderError> {
        request.validate()?;
        let scaled = scale_retouch_request_to_max_edge(request, max_edge);
        let effective = scaled.as_ref().unwrap_or(request);
        let layer_cap = max_edge.map(|limit| limit.max(effective.width.max(effective.height)));
        let canvas = self.evaluate_retouch_scene_with_cap(effective, layer_cap)?;
        Ok(compute_rgb_histogram(&canvas))
    }

    /// Composites in-memory decoded RGBA8 layer buffers through the full retouch pipeline,
    /// returning encoded image bytes and the 256-bin RGB + luminance histogram.
    pub fn render_retouch_buffers(
        &self,
        request: &RetouchRenderRequest,
        decoded_layers: &[Option<DecodedLayerImage>],
        format: ImageExportFormat,
    ) -> Result<ProRenderedBuffer, RenderError> {
        request.validate()?;
        let texts = self.lay_out_text_layers(request, false)?;
        let canvas = composite_retouch_layers(request, &layer_sources(decoded_layers, &texts)?)?;
        let histogram = compute_rgb_histogram(&canvas);
        let rgba8 = canvas.to_rgba8();
        let bytes = self
            .renderer
            .encode_image(canvas.width(), canvas.height(), &rgba8, format)?;

        Ok(ProRenderedBuffer {
            width: canvas.width(),
            height: canvas.height(),
            format,
            mime_type: mime_type_for(format).to_string(),
            bytes,
            histogram,
        })
    }

    /// Composites in-memory decoded RGBA8 layer buffers through the full retouch pipeline,
    /// exports PNG/JPEG/WebP to disk, and returns export metadata with the 256-bin histogram.
    pub fn export_retouch_buffers(
        &self,
        request: &RetouchRenderRequest,
        decoded_layers: &[Option<DecodedLayerImage>],
        output_path: &str,
        format: ImageExportFormat,
    ) -> Result<ProImageExportResult, RenderError> {
        request.validate()?;
        if output_path.trim().is_empty() {
            return Err(RenderError::InvalidRequest(
                "Export output path must not be empty".to_string(),
            ));
        }

        let texts = self.lay_out_text_layers(request, false)?;
        let canvas = composite_retouch_layers(request, &layer_sources(decoded_layers, &texts)?)?;
        let histogram = compute_rgb_histogram(&canvas);
        let rgba8 = canvas.to_rgba8();
        let bytes = self
            .renderer
            .encode_image(canvas.width(), canvas.height(), &rgba8, format)?;
        self.renderer.write_exported_bytes(output_path, &bytes)?;

        let byte_size = u32::try_from(bytes.len()).unwrap_or(u32::MAX);
        Ok(ProImageExportResult {
            export: ImageExportResult {
                output_path: output_path.to_string(),
                format,
                width: canvas.width(),
                height: canvas.height(),
                byte_size,
            },
            histogram,
        })
    }

    /// Decodes visible in-memory encoded layer buffers, runs the full retouch compositing
    /// pipeline, and returns the encoded image plus 256-bin histogram.
    pub fn render_retouch_encoded_layers(
        &self,
        request: &RetouchRenderRequest,
        encoded_layers: &[Option<&[u8]>],
        format: ImageExportFormat,
    ) -> Result<ProRenderedBuffer, RenderError> {
        request.validate()?;
        if encoded_layers.len() != request.layers.len() {
            return Err(RenderError::InvalidRequest(
                "Encoded layer count does not match retouch render request layer count".to_string(),
            ));
        }

        let mut decoded_layers = Vec::with_capacity(request.layers.len());
        for (layer, encoded) in request.layers.iter().zip(encoded_layers.iter()) {
            let decoded = if layer.base.visible && layer.base.opacity > 0.0 {
                match encoded {
                    Some(bytes) => Some(self.renderer.decode_image_bytes(bytes)?),
                    None => None,
                }
            } else {
                None
            };
            decoded_layers.push(decoded);
        }

        self.render_retouch_buffers(request, &decoded_layers, format)
    }

    /// Evaluates a full retouch scene and samples the exact sRGB RGBA8 color at `(x, y)`
    /// (for non-destructive eyedropper color picking).
    pub fn sample_retouch_pixel(
        &self,
        request: &RetouchRenderRequest,
        x: u32,
        y: u32,
    ) -> Result<[u8; 4], RenderError> {
        request.validate()?;
        let canvas = self.evaluate_retouch_scene(request)?;
        canvas.sample_srgb_pixel(x, y).ok_or_else(|| {
            RenderError::InvalidRequest(format!(
                "Sample coordinate ({x}, {y}) is outside rendered canvas {}x{}",
                canvas.width(),
                canvas.height()
            ))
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

    fn evaluate_pro_scene(&self, request: &ProRenderRequest) -> Result<LinearCanvas, RenderError> {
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

        composite_pro_scene(request, &decoded_layers)
    }

    fn evaluate_retouch_scene(
        &self,
        request: &RetouchRenderRequest,
    ) -> Result<LinearCanvas, RenderError> {
        self.evaluate_retouch_scene_with_cap(request, None)
    }

    fn evaluate_retouch_scene_with_cap(
        &self,
        request: &RetouchRenderRequest,
        max_layer_edge: Option<u32>,
    ) -> Result<LinearCanvas, RenderError> {
        let rasters = self.load_raster_layers(request, max_layer_edge, false)?;
        let texts = self.lay_out_text_layers(request, false)?;
        composite_retouch_layers(request, &layer_sources(&rasters, &texts)?)
    }

    /// Decodes the raster source of each layer (skipping hidden layers unless `include_hidden`).
    fn load_raster_layers(
        &self,
        request: &RetouchRenderRequest,
        max_layer_edge: Option<u32>,
        include_hidden: bool,
    ) -> Result<Vec<Option<DecodedLayerImage>>, RenderError> {
        request
            .layers
            .iter()
            .map(|layer| {
                let shown = layer.base.visible && layer.base.opacity > 0.0;
                match layer.base.source_path.as_deref() {
                    Some(path) if (shown || include_hidden) && !path.trim().is_empty() => {
                        self.renderer.load_layer_image_bounded(path, max_layer_edge)
                    }
                    _ => Ok(None),
                }
            })
            .collect()
    }

    /// Lays out the glyphs of each text layer at its transformed position on the canvas.
    fn lay_out_text_layers(
        &self,
        request: &RetouchRenderRequest,
        include_hidden: bool,
    ) -> Result<Vec<Option<TextCoverageMask>>, RenderError> {
        request
            .layers
            .iter()
            .map(|layer| {
                let shown = layer.base.visible && layer.base.opacity > 0.0;
                let Some(vector) = layer.vector.as_ref().filter(|_| shown || include_hidden) else {
                    return Ok(None);
                };
                let VectorContentSpec::Text(ref text) = vector.content else {
                    return Ok(None);
                };
                let placement = VectorPlacement::new(
                    vector.layout_width,
                    vector.layout_height,
                    request.width,
                    request.height,
                    &layer.base.transform,
                );
                self.text_rasterizer
                    .rasterize_text(text, &placement)
                    .map(Some)
            })
            .collect()
    }
}

fn scale_retouch_request_to_max_edge(
    request: &RetouchRenderRequest,
    max_edge: Option<u32>,
) -> Option<RetouchRenderRequest> {
    let limit = max_edge.filter(|&edge| edge > 0)?;
    let longest = request.width.max(request.height);
    if longest <= limit {
        return None;
    }
    let ratio = f64::from(limit) / f64::from(longest);
    let scaled_w = ((f64::from(request.width) * ratio).round() as u32).max(1);
    let scaled_h = ((f64::from(request.height) * ratio).round() as u32).max(1);
    let scale_x = f64::from(scaled_w) / f64::from(request.width);
    let scale_y = f64::from(scaled_h) / f64::from(request.height);
    let scale_avg = (scale_x + scale_y) * 0.5;

    let mut cloned = request.clone();
    cloned.width = scaled_w;
    cloned.height = scaled_h;
    for layer in &mut cloned.layers {
        layer.base.transform.offset_x *= scale_x;
        layer.base.transform.offset_y *= scale_y;
        if layer.vector.is_some() {
            // Text and shapes stay laid out in the document canvas; shrinking them with the
            // preview keeps glyph sizes, outlines, stroke widths, and corner radii proportional.
            layer.base.transform.scale_x *= scale_x;
            layer.base.transform.scale_y *= scale_y;
        }
        for stroke in &mut layer.brush_strokes {
            stroke.radius_px = (stroke.radius_px as f64 * scale_avg).max(0.5) as f32;
            for pt in &mut stroke.points {
                pt.x = (pt.x as f64 * scale_x) as f32;
                pt.y = (pt.y as f64 * scale_y) as f32;
            }
        }
        if let Some(ref mut sel) = layer.selection {
            sel.x = (sel.x as f64 * scale_x) as f32;
            sel.y = (sel.y as f64 * scale_y) as f32;
            sel.width = ((sel.width as f64 * scale_x).max(1.0)) as f32;
            sel.height = ((sel.height as f64 * scale_y).max(1.0)) as f32;
            sel.feather_px = (sel.feather_px as f64 * scale_avg) as f32;
        }
    }
    if let Some(ref mut sel) = cloned.selection {
        sel.x = (sel.x as f64 * scale_x) as f32;
        sel.y = (sel.y as f64 * scale_y) as f32;
        sel.width = ((sel.width as f64 * scale_x).max(1.0)) as f32;
        sel.height = ((sel.height as f64 * scale_y).max(1.0)) as f32;
        sel.feather_px = (sel.feather_px as f64 * scale_avg) as f32;
    }
    if let Some(ref mut crop) = cloned.crop {
        let next_x = ((f64::from(crop.x) * scale_x).floor() as u32).min(scaled_w.saturating_sub(1));
        let next_y = ((f64::from(crop.y) * scale_y).floor() as u32).min(scaled_h.saturating_sub(1));
        let next_w = ((f64::from(crop.width) * scale_x).round() as u32)
            .max(1)
            .min(scaled_w - next_x);
        let next_h = ((f64::from(crop.height) * scale_y).round() as u32)
            .max(1)
            .min(scaled_h - next_y);
        crop.x = next_x;
        crop.y = next_y;
        crop.width = next_w;
        crop.height = next_h;
    }
    Some(cloned)
}

/// Pairs raster images and laid-out text per layer; text coverage wins for text layers.
fn layer_sources<'s>(
    rasters: &'s [Option<DecodedLayerImage>],
    texts: &'s [Option<TextCoverageMask>],
) -> Result<Vec<RetouchLayerSource<'s>>, RenderError> {
    if rasters.len() != texts.len() {
        return Err(RenderError::InvalidRequest(
            "Decoded layer count does not match retouch render request layer count".to_string(),
        ));
    }
    Ok(rasters
        .iter()
        .zip(texts.iter())
        .map(|(raster, text)| match (text, raster) {
            (Some(mask), _) => RetouchLayerSource::Text(mask),
            (None, raster) => RetouchLayerSource::from(raster.as_ref()),
        })
        .collect())
}

fn mime_type_for(format: ImageExportFormat) -> &'static str {
    match format {
        ImageExportFormat::Png => "image/png",
        ImageExportFormat::Jpeg => "image/jpeg",
        ImageExportFormat::Webp => "image/webp",
    }
}
