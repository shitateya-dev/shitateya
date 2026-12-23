use crate::features::render::domain::{
    DecodedLayerImage, ImageExportFormat, LayerTransformSpec, Model3dLayerRenderSpec, RenderError,
    RetouchRenderRequest, TextCoverageMask, TextRenderSpec, VectorPlacement,
};

/// Raster layer image loaded for preview rendering paired with its original on-disk dimensions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedPreviewLayer {
    pub image: DecodedLayerImage,
    pub original_width: u32,
    pub original_height: u32,
}

/// External I/O boundary for loading raster layer images, encoding image formats,
/// and persisting exported image bytes to disk.
pub trait ImageRendererPort: Send + Sync {
    /// Decodes a raster image at `source_path` into sRGB RGBA8 pixels.
    /// Returns `Ok(None)` when the path does not exist on disk so placeholder/unlinked
    /// layers can fall back cleanly inside the domain compositor.
    fn load_layer_image(&self, source_path: &str)
        -> Result<Option<DecodedLayerImage>, RenderError>;

    /// Decodes a raster image at `source_path` with an optional maximum edge length
    /// for interactive previews and histogram analysis to prevent excessive heap spikes
    /// on multi-megapixel photographs.
    fn load_layer_image_bounded(
        &self,
        source_path: &str,
        max_edge: Option<u32>,
    ) -> Result<Option<DecodedLayerImage>, RenderError> {
        let _ = max_edge;
        self.load_layer_image(source_path)
    }

    /// Decodes a raster image at `source_path` scaled by `(scale_x, scale_y)` (never upscaling)
    /// and bounded by `max_edge`, returning the decoded buffer alongside the original on-disk
    /// dimensions so callers can keep layer placement and local-space masks exact.
    fn load_layer_image_for_preview(
        &self,
        source_path: &str,
        scale_x: f64,
        scale_y: f64,
        max_edge: Option<u32>,
    ) -> Result<Option<LoadedPreviewLayer>, RenderError> {
        let _ = (scale_x, scale_y);
        Ok(self
            .load_layer_image_bounded(source_path, max_edge)?
            .map(|image| LoadedPreviewLayer {
                original_width: image.width,
                original_height: image.height,
                image,
            }))
    }

    /// Rasterizes a non-destructive SVG vector layer directly onto a `canvas_width x canvas_height`
    /// grid through `transform` with zero intermediate bilinear scaling.
    ///
    /// Returns `Ok(None)` when `source_path` does not exist on disk, or
    /// `Ok(Some((canvas_rgba, intrinsic_width, intrinsic_height)))` on success.
    fn load_svg_layer_placed(
        &self,
        source_path: &str,
        canvas_width: u32,
        canvas_height: u32,
        transform: &LayerTransformSpec,
    ) -> Result<Option<(DecodedLayerImage, u32, u32)>, RenderError> {
        let _ = (source_path, canvas_width, canvas_height, transform);
        Ok(None)
    }

    /// Decodes in-memory encoded image bytes (PNG, JPEG, WebP, AVIF, SVG) into sRGB RGBA8 pixels.
    fn decode_image_bytes(&self, bytes: &[u8]) -> Result<DecodedLayerImage, RenderError>;

    /// Encodes sRGB RGBA8 pixels into PNG, JPEG, WebP, or AVIF bytes.
    fn encode_image(
        &self,
        width: u32,
        height: u32,
        rgba8: &[u8],
        format: ImageExportFormat,
    ) -> Result<Vec<u8>, RenderError>;

    /// Encodes sRGB RGBA8 pixels with optional quality (`1..=100`) and target output dimensions
    /// (scaling cleanly with Lanczos3 when `target_dimensions` differs from `(width, height)`).
    fn encode_image_with_options(
        &self,
        width: u32,
        height: u32,
        rgba8: &[u8],
        format: ImageExportFormat,
        quality: Option<u8>,
        target_dimensions: Option<(u32, u32)>,
    ) -> Result<Vec<u8>, RenderError> {
        let _ = (quality, target_dimensions);
        self.encode_image(width, height, rgba8, format)
    }

