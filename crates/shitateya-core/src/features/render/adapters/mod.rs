use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::{self, Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, ImageFormat, Rgb, RgbImage, RgbaImage};

mod composite_cache;
mod system_fonts;

use crate::features::render::application::ports::{ImageRendererPort, LoadedPreviewLayer};

use crate::features::render::domain::{
    compute_svg_content_hash, rasterize_svg_placement_rgba, DecodedLayerImage, ImageExportFormat,
    LayerTransformSpec, RenderError,
};
use crate::shared::image_io::{
    decode_image_bytes as decode_shared_image_bytes, decode_image_file as decode_shared_image_file,
    encode_avif_rgba8, DEFAULT_AVIF_QUALITY, DEFAULT_AVIF_SPEED,
};
pub use composite_cache::InMemoryCompositeFrameCache;
pub use system_fonts::{resolve_photo_text_font, SystemFontTextRasterizer};

static TEMP_RENDER_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_EXCLUSIVE_TMP_ATTEMPTS: usize = 1024;

struct TempOutputFileGuard {
    path: PathBuf,
    armed: bool,
}

impl TempOutputFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempOutputFileGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn reserve_temp_render_path(target: &Path) -> Result<(TempOutputFileGuard, fs::File), RenderError> {
    let parent = match target.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let file_name = target
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("export");
    let pid = std::process::id();

    for _ in 0..MAX_EXCLUSIVE_TMP_ATTEMPTS {
        let seq = TEMP_RENDER_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
        let candidate = parent.join(format!(".{file_name}.shitateya-tmp-{pid}-{seq}"));
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => return Ok((TempOutputFileGuard::new(candidate), file)),
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(RenderError::Backend(format!(
                    "Reserve temp image failed: {err}"
                )));
            }
        }
    }

    Err(RenderError::Backend(format!(
        "Exhausted temp image attempts for '{}'",
        target.display()
    )))
}

const SVG_CACHE_MAX_ENTRIES: usize = 16;
const SVG_CACHE_MAX_BYTES: usize = 64 * 1024 * 1024;

#[derive(Clone, PartialEq, Eq)]
struct SvgPlacementCacheKey {
    content_hash: [u64; 2],
    svg_len: usize,
    canvas_width: u32,
    canvas_height: u32,
    transform_bits: [u64; 5],
    flips: u8,
}

struct CachedSvgPlacement {
    key: SvgPlacementCacheKey,
    svg_bytes: Vec<u8>,
    image: DecodedLayerImage,
    intrinsic_width: u32,
    intrinsic_height: u32,
}

#[derive(Default)]
struct SvgPlacementCacheStore {
    entries: VecDeque<CachedSvgPlacement>,
    total_bytes: usize,
}

fn shared_svg_cache() -> &'static Mutex<SvgPlacementCacheStore> {
    static CACHE: OnceLock<Mutex<SvgPlacementCacheStore>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(SvgPlacementCacheStore::default()))
}

fn build_svg_cache_key(
    svg_bytes: &[u8],
    canvas_width: u32,
    canvas_height: u32,
    transform: &LayerTransformSpec,
) -> SvgPlacementCacheKey {
    let norm = |v: f64| {
        if v == 0.0 {
            0.0_f64.to_bits()
        } else {
            v.to_bits()
        }
    };
    SvgPlacementCacheKey {
        content_hash: compute_svg_content_hash(svg_bytes),
        svg_len: svg_bytes.len(),
        canvas_width,
        canvas_height,
        transform_bits: [
            norm(transform.offset_x),
            norm(transform.offset_y),
            norm(transform.scale_x),
            norm(transform.scale_y),
            norm(transform.rotation_deg),
        ],
        flips: u8::from(transform.flip_x) | (u8::from(transform.flip_y) << 1),
    }
}

