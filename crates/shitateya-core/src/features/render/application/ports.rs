use crate::features::render::domain::{DecodedLayerImage, ImageExportFormat, RenderError};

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

    /// Decodes in-memory encoded image bytes (PNG, JPEG, WebP) into sRGB RGBA8 pixels.
    fn decode_image_bytes(&self, bytes: &[u8]) -> Result<DecodedLayerImage, RenderError>;

    /// Encodes sRGB RGBA8 pixels into PNG, JPEG, or WebP bytes.
    fn encode_image(
        &self,
        width: u32,
        height: u32,
        rgba8: &[u8],
        format: ImageExportFormat,
    ) -> Result<Vec<u8>, RenderError>;

    /// Persists encoded image bytes to `output_path`, creating parent directories as needed.
    fn write_exported_bytes(&self, output_path: &str, bytes: &[u8]) -> Result<(), RenderError>;
}
