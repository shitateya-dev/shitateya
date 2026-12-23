//! Pure Adobe Photoshop (`.psd` Version 1, 8-bit RGBA) multi-layer binary encoder
//! and per-layer non-destructive retouch rasterizer.
//!
//! Encodes all 5 major PSD sections without external I/O or crate dependencies:
//! 1. File Header Section (`8BPS`, version 1, 4 channels RGBA, 8-bit depth, RGB mode)
//! 2. Color Mode Data Section (empty for RGB)
//! 3. Image Resources Section (72 PPI ResolutionInfo block, ID 1005)
//! 4. Layer and Mask Information Section (bottom-to-top layer records with bounds,
//!    opacity, blend mode key `norm`/`mul `/`scrn`/`over`/`dark`/`lite`, visibility
//!    flag, Pascal + `luni` Unicode layer name, and uncompressed planar RGBA channels)
//! 5. Image Data Section (uncompressed planar RGBA flattened composite image)

use serde::{Deserialize, Serialize};

use crate::features::render::domain::color_space::parse_hex_rgba;
use crate::features::render::domain::compositor::{
    apply_grade_and_curve, render_adjustment_layer, render_retouch_layer, LinearCanvas,
    RetouchLayerSource,
};
use crate::features::render::domain::{
    DecodedLayerImage, RenderBlendMode, RenderError, RetouchRenderRequest,
};

const PSD_MAX_DIMENSION: u32 = 30_000;
const PSD_SIGNATURE: &[u8; 4] = b"8BPS";
const PSD_TAG_SIGNATURE: &[u8; 4] = b"8BIM";
const PSD_KEY_UNICODE_NAME: &[u8; 4] = b"luni";
const PSD_VERSION_1: u16 = 1;
const PSD_CHANNELS_RGBA: u16 = 4;
const PSD_DEPTH_8BIT: u16 = 8;
const PSD_COLOR_MODE_RGB: u16 = 3;
const PSD_COMPRESSION_RAW: u16 = 0;
const PSD_RESOURCE_RESOLUTION_INFO: i16 = 1005;
/// Adobe Photoshop Layer Record `flags` bit 1 (`0x02`):
/// `0` = visible, `1` = hidden (matches Photoshop, GIMP, Photopea, and `psd-tools`).
const PSD_FLAG_HIDDEN_BIT: u8 = 1 << 1;
// Cap legacy Pascal name below 255 so `(name_len + 1)` never overflows u8 in strict readers;
// full untruncated Unicode names are always stored in the `luni` tagged block.
const MAX_PASCAL_NAME_BYTES: usize = 251;

/// Single rasterized RGBA8 layer ready for PSD encoding (bottom-to-top order in `PsdExportDocument`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PsdExportLayer {
    pub name: String,
    pub top: i32,
    pub left: i32,
    pub width: u32,
    pub height: u32,
    pub opacity: u8,
    pub blend_mode: RenderBlendMode,
    pub visible: bool,
    pub rgba8: Vec<u8>,
}

/// Complete multi-layer document + flattened composite image ready for PSD Version 1 binary encoding.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PsdExportDocument {
    pub width: u32,
    pub height: u32,
    pub layers: Vec<PsdExportLayer>,
    pub flattened_rgba8: Vec<u8>,
}

/// Persisted `.psd` export summary returned by `RenderFlows::export_retouch_psd`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PsdExportResult {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub layer_count: u32,
    pub byte_size: u32,
}

/// Evaluates every layer of a `RetouchRenderRequest` individually (preserving pixels even for
/// hidden or zero-opacity layers so non-destructive edits survive into Photoshop) while
/// simultaneously compositing the exact flattened linear `f32` preview image.
pub fn build_retouch_psd_document(
    request: &RetouchRenderRequest,
    decoded_layers: &[Option<DecodedLayerImage>],
    layer_names: Option<&[String]>,
) -> Result<PsdExportDocument, RenderError> {
    let sources: Vec<RetouchLayerSource<'_>> = decoded_layers
        .iter()
        .map(|decoded| RetouchLayerSource::from(decoded.as_ref()))
        .collect();
    build_retouch_psd_document_from_sources(request, &sources, layer_names)
}

