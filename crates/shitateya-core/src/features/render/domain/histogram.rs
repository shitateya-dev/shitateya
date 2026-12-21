//! Fast 256-bin real RGB + Rec.709 luminance histogram computation on composited frames.

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::features::render::domain::{LinearCanvas, RenderError};

/// 256-bin per-channel RGB and Rec.709 luminance histogram with normalized mean luminance (`0.0..=1.0`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RgbHistogram {
    #[serde(with = "bin256_serde")]
    pub r: [u32; 256],
    #[serde(with = "bin256_serde")]
    pub g: [u32; 256],
    #[serde(with = "bin256_serde")]
    pub b: [u32; 256],
    #[serde(with = "bin256_serde")]
    pub luma: [u32; 256],
    pub mean_luminance: f64,
    pub pixel_count: u64,
}

impl Default for RgbHistogram {
    fn default() -> Self {
        Self {
            r: [0; 256],
            g: [0; 256],
            b: [0; 256],
            luma: [0; 256],
            mean_luminance: 0.0,
            pixel_count: 0,
        }
    }
}

/// Computes the 256-bin RGB + Rec.709 luminance histogram and normalized mean luminance
/// directly from a composited `LinearCanvas`.
pub fn compute_rgb_histogram(canvas: &LinearCanvas) -> RgbHistogram {
    let mut r_bins = [0u32; 256];
    let mut g_bins = [0u32; 256];
    let mut b_bins = [0u32; 256];
    let mut luma_bins = [0u32; 256];

    let pixels = canvas.pixels();
    let mut luma_sum = 0.0_f64;

    for pixel in pixels {
        let [r, g, b, _a] = pixel.to_srgb_u8();
        r_bins[usize::from(r)] += 1;
        g_bins[usize::from(g)] += 1;
        b_bins[usize::from(b)] += 1;

        let luma = 0.2126 * f64::from(r) + 0.7152 * f64::from(g) + 0.0722 * f64::from(b);
        let luma_bin = luma.round().clamp(0.0, 255.0) as usize;
        luma_bins[luma_bin] += 1;
        luma_sum += luma / 255.0;
    }

    let pixel_count = pixels.len() as u64;
    let mean_luminance = if pixel_count > 0 {
        luma_sum / pixel_count as f64
    } else {
        0.0
    };

    RgbHistogram {
        r: r_bins,
        g: g_bins,
        b: b_bins,
        luma: luma_bins,
        mean_luminance,
        pixel_count,
    }
}

/// Computes the 256-bin RGB + luminance histogram directly from an encoded-ready sRGB RGBA8 buffer.
pub fn compute_rgb_histogram_from_rgba8(rgba8: &[u8]) -> Result<RgbHistogram, RenderError> {
    if !rgba8.len().is_multiple_of(4) {
        return Err(RenderError::InvalidRequest(format!(
            "RGBA8 buffer length {} must be a multiple of 4",
            rgba8.len()
        )));
    }

    let mut r_bins = [0u32; 256];
    let mut g_bins = [0u32; 256];
    let mut b_bins = [0u32; 256];
    let mut luma_bins = [0u32; 256];
    let mut luma_sum = 0.0_f64;

    let chunks = rgba8.as_chunks::<4>().0;
    for &[r, g, b, _a] in chunks {
        r_bins[usize::from(r)] += 1;
        g_bins[usize::from(g)] += 1;
        b_bins[usize::from(b)] += 1;

        let luma = 0.2126 * f64::from(r) + 0.7152 * f64::from(g) + 0.0722 * f64::from(b);
        let luma_bin = luma.round().clamp(0.0, 255.0) as usize;
        luma_bins[luma_bin] += 1;
        luma_sum += luma / 255.0;
    }

    let pixel_count = chunks.len() as u64;
    let mean_luminance = if pixel_count > 0 {
        luma_sum / pixel_count as f64
    } else {
        0.0
    };

    Ok(RgbHistogram {
        r: r_bins,
        g: g_bins,
        b: b_bins,
        luma: luma_bins,
        mean_luminance,
        pixel_count,
    })
}

mod bin256_serde {
    use super::*;

    pub fn serialize<S>(bins: &[u32; 256], serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        bins.as_slice().serialize(serializer)
    }

    pub fn deserialize<'de, D>(deserializer: D) -> Result<[u32; 256], D::Error>
    where
        D: Deserializer<'de>,
    {
        let vec = Vec::<u32>::deserialize(deserializer)?;
        vec.try_into().map_err(|v: Vec<u32>| {
            serde::de::Error::invalid_length(v.len(), &"an array of 256 histogram bins")
        })
    }
}
