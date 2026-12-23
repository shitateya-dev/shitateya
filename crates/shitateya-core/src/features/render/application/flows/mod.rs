use crate::features::render::application::ports::{
    CompositeFrameCachePort, ImageRendererPort, Model3dRasterizerPort, TextRasterizerPort,
};
use crate::features::render::domain::brush::BrushStrokeSpec;
use crate::features::render::domain::effects::LayerEffectSpec;
use crate::features::render::domain::{
    build_retouch_psd_document_from_sources, candidate_file_stem, composite_pro_scene,
    composite_retouch_layers, composite_scene, compute_rgb_histogram, crop_rgba8,
    encode_base64_standard, evaluate_roundtrip_metrics, export_psd_bytes,
    format_missing_layer_images_error, is_svg_path, savings_vs_png_percent,
    select_recommended_candidate, DecodedLayerImage, ExportCandidateMetrics,
    ExportComparisonRequest, ExportComparisonResult, ImageExportFormat, ImageExportOptions,
    ImageExportResult, LinearCanvas, ProImageExportResult, ProRenderRequest, ProRenderedBuffer,
    ProRenderedPreview, PsdExportResult, RenderError, RenderRequest, RenderedPreview,
    RetouchLayerSource, RetouchLayerSpec, RetouchRenderRequest, RgbHistogram, TextCoverageMask,
    VectorContentSpec, VectorPlacement,
};

pub struct RenderFlows<'a> {
    renderer: &'a dyn ImageRendererPort,
    text_rasterizer: &'a dyn TextRasterizerPort,
    composite_cache: Option<&'a dyn CompositeFrameCachePort>,
    model3d_rasterizer: Option<&'a dyn Model3dRasterizerPort>,
}

impl<'a> RenderFlows<'a> {
    pub fn new(
        renderer: &'a dyn ImageRendererPort,
        text_rasterizer: &'a dyn TextRasterizerPort,
    ) -> Self {
        Self {
            renderer,
            text_rasterizer,
            composite_cache: None,
            model3d_rasterizer: None,
        }
    }

    pub fn with_composite_cache(mut self, cache: &'a dyn CompositeFrameCachePort) -> Self {
        self.composite_cache = Some(cache);
        self
    }

    pub fn with_model3d_rasterizer(mut self, rasterizer: &'a dyn Model3dRasterizerPort) -> Self {
        self.model3d_rasterizer = Some(rasterizer);
        self
    }

