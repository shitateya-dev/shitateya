use std::fs;
use std::io::Cursor;
use std::path::Path;

use image::{DynamicImage, ImageFormat, RgbaImage};

use crate::features::render::application::ports::ImageRendererPort;
use crate::features::render::domain::{DecodedLayerImage, ImageExportFormat, RenderError};

/// Real raster I/O and encoding adapter backed by the `image` crate (PNG / JPEG / WebP).
#[derive(Default)]
pub struct LinearF32ImageRenderer;

/// Preserves the Composition Root symbol name without modifying `app/mod.rs`.
pub use LinearF32ImageRenderer as WalkingSkeletonRenderer;

impl ImageRendererPort for LinearF32ImageRenderer {
    fn load_layer_image(
        &self,
        source_path: &str,
    ) -> Result<Option<DecodedLayerImage>, RenderError> {
        let path = Path::new(source_path);
        if !path.exists() {
            return Ok(None);
        }

        let decoded = image::open(path).map_err(|err| {
            RenderError::Backend(format!(
                "Failed to decode layer image '{source_path}': {err}"
            ))
        })?;
        let rgba = decoded.to_rgba8();
        let (width, height) = rgba.dimensions();
        Ok(Some(DecodedLayerImage {
            width,
            height,
            rgba8: rgba.into_raw(),
        }))
    }

    fn decode_image_bytes(&self, bytes: &[u8]) -> Result<DecodedLayerImage, RenderError> {
        let decoded = image::load_from_memory(bytes).map_err(|err| {
            RenderError::Backend(format!("Failed to decode in-memory layer image: {err}"))
        })?;
        let rgba = decoded.to_rgba8();
        let (width, height) = rgba.dimensions();
        Ok(DecodedLayerImage {
            width,
            height,
            rgba8: rgba.into_raw(),
        })
    }

    fn encode_image(
        &self,
        width: u32,
        height: u32,
        rgba8: &[u8],
        format: ImageExportFormat,
    ) -> Result<Vec<u8>, RenderError> {
        let rgba_image = RgbaImage::from_raw(width, height, rgba8.to_vec()).ok_or_else(|| {
            RenderError::Backend(format!(
                "Pixel buffer length {} does not match {}x{} RGBA8",
                rgba8.len(),
                width,
                height
            ))
        })?;

        let mut cursor = Cursor::new(Vec::new());
        match format {
            ImageExportFormat::Png => {
                DynamicImage::ImageRgba8(rgba_image)
                    .write_to(&mut cursor, ImageFormat::Png)
                    .map_err(|err| RenderError::Backend(format!("PNG encode failed: {err}")))?;
            }
            ImageExportFormat::Jpeg => {
                let rgb = DynamicImage::ImageRgba8(rgba_image).to_rgb8();
                DynamicImage::ImageRgb8(rgb)
                    .write_to(&mut cursor, ImageFormat::Jpeg)
                    .map_err(|err| RenderError::Backend(format!("JPEG encode failed: {err}")))?;
            }
            ImageExportFormat::Webp => {
                DynamicImage::ImageRgba8(rgba_image)
                    .write_to(&mut cursor, ImageFormat::WebP)
                    .map_err(|err| RenderError::Backend(format!("WebP encode failed: {err}")))?;
            }
        }

        Ok(cursor.into_inner())
    }

    fn write_exported_bytes(&self, output_path: &str, bytes: &[u8]) -> Result<(), RenderError> {
        let target = Path::new(output_path);
        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)
                    .map_err(|err| RenderError::Backend(format!("Create dir failed: {err}")))?;
            }
        }
        fs::write(target, bytes)
            .map_err(|err| RenderError::Backend(format!("Write image failed: {err}")))
    }
}