    /// Encodes sRGB RGBA8 pixels with optional quality (`1..=100`), encoder speed (`1..=10`,
    /// honored by AVIF), and target output dimensions.
    #[allow(clippy::too_many_arguments)]
    fn encode_image_with_quality_and_speed(
        &self,
        width: u32,
        height: u32,
        rgba8: &[u8],
        format: ImageExportFormat,
        quality: Option<u8>,
        speed: Option<u8>,
        target_dimensions: Option<(u32, u32)>,
    ) -> Result<Vec<u8>, RenderError> {
        let _ = speed;
        self.encode_image_with_options(width, height, rgba8, format, quality, target_dimensions)
    }

    /// Persists encoded image bytes to `output_path`, creating parent directories as needed.
    fn write_exported_bytes(&self, output_path: &str, bytes: &[u8]) -> Result<(), RenderError>;

    /// Validates that `out_dir` does not collide with an existing non-directory file
    /// before encoding any comparison candidate artifacts.
    fn validate_output_directory(&self, out_dir: &str) -> Result<(), RenderError> {
        let _ = out_dir;
        Ok(())
    }
}

/// External font boundary: resolves installed typefaces and lays out text into glyph coverage.
pub trait TextRasterizerPort: Send + Sync {
    /// Lays out `spec` in the placement's layout canvas (see `plan_text_lines`), maps the glyph
    /// outlines through `placement`, and rasterizes them into canvas-sized coverage.
    ///
    /// Fails with a message naming the missing fonts when no usable typeface is installed.
    fn rasterize_text(
        &self,
        spec: &TextRenderSpec,
        placement: &VectorPlacement,
    ) -> Result<TextCoverageMask, RenderError>;

    /// Lightweight fingerprint of the active font environment so composite frame caches
    /// invalidate immediately when font directories or catalogs change.
    fn font_environment_fingerprint(&self) -> u64 {
        0
    }
}

/// External 3D software rasterizer boundary for rendering `.glb`/`.obj` Photo layers
/// into transparent straight-alpha RGBA8 pixel buffers matching the canvas dimensions.
pub trait Model3dRasterizerPort: Send + Sync {
    /// Renders the 3D model at `source_path` using `spec` into a `width x height` transparent
    /// straight-alpha RGBA8 buffer. Returns `Ok(None)` when `source_path` does not exist on disk.
    fn render_model3d_layer(
        &self,
        source_path: &str,
        spec: &Model3dLayerRenderSpec,
        width: u32,
        height: u32,
    ) -> Result<Option<DecodedLayerImage>, RenderError>;
}

/// Bounded full-resolution composited RGBA8 frame cache shared across eyedropper sampling,
/// full-resolution preview rendering, and export.
pub trait CompositeFrameCachePort: Send + Sync {
    /// Looks up a cached full-resolution frame matching `request` and `font_fingerprint`
    /// (verifying that external raster source files have not changed on disk) and samples
    /// the exact sRGB RGBA8 pixel at `(x, y)`.
    ///
    /// Returns `None` on cache miss, `Some(Ok(rgba))` on hit inside bounds, or
    /// `Some(Err(..))` on hit when `(x, y)` is outside the cached canvas dimensions.
    fn sample_cached_pixel(
        &self,
        request: &RetouchRenderRequest,
        font_fingerprint: u64,
        x: u32,
        y: u32,
    ) -> Option<Result<[u8; 4], RenderError>>;

    /// Stores a full-resolution composited sRGB RGBA8 buffer keyed by `request`,
    /// `font_fingerprint`, and the current metadata stamps of visible raster source files.
    fn store_full_res_frame(
        &self,
        request: &RetouchRenderRequest,
        font_fingerprint: u64,
        width: u32,
        height: u32,
        rgba8: Vec<u8>,
    );
}
