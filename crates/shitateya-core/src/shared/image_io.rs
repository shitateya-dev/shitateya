//! Shared Pure-Rust image decoding, dimension probing, and AVIF encoding helpers.
//!
//! Uses `zenavif` (`rav1d-safe`, zero C/nasm dependencies) for AVIF decoding
//! with full straight-alpha RGBA support, and `image`'s `ravif`-backed encoder
//! for Pure-Rust AVIF encoding.

use std::fs::File;
use std::io::{Cursor, Read};
use std::panic::{self, AssertUnwindSafe};
use std::path::Path;

use image::codecs::avif::AvifEncoder;
use image::{DynamicImage, ExtendedColorType, ImageEncoder, ImageReader, RgbaImage};
use zenavif::{decode_with, DecoderConfig, Unstoppable};
use zenpixels_convert::PixelPlan;

/// Maximum input image bytes eagerly decoded during dimension+alpha probing
/// for non-AVIF formats (larger files fall back to header metadata).
const MAX_FULL_PROBE_BYTES: u64 = 32 * 1024 * 1024;
/// Maximum AVIF frame area accepted by the Pure-Rust decoder (16K x 16K guard).
const MAX_AVIF_FRAME_PIXELS: u32 = 16_384 * 16_384;
/// Default AVIF encoding quality (`1..=100`).
pub const DEFAULT_AVIF_QUALITY: u8 = 80;
/// Default AVIF encoding speed (`1..=10`, where 1 is slowest/best and 10 is fastest).
pub const DEFAULT_AVIF_SPEED: u8 = 6;

/// Returns `true` when `path` carries an `.avif` extension (ASCII case-insensitive).
pub fn is_avif_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("avif"))
}

/// Returns `true` when `bytes` begin with an ISO BMFF `ftyp` box declaring an AVIF brand.
pub fn is_avif_bytes(bytes: &[u8]) -> bool {
    if bytes.len() < 12 || &bytes[4..8] != b"ftyp" {
        return false;
    }
    let box_size = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    let header_end = if box_size == 0 {
        bytes.len()
    } else if box_size >= 16 {
        box_size.min(bytes.len())
    } else {
        return false;
    };
    if is_avif_brand(&bytes[8..12]) {
        return true;
    }
    let mut offset = 16;
    while offset + 4 <= header_end {
        if is_avif_brand(&bytes[offset..offset + 4]) {
            return true;
        }
        offset += 4;
    }
    false
}

fn is_avif_brand(brand: &[u8]) -> bool {
    matches!(brand, b"avif" | b"avis")
}

/// Returns `true` when any pixel in `rgba` has straight alpha `< 255`.
pub fn has_transparent_pixels(rgba: &RgbaImage) -> bool {
    rgba.pixels().any(|pixel| pixel.0[3] < 255)
}

/// Decodes AVIF bytes into straight-alpha sRGB `RgbaImage` using Pure-Rust `zenavif`.
pub fn decode_avif_bytes(bytes: &[u8]) -> Result<RgbaImage, String> {
    if !is_avif_bytes(bytes) {
        return Err("AVIF 形式のヘッダー（ftyp avif/avis）が見つかりません".to_string());
    }
    let config = DecoderConfig::new().frame_size_limit(MAX_AVIF_FRAME_PIXELS);
    let decoded = panic::catch_unwind(AssertUnwindSafe(|| {
        decode_with(bytes, &config, &Unstoppable).map_err(|err| err.to_string())
    }))
    .map_err(|_| "AVIF デコード中に予期しないエラーが発生しました".to_string())?
    .map_err(|err| format!("AVIF 画像をデコードできませんでした: {err}"))?;

    let rgba_buf = PixelPlan::to_rgba8(&decoded)
        .map_err(|err| format!("AVIF 画素データを RGBA8 へ変換できませんでした: {err}"))?;
    let width = rgba_buf.width();
    let height = rgba_buf.height();
    let raw = match rgba_buf.as_contiguous_bytes() {
        Some(slice) => slice.to_vec(),
        None => rgba_buf
            .as_view()
            .to_contiguous_bytes()
            .map_err(|err| format!("AVIF 画素バッファの連結に失敗しました: {err}"))?
            .into_owned(),
    };
    RgbaImage::from_raw(width, height, raw).ok_or_else(|| {
        format!("AVIF 変換後のバッファ長が寸法 ({width}x{height} RGBA8) と一致しません")
    })
}

