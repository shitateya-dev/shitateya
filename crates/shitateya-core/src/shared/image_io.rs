//! Shared Pure-Rust image decoding, dimension probing, and AVIF encoding helpers.
//!
//! Uses `heifer` (`MIT OR Apache-2.0`, `#![forbid(unsafe_code)]`, zero C/nasm dependencies)
//! for AVIF decoding with full RGBA alpha support, and `image`'s `ravif`-backed encoder
//! for Pure-Rust AVIF encoding.

use std::fs::File;
use std::io::{Cursor, Read};
use std::panic::{self, AssertUnwindSafe};
use std::path::Path;

use image::codecs::avif::AvifEncoder;
use image::{DynamicImage, ExtendedColorType, ImageEncoder, ImageReader, RgbaImage};

use crate::features::render::domain::svg_vector::{
    is_svg_path as domain_is_svg_path, is_svgz_bytes, looks_like_svg_bytes, probe_svg_bytes,
    rasterize_svg_fit_rgba, rasterize_svg_intrinsic_rgba, MAX_SVG_BYTES,
};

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

/// Decodes AVIF bytes into straight-alpha sRGB `RgbaImage` using Pure-Rust `heifer` (`MIT OR Apache-2.0`).
pub fn decode_avif_bytes(bytes: &[u8]) -> Result<RgbaImage, String> {
    if !is_avif_bytes(bytes) {
        return Err("AVIF 形式のヘッダー（ftyp avif/avis）が見つかりません".to_string());
    }
    let options = heifer::Options::new().with_max_pixels(u64::from(MAX_AVIF_FRAME_PIXELS));
    let decoded = panic::catch_unwind(AssertUnwindSafe(|| {
        heifer::decode_srgb_rgba8(bytes, &options).map_err(|err| err.to_string())
    }))
    .map_err(|_| "AVIF デコード中に予期しないエラーが発生しました".to_string())?
    .map_err(|err| format!("AVIF 画像をデコードできませんでした: {err}"))?;

    let width = decoded.width;
    let height = decoded.height;
    RgbaImage::from_raw(width, height, decoded.data).ok_or_else(|| {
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

/// Returns `true` when `path` carries an `.svg` extension (ASCII case-insensitive).
pub fn is_svg_path(path: &Path) -> bool {
    domain_is_svg_path(path)
}

/// Decodes and rasterizes an SVG file from disk preserving aspect ratio to fit within `max_w x max_h`.
pub fn decode_svg_fit_image_file(
    path: &Path,
    max_w: u32,
    max_h: u32,
) -> Result<DynamicImage, String> {
    let bytes = read_svg_file_bounded(path)?;
    let decoded = rasterize_svg_fit_rgba(&bytes, max_w, max_h).map_err(|err| err.to_string())?;
    RgbaImage::from_raw(decoded.width, decoded.height, decoded.rgba8)
        .map(DynamicImage::ImageRgba8)
        .ok_or_else(|| "SVG 描画バッファの寸法が一致しません".to_string())
}

/// Reads an SVG file from disk with a strict `MAX_SVG_BYTES` cap (TOCTOU-safe `take()` limit).
pub fn read_svg_file_bounded(path: &Path) -> Result<Vec<u8>, String> {
    let meta = std::fs::metadata(path)
        .map_err(|err| format!("SVG ファイル（{}）を参照できません: {err}", path.display()))?;
    if !meta.is_file() {
        return Err(format!(
            "SVG パスが通常ファイルではありません: {}",
            path.display()
        ));
    }
    if meta.len() > MAX_SVG_BYTES as u64 {
        return Err(format!(
            "SVG ファイル（{}）のサイズ（{} バイト）が上限（{MAX_SVG_BYTES} バイト / 4 MiB）を超えています",
            path.display(),
            meta.len()
        ));
    }
    let file = File::open(path).map_err(|err| {
        format!(
            "SVG ファイル（{}）を開けませんでした: {err}",
            path.display()
        )
    })?;
    let mut buf = Vec::with_capacity((meta.len() as usize).min(MAX_SVG_BYTES));
    file.take(MAX_SVG_BYTES as u64 + 1)
        .read_to_end(&mut buf)
        .map_err(|err| {
            format!(
                "SVG ファイル（{}）を読み込めませんでした: {err}",
                path.display()
            )
        })?;
    if buf.len() > MAX_SVG_BYTES {
        return Err(format!(
            "SVG ファイル（{}）のサイズが上限（{MAX_SVG_BYTES} バイト / 4 MiB）を超えています",
            path.display()
        ));
    }
    Ok(buf)
}

fn decode_svg_bytes_to_image(bytes: &[u8]) -> Result<DynamicImage, String> {
    let decoded = rasterize_svg_intrinsic_rgba(bytes).map_err(|err| err.to_string())?;
    RgbaImage::from_raw(decoded.width, decoded.height, decoded.rgba8)
        .map(DynamicImage::ImageRgba8)
        .ok_or_else(|| "SVG 描画バッファの寸法が一致しません".to_string())
}

/// Returns `true` when `header` starts with UTF-8 BOM / whitespace followed by an XML comment
/// or processing instruction that might hide an `<svg` root beyond the initial prefix read.
fn starts_with_ambiguous_xml_prolog(header: &[u8]) -> bool {
    let slice = header.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(header);
    let mut i = 0usize;
    while i < slice.len() && slice[i].is_ascii_whitespace() {
        i += 1;
    }
    let rest = &slice[i..];
    rest.starts_with(b"<!--") || rest.starts_with(b"<?xml") || rest.starts_with(b"<!")
}

/// Resolves SVG file bytes for `path`, validating extension/content consistency without
/// truncating legitimate SVGs that open with long XML comments.
fn try_read_validated_svg_file(path: &Path, header: &[u8]) -> Result<Option<Vec<u8>>, String> {
    if is_svg_path(path) {
        let bytes = read_svg_file_bounded(path)?;
        if is_svgz_bytes(&bytes) {
            return Err(format!(
                "SVG ファイル（{}）は圧縮形式（SVGZ / gzip）のため非対応です",
                path.display()
            ));
        }
        if !looks_like_svg_bytes(&bytes) {
            return Err(format!(
                "画像ファイル（{}）は拡張子が .svg ですが SVG 形式として認識できません",
                path.display()
            ));
        }
        return Ok(Some(bytes));
    }

    if looks_like_svg_bytes(header) {
        return Err(format!(
            "画像ファイル（{}）は中身が SVG 形式ですが拡張子が .svg ではありません",
            path.display()
        ));
    }
    if starts_with_ambiguous_xml_prolog(header) {
        // Long leading XML comment/prolog may push `<svg` past the initial 1024-byte header.
        if let Ok(full_bytes) = read_svg_file_bounded(path) {
            if looks_like_svg_bytes(&full_bytes) {
                return Err(format!(
                    "画像ファイル（{}）は中身が SVG 形式ですが拡張子が .svg ではありません",
                    path.display()
                ));
            }
        }
    }
    Ok(None)
}

/// Rejects non-`.svg` image files whose bytes are disguised SVG markup (including long XML prologs).
pub fn reject_disguised_svg_file(path: &Path) -> Result<(), String> {
    let header = read_header_prefix(path, 1024)?;
    let _ = try_read_validated_svg_file(path, &header)?;
    Ok(())
}

/// Decodes in-memory image bytes (AVIF via Pure-Rust `heifer`, SVG via `resvg`, other formats via `image`).
pub fn decode_image_bytes(bytes: &[u8]) -> Result<DynamicImage, String> {
    if is_avif_bytes(bytes) {
        return decode_avif_bytes(bytes).map(DynamicImage::ImageRgba8);
    }
    if is_svgz_bytes(bytes) {
        return Err(
            "圧縮形式の SVGZ（gzip）は非対応です。非圧縮の .svg ファイルを使用してください"
                .to_string(),
        );
    }
    if looks_like_svg_bytes(bytes) {
        return decode_svg_bytes_to_image(bytes);
    }
    panic::catch_unwind(AssertUnwindSafe(|| {
        image::load_from_memory(bytes).map_err(|err| err.to_string())
    }))
    .map_err(|_| "image decoder panicked".to_string())?
}

/// Decodes an image file from disk (AVIF via Pure-Rust `heifer`, SVG via `resvg`, other formats via `image`).
///
/// Files carrying `.avif` or `.svg` extension whose contents do not match the declared format,
/// as well as non-`.svg` files carrying SVG markup payloads, fail explicitly rather than falling
/// back to another decoder.
pub fn decode_image_file(path: &Path) -> Result<DynamicImage, String> {
    let header = read_header_prefix(path, 1024)?;
    if let Some(svg_bytes) = try_read_validated_svg_file(path, &header)? {
        return decode_svg_bytes_to_image(&svg_bytes);
    }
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
    let header = read_header_prefix(path, 1024)?;
    if let Some(svg_bytes) = try_read_validated_svg_file(path, &header)? {
        return probe_svg_bytes(&svg_bytes).map_err(|err| err.to_string());
    }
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