/// Real raster I/O and encoding adapter backed by `image`, Pure-Rust `heifer`, and `resvg`
/// (PNG / JPEG / WebP / AVIF / SVG / GIF / BMP / TIFF).
#[derive(Default)]
pub struct LinearF32ImageRenderer;

/// Preserves the Composition Root symbol name without modifying `app/mod.rs`.
pub use LinearF32ImageRenderer as WalkingSkeletonRenderer;

impl ImageRendererPort for LinearF32ImageRenderer {
    fn load_layer_image(
        &self,
        source_path: &str,
    ) -> Result<Option<DecodedLayerImage>, RenderError> {
        self.load_layer_image_bounded(source_path, None)
    }

    fn load_layer_image_bounded(
        &self,
        source_path: &str,
        max_edge: Option<u32>,
    ) -> Result<Option<DecodedLayerImage>, RenderError> {
        Ok(self
            .load_layer_image_for_preview(source_path, 1.0, 1.0, max_edge)?
            .map(|loaded| loaded.image))
    }

    fn load_layer_image_for_preview(
        &self,
        source_path: &str,
        scale_x: f64,
        scale_y: f64,
        max_edge: Option<u32>,
    ) -> Result<Option<LoadedPreviewLayer>, RenderError> {
        let path = Path::new(source_path);
        if !path.is_file() {
            return Ok(None);
        }

        let decoded = decode_shared_image_file(path).map_err(|err| {
            RenderError::Backend(format!(
                "画像ファイル（{source_path}）を読み込めませんでした: {err}"
            ))
        })?;

        let orig_w = decoded.width();
        let orig_h = decoded.height();
        let sx = scale_x.clamp(1e-4, 1.0);
        let sy = scale_y.clamp(1e-4, 1.0);
        let mut target_w = ((f64::from(orig_w) * sx).round().max(1.0) as u32).min(orig_w);
        let mut target_h = ((f64::from(orig_h) * sy).round().max(1.0) as u32).min(orig_h);

        if let Some(limit) = max_edge.filter(|&limit| limit > 0) {
            if target_w > limit || target_h > limit {
                let cap_ratio = f64::from(limit) / f64::from(target_w.max(target_h));
                target_w = ((f64::from(target_w) * cap_ratio).round().max(1.0) as u32).min(orig_w);
                target_h = ((f64::from(target_h) * cap_ratio).round().max(1.0) as u32).min(orig_h);
            }
        }

        let resized = if target_w < orig_w || target_h < orig_h {
            decoded.resize_exact(target_w, target_h, FilterType::Triangle)
        } else {
            decoded
        };

        let rgba = resized.to_rgba8();
        let (width, height) = rgba.dimensions();
        Ok(Some(LoadedPreviewLayer {
            image: DecodedLayerImage {
                width,
                height,
                rgba8: rgba.into_raw(),
            },
            original_width: orig_w,
            original_height: orig_h,
        }))
    }