/// Encodes straight-alpha sRGB `RGBA8` pixels into AVIF bytes using Pure-Rust `ravif` via `image`.
pub fn encode_avif_rgba8(
    width: u32,
    height: u32,
    rgba8: &[u8],
    quality: u8,
    speed: u8,
) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 {
        return Err("AVIF encode dimensions must be positive".to_string());
    }
    if !(1..=100).contains(&quality) {
        return Err(format!(
            "AVIF quality must be between 1 and 100 (got {quality})"
        ));
    }
    if !(1..=10).contains(&speed) {
        return Err(format!("AVIF speed must be between 1 and 10 (got {speed})"));
    }
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| format!("AVIF buffer dimensions overflow ({width}x{height})"))?;
    if rgba8.len() != expected {
        return Err(format!(
            "AVIF pixel buffer length {} does not match {}x{} RGBA8 ({expected})",
            rgba8.len(),
            width,
            height
        ));
    }

    let mut out = Cursor::new(Vec::new());
    let encoder = AvifEncoder::new_with_speed_quality(&mut out, speed, quality);
    encoder
        .write_image(rgba8, width, height, ExtendedColorType::Rgba8)
        .map_err(|err| format!("AVIF encode failed: {err}"))?;
    Ok(out.into_inner())
}

/// Decodes in-memory image bytes (AVIF via Pure-Rust `zenavif`, other formats via `image`).
pub fn decode_image_bytes(bytes: &[u8]) -> Result<DynamicImage, String> {
    if is_avif_bytes(bytes) {
        return decode_avif_bytes(bytes).map(DynamicImage::ImageRgba8);
    }
    panic::catch_unwind(AssertUnwindSafe(|| {
        image::load_from_memory(bytes).map_err(|err| err.to_string())
    }))
    .map_err(|_| "image decoder panicked".to_string())?
}

/// Decodes an image file from disk (AVIF via Pure-Rust `zenavif`, other formats via `image`).
///
/// Files carrying `.avif` extension whose contents do not match the AVIF container signature
/// fail explicitly rather than falling back to another decoder.
pub fn decode_image_file(path: &Path) -> Result<DynamicImage, String> {
    let header = read_header_prefix(path, 64)?;
    let path_claims_avif = is_avif_path(path);
    let content_is_avif = is_avif_bytes(&header);

    if path_claims_avif || content_is_avif {
        if path_claims_avif && !content_is_avif {
            return Err(format!(
                "画像ファイル（{}）は拡張子が .avif ですが AVIF 形式として認識できません",
                path.display()
            ));
        }
        let bytes = std::fs::read(path).map_err(|err| {
            format!(
                "AVIF ファイル（{}）を読み込めませんでした: {err}",
                path.display()
            )
        })?;
        return decode_avif_bytes(&bytes).map(DynamicImage::ImageRgba8);
    }

    panic::catch_unwind(AssertUnwindSafe(|| {
        let reader = ImageReader::open(path)
            .map_err(|err| format!("open failed: {err}"))?
            .with_guessed_format()
            .map_err(|err| format!("format detection failed: {err}"))?;
        reader.decode().map_err(|err| err.to_string())
    }))
    .map_err(|_| "image decoder panicked".to_string())?
}

/// Inspects `(width, height, has_alpha)` for an image file on disk.
pub fn inspect_image_file_metadata(path: &Path) -> Result<(u32, u32, bool), String> {
    let header = read_header_prefix(path, 64)?;
    if is_avif_path(path) || is_avif_bytes(&header) {
        let decoded = decode_image_file(path)?;
        let rgba = decoded.to_rgba8();
        return Ok((rgba.width(), rgba.height(), has_transparent_pixels(&rgba)));
    }

    let file_len = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    if file_len <= MAX_FULL_PROBE_BYTES {
        let decoded = decode_image_file(path)?;
        let has_alpha = if decoded.color().has_alpha() {
            has_transparent_pixels(&decoded.to_rgba8())
        } else {
            false
        };
        return Ok((decoded.width(), decoded.height(), has_alpha));
    }

    panic::catch_unwind(AssertUnwindSafe(|| {
        let reader = ImageReader::open(path)
            .map_err(|err| err.to_string())?
            .with_guessed_format()
            .map_err(|err| err.to_string())?;
        let dims = reader.into_dimensions().map_err(|err| err.to_string())?;
        Ok((dims.0, dims.1, false))
    }))
    .map_err(|_| "image header decoder panicked".to_string())?
}

fn read_header_prefix(path: &Path, max_len: usize) -> Result<Vec<u8>, String> {
    let mut file = File::open(path).map_err(|err| format!("open failed: {err}"))?;
    let mut buf = vec![0u8; max_len];
    let n = file
        .read(&mut buf)
        .map_err(|err| format!("read header failed: {err}"))?;
    buf.truncate(n);
    Ok(buf)
}