/// Same as [`build_retouch_psd_document`], taking per-layer sources so text layers carry their
/// laid-out glyph coverage and shape layers draw themselves.
pub fn build_retouch_psd_document_from_sources(
    request: &RetouchRenderRequest,
    sources: &[RetouchLayerSource<'_>],
    layer_names: Option<&[String]>,
) -> Result<PsdExportDocument, RenderError> {
    request.validate()?;
    if sources.len() != request.layers.len() {
        return Err(RenderError::InvalidRequest(
            "Decoded layer count does not match retouch render request layer count".to_string(),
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

    let background = parse_hex_rgba(&request.background_hex);
    let mut composite = LinearCanvas::solid(request.width, request.height, background)?;
    let mut psd_layers = Vec::with_capacity(request.layers.len());

    for (index, (spec, source)) in request.layers.iter().zip(sources.iter()).enumerate() {
        let blend_mode = RenderBlendMode::from_key(&spec.base.blend_mode_key)?;
        let layer_canvas = if spec.is_adjustment {
            let (mut adjusted, mask) = render_adjustment_layer(&composite, spec)?;
            if spec.base.visible && spec.base.opacity > 0.0 {
                composite.blend_adjustment_over(
                    &adjusted,
                    mask.as_ref(),
                    spec.base.opacity as f32,
                    blend_mode,
                );
            }
            if let Some(ref mask_canvas) = mask {
                for (px, mask_px) in adjusted
                    .pixels_mut()
                    .iter_mut()
                    .zip(mask_canvas.pixels().iter())
                {
                    let pa = if px.a.is_nan() {
                        0.0
                    } else {
                        px.a.clamp(0.0, 1.0)
                    };
                    let ma = if mask_px.a.is_nan() {
                        0.0
                    } else {
                        mask_px.a.clamp(0.0, 1.0)
                    };
                    px.a = (pa * ma).clamp(0.0, 1.0);
                }
            }
            adjusted
        } else {
            let rendered =
                render_retouch_layer(request.width, request.height, spec, *source, index)?;
            if spec.base.visible && spec.base.opacity > 0.0 {
                composite.blend_over(&rendered, spec.base.opacity as f32, blend_mode);
            }
            rendered
        };

        let exported_layer = if let Some(ref crop_bounds) = request.crop {
            layer_canvas.crop(crop_bounds)?
        } else {
            layer_canvas
        };

        let opacity_u8 = (spec.base.opacity.clamp(0.0, 1.0) * 255.0).round() as u8;
        psd_layers.push(PsdExportLayer {
            name: resolve_layer_name(layer_names, index, &spec.base.id),
            top: 0,
            left: 0,
            width: exported_layer.width(),
            height: exported_layer.height(),
            opacity: opacity_u8,
            blend_mode,
            visible: spec.base.visible,
            rgba8: exported_layer.to_rgba8(),
        });
    }

    apply_grade_and_curve(
        &mut composite,
        request.master_preset,
        &request.master_adjustment,
        request.tone_curve.as_ref(),
        request.selection.as_ref(),
    )?;

    if let Some(ref crop_bounds) = request.crop {
        composite = composite.crop(crop_bounds)?;
    }

    Ok(PsdExportDocument {
        width: composite.width(),
        height: composite.height(),
        layers: psd_layers,
        flattened_rgba8: composite.to_rgba8(),
    })
}

/// Purely encodes a `PsdExportDocument` into an Adobe Photoshop Version 1 (`.psd`) byte vector.
pub fn export_psd_bytes(document: &PsdExportDocument) -> Result<Vec<u8>, RenderError> {
    validate_psd_document(document)?;

    let mut out = Vec::new();
    write_file_header(&mut out, document.width, document.height);
    write_color_mode_data(&mut out);
    write_image_resources(&mut out);
    write_layer_and_mask_section(&mut out, &document.layers)?;
    write_image_data_section(&mut out, &document.flattened_rgba8);

    Ok(out)
}

fn validate_psd_document(document: &PsdExportDocument) -> Result<(), RenderError> {
    if document.width == 0
        || document.height == 0
        || document.width > PSD_MAX_DIMENSION
        || document.height > PSD_MAX_DIMENSION
    {
        return Err(RenderError::InvalidRequest(format!(
            "PSD canvas dimensions {}x{} must be within 1..={PSD_MAX_DIMENSION}",
            document.width, document.height
        )));
    }

    let canvas_pixels = (document.width as usize)
        .checked_mul(document.height as usize)
        .and_then(|n| n.checked_mul(4))
        .ok_or_else(|| RenderError::InvalidRequest("PSD canvas byte size overflow".to_string()))?;
    if document.flattened_rgba8.len() != canvas_pixels {
        return Err(RenderError::InvalidRequest(format!(
            "Flattened RGBA8 buffer length {} does not match {}x{} ({canvas_pixels} bytes)",
            document.flattened_rgba8.len(),
            document.width,
            document.height
        )));
    }

    if document.layers.len() > i16::MAX as usize {
        return Err(RenderError::InvalidRequest(format!(
            "PSD Version 1 supports at most {} layers, got {}",
            i16::MAX,
            document.layers.len()
        )));
    }

    for (idx, layer) in document.layers.iter().enumerate() {
        if layer.width == 0
            || layer.height == 0
            || layer.width > PSD_MAX_DIMENSION
            || layer.height > PSD_MAX_DIMENSION
        {
            return Err(RenderError::InvalidRequest(format!(
                "PSD layer #{idx} ('{}') dimensions {}x{} must be within 1..={PSD_MAX_DIMENSION}",
                layer.name, layer.width, layer.height
            )));
        }

        let h_i32 = i32::try_from(layer.height).map_err(|_| {
            RenderError::InvalidRequest(format!("PSD layer #{idx} height exceeds i32 bounds"))
        })?;
        let w_i32 = i32::try_from(layer.width).map_err(|_| {
            RenderError::InvalidRequest(format!("PSD layer #{idx} width exceeds i32 bounds"))
        })?;
        if layer.top.checked_add(h_i32).is_none() || layer.left.checked_add(w_i32).is_none() {
            return Err(RenderError::InvalidRequest(format!(
                "PSD layer #{idx} ('{}') bounds overflow i32 coordinates",
                layer.name
            )));
        }

        let expected = (layer.width as usize)
            .checked_mul(layer.height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or_else(|| {
                RenderError::InvalidRequest(format!("PSD layer #{idx} byte size overflow"))
            })?;
        if layer.rgba8.len() != expected {
            return Err(RenderError::InvalidRequest(format!(
                "PSD layer #{idx} ('{}') RGBA8 length {} does not match {}x{} ({expected} bytes)",
                layer.name,
                layer.rgba8.len(),
                layer.width,
                layer.height
            )));
        }
    }

    Ok(())
}

/// Section 1: File Header Section (26 bytes fixed).
fn write_file_header(out: &mut Vec<u8>, width: u32, height: u32) {
    out.extend_from_slice(PSD_SIGNATURE);
    out.extend_from_slice(&PSD_VERSION_1.to_be_bytes());
    out.extend_from_slice(&[0u8; 6]);
    out.extend_from_slice(&PSD_CHANNELS_RGBA.to_be_bytes());
    out.extend_from_slice(&height.to_be_bytes());
    out.extend_from_slice(&width.to_be_bytes());
    out.extend_from_slice(&PSD_DEPTH_8BIT.to_be_bytes());
    out.extend_from_slice(&PSD_COLOR_MODE_RGB.to_be_bytes());
}

/// Section 2: Color Mode Data Section (0 length for RGB color mode).
fn write_color_mode_data(out: &mut Vec<u8>) {
    out.extend_from_slice(&0u32.to_be_bytes());
}

/// Section 3: Image Resources Section with standard 72 PPI ResolutionInfo (ID 1005).
fn write_image_resources(out: &mut Vec<u8>) {
    // 16-byte Adobe ResolutionInfo payload: 72.0 PPI (16.16 fixed point = 72 << 16).
    const DPI_72_FIXED: u32 = 72 << 16;
    const UNIT_PPI: u16 = 1;
    const UNIT_INCHES: u16 = 1;

    let mut block = Vec::with_capacity(28);
    block.extend_from_slice(PSD_TAG_SIGNATURE);
    block.extend_from_slice(&PSD_RESOURCE_RESOLUTION_INFO.to_be_bytes());
    block.extend_from_slice(&[0u8, 0u8]); // Empty Pascal name padded to even length
    block.extend_from_slice(&16u32.to_be_bytes());
    block.extend_from_slice(&DPI_72_FIXED.to_be_bytes());
    block.extend_from_slice(&UNIT_PPI.to_be_bytes());
    block.extend_from_slice(&UNIT_INCHES.to_be_bytes());
    block.extend_from_slice(&DPI_72_FIXED.to_be_bytes());
    block.extend_from_slice(&UNIT_PPI.to_be_bytes());
    block.extend_from_slice(&UNIT_INCHES.to_be_bytes());

    out.extend_from_slice(&(block.len() as u32).to_be_bytes());
    out.extend_from_slice(&block);
}

/// Section 4: Layer and Mask Information Section.
fn write_layer_and_mask_section(
    out: &mut Vec<u8>,
    layers: &[PsdExportLayer],
) -> Result<(), RenderError> {
    if layers.is_empty() {
        out.extend_from_slice(&0u32.to_be_bytes());
        return Ok(());
    }

    let mut layer_info = Vec::new();
    // Negative layer count indicates the 4th channel of the merged Image Data section
    // carries document transparency data, matching Adobe Photoshop convention.
    let signed_count = -(layers.len() as i16);
    layer_info.extend_from_slice(&signed_count.to_be_bytes());

    // 4a. Layer records (stored bottom-to-top in Photoshop format).
    for layer in layers {
        write_layer_record(&mut layer_info, layer)?;
    }

    // 4b. Channel image data for each layer in matching order (A, R, G, B planar uncompressed).
    for layer in layers {
        write_layer_channel_data(&mut layer_info, &layer.rgba8);
    }

    // Layer info length must be rounded up to a multiple of 2 bytes.
    if !layer_info.len().is_multiple_of(2) {
        layer_info.push(0);
    }

    let layer_info_len = u32::try_from(layer_info.len()).map_err(|_| {
        RenderError::InvalidRequest("PSD Layer Info section exceeds 4 GiB limit".to_string())
    })?;

    let mut layer_and_mask = Vec::with_capacity(layer_info.len() + 8);
    layer_and_mask.extend_from_slice(&layer_info_len.to_be_bytes());
    layer_and_mask.extend_from_slice(&layer_info);
    layer_and_mask.extend_from_slice(&0u32.to_be_bytes()); // Global layer mask info length (0)

    let section_len = u32::try_from(layer_and_mask.len()).map_err(|_| {
        RenderError::InvalidRequest("PSD Layer and Mask section exceeds 4 GiB limit".to_string())
    })?;
    out.extend_from_slice(&section_len.to_be_bytes());
    out.extend_from_slice(&layer_and_mask);

    Ok(())
}

fn write_layer_record(out: &mut Vec<u8>, layer: &PsdExportLayer) -> Result<(), RenderError> {
    let bottom = layer.top + layer.height as i32;
    let right = layer.left + layer.width as i32;
    let pixel_count = (layer.width as usize) * (layer.height as usize);
    let channel_len = u32::try_from(2 + pixel_count).map_err(|_| {
        RenderError::InvalidRequest(format!(
            "PSD layer '{}' channel length exceeds u32 limit",
            layer.name
        ))
    })?;

    // Bounding rectangle: top, left, bottom, right
    out.extend_from_slice(&layer.top.to_be_bytes());
    out.extend_from_slice(&layer.left.to_be_bytes());
    out.extend_from_slice(&bottom.to_be_bytes());
    out.extend_from_slice(&right.to_be_bytes());

    // 4 channels: TransparencyMask (-1), Red (0), Green (1), Blue (2)
    out.extend_from_slice(&PSD_CHANNELS_RGBA.to_be_bytes());
    for channel_id in [-1i16, 0, 1, 2] {
        out.extend_from_slice(&channel_id.to_be_bytes());
        out.extend_from_slice(&channel_len.to_be_bytes());
    }

    // Blend mode signature & key
    out.extend_from_slice(PSD_TAG_SIGNATURE);
    out.extend_from_slice(psd_blend_mode_key(layer.blend_mode));

    // Opacity, clipping (0 = base), flags (bit 1 = 1 means hidden per Adobe PSD spec), filler (0)
    out.push(layer.opacity);
    out.push(0);
    out.push(if layer.visible {
        0
    } else {
        PSD_FLAG_HIDDEN_BIT
    });
    out.push(0);

    // Extra data: layer mask (0), blending ranges (0), Pascal layer name (4-byte padded),
    // and `luni` Unicode layer name block for full UTF-16 fidelity.
    let pascal_bytes = truncate_utf8_bytes(&layer.name, MAX_PASCAL_NAME_BYTES);
    let pascal_padded_len = (1 + pascal_bytes.len() + 3) & !3;
    let pascal_pad = pascal_padded_len - (1 + pascal_bytes.len());

    let utf16_units: Vec<u16> = layer.name.encode_utf16().collect();
    let luni_raw_len = utf16_units
        .len()
        .checked_mul(2)
        .and_then(|n| n.checked_add(4))
        .ok_or_else(|| {
            RenderError::InvalidRequest(format!("PSD layer '{}' name length overflow", layer.name))
        })?;
    let luni_padded_len = luni_raw_len.checked_add(3).map(|n| n & !3).ok_or_else(|| {
        RenderError::InvalidRequest(format!("PSD layer '{}' name padding overflow", layer.name))
    })?;
    let luni_pad = luni_padded_len - luni_raw_len;
    let luni_block_total = luni_padded_len.checked_add(12).ok_or_else(|| {
        RenderError::InvalidRequest(format!("PSD layer '{}' luni block overflow", layer.name))
    })?;

    let extra_raw = 8usize
        .checked_add(pascal_padded_len)
        .and_then(|n| n.checked_add(luni_block_total))
        .ok_or_else(|| {
            RenderError::InvalidRequest(format!("PSD layer '{}' extra data overflow", layer.name))
        })?;
    let extra_len = u32::try_from(extra_raw).map_err(|_| {
        RenderError::InvalidRequest(format!("PSD layer '{}' extra data overflow", layer.name))
    })?;
    out.extend_from_slice(&extra_len.to_be_bytes());
    out.extend_from_slice(&0u32.to_be_bytes()); // Layer mask data length
    out.extend_from_slice(&0u32.to_be_bytes()); // Layer blending ranges length

    // Pascal string padded to 4-byte multiple
    out.push(pascal_bytes.len() as u8);
    out.extend_from_slice(pascal_bytes);
    out.extend(std::iter::repeat_n(0u8, pascal_pad));

    // Additional Layer Information: `luni` (Unicode layer name, Photoshop 5.0+)
    out.extend_from_slice(PSD_TAG_SIGNATURE);
    out.extend_from_slice(PSD_KEY_UNICODE_NAME);
    out.extend_from_slice(&(luni_padded_len as u32).to_be_bytes());
    out.extend_from_slice(&(utf16_units.len() as u32).to_be_bytes());
    for unit in utf16_units {
        out.extend_from_slice(&unit.to_be_bytes());
    }
    out.extend(std::iter::repeat_n(0u8, luni_pad));

    Ok(())
}

/// Writes per-layer channel image data matching `[-1 (A), 0 (R), 1 (G), 2 (B)]` order.
fn write_layer_channel_data(out: &mut Vec<u8>, rgba8: &[u8]) {
    let pixel_count = rgba8.len() / 4;
    let mut alpha = Vec::with_capacity(pixel_count);
    let mut red = Vec::with_capacity(pixel_count);
    let mut green = Vec::with_capacity(pixel_count);
    let mut blue = Vec::with_capacity(pixel_count);

    for &[r, g, b, a] in rgba8.as_chunks::<4>().0 {
        alpha.push(a);
        red.push(r);
        green.push(g);
        blue.push(b);
    }

    for plane in [&alpha, &red, &green, &blue] {
        out.extend_from_slice(&PSD_COMPRESSION_RAW.to_be_bytes());
        out.extend_from_slice(plane);
    }
}

/// Section 5: Image Data Section (uncompressed planar R, G, B, A flattened composite).
fn write_image_data_section(out: &mut Vec<u8>, flattened_rgba8: &[u8]) {
    let pixel_count = flattened_rgba8.len() / 4;
    let mut red = Vec::with_capacity(pixel_count);
    let mut green = Vec::with_capacity(pixel_count);
    let mut blue = Vec::with_capacity(pixel_count);
    let mut alpha = Vec::with_capacity(pixel_count);

    for &[r, g, b, a] in flattened_rgba8.as_chunks::<4>().0 {
        red.push(r);
        green.push(g);
        blue.push(b);
        alpha.push(a);
    }

    out.extend_from_slice(&PSD_COMPRESSION_RAW.to_be_bytes());
    out.extend_from_slice(&red);
    out.extend_from_slice(&green);
    out.extend_from_slice(&blue);
    out.extend_from_slice(&alpha);
}

/// Returns the exact 4-byte Adobe Photoshop PSD blend mode signature for `mode`.
pub fn psd_blend_mode_key(mode: RenderBlendMode) -> &'static [u8; 4] {
    match mode {
        RenderBlendMode::Normal => b"norm",
        RenderBlendMode::Multiply => b"mul ",
        RenderBlendMode::Screen => b"scrn",
        RenderBlendMode::Overlay => b"over",
        RenderBlendMode::Darken => b"dark",
        RenderBlendMode::Lighten => b"lite",
        RenderBlendMode::SoftLight => b"sLit",
        RenderBlendMode::HardLight => b"hLit",
        RenderBlendMode::ColorDodge => b"div ",
        RenderBlendMode::ColorBurn => b"idiv",
        RenderBlendMode::LinearDodge => b"lddg",
        RenderBlendMode::LinearBurn => b"lbrn",
        RenderBlendMode::Difference => b"diff",
        RenderBlendMode::Exclusion => b"smud",
        RenderBlendMode::Hue => b"hue ",
        RenderBlendMode::Saturation => b"sat ",
        RenderBlendMode::Color => b"colr",
        RenderBlendMode::Luminosity => b"lum ",
    }
}

fn truncate_utf8_bytes(text: &str, max_bytes: usize) -> &[u8] {
    if text.len() <= max_bytes {
        return text.as_bytes();
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    &text.as_bytes()[..end]
}

fn resolve_layer_name(layer_names: Option<&[String]>, index: usize, fallback_id: &str) -> String {
    if let Some(name) = layer_names
        .and_then(|names| names.get(index))
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    {
        return name.to_string();
    }
    let trimmed_id = fallback_id.trim();
    if !trimmed_id.is_empty() {
        trimmed_id.to_string()
    } else {
        format!("Layer {}", index + 1)
    }
}