    fn load_svg_layer_placed(
        &self,
        source_path: &str,
        canvas_width: u32,
        canvas_height: u32,
        transform: &LayerTransformSpec,
    ) -> Result<Option<(DecodedLayerImage, u32, u32)>, RenderError> {
        let path = Path::new(source_path);
        if !path.is_file() {
            return Ok(None);
        }
        let svg_bytes = fs::read(path).map_err(|err| {
            RenderError::Backend(format!(
                "SVG ファイル（{source_path}）を読み込めませんでした: {err}"
            ))
        })?;
        let key = build_svg_cache_key(&svg_bytes, canvas_width, canvas_height, transform);

        if let Ok(mut store) = shared_svg_cache().lock() {
            if let Some(hit_idx) = store
                .entries
                .iter()
                .position(|entry| entry.key == key && entry.svg_bytes == svg_bytes)
            {
                if hit_idx > 0 {
                    if let Some(entry) = store.entries.remove(hit_idx) {
                        store.entries.push_front(entry);
                    }
                }
                if let Some(front) = store.entries.front() {
                    return Ok(Some((
                        front.image.clone(),
                        front.intrinsic_width,
                        front.intrinsic_height,
                    )));
                }
            }
        }

        let (image, intrinsic_width, intrinsic_height) =
            rasterize_svg_placement_rgba(&svg_bytes, canvas_width, canvas_height, transform)?;

        if let Ok(mut store) = shared_svg_cache().lock() {
            let entry_bytes = svg_bytes.len().saturating_add(image.rgba8.len());
            if entry_bytes <= SVG_CACHE_MAX_BYTES {
                if let Some(dup_idx) = store
                    .entries
                    .iter()
                    .position(|entry| entry.key == key && entry.svg_bytes == svg_bytes)
                {
                    if let Some(removed) = store.entries.remove(dup_idx) {
                        store.total_bytes = store
                            .total_bytes
                            .saturating_sub(removed.svg_bytes.len() + removed.image.rgba8.len());
                    }
                }
                store.total_bytes = store.total_bytes.saturating_add(entry_bytes);
                store.entries.push_front(CachedSvgPlacement {
                    key,
                    svg_bytes,
                    image: image.clone(),
                    intrinsic_width,
                    intrinsic_height,
                });
                while store.entries.len() > SVG_CACHE_MAX_ENTRIES
                    || (store.entries.len() > 1 && store.total_bytes > SVG_CACHE_MAX_BYTES)
                {
                    let Some(evicted) = store.entries.pop_back() else {
                        break;
                    };
                    store.total_bytes = store
                        .total_bytes
                        .saturating_sub(evicted.svg_bytes.len() + evicted.image.rgba8.len());
                }
            }
        }

        Ok(Some((image, intrinsic_width, intrinsic_height)))
    }

    fn decode_image_bytes(&self, bytes: &[u8]) -> Result<DecodedLayerImage, RenderError> {
        let decoded = decode_shared_image_bytes(bytes).map_err(|err| {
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
        self.encode_image_with_options(width, height, rgba8, format, None, None)
    }

    fn encode_image_with_options(
        &self,
        width: u32,
        height: u32,
        rgba8: &[u8],
        format: ImageExportFormat,
        quality: Option<u8>,
        target_dimensions: Option<(u32, u32)>,
    ) -> Result<Vec<u8>, RenderError> {
        self.encode_image_with_quality_and_speed(
            width,
            height,
            rgba8,
            format,
            quality,
            None,
            target_dimensions,
        )
    }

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
                let dynamic = resize_rgba_if_needed(rgba_image, width, height, target_dimensions);
                dynamic
                    .write_to(&mut cursor, ImageFormat::Png)
                    .map_err(|err| RenderError::Backend(format!("PNG encode failed: {err}")))?;
            }
            ImageExportFormat::Jpeg => {
                // Flatten straight-alpha RGBA onto pure white (Photoshop-standard JPEG matting)
                // BEFORE resampling so transparent RGB payloads never bleed into opaque edges.
                let flattened = flatten_rgba_on_white(&rgba_image);
                let rgb = match target_dimensions {
                    Some((tw, th)) if tw > 0 && th > 0 && (tw != width || th != height) => {
                        DynamicImage::ImageRgb8(flattened)
                            .resize_exact(tw, th, FilterType::Lanczos3)
                            .to_rgb8()
                    }
                    _ => flattened,
                };
                let jpeg_quality = quality.unwrap_or(90).clamp(1, 100);
                let mut encoder = JpegEncoder::new_with_quality(&mut cursor, jpeg_quality);
                encoder
                    .encode_image(&rgb)
                    .map_err(|err| RenderError::Backend(format!("JPEG encode failed: {err}")))?;
            }
            ImageExportFormat::Webp => {
                let dynamic = resize_rgba_if_needed(rgba_image, width, height, target_dimensions);
                // `image-webp` encodes lossless WebP cleanly without external runtime dependencies.
                dynamic
                    .write_to(&mut cursor, ImageFormat::WebP)
                    .map_err(|err| RenderError::Backend(format!("WebP encode failed: {err}")))?;
            }
            ImageExportFormat::Avif => {
                let dynamic = resize_rgba_if_needed(rgba_image, width, height, target_dimensions);
                let resized = dynamic.to_rgba8();
                let (rw, rh) = resized.dimensions();
                let avif_quality = quality.unwrap_or(DEFAULT_AVIF_QUALITY);
                let avif_speed = speed.unwrap_or(DEFAULT_AVIF_SPEED);
                let bytes = encode_avif_rgba8(rw, rh, resized.as_raw(), avif_quality, avif_speed)
                    .map_err(RenderError::Backend)?;
                return Ok(bytes);
            }
        }