    pub fn render_preview(&self, request: &RenderRequest) -> Result<RenderedPreview, RenderError> {
        request.validate()?;
        let canvas = self.evaluate_scene(request, false)?;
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

        let canvas = self.evaluate_scene(request, true)?;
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
        let canvas = self.evaluate_pro_scene(request, false)?;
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

        let canvas = self.evaluate_pro_scene(request, true)?;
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
        let canvas = self.evaluate_pro_scene(request, false)?;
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

    /// Evaluates a full retouch scene (including 3D model layers) into a straight-alpha
    /// sRGB RGBA8 buffer `(width, height, rgba8)`.
    pub fn render_retouch_rgba(
        &self,
        request: &RetouchRenderRequest,
    ) -> Result<DecodedLayerImage, RenderError> {
        request.validate()?;
        let canvas = self.evaluate_retouch_scene(request)?;
        Ok(DecodedLayerImage {
            width: canvas.width(),
            height: canvas.height(),
            rgba8: canvas.to_rgba8(),
        })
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
        let (canvas, is_exact_full_res) =
            self.evaluate_retouch_preview_bounded(request, max_edge)?;
        let histogram = compute_rgb_histogram(&canvas);
        let width = canvas.width();
        let height = canvas.height();
        let rgba8 = canvas.to_rgba8();
        let bytes = self
            .renderer
            .encode_image(width, height, &rgba8, ImageExportFormat::Png)?;
        if is_exact_full_res {
            self.store_full_res_frame_if_enabled(request, width, height, rgba8);
        }

        Ok(ProRenderedPreview {
            preview: RenderedPreview {
                project_id: request.project_id.clone(),
                revision: request.revision,
                width,
                height,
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
        self.export_retouch_image_with_options(
            request,
            output_path,
            format,
            &ImageExportOptions::default(),
        )
    }

    /// Evaluates a full retouch scene from file-backed layers, optionally scales the composited
    /// image to the requested output dimensions (Lanczos3), encodes PNG/JPEG/WebP honoring
    /// explicit compression quality (`1..=100`), persists to disk, and returns export metadata.
    pub fn export_retouch_image_with_options(
        &self,
        request: &RetouchRenderRequest,
        output_path: &str,
        format: ImageExportFormat,
        options: &ImageExportOptions,
    ) -> Result<ProImageExportResult, RenderError> {
        request.validate()?;
        options.validate()?;
        if output_path.trim().is_empty() {
            return Err(RenderError::InvalidRequest(
                "Export output path must not be empty".to_string(),
            ));
        }

        let (eff_w, eff_h) = request.effective_dimensions();
        let (out_width, out_height) = options.resolve_output_dimensions(eff_w, eff_h)?;
        let has_visible_svg = request
            .layers
            .iter()
            .any(|layer| layer.base.visible && layer.base.opacity > 0.0 && is_svg_layer(layer));
        let scaled_export_req = if has_visible_svg && (out_width, out_height) != (eff_w, eff_h) {
            let (target_canvas_w, target_canvas_h) = if request.crop.is_some() {
                let cw =
                    (f64::from(request.width) * (f64::from(out_width) / f64::from(eff_w))).round();
                let ch = (f64::from(request.height) * (f64::from(out_height) / f64::from(eff_h)))
                    .round();
                if cw.is_finite()
                    && ch.is_finite()
                    && (1.0..=16_384.0).contains(&cw)
                    && (1.0..=16_384.0).contains(&ch)
                {
                    (cw as u32, ch as u32)
                } else {
                    (0, 0)
                }
            } else {
                (out_width, out_height)
            };
            if target_canvas_w > 0 && target_canvas_h > 0 {
                scale_retouch_request_to_dimensions(request, target_canvas_w, target_canvas_h, true)
                    .filter(|(scaled, _, _)| scaled.validate().is_ok())
            } else {
                None
            }
        } else {
            None
        };

        let canvas = if let Some((ref scaled_req, _, _)) = scaled_export_req {
            self.evaluate_retouch_scene_for_export(scaled_req)?
        } else {
            self.evaluate_retouch_scene_for_export(request)?
        };
        let target_dims = if (out_width, out_height) != (canvas.width(), canvas.height()) {
            Some((out_width, out_height))
        } else {
            None
        };
        let histogram = compute_rgb_histogram(&canvas);
        let width = canvas.width();
        let height = canvas.height();
        let rgba8 = canvas.to_rgba8();
        let bytes = self.renderer.encode_image_with_quality_and_speed(
            width,
            height,
            &rgba8,
            format,
            options.quality,
            options.speed,
            target_dims,
        )?;
        self.renderer.write_exported_bytes(output_path, &bytes)?;
        if scaled_export_req.is_none() {
            self.store_full_res_frame_if_enabled(request, width, height, rgba8);
        }

        let byte_size = u32::try_from(bytes.len()).unwrap_or(u32::MAX);
        Ok(ProImageExportResult {
            export: ImageExportResult {
                output_path: output_path.to_string(),
                format,
                width: out_width,
                height: out_height,
                byte_size,
            },
            histogram,
        })
    }

    /// Evaluates a Photo project once, encodes every requested export candidate, decodes each
    /// encoded artifact back to RGBA8, computes round-trip quality/alpha/size metrics over the
    /// full canvas or requested crop region, optionally writes artifacts atomically to `out_dir`,
    /// and selects the recommended candidate index.
    pub fn compare_retouch_export_candidates(
        &self,
        request: &RetouchRenderRequest,
        compare_req: &ExportComparisonRequest,
    ) -> Result<ExportComparisonResult, RenderError> {
        request.validate()?;
        let out_dir_opt = compare_req
            .out_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if compare_req.out_dir.is_some() && out_dir_opt.is_none() {
            return Err(RenderError::InvalidRequest(
                "Export comparison out_dir must not be blank".to_string(),
            ));
        }

        if let Some(out_dir) = out_dir_opt {
            self.renderer.validate_output_directory(out_dir)?;
        }

        let canvas = self.evaluate_retouch_scene_for_export(request)?;
        let width = canvas.width();
        let height = canvas.height();
        let (candidate_specs, crop) = compare_req.resolve_and_validate_candidates(width, height)?;
        let src_rgba = canvas.to_rgba8();
        let src_crop = crop_rgba8(&src_rgba, width, height, crop)?;
        let source_has_alpha = src_crop.as_chunks::<4>().0.iter().any(|px| px[3] < 255);
        let require_alpha_effective = compare_req.require_alpha.unwrap_or(source_has_alpha);

        // Always encode one real PNG baseline so savings_vs_png_percent stays well-defined
        // even when custom candidate lists omit PNG.
        let baseline_png_bytes = self
            .renderer
            .encode_image_with_quality_and_speed(
                width,
                height,
                &src_rgba,
                ImageExportFormat::Png,
                None,
                None,
                None,
            )?
            .len() as u64;

        let mut candidates = Vec::with_capacity(candidate_specs.len());
        let mut pending_writes: Vec<(String, Vec<u8>)> = Vec::new();
        for (index, spec) in candidate_specs.iter().enumerate() {
            let label = spec.resolved_label();
            let encoded_bytes = self.renderer.encode_image_with_quality_and_speed(
                width,
                height,
                &src_rgba,
                spec.format,
                spec.quality,
                spec.speed,
                None,
            )?;
            let decoded = self.renderer.decode_image_bytes(&encoded_bytes)?;
            if decoded.width != width || decoded.height != height {
                return Err(RenderError::Backend(format!(
                    "Round-trip decoded dimensions for candidate '{label}' ({}x{}) do not match source ({width}x{height})",
                    decoded.width, decoded.height
                )));
            }
            let dec_crop = crop_rgba8(&decoded.rgba8, decoded.width, decoded.height, crop)?;
            let metrics =
                evaluate_roundtrip_metrics(&src_crop, &dec_crop, crop.width, crop.height)?;
            let byte_size = encoded_bytes.len() as u64;
            let savings = savings_vs_png_percent(byte_size, baseline_png_bytes);
            let within_target_budget = compare_req
                .target_max_bytes
                .is_none_or(|budget| byte_size <= budget);

            let preview_png_bytes = if compare_req.include_preview_base64 || out_dir_opt.is_some() {
                Some(self.renderer.encode_image_with_quality_and_speed(
                    crop.width,
                    crop.height,
                    &dec_crop,
                    ImageExportFormat::Png,
                    None,
                    None,
                    None,
                )?)
            } else {
                None
            };

            let preview_png_base64 = if compare_req.include_preview_base64 {
                preview_png_bytes.as_deref().map(encode_base64_standard)
            } else {
                None
            };

            let (output_path, preview_output_path) = if let Some(out_dir) = out_dir_opt {
                let stem = candidate_file_stem(index, &label);
                let base_dir = std::path::Path::new(out_dir);
                let out_path = base_dir
                    .join(format!("{stem}.{}", spec.format_extension()))
                    .to_string_lossy()
                    .into_owned();
                pending_writes.push((out_path.clone(), encoded_bytes));
                let preview_path = if let Some(preview_bytes) = preview_png_bytes {
                    let path = base_dir
                        .join(format!("{stem}.preview.png"))
                        .to_string_lossy()
                        .into_owned();
                    pending_writes.push((path.clone(), preview_bytes));
                    Some(path)
                } else {
                    None
                };
                (Some(out_path), preview_path)
            } else {
                (None, None)
            };

            candidates.push(ExportCandidateMetrics {
                index,
                label,
                format: spec.format,
                quality: spec.quality,
                speed: spec.speed,
                quality_applied: spec.quality_applied(),
                speed_applied: spec.speed_applied(),
                byte_size,
                savings_vs_png_percent: savings,
                within_target_budget,
                psnr_db: metrics.psnr_db,
                ssim: metrics.ssim,
                max_pixel_error: metrics.max_pixel_error,
                source_has_alpha: metrics.source_has_alpha,
                alpha_match_rate: metrics.alpha_match_rate,
                alpha_lost: metrics.alpha_lost,
                preview_png_base64,
                output_path,
                preview_output_path,
            });
        }

        // Persist artifacts only after every candidate succeeds encoding and round-trip decoding.
        for (path, bytes) in pending_writes {
            self.renderer.write_exported_bytes(&path, &bytes)?;
        }

        let recommended_index = select_recommended_candidate(
            &candidates,
            require_alpha_effective,
            compare_req.target_max_bytes,
        );
        self.store_full_res_frame_if_enabled(request, width, height, src_rgba);

        Ok(ExportComparisonResult {
            width,
            height,
            compared_region: crop,
            source_has_alpha,
            require_alpha_effective,
            target_max_bytes: compare_req.target_max_bytes,
            baseline_png_bytes,
            recommended_index,
            candidates,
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
        // Visible image layers with missing source files must fail instead of baking placeholders.
        let rasters = self.load_raster_layers(request, None, true, true, layer_names)?;
        let texts = self.lay_out_text_layers(request, true)?;
        let document = build_retouch_psd_document_from_sources(
            request,
            &loaded_layer_sources(&rasters, &texts)?,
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
        let (canvas, _) = self.evaluate_retouch_preview_bounded(request, max_edge)?;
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
    /// (for non-destructive eyedropper color picking), reusing the bounded full-resolution
    /// composite frame cache whenever the scene inputs and external source files are unchanged.
    pub fn sample_retouch_pixel(
        &self,
        request: &RetouchRenderRequest,
        x: u32,
        y: u32,
    ) -> Result<[u8; 4], RenderError> {
        request.validate()?;
        if let Some(cache) = self.composite_cache {
            let font_fp = self.font_fingerprint_for_request(request);
            if let Some(cached) = cache.sample_cached_pixel(request, font_fp, x, y) {
                return cached;
            }
            let canvas = self.evaluate_retouch_scene(request)?;
            let width = canvas.width();
            let height = canvas.height();
            let rgba8 = canvas.to_rgba8();
            let sampled = sample_rgba8_pixel(&rgba8, width, height, x, y);
            let post_font_fp = self.font_fingerprint_for_request(request);
            cache.store_full_res_frame(request, post_font_fp, width, height, rgba8);
            return sampled;
        }

        let canvas = self.evaluate_retouch_scene(request)?;
        canvas.sample_srgb_pixel(x, y).ok_or_else(|| {
            RenderError::InvalidRequest(format!(
                "Sample coordinate ({x}, {y}) is outside rendered canvas {}x{}",
                canvas.width(),
                canvas.height()
            ))
        })
    }

    fn font_fingerprint_for_request(&self, request: &RetouchRenderRequest) -> u64 {
        let has_visible_text = request.layers.iter().any(|layer| {
            layer.base.visible
                && layer.base.opacity > 0.0
                && matches!(
                    layer.vector.as_ref().map(|v| &v.content),
                    Some(VectorContentSpec::Text(_))
                )
        });
        if has_visible_text {
            self.text_rasterizer.font_environment_fingerprint()
        } else {
            0
        }
    }

    fn store_full_res_frame_if_enabled(
        &self,
        request: &RetouchRenderRequest,
        width: u32,
        height: u32,
        rgba8: Vec<u8>,
    ) {
        if let Some(cache) = self.composite_cache {
            let font_fp = self.font_fingerprint_for_request(request);
            cache.store_full_res_frame(request, font_fp, width, height, rgba8);
        }
    }

    fn evaluate_scene(
        &self,
        request: &RenderRequest,
        require_existing_visible_sources: bool,
    ) -> Result<LinearCanvas, RenderError> {
        let mut decoded_layers: Vec<Option<DecodedLayerImage>> =
            Vec::with_capacity(request.layers.len());
        let mut missing_sources: Vec<(&str, &str)> = Vec::new();
        for layer in &request.layers {
            let decoded = if layer.visible && layer.opacity > 0.0 {
                match layer.source_path.as_deref() {
                    Some(path) if !path.trim().is_empty() => {
                        let loaded = self.renderer.load_layer_image(path)?;
                        if require_existing_visible_sources && loaded.is_none() {
                            missing_sources.push((layer.id.as_str(), path));
                        }
                        loaded
                    }
                    _ => None,
                }
            } else {
                None
            };
            decoded_layers.push(decoded);
        }
        if !missing_sources.is_empty() {
            return Err(RenderError::Backend(format_missing_layer_images_error(
                &missing_sources,
            )));
        }

        composite_scene(request, &decoded_layers)
    }

    fn evaluate_pro_scene(
        &self,
        request: &ProRenderRequest,
        require_existing_visible_sources: bool,
    ) -> Result<LinearCanvas, RenderError> {
        let mut decoded_layers: Vec<Option<DecodedLayerImage>> =
            Vec::with_capacity(request.layers.len());
        let mut missing_sources: Vec<(&str, &str)> = Vec::new();
        for layer in &request.layers {
            let decoded = if layer.visible && layer.opacity > 0.0 {
                match layer.source_path.as_deref() {
                    Some(path) if !path.trim().is_empty() => {
                        let loaded = self.renderer.load_layer_image(path)?;
                        if require_existing_visible_sources && loaded.is_none() {
                            missing_sources.push((layer.id.as_str(), path));
                        }
                        loaded
                    }
                    _ => None,
                }
            } else {
                None
            };
            decoded_layers.push(decoded);
        }
        if !missing_sources.is_empty() {
            return Err(RenderError::Backend(format_missing_layer_images_error(
                &missing_sources,
            )));
        }

        composite_pro_scene(request, &decoded_layers)
    }

    fn evaluate_retouch_scene(
        &self,
        request: &RetouchRenderRequest,
    ) -> Result<LinearCanvas, RenderError> {
        let rasters = self.load_raster_layers(request, None, false, false, None)?;
        let texts = self.lay_out_text_layers(request, false)?;
        composite_retouch_layers(request, &loaded_layer_sources(&rasters, &texts)?)
    }

    fn evaluate_retouch_scene_for_export(
        &self,
        request: &RetouchRenderRequest,
    ) -> Result<LinearCanvas, RenderError> {
        let rasters = self.load_raster_layers(request, None, false, true, None)?;
        let texts = self.lay_out_text_layers(request, false)?;
        composite_retouch_layers(request, &loaded_layer_sources(&rasters, &texts)?)
    }

    fn evaluate_retouch_preview_bounded(
        &self,
        request: &RetouchRenderRequest,
        max_edge: Option<u32>,
    ) -> Result<(LinearCanvas, bool), RenderError> {
        if max_edge.is_none() {
            return Ok((self.evaluate_retouch_scene(request)?, true));
        }
        let scaled = scale_retouch_request_to_max_edge(request, max_edge);
        let (mut effective, scale_x, scale_y, is_scaled) = match scaled {
            Some((req, sx, sy)) => (req, sx, sy, true),
            None => (request.clone(), 1.0, 1.0, false),
        };
        let layer_cap = max_edge.map(|limit| limit.max(effective.width.max(effective.height)));
        let scale_avg = (scale_x + scale_y) * 0.5;
        let mut any_raster_downscaled = false;

        let mut rasters: Vec<Option<LoadedLayerPayload>> =
            Vec::with_capacity(effective.layers.len());
        for layer in &mut effective.layers {
            let shown = layer.base.visible && layer.base.opacity > 0.0;
            if let Some(ref model_spec) = layer.model3d {
                let loaded = match (layer.base.source_path.as_deref(), self.model3d_rasterizer) {
                    (Some(path), Some(rasterizer)) if shown && !path.trim().is_empty() => {
                        rasterizer.render_model3d_layer(
                            path,
                            model_spec,
                            effective.width,
                            effective.height,
                        )?
                    }
                    _ => None,
                };
                if is_scaled {
                    scale_rounded_masks(&mut layer.base.effects, scale_avg);
                }
                rasters.push(loaded.map(LoadedLayerPayload::Raster));
                continue;
            }
            if is_svg_layer(layer) {
                let loaded = match layer.base.source_path.as_deref() {
                    Some(path) if shown && !path.trim().is_empty() => {
                        self.renderer.load_svg_layer_placed(
                            path,
                            effective.width,
                            effective.height,
                            &layer.base.transform,
                        )?
                    }
                    _ => None,
                };
                if let Some((image, intrinsic_width, intrinsic_height)) = loaded {
                    rasters.push(Some(LoadedLayerPayload::Svg {
                        image,
                        intrinsic_width,
                        intrinsic_height,
                    }));
                } else {
                    if is_scaled {
                        scale_rounded_masks(&mut layer.base.effects, scale_avg);
                    }
                    rasters.push(None);
                }
                continue;
            }
            let is_raster_source = !layer.is_adjustment && layer.vector.is_none();
            let loaded = match layer.base.source_path.as_deref() {
                Some(path) if is_raster_source && shown && !path.trim().is_empty() => self
                    .renderer
                    .load_layer_image_for_preview(path, scale_x, scale_y, layer_cap)?,
                _ => None,
            };
            match loaded {
                Some(loaded_layer) => {
                    let img = loaded_layer.image;
                    if img.width != loaded_layer.original_width
                        || img.height != loaded_layer.original_height
                    {
                        any_raster_downscaled = true;
                    }
                    let load_ratio_x =
                        f64::from(img.width) / f64::from(loaded_layer.original_width.max(1));
                    let load_ratio_y =
                        f64::from(img.height) / f64::from(loaded_layer.original_height.max(1));
                    if (scale_x - load_ratio_x).abs() > 1e-6 {
                        layer.base.transform.scale_x = (layer.base.transform.scale_x
                            * (scale_x / load_ratio_x))
                            .clamp(1e-4, 100.0);
                    }
                    if (scale_y - load_ratio_y).abs() > 1e-6 {
                        layer.base.transform.scale_y = (layer.base.transform.scale_y
                            * (scale_y / load_ratio_y))
                            .clamp(1e-4, 100.0);
                    }
                    let load_ratio_avg = (load_ratio_x + load_ratio_y) * 0.5;
                    if (load_ratio_avg - 1.0).abs() > 1e-6 {
                        scale_rounded_masks(&mut layer.base.effects, load_ratio_avg);
                    }
                    rasters.push(Some(LoadedLayerPayload::Raster(img)));
                }
                None => {
                    if is_scaled && is_raster_source {
                        // Empty raster layer falls back to a scaled canvas-sized color card.
                        scale_rounded_masks(&mut layer.base.effects, scale_avg);
                    }
                    rasters.push(None);
                }
            }
        }

        let texts = self.lay_out_text_layers(&effective, false)?;
        let canvas =
            composite_retouch_layers(&effective, &loaded_layer_sources(&rasters, &texts)?)?;
        Ok((canvas, !is_scaled && !any_raster_downscaled))
    }

    /// Decodes the raster source of each layer (skipping hidden layers unless `include_hidden`).
    /// When `require_existing_visible_sources` is `true` (export), any visible raster layer
    /// referencing a missing source file fails loudly instead of falling back to a placeholder card.
    fn load_raster_layers(
        &self,
        request: &RetouchRenderRequest,
        max_layer_edge: Option<u32>,
        include_hidden: bool,
        require_existing_visible_sources: bool,
        layer_names: Option<&[String]>,
    ) -> Result<Vec<Option<LoadedLayerPayload>>, RenderError> {
        let mut decoded = Vec::with_capacity(request.layers.len());
        let mut missing_sources: Vec<(&str, &str)> = Vec::new();
        for (idx, layer) in request.layers.iter().enumerate() {
            let shown = layer.base.visible && layer.base.opacity > 0.0;
            if let Some(ref model_spec) = layer.model3d {
                let loaded = match (layer.base.source_path.as_deref(), self.model3d_rasterizer) {
                    (Some(path), Some(rasterizer))
                        if (shown || include_hidden) && !path.trim().is_empty() =>
                    {
                        let img = rasterizer.render_model3d_layer(
                            path,
                            model_spec,
                            request.width,
                            request.height,
                        )?;
                        if require_existing_visible_sources && shown && img.is_none() {
                            let label = layer_names
                                .and_then(|names| names.get(idx))
                                .map(String::as_str)
                                .map(str::trim)
                                .filter(|name| !name.is_empty())
                                .unwrap_or_else(|| layer.display_name());
                            missing_sources.push((label, path));
                        }
                        img
                    }
                    _ => None,
                };
                decoded.push(loaded.map(LoadedLayerPayload::Raster));
                continue;
            }
            if is_svg_layer(layer) {
                let loaded = match layer.base.source_path.as_deref() {
                    Some(path) if (shown || include_hidden) && !path.trim().is_empty() => {
                        let svg = self.renderer.load_svg_layer_placed(
                            path,
                            request.width,
                            request.height,
                            &layer.base.transform,
                        )?;
                        if require_existing_visible_sources && shown && svg.is_none() {
                            let label = layer_names
                                .and_then(|names| names.get(idx))
                                .map(String::as_str)
                                .map(str::trim)
                                .filter(|name| !name.is_empty())
                                .unwrap_or_else(|| layer.display_name());
                            missing_sources.push((label, path));
                        }
                        svg.map(|(image, intrinsic_width, intrinsic_height)| {
                            LoadedLayerPayload::Svg {
                                image,
                                intrinsic_width,
                                intrinsic_height,
                            }
                        })
                    }
                    _ => None,
                };
                decoded.push(loaded);
                continue;
            }
            let is_raster_source = !layer.is_adjustment && layer.vector.is_none();
            let loaded = match layer.base.source_path.as_deref() {
                Some(path)
                    if is_raster_source && (shown || include_hidden) && !path.trim().is_empty() =>
                {
                    let img = self
                        .renderer
                        .load_layer_image_bounded(path, max_layer_edge)?;
                    if require_existing_visible_sources && shown && img.is_none() {
                        let label = layer_names
                            .and_then(|names| names.get(idx))
                            .map(String::as_str)
                            .map(str::trim)
                            .filter(|name| !name.is_empty())
                            .unwrap_or_else(|| layer.display_name());
                        missing_sources.push((label, path));
                    }
                    img.map(LoadedLayerPayload::Raster)
                }
                _ => None,
            };
            decoded.push(loaded);
        }
        if !missing_sources.is_empty() {
            return Err(RenderError::Backend(format_missing_layer_images_error(
                &missing_sources,
            )));
        }
        Ok(decoded)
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

enum LoadedLayerPayload {
    Raster(DecodedLayerImage),
    Svg {
        image: DecodedLayerImage,
        intrinsic_width: u32,
        intrinsic_height: u32,
    },
}

fn is_svg_layer(layer: &RetouchLayerSpec) -> bool {
    !layer.is_adjustment
        && layer.vector.is_none()
        && layer.model3d.is_none()
        && layer
            .base
            .source_path
            .as_deref()
            .is_some_and(|p| !p.trim().is_empty() && is_svg_path(std::path::Path::new(p)))
}

fn scale_retouch_request_to_max_edge(
    request: &RetouchRenderRequest,
    max_edge: Option<u32>,
) -> Option<(RetouchRenderRequest, f64, f64)> {
    let limit = max_edge.filter(|&edge| edge > 0)?;
    let longest = request.width.max(request.height);
    if longest <= limit {
        return None;
    }
    let ratio = f64::from(limit) / f64::from(longest);
    let scaled_w = ((f64::from(request.width) * ratio).round() as u32).max(1);
    let scaled_h = ((f64::from(request.height) * ratio).round() as u32).max(1);
    scale_retouch_request_to_dimensions(request, scaled_w, scaled_h, false)
}

fn scale_retouch_request_to_dimensions(
    request: &RetouchRenderRequest,
    target_w: u32,
    target_h: u32,
    scale_file_raster_transforms: bool,
) -> Option<(RetouchRenderRequest, f64, f64)> {
    if target_w == 0 || target_h == 0 || (target_w == request.width && target_h == request.height) {
        return None;
    }
    let scale_x = f64::from(target_w) / f64::from(request.width);
    let scale_y = f64::from(target_h) / f64::from(request.height);
    let scale_avg = (scale_x + scale_y) * 0.5;
    let scaled_w = target_w;
    let scaled_h = target_h;

    let mut cloned = request.clone();
    cloned.width = scaled_w;
    cloned.height = scaled_h;
    for layer in &mut cloned.layers {
        layer.base.transform.offset_x *= scale_x;
        layer.base.transform.offset_y *= scale_y;
        let has_file_source = layer
            .base
            .source_path
            .as_deref()
            .is_some_and(|p| !p.trim().is_empty());
        let is_file_raster = scale_file_raster_transforms
            && layer.model3d.is_none()
            && !layer.is_adjustment
            && layer.vector.is_none()
            && !is_svg_layer(layer)
            && has_file_source;
        if layer.vector.is_some() || is_svg_layer(layer) || is_file_raster {
            let next_sx = layer.base.transform.scale_x * scale_x;
            let next_sy = layer.base.transform.scale_y * scale_y;
            if scale_file_raster_transforms
                && (!(1e-4..=100.0).contains(&next_sx) || !(1e-4..=100.0).contains(&next_sy))
            {
                // Avoid silently clamping/distorting extreme export scales; fall back to resize path.
                return None;
            }
            layer.base.transform.scale_x = next_sx.clamp(1e-4, 100.0);
            layer.base.transform.scale_y = next_sy.clamp(1e-4, 100.0);
        }
        let is_canvas_sized_layer =
            layer.is_adjustment || (!has_file_source && layer.vector.is_none());
        for stroke in &mut layer.brush_strokes {
            scale_brush_stroke(stroke, scale_x, scale_y, scale_avg);
        }
        for effect in &mut layer.base.effects {
            match effect {
                LayerEffectSpec::GaussianBlur { radius } => {
                    *radius *= scale_avg;
                }
                LayerEffectSpec::DropShadow {
                    offset_x,
                    offset_y,
                    blur_radius,
                    ..
                } => {
                    *offset_x *= scale_x;
                    *offset_y *= scale_y;
                    *blur_radius *= scale_avg;
                }
                LayerEffectSpec::StrokeBorder { width_px, .. } => {
                    *width_px *= scale_avg;
                }
                LayerEffectSpec::RoundedMask { radius_px }
                    if is_canvas_sized_layer && scale_file_raster_transforms =>
                {
                    *radius_px *= scale_avg;
                }
                LayerEffectSpec::RoundedMask { radius_px } if layer.is_adjustment => {
                    // Adjustment masks evaluate directly on the scaled preview canvas;
                    // raster masks scale after loading, while vector masks stay in layout space.
                    *radius_px *= scale_avg;
                }
                LayerEffectSpec::BrushStroke(stroke) => {
                    scale_brush_stroke(stroke, scale_x, scale_y, scale_avg);
                }
                LayerEffectSpec::RoundedMask { .. }
                | LayerEffectSpec::AlphaMask(_)
                | LayerEffectSpec::ToneCurve(_) => {}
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
    Some((cloned, scale_x, scale_y))
}

fn scale_brush_stroke(stroke: &mut BrushStrokeSpec, scale_x: f64, scale_y: f64, scale_avg: f64) {
    stroke.radius_px = (stroke.radius_px as f64 * scale_avg).max(0.5) as f32;
    for pt in &mut stroke.points {
        pt.x = (pt.x as f64 * scale_x) as f32;
        pt.y = (pt.y as f64 * scale_y) as f32;
    }
    if let Some(ref mut sel) = stroke.selection {
        sel.x = (sel.x as f64 * scale_x) as f32;
        sel.y = (sel.y as f64 * scale_y) as f32;
        sel.width = ((sel.width as f64 * scale_x).max(1.0)) as f32;
        sel.height = ((sel.height as f64 * scale_y).max(1.0)) as f32;
        sel.feather_px = (sel.feather_px as f64 * scale_avg) as f32;
    }
}

fn scale_rounded_masks(effects: &mut [LayerEffectSpec], scale: f64) {
    for effect in effects {
        if let LayerEffectSpec::RoundedMask { radius_px } = effect {
            *radius_px *= scale;
        }
    }
}

/// Pairs loaded raster/SVG layers and laid-out text per layer; text coverage wins for text layers.
fn loaded_layer_sources<'s>(
    loaded: &'s [Option<LoadedLayerPayload>],
    texts: &'s [Option<TextCoverageMask>],
) -> Result<Vec<RetouchLayerSource<'s>>, RenderError> {
    if loaded.len() != texts.len() {
        return Err(RenderError::InvalidRequest(
            "Decoded layer count does not match retouch render request layer count".to_string(),
        ));
    }
    Ok(loaded
        .iter()
        .zip(texts.iter())
        .map(|(entry, text)| match (text, entry) {
            (Some(mask), _) => RetouchLayerSource::Text(mask),
            (None, Some(LoadedLayerPayload::Raster(img))) => RetouchLayerSource::Raster(img),
            (
                None,
                Some(LoadedLayerPayload::Svg {
                    image,
                    intrinsic_width,
                    intrinsic_height,
                }),
            ) => RetouchLayerSource::PretransformedSvg {
                image,
                intrinsic_width: *intrinsic_width,
                intrinsic_height: *intrinsic_height,
            },
            (None, None) => RetouchLayerSource::Empty,
        })
        .collect())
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

fn sample_rgba8_pixel(
    rgba8: &[u8],
    width: u32,
    height: u32,
    x: u32,
    y: u32,
) -> Result<[u8; 4], RenderError> {
    if x >= width || y >= height {
        return Err(RenderError::InvalidRequest(format!(
            "Sample coordinate ({x}, {y}) is outside rendered canvas {width}x{height}"
        )));
    }
    let idx = ((y as usize) * (width as usize) + (x as usize)) * 4;
    Ok([rgba8[idx], rgba8[idx + 1], rgba8[idx + 2], rgba8[idx + 3]])
}

fn mime_type_for(format: ImageExportFormat) -> &'static str {
    match format {
        ImageExportFormat::Png => "image/png",
        ImageExportFormat::Jpeg => "image/jpeg",
        ImageExportFormat::Webp => "image/webp",
        ImageExportFormat::Avif => "image/avif",
    }
}