        Ok(cursor.into_inner())
    }

    fn write_exported_bytes(&self, output_path: &str, bytes: &[u8]) -> Result<(), RenderError> {
        if output_path.trim().is_empty() {
            return Err(RenderError::InvalidRequest(
                "Export output path must not be empty".to_string(),
            ));
        }
        let target = Path::new(output_path);
        if target.is_dir() {
            return Err(RenderError::InvalidRequest(format!(
                "Export output path '{}' is a directory",
                target.display()
            )));
        }
        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)
                    .map_err(|err| RenderError::Backend(format!("Create dir failed: {err}")))?;
            }
        }
        let (mut tmp_guard, mut file) = reserve_temp_render_path(target)?;
        file.write_all(bytes)
            .and_then(|()| file.flush())
            .map_err(|err| RenderError::Backend(format!("Write image failed: {err}")))?;
        drop(file);
        fs::rename(&tmp_guard.path, target)
            .map_err(|err| RenderError::Backend(format!("Finalize image failed: {err}")))?;
        tmp_guard.disarm();
        Ok(())
    }

    fn validate_output_directory(&self, out_dir: &str) -> Result<(), RenderError> {
        let trimmed = out_dir.trim();
        if trimmed.is_empty() {
            return Err(RenderError::InvalidRequest(
                "Export comparison out_dir must not be blank".to_string(),
            ));
        }
        let target = Path::new(trimmed);
        if target.exists() && !target.is_dir() {
            return Err(RenderError::InvalidRequest(format!(
                "Export comparison out_dir '{}' already exists and is not a directory",
                target.display()
            )));
        }
        Ok(())
    }
}

fn resize_rgba_if_needed(
    rgba_image: RgbaImage,
    width: u32,
    height: u32,
    target_dimensions: Option<(u32, u32)>,
) -> DynamicImage {
    match target_dimensions {
        Some((tw, th)) if tw > 0 && th > 0 && (tw != width || th != height) => {
            DynamicImage::ImageRgba8(rgba_image).resize_exact(tw, th, FilterType::Lanczos3)
        }
        _ => DynamicImage::ImageRgba8(rgba_image),
    }
}

fn flatten_rgba_on_white(rgba: &RgbaImage) -> RgbImage {
    let (width, height) = rgba.dimensions();
    let mut rgb = RgbImage::new(width, height);
    for (dst, src) in rgb.pixels_mut().zip(rgba.pixels()) {
        let [r, g, b, a] = src.0;
        let out = match a {
            0 => [255, 255, 255],
            255 => [r, g, b],
            alpha => {
                let a_f = f32::from(alpha) / 255.0;
                let inv = 1.0 - a_f;
                [
                    (f32::from(r) * a_f + 255.0 * inv).round().clamp(0.0, 255.0) as u8,
                    (f32::from(g) * a_f + 255.0 * inv).round().clamp(0.0, 255.0) as u8,
                    (f32::from(b) * a_f + 255.0 * inv).round().clamp(0.0, 255.0) as u8,
                ]
            }
        };
        *dst = Rgb(out);
    }
    rgb
}
